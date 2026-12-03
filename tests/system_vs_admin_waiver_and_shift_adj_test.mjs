import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';

describe('System Automatic vs Admin Manual Waivers & Shift Adjustment Penalty Application Suite', () => {
  const mockEmp = {
    id: 'emp_test_107',
    code: '107',
    name: 'عبد الرحمن حسام الدين',
    salary: 6000,
    baseSalary: 6000,
    branchId: 'branch_main',
    branchesDetails: [{ branchId: 'branch_main', baseSalary: 6000, shiftHours: 8 }]
  };

  const mockRoster = {
    id: 'roster_1',
    employeeId: 'emp_test_107',
    branchId: 'branch_main',
    schedule: {
      '2026-11-01': { type: 'shift', isOff: false, start: '10:00', end: '18:00', hours: 8 },
      '2026-11-02': { type: 'shift', isOff: false, start: '10:00', end: '18:00', hours: 8 },
      '2026-11-03': { type: 'shift', isOff: false, start: '10:00', end: '18:00', hours: 8 },
      '2026-11-04': { type: 'shift', isOff: false, start: '10:00', end: '18:00', hours: 8 },
      '2026-11-05': { type: 'shift', isOff: false, start: '10:00', end: '18:00', hours: 8 }
    }
  };

  it('1. Shift Adjustment: compares actual punch against approved shift start and applies late policy on late punch', () => {
    // 2026-11-01: Shift adjusted from 10:00 to 08:00
    // Employee arrives at 08:40 (40 mins late after 08:00 -> tier 31-60, Occ 1)
    // 2026-11-02: Shift adjusted from 10:00 to 08:00
    // Employee arrives at 08:35 (35 mins late after 08:00 -> tier 31-60, Occ 2 -> should deduct 60 mins!)
    // 2026-11-03: Shift adjusted from 10:00 to 08:00
    // Employee arrives at 07:55 (early/on time -> 0 mins late -> no incident!)
    const shifts = [
      { id: 's1', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-01', timeIn: '08:40', timeOut: '18:00' },
      { id: 's2', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-02', timeIn: '08:35', timeOut: '18:00' },
      { id: 's3', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-03', timeIn: '07:55', timeOut: '18:00' }
    ];

    const requests = [
      {
        id: 'REQ-ADJ-1',
        type: 'shift_adjustment',
        employeeId: 'emp_test_107',
        status: 'approved',
        date: '2026-11-01',
        newStartTime: '08:00',
        newEndTime: '18:00'
      },
      {
        id: 'REQ-ADJ-2',
        type: 'shift_adjustment',
        employeeId: 'emp_test_107',
        status: 'approved',
        date: '2026-11-02',
        newStartTime: '08:00',
        newEndTime: '18:00'
      },
      {
        id: 'REQ-ADJ-3',
        type: 'shift_adjustment',
        employeeId: 'emp_test_107',
        status: 'approved',
        date: '2026-11-03',
        newStartTime: '08:00',
        newEndTime: '18:00'
      }
    ];

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_main', name: 'الفرع الرئيسي' }],
      rosters: [mockRoster],
      shifts,
      requests,
      latePenaltyIncidents: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_test_107', state });
    
    // Day 3 had no lateness, so only Day 1 and Day 2 should generate incidents
    assert.equal(res.incidents.length, 2);

    const [inc1, inc2] = res.incidents;

    // Day 1: 40 mins late relative to 08:00 -> tier 31-60, Occurrence 1 (Policy free grace)
    assert.equal(inc1.date, '2026-11-01');
    assert.equal(inc1.lateMinutes, 40);
    assert.equal(inc1.tierKey, 'late_31_60');
    assert.equal(inc1.occurrenceNumber, 1);
    assert.equal(inc1.waiverType, 'system');
    assert.equal(inc1.waiverSource, 'system_policy');
    assert.equal(inc1.actionType, 'grace');
    assert.equal(inc1.deductionMinutes, 0);

    // Day 2: 35 mins late relative to 08:00 -> tier 31-60, Occurrence 2 (Policy deduction: 60 mins!)
    assert.equal(inc2.date, '2026-11-02');
    assert.equal(inc2.lateMinutes, 35);
    assert.equal(inc2.tierKey, 'late_31_60');
    assert.equal(inc2.occurrenceNumber, 2);
    assert.equal(inc2.waiverType, null);
    assert.equal(inc2.actionType, 'deduction');
    assert.equal(inc2.deductionMinutes, 60);
    assert.ok(inc2.penaltyAmount > 0);
  });

  it('2. Clear attribution between System Permission vs Admin Manual Override', () => {
    const shifts = [
      { id: 's1', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-01', timeIn: '10:45', timeOut: '18:00' },
      { id: 's2', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-02', timeIn: '10:50', timeOut: '18:00', latePenaltyWaived: true, waiveReason: 'استثناء إداري من مدير الفرع' }
    ];

    const requests = [
      {
        id: 'perm_1',
        type: 'permission',
        permType: 'late',
        status: 'approved',
        employeeId: 'emp_test_107',
        date: '2026-11-01',
        startTime: '10:00',
        endTime: '11:00',
        reason: 'ظرف طارئ'
      }
    ];

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_main', name: 'الفرع الرئيسي' }],
      rosters: [mockRoster],
      shifts,
      requests,
      latePenaltyIncidents: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_test_107', state });
    assert.equal(res.incidents.length, 2);

    const [inc1, inc2] = res.incidents;

    // Day 1: Approved permission -> System permission waiver
    assert.equal(inc1.date, '2026-11-01');
    assert.equal(inc1.waiverType, 'system');
    assert.equal(inc1.waiverSource, 'system_permission');
    assert.equal(inc1.status, 'approved_permission_exempt');
    assert.equal(inc1.deductionMinutes, 0);

    // Day 2: Documented admin waiver -> Admin manual override
    assert.equal(inc2.date, '2026-11-02');
    assert.equal(inc2.waiverType, 'admin');
    assert.equal(inc2.waiverSource, 'admin_manual_override');
    assert.equal(inc2.status, 'cancelled');
    assert.equal(inc2.deductionMinutes, 0);
    assert.equal(inc2.cancellationReason, 'استثناء إداري من مدير الفرع');
  });

  it('3. Spurious legacy latePenaltyExempt flag without documentation is not treated as admin waiver', () => {
    // A shift that had a ghost latePenaltyExempt: true, but no waiveReason, no modifiedBy, no requests
    const shifts = [
      { id: 's1', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-01', timeIn: '10:45', timeOut: '18:00', latePenaltyExempt: true }, // Occ 1 in 31-60 -> policy grace
      { id: 's2', employeeId: 'emp_test_107', branchId: 'branch_main', date: '2026-11-02', timeIn: '10:40', timeOut: '18:00', latePenaltyExempt: true }  // Occ 2 in 31-60 -> policy deduction!
    ];

    const state = {
      employees: [mockEmp],
      branches: [{ id: 'branch_main', name: 'الفرع الرئيسي' }],
      rosters: [mockRoster],
      shifts,
      requests: [],
      latePenaltyIncidents: []
    };

    const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_test_107', state });
    assert.equal(res.incidents.length, 2);

    const [inc1, inc2] = res.incidents;

    // Occ 1: gets system policy grace (not admin cancellation)
    assert.equal(inc1.occurrenceNumber, 1);
    assert.equal(inc1.waiverType, 'system');
    assert.equal(inc1.waiverSource, 'system_policy');
    assert.equal(inc1.deductionMinutes, 0);

    // Occ 2: gets policy deduction (60 mins), ghost flag did NOT waive it!
    assert.equal(inc2.occurrenceNumber, 2);
    assert.equal(inc2.waiverType, null);
    assert.equal(inc2.actionType, 'deduction');
    assert.equal(inc2.deductionMinutes, 60);
  });
});
