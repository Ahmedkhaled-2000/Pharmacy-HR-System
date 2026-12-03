import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAuthoritativeCycleSummary, generateAuthoritativeAuditDossier } from '../src/utils/unifiedPayrollEngine.js';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';

test('Cancelled Late Penalty & Payroll Isolation Test Suite', async (t) => {
  const dummyEmp = {
    id: 'emp_test_101',
    code: '101',
    name: 'أحمد محمود',
    branchId: 'br_main',
    salary: 6000,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    isFlexibleSchedule: false
  };

  const dummyBranch = {
    id: 'br_main',
    name: 'فرع المنار'
  };

  const cycleFilter = (d) => d >= '2026-11-01' && d <= '2026-11-30';

  await t.test('1. Admin manual override: Cancelling/waiving a late incident zeros out deductions in payroll', () => {
    // Before cancellation: active incident with penalty
    const activeIncident = {
      id: 'late_inc_1',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-10',
      branchId: 'br_main',
      scheduledStartTime: '09:00',
      actualPunchInTime: '09:45',
      lateMinutes: 45,
      deductionMinutes: 60,
      penaltyAmount: 50,
      actionType: 'deduction',
      status: 'approved',
      waived: false,
      isCancelled: false
    };

    const stateBefore = {
      employees: [dummyEmp],
      branches: [dummyBranch],
      shifts: [{ id: 's1', employeeId: 'emp_test_101', employeeCode: '101', date: '2026-11-10', timeIn: '09:45', timeOut: '17:00' }],
      lateIncidents: [activeIncident],
      requests: [],
      adjustments: []
    };

    const recordBefore = calculateAuthoritativeCycleSummary({
      employeeId: dummyEmp.id,
      state: stateBefore,
      dateFilterFn: cycleFilter,
      monthStr: '2026-11'
    });

    assert.equal(recordBefore.latePenaltyDeduction, 50, 'Before cancellation: penalty must be 50 EGP');

    const dossierBefore = generateAuthoritativeAuditDossier(dummyEmp.id, '2026-11', stateBefore);
    assert.equal(dossierBefore.lateIncidents.length, 1, 'Before cancellation: 1 incident must be listed');

    // Admin cancels/waives the penalty
    const cancelledIncident = {
      ...activeIncident,
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      actionType: 'grace',
      actionLabel: 'إلغاء بقرار الإدارة',
      deductionMinutes: 0,
      penaltyAmount: 0,
      cancellationReason: 'استثناء يدوي بقرار الإدارة'
    };

    const stateAfter = {
      ...stateBefore,
      lateIncidents: [cancelledIncident],
      shifts: [{
        id: 's1',
        employeeId: 'emp_test_101',
        employeeCode: '101',
        date: '2026-11-10',
        timeIn: '09:45',
        timeOut: '17:00',
        latePenaltyExempt: true,
        latePenaltyWaived: true,
        penaltyAmount: 0
      }]
    };

    const recordAfter = calculateAuthoritativeCycleSummary({
      employeeId: dummyEmp.id,
      state: stateAfter,
      dateFilterFn: cycleFilter,
      monthStr: '2026-11'
    });

    assert.equal(recordAfter.latePenaltyDeduction, 0, 'After cancellation: penalty deduction must be 0 EGP');

    const dossierAfter = generateAuthoritativeAuditDossier(dummyEmp.id, '2026-11', stateAfter);
    assert.equal(dossierAfter.lateIncidents.length, 0, 'After cancellation: 0 incidents must be listed in lateIncidents');
  });

  await t.test('2. Shift Waiver Immunity: Waiving penalty on shift protects payroll even if incident was not yet cleared', () => {
    // Incident still has lingering penalty amount in database, but shift has latePenaltyWaived = true
    const lingeringIncident = {
      id: 'late_inc_2',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-12',
      branchId: 'br_main',
      deductionMinutes: 30,
      penaltyAmount: 25,
      status: 'approved',
      waived: false,
      isCancelled: false
    };

    const stateWithWaivedShift = {
      employees: [dummyEmp],
      branches: [dummyBranch],
      shifts: [{
        id: 's2',
        employeeId: 'emp_test_101',
        employeeCode: '101',
        date: '2026-11-12',
        latePenaltyWaived: true,
        latePenaltyExempt: true,
        waiveReason: 'عطل بالمواصلات بإذن الإدارة'
      }],
      lateIncidents: [lingeringIncident],
      requests: [],
      adjustments: []
    };

    const record = calculateAuthoritativeCycleSummary({
      employeeId: dummyEmp.id,
      state: stateWithWaivedShift,
      dateFilterFn: cycleFilter,
      monthStr: '2026-11'
    });

    assert.equal(record.latePenaltyDeduction, 0, 'Shift latePenaltyWaived must protect payroll from lingering incident deduction');
  });

  await t.test('3. Penalty Objection Approval: Approved objection in requests immediately zeroes deduction', () => {
    // Incident with deduction
    const incidentWithObjection = {
      id: 'late_inc_3',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-15',
      branchId: 'br_main',
      deductionMinutes: 60,
      penaltyAmount: 50,
      status: 'approved'
    };

    // Approved penalty objection request in requests
    const approvedObjectionReq = {
      id: 'obj_inc_late_inc_3',
      type: 'penalty_objection',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-15',
      penaltyId: 'late_inc_3',
      status: 'approved',
      adminApproved: true,
      reason: 'عذر مرضي طارئ مقبول'
    };

    const stateWithApprovedObjection = {
      employees: [dummyEmp],
      branches: [dummyBranch],
      shifts: [{ id: 's3', employeeId: 'emp_test_101', employeeCode: '101', date: '2026-11-15' }],
      lateIncidents: [incidentWithObjection],
      requests: [approvedObjectionReq],
      adjustments: []
    };

    const record = calculateAuthoritativeCycleSummary({
      employeeId: dummyEmp.id,
      state: stateWithApprovedObjection,
      dateFilterFn: cycleFilter,
      monthStr: '2026-11'
    });

    assert.equal(record.latePenaltyDeduction, 0, 'Approved objection request must immediately zero out payroll deduction');
  });

  await t.test('4. Permission Exemption: approved_permission_exempt is excluded from payroll', () => {
    const exemptIncident = {
      id: 'late_inc_4',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-18',
      branchId: 'br_main',
      deductionMinutes: 45,
      penaltyAmount: 37.5,
      status: 'approved_permission_exempt',
      actionType: 'grace'
    };

    const state = {
      employees: [dummyEmp],
      branches: [dummyBranch],
      shifts: [{ id: 's4', employeeId: 'emp_test_101', employeeCode: '101', date: '2026-11-18' }],
      lateIncidents: [exemptIncident],
      requests: [],
      adjustments: []
    };

    const record = calculateAuthoritativeCycleSummary({
      employeeId: dummyEmp.id,
      state: state,
      dateFilterFn: cycleFilter,
      monthStr: '2026-11'
    });

    assert.equal(record.latePenaltyDeduction, 0, 'approved_permission_exempt must result in 0 late deduction in payroll');
  });

  await t.test('5. Recalculation Idempotency: recalculateEmployeeCycleLateness retains cancelled status without rebound', () => {
    const cancelledIncident = {
      id: 'late_inc_5',
      employeeId: 'emp_test_101',
      employeeCode: '101',
      date: '2026-11-20',
      branchId: 'br_main',
      scheduledStartTime: '09:00',
      actualPunchInTime: '09:50',
      lateMinutes: 50,
      deductionMinutes: 0,
      penaltyAmount: 0,
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      actionType: 'grace',
      actionLabel: 'إلغاء بقرار الإدارة',
      cancellationReason: 'استثناء يدوي بقرار الإدارة',
      isManualOverride: true,
      isConfirmedByAdmin: true
    };

    const state = {
      employees: [dummyEmp],
      branches: [dummyBranch],
      shifts: [{
        id: 's5',
        employeeId: 'emp_test_101',
        employeeCode: '101',
        date: '2026-11-20',
        timeIn: '09:50',
        timeOut: '17:00',
        latePenaltyExempt: true,
        latePenaltyWaived: true,
        waiveReason: 'استثناء يدوي بقرار الإدارة',
        penaltyAmount: 0
      }],
      lateIncidents: [cancelledIncident],
      requests: [{
        id: 'req_late_inc_5',
        type: 'late_penalty',
        employeeId: 'emp_test_101',
        employeeCode: '101',
        date: '2026-11-20',
        status: 'cancelled',
        isCancelled: true,
        waived: true,
        amount: 0,
        deductionMinutes: 0,
        cancellationReason: 'استثناء يدوي بقرار الإدارة'
      }],
      adjustments: [],
      rosters: [{
        employeeId: dummyEmp.id,
        employeeCode: dummyEmp.code,
        month: '2026-11',
        shifts: {
          '2026-11-20': { start: '09:00', end: '17:00' }
        }
      }]
    };

    const recalcRes = recalculateEmployeeCycleLateness({
      employeeId: dummyEmp.id,
      cycleFilterFn: cycleFilter,
      state,
      payrollCycleId: '2026-11'
    });

    const targetInc = recalcRes.incidents.find(i => i.date === '2026-11-20');
    assert.ok(targetInc, 'Target incident must exist in recalc result');
    assert.equal(targetInc.status, 'cancelled', 'Recalculation must keep status cancelled');
    assert.equal(targetInc.isCancelled, true, 'Recalculation must keep isCancelled true');
    assert.equal(targetInc.deductionMinutes, 0, 'Recalculation must keep deductionMinutes 0');
    assert.equal(targetInc.penaltyAmount, 0, 'Recalculation must keep penaltyAmount 0');
    assert.equal(targetInc.actionType, 'grace', 'Recalculation must keep actionType grace');
  });
});
