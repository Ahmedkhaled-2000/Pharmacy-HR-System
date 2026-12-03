/**
 * server/payroll-snapshots.js
 * ══════════════════════════════════════════════════════════════════════════════
 * طبقة الإسقاط المادي للرواتب في PostgreSQL و Redis (Payroll Materialized Snapshots)
 * - جدول إضافي متوافق تماماً مع بنية النظام: public.payroll_cycle_snapshots
 * - تخزين سريع عبر Redis L1 (hr:payroll:<tenant>:<month>:<branch>)
 * - حماية تامة للدورات المغلقة والمجمدة (is_frozen = TRUE) بحيث تفتح في < 15ms
 *   بدون أي إعادة حساب على الواجهة أو الخادم.
 * ══════════════════════════════════════════════════════════════════════════════
 */

function resolveTenantKey(req, fallbackKey) {
  return String(
    req.headers['x-tenant-key'] ||
    req.query?.key ||
    req.body?.key ||
    fallbackKey ||
    'pharmacy-tracker-data'
  ).trim();
}

export async function ensurePayrollSnapshotsSchema(db) {
  if (!db) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.payroll_cycle_snapshots (
        tenant_key     TEXT NOT NULL,
        cycle_month    VARCHAR(7) NOT NULL,
        branch_scope   TEXT NOT NULL DEFAULT 'all',
        state_version  BIGINT NOT NULL DEFAULT 0,
        is_frozen      BOOLEAN NOT NULL DEFAULT FALSE,
        emp_count      INTEGER NOT NULL DEFAULT 0,
        payload_jsonb  JSONB NOT NULL,
        computed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_key, cycle_month, branch_scope)
      );
      CREATE INDEX IF NOT EXISTS idx_payroll_snapshots_frozen
        ON public.payroll_cycle_snapshots (tenant_key, cycle_month)
        WHERE is_frozen = TRUE;
    `);
  } catch (err) {
    console.warn('[PayrollSnapshots Schema Warn]:', err.message);
  }
}

/**
 * إلغاء صلاحية اللقطات النشطة غير المجمدة فقط عند تغير بيانات النظام
 * الدورات المجمدة (is_frozen = TRUE) لا تُمس أبداً لحماية السجل المالي المعتمد.
 */
export async function invalidatePayrollSnapshotCache(db, redis, tenantKey) {
  if (!tenantKey) return;
  try {
    if (redis) {
      const pattern = `hr:payroll:${tenantKey}:*`;
      const keys = await redis.keys(pattern).catch(() => []);
      if (Array.isArray(keys) && keys.length > 0) {
        // Delete only non-frozen cache entries (frozen entries carry :frozen marker or checked cleanly)
        for (const k of keys) {
          if (!String(k).endsWith(':frozen')) {
            await redis.del(k).catch(() => {});
          }
        }
      }
    }
    if (db) {
      await db.query(
        'DELETE FROM public.payroll_cycle_snapshots WHERE tenant_key = $1 AND is_frozen = FALSE',
        [tenantKey]
      ).catch(() => {});
    }
  } catch { }
}

export function registerPayrollRoutes(app, db, redis, STORAGE_KEY, verifyClientRequest) {
  if (!app || !db) return;

  // GET /api/payroll/summary?month=YYYY-MM&branchId=all
  app.get(['/api/payroll/summary', '/payroll/summary'], async (req, res) => {
    try {
      const tenantKey = resolveTenantKey(req, STORAGE_KEY);
      const month = String(req.query.month || '').slice(0, 7);
      const branchScope = String(req.query.branchId || 'all').trim() || 'all';
      const frozenOnly = req.query.frozenOnly === '1' || req.query.frozenOnly === 'true';

      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ success: false, error: 'Invalid month parameter' });
      }

      const frozenRedisKey = `hr:payroll:${tenantKey}:${month}:${branchScope}:frozen`;
      const activeRedisKey = `hr:payroll:${tenantKey}:${month}:${branchScope}`;

      // 1. Redis L1 Check (Frozen first, then active if not frozenOnly)
      if (redis) {
        try {
          const cachedFrozen = await redis.get(frozenRedisKey);
          if (cachedFrozen) {
            return res.json(JSON.parse(cachedFrozen));
          }
          if (!frozenOnly) {
            const cachedActive = await redis.get(activeRedisKey);
            if (cachedActive) {
              return res.json(JSON.parse(cachedActive));
            }
          }
        } catch { }
      }

      // 2. PostgreSQL Lookup
      const qRes = await db.query(
        `SELECT state_version, is_frozen, emp_count, payload_jsonb, computed_at
         FROM public.payroll_cycle_snapshots
         WHERE tenant_key = $1 AND cycle_month = $2 AND branch_scope = $3
         LIMIT 1`,
        [tenantKey, month, branchScope]
      );

      if (qRes.rows.length === 0) {
        return res.json({ success: true, cached: false, isFrozen: false });
      }

      const row = qRes.rows[0];
      if (frozenOnly && !row.is_frozen) {
        return res.json({ success: true, cached: false, isFrozen: false });
      }

      const responseObj = {
        success: true,
        cached: true,
        month,
        branchScope,
        stateVersion: Number(row.state_version) || 0,
        isFrozen: Boolean(row.is_frozen),
        empCount: Number(row.emp_count) || 0,
        computedAt: row.computed_at,
        ...(row.payload_jsonb || {})
      };

      if (redis) {
        const targetKey = row.is_frozen ? frozenRedisKey : activeRedisKey;
        const ttl = row.is_frozen ? 86400 * 30 : 3600;
        redis.set(targetKey, JSON.stringify(responseObj), 'EX', ttl).catch(() => {});
      }

      return res.json(responseObj);
    } catch (err) {
      console.warn('[API GET /payroll/summary Warn]:', err.message);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/payroll/snapshots — save/freeze computed cycle projection
  app.post(['/api/payroll/snapshots', '/payroll/snapshots'], async (req, res) => {
    try {
      if (verifyClientRequest) {
        const auth = verifyClientRequest(req);
        if (auth && auth.allowed === false) {
          return res.status(403).json({ success: false, error: auth.reason || 'Forbidden' });
        }
      }

      const tenantKey = resolveTenantKey(req, STORAGE_KEY);
      const body = req.body || {};
      const month = String(body.month || '').slice(0, 7);
      const branchScope = String(body.branchId || body.branchScope || 'all').trim() || 'all';
      const isFrozen = Boolean(body.isFrozen);
      const summaries = body.summaries || {};
      const empHashes = body.empHashes || {};
      const fingerprint = String(body.fingerprint || '');
      const empCount = Object.keys(summaries).length;

      if (!/^\d{4}-\d{2}$/.test(month) || empCount === 0) {
        return res.status(400).json({ success: false, error: 'Missing valid month or summaries' });
      }

      let stateVersion = 0;
      try {
        const verRes = await db.query(
          'SELECT version FROM public.app_settings WHERE key_name = $1 LIMIT 1',
          [tenantKey]
        );
        stateVersion = verRes.rows[0]?.version ? Number(verRes.rows[0].version) : 0;
      } catch { }

      const payloadJson = {
        fingerprint,
        summaries,
        empHashes
      };

      await db.query(
        `INSERT INTO public.payroll_cycle_snapshots
          (tenant_key, cycle_month, branch_scope, state_version, is_frozen, emp_count, payload_jsonb, computed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
         ON CONFLICT (tenant_key, cycle_month, branch_scope) DO UPDATE SET
           state_version = EXCLUDED.state_version,
           is_frozen = CASE
             WHEN public.payroll_cycle_snapshots.is_frozen = TRUE AND EXCLUDED.is_frozen = FALSE THEN TRUE
             ELSE EXCLUDED.is_frozen
           END,
           emp_count = EXCLUDED.emp_count,
           payload_jsonb = CASE
             WHEN public.payroll_cycle_snapshots.is_frozen = TRUE AND EXCLUDED.is_frozen = FALSE THEN public.payroll_cycle_snapshots.payload_jsonb
             ELSE EXCLUDED.payload_jsonb
           END,
           computed_at = NOW()`,
        [tenantKey, month, branchScope, stateVersion, isFrozen, empCount, JSON.stringify(payloadJson)]
      );

      const responseObj = {
        success: true,
        cached: true,
        month,
        branchScope,
        stateVersion,
        isFrozen,
        empCount,
        computedAt: new Date().toISOString(),
        ...payloadJson
      };

      if (redis) {
        const frozenRedisKey = `hr:payroll:${tenantKey}:${month}:${branchScope}:frozen`;
        const activeRedisKey = `hr:payroll:${tenantKey}:${month}:${branchScope}`;
        if (isFrozen) {
          redis.set(frozenRedisKey, JSON.stringify(responseObj), 'EX', 86400 * 30).catch(() => {});
          redis.del(activeRedisKey).catch(() => {});
        } else {
          redis.set(activeRedisKey, JSON.stringify(responseObj), 'EX', 3600).catch(() => {});
        }
      }

      return res.json({ success: true, isFrozen, empCount, stateVersion });
    } catch (err) {
      console.warn('[API POST /payroll/snapshots Warn]:', err.message);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // POST /api/payroll/unfreeze — clear frozen snapshot state when management unfreezes cycle
  app.post(['/api/payroll/unfreeze', '/payroll/unfreeze'], async (req, res) => {
    try {
      if (verifyClientRequest) {
        const auth = verifyClientRequest(req);
        if (auth && auth.allowed === false) {
          return res.status(403).json({ success: false, error: auth.reason || 'Forbidden' });
        }
      }

      const tenantKey = resolveTenantKey(req, STORAGE_KEY);
      const month = String(req.body?.month || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ success: false, error: 'Invalid month' });
      }

      await db.query(
        'UPDATE public.payroll_cycle_snapshots SET is_frozen = FALSE WHERE tenant_key = $1 AND cycle_month = $2',
        [tenantKey, month]
      ).catch(() => {});

      if (redis) {
        const keys = await redis.keys(`hr:payroll:${tenantKey}:${month}:*`).catch(() => []);
        for (const k of keys) {
          await redis.del(k).catch(() => {});
        }
      }

      return res.json({ success: true, month, unfrozen: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });
}
