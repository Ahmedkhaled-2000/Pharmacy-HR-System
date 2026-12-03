import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLoanBucket,
  computeLoanItemMetrics,
  buildEmployeeLoansBreakdown,
  buildExecutiveLoansDirectory
} from '../src/utils/loansDirectoryViewModel.js';
import {
  archiveSettledLoansAcrossCollections,
  computeEmployeeLoanDeductionsForPeriod
} from '../src/utils/loansEngine.js';

const orgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPayoutStartTime: '00:00',
  payrollPayoutEndTime: '23:59'
};

const branches = [
  { id: 'br_1', name: 'الفرع الرئيسي' },
  { id: 'br_2', name: 'فرع المعادي' }
];

const employees = [
  { id: 'emp_1', code: '101', name: 'أحمد محمد', branchId: 'br_1' },
  { id: 'emp_2', code: '102', name: 'سارة علي', branchId: 'br_2' },
  { id: 'emp_3', code: '103', name: 'خالد حسن', branchId: 'br_1' }, // zero loans
  { id: 'emp_4', code: '104', name: 'مريم طارق', branchId: 'br_2' } // only archived settled loan
];

test('Scenario 1: Zero-loan and fully-archived employees are hidden from visibleEmployees', () => {
  const loansList = [
    {
      id: 'loan_m1',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمد',
      employeeCode: '101',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'monthly',
      amount: 1000,
      paidAmount: 0,
      date: '2026-11-25',
      dueMonth: '2026-12',
      paymentsHistory: []
    },
    {
      id: 'loan_arch_only',
      employeeId: 'emp_4',
      employeeName: 'مريم طارق',
      employeeCode: '104',
      branchId: 'br_2',
      type: 'loan',
      loanType: 'monthly',
      amount: 500,
      paidAmount: 500,
      status: 'paid',
      adminArchivedFromList: true,
      adminArchivedAt: '2026-12-01T10:00:00.000Z',
      date: '2026-10-05',
      dueMonth: '2026-10',
      paymentsHistory: [
        { id: 'pay_auto_2026-10_loan_arch_only', month: '2026-10', date: '2026-10-20', amount: 500, type: 'payroll_auto' }
      ]
    }
  ];

  const dir = buildExecutiveLoansDirectory({
    employees,
    loansList,
    branches,
    filterBranch: '',
    filterStatus: 'all',
    searchQuery: '',
    orgSettings
  });

  const visibleIds = dir.visibleEmployees.map((e) => e.id);
  assert.deepEqual(visibleIds, ['emp_1']);
  assert.ok(!visibleIds.includes('emp_3'), 'Zero-loan employee must be hidden');
  assert.ok(!visibleIds.includes('emp_4'), 'Employee with only archived loans must be hidden from visibleEmployees');

  assert.equal(dir.statusFilterCounts.all, 1, 'statusFilterCounts.all must only count employees with active loans');
  assert.equal(dir.archivedEmployees.map((e) => e.id).join(','), 'emp_4');
});

test('Scenario 2: 3-Way categorization distinguishes monthly, installment, and meds (including installment meds)', () => {
  assert.equal(
    classifyLoanBucket({ type: 'loan', loanType: 'monthly', monthsCount: 1 }),
    'monthly'
  );
  assert.equal(
    classifyLoanBucket({ type: 'loan', loanType: 'installment', monthsCount: 4 }),
    'installment'
  );
  assert.equal(
    classifyLoanBucket({ type: 'loan', monthsCount: 3 }),
    'installment'
  );
  assert.equal(
    classifyLoanBucket({ type: 'meds', loanType: 'monthly', monthsCount: 1 }),
    'meds'
  );
  assert.equal(
    classifyLoanBucket({ type: 'credit_medicine', loanType: 'installment', monthsCount: 3 }),
    'meds',
    'Installment meds must stay in meds bucket'
  );
  assert.equal(
    classifyLoanBucket({ type: 'medication', loanType: 'installment', monthsCount: 2 }),
    'meds'
  );

  const instMedsMetrics = computeLoanItemMetrics(
    {
      id: 'med_inst_1',
      employeeId: 'emp_2',
      type: 'credit_medicine',
      loanType: 'installment',
      amount: 900,
      monthsCount: 3,
      monthlyDeduction: 300,
      dueMonth: '2026-12',
      paymentsHistory: [
        { id: 'p1', month: '2026-12', date: '2026-12-01', amount: 300, type: 'manual_settlement' }
      ]
    },
    orgSettings
  );

  assert.equal(instMedsMetrics.bucket, 'meds');
  assert.equal(instMedsMetrics.isInstallment, true);
  assert.equal(instMedsMetrics.total, 900);
  assert.equal(instMedsMetrics.paid, 300);
  assert.equal(instMedsMetrics.remaining, 600);
  assert.equal(instMedsMetrics.monthsCount, 3);
  assert.equal(instMedsMetrics.paidInstallmentsCount, 1);
  assert.equal(instMedsMetrics.nextDueMonth, '2027-01');
  assert.equal(instMedsMetrics.isSettled, false);
});

test('Scenario 3: Mixed employee holding Monthly + Installment + Meds calculates exact per-bucket breakdown and respects reverted auto payments', () => {
  const emp2Loans = [
    {
      id: 'l_month_1',
      employeeId: 'emp_2',
      type: 'loan',
      loanType: 'monthly',
      amount: 1000,
      paidAmount: 1000,
      date: '2026-11-01',
      dueMonth: '2026-11',
      paymentsHistory: [
        { id: 'pay_auto_2026-11_l_month_1', month: '2026-11', date: '2026-11-20', amount: 1000, type: 'payroll_auto' }
      ],
      deferralsLog: [
        { id: 'def_1', fromMonth: '2026-11', toMonth: '2026-12', revertedAutoPaymentId: 'pay_auto_2026-11_l_month_1' }
      ]
    },
    {
      id: 'l_inst_1',
      employeeId: 'emp_2',
      type: 'loan',
      loanType: 'installment',
      amount: 3000,
      monthsCount: 3,
      monthlyDeduction: 1000,
      dueMonth: '2026-11',
      paymentsHistory: [
        { id: 'pay_auto_2026-11_l_inst_1', month: '2026-11', date: '2026-11-20', amount: 1000, type: 'payroll_auto' }
      ]
    },
    {
      id: 'l_meds_1',
      employeeId: 'emp_2',
      type: 'meds',
      loanType: 'monthly',
      amount: 400,
      dueMonth: '2026-12',
      paymentsHistory: []
    },
    {
      id: 'l_meds_2',
      employeeId: 'emp_2',
      type: 'meds',
      loanType: 'installment',
      amount: 600,
      monthsCount: 2,
      monthlyDeduction: 300,
      dueMonth: '2026-12',
      paymentsHistory: []
    }
  ];

  const breakdown = buildEmployeeLoansBreakdown(emp2Loans, orgSettings);

  assert.equal(breakdown.hasMultipleTypes, true);
  assert.equal(breakdown.activeCount, 4);
  assert.equal(breakdown.isFullySettledAndArchivable, false);

  // Reverted payment on l_month_1 must leave remaining = 1000
  assert.equal(breakdown.monthly.count, 1);
  assert.equal(breakdown.monthly.total, 1000);
  assert.equal(breakdown.monthly.paid, 0);
  assert.equal(breakdown.monthly.remaining, 1000);

  assert.equal(breakdown.installment.count, 1);
  assert.equal(breakdown.installment.total, 3000);
  assert.equal(breakdown.installment.paid, 1000);
  assert.equal(breakdown.installment.remaining, 2000);
  assert.equal(breakdown.installment.monthlyInstallmentSum, 1000);
  assert.equal(breakdown.installment.nextDueMonth, '2026-12');

  assert.equal(breakdown.meds.count, 2);
  assert.equal(breakdown.meds.total, 1000);
  assert.equal(breakdown.meds.paid, 0);
  assert.equal(breakdown.meds.remaining, 1000);
  assert.equal(breakdown.meds.installmentCount, 1);
  assert.equal(breakdown.meds.monthlyCount, 1);

  assert.equal(breakdown.totalDebt, 5000);
  assert.equal(breakdown.totalPaid, 1000);
  assert.equal(breakdown.totalRemaining, 4000);
});

test('Scenario 4: buildExecutiveLoansDirectory splits cards cleanly into monthlyCards, installmentCards, medsCards and computes top bucketStats', () => {
  const loansList = [
    {
      id: 'c_m1',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمد',
      employeeCode: '101',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'monthly',
      amount: 800,
      dueMonth: '2026-12',
      paymentsHistory: []
    },
    {
      id: 'c_i1',
      employeeId: 'emp_1',
      employeeName: 'أحمد محمد',
      employeeCode: '101',
      branchId: 'br_1',
      type: 'loan',
      loanType: 'installment',
      amount: 2400,
      monthsCount: 4,
      monthlyDeduction: 600,
      dueMonth: '2026-11',
      paymentsHistory: [
        { id: 'pi1', month: '2026-11', date: '2026-11-20', amount: 600, type: 'payroll_auto' }
      ]
    },
    {
      id: 'c_med1',
      employeeId: 'emp_2',
      employeeName: 'سارة علي',
      employeeCode: '102',
      branchId: 'br_2',
      type: 'meds',
      loanType: 'monthly',
      amount: 350,
      dueMonth: '2026-12',
      paymentsHistory: []
    },
    {
      id: 'c_arch',
      employeeId: 'emp_4',
      employeeName: 'مريم طارق',
      employeeCode: '104',
      branchId: 'br_2',
      type: 'loan',
      loanType: 'monthly',
      amount: 1000,
      paidAmount: 1000,
      adminArchivedFromList: true,
      dueMonth: '2026-10',
      paymentsHistory: [
        { id: 'pa1', month: '2026-10', date: '2026-10-20', amount: 1000, type: 'payroll_auto' }
      ]
    }
  ];

  const dirAll = buildExecutiveLoansDirectory({
    employees,
    loansList,
    branches,
    filterBranch: '',
    filterStatus: 'all',
    searchQuery: '',
    orgSettings
  });

  assert.equal(dirAll.monthlyCards.length, 1);
  assert.equal(dirAll.monthlyCards[0].id, 'c_m1');
  assert.equal(dirAll.installmentCards.length, 1);
  assert.equal(dirAll.installmentCards[0].id, 'c_i1');
  assert.equal(dirAll.medsCards.length, 1);
  assert.equal(dirAll.medsCards[0].id, 'c_med1');

  assert.equal(dirAll.bucketStats.monthly.total, 800);
  assert.equal(dirAll.bucketStats.monthly.remaining, 800);
  assert.equal(dirAll.bucketStats.installment.total, 2400);
  assert.equal(dirAll.bucketStats.installment.remaining, 1800);
  assert.equal(dirAll.bucketStats.meds.total, 350);
  assert.equal(dirAll.bucketStats.meds.remaining, 350);
  assert.equal(dirAll.bucketStats.overall.remaining, 2950);

  // Branch filter isolates br_2 cards & employees
  const dirBr2 = buildExecutiveLoansDirectory({
    employees,
    loansList,
    branches,
    filterBranch: 'br_2',
    filterStatus: 'all',
    searchQuery: '',
    orgSettings
  });
  assert.deepEqual(dirBr2.visibleEmployees.map((e) => e.id), ['emp_2']);
  assert.equal(dirBr2.monthlyCards.length, 0);
  assert.equal(dirBr2.installmentCards.length, 0);
  assert.equal(dirBr2.medsCards.length, 1);
  assert.equal(dirBr2.archivedEmployees.map((e) => e.id).join(','), 'emp_4');
});

test('Scenario 5: Settled employee archival moves them to archivedEmployees, preserves payroll history, and supports restoration', () => {
  const settledLoan = {
    id: 'loan_set_1',
    employeeId: 'emp_1',
    employeeName: 'أحمد محمد',
    employeeCode: '101',
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 700,
    paidAmount: 700,
    status: 'paid',
    adminApproved: true,
    date: '2026-10-05',
    dueMonth: '2026-10',
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_set_1', month: '2026-10', date: '2026-10-20', amount: 700, type: 'payroll_auto' }
    ]
  };

  const baseState = {
    orgSettings,
    employees,
    branches,
    loans: [settledLoan],
    requests: []
  };

  const dirBefore = buildExecutiveLoansDirectory({
    employees,
    loansList: baseState.loans,
    branches,
    orgSettings
  });
  assert.equal(dirBefore.visibleEmployees.length, 1);
  assert.equal(dirBefore.visibleEmployees[0].breakdown.isFullySettledAndArchivable, true);
  assert.equal(dirBefore.archivedEmployees.length, 0);

  // Archive settled loan
  const archivedRes = archiveSettledLoansAcrossCollections(baseState, {
    employeeId: 'emp_1',
    archived: true,
    actorName: 'الإدارة العليا',
    reason: 'إزالة من القائمة بعد تمام السداد',
    nowIso: '2026-12-03T12:00:00.000Z'
  });

  const dirAfterArchive = buildExecutiveLoansDirectory({
    employees,
    loansList: archivedRes.updatedLoans,
    branches,
    orgSettings
  });
  assert.equal(dirAfterArchive.visibleEmployees.length, 0);
  assert.equal(dirAfterArchive.archivedEmployees.length, 1);
  assert.equal(dirAfterArchive.archivedEmployees[0].id, 'emp_1');

  // Payroll history remains intact for historical month 2026-10
  const payrollCheck = computeEmployeeLoanDeductionsForPeriod('emp_1', '2026-10', {
    ...baseState,
    loans: archivedRes.updatedLoans
  });
  assert.equal(payrollCheck.totalDeduction, 700);

  // Restore back to directory
  const restoredRes = archiveSettledLoansAcrossCollections(
    { ...baseState, loans: archivedRes.updatedLoans },
    {
      employeeId: 'emp_1',
      archived: false,
      actorName: 'صاحب العمل',
      nowIso: '2026-12-03T13:00:00.000Z'
    }
  );
  const dirAfterRestore = buildExecutiveLoansDirectory({
    employees,
    loansList: restoredRes.updatedLoans,
    branches,
    orgSettings
  });
  assert.equal(dirAfterRestore.visibleEmployees.length, 1);
  assert.equal(dirAfterRestore.archivedEmployees.length, 0);
});

test('Scenario 6: Missing-employee requests-only loan carrying branchId stays visible under matching filterBranch', () => {
  const reqOnlyMissingEmpLoan = {
    id: 'req_missing_emp_1',
    employeeId: 'emp_deleted_999',
    employeeName: 'موظف غير مسجل حالياً',
    employeeCode: '999',
    branchId: 'br_2',
    type: 'loan',
    loanType: 'monthly',
    amount: 600,
    paidAmount: 0,
    status: 'approved',
    date: '2026-12-01',
    dueMonth: '2026-12',
    paymentsHistory: []
  };

  const dirMatch = buildExecutiveLoansDirectory({
    employees,
    loansList: [reqOnlyMissingEmpLoan],
    branches,
    filterBranch: 'br_2',
    filterStatus: 'all',
    orgSettings
  });
  assert.deepEqual(dirMatch.visibleEmployees.map((e) => e.id), ['emp_deleted_999']);
  assert.equal(dirMatch.monthlyCards.length, 1);
  assert.equal(dirMatch.monthlyCards[0].id, 'req_missing_emp_1');

  const dirOtherBranch = buildExecutiveLoansDirectory({
    employees,
    loansList: [reqOnlyMissingEmpLoan],
    branches,
    filterBranch: 'br_1',
    filterStatus: 'all',
    orgSettings
  });
  assert.equal(dirOtherBranch.visibleEmployees.length, 0);
  assert.equal(dirOtherBranch.monthlyCards.length, 0);
});
