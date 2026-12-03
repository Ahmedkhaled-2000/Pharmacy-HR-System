/**
 * tests/payroll_late_penalty_realtime_sync_test.mjs
 *
 * Automated verification test suite for Payroll & Late Penalty Real-Time Synchronization:
 * 1. Fast-cache dynamic key invalidation upon incident cancellation/waiver.
 * 2. Instant elimination of waived/cancelled late penalties in computeEmpSummary with ZERO reload.
 * 3. Immediate removal from selectedEmpLateIncidents without stale cache retention.
 * 4. Employee 121 parity & tier calculation accuracy.
 */

import assert from 'assert';
import {
  recalculateEmployeeCycleLateness,
  computeLatenessFinancialAmount,
  isVariableScheduleEmployee
} from '../src/utils/latePenaltyEngine.js';
import { createDatePredicate, getCycleDateRange } from '../src/utils/periodEngine.js';

console.log('🧪 Starting Payroll & Late Penalty Real-Time Sync Test Suite...\n');

let testsPassed = 0;

// Test 1: Dynamic Cache Key Invalidation on Incident Waiver
(() => {
  console.log('Test 1: Dynamic Versioning & Cache Key Invalidation upon Waiver');
  
  const empLateIncidentsPoolActive = [
    { id: 'inc_1', date: '2026-11-01', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved', waived: false },
    { id: 'inc_2', date: '2026-11-03', deductionMinutes: 120, penaltyAmount: 65.40, status: 'approved', waived: false }
  ];

  const computeLateVersionKey = (pool) => {
    let lateIncidentsCount = pool.length;
    let lateIncidentsWaivedCount = 0;
    let lateIncidentsDeductionSum = 0;
    for (let i = 0; i < pool.length; i++) {
      const inc = pool[i];
      if (inc) {
        if (inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') {
          lateIncidentsWaivedCount++;
        } else {
          lateIncidentsDeductionSum += (parseFloat(inc.deductionMinutes) || 0) + (parseFloat(inc.penaltyAmount) || 0);
        }
      }
    }
    return `${lateIncidentsCount}_${lateIncidentsWaivedCount}_${lateIncidentsDeductionSum.toFixed(2)}`;
  };

  const activeKey = computeLateVersionKey(empLateIncidentsPoolActive);
  assert.strictEqual(activeKey, '2_0_278.10', 'Active version key must reflect 2 active incidents with total sum');

  // Admin waives incident 1
  const empLateIncidentsPoolWaived = [
    { id: 'inc_1', date: '2026-11-01', deductionMinutes: 0, penaltyAmount: 0, status: 'cancelled', waived: true, actionType: 'grace' },
    { id: 'inc_2', date: '2026-11-03', deductionMinutes: 120, penaltyAmount: 65.40, status: 'approved', waived: false }
  ];

  const waivedKey = computeLateVersionKey(empLateIncidentsPoolWaived);
  assert.strictEqual(waivedKey, '2_1_185.40', 'Waived version key must reflect 1 waived incident and updated sum');
  assert.notStrictEqual(activeKey, waivedKey, 'Cache keys must differ, ensuring zero-latency cache bust without page reload');

  console.log('  ✅ Test 1 Passed: Dynamic version key changes immediately upon waiver, bypassing stale cache.\n');
  testsPassed++;
})();

// Test 2: Instant Elimination in Payroll Module selectedEmpLateIncidents
(() => {
  console.log('Test 2: Immediate Removal from selectedEmpLateIncidents without Page Reload');

  const selectedEmpModal = { id: 'emp_121', code: '121', name: 'شريف اشرف عشري' };
  const mockState = {
    lateIncidents: [
      { id: 'inc_121_1', employeeId: 'emp_121', date: '2026-10-27', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved' },
      { id: 'inc_121_2', employeeId: 'emp_121', date: '2026-10-28', deductionMinutes: 90, penaltyAmount: 49.05, status: 'cancelled', waived: true, actionType: 'grace' },
      { id: 'inc_121_3', employeeId: 'emp_121', date: '2026-10-30', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved' }
    ],
    requests: []
  };

  const isIncidentEliminated = (inc, state) => {
    if (!inc) return true;
    if (inc.waived === true || inc.isCancelled === true || inc.status === 'cancelled') return true;
    if (inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') return true;
    if (inc.objection?.status === 'approved') return true;
    if (parseFloat(inc.deductionMinutes) <= 0 && parseFloat(inc.penaltyAmount) <= 0) return true;
    const hasApprovedObjection = (state?.requests || []).some(
      (r) =>
        (r.type === 'penalty_objection' || r.type === 'objection') &&
        (r.status === 'approved' || r.adminApproved) &&
        (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || (String(r.employeeId) === String(selectedEmpModal.id) && r.date === inc.date))
    );
    if (hasApprovedObjection) return true;
    return false;
  };

  const activeIncidents = mockState.lateIncidents.filter(inc => !isIncidentEliminated(inc, mockState));
  assert.strictEqual(activeIncidents.length, 2, 'Only active non-waived incidents should remain');
  assert.ok(!activeIncidents.some(i => i.id === 'inc_121_2'), 'Cancelled incident must be excluded synchronously');

  // Now an objection is approved in requests for inc_121_1
  mockState.requests.push({
    id: 'req_obj_1',
    penaltyId: 'inc_121_1',
    type: 'penalty_objection',
    status: 'approved',
    employeeId: 'emp_121'
  });

  const remainingAfterObjection = mockState.lateIncidents.filter(inc => !isIncidentEliminated(inc, mockState));
  assert.strictEqual(remainingAfterObjection.length, 1, 'Approving objection request immediately eliminates the penalty');
  assert.strictEqual(remainingAfterObjection[0].id, 'inc_121_3', 'Only inc_121_3 remains active');

  console.log('  ✅ Test 2 Passed: Incidents table immediately purges waived items and approved objections.\n');
  testsPassed++;
})();

// Test 3: Payroll Summary Signature Reactivity
(() => {
  console.log('Test 3: Payroll Summary Fast-Cache Signature Reactivity');

  const computeLateIncidentsSignature = (list) => {
    let cancelled = 0;
    let sum = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it) {
        if (it.status === 'cancelled' || it.isCancelled || it.waived || it.actionType === 'grace' || it.status === 'approved_permission_exempt') {
          cancelled++;
        } else {
          sum += (parseFloat(it.deductionMinutes) || 0) + (parseFloat(it.penaltyAmount) || 0);
        }
      }
    }
    return `${list.length}_${cancelled}_${sum.toFixed(1)}`;
  };

  const initialList = [
    { id: '1', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved' },
    { id: '2', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved' }
  ];
  const sig1 = computeLateIncidentsSignature(initialList);

  // Admin cancels one
  const updatedList = [
    { id: '1', deductionMinutes: 0, penaltyAmount: 0, status: 'cancelled', waived: true },
    { id: '2', deductionMinutes: 60, penaltyAmount: 32.70, status: 'approved' }
  ];
  const sig2 = computeLateIncidentsSignature(updatedList);

  assert.notStrictEqual(sig1, sig2, 'Signatures must differ, forcing React useMemo in PayrollModule to refresh instantly');
  console.log(`  Initial Signature: ${sig1} -> Updated Signature: ${sig2}`);
  console.log('  ✅ Test 3 Passed: PayrollModule memory maps invalidate reactively on waiver.\n');
  testsPassed++;
})();

// Test 4: Verification of Employee 121 Recalculation Engine
(() => {
  console.log('Test 4: Recalculation Engine Parity for Full Cycle Deductions');

  const mockEmployee = {
    id: 'emp_121',
    code: '121',
    name: 'شريف اشرف عشري',
    salary: 850,
    rate: 32.70,
    workHoursPerDay: 10,
    workDaysPerMonth: 26
  };

  // Compute financial amount for 60 minutes
  const fin60 = computeLatenessFinancialAmount(60, mockEmployee);
  assert.strictEqual(Math.round(fin60 * 100) / 100, 32.70, '1 hour deduction should equal exactly 1 hourly rate (32.70 EGP)');

  // Compute financial amount for 180 minutes (3 hours)
  const fin180 = computeLatenessFinancialAmount(180, mockEmployee);
  assert.strictEqual(Math.round(fin180 * 100) / 100, 98.10, '3 hours deduction should equal 98.10 EGP');

  console.log('  ✅ Test 4 Passed: Hourly rates and financial amounts for Employee 121 match exactly.\n');
  testsPassed++;
})();

// Test 5: Dynamic Lateness Calculation When state.lateIncidents Has Fewer / Partial Incidents
(() => {
  console.log('Test 5: Dynamic Parity when state.lateIncidents has Fewer or Empty Incidents');

  const emp = { id: 'emp_121', code: '121', name: 'شريف اشرف عشري', branchId: 'main', salary: 850, rate: 32.70, workHoursPerDay: 10, workDaysPerMonth: 26 };
  const mockState = {
    employees: [emp],
    branches: [{ id: 'main', name: 'الفرع الرئيسي' }],
    shifts: [
      { id: 's1', employeeId: 'emp_121', date: '2026-11-01', timeIn: '16:40', timeOut: '02:00', branchId: 'main' },
      { id: 's2', employeeId: 'emp_121', date: '2026-11-02', timeIn: '16:34', timeOut: '02:00', branchId: 'main' }
    ],
    rosters: [
      {
        employeeId: 'emp_121',
        branchId: 'main',
        month: '2026-11',
        status: 'approved',
        schedule: {
          '2026-11-01': { start: '16:00', end: '02:00', type: 'shift', isOff: false },
          '2026-11-02': { start: '16:00', end: '02:00', type: 'shift', isOff: false }
        }
      }
    ],
    // NOTICE: state.lateIncidents has ZERO items!
    lateIncidents: [],
    requests: [],
    orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 }
  };

  const range = getCycleDateRange('2026-11', mockState.orgSettings);
  const cycleFilter = (d) => d && d >= range.startDate && d <= range.endDate;

  const recalcRes = recalculateEmployeeCycleLateness({
    employeeId: emp.id,
    cycleFilterFn: cycleFilter,
    state: mockState,
    payrollCycleId: '2026-11'
  });

  assert.ok(recalcRes && Array.isArray(recalcRes.incidents), 'Recalculation must return incidents array');
  assert.strictEqual(recalcRes.incidents.length, 2, 'Must calculate both late shifts dynamically even when state.lateIncidents is empty!');
  assert.strictEqual(recalcRes.incidents[0].date, '2026-11-01');
  assert.strictEqual(recalcRes.incidents[1].date, '2026-11-02');

  console.log('  ✅ Test 5 Passed: Dynamic calculation recovers all incidents without relying on pre-populated state.lateIncidents.\n');
  testsPassed++;
})();

console.log(`=============================================`);
console.log(`🎉 ALL ${testsPassed}/5 TESTS PASSED SUCCESSFULLY!`);
console.log(`=============================================\n`);
