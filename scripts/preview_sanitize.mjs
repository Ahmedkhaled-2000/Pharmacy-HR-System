import { calcRawDurationMinutes } from '../src/utils/workHoursEngine.js';

async function previewSanitize() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  let fixedCount = 0;
  const fixedSamples = [];

  const sanitizedShifts = (state.shifts || []).map(s => {
    if (!s || !s.date || s.status === 'cancelled' || s.isCancelled) return s;
    const timeIn = s.timeIn;
    const timeOut = s.timeOut;
    const hasRealTimeOut = Boolean(timeOut && timeOut !== '—' && !timeOut.includes('غير مسجل') && !timeOut.includes('قيد العمل'));
    if (!timeIn || !hasRealTimeOut) return s;

    const [inH, inM] = timeIn.split(':').map(Number);
    const [outH, outM] = timeOut.split(':').map(Number);
    let diffMins = (outH * 60 + outM) - (inH * 60 + inM);
    if (diffMins < 0) diffMins += 24 * 60;
    const breakHours = parseFloat(s.breakHours) || 0;
    const rawElapsed = Math.max(0, Math.round(((diffMins / 60) - breakHours) * 100) / 100);

    const oldHours = parseFloat(s.hours) || 0;
    const oldReg = parseFloat(s.regularHours) || 0;
    const oldOt = parseFloat(s.overtimeHours) || 0;
    const oldCredited = Math.max(oldHours, oldReg + oldOt);

    if (oldCredited > rawElapsed + 0.05) {
      fixedCount++;
      // Corrected values:
      let newReg = oldReg;
      if (newReg > rawElapsed) {
        newReg = rawElapsed;
      }
      let newOt = Math.max(0, Math.round((rawElapsed - newReg) * 100) / 100);
      const newHours = Math.round((newReg + newOt) * 100) / 100;

      if (fixedSamples.length < 15) {
        fixedSamples.push({
          empCode: s.employeeCode,
          date: s.date,
          punch: `${timeIn} -> ${timeOut}`,
          rawElapsed,
          old: { hours: oldHours, reg: oldReg, ot: oldOt },
          fixed: { hours: newHours, reg: newReg, ot: newOt }
        });
      }

      return {
        ...s,
        hours: newHours,
        workHours: newHours,
        regularHours: newReg,
        overtimeHours: newOt,
        actualWorkedHours: rawElapsed
      };
    }
    return s;
  });

  console.log(`Identified ${fixedCount} shifts with inflated hours beyond physical punch duration.`);
  console.log('Sample of sanitized shifts:');
  console.table(fixedSamples);
}

previewSanitize();

