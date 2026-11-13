import assert from 'node:assert';
import {
  isDateOrPeriodCovered,
  getActiveSecondment,
  getSecondedEmployeesForBranch,
  isEmployeeInBranchWithSecondment,
  getSecondmentScheduleForDate
} from '../src/utils/secondmentEngine.js';
import { getResolvedEmployeeRoster } from '../src/utils/rosterEngine.js';

console.log('--- Testing Secondment Engine & Roster Integration ---');

// Mock data
const mockEmployees = [
  { id: 'emp_1', code: '101', name: 'أحمد علي', branchId: 'branch_1', jobTitle: 'صيدلي' },
  { id: 'emp_2', code: '102', name: 'محمود حسن', branchId: 'branch_2', jobTitle: 'مساعد صيدلي' },
];

const mockBranches = [
  { id: 'branch_1', name: 'فرع الحضرة' },
  { id: 'branch_2', name: 'فرع الكومي' },
  { id: 'branch_3', name: 'فرع المنتزه' }
];

const mockFixedSchedule = {
  'السبت': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الأحد': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الاثنين': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الثلاثاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الأربعاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الخميس': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
  'الجمعة': { type: 'off', isOff: true, start: '', end: '', hours: 0 }
};

const mockSecondments = [
  {
    id: 'sec_101',
    employeeId: 'emp_1',
    employeeCode: '101',
    homeBranchId: 'branch_1',
    homeBranchName: 'فرع الحضرة',
    targetBranchId: 'branch_3',
    targetBranchName: 'فرع المنتزه',
    startDate: '2026-11-05',
    endDate: '2026-11-12', // Notice: does NOT cover Nov 15!
    scheduleType: 'fixed',
    schedule: mockFixedSchedule,
    status: 'ACTIVE'
  },
  {
    id: 'sec_102',
    employeeId: 'emp_2',
    employeeCode: '102',
    homeBranchId: 'branch_2',
    homeBranchName: 'فرع الكومي',
    targetBranchId: 'branch_3',
    targetBranchName: 'فرع المنتزه',
    startDate: '2026-11-01',
    endDate: null, // open-ended
    scheduleType: 'variable',
    status: 'ACTIVE'
  }
];

const mockState = {
  employees: mockEmployees,
  branches: mockBranches,
  secondments: mockSecondments,
  rosters: []
};

// Test 1: Month overlap without -15 hack
assert.strictEqual(
  isDateOrPeriodCovered(mockSecondments[0], '2026-11'),
  true,
  'Secondment from Nov 5 to Nov 12 must overlap with 2026-11'
);
assert.strictEqual(
  isDateOrPeriodCovered(mockSecondments[0], '2026-12'),
  false,
  'Secondment ending Nov 12 must not overlap with 2026-12'
);
assert.strictEqual(
  isDateOrPeriodCovered(mockSecondments[0], '2026-11-08'),
  true,
  'Nov 8 must be covered'
);
assert.strictEqual(
  isDateOrPeriodCovered(mockSecondments[0], '2026-11-15'),
  false,
  'Nov 15 is after Nov 12 end date'
);

console.log('✓ Test 1 Passed: isDateOrPeriodCovered handles months and specific dates flawlessly');

// Test 2: getSecondedEmployeesForBranch for branch_3
const secondedToBranch3 = getSecondedEmployeesForBranch('branch_3', '2026-11', mockState);
assert.strictEqual(secondedToBranch3.length, 2, 'Both emp_1 and emp_2 should be seconded to branch_3 in 2026-11');
assert.strictEqual(secondedToBranch3[0].id, 'emp_1');
assert.strictEqual(secondedToBranch3[0].isSecondedToThisBranch, true);
assert.strictEqual(secondedToBranch3[0].secondmentScheduleType, 'fixed');
assert.strictEqual(secondedToBranch3[1].id, 'emp_2');
assert.strictEqual(secondedToBranch3[1].isSecondedToThisBranch, true);
assert.strictEqual(secondedToBranch3[1].secondmentScheduleType, 'variable');

console.log('✓ Test 2 Passed: getSecondedEmployeesForBranch retrieves staff with correct metadata');

// Test 3: isEmployeeInBranchWithSecondment
assert.strictEqual(
  isEmployeeInBranchWithSecondment(mockEmployees[0], 'branch_3', '2026-11', mockState),
  true,
  'emp_1 must belong to branch_3 in 2026-11'
);
assert.strictEqual(
  isEmployeeInBranchWithSecondment(mockEmployees[0], 'branch_1', '2026-11', mockState),
  true,
  'emp_1 must still belong to home branch_1'
);
assert.strictEqual(
  isEmployeeInBranchWithSecondment(mockEmployees[0], 'branch_2', '2026-11', mockState),
  false,
  'emp_1 has no connection to branch_2'
);

console.log('✓ Test 3 Passed: isEmployeeInBranchWithSecondment works correctly');

// Test 4: getResolvedEmployeeRoster for emp_1 in branch_3 for 2026-11
const resolvedRoster = getResolvedEmployeeRoster(mockEmployees[0], 'branch_3', mockState, '2026-11');
assert.ok(resolvedRoster, 'Roster must be resolved for seconded employee');
assert.strictEqual(resolvedRoster.isApproved, true);
assert.strictEqual(resolvedRoster.isSecondment, true);
assert.strictEqual(resolvedRoster.schedule['السبت'].start, '09:00');
assert.strictEqual(resolvedRoster.schedule['السبت'].end, '17:00');

console.log('✓ Test 4 Passed: getResolvedEmployeeRoster resolves secondment schedule with highest priority');

console.log('\n ALL 4 SECONDMENT ROSTER INTEGRATION TESTS PASSED 100%!');
