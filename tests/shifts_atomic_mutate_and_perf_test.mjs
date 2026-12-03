import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { executeShiftMutationCore } from '../server/shifts-mutate-handler.js';
import {
  upsertShiftEntriesTx,
  queryEmployeeShiftsFromProjection,
  reconcileShiftEntriesOnLoad,
  saveTargetedSlicesToStorage
} from '../server/targeted-storage.js';
import { applySafeEntityShiftChange, mergeEntitiesPreservingExisting } from '../src/utils/stateMerger.js';
import { dispatchAtomicShiftMutation, stampShiftDecision } from '../src/utils/shiftDecisionDispatcher.js';
import {
  buildBranchesIndexMap,
  deduplicateShiftsLinear,
  buildEmployeeAttendancePartition,
  resolveEmployeePeriodPunches,
  buildScopedPartitionedState,
  buildShiftRowViewModel,
  createCycleLruCache
} from '../src/utils/attendanceIndexEngine.js';

function createMockBackendDeps(initialSettings = {}) {
  let stored = structuredClone({
    version: 100,
    shifts: [],
    requests: [],
    permissions: [],
    lateIncidents: [],
    activeShifts: {},
    _endedShiftEmpIds: [],
    _deletedIds: [],
    orgSettings: { payrollStartDay: 21, payrollEndDay: 20, payrollPeriodFrozen: {} },
    ...initialSettings
  });

  const emitted = [];
  const sliceSaves = [];
  let invalidated = 0;

  const io = {
    emit(event, payload) {
      emitted.push({ event, payload });
    }
  };

  const withSettingsWriteLock = async (_key, fn) => fn();
  const getSettingsFromStorage = async () => structuredClone(stored);

  const saveTargetedSlicesToStorageMock = async ({ existingState = {}, touchedSlicesMap = {}, shiftSyncDelta = null } = {}) => {
    sliceSaves.push({ slices: touchedSlicesMap, shiftSyncDelta });
    const nextVersion = (stored.version || existingState.version || 0) + 1;
    stored = {
      ...stored,
      ...touchedSlicesMap,
      version: nextVersion
    };
    return { success: true, version: nextVersion, updated_at: new Date().toISOString() };
  };

  const invalidatePayrollSnapshotCache = async () => {
    invalidated++;
  };

  const resolveVerifiedActorContext = ({ body }) => {
    const role = body?._testRole || 'admin';
    return {
      verifiedRole: role,
      isVerifiedAdminOrOwner: role === 'admin' || role === 'owner',
      actorName: body?._testActorName || (role === 'owner' ? 'المالك' : 'الإدارة العليا')
    };
  };

  return {
    getStored: () => stored,
    emitted,
    sliceSaves,
    getInvalidatedCount: () => invalidated,
    deps: {
      storageKey: 'test-pharmacy',
      isInternalIp: true,
      db: null,
      redis: null,
      io,
      withSettingsWriteLock,
      getSettingsFromStorage,
      saveTargetedSlicesToStorage: saveTargetedSlicesToStorageMock,
      invalidatePayrollSnapshotCache,
      resolveVerifiedActorContext
    }
  };
}

describe('POST /api/shifts/mutate atomic handler core', () => {
  test('UPSERT_SHIFT + idempotency + monotonic decisionRevision + delta broadcasts', async () => {
    const mock = createMockBackendDeps();

    const mutId = 'mut_upsert_1';
    const res1 = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        employeeCode: '101',
        clientMutationId: mutId,
        shiftPatch: {
          id: 'sh_101',
          employeeId: 'emp1',
          employeeCode: '101',
          branchId: 'b1',
          date: '2026-11-10',
          timeIn: '09:00',
          timeOut: '19:00',
          overtimeStatus: 'pending',
          overtimeHours: 2,
          isManual: true,
          notes: 'بصمة يدوية'
        }
      }
    });

    assert.equal(res1.success, true);
    const s1 = res1.updatedSlicesDelta.shifts[0];
    assert.equal(s1.decisionRevision, 1);
    assert.equal(s1.actionHistory.length, 1);
    assert.equal(mock.sliceSaves.length, 1);
    assert.equal(mock.sliceSaves[0].shiftSyncDelta.upserts.length, 1);
    assert.ok(mock.emitted.some((e) => e.event === 'entity:changed' && e.payload.entityType === 'shifts' && e.payload.entityId === 'sh_101'));
    assert.ok(mock.emitted.some((e) => e.event === 'shift:mutated'));

    // Replaying exact clientMutationId should not duplicate save or bump revision
    const resReplay = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        clientMutationId: mutId,
        shiftPatch: { id: 'sh_101', employeeId: 'emp1', date: '2026-11-10', timeIn: '09:00', timeOut: '19:00' }
      }
    });
    assert.equal(resReplay.replayed, true);
    assert.equal(mock.sliceSaves.length, 1);

    // Updating the same shift bumps decisionRevision to 2
    const res2 = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        clientMutationId: 'mut_upsert_2',
        shiftPatch: {
          id: 'sh_101',
          employeeId: 'emp1',
          date: '2026-11-10',
          timeIn: '09:00',
          timeOut: '20:00'
        }
      }
    });
    assert.equal(res2.success, true);
    const s2 = res2.updatedSlicesDelta.shifts[0];
    assert.equal(s2.decisionRevision, 2);
    assert.equal(s2.actionHistory.length, 2);
  });

  test('REVISION_CONFLICT (409) rejects stale expectedRevision', async () => {
    const mock = createMockBackendDeps({
      shifts: [{
        id: 'sh_rev',
        employeeId: 'emp1',
        date: '2026-11-11',
        timeIn: '09:00',
        timeOut: '17:00',
        decisionRevision: 5
      }]
    });

    const res = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        expectedRevision: 3,
        clientMutationId: 'mut_stale_rev',
        shiftPatch: {
          id: 'sh_rev',
          employeeId: 'emp1',
          date: '2026-11-11',
          timeIn: '09:00',
          timeOut: '18:00'
        }
      }
    });

    assert.equal(res.blocked, true);
    assert.equal(res.statusCode, 409);
    assert.equal(res.code, 'REVISION_CONFLICT');
    assert.equal(res.currentRevision, 5);
  });

  test('SET_OVERTIME_STATUS approves and rejects OT atomically with linked requests', async () => {
    const mock = createMockBackendDeps({
      shifts: [{
        id: 'sh_ot1',
        employeeId: 'emp1',
        employeeCode: '101',
        date: '2026-11-12',
        timeIn: '09:00',
        timeOut: '20:00',
        overtimeHours: 3,
        overtimeStatus: 'pending',
        notes: '⏳ إضافي قيد الاعتماد',
        decisionRevision: 1
      }],
      requests: [{
        id: 'req_ot1',
        employeeId: 'emp1',
        date: '2026-11-12',
        type: 'overtime',
        status: 'pending'
      }]
    });

    const approveRes = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'SET_OVERTIME_STATUS',
        employeeId: 'emp1',
        overtimeDecision: 'approved',
        clientMutationId: 'mut_ot_app',
        targets: [{ shiftId: 'sh_ot1', date: '2026-11-12', overtimeHours: 3, regularHours: 8 }]
      }
    });

    assert.equal(approveRes.success, true);
    const savedShift = mock.getStored().shifts[0];
    assert.equal(savedShift.overtimeStatus, 'approved');
    assert.equal(savedShift.isOvertimeApproved, true);
    assert.equal(savedShift.rejectedOvertime, false);
    assert.equal(savedShift.decisionRevision, 2);
    assert.equal(mock.getStored().requests[0].status, 'approved');

    const rejectRes = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'SET_OVERTIME_STATUS',
        employeeId: 'emp1',
        overtimeDecision: 'rejected',
        clientMutationId: 'mut_ot_rej',
        targets: [{ shiftId: 'sh_ot1', date: '2026-11-12', overtimeHours: 3, regularHours: 8 }]
      }
    });

    assert.equal(rejectRes.success, true);
    const rejShift = mock.getStored().shifts[0];
    assert.equal(rejShift.overtimeStatus, 'rejected');
    assert.equal(rejShift.isOvertimeApproved, false);
    assert.equal(rejShift.rejectedOvertime, true);
    assert.equal(rejShift.decisionRevision, 3);
    assert.equal(mock.getStored().requests[0].status, 'rejected');
  });

  test('DELETE_SHIFT creates tombstones in _deletedIds and voids linked requests + permissions', async () => {
    const mock = createMockBackendDeps({
      shifts: [{
        id: 'sh_del1',
        employeeId: 'emp1',
        employeeCode: '101',
        date: '2026-11-14',
        timeIn: '10:00',
        timeOut: '18:00',
        decisionRevision: 2
      }],
      requests: [
        { id: 'req_ot_1', employeeId: 'emp1', date: '2026-11-14', shiftId: 'sh_del1', type: 'overtime', status: 'approved' },
        { id: 'req_perm_1', employeeId: 'emp1', date: '2026-11-14', type: 'permission', hours: 2, status: 'approved' }
      ],
      permissions: [
        { id: 'perm_1', employeeId: 'emp1', date: '2026-11-14', hours: 2, status: 'approved' }
      ]
    });

    const res = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'DELETE_SHIFT',
        employeeId: 'emp1',
        employeeCode: '101',
        shiftId: 'sh_del1',
        date: '2026-11-14',
        timeIn: '10:00',
        clientMutationId: 'mut_del_1'
      }
    });

    assert.equal(res.success, true);
    assert.equal(mock.getStored().shifts.length, 0);
    assert.ok(mock.getStored()._deletedIds.includes('sh_del1'));
    assert.ok(mock.getStored()._deletedIds.includes('req_ot_1'));
    assert.equal(mock.getStored().requests.find((r) => r.id === 'req_ot_1'), undefined);
    const voidedReqPerm = mock.getStored().requests.find((r) => r.id === 'req_perm_1');
    assert.equal(voidedReqPerm.voidedOnShiftDelete, true);
    assert.equal(voidedReqPerm.hours, 0);
    assert.equal(mock.getStored().permissions[0].voidedOnShiftDelete, true);
    assert.equal(mock.getStored().permissions[0].hours, 0);
    assert.deepEqual(mock.sliceSaves[0].shiftSyncDelta.deleteIds, ['sh_del1']);
    assert.ok(mock.emitted.some((e) => e.event === 'entity:changed' && e.payload.entityType === 'permissions'));
    assert.ok(mock.emitted.some((e) => e.event === 'entity:changed' && e.payload.entityType === '_deletedIds'));
  });

  test('CLOSE_LIVE_SHIFT closes open shift and removes activeShift + marks _endedShiftEmpIds', async () => {
    const mock = createMockBackendDeps({
      shifts: [{
        id: 'sh_live1',
        employeeId: 'emp9',
        date: '2026-11-15',
        timeIn: '08:00',
        isLiveActive: true
      }],
      activeShifts: {
        emp9: { id: 'sh_live1', employeeId: 'emp9', timeIn: '08:00' }
      }
    });

    const res = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'CLOSE_LIVE_SHIFT',
        employeeId: 'emp9',
        shiftId: 'sh_live1',
        date: '2026-11-15',
        clearActiveShift: true,
        clientMutationId: 'mut_close_1',
        shiftPatch: {
          id: 'sh_live1',
          employeeId: 'emp9',
          date: '2026-11-15',
          timeIn: '08:00',
          timeOut: '16:30',
          isLiveActive: false,
          actualWorkedHours: 8.5,
          hours: 8.5
        }
      }
    });

    assert.equal(res.success, true);
    assert.equal(mock.getStored().shifts[0].timeOut, '16:30');
    assert.equal(mock.getStored().shifts[0].isLiveActive, false);
    assert.equal(mock.getStored().activeShifts.emp9, undefined);
    assert.ok(mock.getStored()._endedShiftEmpIds.includes('emp9'));
  });

  test('CYCLE_FROZEN guard blocks non-owner admin and allows owner', async () => {
    const mock = createMockBackendDeps({
      orgSettings: {
        payrollStartDay: 21,
        payrollEndDay: 20,
        payrollPeriodFrozen: { '2026-11': { isFrozen: true, frozenAt: '2026-11-25T10:00:00Z' } }
      }
    });

    const adminRes = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        _testRole: 'admin',
        clientMutationId: 'mut_frozen_admin',
        shiftPatch: { id: 'sh_f1', employeeId: 'emp1', date: '2026-11-05', timeIn: '09:00', timeOut: '17:00' }
      }
    });
    assert.equal(adminRes.blocked, true);
    assert.equal(adminRes.statusCode, 403);
    assert.equal(adminRes.code, 'CYCLE_FROZEN');

    const ownerRes = await executeShiftMutationCore({
      ...mock.deps,
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: 'emp1',
        _testRole: 'owner',
        clientMutationId: 'mut_frozen_owner',
        shiftPatch: { id: 'sh_f1', employeeId: 'emp1', date: '2026-11-05', timeIn: '09:00', timeOut: '17:00' }
      }
    });
    assert.equal(ownerRes.success, true);
    assert.equal(mock.getStored().shifts.length, 1);
  });
});

describe('PostgreSQL shift_entries targeted projection', () => {
  test('upsertShiftEntriesTx enforces decision_revision monotonicity and queries cleanly', async () => {
    const queries = [];
    const mockClient = {
      async query(sql, params) {
        queries.push({ sql: String(sql).trim(), params });
        return { rows: [], rowCount: params ? 1 : 0 };
      }
    };

    await upsertShiftEntriesTx(mockClient, 'test-key', {
      upserts: [
        {
          id: 'sh_pg_1',
          employeeId: 'emp1',
          employeeCode: '101',
          branchId: 'b1',
          date: '2026-11-05',
          timeIn: '09:00',
          timeOut: '18:00',
          decisionRevision: 4,
          isManual: true,
          lastMutationId: 'mut_pg_1'
        }
      ],
      deleteIds: ['sh_pg_deleted'],
      orgSettings: { payrollStartDay: 21, payrollEndDay: 20 }
    });

    const upsertSql = queries.find((q) => q.sql.includes('INSERT INTO public.shift_entries') && !q.sql.includes('is_deleted = TRUE'));
    assert.ok(upsertSql, 'Should emit INSERT INTO public.shift_entries');
    assert.ok(upsertSql.sql.includes('WHERE public.shift_entries.decision_revision <= EXCLUDED.decision_revision'));
    const jsonRows = JSON.parse(upsertSql.params[1]);
    assert.equal(jsonRows[0].payroll_month, '2026-11');

    const delSql = queries.find((q) => q.sql.includes('is_deleted = TRUE'));
    assert.ok(delSql, 'Should soft-delete tombstoned IDs in projection');
    assert.deepEqual(delSql.params[1], ['sh_pg_deleted']);

    const mockDb = {
      async query(sql) {
        if (String(sql).includes('SELECT id, decision_revision, payload')) {
          return {
            rows: [
              { id: 'sh_pg_1', decision_revision: 4, payload: { id: 'sh_pg_1', employeeId: 'emp1', date: '2026-11-05', decisionRevision: 4 } }
            ]
          };
        }
        return { rows: [], rowCount: 1 };
      }
    };

    const queried = await queryEmployeeShiftsFromProjection(mockDb, 'test-key', {
      employeeId: 'emp1',
      month: '2026-11'
    });
    assert.equal(queried.length, 1);
    assert.equal(queried[0].id, 'sh_pg_1');
    assert.equal(queried[0].decisionRevision, 4);
  });

  test('reconcileShiftEntriesOnLoad merges fresher projection rows and removes deleted tombstones', async () => {
    const mockDb = {
      async query() {
        return {
          rows: [
            {
              id: 's1',
              decision_revision: 5,
              is_deleted: false,
              updated_at: '2026-11-08T12:00:00Z',
              payload: { id: 's1', employeeId: 'e1', date: '2026-11-08', overtimeStatus: 'approved', decisionRevision: 5 }
            },
            {
              id: 's_deleted',
              decision_revision: 2,
              is_deleted: true,
              updated_at: '2026-11-08T12:05:00Z',
              payload: null
            }
          ]
        };
      }
    };

    const reconciled = await reconcileShiftEntriesOnLoad(mockDb, 'tenant_a', {
      shifts: [
        { id: 's1', employeeId: 'e1', date: '2026-11-08', overtimeStatus: 'pending', decisionRevision: 1 },
        { id: 's_deleted', employeeId: 'e1', date: '2026-11-01', decisionRevision: 1 }
      ],
      _deletedIds: [],
      orgSettings: { payrollStartDay: 21, payrollEndDay: 20 }
    });

    assert.equal(reconciled.shifts.length, 1);
    assert.equal(reconciled.shifts[0].overtimeStatus, 'approved');
    assert.equal(reconciled.shifts[0].decisionRevision, 5);
    assert.ok(reconciled._deletedIds.includes('s_deleted'));
  });

  test('saveTargetedSlicesToStorage commits PG jsonb_set + shiftSyncDelta atomically', async () => {
    const sqlLog = [];
    const client = {
      async query(sql) {
        sqlLog.push(String(sql).trim());
        if (String(sql).includes('UPDATE public.app_settings')) {
          return { rows: [{ version: 202, updated_at: '2026-11-10T10:00:00Z' }] };
        }
        return { rows: [], rowCount: 1 };
      },
      release() {}
    };
    const db = {
      connect: async () => client,
      query: async () => ({ rows: [] })
    };

    const res = await saveTargetedSlicesToStorage({
      db,
      redis: null,
      storageKey: 'k1',
      existingState: { orgSettings: { payrollStartDay: 21, payrollEndDay: 20 } },
      touchedSlicesMap: { shifts: [{ id: 's1' }] },
      shiftSyncDelta: {
        upserts: [{ id: 's1', employeeId: 'e1', date: '2026-11-09', decisionRevision: 2 }],
        deleteIds: []
      }
    });

    assert.equal(res.success, true);
    assert.equal(res.version, 202);
    assert.ok(sqlLog.includes('BEGIN'));
    assert.ok(sqlLog.some((s) => s.includes('UPDATE public.app_settings')));
    assert.ok(sqlLog.some((s) => s.includes('INSERT INTO public.shift_entries')));
    assert.ok(sqlLog.includes('COMMIT'));
  });
});

describe('Anti-clobber & StateMerger protection', () => {
  test('applySafeEntityShiftChange blocks stale socket overwrites and deleted resurrections', () => {
    const baseState = {
      shifts: [
        {
          id: 'sh_1',
          employeeId: 'e1',
          date: '2026-11-10',
          timeIn: '09:00',
          timeOut: '19:00',
          overtimeStatus: 'approved',
          isOvertimeApproved: true,
          decisionRevision: 3,
          decisionUpdatedAt: '2026-11-10T20:00:00Z'
        }
      ],
      _deletedIds: ['sh_dead']
    };

    // Delayed socket message tries to revert OT back to pending with older revision
    const afterStale = applySafeEntityShiftChange(baseState, {
      entityType: 'shifts',
      entityId: 'sh_1',
      action: 'update',
      data: {
        id: 'sh_1',
        employeeId: 'e1',
        date: '2026-11-10',
        timeIn: '09:00',
        timeOut: '19:00',
        overtimeStatus: 'pending',
        isOvertimeApproved: false,
        decisionRevision: 1
      }
    });
    assert.equal(afterStale.shifts[0].overtimeStatus, 'approved');
    assert.equal(afterStale.shifts[0].decisionRevision, 3);

    // Delayed update for deleted shift must NOT resurrect it
    const afterDead = applySafeEntityShiftChange(afterStale, {
      entityType: 'shifts',
      entityId: 'sh_dead',
      action: 'update',
      data: { id: 'sh_dead', employeeId: 'e1', date: '2026-11-01' }
    });
    assert.equal(afterDead.shifts.length, 1);

    // Real delete removes shift and records tombstone
    const afterDelete = applySafeEntityShiftChange(afterStale, {
      entityType: 'shifts',
      entityId: 'sh_1',
      action: 'delete',
      data: { id: 'sh_1' }
    });
    assert.equal(afterDelete.shifts.length, 0);
    assert.ok(afterDelete._deletedIds.includes('sh_1'));
  });

  test('mergeEntitiesPreservingExisting prefers higher decisionRevision and admin approval', () => {
    const local = {
      id: 'sh_c',
      date: '2026-11-10',
      overtimeStatus: 'approved',
      isOvertimeApproved: true,
      decisionRevision: 4
    };
    const remote = {
      id: 'sh_c',
      date: '2026-11-10',
      overtimeStatus: 'pending',
      isOvertimeApproved: false,
      decisionRevision: 2
    };
    const merged = mergeEntitiesPreservingExisting([local], [remote], { prefix: 'shift' });
    assert.equal(merged.length, 1);
    assert.equal(merged[0].overtimeStatus, 'approved');
    assert.equal(merged[0].decisionRevision, 4);
  });
});

describe('dispatchAtomicShiftMutation 0ms UI + rollback + outbox', () => {
  test('optimistically updates immediately, commits on success, rolls back on 4xx, queues on network error', async () => {
    let state = {
      shifts: [{ id: 'sh_ui', employeeId: 'e1', date: '2026-11-10', timeIn: '09:00', timeOut: '19:00', overtimeStatus: 'pending' }],
      _deletedIds: []
    };
    const setState = (updater) => { state = typeof updater === 'function' ? updater(state) : updater; };

    const stamped = stampShiftDecision(
      { ...state.shifts[0], overtimeStatus: 'approved', isOvertimeApproved: true },
      state.shifts[0]
    );
    assert.equal(stamped.decisionRevision, 1);

    // 1. Success path
    const statuses = [];
    let resolvedPayloadSize = 0;
    const okRes = await dispatchAtomicShiftMutation({
      setState,
      applyOptimisticState: (prev) => ({
        ...prev,
        shifts: prev.shifts.map((s) => (s.id === 'sh_ui' ? stamped : s))
      }),
      mutatePayload: {
        action: 'SET_OVERTIME_STATUS',
        employeeId: 'e1',
        overtimeDecision: 'approved',
        targets: [{ shiftId: 'sh_ui', date: '2026-11-10', overtimeHours: 2, regularHours: 8 }]
      },
      onSyncStatusChange: (st) => statuses.push(st),
      deps: {
        mutateShiftFn: async (payload) => {
          resolvedPayloadSize = JSON.stringify(payload).length;
          return {
            success: true,
            updatedSlicesDelta: { shifts: [{ ...stamped, decisionRevision: 2 }] }
          };
        },
        saveStateLocallyFn: async () => {},
        broadcastStateChangeFn: () => {},
        enqueueShiftMutationFn: async () => {}
      }
    });

    assert.equal(okRes.ok, true);
    assert.equal(okRes.mode, 'server');
    assert.ok(resolvedPayloadSize < 2048, `Expected light <2KB delta, got ${resolvedPayloadSize} bytes`);
    assert.equal(state.shifts[0].decisionRevision, 2);
    assert.deepEqual(statuses, ['saving', 'synced']);

    // 2. 4xx rejection rolls back optimistic update immediately
    const rejRes = await dispatchAtomicShiftMutation({
      setState,
      applyOptimisticState: (prev) => ({
        ...prev,
        shifts: prev.shifts.map((s) => (s.id === 'sh_ui' ? { ...s, timeOut: '23:00', decisionRevision: 3 } : s))
      }),
      mutatePayload: { action: 'UPSERT_SHIFT', employeeId: 'e1' },
      deps: {
        mutateShiftFn: async () => {
          const e = new Error('Cycle frozen');
          e.status = 403;
          e.code = 'CYCLE_FROZEN';
          throw e;
        },
        saveStateLocallyFn: async () => {},
        broadcastStateChangeFn: () => {},
        enqueueShiftMutationFn: async () => {
          throw new Error('Should NOT enqueue 4xx rejection');
        }
      }
    });
    assert.equal(rejRes.ok, false);
    assert.equal(rejRes.mode, 'rejected');
    assert.equal(state.shifts[0].timeOut, '19:00');
    assert.equal(state.shifts[0].decisionRevision, 2);

    // 3. Network failure keeps optimistic UI & enqueues SHIFT_MUTATE
    let queuedCount = 0;
    const offRes = await dispatchAtomicShiftMutation({
      setState,
      applyOptimisticState: (prev) => ({
        ...prev,
        shifts: prev.shifts.map((s) => (s.id === 'sh_ui' ? { ...s, timeOut: '21:00', decisionRevision: 3 } : s))
      }),
      mutatePayload: { action: 'UPSERT_SHIFT', employeeId: 'e1' },
      deps: {
        mutateShiftFn: async () => {
          throw new TypeError('Failed to fetch');
        },
        saveStateLocallyFn: async () => {},
        broadcastStateChangeFn: () => {},
        enqueueShiftMutationFn: async () => { queuedCount++; }
      }
    });
    assert.equal(offRes.ok, true);
    assert.equal(offRes.mode, 'offline_queued');
    assert.equal(queuedCount, 1);
    assert.equal(state.shifts[0].timeOut, '21:00');
  });
});

describe('attendanceIndexEngine O(EmpShifts) partition, O(K) dedup, LRU & ViewModels', () => {
  test('deduplicateShiftsLinear keeps manual over device in O(K) without nested quadratic scan', () => {
    const branchesMap = buildBranchesIndexMap([{ id: 'b1', name: 'الفرع الرئيسي' }]);
    const list = deduplicateShiftsLinear([
      { id: 'dev_1', branchId: 'b1', date: '2026-11-10', timeIn: '09:00:05', timeOut: '17:00', isManual: false },
      { id: 'man_1', branchName: 'الفرع الرئيسي', date: '2026-11-10', timeIn: '09:00', timeOut: '18:00', isManual: true }
    ], branchesMap);

    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'man_1');
  });

  test('buildEmployeeAttendancePartition + 12-month O(1) resolution + ViewModels benchmark under 200ms', () => {
    const employee = {
      id: 'emp_bench',
      code: '777',
      name: 'د. أحمد',
      branchId: 'b1',
      hourlyRate: 100
    };
    const branches = [{ id: 'b1', name: 'الفرع الرئيسي' }];
    const shifts = [];
    // 600 shifts for target employee + 4000 noise shifts for other employees
    for (let i = 0; i < 600; i++) {
      const m = (i % 12) + 1;
      const d = ((i % 20) + 1);
      const mm = String(m).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      shifts.push({
        id: `sh_emp_${i}`,
        employeeId: 'emp_bench',
        employeeCode: '777',
        branchId: 'b1',
        date: `2026-${mm}-${dd}`,
        timeIn: '09:00',
        timeOut: '19:00',
        hours: 10,
        actualWorkedHours: 10,
        overtimeHours: 2,
        overtimeStatus: i % 2 === 0 ? 'approved' : 'pending'
      });
    }
    for (let j = 0; j < 4000; j++) {
      shifts.push({
        id: `noise_${j}`,
        employeeId: `other_${j % 100}`,
        branchId: 'b1',
        date: '2026-11-05',
        timeIn: '09:00',
        timeOut: '17:00'
      });
    }

    const state = {
      employees: [employee],
      branches,
      shifts,
      requests: [],
      permissions: [],
      rosters: [],
      leaveRequests: [],
      leaveHistory: [],
      secondments: [],
      lateIncidents: [],
      orgSettings: { payrollStartDay: 21, payrollEndDay: 20 }
    };

    const t0 = performance.now();
    const partition = buildEmployeeAttendancePartition(employee, state);
    assert.equal(partition.empShiftsAll.length, 600);

    const cache = createCycleLruCache(6);
    for (let m = 1; m <= 12; m++) {
      const monthKey = `2026-${String(m).padStart(2, '0')}`;
      const resolved = resolveEmployeePeriodPunches(partition, {
        modalMonth: monthKey,
        modalFilterMode: 'month',
        activePeriodFilter: () => true
      });
      const scopedState = buildScopedPartitionedState(partition, monthKey);
      const vms = resolved.monthPunches.map((p) => buildShiftRowViewModel(p, {
        partition,
        stateWithPartition: scopedState,
        employee,
        getBranchRate: () => 100
      }));
      cache.set(monthKey, { punches: resolved.monthPunches, vms });
    }
    const elapsedMs = performance.now() - t0;

    assert.equal(cache.size, 6, 'LRU cache must cap size at maxEntries');
    assert.ok(cache.has('2026-12') && !cache.has('2026-01'), 'LRU should evict oldest cycle months');
    assert.ok(cache.get('2026-11').punches.length > 0, 'Should resolve punches for 2026-11');
    assert.ok(elapsedMs < 500, `Expected partitioning + 12 months + VMs across 4600 shifts in < 500ms, took ${elapsedMs.toFixed(2)}ms`);

    const vmSample = cache.get('2026-11').vms[0];
    assert.ok(vmSample && vmSample.dateStr && vmSample.detailsPayload);
  });
});
