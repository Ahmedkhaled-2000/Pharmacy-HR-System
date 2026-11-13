import fs from 'fs';
import { calculateShiftMetrics, calcRawDurationMinutes } from '../src/utils/workHoursEngine.js';
import { getEffectiveShiftHours, getShiftHoursMetrics } from '../src/utils/latePenaltyEngine.js';

async function main() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  const emp = state.employees.find(e => e.code === '103');

  const rangeStart = '2026-09-21';
  const rangeEnd = '2026-10-20';

  const shifts = (state.shifts || []).filter(s => {
    if (s.employeeId !== emp.id && s.employeeCode !== emp.code) return false;
    if (!s.date || s.date < rangeStart || s.date > rangeEnd) return false;
    if (s.status === 'cancelled' || s.isCancelled) return false;
    return true;
  }).sort((a,b) => a.date.localeCompare(b.date));

  console.log('Total shifts count:', shifts.length);

  let sumRawDiff = 0;
  let sumMetricsPayable = 0;
  let sumMetricsReg = 0;
  let sumMetricsOt = 0;
  let sumShiftHours = 0;

  const rows = [];

  shifts.forEach((s, i) => {
    const m = getShiftHoursMetrics(s, state);
    const rawMins = calcRawDurationMinutes(s.timeIn, s.timeOut, {
      startDate: s.date,
      endDate: s.timeOutDate || s.endDate || s.date,
      isOvernight: s.isOvernight
    });
    const rawHours = Math.round((rawMins / 60) * 100) / 100;

    sumRawDiff += rawHours;
    sumMetricsPayable += m.payableHours;
    sumMetricsReg += m.regularHours;
    sumMetricsOt += (m.isOvertimeApproved ? m.overtimeHours : 0);
    sumShiftHours += parseFloat(s.hours || 0);

    rows.push({
      i: i + 1,
      date: s.date,
      timeIn: s.timeIn,
      timeOut: s.timeOut,
      rawHours,
      payable: m.payableHours,
      reg: m.regularHours,
      ot: m.isOvertimeApproved ? m.overtimeHours : 0,
      storedHours: s.hours,
      break: m.breakHours
    });
  });

  console.table(rows);
  console.log('--- TOTALS ---');
  console.log('Sum of Raw Duration (timeOut - timeIn):', Math.round(sumRawDiff * 100) / 100);
  console.log('Sum of Shift Hours stored (s.hours):', Math.round(sumShiftHours * 100) / 100);
  console.log('Sum of Metrics Payable Hours (worked):', Math.round(sumMetricsPayable * 100) / 100);
  console.log('Sum of Metrics Regular Hours:', Math.round(sumMetricsReg * 100) / 100);
  console.log('Sum of Metrics Approved OT:', Math.round(sumMetricsOt * 100) / 100);
}

main().catch(console.error);
