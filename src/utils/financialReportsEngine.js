import { loadExcelJS } from './excelExport.js';
import {
  isBranchMatch,
  getEmployeeBranchAssignment,
  calculateRatesAndSalaries
} from './branchMatcher.js';
import { isEmployeeActive, getEmployeeApprovedLeaves } from './formatters.js';
import { getEffectiveShiftHours } from './latePenaltyEngine.js';
import { computeEmployeeLoanDeductionsForPeriod } from './loansEngine.js';
import { calculateAuthoritativeCycleSummary } from './unifiedPayrollEngine.js';

/**
 * احتساب ملخص الراتب الفعلي للموظف من واقع الورديات وساعات البصمة والبدلات والخصومات
 * يُستخدم كمرجع أساسي أو بديل مباشر في حال عدم تمرير دالة computeEmpSummary
 */
export function calculateEmployeeActualSummary({
  emp,
  state,
  dateFilterFn,
  targetMonthStr,
  targetBranchId = null
}) {
  if (!emp) {
    return {
      hours: 0,
      totalHours: 0,
      hourlyRate: 0,
      baseEarnings: 0,
      approvedOvertimeHours: 0,
      overtimeEarnings: 0,
      totalAllowances: 0,
      totalBonus: 0,
      totalDeduction: 0,
      absenceDeduction: 0,
      netSalary: 0,
      contractualMonthlySalary: 0,
      perBranch: {}
    };
  }

  const auth = calculateAuthoritativeCycleSummary({
    employeeId: emp.id,
    dateFilterFn,
    monthStr: targetMonthStr,
    targetBranchId,
    state
  });

  if (!auth) {
    return {
      hours: 0,
      totalHours: 0,
      hourlyRate: 0,
      baseEarnings: 0,
      approvedOvertimeHours: 0,
      overtimeEarnings: 0,
      totalAllowances: 0,
      totalBonus: 0,
      totalDeduction: 0,
      absenceDeduction: 0,
      netSalary: 0,
      contractualMonthlySalary: 0,
      perBranch: {}
    };
  }

  const rates = calculateRatesAndSalaries(emp);
  const contractualMonthlySalary = rates.monthlySalary || 0;
  const hourlyRate = rates.hourlyRate || (auth.regularHours > 0 ? Math.round((auth.baseEarnings / auth.regularHours) * 100) / 100 : 0);

  return {
    hours: auth.regularHours || 0,
    totalHours: auth.totalHours || 0,
    hourlyRate,
    baseEarnings: auth.baseEarnings || 0,
    approvedOvertimeHours: auth.approvedOvertimeHours || 0,
    overtimeEarnings: auth.overtimeEarnings || 0,
    totalAllowances: auth.allowancesTotal || 0,
    totalBonus: auth.bonusTotal || 0,
    totalDeduction: auth.totalDeductions || 0,
    absenceDeduction: 0,
    netSalary: auth.netSalary || 0,
    contractualMonthlySalary,
    perBranch: auth.perBranch || {}
  };
}

/**
 * financialReportsEngine.js
 * محرك الحسابات المالية المتقدمة، تحليل الأرباح والخسائر، وتصدير التقارير المالية المعتمدة
 */

/**
 * حساب نطاق التواريخ بناءً على وضع الفترة المختار
 */
export function resolveDateRange({
  periodMode = 'month',
  selectedMonth = '',
  customFrom = '',
  customTo = '',
  referenceDate = new Date()
}) {
  const now = new Date(referenceDate);
  const currentYear = now.getFullYear();
  const currentMonthNum = now.getMonth() + 1; // 1-12

  let startDate = '';
  let endDate = '';
  let label = '';

  const pad = (n) => String(n).padStart(2, '0');
  const formatYMD = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  switch (periodMode) {
    case 'today': {
      const dStr = formatYMD(now);
      startDate = dStr;
      endDate = dStr;
      label = `اليوم (${dStr})`;
      break;
    }
    case 'yesterday': {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const dStr = formatYMD(y);
      startDate = dStr;
      endDate = dStr;
      label = `أمس (${dStr})`;
      break;
    }
    case 'week': {
      // Current week (Sat to Fri in Arab world or last 7 days)
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      startDate = formatYMD(start);
      endDate = formatYMD(now);
      label = `آخر 7 أيام (من ${startDate} إلى ${endDate})`;
      break;
    }
    case 'month': {
      const mStr = selectedMonth || `${currentYear}-${pad(currentMonthNum)}`;
      const [y, m] = mStr.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      startDate = `${y}-${pad(m)}-01`;
      endDate = `${y}-${pad(m)}-${pad(lastDay)}`;
      label = `شهر (${mStr})`;
      break;
    }
    case 'last_month': {
      const prevDate = new Date(currentYear, now.getMonth() - 1, 1);
      const y = prevDate.getFullYear();
      const m = prevDate.getMonth() + 1;
      const lastDay = new Date(y, m, 0).getDate();
      startDate = `${y}-${pad(m)}-01`;
      endDate = `${y}-${pad(m)}-${pad(lastDay)}`;
      label = `الشهر السابق (${y}-${pad(m)})`;
      break;
    }
    case 'quarter': {
      // Current Quarter
      const qIndex = Math.floor((currentMonthNum - 1) / 3); // 0: Q1, 1: Q2, 2: Q3, 3: Q4
      const startMonth = qIndex * 3 + 1;
      const endMonth = startMonth + 2;
      const lastDay = new Date(currentYear, endMonth, 0).getDate();
      startDate = `${currentYear}-${pad(startMonth)}-01`;
      endDate = `${currentYear}-${pad(endMonth)}-${pad(lastDay)}`;
      label = `الربع السنوي Q${qIndex + 1} (${currentYear})`;
      break;
    }
    case 'year': {
      // Year to Date (YTD)
      startDate = `${currentYear}-01-01`;
      endDate = formatYMD(now);
      label = `من بداية العام حتى الآن (${currentYear})`;
      break;
    }
    case 'custom': {
      startDate = customFrom || `${currentYear}-${pad(currentMonthNum)}-01`;
      endDate = customTo || formatYMD(now);
      label = `فترة مخصصة (من ${startDate} إلى ${endDate})`;
      break;
    }
    default: {
      const mStr = selectedMonth || `${currentYear}-${pad(currentMonthNum)}`;
      const [y, m] = mStr.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      startDate = `${y}-${pad(m)}-01`;
      endDate = `${y}-${pad(m)}-${pad(lastDay)}`;
      label = `شهر (${mStr})`;
    }
  }

  return { startDate, endDate, label };
}

/**
 * فحص ما إذا كان التاريخ يقع ضمن النطاق الزمني
 */
export function isDateInRange(dateStr, startDate, endDate) {
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  if (startDate && d < startDate) return false;
  if (endDate && d > endDate) return false;
  return true;
}

/**
 * الحساب الشامل لكافة البيانات والتقارير المالية والأرباح
 */
export function computeComprehensiveFinancialReport({
  state,
  filterBranchId = 'all',
  periodMode = 'month',
  selectedMonth = '',
  customFrom = '',
  customTo = '',
  computeEmpSummary = null
}) {
  const { startDate, endDate, label: periodLabel } = resolveDateRange({
    periodMode,
    selectedMonth,
    customFrom,
    customTo
  });

  const dateFilterFn = (d) => isDateInRange(d, startDate, endDate);

  const branches = state?.branches || [];
  const employees = state?.employees || [];
  const rawSales = state?.branchSales || [];
  const rawFinances = state?.finances || state?.transactions || [];
  const rawAdjustments = state?.adjustments || [];
  const rawLoans = state?.loans || [];

  // Determine days in period for contractual pro-ration if needed
  let periodDays = 30;
  if (startDate && endDate) {
    const dStart = new Date(startDate);
    const dEnd = new Date(endDate);
    const diffTime = Math.abs(dEnd - dStart);
    periodDays = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1);
  } else if (periodMode === 'today' || periodMode === 'yesterday') {
    periodDays = 1;
  } else if (periodMode === 'week') {
    periodDays = 7;
  } else {
    periodDays = 30;
  }
  const periodRatio = Math.min(1, periodDays / 30);

  // Determine active target branches
  const targetBranches = filterBranchId === 'all'
    ? branches
    : branches.filter((b) => isBranchMatch(b.id, filterBranchId) || isBranchMatch(b.code, filterBranchId));

  const isSingleBranch = filterBranchId !== 'all';
  const matchedSingleBranch = branches.find((b) => isBranchMatch(b.id, filterBranchId) || isBranchMatch(b.code, filterBranchId));
  const singleBranchName = isSingleBranch
    ? (matchedSingleBranch?.name || matchedSingleBranch?.branchName || `فرع ${filterBranchId}`)
    : 'كافة الفروع';

  // ── 1. تجميع المبيعات والإيرادات (Revenues) ──
  const filteredSales = rawSales.filter((s) => {
    if (!s || !s.date) return false;
    if (!dateFilterFn(s.date)) return false;
    if (isSingleBranch && !isBranchMatch(s.branchId, filterBranchId) && !isBranchMatch(s.branch, filterBranchId)) return false;
    return true;
  });

  let totalCashSales = 0;
  let totalVisaSales = 0;
  let totalWalletSales = 0;
  let totalInstapaySales = 0;
  let totalDeliverySales = 0;
  let totalCreditSales = 0;
  let totalBranchSales = 0;
  let totalReceiptsCount = 0;

  filteredSales.forEach((s) => {
    const c = parseFloat(s.cashSales) || 0;
    const v = parseFloat(s.visaSales) || 0;
    const w = parseFloat(s.walletSales ?? s.electronicWalletSales) || 0;
    const ip = parseFloat(s.instapaySales) || 0;
    const d = parseFloat(s.deliverySales) || 0;
    const cr = parseFloat(s.creditSales) || 0;
    const tot = parseFloat(s.totalSales) || (c + v + w + ip + d + cr);
    const rec = parseInt(s.receiptsCount, 10) || 0;

    totalCashSales += c;
    totalVisaSales += v;
    totalWalletSales += w;
    totalInstapaySales += ip;
    totalDeliverySales += d;
    totalCreditSales += cr;
    totalBranchSales += tot;
    totalReceiptsCount += rec;
  });

  // Other Incomes from finances module
  const filteredOtherIncomes = rawFinances.filter((f) => {
    if (!f || f.type !== 'income') return false;
    const fDate = f.date || f.createdAt || '';
    if (!dateFilterFn(fDate)) return false;
    if (isSingleBranch && f.branchId && !isBranchMatch(f.branchId, filterBranchId)) return false;
    return true;
  });

  const totalOtherIncome = filteredOtherIncomes.reduce(
    (acc, f) => acc + (parseFloat(f.amount) || 0),
    0
  );

  const totalGrossRevenues = totalBranchSales + totalOtherIncome;

  // ── 2. تجميع المصروفات التشغيلية والنثرية (Operating Expenses) ──
  const filteredExpenses = rawFinances.filter((f) => {
    if (!f || (f.type !== 'expense' && f.type !== 'مصروف')) return false;
    const fDate = f.date || f.createdAt || '';
    if (!dateFilterFn(fDate)) return false;
    if (isSingleBranch && f.branchId && !isBranchMatch(f.branchId, filterBranchId)) return false;
    return true;
  });

  const expenseCategoryMap = {};
  let totalOperatingExpenses = 0;

  filteredExpenses.forEach((exp) => {
    const amt = parseFloat(exp.amount) || 0;
    const cat = (exp.category || 'نثريات ومصروفات عامة').trim();
    totalOperatingExpenses += amt;
    expenseCategoryMap[cat] = (expenseCategoryMap[cat] || 0) + amt;
  });

  const expensesByCategory = Object.entries(expenseCategoryMap).map(([category, amount]) => ({
    category,
    amount,
    percentage: totalOperatingExpenses > 0 ? ((amount / totalOperatingExpenses) * 100).toFixed(1) : 0
  })).sort((a, b) => b.amount - a.amount);

  // ── 3. تجميع المكافآت والخصومات (Adjustments) ──
  const filteredAdjustments = rawAdjustments.filter((adj) => {
    if (!adj || !adj.date) return false;
    if (!dateFilterFn(adj.date)) return false;
    if (isSingleBranch) {
      if (adj.branchId && !isBranchMatch(adj.branchId, filterBranchId)) return false;
      if (!adj.branchId && adj.employeeId && adj.employeeId !== 'all') {
        const emp = employees.find((e) => String(e.id) === String(adj.employeeId));
        if (emp && !isBranchMatch(emp.branchId, filterBranchId) && !getEmployeeBranchAssignment(emp, filterBranchId)) return false;
      }
    }
    return true;
  });

  let rawBonusSum = 0;
  let rawDeductionSum = 0;

  filteredAdjustments.forEach((adj) => {
    const amt = parseFloat(adj.amount) || 0;
    if (adj.type === 'bonus' || adj.type === 'مكافأة') {
      rawBonusSum += amt;
    } else if (adj.type === 'deduction' || adj.type === 'penalty' || adj.type === 'خصم' || adj.type === 'جزاء') {
      rawDeductionSum += amt;
    }
  });

  // ── 4. حركة السلف والأجل (Loans Movement) ──
  const filteredLoans = rawLoans.filter((l) => {
    if (!l) return false;
    const lDate = l.date || l.createdAt || '';
    if (!dateFilterFn(lDate)) return false;
    if (isSingleBranch) {
      if (l.branchId && !isBranchMatch(l.branchId, filterBranchId)) return false;
      if (!l.branchId && l.employeeId) {
        const emp = employees.find((e) => String(e.id) === String(l.employeeId));
        if (emp && !isBranchMatch(emp.branchId, filterBranchId) && !getEmployeeBranchAssignment(emp, filterBranchId)) return false;
      }
    }
    return true;
  });

  let totalLoansDisbursed = 0;
  let totalLoansRepaid = 0;

  filteredLoans.forEach((l) => {
    const amt = parseFloat(l.amount || l.totalAmount) || 0;
    const paid = parseFloat(l.paidAmount) || 0;
    totalLoansDisbursed += amt;
    totalLoansRepaid += paid;
  });

  // ── 5. مقارنة الفروع المعيارية وتفاصيل مسير رواتب كل فرع (Branch Benchmark Breakdown) ──
  // ⚡ تسريع فائق O(1): فلترة المبيعات والمصروفات الميدانية بالفترة مسبقاً مرة واحدة
  const periodSales = rawSales.filter((s) => s && s.date && dateFilterFn(s.date));
  const periodFinances = rawFinances.filter((f) => {
    if (!f) return false;
    const fDate = f.date || f.createdAt || '';
    return dateFilterFn(fDate);
  });

  const targetMonthStr = selectedMonth || (startDate ? startDate.slice(0, 7) : new Date().toISOString().slice(0, 7));

  // ⚡ تسريع ذري 15x: فهرسة الموظفين المعينين بالفرع والنشطين (وردية/بصمة/انتداب) مسبقاً
  // لمنع حلقة الضرب التربيعي O(B * E) وتقليص 750 استدعاء فحص إلى الموظفين الفعليين فقط (~50 استدعاء)
  const branchAssignedEmpMap = new Map();
  const branchActiveEmpIdsMap = new Map();

  for (const b of branches) {
    if (!b || !b.id) continue;
    const bId = String(b.id);
    branchAssignedEmpMap.set(bId, []);
    branchActiveEmpIdsMap.set(bId, new Set());
  }

  // 1. ملء فهرس التعيين الرسمي للموظف
  for (const emp of employees) {
    if (!emp) continue;
    for (const b of branches) {
      if (!b || !b.id) continue;
      const bId = String(b.id);
      const isAssigned = isBranchMatch(emp.branchId, b) || !!getEmployeeBranchAssignment(emp, b);
      if (isAssigned) {
        branchAssignedEmpMap.get(bId)?.push(emp);
      }
    }
  }

  // 2. ملء فهرس النشاط من الورديات المعتمدة خلال الدورة
  for (const s of (state?.shifts || [])) {
    if (!s || !s.date || !dateFilterFn(s.date)) continue;
    if (s.status === 'cancelled' || s.isCancelled) continue;
    for (const b of branches) {
      if (isBranchMatch(s.branchId, b)) {
        const bId = String(b.id);
        const set = branchActiveEmpIdsMap.get(bId);
        if (set) {
          if (s.employeeId) set.add(String(s.employeeId));
          if (s.employeeCode) set.add(String(s.employeeCode));
        }
      }
    }
  }

  // 3. ملء فهرس النشاط من سجلات البصمات والحضور
  for (const p of (state?.attendance || state?.punches || [])) {
    if (!p) continue;
    const pDate = String(p.date || p.timestamp || '').slice(0, 10);
    if (!dateFilterFn(pDate)) continue;
    for (const b of branches) {
      if (isBranchMatch(p.branchId, b)) {
        const bId = String(b.id);
        const set = branchActiveEmpIdsMap.get(bId);
        if (set) {
          if (p.employeeId) set.add(String(p.employeeId));
          if (p.employeeCode) set.add(String(p.employeeCode));
        }
      }
    }
  }

  // 4. ملء فهرس النشاط من قرارات الانتداب النشطة
  for (const sec of (state?.secondments || [])) {
    if (!sec || sec.status === 'cancelled') continue;
    for (const b of branches) {
      if (isBranchMatch(sec.targetBranchId, b)) {
        const bId = String(b.id);
        const set = branchActiveEmpIdsMap.get(bId);
        if (set) {
          if (sec.employeeId) set.add(String(sec.employeeId));
          if (sec.employeeCode) set.add(String(sec.employeeCode));
        }
      }
    }
  }

  // كاش فوري ذري لتفادي تكرار حساب نفس الموظف ونفس الفرع
  const localSummaryCache = new Map();

  const branchBenchmarks = branches.map((b) => {
    const bId = String(b.id);
    const bName = b.name || b.branchName || `فرع ${bId}`;
    const bCode = b.code || b.branchCode || '';

    // Branch Sales (باستخدام المبيعات المفلترة مسبقاً)
    const bSales = periodSales.filter((s) => isBranchMatch(s.branchId, b) || isBranchMatch(s.branch, b));
    const bTotalSales = bSales.reduce((acc, s) => acc + (parseFloat(s.totalSales) || 0), 0);
    const bCash = bSales.reduce((acc, s) => acc + (parseFloat(s.cashSales) || 0), 0);
    const bVisa = bSales.reduce((acc, s) => acc + (parseFloat(s.visaSales) || 0), 0);
    const bWallet = bSales.reduce((acc, s) => acc + (parseFloat(s.walletSales ?? s.electronicWalletSales) || 0), 0);
    const bInstapay = bSales.reduce((acc, s) => acc + (parseFloat(s.instapaySales) || 0), 0);
    const bDelivery = bSales.reduce((acc, s) => acc + (parseFloat(s.deliverySales) || 0), 0);
    const bCredit = bSales.reduce((acc, s) => acc + (parseFloat(s.creditSales) || 0), 0);
    const bReceiptsCount = bSales.reduce((acc, s) => acc + (parseInt(s.receiptsCount, 10) || 0), 0);

    // Branch Other Incomes (باستخدام المعاملات المفلترة مسبقاً)
    const bIncomes = periodFinances.filter((f) => f && f.type === 'income' && isBranchMatch(f.branchId, b));
    const bOtherIncome = bIncomes.reduce((acc, f) => acc + (parseFloat(f.amount) || 0), 0);
    const bGrossRevenue = bTotalSales + bOtherIncome;

    // Branch Expenses (باستخدام المعاملات المفلترة مسبقاً)
    const bExpenses = periodFinances.filter((f) => f && (f.type === 'expense' || f.type === 'مصروف') && isBranchMatch(f.branchId, b));
    const bTotalExpenses = bExpenses.reduce((acc, f) => acc + (parseFloat(f.amount) || 0), 0);

    // Branch Employees & Payroll (Actual Net Salaries based on shifts & biometric attendance)
    const employeesBreakdown = [];
    let bActualPayroll = 0;
    let bTotalHours = 0;

    // ⚡ حصر الموظفين المرشحين للفرع حصرياً: المعينون أو أصحاب النشاط الفعلي المسجل
    const assignedList = branchAssignedEmpMap.get(bId) || [];
    const activeSet = branchActiveEmpIdsMap.get(bId) || new Set();
    const candidateEmployees = [];
    const seenEmpIds = new Set();

    for (const emp of assignedList) {
      if (!emp || seenEmpIds.has(String(emp.id))) continue;
      seenEmpIds.add(String(emp.id));
      candidateEmployees.push(emp);
    }

    if (activeSet.size > 0) {
      for (const emp of employees) {
        if (!emp || seenEmpIds.has(String(emp.id))) continue;
        const idMatch = emp.id && activeSet.has(String(emp.id));
        const codeMatch = (emp.employeeCode || emp.code) && activeSet.has(String(emp.employeeCode || emp.code));
        if (idMatch || codeMatch) {
          seenEmpIds.add(String(emp.id));
          candidateEmployees.push(emp);
        }
      }
    }

    candidateEmployees.forEach((emp) => {
      if (!emp) return;
      const isAssigned = isBranchMatch(emp.branchId, b) || !!getEmployeeBranchAssignment(emp, b);

      const cacheKey = `${emp.id}_${targetMonthStr}_${b.id}`;
      let sum = localSummaryCache.get(cacheKey) || null;

      if (!sum) {
        if (typeof computeEmpSummary === 'function') {
          try {
            sum = computeEmpSummary(emp.id, dateFilterFn, targetMonthStr, b.id);
          } catch (err) {
            console.warn('computeEmpSummary error:', err);
          }
        }
        if (!sum) {
          sum = calculateEmployeeActualSummary({
            emp,
            state,
            dateFilterFn,
            targetMonthStr,
            targetBranchId: b.id
          });
        }
        if (sum) {
          localSummaryCache.set(cacheKey, sum);
        }
      }

      const rates = calculateRatesAndSalaries(emp);
      const monthlyContractual = sum?.contractualMonthlySalary || rates.monthlySalary || 0;

      const actualHours = sum?.hours || 0;
      const actualBaseEarnings = sum?.baseEarnings || 0;
      const actualOtHours = sum?.approvedOvertimeHours || sum?.overtimeHours || 0;
      const actualOtEarnings = sum?.overtimeEarnings || 0;
      const actualAllowances = sum?.totalAllowances || 0;
      const actualBonus = sum?.totalBonus || 0;
      const actualDeductions = sum?.totalDeduction !== undefined ? sum.totalDeduction : (sum?.absenceDeduction || 0);
      const actualNetSalary = Math.max(0, sum?.netSalary || 0);

      const hasActualWork = actualHours > 0 || actualOtHours > 0 || actualBaseEarnings > 0 || actualNetSalary > 0;
      const hasAnyActivity = hasActualWork || actualAllowances > 0 || actualBonus > 0 || actualDeductions > 0;

      // Only include if assigned to branch OR worked actual shifts at this branch
      if (!isAssigned && !hasActualWork) return;

      // Actual net salary is used strictly. Absent employees with 0 worked hours get 0 actual base earnings, NEVER contract salary!
      bActualPayroll += actualNetSalary;
      bTotalHours += actualHours;

      employeesBreakdown.push({
        id: emp.id,
        name: emp.name || emp.fullName || 'موظف',
        code: emp.employeeCode || emp.code || '',
        jobTitle: emp.jobTitle || emp.role || 'موظف',
        hours: actualHours,
        hourlyRate: sum?.hourlyRate || sum?.rate || rates.hourlyRate || 0,
        monthlySalary: monthlyContractual,
        contractSalary: monthlyContractual,
        baseEarnings: actualBaseEarnings,
        overtimeHours: actualOtHours,
        overtimeEarnings: actualOtEarnings,
        totalAllowances: actualAllowances,
        totalBonus: actualBonus,
        totalDeduction: actualDeductions,
        netSalary: actualNetSalary,
        hasActualWork,
        isRoaming: !isAssigned && hasActualWork,
        calculationStatus: hasActualWork ? 'فعلي من واقع البصمة' : (hasAnyActivity ? 'بدلات/تسويات مسجلة' : 'لم تسجل ساعات عمل')
      });
    });

    // كلفة الرواتب في تقارير الأرباح والخسائر والقوائم المالية هي حصرياً الرواتب الفعلية المستحقة
    const bPayroll = bActualPayroll;
    const bSafePayroll = Math.max(0, bPayroll);
    const bSafeExpenses = Math.max(0, bTotalExpenses);
    const bTotalCosts = bSafePayroll + bSafeExpenses;
    const bNetProfit = bGrossRevenue - bTotalCosts;
    const bMargin = bGrossRevenue > 0
      ? ((bNetProfit / bGrossRevenue) * 100)
      : (bNetProfit < 0 ? -100 : 0);
    const bPayrollRatio = bGrossRevenue > 0 ? ((bSafePayroll / bGrossRevenue) * 100) : 0;
    const bPayrollMode = bActualPayroll > 0 ? 'actual' : (bTotalHours > 0 ? 'actual' : 'none');
    const bSalesPerEmployee = employeesBreakdown.length > 0 ? Math.round(bTotalSales / employeesBreakdown.length) : 0;

    return {
      branchId: bId,
      branchName: bName,
      branchCode: bCode,
      sales: bTotalSales,
      cashSales: bCash,
      visaSales: bVisa,
      walletSales: bWallet,
      instapaySales: bInstapay,
      deliverySales: bDelivery,
      creditSales: bCredit,
      receiptsCount: bReceiptsCount,
      otherIncome: bOtherIncome,
      grossRevenue: bGrossRevenue,
      operatingExpenses: bSafeExpenses,
      payroll: bSafePayroll,
      actualPayroll: bActualPayroll,
      contractualPayroll: 0,
      payrollMode: bPayrollMode,
      employeesCount: employeesBreakdown.length,
      totalHours: bTotalHours,
      salesPerEmployee: bSalesPerEmployee,
      employeesBreakdown,
      totalCosts: bTotalCosts,
      netProfit: bNetProfit,
      profitMargin: parseFloat(bMargin.toFixed(1)),
      payrollRatio: parseFloat(bPayrollRatio.toFixed(1)),
      status: bNetProfit >= 0 ? (bMargin >= 15 ? 'healthy' : 'moderate') : 'loss'
    };
  }).sort((a, b) => b.netProfit - a.netProfit);

  // ── 6. تجميع كلفة الرواتب ومسير الأجور للقوائم المالية (Payroll Consolidation) ──
  let totalBaseEarnings = 0;
  let totalOvertimeEarnings = 0;
  let totalAllowances = 0;
  let totalGrossPayroll = 0;
  let totalNetPayroll = 0;
  let totalHoursWorked = 0;
  let empBonusesSum = 0;
  let empDeductionsSum = 0;

  if (isSingleBranch) {
    const selectedBm = branchBenchmarks.find((b) => isBranchMatch(b.branchId, filterBranchId) || isBranchMatch(b.branchCode, filterBranchId));
    if (selectedBm) {
      totalNetPayroll = selectedBm.payroll;
      totalHoursWorked = selectedBm.totalHours;
      selectedBm.employeesBreakdown.forEach((e) => {
        totalBaseEarnings += (e.baseEarnings || 0);
        totalOvertimeEarnings += (e.overtimeEarnings || 0);
        totalAllowances += (e.totalAllowances || 0);
        empBonusesSum += (e.totalBonus || 0);
        empDeductionsSum += (e.totalDeduction || 0);
      });
      totalGrossPayroll = totalBaseEarnings + totalOvertimeEarnings + totalAllowances;
    }
  } else {
    branchBenchmarks.forEach((b) => {
      totalNetPayroll += b.payroll;
      totalHoursWorked += b.totalHours;
      b.employeesBreakdown.forEach((e) => {
        totalBaseEarnings += (e.baseEarnings || 0);
        totalOvertimeEarnings += (e.overtimeEarnings || 0);
        totalAllowances += (e.totalAllowances || 0);
        empBonusesSum += (e.totalBonus || 0);
        empDeductionsSum += (e.totalDeduction || 0);
      });
    });
    totalGrossPayroll = totalBaseEarnings + totalOvertimeEarnings + totalAllowances;
  }

  const totalBonuses = empBonusesSum > 0 ? empBonusesSum : rawBonusSum;
  const totalDeductions = totalHoursWorked > 0 ? (empDeductionsSum > 0 ? empDeductionsSum : rawDeductionSum) : rawDeductionSum;

  // ── 7. الحسابات الصافية وهوامش الربحية (Net Profit & Margins) ──
  const safePayroll = Math.max(0, totalNetPayroll);
  const safeOperatingExpenses = Math.max(0, totalOperatingExpenses);
  const totalOperatingCosts = safePayroll + safeOperatingExpenses;

  // صافي الربح التشغيلي = مجمل الإيرادات - إجمالي التكاليف
  const netProfit = totalGrossRevenues - totalOperatingCosts;
  const profitMargin = totalGrossRevenues > 0
    ? ((netProfit / totalGrossRevenues) * 100)
    : (netProfit < 0 ? -100 : 0);
  const payrollRatio = totalGrossRevenues > 0 ? ((safePayroll / totalGrossRevenues) * 100) : 0;
  const expensesRatio = totalGrossRevenues > 0 ? ((safeOperatingExpenses / totalGrossRevenues) * 100) : 0;

  // ── 8. تقييم السلامة المالية والمؤشرات التنبيهية ──
  const healthAlerts = [];
  if (totalGrossRevenues > 0 && payrollRatio > 25) {
    healthAlerts.push({
      type: 'warning',
      title: 'ارتفاع نسبة الرواتب عن المعدل الطبيعي',
      message: `تمثل الرواتب حالياً ${payrollRatio.toFixed(1)}% من إجمالي المبيعات، في حين يوصى بألا تتجاوز 18-20% في الصيدليات.`
    });
  }

  const lossBranches = branchBenchmarks.filter((b) => b.netProfit < 0 && b.grossRevenue > 0);
  if (lossBranches.length > 0) {
    healthAlerts.push({
      type: 'danger',
      title: `وجود ${lossBranches.length} فرع يحقق صافي عجز مالي`,
      message: `الفروع (${lossBranches.map((b) => b.branchName).join('، ')}) تتجاوز تكاليف تشغيلها ورواتبها إجمالي مبيعاتها خلال هذه الفترة.`
    });
  }

  if (totalGrossRevenues > 0 && profitMargin >= 15) {
    healthAlerts.push({
      type: 'success',
      title: 'مؤشر أداء مالي ممتاز وفائض ربحي متزن',
      message: `المؤسسة تحقق هامش ربح صافي قدره ${profitMargin.toFixed(1)}% مع توازن إيجابي بين الإيرادات والمصروفات.`
    });
  }

  return {
    periodLabel,
    startDate,
    endDate,
    isSingleBranch,
    singleBranchName,
    filterBranchId,

    // Revenues
    totalBranchSales,
    totalCashSales,
    totalVisaSales,
    totalWalletSales,
    totalInstapaySales,
    totalDeliverySales,
    totalCreditSales,
    totalReceiptsCount,
    totalOtherIncome,
    totalGrossRevenues,

    // Expenses
    totalOperatingExpenses,
    expensesByCategory,

    // Payroll
    totalBaseEarnings,
    totalOvertimeEarnings,
    totalAllowances,
    totalGrossPayroll,
    totalNetPayroll,
    totalHoursWorked,

    // Adjustments
    totalBonuses,
    totalDeductions,

    // Loans
    totalLoansDisbursed,
    totalLoansRepaid,

    // Profit & Margins
    totalOperatingCosts,
    netProfit,
    profitMargin: parseFloat(profitMargin.toFixed(1)),
    payrollRatio: parseFloat(payrollRatio.toFixed(1)),
    expensesRatio: parseFloat(expensesRatio.toFixed(1)),

    // Benchmarks & Alerts
    branchBenchmarks,
    healthAlerts,
    filteredSales,
    filteredExpenses
  };
}

/**
 * تصدير ملف إكسل رسمي متعدد الأوراق لقائمة الدخل والتقارير المالية
 */
export async function exportComprehensiveFinancialToExcel({
  reportData,
  showToast
}) {
  try {
    const ExcelJS = await loadExcelJS(showToast);
    if (!ExcelJS) throw new Error('تعذر تحميل مكتبة ExcelJS');

    const wb = new ExcelJS.Workbook();
    wb.creator = 'منظومة إدارة الموارد البشرية والمالية';
    wb.created = new Date();

    const {
      periodLabel,
      totalBranchSales,
      totalCashSales,
      totalVisaSales,
      totalWalletSales,
      totalInstapaySales,
      totalDeliverySales,
      totalCreditSales,
      totalOtherIncome,
      totalGrossRevenues,
      totalNetPayroll,
      totalOperatingExpenses,
      totalOperatingCosts,
      netProfit,
      profitMargin,
      payrollRatio,
      expensesByCategory,
      branchBenchmarks
    } = reportData;

    // ── ورقة 1: قائمة الدخل والأرباح والخسائر (P&L Income Statement) ──
    const ws1 = wb.addWorksheet('قائمة الدخل والأرباح', {
      views: [{ rightToLeft: true }]
    });

    // Title
    ws1.mergeCells('A1:D1');
    const title = ws1.getCell('A1');
    title.value = `تقرير قائمة الدخل والأرباح والخسائر الشاملة — ${periodLabel}`;
    title.font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    ws1.getRow(1).height = 32;

    const headers1 = ['البيان المحاسبي', 'القيمة الجزئية (ج.م)', 'القيمة الإجمالية (ج.م)', 'النسبة المئوية %'];
    const hRow1 = ws1.addRow(headers1);
    hRow1.height = 24;
    hRow1.eachCell((cell) => {
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF134E4A' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    const addSection = (titleText) => {
      const r = ws1.addRow([titleText, '', '', '']);
      r.height = 22;
      r.eachCell((cell) => {
        cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
      });
    };

    const addRow = (label, partial, total, pct = '', isBold = false) => {
      const r = ws1.addRow([label, partial !== '' ? partial : '', total !== '' ? total : '', pct]);
      r.height = 20;
      r.eachCell((cell, colIdx) => {
        cell.font = { name: 'Arial', size: 10.5, bold: isBold };
        cell.alignment = { horizontal: colIdx === 1 ? 'right' : 'center', vertical: 'middle' };
        if ([2, 3].includes(colIdx) && typeof cell.value === 'number') {
          cell.numFmt = '#,##0.00';
        }
      });
      return r;
    };

    // Section 1: Revenues
    addSection('1. إجمالي الإيرادات والمبيعات (Revenues)');
    addRow('مبيعات نقدية (كاش)', totalCashSales, '');
    addRow('مبيعات فيزا وبطاقات بنكية', totalVisaSales, '');
    addRow('مبيعات محفظة إلكترونية (فودافون كاش ومحافظ)', totalWalletSales, '');
    addRow('مبيعات إنستاباي وتحويلات IPN', totalInstapaySales, '');
    addRow('مبيعات دليفري وتوصيل', totalDeliverySales, '');
    addRow('مبيعات آجل وشركات', totalCreditSales, '');
    addRow('إجمالي مبيعات الفروع والصيدليات', '', totalBranchSales, '100%', true);
    addRow('إيرادات تشغيلية أخرى متفرقة', '', totalOtherIncome, '');
    const revRow = addRow('صافي مجمل الإيرادات (Gross Revenue)', '', totalGrossRevenues, '100%', true);
    revRow.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };

    // Section 2: Operating Costs & Payroll
    addSection('2. تكاليف الأجور والتشغيل (Operating Costs)');
    addRow('مسير صافي أجور ورواتب الموظفين', '', totalNetPayroll, `${payrollRatio}%`, true);
    addRow('المصروفات التشغيلية والنثرية', '', totalOperatingExpenses, '', true);
    expensesByCategory.forEach((cat) => {
      addRow(`  • ${cat.category}`, cat.amount, '', `${cat.percentage}%`);
    });
    const costRow = addRow('إجمالي التكاليف والمصروفات (Total Costs)', '', totalOperatingCosts, '', true);
    costRow.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };

    // Section 3: Net Profit
    addSection('3. صافي الأرباح التشغيلية (Net Profit)');
    const profitRow = addRow(
      netProfit >= 0 ? '🏆 صافي الربح الفعلي (Net Profit)' : '⚠️ صافي العجز والخسارة (Net Loss)',
      '',
      netProfit,
      `${profitMargin}%`,
      true
    );
    profitRow.height = 26;
    profitRow.getCell(3).font = { name: 'Arial', bold: true, size: 13, color: { argb: netProfit >= 0 ? 'FF15803D' : 'FFDC2626' } };
    profitRow.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: netProfit >= 0 ? 'FFBBF7D0' : 'FFFECACA' } };

    ws1.columns = [{ width: 34 }, { width: 22 }, { width: 22 }, { width: 16 }];

    // ── ورقة 2: مقارنة الأداء المالي بين الفروع (Branch Benchmark) ──
    const ws2 = wb.addWorksheet('المقارنة المالية بين الفروع', {
      views: [{ rightToLeft: true }]
    });

    ws2.mergeCells('A1:K1');
    const t2 = ws2.getCell('A1');
    t2.value = `تقرير المقارنة المالية والأرباح بين الصيدليات — ${periodLabel}`;
    t2.font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    t2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    t2.alignment = { horizontal: 'center', vertical: 'middle' };
    ws2.getRow(1).height = 32;

    const headers2 = ['الترتيب', 'الفرع', 'عدد الموظفين', 'ساعات العمل الفعلية', 'المبيعات (ج.م)', 'مسير الرواتب الفعلية (ج.م)', 'طريقة الاحتساب', 'المصروفات (ج.م)', 'إجمالي التكاليف', 'صافي الربح (ج.م)', 'هامش الربح %'];
    const hRow2 = ws2.addRow(headers2);
    hRow2.height = 24;
    hRow2.eachCell((cell) => {
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    branchBenchmarks.forEach((b, idx) => {
      const modeLabel = b.payrollMode === 'actual' ? 'فعلي بالبصمة' : 'لا توجد ساعات مسجلة';
      const r = ws2.addRow([
        idx + 1,
        b.branchName,
        b.employeesCount || 0,
        b.totalHours || 0,
        b.grossRevenue,
        b.payroll,
        modeLabel,
        b.operatingExpenses,
        b.totalCosts,
        b.netProfit,
        `${b.profitMargin}%`
      ]);
      r.height = 20;
      r.eachCell((cell, cIdx) => {
        cell.alignment = { horizontal: cIdx === 2 ? 'right' : 'center', vertical: 'middle' };
        if ([5, 6, 8, 9, 10].includes(cIdx)) {
          cell.numFmt = '#,##0.00';
        }
        if (cIdx === 10 || cIdx === 11) {
          cell.font = { bold: true, color: { argb: b.netProfit >= 0 ? 'FF15803D' : 'FFDC2626' } };
        }
      });
    });

    ws2.columns = [{ width: 8 }, { width: 24 }, { width: 14 }, { width: 14 }, { width: 20 }, { width: 20 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 20 }, { width: 16 }];

    // ── ورقة 3: تفاصيل مسير رواتب الموظفين بالفروع ──
    const ws3 = wb.addWorksheet('تفاصيل رواتب الموظفين بالفروع', {
      views: [{ rightToLeft: true }]
    });

    ws3.mergeCells('A1:M1');
    const t3 = ws3.getCell('A1');
    t3.value = `تفصيل مسير الرواتب الفعلية ومستحقات الموظفين بالصيدليات — ${periodLabel}`;
    t3.font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    t3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
    t3.alignment = { horizontal: 'center', vertical: 'middle' };
    ws3.getRow(1).height = 32;

    const headers3 = [
      'الفرع',
      'كود الموظف',
      'اسم الموظف',
      'الوظيفة',
      'ساعات العمل الفعلية',
      'أجر الساعة',
      'الأساسي الفعلي',
      'الإضافي',
      'البدلات والمكافآت',
      'الاستقطاعات',
      'صافي الراتب الفعلي (ج.م)',
      'الراتب بالعقد (للمقارنة)',
      'طريقة الاحتساب'
    ];
    const hRow3 = ws3.addRow(headers3);
    hRow3.height = 24;
    hRow3.eachCell((cell) => {
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    branchBenchmarks.forEach((b) => {
      if (Array.isArray(b.employeesBreakdown) && b.employeesBreakdown.length > 0) {
        b.employeesBreakdown.forEach((emp) => {
          const statusText = emp.hasActualWork ? 'فعلي من واقع البصمة' : (emp.isRoaming ? 'مناوبة فرع آخر' : 'لم تسجل ساعات عمل');
          const row = ws3.addRow([
            b.branchName,
            emp.code || '—',
            emp.name,
            emp.jobTitle || '—',
            emp.hours || 0,
            emp.hourlyRate || 0,
            emp.baseEarnings || 0,
            emp.overtimeEarnings || 0,
            (emp.totalAllowances || 0) + (emp.totalBonus || 0),
            emp.totalDeduction || 0,
            emp.netSalary || 0,
            emp.contractSalary || emp.monthlySalary || 0,
            statusText
          ]);
          row.height = 20;
          row.eachCell((cell, cIdx) => {
            cell.alignment = { horizontal: [1, 3, 4].includes(cIdx) ? 'right' : 'center', vertical: 'middle' };
            if ([6, 7, 8, 9, 10, 11, 12].includes(cIdx)) {
              cell.numFmt = '#,##0.00';
            }
            if (cIdx === 11) {
              cell.font = { bold: true, color: { argb: 'FF0F766E' } };
            }
          });
        });
      }
    });

    ws3.columns = [
      { width: 22 },
      { width: 14 },
      { width: 26 },
      { width: 18 },
      { width: 16 },
      { width: 14 },
      { width: 16 },
      { width: 16 },
      { width: 18 },
      { width: 16 },
      { width: 22 },
      { width: 20 },
      { width: 24 }
    ];

    // Download File
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `التقرير-المالي-الشامل-وصافي-الأرباح-${periodLabel.replace(/\s+/g, '-')}.xlsx`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.URL.revokeObjectURL(url);

    if (showToast) showToast('تم تنزيل كشف التقرير المالي بصيغة Excel بنجاح ✅');
  } catch (err) {
    console.error('Excel Export Error:', err);
    if (showToast) showToast(`فشل تصدير ملف الإكسل: ${err.message || ''}`, 'error');
  }
}
