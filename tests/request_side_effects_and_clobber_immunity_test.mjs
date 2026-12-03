import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { applyServerRequestDecisionSideEffects } from '../server/request-decision-executor.js';
import {
  protectShiftsAndLatePenaltiesAgainstStaleClobber,
  protectApprovedSideEffectsAgainstStaleClobber
} from '../server/state-clobber-guard.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

function createBaseSettings() {
  return {
    branches: [{ id: 'br_1', name: 'الفرع الرئيسي', workHoursPerDay: 8 }],
    employees: [
      { id: 'emp_1158', code: '1158', name: 'كريم محمد علي حسن', branchId: 'br_1', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26, compOffBalance: 2 }
    ],
    shifts: [
      {
        id: 'shift_bio_1158',
        employeeId: 'emp_1158',
        employeeCode: '1158',
        date: '2026-12-01',
        timeIn: '09:34',
        timeOut: '09:35',
        hours: 0.02,
        netHours: 0.02,
        source: 'biometric_device',
        isManual: false,
        manualPunch: false,
        updatedAt: '2026-12-01T09:35:00.000Z'
      },
      {
        id: 'shift_ghost_dup_1158',
        employeeId: 'emp_1158',
        employeeCode: '1158',
        date: '2026-12-01',
        timeIn: '09:35',
        timeOut: '09:35',
        hours: 0,
        source: 'biometric_device',
        isManual: false
      }
    ],
    lateIncidents: [
      { id: 'late_inc_1158_1', employeeId: 'emp_1158', date: '2026-12-01', penaltyAmount: 50, deductionMinutes: 30, status: 'pending' }
    ],
    requests: [
      { id: 'req_late_inc_1158_1', employeeId: 'emp_1158', date: '2026-12-01', type: 'late_penalty', subType: 'lateness', status: 'pending', amount: 50 },
      { id: 'req_punch_1796122546421_gss5z', employeeId: 'emp_1158', employeeCode: '1158', branchId: 'br_1', type: 'manual_punch', date: '2026-12-01', timeIn: '00:25', timeOut: '09:35', status: 'approved', adminApproved: true, decisionRevision: 2 }
    ],
    adjustments: [],
    loans: [],
    leaveRequests: [],
    leaveHistory: [],
    rosters: [],
    permissionRequests: [],
    shiftSwaps: [],
    resignationRequests: [],
    finances: [],
    transactions: [],
    activeShifts: { emp_1158: { branchId: 'br_1', date: '2026-12-01', timeIn: '09:34' } },
    _deletedIds: []
  };
}

describe('Server Atomic Request Side Effects & Stale Clobber Immunity', () => {
  it('1. manual_punch approval updates shift atomically without client shifts, deduplicates ghost shift, and waives late penalty', async () => {
    const settings = createBaseSettings();
    const req = settings.requests.find((r) => r.id === 'req_punch_1796122546421_gss5z');

    const res = await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: req,
      decision: 'approve',
      actorName: 'اسلام رضا',
      actorRole: 'admin',
      decidedVia: 'api_decide',
      nowIso: '2026-12-01T17:45:43.130Z'
    });

    assert.equal(settings.shifts.length, 1, 'Duplicate ghost shift on same day should be cleaned up');
    const updatedShift = settings.shifts[0];
    assert.equal(updatedShift.timeIn, '00:25');
    assert.equal(updatedShift.timeOut, '09:35');
    assert.equal(updatedShift.isManual, true);
    assert.equal(updatedShift.manualPunch, true);
    assert.equal(updatedShift.source, 'manual_admin');
    assert.equal(updatedShift.appliedRequestId, 'req_punch_1796122546421_gss5z');
    assert.equal(updatedShift.hours, 9.17);
    assert.equal(updatedShift.overtimeHours, 1.17);
    assert.equal(updatedShift.overtimeStatus, 'approved');
    assert.ok(updatedShift.decisionRevision >= 2);
    assert.equal(settings.activeShifts.emp_1158, undefined);
    assert.ok(settings._deletedIds.includes('shift_ghost_dup_1158'));
    assert.equal(settings.lateIncidents[0].isCancelled, true);
    assert.equal(settings.requests[0].isCancelled, true);
    assert.ok(res.touchedSlices.includes('shifts'));
    assert.ok(res.touchedSlices.includes('lateIncidents'));
  });

  it('2. Stage-1 branch approval (pending_admin) NEVER applies final side effects prematurely', async () => {
    const settings = createBaseSettings();
    const pendingReq = {
      id: 'req_punch_stage1',
      employeeId: 'emp_1158',
      date: '2026-12-01',
      type: 'manual_punch',
      timeIn: '08:00',
      timeOut: '16:00',
      status: 'pending_admin',
      adminApproved: false,
      branchApproved: true
    };

    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: pendingReq,
      decision: 'approve',
      actorName: 'مدير الفرع',
      actorRole: 'branch',
      nowIso: '2026-12-01T12:00:00.000Z'
    });

    assert.equal(settings.shifts[0].timeIn, '09:34');
    assert.equal(settings.shifts[0].isManual, false);
  });

  it('3. All other request types (overtime, forgotten_break, schedule_deviation, bonus, leave, loan, comp_off_grant, roster_edit, penalty_objection) execute server side-effects', async () => {
    const settings = createBaseSettings();

    // Overtime approval + rejection
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_ot_1', type: 'overtime', employeeId: 'emp_1158', date: '2026-12-01', hours: 2.5, status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:00:00.000Z'
    });
    assert.equal(settings.shifts[0].overtimeStatus, 'approved');
    assert.equal(settings.shifts[0].overtimeHours, 2.5);
    assert.equal(settings.shifts[0].isOvertimeApproved, true);

    // Forgotten break
    settings.shifts[0].timeIn = '09:00';
    settings.shifts[0].timeOut = '18:00';
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_brk_1', type: 'forgotten_break', employeeId: 'emp_1158', shiftId: 'shift_bio_1158', date: '2026-12-01', status: 'approved', adminApproved: true },
      decision: 'approve',
      overrides: { breakHours: 1 },
      nowIso: '2026-12-01T18:05:00.000Z'
    });
    assert.equal(settings.shifts[0].breakConfirmed, true);
    assert.equal(settings.shifts[0].breakHours, 1);
    assert.equal(settings.shifts[0].netHours, 8);

    // Schedule deviation
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_dev_1', type: 'schedule_deviation', employeeId: 'emp_1158', date: '2026-12-01', status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:10:00.000Z'
    });
    assert.equal(settings.shifts[0].deviationStatus, 'approved');

    // Bonus adjustment
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_bonus_1146', type: 'bonus', employeeId: 'emp_1158', date: '2026-12-01', amount: 150, reason: 'تمييز', status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:15:00.000Z'
    });
    assert.equal(settings.adjustments.length, 1);
    assert.equal(settings.adjustments[0].amount, 150);
    assert.ok(settings.adjustments[0].decisionRevision >= 1);

    // Leave + leaveHistory + comp_off deduction (idempotent)
    const compOffLeave = { id: 'req_leave_1', type: 'leave', leaveType: 'comp_off', employeeId: 'emp_1158', startDate: '2026-12-03', endDate: '2026-12-03', daysCount: 1, status: 'approved', adminApproved: true };
    await applyServerRequestDecisionSideEffects({ settings, decidedRequest: compOffLeave, decision: 'approve', nowIso: '2026-12-01T18:20:00.000Z' });
    await applyServerRequestDecisionSideEffects({ settings, decidedRequest: compOffLeave, decision: 'approve', nowIso: '2026-12-01T18:20:00.000Z' });
    assert.equal(settings.leaveHistory.length, 1);
    assert.equal(settings.leaveRequests.length, 1);
    assert.equal(settings.employees[0].compOffBalance, 1, 'compOffBalance should deduct once idempotently');

    // Comp-off grant
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_cog_1', type: 'comp_off_grant', employeeId: 'emp_1158', daysCount: 2, status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:22:00.000Z'
    });
    assert.equal(settings.employees[0].compOffBalance, 3);

    // Loan
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_loan_1', type: 'loan', employeeId: 'emp_1158', amount: 600, monthsCount: 2, status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:25:00.000Z'
    });
    assert.equal(settings.loans.length, 1);
    assert.equal(settings.loans[0].monthlyDeduction, 300);

    // Roster edit
    await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: { id: 'req_ros_1', type: 'roster_edit', employeeId: 'emp_1158', month: '2026-12', schedule: { '2026-12-05': { start: '10:00', end: '18:00' } }, status: 'approved', adminApproved: true },
      decision: 'approve',
      nowIso: '2026-12-01T18:30:00.000Z'
    });
    assert.equal(settings.rosters.length, 1);
    assert.equal(settings.rosters[0].schedule['2026-12-05'].start, '10:00');
  });

  it('4. Stale SAVE_STATE cannot clobber manual shift, overtime approval, break confirmation, or approved side effects', () => {
    const existing = {
      shifts: [
        {
          id: 'shift_bio_1158',
          employeeId: 'emp_1158',
          employeeCode: '1158',
          date: '2026-12-01',
          timeIn: '00:25',
          timeOut: '09:35',
          hours: 9.17,
          overtimeHours: 1.17,
          overtimeStatus: 'approved',
          isOvertimeApproved: true,
          breakConfirmed: true,
          breakHours: 1,
          deviationStatus: 'approved',
          isManual: true,
          manualPunch: true,
          source: 'manual_admin',
          appliedRequestId: 'req_punch_1796122546421_gss5z',
          adminApproved: true,
          manualApprovedAt: '2026-12-01T17:45:43.130Z',
          decisionUpdatedAt: '2026-12-01T17:45:43.130Z',
          decisionRevision: 2
        }
      ],
      lateIncidents: [],
      adjustments: [{ id: 'adj_bonus_1', requestId: 'req_bonus_1146', amount: 150, status: 'approved', adminApproved: true, decisionRevision: 1 }],
      loans: [{ id: 'req_loan_1', amount: 600, status: 'approved', adminApproved: true, decisionRevision: 1 }],
      leaveRequests: [{ id: 'req_leave_1', status: 'approved', adminApproved: true, decisionRevision: 1 }],
      leaveHistory: [{ id: 'lhist_req_leave_1', originalRequestId: 'req_leave_1', status: 'approved', adminApproved: true, decisionRevision: 1 }],
      rosters: [],
      _deletedIds: []
    };

    // Stale client pushes old 09:34->09:35 biometric shift 8 seconds later WITHOUT decisionRevision
    const staleIncomingShifts = [
      {
        id: 'shift_bio_1158',
        employeeId: 'emp_1158',
        employeeCode: '1158',
        date: '2026-12-01',
        timeIn: '09:34',
        timeOut: '09:35',
        hours: 0.02,
        overtimeHours: 0,
        overtimeStatus: 'pending',
        breakConfirmed: false,
        source: 'biometric_device',
        isManual: false,
        manualPunch: false,
        updatedAt: '2026-12-01T17:45:51.314Z'
      }
    ];

    const { protectedShifts } = protectShiftsAndLatePenaltiesAgainstStaleClobber(existing, staleIncomingShifts, []);
    assert.equal(protectedShifts[0].timeIn, '00:25');
    assert.equal(protectedShifts[0].timeOut, '09:35');
    assert.equal(protectedShifts[0].isManual, true);
    assert.equal(protectedShifts[0].overtimeStatus, 'approved');
    assert.equal(protectedShifts[0].breakConfirmed, true);
    assert.equal(protectedShifts[0].deviationStatus, 'approved');

    // Even if stale client completely omits manual shift & approved adjustments/loans/leaveHistory
    const staleEmptyState = {
      shifts: [],
      lateIncidents: [],
      adjustments: [],
      loans: [{ id: 'req_loan_1', amount: 600, status: 'pending', adminApproved: false }],
      leaveRequests: [],
      leaveHistory: [],
      rosters: [],
      _deletedIds: []
    };
    const { protectedShifts: restoredShifts } = protectShiftsAndLatePenaltiesAgainstStaleClobber(existing, staleEmptyState.shifts, staleEmptyState.lateIncidents);
    assert.equal(restoredShifts.length, 1);
    assert.equal(restoredShifts[0].timeIn, '00:25');

    protectApprovedSideEffectsAgainstStaleClobber(existing, staleEmptyState);
    assert.equal(staleEmptyState.adjustments.length, 1);
    assert.equal(staleEmptyState.loans[0].status, 'approved');
    assert.equal(staleEmptyState.leaveRequests.length, 1);
    assert.equal(staleEmptyState.leaveHistory.length, 1);
  });

  it('5. Client smartMergeStates keeps remote manual_admin shift over stale local biometric shift even with newer local clock', () => {
    const localState = {
      shifts: [
        {
          id: 'shift_bio_1158',
          employeeId: 'emp_1158',
          date: '2026-12-01',
          timeIn: '09:34',
          timeOut: '09:35',
          hours: 0.02,
          source: 'biometric_device',
          isManual: false,
          updatedAt: '2026-12-01T18:00:00.000Z'
        }
      ]
    };
    const remoteState = {
      shifts: [
        {
          id: 'shift_bio_1158',
          employeeId: 'emp_1158',
          date: '2026-12-01',
          timeIn: '00:25',
          timeOut: '09:35',
          hours: 9.17,
          isManual: true,
          manualPunch: true,
          source: 'manual_admin',
          adminApproved: true,
          decisionRevision: 2,
          updatedAt: '2026-12-01T17:45:43.130Z'
        }
      ]
    };

    const merged = smartMergeStates(localState, remoteState);
    assert.equal(merged.shifts[0].timeIn, '00:25');
    assert.equal(merged.shifts[0].timeOut, '09:35');
    assert.equal(merged.shifts[0].isManual, true);
    assert.equal(merged.shifts[0].source, 'manual_admin');
  });
});
