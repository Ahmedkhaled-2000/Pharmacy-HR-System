import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  buildNestedJsonbSetQuery,
  saveTargetedSlicesToStorage,
  backfillAdjustmentEntriesAllTenants
} from '../server/targeted-storage.js';
import {
  enforceDecisionRBAC,
  resolveVerifiedActorContext
} from '../server/request-rbac-guard.js';
import {
  enforceFrozenCycleRequestGuard,
  resolvePermissionUpdateServer,
  resolveLeaveUpdateServer
} from '../server/request-attributes-core.js';
import { applyServerRequestDecisionSideEffects } from '../server/request-decision-executor.js';
import {
  handleAtomicRequestDecide,
  handleSyncPushRequestDecisionOp
} from '../server/requests-decide-handler.js';

function createMemoryDb({ initialRows = new Map(), failUpdateOnce = false } = {}) {
  const queries = [];
  let failedOnce = false;
  const txState = { begun: 0, committed: 0, rolledBack: 0 };

  const execQuery = async (sql, params = []) => {
    const clean = String(sql).replace(/\s+/g, ' ').trim();
    queries.push({ sql: clean, params });

    if (clean === 'BEGIN') { txState.begun++; return { rows: [] }; }
    if (clean === 'COMMIT') { txState.committed++; return { rows: [] }; }
    if (clean === 'ROLLBACK') { txState.rolledBack++; return { rows: [] }; }

    if (clean.startsWith('SELECT COUNT(*)::int AS cnt FROM public.adjustment_entries')) {
      return { rows: [{ cnt: 1 }] };
    }
    if (clean.includes('FROM public.app_settings') && clean.includes('NOT EXISTS')) {
      // Simulate tenant-b missing from adjustment_entries even though tenant-a exists
      return {
        rows: [
          {
            key_name: 'tenant-b',
            adjustments: [{ id: 'adj_bonus_tb1', employeeId: 'e2', amount: 250, type: 'bonus', date: '2026-12-01' }],
            deleted_ids: []
          }
        ]
      };
    }
    if (clean.includes('FROM public.app_settings') && clean.includes("value_data ? 'adjustments'")) {
      return { rows: [] };
    }
    if (clean.startsWith('INSERT INTO public.adjustment_entries')) {
      return { rows: [] };
    }
    if (clean.startsWith('UPDATE public.app_settings')) {
      if (failUpdateOnce && !failedOnce) {
        failedOnce = true;
        throw new Error('SIMULATED_PG_UPDATE_FAILURE');
      }
      return { rows: [{ version: 22, updated_at: '2026-12-03T07:20:00.000Z' }] };
    }
    return { rows: [] };
  };

  return {
    queries,
    txState,
    query: execQuery,
    connect: async () => ({
      query: execQuery,
      release: () => {}
    })
  };
}

test('Review Critical #1: buildNestedJsonbSetQuery always JSON-serializes string scalars like updatedAt', () => {
  const { params } = buildNestedJsonbSetQuery([
    ['updatedAt', '2026-12-03T07:20:00.000Z'],
    ['_requestsUpdatedAt', '2026-12-03T07:20:00.000Z']
  ]);
  assert.equal(params.length, 2);
  assert.equal(params[0], '"2026-12-03T07:20:00.000Z"');
  assert.equal(JSON.parse(params[0]), '2026-12-03T07:20:00.000Z');
  assert.equal(JSON.parse(params[1]), '2026-12-03T07:20:00.000Z');
});

test('Review Important #1 & #2: saveTargetedSlicesToStorage uses PG transaction before Redis, and backfill uses per-tenant NOT EXISTS', async () => {
  const redisSetCalls = [];
  const fakeRedis = {
    get: async () => JSON.stringify({ version: 21 }),
    set: async (k, v) => { redisSetCalls.push({ k, v }); }
  };

  const failingDb = createMemoryDb({ failUpdateOnce: true });
  await assert.rejects(
    () => saveTargetedSlicesToStorage({
      db: failingDb,
      redis: fakeRedis,
      storageKey: 'tenant-x',
      existingState: { requests: [] },
      touchedSlicesMap: { requests: [{ id: 'r1' }] }
    }),
    /SIMULATED_PG_UPDATE_FAILURE/
  );
  assert.equal(redisSetCalls.length, 0, 'Redis must NOT be mutated when PG transaction rolls back');
  assert.equal(failingDb.txState.rolledBack >= 1, true);

  const okDb = createMemoryDb({ failUpdateOnce: false });
  await saveTargetedSlicesToStorage({
    db: okDb,
    redis: fakeRedis,
    storageKey: 'tenant-x',
    existingState: { requests: [] },
    touchedSlicesMap: { requests: [{ id: 'r1' }] }
  });
  assert.equal(okDb.txState.begun, 1);
  assert.equal(okDb.txState.committed, 1);
  assert.equal(redisSetCalls.length, 2);

  const bfDb = createMemoryDb();
  const bfRes = await backfillAdjustmentEntriesAllTenants(bfDb);
  assert.equal(bfRes.tenantsProcessed, 1, 'Tenant B must be backfilled even when adjustment_entries already has rows');
  assert.equal(bfRes.entriesUpserted, 1);
});

test('Review Critical #2 & Important #6: real enforceDecisionRBAC preserves owner on frozen cycle & frozen guard checks endDate/punchDate', async () => {
  const settings = {
    orgSettings: {
      payrollStartDay: 21,
      payrollEndDay: 20,
      payrollPeriodFrozen: { '2026-11': true }
    },
    employees: [{ id: 'emp1', name: 'علي' }],
    requests: [
      { id: 'req_frozen_1', type: 'leave', leaveType: 'annual', employeeId: 'emp1', startDate: '2026-11-10', endDate: '2026-11-11', status: 'pending' },
      { id: 'req_span_end', type: 'leave', leaveType: 'annual', employeeId: 'emp1', startDate: '2026-11-25', endDate: '2026-11-15', status: 'pending' },
      { id: 'req_punch_frozen', type: 'manual_punch', employeeId: 'emp1', punchDate: '2026-11-05', status: 'pending' }
    ]
  };

  // Real unmocked RBAC check for owner
  const ownerActor = { verifiedRole: 'owner', isVerifiedAdminOrOwner: true, isVerifiedBranchManager: false };
  const rbacOwner = enforceDecisionRBAC({ verifiedActor: ownerActor, decision: 'update_attributes', existingRequest: settings.requests[0], settings });
  assert.equal(rbacOwner.forceRole, 'owner');

  // Frozen guard blocks admin on endDate (when reversed/spanning into frozen cycle) & punchDate
  const spanBlock = enforceFrozenCycleRequestGuard({
    request: { startDate: '2026-10-15', endDate: '2026-11-25' },
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20, payrollPeriodFrozen: { '2026-10': true } },
    verifiedRole: 'admin'
  });
  assert.equal(spanBlock.allowed, false);

  const endOnlyBlock = enforceFrozenCycleRequestGuard({
    request: { startDate: '2026-11-25', endDate: '2026-12-25' },
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20, payrollPeriodFrozen: { '2027-01': true } },
    verifiedRole: 'admin'
  });
  assert.equal(endOnlyBlock.allowed, false);

  const punchBlock = enforceFrozenCycleRequestGuard({
    request: settings.requests[2],
    orgSettings: settings.orgSettings,
    verifiedRole: 'admin'
  });
  assert.equal(punchBlock.allowed, false);

  // Real handleAtomicRequestDecide using real enforceDecisionRBAC allows owner on frozen cycle
  let statusSeen = 200;
  let bodySeen = null;
  await handleAtomicRequestDecide(
    {
      ip: '127.0.0.1',
      headers: {},
      body: { requestId: 'req_frozen_1', decision: 'approve', actorName: 'المالك' }
    },
    {
      status(code) { statusSeen = code; return this; },
      json(data) { bodySeen = data; return data; }
    },
    {
      verifyClientRequest: () => ({ isAuthorized: true }),
      getAuthFromReq: () => ({ role: 'owner', id: 'owner-1' }),
      resolveTenantStorageKey: () => 'default',
      withSettingsWriteLock: async (_k, fn) => await fn(),
      getSettingsFromStorage: async () => structuredClone(settings),
      saveTargetedSlicesToStorage: async ({ existingState }) => ({ version: 2, updated_at: '2026-12-03T07:20:00.000Z', value: existingState }),
      resolveVerifiedActorContext: ({ authUser }) => ({ verifiedRole: authUser.role, isVerifiedAdminOrOwner: true, isVerifiedBranchManager: false }),
      enforceDecisionRBAC,
      sanitizeIncomingRequestForActor: ({ incomingReq }) => incomingReq
    }
  );
  assert.equal(statusSeen, 200);
  assert.equal(bodySeen?.success, true);
});

test('Review Critical #4: update_attributes compares against unmutated server state so compOffBalance deducts cleanly online & via sync/push', async () => {
  const makeSettings = () => ({
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20 },
    employees: [{ id: 'emp1', name: 'خالد', compOffBalance: 10 }],
    requests: [{
      id: 'req_lv_1',
      type: 'leave',
      leaveType: 'annual',
      employeeId: 'emp1',
      startDate: '2026-12-05',
      endDate: '2026-12-06',
      daysCount: 2,
      status: 'approved',
      adminApproved: true
    }],
    leaveRequests: [{
      id: 'req_lv_1',
      leaveType: 'annual',
      employeeId: 'emp1',
      startDate: '2026-12-05',
      endDate: '2026-12-06',
      daysCount: 2,
      status: 'approved',
      adminApproved: true
    }],
    leaveHistory: [{
      id: 'lhist_req_lv_1',
      originalRequestId: 'req_lv_1',
      leaveType: 'annual',
      employeeId: 'emp1',
      startDate: '2026-12-05',
      endDate: '2026-12-06',
      daysCount: 2,
      status: 'approved',
      adminApproved: true
    }]
  });

  // 1) handleAtomicRequestDecide where client passes already-mutated `request`
  let savedOnlineState = null;
  let resJson = null;
  const s1 = makeSettings();
  await handleAtomicRequestDecide(
    {
      ip: '127.0.0.1',
      headers: {},
      body: {
        requestId: 'req_lv_1',
        decision: 'update_attributes',
        request: { ...s1.requests[0], type: 'comp_off', leaveType: 'comp_off', startDate: '2026-12-05', endDate: '2026-12-07', daysCount: 3, _compOffDeducted: true, _compOffDeductedDays: 3 },
        overrides: { leaveType: 'comp_off', startDate: '2026-12-05', endDate: '2026-12-07', daysCount: 3 }
      }
    },
    { status() { return this; }, json(d) { resJson = d; return d; } },
    {
      verifyClientRequest: () => ({ isAuthorized: true }),
      getAuthFromReq: () => ({ role: 'admin', id: 'adm-1' }),
      resolveTenantStorageKey: () => 'default',
      withSettingsWriteLock: async (_k, fn) => await fn(),
      getSettingsFromStorage: async () => structuredClone(s1),
      saveTargetedSlicesToStorage: async ({ existingState }) => { savedOnlineState = existingState; return { version: 3, value: existingState }; },
      resolveVerifiedActorContext: () => ({ verifiedRole: 'admin', isVerifiedAdminOrOwner: true, isVerifiedBranchManager: false }),
      enforceDecisionRBAC,
      sanitizeIncomingRequestForActor: ({ incomingReq }) => incomingReq
    }
  );

  assert.equal(savedOnlineState.employees[0].compOffBalance, 7, 'Online update_attributes must deduct 3 compOff days on server even when client sent mutated request');
  assert.equal(resJson.updatedSlicesDelta.employees?.[0]?.compOffBalance, 7);

  // 2) handleSyncPushRequestDecisionOp replay with UPDATE_ATTRIBUTES
  let savedPushState = null;
  const s2 = makeSettings();
  const pushRes = await handleSyncPushRequestDecisionOp({
    opType: 'UPDATE_ATTRIBUTES',
    opPayload: {
      request_id: 'req_lv_1',
      decision: 'update_attributes',
      overrides: { leaveType: 'comp_off', startDate: '2026-12-05', endDate: '2026-12-07', daysCount: 3 }
    },
    storageKey: 'default',
    req: { ip: '127.0.0.1', headers: {} },
    authUser: { role: 'admin', id: 'adm-1' },
    isInternalIp: true,
    resolveVerifiedActorContext,
    enforceDecisionRBAC,
    db: { query: async () => ({ rows: [{ status: 'APPROVED', branch_id: 'b1', payload: structuredClone(s2.requests[0]) }] }) },
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => structuredClone(s2),
    saveTargetedSlicesToStorage: async ({ existingState }) => { savedPushState = existingState; return { version: 4, value: existingState }; }
  });
  assert.equal(pushRes.blocked, false);
  assert.equal(savedPushState.employees[0].compOffBalance, 7, 'Offline sync/push UPDATE_ATTRIBUTES must deduct 3 compOff days');
});

test('Review Important #3: resolvePermissionUpdateServer clears penalty & stamps waiverSource on paid, and restores incident on paid->unpaid', () => {
  const settings = {
    requests: [{ id: 'req_perm_1', type: 'permission', employeeId: 'e1', date: '2026-12-01', hours: 2, durationMinutes: 120, compensationType: 'unpaid', status: 'approved', adminApproved: true }],
    permissionRequests: [],
    permissions: [],
    shifts: [{ id: 'sh_1', employeeId: 'e1', date: '2026-12-01', lateMinutes: 90, penaltyAmount: 150, deductionMinutes: 90, latePenaltyWaived: false, latePenaltyExempt: false }],
    lateIncidents: [{ id: 'inc_1', employeeId: 'e1', date: '2026-12-01', lateMinutes: 90, deductionMinutes: 90, penaltyAmount: 150, status: 'pending', waived: false, isCancelled: false }]
  };

  // Toggle unpaid -> paid
  const resPaid = resolvePermissionUpdateServer({
    settings,
    reqItem: settings.requests[0],
    updates: { compensationType: 'paid', isPaid: true, hours: 2 },
    nowIso: '2026-12-03T07:20:00.000Z'
  });
  assert.equal(resPaid.updatedShifts[0].penaltyAmount, 0);
  assert.equal(resPaid.updatedShifts[0].deductionMinutes, 0);
  assert.equal(resPaid.updatedShifts[0].latePenaltyExempt, true);
  assert.equal(resPaid.updatedLateIncidents[0].waiverSource, 'permission_approved');

  // Toggle back paid -> unpaid
  const resUnpaid = resolvePermissionUpdateServer({
    settings,
    reqItem: resPaid.updatedRequest,
    updates: { compensationType: 'unpaid', isUnpaid: true, hours: 2 },
    nowIso: '2026-12-03T07:25:00.000Z'
  });
  assert.equal(resUnpaid.updatedShifts[0].latePenaltyExempt, false);
  assert.equal(resUnpaid.updatedLateIncidents[0].status, 'pending');
  assert.equal(resUnpaid.updatedLateIncidents[0].isCancelled, false);
});

test('Review Important #4, #5, #7: executor populates deltaResult across loan/leave/overtime/objection & preserves approve overrides', async () => {
  const settings = {
    orgSettings: { workHoursPerDay: 8 },
    employees: [{ id: 'e1', name: 'ندى', basicSalary: 4800, compOffBalance: 5 }],
    requests: [
      { id: 'req_loan_1', type: 'loan', employeeId: 'e1', amount: 1000, monthsCount: 2, date: '2026-12-01', status: 'approved', adminApproved: true },
      { id: 'req_ot_1', type: 'overtime', employeeId: 'e1', shiftId: 'sh_ot', date: '2026-12-01', hours: 3, status: 'approved', adminApproved: true },
      { id: 'req_obj_1', type: 'penalty_objection', penaltyId: 'pen_x', employeeId: 'e1', date: '2026-12-01', status: 'approved', adminApproved: true },
      { id: 'req_adj_ov', type: 'bonus', employeeId: 'e1', unitType: 'fixed', amount: 100, date: '2026-12-01', reason: 'قديم', status: 'approved', adminApproved: true }
    ],
    loans: [],
    shifts: [{ id: 'sh_ot', employeeId: 'e1', date: '2026-12-01', penaltyAmount: 50, deductionMinutes: 30 }],
    lateIncidents: [{ id: 'pen_x', employeeId: 'e1', date: '2026-12-01' }],
    adjustments: [{ id: 'adj_pen_x', employeeId: 'e1', date: '2026-12-01', type: 'penalty', amount: 50 }]
  };

  const rLoan = await applyServerRequestDecisionSideEffects({ settings, decidedRequest: settings.requests[0], decision: 'approve' });
  assert.equal(rLoan.deltaResult.changedLoans.length, 1);

  const rOt = await applyServerRequestDecisionSideEffects({ settings, decidedRequest: settings.requests[1], decision: 'approve' });
  assert.equal(rOt.deltaResult.changedShifts.length, 1);

  const rObj = await applyServerRequestDecisionSideEffects({ settings, decidedRequest: settings.requests[2], decision: 'approve' });
  assert.equal(rObj.deltaResult.removedAdjustmentIds.includes('adj_pen_x'), true);
  assert.equal(rObj.deltaResult.changedLateIncidents.length, 1);

  const rAdjOv = await applyServerRequestDecisionSideEffects({
    settings,
    decidedRequest: settings.requests[3],
    decision: 'approve',
    overrides: { type: 'penalty', reason: 'تم التحويل لخصم', unitType: 'fixed', amount: 200 }
  });
  assert.equal(rAdjOv.decidedRequest.type, 'penalty');
  assert.equal(rAdjOv.decidedRequest.reason, 'تم التحويل لخصم');
  const storedMirror = settings.requests.find((r) => r.id === 'req_adj_ov');
  assert.equal(storedMirror.type, 'penalty');
  assert.equal(storedMirror.reason, 'تم التحويل لخصم');
});

test('Review Critical #5: handleSyncPushRequestDecisionOp enforces real RBAC (blocks spoofed owner) & propagates persistence errors', async () => {
  const settingsFrozen = {
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20, payrollPeriodFrozen: { '2026-11': true } },
    requests: [{ id: 'req_sp_1', type: 'bonus', date: '2026-11-10', status: 'pending' }]
  };
  // Spoofed actor_role: 'owner' from an admin HTTP caller must be rejected as 403 CYCLE_FROZEN
  const spoofRes = await handleSyncPushRequestDecisionOp({
    opType: 'UPDATE_ATTRIBUTES',
    opPayload: { request_id: 'req_sp_1', actor_role: 'owner', overrides: { unitValue: 500 } },
    storageKey: 'default',
    req: { ip: '8.8.8.8', headers: {} },
    authUser: { role: 'admin', id: 'adm-1' },
    isInternalIp: false,
    resolveVerifiedActorContext,
    enforceDecisionRBAC,
    db: { query: async () => ({ rows: [] }) },
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => structuredClone(settingsFrozen),
    saveTargetedSlicesToStorage: async () => ({ version: 2 })
  });
  assert.equal(spoofRes.blocked, true);
  assert.equal(spoofRes.terminal, true);

  // DB error during save must throw (never swallow)
  await assert.rejects(
    () => handleSyncPushRequestDecisionOp({
      opType: 'APPROVE_REQUEST',
      opPayload: { request_id: 'req_sp_1', status: 'APPROVED' },
      storageKey: 'default',
      req: { ip: '127.0.0.1', headers: {} },
      authUser: { role: 'owner', id: 'owner-1' },
      isInternalIp: true,
      resolveVerifiedActorContext,
      enforceDecisionRBAC,
      db: { query: async () => ({ rows: [] }) },
      withSettingsWriteLock: async (_k, fn) => await fn(),
      getSettingsFromStorage: async () => structuredClone(settingsFrozen),
      saveTargetedSlicesToStorage: async () => { throw new Error('DISK_OR_PG_FAIL'); }
    }),
    /DISK_OR_PG_FAIL/
  );
});

test('Review Critical #3, #5 & Minor #2, #5: source contracts for /api/requests/submit, /api/sync/push, syncEngine results, and SQL indexes', () => {
  const hrSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'hr-backend.js'), 'utf8');
  assert.match(hrSrc, /app\.post\(\['\/api\/requests\/submit'.*?let\s*\{[^}]*request:\s*newReq/s, '/api/requests/submit must declare newReq with let');
  assert.match(hrSrc, /app\.post\('\/api\/sync\/push'.*?verifyClientRequest\(req\)/s, '/api/sync/push must enforce verifyClientRequest');
  assert.match(hrSrc, /app\.post\('\/api\/sync\/push'.*?results\s*,?\s*\n?\s*latest_cursor/s, '/api/sync/push must include results array for syncEngine.js');

  const syncEngineSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'utils', 'syncEngine.js'), 'utf8');
  assert.match(syncEngineSrc, /response\.results\s*\?\s*response\.results|acks|toLowerCase\(\)\s*===\s*'processed'/, 'syncEngine must accept normalized or acks/conflicts response');

  const pgSchema = fs.readFileSync(path.join(process.cwd(), 'database', 'schema_postgresql.sql'), 'utf8');
  const sbSchema = fs.readFileSync(path.join(process.cwd(), 'database', 'schema_supabase.sql'), 'utf8');
  assert.match(pgSchema, /idx_adj_entries_emp_date/);
  assert.match(sbSchema, /idx_adj_entries_emp_date/);

  const adjEngineSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'utils', 'adjustmentCalculationEngine.js'), 'utf8');
  assert.match(adjEngineSrc, /decisionRevision:\s*\(Number\(req\.decisionRevision\)\s*\|\|\s*0\)\s*\+\s*1.*decisionUpdatedAt:\s*nowIso/s);
});

test('RBAC Guard Fix: Owner & Admin deciding flutter_mobile_portal requests + permissioned Top-Management employees + suspended/unpermitted denial', () => {
  const empTopMgr = {
    id: 'emp_top_1',
    code: '305',
    name: 'سمر الإدارة العليا',
    branchId: 'br_1',
    status: 'active',
    password: 'emp_secret_305'
  };
  const empTopNoReq = {
    id: 'emp_top_noreq',
    code: '306',
    name: 'رامي لوائح فقط',
    branchId: 'br_1',
    status: 'active',
    password: 'emp_secret_306'
  };
  const empSuspended = {
    id: 'emp_top_susp',
    code: '307',
    name: 'موقوف',
    branchId: 'br_1',
    status: 'suspended',
    password: 'emp_secret_307'
  };

  const settings = {
    orgSettings: {
      adminPassword: 'custom_admin_pw_999',
      employeeUnifiedAccess: {
        emp_top_1: {
          isEnabled: true,
          permissions: {
            topManagement: { enabled: true, allowedModules: ['requests', 'payroll'] }
          }
        },
        emp_top_noreq: {
          isEnabled: true,
          permissions: {
            topManagement: { enabled: true, allowedModules: ['bylaws'] }
          }
        },
        emp_top_susp: {
          isEnabled: true,
          permissions: {
            topManagement: { enabled: true, allowedModules: ['requests'] }
          }
        }
      }
    },
    employees: [empTopMgr, empTopNoReq, empSuspended],
    branches: [{ id: 'br_1', name: 'الفرع الأول' }]
  };

  const mobileSubmittedReq = {
    id: 'req_mob_1',
    type: 'leave',
    employeeId: 'emp_worker_1',
    branchId: 'br_1',
    source: 'flutter_mobile_portal',
    status: 'pending'
  };
  const fdhReq = {
    id: 'req_fdh_1',
    type: 'fixed_day_hours_approval',
    targetApproval: 'admin_only',
    employeeId: 'emp_worker_1',
    branchId: 'br_1',
    source: 'flutter_mobile_portal',
    status: 'pending'
  };

  // 1) Owner JWT approving a request whose body.request.source === 'flutter_mobile_portal' MUST NOT downgrade to employee
  const ownerMobileCtx = resolveVerifiedActorContext({
    headers: { 'x-app-role': 'owner' },
    authUser: { role: 'owner', id: 'owner_user' },
    body: {
      requestId: mobileSubmittedReq.id,
      decision: 'approve',
      role: 'owner',
      request: mobileSubmittedReq
    },
    settings,
    isInternalIp: false
  });
  assert.equal(ownerMobileCtx.verifiedRole, 'owner');
  assert.equal(ownerMobileCtx.isVerifiedAdminOrOwner, true);
  const ownerRbac = enforceDecisionRBAC({
    verifiedActor: ownerMobileCtx,
    decision: 'approve',
    existingRequest: mobileSubmittedReq,
    incomingRequest: mobileSubmittedReq,
    settings
  });
  assert.equal(ownerRbac.allowed, true);
  assert.equal(ownerRbac.forceRole, 'owner');

  // 2) Direct caller from mobile portal (`body.source === 'flutter_mobile_portal'` or header) with employee JWT stays employee (403)
  const mobileCallerCtx = resolveVerifiedActorContext({
    headers: { 'x-app-role': 'employee', 'x-app-source': 'flutter_mobile_portal' },
    authUser: { role: 'employee', id: empTopMgr.id },
    body: { source: 'flutter_mobile_portal', request: mobileSubmittedReq },
    settings,
    isInternalIp: false
  });
  assert.equal(mobileCallerCtx.verifiedRole, 'employee');
  assert.equal(mobileCallerCtx.isVerifiedAdminOrOwner, false);
  const mobileCallerRbac = enforceDecisionRBAC({
    verifiedActor: mobileCallerCtx,
    decision: 'approve',
    existingRequest: mobileSubmittedReq,
    settings
  });
  assert.equal(mobileCallerRbac.allowed, false);
  assert.equal(mobileCallerRbac.statusCode, 403);

  // 3) Permissioned Top-Management employee (with wrong/default admin password '123' when orgSettings has custom pw)
  // Both regular `employee` JWT and dual-granted `procurement_manager` JWT must be authorized for requests module
  for (const jwtRole of ['employee', 'procurement_manager']) {
    const topEmpCtx = resolveVerifiedActorContext({
      headers: { 'x-app-role': 'admin', 'x-app-password': '123', 'x-app-emp-code': '305' },
      authUser: { role: jwtRole, originalRole: 'employee', id: empTopMgr.id, empCode: '305' },
      body: { requestId: fdhReq.id, decision: 'approve', role: 'admin', request: fdhReq },
      settings,
      isInternalIp: false,
      requiredModules: ['requests']
    });
    assert.equal(topEmpCtx.verifiedRole, 'admin', `Expected verifiedRole=admin for ${jwtRole} with topManagement.requests`);
    assert.equal(topEmpCtx.isVerifiedAdminOrOwner, true);
    const topEmpRbac = enforceDecisionRBAC({
      verifiedActor: topEmpCtx,
      decision: 'approve',
      existingRequest: fdhReq,
      incomingRequest: fdhReq,
      settings
    });
    assert.equal(topEmpRbac.allowed, true);
    assert.equal(topEmpRbac.forceRole, 'admin');
  }

  // 4) Employee without `requests` module permission (only `bylaws`) MUST stay employee -> 403
  const noReqPermCtx = resolveVerifiedActorContext({
    headers: { 'x-app-role': 'admin', 'x-app-emp-code': '306' },
    authUser: { role: 'employee', id: empTopNoReq.id, empCode: '306' },
    body: { requestId: mobileSubmittedReq.id, decision: 'approve', role: 'admin', request: mobileSubmittedReq },
    settings,
    isInternalIp: false,
    requiredModules: ['requests']
  });
  assert.equal(noReqPermCtx.verifiedRole, 'employee');
  assert.equal(enforceDecisionRBAC({ verifiedActor: noReqPermCtx, decision: 'approve', existingRequest: mobileSubmittedReq, settings }).allowed, false);

  // 5) Suspended Top-Management employee MUST stay employee -> 403
  const suspendedCtx = resolveVerifiedActorContext({
    headers: { 'x-app-role': 'admin', 'x-app-emp-code': '307' },
    authUser: { role: 'employee', id: empSuspended.id, empCode: '307' },
    body: { requestId: mobileSubmittedReq.id, decision: 'approve', role: 'admin', request: mobileSubmittedReq },
    settings,
    isInternalIp: false,
    requiredModules: ['requests']
  });
  assert.equal(suspendedCtx.verifiedRole, 'employee');
  assert.equal(enforceDecisionRBAC({ verifiedActor: suspendedCtx, decision: 'approve', existingRequest: mobileSubmittedReq, settings }).allowed, false);

  // 6) Static source contract checks on apiClient.js, AuthContext.jsx, and RequestsModule.jsx
  const apiClientSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'utils', 'apiClient.js'), 'utf8');
  assert.match(apiClientSrc, /isJwtRoleCompatible/);
  assert.match(apiClientSrc, /appRole === 'admin'[\s\S]*?appEmpCode/);
  assert.match(apiClientSrc, /'X-App-Emp-Code':\s*appEmpCode/);

  const authCtxSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'context', 'AuthContext.jsx'), 'utf8');
  assert.match(authCtxSrc, /payload\.role !== 'owner' && payload\.role !== 'developer'/);

  const reqModSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'requests', 'RequestsModule.jsx'), 'utf8');
  assert.doesNotMatch(reqModSrc, /await dispatchAtomicRequestDecision\(\{\s*requestId: req\.id,\s*decision: 'approve',\s*role: 'admin'/s);
});
