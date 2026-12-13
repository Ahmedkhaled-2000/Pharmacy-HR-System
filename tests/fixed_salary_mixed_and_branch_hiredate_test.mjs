import test from 'node:test';
import assert from 'node:assert/strict';

import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { computeFixedSalaryBranchCycle } from '../src/utils/fixedSalaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { getEmployeeDaySchedule } from '../src/utils/rosterEngine.js';
import { resolveEffectiveBranchHireDate } from '../src/utils/wagePolicyHelper.js';
import { buildSalaryPreviewCardsModel } from '../src/utils/fixedPayslipViewModel.js';
import { generateOfficialPayslipHTML } from '../src/utils/printHelper.js';
import {
  buildAuthoritativeEmployeeSnapshotPayroll,
  getEmployeeDayScheduleServer
} from '../server/employee-payroll-snapshot.js';
import { resolveEffectiveBranchHireDateServer } from '../server/fixed-salary-helpers.js';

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

const CYCLE_21_20_ORG = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

const CALENDAR_ORG = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 1,
  payrollPayoutEndDay: 31
};

function makeRoster(empId, branchId, month, dates, { start = '00:00', end = '09:00', hours = 9, restDayIndices = [5] } = {}) {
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

test('1. Mixed employee (2 hourly branches + fixed_full 7000 EGP branch with 0 punches) accrues fixed salary mid-cycle & full cycle identically on frontend and server', () => {
  const monthStr = '2026-12';
  const cycleDates = buildDateRange('2026-11-21', '2026-12-20'); // 30 days, 4 Fridays => 26 workdays
  const branches = [
    { id: 'BR-102', name: 'صيدلية سعيد بكري - قناة السويس' },
    { id: 'BR-103', name: 'المدينة الجامعية - عزبة سعد' },
    { id: 'BR-106', name: 'اداره' }
  ];

  const emp = {
    id: 'emp_102',
    code: '102',
    name: 'صبري إبراهيم خليل ابراهيم',
    branchId: 'BR-102',
    hireDate: '2026-11-09',
    salary: '875',
    workHoursPerDay: 9,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      {
        branchId: 'BR-102',
        branchName: 'صيدلية سعيد بكري - قناة السويس',
        wageMode: 'monthly_hourly',
        salary: '875',
        workHoursPerDay: 9,
        workDaysPerMonth: 26,
        breakHours: 0
      },
      {
        branchId: 'BR-103',
        branchName: 'المدينة الجامعية - عزبة سعد',
        wageMode: 'monthly_hourly',
        salary: '875',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0
      },
      {
        branchId: 'BR-106',
        branchName: 'اداره',
        wageMode: 'fixed_salary',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          monthlyBaseSalary: 7000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          logicType: 'fixed_full',
          enableLatePenaltyPolicy: false,
          effectiveFromCycle: '2026-11'
        }
      }
    ],
    // Inactive archived branch from an earlier cycle should not inflate contractual fixed salary
    archivedBranchesDetails: [
      {
        branchId: 'BR-105',
        branchName: 'منار الكومي-الحضره الجديده',
        wageMode: 'monthly_hourly',
        salary: '875',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        terminationDate: '2026-12-01'
      }
    ]
  };

  // Approved roster at BR-102 across the cycle + actual shifts at BR-102 and BR-103 (0 shifts at BR-106)
  const rosterBr102 = makeRoster(emp.id, 'BR-102', monthStr, cycleDates, { start: '00:00', end: '09:00', hours: 9 });
  const shifts = [
    { id: 's1', employeeId: emp.id, branchId: 'BR-102', date: '2026-11-21', timeIn: '00:25', timeOut: '09:11' },
    { id: 's2', employeeId: emp.id, branchId: 'BR-102', date: '2026-11-22', timeIn: '00:17', timeOut: '09:15' },
    { id: 's3', employeeId: emp.id, branchId: 'BR-103', date: '2026-11-23', timeIn: '08:00', timeOut: '16:00' },
    { id: 's4', employeeId: emp.id, branchId: 'BR-103', date: '2026-11-24', timeIn: '08:00', timeOut: '16:00' }
  ];

  const state = {
    employees: [emp],
    branches,
    orgSettings: CYCLE_21_20_ORG,
    rosters: [rosterBr102],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: []
  };

  // A. Mid-cycle check (todayStr = 2026-12-09):
  // 2026-11-21..2026-12-09 = 19 elapsed calendar days out of 30 cycle days (Logic 1 pro-rata: round2(7000 * 19 / 30) = 4433.33)
  const midSummary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-09' });
  const midServer = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-09' });

  assert.equal(midSummary.wageMode, 'mixed');
  assert.equal(midSummary.fixedLogicType, 'fixed_full');
  assert.equal(midSummary.perBranch['BR-106'].accomplishedWorkDaysCount, 19);
  assert.equal(midSummary.perBranch['BR-106'].cycleTotalDaysCount, 30);
  assert.equal(midSummary.perBranch['BR-106'].baseEarnings, 4433.33);
  assert.equal(midSummary.perBranch['BR-106'].absenceDaysCount, 0);
  assert.equal(midSummary.fixedContractualMonthlySalary, 7000);
  assert.equal(midSummary.fixedBaseEarnings, 4433.33);
  assert.ok(midSummary.hourlyBaseEarnings > 0);
  assert.equal(midSummary.baseEarnings, Math.round((midSummary.fixedBaseEarnings + midSummary.hourlyBaseEarnings) * 100) / 100);

  // Server parity
  assert.equal(midServer.authoritativePayrollSummary.perBranch['BR-106'].baseEarnings, 4433.33);
  assert.equal(midServer.authoritativePayrollSummary.perBranch['BR-106'].accomplishedWorkDaysCount, 19);
  assert.equal(midServer.authoritativePayrollSummary.fixedContractualMonthlySalary, 7000);
  assert.equal(midServer.authoritativePayrollSummary.netSalary, midSummary.netSalary);

  // B. End-of-cycle check (todayStr = 2026-12-20): full 7000 EGP for BR-106
  const endSummary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-20' });
  const endServer = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-20' });
  assert.equal(endSummary.perBranch['BR-106'].completedCycle, true);
  assert.equal(endSummary.perBranch['BR-106'].baseEarnings, 7000);
  assert.equal(endServer.authoritativePayrollSummary.perBranch['BR-106'].baseEarnings, 7000);
  assert.equal(endServer.authoritativePayrollSummary.netSalary, endSummary.netSalary);
});

test('2. All 3 fixed salary logics (fixed_full, fixed_punch_day, fixed_actual_strict) compute accurately standalone and in mixed multi-branch mode', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5); // 26 workdays
  const branches = [
    { id: 'b_hr', name: 'فرع الساعات' },
    { id: 'b_fx', name: 'فرع الراتب الثابت' }
  ];

  // Logic 1 (fixed_full): 1 unpaid leave day -> 5200 - 200 = 5000 net + hourly shifts
  const empL1 = {
    id: 'emp_mix_l1',
    code: 'ML1',
    branchId: 'b_hr',
    hireDate: '2026-10-01',
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      { branchId: 'b_hr', wageMode: 'monthly_hourly', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26 },
      {
        branchId: 'b_fx',
        wageMode: 'fixed_salary',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: { monthlyBaseSalary: 5200, workDaysPerMonth: 26, workHoursPerDay: 8, logicType: 'fixed_full' }
      }
    ]
  };
  const stateL1 = {
    employees: [empL1],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [makeRoster(empL1.id, 'b_hr', monthStr, cycleDates, { start: '09:00', end: '17:00', hours: 8 })],
    shifts: [{ id: 's_l1', employeeId: empL1.id, branchId: 'b_hr', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00' }],
    requests: [{ id: 'lv_1', employeeId: empL1.id, branchId: 'b_fx', type: 'unpaid_leave', leaveType: 'unpaid', startDate: '2026-11-03', endDate: '2026-11-03', status: 'approved', adminApproved: true }],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };
  const sumL1 = computeEmployeeSummaryPure(empL1.id, stateL1, { monthStr, todayStr: '2026-12-01' });
  assert.equal(sumL1.perBranch.b_fx.baseEarnings, 5200);
  assert.equal(sumL1.perBranch.b_fx.unpaidLeaveDeduction, 200);
  assert.equal(sumL1.perBranch.b_hr.baseEarnings, 200);
  assert.equal(sumL1.netSalary, 5200);

  // Logic 2 (fixed_punch_day) standalone with rejected deficit & approved OT
  const empL2 = {
    id: 'emp_std_l2',
    code: 'SL2',
    branchId: 'b_fx',
    hireDate: '2026-10-01',
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'fixed_hours',
      thresholdValue: 6
    }
  };
  const shiftsL2 = workDates.map((d, idx) => {
    if (d === '2026-11-02') return { id: `sl2_${idx}`, employeeId: empL2.id, branchId: 'b_fx', date: d, timeIn: '09:00', timeOut: '13:00' }; // 4h < 6h deficit
    if (d === '2026-11-03') return { id: `sl2_${idx}`, employeeId: empL2.id, branchId: 'b_fx', date: d, timeIn: '09:00', timeOut: '19:00', overtimeStatus: 'approved', isOvertimeApproved: true }; // +2h OT = 50 EGP
    return { id: `sl2_${idx}`, employeeId: empL2.id, branchId: 'b_fx', date: d, timeIn: '09:00', timeOut: '17:00' };
  });
  const stateL2 = {
    employees: [empL2],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [makeRoster(empL2.id, 'b_fx', monthStr, cycleDates, { start: '09:00', end: '17:00', hours: 8 })],
    shifts: shiftsL2,
    requests: [{ id: `req_fdh_${empL2.id}_2026-11-02`, type: 'fixed_day_hours_approval', employeeId: empL2.id, date: '2026-11-02', status: 'rejected', adminRejected: true }],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };
  const sumL2 = computeEmployeeSummaryPure(empL2.id, stateL2, { monthStr, todayStr: '2026-12-01' });
  assert.equal(sumL2.fixedLogicType, 'fixed_punch_day');
  assert.equal(sumL2.baseEarnings, 5200);
  assert.equal(sumL2.fixedHoursDeficitDeduction, 200);
  assert.equal(sumL2.overtimeEarnings, 50);
  assert.equal(sumL2.netSalary, 5050);

  // Logic 3 (fixed_actual_strict) standalone with strict late + early exit
  const empL3 = {
    id: 'emp_std_l3',
    code: 'SL3',
    branchId: 'b_fx',
    hireDate: '2026-10-01',
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    salary: 6240, // daily = 240, hourly = 30, minute = 0.5
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    fixedSalaryConfig: {
      monthlyBaseSalary: 6240,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: false
    }
  };
  const shiftsL3 = workDates.map((d, idx) => (
    d === '2026-11-02'
      ? { id: `sl3_${idx}`, employeeId: empL3.id, branchId: 'b_fx', date: d, timeIn: '09:30', timeOut: '16:40' } // 30m + 20m = 50m * 0.5 = 25 EGP
      : { id: `sl3_${idx}`, employeeId: empL3.id, branchId: 'b_fx', date: d, timeIn: '09:00', timeOut: '17:00' }
  ));
  const stateL3 = {
    employees: [empL3],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters: [makeRoster(empL3.id, 'b_fx', monthStr, cycleDates, { start: '09:00', end: '17:00', hours: 8 })],
    shifts: shiftsL3,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };
  const sumL3 = computeEmployeeSummaryPure(empL3.id, stateL3, { monthStr, todayStr: '2026-12-01' });
  assert.equal(sumL3.fixedLogicType, 'fixed_actual_strict');
  assert.equal(sumL3.fixedStrictLateMinutes, 30);
  assert.equal(sumL3.fixedStrictEarlyMinutes, 20);
  assert.equal(sumL3.fixedStrictTimeDeduction, 25);
  assert.equal(sumL3.netSalary, 6215);
});

test('3. Per-branch hireDate starts accrual on that date and prevents prior days from appearing as absences across frontend & server', () => {
  const monthStr = '2026-12';
  const cycleDates = buildDateRange('2026-11-21', '2026-12-20');
  const branches = [
    { id: 'br_1', name: 'الفرع الأول' },
    { id: 'br_2', name: 'الفرع الثاني' }
  ];

  // Employee hired globally on 2026-11-09 at br_1, assigned to br_2 starting 2026-12-05
  const emp = {
    id: 'emp_bh_1',
    code: 'BH01',
    name: 'د. أحمد سامي',
    branchId: 'br_1',
    hireDate: '2026-11-09',
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      {
        branchId: 'br_1',
        branchName: 'الفرع الأول',
        wageMode: 'monthly_hourly',
        salary: '650',
        workHoursPerDay: 8,
        workDaysPerMonth: 26
      },
      {
        branchId: 'br_2',
        branchName: 'الفرع الثاني',
        hireDate: '2026-12-05',
        wageMode: 'fixed_salary',
        salary: '5200',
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
  };

  assert.equal(resolveEffectiveBranchHireDate(emp, 'br_1'), '2026-11-09');
  assert.equal(resolveEffectiveBranchHireDate(emp, 'br_2'), '2026-12-05');
  assert.equal(resolveEffectiveBranchHireDateServer(emp, 'br_2'), '2026-12-05');

  // Even if br_2 has an approved roster covering the entire cycle from 2026-11-21,
  // days before 2026-12-05 must be isPreHire / out_of_contract (0 absences, 0 earnings)
  const rosterBr2 = makeRoster(emp.id, 'br_2', monthStr, cycleDates, { start: '09:00', end: '17:00', hours: 8 });
  // Employee punched at br_2 on 2026-12-05, 06, 07, 08 (4 days worked), 0 punches on 2026-12-09 (today)
  const shifts = [
    { id: 'bh_s1', employeeId: emp.id, branchId: 'br_2', date: '2026-12-05', timeIn: '09:00', timeOut: '17:00' },
    { id: 'bh_s2', employeeId: emp.id, branchId: 'br_2', date: '2026-12-06', timeIn: '09:00', timeOut: '17:00' },
    { id: 'bh_s3', employeeId: emp.id, branchId: 'br_2', date: '2026-12-07', timeIn: '09:00', timeOut: '17:00' },
    { id: 'bh_s4', employeeId: emp.id, branchId: 'br_2', date: '2026-12-08', timeIn: '09:00', timeOut: '17:00' }
  ];

  const state = {
    employees: [emp],
    branches,
    orgSettings: CYCLE_21_20_ORG,
    rosters: [rosterBr2],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: []
  };

  // Roster check on 2026-11-25 for br_2 (before 2026-12-05)
  const schedClientPre = getEmployeeDaySchedule(emp.id, '2026-11-25', state, 'br_2');
  const schedServerPre = getEmployeeDayScheduleServer(emp, '2026-11-25', state, 'br_2');
  assert.equal(schedClientPre.isPreHire, true);
  assert.equal(schedServerPre.isPreHire, true);

  // Cycle summary with todayStr = 2026-12-09
  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-09' });
  const serverRes = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-09' });

  assert.equal(summary.perBranch.br_2.accomplishedWorkDaysCount, 4);
  assert.equal(summary.perBranch.br_2.baseEarnings, 800); // 4 * 200
  assert.equal(summary.perBranch.br_2.absenceDaysCount, 0, 'Pre-branch-hire days must NEVER count as absence');
  assert.equal(summary.absenceDaysCount, 0);
  assert.equal(summary.absenceDeduction, 0);

  assert.equal(serverRes.authoritativePayrollSummary.perBranch.br_2.baseEarnings, 800);
  assert.equal(serverRes.authoritativePayrollSummary.absenceDaysCount, 0);

  // Timeline scoped to br_2 shows pre_hire for 2026-11-25 and zero absences
  const tlBr2 = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    selectedBranchId: 'br_2',
    todayStr: '2026-12-09'
  });
  const nov25Row = tlBr2.rows.find((r) => r.date === '2026-11-25');
  assert.equal(nov25Row.type, 'pre_hire');
  assert.equal(tlBr2.stats.absenceDaysCount, 0);
});

test('4. buildSalaryPreviewCardsModel and generateOfficialPayslipHTML isolate fixed salary logic cards & prevent mixed absence deduction leak', () => {
  const monthStr = '2026-12';
  const cycleDates = buildDateRange('2026-11-21', '2026-12-20');
  const branches = [
    { id: 'BR-102', name: 'صيدلية سعيد بكري - قناة السويس' },
    { id: 'BR-106', name: 'اداره' }
  ];
  const emp = {
    id: 'emp_ui_mix',
    code: '102',
    name: 'صبري إبراهيم',
    branchId: 'BR-102',
    hireDate: '2026-11-09',
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      { branchId: 'BR-102', branchName: 'صيدلية سعيد بكري - قناة السويس', wageMode: 'monthly_hourly', salary: '875', workHoursPerDay: 9, workDaysPerMonth: 26 },
      {
        branchId: 'BR-106',
        branchName: 'اداره',
        hireDate: '2026-12-01',
        wageMode: 'fixed_salary',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: { monthlyBaseSalary: 7000, workDaysPerMonth: 26, workHoursPerDay: 8, logicType: 'fixed_full' }
      }
    ]
  };
  const roster = makeRoster(emp.id, 'BR-102', monthStr, cycleDates, { start: '00:00', end: '09:00', hours: 9 });
  const shifts = [{ id: 'su1', employeeId: emp.id, branchId: 'BR-102', date: '2026-11-21', timeIn: '00:00', timeOut: '09:00' }];
  const state = {
    employees: [emp],
    branches,
    orgSettings: CYCLE_21_20_ORG,
    rosters: [roster],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: []
  };

  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-09' });
  const cardsModel = buildSalaryPreviewCardsModel(summary, emp, branches, monthStr);

  assert.equal(cardsModel.isMixed, true);
  assert.equal(cardsModel.fixedContractualMonthlySalary, 7000);
  assert.equal(cardsModel.hourlyContractualMonthlySalary, 7875);
  assert.equal(cardsModel.branchesCards.length, 2);
  const adminCard = cardsModel.branchesCards.find((c) => c.branchId === 'BR-106');
  assert.ok(adminCard);
  assert.equal(adminCard.wageMeta.fixedLogicType, 'fixed_full');
  assert.equal(adminCard.hireDate, '2026-12-01');
  assert.ok(adminCard.baseEarnings > 0);

  const html = generateOfficialPayslipHTML({
    emp,
    month: monthStr,
    shifts,
    adjustments: [],
    branches,
    orgSettings: CYCLE_21_20_ORG,
    summary,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: null,
    state,
    printFitMode: 'single_page'
  });

  assert.ok(html.includes('اداره'), 'HTML should render fixed branch card');
  assert.ok(html.includes('2026-12-01'), 'HTML should show branch hireDate');
  assert.ok(html.includes('غير مدفوع (0 س / 0.00 ج.م)'), 'Hourly branch absences in mixed mode must show 0.00 ج.م, not -dailyRate');
});
