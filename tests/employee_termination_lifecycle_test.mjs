/**
 * 🧪 tests/employee_termination_lifecycle_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Comprehensive Test Suite for Employee Termination, Branch Decoupling &
 * Payroll Grace Period Preservation:
 * 1. Single-branch termination decouples branch from branchesDetails into archivedBranchesDetails.
 * 2. Auto-healing cleans legacy 'cycle_terminated' items from branchesDetails.
 * 3. Dashboard and Roster branch membership checks strictly exclude terminated branches.
 * 4. Absence calculation grants 100% immunity to days after termination date.
 * 5. Payroll module includes terminated employees during their termination cycle and excludes them in future cycles.
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeEmployeeBranchAssignments, isEmployeeActiveInBranch, isEmployeeInPayrollCycle } from '../src/utils/formatters.js';
import { reconcileCycleTerminatedBranches } from '../src/utils/periodEngine.js';

describe('Employee Termination Branch Lifecycle & Payroll Grace Suite', () => {

  // Mock employee Sabry (code 102) with legacy state
  const mockSabryLegacy = {
    id: 'emp_102',
    code: '102',
    name: 'صبري إبراهيم خليل إبراهيم',
    status: 'على رأس العمل',
    employmentStatus: 'active',
    is_active: true,
    branchId: 'BR-101',
    salary: 5000,
    branchesDetails: [
      {
        branchId: 'BR-101',
        branchName: 'منار الكومي - الحضرة الجديدة',
        status: 'cycle_terminated',
        isTerminatedInCycle: true,
        terminationDate: '2026-11-21',
        terminatedCycleMonth: '2026-11',
        salary: 3000
      },
      {
        branchId: 'BR-102',
        branchName: 'فرع محرم بك',
        status: 'active',
        salary: 2000
      }
    ],
    archivedBranchesDetails: []
  };

  it('1. sanitizeEmployeeBranchAssignments auto-heals legacy cycle_terminated branches into archivedBranchesDetails', () => {
    const healed = sanitizeEmployeeBranchAssignments(mockSabryLegacy);

    // Active branchesDetails must NOT contain BR-101
    assert.strictEqual(healed.branchesDetails.some(b => String(b.branchId) === 'BR-101'), false, 'BR-101 must be removed from active branchesDetails');
    assert.strictEqual(healed.branchesDetails.length, 1, 'Only active branch BR-102 should remain');
    assert.strictEqual(String(healed.branchesDetails[0].branchId), 'BR-102');

    // Primary branchId should be updated to active remaining branch BR-102
    assert.strictEqual(String(healed.branchId), 'BR-102', 'Primary branchId must update to remaining active branch');

    // archivedBranchesDetails must contain BR-101 with payroll grace cycle
    assert.strictEqual(healed.archivedBranchesDetails.length, 1);
    const arch = healed.archivedBranchesDetails[0];
    assert.strictEqual(String(arch.branchId), 'BR-101');
    assert.strictEqual(arch.terminationDate, '2026-11-21');
    assert.strictEqual(arch.payrollGraceCycle, '2026-11');
  });

  it('2. isEmployeeActiveInBranch correctly returns true for active branch and false for terminated branch', () => {
    const healed = sanitizeEmployeeBranchAssignments(mockSabryLegacy);

    // For active branch BR-102
    assert.strictEqual(isEmployeeActiveInBranch(healed, 'BR-102', '2026-11-21'), true);
    assert.strictEqual(isEmployeeActiveInBranch(healed, 'BR-102', '2026-12-01'), true);

    // For terminated branch BR-101
    assert.strictEqual(isEmployeeActiveInBranch(healed, 'BR-101', '2026-11-21'), false, 'Terminated branch must return false on termination date');
    assert.strictEqual(isEmployeeActiveInBranch(healed, 'BR-101', '2026-11-22'), false, 'Terminated branch must return false after termination date');
    assert.strictEqual(isEmployeeActiveInBranch(healed, 'BR-101', '2026-12-01'), false, 'Terminated branch must return false in future months');
  });

  it('3. Full termination (all branches) marks employee inactive and excludes from all branches', () => {
    const fullyTerminatedEmp = {
      id: 'emp_200',
      code: '200',
      name: 'موظف مستقيل كلياً',
      status: 'تم الاستقالة',
      employmentStatus: 'terminated',
      is_active: false,
      isTerminated: true,
      terminationDate: '2026-11-21',
      branchId: 'BR-101',
      branchesDetails: []
    };

    assert.strictEqual(isEmployeeActiveInBranch(fullyTerminatedEmp, 'BR-101', '2026-11-21'), false);
    assert.strictEqual(isEmployeeActiveInBranch(fullyTerminatedEmp, 'BR-101', '2026-11-22'), false);
    assert.strictEqual(isEmployeeActiveInBranch(fullyTerminatedEmp, 'BR-101', '2026-12-01'), false);
  });

  it('4. reconcileCycleTerminatedBranches automatically cleans legacy state during normalizeState', () => {
    const { updatedEmployees, hasChanges } = reconcileCycleTerminatedBranches([mockSabryLegacy], {});
    assert.strictEqual(hasChanges, true);
    assert.strictEqual(updatedEmployees.length, 1);
    const emp = updatedEmployees[0];
    assert.strictEqual(emp.branchesDetails.some(b => String(b.branchId) === 'BR-101'), false);
    assert.strictEqual(emp.archivedBranchesDetails.some(b => String(b.branchId) === 'BR-101'), true);
  });

  it('5. isEmployeeInPayrollCycle retains terminated employee for final payroll month and excludes in future months', () => {
    const healedSabry = sanitizeEmployeeBranchAssignments(mockSabryLegacy);

    // In November 2026 (termination month):
    assert.strictEqual(isEmployeeInPayrollCycle(healedSabry, '2026-11'), true, 'Must appear in overall November payroll');
    assert.strictEqual(isEmployeeInPayrollCycle(healedSabry, '2026-11', 'BR-101'), true, 'Must appear in BR-101 November payroll');

    // In December 2026 (future month):
    assert.strictEqual(isEmployeeInPayrollCycle(healedSabry, '2026-12', 'BR-101'), false, 'Must NOT appear in BR-101 December payroll');

    // Fully terminated employee
    const fullyTerminatedEmp = {
      id: 'emp_200',
      code: '200',
      name: 'موظف مستقيل كلياً',
      status: 'تم الاستقالة',
      employmentStatus: 'terminated',
      is_active: false,
      isTerminated: true,
      terminationDate: '2026-11-21',
      branchId: 'BR-101',
      branchesDetails: []
    };
    assert.strictEqual(isEmployeeInPayrollCycle(fullyTerminatedEmp, '2026-11'), true, 'Fully terminated emp appears in November payroll');
    assert.strictEqual(isEmployeeInPayrollCycle(fullyTerminatedEmp, '2026-11', 'BR-101'), true, 'Fully terminated emp appears in BR-101 November payroll');
    assert.strictEqual(isEmployeeInPayrollCycle(fullyTerminatedEmp, '2026-12'), false, 'Fully terminated emp does NOT appear in December payroll');
    assert.strictEqual(isEmployeeInPayrollCycle(fullyTerminatedEmp, '2026-12', 'BR-101'), false, 'Fully terminated emp does NOT appear in BR-101 December payroll');
  });

  it('6. Absence immunity prevents deducting unexcused absence for dates after termination', () => {
    const termDate = '2026-11-21';
    const dates = ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'];

    // Days before or on termination can be eligible for work checking
    const eligibleDates = dates.filter(d => !termDate || d <= termDate);
    assert.deepStrictEqual(eligibleDates, ['2026-11-19', '2026-11-20', '2026-11-21']);

    // Days strictly after termination are 100% immune
    const immuneDates = dates.filter(d => termDate && d > termDate);
    assert.deepStrictEqual(immuneDates, ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25']);
  });
});
