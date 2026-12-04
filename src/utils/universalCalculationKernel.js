/**
 * universalCalculationKernel.js
 * 🏛️ النواة الحسابية الموحدة السيادية لمنظومة PharmaSystem HR (Universal Calculation Kernel - SSOT)
 * 
 * المرجع المركزي والمستودع الموحد لكافة محركات الحسابات:
 * 1. حساب مسير الرواتب المعتمد (calculateAuthoritativeCycleSummary).
 * 2. حساب ساعات العمل، الفواصل، والورديات الليلية (workHoursEngine).
 * 3. حساب أيام الإجازة الشاملة (من 5 إلى 6 = يومان كاملان).
 * 4. حساب بدل الحضور اليومي وتكامله الدقيق في الراتب.
 * 5. حساب التأخيرات، لائحة الجزاءات، السلف، وفترات الدورات المالية.
 * 6. تدقيق حتمية الحسابات (Determinism Audit) ومنع أي تفاوت حسابي عبر الشاشات.
 */

import {
  calculateAuthoritativeCycleSummary,
  getAuthoritativeEmployeeRates,
  getAuthoritativeShiftMetrics,
  getAuthoritativeScheduledShift,
  generateAuthoritativeAuditDossier,
  STANDARD_WORK_DAYS,
  STANDARD_WORK_HOURS
} from './unifiedPayrollEngine.js';

import {
  calcRawDurationMinutes,
  calculateShiftMetrics,
  getAuthoritativeShiftHours,
  hasEmployeeApprovedRoster,
  findApprovedPermission,
  resolveEffectiveBreakHours,
  buildUnifiedAttendanceTimeline,
  buildCycleAttendanceTimeline,
  checkShiftConflicts
} from './workHoursEngine.js';

import {
  calculateLatenessMinutes,
  classifyLateTier,
  computeLatenessFinancialAmount,
  recalculateEmployeeCycleLateness,
  getUnifiedEmployeeLatePenalties,
  isVariableScheduleEmployee,
  syncAllEmployeesPermissionsAndLateness,
  reconcileEmployeeScheduleOrPunchChange
} from './latePenaltyEngine.js';

import {
  getEmployeeDailyRate,
  getEmployeeDisciplinarySummary,
  resolveDisciplinaryCategory,
  isEmployeeInBranch
} from './disciplinaryPenaltyEngine.js';

import {
  computeEmployeeLoanDeductionsForPeriod,
  getEmployeeUnifiedLoans,
  autoSettlePeriodLoans,
  revertPeriodLoanSettlements
} from './loansEngine.js';

import {
  getActivePayrollMonth,
  getCycleDateRange,
  getPayrollMonthForDate,
  isDateInCycleRange,
  isPayrollPeriodFrozenForDate,
  validateDatesInActiveCycle
} from './periodEngine.js';

import { isBranchMatch } from './branchMatcher.js';
import { getEmployeeApprovedLeaves } from './formatters.js';
import { resolveEffectiveWagePolicy, calculateFixedSalaryRates } from './wagePolicyHelper.js';
import { computeFixedSalaryBranchCycle } from './fixedSalaryEngine.js';

// =========================================================================
// 1. RE-EXPORTS: المرجع الشامل لكافة المحركات
// =========================================================================
export {
  calculateAuthoritativeCycleSummary,
  getAuthoritativeEmployeeRates,
  getAuthoritativeShiftMetrics,
  getAuthoritativeScheduledShift,
  generateAuthoritativeAuditDossier,
  STANDARD_WORK_DAYS,
  STANDARD_WORK_HOURS,
  resolveEffectiveWagePolicy,
  calculateFixedSalaryRates,
  computeFixedSalaryBranchCycle,
  calcRawDurationMinutes,
  calculateShiftMetrics,
  getAuthoritativeShiftHours,
  hasEmployeeApprovedRoster,
  findApprovedPermission,
  resolveEffectiveBreakHours,
  buildUnifiedAttendanceTimeline,
  buildCycleAttendanceTimeline,
  checkShiftConflicts,
  calculateLatenessMinutes,
  classifyLateTier,
  computeLatenessFinancialAmount,
  recalculateEmployeeCycleLateness,
  getUnifiedEmployeeLatePenalties,
  isVariableScheduleEmployee,
  syncAllEmployeesPermissionsAndLateness,
  reconcileEmployeeScheduleOrPunchChange,
  getEmployeeDailyRate,
  getEmployeeDisciplinarySummary,
  resolveDisciplinaryCategory,
  isEmployeeInBranch,
  computeEmployeeLoanDeductionsForPeriod,
  getEmployeeUnifiedLoans,
  autoSettlePeriodLoans,
  revertPeriodLoanSettlements,
  getActivePayrollMonth,
  getCycleDateRange,
  getPayrollMonthForDate,
  isDateInCycleRange,
  isPayrollPeriodFrozenForDate,
  validateDatesInActiveCycle,
  isBranchMatch,
  getEmployeeApprovedLeaves
};

// =========================================================================
// 2. AUTHORITATIVE SSOT CORE FUNCTIONS
// =========================================================================

/**
 * 📅 حساب عدد أيام الإجازة الشاملة لطرفي الفترة (Inclusive Leave Days Calculation)
 * المرجع الرياضي المعتمد: يوم البداية + يوم النهاية محسوبان دائماً.
 * مثال: من 2026-10-05 إلى 2026-10-06 = يومان كاملان (2 Days).
 * 
 * @param {string|Date} startDate - تاريخ بدء الإجازة YYYY-MM-DD
 * @param {string|Date} endDate - تاريخ انتهاء الإجازة YYYY-MM-DD
 * @returns {number} عدد الأيام الشاملة لطرفي الفترة (أقل قيمة: 1 عند تساوي التاريخين)
 */
export function calculateInclusiveLeaveDays(startDate, endDate) {
  if (!startDate) return 0;
  const startStr = typeof startDate === 'string' ? startDate.slice(0, 10) : startDate.toISOString().slice(0, 10);
  const endStr = endDate ? (typeof endDate === 'string' ? endDate.slice(0, 10) : endDate.toISOString().slice(0, 10)) : startStr;

  const [y1, m1, d1] = startStr.split('-').map(Number);
  const [y2, m2, d2] = endStr.split('-').map(Number);

  if (isNaN(y1) || isNaN(m1) || isNaN(d1) || isNaN(y2) || isNaN(m2) || isNaN(d2)) {
    return 1;
  }

  const utc1 = Date.UTC(y1, m1 - 1, d1);
  const utc2 = Date.UTC(y2, m2 - 1, d2);

  if (utc2 < utc1) return 1;

  const diffDays = Math.round((utc2 - utc1) / (1000 * 60 * 60 * 24)) + 1;
  return Math.max(1, diffDays);
}

/**
 * ☕ حساب إجمالي بدل الحضور اليومي المستحق (Daily Attendance Allowance)
 * القاعدة المعتمدة: يُحسب البدل للأيام التقويمية الفعلية الحقيقية التي سجل فيها الموظف حضوراً،
 * ويُحسب لليوم مرة واحدة فقط مهما كان عدد الورديات المجزأة في نفس اليوم.
 * 
 * @param {number|Set<string>|Array<string>} attendedDatesInput - عدد الأيام أو مجموعة/مصفوفة تواريخ الحضور
 * @param {number} dailyAllowanceRate - قيمة البدل اليومي بالجنيه
 * @returns {{ attendedDaysCount: number, dailyAllowanceRate: number, dailyAllowanceTotal: number }}
 */
export function calculateDailyAttendanceAllowance(attendedDatesInput, dailyAllowanceRate = 0) {
  const rate = Math.max(0, Number(dailyAllowanceRate) || 0);
  let count = 0;

  if (attendedDatesInput instanceof Set) {
    count = attendedDatesInput.size;
  } else if (Array.isArray(attendedDatesInput)) {
    count = new Set(attendedDatesInput).size;
  } else {
    count = Math.max(0, parseInt(attendedDatesInput, 10) || 0);
  }

  const total = Math.round(count * rate * 100) / 100;

  return {
    attendedDaysCount: count,
    dailyAllowanceRate: rate,
    dailyAllowanceTotal: total
  };
}

/**
 * ⏱️ حساب مدة الوردية الصافية بالدقائق مع تحصين ضد الانعكاس والورديات العابرة لمنتصف الليل
 * 
 * @param {string} startTime - HH:MM
 * @param {string} endTime - HH:MM
 * @param {number} breakMinutes - دقائق الراحة المعتمدة
 * @returns {number} المدة الصافية بالدقائق
 */
export function calculateShiftNetMinutes(startTime, endTime, breakMinutes = 0) {
  const rawMinutes = calcRawDurationMinutes(startTime, endTime);
  const effectiveBreak = Math.max(0, Number(breakMinutes) || 0);
  return Math.max(0, rawMinutes - effectiveBreak);
}

/**
 * 🔍 فحص وتدقيق حتمية الحسابات لموظف (Authoritative Determinism Audit)
 * يتحقق من أن كافة المخرجات الحسابية للموظف سليمة، غير متضاربة، وخالية من NaN.
 * 
 * @param {object} emp - كائن الموظف
 * @param {Array} shifts - سجل الورديات
 * @param {string} activeMonth - الشهر المالي YYYY-MM
 * @param {object} state - حالة المنظومة
 * @param {string} [branchId] - فلتر الفرع الاختياري
 * @returns {{ isHealthy: boolean, issues: string[], summary: object }}
 */
export function auditEmployeePayrollDeterminism(emp, shifts, activeMonth, state, branchId = null) {
  const issues = [];
  if (!emp || !emp.id) {
    return { isHealthy: false, issues: ['كائن الموظف مفقود أو غير معرف'], summary: null };
  }

  const baseState = state || {};
  const existingEmps = Array.isArray(baseState.employees) ? baseState.employees : [];
  const hasEmp = existingEmps.some(
    (e) => e && (String(e.id) === String(emp.id) || (emp.code && String(e.code) === String(emp.code)))
  );
  const effectiveEmployees = hasEmp ? existingEmps : [...existingEmps, emp];
  const effectiveShifts = Array.isArray(shifts) && shifts.length > 0
    ? shifts
    : (Array.isArray(baseState.shifts) ? baseState.shifts : []);
  const auditState = {
    ...baseState,
    employees: effectiveEmployees,
    shifts: effectiveShifts
  };

  let summary;
  try {
    summary = calculateAuthoritativeCycleSummary({
      employeeId: emp.id,
      monthStr: activeMonth,
      targetBranchId: branchId,
      state: auditState
    });
  } catch (err) {
    return { isHealthy: false, issues: [`فشل استدعاء محرك الرواتب: ${err.message}`], summary: null };
  }

  if (!summary) {
    return { isHealthy: false, issues: ['لم يرجع محرك الرواتب أي ملخص للموظف'], summary: null };
  }

  // فحص عدم وجود أي قيم NaN
  const numericFields = [
    'regularHours', 'overtimeHours', 'approvedOvertimeHours', 'pendingOvertimeHours',
    'totalHours', 'netPayableHours',
    'baseSalary', 'monthlySalary', 'baseEarnings', 'overtimeEarnings',
    'netSalary', 'dailyAllowanceTotal', 'totalAllowances',
    'totalDeductions', 'hourlyRate', 'dailyRate',
    'absenceDeduction', 'unpaidLeaveDeduction', 'fixedHoursDeficitDeduction',
    'fixedStrictTimeDeduction', 'tieredLateDeduction', 'latePenaltyDeduction',
    'accomplishedWorkDaysCount', 'hoursDeficitDaysCount', 'pendingHoursApprovalDaysCount',
    'fixedStrictLateMinutes', 'fixedStrictEarlyMinutes'
  ];

  for (const field of numericFields) {
    if (typeof summary[field] === 'number' && Number.isNaN(summary[field])) {
      issues.push(`الحقل ${field} يحتوي على قيمة غير صالحة (NaN)`);
    }
  }

  // فحص توازن الراتب
  if (typeof summary.netSalary !== 'number' || Number.isNaN(summary.netSalary)) {
    issues.push('صافي الراتب غير صالح');
  }
  if (summary.isAuditBalanced === false) {
    issues.push(`عدم توازن مالي بمقدار ${summary.auditBalanceDiff}`);
  }

  return {
    isHealthy: issues.length === 0,
    issues,
    summary
  };
}

/**
 * 🛡️ واجهة الكيرنل الموحدة المتكاملة (Universal Calculation Kernel Facade)
 */
export const UniversalCalculationKernel = {
  // Payroll & Rates
  calculateAuthoritativeCycleSummary,
  getAuthoritativeEmployeeRates,
  getAuthoritativeShiftMetrics,
  getAuthoritativeScheduledShift,
  generateAuthoritativeAuditDossier,
  auditEmployeePayrollDeterminism,
  resolveEffectiveWagePolicy,
  calculateFixedSalaryRates,
  computeFixedSalaryBranchCycle,

  // Shifts & Work Hours
  calcRawDurationMinutes,
  calculateShiftMetrics,
  getAuthoritativeShiftHours,
  calculateShiftNetMinutes,
  hasEmployeeApprovedRoster,
  findApprovedPermission,
  resolveEffectiveBreakHours,
  buildUnifiedAttendanceTimeline,
  buildCycleAttendanceTimeline,
  checkShiftConflicts,

  // Leaves & Allowances
  calculateInclusiveLeaveDays,
  calculateDailyAttendanceAllowance,
  getEmployeeApprovedLeaves,

  // Lateness & Disciplinary
  calculateLatenessMinutes,
  classifyLateTier,
  computeLatenessFinancialAmount,
  recalculateEmployeeCycleLateness,
  getUnifiedEmployeeLatePenalties,
  isVariableScheduleEmployee,
  getEmployeeDailyRate,
  getEmployeeDisciplinarySummary,

  // Loans & Periods
  computeEmployeeLoanDeductionsForPeriod,
  getEmployeeUnifiedLoans,
  getActivePayrollMonth,
  getCycleDateRange,
  getPayrollMonthForDate,
  isDateInCycleRange,
  isBranchMatch
};

export default UniversalCalculationKernel;
