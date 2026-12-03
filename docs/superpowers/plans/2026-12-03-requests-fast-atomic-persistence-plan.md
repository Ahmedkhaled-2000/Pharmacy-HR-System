# Requests Fast Atomic Persistence & Authoritative Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate multi-second request preview/save stalls and vanishing employee bonus/deduction ledger entries by replacing 4 sequential client saves + full-document GIN-indexed PostgreSQL writes with a single authoritative atomic `/api/requests/decide` round-trip (`< 100ms`), `jsonb_set` targeted slice updates, a multi-tenant `public.adjustment_entries` projection, server-enforced frozen-cycle guards, and `update_attributes` Offline Outbox support.

**Architecture:** All server-side calculation and persistence run inside `server/*.js` (self-contained for Docker without importing `../src/`), using targeted `jsonb_set` updates on `public.app_settings` + indexed upserts/soft-deletes on `public.requests` and `public.adjustment_entries` (`PRIMARY KEY (storage_key, id)`) after dropping the unused `idx_app_settings_val_gin` index. The client awaits the single `< 100ms` server acknowledgement via `dispatchAtomicRequestDecision` before committing to `IndexedDB`/`BroadcastChannel` (showing immediate `4xx` errors on frozen cycles/RBAC, or falling back to `Offline Outbox` only on network/`5xx`). Server responses return `updatedSlicesDelta` and broadcast single-item `Socket.IO` deltas instead of multi-megabyte `'all'` arrays.

**Tech Stack:** React 18, Node.js (Express, Socket.IO, `node:test`), PostgreSQL (`pg`, `JSONB`), Redis (`ioredis`), IndexedDB.

**Spec:** [2026-12-02-requests-fast-atomic-persistence-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-02-requests-fast-atomic-persistence-design.md)

## Global Constraints
- Server containers (`/app/server`) do NOT include `src/`; every file under `server/*.js` must stay self-contained without `../src/` imports (pure shared logic lives under `server/*.js` and `src/utils/*` imports from `../../server/*`).
- Never erase or break existing data in `public.app_settings` or `public.requests`; schema changes must be strictly additive or index-only (`DROP INDEX IF EXISTS public.idx_app_settings_val_gin`), with multi-tenant `storage_key` isolation (`resolveTenantStorageKey`).
- Never release save spinner or commit `IndexedDB`/`BroadcastChannel` before the `< 100ms` server ack when online; surface `4xx` errors directly without silent `.catch(() => {})`; fall back to `Offline Outbox` only on network failure or `5xx`.
- Enforce non-`owner` frozen-payroll-cycle rejection (`403`) on the server for both `POST /api/requests/decide` and `POST /api/sync/push` (`DECIDE_REQUEST`).
- Commands run on Windows PowerShell (`;` / `if ($?)` instead of `&&`) and must pass `node --check`, `npx oxlint --quiet src`, and `npm run build` before finishing.

## Review Focus
- Switching an approved/pending adjustment kind (`bonus` ↔ `penalty` or `disciplinary_penalty` ↔ `bonus`) during `update_attributes` or `approve_modified` must tombstoned-delete the old `adj_*` ID in `_deletedIds` and `public.adjustment_entries (is_deleted = TRUE)` so Cold Boot or client merge never leaves two conflicting ledger rows (pinned in Task 1 & Task 2).
- Multi-tenant `storage_key` isolation in `public.adjustment_entries` (`PRIMARY KEY (storage_key, id)`) and `requestBatchQueue` (`Map<key, batch[]>` per tenant in `/api/requests/submit`) must prevent cross-tenant collisions or writes landing under another company's key (pinned in Task 1 & Task 3).
- Stale `SAVE_STATE` or `/api/settings/slice` payloads holding an older `adjustments[]` snapshot (`decisionRevision: 0`) must not overwrite or resurrect soft-deleted adjustments edited via `update_attributes` (pinned in Task 3).
- Non-`owner` attempting `update_attributes` or `approve` on a request whose effective or target `date` falls in a frozen payroll cycle must receive HTTP `403`, leave `React`/`IndexedDB` unmodified, and unlock the save button immediately, while `owner` succeeds (pinned in Task 3 & Task 4).
- Offline `update_attributes` queued via `enqueueRequestDecision` (`Offline Outbox`) must replay through `POST /api/sync/push` identically to `/api/requests/decide`, while online `approve`/`update_attributes` must never duplicate-enqueue to `Outbox` (pinned in Task 3 & Task 4).

## File Structure

| File | Responsibility |
| :--- | :--- |
| `schema.sql`, `database/schema_postgresql.sql`, `database/schema_supabase.sql` | Remove unused `idx_app_settings_val_gin`; define `public.adjustment_entries` with composite PK `(storage_key, id)`. |
| `server/targeted-storage.js` *(Create)* | Schema bootstrap (`adjustment_entries` DDL + `DROP INDEX IF EXISTS idx_app_settings_val_gin`), idempotent per-tenant backfill, `upsertAdjustmentEntriesTx`, `saveTargetedSlicesToStorage` (`jsonb_set` SQL + Redis cache update), and Cold-Boot `reconcileAdjustmentEntriesOnLoad`. |
| `server/request-attributes-core.js` *(Create)* | Pure, DOM-free server/shared engine for: adjustment amount & kind-flip recalculation (`resolveAdjustmentUpdateServer`), leave type/dates & `compOffBalance` diff recalculation (`resolveLeaveUpdateServer`), and permission paid/unpaid/hours late-penalty recalculation (`resolvePermissionUpdateServer`), plus `enforceFrozenCycleRequestGuard`. |
| `server/request-decision-executor.js` | Integrate `update_attributes` execution into `applyServerRequestDecisionSideEffects` for adjustments, leaves, and permissions using `request-attributes-core.js`, tracking exact changed/deleted IDs for delta sync. |
| `server/state-clobber-guard.js` | Protect edited/tombstoned `adjustments` (`decisionRevision` + `decisionUpdatedAt` + `_deletedIds`) against stale `SAVE_STATE` / `/api/settings/slice`. |
| `server/hr-backend.js` | Wire `targeted-storage.js`, use `saveTargetedSlicesToStorage` + `upsertAdjustmentEntriesTx` in `/api/requests/decide`, `/api/sync/push`, `/api/requests/submit` (per-tenant batch map), and bounded `/api/settings/slice`; enforce frozen-cycle `403`; return `updatedSlicesDelta` and emit targeted `Socket.IO` item deltas. |
| `src/utils/adjustmentCalculationEngine.js` | Stamp `decisionRevision`, `decisionUpdatedAt`, `status`, `adminApproved` on `syncedAdjustment`, and return `removedAdjustmentIds` on kind switches. |
| `src/utils/syncEngine.js` | Extend `enqueueRequestDecision` to support `decision: 'update_attributes'` cleanly without breaking offline HLC/idempotency. |
| `src/utils/requestDecisionDispatcher.js` *(Create)* | Single-flight `dispatchAtomicRequestDecision` waiting for server `< 100ms` ack, applying `updatedSlicesDelta` via `applyDeltaToLocalState`, surfacing `4xx` immediately, and falling back to `Offline Outbox` strictly on network/`5xx`. |
| `src/hooks/useRealtimeSync.js` | Support single-item `entity:changed` upserts/deletes for `leaveRequests`, `leaveHistory`, `permissionRequests` alongside `adjustments`, `shifts`, `employees`. |
| `src/components/requests/RequestsModule.jsx`, `src/hooks/useRequestsManager.js`, `src/components/branch-manager/BranchManagerView.jsx` | Replace 4x sequential saves & parallel `slice` races with `dispatchAtomicRequestDecision`. |
| `tests/requests_fast_targeted_storage_test.mjs`, `tests/request_attributes_server_authority_test.mjs`, `tests/requests_atomic_decide_delta_test.mjs`, `tests/requests_client_dispatcher_and_perf_test.mjs` *(Create)* | Dedicated `node:test` suites pinning every task + latency profiling benchmark. |

---

### Task 1: Multi-Tenant `public.adjustment_entries` Projection, GIN Index Removal & Targeted `jsonb_set` Storage

**Files:**
- Create: `server/targeted-storage.js`
- Modify: `schema.sql:10-25`, `database/schema_postgresql.sql:8-22`, `database/schema_supabase.sql:8-22`
- Modify: `server/hr-backend.js:575-595,990-1015,2070-2100`
- Test: `tests/requests_fast_targeted_storage_test.mjs`

**Interfaces:**
- Produces in `server/targeted-storage.js`:
  - `initTargetedStorageSchema(db) -> Promise<void>`
  - `backfillAdjustmentEntriesAllTenants(db) -> Promise<{ tenantsProcessed: number, entriesUpserted: number }>`
  - `buildNestedJsonbSetQuery(sliceEntries) -> { setExpr: string, params: Array }`
  - `upsertAdjustmentEntriesTx(dbClient, storageKey, { upserts?: Array, deleteIds?: Array }) -> Promise<void>`
  - `saveTargetedSlicesToStorage({ db, redis, io, storageKey, existingState, touchedSlicesMap, clientIp, auditLogs?, invalidatePayrollCache? }) -> Promise<{ version: number, updated_at: string }>`
  - `reconcileAdjustmentEntriesOnLoad(db, storageKey, stateObj) -> Promise<object>`

- [ ] **Step 1: Write failing tests in `tests/requests_fast_targeted_storage_test.mjs`**

Test cases (mock `db` & `redis`):
1. `test_nested_jsonb_set_preserves_untouched_slices`: given `{ requests: [...], adjustments: [...], _deletedIds: [...] }`, `buildNestedJsonbSetQuery` emits chained `jsonb_set(..., '{requests}', $2::jsonb, true)` with exact parameter bindings and never overwrites `value_data` wholesale.
2. `test_multi_tenant_adjustment_entries_upsert_and_soft_delete`: calling `upsertAdjustmentEntriesTx` for `tenant_a` and `tenant_b` with the same `id: 'adj_1'` uses `ON CONFLICT (storage_key, id) DO UPDATE`, and deleting `id` sets `is_deleted = TRUE` only for that `storage_key`.
3. `test_cold_boot_reconciliation_wins_higher_revision_and_drops_tombstoned`: `reconcileAdjustmentEntriesOnLoad` merges rows from `adjustment_entries` with higher `decision_revision` over stale JSONB entries and filters out rows marked `is_deleted = TRUE`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/requests_fast_targeted_storage_test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `server/targeted-storage.js`.

- [ ] **Step 3: Implement `server/targeted-storage.js`, update SQL schemas, and wire Cold-Boot + Startup Migration in `server/hr-backend.js`**

- Create `server/targeted-storage.js` implementing `initTargetedStorageSchema` (`CREATE TABLE IF NOT EXISTS public.adjustment_entries` with `PRIMARY KEY (storage_key, id)`, 3 tenant-scoped indexes, and `DROP INDEX IF EXISTS public.idx_app_settings_val_gin`), `backfillAdjustmentEntriesAllTenants` (scans all rows of `public.app_settings` whose `value_data ? 'adjustments'` once per startup if needed via `ON CONFLICT DO NOTHING`), `buildNestedJsonbSetQuery` (whitelist-validated top-level JSON keys only to prevent SQL injection), `upsertAdjustmentEntriesTx` (using PostgreSQL `jsonb_to_recordset` / batch parameterized upsert + soft-delete), `saveTargetedSlicesToStorage` (mutates Redis + `jsonb_set` + optional `adjustment_entries` sync inside `db.query` transaction), and `reconcileAdjustmentEntriesOnLoad`.
- Drop `idx_app_settings_val_gin` and add `public.adjustment_entries` DDL in `schema.sql`, `database/schema_postgresql.sql`, `database/schema_supabase.sql`, and `server/hr-backend.js` startup init.
- Wire `reconcileAdjustmentEntriesOnLoad` inside `getSettingsFromStorage` (only on PostgreSQL cold-read branch, not Redis hot hit) and sync `adjustment_entries` cleanly in `saveSettingsToStorage` when `stateValue.adjustments` or `stateValue._deletedIds` is persisted via full `SAVE_STATE`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node tests/requests_fast_targeted_storage_test.mjs ; if ($?) { node --check server/targeted-storage.js server/hr-backend.js }`
Expected: PASS (`3/3`) and syntax check exits `0`.

- [ ] **Step 5: Commit Task 1**

```bash
git add server/targeted-storage.js server/hr-backend.js schema.sql database/schema_postgresql.sql database/schema_supabase.sql tests/requests_fast_targeted_storage_test.mjs
git commit -m "perf(db): add multi-tenant adjustment_entries projection, drop unused GIN index, add jsonb_set targeted storage"
```

---

### Task 2: Authoritative Server Core for `update_attributes` (Adjustments, Leaves `compOffBalance`, Permissions Lateness) & Frozen Cycle Guard

**Files:**
- Create: `server/request-attributes-core.js`
- Modify: `server/request-decision-executor.js:195-470,960-1000`
- Modify: `src/utils/adjustmentCalculationEngine.js` (reuse/keep in sync or import pure calc helpers where applicable)
- Test: `tests/request_attributes_server_authority_test.mjs`

**Interfaces:**
- Produces in `server/request-attributes-core.js`:
  - `enforceFrozenCycleRequestGuard({ request, updates, orgSettings, verifiedRole, getPayrollMonthForDateFn, isCycleFrozenFn }) -> { allowed: boolean, statusCode?: number, error?: string, cycleMonth?: string }`
  - `resolveAdjustmentUpdateServer({ settings, reqItem, updates, empObj, actorName, actorRole, nowIso, helpers }) -> { updatedRequest, upsertedAdjustment, removedAdjustmentIds, touchedSlices }`
  - `resolveLeaveUpdateServer({ settings, reqItem, updates, empObj, actorName, actorRole, nowIso, getInclusiveDaysFn }) -> { updatedRequest, updatedEmployee, touchedSlices }`
  - `resolvePermissionUpdateServer({ settings, reqItem, updates, clientDeltas, empObj, actorName, actorRole, nowIso }) -> { updatedRequest, updatedShifts, updatedLateIncidents, touchedSlices }`
- Consumes from earlier code: `resolveAdjustmentAmountServer`, `upsertAdjustmentFromRequestServer`, `appendDeletedIds`, `nextBumpRev` in `server/request-decision-executor.js` (passed via `helpers` or extracted cleanly).

- [ ] **Step 1: Write failing tests in `tests/request_attributes_server_authority_test.mjs`**

Test cases:
1. `test_frozen_cycle_blocks_non_owner_with_403_and_allows_owner`: non-`owner` modifying a request dated in frozen cycle `2026-10` (or moving a request INTO frozen `2026-10`) returns `{ allowed: false, statusCode: 403 }`, while `owner` returns `{ allowed: true }`.
2. `test_adjustment_update_attributes_recalculates_amount_bumps_revision_only_target_and_tombstones_kind_flip`: editing an approved `bonus` request (`req_bonus_1`, `1 day` -> `2 days` and flipping `bonus` -> `penalty`) produces updated `adjustment` with `decisionRevision: 2`, preserves untouched unrelated adjustments' `decisionRevision`, adds old `adj_bonus_req_bonus_1` to `removedAdjustmentIds` & `settings._deletedIds`, and records `adj_pen_req_bonus_1` with `type: 'deduction'`.
3. `test_leave_update_attributes_recalculates_comp_off_balance_diff`: changing an approved `comp_off` leave (`2 days` -> `3 days`, or `comp_off` 2 days -> `annual` 2 days) adjusts `employee.compOffBalance` accurately (`-1` in case 1, `+2` in case 2) and updates `leaveRequests` + `leaveHistory`.
4. `test_permission_update_attributes_recalculates_paid_unpaid_and_hours`: switching an approved `paid` 2h permission to `unpaid` (or shortening `hours: 2 -> 1`) clears/re-evaluates shift permission deduction flags (`isUnpaidPermission`, `hours`) and updates `lateIncidents`/`shifts` revisions deterministically, even when called without client-precomputed `shifts`/`lateIncidents` arrays (and cross-validates when `clientDeltas` are supplied).
5. `test_executor_runs_all_three_on_update_attributes`: calling `applyServerRequestDecisionSideEffects({ ..., decision: 'update_attributes', decidedRequest, overrides })` executes the right handler based on request type and populates `touchedSlices` + delta collections (`changedAdjustments`, `removedAdjustmentIds`, `changedEmployees`, `changedShifts`, `changedLateIncidents`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/request_attributes_server_authority_test.mjs`
Expected: FAIL because `server/request-attributes-core.js` does not exist yet.

- [ ] **Step 3: Implement `server/request-attributes-core.js` and integrate into `server/request-decision-executor.js`**

- Write `server/request-attributes-core.js` with pure cycle/payroll date helpers (using existing `getPayrollMonthForDate` + `isCycleFrozen` semantics matching `loans-settlement-core.js` / `periodEngine.js`), complete `resolveAdjustmentUpdateServer` (matching `adjustmentCalculationEngine.js` rate multipliers + privacy masking + kind-flip tombstone), `resolveLeaveUpdateServer` (tracking `_compOffDeductedDays` delta so repeated edits never double-deduct or lose balance), and `resolvePermissionUpdateServer` (recalculating permission paid/unpaid/hours shift deduction & late-incident exemptions).
- Update `applyServerRequestDecisionSideEffects` in `server/request-decision-executor.js` to accept `decision === 'update_attributes'` cleanly for adjustments, leaves, and permissions, return delta metadata (`deltaResult: { changedAdjustments, removedAdjustmentIds, changedEmployees, changedShifts, changedLateIncidents, changedLeaveRequests, changedLeaveHistory }`) on the result object, and preserve full backward compatibility for `approve`, `reject`, `cancel`, `reactivate`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node tests/request_attributes_server_authority_test.mjs ; if ($?) { node tests/request_side_effects_and_clobber_immunity_test.mjs }`
Expected: PASS on all assertions and `5/5` on existing side-effect tests.

- [ ] **Step 5: Commit Task 2**

```bash
git add server/request-attributes-core.js server/request-decision-executor.js tests/request_attributes_server_authority_test.mjs
git commit -m "feat(requests): move adjustment/leave/permission update_attributes & frozen guard to authoritative server core"
```

---

### Task 3: Atomic `/api/requests/decide`, Per-Tenant `/api/requests/submit`, Offline `DECIDE_REQUEST` (`update_attributes`), Delta Socket Broadcast & Clobber Guard

**Files:**
- Modify: `server/hr-backend.js:2420-2665,4475-4735,4736-5578,7630-7780`
- Modify: `server/state-clobber-guard.js:578-679`
- Modify: `src/hooks/useRealtimeSync.js:850-985`
- Test: `tests/requests_atomic_decide_delta_test.mjs`

**Interfaces:**
- Consumes: `saveTargetedSlicesToStorage`, `upsertAdjustmentEntriesTx` (Task 1); `enforceFrozenCycleRequestGuard`, `deltaResult` from `applyServerRequestDecisionSideEffects` (Task 2).
- Produces:
  - HTTP `POST /api/requests/decide` JSON response contract:
    `{ success: true, message, requestId, status, adminApproved, request, version, updated_at, updatedSlicesDelta: { requests?: Array, adjustments?: Array, shifts?: Array, lateIncidents?: Array, employees?: Array, leaveRequests?: Array, leaveHistory?: Array, loans?: Array, permissionRequests?: Array, deletedIds?: Array } }`
  - `Socket.IO` targeted emissions: `'request:updated'` + per-item `'entity:changed'` (`entityId: String(item.id)`, `action: 'update' | 'delete'`).
  - `POST /api/sync/push` operation `'DECIDE_REQUEST'` supporting `decision: 'update_attributes'` + frozen-cycle `403` check + `saveTargetedSlicesToStorage`.

- [ ] **Step 1: Write failing tests in `tests/requests_atomic_decide_delta_test.mjs`**

Test cases (against extracted route/handler helpers or supertest/http app harness with mocked `db`/`redis`/`io`):
1. `test_decide_update_attributes_uses_jsonb_set_returns_delta_and_never_bumps_unrelated_adjustments`: sending `POST /api/requests/decide` (`decision: 'update_attributes'`) for a bonus request calls `saveTargetedSlicesToStorage` (NOT `saveSettingsToStorage`), calls `upsertAdjustmentEntriesTx`, leaves unrelated `adjustments` revisions untouched, returns `updatedSlicesDelta.adjustments` containing the updated row + `deletedIds` if kind flipped, and emits item-scoped `entity:changed` events (never `entityId: 'all'` with full arrays).
2. `test_decide_blocks_frozen_cycle_403_for_admin_allows_owner`: non-`owner` receives HTTP `403` and zero DB writes; `owner` receives HTTP `200`.
3. `test_sync_push_supports_update_attributes_and_blocks_frozen_cycle`: `POST /api/sync/push` handling `DECIDE_REQUEST` with `decision: 'update_attributes'` updates `public.requests`, applies server side-effects, updates `public.adjustment_entries`, and blocks non-`owner` frozen-cycle edits cleanly.
4. `test_clobber_guard_preserves_edited_adjustment_fields_when_revision_higher`: stale incoming `adjustments[]` (`decisionRevision: 1`, `amount: 138.46`) cannot revert server-edited `adjustment` (`decisionRevision: 2`, `amount: 276.92` or `type: 'deduction'`) during `SAVE_STATE` or `/api/settings/slice`, and tombstoned old adjustment stays deleted.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/requests_atomic_decide_delta_test.mjs`
Expected: FAIL because `/api/requests/decide` still skips `update_attributes` side effects, uses `saveSettingsToStorage`, lacks `updatedSlicesDelta`, and emits `'all'`.

- [ ] **Step 3: Implement backend endpoints, per-tenant request batching, Socket deltas, clobber guard hardening, and `useRealtimeSync` delta cases**

- In `server/hr-backend.js`:
  - Expand `isUpdateAttributes` handling in `POST /api/requests/decide`: allow all adjustment/leave/permission attribute keys in `curPayload` via `sanitizeIncomingRequestForActor`, run `enforceFrozenCycleRequestGuard`, run `applyServerRequestDecisionSideEffects` cleanly, accept `changedAdjustments`/`shifts`/`lateIncidents`/`employees` deltas without bumping unrelated items' `decisionRevision`, persist via `saveTargetedSlicesToStorage` + `upsertAdjustmentEntriesTx`, emit targeted item-level `entity:changed` deltas (`entityId: item.id`), and include `updatedSlicesDelta` in response.
  - Refactor `requestBatchQueue` (`flushRequestBatch` around line 4475) to group queued submissions **per `storageKey` (`Map<key, items[]>`)** and persist via `saveTargetedSlicesToStorage` instead of `batch[0]?.key` + `saveSettingsToStorage`.
  - Update bounded `POST /api/settings/slice` (when keys are a known subset of slice array keys with no Base64 blobs) to run `state-clobber-guard` + `saveTargetedSlicesToStorage` + `upsertAdjustmentEntriesTx` when `adjustments` or `_deletedIds` changed, keeping `/api/rosters/save` untouched unless compatible.
  - Extend `POST /api/sync/push` `DECIDE_REQUEST` for `decision === 'update_attributes'` + frozen-cycle guard + `saveTargetedSlicesToStorage`.
- In `server/state-clobber-guard.js`: tighten `protectApprovedSideEffectsAgainstStaleClobber` for `adjustments` (also handle `removedAdjustmentIds`/tombstoned old IDs + higher `decisionRevision` winning on `unitValue`/`amount`/`type`).
- In `src/hooks/useRealtimeSync.js`: add single-item `update`/`delete` handlers for `leaveRequests`, `leaveHistory`, `permissionRequests` inside `subscribeToEntityChanges`.

- [ ] **Step 4: Run test suites to verify they pass**

Run: `node tests/requests_atomic_decide_delta_test.mjs ; if ($?) { node tests/rbac_requests_security_and_whatsapp_test.mjs }`
Expected: PASS on all new & existing RBAC/WhatsApp/clobber tests.

- [ ] **Step 5: Commit Task 3**

```bash
git add server/hr-backend.js server/state-clobber-guard.js src/hooks/useRealtimeSync.js tests/requests_atomic_decide_delta_test.mjs
git commit -m "perf(api): implement atomic /api/requests/decide delta response, offline update_attributes, frozen guard & per-tenant batching"
```

---

### Task 4: Unified Client `dispatchAtomicRequestDecision`, Adjustment Revision Parity & End-to-End Fast Request UI + Perf Check

**Files:**
- Modify: `src/utils/adjustmentCalculationEngine.js:440-560`
- Modify: `src/utils/apiClient.js` (ensure `apiSubmitRequestDecision` passes through structured `4xx` status/error cleanly without silent swallow)
- Modify: `src/utils/syncEngine.js:148-250`
- Create: `src/utils/requestDecisionDispatcher.js`
- Modify: `src/components/requests/RequestsModule.jsx:526-879,3512-3585,4195-4254`
- Modify: `src/hooks/useRequestsManager.js:1808-1920,2448-2515`
- Modify: `src/components/branch-manager/BranchManagerView.jsx:1866-1915,2015-2065`
- Test: `tests/requests_client_dispatcher_and_perf_test.mjs`

**Interfaces:**
- Produces in `src/utils/requestDecisionDispatcher.js`:
  - `applyDeltaToLocalState(prevState, updatedSlicesDelta) -> nextState`
  - `dispatchAtomicRequestDecision({ currentState, nextState, setState, payload, offlineOutboxMeta, showToast, onServerSuccess, onServerRejected, onQueuedOffline }) -> Promise<{ ok: boolean, mode: 'server' | 'offline_queued' | 'rejected' | 'error', response?: object, error?: string }>`
- Consumes: `apiSubmitRequestDecision` (`src/utils/apiClient.js`), `enqueueRequestDecision` (`src/utils/syncEngine.js`), `saveStateLocally`, `broadcastStateChange` (`src/utils/offlineSync.js`).

- [ ] **Step 1: Write failing tests in `tests/requests_client_dispatcher_and_perf_test.mjs`**

Test cases:
1. `test_mutate_adjustment_stamps_revision_and_returns_removed_ids_on_kind_flip`: `mutateAdjustmentRequestAndSyncState` stamps `decisionRevision >= 1`, `decisionUpdatedAt`, `status: 'approved'`, `adminApproved: true` on `syncedAdjustment`, and returns `removedAdjustmentIds: ['adj_bonus_req_1']` when `bonus` -> `penalty` occurs.
2. `test_dispatcher_single_server_call_waits_for_ack_then_persists_indexeddb_and_broadcasts`: when server responds `200` with `updatedSlicesDelta`, `dispatchAtomicRequestDecision` makes **exactly 1** HTTP call (`apiSubmitRequestDecision`), makes **0** calls to `apiSaveSettingsSlice`, `saveState`, or `enqueueRequestDecision`, updates `setState` + `IndexedDB` + `BroadcastChannel` **after** ack (never before on `approve`/`update_attributes`), and merges server `updatedSlicesDelta` accurately.
3. `test_dispatcher_blocks_403_frozen_without_local_commit`: when server rejects with `403` (frozen cycle / unauthorized), `dispatchAtomicRequestDecision` does **NOT** persist `nextState` to `IndexedDB`, `BroadcastChannel`, `Outbox`, or final UI state, returns `{ ok: false, mode: 'rejected' }`, and calls `onServerRejected` / toast immediately.
4. `test_dispatcher_queues_update_attributes_to_outbox_on_network_offline`: when network throws/times out, `enqueueRequestDecision` is invoked with `decision: 'update_attributes'` and local state + `IndexedDB` preserve the queued state until sync.
5. `test_perf_smoke_decide_under_budget`: benchmark executing 20 sequential `update_attributes` decisions against mocked fast `db` (`jsonb_set` path vs legacy `saveSettingsToStorage`) confirming targeted executor completes in `< 50ms` per operation in Node.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/requests_client_dispatcher_and_perf_test.mjs`
Expected: FAIL because `src/utils/requestDecisionDispatcher.js` does not exist yet.

- [ ] **Step 3: Implement `requestDecisionDispatcher.js`, update adjustment/outbox engines, and wire all Request UI handlers**

- In `src/utils/adjustmentCalculationEngine.js`: increment `decisionRevision`, set `decisionUpdatedAt`, `status: 'approved'`, `adminApproved: true` on `syncedAdjustment`; detect old `adj_bonus_*` / `adj_pen_*` IDs whose prefix no longer matches the new kind and return `removedAdjustmentIds` + append to `_deletedIds` on `nextState`.
- In `src/utils/syncEngine.js`: support `decision === 'update_attributes'` in `enqueueRequestDecision` without forcing `status: 'completed'` (preserving current `additionalData.status` and passing `updates`/`adminNotes`/`actorName`/`actorRole` in Outbox op).
- Create `src/utils/requestDecisionDispatcher.js`: implement `applyDeltaToLocalState` and `dispatchAtomicRequestDecision` enforcing the strict wait-for-server-ack online contract (`1` request only, zero duplicate `apiSaveSettingsSlice`/`saveState`/`enqueueRequestDecision`, fail-loud `4xx` rollback/toast, offline Outbox fallback strictly on network/`5xx`).
- Replace the 4x sequential / racing blocks in `RequestsModule.jsx` (`handleSavePreviewAdjustmentAttributes`, `handleSavePreviewLeaveAttributes`, `handleSavePreviewPermissionComp`, `handleSavePreviewPermissionDuration`, `handleApprove`, `handleReject`), `useRequestsManager.js` (`handleApproveRequest`, `handleRejectRequest`), and `BranchManagerView.jsx` (`handleManagerApproveRequest`, `handleManagerRejectRequest`) with `dispatchAtomicRequestDecision`.

- [ ] **Step 4: Run full verification suite & build**

Run:
`node tests/requests_client_dispatcher_and_perf_test.mjs ; if ($?) { node tests/requests_fast_targeted_storage_test.mjs } ; if ($?) { node tests/request_attributes_server_authority_test.mjs } ; if ($?) { node tests/requests_atomic_decide_delta_test.mjs } ; if ($?) { node tests/adjustment_units_privacy_and_preview_edit_test.mjs } ; if ($?) { node tests/request_timestamps_and_preview_controls_test.mjs } ; if ($?) { node --check server/hr-backend.js server/targeted-storage.js server/request-attributes-core.js server/request-decision-executor.js server/state-clobber-guard.js } ; if ($?) { npx oxlint --quiet src } ; if ($?) { npm run build }`
Expected: All `node:test` suites PASS (`0` failures), `node --check` passes, `oxlint` reports `0` errors, `vite build` succeeds cleanly.

- [ ] **Step 5: Commit Task 4 & Run VPS Production Check**

```bash
git add src/utils/adjustmentCalculationEngine.js src/utils/apiClient.js src/utils/syncEngine.js src/utils/requestDecisionDispatcher.js src/components/requests/RequestsModule.jsx src/hooks/useRequestsManager.js src/components/branch-manager/BranchManagerView.jsx tests/requests_client_dispatcher_and_perf_test.mjs
git commit -m "perf(requests): replace 4x client save waterfall with single atomic dispatcher & adjustment revision parity"
```

After commit (if deploying to VPS): run `graphify update .`, deploy via `node scripts/deploy_all.cjs`, verify `idx_app_settings_val_gin` dropped cleanly and `public.adjustment_entries` backfilled in live PostgreSQL, and verify `POST /api/requests/decide` p50/p95 in `GET /api/health` / `server/performance-profiler.js`.
