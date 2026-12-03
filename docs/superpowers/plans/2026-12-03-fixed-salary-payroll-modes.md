# Fixed Base Salary Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-employee and per-branch switching between `monthly_hourly` and `fixed_salary` (with 3 calculation logics, accrued-to-date & hire-date proration, optional late-penalty policy toggling/stacking, Logic 2 minimum-hours `admin_only` approval requests, Logic 3 grace/late/early-exit minute deductions, full project + DB backup upfront, and 100% SSOT parity across Web, Server, Excel, Print, and Flutter).

**Architecture:** Isolate all fixed-salary math in a pure, cycle-versioned engine (`src/utils/fixedSalaryEngine.js`) plus a shared policy/rate resolver (`src/utils/wagePolicyHelper.js`), wired into `unifiedPayrollEngine.js`, `payrollSummaryEngine.js`, `payrollTimelineHelper.js`, and `grandPayrollExcelExporter.js`. On the backend, `server/fixed-salary-helpers.js` integrates with `biometric-manager.js`, `shifts-mutate-handler.js`, `request-rbac-guard.js`, and `request-decision-executor.js` using `app_settings` JSONB slices and existing `shift_entries`/`requests` tables, and exposes authoritative cycle summaries to `pharma_employee_app`.

**Tech Stack:** React 18, Vite, JavaScript (ESM), Node.js (Express), PostgreSQL (`pg`), ExcelJS, Playwright CLI, Flutter/Dart, `node:test`, `oxlint`.

**Spec:** [2026-12-03-fixed-salary-payroll-modes-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-03-fixed-salary-payroll-modes-design.md)

## Global Constraints

- Preserve existing `monthly_hourly` calculations and closed historical cycles with zero retroactive mutation (`wageHistory` scoped by `effectiveFromCycle`).
- `fixed_salary` rate formula: `dailyRate = round2(monthlyBaseSalary / workDaysPerMonth)`, `hourlyRate = round2(dailyRate / workHoursPerDay)` (gross profile hours, no break subtracted), `minuteRate = hourlyRate / 60`.
- Logic 2 minimum-hours threshold compares against net worked hours **after** deducting contractual `breakHours` (`actualWorkedHours`).
- Completed full cycles anchor gross base earnings at exact `monthlyBaseSalary` across Logics 1, 2, and 3; in-progress cycles and mid-cycle hires accrue accomplished workdays from `max(cycleStart, hireDate)` through `min(cycleEnd, todayStr, terminationDate)`.
- Overtime applies in Logic 2 and Logic 3 only (via existing approval request flow), never in Logic 1.
- Optional `enableLatePenaltyPolicy` in Logic 2 and Logic 3; when enabled in Logic 3, tiered `latePenaltyEngine` fines **stack** with actual strict minute deductions.
- In Logic 3: `paid` permission waives minute deduction and tiered penalty; `unpaid` permission deducts missed minutes at `minuteRate` while waiving tiered penalty; `cancelled` permission restores standard penalty + minute deduction.
- Rejected Logic 2 deficit days display the exact copy: `"لم يتم قضاء عدد الساعات المعتمدة لك"`.
- Maintain Pure Light Theme RTL UI across all web modals and verify with `oxlint`, `npm run build`, `node --test`, and `playwright-cli`.

## Review Focus

1. **Break-hours split contract (`hourlyRate` gross vs. Logic 2 threshold net):** Verify `hourlyRate` divides `dailyRate` by gross `workHoursPerDay`, while Logic 2 threshold compares `actualWorkedHours` (net after `breakHours`) against `requiredHours` (pinned by unit tests in Task 1 & Task 2).
2. **Logic 3 permission states (`paid`, `unpaid`, `cancelled`):** Verify `paid` waives both, `unpaid` deducts minutes while waiving tiered fine, and `cancelled` restores both tiered fine and minute deduction (pinned by tests in Task 2 & Task 4).
3. **28-day / 31-day completed cycles vs. mid-cycle hire & in-progress cutoff:** Verify a 24-workday Feb cycle or 27-workday cycle with 100% attendance equals exact `monthlyBaseSalary`, while a mid-cycle hire in an active cycle accrues only accomplished workdays from `hireDate` to `todayStr` (pinned by tests in Task 2).
4. **Split shifts & post-rejection punch corrections:** Verify multiple shifts on the same date aggregate hours before Logic 2 threshold evaluation, cap Logic 3 daily deductions at `1 * dailyRate`, and auto-clear a `pending`/`rejected` `fixed_day_hours_approval` if a later punch edit meets `requiredHours` (pinned by tests in Task 2 & Task 4).
5. **Excel 23-column live formulas & zero double-deduction:** Verify `fixed_salary` rows do not emit `ROUND(G*I, 2)` in column `J`, map deductions cleanly into `Q` & `R`, and reconcile `V = P - U` and Sheet 7 `branchRollup` with `computeEmployeeSummaryPure` (pinned by tests in Task 7).

---

### Task 0: Pre-Implementation Full Backup (Project Files + Complete Database + Remote Upload + Local PC Download)

**Files:**
- Backup Artifacts (outside repo source edits): Local PC archive folder (e.g., `I:\Backups\PharmaSystem\2026-12-03_pre-fixed-salary\`), VPS/Drive backup via `EnterpriseBackupEngine`, and Git remote tag/branch backup.

- [ ] **Step 1: Verify clean baseline & create Git safety branch + remote push**

Run:
```powershell
git status
git branch backup/pre-fixed-salary-2026-12-03
git tag pre-fixed-salary-2026-12-03
git push origin backup/pre-fixed-salary-2026-12-03
git push origin pre-fixed-salary-2026-12-03
```
Expected: Remote branch and tag pushed cleanly without errors.

- [ ] **Step 2: Archive full project files locally on PC and verify archive integrity**

Run:
```powershell
$dest = "I:\Backups\PharmaSystem\2026-12-03_pre-fixed-salary"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$items = Get-ChildItem -Path "." -Force | Where-Object { $_.Name -notin @("node_modules", ".git", "dist", "build") }
Compress-Archive -Path $items.FullName -DestinationPath "$dest\project_files_2026-12-03.zip" -CompressionLevel Optimal -Force
Get-FileHash "$dest\project_files_2026-12-03.zip" -Algorithm SHA256
```
Expected: Non-empty `project_files_2026-12-03.zip` created locally with printed SHA-256 hash.

- [ ] **Step 3: Trigger full database backup (`scope: 'ALL'`) with remote upload (`pushToDrive: true`) via `hr-backend` / `EnterpriseBackupEngine`**

Run against the active backend (using developer auth token/credentials from `.env` or interactive session):
```powershell
# Call POST /api/system-backups/trigger with { "scope": "ALL", "pushToDrive": true }
# Or run pg_dump directly if DB credentials are configured locally, then verify backupId and drive upload status.
```
Verify: Response returns `success: true`, valid `backupId`, `sha256`, and remote Drive upload confirmation (`driveFileId` / `driveStatus`), plus verify full logical `pg_dump` (custom/plain SQL) covering all 79 tables if direct DB access is active.

- [ ] **Step 4: Download the full database backup locally to the PC and verify SHA-256**

Run:
```powershell
# Download via GET /api/system-backups/download/<backupId> to "$dest\db_full_backup_2026-12-03.json.gz" (and/or save pg_dump .sql/.dump)
# Verify file size > 0 and SHA-256 matches server registry hash before starting Task 1.
```
Expected: Both `project_files_2026-12-03.zip` and the full DB backup exist locally in `$dest` AND remotely (Git remote + Google Drive / VPS archive).

---

### Task 1: Wage Policy Resolver & Fixed Salary Rate Engine

**Files:**
- Create: `src/utils/wagePolicyHelper.js`
- Modify: `src/utils/branchMatcher.js:151-218`
- Modify: `src/utils/unifiedPayrollEngine.js:30-165`
- Modify: `src/utils/adjustmentCalculationEngine.js`
- Modify: `src/utils/latePenaltyEngine.js:229-235`
- Test: `tests/fixed_salary_rates_and_policy_test.mjs`

**Interfaces:**
- Produces in `src/utils/wagePolicyHelper.js`:
  - `resolveEffectiveWagePolicy(emp, branchDetail = null, monthStr = null) -> { wageMode, salaryInput, monthlyBaseSalary, workHoursPerDay, workDaysPerMonth, breakHours, logicType, enableLatePenaltyPolicy, requireMinHoursThreshold, thresholdMode, thresholdValue, graceMinutes, effectiveFromCycle }`
  - `calculateFixedSalaryRates({ monthlyBaseSalary, workDaysPerMonth, workHoursPerDay, breakHours }) -> { monthlySalary, dailyRate, hourlyRate, minuteRate, workHoursPerDay, workDaysPerMonth, breakHours }`
- Consumes in `branchMatcher.js`, `unifiedPayrollEngine.js`, `adjustmentCalculationEngine.js`, `latePenaltyEngine.js`:
  - `calculateRatesAndSalaries({ ...input, wageMode })` preserving exact legacy signature when `wageMode` is omitted or `'monthly_hourly'`.

- [ ] **Step 1: Write the failing test `tests/fixed_salary_rates_and_policy_test.mjs`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEffectiveWagePolicy, calculateFixedSalaryRates } from '../src/utils/wagePolicyHelper.js';
import { calculateRatesAndSalaries } from '../src/utils/branchMatcher.js';
import { getAuthoritativeEmployeeRates } from '../src/utils/unifiedPayrollEngine.js';

test('fixed_salary bypasses numeric <150 / >=2000 heuristic and divides dailyRate by gross workHoursPerDay', () => {
  const rates = calculateFixedSalaryRates({
    monthlyBaseSalary: 1800,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 1
  });
  assert.equal(rates.monthlySalary, 1800);
  assert.equal(rates.dailyRate, 69.23);
  assert.equal(rates.hourlyRate, 8.65); // 69.23 / 8 (gross hours, NOT 7)
  assert.equal(Math.round(rates.minuteRate * 10000) / 10000, Math.round((8.65 / 60) * 10000) / 10000);

  const viaBranchMatcher = calculateRatesAndSalaries({
    salaryInput: 1800,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 1,
    wageMode: 'fixed_salary'
  });
  assert.equal(viaBranchMatcher.monthlySalary, 1800);
  assert.equal(viaBranchMatcher.hourlyRate, 8.65);
});

test('wageHistory isolates closed cycles from later switch to fixed_salary', () => {
  const emp = {
    id: 'e1',
    salary: '650',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6000,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      effectiveFromCycle: '2026-12'
    },
    wageHistory: [
      {
        effectiveFromCycle: '2026-10',
        wageMode: 'monthly_hourly',
        salary: '650',
        workHoursPerDay: '8',
        workDaysPerMonth: '26'
      },
      {
        effectiveFromCycle: '2026-12',
        wageMode: 'fixed_salary',
        salary: '6000',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        fixedSalaryConfig: { monthlyBaseSalary: 6000, workDaysPerMonth: 26, workHoursPerDay: 8, logicType: 'fixed_punch_day', effectiveFromCycle: '2026-12' }
      }
    ]
  };
  const novPolicy = resolveEffectiveWagePolicy(emp, null, '2026-11');
  assert.equal(novPolicy.wageMode, 'monthly_hourly');
  const decPolicy = resolveEffectiveWagePolicy(emp, null, '2026-12');
  assert.equal(decPolicy.wageMode, 'fixed_salary');
  assert.equal(decPolicy.logicType, 'fixed_punch_day');
});

test('getAuthoritativeEmployeeRates honors branch-level fixed_salary config', () => {
  const emp = {
    id: 'e2',
    branchId: 'b1',
    salary: '650',
    wageMode: 'monthly_hourly',
    branchesDetails: [
      { branchId: 'b1', salary: '650', workHoursPerDay: 8, workDaysPerMonth: 26, wageMode: 'monthly_hourly' },
      {
        branchId: 'b2',
        salary: '5200',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'fixed_salary',
        fixedSalaryConfig: { monthlyBaseSalary: 5200, workDaysPerMonth: 26, workHoursPerDay: 8, breakHoursPerDay: 1, logicType: 'fixed_actual_strict', graceMinutes: 15 }
      }
    ]
  };
  const b2Rates = getAuthoritativeEmployeeRates(emp, 'b2', null, '2026-12-03');
  assert.equal(b2Rates.wageMode, 'fixed_salary');
  assert.equal(b2Rates.dailyRate, 200);
  assert.equal(b2Rates.hourlyRate, 25); // 200 / 8 (gross)
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/fixed_salary_rates_and_policy_test.mjs`
Expected: FAIL with module not found `src/utils/wagePolicyHelper.js`.

- [ ] **Step 3: Implement `src/utils/wagePolicyHelper.js` and wire `branchMatcher.js`, `unifiedPayrollEngine.js`, `adjustmentCalculationEngine.js`, `latePenaltyEngine.js`**

- Create `src/utils/wagePolicyHelper.js` implementing `resolveEffectiveWagePolicy` (checking `branchDetail.wageHistory` / `emp.wageHistory` sorted by `effectiveFromCycle <= monthStr`, falling back to `effectiveFromCycle` check against `monthStr` so a future switch does not overwrite an earlier cycle if prior snapshot exists, and defaulting to `'monthly_hourly'`) and `calculateFixedSalaryRates`.
- Update `calculateRatesAndSalaries` in `src/utils/branchMatcher.js` to short-circuit cleanly via `calculateFixedSalaryRates` when `input?.wageMode === 'fixed_salary'`.
- Update `getAuthoritativeEmployeeRates` in `src/utils/unifiedPayrollEngine.js` (and `adjustmentCalculationEngine.js` + `computeLatenessFinancialAmount` in `latePenaltyEngine.js`) to pass `wageMode` and return `{ ...rates, wageMode, fixedPolicy }` using `effectiveDateStr` month cycle.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/fixed_salary_rates_and_policy_test.mjs`
Expected: PASS (3/3).

- [ ] **Step 5: Commit**

```powershell
git add src/utils/wagePolicyHelper.js src/utils/branchMatcher.js src/utils/unifiedPayrollEngine.js src/utils/adjustmentCalculationEngine.js src/utils/latePenaltyEngine.js tests/fixed_salary_rates_and_policy_test.mjs
git commit -m "feat(payroll): add wagePolicyHelper and explicit fixed_salary rate resolution"
```

---

### Task 2: Pure Fixed Salary Calculation Engine (`src/utils/fixedSalaryEngine.js`)

**Files:**
- Create: `src/utils/fixedSalaryEngine.js`
- Test: `tests/fixed_salary_engine_logics_test.mjs`

**Interfaces:**
- Produces `computeFixedSalaryBranchCycle({ emp, branchDetail, monthStr, cycleDates, todayStr, shifts, approvedLeaves, permissionsByDate, lateIncidents, state, otherBranchActiveDates })`:
  - Returns `{ wageMode: 'fixed_salary', logicType, monthlySalary, dailyRate, hourlyRate, minuteRate, accomplishedWorkDaysCount, completedCycle, baseEarnings, absenceDaysCount, absenceDeduction, unpaidLeaveDaysCount, unpaidLeaveDeduction, paidLeaveDaysCount, hoursDeficitDaysCount, fixedHoursDeficitDeduction, pendingHoursApprovalDaysCount, fixedStrictLateMinutes, fixedStrictEarlyMinutes, fixedStrictTimeDeduction, tieredLateDeduction, lateDeduction, approvedOtHours, pendingOtHours, otEarnings, dailyBreakdownByDate }`

- [ ] **Step 1: Write comprehensive failing tests in `tests/fixed_salary_engine_logics_test.mjs`**

Cover all 5 Review Focus contracts + all 3 logics:
1. **Logic 1 (`fixed_full`)**: full cycle pays `monthlyBaseSalary`; 2 unpaid leave days deduct `2 * dailyRate`; punches/absences ignored; overtime = `0`; in-progress cycle + mid-cycle `hireDate` accrues only accomplished workdays from `hireDate` to `todayStr`.
2. **Completed 28-day Feb cycle & 31-day cycle in Logic 2 & 3**: 100% attendance pays exact `monthlyBaseSalary` (not `24/26` or `27/26`), while absences deduct `dailyRate`.
3. **Unapproved-roster fallback**: non-flexible `fixed_salary` employee without an approved monthly roster falls back to `workDaysPerMonth` + `weeklyRestDays` + `workHoursPerDay` instead of `no_shift` = 0 EGP.
4. **Logic 2 (`fixed_punch_day`)**:
   - No threshold: short 2h shift with In+Out earns full day (`0` deficit deduction); no punch past day deducts `dailyRate`.
   - With threshold (e.g., 75% of 8h = 6h) & `breakHours = 1`: shift `09:00..16:30` = 7.5h gross -> **6.5h net after break** (>= 6h passes); shift `09:00..15:30` = 6.5h gross -> **5.5h net after break** (< 6h triggers deficit):
     - `approved` request -> `0` deficit deduction.
     - `rejected` request -> `dailyRate` deducted + reason `"لم يتم قضاء عدد الساعات المعتمدة لك"`.
     - Split shifts `09:00..13:00` (4h) + `15:00..18:00` (3h) = 7h combined >= 6h -> passes at day level.
   - Optional `enableLatePenaltyPolicy`: off -> `0` tiered fine; on -> tiered fine applies.
5. **Logic 3 (`fixed_actual_strict`)**:
   - Scheduled `09:00..17:00`, `graceMinutes = 15`:
     - Arrival `09:14` -> `0` arrival deduction.
     - Arrival `09:20` (exceeded 15m grace, no permission) -> deducts **20 minutes** (from `09:00`, NOT `09:15`) × `minuteRate`.
     - Early exit `16:40` (no permission) -> deducts **20 minutes** × `minuteRate`.
     - Overnight shift `22:00..06:00`, arrival `22:25` (>15m grace) + early out `05:45` -> deducts 25m + 15m = 40m × `minuteRate`.
     - Approved `paid` `late_permission` -> `0` arrival deduction & `0` tiered fine.
     - Approved `unpaid` `late_permission` -> deducts missed minutes (`20 * minuteRate`) while waiving tiered fine.
     - `cancelled` permission -> restores both `20 * minuteRate` AND tiered fine (when `enableLatePenaltyPolicy === true`).
     - `enableLatePenaltyPolicy === true` -> stacks `tieredLateDeduction + strictTimeDeduction`.
     - Daily deduction cap: `dayTimeDeduction <= dailyRate`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/fixed_salary_engine_logics_test.mjs`
Expected: FAIL with module not found `src/utils/fixedSalaryEngine.js`.

- [ ] **Step 3: Implement `src/utils/fixedSalaryEngine.js`**

Write clean, modular helper functions:
- `resolveDayEffectiveSchedule`: uses approved roster if present; falls back to `weeklyRestDays` + `workHoursPerDay` for `fixed_salary` employees lacking an approved roster; respects `otherBranchActiveDates` so another branch's scheduled/worked day is never marked absent here.
- `evaluateCycleSpan`: computes `effectiveStart = max(cycleStart, hireDate)`, `effectiveEnd = min(cycleEnd, todayStr, termDate)`, `isCompletedFullCycle`.
- `evaluateLogic1Day`, `evaluateLogic2Day`, `evaluateLogic3Day` (with overnight minute math, `paid`/`unpaid`/`cancelled` permission inspection, split-shift day aggregation, and daily `min(dailyRate, ...)` cap).

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/fixed_salary_engine_logics_test.mjs`
Expected: PASS (all assertions pass).

- [ ] **Step 5: Commit**

```powershell
git add src/utils/fixedSalaryEngine.js tests/fixed_salary_engine_logics_test.mjs
git commit -m "feat(payroll): implement pure 3-logic fixedSalaryEngine with proration and permission rules"
```

---

### Task 3: Wire Fixed Salary Engine into `payrollSummaryEngine.js`, `payrollPartitionEngine.js`, `payrollTimelineHelper.js`, and `universalCalculationKernel.js`

**Files:**
- Modify: `src/utils/payrollPartitionEngine.js` (`computeEmployeeDataHash` to include `wageMode`, `fixedSalaryConfig`, `hireDate`, and `fixedHoursApprovalStatus`)
- Modify: `src/utils/payrollSummaryEngine.js` (`computeEmployeeSummaryPure` around lines 454, 753-890, 1080-1305, 1401-1614)
- Modify: `src/utils/payrollTimelineHelper.js` (`buildEmployeeMonthTimeline` to annotate fixed-salary rows, daily earnings/deductions, strict minute breakdowns, and `"لم يتم قضاء عدد الساعات المعتمدة لك"`)
- Modify: `src/utils/universalCalculationKernel.js` (`auditEmployeePayrollDeterminism` numeric fields check)
- Test: `tests/fixed_salary_summary_and_timeline_test.mjs`

**Interfaces:**
- Produces in `computeEmployeeSummaryPure` & `buildEmployeeMonthTimeline`:
  - Additional summary fields: `wageMode`, `fixedLogicType`, `enableLatePenaltyPolicy`, `hoursDeficitDaysCount`, `fixedHoursDeficitDeduction`, `pendingHoursApprovalDaysCount`, `fixedStrictLateMinutes`, `fixedStrictEarlyMinutes`, `fixedStrictTimeDeduction`, `tieredLateDeduction`, `unpaidLeaveDeduction`, `accomplishedWorkDaysCount`, `completedCycle`, `fixedDailyBreakdown`.
  - Existing `totalDeduction` includes `absenceDeduction + unpaidLeaveDeduction + fixedHoursDeficitDeduction + fixedStrictTimeDeduction + tieredLateDeduction` (while `monthly_hourly` remains completely unchanged with `absenceDeduction = 0, unpaidLeaveDeduction = 0`).

- [ ] **Step 1: Write failing integration tests in `tests/fixed_salary_summary_and_timeline_test.mjs`**

Assert:
- `computeEmployeeSummaryPure` produces identical `netSalary`, `baseEarnings`, `totalDeduction`, `unpaidLeaveDeduction`, `absenceDeduction`, `fixedHoursDeficitDeduction`, `fixedStrictTimeDeduction` across Logic 1, 2, 3 and matches `buildEmployeeMonthTimeline` row sums.
- Multi-branch employee with `monthly_hourly` in Branch A and `fixed_salary` in Branch B computes each branch independently without cross-branch false absence.
- Rejected Logic 2 deficit day produces timeline row with `statusLabel` / `reason` containing `"لم يتم قضاء عدد الساعات المعتمدة لك"`.
- `computeEmployeeDataHash` changes when `wageMode`, `logicType`, `graceMinutes`, or `fixedHoursApprovalStatus` changes.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/fixed_salary_summary_and_timeline_test.mjs`
Expected: FAIL (`wageMode` / `fixedDailyBreakdown` not yet wired in `payrollSummaryEngine`).

- [ ] **Step 3: Wire `fixedSalaryEngine.js` into `payrollPartitionEngine.js`, `payrollSummaryEngine.js`, `payrollTimelineHelper.js`, and `universalCalculationKernel.js`**

- Keep `monthly_hourly` branch path 100% untouched.
- For `fixed_salary` branches, invoke `computeFixedSalaryBranchCycle`, populate `perBranch[bId]` and top-level summary fields, suppress `latePenaltyEngine` unless `enableLatePenaltyPolicy === true` (and when true in Logic 3, stack `tieredLateDeduction + fixedStrictTimeDeduction`), and gate overtime to Logic 2 & 3 only (`Logic 1 -> approvedOtHours = 0, otEarnings = 0`).
- In `payrollTimelineHelper.js`, enrich timeline rows from `dailyBreakdownByDate` when `wageMode === 'fixed_salary'` so every day displays accurate Arabic breakdown, strict minute deduction details, and rejection message `"لم يتم قضاء عدد الساعات المعتمدة لك"`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/fixed_salary_summary_and_timeline_test.mjs tests/fixed_salary_engine_logics_test.mjs tests/fixed_salary_rates_and_policy_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/utils/payrollPartitionEngine.js src/utils/payrollSummaryEngine.js src/utils/payrollTimelineHelper.js src/utils/universalCalculationKernel.js tests/fixed_salary_summary_and_timeline_test.mjs
git commit -m "feat(payroll): integrate fixedSalaryEngine into summary, partition, timeline, and kernel"
```

---

### Task 4: Server-Side Helpers, Biometric/Shift Deficit Workflow & Atomic Request Decide

**Files:**
- Create: `server/fixed-salary-helpers.js`
- Modify: `server/biometric-manager.js` (hook after shift check-out save)
- Modify: `server/shifts-mutate-handler.js` (hook on `UPSERT_SHIFT` / `CLOSE_LIVE_SHIFT` + admin bypass)
- Modify: `server/request-rbac-guard.js` (`normalizeReqTypeCore` + `admin_only` enforcement for `fixed_day_hours_approval`)
- Modify: `server/request-decision-executor.js` (`approve`/`reject` handling for `fixed_day_hours_approval` + `cancelled` permission re-eval + `manual_punch` admin bypass)
- Modify: `server/adjustment-helpers.js` (honor `wageMode === 'fixed_salary'` rates without `<150` guessing or break deduction)
- Test: `tests/fixed_salary_server_workflow_test.mjs`

**Interfaces:**
- Produces in `server/fixed-salary-helpers.js`:
  - `evaluateShiftFixedHoursDeficit({ emp, shift, dayShifts, state, actorContext, nowIso }) -> { updatedShift, createdOrUpdatedRequest, autoCancelledRequestId }`
- Request contract:
  - `type: 'fixed_day_hours_approval'`, `targetApproval: 'admin_only'`, deterministic daily ID `req_fdh_${emp.id}_${cleanDate}`.

- [ ] **Step 1: Write failing server workflow tests in `tests/fixed_salary_server_workflow_test.mjs`**

Test:
1. Branch manager or biometric check-out closing a short shift (< threshold after break) in Logic 2 generates a single `fixed_day_hours_approval` request (`admin_only`, `pending`).
2. `enforceDecisionRBAC` rejects branch manager approval (`403`) on `fixed_day_hours_approval` and allows owner/admin.
3. Admin `approve` sets `fixedHoursApprovalStatus = 'approved'`; Admin `reject` sets `fixedHoursApprovalStatus = 'rejected'` and `fixedHoursDeficitReason = 'لم يتم قضاء عدد الساعات المعتمدة لك'`.
4. Subsequent punch edit bringing day total hours >= threshold automatically clears `rejected`/`pending` deficit and cancels any open `pending` request.
5. Direct Owner/Admin manual shift upsert bypasses `fixed_day_hours_approval` creation.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/fixed_salary_server_workflow_test.mjs`
Expected: FAIL (`server/fixed-salary-helpers.js` missing).

- [ ] **Step 3: Implement `server/fixed-salary-helpers.js` and wire server handlers**

- Implement `evaluateShiftFixedHoursDeficit` reusing `resolveEffectiveWagePolicy`, `calcRawDurationMinutes`, `resolveEffectiveBreakHours`, and `getEmployeeDaySchedule`.
- Hook into `server/biometric-manager.js`, `server/shifts-mutate-handler.js`, `server/request-rbac-guard.js`, `server/request-decision-executor.js`, and `server/adjustment-helpers.js`.

- [ ] **Step 4: Run tests & server syntax checks**

Run: `node --test tests/fixed_salary_server_workflow_test.mjs; node --check server/fixed-salary-helpers.js; node --check server/request-rbac-guard.js; node --check server/request-decision-executor.js; node --check server/shifts-mutate-handler.js; node --check server/biometric-manager.js`
Expected: PASS and exit code 0 on all `node --check`.

- [ ] **Step 5: Commit**

```powershell
git add server/fixed-salary-helpers.js server/biometric-manager.js server/shifts-mutate-handler.js server/request-rbac-guard.js server/request-decision-executor.js server/adjustment-helpers.js tests/fixed_salary_server_workflow_test.mjs
git commit -m "feat(server): add fixed_day_hours_approval workflow, RBAC guard, and rate parity"
```

---

### Task 5: Employee File & Multi-Branch Financial UI (with Live Simulator)

**Files:**
- Modify: `src/components/employees/EmployeeFileModal.jsx` (per-branch `wageMode` switcher in `branchesDetails`, 3-Logic cards, conditional fields for Logic 2 threshold `%`/`hours` & Logic 3 `graceMinutes` & optional `enableLatePenaltyPolicy`, live daily/hourly/minute preview, "What-If" current-cycle simulator, `wageHistory` append on save)
- Modify: `src/components/employees/EmployeeModal.jsx` (quick-add/edit `wageMode` selector synced cleanly)
- Modify: `src/components/employees/EmployeeSalaryDetailsModal.jsx` (display active `wageMode`, logic badge, and gross-hour fixed rates accurately)
- Modify: `src/components/employees/EmployeeComprehensiveDossierModal.jsx` (sync rate display lines 192-197 with `wagePolicyHelper`)

**Interfaces:**
- Saves `wageMode`, `fixedSalaryConfig`, `wageHistory` on each `branchesDetails[i]` entry and mirrors `branchesDetails[0]` onto root `emp` on save in `EmployeeFileModal.jsx`.

- [ ] **Step 1: Update `EmployeeFileModal.jsx` per-branch financial card state, load/save normalization & `wageHistory` builder**

Ensure loading an existing employee preserves legacy `monthly_hourly` defaults, switching `wageMode` updates UI labels (`سعر الساعة الشهري` <-> `الراتب الأساسي الشهري (ج.م)`), and saving writes `wageMode`, `fixedSalaryConfig`, and appends/updates `wageHistory` entry for the active payroll cycle.

- [ ] **Step 2: Render 3-Logic Radio Cards, optional late-policy toggle (Logic 2 & 3), live rates strip, and What-If Simulator modal/panel**

Use Pure Light Theme tokens (`--surface`, `--primary-dark`, `--border`), RTL-safe grid layout, and call `computeEmployeeSummaryPure` with a simulated employee clone for the instant What-If comparison.

- [ ] **Step 3: Update `EmployeeModal.jsx`, `EmployeeSalaryDetailsModal.jsx`, and `EmployeeComprehensiveDossierModal.jsx`**

Replace hardcoded `hourlyRateInput * workHours` assumptions with `resolveEffectiveWagePolicy` + `calculateRatesAndSalaries(..., { wageMode })`.

- [ ] **Step 4: Run `oxlint` & `npm run build` check**

Run: `npx oxlint --quiet src; npm run build`
Expected: 0 lint errors and clean Vite build.

- [ ] **Step 5: Commit**

```powershell
git add src/components/employees/EmployeeFileModal.jsx src/components/employees/EmployeeModal.jsx src/components/employees/EmployeeSalaryDetailsModal.jsx src/components/employees/EmployeeComprehensiveDossierModal.jsx
git commit -m "feat(ui): add per-branch wageMode switcher, 3-logic config cards, and live simulator"
```

---

### Task 6: Payroll Payslip, Timeline, Print & Requests UI

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx` (salary mode & logic badge, fixed-salary KPI cards, accrued-days indicator, unpaid leave & hours-deficit & strict minute-deduction cards, timeline strict/deficit badges)
- Modify: `src/components/payroll/PayslipPrintModal.jsx` & `src/utils/printHelper.js` (payslip print template adapted per `wageMode` & logic 1/2/3 with `"لم يتم قضاء عدد الساعات المعتمدة لك"` and strict arrival/exit timestamps)
- Modify: `src/components/requests/RequestsModule.jsx` (badge, filter pill, comparison bar: scheduled/required vs. actual hours & daily rate impact, and `admin_only` approve/reject controls for `fixed_day_hours_approval`)

- [ ] **Step 1: Update `PayrollModule.jsx` and `PayslipPrintModal.jsx` / `printHelper.js`**

Render explicit mode/logic headers, replace hourly-only `(hours * rate)` wording for `fixed_salary` employees with `الراتب الثابت الشهري / أجر اليوم / الأيام المنجزة`, and display detailed strict late/early-exit deductions and Logic 2 rejected-day messages (`لم يتم قضاء عدد الساعات المعتمدة لك`).

- [ ] **Step 2: Update `RequestsModule.jsx` for `fixed_day_hours_approval`**

Add type badge (`⏱️ اعتماد أجر يوم (نقص ساعات)`), filter category, and side-by-side hours & daily-wage comparison inside the request card.

- [ ] **Step 3: Run `oxlint` & existing + new tests**

Run: `npx oxlint --quiet src; node --test tests/requests_review_fixes_regression_test.mjs tests/fixed_salary_summary_and_timeline_test.mjs`
Expected: 0 lint errors and all tests PASS.

- [ ] **Step 4: Commit**

```powershell
git add src/components/payroll/PayrollModule.jsx src/components/payroll/PayslipPrintModal.jsx src/utils/printHelper.js src/components/requests/RequestsModule.jsx
git commit -m "feat(ui): adapt payslip, print layout, and requests module for fixed-salary modes"
```

---

### Task 7: Live Excel Export (`src/utils/grandPayrollExcelExporter.js`)

**Files:**
- Modify: `src/utils/grandPayrollExcelExporter.js`
- Test: `tests/fixed_salary_excel_export_test.mjs`

- [ ] **Step 1: Write failing test `tests/fixed_salary_excel_export_test.mjs`**

Verify with ExcelJS workbook generation:
- For `monthly_hourly` rows, existing `ROUND(G*I, 2)` formula in column `J` is preserved.
- For `fixed_salary` rows:
  - Column `J` does NOT use `ROUND(G*I, 2)` and equals `summary.baseEarnings` (via live formula or cell value compatible with `P = J+K+L+M+N+O`).
  - Column `Q` equals `fixedStrictTimeDeduction + tieredLateDeduction`, Column `R` equals `absenceDeduction + unpaidLeaveDeduction + fixedHoursDeficitDeduction`.
  - `U = SUM(Q:T)` and `V = P - U` evaluate identically to `summary.netSalary`.
  - Sheet 7 (`🏢 ملخص تكاليف الفروع`) sums match total `netSalary` across mixed hourly + fixed employees.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/fixed_salary_excel_export_test.mjs`
Expected: FAIL (`J` formula mismatch on `fixed_salary` row).

- [ ] **Step 3: Update `src/utils/grandPayrollExcelExporter.js`**

Conditionally populate column `J` (`baseEarnings`), `Q` (strict + tiered late deductions), `R` (absence + unpaid leave + rejected deficit days), and notes column `W` (displaying `"راتب ثابت - منطق 1/2/3"` + `"لم يتم قضاء عدد الساعات المعتمدة لك"` summary if applicable) without breaking `COLS_PAYROLL = 23` or Sheet 7 references.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/fixed_salary_excel_export_test.mjs tests/grand_payroll_excel_formulas_and_branches_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/utils/grandPayrollExcelExporter.js tests/fixed_salary_excel_export_test.mjs
git commit -m "feat(excel): support fixed-salary live formulas and deductions in grand payroll export"
```

---

### Task 8: Backend Snapshot SSOT & Flutter Mobile App (`pharma_employee_app`)

**Files:**
- Modify: `server/hr-backend.js` (`/api/employee/dashboard-snapshot` & `/api/employee/payroll-summary` returning authoritative `authoritativePayrollSummary` + `authoritativeTimeline` computed via shared JS engines)
- Modify: `pharma_employee_app/lib/data/models/user_model.dart` (parse `wageMode`, `fixedSalaryConfig`, `wageHistory` without numeric guessing when `wageMode` is set)
- Modify: `pharma_employee_app/lib/data/models/salary_slip_model.dart`
- Modify: `pharma_employee_app/lib/core/services/payroll_calculation_service.dart` (prefer server authoritative summary when present + update local fallback `calculateRatesAndSalaries` & `computePayroll` for `fixed_salary` modes)
- Modify: `pharma_employee_app/lib/presentation/screens/ledger/salary_ledger_screen.dart` (display wage mode badge, accrued days, strict time deductions, and `"لم يتم قضاء عدد الساعات المعتمدة لك"` alert)
- Test: `tests/mobile_fixed_salary_snapshot_test.mjs`

- [ ] **Step 1: Write failing backend snapshot test `tests/mobile_fixed_salary_snapshot_test.mjs`**

Verify `/api/employee/dashboard-snapshot` helper returns `authoritativePayrollSummary` and `authoritativeTimeline` matching `computeEmployeeSummaryPure` for `fixed_salary` Logic 1, 2, 3 (even beyond 45 days / full current cycle).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/mobile_fixed_salary_snapshot_test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement backend snapshot summary + update Dart models/services/UI**

Wire `computeEmployeeSummaryPure` & `buildEmployeeMonthTimeline` into the snapshot builder in `server/hr-backend.js`, update `user_model.dart`, `salary_slip_model.dart`, `payroll_calculation_service.dart`, and `salary_ledger_screen.dart`.

- [ ] **Step 4: Run backend test & Flutter static analysis**

Run: `node --test tests/mobile_fixed_salary_snapshot_test.mjs; Push-Location pharma_employee_app; flutter analyze; Pop-Location`
Expected: PASS and 0 Flutter analyzer errors.

- [ ] **Step 5: Commit**

```powershell
git add server/hr-backend.js pharma_employee_app/ tests/mobile_fixed_salary_snapshot_test.mjs
git commit -m "feat(mobile+api): serve authoritative fixed-salary payroll summary and sync Flutter app"
```

---

### Task 9: E2E Browser Verification (`playwright-cli`), Full Test Suite, Build & Graph Update

**Files:**
- Modify/Verify: All modified files from Tasks 1–8
- Update: `graphify-out/` via `graphify update .`

- [ ] **Step 1: Run full regression + fixed-salary unit/integration tests**

Run:
```powershell
node --test tests/fixed_salary_rates_and_policy_test.mjs tests/fixed_salary_engine_logics_test.mjs tests/fixed_salary_summary_and_timeline_test.mjs tests/fixed_salary_server_workflow_test.mjs tests/fixed_salary_excel_export_test.mjs tests/mobile_fixed_salary_snapshot_test.mjs tests/grand_payroll_excel_formulas_and_branches_test.mjs tests/requests_review_fixes_regression_test.mjs
```
Expected: 100% PASS, 0 skipped, 0 failures.

- [ ] **Step 2: Run `oxlint` and production build (`npm run build`)**

Run: `npx oxlint --quiet src; npm run build`
Expected: 0 errors and clean production bundle.

- [ ] **Step 3: Run `playwright-cli` live UI verification on Vite dev/preview server**

Verify visually & interactively via `playwright-cli`:
1. Open Employee File Modal -> switch a branch to `الراتب الثابت الأساسي` -> verify 3-Logic cards, Logic 2 `%`/`hours` fields, Logic 3 `graceMinutes`, optional `enableLatePenaltyPolicy` toggle, live rates preview, and What-If simulator.
2. Open Requests Module -> filter/approve/reject a `fixed_day_hours_approval` request and confirm UI updates.
3. Open Payroll Module & Payslip Print Modal -> verify fixed-salary badge, accrued days, strict minute breakdown, and `"لم يتم قضاء عدد الساعات المعتمدة لك"` message in Pure Light RTL without clipping or console errors.

- [ ] **Step 4: Update project knowledge graph & `GEMINI.md` changelog**

Run: `graphify update .` and append the completion entry to `GEMINI.md` under **Latest State & Changelog**.

- [ ] **Step 5: Final commit**

```powershell
git add GEMINI.md
git commit -m "docs: record fixed-salary payroll modes completion in GEMINI.md"
```
