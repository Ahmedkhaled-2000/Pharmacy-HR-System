/**
 * server/data-reconciliation-engine.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🔄 [Enterprise Addition 5] محرك استعادة ومصالحة البيانات السيادي (Data Reconciliation Engine)
 * يفحص استباقياً بصمات الأجهزة، الورديات العالقة، وحالات الطلبات، ويكتشف التعارضات
 * الناتجة عن انقطاع الإنترنت أو تباين الأجهزة ويعالجها تلقائياً دون تكرار أو فقدان.
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { getEgyptDate, getEgyptTime, calculatePunchMinutesDiff } from './egypt-time.js';

/**
 * حساب عمر الوردية النشطة بالساعات بدقة تامة مع دعم الورديات الليلية العابرة لمنتصف الليل
 * يعتمد على تاريخ البصمة الحقيقي (actualPunchDate) أو طابع البداية (startEpoch) وليس التاريخ التشغيلي للروستر
 */
export function computeActiveShiftAgeHours(shiftObj, today, nowTime, nowMs = Date.now()) {
  if (!shiftObj || typeof shiftObj !== 'object') return 0;
  const startEpoch = Number(shiftObj.startEpoch);
  if (Number.isFinite(startEpoch) && startEpoch > 1000000000000) {
    return (nowMs - startEpoch) / 3600000;
  }
  const sDate = shiftObj.actualPunchDate || shiftObj.date || today;
  const sTime = (shiftObj.timeIn || '09:00').slice(0, 5);
  return calculatePunchMinutesDiff(sDate, sTime, today, nowTime) / 60;
}

export class DataReconciliationEngine {
  constructor({ db, io, redis, falconSentinel } = {}) {
    this.db = db;
    this.io = io;
    this.redis = redis;
    this.falconSentinel = falconSentinel;
    this.timerId = null;
    this.INTERVAL_MS = 2 * 60 * 60 * 1000; // تشغيل آلي كل ساعتين
    this.isReconciling = false;
  }

  /**
   * تهيئة جدول توثيق عمليات المصالحة
   */
  async initDatabase() {
    if (!this.db) return;
    try {
      const sql = `
        CREATE TABLE IF NOT EXISTS public.data_reconciliation_logs (
            id BIGSERIAL PRIMARY KEY,
            run_type VARCHAR(30) NOT NULL DEFAULT 'SCHEDULED',
            status VARCHAR(30) NOT NULL DEFAULT 'SUCCESS',
            discrepancies_found INTEGER NOT NULL DEFAULT 0,
            discrepancies_repaired INTEGER NOT NULL DEFAULT 0,
            orphaned_punches_fixed INTEGER NOT NULL DEFAULT 0,
            stuck_shifts_closed INTEGER NOT NULL DEFAULT 0,
            requests_parity_fixed INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            summary_text TEXT NULL,
            repair_details JSONB DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_reconcile_created ON public.data_reconciliation_logs (created_at DESC);
      `;
      await this.db.query(sql);
      console.log('🔄 [Reconciliation Engine] جدول توثيق المصالحة الآلية مفهرس وجاهز.');
    } catch (e) {
      console.warn('⚠️ [Reconciliation Engine Init Warn]:', e.message);
    }
  }

  /**
   * بدء شيطان المصالحة الدورية
   */
  startDaemon() {
    if (this.timerId) return;
    this.timerId = setInterval(() => {
      this.runFullReconciliation('SCHEDULED').catch((err) => {
        console.warn('⚠️ [Reconciliation Daemon Error]:', err.message);
      });
    }, this.INTERVAL_MS);

    // تشغيل أول فحص استكشافي بعد دقيقة من الإقلاع
    setTimeout(() => {
      this.runFullReconciliation('STARTUP_SCAN').catch(() => {});
    }, 60000);

    console.log('🔄 [Reconciliation Engine Daemon] شيطان المصالحة الآلي نشط (كل ساعتين).');
  }

  /**
   * إيقاف الشيطان
   */
  stopDaemon() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  /**
   * تشغيل دورة مصالحة كاملة وشاملة (Full Authoritative Reconciliation Cycle)
   */
  async runFullReconciliation(runType = 'MANUAL') {
    if (this.isReconciling) {
      return { inProgress: true, message: 'دورة المصالحة قيد التشغيل بالفعل.' };
    }
    this.isReconciling = true;
    const startTime = Date.now();

    const stats = {
      runType,
      discrepanciesFound: 0,
      discrepanciesRepaired: 0,
      orphanedPunchesFixed: 0,
      stuckShiftsClosed: 0,
      requestsParityFixed: 0,
      details: {}
    };

    try {
      // 1. فحص ومصالحة الورديات النشطة العالقة (Stuck Active Shifts > 20 Hours)
      const stuckRes = await this.reconcileStuckActiveShifts();
      stats.stuckShiftsClosed += stuckRes.closed;
      stats.discrepanciesFound += stuckRes.found;
      stats.discrepanciesRepaired += stuckRes.closed;

      // 2. فحص ومصالحة مطابقة الطلبات بين جدول requests وجدول app_settings
      const reqRes = await this.reconcileRequestsParity();
      stats.requestsParityFixed += reqRes.fixed;
      stats.discrepanciesFound += reqRes.found;
      stats.discrepanciesRepaired += reqRes.fixed;

      // 3. تنظيف البصمات المكررة في نفس الثانية لنفس الموظف
      const dedupeRes = await this.reconcileDuplicatePunches();
      stats.discrepanciesFound += dedupeRes.duplicates;
      stats.discrepanciesRepaired += dedupeRes.cleaned;

      const durationMs = Date.now() - startTime;
      const summaryText = `اكتملت دورة المصالحة (${runType}): تم اكتشاف ${stats.discrepanciesFound} تعارض وإصلاح ${stats.discrepanciesRepaired} منها بنجاح في ${durationMs}ms.`;

      // توثيق في قاعدة البيانات
      if (this.db) {
        await this.db.query(
          `INSERT INTO public.data_reconciliation_logs (
            run_type, status, discrepancies_found, discrepancies_repaired,
            orphaned_punches_fixed, stuck_shifts_closed, requests_parity_fixed,
            duration_ms, summary_text, repair_details
          ) VALUES ($1, 'SUCCESS', $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
          [
            runType,
            stats.discrepanciesFound,
            stats.discrepanciesRepaired,
            stats.orphanedPunchesFixed,
            stats.stuckShiftsClosed,
            stats.requestsParityFixed,
            durationMs,
            summaryText,
            JSON.stringify(stats.details)
          ]
        );
      }

      console.log(`✅ [Reconciliation Engine] ${summaryText}`);
      return { success: true, durationMs, stats, summaryText };
    } catch (err) {
      console.error('❌ [Reconciliation Cycle Error]:', err.message);
      if (this.falconSentinel) {
        this.falconSentinel.captureError(err, { source: 'RECONCILIATION_ENGINE', severity: 'MEDIUM' });
      }
      return { success: false, error: err.message };
    } finally {
      this.isReconciling = false;
    }
  }

  /**
   * 1. مصالحة الورديات النشطة العالقة لأكثر من 20 ساعة
   */
  async reconcileStuckActiveShifts() {
    if (!this.db) return { found: 0, closed: 0 };
    const today = getEgyptDate();
    const nowTime = getEgyptTime();

    try {
      const q = await this.db.query(`
        SELECT key_name, value_data FROM public.app_settings 
        WHERE key_name = 'pharmacy-tracker-data' LIMIT 1
      `);
      if (q.rows.length === 0) return { found: 0, closed: 0 };

      const state = q.rows[0].value_data || {};
      const activeShifts = state.activeShifts || {};
      let found = 0;
      let closed = 0;

      for (const [empId, s] of Object.entries(activeShifts)) {
        if (!s || typeof s !== 'object') continue;
        const ageHours = computeActiveShiftAgeHours(s, today, nowTime);

        // إذا تجاوزت الوردية 20 ساعة كاملة دون انصراف (بحسب وقت الدخول الحقيقي)، نعتبرها وردية منتهية غير مكتملة
        if (ageHours >= 20) {
          found++;
          delete activeShifts[empId];
          delete activeShifts[String(empId)];
          if (s.employeeId) delete activeShifts[String(s.employeeId)];
          if (s.employeeCode) delete activeShifts[String(s.employeeCode)];
          closed++;
          console.log(`🧹 [Reconcile] إغلاق وردية عالقة للموظف ${empId} بدأت منذ ${ageHours.toFixed(1)} ساعة.`);
        }
      }

      if (closed > 0) {
        state.activeShifts = activeShifts;
        await this.db.query(`
          UPDATE public.app_settings 
          SET value_data = jsonb_set(value_data, '{activeShifts}', $1::jsonb),
              updated_at = NOW(),
              version = version + 1
          WHERE key_name = 'pharmacy-tracker-data'
        `, [JSON.stringify(activeShifts)]);

        if (this.redis) {
          await this.redis.del('hr:settings:pharmacy-tracker-data').catch(() => {});
        }
      }

      return { found, closed };
    } catch (e) {
      console.warn('[Reconcile Stuck Shifts Warn]:', e.message);
      return { found: 0, closed: 0 };
    }
  }

  /**
   * 2. مصالحة اتساق حالات الطلبات بين جدول requests وجدول app_settings
   */
  async reconcileRequestsParity() {
    if (!this.db) return { found: 0, fixed: 0 };

    try {
      // جلب الطلبات المعتمدة حديثاً في جدول requests
      const dbReqs = await this.db.query(`
        SELECT id, status, payload FROM public.requests 
        WHERE status IN ('APPROVED', 'REJECTED', 'COMPLETED')
          AND updated_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days')
      `);

      const q = await this.db.query(`SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data' LIMIT 1`);
      if (q.rows.length === 0 || dbReqs.rows.length === 0) return { found: 0, fixed: 0 };

      const state = q.rows[0].value_data || {};
      const requestsArr = Array.isArray(state.requests) ? state.requests : [];
      let found = 0;
      let fixed = 0;

      for (const row of dbReqs.rows) {
        const reqInState = requestsArr.find(r => r && (r.id === row.id || String(r.id) === String(row.id)));
        if (reqInState) {
          const stateStatus = String(reqInState.status || '').toUpperCase();
          const dbStatus = String(row.status || '').toUpperCase();

          if (stateStatus !== dbStatus && (dbStatus === 'APPROVED' || dbStatus === 'REJECTED')) {
            found++;
            reqInState.status = dbStatus.toLowerCase();
            reqInState.adminApproved = dbStatus === 'APPROVED';
            fixed++;
          }
        }
      }

      if (fixed > 0) {
        await this.db.query(`
          UPDATE public.app_settings
          SET value_data = jsonb_set(value_data, '{requests}', $1::jsonb),
              updated_at = NOW(),
              version = version + 1
          WHERE key_name = 'pharmacy-tracker-data'
        `, [JSON.stringify(requestsArr)]);

        if (this.redis) {
          await this.redis.del('hr:settings:pharmacy-tracker-data').catch(() => {});
        }
      }

      return { found, fixed };
    } catch (e) {
      console.warn('[Reconcile Requests Parity Warn]:', e.message);
      return { found: 0, fixed: 0 };
    }
  }

  /**
   * 3. مسح البصمات المكررة في نفس الثانية
   */
  async reconcileDuplicatePunches() {
    if (!this.db) return { duplicates: 0, cleaned: 0 };
    try {
      const delRes = await this.db.query(`
        DELETE FROM public.biometric_raw_punches a
        USING public.biometric_raw_punches b
        WHERE a.id > b.id
          AND a.device_sn = b.device_sn
          AND a.pin = b.pin
          AND a.punch_time = b.punch_time
          AND a.created_at >= (CURRENT_TIMESTAMP - INTERVAL '3 days');
      `);
      const count = delRes.rowCount || 0;
      return { duplicates: count, cleaned: count };
    } catch (e) {
      return { duplicates: 0, cleaned: 0 };
    }
  }

  /**
   * جلب أحدث سجلات المصالحة للوحة تحكم المطور
   */
  async getRecentLogs(limit = 10) {
    if (!this.db) return [];
    try {
      const res = await this.db.query(
        'SELECT * FROM public.data_reconciliation_logs ORDER BY created_at DESC LIMIT $1',
        [limit]
      );
      return res.rows || [];
    } catch (e) {
      return [];
    }
  }
}
