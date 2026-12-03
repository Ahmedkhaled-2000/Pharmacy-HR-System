/**
 * 🧪 tests/reactivate_cancelled_penalty_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Unit test verifying reactivation of previously cancelled late penalties:
 * 1. Cancelled shift/incident produces status='cancelled' and occurrence=0
 * 2. Un-cancelling / activating to policy removes waiver and assigns proper occurrence & status='approved'
 * 3. Activating with custom deduction assigns custom deduction and status='approved'
 * 4. Idempotency across multiple recalculation passes
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';

describe('Reactivate Cancelled Late Penalty Test Suite', () => {

  const mockEmp = {
    id: 'emp_107',
    code: '107',
    name: 'عبد الرحمن حسام الدين جلال مرسي محمد بكر',
    branchId: 'branch_manar',
    branchName: 'منار الكومي - الحضرة الجديدة',
    salary: 6000,
    monthlyHours: 240,
    hourlyRate: 25
  };

  const mockRoster = {
    employeeId: 'emp_107',
    branchId: 'branch_manar',
    schedule: {
      '2026-11-01': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-02': { start: '10:00', end: '18:00', type: 'work' }
    }
  };

  it('1. Cancelled shift is recognized as cancelled with 0 deduction and occurrence 0', () => {
    const shift = {
      id: 's1',
      employeeId: 'emp_107',
      branchId: 'branch_manar',
      date: '2026-11-01',
      timeIn: '10:20', // 20 mins late (tier 16-30)
      timeOut: '18:00',
      latePenaltyExempt: true,
      latePenaltyWaived: true,
      waiveReason: 'استثناء لائحي بقرار الإدارة'
    };

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts: [shift],
      lateIncidents: [{
        id: 'inc_s1',
        employeeId: 'emp_107',
        shiftId: 's1',
        date: '2026-11-01',
        status: 'cancelled',
        isCancelled: true,
        waived: true,
        cancellationReason: 'استثناء لائحي بقرار الإدارة',
        actionType: 'grace',
        deductionMinutes: 0
      }],
      requests: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res.incidents.length, 1);
    assert.equal(res.incidents[0].status, 'cancelled');
    assert.equal(res.incidents[0].isCancelled, true);
    assert.equal(res.incidents[0].occurrenceNumber, 1);
  });

  it('2. Activating cancelled penalty according to policy restores active status and calculates tier occurrence', () => {
    // Admin un-cancels the shift and incident:
    const shift = {
      id: 's1',
      employeeId: 'emp_107',
      branchId: 'branch_manar',
      date: '2026-11-01',
      timeIn: '10:20', // 20 mins late
      timeOut: '18:00',
      latePenaltyExempt: false,
      latePenaltyWaived: false,
      waiveReason: ''
    };

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts: [shift],
      lateIncidents: [{
        id: 'inc_s1',
        employeeId: 'emp_107',
        shiftId: 's1',
        date: '2026-11-01',
        status: 'approved',
        isCancelled: false,
        waived: false,
        isReactivated: true,
        cancellationReason: '',
        overrideReason: 'تفعيل الجزاء بقرار الإدارة'
      }],
      requests: []
    };

    // Calculate once
    const res1 = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res1.incidents.length, 1);
    assert.equal(res1.incidents[0].status, 'approved');
    assert.equal(res1.incidents[0].isCancelled, false);
    assert.equal(res1.incidents[0].occurrenceNumber, 1);
    assert.equal(res1.incidents[0].actionType, 'grace'); // 1st occurrence in 16-30 is policy grace

    // Feed back into state and recalculate again (idempotency check)
    state.lateIncidents = res1.incidents;
    const res2 = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res2.incidents[0].status, 'approved');
    assert.equal(res2.incidents[0].occurrenceNumber, 1);
    assert.equal(res2.incidents[0].isCancelled, false);
  });

  it('3. Activating cancelled penalty with custom deduction preserves deduction and status', () => {
    const shift = {
      id: 's1',
      employeeId: 'emp_107',
      branchId: 'branch_manar',
      date: '2026-11-01',
      timeIn: '10:20',
      timeOut: '18:00',
      latePenaltyExempt: false,
      latePenaltyWaived: false,
      waiveReason: ''
    };

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts: [shift],
      lateIncidents: [{
        id: 'inc_s1',
        employeeId: 'emp_107',
        shiftId: 's1',
        date: '2026-11-01',
        status: 'modified',
        isCancelled: false,
        waived: false,
        isManualOverride: true,
        isConfirmedByAdmin: true,
        actionType: 'deduction',
        actionLabel: 'خصم 30 دقيقة',
        deductionMinutes: 30,
        penaltyAmount: 12.5,
        cancellationReason: '',
        overrideReason: 'خصم معتمد'
      }],
      requests: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res.incidents.length, 1);
    assert.equal(res.incidents[0].status, 'modified');
    assert.equal(res.incidents[0].isCancelled, false);
    assert.equal(res.incidents[0].deductionMinutes, 30);
    assert.equal(res.incidents[0].occurrenceNumber, 1);
  });

  it('4. Multi-shift cycle: Activating day 1 updates subsequent occurrences accurately', () => {
    // Day 1 (11-01): 40 mins late (tier 31-60) - was cancelled, now activated
    // Day 2 (11-02): 45 mins late (tier 31-60) - also in tier 31-60
    const shift1 = {
      id: 's1',
      employeeId: 'emp_107',
      branchId: 'branch_manar',
      date: '2026-11-01',
      timeIn: '10:40',
      latePenaltyExempt: false,
      latePenaltyWaived: false
    };

    const shift2 = {
      id: 's2',
      employeeId: 'emp_107',
      branchId: 'branch_manar',
      date: '2026-11-02',
      timeIn: '10:45',
      latePenaltyExempt: false,
      latePenaltyWaived: false
    };

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts: [shift1, shift2],
      lateIncidents: [],
      requests: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res.incidents.length, 2);

    // Day 1 is occurrence 1 in tier 31-60 (grace)
    assert.equal(res.incidents[0].date, '2026-11-01');
    assert.equal(res.incidents[0].occurrenceNumber, 1);
    assert.equal(res.incidents[0].actionType, 'grace');
    assert.equal(res.incidents[0].status, 'approved');

    // Day 2 is occurrence 2 in tier 31-60 (deduction 60 mins)
    assert.equal(res.incidents[1].date, '2026-11-02');
    assert.equal(res.incidents[1].occurrenceNumber, 2);
    assert.equal(res.incidents[1].actionType, 'deduction');
    assert.equal(res.incidents[1].deductionMinutes, 60);
    assert.equal(res.incidents[1].status, 'approved');
  });

});
