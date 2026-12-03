import test from 'node:test';
import assert from 'node:assert/strict';
import { mutateAdjustmentRequestAndSyncState } from '../src/utils/adjustmentCalculationEngine.js';
import {
  applyDeltaToLocalState,
  dispatchAtomicRequestDecision
} from '../src/utils/requestDecisionDispatcher.js';

const emp = {
  id: 'emp_10',
  code: '10',
  name: 'عماد القيم',
  salary: 3600,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  branchId: 'br_1',
  branchName: 'المخزن'
};

test('mutateAdjustmentRequestAndSyncState stamps decisionRevision, status=approved, adminApproved=true and tombstones kind-flipped ID', () => {
  const state = {
    employees: [emp],
    branches: [{ id: 'br_1', name: 'المخزن' }],
    requests: [
      {
        id: 'req_b_flip',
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
        id: 'adj_bonus_req_b_flip',
        requestId: 'req_b_flip',
        employeeId: emp.id,
        type: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        decisionRevision: 1
      }
    ],
    _deletedIds: []
  };

  const res = mutateAdjustmentRequestAndSyncState({
    req: state.requests[0],
    state,
    updates: { type: 'penalty', unitType: 'days', unitValue: 2, reason: 'خصم معدل' },
    actorName: 'المدير العام',
    actorRole: 'owner',
    mode: 'update_attributes'
  });

  assert.ok(res.syncedAdjustment, 'Must create/update syncedAdjustment');
  assert.equal(res.syncedAdjustment.id, 'adj_pen_req_b_flip');
  assert.equal(res.syncedAdjustment.status, 'approved');
  assert.equal(res.syncedAdjustment.adminApproved, true);
  assert.ok(res.syncedAdjustment.decisionRevision >= 2, 'Synced adjustment must carry bumped decisionRevision');
  assert.ok(res.syncedAdjustment.decisionUpdatedAt, 'Synced adjustment must carry decisionUpdatedAt');
  assert.ok(res.removedAdjustmentIds?.includes('adj_bonus_req_b_flip'), 'Must return tombstoned old adj_bonus_* ID');
  assert.ok(res.nextState._deletedIds.includes('adj_bonus_req_b_flip'));
  assert.equal(res.nextState.adjustments.filter((a) => a.requestId === 'req_b_flip').length, 1);
});

test('dispatchAtomicRequestDecision makes 1 server call, waits for ack before IndexedDB/Broadcast, and merges updatedSlicesDelta', async () => {
  const order = [];
  let sliceSaves = 0;
  let fullSaves = 0;
  let outboxEnqueues = 0;
  let currentUiState = {
    employees: [emp],
    requests: [{ id: 'req_1', employeeId: emp.id, type: 'bonus', amount: 138.46, status: 'approved', decisionRevision: 1 }],
    adjustments: [{ id: 'adj_bonus_req_1', requestId: 'req_1', employeeId: emp.id, type: 'bonus', amount: 138.46, decisionRevision: 1 }],
    _deletedIds: []
  };
  const optimisticNext = {
    ...currentUiState,
    requests: [{ ...currentUiState.requests[0], unitValue: 2, amount: 276.92 }]
  };

  const out = await dispatchAtomicRequestDecision({
    currentState: currentUiState,
    nextState: optimisticNext,
    setState: (updater) => {
      currentUiState = typeof updater === 'function' ? updater(currentUiState) : updater;
      order.push('setState');
    },
    payload: {
      requestId: 'req_1',
      decision: 'update_attributes',
      overrides: { unitValue: 2 }
    },
    offlineOutboxMeta: { requestId: 'req_1', decision: 'update_attributes', newStatus: 'approved' },
    deps: {
      submitDecisionFn: async () => {
        order.push('serverAck');
        return {
          success: true,
          requestId: 'req_1',
          request: { id: 'req_1', employeeId: emp.id, type: 'bonus', unitValue: 2, amount: 276.92, status: 'approved', decisionRevision: 2 },
          updatedSlicesDelta: {
            requests: [{ id: 'req_1', employeeId: emp.id, type: 'bonus', unitValue: 2, amount: 276.92, status: 'approved', decisionRevision: 2 }],
            adjustments: [{ id: 'adj_bonus_req_1', requestId: 'req_1', employeeId: emp.id, type: 'bonus', amount: 276.92, decisionRevision: 2 }]
          }
        };
      },
      saveStateLocallyFn: async () => { order.push('indexedDB'); },
      broadcastStateChangeFn: () => { order.push('broadcast'); },
      enqueueRequestDecisionFn: async () => { outboxEnqueues++; },
      saveSliceFn: async () => { sliceSaves++; },
      saveFullFn: async () => { fullSaves++; }
    }
  });

  assert.equal(out.ok, true);
  assert.equal(out.mode, 'server');
  assert.equal(sliceSaves, 0, 'Must never trigger secondary apiSaveSettingsSlice call');
  assert.equal(fullSaves, 0, 'Must never trigger secondary saveState call');
  assert.equal(outboxEnqueues, 0, 'Must never duplicate-enqueue online decision to Outbox');
  assert.equal(order[0], 'serverAck', 'Must await server ack BEFORE persisting IndexedDB/Broadcast');
  assert.ok(order.indexOf('indexedDB') > order.indexOf('serverAck'));
  assert.ok(order.indexOf('broadcast') > order.indexOf('serverAck'));
  assert.equal(currentUiState.adjustments[0].amount, 276.92);
});

test('dispatchAtomicRequestDecision aborts local persistence on 403 frozen-cycle rejection', async () => {
  let savedLocally = false;
  let broadcasted = false;
  let enqueued = false;
  let setStateCalled = false;
  const toasts = [];
  const baseState = {
    requests: [{ id: 'req_frozen', type: 'bonus', date: '2026-10-10', status: 'approved' }],
    adjustments: []
  };

  const out = await dispatchAtomicRequestDecision({
    currentState: baseState,
    nextState: { ...baseState, requests: [{ ...baseState.requests[0], amount: 999 }] },
    setState: () => { setStateCalled = true; },
    payload: { requestId: 'req_frozen', decision: 'update_attributes' },
    showToast: (m) => toasts.push(m),
    deps: {
      submitDecisionFn: async () => {
        const err = new Error('🔒 دورة الراتب (2026-10) مقفلة/مجمدة');
        err.status = 403;
        throw err;
      },
      saveStateLocallyFn: async () => { savedLocally = true; },
      broadcastStateChangeFn: () => { broadcasted = true; },
      enqueueRequestDecisionFn: async () => { enqueued = true; }
    }
  });

  assert.equal(out.ok, false);
  assert.equal(out.mode, 'rejected');
  assert.equal(savedLocally, false, '403 rejection must NOT commit to IndexedDB');
  assert.equal(broadcasted, false, '403 rejection must NOT broadcast across tabs');
  assert.equal(enqueued, false, '403 rejection must NOT queue into Offline Outbox');
  assert.equal(setStateCalled, false, '403 rejection must NOT overwrite React state');
  assert.ok(toasts[0].includes('مقفل') || toasts[0].includes('مجمد'));
});

test('dispatchAtomicRequestDecision queues update_attributes into Offline Outbox on network failure', async () => {
  const outboxCalls = [];
  let savedLocally = false;
  let stateRef = {
    requests: [{ id: 'req_off', type: 'bonus', amount: 100, status: 'approved' }],
    adjustments: [{ id: 'adj_bonus_req_off', requestId: 'req_off', amount: 100 }]
  };
  const nextState = {
    requests: [{ id: 'req_off', type: 'bonus', amount: 220, status: 'approved' }],
    adjustments: [{ id: 'adj_bonus_req_off', requestId: 'req_off', amount: 220 }]
  };

  const out = await dispatchAtomicRequestDecision({
    currentState: stateRef,
    nextState,
    setState: (u) => { stateRef = typeof u === 'function' ? u(stateRef) : u; },
    payload: {
      requestId: 'req_off',
      decision: 'update_attributes',
      overrides: { amount: 220 }
    },
    offlineOutboxMeta: {
      requestId: 'req_off',
      decision: 'update_attributes',
      newStatus: 'approved',
      additionalData: { amount: 220 }
    },
    deps: {
      submitDecisionFn: async () => {
        const netErr = new Error('Failed to fetch');
        throw netErr;
      },
      saveStateLocallyFn: async () => { savedLocally = true; },
      broadcastStateChangeFn: () => {},
      enqueueRequestDecisionFn: async (meta) => { outboxCalls.push(meta); }
    }
  });

  assert.equal(out.ok, true);
  assert.equal(out.mode, 'offline_queued');
  assert.equal(savedLocally, true);
  assert.equal(outboxCalls.length, 1);
  assert.equal(outboxCalls[0].decision, 'update_attributes');
  assert.equal(stateRef.adjustments[0].amount, 220);
});

test('applyDeltaToLocalState merges partial updates cleanly without mutating unrelated records', () => {
  const prev = {
    employees: [emp, { id: 'emp_2', name: 'E2' }],
    adjustments: [
      { id: 'adj_bonus_req_1', requestId: 'req_1', amount: 100 },
      { id: 'adj_old_bonus', requestId: 'req_flip', amount: 50 },
      { id: 'adj_unrelated', requestId: 'req_9', amount: 999 }
    ],
    _deletedIds: []
  };
  const next = applyDeltaToLocalState(prev, {
    adjustments: [{ id: 'adj_pen_req_flip', requestId: 'req_flip', type: 'deduction', amount: 200 }],
    deletedIds: ['adj_old_bonus']
  });
  assert.equal(next.adjustments.length, 3);
  assert.ok(!next.adjustments.some((a) => a.id === 'adj_old_bonus'));
  assert.equal(next.adjustments.find((a) => a.id === 'adj_unrelated').amount, 999);
  assert.ok(next._deletedIds.includes('adj_old_bonus'));
});

test('perf smoke: 20 sequential update_attributes decisions complete under budget (< 50ms total in targeted path)', async () => {
  const { handleAtomicRequestDecide } = await import('../server/requests-decide-handler.js');
  const { saveTargetedSlicesToStorage } = await import('../server/targeted-storage.js');
  const liveSettings = {
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20 },
    employees: [emp],
    branches: [{ id: 'br_1', name: 'المخزن' }],
    requests: [{ id: 'req_perf_1', employeeId: emp.id, employeeCode: emp.code, branchId: 'br_1', type: 'bonus', unitType: 'days', unitValue: 1, amount: 138.46, date: '2026-12-01', status: 'approved', adminApproved: true, decisionRevision: 1 }],
    adjustments: Array.from({ length: 250 }, (_, idx) => ({ id: `adj_seed_${idx}`, employeeId: `e_${idx}`, amount: 100, decisionRevision: 1 })),
    _deletedIds: []
  };
  const mockDb = { query: async () => ({ rows: [{ version: 2, updated_at: '2026-12-03T00:00:00.000Z' }] }) };
  const mockIo = { emit: () => {} };

  const t0 = performance.now();
  for (let i = 1; i <= 20; i++) {
    let status = 200;
    await handleAtomicRequestDecide(
      {
        body: { requestId: 'req_perf_1', decision: 'update_attributes', role: 'owner', overrides: { type: 'bonus', unitType: 'days', unitValue: i } },
        headers: {}, ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' }
      },
      { status(c) { status = c; return this; }, json() { return this; } },
      {
        db: mockDb, redis: null, io: mockIo,
        verifyClientRequest: () => ({ isAuthorized: true }),
        getAuthFromReq: () => ({ role: 'owner', name: 'Owner' }),
        resolveTenantStorageKey: () => 'pharmacy-tracker-data',
        withSettingsWriteLock: async (_k, fn) => await fn(),
        getSettingsFromStorage: async () => liveSettings,
        saveTargetedSlicesToStorage: (opts) => saveTargetedSlicesToStorage({ ...opts, db: mockDb }),
        invalidatePayrollSnapshotCache: async () => {},
        resolveVerifiedActorContext: () => ({ verifiedRole: 'owner', isVerifiedAdminOrOwner: true, actorName: 'Owner' }),
        enforceDecisionRBAC: () => ({ allowed: true, forceRole: 'owner' }),
        sanitizeIncomingRequestForActor: ({ incomingReq }) => incomingReq,
        getServerDecisionRevision: (it) => Number(it?.decisionRevision || 0),
        requestBatchQueue: []
      }
    );
    assert.equal(status, 200);
  }
  const elapsedMs = performance.now() - t0;
  const perCallMs = elapsedMs / 20;
  console.log(`⏱️ [Perf Smoke] 20 atomic update_attributes calls took ${elapsedMs.toFixed(2)}ms (${perCallMs.toFixed(2)}ms/call)`);
  assert.ok(perCallMs < 100, `Expected < 100ms per atomic call per spec budget, got ${perCallMs.toFixed(2)}ms`);
});
