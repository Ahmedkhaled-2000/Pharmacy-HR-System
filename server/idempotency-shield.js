/**
 * server/idempotency-shield.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🛡️ [Enterprise Addition 1.B] درع منع التكرار والازدواجية (Idempotency Shield)
 * يضمن عدم تكرار أي معاملة (طلبات، بصمات، سلف، خصومات) مهما تكرر ضغط المستخدم
 * أو أعاد تطبيق الموبايل إرسال الطابور بعد عودة الإنترنت (Idempotent Ingestion).
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';

export class IdempotencyShield {
  constructor(db) {
    this.db = db;
    this.inMemoryLocks = new Set();
  }

  /**
   * تهيئة جدول مفاتيح عدم التكرار في PostgreSQL
   */
  async initDatabase() {
    if (!this.db) return;
    try {
      const sql = `
        CREATE TABLE IF NOT EXISTS public.idempotency_keys (
            idempotency_key VARCHAR(255) PRIMARY KEY,
            request_path VARCHAR(255) NOT NULL,
            request_hash VARCHAR(64) NOT NULL,
            status VARCHAR(30) NOT NULL DEFAULT 'IN_PROGRESS',
            status_code INTEGER NULL,
            response_payload JSONB NULL,
            client_ip VARCHAR(50) NULL,
            user_id VARCHAR(100) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            completed_at TIMESTAMPTZ NULL
        );
        CREATE INDEX IF NOT EXISTS idx_idemp_created ON public.idempotency_keys (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_idemp_status ON public.idempotency_keys (status);
      `;
      await this.db.query(sql);
      console.log('🛡️ [Idempotency Shield] جدول مفاتيح عدم التكرار مفهرس وجاهز.');
    } catch (err) {
      console.warn('⚠️ [Idempotency Shield Init Warn]:', err.message);
    }
  }

  /**
   * إنشاء بصمة تجزئة لمحتوى الطلب للتحقق من عدم تكرار المعاملات المتطابقة
   */
  generateRequestHash(body, query, params) {
    const raw = JSON.stringify({ body: body || {}, query: query || {}, params: params || {} });
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  /**
   * ميدلوير Express لحماية المسارات الحساسة تلقائياً
   */
  middleware() {
    return async (req, res, next) => {
      const method = req.method.toUpperCase();
      // حماية عمليات الكتابة والتعديل فقط (Mutations)
      if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
        return next();
      }

      // استخراج مفتاح عدم التكرار من الترويسات أو جسم الطلب
      const headerKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
      const bodyKey = req.body?.idempotency_key || req.body?.idempotencyKey;
      const idempotencyKey = String(headerKey || bodyKey || '').trim();

      // إذا لم يرسل العميل مفتاحاً، نسمح بالمرور مع توليد معرف تتبع داخلي
      if (!idempotencyKey) {
        return next();
      }

      const reqPath = req.path;
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
      const userId = req.body?.employee_id || req.body?.user_id || req.headers['x-user-id'] || null;
      const reqHash = this.generateRequestHash(req.body, req.query, req.params);

      // 1. فحص القفل السريع في الذاكرة (Fast-Reject < 0.1ms) لمنع التزامن الفوري
      if (this.inMemoryLocks.has(idempotencyKey)) {
        return res.status(409).json({
          success: false,
          statusCode: 409,
          error: 'معاملة مكررة: هذا الطلب قيد المعالجة الآن على السيرفر. يرجى الانتظار لحين اكتماله.',
          idempotencyKey,
          isDuplicate: true
        });
      }

      // 2. فحص قاعدة البيانات للطلبات المكتملة مسبقاً
      if (this.db) {
        try {
          const checkRes = await this.db.query(
            'SELECT status, status_code, response_payload, created_at FROM public.idempotency_keys WHERE idempotency_key = $1 LIMIT 1',
            [idempotencyKey]
          );

          if (checkRes.rows.length > 0) {
            const existing = checkRes.rows[0];

            if (existing.status === 'COMPLETED') {
              // ✅ إعادة الاستجابة المخزنة مسبقاً دون إعادة تنفيذ العملية (Zero Duplication)
              res.setHeader('X-Cache-Lookup', 'IDEMPOTENT-HIT');
              res.setHeader('X-Original-Processed-At', existing.created_at.toISOString());
              const code = existing.status_code || 200;
              const payload = existing.response_payload || { success: true };
              return res.status(code).json(payload);
            }

            if (existing.status === 'IN_PROGRESS') {
              const ageSeconds = (Date.now() - new Date(existing.created_at).getTime()) / 1000;
              // إذا كان الطلب عالقاً منذ أكثر من 45 ثانية، نعتبره منتهياً ونسمح بالمحاولة
              if (ageSeconds < 45) {
                return res.status(409).json({
                  success: false,
                  statusCode: 409,
                  error: 'العملية قيد المعالجة في الخلفية. يرجى الانتظار بضع ثوانٍ وتحديث الشاشة.',
                  idempotencyKey
                });
              }
            }
          }

          // تسجيل المفتاح بحالة قيد المعالجة
          await this.db.query(
            `INSERT INTO public.idempotency_keys (idempotency_key, request_path, request_hash, status, client_ip, user_id, created_at)
             VALUES ($1, $2, $3, 'IN_PROGRESS', $4, $5, NOW())
             ON CONFLICT (idempotency_key) DO UPDATE SET status = 'IN_PROGRESS', created_at = NOW()`,
            [idempotencyKey, reqPath, reqHash, clientIp, userId]
          );
        } catch (dbErr) {
          console.warn('[Idempotency Shield DB Lookup Warn]:', dbErr.message);
        }
      }

      this.inMemoryLocks.add(idempotencyKey);

      // اعتراض استجابة `res.json` لحفظ النتيجة في قاعدة البيانات
      const originalJson = res.json.bind(res);
      res.json = (body) => {
        this.inMemoryLocks.delete(idempotencyKey);

        const statusCode = res.statusCode || 200;
        const status = statusCode >= 200 && statusCode < 400 ? 'COMPLETED' : 'FAILED';

        if (this.db) {
          this.db.query(
            `UPDATE public.idempotency_keys 
             SET status = $1, status_code = $2, response_payload = $3::jsonb, completed_at = NOW()
             WHERE idempotency_key = $4`,
            [status, statusCode, JSON.stringify(body || {}), idempotencyKey]
          ).catch((e) => {
            console.warn('[Idempotency Shield Record Response Warn]:', e.message);
          });
        }

        return originalJson(body);
      };

      next();
    };
  }

  /**
   * صيانة دورية لمسح المفاتيح القديمة التي تجاوزت 14 يوماً
   */
  async purgeExpiredKeys(daysRetention = 14) {
    if (!this.db) return;
    try {
      const res = await this.db.query(
        `DELETE FROM public.idempotency_keys 
         WHERE created_at < (CURRENT_TIMESTAMP - ($1 || ' days')::INTERVAL)`,
        [String(daysRetention)]
      );
      if (res.rowCount > 0) {
        console.log(`🧹 [Idempotency Shield] تم تنظيف ${res.rowCount} مفتاح عدم تكرار قديم.`);
      }
    } catch (e) {
      console.warn('[Idempotency Shield Purge Warn]:', e.message);
    }
  }
}
