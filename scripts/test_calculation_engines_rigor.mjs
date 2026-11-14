/**
 * scripts/test_calculation_engines_rigor.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * 🧪 Mathematical Rigor & Precision Test Suite for PharmaSystem HR Calculations
 * ══════════════════════════════════════════════════════════════════════════════
 * Verifies:
 * 1. Zero-Duration bounce guard & cross-midnight duration precision.
 * 2. Three-tier salary mode calculations & daily rate protections.
 * 3. Multi-day spanning leave boundary calculations.
 * 4. Dual-order argument polymorphism in loan deductions.
 * 5. Lateness tiers and cycle reset precision.
 * 6. Flexible vs Fixed schedule absence and late immunity.
 */

import { calcRawDurationMinutes, calculateShiftMetrics, resolveEffectiveBreakHours } from '../src/utils/workHoursEngine.js';
import { calculateRatesAndSalaries } from '../src/utils/branchMatcher.js';
import { getEmployeeDailyRate } from '../src/utils/disciplinaryPenaltyEngine.js';
import { getEmployeeApprovedLeaves } from '../src/utils/formatters.js';
import { computeEmployeeLoanDeductionsForPeriod } from '../src/utils/loansEngine.js';
import { calculateLatenessMinutes, isVariableScheduleEmployee } from '../src/utils/latePenaltyEngine.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

console.log('\n======================================================');
console.log('🧪 TEST SUITE: WORK HOURS & TIME DURATION RIGOR');
console.log('======================================================');

// 1. Zero-Duration Anti-Bounce Guard
const zeroDuration = calcRawDurationMinutes('19:30', '19:30');
assert(zeroDuration === 0, 'Matching start and end time (19:30 -> 19:30) returns 0 minutes (not 1440 mins)');

// 2. Cross-Midnight Overnight Shift
const crossMidnight = calcRawDurationMinutes('22:00', '06:00');
assert(crossMidnight === 480, 'Cross-midnight shift (22:00 -> 06:00) yields exactly 480 minutes (8 hours)');

// 3. Normal Day Shift
const normalShift = calcRawDurationMinutes('08:00', '16:30');
assert(normalShift === 510, 'Normal daytime shift (08:00 -> 16:30) yields exactly 510 minutes (8.5 hours)');

// 4. Break Deduction Logic
const breakContractual = resolveEffectiveBreakHours(
  { breakHours: undefined },
  { breakHours: 1, noMonthlySchedule: false },
  8.0
);
assert(breakContractual === 1, 'Contractual 1h break correctly applied for 8h shift');

const breakFlexImmunity = resolveEffectiveBreakHours(
  { breakHours: undefined },
  { breakHours: 1, noMonthlySchedule: true },
  8.0
);
assert(breakFlexImmunity === 0, 'Flexible schedule employee does not get arbitrary contractual break deducted');


console.log('\n======================================================');
console.log('🧪 TEST SUITE: THREE-TIER SALARY & DISCIPLINARY RATE RIGOR');
console.log('======================================================');

// 1. Pharmacy Hourly Input (e.g. 650 EGP standard hourly rate)
const hourlyEmp = {
  id: 'emp_hourly',
  salary: 650,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  breakHours: 0
};
const calcHourly = calculateRatesAndSalaries({
  salaryInput: hourlyEmp.salary,
  workHoursPerDay: hourlyEmp.workHoursPerDay,
  workDaysPerMonth: hourlyEmp.workDaysPerMonth
});
assert(calcHourly.hourlyRate === 25, 'Pharmacy hourly wage 650 / 26 gives exact 25 EGP/hr');
assert(calcHourly.dailyRate === 200, 'Pharmacy hourly wage 650 gives exact 200 EGP/day (25 * 8)');
assert(calcHourly.monthlySalary === 5200, 'Pharmacy monthly salary base is 5200 EGP (650 * 8)');

// 2. Fixed Monthly Salary Input (e.g. 6000 EGP)
const monthlyEmp = {
  id: 'emp_monthly',
  salary: 6000,
  workHoursPerDay: 8,
  workDaysPerMonth: 26
};
const calcMonthly = calculateRatesAndSalaries({
  salaryInput: monthlyEmp.salary,
  workHoursPerDay: monthlyEmp.workHoursPerDay,
  workDaysPerMonth: monthlyEmp.workDaysPerMonth
});
assert(calcMonthly.dailyRate === 230.77, 'Monthly salary 6000 EGP gives exact daily rate of 230.77 EGP (6000 / 26)');

// 3. Disciplinary Engine Daily Rate Protection against 8x multiplication bug
const discDailyHourly = getEmployeeDailyRate(hourlyEmp);
assert(discDailyHourly === 200, `Disciplinary daily rate for hourly employee is 200 EGP (got ${discDailyHourly})`);

const discDailyMonthly = getEmployeeDailyRate(monthlyEmp);
assert(discDailyMonthly === 230.77, `Disciplinary daily rate for monthly salary 6000 is 230.77 EGP, NOT 1846 EGP (got ${discDailyMonthly})`);


console.log('\n======================================================');
console.log('🧪 TEST SUITE: MULTI-DAY SPANNING LEAVE BOUNDARIES');
console.log('======================================================');

const cycleFilter = (d) => d >= '2026-10-21' && d <= '2026-11-20';

const stateWithLeaves = {
  requests: [
    // Spanning leave: Starts before cycle (Oct 15) and ends after cycle (Nov 25)
    {
      id: 'leave_spanning',
      employeeId: 'emp_test',
      type: 'leave',
      leaveType: 'annual',
      startDate: '2026-10-15',
      endDate: '2026-11-25',
      status: 'approved'
    },
    // Out of bound leave: completely before cycle
    {
      id: 'leave_past',
      employeeId: 'emp_test',
      type: 'leave',
      leaveType: 'annual',
      startDate: '2026-08-01',
      endDate: '2026-08-10',
      status: 'approved'
    },
    // Inside cycle leave
    {
      id: 'leave_inside',
      employeeId: 'emp_test',
      type: 'leave',
      leaveType: 'sick',
      startDate: '2026-10-28',
      endDate: '2026-10-30',
      status: 'approved'
    }
  ]
};

const approvedLeaves = getEmployeeApprovedLeaves({ id: 'emp_test' }, stateWithLeaves, cycleFilter);
const hasSpanning = approvedLeaves.some(l => l.id === 'leave_spanning');
const hasPast = approvedLeaves.some(l => l.id === 'leave_past');
const hasInside = approvedLeaves.some(l => l.id === 'leave_inside');

assert(hasSpanning, 'Multi-day leave spanning across cycle boundaries (2026-10-15 -> 2026-11-25) is retained');
assert(!hasPast, 'Past leave out of cycle (2026-08-01 -> 2026-08-10) is excluded');
assert(hasInside, 'Inside-cycle leave (2026-10-28 -> 2026-10-30) is retained');


console.log('\n======================================================');
console.log('🧪 TEST SUITE: LOAN ENGINE POLYMORPHISM & DEDUCTIONS');
console.log('======================================================');

const mockLoanState = {
  orgSettings: {
    payrollPayoutStartDay: 21,
    payrollPayoutEndDay: 20
  },
  employees: [{ id: 'emp_loan_1', name: 'Loan Test Emp' }],
  loans: [
    {
      id: 'loan_101',
      employeeId: 'emp_loan_1',
      type: 'loan',
      loanType: 'monthly',
      totalAmount: 1000,
      amount: 1000,
      startMonth: '2026-10',
      status: 'approved'
    }
  ]
};

// Test with standard signature: (empId, activeMonth, state)
const loanRes1 = computeEmployeeLoanDeductionsForPeriod('emp_loan_1', '2026-10', mockLoanState);
assert(loanRes1.totalDeduction === 1000, `Standard signature deduction returns 1000 EGP (got ${loanRes1.totalDeduction})`);

// Test with swapped signature: (empId, state, activeMonth)
const loanRes2 = computeEmployeeLoanDeductionsForPeriod('emp_loan_1', mockLoanState, '2026-10');
assert(loanRes2.totalDeduction === 1000, `Swapped signature deduction returns 1000 EGP identically (got ${loanRes2.totalDeduction})`);


console.log('\n======================================================');
console.log('🧪 TEST SUITE: LATENESS TIERS & FLEXIBLE SCHEDULE IMMUNITY');
console.log('======================================================');

const late0 = calculateLatenessMinutes('09:00', '09:05');
assert(late0 === 5, '09:00 -> 09:05 yields exactly 5 minutes of lateness');

const lateOvernight = calculateLatenessMinutes('00:00', '23:55');
assert(lateOvernight === 0, 'Late night clock edge (00:00 vs 23:55) correctly detected as early arrival (0 mins late)');

const flexEmp = {
  id: 'flex_1',
  scheduleType: 'flexible',
  noMonthlySchedule: true
};
const fixedEmp = {
  id: 'fixed_1',
  scheduleType: 'fixed',
  noMonthlySchedule: false
};

assert(isVariableScheduleEmployee(flexEmp) === true, 'Flexible schedule employee correctly identified as variable');
assert(isVariableScheduleEmployee(fixedEmp) === false, 'Fixed schedule employee correctly identified as fixed');


console.log('\n======================================================');
console.log('🧪 TEST SUITE: INCLUSIVE LEAVE DAYS RIGOR (DAY 5 TO 6 = 2 DAYS)');
console.log('======================================================');

const sampleLeave2Days = {
  startDate: '2026-10-05',
  endDate: '2026-10-06'
};
const leavesRes = getEmployeeApprovedLeaves(
  { id: 'emp_leave_test' },
  { requests: [{ id: 'req_5_to_6', employeeId: 'emp_leave_test', type: 'leave', startDate: '2026-10-05', endDate: '2026-10-06', status: 'approved' }] }
);
assert(leavesRes.length === 1, 'Leave request retrieved successfully');
assert(leavesRes[0].daysCount === 2, `Leave from 2026-10-05 to 2026-10-06 is exactly 2 days (got ${leavesRes[0].daysCount})`);

const sampleLeaveSingleDay = getEmployeeApprovedLeaves(
  { id: 'emp_leave_test' },
  { requests: [{ id: 'req_5_to_5', employeeId: 'emp_leave_test', type: 'leave', startDate: '2026-10-05', endDate: '2026-10-05', status: 'approved' }] }
);
assert(sampleLeaveSingleDay[0].daysCount === 1, `Leave from 2026-10-05 to 2026-10-05 is exactly 1 day (got ${sampleLeaveSingleDay[0].daysCount})`);

const sampleLeave6Days = getEmployeeApprovedLeaves(
  { id: 'emp_leave_test' },
  { requests: [{ id: 'req_5_to_10', employeeId: 'emp_leave_test', type: 'leave', startDate: '2026-10-05', endDate: '2026-10-10', status: 'approved' }] }
);
assert(sampleLeave6Days[0].daysCount === 6, `Leave from 2026-10-05 to 2026-10-10 is exactly 6 days (got ${sampleLeave6Days[0].daysCount})`);


console.log('\n======================================================');
console.log('🧪 TEST SUITE: DAILY ATTENDANCE ALLOWANCE RIGOR');
console.log('======================================================');

const dailyAllowanceEmp = {
  id: 'emp_daily_allowance',
  code: '2001',
  name: 'Daily Allowance Test Employee',
  salary: 6000,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  dailyAllowanceAmount: 50
};

const mockDailyState = {
  employees: [dailyAllowanceEmp],
  shifts: [
    { id: 's1', employeeId: 'emp_daily_allowance', date: '2026-10-01', timeIn: '08:00', timeOut: '16:00', hours: 8 },
    { id: 's2', employeeId: 'emp_daily_allowance', date: '2026-10-02', timeIn: '08:00', timeOut: '16:00', hours: 8 },
    { id: 's3', employeeId: 'emp_daily_allowance', date: '2026-10-03', timeIn: '08:00', timeOut: '16:00', hours: 8 },
    { id: 's4', employeeId: 'emp_daily_allowance', date: '2026-10-04', timeIn: '08:00', timeOut: '16:00', hours: 8 },
    // Shift on same day as s4 (2 shifts in 1 day should still count as 1 attended day)
    { id: 's5', employeeId: 'emp_daily_allowance', date: '2026-10-04', timeIn: '18:00', timeOut: '22:00', hours: 4 }
  ],
  requests: [],
  adjustments: [],
  lateIncidents: [],
  loans: []
};

const dailySummary = calculateAuthoritativeCycleSummary({
  employeeId: 'emp_daily_allowance',
  monthStr: '2026-10',
  state: mockDailyState
});

assert(dailySummary.attendedDaysCount === 4, `Attended distinct days count is 4 (got ${dailySummary.attendedDaysCount})`);
assert(dailySummary.dailyAllowanceAmount === 50, `Daily allowance amount is 50 EGP (got ${dailySummary.dailyAllowanceAmount})`);
assert(dailySummary.dailyAllowanceTotal === 200, `Daily allowance total is 4 * 50 = 200 EGP (got ${dailySummary.dailyAllowanceTotal})`);
assert(dailySummary.allowancesTotal === 200, `Total allowances includes the 200 EGP daily allowance (got ${dailySummary.allowancesTotal})`);
assert(dailySummary.netSalary === dailySummary.baseEarnings + 200, `Net salary includes the 200 EGP daily allowance correctly`);


console.log('\n======================================================');
console.log('🧪 TEST SUITE: UNIVERSAL CALCULATION KERNEL (SSOT)');
console.log('======================================================');

const { UniversalCalculationKernel } = await import('../src/utils/universalCalculationKernel.js');
assert(typeof UniversalCalculationKernel.calculateAuthoritativeCycleSummary === 'function', 'Kernel exports calculateAuthoritativeCycleSummary');
assert(typeof UniversalCalculationKernel.calculateInclusiveLeaveDays === 'function', 'Kernel exports calculateInclusiveLeaveDays');
assert(typeof UniversalCalculationKernel.calculateDailyAttendanceAllowance === 'function', 'Kernel exports calculateDailyAttendanceAllowance');

const kernelDays = UniversalCalculationKernel.calculateInclusiveLeaveDays('2026-10-05', '2026-10-06');
assert(kernelDays === 2, `Kernel calculateInclusiveLeaveDays returns 2 (got ${kernelDays})`);

const kernelAllowance = UniversalCalculationKernel.calculateDailyAttendanceAllowance(3, 40);
assert(kernelAllowance.dailyAllowanceTotal === 120, `Kernel calculateDailyAttendanceAllowance returns 120 (got ${kernelAllowance.dailyAllowanceTotal})`);

const auditCheck = UniversalCalculationKernel.auditEmployeePayrollDeterminism(dailyAllowanceEmp, mockDailyState.shifts, '2026-10', mockDailyState);
assert(auditCheck.isHealthy === true, 'Kernel auditEmployeePayrollDeterminism confirms clean numeric outputs with 0 NaN');


console.log('\n======================================================');
console.log('🧪 TEST SUITE: ENTERPRISE DATA CONTRACTS & VALIDATION');
console.log('======================================================');

const {
  validateEmployeePayload,
  validateShiftPayload,
  validateLeaveRequestPayload,
  validateLoanPayload,
  sanitizeStatePayload
} = await import('../src/utils/enterpriseDataContracts.js');

const validEmp = validateEmployeePayload({ id: 'emp_1', name: 'Test Emp', salary: '7500' });
assert(validEmp.isValid === true, 'validateEmployeePayload accepts valid employee');
assert(validEmp.sanitized.baseSalary === 7500, `validateEmployeePayload coerces numeric salary to 7500 (got ${validEmp.sanitized.baseSalary})`);

const invalidEmp = validateEmployeePayload({ name: '' });
assert(invalidEmp.isValid === false, 'validateEmployeePayload rejects employee missing ID and name');

const validShift = validateShiftPayload({ employeeId: 'emp_1', date: '2026-10-15', startTime: '09:00', endTime: '17:00' });
assert(validShift.isValid === true, 'validateShiftPayload accepts valid shift with HH:MM');

const sanitizedLeave = validateLeaveRequestPayload({ employeeId: 'emp_1', startDate: '2026-10-05', endDate: '2026-10-06' });
assert(sanitizedLeave.isValid === true && sanitizedLeave.sanitized.daysCount === 2, `validateLeaveRequestPayload calculates 2 inclusive days (got ${sanitizedLeave.sanitized.daysCount})`);

const cleanState = sanitizeStatePayload(null);
assert(Array.isArray(cleanState.employees) && Array.isArray(cleanState.shifts) && Array.isArray(cleanState.requests), 'sanitizeStatePayload initializes all array fields safely');


console.log('\n======================================================');
console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
} else {
  console.log('🏆 ALL CALCULATION ENGINE RIGOR TESTS PASSED 100%!\n');
  process.exit(0);
}
