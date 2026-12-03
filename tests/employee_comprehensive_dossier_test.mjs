import assert from 'node:assert/strict';
import {
  recalculateEmployeeCycleLateness,
  syncAllEmployeesPermissionsAndLateness
} from '../src/utils/latePenaltyEngine.js';

console.log('🧪 Starting Employee Comprehensive Dossier 360° Automated Test Suite...');

// Mock employee
const mockEmp = {
  id: '121',
  code: '121',
  name: 'شريف أشرف عشري',
  salary: 8500,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  status: 'على رأس العمل',
  branchId: 'branch_1'
};

// Target shifts with late arrivals
const mockShifts = [
  // Incident 1: scheduled 16:00, arrival 16:40 -> 40 min late (Tier 31-60 min)
  {
    id: 'shift_1',
    employeeId: '121',
    employeeCode: '121',
    date: '2026-10-27',
    timeIn: '16:40',
    timeOut: '00:00',
    branchId: 'branch_1'
  },
  // Incident 2: scheduled 16:00, arrival 17:18 -> 78 min late (Tier > 60 min)
  {
    id: 'shift_2',
    employeeId: '121',
    employeeCode: '121',
    date: '2026-11-03',
    timeIn: '17:18',
    timeOut: '00:00',
    branchId: 'branch_1'
  },
  // Incident 3: scheduled 16:00, arrival 16:14 -> 14 min late (Tier 11-15 min)
  {
    id: 'shift_3',
    employeeId: '121',
    employeeCode: '121',
    date: '2026-11-05',
    timeIn: '16:14',
    timeOut: '00:00',
    branchId: 'branch_1'
  }
];

const mockRoster = {
  id: 'roster_121_2026-11',
  employeeId: '121',
  employeeCode: '121',
  month: '2026-11',
  schedule: {
    '2026-10-27': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' },
    '2026-11-03': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' },
    '2026-11-05': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' }
  },
  shifts: {
    '2026-10-27': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' },
    '2026-11-03': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' },
    '2026-11-05': { start: '16:00', end: '00:00', hours: 8, branchId: 'branch_1' }
  }
};

const mockState = {
  employees: [mockEmp],
  shifts: mockShifts,
  rosters: [mockRoster],
  lateIncidents: [],
  requests: [],
  branches: [{ id: 'branch_1', name: 'الفرع الرئيسي' }],
  bylaws: {
    lateness: {
      enabled: true
    }
  },
  orgSettings: {
    payrollCycleStartDay: 26,
    activePayrollMonth: '2026-11'
  }
};

const activeCycleFilter = (d) => d >= '2026-10-26' && d <= '2026-11-25';

// ── TEST 1: Dynamic Lateness Engine in Dossier captures all tiers ──
console.log('\n--- TEST 1: Full-Tier Dynamic Resolution in Comprehensive Dossier ---');
const recalcRes = recalculateEmployeeCycleLateness({
  employeeId: mockEmp.id,
  cycleFilterFn: activeCycleFilter,
  state: mockState,
  payrollCycleId: '2026-11'
});

assert(recalcRes && Array.isArray(recalcRes.incidents), 'Recalculation should return incidents array');
console.log(`Generated dynamic incidents: ${recalcRes.incidents.length}`);
assert.equal(recalcRes.incidents.length, 3, 'Should discover all 3 incidents across different tiers');

const detectedLates = recalcRes.incidents.map(i => i.lateMinutes || i.minutes);
console.log('Detected late minutes across tiers:', detectedLates);
assert(detectedLates.includes(40), 'Should detect 40-min incident');
assert(detectedLates.includes(78), 'Should detect 78-min incident');
assert(detectedLates.includes(14), 'Should detect 14-min incident');
console.log('✅ TEST 1 Passed: Dynamic lateness captures all tiers without omission.');

// ── TEST 2: Administrative Penalty Cancellation & Shift Exemption in Dossier ──
console.log('\n--- TEST 2: Penalty Cancellation with Shift Exemption ---');
const targetDate = '2026-11-03';
const waivedShifts = mockState.shifts.map(s => {
  if (s.date === targetDate) {
    return { ...s, latePenaltyExempt: true, latePenaltyWaived: true, waiveReason: 'إعفاء واستثناء بقرار الإدارة' };
  }
  return s;
});

const waivedIncidents = recalcRes.incidents.map(inc => {
  if (inc.date === targetDate) {
    return { ...inc, status: 'cancelled', isCancelled: true, waived: true, actionType: 'grace', cancellationReason: 'إعفاء واستثناء بقرار الإدارة' };
  }
  return inc;
});

const stateAfterWaive = {
  ...mockState,
  shifts: waivedShifts,
  lateIncidents: waivedIncidents
};

const recalcAfterWaive = recalculateEmployeeCycleLateness({
  employeeId: mockEmp.id,
  cycleFilterFn: activeCycleFilter,
  state: stateAfterWaive,
  payrollCycleId: '2026-11'
});

const waivedItem = recalcAfterWaive.incidents.find(i => i.date === targetDate);
assert(waivedItem, 'Waived item must exist in incidents');
assert.equal(waivedItem.deductionMinutes, 0, 'Waived incident deduction minutes must be 0');
assert.equal(waivedItem.penaltyAmount, 0, 'Waived incident penalty amount must be 0');
assert(waivedItem.isCancelled === true, 'Incident isCancelled must evaluate to true');
console.log('✅ TEST 2 Passed: Cancelled penalty is zeroed out and shift is exempt.');

// ── TEST 3: One-Click Re-activation of Cancelled Penalty (⚡ تفعيل الخصم) ──
console.log('\n--- TEST 3: Direct Penalty Activation (⚡ تفعيل الخصم) ---');
// Simulate handleDirectActivatePenalty: removes shift exemption and reactivates incident
const reactivatedShifts = stateAfterWaive.shifts.map(s => {
  if (s.date === targetDate) {
    return { ...s, latePenaltyExempt: false, latePenaltyWaived: false, waiveReason: '' };
  }
  return s;
});

const reactivatedIncidents = stateAfterWaive.lateIncidents.map(inc => {
  if (inc.date === targetDate) {
    return {
      ...inc,
      status: 'approved',
      isCancelled: false,
      waived: false,
      isReactivated: true,
      cancellationReason: '',
      overrideReason: 'تم تفعيل الجزاء'
    };
  }
  return inc;
});

const stateAfterReactivate = {
  ...stateAfterWaive,
  shifts: reactivatedShifts,
  lateIncidents: reactivatedIncidents
};

const recalcAfterReactivate = recalculateEmployeeCycleLateness({
  employeeId: mockEmp.id,
  cycleFilterFn: activeCycleFilter,
  state: stateAfterReactivate,
  payrollCycleId: '2026-11'
});

const reactivatedItem = recalcAfterReactivate.incidents.find(i => i.date === targetDate);
assert(reactivatedItem, 'Reactivated item must exist');
console.log(`Reactivated Item: deductionMinutes=${reactivatedItem.deductionMinutes}, penaltyAmount=${reactivatedItem.penaltyAmount}`);
assert(reactivatedItem.deductionMinutes > 0, 'Reactivated incident must have active deduction minutes');
assert(reactivatedItem.penaltyAmount > 0, 'Reactivated incident must have active financial deduction');
assert(!reactivatedItem.isCancelled, 'Incident must no longer be cancelled');
console.log('✅ TEST 3 Passed: Direct reactivation restores penalty financial deduction.');

// ── TEST 4: Zero-Rebound Reload Immunity Test (F5 Simulation) ──
console.log('\n--- TEST 4: Zero-Rebound Reload Immunity (F5 Simulation) ---');
const simulatedHydratedState = JSON.parse(JSON.stringify(stateAfterReactivate));
const recalcAfterF5 = recalculateEmployeeCycleLateness({
  employeeId: mockEmp.id,
  cycleFilterFn: activeCycleFilter,
  state: simulatedHydratedState,
  payrollCycleId: '2026-11'
});

const f5Item = recalcAfterF5.incidents.find(i => i.date === targetDate);
assert(f5Item, 'Item must survive reload');
assert.equal(f5Item.deductionMinutes, reactivatedItem.deductionMinutes, 'Deduction minutes must remain identical after F5');
assert.equal(f5Item.penaltyAmount, reactivatedItem.penaltyAmount, 'Penalty amount must remain identical after F5');
console.log('✅ TEST 4 Passed: Zero-rebound immunity verified on full reload.');

console.log('\n🎉 ALL 4 DOSSIER MASTER TESTS PASSED WITH 100% SUCCESS!');
