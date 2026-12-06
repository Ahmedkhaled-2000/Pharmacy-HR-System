import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBranchWageFormState,
  buildBranchWageSavePayload,
  buildQuickEmployeeWageSyncPayload,
  buildSimulatedEmployeeForWhatIf,
  runWhatIfCycleSimulation
} from '../src/utils/wageFormHelper.js';
import { resolveEffectiveWagePolicy } from '../src/utils/wagePolicyHelper.js';

test('legacy employee without wageMode loads as monthly_hourly and preserves prior salary/hours/days', () => {
  const legacyEmp = {
    id: 'emp_legacy_1',
    name: 'د. سارة أحمد',
    branchId: 'b1',
    salary: '650',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    breakHours: '1'
  };

  const loaded = normalizeBranchWageFormState(
    {
      branchId: 'b1',
      salary: legacyEmp.salary,
      workHoursPerDay: legacyEmp.workHoursPerDay,
      workDaysPerMonth: legacyEmp.workDaysPerMonth,
      breakHours: legacyEmp.breakHours
    },
    legacyEmp,
    '2026-12'
  );

  assert.equal(loaded.wageMode, 'monthly_hourly');
  assert.equal(loaded.salary, '650');
  assert.equal(loaded.workHours, '8');
  assert.equal(loaded.workDays, '26');
  assert.equal(loaded.breakHours, '1');
  assert.equal(loaded.fixedSalaryConfig.logicType, 'fixed_full');
  assert.equal(loaded.fixedSalaryConfig.enableLatePenaltyPolicy, false);
  assert.deepEqual(loaded.wageHistory, []);
});

test('switching a branch to fixed_salary produces accurate branchesDetails, root mirror, and wageHistory with prior monthly_hourly snapshot', () => {
  const editingEmp = {
    id: 'emp_switch_1',
    name: 'أحمد محمود',
    branchId: 'b1',
    salary: '650',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    breakHours: '0',
    branchesDetails: [
      {
        branchId: 'b1',
        branchName: 'الفرع الرئيسي',
        salary: '650',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        breakHours: '0'
      }
    ]
  };

  const editedBranches = [
    {
      id: 'row_1',
      branchId: 'b1',
      salary: '6000',
      workHours: '8',
      workDays: '26',
      breakHours: '1',
      wageMode: 'fixed_salary',
      effectiveFromCycle: '2026-12',
      fixedSalaryConfig: {
        logicType: 'fixed_actual_strict',
        monthlyBaseSalary: 6000,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        breakHoursPerDay: 1,
        graceMinutes: 15,
        enableLatePenaltyPolicy: true,
        requireMinHoursThreshold: false,
        thresholdMode: 'percentage',
        thresholdValue: 75,
        effectiveFromCycle: '2026-12'
      },
      wageHistory: []
    }
  ];

  const payload = buildBranchWageSavePayload({
    branchesDetails: editedBranches,
    archivedBranchesDetails: [],
    editingEmp,
    branches: [{ id: 'b1', name: 'الفرع الرئيسي', branchCode: 'BR-1' }],
    orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
    activeCycleOverride: '2026-12'
  });

  assert.equal(payload.branchesDetails.length, 1);
  const b1 = payload.branchesDetails[0];
  assert.equal(b1.wageMode, 'fixed_salary');
  assert.equal(b1.salary, '6000');
  assert.equal(b1.fixedSalaryConfig.logicType, 'fixed_actual_strict');
  assert.equal(b1.fixedSalaryConfig.monthlyBaseSalary, 6000);
  assert.equal(b1.fixedSalaryConfig.graceMinutes, 15);
  assert.equal(b1.fixedSalaryConfig.enableLatePenaltyPolicy, true);
  assert.equal(b1.fixedSalaryConfig.effectiveFromCycle, '2026-12');

  // Root mirror synced from branchesDetails[0]
  assert.equal(payload.rootWageFields.wageMode, 'fixed_salary');
  assert.equal(payload.rootWageFields.salary, '6000');
  assert.equal(payload.rootWageFields.fixedSalaryConfig.logicType, 'fixed_actual_strict');
  assert.equal(payload.rootWageFields.wageHistory.length, 2);

  // Prior cycle snapshot preserved as monthly_hourly, current cycle as fixed_salary
  const prevPolicy = resolveEffectiveWagePolicy(
    { ...editingEmp, ...payload.rootWageFields, branchesDetails: payload.branchesDetails },
    b1,
    '2026-11'
  );
  assert.equal(prevPolicy.wageMode, 'monthly_hourly');
  assert.equal(prevPolicy.salaryInput, 650);

  const currPolicy = resolveEffectiveWagePolicy(
    { ...editingEmp, ...payload.rootWageFields, branchesDetails: payload.branchesDetails },
    b1,
    '2026-12'
  );
  assert.equal(currPolicy.wageMode, 'fixed_salary');
  assert.equal(currPolicy.monthlyBaseSalary, 6000);
  assert.equal(currPolicy.logicType, 'fixed_actual_strict');
});

test('Logic 1 (fixed_full) forces enableLatePenaltyPolicy to false even if toggled earlier', () => {
  const payload = buildBranchWageSavePayload({
    branchesDetails: [
      {
        id: 'row_1',
        branchId: 'b1',
        salary: '5000',
        workHours: '8',
        workDays: '26',
        breakHours: '1',
        wageMode: 'fixed_salary',
        effectiveFromCycle: '2026-12',
        fixedSalaryConfig: {
          logicType: 'fixed_full',
          enableLatePenaltyPolicy: true,
          graceMinutes: 15
        }
      }
    ],
    archivedBranchesDetails: [],
    editingEmp: null,
    branches: [{ id: 'b1', name: 'فرع 1', branchCode: 'B1' }],
    activeCycleOverride: '2026-12'
  });

  assert.equal(payload.branchesDetails[0].fixedSalaryConfig.logicType, 'fixed_full');
  assert.equal(payload.branchesDetails[0].fixedSalaryConfig.enableLatePenaltyPolicy, false);
});

test('switching Branch 2 only keeps Branch 1 as monthly_hourly and Branch 2 as fixed_salary', () => {
  const editingEmp = {
    id: 'emp_multi_1',
    branchId: 'b1',
    salary: '650',
    branchesDetails: [
      { branchId: 'b1', salary: '650', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0', wageMode: 'monthly_hourly' },
      { branchId: 'b2', salary: '500', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0', wageMode: 'monthly_hourly' }
    ]
  };

  const editedBranches = [
    normalizeBranchWageFormState(editingEmp.branchesDetails[0], editingEmp, '2026-12'),
    {
      ...normalizeBranchWageFormState(editingEmp.branchesDetails[1], editingEmp, '2026-12'),
      wageMode: 'fixed_salary',
      salary: '5200',
      fixedSalaryConfig: {
        logicType: 'fixed_punch_day',
        monthlyBaseSalary: 5200,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        breakHoursPerDay: 1,
        requireMinHoursThreshold: true,
        thresholdMode: 'percentage',
        thresholdValue: 75,
        enableLatePenaltyPolicy: false,
        effectiveFromCycle: '2026-12'
      }
    }
  ];

  const payload = buildBranchWageSavePayload({
    branchesDetails: editedBranches,
    archivedBranchesDetails: [],
    editingEmp,
    branches: [
      { id: 'b1', name: 'فرع 1', branchCode: 'B1' },
      { id: 'b2', name: 'فرع 2', branchCode: 'B2' }
    ],
    activeCycleOverride: '2026-12'
  });

  assert.equal(payload.branchesDetails[0].wageMode, 'monthly_hourly');
  assert.equal(payload.branchesDetails[0].fixedSalaryConfig, null);
  assert.equal(payload.rootWageFields.wageMode, 'monthly_hourly');

  assert.equal(payload.branchesDetails[1].wageMode, 'fixed_salary');
  assert.equal(payload.branchesDetails[1].fixedSalaryConfig.logicType, 'fixed_punch_day');
  assert.equal(payload.branchesDetails[1].fixedSalaryConfig.requireMinHoursThreshold, true);
  assert.equal(payload.branchesDetails[1].wageHistory.length, 2);
});

test('archived branch preservation and restoration retains wageMode, fixedSalaryConfig, and wageHistory', () => {
  const archivedFixed = {
    branchId: 'b2',
    branchName: 'فرع 2',
    branchCode: 'B2',
    salary: '7800',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    breakHours: '1',
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      logicType: 'fixed_punch_day',
      monthlyBaseSalary: 7800,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      requireMinHoursThreshold: true,
      thresholdMode: 'fixed_hours',
      thresholdValue: 6,
      enableLatePenaltyPolicy: true,
      effectiveFromCycle: '2026-12'
    },
    wageHistory: [
      { effectiveFromCycle: '2026-11', wageMode: 'monthly_hourly', salary: '700', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0' },
      { effectiveFromCycle: '2026-12', wageMode: 'fixed_salary', salary: '7800', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '1' }
    ]
  };

  const payloadWithArchived = buildBranchWageSavePayload({
    branchesDetails: [
      { id: 'row_1', branchId: 'b1', salary: '650', workHours: '8', workDays: '26', breakHours: '0', wageMode: 'monthly_hourly' }
    ],
    archivedBranchesDetails: [archivedFixed],
    editingEmp: { id: 'emp_arch_1' },
    branches: [
      { id: 'b1', name: 'فرع 1', branchCode: 'B1' },
      { id: 'b2', name: 'فرع 2', branchCode: 'B2' }
    ],
    activeCycleOverride: '2026-12'
  });

  assert.equal(payloadWithArchived.archivedBranchesDetails.length, 1);
  const preserved = payloadWithArchived.archivedBranchesDetails[0];
  assert.equal(preserved.wageMode, 'fixed_salary');
  assert.equal(preserved.fixedSalaryConfig.thresholdMode, 'fixed_hours');
  assert.equal(preserved.fixedSalaryConfig.thresholdValue, 6);
  assert.equal(preserved.wageHistory.length, 2);

  // Restore into active form state
  const restored = normalizeBranchWageFormState(preserved, null, '2026-12');
  assert.equal(restored.wageMode, 'fixed_salary');
  assert.equal(restored.salary, '7800');
  assert.equal(restored.fixedSalaryConfig.logicType, 'fixed_punch_day');
  assert.equal(restored.fixedSalaryConfig.thresholdMode, 'fixed_hours');
  assert.equal(restored.fixedSalaryConfig.thresholdValue, 6);
  assert.equal(restored.wageHistory.length, 2);
});

test('buildSimulatedEmployeeForWhatIf & runWhatIfCycleSimulation compute accurate What-If net salary without mutating state', () => {
  const originalEmp = {
    id: 'emp_sim_1',
    code: '501',
    name: 'كريم علي',
    branchId: 'b1',
    salary: '650', // 5200/month => 200/day
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    breakHours: '0',
    wageMode: 'monthly_hourly',
    branchesDetails: [
      { branchId: 'b1', branchName: 'فرع 1', salary: '650', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0', wageMode: 'monthly_hourly' }
    ]
  };

  const baseState = {
    employees: [originalEmp],
    branches: [{ id: 'b1', name: 'فرع 1', branchCode: 'B1' }],
    shifts: [
      { id: 's1', employeeId: 'emp_sim_1', branchId: 'b1', date: '2026-11-01', timeIn: '09:00', timeOut: '17:00', hours: 8, status: 'completed' },
      { id: 's2', employeeId: 'emp_sim_1', branchId: 'b1', date: '2026-11-02', timeIn: '09:00', timeOut: '17:00', hours: 8, status: 'completed' }
    ],
    rosters: [],
    requests: [],
    lateIncidents: [],
    loans: [],
    adjustments: [],
    secondments: [],
    bylaws: { lateness: { enabled: false } },
    orgSettings: {
      payrollPeriodType: 'custom',
      payrollCustomFrom: '2026-11-01',
      payrollCustomTo: '2026-11-30'
    }
  };

  const stateSnapshotBefore = JSON.stringify(baseState);

  const editedBranches = [
    {
      id: 'row_1',
      branchId: 'b1',
      salary: '7800',
      workHours: '8',
      workDays: '26',
      breakHours: '0',
      wageMode: 'fixed_salary',
      effectiveFromCycle: '2026-11',
      fixedSalaryConfig: {
        logicType: 'fixed_full',
        monthlyBaseSalary: 7800,
        workDaysPerMonth: 26,
        workHoursPerDay: 8,
        breakHoursPerDay: 0,
        enableLatePenaltyPolicy: false,
        effectiveFromCycle: '2026-11'
      }
    }
  ];

  const simulatedEmp = buildSimulatedEmployeeForWhatIf({
    editingEmp: originalEmp,
    branchesDetails: editedBranches,
    archivedBranchesDetails: [],
    branches: baseState.branches,
    orgSettings: baseState.orgSettings,
    activeCycleOverride: '2026-11'
  });

  const simResult = runWhatIfCycleSimulation({
    state: baseState,
    editingEmp: originalEmp,
    simulatedEmployee: simulatedEmp,
    monthStr: '2026-11'
  });

  // Verify original state was not mutated
  assert.equal(JSON.stringify(baseState), stateSnapshotBefore);
  assert.equal(originalEmp.wageMode, 'monthly_hourly');

  assert.equal(simResult.currentSummary.wageMode, 'monthly_hourly');
  assert.equal(simResult.currentSummary.netSalary, 400); // 2 days * 200/day = 400

  assert.equal(simResult.simulatedSummary.wageMode, 'fixed_salary');
  assert.equal(simResult.simulatedSummary.fixedLogicType, 'fixed_full');
  assert.equal(simResult.simulatedSummary.netSalary, 7800); // fixed_full full monthly base
  assert.equal(simResult.deltaNetSalary, 7400);
});

test('Quick Edit (EmployeeModal) syncs wageMode, fixedSalaryConfig.monthlyBaseSalary, logicType, primary branchesDetails[0], and wageHistory without touching secondary branches', () => {
  const editingEmp = {
    id: 'emp_quick_1',
    name: 'د. عمر حسن',
    branchId: 'b1',
    salary: '5200',
    workHoursPerDay: '8',
    workDaysPerMonth: '26',
    breakHours: '1',
    wageMode: 'fixed_salary',
    fixedSalaryConfig: {
      logicType: 'fixed_punch_day',
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      requireMinHoursThreshold: true,
      thresholdMode: 'fixed_hours',
      thresholdValue: 6,
      enableLatePenaltyPolicy: true,
      effectiveFromCycle: '2026-11'
    },
    wageHistory: [
      {
        effectiveFromCycle: '2026-11',
        wageMode: 'fixed_salary',
        salary: '5200',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        breakHours: '1',
        fixedSalaryConfig: {
          logicType: 'fixed_punch_day',
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 1,
          requireMinHoursThreshold: true,
          thresholdMode: 'fixed_hours',
          thresholdValue: 6,
          enableLatePenaltyPolicy: true,
          effectiveFromCycle: '2026-11'
        }
      }
    ],
    branchesDetails: [
      {
        branchId: 'b1',
        branchName: 'الفرع الأول',
        salary: '5200',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        breakHours: '1',
        wageMode: 'fixed_salary',
        fixedSalaryConfig: {
          logicType: 'fixed_punch_day',
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          breakHoursPerDay: 1,
          requireMinHoursThreshold: true,
          thresholdMode: 'fixed_hours',
          thresholdValue: 6,
          enableLatePenaltyPolicy: true,
          effectiveFromCycle: '2026-11'
        },
        wageHistory: [
          {
            effectiveFromCycle: '2026-11',
            wageMode: 'fixed_salary',
            salary: '5200',
            workHoursPerDay: '8',
            workDaysPerMonth: '26',
            breakHours: '1',
            fixedSalaryConfig: {
              logicType: 'fixed_punch_day',
              monthlyBaseSalary: 5200,
              workDaysPerMonth: 26,
              workHoursPerDay: 8,
              breakHoursPerDay: 1,
              requireMinHoursThreshold: true,
              thresholdMode: 'fixed_hours',
              thresholdValue: 6,
              enableLatePenaltyPolicy: true,
              effectiveFromCycle: '2026-11'
            }
          }
        ]
      },
      {
        branchId: 'b2',
        branchName: 'الفرع الثاني',
        salary: '400',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        breakHours: '0',
        wageMode: 'monthly_hourly',
        fixedSalaryConfig: null
      }
    ]
  };

  const branches = [
    { id: 'b1', name: 'الفرع الأول', branchCode: 'B1' },
    { id: 'b2', name: 'الفرع الثاني', branchCode: 'B2' }
  ];

  // 1) Update salary & logic in 2026-12 via Quick Edit
  const sync1 = buildQuickEmployeeWageSyncPayload({
    editingEmp,
    salary: 6500,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    wageMode: 'fixed_salary',
    fixedLogicType: 'fixed_actual_strict',
    branches,
    activeCycleOverride: '2026-12'
  });

  assert.equal(sync1.rootWageFields.wageMode, 'fixed_salary');
  assert.equal(sync1.rootWageFields.salary, '6500');
  assert.equal(sync1.rootWageFields.fixedSalaryConfig.monthlyBaseSalary, 6500);
  assert.equal(sync1.rootWageFields.fixedSalaryConfig.logicType, 'fixed_actual_strict');
  assert.equal(sync1.rootWageFields.fixedSalaryConfig.enableLatePenaltyPolicy, true);
  assert.equal(sync1.branchesDetails.length, 2);
  assert.equal(sync1.branchesDetails[0].salary, '6500');
  assert.equal(sync1.branchesDetails[0].fixedSalaryConfig.monthlyBaseSalary, 6500);
  assert.equal(sync1.branchesDetails[0].fixedSalaryConfig.logicType, 'fixed_actual_strict');
  // Secondary branch stays untouched
  assert.equal(sync1.branchesDetails[1].branchId, 'b2');
  assert.equal(sync1.branchesDetails[1].salary, '400');
  assert.equal(sync1.branchesDetails[1].wageMode, 'monthly_hourly');

  const updatedEmp = {
    ...editingEmp,
    ...sync1.rootWageFields,
    branchesDetails: sync1.branchesDetails
  };

  // Nov stays on 5200 / fixed_punch_day while Dec moves to 6500 / fixed_actual_strict
  const novPol = resolveEffectiveWagePolicy(updatedEmp, updatedEmp.branchesDetails[0], '2026-11');
  const decPol = resolveEffectiveWagePolicy(updatedEmp, updatedEmp.branchesDetails[0], '2026-12');
  assert.equal(novPol.monthlyBaseSalary, 5200);
  assert.equal(novPol.logicType, 'fixed_punch_day');
  assert.equal(decPol.monthlyBaseSalary, 6500);
  assert.equal(decPol.logicType, 'fixed_actual_strict');

  // 2) Switch back to monthly_hourly in 2027-01 via Quick Edit
  const sync2 = buildQuickEmployeeWageSyncPayload({
    editingEmp: updatedEmp,
    salary: 700,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    wageMode: 'monthly_hourly',
    fixedLogicType: 'fixed_full',
    branches,
    activeCycleOverride: '2027-01'
  });

  assert.equal(sync2.rootWageFields.wageMode, 'monthly_hourly');
  assert.equal(sync2.rootWageFields.salary, '700');
  assert.equal(sync2.rootWageFields.fixedSalaryConfig, null);
  assert.equal(sync2.branchesDetails[0].wageMode, 'monthly_hourly');
  assert.equal(sync2.branchesDetails[0].fixedSalaryConfig, null);
  assert.equal(sync2.branchesDetails[0].wageHistory.length, 3);

  const switchedEmp = {
    ...updatedEmp,
    ...sync2.rootWageFields,
    branchesDetails: sync2.branchesDetails
  };
  assert.equal(resolveEffectiveWagePolicy(switchedEmp, switchedEmp.branchesDetails[0], '2026-12').wageMode, 'fixed_salary');
  assert.equal(resolveEffectiveWagePolicy(switchedEmp, switchedEmp.branchesDetails[0], '2027-01').wageMode, 'monthly_hourly');
  assert.equal(resolveEffectiveWagePolicy(switchedEmp, switchedEmp.branchesDetails[0], '2027-01').salaryInput, 700);
});
