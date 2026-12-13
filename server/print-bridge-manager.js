/**
 * print-bridge-manager.js
 * محرك الترحيل السحابي الاحتياطي لجسر طباعة الكاشير (Cloud Print Bridge Relay & Queue)
 * يتيح إرسال أوامر الطباعة من تطبيق الأندرويد إلى طابعة الكاشير بالفرع عبر السيرفر
 * في حال عمل الهاتف ببيانات الموبايل أو تعذر الوصول المباشر عبر الشبكة المحلية (LAN).
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __pbFilename = fileURLToPath(import.meta.url);
const __pbDirname = path.dirname(__pbFilename);

const JOB_EXPIRY_MINUTES = 30;
const BRIDGE_ONLINE_TTL_MS = 90 * 1000;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function timingSafeHexMatch(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * تهيئة جداول جسر الطباعة في قاعدة البيانات
 */
export async function initPrintBridgeTables(db) {
  if (!db) return;
  const ddl = `
    CREATE TABLE IF NOT EXISTS public.outstock_print_bridges (
      bridge_id VARCHAR(80) PRIMARY KEY,
      company_id VARCHAR(80) NOT NULL DEFAULT 'default',
      branch_id VARCHAR(80) NOT NULL,
      branch_name VARCHAR(200) DEFAULT '',
      device_name VARCHAR(200) DEFAULT '',
      local_ip VARCHAR(64) DEFAULT '',
      local_port INTEGER DEFAULT 9191,
      printer_name VARCHAR(250) DEFAULT '',
      print_mode VARCHAR(40) DEFAULT 'windows_silent',
      paper_width VARCHAR(16) DEFAULT '80mm',
      available_printers JSONB NOT NULL DEFAULT '[]'::jsonb,
      bridge_secret_hash VARCHAR(128) NOT NULL,
      app_version VARCHAR(32) DEFAULT '1.0.0',
      status VARCHAR(32) DEFAULT 'online',
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_print_bridges_tenant_branch
      ON public.outstock_print_bridges (company_id, branch_id, last_seen_at DESC);
    ALTER TABLE public.outstock_print_bridges
      ADD COLUMN IF NOT EXISTS available_printers JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS public.outstock_print_jobs (
      id VARCHAR(100) PRIMARY KEY,
      company_id VARCHAR(80) NOT NULL DEFAULT 'default',
      branch_id VARCHAR(80) NOT NULL,
      target_bridge_id VARCHAR(80) NULL,
      job_type VARCHAR(40) NOT NULL DEFAULT 'order_receipt',
      payload JSONB NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      requested_by_id VARCHAR(80) DEFAULT '',
      requested_by_code VARCHAR(80) DEFAULT '',
      requested_by_name VARCHAR(160) DEFAULT '',
      printed_by_bridge_id VARCHAR(80) NULL,
      printer_name VARCHAR(250) NULL,
      print_mode VARCHAR(40) NULL,
      error_message TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      dispatched_at TIMESTAMPTZ NULL,
      completed_at TIMESTAMPTZ NULL
    );
    CREATE INDEX IF NOT EXISTS idx_print_jobs_pending
      ON public.outstock_print_jobs (company_id, branch_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_print_jobs_created_at
      ON public.outstock_print_jobs (created_at DESC);
  `;
  await db.query(ddl);
  console.log('🖨️ [PrintBridge] تم تجهيز جداول جسر طابعة الكاشير والترحيل السحابي بنجاح.');
}

/**
 * تسجيل مسارات الـ API وبث SSE الفوري لجسر الطباعة
 */
export function registerPrintBridgeRoutes(app, db, io, deps = {}) {
  const {
    getAuthFromReq = null,
    resolveRequestTenantContext = null,
    getSettingsFromStorage = null
  } = deps;

  // خريطة اتصالات SSE النشطة لأجهزة الكمبيوتر: bridgeId -> { bridgeId, companyId, branchId, res, connectedAt }
  const activeStreams = new Map();

  const resolveMobileAuth = async (req) => {
    let auth = typeof getAuthFromReq === 'function' ? getAuthFromReq(req) : null;
    if (auth && (auth.id || auth.userId || auth.username || auth.code)) {
      return auth;
    }

    // دعم المصادقة الاحتياطية لأجهزة الفروع والصيادلة المسجلين (نفس معيار Outstock)
    const reqBranchId = req.headers['x-branch-id'] || req.body?.branchId || req.query?.branchId;
    const reqEmpCode = req.headers['x-employee-code'] || req.body?.employeeCode;
    if (reqBranchId && reqEmpCode && typeof getSettingsFromStorage === 'function') {
      try {
        const tenantCtx = typeof resolveRequestTenantContext === 'function'
          ? await resolveRequestTenantContext(req)
          : { companyId: 'default', storageKey: 'pharmacy-tracker-data' };
        const settings = await getSettingsFromStorage(tenantCtx.storageKey || 'pharmacy-tracker-data');
        const emps = Array.isArray(settings?.employees) ? settings.employees : [];
        const cleanCode = String(reqEmpCode).trim();
        const emp = emps.find((e) => e && (String(e.code || '').trim() === cleanCode || String(e.id || '').trim() === cleanCode));
        if (emp) {
          return {
            id: emp.id,
            code: emp.code || cleanCode,
            name: emp.name || emp.fullName || 'صيدلي الفرع',
            branchId: String(reqBranchId),
            company_id: tenantCtx.companyId || 'default',
            role: 'employee'
          };
        }
      } catch {
        // safe fallback
      }
    }
    return null;
  };

  const resolveCompanyId = async (req, auth) => {
    if (auth?.company_id) return String(auth.company_id);
    if (auth?.companyId) return String(auth.companyId);
    if (typeof resolveRequestTenantContext === 'function') {
      try {
        const ctx = await resolveRequestTenantContext(req);
        if (ctx?.companyId) return String(ctx.companyId);
      } catch {
        // safe fallback
      }
    }
    return String(req.headers['x-company-id'] || req.body?.companyId || req.query?.companyId || 'default');
  };

  const authenticateBridge = async (req) => {
    const bridgeId = String(req.headers['x-bridge-id'] || req.body?.bridgeId || req.query?.bridgeId || '').trim();
    const secret = String(req.headers['x-bridge-secret'] || req.body?.bridgeSecret || '').trim();
    if (!bridgeId || !secret) {
      return { ok: false, status: 401, error: 'مطلوب X-Bridge-Id و X-Bridge-Secret للمصادقة' };
    }
    const res = await db.query(
      'SELECT * FROM public.outstock_print_bridges WHERE bridge_id = $1 LIMIT 1',
      [bridgeId]
    );
    if (res.rows.length === 0) {
      return { ok: false, status: 404, error: 'جسر الطباعة غير مسجل بعد' };
    }
    const bridge = res.rows[0];
    const incomingHash = sha256Hex(secret);
    if (!timingSafeHexMatch(incomingHash, bridge.bridge_secret_hash)) {
      return { ok: false, status: 403, error: 'رمز أمان جسر الطباعة غير مطابق' };
    }
    return { ok: true, bridge };
  };

  const sendSseEvent = (res, eventName, dataObj) => {
    try {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(dataObj)}\n\n`);
      return true;
    } catch {
      return false;
    }
  };

  const pushJobToBranchStreams = (companyId, branchId, targetBridgeId, jobRow) => {
    let pushed = 0;
    for (const [bId, entry] of activeStreams.entries()) {
      if (entry.companyId !== companyId || entry.branchId !== branchId) continue;
      if (targetBridgeId && bId !== targetBridgeId) continue;
      const ok = sendSseEvent(entry.res, 'job', {
        id: jobRow.id,
        jobId: jobRow.id,
        branchId: jobRow.branch_id,
        jobType: jobRow.job_type,
        payload: jobRow.payload,
        requestedByName: jobRow.requested_by_name,
        createdAt: jobRow.created_at
      });
      if (ok) pushed += 1;
    }
    return pushed;
  };

  const emitBranchSocket = (branchId, eventName, data) => {
    if (!io || !branchId) return;
    try {
      io.to(`room:branch:${branchId}`).emit(eventName, data);
    } catch {
      // ignore socket emit failures
    }
  };

  // 1. تسجيل أو تحديث حالة جسر الطباعة من كمبيوتر الكاشير
  app.post('/api/print-bridge/register', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const {
        bridgeId,
        bridgeSecret,
        branchId,
        branchName = '',
        deviceName = '',
        localIp = '',
        localPort = 9191,
        printerName = '',
        printMode = 'windows_silent',
        paperWidth = '80mm',
        availablePrinters = [],
        appVersion = '1.0.0'
      } = req.body || {};

      const safePrinters = Array.isArray(availablePrinters) ? availablePrinters.slice(0, 30) : [];

      const cleanBridgeId = String(bridgeId || '').trim();
      const cleanSecret = String(bridgeSecret || '').trim();
      const cleanBranchId = String(branchId || '').trim();

      if (!cleanBridgeId || !cleanSecret || !cleanBranchId) {
        return res.status(400).json({
          success: false,
          error: 'البيانات المطلوبة ناقصة (bridgeId, bridgeSecret, branchId)'
        });
      }

      const auth = typeof getAuthFromReq === 'function' ? getAuthFromReq(req) : null;
      const companyId = await resolveCompanyId(req, auth);
      const secretHash = sha256Hex(cleanSecret);

      const existing = await db.query(
        'SELECT bridge_id, bridge_secret_hash, company_id FROM public.outstock_print_bridges WHERE bridge_id = $1 LIMIT 1',
        [cleanBridgeId]
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (!timingSafeHexMatch(secretHash, row.bridge_secret_hash)) {
          return res.status(403).json({
            success: false,
            error: 'معرف الجسر محجوز بمفتاح أمان مختلف. أعد توليد هوية الجسر.'
          });
        }
        await db.query(
          `UPDATE public.outstock_print_bridges
           SET branch_id = $2,
               branch_name = $3,
               device_name = $4,
               local_ip = $5,
               local_port = $6,
               printer_name = $7,
               print_mode = $8,
               paper_width = $9,
               app_version = $10,
               available_printers = $11::jsonb,
               status = 'online',
               last_seen_at = NOW(),
               updated_at = NOW()
           WHERE bridge_id = $1`,
          [
            cleanBridgeId,
            cleanBranchId,
            String(branchName || ''),
            String(deviceName || ''),
            String(localIp || ''),
            Number(localPort) || 9191,
            String(printerName || ''),
            String(printMode || 'windows_silent'),
            String(paperWidth || '80mm'),
            String(appVersion || '1.0.0'),
            JSON.stringify(safePrinters)
          ]
        );
      } else {
        await db.query(
          `INSERT INTO public.outstock_print_bridges (
            bridge_id, company_id, branch_id, branch_name, device_name,
            local_ip, local_port, printer_name, print_mode, paper_width,
            available_printers, bridge_secret_hash, app_version, status, last_seen_at, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,'online',NOW(),NOW(),NOW())`,
          [
            cleanBridgeId,
            companyId,
            cleanBranchId,
            String(branchName || ''),
            String(deviceName || ''),
            String(localIp || ''),
            Number(localPort) || 9191,
            String(printerName || ''),
            String(printMode || 'windows_silent'),
            String(paperWidth || '80mm'),
            JSON.stringify(safePrinters),
            secretHash,
            String(appVersion || '1.0.0')
          ]
        );
      }

      emitBranchSocket(cleanBranchId, 'print_bridge:status', {
        bridgeId: cleanBridgeId,
        branchId: cleanBranchId,
        deviceName,
        localIp,
        localPort: Number(localPort) || 9191,
        printerName,
        printMode,
        availablePrinters: safePrinters,
        online: true,
        lastSeenAt: new Date().toISOString()
      });

      return res.json({
        success: true,
        bridgeId: cleanBridgeId,
        companyId,
        branchId: cleanBranchId,
        serverTime: new Date().toISOString()
      });
    } catch (err) {
      console.error('❌ [PrintBridge Register Error]:', err.message);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. قناة SSE الفورية للكمبيوتر لاستقبال أوامر الطباعة لحظياً بدون تأخير
  app.get('/api/print-bridge/stream', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const authRes = await authenticateBridge(req);
      if (!authRes.ok) {
        return res.status(authRes.status).json({ success: false, error: authRes.error });
      }
      const bridge = authRes.bridge;

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      // إغلاق أي بث قديم لنفس الـ bridgeId
      const prev = activeStreams.get(bridge.bridge_id);
      if (prev && prev.res && prev.res !== res) {
        try { prev.res.end(); } catch { }
      }

      activeStreams.set(bridge.bridge_id, {
        bridgeId: bridge.bridge_id,
        companyId: bridge.company_id,
        branchId: bridge.branch_id,
        res,
        connectedAt: Date.now()
      });

      await db.query(
        "UPDATE public.outstock_print_bridges SET status = 'online', last_seen_at = NOW() WHERE bridge_id = $1",
        [bridge.bridge_id]
      );

      sendSseEvent(res, 'connected', {
        bridgeId: bridge.bridge_id,
        branchId: bridge.branch_id,
        serverTime: new Date().toISOString()
      });

      // تسليم أي مهام معلقة فوراً عند الاتصال
      const pendingRes = await db.query(
        `SELECT * FROM public.outstock_print_jobs
         WHERE company_id = $1 AND branch_id = $2
           AND status IN ('pending', 'dispatched')
           AND (target_bridge_id IS NULL OR target_bridge_id = $3)
           AND created_at >= NOW() - ($4 * INTERVAL '1 minute')
         ORDER BY created_at ASC
         LIMIT 20`,
        [bridge.company_id, bridge.branch_id, bridge.bridge_id, JOB_EXPIRY_MINUTES]
      );
      for (const jobRow of pendingRes.rows) {
        sendSseEvent(res, 'job', {
          id: jobRow.id,
          jobId: jobRow.id,
          branchId: jobRow.branch_id,
          jobType: jobRow.job_type,
          payload: jobRow.payload,
          requestedByName: jobRow.requested_by_name,
          createdAt: jobRow.created_at
        });
      }

      const heartbeatTimer = setInterval(() => {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
          db.query(
            'UPDATE public.outstock_print_bridges SET last_seen_at = NOW() WHERE bridge_id = $1',
            [bridge.bridge_id]
          ).catch(() => {});
        } catch {
          clearInterval(heartbeatTimer);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(heartbeatTimer);
        const curr = activeStreams.get(bridge.bridge_id);
        if (curr && curr.res === res) {
          activeStreams.delete(bridge.bridge_id);
        }
      });
    } catch (err) {
      console.error('❌ [PrintBridge Stream Error]:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: err.message });
      }
    }
  });

  // 3. سحب المهام المعلقة (Polling احتياطي للكمبيوتر)
  app.get('/api/print-bridge/pending', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const authRes = await authenticateBridge(req);
      if (!authRes.ok) {
        return res.status(authRes.status).json({ success: false, error: authRes.error });
      }
      const bridge = authRes.bridge;

      await db.query(
        "UPDATE public.outstock_print_bridges SET status = 'online', last_seen_at = NOW() WHERE bridge_id = $1",
        [bridge.bridge_id]
      );

      const q = await db.query(
        `UPDATE public.outstock_print_jobs
         SET status = 'dispatched',
             dispatched_at = COALESCE(dispatched_at, NOW())
         WHERE id IN (
           SELECT id FROM public.outstock_print_jobs
           WHERE company_id = $1 AND branch_id = $2
             AND status = 'pending'
             AND (target_bridge_id IS NULL OR target_bridge_id = $3)
             AND created_at >= NOW() - ($4 * INTERVAL '1 minute')
           ORDER BY created_at ASC
           LIMIT 15
         )
         RETURNING id, branch_id, job_type, payload, requested_by_name, created_at`,
        [bridge.company_id, bridge.branch_id, bridge.bridge_id, JOB_EXPIRY_MINUTES]
      );

      const jobs = q.rows.map((r) => ({
        id: r.id,
        jobId: r.id,
        branchId: r.branch_id,
        jobType: r.job_type,
        payload: r.payload,
        requestedByName: r.requested_by_name,
        createdAt: r.created_at
      }));

      return res.json({ success: true, jobs });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. تأكيد إتمام أو فشل الطباعة من كمبيوتر الكاشير
  app.post('/api/print-bridge/jobs/:jobId/ack', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const authRes = await authenticateBridge(req);
      if (!authRes.ok) {
        return res.status(authRes.status).json({ success: false, error: authRes.error });
      }
      const bridge = authRes.bridge;
      const jobId = String(req.params.jobId || '').trim();
      const {
        status = 'printed',
        printerName = bridge.printer_name || '',
        printMode = bridge.print_mode || '',
        errorMessage = null
      } = req.body || {};

      const cleanStatus = status === 'failed' ? 'failed' : 'printed';
      const upd = await db.query(
        `UPDATE public.outstock_print_jobs
         SET status = $1,
             printed_by_bridge_id = $2,
             printer_name = $3,
             print_mode = $4,
             error_message = $5,
             completed_at = NOW()
         WHERE id = $6 AND company_id = $7 AND branch_id = $8
         RETURNING id, branch_id, status, printer_name, print_mode, error_message, completed_at`,
        [
          cleanStatus,
          bridge.bridge_id,
          String(printerName || ''),
          String(printMode || ''),
          errorMessage ? String(errorMessage) : null,
          jobId,
          bridge.company_id,
          bridge.branch_id
        ]
      );

      if (upd.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'مهمة الطباعة غير موجودة' });
      }

      const row = upd.rows[0];
      emitBranchSocket(row.branch_id, 'print_bridge:job_status', {
        jobId: row.id,
        branchId: row.branch_id,
        bridgeId: bridge.bridge_id,
        status: row.status,
        printerName: row.printer_name,
        printMode: row.print_mode,
        errorMessage: row.error_message,
        completedAt: row.completed_at
      });

      return res.json({ success: true, job: row });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. إرسال مهمة طباعة من تطبيق الأندرويد عبر المسار السحابي الاحتياطي
  app.post('/api/print-bridge/jobs', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const auth = await resolveMobileAuth(req);
      if (!auth) {
        return res.status(401).json({ success: false, error: 'غير مصرح - يرجى تسجيل الدخول أولاً' });
      }

      const companyId = await resolveCompanyId(req, auth);
      const {
        jobId,
        branchId,
        targetBridgeId = null,
        targetPrinterName = null,
        targetPrinterType = null,
        targetNetworkIp = null,
        targetNetworkPort = null,
        jobType = 'order_receipt',
        payload
      } = req.body || {};

      const cleanBranchId = String(branchId || auth.branchId || '').trim();
      if (!cleanBranchId || !payload || typeof payload !== 'object') {
        return res.status(400).json({
          success: false,
          error: 'بيانات الطباعة غير مكتملة (branchId, payload)'
        });
      }

      const enrichedPayload = {
        ...payload,
        ...(targetPrinterName ? { targetPrinterName: String(targetPrinterName).trim() } : {}),
        ...(targetPrinterType ? { targetPrinterType: String(targetPrinterType).trim() } : {}),
        ...(targetNetworkIp ? { targetNetworkIp: String(targetNetworkIp).trim() } : {}),
        ...(targetNetworkPort ? { targetNetworkPort: Number(targetNetworkPort) || 9100 } : {})
      };

      const finalJobId = String(
        jobId || `pj_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
      ).trim();

      const insertRes = await db.query(
        `INSERT INTO public.outstock_print_jobs (
          id, company_id, branch_id, target_bridge_id, job_type, payload,
          status, requested_by_id, requested_by_code, requested_by_name, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,'pending',$7,$8,$9,NOW())
        ON CONFLICT (id) DO NOTHING
        RETURNING *`,
        [
          finalJobId,
          companyId,
          cleanBranchId,
          targetBridgeId ? String(targetBridgeId).trim() : null,
          String(jobType || 'order_receipt'),
          JSON.stringify(enrichedPayload),
          String(auth.id || auth.userId || ''),
          String(auth.code || auth.username || ''),
          String(auth.name || auth.fullName || 'صيدلي الفرع')
        ]
      );

      let jobRow = insertRes.rows[0];
      const deduplicated = !jobRow;
      if (!jobRow) {
        const existingQ = await db.query('SELECT * FROM public.outstock_print_jobs WHERE id = $1 LIMIT 1', [finalJobId]);
        jobRow = existingQ.rows[0];
      }

      // فحص الجسور المتصلة حالياً
      const bridgesQ = await db.query(
        `SELECT bridge_id, device_name, printer_name, last_seen_at
         FROM public.outstock_print_bridges
         WHERE company_id = $1 AND branch_id = $2
           AND last_seen_at >= NOW() - INTERVAL '90 seconds'`,
        [companyId, cleanBranchId]
      );

      let pushedStreams = 0;
      if (!deduplicated && jobRow) {
        pushedStreams = pushJobToBranchStreams(companyId, cleanBranchId, jobRow.target_bridge_id, jobRow);
        if (pushedStreams > 0) {
          await db.query(
            "UPDATE public.outstock_print_jobs SET status = 'dispatched', dispatched_at = NOW() WHERE id = $1 AND status = 'pending'",
            [finalJobId]
          );
        }
        emitBranchSocket(cleanBranchId, 'print_bridge:job', {
          id: jobRow.id,
          jobId: jobRow.id,
          branchId: cleanBranchId,
          jobType: jobRow.job_type,
          payload: jobRow.payload,
          createdAt: jobRow.created_at
        });
      }

      return res.json({
        success: true,
        jobId: finalJobId,
        deduplicated,
        status: jobRow?.status || 'pending',
        bridgeOnline: pushedStreams > 0 || bridgesQ.rows.length > 0,
        onlineBridgesCount: Math.max(pushedStreams, bridgesQ.rows.length)
      });
    } catch (err) {
      console.error('❌ [PrintBridge Submit Job Error]:', err.message);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. الاستعلام عن حالة مهمة طباعة (للتأكد من تمام الطباعة على الهاتف)
  app.get('/api/print-bridge/jobs/:jobId', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const auth = await resolveMobileAuth(req);
      if (!auth) {
        return res.status(401).json({ success: false, error: 'غير مصرح' });
      }
      const companyId = await resolveCompanyId(req, auth);
      const jobId = String(req.params.jobId || '').trim();
      const q = await db.query(
        `SELECT id, branch_id, job_type, status, printer_name, print_mode, error_message, created_at, dispatched_at, completed_at
         FROM public.outstock_print_jobs
         WHERE id = $1 AND company_id = $2
         LIMIT 1`,
        [jobId, companyId]
      );
      if (q.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المهمة غير موجودة' });
      }
      return res.json({ success: true, job: q.rows[0] });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. قائمة أجهزة جسر الطباعة المسجلة بالفرع (لمعرفة الـ IP المحلي والحالة من الهاتف)
  app.get('/api/print-bridge/bridges', async (req, res) => {
    try {
      if (!db) return res.status(503).json({ success: false, error: 'Database unavailable' });
      const auth = await resolveMobileAuth(req);
      if (!auth) {
        return res.status(401).json({ success: false, error: 'غير مصرح' });
      }
      const companyId = await resolveCompanyId(req, auth);
      const branchId = String(req.query.branchId || auth.branchId || '').trim();

      const q = branchId
        ? await db.query(
            `SELECT bridge_id, branch_id, branch_name, device_name, local_ip, local_port,
                    printer_name, print_mode, paper_width, available_printers, app_version, status, last_seen_at
             FROM public.outstock_print_bridges
             WHERE company_id = $1 AND branch_id = $2
             ORDER BY last_seen_at DESC`,
            [companyId, branchId]
          )
        : await db.query(
            `SELECT bridge_id, branch_id, branch_name, device_name, local_ip, local_port,
                    printer_name, print_mode, paper_width, available_printers, app_version, status, last_seen_at
             FROM public.outstock_print_bridges
             WHERE company_id = $1
             ORDER BY last_seen_at DESC`,
            [companyId]
          );

      const now = Date.now();
      const bridges = q.rows.map((r) => {
        const lastSeenMs = r.last_seen_at ? new Date(r.last_seen_at).getTime() : 0;
        const streamLive = activeStreams.has(r.bridge_id);
        return {
          bridgeId: r.bridge_id,
          branchId: r.branch_id,
          branchName: r.branch_name,
          deviceName: r.device_name,
          localIp: r.local_ip,
          localPort: r.local_port,
          printerName: r.printer_name,
          printMode: r.print_mode,
          paperWidth: r.paper_width,
          availablePrinters: Array.isArray(r.available_printers) ? r.available_printers : [],
          appVersion: r.app_version,
          isOnline: streamLive || (now - lastSeenMs <= BRIDGE_ONLINE_TTL_MS),
          streamConnected: streamLive,
          lastSeenAt: r.last_seen_at
        };
      });

      return res.json({ success: true, bridges });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. جلب قائمة الفروع لتسهيل اختيار الفرع من أداة الكمبيوتر
  app.get('/api/print-bridge/branches-lookup', async (req, res) => {
    try {
      const branches = [];
      const seen = new Set();
      if (db) {
        const bRes = await db.query(
          'SELECT id, name, code FROM public.outstock_branches ORDER BY name ASC'
        ).catch(() => ({ rows: [] }));
        for (const r of bRes.rows || []) {
          const id = String(r.id || '').trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          branches.push({ id, name: r.name || id, code: r.code || '' });
        }
      }
      if (branches.length === 0 && typeof getSettingsFromStorage === 'function') {
        const tenantCtx = typeof resolveRequestTenantContext === 'function'
          ? await resolveRequestTenantContext(req)
          : { storageKey: 'pharmacy-tracker-data' };
        const settings = await getSettingsFromStorage(tenantCtx.storageKey || 'pharmacy-tracker-data');
        for (const b of Array.isArray(settings?.branches) ? settings.branches : []) {
          const id = String(b?.id || '').trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          branches.push({ id, name: b.name || id, code: b.code || '' });
        }
      }
      return res.json({ success: true, branches });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message, branches: [] });
    }
  });

  // 9. تقديم ملفات التحديث الداخلي التلقائي (OTA) وحزمة الأداة المحمولة مباشرة
  const servePrintBridgeDownload = (filename, contentType) => (req, res) => {
    const candidates = [
      path.join('/var/www/pharmacy_frontend/downloads', filename),
      path.join(__pbDirname, '..', 'public', 'downloads', filename),
      path.join(__pbDirname, '..', 'dist', 'downloads', filename)
    ];
    const target = candidates.find((p) => fs.existsSync(p));
    if (!target) {
      return res.status(404).json({ success: false, error: `${filename} not found` });
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.resolve(target));
  };

  app.get('/downloads/print-bridge-version.json', servePrintBridgeDownload('print-bridge-version.json', 'application/json; charset=utf-8'));
  app.get('/downloads/print-bridge-app-bundle.json', servePrintBridgeDownload('print-bridge-app-bundle.json', 'application/json; charset=utf-8'));
  app.get('/downloads/Pharma_Print_Bridge_Portable.zip', servePrintBridgeDownload('Pharma_Print_Bridge_Portable.zip', 'application/zip'));
}
