# Implementation Plan: Payroll & Late Penalty Real-Time Synchronization & Zero-Reload Cancellation

**Document:** `docs/superpowers/plans/2026-11-22-payroll-late-penalty-realtime-sync.md`  
**Date:** 2026-11-22  
**Scope:** Real-time synchronization of late penalties in Payroll Module, zero-reload cancellation reflection, cache invalidation in DataContext and PayrollModule, and enterprise healing for all 6 affected employees.  
**Status:** Approved for Implementation  

---

## 1. Problem Statement & Root Cause

1. **Stale Summary Fast-Cache in `DataContext.jsx`:**
   `computeEmpSummary` uses `empSummaryFastCacheRef.current` with a cache key that completely omits `state.lateIncidents`. Any modification (cancelling, waiving, adding) leaves the cache key unchanged, returning the stale summary with old penalty amounts.
2. **Missing Dependencies in `PayrollModule.jsx`:**
   `payrollSummaryFastCache` and `employeesSummariesMap` depend only on `shifts.length` and `adjustments.length`, ignoring `lateIncidents` and `requests`. SPA navigation therefore displays cached stale counts (e.g. 11 incidents instead of 19).
3. **Database vs Dynamic Calculation Discrepancy (6 Employees):**
   `state.lateIncidents` on the server for 6 employees (notably Emp 121) was missing dynamically calculated tier 31-60 incidents, causing a disparity between the Bylaws screen and the Payroll screen until reload.

---

## 2. Proposed Architecture & System Design

```
+-------------------------------------------------------------+
|                Late Penalty Policy Module                   |
|   (Admin waives / cancels incident or overrides deduction)  |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
|                      State Update (setState)                |
|  - state.lateIncidents (status='cancelled', waived=true)     |
|  - state.shifts (latePenaltyExempt=true, waived=true)       |
|  - state.requests (status='cancelled')                      |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
|                     DataContext & Fast-Cache                |
|  - lateIncidentsVersion: dynamic hash of IDs, status & amts |
|  - shiftsVersion: dynamic hash of IDs, waived & penalties   |
|  - fastCacheKey includes lateIncidentsVersion               |
|  - clearPayrollSummaryCache(empId) resets cache on mutation |
+------------------------------+------------------------------+
                               |
                               v
+-------------------------------------------------------------+
|                      Payroll Module & Modal                 |
|  - employeesSummariesMap depends on state.lateIncidents     |
|  - payrollSummaryFastCache includes lateIncidents in key    |
|  - selectedEmpLateIncidents immediately reflects waiver     |
|  - 0ms zero-reload instant reactivity                       |
+-------------------------------------------------------------+
```

---

## 3. Step-by-Step Implementation Tasks

### Task 1: DataContext Cache Invalidation & Dynamic Versioning
- **Files to Modify:** `src/context/DataContext.jsx`
- **Steps:**
  1. Construct deterministic `lateIncidentsVersion` from `empLateIncidentsPool` tracking IDs, statuses, waived flags, deduction minutes, and penalty amounts.
  2. Enhance `shiftsVersion` to track `latePenaltyExempt`, `latePenaltyWaived`, and `penaltyAmount`.
  3. Include `lateIncidentsVersion` in `fastCacheKey`.
  4. Implement `clearPayrollSummaryCache(empId = null)` and expose it via `DataContext` value.

### Task 2: PayrollModule Reactive Dependencies & Cache Keys
- **Files to Modify:** `src/components/payroll/PayrollModule.jsx`
- **Steps:**
  1. Add `state.lateIncidents` and `state.requests` to `payrollSummaryFastCache` dependencies and include `state.lateIncidents?.length` in the cache key.
  2. Add `state.lateIncidents` and `state.requests` to `employeesSummariesMap` dependencies.
  3. Update `selectedEmpLateIncidents` to sanitize waived/cancelled incidents immediately.

### Task 3: PayslipPrintModal Real-Time Alignment
- **Files to Modify:** `src/components/payroll/PayslipPrintModal.jsx`
- **Steps:**
  1. Ensure `empLateIncidents` and `latePenaltyItems` exclude any waived/cancelled incidents synchronously.
  2. Ensure header deduction totals reflect the sanitized list without discrepancies.

### Task 4: Enterprise Healing Script for the 6 Affected Employees
- **Files to Create:** `scripts/reconcile_all_employees_late_penalties.mjs`
- **Steps:**
  1. Fetch live state from VPS (`https://169-58-214-20.sslip.io`).
  2. Run `recalculateEmployeeCycleLateness` for all 30 employees for cycle `2026-11`.
  3. Reconcile all incidents for Emp 121, 105, 116, 1150, 1153, 1155 into `state.lateIncidents` and sanitize shifts.
  4. Commit slices to VPS via `/api/settings/slice`.

### Task 5: Comprehensive Automated Testing
- **Files to Create:** `tests/payroll_late_penalty_realtime_sync_test.mjs`
- **Steps:**
  1. Test cache key invalidation when late incident status is changed to `cancelled`.
  2. Test immediate reflection of penalty waiver in `computeEmpSummary` without reload.
  3. Verify Employee 121 calculation integrity (all 18 active incidents matched).
  4. Run full existing test suite (`25/25` pass).

### Task 6: Production Build & Live VPS Deployment
- **Steps:**
  1. Run `npm run build` to create fresh production assets.
  2. Run `node scripts/deploy_all.cjs` to deploy frontend bundle and backend updates.
  3. Verify live service health via `curl` and HTTPS.
  4. Update `GEMINI.md`.
