/**
 * unifiedPayrollEngine.js
 * 🏛️ المحرك المالي المركزي الموحد لنظام الـ HR (Single Source of Truth - SSOT)
 * 
 * الهدف:
 * 1. توحيد حسابات أجر الساعة، اليوم، والدقيقة لجميع الموظفين عبر قاعدة رياضية قياسية واحدة.
 * 2. توحيد احتساب ساعات العمل، والإضافي، والتأخيرات، والبدلات في شاشات الموظف ومدير الفرع والإدارة.
 * 3. القضاء التام على عمى الفروع (Branch Oblivion) للموظفين متعددي الفروع والمنتدبين.
 * 4. توفير وظيفة التدقيق المالي الشامل بنقرة واحدة (1-Click Financial Audit Dossier).
 */

import { calculateShiftMetrics, getAuthoritativeShiftHours } from './workHoursEngine.js';
import { getEmployeeDaySchedule, getResolvedEmployeeRoster, getDayScheduleFromMap } from './rosterEngine.js';
import { isVariableScheduleEmployee, isApprovedPermissionForDate } from './latePenaltyEngine.js';
import { computeEmployeeLoanDeductionsForPeriod } from './loansEngine.js';
import { getActiveSecondment } from './secondmentEngine.js';
import { getCycleDateRange } from './periodEngine.js';
import { arabicWeekday, getEmployeeApprovedLeaves } from './formatters.js';
import { calculateRatesAndSalaries, isBranchMatch } from './branchMatcher.js';
import {
  resolveEffectiveWagePolicy,
  calculateFixedSalaryRates,
  resolveEmployeeAllowancesByBranch,
  normalizeBranchAllowancesHelper
} from './wagePolicyHelper.js';
import { computeEmployeeSummaryPure } from './payrollSummaryEngine.js';

// الثوابت القياسية الافتراضية
export const STANDARD_WORK_DAYS = 26;
export const STANDARD_WORK_HOURS = 8;

/**
 * 1. المرجع الموحد لأسعار الموظف (Hourly, Daily, Minute Rates)
 * يضمن تطابقاً حسابياً 100% بين شاشة الرواتب، تقارير الإكسيل، الطباعة، ولوحة الموظف.
 * يعتمد على معيار الصيدليات المعتمد (calculateRatesAndSalaries) مع دعم الفروع المتعددة والانتدابات.
 */
export function getAuthoritativeEmployeeRates(employee, branchId = null, state = null, dateStr = null) {
  if (!employee) {
    return {
      dailyRate: 0,
      hourlyRate: 0,
      minuteRate: 0,
      baseSalary: 0,
      workHoursPerDay: STANDARD_WORK_HOURS,
      workDaysPerMonth: STANDARD_WORK_DAYS,
      branchId: null,
      branchName: '',
      isRoaming: false,
      isSecondment: false,
      secondmentAllowance: 0,
      secondmentId: null,
      wageMode: 'monthly_hourly',
      fixedPolicy: null
    };
  }

  // دعم مرونة ترتيب المعاملات في حال تمرير dateStr كثالث معامل و state كرابع معامل
  let effectiveState = state;
  let effectiveDateStr = dateStr;
  if (typeof state === 'string' && typeof dateStr === 'object' && dateStr !== null) {
    effectiveState = dateStr;
    effectiveDateStr = state;
  }

  const rawMonth = effectiveDateStr ? String(effectiveDateStr).trim().slice(0, 7) : null;
  const monthStr = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;

  let workDays = parseFloat(employee.workDaysPerMonth) || parseFloat(employee.workDays) || STANDARD_WORK_DAYS;
  let workHours = parseFloat(employee.workHoursPerDay) || parseFloat(employee.workHours) || STANDARD_WORK_HOURS;
  let baseSalary = parseFloat(employee.salary) || 0;
  let breakHours = parseFloat(employee.breakHours || employee.defaultBreakHours) || 0;
  let branchName = employee.branchName || '';
  let isRoaming = false;
  let isSecondment = false;
  let secondmentAllowance = 0;
  let secondmentId = null;
  let matchedBranchDetail = null;

  // فحص تفاصيل الفرع المستهدف في قائمة فروع الموظف (branchesDetails)
  if (branchId && Array.isArray(employee.branchesDetails) && employee.branchesDetails.length > 0) {
    const bd = employee.branchesDetails.find(b =>
      b && (String(b.branchId) === String(branchId) || String(b.id) === String(branchId) || (b.branchName && b.branchName === branchId))
    );
    if (bd) {
      matchedBranchDetail = bd;
      const bdSal = parseFloat(bd.salary);
      if (bd.salary !== undefined && bd.salary !== null && bd.salary !== '' && (!isNaN(bdSal) && bdSal > 0 || bd.explicitZeroSalary || baseSalary <= 0)) {
        baseSalary = bdSal || 0;
      }
      workDays = parseFloat(bd.workDaysPerMonth) || parseFloat(bd.workDays) || workDays;
      workHours = parseFloat(bd.workHoursPerDay) || parseFloat(bd.workHours) || workHours;
      breakHours = parseFloat(bd.breakHours) || breakHours;
      branchName = bd.branchName || branchName;
    } else {
      isRoaming = true;
    }
  }

  // 🛡️ فحص ما إذا كان الفرع المستهدف فرعاً تاريخياً/مؤرشفاً نُقل منه الموظف خلال الشهر
  if (branchId && Array.isArray(employee.archivedBranchesDetails) && employee.archivedBranchesDetails.length > 0) {
    const archBd = employee.archivedBranchesDetails.find(b =>
      b && (String(b.branchId) === String(branchId) || String(b.id) === String(branchId) || (b.branchName && b.branchName === branchId))
    );
    if (archBd) {
      matchedBranchDetail = archBd;
      if (archBd.salary !== undefined && archBd.salary !== null && archBd.salary !== '') {
        baseSalary = parseFloat(archBd.salary) || 0;
      }
      if (archBd.hourlyRate !== undefined && archBd.hourlyRate !== null && archBd.hourlyRate !== '' && archBd.wageMode !== 'fixed_salary') {
        const archHourly = parseFloat(archBd.hourlyRate) || 0;
        if (archHourly >= 150) {
          const calcArch = calculateRatesAndSalaries({
            salaryInput: archHourly,
            workHoursPerDay: workHours,
            workDaysPerMonth: workDays,
            breakHours
          });
          baseSalary = calcArch.monthlySalary || baseSalary;
        }
      }
      workDays = parseFloat(archBd.workDaysPerMonth) || parseFloat(archBd.workDays) || workDays;
      workHours = parseFloat(archBd.workHoursPerDay) || parseFloat(archBd.workHours) || workHours;
      breakHours = parseFloat(archBd.breakHours) || breakHours;
      branchName = archBd.branchName || branchName;
      isRoaming = false;
    }
  }

  const fixedPolicy = resolveEffectiveWagePolicy(employee, matchedBranchDetail, monthStr);

  // فحص ما إذا كان هناك انتداب بفرع مستهدف مع أجر ساعة محدد (يدعم الشفتات التاريخية)
  if (branchId && effectiveState?.secondments) {
    const sec = (effectiveState.secondments || []).find(s => {
      if (!s || s.isDeleted || s.assignmentType === 'permanent_transfer') return false;
      const matchEmp = (String(s.employeeId) === String(employee.id) || (employee.code && String(s.employeeCode) === String(employee.code)));
      if (!matchEmp) return false;
      if (!isBranchMatch(s.targetBranchId, { id: branchId, branchId })) return false;

      // فحص النطاق الزمني إن مرر تاريخ شفت محدد
      if (effectiveDateStr) {
        const d = String(effectiveDateStr).slice(0, 10);
        if (s.startDate && String(s.startDate).slice(0, 10) > d) return false;
        const effEnd = s.endDate || (s.recalledAt ? String(s.recalledAt).slice(0, 10) : null);
        if (effEnd && String(effEnd).slice(0, 10) < d) return false;
        return s.status === 'ACTIVE' || s.status === 'RECALLED' || s.status === 'EXPIRED';
      }

      return s.status === 'ACTIVE' || s.status === 'RECALLED' || s.status === 'EXPIRED';
    });

    if (sec) {
      isSecondment = true;
      secondmentAllowance = parseFloat(sec.secondmentAllowance || sec.allowance) || 0;
      secondmentId = sec.id;
      if ((sec.monthlyHourlyRate && parseFloat(sec.monthlyHourlyRate) > 0) || (sec.hourlyRate && parseFloat(sec.hourlyRate) > 0)) {
        const rawRateInput = parseFloat(sec.monthlyHourlyRate) || parseFloat(sec.hourlyRate) || 0;
        const calcSec = calculateRatesAndSalaries({
          salaryInput: rawRateInput,
          workHoursPerDay: workHours,
          workDaysPerMonth: workDays,
          breakHours
        });
        const minuteRateSec = calcSec.hourlyRate > 0 ? Math.round((calcSec.hourlyRate / 60) * 1000) / 1000 : 0;
        return {
          dailyRate: calcSec.dailyRate,
          hourlyRate: calcSec.hourlyRate,
          minuteRate: minuteRateSec,
          baseSalary: calcSec.monthlySalary || (calcSec.dailyRate * workDays),
          workHoursPerDay: calcSec.workHoursPerDay,
          workDaysPerMonth: calcSec.workDaysPerMonth,
          branchId,
          branchName: sec.targetBranchName || branchName,
          isRoaming: false,
          isSecondment: true,
          secondmentAllowance,
          secondmentId,
          wageMode: 'monthly_hourly',
          fixedPolicy: null
        };
      }
    }
  }

  if (fixedPolicy.wageMode === 'fixed_salary') {
    const calcFixed = calculateFixedSalaryRates({
      monthlyBaseSalary: fixedPolicy.monthlyBaseSalary,
      workDaysPerMonth: fixedPolicy.workDaysPerMonth,
      workHoursPerDay: fixedPolicy.workHoursPerDay,
      breakHours: fixedPolicy.breakHours
    });
    return {
      dailyRate: calcFixed.dailyRate,
      hourlyRate: calcFixed.hourlyRate,
      minuteRate: calcFixed.minuteRate,
      baseSalary: calcFixed.monthlySalary,
      workHoursPerDay: calcFixed.workHoursPerDay,
      workDaysPerMonth: calcFixed.workDaysPerMonth,
      branchId: branchId || employee.branchId || null,
      branchName,
      isRoaming,
      isSecondment,
      wageMode: 'fixed_salary',
      fixedPolicy
    };
  }

  const effectiveSalaryInput = fixedPolicy._fromHistory ? fixedPolicy.salaryInput : baseSalary;
  const effectiveHours = fixedPolicy._fromHistory ? fixedPolicy.workHoursPerDay : workHours;
  const effectiveDays = fixedPolicy._fromHistory ? fixedPolicy.workDaysPerMonth : workDays;
  const effectiveBreak = fixedPolicy._fromHistory ? fixedPolicy.breakHours : breakHours;

  // 🛡️ استخدام المحرك الحسابي المعتمد لقطاع الصيدليات
  const calc = calculateRatesAndSalaries({
    salaryInput: effectiveSalaryInput,
    workHoursPerDay: effectiveHours,
    workDaysPerMonth: effectiveDays,
    breakHours: effectiveBreak
  });

  const minuteRate = calc.hourlyRate > 0 ? Math.round((calc.hourlyRate / 60) * 1000) / 1000 : 0;

  return {
    dailyRate: calc.dailyRate,
    hourlyRate: calc.hourlyRate,
    minuteRate,
    baseSalary: calc.monthlySalary || effectiveSalaryInput,
    workHoursPerDay: calc.workHoursPerDay,
    workDaysPerMonth: calc.workDaysPerMonth,
    branchId: branchId || employee.branchId || null,
    branchName,
    isRoaming,
    isSecondment,
    wageMode: 'monthly_hourly',
    fixedPolicy
  };
}

/**
 * 2. المرجع الموحد لاستخراج موعد الشفت المجدول مع دعم الفرع (Target Branch SSOT)
 * ينهي مشكلة عمى الفروع للموظفين متعددي الفروع والمنتدبين.
 */
export function getAuthoritativeScheduledShift(employeeId, dateStr, state, targetBranchId = null) {
  if (!employeeId || !dateStr || !state) return null;

  const empIdStr = String(employeeId);
  const emp = (state.employees || []).find(e => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) return null;

  // فحص الموظف ذو الدوام الحر أو المتغير بالساعات
  if (isVariableScheduleEmployee(emp, dateStr, state)) return null;

  const targetBId = targetBranchId ? String(targetBranchId).trim() : null;

  // 1. استخدام rosterEngine مع تمرير targetBranchId
  try {
    const daySched = getEmployeeDaySchedule(emp.id, dateStr, state, targetBId);
    if (daySched) {
      if (daySched.isOff || daySched.type === 'off') {
        // فحص ذكي: هل اليوم محدد كـ "مجدول بفرع آخر"، ولكن الموظف يعمل بالفعل في هذا الفرع بورديات متفرقة؟
        if (daySched.isOtherBranchShift && targetBId) {
          // جلب جدول هذا الفرع الأسبوعي الثابت
          const bRoster = getResolvedEmployeeRoster(emp, targetBId, dateStr.slice(0, 7), state);
          if (bRoster && bRoster.schedule) {
            const arDay = arabicWeekday(dateStr);
            const fallbackDay = bRoster.schedule[arDay] || bRoster.schedule[dateStr];
            if (fallbackDay && !fallbackDay.isOff && !fallbackDay.isOtherBranchShift && !fallbackDay.isNoShift && fallbackDay.type !== 'no_shift' && fallbackDay.start) {
              return {
                start: fallbackDay.start.slice(0, 5),
                end: fallbackDay.end ? fallbackDay.end.slice(0, 5) : '',
                type: 'shift',
                isOff: false,
                branchId: targetBId,
                branchName: bRoster.branchName || '',
                source: 'branch_weekly_fallback'
              };
            }
          }
        }
        return {
          type: 'off',
          isOff: true,
          start: '',
          end: '',
          branchId: targetBId || emp.branchId,
          source: 'day_off'
        };
      }

      if (daySched.start) {
        return {
          start: daySched.start.slice(0, 5),
          end: daySched.end ? daySched.end.slice(0, 5) : '',
          type: daySched.type || 'shift',
          isOff: false,
          branchId: daySched.branchId || targetBId || emp.branchId,
          branchName: daySched.branchName || '',
          source: 'roster_engine'
        };
      }
    }
  } catch (err) {
    console.error('Error resolving authoritative scheduled shift:', err);
  }

  // 2. البحث المباشر في جداول الموظف مع تفضيل الفرع المستهدف
  const rosters = (state.rosters || []).filter(r =>
    r && (r.status === 'approved' || r.adminApproved || !r.status) &&
    (String(r.employeeId) === empIdStr || (emp.code && String(r.employeeCode) === String(emp.code)))
  );

  rosters.sort((a, b) => {
    const matchA = targetBId && String(a.branchId) === targetBId ? 1 : 0;
    const matchB = targetBId && String(b.branchId) === targetBId ? 1 : 0;
    if (matchA !== matchB) return matchB - matchA;
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });

  const arDay = arabicWeekday(dateStr);
  for (const r of rosters) {
    if (!r.schedule) continue;
    const item = r.schedule[dateStr] || r.schedule[arDay];
    if (item) {
      if (item.isOff || item.type === 'off') {
        return { type: 'off', isOff: true, start: '', end: '', branchId: r.branchId, source: 'roster_direct_off' };
      }
      if (item.start) {
        return {
          start: item.start.slice(0, 5),
          end: item.end ? item.end.slice(0, 5) : '',
          type: item.type || 'shift',
          isOff: false,
          branchId: r.branchId || targetBId || emp.branchId,
          branchName: r.branchName || '',
          source: 'roster_direct'
        };
      }
    }
  }

  return null;
}

/**
 * 3. المرجع الموحد لاحتساب مقاييس الوردية وساعاتها المالية (Shift Financial Metrics SSOT)
 */
export function getAuthoritativeShiftMetrics(shift, state, branchId = null) {
  if (!shift) {
    return {
      rawHours: 0,
      breakHours: 0,
      netWorkedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      displayNetHours: 0,
      payableHours: 0,
      hourlyRate: 0,
      payableAmount: 0,
      isOvertimeApproved: false,
      overtimeStatus: 'none',
      isUnpaidPermission: false
    };
  }

  const effectiveBId = branchId || shift.branchId || null;
  const metrics = calculateShiftMetrics(shift, state);
  const emp = (state?.employees || []).find(e =>
    e && (String(e.id) === String(shift.employeeId) || (e.code && String(e.code) === String(shift.employeeCode)))
  );

  const rates = getAuthoritativeEmployeeRates(emp, effectiveBId, state, shift?.date);
  const isFixedFull = rates.wageMode === 'fixed_salary' && rates.fixedPolicy?.logicType === 'fixed_full';
  const payableAmount = Math.round(metrics.payableHours * rates.hourlyRate * 100) / 100;
  const overtimeAmount = !isFixedFull && metrics.isOvertimeApproved
    ? Math.round(metrics.overtimeHours * rates.hourlyRate * 100) / 100
    : 0;

  return {
    ...metrics,
    hourlyRate: rates.hourlyRate,
    dailyRate: rates.dailyRate,
    payableAmount,
    overtimeAmount,
    rates
  };
}

/**
 * 4. المرجع المركزي لحساب كشف المرتبات الشامل للموظف (Unified Financial Summary)
 * يُستخدم من قِبل DataContext، صفحة الرواتب، تقارير الإكسيل، الطباعة، ولوحة الموظف.
 */
export function calculateAuthoritativeCycleSummary({
  employeeId,
  dateFilterFn = null,
  monthStr = null,
  targetBranchId = null,
  state
}) {
  if (!employeeId || !state) {
    return {
      totalHours: 0,
      regularHours: 0,
      approvedOvertimeHours: 0,
      pendingOvertimeHours: 0,
      baseEarnings: 0,
      overtimeEarnings: 0,
      bonusTotal: 0,
      manualDeductionTotal: 0,
      latePenaltyDeduction: 0,
      loanDeduction: 0,
      loansBreakdown: [],
      deferredLoansBreakdown: [],
      absenceDeduction: 0,
      netSalary: 0,
      perBranch: {},
      auditBalanceDiff: 0,
      isAuditBalanced: true
    };
  }

  const empIdStr = String(employeeId);
  const emp = (state.employees || []).find(e => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) return null;

  const isFixedSalaryEmp = (() => {
    if (targetBranchId) {
      const bd = (emp.branchesDetails || []).find((b) => b && isBranchMatch(b.branchId, { id: targetBranchId }))
        || (emp.archivedBranchesDetails || []).find((b) => b && isBranchMatch(b.branchId, { id: targetBranchId }))
        || null;
      return resolveEffectiveWagePolicy(emp, bd, monthStr).wageMode === 'fixed_salary';
    }
    if (resolveEffectiveWagePolicy(emp, null, monthStr).wageMode === 'fixed_salary') return true;
    return Array.isArray(emp.branchesDetails) && emp.branchesDetails.some(
      (bd) => bd && resolveEffectiveWagePolicy(emp, bd, monthStr).wageMode === 'fixed_salary'
    );
  })();

  if (isFixedSalaryEmp) {
    const pureSum = computeEmployeeSummaryPure(emp.id, state, {
      filterFn: dateFilterFn || null,
      monthStr,
      targetBranchId
    });
    const totalEntitlements = Math.round(
      (pureSum.baseEarnings + pureSum.overtimeEarnings + pureSum.totalBonus + pureSum.totalAllowances) * 100
    ) / 100;
    const totalDeductions = pureSum.totalDeduction;
    const calcNet = Math.round((totalEntitlements - totalDeductions) * 100) / 100;
    const auditBalanceDiff = Math.round((calcNet - pureSum.netSalary) * 100) / 100;

    return {
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.name,
      wageMode: pureSum.wageMode,
      fixedLogicType: pureSum.fixedLogicType,
      enableLatePenaltyPolicy: pureSum.enableLatePenaltyPolicy,
      accomplishedWorkDaysCount: pureSum.accomplishedWorkDaysCount,
      completedCycle: pureSum.completedCycle,
      totalHours: pureSum.totalHours,
      regularHours: pureSum.regularHours,
      overtimeHours: pureSum.overtimeHours,
      approvedOvertimeHours: pureSum.approvedOvertimeHours,
      pendingOvertimeHours: pureSum.pendingOvertimeHours,
      baseSalary: pureSum.monthlySalary,
      monthlySalary: pureSum.monthlySalary,
      fixedContractualMonthlySalary: pureSum.fixedContractualMonthlySalary,
      hourlyContractualMonthlySalary: pureSum.hourlyContractualMonthlySalary,
      fixedBaseEarnings: pureSum.fixedBaseEarnings,
      hourlyBaseEarnings: pureSum.hourlyBaseEarnings,
      fixedHours: pureSum.fixedHours,
      hourlyHours: pureSum.hourlyHours,
      dailyRate: pureSum.dailyRate,
      hourlyRate: pureSum.hourlyRate,
      baseEarnings: pureSum.baseEarnings,
      overtimeEarnings: pureSum.overtimeEarnings,
      bonusTotal: pureSum.totalBonus,
      totalBonus: pureSum.totalBonus,
      allowancesTotal: pureSum.totalAllowances,
      totalAllowances: pureSum.totalAllowances,
      dailyAllowanceTotal: pureSum.dailyAllowanceTotal,
      dailyAllowanceAmount: pureSum.dailyAllowanceAmount,
      attendedDaysCount: pureSum.attendedDaysCount,
      managementAllowance: pureSum.managementAllowance,
      transportAllowance: pureSum.transportAllowance,
      extraAllowance: pureSum.extraAllowance,
      totalSecondmentAllowance: pureSum.secondmentAllowance,
      manualDeductionTotal: pureSum.manualDeduction,
      latePenaltyDeduction: pureSum.lateDeduction,
      lateDeduction: pureSum.lateDeduction,
      absenceDaysCount: pureSum.absenceDaysCount,
      absenceDeduction: pureSum.absenceDeduction,
      unpaidLeaveDaysCount: pureSum.unpaidLeaveDaysCount,
      unpaidLeaveDeduction: pureSum.unpaidLeaveDeduction,
      hoursDeficitDaysCount: pureSum.hoursDeficitDaysCount,
      fixedHoursDeficitDeduction: pureSum.fixedHoursDeficitDeduction,
      pendingHoursApprovalDaysCount: pureSum.pendingHoursApprovalDaysCount,
      fixedStrictLateMinutes: pureSum.fixedStrictLateMinutes,
      fixedStrictEarlyMinutes: pureSum.fixedStrictEarlyMinutes,
      fixedStrictTimeDeduction: pureSum.fixedStrictTimeDeduction,
      tieredLateDeduction: pureSum.tieredLateDeduction,
      fixedDailyBreakdown: pureSum.fixedDailyBreakdown,
      loanDeduction: pureSum.loanDeduction,
      loansDeduction: pureSum.loanDeduction,
      loansBreakdown: pureSum.loansBreakdown,
      deferredLoansBreakdown: pureSum.deferredLoansBreakdown,
      totalEntitlements,
      totalDeductions,
      totalDeduction: totalDeductions,
      netSalary: pureSum.netSalary,
      perBranch: pureSum.perBranch,
      isAuditBalanced: Math.abs(auditBalanceDiff) < 0.02,
      auditBalanceDiff
    };
  }

  // تحديد دالة الفلترة الزمنية للدورة (من 21 إلى 20 أو حسب إعدادات المؤسسة)
  let effectiveFilterFn = dateFilterFn;
  if (!effectiveFilterFn && monthStr) {
    try {
      const range = getCycleDateRange(monthStr, state.orgSettings || {});
      if (range && range.startDate && range.endDate) {
        effectiveFilterFn = (d) => {
          if (!d) return false;
          const s = String(d).slice(0, 10);
          return s >= range.startDate && s <= range.endDate;
        };
      }
    } catch {
      effectiveFilterFn = (d) => d && String(d).startsWith(monthStr.slice(0, 7));
    }
  }
  if (!effectiveFilterFn) effectiveFilterFn = () => true;

  // 1. تجميع الورديات وحساب الساعات والأرباح لكل فرع
  const empShifts = (state.shifts || []).filter(s => {
    if (!s || !s.date) return false;
    const isEmp = String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code));
    if (!isEmp) return false;
    if (!effectiveFilterFn(s.date)) return false;
    if (targetBranchId && String(s.branchId) !== String(targetBranchId)) return false;
    return true;
  });

  const perBranch = {};
  let totalHours = 0;
  let totalRegularHours = 0;
  let totalApprovedOvertimeHours = 0;
  let totalPendingOvertimeHours = 0;
  let totalBaseEarnings = 0;
  let totalOvertimeEarnings = 0;

  empShifts.forEach(shift => {
    const bId = shift.branchId || emp.branchId || 'main';
    if (!perBranch[bId]) {
      const bRates = getAuthoritativeEmployeeRates(emp, bId, state, shift.date);
      perBranch[bId] = {
        branchId: bId,
        branchName: shift.branchName || bRates.branchName || '',
        rates: bRates,
        isSecondment: Boolean(bRates.isSecondment),
        secondmentAllowance: bRates.secondmentAllowance || 0,
        secondmentId: bRates.secondmentId || null,
        hours: 0,
        regularHours: 0,
        approvedOtHours: 0,
        pendingOtHours: 0,
        baseEarnings: 0,
        otEarnings: 0,
        shiftsCount: 0
      };
    }

    const m = getAuthoritativeShiftMetrics(shift, state, bId);
    perBranch[bId].shiftsCount += 1;
    perBranch[bId].hours += m.payableHours;
    perBranch[bId].regularHours += m.regularHours;
    perBranch[bId].baseEarnings += (m.regularHours * m.hourlyRate);

    if (m.isOvertimeApproved) {
      perBranch[bId].approvedOtHours += m.overtimeHours;
      perBranch[bId].otEarnings += (m.overtimeHours * m.hourlyRate);
    } else if (m.overtimeStatus === 'pending' || (!m.overtimeStatus && m.overtimeHours > 0)) {
      perBranch[bId].pendingOtHours += m.overtimeHours;
    }

    totalHours += m.payableHours;
    totalRegularHours += m.regularHours;
    totalBaseEarnings += (m.regularHours * m.hourlyRate);

    if (m.isOvertimeApproved) {
      totalApprovedOvertimeHours += m.overtimeHours;
      totalOvertimeEarnings += (m.overtimeHours * m.hourlyRate);
    } else if (m.overtimeStatus === 'pending' || (!m.overtimeStatus && m.overtimeHours > 0)) {
      totalPendingOvertimeHours += m.overtimeHours;
    }
  });

  // احتساب الإجازات مدفوعة الأجر ضمن الساعات والأرباح الأساسية
  const empApprovedLeaves = getEmployeeApprovedLeaves(emp, state, effectiveFilterFn);
  const workedDatesSet = new Set(
    empShifts
      .filter(s => getAuthoritativeShiftHours(s) > 0 || (s.timeIn && s.timeOut))
      .map(s => s.date)
  );

  let paidLeaveHours = 0;
  let paidLeaveEarnings = 0;
  let paidLeaveDaysCount = 0;

  const leaveDatesMap = new Map();
  empApprovedLeaves.forEach(l => {
    const lStart = l.startDate || l.date;
    const lEnd = l.endDate || l.date || lStart;
    if (!lStart) return;
    const isUnpaid = l.leaveType === 'unpaid' || l.type === 'unpaid_leave' || l.isUnpaid === true;
    if (isUnpaid) return;

    let cur = new Date(lStart + 'T12:00:00');
    const endD = new Date((lEnd || lStart) + 'T12:00:00');
    if (isNaN(cur.getTime()) || isNaN(endD.getTime())) {
      if (effectiveFilterFn(lStart) && !leaveDatesMap.has(lStart)) leaveDatesMap.set(lStart, l);
      return;
    }
    while (cur <= endD) {
      const cy = cur.getFullYear();
      const cm = String(cur.getMonth() + 1).padStart(2, '0');
      const cd = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${cy}-${cm}-${cd}`;
      if (effectiveFilterFn(dateStr) && !leaveDatesMap.has(dateStr)) {
        leaveDatesMap.set(dateStr, l);
      }
      cur.setDate(cur.getDate() + 1);
    }
  });

  const isMultiBranchFilter = Boolean(targetBranchId);
  const isPrimaryBranch = !targetBranchId || String(targetBranchId) === String(emp.branchId || (emp.branchesDetails && emp.branchesDetails[0]?.branchId));

  leaveDatesMap.forEach((lObj, dateStr) => {
    if (workedDatesSet.has(dateStr)) return;
    const lBranchId = lObj.branchId || emp.branchId || 'main';
    if (isMultiBranchFilter && lObj.branchId && String(lObj.branchId) !== String(targetBranchId)) return;

    paidLeaveDaysCount += 1;
    const bRates = getAuthoritativeEmployeeRates(emp, lBranchId, state);
    const dayHours = bRates.workHoursPerDay || 8;
    const dayEarnings = bRates.dailyRate > 0 ? bRates.dailyRate : Math.round(dayHours * bRates.hourlyRate * 100) / 100;

    paidLeaveHours += dayHours;
    paidLeaveEarnings += dayEarnings;

    if (perBranch[lBranchId]) {
      perBranch[lBranchId].hours += dayHours;
      perBranch[lBranchId].regularHours += dayHours;
      perBranch[lBranchId].baseEarnings = Math.round((perBranch[lBranchId].baseEarnings + dayEarnings) * 100) / 100;
    }
  });

  totalHours += paidLeaveHours;
  totalRegularHours += paidLeaveHours;
  totalBaseEarnings += paidLeaveEarnings;

  // تقريب القيم المالية
  totalBaseEarnings = Math.round(totalBaseEarnings * 100) / 100;
  totalOvertimeEarnings = Math.round(totalOvertimeEarnings * 100) / 100;

  // 2. المكافآت والخصومات والتسويات (Adjustments)

  const empAdjs = (state.adjustments || []).filter(a => {
    if (!a || !a.date) return false;
    const isEmp = String(a.employeeId) === empIdStr || (emp.code && String(a.employeeCode) === String(emp.code));
    if (!isEmp) return false;
    if (!effectiveFilterFn(a.date)) return false;
    if (isMultiBranchFilter) {
      if (a.branchId) return String(a.branchId) === String(targetBranchId);
      return isPrimaryBranch;
    }
    return true;
  });

  const bonusTotal = Math.round(
    empAdjs.filter(a => a.type === 'bonus' || a.type === 'مكافأة').reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0) * 100
  ) / 100;

  const manualDeductionTotal = Math.round(
    empAdjs.filter(a => {
      const id = String(a.id || '');
      if (id.startsWith('adj_late_') || id.startsWith('late_inc_') || a.source === 'late_penalty_engine') return false;
      return a.type === 'deduction' || a.type === 'penalty' || a.type === 'خصم';
    }).reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0) * 100
  ) / 100;

  // 3. جزاءات التأخير اللائحية (Late Incidents)
  let latePenaltyDeduction = 0;
  const isFlexibleSchedule = isVariableScheduleEmployee(emp);
  if (!isFlexibleSchedule) {
    const lateIncidents = (state.lateIncidents || []).filter(inc => {
      if (!inc || !inc.date) return false;
      const isEmp = String(inc.employeeId) === empIdStr || (emp.code && String(inc.employeeCode) === String(emp.code));
      if (!isEmp) return false;
      if (!effectiveFilterFn(inc.date)) return false;
      if (inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') return false;
      if (inc.objection?.status === 'approved') return false;

      // فحص ما إذا كان الشفت معفى أو ملغى جزاؤه صراحة في نفس اليوم
      const isShiftWaived = (state.shifts || []).some(s =>
        s && s.date === inc.date && (String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code))) && (s.latePenaltyExempt || s.latePenaltyWaived)
      );
      if (isShiftWaived) return false;

      // فحص ما إذا كان هناك تظلم معتمد على هذا الجزاء أو التاريخ في state.requests
      const isObjApproved = (state.requests || []).some(r =>
        r && (r.type === 'penalty_objection' || r.type === 'objection') && (r.status === 'approved' || r.adminApproved) &&
        (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || ((String(r.employeeId) === empIdStr || (emp.code && String(r.employeeCode) === String(emp.code))) && r.date === inc.date))
      );
      if (isObjApproved) return false;

      if (isMultiBranchFilter) {
        if (inc.branchId) return String(inc.branchId) === String(targetBranchId);
        return isPrimaryBranch;
      }
      return true;
    });

    latePenaltyDeduction = Math.round(
      lateIncidents.reduce((sum, inc) => sum + (parseFloat(inc.penaltyAmount) || 0), 0) * 100
    ) / 100;
  }

  // 4. استقطاعات السُلف والأقساط (Loans)
  let loanDeduction = 0;
  let loansBreakdown = [];
  let deferredLoansBreakdown = [];
  if (!isMultiBranchFilter || isPrimaryBranch) {
    try {
      const activeMonth = monthStr || new Date().toISOString().slice(0, 7);
      const loanRes = computeEmployeeLoanDeductionsForPeriod(emp.id, activeMonth, state);
      loanDeduction = (typeof loanRes === 'object' && loanRes !== null)
        ? (parseFloat(loanRes.totalDeduction) || 0)
        : (parseFloat(loanRes) || 0);
      loansBreakdown = Array.isArray(loanRes?.items) ? loanRes.items : [];
      deferredLoansBreakdown = Array.isArray(loanRes?.deferredItems) ? loanRes.deferredItems : [];
    } catch {
      loanDeduction = 0;
      loansBreakdown = [];
      deferredLoansBreakdown = [];
    }
  }

  // 5. البدلات الثابتة والإدارية واليومية (Allowances)
  let allowancesTotal = 0;
  let totalSecondmentAllowance = 0;

  // 🔀 حصر بدل الانتداب بدقة من سجلات الانتداب التي تقع حصراً داخل دورة الشهر الموضوعة
  if (state?.secondments && Array.isArray(state.secondments)) {
    const activeSecs = state.secondments.filter(sec => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
      const matchEmp = (String(sec.employeeId) === empIdStr || (emp.code && String(sec.employeeCode) === String(emp.code)));
      if (!matchEmp) return false;
      if (isMultiBranchFilter && String(sec.targetBranchId) !== String(targetBranchId)) return false;

      // فحص صارم: أن يتقاطع تاريخ الانتداب مع تواريخ دورة الشهر المعروضة
      const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
      const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
      if (sDate && effEnd && effEnd !== '9999-12-31') {
        const isStartIn = effectiveFilterFn(sDate);
        const isEndIn = effectiveFilterFn(effEnd);
        if (!isStartIn && !isEndIn) {
          // فحص تاريخ منتصف الشهر تحسباً لانتداب يغطي كامل الشهر
          const midStr = monthStr ? `${monthStr.slice(0, 7)}-15` : '';
          if (!midStr || !effectiveFilterFn(midStr) || midStr < sDate || midStr > effEnd) {
            return false;
          }
        }
      }

      return sec.status === 'ACTIVE' || sec.status === 'RECALLED' || sec.status === 'EXPIRED';
    });

    activeSecs.forEach(sec => {
      const allowAmt = parseFloat(sec.secondmentAllowance || sec.allowance) || 0;
      if (allowAmt > 0) {
        totalSecondmentAllowance += allowAmt;
      }
    });
  }

  // إضافة بدلات الانتداب من branchesDetails إن وُجدت
  const empBranches = Array.isArray(emp.branchesDetails) ? emp.branchesDetails : [];
  empBranches.forEach(b => {
    if (isMultiBranchFilter && String(b.branchId) !== String(targetBranchId)) return;
    const bAllow = parseFloat(b.secondmentAllowance) || 0;
    if (bAllow > 0) {
      const alreadyCountedInSec = (state?.secondments || []).some(s =>
        s && String(s.targetBranchId) === String(b.branchId) &&
        (parseFloat(s.secondmentAllowance) > 0 || parseFloat(s.allowance) > 0)
      );
      if (!alreadyCountedInSec) {
        totalSecondmentAllowance += bAllow;
      }
    }
  });

  let mgmt = 0;
  let trans = 0;
  let extra = 0;
  let attendedDaysCount = 0;
  let totalDailyAllowanceRate = 0;
  let dailyAllowanceTotal = 0;

  const anyExplicitBranchAllowances = Array.isArray(emp.branchesDetails)
    && emp.branchesDetails.some((bd) => Boolean(bd?.allowances?.hasExplicitConfig || bd?.allowances));

  if (anyExplicitBranchAllowances) {
    const targetBranchesList = isMultiBranchFilter
      ? (empBranches.filter((b) => String(b.branchId) === String(targetBranchId)))
      : (empBranches.length > 0 ? empBranches : [{ branchId: emp.branchId }]);

    const globalDailyDates = new Set();
    targetBranchesList.forEach((b, idx) => {
      const bId = b?.branchId || emp.branchId;
      const bAllow = resolveEmployeeAllowancesByBranch(emp, bId, idx);
      mgmt += bAllow.managementAllowance || 0;
      trans += bAllow.transportAllowance || 0;
      extra += bAllow.extraAllowancesTotal || 0;
      const bRate = bAllow.dailyAllowanceRate || 0;
      totalDailyAllowanceRate += bRate;
      const bDates = new Set();
      empShifts.forEach((s) => {
        if (!s.date || s.excludeDailyAllowance) return;
        const sMatch = !s.branchId ? (idx === 0 || String(bId) === String(emp.branchId)) : isBranchMatch(s.branchId, { id: bId });
        if (sMatch && (s.timeIn || s.checkIn || (parseFloat(s.hours) || 0) > 0)) {
          bDates.add(s.date);
          globalDailyDates.add(s.date);
        }
      });
      dailyAllowanceTotal += bDates.size * bRate;
    });
    attendedDaysCount = globalDailyDates.size;
    dailyAllowanceTotal = Math.round(dailyAllowanceTotal * 100) / 100;
    allowancesTotal = Math.round((mgmt + trans + extra + dailyAllowanceTotal + totalSecondmentAllowance) * 100) / 100;
  } else if (!isMultiBranchFilter || isPrimaryBranch) {
    const legacyAllow = normalizeBranchAllowancesHelper({}, emp, { allowRootFallback: true });
    mgmt = legacyAllow.managementAllowance || 0;
    trans = legacyAllow.transportAllowance || 0;
    extra = legacyAllow.extraAllowancesTotal || 0;

    // بدل الحضور اليومي
    const attendedDatesSet = new Set();
    empShifts.forEach(s => {
      if (!s.date || s.excludeDailyAllowance) return;
      if (s.timeIn || s.checkIn || (parseFloat(s.hours) || 0) > 0) {
        attendedDatesSet.add(s.date);
      }
    });
    attendedDaysCount = attendedDatesSet.size;
    totalDailyAllowanceRate = legacyAllow.dailyAllowanceRate || 0;
    dailyAllowanceTotal = attendedDaysCount * totalDailyAllowanceRate;

    allowancesTotal = Math.round((mgmt + trans + extra + dailyAllowanceTotal + totalSecondmentAllowance) * 100) / 100;
  } else {
    allowancesTotal = Math.round(totalSecondmentAllowance * 100) / 100;
  }

  // 6. صافي المرتب المستحق للصرف
  const totalEntitlements = totalBaseEarnings + totalOvertimeEarnings + bonusTotal + allowancesTotal;
  const totalDeductions = manualDeductionTotal + latePenaltyDeduction + loanDeduction;
  const netSalary = Math.round((totalEntitlements - totalDeductions) * 100) / 100;

  return {
    employeeId: emp.id,
    employeeCode: emp.code,
    employeeName: emp.name,
    totalHours: Math.round(totalHours * 100) / 100,
    regularHours: Math.round(totalRegularHours * 100) / 100,
    approvedOvertimeHours: Math.round(totalApprovedOvertimeHours * 100) / 100,
    pendingOvertimeHours: Math.round(totalPendingOvertimeHours * 100) / 100,
    baseEarnings: totalBaseEarnings,
    overtimeEarnings: totalOvertimeEarnings,
    bonusTotal,
    allowancesTotal,
    totalAllowances: allowancesTotal,
    dailyAllowanceTotal: Math.round(dailyAllowanceTotal * 100) / 100,
    dailyAllowanceAmount: totalDailyAllowanceRate,
    attendedDaysCount,
    managementAllowance: mgmt,
    transportAllowance: trans,
    extraAllowance: extra,
    totalSecondmentAllowance: Math.round(totalSecondmentAllowance * 100) / 100,
    manualDeductionTotal,
    latePenaltyDeduction,
    loanDeduction,
    loansDeduction: loanDeduction,
    loansBreakdown,
    deferredLoansBreakdown,
    totalEntitlements: Math.round(totalEntitlements * 100) / 100,
    totalDeductions: Math.round(totalDeductions * 100) / 100,
    netSalary,
    perBranch,
    isAuditBalanced: true,
    auditBalanceDiff: 0
  };
}

/**
 * 5. ملف التدقيق المالي الشامل للموظف بنقرة واحدة (1-Click Financial Audit Dossier)
 * يقوم بفحص ومطابقة جميع تفاصيل الموظف: الورديات، الأجر، الإضافي، التظلمات، الخصومات، والسلف،
 * والتحقق من التوازن المالي الكامل (Financial Reconciliation).
 */
export function generateAuthoritativeAuditDossier(employeeId, monthStr, state) {
  if (!employeeId || !state) return null;

  const empIdStr = String(employeeId);
  const emp = (state.employees || []).find(e => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) return null;

  const summary = calculateAuthoritativeCycleSummary({
    employeeId: emp.id,
    monthStr,
    state
  });

  const rates = getAuthoritativeEmployeeRates(
    emp,
    null,
    state,
    monthStr ? `${String(monthStr).slice(0, 7)}-01` : null
  );

  // جمع كافة الورديات المرتبطة بالدورة
  let effectiveFilterFn = null;
  try {
    const range = getCycleDateRange(monthStr, state.orgSettings || {});
    if (range?.startDate && range?.endDate) {
      effectiveFilterFn = (d) => {
        const s = String(d || '').slice(0, 10);
        return s >= range.startDate && s <= range.endDate;
      };
    }
  } catch {
    effectiveFilterFn = (d) => String(d || '').startsWith(monthStr ? monthStr.slice(0, 7) : '');
  }
  if (!effectiveFilterFn) effectiveFilterFn = () => true;

  const empShifts = (state.shifts || [])
    .filter(s => s && (String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code))) && effectiveFilterFn(s.date))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
    .map(shift => {
      const m = getAuthoritativeShiftMetrics(shift, state, shift.branchId);
      const sched = getAuthoritativeScheduledShift(emp.id, shift.date, state, shift.branchId);
      return {
        id: shift.id,
        date: shift.date,
        branchId: shift.branchId,
        branchName: shift.branchName,
        timeIn: shift.timeIn,
        timeOut: shift.timeOut,
        scheduledStart: sched?.start || '—',
        scheduledEnd: sched?.end || '—',
        payableHours: m.payableHours,
        regularHours: m.regularHours,
        overtimeHours: m.overtimeHours,
        overtimeStatus: m.overtimeStatus,
        hourlyRate: m.hourlyRate,
        payableAmount: m.payableAmount,
        overtimeAmount: m.overtimeAmount
      };
    });

  // مخالفات التأخير
  const empLates = (state.lateIncidents || [])
    .filter(inc => {
      if (!inc || !effectiveFilterFn(inc.date)) return false;
      const isEmp = String(inc.employeeId) === empIdStr || (emp.code && String(inc.employeeCode) === String(emp.code));
      if (!isEmp) return false;
      if (inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') return false;
      if (inc.objection?.status === 'approved') return false;
      return true;
    })
    .map(inc => ({
      id: inc.id,
      date: inc.date,
      branchId: inc.branchId,
      branchName: inc.branchName,
      delayMinutes: inc.delayMinutes || inc.lateMinutes,
      penaltyTier: inc.penaltyTier || inc.tierName,
      penaltyDays: inc.penaltyDays,
      penaltyAmount: inc.penaltyAmount,
      ruleTitle: inc.ruleTitle,
      status: inc.status
    }));

  // التسويات والتعديلات
  const empAdjustments = (state.adjustments || [])
    .filter(a => a && (String(a.employeeId) === empIdStr || (emp.code && String(a.employeeCode) === String(emp.code))) && effectiveFilterFn(a.date));

  // الفحص المحاسبي (Reconciliation Check)
  const calcNet = summary ? Math.round((summary.totalEntitlements - summary.totalDeductions) * 100) / 100 : 0;
  const isReconciled = summary ? Math.abs(calcNet - summary.netSalary) < 0.01 : false;

  return {
    employee: {
      id: emp.id,
      code: emp.code,
      name: emp.name,
      jobTitle: emp.role || emp.jobTitle || 'موظف',
      branchName: emp.branchName || '',
      baseSalary: rates.baseSalary,
      hourlyRate: rates.hourlyRate,
      dailyRate: rates.dailyRate,
      workHoursPerDay: rates.workHoursPerDay,
      workDaysPerMonth: rates.workDaysPerMonth
    },
    cycleMonth: monthStr,
    summary,
    audit: {
      isReconciled,
      discrepancyAmount: summary ? Math.round((calcNet - summary.netSalary) * 100) / 100 : 0,
      totalShiftsCount: empShifts.length,
      lateIncidentsCount: empLates.length,
      adjustmentsCount: empAdjustments.length
    },
    shifts: empShifts,
    lateIncidents: empLates,
    adjustments: empAdjustments
  };
}
