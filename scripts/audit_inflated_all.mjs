import fs from 'fs';
import { calcRawDurationMinutes } from '../src/utils/workHoursEngine.js';
import { getCycleDateRange } from '../src/utils/periodEngine.js';

async function run() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  const monthStr = '2026-10';
  const range = getCycleDateRange(monthStr, state.orgSettings);

  const employees = state.employees || [];
  const affectedEmployees = [];

  employees.forEach(emp => {
    const shifts = (state.shifts || []).filter(s => {
      const isEmp = s.employeeId === emp.id || s.employeeCode === emp.code;
      if (!isEmp) return false;
      if (!s.date || s.date < range.startDate || s.date > range.endDate) return false;
      if (s.status === 'cancelled' || s.isCancelled) return false;
      return true;
    });

    let rawTotal = 0;
    let storedTotal = 0;
    let inflatedCount = 0;

    shifts.forEach(s => {
      const timeIn = s.timeIn;
      const timeOut = s.timeOut;
      let rawH = 0;
      if (timeIn && timeOut && timeOut !== '—' && !timeOut.includes('غير مسجل') && !timeOut.includes('قيد العمل')) {
        const [inH, inM] = timeIn.split(':').map(Number);
        const [outH, outM] = timeOut.split(':').map(Number);
        let diffMins = (outH * 60 + outM) - (inH * 60 + inM);
        if (diffMins < 0) diffMins += 24 * 60;
        rawH = Math.round((diffMins / 60) * 100) / 100;
      } else {
        rawH = parseFloat(s.actualWorkedHours || s.hours || 0);
      }

      const reg = parseFloat(s.regularHours) || 0;
      const ot = parseFloat(s.overtimeHours) || 0;
      const sHours = parseFloat(s.hours) || 0;
      const currentCredited = Math.max(reg + ot, sHours);

      rawTotal += rawH;
      storedTotal += currentCredited;

      if (currentCredited > rawH + 0.05) {
        inflatedCount++;
      }
    });

    if (inflatedCount > 0) {
      affectedEmployees.push({
        code: emp.code,
        name: emp.name,
        shiftsCount: shifts.length,
        inflatedShiftsCount: inflatedCount,
        rawPunchHours: Math.round(rawTotal * 100) / 100,
        storedCreditedHours: Math.round(storedTotal * 100) / 100,
        diff: Math.round((storedTotal - rawTotal) * 100) / 100
      });
    }
  });

  console.log(`Found ${affectedEmployees.length} employees with shifts exceeding actual punch elapsed time in cycle 2026-10:`);
  console.table(affectedEmployees);
}

run();

