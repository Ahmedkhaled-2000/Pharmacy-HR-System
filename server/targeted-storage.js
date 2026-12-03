/**
 * targeted-storage.js
 * محرك التحديث الذري الجزئي (jsonb_set) وإسقاط المكافآت والخصومات (public.adjustment_entries)
 * وإسقاط البصمات والورديات متعدد المنشآت (public.shift_entries)
 */

import { getPayrollMonthForDateServer } from './request-attributes-core.js';

const ALLOWED_SLICE_KEY_RE = /^[a-zA-Z0-9_]+$/;

export function buildNestedJsonbSetQuery(sliceEntries = []) {
  if (!Array.isArray(sliceEntries) || sliceEntries.length === 0) {
    return { setExpr: 'value_data', params: [] };
  }
  let expr = 'COALESCE(value_data, \'{}\'::jsonb)';
  const params = [];
  sliceEntries.forEach(([key, val]) => {
    const cleanKey = String(key || '').trim();
    if (!ALLOWED_SLICE_KEY_RE.test(cleanKey)) {
      throw new Error(`Invalid JSONB slice key: ${cleanKey}`);
    }
    const serialized = JSON.stringify(val === undefined ? null : val);
    params.push(serialized);
    const paramIndex = params.length + 1; // $1 reserved for key_name (storageKey)
    expr = `jsonb_set(${expr}, '{${cleanKey}}', $${paramIndex}::jsonb, true)`;
  });
  return { setExpr: expr, params };
}

export async function initTargetedStorageSchema(db) {
  if (!db) return;
  await db.query(`
    DROP INDEX IF EXISTS public.idx_app_settings_val_gin;

    CREATE TABLE IF NOT EXISTS public.adjustment_entries (
      storage_key VARCHAR(191) NOT NULL DEFAULT 'pharmacy-tracker-data',
      id VARCHAR(120) NOT NULL,
      request_id VARCHAR(120) NULL,
      employee_id VARCHAR(100) NOT NULL DEFAULT '',
      branch_id VARCHAR(64) NULL,
      kind VARCHAR(32) NOT NULL DEFAULT 'bonus',
      unit_type VARCHAR(24) NOT NULL DEFAULT 'fixed',
      unit_value NUMERIC(12, 3) NOT NULL DEFAULT 0,
      amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      effective_date VARCHAR(20) NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'approved',
      decision_revision INTEGER NOT NULL DEFAULT 1,
      is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (storage_key, id)
    );

    CREATE INDEX IF NOT EXISTS idx_adj_entries_emp_date
      ON public.adjustment_entries (storage_key, employee_id, effective_date DESC);
    CREATE INDEX IF NOT EXISTS idx_adj_entries_req_id
      ON public.adjustment_entries (storage_key, request_id);
    CREATE INDEX IF NOT EXISTS idx_adj_entries_active_updated
      ON public.adjustment_entries (storage_key, is_deleted, updated_at DESC);

    CREATE TABLE IF NOT EXISTS public.shift_entries (
      storage_key VARCHAR(191) NOT NULL DEFAULT 'pharmacy-tracker-data',
      id VARCHAR(120) NOT NULL,
      employee_id VARCHAR(100) NOT NULL DEFAULT '',
      employee_code VARCHAR(64) NULL,
      branch_id VARCHAR(64) NULL,
      shift_date VARCHAR(20) NOT NULL DEFAULT '',
      payroll_month VARCHAR(7) NULL,
      time_in VARCHAR(20) NULL,
      time_out VARCHAR(20) NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'completed',
      overtime_status VARCHAR(24) NOT NULL DEFAULT 'none',
      is_manual BOOLEAN NOT NULL DEFAULT FALSE,
      decision_revision INTEGER NOT NULL DEFAULT 1,
      decision_updated_at TIMESTAMPTZ NULL,
      manual_approved_at TIMESTAMPTZ NULL,
      is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
      deleted_at TIMESTAMPTZ NULL,
      last_mutation_id VARCHAR(100) NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (storage_key, id)
    );

    CREATE INDEX IF NOT EXISTS idx_shift_entries_emp_date
      ON public.shift_entries (storage_key, employee_id, shift_date DESC);
    CREATE INDEX IF NOT EXISTS idx_shift_entries_emp_month
      ON public.shift_entries (storage_key, employee_id, payroll_month)
      WHERE is_deleted = FALSE;
    CREATE INDEX IF NOT EXISTS idx_shift_entries_active_updated
      ON public.shift_entries (storage_key, is_deleted, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_shift_entries_mutation_id
      ON public.shift_entries (storage_key, last_mutation_id)
      WHERE last_mutation_id IS NOT NULL;
  `);
}

function normalizeAdjustmentRowTuple(adj) {
  const id = String(adj.id || '').trim();
  const rawType = String(adj.type || '').toLowerCase();
  const kind = (rawType === 'bonus') ? 'bonus' : 'deduction';
  const unitType = String(adj.unitType || 'fixed').toLowerCase();
  const unitValue = Number(parseFloat(adj.unitValue ?? adj.daysCount ?? adj.hoursCount ?? adj.amount) || 0);
  const amount = Number(parseFloat(adj.amount) || 0);
  const effectiveDate = adj.date ? String(adj.date).slice(0, 10) : null;
  const rev = Math.max(1, parseInt(adj.decisionRevision, 10) || 1);
  return {
    id,
    request_id: adj.requestId ? String(adj.requestId) : null,
    employee_id: String(adj.employeeId || adj.employeeCode || ''),
    branch_id: adj.branchId ? String(adj.branchId) : null,
    kind,
    unit_type: unitType,
    unit_value: Math.round(unitValue * 1000) / 1000,
    amount: Math.round(amount * 100) / 100,
    effective_date: effectiveDate,
    status: String(adj.status || 'approved'),
    decision_revision: rev,
    payload: adj
  };
}

export async function upsertAdjustmentEntriesTx(dbClient, storageKey = 'pharmacy-tracker-data', { upserts = [], deleteIds = [] } = {}) {
  if (!dbClient || !storageKey) return;
  const validUpserts = (Array.isArray(upserts) ? upserts : [])
    .filter((a) => a && typeof a === 'object' && a.id)
    .map(normalizeAdjustmentRowTuple);

  if (validUpserts.length > 0) {
    await dbClient.query(
      `
      INSERT INTO public.adjustment_entries (
        storage_key, id, request_id, employee_id, branch_id, kind,
        unit_type, unit_value, amount, effective_date, status,
        decision_revision, is_deleted, payload, created_at, updated_at
      )
      SELECT
        $1::varchar,
        x.id,
        x.request_id,
        x.employee_id,
        x.branch_id,
        x.kind,
        x.unit_type,
        x.unit_value,
        x.amount,
        x.effective_date,
        x.status,
        x.decision_revision,
        FALSE,
        x.payload,
        NOW(),
        NOW()
      FROM jsonb_to_recordset($2::jsonb) AS x(
        id varchar,
        request_id varchar,
        employee_id varchar,
        branch_id varchar,
        kind varchar,
        unit_type varchar,
        unit_value numeric,
        amount numeric,
        effective_date varchar,
        status varchar,
        decision_revision integer,
        payload jsonb
      )
      ON CONFLICT (storage_key, id) DO UPDATE
      SET request_id = EXCLUDED.request_id,
          employee_id = EXCLUDED.employee_id,
          branch_id = EXCLUDED.branch_id,
          kind = EXCLUDED.kind,
          unit_type = EXCLUDED.unit_type,
          unit_value = EXCLUDED.unit_value,
          amount = EXCLUDED.amount,
          effective_date = EXCLUDED.effective_date,
          status = EXCLUDED.status,
          decision_revision = GREATEST(public.adjustment_entries.decision_revision, EXCLUDED.decision_revision),
          is_deleted = FALSE,
          payload = EXCLUDED.payload,
          updated_at = NOW();
      `,
      [storageKey, JSON.stringify(validUpserts)]
    );
  }

  const cleanDeleteIds = Array.from(new Set((Array.isArray(deleteIds) ? deleteIds : []).filter(Boolean).map(String)));
  if (cleanDeleteIds.length > 0) {
    await dbClient.query(
      `
      UPDATE public.adjustment_entries
      SET is_deleted = TRUE, updated_at = NOW()
      WHERE storage_key = $1 AND id = ANY($2::text[]) AND is_deleted = FALSE;
      `,
      [storageKey, cleanDeleteIds]
    );
  }
}

export async function backfillAdjustmentEntriesAllTenants(db) {
  if (!db) return { tenantsProcessed: 0, entriesUpserted: 0 };

  const rowsRes = await db.query(
    `SELECT a.key_name, a.value_data->'adjustments' AS adjustments, a.value_data->'_deletedIds' AS deleted_ids
     FROM public.app_settings a
     WHERE a.value_data ? 'adjustments'
       AND NOT EXISTS (
         SELECT 1 FROM public.adjustment_entries ae WHERE ae.storage_key = a.key_name
       )`
  );

  let tenantsProcessed = 0;
  let entriesUpserted = 0;
  for (const row of rowsRes.rows) {
    const keyName = String(row.key_name || '').trim();
    const adjs = Array.isArray(row.adjustments) ? row.adjustments : [];
    const deletedSet = new Set(Array.isArray(row.deleted_ids) ? row.deleted_ids.map(String) : []);
    const activeAdjs = adjs.filter((a) => a && a.id && !deletedSet.has(String(a.id)));
    if (keyName && (activeAdjs.length > 0 || deletedSet.size > 0)) {
      await upsertAdjustmentEntriesTx(db, keyName, { upserts: activeAdjs, deleteIds: [] });
      tenantsProcessed++;
      entriesUpserted += activeAdjs.length;
    }
  }
  return { tenantsProcessed, entriesUpserted };
}

export async function reconcileAdjustmentEntriesOnLoad(db, storageKey, stateObj) {
  if (!db || !storageKey || !stateObj || typeof stateObj !== 'object') return stateObj;
  try {
    const res = await db.query(
      `SELECT id, decision_revision, is_deleted, updated_at, payload
       FROM public.adjustment_entries
       WHERE storage_key = $1`,
      [storageKey]
    );
    if (!res.rows || res.rows.length === 0) return stateObj;

    const existingAdjs = Array.isArray(stateObj.adjustments) ? [...stateObj.adjustments] : [];
    const deletedSet = new Set(Array.isArray(stateObj._deletedIds) ? stateObj._deletedIds.map(String) : []);
    const adjMap = new Map(existingAdjs.filter((a) => a && a.id).map((a) => [String(a.id), a]));

    for (const row of res.rows) {
      const rowId = String(row.id || '');
      if (!rowId) continue;
      if (row.is_deleted) {
        adjMap.delete(rowId);
        deletedSet.add(rowId);
        continue;
      }
      if (deletedSet.has(rowId)) continue;
      const curAdj = adjMap.get(rowId);
      const dbRev = Number(row.decision_revision || 0);
      const curRev = Number(curAdj?.decisionRevision || 0);
      const dbMs = row.updated_at ? (new Date(row.updated_at).getTime() || 0) : 0;
      const curMs = curAdj ? (new Date(curAdj.decisionUpdatedAt || curAdj.updatedAt || 0).getTime() || 0) : 0;
      if (!curAdj || dbRev > curRev || (dbRev === curRev && dbMs > curMs)) {
        const mergedPayload = (row.payload && typeof row.payload === 'object') ? { ...row.payload, decisionRevision: Math.max(dbRev, curRev) } : curAdj;
        if (mergedPayload) adjMap.set(rowId, mergedPayload);
      }
    }

    return {
      ...stateObj,
      adjustments: Array.from(adjMap.values()),
      _deletedIds: Array.from(deletedSet).slice(-25000)
    };
  } catch (err) {
    console.warn('[reconcileAdjustmentEntriesOnLoad Warn]:', err.message);
    return stateObj;
  }
}

function normalizeShiftRowTuple(shift, orgSettings = {}, mutationId = null) {
  const id = String(shift.id || '').trim();
  const shiftDate = String(shift.date || shift.punch_date || shift.attendance_date || '').slice(0, 10);
  const payrollMonth = shift.payrollMonth || (shiftDate ? getPayrollMonthForDateServer(shiftDate, orgSettings) : null);
  const rev = Math.max(1, parseInt(shift.decisionRevision, 10) || 1);
  const parseIsoOrNull = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };
  return {
    id,
    employee_id: String(shift.employeeId || shift.employeeCode || ''),
    employee_code: shift.employeeCode ? String(shift.employeeCode) : null,
    branch_id: shift.branchId ? String(shift.branchId) : null,
    shift_date: shiftDate,
    payroll_month: payrollMonth || null,
    time_in: shift.timeIn ? String(shift.timeIn).slice(0, 20) : null,
    time_out: shift.timeOut ? String(shift.timeOut).slice(0, 20) : null,
    status: String(shift.status || 'completed').slice(0, 32),
    overtime_status: String(shift.overtimeStatus || 'none').slice(0, 24),
    is_manual: Boolean(shift.isManual || shift.manualPunch || shift.source === 'manual_admin' || shift.editedByAdmin),
    decision_revision: rev,
    decision_updated_at: parseIsoOrNull(shift.decisionUpdatedAt || shift.updatedAt),
    manual_approved_at: parseIsoOrNull(shift.manualApprovedAt),
    last_mutation_id: mutationId ? String(mutationId).slice(0, 100) : (shift.lastMutationId ? String(shift.lastMutationId).slice(0, 100) : null),
    payload: shift
  };
}

export async function upsertShiftEntriesTx(dbClient, storageKey = 'pharmacy-tracker-data', { upserts = [], deleteIds = [], orgSettings = {}, mutationId = null } = {}) {
  if (!dbClient || !storageKey) return;
  const seenIds = new Set();
  const validUpserts = [];
  for (const s of (Array.isArray(upserts) ? upserts : [])) {
    if (!s || typeof s !== 'object' || !s.id) continue;
    const idStr = String(s.id).trim();
    if (!idStr || seenIds.has(idStr)) continue;
    seenIds.add(idStr);
    validUpserts.push(normalizeShiftRowTuple(s, orgSettings, mutationId));
  }

  if (validUpserts.length > 0) {
    await dbClient.query(
      `
      INSERT INTO public.shift_entries (
        storage_key, id, employee_id, employee_code, branch_id,
        shift_date, payroll_month, time_in, time_out, status,
        overtime_status, is_manual, decision_revision, decision_updated_at,
        manual_approved_at, is_deleted, deleted_at, last_mutation_id,
        payload, created_at, updated_at
      )
      SELECT
        $1::varchar,
        x.id,
        x.employee_id,
        x.employee_code,
        x.branch_id,
        x.shift_date,
        x.payroll_month,
        x.time_in,
        x.time_out,
        x.status,
        x.overtime_status,
        x.is_manual,
        x.decision_revision,
        x.decision_updated_at,
        x.manual_approved_at,
        FALSE,
        NULL,
        x.last_mutation_id,
        x.payload,
        NOW(),
        NOW()
      FROM jsonb_to_recordset($2::jsonb) AS x(
        id varchar,
        employee_id varchar,
        employee_code varchar,
        branch_id varchar,
        shift_date varchar,
        payroll_month varchar,
        time_in varchar,
        time_out varchar,
        status varchar,
        overtime_status varchar,
        is_manual boolean,
        decision_revision integer,
        decision_updated_at timestamptz,
        manual_approved_at timestamptz,
        last_mutation_id varchar,
        payload jsonb
      )
      ON CONFLICT (storage_key, id) DO UPDATE
      SET employee_id = EXCLUDED.employee_id,
          employee_code = EXCLUDED.employee_code,
          branch_id = EXCLUDED.branch_id,
          shift_date = EXCLUDED.shift_date,
          payroll_month = EXCLUDED.payroll_month,
          time_in = EXCLUDED.time_in,
          time_out = EXCLUDED.time_out,
          status = EXCLUDED.status,
          overtime_status = EXCLUDED.overtime_status,
          is_manual = EXCLUDED.is_manual,
          decision_revision = GREATEST(public.shift_entries.decision_revision, EXCLUDED.decision_revision),
          decision_updated_at = COALESCE(EXCLUDED.decision_updated_at, public.shift_entries.decision_updated_at),
          manual_approved_at = COALESCE(EXCLUDED.manual_approved_at, public.shift_entries.manual_approved_at),
          is_deleted = FALSE,
          deleted_at = NULL,
          last_mutation_id = COALESCE(EXCLUDED.last_mutation_id, public.shift_entries.last_mutation_id),
          payload = EXCLUDED.payload,
          updated_at = NOW()
      WHERE public.shift_entries.decision_revision <= EXCLUDED.decision_revision
         OR public.shift_entries.decision_revision IS NULL;
      `,
      [storageKey, JSON.stringify(validUpserts)]
    );
  }

  const cleanDeleteIds = Array.from(new Set((Array.isArray(deleteIds) ? deleteIds : []).filter(Boolean).map(String)));
  if (cleanDeleteIds.length > 0) {
    await dbClient.query(
      `
      UPDATE public.shift_entries
      SET is_deleted = TRUE,
          deleted_at = NOW(),
          decision_revision = COALESCE(decision_revision, 0) + 1,
          last_mutation_id = COALESCE($3::varchar, last_mutation_id),
          updated_at = NOW()
      WHERE storage_key = $1 AND id = ANY($2::text[]) AND is_deleted = FALSE;
      `,
      [storageKey, cleanDeleteIds, mutationId ? String(mutationId).slice(0, 100) : null]
    );
  }
}

export async function backfillShiftEntriesAllTenants(db) {
  if (!db) return { tenantsProcessed: 0, entriesUpserted: 0 };

  const rowsRes = await db.query(
    `SELECT a.key_name,
            a.value_data->'shifts' AS shifts,
            a.value_data->'_deletedIds' AS deleted_ids,
            a.value_data->'orgSettings' AS org_settings
     FROM public.app_settings a
     WHERE a.value_data ? 'shifts'
       AND NOT EXISTS (
         SELECT 1 FROM public.shift_entries se WHERE se.storage_key = a.key_name
       )`
  );

  let tenantsProcessed = 0;
  let entriesUpserted = 0;
  for (const row of rowsRes.rows) {
    const keyName = String(row.key_name || '').trim();
    const shifts = Array.isArray(row.shifts) ? row.shifts : [];
    const deletedSet = new Set(Array.isArray(row.deleted_ids) ? row.deleted_ids.map(String) : []);
    const orgSettings = (row.org_settings && typeof row.org_settings === 'object') ? row.org_settings : {};
    const activeShifts = shifts.filter((s) => s && s.id && !deletedSet.has(String(s.id)));
    if (keyName && activeShifts.length > 0) {
      await upsertShiftEntriesTx(db, keyName, { upserts: activeShifts, deleteIds: [], orgSettings });
      tenantsProcessed++;
      entriesUpserted += activeShifts.length;
    }
  }
  return { tenantsProcessed, entriesUpserted };
}

export async function reconcileShiftEntriesOnLoad(db, storageKey, stateObj) {
  if (!db || !storageKey || !stateObj || typeof stateObj !== 'object') return stateObj;
  try {
    const res = await db.query(
      `SELECT id, decision_revision, is_deleted, updated_at, payload
       FROM public.shift_entries
       WHERE storage_key = $1`,
      [storageKey]
    );
    if (!res.rows || res.rows.length === 0) return stateObj;

    const existingShifts = Array.isArray(stateObj.shifts) ? [...stateObj.shifts] : [];
    const deletedSet = new Set(Array.isArray(stateObj._deletedIds) ? stateObj._deletedIds.map(String) : []);
    const shiftMap = new Map(existingShifts.filter((s) => s && s.id).map((s) => [String(s.id), s]));

    for (const row of res.rows) {
      const rowId = String(row.id || '');
      if (!rowId) continue;
      if (row.is_deleted) {
        shiftMap.delete(rowId);
        deletedSet.add(rowId);
        continue;
      }
      if (deletedSet.has(rowId)) continue;
      const curShift = shiftMap.get(rowId);
      const dbRev = Number(row.decision_revision || 0);
      const curRev = Number(curShift?.decisionRevision || 0);
      const dbMs = row.updated_at ? (new Date(row.updated_at).getTime() || 0) : 0;
      const curMs = curShift ? (new Date(curShift.decisionUpdatedAt || curShift.updatedAt || 0).getTime() || 0) : 0;
      if (!curShift || dbRev > curRev || (dbRev === curRev && dbMs > curMs)) {
        const mergedPayload = (row.payload && typeof row.payload === 'object')
          ? { ...row.payload, decisionRevision: Math.max(dbRev, curRev) }
          : curShift;
        if (mergedPayload) shiftMap.set(rowId, mergedPayload);
      }
    }

    return {
      ...stateObj,
      shifts: Array.from(shiftMap.values()),
      _deletedIds: Array.from(deletedSet).slice(-25000)
    };
  } catch (err) {
    console.warn('[reconcileShiftEntriesOnLoad Warn]:', err.message);
    return stateObj;
  }
}

export async function queryEmployeeShiftsFromProjection(db, storageKey, {
  employeeId = '',
  employeeCode = '',
  month = '',
  fromDate = '',
  toDate = '',
  limit = 500
} = {}) {
  if (!db || !storageKey) return [];
  const clauses = ['storage_key = $1', 'is_deleted = FALSE'];
  const params = [storageKey];

  const empFilters = [];
  if (employeeId) {
    params.push(String(employeeId));
    empFilters.push(`employee_id = $${params.length}`);
    empFilters.push(`employee_code = $${params.length}`);
  }
  if (employeeCode && String(employeeCode) !== String(employeeId)) {
    params.push(String(employeeCode));
    empFilters.push(`employee_code = $${params.length}`);
    empFilters.push(`employee_id = $${params.length}`);
  }
  if (empFilters.length > 0) {
    clauses.push(`(${empFilters.join(' OR ')})`);
  }

  if (month && /^\d{4}-\d{2}$/.test(String(month))) {
    params.push(String(month));
    clauses.push(`payroll_month = $${params.length}`);
  }
  if (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(String(fromDate))) {
    params.push(String(fromDate));
    clauses.push(`shift_date >= $${params.length}`);
  }
  if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(String(toDate))) {
    params.push(String(toDate));
    clauses.push(`shift_date <= $${params.length}`);
  }

  const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 500), 2000);
  params.push(safeLimit);

  const sql = `
    SELECT id, decision_revision, payload
    FROM public.shift_entries
    WHERE ${clauses.join(' AND ')}
    ORDER BY shift_date DESC, updated_at DESC
    LIMIT $${params.length};
  `;
  const res = await db.query(sql, params);
  return (res.rows || [])
    .map((r) => (r.payload && typeof r.payload === 'object' ? { ...r.payload, decisionRevision: Math.max(Number(r.decision_revision || 0), Number(r.payload.decisionRevision || 0)) } : null))
    .filter(Boolean);
}

export async function saveTargetedSlicesToStorage({
  db,
  redis = null,
  storageKey = 'pharmacy-tracker-data',
  existingState = {},
  touchedSlicesMap = {},
  adjustmentSyncDelta = null,
  shiftSyncDelta = null,
  clientIp = '127.0.0.1',
  syncLogAction = 'TARGETED_SLICE',
  invalidatePayrollCache = null
} = {}) {
  const now = new Date().toISOString();
  const nextState = { ...existingState };
  const entries = [];
  for (const [k, v] of Object.entries(touchedSlicesMap || {})) {
    if (!ALLOWED_SLICE_KEY_RE.test(String(k || ''))) continue;
    nextState[k] = v;
    entries.push([k, v]);
  }
  if (!touchedSlicesMap.updatedAt) {
    nextState.updatedAt = now;
    entries.push(['updatedAt', now]);
  }

  let currentVersion = 1;
  if (redis) {
    try {
      const vStr = await redis.get(`hr:version:${storageKey}`);
      if (vStr) {
        const parsedV = JSON.parse(vStr);
        currentVersion = parseInt(parsedV.version, 10) || 1;
      }
    } catch { }
  }
  const newVersion = currentVersion + 1;

  let finalVersion = newVersion;
  let finalUpdatedAt = now;
  if (db && entries.length > 0) {
    const { setExpr, params } = buildNestedJsonbSetQuery(entries);
    const updateSql = `
      UPDATE public.app_settings
      SET value_data = ${setExpr},
          version = public.app_settings.version + 1,
          updated_at = $${params.length + 2}
      WHERE key_name = $1
      RETURNING version, updated_at;
    `;

    const runWrites = async (executor) => {
      const updRes = await executor.query(updateSql, [storageKey, ...params, now]);
      if (updRes.rows && updRes.rows.length > 0) {
        finalVersion = updRes.rows[0].version || newVersion;
        finalUpdatedAt = updRes.rows[0].updated_at || now;
      } else {
        const insRes = await executor.query(
          `INSERT INTO public.app_settings (key_name, value_data, version, updated_at)
           VALUES ($1, $2::jsonb, $3, $4)
           ON CONFLICT (key_name) DO UPDATE
           SET value_data = EXCLUDED.value_data, version = public.app_settings.version + 1, updated_at = EXCLUDED.updated_at
           RETURNING version, updated_at;`,
          [storageKey, JSON.stringify(nextState), newVersion, now]
        );
        if (insRes.rows && insRes.rows.length > 0) {
          finalVersion = insRes.rows[0].version || newVersion;
          finalUpdatedAt = insRes.rows[0].updated_at || now;
        }
      }

      if (adjustmentSyncDelta && ((adjustmentSyncDelta.upserts?.length > 0) || (adjustmentSyncDelta.deleteIds?.length > 0))) {
        await upsertAdjustmentEntriesTx(executor, storageKey, adjustmentSyncDelta);
      }
      if (shiftSyncDelta && ((shiftSyncDelta.upserts?.length > 0) || (shiftSyncDelta.deleteIds?.length > 0))) {
        await upsertShiftEntriesTx(executor, storageKey, {
          ...shiftSyncDelta,
          orgSettings: nextState.orgSettings || existingState.orgSettings || {}
        });
      }
    };

    if (typeof db.connect === 'function') {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await runWrites(client);
        await client.query('COMMIT');
      } catch (pgErr) {
        try { await client.query('ROLLBACK'); } catch { }
        throw pgErr;
      } finally {
        if (typeof client.release === 'function') client.release();
      }
    } else {
      await runWrites(db);
    }

    db.query(
      'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, $5)',
      [syncLogAction, storageKey, finalVersion, clientIp, now]
    ).catch(() => { });
  }

  if (redis) {
    try {
      await redis.set(`hr:settings:${storageKey}`, JSON.stringify(nextState), 'EX', 86400 * 7);
      await redis.set(`hr:version:${storageKey}`, JSON.stringify({ version: finalVersion, updated_at: finalUpdatedAt }));
    } catch (e) {
      console.warn('[TargetedStorage Redis Warn]:', e.message);
    }
  }

  if (typeof invalidatePayrollCache === 'function') {
    invalidatePayrollCache(db, redis, storageKey).catch(() => { });
  }

  return {
    success: true,
    version: finalVersion,
    updated_at: finalUpdatedAt,
    value: nextState
  };
}
