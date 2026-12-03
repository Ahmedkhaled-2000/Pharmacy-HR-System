import assert from 'assert';
import {
  isNoShiftDayItem,
  isOffDayItem,
  resolveDayItemType,
  buildNonWorkingDayItem,
  getDayShiftsList,
  projectRosterToMonth,
  splitUnifiedRosterForBranches,
  getEmployeeDaySchedule
} from '../src/utils/rosterEngine.js';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';
import {
  computeEmployeeAbsenceDaysPure,
  computeEmployeeSummaryPure
} from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';

console.log('🧪 Starting Monthly Roster "no_shift" (ليس له وردية) Integration Tests...');

const orgSettings = {
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPeriodType: 'custom_range'
};

const branches = [
  { id: 'b1', name: 'صيدليه سعيد بكري' },
  { id: 'b2', name: 'المدينه الجامعيه' }
];

// ── 1. Helpers & Classification Separation ('no_shift' vs 'off' vs 'shift') ──
const noShiftObj = buildNonWorkingDayItem('no_shift');
assert.strictEqual(isNoShiftDayItem(noShiftObj), true);
assert.strictEqual(isOffDayItem(noShiftObj), false);
assert.strictEqual(resolveDayItemType(noShiftObj), 'no_shift');
assert.strictEqual(noShiftObj.hours, 0);
assert.strictEqual(noShiftObj.isOff, false);
assert.strictEqual(noShiftObj.isNoShift, true);
assert.deepStrictEqual(getDayShiftsList(noShiftObj), []);

const offObj = buildNonWorkingDayItem('off');
assert.strictEqual(isOffDayItem(offObj), true);
assert.strictEqual(isNoShiftDayItem(offObj), false);
assert.strictEqual(resolveDayItemType(offObj), 'off');

// ── 2. projectRosterToMonth & splitUnifiedRosterForBranches ──
const multiBranchEmp = {
  id: 'emp_mb_102',
  code: '102',
  name: 'صبري خليل',
  branchId: 'b1',
  salary: 875,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  status: 'على رأس العمل',
  hireDate: '2026-01-01',
  branchesDetails: [
    { branchId: 'b1', branchName: 'صيدليه سعيد بكري', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 },
    { branchId: 'b2', branchName: 'المدينه الجامعيه', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 }
  ]
};

// Cycle 2026-11: 2026-10-21 -> 2026-11-20
const unifiedTemplate = {
  'السبت': { type: 'shift', isOff: false, start: '08:00', end: '16:00', hours: 8, branchId: 'b1', branchName: 'صيدليه سعيد بكري', shifts: [{ id: 's1', branchId: 'b1', branchName: 'صيدليه سعيد بكري', start: '08:00', end: '16:00', hours: 8 }] },
  'الأحد': { type: 'shift', isOff: false, start: '16:00', end: '00:00', hours: 8, branchId: 'b2', branchName: 'المدينه الجامعيه', shifts: [{ id: 's2', branchId: 'b2', branchName: 'المدينه الجامعيه', start: '16:00', end: '00:00', hours: 8 }] },
  'الاثنين': buildNonWorkingDayItem('no_shift'),
  'الثلاثاء': { type: 'shift', isOff: false, start: '08:00', end: '16:00', hours: 8, branchId: 'b1', branchName: 'صيدليه سعيد بكري', shifts: [{ id: 's3', branchId: 'b1', branchName: 'صيدليه سعيد بكري', start: '08:00', end: '16:00', hours: 8 }] },
  'الأربعاء': buildNonWorkingDayItem('no_shift'),
  'الخميس': { type: 'shift', isOff: false, start: '08:00', end: '16:00', hours: 8, branchId: 'b1', branchName: 'صيدليه سعيد بكري', shifts: [{ id: 's4', branchId: 'b1', branchName: 'صيدليه سعيد بكري', start: '08:00', end: '16:00', hours: 8 }] },
  'الجمعة': { type: 'off', isOff: true, isNoShift: false, start: '', end: '', hours: 0 }
};

const projected = projectRosterToMonth(unifiedTemplate, '2026-11', { orgSettings, hireDate: '2026-01-01', branchId: 'b1' });
// 2026-10-26 is Monday (الاثنين -> no_shift), 2026-10-28 is Wednesday (الأربعاء -> no_shift), 2026-10-23 is Friday (الجمعة -> off)
assert.strictEqual(projected['2026-10-26'].type, 'no_shift');
assert.strictEqual(projected['2026-10-26'].isNoShift, true);
assert.strictEqual(projected['2026-10-26'].isOff, false);
assert.strictEqual(projected['2026-10-23'].type, 'off');
assert.strictEqual(projected['2026-10-23'].isOff, true);

const branchSplits = splitUnifiedRosterForBranches(projected, multiBranchEmp, branches);
assert.strictEqual(branchSplits.length, 2);
branchSplits.forEach((bs) => {
  assert.strictEqual(bs.schedule['2026-10-26'].type, 'no_shift', `Branch ${bs.branchId} must preserve no_shift on 2026-10-26`);
  assert.strictEqual(bs.schedule['2026-10-26'].isNoShift, true);
  assert.strictEqual(bs.schedule['2026-10-26'].isOff, false);
  assert.strictEqual(bs.schedule['2026-10-23'].type, 'off', `Branch ${bs.branchId} must preserve rest day on 2026-10-23`);
});
// Sunday 2026-10-25 is scheduled in b2, so b1 gets isOtherBranchShift while b2 gets shift
assert.strictEqual(branchSplits[0].schedule['2026-10-25'].isOtherBranchShift, true);
assert.strictEqual(branchSplits[1].schedule['2026-10-25'].type, 'shift');

// ── 3. Zero Paid Hours, Zero Absence, Zero Lateness on Unattended 'no_shift' Days ──
const singleEmp = {
  id: 'emp_sb_201',
  code: '201',
  name: 'أحمد حسان',
  branchId: 'b1',
  salary: 6240,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  status: 'على رأس العمل',
  hireDate: '2026-01-01'
};

// Single-branch monthly schedule: all Mon/Wed are no_shift, Fri is off, all other days shift
// Provide punches ONLY for 2026-10-21 (Wed? 2026-10-21 is Wed!), wait: let's work on 2026-10-22 (Thu) & NOT on any Mon/Wed no_shift days,
// and skip all shift days? No — work all shift days EXCEPT one no_shift day where employee punches in unexpectedly!
const singleRosterSchedule = projectRosterToMonth({
  'السبت': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b1' },
  'الأحد': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b1' },
  'الاثنين': buildNonWorkingDayItem('no_shift'),
  'الثلاثاء': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b1' },
  'الأربعاء': buildNonWorkingDayItem('no_shift'),
  'الخميس': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'b1' },
  'الجمعة': { type: 'off', isOff: true, start: '', end: '', hours: 0 }
}, '2026-11', { orgSettings, hireDate: '2026-01-01', branchId: 'b1' });

// Build punches for all scheduled 'shift' days in 2026-10-21..2026-11-20, leaving ALL 'no_shift' days empty, EXCEPT 2026-10-26 (Monday = no_shift) where employee punches 10:00..16:00 (6h)!
const singleShifts = [];
for (const [dStr, conf] of Object.entries(singleRosterSchedule)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dStr)) continue;
  if (conf.type === 'shift') {
    singleShifts.push({
      id: `sh_${dStr}`,
      employeeId: singleEmp.id,
      employeeCode: singleEmp.code,
      branchId: 'b1',
      date: dStr,
      timeIn: '08:00',
      timeOut: '16:00',
      breakHours: 0,
      status: 'approved'
    });
  }
}
// Unexpected punch on Monday 2026-10-26 (no_shift) from 10:00 to 16:00 => 6h
const unexpectedNoShiftPunch = {
  id: 'sh_unexpected_no_shift',
  employeeId: singleEmp.id,
  employeeCode: singleEmp.code,
  branchId: 'b1',
  date: '2026-10-26',
  timeIn: '10:00',
  timeOut: '16:00',
  breakHours: 0,
  status: 'approved'
};
singleShifts.push(unexpectedNoShiftPunch);

const singleState = {
  orgSettings,
  branches,
  employees: [singleEmp],
  rosters: [{
    id: 'ros_single_201',
    employeeId: singleEmp.id,
    branchId: 'b1',
    month: '2026-11',
    status: 'approved',
    approvedAt: '2026-10-20T10:00:00Z',
    schedule: singleRosterSchedule
  }],
  shifts: singleShifts,
  requests: [],
  leaveRequests: [],
  adjustments: [],
  lateIncidents: [],
  secondments: [],
  bylaws: {
    latePenaltyPolicy: {
      enabled: true,
      tiers: [{ id: 't1', minMinutes: 1, maxMinutes: 999, occurrences: [{ deductionMinutes: 30, penaltyAmount: 0 }] }]
    }
  }
};

// Absence must be 0 even though all other Mon/Wed 'no_shift' days (8 days) had NO punches and NO leaves!
const singleAbsence = computeEmployeeAbsenceDaysPure(singleEmp.id, '2026-11', singleState);
assert.strictEqual(singleAbsence, 0, 'Unattended no_shift days must NEVER count as absence');

// Unexpected punch metrics: 6h regularHours, 0 overtimeHours, isNoShiftDayWork === true!
const unexpMetrics = calculateShiftMetrics(unexpectedNoShiftPunch, singleState);
assert.strictEqual(unexpMetrics.regularHours, 6, 'Unexpected punch on no_shift day must count as regularHours');
assert.strictEqual(unexpMetrics.overtimeHours, 0, 'Unexpected punch on no_shift day must NOT turn into overtimeHours');
assert.strictEqual(unexpMetrics.isNoShiftDayWork, true, 'Unexpected punch must expose isNoShiftDayWork warning flag');

// Lateness engine must NOT penalize punch at 10:00 on a no_shift day
const lateRecalc = recalculateEmployeeCycleLateness({
  employeeId: singleEmp.id,
  cycleFilterFn: () => true,
  state: singleState,
  payrollCycleId: '2026-11'
});
assert.strictEqual(lateRecalc.incidents.length, 0, 'Punch on no_shift day must incur 0 lateness incidents');

// Summary check: 0 absence, 8 unattended no_shift days (9 total no_shift minus 1 worked on 2026-10-26 = 8)
const singleSum = computeEmployeeSummaryPure(singleEmp.id, singleState, { monthStr: '2026-11' });
assert.strictEqual(singleSum.absenceDaysCount, 0);
assert.strictEqual(singleSum.noShiftDaysCount, 8);
assert.strictEqual(singleSum.lateDeduction, 0);

// ── 4. Timeline & Payslip Rendering Inputs: Single-Branch + Multi-Branch ("All Branches" & Filtered) ──
const singleTimeline = buildEmployeeMonthTimeline({
  emp: singleEmp,
  month: '2026-11',
  state: singleState,
  startCutoff: '2026-10-21',
  endCutoff: '2026-11-20',
  selectedBranchId: 'b1'
});
assert.strictEqual(singleTimeline.stats.absenceDaysCount, 0);
assert.strictEqual(singleTimeline.stats.noShiftDaysCount, 8);
const wedRow = singleTimeline.rows.find((r) => r.date === '2026-10-21');
assert(wedRow, '2026-10-21 should exist in single-branch timeline');
assert.strictEqual(wedRow.type, 'no_shift');
assert.strictEqual(wedRow.earnings, 0);
assert.strictEqual(wedRow.typeLabel, '⏸️ ليس له وردية');

const workedNoShiftRow = singleTimeline.rows.find((r) => r.date === '2026-10-26');
assert(workedNoShiftRow, '2026-10-26 worked no_shift row should exist');
assert.strictEqual(workedNoShiftRow.type, 'shift');
assert.strictEqual(workedNoShiftRow.isNoShiftDayWork, true);
assert.strictEqual(workedNoShiftRow.regularHours, 6);
assert.strictEqual(workedNoShiftRow.overtimeHours, 0);
assert.strictEqual(workedNoShiftRow.typeLabel, '⚠️ حضور في يوم بدون وردية');

// Multi-branch state (All Branches + Filtered Branch)
const mbState = {
  orgSettings,
  branches,
  employees: [multiBranchEmp],
  rosters: [
    {
      id: 'ros_mb_b1',
      employeeId: multiBranchEmp.id,
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      approvedAt: '2026-10-20T10:00:00Z',
      schedule: branchSplits[0].schedule
    },
    {
      id: 'ros_mb_b2',
      employeeId: multiBranchEmp.id,
      branchId: 'b2',
      month: '2026-11',
      status: 'approved',
      approvedAt: '2026-10-20T10:00:00Z',
      schedule: branchSplits[1].schedule
    }
  ],
  shifts: [
    { id: 'mb_sh_1', employeeId: multiBranchEmp.id, employeeCode: '102', branchId: 'b2', date: '2026-10-25', timeIn: '16:00', timeOut: '00:00', breakHours: 0, status: 'approved' }
  ],
  requests: [],
  leaveRequests: [],
  adjustments: [],
  lateIncidents: [],
  secondments: [],
  bylaws: {}
};

// 4a. Multi-Branch "All Branches" (selectedBranchId: null) -> feeds dedicated No-Shift Payslip table
const mbAllBranchesTimeline = buildEmployeeMonthTimeline({
  emp: multiBranchEmp,
  month: '2026-11',
  state: mbState,
  startCutoff: '2026-10-21',
  endCutoff: '2026-11-20',
  selectedBranchId: null
});
const mbNoShiftRowsAll = mbAllBranchesTimeline.rows.filter((r) => r.type === 'no_shift');
assert.strictEqual(mbNoShiftRowsAll.length, 9, 'All Branches timeline must list all 9 Mon/Wed no_shift days in 2026-11 cycle');
const mbAbsenceInAll = mbAllBranchesTimeline.rows.filter((r) => r.type === 'absence');
// Verify NONE of the absence rows are Mon/Wed (no_shift) or Fri (off)
assert.strictEqual(mbAbsenceInAll.some((r) => r.date === '2026-10-26' || r.date === '2026-10-21' || r.date === '2026-10-23'), false);

// Verify getEmployeeDaySchedule returns no_shift for both null & 'b1' & 'b2'
assert.strictEqual(getEmployeeDaySchedule(multiBranchEmp.id, '2026-10-26', mbState, null).type, 'no_shift');
assert.strictEqual(getEmployeeDaySchedule(multiBranchEmp.id, '2026-10-26', mbState, 'b1').type, 'no_shift');
assert.strictEqual(getEmployeeDaySchedule(multiBranchEmp.id, '2026-10-26', mbState, 'b2').type, 'no_shift');

// 4b. Multi-Branch filtered to branch 'b1': Sunday 2026-10-25 is 'other_branch', Mon 2026-10-26 is 'no_shift'
const mbB1Timeline = buildEmployeeMonthTimeline({
  emp: multiBranchEmp,
  month: '2026-11',
  state: mbState,
  startCutoff: '2026-10-21',
  endCutoff: '2026-11-20',
  selectedBranchId: 'b1'
});
assert.strictEqual(mbB1Timeline.rows.find((r) => r.date === '2026-10-25')?.type, 'other_branch');
assert.strictEqual(mbB1Timeline.rows.find((r) => r.date === '2026-10-26')?.type, 'no_shift');

console.log('✅ All 6 Roster "no_shift" (ليس له وردية) Integration Assertions Passed!');
