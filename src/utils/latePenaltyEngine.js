/**
 * latePenaltyEngine.js
 * محرك لائحة جزاءات التأخير المتكامل لنظام الـ HR
 * 
 * الميزات:
 * 1. حساب دقائق التأخير بدقة مقارنة بالجدول الشهري المعتمد (Roster Schedule)
 * 2. تقسيم التأخير إلى 5 فئات رئيسية مع عداد تكرار مستقل تماماً لكل فئة
 * 3. تطبيق مصفوفة جزاءات ديناميكية وقابلة للتخصيص بالكامل من واجهة المستخدم
 * 4. إعادة الحساب التلقائي (Auto-Recalculation) عند تعديل البصمات والورديات بأثر رجعي داخل دورة المرتب
 * 5. الفصل المحاسبي بين الجزاء الزمني (دقائق/ساعات) والخصم المالي في مسير الرواتب
 */

import { arabicWeekday } from './formatters.js';
import { getEmployeeDaySchedule, isNoShiftDayItem, isOffDayItem } from './rosterEngine.js';
import { getAuthoritativeShiftHours, calculateShiftMetrics } from './workHoursEngine.js';
import { getActiveSecondment } from './secondmentEngine.js';
import { getAuthoritativeEmployeeRates } from './unifiedPayrollEngine.js';
import { getPayrollMonthForDate, createDatePredicate, getCycleDateRange } from './periodEngine.js';
import { isEmployeeInBranch } from './disciplinaryPenaltyEngine.js';
import {
  getDecisionRevision,
  getDecisionTimestampMs,
  isIncidentActivelyWaived,
  nextDecisionRevision
} from './penaltyDecisionHelpers.js';
import {
  formatPermissionDurationArabic,
  computeSyncedPermissionTimeRange
} from './requestHistoryHelper.js';

/**
 * فحص ما إذا كان الموظف يعمل بنظام الدوام الحر/المتغير (ليس له جدول شهري ثابت أو منتدب بمواعيد متغيرة)
 */
export function isVariableScheduleEmployee(emp, dateStr = null, state = null) {
  if (!emp) return false;

  // 1. فحص الانتداب النشط للموظف في هذا التاريخ أولاً (إذا كان الانتداب بجدول محدد، يخضع للائحة التأخيرات)
  if (state && state.secondments && dateStr) {
    const sec = getActiveSecondment(emp.id, dateStr, state);
    if (sec) {
      if (sec.scheduleType === 'fixed') {
        return false; // له جدول مواعيد ملزم في الانتداب، تحسب عليه التأخيرات!
      }
      if (sec.scheduleType === 'variable') {
        return true; // دوام حر أثناء الانتداب
      }
    }
  }

  // 2. فحص الوضع الأساسي للموظف
  if (
    emp.noMonthlySchedule === true ||
    emp.noMonthlySchedule === 'true' ||
    emp.noMonthlySchedule === 1 ||
    emp.isVariableHours === true ||
    emp.variableHours === true ||
    emp.hasNoRoster === true ||
    emp.scheduleType === 'flexible' ||
    emp.scheduleType === 'variable'
  ) {
    return true;
  }
  return false;
}

// ── السياسة الافتراضية المعتمدة للائحة جزاءات التأخير ──
export const DEFAULT_LATE_PENALTY_POLICY = {
  version: '2.0',
  enabled: true,
  resetScope: 'payroll_cycle', // تصفير العدادات مع كل دورة مرتب
  tiers: [
    {
      id: 'tier_0_10',
      key: 'late_0_10',
      name: 'فئة 0 إلى 10 دقائق',
      minMinutes: 0,
      maxMinutes: 10,
      color: '#10b981', // أخضر
      badgeBg: 'rgba(16, 185, 129, 0.12)',
      badgeText: '#059669',
      penalties: [
        { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0, note: 'تسجيل في السجل بدون خصم' },
        { occurrence: 2, action: 'grace', label: 'سماح', deductionMinutes: 0, note: 'تسجيل في السجل بدون خصم' },
        { occurrence: 3, action: 'grace', label: 'سماح', deductionMinutes: 0, note: 'تسجيل في السجل بدون خصم' },
        { occurrence: 4, action: 'grace', label: 'سماح', deductionMinutes: 0, note: 'تسجيل في السجل بدون خصم' },
        { occurrence: 5, action: 'grace', label: 'سماح', deductionMinutes: 0, note: 'تسجيل في السجل بدون خصم' },
        { occurrence: 6, action: 'grace', label: 'سماح (السادسة فأكثر)', deductionMinutes: 0, note: 'تسجيل بدون خصم', isDefaultBeyond: true }
      ]
    },
    {
      id: 'tier_11_15',
      key: 'late_11_15',
      name: 'فئة 11 إلى 15 دقيقة',
      minMinutes: 11,
      maxMinutes: 15,
      color: '#3b82f6', // أزرق
      badgeBg: 'rgba(59, 130, 246, 0.12)',
      badgeText: '#2563eb',
      penalties: [
        { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 2, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 3, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 4, action: 'deduction', label: 'خصم 15 دقيقة', deductionMinutes: 15 },
        { occurrence: 5, action: 'deduction', label: 'خصم 15 دقيقة', deductionMinutes: 15 },
        { occurrence: 6, action: 'deduction', label: 'خصم 30 دقيقة (السادسة فأكثر)', deductionMinutes: 30, isDefaultBeyond: true }
      ]
    },
    {
      id: 'tier_16_30',
      key: 'late_16_30',
      name: 'فئة 16 إلى 30 دقيقة',
      minMinutes: 16,
      maxMinutes: 30,
      color: '#f59e0b', // برتقالي
      badgeBg: 'rgba(245, 158, 11, 0.12)',
      badgeText: '#d97706',
      penalties: [
        { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 2, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 3, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30 },
        { occurrence: 4, action: 'deduction', label: 'خصم ساعة (60 دقيقة)', deductionMinutes: 60 },
        { occurrence: 5, action: 'deduction', label: 'خصم ساعة (60 دقيقة)', deductionMinutes: 60 },
        { occurrence: 6, action: 'deduction', label: 'خصم ساعتين (120 دقيقة - السادسة فأكثر)', deductionMinutes: 120, isDefaultBeyond: true }
      ]
    },
    {
      id: 'tier_31_60',
      key: 'late_31_60',
      name: 'فئة 31 إلى 60 دقيقة',
      minMinutes: 31,
      maxMinutes: 60,
      color: '#ea580c', // أحمر برتقالي
      badgeBg: 'rgba(234, 88, 12, 0.12)',
      badgeText: '#c2410c',
      penalties: [
        { occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0 },
        { occurrence: 2, action: 'deduction', label: 'خصم ساعة (60 دقيقة)', deductionMinutes: 60 },
        { occurrence: 3, action: 'deduction', label: 'خصم ساعة ونصف (90 دقيقة)', deductionMinutes: 90 },
        { occurrence: 4, action: 'deduction', label: 'خصم ساعة ونصف (90 دقيقة)', deductionMinutes: 90 },
        { occurrence: 5, action: 'deduction', label: 'خصم ساعتين (120 دقيقة)', deductionMinutes: 120 },
        { occurrence: 6, action: 'deduction', label: 'خصم 3 ساعات (180 دقيقة - السادسة فأكثر)', deductionMinutes: 180, isDefaultBeyond: true }
      ]
    },
    {
      id: 'tier_over_60',
      key: 'late_over_60',
      name: 'فئة أكثر من 60 دقيقة',
      minMinutes: 61,
      maxMinutes: 9999,
      color: '#dc2626', // أحمر داكن
      badgeBg: 'rgba(220, 38, 38, 0.12)',
      badgeText: '#b91c1c',
      penalties: [
        { occurrence: 1, action: 'deduction', label: 'خصم ساعة (60 دقيقة)', deductionMinutes: 60 },
        { occurrence: 2, action: 'deduction', label: 'خصم ساعتين (120 دقيقة)', deductionMinutes: 120 },
        { occurrence: 3, action: 'deduction', label: 'خصم 3 ساعات (180 دقيقة)', deductionMinutes: 180 },
        { occurrence: 4, action: 'deduction', label: 'خصم 4 ساعات (240 دقيقة)', deductionMinutes: 240 },
        { occurrence: 5, action: 'deduction', label: 'خصم 5 ساعات (300 دقيقة)', deductionMinutes: 300 },
        { occurrence: 6, action: 'termination', label: 'فصل / تحقيق إداري وإنهاء خدمة (السادسة فأكثر)', deductionMinutes: 0, isDefaultBeyond: true }
      ]
    }
  ]
};

/**
 * جلب السياسة المعتمدة من كائن الحالة مع الرجوع للقيم الافتراضية
 */
export function getEffectiveLatePolicy(state) {
  if (state?.latePenaltyPolicy?.tiers?.length) {
    return state.latePenaltyPolicy;
  }
  if (state?.bylaws?.latePenaltyPolicy?.tiers?.length) {
    return state.bylaws.latePenaltyPolicy;
  }
  if (state?.orgSettings?.latePenaltyPolicy?.tiers?.length) {
    return state.orgSettings.latePenaltyPolicy;
  }
  return DEFAULT_LATE_PENALTY_POLICY;
}

/**
 * تصنيف دقائق التأخير ضمن الفئة الصحيحة
 */
export function classifyLateTier(diffMinutes, policy = DEFAULT_LATE_PENALTY_POLICY) {
  const minutes = Math.max(0, Math.round(Number(diffMinutes) || 0));
  const rawTiers = policy?.tiers?.length ? policy.tiers : DEFAULT_LATE_PENALTY_POLICY.tiers;
  const tiers = (rawTiers || []).filter(Boolean);

  for (const tier of tiers) {
    if (!tier) continue;
    const min = tier.minMinutes !== undefined ? tier.minMinutes : 0;
    const max = tier.maxMinutes !== undefined ? tier.maxMinutes : 9999;
    if (minutes >= min && minutes <= max) {
      return tier;
    }
  }

  // إذا تجاوزت كل الحدود، نرجع الفئة الأخيرة
  return tiers[tiers.length - 1] || DEFAULT_LATE_PENALTY_POLICY.tiers[4] || DEFAULT_LATE_PENALTY_POLICY.tiers[0];
}

/**
 * جلب الجزاء المقابل لرقم التكرار داخل الفئة
 */
export function getPenaltyForOccurrence(tier, occurrenceNumber) {
  if (!tier || !tier.penalties || !tier.penalties.length) {
    return { occurrence: occurrenceNumber, action: 'grace', label: 'سماح', deductionMinutes: 0 };
  }

  const occ = Math.max(1, parseInt(occurrenceNumber, 10) || 1);
  const exact = (tier.penalties || []).find((p) => p && p.occurrence === occ);
  if (exact) return exact;

  // جلب قاعدة التكرار الأخير (السادسة فأكثر أو أعلى تكرار معرف)
  const defaultBeyond = (tier.penalties || []).find((p) => p && p.isDefaultBeyond);
  if (defaultBeyond) return defaultBeyond;

  return tier.penalties[tier.penalties.length - 1];
}

/**
 * حساب أجر الساعة والدقيقة وقيمة الخصم المالي للموظف
 * المعادلة المعتمدة في النظام:
 * 1. سعر اليوم = (سعر الساعة الشهري المدخل * ساعات العمل اليومية) / أيام العمل الشهرية
 * 2. سعر الساعة اليومي = سعر اليوم / ساعات العمل اليومية = (سعر الساعة الشهري المدخل) / أيام العمل الشهرية
 * 3. سعر الدقيقة = سعر الساعة اليومي / 60
 * 4. قيمة الخصم المالي = دقائق الخصم * سعر الدقيقة
 */
export function computeLatenessFinancialAmount(deductionMinutes, employee, branchId = null, state = null, dateStr = null) {
  const mins = Math.max(0, parseFloat(deductionMinutes) || 0);
  if (mins === 0 || !employee) return 0;

  const rates = getAuthoritativeEmployeeRates(employee, branchId, state, dateStr);
  return Math.round(mins * rates.minuteRate * 100) / 100;
}

/**
 * تجميع كافة الأذونات المطابقة لموظف وتاريخ محدد مع توحيد المصادر وحسم التعارضات بالرتبة والطابع الزمني
 */
function collectDeduplicatedPermissionsForDate(employeeId, dateStr, state) {
  if (!employeeId || !dateStr || !state) return [];
  const empIdStr = String(employeeId);
  const targetDate = String(dateStr).slice(0, 10);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  const empCodeStr = emp?.code ? String(emp.code) : '';

  const rawReqs = partition
    ? (partition.reqBucketsByEmp.get(emp?.id ? String(emp.id) : empIdStr)?.permissionsByDate.get(targetDate) ||
      (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr)?.permissionsByDate.get(targetDate) : null) ||
      [])
    : [
      ...(state.requests || []),
      ...(state.permissionRequests || []),
      ...(state.permissions || []),
      ...(state.employeePermissions || [])
    ];

  const deduped = new Map();
  for (const r of rawReqs) {
    if (!r) continue;
    const rEmpId = String(r.employeeId || r.empId || '');
    if (rEmpId !== empIdStr && (!empCodeStr || rEmpId !== empCodeStr)) continue;

    const rDate = String(r.date || r.startDate || r.effectiveDate || r.reqDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
    if (rDate !== targetDate) continue;

    const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
    const isPermType =
      t.includes('perm') ||
      t.includes('إذن') ||
      t.includes('اذن') ||
      r.permType === 'late' ||
      r.permType === 'early' ||
      t === 'late_permission' ||
      t === 'early_leave' ||
      t === 'permission';
    if (!isPermType) continue;

    const key = r.id ? String(r.id) : `${rEmpId}_${rDate}_${r.startTime || ''}`;
    const prev = deduped.get(key);
    if (!prev) {
      deduped.set(key, r);
    } else {
      const pRev = getDecisionRevision(prev);
      const cRev = getDecisionRevision(r);
      if (cRev > pRev) {
        deduped.set(key, { ...prev, ...r });
      } else if (cRev === pRev) {
        const pTime = getDecisionTimestampMs(prev);
        const cTime = getDecisionTimestampMs(r);
        if (cTime > pTime || (cTime === pTime && (r.isCancelled || r.status === 'cancelled'))) {
          deduped.set(key, { ...prev, ...r });
        }
      }
    }
  }

  return Array.from(deduped.values());
}

/**
 * فحص ما إذا كان هناك إذن معتمد رسمي (تأخير / خروج مبكر / إذن عام / إذن استثنائي) للموظف لتاريخ معين
 */
export function isApprovedPermissionForDate(employeeId, dateStr, state) {
  const allPerms = collectDeduplicatedPermissionsForDate(employeeId, dateStr, state);
  return allPerms.find((r) => {
    const requiresAdminOnly = Boolean(r.isExceptional || r.targetApproval === 'admin_only');
    const isApproved =
      r.status === 'approved' ||
      r.adminApproved === true ||
      r.isApproved === true ||
      r.status === 'approved_permission_exempt' ||
      (!requiresAdminOnly && (r.branchApproved === true || r.managerStatus === 'approved'));

    const isRejectedOrVoided =
      r.status === 'rejected' ||
      r.isRejected === true ||
      r.status === 'cancelled' ||
      r.status === 'waived' ||
      r.isCancelled === true ||
      r.decoupledFromPunch === true ||
      r.voidedOnManualPunch === true ||
      r.voidedOnShiftDelete === true ||
      r.unlinkPriorRequests === true ||
      r.isDecoupled === true;

    return isApproved && !isRejectedOrVoided;
  }) || null;
}

/**
 * فحص ما إذا كان هناك إذن ملغى بخيار «إلغاء ساعات فقط دون التأثير على لائحة التأخيرات»
 * (يُستثنى إذن الانصراف المبكر لأن لائحة التأخير تقيس بصمة الدخول مقارنة بالجدول الشهري)
 */
export function findCancelledHoursOnlyPermissionForDate(employeeId, dateStr, state) {
  const allPerms = collectDeduplicatedPermissionsForDate(employeeId, dateStr, state);
  return allPerms.find((r) =>
    (r.status === 'cancelled' || r.isCancelled === true) &&
    r.cancellationMode === 'hours_only' &&
    r.permType !== 'early' &&
    r.waiveLatePenaltyOnCancel !== false
  ) || null;
}

/**
 * استخراج بداية الشيفت المجدول للموظف لتاريخ معين من الجداول الشهرية المعتمدة والتبديلات
 */
export function getScheduledShiftForDate(employeeId, dateStr, state, targetBranchId = null) {
  if (!employeeId || !dateStr || !state) return null;

  const empIdStr = String(employeeId);
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const memoKey = partition ? `${empIdStr}|${dateStr}|${targetBranchId || ''}` : '';
  if (partition && partition.schedShiftMemo?.has(memoKey)) {
    return partition.schedShiftMemo.get(memoKey);
  }
  const cacheSched = (res) => {
    if (partition && partition.schedShiftMemo) {
      partition.schedShiftMemo.set(memoKey, res);
    }
    return res;
  };

  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  const empCodeStr = emp?.code ? String(emp.code) : '';

  // الموظف الذي ليس له جدول شهري أو مواعيد متغيرة لا يمتلك مواعيد شفتات محددة أو ملزمة
  if (isVariableScheduleEmployee(emp, dateStr, state)) return cacheSched(null);

  // 🛡️ القاعدة الذهبية المركزية: الحصانة المطلقة لما قبل تاريخ التعيين الرسمي للموظف
  const hireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
  if (hireDate && dateStr && dateStr < hireDate) {
    return cacheSched({
      type: 'off',
      isOff: true,
      isPreHire: true,
      start: '',
      end: '',
      branchId: emp?.branchId || '',
      source: 'pre_hire_immunity'
    });
  }

  const empBucket = partition ? (partition.reqBucketsByEmp.get(emp?.id ? String(emp.id) : empIdStr) || (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr) : null)) : null;
  const empAdjReqsSource = partition ? (empBucket?.shiftAdj || []) : (state.requests || []);
  const empRostersSource = partition
    ? (partition.rostersByEmp.get(emp?.id ? String(emp.id) : empIdStr) || (empCodeStr ? partition.rostersByEmp.get(empCodeStr) : null) || [])
    : (state.rosters || []);

  // 1. فحص طلبات تعديل الشيفت المعتمدة أولاً (Shift Adjustment Requests)
  const approvedShiftAdj = empAdjReqsSource.find((r) => {
    if (!r) return false;
    // 🛡️ استبعاد أي طلب تم إلغاؤه أو تجاوزه إدارياً (Superseded) أو رفضه
    if (r.supersededByAdmin || r.status === 'superseded' || r.status === 'cancelled' || r.isCancelled || r.status === 'rejected' || r.rejected) return false;

    const isEmpMatch = String(r.employeeId) === empIdStr || (empCodeStr && (String(r.employeeCode) === empCodeStr || String(r.employeeId) === empCodeStr));
    if (!isEmpMatch) return false;

    const isAdjType = r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update' || r.type === 'roster_edit_request' || r.type === 'schedule_edit';
    if (!isAdjType) return false;

    const isApproved = r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.isDirectToAdmin);
    if (!isApproved) return false;

    // 🛡️ فحص مطابقة الفرع إذا كان محدداً
    const effectiveBId = targetBranchId || emp?.branchId;
    if (r.branchId && effectiveBId && String(r.branchId).trim() !== String(effectiveBId).trim()) return false;

    // 🛡️ مقترحات الجداول الشهرية الشاملة القديمة لا تلغي الجداول المعتمدة الرسمية المحفوظة في rosters
    const isWholeRosterProposal = r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request';
    if (isWholeRosterProposal) {
      const hasActiveApprovedRoster = empRostersSource.some(ros =>
        (ros.status === 'approved' || ros.adminApproved || !ros.status) &&
        (String(ros.employeeId) === empIdStr || (empCodeStr && String(ros.employeeCode) === empCodeStr)) &&
        (!effectiveBId || !ros.branchId || String(ros.branchId).trim() === String(effectiveBId).trim()) &&
        ros.schedule && ros.schedule[dateStr]
      );
      if (hasActiveApprovedRoster) return false;
    }

    return (
      r.date === dateStr ||
      (Array.isArray(r.dates) && r.dates.includes(dateStr)) ||
      (r.schedule && r.schedule[dateStr]) ||
      (r.newSchedule && r.newSchedule[dateStr]) ||
      r.replacementRestDate === dateStr
    );
  });

  if (approvedShiftAdj) {
    const schedItem = (approvedShiftAdj.schedule && approvedShiftAdj.schedule[dateStr]) ||
      (approvedShiftAdj.newSchedule && approvedShiftAdj.newSchedule[dateStr]);
    if (schedItem) {
      if (isNoShiftDayItem(schedItem)) {
        return cacheSched({ type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', branchId: emp?.branchId || '', source: 'shift_adjustment' });
      }
      const isOff = isOffDayItem(schedItem);
      if (isOff) {
        return cacheSched({ type: 'off', isOff: true, isNoShift: false, start: '', end: '', branchId: emp?.branchId || '', source: 'shift_adjustment' });
      }
      return cacheSched({
        start: schedItem.start?.slice(0, 5) || '',
        end: schedItem.end?.slice(0, 5) || '',
        type: schedItem.type || 'work',
        isOff: false,
        isNoShift: false,
        branchId: approvedShiftAdj.branchId || schedItem.branchId || emp?.branchId || '',
        rosterId: approvedShiftAdj.id,
        source: 'shift_adjustment'
      });
    }
    if (approvedShiftAdj.actionType === 'set_no_shift') {
      return cacheSched({ type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', branchId: emp?.branchId || '', source: 'shift_adjustment' });
    }
    if (approvedShiftAdj.actionType === 'set_rest_day' || approvedShiftAdj.replacementRestDate === dateStr) {
      return cacheSched({ type: 'off', isOff: true, start: '', end: '', branchId: emp?.branchId || '', source: 'shift_adjustment' });
    }
    const adjStart = approvedShiftAdj.newStartTime || approvedShiftAdj.startTime || approvedShiftAdj.newStart || approvedShiftAdj.start || approvedShiftAdj.punchIn;
    const adjEnd = approvedShiftAdj.newEndTime || approvedShiftAdj.endTime || approvedShiftAdj.newEnd || approvedShiftAdj.end || approvedShiftAdj.punchOut;
    if (adjStart) {
      return cacheSched({
        start: adjStart?.slice(0, 5),
        end: adjEnd?.slice(0, 5) || '',
        type: 'work',
        isOff: false,
        branchId: approvedShiftAdj.branchId || emp?.branchId || '',
        rosterId: approvedShiftAdj.id,
        source: 'shift_adjustment'
      });
    }
  }

  // 2. فحص طلبات تبديل الورديات المعتمدة (Shift Swaps)
  const allSwaps = partition ? (empBucket?.swaps || []) : [...(state.shiftSwaps || []), ...(state.requests || [])];
  const approvedSwap = allSwaps.find(
    (s) => (s.type === 'shift_swap' || s.subType === 'shift_swap' || s.type === 'swap') &&
      (s.status === 'approved' || s.adminApproved) &&
      (s.date === dateStr || s.requesterDate === dateStr || s.targetDate === dateStr || s.targetSwapDate === dateStr) &&
      (String(s.requesterId || s.employeeId || s.requesterEmpId) === empIdStr || String(s.targetEmployeeId || s.targetEmpId || s.peerEmployeeId) === empIdStr || (empCodeStr && (String(s.employeeCode || s.requesterEmpCode) === empCodeStr || String(s.targetEmpCode) === empCodeStr)))
  );

  if (approvedSwap) {
    const isRequester = String(approvedSwap.requesterId || approvedSwap.employeeId || approvedSwap.requesterEmpId) === empIdStr;
    const schedObj = isRequester ? (approvedSwap.targetSchedule || approvedSwap.schedule) : (approvedSwap.requesterSchedule || approvedSwap.schedule);
    if (schedObj) {
      if (isNoShiftDayItem(schedObj)) return { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', source: 'swap' };
      const isOff = isOffDayItem(schedObj);
      if (isOff) return { type: 'off', isOff: true, isNoShift: false, start: '', end: '', source: 'swap' };
      if (schedObj.start) {
        return {
          start: schedObj.start?.slice(0, 5),
          end: schedObj.end?.slice(0, 5) || '',
          type: schedObj.type || 'shift',
          isOff: false,
          isNoShift: false,
          branchId: approvedSwap.targetBranchId || approvedSwap.branchId || emp?.branchId || '',
          source: 'swap'
        };
      }
    }
  }

  // 2.5 فحص جدول الوردية الخاص بفترة الانتداب النشط
  if (state && state.secondments) {
    const sec = getActiveSecondment(empIdStr, dateStr, state);
    if (sec && sec.scheduleType === 'fixed' && sec.schedule) {
      const jsDay = new Date(dateStr + 'T12:00:00Z').getUTCDay();
      const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
      const arDay = AR_DAYS[jsDay];
      const secItem = sec.schedule[dateStr] || sec.schedule[arDay] || sec.schedule[String(jsDay)];
      if (secItem) {
        if (isNoShiftDayItem(secItem)) {
          return {
            type: 'no_shift',
            isNoShift: true,
            isOff: false,
            start: '',
            end: '',
            branchId: sec.targetBranchId,
            secondmentId: sec.id,
            source: 'secondment_fixed_schedule_no_shift'
          };
        }
        const isOff = isOffDayItem(secItem);
        if (isOff) {
          return {
            type: 'off',
            isOff: true,
            isNoShift: false,
            start: '',
            end: '',
            branchId: sec.targetBranchId,
            secondmentId: sec.id,
            source: 'secondment_fixed_schedule_off'
          };
        }
        if (secItem.start) {
          return {
            start: secItem.start.slice(0, 5),
            end: secItem.end ? secItem.end.slice(0, 5) : '',
            type: 'work',
            isOff: false,
            branchId: sec.targetBranchId,
            secondmentId: sec.id,
            source: 'secondment_fixed_schedule'
          };
        }
      }
    }
  }

  // 3. جدول الموظف المركزي من rosterEngine مع مراعاة كافة التبديلات والتعديلات والفرع المستهدف
  try {
    const daySchedule = getEmployeeDaySchedule(empIdStr, dateStr, state, targetBranchId);
    if (daySchedule) {
      if (isNoShiftDayItem(daySchedule)) {
        return cacheSched({
          type: 'no_shift',
          isNoShift: true,
          isOff: false,
          start: '',
          end: '',
          branchId: daySchedule.branchId || targetBranchId || emp?.branchId || '',
          source: 'roster_engine_no_shift'
        });
      }
      const isOff = isOffDayItem(daySchedule);
      if (isOff) {
        // إذا كان الموظف موسوماً كـ "مجدول بفرع آخر" وكان targetBranchId محدداً، نفحص هل الفرع له جدول أصلي في هذا اليوم
        if (targetBranchId) {
          // 1. فحص otherBranchShifts المرفقة مباشرة في daySchedule
          if (Array.isArray(daySchedule.otherBranchShifts)) {
            const matchShift = daySchedule.otherBranchShifts.find((s) => String(s.branchId) === String(targetBranchId));
            if (matchShift && matchShift.start && !matchShift.isOff && matchShift.type !== 'off') {
              return {
                start: matchShift.start.slice(0, 5),
                end: matchShift.end ? matchShift.end.slice(0, 5) : '',
                type: 'work',
                isOff: false,
                branchId: targetBranchId,
                source: 'other_branch_shift_match'
              };
            }
          }

          // 2. فحص سجلات الفروع في emp.branchesDetails
          if (Array.isArray(emp?.branchesDetails)) {
            const arDay = arabicWeekday(dateStr);
            for (const bd of emp.branchesDetails) {
              if (String(bd.branchId) === String(targetBranchId) && bd.schedule) {
                const bdItem = bd.schedule[dateStr] || bd.schedule[arDay];
                if (bdItem && !bdItem.isOff && bdItem.type !== 'off' && bdItem.start) {
                  return {
                    start: bdItem.start.slice(0, 5),
                    end: bdItem.end ? bdItem.end.slice(0, 5) : '',
                    type: 'work',
                    isOff: false,
                    branchId: targetBranchId,
                    source: 'branchesDetails_match'
                  };
                }
              }
              if (bd.schedule) {
                const sItem = bd.schedule[dateStr] || bd.schedule[arDay];
                if (sItem && Array.isArray(sItem.otherBranchShifts)) {
                  const mOther = sItem.otherBranchShifts.find((s) => String(s.branchId) === String(targetBranchId));
                  if (mOther && mOther.start && !mOther.isOff && mOther.type !== 'off') {
                    return {
                      start: mOther.start.slice(0, 5),
                      end: mOther.end ? mOther.end.slice(0, 5) : '',
                      type: 'work',
                      isOff: false,
                      branchId: targetBranchId,
                      source: 'branchesDetails_otherBranchShifts_match'
                    };
                  }
                }
              }
            }
          }

          // 3. فحص الجداول الشهرية المعتمدة في state.rosters للفرع المستهدف
          const bRoster = empRostersSource.find((r) =>
            (r.status === 'approved' || r.adminApproved || !r.status) &&
            (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) &&
            String(r.branchId) === String(targetBranchId) &&
            r.schedule
          );
          if (bRoster) {
            const arDay = arabicWeekday(dateStr);
            const rawItem = bRoster.schedule[dateStr] || bRoster.schedule[arDay];
            if (rawItem && !rawItem.isOff && rawItem.type !== 'off' && rawItem.start) {
              return cacheSched({
                start: rawItem.start.slice(0, 5),
                end: rawItem.end ? rawItem.end.slice(0, 5) : '',
                type: 'work',
                isOff: false,
                branchId: targetBranchId,
                rosterId: bRoster.id,
                source: 'roster_branch_override'
              });
            }
          }
        }
        return cacheSched({
          type: 'off',
          isOff: true,
          start: '',
          end: '',
          branchId: daySchedule.branchId || targetBranchId || emp?.branchId || '',
          source: 'roster_engine_off'
        });
      }
      if (daySchedule.variable || daySchedule.isVariable) {
        // دوام متغير / حر بالساعات (انتداب أو موظف حر): لا توجد مواعيد ملزمة لفرض جزاءات تأخير
        return cacheSched(null);
      }
      if (daySchedule.start) {
        let normStart = daySchedule.start?.slice(0, 5);
        let normEnd = daySchedule.end?.slice(0, 5) || '';
        // تصحيح الخطأ الشائع: شيفت مسائي 18:00 تم تسجيله 06:00 إلى 00:00 (18 ساعة مستحيلة)
        if (normStart === '06:00' && normEnd === '00:00') {
          normStart = '18:00';
        }
        return cacheSched({
          start: normStart,
          end: normEnd,
          type: daySchedule.type || 'work',
          isOff: false,
          branchId: daySchedule.branchId || targetBranchId || emp?.branchId || '',
          source: 'roster_engine'
        });
      }
    }
  } catch (e) {
    console.error('Error fetching employee day schedule in getScheduledShiftForDate:', e);
  }

  // 4. فحص الجداول المعتمدة مباشرة مع دعم الفرع المستهدف ونطاق التواريخ الكامل
  const allEmpRosters = empRostersSource.filter(
    (r) => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) &&
      (r.status === 'approved' || r.adminApproved || !r.status) &&
      r.schedule
  );

  // فرز الجداول: إعطاء الأولوية للفرع المستهدف، ثم التي تحتوي على التاريخ الدقيق، ثم النطاق، ثم الأحدث
  allEmpRosters.sort((a, b) => {
    if (targetBranchId) {
      const matchA = String(a.branchId) === String(targetBranchId) ? 1 : 0;
      const matchB = String(b.branchId) === String(targetBranchId) ? 1 : 0;
      if (matchA !== matchB) return matchB - matchA;
    }
    const hasDateA = a.schedule && a.schedule[dateStr] ? 1 : 0;
    const hasDateB = b.schedule && b.schedule[dateStr] ? 1 : 0;
    if (hasDateA !== hasDateB) return hasDateB - hasDateA;
    const inRangeA = a.fromDate && a.toDate && dateStr >= a.fromDate && dateStr <= a.toDate ? 1 : 0;
    const inRangeB = b.fromDate && b.toDate && dateStr >= b.fromDate && dateStr <= b.toDate ? 1 : 0;
    if (inRangeA !== inRangeB) return inRangeB - inRangeA;
    const tA = new Date(a.updatedAt || a.approvedAt || a.createdAt || 0).getTime() || 0;
    const tB = new Date(b.updatedAt || b.approvedAt || b.createdAt || 0).getTime() || 0;
    return tB - tA;
  });

  const arDay = arabicWeekday(dateStr);
  const normalizedArDay = arDay.replace(/[\u0625\u0623\u0622]/g, 'ا');

  for (const ros of allEmpRosters) {
    let sched = ros.schedule[dateStr] || ros.schedule[arDay];
    if (!sched) {
      sched = Object.entries(ros.schedule).find(
        ([k]) => k === dateStr || k.replace(/[\u0625\u0623\u0622]/g, 'ا') === normalizedArDay
      )?.[1];
    }
    if (sched) {
      if (isNoShiftDayItem(sched)) {
        return cacheSched({
          type: 'no_shift',
          isNoShift: true,
          isOff: false,
          start: '',
          end: '',
          branchId: ros.branchId || sched.branchId || emp?.branchId || '',
          rosterId: ros.id,
          source: 'roster_direct_no_shift'
        });
      }
      const isOff = isOffDayItem(sched);
      if (isOff) {
        if (sched.isOtherBranchShift && targetBranchId && String(ros.branchId) === String(targetBranchId)) {
          const arDayItem = ros.schedule[arDay];
          if (arDayItem && !arDayItem.isOff && arDayItem.start) {
            return cacheSched({
              start: arDayItem.start.slice(0, 5),
              end: arDayItem.end ? arDayItem.end.slice(0, 5) : '',
              type: 'work',
              isOff: false,
              branchId: ros.branchId,
              rosterId: ros.id,
              source: 'roster_branch_override'
            });
          }
        }
        return cacheSched({
          type: 'off',
          isOff: true,
          start: '',
          end: '',
          branchId: ros.branchId || sched.branchId || emp?.branchId || '',
          rosterId: ros.id,
          source: 'roster_direct_off'
        });
      }
      if (sched.start) {
        return cacheSched({
          start: sched.start?.slice(0, 5),
          end: sched.end?.slice(0, 5) || '',
          type: sched.type || 'work',
          isOff: false,
          branchId: ros.branchId || sched.branchId || emp?.branchId || '',
          rosterId: ros.id,
          source: 'roster_direct'
        });
      }
    }
  }

  // إذا لم يتوفر أي جدول إطلاقاً، نرجع null منعاً لفرض جزاء 08:00 تلقائي على الموظف
  return cacheSched(null);
}

/**
 * حساب دقائق التأخير بين وقت الحضور الفعلي وموعد بداية الشيفت
 */
export function calculateLatenessMinutes(scheduledStartTime, actualPunchInTime) {
  if (!scheduledStartTime || !actualPunchInTime) return 0;

  const [sH, sM] = scheduledStartTime.split(':').map((v) => parseInt(v, 10) || 0);
  const [aH, aM] = actualPunchInTime.split(':').map((v) => parseInt(v, 10) || 0);

  const schedTotalMins = sH * 60 + sM;
  const actualTotalMins = aH * 60 + aM;

  let diff = actualTotalMins - schedTotalMins;

  // معالجة الورديات الدائرية وعابرة منتصف الليل (Circular 24-hour clock)
  // إذا كان الفارق أكثر من 12 ساعة (720 دقيقة):
  // مثل: بداية الوردية 00:00 وحضر الموظف 23:56 (فارق 1436 دقيقة) -> يعتبر حضوراً مبكراً بـ 4 دقائق (تأخير = 0)
  if (diff > 720) {
    diff -= 1440;
  } else if (diff < -720) {
    diff += 1440;
  }

  return Math.max(0, diff);
}

/**
 * حساب عدادات التكرار الخمسة المستقلة لموظف داخل دورة مرتب
 */
export function countEmployeeTierOccurrences(employeeId, cycleFilterFn, lateIncidents = []) {
  const empIdStr = String(employeeId);
  const counts = {
    late_0_10: 0,
    late_11_15: 0,
    late_16_30: 0,
    late_31_60: 0,
    late_over_60: 0,
    totalIncidents: 0,
    totalDeductionMinutes: 0
  };

  const filtered = (lateIncidents || []).filter((inc) => {
    if (String(inc.employeeId) !== empIdStr) return false;
    if (inc.status === 'cancelled') return false;
    if (cycleFilterFn && typeof cycleFilterFn === 'function') {
      return cycleFilterFn(inc.date);
    }
    return true;
  });

  filtered.forEach((inc) => {
    const key = inc.tierKey || inc.tierId;
    if (counts[key] !== undefined) {
      counts[key] += 1;
    } else if (inc.lateMinutes <= 10) {
      counts.late_0_10 += 1;
    } else if (inc.lateMinutes <= 15) {
      counts.late_11_15 += 1;
    } else if (inc.lateMinutes <= 30) {
      counts.late_16_30 += 1;
    } else if (inc.lateMinutes <= 60) {
      counts.late_31_60 += 1;
    } else {
      counts.late_over_60 += 1;
    }

    counts.totalIncidents += 1;
    counts.totalDeductionMinutes += (parseFloat(inc.deductionMinutes) || 0);
  });

  return counts;
}

/**
 * محرك إعادة الحساب الذاتي الشامل لتأخيرات موظف داخل دورة مرتب
 * يُستخدم عند تعديل وقت بصمة أو تعديل شيفت أو حذف وردية لإعادة ترتيب التكرارات والجزاءات زمنياً
 */
export function recalculateEmployeeCycleLateness({
  employeeId,
  cycleFilterFn,
  state,
  payrollCycleId = null,
  changedDates = null,
  clearPenaltiesOnChangedDates = false,
  skipRequestsRebuild = false
}) {
  if (!employeeId || !state) return { incidents: [], updatedRequests: state.requests || [] };

  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const empIdStr = String(employeeId);
  const emp = partition
    ? partition.empByKey.get(empIdStr)
    : (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) return { incidents: [], updatedRequests: state.requests || [] };

  const empCodeStr = emp?.code ? String(emp.code) : '';

  // لا يتم تطبيق لائحة التأخيرات على الموظف الذي ليس له جدول شهري أو مواعيد متغيرة
  if (isVariableScheduleEmployee(emp)) return { incidents: [], updatedRequests: state.requests || [] };

  const policy = getEffectiveLatePolicy(state);
  if (!policy.enabled) return { incidents: [], updatedRequests: state.requests || [] };

  // 1. جلب جميع الورديات المسجلة للموظف في الدورة مع استبعاد الملغاة/المرفوضة وتجميع البصمات المكررة بنفس اليوم والفرع
  const rawShiftsSource = partition
    ? (partition.shiftsByEmp.get(String(emp.id)) || (empCodeStr ? partition.shiftsByEmp.get(empCodeStr) : null) || [])
    : (state.shifts || []);
  const filteredShifts = rawShiftsSource.filter((s) => {
    if (!s) return false;
    if (s.status === 'cancelled' || s.status === 'rejected' || s.status === 'rejected_photo' || s.isRejectedPhoto || s.isCancelled || s.rejected) return false;
    if (typeof s.statusLabel === 'string') {
      const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
      if (!isOvertimeOnlyRejection && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('رفض الصورة') || s.statusLabel.includes('بصمة ملغاة') || s.statusLabel === 'مرفوض')) {
        return false;
      }
    }
    const isMatch = String(s.employeeId) === empIdStr || (empCodeStr && (String(s.employeeCode) === empCodeStr || String(s.employeeId) === empCodeStr));
    return isMatch && (!cycleFilterFn || cycleFilterFn(s.date));
  });

  const getShiftMinsForCluster = (t) => {
    if (!t) return null;
    const [h, m] = String(t).slice(0, 5).split(':').map(Number);
    return isNaN(h) ? null : h * 60 + (m || 0);
  };
  const shiftClustersByDateBranch = new Map();
  filteredShifts.forEach((s) => {
    const dKey = `${s.date || ''}__${String(s.branchId || '').trim().toLowerCase()}`;
    if (!shiftClustersByDateBranch.has(dKey)) shiftClustersByDateBranch.set(dKey, []);
    const dayClusters = shiftClustersByDateBranch.get(dKey);
    const sInMins = getShiftMinsForCluster(s.timeIn);
    let found = false;
    for (const cluster of dayClusters) {
      const rep = cluster[0];
      const repInMins = getShiftMinsForCluster(rep.timeIn);
      const isSameTime = sInMins !== null && repInMins !== null ? Math.abs(sInMins - repInMins) <= 60 : false;
      if (isSameTime || (s.id && rep.id && s.id === rep.id)) {
        cluster.push(s);
        found = true;
        break;
      }
    }
    if (!found) dayClusters.push([s]);
  });

  const empShifts = [];
  for (const dayClusters of shiftClustersByDateBranch.values()) {
    for (const cluster of dayClusters) {
      if (cluster.length === 1) {
        empShifts.push(cluster[0]);
      } else {
        cluster.sort((a, b) => {
          const aIsManual = Boolean(a.isManual || a.manualPunch || a.adminApproved || a.editedByAdmin);
          const bIsManual = Boolean(b.isManual || b.manualPunch || b.adminApproved || b.editedByAdmin);
          if (aIsManual && !bIsManual) return -1;
          if (!aIsManual && bIsManual) return 1;
          const aHasOut = Boolean(a.timeOut && a.timeOut !== '—' && a.timeOut !== '' && a.timeOut !== 'غير مسجل');
          const bHasOut = Boolean(b.timeOut && b.timeOut !== '—' && b.timeOut !== '' && b.timeOut !== 'غير مسجل');
          if (aHasOut && !bHasOut) return -1;
          if (!aHasOut && bHasOut) return 1;
          return 0;
        });
        empShifts.push(cluster[0]);
      }
    }
  }
  empShifts.sort((a, b) => (a.date === b.date ? (a.timeIn || '').localeCompare(b.timeIn || '') : a.date.localeCompare(b.date)));

  // عدادات تكرار مستقلة تبدأ من صفر لكل فئة
  const tierCounters = {
    tier_0_10: 0,
    tier_11_15: 0,
    tier_16_30: 0,
    tier_31_60: 0,
    tier_over_60: 0
  };
  let totalCycleCounter = 0;

  const newIncidents = [];
  const supersededIncidentIds = [];
  const existingIncidentsMap = new Map();
  const existingIncidentsByDate = new Map();
  const existingIncidentsByShift = new Map();

  const empByIdOrCode = partition ? partition.empByKey : new Map();
  if (!partition) {
    (state.employees || []).forEach((e) => {
      if (!e) return;
      if (e.id) empByIdOrCode.set(String(e.id), e);
      if (e.code) empByIdOrCode.set(String(e.code), e);
    });
  }

  const rawIncidentsSource = partition
    ? (partition.lateIncidentsByEmp.get(String(emp.id)) || (empCodeStr ? partition.lateIncidentsByEmp.get(empCodeStr) : null) || [])
    : (state.lateIncidents || []);

  rawIncidentsSource.forEach((inc) => {
    if (!inc || !inc.id) return;
    existingIncidentsMap.set(String(inc.id), inc);

    const matchedEmp = empByIdOrCode.get(String(inc.employeeId)) || (inc.employeeCode && empByIdOrCode.get(String(inc.employeeCode)));
    const eId = matchedEmp ? String(matchedEmp.id) : String(inc.employeeId || '');
    const eCode = matchedEmp?.code ? String(matchedEmp.code) : String(inc.employeeCode || '');

    if (eId && inc.date) existingIncidentsByDate.set(`${eId}_${inc.date}`, inc);
    if (eCode && inc.date) existingIncidentsByDate.set(`${eCode}_${inc.date}`, inc);
    if (inc.employeeId && inc.date) existingIncidentsByDate.set(`${inc.employeeId}_${inc.date}`, inc);

    if (inc.shiftId) {
      if (eId) existingIncidentsByShift.set(`${eId}_${inc.shiftId}`, inc);
      if (eCode) existingIncidentsByShift.set(`${eCode}_${inc.shiftId}`, inc);
      if (inc.employeeId) existingIncidentsByShift.set(`${inc.employeeId}_${inc.shiftId}`, inc);
    }
  });

  // ⚡ تسريع خوارزمي فائق O(1): فلترة وفهرسة طلبات الموظف مسبقاً لمنع 36 مليون دورة بحث متكررة
  const empRequests = partition
    ? (partition.reqBucketsByEmp.get(String(emp.id))?.all || (empCodeStr ? partition.reqBucketsByEmp.get(empCodeStr)?.all : null) || [])
    : (state.requests || []).filter(
      (r) => r && (String(r.employeeId) === empIdStr || (empCodeStr && (String(r.employeeCode) === empCodeStr || String(r.employeeId) === empCodeStr)))
    );

  const empRequestsByDate = new Map();
  for (let i = 0; i < empRequests.length; i++) {
    const r = empRequests[i];
    const rDate = String(r.date || r.startDate || r.punchDate || '').slice(0, 10);
    if (rDate) {
      if (!empRequestsByDate.has(rDate)) empRequestsByDate.set(rDate, []);
      empRequestsByDate.get(rDate).push(r);
    }
    if (Array.isArray(r.dates)) {
      for (let j = 0; j < r.dates.length; j++) {
        const dItem = String(r.dates[j]).slice(0, 10);
        if (dItem && dItem !== rDate) {
          if (!empRequestsByDate.has(dItem)) empRequestsByDate.set(dItem, []);
          empRequestsByDate.get(dItem).push(r);
        }
      }
    }
    if (Array.isArray(r.batchDays)) {
      for (let j = 0; j < r.batchDays.length; j++) {
        const bDate = String(r.batchDays[j]?.date || '').slice(0, 10);
        if (bDate && bDate !== rDate) {
          if (!empRequestsByDate.has(bDate)) empRequestsByDate.set(bDate, []);
          empRequestsByDate.get(bDate).push(r);
        }
      }
    }
  }

  // جلب كافة طلبات الأذونات المعتمدة للموظف (من empRequests مباشرة O(1))
  const approvedPermissions = empRequests.filter(
    (r) =>
      (r.type === 'permission' || r.type === 'إذن' || r.type === 'late_permission' || r.type === 'early_leave') &&
      (r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.status !== 'rejected' && !r.isRejected)) &&
      r.status !== 'rejected' &&
      r.status !== 'cancelled'
  );

  const changedDatesSet = new Set(Array.isArray(changedDates) ? changedDates : []);

  let lastShiftPayrollCycle = null;

  for (const shift of empShifts) {
    if (!shift.date || !shift.timeIn) continue;

    // 🛡️ صمام حماية دورات الرواتب اللائحية: تصفير عدادات التكرار عند بدء دورة رواتب جديدة وفق إعدادات المؤسسة
    let shiftPayrollCycle = null;
    try {
      shiftPayrollCycle = getPayrollMonthForDate(shift.date, state?.orgSettings);
    } catch {
      const [sY, sM, sD] = shift.date.split('-').map(Number);
      shiftPayrollCycle = sD >= 21
        ? (sM === 12 ? `${sY + 1}-01` : `${sY}-${String(sM + 1).padStart(2, '0')}`)
        : `${sY}-${String(sM).padStart(2, '0')}`;
    }

    if (lastShiftPayrollCycle && shiftPayrollCycle !== lastShiftPayrollCycle) {
      tierCounters.tier_0_10 = 0;
      tierCounters.tier_11_15 = 0;
      tierCounters.tier_16_30 = 0;
      tierCounters.tier_31_60 = 0;
      tierCounters.tier_over_60 = 0;
      totalCycleCounter = 0;
    }
    lastShiftPayrollCycle = shiftPayrollCycle;

    // 🛡️ حماية حاسمة: إذا كانت الوردية معفاة من جزاء التأخير يدوياً أو بقرار إداري معتمد موثق
    // نواصل المعالجة لتوثيق الإعفاء رسمياً في newIncidents بدون أي خصم مالي مع إثبات وتوثيق رقم التكرار بالدورة
    const isStalePermOnlyShiftFlag = Boolean(
      shift.permissionCancelledMode === 'full_recalc' ||
      (
        shift.latePenaltyExempt === true &&
        !shift.latePenaltyWaived &&
        String(shift.waiveReason || '').includes('إذن معتمد') &&
        !String(shift.waiveReason || '').includes('إلغاء ساعات الإذن فقط')
      )
    );
    const isShiftDirectlyExempt = !isStalePermOnlyShiftFlag && (
      shift.latePenaltyWaived === true ||
      Boolean(shift.latePenaltyExempt === true && (shift.waiveReason || shift.modifiedBy || shift.cancellationReason || shift.waivedAt) && !String(shift.waiveReason || '').includes('سماح تلقائي')) ||
      Boolean(shift.latePenaltyExempt === true && !shift.isReactivated)
    );

    // استخراج بداية الشيفت المجدول مع مطابقة فرع الوردية الفعلي وعدم سحب وردية فرع آخر فوق يوم راحة هذا الفرع
    let sched = getScheduledShiftForDate(emp.id, shift.date, state, shift.branchId);
    if (!sched) {
      const fallbackSched = getScheduledShiftForDate(emp.id, shift.date, state, null);
      if (fallbackSched && !isOffDayItem(fallbackSched) && !isNoShiftDayItem(fallbackSched) && fallbackSched.start && (!fallbackSched.branchId || !shift.branchId || isBranchMatch(fallbackSched.branchId, { id: shift.branchId }))) {
        sched = fallbackSched;
      }
    }
    if (!sched || isOffDayItem(sched) || isNoShiftDayItem(sched) || !sched.start) {
      // إذا تحول اليوم إلى راحة أسبوعية أو بدون وردية، يتم تصفير أي واقعة تأخير سابقة لهذا اليوم
      rawIncidentsSource.forEach((inc) => {
        if (!inc) return;
        const isEmp = String(inc.employeeId) === empIdStr || (empCodeStr && (String(inc.employeeCode) === empCodeStr || String(inc.employeeId) === empCodeStr));
        if (isEmp && inc.date === shift.date && inc.id) {
          supersededIncidentIds.push(String(inc.id));
        }
      });
      continue;
    }

    const diffMinutes = calculateLatenessMinutes(sched.start, shift.timeIn);
    if (diffMinutes <= 0) {
      // حضور في الموعد أو مبكر: إلغاء/حذف أي واقعة تأخير سابقة لهذا اليوم
      rawIncidentsSource.forEach((inc) => {
        if (!inc) return;
        const isEmp = String(inc.employeeId) === empIdStr || (empCodeStr && (String(inc.employeeCode) === empCodeStr || String(inc.employeeId) === empCodeStr));
        if (isEmp && inc.date === shift.date && inc.id) {
          supersededIncidentIds.push(String(inc.id));
        }
      });
      continue;
    }

    // فحص ذكي: هل البصمة هي بصمة انصراف عند نهاية الوردية سجلت خطأ كحضور؟
    if (sched.end) {
      const [eH, eM] = sched.end.split(':').map((v) => parseInt(v, 10) || 0);
      const [aH, aM] = shift.timeIn.split(':').map((v) => parseInt(v, 10) || 0);
      let endDiff = Math.abs((aH * 60 + aM) - (eH * 60 + eM));
      if (endDiff > 720) endDiff = 1440 - endDiff;
      // إذا كانت البصمة خلال 60 دقيقة من موعد نهاية الوردية والفارق عن البداية أكثر من 3 ساعات:
      // فهذه بصمة انصراف حتمية وليست بصمة حضور متأخر!
      if (endDiff <= 60 && diffMinutes > 180) continue;
    }

    // تحديد الفئة
    const tier = classifyLateTier(diffMinutes, policy);
    const tierKey = tier.id;

    // فحص ما إذا كان هناك إذن معتمد للموظف في هذا التاريخ أو إذن ملغى بخيار ساعات فقط
    const approvedPerm = isApprovedPermissionForDate(emp.id, shift.date, state);
    const hoursOnlyCancelledPerm = !approvedPerm
      ? findCancelledHoursOnlyPermissionForDate(emp.id, shift.date, state)
      : null;

    const incId = `late_inc_${emp.id}_${shift.date}_${shift.timeIn.replace(':', '')}`;
    const canonicalDateKey = `${emp.id}_${shift.date}`;
    const codeDateKey = emp.code ? `${emp.code}_${shift.date}` : null;
    const shiftKey = shift.id ? `${emp.id}_${shift.id}` : null;
    const shiftCodeKey = (shift.id && emp.code) ? `${emp.code}_${shift.id}` : null;

    // مطابقة ذكية: البحث عن واقعة سابقة بالمعرف المباشر أولاً، ثم بالوردية، ثم بتاريخ اليوم
    const prevInc = existingIncidentsMap.get(incId) ||
      (shiftKey && existingIncidentsByShift.get(shiftKey)) ||
      (shiftCodeKey && existingIncidentsByShift.get(shiftCodeKey)) ||
      existingIncidentsByDate.get(canonicalDateKey) ||
      (codeDateKey && existingIncidentsByDate.get(codeDateKey));
    if (prevInc && prevInc.id && String(prevInc.id) !== incId) {
      supersededIncidentIds.push(String(prevInc.id));
    }

    const effectiveShiftBranchId = shift.branchId || sched.branchId || emp.branchId;
    const branchObj = partition?.branchLookup
      ? (effectiveShiftBranchId ? (partition.branchLookup.exactMap.get(String(effectiveShiftBranchId)) || partition.branchLookup.exactMap.get(String(effectiveShiftBranchId).toLowerCase())) : null)
      : (state.branches || []).find((b) => b && b.id === effectiveShiftBranchId);
    const branchName = branchObj ? branchObj.name : 'الفرع الرئيسي';

    const shiftRequests = empRequestsByDate.get(shift.date) || [];

    // فحص ما إذا كان هناك تظلم معتمد أو إلغاء رسمي للواقعة (O(1) عبر shiftRequests)
    const approvedObjReq = shiftRequests.find(
      (r) =>
        (r.type === 'penalty_objection' || r.type === 'objection') &&
        r.status !== 'cancelled' &&
        !r.isCancelled &&
        r.objection?.status !== 'overridden_by_admin' &&
        (r.status === 'approved' || r.adminApproved || r.objection?.status === 'approved') &&
        (r.penaltyId === incId || r.id === `obj_inc_${incId}` || r.date === shift.date)
    ) || empRequests.find(
      (r) =>
        (r.type === 'penalty_objection' || r.type === 'objection') &&
        r.status !== 'cancelled' &&
        !r.isCancelled &&
        r.objection?.status !== 'overridden_by_admin' &&
        (r.penaltyId === incId || r.id === `obj_inc_${incId}`) &&
        (r.status === 'approved' || r.adminApproved)
    );

    const reactivatedTime = prevInc?.isReactivated && (prevInc.reactivatedAt || prevInc.decisionUpdatedAt || prevInc.modifiedAt)
      ? getDecisionTimestampMs(prevInc)
      : 0;
    const objResolvedTime = approvedObjReq
      ? getDecisionTimestampMs(approvedObjReq.objection?.resolvedAt, approvedObjReq.approvedAt, approvedObjReq.updatedAt, approvedObjReq.createdAt)
      : 0;
    const isObjectionOverriddenByReactivation = Boolean(
      prevInc?.isReactivated &&
      (!approvedObjReq ||
        getDecisionRevision(prevInc) > getDecisionRevision(approvedObjReq) ||
        reactivatedTime >= objResolvedTime)
    );

    const isObjectionApproved = Boolean(
      !isObjectionOverriddenByReactivation &&
      (
        prevInc?.objection?.status === 'approved' ||
        (approvedObjReq && (approvedObjReq.type === 'penalty_objection' || approvedObjReq.objection?.status === 'approved') && (approvedObjReq.status === 'approved' || approvedObjReq.adminApproved))
      )
    );

    // 🛡️ فحص حاسم وشامل: هل الواقعة مجرد سماح تلقائي من النظام للفئة الأولى فقط؟
    // يُستبعد كلياً وبشكل صارم أي واقعة تم إلغاؤها بقرار إداري، أو كانت حالتها ملغاة (cancelled)،
    // أو تحمل مصدر إعفاء إداري، حتى لو احتوى سبب الإلغاء على كلمة «سماح»!
    const isSystemPolicyGrace = Boolean(
      prevInc &&
      prevInc.waiverSource !== 'admin_manual_override' &&
      prevInc.waiverType !== 'admin' &&
      prevInc.status !== 'cancelled' &&
      !prevInc.isCancelled &&
      !prevInc.waived &&
      (
        prevInc.waiverSource === 'system_policy' ||
        prevInc.waiverType === 'system' ||
        String(prevInc.cancellationReason || '').includes('سماح تلقائي من النظام') ||
        String(prevInc.overrideReason || '').includes('سماح تلقائي من النظام') ||
        String(prevInc.actionLabel || '').includes('سماح تلقائي')
      )
    );

    const isPermExemptPrevInc = Boolean(
      prevInc && (
        prevInc.status === 'approved_permission_exempt' ||
        prevInc.waiverSource === 'system_permission' ||
        (
          String(prevInc.cancellationReason || '').includes('إذن معتمد') &&
          prevInc.waiverSource !== 'admin_manual_override' &&
          prevInc.waiverSource !== 'admin_perm_cancel_hours_only'
        )
      )
    );

    const isManualAdminOverride = Boolean(
      prevInc &&
      !isSystemPolicyGrace &&
      !isPermExemptPrevInc &&
      (prevInc.status === 'cancelled' || prevInc.isCancelled === true || prevInc.waived === true || prevInc.waiverSource === 'admin_manual_override' || prevInc.waiverSource === 'admin_perm_cancel_hours_only' || prevInc.actionType === 'grace') &&
      !prevInc.isReactivated
    );

    const matchingCancelledReq = shiftRequests.find(
      (r) =>
        (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_') || (r.type === 'penalty' && (r.penaltyId === incId || r.id === `req_${incId}`))) &&
        (r.status === 'cancelled' || r.isCancelled === true || r.waived === true) &&
        r.status !== 'approved_permission_exempt' &&
        r.waiverSource !== 'system_permission' &&
        (r.cancelledBy || r.modifiedBy || r.cancelledAt || r.waivedAt || (r.cancellationReason && !r.cancellationReason.includes('سماح تلقائي من النظام') && !r.cancellationReason.includes('إذن معتمد')))
    );

    const reqOutranksPrevInc = Boolean(
      matchingCancelledReq && (
        !prevInc?.isReactivated ||
        getDecisionRevision(matchingCancelledReq) > getDecisionRevision(prevInc) ||
        (getDecisionRevision(matchingCancelledReq) === getDecisionRevision(prevInc) && getDecisionTimestampMs(matchingCancelledReq) > reactivatedTime)
      )
    );

    const hasAdminCancelledRequest = Boolean(
      matchingCancelledReq && reqOutranksPrevInc
    );

    // 🛡️ هل الوردية معفاة بإجراء إداري حقيقي موثق ولم يتم تجاوزها بإعادة تفعيل أحدث؟
    const shiftRawWaiver = Boolean(
      shift.latePenaltyWaived === true ||
      (shift.latePenaltyExempt === true && (shift.waiveReason || shift.modifiedBy || shift.cancellationReason || shift.waivedAt) && !String(shift.waiveReason || '').includes('سماح تلقائي')) ||
      isShiftDirectlyExempt
    );
    const shiftSupersededByIncReactivation = Boolean(
      prevInc?.isReactivated &&
      !isIncidentActivelyWaived(prevInc) &&
      (
        getDecisionRevision(prevInc) > getDecisionRevision(shift) ||
        (getDecisionRevision(prevInc) === getDecisionRevision(shift) && reactivatedTime > getDecisionTimestampMs(shift.waivedAt, shift.cancelledAt, shift.updatedAt))
      )
    );
    const hasDocumentedShiftWaiver = shiftRawWaiver && !shiftSupersededByIncReactivation;

    const isReactivatedPermSupersedingWaiver = Boolean(
      approvedPerm &&
      approvedPerm.isReactivated === true &&
      getDecisionRevision(approvedPerm) >= Math.max(getDecisionRevision(prevInc), getDecisionRevision(shift), getDecisionRevision(matchingCancelledReq))
    );

    const isExplicitlyWaived = !isReactivatedPermSupersedingWaiver && Boolean(
      hoursOnlyCancelledPerm ||
      isShiftDirectlyExempt ||
      hasDocumentedShiftWaiver ||
      isManualAdminOverride ||
      isObjectionApproved ||
      hasAdminCancelledRequest
    );

    const isObjectionPending = Boolean(
      !isObjectionApproved &&
      (prevInc?.objection?.status === 'pending' ||
        prevInc?.status === 'objection_pending' ||
        shiftRequests.some(
          (r) =>
            (r.type === 'penalty_objection' || r.type === 'objection') &&
            r.status === 'pending' &&
            (r.penaltyId === incId || r.id === `obj_inc_${incId}` || r.subType === 'lateness')
        ))
    );

    let occurrenceNumber = 0;
    let actionType = 'grace';
    let actionLabel = 'سماح';
    let deductionMins = 0;
    let penaltyAmount = 0;
    let status = 'approved';
    let overrideReason = '';
    let isCancelled = false;
    let cancellationReason = '';
    let objectionData = prevInc?.objection || null;
    let waiverSource = null;
    let waiverType = null;
    let waiverLabel = null;

    // فحص ما إذا كان هناك طلب تعديل شيفت معتمد لهذا الموظف وهذا التاريخ (O(1))
    const approvedShiftAdj = shiftRequests.find(
      (r) =>
        r.type === 'shift_adjustment' &&
        (r.status === 'approved' || r.adminApproved) &&
        (r.date === shift.date || (Array.isArray(r.dates) && r.dates.includes(shift.date)) || (r.schedule && r.schedule[shift.date]))
    );

    // 🛡️ فحص: هل تقدم الموظف بطلب تعديل بصمة رسمي أو طلب بصمة يدوية لهذا التاريخ؟ (O(1))
    const activePunchEditReq = shiftRequests.find((r) => {
      if (!r || r.status === 'rejected' || r.status === 'cancelled' || r.isCancelled || r.rejected || r.adminRejected) return false;
      const isPunchEdit = r.type === 'punch_correction' || r.type === 'manual_punch_request' || r.type === 'attendance_punch' || r.subType === 'administrative_punch_request' || r.subType === 'punch_correction';
      if (!isPunchEdit) return false;
      const rDate = String(r.date || r.startDate || r.punchDate || '').slice(0, 10);
      const rDates = Array.isArray(r.dates) ? r.dates : (r.batchDays ? r.batchDays.map(b => b.date) : []);
      return rDate === shift.date || rDates.includes(shift.date);
    });

    // 🛡️ فحص: هل تم تعديل الوردية أو الجدول الشهري لهذا اليوم صراحة من الإدارة؟
    const isDateExplicitlyChanged = changedDatesSet.has(shift.date);
    const isScheduleTimeChanged = Boolean(
      prevInc && prevInc.scheduledStartTime && sched.start && prevInc.scheduledStartTime !== sched.start
    );

    // 🛡️ فحص حاسم: هل الواقعة الحالية معتمدة ومؤكدة رسمياً من الإدارة وتعديلاً يدوياً مقصوداً؟
    // الجزاءات اليدوية المعدلة صراحة من الإدارة فقط تحتفظ بحصانتها (ما لم يتم تغيير موعد الشيفت أو تعديل اليوم)
    const hasAdminConfirmedPenalty = Boolean(
      prevInc &&
      (prevInc.status === 'overridden' || prevInc.status === 'modified' || prevInc.isManualOverride || prevInc.isConfirmedByAdmin) &&
      !isDateExplicitlyChanged &&
      !isScheduleTimeChanged &&
      !clearPenaltiesOnChangedDates &&
      (parseFloat(prevInc.deductionMinutes) > 0 || parseFloat(prevInc.penaltyAmount) > 0) &&
      !prevInc.isCancelled &&
      prevInc.status !== 'cancelled' &&
      prevInc.objection?.status !== 'approved'
    );

    // 🛡️ احتساب التكرار الزمني الفعلي للفئة وللدورة ككل لجميع وقائع التأخير (بما فيها المستثناة وذات الأذونات)
    tierCounters[tierKey] = (tierCounters[tierKey] || 0) + 1;
    occurrenceNumber = tierCounters[tierKey];
    totalCycleCounter = (totalCycleCounter || 0) + 1;
    const cycleOccurrenceNumber = totalCycleCounter;

    if (isExplicitlyWaived) {
      // 🛡️ صمام الأمان الحاسم: الجزاء معفى أو ملغي رسمياً بقرار إداري ولا يجوز ارتداده إطلاقاً
      actionType = 'grace';
      deductionMins = 0;
      penaltyAmount = 0;
      status = 'cancelled';
      isCancelled = true;
      waiverType = 'admin';

      if (hoursOnlyCancelledPerm) {
        waiverSource = 'admin_perm_cancel_hours_only';
        waiverLabel = '👔 إعفاء تأخير (إلغاء ساعات الإذن فقط)';
        actionLabel = 'إعفاء تأخير (إلغاء ساعات الإذن فقط)';
        cancellationReason = hoursOnlyCancelledPerm.cancellationReason || 'تم إلغاء ساعات الإذن فقط مع الإبقاء على الإعفاء من لائحة التأخير بقرار الإدارة';
        overrideReason = 'إلغاء ساعات الإذن فقط دون التأثير على لائحة التأخيرات';
      } else if (isObjectionApproved) {
        waiverSource = 'admin_objection_approval';
        waiverLabel = '👔 إلغاء بقرار الإدارة (قبول تظلم)';
        actionLabel = 'إلغاء بقرار الإدارة (تظلم)';
        cancellationReason = prevInc?.cancellationReason || approvedObjReq?.reason || 'تم قبول تظلم الموظف وإلغاء الجزاء والخصم التأديبي بقرار الإدارة';
        overrideReason = 'تم قبول تظلم الموظف وإلغاء الخصم بقرار الإدارة العليا';
      } else {
        waiverSource = 'admin_manual_override';
        waiverLabel = '👔 إلغاء بقرار الإدارة (استثناء يدوي)';
        actionLabel = prevInc?.actionLabel?.includes('إلغاء') ? prevInc.actionLabel : 'إلغاء بقرار الإدارة';
        cancellationReason = shift.waiveReason || prevInc?.cancellationReason || prevInc?.overrideReason || 'تم إلغاء الجزاء والخصم باستثناء إداري يدوي';
        overrideReason = shift.waiveReason || prevInc?.overrideReason || (prevInc?.modifiedBy ? `استثناء إداري يدوي بواسطة (${typeof prevInc.modifiedBy === 'object' ? prevInc.modifiedBy.userName || prevInc.modifiedBy.name : prevInc.modifiedBy})` : 'استثناء إداري معتمد');
      }
    } else if (hasAdminConfirmedPenalty) {
      occurrenceNumber = prevInc.occurrenceNumber || occurrenceNumber;
      tierCounters[tierKey] = Math.max(tierCounters[tierKey] || 0, occurrenceNumber);
      actionType = prevInc.actionType || 'deduction';
      actionLabel = prevInc.actionLabel || `خصم ${prevInc.deductionMinutes} دقيقة`;
      deductionMins = parseFloat(prevInc.deductionMinutes) || 0;
      penaltyAmount = parseFloat(prevInc.penaltyAmount) || computeLatenessFinancialAmount(deductionMins, emp, effectiveShiftBranchId, state, shift?.date);
      status = (prevInc.status === 'modified' || prevInc.isManualOverride) ? 'modified' : 'approved';
      overrideReason = prevInc.overrideReason || '';
      waiverSource = null;
      waiverType = null;
      waiverLabel = null;
    } else if (approvedPerm) {
      // ✅ تم إلغاء الخصم والجزاء لوجود إذن معتمد رسمي مع تثبيت التكرار بالدورة
      actionType = 'grace';
      actionLabel = `سماح (${approvedPerm.permType === 'early' ? 'إذن خروج مبكر' : 'إذن تأخير'})`;
      deductionMins = 0;
      penaltyAmount = 0;
      status = 'approved_permission_exempt';
      waiverSource = 'system_permission';
      waiverType = 'system';
      waiverLabel = '🤖 سماح تلقائي من النظام (إذن رسمي معتمد)';
      overrideReason = `تم إلغاء الجزاء والخصم تلقائياً لوجود إذن معتمد (${approvedPerm.permType === 'early' ? 'إذن خروج مبكر' : 'إذن تأخير'} من ${approvedPerm.startTime || '—'} إلى ${approvedPerm.endTime || '—'})${approvedPerm.reason ? ' - سبب الإذن: ' + approvedPerm.reason : ''}`;
    } else if (activePunchEditReq) {
      // 🌟 تم إسقاط الجزاء تلقائياً لتقديم طلب تعديل بصمة رسمي
      actionType = 'grace';
      actionLabel = 'سماح تلقائي (طلب تعديل بصمة)';
      deductionMins = 0;
      penaltyAmount = 0;
      status = 'cancelled';
      isCancelled = true;
      waiverSource = 'system_punch_edit';
      waiverType = 'system';
      waiverLabel = '🤖 سماح تلقائي من النظام (طلب تعديل بصمة)';
      cancellationReason = `تم إلغاء الجزاء تلقائياً لتقديم طلب تعديل بصمة رسمي (${activePunchEditReq.id || ''})`;
      overrideReason = 'تم إلغاء جزاء التأخير تلقائياً لتقديم طلب تعديل بصمة جاري أو معتمد';
    } else if (approvedShiftAdj && (approvedShiftAdj.waivePenalty === true || approvedShiftAdj.actionType === 'waive_lateness')) {
      // 🔄 تم إلغاء الجزاء صراحة بناءً على إعفاء جزاءات خاص بطلب تعديل الشيفت
      actionType = 'grace';
      actionLabel = 'سماح تلقائي (تعديل موعد الشيفت)';
      deductionMins = 0;
      penaltyAmount = 0;
      status = 'cancelled';
      isCancelled = true;
      waiverSource = 'system_shift_adjustment';
      waiverType = 'system';
      waiverLabel = '🤖 سماح تلقائي من النظام (تعديل موعد الشيفت)';
      cancellationReason = `تم إلغاء الجزاء لاعتماد طلب تعديل الشيفت (${approvedShiftAdj.id || ''})`;
      overrideReason = 'تم اعتماد تعديل موعد الشيفت وإلغاء أي جزاء تأخير';
    } else {
      // جلب قاعدة الجزاء المقابلة لرقم التكرار الحالي وفق نصوص اللائحة
      // 🛡️ ملاحظة: في حال وجود طلب تعديل شيفت، تم احتساب diffMinutes مقارنة بموعد الشيفت الموافق عليه
      const rule = getPenaltyForOccurrence(tier, occurrenceNumber);

      const isOverridden = Boolean(
        prevInc &&
        (prevInc.status === 'overridden' || (prevInc.status === 'modified' && prevInc.isManualOverride)) &&
        !prevInc.isCancelled &&
        prevInc.status !== 'cancelled' &&
        (parseFloat(prevInc.deductionMinutes) > 0 || parseFloat(prevInc.penaltyAmount) > 0)
      );
      actionType = isOverridden ? prevInc.actionType : rule.action;
      deductionMins = isOverridden ? (parseFloat(prevInc.deductionMinutes) || 0) : (rule.deductionMinutes || 0);

      if (actionType === 'grace' || deductionMins === 0) {
        waiverSource = 'system_policy';
        waiverType = 'system';
        waiverLabel = '🤖 سماح تلقائي من النظام (وفق اللائحة)';
        actionLabel = `سماح تلقائي (لائحة - المرة #${occurrenceNumber})`;
        overrideReason = `سماح تلقائي من النظام وفق نصوص لائحة الجزاءات (المرة #${occurrenceNumber} من فئة ${tier.label} بدون خصم مالي)${approvedShiftAdj ? ` - بعد تعديل الشيفت لموعد (${sched.start})` : ''}`;
      } else {
        waiverSource = null;
        waiverType = null;
        waiverLabel = null;
        actionLabel = isOverridden ? prevInc.actionLabel : rule.label;
        if (approvedShiftAdj) {
          overrideReason = `تأخير ${diffMinutes} دقيقة عن موعد الشيفت المعتمد (${sched.start}) بعد تعديل الشيفت (${approvedShiftAdj.id || ''})`;
        } else {
          overrideReason = prevInc?.overrideReason || '';
        }
      }

      if (isOverridden) {
        penaltyAmount = parseFloat(prevInc.penaltyAmount) || computeLatenessFinancialAmount(deductionMins, emp, effectiveShiftBranchId, state, shift?.date);
      } else if (rule.action === 'deduction' && deductionMins > 0) {
        penaltyAmount = computeLatenessFinancialAmount(deductionMins, emp, effectiveShiftBranchId, state, shift?.date);
      } else {
        penaltyAmount = 0;
      }

      status = isObjectionPending ? 'objection_pending' : (isOverridden ? 'modified' : (prevInc?.status === 'modified' ? 'modified' : 'approved'));
      isCancelled = false;
      cancellationReason = '';
      if (isObjectionPending) {
        objectionData = prevInc?.objection || { status: 'pending', submittedAt: new Date().toISOString() };
      }
    }

    const isIncidentWaived = Boolean(isCancelled || status === 'cancelled' || isExplicitlyWaived);
    const isIncidentReactivated = Boolean(!isIncidentWaived && prevInc?.isReactivated);
    const resolvedDecisionSource = isObjectionApproved
      ? 'admin_objection'
      : (isManualAdminOverride
        ? 'admin_manual'
        : (approvedPerm
          ? 'system_permission'
          : (activePunchEditReq
            ? 'system_punch_edit'
            : ((approvedShiftAdj && (approvedShiftAdj.waivePenalty === true || approvedShiftAdj.actionType === 'waive_lateness'))
              ? 'system_shift_adjustment'
              : (hasAdminConfirmedPenalty || status === 'modified' || prevInc?.isManualOverride
                ? 'admin_manual'
                : (isIncidentReactivated ? 'admin_reactivated' : 'system_policy'))))));

    const preservedDecisionRevision = Math.max(
      getDecisionRevision(prevInc),
      getDecisionRevision(shift),
      getDecisionRevision(matchingCancelledReq)
    );
    const hasMaterialChange = !prevInc ||
      prevInc.status !== status ||
      Boolean(prevInc.isCancelled) !== isCancelled ||
      Number(prevInc.deductionMinutes || 0) !== deductionMins ||
      Number(prevInc.penaltyAmount || 0) !== penaltyAmount ||
      Number(prevInc.occurrenceNumber || 0) !== occurrenceNumber;
    const preservedUpdatedAt = hasMaterialChange
      ? (prevInc?.decisionUpdatedAt || prevInc?.updatedAt || new Date().toISOString())
      : (prevInc?.updatedAt || prevInc?.modifiedAt || prevInc?.createdAt || shift.updatedAt || new Date().toISOString());

    const incident = {
      id: incId,
      employeeId: emp.id,
      employeeCode: emp.code || '',
      employeeName: emp.name || '',
      jobTitle: emp.jobTitle || '',
      branchId: effectiveShiftBranchId,
      branchName: branchName,
      shiftId: shift.id,
      date: shift.date,
      scheduledStartTime: sched.start,
      actualPunchInTime: shift.timeIn,
      lateMinutes: diffMinutes,
      tierId: tier.id,
      tierKey: tier.key || tier.id,
      tierName: tier.name,
      tierColor: tier.color,
      occurrenceNumber: occurrenceNumber,
      cycleOccurrenceNumber: cycleOccurrenceNumber,
      waiverSource: waiverSource,
      waiverType: waiverType,
      waiverLabel: waiverLabel,
      actionType: actionType,
      actionLabel: actionLabel,
      deductionMinutes: deductionMins,
      deductionHours: Math.round((deductionMins / 60) * 100) / 100,
      penaltyAmount: penaltyAmount,
      payrollCycleId: payrollCycleId || shift.date.slice(0, 7),
      status: status,
      isCancelled: isCancelled,
      waived: Boolean(isCancelled || status === 'cancelled' || shift.latePenaltyWaived || isExplicitlyWaived),
      isReactivated: isIncidentReactivated,
      reactivatedAt: isIncidentReactivated ? (prevInc?.reactivatedAt || prevInc?.modifiedAt || null) : null,
      isManualOverride: Boolean(!isIncidentWaived && (prevInc?.isManualOverride || status === 'modified' || status === 'overridden')),
      isConfirmedByAdmin: Boolean(!isIncidentWaived && (prevInc?.isConfirmedByAdmin || isIncidentReactivated)),
      cancellationReason: cancellationReason,
      objection: isObjectionOverriddenByReactivation ? null : objectionData,
      overrideReason: overrideReason,
      permissionRequestId: approvedPerm ? approvedPerm.id : null,
      acknowledgedByAdmin: Boolean(prevInc?.acknowledgedByAdmin || shift.isManual || shift.manualPunch || shift.createdBy === 'admin' || shift.creatorRole === 'admin'),
      isAdminCreated: Boolean(prevInc?.isAdminCreated || shift.createdBy === 'admin' || shift.creatorRole === 'admin'),
      creatorRole: (prevInc?.creatorRole || shift.creatorRole || (shift.createdBy === 'admin' ? 'admin' : undefined)),
      read: prevInc ? Boolean(prevInc.read) : Boolean(shift.isManual || shift.manualPunch || shift.createdBy === 'admin' || shift.creatorRole === 'admin'),
      readAt: prevInc?.readAt || null,
      modifiedBy: prevInc?.modifiedBy || null,
      modifiedAt: prevInc?.modifiedAt || null,
      cancelledBy: isIncidentWaived ? (prevInc?.cancelledBy || (!isObjectionApproved && prevInc?.modifiedBy ? prevInc.modifiedBy : null)) : null,
      cancelledAt: isIncidentWaived ? (prevInc?.cancelledAt || (!isObjectionApproved && prevInc?.modifiedAt ? prevInc.modifiedAt : null)) : null,
      waivedAt: isIncidentWaived ? (prevInc?.waivedAt || prevInc?.cancelledAt || null) : null,
      decisionSource: resolvedDecisionSource,
      ...(preservedDecisionRevision > 0 ? { decisionRevision: preservedDecisionRevision } : {}),
      ...(prevInc?.decisionUpdatedAt ? { decisionUpdatedAt: prevInc.decisionUpdatedAt } : {}),
      createdAt: prevInc?.createdAt || new Date().toISOString(),
      updatedAt: preservedUpdatedAt
    };

    newIncidents.push(incident);
  }

  // 🛡️ صمام الأمان الذهبي: الحفاظ على أي جزاءات إدارية معتمدة مسبقاً أو ملغاة للموظف لم تتطابق مع شفت جديد
  rawIncidentsSource.forEach((oldInc) => {
    if (!oldInc) return;
    const isEmp = String(oldInc.employeeId) === empIdStr || (empCodeStr && (String(oldInc.employeeCode) === empCodeStr || String(oldInc.employeeId) === empCodeStr));
    if (!isEmp) return;
    if (cycleFilterFn && !cycleFilterFn(oldInc.date)) return;

    // هل تم تضمين واقعة لهذا التاريخ ونفس الفرع في newIncidents؟
    const alreadyIncluded = newIncidents.some(
      (ni) => ni.date === oldInc.date && String(ni.branchId || '') === String(oldInc.branchId || '')
    );
    const isSuperseded = supersededIncidentIds.includes(String(oldInc.id));

    if (!alreadyIncluded && !isSuperseded) {
      newIncidents.push(oldInc);
    }
  });

  newIncidents.sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  if (skipRequestsRebuild) {
    return {
      incidents: newIncidents,
      updatedRequests: state.requests || []
    };
  }

  // 2. تحديث الطلبات والتسويات (Requests) لتعكس الجزاءات المحدثة
  const existingReqs = state.requests || [];
  const otherReqs = existingReqs.filter(
    (r) => !((String(r.employeeId) === empIdStr || (empCodeStr && (String(r.employeeCode) === empCodeStr || String(r.employeeId) === empCodeStr))) && (r.subType === 'lateness' || r.type === 'late_penalty' || (r.type === 'penalty' && (String(r.id).startsWith('req_late_') || (typeof r.ruleTitle === 'string' && r.ruleTitle.includes('تأخير'))))) && (!cycleFilterFn || cycleFilterFn(r.date)))
  );

  // تجميع تواريخ الوقائع المعفاة أو الملغاة رسمياً لهذا الموظف (استبعاد أي سماح لائحي طبيعي غير معفى إدارياً)
  const waivedDates = new Set(
    newIncidents
      .filter((inc) => (inc.status === 'cancelled' || inc.isCancelled || inc.waived) && inc.waiverSource !== 'system_policy')
      .map((inc) => inc.date)
  );

  // تحديث أي طلبات سابقة للموظف مطابقة للتواريخ المعفاة لتصبح ملغاة ومصفرة فورياً
  const processedOtherReqs = otherReqs.map((r) => {
    const isEmp = (String(r.employeeId) === empIdStr || (empCodeStr && (String(r.employeeCode) === empCodeStr || String(r.employeeId) === empCodeStr)));
    if (isEmp && r.date && waivedDates.has(r.date)) {
      const isLateReq = r.subType === 'lateness' || r.type === 'late_penalty' || r.type === 'penalty' || String(r.id).startsWith('req_late_');
      if (isLateReq) {
        return {
          ...r,
          status: 'cancelled',
          isCancelled: true,
          waived: true,
          amount: 0,
          deductionMinutes: 0,
          impactVal: 0,
          cancellationReason: r.cancellationReason || 'تم إلغاء الجزاء بقرار الإدارة'
        };
      }
    }
    return r;
  });

  const existingReqById = new Map();
  existingReqs.forEach((r) => {
    if (r && r.id) existingReqById.set(String(r.id), r);
  });

  // 🛡️ الإبقاء على طلبات الجزاءات الملغاة/المعفاة بالحالة 'cancelled' بدلاً من حذفها صامتاً (لمنع Requests Guard بالسيرفر من إحياء النسخة المعتمدة القديمة!)
  const newLateRequests = newIncidents
    .filter((inc) => {
      if (!inc) return false;
      const isWaivedOrCancelled = inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.status === 'approved_permission_exempt';
      if (isWaivedOrCancelled) {
        const hadPrevReq = existingReqById.has(`req_${inc.id}`);
        const isExplicitAdminCancel = Boolean(inc.waiverType === 'admin' || inc.waiverSource === 'admin_manual_override' || inc.waiverSource === 'admin_objection_approval' || inc.isCancelled || inc.waived);
        return hadPrevReq || isExplicitAdminCancel;
      }
      return inc.objection?.status !== 'approved' && inc.actionType !== 'grace' && (inc.deductionMinutes > 0 || inc.penaltyAmount > 0);
    })
    .map((inc) => {
      const existingReq = existingReqById.get(`req_${inc.id}`);
      const isWaivedOrCancelled = Boolean(
        inc.status === 'cancelled' ||
        inc.isCancelled ||
        inc.waived ||
        inc.status === 'approved_permission_exempt'
      );
      const rev = Math.max(getDecisionRevision(inc), getDecisionRevision(existingReq));
      return {
        ...(existingReq || {}),
        id: `req_${inc.id}`,
        employeeId: inc.employeeId,
        employeeName: inc.employeeName,
        employeeCode: inc.employeeCode,
        jobTitle: inc.jobTitle,
        branchId: inc.branchId,
        branchName: inc.branchName,
        type: 'penalty',
        subType: 'lateness',
        ruleTitle: `جزاء تأخير: ${inc.tierName} (${inc.lateMinutes} دقيقة - المرة ${inc.occurrenceNumber})`,
        impactType: 'time_deduction',
        deductionMinutes: isWaivedOrCancelled ? 0 : inc.deductionMinutes,
        impactVal: isWaivedOrCancelled ? 0 : inc.deductionMinutes,
        amount: isWaivedOrCancelled ? 0 : inc.penaltyAmount,
        scheduledStart: inc.scheduledStartTime,
        actualIn: inc.actualPunchInTime,
        latenessMinutes: inc.lateMinutes,
        occurrenceNumber: inc.occurrenceNumber,
        suggestedAction: inc.actionLabel,
        reason: `تأخر الموظف بمقدار ${inc.lateMinutes} دقيقة عن موعد ورديته المحدد (${inc.scheduledStartTime}). المرة رقم ${inc.occurrenceNumber} في ${inc.tierName}.`,
        details: `${inc.actionLabel} | دقائق الخصم: ${isWaivedOrCancelled ? 0 : inc.deductionMinutes} دقيقة (${isWaivedOrCancelled ? 0 : inc.penaltyAmount} ج.م)`,
        date: inc.date,
        payrollCycleId: inc.payrollCycleId,
        createdAt: inc.createdAt,
        updatedAt: inc.updatedAt || existingReq?.updatedAt || inc.createdAt,
        ...(rev > 0 ? { decisionRevision: rev } : {}),
        ...(inc.decisionUpdatedAt ? { decisionUpdatedAt: inc.decisionUpdatedAt } : {}),
        targetApproval: 'admin_only',
        branchApproved: !isWaivedOrCancelled,
        adminApproved: !isWaivedOrCancelled && (['approved', 'modified', 'overridden'].includes(inc.status) || Boolean(inc.isReactivated)),
        status: isWaivedOrCancelled ? 'cancelled' : (inc.status || 'approved'),
        isCancelled: isWaivedOrCancelled,
        waived: isWaivedOrCancelled,
        isReactivated: isWaivedOrCancelled ? false : Boolean(inc.isReactivated),
        reactivatedAt: isWaivedOrCancelled ? null : (inc.reactivatedAt || null),
        cancelledAt: isWaivedOrCancelled ? (inc.cancelledAt || inc.waivedAt || existingReq?.cancelledAt || inc.updatedAt) : null,
        waivedAt: isWaivedOrCancelled ? (inc.waivedAt || inc.cancelledAt || existingReq?.waivedAt || inc.updatedAt) : null,
        cancelledBy: isWaivedOrCancelled ? (inc.cancelledBy?.userName || inc.cancelledBy || existingReq?.cancelledBy || 'الإدارة العليا') : null,
        cancellationReason: isWaivedOrCancelled ? (inc.cancellationReason || existingReq?.cancellationReason || 'تم إلغاء الجزاء بقرار الإدارة') : '',
        objection: isWaivedOrCancelled ? (inc.objection || existingReq?.objection || null) : null,
        isManualOverride: Boolean(!isWaivedOrCancelled && inc.isManualOverride),
        modifiedBy: inc.modifiedBy || existingReq?.modifiedBy || null,
        modifiedAt: inc.modifiedAt || existingReq?.modifiedAt || null,
        read: Boolean(inc.read || inc.acknowledgedByAdmin || inc.isAdminCreated),
        hiddenFromAdmin: Boolean(inc.acknowledgedByAdmin || inc.isAdminCreated),
        isAdminCreated: Boolean(inc.isAdminCreated),
        creatorRole: inc.isAdminCreated ? 'admin' : undefined,
        source: 'late_penalty_engine'
      };
    });

  // 🛡️ تجميع وتحديث الورديات الخاصة بالموظف لتصفير خصومات الحضور المبكر وتحديث دقائق التأخير
  const currentShifts = state.shifts || [];
  const updatedShifts = currentShifts.map((s) => {
    if (!s) return s;
    const isEmp = String(s.employeeId) === empIdStr || (empCodeStr && (String(s.employeeCode) === empCodeStr || String(s.employeeId) === empCodeStr));
    if (!isEmp) return s;
    if (cycleFilterFn && !cycleFilterFn(s.date)) return s;

    const matchingInc = newIncidents.find(inc => {
      if (!inc) return false;
      if (s.id && inc.shiftId && String(inc.shiftId) === String(s.id)) return true;
      return inc.date === s.date && (!inc.branchId || !s.branchId || String(inc.branchId) === String(s.branchId));
    });

    if (matchingInc) {
      const isMatchingWaived = Boolean(
        (matchingInc.status === 'cancelled' || matchingInc.isCancelled || matchingInc.waived) &&
        matchingInc.waiverSource !== 'system_policy' &&
        matchingInc.waiverType !== 'system'
      );
      const rev = Math.max(getDecisionRevision(s), getDecisionRevision(matchingInc));
      return {
        ...s,
        scheduledStart: matchingInc.scheduledStartTime || s.scheduledStart,
        lateMinutes: matchingInc.lateMinutes || 0,
        latenessMinutes: matchingInc.lateMinutes || 0,
        penaltyAmount: matchingInc.penaltyAmount || 0,
        latePenaltyExempt: isMatchingWaived,
        latePenaltyWaived: isMatchingWaived,
        ...(rev > 0 ? { decisionRevision: rev } : {}),
        ...(isMatchingWaived ? {} : { waiveReason: '', waivedAt: null, cancellationReason: '' }),
        ...(matchingInc.isReactivated && !isMatchingWaived
          ? { isReactivated: true, latePenaltyReactivated: true, reactivatedAt: matchingInc.reactivatedAt || s.reactivatedAt || matchingInc.modifiedAt || null }
          : (isMatchingWaived ? { isReactivated: false, latePenaltyReactivated: false, reactivatedAt: null } : {}))
      };
    }

    // إذا لم تكن هناك واقعة جديدة للشفت، فإما أنه يوم راحة / بدون وردية أو حضر مبكراً
    let sched = getScheduledShiftForDate(emp.id, s.date, state, s.branchId);
    if (!sched) {
      const fallbackSched = getScheduledShiftForDate(emp.id, s.date, state, null);
      if (fallbackSched && !isOffDayItem(fallbackSched) && !isNoShiftDayItem(fallbackSched) && fallbackSched.start && (!fallbackSched.branchId || !s.branchId || isBranchMatch(fallbackSched.branchId, { id: s.branchId }))) {
        sched = fallbackSched;
      }
    }

    const schedStart = sched?.start;
    const isEarlyOrOnTime = schedStart && s.timeIn && calculateLatenessMinutes(schedStart, s.timeIn) <= 0;
    const isOff = !sched || isOffDayItem(sched) || isNoShiftDayItem(sched);

    if (isEarlyOrOnTime || isOff) {
      return {
        ...s,
        scheduledStart: schedStart || s.scheduledStart,
        lateMinutes: 0,
        latenessMinutes: 0,
        penaltyAmount: 0,
        latePenaltyExempt: true
      };
    }

    return s;
  });

  return {
    incidents: newIncidents,
    updatedRequests: [...newLateRequests, ...processedOtherReqs],
    supersededIncidentIds,
    updatedShifts
  };
}

/**
 * 🌟 إعادة احتساب وتسوية وقائع وجزاءات التأخير لفرع كامل (أو جميع الفروع) لدورة محددة
 * ومطابقة كافة الجداول الشهرية والبصمات والورديات والطلبات ذرياً
 */
export function reconcileBranchCycleLateness({
  branchId = null,
  cycleMonth = null,
  state
}) {
  if (!state) return { updatedState: state, count: 0, incidentsCount: 0 };

  const targetCycle = cycleMonth || new Date().toISOString().slice(0, 7);
  const cycleFilterFn = createDatePredicate({
    filterMode: 'month',
    selectedMonth: targetCycle,
    orgSettings: state.orgSettings
  });

  const employees = state.employees || [];
  const targetEmployees = employees.filter((emp) => {
    if (!emp || isVariableScheduleEmployee(emp)) return false;
    if (branchId) {
      const bStr = String(branchId);
      const hasDirect = String(emp.branchId) === bStr;
      const hasInBranchesDetails = Array.isArray(emp.branchesDetails) && emp.branchesDetails.some(b => b && (String(b.branchId) === bStr || String(b.id) === bStr));
      return hasDirect || hasInBranchesDetails;
    }
    return true;
  });

  let currentState = { ...state };
  let allNewIncidents = [];
  const otherCyclesIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc || !inc.date) return false;
    if (cycleFilterFn(inc.date)) {
      if (branchId && inc.branchId && String(inc.branchId) !== String(branchId)) return true;
      return false;
    }
    return true;
  });

  targetEmployees.forEach((emp) => {
    try {
      const res = recalculateEmployeeCycleLateness({
        employeeId: emp.id,
        cycleFilterFn,
        state: currentState,
        payrollCycleId: targetCycle
      });
      allNewIncidents.push(...(res.incidents || []));
      currentState = {
        ...currentState,
        requests: res.updatedRequests || currentState.requests,
        shifts: res.updatedShifts || currentState.shifts
      };
    } catch (e) {
      console.warn(`Error reconciling lateness for emp ${emp.id}:`, e);
    }
  });

  const finalIncidents = [...otherCyclesIncidents, ...allNewIncidents];
  const updatedState = {
    ...currentState,
    lateIncidents: finalIncidents
  };

  return {
    updatedState,
    count: targetEmployees.length,
    incidentsCount: allNewIncidents.length
  };
}

// ── سياسة وضوابط الأذونات الافتراضية ──
export const DEFAULT_PERMISSION_POLICY = {
  maxHoursPerPermission: 2, // الحد الأقصى لساعات الإذن للمرة الواحدة (2 ساعة)
  maxPermissionsPerMonth: 2, // الحد الأقصى لعدد مرات الإذن شهرياً للموظف (2 مرات)
  requireReason: true,
  allowExceptions: true,
  autoAdjustPunches: true,
  autoWaiveLatePenalties: true
};

/**
 * حساب صافي الساعات الفعلية المستحقة للوردية مع تحصين ضد أخطاء البصمات المزدوجة والتسمم بـ NaN
 * تم توحيدها واعتمادها من المحرك المركزي Authoritative Work Hours Engine
 */
export function getEffectiveShiftHours(shift, state) {
  return getAuthoritativeShiftHours(shift, state);
}

/**
 * المحرك المركزي الموحد لحساب وتفصيل ساعات الوردية:
 * 1. يحسب صافي ساعات العمل الفعلية المجردة (actualWorkedHours) من وقت الدخول إلى الخروج مع حماية البصمة المزدوجة وخصم البريك.
 * 2. يقسم الساعات إلى: أساسي مقرّر (regularHours) وإضافي (overtimeHours).
 * 3. يحدد بدقة حالة الاعتماد للإضافي (overtimeStatus): approved | pending | rejected | none.
 * 4. يحدد الساعات المستحقة للصرف المالي الفعلي (payableHours).
 * 5. يوفر نصوصاً وشارات دقيقة للعرض في كافة الجداول والشاشات لمنع اختفاء أي دقيقة عمل للموظف.
 */
export function getShiftHoursMetrics(shift, state) {
  return calculateShiftMetrics(shift, state);
}

const PERMISSION_NOTE_PREFIXES = ['⏰ تم اعتماد', '⏰ تم تعديل البصمة', '⏰ تم إعادة تفعيل', '🚫 إذن ملغى'];

function stripPermissionShiftNoteSegments(notes) {
  if (!notes) return '';
  return String(notes)
    .split(' | ')
    .map((s) => s.trim())
    .filter((seg) => seg && !PERMISSION_NOTE_PREFIXES.some((p) => seg.startsWith(p)))
    .join(' | ');
}

function resolvePermissionHoursValue(perm) {
  if (!perm) return 0;
  let permHours = parseFloat(perm.hours) || 0;
  if (!permHours && perm.durationMinutes) {
    permHours = Math.round((perm.durationMinutes / 60) * 100) / 100;
  }
  if (!permHours && perm.startTime && perm.endTime) {
    const [h1, m1] = String(perm.startTime).split(':').map(Number);
    const [h2, m2] = String(perm.endTime).split(':').map(Number);
    if (!isNaN(h1) && !isNaN(h2)) {
      let diff = (h1 === h2 && (m1 || 0) === (m2 || 0)) ? 0 : ((h2 * 60 + (m2 || 0)) - (h1 * 60 + (m1 || 0)));
      if (diff < 0) diff += 24 * 60;
      permHours = Math.round((diff / 60) * 100) / 100;
    }
  }
  return permHours;
}

function resolvePermissionDateStr(perm) {
  if (!perm) return '';
  return String(
    perm.date || perm.startDate || perm.reqDate || perm.effectiveDate || (perm.createdAt ? perm.createdAt.slice(0, 10) : '')
  ).slice(0, 10);
}

function resolveEmployeeIdentityContext(perm, state) {
  const emp = (state.employees || []).find(
    (e) =>
      e &&
      (String(e.id) === String(perm.employeeId) ||
        (perm.employeeCode && String(e.code) === String(perm.employeeCode)))
  );
  const empIdSet = new Set(
    [perm.employeeId, perm.employeeCode, emp?.id, emp?.code]
      .filter(Boolean)
      .map((v) => String(v).trim())
  );
  const isEmpMatch = (itemEmpId, itemEmpCode) => {
    const a = itemEmpId ? String(itemEmpId).trim() : '';
    const b = itemEmpCode ? String(itemEmpCode).trim() : '';
    return (a && empIdSet.has(a)) || (b && empIdSet.has(b));
  };
  return { emp, empIdSet, isEmpMatch };
}

function appendPermissionAuditEntry(record, entry) {
  const history = Array.isArray(record?.actionHistory) ? record.actionHistory : [];
  return [...history, entry];
}

function updatePermissionAcrossAllArrays(state, isTargetPerm, buildPatch) {
  const mapList = (arr) =>
    Array.isArray(arr)
      ? arr.map((r) => (isTargetPerm(r) ? { ...r, ...buildPatch(r) } : r))
      : arr;
  return {
    requests: mapList(state.requests || []),
    permissionRequests: mapList(state.permissionRequests || []),
    permissions: mapList(state.permissions || [])
  };
}

function rebuildEmployeeLatenessAfterPermissionChange({
  stateForRecalc,
  targetEmpId,
  isEmpMatch,
  permDate,
  nextRev,
  nowIso,
  markDateAsReactivated = false
}) {
  let updatedLateIncidents = stateForRecalc.lateIncidents || [];
  let updatedRequests = stateForRecalc.requests || [];

  if (!targetEmpId) {
    return { updatedLateIncidents, updatedRequests };
  }

  try {
    const recalcRes = recalculateEmployeeCycleLateness({
      employeeId: targetEmpId,
      changedDates: permDate ? [permDate] : null,
      cycleFilterFn: null,
      state: stateForRecalc,
      payrollCycleId: (permDate || new Date().toISOString()).slice(0, 7)
    });

    let empIncidents = recalcRes.incidents || [];
    if (markDateAsReactivated && permDate) {
      empIncidents = empIncidents.map((inc) => {
        if (!inc || String(inc.date || '').slice(0, 10) !== permDate) return inc;
        if (inc.status === 'cancelled' || inc.isCancelled || inc.waived) return inc;
        return {
          ...inc,
          isReactivated: true,
          reactivatedAt: nowIso,
          decisionRevision: Math.max(getDecisionRevision(inc), nextRev),
          decisionUpdatedAt: nowIso,
          decisionSource: inc.waiverType === 'system' ? 'system_policy' : 'admin_reactivated',
          overrideReason: inc.overrideReason || 'إعادة احتساب التأخير بعد إلغاء الإذن'
        };
      });
    }

    const incidentIds = new Set(empIncidents.map((i) => i.id));
    updatedLateIncidents = [
      ...(stateForRecalc.lateIncidents || []).filter(
        (i) => !incidentIds.has(i.id) && !isEmpMatch(i.employeeId, i.employeeCode)
      ),
      ...empIncidents
    ];

    if (Array.isArray(recalcRes.updatedRequests)) {
      updatedRequests = recalcRes.updatedRequests.map((r) => {
        if (!r || !markDateAsReactivated || !permDate) return r;
        const isLateReq = r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id || '').startsWith('req_late_inc_');
        if (isLateReq && isEmpMatch(r.employeeId, r.employeeCode) && String(r.date || '').slice(0, 10) === permDate && !r.isCancelled) {
          return {
            ...r,
            isReactivated: true,
            reactivatedAt: nowIso,
            decisionRevision: Math.max(getDecisionRevision(r), nextRev),
            decisionUpdatedAt: nowIso
          };
        }
        return r;
      });
    }
  } catch (err) {
    console.error('Error recalculating lateness after permission state change:', err);
  }

  return { updatedLateIncidents, updatedRequests };
}

/**
 * يقوم بمزامنة الأذونات المعتمدة مع سجل البصمات (shifts):
 * 1. تعويض ساعات الإذن المعتمدة في صافي ساعات العمل لليوم المعني.
 * 2. وضع إشعار وملاحظة واضحة على البصمة بأنها معدلة بإذن معتمد.
 * 3. تمكين ظهورها في شاشات الإدارة والفرع والموظف.
 */
export function applyApprovedPermissionsToShifts(stateOrPerms, maybeShifts, maybeBylaws, maybeEmps) {
  let state;
  if (Array.isArray(stateOrPerms)) {
    state = {
      requests: stateOrPerms,
      shifts: maybeShifts || [],
      bylaws: maybeBylaws || {},
      employees: maybeEmps || []
    };
  } else {
    state = stateOrPerms;
  }

  if (!state || !state.shifts) return state?.shifts || [];

  return (state.shifts || []).map((shift) => {
    if (!shift.employeeId || !shift.date) return shift;
    const perm = isApprovedPermissionForDate(shift.employeeId, shift.date, state);
    if (!perm) return shift;

    const isUnpaid = perm.compensationType === 'unpaid' || perm.isUnpaid === true || perm.isUnpaidPermission === true;
    const permHours = resolvePermissionHoursValue(perm);

    const permTypeLabel = perm.permType === 'early' ? 'إذن انصراف مبكر' : (perm.isExceptional ? 'إذن استثنائي معتمد' : 'إذن تأخير عن الوردية');
    const actionPrefix = perm.isReactivated ? '⏰ تم إعادة تفعيل' : '⏰ تم اعتماد';
    const compLabel = isUnpaid ? ' [غير مدفوع الأجر - إعفاء من الجزاء فقط دون احتساب ساعات]' : ' [مدفوع الأجر ومحتسب ضمن ساعات العمل]';
    const noteText = `${actionPrefix} ${permTypeLabel}${compLabel} (${perm.startTime || '—'} إلى ${perm.endTime || '—'}) [${permHours} س]${perm.reason ? ' - ' + perm.reason : ''}`;

    const baseMetrics = calculateShiftMetrics(shift, state);
    const baseRawHours = shift._baseRawHours !== undefined ? (parseFloat(shift._baseRawHours) || 0) : baseMetrics.actualWorkedHours;
    const effectiveHours = getEffectiveShiftHours({ ...shift, _baseRawHours: baseRawHours }, state);
    const preservedNotes = stripPermissionShiftNoteSegments(shift.notes);

    return {
      ...shift,
      _baseRawHours: baseRawHours,
      hours: effectiveHours,
      workHours: effectiveHours,
      netHours: effectiveHours,
      actualWorkedHours: isUnpaid ? effectiveHours : Math.max(0, Math.round((effectiveHours - permHours) * 100) / 100),
      hasApprovedPermission: true,
      isUnpaidPermission: isUnpaid,
      compensationType: isUnpaid ? 'unpaid' : 'paid',
      permissionId: perm.id,
      permissionType: perm.permType || 'late',
      permissionHours: isUnpaid ? 0 : permHours,
      unpaidPermissionHours: isUnpaid ? permHours : 0,
      permissionTimeRange: `من ${perm.startTime || '—'} إلى ${perm.endTime || '—'}`,
      permissionNotes: noteText,
      permissionCancelledMode: null,
      notes: preservedNotes ? `${noteText} | ${preservedNotes}` : noteText
    };
  });
}

/**
 * إلغاء إذن موظف وفق أحد خيارين محددين بدقة:
 * - 'hours_only': إلغاء ساعات الإذن من الأجر وساعات العمل فقط دون فرض جزاء تأخير (لأذونات التأخير/الاستثنائي؛ أما إذن الانصراف المبكر فتُطبق لائحة التأخير على بصمة الدخول وفق القاعدة).
 * - 'full_recalc': إلغاء ساعات الإذن + إعادة مقارنة بصمة الدخول بالجدول الشهري واحتساب لائحة التأخير وتكراراتها والخصم بالرواتب.
 */
export function revokePermissionEffectsAndRecalculate({
  perm,
  state,
  actorName = 'الإدارة العليا',
  reason = '',
  cancellationMode = 'full_recalc'
}) {
  if (!perm || !state) return state;

  const normalizedMode = cancellationMode === 'hours_only' ? 'hours_only' : 'full_recalc';
  const effectiveWaiveLateness = normalizedMode === 'hours_only' && perm.permType !== 'early';
  const resolvedReason = (reason && reason.trim()) || (
    effectiveWaiveLateness
      ? 'تم إلغاء ساعات الإذن فقط دون التأثير على لائحة التأخيرات بقرار الإدارة'
      : 'تم إلغاء الإذن وإعادة مقارنة بصمة الدخول بالجدول الشهري واحتساب لائحة التأخير والرواتب'
  );

  const permIdStr = String(perm.id || '').trim();
  const rawPermId = permIdStr.replace(/^(req_|perm_)/, '');
  const nowIso = new Date().toISOString();

  const isTargetPerm = (r) => {
    if (!r || !r.id) return false;
    const rId = String(r.id).trim();
    const rRaw = rId.replace(/^(req_|perm_)/, '');
    return rId === permIdStr || (rawPermId && rRaw === rawPermId);
  };

  const { emp, isEmpMatch } = resolveEmployeeIdentityContext(perm, state);
  const permDate = resolvePermissionDateStr(perm);

  const relatedShifts = (state.shifts || []).filter(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  );
  const relatedIncs = (state.lateIncidents || []).filter(
    (i) => i && isEmpMatch(i.employeeId, i.employeeCode) && (!permDate || String(i.date || '').slice(0, 10) === permDate)
  );
  const relatedLateReqs = (state.requests || []).filter(
    (r) => r && isEmpMatch(r.employeeId, r.employeeCode) && (!permDate || String(r.date || '').slice(0, 10) === permDate) &&
      (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id || '').startsWith('req_late_inc_'))
  );

  const nextRev = nextDecisionRevision(perm, ...relatedShifts, ...relatedIncs, ...relatedLateReqs);

  // 1. تحديث حالة الإذن في كافة مصفوفات الطلبات والأذونات مع سجل التدقيق
  const patchedArrays = updatePermissionAcrossAllArrays(state, isTargetPerm, (r) => ({
    status: 'cancelled',
    isCancelled: true,
    waived: true,
    adminApproved: false,
    branchApproved: false,
    isApproved: false,
    isReactivated: false,
    reactivatedAt: null,
    cancellationMode: normalizedMode,
    waiveLatePenaltyOnCancel: effectiveWaiveLateness,
    cancelledAt: nowIso,
    cancelledBy: actorName,
    cancellationReason: resolvedReason,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso,
    actionHistory: appendPermissionAuditEntry(r, {
      action: 'cancelled',
      mode: normalizedMode,
      effectiveWaiveLateness,
      actor: actorName,
      reason: resolvedReason,
      at: nowIso,
      revision: nextRev
    })
  }));

  // 2. تنظيف طلبات جزاءات التأخير المعفاة سابقاً بسبب الإذن
  let updatedRequests = patchedArrays.requests.filter((r) => {
    if (!r) return false;
    if (!isEmpMatch(r.employeeId, r.employeeCode)) return true;
    const rDate = String(r.date || r.startDate || '').slice(0, 10);
    if (permDate && rDate !== permDate) return true;
    const isLateReq =
      r.subType === 'lateness' ||
      r.type === 'late_penalty' ||
      String(r.id || '').startsWith('req_late_inc_');
    const wasPermExempt =
      r.status === 'approved_permission_exempt' ||
      r.waiverSource === 'system_permission' ||
      r.waiverSource === 'admin_perm_cancel_hours_only' ||
      String(r.cancellationReason || '').includes('إذن معتمد');
    return !(isLateReq && wasPermExempt);
  });

  const intermediateForPermCheck = {
    ...state,
    requests: updatedRequests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions
  };

  // 3. عكس أثر ساعات الإذن على البصمة (shifts) وتطبيق خيار التأخير
  let updatedShifts = (state.shifts || []).map((shift) => {
    if (!shift) return shift;
    const matchByPermId = shift.permissionId && (
      String(shift.permissionId) === permIdStr ||
      (rawPermId && String(shift.permissionId).replace(/^(req_|perm_)/, '') === rawPermId)
    );
    const matchByEmpDate = isEmpMatch(shift.employeeId, shift.employeeCode) && (!permDate || String(shift.date || '').slice(0, 10) === permDate);
    if (!matchByPermId && !matchByEmpDate) return shift;

    const prevPermHours = parseFloat(shift.permissionHours) || 0;
    const baseNotes = stripPermissionShiftNoteSegments(shift.notes);
    const cancelShiftNote = effectiveWaiveLateness
      ? `🚫 إذن ملغى (خصم ساعات فقط - معفى من التأخير بواسطة ${actorName})`
      : '';
    const finalNotes = cancelShiftNote
      ? (baseNotes ? `${cancelShiftNote} | ${baseNotes}` : cancelShiftNote)
      : baseNotes;

    const cleanedShift = {
      ...shift,
      hasApprovedPermission: false,
      isUnpaidPermission: false,
      compensationType: null,
      permissionId: null,
      permissionType: null,
      permissionHours: 0,
      unpaidPermissionHours: 0,
      permissionTimeRange: null,
      permissionNotes: null,
      permissionCancelledMode: normalizedMode,
      notes: finalNotes,
      statusLabel: shift.statusLabel ? String(shift.statusLabel).replace(/\s*\(معفى لائحي\)/g, '').trim() : shift.statusLabel,
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso,
      ...(effectiveWaiveLateness
        ? {
          latePenaltyExempt: true,
          latePenaltyWaived: true,
          isReactivated: false,
          latePenaltyReactivated: false,
          reactivatedAt: null,
          waiveReason: 'إعفاء من لائحة التأخير (إلغاء ساعات الإذن فقط)',
          cancellationReason: resolvedReason,
          waivedAt: nowIso,
          penaltyAmount: 0
        }
        : {
          latePenaltyExempt: false,
          latePenaltyWaived: false,
          isReactivated: true,
          latePenaltyReactivated: true,
          reactivatedAt: nowIso,
          waiveReason: '',
          cancellationReason: '',
          waivedAt: null
        })
    };

    const timeIn = cleanedShift.timeIn || cleanedShift.checkIn || cleanedShift.inTime || cleanedShift.startTime;
    const timeOut = cleanedShift.timeOut || cleanedShift.checkOut || cleanedShift.outTime || cleanedShift.endTime;
    const hasRealOut = Boolean(
      timeOut &&
      String(timeOut).trim() !== '' &&
      String(timeOut).trim() !== '—' &&
      !String(timeOut).includes('قيد العمل') &&
      !String(timeOut).includes('غير مسجل')
    );

    if (timeIn && hasRealOut) {
      const rawMetrics = calculateShiftMetrics(cleanedShift, intermediateForPermCheck);
      const rawWorked = rawMetrics.actualWorkedHours || 0;
      return {
        ...cleanedShift,
        hours: rawWorked,
        workHours: rawWorked,
        netHours: rawWorked,
        actualWorkedHours: rawWorked
      };
    }

    if (prevPermHours > 0) {
      const prevH = parseFloat(cleanedShift.hours ?? cleanedShift.workHours ?? cleanedShift.netHours ?? 0) || 0;
      const deductedH = Math.max(0, Math.round((prevH - prevPermHours) * 100) / 100);
      return {
        ...cleanedShift,
        hours: deductedH,
        workHours: deductedH,
        netHours: deductedH,
        actualWorkedHours: deductedH
      };
    }

    return cleanedShift;
  });

  if (permDate && emp?.id && isApprovedPermissionForDate(emp.id, permDate, intermediateForPermCheck)) {
    updatedShifts = applyApprovedPermissionsToShifts({
      ...intermediateForPermCheck,
      shifts: updatedShifts
    });
  }

  // 4. تنظيف وقائع التأخير السابقة لهذا اليوم وإعادة الاحتساب طبقاً للخيار المختار
  const cleanedLateIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc) return false;
    if (!isEmpMatch(inc.employeeId, inc.employeeCode)) return true;
    const incDate = String(inc.date || '').slice(0, 10);
    if (permDate && incDate !== permDate) return true;
    const isPermRelatedInc =
      inc.status === 'approved_permission_exempt' ||
      inc.waiverSource === 'system_permission' ||
      inc.waiverSource === 'admin_perm_cancel_hours_only' ||
      String(inc.cancellationReason || '').includes('إذن معتمد') ||
      String(inc.overrideReason || '').includes('إذن معتمد') ||
      !effectiveWaiveLateness;
    return !isPermRelatedInc;
  });

  const targetEmpId = emp?.id || perm.employeeId;
  const recalcOut = rebuildEmployeeLatenessAfterPermissionChange({
    stateForRecalc: {
      ...intermediateForPermCheck,
      shifts: updatedShifts,
      lateIncidents: cleanedLateIncidents
    },
    targetEmpId,
    isEmpMatch,
    permDate,
    nextRev,
    nowIso,
    markDateAsReactivated: !effectiveWaiveLateness
  });

  return {
    ...state,
    requests: recalcOut.updatedRequests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions,
    shifts: updatedShifts,
    lateIncidents: recalcOut.updatedLateIncidents,
    _requestsUpdatedAt: nowIso
  };
}

/**
 * إعادة تفعيل إذن ملغى بخيار محدد:
 * - 'unpaid': إعادة التفعيل بدون أجر (لا تُحتسب ساعات الإذن ضمن ساعات عمل اليوم، وتُسقط كافة جزاءات التأخير لليوم).
 * - 'paid': إعادة التفعيل كإذن مدفوع (تُحتسب ساعات الإذن ضمن ساعات عمل اليوم وأجره، وتُسقط كافة جزاءات التأخير لليوم).
 */
export function reactivatePermissionEffectsAndRecalculate({
  perm,
  state,
  actorName = 'الإدارة العليا',
  reactivationMode = 'paid',
  reason = '',
  forceExceptionalOnQuota = true
}) {
  if (!perm || !state) return state;

  const mode = reactivationMode === 'unpaid' ? 'unpaid' : 'paid';
  const isPaid = mode === 'paid';
  const resolvedReason = (reason && reason.trim()) || (
    isPaid
      ? 'إعادة تفعيل الإذن (مدفوع الأجر: احتساب ساعات الإذن ضمن ساعات العمل وإسقاط جزاء التأخير)'
      : 'إعادة تفعيل الإذن (غير مدفوع الأجر: عدم احتساب ساعات الإذن مع إسقاط جزاء التأخير)'
  );

  const permIdStr = String(perm.id || '').trim();
  const rawPermId = permIdStr.replace(/^(req_|perm_)/, '');
  const nowIso = new Date().toISOString();

  const isTargetPerm = (r) => {
    if (!r || !r.id) return false;
    const rId = String(r.id).trim();
    const rRaw = rId.replace(/^(req_|perm_)/, '');
    return rId === permIdStr || (rawPermId && rRaw === rawPermId);
  };

  const { emp, isEmpMatch } = resolveEmployeeIdentityContext(perm, state);
  const permDate = resolvePermissionDateStr(perm);

  // فحص الرصيد الشهري الحالي للموظف: إذا كان مكتملاً، يُمنح استثناءً إدارياً تلقائياً عند إعادة التفعيل
  const permPolicy = state.permissionPolicy || state.orgSettings?.permissionPolicy || DEFAULT_PERMISSION_POLICY;
  const maxPerMonth = parseInt(permPolicy?.maxPermissionsPerMonth, 10) || 2;
  const effectiveCycleOrg = {
    ...(state.orgSettings || {}),
    payrollPayoutStartDay: parseInt(permPolicy?.cycleStartDay || state.orgSettings?.payrollPayoutStartDay, 10) || 21,
    payrollPayoutEndDay: parseInt(permPolicy?.cycleEndDay || state.orgSettings?.payrollPayoutEndDay, 10) || 20
  };
  const cycleMonth = permDate ? getPayrollMonthForDate(permDate, effectiveCycleOrg) : getPayrollMonthForDate(nowIso.slice(0, 10), effectiveCycleOrg);
  const cycleRange = getCycleDateRange(cycleMonth, effectiveCycleOrg);

  const dedupActiveNormal = new Map();
  [...(state.requests || []), ...(state.permissionRequests || []), ...(state.permissions || [])].forEach((r) => {
    if (!r || !isEmpMatch(r.employeeId, r.employeeCode) || isTargetPerm(r)) return;
    const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
    const isPermType = t.includes('perm') || t.includes('إذن') || t.includes('اذن') || r.permType === 'late' || r.permType === 'early';
    if (!isPermType || r.isExceptional) return;
    if (r.status === 'cancelled' || r.status === 'rejected' || r.status === 'waived' || r.isCancelled || r.isRejected) return;
    const rDate = resolvePermissionDateStr(r);
    if (!rDate || rDate < cycleRange.startDate || rDate > cycleRange.endDate) return;
    dedupActiveNormal.set(String(r.id || rDate), r);
  });

  const exceededQuotaOnReactivate = !perm.isExceptional && dedupActiveNormal.size >= maxPerMonth;
  const shouldPromoteExceptional = Boolean(perm.isExceptional || (forceExceptionalOnQuota && exceededQuotaOnReactivate));

  const relatedShifts = (state.shifts || []).filter(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  );
  const relatedIncs = (state.lateIncidents || []).filter(
    (i) => i && isEmpMatch(i.employeeId, i.employeeCode) && (!permDate || String(i.date || '').slice(0, 10) === permDate)
  );
  const relatedLateReqs = (state.requests || []).filter(
    (r) => r && isEmpMatch(r.employeeId, r.employeeCode) && (!permDate || String(r.date || '').slice(0, 10) === permDate) &&
      (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id || '').startsWith('req_late_inc_') || r.type === 'penalty_objection' || r.type === 'objection')
  );

  const nextRev = nextDecisionRevision(perm, ...relatedShifts, ...relatedIncs, ...relatedLateReqs);

  // 1. إعادة تفعيل الإذن في كافة المصادر وتحديث نوع التعويض (مدفوع / غير مدفوع)
  const patchedArrays = updatePermissionAcrossAllArrays(state, isTargetPerm, (r) => ({
    status: 'approved',
    adminApproved: true,
    branchApproved: true,
    isApproved: true,
    isCancelled: false,
    waived: false,
    isRejected: false,
    cancelledAt: null,
    cancelledBy: null,
    cancellationReason: '',
    cancellationMode: null,
    waiveLatePenaltyOnCancel: false,
    compensationType: mode,
    isPaid,
    isUnpaid: !isPaid,
    isExceptional: shouldPromoteExceptional,
    reactivatedAsExceptionalOverride: exceededQuotaOnReactivate || Boolean(r.reactivatedAsExceptionalOverride),
    isReactivated: true,
    reactivatedAt: nowIso,
    reactivatedBy: actorName,
    reactivationMode: mode,
    reactivationReason: resolvedReason,
    approvedAt: r.approvedAt || nowIso,
    approvedBy: actorName,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso,
    actionHistory: appendPermissionAuditEntry(r, {
      action: 'reactivated',
      mode,
      promotedToExceptional: exceededQuotaOnReactivate,
      actor: actorName,
      reason: resolvedReason,
      at: nowIso,
      revision: nextRev
    })
  }));

  // 2. إزالة أي استقطاعات أو طلبات جزاءات متأخرة من الإلغاء السابق لهذا اليوم
  const updatedRequestsCleaned = patchedArrays.requests.filter((r) => {
    if (!r) return false;
    if (!isEmpMatch(r.employeeId, r.employeeCode)) return true;
    const rDate = String(r.date || r.startDate || '').slice(0, 10);
    if (permDate && rDate !== permDate) return true;
    const isLateReq =
      r.subType === 'lateness' ||
      r.type === 'late_penalty' ||
      String(r.id || '').startsWith('req_late_inc_');
    return !isLateReq;
  });

  const updatedAdjustments = (state.adjustments || []).filter((a) => {
    if (!a) return false;
    if (!isEmpMatch(a.employeeId, a.employeeCode)) return true;
    const aDate = String(a.date || '').slice(0, 10);
    if (permDate && aDate !== permDate) return true;
    const isLateAdj =
      String(a.id || '').startsWith('adj_late_') ||
      String(a.id || '').startsWith('late_inc_') ||
      a.source === 'late_penalty_engine' ||
      a.subType === 'lateness';
    return !isLateAdj;
  });

  // 3. تصفية الورديات لليوم المعني وتطبيق الإذن المُعاد تفعيله فوراً (مدفوع أو غير مدفوع)
  const preppedShifts = (state.shifts || []).map((shift) => {
    if (!shift) return shift;
    const matchByEmpDate = isEmpMatch(shift.employeeId, shift.employeeCode) && (!permDate || String(shift.date || '').slice(0, 10) === permDate);
    if (!matchByEmpDate) return shift;
    return {
      ...shift,
      hasApprovedPermission: false,
      isUnpaidPermission: !isPaid,
      compensationType: mode,
      permissionHours: 0,
      unpaidPermissionHours: 0,
      permissionCancelledMode: null,
      latePenaltyExempt: false,
      latePenaltyWaived: false,
      isReactivated: false,
      latePenaltyReactivated: false,
      reactivatedAt: null,
      waiveReason: '',
      cancellationReason: '',
      waivedAt: null,
      penaltyAmount: 0,
      notes: stripPermissionShiftNoteSegments(shift.notes),
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };
  });

  const intermediateState = {
    ...state,
    requests: updatedRequestsCleaned,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions,
    adjustments: updatedAdjustments,
    shifts: preppedShifts
  };

  const updatedShifts = applyApprovedPermissionsToShifts(intermediateState).map((shift) => {
    if (!shift) return shift;
    const matchByEmpDate = isEmpMatch(shift.employeeId, shift.employeeCode) && (!permDate || String(shift.date || '').slice(0, 10) === permDate);
    if (!matchByEmpDate) return shift;
    return {
      ...shift,
      latePenaltyExempt: true,
      latePenaltyWaived: false,
      penaltyAmount: 0,
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };
  });

  // 4. تنظيف واقعة التأخير السابقة لهذا اليوم وإعادة الحساب لإسقاط الجزاء وترتيب باقي الدورة
  const cleanedLateIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc) return false;
    if (!isEmpMatch(inc.employeeId, inc.employeeCode)) return true;
    const incDate = String(inc.date || '').slice(0, 10);
    return !permDate || incDate !== permDate;
  });

  const targetEmpId = emp?.id || perm.employeeId;
  const recalcOut = rebuildEmployeeLatenessAfterPermissionChange({
    stateForRecalc: {
      ...intermediateState,
      shifts: updatedShifts,
      lateIncidents: cleanedLateIncidents
    },
    targetEmpId,
    isEmpMatch,
    permDate,
    nextRev,
    nowIso,
    markDateAsReactivated: false
  });

  return {
    ...state,
    requests: recalcOut.updatedRequests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions,
    adjustments: updatedAdjustments,
    shifts: updatedShifts,
    lateIncidents: recalcOut.updatedLateIncidents,
    _requestsUpdatedAt: nowIso
  };
}

/**
 * تغيير نمط الاحتساب المالي لإذن (مدفوع الأجر ↔ غير مدفوع الأجر) من نافذة المعاينة
 * مع تحديث البصمات المرتبطة وإعادة احتساب دورة الرواتب دون المساس بتوقيتات الاعتماد الأصلية.
 */
export function changePermissionCompensationAndRecalculate({
  perm,
  state,
  compensationType = 'paid',
  actorName = 'الإدارة العليا',
  actorRole = 'admin'
}) {
  if (!perm || !state) return state;

  const mode = compensationType === 'unpaid' ? 'unpaid' : 'paid';
  const isPaid = mode === 'paid';
  const prevMode = (perm.compensationType === 'unpaid' || perm.isUnpaid === true || perm.isUnpaidPermission === true) ? 'unpaid' : 'paid';
  const permIdStr = String(perm.id || '').trim();
  const rawPermId = permIdStr.replace(/^(req_|perm_)/, '');
  const nowIso = new Date().toISOString();

  const isTargetPerm = (r) => {
    if (!r || !r.id) return false;
    const rId = String(r.id).trim();
    const rRaw = rId.replace(/^(req_|perm_)/, '');
    return rId === permIdStr || (rawPermId && rRaw === rawPermId);
  };

  const { emp, isEmpMatch } = resolveEmployeeIdentityContext(perm, state);
  const permDate = resolvePermissionDateStr(perm);
  const relatedShifts = (state.shifts || []).filter(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  );
  const nextRev = nextDecisionRevision(perm, ...relatedShifts);

  const patchedArrays = updatePermissionAcrossAllArrays(state, isTargetPerm, (r) => ({
    compensationType: mode,
    isPaid,
    isUnpaid: !isPaid,
    isUnpaidPermission: !isPaid,
    compensationUpdatedAt: nowIso,
    compensationUpdatedBy: actorName,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso,
    actionHistory: appendPermissionAuditEntry(r, {
      action: 'compensation_changed',
      fromMode: prevMode,
      toMode: mode,
      actor: actorName,
      actorRole,
      at: nowIso,
      revision: nextRev
    })
  }));

  const isApproved = perm.status === 'approved' || perm.adminApproved === true || perm.isApproved === true;
  if (!isApproved) {
    return {
      ...state,
      requests: patchedArrays.requests,
      permissionRequests: patchedArrays.permissionRequests,
      permissions: patchedArrays.permissions,
      _requestsUpdatedAt: nowIso
    };
  }

  const intermediateState = {
    ...state,
    requests: patchedArrays.requests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions
  };

  const updatedShifts = applyApprovedPermissionsToShifts(intermediateState).map((shift) => {
    if (!shift) return shift;
    const matchByEmpDate = isEmpMatch(shift.employeeId, shift.employeeCode) && (!permDate || String(shift.date || '').slice(0, 10) === permDate);
    if (!matchByEmpDate) return shift;
    return {
      ...shift,
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };
  });

  const targetEmpId = emp?.id || perm.employeeId;
  const recalcOut = rebuildEmployeeLatenessAfterPermissionChange({
    stateForRecalc: {
      ...intermediateState,
      shifts: updatedShifts
    },
    targetEmpId,
    isEmpMatch,
    permDate,
    nextRev,
    nowIso,
    markDateAsReactivated: false
  });

  return {
    ...state,
    requests: recalcOut.updatedRequests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions,
    shifts: updatedShifts,
    lateIncidents: recalcOut.updatedLateIncidents,
    _requestsUpdatedAt: nowIso
  };
}

/**
 * تعديل مدة ساعات الإذن (سواء لطلب قيد الاعتماد أو معتمد) مع مزامنة وقت الإذن وتحديث البصمات ولائحة التأخير
 * مع الاحتفاظ بالقيم الأصلية (`originalHours`, `originalStartTime`, `originalEndTime`) وطوابع الاعتماد التاريخية.
 */
export function changePermissionDurationAndRecalculate({
  perm,
  state,
  newHours,
  newStartTime = null,
  newEndTime = null,
  syncTimeRange = true,
  compensationType = null,
  reason = '',
  actorName = 'الإدارة العليا',
  actorRole = 'admin'
}) {
  if (!perm || !state) return state;

  const prevHours = resolvePermissionHoursValue(perm);
  const clampedHours = Math.max(0.25, Math.min(24, Math.round((parseFloat(newHours) || prevHours || 1) * 100) / 100));
  const synced = computeSyncedPermissionTimeRange({
    perm,
    targetHours: clampedHours,
    syncTimeRange,
    newStartTime,
    newEndTime
  });
  const nextDurationText = formatPermissionDurationArabic(clampedHours);
  const resolvedMode = compensationType
    ? (compensationType === 'unpaid' ? 'unpaid' : 'paid')
    : ((perm.compensationType === 'unpaid' || perm.isUnpaid === true || perm.isUnpaidPermission === true) ? 'unpaid' : 'paid');
  const isPaid = resolvedMode === 'paid';

  const permIdStr = String(perm.id || '').trim();
  const rawPermId = permIdStr.replace(/^(req_|perm_)/, '');
  const nowIso = new Date().toISOString();

  const isTargetPerm = (r) => {
    if (!r || !r.id) return false;
    const rId = String(r.id).trim();
    const rRaw = rId.replace(/^(req_|perm_)/, '');
    return rId === permIdStr || (rawPermId && rRaw === rawPermId);
  };

  const { emp, isEmpMatch } = resolveEmployeeIdentityContext(perm, state);
  const permDate = resolvePermissionDateStr(perm);
  const relatedShifts = (state.shifts || []).filter(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  );
  const nextRev = nextDecisionRevision(perm, ...relatedShifts);

  const resolvedReason = String(reason || '').trim();
  const prevStart = String(perm.startTime || perm.fromTime || '08:00').slice(0, 5);
  const prevEnd = String(perm.endTime || perm.toTime || '10:00').slice(0, 5);

  const patchedArrays = updatePermissionAcrossAllArrays(state, isTargetPerm, (r) => ({
    originalHours: r.originalHours !== undefined && r.originalHours !== null ? r.originalHours : prevHours,
    originalDurationMinutes: r.originalDurationMinutes !== undefined && r.originalDurationMinutes !== null
      ? r.originalDurationMinutes
      : (parseInt(r.durationMinutes, 10) || Math.round(prevHours * 60)),
    originalStartTime: r.originalStartTime || r.startTime || r.fromTime || prevStart,
    originalEndTime: r.originalEndTime || r.endTime || r.toTime || prevEnd,
    hours: clampedHours,
    duration: clampedHours,
    durationMinutes: synced.durationMinutes,
    durationText: nextDurationText,
    startTime: synced.startTime,
    fromTime: synced.startTime,
    endTime: synced.endTime,
    toTime: synced.endTime,
    compensationType: resolvedMode,
    isPaid,
    isUnpaid: !isPaid,
    isUnpaidPermission: !isPaid,
    modifiedByAdmin: true,
    adminModified: true,
    durationUpdatedAt: nowIso,
    durationUpdatedBy: actorName,
    ...(resolvedReason ? { adminNotes: resolvedReason } : {}),
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso,
    actionHistory: appendPermissionAuditEntry(r, {
      action: 'duration_changed',
      fromHours: prevHours,
      toHours: clampedHours,
      fromRange: `${prevStart} - ${prevEnd}`,
      toRange: `${synced.startTime} - ${synced.endTime}`,
      mode: resolvedMode,
      actor: actorName,
      actorRole,
      reason: resolvedReason || `تعديل مدة الإذن من ${prevHours} س إلى ${clampedHours} س`,
      at: nowIso,
      revision: nextRev
    })
  }));

  const isApproved = perm.status === 'approved' || perm.adminApproved === true || perm.isApproved === true;
  if (!isApproved) {
    return {
      ...state,
      requests: patchedArrays.requests,
      permissionRequests: patchedArrays.permissionRequests,
      permissions: patchedArrays.permissions,
      _requestsUpdatedAt: nowIso
    };
  }

  const intermediateState = {
    ...state,
    requests: patchedArrays.requests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions
  };

  const updatedShifts = applyApprovedPermissionsToShifts(intermediateState).map((shift) => {
    if (!shift) return shift;
    const matchByEmpDate = isEmpMatch(shift.employeeId, shift.employeeCode) && (!permDate || String(shift.date || '').slice(0, 10) === permDate);
    if (!matchByEmpDate) return shift;
    return {
      ...shift,
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso
    };
  });

  const targetEmpId = emp?.id || perm.employeeId;
  const recalcOut = rebuildEmployeeLatenessAfterPermissionChange({
    stateForRecalc: {
      ...intermediateState,
      shifts: updatedShifts
    },
    targetEmpId,
    isEmpMatch,
    permDate,
    nextRev,
    nowIso,
    markDateAsReactivated: false
  });

  return {
    ...state,
    requests: recalcOut.updatedRequests,
    permissionRequests: patchedArrays.permissionRequests,
    permissions: patchedArrays.permissions,
    shifts: updatedShifts,
    lateIncidents: recalcOut.updatedLateIncidents,
    _requestsUpdatedAt: nowIso
  };
}

/**
 * محاكاة غير تدميرية (Dry-Run Impact Simulator) قبل تنفيذ الإلغاء أو إعادة التفعيل:
 * تعيد الأثر الفعلي بالدقائق والساعات والمبلغ المالي وحالة الدورة المغلقة والتعارضات الإدارية.
 */
export function simulatePermissionActionImpact({
  perm,
  state,
  actionType = 'cancel', // 'cancel' | 'reactivate'
  mode = 'full_recalc'   // cancel: 'hours_only'|'full_recalc' | reactivate: 'unpaid'|'paid'
}) {
  if (!perm || !state) return null;

  const { emp, isEmpMatch } = resolveEmployeeIdentityContext(perm, state);
  const permDate = resolvePermissionDateStr(perm);

  const beforeShift = (state.shifts || []).find(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  ) || null;

  const beforeMetrics = beforeShift ? calculateShiftMetrics(beforeShift, state) : null;
  const beforeRecalc = (emp?.id || perm.employeeId)
    ? recalculateEmployeeCycleLateness({
      employeeId: emp?.id || perm.employeeId,
      cycleFilterFn: null,
      state,
      payrollCycleId: (permDate || new Date().toISOString()).slice(0, 7),
      skipRequestsRebuild: true
    })
    : { incidents: [] };
  const beforeInc = (beforeRecalc.incidents || []).find((i) => i && String(i.date || '').slice(0, 10) === permDate) || null;

  const simulatedState = actionType === 'reactivate'
    ? reactivatePermissionEffectsAndRecalculate({ perm, state, reactivationMode: mode })
    : revokePermissionEffectsAndRecalculate({ perm, state, cancellationMode: mode });

  const afterShift = (simulatedState.shifts || []).find(
    (s) => s && isEmpMatch(s.employeeId, s.employeeCode) && (!permDate || String(s.date || '').slice(0, 10) === permDate)
  ) || null;
  const afterMetrics = afterShift ? calculateShiftMetrics(afterShift, simulatedState) : null;
  const afterInc = (simulatedState.lateIncidents || []).find(
    (i) => i && isEmpMatch(i.employeeId, i.employeeCode) && String(i.date || '').slice(0, 10) === permDate
  ) || null;

  const empRates = emp ? getAuthoritativeEmployeeRates(emp, beforeShift?.branchId || perm.branchId, state) : { hourlyRate: 0 };
  const beforePayable = beforeMetrics ? (beforeMetrics.payableHours || 0) : 0;
  const afterPayable = afterMetrics ? (afterMetrics.payableHours || 0) : 0;
  const hoursDelta = Math.round((afterPayable - beforePayable) * 100) / 100;
  const wageDeltaAmount = Math.round(hoursDelta * (empRates.hourlyRate || 0) * 100) / 100;

  const existingSavedInc = (state.lateIncidents || []).find(
    (i) => i && isEmpMatch(i.employeeId, i.employeeCode) && String(i.date || '').slice(0, 10) === permDate
  );
  const hasManualOverrideConflict = Boolean(
    existingSavedInc && (
      existingSavedInc.isManualOverride ||
      existingSavedInc.status === 'modified' ||
      existingSavedInc.status === 'overridden' ||
      existingSavedInc.waiverSource === 'admin_manual_override' ||
      existingSavedInc.waiverSource === 'admin_objection_approval' ||
      existingSavedInc.objection?.status === 'approved'
    )
  );

  const permPolicy = state.permissionPolicy || state.orgSettings?.permissionPolicy || DEFAULT_PERMISSION_POLICY;
  const cycleOrg = {
    ...(state.orgSettings || {}),
    payrollPayoutStartDay: parseInt(permPolicy?.cycleStartDay || state.orgSettings?.payrollPayoutStartDay, 10) || 21,
    payrollPayoutEndDay: parseInt(permPolicy?.cycleEndDay || state.orgSettings?.payrollPayoutEndDay, 10) || 20
  };
  const cycleMonth = permDate ? getPayrollMonthForDate(permDate, cycleOrg) : '';
  const isCycleFrozen = Boolean(cycleMonth && state.orgSettings?.payrollPeriodFrozen?.[cycleMonth]?.isFrozen);

  // رصد التغير في ترتيب التكرارات اللاحقة في نفس الدورة
  const cycleRange = cycleMonth ? getCycleDateRange(cycleMonth, cycleOrg) : null;
  const shiftedLaterIncidentsCount = (simulatedState.lateIncidents || []).filter((afterI) => {
    if (!afterI || !isEmpMatch(afterI.employeeId, afterI.employeeCode)) return false;
    const d = String(afterI.date || '').slice(0, 10);
    if (!permDate || d <= permDate) return false;
    if (cycleRange && (d < cycleRange.startDate || d > cycleRange.endDate)) return false;
    const beforeI = (beforeRecalc.incidents || []).find((bi) => bi && bi.date === d);
    return beforeI && (
      Number(beforeI.occurrenceNumber) !== Number(afterI.occurrenceNumber) ||
      Number(beforeI.deductionMinutes || 0) !== Number(afterI.deductionMinutes || 0)
    );
  }).length;

  const sched = (emp?.id && permDate) ? getScheduledShiftForDate(emp.id, permDate, state, beforeShift?.branchId || perm.branchId) : null;
  const reactivatedPermObj = simulatedState.requests?.find((r) => r && String(r.id) === String(perm.id));

  return {
    permDate,
    cycleMonth,
    isCycleFrozen,
    hasShift: Boolean(beforeShift),
    scheduledStart: sched?.start || beforeShift?.scheduledStart || '—',
    actualTimeIn: beforeShift?.timeIn || '—',
    actualTimeOut: beforeShift?.timeOut || '—',
    beforeWorkedHours: beforeMetrics ? beforeMetrics.actualWorkedHours : 0,
    afterWorkedHours: afterMetrics ? afterMetrics.actualWorkedHours : 0,
    beforePayableHours: beforePayable,
    afterPayableHours: afterPayable,
    hoursDelta,
    wageDeltaAmount,
    beforeIncident: beforeInc,
    afterIncident: afterInc,
    beforePenaltyAmount: beforeInc && !beforeInc.isCancelled && beforeInc.status !== 'approved_permission_exempt' ? (parseFloat(beforeInc.penaltyAmount) || 0) : 0,
    afterPenaltyAmount: afterInc && !afterInc.isCancelled && afterInc.status !== 'approved_permission_exempt' ? (parseFloat(afterInc.penaltyAmount) || 0) : 0,
    beforeDeductionMinutes: beforeInc && !beforeInc.isCancelled && beforeInc.status !== 'approved_permission_exempt' ? (parseFloat(beforeInc.deductionMinutes) || 0) : 0,
    afterDeductionMinutes: afterInc && !afterInc.isCancelled && afterInc.status !== 'approved_permission_exempt' ? (parseFloat(afterInc.deductionMinutes) || 0) : 0,
    hasManualOverrideConflict,
    conflictReason: existingSavedInc?.overrideReason || existingSavedInc?.cancellationReason || '',
    shiftedLaterIncidentsCount,
    promotedToExceptional: Boolean(reactivatedPermObj?.reactivatedAsExceptionalOverride)
  };
}

/**
 * مزامنة كاملة لكافة الموظفين لربط الأذونات المعتمدة وتحديث وقائع التأخير والبصمات
 */
export function syncAllEmployeesPermissionsAndLateness(state) {
  if (!state) return state;
  const updatedShifts = applyApprovedPermissionsToShifts(state);
  const stateWithShifts = { ...state, shifts: updatedShifts };

  const allIncidents = [];
  const employees = (state.employees || []).filter((e) => e && e.id);

  for (const emp of employees) {
    if (!emp || !emp.id) continue;
    try {
      const { incidents } = recalculateEmployeeCycleLateness({
        employeeId: emp.id,
        cycleFilterFn: null,
        state: stateWithShifts,
        payrollCycleId: new Date().toISOString().slice(0, 7)
      });
      allIncidents.push(...incidents);
    } catch (e) {
      console.error(`Error recalculating for emp ${emp?.id}:`, e);
    }
  }

  const syncedState = {
    ...stateWithShifts,
    lateIncidents: allIncidents
  };

  return auditAndCleanFlexibleStaffPenalties(syncedState);
}

/**
 * فحص وتدقيق موظفي الدوام الحر والمتغير وإلغاء أي جزاءات تأخير أو خروج مبكر سابقة مسجلة لهم
 */
export function auditAndCleanFlexibleStaffPenalties(state) {
  if (!state || !Array.isArray(state.employees)) return state;

  const flexibleEmpIds = new Set();
  state.employees.forEach((emp) => {
    if (isVariableScheduleEmployee(emp)) {
      if (emp.id) flexibleEmpIds.add(String(emp.id));
      if (emp.code) flexibleEmpIds.add(String(emp.code));
    }
  });

  if (flexibleEmpIds.size === 0) return state;

  // 1. تصفية وإلغاء وقائع التأخير السابقة لهؤلاء الموظفين
  const cleanedIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc) return false;
    const incEmpId = String(inc.employeeId || inc.empId || '');
    const incEmpCode = String(inc.employeeCode || '');
    const isFlex = flexibleEmpIds.has(incEmpId) || (incEmpCode && flexibleEmpIds.has(incEmpCode));
    return !isFlex;
  });

  // 2. إلغاء أي طلبات جزاءات تأخير أو انصراف مبكر مسجلة بحق هؤلاء الموظفين
  const cleanedRequests = (state.requests || []).filter((r) => {
    if (!r) return false;
    const rEmpId = String(r.employeeId || r.empId || '');
    const rEmpCode = String(r.employeeCode || '');
    const isFlex = flexibleEmpIds.has(rEmpId) || (rEmpCode && flexibleEmpIds.has(rEmpCode));
    if (isFlex) {
      const isEarly = r.type === 'early_exit' || r.subType === 'early_exit' || String(r.id || '').startsWith('req_early_');
      const isLate = r.type === 'lateness' || r.subType === 'lateness' || (r.type === 'penalty' && String(r.id || '').includes('late')) || String(r.id || '').startsWith('req_late_');
      if (isEarly || isLate) {
        return false;
      }
    }
    return true;
  });

  // 3. تنظيف أي إشعارات تنبيهية قديمة للتأخير أو الانصراف المبكر لهؤلاء الموظفين
  const cleanedNotifications = (state.notifications || []).filter((n) => {
    if (!n) return false;
    const nEmpId = String(n.empId || n.employeeId || '');
    if (flexibleEmpIds.has(nEmpId)) {
      if (n.type === 'early_exit_alert' || n.type === 'lateness_alert') {
        return false;
      }
    }
    return true;
  });

  return {
    ...state,
    lateIncidents: cleanedIncidents,
    requests: cleanedRequests,
    notifications: cleanedNotifications
  };
}

/**
 * ══════════════════════════════════════════════════════════════════════════════
 * ⚡ محرك التسوية التفاعلي الذكي اللحظي بين الجداول الشهرية وبصمات الحضور الفعلي
 * (Bi-Directional Attendance & Roster Reactive Reconciliation Engine)
 * ══════════════════════════════════════════════════════════════════════════════
 * يُستدعى تلقائياً عند:
 *  1. تعديل مواعيد عمل يوم أو شهر كامل في الجدول الشهري للموظف (من الإدارة أو الفرع).
 *  2. اعتماد أو تعديل طلبات الروستر أو تعديل الورديات أو التبديل.
 *  3. تعديل بصمة حضور أو انصراف يدوي أو حذفها أو تسجيل بصمة جديدة.
 *
 * المنطق الهندسي:
 *  - يقارن التغيير الحادث في الجدول بمواعيد الحضور الفعلي المسجلة.
 *  - إذا أصبح الحضور مطابقاً للموعد الجديد (أو كان الفارق ضمن فترة السماح أو أصبح اليوم راحة)، يُلغى جزاء التأخير فوراً وتُصفر دقائق الخصم والمبلغ المالي.
 *  - تسوية أو إلغاء أي طلبات جزاءات مرتبطة في requests.
 *  - إعادة احتساب تسلسل تكرار المخالفات (Occurrence Multiplier) لكامل الدورة لضمان عدم مضاعفة الجزاءات لاحقاً بالخطأ.
 *  - دعم كامل لدورات المرتبات الممتدة بين شهرين (مثل 21 سبتمبر إلى 20 أكتوبر).
 */
export function reconcileEmployeeScheduleOrPunchChange({
  employeeId,
  changedDates = null,
  state,
  options = {}
}) {
  if (!employeeId || !state) {
    return {
      updatedState: state,
      summary: { hasChanges: false, waivedDeductionMinutes: 0, waivedAmount: 0, eliminatedIncidentsCount: 0 }
    };
  }

  const empIdStr = String(employeeId);
  const emp = (state.employees || []).find((e) => e && (String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)));
  if (!emp) {
    return {
      updatedState: state,
      summary: { hasChanges: false, waivedDeductionMinutes: 0, waivedAmount: 0, eliminatedIncidentsCount: 0 }
    };
  }

  const changedDatesList = Array.isArray(changedDates) ? changedDates : (changedDates ? [changedDates] : []);
  const changedDatesSet = new Set(changedDatesList);

  const getCycleForDate = (dateStr) => {
    if (!dateStr || dateStr.length < 10) return null;
    const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
    if (d >= 21) {
      return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    return `${y}-${String(m).padStart(2, '0')}`;
  };

  const targetCycles = new Set(changedDatesList.map(getCycleForDate).filter(Boolean));
  const cycleFilterFn = targetCycles.size > 0
    ? (d) => targetCycles.has(getCycleForDate(d))
    : null;

  // 1. حساب دقائق الخصم والمبالغ السابقة لهذا الموظف قبل التسوية في الدورة المستهدفة
  const isFlex = isVariableScheduleEmployee(emp);
  let prevDedMins = 0;
  let prevMoney = 0;
  const prevEmpIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc) return false;
    const isEmp = String(inc.employeeId) === empIdStr || (emp.code && String(inc.employeeCode) === String(emp.code));
    if (!isEmp) return false;
    if (cycleFilterFn && !cycleFilterFn(inc.date)) return false;
    return true;
  });
  prevEmpIncidents.forEach((inc) => {
    if (inc.status !== 'cancelled' && (parseFloat(inc.deductionMinutes) || 0) > 0) {
      prevDedMins += parseFloat(inc.deductionMinutes);
      prevMoney += parseFloat(inc.penaltyAmount) || 0;
    }
  });

  const clearPenaltiesOnChanged = options.clearPenaltiesOnChangedDates ?? true;
  // 2. إعادة احتساب وقائع التأخير للدورة كاملة وفق الجداول والبصمات المحدثة
  const recRes = isFlex
    ? { incidents: [], updatedRequests: state.requests || [], supersededIncidentIds: [] }
    : recalculateEmployeeCycleLateness({
      employeeId: emp.id,
      cycleFilterFn: cycleFilterFn,
      state,
      payrollCycleId: targetCycles.size === 1 ? Array.from(targetCycles)[0] : null,
      changedDates,
      clearPenaltiesOnChangedDates: clearPenaltiesOnChanged
    });

  const newIncidentsForEmp = isFlex ? [] : (recRes.incidents || []);
  const newIncidentsMap = new Map(newIncidentsForEmp.map((i) => [i.id, i]));

  // 3. تحديد الوقائع السابقة التي ألغيت أو تم تصفير خصمها لتسوية طلبات الجزاء المقابلة لها
  const eliminatedOrWaivedIncidents = [];
  prevEmpIncidents.forEach((oldInc) => {
    if (isFlex) {
      eliminatedOrWaivedIncidents.push(oldInc);
      return;
    }
    const newInc = newIncidentsMap.get(oldInc.id) || newIncidentsForEmp.find(i => i.date === oldInc.date);
    const oldDed = parseFloat(oldInc.deductionMinutes) || 0;
    const newDed = newInc ? (parseFloat(newInc.deductionMinutes) || 0) : 0;
    if (!newInc || (oldDed > 0 && newDed === 0) || (newInc && (newInc.actionType === 'grace' || newInc.status === 'cancelled'))) {
      eliminatedOrWaivedIncidents.push(oldInc);
    }
  });

  // 4. استبدال وقائع هذا الموظف فقط في الدورة المستهدفة بمصفوفة lateIncidents
  const otherEmployeesIncidents = (state.lateIncidents || []).filter((inc) => {
    if (!inc) return false;
    const isEmp = String(inc.employeeId) === empIdStr || (emp.code && String(inc.employeeCode) === String(emp.code));
    if (!isEmp) return true;
    if (cycleFilterFn && !cycleFilterFn(inc.date)) return true; // احتفاظ آمن بوقائع الدورات الأخرى
    return false;
  });
  const updatedLateIncidents = isFlex ? otherEmployeesIncidents : [...otherEmployeesIncidents, ...newIncidentsForEmp];

  // 5. تسوية وإلغاء طلبات الجزاء المرتبطة في requests
  const waivedIncidentIds = new Set(eliminatedOrWaivedIncidents.map((i) => i.id));
  const waivedDates = new Set(eliminatedOrWaivedIncidents.map((i) => i.date));

  const updatedRequests = (recRes.updatedRequests || state.requests || []).map((req) => {
    if (!req) return req;
    const isEmpMatch = String(req.employeeId) === empIdStr || (emp.code && String(req.employeeCode) === String(emp.code));
    if (!isEmpMatch) return req;

    const isPenaltyReq = req.type === 'penalty' || req.type === 'lateness' || req.subType === 'lateness' || String(req.id || '').startsWith('req_late_inc_');
    if (!isPenaltyReq) return req;

    if (isFlex) {
      return {
        ...req,
        status: 'cancelled',
        isCancelled: true,
        amount: 0,
        deductionMinutes: 0,
        cancelledAt: new Date().toISOString(),
        cancellationReason: 'معفى تماماً من لائحة التأخيرات (ليس له جدول شهري - مواعيد متغيرة)',
        adminNote: (req.adminNote ? req.adminNote + ' | ' : '') + 'ملغى آلياً: نظام دوام مرن'
      };
    }

    const reqIncId = req.penaltyId || (String(req.id || '').startsWith('req_') ? req.id.replace('req_', '') : null);
    const hasActiveNewIncidentOnDate = newIncidentsForEmp.some(i => i.date === req.date && (parseFloat(i.deductionMinutes) || 0) > 0);
    const isTargetIncident = (reqIncId && waivedIncidentIds.has(reqIncId)) ||
      (req.date && waivedDates.has(req.date) && !hasActiveNewIncidentOnDate);

    if (isTargetIncident && req.status !== 'cancelled') {
      return {
        ...req,
        status: 'cancelled',
        isCancelled: true,
        amount: 0,
        deductionMinutes: 0,
        cancelledAt: new Date().toISOString(),
        cancellationReason: options.reason
          ? `تم إلغاء الجزاء تلقائياً لتطابق الحضور الفعلي مع (${options.reason})`
          : 'تم إلغاء الجزاء تلقائياً لتطابق الحضور الفعلي مع تعديل الجدول/البصمة',
        adminNote: (req.adminNote ? req.adminNote + ' | ' : '') + 'ملغى آلياً بواسطة محرك التسوية الذكي'
      };
    }
    return req;
  });

  // 6. تجميع الشواهد المحذوفة (Tombstones) لمنع قيامة السجلات القديمة عند المزامنة
  const tombstoneIds = new Set(Array.isArray(state._deletedIds) ? state._deletedIds : []);
  eliminatedOrWaivedIncidents.forEach((oldInc) => {
    if (oldInc && oldInc.id) {
      const isStillActiveIncident = newIncidentsForEmp.some(ni => ni.id === oldInc.id);
      if (!isStillActiveIncident) {
        tombstoneIds.add(String(oldInc.id));
      }
      tombstoneIds.add(`req_${oldInc.id}`);
      tombstoneIds.add(`adj_${oldInc.id}`);
      tombstoneIds.add(`notif_late_${emp.id}_${oldInc.date}`);
    }
  });
  (recRes.supersededIncidentIds || []).forEach((oldId) => {
    if (oldId) {
      tombstoneIds.add(String(oldId));
      tombstoneIds.add(`req_${oldId}`);
      tombstoneIds.add(`adj_${oldId}`);
    }
  });

  // 7. حساب دقائق الخصم والمبالغ بعد التسوية
  let newDedMins = 0;
  let newMoney = 0;
  newIncidentsForEmp.forEach((inc) => {
    if (inc.status !== 'cancelled' && (parseFloat(inc.deductionMinutes) || 0) > 0) {
      newDedMins += parseFloat(inc.deductionMinutes);
      newMoney += parseFloat(inc.penaltyAmount) || 0;
    }
  });

  const waivedMins = Math.max(0, prevDedMins - newDedMins);
  const waivedMoney = Math.max(0, Math.round((prevMoney - newMoney) * 100) / 100);

  // 6.5. إعادة احتساب وتحديث ساعات الورديات والإضافي للموظف وفق الجدول المحدث
  const currentShifts = [...(state.shifts || [])];
  const updatedShifts = currentShifts.map((s) => {
    if (!s) return s;
    const isEmpMatch = String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code));
    if (!isEmpMatch) return s;

    if (changedDates && Array.isArray(changedDates) && changedDates.length > 0 && !changedDates.includes(s.date)) {
      return s;
    }

    try {
      let daySched = getEmployeeDaySchedule(emp.id, s.date, state, s.branchId);
      if (!daySched) {
        const fallbackSched = getEmployeeDaySchedule(emp.id, s.date, state, null);
        if (fallbackSched && !isOffDayItem(fallbackSched) && !isNoShiftDayItem(fallbackSched) && fallbackSched.start && (!fallbackSched.branchId || !s.branchId || isBranchMatch(fallbackSched.branchId, { id: s.branchId }))) {
          daySched = fallbackSched;
        }
      }
      const metrics = calculateShiftMetrics(s, {
        ...state,
        lateIncidents: updatedLateIncidents,
        requests: updatedRequests
      });

      const newOtHours = metrics.overtimeHours !== undefined ? metrics.overtimeHours : (parseFloat(s.overtimeHours) || 0);
      const hadApprovedOt = s.overtimeStatus === 'approved' || s.isOvertimeApproved || (s.adminApproved && (parseFloat(s.overtimeHours) || 0) > 0);
      const isApprovedOt = Boolean(newOtHours > 0 && hadApprovedOt);

      let newStatusLabel = s.statusLabel || '';
      if (newOtHours === 0) {
        newStatusLabel = newStatusLabel.replace(/\s*\(مع إضافي معتمد\)|\s*\(إضافي معلق\)|\s*\(إضافي قيد المراجعة\)/g, '').trim();
      } else if (isApprovedOt && !newStatusLabel.includes('إضافي معتمد')) {
        newStatusLabel = newStatusLabel ? `${newStatusLabel} (مع إضافي معتمد)` : 'تسجيل معتمد (مع إضافي معتمد)';
      }

      let shiftNote = s.note || s.notes || '';
      if (waivedDates.has(s.date) && !shiftNote.includes('تم إلغاء جزاء التأخير')) {
        shiftNote = (shiftNote.trim() ? `${shiftNote.trim()} | ` : '') + '✅ تم تحديث مواعيد الشفت والإضافي وفق الجدول الشهري وإلغاء جزاء التأخير';
      }

      const matchingInc = newIncidentsForEmp.find(inc => {
        if (!inc) return false;
        if (s.id && inc.shiftId && String(inc.shiftId) === String(s.id)) return true;
        const isSameDate = inc.date === s.date;
        if (!isSameDate) return false;
        const isSameBranch = !inc.branchId || !s.branchId || String(inc.branchId).trim() === String(s.branchId).trim();
        const isSameTime = !inc.actualPunchInTime || !s.timeIn || inc.actualPunchInTime === s.timeIn;
        return isSameBranch && isSameTime;
      }) || newIncidentsForEmp.find(inc => {
        if (!inc || inc.date !== s.date) return false;
        const isSameBranch = !inc.branchId || !s.branchId || String(inc.branchId).trim() === String(s.branchId).trim();
        return isSameBranch;
      });

      const rawLateMins = (daySched && daySched.start && s.timeIn)
        ? Math.max(0, calculateLatenessMinutes(daySched.start, s.timeIn))
        : 0;
      const isCleanOnTime = !matchingInc && rawLateMins <= 0;
      const isLateExempt = matchingInc
        ? (matchingInc.status === 'approved' ? false : Boolean(matchingInc.status === 'approved_permission_exempt' || ((matchingInc.isCancelled || matchingInc.waived) && (matchingInc.cancellationReason || matchingInc.isManualOverride || s.latePenaltyWaived))))
        : Boolean(s.latePenaltyExempt && (s.waiveReason || s.modifiedBy));
      const shiftLateMins = matchingInc ? (matchingInc.lateMinutes !== undefined ? matchingInc.lateMinutes : rawLateMins) : rawLateMins;

      return {
        ...s,
        scheduledStart: (daySched && daySched.start) ? daySched.start : (matchingInc?.scheduledStartTime || s.scheduledStart),
        scheduledEnd: (daySched && daySched.end) ? daySched.end : s.scheduledEnd,
        scheduledHours: metrics.scheduledHours !== undefined ? metrics.scheduledHours : s.scheduledHours,
        regularHours: metrics.regularHours !== undefined ? metrics.regularHours : s.regularHours,
        overtimeHours: newOtHours,
        isOvertimeApproved: isApprovedOt,
        overtimeStatus: newOtHours > 0 ? (isApprovedOt ? 'approved' : metrics.overtimeStatus) : 'none',
        hours: isApprovedOt ? (metrics.regularHours + newOtHours) : (metrics.regularHours !== undefined ? metrics.regularHours : s.hours),
        netHours: metrics.netHours !== undefined ? metrics.netHours : s.netHours,
        actualWorkedHours: metrics.actualWorkedHours !== undefined ? metrics.actualWorkedHours : s.actualWorkedHours,
        lateMinutes: shiftLateMins,
        latenessMinutes: shiftLateMins,
        latePenaltyExempt: isLateExempt,
        penaltyAmount: matchingInc ? matchingInc.penaltyAmount : (isCleanOnTime ? 0 : s.penaltyAmount),
        statusLabel: newStatusLabel || s.statusLabel,
        note: shiftNote,
        notes: shiftNote
      };
    } catch {
      return s;
    }
  });

  // 6.6 تسوية وإلغاء طلبات الإضافي الزائفة المعلقة التي أصبحت ساعات عمل أساسية وفق الجدول المعتمد
  let cancelledFalseOtCount = 0;
  const finalRequests = updatedRequests.map((req) => {
    if (!req) return req;
    const isEmpMatch = String(req.employeeId) === empIdStr || (emp.code && String(req.employeeCode) === String(emp.code));
    if (!isEmpMatch) return req;

    const isOtReq = req.type === 'overtime' || req.type === 'extra_hours' || req.type === 'طلب اضافي' || req.type === 'إضافي' || String(req.id || '').startsWith('req_ot_');
    if (!isOtReq) return req;

    // لا نتدخل في الطلبات المعتمدة مسبقاً يدوياً أو المرفوضة صراحة
    if (req.status === 'approved' || req.status === 'rejected' || req.status === 'cancelled') return req;

    const reqDate = req.date || req.targetDate || req.details?.shiftDate;
    if (!reqDate) return req;

    // التحقق من الوردية المقابلة في updatedShifts
    const matchedShift = updatedShifts.find(s => s && s.date === reqDate && (String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code))));
    const otHours = matchedShift ? (parseFloat(matchedShift.overtimeHours) || 0) : 0;
    const actualH = matchedShift ? (parseFloat(matchedShift.actualWorkedHours || matchedShift.hours) || 0) : 0;
    const schedH = matchedShift ? (parseFloat(matchedShift.scheduledHours) || 0) : 0;

    // إذا كانت ساعات الإضافي أصبحت صفراً أو كانت ساعات العمل الفعلية ضمن ساعات الوردية المجدولة
    if (matchedShift && (otHours <= 0 || (schedH > 0 && actualH <= schedH))) {
      cancelledFalseOtCount++;
      return {
        ...req,
        status: 'cancelled',
        isCancelled: true,
        hours: 0,
        amount: 0,
        overtimeHours: 0,
        cancelledAt: new Date().toISOString(),
        cancellationReason: 'تم إلغاء طلب الإضافي تلقائياً لاعتماد وتطبيق جدول العمل الرسمي (ساعات الحضور ضمن الوردية المقررة)',
        adminNote: (req.adminNote ? req.adminNote + ' | ' : '') + 'ملغى آلياً: جدول شهري معتمد'
      };
    }
    return req;
  });

  const updatedAdjustments = (state.adjustments || []).filter(a => {
    if (!a) return false;
    const aId = String(a.id || '');
    const aReqId = String(a.requestId || '');
    if (tombstoneIds.has(aId) || tombstoneIds.has(aReqId)) return false;
    const isTargetInc = waivedIncidentIds.has(aId.replace('adj_', '')) || waivedIncidentIds.has(aReqId.replace('req_', ''));
    if (isTargetInc) return false;
    return true;
  });

  const updatedState = {
    ...state,
    shifts: updatedShifts,
    lateIncidents: updatedLateIncidents,
    requests: finalRequests,
    adjustments: updatedAdjustments,
    _deletedIds: Array.from(tombstoneIds)
  };

  return {
    updatedState,
    summary: {
      employeeId: emp.id,
      employeeName: emp.name,
      previousIncidentsCount: prevEmpIncidents.length,
      newIncidentsCount: newIncidentsForEmp.length,
      eliminatedIncidentsCount: eliminatedOrWaivedIncidents.length,
      waivedDeductionMinutes: waivedMins,
      waivedAmount: waivedMoney,
      cancelledFalseOvertimeCount: cancelledFalseOtCount,
      hasChanges: Boolean(eliminatedOrWaivedIncidents.length > 0 || waivedMins > 0 || Math.abs(prevDedMins - newDedMins) > 0 || cancelledFalseOtCount > 0)
    }
  };
}

/**
 * تسوية ذكية لعدة موظفين دفعة واحدة (Bulk Reconciliation)
 */
export function reconcileMultipleEmployeesScheduleChange({
  employeeIds = null,
  state,
  options = {}
}) {
  if (!state) return { updatedState: state, summary: { totalWaivedMinutes: 0, totalWaivedAmount: 0, affectedCount: 0 } };

  let currentState = state;
  let totalWaivedMinutes = 0;
  let totalWaivedAmount = 0;
  let affectedEmployees = [];

  const targetEmps = Array.isArray(employeeIds) && employeeIds.length > 0
    ? (state.employees || []).filter(e => employeeIds.map(String).includes(String(e.id)) || (e.code && employeeIds.map(String).includes(String(e.code))))
    : (state.employees || []);

  for (const emp of targetEmps) {
    if (!emp || !emp.id) continue;
    const { updatedState, summary } = reconcileEmployeeScheduleOrPunchChange({
      employeeId: emp.id,
      state: currentState,
      options
    });
    currentState = updatedState;
    if (summary.hasChanges) {
      totalWaivedMinutes += summary.waivedDeductionMinutes;
      totalWaivedAmount += summary.waivedAmount;
      affectedEmployees.push(summary);
    }
  }

  return {
    updatedState: currentState,
    summary: {
      totalWaivedMinutes,
      totalWaivedAmount: Math.round(totalWaivedAmount * 100) / 100,
      affectedCount: affectedEmployees.length,
      affectedEmployees
    }
  };
}

/**
 * 🌟 المحرك الموحد المعتمد لجلب وقائع وجزاءات التأخير الخاصة بالموظف
 * يضمن تطابق البيانات بنسبة 100% في جميع الشاشات:
 * (لوحة الإدارة العليا، لوحة مدير الفرع، بوابة الموظف)
 */
export function getUnifiedEmployeeLatePenalties(employee, state, options = {}) {
  const {
    branchId = null,
    filterFn = null,
    cycleMonth = null,
    includeCancelled = false
  } = options;

  if (!employee || !state) return [];
  const empIdStr = String(employee.id || employee.employeeId || '').trim();
  const empCodeStr = String(employee.code || employee.employeeCode || '').trim();
  const deletedIdsSet = new Set((state._deletedIds || []).map(String));

  const isEmpMatch = (item) => {
    if (!item) return false;
    const rId = String(item.employeeId || item.empId || '').trim();
    const rCode = String(item.employeeCode || item.empCode || '').trim();
    return (
      (empIdStr && (rId === empIdStr || rCode === empIdStr)) ||
      (empCodeStr && (rId === empCodeStr || rCode === empCodeStr))
    );
  };

  const isBranchMatch = (itemBId) => {
    if (!branchId || branchId === 'all') return true;
    const bStr = String(itemBId || '').trim();
    if (!bStr) return true; // السجلات غير المحددة بفرع تعتبر تابعة للموظف
    return bStr === String(branchId).trim();
  };

  const isDateMatch = (dateStr) => {
    if (!dateStr) return true;
    if (typeof filterFn === 'function') return filterFn(dateStr);
    if (cycleMonth && typeof cycleMonth === 'string') return String(dateStr).startsWith(cycleMonth);
    return true;
  };

  const list = [];
  const seenIds = new Set();
  const seenDates = new Set();

  // 1. من جدول lateIncidents (وقائع التأخير الآلية)
  (state.lateIncidents || []).forEach((inc) => {
    if (!inc || !isEmpMatch(inc)) return;
    if (deletedIdsSet.has(String(inc.id))) return;
    if (!includeCancelled && (inc.status === 'cancelled' || inc.isCancelled || inc.actionType === 'grace')) return;
    if (!isBranchMatch(inc.branchId)) return;
    if (!isDateMatch(inc.date)) return;

    const sId = String(inc.id);
    seenIds.add(sId);
    seenIds.add(`req_${sId}`);
    if (inc.date) seenDates.add(inc.date);

    const bObj = (state.branches || []).find((b) => String(b.id) === String(inc.branchId));
    const dayAmt = computeLatenessFinancialAmount(inc.deductionMinutes || 0, employee, inc.branchId, state, inc.date);
    const amount = dayAmt > 0 ? dayAmt : (parseFloat(inc.penaltyAmount) || 0);

    list.push({
      id: inc.id,
      sourceType: 'late_incident',
      employeeId: employee.id,
      employeeName: employee.name,
      employeeCode: employee.code || '',
      branchId: inc.branchId || employee.branchId,
      branchName: bObj?.name || inc.branchName || 'الفرع الرئيسي',
      date: inc.date,
      timeIn: inc.actualPunchInTime || '',
      scheduledTime: inc.scheduledStartTime || '',
      lateMinutes: inc.lateMinutes || 0,
      deductionMinutes: inc.deductionMinutes || 0,
      amount,
      ruleTitle: inc.violationTitle || `تأخير عن الشيفت (${inc.lateMinutes || 0} دقيقة)`,
      actionTitle: inc.actionLabel || `خصم ${inc.deductionMinutes || 0} دقيقة`,
      status: inc.status || 'approved',
      isCancelled: Boolean(inc.isCancelled || inc.status === 'cancelled'),
      cancellationReason: inc.cancellationReason || '',
      reason: inc.overrideReason || inc.reason || `حضور متأخر (${inc.lateMinutes || 0} دقيقة)`,
      objection: inc.objection || null,
      createdAt: inc.createdAt || inc.date
    });
  });

  // 2. من جدول requests (الجزاءات الإدارية وطلبات التأخير المعتمدة المنفصلة)
  (state.requests || []).forEach((r) => {
    if (!r || !isEmpMatch(r)) return;
    if (deletedIdsSet.has(String(r.id))) return;
    const isLateReq =
      r.subType === 'lateness' ||
      r.type === 'late_penalty' ||
      r.type === 'penalty' ||
      r.subType === 'penalty' ||
      String(r.id).startsWith('req_late_inc_');
    if (!isLateReq) return;
    if (!includeCancelled && (r.status === 'cancelled' || r.isCancelled)) return;
    if (!isBranchMatch(r.branchId)) return;

    const reqDate = r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    if (!isDateMatch(reqDate)) return;

    const sId = String(r.id);
    const cleanId = sId.replace(/^req_/, '');
    if (
      seenIds.has(sId) ||
      seenIds.has(cleanId) ||
      (reqDate && seenDates.has(reqDate) && (r.subType === 'lateness' || sId.startsWith('req_late_inc_')))
    ) {
      return;
    }
    seenIds.add(sId);

    const bObj = (state.branches || []).find((b) => String(b.id) === String(r.branchId));
    let amount = parseFloat(r.amount) || 0;
    if (!amount && (r.impactType === 'deduction_days' || r.deductionDays)) {
      let hourlyBase = parseFloat(employee.salary) || 0;
      let workDays = parseFloat(employee.workDaysPerMonth) || parseFloat(employee.workDays) || 26;
      let workHours = parseFloat(employee.workHoursPerDay) || parseFloat(employee.workHours) || 8;
      const dailyRate = workDays > 0 ? (hourlyBase * workHours) / workDays : (hourlyBase * workHours);
      amount = Math.round(dailyRate * (parseFloat(r.impactVal || r.deductionDays) || 1) * 100) / 100;
    }

    list.push({
      id: r.id,
      sourceType: 'request',
      employeeId: employee.id,
      employeeName: employee.name,
      employeeCode: employee.code || '',
      branchId: r.branchId || employee.branchId,
      branchName: bObj?.name || 'الفرع الرئيسي',
      date: reqDate,
      timeIn: r.timeIn || '',
      scheduledTime: r.scheduledTime || '',
      lateMinutes: r.lateMinutes || r.latenessMinutes || 0,
      deductionMinutes: r.deductionMinutes || 0,
      amount,
      ruleTitle:
        r.ruleTitle ||
        (r.subType === 'lateness' ? `تأخير (${r.latenessMinutes || ''} د)` : (r.reason || 'جزاء إداري')),
      actionTitle:
        r.actionTitle ||
        (r.deductionDays
          ? `خصم ${r.deductionDays} يوم`
          : amount > 0
            ? `خصم ${amount} ج.م`
            : 'تنبيه موثق'),
      status: r.status || (r.adminApproved ? 'approved' : 'pending_admin'),
      isCancelled: Boolean(r.isCancelled || r.status === 'cancelled'),
      cancellationReason: r.cancellationReason || '',
      reason: r.reason || r.details || 'مخالفة لائحية',
      objection: r.objection || null,
      createdAt: r.createdAt || reqDate
    });
  });

  return list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

