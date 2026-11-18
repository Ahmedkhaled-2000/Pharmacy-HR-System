/**
 * 🏛️ server/daily-summary-daemon.js
 * ══════════════════════════════════════════════════════════════════════════════
 * شيطان السيرفر الآلي لجدولة وإرسال الملخص التنفيذي الشامل عبر الواتساب
 * - يعمل في الخلفية 24/7 دون توقف
 * - يعتمد على التوقيت المصري المحلي (Africa/Cairo)
 * - يدعم الموعد الافتراضي (03:00 ص) مع إمكانية التعديل اليدوي الكامل
 * - صمام حماية ذري ضد التكرار (Idempotency Shield: Once-Per-Day Guard)
 * - يدعم توليد وإرفاق تقرير PDF تنفيذي عالي الجودة مع الرسالة
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { getEgyptParts } from './egypt-time.js';
import {
  compileDailySummaryData,
  formatDailySummaryWhatsAppMessage,
  generateDailySummaryPdfHtml
} from './daily-summary-engine.js';
import { sendWhatsAppMessageDirect } from './biometric-manager.js';
import falconSentinel from './error-sentinel.js';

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
 * تنفيذ إرسال فوري للملخص (يدوياً أو تجريبياً)
 */
export async function dispatchDailySummaryNow({
  targetDate,
  customPhone = '',
  attachPdf = true,
  state,
  STORAGE_KEY,
  saveSettingsToStorage
}) {
  if (!state) throw new Error('بيانات المنظومة غير متاحة.');
  // إذا لم يتم تحديد تاريخ، يرسل افتراضياً تقرير يوم أمس (اليوم المنقضي)
  const dateStr = targetDate || getYesterdayCairoDate();

  // 1. تجميع البيانات وحساب المؤشرات
  const summaryData = compileDailySummaryData(state, dateStr);
  const textMessage = formatDailySummaryWhatsAppMessage(summaryData);
  const pdfHtml = attachPdf ? generateDailySummaryPdfHtml(summaryData) : null;
  const fileName = `Executive_Daily_Summary_${dateStr}.pdf`;

  // 2. تحديد أرقام الهواتف المستلمة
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
        pdfHtml,
        fileName
      });
      results.push({ phone, success: sent });
      // مهلة أمان قصيرة بين الأرقام
      await new Promise((r) => setTimeout(r, 600));
    } catch (err) {
      console.error(`[Daily Summary Dispatcher Error for ${phone}]:`, err.message);
      results.push({ phone, success: false, error: err.message });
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
export function startDailySummarySchedulerDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io) {
  const CHECK_INTERVAL_MS = 60 * 1000; // فحص كل دقيقة
  console.log('⏰ [Daily Summary Daemon] تم تفعيل شيطان جدولة الملخص التنفيذي الشامل للواتساب 24/7 (الافتراضي 03:00 ص بتوقيت مصر)');
  falconSentinel.registerDaemon('daily-summary-daemon', CHECK_INTERVAL_MS);

  // نبض حياة دوري لحارس المنظومة
  setInterval(() => {
    falconSentinel.daemonHeartbeat('daily-summary-daemon', CHECK_INTERVAL_MS);
  }, 45000);

  async function checkAndDispatchScheduledSummary() {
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
      const lastDispatchedDate = config.lastDispatchedDate || '';

      // فحص التفعيل
      if (!isEnabled) return;

      // 🌟 قاعدة العمل المعتمدة: يتم إرسال التقرير دائماً عن يوم أمس (اليوم المنقضي)
      // بحيث إذا أُرسل التقرير يوم 15 يتم إرسال تقرير يوم 14
      const reportDateStr = getYesterdayCairoDate(currentCairoDate);

      // صمام الأمان المزدوج: منع التكرار في نفس اليوم وتأكيد عدم إرسال تقرير أمس مسبقاً
      if (lastDispatchedDate === currentCairoDate || config.lastDispatchedReportDate === reportDateStr) {
        return;
      }

      // التحقق من حلول موعد الإرسال اليومي (تطابق التوقيت أو تجاوز الموعد مع تعويض الإرسال الفائت)
      const isExactTime = currentCairoTime === targetTime;
      const isPastDueCatchUp = currentCairoTime > targetTime;

      if (!isExactTime && !isPastDueCatchUp) {
        return;
      }

      if (isPastDueCatchUp) {
        console.log(`⚡ [Daily Summary Daemon] تفعيل صمام تعويض الإرسال الفائت: الوقت الحالي (${currentCairoTime}) تجاوز موعد الإرسال المجدول (${targetTime}) ولم يُرسل تقرير أمس (${reportDateStr}) بعد. جاري الإرسال الآن!`);
      } else {
        console.log(`🚀 [Daily Summary Daemon] حان موعد إرسال الملخص التنفيذي المجدول (${targetTime}) في يوم ${currentCairoDate}!`);
      }

      const attachPdf = config.attachPdfReport !== false; // افتراضياً مفعل مع إمكانية الإلغاء

      const dispatchResult = await dispatchDailySummaryNow({
        targetDate: reportDateStr,
        attachPdf,
        state,
        STORAGE_KEY,
        saveSettingsToStorage
      });

      // توثيق نجاح الإرسال وحفظ التاريخ لمنع التكرار
      const updatedConfig = {
        ...config,
        lastDispatchedDate: currentCairoDate,
        lastDispatchedReportDate: reportDateStr,
        lastDispatchedAt: new Date().toISOString(),
        lastStatus: dispatchResult.success ? 'success' : 'failed'
      };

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
          dispatchedAt: new Date().toISOString(),
          results: dispatchResult.results
        });
      }

      console.log(`✅ [Daily Summary Daemon] تم إرسال وتوثيق الملخص التنفيذي الشامل بنجاح ليوم (${reportDateStr}).`);
    } catch (err) {
      console.error('❌ [Daily Summary Daemon Error]:', err.message);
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

      const summary = compileDailySummaryData(state, targetDate);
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

      const summary = compileDailySummaryData(state, targetDate);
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
        saveSettingsToStorage
      });

      res.json(result);
    } catch (err) {
      console.error('[API Daily Summary Send Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. جلب إعدادات وجدولة الملخص اليومي (مع الحفظ المزدوج من outstock_settings لمنع الارتداد)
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
        lastDispatchedAt: config.lastDispatchedAt || null,
        updatedAt: config.updatedAt || null
      };

      res.json({ success: true, config: effectiveConfig });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. حفظ وتحديث إعدادات وجدولة الملخص اليومي (مع الحفظ المزدوج لمنع الارتداد)
  app.post('/api/whatsapp/daily-summary/config', async (req, res) => {
    try {
      const config = req.body?.config || req.body || {};
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};

      const sanitizePhone = (p) => {
        if (!p) return '';
        let c = String(p).replace(/\D/g, '');
        if (c.startsWith('01') && c.length === 11) c = '2' + c;
        else if (c.startsWith('1') && c.length === 10) c = '20' + c;
        return c;
      };

      const cleanPhones = Array.isArray(config?.recipientPhones)
        ? [...new Set(config.recipientPhones.map(sanitizePhone).filter(p => p.length >= 9))]
        : (org.dailySummaryConfig?.recipientPhones || org.biometricWhatsAppAlerts?.recipientPhones || []);

      const cleanConfig = {
        ...(org.dailySummaryConfig || {}),
        enabled: config?.enabled !== undefined ? Boolean(config.enabled) : true,
        dispatchTime: config?.dispatchTime ? String(config.dispatchTime).trim() : '03:00',
        attachPdfReport: config?.attachPdfReport !== undefined ? Boolean(config.attachPdfReport) : true,
        recipientPhones: cleanPhones,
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
