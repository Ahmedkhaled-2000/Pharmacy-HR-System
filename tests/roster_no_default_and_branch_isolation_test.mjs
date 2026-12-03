import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_WEEKLY_SCHEDULE,
  getResolvedEmployeeRoster,
  getEmployeeDaySchedule,
  splitUnifiedRosterForBranches,
  isNoShiftDayItem
} from '../src/utils/rosterEngine.js';
import {
  hasEmployeeApprovedRoster,
  calculateShiftMetrics
} from '../src/utils/workHoursEngine.js';
import { computeEmployeeSummaryPure } from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import {
  getEmployeeScheduledDayDetails,
  resolveServerBranchWorkHours
} from '../server/biometric-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function makeMultiBranchEmp(overrides = {}) {
  return {
    id: 'emp_test_multi',
    code: '9113',
    name: 'بلال اختبار',
    branchId: 'br_a',
    branchName: 'عماد القيم',
    workHoursPerDay: 4,
    hireDate: '2026-01-01',
    status: 'active',
    branchesDetails: [
      { branchId: 'br_a', branchName: 'عماد القيم', workHoursPerDay: 4, dailyHours: 4, monthlySalary: 2400 },
      { branchId: 'br_b', branchName: 'المدينة الجامعية', workHoursPerDay: 8, dailyHours: 8, monthlySalary: 4800 }
    ],
    archivedBranchesDetails: [
      { branchId: 'br_arch', branchName: 'فرع مؤرشف', workHoursPerDay: 6, dailyHours: 6, terminationDate: '2026-11-15' }
    ],
    ...overrides
  };
}

const baseBranches = [
  { id: 'br_a', name: 'عماد القيم', branchCode: 'EMAD' },
  { id: 'br_b', name: 'المدينة الجامعية', branchCode: 'MEDINA' },
  { id: 'br_arch', name: 'فرع مؤرشف', branchCode: 'ARCH' }
];

test('1. DEFAULT_WEEKLY_SCHEDULE defaults all 7 days to no_shift (no synthetic 08:00-16:00 shifts)', () => {
  const days = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
  for (const d of days) {
    assert.ok(DEFAULT_WEEKLY_SCHEDULE[d], `Missing weekday ${d}`);
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].type, 'no_shift');
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].isNoShift, true);
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].isOff, false);
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].start, '');
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].end, '');
    assert.equal(DEFAULT_WEEKLY_SCHEDULE[d].hours, 0);
  }
});

test('2. Unapproved employee has NO synthetic fallback roster, 0 absences, and accurate per-branch profile hours', () => {
  const emp = makeMultiBranchEmp();
  const state = {
    branches: baseBranches,
    employees: [emp],
    rosters: [],
    requests: [],
    shifts: [
      {
        id: 's_a',
        employeeId: emp.id,
        branchId: 'br_a',
        date: '2026-11-10',
        timeIn: '12:00',
        timeOut: '18:00',
        hours: 6,
        actualWorkedHours: 6,
        overtimeStatus: 'approved',
        scheduledHours: 8 // stale field on shift must NOT override when no approved roster exists
      },
      {
        id: 's_b',
        employeeId: emp.id,
        branchId: 'br_b',
        date: '2026-11-11',
        timeIn: '08:00',
        timeOut: '16:00',
        hours: 8,
        actualWorkedHours: 8,
        overtimeStatus: 'none',
        scheduledHours: 4 // stale field on shift
      },
      {
        id: 's_arch',
        employeeId: emp.id,
        branchId: 'br_arch',
        date: '2026-11-12',
        timeIn: '10:00',
        timeOut: '17:00',
        hours: 7,
        actualWorkedHours: 7,
        overtimeStatus: 'approved'
      }
    ],
    orgSettings: { payrollStartDay: 21 }
  };

  // No synthetic fallback roster
  assert.equal(getResolvedEmployeeRoster(emp, 'br_a', state, '2026-11'), null);
  assert.equal(getResolvedEmployeeRoster(emp, null, state, '2026-11'), null);
  assert.equal(hasEmployeeApprovedRoster(emp.id, '2026-11-10', state, 'br_a'), false);
  assert.equal(hasEmployeeApprovedRoster(emp.id, '2026-11-11', state, 'br_b'), false);

  // Server helper & getEmployeeScheduledDayDetails must return no_shift & hasApprovedRoster: false
  const srvDay = getEmployeeScheduledDayDetails(emp, '2026-11-10', state, 'br_a');
  assert.equal(srvDay.hasApprovedRoster, false);
  assert.equal(srvDay.isNoShift, true);
  assert.equal(srvDay.type, 'no_shift');
  assert.equal(srvDay.start, '');
  assert.equal(srvDay.end, '');
  assert.equal(srvDay.hours, 0);

  assert.equal(resolveServerBranchWorkHours(emp, 'br_a', state), 4);
  assert.equal(resolveServerBranchWorkHours(emp, 'MEDINA', state), 8);
  assert.equal(resolveServerBranchWorkHours(emp, 'br_arch', state), 6);

  // Per-branch profileHours when no approved roster exists
  const mA = calculateShiftMetrics(state.shifts[0], state);
  assert.equal(mA.regularHours, 4);
  assert.equal(mA.overtimeHours, 2);

  const mB = calculateShiftMetrics(state.shifts[1], state);
  assert.equal(mB.regularHours, 8);
  assert.equal(mB.overtimeHours, 0);

  const mArch = calculateShiftMetrics(state.shifts[2], state);
  assert.equal(mArch.regularHours, 6);
  assert.equal(mArch.overtimeHours, 1);

  // Zero fake absences across summary, timeline, and periodEngine
  const summary = computeEmployeeSummaryPure(emp.id, state, { monthStr: '2026-11' });
  assert.equal(summary.absenceDaysCount, 0);

  const timeline = buildEmployeeMonthTimeline({ emp, month: '2026-11', state });
  assert.equal(timeline.stats.absenceDaysCount, 0);
  assert.equal(timeline.stats.totalDays, 31);
  assert.ok(timeline.rows.some((r) => r.type === 'no_shift'));

  const periodRes = buildCycleAttendanceTimeline(emp, state.shifts, '2026-11-01', '2026-11-15', state, {
    todayStr: '2026-11-20',
    scheduleResolver: (eId, dStr, st) => getEmployeeDaySchedule(eId, dStr, st)
  });
  assert.equal(periodRes.pastAbsencesList.length, 0);
  assert.equal(periodRes.counts.pastAbsences, 0);
});

test('3. Approved monthly roster governs hours (Phase 1 kept) & enforces strict branch isolation', () => {
  const emp = makeMultiBranchEmp();
  const unifiedRoster = {
    id: `roster_${emp.id}_2026-11_unified`,
    employeeId: emp.id,
    branchId: 'br_a',
    isUnifiedMaster: true,
    isMultiBranch: true,
    month: '2026-11',
    status: 'approved',
    adminApproved: true,
    schedule: {
      // 2026-11-10: scheduled ONLY at br_a for 5h (12:00-17:00)
      '2026-11-10': {
        type: 'shift',
        branchId: 'br_a',
        branchName: 'عماد القيم',
        start: '12:00',
        end: '17:00',
        hours: 5,
        shifts: [{ id: 'sh1', branchId: 'br_a', branchName: 'عماد القيم', start: '12:00', end: '17:00', hours: 5 }]
      },
      // 2026-11-11: scheduled ONLY at br_b for 6h (09:00-15:00)
      '2026-11-11': {
        type: 'shift',
        branchId: 'br_b',
        branchName: 'المدينة الجامعية',
        start: '09:00',
        end: '15:00',
        hours: 6,
        shifts: [{ id: 'sh2', branchId: 'br_b', branchName: 'المدينة الجامعية', start: '09:00', end: '15:00', hours: 6 }]
      },
      // 2026-11-12: explicitly marked no_shift
      '2026-11-12': {
        type: 'no_shift',
        isNoShift: true,
        isOff: false,
        start: '',
        end: '',
        hours: 0
      }
    }
  };

  const state = {
    branches: baseBranches,
    employees: [emp],
    rosters: [unifiedRoster],
    requests: [],
    shifts: [],
    orgSettings: { payrollStartDay: 21 }
  };

  // A. When punching at br_a on 2026-11-10 (scheduled 12:00-17:00 = 5h), Phase 1 stays: regular = 5h, ot = 2h
  const shiftOnScheduledBranch = {
    id: 'sh_match_a',
    employeeId: emp.id,
    branchId: 'br_a',
    date: '2026-11-10',
    timeIn: '12:00',
    timeOut: '19:00',
    overtimeStatus: 'approved'
  };
  const mSchedA = calculateShiftMetrics(shiftOnScheduledBranch, state);
  assert.equal(mSchedA.regularHours, 5);
  assert.equal(mSchedA.overtimeHours, 2);

  // B. Cross-branch punch at br_b on 2026-11-10 (where emp was scheduled ONLY at br_a!):
  // Must NOT pull br_a's 5h schedule via generalSchedule; falls back to br_b's profileHours (8h)
  const crossBranchPunchB = {
    id: 'sh_cross_b',
    employeeId: emp.id,
    branchId: 'br_b',
    date: '2026-11-10',
    timeIn: '08:00',
    timeOut: '16:00',
    overtimeStatus: 'approved'
  };
  const mCrossB = calculateShiftMetrics(crossBranchPunchB, state);
  assert.equal(mCrossB.regularHours, 8);
  assert.equal(mCrossB.overtimeHours, 0);

  // C. isOtherBranchShift entries must clear start/end/hours/shifts cleanly
  const brBRoster = getResolvedEmployeeRoster(emp, 'br_b', state, '2026-11');
  assert.ok(brBRoster);
  assert.equal(brBRoster.schedule['2026-11-10'].isOtherBranchShift, true);
  assert.equal(brBRoster.schedule['2026-11-10'].start, '');
  assert.equal(brBRoster.schedule['2026-11-10'].end, '');
  assert.equal(brBRoster.schedule['2026-11-10'].hours, 0);

  const split = splitUnifiedRosterForBranches(unifiedRoster.schedule, emp, baseBranches);
  const splitB = split.find((s) => s.branchId === 'br_b');
  assert.equal(splitB.schedule['2026-11-10'].isOtherBranchShift, true);
  assert.equal(splitB.schedule['2026-11-10'].start, '');
  assert.equal(splitB.schedule['2026-11-10'].end, '');

  // D. Server getEmployeeScheduledDayDetails handles multi-branch branch isolation & no_shift
  const srvCrossB = getEmployeeScheduledDayDetails(emp, '2026-11-10', state, 'br_b');
  assert.equal(srvCrossB.isOtherBranchShift, true);
  assert.equal(srvCrossB.start, '');

  const srvB = getEmployeeScheduledDayDetails(emp, '2026-11-11', state, 'br_b');
  assert.equal(srvB.isOff, false);
  assert.equal(srvB.hours, 6);
  assert.equal(srvB.start, '09:00');

  const srvNoShift = getEmployeeScheduledDayDetails(emp, '2026-11-12', state, 'br_a');
  assert.equal(srvNoShift.isNoShift, true);
  assert.equal(srvNoShift.type, 'no_shift');
  assert.equal(srvNoShift.hasApprovedRoster, true);

  // E. Single-branch approved roster ONLY in br_a must NEVER leak onto br_b
  const singleState = {
    branches: baseBranches,
    employees: [emp],
    rosters: [{
      id: 'single_a',
      employeeId: emp.id,
      branchId: 'br_a',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-10': { type: 'shift', start: '10:00', end: '14:00', hours: 4 } }
    }],
    requests: [],
    shifts: []
  };
  assert.equal(getResolvedEmployeeRoster(emp, 'br_b', singleState, '2026-11'), null);
  assert.equal(hasEmployeeApprovedRoster(emp.id, '2026-11-10', singleState, 'br_b'), false);
  const srvSingleB = getEmployeeScheduledDayDetails(emp, '2026-11-10', singleState, 'br_b');
  assert.equal(srvSingleB.hasApprovedRoster, false);
  assert.equal(srvSingleB.isNoShift, true);
});

test('4. Stored isFallback records are ignored by all roster resolvers', () => {
  const emp = makeMultiBranchEmp();
  const state = {
    branches: baseBranches,
    employees: [emp],
    rosters: [{
      id: `default_roster_${emp.id}_2026-11`,
      employeeId: emp.id,
      branchId: 'br_a',
      month: '2026-11',
      status: 'approved',
      isFallback: true,
      schedule: { 'السبت': { type: 'shift', start: '09:00', end: '17:00', hours: 8 } }
    }],
    requests: [],
    shifts: []
  };

  assert.equal(getResolvedEmployeeRoster(emp, 'br_a', state, '2026-11'), null);
  assert.equal(hasEmployeeApprovedRoster(emp.id, '2026-11-10', state, 'br_a'), false);
  const srv = getEmployeeScheduledDayDetails(emp, '2026-11-10', state, 'br_a');
  assert.equal(srv.hasApprovedRoster, false);
  assert.equal(srv.type, 'no_shift');
});

test('5. UI components default to no_shift and include non-blocking profile hours alert', () => {
  const editModalSrc = fs.readFileSync(path.join(rootDir, 'src/components/branches/EmployeeRosterEditModal.jsx'), 'utf8');
  assert.match(editModalSrc, /profileHoursMismatchWarnings/);
  assert.match(editModalSrc, /لا يمنع الحفظ أو الاعتماد/);
  assert.match(editModalSrc, /DEFAULT_SCHEDULE\s*=\s*\{[\s\S]*?'السبت':\s*\{\s*type:\s*'no_shift'/);

  const portalRosterSrc = fs.readFileSync(path.join(rootDir, 'src/components/employee-portal/EmployeeRosterModule.jsx'), 'utf8');
  assert.match(portalRosterSrc, /BLANK_SCHEDULE\s*=\s*\{[\s\S]*?'السبت':\s*\{\s*type:\s*'no_shift'/);
  assert.match(portalRosterSrc, /لا يمنع الحفظ أو الإرسال/);

  const previewSrc = fs.readFileSync(path.join(rootDir, 'src/components/roster/RosterPreviewModal.jsx'), 'utf8');
  assert.match(previewSrc, /تنبيه استرشادي حول ساعات ملف الموظف/);
  assert.match(previewSrc, /!empRoster\.isFallback/);

  const mgrViewSrc = fs.readFileSync(path.join(rootDir, 'src/components/branch-manager/BranchManagerView.jsx'), 'utf8');
  assert.match(mgrViewSrc, /isOldNoShift/);
});
