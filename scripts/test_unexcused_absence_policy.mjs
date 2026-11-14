import fs from 'fs';
import assert from 'assert';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';

async function testUnexcusedAbsencePolicy() {
  console.log('--- TEST 3: Unexcused Absence Policy (0 Hours, 0 Deduction) ---');
  const state = JSON.parse(fs.readFileSync('full_state.json', 'utf8'));

  // Find Rehab (emp_1789297446904_4w6jk or code 1001) who had absences in Nov 2026
  const rehab = state.employees.find(e => e.name && e.name.includes('رحاب سيد'));
  assert(rehab, 'Rehab must exist in state');

  const monthStr = '2026-11';
  const payTimeline = buildEmployeeMonthTimeline({
    emp: rehab,
    month: monthStr,
    state
  });

  const absenceRows = (payTimeline.rows || []).filter(r => r.type === 'absence');
  console.log(`Found ${absenceRows.length} absence rows for Rehab:`);

  assert(absenceRows.length > 0, 'Rehab must have at least 1 absence row for test');

  absenceRows.forEach((r, idx) => {
    console.log(`Absence row #${idx + 1} (${r.date}):`, {
      type: r.type,
      totalHours: r.totalHours,
      earnings: r.earnings,
      financialStatus: r.financialStatus
    });

    // Policy Rule 1: 0 hours
    assert.strictEqual(r.totalHours, 0, `Absence row ${r.date} must have totalHours === 0`);
    // Policy Rule 2: 0 financial deduction (earnings === 0, NOT negative)
    assert.strictEqual(r.earnings, 0, `Absence row ${r.date} earnings must be 0 (no negative deduction)`);
    // Policy Rule 3: financialStatus indicates unpaid 0h / 0.00 EGP
    assert(
      r.financialStatus.includes('0.00') || r.financialStatus.includes('غير مدفوع'),
      `financialStatus must indicate unpaid 0.00, got: ${r.financialStatus}`
    );
  });

  console.log('✅ ALL Unexcused Absence Policy assertions PASSED!');
}

testUnexcusedAbsencePolicy().catch((err) => {
  console.error('❌ TEST FAILED:', err.message);
  process.exit(1);
});
