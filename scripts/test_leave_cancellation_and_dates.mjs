import { calculateInclusiveLeaveDays, getEmployeeApprovedLeaves, calculateEmployeeLeaveStats } from '../src/utils/formatters.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';

console.log('======================================================');
console.log('🧪 TEST SUITE: LEAVE CANCELLATION & DATES EDIT RIGOR');
console.log('======================================================');

// 1. Test calculation of inclusive leave days
const days2 = calculateInclusiveLeaveDays('2026-11-05', '2026-11-06');
if (days2 !== 2) throw new Error(`Expected 2 days for 2026-11-05 to 2026-11-06, got ${days2}`);
console.log('  ✅ PASS: 2026-11-05 to 2026-11-06 is exactly 2 days (got 2)');

const days1 = calculateInclusiveLeaveDays('2026-10-08', '2026-10-08');
if (days1 !== 1) throw new Error(`Expected 1 day for 2026-10-08 to 2026-10-08, got ${days1}`);
console.log('  ✅ PASS: 2026-10-08 to 2026-10-08 is exactly 1 day (got 1)');

// 2. Test getEmployeeApprovedLeaves resolves daysCount accurately even if legacy record has daysCount = 1
const mockEmp = { id: 'emp_test_1', name: 'موظف تجريبي', code: '999', annualLeaveBalance: 21, compOffBalance: 5 };
const mockState = {
  requests: [
    {
      id: 'leave_req_legacy',
      employeeId: 'emp_test_1',
      type: 'leave',
      leaveType: 'annual',
      startDate: '2026-11-05',
      endDate: '2026-11-06',
      daysCount: 1, // Legacy incorrect count
      days: 1,
      status: 'approved',
      adminApproved: true
    }
  ],
  leaveRequests: [],
  leaveHistory: [],
  shifts: []
};

const resolvedLeaves = getEmployeeApprovedLeaves(mockEmp, mockState);
if (resolvedLeaves.length !== 1) throw new Error(`Expected 1 leave, got ${resolvedLeaves.length}`);
if (resolvedLeaves[0].daysCount !== 2) throw new Error(`Expected daysCount 2, got ${resolvedLeaves[0].daysCount}`);
console.log('  ✅ PASS: Legacy leave with daysCount: 1 is resolved accurately to 2 days based on dates');

// 3. Test cancellation of leave
const cancelledState = {
  ...mockState,
  requests: mockState.requests.map(r => ({
    ...r,
    status: 'cancelled',
    isCancelled: true,
    adminApproved: false
  })),
  _deletedIds: ['leave_req_legacy']
};

const leavesAfterCancel = getEmployeeApprovedLeaves(mockEmp, cancelledState);
if (leavesAfterCancel.length !== 0) throw new Error(`Expected 0 leaves after cancellation, got ${leavesAfterCancel.length}`);
console.log('  ✅ PASS: Cancelled leave is completely excluded from getEmployeeApprovedLeaves (got 0)');

const statsAfterCancel = calculateEmployeeLeaveStats(mockEmp, cancelledState);
if (statsAfterCancel.takenAnnualDays !== 0) throw new Error(`Expected 0 taken annual days, got ${statsAfterCancel.takenAnnualDays}`);
if (statsAfterCancel.remainingAnnualDays !== 21) throw new Error(`Expected 21 remaining annual days, got ${statsAfterCancel.remainingAnnualDays}`);
console.log('  ✅ PASS: Leave stats reflect 0 taken days and full 21 balance after cancellation');

// 4. Test ghost/zombie clone in emp.approvedLeaves or emp.leaveHistory is also filtered out if in cancelledIds / _deletedIds
const mockEmpWithZombie = {
  ...mockEmp,
  approvedLeaves: [
    {
      id: 'leave_req_legacy',
      employeeId: 'emp_test_1',
      startDate: '2026-11-05',
      endDate: '2026-11-06',
      status: 'approved',
      adminApproved: true
    }
  ]
};

const zombieCheck = getEmployeeApprovedLeaves(mockEmpWithZombie, cancelledState);
if (zombieCheck.length !== 0) throw new Error(`Expected zombie clone in approvedLeaves to be filtered out, got ${zombieCheck.length}`);
console.log('  ✅ PASS: Zombie clone in employee approvedLeaves is strictly filtered out via cancelledIds/signatures');

console.log('\n======================================================');
console.log('🏆 ALL LEAVE CANCELLATION & DATES TESTS PASSED 100%!');
console.log('======================================================');
