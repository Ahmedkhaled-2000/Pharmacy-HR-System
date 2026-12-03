import test from 'node:test';
import assert from 'node:assert/strict';
import {
  archiveSettledEmployeeLoans,
  archiveSettledLoansAcrossCollections,
  applyLoanDeferral,
  applyLoanScheduleUpdate,
  computeEmployeeLoanDeductionsForPeriod,
  getEmployeeUnifiedLoans
} from '../src/utils/loansEngine.js';
import {
  archiveSettledEmployeeLoans as coreArchiveSettledEmployeeLoans
} from '../server/loans-settlement-core.js';
import {
  archiveSettledLoansAcrossCollections as serverArchiveSettledLoansAcrossCollections
} from '../server/payroll-loans-daemon.js';
import { protectApprovedSideEffectsAgainstStaleClobber } from '../server/state-clobber-guard.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

const orgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPayoutStartTime: '00:00',
  payrollPayoutEndTime: '23:59'
};

const emp = { id: 'emp_501', code: '501', name: 'محمود عادل', branchId: 'br_1' };

test('(a) archiving settled loan sets adminArchivedFromList: true and preserves paidAmount & paymentsHistory', () => {
  const history = [
    { id: 'pay_auto_2026-10_loan_s1', month: '2026-10', date: '2026-10-20', amount: 1000, type: 'payroll_auto' }
  ];
  const settledLoan = {
    id: 'loan_s1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 1000,
    remainingAmount: 0,
    date: '2026-10-05',
    dueMonth: '2026-10',
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    decisionRevision: 2,
    paymentsHistory: history
  };

  const nowIso = '2026-12-03T10:00:00.000Z';
  const res = archiveSettledEmployeeLoans([settledLoan], {
    employeeId: emp.id,
    archived: true,
    actorName: 'المدير العام',
    reason: 'تصفية السجلات المسددة',
    nowIso
  });

  assert.equal(res.archivedCount, 1);
  assert.deepEqual(res.affectedIds, ['loan_s1']);
  const archived = res.updatedRecords[0];
  assert.equal(archived.adminArchivedFromList, true);
  assert.equal(archived.adminArchivedAt, nowIso);
  assert.equal(archived.adminArchivedBy, 'المدير العام');
  assert.equal(archived.adminArchiveReason, 'تصفية السجلات المسددة');
  assert.equal(archived.decisionRevision, 3);
  assert.equal(archived.decisionUpdatedAt, nowIso);
  assert.equal(archived.paidAmount, 1000);
  assert.deepEqual(archived.paymentsHistory, history);

  // Also verify core pure export & getEmployeeUnifiedLoans preservation
  const coreRes = coreArchiveSettledEmployeeLoans([settledLoan], {
    loanIds: ['loan_s1'],
    archived: true,
    actorName: 'المدير العام',
    nowIso
  });
  assert.equal(coreRes.updatedRecords[0].adminArchivedFromList, true);

  const unified = getEmployeeUnifiedLoans(emp.id, {
    orgSettings,
    loans: [archived],
    requests: []
  });
  assert.equal(unified.length, 1);
  assert.equal(unified[0].adminArchivedFromList, true);
  assert.equal(unified[0].adminArchivedAt, nowIso);
  assert.equal(unified[0].adminArchivedBy, 'المدير العام');
  assert.equal(unified[0].decisionRevision, 3);
  assert.equal(unified[0].decisionUpdatedAt, nowIso);
});

test('(b) attempting to archive an unpaid loan throws Error with statusCode 400', () => {
  const unpaidLoan = {
    id: 'loan_u1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'installment',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 400,
    monthsCount: 2,
    monthlyDeduction: 500,
    date: '2026-11-01',
    dueMonth: '2026-11',
    status: 'partial',
    adminApproved: true,
    paymentsHistory: [
      { id: 'pay_manual_1', month: '2026-11', date: '2026-11-10', amount: 400, type: 'manual_settlement' }
    ]
  };

  assert.throws(
    () => archiveSettledEmployeeLoans([unpaidLoan], { employeeId: emp.id, archived: true }),
    (err) => err instanceof Error && err.statusCode === 400
  );

  // Also rejects when deferralsLog reverted the only auto payment so real remaining > 0.01
  const revertedLoan = {
    id: 'loan_u2',
    employeeId: emp.id,
    type: 'loan',
    loanType: 'monthly',
    amount: 500,
    paidAmount: 500,
    paymentsHistory: [
      { id: 'pay_auto_2026-11_loan_u2', month: '2026-11', amount: 500, type: 'payroll_auto' }
    ],
    deferralsLog: [
      { id: 'def_1', fromMonth: '2026-11', toMonth: '2026-12', revertedAutoPaymentId: 'pay_auto_2026-11_loan_u2' }
    ]
  };
  assert.throws(
    () => archiveSettledEmployeeLoans([revertedLoan], { loanIds: ['loan_u2'], archived: true }),
    (err) => err instanceof Error && err.statusCode === 400
  );
});

test('(c) unarchiving (archived: false) restores adminArchivedFromList: false and increments decisionRevision', () => {
  const archivedLoan = {
    id: 'loan_s2',
    employeeId: emp.id,
    type: 'loan',
    loanType: 'monthly',
    amount: 800,
    paidAmount: 800,
    status: 'paid',
    adminArchivedFromList: true,
    adminArchivedAt: '2026-12-01T10:00:00.000Z',
    adminArchivedBy: 'المدير العام',
    decisionRevision: 4
  };

  const restoreIso = '2026-12-03T12:00:00.000Z';
  const res = archiveSettledEmployeeLoans([archivedLoan], {
    loanIds: ['loan_s2'],
    archived: false,
    actorName: 'صاحب العمل',
    nowIso: restoreIso
  });

  assert.equal(res.archivedCount, 1);
  const restored = res.updatedRecords[0];
  assert.equal(restored.adminArchivedFromList, false);
  assert.equal(restored.adminUnarchivedAt, restoreIso);
  assert.equal(restored.adminUnarchivedBy, 'صاحب العمل');
  assert.equal(restored.decisionRevision, 5);
  assert.equal(restored.decisionUpdatedAt, restoreIso);
  assert.equal(restored.updatedAt, restoreIso);
});

test('(d) protectApprovedSideEffectsAgainstStaleClobber and smartMergeStates preserve adminArchivedFromList against stale payloads and allow explicit newer unarchive', () => {
  const archivedAt = '2026-12-03T10:00:00.000Z';
  const archivedLoan = {
    id: 'loan_arch_1',
    requestId: 'req_arch_1',
    employeeId: emp.id,
    type: 'loan',
    amount: 1000,
    paidAmount: 1000,
    status: 'paid',
    adminApproved: true,
    adminArchivedFromList: true,
    adminArchivedAt: archivedAt,
    adminArchivedBy: 'الإدارة العليا',
    decisionRevision: 3,
    decisionUpdatedAt: archivedAt,
    updatedAt: archivedAt
  };
  const archivedRequest = {
    id: 'req_arch_1',
    employeeId: emp.id,
    type: 'loan',
    amount: 1000,
    paidAmount: 1000,
    status: 'paid',
    adminApproved: true,
    adminArchivedFromList: true,
    adminArchivedAt: archivedAt,
    adminArchivedBy: 'الإدارة العليا',
    decisionRevision: 3,
    decisionUpdatedAt: archivedAt,
    updatedAt: archivedAt
  };

  // Stale client payload predating archival (even with a bumped local clock or missing field)
  const staleLoanWithoutArchive = {
    id: 'loan_arch_1',
    requestId: 'req_arch_1',
    employeeId: emp.id,
    type: 'loan',
    amount: 1000,
    paidAmount: 1000,
    status: 'paid',
    adminApproved: true,
    decisionRevision: 3,
    updatedAt: '2026-12-03T10:05:00.000Z'
  };
  const staleRequestWithoutArchive = {
    id: 'req_arch_1',
    employeeId: emp.id,
    type: 'loan',
    amount: 1000,
    paidAmount: 1000,
    status: 'paid',
    adminApproved: true,
    decisionRevision: 3,
    updatedAt: '2026-12-03T10:05:00.000Z'
  };

  const incomingStale = {
    loans: [staleLoanWithoutArchive],
    requests: [staleRequestWithoutArchive],
    _deletedIds: []
  };
  protectApprovedSideEffectsAgainstStaleClobber(
    { loans: [archivedLoan], requests: [archivedRequest], _deletedIds: [] },
    incomingStale
  );

  assert.equal(incomingStale.loans[0].adminArchivedFromList, true, 'Server clobber guard must preserve adminArchivedFromList on loans');
  assert.equal(incomingStale.loans[0].adminArchivedAt, archivedAt);
  assert.equal(incomingStale.loans[0].adminArchivedBy, 'الإدارة العليا');
  assert.equal(incomingStale.loans[0].decisionRevision, 3);

  assert.equal(incomingStale.requests[0].adminArchivedFromList, true, 'Server clobber guard must preserve adminArchivedFromList on requests');
  assert.equal(incomingStale.requests[0].adminArchivedAt, archivedAt);
  assert.equal(incomingStale.requests[0].adminArchivedBy, 'الإدارة العليا');
  assert.equal(incomingStale.requests[0].decisionRevision, 3);

  // Explicit newer unarchive (higher decisionRevision) must be allowed
  const unarchivedAt = '2026-12-03T11:00:00.000Z';
  const explicitUnarchiveLoan = {
    ...archivedLoan,
    adminArchivedFromList: false,
    adminUnarchivedAt: unarchivedAt,
    adminUnarchivedBy: 'صاحب العمل',
    decisionRevision: 4,
    decisionUpdatedAt: unarchivedAt,
    updatedAt: unarchivedAt
  };
  const explicitUnarchiveRequest = {
    ...archivedRequest,
    adminArchivedFromList: false,
    adminUnarchivedAt: unarchivedAt,
    adminUnarchivedBy: 'صاحب العمل',
    decisionRevision: 4,
    decisionUpdatedAt: unarchivedAt,
    updatedAt: unarchivedAt
  };
  const incomingUnarchive = {
    loans: [explicitUnarchiveLoan],
    requests: [explicitUnarchiveRequest],
    _deletedIds: []
  };
  protectApprovedSideEffectsAgainstStaleClobber(
    { loans: [archivedLoan], requests: [archivedRequest], _deletedIds: [] },
    incomingUnarchive
  );
  assert.equal(incomingUnarchive.loans[0].adminArchivedFromList, false, 'Explicit higher-revision unarchive on loans must succeed');
  assert.equal(incomingUnarchive.requests[0].adminArchivedFromList, false, 'Explicit higher-revision unarchive on requests must succeed');

  // Explicit unarchive with equal revision but newer adminUnarchivedAt > adminArchivedAt must also be allowed
  const equalRevNewerUnarchive = {
    loans: [{
      ...archivedLoan,
      adminArchivedFromList: false,
      adminUnarchivedAt: unarchivedAt,
      adminUnarchivedBy: 'صاحب العمل',
      decisionRevision: 3,
      decisionUpdatedAt: archivedAt,
      updatedAt: archivedAt
    }],
    requests: [{
      ...archivedRequest,
      adminArchivedFromList: false,
      adminUnarchivedAt: unarchivedAt,
      adminUnarchivedBy: 'صاحب العمل',
      decisionRevision: 3,
      decisionUpdatedAt: archivedAt,
      updatedAt: archivedAt
    }],
    _deletedIds: []
  };
  protectApprovedSideEffectsAgainstStaleClobber(
    { loans: [archivedLoan], requests: [archivedRequest], _deletedIds: [] },
    equalRevNewerUnarchive
  );
  assert.equal(equalRevNewerUnarchive.loans[0].adminArchivedFromList, false, 'Newer adminUnarchivedAt > adminArchivedAt must allow unarchive on loans');
  assert.equal(equalRevNewerUnarchive.requests[0].adminArchivedFromList, false, 'Newer adminUnarchivedAt > adminArchivedAt must allow unarchive on requests');

  // Client smartMergeStates symmetry check
  const mergedStaleWinsArchive = smartMergeStates(
    { loans: [staleLoanWithoutArchive], requests: [staleRequestWithoutArchive] },
    { loans: [archivedLoan], requests: [archivedRequest] }
  );
  assert.equal(mergedStaleWinsArchive.loans[0].adminArchivedFromList, true);
  assert.equal(mergedStaleWinsArchive.requests[0].adminArchivedFromList, true);

  const mergedUnarchiveWins = smartMergeStates(
    { loans: [explicitUnarchiveLoan], requests: [explicitUnarchiveRequest] },
    { loans: [archivedLoan], requests: [archivedRequest] }
  );
  assert.equal(mergedUnarchiveWins.loans[0].adminArchivedFromList, false);
  assert.equal(mergedUnarchiveWins.requests[0].adminArchivedFromList, false);
});

test('(e) computeEmployeeLoanDeductionsForPeriod still accounts for historical settled loan payments when adminArchivedFromList is true', () => {
  const archivedSettledLoan = {
    id: 'loan_hist_1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 1200,
    totalAmount: 1200,
    paidAmount: 1200,
    remainingAmount: 0,
    date: '2026-10-05',
    dueMonth: '2026-10',
    startMonth: '2026-10',
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    adminArchivedFromList: true,
    adminArchivedAt: '2026-12-03T10:00:00.000Z',
    adminArchivedBy: 'الإدارة العليا',
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_hist_1', month: '2026-10', date: '2026-10-20', amount: 1200, type: 'payroll_auto' }
    ]
  };

  const calc = computeEmployeeLoanDeductionsForPeriod(emp.id, '2026-10', {
    orgSettings,
    employees: [emp],
    loans: [archivedSettledLoan],
    requests: []
  });

  assert.equal(calc.hasLoans, true);
  assert.equal(calc.totalDeduction, 1200);
  assert.equal(calc.items.length, 1);
  assert.equal(calc.items[0].alreadySettledInRecord, true);
  assert.equal(calc.items[0].deductedThisMonth, 1200);
});

test('(f) employee-wide archival across mixed settings.loans and settings.requests-only loans', () => {
  const settledInLoans = {
    id: 'loan_mix_1',
    employeeId: emp.id,
    employeeCode: emp.code,
    type: 'loan',
    loanType: 'monthly',
    amount: 500,
    totalAmount: 500,
    paidAmount: 500,
    status: 'paid',
    adminApproved: true,
    decisionRevision: 1,
    paymentsHistory: [{ id: 'pay_m1', month: '2026-10', amount: 500, type: 'payroll_auto' }]
  };

  const unpaidReqOnlyLoan = {
    id: 'req_only_unpaid',
    employeeId: emp.id,
    employeeCode: emp.code,
    type: 'meds',
    loanType: 'monthly',
    amount: 400,
    totalAmount: 400,
    paidAmount: 100,
    status: 'partial',
    adminApproved: true,
    decisionRevision: 1,
    paymentsHistory: [{ id: 'pay_m2', month: '2026-10', amount: 100, type: 'manual_settlement' }]
  };

  const unrelatedLeaveReq = {
    id: 'req_leave_ignore',
    employeeId: emp.id,
    type: 'leave',
    status: 'approved',
    adminApproved: true
  };

  const pendingLoanReq = {
    id: 'req_loan_pending_ignore',
    employeeId: emp.id,
    type: 'loan',
    amount: 300,
    paidAmount: 0,
    status: 'pending'
  };

  // 1. Must reject with 400 if employee has settled loan in loans[] AND unpaid requests-only loan in requests[]
  assert.throws(
    () => archiveSettledLoansAcrossCollections(
      {
        orgSettings,
        loans: [settledInLoans],
        requests: [unpaidReqOnlyLoan, unrelatedLeaveReq, pendingLoanReq]
      },
      { employeeId: emp.id, loanIds: null, archived: true }
    ),
    (err) => err instanceof Error && err.statusCode === 400
  );

  // 2. When BOTH loans[] record and requests-only loan are settled, employee-wide archival must archive both
  const settledReqOnlyLoan = {
    ...unpaidReqOnlyLoan,
    id: 'req_only_settled',
    paidAmount: 400,
    status: 'paid',
    paymentsHistory: [{ id: 'pay_m2_full', month: '2026-10', amount: 400, type: 'manual_settlement' }]
  };

  // Also include a prefix-less paired loan (loan_pair_9 <-> req_pair_9 without requestId) where loans[] holds the payment
  const pairedLoan = {
    id: 'loan_pair_9',
    employeeId: emp.id,
    type: 'loan',
    amount: 700,
    paidAmount: 700,
    status: 'paid',
    adminApproved: true,
    paymentsHistory: [{ id: 'pay_p9', month: '2026-10', amount: 700, type: 'payroll_auto' }]
  };
  const pairedReqWithoutReqId = {
    id: 'req_pair_9',
    employeeId: emp.id,
    type: 'loan',
    amount: 700,
    paidAmount: 0,
    status: 'approved',
    adminApproved: true,
    paymentsHistory: []
  };

  const nowIso = '2026-12-03T15:55:00.000Z';
  const archRes = serverArchiveSettledLoansAcrossCollections(
    {
      orgSettings,
      loans: [settledInLoans, pairedLoan],
      requests: [settledReqOnlyLoan, pairedReqWithoutReqId, unrelatedLeaveReq, pendingLoanReq]
    },
    { employeeId: emp.id, loanIds: null, archived: true, actorName: 'الإدارة العليا', nowIso }
  );

  assert.equal(archRes.updatedLoans[0].adminArchivedFromList, true);
  assert.equal(archRes.updatedLoans[1].adminArchivedFromList, true);
  assert.equal(archRes.updatedRequests[0].adminArchivedFromList, true, 'requests-only settled loan must be archived');
  assert.equal(archRes.updatedRequests[1].adminArchivedFromList, true, 'paired request without requestId must be archived');
  assert.equal(archRes.updatedRequests[2].adminArchivedFromList, undefined, 'leave request must not be touched');
  assert.equal(archRes.updatedRequests[3].adminArchivedFromList, undefined, 'pending loan request must not be touched');
  assert.deepEqual(archRes.affectedIds.sort(), ['loan_mix_1', 'loan_pair_9', 'req_only_settled', 'req_pair_9'].sort());
  assert.equal(archRes.updatedTargetLoans.length, 3, 'updatedTargetLoans coalesces paired loan_pair_9 & req_pair_9');

  // 3. Employee-wide unarchive restores all archived loans across both collections
  const unarchRes = archiveSettledLoansAcrossCollections(
    {
      orgSettings,
      loans: archRes.updatedLoans,
      requests: archRes.updatedRequests
    },
    { employeeId: emp.id, loanIds: null, archived: false, actorName: 'صاحب العمل', nowIso: '2026-12-03T16:00:00.000Z' }
  );
  assert.equal(unarchRes.updatedLoans[0].adminArchivedFromList, false);
  assert.equal(unarchRes.updatedLoans[1].adminArchivedFromList, false);
  assert.equal(unarchRes.updatedRequests[0].adminArchivedFromList, false);
  assert.equal(unarchRes.updatedRequests[1].adminArchivedFromList, false);
});

test('(g) deferring or updating a settled+archived loan back to unpaid clears adminArchivedFromList to false and bumps decisionRevision', () => {
  const settledArchivedLoan = {
    id: 'loan_reopen_1',
    employeeId: emp.id,
    employeeCode: emp.code,
    branchId: 'br_1',
    type: 'loan',
    loanType: 'monthly',
    amount: 1000,
    totalAmount: 1000,
    paidAmount: 1000,
    remainingAmount: 0,
    date: '2026-10-05',
    dueMonth: '2026-10',
    startMonth: '2026-10',
    status: 'paid',
    isPaid: true,
    adminApproved: true,
    adminArchivedFromList: true,
    adminArchivedAt: '2026-11-25T10:00:00.000Z',
    adminArchivedBy: 'الإدارة العليا',
    decisionRevision: 3,
    paymentsHistory: [
      { id: 'pay_auto_2026-10_loan_reopen_1', month: '2026-10', date: '2026-10-20', amount: 1000, type: 'payroll_auto' }
    ]
  };

  // 1. Deferring the auto-settled month to an unsettled future month reopens the loan
  const deferIso = '2026-12-03T16:10:00.000Z';
  const deferredRes = applyLoanDeferral(settledArchivedLoan, {
    fromMonth: '2026-10',
    toMonth: '2026-12',
    actorName: 'المدير المالي',
    nowIso: deferIso,
    orgSettings
  });
  assert.equal(deferredRes.updatedLoan.remainingAmount, 1000);
  assert.equal(deferredRes.updatedLoan.isPaid, false);
  assert.equal(deferredRes.updatedLoan.adminArchivedFromList, false);
  assert.equal(deferredRes.updatedLoan.adminUnarchivedAt, deferIso);
  assert.equal(deferredRes.updatedLoan.adminUnarchivedBy, 'المدير المالي');
  assert.equal(deferredRes.updatedLoan.decisionRevision, 4);

  // 2. Updating the loan amount higher than paidAmount also reopens the loan out of archive
  const editIso = '2026-12-03T16:15:00.000Z';
  const editedRes = applyLoanScheduleUpdate(settledArchivedLoan, {
    amount: 1500,
    actorName: 'صاحب العمل',
    nowIso: editIso,
    orgSettings
  });
  assert.equal(editedRes.updatedLoan.remainingAmount, 500);
  assert.equal(editedRes.updatedLoan.isPaid, false);
  assert.equal(editedRes.updatedLoan.adminArchivedFromList, false);
  assert.equal(editedRes.updatedLoan.adminUnarchivedAt, editIso);
  assert.equal(editedRes.updatedLoan.adminUnarchivedBy, 'صاحب العمل');
  assert.equal(editedRes.updatedLoan.decisionRevision, 4);
});
