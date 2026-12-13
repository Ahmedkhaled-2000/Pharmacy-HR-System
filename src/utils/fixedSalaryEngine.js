/**
 * fixedSalaryEngine.js
 * المحرك النقي لحساب رواتب الموظفين بنظام الراتب الثابت الأساسي (Fixed Salary Payroll Engine)
 *
 * يدعم المنطقيات الثلاث المعتمدة:
 * 1. fixed_full: الراتب الكامل بغض النظر عن البصمات (مع خصم الإجازة بدون أجر فقط، و0 إضافي، و0 لائحة تأخير).
 * 2. fixed_punch_day: احتساب اليوم بالبصمة (دخول + خروج) مع خيار الحد الأدنى لصافي ساعات اليوم بعد خصم البريك،
 *    واعتماد الإضافي، ولائحة التأخيرات الاختيارية.
 * 3. fixed_actual_strict: الالتزام الصارم بدقائق التأخير والخروج المبكر بعد فترة السماح، مع معالجة الأذونات
 *    المدفوعة وغير المدفوعة والملغاة، وسقف خصم يومي <= أجر اليوم، وتراكم لائحة التأخيرات عند تفعيلها.
 */

import { resolveEffectiveWagePolicy, calculateFixedSalaryRates, resolveEffectiveBranchHireDate } from './wagePolicyHelper.js';
import { calculateShiftMetrics } from './workHoursEngine.js';
import {
  getEmployeeDaySchedule,
  getDayShiftsList,
  isNoShiftDayItem,
  isOffDayItem,
  normalizeDateStr
} from './rosterEngine.js';
import {
  recalculateEmployeeCycleLateness,
  calculateLatenessMinutes
} from './latePenaltyEngine.js';
import { arabicWeekday, getEmployeeApprovedLeaves } from './formatters.js';
import { getRealTodayStr } from './timeEngine.js';
import { getCycleDateRange } from './periodEngine.js';
import { isBranchMatch } from './branchMatcher.js';

export const FIXED_HOURS_DEFICIT_REJECTION_REASON = 'لم يتم قضاء عدد الساعات المعتمدة لك';
export const FIXED_HOURS_DEFICIT_PENDING_REASON = 'بانتظار موافقة الإدارة العليا على ساعات اليوم';

const VALID_BRANCH_TIME_EMPTY = new Set(['', '—', 'غير مسجل', 'قيد العمل']);

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalizeArabicDayName(name) {
  return String(name || '').trim().replace(/[إأآ]/g, 'ا');
}

function hasDateInCollection(collection, dateStr) {
  if (!collection || !dateStr) return false;
  if (collection instanceof Set) return collection.has(dateStr);
  if (Array.isArray(collection)) return collection.includes(dateStr);
  if (collection instanceof Map) return Boolean(collection.get(dateStr));
  if (typeof collection === 'object') return Boolean(collection[dateStr]);
  return false;
}

function doesMatchEmployee(record, empIdStr, empCodeStr) {
  if (!record) return false;
  const rId = String(record.employeeId ?? record.empId ?? '').trim();
  const rCode = String(record.employeeCode ?? record.empCode ?? '').trim();
  return Boolean(
    (empIdStr && (rId === empIdStr || rCode === empIdStr)) ||
    (empCodeStr && (rId === empCodeStr || rCode === empCodeStr))
  );
}

function doesMatchEmployeeObj(empObj, empIdStr, empCodeStr) {
  if (!empObj) return false;
  const eId = String(empObj.id ?? '').trim();
  const eCode = String(empObj.code ?? '').trim();
  return Boolean(
    (empIdStr && (eId === empIdStr || eCode === empIdStr)) ||
    (empCodeStr && (eId === empCodeStr || eCode === empCodeStr))
  );
}

function isRealTimeValue(val) {
  if (val === null || val === undefined) return false;
  const clean = String(val).trim();
  if (VALID_BRANCH_TIME_EMPTY.has(clean)) return false;
  return !clean.includes('قيد العمل') && !clean.includes('غير مسجل');
}

function isShiftCancelledOrRejected(shift) {
  if (!shift) return true;
  if (shift.status === 'cancelled' || shift.isCancelled) return true;
  if (shift.status === 'rejected_photo' || shift.isRejectedPhoto || shift.attendanceRejected) return true;
  const statusLabel = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isOvertimeOnlyRejection = Boolean(
    shift.rejectedOvertime === true ||
    shift.overtimeStatus === 'rejected' ||
    statusLabel.includes('إضافي مرفوض') ||
    statusLabel.includes('إضافي مستبعد') ||
    statusLabel.includes('حضور معتمد')
  );
  if ((shift.status === 'rejected' || shift.rejected) && !isOvertimeOnlyRejection) return true;
  if (
    statusLabel &&
    !isOvertimeOnlyRejection &&
    (statusLabel.includes('ملغي') ||
      statusLabel.includes('بصمة ملغاة') ||
      statusLabel.includes('بصمة مرفوضة') ||
      statusLabel.includes('حضور مرفوض') ||
      statusLabel === 'مرفوض' ||
      statusLabel.includes('رفض الصورة'))
  ) {
    return true;
  }
  return false;
}

function hasCompletedShiftPunch(shift) {
  if (!shift) return false;
  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;
  if (isRealTimeValue(timeIn) && isRealTimeValue(timeOut)) return true;
  if (isRealTimeValue(timeIn) && !isRealTimeValue(timeOut)) return false;
  const explicitHours = parseFloat(
    shift.actualWorkedHours ?? shift.netHours ?? shift.hours ?? shift.workHours ?? 0
  ) || 0;
  return explicitHours > 0;
}

function parseTimeToMinutes(timeStr) {
  if (!timeStr) return null;
  const clean = String(timeStr).trim().slice(0, 5);
  const parts = clean.split(':');
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function calculateEarlyExitMinutes(schedStartStr, schedEndStr, actualInStr, actualOutStr, shift = {}) {
  const sStart = parseTimeToMinutes(schedStartStr);
  const sEndRaw = parseTimeToMinutes(schedEndStr);
  const aOutRaw = parseTimeToMinutes(actualOutStr);
  if (sEndRaw === null || aOutRaw === null) return 0;

  if (sStart === null) {
    let diff = sEndRaw - aOutRaw;
    if (diff > 720) diff -= 1440;
    else if (diff < -720) diff += 1440;
    return Math.max(0, diff);
  }

  const isSchedOvernight = sEndRaw <= sStart;
  const sEndAbs = isSchedOvernight ? sEndRaw + 1440 : sEndRaw;
  const aInRaw = parseTimeToMinutes(actualInStr);
  const isDateCrossing = Boolean(
    shift?.timeOutDate && shift?.date && String(shift.timeOutDate).slice(0, 10) > String(shift.date).slice(0, 10)
  );
  const isActualOvernight = isDateCrossing || Boolean(shift?.isOvernight) || (aInRaw !== null && aOutRaw < aInRaw);

  let aOutAbs = aOutRaw;
  if (isSchedOvernight) {
    if (aOutRaw < sStart || isDateCrossing) {
      aOutAbs = aOutRaw + 1440;
    }
  } else if (isActualOvernight && aOutRaw < (aInRaw !== null ? aInRaw : sStart)) {
    aOutAbs = aOutRaw + 1440;
  }

  return Math.max(0, sEndAbs - aOutAbs);
}

function resolveCycleDatesList(cycleDates, monthStr, orgSettings) {
  if (Array.isArray(cycleDates) && cycleDates.length > 0) {
    const unique = new Set();
    for (const d of cycleDates) {
      const clean = normalizeDateStr(d);
      if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) unique.add(clean);
    }
    return Array.from(unique).sort();
  }

  const cleanMonth = monthStr ? String(monthStr).trim().slice(0, 7) : '';
  if (!/^\d{4}-\d{2}$/.test(cleanMonth)) return [];

  let startDate = '';
  let endDate = '';
  try {
    const range = getCycleDateRange(cleanMonth, orgSettings || {});
    if (range?.startDate && range?.endDate) {
      startDate = range.startDate;
      endDate = range.endDate;
    }
  } catch {
    startDate = '';
  }

  if (!startDate || !endDate) {
    const [y, m] = cleanMonth.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    startDate = `${cleanMonth}-01`;
    endDate = `${cleanMonth}-${String(daysInMonth).padStart(2, '0')}`;
  }

  const out = [];
  const cur = new Date(startDate + 'T00:00:00');
  const end = new Date(endDate + 'T00:00:00');
  if (!Number.isNaN(cur.getTime()) && !Number.isNaN(end.getTime()) && cur <= end) {
    while (cur <= end) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      out.push(`${y}-${m}-${d}`);
      cur.setDate(cur.getDate() + 1);
    }
  }
  return out;
}

/**
 * حساب نطاق الفترة المحتسبة للدورة (بداية فعلية، نهاية فعلية، واكتمال الدورة)
 */
export function evaluateCycleSpan({ sortedDates = [], todayStr = null, hireDate = null, termDate = null }) {
  if (!Array.isArray(sortedDates) || sortedDates.length === 0) {
    return {
      cycleStart: '',
      cycleEnd: '',
      effectiveToday: todayStr ? normalizeDateStr(todayStr) : getRealTodayStr(),
      effectiveStart: '',
      effectiveEnd: '',
      completedCycle: false
    };
  }

  const cycleStart = sortedDates[0];
  const cycleEnd = sortedDates[sortedDates.length - 1];
  const effectiveToday = todayStr ? normalizeDateStr(todayStr) : getRealTodayStr();
  const cleanHire = hireDate ? normalizeDateStr(hireDate) : '';
  const cleanTerm = termDate ? normalizeDateStr(termDate) : '';

  const effectiveStart = (cleanHire && cleanHire > cycleStart) ? cleanHire : cycleStart;
  const upperBound = effectiveToday < cycleEnd ? effectiveToday : cycleEnd;
  const effectiveEnd = (cleanTerm && cleanTerm < upperBound) ? cleanTerm : upperBound;
  const completedCycle = Boolean(
    effectiveToday >= cycleEnd &&
    effectiveStart === cycleStart &&
    effectiveEnd === cycleEnd
  );

  return {
    cycleStart,
    cycleEnd,
    effectiveToday,
    effectiveStart,
    effectiveEnd,
    completedCycle
  };
}

function deduplicateDayShifts(dayShifts) {
  if (!Array.isArray(dayShifts) || dayShifts.length <= 1) return dayShifts || [];
  const clusters = [];
  for (const s of dayShifts) {
    const sInMins = parseTimeToMinutes(s.timeIn || s.checkIn);
    let matchedCluster = null;
    for (const cluster of clusters) {
      const rep = cluster[0];
      const repInMins = parseTimeToMinutes(rep.timeIn || rep.checkIn);
      const isSameTime = sInMins !== null && repInMins !== null
        ? Math.abs(sInMins - repInMins) <= 60
        : false;
      if (isSameTime || (s.id && rep.id && String(s.id) === String(rep.id))) {
        matchedCluster = cluster;
        break;
      }
    }
    if (matchedCluster) matchedCluster.push(s);
    else clusters.push([s]);
  }

  return clusters.map((cluster) => {
    if (cluster.length === 1) return cluster[0];
    return [...cluster].sort((a, b) => {
      const aManual = Boolean(a.isManual || a.manualPunch || a.adminApproved || a.editedByAdmin);
      const bManual = Boolean(b.isManual || b.manualPunch || b.adminApproved || b.editedByAdmin);
      if (aManual !== bManual) return aManual ? -1 : 1;
      const aOut = hasCompletedShiftPunch(a);
      const bOut = hasCompletedShiftPunch(b);
      if (aOut !== bOut) return aOut ? -1 : 1;
      const aHrs = parseFloat(a.actualWorkedHours || a.hours || 0) || 0;
      const bHrs = parseFloat(b.actualWorkedHours || b.hours || 0) || 0;
      return bHrs - aHrs;
    })[0];
  });
}

function buildEffectiveEmployee(emp, branchDetail, targetBranchId, policy = null) {
  if (!emp) return emp;

  const effectiveBreak = Number.isFinite(Number(policy?.breakHours))
    ? Math.max(0, Number(policy.breakHours))
    : Math.max(
        0,
        parseFloat(
          branchDetail?.fixedSalaryConfig?.breakHoursPerDay ??
            branchDetail?.fixedSalaryConfig?.breakHours ??
            branchDetail?.breakHours ??
            emp?.fixedSalaryConfig?.breakHoursPerDay ??
            emp?.fixedSalaryConfig?.breakHours ??
            emp?.breakHours ??
            emp?.defaultBreakHours ??
            0
        ) || 0
      );

  const existingDetails = Array.isArray(emp.branchesDetails) ? emp.branchesDetails.map((b) => (b ? { ...b } : b)) : [];
  const bdId = branchDetail?.branchId || branchDetail?.id || targetBranchId || emp.branchId;

  let updatedDetails = existingDetails;
  if (branchDetail) {
    const mergedDetail = bdId
      ? { ...branchDetail, branchId: bdId, breakHours: effectiveBreak }
      : { ...branchDetail, breakHours: effectiveBreak };
    if (bdId) {
      const idx = existingDetails.findIndex((b) => b && isBranchMatch(b.branchId || b.id, { id: bdId, branchName: branchDetail.branchName }));
      if (idx >= 0) {
        updatedDetails[idx] = { ...existingDetails[idx], ...mergedDetail };
      } else {
        updatedDetails = [...existingDetails, mergedDetail];
      }
    }
  } else if (bdId && existingDetails.length > 0) {
    const idx = existingDetails.findIndex((b) => b && isBranchMatch(b.branchId || b.id, { id: bdId }));
    if (idx >= 0) {
      updatedDetails[idx] = { ...existingDetails[idx], breakHours: effectiveBreak };
    }
  }

  // Ensure branchesDetails[0].breakHours matches effectiveBreak on this branch-scoped clone
  // so workHoursEngine.js fallback chain cannot leak another branch's breakHours when effectiveBreak is 0.
  if (updatedDetails.length > 0 && updatedDetails[0]) {
    updatedDetails[0] = { ...updatedDetails[0], breakHours: effectiveBreak };
  }

  const isRootBranch = !branchDetail || !bdId || !emp.branchId || isBranchMatch(emp.branchId, { id: bdId, branchName: branchDetail?.branchName });
  const branchRestDays =
    Array.isArray(branchDetail?.weeklyRestDays) && branchDetail.weeklyRestDays.length > 0
      ? branchDetail.weeklyRestDays
      : null;

  return {
    ...emp,
    ...(isRootBranch && branchDetail?.wageMode ? { wageMode: branchDetail.wageMode } : {}),
    ...(isRootBranch && branchDetail?.fixedSalaryConfig ? { fixedSalaryConfig: branchDetail.fixedSalaryConfig } : {}),
    ...(isRootBranch && branchDetail?.salary !== undefined ? { salary: branchDetail.salary } : {}),
    ...(isRootBranch && branchDetail?.workHoursPerDay !== undefined ? { workHoursPerDay: branchDetail.workHoursPerDay } : {}),
    ...(isRootBranch && branchDetail?.workDaysPerMonth !== undefined ? { workDaysPerMonth: branchDetail.workDaysPerMonth } : {}),
    ...(branchRestDays ? { weeklyRestDays: branchRestDays } : {}),
    breakHours: effectiveBreak,
    defaultBreakHours: effectiveBreak,
    branchesDetails: updatedDetails
  };
}

function collectPermissionsMap({ empIdStr, empCodeStr, permissionsByDate, requests, state }) {
  const rawList = [];

  if (permissionsByDate instanceof Map) {
    for (const [dateKey, val] of permissionsByDate.entries()) {
      const items = Array.isArray(val) ? val : [val];
      for (const item of items) {
        if (item && typeof item === 'object') {
          rawList.push({ ...item, date: item.date || dateKey });
        }
      }
    }
  } else if (permissionsByDate && typeof permissionsByDate === 'object') {
    for (const [dateKey, val] of Object.entries(permissionsByDate)) {
      const items = Array.isArray(val) ? val : [val];
      for (const item of items) {
        if (item && typeof item === 'object') {
          rawList.push({ ...item, date: item.date || dateKey });
        }
      }
    }
  }

  const requestSources = [
    ...(Array.isArray(requests) ? requests : []),
    ...(Array.isArray(state?.requests) ? state.requests : []),
    ...(Array.isArray(state?.permissionRequests) ? state.permissionRequests : []),
    ...(Array.isArray(state?.permissions) ? state.permissions : []),
    ...(Array.isArray(state?.employeePermissions) ? state.employeePermissions : [])
  ];

  for (const r of requestSources) {
    if (!r || !doesMatchEmployee(r, empIdStr, empCodeStr)) continue;
    const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
    const isPerm =
      t.includes('perm') ||
      t.includes('إذن') ||
      t.includes('اذن') ||
      r.permType === 'late' ||
      r.permType === 'early' ||
      t === 'late_permission' ||
      t === 'early_leave' ||
      t === 'permission';
    if (isPerm) rawList.push(r);
  }

  const dedupedByKey = new Map();
  for (const r of rawList) {
    const rDate = String(r.date || r.startDate || r.effectiveDate || r.reqDate || '').slice(0, 10);
    if (!rDate) continue;
    const key = r.id
      ? String(r.id)
      : `${r.employeeId || empIdStr}_${rDate}_${r.type || r.permType || 'perm'}_${r.startTime || ''}`;
    const prev = dedupedByKey.get(key);
    if (!prev) {
      dedupedByKey.set(key, { ...r, date: rDate });
    } else {
      const pRev = Number(prev.decisionRevision) || 0;
      const cRev = Number(r.decisionRevision) || 0;
      if (cRev > pRev) {
        dedupedByKey.set(key, { ...prev, ...r, date: rDate });
      } else if (cRev === pRev) {
        const pTime = new Date(prev.decisionUpdatedAt || prev.cancelledAt || prev.updatedAt || prev.approvedAt || 0).getTime() || 0;
        const cTime = new Date(r.decisionUpdatedAt || r.cancelledAt || r.updatedAt || r.approvedAt || 0).getTime() || 0;
        if (cTime > pTime || (cTime === pTime && (r.isCancelled || r.status === 'cancelled'))) {
          dedupedByKey.set(key, { ...prev, ...r, date: rDate });
        }
      }
    }
  }

  const byDate = new Map();
  for (const perm of dedupedByKey.values()) {
    if (!byDate.has(perm.date)) byDate.set(perm.date, []);
    byDate.get(perm.date).push(perm);
  }
  return { byDate, allPermissions: Array.from(dedupedByKey.values()) };
}

function classifyPermissionRecord(perm) {
  if (!perm) return 'none';
  if (
    perm.status === 'cancelled' ||
    perm.isCancelled === true ||
    perm.status === 'rejected' ||
    perm.isRejected === true ||
    perm.status === 'waived' ||
    perm.voidedOnShiftDelete === true ||
    perm.decoupledFromPunch === true ||
    perm.voidedOnManualPunch === true
  ) {
    return 'cancelled';
  }
  const requiresAdminOnly = Boolean(perm.isExceptional || perm.targetApproval === 'admin_only');
  const isApproved =
    perm.status === 'approved' ||
    perm.adminApproved === true ||
    perm.isApproved === true ||
    perm.status === 'approved_permission_exempt' ||
    (!requiresAdminOnly && (perm.branchApproved === true || perm.managerApproved === true || perm.managerStatus === 'approved'));
  if (!isApproved) return 'none';

  const isUnpaid = Boolean(
    perm.compensationType === 'unpaid' ||
    perm.isUnpaid === true ||
    perm.isUnpaidPermission === true
  );
  return isUnpaid ? 'unpaid' : 'paid';
}

function circularTimeDiffMinutes(t1Str, t2Str) {
  const m1 = parseTimeToMinutes(t1Str);
  const m2 = parseTimeToMinutes(t2Str);
  if (m1 === null || m2 === null) return null;
  let diff = Math.abs(m1 - m2);
  if (diff > 720) diff = 1440 - diff;
  return diff;
}

function doesPermissionCoverSide(perm, side, schedStart, schedEnd) {
  const pType = String(perm.type || perm.requestType || perm.subType || '').toLowerCase();
  if (pType === 'late_permission' || perm.permType === 'late') {
    return side === 'arrival';
  }
  if (pType === 'early_leave' || perm.permType === 'early') {
    return side === 'early';
  }
  // Legacy untyped permission: match startTime..endTime side when available, otherwise both
  const pStart = perm.startTime || perm.fromTime || '';
  const pEnd = perm.endTime || perm.toTime || '';
  if (pStart && pEnd && schedStart && schedEnd) {
    const distToStart = circularTimeDiffMinutes(pStart, schedStart);
    const distToEnd = circularTimeDiffMinutes(pEnd, schedEnd);
    const coversArrival = distToStart !== null && distToStart <= 90;
    const coversEarly = distToEnd !== null && distToEnd <= 90;
    if (coversArrival || coversEarly) {
      return side === 'arrival' ? coversArrival : coversEarly;
    }
  }
  return true;
}

/**
 * استخراج الجدول الفعال ليوم محدد مع تطبيق بديل أيام الراحة وساعات الملف عند غياب جدول شهري معتمد
 */
export function resolveDayEffectiveSchedule({
  emp,
  branchDetail = null,
  dateStr,
  state = {},
  targetBranchId = null,
  policy = null,
  hasWorkedHere = false,
  otherBranchActiveDates = null,
  isSecondaryOverlay = false
}) {
  const isFixedFullContracted = policy?.logicType === 'fixed_full' && !isSecondaryOverlay;
  // عند تعطيل احتساب الإجازات والراحات في المنطق الأول: تجاهل تام للجدول الشهري
  if (isFixedFullContracted && policy?.countLeavesInFixedFull === false) {
    return {
      dayType: 'workday',
      isOff: false,
      isNoShift: false,
      isOtherBranch: false,
      isFallbackSchedule: false,
      isRosterSkipped: true,
      start: '',
      end: '',
      hours: policy?.workHoursPerDay || 8,
      shifts: []
    };
  }
  const isOtherBranchDate = !hasWorkedHere && hasDateInCollection(otherBranchActiveDates, dateStr);
  const daySchedule = emp?.id
    ? getEmployeeDaySchedule(emp.id, dateStr, state, targetBranchId)
    : null;

  const actualBranchHire = resolveEffectiveBranchHireDate(emp, branchDetail || targetBranchId);
  const isActualPreHire = Boolean(
    (actualBranchHire && dateStr < actualBranchHire) ||
    (!actualBranchHire && daySchedule?.isPreHire)
  );

  if (daySchedule && !daySchedule.isFallback) {
    if (isActualPreHire) {
      if (!isFixedFullContracted) {
        return {
          dayType: 'out_of_contract',
          isOff: true,
          isNoShift: false,
          isOtherBranch: false,
          isFallbackSchedule: false,
          start: '',
          end: '',
          hours: 0,
          shifts: []
        };
      }
      // المنطق 1 (راتب كامل ثابت): الحماية التعاقدية تُحسم عبر span (effectiveStart..effectiveEnd)؛ نتجاهل الختم القديم أو نستكمل
    }

    if (!hasWorkedHere && (daySchedule.isOtherBranchShift || isOtherBranchDate)) {
      if (!isFixedFullContracted) {
        return {
          dayType: 'other_branch',
          isOff: true,
          isNoShift: false,
          isOtherBranch: true,
          isFallbackSchedule: false,
          start: '',
          end: '',
          hours: 0,
          shifts: []
        };
      }
      // المنطق 1 (راتب كامل ثابت): لا يُسقط تداخل فرع آخر شفت هذا الفرع ولا يرميه للجدول الافتراضي
    }

    if (hasWorkedHere && daySchedule.isOtherBranchShift) {
      return {
        dayType: 'workday',
        isOff: false,
        isNoShift: false,
        isOtherBranch: false,
        isFallbackSchedule: false,
        start: '',
        end: '',
        hours: policy?.workHoursPerDay || 8,
        shifts: []
      };
    }

    if (isNoShiftDayItem(daySchedule)) {
      if (!isFixedFullContracted) {
        return {
          dayType: 'no_shift',
          isOff: false,
          isNoShift: true,
          isOtherBranch: false,
          isFallbackSchedule: false,
          start: '',
          end: '',
          hours: 0,
          shifts: []
        };
      }
      // المنطق 1: عدم جدولة ورديات (no_shift) لا يوقف الراتب الثابت الكامل لهذا الفرع
      return {
        dayType: 'no_shift',
        isOff: false,
        isNoShift: true,
        isOtherBranch: false,
        isFallbackSchedule: false,
        start: '',
        end: '',
        hours: policy?.workHoursPerDay || 8,
        shifts: []
      };
    }

    if (isOffDayItem(daySchedule) && !daySchedule.isPreHire && !daySchedule.isOtherBranchShift) {
      const isMatchedTargetOff = !targetBranchId || !daySchedule.branchId || isBranchMatch(daySchedule.branchId, { id: targetBranchId });
      if (!isFixedFullContracted || (isMatchedTargetOff && !daySchedule.isSynthesizedWeekdayPattern)) {
        return {
          dayType: 'rest',
          isOff: true,
          isNoShift: false,
          isOtherBranch: false,
          isFallbackSchedule: false,
          start: '',
          end: '',
          hours: 0,
          shifts: []
        };
      }
    }

    const schedShifts = getDayShiftsList(daySchedule, targetBranchId);
    const hasExplicitWorkday = !isOffDayItem(daySchedule) && !isNoShiftDayItem(daySchedule) && (schedShifts.length > 0 || (daySchedule.start && daySchedule.end));
    if (hasExplicitWorkday || isFixedFullContracted) {
      const isVariableDay = Boolean(
        daySchedule.variable ||
        daySchedule.isVariable ||
        emp?.noMonthlySchedule ||
        emp?.isVariableHours ||
        emp?.variableHours ||
        emp?.hasNoRoster
      );
      const totalSchedHours = isVariableDay && policy?.workHoursPerDay
        ? policy.workHoursPerDay
        : (schedShifts.length > 0
          ? round2(schedShifts.reduce((acc, s) => acc + (parseFloat(s.hours) || 0), 0))
          : (parseFloat(daySchedule.hours) || policy?.workHoursPerDay || 8));

      return {
        dayType: 'workday',
        isOff: false,
        isNoShift: false,
        isOtherBranch: false,
        isFallbackSchedule: false,
        start: daySchedule.start || schedShifts[0]?.start || '',
        end: daySchedule.end || schedShifts[0]?.end || '',
        hours: totalSchedHours,
        shifts: schedShifts
      };
    }
  }

  // Fallback for fixed_salary employees without an approved monthly roster
  const arDay = normalizeArabicDayName(arabicWeekday(dateStr));
  const rawRestDays =
    (Array.isArray(branchDetail?.weeklyRestDays) && branchDetail.weeklyRestDays.length > 0 && branchDetail.weeklyRestDays) ||
    (Array.isArray(emp?.weeklyRestDays) && emp.weeklyRestDays.length > 0 && emp.weeklyRestDays) ||
    (Array.isArray(emp?.weekly_off_days) && emp.weekly_off_days.length > 0 && emp.weekly_off_days) ||
    (Array.isArray(emp?.offDays) && emp.offDays.length > 0 && emp.offDays) ||
    ['الجمعة'];
  const isProfileRest = rawRestDays.some((d) => normalizeArabicDayName(d) === arDay);

  if (isProfileRest) {
    return {
      dayType: 'rest',
      isOff: true,
      isNoShift: false,
      isOtherBranch: false,
      isFallbackSchedule: true,
      start: '',
      end: '',
      hours: 0,
      shifts: []
    };
  }

  if (!isFixedFullContracted && isOtherBranchDate) {
    return {
      dayType: 'other_branch',
      isOff: true,
      isNoShift: false,
      isOtherBranch: true,
      isFallbackSchedule: true,
      start: '',
      end: '',
      hours: 0,
      shifts: []
    };
  }

  return {
    dayType: 'workday',
    isOff: false,
    isNoShift: false,
    isOtherBranch: false,
    isFallbackSchedule: true,
    start: '',
    end: '',
    hours: policy?.workHoursPerDay || 8,
    shifts: []
  };
}

function resolveRestDayOvertimeStatus(shift, empIdStr, empCodeStr, dateStr, requestsPool) {
  const statusLabel = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isManualAdmin = Boolean(
    shift.isManual || shift.manualPunch || shift.editedByAdmin || shift.isAdminCreated
  );
  if (
    shift.overtimeStatus === 'rejected' ||
    shift.rejectedOvertime === true ||
    statusLabel.includes('إضافي مرفوض') ||
    statusLabel.includes('إضافي مستبعد')
  ) {
    return 'rejected';
  }
  if (
    shift.overtimeStatus === 'approved' ||
    shift.isOvertimeApproved === true ||
    (isManualAdmin && shift.adminApproved)
  ) {
    return 'approved';
  }

  const linkedReq = (requestsPool || []).find((r) => {
    if (!r) return false;
    const isOt = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
    if (!isOt) return false;
    if (shift.id && (r.shiftId === shift.id || r.id === shift.overtimeRequestId || r.id === shift.linkedRequestId)) {
      return true;
    }
    const rDate = String(r.date || r.targetDate || r.details?.shiftDate || '').slice(0, 10);
    return rDate === dateStr && doesMatchEmployee(r, empIdStr, empCodeStr);
  });

  if (linkedReq) {
    if (linkedReq.status === 'rejected' || linkedReq.adminRejected === true) return 'rejected';
    if (linkedReq.status === 'approved' || linkedReq.adminApproved === true) return 'approved';
    return 'pending';
  }
  return 'pending';
}

function resolveFixedDayHoursApprovalStatus({ empIdStr, empCodeStr, dateStr, dayShifts, requestsPool }) {
  const shiftIdsSet = new Set(dayShifts.map((s) => s?.id).filter(Boolean).map(String));
  const deterministicId = `req_fdh_${empIdStr}_${dateStr}`;

  const matchingReqs = (requestsPool || [])
    .filter((r) => {
      if (!r || r.type !== 'fixed_day_hours_approval') return false;
      if (r.status === 'cancelled' || r.isCancelled === true) return false;
      const rDate = String(r.date || r.targetDate || '').slice(0, 10);
      const idMatch = r.id && String(r.id) === deterministicId;
      const shiftMatch =
        (r.shiftId && shiftIdsSet.has(String(r.shiftId))) ||
        (Array.isArray(r.shiftIds) && r.shiftIds.some((sid) => shiftIdsSet.has(String(sid))));
      const empMatch = doesMatchEmployee(r, empIdStr, empCodeStr);
      return idMatch || (empMatch && (rDate === dateStr || shiftMatch));
    })
    .sort((a, b) => {
      const revDiff = (Number(b.decisionRevision) || 0) - (Number(a.decisionRevision) || 0);
      if (revDiff !== 0) return revDiff;
      const tA = new Date(a.decisionUpdatedAt || a.updatedAt || a.approvedAt || a.createdAt || 0).getTime() || 0;
      const tB = new Date(b.decisionUpdatedAt || b.updatedAt || b.approvedAt || b.createdAt || 0).getTime() || 0;
      return tB - tA;
    });

  if (matchingReqs.length > 0) {
    const top = matchingReqs[0];
    if (top.status === 'rejected' || top.adminRejected === true) return 'rejected';
    if (top.status === 'approved' || top.adminApproved === true) return 'approved';
    return 'pending';
  }

  for (const s of dayShifts) {
    if (s?.fixedHoursApprovalStatus === 'rejected') return 'rejected';
  }
  for (const s of dayShifts) {
    if (s?.fixedHoursApprovalStatus === 'approved') return 'approved';
  }
  return 'pending';
}

function evaluateLogic2Day({
  empIdStr,
  empCodeStr,
  dateStr,
  daySched,
  dayShifts,
  shiftMetricsList,
  policy,
  rates,
  requestsPool
}) {
  const actualWorkedHours = round2(
    shiftMetricsList.reduce((acc, m) => acc + (m.actualWorkedHours || 0), 0)
  );

  if (!policy.requireMinHoursThreshold) {
    return {
      actualWorkedHours,
      requiredHours: 0,
      hoursDeficitStatus: 'none',
      hoursDeficitReason: null,
      hoursDeficitDeduction: 0,
      rejectedDeficitDay: 0,
      pendingDeficitDay: 0,
      status: 'worked'
    };
  }

  const scheduledHours = daySched.hours > 0 ? daySched.hours : policy.workHoursPerDay;
  const requiredHours = policy.thresholdMode === 'fixed_hours'
    ? round2(policy.thresholdValue)
    : round2(scheduledHours * (policy.thresholdValue / 100));

  if (actualWorkedHours >= requiredHours) {
    return {
      actualWorkedHours,
      requiredHours,
      hoursDeficitStatus: 'none',
      hoursDeficitReason: null,
      hoursDeficitDeduction: 0,
      rejectedDeficitDay: 0,
      pendingDeficitDay: 0,
      status: 'worked'
    };
  }

  const approvalStatus = resolveFixedDayHoursApprovalStatus({
    empIdStr,
    empCodeStr,
    dateStr,
    dayShifts,
    requestsPool
  });

  if (approvalStatus === 'approved') {
    return {
      actualWorkedHours,
      requiredHours,
      hoursDeficitStatus: 'approved',
      hoursDeficitReason: null,
      hoursDeficitDeduction: 0,
      rejectedDeficitDay: 0,
      pendingDeficitDay: 0,
      status: 'hours_deficit_approved'
    };
  }

  if (approvalStatus === 'rejected') {
    return {
      actualWorkedHours,
      requiredHours,
      hoursDeficitStatus: 'rejected',
      hoursDeficitReason: FIXED_HOURS_DEFICIT_REJECTION_REASON,
      hoursDeficitDeduction: rates.dailyRate,
      rejectedDeficitDay: 1,
      pendingDeficitDay: 0,
      status: 'hours_deficit_rejected'
    };
  }

  return {
    actualWorkedHours,
    requiredHours,
    hoursDeficitStatus: 'pending',
    hoursDeficitReason: FIXED_HOURS_DEFICIT_PENDING_REASON,
    hoursDeficitDeduction: rates.dailyRate,
    rejectedDeficitDay: 0,
    pendingDeficitDay: 1,
    status: 'hours_deficit_pending'
  };
}

function evaluateLogic3Day({
  daySched,
  dayShifts,
  datePermissions,
  policy,
  rates
}) {
  const activePaidPerms = [];
  const activeUnpaidPerms = [];
  let hasCancelledPerm = false;

  for (const perm of datePermissions || []) {
    const cls = classifyPermissionRecord(perm);
    if (cls === 'paid') activePaidPerms.push(perm);
    else if (cls === 'unpaid') activeUnpaidPerms.push(perm);
    else if (cls === 'cancelled') hasCancelledPerm = true;
  }

  let strictLateMinutes = 0;
  let strictEarlyMinutes = 0;

  dayShifts.forEach((shift, idx) => {
    const schedWindow =
      daySched.shifts?.[idx] ||
      daySched.shifts?.[0] ||
      (daySched.start && daySched.end ? { start: daySched.start, end: daySched.end } : null) ||
      (shift.scheduledStart && shift.scheduledEnd ? { start: shift.scheduledStart, end: shift.scheduledEnd } : null);

    if (!schedWindow || !schedWindow.start || !schedWindow.end) return;

    const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
    const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;

    const rawLate = isRealTimeValue(timeIn) ? calculateLatenessMinutes(schedWindow.start, timeIn) : 0;
    const rawEarly = isRealTimeValue(timeOut)
      ? calculateEarlyExitMinutes(schedWindow.start, schedWindow.end, timeIn, timeOut, shift)
      : 0;

    const paidArrivalExempt = activePaidPerms.some((p) =>
      doesPermissionCoverSide(p, 'arrival', schedWindow.start, schedWindow.end)
    );
    const paidEarlyExempt = activePaidPerms.some((p) =>
      doesPermissionCoverSide(p, 'early', schedWindow.start, schedWindow.end)
    );

    if (!paidArrivalExempt && rawLate > policy.graceMinutes) {
      strictLateMinutes += rawLate;
    }
    if (!paidEarlyExempt && rawEarly > 0) {
      strictEarlyMinutes += rawEarly;
    }
  });

  const totalRawDayDeduction = (strictLateMinutes + strictEarlyMinutes) * rates.minuteRate;
  const strictTimeDeduction = Math.min(rates.dailyRate, round2(totalRawDayDeduction));

  let permissionStatus = 'none';
  if (activePaidPerms.length > 0) permissionStatus = 'paid';
  else if (activeUnpaidPerms.length > 0) permissionStatus = 'unpaid';
  else if (hasCancelledPerm) permissionStatus = 'cancelled';

  return {
    strictLateMinutes,
    strictEarlyMinutes,
    strictTimeDeduction,
    permissionStatus
  };
}

function evaluateTieredLatePenalties({
  emp,
  targetBranchId,
  monthStr,
  cycleDateSet,
  allBranchShifts,
  allPermissions,
  requestsPool,
  lateIncidentsPool,
  state
}) {
  // Active (non-cancelled) approved permissions (paid OR unpaid) waive tiered penalty for their date
  const exemptPermDates = new Set();
  const mergedRequestsMap = new Map();

  for (const r of requestsPool || []) {
    if (r?.id) mergedRequestsMap.set(String(r.id), r);
  }
  for (const p of allPermissions || []) {
    const cls = classifyPermissionRecord(p);
    if (cls === 'paid' || cls === 'unpaid') {
      exemptPermDates.add(p.date);
    }
    const pKey = p.id ? String(p.id) : `perm_${emp.id}_${p.date}_${p.type || p.permType || 'perm'}`;
    mergedRequestsMap.set(pKey, { ...p, id: p.id || pKey });
  }

  const baseEmployees = Array.isArray(state?.employees) ? [...state.employees] : [];
  const empIdx = baseEmployees.findIndex(
    (e) => e && (String(e.id) === String(emp.id) || (emp.code && String(e.code) === String(emp.code)))
  );
  if (empIdx >= 0) baseEmployees[empIdx] = emp;
  else baseEmployees.push(emp);

  // Strip _payrollPartition so recalculateEmployeeCycleLateness reads the exact scoped shifts/requests/employee
  const { _payrollPartition: _omit, ...cleanState } = state || {};
  const tieredState = {
    ...cleanState,
    employees: baseEmployees,
    shifts: allBranchShifts,
    requests: Array.from(mergedRequestsMap.values()),
    lateIncidents: Array.isArray(lateIncidentsPool) ? lateIncidentsPool : (state?.lateIncidents || [])
  };

  let recalcRes;
  try {
    recalcRes = recalculateEmployeeCycleLateness({
      employeeId: emp.id,
      cycleFilterFn: (d) => cycleDateSet.has(d),
      state: tieredState,
      payrollCycleId: monthStr ? String(monthStr).slice(0, 7) : null,
      skipRequestsRebuild: true
    });
  } catch {
    return { tieredLateDeduction: 0, tieredLateMinutes: 0, lateIncidentsList: [], byDate: new Map() };
  }

  const incidents = Array.isArray(recalcRes?.incidents) ? recalcRes.incidents : [];
  const filtered = [];
  let tieredLateDeduction = 0;
  let tieredLateMinutes = 0;
  const byDate = new Map();

  for (const inc of incidents) {
    if (!inc) continue;
    if (
      inc.status === 'cancelled' ||
      inc.isCancelled ||
      inc.waived ||
      inc.actionType === 'grace' ||
      inc.status === 'approved_permission_exempt' ||
      inc.objection?.status === 'approved'
    ) {
      continue;
    }
    if (inc.date && exemptPermDates.has(inc.date)) continue;
    if (targetBranchId && inc.branchId && !isBranchMatch(inc.branchId, { id: targetBranchId })) continue;

    const mins = parseFloat(inc.deductionMinutes) || 0;
    const amt = parseFloat(inc.penaltyAmount) || 0;
    if (mins <= 0 && amt <= 0) continue;

    tieredLateDeduction += amt;
    tieredLateMinutes += mins;
    filtered.push(inc);
    if (inc.date) {
      const prev = byDate.get(inc.date) || { amount: 0, minutes: 0 };
      byDate.set(inc.date, {
        amount: round2(prev.amount + amt),
        minutes: prev.minutes + mins
      });
    }
  }

  return {
    tieredLateDeduction: round2(tieredLateDeduction),
    tieredLateMinutes,
    lateIncidentsList: filtered,
    byDate
  };
}

/**
 * المحرك النقي لحساب دورة فرع واحد لموظف على نظام الراتب الثابت الأساسي
 */
export function computeFixedSalaryBranchCycle({
  emp,
  branchDetail = null,
  monthStr = null,
  cycleDates = [],
  todayStr = null,
  shifts = null,
  approvedLeaves = null,
  permissionsByDate = null,
  requests = null,
  lateIncidents = null,
  state = {},
  otherBranchActiveDates = null,
  isSecondaryOverlay = false,
  remainingFixedCap = null
}) {
  const safeEmp = emp || {};
  const empIdStr = String(safeEmp.id ?? '').trim();
  const empCodeStr = String(safeEmp.code ?? '').trim();
  const targetBranchId = branchDetail?.branchId || branchDetail?.id || safeEmp.branchId || null;

  const policy = resolveEffectiveWagePolicy(safeEmp, branchDetail, monthStr);
  const rates = calculateFixedSalaryRates({
    monthlyBaseSalary: policy.monthlyBaseSalary,
    workDaysPerMonth: policy.workDaysPerMonth,
    workHoursPerDay: policy.workHoursPerDay,
    breakHours: policy.breakHours
  });
  const logicType = policy.logicType;
  const enableLatePenaltyPolicy = logicType === 'fixed_full' ? false : Boolean(policy.enableLatePenaltyPolicy);

  const sortedDates = resolveCycleDatesList(cycleDates, monthStr, state?.orgSettings);
  const cycleDateSet = new Set(sortedDates);

  const hireDate = resolveEffectiveBranchHireDate(safeEmp, branchDetail || targetBranchId) || null;
  const termDate = branchDetail?.terminationDate || safeEmp.terminationDate || safeEmp.resignationDate || null;
  const span = evaluateCycleSpan({ sortedDates, todayStr, hireDate, termDate });

  const effectiveEmp = buildEffectiveEmployee(safeEmp, branchDetail, targetBranchId, policy);
  const requestsPool = Array.isArray(requests) ? requests : (Array.isArray(state?.requests) ? state.requests : []);
  const rawShiftsSource = Array.isArray(shifts) ? shifts : (Array.isArray(state?.shifts) ? state.shifts : []);
  const rawLateIncidentsSource = Array.isArray(lateIncidents)
    ? lateIncidents
    : (Array.isArray(state?.lateIncidents) ? state.lateIncidents : []);

  const hasCustomOverrides = Boolean(
    branchDetail ||
    effectiveEmp !== safeEmp ||
    Array.isArray(shifts) ||
    Array.isArray(requests) ||
    Array.isArray(lateIncidents)
  );

  let effectiveState = state || {};
  if (hasCustomOverrides || !(effectiveState.employees || []).some((e) => doesMatchEmployeeObj(e, empIdStr, empCodeStr))) {
    const baseEmps = Array.isArray(effectiveState.employees) ? [...effectiveState.employees] : [];
    const eIdx = baseEmps.findIndex((e) => doesMatchEmployeeObj(e, empIdStr, empCodeStr));
    if (eIdx >= 0) baseEmps[eIdx] = effectiveEmp;
    else baseEmps.push(effectiveEmp);

    const { _payrollPartition: _omit, ...restState } = effectiveState;
    effectiveState = {
      ...restState,
      employees: baseEmps,
      shifts: rawShiftsSource,
      requests: requestsPool,
      lateIncidents: rawLateIncidentsSource
    };
  }

  // Group completed shifts by date for this employee & branch, and track dates worked in ANY branch
  const shiftsByDateRaw = new Map();
  const branchAllShifts = [];
  const anyBranchWorkedDates = new Set();
  for (const s of rawShiftsSource) {
    if (!s || !s.date) continue;
    if (isShiftCancelledOrRejected(s)) continue;
    if (!doesMatchEmployee(s, empIdStr, empCodeStr)) continue;
    const cleanD = normalizeDateStr(s.date);
    if (!cycleDateSet.has(cleanD)) continue;
    if (hasCompletedShiftPunch(s)) {
      anyBranchWorkedDates.add(cleanD);
    }
    if (targetBranchId && s.branchId && !isBranchMatch(s.branchId, { id: targetBranchId, branchName: branchDetail?.branchName })) {
      continue;
    }
    const normalizedShift = s.date === cleanD ? s : { ...s, date: cleanD };
    branchAllShifts.push(normalizedShift);
    if (!shiftsByDateRaw.has(cleanD)) shiftsByDateRaw.set(cleanD, []);
    shiftsByDateRaw.get(cleanD).push(normalizedShift);
  }

  const completedShiftsByDate = new Map();
  for (const [d, list] of shiftsByDateRaw.entries()) {
    const deduped = deduplicateDayShifts(list).filter(hasCompletedShiftPunch);
    if (deduped.length > 0) completedShiftsByDate.set(d, deduped);
  }

  // Index approved leaves by date
  const leaveSources = Array.isArray(approvedLeaves)
    ? approvedLeaves
    : getEmployeeApprovedLeaves(effectiveEmp, effectiveState);
  const sortedLeaves = [...leaveSources].sort((a, b) => {
    const aAdm = Boolean(a?.grantedByAdmin || a?.adminApproved);
    const bAdm = Boolean(b?.grantedByAdmin || b?.adminApproved);
    if (aAdm !== bAdm) return aAdm ? -1 : 1;
    const tA = new Date(a?.createdAt || a?.startDate || 0).getTime() || 0;
    const tB = new Date(b?.createdAt || b?.startDate || 0).getTime() || 0;
    return tB - tA;
  });

  const leaveFinancialPolicies = state?.orgSettings?.leaveFinancialPolicies || {};
  const leavesByDate = new Map();
  for (const l of sortedLeaves) {
    if (!l) continue;
    if (
      l.status === 'cancelled' ||
      l.isCancelled === true ||
      l.status === 'rejected' ||
      l.isRejected === true
    ) {
      continue;
    }
    if (
      targetBranchId &&
      Array.isArray(l.cancelledBranchIds) &&
      l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: targetBranchId, branchName: branchDetail?.branchName }))
    ) {
      continue;
    }
    const isExplicitAllBranches = Boolean(
      !l.isSingleBranchOnly &&
      l.leaveScope !== 'branch_only' &&
      (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches')
    );
    const isBranchSpecificMatch = Boolean(
      targetBranchId &&
      l.branchId &&
      l.branchId !== 'all' &&
      isBranchMatch(l.branchId, { id: targetBranchId, branchName: branchDetail?.branchName })
    );
    const isDirectBranchMatch = !targetBranchId || isExplicitAllBranches || isBranchSpecificMatch;

    if (!isDirectBranchMatch) {
      continue;
    }

    const lStart = normalizeDateStr(l.startDate || l.date);
    const lEnd = normalizeDateStr(l.endDate || l.date || lStart);
    if (!lStart) continue;
    const lTypeClean = String(l.leaveType || l.type || 'annual').trim().toLowerCase();
    const isUnpaid = Boolean(
      lTypeClean === 'unpaid' ||
      l.type === 'unpaid_leave' ||
      l.leaveType === 'unpaid_leave' ||
      l.isUnpaid === true ||
      leaveFinancialPolicies[lTypeClean] === 'unpaid'
    );

    const cur = new Date(lStart + 'T00:00:00');
    const end = new Date((lEnd || lStart) + 'T00:00:00');
    if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime())) {
      if (cycleDateSet.has(lStart) && !leavesByDate.has(lStart) && (!isExplicitAllBranches || !anyBranchWorkedDates.has(lStart))) {
        leavesByDate.set(lStart, { leave: l, isUnpaid, isAllBranchesLeave: isExplicitAllBranches });
      }
      continue;
    }
    while (cur <= end) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;
      if (cycleDateSet.has(dateStr) && !leavesByDate.has(dateStr) && (!isExplicitAllBranches || !anyBranchWorkedDates.has(dateStr))) {
        leavesByDate.set(dateStr, { leave: l, isUnpaid, isAllBranchesLeave: isExplicitAllBranches });
      }
      cur.setDate(cur.getDate() + 1);
    }
  }

  const perms = collectPermissionsMap({
    empIdStr,
    empCodeStr,
    permissionsByDate,
    requests: requestsPool,
    state
  });

  const tieredSummary = enableLatePenaltyPolicy
    ? evaluateTieredLatePenalties({
        emp: effectiveEmp,
        targetBranchId,
        monthStr,
        cycleDateSet,
        allBranchShifts: branchAllShifts,
        allPermissions: perms.allPermissions,
        requestsPool,
        lateIncidentsPool: rawLateIncidentsSource,
        state: effectiveState
      })
    : { tieredLateDeduction: 0, tieredLateMinutes: 0, lateIncidentsList: [], byDate: new Map() };

  let accomplishedWorkDaysCount = 0;
  let elapsedCalendarDaysCount = 0;
  let scheduledRestDaysCount = 0;
  const cycleTotalDaysCount = Math.max(1, sortedDates.length || 30);
  const proRataDailyRate = round2(rates.monthlySalary / cycleTotalDaysCount);
  let absenceDaysCount = 0;
  let absenceDeduction = 0;
  let unpaidLeaveDaysCount = 0;
  let unpaidLeaveDeduction = 0;
  let paidLeaveDaysCount = 0;
  let hoursDeficitDaysCount = 0;
  let fixedHoursDeficitDeduction = 0;
  let pendingHoursApprovalDaysCount = 0;
  let fixedStrictLateMinutes = 0;
  let fixedStrictEarlyMinutes = 0;
  let fixedStrictTimeDeduction = 0;
  let approvedOtHours = 0;
  let pendingOtHours = 0;

  const dailyBreakdownByDate = {};

  for (const dateStr of sortedDates) {
    const dayShifts = completedShiftsByDate.get(dateStr) || [];
    const hasWorkedHere = dayShifts.length > 0;
    const leaveEntry = leavesByDate.get(dateStr) || null;
    const daySched = resolveDayEffectiveSchedule({
      emp: effectiveEmp,
      branchDetail,
      dateStr,
      state: effectiveState,
      targetBranchId,
      policy,
      hasWorkedHere,
      otherBranchActiveDates,
      isSecondaryOverlay
    });

    const inEffectiveSpan = Boolean(
      span.effectiveStart &&
      span.effectiveEnd &&
      dateStr >= span.effectiveStart &&
      dateStr <= span.effectiveEnd
    );

    const baseRow = {
      date: dateStr,
      inEffectiveSpan,
      dayType: daySched.dayType,
      status: 'future',
      isScheduledOff: daySched.dayType === 'rest',
      isNoShift: daySched.dayType === 'no_shift',
      isOtherBranch: daySched.dayType === 'other_branch',
      isFallbackSchedule: daySched.isFallbackSchedule,
      scheduledStart: daySched.start || '',
      scheduledEnd: daySched.end || '',
      scheduledHours: daySched.hours || 0,
      requiredHours: 0,
      actualWorkedHours: 0,
      shiftsCount: dayShifts.length,
      approvedOtHours: 0,
      pendingOtHours: 0,
      hoursDeficitStatus: 'none',
      hoursDeficitReason: null,
      hoursDeficitDeduction: 0,
      strictLateMinutes: 0,
      strictEarlyMinutes: 0,
      strictTimeDeduction: 0,
      tieredLateDeduction: 0,
      tieredLateMinutes: 0,
      absenceDeduction: 0,
      unpaidLeaveDeduction: 0,
      totalDayDeduction: 0,
      earnedBase: 0,
      permissionStatus: 'none',
      leaveBranchId: leaveEntry?.leave?.branchId || null,
      isAllBranchesLeave: Boolean(leaveEntry?.isAllBranchesLeave)
    };

    if (!inEffectiveSpan || daySched.dayType === 'out_of_contract') {
      baseRow.status = dateStr > span.effectiveToday ? 'future' : 'out_of_contract';
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // Overtime evaluation on worked shifts (Logic 2 & Logic 3 only, including work on rest days)
    const shiftMetricsList = dayShifts.map((s) => calculateShiftMetrics(s, effectiveState));
    let dayApprovedOt = 0;
    let dayPendingOt = 0;
    if (logicType !== 'fixed_full' && dayShifts.length > 0) {
      dayShifts.forEach((s, idx) => {
        const m = shiftMetricsList[idx];
        if (!m || m.isCancelled) return;
        if (daySched.isOff && (daySched.isFallbackSchedule || m.overtimeHours === 0) && m.actualWorkedHours > 0) {
          const otStatus = resolveRestDayOvertimeStatus(s, empIdStr, empCodeStr, dateStr, requestsPool);
          if (otStatus === 'approved') dayApprovedOt += m.actualWorkedHours;
          else if (otStatus === 'pending') dayPendingOt += m.actualWorkedHours;
        } else if (m.isOvertimeApproved && m.overtimeHours > 0) {
          dayApprovedOt += m.overtimeHours;
        } else if (m.overtimeStatus === 'pending' && m.overtimeHours > 0) {
          dayPendingOt += m.overtimeHours;
        }
      });
      dayApprovedOt = round2(dayApprovedOt);
      dayPendingOt = round2(dayPendingOt);
      approvedOtHours += dayApprovedOt;
      pendingOtHours += dayPendingOt;
    }

    baseRow.approvedOtHours = dayApprovedOt;
    baseRow.pendingOtHours = dayPendingOt;
    baseRow.actualWorkedHours = round2(
      shiftMetricsList.reduce((acc, m) => acc + (m?.actualWorkedHours || 0), 0)
    );

    if (inEffectiveSpan && dateStr <= span.effectiveToday) {
      elapsedCalendarDaysCount += 1;
    }

    // Non-working days (rest / no_shift / other_branch) do not accrue base days in Logic 2/3 or secondary overlays
    if (logicType !== 'fixed_full' || isSecondaryOverlay) {
      if (daySched.dayType === 'rest' || daySched.dayType === 'no_shift' || daySched.dayType === 'other_branch') {
        baseRow.status = daySched.dayType;
        dailyBreakdownByDate[dateStr] = baseRow;
        continue;
      }
    }

    // Secondary roaming / rate-inheriting-secondment overlays never accrue unworked days, leaves, or absences
    if (isSecondaryOverlay && !hasWorkedHere) {
      baseRow.status = dateStr > span.effectiveToday ? 'future' : 'other_branch';
      baseRow.isOtherBranch = true;
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // ── Logic 1 (fixed_full): Elapsed Calendar Pro-Rata + ربط الجدول الشهري عند تفعيل احتساب الإجازات والراحات ──
    if (logicType === 'fixed_full') {
      accomplishedWorkDaysCount += 1;
      baseRow.earnedBase = isSecondaryOverlay ? rates.dailyRate : proRataDailyRate;
      const countLeavesInFixedFull = policy.countLeavesInFixedFull !== false;
      const isRosterLinkedRestDay = Boolean(countLeavesInFixedFull && daySched.dayType === 'rest' && !daySched.isRosterSkipped);
      if (isRosterLinkedRestDay) {
        scheduledRestDaysCount += 1;
        baseRow.isScheduledOff = true;
      }

      // الخيار (1): أيام الراحة الأسبوعية المجدولة بالجدول الشهري مدفوعة الأجر؛ ولا تُخصم إجازة بدون أجر إذا وقعت على يوم راحة مجدول
      if (countLeavesInFixedFull && !hasWorkedHere && leaveEntry && !isRosterLinkedRestDay) {
        if (leaveEntry.isUnpaid) {
          unpaidLeaveDaysCount += 1;
          unpaidLeaveDeduction += rates.dailyRate;
          baseRow.status = 'unpaid_leave';
          baseRow.unpaidLeaveDeduction = rates.dailyRate;
          baseRow.totalDayDeduction = rates.dailyRate;
        } else {
          paidLeaveDaysCount += 1;
          baseRow.status = 'paid_leave';
        }
      } else {
        if (leaveEntry && (!countLeavesInFixedFull || isRosterLinkedRestDay)) {
          baseRow.ignoredLeaveForPayroll = true;
          if (isRosterLinkedRestDay && leaveEntry.isUnpaid) {
            baseRow.paidRestOverride = true;
          }
        }
        baseRow.status = hasWorkedHere ? 'worked' : 'full_salary_day';
      }
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // ── Logic 2 & Logic 3: Scheduled Workday ──
    const dayTiered = tieredSummary.byDate.get(dateStr) || { amount: 0, minutes: 0 };
    baseRow.tieredLateDeduction = dayTiered.amount;
    baseRow.tieredLateMinutes = dayTiered.minutes;

    if (!hasWorkedHere) {
      if (leaveEntry) {
        accomplishedWorkDaysCount += 1;
        baseRow.earnedBase = rates.dailyRate;
        if (leaveEntry.isUnpaid) {
          unpaidLeaveDaysCount += 1;
          unpaidLeaveDeduction += rates.dailyRate;
          baseRow.status = 'unpaid_leave';
          baseRow.unpaidLeaveDeduction = rates.dailyRate;
          baseRow.totalDayDeduction = rates.dailyRate;
        } else {
          paidLeaveDaysCount += 1;
          baseRow.status = 'paid_leave';
        }
      } else if (dateStr >= span.effectiveToday) {
        // Current/unfinished today without punch is not absent and not yet accrued (unless completedCycle)
        baseRow.status = 'pending_today';
      } else {
        accomplishedWorkDaysCount += 1;
        absenceDaysCount += 1;
        absenceDeduction += rates.dailyRate;
        baseRow.earnedBase = rates.dailyRate;
        baseRow.status = 'absent';
        baseRow.absenceDeduction = rates.dailyRate;
        baseRow.totalDayDeduction = rates.dailyRate;
      }
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // Has completed punch shift(s) on workday
    accomplishedWorkDaysCount += 1;
    baseRow.earnedBase = rates.dailyRate;

    if (logicType === 'fixed_punch_day') {
      const l2 = evaluateLogic2Day({
        empIdStr,
        empCodeStr,
        dateStr,
        daySched,
        dayShifts,
        shiftMetricsList,
        policy,
        rates,
        requestsPool
      });
      baseRow.requiredHours = l2.requiredHours;
      baseRow.hoursDeficitStatus = l2.hoursDeficitStatus;
      baseRow.hoursDeficitReason = l2.hoursDeficitReason;
      baseRow.hoursDeficitDeduction = l2.hoursDeficitDeduction;
      baseRow.status = l2.status;
      baseRow.totalDayDeduction = round2(l2.hoursDeficitDeduction + dayTiered.amount);

      hoursDeficitDaysCount += l2.rejectedDeficitDay;
      pendingHoursApprovalDaysCount += l2.pendingDeficitDay;
      fixedHoursDeficitDeduction += l2.hoursDeficitDeduction;
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // Logic 3 (fixed_actual_strict)
    const datePermissions = perms.byDate.get(dateStr) || [];
    const l3 = evaluateLogic3Day({
      daySched,
      dayShifts,
      datePermissions,
      policy,
      rates
    });
    fixedStrictLateMinutes += l3.strictLateMinutes;
    fixedStrictEarlyMinutes += l3.strictEarlyMinutes;
    fixedStrictTimeDeduction += l3.strictTimeDeduction;

    baseRow.strictLateMinutes = l3.strictLateMinutes;
    baseRow.strictEarlyMinutes = l3.strictEarlyMinutes;
    baseRow.strictTimeDeduction = l3.strictTimeDeduction;
    baseRow.permissionStatus = l3.permissionStatus;
    baseRow.status = 'worked';
    baseRow.totalDayDeduction = round2(l3.strictTimeDeduction + dayTiered.amount);

    dailyBreakdownByDate[dateStr] = baseRow;
  }

  let baseEarnings;
  if (isSecondaryOverlay) {
    const cap = Number.isFinite(Number(remainingFixedCap)) ? Math.max(0, Number(remainingFixedCap)) : 0;
    baseEarnings = Math.min(cap, round2(accomplishedWorkDaysCount * rates.dailyRate));
  } else if (logicType === 'fixed_full') {
    baseEarnings = span.completedCycle
      ? rates.monthlySalary
      : Math.min(rates.monthlySalary, round2((rates.monthlySalary * accomplishedWorkDaysCount) / cycleTotalDaysCount));
  } else {
    baseEarnings = span.completedCycle
      ? rates.monthlySalary
      : Math.min(rates.monthlySalary, round2(accomplishedWorkDaysCount * rates.dailyRate));
  }

  const roundedAbsenceDeduction = round2(absenceDeduction);
  const roundedUnpaidLeaveDeduction = round2(unpaidLeaveDeduction);
  const paidWorkDaysCount = Math.max(
    0,
    accomplishedWorkDaysCount -
      (logicType === 'fixed_full' && policy.countLeavesInFixedFull === false ? 0 : unpaidLeaveDaysCount) -
      absenceDaysCount
  );
  const netBaseEarnings = round2(Math.max(0, baseEarnings - roundedUnpaidLeaveDeduction - roundedAbsenceDeduction));
  const roundedHoursDeficitDeduction = round2(fixedHoursDeficitDeduction);
  const roundedStrictTimeDeduction = round2(fixedStrictTimeDeduction);
  const tieredLateDeduction = tieredSummary.tieredLateDeduction;
  const lateDeduction = round2(roundedStrictTimeDeduction + tieredLateDeduction);
  const lateDeductionMinutes = fixedStrictLateMinutes + fixedStrictEarlyMinutes + tieredSummary.tieredLateMinutes;

  const roundedApprovedOtHours = logicType === 'fixed_full' ? 0 : round2(approvedOtHours);
  const roundedPendingOtHours = logicType === 'fixed_full' ? 0 : round2(pendingOtHours);
  const otEarnings = logicType === 'fixed_full' ? 0 : round2(roundedApprovedOtHours * rates.hourlyRate);

  return {
    wageMode: 'fixed_salary',
    logicType,
    enableLatePenaltyPolicy,
    countLeavesInFixedFull: policy.countLeavesInFixedFull !== false,
    isRosterLinked: logicType === 'fixed_full' ? (policy.countLeavesInFixedFull !== false) : true,
    scheduledRestDaysCount,
    monthlySalary: rates.monthlySalary,
    dailyRate: rates.dailyRate,
    hourlyRate: rates.hourlyRate,
    minuteRate: rates.minuteRate,
    accomplishedWorkDaysCount,
    paidWorkDaysCount,
    elapsedCalendarDaysCount,
    cycleTotalDaysCount,
    proRataDailyRate,
    completedCycle: span.completedCycle,
    baseEarnings,
    netBaseEarnings,
    absenceDaysCount,
    absenceDeduction: roundedAbsenceDeduction,
    unpaidLeaveDaysCount,
    unpaidLeaveDeduction: roundedUnpaidLeaveDeduction,
    paidLeaveDaysCount,
    hoursDeficitDaysCount,
    fixedHoursDeficitDeduction: roundedHoursDeficitDeduction,
    pendingHoursApprovalDaysCount,
    fixedStrictLateMinutes,
    fixedStrictEarlyMinutes,
    fixedStrictTimeDeduction: roundedStrictTimeDeduction,
    tieredLateDeduction,
    lateDeduction,
    lateDeductionMinutes,
    lateIncidentsList: tieredSummary.lateIncidentsList,
    approvedOtHours: roundedApprovedOtHours,
    pendingOtHours: roundedPendingOtHours,
    otEarnings,
    dailyBreakdownByDate
  };
}
