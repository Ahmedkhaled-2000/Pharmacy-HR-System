/**
 * 🧪 tests/tier_recurrence_and_waivers_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Comprehensive Test Suite for Tier Recurrences & Waivers in Late Penalty Engine:
 * 1. Cycle recurrence (occurrenceNumber) is preserved across all incidents even when waived
 * 2. Overall cycle order (cycleOccurrenceNumber) increments chronologically
 * 3. Escalation: Un-waived occurrence 3 receives 90 min deduction (not 0 or 60)
 * 4. Interleaved tiers track independent tier counters + shared cycle counter
 * 5. 100% Idempotency across multiple recalculation passes
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';

describe('Tier Recurrences & Cycle Waivers Test Suite', () => {
  const mockEmp = {
    id: 'emp_107',
    code: '107',
    name: 'عبد الرحمن حسام الدين',
    branchId: 'branch_manar',
    branchName: 'منار الكومي',
    salary: 6000,
    monthlyHours: 240,
    hourlyRate: 25
  };

  const mockRoster = {
    employeeId: 'emp_107',
    branchId: 'branch_manar',
    schedule: {
      '2026-11-01': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-02': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-03': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-04': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-05': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-06': { start: '10:00', end: '18:00', type: 'work' },
      '2026-11-07': { start: '10:00', end: '18:00', type: 'work' }
    }
  };

  it('1. Category 31-60 retains proper occurrence sequence (1, 2, 3...) when earlier items are waived', () => {
    // 5 shifts, all in tier 31-60 (e.g. 40-50 mins late)
    // Shift 1: Waived by management
    // Shift 2: Exempted via approved permission
    // Shift 3: NOT waived (should receive occurrence 3 penalty: 90 mins deduction!)
    // Shift 4: NOT waived (occurrence 4 penalty: 90 mins deduction)
    // Shift 5: NOT waived (occurrence 5 penalty: 120 mins deduction)
    const shifts = [
      { id: 's1', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-01', timeIn: '10:40', timeOut: '18:00', latePenaltyWaived: true, waiveReason: 'إعفاء إداري' },
      { id: 's2', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-02', timeIn: '10:45', timeOut: '18:00' },
      { id: 's3', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-03', timeIn: '10:50', timeOut: '18:00' },
      { id: 's4', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-04', timeIn: '10:42', timeOut: '18:00' },
      { id: 's5', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-05', timeIn: '10:48', timeOut: '18:00' }
    ];

    const requests = [
      // Permission for day 2:
      {
        id: 'perm_s2',
        employeeId: 'emp_107',
        type: 'permission',
        date: '2026-11-02',
        status: 'approved',
        adminApproved: true,
        reason: 'إذن معتمد رسمي'
      }
    ];

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts,
      lateIncidents: [],
      requests
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res.incidents.length, 5);

    const [inc1, inc2, inc3, inc4, inc5] = res.incidents;

    // Inc 1: Waived
    assert.equal(inc1.date, '2026-11-01');
    assert.equal(inc1.occurrenceNumber, 1);
    assert.equal(inc1.cycleOccurrenceNumber, 1);
    assert.equal(inc1.status, 'cancelled');
    assert.equal(inc1.deductionMinutes, 0);

    // Inc 2: Permission exempt
    assert.equal(inc2.date, '2026-11-02');
    assert.equal(inc2.occurrenceNumber, 2);
    assert.equal(inc2.cycleOccurrenceNumber, 2);
    assert.equal(inc2.status, 'approved_permission_exempt');
    assert.equal(inc2.deductionMinutes, 0);

    // Inc 3: NOT waived -> MUST be occurrence 3 with 90 minutes deduction!
    assert.equal(inc3.date, '2026-11-03');
    assert.equal(inc3.occurrenceNumber, 3);
    assert.equal(inc3.cycleOccurrenceNumber, 3);
    assert.equal(inc3.status, 'approved');
    assert.equal(inc3.deductionMinutes, 90);

    // Inc 4: NOT waived -> Occurrence 4 with 90 minutes deduction
    assert.equal(inc4.date, '2026-11-04');
    assert.equal(inc4.occurrenceNumber, 4);
    assert.equal(inc4.cycleOccurrenceNumber, 4);
    assert.equal(inc4.status, 'approved');
    assert.equal(inc4.deductionMinutes, 90);

    // Inc 5: NOT waived -> Occurrence 5 with 120 minutes deduction
    assert.equal(inc5.date, '2026-11-05');
    assert.equal(inc5.occurrenceNumber, 5);
    assert.equal(inc5.cycleOccurrenceNumber, 5);
    assert.equal(inc5.status, 'approved');
    assert.equal(inc5.deductionMinutes, 120);
  });

  it('2. Interleaved tiers: preserves independent tier counts and monotonic cycle counter', () => {
    const shifts = [
      { id: 's1', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-01', timeIn: '10:20', timeOut: '18:00' }, // tier 16-30 (Occ 1 in 16-30, Cycle 1)
      { id: 's2', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-02', timeIn: '11:20', timeOut: '18:00' }, // tier >60   (Occ 1 in >60,   Cycle 2)
      { id: 's3', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-03', timeIn: '10:35', timeOut: '18:00', latePenaltyWaived: true }, // tier 31-60 (Occ 1 in 31-60, Cycle 3, Waived)
      { id: 's4', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-04', timeIn: '10:25', timeOut: '18:00' }, // tier 16-30 (Occ 2 in 16-30, Cycle 4)
      { id: 's5', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-05', timeIn: '11:15', timeOut: '18:00' }  // tier >60   (Occ 2 in >60,   Cycle 5)
    ];

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts,
      lateIncidents: [],
      requests: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
    assert.equal(res.incidents.length, 5);

    const [i1, i2, i3, i4, i5] = res.incidents;

    assert.equal(i1.tierKey, 'late_16_30');
    assert.equal(i1.occurrenceNumber, 1);
    assert.equal(i1.cycleOccurrenceNumber, 1);

    assert.equal(i2.tierKey, 'late_over_60');
    assert.equal(i2.occurrenceNumber, 1);
    assert.equal(i2.cycleOccurrenceNumber, 2);

    assert.equal(i3.tierKey, 'late_31_60');
    assert.equal(i3.occurrenceNumber, 1);
    assert.equal(i3.cycleOccurrenceNumber, 3);
    assert.equal(i3.status, 'cancelled');

    assert.equal(i4.tierKey, 'late_16_30');
    assert.equal(i4.occurrenceNumber, 2);
    assert.equal(i4.cycleOccurrenceNumber, 4);

    assert.equal(i5.tierKey, 'late_over_60');
    assert.equal(i5.occurrenceNumber, 2);
    assert.equal(i5.cycleOccurrenceNumber, 5);
  });

  it('3. Multi-pass Idempotency: Multiple recalculation passes yield exactly the same counts', () => {
    const shifts = [
      { id: 's1', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-01', timeIn: '10:40', timeOut: '18:00', latePenaltyWaived: true },
      { id: 's2', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-02', timeIn: '10:45', timeOut: '18:00' },
      { id: 's3', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-03', timeIn: '10:50', timeOut: '18:00' }
    ];

    let state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_manar', name: 'منار الكومي' }],
      rosters: [mockRoster],
      shifts,
      lateIncidents: [],
      requests: []
    };

    let prevIncidents = null;
    for (let p = 1; p <= 4; p++) {
      const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
      state.lateIncidents = res.incidents;
      state.requests = res.updatedRequests;

      if (prevIncidents) {
        assert.equal(res.incidents.length, prevIncidents.length);
        for (let idx = 0; idx < res.incidents.length; idx++) {
          assert.equal(res.incidents[idx].occurrenceNumber, prevIncidents[idx].occurrenceNumber);
          assert.equal(res.incidents[idx].cycleOccurrenceNumber, prevIncidents[idx].cycleOccurrenceNumber);
          assert.equal(res.incidents[idx].deductionMinutes, prevIncidents[idx].deductionMinutes);
          assert.equal(res.incidents[idx].status, prevIncidents[idx].status);
        }
      }
      prevIncidents = res.incidents;
    }
  });
});
