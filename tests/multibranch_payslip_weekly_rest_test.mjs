import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeState } from '../src/utils/formatters.js';
import { getResolvedEmployeeRoster } from '../src/utils/rosterEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { computeEmployeeSummaryPure, buildPayrollIndexes } from '../src/utils/payrollSummaryEngine.js';
import { generateOfficialPayslipHTML } from '../src/utils/printHelper.js';

console.log('🧪 Running Multi-Branch Payslip Weekly Rest Days Test Suite...\n');

const baseOrgSettings = {
  payrollPeriodType: 'cycle',
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

const branches = [
  { id: 'br_a', name: 'الفرع الرئيسي أ' },
  { id: 'br_b', name: 'الفرع الثانوي ب' }
];

// ── Test 1: Unified Master Multi-Branch Roster + Rest Work + Swap + Pre-Hire ──
{
  // Cycle 2026-12: 2026-11-21 .. 2026-12-20
  // Fridays in this cycle: 2026-11-27, 2026-12-04, 2026-12-11, 2026-12-18
  // HireDate: 2026-11-23 => 2026-11-21 and 2026-11-22 must be pre_hire (NOT rest!)
  const schedule = {
    'السبت': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a', branchName: 'الفرع الرئيسي أ' },
    'الأحد': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a', branchName: 'الفرع الرئيسي أ' },
    'الاثنين': { type: 'shift', start: '14:00', end: '22:00', hours: 8, branchId: 'br_b', branchName: 'الفرع الثانوي ب' },
    'الثلاثاء': { type: 'shift', start: '14:00', end: '22:00', hours: 8, branchId: 'br_b', branchName: 'الفرع الثانوي ب' },
    'الأربعاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a', branchName: 'الفرع الرئيسي أ' },
    'الخميس': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a', branchName: 'الفرع الرئيسي أ' },
    'الجمعة': { type: 'off', isOff: true, start: '', end: '', hours: 0 }
  };

  const empMulti = {
    id: 'emp_mb_1',
    code: '301',
    name: 'د. سارة متعدد الفروع',
    hireDate: '2026-11-23',
    branchId: 'br_a',
    salary: '650',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    branchesDetails: [
      { branchId: 'br_a', branchName: 'الفرع الرئيسي أ', salary: '650', workHoursPerDay: '8', workDaysPerMonth: '26' },
      { branchId: 'br_b', branchName: 'الفرع الثانوي ب', salary: '0', workHoursPerDay: '8', workDaysPerMonth: '26' }
    ]
  };

  const empPeer = {
    id: 'emp_peer_1',
    code: '302',
    name: 'د. أحمد الزميل',
    branchId: 'br_b',
    salary: '600',
    workHoursPerDay: '8',
    workDaysPerMonth: '26'
  };

  const state = normalizeState({
    orgSettings: baseOrgSettings,
    branches,
    employees: [empMulti, empPeer],
    rosters: [
      {
        id: 'roster_unified_emp_mb_1_2026-12',
        employeeId: 'emp_mb_1',
        month: '2026-12',
        isUnifiedMaster: true,
        isMultiBranch: true,
        status: 'approved',
        approvedAt: '2026-11-20T08:00:00Z',
        schedule
      },
      {
        id: 'roster_peer_2026-12',
        employeeId: 'emp_peer_1',
        branchId: 'br_b',
        month: '2026-12',
        status: 'approved',
        approvedAt: '2026-11-20T08:00:00Z',
        schedule: {
          'الثلاثاء': { type: 'off', isOff: true, start: '', end: '', hours: 0 }
        }
      }
    ],
    shifts: [
      // Normal shift at br_a
      { id: 'sh_a1', employeeId: 'emp_mb_1', branchId: 'br_a', date: '2026-11-24', timeIn: '09:00', timeOut: '17:00', hours: 8, regularHours: 8, status: 'approved' },
      // Normal shift at br_b
      { id: 'sh_b1', employeeId: 'emp_mb_1', branchId: 'br_b', date: '2026-11-25', timeIn: '14:00', timeOut: '22:00', hours: 8, regularHours: 8, status: 'approved' },
      // Worked on Friday rest day 2026-12-04 at br_b!
      { id: 'sh_fri_b', employeeId: 'emp_mb_1', branchId: 'br_b', date: '2026-12-04', timeIn: '14:00', timeOut: '22:00', hours: 8, regularHours: 8, status: 'approved' }
    ],
    requests: [
      // Approved swap on Tuesday 2026-12-08 with peer who is off on Tuesday -> swapped rest day!
      {
        id: 'swap_tue_1208',
        type: 'shift_swap',
        employeeId: 'emp_mb_1',
        requesterEmpId: 'emp_mb_1',
        targetEmpId: 'emp_peer_1',
        targetEmpName: 'د. أحمد الزميل',
        date: '2026-12-08',
        requesterDate: '2026-12-08',
        targetDate: '2026-12-08',
        status: 'approved',
        adminApproved: true,
        approvedAt: '2026-11-26T10:00:00Z'
      }
    ]
  });

  // 1a. All Branches timeline
  const tlAll = buildEmployeeMonthTimeline({
    emp: state.employees[0],
    month: '2026-12',
    state,
    selectedBranchId: null
  });

  const restDatesAll = tlAll.rows.filter((r) => r.type === 'rest').map((r) => r.date);
  assert.deepEqual(
    restDatesAll,
    ['2026-11-27', '2026-12-08', '2026-12-11', '2026-12-18'],
    'All-branches timeline must list the 3 non-worked Fridays + 1 swapped rest day, excluding worked Friday 2026-12-04 and pre-hire days'
  );
  assert.equal(tlAll.stats.restDaysCount, 4);
  assert.equal(tlAll.stats.restDaysWorkCount, 1);

  const preHireDates = tlAll.rows.filter((r) => r.type === 'pre_hire').map((r) => r.date);
  assert.deepEqual(preHireDates, ['2026-11-21', '2026-11-22']);

  // 1b. Specific Branch timeline (br_a): Tuesday 2026-12-01 (scheduled at br_b) must NOT be counted as weekly rest!
  const tlBrA = buildEmployeeMonthTimeline({
    emp: state.employees[0],
    month: '2026-12',
    state,
    selectedBranchId: 'br_a'
  });
  const dec01BrA = tlBrA.rows.find((r) => r.date === '2026-12-01');
  assert.equal(dec01BrA.type, 'other_branch', 'Day scheduled at br_b must appear as other_branch in br_a view, NOT weekly rest or absence');

  const restDatesBrA = tlBrA.rows.filter((r) => r.type === 'rest').map((r) => r.date);
  assert.equal(restDatesBrA.includes('2026-12-01'), false, 'br_b shift day must NOT be in br_a rest days');
  assert.equal(restDatesBrA.includes('2026-11-27'), true, 'True Friday rest day must still appear in br_a view');

  // 1c. All-Branches Official Payslip HTML MUST render Weekly Rest Days without duplicating across branches!
  const idx = buildPayrollIndexes(state, '2026-12');
  const sumAll = computeEmployeeSummaryPure('emp_mb_1', idx.partitionedState, { monthStr: '2026-12', indexes: idx });
  const allBranchesHtml = generateOfficialPayslipHTML({
    emp: state.employees[0],
    month: '2026-12',
    shifts: state.shifts,
    branches,
    summary: sumAll,
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: null,
    state
  });

  assert.ok(
    allBranchesHtml.includes('سجل أيام الراحة الأسبوعية والراحات المتبدلة المعتمدة بالدورة'),
    'All-branches official payslip HTML MUST render the dedicated weekly rest days section'
  );
  assert.ok(allBranchesHtml.includes('2026-11-27'), 'All-branches payslip must include Friday 2026-11-27');
  assert.ok(allBranchesHtml.includes('2026-12-11'), 'All-branches payslip must include Friday 2026-12-11');
  assert.ok(allBranchesHtml.includes('2026-12-18'), 'All-branches payslip must include Friday 2026-12-18');
  assert.ok(allBranchesHtml.includes('2026-12-08'), 'All-branches payslip must include swapped rest day 2026-12-08');
  assert.ok(allBranchesHtml.includes('راحة متبدلة مع د. أحمد الزميل'), 'Swapped rest day must mention peer name');
  assert.ok(allBranchesHtml.includes('عمل في يوم راحة أسبوعية'), 'Worked Friday 2026-12-04 shift in br_b must show rest-day work badge');
  assert.ok(allBranchesHtml.includes('+ 4 راحة أسبوعية'), 'Summary strip must show + 4 راحة أسبوعية');

  // Ensure 2026-11-27 appears exactly once (not duplicated per branch!)
  const occurrences1127 = allBranchesHtml.split('2026-11-27').length - 1;
  assert.equal(occurrences1127, 1, `2026-11-27 should appear exactly once in all-branches HTML, got ${occurrences1127}`);

  // 1d. Specific Branch Official Payslip HTML (br_a) renders other_branch row properly
  const sumBrA = computeEmployeeSummaryPure('emp_mb_1', idx.partitionedState, { monthStr: '2026-12', targetBranchId: 'br_a', indexes: idx });
  const brAHtml = generateOfficialPayslipHTML({
    emp: state.employees[0],
    month: '2026-12',
    shifts: state.shifts.filter((s) => s.branchId === 'br_a'),
    branches,
    summary: sumBrA,
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: 'br_a',
    state
  });
  assert.ok(brAHtml.includes('مجدول بفرع آخر'), 'Single-branch payslip HTML must show مجدول بفرع آخر for br_b scheduled days');
  assert.ok(brAHtml.includes('2026-11-27'), 'Single-branch payslip HTML must include Friday rest day');

  console.log('✅ Test 1 passed: Unified Master Multi-Branch Payslip All-Branches & Specific-Branch Weekly Rest Parity');
}

// ── Test 2: Legacy Split Per-Branch Rosters (NO isUnifiedMaster) ──────────────
{
  const empLegacy = {
    id: 'emp_legacy_mb',
    code: '401',
    name: 'موظف بجداول فروع منفصلة',
    branchId: 'br_a',
    salary: '520',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    branchesDetails: [
      { branchId: 'br_a', branchName: 'الفرع الرئيسي أ', salary: '520', workHoursPerDay: '8', workDaysPerMonth: '26' },
      { branchId: 'br_b', branchName: 'الفرع الثانوي ب', salary: '0', workHoursPerDay: '8', workDaysPerMonth: '26' }
    ]
  };

  const legacyState = normalizeState({
    orgSettings: baseOrgSettings,
    branches,
    employees: [empLegacy],
    rosters: [
      {
        id: 'ros_legacy_a',
        employeeId: 'emp_legacy_mb',
        branchId: 'br_a',
        month: '2026-12',
        status: 'approved',
        schedule: {
          'الثلاثاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'br_a' },
          'الأربعاء': {
            type: 'off',
            isOff: true,
            isOtherBranchShift: true,
            otherBranchShifts: [{ branchId: 'br_b', branchName: 'الفرع الثانوي ب', start: '14:00', end: '22:00', hours: 8 }],
            hours: 0
          },
          'الجمعة': { type: 'off', isOff: true, hours: 0 }
        }
      },
      {
        id: 'ros_legacy_b',
        employeeId: 'emp_legacy_mb',
        branchId: 'br_b',
        month: '2026-12',
        status: 'approved',
        schedule: {
          'الثلاثاء': {
            type: 'off',
            isOff: true,
            isOtherBranchShift: true,
            otherBranchShifts: [{ branchId: 'br_a', branchName: 'الفرع الرئيسي أ', start: '09:00', end: '17:00', hours: 8 }],
            hours: 0
          },
          'الأربعاء': { type: 'shift', start: '14:00', end: '22:00', hours: 8, branchId: 'br_b' },
          'الجمعة': { type: 'off', isOff: true, hours: 0 }
        }
      }
    ],
    shifts: [
      { id: 'sh_leg_1', employeeId: 'emp_legacy_mb', branchId: 'br_a', date: '2026-11-24', timeIn: '09:00', timeOut: '17:00', hours: 8, regularHours: 8, status: 'approved' }
    ]
  });

  const mergedRoster = getResolvedEmployeeRoster(legacyState.employees[0], null, legacyState, '2026-12');
  assert.equal(mergedRoster.schedule['الأربعاء'].isOff, false, 'Merged all-branches roster must recognize Wednesday as shift at br_b');
  assert.equal(mergedRoster.schedule['الجمعة'].isOff, true, 'Merged all-branches roster must keep Friday as true off day');

  const tlLegacy = buildEmployeeMonthTimeline({
    emp: legacyState.employees[0],
    month: '2026-12',
    state: legacyState,
    selectedBranchId: null
  });
  const legacyRestDays = tlLegacy.rows.filter((r) => r.type === 'rest').map((r) => r.date);
  assert.deepEqual(
    legacyRestDays,
    ['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18'],
    'Only Fridays (off in BOTH branches) must be weekly rest days for legacy split rosters'
  );
  console.log('✅ Test 2 passed: Legacy Split Per-Branch Rosters Merge Without False Rest Days');
}

// ── Test 3: Flexible (noMonthlySchedule) Multi-Branch Employee ────────────────
{
  const empFlex = {
    id: 'emp_flex_mb',
    code: '501',
    name: 'موظف دوام مرن متعدد الفروع',
    noMonthlySchedule: true,
    weeklyRestDays: ['الجمعة'],
    branchId: 'br_a',
    salary: '520',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    branchesDetails: [
      { branchId: 'br_a', branchName: 'الفرع الرئيسي أ', salary: '520', workHoursPerDay: '8', workDaysPerMonth: '26' },
      { branchId: 'br_b', branchName: 'الفرع الثانوي ب', salary: '0', workHoursPerDay: '8', workDaysPerMonth: '26' }
    ]
  };

  const flexState = normalizeState({
    orgSettings: baseOrgSettings,
    branches,
    employees: [empFlex],
    shifts: [
      { id: 'sh_fl_1', employeeId: 'emp_flex_mb', branchId: 'br_a', date: '2026-11-21', timeIn: '10:00', timeOut: '18:00', hours: 8, regularHours: 8, status: 'approved' },
      { id: 'sh_fl_2', employeeId: 'emp_flex_mb', branchId: 'br_b', date: '2026-11-22', timeIn: '10:00', timeOut: '18:00', hours: 8, regularHours: 8, status: 'approved' }
    ]
  });

  const idx = buildPayrollIndexes(flexState, '2026-12');
  const sumFlex = computeEmployeeSummaryPure('emp_flex_mb', idx.partitionedState, { monthStr: '2026-12', indexes: idx });
  const flexHtml = generateOfficialPayslipHTML({
    emp: flexState.employees[0],
    month: '2026-12',
    shifts: flexState.shifts,
    branches,
    summary: sumFlex,
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: null,
    state: flexState
  });

  assert.ok(flexHtml.includes('2026-11-27'), 'Flexible multi-branch all-branches payslip must display Friday weekly rest days');
  assert.ok(flexHtml.includes('+ 4 راحة أسبوعية'), 'Flexible multi-branch all-branches payslip must count all 4 Friday rest days');
  console.log('✅ Test 3 passed: Flexible (noMonthlySchedule) Multi-Branch All-Branches Weekly Rest Days');
}

// ── Test 4: Static Guard Across PayslipPrintModal, PayrollModule, & EmployeePortalView ──
{
  const modalSrc = fs.readFileSync('src/components/payroll/PayslipPrintModal.jsx', 'utf8');
  const printSrc = fs.readFileSync('src/utils/printHelper.js', 'utf8');
  const moduleSrc = fs.readFileSync('src/components/payroll/PayrollModule.jsx', 'utf8');
  const portalSrc = fs.readFileSync('src/components/employee-portal/EmployeePortalView.jsx', 'utf8');

  assert.ok(modalSrc.includes('restTimelineRows'), 'PayslipPrintModal must render restTimelineRows in all-branches view');
  assert.ok(modalSrc.includes("item.type === 'other_branch'"), 'PayslipPrintModal must handle other_branch timeline rows');
  assert.ok(printSrc.includes('restTimelineRows'), 'printHelper must render restTimelineRows in all-branches PDF HTML');
  assert.ok(!printSrc.includes("else if (item.type === 'other_branch') {\n          return `\n                    <tr style=\"background: #fffbeb;\">\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; color: #92400e;\">${idx + 1}</td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; font-weight: bold; color: #92400e;\">\n                        ${item.dayName} ${item.date}\n                        ${item.reason ? `<div style=\"font-size: 8px; color: #b45309; font-weight: normal; margin-top: 1px;\">${item.reason}</div>` : ''}\n                      </td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; color: #94a3b8;\">—</td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; color: #94a3b8;\">—</td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; color: #94a3b8;\">—</td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a;\">${item.badge || item.statusLabel}</td>\n                      <td style=\"padding: 2px; border: 1px solid #fde68a; font-weight: bold; color: ${item.effectColor || '#b45309'};\">\n                        ${item.effectLabel}\n                      </td>\n                    </tr>\n                  `;\n        } else {\n            setTimeout"), 'printHelper triggerDirectPrint must remain clean');
  assert.ok(moduleSrc.includes("row.type === 'other_branch'"), 'PayrollModule must render other_branch badge cleanly');
  assert.ok(portalSrc.includes('selectedBranchId: selectedBranchId || null'), 'EmployeePortalView must pass selectedBranchId to buildUnifiedAttendanceTimeline');
  console.log('✅ Test 4 passed: Source Parity & Guard Checks Across All Payslip/Portal Components');
}

console.log('\n🎉 ALL 4 MULTI-BRANCH PAYSLIP WEEKLY REST TEST SUITES PASSED 100%!');
