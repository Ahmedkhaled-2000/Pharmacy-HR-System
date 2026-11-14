import fs from 'fs';
import assert from 'assert';
import { getCycleDateRange } from '../src/utils/periodEngine.js';
import { getEmployeeDaySchedule } from '../src/utils/rosterEngine.js';
import { getEffectiveShiftHours } from '../src/utils/latePenaltyEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';

async function testShiftStatusImmunity() {
  console.log('--- TEST 2: Shift Status Immunity for Employee 121 (Sherif) ---');
  const state = JSON.parse(fs.readFileSync('full_state.json', 'utf8'));
  const emp121 = state.employees.find(e => e.code === '121');
  assert(emp121, 'Employee 121 must exist');

  const monthStr = '2026-11';
  const range = getCycleDateRange(monthStr, state.orgSettings);
  const empIdStr = String(emp121.id);
  const empCodeStr = String(emp121.code);

  // Check the two dates: 2026-11-01 and 2026-11-08
  const shifts121 = (state.shifts || []).filter(s => {
    const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr);
    return matchEmp && (s.date === '2026-11-01' || s.date === '2026-11-08');
  });

  console.log('Found shifts on targets:', shifts121.map(s => ({ date: s.date, statusLabel: s.statusLabel, hours: s.hours, rejectedOvertime: s.rejectedOvertime })));
  assert.strictEqual(shifts121.length, 2, 'Must have 2 shifts');

  // Verify that the shifts themselves have 9 hours regular
  shifts121.forEach(s => {
    assert.strictEqual(s.hours, 9, 'Shift must have 9 hours');
    assert(s.statusLabel.includes('إضافي مرفوض'), 'Shift must have rejected overtime label');
  });

  // Verify in timeline
  const payTimeline = buildEmployeeMonthTimeline({
    emp: emp121,
    month: monthStr,
    state
  });

  const row1Nov = (payTimeline.rows || []).find(r => r.date === '2026-11-01');
  const row8Nov = (payTimeline.rows || []).find(r => r.date === '2026-11-08');

  console.log('Row 1 Nov:', { date: row1Nov?.date, type: row1Nov?.type, totalHours: row1Nov?.totalHours });
  console.log('Row 8 Nov:', { date: row8Nov?.date, type: row8Nov?.type, totalHours: row8Nov?.totalHours });

  assert.strictEqual(row1Nov?.type, 'shift', '2026-11-01 must be recognized as shift');
  assert.strictEqual(row8Nov?.type, 'shift', '2026-11-08 must be recognized as shift');

  // Verify absence count in DataContext logic
  // Simulate getAbsenceDaysCount:
  let absenceDates = [];
  let cur = new Date(range.startDate);
  const end = new Date(range.endDate);
  const today = '2026-11-14';

  while (cur <= end) {
    const cy = cur.getFullYear();
    const cm = cur.getMonth() + 1;
    const cd = cur.getDate();
    const dateStr = `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`;
    cur.setDate(cur.getDate() + 1);

    if (dateStr >= today) continue;
    const daySchedule = getEmployeeDaySchedule(empIdStr, dateStr, state);
    if (!daySchedule || daySchedule.type === 'off' || daySchedule.isOff || daySchedule.variable || daySchedule.isVariable) continue;

    // Check shift presence using updated logic matching DataContext.jsx
    const hasShift = (state.shifts || []).some(s => {
      if (!s || s.date !== dateStr) return false;
      if (s.isCancelled || s.status === 'cancelled' || s.isRejectedPhoto || s.status === 'rejected_photo') return false;
      if (typeof s.statusLabel === 'string') {
        const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
        if (!isOvertimeOnlyRejection && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('رفض الصورة') || s.statusLabel.includes('بصمة ملغاة') || s.statusLabel === 'مرفوض' || s.status === 'rejected')) {
          return false;
        }
      }

      const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr);
      if (!matchEmp) return false;
      const effHours = getEffectiveShiftHours(s, state);
      return effHours > 0 || (s.timeIn && s.timeOut);
    });

    if (!hasShift) {
      absenceDates.push(dateStr);
    }
  }

  console.log('Absence dates for Employee 121:', absenceDates);
  assert.strictEqual(absenceDates.includes('2026-11-01'), false, '2026-11-01 must NOT be absence');
  assert.strictEqual(absenceDates.includes('2026-11-08'), false, '2026-11-08 must NOT be absence');
  assert.strictEqual(absenceDates.length, 0, 'Employee 121 must have 0 unexcused absences');

  console.log('✅ ALL Shift Status Immunity assertions PASSED!');
}

testShiftStatusImmunity().catch((err) => {
  console.error('❌ TEST FAILED:', err.message);
  process.exit(1);
});
