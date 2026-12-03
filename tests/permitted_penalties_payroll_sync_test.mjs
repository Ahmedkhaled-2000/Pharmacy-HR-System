import assert from 'assert';
import {
  recalculateEmployeeCycleLateness,
  reconcileBranchCycleLateness,
  getScheduledShiftForDate,
  calculateLatenessMinutes
} from '../src/utils/latePenaltyEngine.js';
import { createDatePredicate, getCycleDateRange } from '../src/utils/periodEngine.js';

console.log('🧪 Running Permitted Penalties & Payroll Roster Sync Test Suite...\n');

// 1. Mock Data Setup for Employee 156 (Iyad Amr) in November 2026 cycle
const mockOrgSettings = {
  payrollCycleType: 'custom',
  payrollCutoffDay: 21
};

const mockEmployee156 = {
  id: 'emp_1789251322104',
  code: '156',
  name: 'إياد عمرو محمد الصغير',
  branchId: 'branch_1789241578010',
  jobTitle: 'مساعد صيدلي',
  salary: '437.5',
  branchesDetails: [
    {
      branchId: 'branch_1789241578010',
      branchName: 'المدينة الجامعية - عزبة سعد',
      isPrimary: true,
      salary: '437.5',
      workHoursPerDay: '8',
      workDaysPerMonth: '26'
    }
  ]
};

// Saturday shift: 18:30 to 01:00
const mockSaturdaySchedule = {
  start: '18:30',
  end: '01:00',
  branchId: 'branch_1789241578010'
};

const mockRoster = {
  id: 'roster_emp_1789251322104_2026-11',
  employeeId: 'emp_1789251322104',
  month: '2026-11',
  schedule: {
    '2026-10-24': mockSaturdaySchedule,
    '2026-10-31': mockSaturdaySchedule,
    '2026-11-07': mockSaturdaySchedule,
    '2026-11-14': mockSaturdaySchedule,
    '2026-10-21': { start: '15:00', end: '00:00' },
    '2026-11-01': { start: '17:30', end: '01:00' },
    '2026-11-11': { start: '15:00', end: '00:00' },
    '2026-11-12': { start: '15:00', end: '00:00' },
    '2026-11-15': { start: '17:30', end: '01:00' },
    '2026-11-16': { start: '15:00', end: '00:00' },
    '2026-11-18': { start: '15:00', end: '00:00' }
  }
};

// Shifts: including early arrivals on Saturdays and late arrivals on other days
const mockShifts = [
  // 4 Saturdays where arrival was BEFORE 18:30 (previously mistakenly stamped with old penalty)
  {
    id: 'shift_156_2026-10-24',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-10-24',
    timeIn: '17:47',
    timeOut: '01:00',
    latenessMinutes: 167,
    penaltyAmount: 16.86
  },
  {
    id: 'shift_156_2026-10-31',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-10-31',
    timeIn: '18:13',
    timeOut: '01:00',
    latenessMinutes: 193,
    penaltyAmount: 33.72
  },
  {
    id: 'shift_156_2026-11-07',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-07',
    timeIn: '18:12',
    timeOut: '01:00',
    latenessMinutes: 192,
    penaltyAmount: 50.58
  },
  {
    id: 'shift_156_2026-11-14',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-14',
    timeIn: '18:04',
    timeOut: '01:00',
    latenessMinutes: 184,
    penaltyAmount: 67.44
  },
  // 5 Policy Grace incidents (deduction 0, penaltyAmount 0)
  {
    id: 'shift_156_2026-10-21',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-10-21',
    timeIn: '15:15', // 15 mins late (tier 11-15, occurrence 1 = grace)
    timeOut: '00:00'
  },
  {
    id: 'shift_156_2026-11-01',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-01',
    timeIn: '17:53', // 23 mins late (tier 16-30, occurrence 1 = grace)
    timeOut: '01:00'
  },
  {
    id: 'shift_156_2026-11-11',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-11',
    timeIn: '15:26', // 26 mins late (tier 16-30, occurrence 2 = grace)
    timeOut: '00:00'
  },
  {
    id: 'shift_156_2026-11-12',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-12',
    timeIn: '15:07', // 7 mins late (tier 0-10, occurrence 1 = grace)
    timeOut: '00:00'
  },
  {
    id: 'shift_156_2026-11-15',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-15',
    timeIn: '17:43', // 13 mins late (tier 11-15, occurrence 2 = grace)
    timeOut: '01:00'
  },
  // 2 Deductions:
  {
    id: 'shift_156_2026-11-16',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-16',
    timeIn: '15:16', // 16 mins late (tier 16-30, occurrence 3 = deduct 30 mins)
    timeOut: '00:00'
  },
  {
    id: 'shift_156_2026-11-18',
    employeeId: 'emp_1789251322104',
    employeeCode: '156',
    date: '2026-11-18',
    timeIn: '15:27', // 27 mins late (tier 16-30, occurrence 4 = deduct 60 mins)
    timeOut: '00:00'
  }
];

const mockState = {
  orgSettings: mockOrgSettings,
  employees: [mockEmployee156],
  branches: [{ id: 'branch_1789241578010', name: 'المدينة الجامعية - عزبة سعد' }],
  rosters: [mockRoster],
  shifts: mockShifts,
  requests: [],
  lateIncidents: []
};

const cycleFilterFn = createDatePredicate({
  filterMode: 'month',
  selectedMonth: '2026-11',
  orgSettings: mockOrgSettings
});

// Test 1: recalculateEmployeeCycleLateness accuracy
console.log('Test 1: recalculateEmployeeCycleLateness on Employee 156...');
const res = recalculateEmployeeCycleLateness({
  employeeId: mockEmployee156.id,
  cycleFilterFn,
  state: mockState,
  payrollCycleId: '2026-11'
});

assert.strictEqual(res.incidents.length, 7, 'Total incidents must be exactly 7 (5 grace + 2 deductions)');

const graceIncidents = res.incidents.filter(i => i.actionType === 'grace');
assert.strictEqual(graceIncidents.length, 5, 'Exactly 5 incidents must have actionType: grace');
graceIncidents.forEach(g => {
  assert.strictEqual(g.deductionMinutes, 0, 'Grace incident deductionMinutes must be 0');
  assert.strictEqual(g.penaltyAmount, 0, 'Grace incident penaltyAmount must be 0');
});

const deductionIncidents = res.incidents.filter(i => i.actionType !== 'grace' && i.deductionMinutes > 0);
assert.strictEqual(deductionIncidents.length, 2, 'Exactly 2 incidents must have financial deductions');

const totalDedMins = deductionIncidents.reduce((s, i) => s + i.deductionMinutes, 0);
assert.strictEqual(totalDedMins, 90, 'Total deduction minutes must be exactly 90 (30 + 60)');

const totalDedAmt = deductionIncidents.reduce((s, i) => s + i.penaltyAmount, 0);
assert.strictEqual(Math.round(totalDedAmt * 100) / 100, 25.29, 'Total deduction amount must be exactly 25.29 EGP');

console.log('  ✅ Total incidents = 7 (5 grace, 2 deductions)');
console.log(`  ✅ Total deducted minutes = ${totalDedMins} mins, Total amount = ${totalDedAmt} EGP`);

// Test 2: Shift property cleaning (Saturday shifts sanitized)
console.log('\nTest 2: Verifying updatedShifts cleans stale Saturday shift deductions...');
assert.ok(res.updatedShifts, 'updatedShifts must be returned');

const satDates = ['2026-10-24', '2026-10-31', '2026-11-07', '2026-11-14'];
satDates.forEach(date => {
  const satShift = res.updatedShifts.find(s => s.date === date);
  assert.ok(satShift, `Saturday shift for ${date} must exist in updatedShifts`);
  assert.strictEqual(satShift.lateMinutes, 0, `Saturday shift ${date} lateMinutes must be reset to 0`);
  assert.strictEqual(satShift.latenessMinutes, 0, `Saturday shift ${date} latenessMinutes must be reset to 0`);
  assert.strictEqual(satShift.penaltyAmount, 0, `Saturday shift ${date} penaltyAmount must be reset to 0`);
  assert.strictEqual(satShift.latePenaltyExempt, true, `Saturday shift ${date} latePenaltyExempt must be true`);
});
console.log('  ✅ All 4 Saturday shifts successfully sanitized to 0 late mins and 0 penalty!');

// Test 3: Reconcile Branch Cycle Lateness
console.log('\nTest 3: Testing reconcileBranchCycleLateness helper...');
const branchRecon = reconcileBranchCycleLateness({
  branchId: 'branch_1789241578010',
  cycleMonth: '2026-11',
  state: mockState
});

assert.strictEqual(branchRecon.count, 1, 'Target employees count must be 1');
assert.strictEqual(branchRecon.incidentsCount, 7, 'Target incidents count must be 7');
assert.strictEqual(branchRecon.updatedState.lateIncidents.length, 7, 'Stored lateIncidents must have exactly 7 incidents');
console.log('  ✅ Branch cycle reconciliation succeeded with 7 sanitized incidents!');

// Test 4: Stale Request Resilience in Payroll
console.log('\nTest 4: Simulating stale request exclusion when punch arrived early...');
// Suppose an old stale request on 2026-10-31 exists in state.requests:
const staleReq = {
  id: 'req_stale_156_2026-10-31',
  employeeId: mockEmployee156.id,
  employeeCode: '156',
  date: '2026-10-31',
  type: 'penalty',
  status: 'approved',
  adminApproved: true,
  amount: 33.72,
  deductionMinutes: 120
};

// Check getScheduledShiftForDate & calculateLatenessMinutes directly:
const sched = getScheduledShiftForDate(mockEmployee156.id, staleReq.date, mockState, mockEmployee156.branchId);
const diff = calculateLatenessMinutes(sched.start, '18:13');
assert.strictEqual(diff <= 0, true, 'Diff must be <= 0 because 18:13 is before 18:30 scheduled start');
console.log('  ✅ Stale request date correctly verified as on-time/early (diff <= 0)');

console.log('\n🎉 ALL TESTS PASSED SUCCESSFULLY (100%)!');
