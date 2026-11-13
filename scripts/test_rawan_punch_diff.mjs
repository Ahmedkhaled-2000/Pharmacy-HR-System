import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';

async function test() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;
  const emp = state.employees.find(e => e.code === '103');
  const range = { startDate: '2026-09-21', endDate: '2026-10-20' };
  
  const shifts = (state.shifts || []).filter(s => 
    (s.employeeId === emp.id || s.employeeCode === emp.code) && 
    s.date >= range.startDate && s.date <= range.endDate && 
    !s.isCancelled && s.status !== 'cancelled'
  );
  
  let totalReg = 0;
  let totalOt = 0;
  let totalActual = 0;

  shifts.sort((a,b) => a.date.localeCompare(b.date)).forEach((s, idx) => {
    const met = calculateShiftMetrics(s, emp, state);
    totalReg += met.regularHours;
    totalOt += (met.isOvertimeApproved ? met.overtimeHours : 0);
    totalActual += met.actualWorkedHours;
    console.log(`${idx+1}. ${s.date}: ${s.timeIn} - ${s.timeOut} | actual: ${met.actualWorkedHours} | reg: ${met.regularHours} | ot: ${met.overtimeHours} (${met.isOvertimeApproved ? 'approved' : 'no'})`);
  });

  console.log('--- TOTALS ---');
  console.log('Actual worked total:', Math.round(totalActual * 100) / 100);
  console.log('Regular hours total:', Math.round(totalReg * 100) / 100);
  console.log('Approved Overtime total:', Math.round(totalOt * 100) / 100);
  console.log('Sum Reg + Ot:', Math.round((totalReg + totalOt) * 100) / 100);
  console.log('Plus 10h paid leave:', Math.round((totalReg + totalOt + 10) * 100) / 100);
}

test();
