/**
 * server/performance-profiler.js
 * ══════════════════════════════════════════════════════════════════════════════
 * ⏱️ [Enterprise Addition 4] محرك الأداء والاستجابة والتشخيص الذاتي (Performance Profiler)
 * يقيس أزمنة استجابة الـ API واستعلامات قاعدة البيانات، يرصد الاختناقات آلياً،
 * ويوفر استعلامات دفعية مجمعة (Batch Operations) للقضاء على اختناقات N+1.
 * ══════════════════════════════════════════════════════════════════════════════
 */

export class PerformanceProfiler {
  constructor({ db } = {}) {
    this.db = db;
    this.routeMetrics = new Map(); // route -> [latencies]
    this.slowQueriesLog = [];
    this.MAX_SAMPLES = 500;
    this.SLOW_QUERY_THRESHOLD_MS = 500;
  }

  /**
   * تهيئة جدول الاستعلامات البطيئة
   */
  async initDatabase() {
    if (!this.db) return;
    try {
      const sql = `
        CREATE TABLE IF NOT EXISTS public.system_slow_queries (
            id BIGSERIAL PRIMARY KEY,
            query_sql TEXT NOT NULL,
            execution_time_ms NUMERIC(10, 2) NOT NULL,
            caller_module VARCHAR(100) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_slow_queries_created ON public.system_slow_queries (created_at DESC);
      `;
      await this.db.query(sql);
      console.log('⏱️ [Performance Profiler] جدول الاستعلامات البطيئة مفهرس وجاهز.');
    } catch (e) {
      console.warn('⚠️ [Performance Profiler Init Warn]:', e.message);
    }
  }

  /**
   * ميدلوير Express لقياس زمن استجابة كل مسار وتجميع P50, P95, P99
   */
  middleware() {
    return (req, res, next) => {
      const start = process.hrtime();
      const path = req.path;

      // اعتراض كتابة الترويسات لوضع زمن الاستجابة قبل إرسالها للعميل
      const originalWriteHead = res.writeHead;
      res.writeHead = function (...args) {
        const diff = process.hrtime(start);
        const durationMs = (diff[0] * 1e3 + diff[1] * 1e-6);
        if (!res.headersSent) {
          try {
            res.setHeader('X-Response-Time', `${durationMs.toFixed(2)}ms`);
          } catch (_) { }
        }
        return originalWriteHead.apply(this, args);
      };

      res.on('finish', () => {
        const diff = process.hrtime(start);
        const durationMs = (diff[0] * 1e3 + diff[1] * 1e-6);

        // تسجيل القياس بأمان في الذاكرة
        let samples = this.routeMetrics.get(path);
        if (!samples) {
          samples = [];
          this.routeMetrics.set(path, samples);
        }
        samples.push(durationMs);
        if (samples.length > this.MAX_SAMPLES) {
          samples.shift();
        }
      });

      next();
    };
  }

  /**
   * تسجيل عينة زمنية لمسار معين
   */
  recordLatency(durationMs, path = '/api/requests/decide') {
    let samples = this.routeMetrics.get(path);
    if (!samples) {
      samples = [];
      this.routeMetrics.set(path, samples);
    }
    samples.push(durationMs);
    if (samples.length > this.MAX_SAMPLES) {
      samples.shift();
    }
  }

  /**
   * تسجيل استعلام بطيء
   */
  async recordSlowQuery(sql, durationMs, callerModule = 'database') {
    if (durationMs < this.SLOW_QUERY_THRESHOLD_MS) return;

    const entry = {
      sql: String(sql).substring(0, 500),
      durationMs: parseFloat(durationMs.toFixed(2)),
      callerModule,
      timestamp: new Date().toISOString()
    };

    this.slowQueriesLog.unshift(entry);
    if (this.slowQueriesLog.length > 50) this.slowQueriesLog.pop();

    if (this.db) {
      this.db.query(
        'INSERT INTO public.system_slow_queries (query_sql, execution_time_ms, caller_module) VALUES ($1, $2, $3)',
        [entry.sql, entry.durationMs, callerModule]
      ).catch(() => { });
    }
  }

  /**
   * استخراج إحصائيات الأداء المجمعة P50, P95, P99
   */
  getMetricsSummary() {
    const summary = {};
    for (const [path, latencies] of this.routeMetrics.entries()) {
      if (!latencies || latencies.length === 0) continue;
      const sorted = [...latencies].sort((a, b) => a - b);
      const count = sorted.length;
      const p50 = sorted[Math.floor(count * 0.50)] || 0;
      const p95 = sorted[Math.floor(count * 0.95)] || 0;
      const p99 = sorted[Math.floor(count * 0.99)] || 0;
      const avg = sorted.reduce((sum, v) => sum + v, 0) / count;

      summary[path] = {
        requestsCount: count,
        avgMs: parseFloat(avg.toFixed(2)),
        p50Ms: parseFloat(p50.toFixed(2)),
        p95Ms: parseFloat(p95.toFixed(2)),
        p99Ms: parseFloat(p99.toFixed(2))
      };
    }
    return {
      routes: summary,
      slowQueries: this.slowQueriesLog.slice(0, 10),
      timestamp: new Date().toISOString()
    };
  }

  /**
   * إحصائيات عامة مجمعة لصفحة المطور
   */
  getStats() {
    let allLatencies = [];
    for (const latencies of this.routeMetrics.values()) {
      allLatencies.push(...latencies);
    }
    allLatencies.sort((a, b) => a - b);
    const count = allLatencies.length;
    if (count === 0) {
      return { total_requests: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0, slow_queries_count: this.slowQueriesLog.length };
    }
    return {
      total_requests: count,
      p50_ms: parseFloat((allLatencies[Math.floor(count * 0.50)] || 0).toFixed(2)),
      p95_ms: parseFloat((allLatencies[Math.floor(count * 0.95)] || 0).toFixed(2)),
      p99_ms: parseFloat((allLatencies[Math.floor(count * 0.99)] || 0).toFixed(2)),
      slow_queries_count: this.slowQueriesLog.length
    };
  }

  /**
   * جلب أحدث الاستعلامات البطيئة
   */
  async getSlowQueries(db = this.db, limit = 20) {
    if (db) {
      try {
        const res = await db.query(
          'SELECT query_sql AS query_text, execution_time_ms AS duration_ms, caller_module AS caller_route, created_at FROM public.system_slow_queries ORDER BY created_at DESC LIMIT $1',
          [limit]
        );
        if (res.rows && res.rows.length > 0) return res.rows;
      } catch (e) {
        // Fallback to in-memory log
      }
    }
    return this.slowQueriesLog.slice(0, limit).map(sq => ({
      query_text: sq.sql,
      duration_ms: sq.durationMs,
      caller_route: sq.callerModule,
      created_at: sq.timestamp
    }));
  }

  /**
   * ⚡ استعلام دفعي مجمع لحفظ الفروع دفعة واحدة (Batch Upsert)
   * يقضي على حلقة N+1 المتكررة في syncBranchesToOutstock
   */
  static async batchUpsertBranches(db, branches) {
    if (!Array.isArray(branches) || branches.length === 0 || !db) return;

    const validBranches = branches.filter(b => b && b.id && b.name);
    if (validBranches.length === 0) return;

    const values = [];
    const params = [];
    let paramIdx = 1;

    for (const b of validBranches) {
      const bPhone = b.phone || (Array.isArray(b.phones) && b.phones[0]?.number) || null;
      let bWhatsapp = b.whatsappPhone || b.whatsapp_phone || null;
      if (!bWhatsapp && Array.isArray(b.phones)) {
        const foundWa = b.phones.find(p => p.type === 'whatsapp' || (p.number && p.number.replace(/\D/g, '').startsWith('01') && p.number.replace(/\D/g, '').length === 11));
        if (foundWa) bWhatsapp = foundWa.number;
      }
      if (!bWhatsapp && bPhone && String(bPhone).replace(/\D/g, '').startsWith('01') && String(bPhone).replace(/\D/g, '').length === 11) {
        bWhatsapp = bPhone;
      }
      const bCode = b.branchCode || b.code || b.id;

      values.push(`($${paramIdx}, $${paramIdx + 1}, $${paramIdx + 2}, $${paramIdx + 3}, $${paramIdx + 4}, $${paramIdx + 5}, true, CURRENT_TIMESTAMP)`);
      params.push(String(b.id), String(b.name), bCode, bPhone, bWhatsapp, b.address || null);
      paramIdx += 6;
    }

    const batchSql = `
      INSERT INTO public.outstock_branches (id, name, code, phone, whatsapp_phone, address, is_active, updated_at)
      VALUES ${values.join(', ')}
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        code = EXCLUDED.code,
        phone = COALESCE(NULLIF(public.outstock_branches.phone, ''), EXCLUDED.phone),
        whatsapp_phone = COALESCE(NULLIF(public.outstock_branches.whatsapp_phone, ''), EXCLUDED.whatsapp_phone),
        address = COALESCE(NULLIF(public.outstock_branches.address, ''), EXCLUDED.address),
        updated_at = CURRENT_TIMESTAMP;
    `;

    try {
      await db.query(batchSql, params);
    } catch (err) {
      console.warn('[Batch Upsert Branches Warn]:', err.message);
    }
  }
}
