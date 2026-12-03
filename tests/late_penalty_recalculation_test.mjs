import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';

// Setup Mock Employee and Rosters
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
    '2026-11-02': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-03': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-04': { start: '08:00', end: '16:00', type: 'work' },
    '2026-11-05': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-07': { start: '10:00', end: '18:00', type: 'work' },
    '2026-11-08': { start: '10:00', end: '18:00', type: 'work' }
  }
};

// Exact shifts from user's photo + one shift explicitly waived by management
const mockShifts = [
  { id: 's1', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-01', timeIn: '10:20', timeOut: '18:00' },
  { id: 's2', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-02', timeIn: '11:26', timeOut: '18:00' },
  { id: 's3', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-03', timeIn: '10:45', timeOut: '18:00' },
  // 11-04 is explicitly waived by manager:
  { id: 's4', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-04', timeIn: '08:40', timeOut: '16:00', latePenaltyWaived: true, waiveReason: 'عذر مروري قاهر معتمد من الإدارة' },
  { id: 's5', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-05', timeIn: '10:52', timeOut: '18:00' },
  { id: 's6', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-07', timeIn: '10:09', timeOut: '18:00' },
  { id: 's7', employeeId: 'emp_107', branchId: 'branch_manar', date: '2026-11-08', timeIn: '10:49', timeOut: '18:00' }
];

let state = {
  employees: [mockEmp],
  branches: [{ id: 'branch_manar', name: 'منار الكومي - الحضرة الجديدة' }],
  rosters: [mockRoster],
  shifts: mockShifts,
  lateIncidents: [],
  requests: []
};

console.log('=== TEST: VERIFYING IDEMPOTENCY & LEGITIMATE ADMIN WAIVERS ===');

for (let pass = 1; pass <= 4; pass++) {
  const result = recalculateEmployeeCycleLateness({ employeeId: 'emp_107', state });
  console.log(`\n--- PASS ${pass} ---`);
  result.incidents.forEach(inc => {
    console.log(`${inc.date} | ${inc.tierKey.padEnd(12)} | ${inc.lateMinutes}m | occ: ${inc.occurrenceNumber} | ${inc.actionLabel.padEnd(35)} | ded: ${inc.deductionMinutes}m | status: ${inc.status}`);
  });
  state.lateIncidents = result.incidents;
  state.requests = result.updatedRequests;
}

// Verification Assertions
const finalIncidents = state.lateIncidents;
const inc1103 = finalIncidents.find(i => i.date === '2026-11-03');
const inc1104 = finalIncidents.find(i => i.date === '2026-11-04');
const inc1105 = finalIncidents.find(i => i.date === '2026-11-05');
const inc1108 = finalIncidents.find(i => i.date === '2026-11-08');

if (inc1103.occurrenceNumber !== 1 || inc1103.status !== 'approved' || inc1103.deductionMinutes !== 0) {
  throw new Error('FAIL: 11-03 should be Occ 1 (grace), approved');
}
if (inc1104.occurrenceNumber !== 2 || inc1104.status !== 'cancelled' || inc1104.deductionMinutes !== 0) {
  throw new Error('FAIL: 11-04 should retain legitimate cycle occurrence 2 even when cancelled due to latePenaltyWaived');
}
if (inc1105.occurrenceNumber !== 3 || inc1105.status !== 'approved' || inc1105.deductionMinutes !== 90) {
  throw new Error('FAIL: 11-05 should be Occ 3 (90 min deduction)');
}
if (inc1108.occurrenceNumber !== 4 || inc1108.status !== 'approved' || inc1108.deductionMinutes !== 90) {
  throw new Error('FAIL: 11-08 should be Occ 4 (90 min deduction)');
}

console.log('\n>>> ALL RECALCULATION & IDEMPOTENCY TESTS PASSED 100%! <<<');
