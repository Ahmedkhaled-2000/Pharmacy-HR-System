/**
 * 🦅 Falcon Sentinel APM & Zero-Delay Error Hunter
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك استباقي متكامل لاصطياد الأخطاء البرمجية وشذوذ الخادم (Proactive Server APM)
 * - مجسات Express الشاملة واعتراض الـ 5xx قبل شعور العميل
 * - حراس العمليات (uncaughtException & unhandledRejection)
 * - صائد الاستعلامات البطيئة لقاعدة البيانات (Slow Queries > 1.5s)
 * - الصندوق الأسود (Flight Recorder Breadcrumbs - آخر 15 خطوة للعميل)
 * - مكافحة طوفان الرسائل (Sliding Anti-Storm Debounce & Fingerprinting)
 * - التشخيص الفوري بالذكاء الاصطناعي (Google Gemini AI Root Cause & Patch)
 * - تنبيهات واتساب المطور السيادي المباشرة (dev_master)
 * - التحكم العكسي بالخادم عبر الواتساب (WhatsApp Dev CLI: !status, !restart, !mute)
 * - الشفاء الذاتي وتفريغ كاش الطوارئ (Self-Healing)
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import v8 from 'v8';
import { fileURLToPath } from 'url';
import { performance } from 'perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EMERGENCY_DUMP_FILE = path.join(__dirname, 'data', 'emergency_sentinel_dump.json');

// ضمان وجود مجلد data
try {
  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
} catch { }

class FalconSentinel {
  constructor() {
    this.app = null;
    this.db = null;
    this.io = null;
    this.redis = null;
    this.server = null;
    this.customSendWhatsApp = null;
    this.customGetDevConfig = null;

    // ذاكرة التكوين والكاش
    this.cachedConfig = null;
    this.lastConfigFetch = 0;
    this.CONFIG_CACHE_TTL = 30000; // 30 ثانية

    // ذاكرة الصندوق الأسود الحلقية لكل مستخدم/جلسة/IP (Breadcrumbs Ring Buffer)
    // Key: ip or companyCode -> Array of max 15 items
    this.breadcrumbsMap = new Map();
    this.MAX_BREADCRUMBS = 15;

    // محرك مكافحة طوفان التنبيهات (Anti-Storm Sliding Window)
    // Fingerprint -> { firstSeen, lastSent, count, suppressedCount }
    this.debounceMap = new Map();
    this.DEBOUNCE_WINDOW_MS = 15 * 60 * 1000; // 15 دقيقة
    this.ESCALATION_THRESHOLD = 25; // تنبيه تراكمي عند تكرار 25 مرة

    // وضع الصمت المؤقت بناءً على أوامر المطور (!mute 30m)
    this.muteUntil = 0;

    // شياطين الخلفية المسجلة لمراقبة نبضها (Daemon Watchdog)
    this.daemons = new Map();

    // إحصائيات الأداء والحارس
    this.stats = {
      totalErrorsCaptured: 0,
      totalAlertsSent: 0,
      totalSuppressed: 0,
      slowQueriesCount: 0,
      lastEventLoopLagMs: 0,
      startedAt: Date.now()
    };

    // مؤقت فحص موارد النظام والـ Event Loop
    this.resourceMonitorTimer = null;
    this.daemonWatchdogTimer = null;
  }

  /**
   * تهيئة الحارس وربطه بمكونات الخادم
   */
  init({ app, db, io, redis, server, sendWhatsAppViaSession, getDeveloperConfig } = {}) {
    this.app = app || this.app;
    this.db = db || this.db;
    this.io = io || this.io;
    this.redis = redis || this.redis;
    this.server = server || this.server;
    this.customSendWhatsApp = sendWhatsAppViaSession || this.customSendWhatsApp;
    this.customGetDevConfig = getDeveloperConfig || this.customGetDevConfig;

    console.log('🦅 [Falcon Sentinel] تم تفعيل محرك اصطياد الأخطاء السيادي والاستباقي بنجاح.');

    // 1. تفعيل حراس مستوى العمليات (Process Level Guardians)
    this.setupProcessGuardians();

    // 2. تفعيل مراقب موارد النظام وتجمد الـ Event Loop
    this.startResourceMonitor();

    // 3. تفعيل مراقب نبض شياطين الخلفية
    this.startDaemonWatchdog();

    // 4. ترقية جداول قاعدة البيانات لدعم ميزات الصقر السيادي
    this.ensureDatabaseSchema();

    return this;
  }

  /**
   * ترقية جدول system_error_logs لدعم الصندوق الأسود ومقاييس الأداء
   */
  async ensureDatabaseSchema() {
    if (!this.db) return;
    try {
      await this.db.query(`
        ALTER TABLE public.system_error_logs ALTER COLUMN screen_name TYPE TEXT;
        ALTER TABLE public.system_error_logs ALTER COLUMN target_file TYPE TEXT;
        ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS breadcrumbs JSONB NULL;
        ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS request_duration_ms INT NULL;
        ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS server_health_snapshot JSONB NULL;
        ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS release_version VARCHAR(50) NULL;
        CREATE INDEX IF NOT EXISTS idx_sys_err_fp ON public.system_error_logs(error_fingerprint);
      `);
    } catch (e) {
      // صامت في حال عدم توافر الصلاحيات أو اتصال مؤقت
    }
    try {
      await this.db.query(`ALTER TABLE public.outstock_branch_stock ADD COLUMN IF NOT EXISTS unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00;`);
    } catch { }
  }

  /**
   * تسجيل خطوة في الصندوق الأسود (Breadcrumbs)
   */
  addBreadcrumb(identifier, crumb) {
    if (!identifier) return;
    const cleanId = String(identifier).slice(0, 80);
    let list = this.breadcrumbsMap.get(cleanId);
    if (!list) {
      list = [];
      this.breadcrumbsMap.set(cleanId, list);
    }
    list.push({
      timestamp: new Date().toISOString(),
      method: crumb.method || 'GET',
      path: crumb.path || '/',
      status: crumb.status || 200,
      durationMs: crumb.durationMs || 0,
      userRole: crumb.userRole || null
    });
    if (list.length > this.MAX_BREADCRUMBS) {
      list.shift();
    }

    // تنظيف دوري للذاكرة لمنع تسريب الذاكرة من كثرة الـ IPs
    if (this.breadcrumbsMap.size > 2000) {
      const keys = Array.from(this.breadcrumbsMap.keys()).slice(0, 500);
      for (const k of keys) this.breadcrumbsMap.delete(k);
    }
  }

  /**
   * جلب الصندوق الأسود الخاص بهوية معينة
   */
  getBreadcrumbs(identifier) {
    if (!identifier) return [];
    return this.breadcrumbsMap.get(String(identifier).slice(0, 80)) || [];
  }

  /**
   * حراس مستوى عملية Node.js (Process Guardians)
   */
  setupProcessGuardians() {
    process.on('uncaughtException', (err) => {
      console.error('[🦅 Falcon Sentinel Caught UncaughtException]:', err);
      this.captureError(err, {
        source: 'UNCAUGHT_EXCEPTION',
        severity: 'CRITICAL',
        screen_name: 'BACKEND_KERNEL'
      });
    });

    process.on('unhandledRejection', (reason) => {
      console.error('[🦅 Falcon Sentinel Caught UnhandledRejection]:', reason);
      this.captureError(reason, {
        source: 'UNHANDLED_REJECTION',
        severity: 'HIGH',
        screen_name: 'ASYNC_PROMISE'
      });
    });

    process.on('warning', (warning) => {
      if (warning.name === 'MaxListenersExceededWarning' || warning.name === 'DeprecationWarning') {
        this.captureError(warning, {
          source: 'PROCESS_WARNING',
          severity: 'LOW',
          screen_name: 'V8_WARNING'
        });
      }
    });
  }

  /**
   * استخراج مقتطف الكود الحقيقي حول السطر المصاب من القرص مباشرة
   */
  extractSourceSnippet(filePath, line) {
    if (!filePath || !line || typeof line !== 'number') return null;
    try {
      let resolved = filePath;
      if (!path.isAbsolute(resolved)) {
        resolved = path.resolve(process.cwd(), resolved);
      }
      if (!fs.existsSync(resolved)) return null;

      const content = fs.readFileSync(resolved, 'utf-8');
      const lines = content.split('\n');
      const start = Math.max(0, line - 4);
      const end = Math.min(lines.length, line + 3);

      const snippetLines = [];
      for (let i = start; i < end; i++) {
        const lineNum = i + 1;
        const pointer = lineNum === line ? '>> ' : '   ';
        snippetLines.push(`${pointer}${String(lineNum).padStart(4, ' ')} | ${lines[i]}`);
      }
      return snippetLines.join('\n');
    } catch {
      return null;
    }
  }

  /**
   * استخراج اسم الملف ورقم السطر من الـ Stack Trace بدقة
   */
  parseStackTrace(stack) {
    if (!stack || typeof stack !== 'string') return { target_file: null, target_line: null };
    const lines = stack.split('\n');
    for (const l of lines) {
      if (l.includes('node_modules') || l.includes('node:internal') || l.includes('node:') || l.includes('error-sentinel.js') || !l.includes('at ')) continue;
      // Match (path:line:col) or at path:line:col
      const match = l.match(/\(?([A-Za-z]:\\[^:)]+|\/[^:)]+):(\d+):(\d+)\)?/);
      if (match) {
        let fPath = match[1];
        // Relativize path for cleanliness
        try {
          fPath = path.relative(process.cwd(), fPath);
        } catch { }
        return {
          target_file: fPath.replace(/\\/g, '/'),
          target_line: parseInt(match[2], 10)
        };
      }
    }
    return { target_file: null, target_line: null };
  }

  /**
   * توليد بصمة رقمية فريدة للخطأ (MD5 Fingerprint)
   */
  generateFingerprint(errMessage, targetFile, targetLine, source) {
    const normMsg = String(errMessage || '')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'UUID')
      .replace(/\b\d{10,13}\b/g, 'TIMESTAMP')
      .replace(/\b\d+\b/g, 'NUM')
      .slice(0, 150);
    const raw = `${normMsg}:${targetFile || 'unknown'}:${targetLine || 0}:${source || 'core'}`;
    return crypto.createHash('md5').update(raw).digest('hex');
  }

  /**
   * جلب إعدادات المطور مع التخزين المؤقت الذكي (Config Cache)
   */
  async getDeveloperConfig() {
    const now = Date.now();
    if (this.cachedConfig && (now - this.lastConfigFetch < this.CONFIG_CACHE_TTL)) {
      return this.cachedConfig;
    }

    if (typeof this.customGetDevConfig === 'function') {
      try {
        this.cachedConfig = await this.customGetDevConfig();
        this.lastConfigFetch = now;
        return this.cachedConfig;
      } catch { }
    }

    if (this.db) {
      try {
        const res = await this.db.query("SELECT config_value FROM public.developer_system_config WHERE config_key = 'main_config'");
        if (res.rows.length > 0 && res.rows[0].config_value) {
          const val = res.rows[0].config_value;
          const phones = Array.isArray(val.developer_phones)
            ? val.developer_phones
            : (val.developer_phone ? [val.developer_phone] : []);

          this.cachedConfig = {
            gemini_api_key: process.env.GEMINI_API_KEY || '',
            gemini_model: 'gemini-3.5-flash',
            developer_phone: val.developer_phone || phones[0] || '',
            developer_phones: phones,
            wa_alerts_enabled: true,
            alert_severity: 'all',
            auto_ai_analysis: true,
            ...val
          };
          this.lastConfigFetch = now;
          return this.cachedConfig;
        }
      } catch { }
    }

    this.cachedConfig = {
      gemini_api_key: process.env.GEMINI_API_KEY || '',
      gemini_model: 'gemini-3.5-flash',
      developer_phone: '',
      developer_phones: [],
      wa_alerts_enabled: true,
      alert_severity: 'all',
      auto_ai_analysis: true
    };
    this.lastConfigFetch = now;
    return this.cachedConfig;
  }

  /**
   * استخراج قائمة موحدة ونظيفة بكافة أرقام هواتف المطورين المصرح لهم
   */
  getAuthorizedDeveloperPhones(config) {
    const list = new Set();
    if (config?.developer_phone) {
      const clean = String(config.developer_phone).trim();
      if (clean) list.add(clean);
    }
    if (Array.isArray(config?.developer_phones)) {
      for (const p of config.developer_phones) {
        const clean = String(p).trim();
        if (clean) list.add(clean);
      }
    } else if (typeof config?.developer_phones === 'string') {
      const parts = config.developer_phones.split(/[\n,;]+/);
      for (const p of parts) {
        const clean = String(p).trim();
        if (clean) list.add(clean);
      }
    }
    return Array.from(list);
  }

  /**
   * لقطة حية لسلامة السيرفر (Server Health Snapshot)
   */
  getServerHealthSnapshot() {
    const mem = process.memoryUsage();
    return {
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
      rssMb: Math.round(mem.rss / 1024 / 1024),
      uptimeSeconds: Math.floor(process.uptime()),
      eventLoopLagMs: this.stats.lastEventLoopLagMs,
      activeSockets: this.io?.engine?.clientsCount || 0
    };
  }

  /**
   * تشخيص الخطأ واقتراح الحل بواسطة Google Gemini AI
   */
  async diagnoseWithGemini(errorData, codeSnippet, apiKey, modelName = 'gemini-3.5-flash') {
    if (!apiKey) {
      return this.generateLocalFallbackDiagnosis(errorData);
    }

    const candidateModels = [modelName, 'gemini-3.5-flash', 'gemini-2.5-flash'].filter((v, i, a) => a.indexOf(v) === i);
    const health = this.getServerHealthSnapshot();

    const systemPrompt = `أنت "الصقر السيادي" - مستشار الذكاء الاصطناعي وكبير مهندسي النظم المتخصص في تشخيص أخطاء Node.js و Express و PostgreSQL لمنظومة صيدليات عملاقة.
قم بتحليل الخطأ البرمجي وسياقه بدقة جراحية وقدم تشخيصك بلغة عربية تقنية واضحة ومباشرة.
أجب حصرياً بصيغة JSON مطابقة للشكل التالي دون أي نصوص إضافية:
{
  "severity": "CRITICAL" | "HIGH" | "MEDIUM" | "LOW",
  "title_ar": "عنوان دقيق ومختصر للمشكلة",
  "root_cause_ar": "شرح السبب الجذري في جملتين محددتين وواضحتين",
  "fix_snippet": "كود الترقيع المقترح أو الكود الآمن المصحح (مختصر ونظيف)",
  "prevention_tip": "نصيحة وقائية لمنع تكرار هذا النمط"
}`;

    const userContent = `
[معلومات الخطأ البرمجي]:
- نص الخطأ: ${errorData.error_message}
- الملف المستهدف: ${errorData.target_file || 'غير محدد'} (السطر: ${errorData.target_line || 'غير محدد'})
- الشاشة / المسار: ${errorData.screen_name || 'عام'}
- المصدر: ${errorData.source || 'EXPRESS'}
- حالة موارد السيرفر: Heap Used: ${health.heapUsedMb}MB / ${health.heapTotalMb}MB

[مقتطف الكود البرمجي حول السطر المصاب]:
${codeSnippet || errorData.code_snippet || 'غير متاح'}

[سلسلة الـ Stack Trace]:
${String(errorData.error_stack || '').slice(0, 1500)}
`;

    for (const model of candidateModels) {
      try {
        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemPrompt }] },
            contents: [{ parts: [{ text: userContent }] }],
            generationConfig: {
              response_mime_type: 'application/json',
              temperature: 0.2
            }
          }),
          signal: AbortSignal.timeout(16000)
        });

        if (!resp.ok) continue;

        const json = await resp.json();
        const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const parsed = JSON.parse(rawText);
        return {
          severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(parsed.severity) ? parsed.severity : (errorData.severity || 'HIGH'),
          title_ar: parsed.title_ar || 'عطل برمجي بالخادم',
          root_cause_ar: parsed.root_cause_ar || 'تم رصد الخطأ بواسطة Gemini AI',
          fix_snippet: parsed.fix_snippet || null,
          prevention_tip: parsed.prevention_tip || 'مراجعة معايير الكود والحماية من null values'
        };
      } catch { }
    }

    return this.generateLocalFallbackDiagnosis(errorData);
  }

  /**
   * تشخيص محلي سريع كـ Fallback عند انقطاع الـ AI
   */
  generateLocalFallbackDiagnosis(errorData) {
    const msg = String(errorData.error_message || '').toLowerCase();
    let rootCause = 'تم رصد استثناء برمجي غير متوقع في كود الخادم.';
    let fixSnippet = null;
    let severity = errorData.severity || 'HIGH';

    if (msg.includes('cannot read properties of undefined') || msg.includes('cannot read property')) {
      rootCause = 'محاولة قراءة خاصية من كائن غير معرف (Null/Undefined Reference). يجب استخدام Optional Chaining (?.) أو التحقق المسبق.';
      fixSnippet = 'const safeVal = myObj?.myProperty || defaultValue;';
    } else if (msg.includes('connection timeout') || msg.includes('etimedout') || msg.includes('econnrefused')) {
      rootCause = 'فشل الاتصال بقاعدة البيانات أو خدمة خارجية بسبب انتهاء المهلة أو رفض الاتصال الشبكي.';
      severity = 'CRITICAL';
    } else if (msg.includes('duplicate key') || msg.includes('unique constraint')) {
      rootCause = 'محاولة إدخال سجل مكرر ينتهك قيد الحقل الفريد (Unique Constraint) في قاعدة البيانات.';
      fixSnippet = 'ON CONFLICT (id) DO UPDATE SET ...';
    } else if (msg.includes('slow query')) {
      rootCause = 'استعلام قاعدة بيانات تجاوز الحد الأقصى للسرعة (1500ms). يُرجى إضافة فهرس (Index) مناسب أو تقليل حجم النتيجة.';
      severity = 'MEDIUM';
    }

    return {
      severity,
      title_ar: 'تشخيص محلي للحارس',
      root_cause_ar: rootCause,
      fix_snippet: fixSnippet,
      prevention_tip: 'تأكد من تفعيل الحماية والتحقق من المدخلات.'
    };
  }

  /**
   * إرسال رسالة واتساب المطور السيادي المباشرة (تدعم الإرسال المتعدد لكافة هواتف المطورين المصرح لهم)
   */
  async sendDeveloperWhatsApp(phone, message) {
    if (!message) return false;

    let targetPhones = [];
    if (phone) {
      targetPhones = [phone];
    } else {
      const config = await this.getDeveloperConfig();
      targetPhones = this.getAuthorizedDeveloperPhones(config);
    }

    if (targetPhones.length === 0) return false;

    let anySuccess = false;
    for (const p of targetPhones) {
      try {
        const ok = await this.sendSingleDeveloperWhatsApp(p, message);
        if (ok) anySuccess = true;
      } catch (err) {
        console.warn(`[Falcon Sentinel] Error sending WA alert to developer (${p}):`, err.message);
      }
    }
    return anySuccess;
  }

  /**
   * إرسال رسالة واتساب لرقم فردي محدد
   */
  async sendSingleDeveloperWhatsApp(phone, message) {
    if (!phone || !message) return false;

    // 1. استخدام دالة المشروع إن وُجدت
    if (typeof this.customSendWhatsApp === 'function') {
      try {
        const res = await this.customSendWhatsApp('dev_master', phone, message, { strictSession: true });
        if (res && (res === true || res.success)) return true;
      } catch { }
    }

    // 2. استخدام الاتصال المباشر بـ WhatsApp Gateway عبر منافذ السيرفر
    let cleanPhone = String(phone).replace(/\D/g, '');
    if (cleanPhone.startsWith('01')) cleanPhone = '2' + cleanPhone;
    if (cleanPhone.startsWith('1') && cleanPhone.length === 10) cleanPhone = '20' + cleanPhone;

    const urls = [
      'http://hr-whatsapp-server:3100/send',
      'http://127.0.0.1:3100/send'
    ];

    for (const u of urls) {
      try {
        const r = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: 'dev_master',
            phone: cleanPhone,
            message,
            strictSession: true
          }),
          signal: AbortSignal.timeout(12000)
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok && data.success !== false) {
          return true;
        }
      } catch { }
    }
    return false;
  }

  /**
   * صياغة رسالة الواتساب الاحترافية لهاتف المطور
   */
  buildWhatsAppMessage({ record, aiResult, breadcrumbs, health, isEscalation = false }) {
    const sev = aiResult?.severity || record.severity || 'HIGH';
    const isCritical = sev === 'CRITICAL';
    const sevIcon = isCritical ? '🔴 حرج عاجل (CRITICAL P0)' : (sev === 'HIGH' ? '🟠 خطأ برمجي (HIGH P1)' : '🟡 تحذير استباقي (WARNING P2)');

    let bcSection = '';
    if (Array.isArray(breadcrumbs) && breadcrumbs.length > 0) {
      const last3 = breadcrumbs.slice(-3);
      bcSection = `\n📼 *الصندوق الأسود (آخر مسارات العميل):*\n` +
        last3.map((b, idx) => `  ${idx + 1}. \`${b.method} ${b.path}\` [${b.status}] (${b.durationMs}ms)`).join('\n') + '\n';
    }

    let aiSection = '';
    if (aiResult?.root_cause_ar) {
      aiSection = `\n🤖 *تشخيص Gemini AI:* \n> ${aiResult.root_cause_ar}\n`;
    }
    if (aiResult?.fix_snippet) {
      aiSection += `\n🛠️ *كود الترقيع المقترح:* \n\`\`\`javascript\n${String(aiResult.fix_snippet).slice(0, 240)}\n\`\`\`\n`;
    }

    const hostUrl = (process.env.VITE_APP_URL || process.env.PUBLIC_APP_URL || 'https://pharmasystem.net').replace(/\/+$/, '');
    const errLink = `${hostUrl}/developer?tab=telemetry&err=${encodeURIComponent(record.id)}`;

    return (
      `🚨 *[تنبيه الصقر السيادي - اصطياد عطل بالخادم]* 🚨\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `💥 *الخطورة:* ${sevIcon}\n` +
      `🏢 *المؤسسة:* ${record.company_code || 'نظام عام'}\n` +
      `📍 *الملف والسطر:* \`${record.target_file ? `${record.target_file}:${record.target_line || ''}` : (record.screen_name || 'عام')}\`\n` +
      `🛑 *الخطأ:* \`${String(record.error_message).slice(0, 160)}\`\n` +
      bcSection +
      aiSection +
      `📊 *موارد السيرفر:* RAM: ${health.heapUsedMb}MB | CPU Lag: ${health.eventLoopLagMs}ms | Sockets: ${health.activeSockets}\n` +
      (isEscalation
        ? `⚠️ *تنبيه مضاعف:* هذا الخطأ تكرر *(${record.occurrence_count})* مرة خلال دقائق!\n`
        : `🔢 *التكرار:* المرة الأولى (تم تفعيل كبح الرسائل لـ 15 دقيقة)\n`) +
      `🔗 *رابط الفحص:* \n${errLink}\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `💡 *أوامر سريعة: رد بـ \`!status\` أو \`!restart\` أو \`!mute 30m\` أو \`!logs 20\`*`
    );
  }

  /**
   * حفظ طوارئ محلي على القرص (Local Emergency Dump)
   */
  saveEmergencyDump(record) {
    try {
      let list = [];
      if (fs.existsSync(EMERGENCY_DUMP_FILE)) {
        try {
          list = JSON.parse(fs.readFileSync(EMERGENCY_DUMP_FILE, 'utf-8'));
          if (!Array.isArray(list)) list = [];
        } catch { }
      }
      list.unshift(record);
      if (list.length > 200) list = list.slice(0, 200);
      fs.writeFileSync(EMERGENCY_DUMP_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch { }
  }

  /**
   * 🎯 الدالة المركزية لاصطياد وتوثيق وتبليغ أي خطأ (The Master Capture Method)
   */
  async captureError(err, context = {}) {
    this.stats.totalErrorsCaptured++;

    try {
      const errMessage = typeof err === 'string' ? err : (err?.message || 'Unknown Server Error');
      const errStack = typeof err === 'object' && err?.stack ? err.stack : (new Error().stack || '');

      // استخراج الملف والسطر
      let parsedStack = this.parseStackTrace(errStack);
      if (!parsedStack.target_file && context.callerStack) {
        parsedStack = this.parseStackTrace(context.callerStack);
      }
      const targetFile = context.target_file || parsedStack.target_file;
      const targetLine = context.target_line || parsedStack.target_line;

      // استخراج مقتطف الكود
      const codeSnippet = context.code_snippet || this.extractSourceSnippet(targetFile, targetLine);

      // توليد البصمة
      const fingerprint = this.generateFingerprint(errMessage, targetFile, targetLine, context.source);

      // الصندوق الأسود للطلب إن وجد
      const reqIdentifier = context.req?.headers?.['x-forwarded-for'] || context.req?.ip || context.company_code || 'global';
      const breadcrumbs = this.getBreadcrumbs(reqIdentifier);

      const health = this.getServerHealthSnapshot();

      const recordId = `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const now = Date.now();

      // إدارة التكرار ومكافحة طوفان التنبيهات (Debounce & Anti-Storm)
      let debounceInfo = this.debounceMap.get(fingerprint);
      let isFirstOccurrence = false;
      let isEscalation = false;

      if (!debounceInfo || (now - debounceInfo.firstSeen > this.DEBOUNCE_WINDOW_MS)) {
        debounceInfo = { firstSeen: now, lastSent: now, count: 1, suppressedCount: 0 };
        this.debounceMap.set(fingerprint, debounceInfo);
        isFirstOccurrence = true;
      } else {
        debounceInfo.count++;
        debounceInfo.suppressedCount++;
        // فحص التنبيه التراكمي
        if (debounceInfo.count === this.ESCALATION_THRESHOLD || debounceInfo.count === (this.ESCALATION_THRESHOLD * 3)) {
          isEscalation = true;
          debounceInfo.lastSent = now;
        }
      }

      const finalRecord = {
        id: recordId,
        company_id: context.company_id || null,
        company_code: context.company_code || null,
        error_message: String(errMessage).slice(0, 1000),
        error_stack: String(errStack).slice(0, 4000),
        screen_name: String(context.screen_name || context.source || 'BACKEND').slice(0, 1000),
        user_role: context.user_role || 'server',
        user_agent: context.req?.headers?.['user-agent'] || 'Node.js Engine',
        target_file: targetFile,
        target_line: targetLine,
        code_snippet: codeSnippet,
        error_fingerprint: fingerprint,
        occurrence_count: debounceInfo.count,
        severity: context.severity || 'HIGH',
        status: 'open',
        breadcrumbs,
        server_health_snapshot: health,
        request_duration_ms: context.durationMs || null,
        created_at: new Date()
      };

      // 1. الحفظ في قاعدة البيانات إذا كانت متاحة، أو الطوارئ المحلية
      let dbSaved = false;
      if (this.db) {
        try {
          if (isFirstOccurrence) {
            await this.db.query(`
              INSERT INTO public.system_error_logs (
                id, company_id, company_code, error_message, error_stack, screen_name, user_role, user_agent,
                target_file, target_line, code_snippet, error_fingerprint, occurrence_count, severity, status,
                breadcrumbs, server_health_snapshot, request_duration_ms
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'open', $15, $16, $17)
            `, [
              finalRecord.id, finalRecord.company_id, finalRecord.company_code,
              finalRecord.error_message, finalRecord.error_stack, finalRecord.screen_name,
              finalRecord.user_role, finalRecord.user_agent, finalRecord.target_file,
              finalRecord.target_line, finalRecord.code_snippet, finalRecord.error_fingerprint,
              finalRecord.occurrence_count, finalRecord.severity, JSON.stringify(breadcrumbs),
              JSON.stringify(health), finalRecord.request_duration_ms
            ]);
          } else {
            await this.db.query(`
              UPDATE public.system_error_logs
              SET occurrence_count = occurrence_count + 1,
                  created_at = CURRENT_TIMESTAMP
              WHERE id = (
                SELECT id FROM public.system_error_logs
                WHERE error_fingerprint = $1 AND status = 'open'
                ORDER BY created_at DESC LIMIT 1
              )
            `, [fingerprint]);
          }
          dbSaved = true;
        } catch (dbErr) {
          console.warn('[Falcon Sentinel] تعذر الحفظ في قاعدة البيانات، جاري الحفظ المحلي:', dbErr.message);
        }
      }

      if (!dbSaved) {
        this.saveEmergencyDump(finalRecord);
      }

      // 2. البث اللحظي لغرفة المطورين المعزولة عبر WebSockets
      if (this.io) {
        try {
          this.io.to('room:developer').emit('telemetry:error_captured', {
            id: finalRecord.id,
            error_message: finalRecord.error_message,
            screen_name: finalRecord.screen_name,
            target_file: finalRecord.target_file,
            target_line: finalRecord.target_line,
            occurrence_count: finalRecord.occurrence_count,
            severity: finalRecord.severity,
            created_at: finalRecord.created_at
          });
        } catch { }
      }

      // 3. معالجة الإشعار والتنبيه في الخلفية دون أي تعطيل لمعالجة الطلبات
      setImmediate(async () => {
        try {
          const config = await this.getDeveloperConfig();
          const authorizedList = this.getAuthorizedDeveloperPhones(config);
          if (!config.wa_alerts_enabled || authorizedList.length === 0) return;

          // فحص وضع الصمت المؤقت (!mute)
          if (Date.now() < this.muteUntil) {
            this.stats.totalSuppressed++;
            return;
          }

          // فحص فلتر الخطورة
          if (config.alert_severity === 'critical_only' && finalRecord.severity !== 'CRITICAL') {
            return;
          }

          // إذا لم تكن المرة الأولى ولا إشعار طوارئ تراكمي -> نكبح الرسالة منعاً للإزعاج
          if (!isFirstOccurrence && !isEscalation) {
            this.stats.totalSuppressed++;
            return;
          }

          // تشخيص الذكاء الاصطناعي (Gemini AI)
          let aiResult = null;
          if (config.auto_ai_analysis && config.gemini_api_key) {
            aiResult = await this.diagnoseWithGemini(finalRecord, codeSnippet, config.gemini_api_key, config.gemini_model);
            if (aiResult && this.db) {
              try {
                await this.db.query(`
                  UPDATE public.system_error_logs
                  SET ai_analysis = $1::jsonb,
                      severity = $2
                  WHERE id = $3
                `, [JSON.stringify(aiResult), aiResult.severity || finalRecord.severity, finalRecord.id]);
              } catch { }
            }
          } else {
            aiResult = this.generateLocalFallbackDiagnosis(finalRecord);
          }

          // صياغة وإرسال رسالة الواتساب
          const waMessage = this.buildWhatsAppMessage({
            record: finalRecord,
            aiResult,
            breadcrumbs,
            health,
            isEscalation
          });

          const sent = await this.sendDeveloperWhatsApp(null, waMessage);
          if (sent) {
            this.stats.totalAlertsSent++;
          }
        } catch (bgErr) {
          console.warn('[Falcon Sentinel Background Alert Warning]:', bgErr.message);
        }
      });

    } catch (sentinelCatchErr) {
      console.error('[Falcon Sentinel Fail-Safe]:', sentinelCatchErr);
    }
  }

  /**
   * Express Middleware لاعتراض الطلبات وتسجيل الصندوق الأسود والتقاط الأخطاء
   */
  expressSentinelMiddleware() {
    return (req, res, next) => {
      const startTime = performance.now();
      const clientIp = req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress;
      const identifier = clientIp || 'client';

      // التقاط انتهاء الطلب
      res.on('finish', () => {
        const duration = Math.round(performance.now() - startTime);
        const status = res.statusCode;

        // تسجيل في الصندوق الأسود
        this.addBreadcrumb(identifier, {
          method: req.method,
          path: req.originalUrl || req.url,
          status,
          durationMs: duration,
          userRole: req.user?.role || null
        });

        // التقاط أخطاء الـ 5xx تلقائياً حتى لو لم ترمِ مسارات Express استثناءً
        if (status >= 500) {
          this.captureError(new Error(`HTTP ${status} Internal Server Error on ${req.method} ${req.originalUrl || req.url}`), {
            req,
            source: 'EXPRESS_5XX',
            severity: 'CRITICAL',
            screen_name: req.originalUrl || req.url,
            durationMs: duration
          });
        }
      });

      next();
    };
  }

  /**
   * Express Error Handler Middleware (يوضع في نهاية مسارات Express)
   */
  expressSentinelErrorHandler() {
    return (err, req, res, next) => {
      const duration = 0;
      this.captureError(err, {
        req,
        source: 'EXPRESS_UNCAUGHT_ROUTE',
        severity: 'CRITICAL',
        screen_name: req.originalUrl || req.url
      });

      // إرجاع رد مشفر وآمن للعميل دون كشف أسرار السيرفر
      if (!res.headersSent) {
        const errorRef = `ERR-${Date.now().toString(36).toUpperCase()}`;
        res.status(500).json({
          success: false,
          error: 'حدث عطل فني داخلي في الخادم. تم توثيق الخطأ وإرسال تنبيه فوري لفريق التطوير.',
          error_reference: errorRef
        });
      }
    };
  }

  /**
   * تغليف عميل قاعدة البيانات لاصطياد الاستعلامات البطيئة (Slow Queries > 1.5s) والأعطال
   */
  wrapDatabaseClient(db) {
    if (!db || typeof db.query !== 'function') return db;
    const originalQuery = db.query.bind(db);
    const self = this;

    db.query = async function (...args) {
      const start = performance.now();
      const queryText = typeof args[0] === 'string' ? args[0] : (args[0]?.text || '');
      const callerErr = new Error();
      try {
        const result = await originalQuery(...args);
        const duration = Math.round(performance.now() - start);

        // اصطياد الاستعلامات البطيئة
        // استعلامات حفظ الحالة الكبرى (> 6MB JSON) مسموح لها حتى 6000ms، والاستعلامات العادية حتى 2500ms
        const isStatePersistence = queryText.includes('app_settings') && queryText.includes('value_data');
        const slowThreshold = isStatePersistence ? 6000 : 2500;

        if (duration > slowThreshold && !queryText.includes('pg_stat') && !queryText.includes('LISTEN') && !queryText.includes('system_error_logs')) {
          self.stats.slowQueriesCount++;
          self.captureError(new Error(`Slow Database Query Detected (${duration}ms)`), {
            source: 'SLOW_DATABASE_QUERY',
            severity: duration > 5000 ? 'HIGH' : 'MEDIUM',
            screen_name: 'POSTGRES_DB',
            code_snippet: queryText.slice(0, 300),
            durationMs: duration,
            callerStack: callerErr.stack
          });
        }

        return result;
      } catch (err) {
        const duration = Math.round(performance.now() - start);
        // منع تسجيل أخطاء الاستعلامات الناتجة عن جدول سجل الأخطاء نفسه لتجنب الحلقات العودية والتسلسلية
        if (!queryText.includes('system_error_logs')) {
          self.captureError(err, {
            source: 'DATABASE_QUERY_EXCEPTION',
            severity: 'CRITICAL',
            screen_name: 'POSTGRES_DB',
            code_snippet: queryText.slice(0, 300),
            durationMs: duration,
            callerStack: callerErr.stack
          });
        }
        throw err;
      }
    };

    return db;
  }

  /**
   * تسجيل شيطان خلفية لمراقبة نبضه الدوري (Daemon Registration)
   */
  registerDaemon(name, expectedIntervalMs = 60000) {
    this.daemons.set(name, {
      expectedIntervalMs,
      lastHeartbeat: Date.now()
    });
  }

  /**
   * إرسال نبضة حياة من الشيطان (Heartbeat)
   */
  daemonHeartbeat(name, expectedIntervalMs = null) {
    const d = this.daemons.get(name);
    if (d) {
      d.lastHeartbeat = Date.now();
      if (expectedIntervalMs && expectedIntervalMs > 0) {
        d.expectedIntervalMs = expectedIntervalMs;
      }
    } else {
      this.daemons.set(name, {
        expectedIntervalMs: expectedIntervalMs || 60000,
        lastHeartbeat: Date.now()
      });
    }
  }

  /**
   * مراقبة نبض الشياطين (Daemon Watchdog)
   */
  startDaemonWatchdog() {
    if (this.daemonWatchdogTimer) clearInterval(this.daemonWatchdogTimer);
    this.daemonWatchdogTimer = setInterval(() => {
      const now = Date.now();
      for (const [name, info] of this.daemons.entries()) {
        const elapsed = now - info.lastHeartbeat;
        const maxAllowed = info.expectedIntervalMs * 2.8;
        if (elapsed > maxAllowed) {
          this.captureError(new Error(`Background Daemon [${name}] Missed Heartbeat (Hanging for ${Math.round(elapsed / 1000)}s)`), {
            source: 'DAEMON_HANG',
            severity: 'HIGH',
            screen_name: name
          });
          // تحديث لمنع التكرار كل دورة
          info.lastHeartbeat = now;
        }
      }
    }, 60000);
  }

  /**
   * مراقبة موارد النظام وتجمد الـ Event Loop (V8 Sentinel)
   */
  startResourceMonitor() {
    if (this.resourceMonitorTimer) clearInterval(this.resourceMonitorTimer);
    let lastTick = performance.now();

    this.resourceMonitorTimer = setInterval(() => {
      const now = performance.now();
      const delta = now - lastTick - 10000; // متوقع 10000ms
      lastTick = now;

      const lag = Math.max(0, Math.round(delta));
      this.stats.lastEventLoopLagMs = lag;

      // 1. فحص تجمد الـ Event Loop الحقيقي (> 1000ms)
      // نبضات الـ GC والـ JSON Serialization الطبيعية تستغرق حتى 500ms ولا تعتبر تجمد للنظام
      if (lag > 1000) {
        this.captureError(new Error(`Event Loop Freeze Detected (Lag: ${lag}ms)`), {
          source: 'EVENT_LOOP_LAG',
          severity: lag > 3000 ? 'HIGH' : 'MEDIUM',
          screen_name: 'V8_RUNTIME'
        });
      }

      // 2. فحص تشبع الذاكرة الفعلي بناءً على الحد الأقصى المسموح به لـ V8 Heap Limit وليس heapTotal الديناميكي
      const mem = process.memoryUsage();
      const heapLimit = v8.getHeapStatistics().heap_size_limit || Math.max(mem.heapTotal, 512 * 1024 * 1024);
      const heapRatio = mem.heapUsed / heapLimit;
      if (heapRatio > 0.88 && mem.heapUsed > 400 * 1024 * 1024) {
        this.captureError(new Error(`Critical Memory Saturation (${Math.round(heapRatio * 100)}% of V8 Heap Limit - ${Math.round(mem.heapUsed / 1024 / 1024)}MB)`), {
          source: 'MEMORY_SPIKE',
          severity: 'CRITICAL',
          screen_name: 'V8_MEMORY'
        });

        // الشفاء الذاتي: تنظيف الذاكرة التلقائي إن أمكن
        if (typeof global.gc === 'function') {
          try { global.gc(); } catch { }
        }
      }
    }, 10000);
  }

  /**
   * معالج أوامر الواتساب التفاعلية العكسية (WhatsApp Dev CLI)
   */
  async handleDevCommand(senderPhone, textMessage, extra = {}) {
    if (!textMessage || typeof textMessage !== 'string') return null;
    const rawMsg = textMessage.trim();
    if (!rawMsg) return null;

    const config = await this.getDeveloperConfig();
    const authorizedList = this.getAuthorizedDeveloperPhones(config);

    const cleanSender = String(senderPhone || '').replace(/\D/g, '');
    const senderLid = extra?.senderLid ? String(extra.senderLid).replace(/\D/g, '') : '';
    const senderJidNum = extra?.senderJid ? String(extra.senderJid).split('@')[0].split(':')[0].replace(/\D/g, '') : '';
    const candidateSenders = Array.from(new Set([cleanSender, senderLid, senderJidNum].filter(Boolean)));

    // التحقق من هوية المطور عبر مقارنة كافة المعرفات (رقم الهاتف الحقيقي و/أو الـ LID)
    const isAuthorized = authorizedList.some(authPhone => {
      let cleanAuth = String(authPhone).replace(/\D/g, '');
      if (cleanAuth.startsWith('01')) cleanAuth = '2' + cleanAuth;
      const authSuffix = cleanAuth.slice(-9);

      return candidateSenders.some(cand => {
        // 1. تطابق كامل مباشر (Exact Match - يفيد أيضاً في حال أضاف المطور الـ LID مباشرة)
        if (cand === cleanAuth) return true;
        // 2. تطابق لاحقة الـ 9 أرقام المصرية (Suffix Match)
        if (authSuffix && cand.endsWith(authSuffix)) return true;
        return false;
      });
    });

    if (!isAuthorized) {
      console.log(`[Dev CLI Ignored] Silent drop - Unauthorized command attempt from candidates: [${candidateSenders.join(', ')}], text: "${rawMsg}"`);
      return null;
    }

    // تطبيع واستخراج الأمر والوسائط بمرونة تامة (تدعم "! status" أو "status!" أو "!audit:")
    const normalized = rawMsg.replace(/^[\s!#\/:]+|[\s!#\/:]+$/g, '');
    const parts = normalized.split(/\s+/);
    const command = (parts[0] || '').toLowerCase();
    const arg = (parts[1] || '').replace(/[:!#\/]/g, '');

    switch (command) {
      case 'status':
      case 'حالة': {
        const health = this.getServerHealthSnapshot();
        const uptimeH = (health.uptimeSeconds / 3600).toFixed(1);
        return (
          `📊 *[تقرير حالة السيرفر اللحظي - الصقر السيادي]*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━\n` +
          `⚡ *حالة الخادم:* متصل ويعمل بنشاط ✅\n` +
          `⏱️ *مدة التشغيل (Uptime):* ${uptimeH} ساعة\n` +
          `💾 *الذاكرة (RAM):* ${health.heapUsedMb}MB / ${health.heapTotalMb}MB (RSS: ${health.rssMb}MB)\n` +
          `🌀 *تأخر الـ Event Loop:* ${health.eventLoopLagMs}ms\n` +
          `🔌 *المتصلون الآن (Sockets):* ${health.activeSockets}\n` +
          `🛑 *الأخطاء المصطادة الكلية:* ${this.stats.totalErrorsCaptured}\n` +
          `📲 *التنبيهات المرسلة للواتساب:* ${this.stats.totalAlertsSent}\n` +
          `🛡️ *الرسائل المكبوحة (Anti-Storm):* ${this.stats.totalSuppressed}\n` +
          `🐢 *الاستعلامات البطيئة:* ${this.stats.slowQueriesCount}\n` +
          `━━━━━━━━━━━━━━━━━━━━━━`
        );
      }

      case 'mute':
      case 'صمت': {
        let mins = 30;
        if (arg) {
          const match = arg.match(/(\d+)/);
          if (match) mins = parseInt(match[1], 10);
          if (arg.includes('h') || arg.includes('ساعة')) mins *= 60;
        }
        this.muteUntil = Date.now() + (mins * 60 * 1000);
        return `🔇 تم تفعيل وضع الصمت لتنبيهات الأخطاء على الواتساب لمدة (${mins}) دقيقة بنجاح. يمكنك استعادتها فوراً بـ \`!unmute\`.`;
      }

      case 'unmute':
      case 'تنبيه': {
        this.muteUntil = 0;
        return `🔔 تم إلغاء وضع الصمت؛ ستصلك كافة التنبيهات الفورية كالمعتاد.`;
      }

      case 'purge':
      case 'تطهير': {
        let purgedMsg = 'تم تطهير الكاش الداخلي بنجاح.';
        if (this.redis) {
          try { await this.redis.flushdb(); purgedMsg += ' (تم تفريغ Redis)'; } catch { }
        }
        if (this.io) {
          try { this.io.emit('client:purge_storage', { timestamp: Date.now() }); purgedMsg += ' (تم إرسال إشارة تطهير لكافة أجهزة العملاء)'; } catch { }
        }
        return `🧹 ${purgedMsg}`;
      }

      case 'logs':
      case 'سجل': {
        const count = Math.min(Math.max(parseInt(arg, 10) || 5, 1), 15);
        if (this.db) {
          try {
            const res = await this.db.query('SELECT created_at, severity, error_message, target_file, target_line FROM public.system_error_logs ORDER BY created_at DESC LIMIT $1', [count]);
            if (res.rows.length === 0) return '✅ لا توجد أخطاء مسجلة حالياً بالسيرفر.';
            const listStr = res.rows.map((r, i) => `${i + 1}. [${r.severity}] ${r.error_message.slice(0, 70)} (${r.target_file || 'global'}:${r.target_line || ''})`).join('\n\n');
            return `📋 *آخر ${count} أخطاء مسجلة بالسيرفر:*\n━━━━━━━━━━━━━━━━━━━━━━\n${listStr}`;
          } catch { }
        }
        return 'تعذر قراءة السجلات من قاعدة البيانات حالياً.';
      }

      case 'audit':
      case 'فحص': {
        try {
          const { falconHealthAuditor } = await import('./code-server-auditor.js');
          const auditRes = await falconHealthAuditor.runFullAudit({
            trigger: 'WA_COMMAND',
            silentIfHealthy: false,
            skipWaBroadcast: true
          });
          if (auditRes.success && auditRes.report) {
            const allIssues = [
              ...(auditRes.report.code_issues || []),
              ...(auditRes.report.schema_issues || []),
              ...(auditRes.report.infra_issues || [])
            ];
            return falconHealthAuditor.buildWhatsAppAuditMessage(auditRes.report, allIssues);
          } else {
            return `❌ تعذر إكمال الفحص الشامل: ${auditRes.error || auditRes.message || 'خطأ غير معروف'}`;
          }
        } catch (auditErr) {
          console.error('[WA !audit Error]:', auditErr);
          return `❌ حدث خطأ أثناء تشغيل الفحص: ${auditErr.message}`;
        }
      }

      case 'restart':
      case 'إعادة_تشغيل': {
        setTimeout(() => {
          console.log('[Falcon Sentinel WhatsApp CLI] Received !restart command from Developer. Initiating graceful restart...');
          process.exit(0);
        }, 1200);
        return `🔄 جاري إعادة تشغيل الخادم الآن بسلاسة (Graceful Restart)... سيعود للعمل خلال ثوانٍ معدودة.`;
      }

      case 'help':
      case 'مساعدة':
      default: {
        return (
          `🦅 *[قائمة أوامر الصقر السيادي - WhatsApp Dev CLI]*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━\n` +
          `• \`!status\` : فحص صحة وموارد الـ VPS والذاكرة\n` +
          `• \`!audit\` : إطلاق الفحص الشامل للأكواد والمخططات فوراً\n` +
          `• \`!restart\` : إعادة تشغيل الخادم بسلاسة\n` +
          `• \`!mute 30m\` : إسكات التنبيهات مؤقتاً\n` +
          `• \`!unmute\` : إعادة تفعيل التنبيهات فوراً\n` +
          `• \`!logs 5\` : جلب آخر أخطاء مسجلة\n` +
          `• \`!purge\` : تطهير كاش الـ Redis والمتصفحات\n` +
          `━━━━━━━━━━━━━━━━━━━━━━`
        );
      }
    }
  }

  /**
   * إيقاف مؤقتات المراقبة عند إغلاق التطبيق
   */
  destroy() {
    if (this.resourceMonitorTimer) clearInterval(this.resourceMonitorTimer);
    if (this.daemonWatchdogTimer) clearInterval(this.daemonWatchdogTimer);
  }
}

// إنشاء النسخة السيادية الفردية (Singleton)
export const falconSentinel = new FalconSentinel();
export default falconSentinel;

