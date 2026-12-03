import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  getAndroidReleaseConfig,
  getAndroidApkDownloadUrl,
  SERVER_LATEST_APK_URL,
  LATEST_ANDROID_VERSION,
  LATEST_ANDROID_BUILD,
  LATEST_ANDROID_FILE_SIZE_BYTES,
  LATEST_ANDROID_PACKAGE_NAME
} from '../src/utils/nativeAppUpdater.js';
import {
  toCleanDateOnly,
  isLeaveRequestItem,
  normalizeLeaveRecord,
  calculateInclusiveLeaveDays,
  getEmployeeApprovedLeaves,
  getEmployeeCurrentApprovedLeave,
  getLeaveTypeBadgeInfo,
  normalizeState
} from '../src/utils/formatters.js';
import { computeEmployeeSummaryPure, buildPayrollIndexes } from '../src/utils/payrollSummaryEngine.js';
import { getAuthoritativeEmployeeRates } from '../src/utils/unifiedPayrollEngine.js';
import { buildCycleAttendanceTimeline } from '../src/utils/periodEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import { generateOfficialPayslipHTML } from '../src/utils/printHelper.js';
import { resolveEffectiveBranchSalary, findBranchSummaryEntry } from '../src/utils/branchMatcher.js';

console.log('🧪 Running Android Link & Leaves/Payroll Comprehensive Test Suite...\n');

// ── Test 1: Android Server Release Metadata & Custom Override ────────────────
{
  assert.equal(LATEST_ANDROID_VERSION, '1.2.81');
  assert.equal(LATEST_ANDROID_BUILD, 63);
  assert.equal(LATEST_ANDROID_FILE_SIZE_BYTES, 157227163);
  assert.equal(LATEST_ANDROID_PACKAGE_NAME, 'com.pharma.employee.pharma_employee_app');
  assert.equal(getAndroidApkDownloadUrl(), SERVER_LATEST_APK_URL);

  const defCfg = getAndroidReleaseConfig();
  assert.equal(defCfg.version, '1.2.81');
  assert.equal(defCfg.build, 63);
  assert.equal(defCfg.fileSizeLabel, '149.94 ميجابايت');
  assert.equal(defCfg.downloadUrl, 'https://169-58-214-20.sslip.io/downloads/pharmacy-employee-portal.apk');

  const customCfg = getAndroidReleaseConfig({
    androidAppRelease: {
      downloadUrl: 'https://cdn.example.com/app-v2.apk',
      version: '1.3.0',
      build: 70,
      fileSizeLabel: '140.00 ميجابايت'
    }
  });
  assert.equal(customCfg.downloadUrl, 'https://cdn.example.com/app-v2.apk');
  assert.equal(customCfg.version, '1.3.0');
  assert.equal(customCfg.build, 70);
  assert.equal(customCfg.hasCustomOverride, true);

  // Verify UI files removed topbar-apk-btn & stale v1.2.48
  const layoutSrc = fs.readFileSync('src/components/layout/DesktopLayout.jsx', 'utf8');
  const portalSrc = fs.readFileSync('src/components/employee-portal/EmployeePortalView.jsx', 'utf8');
  const cardSrc = fs.readFileSync('src/components/settings/AndroidAppDownloadCard.jsx', 'utf8');
  assert.equal(layoutSrc.includes('topbar-apk-btn'), false, 'topbar-apk-btn must be removed from top navigation bar');
  assert.equal(layoutSrc.includes('v1.2.48'), false, 'stale v1.2.48 must not appear in DesktopLayout');
  assert.equal(portalSrc.includes('v1.2.48'), false, 'stale v1.2.48 must not appear in EmployeePortalView');
  assert.equal(cardSrc.includes('api.qrserver.com'), false, 'QR must be generated locally offline via qrcode package');
  console.log('✅ Test 1 passed: Server APK metadata, URL resolution, topbar removal, and offline QR');
}

// ── Test 2: Universal Leave Date Sanitizer & Inclusive Days ───────────────────
{
  assert.equal(toCleanDateOnly('2026-11-24T00:00:00.000'), '2026-11-24');
  assert.equal(toCleanDateOnly('2026-11-27T23:59:59.000Z'), '2026-11-27');
  assert.equal(calculateInclusiveLeaveDays('2026-11-24T00:00:00.000', '2026-11-27T00:00:00.000'), 4);
  assert.equal(calculateInclusiveLeaveDays('2026-11-25T00:00:00.000', '2026-11-26T00:00:00.000'), 2);

  assert.equal(isLeaveRequestItem({ type: 'sick', startDate: '2026-11-24T00:00:00.000' }), true);
  assert.equal(isLeaveRequestItem({ type: 'marriage', startDate: '2026-10-28' }), true);
  assert.equal(isLeaveRequestItem({ type: 'loan', amount: 500 }), false);

  const normalized = normalizeLeaveRecord({
    id: 'req_leave_test',
    type: 'sick',
    startDate: '2026-11-24T00:00:00.000',
    endDate: '2026-11-27T00:00:00.000'
  });
  assert.equal(normalized.startDate, '2026-11-24');
  assert.equal(normalized.endDate, '2026-11-27');
  assert.equal(normalized.leaveType, 'sick');
  assert.equal(normalized.daysCount, 4);
  console.log('✅ Test 2 passed: Universal leave date sanitization & day counting');
}

// ── Test 3: Bilal (113) Real Multi-Branch Scenario (Live DB Mirror) ────────────
{
  const bilalState = normalizeState({
    orgSettings: {
      payrollPeriodType: 'cycle',
      payrollPayoutStartDay: 21,
      payrollPayoutEndDay: 20
    },
    branches: [
      { id: 'br_emad', name: 'عماد القيم - المخزن' },
      { id: 'br_madina', name: 'المدينه الجامعيه - عزبه سعد' }
    ],
    employees: [
      {
        id: 'emp_113',
        code: '113',
        name: 'بلال محمد صبحي عبد الحميد',
        branchId: 'br_emad',
        salary: '600',
        workHoursPerDay: '4',
        workDaysPerMonth: '26',
        branchesDetails: [
          { branchId: 'br_emad', branchName: 'عماد القيم - المخزن', salary: '600', workHoursPerDay: '4', workDaysPerMonth: '26', breakHours: '0' },
          { branchId: 'br_madina', branchName: 'المدينه الجامعيه - عزبه سعد', salary: '0', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0' }
        ]
      }
    ],
    shifts: [
      { id: 'sh_1', employeeId: 'emp_113', branchId: 'br_emad', date: '2026-11-24', timeIn: '13:59', timeOut: '19:08', hours: 5.15, regularHours: 4, status: 'approved' },
      { id: 'sh_2', employeeId: 'emp_113', branchId: 'br_madina', date: '2026-11-21', timeIn: '07:44', timeOut: '13:42', hours: 5.97, regularHours: 5.97, status: 'approved' }
    ],
    requests: [
      {
        id: 'req_leave_1795328399300',
        type: 'sick',
        employeeId: 'emp_113',
        employeeCode: '113',
        branchId: 'br_madina',
        startDate: '2026-11-24T00:00:00.000',
        endDate: '2026-11-27T00:00:00.000',
        status: 'approved',
        adminApproved: true,
        source: 'flutter_mobile_portal'
      },
      {
        id: 'req_leave_1795281175695',
        type: 'sick',
        employeeId: 'emp_113',
        employeeCode: '113',
        branchId: 'br_emad',
        startDate: '2026-11-25T00:00:00.000',
        endDate: '2026-11-26T00:00:00.000',
        status: 'approved',
        adminApproved: true,
        source: 'flutter_mobile_portal'
      }
    ]
  });

  const bilal = bilalState.employees[0];

  // Live attendance check on 2026-11-25 for BOTH branches
  const leaveEmad = getEmployeeCurrentApprovedLeave(bilal, '2026-11-25', bilalState, 'br_emad');
  const leaveMadina = getEmployeeCurrentApprovedLeave(bilal, '2026-11-25', bilalState, 'br_madina');
  assert.ok(leaveEmad && leaveEmad.leaveType === 'sick', 'Emad branch must detect sick leave on 2026-11-25');
  assert.ok(leaveMadina && leaveMadina.leaveType === 'sick', 'Madina branch must detect sick leave on 2026-11-25');
  assert.equal(getLeaveTypeBadgeInfo(leaveMadina).shortLabel, 'مرضية');

  // Rates inheritance check: Madina branch salary=0 inherits 600 cleanly
  const madinaRates = getAuthoritativeEmployeeRates(bilal, 'br_madina', bilalState);
  assert.ok(madinaRates.hourlyRate > 0, `Madina branch rate should inherit salary 600 (> 0), got ${madinaRates.hourlyRate}`);

  // Attendance timeline check (multi-branch preservation)
  const timeline = buildCycleAttendanceTimeline(bilal, bilalState.shifts, bilalState, { selectedMonth: '2026-12', includeFutureScheduled: true });
  const madinaLeavesInTimeline = timeline.filter((r) => r.recordType === 'leave' && r.branchId === 'br_madina');
  const emadLeavesInTimeline = timeline.filter((r) => r.recordType === 'leave' && r.branchId === 'br_emad');
  assert.equal(madinaLeavesInTimeline.length, 4, 'Madina should emit all 4 days 2026-11-24..27 in multi-branch timeline');
  assert.equal(emadLeavesInTimeline.length, 2, 'Emad should emit both days 2026-11-25..26 in multi-branch timeline');

  // Payroll summary check (2026-12 cycle: 2026-11-21..2026-12-20)
  const indexes = buildPayrollIndexes(bilalState, '2026-12');
  const sumAll = computeEmployeeSummaryPure(bilal.id, indexes.partitionedState, { monthStr: '2026-12', indexes });
  assert.ok(sumAll.paidLeaveDaysCount >= 5, `Paid leave days should include both branches without collision, got ${sumAll.paidLeaveDaysCount}`);
  assert.ok(sumAll.paidLeaveHours > 0, 'Paid leave hours must be > 0');
  assert.ok(sumAll.paidLeaveEarnings > 0, 'Paid leave earnings must be > 0');
  assert.ok(sumAll.perBranch['br_madina'].rate > 0, 'Secondary branch in payroll must inherit primary salary rate > 0');
  assert.equal(sumAll.perBranch['br_madina'].inheritedPrimarySalary, true);

  // Month timeline check (no Invalid Date)
  const payrollTimeline = buildEmployeeMonthTimeline({ emp: bilal, month: '2026-12', state: bilalState, selectedBranchId: 'br_madina' });
  assert.equal(payrollTimeline.stats.paidLeavesCount, 4, 'Payroll month timeline for Madina must count all 4 sick days');
  console.log('✅ Test 3 passed: Bilal (113) multi-branch mobile sick leave, secondary salary inheritance, and payroll calculation');
}

// ── Test 4: Marriage & Overlapping Paid Leaves (Rawan 103, Soma 1148, Habiba 1152 Pattern) ──
{
  const state = normalizeState({
    orgSettings: { payrollPeriodType: 'cycle', payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
    branches: [{ id: 'br_1', name: 'قناة السويس' }],
    employees: [
      { id: 'emp_1152', code: '1152', name: 'د. حبيبه', branchId: 'br_1', salary: '5200', workHoursPerDay: '8', workDaysPerMonth: '26' }
    ],
    shifts: [],
    requests: [
      {
        id: 'req_mar',
        type: 'marriage',
        employeeId: 'emp_1152',
        branchId: 'br_1',
        startDate: '2026-10-28T00:00:00.000',
        endDate: '2026-10-29T00:00:00.000',
        status: 'approved',
        adminApproved: true
      }
    ]
  });

  const emp = state.employees[0];
  const leaves = getEmployeeApprovedLeaves(emp, state);
  assert.equal(leaves.length, 1);
  assert.equal(leaves[0].daysCount, 2);

  const indexes = buildPayrollIndexes(state, '2026-11');
  const sum = computeEmployeeSummaryPure(emp.id, indexes.partitionedState, { monthStr: '2026-11', indexes });
  assert.equal(sum.paidLeaveDaysCount, 2);
  assert.equal(sum.paidLeaveHours, 16);
  assert.ok(sum.paidLeaveEarnings > 0);
  console.log('✅ Test 4 passed: Marriage/paid leave visibility and Nov cycle calculation');
}

// ── Test 5: Multi-Branch Payslip All-Branches vs Single-Branch Leaves, Zero-Salary Inheritance & Portal Parity ──
{
  const multiState = normalizeState({
    orgSettings: {
      payrollPeriodType: 'cycle',
      payrollPayoutStartDay: 21,
      payrollPayoutEndDay: 20
    },
    branches: [
      { id: 'br_emad', name: 'عماد القيم - المخزن' },
      { id: 'br_madina', name: 'المدينه الجامعيه - عزبه سعد' },
      { id: 'br_explicit0', name: 'فرع تطوعي صريح' }
    ],
    employees: [
      {
        id: 'emp_113',
        code: '113',
        name: 'بلال محمد صبحي عبد الحميد',
        branchId: 'br_emad',
        salary: '600',
        workHoursPerDay: '4',
        workDaysPerMonth: '26',
        branchesDetails: [
          { branchId: 'br_emad', branchName: 'عماد القيم - المخزن', salary: '600', workHoursPerDay: '4', workDaysPerMonth: '26', breakHours: '0' },
          { branchId: 'br_madina', branchName: 'المدينه الجامعيه - عزبه سعد', salary: '0', workHoursPerDay: '8', workDaysPerMonth: '26', breakHours: '0' }
        ]
      },
      {
        id: 'emp_explicit0',
        code: '200',
        name: 'موظف صفر صريح',
        branchId: 'br_emad',
        salary: '600',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        branchesDetails: [
          { branchId: 'br_emad', salary: '600', workHoursPerDay: '8', workDaysPerMonth: '26' },
          { branchId: 'br_explicit0', salary: '0', explicitZeroSalary: true, workHoursPerDay: '8', workDaysPerMonth: '26' }
        ]
      },
      {
        id: 'emp_global_lv',
        code: '201',
        name: 'موظف إجازة عامة متعددة الفروع',
        branchId: 'br_emad',
        salary: '650',
        workHoursPerDay: '8',
        workDaysPerMonth: '26',
        branchesDetails: [
          { branchId: 'br_emad', salary: '650', workHoursPerDay: '8', workDaysPerMonth: '26' },
          { branchId: 'br_madina', salary: '0', workHoursPerDay: '6', workDaysPerMonth: '26' }
        ]
      }
    ],
    shifts: [
      { id: 's1', employeeId: 'emp_113', branchId: 'br_emad', date: '2026-11-21', timeIn: '13:56', timeOut: '20:34', hours: 6.63, regularHours: 6.63, status: 'approved' },
      { id: 's2', employeeId: 'emp_113', branchId: 'br_emad', date: '2026-11-22', timeIn: '13:59', timeOut: '19:40', hours: 5.68, regularHours: 5.68, status: 'approved' },
      { id: 's3', employeeId: 'emp_113', branchId: 'br_emad', date: '2026-11-24', timeIn: '13:59', timeOut: '19:08', hours: 5.15, regularHours: 5.15, status: 'approved' },
      { id: 's4', employeeId: 'emp_113', branchId: 'br_madina', date: '2026-11-21', timeIn: '07:44', timeOut: '13:42', hours: 5.97, regularHours: 5.97, status: 'approved' },
      { id: 's5', employeeId: 'emp_113', branchId: 'br_madina', date: '2026-11-22', timeIn: '07:50', timeOut: '13:43', hours: 5.0, regularHours: 5.0, status: 'approved' }
    ],
    requests: [
      {
        id: 'lv_madina_4',
        type: 'sick',
        employeeId: 'emp_113',
        branchId: 'br_madina',
        startDate: '2026-11-24',
        endDate: '2026-11-27',
        reason: 'ابويا داخل عمليات في القاهره',
        status: 'approved',
        adminApproved: true
      },
      {
        id: 'lv_emad_2',
        type: 'sick',
        employeeId: 'emp_113',
        branchId: 'br_emad',
        startDate: '2026-11-25',
        endDate: '2026-11-26',
        reason: 'ابويا داخل عمليات في القاهره',
        status: 'approved',
        adminApproved: true
      },
      {
        id: 'lv_global_all',
        type: 'annual',
        employeeId: 'emp_global_lv',
        branchId: 'all',
        startDate: '2026-11-25',
        endDate: '2026-11-26',
        status: 'approved',
        adminApproved: true
      }
    ]
  });

  // 5a. Explicit zero salary must NOT inherit, normal 0 MUST inherit
  const bilal = multiState.employees[0];
  const explicitZeroEmp = multiState.employees[1];
  const globalLeaveEmp = multiState.employees[2];
  assert.equal(resolveEffectiveBranchSalary(bilal.branchesDetails[1], bilal).inheritedPrimarySalary, true);
  assert.equal(resolveEffectiveBranchSalary(bilal.branchesDetails[1], bilal).salary, 600);
  assert.equal(resolveEffectiveBranchSalary(explicitZeroEmp.branchesDetails[1], explicitZeroEmp).inheritedPrimarySalary, false);
  assert.equal(resolveEffectiveBranchSalary(explicitZeroEmp.branchesDetails[1], explicitZeroEmp).salary, 0);

  // 5b. Payroll summary math parity: Madina must keep 23.08 rate (NEVER 14.17!)
  const idx = buildPayrollIndexes(multiState, '2026-12');
  const bilalAll = computeEmployeeSummaryPure('emp_113', idx.partitionedState, { monthStr: '2026-12', indexes: idx });
  const bilalMadinaOnly = computeEmployeeSummaryPure('emp_113', idx.partitionedState, { monthStr: '2026-12', targetBranchId: 'br_madina', indexes: idx });
  assert.equal(bilalAll.perBranch['br_emad'].rate, 23.08);
  assert.equal(bilalAll.perBranch['br_madina'].rate, 23.08);
  assert.equal(bilalAll.rate, 23.08);
  assert.equal(bilalMadinaOnly.rate, 23.08);
  assert.equal(bilalAll.perBranch['br_madina'].paidLeaveDaysCount, 4);
  assert.equal(bilalAll.perBranch['br_madina'].paidLeaveHours, 32);
  assert.equal(bilalAll.perBranch['br_emad'].paidLeaveDaysCount, 2);
  assert.equal(bilalAll.perBranch['br_emad'].paidLeaveHours, 8);
  assert.equal(findBranchSummaryEntry(bilalAll.perBranch, 'br_madina')?.rate, 23.08);

  // 5c. Global 'all' leave counts ONLY once (2 days under primary branch)
  const globalSum = computeEmployeeSummaryPure('emp_global_lv', idx.partitionedState, { monthStr: '2026-12', indexes: idx });
  assert.equal(globalSum.paidLeaveDaysCount, 2, 'Global all-branch leave must be counted once, not duplicated per branch');
  assert.equal(globalSum.paidLeaveHours, 16);

  // 5d. generateOfficialPayslipHTML All-Branches + Single-Branch (no 0.00 formula box, leaves included!)
  const allBranchesHtml = generateOfficialPayslipHTML({
    emp: bilal,
    month: '2026-12',
    shifts: multiState.shifts,
    branches: multiState.branches,
    summary: bilalAll,
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: null,
    state: multiState
  });
  assert.ok(allBranchesHtml.includes('إجازة مرضية'), 'All-branches official payslip HTML must render sick leave badges');
  assert.ok(allBranchesHtml.includes('ابويا داخل عمليات في القاهره'), 'All-branches payslip HTML must show leave reason');
  assert.ok(!allBranchesHtml.includes('14.17'), 'All-branches payslip HTML must NEVER drop hourly rate to 14.17');

  const madinaHtml = generateOfficialPayslipHTML({
    emp: bilal,
    month: '2026-12',
    shifts: multiState.shifts.filter((s) => s.branchId === 'br_madina'),
    branches: multiState.branches,
    summary: bilalMadinaOnly,
    fullMonthLabel: 'ديسمبر 2026',
    selectedBranchId: 'br_madina',
    state: multiState
  });
  assert.ok(madinaHtml.includes('(موروث)'), 'Secondary branch print HTML must show inherited salary tag instead of 0.00');
  assert.ok(!madinaHtml.includes('(0.00 × 8) ÷ 26'), 'Secondary branch print HTML must NEVER render 0.00 base salary formula');

  // 5e. Portal buildCycleAttendanceTimeline must expose isPaidLeave=true for paid leaves
  const portalTl = buildCycleAttendanceTimeline(bilal, multiState.shifts, multiState, { selectedMonth: '2026-12', includeFutureScheduled: false });
  const portalLeaveRows = portalTl.filter((r) => r.recordType === 'leave');
  assert.ok(portalLeaveRows.length >= 6, 'Employee Portal timeline must contain leave records for multi-branch employee');
  assert.ok(portalLeaveRows.every((r) => r.isPaidLeave === true), 'Every paid leave timeline item must set isPaidLeave === true');

  // 5f. Regression source check across DataContext, PayslipPrintModal, and EmployeePortalView
  const dcSrc = fs.readFileSync('src/context/DataContext.jsx', 'utf8');
  const modalSrc = fs.readFileSync('src/components/payroll/PayslipPrintModal.jsx', 'utf8');
  const portalSrc = fs.readFileSync('src/components/employee-portal/EmployeePortalView.jsx', 'utf8');
  assert.ok(dcSrc.includes('resolveEffectiveBranchSalary'), 'DataContext computeEmpSummary must resolve inherited branch salary');
  assert.ok(dcSrc.includes('workedBranchDatesSet'), 'DataContext computeEmpSummary must track branch-scoped worked dates');
  assert.ok(modalSrc.includes("item._rowKind !== 'leave'") || modalSrc.includes("_rowKind === 'leave'"), 'PayslipPrintModal all-branches view must render leave rows');
  assert.ok(portalSrc.includes('أيام وساعات الإجازات المعتمدة'), 'EmployeePortalView comparison table must display approved leaves per branch');

  console.log('✅ Test 5 passed: Full Multi-Branch Payslip/Portal/Print Leaves & Zero-Salary Inheritance Audit (All Assertions Passed)');
}

console.log('\n🎉 ALL 5 ANDROID + MULTI-BRANCH LEAVES/PAYROLL TEST SUITES PASSED 100%!');
