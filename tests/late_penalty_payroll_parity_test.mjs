import assert from 'node:assert/strict';
import {
  getResolvedEmployeeRoster
} from '../src/utils/rosterEngine.js';
import {
  recalculateEmployeeCycleLateness,
  getScheduledShiftForDate,
  getEffectiveLatePolicy
} from '../src/utils/latePenaltyEngine.js';
import {
  buildPayrollIndexes,
  computeEmployeeSummaryPure
} from '../src/utils/payrollSummaryEngine.js';
import {
  pruneStateForPayrollCycle,
  computePayrollStabilitySignatures,
  computeEmployeeDataHash
} from '../src/utils/payrollPartitionEngine.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function buildBaseState() {
  const emp = {
    id: 'emp_107',
    code: '107',
    name: 'عبد الرحمن اختبار',
    branchId: 'br_1',
    salary: 1200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [{ branchId: 'br_1', salary: 1200, workHoursPerDay: 8, workDaysPerMonth: 26 }]
  };

  const customPolicy = {
    version: '2.0',
    enabled: true,
    resetScope: 'payroll_cycle',
    tiers: [
      {
        id: 'tier_0_10',
        key: 'late_0_10',
        name: 'فئة 0 إلى 10 دقائق',
        minMinutes: 0,
        maxMinutes: 10,
        penalties: [{ occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0, isDefaultBeyond: true }]
      },
      {
        id: 'tier_11_15',
        key: 'late_11_15',
        name: 'فئة 11 إلى 15 دقيقة',
        minMinutes: 11,
        maxMinutes: 15,
        penalties: [{ occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0, isDefaultBeyond: true }]
      },
      {
        id: 'tier_16_30',
        key: 'late_16_30',
        name: 'فئة 16 إلى 30 دقيقة',
        minMinutes: 16,
        maxMinutes: 30,
        penalties: [
          { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
          { occurrence: 2, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30, isDefaultBeyond: true }
        ]
      },
      {
        id: 'tier_31_60',
        key: 'late_31_60',
        name: 'فئة 31 إلى 60 دقيقة',
        minMinutes: 31,
        maxMinutes: 60,
        penalties: [
          { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
          { occurrence: 2, action: 'deduction', label: 'خصم 180 دقيقة', deductionMinutes: 180, isDefaultBeyond: true }
        ]
      },
      {
        id: 'tier_over_60',
        key: 'late_over_60',
        name: 'فئة أكثر من 60 دقيقة',
        minMinutes: 61,
        maxMinutes: 9999,
        penalties: [
          { occurrence: 1, action: 'deduction', label: 'خصم 60 دقيقة', deductionMinutes: 60 },
          { occurrence: 2, action: 'deduction', label: 'خصم 360 دقيقة', deductionMinutes: 360, isDefaultBeyond: true }
        ]
      }
    ]
  };

  const roster = {
    id: 'roster_emp_107_2026-11',
    employeeId: 'emp_107',
    employeeCode: '107',
    branchId: 'br_1',
    month: '2026-11',
    fromDate: '2026-10-21',
    toDate: '2026-11-20',
    status: 'approved',
    isUnifiedMaster: true,
    approvedAt: '2026-10-27T13:00:00.000Z',
    schedule: {
      'السبت': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الأحد': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الاثنين': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الثلاثاء': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الأربعاء': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الخميس': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
      'الجمعة': { type: 'off', isOff: true, start: '', end: '', hours: 0 },
      '2026-10-26': { type: 'shift', start: '18:00', end: '00:00', hours: 6 }
    }
  };

  return {
    employees: [emp],
    branches: [{ id: 'br_1', name: 'الحضرة الجديدة' }],
    orgSettings: { payrollPeriodType: 'cycle', payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
    bylaws: { latePenaltyPolicy: customPolicy },
    rosters: [roster],
    shifts: [
      { id: 'sh_1', employeeId: 'emp_107', employeeCode: '107', branchId: 'br_1', date: '2026-10-26', timeIn: '18:34', timeOut: '00:01', status: 'completed' },
      { id: 'sh_2', employeeId: 'emp_107', employeeCode: '107', branchId: 'br_1', date: '2026-11-08', timeIn: '10:49', timeOut: '18:27', status: 'completed' },
      { id: 'sh_3', employeeId: 'emp_107', employeeCode: '107', branchId: 'br_1', date: '2026-11-19', timeIn: '10:16', timeOut: '18:46', status: 'completed' }
    ],
    requests: [
      {
        id: 'REQ-SHIFT-ADJ-1',
        employeeId: 'emp_107',
        employeeCode: '107',
        branchId: 'br_1',
        type: 'shift_adjustment',
        month: '2026-11',
        date: '2026-11-19',
        status: 'approved',
        adminApproved: true,
        approvedAt: '2026-11-18T10:00:00.000Z',
        schedule: { '2026-11-19': { type: 'shift', start: '10:00', end: '18:00', hours: 8 } }
      },
      // Stale approved request for 2026-10-26 which dynamically evaluates to grace (tier_31_60 #1)
      {
        id: 'req_late_inc_emp_107_2026-10-26_1834',
        employeeId: 'emp_107',
        employeeCode: '107',
        branchId: '',
        type: 'penalty',
        subType: 'lateness',
        date: '2026-10-26',
        amount: 184.56,
        deductionMinutes: 240,
        status: 'approved',
        adminApproved: true,
        source: 'late_penalty_engine'
      }
    ],
    permissionRequests: [
      {
        id: 'perm_req_1',
        employeeId: 'emp_107',
        employeeCode: '107',
        date: '2026-11-19',
        type: 'permission',
        permType: 'late',
        status: 'approved',
        adminApproved: true
      }
    ],
    lateIncidents: [],
    adjustments: [],
    loans: [],
    secondments: []
  };
}

test('1. Single-day shift_adjustment must NEVER hijack getResolvedEmployeeRoster or poison schedShiftMemo', () => {
  const state = buildBaseState();
  const idx = buildPayrollIndexes(state, '2026-11');
  const pState = idx.partitionedState;

  const resolved = getResolvedEmployeeRoster('emp_107', 'br_1', pState, '2026-11');
  assert.equal(resolved.id, 'roster_emp_107_2026-11');
  assert.equal(resolved.schedule['2026-10-26'].start, '18:00');

  const sched26 = getScheduledShiftForDate('emp_107', '2026-10-26', pState, 'br_1');
  assert.equal(sched26.start, '18:00');
});

test('2. pruneStateForPayrollCycle preserves bylaws.latePenaltyPolicy and permissionRequests for exact Worker parity', () => {
  const state = buildBaseState();
  const pruned = pruneStateForPayrollCycle(state, '2026-11');

  assert.ok(getEffectiveLatePolicy(pruned)?.tiers?.length > 0);
  assert.equal(pruned.bylaws.latePenaltyPolicy.tiers[4].penalties[1].deductionMinutes, 360);
  assert.equal(pruned.permissionRequests.length, 1);

  const rangeFilter = (d) => d >= '2026-10-21' && d <= '2026-11-20';
  const policyRecalc = recalculateEmployeeCycleLateness({
    employeeId: 'emp_107',
    cycleFilterFn: rangeFilter,
    state,
    payrollCycleId: '2026-11'
  });
  const policyActive = policyRecalc.incidents.filter((i) => !i.isCancelled && i.status !== 'cancelled' && i.status !== 'approved_permission_exempt' && i.actionType !== 'grace' && (i.deductionMinutes > 0 || i.penaltyAmount > 0));
  const policyMins = policyActive.reduce((s, i) => s + i.deductionMinutes, 0);

  const idxPruned = buildPayrollIndexes(pruned, '2026-11');
  const sumPruned = computeEmployeeSummaryPure('emp_107', idxPruned.partitionedState, { monthStr: '2026-11', indexes: idxPruned });

  const idxLive = buildPayrollIndexes(state, '2026-11');
  const sumLive = computeEmployeeSummaryPure('emp_107', idxLive.partitionedState, { monthStr: '2026-11', indexes: idxLive });

  assert.equal(sumPruned.lateDeductionMinutes, policyMins);
  assert.equal(sumLive.lateDeductionMinutes, policyMins);
  assert.equal(sumPruned.lateDeduction, sumLive.lateDeduction);
  // 2026-10-26 is grace (tier_31_60 #1), 2026-11-08 is 180m (tier_31_60 #2), 2026-11-19 is permission exempt!
  assert.equal(sumPruned.lateDeductionMinutes, 180);
  assert.equal(sumPruned.lateIncidentsCount, 1);
  assert.equal(sumPruned.lateIncidentsList[0].date, '2026-11-08');
});

test('3. Stale approved request for dynamically-grace date must NOT leak into lateIncidentsList, and standalone requests map fields cleanly', () => {
  const state = buildBaseState();
  // Ensure 2026-10-26 stale request is NOT leaked
  const idx = buildPayrollIndexes(state, '2026-11');
  const sum = computeEmployeeSummaryPure('emp_107', idx.partitionedState, { monthStr: '2026-11', indexes: idx });
  assert.ok(!sum.lateIncidentsList.some((x) => x.date === '2026-10-26'), 'Grace date 2026-10-26 should not leak via stale request');

  // Add a genuine standalone approved request on a date with no shift (2026-11-10) using engine field names
  state.requests.push({
    id: 'req_late_inc_emp_107_2026-11-10_1025',
    employeeId: 'emp_107',
    employeeCode: '107',
    branchId: 'br_1',
    type: 'penalty',
    subType: 'lateness',
    ruleTitle: 'جزاء تأخير: فئة 16 إلى 30 دقيقة (25 دقيقة - المرة 2)',
    date: '2026-11-10',
    scheduledStart: '10:00',
    actualIn: '10:25',
    latenessMinutes: 25,
    occurrenceNumber: 2,
    suggestedAction: 'خصم 30 دقيقة',
    deductionMinutes: 30,
    amount: 23.07,
    status: 'approved',
    adminApproved: true
  });

  const idx2 = buildPayrollIndexes(state, '2026-11');
  const sum2 = computeEmployeeSummaryPure('emp_107', idx2.partitionedState, { monthStr: '2026-11', indexes: idx2 });
  const row10 = sum2.lateIncidentsList.find((x) => x.date === '2026-11-10');
  assert.ok(row10, 'Standalone request should appear');
  assert.equal(row10.scheduledStartTime, '10:00');
  assert.equal(row10.actualPunchInTime, '10:25');
  assert.equal(row10.lateMinutes, 25);
  assert.equal(row10.occurrenceNumber, 2);
  assert.equal(row10.tierName, 'فئة 16 إلى 30 دقيقة');
  assert.equal(row10.actionLabel, 'خصم 30 دقيقة');
});

test('4. Cancelled and duplicate shifts do not inflate tierCounters in recalculateEmployeeCycleLateness', () => {
  const state = buildBaseState();
  state.permissionRequests = [];
  // Add a cancelled duplicate shift & a near-duplicate biometric punch on 2026-11-19
  state.shifts.push(
    { id: 'sh_3_dup', employeeId: 'emp_107', employeeCode: '107', branchId: 'br_1', date: '2026-11-19', timeIn: '10:18', timeOut: '18:46', status: 'completed' },
    { id: 'sh_3_can', employeeId: 'emp_107', employeeCode: '107', branchId: 'br_1', date: '2026-11-19', timeIn: '10:25', timeOut: '18:46', status: 'cancelled', isCancelled: true }
  );

  const res = recalculateEmployeeCycleLateness({
    employeeId: 'emp_107',
    cycleFilterFn: (d) => d >= '2026-10-21' && d <= '2026-11-20',
    state,
    payrollCycleId: '2026-11'
  });
  const nov19Incs = res.incidents.filter((i) => i.date === '2026-11-19');
  assert.equal(nov19Incs.length, 1);
  assert.equal(nov19Incs[0].occurrenceNumber, 1);
});

test('5. computePayrollStabilitySignatures and computeEmployeeDataHash react to bylaws.latePenaltyPolicy edits', () => {
  const state = buildBaseState();
  const sig1 = computePayrollStabilitySignatures(state, '2026-11');
  const idx1 = buildPayrollIndexes(state, '2026-11');
  const hash1 = computeEmployeeDataHash('emp_107', idx1.partitionedState, idx1.partition, '2026-11', null);

  state.bylaws.latePenaltyPolicy.tiers[3].penalties[1].deductionMinutes = 120;
  const sig2 = computePayrollStabilitySignatures(state, '2026-11');
  const idx2 = buildPayrollIndexes(state, '2026-11');
  const hash2 = computeEmployeeDataHash('emp_107', idx2.partitionedState, idx2.partition, '2026-11', null);

  assert.notEqual(sig1.orgPayrollSig, sig2.orgPayrollSig);
  assert.notEqual(hash1, hash2);
});

test('6. Stale higher-occurrence req_late_* in state.requests must NOT inflate recalculated incident via Math.max', () => {
  const state = buildBaseState();
  state.permissionRequests = [];
  // 2026-11-08 dynamically evaluates to tier_31_60 occ #2 => 180m (138.42)
  // Add a stale matching request for 2026-11-08 from an older occurrence with 360m (276.84)
  state.requests.push({
    id: 'req_late_inc_emp_107_2026-11-08_1049',
    employeeId: 'emp_107',
    employeeCode: '107',
    branchId: 'br_1',
    type: 'penalty',
    subType: 'lateness',
    date: '2026-11-08',
    deductionMinutes: 360,
    impactVal: 360,
    amount: 276.84,
    status: 'approved',
    adminApproved: true,
    isManualOverride: false
  });

  const idx = buildPayrollIndexes(state, '2026-11');
  const sum = computeEmployeeSummaryPure('emp_107', idx.partitionedState, { monthStr: '2026-11', indexes: idx });
  const row08 = sum.lateIncidentsList.find((x) => x.date === '2026-11-08');
  assert.ok(row08);
  assert.equal(row08.deductionMinutes, 180);
});

console.log(`\n🎉 Total passed: ${passed}/6`);
