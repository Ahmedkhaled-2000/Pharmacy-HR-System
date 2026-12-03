import test from 'node:test';
import assert from 'node:assert/strict';
import { protectApprovedSideEffectsAgainstStaleClobber } from '../server/state-clobber-guard.js';
import {
  handleAtomicRequestDecide,
  handleSyncPushRequestDecisionOp,
  flushTenantRequestBatches
} from '../server/requests-decide-handler.js';

const orgSettings = {
  payrollStartDay: 21,
  payrollEndDay: 20,
  payrollPeriodFrozen: {
    '2026-10': { isFrozen: true },
    '2026-12': { isFrozen: false }
  }
};

const emp = {
  id: 'emp_1',
  code: '11',
  name: 'أحمد خالد',
  salary: 3600,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  branchId: 'br_1',
  branchName: 'الرئيسي'
};

test('handleAtomicRequestDecide handles update_attributes via jsonb_set, emits delta socket events, and bumps only touched adjustment', async () => {
  const targetedCalls = [];
  const emittedEvents = [];
  const pgQueries = [];

  const liveSettings = {
    orgSettings,
    employees: [emp],
    branches: [{ id: 'br_1', name: 'الرئيسي' }],
    requests: [
      {
        id: 'req_bonus_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        branchId: 'br_1',
        type: 'bonus',
        subType: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        adminApproved: true,
        decisionRevision: 1
      }
    ],
    adjustments: [
      {
        id: 'adj_bonus_req_bonus_1',
        requestId: 'req_bonus_1',
        employeeId: emp.id,
        type: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        decisionRevision: 1
      },
      {
        id: 'adj_other',
        requestId: 'req_other',
        employeeId: 'emp_2',
        type: 'bonus',
        amount: 100,
        decisionRevision: 5
      }
    ],
    _deletedIds: []
  };

  let fullSaveCalled = false;
  const mockDb = {
    query: async (sql, params) => {
      pgQueries.push({ sql, params });
      if (sql.includes('FROM public.requests')) {
        return { rows: [{ id: 'req_bonus_1', status: 'APPROVED', branch_id: 'br_1', payload: { ...liveSettings.requests[0] } }] };
      }
      return { rows: [{ version: 99, updated_at: '2026-12-03T00:00:00.000Z' }] };
    }
  };
  const mockIo = {
    emit: (ev, data) => { emittedEvents.push({ ev, data }); }
  };

  let resStatus = 200;
  let resBody = null;
  const mockRes = {
    status(c) { resStatus = c; return this; },
    json(b) { resBody = b; return this; }
  };

  await handleAtomicRequestDecide(
    {
      body: {
        requestId: 'req_bonus_1',
        decision: 'update_attributes',
        role: 'owner',
        actorName: 'المدير العام',
        overrides: { type: 'penalty', unitType: 'days', unitValue: 2, reason: 'خصم معدل' },
        request: {
          ...liveSettings.requests[0],
          type: 'penalty',
          unitType: 'days',
          unitValue: 2,
          reason: 'خصم معدل'
        }
      },
      headers: {},
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' }
    },
    mockRes,
    {
      db: mockDb,
      redis: null,
      io: mockIo,
      verifyClientRequest: () => ({ isAuthorized: true }),
      getAuthFromReq: () => ({ role: 'owner', name: 'المدير العام' }),
      resolveTenantStorageKey: () => 'pharmacy-tracker-data',
      withSettingsWriteLock: async (_k, fn) => await fn(),
      getSettingsFromStorage: async () => liveSettings,
      saveTargetedSlicesToStorage: async (opts) => {
        targetedCalls.push(opts);
        return { version: 100, updated_at: '2026-12-03T00:00:00.000Z', value: liveSettings };
      },
      saveSettingsToStorage: async () => {
        fullSaveCalled = true;
        return { version: 100 };
      },
      invalidatePayrollSnapshotCache: async () => {},
      dispatchRequestWhatsAppAlert: async () => {},
      resolveVerifiedActorContext: () => ({ verifiedRole: 'owner', isVerifiedAdminOrOwner: true, actorName: 'المدير العام' }),
      enforceDecisionRBAC: () => ({ allowed: true, forceRole: 'owner' }),
      sanitizeIncomingRequestForActor: ({ incomingReq }) => incomingReq,
      getServerDecisionRevision: (it) => Number(it?.decisionRevision || 0),
      requestBatchQueue: []
    }
  );

  assert.equal(resStatus, 200);
  assert.equal(resBody.success, true);
  assert.equal(fullSaveCalled, false, 'Must NOT rewrite full state via saveSettingsToStorage');
  assert.equal(targetedCalls.length, 1, 'Must persist via saveTargetedSlicesToStorage');
  assert.ok(targetedCalls[0].adjustmentSyncDelta?.upserts?.length === 1);
  assert.ok(targetedCalls[0].adjustmentSyncDelta?.deleteIds?.includes('adj_bonus_req_bonus_1'));
  assert.equal(resBody.updatedSlicesDelta.adjustments.length, 1);
  assert.equal(resBody.updatedSlicesDelta.adjustments[0].amount, 276.92);
  assert.equal(resBody.updatedSlicesDelta.adjustments[0].id, 'adj_pen_req_bonus_1');
  assert.ok(resBody.updatedSlicesDelta.deletedIds.includes('adj_bonus_req_bonus_1'));
  assert.equal(liveSettings.adjustments.find((a) => a.id === 'adj_other').decisionRevision, 5, 'Unrelated adjustment revision must remain 5');

  const allBroadcasts = emittedEvents.filter((e) => e.ev === 'entity:changed' && e.data?.entityType !== '_deletedIds' && e.data?.entityId === 'all' && Array.isArray(e.data?.data));
  assert.equal(allBroadcasts.length, 0, 'Must emit item-level Socket.IO deltas rather than full array entityId=all broadcasts');
  assert.ok(emittedEvents.some((e) => e.ev === 'entity:changed' && e.data?.entityType === 'adjustments' && e.data?.entityId === 'adj_pen_req_bonus_1' && e.data?.action === 'update'));
  assert.ok(emittedEvents.some((e) => e.ev === 'entity:changed' && e.data?.entityType === 'adjustments' && e.data?.entityId === 'adj_bonus_req_bonus_1' && e.data?.action === 'delete'));
});

test('handleAtomicRequestDecide blocks frozen cycle edits with 403 for non-owner', async () => {
  const frozenSettings = {
    orgSettings,
    employees: [emp],
    requests: [{ id: 'req_oct_1', employeeId: emp.id, type: 'bonus', date: '2026-10-10', status: 'approved', adminApproved: true }],
    adjustments: []
  };
  let targetedCalled = false;
  let status = 200;
  let body = null;

  await handleAtomicRequestDecide(
    {
      body: { requestId: 'req_oct_1', decision: 'update_attributes', role: 'admin', request: frozenSettings.requests[0] },
      headers: {},
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' }
    },
    { status(c) { status = c; return this; }, json(b) { body = b; return this; } },
    {
      db: { query: async () => ({ rows: [] }) },
      verifyClientRequest: () => ({ isAuthorized: true }),
      getAuthFromReq: () => ({ role: 'admin', name: 'محاسب' }),
      resolveTenantStorageKey: () => 'pharmacy-tracker-data',
      getSettingsFromStorage: async () => frozenSettings,
      withSettingsWriteLock: async (_k, fn) => await fn(),
      saveTargetedSlicesToStorage: async () => { targetedCalled = true; },
      resolveVerifiedActorContext: () => ({ verifiedRole: 'admin', isVerifiedAdminOrOwner: true, actorName: 'محاسب' }),
      enforceDecisionRBAC: () => ({ allowed: true, forceRole: 'admin' }),
      sanitizeIncomingRequestForActor: ({ incomingReq }) => incomingReq,
      getServerDecisionRevision: () => 0,
      requestBatchQueue: []
    }
  );

  assert.equal(status, 403);
  assert.equal(body.success, false);
  assert.equal(targetedCalled, false);
});

test('handleSyncPushRequestDecisionOp supports offline update_attributes replay via targeted storage', async () => {
  const targetedCalls = [];
  const liveSettings = {
    orgSettings,
    employees: [emp],
    branches: [{ id: 'br_1', name: 'الرئيسي' }],
    requests: [
      { id: 'req_sync_1', employeeId: emp.id, employeeCode: emp.code, branchId: 'br_1', type: 'bonus', unitType: 'fixed', unitValue: 100, amount: 100, date: '2026-12-02', status: 'approved', adminApproved: true, decisionRevision: 1 }
    ],
    adjustments: [
      { id: 'adj_bonus_req_sync_1', requestId: 'req_sync_1', employeeId: emp.id, type: 'bonus', amount: 100, status: 'approved', decisionRevision: 1 }
    ],
    _deletedIds: []
  };

  const opRes = await handleSyncPushRequestDecisionOp({
    opType: 'UPDATE_STATUS',
    opPayload: {
      request_id: 'req_sync_1',
      decision: 'update_attributes',
      status: 'approved',
      actor_role: 'owner',
      actor_name: 'المالك',
      additional_data: { unitType: 'fixed', unitValue: 250, amount: 250, reason: 'تعديل أوفلاين' }
    },
    storageKey: 'pharmacy-tracker-data',
    db: {
      query: async (sql) => sql.includes('FROM public.requests')
        ? { rows: [{ status: 'APPROVED', branch_id: 'br_1', payload: { ...liveSettings.requests[0] } }] }
        : { rows: [] }
    },
    redis: null,
    io: { emit: () => {} },
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => liveSettings,
    saveTargetedSlicesToStorage: async (opts) => {
      targetedCalls.push(opts);
      return { version: 55, updated_at: '2026-12-03T00:00:00.000Z', value: liveSettings };
    },
    getServerDecisionRevision: (it) => Number(it?.decisionRevision || 0),
    branch_id: 'br_1'
  });

  assert.equal(opRes.blocked, false);
  assert.equal(targetedCalls.length, 1);
  assert.equal(liveSettings.adjustments[0].amount, 250);
  assert.equal(targetedCalls[0].adjustmentSyncDelta.upserts[0].amount, 250);
});

test('flushTenantRequestBatches isolates queue writes by storage_key', async () => {
  const callsByTenant = [];
  const queue = [
    { key: 'tenant_a', request: { id: 'req_a1', type: 'bonus' }, notification: { id: 'n_a1' } },
    { key: 'tenant_b', request: { id: 'req_b1', type: 'bonus' }, notification: { id: 'n_b1' } }
  ];

  await flushTenantRequestBatches({
    queue,
    defaultKey: 'pharmacy-tracker-data',
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async (k) => ({ requests: [], notifications: [], _tenant: k }),
    saveTargetedSlicesToStorage: async (opts) => {
      callsByTenant.push(opts);
      return { version: 2 };
    }
  });

  assert.equal(queue.length, 0);
  assert.equal(callsByTenant.length, 2);
  assert.equal(callsByTenant[0].storageKey, 'tenant_a');
  assert.equal(callsByTenant[0].touchedSlicesMap.requests[0].id, 'req_a1');
  assert.equal(callsByTenant[1].storageKey, 'tenant_b');
  assert.equal(callsByTenant[1].touchedSlicesMap.requests[0].id, 'req_b1');
});

test('protectApprovedSideEffectsAgainstStaleClobber keeps higher-revision edited adjustments and tombstones flipped IDs', () => {
  const existing = {
    adjustments: [
      { id: 'adj_pen_req_1', requestId: 'req_1', type: 'deduction', amount: 276.92, unitType: 'days', unitValue: 2, status: 'approved', adminApproved: true, decisionRevision: 2 }
    ],
    _deletedIds: ['adj_bonus_req_1']
  };
  const staleIncoming = {
    adjustments: [
      { id: 'adj_pen_req_1', requestId: 'req_1', type: 'bonus', amount: 138.46, unitType: 'days', unitValue: 1, status: 'approved', adminApproved: true, decisionRevision: 1 },
      { id: 'adj_bonus_req_1', requestId: 'req_1', type: 'bonus', amount: 138.46, status: 'approved', decisionRevision: 1 }
    ],
    _deletedIds: []
  };

  protectApprovedSideEffectsAgainstStaleClobber(existing, staleIncoming);
  assert.equal(staleIncoming.adjustments.length, 1, 'Tombstoned adj_bonus_req_1 must not resurrect');
  assert.equal(staleIncoming.adjustments[0].amount, 276.92);
  assert.equal(staleIncoming.adjustments[0].type, 'deduction');
});
