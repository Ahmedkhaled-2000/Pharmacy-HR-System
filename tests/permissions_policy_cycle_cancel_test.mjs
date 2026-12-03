import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveEffectivePermissionPolicy,
  getPermissionCycleRangeForDate,
  validateIncomingPermissionSubmission
} from '../server/permission-policy-guard.js';
import { normalizeState } from '../src/utils/formatters.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';
import {
  applyApprovedPermissionsToShifts,
  recalculateEmployeeCycleLateness,
  revokePermissionEffectsAndRecalculate,
  reactivatePermissionEffectsAndRecalculate,
  simulatePermissionActionImpact
} from '../src/utils/latePenaltyEngine.js';

test('Permission cycle 21->20 separates 2026-11-05 and 2026-11-22 into distinct cycles', () => {
  const policy = resolveEffectivePermissionPolicy({
    permissionPolicy: {
      maxHoursPerPermission: 2,
      maxPermissionsPerMonth: 2,
      cycleStartDay: 21,
      cycleEndDay: 20,
      updatedAt: '2026-11-28T10:00:00.000Z'
    }
  });

  const novRange = getPermissionCycleRangeForDate('2026-11-05', policy);
  const decRange = getPermissionCycleRangeForDate('2026-11-22', policy);

  assert.equal(novRange.month, '2026-11');
  assert.equal(novRange.startDate, '2026-10-21');
  assert.equal(novRange.endDate, '2026-11-20');

  assert.equal(decRange.month, '2026-12');
  assert.equal(decRange.startDate, '2026-11-21');
  assert.equal(decRange.endDate, '2026-12-20');
});

test('Server guard enforces monthly quota (including pending), blocks duplicate day, and restricts isExceptional to branch/admin/owner', () => {
  const settings = {
    permissionPolicy: {
      maxHoursPerPermission: 2,
      maxPermissionsPerMonth: 2,
      cycleStartDay: 21,
      cycleEndDay: 20,
      updatedAt: '2026-11-28T10:00:00.000Z'
    },
    orgSettings: {
      adminPassword: '123',
      ownerPassword: '181013'
    },
    branches: [{ id: 'br1', password: 'b1' }],
    requests: [
      {
        id: 'perm_1',
        type: 'permission',
        employeeId: 'emp_116',
        employeeCode: '116',
        date: '2026-11-05',
        startTime: '17:00',
        endTime: '19:00',
        hours: 2,
        status: 'approved'
      }
    ],
    permissionRequests: [
      {
        id: 'perm_2',
        type: 'permission',
        employeeId: 'emp_116',
        employeeCode: '116',
        date: '2026-11-13',
        startTime: '17:00',
        endTime: '18:00',
        hours: 1,
        status: 'pending'
      }
    ]
  };

  // 1. 3rd normal permission in same cycle (even though 2nd is still pending) MUST be rejected
  const thirdNormal = validateIncomingPermissionSubmission({
    newReq: {
      id: 'perm_3',
      type: 'permission',
      employeeId: 'emp_116',
      employeeCode: '116',
      date: '2026-11-16',
      startTime: '17:00',
      endTime: '19:00',
      hours: 2,
      isExceptional: false,
      status: 'pending'
    },
    settings,
    issuerContext: { authUser: { role: 'employee', id: 'emp_116' }, headers: { 'x-app-role': 'employee' } }
  });
  assert.equal(thirdNormal.allowed, false);
  assert.equal(thirdNormal.statusCode, 422);
  assert.equal(thirdNormal.code, 'PERMISSION_QUOTA_EXCEEDED');

  // 2. Employee trying to bypass by setting isExceptional: true MUST be rejected with 403
  const empExceptional = validateIncomingPermissionSubmission({
    newReq: {
      id: 'perm_4',
      type: 'permission',
      employeeId: 'emp_116',
      employeeCode: '116',
      date: '2026-11-16',
      startTime: '17:00',
      endTime: '19:00',
      hours: 2,
      isExceptional: true,
      source: 'flutter_mobile_portal',
      status: 'pending'
    },
    settings,
    issuerContext: { authUser: { role: 'employee', id: 'emp_116' }, headers: { 'x-app-role': 'employee' } }
  });
  assert.equal(empExceptional.allowed, false);
  assert.equal(empExceptional.statusCode, 403);
  assert.equal(empExceptional.code, 'EXCEPTIONAL_PERMISSION_FORBIDDEN');

  // 3. Branch manager issuing exceptional permission MUST be allowed
  const branchExceptional = validateIncomingPermissionSubmission({
    newReq: {
      id: 'perm_exc_1',
      type: 'permission',
      employeeId: 'emp_116',
      employeeCode: '116',
      branchId: 'br1',
      date: '2026-11-16',
      startTime: '17:00',
      endTime: '19:00',
      hours: 2,
      isExceptional: true,
      status: 'pending'
    },
    settings,
    issuerContext: { authUser: { role: 'branch', id: 'br1' }, headers: { 'x-app-role': 'branch' } }
  });
  assert.equal(branchExceptional.allowed, true);

  // 4. Next cycle (2026-11-22) allows new normal permission, while duplicate on 2026-11-22 in batch queue is blocked
  const nextCycleFirst = validateIncomingPermissionSubmission({
    newReq: {
      id: 'perm_dec_1',
      type: 'permission',
      employeeId: 'emp_116',
      employeeCode: '116',
      date: '2026-11-22',
      startTime: '17:00',
      endTime: '19:00',
      hours: 2,
      isExceptional: false,
      status: 'pending'
    },
    settings,
    issuerContext: { authUser: { role: 'employee', id: 'emp_116' } }
  });
  assert.equal(nextCycleFirst.allowed, true);

  const sameDayQueued = validateIncomingPermissionSubmission({
    newReq: {
      id: 'perm_dec_dup',
      type: 'permission',
      employeeId: 'emp_116',
      employeeCode: '116',
      date: '2026-11-22',
      startTime: '18:00',
      endTime: '19:00',
      hours: 1,
      isExceptional: false,
      status: 'pending'
    },
    settings,
    pendingQueueItems: [{ request: { id: 'perm_dec_1', type: 'permission', employeeId: 'emp_116', date: '2026-11-22', hours: 2, status: 'pending' } }],
    issuerContext: { authUser: { role: 'employee', id: 'emp_116' } }
  });
  assert.equal(sameDayQueued.allowed, false);
  assert.equal(sameDayQueued.code, 'PERMISSION_DUPLICATE_DATE');
});

test('normalizeState and smartMergeStates preserve and sync permissionPolicy', () => {
  const local = normalizeState({
    permissionPolicy: {
      maxHoursPerPermission: 1.5,
      maxPermissionsPerMonth: 3,
      cycleStartDay: 21,
      cycleEndDay: 20,
      updatedAt: '2026-11-28T12:00:00.000Z'
    },
    orgSettings: {}
  });
  assert.equal(local.orgSettings.permissionPolicy.maxPermissionsPerMonth, 3);
  assert.equal(local.permissionPolicy.maxHoursPerPermission, 1.5);

  const remote = normalizeState({
    permissionPolicy: {
      maxHoursPerPermission: 2,
      maxPermissionsPerMonth: 2,
      cycleStartDay: 21,
      cycleEndDay: 20,
      updatedAt: '2026-11-20T12:00:00.000Z'
    },
    orgSettings: {}
  });

  const merged = smartMergeStates(local, remote);
  assert.equal(merged.permissionPolicy.maxPermissionsPerMonth, 3);
  assert.equal(merged.orgSettings.permissionPolicy.maxPermissionsPerMonth, 3);
});

test('Cancelling a paid permission deducts permission hours from payable wages and recalculates lateness penalty', () => {
  const emp = {
    id: 'emp_116',
    code: '116',
    name: 'أنس خالد',
    branchId: 'br1',
    salary: 6000,
    workDaysPerMonth: 30,
    workHoursPerDay: 8
  };

  const roster = {
    id: 'ros_116',
    employeeId: 'emp_116',
    branchId: 'br1',
    month: '2026-11',
    status: 'approved',
    adminApproved: true,
    schedule: {
      '2026-11-10': { type: 'work', start: '09:00', end: '17:00', hours: 8, branchId: 'br1' }
    }
  };

  const rawShift = {
    id: 'shift_116_10',
    employeeId: 'emp_116',
    employeeCode: '116',
    branchId: 'br1',
    date: '2026-11-10',
    timeIn: '11:00',
    timeOut: '17:00',
    hours: 6,
    workHours: 6,
    netHours: 6,
    actualWorkedHours: 6,
    breakHours: 0
  };

  const paidPerm = {
    id: 'perm_paid_116',
    employeeId: 'emp_116',
    employeeCode: '116',
    branchId: 'br1',
    type: 'permission',
    permType: 'late',
    compensationType: 'paid',
    isPaid: true,
    isUnpaid: false,
    date: '2026-11-10',
    startTime: '09:00',
    endTime: '11:00',
    hours: 2,
    durationMinutes: 120,
    durationText: '2 ساعة',
    status: 'approved',
    adminApproved: true,
    branchApproved: true
  };

  const baseState = {
    employees: [emp],
    branches: [{ id: 'br1', name: 'الفرع الرئيسي' }],
    rosters: [roster],
    shifts: [rawShift],
    requests: [paidPerm],
    permissionRequests: [paidPerm],
    permissions: [],
    lateIncidents: [],
    orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
    bylaws: {
      latePenaltyPolicy: {
        enabled: true,
        tiers: [
          {
            id: 'tier_over_60',
            key: 'late_over_60',
            name: 'أكثر من 60 دقيقة',
            minMinutes: 61,
            maxMinutes: 999,
            penalties: [
              { occurrence: 1, action: 'deduction', label: 'خصم 120 دقيقة', deductionMinutes: 120, isDefaultBeyond: true }
            ]
          }
        ]
      }
    }
  };

  // Step 1: Apply approved paid permission (adds 2 paid hours => 8 payable hours, lateness exempted)
  const shiftsWithPerm = applyApprovedPermissionsToShifts(baseState);
  const stateWithPerm = { ...baseState, shifts: shiftsWithPerm };
  const metricsWithPerm = calculateShiftMetrics(shiftsWithPerm[0], stateWithPerm);
  assert.equal(metricsWithPerm.actualWorkedHours, 6);
  assert.equal(metricsWithPerm.permissionHours, 2);
  assert.equal(metricsWithPerm.payableHours, 8);

  const latenessWithPerm = recalculateEmployeeCycleLateness({
    employeeId: 'emp_116',
    state: stateWithPerm,
    payrollCycleId: '2026-11'
  });
  assert.equal(latenessWithPerm.incidents.length, 1);
  assert.equal(latenessWithPerm.incidents[0].status, 'approved_permission_exempt');
  assert.equal(latenessWithPerm.incidents[0].deductionMinutes, 0);

  // Step 2: Simulate normalizeState marking incident isCancelled: true & approved_permission_exempt
  const normalizedBeforeCancel = normalizeState({
    ...stateWithPerm,
    lateIncidents: latenessWithPerm.incidents
  });
  assert.equal(normalizedBeforeCancel.lateIncidents[0].isCancelled, true);
  assert.equal(normalizedBeforeCancel.lateIncidents[0].status, 'approved_permission_exempt');

  // Step 3: Cancel permission via revokePermissionEffectsAndRecalculate
  const afterCancel = revokePermissionEffectsAndRecalculate({
    perm: paidPerm,
    state: normalizedBeforeCancel,
    actorName: 'المالك',
    reason: 'إلغاء الإذن للاختبار'
  });

  // Verify permission status is cancelled across all arrays and recreated lateness request is active
  const cancelledReqPerm = afterCancel.requests.find((r) => r.id === 'perm_paid_116');
  const cancelledPermReq = afterCancel.permissionRequests.find((r) => r.id === 'perm_paid_116');
  const recreatedLateReq = afterCancel.requests.find((r) => r.subType === 'lateness' && r.date === '2026-11-10');
  assert.equal(cancelledReqPerm?.status, 'cancelled');
  assert.equal(cancelledPermReq?.status, 'cancelled');
  assert.equal(recreatedLateReq?.status, 'approved');
  assert.equal(recreatedLateReq?.deductionMinutes, 120);

  // Verify paid permission hours are stripped and payableHours drops from 8 back to 6
  const cancelledShift = afterCancel.shifts[0];
  assert.equal(cancelledShift.hasApprovedPermission, false);
  assert.equal(cancelledShift.permissionHours, 0);
  const metricsAfterCancel = calculateShiftMetrics(cancelledShift, afterCancel);
  assert.equal(metricsAfterCancel.permissionHours, 0);
  assert.equal(metricsAfterCancel.payableHours, 6);

  // Verify lateness penalty is recalculated and enforced (not stuck in approved_permission_exempt!)
  const incAfterCancel = afterCancel.lateIncidents.find((i) => i.date === '2026-11-10');
  assert.ok(incAfterCancel, 'Lateness incident must be recreated after permission cancellation');
  assert.equal(incAfterCancel.status, 'approved');
  assert.equal(incAfterCancel.isCancelled, false);
  assert.equal(incAfterCancel.isReactivated, true);
  assert.equal(incAfterCancel.deductionMinutes, 120);
  assert.ok(incAfterCancel.penaltyAmount > 0);

  // Verify smartMergeStates against stale remote approved_permission_exempt does NOT revert!
  const mergedWithStaleRemote = smartMergeStates(afterCancel, normalizedBeforeCancel);
  const mergedInc = mergedWithStaleRemote.lateIncidents.find((i) => i.date === '2026-11-10');
  assert.equal(mergedInc.status, 'approved');
  assert.equal(mergedInc.isCancelled, false);
  assert.equal(mergedInc.deductionMinutes, 120);
});

test('Cancel hours_only waives lateness for late/exceptional permission, but applies lateness for early-exit permission', () => {
  const emp = {
    id: 'emp_201',
    code: '201',
    name: 'سارة علي',
    branchId: 'br1',
    salary: 6000,
    workDaysPerMonth: 30,
    workHoursPerDay: 8
  };

  const roster = {
    id: 'ros_201',
    employeeId: 'emp_201',
    branchId: 'br1',
    month: '2026-11',
    status: 'approved',
    adminApproved: true,
    schedule: {
      '2026-11-12': { type: 'work', start: '09:00', end: '17:00', hours: 8, branchId: 'br1' },
      '2026-11-14': { type: 'work', start: '09:00', end: '17:00', hours: 8, branchId: 'br1' }
    }
  };

  const latePerm = {
    id: 'perm_late_201',
    employeeId: 'emp_201',
    employeeCode: '201',
    branchId: 'br1',
    type: 'permission',
    permType: 'late',
    compensationType: 'paid',
    isPaid: true,
    date: '2026-11-12',
    startTime: '09:00',
    endTime: '11:00',
    hours: 2,
    status: 'approved',
    adminApproved: true
  };

  const earlyPerm = {
    id: 'perm_early_201',
    employeeId: 'emp_201',
    employeeCode: '201',
    branchId: 'br1',
    type: 'permission',
    permType: 'early',
    compensationType: 'paid',
    isPaid: true,
    date: '2026-11-14',
    startTime: '15:00',
    endTime: '17:00',
    hours: 2,
    status: 'approved',
    adminApproved: true
  };

  const baseState = normalizeState({
    employees: [emp],
    branches: [{ id: 'br1', name: 'الفرع الرئيسي' }],
    rosters: [roster],
    shifts: [
      { id: 'sh_12', employeeId: 'emp_201', employeeCode: '201', branchId: 'br1', date: '2026-11-12', timeIn: '11:00', timeOut: '17:00', hours: 8, breakHours: 0 },
      { id: 'sh_14', employeeId: 'emp_201', employeeCode: '201', branchId: 'br1', date: '2026-11-14', timeIn: '10:30', timeOut: '15:00', hours: 6.5, breakHours: 0 }
    ],
    requests: [latePerm, earlyPerm],
    permissionRequests: [latePerm, earlyPerm],
    lateIncidents: [],
    orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
    bylaws: {
      latePenaltyPolicy: {
        enabled: true,
        tiers: [
          {
            id: 'tier_over_60',
            key: 'late_over_60',
            name: 'أكثر من 60 دقيقة',
            minMinutes: 61,
            maxMinutes: 999,
            penalties: [
              { occurrence: 1, action: 'deduction', label: 'خصم 120 دقيقة', deductionMinutes: 120, isDefaultBeyond: true }
            ]
          }
        ]
      }
    }
  });

  // 1. Cancel late permission with hours_only -> hours deducted (6h), lateness stays waived!
  const afterLateHoursOnly = revokePermissionEffectsAndRecalculate({
    perm: latePerm,
    state: baseState,
    actorName: 'المالك',
    cancellationMode: 'hours_only'
  });
  const sh12 = afterLateHoursOnly.shifts.find((s) => s.id === 'sh_12');
  assert.equal(calculateShiftMetrics(sh12, afterLateHoursOnly).payableHours, 6);
  const inc12 = afterLateHoursOnly.lateIncidents.find((i) => i.date === '2026-11-12');
  assert.ok(inc12);
  assert.equal(inc12.status, 'cancelled');
  assert.equal(inc12.waiverSource, 'admin_perm_cancel_hours_only');
  assert.equal(inc12.deductionMinutes, 0);
  assert.equal(inc12.penaltyAmount, 0);

  // Verify subsequent cycle recalc preserves hours_only waiver
  const recalcAfterHoursOnly = recalculateEmployeeCycleLateness({
    employeeId: 'emp_201',
    state: afterLateHoursOnly,
    payrollCycleId: '2026-11'
  });
  const inc12Recalc = recalcAfterHoursOnly.incidents.find((i) => i.date === '2026-11-12');
  assert.equal(inc12Recalc.waiverSource, 'admin_perm_cancel_hours_only');
  assert.equal(inc12Recalc.deductionMinutes, 0);

  // 2. Cancel early-exit permission with hours_only -> hours deducted (4.5h) AND lateness policy applies to clock-in (10:30 vs 09:00 = 90m)!
  const afterEarlyHoursOnly = revokePermissionEffectsAndRecalculate({
    perm: earlyPerm,
    state: afterLateHoursOnly,
    actorName: 'المالك',
    cancellationMode: 'hours_only'
  });
  const sh14 = afterEarlyHoursOnly.shifts.find((s) => s.id === 'sh_14');
  assert.equal(calculateShiftMetrics(sh14, afterEarlyHoursOnly).payableHours, 4.5);
  const inc14 = afterEarlyHoursOnly.lateIncidents.find((i) => i.date === '2026-11-14');
  assert.ok(inc14);
  assert.equal(inc14.status, 'approved');
  assert.equal(inc14.isCancelled, false);
  assert.equal(inc14.deductionMinutes, 120);
  assert.ok(inc14.penaltyAmount > 0);
});

test('Reactivating a cancelled permission supports unpaid (waive penalty only) and paid (count hours + waive penalty) + auto-exceptional quota override + Dry-Run simulation', () => {
  const emp = {
    id: 'emp_301',
    code: '301',
    name: 'خالد حسن',
    branchId: 'br1',
    salary: 6000,
    workDaysPerMonth: 30,
    workHoursPerDay: 8
  };

  const roster = {
    id: 'ros_301',
    employeeId: 'emp_301',
    branchId: 'br1',
    month: '2026-11',
    status: 'approved',
    adminApproved: true,
    schedule: {
      '2026-11-15': { type: 'work', start: '09:00', end: '17:00', hours: 8, branchId: 'br1' },
      '2026-11-16': { type: 'work', start: '09:00', end: '17:00', hours: 8, branchId: 'br1' }
    }
  };

  const targetPerm = {
    id: 'perm_301_target',
    employeeId: 'emp_301',
    employeeCode: '301',
    branchId: 'br1',
    type: 'permission',
    permType: 'late',
    compensationType: 'paid',
    date: '2026-11-15',
    startTime: '09:00',
    endTime: '11:00',
    hours: 2,
    status: 'approved',
    adminApproved: true
  };

  // Already 2 other active permissions in this cycle (quota = 2)
  const otherPerm1 = { id: 'perm_301_o1', employeeId: 'emp_301', type: 'permission', permType: 'late', date: '2026-11-02', hours: 1, status: 'approved', adminApproved: true };
  const otherPerm2 = { id: 'perm_301_o2', employeeId: 'emp_301', type: 'permission', permType: 'late', date: '2026-11-05', hours: 1, status: 'approved', adminApproved: true };

  const initial = {
    employees: [emp],
    branches: [{ id: 'br1', name: 'الفرع الرئيسي' }],
    rosters: [roster],
    shifts: [
      { id: 'sh_15', employeeId: 'emp_301', employeeCode: '301', branchId: 'br1', date: '2026-11-15', timeIn: '11:00', timeOut: '17:00', hours: 6, breakHours: 0 },
      { id: 'sh_16', employeeId: 'emp_301', employeeCode: '301', branchId: 'br1', date: '2026-11-16', timeIn: '10:30', timeOut: '17:00', hours: 6.5, breakHours: 0 }
    ],
    requests: [targetPerm, otherPerm1, otherPerm2],
    permissionRequests: [targetPerm, otherPerm1, otherPerm2],
    lateIncidents: [],
    permissionPolicy: { maxHoursPerPermission: 2, maxPermissionsPerMonth: 2, cycleStartDay: 21, cycleEndDay: 20 },
    orgSettings: {
      payrollPayoutStartDay: 21,
      payrollPayoutEndDay: 20,
      payrollPeriodFrozen: { '2026-11': { isFrozen: true } }
    },
    bylaws: {
      latePenaltyPolicy: {
        enabled: true,
        tiers: [
          {
            id: 'tier_over_60',
            key: 'late_over_60',
            name: 'أكثر من 60 دقيقة',
            minMinutes: 61,
            maxMinutes: 999,
            penalties: [
              { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
              { occurrence: 2, action: 'deduction', label: 'خصم 60 دقيقة', deductionMinutes: 60, isDefaultBeyond: true }
            ]
          }
        ]
      }
    }
  };

  // Cancel fully first
  const cancelledState = revokePermissionEffectsAndRecalculate({
    perm: targetPerm,
    state: initial,
    actorName: 'المالك',
    cancellationMode: 'full_recalc'
  });
  const cancelledPerm = cancelledState.requests.find((r) => r.id === 'perm_301_target');
  assert.equal(cancelledPerm.status, 'cancelled');

  // Dry-run simulator checks frozen warning, quota promotion, and unpaid vs paid delta without mutating state
  const simUnpaid = simulatePermissionActionImpact({
    perm: cancelledPerm,
    state: cancelledState,
    actionType: 'reactivate',
    mode: 'unpaid'
  });
  assert.equal(simUnpaid.isCycleFrozen, true);
  assert.equal(simUnpaid.promotedToExceptional, true);
  assert.equal(simUnpaid.afterPayableHours, 6);

  const simPaid = simulatePermissionActionImpact({
    perm: cancelledPerm,
    state: cancelledState,
    actionType: 'reactivate',
    mode: 'paid'
  });
  assert.equal(simPaid.afterPayableHours, 8);
  assert.equal(simPaid.hoursDelta, 2);
  assert.ok(simPaid.wageDeltaAmount > 0);

  // 1. Reactivate as UNPAID: 6h payable (no permission hours added), lateness dropped!
  const reactivatedUnpaid = reactivatePermissionEffectsAndRecalculate({
    perm: cancelledPerm,
    state: cancelledState,
    actorName: 'المالك',
    reactivationMode: 'unpaid'
  });
  const sh15Unpaid = reactivatedUnpaid.shifts.find((s) => s.id === 'sh_15');
  assert.equal(calculateShiftMetrics(sh15Unpaid, reactivatedUnpaid).payableHours, 6);
  const inc15Unpaid = reactivatedUnpaid.lateIncidents.find((i) => i.date === '2026-11-15');
  assert.equal(inc15Unpaid.status, 'approved_permission_exempt');
  assert.equal(inc15Unpaid.deductionMinutes, 0);

  const permUnpaidObj = reactivatedUnpaid.requests.find((r) => r.id === 'perm_301_target');
  assert.equal(permUnpaidObj.isExceptional, true);
  assert.equal(permUnpaidObj.reactivatedAsExceptionalOverride, true);
  assert.equal(permUnpaidObj.actionHistory.length, 2); // cancelled + reactivated

  // 2. Cancel again, then reactivate as PAID: must switch cleanly from unpaid -> paid (8h payable) + waive lateness!
  const reCancelled = revokePermissionEffectsAndRecalculate({
    perm: permUnpaidObj,
    state: reactivatedUnpaid,
    actorName: 'المالك',
    cancellationMode: 'full_recalc'
  });
  const reactivatedPaid = reactivatePermissionEffectsAndRecalculate({
    perm: reCancelled.requests.find((r) => r.id === 'perm_301_target'),
    state: reCancelled,
    actorName: 'المالك',
    reactivationMode: 'paid'
  });
  const sh15Paid = reactivatedPaid.shifts.find((s) => s.id === 'sh_15');
  assert.equal(sh15Paid.isUnpaidPermission, false);
  assert.equal(sh15Paid.compensationType, 'paid');
  assert.equal(calculateShiftMetrics(sh15Paid, reactivatedPaid).payableHours, 8);
  const inc15Paid = reactivatedPaid.lateIncidents.find((i) => i.date === '2026-11-15');
  assert.equal(inc15Paid.status, 'approved_permission_exempt');
  assert.equal(inc15Paid.deductionMinutes, 0);
});
