import https from 'https';
import {
  recalculateEmployeeCycleLateness,
  computeLatenessFinancialAmount,
  isVariableScheduleEmployee
} from '../src/utils/latePenaltyEngine.js';
import { getCycleDateRange } from '../src/utils/periodEngine.js';

const agent = new https.Agent({ rejectUnauthorized: false });

https.get('https://169-58-214-20.sslip.io/api/settings', { agent }, async (res) => {
  let raw = '';
  res.on('data', c => raw += c);
  res.on('end', async () => {
    const data = JSON.parse(raw);
    const state = data.value || data;

    const employees = state.employees || [];
    const orgSettings = state.orgSettings || {};
    const storedLateIncidents = state.lateIncidents || [];
    const shifts = state.shifts || [];

    const cyclesToAudit = ['2026-11', '2026-12'];

    console.log('========================================================================');
    console.log('🔍 Enterprise Deep Audit: All Employees Late Penalties & Policy Sync');
    console.log('========================================================================');
    console.log(`Auditing ${employees.length} employees across cycles: ${cyclesToAudit.join(', ')}`);

    const discrepancyReport = [];
    const perfectEmployees = [];

    for (const cycleMonth of cyclesToAudit) {
      console.log(`\n--- Cycle: ${cycleMonth} ---`);
      const range = getCycleDateRange(cycleMonth, orgSettings);
      const cycleFilter = (d) => d && d >= range.startDate && d <= range.endDate;

      let cycleTotalCalculatedIncidents = 0;
      let cycleTotalStoredIncidents = 0;
      let cycleTotalActiveDeductions = 0;
      let cycleTotalDeductionMins = 0;
      let cycleTotalDeductionAmt = 0;

      for (const emp of employees) {
        const empIdStr = String(emp.id);
        const empCodeStr = emp.code ? String(emp.code) : '';
        const isFlexible = isVariableScheduleEmployee(emp);

        // 1. Stored incidents in state.lateIncidents
        const empStored = storedLateIncidents.filter(inc => {
          if (!inc) return false;
          const match = String(inc.employeeId) === empIdStr || (empCodeStr && String(inc.employeeCode) === empCodeStr);
          return match && cycleFilter(inc.date);
        });

        const storedActive = empStored.filter(i =>
          i &&
          i.actionType !== 'grace' &&
          !i.waived &&
          i.status !== 'cancelled' &&
          !i.isCancelled &&
          i.status !== 'approved_permission_exempt' &&
          (parseFloat(i.deductionMinutes) > 0 || parseFloat(i.penaltyAmount) > 0)
        );
        const storedActiveMins = storedActive.reduce((sum, i) => sum + (parseFloat(i.deductionMinutes) || 0), 0);
        const storedActiveAmt = storedActive.reduce((sum, i) => sum + (parseFloat(i.penaltyAmount) || 0), 0);

        // 2. Dynamic Authoritative Calculation
        let recalcIncidents = [];
        if (!isFlexible) {
          const res = recalculateEmployeeCycleLateness({
            employeeId: emp.id,
            cycleFilterFn: cycleFilter,
            state,
            payrollCycleId: cycleMonth
          });
          recalcIncidents = res.incidents || [];
        }

        const recalcActive = recalcIncidents.filter(i =>
          i &&
          i.actionType !== 'grace' &&
          !i.waived &&
          i.status !== 'cancelled' &&
          !i.isCancelled &&
          i.status !== 'approved_permission_exempt' &&
          (parseFloat(i.deductionMinutes) > 0 || parseFloat(i.penaltyAmount) > 0)
        );
        const recalcActiveMins = recalcActive.reduce((sum, i) => sum + (parseFloat(i.deductionMinutes) || 0), 0);
        const recalcActiveAmt = recalcActive.reduce((sum, i) => sum + (parseFloat(i.penaltyAmount) || 0), 0);

        cycleTotalCalculatedIncidents += recalcIncidents.length;
        cycleTotalStoredIncidents += empStored.length;
        cycleTotalActiveDeductions += recalcActive.length;
        cycleTotalDeductionMins += recalcActiveMins;
        cycleTotalDeductionAmt += recalcActiveAmt;

        // Check for any discrepancy between stored and calculated
        const diffCount = recalcIncidents.length - empStored.length;
        const diffActiveCount = recalcActive.length - storedActive.length;
        const diffMins = recalcActiveMins - storedActiveMins;
        const diffAmt = Math.round((recalcActiveAmt - storedActiveAmt) * 100) / 100;

        const hasDiscrepancy = diffCount !== 0 || diffActiveCount !== 0 || diffMins !== 0 || Math.abs(diffAmt) > 0.05;

        if (hasDiscrepancy) {
          discrepancyReport.push({
            cycle: cycleMonth,
            employeeId: emp.id,
            code: emp.code,
            name: emp.name,
            branch: emp.branchName || emp.branchId,
            isFlexible,
            storedTotal: empStored.length,
            storedActive: storedActive.length,
            storedMins: storedActiveMins,
            storedAmt: storedActiveAmt.toFixed(2),
            recalcTotal: recalcIncidents.length,
            recalcActive: recalcActive.length,
            recalcMins: recalcActiveMins,
            recalcAmt: recalcActiveAmt.toFixed(2),
            diffCount,
            diffActiveCount,
            diffMins,
            diffAmt
          });
        } else {
          if (recalcIncidents.length > 0) {
            perfectEmployees.push({
              cycle: cycleMonth,
              name: emp.name,
              code: emp.code,
              totalIncidents: recalcIncidents.length,
              activeDeductions: recalcActive.length,
              deductedMins: recalcActiveMins,
              deductedAmt: recalcActiveAmt.toFixed(2)
            });
          }
        }
      }

      console.log(`Cycle Summary: ${cycleTotalCalculatedIncidents} calculated incidents (${cycleTotalActiveDeductions} active deductions, ${cycleTotalDeductionMins} mins, ${cycleTotalDeductionAmt.toFixed(2)} EGP)`);
      console.log(`Stored Incidents in DB: ${cycleTotalStoredIncidents}`);
    }

    console.log('\n========================================================================');
    console.log('📊 AUDIT RESULTS:');
    console.log('========================================================================');
    if (discrepancyReport.length === 0) {
      console.log('✅ ALL EMPLOYEES MATCH 100% PERFECTLY WITH ZERO DISCREPANCIES!');
    } else {
      console.log(`⚠️ FOUND ${discrepancyReport.length} DISCREPANCY CASES REQUIRING RECONCILIATION:`);
      console.table(discrepancyReport);
    }

    console.log(`\nSample of Employees with Perfect Match (${perfectEmployees.length} entries with activity):`);
    console.table(perfectEmployees.slice(0, 15));
  });
});
