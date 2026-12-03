# Zero-Rebound Late Penalties Multi-Device Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate multi-device and concurrent session rebound/rollback of cancelled or exempted late penalties with 100% architectural immunity across backend API, WebSocket realtime sync, state merger conflict resolution, and UI modules.

**Architecture:** Implement Triple-Tier Immunity & Server-Side Conflict Arbiter:
1. Server-side terminal immunity in `server/hr-backend.js` (`/api/settings/slice` and `/api/settings`) protecting `shifts` waivers and `lateIncidents` cancellations against stale client overwrites.
2. Realtime WebSocket delta ingestion (`subscribeToEntityChanges`) and recent entity caching protection (`preserveRecentEntities`) for `lateIncidents` in `src/hooks/useRealtimeSync.js`.
3. Sovereign penalty conflict resolution in `src/utils/stateMerger.js` prioritizing terminal admin waivers with expanded `modifiedAt`/`waivedAt` timestamps.
4. UI timestamp stamping (`updatedAt`, `waivedAt`) and ID-Code bridging in `LatePenaltyPolicyModule.jsx`, `EmployeeComprehensiveDossierModal.jsx`, and `src/utils/latePenaltyEngine.js`.

**Tech Stack:** Node.js (Express, Socket.IO, PostgreSQL), React 18, Vite, JavaScript ES Modules, IndexedDB.

**Spec:** [docs/superpowers/specs/2026-11-24-zero-rebound-late-penalties-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-24-zero-rebound-late-penalties-design.md)

## Global Constraints
- Preserve existing PostgreSQL and Supabase schemas without destructive migrations.
- Zero regression on existing leave requests, shift swaps, and payroll LRU calculation engines.
- Pure Light Theme visual styling maintained across all UI badges and modals.
- Offline-first resilience: local IndexedDB mutations must sync cleanly without clobbering server-authorized waivers.

## Review Focus
1. A stale client sending an un-exempt shift snapshot after an admin on another device waived the penalty must not wipe out the waiver on the server.
2. A client receiving an `entity:changed` WebSocket event for `lateIncidents` must instantly update its in-memory state without requiring F5 reload.
3. Multi-device conflict resolution in `smartMergeStates` must never let an un-waived incident or shift overwrite an admin-waived version with identical shift `date`.
4. Re-activation of a penalty (`isReactivated: true` with newer `modifiedAt`) by an authorized admin must be cleanly permitted and not blocked by waiver immunity.
5. Inquiries and dossier modals must display accurate Arabic attribution without generic labels.

---

### Task 1: Server-Side Terminal Penalty & Shift Waiver Immunity Arbiter

**Files:**
- Modify: `server/hr-backend.js:1880-2055`
- Test: `tests/zero_rebound_multi_device_late_penalty_test.mjs`

**Interfaces:**
- Consumes: `existing` state in storage, incoming `slicesToApply` (`shifts`, `lateIncidents`).
- Produces: Protected `existing.shifts` and `existing.lateIncidents` in `server/hr-backend.js` where admin cancellations/waivers cannot be overwritten by stale client slices unless an explicit newer re-activation exists.

- [ ] **Step 1: Write the failing test for server slice waiver preservation**
  Create `tests/zero_rebound_multi_device_late_penalty_test.mjs` verifying that when a client submits a slice with an un-exempt shift, the server preserves an existing `latePenaltyExempt: true` / `status: 'cancelled'` incident.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node tests/zero_rebound_multi_device_late_penalty_test.mjs`
  Expected: FAIL on server slice clobber assertion.

- [ ] **Step 3: Implement Server-Side Penalty Arbiter in `server/hr-backend.js`**
  Add terminal immunity logic for `k === 'shifts'` and `k === 'lateIncidents'` in `app.post(['/api/settings/slice', '/settings/slice'])` and full settings save:
  - If existing shift has `latePenaltyExempt: true` or `latePenaltyWaived: true` with a waiver reason/modifiedBy, and incoming shift lacks it, preserve the waiver unless incoming has `isReactivated: true` with a newer timestamp.
  - If existing late incident has `status: 'cancelled'` with `waiverSource === 'admin_manual_override'` or admin attribution, preserve it over incoming un-cancelled incident.

- [ ] **Step 4: Run test to verify it passes**
  Run: `node tests/zero_rebound_multi_device_late_penalty_test.mjs`
  Expected: PASS

---

### Task 2: Realtime WebSocket Ingestion & State Merger Conflict Immunity

**Files:**
- Modify: `src/hooks/useRealtimeSync.js:680-730, 395-410`
- Modify: `src/utils/stateMerger.js:40-85, 310-340, 570-620`
- Test: `tests/zero_rebound_multi_device_late_penalty_test.mjs`

**Interfaces:**
- Consumes: Socket `entity:changed` payloads (`entityType: 'lateIncident'`, `'lateIncidents'`).
- Produces: Realtime state dispatch in `useRealtimeSync.js` and sovereign waiver resolution in `smartMergeStates`.

- [ ] **Step 1: Add unit test case in `tests/zero_rebound_multi_device_late_penalty_test.mjs`**
  Test that `smartMergeStates(staleLocal, remoteWithWaiver)` and `smartMergeStates(localWithWaiver, staleRemote)` both preserve the waiver, and that `getItemTime` parses `modifiedAt` and `waivedAt`.

- [ ] **Step 2: Run test to verify failure**
  Run: `node tests/zero_rebound_multi_device_late_penalty_test.mjs`
  Expected: FAIL on timestamp / waiver merge assertions.

- [ ] **Step 3: Update `stateMerger.js` and `useRealtimeSync.js`**
  - In `stateMerger.js`: Add `modifiedAt`, `waivedAt`, `exemptedAt` to `getItemTime`. In `resolveItemConflict`, add terminal immunity for `late_inc` and `shift` so waivers always beat stale active states.
  - In `useRealtimeSync.js`: Add `case 'lateIncident': case 'lateIncidents':` in `subscribeToEntityChanges` to update `state.lateIncidents` in memory.
  - In `useRealtimeSync.js`: Add `merged.lateIncidents = preserveRecentEntities(prev.lateIncidents, merged.lateIncidents, 'id');`.

- [ ] **Step 4: Run test to verify pass**
  Run: `node tests/zero_rebound_multi_device_late_penalty_test.mjs`
  Expected: PASS

---

### Task 3: UI Timestamp Stamping, Strict ID-Code Bridging & Inline Recalc Protection

**Files:**
- Modify: `src/components/bylaws/LatePenaltyPolicyModule.jsx:460-590`
- Modify: `src/components/employees/EmployeeComprehensiveDossierModal.jsx:1280-1360`
- Modify: `src/utils/latePenaltyEngine.js:830-845, 920-975`
- Test: `tests/cancelled_late_penalty_rebound_test.mjs`

**Interfaces:**
- Consumes: Admin override actions in `handleSaveIncidentOverride` and `handleConfirmWaivePenalty`.
- Produces: Shifts and incidents stamped with ISO `updatedAt`, `waivedAt`, and explicit `modifiedBy`, with 100% parity across numeric code and alphanumeric employee IDs.

- [ ] **Step 1: Add assertions to `tests/cancelled_late_penalty_rebound_test.mjs`**
  Verify that shifts and incidents created by waivers carry `updatedAt` and survive multi-pass recalculations even when `state.shifts` has mixed `employeeId` / `employeeCode`.

- [ ] **Step 2: Run test to confirm behavior**
  Run: `node tests/cancelled_late_penalty_rebound_test.mjs`

- [ ] **Step 3: Update `LatePenaltyPolicyModule.jsx`, `EmployeeComprehensiveDossierModal.jsx`, and `latePenaltyEngine.js`**
  - Stamp `updatedAt: new Date().toISOString()`, `waivedAt: new Date().toISOString()` on shifts in `LatePenaltyPolicyModule.jsx` and `EmployeeComprehensiveDossierModal.jsx`.
  - In `latePenaltyEngine.js`, ensure `isShiftDirectlyExempt` and `isManualAdminOverride` bridge code and ID bi-directionally without requiring exact alphanumeric match.
  - In `LatePenaltyPolicyModule.jsx`, prevent inline recalculation from replacing an admin-waived incident in `map`.

- [ ] **Step 4: Verify tests pass**
  Run: `node tests/cancelled_late_penalty_rebound_test.mjs`
  Expected: PASS

---

### Task 4: Comprehensive Test Suite & Regression Verification

**Files:**
- Test: `tests/zero_rebound_multi_device_late_penalty_test.mjs`
- Test: `tests/cancelled_late_penalty_rebound_test.mjs`
- Test: `tests/request_attribution_audit_trail_test.mjs`
- Test: `tests/leave_request_preview_details_test.mjs`
- Test: `tests/reactivate_cancelled_penalty_test.mjs`

- [ ] **Step 1: Execute all 5 test suites**
  Run:
  `node tests/zero_rebound_multi_device_late_penalty_test.mjs`
  `node tests/cancelled_late_penalty_rebound_test.mjs`
  `node tests/reactivate_cancelled_penalty_test.mjs`
  `node tests/request_attribution_audit_trail_test.mjs`
  `node tests/leave_request_preview_details_test.mjs`
  Expected: All suites exit with code 0 (100% passed).

---

### Task 5: Production Build, VPS Deployment & Live Verification

**Files:**
- Build output: `dist/assets/`
- Deploy target: VPS `169.58.214.20`

- [ ] **Step 1: Run production build**
  Run: `npm run build`
  Expected: Clean build without errors, generating fresh hashed JS bundles.

- [ ] **Step 2: Deploy updated backend and frontend to VPS**
  Deploy `server/hr-backend.js` and `dist/` to VPS `169.58.214.20`, restart container/process `hr-backend-server`.

- [ ] **Step 3: Live Verification**
  Curl VPS health endpoint and verify HTTP 200 OK with latest bundle hash.
