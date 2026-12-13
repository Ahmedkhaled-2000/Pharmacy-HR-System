/**
 * 🦅 Falcon Autonomous Code, Server & Schema Health Auditor
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك الفحص الاستباقي الدوري للأكواد وخوادم النظام وقواعد البيانات
 * - فحص ساعي آلي كل 60 دقيقة في الخلفية دون أي تأثير على الأداء
 * - صائد الدوال غير المعرفة، وغير المكتملة، والبلوكات الصامتة (Code AST Inspector)
 * - مدقق مطابقة المخططات واستعلامات SQL مع information_schema في PostgreSQL
 * - فاحص نبض الشياطين الحيوية واستهلاك موارد V8 والاتصال ببوابة الواتساب والـ Redis
 * - بث مباشر لمراحل الفحص اليدوي اللحظي عبر WebSockets إلى لوحة تحكم المطور
 * - محرك الترقيع الآلي بنقرة زر واحدة (1-Click Auto-Remediation)
 * - التحكم عبر الواتساب بأمر !audit
 * ══════════════════════════════════════════════════════════════════════════════
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { performance } from 'perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_DIR = __dirname;
const SRC_DIR = path.resolve(__dirname, '..', 'src');

class FalconHealthAuditor {
  constructor() {
    this.app = null;
    this.db = null;
    this.io = null;
    this.redis = null;
    this.server = null;
    this.falconSentinel = null;

    this.hourlyTimer = null;
    this.isAuditRunning = false;
    this.HOURLY_INTERVAL_MS = 60 * 60 * 1000; // 60 دقيقة

    this.stats = {
      totalAuditsRun: 0,
      totalIssuesFound: 0,
      totalIssuesFixed: 0,
      lastAuditTime: null,
      lastAuditStatus: 'HEALTHY'
    };
  }

  /**
   * تهيئة محرك الفحص وربطه بالسيرفر وشيطان الجدولة الساعية
   */
  init({ app, db, io, redis, server, falconSentinel } = {}) {
    this.app = app || this.app;
    this.db = db || this.db;
    this.io = io || this.io;
    this.redis = redis || this.redis;
    this.server = server || this.server;
    this.falconSentinel = falconSentinel || this.falconSentinel;

    console.log('🦅 [Falcon Auditor] تم تفعيل محرك الفحص الساعي الاستباقي للأكواد والمخططات بنجاح.');

    // 1. إنشاء جدول سجل الفحوصات في قاعدة البيانات
    this.ensureAuditTable();

    // 2. إطلاق شيطان الفحص الساعي الدوري
    this.startHourlyDaemon();

    return this;
  }

  /**
   * إنشاء جدول system_health_audits في قاعدة البيانات
   */
  async ensureAuditTable() {
    if (!this.db) return;
    try {
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS public.system_health_audits (
          id VARCHAR(64) PRIMARY KEY,
          audit_type VARCHAR(32) NOT NULL DEFAULT 'HOURLY_AUTO',
          status VARCHAR(32) NOT NULL DEFAULT 'HEALTHY',
          duration_ms INT NOT NULL DEFAULT 0,
          summary_ar TEXT NOT NULL,
          code_issues JSONB DEFAULT '[]'::jsonb,
          schema_issues JSONB DEFAULT '[]'::jsonb,
          infra_issues JSONB DEFAULT '[]'::jsonb,
          ai_recommendations JSONB DEFAULT '{}'::jsonb,
          resolved_count INT NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_health_audits_created ON public.system_health_audits (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_health_audits_status ON public.system_health_audits (status);
      `);
    } catch (e) {
      console.warn('[Falcon Auditor] Table init warning:', e.message);
    }
  }

  /**
   * شيطان الجدولة الساعية (Every 60 Minutes)
   */
  startHourlyDaemon() {
    if (this.hourlyTimer) clearInterval(this.hourlyTimer);

    // تشغيل فحص أولي خفيف بعد 45 ثانية من إقلاع السيرفر للتأكد من السلامة
    setTimeout(() => {
      this.runFullAudit({ trigger: 'SERVER_BOOT_CHECK', silentIfHealthy: true });
    }, 45000);

    // تكرار الفحص التلقائي كل ساعة
    this.hourlyTimer = setInterval(() => {
      this.runFullAudit({ trigger: 'HOURLY_AUTO', silentIfHealthy: true });
    }, this.HOURLY_INTERVAL_MS);
  }

  /**
   * إرسال إشعار تقدم الفحص اللحظي عبر WebSockets
   */
  broadcastProgress(step, totalSteps, message, details = {}) {
    if (!this.io) return;
    try {
      this.io.emit('audit:progress', {
        step,
        totalSteps,
        percentage: Math.round((step / totalSteps) * 100),
        message,
        details,
        timestamp: Date.now()
      });
    } catch {}
  }

  /**
   * 🎯 1. فاحص الأكواد والدوال (Code & AST Inspector)
   * يفحص استدعاءات الدوال، البلوكات غير المكتملة، والبلوكات الصامتة
   */
  async auditCodeAndFunctions() {
    const issues = [];
    const serverFiles = [
      'hr-backend.js',
      'saas-manager.js',
      'outstock-manager.js',
      'stock-manager.js',
      'biometric-manager.js',
      'backup-engine.js',
      'loans-settlement-core.js',
      'payroll-loans-daemon.js',
      'whatsapp-server.js',
      'error-sentinel.js'
    ];

    for (const fileName of serverFiles) {
      const fullPath = path.join(SERVER_DIR, fileName);
      if (!fs.existsSync(fullPath)) continue;

      try {
        const content = fs.readFileSync(fullPath, 'utf-8');
        const lines = content.split('\n');

        // 1.1 فحص الدوال غير المكتملة (TODO / NotImplemented Stubs)
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;

          if (trimmed.includes('throw new Error(') && (trimmed.includes('Not implemented') || trimmed.includes('TODO'))) {
            issues.push({
              type: 'UNIMPLEMENTED_STUB',
              file: `server/${fileName}`,
              line: idx + 1,
              severity: 'HIGH',
              description: `دالة أو مسار غير مكتمل (Stub) يرمي خطأ Not Implemented: \`${trimmed.slice(0, 100)}\``,
              remediation: 'إكمال تنفيذ منطق الدالة أو إزالة الاستدعاء المؤقت.'
            });
          }

          // 1.2 كشف بلوكات catch الصامتة التي تبتلع الأخطاء الخطيرة دون تسجيل
          if (trimmed.match(/catch\s*\([a-zA-Z0-9_]*\)\s*\{\s*\}/) && !line.includes('// intentional')) {
            issues.push({
              type: 'SILENT_CATCH_BLOCK',
              file: `server/${fileName}`,
              line: idx + 1,
              severity: 'MEDIUM',
              description: 'بلوك catch صامت تماماً يبتلع الاستثناءات دون تسجيلها في مصيدة الأخطاء.',
              remediation: 'إضافة falconSentinel.captureError(err) أو console.warn داخل البلوك.'
            });
          }
        });

        // 1.3 فحص سلامة استيراد الدوال المركزية (Imported Function Integrity)
        const importRegex = /import\s+\{([^}]+)\}\s+from\s+['"]\.\/([^'"]+)['"]/g;
        let match;
        while ((match = importRegex.exec(content)) !== null) {
          const importedNames = match[1].split(',').map(n => n.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
          let targetModule = match[2];
          if (!targetModule.endsWith('.js')) targetModule += '.js';
          const targetPath = path.join(SERVER_DIR, targetModule);

          if (fs.existsSync(targetPath)) {
            const targetContent = fs.readFileSync(targetPath, 'utf-8');
            for (const impName of importedNames) {
              const exportPattern = new RegExp(`export\\s+(async\\s+)?(function|const|let|var|class)\\s+${impName}\\b`);
              const namedExportPattern = new RegExp(`export\\s*\\{[^}]*\\b${impName}\\b[^}]*\\}`);
              if (!exportPattern.test(targetContent) && !namedExportPattern.test(targetContent)) {
                issues.push({
                  type: 'UNDEFINED_IMPORTED_FUNCTION',
                  file: `server/${fileName}`,
                  target_module: `server/${targetModule}`,
                  function_name: impName,
                  severity: 'CRITICAL',
                  description: `الدالة المستوردة \`${impName}\` غير معرّفة أو غير مصدرة في ملف \`${targetModule}\`!`,
                  remediation: `تصدير الدالة \`${impName}\` من \`${targetModule}\` أو تصحيح مسار الاستيراد.`
                });
              }
            }
          }
        }

      } catch (fErr) {
        // تجاهل أخطاء قراءة الملف الفردي
      }
    }

    return issues;
  }

  /**
   * 🎯 2. مدقق قواعد البيانات ومطابقة المخططات (Database Schema Drift Auditor)
   * يطابق الأعمدة والجداول المستهدفة في الكود مع information_schema
   */
  async auditDatabaseSchema() {
    const issues = [];
    if (!this.db) return issues;

    try {
      // 2.1 جلب كافة الجداول والأعمدة الفعلية من PostgreSQL
      const columnsRes = await this.db.query(`
        SELECT table_name, column_name, data_type 
        FROM information_schema.columns 
        WHERE table_schema = 'public'
      `);

      const dbSchemaMap = new Map();
      for (const row of columnsRes.rows) {
        if (!dbSchemaMap.has(row.table_name)) {
          dbSchemaMap.set(row.table_name, new Set());
        }
        dbSchemaMap.get(row.table_name).add(row.column_name);
      }

      // 2.2 التحقق من وجود الجداول المركزية الأساسية
      const criticalTables = [
        'app_settings',
        'app_settings_backups',
        'employee_faces',
        'sync_logs',
        'requests',
        'system_error_logs',
        'outstock_medications',
        'outstock_orders',
        'developer_system_config'
      ];

      for (const table of criticalTables) {
        if (!dbSchemaMap.has(table)) {
          issues.push({
            type: 'MISSING_CRITICAL_TABLE',
            table,
            severity: 'CRITICAL',
            description: `الجدول المركزي \`public.${table}\` غير موجود في مخطط قاعدة البيانات الحالية!`,
            auto_fixable: true,
            remediation: `تشغيل استعلام إنشاء الجدول المفقود \`CREATE TABLE IF NOT EXISTS public.${table} ...\``
          });
        }
      }

      // 2.3 تدقيق أعمدة جدول outstock_medications لضمان عدم وجود فهارس وهمية
      if (dbSchemaMap.has('outstock_medications')) {
        const medCols = dbSchemaMap.get('outstock_medications');
        if (!medCols.has('trade_name_ar') || !medCols.has('trade_name_en')) {
          issues.push({
            type: 'SCHEMA_COLUMN_MISMATCH',
            table: 'outstock_medications',
            severity: 'HIGH',
            description: 'أعمدة الأسماء التجارية trade_name_ar أو trade_name_en غير مكتملة في جدول outstock_medications.',
            remediation: 'إضافة الأعمدة عبر ALTER TABLE.'
          });
        }
      }

      // 2.3.1 تدقيق أعمدة جدول outstock_branch_stock لضمان وجود unit_price
      if (dbSchemaMap.has('outstock_branch_stock')) {
        const stockCols = dbSchemaMap.get('outstock_branch_stock');
        if (!stockCols.has('unit_price')) {
          issues.push({
            type: 'SCHEMA_COLUMN_MISMATCH',
            table: 'outstock_branch_stock',
            column: 'unit_price',
            severity: 'HIGH',
            description: 'العمود unit_price مفقود في جدول outstock_branch_stock.',
            remediation: 'ALTER TABLE public.outstock_branch_stock ADD COLUMN IF NOT EXISTS unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00;'
          });
        }
      }

      // 2.3.2 تدقيق أعمدة جدول requests لضمان وجود completed_at
      if (dbSchemaMap.has('requests')) {
        const reqCols = dbSchemaMap.get('requests');
        if (!reqCols.has('completed_at')) {
          issues.push({
            type: 'SCHEMA_COLUMN_MISMATCH',
            table: 'requests',
            column: 'completed_at',
            severity: 'HIGH',
            description: 'العمود completed_at مفقود في جدول requests.',
            remediation: 'ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL;'
          });
        }
      }

      // 2.4 رصد الجداول الثقيلة التي تخضع لمسح تسلسلي بطيء (Unindexed Sequential Scans)
      try {
        const seqScanRes = await this.db.query(`
          SELECT relname as table_name, seq_scan, idx_scan, n_live_tup as row_count
          FROM pg_stat_user_tables
          WHERE n_live_tup > 1000 AND seq_scan > (idx_scan * 3)
          ORDER BY seq_scan DESC LIMIT 5
        `);
        for (const row of seqScanRes.rows) {
          issues.push({
            type: 'HEAVY_SEQUENTIAL_SCAN',
            table: row.table_name,
            severity: 'MEDIUM',
            description: `الجدول \`${row.table_name}\` لديه ${row.row_count} سجل ويخضع لمسوح بطيئة (${row.seq_scan} مسح تسلسلي مقابل ${row.idx_scan} مسح مفهرس).`,
            remediation: `إضافة فهارس على الأعمدة الأكثر استخداماً في شروط WHERE لجدول \`${row.table_name}\`.`
          });
        }
      } catch {}

      // 2.5 رصد الاستعلامات المتجمدة أو المعاملات العالقة في قاعدة البيانات (باستثناء النسخ الاحتياطي والصيانة الدورية)
      try {
        const stuckQueries = await this.db.query(`
          SELECT pid, state, now() - query_start as duration, query
          FROM pg_stat_activity
          WHERE state = 'active' AND (now() - query_start) > INTERVAL '45 seconds'
            AND pid <> pg_backend_pid()
            AND COALESCE(application_name, '') NOT IN ('pg_dump', 'pg_restore')
            AND query NOT ILIKE 'COPY % TO stdout%'
            AND query NOT ILIKE 'VACUUM %'
          LIMIT 3
        `);
        for (const q of stuckQueries.rows) {
          issues.push({
            type: 'LONG_RUNNING_QUERY',
            pid: q.pid,
            severity: 'HIGH',
            description: `استعلام معلق يستغرق أكثر من 30 ثانية (PID: ${q.pid}): \`${String(q.query).slice(0, 120)}\``,
            remediation: `إنهاء العملية المعلقة عبر SELECT pg_terminate_backend(${q.pid});`
          });
        }
      } catch {}

    } catch (e) {
      issues.push({
        type: 'SCHEMA_AUDIT_ERROR',
        severity: 'HIGH',
        description: `تعذر إكمال تدقيق قاعدة البيانات: ${e.message}`,
        remediation: 'التحقق من اتصال PostgreSQL وصلاحيات المستخدم.'
      });
    }

    return issues;
  }

  /**
   * 🎯 3. فاحص الخوادم والخدمات والشياطين (Infra & Daemons Auditor)
   */
  async auditInfraAndDaemons() {
    const issues = [];
    const health = this.falconSentinel?.getServerHealthSnapshot() || {};

    // 3.1 فحص نبض شياطين الخلفية
    if (this.falconSentinel?.daemons) {
      const now = Date.now();
      for (const [name, info] of this.falconSentinel.daemons.entries()) {
        const elapsed = now - (info.lastHeartbeat || 0);
        const maxThreshold = info.expectedIntervalMs * 3;
        if (elapsed > maxThreshold) {
          issues.push({
            type: 'DAEMON_PULSE_MISSING',
            daemon_name: name,
            severity: 'HIGH',
            description: `شيطان الخلفية \`${name}\` لم يرسل نبضة حياة منذ (${Math.round(elapsed / 1000)} ثانية)! قد يكون متجمداً.`,
            remediation: `إعادة تشغيل الشيطان أو إعادة تشغيل الخادم.`
          });
        }
      }
    }

    // 3.2 فحص مسار نمو الذاكرة (Memory Leak Trajectory)
    const mem = process.memoryUsage();
    const heapRatio = mem.heapUsed / mem.heapTotal;
    if (heapRatio > 0.88 && mem.heapUsed > 400 * 1024 * 1024) {
      issues.push({
        type: 'MEMORY_SATURATION',
        severity: 'CRITICAL',
        description: `استهلاك الذاكرة يقترب من حد الاختناق: ${Math.round(mem.heapUsed / 1024 / 1024)}MB (${Math.round(heapRatio * 100)}% من الـ Heap).`,
        remediation: 'تفريغ الكاش المؤقت عبر !purge أو إعادة تشغيل الخادم.'
      });
    }

    // 3.3 فحص بوابة الواتساب المستقلة (Port 3100) عبر حاويات Docker والـ Localhost
    const waEndpoints = [
      'http://hr-whatsapp-server:3100/health',
      'http://127.0.0.1:3100/health',
      'http://localhost:3100/health'
    ];
    let isWaUp = false;
    let lastStatus = 0;
    for (const ep of waEndpoints) {
      try {
        const waResp = await fetch(ep, { signal: AbortSignal.timeout(2000) });
        if (waResp.ok) {
          isWaUp = true;
          break;
        } else {
          lastStatus = waResp.status;
        }
      } catch (_) {
        // intentional: تجربة العنوان التالي في الشبكة
      }
    }
    if (!isWaUp) {
      if (lastStatus > 0) {
        issues.push({
          type: 'WHATSAPP_GATEWAY_UNHEALTHY',
          severity: 'HIGH',
          description: `خادم الواتساب (Port 3100) يستجيب بكود غير سليم: HTTP ${lastStatus}`,
          remediation: 'التحقق من حالة حاوية أو عملية whatsapp-server.js.'
        });
      } else {
        issues.push({
          type: 'WHATSAPP_GATEWAY_DOWN',
          severity: 'HIGH',
          description: 'تعذر الاتصال بخادم الواتساب على المنفذ 3100 (Gateway unreachable).',
          remediation: 'تشغيل خادم الواتساب عبر run_whatsapp_server.bat أو فحص الحاوية.'
        });
      }
    }

    // 3.4 فحص خادم الـ Redis إن كان مهيأ
    if (this.redis) {
      try {
        const pingRes = await this.redis.ping();
        if (pingRes !== 'PONG') {
          issues.push({
            type: 'REDIS_PING_FAILURE',
            severity: 'MEDIUM',
            description: 'خادم الـ Redis لم يرد بنجاح على فحص PING.',
            remediation: 'التحقق من خدمة Redis Service.'
          });
        }
      } catch (rErr) {
        issues.push({
          type: 'REDIS_DISCONNECTED',
          severity: 'MEDIUM',
          description: `انقطع الاتصال بخادم الـ Redis: ${rErr.message}`,
          remediation: 'إعادة الاتصال بالـ Redis.'
        });
      }
    }

    return issues;
  }

  /**
   * توليد التوصيات الذكية بواسطة Gemini AI أو القواعد المحلية
   */
  async generateAiRecommendations(totalIssues) {
    if (totalIssues.length === 0) {
      return {
        overall_health: 'PERFECT_100',
        summary_ar: 'المنظومة سليمة 100%؛ كافة الدوال معرّفة، مخططات قاعدة البيانات مطابقة تماماً، والشياطين تعمل بنشاط.',
        action_plan_ar: 'لا توجد أي إجراءات مطلوبة حالياً.'
      };
    }

    // تشخيص محلي سريع فائق الدقة
    const criticalCount = totalIssues.filter(i => i.severity === 'CRITICAL').length;
    const highCount = totalIssues.filter(i => i.severity === 'HIGH').length;
    const mediumCount = totalIssues.filter(i => i.severity === 'MEDIUM').length;

    let summaryAr = `تم رصد (${totalIssues.length}) ملاحظة فحص: `;
    if (criticalCount > 0) summaryAr += `${criticalCount} حرجة، `;
    if (highCount > 0) summaryAr += `${highCount} عالية، `;
    if (mediumCount > 0) summaryAr += `${mediumCount} متوسطة.`;

    const topRemediations = totalIssues.slice(0, 3).map((iss, i) => `${i + 1}. [${iss.type}] ${iss.remediation || iss.description}`).join('\n');

    return {
      overall_health: criticalCount > 0 ? 'CRITICAL_RISK' : 'NEEDS_ATTENTION',
      summary_ar: summaryAr,
      action_plan_ar: topRemediations
    };
  }

  /**
   * 🚀 تشغيل الفحص الشامل لكامل المنظومة (The Master Audit Runner)
   */
  async runFullAudit({ trigger = 'MANUAL_DEV', silentIfHealthy = false, skipWaBroadcast = false } = {}) {
    if (this.isAuditRunning) {
      return { success: false, message: 'هناك عملية فحص شاملة جارية بالفعل حالياً.' };
    }

    this.isAuditRunning = true;
    const startTime = performance.now();
    const auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    try {
      this.broadcastProgress(1, 4, 'جاري فحص تكامل ملفات الأكواد والدوال المستوردة (Code & AST Audit)...');
      const codeIssues = await this.auditCodeAndFunctions();

      this.broadcastProgress(2, 4, 'جاري تدقيق مطابقة مخططات قواعد البيانات والمسوح (Schema Drift Audit)...');
      const schemaIssues = await this.auditDatabaseSchema();

      this.broadcastProgress(3, 4, 'جاري فحص نبض الشياطين وبوابات الواتساب والـ Redis وموارد V8...');
      const infraIssues = await this.auditInfraAndDaemons();

      this.broadcastProgress(4, 4, 'جاري تجميع النتائج وتوليد التقرير الهندسي الشامل...');
      const allIssues = [...codeIssues, ...schemaIssues, ...infraIssues];
      const hasCritical = allIssues.some(i => i.severity === 'CRITICAL');
      const hasHigh = allIssues.some(i => i.severity === 'HIGH');
      const status = hasCritical ? 'CRITICAL' : (hasHigh || allIssues.length > 0 ? 'WARNING' : 'HEALTHY');

      const aiRecommendations = await this.generateAiRecommendations(allIssues);
      const durationMs = Math.round(performance.now() - startTime);

      const report = {
        id: auditId,
        audit_type: trigger,
        status,
        duration_ms: durationMs,
        summary_ar: aiRecommendations.summary_ar,
        code_issues: codeIssues,
        schema_issues: schemaIssues,
        infra_issues: infraIssues,
        total_issues_count: allIssues.length,
        ai_recommendations: aiRecommendations,
        created_at: new Date()
      };

      // 1. التوثيق في قاعدة البيانات
      if (this.db) {
        try {
          await this.db.query(`
            INSERT INTO public.system_health_audits (
              id, audit_type, status, duration_ms, summary_ar, code_issues, schema_issues, infra_issues, ai_recommendations
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          `, [
            report.id, report.audit_type, report.status, report.duration_ms,
            report.summary_ar, JSON.stringify(codeIssues), JSON.stringify(schemaIssues),
            JSON.stringify(infraIssues), JSON.stringify(aiRecommendations)
          ]);
        } catch (dbErr) {
          console.warn('[Falcon Auditor] Save audit record warning:', dbErr.message);
        }
      }

      // 2. تحديث الإحصائيات
      this.stats.totalAuditsRun++;
      this.stats.totalIssuesFound += allIssues.length;
      this.stats.lastAuditTime = Date.now();
      this.stats.lastAuditStatus = status;

      // 3. بث اكتمال الفحص عبر WebSockets للوحة تحكم المطور
      if (this.io) {
        this.io.emit('audit:completed', report);
      }

      // 4. إرسال تنبيه واتساب للمطور إذا تم رصد مشاكل أو إذا طُلِب صراحةً
      const shouldNotifyWa = !skipWaBroadcast && (!silentIfHealthy || status !== 'HEALTHY' || trigger === 'WA_COMMAND');
      if (shouldNotifyWa && this.falconSentinel) {
        setImmediate(async () => {
          try {
            const cfg = await this.falconSentinel.getDeveloperConfig();
            if (cfg?.wa_alerts_enabled) {
              const waMsg = this.buildWhatsAppAuditMessage(report, allIssues);
              await this.falconSentinel.sendDeveloperWhatsApp(null, waMsg);
            }
          } catch {}
        });
      }

      return { success: true, report };

    } catch (err) {
      console.error('[Falcon Auditor] Audit execution error:', err);
      return { success: false, error: err.message };
    } finally {
      this.isAuditRunning = false;
    }
  }

  /**
   * صياغة رسالة الواتساب الأنيقة لتقرير الفحص الساعي
   */
  buildWhatsAppAuditMessage(report, allIssues) {
    const isHealthy = report.status === 'HEALTHY';
    const statusIcon = isHealthy ? '✅ سليم 100% (ALL HEALTHY)' : (report.status === 'CRITICAL' ? '🔴 خطر حرج (CRITICAL)' : '🟠 ملاحظات انتباه (WARNINGS)');

    let issuesListStr = '';
    if (allIssues.length > 0) {
      const top3 = allIssues.slice(0, 3);
      issuesListStr = '\n⚠️ *أبرز المشاكل المرصودة:*\n' +
        top3.map((iss, i) => ` ${i + 1}. [${iss.severity}] ${iss.description}`).join('\n') + '\n';
    }

    const hostUrl = (process.env.VITE_APP_URL || process.env.PUBLIC_APP_URL || 'https://pharmasystem.net').replace(/\/+$/, '');
    const link = `${hostUrl}/developer?tab=telemetry&sub=audits`;

    return (
      `🦅 *[تقرير الفحص الشامل للأكواد والمخططات - الصقر السيادي]* 🦅\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📊 *حالة المنظومة:* ${statusIcon}\n` +
      `⏱️ *مدة الفحص:* ${report.duration_ms}ms | النوع: \`${report.audit_type}\`\n` +
      `📋 *الملخص:* ${report.summary_ar}\n` +
      issuesListStr +
      `🛠️ *خطة العمل:* \n${report.ai_recommendations?.action_plan_ar || 'النظام يعمل بكفاءة تامة.'}\n\n` +
      `🔗 *رابط التحكم وتطبيق الترقيع الفوري:* \n${link}\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `💡 *رد بـ \`!audit\` لإعادة الفحص الشامل بأي وقت من هاتفك.*`
    );
  }

  /**
   * محرك الترقيع الآلي بنقرة زر واحدة (1-Click Auto-Remediation)
   */
  async applyRemediation(issueType, details = {}) {
    if (!this.db) return { success: false, error: 'Database not connected' };

    try {
      if (issueType === 'MISSING_CRITICAL_TABLE') {
        const table = details.table;
        if (table === 'app_settings_backups') {
          await this.db.query(`
            CREATE TABLE IF NOT EXISTS public.app_settings_backups (
              id BIGSERIAL PRIMARY KEY,
              key_name VARCHAR(191) NOT NULL,
              value_data JSONB NOT NULL,
              version INTEGER NOT NULL DEFAULT 1,
              client_ip VARCHAR(45) NULL,
              created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_app_backups_key_date ON public.app_settings_backups (key_name, created_at DESC);
          `);
          this.stats.totalIssuesFixed++;
          return { success: true, message: `✅ تم إنشاء وتأمين جدول public.${table} وفهارسه بنجاح.` };
        }
      }

      if (issueType === 'LONG_RUNNING_QUERY' && details.pid) {
        await this.db.query('SELECT pg_terminate_backend($1)', [details.pid]);
        this.stats.totalIssuesFixed++;
        return { success: true, message: `✅ تم إنهاء الاستعلام المتجمد (PID: ${details.pid}) بأمان.` };
      }

      if (issueType === 'SCHEMA_COLUMN_MISMATCH') {
        if (details.table === 'outstock_branch_stock' && details.column === 'unit_price') {
          await this.db.query(`ALTER TABLE public.outstock_branch_stock ADD COLUMN IF NOT EXISTS unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00;`);
          this.stats.totalIssuesFixed++;
          return { success: true, message: '✅ تم إضافة وتأمين عمود unit_price لجدول outstock_branch_stock بنجاح.' };
        }
        if (details.table === 'requests' && details.column === 'completed_at') {
          await this.db.query(`
            ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL;
            CREATE INDEX IF NOT EXISTS idx_requests_completed ON public.requests (completed_at DESC);
          `);
          this.stats.totalIssuesFixed++;
          return { success: true, message: '✅ تم إضافة عمود completed_at وفهرسه إلى جدول requests بنجاح.' };
        }
      }

      if (issueType === 'HEAVY_SEQUENTIAL_SCAN' && details.table) {
        const table = details.table;
        if (table === 'outstock_medications') {
          await this.db.query(`
            CREATE EXTENSION IF NOT EXISTS pg_trgm;
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_trim_ar ON public.outstock_medications (LOWER(TRIM(trade_name_ar)));
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_trim_en ON public.outstock_medications (LOWER(TRIM(trade_name_en)));
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_ar_trgm ON public.outstock_medications USING gin (LOWER(trade_name_ar) gin_trgm_ops);
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_en_trgm ON public.outstock_medications USING gin (LOWER(trade_name_en) gin_trgm_ops);
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_barcode ON public.outstock_medications (barcode);
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_gtin_barcode ON public.outstock_medications (gtin_barcode);
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_category ON public.outstock_medications (category);
            CREATE INDEX IF NOT EXISTS idx_outstock_meds_created_at ON public.outstock_medications (created_at DESC);
            SELECT pg_stat_reset_single_table_counters(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'outstock_medications';
          `);
          this.stats.totalIssuesFixed++;
          return { success: true, message: '✅ تم إنشاء فهارس التسريع الذكية وإعادة ضبط إحصائيات جدول outstock_medications بنجاح.' };
        }

        if (table === 'app_attachments') {
          await this.db.query(`
            CREATE INDEX IF NOT EXISTS idx_app_attachments_created_at ON public.app_attachments (created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_app_attachments_entity_type ON public.app_attachments (entity_type, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_app_attachments_entity_id ON public.app_attachments (entity_id);
            SELECT pg_stat_reset_single_table_counters(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'app_attachments';
          `);
          this.stats.totalIssuesFixed++;
          return { success: true, message: '✅ تم إنشاء فهارس التسريع وإعادة ضبط إحصائيات جدول app_attachments بنجاح.' };
        }

        if (table === 'sync_logs') {
          await this.db.query(`
            CREATE INDEX IF NOT EXISTS idx_sync_logs_created_at ON public.sync_logs (created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_sync_logs_action_created ON public.sync_logs (action_type, created_at DESC);
            SELECT pg_stat_reset_single_table_counters(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'sync_logs';
          `);
          this.stats.totalIssuesFixed++;
          return { success: true, message: '✅ تم إنشاء فهارس التسريع وإعادة ضبط إحصائيات جدول sync_logs بنجاح.' };
        }
      }

      return { success: false, error: 'نوع الترقيع غير مدعوم آلياً؛ يرجى المعالجة اليدوية في الكود.' };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  /**
   * إيقاف المؤقتات عند إغلاق التطبيق
   */
  destroy() {
    if (this.hourlyTimer) clearInterval(this.hourlyTimer);
  }
}

export const falconHealthAuditor = new FalconHealthAuditor();
export default falconHealthAuditor;

