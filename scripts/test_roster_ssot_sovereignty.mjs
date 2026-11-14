import fs from 'fs';
import assert from 'assert';
import { buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';

async function testRosterSSOTSovereignty() {
  console.log('--- TEST 1: Roster SSOT Sovereignty for Employee 103 (Rawan) ---');
  const state = JSON.parse(fs.readFileSync('full_state.json', 'utf8'));
  const emp103 = state.employees.find(e => e.code === '103');
  assert(emp103, 'Employee 103 must exist in state');

  const monthPunches = (state.shifts || []).filter(s =>
    String(s.employeeId) === String(emp103.id) || (emp103.code && String(s.employeeCode || s.employeeId) === String(emp103.code))
  );

  // 1. Check buildCycleAttendanceTimeline on Friday 2026-10-30
  const timeline = buildCycleAttendanceTimeline(emp103, monthPunches, state, {
    selectedMonth: '2026-11'
  });

  const fridayItem = timeline.find(t => (t.date === '2026-10-30' || t.punchDate === '2026-10-30'));
  console.log('Friday item:', {
    date: fridayItem?.date,
    recordType: fridayItem?.recordType,
    isScheduledOffDay: fridayItem?.isScheduledOffDay,
    isWorkOnOffDay: fridayItem?.isWorkOnOffDay
  });

  // Friday is a scheduled shift (10:00 - 19:00, 9 hours) in Roster 103!
  // It must NOT be flagged as an off day or work on off day!
  assert.strictEqual(fridayItem?.isScheduledOffDay, false, 'Friday must NOT be marked as isScheduledOffDay');
  assert.strictEqual(fridayItem?.isWorkOnOffDay, false, 'Friday must NOT be marked as isWorkOnOffDay');

  // 2. Check payroll timeline
  const payTimeline = buildEmployeeMonthTimeline({
    emp: emp103,
    month: '2026-11',
    state
  });

  const payFridayRow = (payTimeline.rows || []).find(r => r.date === '2026-10-30');
  console.log('Payroll Friday row:', {
    date: payFridayRow?.date,
    type: payFridayRow?.type,
    isRestDayWork: payFridayRow?.isRestDayWork
  });

  assert.strictEqual(Boolean(payFridayRow?.isRestDayWork), false, 'Payroll Friday row must NOT be marked as isRestDayWork');

  console.log('✅ ALL Roster SSOT Sovereignty assertions PASSED!');
}

testRosterSSOTSovereignty().catch((err) => {
  console.error('❌ TEST FAILED:', err.message);
  process.exit(1);
});
