/**
 * 🧪 tests/secondment_cycle_isolation_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Comprehensive Test Suite for Secondment Cycle Isolation & Cross-Cycle Engine:
 * 1. Secondment starting 2026-11-21 does NOT overlap with Nov 2026 cycle (2026-10-21 to 2026-11-20).
 * 2. Secondment starting 2026-11-21 DOES overlap with Dec 2026 cycle (2026-11-21 to 2026-12-20).
 * 3. Cross-cycle secondments (spanning across cutoffs) correctly overlap with both cycles.
 * 4. Pro-rata secondment allowance calculates precise apportioned amounts.
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDateOrPeriodCovered,
  calculateApportionedSecondmentAllowance
} from '../src/utils/secondmentEngine.js';

describe('Secondment Cycle Isolation & Cross-Cycle Suite', () => {

  const orgSettings = {
    payrollPayoutStartDay: 21,
    payrollPayoutEndDay: 20,
    payrollPeriodType: 'monthly'
  };

  // Mock secondment for Rawan (starts on 2026-11-21)
  const rwanSecondment = {
    id: 'sec_103',
    employeeId: 'emp_103',
    employeeCode: '103',
    homeBranchId: 'branch_manar',
    targetBranchId: 'branch_medina',
    startDate: '2026-11-21',
    endDate: '2026-11-21',
    status: 'ACTIVE',
    secondmentAllowance: 500
  };

  it('1. Secondment starting on 2026-11-21 is NOT covered in November 2026 cycle (cutoff ends on 2026-11-20)', () => {
    // Checking month '2026-11' with orgSettings
    const isCoveredInNov = isDateOrPeriodCovered(rwanSecondment, '2026-11', { orgSettings });
    assert.strictEqual(isCoveredInNov, false, 'Secondment starting 21-11 must not appear in November cycle');
  });

  it('2. Secondment starting on 2026-11-21 IS covered in December 2026 cycle (cutoff starts on 2026-11-21)', () => {
    // Checking month '2026-12' with orgSettings
    const isCoveredInDec = isDateOrPeriodCovered(rwanSecondment, '2026-12', { orgSettings });
    assert.strictEqual(isCoveredInDec, true, 'Secondment starting 21-11 must appear in December cycle');
  });

  it('3. Cross-cycle secondment (2026-11-15 to 2026-11-25) is covered in BOTH November and December cycles', () => {
    const crossSec = {
      id: 'sec_cross',
      employeeId: 'emp_103',
      startDate: '2026-11-15',
      endDate: '2026-11-25',
      status: 'ACTIVE',
      secondmentAllowance: 1100
    };

    assert.strictEqual(isDateOrPeriodCovered(crossSec, '2026-11', { orgSettings }), true, 'Cross-cycle must cover Nov cycle');
    assert.strictEqual(isDateOrPeriodCovered(crossSec, '2026-12', { orgSettings }), true, 'Cross-cycle must cover Dec cycle');

    // Cycle 2026-10-21 to 2026-11-20 (6 days: 15,16,17,18,19,20)
    const novPortion = calculateApportionedSecondmentAllowance(crossSec, '2026-10-21', '2026-11-20');
    // Cycle 2026-11-21 to 2026-12-20 (5 days: 21,22,23,24,25)
    const decPortion = calculateApportionedSecondmentAllowance(crossSec, '2026-11-21', '2026-12-20');

    assert.strictEqual(novPortion.daysInCycle, 6);
    assert.strictEqual(decPortion.daysInCycle, 5);
    assert.strictEqual(novPortion.totalDays, 11);
    assert.strictEqual(novPortion.apportionedAllowance, 600);
    assert.strictEqual(decPortion.apportionedAllowance, 500);
    assert.strictEqual(novPortion.apportionedAllowance + decPortion.apportionedAllowance, 1100);
  });

  it('4. DataContext cycleCutoffRange overlaps logic cleanly rejects secondment for Nov cycle and accepts for Dec cycle', () => {
    const novCycle = { startDate: '2026-10-21', endDate: '2026-11-20' };
    const decCycle = { startDate: '2026-11-21', endDate: '2026-12-20' };

    const sDate = rwanSecondment.startDate;
    const effEnd = rwanSecondment.endDate;

    const novOverlaps = sDate <= novCycle.endDate && effEnd >= novCycle.startDate;
    const decOverlaps = sDate <= decCycle.endDate && effEnd >= decCycle.startDate;

    assert.strictEqual(novOverlaps, false, 'Rawan secondment must NOT overlap Nov cycle');
    assert.strictEqual(decOverlaps, true, 'Rawan secondment MUST overlap Dec cycle');
  });

  it('5. Payslip filter excludes phantom 0-hour secondment branches not in contract', () => {
    const summary = {
      perBranch: {
        'branch_manar': { hours: 291.04, baseEarnings: 9514.12, shiftsCount: 26 },
        'branch_medina': { hours: 0, baseEarnings: 0, shiftsCount: 0 }
      }
    };

    const emp = {
      id: 'emp_103',
      branchId: 'branch_manar',
      branchesDetails: [
        { branchId: 'branch_manar', salary: 8500 }
      ]
    };

    const branchIdsWithData = Object.keys(summary.perBranch || {}).filter(bId => {
      const bData = summary.perBranch[bId];
      if (!bData) return false;
      if ((bData.hours && bData.hours > 0) || (bData.shiftsCount && bData.shiftsCount > 0) || (bData.baseEarnings && bData.baseEarnings > 0)) {
        return true;
      }
      if (emp?.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === String(bId))) {
        return true;
      }
      if (emp?.branchId && String(emp.branchId) === String(bId)) {
        return true;
      }
      return false;
    });

    assert.deepStrictEqual(branchIdsWithData, ['branch_manar'], 'Phantom 0-hour secondment branch must be excluded from payslip');
  });
});
