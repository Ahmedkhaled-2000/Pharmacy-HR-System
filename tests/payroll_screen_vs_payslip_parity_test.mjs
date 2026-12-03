import fs from 'node:fs';
import assert from 'node:assert/strict';
import {
  buildPayrollIndexes,
  computeEmployeeSummaryPure,
  computeEmployeeAbsenceDaysPure,
  isCancelledOrRejectedShift,
  deduplicateShiftClusters
} from '../src/utils/payrollSummaryEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { getCycleDateRange } from '../src/utils/periodEngine.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}\n`, err);
    failed++;
  }
}

const branches = [
  { id: 'br_saeed', name: 'صيدليه سعيد بكري - قناه السويس' },
  { id: 'br_medina', name: 'المدينه الجامعيه - عزبه سعد' }
];

const orgSettings = {
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

test('Emp 102 non-primary filtered branch (Medina) blocks both other-branch and legacy branchless standalone OT requests', () => {
  const emp102 = {
    id: 'emp_102',
    code: '102',
    name: 'صبري إبراهيم خليل إبراهيم',
    branchId: 'br_saeed',
    salary: 875,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      { branchId: 'br_saeed', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'br_medina', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 }
    ]
  };

  const rosters = [
    {
      employeeId: 'emp_102',
      branchId: 'br_saeed',
      month: '2026-11',
      status: 'approved',
      dailySchedule: {
        '2026-11-10': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_saeed' },
        '2026-11-19': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, branchId: 'br_saeed' }
      }
    },
    {
      employeeId: 'emp_102',
      branchId: 'br_medina',
      month: '2026-11',
      status: 'approved',
      dailySchedule: {
        '2026-11-10': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, branchId: 'br_medina' },
        '2026-11-19': { type: 'shift', start: '08:00', end: '16:00', hours: 8, branchId: 'br_medina' }
      }
    }
  ];

  const shifts = [
    {
      id: 'sh_medina_1',
      employeeId: 'emp_102',
      branchId: 'br_medina',
      date: '2026-11-19',
      timeIn: '08:00',
      timeOut: '16:00',
      hours: 8
    },
    {
      id: 'sh_saeed_1',
      employeeId: 'emp_102',
      branchId: 'br_saeed',
      date: '2026-11-10',
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8
    }
  ];

  // Other-branch OT + legacy branchless OT belonging to primary branch
  const requests = [
    {
      id: 'ot_saeed_explicit',
      employeeId: 'emp_102',
      type: 'overtime',
      status: 'approved',
      adminApproved: true,
      date: '2026-11-11',
      branchId: 'br_saeed',
      hours: 15
    },
    {
      id: 'ot_legacy_branchless',
      employeeId: 'emp_102',
      type: 'overtime',
      status: 'approved',
      adminApproved: true,
      date: '2026-11-12',
      hours: 8.53
    }
  ];

  const state = { employees: [emp102], branches, orgSettings, rosters, shifts, requests, lateIncidents: [], loans: [], adjustments: [] };
  const range = getCycleDateRange('2026-11', orgSettings);
  const filterFn = (d) => d >= range.startDate && d <= range.endDate;
  const idxAll = buildPayrollIndexes(state, '2026-11');
  const idxMedina = buildPayrollIndexes(state, '2026-11', { targetBranchId: 'br_medina' });

  const sumMedinaUnindexed = computeEmployeeSummaryPure('emp_102', state, { filterFn, monthStr: '2026-11', targetBranchId: 'br_medina' });
  const sumMedinaIndexed = computeEmployeeSummaryPure('emp_102', idxMedina.partitionedState, {
    filterFn,
    monthStr: '2026-11',
    targetBranchId: 'br_medina',
    indexes: idxMedina
  });
  const sumAll = computeEmployeeSummaryPure('emp_102', idxAll.partitionedState, {
    filterFn,
    monthStr: '2026-11',
    indexes: idxAll
  });

  assert.equal(sumMedinaUnindexed.hours, 8);
  assert.equal(sumMedinaUnindexed.approvedOvertimeHours, 0, 'Medina unindexed must not leak OT');
  assert.equal(sumMedinaIndexed.approvedOvertimeHours, 0, 'Medina indexed must not leak OT');
  assert.equal(sumMedinaIndexed.overtimeEarnings, 0);
  assert.equal(sumAll.approvedOvertimeHours, 23.53, 'Primary branch in All-Branches keeps Saeed explicit + branchless OT once');
});

test('Multi-branch Emp 113 parity across Summary Engine, Worker indexes, Deduplication & Timeline', () => {
  const emp113 = {
    id: 'emp_113',
    code: '113',
    name: 'بلال محمد صبحي',
    branchId: 'br_saeed',
    salary: 600,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      { branchId: 'br_saeed', salary: 600, workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'br_medina', salary: 600, workHoursPerDay: 8, workDaysPerMonth: 26 }
    ]
  };

  const shifts = [
    // Overlapping biometric + manual punch 40 mins apart (between 20 and 60 min window!)
    {
      id: 'sh_dup_bio',
      employeeId: 'emp_113',
      branchId: 'br_saeed',
      date: '2026-11-05',
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8
    },
    {
      id: 'sh_dup_manual',
      employeeId: 'emp_113',
      branchId: 'br_saeed',
      date: '2026-11-05',
      isManual: true,
      adminApproved: true,
      timeIn: '09:40',
      timeOut: '17:40',
      hours: 8
    },
    // Cancelled shift + rejected photo shift
    {
      id: 'sh_cancelled',
      employeeId: 'emp_113',
      branchId: 'br_saeed',
      date: '2026-11-06',
      status: 'cancelled',
      isCancelled: true,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8
    },
    {
      id: 'sh_rej_photo',
      employeeId: 'emp_113',
      branchId: 'br_saeed',
      date: '2026-11-07',
      status: 'rejected_photo',
      isRejectedPhoto: true,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 0
    },
    // Shift in secondary branch with approved shift OT
    {
      id: 'sh_medina',
      employeeId: 'emp_113',
      branchId: 'br_medina',
      date: '2026-11-08',
      timeIn: '08:00',
      timeOut: '20:00',
      hours: 8,
      overtimeHours: 4,
      overtimeStatus: 'approved',
      isOvertimeApproved: true
    }
  ];

  const requests = [
    {
      id: 'ot_medina_standalone',
      employeeId: 'emp_113',
      type: 'overtime',
      status: 'approved',
      adminApproved: true,
      branchId: 'br_medina',
      date: '2026-11-10',
      hours: 3.5
    },
    {
      id: 'ot_saeed_standalone',
      employeeId: 'emp_113',
      type: 'overtime',
      status: 'approved',
      adminApproved: true,
      branchId: 'br_saeed',
      date: '2026-11-11',
      hours: 2.0
    }
  ];

  const state = {
    employees: [emp113],
    branches,
    orgSettings,
    rosters: [],
    shifts,
    requests,
    lateIncidents: [],
    loans: [{ id: 'ln_1', employeeId: 'emp_113', amount: 800, monthlyInstallment: 800, startMonth: '2026-11', status: 'active' }],
    adjustments: []
  };

  const range = getCycleDateRange('2026-11', orgSettings);
  const filterFn = (d) => d >= range.startDate && d <= range.endDate;
  const idxAll = buildPayrollIndexes(state, '2026-11');

  const unindexedAll = computeEmployeeSummaryPure('emp_113', state, { filterFn, monthStr: '2026-11' });
  const indexedAll = computeEmployeeSummaryPure('emp_113', idxAll.partitionedState, { filterFn, monthStr: '2026-11', indexes: idxAll });

  assert.equal(indexedAll.hours, unindexedAll.hours);
  assert.equal(indexedAll.approvedOvertimeHours, unindexedAll.approvedOvertimeHours);
  assert.equal(indexedAll.overtimeEarnings, unindexedAll.overtimeEarnings);
  assert.equal(indexedAll.netSalary, unindexedAll.netSalary);
  assert.equal(indexedAll.approvedOvertimeHours, 9.5, '4h shift OT + 3.5h medina req + 2h saeed req = 9.5h without duplication');

  const saeedOnly = computeEmployeeSummaryPure('emp_113', state, { filterFn, monthStr: '2026-11', targetBranchId: 'br_saeed' });
  const medinaOnly = computeEmployeeSummaryPure('emp_113', state, { filterFn, monthStr: '2026-11', targetBranchId: 'br_medina' });
  assert.equal(
    Number((saeedOnly.approvedOvertimeHours + medinaOnly.approvedOvertimeHours).toFixed(2)),
    Number(indexedAll.approvedOvertimeHours.toFixed(2)),
    'Sum of branch-filtered OT hours must equal All-Branches OT hours'
  );

  // Deduplication parity across summary, payslip modal logic, print helper logic, and timeline helper
  const filteredForPayslip = shifts.filter((s) => !isCancelledOrRejectedShift(s) && s.date >= range.startDate && s.date <= range.endDate);
  const payslipDeduped = deduplicateShiftClusters(filteredForPayslip, { windowMinutes: 60, groupByBranch: true });
  assert.equal(payslipDeduped.length, 2, '40-min overlapping duplicate merges cleanly and cancelled/rejected are excluded');
  assert.equal(payslipDeduped.find((s) => s.date === '2026-11-05').id, 'sh_dup_manual', 'Manual record takes precedence inside 60-min cluster');

  const timeline = buildEmployeeMonthTimeline({
    emp: emp113,
    month: '2026-11',
    state,
    startCutoff: range.startDate,
    endCutoff: range.endDate
  });
  // Timeline retains rejected_photo visually (1 row with 0h) + 2 valid shifts = 3 shift rows
  const timelineShiftRows = timeline.rows.filter((r) => r.type === 'shift');
  assert.equal(timelineShiftRows.length, 3);
  assert.equal(timelineShiftRows.filter((r) => !r.isRejectedPhoto).length, payslipDeduped.length);
  const absenceCount = computeEmployeeAbsenceDaysPure('emp_113', '2026-11', state);
  assert.equal(absenceCount, 0, 'With no_shift default (no synthetic fallback), unscheduled days incur 0 absence');
});

test('DataContext.jsx has no duplicated standalone computeEmpSummary engine', () => {
  const src = fs.readFileSync('src/context/DataContext.jsx', 'utf8');
  assert.ok(src.includes('computeEmployeeSummaryPure(empId, effectiveState'), 'DataContext delegates computeEmpSummary to computeEmployeeSummaryPure');
  assert.ok(src.includes('computeEmployeeAbsenceDaysPure(empId, monthStr, state)'), 'DataContext delegates getAbsenceDaysCount to computeEmployeeAbsenceDaysPure');
  assert.ok(!src.includes('standaloneOtRequests'), 'Duplicate standaloneOtRequests block removed from DataContext.jsx');
});

test('Archived OT-only branch (Manar 2026-10-30 rest-day OT) keeps its 8h dailyRate, appears in top cards & includes OT hours in branch footer', () => {
  const emp = {
    id: 'emp_102_arch',
    code: '102',
    name: 'صبري إبراهيم',
    branchId: 'br_saeed',
    salary: 875,
    workHoursPerDay: 9,
    workDaysPerMonth: 26,
    branchesDetails: [
      { branchId: 'br_saeed', salary: 875, workHoursPerDay: 9, workDaysPerMonth: 26 }
    ],
    archivedBranchesDetails: [
      { branchId: 'br_manar', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26, terminationDate: '2026-11-21', payrollGraceCycle: '2026-12' }
    ]
  };
  const state = {
    employees: [emp],
    branches: [
      { id: 'br_saeed', name: 'سعيد بكري' },
      { id: 'br_manar', name: 'منار الكومي' }
    ],
    orgSettings,
    rosters: [
      {
        employeeId: 'emp_102_arch',
        branchId: 'br_manar',
        month: '2026-11',
        status: 'approved',
        schedule: { '2026-10-30': { type: 'off', isOff: true, hours: 0, branchId: 'br_manar' } }
      }
    ],
    shifts: [
      {
        id: 'sh_manar_30',
        employeeId: 'emp_102_arch',
        branchId: 'br_manar',
        date: '2026-10-30',
        timeIn: '18:45',
        timeOut: '23:30',
        hours: 4.75,
        regularHours: 0,
        overtimeHours: 4.75,
        overtimeStatus: 'approved',
        manualPunch: true,
        editedByAdmin: true,
        adminApproved: true
      }
    ],
    requests: [],
    lateIncidents: [],
    loans: [],
    adjustments: []
  };
  const range = getCycleDateRange('2026-11', orgSettings);
  const filterFn = (d) => d >= range.startDate && d <= range.endDate;
  const sum = computeEmployeeSummaryPure('emp_102_arch', state, { filterFn, monthStr: '2026-11' });

  assert.equal(sum.perBranch.br_manar.approvedOtHours, 4.75);
  assert.equal(sum.perBranch.br_manar.otEarnings, 159.84);
  assert.equal(sum.perBranch.br_manar.dailyRate, 269.23, 'Archived branch uses its own 8h dailyRate instead of primary 9h dailyRate');
  assert.equal(sum.approvedOvertimeHours, 4.75);
  assert.equal(sum.overtimeEarnings, 159.84);

  const modalSrc = fs.readFileSync('src/components/payroll/PayslipPrintModal.jsx', 'utf8');
  const printSrc = fs.readFileSync('src/utils/printHelper.js', 'utf8');
  assert.ok(modalSrc.includes('bData.approvedOtHours') && printSrc.includes('bData.approvedOtHours'), 'Top per-branch breakdown includes OT-only branches');
  assert.ok(modalSrc.includes('bSum.hours + bOtHours') && printSrc.includes('bSum.hours + bOtHours'), 'Branch footer hours total includes approved overtime hours');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
