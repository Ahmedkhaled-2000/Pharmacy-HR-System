import fs from 'fs';
import { getCycleDateRange, buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { getEffectiveShiftHours, getShiftHoursMetrics } from '../src/utils/latePenaltyEngine.js';
import { isBranchMatch, calculateRatesAndSalaries } from '../src/utils/branchMatcher.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { calculateEmployeeActualSummary } from '../src/utils/financialReportsEngine.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';
import { getEmployeeApprovedLeaves } from '../src/utils/formatters.js';

async function main() {
  let state;
  try {
    const res = await fetch('https://169-58-214-20.sslip.io/api/settings?key=pharmacy-tracker-data');
    const json = await res.json();
    state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;
  } catch (e) {
    state = JSON.parse(fs.readFileSync('full_state.json', 'utf8'));
  }

  const monthStr = '2026-10';
  const range = getCycleDateRange(monthStr, state.orgSettings);
  const cycleFilterFn = (d) => d && d >= range.startDate && d <= range.endDate;

  const employees = state.employees || [];
  console.log(`=== UNIVERSAL MULTI-SCREEN AUDIT FOR ${employees.length} EMPLOYEES (CYCLE: ${monthStr}) ===\n`);

  let perfectMatchCount = 0;
  const results = [];

  employees.forEach((emp) => {
    // 1. Authoritative Engine (Unified Payroll SSOT)
    const auth = calculateAuthoritativeCycleSummary({
      employeeId: emp.id,
      monthStr,
      state
    });

    // 2. Financial Reports Engine
    const fin = calculateEmployeeActualSummary({
      emp,
      state,
      dateFilterFn: cycleFilterFn,
      targetMonthStr: monthStr,
      targetBranchId: null
    });

    // 3. Payroll Timeline Engine (Payslip Print & Details)
    const timeline = buildEmployeeMonthTimeline({
      emp,
      month: monthStr,
      state,
      startCutoff: range.startDate,
      endCutoff: range.endDate,
      selectedBranchId: null
    });

    // 4. Biometric Punches Modal Timeline
    const empPunches = (state.shifts || []).filter(s => {
      const eId = String(emp.id || '');
      const eCode = String(emp.code || '');
      const sId = String(s.employeeId || '');
      const sCode = String(s.employeeCode || '');
      return (eId && (sId === eId || sCode === eId)) || (eCode && (sId === eCode || sCode === eCode));
    });

    const punchesTimeline = buildCycleAttendanceTimeline(emp, empPunches, state, {
      cycleRange: range,
      selectedMonth: monthStr,
      filterMode: 'month'
    });

    const monthPunches = empPunches.filter(s => cycleFilterFn(s.date) && s.status !== 'cancelled' && !s.isCancelled);
    const punchesRegularHours = monthPunches.reduce((acc, p) => acc + (getEffectiveShiftHours(p, state) || 0), 0);
    const punchesApprovedOt = monthPunches.reduce((acc, p) => acc + (getShiftHoursMetrics(p, state).isOvertimeApproved ? getShiftHoursMetrics(p, state).overtimeHours : 0), 0);
    const timelinePaidLeaves = (punchesTimeline || []).filter(p => p && p.recordType === 'leave' && !p.isUnpaid && (parseFloat(p.hours || p.regularHours || p.payableHours) > 0));
    const punchesPaidLeaveHours = timelinePaidLeaves.reduce((acc, p) => acc + (parseFloat(p.hours || p.regularHours || p.payableHours) || 0), 0);
    const punchesTotalRegular = Math.round((punchesRegularHours + punchesPaidLeaveHours) * 100) / 100;
    const punchesTotalHours = Math.round((punchesTotalRegular + punchesApprovedOt) * 100) / 100;

    // Values comparison
    const authTotalHours = Math.round((auth.totalHours || 0) * 100) / 100;
    const authRegHours = Math.round((auth.regularHours || 0) * 100) / 100;
    const authOtHours = Math.round((auth.approvedOvertimeHours || 0) * 100) / 100;

    const finTotalHours = Math.round((fin.totalHours || 0) * 100) / 100;
    const finRegHours = Math.round((fin.hours || 0) * 100) / 100;
    const finOtHours = Math.round((fin.approvedOvertimeHours || 0) * 100) / 100;

    const timeTotalPayable = Math.round((timeline.stats?.totalPayableHours || 0) * 100) / 100;
    const timeRegHours = Math.round((timeline.stats?.totalRegularHours || 0) * 100) / 100;
    const timeOtHours = Math.round((timeline.stats?.totalOvertimeHours || 0) * 100) / 100;

    const isAuthFinMatch = (Math.abs(authTotalHours - finTotalHours) < 0.05) &&
                           (Math.abs(authRegHours - finRegHours) < 0.05) &&
                           (Math.abs(authOtHours - finOtHours) < 0.05);

    const isAuthTimeMatch = (Math.abs(authTotalHours - timeTotalPayable) < 0.05);

    const isAuthPunchesMatch = (Math.abs(authTotalHours - punchesTotalHours) < 0.05);

    const isPerfect = isAuthFinMatch && isAuthTimeMatch && isAuthPunchesMatch;
    if (isPerfect) perfectMatchCount++;

    results.push({
      code: emp.code,
      name: emp.name.slice(0, 16),
      authTotal: authTotalHours,
      finTotal: finTotalHours,
      timePayable: timeTotalPayable,
      punchesTotal: punchesTotalHours,
      regular: authRegHours,
      overtime: authOtHours,
      netSalary: auth.netSalary,
      status: isPerfect ? 'PERFECT 100% ✅' : 'MISMATCH ❌'
    });
  });

  console.table(results);
  console.log(`\n======================================================`);
  console.log(`AUDIT RESULT: ${perfectMatchCount} / ${employees.length} EMPLOYEES HAVE 100% PARITY ACROSS ALL 4 SCREENS!`);
  console.log(`======================================================`);
}

main();
