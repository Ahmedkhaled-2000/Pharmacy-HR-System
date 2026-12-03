import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEffectiveWagePolicy, calculateFixedSalaryRates } from '../src/utils/wagePolicyHelper.js';
import { calculateRatesAndSalaries } from '../src/utils/branchMatcher.js';
import { getAuthoritativeEmployeeRates } from '../src/utils/unifiedPayrollEngine.js';
import { computeLatenessFinancialAmount } from '../src/utils/latePenaltyEngine.js';
import { computeAdjustmentMonetaryBreakdown } from '../src/utils/adjustmentCalculationEngine.js';

test('fixed_salary bypasses numeric <150 / >=2000 heuristic and divides dailyRate by gross workHoursPerDay', () => {
  const rates = calculateFixedSalaryRates({
    monthlyBaseSalary: 1800,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 1
  });
  assert.equal(rates.monthlySalary, 1800);
  assert.equal(rates.dailyRate, 69.23);
  assert.equal(rates.hourlyRate, 8.65); // 69.23 / 8 (gross hours, NOT 7)
  assert.equal(Math.round(rates.minuteRate * 10000) / 10000, Math.round((8.65 / 60) * 10000) / 10000);
  assert.equal(rates.netHours, 7);
  assert.equal(rates.workHoursPerDay, 8);
  assert.equal(rates.workDaysPerMonth, 26);
  assert.equal(rates.breakHours, 1);

  const viaBranchMatcher = calculateRatesAndSalaries({
    salaryInput: 1800,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 1,
    wageMode: 'fixed_salary'
  });
  assert.equal(viaBranchMatcher.monthlySalary, 1800);
  assert.equal(viaBranchMatcher.dailyRate, 69.23);
  assert.equal(viaBranchMatcher.hourlyRate, 8.65);

  // Legacy monthly_hourly remains untouched when wageMode is omitted or 'monthly_hourly'
  const legacyRates = calculateRatesAndSalaries({
    salaryInput: 650,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    breakHours: 1
  });
  assert.equal(legacyRates.monthlySalary, 5200);
  assert.equal(legacyRates.dailyRate, 200);
  assert.equal(legacyRates.hourlyRate, 28.57); // 200 / (8 - 1)
});

test('wageHistory isolates closed cycles from later switch to fixed_salary and respects effectiveFromCycle without history', () => {
  const empWithHistory = {
    id: 'e1',
    salary: '6000',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6000,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      effectiveFromCycle: '2026-12'
    },
    wageHistory: [
      {
        effectiveFromCycle: '2026-10',
        wageMode: 'monthly_hourly',
        salary: '650',
        workHoursPerDay: '8',
        workDaysPerMonth: '26'
      },
      {
        effectiveFromCycle: '2026-12',
        wageMode: 'fixed_salary',
        salary: '6000',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        fixedSalaryConfig: {
          monthlyBaseSalary: 6000,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_punch_day',
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  };

  const novPolicy = resolveEffectiveWagePolicy(empWithHistory, null, '2026-11');
  assert.equal(novPolicy.wageMode, 'monthly_hourly');
  assert.equal(novPolicy.salaryInput, 650);

  const novRates = getAuthoritativeEmployeeRates(empWithHistory, null, null, '2026-11-10');
  assert.equal(novRates.wageMode, 'monthly_hourly');
  assert.equal(novRates.baseSalary, 5200);

  const decPolicy = resolveEffectiveWagePolicy(empWithHistory, null, '2026-12');
  assert.equal(decPolicy.wageMode, 'fixed_salary');
  assert.equal(decPolicy.logicType, 'fixed_punch_day');
  assert.equal(decPolicy.monthlyBaseSalary, 6000);

  // Without wageHistory, querying a cycle prior to effectiveFromCycle falls back safely to monthly_hourly
  const empWithoutHistory = {
    id: 'e1_nohist',
    salary: '650',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6000,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day',
      effectiveFromCycle: '2026-12'
    }
  };
  const preSwitchPolicy = resolveEffectiveWagePolicy(empWithoutHistory, null, '2026-11');
  assert.equal(preSwitchPolicy.wageMode, 'monthly_hourly');
  assert.equal(preSwitchPolicy.salaryInput, 650);

  const postSwitchPolicy = resolveEffectiveWagePolicy(empWithoutHistory, null, '2026-12');
  assert.equal(postSwitchPolicy.wageMode, 'fixed_salary');
  assert.equal(postSwitchPolicy.monthlyBaseSalary, 6000);
});

test('getAuthoritativeEmployeeRates honors branch-level fixed_salary config independently from other branches', () => {
  const emp = {
    id: 'e2',
    branchId: 'b1',
    salary: '650',
    wageMode: 'monthly_hourly',
    branchesDetails: [
      { branchId: 'b1', salary: '650', workHoursPerDay: 8, workDaysPerMonth: 26, wageMode: 'monthly_hourly' },
      {
        branchId: 'b2',
        salary: '5200',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'fixed_salary',
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 1,
          logicType: 'fixed_actual_strict',
          graceMinutes: 15
        }
      }
    ]
  };

  const b1Rates = getAuthoritativeEmployeeRates(emp, 'b1', null, '2026-12-03');
  assert.equal(b1Rates.wageMode, 'monthly_hourly');
  assert.equal(b1Rates.dailyRate, 200);
  assert.equal(b1Rates.hourlyRate, 25);

  const b2Rates = getAuthoritativeEmployeeRates(emp, 'b2', null, '2026-12-03');
  assert.equal(b2Rates.wageMode, 'fixed_salary');
  assert.equal(b2Rates.dailyRate, 200);
  assert.equal(b2Rates.hourlyRate, 25); // 200 / 8 (gross, breakHours=1 NOT subtracted)
  assert.equal(b2Rates.fixedPolicy.logicType, 'fixed_actual_strict');
  assert.equal(b2Rates.fixedPolicy.graceMinutes, 15);
});

test('computeLatenessFinancialAmount and computeAdjustmentMonetaryBreakdown use fixed_salary rates without break subtraction or guessing', () => {
  const empSmallSalaryFixed = {
    id: 'e3',
    branchId: 'b1',
    salary: '1800',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 1,
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 1800,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      logicType: 'fixed_actual_strict',
      enableLatePenaltyPolicy: true,
      graceMinutes: 15
    },
    branchesDetails: [
      {
        branchId: 'b1',
        salary: '1800',
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHours: 1,
        wageMode: 'fixed_salary',
        fixedSalaryConfig: {
          monthlyBaseSalary: 1800,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 1,
          logicType: 'fixed_actual_strict',
          enableLatePenaltyPolicy: true,
          graceMinutes: 15
        }
      }
    ]
  };

  // dailyRate = 1800 / 26 = 69.23, hourlyRate = 69.23 / 8 = 8.65, minuteRate = 8.65 / 60
  const lateness60 = computeLatenessFinancialAmount(60, empSmallSalaryFixed, 'b1', null, '2026-12-03');
  assert.equal(lateness60, 8.65);

  const adjDays = computeAdjustmentMonetaryBreakdown({
    emp: empSmallSalaryFixed,
    branchId: 'b1',
    date: '2026-12-03',
    unitType: 'days',
    unitValue: 2
  });
  assert.equal(adjDays.dailyRate, 69.23);
  assert.equal(adjDays.amount, 138.46);

  const adjHours = computeAdjustmentMonetaryBreakdown({
    emp: empSmallSalaryFixed,
    branchId: 'b1',
    date: '2026-12-03',
    unitType: 'hours',
    unitValue: 4
  });
  assert.equal(adjHours.hourlyRate, 8.65);
  assert.equal(adjHours.amount, 34.6);
});

test('historical wageHistory entry without fixedSalaryConfig is not mutated by later fixedSalaryConfig hours/days/break/logic', () => {
  const emp = {
    id: 'e_hist_isolation',
    salary: '9000',
    workHoursPerDay: '10',
    workDaysPerMonth: '22',
    breakHours: 2,
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 9000,
      workDaysPerMonth: 22,
      workHoursPerDay: 10,
      breakHoursPerDay: 2,
      logicType: 'fixed_actual_strict',
      graceMinutes: 30,
      effectiveFromCycle: '2026-12'
    },
    wageHistory: [
      {
        effectiveFromCycle: '2026-10',
        wageMode: 'monthly_hourly',
        salary: '650',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        breakHours: '0'
      },
      {
        effectiveFromCycle: '2026-12',
        wageMode: 'fixed_salary',
        salary: '9000',
        workHoursPerDay: '10',
        workDaysPerMonth: '22',
        breakHours: '2',
        fixedSalaryConfig: {
          monthlyBaseSalary: 9000,
          workDaysPerMonth: 22,
          workHoursPerDay: 10,
          breakHoursPerDay: 2,
          logicType: 'fixed_actual_strict',
          graceMinutes: 30,
          effectiveFromCycle: '2026-12'
        }
      }
    ]
  };

  const novPolicy = resolveEffectiveWagePolicy(emp, null, '2026-11');
  assert.equal(novPolicy.wageMode, 'monthly_hourly');
  assert.equal(novPolicy.salaryInput, 650);
  assert.equal(novPolicy.workHoursPerDay, 8);
  assert.equal(novPolicy.workDaysPerMonth, 26);
  assert.equal(novPolicy.breakHours, 0);
  assert.equal(novPolicy.logicType, 'fixed_full');
  assert.equal(novPolicy.graceMinutes, 15);

  const novRates = getAuthoritativeEmployeeRates(emp, null, null, '2026-11-15');
  assert.equal(novRates.wageMode, 'monthly_hourly');
  assert.equal(novRates.baseSalary, 5200);
  assert.equal(novRates.workHoursPerDay, 8);
  assert.equal(novRates.workDaysPerMonth, 26);
  assert.equal(novRates.dailyRate, 200);
  assert.equal(novRates.hourlyRate, 25);
});

test('branchDetail explicitZeroSalary and branch-level salary are not overridden by inherited emp.fixedSalaryConfig.monthlyBaseSalary', () => {
  const emp = {
    id: 'e_branch_override',
    branchId: 'b1',
    salary: '6000',
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      monthlyBaseSalary: 6000,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      logicType: 'fixed_punch_day'
    },
    branchesDetails: [
      { branchId: 'b1', salary: '6000', workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'b2', salary: '3900', workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'b3', salary: '0', explicitZeroSalary: true, workHoursPerDay: 8, workDaysPerMonth: 26 }
    ]
  };

  const b2Policy = resolveEffectiveWagePolicy(emp, emp.branchesDetails[1], '2026-12');
  assert.equal(b2Policy.wageMode, 'fixed_salary');
  assert.equal(b2Policy.monthlyBaseSalary, 3900);
  assert.equal(b2Policy.salaryInput, 3900);

  const b2Rates = getAuthoritativeEmployeeRates(emp, 'b2', null, '2026-12-03');
  assert.equal(b2Rates.baseSalary, 3900);
  assert.equal(b2Rates.dailyRate, 150);

  const b3Policy = resolveEffectiveWagePolicy(emp, emp.branchesDetails[2], '2026-12');
  assert.equal(b3Policy.wageMode, 'fixed_salary');
  assert.equal(b3Policy.monthlyBaseSalary, 0);
  assert.equal(b3Policy.salaryInput, 0);

  const b3Rates = getAuthoritativeEmployeeRates(emp, 'b3', null, '2026-12-03');
  assert.equal(b3Rates.baseSalary, 0);
  assert.equal(b3Rates.dailyRate, 0);
});
