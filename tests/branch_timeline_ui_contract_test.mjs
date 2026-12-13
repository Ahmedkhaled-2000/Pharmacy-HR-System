import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  getBranchOperatingHours,
  calcHourlyStaffDensity,
  calcSimultaneousOvertime,
  buildEmployeeTimelineData,
  calcBranchCoverageMetrics
} from '../src/utils/branchTimelineEngine.js';
import { exportBranchTimelineExcel } from '../src/utils/branchTimelineExcelExporter.js';

const branch = {
  id: 'b1',
  branchCode: 'BR-1',
  name: 'فرع النخبة الرئيسي',
  openingTime: '08:00',
  closingTime: '23:59',
  is24Hours: false
};

const targetDate = '2026-11-15';

test('Contract 1: buildEmployeeTimelineData exposes rosterInfo, rosterIntervals, roleGroup, isBranchManagerExempt, rosterComplianceStatus & state forwarding', () => {
  const mgr = { id: 'mgr1', code: '101', name: 'أحمد المدير', jobTitle: 'مدير فرع', branchId: 'b1', hourlyRate: 80 };
  const ph1 = { id: 'ph1', code: '102', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 };
  const ph2 = { id: 'ph2', code: '103', name: 'د. طارق', jobTitle: 'صيدلي أول', branchId: 'b1', hourlyRate: 60 };
  const del1 = { id: 'del1', code: '104', name: 'كريم التوصيل', jobTitle: 'دليفري', branchId: 'b1', hourlyRate: 30 };

  const employees = [mgr, ph1, ph2, del1];

  // State-level rosters (passed via state rather than direct rosters arg to verify state forwarding)
  const state = {
    employees,
    branches: [branch],
    orgSettings: { name: 'صيدليات الاختبار' },
    rosters: [
      {
        id: 'r_mgr1',
        employeeId: 'mgr1',
        branchId: 'b1',
        month: '2026-11',
        status: 'approved',
        schedule: { '2026-11-15': { type: 'shift', start: '09:00', end: '17:00' } }
      },
      {
        id: 'r_ph1',
        employeeId: 'ph1',
        branchId: 'b1',
        month: '2026-11',
        status: 'approved',
        schedule: { '2026-11-15': { type: 'shift', start: '08:00', end: '16:00' } }
      },
      {
        id: 'r_ph2',
        employeeId: 'ph2',
        branchId: 'b1',
        month: '2026-11',
        status: 'approved',
        schedule: { '2026-11-15': { type: 'shift', start: '16:00', end: '23:59' } }
      }
    ]
  };

  const shifts = [
    { id: 's_mgr', employeeId: 'mgr1', branchId: 'b1', date: targetDate, timeIn: '09:00', timeOut: '19:00', overtimeHours: 2 },
    // ph1 stayed 2 extra hours overlapping with ph2 (same role group pharmacist)
    { id: 's_ph1', employeeId: 'ph1', branchId: 'b1', date: targetDate, timeIn: '08:00', timeOut: '18:00', overtimeHours: 2 },
    { id: 's_ph2', employeeId: 'ph2', branchId: 'b1', date: targetDate, timeIn: '16:00', timeOut: '23:59', overtimeHours: 0 },
    // del1 overlaps with ph1 & ph2 from 10:00 to 18:00 (different job, must not trigger overlap)
    { id: 's_del1', employeeId: 'del1', branchId: 'b1', date: targetDate, timeIn: '10:00', timeOut: '18:00', overtimeHours: 0 },
    // overnight carry-over for ph2 from previous day 2026-11-14 19:00 -> 02:00
    { id: 's_ph2_prev', employeeId: 'ph2', branchId: 'b1', date: '2026-11-14', timeIn: '19:00', timeOut: '02:00', overtimeHours: 0 }
  ];

  const simList = calcSimultaneousOvertime(shifts, [], employees, targetDate, branch, null, 30, state);
  assert.equal(simList.length, 1, 'Only ph1 should be flagged for unplanned same-role overlap');
  assert.equal(simList[0].employeeId, 'ph1');

  const mgrRow = buildEmployeeTimelineData(mgr, shifts, [], targetDate, branch, simList, null, state);
  assert.equal(mgrRow.isBranchManagerExempt, true, 'Branch manager must expose isBranchManagerExempt === true');
  assert.equal(mgrRow.isExempt, true);
  assert.equal(mgrRow.roleGroup.groupKey, 'branch_manager');
  assert.equal(mgrRow.simultaneousOvertime, null);
  assert.ok(Array.isArray(mgrRow.rosterIntervals), 'rosterIntervals must be an array');
  assert.equal(mgrRow.rosterIntervals.length, 1, 'state.rosters must be resolved when rosters arg is empty');
  assert.equal(mgrRow.rosterIntervals[0].startMin, 540);
  assert.equal(mgrRow.rosterIntervals[0].endMin, 1020);
  assert.equal(mgrRow.rosterComplianceStatus, 'exempt');

  const ph1Row = buildEmployeeTimelineData(ph1, shifts, [], targetDate, branch, simList, null, state);
  assert.equal(ph1Row.isBranchManagerExempt, false);
  assert.equal(ph1Row.roleGroup.groupKey, 'pharmacist');
  assert.equal(ph1Row.rosterIntervals.length, 1);
  assert.ok(ph1Row.rosterScheduledLabel.includes('08:00'), 'rosterScheduledLabel should contain 08:00');
  assert.ok(ph1Row.simultaneousOvertime, 'ph1 must have simultaneousOvertime attached');
  assert.notEqual(ph1Row.rosterComplianceStatus, 'compliant');

  const ph2Row = buildEmployeeTimelineData(ph2, shifts, [], targetDate, branch, simList, null, state);
  assert.equal(ph2Row.carryOverSegments.length, 0, 'Single-day shift ownership must NOT inject prev-day carryOverSegments');
  assert.ok(!ph2Row.segments.some((seg) => seg.isCarryOverFromPrevDay), 'segments must not include prev-day carry-over');
  assert.equal(ph2Row.prevDayCarryOverEndTime, '02:00', 'prevDayCarryOverEndTime should quietly retain prev-day exit time');
  assert.equal(ph2Row.firstPunch, '16:00', 'firstPunch must remain today shift start');
  assert.equal(ph2Row.lastPunch, '23:59', 'lastPunch must remain today shift end');
});

test('Contract 2: calcBranchCoverageMetrics exposes pharmacistGapHoursCount, peakStaffCount & maxNonManagerStaff', () => {
  const mgr = { id: 'mgr1', name: 'المدير', jobTitle: 'مدير فرع', branchId: 'b1' };
  const del1 = { id: 'del1', name: 'ساعي التوصيل', jobTitle: 'دليفري', branchId: 'b1' };
  const ph1 = { id: 'ph1', name: 'د. منى', jobTitle: 'صيدلي', branchId: 'b1' };

  const employees = [mgr, del1, ph1];
  // Manager + Delivery work 08:00 - 16:00 (no pharmacist!), Pharmacist works 16:00 - 23:59
  const shifts = [
    { id: 'm1', employeeId: 'mgr1', branchId: 'b1', date: targetDate, timeIn: '08:00', timeOut: '16:00' },
    { id: 'd1', employeeId: 'del1', branchId: 'b1', date: targetDate, timeIn: '08:00', timeOut: '16:00' },
    { id: 'p1', employeeId: 'ph1', branchId: 'b1', date: targetDate, timeIn: '16:00', timeOut: '23:59' }
  ];

  const density = calcHourlyStaffDensity(shifts, targetDate, branch, employees, null, 'all');
  const metrics = calcBranchCoverageMetrics(density, shifts, branch, []);

  assert.equal(metrics.gapHoursCount, 0, 'Total headcount is > 0 across all open hours');
  assert.equal(metrics.pharmacistGapHoursCount, 8, 'Hours 08:00..15:00 have 0 pharmacists -> 8 pharmacist gap hours');
  assert.equal(metrics.peakStaffCount, 2, 'Peak total staff is 2 (mgr + del1)');
  assert.equal(metrics.maxNonManagerStaff, 1, 'Max non-manager staff is 1');
});

test('Contract 3: exportBranchTimelineExcel builds 3 valid ExcelJS sheets with BM exemption, pharmacist gaps, role-only overlap & zero NaN/undefined', async () => {
  const mgr = { id: 'mgr1', code: 'M01', name: 'أحمد مدير الفرع', jobTitle: 'مدير فرع', branchId: 'b1', hourlyRate: 80 };
  const ph1 = { id: 'ph1', code: 'P01', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 };
  const ph2 = { id: 'ph2', code: 'P02', name: 'د. علي', jobTitle: 'صيدلي أول', branchId: 'b1', hourlyRate: 60 };
  const del1 = { id: 'del1', code: 'D01', name: 'كريم دليفري', jobTitle: 'دليفري', branchId: 'b1', hourlyRate: 30 };
  const offPrevEmp = { id: 'off_prev', code: 'A01', name: 'محمد عادل (راحة اليوم)', jobTitle: 'مساعد صيدلي', branchId: 'b1', hourlyRate: 35 };

  const employees = [mgr, ph1, ph2, del1, offPrevEmp];
  const rosters = [
    {
      id: 'r_ph1',
      employeeId: 'ph1',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '10:00', end: '18:00' } }
    },
    {
      id: 'r_ph2',
      employeeId: 'ph2',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '16:00', end: '02:00' } }
    }
  ];
  const state = { employees, branches: [branch], rosters, orgSettings: { name: 'صيدليات النخبة' } };

  // Hours 08:00..09:59 have ONLY mgr + del1 (pharmacist gap = 2 hours!)
  // ph2 works overnight 16:00 -> 02:00 on targetDate (so 00:00..02:00 wraps onto same day in Excel as '↪ ليلي')
  // offPrevEmp had overnight yesterday ending 08:42 today, did NOT punch in today -> 0 attendance on today's sheet
  const shifts = [
    { id: 's_mgr', employeeId: 'mgr1', branchId: 'b1', date: targetDate, timeIn: '08:00', timeOut: '17:00', overtimeHours: 1 },
    { id: 's_del', employeeId: 'del1', branchId: 'b1', date: targetDate, timeIn: '08:00', timeOut: '17:00', overtimeHours: 0 },
    { id: 's_ph1', employeeId: 'ph1', branchId: 'b1', date: targetDate, timeIn: '10:00', timeOut: '19:30', overtimeHours: 1.5 },
    { id: 's_ph2', employeeId: 'ph2', branchId: 'b1', date: targetDate, timeIn: '16:00', timeOut: '02:00', overtimeHours: 0 },
    { id: 's_off_prev', employeeId: 'off_prev', branchId: 'b1', date: '2026-11-14', timeIn: '19:00', timeOut: '08:42', overtimeHours: 0 }
  ];

  const opHours = getBranchOperatingHours(branch);
  const simList = calcSimultaneousOvertime(shifts, rosters, employees, targetDate, branch, null, 30, state);
  const timelineRows = employees.map((emp) => buildEmployeeTimelineData(emp, shifts, rosters, targetDate, branch, simList, null, state));
  const hourlyDensity = calcHourlyStaffDensity(shifts, targetDate, branch, employees, null, 'all');
  const coverageMetrics = calcBranchCoverageMetrics(hourlyDensity, shifts, branch, simList);

  assert.equal(simList.length, 1);
  assert.equal(coverageMetrics.pharmacistGapHoursCount, 2);

  const exportResult = await exportBranchTimelineExcel({
    timelineRows,
    currentBranch: branch,
    selectedDate: targetDate,
    branchOperatingHours: opHours,
    hourlyDensity,
    coverageMetrics,
    simultaneousOvertimeList: simList,
    orgSettings: state.orgSettings,
    showToast: () => {},
    skipDownload: true
  });

  assert.ok(exportResult && exportResult.buffer, 'exportBranchTimelineExcel must return { buffer }');

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(exportResult.buffer);

  assert.equal(wb.worksheets.length, 3, 'Workbook must have 3 worksheets');
  const wsGantt = wb.getWorksheet('المخطط الزمني للبصمات');
  const wsOverlap = wb.getWorksheet('تحليل تداخل الورديات');
  const wsCoverage = wb.getWorksheet('إحصائيات التغطية اليومية');

  assert.ok(wsGantt, 'Sheet 1 missing');
  assert.ok(wsOverlap, 'Sheet 2 missing');
  assert.ok(wsCoverage, 'Sheet 3 missing');

  // Verify zero NaN / undefined / [object Object] in all cells across all sheets
  for (const ws of wb.worksheets) {
    ws.eachRow((row, rowNumber) => {
      row.eachCell((cell, colNumber) => {
        const valStr = cell.value === null || cell.value === undefined ? '' : String(cell.value);
        assert.ok(!valStr.includes('NaN'), `NaN found in ${ws.name} R${rowNumber}C${colNumber}: ${valStr}`);
        assert.ok(!valStr.includes('undefined'), `undefined found in ${ws.name} R${rowNumber}C${colNumber}: ${valStr}`);
        assert.ok(!valStr.includes('[object Object]'), `[object Object] found in ${ws.name} R${rowNumber}C${colNumber}: ${valStr}`);
      });
    });
  }

  // Verify Sheet 1 mentions pharmacistGapHoursCount (2) and Branch Manager exemption
  let ganttText = '';
  wsGantt.eachRow((row) => {
    row.eachCell((cell) => {
      if (cell.value) ganttText += ` ${String(cell.value)}`;
    });
  });
  assert.ok(ganttText.includes('عجز صيادلة') || ganttText.includes('بدون صيدلي'), 'Sheet 1 KPI must report pharmacist gap count');
  assert.ok(ganttText.includes('مستثنى'), 'Sheet 1 must show Branch Manager exemption');
  assert.ok(ganttText.includes('10:00 - 18:00'), 'Sheet 1 must include roster scheduled window');
  assert.ok(ganttText.includes('↪ ليلي'), 'Sheet 1 must render same-day overnight wrap-around cell on 00:00 side');
  assert.ok(!ganttText.includes('◀ ليلي'), 'Sheet 1 must not inject prev-day carry-over bars');

  // Verify Sheet 2 only lists the 1 same-role overlap case (ph1 with ph2), NOT mgr1 or del1
  let overlapText = '';
  let dataRowsInOverlap = 0;
  wsOverlap.eachRow((row, rNum) => {
    if (rNum >= 5) {
      const firstCell = row.getCell(1).value;
      if (typeof firstCell === 'number') dataRowsInOverlap++;
    }
    row.eachCell((cell) => {
      if (cell.value) overlapText += ` ${String(cell.value)}`;
    });
  });
  assert.equal(dataRowsInOverlap, 1, 'Sheet 2 must only report the 1 same-role unplanned overlap (no false positives for manager/delivery)');
  assert.ok(!overlapText.includes('أحمد مدير الفرع'), 'Branch manager must not appear in overlap pairs');
  assert.ok(!overlapText.includes('كريم دليفري'), 'Delivery driver must not appear in pharmacist overlap pairs');

  // Verify Sheet 3 flags hours 08:00 and 09:00 as pharmacist gap
  const rowHour8 = wsCoverage.getRow(5 + 8);
  const rowHour8Status = String(rowHour8.getCell(4).value || '');
  assert.ok(rowHour8Status.includes('صيدلي'), `Hour 08:00 with only manager+delivery must flag pharmacist gap, got: ${rowHour8Status}`);
});

test('Contract 4: Brief (<15m) prev-day carry-over does not inflate 00:00 density/peak and isolates segment-level simOt', () => {
  const emp1 = { id: 'e1', name: 'موظف 1', jobTitle: 'مساعد صيدلي', branchId: 'b1' };
  const emp2 = { id: 'e2', name: 'موظف 2', jobTitle: 'دليفري', branchId: 'b1' };
  const emp3 = { id: 'e3', name: 'موظف 3', jobTitle: 'دليفري', branchId: 'b1' };
  const emp4 = { id: 'e4', name: 'موظف 4', jobTitle: 'صيدلي', branchId: 'b1' };
  const employees = [emp1, emp2, emp3, emp4];

  const rosters = [
    {
      id: 'r_e2',
      employeeId: 'e2',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '12:00', end: '18:00' } }
    },
    {
      id: 'r_e3',
      employeeId: 'e3',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '13:00', end: '21:00' } }
    }
  ];

  const shifts = [
    // Brief 8-minute exit past midnight from prev day -> must NOT inflate hour 00:00 density
    { id: 'prev_e1', employeeId: 'e1', branchId: 'b1', date: '2026-11-14', timeIn: '12:00', timeOut: '00:08' },
    { id: 'prev_e2', employeeId: 'e2', branchId: 'b1', date: '2026-11-14', timeIn: '13:00', timeOut: '00:10' },
    // Long carry-over until 05:09 -> MUST count at 00:00..05:00
    { id: 'prev_e4', employeeId: 'e4', branchId: 'b1', date: '2026-11-14', timeIn: '20:00', timeOut: '05:09' },
    // Today shifts: e2 stays until 21:00 (overlaps unplanned with same-role e3 18:00..21:00)
    { id: 'today_e2', employeeId: 'e2', branchId: 'b1', date: targetDate, timeIn: '12:00', timeOut: '21:00', overtimeHours: 3 },
    { id: 'today_e3', employeeId: 'e3', branchId: 'b1', date: targetDate, timeIn: '13:00', timeOut: '21:00', overtimeHours: 0 }
  ];

  const density = calcHourlyStaffDensity(shifts, targetDate, branch, employees, null, 'all');
  assert.equal(density[0].count, 1, 'Only >=15m carry-over (e4) must count in 00:00 hour');
  assert.equal(density[0].employees[0].id, 'e4');

  const metrics = calcBranchCoverageMetrics(density, shifts, branch, []);
  assert.ok(!metrics.peakHoursFormatted.includes('00:00'), '00:00 must not be falsely promoted to peakHours');

  const simList = calcSimultaneousOvertime(shifts, rosters, employees, targetDate, branch, null, 30);
  const e2Row = buildEmployeeTimelineData(emp2, shifts, rosters, targetDate, branch, simList, null, { rosters, employees, branches: [branch] });

  assert.equal(e2Row.firstPunch, '12:00');
  assert.equal(e2Row.carryOverSegments.length, 0);
  assert.equal(e2Row.prevDayCarryOverEndTime, '00:10');
  const carrySeg = e2Row.segments.find((s) => s.isCarryOverFromPrevDay);
  const todaySeg = e2Row.segments.find((s) => !s.isCarryOverFromPrevDay);
  assert.equal(carrySeg, undefined, 'Carry-over segment must NOT render on targetDate');
  assert.ok(todaySeg && todaySeg.simultaneousOvertime, 'Today overlapping shift segment must retain simultaneousOvertime metadata');
});

test('Contract 5: BranchAttendanceTimelineModule & BranchTimelineGantt render single-line amber wrap without purple bars', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createServer } = await import('vite');

  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom',
    logLevel: 'silent'
  });

  try {
    const { default: BranchAttendanceTimelineModule } = await vite.ssrLoadModule(
      '/src/components/branches/BranchAttendanceTimelineModule.jsx'
    );
    const { default: BranchTimelineGantt } = await vite.ssrLoadModule(
      '/src/components/branches/BranchTimelineGantt.jsx'
    );
    const html = renderToStaticMarkup(
      React.createElement(BranchAttendanceTimelineModule, {
        state: {
          branches: [branch],
          employees: [
            { id: 'ph1', code: '102', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'b1' }
          ],
          shifts: [
            { id: 's1', employeeId: 'ph1', branchId: 'b1', date: targetDate, timeIn: '18:04', timeOut: '08:42' }
          ],
          rosters: []
        },
        onSwitchSubTab: () => {},
        showToast: () => {}
      })
    );
    assert.ok(html.includes('متابعة البصمات اليومية'), 'Rendered markup must include page heading');

    const nightRow = buildEmployeeTimelineData(
      { id: 'ph1', code: '102', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'b1' },
      [{ id: 's1', employeeId: 'ph1', branchId: 'b1', date: targetDate, timeIn: '18:04', timeOut: '08:42' }],
      [],
      targetDate,
      branch,
      [],
      null,
      {}
    );
    const ganttHtml = renderToStaticMarkup(
      React.createElement(BranchTimelineGantt, {
        timelineRows: [nightRow],
        timeDirection: 'rtl'
      })
    );
    assert.ok(ganttHtml.includes('height:38px'), 'Single-line row height must be 38px');
    assert.ok(ganttHtml.includes('↪ بعد منتصف الليل'), 'Post-midnight wrap-around must render on same-day 00:00 side');
    assert.ok(!ganttHtml.includes('#6366f1') && !ganttHtml.includes('6366f1') && !ganttHtml.includes('4338ca'), 'Zero purple bars allowed in BranchTimelineGantt');
  } finally {
    await vite.close();
  }
});
