import fs from 'fs';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';
import { getCycleDateRange } from '../src/utils/periodEngine.js';

async function testReconciliation() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  const monthStr = '2026-10';
  const range = getCycleDateRange(monthStr, state.orgSettings);

  let updatedCount = 0;
  const changes = [];

  (state.shifts || []).forEach(s => {
    if (!s || !s.date || s.status === 'cancelled' || s.isCancelled) return;
    const timeIn = s.timeIn;
    const timeOut = s.timeOut;
    const hasRealTimeOut = Boolean(timeOut && timeOut !== '—' && !timeOut.includes('غير مسجل') && !timeOut.includes('قيد العمل'));
    if (!timeIn || !hasRealTimeOut) return;

    const emp = (state.employees || []).find(e => e.id === s.employeeId || e.code === s.employeeCode);
    const m = calculateShiftMetrics(s, emp, state);
    const oldHours = parseFloat(s.hours) || 0;
    const oldOt = parseFloat(s.overtimeHours) || 0;
    const oldReg = parseFloat(s.regularHours) || 0;

    // Check if stored values differ from metrics
    const newPayable = m.payableHours;
    const newReg = m.regularHours;
    const newOt = m.overtimeHours;

    if (Math.abs(oldHours - newPayable) > 0.05 || Math.abs(oldOt - newOt) > 0.05 || Math.abs(oldReg - newReg) > 0.05) {
      updatedCount++;
      changes.push({
        empCode: s.employeeCode,
        empName: emp ? emp.name.slice(0, 15) : 'Unknown',
        date: s.date,
        punch: `${timeIn} -> ${timeOut}`,
        old: { hours: oldHours, reg: oldReg, ot: oldOt },
        new: { hours: newPayable, reg: newReg, ot: newOt }
      });
    }
  });

  console.log(`Shifts needing adjustment to strictly match punches: ${updatedCount}`);
  console.log('Sample changes:');
  console.table(changes.slice(0, 15));
}

testReconciliation();
