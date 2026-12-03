import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  isBranchCreatedRequest,
  resolveBranchStageDisplay,
  resolveHigherMgmtStageTimestamp
} from '../src/utils/requestAttributionHelper.js';
import {
  getEmployeeCyclePermissionsHistory,
  getEmployeeCycleLeavesHistory,
  computePermissionFinancialImpactPreview,
  computePermissionDurationEditPreview,
  computeLeaveEditImpactPreview,
  addCalendarDaysIso,
  formatPermissionDurationArabic
} from '../src/utils/requestHistoryHelper.js';
import {
  changePermissionCompensationAndRecalculate,
  changePermissionDurationAndRecalculate
} from '../src/utils/latePenaltyEngine.js';
import { mutateLeaveRequestAttributes } from '../src/utils/leaveMutationEngine.js';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { mergeArrays } from '../src/utils/stateMerger.js';

describe('Request Timestamps, Cycle History Tables & Higher-Mgmt Preview Controls', () => {
  it('1. resolveBranchStageDisplay never falls back to updatedAt and separates submitted vs approved vs auto_admin', () => {
    const baseState = {
      branches: [{ id: 'br_1', name: 'فرع منار الكومي-الحضرة الجديدة', managerName: 'ادهم سمير محمد أبراهيم' }],
      employees: [{ id: '103', name: 'روان', branchId: 'br_1' }]
    };

    // Case A: Exact perm_exc bug from screenshot (createdAt 2026-10-25, approvedAt 2026-10-25, updatedAt 2026-11-28T23:41:18Z)
    const permExcReq = {
      id: 'perm_exc_1792942327976_6rnu7',
      type: 'permission',
      employeeId: '103',
      employeeName: 'روان',
      branchId: 'br_1',
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-10-25T16:32:00.000Z',
      approvedAt: '2026-10-25T16:32:50.000Z',
      updatedAt: '2026-11-28T23:41:18.700Z',
      approvedBy: 'د/ سيف مقرب (المدير العام والمالك)',
      isExceptional: true,
      reason: '[إذن استثنائي]: طلب إذن استثنائي مرفوع من مدير الفرع'
    };
    assert.equal(isBranchCreatedRequest(permExcReq), true);
    const dispPerm = resolveBranchStageDisplay(permExcReq, baseState);
    assert.equal(dispPerm.kind, 'submitted');
    assert.equal(dispPerm.timestamp, '2026-10-25T16:32:00.000Z');
    assert.notEqual(dispPerm.timestamp, permExcReq.updatedAt);

    // Case B: Exact req_leave bug from screenshot (raised by BranchManagerView with targetApproval: 'admin_only', applyOnlyToBranch: true)
    const reqLeave = {
      id: 'req_leave_1794845512440_b8m2l',
      type: 'leave',
      leaveType: 'sick',
      employeeId: '103',
      branchId: 'br_1',
      targetApproval: 'admin_only',
      applyOnlyToBranch: true,
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-11-16T10:11:00.000Z',
      approvedAt: '2026-11-17T11:01:56.000Z',
      updatedAt: '2026-11-28T23:41:18.700Z'
    };
    const dispLeave = resolveBranchStageDisplay(reqLeave, baseState);
    assert.equal(dispLeave.kind, 'submitted');
    assert.equal(dispLeave.timestamp, '2026-11-16T10:11:00.000Z');
    assert.notEqual(dispLeave.timestamp, reqLeave.updatedAt);

    // Case C: Real branch approval with recorded branchApprovedAt
    const branchApprovedReq = {
      id: 'req_100',
      type: 'leave',
      employeeId: '103',
      branchId: 'br_1',
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-11-10T09:00:00.000Z',
      branchApprovedAt: '2026-11-10T10:15:00.000Z',
      approvedAt: '2026-11-10T11:30:00.000Z',
      updatedAt: '2026-11-28T23:41:18.700Z'
    };
    const dispApproved = resolveBranchStageDisplay(branchApprovedReq, baseState);
    assert.equal(dispApproved.kind, 'approved');
    assert.equal(dispApproved.timestamp, '2026-11-10T10:15:00.000Z');

    // Case D: Direct Higher Mgmt approval (admin approved without branchApprovedAt)
    const directAdminReq = {
      id: 'req_101',
      type: 'permission',
      employeeId: '103',
      branchId: 'br_1',
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-11-12T08:00:00.000Z',
      approvedAt: '2026-11-12T08:05:00.000Z',
      updatedAt: '2026-11-28T23:41:18.700Z'
    };
    const dispAdmin = resolveBranchStageDisplay(directAdminReq, baseState);
    assert.equal(dispAdmin.kind, 'auto_admin');
    assert.equal(dispAdmin.timestamp, null);

    // Case E: Higher Mgmt timestamp never falls back to updatedAt
    assert.equal(resolveHigherMgmtStageTimestamp(directAdminReq), '2026-11-12T08:05:00.000Z');
    assert.equal(resolveHigherMgmtStageTimestamp({ status: 'pending', updatedAt: '2026-11-28T23:41:18.700Z' }), null);
  });

  it('2. getEmployeeCyclePermissionsHistory aggregates, deduplicates across slices, and counts monthly quota accurately', () => {
    const state = {
      orgSettings: { payrollPayoutStartDay: 26, payrollPayoutEndDay: 25 },
      permissionPolicy: { maxPermissionsPerMonth: 1, maxHoursPerPermission: 2, cycleStartDay: 26, cycleEndDay: 25 },
      requests: [
        { id: 'perm_1', type: 'permission', employeeId: '103', date: '2026-11-02', startTime: '08:00', endTime: '10:00', hours: 2, status: 'approved', compensationType: 'paid' },
        { id: 'perm_2', type: 'permission', employeeId: '103', date: '2026-11-18', startTime: '19:00', endTime: '22:00', hours: 3, status: 'pending' },
        { id: 'perm_old_cycle', type: 'permission', employeeId: '103', date: '2026-10-15', startTime: '08:00', endTime: '09:00', hours: 1, status: 'approved', compensationType: 'paid' }
      ],
      permissionRequests: [
        { id: 'perm_1', type: 'permission', employeeId: '103', date: '2026-11-02', startTime: '08:00', endTime: '10:00', hours: 2, status: 'approved', compensationType: 'paid' }
      ],
      employees: [{ id: '103', name: 'روان', salary: 6000, workHoursPerDay: 8 }]
    };

    const res = getEmployeeCyclePermissionsHistory({
      state,
      req: state.requests[1],
      employee: state.employees[0]
    });

    assert.equal(res.cycleMonth, '2026-11');
    assert.equal(res.cycleRange.startDate, '2026-10-26');
    assert.equal(res.cycleRange.endDate, '2026-11-25');
    assert.equal(res.allInCycle.length, 2); // excludes perm_old_cycle & deduplicates perm_1
    assert.equal(res.summary.approvedCount, 1);
    assert.equal(res.summary.paidHours, 2);
    assert.equal(res.summary.maxPermissionsPerMonth, 1);
    assert.equal(res.summary.isOverQuota, true);
    assert.equal(res.allInCycle.find((i) => i.isCurrent)?.id, 'perm_2');

    const previewMoney = computePermissionFinancialImpactPreview({
      perm: state.requests[1],
      employee: state.employees[0],
      targetCompensationType: 'unpaid',
      state
    });
    assert.ok(previewMoney.hourlyRate > 0);
    assert.ok(previewMoney.estimatedAmount > 0);
    assert.equal(previewMoney.isUnpaid, true);
  });

  it('3. getEmployeeCycleLeavesHistory detects overlap in current cycle and deduplicates across requests/leaveRequests/leaveHistory', () => {
    const state = {
      orgSettings: { payrollPayoutStartDay: 26, payrollPayoutEndDay: 25 },
      requests: [
        { id: 'lv_1', type: 'leave', employeeId: '103', leaveType: 'annual', startDate: '2026-11-10', endDate: '2026-11-12', days: 3, status: 'approved', adminApproved: true },
        { id: 'lv_2', type: 'leave', employeeId: '103', leaveType: 'sick', startDate: '2026-11-12', endDate: '2026-11-12', days: 1, status: 'pending' }
      ],
      leaveRequests: [
        { id: 'lv_1', type: 'leave', employeeId: '103', leaveType: 'annual', startDate: '2026-11-10', endDate: '2026-11-12', days: 3, status: 'approved' }
      ],
      leaveHistory: [
        { id: 'lh_old', employeeId: '103', type: 'casual', startDate: '2026-10-10', endDate: '2026-10-10', days: 1, status: 'approved' }
      ],
      employees: [{ id: '103', name: 'روان', salary: 6000 }]
    };

    const res = getEmployeeCycleLeavesHistory({ state, req: state.requests[1], employee: state.employees[0] });
    assert.equal(res.allInCycle.length, 2);
    assert.equal(res.summary.approvedDaysInCycle, 3);
    assert.equal(res.summary.hasOverlap, true);
    assert.equal(res.previousInCycle.find((l) => l.overlapsCurrent)?.id, 'lv_1');
  });

  it('4. changePermissionCompensationAndRecalculate toggles paid <-> unpaid cleanly, preserves _baseRawHours & timestamps', () => {
    const initialPerm = {
      id: 'perm_exc_100',
      type: 'permission',
      employeeId: '103',
      date: '2026-11-10',
      reqDate: '2026-11-10',
      startTime: '09:00',
      endTime: '11:00',
      hours: 2,
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      compensationType: 'paid',
      isPaid: true,
      isUnpaid: false,
      createdAt: '2026-11-10T08:00:00.000Z',
      branchApprovedAt: '2026-11-10T08:10:00.000Z',
      approvedAt: '2026-11-10T08:20:00.000Z'
    };

    const state = {
      orgSettings: { payrollPayoutStartDay: 26, payrollPayoutEndDay: 25 },
      employees: [{ id: '103', name: 'روان', branchId: 'br_1', shiftHours: 8, workHoursPerDay: 8, salary: 6000 }],
      rosters: [],
      requests: [initialPerm],
      permissionRequests: [initialPerm],
      shifts: [
        {
          id: 'sh_1',
          employeeId: '103',
          date: '2026-11-10',
          branchId: 'br_1',
          timeIn: '11:00',
          timeOut: '17:00',
          hours: 8,
          _baseRawHours: 6,
          permissionAdjusted: true,
          permissionId: 'perm_exc_100'
        }
      ],
      lateIncidents: []
    };

    const toUnpaidState = changePermissionCompensationAndRecalculate({
      perm: initialPerm,
      state,
      compensationType: 'unpaid',
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    const unpaidPerm = toUnpaidState.requests.find((r) => r.id === 'perm_exc_100');
    assert.equal(unpaidPerm.compensationType, 'unpaid');
    assert.equal(unpaidPerm.isPaid, false);
    assert.equal(unpaidPerm.isUnpaid, true);
    assert.equal(unpaidPerm.createdAt, '2026-11-10T08:00:00.000Z');
    assert.equal(unpaidPerm.branchApprovedAt, '2026-11-10T08:10:00.000Z');
    assert.equal(unpaidPerm.approvedAt, '2026-11-10T08:20:00.000Z');
    assert.equal(toUnpaidState.shifts[0].hours, 6);
    assert.equal(toUnpaidState.shifts[0]._baseRawHours, 6);
    assert.equal(toUnpaidState.shifts[0].isUnpaidPermission, true);
    assert.ok(unpaidPerm.actionHistory.some((h) => h.action === 'compensation_changed' && h.toMode === 'unpaid'));

    // Switch back from unpaid -> paid: must restore 6 + 2 = 8h using preserved _baseRawHours
    const backToPaidState = changePermissionCompensationAndRecalculate({
      perm: unpaidPerm,
      state: toUnpaidState,
      compensationType: 'paid',
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    const repariedPerm = backToPaidState.requests.find((r) => r.id === 'perm_exc_100');
    assert.equal(repariedPerm.compensationType, 'paid');
    assert.equal(backToPaidState.shifts[0].hours, 8);
    assert.equal(backToPaidState.shifts[0].isUnpaidPermission, false);
  });

  it('5. mutateLeaveRequestAttributes changes leaveType safely, updates compOffBalance, and preserves timestamps', () => {
    const leaveReq = {
      id: 'req_leave_900',
      type: 'leave',
      employeeId: '103',
      employeeName: 'روان',
      branchId: 'br_1',
      leaveType: 'annual',
      startDate: '2026-11-15',
      endDate: '2026-11-16',
      days: 2,
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-11-14T10:00:00.000Z',
      branchApprovedAt: '2026-11-14T11:00:00.000Z',
      approvedAt: '2026-11-14T12:00:00.000Z'
    };

    const state = {
      requests: [leaveReq],
      leaveRequests: [leaveReq],
      leaveHistory: [{ ...leaveReq, id: 'lh_900', requestId: 'req_leave_900', type: 'annual' }],
      employees: [{ id: '103', name: 'روان', compOffBalance: 5, leaveHistory: [{ ...leaveReq, requestId: 'req_leave_900', type: 'annual' }] }]
    };

    const res1 = mutateLeaveRequestAttributes({
      state,
      targetLeave: leaveReq,
      newLeaveType: 'comp_off',
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    assert.equal(res1.updatedRequest.leaveType, 'comp_off');
    assert.equal(res1.updatedRequest.approvedAt, '2026-11-14T12:00:00.000Z');
    assert.equal(res1.updatedRequest.branchApprovedAt, '2026-11-14T11:00:00.000Z');
    assert.equal(res1.touchedSlices.employees[0].compOffBalance, 3); // deducted 2 days
    assert.equal(res1.touchedSlices.leaveHistory[0].leaveType, 'comp_off');
    assert.equal(res1.touchedSlices.leaveHistory[0].type, 'comp_off');

    const res2 = mutateLeaveRequestAttributes({
      state: res1.updatedState,
      targetLeave: res1.updatedRequest,
      newLeaveType: 'unpaid',
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    assert.equal(res2.updatedRequest.leaveType, 'unpaid');
    assert.equal(res2.touchedSlices.employees[0].compOffBalance, 5); // restored 2 days
    assert.ok(res2.updatedRequest.actionHistory.length >= 2);
  });

  it('6. stateMerger preserves terminal attribution timestamps, compensationType, leaveType and actionHistory', () => {
    const serverArr = [
      {
        id: 'req_m1',
        type: 'permission',
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        createdAt: '2026-11-01T10:00:00.000Z',
        branchApprovedAt: '2026-11-01T10:10:00.000Z',
        approvedAt: '2026-11-01T10:20:00.000Z',
        compensationType: 'paid',
        isPaid: true,
        isUnpaid: false,
        updatedAt: '2026-11-28T23:41:18.700Z',
        decisionRevision: 1
      }
    ];
    const localArr = [
      {
        id: 'req_m1',
        type: 'permission',
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        createdAt: '2026-11-01T10:00:00.000Z',
        branchApprovedAt: '2026-11-01T10:10:00.000Z',
        approvedAt: '2026-11-01T10:20:00.000Z',
        compensationType: 'unpaid',
        isPaid: false,
        isUnpaid: true,
        actionHistory: [{ action: 'compensation_changed', toMode: 'unpaid', at: '2026-11-29T12:00:00.000Z' }],
        updatedAt: '2026-11-29T12:00:00.000Z',
        decisionRevision: 2
      }
    ];

    const merged = mergeArrays(serverArr, localArr);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].branchApprovedAt, '2026-11-01T10:10:00.000Z');
    assert.equal(merged[0].approvedAt, '2026-11-01T10:20:00.000Z');
    assert.equal(merged[0].compensationType, 'unpaid');
    assert.equal(merged[0].actionHistory.length, 1);
  });

  it('7. Backend & Frontend enforce Higher Management / Owner RBAC for update_attributes', () => {
    const backendSrc = [
      fs.readFileSync(path.resolve('server/hr-backend.js'), 'utf8'),
      fs.readFileSync(path.resolve('server/requests-decide-handler.js'), 'utf8'),
      fs.readFileSync(path.resolve('server/request-attributes-core.js'), 'utf8')
    ].join('\n');
    assert.match(backendSrc, /decision\s*===\s*'update_attributes'/);
    assert.match(backendSrc, /status\(403\)/);
    assert.match(backendSrc, /متاح للإدارة العليا والمالك فقط/);

    const branchViewSrc = fs.readFileSync(path.resolve('src/components/branch-manager/BranchManagerView.jsx'), 'utf8');
    assert.match(branchViewSrc, /canEditLeaveType=\{false\}/);
    assert.match(branchViewSrc, /canEditCompensation=\{false\}/);

    const requestsModSrc = fs.readFileSync(path.resolve('src/components/requests/RequestsModule.jsx'), 'utf8');
    assert.match(requestsModSrc, /isHigherMgmtOrOwner/);
    assert.match(requestsModSrc, /canEditLeaveType=\{isHigherMgmtOrOwner\}/);
    assert.match(requestsModSrc, /canEditCompensation=\{isHigherMgmtOrOwner\}/);
    assert.match(requestsModSrc, /canEditDuration=\{isHigherMgmtOrOwner\}/);
    assert.match(backendSrc, /originalHours/);
    assert.match(backendSrc, /originalDaysCount/);
  });

  it('8. changePermissionDurationAndRecalculate edits hours/minutes/range safely, preserves _baseRawHours & originalHours, and recalculates shifts', () => {
    const perm = {
      id: 'perm_dur_1',
      type: 'permission',
      permType: 'late',
      employeeId: '103',
      date: '2026-11-12',
      reqDate: '2026-11-12',
      startTime: '08:00',
      endTime: '11:00',
      hours: 3,
      durationMinutes: 180,
      durationText: '3 ساعة',
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      compensationType: 'paid',
      isPaid: true,
      isUnpaid: false,
      createdAt: '2026-11-12T07:50:00.000Z',
      branchApprovedAt: '2026-11-12T08:00:00.000Z',
      approvedAt: '2026-11-12T08:15:00.000Z'
    };

    const state = {
      orgSettings: { payrollPayoutStartDay: 26, payrollPayoutEndDay: 25 },
      employees: [{ id: '103', name: 'روان', branchId: 'br_1', shiftHours: 8, workHoursPerDay: 8, salary: 6000 }],
      rosters: [],
      requests: [perm],
      permissionRequests: [perm],
      shifts: [
        {
          id: 'sh_dur_1',
          employeeId: '103',
          date: '2026-11-12',
          branchId: 'br_1',
          timeIn: '11:00',
          timeOut: '17:00',
          hours: 9,
          _baseRawHours: 6,
          permissionAdjusted: true,
          permissionId: 'perm_dur_1'
        }
      ],
      lateIncidents: []
    };

    const preview = computePermissionDurationEditPreview({
      perm,
      employee: state.employees[0],
      targetHours: 1.5,
      syncTimeRange: true,
      state
    });
    assert.equal(preview.prevHours, 3);
    assert.equal(preview.nextHours, 1.5);
    assert.equal(preview.syncedRange.startTime, '08:00');
    assert.equal(preview.syncedRange.endTime, '09:30');
    assert.ok(preview.reductionWarning.includes('11:00'));

    const nextState = changePermissionDurationAndRecalculate({
      perm,
      state,
      newHours: 1.5,
      syncTimeRange: true,
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    const updatedPerm = nextState.requests.find((r) => r.id === 'perm_dur_1');
    assert.equal(updatedPerm.originalHours, 3);
    assert.equal(updatedPerm.hours, 1.5);
    assert.equal(updatedPerm.durationMinutes, 90);
    assert.equal(updatedPerm.durationText, formatPermissionDurationArabic(1.5));
    assert.equal(updatedPerm.startTime, '08:00');
    assert.equal(updatedPerm.endTime, '09:30');
    assert.equal(updatedPerm.modifiedByAdmin, true);
    assert.equal(updatedPerm.approvedAt, '2026-11-12T08:15:00.000Z');
    assert.equal(nextState.shifts[0]._baseRawHours, 6);
    assert.equal(nextState.shifts[0].hours, 7.5); // 6h raw + 1.5h paid permission
    assert.ok(updatedPerm.actionHistory.some((h) => h.action === 'duration_changed' && h.fromHours === 3 && h.toHours === 1.5));

    // Pending permission also supported without error
    const pendingPerm = { ...perm, id: 'perm_dur_pending', status: 'pending', adminApproved: false };
    const pendingNext = changePermissionDurationAndRecalculate({
      perm: pendingPerm,
      state: { ...state, requests: [pendingPerm], permissionRequests: [pendingPerm] },
      newHours: 1,
      actorName: 'د/ سيف',
      actorRole: 'admin'
    });
    const updPending = pendingNext.requests.find((r) => r.id === 'perm_dur_pending');
    assert.equal(updPending.status, 'pending');
    assert.equal(updPending.hours, 1);
    assert.equal(updPending.originalHours, 3);
  });

  it('9. mutateLeaveRequestAttributes syncs newDaysCount <-> endDate, preserves originalDaysCount, and updates compOffBalance', () => {
    const leaveReq = {
      id: 'req_leave_days_1',
      type: 'comp_off',
      leaveType: 'comp_off',
      employeeId: '103',
      employeeName: 'روان',
      branchId: 'br_1',
      startDate: '2026-11-10',
      endDate: '2026-11-12',
      daysCount: 3,
      days: 3,
      dates: ['2026-11-10', '2026-11-11', '2026-11-12'],
      status: 'approved',
      adminApproved: true,
      branchApproved: true,
      createdAt: '2026-11-09T10:00:00.000Z',
      branchApprovedAt: '2026-11-09T10:30:00.000Z',
      approvedAt: '2026-11-09T11:00:00.000Z'
    };

    const state = {
      requests: [leaveReq],
      leaveRequests: [leaveReq],
      leaveHistory: [{ ...leaveReq, id: 'lh_days_1', requestId: 'req_leave_days_1' }],
      employees: [{ id: '103', name: 'روان', compOffBalance: 4, leaveHistory: [leaveReq] }],
      shifts: [{ id: 'sh_conflict', employeeId: '103', date: '2026-11-14', timeIn: '09:00', hours: 8 }]
    };

    // Reduce 3 days -> 2 days (should update endDate to 2026-11-11 & refund 1 day compOffBalance)
    const out1 = mutateLeaveRequestAttributes({
      state,
      targetLeave: leaveReq,
      newLeaveType: 'comp_off',
      newStartDate: '2026-11-10',
      newDaysCount: 2,
      actorName: 'د/ سيف',
      actorRole: 'owner'
    });
    assert.equal(out1.updatedRequest.startDate, '2026-11-10');
    assert.equal(out1.updatedRequest.endDate, addCalendarDaysIso('2026-11-10', 1));
    assert.equal(out1.updatedRequest.endDate, '2026-11-11');
    assert.equal(out1.updatedRequest.daysCount, 2);
    assert.equal(out1.updatedRequest.days, 2);
    assert.equal(out1.updatedRequest.originalDaysCount, 3);
    assert.deepEqual(out1.updatedRequest.dates, ['2026-11-10', '2026-11-11']);
    assert.equal(out1.touchedSlices.employees[0].compOffBalance, 5); // 4 + (3 - 2)
    assert.equal(out1.updatedRequest.approvedAt, '2026-11-09T11:00:00.000Z');
    assert.ok(out1.updatedRequest.actionHistory.some((h) => h.action === 'leave_duration_changed' && h.fromDays === 3 && h.toDays === 2));

    // Punch conflict radar must catch shift on 2026-11-14 when extending to 5 days
    const radar = computeLeaveEditImpactPreview({
      req: out1.updatedRequest,
      employee: state.employees[0],
      targetLeaveType: 'comp_off',
      targetStartDate: '2026-11-10',
      targetEndDate: '2026-11-14',
      state: out1.updatedState,
      allInCycle: []
    });
    assert.equal(radar.newDays, 5);
    assert.deepEqual(radar.conflictingShiftDates, ['2026-11-14']);
  });

  it('10. computeEmployeeSummaryPure isolates standaloneOtRequests per branch and never leaks other branches OT (Emp 102 Medina regression)', () => {
    const medinaId = 'branch_medina';
    const saeedId = 'branch_saeed';
    const manarId = 'branch_manar';
    const emp = {
      id: 'emp_102',
      code: '102',
      name: 'صبري إبراهيم',
      branchId: saeedId,
      salary: 875,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      branchesDetails: [
        { branchId: saeedId, salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 },
        { branchId: medinaId, salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 }
      ]
    };
    const state = {
      orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
      branches: [
        { id: saeedId, name: 'سعيد بكري' },
        { id: medinaId, name: 'المدينة الجامعية' },
        { id: manarId, name: 'منار الكومي' }
      ],
      employees: [emp],
      rosters: [
        {
          id: 'r_emp102_2026_11',
          employeeId: 'emp_102',
          branchId: saeedId,
          month: '2026-11',
          status: 'approved',
          adminApproved: true,
          schedule: {
            '2026-10-22': { start: '15:00', end: '00:00', hours: 9, isOff: false, branchId: medinaId },
            '2026-11-01': { isOff: true, type: 'off', branchId: saeedId },
            '2026-11-05': { start: '15:00', end: '00:00', hours: 9, isOff: false, branchId: medinaId },
            '2026-11-12': { start: '15:00', end: '00:00', hours: 9, isOff: false, branchId: medinaId },
            '2026-11-19': { start: '15:00', end: '00:00', hours: 9, isOff: false, branchId: medinaId }
          }
        }
      ],
      shifts: [
        { id: 'sh_m1', employeeId: 'emp_102', date: '2026-10-22', branchId: medinaId, timeIn: '16:22', timeOut: '00:00', hours: 7.63, scheduledHours: 9 },
        { id: 'sh_m2', employeeId: 'emp_102', date: '2026-11-05', branchId: medinaId, timeIn: '16:26', timeOut: '23:58', hours: 7.53, scheduledHours: 9 },
        { id: 'sh_m3', employeeId: 'emp_102', date: '2026-11-12', branchId: medinaId, timeIn: '16:09', timeOut: '00:02', hours: 7.88, scheduledHours: 9 },
        { id: 'sh_m4', employeeId: 'emp_102', date: '2026-11-19', branchId: medinaId, timeIn: '16:05', timeOut: '00:00', hours: 7.92, scheduledHours: 9 },
        { id: 'sh_s1', employeeId: 'emp_102', date: '2026-11-01', branchId: saeedId, timeIn: '18:19', timeOut: '09:21', hours: 15.03, scheduledHours: 0, overtimeStatus: 'approved', isOvertimeApproved: true }
      ],
      requests: [
        // Legacy approved OT request tied to Medina shift that actually worked 7.92h < 9h scheduled
        { id: 'req_ot_m4', employeeId: 'emp_102', date: '2026-11-19', branchId: medinaId, shiftId: 'sh_m4', type: 'overtime', status: 'approved', adminApproved: true, hours: 7.9 },
        // Approved OT requests in OTHER branches (must NEVER leak into Medina!)
        { id: 'req_ot_s1', employeeId: 'emp_102', date: '2026-11-01', branchId: saeedId, shiftId: 'sh_s1', type: 'overtime', status: 'approved', adminApproved: true, hours: 15.03 },
        { id: 'req_ot_manar', employeeId: 'emp_102', date: '2026-10-30', branchId: manarId, shiftId: 'sh_manar_1', type: 'overtime', status: 'approved', adminApproved: true, hours: 4.75 }
      ]
    };

    const filterFn = (d) => d >= '2026-10-21' && d <= '2026-11-20';
    const medinaSummary = computeEmployeeSummaryPure('emp_102', state, { filterFn, monthStr: '2026-11', targetBranchId: medinaId });
    assert.equal(medinaSummary.hours, 30.96);
    assert.equal(medinaSummary.approvedOvertimeHours, 0);
    assert.equal(medinaSummary.overtimeEarnings, 0);

    // Ensure Saeed Bakri summary does NOT absorb Manar's 4.75h either
    const saeedSummary = computeEmployeeSummaryPure('emp_102', state, { filterFn, monthStr: '2026-11', targetBranchId: saeedId });
    assert.equal(saeedSummary.approvedOvertimeHours, 15.03);

    // Ensure All Branches total does NOT double-count standalone OT requests across branches
    const allSummary = computeEmployeeSummaryPure('emp_102', state, { filterFn, monthStr: '2026-11', targetBranchId: null });
    assert.equal(allSummary.approvedOvertimeHours, 15.03);
  });
});
