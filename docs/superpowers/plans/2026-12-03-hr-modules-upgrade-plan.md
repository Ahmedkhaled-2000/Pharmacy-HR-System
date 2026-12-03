# HR Modules Upgrade (Credentials, Branch Overlap, Dynamic Payroll Excel & Executive Loans) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix clipping and keyboard navigation in `EmployeeCredentialsModal`, rebuild branch daily fingerprint overlap tracking around job-role grouping + Branch Manager exemption + monthly roster comparison, upgrade the Payroll Excel workbook to live Excel formulas + `SUBTOTAL` filter-safe totals + multi-branch row splitting + per-branch worksheets, and restructure the Executive Loans view to hide zero-loan employees, split Monthly vs. Installment cards, and support safe archival of settled employees.

**Architecture:** Four decoupled vertical slices sharing existing Single-Source-of-Truth engines (`payrollSummaryEngine.js`, `rosterEngine.js`, `server/loans-settlement-core.js`, `server/state-clobber-guard.js`). No destructive PostgreSQL/Supabase schema changes; loan list archival uses a protected JSONB flag (`adminArchivedFromList`) persisted atomically with `withSettingsWriteLock`.

**Tech Stack:** React 18, Vite, CSS (`src/index.css`), ExcelJS (`loadExcelJS`), Node.js Express (`server/hr-backend.js`), `node:test`, Playwright (`@playwright/test`), `oxlint`.

**Spec:** [2026-12-03-hr-modules-upgrade-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-03-hr-modules-upgrade-design.md)

## Global Constraints

- Do NOT modify SQL table schemas in `schema.sql`, `database/schema_postgresql.sql`, or `database/schema_supabase.sql`.
- Preserve Pure Light Theme, `Cairo` / `Tajawal` typography, and `dir="rtl"` behavior; never break global `.modal-card-body` styles for unrelated modals.
- Keep `computeEmployeeSummaryPure` (`src/utils/payrollSummaryEngine.js`) as the single financial truth for payroll and multi-branch splits—zero double counting of loans or fixed allowances.
- Every UI change must honor `:focus-visible`, `prefers-reduced-motion`, and zero clipped interactive controls on `1280×800` and `1366×768` viewports.
- After code modifications, run `graphify update .` (per project rule) plus `npx oxlint --quiet src`, `npm run build`, unit tests (`node --test`), and Playwright E2E checks.

## Review Focus

- **RTL horizontal `scrollLeft` sign variance in Chromium vs. Firefox:** Pressing `ArrowRight` / `ArrowLeft` in a `dir="rtl"` table viewport must use `scrollBy({ left: ... })` cleanly in the visual direction the user expects without getting stuck at `0` or negative clamp bounds.
- **Multi-branch employee financial parity (`SUM(branchRows) === empTotalSummary`):** Splitting a multi-branch or seconded employee into 2+ rows in Sheet 1 must never duplicate `managementAllowance`, `transportAllowance`, `extraAllowance`, `loanDeduction`, or `dailyAllowanceTotal`, and `=ROUND(G*I, 2)` must match `baseEarnings` within `±0.02` EGP.
- **ExcelJS `SUBTOTAL(109, ...)` outside `AutoFilter` range:** Placing the `AutoFilter` across the totals row causes Excel to hide/sort the totals row; the `AutoFilter` range must strictly end at `endDataRow` while the pinned Totals Row sits outside (`row = headerRow - 1` frozen + `endDataRow + 1` bottom).
- **Overnight shifts & cross-midnight roster overlap:** An overnight shift from `selectedDate - 1` (e.g., `19:43 → 00:24`) must be clipped to `[00:00, 00:24]` on `selectedDate` and checked against same-role peers and monthly roster without counting `مدير فرع` or `خدمة توصيل (دليفري)` against `صيدلي`.
- **Safe archival of settled loans vs. future loan requests & sync rebound:** Archiving a fully paid employee (`adminArchivedFromList: true`) must hide only their settled historical loans from the active Executive Loans directory without deleting payroll deductions or blocking a future new loan from making the employee visible again, and must survive stale `SAVE_STATE` pushes via `server/state-clobber-guard.js`.

---

### Task 1: Fix `EmployeeCredentialsModal` Viewport Clipping & RTL Keyboard Navigation

**Files:**
- Modify: `src/index.css:1359-1450` (add scoped `.credentials-modal-card` and `.credentials-table-viewport` rules without altering global `.modal-card-body`)
- Modify: `src/components/employees/EmployeeCredentialsModal.jsx:563-910` (add `viewportRef`, keyboard handler, edge scroll buttons, sticky header, accessible `:focus-visible` region)
- Test: `tests/e2e/credentials_modal.spec.mjs`

**Interfaces:**
- Consumes: existing `EmployeeCredentialsModal` props (`isOpen`, `onClose`, `employees`, `branches`, `state`, `setState`, `saveState`, `showToast`, `openEditEmpModal`).
- Produces: Scoped CSS classes `.credentials-modal-card` and `.credentials-table-viewport` with `scrollTableBy(deltaX)` RTL-safe keyboard handler (`ArrowLeft`, `ArrowRight`, `Home`, `End`, `Escape`).

- [ ] **Step 1: Write the failing Playwright E2E test for `EmployeeCredentialsModal` full visibility & keyboard scroll**

Create `tests/e2e/credentials_modal.spec.mjs`:
```javascript
import { test, expect } from '@playwright/test';

test.describe('EmployeeCredentialsModal visibility & keyboard navigation', () => {
  test('renders 7th actions column unclipped and scrolls horizontally via ArrowLeft/ArrowRight', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    // Navigate to Employees -> Credentials Modal (adjust selector to existing app button)
    await page.getByRole('button', { name: /سجل بيانات دخول|يوزريات الموظفين/i }).click();
    const region = page.getByRole('region', { name: /جدول يوزريات الموظفين/i });
    await expect(region).toBeVisible();

    const editBtn = region.getByRole('button', { name: /تعديل/i }).first();
    await expect(editBtn).toBeAttached();

    await region.focus();
    const beforeScroll = await region.evaluate((el) => el.scrollLeft);
    await page.keyboard.press('ArrowLeft');
    const afterLeft = await region.evaluate((el) => el.scrollLeft);
    const hasOverflow = await region.evaluate((el) => el.scrollWidth > el.clientWidth);
    if (hasOverflow) {
      expect(afterLeft).not.toBe(beforeScroll);
    }
    await expect(editBtn).toBeInViewport();
  });
});
```

- [ ] **Step 2: Run Playwright test to verify it fails on current clipping/no-keyboard behavior**

Run: `npx playwright test tests/e2e/credentials_modal.spec.mjs`
Expected: FAIL because `role="region"` / keyboard scroll is missing and `إجراءات الحساب` is clipped by `overflow: hidden`.

- [ ] **Step 3: Add scoped CSS & implement RTL-safe keyboard horizontal scroll in `src/index.css` and `src/components/employees/EmployeeCredentialsModal.jsx`**
  - In `src/index.css`: add `.credentials-modal-card { max-width: min(1380px, 96vw) !important; width: 96vw !important; }`, `.credentials-table-viewport { overflow-x: auto !important; overflow-y: auto !important; outline: none; scroll-behavior: smooth; }`, `.credentials-table-viewport:focus-visible { box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.35); }` and `@media (prefers-reduced-motion: reduce) { .credentials-table-viewport { scroll-behavior: auto; } }`.
  - In `EmployeeCredentialsModal.jsx`: attach `tableViewportRef`, set `tabIndex={0}`, `role="region"`, `aria-label="جدول يوزريات الموظفين"`, replace `overflow: 'hidden'` on the inner table wrapper with `overflowX: 'auto'`, add `onKeyDown` handling `ArrowLeft`/`ArrowRight` (`scrollBy({ left: delta, behavior: 'smooth' })`, skipping when `e.target.closest('input,select,textarea,button')` is an editable control), `Home`/`End`, and `Escape`, plus sticky `<thead>` and subtle edge scroll buttons when `hasHorizontalOverflow` is true.

- [ ] **Step 4: Run Playwright test and linter to verify pass**

Run: `npx oxlint --quiet src/components/employees/EmployeeCredentialsModal.jsx; npx playwright test tests/e2e/credentials_modal.spec.mjs`
Expected: PASS and 0 lint errors.

- [ ] **Step 5: Commit**

```bash
git add src/index.css src/components/employees/EmployeeCredentialsModal.jsx tests/e2e/credentials_modal.spec.mjs
git commit -m "fix(credentials-modal): unclip actions column and add RTL keyboard horizontal scroll"
```

---

### Task 2: Rebuild Overlap Engine (`branchTimelineEngine.js`) — Branch Manager Exemption, Job-Only Grouping & Monthly Roster Measurement

**Files:**
- Modify: `src/utils/branchTimelineEngine.js:258-625`
- Test: `tests/branch_role_overlap_roster_test.mjs`

**Interfaces:**
- Consumes: `getEmployeeDaySchedule(empId, dateStr, state, targetBranchId)` from `src/utils/rosterEngine.js`, `isBranchMatch` from `src/utils/branchMatcher.js`.
- Produces:
  - `isBranchManagerExempt(employee): boolean`
  - `resolveRoleOverlapGroup(employee, orgSettings = {}): { groupKey: string, groupLabel: string, isExempt: boolean }`
  - `resolveEmployeeDayRosterIntervals(employee, rosters, targetDate, branch, state): { status: 'shift'|'off'|'no_shift'|'unscheduled', intervals: Array<{startMin:number, endMin:number, isOvernight:boolean}> }`
  - Updated `calcSimultaneousOvertime(shifts, rosters, employees, targetDate, branch, liveMinute, graceMinutes, stateOrOptions)` returning role-matched, roster-checked overlap entries (excluding `مدير فرع` and excluding cross-role pairs like `صيدلي` vs `دليفري`).
  - Updated `calcHourlyStaffDensity(shifts, targetDate, branch, employees, liveMinute, roleFilter = 'all')` returning per-hour `roleBreakdown`, `pharmacistCount`, `nonManagerCount`, and `count`.

- [ ] **Step 1: Write the failing unit tests in `tests/branch_role_overlap_roster_test.mjs`**

Test cases to pin verbatim:
1. `مدير فرع` overlapping a `صيدلي` with `overtimeHours: 2` produces `0` overlap errors (`simultaneousOvertimeList.length === 0`), and `مدير فرع` himself having `overtimeHours: 1` is exempt.
2. A `صيدلي` overlapping a `خدمة توصيل (دليفري)` produces `0` overlap errors (`simultaneousOvertimeList.length === 0`).
3. Two employees with the same role (`صيدلي` + `صيدلي`):
   - When **both** are scheduled in `rosters` for `14:00–22:00` and punch `14:00–22:00` → classified as `planned_roster_overlap`, NOT an unplanned error.
   - When Employee A is scheduled `08:00–16:00` in `rosters` but stays until `19:00` (`overtimeHours: 3`) while Employee B (`صيدلي`) is scheduled and present `16:00–23:59` → flagged as unplanned same-role overlap (`simultaneousColleagues` contains ONLY Employee B, `chargeableMinutes === 150` after 30m grace).
4. `calcHourlyStaffDensity` distinguishes `pharmacistCount` from `deliveryCount` so an hour with 1 `دليفري` and 0 `صيدلي` reports `pharmacistGap: true` instead of claiming a pharmacist is present.
5. Overnight shift from `targetDate - 1` (`19:43 → 02:00`) projects its `[00:00, 02:00]` morning segment into `targetDate` coverage and same-role overlap checks.

- [ ] **Step 2: Run unit test to verify it fails**

Run: `node --test tests/branch_role_overlap_roster_test.mjs`
Expected: FAIL because `calcSimultaneousOvertime` currently flags cross-role + Branch Manager and ignores `rosters`.

- [ ] **Step 3: Implement `isBranchManagerExempt`, `resolveRoleOverlapGroup`, `resolveEmployeeDayRosterIntervals`, overnight carry-over, and updated `calcSimultaneousOvertime` / `calcHourlyStaffDensity` / `calcBranchCoverageMetrics` in `src/utils/branchTimelineEngine.js`**

- [ ] **Step 4: Run unit tests to verify pass**

Run: `node --test tests/branch_role_overlap_roster_test.mjs`
Expected: PASS (5/5).

- [ ] **Step 5: Commit**

```bash
git add src/utils/branchTimelineEngine.js tests/branch_role_overlap_roster_test.mjs
git commit -m "feat(branch-timeline): enforce role-only overlap, branch manager exemption, and monthly roster comparison"
```

---

### Task 3: Upgrade Branch Attendance Tracking UI, Roster Ghost Overlay, Role Radar, Print & Excel Export

**Files:**
- Modify: `src/components/branches/BranchAttendanceTimelineModule.jsx`
- Modify: `src/components/branches/BranchTimelineGantt.jsx`
- Modify: `src/components/branches/BranchStaffDensityChart.jsx`
- Modify: `src/components/branches/BranchSimultaneousOvertimeCard.jsx`
- Modify: `src/components/branches/MultiBranchMatrixView.jsx`
- Modify: `src/components/branches/PunchDrilldownModal.jsx`
- Modify: `src/utils/branchTimelineExcelExporter.js`
- Test: `tests/e2e/branch_overlap_timeline.spec.mjs`

**Interfaces:**
- Consumes: `resolveRoleOverlapGroup`, `resolveEmployeeDayRosterIntervals`, `calcSimultaneousOvertime`, `calcHourlyStaffDensity`, `calcBranchCoverageMetrics` from `src/utils/branchTimelineEngine.js`.
- Produces: Role-filtered density chart, Gantt row roster ghost overlay (`row.rosterIntervals`), `Live Role Radar` summary bar, `PunchDrilldownModal` roster-vs-punch comparison, and updated `exportBranchTimelineExcel` + `buildIsolatedTimelinePrintHTML`.

- [ ] **Step 1: Write Playwright E2E test `tests/e2e/branch_overlap_timeline.spec.mjs`**
  - Verify `BranchAttendanceTimelineModule` renders the Live Role Radar (`مدير فرع مستثنى`), role filter pills on `BranchStaffDensityChart`, and does not show false `إضافي متزامن` when only `مدير فرع` or `دليفري` overlaps with `صيدلي`.

- [ ] **Step 2: Run E2E test to verify failure before UI wiring**

Run: `npx playwright test tests/e2e/branch_overlap_timeline.spec.mjs`
Expected: FAIL.

- [ ] **Step 3: Update `BranchAttendanceTimelineModule.jsx` and its 6 child/export files**
  - Pass `state` / `rosters` into `calcSimultaneousOvertime` and `buildEmployeeTimelineData` (attaching `rosterIntervals`, `rosterComplianceStatus`, `roleGroupLabel`, `isBranchManagerExempt`).
  - Render Ghost Roster bars on `BranchTimelineGantt`, role filter pills + pharmacist gap indicator on `BranchStaffDensityChart`, clear same-role explanation + roster deviation details on `BranchSimultaneousOvertimeCard` and `PunchDrilldownModal`, and update `MultiBranchMatrixView`, `buildIsolatedTimelinePrintHTML`, and `branchTimelineExcelExporter.js`.

- [ ] **Step 4: Run E2E test + oxlint**

Run: `npx oxlint --quiet src/components/branches src/utils/branchTimelineEngine.js src/utils/branchTimelineExcelExporter.js; npx playwright test tests/e2e/branch_overlap_timeline.spec.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/branches src/utils/branchTimelineExcelExporter.js tests/e2e/branch_overlap_timeline.spec.mjs
git commit -m "feat(branch-tracking): add role radar, roster ghost overlay, and role-aware density & exports"
```

---

### Task 4: Build Multi-Branch Row Splitter & Dynamic Formula Dataset Builder for Payroll Excel

**Files:**
- Modify: `src/utils/grandPayrollExcelExporter.js:133-538` (extract pure `buildPayrollWorkbookModel` helper + formula row writer)
- Test: `tests/grand_payroll_excel_formulas_and_branches_test.mjs`

**Interfaces:**
- Consumes: `computeEmpSummary(empId, filterFn, monthStr, targetBranchId, sharedIdx, pState)`, `buildCycleDataPartition`, `isBranchMatch`.
- Produces: `export function buildPayrollWorkbookModel({ state, filterFn, mode, monthPicker, customStart, customEnd, computeEmpSummary, computeGrandPayroll })` returning `{ masterRows, branchBuckets, branchComparisonRows, reconciliationDiffs }`, and `export async function generateComprehensivePayrollWorkbook(...)` (returning the `ExcelJS.Workbook` instance so unit tests can inspect every formula, `SUBTOTAL(109, ...)`, `autoFilter`, and worksheet without mocking DOM clicks!).

- [ ] **Step 1: Write failing unit test `tests/grand_payroll_excel_formulas_and_branches_test.mjs` using real `ExcelJS`**

Assertions to pin:
1. A multi-branch employee working in Branch A (`rate=50, 80h`) and Branch B (`rate=60, 40h`) produces **2 separate rows** in `📊 ملخص الرواتب والأجور`, with Branch A's row holding Branch A's hours/rate/earnings and `loanDeduction`/`managementAllowance` only on the primary branch, and `SUM(rowA.netSalary, rowB.netSalary) === totalEmpNetSalary` within `0.01`.
2. Every data row `r` in Sheet 1 and in each Branch Sheet contains real Excel formulas:
   - Col `J`: `ROUND(G{r}*I{r},2)` (or accounting-exact base formula with any leave/rounding adjustment column)
   - Col `K`: `ROUND(H{r}*I{r},2)`
   - Col `P`: `SUM(J{r}:O{r})`
   - Col `U`: `SUM(Q{r}:T{r})`
   - Col `V`: `P{r}-U{r}`
3. A pinned Totals Row sits outside `ws.autoFilter` (at Row 7 above headers + bottom totals row) and uses `SUBTOTAL(109, ...)` for sums, `SUBTOTAL(101, ...)` for average hourly rate, and `SUBTOTAL(103, ...)` for visible employee count.
4. Separate worksheets exist for every branch (`branchSheets.length === activeBranchesWithPayroll.length`) plus `🏢 ملخص تكاليف الفروع` whose totals link by formula directly to each branch sheet's pinned `SUBTOTAL` row.
5. KPI cells at the top of Sheet 1 are formulas referencing the pinned `SUBTOTAL` row (`=G7`, `=J7+K7`, etc.).

- [ ] **Step 2: Run test to verify failure**

Run: `node --test tests/grand_payroll_excel_formulas_and_branches_test.mjs`
Expected: FAIL because `grandPayrollExcelExporter.js` currently writes static values, merges multi-branch employees into 1 row, uses `SUM`, and creates no branch sheets.

- [ ] **Step 3: Implement `buildPayrollWorkbookModel`, `generateComprehensivePayrollWorkbook`, formula-driven Sheet 1, `SUBTOTAL(109,...)` pinned + bottom totals, `AutoFilter`, `Freeze Panes`, `🏢 ملخص تكاليف الفروع`, and per-branch sheets in `src/utils/grandPayrollExcelExporter.js`**

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/grand_payroll_excel_formulas_and_branches_test.mjs`
Expected: PASS (all formula, `SUBTOTAL`, multi-branch split, and branch sheet assertions pass).

- [ ] **Step 5: Commit**

```bash
git add src/utils/grandPayrollExcelExporter.js tests/grand_payroll_excel_formulas_and_branches_test.mjs
git commit -m "feat(payroll-excel): add dynamic formulas, SUBTOTAL filter totals, multi-branch row splitting, and per-branch sheets"
```

---

### Task 5: Backend Atomic Archival Endpoint & Clobber Immunity for Settled Loans (`adminArchivedFromList`)

**Files:**
- Modify: `server/loans-settlement-core.js` (add `archiveSettledEmployeeLoans(loansList, options)` + `unarchiveEmployeeLoans(loansList, options)`)
- Modify: `server/hr-backend.js:5254-5293` (add `POST /api/loans/archive-settled`)
- Modify: `server/state-clobber-guard.js:578-660` (protect `adminArchivedFromList`, `adminArchivedAt`, `adminArchivedBy` from stale `SAVE_STATE` overwrites)
- Modify: `src/utils/stateMerger.js` (merge `adminArchivedFromList` deterministically by timestamp/revision)
- Modify: `src/utils/apiClient.js` (export `apiArchiveSettledLoans`)
- Test: `tests/loans_archive_settled_test.mjs`

**Interfaces:**
- Consumes: `withSettingsWriteLock`, `executeAtomicLoanMutation` patterns in `server/hr-backend.js`.
- Produces: `POST /api/loans/archive-settled` accepting `{ employeeId, loanIds, archived: boolean, reason }`, refusing (`400`) if any target loan still has `remaining > 0.01`, persisting `adminArchivedFromList`, broadcasting `entity:changed` for `loans` and `requests`.

- [ ] **Step 1: Write failing test `tests/loans_archive_settled_test.mjs`**
  - Verify: (a) archiving a settled loan (`amount: 1000, paidAmount: 1000`) sets `adminArchivedFromList: true` while preserving `paidAmount` and `paymentsHistory`; (b) attempting to archive an unpaid loan (`amount: 1000, paidAmount: 400`) throws/rejects; (c) stale `SAVE_STATE` without `adminArchivedFromList` does NOT clear `adminArchivedFromList: true` once set in `existing`; (d) `computeEmployeeLoanDeductionsForPeriod` still reports historical payroll settlement integrity.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test tests/loans_archive_settled_test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `archiveSettledEmployeeLoans`, `POST /api/loans/archive-settled`, `state-clobber-guard.js` protection, `stateMerger.js` rule, and `apiArchiveSettledLoans`**

- [ ] **Step 4: Run test + `node --check` on modified server files**

Run: `node --check server/hr-backend.js; node --check server/state-clobber-guard.js; node --check server/loans-settlement-core.js; node --test tests/loans_archive_settled_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/loans-settlement-core.js server/hr-backend.js server/state-clobber-guard.js src/utils/stateMerger.js src/utils/apiClient.js tests/loans_archive_settled_test.mjs
git commit -m "feat(loans-backend): add atomic settled-loan list archival with clobber immunity"
```

---

### Task 6: Restructure Executive Loans UI (`LoansMedsModule.jsx`) — Hide Zero-Loan Employees, 3-Way Split (Monthly / Installment / Meds) & Safe Removal

**Files:**
- Create: `src/utils/loansDirectoryViewModel.js` (pure, `node:test`-verified 3-way categorization helper: `classifyLoanBucket` -> `'monthly' | 'installment' | 'meds'`, `buildEmployeeLoansBreakdown`, `filterExecutiveLoansDirectory`)
- Create: `src/components/loans/LoanEmployeeCardGrid.jsx` (clean Pure Light cards showing employee 3-bucket breakdown: Monthly loan pill + Installment loan pill + Credit Meds pill + settled archive button)
- Create: `src/components/loans/LoanTypeSplitBoard.jsx` (dedicated separated boards/cards for `💵 السلف الشهرية`, `📅 السلف المقسطة`, and `💊 الأدوية الآجل`)
- Modify: `src/components/loans/LoansMedsModule.jsx:296-390,1285-1388` (filter out zero-loan employees from main directory, wire 3-way breakdown + 5 segmented tabs + `🧹 إزالة من القائمة` + `↩️ استعادة` in Archive tab)
- Test: `tests/loans_executive_restructure_test.mjs`

**Interfaces:**
- Consumes: `apiArchiveSettledLoans` from `src/utils/apiClient.js`, `normalizeLoanSchedule` from `src/utils/loansEngine.js`.
- Produces: `classifyLoanBucket(loan)` (`'monthly' | 'installment' | 'meds'`), `buildEmployeeLoansBreakdown(empLoans)` (`{ monthly, installment, meds, totalDebt, totalPaid, totalRemaining, hasMultipleTypes, isFullySettledAndArchivable }`), and segmented Executive Loans UI (`employees_with_loans` | `monthly_cards` | `installment_cards` | `meds_cards` | `archived_settled`).

- [ ] **Step 1: Write failing test `tests/loans_executive_restructure_test.mjs`**
  - Verify: (a) employees with `0` loans are excluded from the executive directory; (b) an employee holding a Monthly loan + Installment loan + Credit Meds debt produces exact separate totals in `monthly`, `installment`, and `meds` buckets without double counting; (c) an installment `meds` record stays in the `meds` bucket (`isInstallment: true` badge) rather than mixing into cash `installment` loans; (d) `adminArchivedFromList: true` loans move out of the active directory and into `archivedItems` while keeping `remaining === 0` eligibility check; (e) adding a new active loan for a previously archived employee surfaces only the new active loan in the active directory.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test tests/loans_executive_restructure_test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `src/utils/loansDirectoryViewModel.js`, `LoanEmployeeCardGrid.jsx`, `LoanTypeSplitBoard.jsx`, and integrate into `LoansMedsModule.jsx`**

- [ ] **Step 4: Run test + oxlint**

Run: `npx oxlint --quiet src/components/loans src/utils/loansDirectoryViewModel.js; node --test tests/loans_executive_restructure_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/loansDirectoryViewModel.js src/components/loans/LoanEmployeeCardGrid.jsx src/components/loans/LoanTypeSplitBoard.jsx src/components/loans/LoansMedsModule.jsx tests/loans_executive_restructure_test.mjs
git commit -m "feat(loans-ui): hide zero-loan staff, split monthly/installment/meds cards, and add settled list archival"
```

---

### Task 7: Final Verification, Graphify Sync & Build Gate

**Files:**
- Modify: `GEMINI.md` (update Active State & Recent Changelog once implementation completes)
- Run full test suites, `oxlint`, `npm run build`, and `graphify update .`

- [ ] **Step 1: Run all unit & regression tests**

Run: `node --test tests/branch_role_overlap_roster_test.mjs tests/grand_payroll_excel_formulas_and_branches_test.mjs tests/loans_archive_settled_test.mjs tests/loan_deferral_and_due_month_test.mjs tests/loans_auto_settle_and_cycle_test.mjs tests/roster_no_shift_day_type_test.mjs`
Expected: All suites PASS with 0 failures.

- [ ] **Step 2: Run static analysis, production build, and Playwright suite**

Run: `npx oxlint --quiet src; npm run build; npx playwright test tests/e2e/credentials_modal.spec.mjs tests/e2e/branch_overlap_timeline.spec.mjs tests/e2e/loans_executive_restructure.spec.mjs`
Expected: 0 lint errors, clean Vite build, all Playwright tests PASS.

- [ ] **Step 3: Refresh knowledge graph & update `GEMINI.md`**

Run: `graphify update .`
Update `GEMINI.md` changelog with verified file paths, metrics, and test counts.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-03-hr-modules-upgrade-plan.md`. Please review the plan. Which execution approach would you prefer?

- **Subagent-driven** - A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** - I implement every task myself in this session, the way this harness runs work, then one fresh reviewer on the most capable model checks the whole branch. Cheapest and fastest; no independent review until the end.

For this plan I recommend **Subagent-driven**, because the 4 modules span independent UI, ExcelJS financial math, roster-overlap algorithms, and backend persistence guards where per-task verification and independent review prevent subtle cross-module regressions.
