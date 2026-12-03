import { performance } from 'perf_hooks';
import { computeComprehensiveFinancialReport } from '../src/utils/financialReportsEngine.js';

console.log('⚡ ========================================================');
console.log('⚡ Starting Financial & Payroll Instant Engine Benchmark');
console.log('⚡ ========================================================');

// 1. إنشاء بيانات محاكاة ضخمة (15 فرعاً، 50 موظفاً، 1000 وردية، 500 عملية مالية ومبيعات)
const branches = Array.from({ length: 15 }, (_, i) => ({
  id: `branch_${i + 1}`,
  name: `فرع ${i + 1}`,
  code: `BR-${100 + i + 1}`
}));

const employees = Array.from({ length: 50 }, (_, i) => {
  const branchIdx = (i % 15) + 1;
  return {
    id: `emp_${i + 1}`,
    name: `موظف تجريبي ${i + 1}`,
    code: `${1000 + i + 1}`,
    branchId: `branch_${branchIdx}`,
    salary: 6000 + (i * 100),
    jobTitle: i % 2 === 0 ? 'صيدلي' : 'مساعد صيدلي',
    branchesDetails: [
      {
        branchId: `branch_${branchIdx}`,
        salary: 6000 + (i * 100),
        workHoursPerDay: 8,
        workDaysPerMonth: 26
      }
    ]
  };
});

// مبيعات ومعاملات مالية
const branchSales = [];
for (let b = 1; b <= 15; b++) {
  for (let d = 1; d <= 28; d++) {
    branchSales.push({
      date: `2026-11-${String(d).padStart(2, '0')}`,
      branchId: `branch_${b}`,
      totalSales: 15000 + Math.random() * 5000,
      cashSales: 10000,
      visaSales: 5000,
      receiptsCount: 120
    });
  }
}

const finances = [];
for (let b = 1; b <= 15; b++) {
  finances.push({
    date: '2026-11-10',
    branchId: `branch_${b}`,
    type: 'expense',
    amount: 3500
  });
}

// ورديات لبعض الموظفين
const shifts = [];
for (let i = 0; i < 50; i++) {
  const emp = employees[i];
  for (let d = 1; d <= 26; d++) {
    shifts.push({
      id: `shift_${emp.id}_${d}`,
      employeeId: emp.id,
      branchId: emp.branchId,
      date: `2026-11-${String(d).padStart(2, '0')}`,
      hours: 8,
      status: 'completed'
    });
  }
}

// انتداب لموظفين 2 فقط لفروع أخرى
const secondments = [
  {
    employeeId: 'emp_1',
    targetBranchId: 'branch_2',
    status: 'ACTIVE'
  },
  {
    employeeId: 'emp_2',
    targetBranchId: 'branch_3',
    status: 'ACTIVE'
  }
];

const mockState = {
  branches,
  employees,
  branchSales,
  finances,
  shifts,
  attendance: [],
  secondments,
  adjustments: [],
  loans: []
};

// مراقبة عدد استدعاءات computeEmpSummary
let computeCallsCount = 0;
const monitoredComputeEmpSummary = (empId, dateFilterFn, monthStr, branchId) => {
  computeCallsCount++;
  // محاكاة حساب ورديات وساعات الموظف
  return {
    hours: 208,
    baseEarnings: 6000,
    approvedOvertimeHours: 0,
    overtimeEarnings: 0,
    totalAllowances: 0,
    totalBonus: 0,
    totalDeduction: 0,
    netSalary: 6000
  };
};

// 2. تشغيل التقرير المالي الشامل وقياس عدد الاستدعاءات وزمن التنفيذ
console.log('\n📊 [Test 1] Running computeComprehensiveFinancialReport (Branch Pruning Verified)...');
const tStart = performance.now();
const report = computeComprehensiveFinancialReport({
  state: mockState,
  filterBranchId: 'all',
  periodMode: 'month',
  selectedMonth: '2026-11',
  computeEmpSummary: monitoredComputeEmpSummary
});
const tEnd = performance.now();
const elapsed = tEnd - tStart;

console.log(`✅ Time elapsed: ${elapsed.toFixed(2)} ms`);
console.log(`✅ Total computeEmpSummary calls: ${computeCallsCount}`);
console.log(`✅ Theoretical unoptimized calls (15 branches * 50 emps): 750 calls`);
const reductionPct = (((750 - computeCallsCount) / 750) * 100).toFixed(1);
console.log(`🚀 Call Reduction: ${reductionPct}% fewer calculations!`);

if (computeCallsCount > 100) {
  console.error(`❌ Benchmark failed: Expected < 100 calls, got ${computeCallsCount}`);
  process.exit(1);
} else {
  console.log(`🏆 Benchmark PASSED! Pruning eliminated ${(750 - computeCallsCount)} redundant calculations.`);
}

// 3. التحقق من صحة مخرجات التقرير المالي (P&L Integrity)
console.log('\n📊 [Test 2] Verifying Financial Report Calculations & Benchmark Integrity...');
if (!report || !report.branchBenchmarks || report.branchBenchmarks.length !== 15) {
  console.error('❌ Report branch benchmarks missing or incomplete!');
  process.exit(1);
}

const totalRevenue = report.totalGrossRevenues;
const netProfit = report.netProfit;
const totalPayroll = report.totalNetPayroll;

console.log(`✅ Total Gross Revenue: ${totalRevenue.toLocaleString()} EGP`);
console.log(`✅ Total Consolidated Net Payroll: ${totalPayroll.toLocaleString()} EGP`);
console.log(`✅ Total Net Profit: ${netProfit.toLocaleString()} EGP`);
console.log(`✅ Branches Benchmarked: ${report.branchBenchmarks.length} branches`);

if (totalRevenue <= 0 || totalPayroll <= 0) {
  console.error('❌ Math calculation anomaly in financial report numbers!');
  process.exit(1);
}

console.log('🏆 All Financial & Payroll Verification Checks 100% SUCCESSFUL!\n');
