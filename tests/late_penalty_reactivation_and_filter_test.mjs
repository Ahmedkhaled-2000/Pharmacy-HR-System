import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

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

const mockEmp2 = {
  id: 'emp_108',
  code: '108',
  name: 'أحمد محمد علي',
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
    '2026-11-02': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-03': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-04': { start: '10:00', end: '18:00', type: 'work' }
  }
};

// 1. Test: Reactivating a cancelled penalty (including one with prior cancelledBy/waivedAt/objection)
const waiveIso = '2026-11-05T08:00:00.000Z';
const reactivateIso = '2026-11-05T09:00:00.000Z';

const baseShifts = [
  { id: 's1', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-01', timeIn: '10:20', timeOut: '18:00' },
  { id: 's2', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-02', timeIn: '10:20', timeOut: '18:00' },
  { id: 's3', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-03', timeIn: '10:20', timeOut: '18:00', latePenaltyExempt: true, latePenaltyWaived: true, waiveReason: 'استثناء إداري سابق', waivedAt: waiveIso },
  { id: 's4', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-04', timeIn: '10:20', timeOut: '18:00' }
];

let state = {
  employees: [mockEmp, mockEmp2],
  branches: [{ id: 'branch_manar', name: 'منار الكومي - الحضرة الجديدة' }],
  rosters: [mockRoster],
  shifts: baseShifts,
  lateIncidents: [
    {
      id: 'late_inc_emp_107_2026-11-03_1020',
      employeeId: 'emp_107',
      employeeCode: '107',
      shiftId: 's3',
      date: '2026-11-03',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      waiverType: 'admin',
      waiverSource: 'admin_manual_override',
      cancellationReason: 'استثناء إداري سابق',
      cancelledBy: { userId: 'admin', userName: 'مدير النظام', role: 'admin' },
      cancelledAt: waiveIso,
      waivedAt: waiveIso,
      updatedAt: waiveIso
    }
  ],
  requests: [
    {
      id: 'obj_req_1',
      penaltyId: 'late_inc_emp_107_2026-11-03_1020',
      employeeId: 'emp_107',
      date: '2026-11-03',
      type: 'penalty_objection',
      status: 'approved',
      adminApproved: true,
      objection: { status: 'approved', resolvedAt: waiveIso }
    }
  ]
};

// Simulate reactivation on 2026-11-03
state.shifts = state.shifts.map(s => s.id === 's3'
  ? { ...s, latePenaltyExempt: false, latePenaltyWaived: false, waiveReason: '', waivedAt: null, cancellationReason: '', isReactivated: true, reactivatedAt: reactivateIso, updatedAt: reactivateIso }
  : s
);
state.lateIncidents = state.lateIncidents.map(inc => inc.date === '2026-11-03'
  ? {
      ...inc,
      actionType: 'policy',
      actionLabel: 'معتمد وفق اللائحة',
      waiverSource: null,
      waiverType: null,
      waiverLabel: null,
      status: 'approved',
      isCancelled: false,
      waived: false,
      isReactivated: true,
      reactivatedAt: reactivateIso,
      cancellationReason: '',
      cancelledBy: null,
      cancelledAt: null,
      waivedAt: null,
      objection: null,
      modifiedBy: { userId: 'admin', userName: 'الإدارة العليا', role: 'admin' },
      modifiedAt: reactivateIso,
      updatedAt: reactivateIso
    }
  : inc
);
state.requests = state.requests.map(r => r.id === 'obj_req_1'
  ? { ...r, status: 'cancelled', isCancelled: true, adminApproved: false, objection: { status: 'overridden_by_admin' }, updatedAt: reactivateIso }
  : r
);

// Run 3 consecutive recalculation passes (simulating table render + manual recalc + roster edit)
for (let pass = 1; pass <= 3; pass++) {
  const res = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
  state.lateIncidents = res.incidents;
  state.requests = res.updatedRequests;
  state.shifts = res.updatedShifts;

  const inc03 = state.lateIncidents.find(i => i.date === '2026-11-03');
  const shift03 = state.shifts.find(s => s.id === 's3');

  assert.ok(inc03, `Pass ${pass}: incident on 2026-11-03 must exist`);
  assert.equal(inc03.status, 'approved', `Pass ${pass}: status must remain approved`);
  assert.equal(inc03.isCancelled, false, `Pass ${pass}: isCancelled must be false`);
  assert.equal(inc03.waived, false, `Pass ${pass}: waived must be false`);
  assert.equal(inc03.isReactivated, true, `Pass ${pass}: isReactivated must persist across recalculations`);
  assert.equal(inc03.cancelledBy, null, `Pass ${pass}: cancelledBy must be cleared`);
  assert.equal(inc03.cancelledAt, null, `Pass ${pass}: cancelledAt must be cleared`);
  assert.equal(inc03.waivedAt, null, `Pass ${pass}: waivedAt must be cleared`);
  assert.equal(inc03.waiverType, null, `Pass ${pass}: waiverType must be null`);
  assert.equal(inc03.waiverSource, null, `Pass ${pass}: waiverSource must be null`);
  assert.ok(inc03.deductionMinutes > 0, `Pass ${pass}: 3rd occurrence in 16-30 tier must apply deductionMinutes > 0`);
  assert.ok(inc03.penaltyAmount > 0, `Pass ${pass}: penaltyAmount must be > 0`);
  assert.equal(shift03.latePenaltyExempt, false, `Pass ${pass}: shift.latePenaltyExempt must be false`);
  assert.equal(shift03.latePenaltyWaived, false, `Pass ${pass}: shift.latePenaltyWaived must be false`);
  assert.equal(shift03.isReactivated, true, `Pass ${pass}: shift.isReactivated must persist`);
}

// 2. Test: State Merger does NOT revert a reactivated incident when merging against stale cancelled remote
const remoteStaleState = {
  lateIncidents: [
    {
      id: 'late_inc_emp_107_2026-11-03_1020',
      employeeId: 'emp_107',
      shiftId: 's3',
      date: '2026-11-03',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      waiverType: 'admin',
      waiverSource: 'admin_manual_override',
      cancelledBy: { userId: 'admin', userName: 'قديم' },
      cancelledAt: waiveIso,
      waivedAt: waiveIso,
      updatedAt: waiveIso
    }
  ],
  shifts: [
    { id: 's3', employeeId: 'emp_107', date: '2026-11-03', timeIn: '10:20', latePenaltyExempt: true, latePenaltyWaived: true, waiveReason: 'قديم', waivedAt: waiveIso, updatedAt: waiveIso }
  ]
};

const merged = smartMergeStates(state, remoteStaleState);
const mergedInc03 = merged.lateIncidents.find(i => i.date === '2026-11-03');
const mergedShift03 = merged.shifts.find(s => s.id === 's3');

assert.equal(mergedInc03.status, 'approved', 'Merged incident must remain approved (not reverted to cancelled)');
assert.equal(mergedInc03.isCancelled, false);
assert.equal(mergedInc03.waived, false);
assert.equal(mergedInc03.isReactivated, true);
assert.equal(mergedInc03.cancelledBy, null, 'Merged reactivated incident must not leak stale cancelledBy');
assert.equal(mergedInc03.waivedAt, null, 'Merged reactivated incident must not leak stale waivedAt');
assert.equal(mergedShift03.latePenaltyExempt, false);
assert.equal(mergedShift03.latePenaltyWaived, false);

// 3. Test: Custom manual deduction retains 'modified' status across recalculation
state.lateIncidents = state.lateIncidents.map(inc => inc.date === '2026-11-03'
  ? {
      ...inc,
      actionType: 'deduction',
      actionLabel: 'خصم 45 دقيقة',
      deductionMinutes: 45,
      penaltyAmount: 18.75,
      status: 'modified',
      isManualOverride: true,
      isConfirmedByAdmin: true
    }
  : inc
);
const modRecalc = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
const modInc03 = modRecalc.incidents.find(i => i.date === '2026-11-03');
assert.equal(modInc03.status, 'modified', 'Manual override deduction must preserve status=modified');
assert.equal(modInc03.deductionMinutes, 45);
assert.equal(modInc03.isReactivated, true);

// 4. Verify LatePenaltyPolicyModule.jsx uses selectableEmployees for dropdown and classifyLateIncidentDisplay
const moduleSource = fs.readFileSync(new URL('../src/components/bylaws/LatePenaltyPolicyModule.jsx', import.meta.url), 'utf8');
assert.ok(moduleSource.includes('selectableEmployees.map('), 'Employee filter dropdown must iterate over selectableEmployees, not targetEmployees');
assert.ok(moduleSource.includes('function classifyLateIncidentDisplay('), 'LatePenaltyPolicyModule must define classifyLateIncidentDisplay');
assert.ok(!moduleSource.includes('targetEmployees.map((e) => (\n                    <option key={e.id}'), 'Employee filter dropdown must not map over filtered targetEmployees');

console.log('ALL REACTIVATION, MERGE, AND FILTER TESTS PASSED 100%!');
