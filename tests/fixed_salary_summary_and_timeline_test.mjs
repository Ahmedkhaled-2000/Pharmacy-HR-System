import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPayrollIndexes,
  computeEmployeeSummaryPure
} from '../src/utils/payrollSummaryEngine.js';
import { computeFixedSalaryBranchCycle, FIXED_HOURS_DEFICIT_REJECTION_REASON } from '../src/utils/fixedSalaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { buildCycleDataPartition, computeEmployeeDataHash, computePayrollStabilitySignatures } from '../src/utils/payrollPartitionEngine.js';
import {
  calculateAuthoritativeCycleSummary,
  generateAuthoritativeAuditDossier
} from '../src/utils/unifiedPayrollEngine.js';
import { auditEmployeePayrollDeterminism } from '../src/utils/universalCalculationKernel.js';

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

const CALENDAR_ORG = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 1,
  payrollPayoutEndDay: 31
};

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
    id: `ros_${empId}_${branchId}_${month}`,
    employeeId: empId,
    branchId,
    month,
    status: 'approved',
    adminApproved: true,
    schedule
  };
}

function makeFixedEmp(overrides = {}) {
  const { fixedSalaryConfig = {}, ...rest } = overrides;
  return {
    id: 'emp_f_1',
    code: 'F100',
    name: 'د. مروة حسن',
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

test('Test 1: computeEmployeeSummaryPure for fixed_salary Logic 1, 2, 3 matches computeFixedSalaryBranchCycle + bonus + allowances - loans - manual deductions', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30'); // Completed month (26 workdays, 4 Fridays)
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const branches = [{ id: 'b1', name: 'الفرع الرئيسي' }];

  // ── 1A. Logic 1 (fixed_full): OT must stay 0 even with approved OT on shift + standalone OT request ──
  const empL1 = makeFixedEmp({
    id: 'emp_l1',
    code: 'L101',
    managementAllowance: 300,
    transportAllowance: 200,
    dailyAllowanceAmount: 20,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_full',
      enableLatePenaltyPolicy: true // forced false in Logic 1
    }
  });
  const rosterL1 = makeApprovedRoster(empL1.id, 'b1', monthStr, cycleDates);
  const shiftsL1 = [
    {
      id: 'sh_l1_1',
      employeeId: empL1.id,
      branchId: 'b1',
      date: '2026-11-02',
      timeIn: '09:00',
      timeOut: '19:00',
      overtimeHours: 2,
      overtimeStatus: 'approved',
      isOvertimeApproved: true
    }
  ];
  const requestsL1 = [
    {
      id: 'req_ot_l1',
      employeeId: empL1.id,
      branchId: 'b1',
      type: 'overtime',
      date: '2026-11-03',
      hours: 3,
      status: 'approved',
      adminApproved: true
    },
    {
      id: 'req_lv_unpaid_l1',
      employeeId: empL1.id,
      branchId: 'b1',
      type: 'unpaid_leave',
      leaveType: 'unpaid',
      startDate: '2026-11-04',
      endDate: '2026-11-04',
      status: 'approved',
      adminApproved: true
    }
  ];
  const adjustmentsL1 = [
    { id: 'adj_b_1', employeeId: empL1.id, branchId: 'b1', date: '2026-11-10', type: 'bonus', amount: 400 },
    { id: 'adj_d_1', employeeId: empL1.id, branchId: 'b1', date: '2026-11-11', type: 'deduction', amount: 150 }
  ];
  const loansL1 = [
    { id: 'ln_1', employeeId: empL1.id, amount: 250, paidAmount: 0, status: 'approved', dueMonth: monthStr }
  ];

  const stateL1 = {
    employees: [empL1],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [rosterL1],
    shifts: shiftsL1,
    requests: requestsL1,
    adjustments: adjustmentsL1,
    loans: loansL1,
    lateIncidents: []
  };

  const directL1 = computeFixedSalaryBranchCycle({
    emp: empL1,
    monthStr,
    cycleDates,
    todayStr: '2026-12-04',
    state: stateL1
  });
  const sumL1 = computeEmployeeSummaryPure(empL1.id, stateL1, { monthStr });

  assert.equal(sumL1.wageMode, 'fixed_salary');
  assert.equal(sumL1.fixedLogicType, 'fixed_full');
  assert.equal(sumL1.approvedOvertimeHours, 0);
  assert.equal(sumL1.pendingOvertimeHours, 0);
  assert.equal(sumL1.overtimeEarnings, 0);
  assert.equal(sumL1.baseEarnings, directL1.baseEarnings);
  assert.equal(sumL1.unpaidLeaveDeduction, directL1.unpaidLeaveDeduction);
  assert.equal(sumL1.absenceDeduction, 0);
  assert.equal(sumL1.totalBonus, 400);
  assert.equal(sumL1.totalAllowances, 300 + 200 + 20 * 1); // 1 attended day
  assert.equal(sumL1.manualDeduction, 150);
  assert.equal(sumL1.loanDeduction, 250);
  assert.equal(
    sumL1.netSalary,
    Math.round((directL1.baseEarnings + 0 + 400 + 520 - (directL1.unpaidLeaveDeduction + 150 + 250)) * 100) / 100
  );

  // ── 1B. Logic 2 (fixed_punch_day) with threshold + rejected deficit + OT ──
  const empL2 = makeFixedEmp({
    id: 'emp_l2',
    code: 'L201',
    breakHours: 1,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75 // 6h net required
    }
  });
  const rosterL2 = makeApprovedRoster(empL2.id, 'b1', monthStr, cycleDates);
  const shiftsL2 = workDates.map((d, i) => {
    if (d === '2026-11-02') {
      // 09:00..15:30 = 6.5h gross -> 5.5h net (< 6h) -> rejected deficit
      return { id: `l2_${i}`, employeeId: empL2.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '15:30' };
    }
    if (d === '2026-11-03') {
      // 09:00..19:00 = 10h gross -> 9h net (2h approved OT)
      return {
        id: `l2_${i}`,
        employeeId: empL2.id,
        branchId: 'b1',
        date: d,
        timeIn: '09:00',
        timeOut: '19:00',
        overtimeStatus: 'approved',
        isOvertimeApproved: true
      };
    }
    return { id: `l2_${i}`, employeeId: empL2.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' };
  });
  // Drop last workday -> 1 absent day
  shiftsL2.pop();

  const requestsL2 = [
    {
      id: `req_fdh_${empL2.id}_2026-11-02`,
      type: 'fixed_day_hours_approval',
      employeeId: empL2.id,
      date: '2026-11-02',
      status: 'rejected',
      adminRejected: true
    }
  ];
  const stateL2 = {
    employees: [empL2],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [rosterL2],
    shifts: shiftsL2,
    requests: requestsL2,
    adjustments: [{ id: 'b2', employeeId: empL2.id, branchId: 'b1', date: '2026-11-05', type: 'bonus', amount: 100 }],
    loans: [],
    lateIncidents: []
  };

  const directL2 = computeFixedSalaryBranchCycle({
    emp: empL2,
    monthStr,
    cycleDates,
    todayStr: '2026-12-04',
    state: stateL2
  });
  const sumL2 = computeEmployeeSummaryPure(empL2.id, stateL2, { monthStr });

  assert.equal(sumL2.wageMode, 'fixed_salary');
  assert.equal(sumL2.fixedLogicType, 'fixed_punch_day');
  assert.equal(sumL2.baseEarnings, directL2.baseEarnings);
  assert.equal(sumL2.hoursDeficitDaysCount, 1);
  assert.equal(sumL2.fixedHoursDeficitDeduction, 200);
  assert.equal(sumL2.absenceDaysCount, 1);
  assert.equal(sumL2.absenceDeduction, 200);
  assert.equal(sumL2.approvedOvertimeHours, directL2.approvedOtHours);
  assert.equal(sumL2.overtimeEarnings, directL2.otEarnings);
  assert.equal(
    sumL2.netSalary,
    Math.round((directL2.baseEarnings + directL2.otEarnings + 100 - (directL2.absenceDeduction + directL2.fixedHoursDeficitDeduction)) * 100) / 100
  );

  // ── 1C. Logic 3 (fixed_actual_strict) with strict late + early + tiered policy ──
  const empL3 = makeFixedEmp({
    id: 'emp_l3',
    code: 'L301',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: true
    }
  });
  const rosterL3 = makeApprovedRoster(empL3.id, 'b1', monthStr, cycleDates);
  const shiftsL3 = workDates.map((d, i) => {
    if (d === '2026-11-02') {
      // 30m late (> 15m grace -> 30m strict), 15m early exit -> 45m strict total
      return { id: `l3_${i}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:30', timeOut: '16:45' };
    }
    return { id: `l3_${i}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' };
  });
  const latePenaltyPolicy = {
    enabled: true,
    resetScope: 'payroll_cycle',
    tiers: [
      {
        id: 't1',
        minMinutes: 16,
        maxMinutes: 60,
        penalties: [{ occurrence: 1, action: 'deduction', label: 'خصم 30 د', deductionMinutes: 30, isDefaultBeyond: true }]
      }
    ]
  };
  const stateL3 = {
    employees: [empL3],
    branches,
    orgSettings: { ...CALENDAR_ORG, latePenaltyPolicy },
    latePenaltyPolicy,
    rosters: [rosterL3],
    shifts: shiftsL3,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const directL3 = computeFixedSalaryBranchCycle({
    emp: empL3,
    monthStr,
    cycleDates,
    todayStr: '2026-12-04',
    state: stateL3
  });
  const sumL3 = computeEmployeeSummaryPure(empL3.id, stateL3, { monthStr });

  assert.equal(sumL3.fixedLogicType, 'fixed_actual_strict');
  assert.equal(sumL3.fixedStrictLateMinutes, directL3.fixedStrictLateMinutes);
  assert.equal(sumL3.fixedStrictEarlyMinutes, directL3.fixedStrictEarlyMinutes);
  assert.equal(sumL3.fixedStrictTimeDeduction, directL3.fixedStrictTimeDeduction);
  assert.equal(sumL3.tieredLateDeduction, directL3.tieredLateDeduction);
  assert.equal(sumL3.lateDeduction, Math.round((directL3.fixedStrictTimeDeduction + directL3.tieredLateDeduction) * 100) / 100);
  assert.equal(
    sumL3.netSalary,
    Math.round((directL3.baseEarnings + directL3.otEarnings - directL3.lateDeduction) * 100) / 100
  );
});

test('Test 2: Multi-branch employee with monthly_hourly in Branch A and fixed_salary (Logic 2) in Branch B avoids false absences on Branch A workdays', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5); // 26 workdays

  const branches = [
    { id: 'br_a', name: 'فرع أ (ساعات)' },
    { id: 'br_b', name: 'فرع ب (ثابت)' }
  ];

  const emp = {
    id: 'emp_mb_mix',
    code: 'MB10',
    name: 'د. طارق نبيل',
    branchId: 'br_a',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      {
        branchId: 'br_a',
        wageMode: 'monthly_hourly',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0
      },
      {
        branchId: 'br_b',
        wageMode: 'fixed_salary',
        salary: 2600,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          monthlyBaseSalary: 2600,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          logicType: 'fixed_punch_day',
          requireMinHoursThreshold: false
        }
      }
    ]
  };

  // First 13 workdays at Branch A (monthly_hourly), remaining 13 workdays at Branch B (fixed_salary)
  // Notice NO monthly roster is provided for Branch B so Branch B relies on otherBranchActiveDates to avoid marking Branch A's 13 days as absent!
  const branchADates = workDates.slice(0, 13);
  const branchBDates = workDates.slice(13);

  const shifts = [
    ...branchADates.map((d, i) => ({
      id: `sh_a_${i}`,
      employeeId: emp.id,
      branchId: 'br_a',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    })),
    ...branchBDates.map((d, i) => ({
      id: `sh_b_${i}`,
      employeeId: emp.id,
      branchId: 'br_b',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    }))
  ];

  const state = {
    employees: [emp],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const idx = buildPayrollIndexes(state, monthStr);
  const summary = computeEmployeeSummaryPure(emp.id, idx.partitionedState, { monthStr, indexes: idx });

  assert.equal(summary.wageMode, 'mixed');
  assert.equal(summary.perBranch.br_a.wageMode, 'monthly_hourly');
  assert.equal(summary.perBranch.br_b.wageMode, 'fixed_salary');
  // Branch A: 13 * 8 = 104h * 25 = 2600
  assert.equal(summary.perBranch.br_a.hours, 104);
  assert.equal(summary.perBranch.br_a.baseEarnings, 2600);
  // Branch B: completedCycle=true => baseEarnings = 2600, and ZERO false absences for the 13 Branch A days!
  assert.equal(summary.perBranch.br_b.absenceDaysCount, 0, 'Branch B must not mark Branch A workdays as absent');
  assert.equal(summary.perBranch.br_b.absenceDeduction, 0);
  assert.equal(summary.perBranch.br_b.baseEarnings, 2600);
  assert.equal(summary.absenceDaysCount, 0);
  assert.equal(summary.absenceDeduction, 0);
  assert.equal(summary.baseEarnings, 5200);
  assert.equal(summary.netSalary, 5200);

  // Active secondment with explicit hourlyRate stays on monthly_hourly override + secondmentAllowance;
  // without explicit rate, falls back to home branch fixed_salary policy.
  const empSecHomeFixed = makeFixedEmp({
    id: 'emp_sec_fixed',
    code: 'SF1',
    branchId: 'br_home',
    branchesDetails: [
      {
        branchId: 'br_home',
        wageMode: 'fixed_salary',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_full'
        }
      }
    ]
  });
  const secStateExplicit = {
    employees: [empSecHomeFixed],
    branches: [{ id: 'br_home', name: 'الأصل' }, { id: 'br_sec', name: 'فرع الانتداب' }],
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts: [
      { id: 'sh_sec_1', employeeId: empSecHomeFixed.id, branchId: 'br_sec', date: '2026-11-10', timeIn: '09:00', timeOut: '17:00' }
    ],
    secondments: [
      {
        id: 'sec_explicit',
        employeeId: empSecHomeFixed.id,
        targetBranchId: 'br_sec',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        status: 'ACTIVE',
        hourlyRate: 30,
        secondmentAllowance: 300
      }
    ],
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };
  const secExplicitSum = computeEmployeeSummaryPure(empSecHomeFixed.id, secStateExplicit, { monthStr, targetBranchId: 'br_sec' });
  assert.equal(secExplicitSum.perBranch.br_sec.wageMode, 'monthly_hourly');
  assert.equal(secExplicitSum.perBranch.br_sec.rate, 30);
  assert.equal(secExplicitSum.baseEarnings, 240);
  assert.equal(secExplicitSum.secondmentAllowance, 300);
  assert.equal(secExplicitSum.netSalary, 540);

  const secStateInherit = {
    ...secStateExplicit,
    secondments: [
      {
        id: 'sec_inherit',
        employeeId: empSecHomeFixed.id,
        targetBranchId: 'br_sec',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        status: 'ACTIVE',
        secondmentAllowance: 300
      }
    ]
  };
  const secInheritSum = computeEmployeeSummaryPure(empSecHomeFixed.id, secStateInherit, { monthStr, targetBranchId: 'br_sec' });
  assert.equal(secInheritSum.perBranch.br_sec.wageMode, 'fixed_salary');
  assert.equal(secInheritSum.secondmentAllowance, 300);
  assert.equal(secInheritSum.baseEarnings, 5200);
  assert.equal(secInheritSum.netSalary, 5500);
});

test('Test 3: buildEmployeeMonthTimeline shows Logic 2 rejected deficit message and Logic 3 strict minutes/amounts', () => {
  const month = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-05'); // Sun..Thu (all workdays)
  const branches = [{ id: 'b1', name: 'الفرع الرئيسي' }];

  // Logic 2 rejected deficit
  const empL2 = makeFixedEmp({
    id: 'emp_tl_l2',
    code: 'TL2',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'fixed_hours',
      thresholdValue: 7
    }
  });
  const rosterL2 = makeApprovedRoster(empL2.id, 'b1', month, cycleDates);
  const stateL2 = {
    employees: [empL2],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [rosterL2],
    shifts: [
      { id: 's_tl2_1', employeeId: empL2.id, branchId: 'b1', date: '2026-11-01', timeIn: '09:00', timeOut: '17:00' },
      { id: 's_tl2_2', employeeId: empL2.id, branchId: 'b1', date: '2026-11-02', timeIn: '09:00', timeOut: '14:00' } // 5h < 7h
    ],
    requests: [
      {
        id: `req_fdh_${empL2.id}_2026-11-02`,
        type: 'fixed_day_hours_approval',
        employeeId: empL2.id,
        date: '2026-11-02',
        status: 'rejected',
        adminRejected: true
      }
    ],
    lateIncidents: []
  };

  const tlL2 = buildEmployeeMonthTimeline({
    emp: empL2,
    month,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-05',
    state: stateL2
  });

  const rejectedRow = tlL2.rows.find((r) => r.date === '2026-11-02');
  assert.ok(rejectedRow, 'Timeline must contain row for 2026-11-02');
  assert.equal(rejectedRow.hoursDeficitStatus, 'rejected');
  assert.equal(rejectedRow.hoursDeficitDeduction, 200);
  assert.ok(
    rejectedRow.statusLabel.includes(FIXED_HOURS_DEFICIT_REJECTION_REASON),
    `statusLabel must include "${FIXED_HOURS_DEFICIT_REJECTION_REASON}", got "${rejectedRow.statusLabel}"`
  );
  assert.ok(
    rejectedRow.financialStatus.includes(FIXED_HOURS_DEFICIT_REJECTION_REASON),
    `financialStatus must include "${FIXED_HOURS_DEFICIT_REJECTION_REASON}", got "${rejectedRow.financialStatus}"`
  );
  assert.ok(
    rejectedRow.reason.includes(FIXED_HOURS_DEFICIT_REJECTION_REASON),
    `reason must include "${FIXED_HOURS_DEFICIT_REJECTION_REASON}", got "${rejectedRow.reason}"`
  );
  assert.equal(tlL2.stats.hoursDeficitDaysCount, 1);
  assert.equal(tlL2.stats.fixedHoursDeficitDeduction, 200);

  // Logic 3 strict minutes & deduction
  const empL3 = makeFixedEmp({
    id: 'emp_tl_l3',
    code: 'TL3',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  });
  const rosterL3 = makeApprovedRoster(empL3.id, 'b1', month, cycleDates);
  const stateL3 = {
    employees: [empL3],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [rosterL3],
    shifts: [
      { id: 's_tl3_1', employeeId: empL3.id, branchId: 'b1', date: '2026-11-01', timeIn: '09:30', timeOut: '16:40' } // 30m late + 20m early = 50m
    ],
    requests: [],
    lateIncidents: []
  };

  const tlL3 = buildEmployeeMonthTimeline({
    emp: empL3,
    month,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-05',
    state: stateL3
  });

  const strictRow = tlL3.rows.find((r) => r.date === '2026-11-01');
  assert.ok(strictRow);
  assert.equal(strictRow.strictLateMinutes, 30);
  assert.equal(strictRow.strictEarlyMinutes, 20);
  assert.ok(strictRow.strictTimeDeduction > 0);
  assert.equal(tlL3.stats.fixedStrictLateMinutes, 30);
  assert.equal(tlL3.stats.fixedStrictEarlyMinutes, 20);
  assert.equal(tlL3.stats.fixedStrictTimeDeduction, strictRow.strictTimeDeduction);
});

test('Test 4: computeEmployeeDataHash invalidates on wageMode, logicType, graceMinutes, hireDate, and fixedHoursApprovalStatus changes', () => {
  const monthStr = '2026-11';
  const baseEmp = makeFixedEmp({
    id: 'emp_h1',
    code: 'H100',
    hireDate: '2026-01-01',
    branchesDetails: [
      {
        branchId: 'b1',
        wageMode: 'fixed_salary',
        salary: 5200,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_punch_day',
          graceMinutes: 15
        }
      }
    ]
  });
  const baseShift = {
    id: 'sh_h1',
    employeeId: 'emp_h1',
    branchId: 'b1',
    date: '2026-11-05',
    timeIn: '09:00',
    timeOut: '14:00',
    fixedHoursApprovalStatus: 'pending'
  };
  const baseReq = {
    id: 'req_fdh_emp_h1_2026-11-05',
    type: 'fixed_day_hours_approval',
    employeeId: 'emp_h1',
    date: '2026-11-05',
    status: 'pending'
  };

  const makeState = (empPatch = {}, shiftPatch = {}, reqPatch = {}) => {
    const emp = { ...baseEmp, ...empPatch };
    const shift = { ...baseShift, ...shiftPatch };
    const req = { ...baseReq, ...reqPatch };
    const state = {
      employees: [emp],
      branches: [{ id: 'b1', name: 'Main' }],
      orgSettings: CALENDAR_ORG,
      shifts: [shift],
      requests: [req],
      rosters: [],
      adjustments: [],
      loans: [],
      lateIncidents: [],
      secondments: []
    };
    const partition = buildCycleDataPartition(state, monthStr);
    return computeEmployeeDataHash('emp_h1', state, partition, monthStr, null);
  };

  const hBase = makeState();
  const hWageMode = makeState({
    wageMode: 'monthly_hourly',
    branchesDetails: [{ ...baseEmp.branchesDetails[0], wageMode: 'monthly_hourly' }]
  });
  const hLogic = makeState({
    fixedSalaryConfig: { ...baseEmp.fixedSalaryConfig, logicType: 'fixed_actual_strict' },
    branchesDetails: [
      {
        ...baseEmp.branchesDetails[0],
        fixedSalaryConfig: { ...baseEmp.branchesDetails[0].fixedSalaryConfig, logicType: 'fixed_actual_strict' }
      }
    ]
  });
  const hGrace = makeState({
    fixedSalaryConfig: { ...baseEmp.fixedSalaryConfig, graceMinutes: 5 },
    branchesDetails: [
      {
        ...baseEmp.branchesDetails[0],
        fixedSalaryConfig: { ...baseEmp.branchesDetails[0].fixedSalaryConfig, graceMinutes: 5 }
      }
    ]
  });
  const hHire = makeState({ hireDate: '2026-11-10' });
  const hShiftApproval = makeState({}, { fixedHoursApprovalStatus: 'rejected' });
  const hReqStatus = makeState({}, {}, { status: 'rejected' });

  assert.notEqual(hWageMode, hBase, 'Hash must change when wageMode changes');
  assert.notEqual(hLogic, hBase, 'Hash must change when fixedSalaryConfig.logicType changes');
  assert.notEqual(hGrace, hBase, 'Hash must change when graceMinutes changes');
  assert.notEqual(hHire, hBase, 'Hash must change when hireDate changes');
  assert.notEqual(hShiftApproval, hBase, 'Hash must change when shift fixedHoursApprovalStatus changes');
  assert.notEqual(hReqStatus, hBase, 'Hash must change when fixed_day_hours_approval request status changes');
});

test('Test 5: auditEmployeePayrollDeterminism and calculateAuthoritativeCycleSummary match computeEmployeeSummaryPure for fixed_salary', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const emp = makeFixedEmp({
    id: 'emp_kernel_1',
    code: 'K100',
    transportAllowance: 250,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  });
  const roster = makeApprovedRoster(emp.id, 'b1', monthStr, cycleDates);
  const shifts = workDates.map((d, i) => ({
    id: `sk_${i}`,
    employeeId: emp.id,
    branchId: 'b1',
    date: d,
    timeIn: d === '2026-11-02' ? '09:30' : '09:00',
    timeOut: '17:00'
  }));
  const state = {
    employees: [emp],
    branches: [{ id: 'b1', name: 'Main' }],
    orgSettings: CALENDAR_ORG,
    rosters: [roster],
    shifts,
    requests: [],
    adjustments: [{ id: 'adj_k1', employeeId: emp.id, branchId: 'b1', date: '2026-11-10', type: 'bonus', amount: 300 }],
    loans: [{ id: 'ln_k1', employeeId: emp.id, amount: 100, paidAmount: 0, status: 'approved', dueMonth: monthStr }],
    lateIncidents: []
  };

  const pureSum = computeEmployeeSummaryPure(emp.id, state, { monthStr });
  const authSum = calculateAuthoritativeCycleSummary({ employeeId: emp.id, monthStr, state });
  const audit = auditEmployeePayrollDeterminism(emp, shifts, monthStr, state, null);
  const dossier = generateAuthoritativeAuditDossier(emp.id, monthStr, state);

  assert.equal(audit.isHealthy, true, `Expected healthy audit, got issues: ${audit.issues.join('; ')}`);
  assert.deepEqual(audit.issues, []);
  assert.equal(authSum.wageMode, 'fixed_salary');
  assert.equal(authSum.netSalary, pureSum.netSalary);
  assert.equal(audit.summary.netSalary, pureSum.netSalary);
  assert.equal(dossier.audit.isReconciled, true);
});

test('Test 6 (Finding 1): All-Branches summary (targetBranchId=null) avoids 2x baseSalary and spurious absence on rate-inheriting secondment and roaming shifts', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const branches = [
    { id: 'br_home', name: 'الفرع الأصلي' },
    { id: 'br_sec', name: 'فرع الانتداب' },
    { id: 'br_roam', name: 'فرع طوارئ' }
  ];

  // A. Rate-inheriting secondment (no explicit hourlyRate) with targetBranchId = null
  const empSec = makeFixedEmp({
    id: 'emp_sec_all',
    code: 'SA1',
    branchId: 'br_home',
    branchesDetails: [
      {
        branchId: 'br_home',
        wageMode: 'fixed_salary',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_punch_day'
        }
      }
    ]
  });

  // Worked 25 days at br_home + 1 day (2026-11-10) at br_sec under secondment
  const secShifts = workDates.map((d, i) => ({
    id: `sa_sh_${i}`,
    employeeId: empSec.id,
    branchId: d === '2026-11-10' ? 'br_sec' : 'br_home',
    date: d,
    timeIn: '09:00',
    timeOut: '17:00'
  }));
  const secState = {
    employees: [empSec],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts: secShifts,
    secondments: [
      {
        id: 'sec_all_1',
        employeeId: empSec.id,
        targetBranchId: 'br_sec',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        status: 'ACTIVE',
        secondmentAllowance: 300
      }
    ],
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const secAllSum = computeEmployeeSummaryPure(empSec.id, secState, { monthStr, targetBranchId: null });
  assert.equal(secAllSum.baseEarnings, 5200, 'Must NOT double baseEarnings (2x monthlySalary) on rate-inheriting secondment');
  assert.equal(secAllSum.contractualMonthlySalary, 5200);
  assert.equal(secAllSum.absenceDaysCount, 0);
  assert.equal(secAllSum.absenceDeduction, 0);
  assert.equal(secAllSum.secondmentAllowance, 300);
  assert.equal(secAllSum.netSalary, 5500);

  // B. Roaming shift (no secondment, branch not in branchesDetails) with targetBranchId = null
  const roamShifts = workDates.map((d, i) => ({
    id: `rm_sh_${i}`,
    employeeId: empSec.id,
    branchId: d === '2026-11-12' ? 'br_roam' : 'br_home',
    date: d,
    timeIn: '09:00',
    timeOut: '17:00'
  }));
  const roamState = {
    ...secState,
    shifts: roamShifts,
    secondments: []
  };
  const roamAllSum = computeEmployeeSummaryPure(empSec.id, roamState, { monthStr, targetBranchId: null });
  assert.equal(roamAllSum.baseEarnings, 5200, 'Must NOT double baseEarnings on roaming shift');
  assert.equal(roamAllSum.contractualMonthlySalary, 5200);
  assert.equal(roamAllSum.absenceDaysCount, 0, 'Must NOT mark spurious absences on roaming branch');
  assert.equal(roamAllSum.absenceDeduction, 0);
  assert.equal(roamAllSum.netSalary, 5200);
});

test('Test 7 (Finding 2): Mixed multi-branch timeline (selectedBranchId=null) resolves unworked fixed_salary days to fixed cycle', () => {
  const month = '2026-11';
  const branches = [
    { id: 'br_a', name: 'فرع ساعات' },
    { id: 'br_b', name: 'فرع ثابت' }
  ];
  const emp = {
    id: 'emp_mix_tl',
    code: 'MX1',
    branchId: 'br_a',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      { branchId: 'br_a', wageMode: 'monthly_hourly', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26 },
      {
        branchId: 'br_b',
        wageMode: 'fixed_salary',
        salary: 2600,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          monthlyBaseSalary: 2600,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_punch_day'
        }
      }
    ]
  };

  // Explicit rosters: Nov 1-2 on br_a, Nov 3-4 on br_b (Nov 4 unworked -> absence on br_b!)
  const rosters = [
    {
      id: 'ros_a',
      employeeId: emp.id,
      branchId: 'br_a',
      month,
      status: 'approved',
      schedule: {
        '2026-11-01': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a' },
        '2026-11-02': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a' },
        '2026-11-03': { type: 'other_branch', isOtherBranchShift: true, isOff: false },
        '2026-11-04': { type: 'other_branch', isOtherBranchShift: true, isOff: false }
      }
    },
    {
      id: 'ros_b',
      employeeId: emp.id,
      branchId: 'br_b',
      month,
      status: 'approved',
      schedule: {
        '2026-11-01': { type: 'other_branch', isOtherBranchShift: true, isOff: false },
        '2026-11-02': { type: 'other_branch', isOtherBranchShift: true, isOff: false },
        '2026-11-03': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_b' },
        '2026-11-04': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_b' }
      }
    }
  ];

  const stateWithRoster = {
    employees: [emp],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters,
    shifts: [
      { id: 'm1', employeeId: emp.id, branchId: 'br_a', date: '2026-11-01', timeIn: '09:00', timeOut: '17:00' },
      { id: 'm2', employeeId: emp.id, branchId: 'br_a', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00' },
      { id: 'm3', employeeId: emp.id, branchId: 'br_b', date: '2026-11-03', timeIn: '09:00', timeOut: '17:00' }
    ],
    requests: [],
    lateIncidents: []
  };

  const tl = buildEmployeeMonthTimeline({
    emp,
    month,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-04',
    selectedBranchId: null,
    state: stateWithRoster
  });

  const nov4Row = tl.rows.find((r) => r.date === '2026-11-04');
  assert.ok(nov4Row);
  assert.equal(nov4Row.type, 'absence', 'Unworked fixed_salary day must resolve to absence, not no_shift');
  assert.equal(nov4Row.wageMode, 'fixed_salary');
  assert.equal(nov4Row.fixedLogicType, 'fixed_punch_day');
  assert.equal(nov4Row.absenceDeduction, 100);
  assert.equal(nov4Row.dailyDeduction, 100);
});

test('Test 8 (Finding 3): Post-termination fixed_salary days render as out_of_contract (0 earnings, 0 absence)', () => {
  const month = '2026-11';
  const emp = makeFixedEmp({
    id: 'emp_term_tl',
    code: 'TM1',
    terminationDate: '2026-11-03',
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day'
    }
  });
  const state = {
    employees: [emp],
    branches: [{ id: 'b1', name: 'Main' }],
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts: [
      { id: 't1', employeeId: emp.id, branchId: 'b1', date: '2026-11-01', timeIn: '09:00', timeOut: '17:00' },
      { id: 't2', employeeId: emp.id, branchId: 'b1', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00' },
      { id: 't3', employeeId: emp.id, branchId: 'b1', date: '2026-11-03', timeIn: '09:00', timeOut: '17:00' }
    ],
    requests: [],
    lateIncidents: []
  };

  const tl = buildEmployeeMonthTimeline({
    emp,
    month,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-05',
    state
  });

  const nov4 = tl.rows.find((r) => r.date === '2026-11-04');
  const nov5 = tl.rows.find((r) => r.date === '2026-11-05');
  assert.equal(nov4.type, 'out_of_contract');
  assert.equal(nov4.earnings, 0);
  assert.equal(nov4.dailyDeduction, 0);
  assert.equal(nov5.type, 'out_of_contract');
  assert.equal(nov5.earnings, 0);
  assert.equal(tl.stats.absenceDaysCount, 0);
});

test('Test 9 (Finding 4): fastCacheKey and computePayrollStabilitySignatures react to branch fixedSalaryConfig and in-place wageHistory edits', () => {
  const monthStr = '2026-11';
  const makeBranchEmp = (branchCfgPatch = {}, wageHistory = undefined) => ({
    id: 'emp_cache_1',
    code: 'CH1',
    branchId: 'b1',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      {
        branchId: 'b1',
        wageMode: 'fixed_salary',
        salary: 5200,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          logicType: 'fixed_punch_day',
          enableLatePenaltyPolicy: false,
          requireMinHoursThreshold: false,
          thresholdMode: 'percentage',
          thresholdValue: 75,
          graceMinutes: 15,
          effectiveFromCycle: '2026-10',
          ...branchCfgPatch
        },
        ...(wageHistory ? { wageHistory } : {})
      }
    ]
  });

  const baseState = {
    employees: [makeBranchEmp()],
    branches: [{ id: 'b1', name: 'Main' }],
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts: [{ id: 'c1', employeeId: 'emp_cache_1', branchId: 'b1', date: '2026-11-02', timeIn: '09:00', timeOut: '13:00' }],
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: []
  };

  const cacheMap = new Map();
  const sBase = computeEmployeeSummaryPure('emp_cache_1', baseState, { monthStr, cacheMap });
  assert.equal(sBase.fixedHoursDeficitDeduction, 0);

  // Mutate branch-level threshold (same branchesDetails length, same logicType, same graceMinutes!)
  const threshState = {
    ...baseState,
    employees: [makeBranchEmp({ requireMinHoursThreshold: true, thresholdMode: 'fixed_hours', thresholdValue: 7 })]
  };
  const sThresh = computeEmployeeSummaryPure('emp_cache_1', threshState, { monthStr, cacheMap });
  assert.equal(sThresh.fixedHoursDeficitDeduction, 200, 'fastCacheKey must invalidate on branch-level requireMinHoursThreshold/thresholdValue change');

  // Mutate in-place wageHistory entry (same wageHistory.length!)
  const histStateA = {
    ...baseState,
    employees: [
      makeBranchEmp({}, [
        {
          effectiveFromCycle: '2026-10',
          wageMode: 'fixed_salary',
          salary: 5200,
          fixedSalaryConfig: {
            monthlyBaseSalary: 5200,
            logicType: 'fixed_punch_day',
            requireMinHoursThreshold: false
          }
        }
      ])
    ]
  };
  const histStateB = {
    ...baseState,
    employees: [
      makeBranchEmp({}, [
        {
          effectiveFromCycle: '2026-10',
          wageMode: 'fixed_salary',
          salary: 5200,
          fixedSalaryConfig: {
            monthlyBaseSalary: 5200,
            logicType: 'fixed_punch_day',
            requireMinHoursThreshold: true,
            thresholdMode: 'fixed_hours',
            thresholdValue: 7
          }
        }
      ])
    ]
  };
  const sHistA = computeEmployeeSummaryPure('emp_cache_1', histStateA, { monthStr, cacheMap });
  const sHistB = computeEmployeeSummaryPure('emp_cache_1', histStateB, { monthStr, cacheMap });
  assert.equal(sHistA.fixedHoursDeficitDeduction, 0);
  assert.equal(sHistB.fixedHoursDeficitDeduction, 200, 'fastCacheKey must invalidate on in-place wageHistory edits');

  const sigBase = computePayrollStabilitySignatures(histStateA, monthStr);
  const sigEditedHistory = computePayrollStabilitySignatures(histStateB, monthStr);
  assert.notEqual(sigEditedHistory.employeesSig, sigBase.employeesSig, 'employeesSig must react to in-place wageHistory edits');

  const sigBranchBase = computePayrollStabilitySignatures(baseState, monthStr);
  const sigEditedBranchThresh = computePayrollStabilitySignatures(threshState, monthStr);
  assert.notEqual(sigEditedBranchThresh.employeesSig, sigBranchBase.employeesSig, 'employeesSig must react to branch-level fixedSalaryConfig edits');
});

test('Test 10 (Finding 3): All-Branches timeline (selectedBranchId = null) honors explicit-rate secondments and matches computeEmployeeSummaryPure', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const emp = makeFixedEmp({
    id: 'emp_sec_tl',
    code: 'ST1',
    branchId: 'b_home',
    salary: '5200',
    branchesDetails: [
      {
        branchId: 'b_home',
        branchName: 'الفرع الأساسي',
        wageMode: 'fixed_salary',
        salary: '5200',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          logicType: 'fixed_punch_day',
          enableLatePenaltyPolicy: false
        }
      }
    ]
  });

  // Home roster covers all workdays except Nov 10-11 (marked other_branch for secondment to b_sec)
  const rosterHome = makeApprovedRoster(emp.id, 'b_home', monthStr, cycleDates);
  rosterHome.schedule['2026-11-10'] = { type: 'other_branch', isOtherBranchShift: true, isOff: false };
  rosterHome.schedule['2026-11-11'] = { type: 'other_branch', isOtherBranchShift: true, isOff: false };

  const shifts = [];
  for (const d of cycleDates) {
    const jsDay = new Date(d + 'T00:00:00').getDay();
    if (jsDay === 5) continue;
    if (d === '2026-11-10' || d === '2026-11-11') {
      shifts.push({
        id: `sh_sec_${d}`,
        employeeId: emp.id,
        branchId: 'b_sec',
        branchName: 'فرع الانتداب',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      });
    } else {
      shifts.push({
        id: `sh_home_${d}`,
        employeeId: emp.id,
        branchId: 'b_home',
        branchName: 'الفرع الأساسي',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      });
    }
  }

  const state = {
    employees: [emp],
    branches: [
      { id: 'b_home', name: 'الفرع الأساسي' },
      { id: 'b_sec', name: 'فرع الانتداب' }
    ],
    orgSettings: CALENDAR_ORG,
    rosters: [rosterHome],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: [
      {
        id: 'sec_explicit_1',
        employeeId: emp.id,
        employeeCode: emp.code,
        targetBranchId: 'b_sec',
        targetBranchName: 'فرع الانتداب',
        status: 'ACTIVE',
        startDate: '2026-11-10',
        endDate: '2026-11-11',
        hourlyRate: 50,
        monthlyHourlyRate: 50,
        allowance: 0
      }
    ]
  };

  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-04' });
  const tl = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    selectedBranchId: null,
    todayStr: '2026-12-04'
  });

  // Both must classify as mixed (fixed_salary home + monthly_hourly explicit-rate secondment)
  assert.equal(summary.wageMode, 'mixed');
  assert.equal(tl.stats.wageMode, 'mixed');

  // Base earnings must match b_home fixed_salary baseEarnings (NOT inflated by running fixed_salary on b_sec)
  assert.equal(tl.stats.baseEarnings, summary.perBranch.b_home.baseEarnings);
  assert.equal(summary.perBranch.b_home.baseEarnings, 5200);
  assert.equal(summary.perBranch.b_sec.baseEarnings, 800);
  assert.equal(summary.baseEarnings, 6000);

  const secRow = tl.rows.find((r) => r.date === '2026-11-10');
  assert.ok(secRow);
  assert.equal(secRow.isSecondment, true);
  assert.equal(secRow.wageMode, undefined, 'Explicit-rate secondment row must use monthly_hourly rather than fixed_salary');
  assert.equal(secRow.shiftRate, 50);
  assert.equal(secRow.earnings, 400);

  // Also verify in-progress cycle (remainingFixedCap > 0): b_sec must STILL not get fixed_salary baseEarnings!
  const inProgressSummary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-11-20' });
  const inProgressTl = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    selectedBranchId: null,
    todayStr: '2026-11-20'
  });
  assert.equal(inProgressSummary.wageMode, 'mixed');
  assert.equal(inProgressTl.stats.wageMode, 'mixed');
  assert.equal(inProgressTl.stats.baseEarnings, inProgressSummary.perBranch.b_home.baseEarnings);
  assert.equal(inProgressSummary.perBranch.b_sec.wageMode, 'monthly_hourly');
});
