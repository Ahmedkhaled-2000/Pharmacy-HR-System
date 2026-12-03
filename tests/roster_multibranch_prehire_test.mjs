import assert from 'assert';
import { getCycleDateRange, getActivePayrollMonth } from '../src/utils/periodEngine.js';
import { getEmployeeDaySchedule, normalizeDateStr, getResolvedEmployeeRoster } from '../src/utils/rosterEngine.js';

console.log('🧪 Starting Roster Multi-Branch Preview & Pre-Hire Governance Verification...');

// ── Test 1: Pre-Hire Governance Lock ──
const newHireEmp = {
  id: 'emp_11',
  code: '11',
  name: 'أحمد خالد',
  hireDate: '2026-11-19',
  branchId: 'branch_1',
  branchName: 'الفرع الرئيسي',
  workHoursPerDay: 8
};

const orgSettings = {
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20,
  payrollPeriodType: 'custom_range'
};

const cycleRange = getCycleDateRange('2026-11', orgSettings);
console.log(`✓ Cycle Range for 2026-11: ${cycleRange.startDate} -> ${cycleRange.endDate}`);
assert.strictEqual(cycleRange.startDate, '2026-10-21', 'Cycle start date must be 2026-10-21');
assert.strictEqual(cycleRange.endDate, '2026-11-20', 'Cycle end date must be 2026-11-20');

const stateMock = {
  orgSettings,
  branches: [{ id: 'branch_1', name: 'الفرع الرئيسي' }],
  employees: [newHireEmp],
  rosters: [
    {
      id: 'roster_11_2026-11',
      employeeId: 'emp_11',
      month: '2026-11',
      status: 'approved',
      schedule: {
        '2026-10-21': { type: 'shift', start: '08:00', end: '16:00', hours: 8 },
        '2026-11-19': { type: 'shift', start: '08:00', end: '16:00', hours: 8 },
        '2026-11-20': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
      }
    }
  ],
  requests: []
};

// 1.1: Verify day before hire date is strictly locked
const preHireSchedule = getEmployeeDaySchedule(newHireEmp.id, '2026-10-21', stateMock, 'branch_1');
console.log('✓ Pre-hire day schedule (2026-10-21):', preHireSchedule);
assert.strictEqual(preHireSchedule.isPreHire, true, 'Pre-hire day must have isPreHire=true');
assert.strictEqual(preHireSchedule.type, 'off', 'Pre-hire day must be type=off');
assert.strictEqual(preHireSchedule.hours, 0, 'Pre-hire day must have 0 hours');
assert.match(preHireSchedule.label, /خارج نطاق التعاقد/, 'Pre-hire day label must state خارج نطاق التعاقد');

// 1.2: Verify official hire date itself is active and scheduled
const hireDaySchedule = getEmployeeDaySchedule(newHireEmp.id, '2026-11-19', stateMock, 'branch_1');
console.log('✓ Hire date schedule (2026-11-19):', hireDaySchedule);
assert.strictEqual(hireDaySchedule.isPreHire, undefined, 'Hire day must NOT be pre-hire');
assert.strictEqual(hireDaySchedule.type, 'shift', 'Hire day must be active shift');
assert.strictEqual(hireDaySchedule.start, '08:00', 'Hire day check-in must match schedule');

// ── Test 2: Multi-Branch Employee Schedule Partitioning ──
const multiBranchEmp = {
  id: 'emp_113',
  code: '113',
  name: 'بلال محمد صبحي عبد الحميد',
  nickname: 'بلال',
  branchId: 'b_emad',
  primaryBranchId: 'b_emad',
  workHoursPerDay: 8,
  branchesDetails: [
    {
      branchId: 'b_emad',
      branchName: 'عماد القيم - المخزن',
      workHoursPerDay: 8,
      schedule: {
        '2026-11-01': { type: 'shift', start: '13:00', end: '21:00', hours: 8, branchId: 'b_emad', branchName: 'عماد القيم - المخزن' },
        'sunday': { type: 'shift', start: '13:00', end: '21:00', hours: 8 }
      }
    },
    {
      branchId: 'b_medina',
      branchName: 'المدينه الجامعيه - عزبه سعد',
      workHoursPerDay: 8,
      schedule: {
        '2026-11-01': { type: 'off', isOff: true, hours: 0, branchId: 'b_medina', branchName: 'المدينه الجامعيه - عزبه سعد' },
        'sunday': { type: 'off', isOff: true, hours: 0 }
      }
    }
  ]
};

const multiBranchState = {
  orgSettings,
  branches: [
    { id: 'b_emad', name: 'عماد القيم - المخزن' },
    { id: 'b_medina', name: 'المدينه الجامعيه - عزبه سعد' }
  ],
  employees: [multiBranchEmp],
  rosters: [
    {
      id: 'roster_113_emad_2026-11',
      employeeId: 'emp_113',
      branchId: 'b_emad',
      month: '2026-11',
      status: 'approved',
      schedule: {
        '2026-11-01': { type: 'shift', start: '13:00', end: '21:00', hours: 8, branchId: 'b_emad', branchName: 'عماد القيم - المخزن' }
      }
    },
    {
      id: 'roster_113_medina_2026-11',
      employeeId: 'emp_113',
      branchId: 'b_medina',
      month: '2026-11',
      status: 'approved',
      schedule: {
        '2026-11-01': { type: 'off', isOff: true, hours: 0, branchId: 'b_medina', branchName: 'المدينه الجامعيه - عزبه سعد' }
      }
    }
  ],
  requests: []
};

// 2.1: Query schedule specifically for branch "عماد القيم"
const emadSched = getEmployeeDaySchedule(multiBranchEmp.id, '2026-11-01', multiBranchState, 'b_emad');
console.log('✓ Branch b_emad schedule (2026-11-01):', emadSched);
assert.strictEqual(emadSched.type, 'shift', 'b_emad must have shift');
assert.strictEqual(emadSched.start, '13:00', 'b_emad start must be 13:00');
assert.strictEqual(emadSched.end, '21:00', 'b_emad end must be 21:00');

// 2.2: Query schedule specifically for branch "المدينة الجامعية"
const medinaSched = getEmployeeDaySchedule(multiBranchEmp.id, '2026-11-01', multiBranchState, 'b_medina');
console.log('✓ Branch b_medina schedule (2026-11-01):', medinaSched);
assert.strictEqual(medinaSched.isOff, true, 'b_medina must be off');

console.log('🎉 ALL TESTS PASSED SUCCESSFULLY! 100% Verified.');
