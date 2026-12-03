import assert from 'node:assert/strict';
import { normalizeState } from '../src/utils/formatters.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

const waiveIso = '2026-11-24T10:00:00.000Z';
const reactivateIso = '2026-11-24T12:00:00.000Z';
const rewaiveIso = '2026-11-24T14:00:00.000Z';

// 1. normalizeState must NOT re-cancel a reactivated incident from an older approved objection
const rawState = {
  employees: [{ id: 'emp_1', code: '101', name: 'Test Emp' }],
  requests: [
    {
      id: 'obj_req_101',
      penaltyId: 'late_inc_emp_1_2026-11-10',
      employeeId: 'emp_1',
      date: '2026-11-10',
      type: 'penalty_objection',
      status: 'approved',
      adminApproved: true,
      approvedAt: waiveIso,
      objection: { status: 'approved', resolvedAt: waiveIso }
    }
  ],
  lateIncidents: [
    {
      id: 'late_inc_emp_1_2026-11-10',
      employeeId: 'emp_1',
      date: '2026-11-10',
      status: 'approved',
      isCancelled: false,
      waived: false,
      isReactivated: true,
      reactivatedAt: reactivateIso,
      updatedAt: reactivateIso,
      deductionMinutes: 30,
      penaltyAmount: 50
    }
  ],
  adjustments: [
    {
      id: 'adj_late_1',
      employeeId: 'emp_1',
      date: '2026-11-10',
      type: 'deduction',
      amount: 50
    }
  ]
};

const normalized = normalizeState(rawState);
const normInc = normalized.lateIncidents.find((i) => i.id === 'late_inc_emp_1_2026-11-10');
assert.strictEqual(normInc.status, 'approved', 'normalizeState must honor newer reactivation over older approved objection');
assert.strictEqual(normInc.isCancelled, false, 'normalizeState must keep isCancelled=false');
assert.strictEqual(normInc.penaltyAmount, 50, 'normalizeState must preserve penaltyAmount');
assert.strictEqual(normalized.adjustments.length, 1, 'normalizeState must keep adjustment after newer reactivation');

// 2. Disciplinary penalty cancel vs prior approval: newer cancellation wins in smartMergeStates
const approvedReqState = {
  requests: [
    {
      id: 'disc_101',
      type: 'disciplinary_penalty',
      employeeId: 'emp_1',
      status: 'approved',
      adminApproved: true,
      isCancelled: false,
      approvedAt: waiveIso,
      updatedAt: waiveIso
    }
  ]
};

const cancelledReqState = {
  requests: [
    {
      id: 'disc_101',
      type: 'disciplinary_penalty',
      employeeId: 'emp_1',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      adminApproved: false,
      approvedAt: waiveIso,
      cancelledAt: reactivateIso,
      waivedAt: reactivateIso,
      updatedAt: reactivateIso,
      cancellationReason: 'إلغاء بقرار الإدارة'
    }
  ]
};

const mergedCancelFromRemote = smartMergeStates(approvedReqState, cancelledReqState);
const reqAfterCancel1 = mergedCancelFromRemote.requests.find((r) => r.id === 'disc_101');
assert.strictEqual(reqAfterCancel1.status, 'cancelled', 'Newer cancelled request must override older approved request');
assert.strictEqual(reqAfterCancel1.adminApproved, false, 'Cancelled request must clear adminApproved');
assert.strictEqual(reqAfterCancel1.isCancelled, true);

// 3. Re-cancelling a previously reactivated late incident & shift with newer timestamp wins
const reactivatedState = {
  shifts: [
    {
      id: 'shift_1',
      employeeId: 'emp_1',
      date: '2026-11-10',
      timeIn: '10:30',
      latePenaltyExempt: false,
      latePenaltyWaived: false,
      isReactivated: true,
      reactivatedAt: reactivateIso,
      updatedAt: reactivateIso
    }
  ],
  lateIncidents: [
    {
      id: 'late_inc_emp_1_2026-11-10',
      employeeId: 'emp_1',
      shiftId: 'shift_1',
      date: '2026-11-10',
      status: 'approved',
      isCancelled: false,
      waived: false,
      isReactivated: true,
      reactivatedAt: reactivateIso,
      updatedAt: reactivateIso,
      deductionMinutes: 30,
      penaltyAmount: 50
    }
  ]
};

const rewaivedState = {
  shifts: [
    {
      id: 'shift_1',
      employeeId: 'emp_1',
      date: '2026-11-10',
      timeIn: '10:30',
      latePenaltyExempt: true,
      latePenaltyWaived: true,
      isReactivated: false,
      reactivatedAt: null,
      waiveReason: 'إلغاء نهائي',
      waivedAt: rewaiveIso,
      updatedAt: rewaiveIso
    }
  ],
  lateIncidents: [
    {
      id: 'late_inc_emp_1_2026-11-10',
      employeeId: 'emp_1',
      shiftId: 'shift_1',
      date: '2026-11-10',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      isReactivated: false,
      reactivatedAt: null,
      waiverSource: 'admin_manual_override',
      waiverType: 'admin',
      cancellationReason: 'إلغاء نهائي',
      cancelledAt: rewaiveIso,
      waivedAt: rewaiveIso,
      updatedAt: rewaiveIso,
      deductionMinutes: 0,
      penaltyAmount: 0
    }
  ]
};

const mergedRewaived = smartMergeStates(reactivatedState, rewaivedState);
const finalInc = mergedRewaived.lateIncidents.find((i) => i.id === 'late_inc_emp_1_2026-11-10');
const finalShift = mergedRewaived.shifts.find((s) => s.id === 'shift_1');
assert.strictEqual(finalInc.status, 'cancelled', 'Newer re-waiver must override older reactivation');
assert.strictEqual(finalInc.isReactivated, false, 'Re-waived incident must clear isReactivated');
assert.strictEqual(finalShift.latePenaltyExempt, true, 'Newer shift re-waiver must override older shift reactivation');
assert.strictEqual(finalShift.isReactivated, false, 'Re-waived shift must clear isReactivated');

console.log('✅ ALL PENALTY REBOUND REGRESSION PATHS PASSED (3/3)!');
