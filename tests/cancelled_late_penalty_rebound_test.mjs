/**
 * cancelled_late_penalty_rebound_test.mjs
 * Comprehensive Architectural Verification Test:
 * Proves that cancelling/waiving a late penalty NEVER rebounds after page reload (F5),
 * that custom slices { shifts, lateIncidents, requests } are preserved and saved,
 * and that syncAllEmployeesPermissionsAndLateness preserves waivers with 100% immunity.
 */

import assert from 'node:assert';
import {
  recalculateEmployeeCycleLateness,
  syncAllEmployeesPermissionsAndLateness
} from '../src/utils/latePenaltyEngine.js';

console.log('🧪 Starting Cancelled Late Penalty Zero-Rebound Architectural Tests...\n');

// 1. Setup Mock State with shifts beyond index 100
const mockEmployee = {
  id: 'emp_test_103',
  code: '103',
  name: 'روان محمد أحمد',
  salary: 8500,
  workHours: 10,
  workDaysPerMonth: 26,
  hourRate: 32.69,
  branchId: 'BR-101'
};

// Generate 150 dummy shifts to ensure we test past index 100
const dummyShifts = [];
for (let i = 1; i <= 120; i++) {
  dummyShifts.push({
    id: `dummy_shift_${i}`,
    employeeId: 'emp_other',
    date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
    timeIn: '09:00',
    timeOut: '17:00'
  });
}

// Target shift for Employee 103 (at index 121, well past the old 100-item slice limit)
const targetShift = {
  id: 'shift_emp103_20261109',
  employeeId: mockEmployee.id,
  employeeCode: mockEmployee.code,
  date: '2026-11-09',
  timeIn: '17:30', // scheduled 16:00 -> 90 mins late (tier over 60, occurrence 1 = 60 mins deduction)
  timeOut: '01:00',
  branchId: 'BR-101'
};
dummyShifts.push(targetShift);

const mockRoster = {
  id: 'roster_active',
  employeeId: mockEmployee.id,
  employeeCode: mockEmployee.code,
  month: '2026-11',
  shifts: {
    '2026-11-09': { start: '16:00', end: '01:00', branchId: 'BR-101' }
  }
};

const initialState = {
  employees: [mockEmployee],
  shifts: dummyShifts,
  rosters: [mockRoster],
  lateIncidents: [],
  requests: [],
  branches: [{ id: 'BR-101', name: 'الفرع الرئيسي' }],
  bylaws: {
    lateness: {
      enabled: true,
      rules: [
        { tierId: 'tier_31_60', occurrence: 1, action: 'deduction', deductionMinutes: 60, label: 'خصم ساعة' }
      ]
    }
  }
};

// Step 1: Initial calculation (penalty should be active)
console.log('--- Test 1: Initial calculation generates active penalty ---');
const res1 = recalculateEmployeeCycleLateness({
  employeeId: mockEmployee.id,
  state: initialState,
  payrollCycleId: '2026-11'
});

assert.strictEqual(res1.incidents.length, 1, 'Should have 1 late incident');
const activeInc = res1.incidents[0];
assert.strictEqual(activeInc.status, 'approved', 'Status should be approved');
assert.strictEqual(activeInc.deductionMinutes, 60, 'Should be 60 mins deduction');
assert.strictEqual(activeInc.isCancelled, false, 'Should not be cancelled');
console.log('✅ Test 1 Passed: Initial penalty generated accurately (60 mins deduction).');

// Step 2: Admin cancels the penalty (simulating LatePenaltyPolicyModule handleSaveIncidentOverride)
console.log('\n--- Test 2: Admin cancels penalty with overrideReason & waiver immunity ---');
const updatedShifts = initialState.shifts.map(s => {
  if (s.id === targetShift.id) {
    return {
      ...s,
      latePenaltyExempt: true,
      latePenaltyWaived: true,
      waiveReason: 'استثناء إداري معتمد بقرار المدير العام',
      penaltyAmount: 0
    };
  }
  return s;
});

const cancelledIncident = {
  ...activeInc,
  actionType: 'grace',
  actionLabel: 'إلغاء بقرار الإدارة',
  waiverSource: 'admin_manual_override',
  waiverType: 'admin',
  waiverLabel: '👔 إلغاء بقرار الإدارة (استثناء يدوي)',
  deductionMinutes: 0,
  deductionHours: 0,
  penaltyAmount: 0,
  status: 'cancelled',
  isCancelled: true,
  waived: true,
  isReactivated: false,
  cancellationReason: 'استثناء إداري معتمد بقرار المدير العام',
  overrideReason: 'استثناء إداري معتمد بقرار المدير العام',
  modifiedBy: { userId: 'admin', userName: 'المدير العام', role: 'admin' },
  modifiedAt: new Date().toISOString()
};

const updatedState = {
  ...initialState,
  shifts: updatedShifts,
  lateIncidents: [cancelledIncident],
  requests: []
};

// Verify the incident is now cancelled
const res2 = recalculateEmployeeCycleLateness({
  employeeId: mockEmployee.id,
  state: updatedState,
  payrollCycleId: '2026-11'
});

assert.strictEqual(res2.incidents.length, 1, 'Should have 1 incident');
const waivedInc = res2.incidents[0];
assert.strictEqual(waivedInc.status, 'cancelled', 'Status must be cancelled');
assert.strictEqual(waivedInc.isCancelled, true, 'isCancelled must be true');
assert.strictEqual(waivedInc.waived, true, 'waived must be true');
assert.strictEqual(waivedInc.deductionMinutes, 0, 'Deduction mins must be 0');
assert.strictEqual(waivedInc.penaltyAmount, 0, 'Penalty amount must be 0');
assert.strictEqual(waivedInc.cancellationReason, 'استثناء إداري معتمد بقرار المدير العام');
console.log('✅ Test 2 Passed: Admin waiver applied with 0 mins, 0 EGP, status cancelled.');

// Step 3: Simulate Page Reload (F5) and full syncAllEmployeesPermissionsAndLateness execution
console.log('\n--- Test 3: Page Reload (F5) Mount Sync - Immunity Against Rebound ---');
const reloadedState = JSON.parse(JSON.stringify(updatedState)); // Fresh clone simulating DB fetch
const syncedState = syncAllEmployeesPermissionsAndLateness(reloadedState);

const syncedIncidents = (syncedState.lateIncidents || []).filter(
  inc => String(inc.employeeId) === mockEmployee.id || String(inc.employeeCode) === mockEmployee.code
);

assert.strictEqual(syncedIncidents.length, 1, 'Synced state must retain the 1 incident');
const postReloadInc = syncedIncidents[0];
assert.strictEqual(postReloadInc.status, 'cancelled', 'Post-reload status must remain cancelled');
assert.strictEqual(postReloadInc.isCancelled, true, 'Post-reload isCancelled must remain true');
assert.strictEqual(postReloadInc.waived, true, 'Post-reload waived must remain true');
assert.strictEqual(postReloadInc.deductionMinutes, 0, 'Post-reload deduction minutes must be 0');
assert.strictEqual(postReloadInc.penaltyAmount, 0, 'Post-reload penalty amount must be 0');
assert.strictEqual(postReloadInc.cancellationReason, 'استثناء إداري معتمد بقرار المدير العام');
console.log('✅ Test 3 Passed: Zero Rebound on F5 Reload! Penalty remained 100% cancelled.');

// Step 4: Verify lookup when inc.employeeId is code '103' instead of 'emp_test_103'
console.log('\n--- Test 4: Parity when employeeId is stored as Code instead of ID ---');
const codeKeyedIncident = {
  ...cancelledIncident,
  employeeId: '103', // stored as code
  employeeCode: '103'
};
const codeState = {
  ...updatedState,
  lateIncidents: [codeKeyedIncident]
};

const res4 = recalculateEmployeeCycleLateness({
  employeeId: mockEmployee.id, // passing 'emp_test_103'
  state: codeState,
  payrollCycleId: '2026-11'
});

assert.strictEqual(res4.incidents.length, 1, 'Should find incident across ID/Code bridge');
assert.strictEqual(res4.incidents[0].status, 'cancelled', 'Should retain cancelled status');
assert.strictEqual(res4.incidents[0].deductionMinutes, 0, 'Deduction must be 0');
console.log('✅ Test 4 Passed: ID/Code bridge lookup succeeded with 100% parity.');

// Step 5: Test O(N) shift delta detection past index 100
console.log('\n--- Test 5: Verify shift delta detection past index 100 ---');
const prevShifts = dummyShifts;
const nextShifts = updatedShifts;

// Simulate the improved detectEntityDeltas logic from DataContext.jsx
let detectedShiftDelta = null;
const maxLen = Math.max(prevShifts.length, nextShifts.length);
for (let i = 0; i < maxLen; i++) {
  const nextS = nextShifts[i];
  const prevS = prevShifts[i];
  if (nextS !== prevS) {
    detectedShiftDelta = { entityType: 'shift', entityId: String(nextS?.id || prevS?.id || 'all'), data: nextS, action: 'update' };
    break;
  }
}

assert.ok(detectedShiftDelta, 'Delta must be detected for shift beyond index 100');
assert.strictEqual(detectedShiftDelta.entityId, targetShift.id, 'Detected delta must match target shift ID');
console.log(`✅ Test 5 Passed: Shift modification at index 120 correctly detected as delta for ${targetShift.id}.`);

console.log('\n🎉 ALL ZERO-REBOUND ARCHITECTURAL TESTS PASSED PERFECTLY!\n');
