import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  computeEmployeeLoanDeductionsForPeriod,
  autoSettlePeriodLoans,
  revertPeriodLoanSettlements,
  isAutoPayrollPayment,
  inspectLoansSettlementPreview,
  applySelectedLoanSettlements,
  buildFreezeLoanSettlementState
} from '../src/utils/loansEngine.js';
import {
  computeEmployeeLoanDeductionsForPeriod as daemonComputeLoans,
  autoSettlePeriodLoans as daemonAutoSettle,
  checkAndAutoSettleExpiredPayrollLoans as daemonCheckExpired
} from '../server/payroll-loans-daemon.js';
import { getPayrollMonthForDate } from '../src/utils/periodEngine.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

const orgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPayoutStartTime: '00:00',
  payrollPayoutEndTime: '23:59'
};

// 1. Cycle date mapping test (21..20)
assert.equal(getPayrollMonthForDate('2026-11-17', orgSettings), '2026-11');
assert.equal(getPayrollMonthForDate('2026-11-20', orgSettings), '2026-11');
assert.equal(getPayrollMonthForDate('2026-11-21', orgSettings), '2026-12');
assert.equal(getPayrollMonthForDate('2026-11-22', orgSettings), '2026-12');

// 2. Exact Sabry reproduction: loan 2026-11-17 = 2000 EGP auto-settled on 2026-11-20 (status becomes 'paid')
const sabryEmp = { id: 'emp_102', code: '102', name: 'صبري إبراهيم خليل إبراهيم', branchId: 'br_1' };
const sabryLoanId = 'loan_1795000000102';
const sabryLoan = {
  id: sabryLoanId,
  employeeId: 'emp_102',
  employeeCode: '102',
  employeeName: sabryEmp.name,
  branchId: 'br_1',
  type: 'loan',
  loanType: 'monthly',
  amount: 2000,
  totalAmount: 2000,
  paidAmount: 0,
  monthsCount: 1,
  monthlyDeduction: 2000,
  date: '2026-11-17',
  startMonth: '2026-11',
  status: 'approved',
  adminApproved: true,
  paymentsHistory: []
};

const baseState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [sabryLoan],
  requests: [{ ...sabryLoan }]
};

// Before settlement: 2026-11 shows 2000, 2026-12 shows 0
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', baseState).totalDeduction, 2000);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', baseState).totalDeduction, 0);

// Simulate daemon settling 2026-11 on 2026-11-20
const daemonRes = daemonAutoSettle('2026-11', baseState);
assert.equal(daemonRes.settledCount, 1);
const settledLoan = daemonRes.updatedLoans[0];
assert.equal(settledLoan.status, 'paid');
assert.equal(settledLoan.remainingAmount, 0);
assert.equal(settledLoan.paidAmount, 2000);
assert.equal(settledLoan.paymentsHistory.length, 1);
assert.equal(settledLoan.paymentsHistory[0].type, 'payroll_auto');

const settledState = {
  ...baseState,
  loans: daemonRes.updatedLoans,
  requests: daemonRes.updatedRequests
};

// Critical check: November payroll MUST STILL deduct 2000 even after status became 'paid'!
const novClient = computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', settledState);
assert.equal(novClient.totalDeduction, 2000, 'November client payroll must include auto-settled 2000 EGP loan');
assert.equal(novClient.items.length, 1);
assert.equal(novClient.items[0].deductedThisMonth, 2000);
assert.equal(novClient.items[0].paidAmount, 0);
assert.equal(novClient.items[0].remainingBalance, 0);

const novDaemon = daemonComputeLoans('emp_102', '2026-11', settledState);
assert.equal(novDaemon.totalDeduction, 2000, 'November server daemon calc must include auto-settled 2000 EGP loan');

// December must be 0
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', settledState).totalDeduction, 0);
assert.equal(daemonComputeLoans('emp_102', '2026-12', settledState).totalDeduction, 0);

// 3. Legacy auto_payroll record type compatibility
const legacySettledState = {
  ...baseState,
  loans: [{
    ...sabryLoan,
    status: 'paid',
    paidAmount: 2000,
    remainingAmount: 0,
    paymentsHistory: [{
      id: `auto_pay_2026-11_${sabryLoanId}`,
      month: '2026-11',
      date: '2026-11-20',
      amount: 2000,
      type: 'auto_payroll',
      note: 'خصم قسط شهري تلقائي في نهاية فترة الرواتب (2026-10-21 إلى 2026-11-20)'
    }]
  }],
  requests: []
};
assert.equal(isAutoPayrollPayment(legacySettledState.loans[0].paymentsHistory[0], '2026-11', orgSettings), true);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', legacySettledState).totalDeduction, 2000);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', legacySettledState).totalDeduction, 0);

// 4. Manual cash settlement outside payroll MUST NOT deduct from payroll
const manualCashPaidState = {
  ...baseState,
  loans: [{
    ...sabryLoan,
    status: 'paid',
    paidAmount: 2000,
    remainingAmount: 0,
    paymentsHistory: [{
      id: 'pay_manual_1',
      date: '2026-11-18',
      amount: 2000,
      type: 'manual_settlement',
      note: 'سداد نقدي للخزينة'
    }]
  }],
  requests: []
};
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', manualCashPaidState).totalDeduction, 0);

// 5. Loan date effect: 2026-11-22 (in 21..20 cycle) belongs to 2026-12 payroll, NOT 2026-11
const lateNovLoan = {
  id: 'loan_late_nov',
  employeeId: 'emp_102',
  branchId: 'br_1',
  type: 'loan',
  loanType: 'monthly',
  amount: 500,
  totalAmount: 500,
  paidAmount: 0,
  monthsCount: 1,
  monthlyDeduction: 500,
  date: '2026-11-22',
  startMonth: getPayrollMonthForDate('2026-11-22', orgSettings),
  status: 'approved',
  adminApproved: true,
  paymentsHistory: []
};
const decCycleState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [lateNovLoan],
  requests: [lateNovLoan]
};
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', decCycleState).totalDeduction, 0);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', decCycleState).totalDeduction, 500);

// 6. Installment final month auto-settle preserves final deduction in that month
const instLoan = {
  id: 'loan_inst_2',
  employeeId: 'emp_102',
  branchId: 'br_1',
  type: 'loan',
  loanType: 'installment',
  amount: 1000,
  totalAmount: 1000,
  paidAmount: 1000,
  remainingAmount: 0,
  monthsCount: 2,
  monthlyDeduction: 500,
  date: '2026-10-05',
  firstInstallmentMonth: '2026-10',
  startMonth: '2026-10',
  status: 'paid',
  adminApproved: true,
  paymentsHistory: [
    { id: 'pay_auto_2026-10_x', month: '2026-10', date: '2026-10-20', amount: 500, type: 'payroll_auto' },
    { id: 'pay_auto_2026-11_x', month: '2026-11', date: '2026-11-20', amount: 500, type: 'payroll_auto' }
  ]
};
const instState = { orgSettings, employees: [sabryEmp], loans: [instLoan], requests: [] };
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-10', instState).totalDeduction, 500);
const instNov = computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', instState);
assert.equal(instNov.totalDeduction, 500);
assert.equal(instNov.items[0].paidAmount, 500);
assert.equal(instNov.items[0].remainingBalance, 0);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', instState).totalDeduction, 0);

// 7. Revert removes both payroll_auto & auto_payroll for target month
const reverted = revertPeriodLoanSettlements('2026-11', legacySettledState);
assert.equal(reverted.revertedCount, 1);
assert.equal(reverted.updatedLoans[0].status, 'approved');
assert.equal(reverted.updatedLoans[0].paidAmount, 0);

// 8. State merger collapses duplicate payroll_auto + auto_payroll in same month
const merged = smartMergeStates(
  { loans: [{ id: sabryLoanId, amount: 2000, paidAmount: 2000, paymentsHistory: [{ id: `auto_pay_2026-11_${sabryLoanId}`, month: '2026-11', amount: 2000, type: 'auto_payroll' }] }] },
  { loans: [{ id: sabryLoanId, amount: 2000, paidAmount: 2000, paymentsHistory: [{ id: `pay_auto_2026-11_${sabryLoanId}`, month: '2026-11', amount: 2000, type: 'payroll_auto' }] }] }
);
assert.equal(merged.loans[0].paymentsHistory.length, 1);

// 9. autoSettlePeriodLoans works cleanly on pending loans
const webSettled = autoSettlePeriodLoans('2026-11', baseState, { requireEnded: false });
assert.equal(webSettled.settledCount, 1);
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', { ...baseState, loans: webSettled.updatedLoans, requests: webSettled.updatedRequests }).totalDeduction, 2000);

// 10. Server daemon & client parity: monthly loan diff > 0 must NOT bleed into future months,
// and installment loan diff >= monthsCount must stop instead of dumping balance
const unpaidNovMonthlyState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    ...sabryLoan,
    id: 'loan_unpaid_nov_only',
    date: '2026-11-10',
    startMonth: '2026-11',
    status: 'approved',
    paidAmount: 0,
    paymentsHistory: []
  }],
  requests: []
};
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', unpaidNovMonthlyState).totalDeduction, 0);
assert.equal(daemonComputeLoans('emp_102', '2026-12', unpaidNovMonthlyState).totalDeduction, 0);

const finishedInstPartialState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    id: 'loan_inst_capped',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 500,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-09-10',
    firstInstallmentMonth: '2026-09',
    startMonth: '2026-09',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [
      { id: 'pay_auto_2026-09_loan_inst_capped', month: '2026-09', date: '2026-09-20', amount: 500, type: 'payroll_auto' }
    ]
  }],
  requests: []
};
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', finishedInstPartialState).totalDeduction, 0);
assert.equal(daemonComputeLoans('emp_102', '2026-11', finishedInstPartialState).totalDeduction, 0);

// 11. Requests-only loan (and mismatched l.requestId !== r.id) must increment settledCount and persist
const reqOnlyState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    id: 'loan_linked_alias',
    requestId: 'req_only_nov_1',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 400,
    totalAmount: 400,
    paidAmount: 0,
    monthsCount: 1,
    monthlyDeduction: 400,
    date: '2026-11-05',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  }],
  requests: [
    {
      id: 'req_only_nov_1',
      employeeId: 'emp_102',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'monthly',
      amount: 400,
      paidAmount: 0,
      monthsCount: 1,
      monthlyDeduction: 400,
      date: '2026-11-05',
      startMonth: '2026-11',
      status: 'approved',
      adminApproved: true,
      paymentsHistory: []
    },
    {
      id: 'req_only_nov_unlinked',
      employeeId: 'emp_102',
      branchId: 'br_1',
      type: 'meds',
      loanType: 'monthly',
      amount: 300,
      paidAmount: 0,
      monthsCount: 1,
      monthlyDeduction: 300,
      date: '2026-11-08',
      startMonth: '2026-11',
      status: 'approved',
      adminApproved: true,
      paymentsHistory: []
    }
  ]
};
const reqOnlyDaemon = daemonCheckExpired(reqOnlyState, { refDate: new Date('2026-12-02T12:00:00+02:00') });
assert.equal(reqOnlyDaemon.shouldUpdate, true);
assert.equal(reqOnlyDaemon.settledCount, 2);
assert.equal(reqOnlyDaemon.nextState.requests.find((r) => r.id === 'req_only_nov_1').status, 'paid');
assert.equal(reqOnlyDaemon.nextState.requests.find((r) => r.id === 'req_only_nov_unlinked').status, 'paid');

// 12. Preview & Retroactive Settlement: unended active cycle (2026-12 on 2026-12-02) is preview-only,
// while a retroactive loan on already-settled 2026-10 or 2026-11 (even if frozen) is surfaced
const retroState = {
  orgSettings: {
    ...orgSettings,
    payrollLoanSettlements: {
      '2026-10': { settled: true, settledAt: '2026-10-21T00:01:00Z', settledCount: 0 },
      '2026-11': { settled: true, settledAt: '2026-11-21T00:01:00Z', settledCount: 1 }
    },
    payrollPeriodFrozen: {
      '2026-10': { isFrozen: true }
    }
  },
  employees: [sabryEmp],
  loans: [
    {
      id: 'loan_retro_oct',
      employeeId: 'emp_102',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'monthly',
      amount: 600,
      totalAmount: 600,
      paidAmount: 0,
      monthsCount: 1,
      monthlyDeduction: 600,
      date: '2026-10-12',
      startMonth: '2026-10',
      status: 'approved',
      adminApproved: true,
      paymentsHistory: []
    },
    {
      id: 'loan_active_dec',
      employeeId: 'emp_102',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'monthly',
      amount: 900,
      totalAmount: 900,
      paidAmount: 0,
      monthsCount: 1,
      monthlyDeduction: 900,
      date: '2026-12-01',
      startMonth: '2026-12',
      status: 'approved',
      adminApproved: true,
      paymentsHistory: []
    }
  ],
  requests: []
};

const preview = inspectLoansSettlementPreview(retroState, { refDate: new Date('2026-12-02T12:00:00+02:00') });
assert.equal(preview.activeMonth, '2026-12');
assert.equal(preview.isActiveCycleEnded, false);
assert.equal(preview.currentCyclePreview.canSettle, false);
assert.equal(preview.currentCyclePreview.items.length, 1);
assert.equal(preview.currentCyclePreview.items[0].loanId, 'loan_active_dec');
assert.equal(preview.endedCycles.length, 1);
assert.equal(preview.endedCycles[0].monthStr, '2026-10');
assert.equal(preview.endedCycles[0].isRetroactive, true);
assert.equal(preview.endedCycles[0].isFrozen, true);
assert.equal(preview.endedCycles[0].items.length, 1);
assert.equal(preview.endedCycles[0].items[0].loanId, 'loan_retro_oct');

// Attempting to apply unended active cycle must be blocked
const blockedAttempt = applySelectedLoanSettlements(
  retroState,
  [{ monthStr: '2026-12', loanId: 'loan_active_dec' }],
  { refDate: new Date('2026-12-02T12:00:00+02:00') }
);
assert.equal(blockedAttempt.settledCount, 0);
assert.deepEqual(blockedAttempt.blockedUnendedMonths, ['2026-12']);

// Applying retroactive 2026-10 succeeds cleanly and is idempotent
const retroApplied = applySelectedLoanSettlements(
  retroState,
  [{ monthStr: '2026-10', loanId: 'loan_retro_oct' }],
  { refDate: new Date('2026-12-02T12:00:00+02:00') }
);
assert.equal(retroApplied.settledCount, 1);
assert.equal(retroApplied.totalAmountCollected, 600);
assert.equal(retroApplied.nextState.loans.find((l) => l.id === 'loan_retro_oct').status, 'paid');
assert.equal(retroApplied.nextState.loans.find((l) => l.id === 'loan_active_dec').status, 'approved');

const retroSecondApply = applySelectedLoanSettlements(
  retroApplied.nextState,
  [{ monthStr: '2026-10', loanId: 'loan_retro_oct' }],
  { refDate: new Date('2026-12-02T12:00:00+02:00') }
);
assert.equal(retroSecondApply.settledCount, 0);

// 13. Freeze & unfreeze synchronization updates payrollLoanSettlements
const frozenRes = buildFreezeLoanSettlementState(unpaidNovMonthlyState, '2026-11', true, { startDate: '2026-10-21', endDate: '2026-11-20' });
assert.equal(frozenRes.settledCount, 1);
assert.equal(frozenRes.nextState.orgSettings.payrollLoanSettlements['2026-11'].settled, true);
const unfrozenRes = buildFreezeLoanSettlementState(frozenRes.nextState, '2026-11', false, { startDate: '2026-10-21', endDate: '2026-11-20' });
assert.equal(unfrozenRes.revertedCount, 1);
assert.equal(unfrozenRes.nextState.orgSettings.payrollLoanSettlements['2026-11'].settled, false);

// 14. Retroactive installment loan starting in ended 2026-11 keeps 2026-12 installment accurate
const retroInstState = {
  orgSettings: {
    ...orgSettings,
    payrollLoanSettlements: { '2026-11': { settled: true } }
  },
  employees: [sabryEmp],
  loans: [{
    id: 'loan_retro_inst_nov',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 0,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-11-12',
    firstInstallmentMonth: '2026-11',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  }],
  requests: []
};
const retroInstPreview = inspectLoansSettlementPreview(retroInstState, { refDate: new Date('2026-12-02T12:00:00+02:00') });
assert.equal(retroInstPreview.endedCycles.length, 1);
assert.equal(retroInstPreview.endedCycles[0].items[0].deductedThisMonth, 500);
const retroInstApplied = applySelectedLoanSettlements(
  retroInstState,
  [{ monthStr: '2026-11', loanId: 'loan_retro_inst_nov' }],
  { refDate: new Date('2026-12-02T12:00:00+02:00') }
);
assert.equal(retroInstApplied.settledCount, 1);
const decAfterRetro = computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-12', retroInstApplied.nextState);
assert.equal(decAfterRetro.totalDeduction, 500);
assert.equal(decAfterRetro.items[0].currentInstallmentNumber, 2);
assert.equal(decAfterRetro.items[0].remainingBalance, 0);

// 15. Cairo midnight cutoff boundary: 2026-11-20 23:58 Cairo is NOT ended, 23:59 Cairo IS ended
const beforeCutoffPreview = inspectLoansSettlementPreview(baseState, { refDate: new Date('2026-11-20T23:58:00+02:00') });
assert.equal(beforeCutoffPreview.activeMonth, '2026-11');
assert.equal(beforeCutoffPreview.isActiveCycleEnded, false);
const afterCutoffPreview = inspectLoansSettlementPreview(baseState, { refDate: new Date('2026-11-20T23:59:10+02:00') });
assert.equal(afterCutoffPreview.activeMonth, '2026-12');
assert.equal(afterCutoffPreview.endedCycles.length, 1);
assert.equal(afterCutoffPreview.endedCycles[0].monthStr, '2026-11');

// 16. Isolated TZ=UTC child process test on client loansEngine (no server/egypt-time side effect)
const utcChildOut = execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `
      import assert from 'node:assert/strict';
      import { inspectLoansSettlementPreview } from './src/utils/loansEngine.js';
      const orgSettings = { payrollPeriodType: 'cycle', payrollPayoutStartDay: 21, payrollPayoutEndDay: 20, payrollPayoutEndTime: '23:59' };
      const st = {
        orgSettings,
        employees: [{ id: 'e1', name: 'Emp', branchId: 'b1' }],
        loans: [{ id: 'l1', employeeId: 'e1', branchId: 'b1', type: 'loan', loanType: 'monthly', amount: 500, paidAmount: 0, date: '2026-11-10', startMonth: '2026-11', status: 'approved', adminApproved: true, paymentsHistory: [] }],
        requests: []
      };
      const res = inspectLoansSettlementPreview(st, { refDate: new Date('2026-11-20T23:59:10+02:00') });
      assert.equal(res.activeMonth, '2026-12');
      assert.equal(res.endedCycles.length, 1);
      assert.equal(res.endedCycles[0].monthStr, '2026-11');
      console.log('TZ_UTC_OK');
    `
  ],
  { env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8' }
);
assert.ok(utcChildOut.includes('TZ_UTC_OK'));

// 17. orgSettings.updatedAt & smartMergeStates immunity for payrollLoanSettlements / payrollPeriodFrozen
assert.ok(retroApplied.nextState.orgSettings.updatedAt, 'applySelectedLoanSettlements must bump orgSettings.updatedAt');
assert.ok(frozenRes.nextState.orgSettings.updatedAt, 'buildFreezeLoanSettlementState must bump orgSettings.updatedAt');
const staleClientState = {
  orgSettings: { ...orgSettings, updatedAt: '2026-11-25T00:00:00.000Z', payrollLoanSettlements: { '2026-11': { settled: false } } },
  loans: []
};
const mergedOrgState = smartMergeStates(staleClientState, frozenRes.nextState);
assert.equal(mergedOrgState.orgSettings.payrollLoanSettlements['2026-11'].settled, true);

// 18. Revert requests-only loan clears status='approved', isPaid=false, increments revertedCount, and survives stale merge
const reqOnlyPaidState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [],
  requests: [{
    id: 'req_only_paid_nov',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 500,
    paidAmount: 500,
    remainingAmount: 0,
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    date: '2026-11-10',
    startMonth: '2026-11',
    paymentsHistory: [{ id: 'pay_auto_2026-11_req_only_paid_nov', month: '2026-11', date: '2026-11-20', amount: 500, type: 'payroll_auto' }]
  }]
};
const reqOnlyReverted = buildFreezeLoanSettlementState(reqOnlyPaidState, '2026-11', false);
assert.equal(reqOnlyReverted.revertedCount, 1);
const revertedReq = reqOnlyReverted.nextState.requests[0];
assert.equal(revertedReq.status, 'approved');
assert.equal(revertedReq.isPaid, false);
assert.equal(revertedReq.paidAmount, 0);
const mergedAfterUnfreeze = smartMergeStates(reqOnlyReverted.nextState, reqOnlyPaidState);
assert.equal(mergedAfterUnfreeze.requests[0].paymentsHistory.length, 0);
assert.equal(mergedAfterUnfreeze.requests[0].status, 'approved');

// 19. Legacy auto_payroll without p.month (date-only) must be replaced cleanly without duplication
const legacyDateOnlyState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    ...sabryLoan,
    id: 'loan_legacy_date_only',
    paidAmount: 2000,
    status: 'paid',
    paymentsHistory: [{ id: 'legacy_1', date: '2026-11-15', amount: 2000, type: 'auto_payroll', note: 'خصم قديم' }]
  }],
  requests: []
};
const legacyNoDup = autoSettlePeriodLoans('2026-11', legacyDateOnlyState, { requireEnded: false });
assert.equal(legacyNoDup.settledCount, 0);
assert.equal(legacyNoDup.updatedLoans[0].paymentsHistory.length, 1);

// 20. Retroactive loan on non-frozen settled month IS caught by checkAndAutoSettleExpiredPayrollLoans,
// while frozen month is skipped by auto-daemon (still visible in inspectLoansSettlementPreview)
const daemonRetroNonFrozen = daemonCheckExpired({
  orgSettings: {
    ...orgSettings,
    payrollLoanSettlements: { '2026-11': { settled: true, settledAt: '2026-11-21T00:00:00Z', settledCount: 0 } }
  },
  employees: [sabryEmp],
  loans: [{
    ...sabryLoan,
    id: 'loan_daemon_retro_nov',
    date: '2026-11-12',
    startMonth: '2026-11',
    status: 'approved',
    paidAmount: 0,
    paymentsHistory: []
  }],
  requests: []
}, { refDate: new Date('2026-12-02T12:00:00+02:00') });
assert.equal(daemonRetroNonFrozen.shouldUpdate, true);
assert.equal(daemonRetroNonFrozen.settledCount, 1);

// 21. Empty l.paymentsHistory must NOT erase non-empty existing.paymentsHistory from state.requests
const splitHistoryState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    id: 'loan_split_hist',
    requestId: 'req_split_hist',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-10-10',
    firstInstallmentMonth: '2026-10',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: []
  }],
  requests: [{
    id: 'req_split_hist',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-10-10',
    firstInstallmentMonth: '2026-10',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [{ id: 'pay_auto_2026-10_x', month: '2026-10', date: '2026-10-20', amount: 500, type: 'payroll_auto' }]
  }]
};
assert.equal(computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-10', splitHistoryState).totalDeduction, 500);

// 22. Rounded installment (1000 / 3 = 333.33) sweeps 0.01 on final installment + same-cycle manual payment remainingBalance
const roundedInstState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    id: 'loan_rounded_3',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    monthsCount: 3,
    monthlyDeduction: 333.33,
    date: '2026-09-10',
    firstInstallmentMonth: '2026-09',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [
      { id: 'p1', month: '2026-09', date: '2026-09-20', amount: 333.33, type: 'payroll_auto' },
      { id: 'p2', month: '2026-10', date: '2026-10-20', amount: 333.33, type: 'payroll_auto' }
    ]
  }],
  requests: []
};
const finalRounded = computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', roundedInstState);
assert.equal(finalRounded.totalDeduction, 333.34);
assert.equal(finalRounded.items[0].remainingBalance, 0);

const manualInCycleInstState = {
  orgSettings,
  employees: [sabryEmp],
  loans: [{
    id: 'loan_manual_cycle_inst',
    employeeId: 'emp_102',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-11-05',
    firstInstallmentMonth: '2026-11',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [
      { id: 'pm1', date: '2026-11-10', amount: 200, type: 'manual_settlement' }
    ]
  }],
  requests: []
};
const manualCycleRes = computeEmployeeLoanDeductionsForPeriod('emp_102', '2026-11', manualInCycleInstState);
assert.equal(manualCycleRes.totalDeduction, 300);
assert.equal(manualCycleRes.items[0].remainingBalance, 500);

console.log('✅ All loans auto-settlement, parity, retroactive, preview, and freeze-sync tests passed!');

