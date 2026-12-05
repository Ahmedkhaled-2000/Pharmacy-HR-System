import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXED_HOURS_DEFICIT_REJECTION_TEXT,
  getWageModeDisplayMeta,
  buildFixedPayslipDisplayData,
  buildFixedHoursRequestCardViewModel,
  resolveTieredLateDisplayTotals,
  resolveMultiBranchFixedShiftDisplay
} from '../src/utils/fixedPayslipViewModel.js';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { generateOfficialPayslipHTML } from '../src/utils/printHelper.js';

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

test('getWageModeDisplayMeta returns exact Arabic labels and Pure Light Theme colors for all 5 modes', () => {
  const mh = getWageModeDisplayMeta({ wageMode: 'monthly_hourly' });
  assert.equal(mh.label, 'نظام الساعة الشهرية');
  assert.equal(mh.isFixed, false);
  assert.equal(mh.isMixed, false);
  assert.ok(mh.colors?.bg && mh.colors?.border && mh.colors?.text);

  const l1 = getWageModeDisplayMeta({ wageMode: 'fixed_salary', fixedLogicType: 'fixed_full' });
  assert.equal(l1.label, 'راتب ثابت — المنطق 1 (شامل بدون بصمة)');
  assert.equal(l1.isFixed, true);
  assert.equal(l1.fixedLogicType, 'fixed_full');

  const l2 = getWageModeDisplayMeta({ wageMode: 'fixed_salary', fixedLogicType: 'fixed_punch_day' });
  assert.equal(l2.label, 'راتب ثابت — المنطق 2 (أجر اليوم بالبصمة)');
  assert.equal(l2.isFixed, true);
  assert.equal(l2.fixedLogicType, 'fixed_punch_day');

  const l3 = getWageModeDisplayMeta({ wageMode: 'fixed_salary', fixedLogicType: 'fixed_actual_strict' });
  assert.equal(l3.label, 'راتب ثابت — المنطق 3 (الساعات الفعلية والسماح)');
  assert.equal(l3.isFixed, true);
  assert.equal(l3.fixedLogicType, 'fixed_actual_strict');

  const mixed = getWageModeDisplayMeta({ wageMode: 'mixed', fixedLogicType: 'fixed_punch_day' });
  assert.equal(mixed.isFixed, true);
  assert.equal(mixed.isMixed, true);
  assert.ok(mixed.label.includes('مختلط'));

  // Fallback to emp when summary is omitted
  const fromEmp = getWageModeDisplayMeta(null, {
    wageMode: 'fixed_salary',
    fixedSalaryConfig: { logicType: 'fixed_actual_strict' }
  });
  assert.equal(fromEmp.label, 'راتب ثابت — المنطق 3 (الساعات الفعلية والسماح)');
  assert.equal(fromEmp.isFixed, true);
});

test('buildFixedPayslipDisplayData extracts Logic 2 rejected/pending deficits and unpaid leave cleanly', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const emp = {
    id: 'emp_l2_vm',
    code: 'L2VM',
    name: 'د. سارة أحمد',
    branchId: 'b1',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 1,
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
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
  };

  const shifts = workDates.map((d, idx) => {
    if (d === '2026-11-02') {
      // 6h gross - 1h break = 5h net (< 6h) -> rejected
      return { id: `sh_${idx}`, employeeId: emp.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '15:00' };
    }
    if (d === '2026-11-03') {
      // 6h gross - 1h break = 5h net (< 6h) -> pending
      return { id: `sh_${idx}`, employeeId: emp.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '15:00' };
    }
    return { id: `sh_${idx}`, employeeId: emp.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' };
  }).filter((s) => s.date !== '2026-11-04'); // leave on 2026-11-04

  const requests = [
    {
      id: `req_fdh_${emp.id}_2026-11-02`,
      type: 'fixed_day_hours_approval',
      employeeId: emp.id,
      date: '2026-11-02',
      status: 'rejected',
      adminRejected: true
    },
    {
      id: `req_fdh_${emp.id}_2026-11-03`,
      type: 'fixed_day_hours_approval',
      employeeId: emp.id,
      date: '2026-11-03',
      status: 'pending'
    },
    {
      id: 'req_lv_unpaid_1',
      type: 'unpaid_leave',
      leaveType: 'unpaid',
      employeeId: emp.id,
      branchId: 'b1',
      startDate: '2026-11-04',
      endDate: '2026-11-04',
      status: 'approved',
      adminApproved: true
    }
  ];

  const state = {
    employees: [emp],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    orgSettings: CALENDAR_ORG,
    rosters: [makeApprovedRoster(emp.id, 'b1', monthStr, cycleDates)],
    shifts,
    requests,
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-01' });
  const timeline = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    todayStr: '2026-12-01'
  });

  const display = buildFixedPayslipDisplayData(summary, timeline);
  assert.equal(display.isFixedSalary, true);
  assert.equal(display.wageMeta.label, 'راتب ثابت — المنطق 2 (أجر اليوم بالبصمة)');
  assert.equal(display.rejectedDeficitRows.length, 1);
  assert.equal(display.rejectedDeficitRows[0].date, '2026-11-02');
  assert.equal(display.rejectedDeficitRows[0].reason, FIXED_HOURS_DEFICIT_REJECTION_TEXT);
  assert.equal(display.rejectedDeficitRows[0].reason, 'لم يتم قضاء عدد الساعات المعتمدة لك');
  assert.equal(display.rejectedDeficitRows[0].deductionAmount, 200);

  assert.equal(display.pendingDeficitRows.length, 1);
  assert.equal(display.pendingDeficitRows[0].date, '2026-11-03');
  assert.equal(display.logic2DeficitRows.length, 2);

  assert.equal(display.unpaidLeaveRows.length, 1);
  assert.equal(display.unpaidLeaveRows[0].date, '2026-11-04');
  assert.equal(display.summaryMetrics.unpaidLeaveDeduction, 200);
});

test('buildFixedPayslipDisplayData extracts Logic 3 strict arrival/exit breakdown + stacked tiered fines, and passes through cleanly for monthly_hourly', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const empL3 = {
    id: 'emp_l3_vm',
    code: 'L3VM',
    name: 'د. كريم محمد',
    branchId: 'b1',
    salary: 6240, // daily = 240, hourly = 30, minute = 0.5
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 0,
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6240,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: true
    }
  };

  const shifts = workDates.map((d, idx) => {
    if (d === '2026-11-02') {
      // 30m late (> 15m grace -> 30m * 0.5 = 15 EGP) + 20m early exit (20m * 0.5 = 10 EGP) -> 25 EGP strict + tiered fine
      return { id: `sh3_${idx}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:30', timeOut: '16:40' };
    }
    return { id: `sh3_${idx}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' };
  });

  const latePenaltyPolicy = {
    enabled: true,
    resetScope: 'payroll_cycle',
    tiers: [
      {
        id: 't1',
        minMinutes: 16,
        maxMinutes: 60,
        penalties: [
          { occurrence: 1, action: 'deduction', label: 'خصم 15 د', deductionMinutes: 15, isDefaultBeyond: true }
        ]
      }
    ]
  };

  const stateL3 = {
    employees: [empL3],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    orgSettings: {
      ...CALENDAR_ORG,
      latePenaltyPolicy
    },
    latePenaltyPolicy,
    rosters: [makeApprovedRoster(empL3.id, 'b1', monthStr, cycleDates)],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [
      {
        id: 'late_inc_l3_1',
        employeeId: empL3.id,
        branchId: 'b1',
        date: '2026-11-02',
        lateMinutes: 30,
        deductionMinutes: 15,
        penaltyAmount: 7.5,
        status: 'approved',
        tierName: 'تأخير 16-60 د',
        occurrenceNumber: 1
      }
    ]
  };

  const summaryL3 = computeEmployeeSummaryPure(empL3.id, stateL3, { monthStr, todayStr: '2026-12-01' });
  const timelineL3 = buildEmployeeMonthTimeline({
    emp: empL3,
    month: monthStr,
    state: stateL3,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    todayStr: '2026-12-01'
  });

  const displayL3 = buildFixedPayslipDisplayData(summaryL3, timelineL3);
  assert.equal(displayL3.isFixedSalary, true);
  assert.equal(displayL3.wageMeta.label, 'راتب ثابت — المنطق 3 (الساعات الفعلية والسماح)');
  assert.equal(displayL3.logic3StrictRows.length, 1);
  const row = displayL3.logic3StrictRows[0];
  assert.equal(row.date, '2026-11-02');
  assert.equal(row.scheduledStart, '09:00');
  assert.equal(row.timeIn, '09:30');
  assert.equal(row.strictLateMinutes, 30);
  assert.equal(row.lateDeductionAmount, 15);
  assert.equal(row.scheduledEnd, '17:00');
  assert.equal(row.timeOut, '16:40');
  assert.equal(row.strictEarlyMinutes, 20);
  assert.equal(row.earlyDeductionAmount, 10);
  assert.equal(row.strictTimeDeduction, 25);

  // monthly_hourly passthrough
  const mhDisplay = buildFixedPayslipDisplayData({
    wageMode: 'monthly_hourly',
    fixedLogicType: null,
    hours: 208,
    baseEarnings: 5200
  }, { rows: [] });
  assert.equal(mhDisplay.isFixedSalary, false);
  assert.equal(mhDisplay.isMonthlyHourly, true);
  assert.equal(mhDisplay.wageMeta.label, 'نظام الساعة الشهرية');
  assert.deepEqual(mhDisplay.logic2DeficitRows, []);
  assert.deepEqual(mhDisplay.logic3StrictRows, []);
  assert.deepEqual(mhDisplay.fixedDeductionItems, []);
});

test('buildFixedHoursRequestCardViewModel formats scheduled, required, actual, deficit hours and dailyRateSnapshot', () => {
  const vm = buildFixedHoursRequestCardViewModel({
    id: 'req_fdh_emp1_2026-12-02',
    type: 'fixed_day_hours_approval',
    date: '2026-12-02',
    scheduledHours: 8,
    requiredHours: 6,
    actualWorkedHours: 4.5,
    deficitHours: 1.5,
    dailyRateSnapshot: 200,
    thresholdMode: 'percentage',
    thresholdValue: 75,
    status: 'pending'
  });

  assert.equal(vm.scheduledHours, 8);
  assert.equal(vm.requiredHours, 6);
  assert.equal(vm.actualWorkedHours, 4.5);
  assert.equal(vm.deficitHours, 1.5);
  assert.equal(vm.dailyRateSnapshot, 200);
  assert.equal(vm.hasDailyRateSnapshot, true);
  assert.equal(vm.scheduledHoursLabel, '8 س');
  assert.equal(vm.requiredHoursLabel, '6 س');
  assert.equal(vm.actualWorkedHoursLabel, '4.5 س');
  assert.equal(vm.deficitHoursLabel, '1.5 س');
  assert.ok(vm.dailyRateImpactLabel.includes('200'));
  assert.equal(vm.isPending, true);

  // Derives dailyRateSnapshot from employee fixedSalaryConfig when omitted on request
  const vmDerived = buildFixedHoursRequestCardViewModel(
    {
      id: 'req_fdh_emp2_2026-12-02',
      type: 'fixed_day_hours_approval',
      date: '2026-12-02',
      scheduledHours: 8,
      requiredHours: 7,
      actualWorkedHours: 5,
      status: 'rejected'
    },
    {
      id: 'emp2',
      wageMode: 'fixed_salary',
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        logicType: 'fixed_punch_day'
      }
    }
  );
  assert.equal(vmDerived.deficitHours, 2);
  assert.equal(vmDerived.dailyRateSnapshot, 200);
  assert.equal(vmDerived.isRejected, true);
  assert.ok(vmDerived.decisionImpactText.includes('لم يتم قضاء عدد الساعات المعتمدة لك'));
});

test('generateOfficialPayslipHTML renders fixed_salary Logic 2 rejected deficit message even with noMonthlySchedule, Logic 3 strict breakdown, and keeps monthly_hourly intact', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const empL2Flex = {
    id: 'emp_l2_flex',
    code: 'L2FX',
    name: 'د. حازم علي',
    branchId: 'b1',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 0,
    noMonthlySchedule: true,
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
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

  // Misses 1 workday (2026-11-04) + short shift on 2026-11-02 (rejected)
  const shifts = workDates
    .filter((d) => d !== '2026-11-04')
    .map((d, idx) => (d === '2026-11-02'
      ? { id: `fx_${idx}`, employeeId: empL2Flex.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '13:00' }
      : { id: `fx_${idx}`, employeeId: empL2Flex.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' }));

  const state = {
    employees: [empL2Flex],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    orgSettings: CALENDAR_ORG,
    rosters: [],
    shifts,
    requests: [
      {
        id: `req_fdh_${empL2Flex.id}_2026-11-02`,
        type: 'fixed_day_hours_approval',
        employeeId: empL2Flex.id,
        date: '2026-11-02',
        status: 'rejected',
        adminRejected: true
      }
    ],
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const summary = computeEmployeeSummaryPure(empL2Flex.id, state, { monthStr, todayStr: '2026-12-01' });
  const html = generateOfficialPayslipHTML({
    emp: empL2Flex,
    month: monthStr,
    shifts,
    adjustments: [],
    branches: state.branches,
    orgSettings: CALENDAR_ORG,
    summary,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    fullMonthLabel: 'نوفمبر 2026',
    state
  });

  assert.ok(html.includes('راتب ثابت — المنطق 2 (أجر اليوم بالبصمة)'), 'Payslip HTML must display Logic 2 mode label');
  assert.ok(html.includes('لم يتم قضاء عدد الساعات المعتمدة لك'), 'Payslip HTML must include exact Logic 2 rejection message');
  // Absence deduction (200) must NOT be zeroed out by noMonthlySchedule for fixed_salary
  assert.ok(summary.absenceDeduction > 0);
  assert.ok(html.includes('200'), 'Payslip HTML must render fixed_salary absence/deficit deduction even when noMonthlySchedule is true');

  // Monthly hourly intact check
  const empMh = {
    id: 'emp_mh_1',
    code: 'MH1',
    name: 'أحمد سمير',
    branchId: 'b1',
    salary: 260,
    workHoursPerDay: 8,
    workDaysPerMonth: 26
  };
  const mhHtml = generateOfficialPayslipHTML({
    emp: empMh,
    month: monthStr,
    shifts: [{ id: 'm1', employeeId: 'emp_mh_1', branchId: 'b1', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00', hours: 8 }],
    adjustments: [],
    branches: state.branches,
    orgSettings: CALENDAR_ORG,
    summary: { wageMode: 'monthly_hourly', hours: 8, rate: 10, dailyRate: 80, baseEarnings: 80, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 80, perBranch: {} },
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    fullMonthLabel: 'نوفمبر 2026',
    state: { employees: [empMh], branches: state.branches, orgSettings: CALENDAR_ORG, shifts: [], requests: [] }
  });
  assert.ok(mhHtml.includes('نظام الساعة الشهرية'), 'Payslip HTML must display monthly_hourly label');
  assert.ok(!mhHtml.includes('لم يتم قضاء عدد الساعات المعتمدة لك'));
});

test('Logic 3 + enableLatePenaltyPolicy displays tiered-only totals in Tiered Late Penalties header/minutes without double-counting strict minutes', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5);
  const empL3 = {
    id: 'emp_l3_stack',
    code: 'L3ST',
    name: 'د. طارق نبيل',
    branchId: 'b1',
    salary: 6240, // daily=240, hourly=30, minute=0.5
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 0,
    weeklyRestDays: ['الجمعة'],
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6240,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: true
    }
  };

  const shifts = workDates.map((d, idx) => (d === '2026-11-02'
    ? { id: `st_${idx}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:30', timeOut: '16:40' }
    : { id: `st_${idx}`, employeeId: empL3.id, branchId: 'b1', date: d, timeIn: '09:00', timeOut: '17:00' }));

  const latePenaltyPolicy = {
    enabled: true,
    resetScope: 'payroll_cycle',
    tiers: [
      {
        id: 't1',
        minMinutes: 16,
        maxMinutes: 60,
        penalties: [
          { occurrence: 1, action: 'deduction', label: 'خصم 15 د', deductionMinutes: 15, isDefaultBeyond: true }
        ]
      }
    ]
  };

  const stateL3 = {
    employees: [empL3],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    orgSettings: {
      ...CALENDAR_ORG,
      latePenaltyPolicy
    },
    latePenaltyPolicy,
    rosters: [makeApprovedRoster(empL3.id, 'b1', monthStr, cycleDates)],
    shifts,
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [
      {
        id: 'late_inc_stack_1',
        employeeId: empL3.id,
        branchId: 'b1',
        date: '2026-11-02',
        lateMinutes: 30,
        deductionMinutes: 15,
        penaltyAmount: 7.5,
        status: 'approved',
        tierName: 'تأخير 16-60 د',
        occurrenceNumber: 1
      }
    ]
  };

  const summaryL3 = computeEmployeeSummaryPure(empL3.id, stateL3, { monthStr, todayStr: '2026-12-01' });
  assert.equal(summaryL3.fixedStrictTimeDeduction, 25);
  assert.equal(summaryL3.fixedStrictLateMinutes, 30);
  assert.equal(summaryL3.fixedStrictEarlyMinutes, 20);
  assert.equal(summaryL3.tieredLateDeduction, 7.5);
  assert.equal(summaryL3.lateDeduction, 32.5);
  assert.equal(summaryL3.lateDeductionMinutes, 65);

  const tieredOnly = resolveTieredLateDisplayTotals(summaryL3, summaryL3.lateIncidentsList);
  assert.equal(tieredOnly.amount, 7.5);
  assert.equal(tieredOnly.minutes, 15);

  const html = generateOfficialPayslipHTML({
    emp: empL3,
    month: monthStr,
    shifts,
    adjustments: [],
    branches: stateL3.branches,
    orgSettings: stateL3.orgSettings,
    summary: summaryL3,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    fullMonthLabel: 'نوفمبر 2026',
    state: stateL3
  });

  // Tiered Late Penalties table header MUST display tiered-only total (7.50 ج.م, 15 دقيقة), NOT combined 32.50 / 65
  assert.ok(html.includes('إجمالي الخصم اللائحي: -7.50 ج.م (15 دقيقة)'), 'Tiered late table header must show tiered-only amount and minutes');
  assert.ok(!html.includes('(65 دقيقة)'), 'Tiered late table header must not leak combined strict+tiered minutes');
  // Summary box must separate strict vs tiered clearly
  assert.ok(html.includes('التزام صارم: <strong>-25.00 ج.م</strong>'));
  assert.ok(html.includes('تأخيرات لائحية: <strong>-7.50 ج.م</strong>'));
});

test('Multi-branch mixed payslip HTML renders fixed_salary branch shift rows with dailyRate + Logic 2 rejection badge while keeping monthly_hourly branch intact', () => {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const empMixed = {
    id: 'emp_mixed_pb',
    code: 'MX1',
    name: 'د. نادر يوسف',
    branchId: 'b_hourly',
    salary: 260, // 10 EGP/hr on hourly branch
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      {
        branchId: 'b_hourly',
        wageMode: 'monthly_hourly',
        salary: 260,
        workHoursPerDay: 8,
        workDaysPerMonth: 26
      },
      {
        branchId: 'b_fixed',
        wageMode: 'fixed_salary',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200, // daily = 200
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          logicType: 'fixed_punch_day',
          requireMinHoursThreshold: true,
          thresholdMode: 'fixed_hours',
          thresholdValue: 6
        }
      }
    ]
  };

  const branches = [
    { id: 'b_hourly', name: 'فرع الساعة' },
    { id: 'b_fixed', name: 'فرع الراتب الثابت' }
  ];

  // Hourly branch: 2026-11-02 (8h = 80 EGP); Fixed branch: 2026-11-03 (4h < 6h rejected -> dailyRate 200 - 200 deficit)
  const shifts = [
    { id: 'sh_hr_1', employeeId: empMixed.id, branchId: 'b_hourly', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00', hours: 8 },
    { id: 'sh_fx_1', employeeId: empMixed.id, branchId: 'b_fixed', date: '2026-11-03', timeIn: '09:00', timeOut: '13:00', hours: 4 }
  ];

  const rosters = [
    {
      id: 'ros_hr',
      employeeId: empMixed.id,
      branchId: 'b_hourly',
      month: monthStr,
      status: 'approved',
      adminApproved: true,
      schedule: {
        '2026-11-02': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b_hourly' },
        '2026-11-03': { type: 'no_shift', isNoShift: true, start: '', end: '', hours: 0, branchId: 'b_hourly' }
      }
    },
    {
      id: 'ros_fx',
      employeeId: empMixed.id,
      branchId: 'b_fixed',
      month: monthStr,
      status: 'approved',
      adminApproved: true,
      schedule: {
        '2026-11-02': { type: 'no_shift', isNoShift: true, start: '', end: '', hours: 0, branchId: 'b_fixed' },
        '2026-11-03': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b_fixed' }
      }
    }
  ];

  const requests = [
    {
      id: `req_fdh_${empMixed.id}_2026-11-03`,
      type: 'fixed_day_hours_approval',
      employeeId: empMixed.id,
      date: '2026-11-03',
      status: 'rejected',
      adminRejected: true
    }
  ];

  const state = {
    employees: [empMixed],
    branches,
    orgSettings: CALENDAR_ORG,
    rosters,
    shifts,
    requests,
    adjustments: [],
    loans: [],
    lateIncidents: []
  };

  const summary = computeEmployeeSummaryPure(empMixed.id, state, { monthStr, todayStr: '2026-11-04' });
  assert.equal(summary.wageMode, 'mixed');

  const multiMeta = resolveMultiBranchFixedShiftDisplay({
    shift: shifts[1],
    branchSummary: summary.perBranch.b_fixed,
    fallbackDailyBreakdown: summary.fixedDailyBreakdown,
    isFirstShiftOnDate: true,
    branchHourlyRate: 25,
    branchDailyRate: 200
  });
  assert.equal(multiMeta.isFixedBranch, true);
  assert.equal(multiMeta.shiftEarnings, 200);
  assert.equal(multiMeta.hoursDeficitStatus, 'rejected');
  assert.equal(multiMeta.hoursDeficitDeduction, 200);

  const html = generateOfficialPayslipHTML({
    emp: empMixed,
    month: monthStr,
    shifts,
    adjustments: [],
    branches,
    orgSettings: CALENDAR_ORG,
    summary,
    startCutoff: '2026-11-01',
    endCutoff: '2026-11-30',
    fullMonthLabel: 'نوفمبر 2026',
    state
  });

  // Hourly branch shift row remains 8h * 10 = 80.00 ج.م
  assert.ok(html.includes('80.00 ج.م'), 'Hourly branch shift row must remain 80.00 ج.م');
  // Fixed branch shift row uses dailyRate (200.00 ج.م) instead of 4 * 25 (100.00 ج.م) and renders rejection badge + deficit note
  assert.ok(html.includes('200.00 ج.م'), 'Fixed branch shift row must show 200.00 ج.م dailyRate');
  assert.ok(html.includes('لم يتم قضاء عدد الساعات المعتمدة لك'), 'Multi-branch fixed shift row must render exact Logic 2 rejection badge');
  assert.ok(html.includes('-200.00 ج.م (نقص ساعات)'), 'Multi-branch fixed shift row must show deficit deduction note');
});
