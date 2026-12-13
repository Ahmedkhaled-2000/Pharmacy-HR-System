/**
 * server/whatsapp-outbox.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك صندوق الصادر الموحد للواتساب، حارس انقطاع الجلسات، وخط أنابيب PDF الرواتب
 * - جدول PostgreSQL موحد (public.whatsapp_outbox_queue) يمنع ضياع أي رسالة عند فك الاقتران
 * - إفراغ تلقائي ذكي فور عودة اتصال أي جلسة (Auto-Drain on Reconnect) مع فحص التقادم
 * - حارس استباقي لانقطاع الجلسات (Session Down Guardian) عبر Socket.IO و dev_master
 * - خط أنابيب متدفق لإرسال كشوف الرواتب PDF مع Redis Cache وتتبع لحظي عبر Socket.IO
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';

const WA_GATEWAY_BASES = [
  process.env.WA_GATEWAY_BASE_URL ? process.env.WA_GATEWAY_BASE_URL.replace(/\/+$/, '') : null,
  'http://hr-whatsapp-server:3100',
  'http://127.0.0.1:3100'
].filter(Boolean);

const PDF_WORKER_BASES = [
  process.env.PDF_WORKER_BASE_URL ? process.env.PDF_WORKER_BASE_URL.replace(/\/+$/, '') : null,
  'http://hr-pdf-worker:3200',
  'http://127.0.0.1:3200'
].filter(Boolean);

const PDF_CACHE_TTL_SEC = 60 * 60; // 60 دقيقة
const SESSION_DOWN_ALERT_THRESHOLD_MS = 3 * 60 * 1000; // 3 دقائق
const SESSION_ALERT_COOLDOWN_MS = 30 * 60 * 1000; // 30 دقيقة بين تنبيهات نفس الجلسة

export function normalizeWaPhone(phone) {
  let clean = String(phone || '').replace(/\D/g, '');
  if (!clean) return '';
  if (clean.startsWith('00')) clean = clean.replace(/^00+/, '');
  if (clean.startsWith('01') && clean.length === 11) clean = '2' + clean;
  else if (clean.startsWith('1') && clean.length === 10) clean = '20' + clean;
  return clean;
}

export async function initWhatsAppOutboxSchema(db) {
  if (!db) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.whatsapp_outbox_queue (
        id BIGSERIAL PRIMARY KEY,
        source_module VARCHAR(64) NOT NULL DEFAULT 'general',
        session_id VARCHAR(64) NOT NULL DEFAULT 'hr_main',
        strict_session BOOLEAN NOT NULL DEFAULT FALSE,
        recipient_phone VARCHAR(32) NOT NULL,
        recipient_name VARCHAR(255) NULL,
        message_text TEXT NULL,
        media_type VARCHAR(32) NOT NULL DEFAULT 'text',
        media_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        dedupe_key VARCHAR(255) NULL,
        priority INT NOT NULL DEFAULT 5,
        status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
        retry_count INT NOT NULL DEFAULT 0,
        max_retries INT NOT NULL DEFAULT 12,
        next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NULL,
        last_error TEXT NULL,
        wa_message_id VARCHAR(160) NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_wa_outbox_due
        ON public.whatsapp_outbox_queue (status, next_retry_at, priority, id)
        WHERE status IN ('PENDING', 'FAILED_UNPAIRED');
      CREATE INDEX IF NOT EXISTS idx_wa_outbox_session
        ON public.whatsapp_outbox_queue (session_id, status);
      CREATE INDEX IF NOT EXISTS idx_wa_outbox_created
        ON public.whatsapp_outbox_queue (created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_outbox_dedupe_active
        ON public.whatsapp_outbox_queue (dedupe_key)
        WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING', 'FAILED_UNPAIRED');

      CREATE TABLE IF NOT EXISTS public.payroll_wa_batches (
        batch_id VARCHAR(80) PRIMARY KEY,
        session_id VARCHAR(64) NOT NULL DEFAULT 'hr_main',
        cycle_month VARCHAR(16) NULL,
        template_id VARCHAR(64) NULL,
        total_count INT NOT NULL DEFAULT 0,
        sent_count INT NOT NULL DEFAULT 0,
        failed_count INT NOT NULL DEFAULT 0,
        cache_hits INT NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
        items_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by VARCHAR(100) NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ NULL
      );
      CREATE INDEX IF NOT EXISTS idx_payroll_wa_batches_created
        ON public.payroll_wa_batches (created_at DESC);
    `);
    console.log('📬 [WhatsApp Outbox] جداول صندوق الصادر الموحد ودفعات الرواتب مهيأة ومفهرسة بنجاح.');
  } catch (err) {
    console.warn('⚠️ [WhatsApp Outbox Init Warn]:', err.message);
  }
}

export async function callWhatsAppGateway(endpointPath, body, { method = 'POST', timeoutMs = 10000 } = {}) {
  let lastError = 'تعذر الوصول لبوابة الواتساب';
  let lastStatus = 0;

  for (const base of WA_GATEWAY_BASES) {
    const url = `${base}${endpointPath}`;
    try {
      const resp = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method !== 'GET' ? { body: JSON.stringify(body || {}) } : {}),
        signal: AbortSignal.timeout(timeoutMs)
      });
      lastStatus = resp.status;
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && (data.success !== false)) {
        return { ok: true, status: resp.status, data };
      }
      lastError = data?.error || `HTTP ${resp.status}`;
      // إذا استجابت البوابة برفض صريح (مثل 503 غير مقترن أو 400 رقم خطأ)، لا داعي لتكرار localhost
      if (resp.status >= 400 && resp.status < 500 || resp.status === 503) {
        return { ok: false, status: resp.status, error: lastError, data };
      }
    } catch (err) {
      lastError = err?.message || 'fetch failed';
    }
  }
  return { ok: false, status: lastStatus || 503, error: lastError };
}

export async function renderPdfWithRedisCache(redis, html, cacheKey = null) {
  if (!html) return { ok: false, error: 'HTML مطلوب' };
  const t0 = Date.now();

  const effectiveKey = cacheKey
    ? `pdf:payslip:${cacheKey}`
    : `pdf:html:${crypto.createHash('sha1').update(String(html)).digest('hex')}`;

  if (redis) {
    try {
      const cached = await redis.get(effectiveKey);
      if (cached && cached.length > 512) {
        return { ok: true, pdfBase64: cached, cacheHit: true, renderMs: Date.now() - t0 };
      }
    } catch { }
  }

  // 1. محاولة التوليد عبر حاوية hr-pdf-worker المستقلة (Warm Chromium CDP Pool)
  for (const base of PDF_WORKER_BASES) {
    try {
      const resp = await fetch(`${base}/render-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html }),
        signal: AbortSignal.timeout(20000)
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.success && data.pdfBase64 && data.pdfBase64.length > 512) {
          if (redis) {
            redis.set(effectiveKey, data.pdfBase64, 'EX', PDF_CACHE_TTL_SEC).catch(() => { });
          }
          return { ok: true, pdfBase64: data.pdfBase64, cacheHit: false, renderMs: data.renderMs || (Date.now() - t0) };
        }
      }
    } catch { }
  }

  // 2. Fallback عبر بوابة الواتساب (Warm CDP Pool المدمج)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await callWhatsAppGateway('/render-pdf', { html }, { timeoutMs: 28000 });
    if (res.ok && res.data?.pdfBase64) {
      if (redis) {
        redis.set(effectiveKey, res.data.pdfBase64, 'EX', PDF_CACHE_TTL_SEC).catch(() => { });
      }
      return { ok: true, pdfBase64: res.data.pdfBase64, cacheHit: false, renderMs: Date.now() - t0 };
    }
  }
  return { ok: false, error: 'فشل توليد ملف PDF عبر خادم الواتساب' };
}

export async function enqueueWhatsAppOutbox(db, item = {}) {
  if (!db) return null;
  const phone = normalizeWaPhone(item.recipientPhone || item.phone);
  if (!phone || phone.length < 8) return null;

  const sessionId = String(item.sessionId || 'hr_main').trim() || 'hr_main';
  const sourceModule = String(item.sourceModule || 'general').slice(0, 64);
  const mediaType = item.pdfBase64
    ? 'pdf_base64'
    : (item.pdfHtml ? 'pdf_html' : (item.imageUrl || (Array.isArray(item.images) && item.images.length > 0) ? 'image' : 'text'));

  const mediaPayload = {
    ...(item.pdfHtml ? { pdfHtml: item.pdfHtml } : {}),
    ...(item.pdfBase64 ? { pdfBase64: item.pdfBase64 } : {}),
    ...(item.fileName ? { fileName: item.fileName } : {}),
    ...(item.requirePdf ? { requirePdf: Boolean(item.requirePdf) } : {}),
    ...(item.cacheKey ? { cacheKey: item.cacheKey } : {}),
    ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
    ...(Array.isArray(item.images) && item.images.length > 0 ? { images: item.images } : {})
  };

  const status = item.unpaired ? 'FAILED_UNPAIRED' : 'PENDING';
  const nextRetrySec = item.unpaired ? 90 : 30;
  const expiresSql = item.expiresInHours
    ? `NOW() + (${Math.max(1, Number(item.expiresInHours) || 24)} || ' hours')::interval`
    : 'NULL';

  try {
    const res = await db.query(
      `INSERT INTO public.whatsapp_outbox_queue (
        source_module, session_id, strict_session, recipient_phone, recipient_name,
        message_text, media_type, media_payload, dedupe_key, priority, status,
        next_retry_at, expires_at, last_error, metadata
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8::jsonb, $9, $10, $11,
        NOW() + ($12 || ' seconds')::interval, ${expiresSql}, $13, $14::jsonb
      )
      ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING', 'FAILED_UNPAIRED')
      DO UPDATE SET
        last_error = COALESCE(EXCLUDED.last_error, public.whatsapp_outbox_queue.last_error),
        status = EXCLUDED.status,
        updated_at = NOW()
      RETURNING id, status`,
      [
        sourceModule,
        sessionId,
        Boolean(item.strictSession),
        phone,
        item.recipientName || null,
        item.message || '',
        mediaType,
        JSON.stringify(mediaPayload),
        item.dedupeKey || null,
        Number(item.priority) || 5,
        status,
        String(nextRetrySec),
        item.lastError || null,
        JSON.stringify(item.metadata || {})
      ]
    );
    return res.rows[0] || null;
  } catch (err) {
    console.warn('[WhatsApp Outbox Enqueue Warn]:', err.message);
    return null;
  }
}

export async function sendThroughGatewayWithOutbox({
  db,
  redis = null,
  sessionId = 'hr_main',
  strictSession = false,
  phone,
  recipientName = null,
  message = '',
  pdfHtml = null,
  pdfBase64 = null,
  fileName = null,
  requirePdf = false,
  cacheKey = null,
  imageUrl = null,
  images = null,
  sourceModule = 'general',
  dedupeKey = null,
  priority = 5,
  expiresInHours = null,
  metadata = {}
}) {
  const cleanPhone = normalizeWaPhone(phone);
  if (!cleanPhone || cleanPhone.length < 9) {
    return { success: false, error: 'رقم الهاتف غير صالح' };
  }

  let resolvedPdfBase64 = pdfBase64 || null;
  if (!resolvedPdfBase64 && pdfHtml && redis && cacheKey) {
    const rendered = await renderPdfWithRedisCache(redis, pdfHtml, cacheKey);
    if (rendered.ok && rendered.pdfBase64) {
      resolvedPdfBase64 = rendered.pdfBase64;
    }
  }

  const payload = {
    sessionId,
    strictSession: Boolean(strictSession),
    phone: cleanPhone,
    message: message || '',
    ...(resolvedPdfBase64 ? { pdfBase64: resolvedPdfBase64, fileName: fileName || 'document.pdf' } : {}),
    ...(!resolvedPdfBase64 && pdfHtml ? { pdfHtml, fileName: fileName || 'document.pdf' } : {}),
    ...(requirePdf ? { requirePdf: true } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(Array.isArray(images) && images.length > 0 ? { images } : {})
  };

  const timeoutMs = (pdfHtml && !resolvedPdfBase64) ? 30000 : 8000;
  const res = await callWhatsAppGateway('/send', payload, { timeoutMs });

  if (res.ok && res.data?.success) {
    return {
      success: true,
      messageId: res.data.messageId || null,
      sessionId: res.data.sessionId || sessionId,
      usedFallback: Boolean(res.data.usedFallback)
    };
  }

  const isUnpairedOrDown = res.status === 503 || String(res.error || '').includes('غير متصل') || String(res.error || '').includes('fetch failed');
  const queuedRow = await enqueueWhatsAppOutbox(db, {
    sessionId,
    strictSession,
    recipientPhone: cleanPhone,
    recipientName,
    message,
    pdfHtml: resolvedPdfBase64 ? null : pdfHtml,
    pdfBase64: resolvedPdfBase64,
    fileName,
    requirePdf,
    cacheKey,
    imageUrl,
    images,
    sourceModule,
    dedupeKey,
    priority,
    expiresInHours,
    unpaired: isUnpairedOrDown,
    lastError: res.error,
    metadata
  });

  return {
    success: false,
    queued: Boolean(queuedRow),
    outboxId: queuedRow?.id || null,
    unpaired: isUnpairedOrDown,
    error: res.error || 'فشل إرسال الرسالة'
  };
}

// ── محرك التفريغ التلقائي وحارس الجلسات (Outbox Drain & Session Down Guardian) ─────
export class WhatsAppOutboxService {
  constructor({ db, io, redis = null, getSettingsFromStorage = null, storageKey = 'pharmacy-tracker-data' } = {}) {
    this.db = db;
    this.io = io;
    this.redis = redis;
    this.getSettingsFromStorage = getSettingsFromStorage;
    this.storageKey = storageKey;
    this.isDraining = false;
    this.drainTimer = null;
    this.guardianTimer = null;
    this.sessionHealthState = new Map(); // sessionId -> { status, downSince, lastAlertAt, phone, deviceName, lastError }
    this.activePayrollBatches = new Map();
  }

  start() {
    if (this.drainTimer || this.guardianTimer) return;
    this.drainTimer = setInterval(() => {
      this.drainDueQueue({ limit: 10 }).catch((e) => console.warn('[WA Outbox Drain Warn]:', e.message));
    }, 20000);
    if (typeof this.drainTimer.unref === 'function') this.drainTimer.unref();

    this.guardianTimer = setInterval(() => {
      this.checkSessionsHealth().catch((e) => console.warn('[WA Guardian Warn]:', e.message));
    }, 45000);
    if (typeof this.guardianTimer.unref === 'function') this.guardianTimer.unref();

    setTimeout(() => {
      this.checkSessionsHealth().catch(() => { });
    }, 8000);

    console.log('🛡️ [WA Outbox & Session Guardian] تم تشغيل محرك التفريغ التلقائي ومراقبة استقرار الجلسات 24/7.');
  }

  stop() {
    if (this.drainTimer) { clearInterval(this.drainTimer); this.drainTimer = null; }
    if (this.guardianTimer) { clearInterval(this.guardianTimer); this.guardianTimer = null; }
  }

  async isRequestStillPending(requestId) {
    if (!this.db || !requestId) return true;
    try {
      const r = await this.db.query(`SELECT status FROM public.requests WHERE id = $1 LIMIT 1`, [String(requestId)]);
      if (r.rows.length === 0) return true;
      const st = String(r.rows[0].status || '').toUpperCase();
      return st === '' || st.startsWith('PENDING');
    } catch {
      return true;
    }
  }

  async drainDueQueue({ sessionId = null, limit = 15, forceAllUnpaired = false } = {}) {
    if (!this.db || this.isDraining) return { processed: 0, sent: 0, expired: 0, failed: 0 };
    this.isDraining = true;

    let processed = 0;
    let sent = 0;
    let expired = 0;
    let failed = 0;

    try {
      const dueCondition = forceAllUnpaired
        ? `status IN ('PENDING', 'FAILED_UNPAIRED')`
        : `status IN ('PENDING', 'FAILED_UNPAIRED') AND next_retry_at <= NOW()`;
      const sessionFilter = sessionId ? `AND session_id = $2` : '';
      const params = sessionId ? [limit, sessionId] : [limit];

      const client = await this.db.connect();
      let rows = [];
      try {
        await client.query('BEGIN');
        const sel = await client.query(
          `SELECT * FROM public.whatsapp_outbox_queue
           WHERE ${dueCondition} ${sessionFilter}
           ORDER BY priority ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED`,
          params
        );
        rows = sel.rows;
        if (rows.length > 0) {
          const ids = rows.map((r) => r.id);
          await client.query(
            `UPDATE public.whatsapp_outbox_queue SET status = 'PROCESSING', updated_at = NOW() WHERE id = ANY($1::bigint[])`,
            [ids]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => { });
        throw txErr;
      } finally {
        client.release();
      }

      for (const row of rows) {
        processed++;
        // 1. فحص انتهاء الصلاحية الزمني
        if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
          await this.db.query(
            `UPDATE public.whatsapp_outbox_queue SET status = 'EXPIRED', last_error = 'تجاوز نافذة الصلاحية الزمنية', updated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          expired++;
          continue;
        }

        // 2. فحص تقادم طلبات HR المعلقة (لا ترسل طلبات تم حسمها مسبقاً)
        if (row.source_module === 'hr_request' && row.metadata?.requestId) {
          const stillPending = await this.isRequestStillPending(row.metadata.requestId);
          if (!stillPending) {
            await this.db.query(
              `UPDATE public.whatsapp_outbox_queue SET status = 'EXPIRED', last_error = 'تم البت في الطلب بالفعل قبل إعادة الإرسال', updated_at = NOW() WHERE id = $1`,
              [row.id]
            );
            expired++;
            continue;
          }
        }

        const media = row.media_payload || {};
        let pdfBase64 = media.pdfBase64 || null;
        if (!pdfBase64 && media.pdfHtml && this.redis && media.cacheKey) {
          const cached = await renderPdfWithRedisCache(this.redis, media.pdfHtml, media.cacheKey);
          if (cached.ok) pdfBase64 = cached.pdfBase64;
        }

        const gwRes = await callWhatsAppGateway('/send', {
          sessionId: row.session_id || 'hr_main',
          strictSession: Boolean(row.strict_session),
          phone: row.recipient_phone,
          message: row.message_text || '',
          ...(pdfBase64 ? { pdfBase64, fileName: media.fileName || 'document.pdf' } : {}),
          ...(!pdfBase64 && media.pdfHtml ? { pdfHtml: media.pdfHtml, fileName: media.fileName || 'document.pdf' } : {}),
          ...(media.requirePdf ? { requirePdf: true } : {}),
          ...(media.imageUrl ? { imageUrl: media.imageUrl } : {}),
          ...(Array.isArray(media.images) ? { images: media.images } : {})
        }, { timeoutMs: (media.pdfHtml && !pdfBase64) ? 28000 : 8000 });

        if (gwRes.ok && gwRes.data?.success) {
          await this.db.query(
            `UPDATE public.whatsapp_outbox_queue
             SET status = 'SENT', wa_message_id = $2, last_error = NULL, sent_at = NOW(), updated_at = NOW()
             WHERE id = $1`,
            [row.id, gwRes.data.messageId || null]
          );
          sent++;
        } else {
          const nextRetry = Number(row.retry_count || 0) + 1;
          const maxRetries = Number(row.max_retries || 12);
          const isUnpaired = gwRes.status === 503 || String(gwRes.error || '').includes('غير متصل');
          const nextStatus = (!isUnpaired && nextRetry >= maxRetries)
            ? 'DEAD_LETTER'
            : (isUnpaired ? 'FAILED_UNPAIRED' : 'PENDING');
          const backoffSec = isUnpaired ? 120 : Math.min(Math.pow(2, Math.min(nextRetry, 8)) * 10, 1800);

          await this.db.query(
            `UPDATE public.whatsapp_outbox_queue
             SET retry_count = $2,
                 status = $3,
                 next_retry_at = NOW() + ($4 || ' seconds')::interval,
                 last_error = $5,
                 updated_at = NOW()
             WHERE id = $1`,
            [row.id, nextRetry, nextStatus, String(backoffSec), gwRes.error || 'فشل الإرسال']
          );
          failed++;
        }

        if (processed < rows.length) {
          await new Promise((r) => setTimeout(r, 1100));
        }
      }
    } finally {
      this.isDraining = false;
    }

    if (sent > 0 && this.io) {
      this.io.emit('wa:outbox_updated', { processed, sent, expired, failed, timestamp: new Date().toISOString() });
    }
    return { processed, sent, expired, failed };
  }

  async handleSessionEvent(payload = {}) {
    const sessionId = String(payload.sessionId || '').trim();
    if (!sessionId) return;
    const now = Date.now();
    const prev = this.sessionHealthState.get(sessionId) || {};

    if (payload.event === 'CONNECTED') {
      this.sessionHealthState.set(sessionId, {
        sessionId,
        status: 'CONNECTED',
        phone: payload.phone || prev.phone || '',
        deviceName: payload.deviceName || prev.deviceName || '',
        downSince: null,
        lastAlertAt: prev.lastAlertAt || 0,
        lastError: null,
        updatedAt: new Date(now).toISOString()
      });
      if (this.io) {
        this.io.emit('wa:session_health', { sessions: this.getGuardianSnapshot(), event: 'CONNECTED', sessionId });
      }
      // تفريغ تلقائي فوري لرسائل الجلسة العائدة (أو الكل إذا كانت hr_main الاحتياطية)
      setTimeout(() => {
        this.drainDueQueue({
          sessionId: sessionId === 'hr_main' ? null : sessionId,
          limit: 25,
          forceAllUnpaired: true
        }).catch(() => { });
      }, 1500);
    } else if (payload.event === 'DISCONNECTED') {
      const downSince = prev.downSince || now;
      this.sessionHealthState.set(sessionId, {
        sessionId,
        status: 'DISCONNECTED',
        phone: payload.phone || prev.phone || '',
        deviceName: prev.deviceName || '',
        downSince,
        lastAlertAt: prev.lastAlertAt || 0,
        lastError: payload.error || 'انقطع الاتصال',
        isLoggedOut: Boolean(payload.isLoggedOut),
        updatedAt: new Date(now).toISOString()
      });
      if (payload.isLoggedOut) {
        await this.maybeNotifySessionDown(sessionId, this.sessionHealthState.get(sessionId), true);
      }
      if (this.io) {
        this.io.emit('wa:session_health', { sessions: this.getGuardianSnapshot(), event: 'DISCONNECTED', sessionId });
      }
    }
  }

  async checkSessionsHealth() {
    const res = await callWhatsAppGateway('/sessions', null, { method: 'GET', timeoutMs: 5000 });
    if (!res.ok || !Array.isArray(res.data?.sessions)) {
      return this.getGuardianSnapshot();
    }

    const now = Date.now();
    for (const s of res.data.sessions) {
      const prev = this.sessionHealthState.get(s.sessionId) || {};
      const isUp = s.status === 'CONNECTED';
      const wasTrackedOrPaired = Boolean(prev.status === 'CONNECTED' || s.sessionId === 'hr_main' || s.sessionId === 'procurement' || s.consecutiveFailures > 0 || s.lastConnectedAt);

      if (isUp) {
        this.sessionHealthState.set(s.sessionId, {
          sessionId: s.sessionId,
          status: 'CONNECTED',
          phone: s.phone || '',
          deviceName: s.deviceName || '',
          downSince: null,
          lastAlertAt: prev.lastAlertAt || 0,
          lastError: null,
          updatedAt: new Date(now).toISOString()
        });
      } else {
        const downSince = wasTrackedOrPaired ? (prev.downSince || now) : null;
        const entry = {
          sessionId: s.sessionId,
          status: s.status || 'DISCONNECTED',
          phone: s.phone || prev.phone || '',
          deviceName: s.deviceName || prev.deviceName || '',
          downSince,
          lastAlertAt: prev.lastAlertAt || 0,
          lastError: s.lastError || prev.lastError || null,
          updatedAt: new Date(now).toISOString()
        };
        this.sessionHealthState.set(s.sessionId, entry);

        if (downSince && (now - downSince) >= SESSION_DOWN_ALERT_THRESHOLD_MS) {
          await this.maybeNotifySessionDown(s.sessionId, entry, false);
        }
      }
    }

    const snap = this.getGuardianSnapshot();
    if (this.io) {
      this.io.emit('wa:session_health', { sessions: snap, pdfEngine: res.data?.pdfEngine || null });
    }
    return snap;
  }

  async maybeNotifySessionDown(sessionId, entry, immediate = false) {
    const now = Date.now();
    if (!entry) return;
    if (!immediate && entry.lastAlertAt && (now - entry.lastAlertAt) < SESSION_ALERT_COOLDOWN_MS) return;
    if (immediate && entry.lastAlertAt && (now - entry.lastAlertAt) < 5 * 60 * 1000) return;

    entry.lastAlertAt = now;
    const downMins = entry.downSince ? Math.max(1, Math.round((now - entry.downSince) / 60000)) : 0;

    // اختيار جلسة بديلة لإرسال التنبيه (dev_master أو hr_main إن كانت متصلة)
    const alertSession = sessionId === 'hr_main' ? 'dev_master' : 'hr_main';
    let targetPhone = '';
    if (typeof this.getSettingsFromStorage === 'function') {
      try {
        const state = await this.getSettingsFromStorage(this.storageKey);
        targetPhone = normalizeWaPhone(
          state?.orgSettings?.biometricWhatsAppAlerts?.ownerWhatsAppNumber ||
          state?.orgSettings?.ownerPhone ||
          state?.orgSettings?.biometricWhatsAppAlerts?.recipientPhones?.[0] ||
          ''
        );
      } catch { }
    }
    if (!targetPhone) return;

    const msg =
`🚨 *تنبيه حارس الواتساب (Session Down Guardian)*
━━━━━━━━━━━━━━━━━━
• الجلسة المتأثرة: *${sessionId}*
• الحالة الحالية: *${entry.status}*${downMins > 0 ? ` (منذ ${downMins} دقيقة)` : ''}
• السبب: ${entry.lastError || 'انقطاع اتصال أو فك اقتران من الهاتف'}

⚡ تم تفعيل صندوق الحفظ التلقائي \`whatsapp_outbox_queue\` لحفظ الرسائل ومنع ضياعها حتى إعادة الاقتران من لوحة النظام.`;

    await callWhatsAppGateway('/send', {
      sessionId: alertSession,
      strictSession: alertSession === 'dev_master',
      phone: targetPhone,
      message: msg
    }, { timeoutMs: 6000 }).catch(() => { });
  }

  getGuardianSnapshot() {
    const now = Date.now();
    return Array.from(this.sessionHealthState.values()).map((e) => ({
      ...e,
      downMinutes: e.downSince ? Math.max(0, Math.round((now - e.downSince) / 60000)) : 0,
      isAlerting: Boolean(e.status !== 'CONNECTED' && e.downSince)
    }));
  }

  // ── خط أنابيب إرسال كشوف الرواتب PDF (Pipelined Pre-Rendering + Live Tracker) ──
  async startPayrollWhatsAppBatch({
    sessionId = 'hr_main',
    cycleMonth = '',
    templateId = '',
    items = [],
    createdBy = 'ADMIN',
    retryBatchId = null
  }) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('قائمة الموظفين للإرسال فارغة.');
    }

    const gwStatus = await callWhatsAppGateway(`/status?sessionId=${encodeURIComponent(sessionId)}`, null, { method: 'GET', timeoutMs: 5000 });
    const isConnected = gwStatus.ok && gwStatus.data?.status === 'CONNECTED';
    if (!isConnected && sessionId !== 'hr_main') {
      const hrFallback = await callWhatsAppGateway('/status?sessionId=hr_main', null, { method: 'GET', timeoutMs: 5000 });
      if (!(hrFallback.ok && hrFallback.data?.status === 'CONNECTED')) {
        throw new Error(`جلسة الواتساب (${sessionId}) غير متصلة حالياً. يرجى الاقتران أولاً.`);
      }
    } else if (!isConnected) {
      throw new Error(`واتساب إدارة الـ HR (${sessionId}) غير متصل بالهاتف حالياً. يرجى مسح QR أو الربط برقم الهاتف أولاً.`);
    }

    const batchId = retryBatchId || `PAYWA_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const normalizedItems = items.map((it, idx) => ({
      index: idx,
      empId: it.empId || null,
      empName: it.empName || 'موظف',
      phone: normalizeWaPhone(it.phone),
      message: it.message || '',
      fileName: it.fileName || `كشف_مرتب_${idx + 1}.pdf`,
      requirePdf: Boolean(it.requirePdf),
      cacheKey: it.cacheKey || null,
      status: 'QUEUED',
      cacheHit: false,
      renderMs: null,
      error: null,
      sentAt: null
    }));

    const batchRecord = {
      batchId,
      sessionId,
      cycleMonth,
      templateId,
      totalCount: normalizedItems.length,
      sentCount: 0,
      failedCount: 0,
      cacheHits: 0,
      avgRenderMs: 0,
      status: 'RUNNING',
      createdAt: new Date().toISOString(),
      finishedAt: null,
      items: normalizedItems,
      _sourceItems: items
    };
    if (this.activePayrollBatches.size >= 20) {
      const firstBatchKey = this.activePayrollBatches.keys().next().value;
      if (firstBatchKey) this.activePayrollBatches.delete(firstBatchKey);
    }
    this.activePayrollBatches.set(batchId, batchRecord);

    if (this.db) {
      await this.db.query(
        `INSERT INTO public.payroll_wa_batches (batch_id, session_id, cycle_month, template_id, total_count, status, items_jsonb, created_by)
         VALUES ($1, $2, $3, $4, $5, 'RUNNING', $6::jsonb, $7)
         ON CONFLICT (batch_id) DO UPDATE SET
           total_count = EXCLUDED.total_count,
           sent_count = 0,
           failed_count = 0,
           status = 'RUNNING',
           items_jsonb = EXCLUDED.items_jsonb,
           finished_at = NULL`,
        [batchId, sessionId, cycleMonth || null, templateId || null, normalizedItems.length, JSON.stringify(normalizedItems), createdBy]
      ).catch(() => { });
    }

    const broadcastProgress = (activeItem = null) => {
      if (this.io) {
        this.io.emit('payroll_wa:batch_progress', {
          batchId,
          sessionId,
          cycleMonth,
          totalCount: batchRecord.totalCount,
          sentCount: batchRecord.sentCount,
          failedCount: batchRecord.failedCount,
          cacheHits: batchRecord.cacheHits,
          avgRenderMs: batchRecord.avgRenderMs,
          status: batchRecord.status,
          activeItem,
          items: batchRecord.items
        });
      }
    };

    broadcastProgress(null);

    // تشغيل خط الأنابيب غير متزامن في الخلفية
    (async () => {
      const preRenderMap = new Map();
      const triggerPreRender = (idx) => {
        if (idx < 0 || idx >= items.length || preRenderMap.has(idx)) return;
        const src = items[idx];
        const dst = batchRecord.items[idx];
        if (!src || src.pdfBase64 || !src.pdfHtml) return;
        const promise = (async () => {
          dst.status = 'RENDERING_PDF';
          broadcastProgress(dst);
          const rendered = await renderPdfWithRedisCache(this.redis, src.pdfHtml, src.cacheKey);
          if (rendered.ok) {
            dst.renderMs = rendered.renderMs ?? null;
            if (typeof dst.renderMs === 'number') {
              const renderedItems = batchRecord.items.filter((x) => typeof x.renderMs === 'number');
              if (renderedItems.length > 0) {
                batchRecord.avgRenderMs = Math.round(renderedItems.reduce((a, b) => a + b.renderMs, 0) / renderedItems.length);
              }
            }
            if (rendered.cacheHit) {
              dst.cacheHit = true;
              batchRecord.cacheHits++;
            }
          }
          return rendered;
        })();
        preRenderMap.set(idx, promise);
      };

      // تسخين أول عنصرين بالتوازي
      triggerPreRender(0);
      triggerPreRender(1);

      for (let i = 0; i < items.length; i++) {
        const src = items[i];
        const dst = batchRecord.items[i];

        triggerPreRender(i + 1);
        triggerPreRender(i + 2);

        if (!dst.phone || dst.phone.length < 9) {
          dst.status = 'FAILED';
          dst.error = 'رقم الهاتف غير صالح';
          batchRecord.failedCount++;
          broadcastProgress(dst);
          continue;
        }

        try {
          // مهلة Anti-Ban الآمنة تتزامن مع تجهيز ملفات الموظفين القادمين
          if (i > 0) {
            const delayMs = 2400 + Math.floor(Math.random() * 1800);
            await new Promise((r) => setTimeout(r, delayMs));
          }

          let pdfBase64 = src.pdfBase64 || null;
          if (!pdfBase64 && src.pdfHtml) {
            const renderOut = preRenderMap.has(i)
              ? await preRenderMap.get(i)
              : await renderPdfWithRedisCache(this.redis, src.pdfHtml, src.cacheKey);
            preRenderMap.delete(i);
            if (renderOut?.ok && renderOut.pdfBase64) {
              pdfBase64 = renderOut.pdfBase64;
              if (dst.renderMs == null && typeof renderOut.renderMs === 'number') {
                dst.renderMs = renderOut.renderMs;
              }
            }
          }

          if (dst.requirePdf && !pdfBase64) {
            dst.status = 'FAILED';
            dst.error = 'تعذر توليد ملف PDF لكشف المرتب';
            batchRecord.failedCount++;
            broadcastProgress(dst);
            continue;
          }

          dst.status = 'SENDING';
          broadcastProgress(dst);

          const sendRes = await callWhatsAppGateway('/send', {
            sessionId,
            phone: dst.phone,
            message: src.message || '',
            ...(pdfBase64 ? { pdfBase64, fileName: dst.fileName } : {}),
            ...(dst.requirePdf ? { requirePdf: true } : {})
          }, { timeoutMs: 15000 });

          if (sendRes.ok && sendRes.data?.success) {
            dst.status = 'SENT';
            dst.sentAt = new Date().toISOString();
            batchRecord.sentCount++;
          } else {
            dst.status = 'FAILED';
            dst.error = sendRes.error || 'فشل الإرسال';
            batchRecord.failedCount++;

            // حفظ تلقائي في Outbox إذا كان السبب انقطاع الاقتران
            if (sendRes.status === 503) {
              await enqueueWhatsAppOutbox(this.db, {
                sessionId,
                recipientPhone: dst.phone,
                recipientName: dst.empName,
                message: src.message || '',
                pdfBase64,
                pdfHtml: pdfBase64 ? null : src.pdfHtml,
                fileName: dst.fileName,
                requirePdf: dst.requirePdf,
                cacheKey: src.cacheKey,
                sourceModule: 'payroll_payslip',
                dedupeKey: `payroll_${batchId}_${dst.empId || dst.phone}`,
                priority: 3,
                unpaired: true,
                lastError: sendRes.error,
                metadata: { batchId, empId: dst.empId, cycleMonth }
              });
            }
          }
          broadcastProgress(dst);
        } catch (itemErr) {
          dst.status = 'FAILED';
          dst.error = itemErr.message;
          batchRecord.failedCount++;
          broadcastProgress(dst);
        }

        // تحديث دوري في PostgreSQL كل 5 عناصر أو عند النهاية
        if (this.db && ((i + 1) % 5 === 0 || i === items.length - 1)) {
          await this.db.query(
            `UPDATE public.payroll_wa_batches
             SET sent_count = $2, failed_count = $3, cache_hits = $4, items_jsonb = $5::jsonb
             WHERE batch_id = $1`,
            [batchId, batchRecord.sentCount, batchRecord.failedCount, batchRecord.cacheHits, JSON.stringify(batchRecord.items)]
          ).catch(() => { });
        }
      }

      batchRecord.status = batchRecord.failedCount > 0 && batchRecord.sentCount === 0 ? 'FAILED' : 'COMPLETED';
      batchRecord.finishedAt = new Date().toISOString();
      if (this.db) {
        await this.db.query(
          `UPDATE public.payroll_wa_batches
           SET sent_count = $2, failed_count = $3, cache_hits = $4, status = $5, items_jsonb = $6::jsonb, finished_at = NOW()
           WHERE batch_id = $1`,
          [batchId, batchRecord.sentCount, batchRecord.failedCount, batchRecord.cacheHits, batchRecord.status, JSON.stringify(batchRecord.items)]
        ).catch(() => { });
      }
      broadcastProgress(null);
    })();

    return { batchId, totalCount: normalizedItems.length, status: 'RUNNING' };
  }
}

// ── تسجيل مسارات الـ API لصندوق الصادر، حارس الجلسات، ودُفعات الرواتب ──────────
export function registerWhatsAppOutboxRoutes({ app, db, io, redis, outboxService, verifyClientRequest, getSettingsFromStorage, storageKey, dispatchRequestWhatsAppAlert }) {
  if (!app) return;

  // 1. Webhook داخلي من بوابة الواتساب (3100) عند تغير حالة أي جلسة أو تقدم دفعة
  app.post('/api/internal/whatsapp/session-event', async (req, res) => {
    try {
      await outboxService.handleSessionEvent(req.body || {});
      return res.json({ success: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/internal/whatsapp/bulk-progress', (req, res) => {
    if (io) io.emit('whatsapp:bulk_progress', req.body || {});
    return res.json({ success: true });
  });

  // 2. مراقبة صحة الجلسات (Session Down Guardian)
  app.get('/api/whatsapp/sessions/monitor', async (req, res) => {
    try {
      const sessions = await outboxService.checkSessionsHealth();
      const gwHealth = await callWhatsAppGateway('/health', null, { method: 'GET', timeoutMs: 4000 });
      return res.json({
        success: true,
        sessions,
        pdfEngine: gwHealth.data?.pdfEngine || null,
        uptimeSeconds: gwHealth.data?.uptimeSeconds || 0
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. حصر شامل لجميع الرسائل غير المرسلة عبر كافة جداول المنظومة
  app.get('/api/whatsapp/outbox/inventory', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });

    try {
      const [outboxSummary, outboxItems, reqSummary, reqPendingItems, procSummary, dailySummaryFailed, guardianSessions] = await Promise.all([
        db.query(`
          SELECT status, source_module, COUNT(*)::int AS count
          FROM public.whatsapp_outbox_queue
          GROUP BY 1, 2 ORDER BY 3 DESC
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT id, source_module, session_id, recipient_phone, recipient_name, LEFT(message_text, 140) AS message_preview,
                 media_type, status, retry_count, last_error, metadata, created_at, next_retry_at
          FROM public.whatsapp_outbox_queue
          WHERE status IN ('PENDING', 'FAILED_UNPAIRED', 'DEAD_LETTER')
          ORDER BY priority ASC, created_at DESC
          LIMIT 100
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT d.dispatch_status, COUNT(*)::int AS dispatches_count, COUNT(DISTINCT d.request_id)::int AS unique_requests
          FROM public.whatsapp_request_dispatches d
          GROUP BY 1
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT DISTINCT ON (d.request_id)
            d.request_id, d.request_type, COALESCE(r.status, 'UNKNOWN') AS current_req_status,
            d.request_snapshot->>'employeeName' AS emp_name,
            d.request_snapshot->>'branchName' AS branch_name,
            COALESCE(d.request_snapshot->>'date', d.request_snapshot->>'startDate', '') AS req_date,
            d.error_message, MAX(d.created_at) OVER (PARTITION BY d.request_id) AS failed_at
          FROM public.whatsapp_request_dispatches d
          LEFT JOIN public.requests r ON r.id = d.request_id
          WHERE d.dispatch_status = 'FAILED'
          ORDER BY d.request_id, d.created_at DESC
          LIMIT 100
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT COALESCE(filters_json->>'branchId', 'none') AS branch_id,
                 COUNT(*)::int AS unsent_count,
                 COUNT(DISTINCT (filters_json->>'orderId'))::int AS unique_orders,
                 MIN(created_at) AS first_at,
                 MAX(created_at) AS last_at
          FROM public.outstock_procurement_wa_dispatches
          WHERE dispatch_source = 'realtime_order' AND (wa_message_id IS NULL OR wa_message_id = '')
          GROUP BY 1 ORDER BY 2 DESC
        `).catch(() => ({ rows: [] })),
        db.query(`
          SELECT id, dispatch_date, report_date, dispatch_type, status, recipient_count, details, dispatched_at
          FROM public.daily_summary_dispatches
          WHERE status != 'success'
          ORDER BY dispatched_at DESC LIMIT 30
        `).catch(() => ({ rows: [] })),
        outboxService.checkSessionsHealth().catch(() => [])
      ]);

      const procRecentFailed = await db.query(`
        SELECT DISTINCT ON (COALESCE(filters_json->>'orderId', id))
          id, batch_code, recipient_phone, filters_json->>'branchId' AS branch_id,
          filters_json->>'orderId' AS order_id, items_count, created_at
        FROM public.outstock_procurement_wa_dispatches
        WHERE dispatch_source = 'realtime_order' AND (wa_message_id IS NULL OR wa_message_id = '')
        ORDER BY COALESCE(filters_json->>'orderId', id), created_at DESC
        LIMIT 30
      `).catch(() => ({ rows: [] }));

      return res.json({
        success: true,
        outboxQueue: {
          summary: outboxSummary.rows,
          pendingItems: outboxItems.rows
        },
        requestDispatches: {
          summary: reqSummary.rows,
          failedItems: reqPendingItems.rows
        },
        procurementDispatches: {
          byBranch: procSummary.rows,
          recentFailed: procRecentFailed.rows
        },
        dailySummaryFailed: dailySummaryFailed.rows,
        sessions: guardianSessions
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. تفريغ فوري لصندوق الصادر الموحد + إعادة إرسال الطلبات التي ما زالت معلقة فعلياً
  app.post('/api/whatsapp/outbox/drain', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    try {
      const { sessionId = null, includePendingRequests = true } = req.body || {};
      const outboxRes = await outboxService.drainDueQueue({ sessionId, limit: 30, forceAllUnpaired: true });

      let requestsRetried = 0;
      if (includePendingRequests && db && typeof dispatchRequestWhatsAppAlert === 'function' && typeof getSettingsFromStorage === 'function') {
        const failedPending = await db.query(`
          SELECT DISTINCT d.request_id, d.request_snapshot
          FROM public.whatsapp_request_dispatches d
          INNER JOIN public.requests r ON r.id = d.request_id
          WHERE d.dispatch_status = 'FAILED'
            AND UPPER(COALESCE(r.status, '')) IN ('', 'PENDING', 'PENDING_ADMIN', 'PENDING_BRANCH')
          LIMIT 25
        `).catch(() => ({ rows: [] }));

        for (const row of failedPending.rows) {
          const reqObj = row.request_snapshot;
          if (!reqObj?.id) continue;
          const dr = await dispatchRequestWhatsAppAlert({
            db,
            storageKey,
            getSettingsFromStorage,
            request: reqObj,
            triggerSource: 'outbox_recovery'
          }).catch(() => ({ dispatched: false }));
          if (dr?.dispatched) requestsRetried++;
        }
      }

      return res.json({
        success: true,
        outbox: outboxRes,
        requestsRetried
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. إعادة محاولة عنصر محدد أو أرشفة العناصر المنتهية
  app.post('/api/whatsapp/outbox/retry/:id', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) return res.status(401).json({ success: false, error: 'Unauthorized' });
    if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
    try {
      await db.query(
        `UPDATE public.whatsapp_outbox_queue SET status = 'PENDING', next_retry_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [Number(req.params.id)]
      );
      const drainRes = await outboxService.drainDueQueue({ limit: 5, forceAllUnpaired: false });
      return res.json({ success: true, drainRes });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/whatsapp/outbox/dismiss-stale', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) return res.status(401).json({ success: false, error: 'Unauthorized' });
    if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
    try {
      const r1 = await db.query(`
        UPDATE public.whatsapp_request_dispatches d
        SET dispatch_status = 'EXPIRED_CLOSED'
        FROM public.requests r
        WHERE d.request_id = r.id
          AND d.dispatch_status = 'FAILED'
          AND UPPER(COALESCE(r.status, '')) NOT IN ('', 'PENDING', 'PENDING_ADMIN', 'PENDING_BRANCH')
      `).catch(() => ({ rowCount: 0 }));

      const r2 = await db.query(`
        UPDATE public.whatsapp_outbox_queue
        SET status = 'DISMISSED', updated_at = NOW()
        WHERE status IN ('DEAD_LETTER', 'FAILED_UNPAIRED') AND created_at < NOW() - INTERVAL '7 days'
      `).catch(() => ({ rowCount: 0 }));

      return res.json({
        success: true,
        closedRequestsDismissed: r1.rowCount || 0,
        oldOutboxDismissed: r2.rowCount || 0
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. خط أنابيب إرسال كشوف الرواتب PDF (Pipelined Server-Side Batching + Live Tracker)
  app.post('/api/payroll/whatsapp-dispatch', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    try {
      const { sessionId = 'hr_main', cycleMonth = '', templateId = '', items = [] } = req.body || {};
      const result = await outboxService.startPayrollWhatsAppBatch({
        sessionId,
        cycleMonth,
        templateId,
        items,
        createdBy: verifyClientRequest(req).user?.username || 'ADMIN'
      });
      return res.json({ success: true, ...result });
    } catch (err) {
      return res.status(503).json({ success: false, error: err.message });
    }
  });

  app.get('/api/payroll/whatsapp-dispatch/recent', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) return res.status(401).json({ success: false, error: 'Unauthorized' });
    if (!db) return res.json({ success: true, batches: Array.from(outboxService.activePayrollBatches.values()).slice(-10) });
    try {
      const r = await db.query(
        `SELECT batch_id, session_id, cycle_month, template_id, total_count, sent_count, failed_count, cache_hits, status, items_jsonb, created_at, finished_at
         FROM public.payroll_wa_batches ORDER BY created_at DESC LIMIT 10`
      );
      return res.json({ success: true, batches: r.rows });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/payroll/whatsapp-dispatch/:batchId/retry-failed', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const batchId = String(req.params.batchId || '');
    const batch = outboxService.activePayrollBatches.get(batchId);
    if (!batch || !Array.isArray(batch._sourceItems)) {
      return res.status(404).json({ success: false, error: 'انتهت صلاحية بيانات إعادة المحاولة لهذه الدفعة في الذاكرة؛ يرجى الإرسال مجدداً.' });
    }
    const failedIndices = new Set(batch.items.filter((x) => x.status === 'FAILED' || x.status === 'FAILED_PDF_RENDER').map((x) => x.index));
    const retryItems = batch._sourceItems.filter((_, idx) => failedIndices.has(idx));
    if (retryItems.length === 0) {
      return res.json({ success: true, totalCount: 0, message: 'لا توجد رسائل فاشلة لإعادة إرسالها.' });
    }
    try {
      const result = await outboxService.startPayrollWhatsAppBatch({
        sessionId: batch.sessionId,
        cycleMonth: batch.cycleMonth,
        templateId: batch.templateId,
        items: retryItems,
        createdBy: verifyClientRequest(req).user?.username || 'ADMIN'
      });
      return res.json({ success: true, ...result });
    } catch (err) {
      return res.status(503).json({ success: false, error: err.message });
    }
  });

  app.get('/api/payroll/whatsapp-dispatch/:batchId', async (req, res) => {
    if (!verifyClientRequest(req).isAuthorized) return res.status(401).json({ success: false, error: 'Unauthorized' });
    const batchId = String(req.params.batchId || '');
    const mem = outboxService.activePayrollBatches.get(batchId);
    if (mem) {
      const { _sourceItems, ...publicBatch } = mem;
      return res.json({ success: true, batch: publicBatch });
    }
    if (!db) return res.status(404).json({ success: false, error: 'Not found' });
    try {
      const r = await db.query(`SELECT * FROM public.payroll_wa_batches WHERE batch_id = $1 LIMIT 1`, [batchId]);
      if (r.rows.length === 0) return res.status(404).json({ success: false, error: 'Batch not found' });
      const row = r.rows[0];
      return res.json({
        success: true,
        batch: {
          batchId: row.batch_id,
          sessionId: row.session_id,
          cycleMonth: row.cycle_month,
          templateId: row.template_id,
          totalCount: row.total_count,
          sentCount: row.sent_count,
          failedCount: row.failed_count,
          cacheHits: row.cache_hits,
          status: row.status,
          items: row.items_jsonb || [],
          createdAt: row.created_at,
          finishedAt: row.finished_at
        }
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });
}
