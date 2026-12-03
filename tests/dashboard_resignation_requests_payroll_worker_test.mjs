import assert from 'node:assert/strict';
import { normalizeState, reconcileEarlyOvernightShiftDate, isEmployeeActive, isEmployeeInPayrollCycle } from '../src/utils/formatters.js';
import { getCycleDateRange, getPayrollMonthForDate } from '../src/utils/periodEngine.js';
import { collectUnifiedRequests, isPendingRequestUnified, getUnifiedRequestDate } from '../src/utils/requestsSelector.js';
import { buildPayrollIndexes, computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';

const orgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

console.log('🧪 Running Comprehensive Suite: Resignation Cycle Isolation, Requests Unified Counter, Cycle Filter, and Pure Payroll Engine...');

// 1. Test Resignation Cycle Isolation (Youssef El-Sen code 1003 terminated 2026-11-01)
{
  const youssef = {
    id: 'emp_1003',
    code: '1003',
    name: 'يوسف السن',
    branchId: 'b_suez',
    salary: 6000,
    is_active: false,
    isTerminated: true,
    isResigned: true,
    status: 'تم الاستقالة',
    terminationDate: '2026-11-01',
    resignationDate: '2026-11-01'
  };

  assert.equal(isEmployeeActive(youssef), false, 'Youssef should be marked inactive');
  assert.equal(isEmployeeInPayrollCycle(youssef, '2026-11', null, orgSettings), true, 'Youssef terminated 2026-11-01 MUST appear in 2026-11 cycle');
  assert.equal(isEmployeeInPayrollCycle(youssef, '2026-12', null, orgSettings), false, 'Youssef terminated 2026-11-01 MUST NOT appear in 2026-12 cycle');
  assert.equal(isEmployeeInPayrollCycle(youssef, '2027-01', null, orgSettings), false, 'Youssef MUST NOT appear in 2027-01 cycle');

  // Cross-month boundary: terminated on 2026-11-22 belongs to 2026-12 cycle (2026-11-21 -> 2026-12-20)
  const crossMonthEmp = {
    id: 'emp_1009',
    code: '1009',
    name: 'موظف عبر الشهر',
    branchId: 'b_suez',
    is_active: false,
    isTerminated: true,
    status: 'تم الاستقالة',
    terminationDate: '2026-11-22'
  };
  assert.equal(getPayrollMonthForDate('2026-11-22', orgSettings), '2026-12');
  assert.equal(isEmployeeInPayrollCycle(crossMonthEmp, '2026-11', null, orgSettings), false, 'Terminated 2026-11-22 MUST NOT appear in 2026-11 cycle');
  assert.equal(isEmployeeInPayrollCycle(crossMonthEmp, '2026-12', null, orgSettings), true, 'Terminated 2026-11-22 MUST appear in 2026-12 cycle');

  // Legacy dateless resigned employee healed via normalizeState from resignationRequests
  const healed = normalizeState({
    orgSettings,
    branches: [{ id: 'b_suez', name: 'قناة السويس' }],
    employees: [
      {
        id: 'emp_legacy_1003',
        code: '1003',
        name: 'يوسف السن قديم',
        branchId: 'b_suez',
        is_active: false,
        status: 'تم الاستقالة'
      }
    ],
    resignationRequests: [
      {
        id: 'res_legacy_1',
        employeeId: 'emp_legacy_1003',
        type: 'resignation',
        status: 'approved',
        adminApproved: true,
        requestDate: '2026-11-01'
      }
    ]
  });
  const healedEmp = healed.employees[0];
  assert.equal(healedEmp.terminationDate, '2026-11-01', 'normalizeState must backfill missing terminationDate from approved resignationRequests');
  assert.equal(isEmployeeInPayrollCycle(healedEmp, '2026-12', null, orgSettings), false, 'Healed legacy resigned employee MUST NOT appear in 2026-12 cycle');
  console.log('✅ 1/4 Resignation cycle isolation & legacy backfill passed.');
}

// 2. Test Unified Requests Selector (Eliminating the "2 phantom pending requests" discrepancy)
{
  const state = {
    employees: [
      { id: 'e1', code: '101', name: 'أحمد', branchId: 'b1' }
    ],
    requests: [
      { id: 'req_leave_1', type: 'leave', employeeId: 'e1', branchId: 'b1', startDate: '2026-11-10', status: 'pending' },
      { id: 'req_dev_punch_1', type: 'device_punch_mapping', employeeId: 'e1', branchId: 'b1', date: '2026-11-12', status: 'pending' },
      { id: 'req_dev_punch_2', type: 'تعديل بصمه جهاز البصمه', employeeId: 'e1', branchId: 'b1', date: '2026-11-13', status: 'pending' },
      { id: 'req_res_99', type: 'resignation_request', employeeId: 'e1', branchId: 'b1', date: '2026-11-14', status: 'pending' },
      { id: 'req_local_1', type: 'permission', employeeId: 'e1', branchId: 'b1', date: '2026-11-22', status: 'pending_local' },
      { id: 'obj_inc_inc1', type: 'penalty_objection', penaltyId: 'inc1', employeeId: 'e1', branchId: 'b1', date: '2026-11-15', status: 'pending' }
    ],
    lateIncidents: [
      { id: 'inc1', employeeId: 'e1', branchId: 'b1', date: '2026-11-15', penaltyAmount: 50, deductionMinutes: 30, objection: { status: 'pending', reason: 'زحام' } }
    ],
    leaveRequests: [],
    shiftSwaps: [],
    loans: []
  };

  const bundle = collectUnifiedRequests(state, { authRole: 'admin' });
  const visiblePendingIds = bundle.pendingRequests.map((r) => r.id).sort();
  assert.deepEqual(
    visiblePendingIds,
    ['obj_inc_inc1', 'req_leave_1', 'req_local_1'],
    'Unified pending requests must exclude device_punch_mapping, resignation_request, and duplicate objections so counter === visible rows'
  );
  assert.equal(isPendingRequestUnified({ status: 'pending_local' }), true);
  assert.equal(isPendingRequestUnified({ status: 'rejected_photo' }), false);

  // Cycle range filtering check
  const novRange = getCycleDateRange('2026-11', orgSettings);
  const decRange = getCycleDateRange('2026-12', orgSettings);
  const inNov = bundle.pendingRequests.filter((r) => {
    const d = getUnifiedRequestDate(r);
    return d >= novRange.startDate && d <= novRange.endDate;
  });
  const inDec = bundle.pendingRequests.filter((r) => {
    const d = getUnifiedRequestDate(r);
    return d >= decRange.startDate && d <= decRange.endDate;
  });
  assert.deepEqual(inNov.map((r) => r.id).sort(), ['obj_inc_inc1', 'req_leave_1']);
  assert.deepEqual(inDec.map((r) => r.id), ['req_local_1']);
  console.log('✅ 2/4 Unified requests counter & monthly cycle filter passed.');
}

// 3. Test Pure Payroll Engine (Worker-compatible without DOM)
{
  const state = {
    orgSettings,
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    employees: [
      {
        id: 'e1',
        code: '101',
        name: 'سارة علي',
        branchId: 'b1',
        salary: 5200,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        noMonthlySchedule: true
      }
    ],
    shifts: [
      {
        id: 'sh_1',
        employeeId: 'e1',
        branchId: 'b1',
        date: '2026-11-10',
        timeIn: '09:00',
        timeOut: '17:00',
        hours: 8,
        status: 'approved',
        adminApproved: true
      }
    ],
    adjustments: [
      { id: 'adj_1', employeeId: 'e1', branchId: 'b1', date: '2026-11-10', type: 'bonus', amount: 250, reason: 'مكافأة' }
    ],
    requests: [],
    leaveRequests: [],
    lateIncidents: [],
    loans: [],
    secondments: []
  };

  const indexes = buildPayrollIndexes(state);
  const cache = new Map();
  const sum = computeEmployeeSummaryPure('e1', state, {
    monthStr: '2026-11',
    indexes,
    cacheMap: cache
  });

  // Daily rate = 5200 / 26 = 200, hourly rate = 200 / 8 = 25 -> 8h * 25 = 200 + 250 bonus = 450
  assert.equal(sum.hours, 8);
  assert.equal(sum.baseEarnings, 200);
  assert.equal(sum.totalBonus, 250);
  assert.equal(sum.netSalary, 450);

  // Cache hit test
  const sumCached = computeEmployeeSummaryPure('e1', state, {
    monthStr: '2026-11',
    indexes,
    cacheMap: cache
  });
  assert.equal(sumCached, sum, 'Second call with identical inputs must hit fast cache');
  console.log('✅ 3/4 Pure payroll engine & cache hit passed.');
}

// 4. Test Early Overnight Shift Anti-Cascade Guard & Self-Healing (Sabry 102 bug)
{
  // A) Normal initial early arrival (23:57 on Nov 18, ending 09:22 on Nov 19, alongside Nov 18 00:06 daytime shift)
  const rawCaseA = [
    { id: 'sh_day_18', employeeId: 'e102', date: '2026-11-18', timeIn: '00:06', timeOut: '09:04', timeOutDate: '2026-11-18', hours: 8.97 },
    { id: 'sh_night_19', employeeId: 'e102', date: '2026-11-18', timeIn: '23:57', timeOut: '09:22', timeOutDate: '2026-11-19', hours: 9.42 },
    { id: 'sh_cov_19', employeeId: 'e102', date: '2026-11-19', timeIn: '16:05', timeOut: '00:00', timeOutDate: '2026-11-20', hours: 7.92 },
    { id: 'sh_day_20', employeeId: 'e102', date: '2026-11-20', timeIn: '00:18', timeOut: '09:11', timeOutDate: '2026-11-20', hours: 8.88 }
  ];
  const pass1 = reconcileEarlyOvernightShiftDate(rawCaseA);
  const s1 = pass1.find(s => s.id === 'sh_night_19');
  assert.equal(s1.date, '2026-11-19', 'Initial pass should align Nov 18 23:57 shift to Nov 19');
  assert.equal(s1.actualPunchDate, '2026-11-18');
  assert.equal(s1.isEarlyOvernightIn, true);

  // Repeated runs (e.g. 5x normalizeState) MUST NOT cascade Nov 19 -> Nov 20 -> Nov 21 even with sh_cov_19 / sh_day_20
  let repeated = pass1;
  for (let i = 0; i < 5; i++) {
    repeated = reconcileEarlyOvernightShiftDate(repeated);
  }
  const sAfter = repeated.find(s => s.id === 'sh_night_19');
  assert.equal(sAfter.date, '2026-11-19', 'Repeated normalization must NEVER cascade date past Nov 19');
  assert.equal(sAfter.actualPunchDate, '2026-11-18');

  // B) Self-healing corrupted shift from Sabry 102 production state (date: 2026-11-27, timeOutDate: 2026-11-19)
  const corrupted = [
    {
      id: 'shift_emp_1789143997322_1795039055000',
      employeeId: 'e102',
      date: '2026-11-27',
      actualPunchDate: '2026-11-26',
      timeOutDate: '2026-11-19',
      timeIn: '23:57',
      timeOut: '09:22',
      isEarlyOvernightIn: true,
      isOvernight: true
    },
    { id: 'sh_fri_27', employeeId: 'e102', date: '2026-11-27', timeIn: '00:25', timeOut: '09:17', timeOutDate: '2026-11-27' }
  ];
  const healedState = normalizeState({ shifts: corrupted, requests: [], employees: [] });
  const healedShift = healedState.shifts.find(s => s.id === 'shift_emp_1789143997322_1795039055000');
  assert.equal(healedShift.date, '2026-11-19', 'Corrupted future/drifted shift must self-heal back to timeOutDate 2026-11-19');
  assert.equal(healedShift.actualPunchDate, '2026-11-18');
  console.log('✅ 4/4 Early overnight anti-cascade & self-healing guard passed.');
}

console.log('🎉 ALL 4/4 VERIFICATION SUITES PASSED SUCCESSFULLY!');

