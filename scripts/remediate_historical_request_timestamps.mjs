/**
 * Safe Historical Request Timestamps Audit & Remediation Script
 * - Inspects `public.app_settings` (main + tenant keys), `public.requests`, `public.request_status_history`, and `public.transactional_outbox`.
 * - NEVER deletes any request/row or overwrites existing `createdAt`, `approvedAt`, `rejectedAt`, or financial fields.
 * - Usage:
 *   node scripts/remediate_historical_request_timestamps.mjs --dry-run
 *   node scripts/remediate_historical_request_timestamps.mjs --apply
 */

import pg from 'pg';
import Redis from 'ioredis';
import dotenv from 'dotenv';
import fs from 'fs';

dotenv.config();

const { Pool } = pg;
const isApply = process.argv.includes('--apply');
const dryRun = !isApply;

function isIsoStr(v) {
  return typeof v === 'string' && v.trim().length >= 10 && !isNaN(new Date(v).getTime());
}

function normalizeBranchManagerLookup(stateObj) {
  const byBranchId = new Map();
  const branches = Array.isArray(stateObj?.branches) ? stateObj.branches : [];
  const employees = Array.isArray(stateObj?.employees) ? stateObj.employees : [];
  for (const b of branches) {
    if (!b || !b.id) continue;
    let mgrName = b.managerName && !['مدير الفرع', 'branch', 'none', ''].includes(String(b.managerName).trim())
      ? String(b.managerName).trim()
      : '';
    if (!mgrName && b.managerId && b.managerId !== 'none') {
      const emp = employees.find((e) => e && (String(e.id) === String(b.managerId) || (e.code && String(e.code) === String(b.managerId))));
      if (emp?.name) mgrName = String(emp.name).trim();
    }
    if (mgrName) {
      byBranchId.set(String(b.id), {
        name: mgrName,
        id: b.managerId || null,
        role: b.name ? `مدير فرع (${b.name})` : 'مدير الفرع'
      });
    }
  }
  return byBranchId;
}

function isHistoricalBranchCreated(req) {
  if (!req || typeof req !== 'object') return false;
  const reqId = String(req.id || '');
  const detailsStr = typeof req.details === 'string' ? req.details : '';
  const reasonStr = typeof req.reason === 'string' ? req.reason : '';
  return Boolean(
    req.submittedByBranchManager ||
    req.createdRole === 'branch' ||
    req.createdRole === 'branch_manager' ||
    req.creatorRole === 'branch' ||
    req.creatorRole === 'branch_manager' ||
    req.createdBy === 'branch' ||
    req.senderRole === 'branch' ||
    req.submittedBy === 'branch_manager' ||
    req.submittedBy === 'branch' ||
    req.issuedByRole === 'branch' ||
    req.branchManagerStatus === 'branch_sent' ||
    req.branchStatus === 'branch_sent' ||
    req.type === 'disciplinary_penalty' ||
    req.type === 'roster_update' ||
    req.type === 'roster_edit' ||
    req.type === 'roster_edit_request' ||
    reqId.startsWith('perm_exc_') ||
    ((reqId.startsWith('req_leave_') || reqId.startsWith('req_punch_') || reqId.startsWith('req_bonus_')) &&
      (req.targetApproval === 'admin_only' || req.applyOnlyToBranch === true || req.branchApproved === true)) ||
    reasonStr.includes('مرفوع من مدير الفرع') ||
    detailsStr.includes('قام مدير فرع') ||
    detailsStr.includes('مدير الفرع')
  );
}

function remediateSingleRequest(req, branchMgrMap, auditTrailMap, stats) {
  if (!req || typeof req !== 'object') return { item: req, changed: false };
  const clone = { ...req };
  let changed = false;
  const reqId = String(clone.id || '');
  const rawId = reqId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
  const trail = auditTrailMap.get(reqId) || auditTrailMap.get(rawId) || null;
  const branchCreated = isHistoricalBranchCreated(clone);

  // 1. Recover real branch approval/rejection timestamp from request_status_history / outbox if missing
  if (trail?.branchApprovedAt && !isIsoStr(clone.branchApprovedAt) && !branchCreated) {
    clone.branchApprovedAt = trail.branchApprovedAt;
    changed = true;
    stats.recoveredFromAuditTrail++;
  }
  if (trail?.branchRejectedAt && !isIsoStr(clone.branchRejectedAt)) {
    clone.branchRejectedAt = trail.branchRejectedAt;
    changed = true;
    stats.recoveredBranchRejectFromAuditTrail++;
  }

  // 2. Branch-created requests (perm_exc_, req_leave_, req_punch_, req_bonus_, etc.)
  if (branchCreated) {
    if (!clone.submittedByBranchManager) {
      clone.submittedByBranchManager = true;
      changed = true;
    }
    if (!isIsoStr(clone.branchSubmittedAt) && isIsoStr(clone.createdAt)) {
      clone.branchSubmittedAt = clone.createdAt;
      changed = true;
      stats.branchCreatedBackfilled++;
    }
    if (clone.branchApproved && !isIsoStr(clone.branchApprovedAt) && isIsoStr(clone.createdAt)) {
      clone.branchApprovedAt = clone.createdAt;
      changed = true;
      stats.branchApprovedAtBackfilledFromCreated++;
    }
    if (clone.branchAutoApprovedByAdmin) {
      clone.branchAutoApprovedByAdmin = false;
      changed = true;
    }
    if (!clone.branchApproverName || ['مدير الفرع', 'branch', ''].includes(String(clone.branchApproverName).trim())) {
      const bMgr = branchMgrMap.get(String(clone.branchId || clone.targetBranchId || ''));
      if (bMgr?.name) {
        clone.branchApproverName = bMgr.name;
        clone.branchApproverRole = clone.branchApproverRole || bMgr.role;
        clone.branchApproverId = clone.branchApproverId || bMgr.id;
        changed = true;
      }
    }
  } else {
    // 3. Employee-submitted requests approved directly by Higher Mgmt without branchApprovedAt
    const isAdminApproved = Boolean(clone.adminApproved === true || clone.status === 'approved');
    const hasBranchFlag = Boolean(
      clone.branchApproved === true ||
      clone.branchApprovalStatus === 'approved' ||
      clone.branchDecision === 'approved'
    );
    const hasBranchReject = Boolean(
      clone.branchRejected === true ||
      clone.branchApprovalStatus === 'rejected' ||
      clone.branchDecision === 'rejected'
    );
    if (isAdminApproved && hasBranchFlag && !isIsoStr(clone.branchApprovedAt) && !hasBranchReject) {
      if (!clone.branchAutoApprovedByAdmin) {
        clone.branchAutoApprovedByAdmin = true;
        changed = true;
        stats.adminDirectFlagged++;
      }
    }
  }

  return { item: clone, changed };
}

async function run() {
  const resolvedHost = process.env.DB_HOST || process.env.POSTGRES_HOST || '127.0.0.1';
  const isLocalHost = ['localhost', '127.0.0.1', 'postgres'].includes(resolvedHost);
  const useSsl = process.env.DB_SSL === 'true' || (process.env.DB_SSL !== 'false' && !isLocalHost);
  const db = new Pool({
    host: resolvedHost,
    port: parseInt(process.env.DB_PORT || process.env.POSTGRES_PORT || (isLocalHost ? '5432' : '6543'), 10),
    database: process.env.DB_NAME || process.env.POSTGRES_DB || 'postgres',
    user: process.env.DB_USER || process.env.POSTGRES_USER || 'postgres',
    password: process.env.DB_PASS || process.env.POSTGRES_PASSWORD || '',
    ssl: useSsl ? { rejectUnauthorized: false } : false
  });

  const redis = new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1
  });

  try {
    await redis.connect().catch(() => {});
    console.log(`\n🔍 Historical Request Timestamp Audit & Remediation [${dryRun ? 'DRY-RUN' : 'APPLY MODE'}]`);

    // Build audit trail map from request_status_history + transactional_outbox
    const auditTrailMap = new Map();
    const recordAudit = (reqId, branchApprovedAt, branchRejectedAt) => {
      if (!reqId) return;
      const cur = auditTrailMap.get(reqId) || {};
      if (branchApprovedAt && !cur.branchApprovedAt) cur.branchApprovedAt = branchApprovedAt;
      if (branchRejectedAt && !cur.branchRejectedAt) cur.branchRejectedAt = branchRejectedAt;
      auditTrailMap.set(reqId, cur);
    };

    const histCheck = await db.query(
      `SELECT to_regclass('public.request_status_history') AS rsh, to_regclass('public.transactional_outbox') AS outbox`
    );

    if (histCheck.rows[0]?.rsh) {
      const rshRes = await db.query(
        `SELECT request_id, actor_role, to_status, created_at
         FROM public.request_status_history
         WHERE LOWER(COALESCE(actor_role, '')) IN ('branch', 'branch_manager')
         ORDER BY created_at ASC`
      );
      for (const row of rshRes.rows) {
        const iso = row.created_at ? new Date(row.created_at).toISOString() : null;
        if (!iso) continue;
        const st = String(row.to_status || '').toLowerCase();
        if (st.includes('reject')) {
          recordAudit(String(row.request_id), null, iso);
        } else if (st.includes('pending_admin') || st.includes('approve')) {
          recordAudit(String(row.request_id), iso, null);
        }
      }
      console.log(`📜 Loaded ${rshRes.rows.length} branch entries from public.request_status_history.`);
    }

    if (histCheck.rows[0]?.outbox) {
      const obRes = await db.query(
        `SELECT aggregate_id, payload, created_at
         FROM public.transactional_outbox
         WHERE event_type = 'REQUEST_DECISION_UPDATED'
         ORDER BY created_at ASC`
      );
      let branchEvents = 0;
      for (const row of obRes.rows) {
        const p = row.payload || {};
        const role = String(p.actorRole || p.reviewer?.role || '').toLowerCase();
        if (role === 'branch' || role === 'branch_manager') {
          branchEvents++;
          const iso = p.timestamp || (row.created_at ? new Date(row.created_at).toISOString() : null);
          if (p.finalBranchDecision === 'rejected') {
            recordAudit(String(row.aggregate_id || p.targetId || ''), null, iso);
          } else if (p.finalBranchApproved || p.finalBranchDecision === 'approved') {
            recordAudit(String(row.aggregate_id || p.targetId || ''), iso, null);
          }
        }
      }
      console.log(`📦 Loaded ${branchEvents} branch events from public.transactional_outbox.`);
    }

    const keysRes = await db.query(
      `SELECT key_name, version, value_data FROM public.app_settings ORDER BY key_name ASC`
    );

    const backupDump = {};
    const sampleTargets = ['perm_exc_1792942327976_6rnu7', 'req_leave_1794845512440_b8m2l'];
    const sampleDiffs = {};
    const summaryByKey = {};

    const client = await db.connect();
    try {
      if (!dryRun) await client.query('BEGIN');

      for (const row of keysRes.rows) {
        const keyName = row.key_name;
        const val = row.value_data;
        if (!val || typeof val !== 'object') continue;

        const arraySlices = ['requests', 'leaveRequests', 'permissionRequests', 'loans', 'resignationRequests', 'shiftSwaps'];
        const hasAnyRequestSlice = arraySlices.some((s) => Array.isArray(val[s]) && val[s].length > 0);
        if (!hasAnyRequestSlice) continue;

        const branchMgrMap = normalizeBranchManagerLookup(val);
        const stats = {
          slicesUpdated: {},
          totalChangedItems: 0,
          recoveredFromAuditTrail: 0,
          recoveredBranchRejectFromAuditTrail: 0,
          branchCreatedBackfilled: 0,
          branchApprovedAtBackfilledFromCreated: 0,
          adminDirectFlagged: 0
        };

        const patchedState = { ...val };
        let keyChanged = false;

        for (const sliceName of arraySlices) {
          if (!Array.isArray(val[sliceName])) continue;
          let sliceChanges = 0;
          patchedState[sliceName] = val[sliceName].map((item) => {
            const { item: nextItem, changed } = remediateSingleRequest(item, branchMgrMap, auditTrailMap, stats);
            if (item && sampleTargets.includes(String(item.id))) {
              sampleDiffs[`${keyName}.${sliceName}.${item.id}`] = {
                before: {
                  id: item.id,
                  createdAt: item.createdAt,
                  branchSubmittedAt: item.branchSubmittedAt || null,
                  branchApprovedAt: item.branchApprovedAt || null,
                  approvedAt: item.approvedAt || null,
                  updatedAt: item.updatedAt || null,
                  submittedByBranchManager: item.submittedByBranchManager || false
                },
                after: {
                  id: nextItem.id,
                  createdAt: nextItem.createdAt,
                  branchSubmittedAt: nextItem.branchSubmittedAt || null,
                  branchApprovedAt: nextItem.branchApprovedAt || null,
                  approvedAt: nextItem.approvedAt || null,
                  updatedAt: nextItem.updatedAt || null,
                  submittedByBranchManager: nextItem.submittedByBranchManager || false,
                  branchApproverName: nextItem.branchApproverName || null
                }
              };
            }
            if (changed) {
              sliceChanges++;
              stats.totalChangedItems++;
              keyChanged = true;
            }
            return nextItem;
          });
          stats.slicesUpdated[sliceName] = { total: val[sliceName].length, changed: sliceChanges };
        }

        summaryByKey[keyName] = stats;

        if (keyChanged && !dryRun) {
          backupDump[keyName] = { version: row.version, value_data: val };
          await client.query(
            `INSERT INTO public.app_settings_backups (key_name, value_data, version, client_ip)
             VALUES ($1, $2::jsonb, $3, $4)`,
            [keyName, JSON.stringify(val), row.version, 'remediate_ts']
          );
          await client.query(
            `UPDATE public.app_settings
             SET value_data = $1::jsonb,
                 version = version + 1,
                 updated_at = NOW()
             WHERE key_name = $2`,
            [JSON.stringify(patchedState), keyName]
          );
          await redis.del(`hr:settings:${keyName}`, `hr:version:${keyName}`).catch(() => {});
        }
      }

      // Also audit & remediate normalized public.requests table payloads
      const reqRows = await client.query(`SELECT id, branch_id, status, payload FROM public.requests`);
      const mainVal = keysRes.rows.find((r) => r.key_name === 'pharmacy-tracker-data')?.value_data || {};
      const defaultBranchMgrMap = normalizeBranchManagerLookup(mainVal);
      const pgStats = {
        totalRows: reqRows.rows.length,
        changedRows: 0,
        recoveredFromAuditTrail: 0,
        recoveredBranchRejectFromAuditTrail: 0,
        branchCreatedBackfilled: 0,
        branchApprovedAtBackfilledFromCreated: 0,
        adminDirectFlagged: 0
      };
      const pgBackups = [];

      for (const r of reqRows.rows) {
        if (!r.payload || typeof r.payload !== 'object') continue;
        const { item: nextPayload, changed } = remediateSingleRequest(r.payload, defaultBranchMgrMap, auditTrailMap, pgStats);
        if (changed) {
          pgStats.changedRows++;
          if (!dryRun) {
            pgBackups.push({ id: r.id, payload: r.payload });
            await client.query(
              `UPDATE public.requests SET payload = $1::jsonb WHERE id = $2`,
              [JSON.stringify(nextPayload), r.id]
            );
          }
        }
      }
      summaryByKey['public.requests'] = pgStats;

      if (!dryRun) {
        const backupPath = `/tmp/hr_pre_remediation_backup_${Date.now()}.json`;
        fs.writeFileSync(backupPath, JSON.stringify({ app_settings: backupDump, requests: pgBackups }));
        await client.query('COMMIT');
        console.log(`💾 Saved pre-remediation backup at: ${backupPath}`);
      }
    } catch (txErr) {
      if (!dryRun) await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    console.log('\n📊 Summary by Key / Table:');
    console.log(JSON.stringify(summaryByKey, null, 2));
    console.log('\n🔎 Verification of Targeted Screenshot Requests:');
    console.log(JSON.stringify(sampleDiffs, null, 2));
    console.log(`\n✅ Completed in ${dryRun ? 'DRY-RUN (no DB writes performed)' : 'APPLY (committed + Redis invalidated)'} mode.\n`);
  } finally {
    await redis.quit().catch(() => {});
    await db.end().catch(() => {});
  }
}

run().catch((err) => {
  console.error('❌ Remediation script failed:', err);
  process.exit(1);
});
