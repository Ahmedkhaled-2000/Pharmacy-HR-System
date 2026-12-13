import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFixedSalaryBranchCycle } from '../src/utils/fixedSalaryEngine.js';

function buildDateRange(startStr, endStr) {
  const dates = [];
  const cur = new Date(startStr + 'T00:00:00');
  const end = new Date(endStr + 'T00:00:00');
  while (cur <= end) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

function makeFixedEmp(overrides = {}) {
  const { fixedSalaryConfig = {}, ...rest } = overrides;
  return {
    id: 'emp_fixed_1',
    code: 'F001',
    name: 'د. سارة أحمد',
    branchId: 'b1',
    salary: '5200',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 0,
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_full',
      enableLatePenaltyPolicy: false,
      requireMinHoursThreshold: false,
      thresholdMode: 'percentage',
      thresholdValue: 75,
      graceMinutes: 15,
      ...fixedSalaryConfig
    },
    ...rest
  };
}

function makeApprovedRoster(empId, branchId, month, dates, { start = '09:00', end = '17:00', hours = 8, restDayIndices = [5] } = {}) {
  const schedule = {};
  for (const d of dates) {
    const jsDay = new Date(d + 'T00:00:00').getDay();
    if (restDayIndices.includes(jsDay)) {
      schedule[d] = { type: 'off', isOff: true, start: '', end: '', hours: 0 };
    } else {
      schedule[d] = { type: 'shift', isOff: false, start, end, hours, branchId };
    }
  }
  return {
    id: `ros_${empId}_${month}`,
    employeeId: empId,
    branchId,
    month,
    status: 'approved',
    adminApproved: true,
    schedule
  };
}

test('Logic 1 (fixed_full): full cycle pays monthlyBaseSalary, unpaid leaves deduct dailyRate, absences & OT ignored', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31'); // 27 workdays (4 Fridays)
  const emp = makeFixedEmp({
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_full',
      enableLatePenaltyPolicy: true // Must stay forced false in Logic 1
    }
  });

  const roster = makeApprovedRoster(emp.id, 'b1', '2026-12', cycleDates);
  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-31',
    // Even with only 1 shift that has overtime, Logic 1 ignores absence and sets OT = 0
    shifts: [
      {
        id: 's1',
        employeeId: emp.id,
        branchId: 'b1',
        date: '2026-12-01',
        timeIn: '09:25',
        timeOut: '19:00',
        overtimeStatus: 'approved',
        isOvertimeApproved: true
      }
    ],
    approvedLeaves: [
      {
        id: 'lv_unpaid_1',
        employeeId: emp.id,
        branchId: 'b1',
        startDate: '2026-12-08',
        endDate: '2026-12-09',
        leaveType: 'unpaid',
        status: 'approved'
      },
      {
        id: 'lv_paid_1',
        employeeId: emp.id,
        branchId: 'b1',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        leaveType: 'annual',
        status: 'approved'
      }
    ],
    state: { employees: [emp], rosters: [roster] }
  });

  assert.equal(res.wageMode, 'fixed_salary');
  assert.equal(res.logicType, 'fixed_full');
  assert.equal(res.enableLatePenaltyPolicy, false);
  assert.equal(res.completedCycle, true);
  assert.equal(res.monthlySalary, 5200);
  assert.equal(res.dailyRate, 200);
  assert.equal(res.baseEarnings, 5200);
  assert.equal(res.absenceDaysCount, 0);
  assert.equal(res.absenceDeduction, 0);
  assert.equal(res.unpaidLeaveDaysCount, 2);
  assert.equal(res.unpaidLeaveDeduction, 400);
  assert.equal(res.paidLeaveDaysCount, 1);
  assert.equal(res.approvedOtHours, 0);
  assert.equal(res.pendingOtHours, 0);
  assert.equal(res.otEarnings, 0);
  assert.equal(res.lateDeduction, 0);
});

test('Logic 1 (fixed_full): in-progress cycle with mid-cycle hireDate accrues all elapsed calendar days pro-rata', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31'); // 31 calendar days
  // Hire date 2026-12-08 through today 2026-12-15: 8 elapsed calendar days (Dec 8..15 incl. Friday Dec 11)
  const emp = makeFixedEmp({
    hireDate: '2026-12-08',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_full'
    }
  });
  const roster = makeApprovedRoster(emp.id, 'b1', '2026-12', cycleDates);

  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-15',
    state: { employees: [emp], rosters: [roster] }
  });

  assert.equal(res.completedCycle, false);
  assert.equal(res.accomplishedWorkDaysCount, 8);
  assert.equal(res.cycleTotalDaysCount, 31);
  assert.equal(res.baseEarnings, 1341.94); // round2(5200 * 8 / 31)
});

test('Completed 28-day Feb (24 workdays) & 31-day Dec (27 workdays) in Logic 2 & 3 anchor baseEarnings at monthlyBaseSalary', () => {
  const febDates = buildDateRange('2026-02-01', '2026-02-28'); // 24 workdays
  const decDates = buildDateRange('2026-12-01', '2026-12-31'); // 27 workdays

  for (const logicType of ['fixed_punch_day', 'fixed_actual_strict']) {
    const emp = makeFixedEmp({
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        logicType
      }
    });

    const febRoster = makeApprovedRoster(emp.id, 'b1', '2026-02', febDates);
    const febShifts = febDates
      .filter((d) => new Date(d + 'T00:00:00').getDay() !== 5)
      .map((d, idx) => ({
        id: `feb_${idx}`,
        employeeId: emp.id,
        branchId: 'b1',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      }));

    const febFull = computeFixedSalaryBranchCycle({
      emp,
      monthStr: '2026-02',
      cycleDates: febDates,
      todayStr: '2026-03-01',
      shifts: febShifts,
      state: { employees: [emp], rosters: [febRoster] }
    });
    assert.equal(febFull.completedCycle, true);
    assert.equal(febFull.baseEarnings, 5200);
    assert.equal(febFull.absenceDaysCount, 0);
    assert.equal(febFull.absenceDeduction, 0);
    assert.equal(febFull.fixedStrictTimeDeduction, 0);

    const febOneAbs = computeFixedSalaryBranchCycle({
      emp,
      monthStr: '2026-02',
      cycleDates: febDates,
      todayStr: '2026-03-01',
      shifts: febShifts.slice(1),
      state: { employees: [emp], rosters: [febRoster] }
    });
    assert.equal(febOneAbs.baseEarnings, 5200);
    assert.equal(febOneAbs.absenceDaysCount, 1);
    assert.equal(febOneAbs.absenceDeduction, 200);

    const decRoster = makeApprovedRoster(emp.id, 'b1', '2026-12', decDates);
    const decShifts = decDates
      .filter((d) => new Date(d + 'T00:00:00').getDay() !== 5)
      .map((d, idx) => ({
        id: `dec_${idx}`,
        employeeId: emp.id,
        branchId: 'b1',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      }));

    const decFull = computeFixedSalaryBranchCycle({
      emp,
      monthStr: '2026-12',
      cycleDates: decDates,
      todayStr: '2027-01-01',
      shifts: decShifts,
      state: { employees: [emp], rosters: [decRoster] }
    });
    assert.equal(decFull.completedCycle, true);
    assert.equal(decFull.baseEarnings, 5200);
    assert.equal(decFull.absenceDaysCount, 0);
    assert.equal(decFull.absenceDeduction, 0);

    const decOneAbs = computeFixedSalaryBranchCycle({
      emp,
      monthStr: '2026-12',
      cycleDates: decDates,
      todayStr: '2027-01-01',
      shifts: decShifts.slice(1),
      state: { employees: [emp], rosters: [decRoster] }
    });
    assert.equal(decOneAbs.baseEarnings, 5200);
    assert.equal(decOneAbs.absenceDaysCount, 1);
    assert.equal(decOneAbs.absenceDeduction, 200);
  }
});

test('Unapproved-roster fallback uses workHoursPerDay + weeklyRestDays instead of no_shift = 0', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31');
  const elapsedDates = buildDateRange('2026-12-01', '2026-12-10'); // 9 workdays + 1 Friday (Dec 4)
  const emp = makeFixedEmp({
    weeklyRestDays: ['الجمعة'],
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75
    }
  });

  // Draft/pending roster (not approved) must still trigger fallback to weeklyRestDays + workHoursPerDay
  const draftRoster = {
    id: 'ros_draft_1',
    employeeId: emp.id,
    branchId: 'b1',
    month: '2026-12',
    status: 'draft',
    schedule: { '2026-12-01': { type: 'no_shift', isNoShift: true, hours: 0 } }
  };

  // Employee worked 8 of 9 elapsed workdays (absent on 2026-12-02, Dec 11 is today and hasn't ended yet)
  const shifts = elapsedDates
    .filter((d) => d !== '2026-12-04' && d !== '2026-12-02')
    .map((d, idx) => ({
      id: `nf_${idx}`,
      employeeId: emp.id,
      branchId: 'b1',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    }));

  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-12',
    shifts,
    state: { employees: [emp], rosters: [draftRoster] }
  });

  assert.equal(res.completedCycle, false);
  assert.equal(res.accomplishedWorkDaysCount, 9);
  assert.equal(res.baseEarnings, 1800); // 9 * 200
  assert.equal(res.absenceDaysCount, 1);
  assert.equal(res.absenceDeduction, 200);
  assert.equal(res.dailyBreakdownByDate['2026-12-04'].isScheduledOff, true);
  assert.equal(res.dailyBreakdownByDate['2026-12-04'].isNoShift, false);
  assert.equal(res.dailyBreakdownByDate['2026-12-11'].status, 'rest');
  assert.equal(res.dailyBreakdownByDate['2026-12-12'].status, 'pending_today');
});

test('otherBranchActiveDates prevents false absence when no roster and employee worked at another branch', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31');
  const emp = makeFixedEmp({
    id: 'emp_mb',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day'
    }
  });
  const res = computeFixedSalaryBranchCycle({
    emp,
    branchDetail: { branchId: 'b1', wageMode: 'fixed_salary', fixedSalaryConfig: emp.fixedSalaryConfig },
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-04', // elapsed: Dec 1, 2, 3 (past), Dec 4 (Fri = rest/today)
    shifts: [
      { id: 'mb1', employeeId: 'emp_mb', branchId: 'b1', date: '2026-12-01', timeIn: '09:00', timeOut: '17:00' }
    ],
    otherBranchActiveDates: new Set(['2026-12-02']), // worked/scheduled at branch b2 on Dec 2; absent only on Dec 3
    state: { employees: [emp], rosters: [] }
  });

  assert.equal(res.dailyBreakdownByDate['2026-12-02'].isOtherBranch, true);
  assert.equal(res.dailyBreakdownByDate['2026-12-02'].absenceDeduction, 0);
  assert.equal(res.absenceDaysCount, 1); // Only Dec 3
  assert.equal(res.absenceDeduction, 200);
});

test('Logic 2 (fixed_punch_day): no threshold allows short shift; threshold checks net hours after break & split shifts', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-06'); // Dec 4 is Friday (rest) -> 5 workdays
  const roster = makeApprovedRoster('emp_l2', 'b1', '2026-12', cycleDates);

  // 1) Without threshold: 2h shift earns full day, 1 absent past day deducts dailyRate
  const empNoThresh = makeFixedEmp({
    id: 'emp_l2',
    breakHours: 0,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: false
    }
  });
  const resNoThresh = computeFixedSalaryBranchCycle({
    emp: empNoThresh,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-07',
    shifts: [
      { id: 's1', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-01', timeIn: '09:00', timeOut: '11:00' }, // 2h short shift
      { id: 's2', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-02', timeIn: '09:00', timeOut: '17:00' },
      { id: 's3', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-03', timeIn: '09:00', timeOut: '17:00' },
      { id: 's5', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-05', timeIn: '09:00', timeOut: '17:00' }
      // 2026-12-06 absent
    ],
    state: { employees: [empNoThresh], rosters: [roster] }
  });
  assert.equal(resNoThresh.hoursDeficitDaysCount, 0);
  assert.equal(resNoThresh.fixedHoursDeficitDeduction, 0);
  assert.equal(resNoThresh.absenceDaysCount, 1);
  assert.equal(resNoThresh.absenceDeduction, 200);

  // 2) With threshold 75% of 8h = 6h and breakHours = 1:
  // - Dec 1: 09:00..16:30 (7.5h gross -> 6.5h net after 1h break) => passes (>= 6h)
  // - Dec 2: 09:00..15:30 (6.5h gross -> 5.5h net after 1h break) + approved request => 0 deduction
  // - Dec 3: 09:00..15:30 (5.5h net) + rejected request => dailyRate deducted + exact message
  // - Dec 5: 09:00..15:30 (5.5h net) + pending request => held in fixedHoursDeficitDeduction + pendingHoursApprovalDaysCount
  // - Dec 6: split shifts 09:00..13:00 (4h) + 15:00..18:00 (3h) = 7h combined >= 6h => passes
  const empThresh = makeFixedEmp({
    id: 'emp_l2',
    breakHours: 1,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75
    }
  });
  const resThresh = computeFixedSalaryBranchCycle({
    emp: empThresh,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-07',
    shifts: [
      { id: 'd1', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-01', timeIn: '09:00', timeOut: '16:30' },
      { id: 'd2', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-02', timeIn: '09:00', timeOut: '15:30' },
      { id: 'd3', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-03', timeIn: '09:00', timeOut: '15:30' },
      { id: 'd5', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-05', timeIn: '09:00', timeOut: '15:30' },
      { id: 'd6a', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-06', timeIn: '09:00', timeOut: '13:00', breakHours: 0 },
      { id: 'd6b', employeeId: 'emp_l2', branchId: 'b1', date: '2026-12-06', timeIn: '15:00', timeOut: '18:00', breakHours: 0 }
    ],
    requests: [
      { id: 'req_fdh_emp_l2_2026-12-02', type: 'fixed_day_hours_approval', employeeId: 'emp_l2', date: '2026-12-02', status: 'approved', adminApproved: true },
      { id: 'req_fdh_emp_l2_2026-12-03', type: 'fixed_day_hours_approval', employeeId: 'emp_l2', date: '2026-12-03', status: 'rejected' },
      { id: 'req_fdh_emp_l2_2026-12-05', type: 'fixed_day_hours_approval', employeeId: 'emp_l2', date: '2026-12-05', status: 'pending' }
    ],
    state: { employees: [empThresh], rosters: [roster] }
  });

  assert.equal(resThresh.hoursDeficitDaysCount, 1);
  assert.equal(resThresh.pendingHoursApprovalDaysCount, 1);
  assert.equal(resThresh.fixedHoursDeficitDeduction, 400); // 200 rejected + 200 pending
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-01'].hoursDeficitStatus, 'none');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-02'].hoursDeficitStatus, 'approved');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-03'].hoursDeficitStatus, 'rejected');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-03'].hoursDeficitReason, 'لم يتم قضاء عدد الساعات المعتمدة لك');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-05'].hoursDeficitStatus, 'pending');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-06'].hoursDeficitStatus, 'none');
  assert.equal(resThresh.dailyBreakdownByDate['2026-12-06'].actualWorkedHours, 7);
});

test('Logic 2 (fixed_punch_day): overtime applies when approved and enableLatePenaltyPolicy toggles tiered fine', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-03');
  const roster = makeApprovedRoster('emp_l2_ot', 'b1', '2026-12', cycleDates);
  // Force occurrence #1 in tier_over_60 to fine 60m via custom policy, or use >60m late (default occ 1 = 60m deduction!)
  const shifts = [
    {
      id: 's1',
      employeeId: 'emp_l2_ot',
      branchId: 'b1',
      date: '2026-12-01',
      timeIn: '10:15', // 75m late -> tier_over_60 occ 1 = 60m deduction (25 EGP)
      timeOut: '18:15',
      overtimeStatus: 'approved',
      isOvertimeApproved: true
    },
    {
      id: 's2',
      employeeId: 'emp_l2_ot',
      branchId: 'b1',
      date: '2026-12-02',
      timeIn: '09:00',
      timeOut: '19:00', // +2h OT approved
      overtimeStatus: 'approved',
      isOvertimeApproved: true
    },
    {
      id: 's3',
      employeeId: 'emp_l2_ot',
      branchId: 'b1',
      date: '2026-12-03',
      timeIn: '09:00',
      timeOut: '18:00' // +1h OT pending
    }
  ];

  const empPolicyOff = makeFixedEmp({
    id: 'emp_l2_ot',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      enableLatePenaltyPolicy: false
    }
  });
  const resOff = computeFixedSalaryBranchCycle({
    emp: empPolicyOff,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts,
    state: { employees: [empPolicyOff], rosters: [roster] }
  });
  assert.equal(resOff.tieredLateDeduction, 0);
  assert.equal(resOff.lateDeduction, 0);
  assert.equal(resOff.approvedOtHours, 2);
  assert.equal(resOff.pendingOtHours, 1);
  assert.equal(resOff.otEarnings, 50); // 2 * 25

  const empPolicyOn = makeFixedEmp({
    id: 'emp_l2_ot',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      enableLatePenaltyPolicy: true
    }
  });
  const resOn = computeFixedSalaryBranchCycle({
    emp: empPolicyOn,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts,
    state: { employees: [empPolicyOn], rosters: [roster] }
  });
  assert.equal(resOn.tieredLateDeduction, 25); // 60m * (25/60)
  assert.equal(resOn.lateDeduction, 25);
});

test('Logic 3 (fixed_actual_strict): grace boundary, full-from-start deduction, early exit & overnight math', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-03');
  const roster = {
    id: 'ros_l3',
    employeeId: 'emp_l3',
    branchId: 'b1',
    month: '2026-12',
    status: 'approved',
    adminApproved: true,
    schedule: {
      '2026-12-01': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b1' },
      '2026-12-02': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b1' },
      '2026-12-03': { type: 'shift', start: '22:00', end: '06:00', hours: 8, branchId: 'b1' }
    }
  };
  const emp = makeFixedEmp({
    id: 'emp_l3',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200, // daily=200, hourly=25, minuteRate=25/60
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  });

  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts: [
      // Dec 1: arrival 09:14 (within 15m grace -> 0), exit 17:00 -> 0
      { id: 's1', employeeId: 'emp_l3', branchId: 'b1', date: '2026-12-01', timeIn: '09:14', timeOut: '17:00' },
      // Dec 2: arrival 09:20 (>15m grace -> full 20m from 09:00), early exit 16:40 (20m) => 40m * (25/60) = 16.67
      { id: 's2', employeeId: 'emp_l3', branchId: 'b1', date: '2026-12-02', timeIn: '09:20', timeOut: '16:40' },
      // Dec 3: overnight 22:00..06:00, arrival 22:25 (25m) + early exit 05:45 (15m) => 40m * (25/60) = 16.67
      { id: 's3', employeeId: 'emp_l3', branchId: 'b1', date: '2026-12-03', timeIn: '22:25', timeOut: '05:45', isOvernight: true, timeOutDate: '2026-12-04' }
    ],
    state: { employees: [emp], rosters: [roster] }
  });

  assert.equal(res.fixedStrictLateMinutes, 45); // 0 + 20 + 25
  assert.equal(res.fixedStrictEarlyMinutes, 35); // 0 + 20 + 15
  assert.equal(res.fixedStrictTimeDeduction, 33.34); // 16.67 + 16.67
  assert.equal(res.lateDeduction, 33.34);
});

test('Logic 3 (fixed_actual_strict): paid, unpaid, cancelled permissions & stacked tiered fines', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-03');
  const roster = makeApprovedRoster('emp_l3_p', 'b1', '2026-12', cycleDates);
  const emp = makeFixedEmp({
    id: 'emp_l3_p',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200, // hourly=25, minuteRate=25/60
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: true
    }
  });

  // Custom late penalty policy where occurrence 1 of 16..30m fines 30m (12.50 EGP) so single-day stacking is clear
  const customLatePolicy = {
    enabled: true,
    tiers: [
      {
        id: 'tier_16_30',
        name: 'فئة 16 إلى 30',
        minMinutes: 16,
        maxMinutes: 30,
        penalties: [
          { occurrence: 1, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30 },
          { occurrence: 2, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30, isDefaultBeyond: true }
        ]
      }
    ]
  };

  // Day 1: 20m late + PAID late_permission -> 0 strict arrival deduction & 0 tiered fine (early exit 16:50 STILL deducted = 10m)
  // Day 2: 20m late + UNPAID late_permission -> 20m strict deduction (8.33) & 0 tiered fine
  // Day 3: 20m late + CANCELLED late_permission -> 20m strict deduction (8.33) AND 30m tiered fine (12.50) stacked!
  const shifts = [
    { id: 'p1', employeeId: 'emp_l3_p', branchId: 'b1', date: '2026-12-01', timeIn: '09:20', timeOut: '16:50' },
    { id: 'p2', employeeId: 'emp_l3_p', branchId: 'b1', date: '2026-12-02', timeIn: '09:20', timeOut: '17:00' },
    { id: 'p3', employeeId: 'emp_l3_p', branchId: 'b1', date: '2026-12-03', timeIn: '09:20', timeOut: '17:00' }
  ];

  const permissionsByDate = new Map([
    ['2026-12-01', { id: 'perm_1', employeeId: 'emp_l3_p', date: '2026-12-01', type: 'late_permission', compensationType: 'paid', status: 'approved', adminApproved: true }],
    ['2026-12-02', { id: 'perm_2', employeeId: 'emp_l3_p', date: '2026-12-02', type: 'late_permission', compensationType: 'unpaid', status: 'approved', adminApproved: true }],
    ['2026-12-03', { id: 'perm_3', employeeId: 'emp_l3_p', date: '2026-12-03', type: 'late_permission', compensationType: 'paid', status: 'cancelled', isCancelled: true }]
  ]);

  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts,
    permissionsByDate,
    state: {
      employees: [emp],
      rosters: [roster],
      latePenaltyPolicy: customLatePolicy
    }
  });

  // Strict minutes:
  // Dec 1: arrival waived (0), early exit 10m -> round2(10 * 25/60) = 4.17
  // Dec 2: unpaid perm -> 20m -> round2(20 * 25/60) = 8.33
  // Dec 3: cancelled perm -> 20m -> round2(20 * 25/60) = 8.33
  assert.equal(res.fixedStrictLateMinutes, 40);
  assert.equal(res.fixedStrictEarlyMinutes, 10);
  assert.equal(res.fixedStrictTimeDeduction, 20.83); // 4.17 + 8.33 + 8.33

  // Tiered fine: Dec 1 & Dec 2 waived by active permissions; Dec 3 restored (30m * 25/60 = 12.50)
  assert.equal(res.tieredLateDeduction, 12.5);
  assert.equal(res.lateDeduction, 33.33); // 20.83 + 12.50 stacked
});

test('Logic 3 daily strict deduction cap <= dailyRate & rest-day work feeds overtime without inflating baseEarnings', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31'); // Dec 4 is Friday (rest)
  const roster = makeApprovedRoster('emp_cap', 'b1', '2026-12', cycleDates);
  const emp = makeFixedEmp({
    id: 'emp_cap',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200, // dailyRate = 200, hourly = 25
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  });

  const shifts = cycleDates.map((d, idx) => {
    if (d === '2026-12-04') {
      // Worked 4 hours on scheduled Friday rest day with approved overtime
      return {
        id: 'rest_ot',
        employeeId: 'emp_cap',
        branchId: 'b1',
        date: d,
        timeIn: '10:00',
        timeOut: '14:00',
        overtimeStatus: 'approved',
        isOvertimeApproved: true
      };
    }
    if (d === '2026-12-01') {
      // Split shifts with huge late + early minutes: 5h late + 5h early = 10h > 8h (dailyRate = 200) -> capped at 200!
      return {
        id: 'huge_1',
        employeeId: 'emp_cap',
        branchId: 'b1',
        date: d,
        timeIn: '14:00', // 300m late
        timeOut: '15:00' // 120m early => 420m * (25/60) = 175
      };
    }
    return {
      id: `ok_${idx}`,
      employeeId: 'emp_cap',
      branchId: 'b1',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    };
  });
  // Add a second shift on 2026-12-01 to exceed dailyRate (175 + 100 > 200)
  shifts.push({
    id: 'huge_2',
    employeeId: 'emp_cap',
    branchId: 'b1',
    date: '2026-12-01',
    timeIn: '15:30',
    timeOut: '16:00' // vs 09:00..17:00 adds more strict minutes, pushing total over 200
  });

  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2027-01-01',
    shifts,
    state: { employees: [emp], rosters: [roster] }
  });

  assert.equal(res.completedCycle, true);
  assert.equal(res.baseEarnings, 5200); // Not inflated by rest day work
  assert.equal(res.dailyBreakdownByDate['2026-12-01'].strictTimeDeduction, 200); // Capped at dailyRate
  assert.equal(res.fixedStrictTimeDeduction, 200);
  assert.equal(res.approvedOtHours, 4);
  assert.equal(res.otEarnings, 100); // 4 * 25
});

test('Logic 3 (fixed_actual_strict): early_leave and legacy untyped permission side matching', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-03');
  const roster = makeApprovedRoster('emp_l3_side', 'b1', '2026-12', cycleDates);
  const emp = makeFixedEmp({
    id: 'emp_l3_side',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  });

  // Dec 1: paid early_leave waives 30m early exit, but 20m late arrival STILL deducts
  // Dec 2: legacy untyped 'permission' with startTime 16:30..17:00 waives ONLY exit side (20m late arrival still deducts)
  // Dec 3: legacy untyped 'permission' with NO startTime/endTime covers BOTH sides
  const res = computeFixedSalaryBranchCycle({
    emp,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts: [
      { id: 's1', employeeId: 'emp_l3_side', branchId: 'b1', date: '2026-12-01', timeIn: '09:20', timeOut: '16:30' },
      { id: 's2', employeeId: 'emp_l3_side', branchId: 'b1', date: '2026-12-02', timeIn: '09:20', timeOut: '16:30' },
      { id: 's3', employeeId: 'emp_l3_side', branchId: 'b1', date: '2026-12-03', timeIn: '09:20', timeOut: '16:30' }
    ],
    permissionsByDate: new Map([
      ['2026-12-01', { id: 'el1', employeeId: 'emp_l3_side', date: '2026-12-01', type: 'early_leave', compensationType: 'paid', status: 'approved', adminApproved: true }],
      ['2026-12-02', { id: 'leg1', employeeId: 'emp_l3_side', date: '2026-12-02', type: 'permission', startTime: '16:30', endTime: '17:00', compensationType: 'paid', status: 'approved', adminApproved: true }],
      ['2026-12-03', { id: 'leg2', employeeId: 'emp_l3_side', date: '2026-12-03', type: 'permission', compensationType: 'paid', status: 'approved', adminApproved: true }]
    ]),
    state: { employees: [emp], rosters: [roster] }
  });

  assert.equal(res.dailyBreakdownByDate['2026-12-01'].strictLateMinutes, 20);
  assert.equal(res.dailyBreakdownByDate['2026-12-01'].strictEarlyMinutes, 0);
  assert.equal(res.dailyBreakdownByDate['2026-12-02'].strictLateMinutes, 20);
  assert.equal(res.dailyBreakdownByDate['2026-12-02'].strictEarlyMinutes, 0);
  assert.equal(res.dailyBreakdownByDate['2026-12-03'].strictLateMinutes, 0);
  assert.equal(res.dailyBreakdownByDate['2026-12-03'].strictEarlyMinutes, 0);
  assert.equal(res.fixedStrictLateMinutes, 40);
  assert.equal(res.fixedStrictEarlyMinutes, 0);
  assert.equal(res.fixedStrictTimeDeduction, 16.66); // 8.33 + 8.33
});

test('Finding 1: unapproved-roster fallback rest-day work with approved overtime yields approvedOtHours & otEarnings without inflating baseEarnings', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-31'); // Dec 4 is Friday (rest)
  for (const logicType of ['fixed_punch_day', 'fixed_actual_strict']) {
    const emp = makeFixedEmp({
      id: `emp_rest_fb_${logicType}`,
      weeklyRestDays: ['الجمعة'],
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200, // daily=200, hourly=25
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        logicType
      }
    });

    // Worked all 27 regular workdays + 4 hours on Friday 2026-12-04 with approved overtime, with NO approved roster
    const shifts = cycleDates.map((d, idx) => {
      if (d === '2026-12-04') {
        return {
          id: `rest_fb_${logicType}`,
          employeeId: emp.id,
          branchId: 'b1',
          date: d,
          timeIn: '10:00',
          timeOut: '14:00',
          overtimeStatus: 'approved',
          isOvertimeApproved: true
        };
      }
      return {
        id: `wd_fb_${logicType}_${idx}`,
        employeeId: emp.id,
        branchId: 'b1',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      };
    });

    const res = computeFixedSalaryBranchCycle({
      emp,
      monthStr: '2026-12',
      cycleDates,
      todayStr: '2027-01-01',
      shifts,
      state: { employees: [emp], rosters: [] }
    });

    assert.equal(res.completedCycle, true);
    assert.equal(res.baseEarnings, 5200);
    assert.equal(res.dailyBreakdownByDate['2026-12-04'].isScheduledOff, true);
    assert.equal(res.dailyBreakdownByDate['2026-12-04'].isFallbackSchedule, true);
    assert.equal(res.approvedOtHours, 4);
    assert.equal(res.otEarnings, 100); // 4 * 25
  }
});

test('Finding 2: Logic 2 honors fixedSalaryConfig.breakHoursPerDay and secondary branchDetail.breakHours even when emp.breakHours is 0', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-02');
  const rosterRoot = makeApprovedRoster('emp_brk_cfg', 'b1', '2026-12', cycleDates);
  const empCfgOnly = {
    id: 'emp_brk_cfg',
    code: 'BRK1',
    name: 'موظف بريك',
    branchId: 'b1',
    salary: '5200',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 0, // explicitly 0 at root
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1, // 1h break configured ONLY in fixedSalaryConfig
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75 // 6h required
    }
  };

  // Shift 09:00..15:30 = 6.5h gross -> MUST subtract 1h break = 5.5h net < 6h -> triggers pending deficit
  const resCfgOnly = computeFixedSalaryBranchCycle({
    emp: empCfgOnly,
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts: [
      { id: 'bcfg1', employeeId: empCfgOnly.id, branchId: 'b1', date: '2026-12-01', timeIn: '09:00', timeOut: '15:30' },
      { id: 'bcfg2', employeeId: empCfgOnly.id, branchId: 'b1', date: '2026-12-02', timeIn: '09:00', timeOut: '16:30' }
    ],
    state: { employees: [empCfgOnly], rosters: [rosterRoot] }
  });

  assert.equal(resCfgOnly.dailyBreakdownByDate['2026-12-01'].actualWorkedHours, 5.5);
  assert.equal(resCfgOnly.dailyBreakdownByDate['2026-12-01'].hoursDeficitStatus, 'pending');
  assert.equal(resCfgOnly.dailyBreakdownByDate['2026-12-02'].actualWorkedHours, 6.5);
  assert.equal(resCfgOnly.dailyBreakdownByDate['2026-12-02'].hoursDeficitStatus, 'none');

  // Secondary branchDetail.breakHours = 1 while root emp.breakHours is omitted and primary branchDetail has breakHours: 0
  const empMulti = {
    id: 'emp_brk_sec',
    code: 'BRK2',
    name: 'موظف فرع ثانوي',
    branchId: 'b1',
    salary: '5200',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      { branchId: 'b1', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26, breakHours: 0, wageMode: 'monthly_hourly' },
      {
        branchId: 'b2',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'fixed_salary',
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_punch_day',
          requireMinHoursThreshold: true,
          thresholdMode: 'percentage',
          thresholdValue: 75
        }
      }
    ]
  };
  const rosterSec = makeApprovedRoster('emp_brk_sec', 'b2', '2026-12', cycleDates);
  const resSec = computeFixedSalaryBranchCycle({
    emp: empMulti,
    branchDetail: empMulti.branchesDetails[1],
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts: [
      { id: 'bsec1', employeeId: empMulti.id, branchId: 'b2', date: '2026-12-01', timeIn: '09:00', timeOut: '15:30' },
      { id: 'bsec2', employeeId: empMulti.id, branchId: 'b2', date: '2026-12-02', timeIn: '09:00', timeOut: '16:30' }
    ],
    state: { employees: [empMulti], rosters: [rosterSec] }
  });

  assert.equal(resSec.dailyBreakdownByDate['2026-12-01'].actualWorkedHours, 5.5);
  assert.equal(resSec.dailyBreakdownByDate['2026-12-01'].hoursDeficitStatus, 'pending');
  assert.equal(resSec.dailyBreakdownByDate['2026-12-02'].actualWorkedHours, 6.5);
  assert.equal(resSec.dailyBreakdownByDate['2026-12-02'].hoursDeficitStatus, 'none');
});

test('Finding 3: secondary branchDetail.workHoursPerDay overrides root emp.workHoursPerDay for noMonthlySchedule employees', () => {
  const cycleDates = buildDateRange('2026-12-01', '2026-12-02');
  const empFlex = {
    id: 'emp_flex_sec',
    code: 'FLX1',
    name: 'موظف مرن متعدد الفروع',
    branchId: 'b1',
    salary: '5200',
    workHoursPerDay: 8, // root is 8h
    workDaysPerMonth: 26,
    noMonthlySchedule: true,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      { branchId: 'b1', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26, wageMode: 'monthly_hourly' },
      {
        branchId: 'b2',
        salary: 5200,
        workHoursPerDay: 10, // secondary branch is 10h
        workDaysPerMonth: 26,
        wageMode: 'fixed_salary',
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 10,
          logicType: 'fixed_punch_day',
          requireMinHoursThreshold: true,
          thresholdMode: 'percentage',
          thresholdValue: 80 // 80% of 10h = 8h required (NOT 80% of 8h = 6.4h)
        }
      }
    ]
  };

  const res = computeFixedSalaryBranchCycle({
    emp: empFlex,
    branchDetail: empFlex.branchesDetails[1],
    monthStr: '2026-12',
    cycleDates,
    todayStr: '2026-12-05',
    shifts: [
      // Worked 7h: >= 6.4h (if buggy root 8h used) BUT < 8h (if secondary branch 10h used)!
      { id: 'flx1', employeeId: empFlex.id, branchId: 'b2', date: '2026-12-01', timeIn: '09:00', timeOut: '16:00' },
      { id: 'flx2', employeeId: empFlex.id, branchId: 'b2', date: '2026-12-02', timeIn: '09:00', timeOut: '17:00' }
    ],
    state: { employees: [empFlex], rosters: [] }
  });

  assert.equal(res.dailyBreakdownByDate['2026-12-01'].scheduledHours, 10);
  assert.equal(res.dailyBreakdownByDate['2026-12-01'].requiredHours, 8);
  assert.equal(res.dailyBreakdownByDate['2026-12-01'].hoursDeficitStatus, 'pending');
  assert.equal(res.dailyBreakdownByDate['2026-12-02'].requiredHours, 8);
  assert.equal(res.dailyBreakdownByDate['2026-12-02'].hoursDeficitStatus, 'none');
});
