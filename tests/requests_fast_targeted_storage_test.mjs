import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNestedJsonbSetQuery,
  upsertAdjustmentEntriesTx,
  reconcileAdjustmentEntriesOnLoad,
  saveTargetedSlicesToStorage
} from '../server/targeted-storage.js';

test('buildNestedJsonbSetQuery chains jsonb_set for touched slices without touching other keys', () => {
  const { setExpr, params } = buildNestedJsonbSetQuery([
    ['requests', [{ id: 'req_1', status: 'approved' }]],
    ['adjustments', [{ id: 'adj_1', amount: 250 }]],
    ['_deletedIds', ['adj_old_1']]
  ]);

  assert.ok(setExpr.includes('jsonb_set('), 'Must emit jsonb_set SQL expression');
  assert.ok(setExpr.includes("'{requests}'"), 'Must target {requests} path');
  assert.ok(setExpr.includes("'{adjustments}'"), 'Must target {adjustments} path');
  assert.ok(setExpr.includes("'{_deletedIds}'"), 'Must target {_deletedIds} path');
  assert.equal(params.length, 3);
  assert.deepEqual(JSON.parse(params[0]), [{ id: 'req_1', status: 'approved' }]);
  assert.deepEqual(JSON.parse(params[1]), [{ id: 'adj_1', amount: 250 }]);
  assert.deepEqual(JSON.parse(params[2]), ['adj_old_1']);
});

test('upsertAdjustmentEntriesTx isolates multi-tenant storage_key and soft-deletes tombstoned IDs', async () => {
  const queries = [];
  const mockDb = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    }
  };

  await upsertAdjustmentEntriesTx(mockDb, 'tenant_alpha', {
    upserts: [
      {
        id: 'adj_shared_1',
        requestId: 'req_1',
        employeeId: 'emp_1',
        branchId: 'br_1',
        type: 'bonus',
        unitType: 'days',
        unitValue: 2,
        amount: 276.92,
        date: '2026-12-01',
        status: 'approved',
        decisionRevision: 2
      }
    ],
    deleteIds: ['adj_old_bonus']
  });

  assert.equal(queries.length, 2, 'Expected 1 upsert query + 1 soft-delete query');
  assert.ok(queries[0].sql.includes('ON CONFLICT (storage_key, id) DO UPDATE'));
  assert.equal(queries[0].params[0], 'tenant_alpha');
  assert.ok(queries[1].sql.includes('is_deleted = TRUE'));
  assert.equal(queries[1].params[0], 'tenant_alpha');
  assert.deepEqual(queries[1].params[1], ['adj_old_bonus']);
});

test('reconcileAdjustmentEntriesOnLoad preserves higher-revision DB rows and removes soft-deleted entries', async () => {
  const mockDb = {
    query: async () => ({
      rows: [
        {
          id: 'adj_1',
          decision_revision: 3,
          is_deleted: false,
          updated_at: '2026-12-02T20:00:00.000Z',
          payload: {
            id: 'adj_1',
            requestId: 'req_1',
            employeeId: 'emp_1',
            type: 'bonus',
            amount: 300,
            decisionRevision: 3,
            updatedAt: '2026-12-02T20:00:00.000Z'
          }
        },
        {
          id: 'adj_2',
          decision_revision: 2,
          is_deleted: true,
          updated_at: '2026-12-02T20:05:00.000Z',
          payload: { id: 'adj_2', amount: 100 }
        }
      ]
    })
  };

  const stateObj = {
    employees: [{ id: 'emp_1', name: 'E1' }],
    adjustments: [
      { id: 'adj_1', requestId: 'req_1', employeeId: 'emp_1', type: 'bonus', amount: 150, decisionRevision: 1 },
      { id: 'adj_2', requestId: 'req_2', employeeId: 'emp_1', type: 'deduction', amount: 100, decisionRevision: 1 },
      { id: 'adj_3', requestId: 'req_3', employeeId: 'emp_1', type: 'bonus', amount: 50, decisionRevision: 1 }
    ],
    _deletedIds: []
  };

  const reconciled = await reconcileAdjustmentEntriesOnLoad(mockDb, 'pharmacy-tracker-data', stateObj);
  assert.equal(reconciled.adjustments.length, 2, 'adj_2 should be dropped and adj_1 updated');
  const a1 = reconciled.adjustments.find((a) => a.id === 'adj_1');
  assert.equal(a1.amount, 300);
  assert.equal(a1.decisionRevision, 3);
  assert.ok(reconciled._deletedIds.includes('adj_2'));
});

test('saveTargetedSlicesToStorage updates Redis, runs jsonb_set PG query, and syncs adjustment_entries without clobbering untouched keys', async () => {
  const pgCalls = [];
  const redisSetCalls = [];
  const mockDb = {
    query: async (sql, params) => {
      pgCalls.push({ sql, params });
      return { rows: [{ version: 42, updated_at: '2026-12-03T00:00:00.000Z' }] };
    }
  };
  const mockRedis = {
    get: async () => JSON.stringify({ version: 41, updated_at: '2026-12-02T23:59:00.000Z' }),
    set: async (...args) => { redisSetCalls.push(args); }
  };

  const existingState = {
    employees: [{ id: 'emp_1', name: 'Untouched Employee' }],
    branches: [{ id: 'br_1', name: 'Untouched Branch' }],
    requests: [{ id: 'req_b', type: 'bonus', status: 'pending' }],
    adjustments: []
  };

  const res = await saveTargetedSlicesToStorage({
    db: mockDb,
    redis: mockRedis,
    storageKey: 'pharmacy-tracker-data',
    existingState,
    touchedSlicesMap: {
      requests: [{ id: 'req_b', type: 'bonus', status: 'approved' }],
      adjustments: [{ id: 'adj_bonus_req_b', employeeId: 'emp_1', type: 'bonus', amount: 138.46, decisionRevision: 1 }]
    },
    adjustmentSyncDelta: {
      upserts: [{ id: 'adj_bonus_req_b', employeeId: 'emp_1', type: 'bonus', amount: 138.46, decisionRevision: 1 }],
      deleteIds: []
    },
    clientIp: '127.0.0.1'
  });

  assert.equal(res.version, 42);
  assert.ok(pgCalls.some((c) => c.sql.includes('jsonb_set(') && c.sql.includes('UPDATE public.app_settings')), 'Must execute targeted jsonb_set UPDATE');
  assert.ok(pgCalls.some((c) => c.sql.includes('INSERT INTO public.adjustment_entries')), 'Must upsert touched adjustments in adjustment_entries');
  assert.ok(redisSetCalls.length >= 2, 'Must update Redis state and version');
  assert.equal(existingState.employees[0].name, 'Untouched Employee');
});
