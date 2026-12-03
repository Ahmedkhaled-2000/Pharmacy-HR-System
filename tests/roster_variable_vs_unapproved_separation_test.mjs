import assert from 'assert';
import fs from 'fs';
import {
  isVariableScheduleProfile,
  classifyEmployeeRosterStatus,
  computeRosterStatusStats,
  doesEmployeeMatchRosterBranch
} from '../src/utils/rosterEngine.js';

console.log('🧪 Starting Roster Variable-Schedule vs Unapproved Separation Tests...');

// ── Test 1: isVariableScheduleProfile across all supported flags ──
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: true }), true);
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: 'true' }), true);
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: 1 }), true);
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: '1' }), true);
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: 'yes' }), true);
assert.strictEqual(isVariableScheduleProfile({ isVariableHours: true }), true);
assert.strictEqual(isVariableScheduleProfile({ variableHours: true }), true);
assert.strictEqual(isVariableScheduleProfile({ hasNoRoster: true }), true);
assert.strictEqual(isVariableScheduleProfile({ scheduleType: 'flexible' }), true);
assert.strictEqual(isVariableScheduleProfile({ scheduleType: 'variable' }), true);
assert.strictEqual(isVariableScheduleProfile({ noMonthlySchedule: false, scheduleType: 'fixed' }), false);
assert.strictEqual(isVariableScheduleProfile(null), false);

// ── Test 2: Exact 30-employee scenario (23 approved + 7 variable => none must be 0!) ──
const orgSettings = {
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPeriodType: 'custom_range'
};

const fixedApprovedEmps = Array.from({ length: 23 }, (_, i) => ({
  id: `emp_fixed_${i + 1}`,
  code: String(101 + i),
  name: `صيدلي ${i + 1}`,
  branchId: 'branch_1',
  status: 'على رأس العمل',
  noMonthlySchedule: false
}));

const variableEmps = [
  { id: 'emp_var_1', code: '104', name: 'ادهم هجرس', branchId: 'branch_1', status: 'على رأس العمل', noMonthlySchedule: true, weeklyRestDays: ['الجمعة'] },
  { id: 'emp_var_2', code: '111', name: 'اسلام', branchId: 'branch_1', status: 'على رأس العمل', noMonthlySchedule: true },
  { id: 'emp_var_3', code: '112', name: 'الحضري', branchId: 'branch_2', status: 'على رأس العمل', noMonthlySchedule: true },
  { id: 'emp_var_4', code: '1148', name: 'سوما', branchId: 'branch_3', status: 'على رأس العمل', noMonthlySchedule: 'true' },
  { id: 'emp_var_5', code: '1149', name: 'تقى', branchId: 'branch_2', status: 'على رأس العمل', isVariableHours: true },
  { id: 'emp_var_6', code: '1154', name: 'اسلام رضا', branchId: 'branch_2', status: 'على رأس العمل', scheduleType: 'flexible' },
  { id: 'emp_var_7', code: '1158', name: 'كريم', branchId: 'branch_3', status: 'على رأس العمل', hasNoRoster: true }
];

const approvedRosters = fixedApprovedEmps.map((emp) => ({
  id: `roster_${emp.id}_2026-11`,
  employeeId: emp.id,
  branchId: emp.branchId,
  month: '2026-11',
  status: 'approved',
  schedule: {
    'السبت': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
    'الجمعة': { type: 'off', isOff: true, hours: 0 }
  }
}));

const baseState = {
  orgSettings,
  employees: [...fixedApprovedEmps, ...variableEmps],
  rosters: approvedRosters,
  requests: [],
  secondments: []
};

const baseStats = computeRosterStatusStats(baseState.employees, {
  selectedBranch: '',
  selectedMonth: '2026-11',
  state: baseState
});

assert.strictEqual(baseStats.activeTotal, 30, 'activeTotal must be 30');
assert.strictEqual(baseStats.approved, 23, 'approved must be 23');
assert.strictEqual(baseStats.pending, 0, 'pending must be 0');
assert.strictEqual(baseStats.variableSchedule, 7, 'variableSchedule must be 7');
assert.strictEqual(baseStats.none, 0, 'none (unapproved) must be 0 — variable schedule employees must NEVER count as unapproved');
assert.strictEqual(baseStats.requiredRosterTotal, 23, 'requiredRosterTotal must be 23');

// ── Test 3: Mixed statuses + resigned employee + secondments + branch filtering ──
const unapprovedFixedEmp = {
  id: 'emp_missing',
  code: '9001',
  name: 'موظف بدون جدول فعلي',
  branchId: 'branch_1',
  status: 'على رأس العمل',
  noMonthlySchedule: false
};
const pendingFixedEmp = {
  id: 'emp_pending',
  code: '9002',
  name: 'موظف قيد المراجعة',
  branchId: 'branch_1',
  status: 'على رأس العمل',
  noMonthlySchedule: false
};
const secondedAwayEmp = {
  id: 'emp_seconded',
  code: '9003',
  name: 'موظف منتدب لفرع آخر',
  branchId: 'branch_1',
  status: 'على رأس العمل',
  noMonthlySchedule: false
};
const resignedVarEmp = {
  id: 'emp_resigned',
  code: '9004',
  name: 'مستقيل متغير',
  branchId: 'branch_1',
  status: 'تم الاستقالة',
  noMonthlySchedule: true
};

const mixedState = {
  orgSettings,
  employees: [...fixedApprovedEmps, ...variableEmps, unapprovedFixedEmp, pendingFixedEmp, secondedAwayEmp, resignedVarEmp],
  rosters: approvedRosters,
  requests: [
    {
      id: 'req_pending_roster',
      employeeId: pendingFixedEmp.id,
      branchId: 'branch_1',
      type: 'roster_update',
      status: 'pending',
      month: '2026-11'
    }
  ],
  secondments: [
    {
      id: 'sec_1',
      employeeId: secondedAwayEmp.id,
      targetBranchId: 'branch_2',
      targetBranchName: 'فرع 2',
      month: '2026-11',
      scheduleType: 'variable',
      status: 'ACTIVE',
      startDate: '2026-10-21',
      endDate: '2026-11-20'
    }
  ]
};

const allBranchMixed = computeRosterStatusStats(mixedState.employees, {
  selectedBranch: '',
  selectedMonth: '2026-11',
  state: mixedState
});

assert.strictEqual(allBranchMixed.activeTotal, 33, 'Resigned employee excluded');
assert.strictEqual(allBranchMixed.approved, 23);
assert.strictEqual(allBranchMixed.pending, 1);
assert.strictEqual(allBranchMixed.variableSchedule, 8, '7 profile variable + 1 active variable secondment');
assert.strictEqual(allBranchMixed.none, 1, 'Only truly unapproved fixed employee counts in none');
assert.strictEqual(
  allBranchMixed.approved + allBranchMixed.pending + allBranchMixed.variableSchedule + allBranchMixed.none + allBranchMixed.secondedAway,
  allBranchMixed.activeTotal,
  'Buckets must partition activeTotal completely'
);

const branch1Stats = computeRosterStatusStats(mixedState.employees, {
  selectedBranch: 'branch_1',
  selectedMonth: '2026-11',
  state: mixedState
});

assert.strictEqual(branch1Stats.activeTotal, 28, '23 fixed + 2 variable in branch_1 + 1 unapproved + 1 pending + 1 seconded away from branch_1');
assert.strictEqual(branch1Stats.approved, 23);
assert.strictEqual(branch1Stats.pending, 1);
assert.strictEqual(branch1Stats.variableSchedule, 2);
assert.strictEqual(branch1Stats.secondedAway, 1);
assert.strictEqual(branch1Stats.none, 1, 'Seconded-away employee must NOT count in none');
assert.strictEqual(classifyEmployeeRosterStatus(secondedAwayEmp, 'branch_1', '2026-11', mixedState).key, 'seconded_away');
assert.strictEqual(doesEmployeeMatchRosterBranch(variableEmps[2], 'branch_1', '2026-11', mixedState), false);

// ── Test 4: Source Integration Guards ──
const rosterModuleSrc = fs.readFileSync(new URL('../src/components/roster/RosterModule.jsx', import.meta.url), 'utf8');
assert(rosterModuleSrc.includes('computeRosterStatusStats'), 'RosterModule must use computeRosterStatusStats');
assert(rosterModuleSrc.includes('classifyEmployeeRosterStatus'), 'RosterModule must use classifyEmployeeRosterStatus');
assert(rosterModuleSrc.includes('rosterStats.variableSchedule'), 'RosterModule must render variableSchedule KPI card separately');

const previewModalSrc = fs.readFileSync(new URL('../src/components/roster/RosterPreviewModal.jsx', import.meta.url), 'utf8');
assert(previewModalSrc.includes('isVariableScheduleProfile(currentEmployee)'), 'RosterPreviewModal must check isVariableScheduleProfile');

const branchRosterSrc = fs.readFileSync(new URL('../src/components/branches/BranchMonthlyRosterModule.jsx', import.meta.url), 'utf8');
assert(branchRosterSrc.includes('isVariableScheduleProfile('), 'BranchMonthlyRosterModule must check isVariableScheduleProfile');

console.log('✅ All 4 Roster Variable-Schedule vs Unapproved Separation test suites passed!');
