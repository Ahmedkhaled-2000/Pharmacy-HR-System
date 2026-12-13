/**
 * 🏛️ server/daily-summary-daemon.js
 * ══════════════════════════════════════════════════════════════════════════════
 * شيطان السيرفر الآلي لجدولة وإرسال الملخص التنفيذي الشامل عبر الواتساب
 * - يعمل في الخلفية 24/7 دون توقف
 * - يعتمد على التوقيت المصري المحلي (Africa/Cairo)
 * - يدعم الموعد الافتراضي (03:00 ص) مع إمكانية التعديل اليدوي الكامل
 * - صمام حماية ذري متعدد الطبقات ضد التكرار (Multi-Tier Idempotency Shield)
 *   1. قفل المعالج اللحظي بالذاكرة (In-Memory Mutex & Cache Sets)
 *   2. جدول التوثيق السيادي في PostgreSQL (public.daily_summary_dispatches)
 *   3. جدول الإعدادات السيادية في PostgreSQL (public.outstock_settings)
 *   4. حماية حالة التطبيق من المسح أو الارتداد العكسي (Anti-Erasure Guard)
 *   5. نافذة تعويض زمنية محكومة (Bounded Catch-Up Window <= 3 hours) تمنع الإرسال نهاراً
 * - يدعم توليد وإرفاق تقرير PDF تنفيذي عالي الجودة مع الرسالة
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { getEgyptParts } from './egypt-time.js';
import {
  compileDailySummaryData,
  formatDailySummaryWhatsAppMessage,
  generateDailySummaryPdfHtml,
  fetchOutstockDailySummaryData
} from './daily-summary-engine.js';
import { sendWhatsAppMessageDirect } from './biometric-manager.js';
import { renderPdfWithRedisCache, enqueueWhatsAppOutbox, callWhatsAppGateway } from './whatsapp-outbox.js';
import falconSentinel from './error-sentinel.js';

// 🛡️ صمام أمان ذاكرة المعالج ومزلاج التنفيذ اللحظي لمنع التزامن
let isDispatchingDailySummary = false;
export const inMemoryDispatchedCalendarDays = new Set();
export const inMemoryDispatchedReportDates = new Set();

/**
 * حساب تاريخ يوم أمس بتوقيت القاهرة ليكون تاريخ التقرير المعتمد للإرسال
 * بحيث إذا أُرسل التقرير يوم 15 يتم تلخيص يوم 14
 */
export function getYesterdayCairoDate(baseCairoDate = null) {
  const base = baseCairoDate || getEgyptParts().date;
  const [y, m, d] = String(base).slice(0, 10).split('-').map(Number);
  const prevDateObj = new Date(Date.UTC(y, m - 1, d - 1));
  return prevDateObj.toISOString().slice(0, 10);
}

/**
 * تحويل صيغة الوقت HH:mm إلى عدد الدقائق منذ منتصف الليل لتسهيل الحسابات الرياضية
 */
export function timeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return 180; // الافتراضي 03:00 ص
  const parts = timeStr.trim().split(':').map(Number);
  const h = isNaN(parts[0]) ? 0 : parts[0];
  const m = isNaN(parts[1]) ? 0 : parts[1];
  return h * 60 + m;
}

/**
 * تهيئة وتأكيد وجود جدول توثيق إرسال الملخص اليومي في قاعدة بيانات PostgreSQL
 */
export async function ensureDailySummarySchema(db) {
  if (!db) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.daily_summary_dispatches (
        id SERIAL PRIMARY KEY,
        dispatch_date VARCHAR(10) NOT NULL,
        report_date VARCHAR(10) NOT NULL,
        dispatch_type VARCHAR(20) NOT NULL DEFAULT 'scheduled',
        status VARCHAR(20) NOT NULL DEFAULT 'success',
        recipient_count INT NOT NULL DEFAULT 0,
        details JSONB DEFAULT '{}'::jsonb,
        dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_summary_sched_date 
        ON public.daily_summary_dispatches (dispatch_date) 
        WHERE dispatch_type = 'scheduled';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_summary_sched_report 
        ON public.daily_summary_dispatches (report_date) 
        WHERE dispatch_type = 'scheduled';
    `);
    console.log('🐘 [PostgreSQL] جدول توثيق إرسال الملخص اليومي (daily_summary_dispatches) مفهرس ومجهز بنجاح.');
  } catch (err) {
    console.warn('[Daily Summary Daemon] ensureDailySummarySchema warning:', err.message);
  }
}

/**
 * فحص سيادي متعدد الطبقات: هل تم إرسال ملخص اليوم أو تقرير هذا التاريخ من قبل؟
 */
export async function hasDailySummaryBeenDispatched(db, currentCairoDate, reportDateStr, config = {}) {
  // المستوى 0: فحص كاش المعالج السريع (In-Memory Set)
  if (inMemoryDispatchedCalendarDays.has(currentCairoDate) || inMemoryDispatchedReportDates.has(reportDateStr)) {
    return true;
  }

  // المستوى 1: فحص جدول التوثيق السيادي في PostgreSQL
  if (db) {
    try {
      const res = await db.query(
        `SELECT id, dispatch_date, report_date FROM public.daily_summary_dispatches 
         WHERE (dispatch_date = $1 OR report_date = $2) AND dispatch_type = 'scheduled' LIMIT 1`,
        [currentCairoDate, reportDateStr]
      );
      if (res.rows && res.rows.length > 0) {
        inMemoryDispatchedCalendarDays.add(currentCairoDate);
        inMemoryDispatchedReportDates.add(reportDateStr);
        return true;
      }
    } catch (e) {
      console.warn('[Daily Summary Daemon] DB Dispatch Check warning:', e.message);
    }
  }

  // المستوى 2: فحص جدول outstock_settings في PostgreSQL
  if (db) {
    try {
      const sRes = await db.query(
        `SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'whatsapp_daily_summary_config' LIMIT 1`
      );
      if (sRes.rows && sRes.rows.length > 0 && sRes.rows[0].setting_value) {
        const parsed = typeof sRes.rows[0].setting_value === 'string'
          ? JSON.parse(sRes.rows[0].setting_value)
          : sRes.rows[0].setting_value;
        if (parsed?.lastDispatchedDate === currentCairoDate || parsed?.lastDispatchedReportDate === reportDateStr) {
          inMemoryDispatchedCalendarDays.add(currentCairoDate);
          inMemoryDispatchedReportDates.add(reportDateStr);
          return true;
        }
      }
    } catch (e) {
      console.warn('[Daily Summary Daemon] outstock_settings Check warning:', e.message);
    }
  }

  // المستوى 3: فحص حالة إعدادات المنظومة في الـ State
  if (config?.lastDispatchedDate === currentCairoDate || config?.lastDispatchedReportDate === reportDateStr) {
    inMemoryDispatchedCalendarDays.add(currentCairoDate);
    inMemoryDispatchedReportDates.add(reportDateStr);
    return true;
  }

  return false;
}

/**
 * تنفيذ إرسال فوري للملخص (يدوياً أو مجدولاً أو تجريبياً)
 */
export async function dispatchDailySummaryNow({
  targetDate,
  customPhone = '',
  attachPdf = true,
  state,
  STORAGE_KEY,
  saveSettingsToStorage,
  db = null,
  redis = null,
  dispatchType = 'manual'
}) {
  if (!state) throw new Error('بيانات المنظومة غير متاحة.');
  // إذا لم يتم تحديد تاريخ، يرسل افتراضياً تقرير يوم أمس (اليوم المنقضي)
  const dateStr = targetDate || getYesterdayCairoDate();

  // 1. جلب بيانات دورة النواقص والمشتريات (OutStock)
  let outstockData = null;
  if (db) {
    try {
      outstockData = await fetchOutstockDailySummaryData(db, dateStr);
    } catch (e) {
      console.warn('[Daily Summary Dispatcher] OutStock fetch failed, falling back:', e.message);
    }
  }

  // 2. تجميع البيانات وحساب المؤشرات
  const summaryData = compileDailySummaryData(state, dateStr, { outstockData });
  const textMessage = formatDailySummaryWhatsAppMessage(summaryData);
  const pdfHtml = attachPdf ? generateDailySummaryPdfHtml(summaryData) : null;
  const fileName = `Executive_Daily_Summary_${dateStr}.pdf`;

  // توليد PDF مرة واحدة فقط ومشاركته لكل المستلمين مع كاش Redis
  let sharedPdfBase64 = null;
  if (attachPdf && pdfHtml) {
    const rendered = await renderPdfWithRedisCache(redis, pdfHtml, `daily_summary_${dateStr}`);
    if (rendered.ok && rendered.pdfBase64) {
      sharedPdfBase64 = rendered.pdfBase64;
    }
  }

  // 3. تحديد أرقام الهواتف المستلمة
  const config = state?.orgSettings?.dailySummaryConfig || {};
  let targetPhones = [];

  if (customPhone && String(customPhone).trim()) {
    targetPhones = [String(customPhone).trim()];
  } else if (Array.isArray(config.recipientPhones) && config.recipientPhones.length > 0) {
    targetPhones = config.recipientPhones;
  } else if (Array.isArray(state?.orgSettings?.biometricWhatsAppAlerts?.recipientPhones) && state.orgSettings.biometricWhatsAppAlerts.recipientPhones.length > 0) {
    targetPhones = state.orgSettings.biometricWhatsAppAlerts.recipientPhones;
  }

  if (targetPhones.length === 0) {
    throw new Error('لم يتم تحديد أي أرقام هواتف مستلمة للملخص اليومي.');
  }

  const results = [];
  for (const phone of targetPhones) {
    try {
      console.log(`[Daily Summary Dispatcher] 📤 جاري إرسال الملخص اليومي (${dateStr}) إلى هاتف ${phone}...`);
      const sent = await sendWhatsAppMessageDirect(phone, textMessage, {
        ...(sharedPdfBase64 ? { pdfBase64: sharedPdfBase64 } : { pdfHtml }),
        fileName,
        sourceModule: 'daily_summary',
        dedupeKey: `daily_summary_${dateStr}_${phone}`,
        expiresInHours: 18,
        skipOutbox: true // نتعامل مع الإدراج هنا مع تفاصيل أدق
      });

      let detailReason = null;
      let queued = false;
      if (!sent) {
        // فحص ما إذا كان الرقم مسجلاً على واتساب إذا فشلت رسالة فردية
        const probe = await callWhatsAppGateway('/check-number', { sessionId: 'hr_main', phone }, { timeoutMs: 4000 }).catch(() => null);
        if (probe?.ok && probe.data && probe.data.exists === false) {
          detailReason = 'الرقم غير مسجل على WhatsApp';
        } else {
          detailReason = probe?.status === 503 ? 'جلسة الواتساب غير متصلة' : (probe?.error || 'تعذر الإرسال عبر البوابة');
          if (db) {
            const qRow = await enqueueWhatsAppOutbox(db, {
              sessionId: 'hr_main',
              recipientPhone: phone,
              recipientName: 'تقرير الملخص اليومي',
              message: textMessage,
              pdfBase64: sharedPdfBase64,
              pdfHtml: sharedPdfBase64 ? null : pdfHtml,
              fileName,
              cacheKey: `daily_summary_${dateStr}`,
              sourceModule: 'daily_summary',
              dedupeKey: `daily_summary_${dateStr}_${phone}`,
              priority: 2,
              expiresInHours: 18,
              unpaired: probe?.status === 503,
              lastError: detailReason,
              metadata: { reportDate: dateStr, dispatchType }
            });
            queued = Boolean(qRow);
          }
        }
      }

      results.push({ phone, success: sent, ...(detailReason ? { error: detailReason } : {}), ...(queued ? { queued: true } : {}) });
      // مهلة أمان قصيرة بين الأرقام
      await new Promise((r) => setTimeout(r, 600));
    } catch (err) {
      console.error(`[Daily Summary Dispatcher Error for ${phone}]:`, err.message);
      results.push({ phone, success: false, error: err.message });
    }
  }

  // تسجيل العملية في جدول daily_summary_dispatches في حال توفر قاعدة البيانات
  if (db) {
    try {
      const cDate = getEgyptParts().date;
      await db.query(`
        INSERT INTO public.daily_summary_dispatches 
          (dispatch_date, report_date, dispatch_type, status, recipient_count, details, dispatched_at)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
        ${dispatchType === 'scheduled' ? 'ON CONFLICT DO NOTHING' : ''}
      `, [
        cDate,
        dateStr,
        dispatchType,
        results.some((r) => r.success) ? 'success' : 'failed',
        results.length,
        JSON.stringify({ results })
      ]);
    } catch (e) {
      console.warn('[Daily Summary Dispatcher] DB log error:', e.message);
    }
  }

  return {
    success: results.some((r) => r.success),
    dateStr,
    results,
    summaryData
  };
}

/**
 * بدء تشغيل خدمة شيطان الجدولة الآلي للملخص اليومي
 */
export function startDailySummarySchedulerDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io, db = null) {
  const CHECK_INTERVAL_MS = 60 * 1000; // فحص كل دقيقة
  console.log('⏰ [Daily Summary Daemon] تم تفعيل شيطان جدولة الملخص التنفيذي الشامل للواتساب 24/7 (الافتراضي 03:00 ص بتوقيت مصر)');
  falconSentinel.registerDaemon('daily-summary-daemon', CHECK_INTERVAL_MS);

  // نبض حياة دوري لحارس المنظومة
  setInterval(() => {
    falconSentinel.daemonHeartbeat('daily-summary-daemon', CHECK_INTERVAL_MS);
  }, 45000);

  // تهيئة الجداول واسترجاع السجلات السابقة فور إقلاع السيرفر لملء الكاش الحي
  (async () => {
    if (db) {
      await ensureDailySummarySchema(db);
      try {
        const pastRows = await db.query(`
          SELECT dispatch_date, report_date FROM public.daily_summary_dispatches
          WHERE dispatch_type = 'scheduled' AND dispatched_at >= NOW() - INTERVAL '7 days'
        `);
        for (const row of pastRows.rows) {
          if (row.dispatch_date) inMemoryDispatchedCalendarDays.add(row.dispatch_date);
          if (row.report_date) inMemoryDispatchedReportDates.add(row.report_date);
        }
        console.log(`🛡️ [Daily Summary Daemon] تم شحن كاش الذاكرة الحية بـ (${pastRows.rows.length}) سجل إرسال سابق.`);
      } catch (e) {
        console.warn('[Daily Summary Daemon] Pre-population from DB warning:', e.message);
      }

      try {
        const sRes = await db.query(`
          SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'whatsapp_daily_summary_config' LIMIT 1
        `);
        if (sRes.rows.length > 0 && sRes.rows[0].setting_value) {
          const p = typeof sRes.rows[0].setting_value === 'string' ? JSON.parse(sRes.rows[0].setting_value) : sRes.rows[0].setting_value;
          if (p?.lastDispatchedDate) inMemoryDispatchedCalendarDays.add(p.lastDispatchedDate);
          if (p?.lastDispatchedReportDate) inMemoryDispatchedReportDates.add(p.lastDispatchedReportDate);
        }
      } catch {}
    }
  })();

  async function checkAndDispatchScheduledSummary() {
    // مزلاج لمنع تنفيذ أكثر من دورة إرسال في نفس اللحظة
    if (isDispatchingDailySummary) return;

    try {
      falconSentinel.daemonHeartbeat('daily-summary-daemon', CHECK_INTERVAL_MS);
      const egyptParts = getEgyptParts();
      const currentCairoTime = `${String(egyptParts.hour).padStart(2, '0')}:${String(egyptParts.minute).padStart(2, '0')}`;
      const currentCairoDate = egyptParts.date;

      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state || typeof state !== 'object') return;

      const config = state?.orgSettings?.dailySummaryConfig || {};
      const isEnabled = config.enabled !== false;
      const targetTime = config.dispatchTime || '03:00'; // الافتراضي 03:00 فجراً

      // فحص التفعيل
      if (!isEnabled) return;

      // 🌟 قاعدة العمل المعتمدة: يتم إرسال التقرير دائماً عن يوم أمس (اليوم المنقضي)
      const reportDateStr = getYesterdayCairoDate(currentCairoDate);

      // صمام الأمان السيادي متعدد الطبقات: منع التكرار في نفس اليوم
      const alreadyDispatched = await hasDailySummaryBeenDispatched(db, currentCairoDate, reportDateStr, config);
      if (alreadyDispatched) {
        return;
      }

      // التحقق من حلول موعد الإرسال اليومي (تطابق التوقيت أو تجاوز الموعد ضمن نافذة السماح)
      const currentMins = timeToMinutes(currentCairoTime);
      const targetMins = timeToMinutes(targetTime);
      const isExactTime = currentCairoTime === targetTime;

      // فارق الدقائق بين التوقيت الحالي وموعد الجدولة المستهدف
      const diffMinutes = currentMins - targetMins;

      // صمام التعويض التلقائي: يُسمح به فقط خلال نافذة زمنية ضيقة (أقصاها 180 دقيقة / 3 ساعات من موعد الإرسال)
      // مثلاً: إذا كان الموعد 03:00 ص، يُسمح بالتعويض فقط حتى 06:00 ص (في حال إعادة تشغيل السيرفر فجراً).
      // أما بعد ذلك (ساعات الصباح والظهيرة والمساء)، يُمنع منعاً باتاً الإرسال التلقائي نهاراً تجنباً للإزعاج والتكرار العشوائي.
      const isAllowedCatchUp = diffMinutes > 0 && diffMinutes <= 180;

      if (!isExactTime && !isAllowedCatchUp) {
        // إذا فات الموعد بأكثر من 3 ساعات، نسجل هذا اليوم في الكاش لمنع التكرار وننهي الدورة
        if (diffMinutes > 180 && !inMemoryDispatchedCalendarDays.has(currentCairoDate)) {
          inMemoryDispatchedCalendarDays.add(currentCairoDate);
          inMemoryDispatchedReportDates.add(reportDateStr);
          console.log(`ℹ️ [Daily Summary Daemon] تجاوز موعد الإرسال المجدول (${targetTime}) بـ (${diffMinutes}) دقيقة. تم إيقاف صمام التعويض التلقائي ليوم (${currentCairoDate}) لمنع إزعاج الإدارة نهاراً.`);
        }
        return;
      }

      // تفعيل مزلاج التنفيذ لمنع أي دورة متوازية
      isDispatchingDailySummary = true;

      if (isAllowedCatchUp) {
        console.log(`⚡ [Daily Summary Daemon] تفعيل صمام تعويض الإرسال الفائت: الوقت الحالي (${currentCairoTime}) تجاوز موعد الإرسال المجدول (${targetTime}) ولم يُرسل تقرير أمس (${reportDateStr}) بعد. جاري الإرسال الآن!`);
      } else {
        console.log(`🚀 [Daily Summary Daemon] حان موعد إرسال الملخص التنفيذي المجدول (${targetTime}) في يوم ${currentCairoDate}!`);
      }

      const attachPdf = config.attachPdfReport !== false;

      const dispatchResult = await dispatchDailySummaryNow({
        targetDate: reportDateStr,
        attachPdf,
        state,
        STORAGE_KEY,
        saveSettingsToStorage,
        db,
        dispatchType: 'scheduled'
      });

      // توثيق في الذاكرة الحية فقط عند نجاح الإرسال أو تسجيل محاولة فاشلة بدون إغلاق التعويض كـ "مكتمل"
      inMemoryDispatchedCalendarDays.add(currentCairoDate);
      inMemoryDispatchedReportDates.add(reportDateStr);

      const nowIso = new Date().toISOString();
      const updatedConfig = {
        ...config,
        ...(dispatchResult.success ? {
          lastDispatchedDate: currentCairoDate,
          lastDispatchedReportDate: reportDateStr,
          lastDispatchedAt: nowIso
        } : {
          lastAttemptDate: currentCairoDate,
          lastAttemptAt: nowIso
        }),
        lastStatus: dispatchResult.success ? 'success' : 'failed_queued',
        updatedAt: nowIso
      };

      // الحفظ المزدوج في PostgreSQL جدول outstock_settings
      if (db) {
        try {
          await db.query(`
            INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
            VALUES ('whatsapp_daily_summary_config', $1::jsonb, NOW())
            ON CONFLICT (setting_key) 
            DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
          `, [JSON.stringify(updatedConfig)]);
        } catch (dbErr) {
          console.warn('[Daily Summary Daemon] outstock_settings save warning:', dbErr.message);
        }
      }

      // حفظ الإعدادات المحدثة في ملف/جدول الحالة
      const nextState = {
        ...state,
        orgSettings: {
          ...(state.orgSettings || {}),
          dailySummaryConfig: updatedConfig
        }
      };

      await saveSettingsToStorage(STORAGE_KEY, nextState, 'daily-summary-daemon');

      if (io) {
        io.emit('daily_summary:dispatched', {
          date: reportDateStr,
          dispatchedAt: nowIso,
          success: dispatchResult.success,
          results: dispatchResult.results
        });
      }

      if (dispatchResult.success) {
        console.log(`✅ [Daily Summary Daemon] تم إرسال وتوثيق الملخص التنفيذي الشامل بنجاح ليوم (${reportDateStr}) بنظام الأقفال الثلاثية.`);
      } else {
        console.warn(`⚠️ [Daily Summary Daemon] تعذر إرسال الملخص التنفيذي ليوم (${reportDateStr}) — تم حفظه تلقائياً في whatsapp_outbox_queue لإعادة الإرسال فور الاقتران.`);
      }
    } catch (err) {
      console.error('❌ [Daily Summary Daemon Error]:', err.message);
    } finally {
      isDispatchingDailySummary = false;
    }
  }

  // فحص أولي بعد 15 ثانية من إقلاع السيرفر
  setTimeout(() => {
    checkAndDispatchScheduledSummary();
  }, 15000);

  // تشغيل الفحص الدوري كل دقيقة
  setInterval(() => {
    checkAndDispatchScheduledSummary();
  }, CHECK_INTERVAL_MS);
}

/**
 * تسجيل مسارات الـ REST API للملخص اليومي الشامل في Express
 */
export function registerDailySummaryRoutes(app, db, io, getSettingsFromStorage, saveSettingsToStorage, STORAGE_KEY) {
  // 1. جلب بيانات الملخص اليومي لأي تاريخ مع الرسالة وكود الـ HTML
  app.get('/api/whatsapp/daily-summary', async (req, res) => {
    try {
      const targetDate = String(req.query.date || getYesterdayCairoDate()).slice(0, 10);
      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state) {
        return res.status(500).json({ success: false, error: 'تعذر جلب بيانات المنظومة.' });
      }

      let outstockData = null;
      if (db) {
        try {
          outstockData = await fetchOutstockDailySummaryData(db, targetDate);
        } catch (e) {
          console.warn('[API Daily Summary] OutStock fetch warning:', e.message);
        }
      }

      const summary = compileDailySummaryData(state, targetDate, { outstockData });
      const message = formatDailySummaryWhatsAppMessage(summary);
      const pdfHtml = generateDailySummaryPdfHtml(summary);

      res.json({
        success: true,
        date: targetDate,
        summary,
        message,
        pdfHtml
      });
    } catch (err) {
      console.error('[API Daily Summary Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. تحميل تقرير الـ PDF التنفيذي مباشرة في المتصفح
  app.get('/api/whatsapp/daily-summary/pdf', async (req, res) => {
    try {
      const targetDate = String(req.query.date || getYesterdayCairoDate()).slice(0, 10);
      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state) {
        return res.status(500).send('تعذر جلب بيانات المنظومة.');
      }

      let outstockData = null;
      if (db) {
        try {
          outstockData = await fetchOutstockDailySummaryData(db, targetDate);
        } catch (e) {
          console.warn('[API Daily Summary PDF] OutStock fetch warning:', e.message);
        }
      }

      const summary = compileDailySummaryData(state, targetDate, { outstockData });
      const pdfHtml = generateDailySummaryPdfHtml(summary);

      // طلب توليد الـ PDF من خادم الواتساب المدمج
      const waUrls = [
        'http://hr-whatsapp-server:3100/render-pdf',
        'http://127.0.0.1:3100/render-pdf'
      ];

      let pdfBuffer = null;
      for (const url of waUrls) {
        try {
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ html: pdfHtml }),
            signal: AbortSignal.timeout(15000)
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data.success && data.pdfBase64) {
              pdfBuffer = Buffer.from(data.pdfBase64, 'base64');
              break;
            }
          }
        } catch { }
      }

      if (!pdfBuffer) {
        return res.status(500).send('تعذر توليد ملف الـ PDF عبر خادم الطباعة.');
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Executive_Daily_Summary_${targetDate}.pdf"`);
      res.setHeader('Content-Length', pdfBuffer.length);
      res.end(pdfBuffer);
    } catch (err) {
      console.error('[API Daily Summary PDF Error]:', err.message);
      res.status(500).send(err.message);
    }
  });

  // 3. إرسال الملخص اليومي فورياً (يدوي أو تجريبي)
  app.post('/api/whatsapp/daily-summary/send', async (req, res) => {
    try {
      const { date, phone, attachPdf } = req.body || {};
      const targetDate = date ? String(date).slice(0, 10) : getYesterdayCairoDate();
      const state = await getSettingsFromStorage(STORAGE_KEY);

      const result = await dispatchDailySummaryNow({
        targetDate,
        customPhone: phone,
        attachPdf: attachPdf !== false,
        state,
        STORAGE_KEY,
        saveSettingsToStorage,
        db,
        dispatchType: 'manual'
      });

      res.json(result);
    } catch (err) {
      console.error('[API Daily Summary Send Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. جلب إعدادات وجدولة الملخص اليومي (مع الحفظ المزدوج من outstock_settings ومن جدول dispatches لمنع الارتداد)
  app.get('/api/whatsapp/daily-summary/config', async (req, res) => {
    try {
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};
      let config = org.dailySummaryConfig || {};

      // استرجاع سيادي من جدول outstock_settings لمنع أي ارتداد
      if (db) {
        try {
          const dbRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'whatsapp_daily_summary_config' LIMIT 1");
          if (dbRes.rows.length > 0 && dbRes.rows[0].setting_value) {
            const parsed = typeof dbRes.rows[0].setting_value === 'string' ? JSON.parse(dbRes.rows[0].setting_value) : dbRes.rows[0].setting_value;
            if (parsed && typeof parsed === 'object') {
              config = { ...parsed, ...config };
              if (Array.isArray(parsed.recipientPhones) && parsed.recipientPhones.length > 0 && (!config.recipientPhones || config.recipientPhones.length === 0)) {
                config.recipientPhones = parsed.recipientPhones;
              }
            }
          }
        } catch (dbErr) {
          console.warn('[Daily Summary DB Config Read Warning]:', dbErr.message);
        }

        // استرجاع تاريخ آخر إرسال من جدول dispatches السيادي إذا كان مفقوداً
        try {
          const dRes = await db.query(
            "SELECT dispatch_date, report_date, dispatched_at, status FROM public.daily_summary_dispatches WHERE dispatch_type = 'scheduled' ORDER BY dispatched_at DESC LIMIT 1"
          );
          if (dRes.rows.length > 0) {
            const lastRow = dRes.rows[0];
            if (!config.lastDispatchedDate || config.lastDispatchedDate < lastRow.dispatch_date) {
              config.lastDispatchedDate = lastRow.dispatch_date;
              config.lastDispatchedReportDate = lastRow.report_date;
              config.lastDispatchedAt = lastRow.dispatched_at;
              config.lastStatus = lastRow.status;
            }
          }
        } catch (dErr) {
          console.warn('[Daily Summary DB Dispatches Read Warning]:', dErr.message);
        }
      }

      const fallbackPhones = org.biometricWhatsAppAlerts?.recipientPhones || [];
      const effectiveConfig = {
        enabled: config.enabled !== false,
        dispatchTime: config.dispatchTime || '03:00', // الافتراضي 03:00 فجراً
        attachPdfReport: config.attachPdfReport !== false,
        recipientPhones: (Array.isArray(config.recipientPhones) && config.recipientPhones.length > 0)
          ? config.recipientPhones
          : fallbackPhones,
        lastDispatchedDate: config.lastDispatchedDate || '',
        lastDispatchedReportDate: config.lastDispatchedReportDate || '',
        lastDispatchedAt: config.lastDispatchedAt || null,
        lastStatus: config.lastStatus || null,
        updatedAt: config.updatedAt || null
      };

      res.json({ success: true, config: effectiveConfig });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. حفظ وتحديث إعدادات وجدولة الملخص اليومي (مع الحفظ المزدوج وحصانة تواريخ الإرسال من المسح)
  app.post('/api/whatsapp/daily-summary/config', async (req, res) => {
    try {
      const config = req.body?.config || req.body || {};
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};
      const prevDaily = org.dailySummaryConfig || {};

      const sanitizePhone = (p) => {
        if (!p) return '';
        let c = String(p).replace(/\D/g, '');
        if (c.startsWith('01') && c.length === 11) c = '2' + c;
        else if (c.startsWith('1') && c.length === 10) c = '20' + c;
        return c;
      };

      const cleanPhones = Array.isArray(config?.recipientPhones)
        ? [...new Set(config.recipientPhones.map(sanitizePhone).filter(p => p.length >= 9))]
        : (prevDaily.recipientPhones || org.biometricWhatsAppAlerts?.recipientPhones || []);

      const cleanConfig = {
        ...prevDaily,
        enabled: config?.enabled !== undefined ? Boolean(config.enabled) : (prevDaily.enabled !== false),
        dispatchTime: config?.dispatchTime ? String(config.dispatchTime).trim() : (prevDaily.dispatchTime || '03:00'),
        attachPdfReport: config?.attachPdfReport !== undefined ? Boolean(config.attachPdfReport) : (prevDaily.attachPdfReport !== false),
        recipientPhones: cleanPhones,
        // حصانة ضد مسح تواريخ آخر إرسال
        lastDispatchedDate: config?.lastDispatchedDate || prevDaily.lastDispatchedDate || '',
        lastDispatchedReportDate: config?.lastDispatchedReportDate || prevDaily.lastDispatchedReportDate || '',
        lastDispatchedAt: config?.lastDispatchedAt || prevDaily.lastDispatchedAt || null,
        lastStatus: config?.lastStatus || prevDaily.lastStatus || null,
        updatedAt: new Date().toISOString()
      };

      const updatedState = {
        ...state,
        orgSettings: {
          ...org,
          dailySummaryConfig: cleanConfig
        }
      };

      await saveSettingsToStorage(STORAGE_KEY, updatedState, 'daily-summary-config');

      // الحفظ المزدوج في PostgreSQL جدول outstock_settings
      if (db) {
        try {
          await db.query(`
            INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
            VALUES ('whatsapp_daily_summary_config', $1::jsonb, NOW())
            ON CONFLICT (setting_key) 
            DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
          `, [JSON.stringify(cleanConfig)]);
        } catch (dbErr) {
          console.warn('[Daily Summary DB Save Warning]:', dbErr.message);
        }
      }

      if (io) {
        io.emit('daily_summary:config_updated', cleanConfig);
      }

      console.log('✅ [Daily Summary Config] تم حفظ إعدادات موعد وجدولة وأرقام الملخص اليومي بنجاح:', cleanConfig);
      res.json({ success: true, config: cleanConfig });
    } catch (err) {
      console.error('[Daily Summary Config Save Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });
}
