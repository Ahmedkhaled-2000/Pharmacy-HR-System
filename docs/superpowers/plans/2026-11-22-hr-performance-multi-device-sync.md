# HR Performance Optimization, Zero-Freeze Month Transitions & Multi-Device Realtime Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate all main-thread freezes and button unresponsiveness during browsing and month-to-month transitions (Payroll, Late Penalty Policy, Attendance Punches), implement persistent multi-cycle LRU caching with React 18 Concurrent Transitions, optimize DOM rendering, harden multi-device WebSocket synchronization against race conditions and state rebound, and ensure zero-reload instant reflection of wage modifications.

**Architecture:** 
1. Replace single-cycle cache thrashing with a persistent multi-cycle LRU cache (`empSummaryMultiCycleCacheRef`) that preserves computed summaries across months (Nov, Dec, Jan, etc.) for instant (0.001ms) back-and-forth navigation.
2. Wrap heavy computation triggers (month switching, branch filtering, cycle changes) in React 18 `useTransition()` and `useDeferredValue()`, ensuring the browser main thread is NEVER blocked and all buttons remain 100% interactive and responsive.
3. Apply surgical single-employee cache invalidation (`invalidateEmployeeSummary(empId)`) whenever wages, bonuses, deductions, or shifts change, updating payslips in < 2ms without recalculating all 30 employees.
4. Optimize DOM rendering for large tables (345+ late incidents, 1,300+ shifts) using CSS `content-visibility: auto; contain-intrinsic-size: 0 48px;` and smart client-side pagination.
5. Harden multi-device realtime synchronization in `useRealtimeSync.js` by running incoming WebSocket delta state updates within background transitions (`startTransition`) with optimistic local mutation protection to prevent race conditions or UI stalling when multiple devices operate concurrently.

**Tech Stack:** React 18 (Concurrent Mode, `useTransition`, `useDeferredValue`, `useCallback`, `useMemo`), Tailwind CSS, WebSockets / SSE, Vite, Node.js / Express, OpenLiteSpeed VPS.

**Spec:** Option 1 Architecture approved by the user.

## Global Constraints

- **Pure Light Theme:** Maintain 100% clean, high-contrast light mode UI across all components as mandated in `GEMINI.md`.
- **Zero Rebound:** Never revert or resurrect cancelled penalties or discarded shifts on reload (F5) or multi-device sync.
- **Evidence Before Assertions:** Every optimization must be proven with automated performance and unit tests before claiming completion.
- **No Backend Schema Breaking:** Preserve existing Supabase/PostgreSQL/MariaDB schemas and API contracts (`/api/settings/slice`).

## Review Focus

1. **Month-to-month transition responsiveness:** Switching between November 2026 and December 2026 in Payroll, Lateness, and Attendance must never block button clicks or freeze the UI.
2. **Multi-device simultaneous browsing:** When Device A and Device B open the same page, edits from Device A must broadcast smoothly to Device B without interrupting Device B's active focus or inputs.
3. **Instant wage reflection:** Editing an employee's salary or adding an adjustment must update that employee's payslip and payroll summary immediately without requiring a page reload.
4. **Cache retention across navigation:** Navigating away from Payroll to another page and returning must restore state instantly without recalculating.
5. **No memory leaks:** Multi-cycle LRU caches must cap at a maximum size (e.g. 500 records) to prevent unbounded memory growth.

---

## Tasks

### Task 1: Persistent Multi-Cycle LRU Cache & Surgical Invalidation in DataContext

**Files:**
- Modify: `src/context/DataContext.jsx`
- Create: `tests/multi_cycle_lru_cache_test.mjs`

- [ ] **Step 1: Write failing test in `tests/multi_cycle_lru_cache_test.mjs`**
  - Verify that `computeEmpSummary` caches across multiple months (e.g. both `2026-11` and `2026-12`).
  - Verify that switching from Nov to Dec and back to Nov retrieves Nov from cache with 0ms calculation.
  - Verify that `invalidateEmployeeSummary(empId)` evicts ONLY that specific employee's entries across all months while retaining all other 29 employees.
  - Run `node tests/multi_cycle_lru_cache_test.mjs` to ensure it fails before implementation.

- [ ] **Step 2: Implement Persistent Multi-Cycle LRU Cache in `DataContext.jsx`**
  - In `src/context/DataContext.jsx`, replace `empSummaryFastCacheRef` with a multi-cycle LRU cache map supporting up to 500 keys.
  - Implement and export `invalidateEmployeeSummary(empId, monthStr = null)` and `clearPayrollSummaryCache(empId = null)`.
  - In `saveState`, when an employee's salary, branch details, adjustment, or shift is modified, automatically call `invalidateEmployeeSummary(empId)` surgically.
  - Optimize the internal `shiftClusters` nested loop to use a Map grouped by date (`O(S)` instead of `O(S^2)`).

- [ ] **Step 3: Run the test to verify it passes**
  - Run `node tests/multi_cycle_lru_cache_test.mjs` and confirm 100% pass rate.

- [ ] **Step 4: Commit changes**
  - `git add src/context/DataContext.jsx tests/multi_cycle_lru_cache_test.mjs`
  - `git commit -m "feat(perf): implement persistent multi-cycle LRU cache and surgical invalidation in DataContext"`

---

### Task 2: Non-Blocking Month Transitions with React 18 `useTransition` in PayrollModule

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx`
- Test: `tests/payroll_late_penalty_realtime_sync_test.mjs`

- [ ] **Step 1: Inspect `PayrollModule.jsx` month picker and caching**
  - Identify lines 427-434 where `payrollSummaryFastCache = useMemo(() => new Map(), [monthPicker, ...])` drops cache on every month change.
  - Identify lines 449-465 where `employeesSummariesMap` runs synchronously.

- [ ] **Step 2: Implement Concurrent Transition & Persistent Cache in `PayrollModule.jsx`**
  - Import and initialize `const [isPendingMonthTransition, startMonthTransition] = React.useTransition();`.
  - Wrap month selection buttons (الشهر التالي / الشهر السابق / calendar picker) with `startMonthTransition(() => setMonthPicker(newMonth))`.
  - Remove the cache-wiping `useMemo` for `payrollSummaryFastCache` and use a persistent `useRef` cache or leverage `DataContext`'s multi-cycle LRU cache directly.
  - Add an elegant, subtle skeleton / shimmer indicator (`opacity-75 animate-pulse`) when `isPendingMonthTransition` is true so the user sees a smooth visual cue while buttons remain 100% clickable with 0ms freeze.
  - Add button tactile feedback (`active:scale-95 transition-transform duration-100 ease-out`).

- [ ] **Step 3: Verify with automated test**
  - Run `node tests/payroll_late_penalty_realtime_sync_test.mjs` and `node tests/cancelled_late_penalty_payroll_test.mjs`.

- [ ] **Step 4: Commit changes**
  - `git add src/components/payroll/PayrollModule.jsx`
  - `git commit -m "feat(payroll): non-blocking month transitions with useTransition and persistent caching"`

---

### Task 3: Accelerated Month Transitions & DOM Virtualization in LatePenaltyPolicyModule

**Files:**
- Modify: `src/components/bylaws/LatePenaltyPolicyModule.jsx`
- Test: `tests/late_penalty_policy_load_test.mjs`

- [ ] **Step 1: Analyze `LatePenaltyPolicyModule.jsx` bottlenecks**
  - Line 220-227 loops over all employees running `recalculateEmployeeCycleLateness` synchronously on month switch.
  - The table renders all 345 incidents at once, causing heavy layout recalcs.

- [ ] **Step 2: Implement Transition, Lateness Cycle Cache & CSS Content-Visibility**
  - Add `const [isPendingCycleChange, startCycleChange] = React.useTransition();` for `setSelectedCycleMonth` and branch filtering.
  - Implement a cycle calculation cache ref `cycleCalculationCacheRef` so that re-visiting November or December avoids recalculating 30 employees from scratch.
  - Add client-side smart pagination (25 / 50 / 100 / All, defaulting to 25 or 50) and apply CSS `content-visibility: auto; contain-intrinsic-size: 0 52px;` to table rows.
  - Add tactile active states (`active:scale-95 transition-all`) to all action buttons (تعديل/استثناء، تفعيل الجزاء، تغيير الدورة).

- [ ] **Step 3: Verify with test**
  - Run `node tests/late_penalty_policy_load_test.mjs`.

- [ ] **Step 4: Commit changes**
  - `git add src/components/bylaws/LatePenaltyPolicyModule.jsx`
  - `git commit -m "feat(bylaws): accelerate cycle transitions and optimize table rendering in LatePenaltyPolicyModule"`

---

### Task 4: High-Performance Month Switching & Shift Indexing in AttendanceModule

**Files:**
- Modify: `src/components/attendance/AttendanceModule.jsx`
- Modify: `src/components/attendance/AttendancePunchesModal.jsx`

- [ ] **Step 1: Analyze AttendanceModule shift filtering**
  - Inspect `filteredEmployees` and `shiftsByEmpIdMap` in `AttendanceModule.jsx`.
  - Notice that cycle filtering repeatedly searches through all 1,316 shifts.

- [ ] **Step 2: Implement Pre-Indexed Shift Cycles & Concurrent Transitions**
  - Add `const [isPendingPeriodSwitch, startPeriodSwitch] = React.useTransition();` for period/month controls.
  - Create a date-indexed bucket map `shiftsByDateMap = useMemo(...)` so date checks are `O(1)` instead of array scans.
  - Apply CSS `content-visibility: auto; contain-intrinsic-size: 0 60px;` to shift punch cards and timeline lists.
  - Ensure all navigation buttons provide instantaneous visual feedback (`active:scale-95`).

- [ ] **Step 3: Verify Attendance Module functionality**
  - Run `node tests/permitted_penalties_payroll_sync_test.mjs`.

- [ ] **Step 4: Commit changes**
  - `git add src/components/attendance/AttendanceModule.jsx src/components/attendance/AttendancePunchesModal.jsx`
  - `git commit -m "feat(attendance): fast shift indexing and non-blocking period navigation in AttendanceModule"`

---

### Task 5: Multi-Device Realtime Sync Hardening (Background Entity Merging & Collision Immunity)

**Files:**
- Modify: `src/hooks/useRealtimeSync.js`
- Test: `tests/multi_device_request_rebound_test.mjs`

- [ ] **Step 1: Analyze `useRealtimeSync.js` delta handler**
  - Identify lines 70-300 and lines 910-965 where incoming WebSocket entity changes dispatch `setState`.
  - Verify how background updates can interrupt active UI interactions.

- [ ] **Step 2: Implement Non-Blocking Delta Application & Local In-Flight Protection**
  - Wrap incoming remote WebSocket entity state applications inside `React.startTransition` so incoming live updates from other devices merge with background priority without freezing active inputs or dialogs.
  - Track in-flight local optimistic mutations with a sequence counter (`_localMutationSeqRef`) so that if an older broadcast arrives from another device while local edits are saving, the local active edit is never overwritten or rebounded.
  - Ensure entity patching updates only the specific modified entity in the array (`employees`, `shifts`, `adjustments`, `requests`) rather than forcing a full application re-render.

- [ ] **Step 3: Verify with multi-device test**
  - Run `node tests/multi_device_request_rebound_test.mjs`.

- [ ] **Step 4: Commit changes**
  - `git add src/hooks/useRealtimeSync.js`
  - `git commit -m "feat(sync): harden multi-device realtime sync with background transitions and collision immunity"`

---

### Task 6: Instant Zero-Reload Wage Modification Sync Verification

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx`
- Modify: `src/components/payroll/PayslipPrintModal.jsx`
- Modify: `src/context/DataContext.jsx`
- Create: `tests/instant_wage_modification_sync_test.mjs`

- [ ] **Step 1: Write integration test `tests/instant_wage_modification_sync_test.mjs`**
  - Simulate employee salary modification (e.g. Employee 103 from 8,500 to 9,500 EGP).
  - Simulate adding a bonus and an adjustment.
  - Verify that `computeEmpSummary` immediately returns the updated wage without page reload (0ms).
  - Verify that `employeesSummariesMap` in `PayrollModule` invalidates that employee's summary and shows updated net salary without reload.
  - Run test to verify initial behavior.

- [ ] **Step 2: Connect Wage & Adjustment Handlers to Surgical Invalidation**
  - In `DataContext.jsx`, ensure that any update to `employees`, `adjustments`, or `shifts` invalidates the specific employee's cache entry immediately.
  - In `PayrollModule.jsx`, ensure `selectedEmpModal` and `PayslipPrintModal.jsx` always read the live invalidated summary.

- [ ] **Step 3: Run the test to confirm 100% pass**
  - Run `node tests/instant_wage_modification_sync_test.mjs`.

- [ ] **Step 4: Commit changes**
  - `git add src/components/payroll/PayrollModule.jsx src/components/payroll/PayslipPrintModal.jsx src/context/DataContext.jsx tests/instant_wage_modification_sync_test.mjs`
  - `git commit -m "feat(payroll): zero-reload instant reflection for salary and wage adjustments"`

---

### Task 7: Comprehensive Benchmark, Full Test Suite, Production Build & Live VPS Deployment

**Files:**
- Modify: `GEMINI.md`

- [ ] **Step 1: Run all test suites across the repository**
  - Run all unit and integration tests:
    - `node tests/cancelled_late_penalty_rebound_test.mjs`
    - `node tests/cancelled_late_penalty_payroll_test.mjs`
    - `node tests/payroll_late_penalty_realtime_sync_test.mjs`
    - `node tests/permitted_penalties_payroll_sync_test.mjs`
    - `node tests/late_penalty_policy_load_test.mjs`
    - `node tests/reactivate_cancelled_penalty_test.mjs`
    - `node tests/system_vs_admin_waiver_and_shift_adj_test.mjs`
    - `node tests/tier_recurrence_and_waivers_test.mjs`
    - `node tests/secondment_cycle_isolation_test.mjs`
    - `node tests/employee_termination_lifecycle_test.mjs`
    - `node tests/multi_cycle_lru_cache_test.mjs`
    - `node tests/instant_wage_modification_sync_test.mjs`
  - Confirm 100% pass rate.

- [ ] **Step 2: Benchmark month transition latency**
  - Verify that cached month transitions execute in < 1ms, and uncached month transitions never block the main thread (0ms button lockup).

- [ ] **Step 3: Build production bundle**
  - Run `npm run build` and ensure clean output without errors.

- [ ] **Step 4: Deploy to live VPS**
  - Run `node scripts/deploy_all.cjs`.
  - Verify live health endpoint: `curl.exe -k -s "https://169-58-214-20.sslip.io/api/health"`.
  - Verify live bundle script is loaded by the web app.

- [ ] **Step 5: Update GEMINI.md**
  - Update `GEMINI.md` Active State & Recent Changelog with the performance overhaul and zero-freeze architecture.
