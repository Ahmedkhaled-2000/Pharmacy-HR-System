import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enforceFrozenCycleRequestGuard,
  resolveAdjustmentUpdateServer,
  resolveLeaveUpdateServer,
  resolvePermissionUpdateServer
} from '../server/request-attributes-core.js';
import { applyServerRequestDecisionSideEffects } from '../server/request-decision-executor.js';

const orgSettings = {
  payrollStartDay: 21,
  payrollEndDay: 20,
  payrollPeriodFrozen: {
    '2026-10': { isFrozen: true },
    '2026-11': { isFrozen: false }
  }
};

const emp = {
  id: 'emp_10',
  code: '10',
  name: 'عماد القيم',
  salary: 3600,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  compOffBalance: 5,
  branchId: 'br_1',
  branchName: 'المخزن'
};

test('enforceFrozenCycleRequestGuard blocks non-owner in frozen cycle with 403 and allows owner', () => {
  const reqInOct = { id: 'req_b1', type: 'bonus', date: '2026-10-10', status: 'approved', adminApproved: true };

  const adminRes = enforceFrozenCycleRequestGuard({
    request: reqInOct,
    updates: { unitValue: 2 },
    orgSettings,
    verifiedRole: 'admin'
  });
  assert.equal(adminRes.allowed, false);
  assert.equal(adminRes.statusCode, 403);
  assert.equal(adminRes.cycleMonth, '2026-10');

  // Moving an unfrozen request INTO frozen cycle by non-owner also blocked
  const reqMovingIn = { id: 'req_b2', type: 'bonus', date: '2026-11-10', status: 'approved', adminApproved: true };
  const moveRes = enforceFrozenCycleRequestGuard({
    request: reqMovingIn,
    updates: { date: '2026-10-15' },
    orgSettings,
    verifiedRole: 'admin'
  });
  assert.equal(moveRes.allowed, false);
  assert.equal(moveRes.statusCode, 403);

  const ownerRes = enforceFrozenCycleRequestGuard({
    request: reqInOct,
    updates: { unitValue: 2 },
    orgSettings,
    verifiedRole: 'owner'
  });
  assert.equal(ownerRes.allowed, true);
});

test('resolveAdjustmentUpdateServer recalculates amount, bumps only touched adjustment revision, and tombstones kind flips', () => {
  const settings = {
    orgSettings,
    employees: [emp],
    branches: [{ id: 'br_1', name: 'المخزن' }],
    requests: [
      {
        id: 'req_bonus_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        employeeName: emp.name,
        branchId: 'br_1',
        type: 'bonus',
        subType: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        adminApproved: true,
        decisionRevision: 1
      }
    ],
    adjustments: [
      {
        id: 'adj_bonus_req_bonus_1',
        requestId: 'req_bonus_1',
        employeeId: emp.id,
        type: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        decisionRevision: 1
      },
      {
        id: 'adj_unrelated',
        requestId: 'req_other',
        employeeId: 'emp_99',
        type: 'bonus',
        amount: 500,
        decisionRevision: 4
      }
    ],
    _deletedIds: []
  };

  const out = resolveAdjustmentUpdateServer({
    settings,
    reqItem: settings.requests[0],
    updates: { type: 'penalty', unitType: 'days', unitValue: 2, reason: 'تعديل إداري' },
    empObj: emp,
    actorName: 'المدير العام',
    actorRole: 'owner',
    nowIso: '2026-12-02T22:00:00.000Z'
  });

  assert.equal(out.updatedRequest.type, 'penalty');
  assert.equal(out.updatedRequest.amount, 276.92);
  assert.equal(out.updatedRequest.decisionRevision, 2);
  assert.ok(out.removedAdjustmentIds.includes('adj_bonus_req_bonus_1'), 'Old adj_bonus_* ID must be tombstoned on kind flip');
  assert.ok(settings._deletedIds.includes('adj_bonus_req_bonus_1'));
  assert.equal(out.upsertedAdjustment.id, 'adj_pen_req_bonus_1');
  assert.equal(out.upsertedAdjustment.type, 'deduction');
  assert.equal(out.upsertedAdjustment.amount, 276.92);
  assert.equal(out.upsertedAdjustment.decisionRevision, 2);

  // Unrelated adjustment revision must remain untouched (4)
  const unrelated = settings.adjustments.find((a) => a.id === 'adj_unrelated');
  assert.equal(unrelated.decisionRevision, 4);
  assert.equal(settings.adjustments.filter((a) => a.requestId === 'req_bonus_1').length, 1);
});

test('resolveLeaveUpdateServer recalculates compOffBalance delta across leave type & daysCount changes', () => {
  const settings = {
    orgSettings,
    employees: [{ ...emp, compOffBalance: 5 }],
    branches: [{ id: 'br_1', name: 'المخزن' }],
    requests: [
      {
        id: 'req_lv_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        type: 'leave_comp_off',
        leaveType: 'comp_off',
        startDate: '2026-12-02',
        endDate: '2026-12-03',
        daysCount: 2,
        status: 'approved',
        adminApproved: true,
        _compOffDeducted: true,
        _compOffDeductedDays: 2,
        decisionRevision: 1
      }
    ],
    leaveRequests: [
      {
        id: 'req_lv_1',
        originalRequestId: 'req_lv_1',
        employeeId: emp.id,
        leaveType: 'comp_off',
        startDate: '2026-12-02',
        endDate: '2026-12-03',
        daysCount: 2,
        status: 'approved',
        decisionRevision: 1
      }
    ],
    leaveHistory: [
      {
        id: 'lhist_req_lv_1',
        originalRequestId: 'req_lv_1',
        employeeId: emp.id,
        leaveType: 'comp_off',
        startDate: '2026-12-02',
        endDate: '2026-12-03',
        daysCount: 2,
        status: 'approved',
        decisionRevision: 1
      }
    ]
  };

  // Case 1: increase comp_off 2 -> 3 days (should deduct 1 more -> balance 4)
  const r1 = resolveLeaveUpdateServer({
    settings,
    reqItem: settings.requests[0],
    updates: { leaveType: 'comp_off', startDate: '2026-12-02', endDate: '2026-12-04', daysCount: 3 },
    empObj: settings.employees[0],
    actorName: 'الإدارة العليا',
    actorRole: 'admin',
    nowIso: '2026-12-02T22:10:00.000Z'
  });
  assert.equal(r1.updatedEmployee.compOffBalance, 4);
  assert.equal(r1.updatedRequest.daysCount, 3);
  assert.equal(settings.leaveHistory[0].daysCount, 3);

  // Case 2: convert comp_off (3 days) -> annual leave (should refund +3 -> balance 7)
  const r2 = resolveLeaveUpdateServer({
    settings,
    reqItem: r1.updatedRequest,
    updates: { leaveType: 'annual', startDate: '2026-12-02', endDate: '2026-12-04', daysCount: 3 },
    empObj: r1.updatedEmployee,
    actorName: 'الإدارة العليا',
    actorRole: 'admin',
    nowIso: '2026-12-02T22:12:00.000Z'
  });
  assert.equal(r2.updatedEmployee.compOffBalance, 7);
  assert.equal(r2.updatedRequest.leaveType, 'annual');
});

test('resolvePermissionUpdateServer updates shifts & lateIncidents for paid->unpaid and duration changes without client arrays', () => {
  const settings = {
    orgSettings,
    employees: [emp],
    requests: [
      {
        id: 'req_perm_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        type: 'permission',
        date: '2026-12-01',
        hours: 2,
        durationMinutes: 120,
        startTime: '09:00',
        endTime: '11:00',
        compensationType: 'paid',
        isPaid: true,
        isUnpaid: false,
        status: 'approved',
        adminApproved: true,
        decisionRevision: 1
      }
    ],
    permissionRequests: [
      {
        id: 'req_perm_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        type: 'permission',
        date: '2026-12-01',
        hours: 2,
        compensationType: 'paid',
        isPaid: true,
        isUnpaid: false,
        status: 'approved',
        decisionRevision: 1
      }
    ],
    shifts: [
      {
        id: 'sh_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        date: '2026-12-01',
        timeIn: '10:30',
        timeOut: '17:00',
        scheduledStart: '09:00',
        lateMinutes: 90,
        hasApprovedPermission: true,
        permissionApproved: true,
        permissionUnpaid: false,
        isUnpaidPermission: false,
        approvedPermissionHours: 2,
        latePenaltyWaived: true,
        decisionRevision: 1
      }
    ],
    lateIncidents: [
      {
        id: 'inc_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        date: '2026-12-01',
        lateMinutes: 90,
        status: 'cancelled',
        isCancelled: true,
        waived: true,
        latePenaltyWaived: true,
        decisionRevision: 1
      }
    ]
  };

  // Switch paid -> unpaid & shrink hours to 1h -> 90m late > 60m perm = 30m uncovered lateness
  const permOut = resolvePermissionUpdateServer({
    settings,
    reqItem: settings.requests[0],
    updates: { compensationType: 'unpaid', hours: 1, durationMinutes: 60, endTime: '10:00' },
    empObj: emp,
    actorName: 'الإدارة العليا',
    actorRole: 'admin',
    nowIso: '2026-12-02T22:15:00.000Z'
  });

  assert.equal(permOut.updatedRequest.compensationType, 'unpaid');
  assert.equal(permOut.updatedRequest.isUnpaid, true);
  assert.equal(permOut.updatedRequest.hours, 1);
  assert.equal(permOut.updatedShifts[0].permissionUnpaid, true);
  assert.equal(permOut.updatedShifts[0].isUnpaidPermission, true);
  assert.equal(permOut.updatedShifts[0].approvedPermissionHours, 1);
  assert.equal(permOut.updatedShifts[0].uncoveredLateMinutes, 30);
});

test('applyServerRequestDecisionSideEffects supports decision=update_attributes for adjustments, leaves, and permissions', async () => {
  const settings = {
    orgSettings,
    employees: [emp],
    branches: [{ id: 'br_1', name: 'المخزن' }],
    requests: [
      {
        id: 'req_adj_exec',
        employeeId: emp.id,
        employeeCode: emp.code,
        branchId: 'br_1',
        type: 'bonus',
        unitType: 'days',
        unitValue: 1,
        amount: 138.46,
        date: '2026-12-01',
        status: 'approved',
        adminApproved: true,
        decisionRevision: 1
      }
    ],
    adjustments: [],
    _deletedIds: []
  };

  const execRes = await applyServerRequestDecisionSideEffects({
    settings,
    decidedRequest: settings.requests[0],
    decision: 'update_attributes',
    overrides: { type: 'bonus', unitType: 'days', unitValue: 1.5, reason: 'تحديث بالمعاينة' },
    actorName: 'الإدارة العليا',
    actorRole: 'admin',
    decidedVia: 'api_decide',
    nowIso: '2026-12-02T22:20:00.000Z'
  });

  assert.ok(execRes.touchedSlices.includes('adjustments'));
  assert.equal(execRes.deltaResult.changedAdjustments.length, 1);
  assert.equal(execRes.deltaResult.changedAdjustments[0].amount, 207.69);
  assert.equal(settings.adjustments[0].amount, 207.69);
});
