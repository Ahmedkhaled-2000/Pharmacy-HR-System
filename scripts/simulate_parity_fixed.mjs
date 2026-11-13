import fs from 'fs';
import { getCycleDateRange, buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { getEffectiveShiftHours, getShiftHoursMetrics } from '../src/utils/latePenaltyEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { calculateEmployeeActualSummary } from '../src/utils/financialReportsEngine.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';
import { calculateShiftMetrics } from '../src/utils/workHoursEngine.js';

async function simulate() {
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  const monthStr = '2026-10';
  const range = getCycleDateRange(monthStr, state.orgSettings);
  const cycleFilterFn = (d) => d && d >= range.startDate && d <= range.endDate;

  // Let's test all 31 employees with our updated workHoursEngine.js
  const employees = state.employees || [];
  const results = [];
  let allMatched = true;

  employees.forEach(emp => {
    const auth = calculateAuthoritativeCycleSummary({
      employeeId: emp.id,
      monthStr,
      state
    });

    const fin = calculateEmployeeActualSummary({
      emp,
      state,
      dateFilterFn: cycleFilterFn,
      targetMonthStr: monthStr,
      targetBranchId: null
    });

    const timeline = buildEmployeeMonthTimeline({
      emp,
      month: monthStr,
      state,
      startCutoff: range.startDate,
      endCutoff: range.endDate,
      selectedBranchId: null
    });

    const authTot = Math.round((auth.totalHours || 0) * 100) / 100;
    const finTot = Math.round((fin.totalHours || 0) * 100) / 100;
    const timeTot = Math.round((timeline.stats?.totalPayableHours || 0) * 100) / 100;

    const diff1 = Math.abs(authTot - finTot);
    const diff2 = Math.abs(authTot - timeTot);

    if (diff1 > 0.05 || diff2 > 0.05) allMatched = false;

    results.push({
      code: emp.code,
      name: emp.name.slice(0, 16),
      authTot,
      finTot,
      timeTot,
      regular: auth.regularHours,
      overtime: auth.approvedOvertimeHours,
      status: (diff1 <= 0.05 && diff2 <= 0.05) ? 'PERFECT 100% ✅' : 'MISMATCH ❌'
    });
  });

  console.table(results);
  console.log('All 31 employees perfectly synchronized across all screens?', allMatched ? 'YES 100% ✅' : 'NO ❌');

  // Print Rawan specifically:
  const rawan = results.find(r => r.code === '103');
  console.log('\n--- RAWAN (103) VERIFICATION ---');
  console.log(rawan);
}

simulate();

