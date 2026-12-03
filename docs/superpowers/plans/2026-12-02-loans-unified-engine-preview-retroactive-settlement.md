# Loans Unified Engine, Settlement Preview & Retroactive Settlement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify client and server loan-deduction calculation into a single canonical module, block premature auto-settlement of unended payroll cycles, add an interactive preview & selective confirmation modal before applying auto-settlements, fix freeze/unfreeze and `requests`-only accounting gaps, and support discovering and settling retroactive loans placed on previously ended cycles.

**Architecture:** Extract all pure loan-unification, deduction-calculation, preview-inspection, and settlement/reversion logic into a zero-dependency ESM core at `server/loans-settlement-core.js` (deployed automatically to VPS containers by `scripts/deploy_all.cjs`). Both `server/payroll-loans-daemon.js` (using Egypt time and `orgSettings`-only cycle logic) and `src/utils/loansEngine.js` (injecting `periodEngine.js` and `timeEngine.js`) delegate to this core, while `LoansMedsModule.jsx` opens `LoanAutoSettlementModal.jsx` to inspect both regular ended cycles and retroactive loans in already-ended/already-settled cycles while strictly locking unended active cycles to preview-only mode.

**Tech Stack:** React 18, Vite, Node.js (ESM), `node:test`, `node:assert/strict`, Socket.IO, `oxlint`.

**Spec:** User requirements in conversation (`2026-12-02`): fix loans system gaps, block premature cycle closure, add pre-apply installments preview, unify server & frontend engine, and open a settlement modal when retroactive loans are entered on ended/past cycles.

## Global Constraints

- **VPS Deployment Packaging (`scripts/deploy_all.cjs`):** Only `server/*.js` files are copied into `hr-backend-server:/app/server/` and `/app/`. Therefore `server/loans-settlement-core.js` MUST NOT import anything outside `server/*.js` (and ideally has zero external imports, receiving `periodEngine`/`timeEngine` adapters via dependency injection).
- **Additive Schema & Data Preservation (`AGENTS.md`):** Do not modify PostgreSQL schemas or break legacy `auto_payroll` / `payroll_auto` payment records in `paymentsHistory`.
- **Single-Cycle & Retroactive Integrity:** A cycle with `nowIso < ${cycleRange.endDate}T23:59:59` MUST NEVER be auto-settled from the button or daemon.
- **Pure Light UI & Arabic RTL:** `LoanAutoSettlementModal.jsx` uses the existing `.modal-backdrop`, `.modal-content.card`, `.bylaws-table`, `.badge`, and CSS variables (`--surface`, `--surface-muted`, `--border`, `--text`, `--muted`, `--primary`).
- **Owner Guard Preservation:** Executing settlements from `LoansMedsModule.jsx` MUST continue routing through `executeWithOwnerGuard({ lockKey: 'lockApproveLoans', ... })` when provided.

## Review Focus

- **Retroactive loan on an already-settled & frozen past cycle:** A loan added with `date` or `firstInstallmentMonth` in `2026-10` when `payrollLoanSettlements['2026-10'].settled === true` and `payrollPeriodFrozen['2026-10'].isFrozen === true` must still appear in the modal under the retroactive ended-cycles list with a clear frozen-cycle warning badge, and must not be silently skipped.
- **Loan existing only in `state.requests` or linked via `loan.requestId !== req.id`:** `autoSettlePeriodLoans` must increment `settledCount`, append the `payroll_auto` payment to both `loans` and `requests` (matching by `id` or `requestId`), and cause `checkAndAutoSettleExpiredPayrollLoans` to persist changes (`shouldUpdate: true`).
- **Double-settlement idempotency across `payroll_auto` and `auto_payroll`:** Clicking confirm twice or running the daemon after manual modal settlement must never append a second `payroll_auto` record for the same `(loanId, monthStr)`.
- **Installment loan starting in an ended past cycle with remaining installments in future cycles:** Settling the missed past cycle(s) retroactively must record `pay_auto_<pastMonth>_<loanId>` without corrupting `deductedThisMonth` for the active or upcoming cycles.
- **Midnight / Egypt timezone boundary on cycle end date:** Cycle end checks (`cycleEndIso`) must compare against Egypt local date/time (`getNowDate()` / `getTodayStr()`), preventing UTC offset mismatches from settling a cycle 2 hours early or late.

---

### File Structure & Responsibilities

| File | Role | Action |
| :--- | :--- | :--- |
| `server/loans-settlement-core.js` | Single canonical pure-JS engine: loan unification, period deduction math, settlement preview & retroactive scan, selective settlement, reversion, and expired-cycle check | **Create** |
| `server/payroll-loans-daemon.js` | Server 24/7 daemon wired to `server/loans-settlement-core.js` with Egypt time helpers | **Modify** |
| `src/utils/loansEngine.js` | Frontend facade wrapping `server/loans-settlement-core.js` with `periodEngine.js` and `timeEngine.js` | **Modify** |
| `scripts/quick_deploy_server.cjs` & `server/code-server-auditor.js` | Include `loans-settlement-core.js` in quick-deploy list and server auditor file list | **Modify** |
| `src/components/loans/LoanAutoSettlementModal.jsx` | Interactive preview & selective settlement modal (ended cycles, retroactive loans, locked preview-only active cycle) | **Create** |
| `src/components/loans/LoansMedsModule.jsx` | Wire button to `LoanAutoSettlementModal`, pass `inspectLoansSettlementPreview` & selective apply, add retroactive date indicator in add-loan form | **Modify** |
| `src/components/payroll/PayrollModule.jsx` | Sync `orgSettings.payrollLoanSettlements` on freeze/unfreeze | **Modify** |
| `src/hooks/useRealtimeSync.js` | Listen to `payroll:loans_auto_settled` socket event to refresh state and notify open clients | **Modify** |
| `tests/loans_auto_settle_and_cycle_test.mjs` | Comprehensive tests for engine parity, unended cycle block, retroactive scan, selective settlement, `requests`-only loans, and freeze sync | **Modify** |

---

### Task 1: Canonical Pure Loans Core (`server/loans-settlement-core.js`) & Engine Unification

**Files:**
- Create: `server/loans-settlement-core.js`
- Modify: `server/payroll-loans-daemon.js:183-628`
- Modify: `src/utils/loansEngine.js:1-589`
- Modify: `scripts/quick_deploy_server.cjs:6-15`
- Modify: `server/code-server-auditor.js:137-148`
- Test: `tests/loans_auto_settle_and_cycle_test.mjs`

**Interfaces:**
- Consumes (via `createLoansEngine(adapters)`):
  - `getCycleDateRange(monthStr: string, orgSettings: object) => { startDate: string, endDate: string, label?: string }`
  - `getPayrollMonthForDate(dateStr: string, orgSettings: object) => string` (`YYYY-MM`)
  - `getActivePayrollMonth(orgSettings: object, refDate?: Date) => string` (`YYYY-MM`)
  - `getNowDate() => Date`
  - `getTodayStr() => string` (`YYYY-MM-DD`)
- Produces (`createLoansEngine(adapters)`):
  - `getMonthDiff(startMonthStr, targetMonthStr) => number`
  - `isAutoPayrollPayment(payment, targetMonth, orgSettings) => boolean`
  - `getEmployeeUnifiedLoans(empId, state) => UnifiedLoan[]`
  - `computeEmployeeLoanDeductionsForPeriod(empId, targetMonth, state, targetBranchId) => { totalDeduction, items, hasLoans }`
  - `inspectLoansSettlementPreview(state, options?) => { activeMonth, activeCycleRange, isActiveCycleEnded, currentCyclePreview, endedCycles, retroactiveItems, totalSettleableCount, totalSettleableAmount }`
  - `autoSettlePeriodLoans(monthStr, state, options?) => { updatedLoans, updatedRequests, settledCount, updatedRequestsCount, totalAmountCollected }`
  - `applySelectedLoanSettlements(state, selectedEntries: Array<{ monthStr: string, loanId: string }>) => { nextState, settledCount, totalAmountCollected, settledMonths }`
  - `revertPeriodLoanSettlements(monthStr, state) => { updatedLoans, updatedRequests, revertedCount }`
  - `checkAndAutoSettleExpiredPayrollLoans(state) => { shouldUpdate, settledCount, totalAmountCollected, settledMonths, nextState }`

- [ ] **Step 1: Write failing parity, unended-cycle-block, requests-only, and retroactive tests in `tests/loans_auto_settle_and_cycle_test.mjs`**

Add tests asserting:
1. `computeEmployeeLoanDeductionsForPeriod` (server daemon) matches client `loansEngine` for:
   - Monthly loan in `diff > 0` (`computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', baseState_NovLoan)` returns `0` on both client and daemon).
   - Installment loan past `monthsCount` (`diff >= monthsCount` returns `0` on both client and daemon, never dumping remaining balance into an extra month).
2. `requests`-only loan (present in `state.requests` and absent from `state.loans`, or linked via `loan.requestId !== req.id`): `autoSettlePeriodLoans` returns `settledCount >= 1` and `checkAndAutoSettleExpiredPayrollLoans` returns `shouldUpdate: true` with updated `paymentsHistory` on both records.
3. `inspectLoansSettlementPreview(state, { refDate })`:
   - On `2026-12-02` (with cycle `21..20`, `activeMonth = '2026-12'`, `2026-11` already marked `settled: true` in `payrollLoanSettlements`):
     - `isActiveCycleEnded === false`, `currentCyclePreview.canSettle === false`, while `currentCyclePreview.items` still previews scheduled deductions for `2026-12`.
     - If a retroactive loan with `date: '2026-11-10'` (or `firstInstallmentMonth: '2026-10'`) exists without a `payroll_auto` record for that past cycle, `retroactiveItems` includes it with `isRetroactive: true` and `month: '2026-11'` (or `'2026-10'`), and `endedCycles` lists it as settleable.
4. `applySelectedLoanSettlements(state, [{ monthStr: '2026-11', loanId: 'loan_retro_1' }])` settles only the selected entry, rejects any entry where `monthStr` has `nowIso < cycleEndIso`, and preserves idempotency if invoked twice.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/loans_auto_settle_and_cycle_test.mjs`
Expected: FAIL because `inspectLoansSettlementPreview` and `applySelectedLoanSettlements` are not defined and server daemon diverges on monthly `diff > 0` / installment `diff >= monthsCount`.

- [ ] **Step 3: Implement `server/loans-settlement-core.js`**

Key algorithmic rules to lock in:
1. **`computeEmployeeLoanDeductionsForPeriod`:**
   - Unify the exact client logic (`diff === 0` for non-installment monthly loans, `currentInstallmentNum <= monthsCount` for installment loans, `autoPayrollRecord` check before `status === 'paid'` early exit, `targetBranchId` primary-branch guard when provided).
   - Return standardized item fields including `id`, `loanId`, `employeeId`, `employeeName`, `employeeCode`, `date`, `startMonth`, `targetMonth`, `type`, `loanType`, `isInstallment`, `currentInstallmentNumber`, `installmentsCount`, `typeLabel`, `totalAmount`, `paidAmount`, `deductedThisMonth`, `remainingBalance`, `alreadySettledInRecord`, and `notes`.
2. **`autoSettlePeriodLoans(monthStr, state, options = {}):**
   - Support optional `options.allowedLoanIds` (`Set` or array of string IDs) so selective settlement only settles checked rows.
   - Skip if `options.requireEnded !== false` and `nowIso < cycleEndIso` (or expose `isCycleEnded(monthStr, orgSettings, nowDate)` helper so unended cycles cannot be settled accidentally).
   - Match records in `updatedLoans` by `String(l.id) === loanIdStr || String(l.requestId || '') === loanIdStr`, and match in `updatedRequests` by `String(r.id) === loanIdStr || (matchedLoan?.requestId && String(r.id) === String(matchedLoan.requestId))`.
   - Increment `settledCount` whenever **either** `updatedLoans` or `updatedRequests` received a new/updated `payRecord` (fixing the `requests`-only `settledCount === 0` bug).
   - Use deterministic `payRecord.id = pay_auto_${monthStr}_${loanIdStr}` and deduplicate existing records via `isAutoPayrollPayment(p, monthStr, orgSettings)`.
3. **`inspectLoansSettlementPreview(state, options = {}):**
   - Compute `activeMonth` and `activeCycleRange` from `nowDate`.
   - Determine `isActiveCycleEnded = isCycleEnded(activeMonth, orgSettings, nowDate)`.
   - Collect all candidate past months `< activeMonth`:
     - Last 3 months before `activeMonth`, **plus** any month `< activeMonth` referenced by `startMonth` / `firstInstallmentMonth` / `date` (and up to `startMonth + monthsCount - 1` for installment loans, capped at `< activeMonth`) of any active/unpaid/partial loan in `state.loans` or `state.requests`.
   - Sort candidate past months ascending (`YYYY-MM`). For each past month where `isCycleEnded(m, orgSettings, nowDate)`:
     - Iterate `state.employees`, run `computeEmployeeLoanDeductionsForPeriod(emp.id, m, state)`, keep items where `!item.alreadySettledInRecord && item.deductedThisMonth > 0`.
     - Flag `isRetroactive = Boolean(orgSettings?.payrollLoanSettlements?.[m]?.settled)` (meaning this ended cycle was already marked settled previously, so any unsettled item here is a retroactive loan or missed entry) and `isFrozen = Boolean(orgSettings?.payrollPeriodFrozen?.[m]?.isFrozen)`.
   - Also compute `currentCyclePreview` for `activeMonth` (`canSettle: isActiveCycleEnded`) so the UI can show scheduled active-cycle deductions as read-only preview when the cycle is still open.
4. **`applySelectedLoanSettlements(state, selectedEntries = [], options = {}):**
   - Filter out any entry whose `monthStr` is not ended (`!isCycleEnded(monthStr, orgSettings, nowDate)`); return rejected/blocked info if any unended month was attempted.
   - Group selected `loanId`s by `monthStr` in chronological order, run `autoSettlePeriodLoans(monthStr, currentState, { allowedLoanIds })` for each month, update `payrollLoanSettlements[monthStr]` with `settled: true`, `settledAt`, `settledCount`, `cycleRange`, `lastRetroactiveSettledAt` (when `isRetroactive`), and return `{ nextState, settledCount, totalAmountCollected, settledMonths, blockedUnendedMonths }`.
5. **`checkAndAutoSettleExpiredPayrollLoans(state)`:**
   - Use `inspectLoansSettlementPreview(state)` (scanning ended candidate cycles, including retroactive loans added to past ended cycles or last 3 expired cycles) and settle all unsettled expired items, returning `shouldUpdate: totalSettledAcrossCycles > 0`.

- [ ] **Step 4: Wire `server/payroll-loans-daemon.js` and `src/utils/loansEngine.js` to `server/loans-settlement-core.js` and update deploy/audit lists**

- Update `server/payroll-loans-daemon.js` to instantiate `createLoansEngine` with its pure `orgSettings` period functions and `getEgyptDate`/`getEgyptDateTime`, exporting the same public API (`getEmployeeUnifiedLoans`, `computeEmployeeLoanDeductionsForPeriod`, `autoSettlePeriodLoans`, `checkAndAutoSettleExpiredPayrollLoans`, `startPayrollLoansSettlementDaemon`).
- Update `src/utils/loansEngine.js` to import `createLoansEngine` from `../../server/loans-settlement-core.js` and inject `getCycleDateRange`, `getPayrollMonthForDate`, `getActivePayrollMonth` from `./periodEngine.js` plus `getRealDate`, `getRealTodayStr` from `./timeEngine.js`, re-exporting all functions including `inspectLoansSettlementPreview` and `applySelectedLoanSettlements`.
- Add `'loans-settlement-core.js'` to `files` in `scripts/quick_deploy_server.cjs` and `serverFiles` in `server/code-server-auditor.js`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/loans_auto_settle_and_cycle_test.mjs`
Expected: PASS (all existing + new parity, unended-block, requests-only, and retroactive tests pass).

- [ ] **Step 6: Commit Task 1**

```bash
git add server/loans-settlement-core.js server/payroll-loans-daemon.js src/utils/loansEngine.js scripts/quick_deploy_server.cjs server/code-server-auditor.js tests/loans_auto_settle_and_cycle_test.mjs
git commit -m "feat(loans): unify server/client loans engine core and add retroactive/preview inspection"
```

---

### Task 2: Sync `payrollLoanSettlements` on Payroll Freeze/Unfreeze & Real-Time Daemon Listener

**Files:**
- Modify: `src/components/payroll/PayrollModule.jsx:1075-1160`
- Modify: `src/hooks/useRealtimeSync.js` (near existing socket listeners)
- Test: `tests/loans_auto_settle_and_cycle_test.mjs`

**Interfaces:**
- Consumes: `autoSettlePeriodLoans`, `revertPeriodLoanSettlements` from `src/utils/loansEngine.js`, `getCycleDateRange` from `src/utils/periodEngine.js`.
- Produces: Synchronized `orgSettings.payrollLoanSettlements[monthPicker]` on freeze/unfreeze and live refresh trigger on `payroll:loans_auto_settled`.

- [ ] **Step 1: Write failing test for freeze/unfreeze `payrollLoanSettlements` synchronization**

Add a helper/test in `tests/loans_auto_settle_and_cycle_test.mjs` (or extract a small pure helper `buildFreezeLoanSettlementState(state, monthStr, nextStatus, cycleRange)` in `src/utils/loansEngine.js`) and assert:
- Freezing `2026-11` sets `orgSettings.payrollLoanSettlements['2026-11'].settled === true` and records `settledCount`.
- Unfreezing `2026-11` reverts `payroll_auto` records and sets `orgSettings.payrollLoanSettlements['2026-11'].settled === false` (so a subsequent ended-cycle scan or button open sees the unsettled items again).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/loans_auto_settle_and_cycle_test.mjs`
Expected: FAIL because `buildFreezeLoanSettlementState` is not defined yet.

- [ ] **Step 3: Implement `buildFreezeLoanSettlementState` in `server/loans-settlement-core.js` / `src/utils/loansEngine.js` and wire `PayrollModule.jsx` + `useRealtimeSync.js`**

- Add `buildFreezeLoanSettlementState(state, monthStr, nextStatus, cycleRange)` to `loans-settlement-core.js` (note: freezing an open month from `PayrollModule` explicitly settles `monthPicker` via `autoSettlePeriodLoans(monthPicker, state, { requireEnded: false })` if the admin explicitly freezes payroll, while keeping `payrollLoanSettlements[monthPicker]` accurate; unfreezing clears `settled: false` and calls `revertPeriodLoanSettlements`).
- Update `PayrollModule.jsx:1108-1126` to use `buildFreezeLoanSettlementState` and persist updated `orgSettings.payrollLoanSettlements`.
- In `src/hooks/useRealtimeSync.js`, register `socket.on('payroll:loans_auto_settled', ...)` inside the socket subscription effect (and clean up on unmount) to trigger a lightweight state sync (`apiFetchSettings` / `pullDeltaSync`) and `showToast` summarizing the daemon settlement.

- [ ] **Step 4: Run test and lint to verify**

Run: `node --test tests/loans_auto_settle_and_cycle_test.mjs && npx oxlint --quiet src/components/payroll/PayrollModule.jsx src/hooks/useRealtimeSync.js src/utils/loansEngine.js`
Expected: PASS and 0 lint errors.

- [ ] **Step 5: Commit Task 2**

```bash
git add server/loans-settlement-core.js src/utils/loansEngine.js src/components/payroll/PayrollModule.jsx src/hooks/useRealtimeSync.js tests/loans_auto_settle_and_cycle_test.mjs
git commit -m "fix(payroll-loans): sync payrollLoanSettlements on freeze/unfreeze and listen for daemon settlement events"
```

---

### Task 3: Interactive Settlement Preview & Retroactive Loans Modal (`LoanAutoSettlementModal.jsx` & `LoansMedsModule.jsx`)

**Files:**
- Create: `src/components/loans/LoanAutoSettlementModal.jsx`
- Modify: `src/components/loans/LoansMedsModule.jsx:1-20, 812-943, 1092-1113`

**Interfaces:**
- Consumes: `inspectLoansSettlementPreview`, `applySelectedLoanSettlements` from `../../utils/loansEngine`; `fmt`, `getEmpDisplayName` from `../../utils/formatters`.
- Produces: `<LoanAutoSettlementModal isOpen, previewData, onClose, onConfirmApply, isSubmitting />` rendered inside `LoansMedsModule.jsx`.

- [ ] **Step 1: Create `src/components/loans/LoanAutoSettlementModal.jsx`**

Component contract & UI structure (Pure Light Theme, RTL):
1. Props: `{ isOpen, previewData, onClose, onConfirmApply, isSubmitting }`.
2. Local state: `selectedKeys` (`Set<string>` of `${monthStr}::${loanId}`), initialized whenever `previewData` opens to include all items in `endedCycles` where `!cycle.isFrozen` (and keeps `isFrozen` cycle items unchecked by default with an explicit toggle + warning badge so frozen payroll cycles aren't modified without deliberate user opt-in).
3. Sections inside the modal:
   - **Header:** `⚡ معاينة وتطبيق الخصم وسداد الأقساط التلقائي` + close button.
   - **Section A — الدورات المنتهية والسلف بأثر رجعي (Settleable Ended Cycles):**
     - If `endedCycles.length === 0`: calm empty-state banner (`✅ جميع الدورات المنتهية مسددة بالكامل ولا توجد سلف معلقة بأثر رجعي.`).
     - Otherwise, render one card per cycle (`monthStr`, `cycleRange.startDate ➔ cycleRange.endDate`, badges: `🕒 بأثر رجعي على دورة منتهية` if `cycle.isRetroactive`, `🔒 دورة رواتب مجمدة` if `cycle.isFrozen`, plus select-all checkbox for the cycle).
     - Inside each cycle card, render a `.bylaws-table` with columns: `[✓]`, `الموظف`, `النوع`, `تاريخ السلفة`, `الدورة الأصلية`, `القسط`, `المبلغ المستحق خصمه`, `المتبقي بعد السداد`, `الحالة/ملاحظة`.
   - **Section B — الدورة الحالية النشطة (Active Cycle — Preview Only Guard):**
     - Banner showing `activeMonth` and `activeCycleRange.startDate ➔ activeCycleRange.endDate`.
     - When `!isActiveCycleEnded`: red/amber lock banner (`🔒 الدورة الحالية لم تنتهِ بعد (تنتهي في ${activeCycleRange.endDate}) — يُمنع إغلاقها أو خصمها مبكراً، وتُعرض الأقساط التالية للمعاينة فقط`).
     - Collapsible or clean read-only preview table of `currentCyclePreview.items` showing total expected upcoming deductions without checkboxes or apply capability.
   - **Footer Summary & Actions:**
     - Live count (`selectedEntries.length` سلفة/قسط) and total amount (`fmt(selectedTotalAmount) ج.م`).
     - `إلغاء وإغلاق` button and `⚡ تأكيد وتطبيق التسوية (${selectedEntries.length})` button (disabled if `selectedEntries.length === 0 || isSubmitting`).

- [ ] **Step 2: Update `LoansMedsModule.jsx` to open `LoanAutoSettlementModal` and warn on retroactive dates**

- Replace the immediate `showConfirm` + `autoSettlePeriodLoans` inside `handleAutoCloseMonthlyInstallments` (`LoansMedsModule.jsx:812-905`) with:
  1. Compute `const preview = inspectLoansSettlementPreview(state);`
  2. Store `setAutoSettlePreview(preview)` and open `<LoanAutoSettlementModal />` (`setShowAutoSettleModal(true)`).
- Implement `handleConfirmAutoSettlement(selectedEntries)` called by the modal:
  1. Wraps execution with `executeWithOwnerGuard({ lockKey: 'lockApproveLoans', ... })` when present.
  2. Calls `applySelectedLoanSettlements(state, selectedEntries)`.
  3. Runs `setState(nextState)` and `await saveState(nextState)`.
  4. Closes the modal and shows toast summarizing `settledCount`, `totalAmountCollected`, and `settledMonths`.
- In the "Add New Loan / Meds Entry" date field (`LoansMedsModule.jsx:1092-1113`):
  - Compute `isComputedCycleEnded = computedLoanCycleMonth < getActivePayrollMonth(state.orgSettings || {})` (or `isCycleEnded` check).
  - When `isComputedCycleEnded` is true, display an explicit badge: `🕒 تاريخ بأثر رجعي لدورة منتهية — يمكنك تسويتها بعد الإضافة عبر زر "تطبيق الخصم وسداد الأقساط الشهري التلقائي"`.

- [ ] **Step 3: Verify lint and production build**

Run: `npx oxlint --quiet src && npm run build`
Expected: 0 lint errors and Vite build succeeds cleanly (`dist/` generated).

- [ ] **Step 4: Commit Task 3**

```bash
git add src/components/loans/LoanAutoSettlementModal.jsx src/components/loans/LoansMedsModule.jsx
git commit -m "feat(loans): add pre-apply settlement preview modal with active-cycle lock and retroactive ended-cycle settlement"
```

---

### Task 4: Final End-to-End Verification, Graph Update & Memory Log

**Files:**
- Modify: `GEMINI.md` (append changelog entry upon completion)

- [ ] **Step 1: Run full test & syntax verification suite**

Run:
```powershell
node --check server/loans-settlement-core.js
node --check server/payroll-loans-daemon.js
node --test tests/loans_auto_settle_and_cycle_test.mjs
npx oxlint --quiet src
npm run build
```
Expected: All syntax checks pass, all tests in `loans_auto_settle_and_cycle_test.mjs` pass (`fail 0`), `oxlint` reports 0 errors, and `npm run build` succeeds.

- [ ] **Step 2: Update knowledge graph and `GEMINI.md`**

Run `graphify update .` and append the completion summary to `GEMINI.md` under `Latest State & Recent Changelog`.

- [ ] **Step 3: Commit final verification**

```bash
git add GEMINI.md
git commit -m "docs: update GEMINI.md changelog for unified loans settlement engine and retroactive modal"
```
