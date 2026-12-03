/**
 * loansDirectoryViewModel.js
 * طبقة العرض والتحليل المحاسبي النقية لدليل السلف التنفيذي:
 * - التصنيف الثلاثي الدقيق (سلفة شهرية / سلفة مقسطة / أدوية آجل)
 * - إخفاء الموظفين ذوي المديونية الصفرية أو المؤرشفة بالكامل عن الدليل النشط
 * - فصل الأرصدة وحساب الإحصائيات العليا وقوائم البطاقات المستقلة والأرشيف
 */

import {
  normalizeLoanSchedule,
  isCycleFrozen,
  isAutoPayrollPayment
} from './loansEngine.js';
import { isEmployeeActive } from './formatters.js';

function round2(n) {
  return Math.round((parseFloat(n) || 0) * 100) / 100;
}

/**
 * تصنيف أي سجل سلفة أو دواء آجل إلى إحدى الفئات الثلاث الحاكمة:
 * 'monthly' | 'installment' | 'meds'
 */
export function classifyLoanBucket(loan) {
  if (!loan || typeof loan !== 'object') return 'monthly';
  const type = String(loan.type || '').trim().toLowerCase();
  if (type === 'meds' || type === 'credit_medicine' || type === 'medication') {
    return 'meds';
  }
  const loanType = String(loan.loanType || '').trim().toLowerCase();
  const monthsCount = parseInt(loan.monthsCount || loan.installmentsCount || loan.installmentMonths, 10) || 1;
  if (
    loanType === 'installment' ||
    loanType === 'installments' ||
    loan.isInstallment === true ||
    monthsCount > 1 ||
    (Array.isArray(loan.installmentSchedule) && loan.installmentSchedule.length > 1)
  ) {
    return 'installment';
  }
  return 'monthly';
}

/**
 * احتساب كافة مؤشرات السلفة/الدواء الآجل مع احترام الإيصالات المرتدة في deferralsLog والمعرّفات المحذوفة.
 */
export function computeLoanItemMetrics(loan, orgSettings = {}, options = {}) {
  if (!loan || typeof loan !== 'object') {
    return {
      total: 0,
      paid: 0,
      remaining: 0,
      bucket: 'monthly',
      isInstallment: false,
      nextDueMonth: null,
      dueMonth: null,
      monthsCount: 1,
      paidInstallmentsCount: 0,
      monthlyDeduction: 0,
      isSettled: true,
      isArchived: false,
      schedule: [],
      nextInstallmentNumber: 1,
      deferralsLog: [],
      lastDeferral: null,
      hasDeferrableEntry: false,
      filteredHistory: []
    };
  }

  const deletedSet = options.deletedIds instanceof Set
    ? options.deletedIds
    : new Set((Array.isArray(options.deletedIds) ? options.deletedIds : []).map(String));

  const deferrals = Array.isArray(loan.deferralsLog) ? loan.deferralsLog : [];
  const revertedSet = new Set(
    deferrals.map((d) => d?.revertedAutoPaymentId).filter(Boolean).map(String)
  );
  const rawHistory = (Array.isArray(loan.paymentsHistory) && loan.paymentsHistory.length > 0)
    ? loan.paymentsHistory
    : (loan.payments || loan.paidHistory || []);
  const filteredHistory = rawHistory.filter(
    (p) => p && (!p.id || (!revertedSet.has(String(p.id)) && !deletedSet.has(String(p.id))))
  );

  const loanForNorm = deletedSet.size > 0
    ? { ...loan, paymentsHistory: filteredHistory }
    : loan;

  const norm = normalizeLoanSchedule(loanForNorm, orgSettings);
  const schedule = Array.isArray(norm.schedule) ? norm.schedule : [];

  const total = round2(parseFloat(loan.totalAmount ?? loan.amount) || 0);
  const paid = total > 0 ? Math.min(total, round2(norm.totalPaid || 0)) : round2(norm.totalPaid || 0);
  const remaining = Math.max(0, round2(total - paid));

  const bucket = classifyLoanBucket(loan);
  const loanType = String(loan.loanType || '').trim().toLowerCase();
  const monthsCount = Math.max(
    1,
    schedule.length || parseInt(loan.monthsCount || loan.installmentsCount || loan.installmentMonths, 10) || 1
  );
  const isInstallment = bucket === 'installment' || (
    bucket === 'meds' && (
      loanType === 'installment' ||
      loanType === 'installments' ||
      loan.isInstallment === true ||
      monthsCount > 1
    )
  );

  const paidInstallmentsCount = schedule.filter(
    (e) => e.status === 'paid' || ((parseFloat(e.amount) || 0) - (parseFloat(e.paidAmount) || 0)) <= 0.005
  ).length;

  const nextUnpaidEntry = schedule.find(
    (e) => e.status !== 'paid' && ((parseFloat(e.amount) || 0) - (parseFloat(e.paidAmount) || 0)) > 0.005
  ) || schedule[schedule.length - 1] || null;

  const nextDueMonth = nextUnpaidEntry?.dueMonth || norm.dueMonth || loan.dueMonth || loan.firstInstallmentMonth || loan.startMonth || null;
  const monthlyDeduction = isInstallment
    ? round2(parseFloat(loan.monthlyDeduction || loan.installmentAmount) || nextUnpaidEntry?.amount || (total / monthsCount))
    : total;

  const isSettled = total > 0 ? remaining <= 0.01 : true;
  const isArchived = Boolean(loan.adminArchivedFromList);
  const lastDeferral = deferrals.length > 0 ? deferrals[deferrals.length - 1] : null;

  const hasDeferrableEntry = schedule.some((e) => {
    if (!e?.dueMonth || isCycleFrozen(e.dueMonth, orgSettings)) return false;
    if (e.status !== 'paid') return true;
    return filteredHistory.some((p) => isAutoPayrollPayment(p, e.dueMonth, orgSettings));
  });

  return {
    total,
    paid,
    remaining,
    bucket,
    isInstallment,
    nextDueMonth,
    dueMonth: norm.dueMonth || nextDueMonth,
    monthsCount,
    paidInstallmentsCount,
    monthlyDeduction,
    isSettled,
    isArchived,
    schedule,
    nextInstallmentNumber: nextUnpaidEntry?.installmentNumber || 1,
    deferralsLog: deferrals,
    lastDeferral,
    hasDeferrableEntry,
    filteredHistory
  };
}

/**
 * تفكيك مديونيات موظف واحد إلى الفئات الثلاث وفصل السجلات النشطة عن المؤرشفة.
 */
export function buildEmployeeLoansBreakdown(empLoans = [], orgSettings = {}, options = {}) {
  const validLoans = Array.isArray(empLoans) ? empLoans.filter(Boolean) : [];
  const activeListLoans = [];
  const archivedListLoans = [];

  for (const loan of validLoans) {
    if (loan.adminArchivedFromList) {
      archivedListLoans.push(loan);
    } else {
      activeListLoans.push(loan);
    }
  }

  const buckets = {
    monthly: { count: 0, total: 0, paid: 0, remaining: 0, items: [] },
    installment: { count: 0, total: 0, paid: 0, remaining: 0, monthlyInstallmentSum: 0, nextDueMonth: null, items: [] },
    meds: { count: 0, total: 0, paid: 0, remaining: 0, installmentCount: 0, monthlyCount: 0, items: [] }
  };

  let totalDebt = 0;
  let totalPaid = 0;
  let totalRemaining = 0;
  let earliestActiveInstMonth = null;
  let earliestAnyInstMonth = null;

  for (const loan of activeListLoans) {
    const metrics = computeLoanItemMetrics(loan, orgSettings, options);
    const enriched = { ...loan, _metrics: metrics };
    const b = buckets[metrics.bucket];

    b.count += 1;
    b.total = round2(b.total + metrics.total);
    b.paid = round2(b.paid + metrics.paid);
    b.remaining = round2(b.remaining + metrics.remaining);
    b.items.push(enriched);

    if (metrics.bucket === 'installment') {
      if (!metrics.isSettled) {
        b.monthlyInstallmentSum = round2(b.monthlyInstallmentSum + metrics.monthlyDeduction);
        if (metrics.nextDueMonth && (!earliestActiveInstMonth || metrics.nextDueMonth < earliestActiveInstMonth)) {
          earliestActiveInstMonth = metrics.nextDueMonth;
        }
      }
      if (metrics.nextDueMonth && (!earliestAnyInstMonth || metrics.nextDueMonth < earliestAnyInstMonth)) {
        earliestAnyInstMonth = metrics.nextDueMonth;
      }
    } else if (metrics.bucket === 'meds') {
      if (metrics.isInstallment) b.installmentCount += 1;
      else b.monthlyCount += 1;
    }

    totalDebt = round2(totalDebt + metrics.total);
    totalPaid = round2(totalPaid + metrics.paid);
    totalRemaining = round2(totalRemaining + metrics.remaining);
  }

  buckets.installment.nextDueMonth = earliestActiveInstMonth || earliestAnyInstMonth || null;

  let archivedTotalDebt = 0;
  let archivedTotalPaid = 0;
  const enrichedArchivedLoans = archivedListLoans.map((loan) => {
    const metrics = computeLoanItemMetrics(loan, orgSettings, options);
    archivedTotalDebt = round2(archivedTotalDebt + metrics.total);
    archivedTotalPaid = round2(archivedTotalPaid + metrics.paid);
    return { ...loan, _metrics: metrics };
  });

  const activeBucketTypesCount = [buckets.monthly, buckets.installment, buckets.meds]
    .filter((b) => b.count > 0).length;

  let statusCategory = 'none';
  if (activeListLoans.length > 0) {
    if (totalRemaining <= 0.01) statusCategory = 'paid';
    else if (totalPaid > 0.005) statusCategory = 'partial';
    else statusCategory = 'unpaid';
  }

  return {
    monthly: buckets.monthly,
    installment: buckets.installment,
    meds: buckets.meds,
    totalDebt,
    totalPaid,
    totalRemaining,
    activeCount: activeListLoans.length,
    archivedCount: archivedListLoans.length,
    hasMultipleTypes: activeBucketTypesCount >= 2,
    isFullySettledAndArchivable: activeListLoans.length > 0 && totalRemaining <= 0.01,
    statusCategory,
    activeListLoans: [
      ...buckets.monthly.items,
      ...buckets.installment.items,
      ...buckets.meds.items
    ],
    archivedListLoans: enrichedArchivedLoans,
    archivedTotalDebt,
    archivedTotalPaid
  };
}

function matchesEmployeeFilters(emp, branchIdFilter, searchLower) {
  if (!emp) return false;
  if (branchIdFilter && String(emp.branchId || '') !== String(branchIdFilter)) return false;
  if (searchLower) {
    const nameMatch = emp.name?.toLowerCase().includes(searchLower);
    const nicknameMatch = emp.nickname?.toLowerCase().includes(searchLower);
    const codeMatch = String(emp.code || '').toLowerCase().includes(searchLower);
    if (!nameMatch && !nicknameMatch && !codeMatch) return false;
  }
  return true;
}

function matchesEmployeeStatusFilter(breakdown, filterStatus) {
  if (!filterStatus || filterStatus === 'all') return true;
  if (filterStatus === 'active') return breakdown.totalRemaining > 0.01;
  if (filterStatus === 'partial') return breakdown.totalRemaining > 0.01 && breakdown.totalPaid > 0.005;
  if (filterStatus === 'unpaid') return breakdown.totalRemaining > 0.01 && breakdown.totalPaid <= 0.005;
  if (filterStatus === 'installment') return breakdown.installment.count > 0;
  if (filterStatus === 'monthly') return breakdown.monthly.count > 0;
  if (filterStatus === 'meds') return breakdown.meds.count > 0;
  if (filterStatus === 'paid') return breakdown.activeCount > 0 && breakdown.totalRemaining <= 0.01;
  return true;
}

function matchesCardStatusFilter(metrics, filterStatus) {
  if (!filterStatus || filterStatus === 'all') return true;
  if (filterStatus === 'active') return metrics.remaining > 0.01;
  if (filterStatus === 'partial') return metrics.remaining > 0.01 && metrics.paid > 0.005;
  if (filterStatus === 'unpaid') return metrics.remaining > 0.01 && metrics.paid <= 0.005;
  if (filterStatus === 'paid') return metrics.remaining <= 0.01;
  if (filterStatus === 'installment') return metrics.bucket === 'installment' || metrics.isInstallment;
  if (filterStatus === 'monthly') return metrics.bucket === 'monthly';
  if (filterStatus === 'meds') return metrics.bucket === 'meds';
  return true;
}

/**
 * بناء الدليل التنفيذي الكامل للسلف والأدوية الآجل:
 * - يخفي الموظفين ذوي المديونية الصفرية أو المؤرشفة بالكامل من visibleEmployees
 * - يبني لوحات الفئات الثلاث (monthlyCards / installmentCards / medsCards)
 * - يحسب bucketStats و statusFilterCounts و archivedEmployees
 */
export function buildExecutiveLoansDirectory({
  employees = [],
  loansList = [],
  branches = [],
  filterBranch = '',
  filterStatus = 'all',
  searchQuery = '',
  orgSettings = {},
  deletedIds = []
} = {}) {
  const safeEmployees = Array.isArray(employees) ? employees.filter(Boolean) : [];
  const safeLoans = Array.isArray(loansList) ? loansList.filter(Boolean) : [];
  const safeBranches = Array.isArray(branches) ? branches.filter(Boolean) : [];

  const branchNameById = new Map(safeBranches.map((b) => [String(b.id), b.name || '']));
  const loansByEmp = new Map();
  for (const l of safeLoans) {
    if (!l.employeeId) continue;
    const empKey = String(l.employeeId);
    if (!loansByEmp.has(empKey)) loansByEmp.set(empKey, []);
    loansByEmp.get(empKey).push(l);
  }

  // Merge registered employees with any employee stubs referenced only by loan records
  const candidateEmployees = [...safeEmployees];
  const seenEmpIds = new Set(safeEmployees.map((e) => String(e.id)));
  for (const [empKey, empLoans] of loansByEmp.entries()) {
    if (!seenEmpIds.has(empKey) && empLoans.length > 0) {
      const sample = empLoans[0];
      candidateEmployees.push({
        id: sample.employeeId,
        name: sample.employeeName || 'موظف',
        code: sample.employeeCode || '',
        branchId: sample.branchId || ''
      });
      seenEmpIds.add(empKey);
    }
  }

  const searchLower = String(searchQuery || '').trim().toLowerCase();
  const deletedSet = deletedIds instanceof Set
    ? deletedIds
    : new Set((Array.isArray(deletedIds) ? deletedIds : []).map(String));

  const statusFilterCounts = {
    all: 0,
    active: 0,
    partial: 0,
    unpaid: 0,
    installment: 0,
    monthly: 0,
    meds: 0,
    paid: 0
  };

  const visibleEmployees = [];
  const archivedEmployees = [];
  const monthlyCards = [];
  const installmentCards = [];
  const medsCards = [];

  for (const emp of candidateEmployees) {
    const empKey = String(emp.id);
    const empLoans = loansByEmp.get(empKey) || [];
    if (empLoans.length === 0) continue; // Zero-loan employee is always hidden from directory

    const empBranchId = emp.branchId || empLoans[0]?.branchId || '';
    const empForFilter = empBranchId === emp.branchId ? emp : { ...emp, branchId: empBranchId };
    if (!matchesEmployeeFilters(empForFilter, filterBranch, searchLower)) continue;

    const branchName = branchNameById.get(String(empBranchId)) || 'المركز الرئيسي';
    const breakdown = buildEmployeeLoansBreakdown(empLoans, orgSettings, { deletedIds: deletedSet });

    // Archive directory (employees who have at least 1 archived settled loan)
    if (breakdown.archivedListLoans.length > 0) {
      archivedEmployees.push({
        ...emp,
        branchId: empBranchId,
        employee: emp,
        branchName,
        breakdown,
        archivedLoans: breakdown.archivedListLoans,
        archivedCount: breakdown.archivedListLoans.length,
        archivedTotalDebt: breakdown.archivedTotalDebt,
        archivedTotalPaid: breakdown.archivedTotalPaid
      });
    }

    // Active executive directory excludes employees with 0 unarchived loans
    if (breakdown.activeCount === 0) continue;
    if (!isEmployeeActive(emp) && breakdown.totalRemaining <= 0.01) continue;

    statusFilterCounts.all += 1;
    if (breakdown.totalRemaining > 0.01) statusFilterCounts.active += 1;
    if (breakdown.totalRemaining > 0.01 && breakdown.totalPaid > 0.005) statusFilterCounts.partial += 1;
    if (breakdown.totalRemaining > 0.01 && breakdown.totalPaid <= 0.005) statusFilterCounts.unpaid += 1;
    if (breakdown.installment.count > 0) statusFilterCounts.installment += 1;
    if (breakdown.monthly.count > 0) statusFilterCounts.monthly += 1;
    if (breakdown.meds.count > 0) statusFilterCounts.meds += 1;
    if (breakdown.totalRemaining <= 0.01) statusFilterCounts.paid += 1;

    if (matchesEmployeeStatusFilter(breakdown, filterStatus)) {
      visibleEmployees.push({
        ...emp,
        branchId: empBranchId,
        employee: emp,
        branchName,
        breakdown
      });
    }

    // Populate the 3 dedicated card boards from unarchived loans
    for (const item of breakdown.monthly.items) {
      if (matchesCardStatusFilter(item._metrics, filterStatus)) {
        monthlyCards.push({
          ...item,
          employee: emp,
          employeeName: item.employeeName || emp.name || 'موظف',
          employeeCode: item.employeeCode || emp.code || '',
          branchName
        });
      }
    }
    for (const item of breakdown.installment.items) {
      if (matchesCardStatusFilter(item._metrics, filterStatus)) {
        installmentCards.push({
          ...item,
          employee: emp,
          employeeName: item.employeeName || emp.name || 'موظف',
          employeeCode: item.employeeCode || emp.code || '',
          branchName
        });
      }
    }
    for (const item of breakdown.meds.items) {
      if (matchesCardStatusFilter(item._metrics, filterStatus)) {
        medsCards.push({
          ...item,
          employee: emp,
          employeeName: item.employeeName || emp.name || 'موظف',
          employeeCode: item.employeeCode || emp.code || '',
          branchName
        });
      }
    }
  }

  // Sort visibleEmployees so unsettled debt comes first, then by remaining amount descending
  visibleEmployees.sort((a, b) => {
    const remDiff = (b.breakdown?.totalRemaining || 0) - (a.breakdown?.totalRemaining || 0);
    if (Math.abs(remDiff) > 0.01) return remDiff;
    return (b.breakdown?.totalDebt || 0) - (a.breakdown?.totalDebt || 0);
  });

  // Top KPI bucketStats across ALL non-archived loans
  const bucketStats = {
    monthly: { count: 0, total: 0, paid: 0, remaining: 0 },
    installment: { count: 0, total: 0, paid: 0, remaining: 0, monthlyInstallmentSum: 0 },
    meds: { count: 0, total: 0, paid: 0, remaining: 0, installmentCount: 0, monthlyCount: 0 },
    overall: { count: 0, total: 0, paid: 0, remaining: 0 }
  };

  for (const loan of safeLoans) {
    if (loan.adminArchivedFromList) continue;
    const m = computeLoanItemMetrics(loan, orgSettings, { deletedIds: deletedSet });
    const b = bucketStats[m.bucket];
    b.count += 1;
    b.total = round2(b.total + m.total);
    b.paid = round2(b.paid + m.paid);
    b.remaining = round2(b.remaining + m.remaining);

    if (m.bucket === 'installment' && !m.isSettled) {
      b.monthlyInstallmentSum = round2(b.monthlyInstallmentSum + m.monthlyDeduction);
    } else if (m.bucket === 'meds') {
      if (m.isInstallment) b.installmentCount += 1;
      else b.monthlyCount += 1;
    }

    bucketStats.overall.count += 1;
    bucketStats.overall.total = round2(bucketStats.overall.total + m.total);
    bucketStats.overall.paid = round2(bucketStats.overall.paid + m.paid);
    bucketStats.overall.remaining = round2(bucketStats.overall.remaining + m.remaining);
  }

  return {
    visibleEmployees,
    archivedEmployees,
    monthlyCards,
    installmentCards,
    medsCards,
    bucketStats,
    statusFilterCounts
  };
}
