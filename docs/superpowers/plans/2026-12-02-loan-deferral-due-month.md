# Loan Due-Month Control & Deferral Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable per-month deferral (with optional cascading shift of remaining installments), due-month editing across monthly & installment loans (in Request Preview, Edit Loan, and Convert modals), smart accountant-chosen overpayment allocation (`fifo` vs `tail`), unfrozen-ended-cycle rollback/reassignment, and clear "deferred to month YYYY-MM" visibility in Payroll, Payslips, Excel exports, and Employee Portal.

**Architecture:** Extend the shared pure engine in `server/loans-settlement-core.js` (consumed by both `src/utils/loansEngine.js` and `server/payroll-loans-daemon.js`) with backward-compatible `installmentSchedule[]`, `deferralsLog[]`, `dueMonth`, and `allocationMode` semantics. Route deferrals, schedule updates, and cash overpayments through atomic lock-protected endpoints in `server/hr-backend.js` guarded by `server/state-clobber-guard.js` and `src/utils/stateMerger.js`, while exposing `deferredLoansBreakdown` cleanly across payroll summaries, prints, Excel, and UI modals.

**Tech Stack:** Node.js (ESM), Express + PostgreSQL (`public.app_settings` JSONB & `public.requests`), Socket.IO, React 18, Vite, `node:test` / `node:assert/strict`, `oxlint`.

**Spec:** [2026-12-02-loan-deferral-due-month-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-02-loan-deferral-due-month-design.md)

## Global Constraints

- Preserve PostgreSQL schemas (`public.app_settings` JSONB `data->'loans'` / `data->'requests'` and `public.requests.payload`); no standalone SQL loan tables.
- Maintain 100% client/server calculation parity via `server/loans-settlement-core.js` (`src/utils/loansEngine.js` and `server/payroll-loans-daemon.js`).
- Backward compatibility (`Lazy Normalization`): existing loans without `installmentSchedule[]` or `dueMonth` and old manual payments without `allocationMode` (`tail` legacy behavior) must continue working identically with zero forced migration.
- Cycle freeze lock: treat a month `m` as frozen when `Boolean(orgSettings?.payrollPeriodFrozen?.[m]?.isFrozen || orgSettings?.payrollPeriodFrozen?.[m]?.frozen)`. Block deferring/moving from or to any frozen month; allow moving from or to any unfrozen ended cycle with automatic `payroll_auto` reversal on `fromMonth`.
- Protect all loan edits, deferrals, and payments via `executeWithOwnerGuard` (`lockApproveLoans`) on the client and `resolveVerifiedActorContext` + `withSettingsWriteLock` + `decisionRevision` bump on the server.
- Never allow `payroll-loans-daemon.js` or stale `SAVE_STATE` payloads to re-deduct a deferred month or resurrect a `revertedAutoPaymentId`.

## Review Focus

- **Mid-stream installment deferral with prior paid months:** Deferring installment #2 (`2026-11` → `2027-01`) on a 3-month loan where #1 (`2026-10`) is already `paid` must keep #1 `paid` at `2026-10` while shifting #2 and #3 to `2027-01` and `2027-02`.
- **Deferring an expired, daemon-settled unfrozen cycle (`pay_auto`):** Reversing `pay_auto_2026-11_<id>` must drop `2026-11` deduction to `0`, restore `remainingAmount`, record `revertedAutoPaymentId` in `deferralsLog` and `_deletedIds`, and remain un-settled across subsequent `checkAndAutoSettleExpiredPayrollLoans` daemon runs and stale `SAVE_STATE` pushes.
- **Overpayment (`fifo` vs `tail`) followed by deferral:** Paying `700` on a `3×500` loan with `fifo` marks #1 `paid` and reduces #2 to `300` (`#3 = 500`), whereas `tail` marks #1 `paid`, keeps #2 at `500`, and reduces #3 to `300`; deferring #2 afterwards keeps #2's adjusted amount and blocks deferring #1.
- **Moving to an ended, daemon-settled, unfrozen past cycle (`toMonth < activeMonth`):** Allowed when `!isCycleFrozen(toMonth)` and rejected when `isCycleFrozen(toMonth)`; if `payrollLoanSettlements[toMonth]?.settled === true`, the endpoint records `pay_auto_<toMonth>_<id>` (or updates `toMonth` settlement) so `toMonth` payroll and `paidAmount` stay balanced.
- **Payroll Web Worker hash invalidation:** Changing `dueMonth`, `firstInstallmentMonth`, `installmentSchedule`, or `deferralsLog` must alter `computeEmployeeDataHash` in `src/utils/payrollPartitionEngine.js` so `PayrollModule.jsx` immediately recomputes `loansDeduction` and `deferredLoansBreakdown`.

---

## 💡 اقتراحات هندسية ذكية (Value-Add Enhancements Built Into the Plan)

1. **جدول زمني مصغر داخل صف السلفة (`Mini Timeline Pills`):** عرض شارات مصغرة لحالة الشهور (`10✅ 11⏸️→12 12⏳ 01⏳`) في نافذة تفاصيل السلفة وبوابة الموظف ليرى المحاسب والموظف الخريطة الزمنية بنظرة واحدة دون فتح سجل الدفعات.
2. **معاينة حية «قبل ← بعد» مع حساب صافي الأثر (`Live Before/After Impact Preview`):** داخل نافذة التأجيل ونافذة السداد الزائد، إظهار مقارنة فورية لقيمة القسط القادم والقسط الأخير والمبلغ المسترد من الدورة المنتهية قبل الضغط على تأكيد.
3. **قيد إلغاء تلقائي في `_deletedIds` + `revertedAutoPaymentId`:** لمنع أي جهاز أوفلاين قديم من إحياء إيصال `pay_auto` تم إرجاعه للموظف أثناء المزامنة (`stateMerger.js` + `state-clobber-guard.js`).

---

### Task 1: Shared Core Scheduling, Deferral & Overpayment Engine

**Files:**
- Modify: `server/loans-settlement-core.js:178-401,720-960`
- Modify: `src/utils/loansEngine.js:21-32`
- Modify: `server/payroll-loans-daemon.js:194-205`
- Create: `tests/loan_deferral_and_due_month_test.mjs`

**Interfaces:**
- Produces (on `createLoansEngine(...)`, re-exported by `src/utils/loansEngine.js` & `server/payroll-loans-daemon.js`):
  - `isCycleFrozen(monthStr: string, orgSettings: object) -> boolean`
  - `normalizeLoanSchedule(loan: object, orgSettings?: object) -> { schedule: Array<ScheduleItem>, dueMonth: string, firstInstallmentMonth: string|null, startMonth: string }`
  - `applyLoanDeferral(loan: object, options: { fromMonth: string, toMonth: string, shiftRemaining?: boolean, reason?: string, actorName?: string, nowIso?: string, orgSettings?: object }) -> { updatedLoan: object, revertedAutoPaymentId: string|null, settledNewMonthPayment: object|null }` (throws descriptive `Error` on frozen/invalid/paid target)
  - `applyLoanScheduleUpdate(loan: object, updates: { date?: string, amount?: number, loanType?: string, monthsCount?: number, monthlyDeduction?: number, dueMonth?: string, firstInstallmentMonth?: string, notes?: string, actorName?: string, nowIso?: string, orgSettings?: object }) -> { updatedLoan: object, revertedAutoPaymentIds: string[] }`
  - `applyManualPaymentToSchedule(loan: object, options: { amount: number, targetMonth: string, allocationMode?: 'fifo'|'tail', date?: string, note?: string, nowIso?: string, orgSettings?: object }) -> { updatedLoan: object, payRecord: object, nextInstallmentPreview: object|null, lastInstallmentPreview: object|null }`
  - `previewManualPaymentAllocation(loan: object, options: { amount: number, targetMonth: string, orgSettings?: object }) -> { currentMonthDue: number, isOverpayment: boolean, isFullPayoff: boolean, nextInstallmentBefore: object|null, fifoPreview: object, tailPreview: object }`
  - Extended `computeEmployeeLoanDeductionsForPeriod(empId, targetMonth, state, targetBranchId)` returning `{ totalDeduction, items, deferredItems, hasLoans }`

- [ ] **Step 1: Write failing unit tests in `tests/loan_deferral_and_due_month_test.mjs`**

Cover the 5 Review Focus scenarios + monthly due-month override + legacy lazy normalization:
```js
import assert from 'node:assert/strict';
import {
  computeEmployeeLoanDeductionsForPeriod,
  normalizeLoanSchedule,
  applyLoanDeferral,
  applyLoanScheduleUpdate,
  applyManualPaymentToSchedule,
  previewManualPaymentAllocation,
  autoSettlePeriodLoans,
  checkAndAutoSettleExpiredPayrollLoans
} from '../src/utils/loansEngine.js';
import {
  computeEmployeeLoanDeductionsForPeriod as daemonComputeLoans,
  checkAndAutoSettleExpiredPayrollLoans as daemonCheckExpired
} from '../server/payroll-loans-daemon.js';

// Test 1: Monthly loan dueMonth decoupled from creation date + deferral shows deferredItems in original month
// Test 2: Installment 3x500 (2026-10, 11, 12) with 10 paid -> defer 11 to 2027-01 (shiftRemaining=true) keeps 10 paid, moves 11->2027-01, 12->2027-02, shows deferredItems in 2026-11
// Test 3: Deferring expired daemon-settled unfrozen cycle (2026-11) removes pay_auto_2026-11_*, restores remainingAmount, daemon re-run does not re-settle 2026-11; frozen cycle throws Error
// Test 4: Overpayment 700 on 3x500 in fifo vs tail mode + subsequent deferral of installment #2 preserves adjusted 300 EGP and blocks deferring paid #1
// Test 5: Moving loan into ended, daemon-settled, unfrozen past cycle succeeds and settles/reflects cleanly; frozen target throws Error
// Test 6: Single-installment move (shiftRemaining=false) allows two installments in same month and sums both in computeEmployeeLoanDeductionsForPeriod
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/loan_deferral_and_due_month_test.mjs`
Expected: FAIL with `SyntaxError` or `does not provide an export named 'normalizeLoanSchedule'`.

- [ ] **Step 3: Implement `isCycleFrozen`, `normalizeLoanSchedule`, `applyLoanDeferral`, `applyLoanScheduleUpdate`, `previewManualPaymentAllocation`, `applyManualPaymentToSchedule`, and `deferredItems` support in `server/loans-settlement-core.js`**

Key algorithmic rules:
- `isCycleFrozen(monthStr, orgSettings)`: returns `Boolean(orgSettings?.payrollPeriodFrozen?.[monthStr]?.isFrozen || orgSettings?.payrollPeriodFrozen?.[monthStr]?.frozen)`.
- `getEmployeeUnifiedLoans`: preserve `dueMonth`, `firstInstallmentMonth`, `startMonth` (where `dueMonth = l.dueMonth || l.firstInstallmentMonth || l.startMonth || getPayrollMonthForDate(loanDate, orgSettings)` — DO NOT force `firstInstallmentMonth = null` to override `l.dueMonth` on `monthly` loans), plus `installmentSchedule` and `deferralsLog`.
- `normalizeLoanSchedule(loan, orgSettings)`:
  - If `Array.isArray(loan.installmentSchedule) && loan.installmentSchedule.length > 0`, clone and reconcile against `paymentsHistory` (`payroll_auto` receipts match `entry.dueMonth === pMonth` and mark `status: 'paid'`, `paidAmount: entry.amount`, `paymentId: p.id`; manual payments with `targetMonth` + `allocationMode` or legacy tail reconcile `paidAmount`/`manualPaidAmount` deterministically if not already reflected).
  - Otherwise build `monthsCount` items starting from `effectiveStartMonth` (`last = total - (monthsCount - 1) * monthlyDeduction` when `monthsCount > 1`), then allocate `paymentsHistory` (`payroll_auto` to matching month; manual payments chronologically for `fifo` or legacy tail).
- `applyLoanDeferral`: validate `fromMonth !== toMonth` and `!isCycleFrozen(fromMonth)` and `!isCycleFrozen(toMonth)`; revert any `isAutoPayrollPayment(p, fromMonth)` receipt and record `revertedAutoPaymentId`; shift target entry (and all non-`paid` entries with `installmentNumber >= target.installmentNumber` when `shiftRemaining !== false`, validating no collision with `paid` entries); update `dueMonth`/`startMonth`/`firstInstallmentMonth`, append to `deferralsLog`, bump `decisionRevision`, `scheduleUpdatedAt`, `decisionUpdatedAt`, `updatedAt`. If `isCycleEnded(toMonth)` and `orgSettings?.payrollLoanSettlements?.[toMonth]?.settled === true`, build `pay_auto_${toMonth}_${loan.id}` so `toMonth` remains consistent.
- `applyManualPaymentToSchedule`: enforce `allocationMode` (`'fifo'` or `'tail'`) for surplus over current `targetMonth` installment due, update `installmentSchedule` item `paidAmount`/`status`, append `payRecord` to `paymentsHistory`, recompute `paidAmount`/`remainingAmount`/`status`, and bump `decisionRevision`/`scheduleUpdatedAt`.
- `computeEmployeeLoanDeductionsForPeriod`: evaluate `normalizeLoanSchedule(loan, orgSettings).schedule`:
  - Active `items`: any schedule entry where `entry.dueMonth === activeMonth` (or `autoPayrollRecord` exists for `activeMonth`) and remaining due for that entry > 0 (or `autoPayrollRecord` exists). Sum multiple entries if `shiftRemaining: false` stacked two installments onto `activeMonth`.
  - `deferredItems`: from `loan.deferralsLog`, any entry where `d.fromMonth === activeMonth` and not overridden by an active deduction for that same installment in `activeMonth`; construct item with `deductedThisMonth: 0`, `isDeferred: true`, `deferredFrom: d.fromMonth`, `deferredTo: d.toMonth`, `deferralReason: d.reason || ''`, `typeLabel` indicating deferred status.
- Export all new functions from `createLoansEngine` return object, `src/utils/loansEngine.js`, and `server/payroll-loans-daemon.js`.
- Also update `inspectLoansSettlementPreview` (`server/loans-settlement-core.js:545-556`) to inspect actual `schedule` `dueMonth` values rather than assuming contiguous `addMonthsToMonthStr(startM, i)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node tests/loan_deferral_and_due_month_test.mjs && node tests/loans_auto_settle_and_cycle_test.mjs`
Expected: PASS (all assertions in both test files pass).

- [ ] **Step 5: Commit**

```bash
git add server/loans-settlement-core.js src/utils/loansEngine.js server/payroll-loans-daemon.js tests/loan_deferral_and_due_month_test.mjs
git commit -m "feat(loans-core): add installmentSchedule, deferral rollback, fifo/tail overpayment, and deferredItems"
```

---

### Task 2: Payroll Partition Hash Busting & Summary Engines

**Files:**
- Modify: `src/utils/payrollPartitionEngine.js:770-775`
- Modify: `src/utils/payrollSummaryEngine.js:1306-1315,1593-1597`
- Modify: `src/utils/unifiedPayrollEngine.js:586-599,720-725`
- Modify: `tests/loan_deferral_and_due_month_test.mjs` (add Payroll summary + hash tests)

**Interfaces:**
- Consumes: `computeEmployeeLoanDeductionsForPeriod` (`deferredItems`) from Task 1.
- Produces:
  - `summaryResult.deferredLoansBreakdown` (`Array<DeferredLoanItem>`) in `computeEmployeeSummaryPure` (`src/utils/payrollSummaryEngine.js`) and `calculateAuthoritativeCycleSummary` (`src/utils/unifiedPayrollEngine.js`).
  - Updated `computeEmployeeDataHash` including `dueMonth`, `firstInstallmentMonth`, `startMonth`, `scheduleUpdatedAt`, `deferralsLog?.length`, and `installmentSchedule` signature.

- [ ] **Step 1: Add failing tests for `computeEmployeeSummaryPure` (`deferredLoansBreakdown`) and `computeEmployeeDataHash` invalidation**

Assert that after `applyLoanDeferral`, `computeEmployeeDataHash` produces a different string and `computeEmployeeSummaryPure` returns `loanDeduction === 0` and `deferredLoansBreakdown.length === 1` with `deferredTo === '2026-12'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/loan_deferral_and_due_month_test.mjs`
Expected: FAIL (`deferredLoansBreakdown` undefined / hash unchanged).

- [ ] **Step 3: Implement hash & summary updates**

- In `src/utils/payrollPartitionEngine.js:772-773`, include `dueMonth`, `firstInstallmentMonth`, `startMonth`, `scheduleUpdatedAt`, `deferralsLog?.length || 0`, and `installmentSchedule` serialized `dueMonth:status:paidAmount` in `mix(...)` for both `loans` and `reqs`.
- In `src/utils/payrollSummaryEngine.js:1312-1314` and `1595`, extract `const deferredLoansBreakdown = loanCalculation.deferredItems || [];` and expose `deferredLoansBreakdown` on `summaryResult`.
- In `src/utils/unifiedPayrollEngine.js:587-598` and `721`, capture `loansBreakdown` and `deferredLoansBreakdown` and return them on the summary object.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node tests/loan_deferral_and_due_month_test.mjs && node tests/payroll_partition_performance_parity_test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/utils/payrollPartitionEngine.js src/utils/payrollSummaryEngine.js src/utils/unifiedPayrollEngine.js tests/loan_deferral_and_due_month_test.mjs
git commit -m "feat(payroll-engine): expose deferredLoansBreakdown and bust worker cache hash on schedule changes"
```

---

### Task 3: Server Atomic Endpoints, Decision Side-Effects, Clobber Immunity & API Client

**Files:**
- Modify: `server/hr-backend.js` (add `POST /api/loans/defer`, `POST /api/loans/update-schedule`, `POST /api/loans/record-payment`)
- Modify: `server/request-decision-executor.js:264-301`
- Modify: `server/state-clobber-guard.js:27-44,577-655`
- Modify: `src/utils/stateMerger.js` (loan/request merge & `revertedAutoPaymentId` stripping)
- Modify: `src/utils/apiClient.js:770-795`
- Modify: `tests/request_side_effects_and_clobber_immunity_test.mjs` (or add clobber + decision tests in `tests/loan_deferral_and_due_month_test.mjs`)

**Interfaces:**
- Consumes: `applyLoanDeferral`, `applyLoanScheduleUpdate`, `applyManualPaymentToSchedule`, `normalizeLoanSchedule` from `server/loans-settlement-core.js` (Task 1).
- Produces:
  - Server endpoints:
    - `POST /api/loans/defer` body `{ key, loanId, requestId?, fromMonth, toMonth, shiftRemaining?, reason? }` -> `{ ok, loan, settingsVersion }`
    - `POST /api/loans/update-schedule` body `{ key, loanId, requestId?, updates }` -> `{ ok, loan, settingsVersion }`
    - `POST /api/loans/record-payment` body `{ key, loanId, requestId?, amount, targetMonth, allocationMode?, note?, date? }` -> `{ ok, loan, payRecord, settingsVersion }`
  - Client helpers in `src/utils/apiClient.js`: `apiDeferLoan(payload, options)`, `apiUpdateLoanSchedule(payload, options)`, `apiRecordLoanPayment(payload, options)`.

- [ ] **Step 1: Inspect `server/hr-backend.js` around `/api/rosters/save` and `/api/requests/decide` (`withSettingsWriteLock`, auth guard, Redis invalidation, `io.emit`) to mirror exact pattern**

Run: `git grep -n "rosters/save\|withSettingsWriteLock" -- server/hr-backend.js`

- [ ] **Step 2: Write failing tests for server decision executor `dueMonth` persistence + `state-clobber-guard` + `smartMergeStates` protection against stale `SAVE_STATE` resurrecting a reverted `pay_auto` receipt**

Add tests in `tests/loan_deferral_and_due_month_test.mjs` invoking `applyServerRequestDecisionSideEffects`, `protectApprovedSideEffectsAgainstStaleClobber`, and `smartMergeStates`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `node tests/loan_deferral_and_due_month_test.mjs`
Expected: FAIL (`dueMonth` missing on `approvedLoan` / stale `pay_auto` resurrected).

- [ ] **Step 4: Implement server endpoints, executor updates, clobber guards, and `apiClient.js` helpers**

- `server/request-decision-executor.js:264-301`: propagate `dueMonth`, `firstInstallmentMonth`, `startMonth` from `overrides` or `decidedRequest`, build initial `installmentSchedule` via `normalizeLoanSchedule`, and copy to both `approvedLoan` and `decidedRequest`.
- `server/hr-backend.js`: implement `POST /api/loans/defer`, `POST /api/loans/update-schedule`, and `POST /api/loans/record-payment` guarded by `resolveVerifiedActorContext` (`admin` / `owner` / `higher_management`), executing inside `withSettingsWriteLock`, updating matching records in `settings.loans` and `settings.requests`, appending `revertedAutoPaymentId` to `settings._deletedIds`, saving via `saveSettingsToStorage`, invalidating Redis cache, and emitting `entity:changed` (`loans`, `requests`).
- `server/state-clobber-guard.js` & `src/utils/stateMerger.js`: include `scheduleUpdatedAt` in `getServerDecisionTimestampMs`; in `protectCollection('loans')` and `requests` merge, collect all `revertedAutoPaymentId` from `deferralsLog` (and `_deletedIds`) and strip them from incoming/merged `paymentsHistory` while recalculating `paidAmount`/`remainingAmount`.
- `src/utils/apiClient.js`: export `apiDeferLoan`, `apiUpdateLoanSchedule`, `apiRecordLoanPayment`.

- [ ] **Step 5: Run tests & syntax checks**

Run: `node tests/loan_deferral_and_due_month_test.mjs && node tests/request_side_effects_and_clobber_immunity_test.mjs && node --check server/hr-backend.js server/request-decision-executor.js server/state-clobber-guard.js`
Expected: PASS and 0 syntax errors.

- [ ] **Step 6: Commit**

```bash
git add server/hr-backend.js server/request-decision-executor.js server/state-clobber-guard.js src/utils/stateMerger.js src/utils/apiClient.js tests/loan_deferral_and_due_month_test.mjs
git commit -m "feat(loans-api): add atomic defer/schedule/payment endpoints and clobber immunity"
```

---

### Task 4: Employee Loans Details, Deferral Modal, Overpayment Choice UI & Edit Modal

**Files:**
- Create: `src/components/loans/LoanDeferralModal.jsx`
- Create: `src/components/loans/LoanOverpaymentChoicePanel.jsx`
- Modify: `src/components/loans/LoansMedsModule.jsx:475-572,644-790,1270-1720`

**Interfaces:**
- Consumes: `normalizeLoanSchedule`, `applyLoanDeferral`, `previewManualPaymentAllocation`, `isCycleFrozen` (`src/utils/loansEngine.js`) and `apiDeferLoan`, `apiUpdateLoanSchedule`, `apiRecordLoanPayment` (`src/utils/apiClient.js`).
- Produces:
  - `LoanDeferralModal` props: `{ loan, orgSettings, activePayrollMonth, onConfirmDefer, onClose, isSubmitting }`
  - `LoanOverpaymentChoicePanel` props: `{ loan, targetMonth, paymentAmount, preview, selectedMode, onSelectMode }`

- [ ] **Step 1: Create `src/components/loans/LoanDeferralModal.jsx`**

Includes:
- Monthly mode: shows current `dueMonth`, target month input (`YYYY-MM`), frozen-month warning badge when `isCycleFrozen(toMonth)` is true, auto-settlement rollback alert if `fromMonth` has `pay_auto`, optional reason, live Before → After summary.
- Installment mode: dropdown of `schedule` items (disables `paid` and `isCycleFrozen(entry.dueMonth)` items with clear `✅ مسدد` / `🔒 دورة مجمدة` labels), target month input (`YYYY-MM`), checkbox `ترحيل باقي الأقساط التالية تلقائياً` (default `true`), live Before → After table preview computed via `applyLoanDeferral` in `useMemo`, and submit button disabled on validation error.

- [ ] **Step 2: Create `src/components/loans/LoanOverpaymentChoicePanel.jsx`**

Includes:
- Always displays **target current month** (`targetMonth`, selectable from active/unsettled schedule months) and **next month card** (`nextInstallmentBefore` amount & month).
- When `preview.isOverpayment && !preview.isFullPayoff`, displays two selectable cards (`fifo`: ترحيل الفائض لتخفيض القسط التالي مباشرة | `tail`: خصم الفائض من آخر السلفة / الذيل) with exact computed numbers for the **next month** and **last month** under each option.

- [ ] **Step 3: Wire `LoansMedsModule.jsx`**

- In Employee Loans Details table (`lines 1332-1431`):
  - Compute schedule via `normalizeLoanSchedule(l, state.orgSettings || {})`.
  - Display due month badge (`📅 استحقاق: YYYY-MM` for monthly, `📅 القسط القادم: YYYY-MM (i/N)` for installment) + amber deferral badge (`⏳ مؤجل من MM ← MM`) + compact mini timeline pills for installments.
  - Add `⏳ تأجيل / ترحيل` button (`rem > 0`) guarded by `executeWithOwnerGuard({ lockKey: 'lockApproveLoans', ... })`, calling `apiDeferLoan` (with fallback optimistic state update & `saveState` if offline).
  - Upgrade inline payment section (`lines 1435-1487`) & `handleRecordPayment` (`lines 460-572`) to compute `previewManualPaymentAllocation`, render `LoanOverpaymentChoicePanel`, require explicit `fifo`/`tail` choice on overpayment, and persist via `apiRecordLoanPayment` (plus local state update).
- In Edit Loan Modal (`lines 644-728` and `1535-1649`):
  - Always show `📅 شهر استحقاق السلفة (دورة الخصم)` (`type="month"`) for **both** `monthly` and `installment` loans; stop `editDate` `onChange` from silently overwriting a manually customized `editFirstMonth` (offer a quick `"ربط بشهر التاريخ"` button instead).
  - Validate unfrozen cycles and persist via `apiUpdateLoanSchedule` (with `applyLoanScheduleUpdate` parity).
- In Convert-to-Installments Modal (`lines 730-790`):
  - Validate unfrozen cycles and persist via `apiUpdateLoanSchedule`.

- [ ] **Step 4: Run lint & build check**

Run: `npx oxlint --quiet src/components/loans/ && npm run build`
Expected: 0 lint errors and clean Vite build.

- [ ] **Step 5: Commit**

```bash
git add src/components/loans/LoanDeferralModal.jsx src/components/loans/LoanOverpaymentChoicePanel.jsx src/components/loans/LoansMedsModule.jsx
git commit -m "feat(loans-ui): add deferral modal, due-month display/editing, and overpayment fifo/tail choice"
```

---

### Task 5: Loan Request Preview Due-Month Editing (`RequestsModule` & `BranchManagerView`)

**Files:**
- Modify: `src/components/requests/RequestsModule.jsx:1608-1626,2540-2578,6138-6160,6530-6730,8645-8665` (plus state initialization where `isEditingLoan`/`loanCustomType` are initialized)
- Modify: `src/hooks/useRequestsManager.js:900-935`
- Modify: `src/components/branch-manager/BranchManagerView.jsx:4085-4115,4410-4435`

**Interfaces:**
- Consumes: `getPayrollMonthForDate` (`src/utils/periodEngine.js`), `apiSubmitRequestDecision` (`src/utils/apiClient.js`).
- Produces: `customLoanData` including `{ amount, loanType, installmentsCount, monthlyDeduction, dueMonth, firstInstallmentMonth, startMonth, adminNotes, isModified }`.

- [ ] **Step 1: Locate `loanCustomType` / `setLoanCustomAmount` state initialization in `RequestsModule.jsx`**

Run: `git grep -n "setLoanCustomAmount\|loanCustomType" -- src/components/requests/RequestsModule.jsx`

- [ ] **Step 2: Update `RequestsModule.jsx` and `useRequestsManager.js`**

- Add `loanCustomDueMonth` state initialized from `req.dueMonth || req.firstInstallmentMonth || req.startMonth || getPayrollMonthForDate(reqDate, state.orgSettings || {})`.
- Show `شهر الاستحقاق / بدء الخصم المتوقع` in the loan preview summary card (`lines 6530-6548`).
- Add `📅 شهر الاستحقاق / أول قسط` (`type="month"`) inside the edit panel (`lines 6630-6715`) **and** as an inline quick-edit selector for Higher Management so it works for **both `monthly` and `installment`**.
- Update approval condition (`line 8651`) to pass `customLoanData` whenever `isEditingLoan || amountChanged || dueMonthChanged`, and map `dueMonth` / `firstInstallmentMonth` / `startMonth` in `handleApprove` (`lines 1608-1626`, `2540-2578`) and `useRequestsManager.js:900-935`.
- In `BranchManagerView.jsx:4410-4435`: display the requested/scheduled due month read-only in the branch preview card.

- [ ] **Step 3: Run lint & request tests**

Run: `npx oxlint --quiet src/components/requests/ src/hooks/useRequestsManager.js src/components/branch-manager/ && node tests/request_timestamps_and_preview_controls_test.mjs && node tests/request_side_effects_and_clobber_immunity_test.mjs`
Expected: PASS and 0 lint errors.

- [ ] **Step 4: Commit**

```bash
git add src/components/requests/RequestsModule.jsx src/hooks/useRequestsManager.js src/components/branch-manager/BranchManagerView.jsx
git commit -m "feat(requests-ui): allow due-month editing in loan request preview for monthly and installment loans"
```

---

### Task 6: Payroll Screen, Payslips, Excel Export & Employee Portal Deferred Visibility

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx:158-165,1735-1748,2274-2326`
- Modify: `src/components/payroll/PayslipPrintModal.jsx:430-440,1988-2025`
- Modify: `src/utils/printHelper.js:750-762,1836-1869`
- Modify: `src/utils/grandPayrollExcelExporter.js:955-1010`
- Modify: `src/components/employee-portal/EmployeePortalView.jsx:7508-7515,7700-7710`
- Modify: `src/components/employee-portal/EmployeeLoansModule.jsx:725-765,825-855`
- Modify: `src/components/employees/EmployeeComprehensiveDossierModal.jsx:2933-2976`

**Interfaces:**
- Consumes: `computeEmployeeLoanDeductionsForPeriod` (`items`, `deferredItems`) and `summary.deferredLoansBreakdown`.

- [ ] **Step 1: Update Payroll & Print views (`PayrollModule.jsx`, `PayslipPrintModal.jsx`, `printHelper.js`)**

- Keep `loansDeduction` strictly equal to active deductions (`items`).
- Combine/display `deferredItems` (`summary.deferredLoansBreakdown || loansCalc.deferredItems || []`):
  - In `PayrollModule.jsx`: show an amber badge on the employee row (`⏸️ مؤجلة لشهر YYYY-MM`) when `empSum.deferredLoansBreakdown?.length > 0`, show an informational card in employee details, and render the loans table whenever `loansBreakdown.length > 0 || deferredLoansBreakdown.length > 0` with deferred rows showing `-0.00 ج.م` and `⏸️ مؤجلة من YYYY-MM إلى YYYY-MM`.
  - In `PayslipPrintModal.jsx` and `printHelper.js`: render section `ثالثاً: السلف ومشتريات الأدوية والأقساط` whenever `empLoans.length > 0 || deferredLoans.length > 0`, showing deferred rows clearly as `0.00 ج.م` with status badge `⏸️ مؤجلة لشهر YYYY-MM`.

- [ ] **Step 2: Update Excel Exporter (`grandPayrollExcelExporter.js`), Employee Portal (`EmployeePortalView.jsx`, `EmployeeLoansModule.jsx`) & Dossier (`EmployeeComprehensiveDossierModal.jsx`)**

- `grandPayrollExcelExporter.js`: check `loanCalc.deferredItems` when no active `matchItem` exists for `activeTargetMonth`, setting `statusDesc = '⏸️ مؤجلة إلى شهر ' + defMatch.deferredTo` and `periodDed = 0`.
- `EmployeePortalView.jsx`: in both salary breakdown sections (`lines 7509` and `7701`), render `summary.deferredLoansBreakdown` rows (`⏸️ سلفة/قسط مؤجل إلى شهر YYYY-MM — خصم 0.00 ج.م`).
- `EmployeeLoansModule.jsx` & `EmployeeComprehensiveDossierModal.jsx`: display effective `dueMonth` / next installment month and deferral status badge (`⏳ مؤجلة إلى YYYY-MM`).

- [ ] **Step 3: Run payroll parity tests & lint**

Run: `npx oxlint --quiet src && node tests/payroll_screen_vs_payslip_parity_test.mjs && node tests/loans_auto_settle_and_cycle_test.mjs && node tests/loan_deferral_and_due_month_test.mjs`
Expected: PASS and 0 lint errors.

- [ ] **Step 4: Commit**

```bash
git add src/components/payroll/PayrollModule.jsx src/components/payroll/PayslipPrintModal.jsx src/utils/printHelper.js src/utils/grandPayrollExcelExporter.js src/components/employee-portal/EmployeePortalView.jsx src/components/employee-portal/EmployeeLoansModule.jsx src/components/employees/EmployeeComprehensiveDossierModal.jsx
git commit -m "feat(payroll-portal): display deferred loans notice and zero-deduction badge across payslips, Excel, and portal"
```

---

### Task 7: Final Full Verification, Production Build & Knowledge Graph Sync

**Files:**
- Verify all modified files & update `GEMINI.md` changelog after execution.

- [ ] **Step 1: Run full relevant test suite**

Run: `node tests/loan_deferral_and_due_month_test.mjs && node tests/loans_auto_settle_and_cycle_test.mjs && node tests/request_side_effects_and_clobber_immunity_test.mjs && node tests/payroll_screen_vs_payslip_parity_test.mjs && node tests/payroll_partition_performance_parity_test.mjs`
Expected: All test suites PASS (`0` failures).

- [ ] **Step 2: Run full static lint, server syntax check, and production Vite build**

Run: `node --check server/hr-backend.js server/loans-settlement-core.js server/payroll-loans-daemon.js server/request-decision-executor.js server/state-clobber-guard.js && npx oxlint --quiet src && npm run build`
Expected: `0` oxlint errors, `0` syntax errors, `dist/` built cleanly.

- [ ] **Step 3: Update Knowledge Graph & Project Memory**

Run: `graphify update .` and update the **Latest State & Changelog** section in `GEMINI.md`.

- [ ] **Step 4: Final Commit**

```bash
git add GEMINI.md graphify-out/
git commit -m "docs: record loan deferral and due-month engine implementation in GEMINI.md and graphify"
```
