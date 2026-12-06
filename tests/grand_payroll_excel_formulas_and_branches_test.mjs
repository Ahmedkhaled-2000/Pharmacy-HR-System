import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  buildPayrollWorkbookModel,
  generateComprehensivePayrollWorkbook,
  exportComprehensiveCompanyPayrollExcel,
  sanitizeExcelSheetName
} from '../src/utils/grandPayrollExcelExporter.js';
import { computeEmployeeSummaryPure, buildPayrollIndexes } from '../src/utils/payrollSummaryEngine.js';
import { buildCycleDataPartition } from '../src/utils/payrollPartitionEngine.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function createTestFixture() {
  const branches = [
    { id: 'br_main', name: 'فرع قناة السويس الرئيسي', branchCode: 'BR-01' },
    { id: 'br_extra', name: 'فرع المدينة الجامعية: قطاع/أ', branchCode: 'BR-02' },
    { id: 'br_sec', name: 'فرع الانتداب الإقليمي الطويل جداً للاختبار والتأكد من الحد الأقصى للأحرف', branchCode: 'BR-03' }
  ];

  const orgSettings = {
    orgName: 'صيدليات الشفاء',
    payrollPayoutStartDay: 1,
    payrollPayoutEndDay: 30
  };

  // emp1: Multi-branch employee with fixed allowances & loan (must NOT duplicate on secondary branch)
  const emp1 = {
    id: 'emp_1',
    code: '101',
    name: 'أحمد محمد علي',
    jobTitle: 'مدير صيدلية',
    branchId: 'br_main',
    salary: 6000,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    managementAllowance: 500,
    transportAllowance: 200,
    extraAllowance: 100,
    branchesDetails: [
      { branchId: 'br_main', salary: 6000, workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'br_extra', salary: 7800, workHoursPerDay: 8, workDaysPerMonth: 26 }
    ]
  };

  // emp2: Primary br_main + Active Secondment to br_sec
  const emp2 = {
    id: 'emp_2',
    code: '102',
    name: 'محمود حسن إبراهيم',
    jobTitle: 'صيدلي',
    branchId: 'br_main',
    salary: 5200,
    workHoursPerDay: 8,
    workDaysPerMonth: 26
  };

  // emp3: Single branch br_extra with paid leave + overtime + late incident
  const emp3 = {
    id: 'emp_3',
    code: '103',
    name: 'سارة خالد يوسف',
    jobTitle: 'صيدلانية',
    branchId: 'br_extra',
    salary: 6000,
    workHoursPerDay: 8,
    workDaysPerMonth: 26
  };

  // emp4: Configured in br_main and br_sec, but 0 shifts/activity in br_sec -> should NOT emit empty clutter row for br_sec
  const emp4 = {
    id: 'emp_4',
    code: '104',
    name: 'عمر طارق سعيد',
    jobTitle: 'مساعد صيدلي',
    branchId: 'br_main',
    salary: 3900,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    branchesDetails: [
      { branchId: 'br_main', salary: 3900, workHoursPerDay: 8, workDaysPerMonth: 26 },
      { branchId: 'br_sec', salary: 3900, workHoursPerDay: 8, workDaysPerMonth: 26 }
    ]
  };

  const shifts = [
    // emp1: 10 shifts in br_main (80h), 5 shifts in br_extra (40h)
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `s1_m_${i}`,
      employeeId: 'emp_1',
      branchId: 'br_main',
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `s1_e_${i}`,
      employeeId: 'emp_1',
      branchId: 'br_extra',
      date: `2026-11-${String(i + 12).padStart(2, '0')}`,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    // emp2: 6 shifts in br_main (48h), 4 shifts in br_sec (32h)
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `s2_m_${i}`,
      employeeId: 'emp_2',
      branchId: 'br_main',
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `s2_s_${i}`,
      employeeId: 'emp_2',
      branchId: 'br_sec',
      date: `2026-11-${String(i + 10).padStart(2, '0')}`,
      timeIn: '10:00',
      timeOut: '18:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    // emp3: 8 shifts in br_extra (64h) + 2h approved overtime on first shift
    {
      id: 's3_e_0',
      employeeId: 'emp_3',
      branchId: 'br_extra',
      date: '2026-11-01',
      timeIn: '09:00',
      timeOut: '19:00',
      hours: 8,
      actualWorkedHours: 8,
      overtimeHours: 2,
      overtimeStatus: 'approved'
    },
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `s3_e_${i + 1}`,
      employeeId: 'emp_3',
      branchId: 'br_extra',
      date: `2026-11-${String(i + 2).padStart(2, '0')}`,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    })),
    // emp4: 5 shifts in br_main only
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `s4_m_${i}`,
      employeeId: 'emp_4',
      branchId: 'br_main',
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      timeIn: '09:00',
      timeOut: '17:00',
      hours: 8,
      actualWorkedHours: 8
    }))
  ];

  const secondments = [
    {
      id: 'sec_1',
      employeeId: 'emp_2',
      sourceBranchId: 'br_main',
      targetBranchId: 'br_sec',
      status: 'ACTIVE',
      startDate: '2026-11-10',
      endDate: '2026-11-20',
      allowance: 400,
      scheduleType: 'variable'
    }
  ];

  const adjustments = [
    {
      id: 'adj_bonus_1',
      employeeId: 'emp_1',
      branchId: 'br_extra',
      date: '2026-11-15',
      type: 'bonus',
      amount: 250,
      reason: 'حافز مبيعات الفرع الإضافي'
    },
    {
      id: 'adj_ded_3',
      employeeId: 'emp_3',
      branchId: 'br_extra',
      date: '2026-11-05',
      type: 'deduction',
      amount: 50,
      reason: 'عجز درج'
    }
  ];

  const loans = [
    {
      id: 'loan_1',
      employeeId: 'emp_1',
      date: '2026-11-02',
      amount: 300,
      totalAmount: 300,
      paidAmount: 0,
      dueMonth: '2026-11',
      status: 'approved',
      loanType: 'monthly'
    }
  ];

  const requests = [
    // Paid annual leave for emp3 on 2026-11-10 -> triggers paidLeaveEarnings using dailyRate
    {
      id: 'req_leave_3',
      employeeId: 'emp_3',
      branchId: 'br_extra',
      type: 'leave',
      leaveType: 'annual',
      startDate: '2026-11-10',
      endDate: '2026-11-10',
      status: 'approved',
      adminApproved: true
    }
  ];

  const lateIncidents = [
    {
      id: 'late_inc_3',
      employeeId: 'emp_3',
      branchId: 'br_extra',
      date: '2026-11-03',
      lateMinutes: 20,
      deductionMinutes: 30,
      penaltyAmount: 14.42,
      status: 'approved',
      actionLabel: 'خصم 30 دقيقة'
    }
  ];

  const finances = [
    {
      id: 'fin_1',
      branchId: 'br_main',
      date: '2026-11-05',
      type: 'expense',
      category: 'كهرباء',
      amount: 1200,
      description: 'فاتورة الكهرباء'
    }
  ];

  const state = {
    orgSettings,
    branches,
    employees: [emp1, emp2, emp3, emp4],
    shifts,
    secondments,
    adjustments,
    loans,
    requests,
    lateIncidents,
    finances,
    rosters: []
  };

  const filterFn = (d) => {
    if (!d) return false;
    const s = String(d).slice(0, 10);
    return s >= '2026-11-01' && s <= '2026-11-30';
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

  return { state, filterFn, monthPicker: '2026-11', computeEmpSummary, computeGrandPayroll };
}

test('1. sanitizeExcelSheetName handles invalid chars, 31-char cap, quotes, and case-insensitive uniqueness', () => {
  const used = new Set();
  const s1 = sanitizeExcelSheetName("  'فرع: [أ] / *?\\ طويل جداً للاختبار والتأكد من قصه عند 31 حرفاً'  ", used);
  assert.ok(s1.length <= 31, `Expected <= 31 chars, got ${s1.length}`);
  assert.ok(!/[\\/?*[\]:]/.test(s1), 'Should strip forbidden Excel sheet characters');
  assert.ok(!s1.startsWith("'") && !s1.endsWith("'"), 'Should strip leading/trailing quotes');

  const s2 = sanitizeExcelSheetName("فرع: [أ] / *?\\ طويل جداً للاختبار والتأكد من قصه عند 31 حرفاً", used);
  assert.notEqual(s1.toLowerCase(), s2.toLowerCase(), 'Colliding names must be deduplicated');
  assert.ok(s2.length <= 31, `Deduped name must still be <= 31 chars, got ${s2.length}`);

  const s3 = sanitizeExcelSheetName('BranchA', used);
  const s4 = sanitizeExcelSheetName('brancha', used);
  assert.notEqual(s3.toLowerCase(), s4.toLowerCase(), 'Uniqueness must be case-insensitive');
});

test('2. buildPayrollWorkbookModel splits multi-branch & secondment rows without duplicating allowances/loans and reconciles to unified netSalary', () => {
  const fixture = createTestFixture();
  const model = buildPayrollWorkbookModel({
    state: fixture.state,
    filterFn: fixture.filterFn,
    mode: 'month',
    monthPicker: fixture.monthPicker,
    computeEmpSummary: fixture.computeEmpSummary,
    computeGrandPayroll: fixture.computeGrandPayroll
  });

  const emp1Rows = model.masterRows.filter((r) => String(r.empId) === 'emp_1');
  assert.equal(emp1Rows.length, 2, 'emp1 should split into 2 rows (br_main and br_extra)');
  const emp1Main = emp1Rows.find((r) => r.branchId === 'br_main');
  const emp1Extra = emp1Rows.find((r) => r.branchId === 'br_extra');
  assert.ok(emp1Main && emp1Extra);
  // Fixed allowances and loans must ONLY be on primary branch row, never duplicated
  assert.equal(emp1Main.managementAllowance, 500);
  assert.equal(emp1Main.transportAllowance, 200);
  assert.equal(emp1Main.loanDeduction, 300);
  assert.equal(emp1Extra.managementAllowance, 0);
  assert.equal(emp1Extra.transportAllowance, 0);
  assert.equal(emp1Extra.loanDeduction, 0);
  assert.equal(emp1Extra.totalBonus, 250);

  const emp2Rows = model.masterRows.filter((r) => String(r.empId) === 'emp_2');
  assert.equal(emp2Rows.length, 2, 'emp2 should split into primary br_main and seconded br_sec');
  const emp2Sec = emp2Rows.find((r) => r.branchId === 'br_sec');
  assert.ok(emp2Sec.branchDisplay.includes('انتداب'), 'Secondment row should clearly indicate انتداب');
  assert.ok(emp2Sec.extraAndDailyAllowance > 0, 'Secondment row should carry secondmentAllowance');

  const emp4Rows = model.masterRows.filter((r) => String(r.empId) === 'emp_4');
  assert.equal(emp4Rows.length, 1, 'emp4 has 0 activity in br_sec so secondary inactive branch is omitted');
  assert.equal(emp4Rows[0].branchId, 'br_main');

  // Exact Reconciliation Invariant for EVERY employee
  const grandUnified = fixture.computeGrandPayroll(fixture.filterFn, fixture.monthPicker);
  for (const emp of fixture.state.employees) {
    const eRows = model.masterRows.filter((r) => String(r.empId) === String(emp.id));
    const sumRowsNet = round2(eRows.reduce((s, r) => s + r.netSalary, 0));
    const unifiedNet = round2(grandUnified.perEmp[emp.id].netSalary);
    assert.equal(
      sumRowsNet,
      unifiedNet,
      `Reconciliation failed for ${emp.id}: sum(branchRows)=${sumRowsNet} vs unified=${unifiedNet}`
    );
  }
});

test('3. Master Sheet 1 uses live row formulas (ROUND, SUM, P-U), KPI formulas to Row 8, pinned+bottom SUBTOTAL(109/101/103), AutoFilter & Freeze Panes', async () => {
  const fixture = createTestFixture();
  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });

  // Round-trip write & read via real ExcelJS buffer
  const buffer = await wb.xlsx.writeBuffer();
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(buffer);

  const ws1 = loaded.getWorksheet('📊 ملخص الرواتب والأجور');
  assert.ok(ws1, 'Master sheet must exist');

  // Freeze Panes & RTL
  assert.equal(ws1.views[0].rightToLeft, true);
  assert.equal(ws1.views[0].state, 'frozen');
  assert.equal(ws1.views[0].ySplit, 9);

  // Determine endDataRow (6 total split rows: emp1=2, emp2=2, emp3=1, emp4=1)
  const expectedRowCount = 6;
  const startDataRow = 10;
  const endDataRow = startDataRow + expectedRowCount - 1; // 15

  const ws1Pre = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  assert.deepEqual(ws1Pre.autoFilter, {
    from: { row: 9, column: 1 },
    to: { row: endDataRow, column: 24 }
  });

  // AutoFilter strictly covers Row 9 to endDataRow (excludes Row 8 & bottom totals row) after XLSX round-trip
  assert.equal(ws1.autoFilter, `A9:X${endDataRow}`);

  // KPI cards (Row 5) linked to Row 8
  assert.equal(ws1.getCell('A5').value.formula, 'G8');
  assert.ok(String(ws1.getCell('A5').numFmt).includes('ساعة'));
  assert.equal(ws1.getCell('E5').value.formula, 'J8+K8');
  assert.ok(String(ws1.getCell('E5').numFmt).includes('ج.م'));
  assert.equal(ws1.getCell('I5').value.formula, 'L8+M8+N8+O8');
  assert.equal(ws1.getCell('M5').value.formula, 'V8');
  assert.equal(ws1.getCell('R5').value.formula, 'W8');

  // Row 8 Pinned SUBTOTAL Bar
  assert.equal(ws1.getCell('C8').value.formula, `SUBTOTAL(103,C10:C${endDataRow})`);
  assert.equal(ws1.getCell('F8').value.formula, `SUBTOTAL(109,F10:F${endDataRow})`);
  assert.equal(ws1.getCell('G8').value.formula, `SUBTOTAL(109,G10:G${endDataRow})`);
  assert.equal(ws1.getCell('H8').value.formula, `SUBTOTAL(109,H10:H${endDataRow})`);
  assert.equal(ws1.getCell('I8').value.formula, `SUBTOTAL(101,I10:I${endDataRow})`);
  assert.equal(ws1.getCell('J8').value.formula, `SUBTOTAL(109,J10:J${endDataRow})`);
  assert.equal(ws1.getCell('P8').value.formula, `SUBTOTAL(109,P10:P${endDataRow})`);
  assert.equal(ws1.getCell('T8').value.formula, `SUBTOTAL(109,T10:T${endDataRow})`);
  assert.equal(ws1.getCell('U8').value.formula, `SUBTOTAL(109,U10:U${endDataRow})`);
  assert.equal(ws1.getCell('V8').value.formula, `SUBTOTAL(109,V10:V${endDataRow})`);
  assert.equal(ws1.getCell('W8').value.formula, `SUBTOTAL(109,W10:W${endDataRow})`);

  // Every Data Row live formulas + precision
  for (let r = startDataRow; r <= endDataRow; r++) {
    assert.equal(ws1.getCell(`J${r}`).value.formula, `ROUND(G${r}*I${r},2)`);
    assert.equal(ws1.getCell(`K${r}`).value.formula, `ROUND(H${r}*I${r},2)`);
    assert.equal(ws1.getCell(`P${r}`).value.formula, `SUM(J${r}:O${r})`);
    assert.equal(ws1.getCell(`V${r}`).value.formula, `SUM(Q${r}:U${r})`);
    assert.equal(ws1.getCell(`W${r}`).value.formula, `P${r}-V${r}`);

    const hours = ws1.getCell(`G${r}`).value;
    const rate = ws1.getCell(`I${r}`).value;
    assert.equal(typeof hours, 'number');
    assert.equal(typeof rate, 'number');
    assert.equal(ws1.getCell(`J${r}`).value.result, round2(hours * rate));
  }

  // emp3 row (paid leave day + hourly rate precision check): ROUND(G*I, 2) must equal emp3 summary.baseEarnings
  const emp3Summary = fixture.computeEmpSummary('emp_3', fixture.filterFn, fixture.monthPicker);
  let emp3RowIdx = null;
  for (let r = startDataRow; r <= endDataRow; r++) {
    if (String(ws1.getCell(`B${r}`).value) === '103') {
      emp3RowIdx = r;
      break;
    }
  }
  assert.ok(emp3RowIdx !== null, 'emp_3 row must exist');
  assert.equal(ws1.getCell(`J${emp3RowIdx}`).value.result, round2(emp3Summary.baseEarnings));
  assert.equal(ws1.getCell(`W${emp3RowIdx}`).value.result, round2(emp3Summary.netSalary));

  // Sheet 1 Col A (م) width stays compact (<= 12) and is not stretched by merged KPI/banner rows
  assert.ok(ws1Pre.getColumn(1).width <= 12, `Expected Col A width <= 12, got ${ws1Pre.getColumn(1).width}`);

  // Bottom Totals Row (endDataRow + 1) ALSO uses SUBTOTAL(109/101/103)
  const bottomRow = endDataRow + 1;
  assert.equal(ws1.getCell(`C${bottomRow}`).value.formula, `SUBTOTAL(103,C10:C${endDataRow})`);
  assert.equal(ws1.getCell(`G${bottomRow}`).value.formula, `SUBTOTAL(109,G10:G${endDataRow})`);
  assert.equal(ws1.getCell(`I${bottomRow}`).value.formula, `SUBTOTAL(101,I10:I${endDataRow})`);
  assert.equal(ws1.getCell(`W${bottomRow}`).value.formula, `SUBTOTAL(109,W10:W${endDataRow})`);
});

test('4. Sheets 2-6 use SUBTOTAL(109/101) totals and AutoFilter', async () => {
  const fixture = createTestFixture();
  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });

  const ws2 = wb.getWorksheet('⏱️ تفاصيل الورديات والبصمات');
  const ws3 = wb.getWorksheet('📜 وقائع تأخيرات اللائحة');
  const ws4 = wb.getWorksheet('📝 المكافآت والخصومات');
  const ws5 = wb.getWorksheet('💳 السلف والأدوية الآجل');
  const ws6 = wb.getWorksheet('📈 المصروفات والإيرادات');

  for (const [name, ws] of [['ws2', ws2], ['ws3', ws3], ['ws4', ws4], ['ws5', ws5], ['ws6', ws6]]) {
    assert.ok(ws, `${name} must exist`);
    assert.ok(ws.autoFilter, `${name} must have autoFilter`);
  }

  // Check totals rows use SUBTOTAL
  assert.match(ws2.getCell(`K${ws2.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
  assert.match(ws2.getCell(`L${ws2.rowCount}`).value.formula, /^SUBTOTAL\(101,/);
  assert.match(ws2.getCell(`M${ws2.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
  assert.match(ws3.getCell(`M${ws3.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
  assert.match(ws4.getCell(`G${ws4.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
  assert.match(ws5.getCell(`H${ws5.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
  assert.match(ws6.getCell(`F${ws6.rowCount}`).value.formula, /^SUBTOTAL\(109,/);
});

test('5. Branch Rollup Sheet and separate Per-Branch Worksheets exist with cross-sheet formulas, SUBTOTAL, Freeze Panes & isolated branch rows', async () => {
  const fixture = createTestFixture();
  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });

  const rollupWs = wb.getWorksheet('🏢 ملخص تكاليف الفروع');
  assert.ok(rollupWs, 'Branch Cost Rollup sheet must exist');
  assert.equal(rollupWs.views[0].rightToLeft, true);

  // Total sheets: 6 core + 1 rollup + 3 branches = 10
  assert.equal(wb.worksheets.length, 10, 'Expected 6 core + 1 rollup + 3 per-branch sheets');

  // Verify the last 3 worksheets are the branch sheets, and rollup links to their row 8 cells
  const branchSheets = wb.worksheets.slice(7);
  assert.equal(branchSheets.length, 3);

  const rollupDataStart = 5;
  branchSheets.forEach((bWs, idx) => {
    assert.equal(bWs.views[0].rightToLeft, true);
    assert.equal(bWs.views[0].state, 'frozen');
    assert.equal(bWs.views[0].ySplit, 9);
    assert.ok(bWs.autoFilter, `Branch sheet ${bWs.name} must have autoFilter`);
    assert.equal(bWs.getCell('C8').value.formula.startsWith('SUBTOTAL(103,C10:C'), true);
    assert.equal(bWs.getCell('W8').value.formula.startsWith('SUBTOTAL(109,W10:W'), true);

    const quotedName = `'${bWs.name.replace(/'/g, "''")}'`;
    const r = rollupDataStart + idx;
    assert.equal(rollupWs.getCell(`D${r}`).value.formula, `${quotedName}!C8`);
    assert.equal(rollupWs.getCell(`E${r}`).value.formula, `${quotedName}!G8`);
    assert.equal(rollupWs.getCell(`F${r}`).value.formula, `${quotedName}!H8`);
    assert.equal(rollupWs.getCell(`G${r}`).value.formula, `${quotedName}!P8`);
    assert.equal(rollupWs.getCell(`H${r}`).value.formula, `${quotedName}!V8`);
    assert.equal(rollupWs.getCell(`I${r}`).value.formula, `${quotedName}!W8`);
  });

  // Check br_extra sheet isolation: emp1 (40h, bonus 250, 0 mgmt/transport/loan) + emp3 (72h) = 2 data rows (Rows 10..11)
  const brExtraWs = branchSheets[1];
  assert.equal(brExtraWs.getCell('C8').value.result, 2, 'br_extra should have 2 rows (emp1 + emp3)');
  assert.equal(brExtraWs.getCell('J10').value.formula, 'ROUND(G10*I10,2)');
  assert.equal(brExtraWs.getCell('W10').value.formula, 'P10-V10');
  // Verify emp1 row in br_extra does NOT have primary fixed allowances or loan/meds
  assert.equal(brExtraWs.getCell('B10').value, '101');
  assert.equal(brExtraWs.getCell('L10').value, 0);
  assert.equal(brExtraWs.getCell('M10').value, 0);
  assert.equal(brExtraWs.getCell('T10').value, 0);
  assert.equal(brExtraWs.getCell('U10').value, 0);
  assert.equal(brExtraWs.getCell('O10').value, 250);
  // Bottom SUBTOTAL row at Row 12
  assert.equal(brExtraWs.getCell('W12').value.formula, 'SUBTOTAL(109,W10:W11)');
});

test('6. exportComprehensiveCompanyPayrollExcel supports skipDownload: true in Node without DOM', async () => {
  const fixture = createTestFixture();
  const res = await exportComprehensiveCompanyPayrollExcel({
    ...fixture,
    mode: 'month',
    skipDownload: true,
    ExcelJS
  });
  assert.ok(res && res.workbook && res.buffer, 'Should return workbook and buffer when skipDownload is true');
  assert.ok(res.buffer.byteLength > 1000, 'Generated XLSX buffer should be non-empty');
});

test('7. Branch with 0 payroll rows renders clean empty per-branch sheet and 0-linked rollup row without errors', async () => {
  const fixture = createTestFixture();
  fixture.state.branches.push({ id: 'br_empty', name: 'فرع جديد بدون موظفين', branchCode: 'BR-04' });
  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });

  const emptyBranchWs = wb.worksheets[wb.worksheets.length - 1];
  assert.equal(emptyBranchWs.getCell('C8').value, 0);
  assert.equal(emptyBranchWs.getCell('W8').value, 0);
  assert.equal(emptyBranchWs.getCell('A5').value.formula, 'G8');

  const rollupWs = wb.getWorksheet('🏢 ملخص تكاليف الفروع');
  const q = `'${emptyBranchWs.name.replace(/'/g, "''")}'`;
  assert.equal(rollupWs.getCell('D8').value.formula, `${q}!C8`);
  assert.equal(rollupWs.getCell('I8').value.formula, `${q}!W8`);
});

test('8. Stale _payrollPartition with mismatched monthStr is NOT reused by buildPayrollWorkbookModel', () => {
  const fixture = createTestFixture();
  const staleOctPartition = buildCycleDataPartition(fixture.state, '2026-10');
  assert.equal(staleOctPartition.monthStr, '2026-10');

  const freshModel = buildPayrollWorkbookModel({
    state: fixture.state,
    filterFn: fixture.filterFn,
    mode: 'month',
    monthPicker: '2026-11'
  });

  const modelWithStalePartition = buildPayrollWorkbookModel({
    state: {
      ...fixture.state,
      _payrollPartition: staleOctPartition
    },
    filterFn: fixture.filterFn,
    mode: 'month',
    monthPicker: '2026-11'
  });

  assert.equal(modelWithStalePartition.pState._payrollPartition.monthStr, '2026-11');
  assert.notEqual(modelWithStalePartition.pState._payrollPartition, staleOctPartition);
  assert.equal(modelWithStalePartition.masterTotals.totalHours, freshModel.masterTotals.totalHours);
  assert.ok(modelWithStalePartition.masterTotals.totalHours > 0);
  assert.equal(modelWithStalePartition.masterTotals.totalNetSalary, freshModel.masterTotals.totalNetSalary);
});

test('9. Separates cash loans (Col T: أقساط السلف) from credit medicines (Col U: أدوية آجل) in payroll summary & branch sheets', async () => {
  const fixture = createTestFixture();
  // Add an approved credit medicine purchase to emp_1 (who already has a 300 cash loan) and one to emp_4
  fixture.state.loans.push(
    {
      id: 'med_1',
      employeeId: 'emp_1',
      type: 'meds',
      date: '2026-11-04',
      amount: 175,
      totalAmount: 175,
      paidAmount: 0,
      dueMonth: '2026-11',
      status: 'approved'
    },
    {
      id: 'med_4',
      employeeId: 'emp_4',
      type: 'meds',
      date: '2026-11-06',
      amount: 90,
      totalAmount: 90,
      paidAmount: 0,
      dueMonth: '2026-11',
      status: 'approved'
    }
  );

  const emp1Sum = fixture.computeEmpSummary('emp_1', fixture.filterFn, fixture.monthPicker);
  assert.equal(emp1Sum.cashLoanDeduction, 300);
  assert.equal(emp1Sum.medsDeduction, 175);
  assert.equal(emp1Sum.loanDeduction, 475);

  const wb = await generateComprehensivePayrollWorkbook({
    ...fixture,
    mode: 'month',
    ExcelJS
  });
  const ws1 = wb.getWorksheet('📊 ملخص الرواتب والأجور');
  assert.equal(ws1.getCell('T9').value, 'أقساط السلف (-)');
  assert.equal(ws1.getCell('U9').value, 'أدوية آجل (-)');
  assert.equal(ws1.getCell('V9').value, 'إجمالي الاستقطاعات (-)');
  assert.equal(ws1.getCell('W9').value, 'صافي المرتب المستحق (ج.م)');

  // emp_1 primary row at Row 10, secondary br_extra row at Row 11 -> sum equals emp1Sum.netSalary
  assert.equal(ws1.getCell('T10').value, 300);
  assert.equal(ws1.getCell('U10').value, 175);
  assert.equal(ws1.getCell('V10').value.formula, 'SUM(Q10:U10)');
  assert.equal(ws1.getCell('W10').value.formula, 'P10-V10');
  assert.equal(round2(ws1.getCell('W10').value.result + ws1.getCell('W11').value.result), emp1Sum.netSalary);

  // Totals in Row 8: cash loans = 300, meds = 175 + 90 = 265
  assert.equal(ws1.getCell('T8').value.result, 300);
  assert.equal(ws1.getCell('U8').value.result, 265);
  assert.equal(ws1.getCell('T8').value.formula, 'SUBTOTAL(109,T10:T15)');
  assert.equal(ws1.getCell('U8').value.formula, 'SUBTOTAL(109,U10:U15)');

  // emp_1's secondary branch row must keep 0 on both T and U
  assert.equal(ws1.getCell('T11').value, 0);
  assert.equal(ws1.getCell('U11').value, 0);

  // Sheet 5 subtitle also displays separated cash loans vs credit medicines totals
  const ws5 = wb.getWorksheet('💳 السلف والأدوية الآجل');
  const s5Sub = String(ws5.getCell('A2').value || '');
  assert.ok(s5Sub.includes('300.00'), 'Sheet 5 banner should list 300.00 cash loans');
  assert.ok(s5Sub.includes('265.00'), 'Sheet 5 banner should list 265.00 credit meds');
});
