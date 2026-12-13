import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEffectiveBranchHireDate } from '../src/utils/wagePolicyHelper.js';
import { resolveEffectiveBranchHireDateServer } from '../server/fixed-salary-helpers.js';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';
import { reconcileEmployeeScheduleOrPunchChange } from '../src/utils/latePenaltyEngine.js';
import { buildSalaryPreviewCardsModel, buildFixedPayslipDisplayData } from '../src/utils/fixedPayslipViewModel.js';
import { generateOfficialPayslipHTML } from '../src/utils/printHelper.js';
import { mutateLeaveRequestAttributes } from '../src/utils/leaveMutationEngine.js';
import { mergeRosters } from '../src/utils/stateMerger.js';
import {
  getEmployeeDaySchedule,
  getResolvedEmployeeRoster,
  splitUnifiedRosterForBranches,
  sanitizeRosterSchedulePreHire,
  sanitizeBranchRosterSchedule,
  mergeBranchDayShiftIntoUnifiedEntry,
  inspectMultiBranchRosterIsolation,
  buildIsolatedBranchRostersForEmployee
} from '../src/utils/rosterEngine.js';
import {
  markRosterMutationStarted,
  markRosterMutationSettled,
  mergeIncomingRostersSafely,
  mergeIncomingEmployeesSafely
} from '../src/utils/rosterMutationFence.js';
import {
  buildAuthoritativeEmployeeSnapshotPayroll,
  getEmployeeDayScheduleServer
} from '../server/employee-payroll-snapshot.js';

const ORG_SETTINGS_21_20 = {
  payrollStartDay: 21,
  payrollEndDay: 20,
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

function buildDates(startStr, endStr) {
  const out = [];
  const c = new Date(`${startStr}T12:00:00Z`);
  const e = new Date(`${endStr}T12:00:00Z`);
  while (c <= e) {
    out.push(c.toISOString().slice(0, 10));
    c.setUTCDate(c.getUTCDate() + 1);
  }
  return out;
}

test('1. Logic 1 (fixed_full) Elapsed Calendar Pro-Rata: counts all 19/30 days (4433.33 EGP) across FE, BE, and A4 timeline even with rest days, cross-branch Fridays, unpaid leaves (when disabled), and stale isPreHire stamps', () => {
  const monthStr = '2026-12';
  const cycleDates = buildDates('2026-11-21', '2026-12-20'); // 30 days
  const branches = [
    { id: 'b_qanah', name: 'صيدليه سعيد بكري - قناه السويس' },
    { id: 'b_admin', name: 'اداره' }
  ];

  const emp = {
    id: 'emp_102_test',
    code: '102',
    name: 'صبري test',
    branchId: 'b_qanah',
    hireDate: '2026-09-11',
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      {
        branchId: 'b_qanah',
        branchName: 'صيدليه سعيد بكري - قناه السويس',
        hireDate: '2026-09-11',
        wageMode: 'monthly_hourly',
        salary: '875',
        workHoursPerDay: 9,
        workDaysPerMonth: 26,
        breakHours: 0
      },
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        hireDate: '2026-11-20',
        wageMode: 'fixed_salary',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          monthlyBaseSalary: 7000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          countLeavesInFixedFull: false,
          enableLatePenaltyPolicy: false,
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  };

  // Deliberately pollute Nov 21..30 with stale isPreHire (2026-12-01), Dec 1..2 as Off, Dec 5..9 as other_branch in admin roster!
  const adminSchedule = {};
  const qanahSchedule = {};
  for (const d of cycleDates) {
    qanahSchedule[d] = {
      type: 'shift',
      isOff: false,
      start: '00:00',
      end: '09:00',
      hours: 9,
      branchId: 'b_qanah',
      shifts: [{ id: `q_${d}`, branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }]
    };
    if (d <= '2026-11-30') {
      adminSchedule[d] = {
        type: 'off',
        isOff: true,
        isPreHire: true,
        label: 'خارج نطاق التعاقد (تاريخ التعيين: 2026-12-01)',
        branchId: 'b_admin',
        hours: 0,
        shifts: []
      };
    } else if (d === '2026-12-01' || d === '2026-12-02' || d === '2026-12-04') {
      adminSchedule[d] = { type: 'off', isOff: true, branchId: 'b_admin', hours: 0, shifts: [] };
    } else {
      adminSchedule[d] = {
        type: 'shift',
        isOff: false,
        start: '08:00',
        end: '16:00',
        hours: 8,
        branchId: 'b_admin',
        shifts: [{ id: `a_${d}`, branchId: 'b_admin', start: '08:00', end: '16:00', hours: 8 }]
      };
    }
  }

  const state = {
    branches,
    orgSettings: ORG_SETTINGS_21_20,
    employees: [emp],
    rosters: [
      { id: 'r_q', employeeId: emp.id, employeeCode: emp.code, branchId: 'b_qanah', month: monthStr, status: 'approved', adminApproved: true, schedule: qanahSchedule },
      { id: 'r_a', employeeId: emp.id, employeeCode: emp.code, branchId: 'b_admin', month: monthStr, status: 'approved', adminApproved: true, schedule: adminSchedule }
    ],
    shifts: [
      { id: 'sh_1', employeeId: emp.id, branchId: 'b_qanah', date: '2026-11-27', timeIn: '00:25', timeOut: '09:17' },
      { id: 'sh_2', employeeId: emp.id, branchId: 'b_qanah', date: '2026-12-04', timeIn: '00:15', timeOut: '09:05' }
    ],
    leaveRequests: [
      { id: 'lv_u', employeeId: emp.id, branchId: 'b_admin', startDate: '2026-12-06', endDate: '2026-12-06', leaveType: 'unpaid', status: 'approved', adminApproved: true }
    ],
    requests: [],
    adjustments: [],
    loans: [],
    secondments: [],
    lateIncidents: []
  };

  const fe = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-09' });
  const be = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-09' }).authoritativePayrollSummary;

  assert.equal(fe.perBranch.b_admin.accomplishedWorkDaysCount, 19);
  assert.equal(fe.perBranch.b_admin.cycleTotalDaysCount, 30);
  assert.equal(fe.perBranch.b_admin.baseEarnings, 4433.33);
  assert.equal(fe.perBranch.b_admin.unpaidLeaveDeduction, 0);
  assert.equal(be.perBranch.b_admin.accomplishedWorkDaysCount, 19);
  assert.equal(be.perBranch.b_admin.baseEarnings, 4433.33);
  assert.equal(be.netSalary, fe.netSalary);

  // Scoped A4 timeline for b_admin must NEVER show pre_hire for Nov 21..30 and must credit all 19 days
  const tl = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    selectedBranchId: 'b_admin',
    todayStr: '2026-12-09'
  });
  const elapsedRows = tl.rows.filter((r) => r.date <= '2026-12-09');
  assert.equal(elapsedRows.filter((r) => r.type === 'pre_hire').length, 0);
  assert.equal(elapsedRows.filter((r) => r.type === 'rest').length, 0);
  assert.equal(elapsedRows.filter((r) => r.type === 'full_salary_day').length, 18); // + 1 unpaid leave paid as Logic 1 = 19 total!
  assert.equal(elapsedRows.filter((r) => r.type === 'leave').length, 1);
  const sumElapsedEarnings = Math.round(elapsedRows.reduce((acc, r) => acc + (r.earnings || 0), 0) * 100) / 100;
  // 19 * 233.33 = 4433.27 due to daily 2-dec rounding while summary uses exact (7000 * 19 / 30 = 4433.33)
  assert.ok(Math.abs(sumElapsedEarnings - 4433.33) <= 0.1, `Expected ~4433.33 across 19 rows, got ${sumElapsedEarnings}`);
});

test('2. Strict Per-Branch Hire Date Isolation: explicit bd.hireDate never leaks across branches or gets overridden by global/other-branch hireDate', () => {
  const emp = {
    id: 'emp_iso_hire',
    code: 'IH1',
    branchId: 'b_old',
    hireDate: '2026-12-01', // Global mistakenly set newer than old branch!
    branchesDetails: [
      { branchId: 'b_old', branchName: 'الفرع القديم', hireDate: '2026-09-11' },
      { branchId: 'b_new', branchName: 'الفرع الجديد', hireDate: '2026-12-05' }
    ]
  };

  assert.equal(resolveEffectiveBranchHireDate(emp, 'b_old'), '2026-09-11');
  assert.equal(resolveEffectiveBranchHireDate(emp, 'b_new'), '2026-12-05');
  assert.equal(resolveEffectiveBranchHireDate(emp, null), '2026-09-11');
  assert.equal(resolveEffectiveBranchHireDateServer(emp, 'b_old'), '2026-09-11');
  assert.equal(resolveEffectiveBranchHireDateServer(emp, 'b_new'), '2026-12-05');
  assert.equal(resolveEffectiveBranchHireDateServer(emp, null), '2026-09-11');

  // splitUnifiedRosterForBranches must NOT copy blind isPreHire from one branch into another
  const unified = {
    '2026-11-25': {
      type: 'shift',
      isOff: false,
      isPreHire: true,
      label: 'خارج نطاق التعاقد (تاريخ التعيين: 2026-12-05)',
      shifts: [{ id: 's1', branchId: 'b_old', start: '09:00', end: '17:00', hours: 8 }]
    }
  };
  const splits = splitUnifiedRosterForBranches(unified, emp, [
    { id: 'b_old', name: 'الفرع القديم' },
    { id: 'b_new', name: 'الفرع الجديد' }
  ]);
  const oldCell = splits.find((s) => s.branchId === 'b_old').schedule['2026-11-25'];
  const newCell = splits.find((s) => s.branchId === 'b_new').schedule['2026-11-25'];
  assert.equal(oldCell.isPreHire, undefined);
  assert.equal(oldCell.type, 'shift');
  assert.equal(oldCell.start, '09:00');
  assert.equal(newCell.isPreHire, true);
  assert.equal(newCell.isOff, true);

  // sanitizeRosterSchedulePreHire removes obsolete pre-hire marks cleanly
  const cleaned = sanitizeRosterSchedulePreHire(
    { '2026-11-25': { type: 'off', isOff: true, isPreHire: true, label: 'خارج نطاق التعاقد (2026-12-01)', shifts: [] } },
    '2026-11-20'
  );
  assert.equal(cleaned['2026-11-25'].isPreHire, undefined);
  assert.equal(cleaned['2026-11-25'].label, '');
});

test('3. Strict Per-Branch Roster Isolation: unscheduled branch B NEVER inherits branch A shifts, rest days, or emp.roster.schedule (FE === BE), and newer _b_* beats stale _unified', () => {
  const monthStr = '2026-12';
  const emp = {
    id: 'emp_iso_ros',
    code: 'IR1',
    branchId: 'b_a',
    hireDate: '2026-09-11',
    roster: {
      schedule: {
        '2026-12-01': { type: 'shift', start: '09:00', end: '17:00', branchId: 'b_a' },
        '2026-12-02': { type: 'off', isOff: true, branchId: 'b_a' }
      }
    },
    branchesDetails: [
      { branchId: 'b_a', branchName: 'فرع أ', hireDate: '2026-09-11' },
      { branchId: 'b_b', branchName: 'فرع ب', hireDate: '2026-09-11' }
    ]
  };

  const stateOnlyA = {
    branches: [{ id: 'b_a', name: 'فرع أ' }, { id: 'b_b', name: 'فرع ب' }],
    orgSettings: ORG_SETTINGS_21_20,
    employees: [emp],
    rosters: [
      {
        id: 'roster_a',
        employeeId: emp.id,
        branchId: 'b_a',
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        schedule: {
          '2026-12-01': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b_a' },
          '2026-12-02': { type: 'off', isOff: true, branchId: 'b_a' }
        }
      },
      // Legacy unified or general without any shifts for b_b
      {
        id: `roster_${emp.id}_${monthStr}_unified`,
        isUnifiedMaster: true,
        isMultiBranch: true,
        employeeId: emp.id,
        branchId: 'b_a',
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        updatedAt: '2026-12-01T10:00:00.000Z',
        schedule: {
          '2026-12-01': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b_a', shifts: [{ id: 'sa1', branchId: 'b_a', start: '09:00', end: '17:00', hours: 8 }] },
          '2026-12-02': { type: 'off', isOff: true, branchId: 'b_a' }
        }
      }
    ],
    requests: [],
    secondments: []
  };

  // Branch B has NO schedule -> MUST return null on client and server (never inherits b_a shift or off day!)
  assert.equal(getEmployeeDaySchedule(emp.id, '2026-12-01', stateOnlyA, 'b_b'), null);
  assert.equal(getEmployeeDaySchedule(emp.id, '2026-12-02', stateOnlyA, 'b_b'), null);
  assert.equal(getEmployeeDayScheduleServer(emp, '2026-12-01', stateOnlyA, 'b_b'), null);
  assert.equal(getEmployeeDayScheduleServer(emp, '2026-12-02', stateOnlyA, 'b_b'), null);

  // When branch B gets an independent newer sub-roster _b_b_b, unified lookup merges it instead of being shadowed by stale _unified
  const stateWithNewerB = {
    ...stateOnlyA,
    rosters: [
      ...stateOnlyA.rosters,
      {
        id: `roster_${emp.id}_${monthStr}_b_b_b`,
        employeeId: emp.id,
        branchId: 'b_b',
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        updatedAt: '2026-12-05T12:00:00.000Z',
        schedule: {
          '2026-12-02': { type: 'shift', start: '14:00', end: '22:00', hours: 8, branchId: 'b_b', shifts: [{ id: 'sb2', branchId: 'b_b', start: '14:00', end: '22:00', hours: 8 }] }
        }
      }
    ]
  };
  const unifiedResolved = getResolvedEmployeeRoster(emp, null, monthStr, stateWithNewerB);
  assert.equal(unifiedResolved.schedule['2026-12-02'].start, '14:00');
  assert.equal(unifiedResolved.schedule['2026-12-02'].branchId, 'b_b');
});

test('4. Strict per-branch leave isolation: branch-specific unpaid leave on b_qanah never leaks into fixed_full b_admin, while explicit all-branches applies cleanly (FE === BE)', () => {
  const monthStr = '2026-12';
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس', branchCode: '01' },
    { id: 'b_admin', name: 'اداره', branchCode: '03' }
  ];

  const mkEmp = (countLeavesInFixedFull) => ({
    id: 'emp_sabry_lv',
    code: '102',
    name: 'صبري',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    wageMode: 'monthly_hourly',
    salary: '875',
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 0,
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', wageMode: 'monthly_hourly', hireDate: '2026-09-11', salary: '875', workHours: 8, workDays: 26, breakHours: 0 },
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        wageMode: 'fixed_salary',
        hireDate: '2026-11-20',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          monthlyBaseSalary: 7000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          countLeavesInFixedFull,
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  });

  const mkState = (countLeavesInFixedFull, leaveOverride = {}) => {
    const emp = mkEmp(countLeavesInFixedFull);
    return {
      orgSettings: ORG_SETTINGS_21_20,
      branches,
      employees: [emp],
      rosters: [],
      shifts: [
        { id: 's_q_1', employeeId: emp.id, employeeCode: '102', branchId: 'b_qanah', date: '2026-11-21', timeIn: '00:00', timeOut: '08:00', hours: 8, regularHours: 8 }
      ],
      leaveRequests: [
        {
          id: 'lv_dec1',
          employeeId: emp.id,
          employeeCode: '102',
          branchId: 'b_qanah',
          branchName: 'قناه السويس',
          startDate: '2026-12-01',
          endDate: '2026-12-01',
          type: 'unpaid_leave',
          leaveType: 'unpaid',
          isUnpaid: true,
          status: 'approved',
          adminApproved: true,
          ...leaveOverride
        }
      ],
      requests: [],
      adjustments: [],
      loans: [],
      secondments: [],
      lateIncidents: []
    };
  };

  // A. Branch-specific leave on b_qanah (even without explicit isSingleBranchOnly flag): MUST NOT touch b_admin!
  const stIsolated = mkState(true);
  const feIso = computeEmployeeSummaryPure('emp_sabry_lv', stIsolated, { monthStr, todayStr: '2026-12-09' });
  const beIso = buildAuthoritativeEmployeeSnapshotPayroll({ emp: stIsolated.employees[0], settings: stIsolated, monthStr, todayStr: '2026-12-09' }).authoritativePayrollSummary;

  assert.equal(feIso.perBranch.b_admin.unpaidLeaveDaysCount, 0);
  assert.equal(beIso.perBranch.b_admin.unpaidLeaveDaysCount, 0);
  assert.equal(feIso.perBranch.b_admin.unpaidLeaveDeduction, 0);
  assert.equal(beIso.perBranch.b_admin.unpaidLeaveDeduction, 0);
  assert.equal(feIso.perBranch.b_admin.paidWorkDaysCount, 19);
  assert.equal(beIso.perBranch.b_admin.paidWorkDaysCount, 19);
  assert.equal(feIso.perBranch.b_admin.netBaseEarnings, 4433.33);
  assert.equal(beIso.perBranch.b_admin.netBaseEarnings, 4433.33);
  assert.equal(feIso.perBranch.b_qanah.unpaidLeaveDaysCount, 1);
  assert.equal(beIso.perBranch.b_qanah.unpaidLeaveDaysCount, 1);
  assert.equal(feIso.netSalary, beIso.netSalary);

  const cardsIso = buildSalaryPreviewCardsModel(feIso, stIsolated.employees[0], branches, monthStr);
  const adminCardIso = cardsIso.branchesCards.find((c) => c.branchId === 'b_admin');
  assert.equal(adminCardIso.unpaidLeaveDaysCount, 0);
  assert.equal(adminCardIso.unpaidLeaveDeduction, 0);
  assert.equal(adminCardIso.paidWorkDaysCount, 19);
  assert.equal(adminCardIso.netBaseEarnings, 4433.33);

  // Per-branch A4 Payslip HTML for b_admin must show 4433.33 with ZERO unpaid deduction from b_qanah!
  const adminSummaryOnly = computeEmployeeSummaryPure('emp_sabry_lv', stIsolated, { monthStr, targetBranchId: 'b_admin', todayStr: '2026-12-09' });
  const adminHtml = generateOfficialPayslipHTML({
    emp: stIsolated.employees[0],
    summary: adminSummaryOnly,
    shifts: [],
    latePenaltyItems: [],
    adjustmentsList: [],
    month: monthStr,
    state: stIsolated,
    selectedBranchId: 'b_admin',
    selectedBranchName: 'اداره',
    branches,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20'
  });
  assert.doesNotMatch(adminHtml, /-269\.23/);
  assert.match(adminHtml, /4,?433\.33/);

  // B. Explicit all-branches leave (branchId: 'all', leaveScope: 'all_branches') with countLeavesInFixedFull: true
  const stAllOn = mkState(true, { branchId: 'all', branchName: 'كافة الفروع', leaveScope: 'all_branches' });
  const feOn = computeEmployeeSummaryPure('emp_sabry_lv', stAllOn, { monthStr, todayStr: '2026-12-09' });
  const beOn = buildAuthoritativeEmployeeSnapshotPayroll({ emp: stAllOn.employees[0], settings: stAllOn, monthStr, todayStr: '2026-12-09' }).authoritativePayrollSummary;

  assert.equal(feOn.unpaidLeaveDaysCount, 1);
  assert.equal(beOn.unpaidLeaveDaysCount, 1);
  assert.equal(feOn.perBranch.b_admin.unpaidLeaveDaysCount, 1);
  assert.equal(beOn.perBranch.b_admin.unpaidLeaveDaysCount, 1);
  assert.equal(feOn.perBranch.b_admin.unpaidLeaveDeduction, 269.23);
  assert.equal(beOn.perBranch.b_admin.unpaidLeaveDeduction, 269.23);
  assert.equal(feOn.perBranch.b_admin.paidWorkDaysCount, 18);
  assert.equal(beOn.perBranch.b_admin.paidWorkDaysCount, 18);
  assert.equal(feOn.perBranch.b_admin.netBaseEarnings, 4164.1);
  assert.equal(beOn.perBranch.b_admin.netBaseEarnings, 4164.1);
  assert.equal(feOn.netSalary, beOn.netSalary);

  // C. Explicit all-branches leave with countLeavesInFixedFull === false (صرف كامل بدون خصم إجازات)
  const stAllOff = mkState(false, { branchId: 'all', branchName: 'كافة الفروع', leaveScope: 'all_branches' });
  const feOff = computeEmployeeSummaryPure('emp_sabry_lv', stAllOff, { monthStr, todayStr: '2026-12-09' });
  const beOff = buildAuthoritativeEmployeeSnapshotPayroll({ emp: stAllOff.employees[0], settings: stAllOff, monthStr, todayStr: '2026-12-09' }).authoritativePayrollSummary;

  assert.equal(feOff.unpaidLeaveDaysCount, 0);
  assert.equal(beOff.unpaidLeaveDaysCount, 0);
  assert.equal(feOff.perBranch.b_admin.unpaidLeaveDeduction, 0);
  assert.equal(beOff.perBranch.b_admin.unpaidLeaveDeduction, 0);
  assert.equal(feOff.perBranch.b_admin.paidWorkDaysCount, 19);
  assert.equal(beOff.perBranch.b_admin.paidWorkDaysCount, 19);
  assert.equal(feOff.perBranch.b_admin.netBaseEarnings, 4433.33);
  assert.equal(beOff.perBranch.b_admin.netBaseEarnings, 4433.33);

  const cardsOff = buildSalaryPreviewCardsModel(feOff, stAllOff.employees[0], branches, monthStr);
  const adminCardOff = cardsOff.branchesCards.find((c) => c.branchId === 'b_admin');
  assert.equal(adminCardOff.countLeavesInFixedFull, false);
  assert.equal(adminCardOff.paidWorkDaysCount, 19);
  assert.equal(adminCardOff.unpaidLeaveDeduction, 0);
  assert.ok(adminCardOff.logicRuleSummary.includes('عدم خصم'));
});

test('5. Zero-rebound roster mutation fence & mergeBranchDayShiftIntoUnifiedEntry preserve peer branch shifts and block stale echoes', () => {
  const existingUnifiedDay = {
    type: 'shift',
    isOff: false,
    start: '00:00',
    end: '09:00',
    hours: 17,
    branchId: 'b_qanah',
    branchName: 'قناه السويس',
    shifts: [
      { id: 'sq', branchId: 'b_qanah', branchName: 'قناه السويس', start: '00:00', end: '09:00', hours: 9, shiftIndex: 1 },
      { id: 'sa', branchId: 'b_admin', branchName: 'اداره', start: '08:00', end: '16:00', hours: 8, shiftIndex: 2 }
    ]
  };

  // Setting اداره to off on 2026-11-22 MUST preserve قناه السويس 00:00-09:00 inside unified!
  const mergedDay = mergeBranchDayShiftIntoUnifiedEntry(
    existingUnifiedDay,
    'b_admin',
    { type: 'off', isOff: true, start: '', end: '', hours: 0, branchId: 'b_admin', branchName: 'اداره' },
    'اداره'
  );
  assert.equal(mergedDay.type, 'shift');
  assert.equal(mergedDay.isOff, false);
  assert.equal(mergedDay.shifts.length, 1);
  assert.equal(mergedDay.shifts[0].branchId, 'b_qanah');
  assert.equal(mergedDay.shifts[0].start, '00:00');
  assert.equal(mergedDay.hours, 9);

  // Fence blocks stale full-array roster echoes & stale employee schedules
  const newerTs = new Date(Date.now() + 2000).toISOString();
  const olderTs = new Date(Date.now() - 5000).toISOString();
  const localRosters = [
    { id: 'ros_b_admin', employeeId: 'emp_x', branchId: 'b_admin', updatedAt: newerTs, schedule: { '2026-11-22': { type: 'off', isOff: true } } },
    { id: 'ros_b_qanah', employeeId: 'emp_x', branchId: 'b_qanah', updatedAt: olderTs, schedule: { '2026-11-22': { type: 'shift', start: '00:00', end: '09:00' } } }
  ];
  const staleIncomingRosters = [
    { id: 'ros_b_admin', employeeId: 'emp_x', branchId: 'b_admin', updatedAt: olderTs, schedule: { '2026-11-22': { type: 'shift', start: '08:00', end: '16:00' } } }
  ];

  markRosterMutationStarted('emp_x', ['ros_b_admin']);
  const protectedMerged = mergeIncomingRostersSafely(localRosters, staleIncomingRosters);
  assert.equal(protectedMerged.find((r) => r.id === 'ros_b_admin')?.schedule['2026-11-22'].type, 'off');
  assert.ok(protectedMerged.some((r) => r.id === 'ros_b_qanah'), 'Untouched sibling branch roster kept during in-flight fence');

  markRosterMutationSettled('emp_x', ['ros_b_admin']);
  const localEmps = [{ id: 'emp_x', updatedAt: newerTs, branchesDetails: [{ branchId: 'b_admin', schedule: { '2026-11-22': { type: 'off' } } }] }];
  const staleEmps = [{ id: 'emp_x', updatedAt: olderTs, branchesDetails: [{ branchId: 'b_admin', schedule: { '2026-11-22': { type: 'shift' } } }] }];
  const mergedEmps = mergeIncomingEmployeesSafely(localEmps, staleEmps);
  assert.equal(mergedEmps[0].branchesDetails[0].schedule['2026-11-22'].type, 'off');
});

test('6. Official A4 Payslip hides unjustified-absence table on fixed_full branch even with scheduled shifts and zero punches', () => {
  const monthStr = '2026-12';
  const cycleDates = buildDates('2026-11-21', '2026-12-20');
  const schedule = {};
  for (const d of cycleDates) {
    schedule[d] = { type: 'shift', isOff: false, start: '08:00', end: '16:00', hours: 8, branchId: 'b_admin', branchName: 'اداره' };
  }
  const emp = {
    id: 'emp_a4_l1',
    code: '102',
    name: 'صبري',
    branchId: 'b_admin',
    hireDate: '2026-11-20',
    wageMode: 'fixed_salary',
    salary: '7000',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    fixedSalaryConfig: { logicType: 'fixed_full', monthlyBaseSalary: 7000, workDaysPerMonth: 26, workHoursPerDay: 8, countLeavesInFixedFull: false },
    branchesDetails: [
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        hireDate: '2026-11-20',
        wageMode: 'fixed_salary',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: { logicType: 'fixed_full', monthlyBaseSalary: 7000, workDaysPerMonth: 26, workHoursPerDay: 8, countLeavesInFixedFull: false }
      }
    ]
  };
  const branches = [{ id: 'b_admin', name: 'اداره' }];
  const state = {
    employees: [emp],
    branches,
    orgSettings: ORG_SETTINGS_21_20,
    rosters: [{ id: `roster_${emp.id}_${monthStr}_b_b_admin`, employeeId: emp.id, branchId: 'b_admin', month: monthStr, status: 'approved', adminApproved: true, schedule }],
    shifts: [],
    requests: [],
    adjustments: [],
    loans: [],
    lateIncidents: [],
    secondments: []
  };
  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr, todayStr: '2026-12-09', targetBranchId: 'b_admin' });
  const html = generateOfficialPayslipHTML({
    emp,
    month: monthStr,
    shifts: [],
    adjustments: [],
    branches,
    orgSettings: ORG_SETTINGS_21_20,
    summary,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: 'b_admin',
    state,
    printFitMode: 'single_page'
  });
  assert.equal(html.includes('سجل أيام الغياب غير المبرر عن العمل'), false, 'fixed_full A4 payslip must NOT show unjustified absence rows');
});

test('8. Reload Persistence (mergeRosters): strictly newer updatedAt wins regardless of older preserved approvedAt in BOTH directions', () => {
  const olderLocal = [{
    id: 'roster_e1_2026-12_b_b1',
    employeeId: 'e1',
    branchId: 'b1',
    month: '2026-12',
    status: 'approved',
    adminApproved: true,
    approvedAt: '2026-12-09T18:36:06.755Z',
    updatedAt: '2026-12-10T06:00:00.000Z',
    schedule: { '2026-12-01': { type: 'off', isOff: true, branchId: 'b1' } }
  }];
  const newerRemote = [{
    id: 'roster_e1_2026-12_b_b1',
    employeeId: 'e1',
    branchId: 'b1',
    month: '2026-12',
    status: 'approved',
    adminApproved: true,
    approvedAt: '2026-12-09T18:36:06.755Z',
    updatedAt: '2026-12-10T06:41:18.718Z',
    schedule: { '2026-12-01': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b1' } }
  }];

  // Case A: Stale local cache vs newer PostgreSQL server state on F5 reload
  const mergedServerWins = mergeRosters(olderLocal, newerRemote);
  assert.equal(mergedServerWins.length, 1);
  assert.equal(mergedServerWins[0].schedule['2026-12-01'].type, 'shift');
  assert.equal(mergedServerWins[0].schedule['2026-12-01'].start, '08:00');

  // Case B: Newer local optimistic edit vs stale server snapshot
  const mergedLocalWins = mergeRosters(newerRemote, olderLocal);
  assert.equal(mergedLocalWins.length, 1);
  assert.equal(mergedLocalWins[0].schedule['2026-12-01'].type, 'shift');
  assert.equal(mergedLocalWins[0].schedule['2026-12-01'].start, '08:00');
});

test('9. Strict Branch Isolation: sanitizeBranchRosterSchedule strips leaked foreign-branch shifts & dedicated _b_primary beats _unified', () => {
  const emp = {
    id: 'emp_sb',
    code: '102',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', hireDate: '2026-09-11' },
      { branchId: 'b_admin', branchName: 'اداره', hireDate: '2026-11-20' }
    ]
  };
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس' },
    { id: 'b_admin', name: 'اداره' }
  ];
  // Simulate polluted _b_admin roster containing b_qanah shift on 2026-11-21 and dual shifts on 2026-11-28 + foreign preHire
  const pollutedAdminSched = {
    '2026-11-21': {
      type: 'shift',
      start: '00:00',
      end: '09:00',
      hours: 9,
      branchId: 'b_qanah',
      shifts: [{ id: 's1', branchId: 'b_qanah', branchName: 'قناه السويس', start: '00:00', end: '09:00', hours: 9 }]
    },
    '2026-11-28': {
      type: 'shift',
      start: '00:00',
      end: '09:00',
      hours: 17,
      branchId: 'b_qanah',
      shifts: [
        { id: 's1', branchId: 'b_qanah', branchName: 'قناه السويس', start: '00:00', end: '09:00', hours: 9 },
        { id: 's2', branchId: 'b_admin', branchName: 'اداره', start: '08:00', end: '16:00', hours: 8 }
      ]
    },
    '2026-11-29': {
      type: 'shift',
      isPreHire: true,
      start: '08:00',
      end: '16:00',
      branchId: 'b_admin',
      shifts: [{ id: 's3', branchId: 'b_admin', branchName: 'اداره', start: '08:00', end: '16:00', hours: 8 }]
    }
  };
  const cleanAdmin = sanitizeBranchRosterSchedule(pollutedAdminSched, 'b_admin', emp, branches);
  // 11-21 had ONLY b_qanah shift -> becomes other-branch off on اداره
  assert.equal(cleanAdmin['2026-11-21'].isOtherBranchShift, true);
  assert.equal(cleanAdmin['2026-11-21'].isOff, true);
  assert.equal(cleanAdmin['2026-11-21'].shifts.length, 0);
  // 11-28 keeps ONLY b_admin 08:00-16:00, separating b_qanah into otherBranchShifts
  assert.equal(cleanAdmin['2026-11-28'].type, 'shift');
  assert.equal(cleanAdmin['2026-11-28'].branchId, 'b_admin');
  assert.equal(cleanAdmin['2026-11-28'].start, '08:00');
  assert.equal(cleanAdmin['2026-11-28'].shifts.length, 1);
  assert.equal(cleanAdmin['2026-11-28'].otherBranchShifts.length, 1);
  // 11-29 (>= 2026-11-20) strips foreign isPreHire flag
  assert.equal(cleanAdmin['2026-11-29'].isPreHire, undefined);
  assert.equal(cleanAdmin['2026-11-29'].start, '08:00');

  // Dedicated _b_b_qanah ALWAYS outranks _unified even when _unified carries branchId === b_qanah and newer approvedAt
  const state = {
    employees: [emp],
    branches,
    orgSettings: ORG_SETTINGS_21_20,
    rosters: [
      {
        id: `roster_${emp.id}_2026-12_unified`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        isUnifiedMaster: true,
        isMultiBranch: true,
        month: '2026-12',
        status: 'approved',
        adminApproved: true,
        approvedAt: '2026-12-09T20:00:00.000Z',
        updatedAt: '2026-12-09T20:00:00.000Z',
        schedule: {
          '2026-12-01': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', shifts: [{ id: 'u1', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }] }
        }
      },
      {
        id: `roster_${emp.id}_2026-12_b_b_qanah`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        isUnifiedMaster: false,
        isMultiBranch: true,
        month: '2026-12',
        status: 'approved',
        adminApproved: true,
        approvedAt: '2026-12-09T10:00:00.000Z',
        updatedAt: '2026-12-09T10:00:00.000Z',
        schedule: {
          '2026-12-01': { type: 'shift', start: '10:00', end: '18:00', hours: 8, branchId: 'b_qanah', shifts: [{ id: 'b1', branchId: 'b_qanah', start: '10:00', end: '18:00', hours: 8 }] }
        }
      }
    ]
  };
  const resolvedPrimary = getResolvedEmployeeRoster(emp, 'b_qanah', '2026-12', state);
  assert.equal(resolvedPrimary.id, `roster_${emp.id}_2026-12_b_b_qanah`);
  assert.equal(resolvedPrimary.schedule['2026-12-01'].start, '10:00');
});

test('10. Unpaid Leave Display in Section 5 (buildFixedPayslipDisplayData): renders exact date instead of generic 1 day', () => {
  const display = buildFixedPayslipDisplayData({
    wageMode: 'fixed_salary',
    fixedLogicType: 'fixed_full',
    monthlySalary: 7000,
    dailyRate: 269.23,
    unpaidLeaveDaysCount: 1,
    unpaidLeaveDeduction: 269.23,
    fixedDailyBreakdown: {
      '2026-12-01': {
        status: 'unpaid_leave',
        unpaidLeaveDeduction: 269.23
      }
    }
  }, [], { hireDate: '2026-11-20', wageMode: 'fixed_salary' });

  assert.equal(display.fixedDeductionItems.length, 1);
  assert.match(display.fixedDeductionItems[0].date, /2026-12-01/);
  assert.match(display.fixedDeductionItems[0].details, /2026-12-01/);
});

test('11. Per-branch leave isolation in timeline, backend timeline, and leaveMutationEngine', () => {
  const monthStr = '2026-12';
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس', branchCode: '01' },
    { id: 'b_admin', name: 'اداره', branchCode: '03' }
  ];
  const emp = {
    id: 'emp_sabry_tl',
    code: '102',
    name: 'صبري',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    wageMode: 'monthly_hourly',
    salary: '875',
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 0,
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', wageMode: 'monthly_hourly', hireDate: '2026-09-11', salary: '875', workHours: 8, workDays: 26, breakHours: 0 },
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        wageMode: 'fixed_salary',
        hireDate: '2026-11-20',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          monthlyBaseSalary: 7000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          countLeavesInFixedFull: false,
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  };
  const state = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [emp],
    rosters: [
      {
        id: `roster_${emp.id}_2026-12_b_b_qanah`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        schedule: {
          '2026-12-01': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', branchName: 'قناه السويس' }
        }
      }
    ],
    shifts: [],
    leaveRequests: [
      {
        id: 'lv_qanah_only',
        employeeId: emp.id,
        employeeCode: '102',
        branchId: 'b_qanah',
        branchName: 'قناه السويس',
        startDate: '2026-12-01',
        endDate: '2026-12-01',
        type: 'unpaid_leave',
        leaveType: 'unpaid',
        isUnpaid: true,
        status: 'approved',
        adminApproved: true
      }
    ],
    requests: [],
    adjustments: [],
    loans: [],
    secondments: [],
    lateIncidents: []
  };

  // Timeline filtered to b_admin must show Dec 1 as full_salary_day (+233.33), NOT b_qanah's leave!
  const tlAdmin = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    selectedBranchId: 'b_admin'
  });
  const dec1Admin = tlAdmin.rows.find((r) => r.date === '2026-12-01');
  assert.equal(dec1Admin.type, 'full_salary_day');
  assert.equal(tlAdmin.stats.leavesCount, 0);

  // Timeline filtered to b_qanah must show Dec 1 as unpaid leave!
  const tlQanah = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    selectedBranchId: 'b_qanah'
  });
  const dec1Qanah = tlQanah.rows.find((r) => r.date === '2026-12-01');
  assert.equal(dec1Qanah.type, 'leave');
  assert.equal(dec1Qanah.isUnpaid, true);

  // Unfiltered timeline (selectedBranchId: null) must NOT apply b_admin's countLeavesInFixedFull:false waiver to b_qanah's unpaid leave!
  const tlAll = buildEmployeeMonthTimeline({
    emp,
    month: monthStr,
    state,
    startCutoff: '2026-11-21',
    endCutoff: '2026-12-20',
    selectedBranchId: null
  });
  const dec1All = tlAll.rows.find((r) => r.date === '2026-12-01');
  assert.equal(dec1All.type, 'leave');
  assert.equal(dec1All.isUnpaid, true);
  assert.equal(dec1All.earnings, 0);

  const beAll = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-09' });
  const beDec1 = (beAll.authoritativeTimeline?.rows || []).find((r) => r.date === '2026-12-01');
  assert.equal(beDec1.type, 'leave');
  assert.equal(beDec1.isUnpaid, true);
  assert.equal(beDec1.earnings, 0);

  // Mutating leave branch via mutateLeaveRequestAttributes must update isSingleBranchOnly, leaveScope & clear cancelledBranchIds
  const mutRes = mutateLeaveRequestAttributes({
    state: {
      ...state,
      branches,
      leaveRequests: [{ ...state.leaveRequests[0], cancelledBranchIds: ['b_admin'] }]
    },
    targetLeave: state.leaveRequests[0],
    newBranchId: 'b_admin'
  });
  const updatedLv = mutRes.updatedState.leaveRequests.find((r) => r.id === 'lv_qanah_only');
  assert.equal(updatedLv.branchId, 'b_admin');
  assert.equal(updatedLv.isSingleBranchOnly, true);
  assert.equal(updatedLv.leaveScope, 'branch_only');
  assert.deepEqual(updatedLv.cancelledBranchIds, []);
});

test('12. Option A: Per-branch rest-day badge, workHoursEngine, latePenaltyEngine & BE timeline detect Off-day punch at b_qanah even when scheduled at b_admin', () => {
  const monthStr = '2026-12';
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس', branchCode: '01' },
    { id: 'b_admin', name: 'اداره', branchCode: '03' }
  ];
  const emp = {
    id: 'emp_sabry_rest',
    code: '102',
    name: 'صبري',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    wageMode: 'monthly_hourly',
    salary: '875',
    workDaysPerMonth: 26,
    workHoursPerDay: 9,
    breakHours: 0,
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', wageMode: 'monthly_hourly', hireDate: '2026-09-11', salary: '875', workHoursPerDay: 9, workDaysPerMonth: 26, breakHours: 0 },
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        wageMode: 'fixed_salary',
        hireDate: '2026-11-20',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0,
        fixedSalaryConfig: { logicType: 'fixed_full', monthlyBaseSalary: 7000, workDaysPerMonth: 26, workHoursPerDay: 8, countLeavesInFixedFull: true }
      }
    ]
  };
  const unifiedSched = {
    '2026-11-21': {
      type: 'shift', start: '00:00', end: '09:00', hours: 17, branchId: 'b_qanah',
      shifts: [
        { id: 'sq1', branchId: 'b_qanah', branchName: 'قناه السويس', start: '00:00', end: '09:00', hours: 9 },
        { id: 'sa1', branchId: 'b_admin', branchName: 'اداره', start: '08:00', end: '16:00', hours: 8 }
      ]
    },
    '2026-11-23': {
      type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b_admin',
      shifts: [
        { id: 'sa2', branchId: 'b_admin', branchName: 'اداره', start: '08:00', end: '16:00', hours: 8 }
      ]
    }
  };
  const adminSched = {
    '2026-11-21': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b_admin' },
    '2026-11-23': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b_admin' }
  };
  const shiftNov23 = {
    id: 'sh_q_nov23',
    employeeId: emp.id,
    employeeCode: '102',
    branchId: 'b_qanah',
    branchName: 'قناه السويس',
    date: '2026-11-23',
    timeIn: '01:26',
    timeOut: '09:14',
    hours: 7.8,
    status: 'completed'
  };
  const state = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [emp],
    rosters: [
      { id: `roster_${emp.id}_2026-12_unified`, employeeId: emp.id, branchId: 'b_qanah', isUnifiedMaster: true, isMultiBranch: true, month: monthStr, status: 'approved', adminApproved: true, schedule: unifiedSched },
      { id: `roster_${emp.id}_2026-12_b_b_admin`, employeeId: emp.id, branchId: 'b_admin', isUnifiedMaster: false, isMultiBranch: true, month: monthStr, status: 'approved', adminApproved: true, schedule: adminSched }
    ],
    shifts: [shiftNov23],
    requests: [],
    lateIncidents: [],
    leaveRequests: [],
    adjustments: [],
    loans: [],
    secondments: []
  };

  // 1. workHoursEngine detects 0 regularHours & 7.8 overtimeHours (rest-day work!)
  const metrics = calculateShiftMetrics(shiftNov23, state);
  assert.equal(metrics.regularHours, 0);
  assert.equal(metrics.overtimeHours, 7.8);

  // 2. AttendancePunchesModal timeline emits isScheduledOffDay = true & restDayWorkShifts = 1
  const attTimeline = buildCycleAttendanceTimeline(emp, [shiftNov23], state, { selectedMonth: monthStr, filterMode: 'month' });
  const nov23Row = attTimeline.find((r) => r.recordType === 'shift' && r.date === '2026-11-23');
  assert.ok(nov23Row);
  assert.equal(nov23Row.isScheduledOffDay, true);
  assert.equal(nov23Row.isWorkOnOffDay, true);
  assert.equal(attTimeline.counts.restDayWorkShifts, 1);

  // 3. payrollTimelineHelper & Server snapshot agree (isRestDayWork === true & 0 regular / 7.8 ot!)
  const feTimeline = buildEmployeeMonthTimeline({ emp, month: monthStr, state, startCutoff: '2026-11-21', endCutoff: '2026-12-20', selectedBranchId: null });
  const feNov23 = feTimeline.rows.find((r) => r.type === 'shift' && r.date === '2026-11-23');
  assert.equal(feNov23.isRestDayWork, true);
  assert.equal(feTimeline.stats.restDaysWorkCount, 1);

  const beSnap = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: state, monthStr, todayStr: '2026-12-10' });
  const beNov23 = beSnap.authoritativeTimeline.rows.find((r) => r.type === 'shift' && r.date === '2026-11-23');
  assert.equal(beNov23.isRestDayWork, true);
  assert.equal(beSnap.authoritativeTimeline.stats.restDaysWorkCount, 1);

  // 4. latePenaltyEngine does NOT steal b_admin's 08:00-16:00 onto b_qanah's rest day
  const recon = reconcileEmployeeScheduleOrPunchChange({ employeeId: emp.id, changedDates: ['2026-11-23'], state });
  const empIncidents = recon.updatedState.lateIncidents.filter((i) => i.employeeId === emp.id && i.status !== 'cancelled');
  assert.equal(empIncidents.length, 0);
  const reconciledShift = recon.updatedState.shifts.find((s) => s.id === 'sh_q_nov23');
  assert.equal(reconciledShift.regularHours, 0);
  assert.equal(reconciledShift.overtimeHours, 7.8);
});

test('13. Logic 1 (fixed_full) Option 1: countLeavesInFixedFull=true links branch roster (Off days paid & immune to unpaid double-deduction, workdays -> 19 of 20), false ignores roster completely (FE === BE)', () => {
  const monthStr = '2026-12';
  const branches = [{ id: 'b_admin', name: 'اداره', branchCode: '03' }];

  const mkEmp = (countLeavesInFixedFull) => ({
    id: 'emp_l1_roster',
    code: '102',
    name: 'صبري',
    branchId: 'b_admin',
    hireDate: '2026-11-20',
    wageMode: 'fixed_salary',
    salary: '7000',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        wageMode: 'fixed_salary',
        hireDate: '2026-11-20',
        salary: '7000',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          monthlyBaseSalary: 7000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          countLeavesInFixedFull,
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  });

  // 1. With countLeavesInFixedFull=false: ignore roster even if every day is Off/no_shift + unpaid leave on Dec 5 -> 20 of 20 paid!
  const empFalse = mkEmp(false);
  const allOffSched = {};
  for (const d of buildDates('2026-11-21', '2026-12-20')) {
    allOffSched[d] = { type: 'off', isOff: true, branchId: 'b_admin' };
  }
  const stIgnoreRoster = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [empFalse],
    rosters: [{ id: `roster_${empFalse.id}_2026-12_b_b_admin`, employeeId: empFalse.id, branchId: 'b_admin', month: monthStr, status: 'approved', adminApproved: true, schedule: allOffSched }],
    shifts: [],
    leaveRequests: [{ id: 'lv_dec5_1', employeeId: empFalse.id, branchId: 'b_admin', startDate: '2026-12-05', endDate: '2026-12-05', type: 'unpaid_leave', leaveType: 'unpaid', isUnpaid: true, status: 'approved', adminApproved: true }],
    requests: [],
    adjustments: [],
    loans: [],
    secondments: [],
    lateIncidents: []
  };
  const feIgnore = computeEmployeeSummaryPure(empFalse.id, stIgnoreRoster, { monthStr, todayStr: '2026-12-10' });
  const beIgnore = buildAuthoritativeEmployeeSnapshotPayroll({ emp: empFalse, settings: stIgnoreRoster, monthStr, todayStr: '2026-12-10' }).authoritativePayrollSummary;
  assert.equal(feIgnore.accomplishedWorkDaysCount, 20);
  assert.equal(feIgnore.paidWorkDaysCount, 20);
  assert.equal(beIgnore.paidWorkDaysCount, 20);
  assert.equal(feIgnore.unpaidLeaveDeduction, 0);
  assert.equal(beIgnore.unpaidLeaveDeduction, 0);
  assert.equal(feIgnore.perBranch.b_admin.isRosterLinked, false);
  assert.equal(beIgnore.perBranch.b_admin.isRosterLinked, false);
  assert.equal(feIgnore.baseEarnings, 4666.67);
  assert.equal(beIgnore.baseEarnings, 4666.67);

  // 2. With countLeavesInFixedFull=true (Option 1):
  //    a) Unpaid leave on Dec 5 when Dec 5 is a scheduled WORKDAY -> deducts 1 day (19 of 20)
  //    b) Scheduled Off day on Dec 4 -> paid normally (scheduledRestDaysCount >= 1) AND unpaid leave on Dec 4 is NOT double-deducted (20 of 20)!
  const empTrue = mkEmp(true);
  const workAndRestSched = {};
  for (const d of buildDates('2026-11-21', '2026-12-20')) {
    workAndRestSched[d] = d === '2026-12-04'
      ? { type: 'off', isOff: true, branchId: 'b_admin', hours: 0 }
      : { type: 'shift', isOff: false, branchId: 'b_admin', start: '08:00', end: '16:00', hours: 8 };
  }
  const stWorkdayLeave = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [empTrue],
    rosters: [{ id: `roster_${empTrue.id}_2026-12_b_b_admin`, employeeId: empTrue.id, branchId: 'b_admin', month: monthStr, status: 'approved', adminApproved: true, schedule: workAndRestSched }],
    shifts: [],
    leaveRequests: [{ id: 'lv_dec5_2', employeeId: empTrue.id, branchId: 'b_admin', startDate: '2026-12-05', endDate: '2026-12-05', type: 'unpaid_leave', leaveType: 'unpaid', isUnpaid: true, status: 'approved', adminApproved: true }],
    requests: [],
    adjustments: [],
    loans: [],
    secondments: [],
    lateIncidents: []
  };
  const feWork = computeEmployeeSummaryPure(empTrue.id, stWorkdayLeave, { monthStr, todayStr: '2026-12-10' });
  const beWork = buildAuthoritativeEmployeeSnapshotPayroll({ emp: empTrue, settings: stWorkdayLeave, monthStr, todayStr: '2026-12-10' }).authoritativePayrollSummary;
  assert.equal(feWork.accomplishedWorkDaysCount, 20);
  assert.equal(feWork.paidWorkDaysCount, 19);
  assert.equal(beWork.paidWorkDaysCount, 19);
  assert.equal(feWork.unpaidLeaveDeduction, 269.23);
  assert.equal(beWork.unpaidLeaveDeduction, 269.23);
  assert.equal(feWork.perBranch.b_admin.scheduledRestDaysCount, 1);
  assert.equal(beWork.perBranch.b_admin.scheduledRestDaysCount, 1);
  assert.equal(feWork.perBranch.b_admin.isRosterLinked, true);
  assert.equal(beWork.perBranch.b_admin.isRosterLinked, true);

  // b) Unpaid leave falling on scheduled Off day Dec 4 stays PAID (Option 1)!
  const stOffLeave = {
    ...stWorkdayLeave,
    leaveRequests: [{ id: 'lv_dec4_off', employeeId: empTrue.id, branchId: 'b_admin', startDate: '2026-12-04', endDate: '2026-12-04', type: 'unpaid_leave', leaveType: 'unpaid', isUnpaid: true, status: 'approved', adminApproved: true }]
  };
  const feOff = computeEmployeeSummaryPure(empTrue.id, stOffLeave, { monthStr, todayStr: '2026-12-10' });
  const beOff = buildAuthoritativeEmployeeSnapshotPayroll({ emp: empTrue, settings: stOffLeave, monthStr, todayStr: '2026-12-10' }).authoritativePayrollSummary;
  assert.equal(feOff.paidWorkDaysCount, 20);
  assert.equal(beOff.paidWorkDaysCount, 20);
  assert.equal(feOff.unpaidLeaveDeduction, 0);
  assert.equal(beOff.unpaidLeaveDeduction, 0);
});

test('14. Strict Zero-Leak no_shift Isolation: setting no_shift on b_admin NEVER leaks to b_qanah or b_ezba in FE, BE, or unified branchStates', () => {
  const monthStr = '2026-12';
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس', branchCode: '01' },
    { id: 'b_ezba', name: 'المدينه الجامعيه', branchCode: '02' },
    { id: 'b_admin', name: 'اداره', branchCode: '03' }
  ];
  const emp = {
    id: 'emp_sabry_noshift',
    code: '102',
    name: 'صبري',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    wageMode: 'monthly_hourly',
    salary: '875',
    workDaysPerMonth: 26,
    workHoursPerDay: 9,
    breakHours: 0,
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', wageMode: 'monthly_hourly', hireDate: '2026-09-11', salary: '875', workHoursPerDay: 9, workDaysPerMonth: 26, breakHours: 0 },
      { branchId: 'b_ezba', branchName: 'المدينه الجامعيه', wageMode: 'monthly_hourly', hireDate: '2026-09-11', salary: '875', workHoursPerDay: 8, workDaysPerMonth: 26, breakHours: 0 },
      { branchId: 'b_admin', branchName: 'اداره', wageMode: 'fixed_salary', hireDate: '2026-11-20', salary: '7000', workHoursPerDay: 8, workDaysPerMonth: 26, breakHours: 0, fixedSalaryConfig: { logicType: 'fixed_full', monthlyBaseSalary: 7000, workDaysPerMonth: 26, workHoursPerDay: 8, countLeavesInFixedFull: false } }
    ]
  };
  const shiftNov24Qanah = {
    id: 'sh_q_nov24',
    employeeId: emp.id,
    employeeCode: '102',
    branchId: 'b_qanah',
    branchName: 'قناه السويس',
    date: '2026-11-24',
    timeIn: '01:26',
    timeOut: '09:16',
    hours: 7.83,
    status: 'completed'
  };

  // A. Replicate exact production DB order: _unified BEFORE _b_b_qanah, bearing branchId='b_qanah' at top level + nov24 no_shift owned by b_admin!
  const legacyUnifiedNov24 = {
    type: 'no_shift',
    isNoShift: true,
    isOff: false,
    start: '',
    end: '',
    hours: 0,
    branchId: 'b_admin',
    branchName: 'اداره'
  };
  const stateOrderedWithUnifiedFirst = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [emp],
    rosters: [
      {
        id: `roster_${emp.id}_2026-12_b_b_admin`,
        employeeId: emp.id,
        branchId: 'b_admin',
        isUnifiedMaster: false,
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        updatedAt: '2026-12-10T12:34:23.898Z',
        schedule: { '2026-11-24': legacyUnifiedNov24 }
      },
      {
        id: `roster_${emp.id}_2026-12_unified`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        isUnifiedMaster: true,
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        updatedAt: '2026-12-10T12:34:23.898Z',
        schedule: {
          '2026-11-21': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', shifts: [{ id: 'sq21', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }] },
          '2026-11-24': legacyUnifiedNov24
        }
      },
      {
        id: `roster_${emp.id}_2026-12_b_b_qanah`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        isUnifiedMaster: false,
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        updatedAt: '2026-12-10T12:34:04.793Z',
        schedule: {
          '2026-11-21': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', shifts: [{ id: 'sq21', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }] },
          '2026-11-24': { type: 'off', isOff: true, isNoShift: false, branchId: 'b_qanah' }
        }
      }
    ],
    shifts: [shiftNov24Qanah],
    requests: [],
    lateIncidents: [],
    leaveRequests: [],
    adjustments: [],
    loans: [],
    secondments: []
  };

  // Both FE and BE must resolve nov24 on b_qanah as rest day (off), NOT no_shift!
  const feQanahSched = getEmployeeDaySchedule(emp.id, '2026-11-24', stateOrderedWithUnifiedFirst, 'b_qanah');
  assert.equal(feQanahSched.isNoShift, false);
  assert.equal(feQanahSched.isOff, true);
  const feAdminSched = getEmployeeDaySchedule(emp.id, '2026-11-24', stateOrderedWithUnifiedFirst, 'b_admin');
  assert.equal(feAdminSched.type, 'no_shift');
  assert.equal(feAdminSched.isNoShift, true);

  const beQanahSched = getEmployeeDayScheduleServer(emp, '2026-11-24', stateOrderedWithUnifiedFirst, 'b_qanah');
  assert.equal(beQanahSched.isNoShift, false);
  assert.equal(beQanahSched.isOff, true);
  const beAdminSched = getEmployeeDayScheduleServer(emp, '2026-11-24', stateOrderedWithUnifiedFirst, 'b_admin');
  assert.equal(beAdminSched.type, 'no_shift');
  assert.equal(beAdminSched.isNoShift, true);

  const feShiftMetrics = calculateShiftMetrics(shiftNov24Qanah, stateOrderedWithUnifiedFirst);
  assert.equal(feShiftMetrics.isNoShiftDayWork, false);
  assert.equal(feShiftMetrics.scheduledHours, 0);
  assert.equal(feShiftMetrics.regularHours, 0);
  assert.equal(feShiftMetrics.overtimeHours, 7.83);

  const feTimeline = buildEmployeeMonthTimeline({ emp, month: monthStr, state: stateOrderedWithUnifiedFirst, startCutoff: '2026-11-21', endCutoff: '2026-12-20', selectedBranchId: 'b_qanah' });
  const feRow24 = feTimeline.rows.find((r) => r.date === '2026-11-24' && r.type === 'shift');
  assert.equal(feRow24.isNoShiftDayWork, false);
  assert.equal(feRow24.isRestDayWork, true);

  const beSnap = buildAuthoritativeEmployeeSnapshotPayroll({ emp, settings: stateOrderedWithUnifiedFirst, monthStr, todayStr: '2026-12-10' });
  const beRow24 = beSnap.authoritativeTimeline.rows.find((r) => r.date === '2026-11-24' && r.type === 'shift');
  assert.equal(beRow24.isRestDayWork, true);

  // B. Bidirectional branchStates isolation inside _unified:
  //    b_qanah = shift (00:00-09:00), b_ezba = off, b_admin = no_shift on same date!
  let dayEntry = mergeBranchDayShiftIntoUnifiedEntry(null, 'b_qanah', { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', branchName: 'قناه السويس' }, 'قناه السويس');
  dayEntry = mergeBranchDayShiftIntoUnifiedEntry(dayEntry, 'b_ezba', { type: 'off', isOff: true, branchId: 'b_ezba', branchName: 'المدينه الجامعيه' }, 'المدينه الجامعيه');
  dayEntry = mergeBranchDayShiftIntoUnifiedEntry(dayEntry, 'b_admin', { type: 'no_shift', isNoShift: true, branchId: 'b_admin', branchName: 'اداره' }, 'اداره');

  assert.equal(dayEntry.type, 'shift');
  assert.equal(dayEntry.branchStates.b_qanah.type, 'shift');
  assert.equal(dayEntry.branchStates.b_ezba.type, 'off');
  assert.equal(dayEntry.branchStates.b_admin.type, 'no_shift');

  const splits = splitUnifiedRosterForBranches({ '2026-11-26': dayEntry }, emp, branches);
  assert.equal(splits.find((s) => s.branchId === 'b_qanah').schedule['2026-11-26'].type, 'shift');
  assert.equal(splits.find((s) => s.branchId === 'b_ezba').schedule['2026-11-26'].type, 'off');
  assert.equal(splits.find((s) => s.branchId === 'b_admin').schedule['2026-11-26'].type, 'no_shift');

  // Even when only _unified exists, BE & FE return exact per-branch states from branchStates!
  const unifiedOnlyState = {
    ...stateOrderedWithUnifiedFirst,
    rosters: [{
      id: `roster_${emp.id}_2026-12_unified`,
      employeeId: emp.id,
      branchId: 'b_qanah',
      isUnifiedMaster: true,
      isMultiBranch: true,
      month: monthStr,
      status: 'approved',
      adminApproved: true,
      schedule: {
        '2026-11-21': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', shifts: [{ id: 'sq21', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }] },
        '2026-11-26': dayEntry
      }
    }]
  };
  assert.equal(getEmployeeDaySchedule(emp.id, '2026-11-26', unifiedOnlyState, 'b_admin').type, 'no_shift');
  assert.equal(getEmployeeDaySchedule(emp.id, '2026-11-26', unifiedOnlyState, 'b_ezba').isOff, true);
  assert.equal(getEmployeeDaySchedule(emp.id, '2026-11-26', unifiedOnlyState, 'b_qanah').type, 'shift');
  assert.equal(getEmployeeDayScheduleServer(emp, '2026-11-26', unifiedOnlyState, 'b_admin').type, 'no_shift');
  assert.equal(getEmployeeDayScheduleServer(emp, '2026-11-26', unifiedOnlyState, 'b_ezba').isOff, true);
  assert.equal(getEmployeeDayScheduleServer(emp, '2026-11-26', unifiedOnlyState, 'b_qanah').type, 'shift');
});

test('15. Atomic Branch Isolation Builder (inspectMultiBranchRosterIsolation + buildIsolatedBranchRostersForEmployee): zero cross-leak and skips dedicated', () => {
  const monthStr = '2026-12';
  const branches = [
    { id: 'b_qanah', name: 'قناه السويس' },
    { id: 'b_ezba', name: 'المدينه الجامعيه' },
    { id: 'b_admin', name: 'اداره' }
  ];
  const emp = {
    id: 'emp_iso_1',
    code: '102',
    name: 'صبري',
    branchId: 'b_qanah',
    isMultiBranch: true,
    hireDate: '2026-09-11',
    branchesDetails: [
      { branchId: 'b_qanah', branchName: 'قناه السويس', hireDate: '2026-09-11' },
      { branchId: 'b_ezba', branchName: 'المدينه الجامعيه', hireDate: '2026-09-11' },
      { branchId: 'b_admin', branchName: 'اداره', hireDate: '2026-11-20' }
    ]
  };
  const unifiedSched = {
    '2026-11-21': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah', shifts: [{ id: 'sq', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 }] },
    '2026-11-24': { type: 'no_shift', isNoShift: true, branchId: 'b_admin', branchName: 'اداره' }
  };
  const state = {
    orgSettings: ORG_SETTINGS_21_20,
    branches,
    employees: [emp],
    rosters: [
      {
        id: `roster_${emp.id}_2026-12_b_b_admin`,
        employeeId: emp.id,
        branchId: 'b_admin',
        isUnifiedMaster: false,
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        schedule: { '2026-11-24': { type: 'no_shift', isNoShift: true, branchId: 'b_admin' } }
      },
      {
        id: `roster_${emp.id}_2026-12_unified`,
        employeeId: emp.id,
        branchId: 'b_qanah',
        isUnifiedMaster: true,
        isMultiBranch: true,
        month: monthStr,
        status: 'approved',
        adminApproved: true,
        schedule: unifiedSched
      }
    ],
    requests: [],
    secondments: []
  };

  const preHealth = inspectMultiBranchRosterIsolation(emp, state, monthStr);
  assert.deepEqual(preHealth.missingBranchIds.sort(), ['b_ezba', 'b_qanah']);
  assert.equal(preHealth.dedicatedCount, 1);

  const built = buildIsolatedBranchRostersForEmployee({ employee: emp, state, monthKey: monthStr });
  assert.equal(built.createdBranchRosters.length, 2);
  const builtQanah = built.createdBranchRosters.find((r) => r.branchId === 'b_qanah');
  const builtEzba = built.createdBranchRosters.find((r) => r.branchId === 'b_ezba');
  assert.ok(builtQanah && builtEzba);
  // 11-24 must NOT leak no_shift from b_admin into b_qanah or b_ezba!
  assert.equal(builtQanah.schedule['2026-11-24'].type, 'off');
  assert.equal(builtQanah.schedule['2026-11-24'].isNoShift, false);
  assert.equal(builtEzba.schedule['2026-11-24'].type, 'off');
  assert.equal(builtEzba.schedule['2026-11-24'].isNoShift, false);

  const nextState = { ...state, rosters: [...built.createdBranchRosters, ...state.rosters] };
  const postHealth = inspectMultiBranchRosterIsolation(emp, nextState, monthStr);
  assert.equal(postHealth.missingBranchIds.length, 0);
  assert.equal(postHealth.dedicatedCount, 3);
});
