# HR Attendance, Payroll, Modals & Performance Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix roster rest day conflicts, eradicate false-positive absences caused by rejected overtime, update unexcused absence calculations to 0 paid hours and 0 financial deduction, fix modal stacking z-index hierarchy, remove the auto-heuristic biometric punch request type, and eliminate UI freezes through pagination and optimized sync polling.

**Architecture:** 
- Establish Roster SSOT Sovereignty: when an approved monthly roster or explicit day schedule exists, it takes absolute precedence over static employee weekly rest day profiles.
- Refine shift status regex/matching to distinguish between whole-shift rejection (e.g. photo rejection) and partial overtime rejection, protecting regular attended hours.
- Implement the updated unexcused absence policy: absence days contribute 0 paid hours and 0 negative financial deduction (`0.00 ج.م`), with clear visual absence tagging in payslips, timelines, and summaries.
- Modernize modal layering: portal `ConfirmDialogModal` and `OwnerOverrideModal` directly into `document.body` with elevation `zIndex: 10000005` so they always stack cleanly over open portal dialogs.
- Decommission Auto-Heuristic punch generation in `server/biometric-manager.js` and clean up the UI in `RequestsModule.jsx`.
- Optimize frontend responsiveness by paginating the 800+ requests table and throttling `useRealtimeSync.js` background polling.

**Tech Stack:** React 18, Vite, Node.js (Express), PostgreSQL, IndexedDB, Tailwind CSS.

**Spec:** User requirements conversation 2026-11-14 and root-cause analysis findings.

## Global Constraints
- Preserve 100% multi-screen parity across all four screens (Authoritative SSOT, Financial Summary, Payroll Timeline, Attendance Punches Modal).
- Maintain all 41 calculation rigor tests passing (`scripts/test_calculation_engines_rigor.mjs`).
- Never introduce `NaN`, `null`, or undefined values into financial summaries.
- Keep all existing database schemas backwards-compatible without dropping active production columns.

## Review Focus
1. An employee with an approved roster scheduling a shift on Friday must never show Friday as an off day or display the "عمل في يوم راحة مجدول" badge.
2. A shift with approved regular hours and rejected overtime (`حضور معتمد (إضافي مرفوض)`) must count as fully attended regular hours and never register as an unexcused absence.
3. An unexcused absence day must produce exactly 0 hours, 0 financial deduction, and display `غير مدفوع (0 س / 0.00 ج.م)` in payslips and timelines.
4. Clicking "اعتماد الساعات الإضافية المعلقة" in `AttendancePunchesModal` must display the confirmation or owner password modal above the punches modal, never beneath it.
5. Paginating the requests table must preserve all search, status filters, bulk selection, and batch approval features without degradation.

---

### Task 1: Roster SSOT Sovereignty for Weekly Rest Days & Shift Overrides

**Files:**
- Modify: `src/utils/periodEngine.js:905-930`
- Modify: `src/utils/payrollTimelineHelper.js:210-225`
- Modify: `src/context/DataContext.jsx:1610-1625`
- Test: `scripts/test_roster_ssot_sovereignty.mjs`

**Interfaces:**
- Consumes: `getEmployeeDaySchedule(empId, dateStr, state)` from `src/utils/rosterEngine.js`.
- Produces: Correct `isScheduledOffDay` boolean in timeline and summary engines without fallback pollution when a custom day schedule exists.

- [ ] **Step 1: Write the failing test for Employee 103 (Rawan)**

Create `scripts/test_roster_ssot_sovereignty.mjs` asserting that Employee 103's Friday (2026-10-30) is recognized as a working shift with `isScheduledOffDay: false` and without `⚡ عمل في يوم راحة مجدول`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/test_roster_ssot_sovereignty.mjs`
Expected: FAIL showing `isScheduledOffDay: true` or `isWorkOnOffDay: true`.

- [ ] **Step 3: Implement Roster SSOT Sovereignty**

In `src/utils/periodEngine.js`:
Only evaluate `employee.weeklyRestDays` if `!daySchedule || daySchedule.isFallback === true`. When `daySchedule` exists and is a specific roster item (`daySchedule.isOff === false` or `daySchedule.type === 'shift'`), do NOT override with profile rest days.
Apply identical logic in `src/utils/payrollTimelineHelper.js` and `src/context/DataContext.jsx`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/test_roster_ssot_sovereignty.mjs`
Expected: PASS with 0 rest day conflicts on Friday 2026-10-30 for Employee 103.

- [ ] **Step 5: Commit changes**

```bash
git add src/utils/periodEngine.js src/utils/payrollTimelineHelper.js src/context/DataContext.jsx scripts/test_roster_ssot_sovereignty.mjs
git commit -m "fix(roster): enforce roster ssot sovereignty over static profile rest days"
```

---

### Task 2: Shift Status Filtering Immunity & Overtime Rejection Disambiguation

**Files:**
- Modify: `src/context/DataContext.jsx:1620-1635`
- Modify: `src/utils/payrollTimelineHelper.js:225-245`
- Test: `scripts/test_shift_status_immunity.mjs`

**Interfaces:**
- Consumes: `shift.statusLabel`, `shift.status`, `shift.rejectedOvertime`, `shift.hours`.
- Produces: True positive shift attendance for shifts with `حضور معتمد (إضافي مرفوض)`.

- [ ] **Step 1: Write the failing test for Employee 121 (Sherif)**

Create `scripts/test_shift_status_immunity.mjs` asserting that Employee 121 has 0 unexcused absences for November 2026 cycle on dates `2026-11-01` and `2026-11-08`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/test_shift_status_immunity.mjs`
Expected: FAIL showing 2 absence days for Employee 121.

- [ ] **Step 3: Implement precise status label matching**

In `src/context/DataContext.jsx` line 1624:
Replace naive `s.statusLabel.includes('مرفوض')` with strict rejection checks:
```javascript
const isEntireShiftRejected = Boolean(
  s.isRejectedPhoto ||
  s.status === 'rejected_photo' ||
  s.status === 'cancelled' ||
  (typeof s.statusLabel === 'string' && (
    s.statusLabel.includes('ملغي') ||
    s.statusLabel.includes('رفض الصورة') ||
    s.statusLabel.includes('بصمة ملغاة') ||
    s.statusLabel === 'مرفوض' ||
    s.status === 'rejected'
  ))
);
if (isEntireShiftRejected) return false;
```
Ensure that `s.rejectedOvertime === true` or `statusLabel.includes('إضافي مرفوض')` is explicitly treated as attended regular hours.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/test_shift_status_immunity.mjs`
Expected: PASS with `absenceDaysCount: 0` for Employee 121.

- [ ] **Step 5: Commit changes**

```bash
git add src/context/DataContext.jsx src/utils/payrollTimelineHelper.js scripts/test_shift_status_immunity.mjs
git commit -m "fix(attendance): disambiguate overtime rejection from whole shift cancellation"
```

---

### Task 3: Unexcused Absence Policy: 0 Paid Hours, 0 Financial Deductions

**Files:**
- Modify: `src/utils/payrollTimelineHelper.js:465-502`
- Modify: `src/context/DataContext.jsx:2172-2185`
- Modify: `src/components/payroll/PayslipPrintModal.jsx:770-820`
- Modify: `src/components/payroll/PayrollModule.jsx:885-896`
- Test: `scripts/test_unexcused_absence_policy.mjs`

**Interfaces:**
- Consumes: Absence occurrences in date range.
- Produces: `absenceDeduction: 0`, `earnings: 0`, with `statusLabel: '🚫 غياب بدون إذن'`, `financialStatus: 'غير مدفوع (0 س / 0.00 ج.م)'`.

- [ ] **Step 1: Write the failing test for Absence Policy**

Create `scripts/test_unexcused_absence_policy.mjs` checking that an employee with an absence day receives 0 hours, 0 deduction amount, and net salary is not reduced by negative daily rates.

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/test_unexcused_absence_policy.mjs`
Expected: FAIL showing negative `earnings: -dailyRate` and `absenceDeduction > 0`.

- [ ] **Step 3: Implement Zero-Deduction Absence Policy**

In `src/utils/payrollTimelineHelper.js`:
Set `earnings: 0` instead of `-dailyRate`, and `financialStatus: 'غير مدفوع (0 س / 0.00 ج.م)'`.
In `src/context/DataContext.jsx`:
Keep `absenceDaysCount` for operational visibility, but set `absenceDeduction = 0` (or remove negative penalty from net salary).
In `src/components/payroll/PayslipPrintModal.jsx`:
Update absence item display to show `0.00 ج.م` with label `غير مدفوع (0 س / 0.00 ج.م)`.
In `src/components/payroll/PayrollModule.jsx`:
Display: `🚫 غياب بدون إذن: عدد X يوم (غير مدفوع - 0 س)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/test_unexcused_absence_policy.mjs`
Expected: PASS with 0 deduction amount and 0 added hours.

- [ ] **Step 5: Commit changes**

```bash
git add src/utils/payrollTimelineHelper.js src/context/DataContext.jsx src/components/payroll/PayslipPrintModal.jsx src/components/payroll/PayrollModule.jsx scripts/test_unexcused_absence_policy.mjs
git commit -m "feat(payroll): update unexcused absence policy to 0 paid hours and 0 financial deduction"
```

---

### Task 4: High-Elevation Modal Portal & Stacking Hierarchy for Overtime Approval

**Files:**
- Modify: `src/components/common/ConfirmDialogModal.jsx:70-95`
- Modify: `src/components/common/OwnerOverrideModal.jsx:100-125`
- Modify: `src/components/attendance/AttendancePunchesModal.jsx:2055-2085`
- Test: Build verification & DOM inspection

**Interfaces:**
- Consumes: `showConfirm`, `executeWithOwnerGuard` from `UIContext`.
- Produces: Modals rendered via `createPortal(..., document.body)` with `zIndex: 10000005`.

- [ ] **Step 1: Write test for modal portal existence and z-index**

Verify that `ConfirmDialogModal` and `OwnerOverrideModal` render directly at `document.body` level with `zIndex >= 10000000`.

- [ ] **Step 2: Implement Portals & Overtime Approval Flow**

In `src/components/common/ConfirmDialogModal.jsx` and `src/components/common/OwnerOverrideModal.jsx`:
Wrap return statement in `createPortal(..., document.body)`.
Set container `zIndex: 10000005 !important`.
In `src/components/attendance/AttendancePunchesModal.jsx`:
Ensure `handleApproveAllPendingOvertime` chains `executeWithOwnerGuard` and `showConfirm` so that the prompt displays cleanly on top of `AttendancePunchesModal`.

- [ ] **Step 3: Verify build and modal stacking**

Run: `npm run build`
Expected: PASS without compilation errors.

- [ ] **Step 4: Commit changes**

```bash
git add src/components/common/ConfirmDialogModal.jsx src/components/common/OwnerOverrideModal.jsx src/components/attendance/AttendancePunchesModal.jsx
git commit -m "fix(ui): elevate confirmation and owner override modals via portal to top z-index"
```

---

### Task 5: Decommissioning Auto-Heuristic Biometric Mapping Requests

**Files:**
- Modify: `server/biometric-manager.js:3110-3185, 8570-8665`
- Modify: `src/components/requests/RequestsModule.jsx:6025-6090`
- Modify: Script to clean existing requests: `scripts/purge_auto_heuristic_requests.mjs`
- Test: `scripts/test_purge_auto_heuristic_requests.mjs`

**Interfaces:**
- Consumes: Biometric device punch sync.
- Produces: Unmapped punches are logged without generating auto-heuristic approval requests.

- [ ] **Step 1: Write script to identify and purge `req_dev_punch_` requests**

Create `scripts/purge_auto_heuristic_requests.mjs` targeting existing `req_dev_punch_` records from `state.requests` and database.

- [ ] **Step 2: Disable Auto-Heuristic generation in `server/biometric-manager.js`**

Disable or comment out the auto-request generator blocks (lines 3114-3176 and 8576-8656) so unrecognized punches do not create clutter in `requests`.
In `src/components/requests/RequestsModule.jsx`:
Remove the Auto-Heuristic card preview and filter option.

- [ ] **Step 3: Execute purge script and verify 0 remaining requests**

Run: `node scripts/purge_auto_heuristic_requests.mjs`
Expected: 6 requests removed; count of `req_dev_punch_` becomes 0.

- [ ] **Step 4: Commit changes**

```bash
git add server/biometric-manager.js src/components/requests/RequestsModule.jsx scripts/purge_auto_heuristic_requests.mjs
git commit -m "refactor(biometric): decommission auto-heuristic request generator and purge stale requests"
```

---

### Task 6: UI Performance Optimization: Windowed Requests Table & Polling Throttle

**Files:**
- Modify: `src/hooks/useRealtimeSync.js:500-530`
- Modify: `src/components/requests/RequestsModule.jsx:4790-4850`
- Test: Verify render count and polling interval

**Interfaces:**
- Consumes: `filteredRequests` in `RequestsModule.jsx` and polling timer in `useRealtimeSync.js`.
- Produces: Paginated request view (50 items/page) and relaxed polling interval (15s instead of 3.5s) to eliminate main thread UI lockup.

- [ ] **Step 1: Implement Pagination Controls in `RequestsModule.jsx`**

Add `currentPage` state (default 1) and `pageSize` (default 50) with pagination controls (Next, Prev, Page count). Slice `filteredRequests` so only 50 rows render in the DOM at any given time.

- [ ] **Step 2: Optimize Background Polling in `useRealtimeSync.js`**

Increase fallback polling interval from 3.5 seconds to 15 seconds when visible, and only re-fetch the 7MB settings payload when version/timestamp actually increments.

- [ ] **Step 3: Verify performance with production build**

Run: `npm run build`
Expected: PASS with clean bundle output.

- [ ] **Step 4: Commit changes**

```bash
git add src/hooks/useRealtimeSync.js src/components/requests/RequestsModule.jsx
git commit -m "perf(ui): paginate requests table and throttle sync polling to prevent ui freezing"
```

---

### Task 7: Universal System-Wide Verification & Screen Parity Audit

**Files:**
- Run: `scripts/test_calculation_engines_rigor.mjs`
- Run: `scripts/verify_all_screens_complete.mjs`
- Run: `scripts/test_enterprise_integrity_guards.mjs`
- Run: `graphify update .`

- [ ] **Step 1: Execute 41 Rigor Tests**

Run: `node scripts/test_calculation_engines_rigor.mjs`
Expected: 41 / 41 PASSED.

- [ ] **Step 2: Execute Multi-Screen Parity Audit**

Run: `node scripts/verify_all_screens_complete.mjs`
Expected: 31 / 31 EMPLOYEES HAVE 100% PARITY ACROSS ALL 4 SCREENS.

- [ ] **Step 3: Update Architecture Knowledge Graph**

Run: `graphify update .`
Expected: Knowledge graph synchronized.

- [ ] **Step 4: Final Git Integration & Status Check**

Run: `git status`
Expected: Clean working tree.
