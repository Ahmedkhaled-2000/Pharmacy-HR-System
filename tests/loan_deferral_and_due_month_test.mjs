import assert from 'node:assert/strict';
import {
  computeEmployeeLoanDeductionsForPeriod,
  normalizeLoanSchedule,
  applyLoanDeferral,
  applyLoanScheduleUpdate,
  applyManualPaymentToSchedule,
  previewManualPaymentAllocation,
  isCycleFrozen
} from '../src/utils/loansEngine.js';
import {
  computeEmployeeLoanDeductionsForPeriod as daemonComputeLoans,
  checkAndAutoSettleExpiredPayrollLoans as daemonCheckExpired
} from '../server/payroll-loans-daemon.js';
import { computeEmployeeDataHash, buildCycleDataPartition } from '../src/utils/payrollPartitionEngine.js';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';
import { applyServerRequestDecisionSideEffects } from '../server/request-decision-executor.js';
import { protectApprovedSideEffectsAgainstStaleClobber } from '../server/state-clobber-guard.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

const orgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPayoutStartTime: '00:00',
  payrollPayoutEndTime: '23:59'
};

const emp = { id: 'emp_201', code: '201', name: 'أحمد محمود', branchId: 'br_1' };

// ── 1. Monthly loan dueMonth decoupled from creation date + deferral visibility ──
{
  const monthlyLoan = {
    id: 'loan_m1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 0,
    date: '2026-11-10',
    dueMonth: '2026-12',
    startMonth: '2026-12',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };
  const state = { orgSettings, employees: [emp], loans: [monthlyLoan], requests: [] };

  const novCalc = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', state);
  assert.equal(novCalc.totalDeduction, 0, 'Monthly loan with dueMonth=2026-12 must NOT deduct in 2026-11');

  const decCalc = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', state);
  assert.equal(decCalc.totalDeduction, 1000, 'Monthly loan must deduct in dueMonth=2026-12');

  const { updatedLoan } = applyLoanDeferral(monthlyLoan, {
    fromMonth: '2026-12',
    toMonth: '2027-01',
    reason: 'تأجيل بناء على طلب الموظف',
    actorName: 'الإدارة العليا',
    orgSettings
  });

  const deferredState = { orgSettings, employees: [emp], loans: [updatedLoan], requests: [] };
  const decAfter = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', deferredState);
  assert.equal(decAfter.totalDeduction, 0, 'Deferred monthly loan must not deduct in original month 2026-12');
  assert.equal(decAfter.deferredItems.length, 1, 'Deferred monthly loan must appear in deferredItems for 2026-12');
  assert.equal(decAfter.deferredItems[0].deferredFrom, '2026-12');
  assert.equal(decAfter.deferredItems[0].deferredTo, '2027-01');
  assert.equal(decAfter.deferredItems[0].deductedThisMonth, 0);

  const janAfter = computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', deferredState);
  assert.equal(janAfter.totalDeduction, 1000, 'Deferred monthly loan must deduct in target month 2027-01');
  assert.equal(daemonComputeLoans(emp.id, '2027-01', deferredState).totalDeduction, 1000, 'Daemon parity check');
}

// ── 2. Installment 3x500 (2026-10 paid, 2026-11 & 2026-12) -> defer 2026-11 to 2027-01 (shiftRemaining=true) ──
{
  const instLoan = {
    id: 'loan_i1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1500,
    totalAmount: 1500,
    paidAmount: 500,
    monthsCount: 3,
    monthlyDeduction: 500,
    date: '2026-10-05',
    firstInstallmentMonth: '2026-10',
    startMonth: '2026-10',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_i1', month: '2026-10', date: '2026-10-20', amount: 500, type: 'payroll_auto' }
    ]
  };

  const { updatedLoan } = applyLoanDeferral(instLoan, {
    fromMonth: '2026-11',
    toMonth: '2027-01',
    shiftRemaining: true,
    reason: 'ظروف طارئة',
    orgSettings
  });

  const norm = normalizeLoanSchedule(updatedLoan, orgSettings);
  assert.equal(norm.schedule[0].dueMonth, '2026-10');
  assert.equal(norm.schedule[0].status, 'paid');
  assert.equal(norm.schedule[1].dueMonth, '2027-01');
  assert.equal(norm.schedule[2].dueMonth, '2027-02');

  const st = { orgSettings, employees: [emp], loans: [updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-10', st).totalDeduction, 500);
  const nov = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', st);
  assert.equal(nov.totalDeduction, 0);
  assert.equal(nov.deferredItems.length, 1);
  assert.equal(nov.deferredItems[0].deferredTo, '2027-01');
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', st).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', st).totalDeduction, 500);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-02', st).totalDeduction, 500);
}

// ── 3. Expired daemon-settled unfrozen cycle deferral reverses pay_auto & resists daemon re-run; frozen throws ──
{
  const settledLoan = {
    id: 'loan_exp1',
    employeeId: emp.id,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 800,
    totalAmount: 800,
    paidAmount: 800,
    date: '2026-10-15',
    dueMonth: '2026-10',
    startMonth: '2026-10',
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_exp1', month: '2026-10', date: '2026-10-20', amount: 800, type: 'payroll_auto' }
    ]
  };

  // Frozen check
  const frozenSettings = {
    ...orgSettings,
    payrollPeriodFrozen: { '2026-10': { isFrozen: true } }
  };
  assert.equal(isCycleFrozen('2026-10', frozenSettings), true);
  assert.throws(() => applyLoanDeferral(settledLoan, {
    fromMonth: '2026-10',
    toMonth: '2026-12',
    orgSettings: frozenSettings
  }), /مجمد/);

  // Unfrozen reversal
  const { updatedLoan, revertedAutoPaymentId } = applyLoanDeferral(settledLoan, {
    fromMonth: '2026-10',
    toMonth: '2026-12',
    orgSettings
  });
  assert.equal(revertedAutoPaymentId, 'pay_auto_2026-10_loan_exp1');
  assert.equal(updatedLoan.paidAmount, 0);
  assert.equal(updatedLoan.remainingAmount, 800);
  assert.equal(updatedLoan.status, 'approved');
  assert.equal(updatedLoan.paymentsHistory.length, 0);

  // Daemon re-run in Nov/Dec must NOT re-settle 2026-10
  const stateAfterDefer = {
    orgSettings: { ...orgSettings, payrollLoanSettlements: { '2026-10': { settled: true } } },
    employees: [emp],
    loans: [updatedLoan],
    requests: []
  };
  const daemonRes = daemonCheckExpired(stateAfterDefer, { refDate: new Date('2026-12-02T12:00:00Z') });
  const octDed = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-10', daemonRes.nextState || stateAfterDefer);
  assert.equal(octDed.totalDeduction, 0, 'Daemon must not re-deduct deferred 2026-10');
  assert.equal(octDed.deferredItems.length, 1);
}

// ── 4. Overpayment 700 on 3x500: FIFO vs TAIL + subsequent deferral ──
{
  const baseLoan = {
    id: 'loan_ov1',
    employeeId: emp.id,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1500,
    totalAmount: 1500,
    paidAmount: 0,
    monthsCount: 3,
    monthlyDeduction: 500,
    date: '2026-11-05',
    firstInstallmentMonth: '2026-11',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };

  const prev = previewManualPaymentAllocation(baseLoan, { amount: 700, targetMonth: '2026-11', orgSettings });
  assert.equal(prev.currentMonthDue, 500);
  assert.equal(prev.isOverpayment, true);
  assert.equal(prev.isFullPayoff, false);
  assert.equal(prev.fifoPreview.nextInstallmentAfter, 300);
  assert.equal(prev.fifoPreview.lastInstallmentAfter, 500);
  assert.equal(prev.tailPreview.nextInstallmentAfter, 500);
  assert.equal(prev.tailPreview.lastInstallmentAfter, 300);

  // FIFO mode
  const fifoRes = applyManualPaymentToSchedule(baseLoan, {
    amount: 700,
    targetMonth: '2026-11',
    allocationMode: 'fifo',
    orgSettings
  });
  const stFifo = { orgSettings, employees: [emp], loans: [fifoRes.updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', stFifo).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', stFifo).totalDeduction, 300);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', stFifo).totalDeduction, 500);

  // Cannot defer paid #1 (2026-11), CAN defer #2 (2026-12 -> 2027-01) preserving 300 EGP
  assert.throws(() => applyLoanDeferral(fifoRes.updatedLoan, {
    fromMonth: '2026-11',
    toMonth: '2026-12',
    orgSettings
  }));
  const { updatedLoan: fifoDeferred } = applyLoanDeferral(fifoRes.updatedLoan, {
    fromMonth: '2026-12',
    toMonth: '2027-01',
    shiftRemaining: true,
    orgSettings
  });
  const stFifoDef = { orgSettings, employees: [emp], loans: [fifoDeferred], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', stFifoDef).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', stFifoDef).totalDeduction, 300);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-02', stFifoDef).totalDeduction, 500);

  // TAIL mode
  const tailRes = applyManualPaymentToSchedule(baseLoan, {
    amount: 700,
    targetMonth: '2026-11',
    allocationMode: 'tail',
    orgSettings
  });
  const stTail = { orgSettings, employees: [emp], loans: [tailRes.updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', stTail).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', stTail).totalDeduction, 500);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', stTail).totalDeduction, 300);
}

// ── 5. Moving loan into already-ended, daemon-settled, unfrozen past cycle vs frozen error ──
{
  const futureLoan = {
    id: 'loan_past_move',
    employeeId: emp.id,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 600,
    totalAmount: 600,
    paidAmount: 0,
    date: '2026-12-01',
    dueMonth: '2026-12',
    startMonth: '2026-12',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };

  const endedSettledOrg = {
    ...orgSettings,
    payrollLoanSettlements: { '2026-11': { settled: true } },
    payrollPeriodFrozen: { '2026-10': { isFrozen: true }, '2026-11': { isFrozen: false } }
  };

  assert.throws(() => applyLoanDeferral(futureLoan, {
    fromMonth: '2026-12',
    toMonth: '2026-10',
    orgSettings: endedSettledOrg
  }), /مجمد/);

  const moveRes = applyLoanDeferral(futureLoan, {
    fromMonth: '2026-12',
    toMonth: '2026-11',
    orgSettings: endedSettledOrg,
    nowIso: '2026-12-02T12:00:00Z'
  });
  assert.ok(moveRes.settledNewMonthPayment, 'Moving into ended daemon-settled unfrozen cycle produces pay_auto receipt');
  assert.equal(moveRes.updatedLoan.dueMonth, '2026-11');
  const stMoved = { orgSettings: endedSettledOrg, employees: [emp], loans: [moveRes.updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', stMoved).totalDeduction, 600);
}

// ── 6. Single-installment move (shiftRemaining=false) stacks two installments in same month ──
{
  const inst2 = {
    id: 'loan_stack',
    employeeId: emp.id,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 0,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-11-05',
    firstInstallmentMonth: '2026-11',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };
  const { updatedLoan } = applyLoanDeferral(inst2, {
    fromMonth: '2026-11',
    toMonth: '2026-12',
    shiftRemaining: false,
    orgSettings
  });
  const st = { orgSettings, employees: [emp], loans: [updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', st).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-12', st).totalDeduction, 1000);
}

// ── 7. applyLoanScheduleUpdate on monthly loan changes dueMonth cleanly ──
{
  const mLoan = {
    id: 'loan_edit_m',
    employeeId: emp.id,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 400,
    totalAmount: 400,
    paidAmount: 0,
    date: '2026-11-19',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };
  const { updatedLoan } = applyLoanScheduleUpdate(mLoan, {
    dueMonth: '2027-01',
    orgSettings
  });
  const st = { orgSettings, employees: [emp], loans: [updatedLoan], requests: [] };
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-11', st).totalDeduction, 0);
  assert.equal(computeEmployeeLoanDeductionsForPeriod(emp.id, '2027-01', st).totalDeduction, 400);
}

// ── 8. Task 2: Payroll summary deferredLoansBreakdown & computeEmployeeDataHash invalidation ──
{
  const baseLoan = {
    id: 'loan_hash_1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 500,
    totalAmount: 500,
    paidAmount: 0,
    date: '2026-11-10',
    dueMonth: '2026-11',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };
  const empFull = { ...emp, salary: 6000, workHoursPerDay: 8, workDaysPerMonth: 26 };
  const stateBefore = {
    orgSettings,
    branches: [{ id: 'br_1', name: 'الفرع الرئيسي' }],
    employees: [empFull],
    loans: [baseLoan],
    requests: [],
    shifts: [],
    lateIncidents: [],
    adjustments: [],
    rosters: []
  };
  const partBefore = buildCycleDataPartition(stateBefore, '2026-11');
  const hashBefore = computeEmployeeDataHash(empFull.id, stateBefore, partBefore, '2026-11', null);
  const sumBefore = computeEmployeeSummaryPure(empFull.id, stateBefore, { monthStr: '2026-11' });
  assert.equal(sumBefore.loanDeduction, 500);
  assert.deepEqual(sumBefore.deferredLoansBreakdown, []);

  const { updatedLoan } = applyLoanDeferral(baseLoan, {
    fromMonth: '2026-11',
    toMonth: '2026-12',
    reason: 'تأجيل بالاتفاق',
    orgSettings
  });
  const stateAfter = { ...stateBefore, loans: [updatedLoan] };
  const partAfter = buildCycleDataPartition(stateAfter, '2026-11');
  const hashAfter = computeEmployeeDataHash(empFull.id, stateAfter, partAfter, '2026-11', null);
  assert.notEqual(hashAfter, hashBefore, 'computeEmployeeDataHash must change when loan is deferred');

  const sumAfter = computeEmployeeSummaryPure(empFull.id, stateAfter, { monthStr: '2026-11' });
  assert.equal(sumAfter.loanDeduction, 0);
  assert.equal(sumAfter.deferredLoansBreakdown.length, 1);
  assert.equal(sumAfter.deferredLoansBreakdown[0].deferredTo, '2026-12');

  const authSumAfter = calculateAuthoritativeCycleSummary({ employeeId: empFull.id, monthStr: '2026-11', state: stateAfter });
  assert.equal(authSumAfter.loanDeduction, 0);
  assert.equal(authSumAfter.deferredLoansBreakdown.length, 1);
  assert.equal(authSumAfter.deferredLoansBreakdown[0].deferredTo, '2026-12');
}

// ── 9. Task 3: Server decision executor preserves dueMonth + clobber guard & smartMergeStates strip reverted pay_auto ──
{
  const settings = {
    orgSettings,
    employees: [emp],
    requests: [
      {
        id: 'req_loan_custom_due',
        employeeId: emp.id,
        employeeCode: emp.code,
        employeeName: emp.name,
        type: 'loan',
        loanType: 'monthly',
        amount: 900,
        date: '2026-11-08',
        status: 'pending'
      }
    ],
    loans: []
  };
  const decidedReq = {
    ...settings.requests[0],
    dueMonth: '2027-01',
    startMonth: '2027-01',
    status: 'approved',
    adminApproved: true
  };
  await applyServerRequestDecisionSideEffects({
    settings,
    decidedRequest: decidedReq,
    decision: 'approve',
    overrides: { dueMonth: '2027-01' },
    actorName: 'الإدارة العليا'
  });
  assert.equal(settings.loans.length, 1);
  assert.equal(settings.loans[0].dueMonth, '2027-01', 'Server executor must preserve custom dueMonth on approved loan');
  assert.equal(settings.loans[0].startMonth, '2027-01');
  assert.ok(Array.isArray(settings.loans[0].installmentSchedule) && settings.loans[0].installmentSchedule.length === 1);
  assert.equal(settings.loans[0].installmentSchedule[0].dueMonth, '2027-01');

  // Clobber immunity: stale SAVE_STATE tries to resurrect reverted pay_auto_2026-10_loan_c1
  const originalSettledLoan = {
    id: 'loan_c1',
    employeeId: emp.id,
    type: 'loan',
    loanType: 'monthly',
    amount: 700,
    totalAmount: 700,
    paidAmount: 700,
    date: '2026-10-10',
    dueMonth: '2026-10',
    startMonth: '2026-10',
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    decisionRevision: 1,
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_c1', month: '2026-10', date: '2026-10-20', amount: 700, type: 'payroll_auto' }
    ],
    updatedAt: '2026-10-21T00:00:00.000Z'
  };
  const { updatedLoan: serverDeferredLoan, revertedAutoPaymentId } = applyLoanDeferral(originalSettledLoan, {
    fromMonth: '2026-10',
    toMonth: '2026-12',
    orgSettings,
    nowIso: '2026-12-02T10:00:00.000Z'
  });

  // Server state vs stale client state
  const existingServer = {
    loans: [serverDeferredLoan],
    requests: [],
    _deletedIds: [revertedAutoPaymentId]
  };
  const staleIncoming = {
    loans: [originalSettledLoan],
    requests: [],
    _deletedIds: []
  };
  protectApprovedSideEffectsAgainstStaleClobber(existingServer, staleIncoming);
  assert.equal(staleIncoming.loans[0].dueMonth, '2026-12', 'Clobber guard must preserve deferred dueMonth');
  assert.equal(staleIncoming.loans[0].paymentsHistory.length, 0, 'Clobber guard must not resurrect reverted pay_auto');
  assert.equal(staleIncoming.loans[0].paidAmount, 0);

  // Also test smartMergeStates with missing _deletedIds in stale local
  const merged = smartMergeStates(
    { loans: [originalSettledLoan], requests: [] },
    { loans: [serverDeferredLoan], requests: [] }
  );
  assert.equal(merged.loans[0].dueMonth, '2026-12', 'smartMergeStates must preserve deferred dueMonth');
  assert.equal(merged.loans[0].paymentsHistory.length, 0, 'smartMergeStates must strip revertedAutoPaymentId from paymentsHistory');
  assert.equal(merged.loans[0].paidAmount, 0);
}

// ── 10. Task 4 Regression: Reverted pay_auto resurrection & schedule revert immunity (emp 11 repro) ──
{
  // 10A: Loan was deferred 2026-11 -> 2026-12 (single installment), then stale local client ran autoSettle at a later updatedAt
  const cleanOriginalLoan = {
    id: 'loan_emp11_repro',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 500,
    totalAmount: 500,
    paidAmount: 0,
    monthsCount: 3,
    monthlyDeduction: 167,
    date: '2026-11-19',
    dueMonth: '2026-11',
    firstInstallmentMonth: '2026-11',
    startMonth: '2026-11',
    status: 'approved',
    adminApproved: true,
    decisionRevision: 1,
    paymentsHistory: [
      {
        id: 'pay_auto_2026-11_loan_emp11_repro',
        month: '2026-11',
        date: '2026-11-25',
        amount: 167,
        type: 'payroll_auto'
      }
    ],
    updatedAt: '2026-11-26T00:00:00.000Z'
  };

  const deferredRes = applyLoanDeferral(cleanOriginalLoan, {
    fromMonth: '2026-11',
    toMonth: '2026-12',
    shiftRemaining: false,
    reason: 'تأجيل قسط شهر 11 إلى شهر 12',
    orgSettings,
    nowIso: '2026-12-02T18:50:27.005Z'
  });
  const serverLoanAfterDefer = deferredRes.updatedLoan;
  assert.equal(deferredRes.revertedAutoPaymentId, 'pay_auto_2026-11_loan_emp11_repro');
  assert.equal(serverLoanAfterDefer.dueMonth, '2026-12');

  // Simulate stale client re-settling 2026-11 at 18:54:19Z (newer updatedAt than 18:50:27Z!) without knowing about deferral
  const staleResettledLocalLoan = {
    ...cleanOriginalLoan,
    installmentSchedule: [
      { installmentNumber: 1, originalMonth: '2026-11', dueMonth: '2026-11', amount: 167, paidAmount: 167, status: 'paid', paymentId: 'pay_auto_2026-11_loan_emp11_repro' },
      { installmentNumber: 2, originalMonth: '2026-12', dueMonth: '2026-12', amount: 167, paidAmount: 0, status: 'scheduled' },
      { installmentNumber: 3, originalMonth: '2027-01', dueMonth: '2027-01', amount: 166, paidAmount: 0, status: 'scheduled' }
    ],
    decisionRevision: 2, // e.g. client or another mutation bumped rev too
    updatedAt: '2026-12-02T18:54:19.286Z'
  };

  // Merge stale local (18:54:19Z) with server (18:50:27Z, has scheduleUpdatedAt & deferralsLog)
  const merged = smartMergeStates(
    { loans: [staleResettledLocalLoan], requests: [], _deletedIds: [] },
    { loans: [serverLoanAfterDefer], requests: [], _deletedIds: ['pay_auto_2026-11_loan_emp11_repro'] }
  );
  const mergedLoan = merged.loans[0];
  assert.equal(mergedLoan.paymentsHistory.length, 0, 'smartMergeStates must keep reverted pay_auto removed');
  assert.equal(mergedLoan.paidAmount, 0, 'smartMergeStates must keep paidAmount at 0');
  assert.equal(mergedLoan.dueMonth, '2026-12', 'smartMergeStates must keep deferred dueMonth 2026-12 despite newer local updatedAt');
  assert.equal(mergedLoan.installmentSchedule[0].dueMonth, '2026-12', 'smartMergeStates must keep installment 1 deferred to 2026-12');
  assert.notEqual(mergedLoan.installmentSchedule[0].status, 'paid', 'Installment 1 must NOT appear paid after payment is stripped');

  // Protect clobber guard when stale incoming has newer updatedAt AND equal/higher decisionRevision without scheduleUpdatedAt
  const existingServer = {
    loans: [serverLoanAfterDefer],
    requests: [],
    _deletedIds: ['pay_auto_2026-11_loan_emp11_repro']
  };
  const staleIncoming = {
    loans: [staleResettledLocalLoan],
    requests: [],
    _deletedIds: []
  };
  protectApprovedSideEffectsAgainstStaleClobber(existingServer, staleIncoming);
  assert.equal(staleIncoming.loans[0].paymentsHistory.length, 0, 'Clobber guard must strip reverted pay_auto');
  assert.equal(staleIncoming.loans[0].dueMonth, '2026-12', 'Clobber guard must preserve deferred dueMonth 2026-12');
  assert.equal(staleIncoming.loans[0].installmentSchedule[0].dueMonth, '2026-12', 'Clobber guard must preserve deferred schedule');

  // 10B: normalizeLoanSchedule must self-heal if a revertedAutoPaymentId ever crept back into paymentsHistory or schedule.status === paid
  const corruptedLoan = {
    ...serverLoanAfterDefer,
    paymentsHistory: [
      { id: 'pay_auto_2026-11_loan_emp11_repro', month: '2026-11', date: '2026-11-25', amount: 167, type: 'payroll_auto' }
    ],
    installmentSchedule: [
      { installmentNumber: 1, originalMonth: '2026-11', dueMonth: '2026-11', amount: 167, paidAmount: 167, status: 'paid', paymentId: 'pay_auto_2026-11_loan_emp11_repro' },
      { installmentNumber: 2, originalMonth: '2026-12', dueMonth: '2026-12', amount: 167, paidAmount: 0, status: 'scheduled' },
      { installmentNumber: 3, originalMonth: '2027-01', dueMonth: '2027-01', amount: 166, paidAmount: 0, status: 'scheduled' }
    ]
  };
  const healedNorm = normalizeLoanSchedule(corruptedLoan, orgSettings);
  assert.equal(healedNorm.totalPaid, 0, 'normalizeLoanSchedule must ignore payments whose id appears in deferralsLog[].revertedAutoPaymentId');
  assert.equal(healedNorm.schedule[0].status, 'scheduled', 'normalizeLoanSchedule must reset paid status when its payment was reverted');

  // 10C: Overpayment preview on 2026-12 with 200 EGP (when 2026-12 due = 167 and 2027-01 = 166)
  const afterNovSettled = {
    ...cleanOriginalLoan,
    paidAmount: 167,
    remainingAmount: 333,
    installmentSchedule: [
      { installmentNumber: 1, originalMonth: '2026-11', dueMonth: '2026-11', amount: 167, paidAmount: 167, status: 'paid', paymentId: 'pay_auto_2026-11_loan_emp11_repro' },
      { installmentNumber: 2, originalMonth: '2026-12', dueMonth: '2026-12', amount: 167, paidAmount: 0, status: 'scheduled' },
      { installmentNumber: 3, originalMonth: '2027-01', dueMonth: '2027-01', amount: 166, paidAmount: 0, status: 'scheduled' }
    ]
  };
  const overPrev200 = previewManualPaymentAllocation(afterNovSettled, {
    amount: 200,
    targetMonth: '2026-12',
    orgSettings
  });
  assert.equal(overPrev200.isOverpayment, true);
  assert.equal(overPrev200.isFullPayoff, false);
  assert.equal(overPrev200.currentMonthDue, 167);
  assert.equal(overPrev200.fifoPreview.nextInstallmentMonth, '2027-01');
  assert.equal(overPrev200.fifoPreview.nextInstallmentAfter, 133);
}

console.log('✅ All Task 1, Task 2, Task 3 & Task 4 regression tests passed!');
