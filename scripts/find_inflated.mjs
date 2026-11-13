import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';

async function findInflated() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  const inflated = [];
  (state.shifts || []).forEach(s => {
    if (!s || !s.date || s.status === 'cancelled' || s.isCancelled) return;
    const timeIn = s.timeIn;
    const timeOut = s.timeOut;
    const hasRealTimeOut = Boolean(timeOut && timeOut !== '—' && !timeOut.includes('غير مسجل') && !timeOut.includes('قيد العمل'));
    if (!timeIn || !hasRealTimeOut) return;

    const [inH, inM] = timeIn.split(':').map(Number);
    const [outH, outM] = timeOut.split(':').map(Number);
    let diffMins = (outH * 60 + outM) - (inH * 60 + inM);
    if (diffMins < 0) diffMins += 24 * 60;
    const rawElapsed = Math.round((diffMins / 60) * 100) / 100;

    const oldHours = parseFloat(s.hours) || 0;
    const oldReg = parseFloat(s.regularHours) || 0;
    const oldOt = parseFloat(s.overtimeHours) || 0;
    const oldCredited = Math.max(oldHours, oldReg + oldOt);

    if (oldCredited > rawElapsed + 0.05) {
      inflated.push({
        empCode: s.employeeCode,
        date: s.date,
        punch: `${timeIn} -> ${timeOut}`,
        rawElapsed,
        oldCredited,
        inflation: Math.round((oldCredited - rawElapsed) * 100) / 100
      });
    }
  });

  console.log('Total shifts with inflation beyond punch duration in entire database:', inflated.length);
  console.table(inflated.slice(0, 20));

  // Breakdown by employee
  const byEmp = {};
  inflated.forEach(i => {
    byEmp[i.empCode] = (byEmp[i.empCode] || 0) + 1;
  });
  console.log('Count of inflated shifts by employee code:');
  console.table(byEmp);
}

findInflated();

