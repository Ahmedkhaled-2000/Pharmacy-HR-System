/**
 * server/transactional-outbox.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 📬 [Enterprise Addition 3] محرك صندوق الإرسال للمعاملات (Transactional Outbox Engine)
 * يفصل تماماً بين تنفيذ المعاملات في قاعدة البيانات والآثار الجانبية (الواتساب، الإشعارات، السوكت)
 * ويضمن التسليم الموثوق لجميع الأحداث (Guaranteed At-Least-Once Delivery) دون تعطيل المعاملة.
 * ══════════════════════════════════════════════════════════════════════════════
 */

export class TransactionalOutboxManager {
  constructor({ db, io, customSendWhatsApp, falconSentinel } = {}) {
    this.db = db;
    this.io = io;
    this.customSendWhatsApp = customSendWhatsApp || null;
    this.falconSentinel = falconSentinel || null;
    this.isWorkerRunning = false;
    this.workerIntervalId = null;
    this.POLL_INTERVAL_MS = 2500; // فحص الصندوق كل 2.5 ثانية
    this.BATCH_SIZE = 20;
  }

  /**
   * تهيئة جدول صندوق الإرسال في PostgreSQL
   */
  async initDatabase() {
    if (!this.db) return;
    try {
      const sql = `
        CREATE TABLE IF NOT EXISTS public.transactional_outbox (
            id BIGSERIAL PRIMARY KEY,
            event_type VARCHAR(100) NOT NULL,
            aggregate_type VARCHAR(64) NOT NULL,
            aggregate_id VARCHAR(128) NOT NULL,
            payload JSONB NOT NULL,
            status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
            retry_count INT NOT NULL DEFAULT 0,
            max_retries INT NOT NULL DEFAULT 5,
            next_retry_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_error TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            processed_at TIMESTAMPTZ NULL
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_queue ON public.transactional_outbox (status, next_retry_at) WHERE status = 'PENDING';
        CREATE INDEX IF NOT EXISTS idx_outbox_aggregate ON public.transactional_outbox (aggregate_type, aggregate_id);
        CREATE INDEX IF NOT EXISTS idx_outbox_created ON public.transactional_outbox (created_at DESC);
      `;
      await this.db.query(sql);
      console.log('📬 [Transactional Outbox] جدول صندوق الإرسال مفهرس وجاهز للخدمة.');
    } catch (err) {
      console.warn('⚠️ [Transactional Outbox Init Warn]:', err.message);
    }
  }

  /**
   * 📥 إدراج حدث جديد في صندوق الإرسال (داخل نفس المعاملة النشطة)
   * @param {import('pg').PoolClient} client عميل المعاملة النشطة
   * @param {string} eventType نوع الحدث (REQUEST_APPROVED, PUNCH_LOGGED, etc.)
   * @param {string} aggregateType نوع الكيان (REQUEST, SHIFT, LOAN)
   * @param {string} aggregateId معرف الكيان
   * @param {Object} payload بيانات الحدث الكاملة
   */
  async enqueueEvent(client, eventType, aggregateType, aggregateId, payload = {}) {
    const query = `
      INSERT INTO public.transactional_outbox (
        event_type, aggregate_type, aggregate_id, payload, status, created_at, next_retry_at
      ) VALUES ($1, $2, $3, $4::jsonb, 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      RETURNING id, created_at;
    `;
    const res = await client.query(query, [eventType, aggregateType, aggregateId, JSON.stringify(payload)]);
    return res.rows[0];
  }

  /**
   * 🚀 بدء شيطان معالجة أحداث صندوق الإرسال في الخلفية
   */
  startWorker() {
    if (this.isWorkerRunning) return;
    this.isWorkerRunning = true;

    this.workerIntervalId = setInterval(async () => {
      try {
        await this.processPendingEvents();
      } catch (err) {
        console.warn('⚠️ [Outbox Worker Error]:', err.message);
      }
    }, this.POLL_INTERVAL_MS);

    console.log('🚀 [Transactional Outbox Worker] تم تشغيل شيطان تفريغ الأحداث بنجاح.');
  }

  /**
   * إيقاف شيطان المعالجة
   */
  stopWorker() {
    if (this.workerIntervalId) {
      clearInterval(this.workerIntervalId);
      this.workerIntervalId = null;
    }
    this.isWorkerRunning = false;
  }

  /**
   * معالجة دفعة من الأحداث المعلقة مع القفل الآمن (SKIP LOCKED)
   */
  async processPendingEvents() {
    if (!this.db) return;

    // استخراج دفعة من الأحداث المستحقة مع القفل الفوري ومنع التزاحم بين العمال
    const selectSql = `
      SELECT id, event_type, aggregate_type, aggregate_id, payload, retry_count, max_retries
      FROM public.transactional_outbox
      WHERE status = 'PENDING' AND next_retry_at <= CURRENT_TIMESTAMP
      ORDER BY id ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED;
    `;

    const client = await this.db.connect();
    let events = [];

    try {
      await client.query('BEGIN');
      const res = await client.query(selectSql, [this.BATCH_SIZE]);
      events = res.rows;
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      return;
    } finally {
      client.release();
    }

    if (events.length === 0) return 0;

    for (const evt of events) {
      await this.dispatchSingleEvent(evt);
    }
    return events.length;
  }

  /**
   * توجيه وتنفيذ أثر الحدث الفردي
   */
  async dispatchSingleEvent(evt) {
    const { id, event_type, aggregate_type, aggregate_id, payload, retry_count, max_retries } = evt;

    try {
      // 1. بث الحدث اللحظي لكافة الأجهزة المتصلة عبر Socket.IO
      if (this.io) {
        this.io.emit('outbox:event', {
          id,
          eventType: event_type,
          aggregateType: aggregate_type,
          aggregateId: aggregate_id,
          payload,
          timestamp: new Date().toISOString()
        });

        // أحداث متخصصة
        if (event_type === 'REQUEST_APPROVED' || event_type === 'REQUEST_REJECTED') {
          this.io.emit('request:updated', {
            id: aggregate_id,
            status: payload.status,
            adminApproved: payload.adminApproved,
            branchApproved: payload.branchApproved,
            updatedAt: new Date().toISOString()
          });
        } else if (event_type === 'PUNCH_RECORDED') {
          this.io.emit('delta:sync', {
            entityType: 'activeShifts',
            data: payload.activeShifts || {},
            updated_at: new Date().toISOString()
          });
        }
      }

      // 2. إرسال تنبيهات الواتساب غير المتزامنة إن وجدت (بدون ابتلاع الأخطاء بصمت)
      if (payload.whatsappNotification && typeof this.customSendWhatsApp === 'function') {
        const { recipient, message, mediaUrl, sessionId, sourceModule, dedupeKey } = payload.whatsappNotification;
        if (recipient && message) {
          const waOutcome = await this.customSendWhatsApp(recipient, message, mediaUrl, {
            sessionId: sessionId || 'hr_main',
            sourceModule: sourceModule || 'transactional_outbox',
            dedupeKey: dedupeKey || `tx_outbox_${id}`
          });
          // إذا فشل الإرسال ولم يُحفظ في صندوق الواتساب الموحد، نرفع استثناءً لإعادة المحاولة في Outbox
          if (waOutcome && waOutcome.success === false && !waOutcome.queued) {
            throw new Error(waOutcome.error || 'WhatsApp dispatch failed without outbox queue');
          }
        }
      }

      // 3. تأكيد اكتمال الحدث بنجاح
      await this.db.query(
        `UPDATE public.transactional_outbox 
         SET status = 'COMPLETED', processed_at = CURRENT_TIMESTAMP 
         WHERE id = $1`,
        [id]
      );
    } catch (err) {
      console.warn(`[Outbox Event ${id} Failed]:`, err.message);
      const nextRetry = retry_count + 1;
      const isDead = nextRetry >= max_retries;
      const backoffSeconds = Math.min(Math.pow(2, nextRetry) * 2, 3600); // Exponential backoff

      await this.db.query(
        `UPDATE public.transactional_outbox
         SET retry_count = $1,
             status = CASE WHEN $2::boolean THEN 'DEAD_LETTER' ELSE 'PENDING' END,
             next_retry_at = CURRENT_TIMESTAMP + ($3 || ' seconds')::INTERVAL,
             last_error = $4
         WHERE id = $5`,
        [nextRetry, isDead, String(backoffSeconds), err.message, id]
      );

      if (isDead && this.falconSentinel) {
        this.falconSentinel.captureError(err, {
          source: 'OUTBOX_DEAD_LETTER',
          severity: 'HIGH',
          aggregate_id,
          event_type
        });
      }
    }
  }

  /**
   * جلب إحصائيات طابور الـ Outbox لعرضها في صفحة المطور
   */
  async getTelemetryStats() {
    if (!this.db) return { pending: 0, completed: 0, deadLetter: 0 };
    try {
      const q = await this.db.query(`
        SELECT 
          COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count,
          COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed_count,
          COUNT(*) FILTER (WHERE status = 'DEAD_LETTER') AS dead_letter_count,
          MAX(created_at) AS last_event_at
        FROM public.transactional_outbox
        WHERE created_at >= (CURRENT_TIMESTAMP - INTERVAL '24 hours');
      `);
      const row = q.rows[0] || {};
      return {
        pending: parseInt(row.pending_count || 0, 10),
        completed: parseInt(row.completed_count || 0, 10),
        deadLetter: parseInt(row.dead_letter_count || 0, 10),
        lastEventAt: row.last_event_at || null
      };
    } catch (e) {
      return { pending: 0, completed: 0, deadLetter: 0, error: e.message };
    }
  }

  async getStats() {
    return this.getTelemetryStats();
  }
}
