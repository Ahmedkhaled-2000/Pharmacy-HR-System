import test from 'node:test';
import assert from 'node:assert/strict';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeFinancialProfileViewModel, normalizeBranchWageFormState, buildBranchWageSavePayload } from '../src/utils/wageFormHelper.js';
import { buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';
import { buildAuthoritativeEmployeeSnapshotPayroll } from '../server/employee-payroll-snapshot.js';
import {
  calcSimultaneousOvertime,
  buildEmployeeTimelineData,
  calcHourlyStaffDensity,
  packTimelineSegmentsIntoLanes
} from '../src/utils/branchTimelineEngine.js';

const ORG_SETTINGS = { payrollStartDay: 21, payrollEndDay: 20 };

const BRANCHES = [
  { id: 'b_qanah', name: 'صيدليه سعيد بكري - قناه السويس', branchCode: '01' },
  { id: 'b_ezba', name: 'المدينه الجامعيه - عزبه سعد', branchCode: '02' },
  { id: 'b_admin', name: 'اداره', branchCode: '03' }
];

test('1. Logic 1 (fixed_full) countLeavesInFixedFull toggle controls unpaid leave deduction (FE === BE)', () => {
  const mkState = (countLeaves) => ({
    orgSettings: ORG_SETTINGS,
    branches: [BRANCHES[2]],
    employees: [
      {
        id: 'emp_l1',
        code: '201',
        name: 'موظف ثابت',
        branchId: 'b_admin',
        hireDate: '2026-11-01',
        wageMode: 'fixed_salary',
        salary: '7800',
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        breakHours: 0,
        weeklyRestDays: ['الجمعة'],
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          monthlyBaseSalary: 7800,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 0,
          countLeavesInFixedFull: countLeaves,
          effectiveFromCycle: '2026-12'
        },
        branchesDetails: [
          {
            branchId: 'b_admin',
            branchName: 'اداره',
            wageMode: 'fixed_salary',
            salary: '7800',
            workDaysPerMonth: 26,
            workHoursPerDay: 8,
            breakHours: 0,
            fixedSalaryConfig: {
              logicType: 'fixed_full',
              monthlyBaseSalary: 7800,
              workDaysPerMonth: 26,
              workHoursPerDay: 8,
              breakHoursPerDay: 0,
              countLeavesInFixedFull: countLeaves,
              effectiveFromCycle: '2026-12'
            }
          }
        ]
      }
    ],
    shifts: [],
    leaveRequests: [
      {
        id: 'lv_unpaid_1',
        employeeId: 'emp_l1',
        employeeCode: '201',
        startDate: '2026-12-01',
        endDate: '2026-12-01',
        leaveType: 'unpaid',
        status: 'approved'
      }
    ],
    requests: [],
    adjustments: [],
    loans: [],
    rosters: [],
    secondments: [],
    lateIncidents: []
  });

  const feCount = computeEmployeeSummaryPure('emp_l1', mkState(true), { monthStr: '2026-12', todayStr: '2026-12-20' });
  const beCount = buildAuthoritativeEmployeeSnapshotPayroll({ emp: mkState(true).employees[0], settings: mkState(true), monthStr: '2026-12' }).authoritativePayrollSummary;
  assert.equal(feCount.unpaidLeaveDaysCount, 1);
  assert.equal(feCount.unpaidLeaveDeduction, 300);
  assert.equal(beCount.unpaidLeaveDeduction, 300);

  const stateIgnore = mkState(false);
  const feIgnore = computeEmployeeSummaryPure('emp_l1', stateIgnore, { monthStr: '2026-12', todayStr: '2026-12-20' });
  const beIgnore = buildAuthoritativeEmployeeSnapshotPayroll({ emp: stateIgnore.employees[0], settings: stateIgnore, monthStr: '2026-12' }).authoritativePayrollSummary;
  assert.equal(feIgnore.unpaidLeaveDaysCount, 0);
  assert.equal(feIgnore.unpaidLeaveDeduction, 0);
  assert.equal(beIgnore.unpaidLeaveDeduction, 0);
  assert.equal(feIgnore.netSalary, 7800);
});

test('2. Per-Branch Allowances attribution: branch-specific daily & monthly allowances + same-day multi-branch attendance (FE === BE)', () => {
  const empBase = {
    id: 'emp_multi_alw',
    code: '305',
    name: 'متعدد بدلات',
    jobTitle: 'مساعد صيدلي',
    branchId: 'b_qanah',
    hireDate: '2026-09-01',
    branchesDetails: [
      {
        branchId: 'b_qanah',
        branchName: 'قناه السويس',
        salary: '800',
        workHours: '8',
        workDays: '26',
        breakHours: '0',
        allowances: {
          hasExplicitConfig: true,
          transportAllowance: 0,
          managementAllowance: 0,
          dailyAllowances: [{ id: 'd1', title: 'بدل يومي قناة', amount: 40 }],
          extraAllowances: []
        }
      },
      {
        branchId: 'b_ezba',
        branchName: 'عزبه سعد',
        salary: '800',
        workHours: '8',
        workDays: '26',
        breakHours: '0',
        allowances: {
          hasExplicitConfig: true,
          transportAllowance: 300,
          managementAllowance: 0,
          dailyAllowances: [{ id: 'd2', title: 'بدل يومي عزبة', amount: 50 }],
          extraAllowances: [{ id: 'e2', title: 'حافز عزبة', amount: 150 }]
        }
      }
    ]
  };

  const payload = buildBranchWageSavePayload({
    branchesDetails: empBase.branchesDetails.map((bd, i) => normalizeBranchWageFormState(bd, empBase, '2026-12', i)),
    archivedBranchesDetails: [],
    editingEmp: empBase,
    branches: BRANCHES,
    orgSettings: ORG_SETTINGS
  });

  const savedEmp = {
    ...empBase,
    branchesDetails: payload.branchesDetails,
    ...payload.rootAllowanceFields
  };

  const state = {
    orgSettings: ORG_SETTINGS,
    branches: BRANCHES,
    employees: [savedEmp],
    shifts: [
      // Same day punch at BOTH branches -> each branch independently earns its own daily allowance
      { id: 's_q1', employeeId: 'emp_multi_alw', branchId: 'b_qanah', date: '2026-11-25', timeIn: '08:00', timeOut: '16:00' },
      { id: 's_e1', employeeId: 'emp_multi_alw', branchId: 'b_ezba', date: '2026-11-25', timeIn: '17:00', timeOut: '21:00' },
      // Extra day punch at ezba only
      { id: 's_e2', employeeId: 'emp_multi_alw', branchId: 'b_ezba', date: '2026-11-26', timeIn: '09:00', timeOut: '17:00' }
    ],
    requests: [],
    leaveRequests: [],
    adjustments: [],
    loans: [],
    rosters: [],
    secondments: [],
    lateIncidents: []
  };

  const fe = computeEmployeeSummaryPure('emp_multi_alw', state, { monthStr: '2026-12', todayStr: '2026-12-09' });
  const be = buildAuthoritativeEmployeeSnapshotPayroll({ emp: savedEmp, settings: state, monthStr: '2026-12' }).authoritativePayrollSummary;

  // b_qanah: 1 day * 40 = 40 daily
  assert.equal(fe.perBranch.b_qanah.dailyAllowanceTotal, 40);
  assert.equal(fe.perBranch.b_qanah.transportAllowance, 0);
  assert.equal(be.perBranch.b_qanah.dailyAllowanceTotal, 40);

  // b_ezba: 2 days * 50 = 100 daily + 300 transport + 150 extra = 550
  assert.equal(fe.perBranch.b_ezba.dailyAllowanceTotal, 100);
  assert.equal(fe.perBranch.b_ezba.transportAllowance, 300);
  assert.equal(fe.perBranch.b_ezba.extraAllowance, 150);
  assert.equal(fe.perBranch.b_ezba.totalAllowances, 550);
  assert.equal(be.perBranch.b_ezba.totalAllowances, 550);

  // Combined employee total: 40 + 550 = 590
  assert.equal(fe.dailyAllowanceTotal, 140);
  assert.equal(fe.totalAllowances, 590);
  assert.equal(be.totalAllowances, 590);
});

test('3. Sabry (code 102) Regression: 8 shifts never hidden, regular hours != 0, and اداره Logic 1 > 6 days', () => {
  const sabry = {
    id: 'emp_sabry',
    code: '102',
    name: 'صبري إبراهيم خليل ابراهيم',
    jobTitle: 'مساعد صيدلي',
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
        branchId: 'b_ezba',
        branchName: 'المدينه الجامعيه - عزبه سعد',
        hireDate: '2026-09-11',
        wageMode: 'monthly_hourly',
        salary: '875',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 0
      },
      {
        branchId: 'b_admin',
        branchName: 'اداره',
        hireDate: '2026-11-21',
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
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  };

  // Multi-branch roster that had isPreHire / no_shift artifacts on Nov dates
  const state = {
    orgSettings: ORG_SETTINGS,
    branches: BRANCHES,
    employees: [sabry],
    rosters: [
      {
        id: 'ros_q',
        employeeId: 'emp_sabry',
        employeeCode: '102',
        branchId: 'b_qanah',
        month: '2026-12',
        status: 'approved',
        schedule: {
          '2026-11-21': { type: 'shift', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 },
          '2026-11-22': { type: 'shift', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 },
          '2026-11-23': { type: 'shift', branchId: 'b_qanah', start: '00:00', end: '09:00', hours: 9 },
          '2026-12-01': { type: 'off', isOff: true },
          '2026-12-02': { type: 'off', isOff: true }
        }
      },
      {
        id: 'ros_admin_leak',
        employeeId: 'emp_sabry',
        employeeCode: '102',
        branchId: 'b_admin',
        month: '2026-12',
        status: 'approved',
        schedule: {
          '2026-11-21': { type: 'off', isOff: true, isPreHire: true },
          '2026-11-22': { type: 'no_shift', isNoShift: true },
          '2026-11-23': { type: 'no_shift', isNoShift: true },
          '2026-11-24': { type: 'no_shift', isNoShift: true },
          '2026-11-25': { type: 'no_shift', isNoShift: true },
          '2026-12-01': { type: 'no_shift', isNoShift: true },
          '2026-12-02': { type: 'off', isOff: true }
        }
      }
    ],
    shifts: [
      { id: 'sh1', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-21', timeIn: '00:25', timeOut: '09:11' },
      { id: 'sh2', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-22', timeIn: '00:17', timeOut: '09:15' },
      { id: 'sh3', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-23', timeIn: '01:26', timeOut: '09:14' },
      { id: 'sh4', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-24', timeIn: '01:26', timeOut: '09:16' },
      { id: 'sh5', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-25', timeIn: '01:21', timeOut: '09:06' },
      { id: 'sh6', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-26', timeIn: '01:40', timeOut: '09:20' },
      { id: 'sh7', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-27', timeIn: '00:25', timeOut: '09:17' },
      { id: 'sh8', employeeId: 'emp_sabry', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-27', timeIn: '19:22', timeOut: '09:22' }
    ],
    leaveRequests: [],
    requests: [],
    adjustments: [],
    loans: [],
    secondments: [],
    lateIncidents: []
  };

  // A. Shifts are NOT hidden in timeline
  const timeline = buildCycleAttendanceTimeline(sabry, state.shifts, '2026-12', state, { todayStr: '2026-12-09' });
  const visibleShiftRows = (Array.isArray(timeline) ? timeline : []).filter((r) => r.recordType === 'shift');
  assert.equal(visibleShiftRows.length, 8);
  assert.equal(visibleShiftRows.filter((r) => r.isScheduledOffDay).length, 0);

  // B. Shifts count regular hours (NOT 0.00 regular + pending OT!)
  const m1 = calculateShiftMetrics(state.shifts[0], state);
  assert.ok(m1.regularHours > 8, `Expected regularHours > 8, got ${m1.regularHours}`);
  assert.equal(m1.overtimeHours, 0);

  // C. FE & BE summary: اداره gets full span workdays (far > 6!) and قناه السويس gets real regular hours
  const fe = computeEmployeeSummaryPure('emp_sabry', state, { monthStr: '2026-12', todayStr: '2026-12-09' });
  const be = buildAuthoritativeEmployeeSnapshotPayroll({ emp: sabry, settings: state, monthStr: '2026-12', todayStr: '2026-12-09' }).authoritativePayrollSummary;
  assert.ok(fe.perBranch.b_admin.accomplishedWorkDaysCount >= 14, `Expected >= 14 days for اداره, got ${fe.perBranch.b_admin.accomplishedWorkDaysCount}`);
  assert.equal(fe.perBranch.b_admin.accomplishedWorkDaysCount, be.perBranch.b_admin.accomplishedWorkDaysCount);
  assert.ok(fe.perBranch.b_qanah.hours > 50, `Expected > 50h at قناه السويس, got ${fe.perBranch.b_qanah.hours}`);

  // D. Employee Dossier 360° Financial ViewModel shows mixed mode + 3 branches accurately
  const dossierVm = buildEmployeeFinancialProfileViewModel(sabry, BRANCHES, '2026-12');
  assert.equal(dossierVm.overallWageMode, 'mixed');
  assert.equal(dossierVm.branches.length, 3);
  assert.equal(dossierVm.fixedMonthlyTotal, 7000);
});

test('4. Branch Timeline: No false overlap on Rest Day (Off) carry-over + Same-day post-midnight wrap-around + Lane Packing', () => {
  const empAli = { id: 'e_ali', code: '901', name: 'على شعبان عباس سليمان', jobTitle: 'مساعد صيدلي', role: 'assistant' };
  const empAdel = { id: 'e_adel', code: '1157', name: 'محمد عادل محمد فوزي اسماعيل', jobTitle: 'مساعد صيدلي', role: 'assistant' };
  const empNight = { id: 'e_night', code: '903', name: 'ساهر ليل', jobTitle: 'صيدلي', role: 'pharmacist' };

  const targetDate = '2026-12-09';
  const prevDate = '2026-12-08';

  const rosters = [
    {
      id: 'r_ali',
      employeeId: 'e_ali',
      branchId: 'b_qanah',
      status: 'approved',
      schedule: {
        [prevDate]: { type: 'shift', start: '18:00', end: '08:00', hours: 14 },
        [targetDate]: { type: 'off', isOff: true }
      }
    },
    {
      id: 'r_adel',
      employeeId: 'e_adel',
      branchId: 'b_qanah',
      status: 'approved',
      schedule: {
        [prevDate]: { type: 'shift', start: '18:00', end: '08:00', hours: 14 },
        [targetDate]: { type: 'off', isOff: true }
      }
    },
    {
      id: 'r_night',
      employeeId: 'e_night',
      branchId: 'b_qanah',
      status: 'approved',
      schedule: {
        [targetDate]: { type: 'shift', start: '18:04', end: '01:07', hours: 7.05 }
      }
    }
  ];

  const shifts = [
    { id: 's_ali_prev', employeeId: 'e_ali', branchId: 'b_qanah', date: prevDate, timeIn: '18:00', timeOut: '10:16' },
    { id: 's_adel_prev', employeeId: 'e_adel', branchId: 'b_qanah', date: prevDate, timeIn: '18:00', timeOut: '08:42' },
    { id: 's_night_today', employeeId: 'e_night', branchId: 'b_qanah', date: targetDate, timeIn: '18:04', timeOut: '01:07' }
  ];

  const simOts = calcSimultaneousOvertime(
    shifts,
    rosters,
    [empAli, empAdel, empNight],
    targetDate,
    BRANCHES[0],
    null,
    30
  );
  // Zero false overlap for علي شعبان & محمد عادل on their Off day!
  assert.equal(simOts.length, 0);

  const aliRow = buildEmployeeTimelineData(empAli, shifts, rosters, targetDate, BRANCHES[0], simOts, null);
  assert.equal(aliRow.hasAttendance, false);
  assert.equal(aliRow.firstPunch, '--:--');
  assert.equal(aliRow.lastPunch, '--:--');
  assert.equal(aliRow.totalHoursFormatted, '--:--');
  assert.equal(aliRow.segments.length, 0);
  assert.equal(aliRow.prevDayCarryOverEndTime, '10:16');

  const adelRow = buildEmployeeTimelineData(empAdel, shifts, rosters, targetDate, BRANCHES[0], simOts, null);
  assert.equal(adelRow.hasAttendance, false);
  assert.equal(adelRow.firstPunch, '--:--');
  assert.equal(adelRow.lastPunch, '--:--');
  assert.equal(adelRow.totalHoursFormatted, '--:--');
  assert.equal(adelRow.segments.length, 0);
  assert.equal(adelRow.prevDayCarryOverEndTime, '08:42');
  assert.equal(adelRow.statusLabel, 'إجازة / لم يحضر');

  // Same-day post-midnight wrap-around for 18:04 -> 01:07 sits on 1 single line (laneCount === 1)
  const nightRow = buildEmployeeTimelineData(empNight, shifts, rosters, targetDate, BRANCHES[0], simOts, null);
  const eveningSeg = nightRow.segments.find((s) => s.type === 'overnight_evening');
  const sameDayWrapSeg = nightRow.segments.find((s) => s.isNextDayWrapAround === true);
  assert.ok(eveningSeg, 'Expected overnight_evening segment on 23:59 side');
  assert.ok(sameDayWrapSeg, 'Expected same-day wrap-around segment on 00:00 side');
  assert.equal(sameDayWrapSeg.startMin, 0);
  assert.equal(sameDayWrapSeg.endMin, 67);
  assert.equal(nightRow.rosterComplianceStatus, 'compliant');
  const nightPacked = packTimelineSegmentsIntoLanes(nightRow.segments);
  assert.equal(nightPacked.laneCount, 1, 'Overnight shift + post-midnight wrap on same day must occupy 1 single horizontal line');

  // Density at hour 00 on targetDate retains yesterday dawn coverage (Ali + Adel = 2) to prevent false pharmacist gap alerts!
  const density = calcHourlyStaffDensity(shifts, targetDate, BRANCHES[0], [empAli, empAdel, empNight], null);
  assert.equal(density[0].count, 2);

  // Interval Lane Packing still protects against genuine same-day overlapping bars if two distinct segments overlap horizontally
  const packed = packTimelineSegmentsIntoLanes([
    { segmentId: 'a', startMin: 0, endMin: 522, type: 'overnight_morning' },
    { segmentId: 'b', startMin: 0, endMin: 67, isNextDayWrapAround: true, type: 'overnight_morning' },
    { segmentId: 'c', startMin: 1084, endMin: 1440, type: 'overnight_evening' }
  ]);
  assert.equal(packed.laneCount, 2);
  const itemA = packed.items.find((x) => x.seg.segmentId === 'a');
  const itemB = packed.items.find((x) => x.seg.segmentId === 'b');
  const itemC = packed.items.find((x) => x.seg.segmentId === 'c');
  assert.notEqual(itemA.laneIndex, itemB.laneIndex);
  assert.equal(itemC.laneIndex, 0);
});
