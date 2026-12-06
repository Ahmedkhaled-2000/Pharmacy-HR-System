import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  buildPayrollWorkbookModel,
  generateComprehensivePayrollWorkbook
} from '../src/utils/grandPayrollExcelExporter.js';
import { computeEmployeeSummaryPure, buildPayrollIndexes } from '../src/utils/payrollSummaryEngine.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function buildDateRange(startStr, endStr) {
  const dates = [];
  const cur = new Date(startStr + 'T00:00:00');
  const end = new Date(endStr + 'T00:00:00');
  while (cur <= end) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

function makeApprovedRoster(empId, branchId, month, dates, { start = '09:00', end = '17:00', hours = 8, restDayIndices = [5] } = {}) {
  const schedule = {};
  for (const d of dates) {
    const jsDay = new Date(d + 'T00:00:00').getDay();
    if (restDayIndices.includes(jsDay)) {
      schedule[d] = { type: 'off', isOff: true, start: '', end: '', hours: 0 };
    } else {
      schedule[d] = { type: 'shift', isOff: false, start, end, hours, branchId };
    }
  }
  return {
    id: `ros_${empId}_${branchId}_${month}`,
    employeeId: empId,
    branchId,
    month,
    status: 'approved',
    adminApproved: true,
    schedule
  };
}

function createMixedPayrollFixture() {
  const monthStr = '2026-11';
  const cycleDates = buildDateRange('2026-11-01', '2026-11-30');
  const workDates = cycleDates.filter((d) => new Date(d + 'T00:00:00').getDay() !== 5); // 26 workdays

  const branches = [
    { id: 'br_main', name: 'الفرع الرئيسي', branchCode: 'BR-01' },
    { id: 'br_sec', name: 'فرع الانتداب', branchCode: 'BR-02' }
  ];

  const latePenaltyPolicy = {
    enabled: true,
    resetScope: 'payroll_cycle',
    tiers: [
      {
        id: 'tier_1',
        minMinutes: 16,
        maxMinutes: 60,
        penalties: [
          { occurrence: 1, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30, isDefaultBeyond: true }
        ]
      }
    ]
  };

  const orgSettings = {
    orgName: 'صيدليات الشفاء',
    payrollPeriodType: 'cycle',
    payrollPayoutStartDay: 1,
    payrollPayoutEndDay: 30,
    latePenaltyPolicy
  };

  // 1. monthly_hourly employee
  const empHourly = {
    id: 'emp_hourly',
    code: 'H101',
    name: 'كريم أحمد',
    jobTitle: 'صيدلي',
    branchId: 'br_main',
    wageMode: 'monthly_hourly',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة']
  };

  // 2. fixed_salary Logic 1 (fixed_full) with 0 shifts/hours + 1 unpaid leave day -> salary 6000 / 30 = 200/day
  const empL1 = {
    id: 'emp_l1',
    code: 'F101',
    name: 'سلمى محمود',
    jobTitle: 'مدير حسابات',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 6000,
    workHoursPerDay: 8,
    workDaysPerMonth: 30,
    weeklyRestDays: ['الجمعة'],
    fixedSalaryConfig: {
      monthlyBaseSalary: 6000,
      workDaysPerMonth: 30,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_full',
      enableLatePenaltyPolicy: false
    }
  };

  // 3. fixed_salary Logic 2 (fixed_punch_day) with 1 rejected deficit day + approved OT
  const empL2 = {
    id: 'emp_l2',
    code: 'F201',
    name: 'محمود عادل',
    jobTitle: 'صيدلي أول',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 1,
    weeklyRestDays: ['الجمعة'],
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 1,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75 // 6h net required
    }
  };

  // 4. fixed_salary Logic 3 (fixed_actual_strict) with strict late+early + stacked tiered late penalty
  const empL3 = {
    id: 'emp_l3',
    code: 'F301',
    name: 'نور الهدى',
    jobTitle: 'صيدلانية',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    fixedSalaryConfig: {
      monthlyBaseSalary: 5200,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHoursPerDay: 0,
      logicType: 'fixed_actual_strict',
      graceMinutes: 15,
      enableLatePenaltyPolicy: true
    }
  };

  // 5. multi-branch fixed_salary Logic 2 + rate-inheriting secondment to br_sec
  const empSecFixed = {
    id: 'emp_sec_fixed',
    code: 'F401',
    name: 'ياسر نبيل',
    jobTitle: 'صيدلي مشرف',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    weeklyRestDays: ['الجمعة'],
    branchesDetails: [
      {
        branchId: 'br_main',
        wageMode: 'fixed_salary',
        salary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        fixedSalaryConfig: {
          monthlyBaseSalary: 5200,
          workDaysPerMonth: 26,
          workHoursPerDay: 8,
          logicType: 'fixed_full'
        }
      }
    ]
  };

  const rosters = [
    makeApprovedRoster(empL1.id, 'br_main', monthStr, cycleDates, { restDayIndices: [] }),
    makeApprovedRoster(empL2.id, 'br_main', monthStr, cycleDates),
    makeApprovedRoster(empL3.id, 'br_main', monthStr, cycleDates)
  ];

  const shifts = [
    // empHourly: 10 shifts (80h)
    ...workDates.slice(0, 10).map((d, i) => ({
      id: `sh_h_${i}`,
      employeeId: empHourly.id,
      branchId: 'br_main',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    // empL1: 0 shifts intentionally!
    // empL2: all 26 workdays; 2026-11-02 has 5.5h net (< 6h) rejected deficit; 2026-11-03 has 2h approved OT
    ...workDates.map((d, i) => {
      if (d === '2026-11-02') {
        return {
          id: `sh_l2_${i}`,
          employeeId: empL2.id,
          branchId: 'br_main',
          date: d,
          timeIn: '09:00',
          timeOut: '15:30' // 6.5h gross - 1h break = 5.5h net < 6h threshold
        };
      }
      if (d === '2026-11-03') {
        return {
          id: `sh_l2_${i}`,
          employeeId: empL2.id,
          branchId: 'br_main',
          date: d,
          timeIn: '09:00',
          timeOut: '19:00', // 10h gross - 1h break = 9h net -> 2h OT
          overtimeHours: 2,
          overtimeStatus: 'approved',
          isOvertimeApproved: true
        };
      }
      return {
        id: `sh_l2_${i}`,
        employeeId: empL2.id,
        branchId: 'br_main',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      };
    }),
    // empL3: all 26 workdays; 2026-11-02 has 30m late (09:30) + 15m early exit (16:45) + tiered 30m penalty
    ...workDates.map((d, i) => {
      if (d === '2026-11-02') {
        return {
          id: `sh_l3_${i}`,
          employeeId: empL3.id,
          branchId: 'br_main',
          date: d,
          timeIn: '09:30',
          timeOut: '16:45'
        };
      }
      return {
        id: `sh_l3_${i}`,
        employeeId: empL3.id,
        branchId: 'br_main',
        date: d,
        timeIn: '09:00',
        timeOut: '17:00'
      };
    }),
    // empSecFixed: works 20 days at br_main and 6 days at br_sec under rate-inheriting secondment
    ...workDates.slice(0, 20).map((d, i) => ({
      id: `sh_sf_m_${i}`,
      employeeId: empSecFixed.id,
      branchId: 'br_main',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    })),
    ...workDates.slice(20).map((d, i) => ({
      id: `sh_sf_s_${i}`,
      employeeId: empSecFixed.id,
      branchId: 'br_sec',
      date: d,
      timeIn: '09:00',
      timeOut: '17:00'
    }))
  ];

  const requests = [
    // empL1 unpaid leave on 2026-11-04
    {
      id: 'req_unpaid_l1',
      employeeId: empL1.id,
      branchId: 'br_main',
      type: 'unpaid_leave',
      leaveType: 'unpaid',
      startDate: '2026-11-04',
      endDate: '2026-11-04',
      status: 'approved',
      adminApproved: true
    },
    // empL2 rejected deficit on 2026-11-02
    {
      id: `req_fdh_${empL2.id}_2026-11-02`,
      type: 'fixed_day_hours_approval',
      employeeId: empL2.id,
      date: '2026-11-02',
      status: 'rejected',
      adminRejected: true
    }
  ];

  const secondments = [
    {
      id: 'sec_fixed_inherit',
      employeeId: empSecFixed.id,
      sourceBranchId: 'br_main',
      targetBranchId: 'br_sec',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      status: 'ACTIVE',
      secondmentAllowance: 300
    }
  ];

  const state = {
    orgSettings,
    latePenaltyPolicy,
    branches,
    employees: [empHourly, empL1, empL2, empL3, empSecFixed],
    rosters,
    shifts,
    requests,
    secondments,
    adjustments: [],
    loans: [],
    lateIncidents: [],
    finances: []
  };

  const filterFn = (d) => {
    if (!d) return false;
    const clean = String(d).slice(0, 10);
    return clean >= '2026-11-01' && clean <= '2026-11-30';
  };

  const computeEmpSummary = (empId, fFn, mStr, targetBranchId = null, preIdx = null, pStateOverride = null) => {
    const effState = pStateOverride || state;
    return computeEmployeeSummaryPure(empId, effState, {
      filterFn: fFn,
      monthStr: mStr,
      targetBranchId,
      indexes: preIdx
    });
  };

  const computeGrandPayroll = (fFn, mStr) => {
    const idx = buildPayrollIndexes(state, mStr);
    const pState = idx.partitionedState || state;
    const perEmp = {};
    state.employees.forEach((e) => {
      perEmp[e.id] = computeEmpSummary(e.id, fFn, mStr, null, idx, pState);
    });
    return {
      perEmp,
      totalHours: Object.values(perEmp).reduce((s, r) => s + r.hours, 0),
      totalBaseEarnings: Object.values(perEmp).reduce((s, r) => s + r.baseEarnings, 0),
      totalOvertimeHours: Object.values(perEmp).reduce((s, r) => s + (r.approvedOvertimeHours || 0), 0),
      totalOvertimeEarnings: Object.values(perEmp).reduce((s, r) => s + (r.overtimeEarnings || 0), 0),
      totalBonus: Object.values(perEmp).reduce((s, r) => s + r.totalBonus, 0),
      totalAllowances: Object.values(perEmp).reduce((s, r) => s + (r.totalAllowances || 0), 0),
      totalDeduction: Object.values(perEmp).reduce((s, r) => s + r.totalDeduction, 0),
      totalNetSalary: Object.values(perEmp).reduce((s, r) => s + r.netSalary, 0)
    };
  };

  return { state, filterFn, monthPicker: monthStr, computeEmpSummary, computeGrandPayroll };
}

function findRowByEmpCode(ws, code, startRow = 10, endRow = 30) {
  for (let r = startRow; r <= endRow; r++) {
    if (String(ws.getCell(`B${r}`).value || '') === String(code)) {
      return r;
    }
  }
  return null;
}

test('1. monthly_hourly row preserves ROUND(G*I,2) formula in Column J while fixed_salary rows emit numeric baseEarnings', async () => {
  const fixture = createMixedPayrollFixture();
  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });

  // Round-trip through XLSX buffer to verify real Excel serialization
  const buffer = await wb.xlsx.writeBuffer();
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(buffer);

  const ws1 = loaded.getWorksheet('📊 ملخص الرواتب والأجور');
  assert.ok(ws1, 'Master sheet must exist');

  const rHourly = findRowByEmpCode(ws1, 'H101');
  assert.ok(rHourly !== null, 'monthly_hourly row must exist');
  assert.equal(ws1.getCell(`J${rHourly}`).value.formula, `ROUND(G${rHourly}*I${rHourly},2)`);

  const rL1 = findRowByEmpCode(ws1, 'F101');
  assert.ok(rL1 !== null, 'Logic 1 fixed_salary row must exist');
  assert.equal(typeof ws1.getCell(`J${rL1}`).value, 'number', 'fixed_salary Col J must be numeric, not ROUND(G*I,2)');
  assert.equal(ws1.getCell(`J${rL1}`).value, 6000);
});

test('2. fixed_salary Logic 1 (0 shifts, 1 unpaid leave day) exports exact baseEarnings, 0 OT, dailyRate in Col R, P-U === netSalary, and Logic 1 notes', async () => {
  const fixture = createMixedPayrollFixture();
  const sumL1 = fixture.computeEmpSummary('emp_l1', fixture.filterFn, fixture.monthPicker);
  assert.equal(sumL1.baseEarnings, 6000);
  assert.equal(sumL1.unpaidLeaveDeduction, 200);
  assert.equal(sumL1.netSalary, 5800);

  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });
  const ws1 = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  const rL1 = findRowByEmpCode(ws1, 'F101');
  assert.ok(rL1 !== null);

  assert.equal(ws1.getCell(`G${rL1}`).value, 0, 'Logic 1 with 0 shifts has 0 hours');
  assert.equal(ws1.getCell(`I${rL1}`).value, 25, 'Col I keeps true hourlyRate');
  assert.equal(ws1.getCell(`J${rL1}`).value, 6000, 'Col J has numeric baseEarnings 6000');
  assert.equal(ws1.getCell(`H${rL1}`).value, 0, 'Logic 1 overtimeHours is 0');
  assert.equal(ws1.getCell(`K${rL1}`).value.formula, `ROUND(H${rL1}*I${rL1},2)`);
  assert.equal(ws1.getCell(`K${rL1}`).result, 0, 'Logic 1 OT is 0');
  assert.equal(ws1.getCell(`N${rL1}`).value, 0, 'Extra allowance must NOT absorb baseEarnings via pennyDiff');
  assert.equal(ws1.getCell(`R${rL1}`).value, 200, 'Col R carries unpaidLeaveDeduction (dailyRate = 200)');
  assert.equal(ws1.getCell(`S${rL1}`).value, 0, 'Col S manualDeduction must NOT be corrupted by pennyDiff');
  assert.equal(ws1.getCell(`T${rL1}`).value, 0, 'Col T cashLoanDeduction must be 0');
  assert.equal(ws1.getCell(`U${rL1}`).value, 0, 'Col U medsDeduction must be 0');
  assert.equal(ws1.getCell(`V${rL1}`).value.formula, `SUM(Q${rL1}:U${rL1})`);
  assert.equal(ws1.getCell(`W${rL1}`).value.formula, `P${rL1}-V${rL1}`);
  assert.equal(ws1.getCell(`W${rL1}`).value.result, sumL1.netSalary);

  const notes = String(ws1.getCell(`X${rL1}`).value || '');
  assert.match(notes, /راتب ثابت - منطق 1/);
  assert.match(notes, /إجازة بدون أجر/);
});

test('3. fixed_salary Logic 2 (rejected deficit day + approved OT) exports exact OT formula, deficit in Col R, P-U === netSalary, and notes', async () => {
  const fixture = createMixedPayrollFixture();
  const sumL2 = fixture.computeEmpSummary('emp_l2', fixture.filterFn, fixture.monthPicker);
  assert.ok(sumL2.fixedHoursDeficitDeduction > 0, 'Expected rejected deficit deduction > 0');
  assert.ok(sumL2.overtimeEarnings > 0, 'Expected approved OT earnings > 0');

  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });
  const ws1 = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  const rL2 = findRowByEmpCode(ws1, 'F201');
  assert.ok(rL2 !== null);

  assert.equal(ws1.getCell(`I${rL2}`).value, sumL2.hourlyRate);
  assert.equal(ws1.getCell(`J${rL2}`).value, sumL2.baseEarnings);
  assert.equal(ws1.getCell(`K${rL2}`).value.formula, `ROUND(H${rL2}*I${rL2},2)`);
  assert.equal(ws1.getCell(`K${rL2}`).value.result, sumL2.overtimeEarnings);
  assert.equal(
    ws1.getCell(`R${rL2}`).value,
    round2((sumL2.absenceDeduction || 0) + (sumL2.unpaidLeaveDeduction || 0) + (sumL2.fixedHoursDeficitDeduction || 0))
  );
  assert.equal(ws1.getCell(`S${rL2}`).value, 0);
  assert.equal(ws1.getCell(`W${rL2}`).value.result, sumL2.netSalary);

  const notes = String(ws1.getCell(`X${rL2}`).value || '');
  assert.match(notes, /منطق 2/);
  assert.match(notes, /لم يتم قضاء عدد الساعات المعتمدة لك/);

  // Shift Details sheet (Sheet 2) enriches the rejected deficit shift without breaking 15-col layout
  const ws2 = wb.getWorksheet('⏱️ تفاصيل الورديات والبصمات');
  assert.equal(ws2.columnCount, 15);
  let foundDeficitShiftNote = false;
  for (let r = 5; r <= ws2.rowCount; r++) {
    if (String(ws2.getCell(`D${r}`).value) === 'F201' && String(ws2.getCell(`B${r}`).value) === '2026-11-02') {
      const rowText = `${ws2.getCell(`N${r}`).value || ''} ${ws2.getCell(`O${r}`).value || ''}`;
      if (rowText.includes('لم يتم قضاء عدد الساعات المعتمدة لك')) {
        foundDeficitShiftNote = true;
      }
    }
  }
  assert.ok(foundDeficitShiftNote, 'Sheet 2 should annotate Logic 2 rejected deficit shift');
});

test('4. fixed_salary Logic 3 (strict minutes + stacked tiered penalty) exports combined lateDeduction in Col Q and exact netSalary in Col W', async () => {
  const fixture = createMixedPayrollFixture();
  const sumL3 = fixture.computeEmpSummary('emp_l3', fixture.filterFn, fixture.monthPicker);
  assert.ok(sumL3.fixedStrictTimeDeduction > 0);
  assert.ok(sumL3.tieredLateDeduction > 0);
  assert.equal(sumL3.lateDeduction, round2(sumL3.fixedStrictTimeDeduction + sumL3.tieredLateDeduction));

  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });
  const ws1 = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  const rL3 = findRowByEmpCode(ws1, 'F301');
  assert.ok(rL3 !== null);

  assert.equal(ws1.getCell(`J${rL3}`).value, sumL3.baseEarnings);
  assert.equal(ws1.getCell(`Q${rL3}`).value, sumL3.lateDeduction);
  assert.equal(ws1.getCell(`S${rL3}`).value, 0);
  assert.equal(ws1.getCell(`W${rL3}`).value.result, sumL3.netSalary);
  assert.match(String(ws1.getCell(`X${rL3}`).value || ''), /منطق 3/);
});

test('5. Sheet 7 Branch Rollup & Master Row 8 SUBTOTAL reconcile cleanly across mixed employees including rate-inheriting fixed_salary secondment', async () => {
  const fixture = createMixedPayrollFixture();
  const grand = fixture.computeGrandPayroll(fixture.filterFn, fixture.monthPicker);
  const model = buildPayrollWorkbookModel({
    state: fixture.state,
    filterFn: fixture.filterFn,
    mode: 'month',
    monthPicker: fixture.monthPicker,
    computeEmpSummary: fixture.computeEmpSummary,
    computeGrandPayroll: fixture.computeGrandPayroll
  });

  // Check rate-inheriting secondment employee does NOT duplicate 5200 baseEarnings or corrupt manualDeduction
  const secEmpRows = model.masterRows.filter((r) => String(r.empId) === 'emp_sec_fixed');
  assert.equal(secEmpRows.length, 2, 'emp_sec_fixed splits into br_main and br_sec');
  const secHomeRow = secEmpRows.find((r) => r.branchId === 'br_main');
  const secTargetRow = secEmpRows.find((r) => r.branchId === 'br_sec');
  assert.ok(secHomeRow && secTargetRow);
  assert.equal(secHomeRow.baseEarnings, 5200);
  assert.equal(secTargetRow.baseEarnings, 0, 'Rate-inheriting secondment overlay must NOT duplicate full baseEarnings');
  assert.equal(secHomeRow.manualDeduction, 0, 'Primary row manualDeduction must NOT be corrupted by empDelta');
  assert.equal(secTargetRow.extraAndDailyAllowance, 300, 'Secondment row carries 300 secondmentAllowance');
  assert.equal(
    round2(secEmpRows.reduce((s, r) => s + r.netSalary, 0)),
    round2(grand.perEmp.emp_sec_fixed.netSalary)
  );

  // Every employee reconciles to unified netSalary
  for (const emp of fixture.state.employees) {
    const eRows = model.masterRows.filter((r) => String(r.empId) === String(emp.id));
    const sumRowsNet = round2(eRows.reduce((s, r) => s + r.netSalary, 0));
    assert.equal(sumRowsNet, round2(grand.perEmp[emp.id].netSalary), `Mismatch for ${emp.id}`);
  }

  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });
  const ws1 = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  const wsRollup = wb.getWorksheet('🏢 ملخص تكاليف الفروع');

  assert.equal(ws1.getCell('W8').value.result, round2(grand.totalNetSalary));
  assert.equal(wsRollup.getCell('I7').value.result, round2(grand.totalNetSalary), 'Sheet 7 rollup total matches Master W8 & grandPayroll.totalNetSalary');
  assert.equal(wsRollup.getCell('I5').value.formula, `'الفرع الرئيسي'!W8`);
  assert.equal(wsRollup.getCell('I6').value.formula, `'فرع الانتداب'!W8`);
});
