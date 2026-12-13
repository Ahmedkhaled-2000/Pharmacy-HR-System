/**
 * fixedPayslipViewModel.js
 * طبقة العرض النقية (Pure View-Model Layer) لنظام الراتب الثابت الأساسي:
 * - شارات ووصف أنظمة الأجور (الساعة / المنطق 1 / المنطق 2 / المنطق 3 / المختلط)
 * - استخراج تفاصيل خصومات المنطق 2 (عجز الساعات) والمنطق 3 (التأخير والخروج المبكر + اللائحة)
 * - تهيئة بطاقة طلب اعتماد نقص ساعات اليوم (fixed_day_hours_approval)
 */

import { arabicWeekday, fmt } from './formatters.js';
import { FIXED_HOURS_DEFICIT_REJECTION_REASON } from './fixedSalaryEngine.js';
import { resolveEffectiveWagePolicy, calculateFixedSalaryRates, resolveEffectiveBranchHireDate } from './wagePolicyHelper.js';
import { isBranchMatch, findBranchSummaryEntry, resolveEffectiveBranchSalary, calculateRatesAndSalaries } from './branchMatcher.js';

export const FIXED_HOURS_DEFICIT_REJECTION_TEXT = FIXED_HOURS_DEFICIT_REJECTION_REASON;
export const FIXED_HOURS_DEFICIT_PENDING_TEXT = 'بانتظار موافقة الإدارة العليا على ساعات اليوم';

export const WAGE_MODE_DISPLAY_LABELS = {
  monthly_hourly: 'نظام الساعة الشهرية',
  fixed_full: 'راتب ثابت — المنطق 1 (شامل بدون بصمة)',
  fixed_punch_day: 'راتب ثابت — المنطق 2 (أجر اليوم بالبصمة)',
  fixed_actual_strict: 'راتب ثابت — المنطق 3 (الساعات الفعلية والسماح)',
  mixed: 'نظام مختلط (راتب ثابت + نظام الساعة)'
};

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * استخراج البيانات الوصفية لنظام الأجر والمنطق الحسابي بألوان Pure Light Theme RTL
 */
export function getWageModeDisplayMeta(summary = null, emp = null) {
  let wageMode = summary?.wageMode;
  let fixedLogicType = summary?.fixedLogicType ?? summary?.logicType ?? null;

  if (!wageMode && emp) {
    const branchesDetails = Array.isArray(emp.branchesDetails) ? emp.branchesDetails : [];
    if (branchesDetails.length > 0) {
      let hasFixed = false;
      let hasMonthly = false;
      let firstLogic = null;
      for (const bd of branchesDetails) {
        const pol = resolveEffectiveWagePolicy(emp, bd);
        if (pol.wageMode === 'fixed_salary') {
          hasFixed = true;
          if (!firstLogic) firstLogic = pol.logicType;
        } else {
          hasMonthly = true;
        }
      }
      if (hasFixed && hasMonthly) wageMode = 'mixed';
      else if (hasFixed) wageMode = 'fixed_salary';
      else wageMode = 'monthly_hourly';
      if (!fixedLogicType && firstLogic) fixedLogicType = firstLogic;
    } else {
      const pol = resolveEffectiveWagePolicy(emp, null);
      wageMode = pol.wageMode;
      if (!fixedLogicType && pol.wageMode === 'fixed_salary') fixedLogicType = pol.logicType;
    }
  }

  if (wageMode !== 'fixed_salary' && wageMode !== 'mixed') {
    wageMode = 'monthly_hourly';
    fixedLogicType = null;
  } else if (wageMode === 'fixed_salary' && !fixedLogicType) {
    fixedLogicType = emp?.fixedSalaryConfig?.logicType || 'fixed_full';
  }

  if (wageMode === 'monthly_hourly') {
    const colors = { bg: '#f0fdfa', border: '#99f6e4', text: '#0f766e' };
    return {
      wageMode: 'monthly_hourly',
      fixedLogicType: null,
      label: WAGE_MODE_DISPLAY_LABELS.monthly_hourly,
      shortLabel: 'نظام الساعة',
      badgeText: `⏱️ ${WAGE_MODE_DISPLAY_LABELS.monthly_hourly}`,
      description: 'احتساب الراتب وفق ساعات العمل الفعلية وسعر الساعة المعتمد.',
      colors,
      ...colors,
      isFixed: false,
      isFixedSalary: false,
      isMixed: false,
      isMonthlyHourly: true
    };
  }

  if (wageMode === 'mixed') {
    const colors = { bg: '#f5f3ff', border: '#c4b5fd', text: '#6d28d9' };
    return {
      wageMode: 'mixed',
      fixedLogicType: fixedLogicType || null,
      label: WAGE_MODE_DISPLAY_LABELS.mixed,
      shortLabel: 'نظام مختلط',
      badgeText: `🔀 ${WAGE_MODE_DISPLAY_LABELS.mixed}`,
      description: 'فروع بنظام الراتب الثابت الأساسي وفروع أخرى بنظام الساعة الشهرية.',
      colors,
      ...colors,
      isFixed: true,
      isFixedSalary: true,
      isMixed: true,
      isMonthlyHourly: false
    };
  }

  if (fixedLogicType === 'fixed_punch_day') {
    const colors = { bg: '#f0fdfa', border: '#5eead4', text: '#0f766e' };
    return {
      wageMode: 'fixed_salary',
      fixedLogicType: 'fixed_punch_day',
      label: WAGE_MODE_DISPLAY_LABELS.fixed_punch_day,
      shortLabel: 'راتب ثابت (منطق 2)',
      badgeText: `💼 ${WAGE_MODE_DISPLAY_LABELS.fixed_punch_day}`,
      description: 'احتساب أجر اليوم بالبصمة (دخول + خروج) مع تطبيق الحد الأدنى للساعات عند تفعيله واعتماد الإضافي.',
      colors,
      ...colors,
      isFixed: true,
      isFixedSalary: true,
      isMixed: false,
      isMonthlyHourly: false
    };
  }

  if (fixedLogicType === 'fixed_actual_strict') {
    const colors = { bg: '#fefce8', border: '#fde047', text: '#a16207' };
    return {
      wageMode: 'fixed_salary',
      fixedLogicType: 'fixed_actual_strict',
      label: WAGE_MODE_DISPLAY_LABELS.fixed_actual_strict,
      shortLabel: 'راتب ثابت (منطق 3)',
      badgeText: `💼 ${WAGE_MODE_DISPLAY_LABELS.fixed_actual_strict}`,
      description: 'التزام صارم بمواعيد الشيفت وفترة السماح مع خصم دقائق التأخير والخروج المبكر بسقف أجر اليوم.',
      colors,
      ...colors,
      isFixed: true,
      isFixedSalary: true,
      isMixed: false,
      isMonthlyHourly: false
    };
  }

  // fixed_full (Logic 1)
  const colors = { bg: '#eff6ff', border: '#93c5fd', text: '#1d4ed8' };
  return {
    wageMode: 'fixed_salary',
    fixedLogicType: 'fixed_full',
    label: WAGE_MODE_DISPLAY_LABELS.fixed_full,
    shortLabel: 'راتب ثابت (منطق 1)',
    badgeText: `💼 ${WAGE_MODE_DISPLAY_LABELS.fixed_full}`,
    description: 'الراتب الثابت الكامل بغض النظر عن البصمات (يُخصم فقط الإجازات بدون أجر، 0 إضافي، 0 لائحة تأخير).',
    colors,
    ...colors,
    isFixed: true,
    isFixedSalary: true,
    isMixed: false,
    isMonthlyHourly: false
  };
}

/**
 * بناء نموذج العرض التفصيلي لكشف المرتب والبصمات (متوافق مع شاشة الرواتب والطباعة PDF)
 */
export function buildFixedPayslipDisplayData(summary = {}, timeline = null, emp = null) {
  const safeSummary = summary || {};
  const wageMeta = getWageModeDisplayMeta(safeSummary, emp);
  const timelineRows = Array.isArray(timeline)
    ? timeline
    : (Array.isArray(timeline?.rows) ? timeline.rows : []);

  const monthlySalary = round2(safeSummary.monthlySalary ?? safeSummary.contractualMonthlySalary ?? safeSummary.salary ?? 0);
  const dailyRate = round2(safeSummary.dailyRate ?? 0);
  const hourlyRate = round2(safeSummary.hourlyRate ?? safeSummary.rate ?? 0);

  const summaryMetrics = {
    monthlySalary,
    dailyRate,
    hourlyRate,
    accomplishedWorkDaysCount: Number(safeSummary.accomplishedWorkDaysCount ?? 0),
    completedCycle: Boolean(safeSummary.completedCycle),
    baseEarnings: round2(safeSummary.baseEarnings ?? 0),
    unpaidLeaveDaysCount: Number(safeSummary.unpaidLeaveDaysCount ?? 0),
    unpaidLeaveDeduction: round2(safeSummary.unpaidLeaveDeduction ?? 0),
    absenceDaysCount: Number(safeSummary.absenceDaysCount ?? 0),
    absenceDeduction: round2(safeSummary.absenceDeduction ?? 0),
    hoursDeficitDaysCount: Number(safeSummary.hoursDeficitDaysCount ?? 0),
    fixedHoursDeficitDeduction: round2(safeSummary.fixedHoursDeficitDeduction ?? 0),
    pendingHoursApprovalDaysCount: Number(safeSummary.pendingHoursApprovalDaysCount ?? 0),
    fixedStrictLateMinutes: Number(safeSummary.fixedStrictLateMinutes ?? 0),
    fixedStrictEarlyMinutes: Number(safeSummary.fixedStrictEarlyMinutes ?? 0),
    fixedStrictTimeDeduction: round2(safeSummary.fixedStrictTimeDeduction ?? 0),
    tieredLateDeduction: round2(safeSummary.tieredLateDeduction ?? 0),
    lateDeduction: round2(safeSummary.lateDeduction ?? 0),
    approvedOvertimeHours: round2(safeSummary.approvedOvertimeHours ?? safeSummary.overtimeHours ?? 0),
    overtimeEarnings: round2(safeSummary.overtimeEarnings ?? 0)
  };

  if (!wageMeta.isFixed) {
    return {
      wageMeta,
      isFixedSalary: false,
      isMonthlyHourly: true,
      fixedLogicType: null,
      enableLatePenaltyPolicy: false,
      summaryMetrics,
      dailyRowByDate: {},
      rejectedDeficitRows: [],
      pendingDeficitRows: [],
      logic2DeficitRows: [],
      logic3StrictRows: [],
      unpaidLeaveRows: [],
      absenceRows: [],
      fixedDeductionItems: []
    };
  }

  const fixedDailyBreakdown = (safeSummary.fixedDailyBreakdown && typeof safeSummary.fixedDailyBreakdown === 'object')
    ? safeSummary.fixedDailyBreakdown
    : {};

  // فهرسة صفوف الخط الزمني حسب التاريخ
  const timelineShiftByDate = new Map();
  const timelineAnyByDate = new Map();
  for (const r of timelineRows) {
    if (!r || !r.date) continue;
    if (!timelineAnyByDate.has(r.date)) timelineAnyByDate.set(r.date, r);
    if (r.type === 'shift') {
      if (!timelineShiftByDate.has(r.date)) timelineShiftByDate.set(r.date, []);
      timelineShiftByDate.get(r.date).push(r);
    }
  }

  const allDatesSet = new Set([
    ...Object.keys(fixedDailyBreakdown),
    ...timelineRows.map((r) => r?.date).filter(Boolean)
  ]);
  const sortedDates = Array.from(allDatesSet).sort((a, b) => a.localeCompare(b));

  const rejectedDeficitRows = [];
  const pendingDeficitRows = [];
  const logic3StrictRows = [];
  const unpaidLeaveRows = [];
  const absenceRows = [];

  for (const dateStr of sortedDates) {
    const bRow = fixedDailyBreakdown[dateStr] || null;
    const shiftRows = timelineShiftByDate.get(dateStr) || [];
    const primaryShiftRow = shiftRows[0] || null;
    const anyRow = primaryShiftRow || timelineAnyByDate.get(dateStr) || null;
    const dayName = anyRow?.dayName || arabicWeekday(dateStr);

    // 1. Logic 2 Deficit Days
    const deficitStatus = primaryShiftRow?.hoursDeficitStatus && primaryShiftRow.hoursDeficitStatus !== 'none'
      ? primaryShiftRow.hoursDeficitStatus
      : (bRow?.hoursDeficitStatus || 'none');

    if (deficitStatus === 'rejected' || deficitStatus === 'pending') {
      const reqHrs = round2(primaryShiftRow?.requiredHours ?? bRow?.requiredHours ?? 0);
      const actHrs = round2(primaryShiftRow?.actualWorkedHours ?? bRow?.actualWorkedHours ?? 0);
      const dedAmt = round2(primaryShiftRow?.hoursDeficitDeduction ?? bRow?.hoursDeficitDeduction ?? dailyRate);
      const reason = deficitStatus === 'rejected'
        ? FIXED_HOURS_DEFICIT_REJECTION_TEXT
        : (primaryShiftRow?.hoursDeficitReason || bRow?.hoursDeficitReason || FIXED_HOURS_DEFICIT_PENDING_TEXT);

      const deficitEntry = {
        id: `deficit_${dateStr}`,
        date: dateStr,
        dayName,
        timeIn: primaryShiftRow?.timeIn || '—',
        timeOut: primaryShiftRow?.timeOut || '—',
        scheduledHours: round2(bRow?.scheduledHours ?? primaryShiftRow?.daySched?.hours ?? 0),
        requiredHours: reqHrs,
        actualWorkedHours: actHrs,
        deficitHours: round2(Math.max(0, reqHrs - actHrs)),
        hoursDeficitStatus: deficitStatus,
        reason,
        deductionAmount: dedAmt,
        statusLabel: deficitStatus === 'rejected'
          ? `❌ مرفوض — ${FIXED_HOURS_DEFICIT_REJECTION_TEXT}`
          : `⏳ ${reason}`
      };

      if (deficitStatus === 'rejected') rejectedDeficitRows.push(deficitEntry);
      else pendingDeficitRows.push(deficitEntry);
    }

    // 2. Logic 3 Strict Attendance & Early-Exit Breakdown (plus stacked tiered late)
    const strictLateMins = Number(primaryShiftRow?.strictLateMinutes ?? bRow?.strictLateMinutes ?? 0) || 0;
    const strictEarlyMins = Number(primaryShiftRow?.strictEarlyMinutes ?? bRow?.strictEarlyMinutes ?? 0) || 0;
    const strictTimeDed = round2(primaryShiftRow?.strictTimeDeduction ?? bRow?.strictTimeDeduction ?? 0);
    const tieredDed = round2(primaryShiftRow?.tieredLateDeduction ?? bRow?.tieredLateDeduction ?? 0);
    const tieredMins = Number(primaryShiftRow?.tieredLateMinutes ?? bRow?.tieredLateMinutes ?? 0) || 0;

    if (strictLateMins > 0 || strictEarlyMins > 0 || strictTimeDed > 0 || tieredDed > 0) {
      const scheduledStart =
        bRow?.scheduledStart ||
        primaryShiftRow?.daySched?.start ||
        primaryShiftRow?.daySched?.shifts?.[0]?.start ||
        primaryShiftRow?.shiftObj?.scheduledStart ||
        '—';
      const scheduledEnd =
        bRow?.scheduledEnd ||
        primaryShiftRow?.daySched?.end ||
        primaryShiftRow?.daySched?.shifts?.[0]?.end ||
        primaryShiftRow?.shiftObj?.scheduledEnd ||
        '—';
      const timeIn =
        primaryShiftRow?.timeIn ||
        primaryShiftRow?.shiftObj?.timeIn ||
        primaryShiftRow?.shiftObj?.checkIn ||
        '—';
      const timeOut =
        primaryShiftRow?.timeOut ||
        primaryShiftRow?.shiftObj?.timeOut ||
        primaryShiftRow?.shiftObj?.checkOut ||
        '—';

      const totalStrictMins = strictLateMins + strictEarlyMins;
      const effMinuteRate = hourlyRate > 0
        ? hourlyRate / 60
        : (totalStrictMins > 0 && strictTimeDed > 0 ? strictTimeDed / totalStrictMins : 0);

      const rawLateAmt = round2(strictLateMins * effMinuteRate);
      const rawEarlyAmt = round2(strictEarlyMins * effMinuteRate);
      const rawCombined = round2(rawLateAmt + rawEarlyAmt);
      const isCappedAtDailyRate = Boolean(dailyRate > 0 && rawCombined > dailyRate + 0.01 && strictTimeDed <= dailyRate + 0.01);

      let lateDeductionAmount = rawLateAmt;
      let earlyDeductionAmount = rawEarlyAmt;
      if (strictTimeDed > 0 && totalStrictMins > 0) {
        if (strictEarlyMins === 0) {
          lateDeductionAmount = strictTimeDed;
          earlyDeductionAmount = 0;
        } else if (strictLateMins === 0) {
          lateDeductionAmount = 0;
          earlyDeductionAmount = strictTimeDed;
        } else if (Math.abs(rawCombined - strictTimeDed) > 0.02) {
          lateDeductionAmount = round2(strictTimeDed * (strictLateMins / totalStrictMins));
          earlyDeductionAmount = round2(strictTimeDed - lateDeductionAmount);
        } else {
          earlyDeductionAmount = round2(strictTimeDed - lateDeductionAmount);
        }
      } else if (strictTimeDed === 0) {
        lateDeductionAmount = 0;
        earlyDeductionAmount = 0;
      }

      logic3StrictRows.push({
        id: `strict_${dateStr}`,
        date: dateStr,
        dayName,
        scheduledStart,
        timeIn,
        strictLateMinutes: strictLateMins,
        lateDeductionAmount,
        scheduledEnd,
        timeOut,
        strictEarlyMinutes: strictEarlyMins,
        earlyDeductionAmount,
        strictTimeDeduction: strictTimeDed,
        tieredLateMinutes: tieredMins,
        tieredLateDeduction: tieredDed,
        totalDayDeduction: round2(strictTimeDed + tieredDed),
        permissionStatus: primaryShiftRow?.permissionStatus || bRow?.permissionStatus || 'none',
        isCappedAtDailyRate
      });
    }

    // 3. Unpaid leave rows
    const unpaidDed = round2(bRow?.unpaidLeaveDeduction ?? anyRow?.unpaidLeaveDeduction ?? 0);
    if (bRow?.status === 'unpaid_leave' || unpaidDed > 0 || (anyRow?.type === 'leave' && anyRow?.isUnpaid)) {
      unpaidLeaveRows.push({
        id: `unpaid_${dateStr}`,
        date: dateStr,
        dayName,
        deductionAmount: unpaidDed > 0 ? unpaidDed : dailyRate,
        reason: anyRow?.reason || 'إجازة بدون أجر معتمدة'
      });
    }

    // 4. Absence rows
    const absDed = round2(bRow?.absenceDeduction ?? anyRow?.absenceDeduction ?? 0);
    if (bRow?.status === 'absent' || absDed > 0 || anyRow?.type === 'absence') {
      const schedStart = bRow?.scheduledStart || anyRow?.daySched?.start || '';
      const schedEnd = bRow?.scheduledEnd || anyRow?.daySched?.end || '';
      const scheduledShift = schedStart && schedEnd ? `${schedStart} - ${schedEnd}` : 'وردية مجدولة';
      absenceRows.push({
        id: `abs_${dateStr}`,
        date: dateStr,
        dayName,
        scheduledShift,
        deductionAmount: absDed > 0 ? absDed : dailyRate,
        reason: anyRow?.reason || 'غياب بدون إذن عن يوم عمل مجدول'
      });
    }
  }

  const logic2DeficitRows = [...rejectedDeficitRows, ...pendingDeficitRows].sort((a, b) => a.date.localeCompare(b.date));

  const fixedDeductionItems = [];
  if (summaryMetrics.unpaidLeaveDeduction > 0) {
    const formattedLeaveDates = unpaidLeaveRows
      .map((r) => `${r.dayName ? `${r.dayName} ` : ''}${r.date}`.trim())
      .filter(Boolean);
    const leaveDateSummary = formattedLeaveDates.length > 0
      ? formattedLeaveDates.join('، ')
      : `${summaryMetrics.unpaidLeaveDaysCount || unpaidLeaveRows.length} يوم`;
    fixedDeductionItems.push({
      id: 'fixed_unpaid_leave_deduction',
      date: leaveDateSummary,
      typeLabel: '⏸️ خصم إجازات بدون أجر',
      amount: summaryMetrics.unpaidLeaveDeduction,
      isPositive: false,
      details: `خصم ${summaryMetrics.unpaidLeaveDaysCount || unpaidLeaveRows.length} يوم إجازة بدون أجر${formattedLeaveDates.length > 0 ? ` (${leaveDateSummary})` : ''} × أجر اليوم (${fmt(dailyRate)} ج.م)`,
      color: '#475569'
    });
  }
  if (summaryMetrics.fixedHoursDeficitDeduction > 0) {
    const hasRejected = rejectedDeficitRows.length > 0 || summaryMetrics.hoursDeficitDaysCount > 0;
    fixedDeductionItems.push({
      id: 'fixed_hours_deficit_deduction',
      date: `${summaryMetrics.hoursDeficitDaysCount + summaryMetrics.pendingHoursApprovalDaysCount} يوم`,
      typeLabel: '⏳ خصم نقص ساعات العمل (المنطق 2)',
      amount: summaryMetrics.fixedHoursDeficitDeduction,
      isPositive: false,
      details: hasRejected
        ? `${FIXED_HOURS_DEFICIT_REJECTION_TEXT} (${rejectedDeficitRows.length || summaryMetrics.hoursDeficitDaysCount} يوم مرفوض${pendingDeficitRows.length > 0 ? ` + ${pendingDeficitRows.length} معلق` : ''})`
        : `موقوف مؤقتاً بانتظار موافقة الإدارة العليا (${pendingDeficitRows.length || summaryMetrics.pendingHoursApprovalDaysCount} يوم)`,
      color: hasRejected ? '#dc2626' : '#d97706'
    });
  }
  if (summaryMetrics.fixedStrictTimeDeduction > 0) {
    fixedDeductionItems.push({
      id: 'fixed_strict_time_deduction',
      date: `${summaryMetrics.fixedStrictLateMinutes + summaryMetrics.fixedStrictEarlyMinutes} دقيقة`,
      typeLabel: '⏱️ خصم الالتزام الصارم (المنطق 3)',
      amount: summaryMetrics.fixedStrictTimeDeduction,
      isPositive: false,
      details: `تأخير حضور: ${summaryMetrics.fixedStrictLateMinutes} د | خروج مبكر: ${summaryMetrics.fixedStrictEarlyMinutes} د`,
      color: '#b45309'
    });
  }

  return {
    wageMeta,
    isFixedSalary: true,
    isMonthlyHourly: false,
    fixedLogicType: wageMeta.fixedLogicType,
    enableLatePenaltyPolicy: Boolean(safeSummary.enableLatePenaltyPolicy),
    summaryMetrics,
    dailyRowByDate: fixedDailyBreakdown,
    rejectedDeficitRows,
    pendingDeficitRows,
    logic2DeficitRows,
    logic3StrictRows,
    unpaidLeaveRows,
    absenceRows,
    fixedDeductionItems
  };
}

/**
 * استخراج إجماليات لائحة التأخير التراكمية بمعزل عن دقائق/خصم الالتزام الصارم (المنطق 3)
 * لمنع ازدواجية الاحتساب في ترويسة جدول اللائحة وبطاقة الـ KPI
 */
export function resolveTieredLateDisplayTotals(summary = {}, latePenaltyItems = []) {
  const safeSummary = summary || {};
  const isFixed = safeSummary.wageMode === 'fixed_salary' || safeSummary.wageMode === 'mixed';
  const items = Array.isArray(latePenaltyItems) ? latePenaltyItems : [];

  if (!isFixed) {
    return {
      amount: round2(safeSummary.lateDeduction || 0),
      minutes: Number(safeSummary.lateDeductionMinutes || 0) || 0
    };
  }

  const itemsMinutes = items.reduce((acc, inc) => acc + (parseFloat(inc?.deductionMinutes) || 0), 0);
  const itemsAmount = round2(items.reduce((acc, inc) => acc + (parseFloat(inc?.amount ?? inc?.calculatedPenalty ?? inc?.penaltyAmount) || 0), 0));

  const strictMins = (Number(safeSummary.fixedStrictLateMinutes) || 0) + (Number(safeSummary.fixedStrictEarlyMinutes) || 0);
  const derivedTieredMins = Math.max(0, (Number(safeSummary.lateDeductionMinutes) || 0) - strictMins);

  const amount = safeSummary.tieredLateDeduction !== undefined
    ? round2(safeSummary.tieredLateDeduction)
    : itemsAmount;
  const minutes = items.length > 0 ? itemsMinutes : derivedTieredMins;

  return { amount, minutes };
}

/**
 * احتساب بيانات وشارات صف الوردية الواحد في جدول الفروع المتعددة لفرع يعمل بنظام الراتب الثابت
 */
export function resolveMultiBranchFixedShiftDisplay({
  shift,
  branchSummary = {},
  fallbackDailyBreakdown = {},
  isFirstShiftOnDate = true,
  isRejectedPhoto = false,
  isOtApproved = false,
  otHours = 0,
  otStatus = 'none',
  branchHourlyRate = 0,
  branchDailyRate = 0
} = {}) {
  const isFixedBranch = branchSummary?.wageMode === 'fixed_salary';
  if (!isFixedBranch) {
    return { isFixedBranch: false };
  }

  const cleanDate = String(shift?.date || '').slice(0, 10);
  const bDailyMap = (branchSummary?.dailyBreakdownByDate && typeof branchSummary.dailyBreakdownByDate === 'object')
    ? branchSummary.dailyBreakdownByDate
    : (fallbackDailyBreakdown || {});
  const fixedRow = bDailyMap[cleanDate] || null;
  const logicType = branchSummary?.fixedLogicType || null;
  const isFixedLogic1 = logicType === 'fixed_full';

  let effOtHours = isFixedLogic1 ? 0 : (parseFloat(otHours) || 0);
  let effIsOtApproved = isFixedLogic1 ? false : Boolean(isOtApproved);
  let effOtStatus = isFixedLogic1 ? 'none' : otStatus;

  if (!isFixedLogic1 && fixedRow && effOtHours === 0 && (fixedRow.approvedOtHours > 0 || fixedRow.pendingOtHours > 0)) {
    if (fixedRow.approvedOtHours > 0) {
      effOtHours = fixedRow.approvedOtHours;
      effIsOtApproved = true;
      effOtStatus = 'approved';
    } else {
      effOtHours = fixedRow.pendingOtHours;
      effIsOtApproved = false;
      effOtStatus = 'pending';
    }
  }

  const dailyEarnedBase = (!isRejectedPhoto && isFirstShiftOnDate)
    ? round2(fixedRow?.earnedBase ?? branchSummary?.dailyRate ?? branchDailyRate ?? 0)
    : 0;
  const otEarnings = (!isRejectedPhoto && effIsOtApproved && !isFixedLogic1)
    ? round2(effOtHours * (parseFloat(branchHourlyRate) || 0))
    : 0;
  const shiftEarnings = round2(dailyEarnedBase + otEarnings);

  const hoursDeficitStatus = isFirstShiftOnDate ? (fixedRow?.hoursDeficitStatus || 'none') : 'none';
  const hoursDeficitReason = isFirstShiftOnDate ? (fixedRow?.hoursDeficitReason || null) : null;
  const hoursDeficitDeduction = isFirstShiftOnDate ? round2(fixedRow?.hoursDeficitDeduction || 0) : 0;
  const strictLateMinutes = isFirstShiftOnDate ? (Number(fixedRow?.strictLateMinutes) || 0) : 0;
  const strictEarlyMinutes = isFirstShiftOnDate ? (Number(fixedRow?.strictEarlyMinutes) || 0) : 0;
  const strictTimeDeduction = isFirstShiftOnDate ? round2(fixedRow?.strictTimeDeduction || 0) : 0;
  const tieredLateDeduction = isFirstShiftOnDate ? round2(fixedRow?.tieredLateDeduction || 0) : 0;

  return {
    isFixedBranch: true,
    logicType,
    isFixedLogic1,
    otHours: effOtHours,
    isOtApproved: effIsOtApproved,
    otStatus: effOtStatus,
    dailyEarnedBase,
    otEarnings,
    shiftEarnings,
    hoursDeficitStatus,
    hoursDeficitReason,
    hoursDeficitDeduction,
    strictLateMinutes,
    strictEarlyMinutes,
    strictTimeDeduction,
    tieredLateDeduction
  };
}

/**
 * تهيئة نموذج بطاقة ومعاينة طلب اعتماد نقص ساعات اليوم (fixed_day_hours_approval)
 */
export function buildFixedHoursRequestCardViewModel(req = {}, emp = null) {
  const safeReq = req || {};
  const policy = emp ? resolveEffectiveWagePolicy(emp, null, String(safeReq.date || '').slice(0, 7) || null) : null;
  const fallbackRates = policy?.wageMode === 'fixed_salary'
    ? calculateFixedSalaryRates({
        monthlyBaseSalary: policy.monthlyBaseSalary,
        workDaysPerMonth: policy.workDaysPerMonth,
        workHoursPerDay: policy.workHoursPerDay,
        breakHours: policy.breakHours
      })
    : null;

  const scheduledHours = round2(
    parseFloat(safeReq.scheduledHours ?? safeReq.workHoursPerDay ?? policy?.workHoursPerDay ?? emp?.workHoursPerDay ?? 8) || 0
  );
  const requiredHours = round2(parseFloat(safeReq.requiredHours ?? 0) || 0);
  const actualWorkedHours = round2(
    parseFloat(safeReq.actualWorkedHours ?? safeReq.netHours ?? safeReq.hours ?? 0) || 0
  );
  const deficitHours = round2(
    safeReq.deficitHours !== undefined && safeReq.deficitHours !== null
      ? (parseFloat(safeReq.deficitHours) || 0)
      : Math.max(0, requiredHours - actualWorkedHours)
  );

  const rawRate = parseFloat(
    safeReq.dailyRateSnapshot ??
    safeReq.dailyRate ??
    safeReq.impactAmount ??
    fallbackRates?.dailyRate ??
    0
  );
  const dailyRateSnapshot = Number.isFinite(rawRate) && rawRate > 0 ? round2(rawRate) : 0;
  const hasDailyRateSnapshot = dailyRateSnapshot > 0;

  const st = String(safeReq.status || 'pending').toLowerCase();
  const isApproved = st === 'approved' || safeReq.adminApproved === true;
  const isRejected = !isApproved && (st === 'rejected' || safeReq.adminRejected === true);
  const isCancelled = st === 'cancelled' || safeReq.isCancelled === true;
  const isPending = !isApproved && !isRejected && !isCancelled;

  const thresholdMode = safeReq.thresholdMode === 'fixed_hours' ? 'fixed_hours' : 'percentage';
  const thresholdValue = parseFloat(safeReq.thresholdValue ?? policy?.thresholdValue ?? (thresholdMode === 'fixed_hours' ? requiredHours : 75)) || 0;
  const thresholdRuleLabel = thresholdMode === 'fixed_hours'
    ? `حد أدنى ثابت (${thresholdValue || requiredHours} س)`
    : `نسبة ${thresholdValue || 75}% من ساعات الشيفت`;

  let decisionImpactText = '⏳ موقوف مؤقتاً بانتظار قرار الإدارة العليا (في حال الرفض يُخصم أجر اليوم)';
  if (isApproved) {
    decisionImpactText = '✅ تم اعتماد أجر اليوم كاملاً رغم نقص الساعات';
  } else if (isRejected) {
    decisionImpactText = `❌ مرفوض — "${FIXED_HOURS_DEFICIT_REJECTION_TEXT}" (يُخصم أجر اليوم${hasDailyRateSnapshot ? `: -${fmt(dailyRateSnapshot)} ج.م` : ''})`;
  } else if (isCancelled) {
    decisionImpactText = '⚪ تم إلغاء الطلب';
  }

  return {
    requestId: safeReq.id || null,
    date: String(safeReq.date || safeReq.targetDate || '').slice(0, 10),
    scheduledHours,
    requiredHours,
    actualWorkedHours,
    deficitHours,
    dailyRateSnapshot,
    hasDailyRateSnapshot,
    scheduledHoursLabel: `${scheduledHours} س`,
    requiredHoursLabel: `${requiredHours} س`,
    actualWorkedHoursLabel: `${actualWorkedHours} س`,
    deficitHoursLabel: `${deficitHours} س`,
    dailyRateImpactLabel: hasDailyRateSnapshot ? `${fmt(dailyRateSnapshot)} ج.م (أجر اليوم)` : 'أجر يوم كامل',
    thresholdMode,
    thresholdValue,
    thresholdRuleLabel,
    status: isApproved ? 'approved' : (isRejected ? 'rejected' : (isCancelled ? 'cancelled' : 'pending')),
    isPending,
    isApproved,
    isRejected,
    isCancelled,
    decisionImpactText,
    rejectionReasonText: FIXED_HOURS_DEFICIT_REJECTION_TEXT
  };
}

/**
 * بناء بطاقات عرض نظام الأجر والراتب الثابت والمنطق المحاسبي لكل فرع في نافذة معاينة الراتب
 */
export function buildSalaryPreviewCardsModel(summary = {}, emp = null, branches = [], monthStr = null) {
  const safeSummary = summary || {};
  const safeEmp = emp || {};
  const branchesList = Array.isArray(branches) ? branches : [];
  const wageMeta = getWageModeDisplayMeta(safeSummary, safeEmp);
  const perBranch = (safeSummary.perBranch && typeof safeSummary.perBranch === 'object') ? safeSummary.perBranch : {};
  const empBranchesDetails = Array.isArray(safeEmp.branchesDetails) ? safeEmp.branchesDetails : [];

  const seenKeys = new Set();
  const branchEntries = [];

  const resolveBranchObj = (bId) => branchesList.find((b) => isBranchMatch(bId, b)) || null;
  const resolveBranchDetail = (bId) => empBranchesDetails.find((bd) => bd && isBranchMatch(bd.branchId, { id: bId })) || null;

  const pushBranchEntry = (bId, bSumRaw, bdRaw) => {
    const canonObj = resolveBranchObj(bId);
    const canonId = String(canonObj?.id || bId || safeEmp.branchId || 'main');
    if (seenKeys.has(canonId)) return;
    seenKeys.add(canonId);

    const bSum = bSumRaw || findBranchSummaryEntry(perBranch, canonId) || {};
    const bd = bdRaw || resolveBranchDetail(canonId) || null;
    if (bSum.isArchivedTerminationGrace && (bSum.hours || 0) === 0 && (bSum.baseEarnings || 0) === 0 && (bSum.otEarnings || 0) === 0) {
      return;
    }

    const policy = resolveEffectiveWagePolicy(safeEmp, bd, monthStr);
    const bWageMeta = getWageModeDisplayMeta(bSum?.wageMode ? bSum : null, bd || safeEmp);
    const isFixedBranch = bWageMeta.isFixed;
    const bName = canonObj?.name || bSum.branchName || bd?.branchName || (canonId === String(safeEmp.branchId) ? (safeEmp.branchName || 'الفرع الرئيسي') : canonId);
    const hireDate = bSum.hireDate || resolveEffectiveBranchHireDate(safeEmp, bd || canonId) || '';

    let contractualMonthlySalary = round2(bSum.contractualMonthlySalary ?? 0);
    let effectiveSalary = round2(bSum.effectiveSalary ?? 0);
    let dailyRate = round2(bSum.dailyRate ?? 0);
    let hourlyRate = round2(bSum.hourlyRate ?? bSum.rate ?? 0);

    if (contractualMonthlySalary === 0 && dailyRate === 0) {
      if (isFixedBranch) {
        const fr = calculateFixedSalaryRates({
          monthlyBaseSalary: policy.monthlyBaseSalary,
          workDaysPerMonth: policy.workDaysPerMonth,
          workHoursPerDay: policy.workHoursPerDay,
          breakHours: policy.breakHours
        });
        contractualMonthlySalary = fr.monthlySalary;
        effectiveSalary = fr.monthlySalary;
        dailyRate = fr.dailyRate;
        hourlyRate = fr.hourlyRate;
      } else {
        const { salary: effSal } = resolveEffectiveBranchSalary(bd, safeEmp);
        const lr = calculateRatesAndSalaries({
          salaryInput: effSal,
          workHoursPerDay: bd?.workHoursPerDay || bd?.workHours || safeEmp.workHoursPerDay || 8,
          workDaysPerMonth: bd?.workDaysPerMonth || bd?.workDays || safeEmp.workDaysPerMonth || 26,
          breakHours: bd?.breakHours ?? safeEmp.breakHours ?? 0
        });
        contractualMonthlySalary = lr.monthlySalary;
        effectiveSalary = effSal;
        dailyRate = lr.dailyRate;
        hourlyRate = lr.hourlyRate;
      }
    }

    const countLeavesInFixedFull = bWageMeta.fixedLogicType === 'fixed_full'
      ? (bSum.countLeavesInFixedFull !== undefined ? bSum.countLeavesInFixedFull !== false : policy.countLeavesInFixedFull !== false)
      : true;
    const unpaidLeaveDaysCount = Number(bSum.unpaidLeaveDaysCount ?? 0);
    const unpaidLeaveDeduction = round2(bSum.unpaidLeaveDeduction ?? 0);
    const paidLeaveDaysCount = Number(bSum.paidLeaveDaysCount ?? 0);
    const accomplishedDays = Number(bSum.accomplishedWorkDaysCount ?? 0);
    const paidWorkDaysCount = bSum.paidWorkDaysCount !== undefined
      ? Number(bSum.paidWorkDaysCount)
      : Math.max(0, accomplishedDays - (bWageMeta.fixedLogicType === 'fixed_full' && !countLeavesInFixedFull ? 0 : unpaidLeaveDaysCount) - Number(bSum.absenceDaysCount ?? 0));
    const baseEarn = round2(bSum.baseEarnings ?? 0);
    const netBaseEarnings = bSum.netBaseEarnings !== undefined
      ? round2(bSum.netBaseEarnings)
      : round2(Math.max(0, baseEarn - unpaidLeaveDeduction - round2(bSum.absenceDeduction ?? 0)));

    let logicRuleSummary = bWageMeta.description;
    if (bWageMeta.fixedLogicType === 'fixed_full') {
      logicRuleSummary = countLeavesInFixedFull
        ? 'مرتبط بالجدول الشهري للفرع: أيام الراحة المجدولة مدفوعة الأجر مع خصم الإجازات بدون أجر فقط (0 إضافي، 0 لائحة تأخير).'
        : 'صرف كامل مستقل بدون النظر للجدول الشهري أو الراحات مع عدم خصم أي إجازات (0 إضافي، 0 لائحة تأخير).';
    } else if (bWageMeta.fixedLogicType === 'fixed_punch_day') {
      const threshText = policy.requireMinHoursThreshold
        ? (policy.thresholdMode === 'fixed_hours'
          ? `اشتراط حد أدنى ${policy.thresholdValue} س صافية`
          : `اشتراط ${policy.thresholdValue}% من صافي ساعات اليوم`)
        : 'بدون اشتراط حد أدنى للساعات';
      logicRuleSummary = `يُحتسب اليوم بالبصمة (دخول + خروج) • ${threshText} • اعتماد الإضافي${policy.enableLatePenaltyPolicy ? ' + لائحة التأخير' : ''}.`;
    } else if (bWageMeta.fixedLogicType === 'fixed_actual_strict') {
      logicRuleSummary = `التزام صارم بدقائق التأخير (سماح ${policy.graceMinutes} د) والخروج المبكر بسقف أجر اليوم${policy.enableLatePenaltyPolicy ? ' + لائحة التأخير التدريجية' : ''}.`;
    }

    const scheduledRestDaysCount = Number(
      bSum.scheduledRestDaysCount ??
      (bSum.dailyBreakdownByDate
        ? Object.values(bSum.dailyBreakdownByDate).filter((r) => r && r.inEffectiveSpan && r.isScheduledOff).length
        : 0)
    );

    branchEntries.push({
      branchId: canonId,
      branchName: bName,
      isFixedBranch,
      wageMode: bWageMeta.wageMode,
      fixedLogicType: bWageMeta.fixedLogicType,
      countLeavesInFixedFull,
      isRosterLinked: bWageMeta.fixedLogicType === 'fixed_full' ? countLeavesInFixedFull : true,
      scheduledRestDaysCount,
      wageMeta: bWageMeta,
      logicRuleSummary,
      hireDate,
      contractualMonthlySalary,
      effectiveSalary,
      dailyRate,
      hourlyRate,
      accomplishedWorkDaysCount: accomplishedDays,
      paidWorkDaysCount,
      cycleTotalDaysCount: Number(bSum.cycleTotalDaysCount ?? safeSummary.cycleTotalDaysCount ?? 30),
      proRataDailyRate: round2(bSum.proRataDailyRate ?? (contractualMonthlySalary / Math.max(1, Number(bSum.cycleTotalDaysCount ?? safeSummary.cycleTotalDaysCount ?? 30)))),
      completedCycle: Boolean(bSum.completedCycle),
      unpaidLeaveDaysCount,
      unpaidLeaveDeduction,
      paidLeaveDaysCount,
      hours: round2(bSum.hours ?? 0),
      actualWorkedHours: round2(bSum.actualWorkedHours ?? bSum.hours ?? 0),
      baseEarnings: baseEarn,
      netBaseEarnings,
      approvedOtHours: round2(bSum.approvedOtHours ?? bSum.approvedOvertimeHours ?? 0),
      otEarnings: round2(bSum.otEarnings ?? bSum.overtimeEarnings ?? 0)
    });
  };

  for (const bd of empBranchesDetails) {
    if (!bd || !bd.branchId) continue;
    pushBranchEntry(bd.branchId, findBranchSummaryEntry(perBranch, bd.branchId), bd);
  }
  for (const [bKey, bSum] of Object.entries(perBranch)) {
    pushBranchEntry(bKey, bSum, resolveBranchDetail(bKey));
  }
  if (branchEntries.length === 0) {
    pushBranchEntry(safeEmp.branchId || 'main', null, null);
  }

  const fixedBranches = branchEntries.filter((b) => b.isFixedBranch);
  const hourlyBranches = branchEntries.filter((b) => !b.isFixedBranch);

  const fixedContractualMonthlySalary = safeSummary.fixedContractualMonthlySalary !== undefined
    ? round2(safeSummary.fixedContractualMonthlySalary)
    : round2(fixedBranches.reduce((acc, b) => acc + b.contractualMonthlySalary, 0));
  const hourlyContractualMonthlySalary = safeSummary.hourlyContractualMonthlySalary !== undefined
    ? round2(safeSummary.hourlyContractualMonthlySalary)
    : round2(hourlyBranches.reduce((acc, b) => acc + b.contractualMonthlySalary, 0));
  const fixedBaseEarnings = safeSummary.fixedBaseEarnings !== undefined
    ? round2(safeSummary.fixedBaseEarnings)
    : round2(fixedBranches.reduce((acc, b) => acc + b.baseEarnings, 0));
  const hourlyBaseEarnings = safeSummary.hourlyBaseEarnings !== undefined
    ? round2(safeSummary.hourlyBaseEarnings)
    : round2(hourlyBranches.reduce((acc, b) => acc + b.baseEarnings, 0));
  const fixedHours = safeSummary.fixedHours !== undefined
    ? round2(safeSummary.fixedHours)
    : round2(fixedBranches.reduce((acc, b) => acc + b.hours, 0));
  const hourlyHours = safeSummary.hourlyHours !== undefined
    ? round2(safeSummary.hourlyHours)
    : round2(hourlyBranches.reduce((acc, b) => acc + b.hours, 0));
  const accomplishedWorkDaysCount = Number(
    safeSummary.accomplishedWorkDaysCount ?? fixedBranches.reduce((acc, b) => acc + b.accomplishedWorkDaysCount, 0)
  );

  return {
    wageMeta,
    isFixedSalary: wageMeta.isFixed,
    isMixed: wageMeta.isMixed,
    fixedContractualMonthlySalary,
    hourlyContractualMonthlySalary,
    fixedBaseEarnings,
    hourlyBaseEarnings,
    fixedHours,
    hourlyHours,
    accomplishedWorkDaysCount,
    cycleTotalDaysCount: Number(safeSummary.cycleTotalDaysCount ?? fixedBranches[0]?.cycleTotalDaysCount ?? 30),
    fixedBranches,
    hourlyBranches,
    branchesCards: branchEntries
  };
}
