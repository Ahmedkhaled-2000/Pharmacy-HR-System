/**
 * server/employee-payroll-snapshot.js
 * المحرك الخادمي الموحد لحساب مسير الراتب والخط الزمني المعتمد لتطبيق الموبايل
 * (Self-contained for Docker /app/server/ — zero ../src/ imports, 100% parity with Tasks 1–3)
 */

import {
  FIXED_HOURS_DEFICIT_REJECTION_REASON,
  FIXED_HOURS_DEFICIT_PENDING_REASON,
  calculateFixedSalaryRatesServer,
  resolveEffectiveWagePolicyServer,
  resolveEffectiveBranchHireDateServer,
  normalizeBranchAllowancesHelperServer,
  resolveEmployeeAllowancesByBranchServer
} from './fixed-salary-helpers.js';
import {
  calculateRatesAndSalariesServer,
  resolveAdjustmentAmountServer
} from './adjustment-helpers.js';
import {
  getCycleDateRange,
  getActivePayrollMonth,
  getPayrollMonthForDate,
  computeEmployeeLoanDeductionsForPeriod
} from './payroll-loans-daemon.js';
import { getEgyptDate } from './egypt-time.js';

const AR_WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const EN_WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EMPTY_TIME_TOKENS = new Set(['', '—', '-', 'غير مسجل', 'قيد العمل', 'قيد العمل الآن']);

const DEFAULT_LATE_PENALTY_POLICY_SERVER = {
  version: '2.0',
  enabled: true,
  resetScope: 'payroll_cycle',
  tiers: [
    {
      id: 'tier_0_10',
      key: 'late_0_10',
      name: 'فئة 0 إلى 10 دقائق',
      minMinutes: 0,
      maxMinutes: 10,
      penalties: [{ occurrence: 1, action: 'grace', label: 'سماح', deductionMinutes: 0, isDefaultBeyond: true }]
    },
    {
      id: 'tier_11_15',
      key: 'late_11_15',
      name: 'فئة 11 إلى 15 دقيقة',
      minMinutes: 11,
      maxMinutes: 15,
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

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function fmt(value) {
  return round2(value).toFixed(2);
}

function normalizeDateStr(val) {
  if (!val) return '';
  return String(val).trim().slice(0, 10);
}

function normalizeArabicDayName(name) {
  return String(name || '').trim().replace(/[إأآ]/g, 'ا');
}

function arabicWeekday(dateStr) {
  const clean = normalizeDateStr(dateStr);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const d = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return AR_WEEKDAYS[d.getUTCDay()] || '';
}

function normalizeRosterMonthStr(raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim().slice(0, 7);
  const parts = trimmed.split('-');
  if (parts.length === 2 && /^\d{4}$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1])) {
    return `${parts[0]}-${parts[1].padStart(2, '0')}`;
  }
  return trimmed;
}

function getScheduleItemFromMapServer(schedMap, dateStr) {
  if (!schedMap || typeof schedMap !== 'object') return null;
  const cleanDate = normalizeDateStr(dateStr);
  if (cleanDate && schedMap[cleanDate]) {
    return schedMap[cleanDate];
  }
  const d = /^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ? new Date(`${cleanDate}T12:00:00Z`) : null;
  const jsDayIdx = d && !Number.isNaN(d.getTime()) ? d.getUTCDay() : null;
  const arDay = jsDayIdx !== null ? AR_WEEKDAYS[jsDayIdx] : arabicWeekday(cleanDate);
  if (arDay && schedMap[arDay]) return schedMap[arDay];
  if (jsDayIdx !== null && schedMap[String(jsDayIdx)]) return schedMap[String(jsDayIdx)];

  const normTarget = normalizeArabicDayName(arDay);
  const enTarget = jsDayIdx !== null ? EN_WEEKDAYS[jsDayIdx] : '';
  for (const [k, v] of Object.entries(schedMap)) {
    if (!v) continue;
    const trimmed = String(k || '').trim();
    if (normTarget && normalizeArabicDayName(trimmed) === normTarget) return v;
    if (enTarget && trimmed.toLowerCase() === enTarget) return v;
  }
  return null;
}

function normalizeOrgSettings(rawOrg = {}) {
  const safe = rawOrg && typeof rawOrg === 'object' ? rawOrg : {};
  return {
    ...safe,
    payrollPayoutStartDay: safe.payrollPayoutStartDay ?? safe.payrollStartDay ?? 21,
    payrollPayoutEndDay: safe.payrollPayoutEndDay ?? safe.payrollEndDay ?? safe.payrollPayoutDay ?? 20
  };
}

function isBranchMatch(candidate, branch) {
  if (!candidate || !branch) return false;
  if (typeof branch === 'string') {
    return String(candidate).trim().toLowerCase() === branch.trim().toLowerCase();
  }
  const candStr = (typeof candidate === 'object' && candidate !== null)
    ? String(candidate.id || candidate.branchId || candidate.code || candidate.branchCode || candidate.name || '').trim()
    : String(candidate).trim();
  if (!candStr) return false;
  const candLower = candStr.toLowerCase();
  const bId = String(branch.id || branch.branchId || '').trim();
  const bCode = String(branch.code || branch.branchCode || '').trim();
  const bName = String(branch.name || branch.branchName || '').trim();

  if (bId && (candStr === bId || candLower === bId.toLowerCase())) return true;
  if (bCode && (candStr === bCode || candLower === bCode.toLowerCase())) return true;
  if (bName && candLower === bName.toLowerCase()) return true;
  return false;
}

function doesMatchEmp(record, empIdStr, empCodeStr) {
  if (!record || typeof record !== 'object') return false;
  const rId = String(record.employeeId ?? record.empId ?? '').trim();
  const rCode = String(record.employeeCode ?? record.empCode ?? record.code ?? '').trim();
  return Boolean(
    (empIdStr && (rId === empIdStr || rCode === empIdStr)) ||
    (empCodeStr && (rId === empCodeStr || rCode === empCodeStr))
  );
}

function isDeletedRecord(item, deletedSet) {
  if (!item || typeof item !== 'object') return true;
  if (item._isDeleted || item.isDeleted || item.status === 'deleted') return true;
  if (deletedSet && item.id && deletedSet.has(String(item.id))) return true;
  return false;
}

export function filterEmployeeAdjustmentsForSnapshot(settings, empId, empCode) {
  const empIdStr = String(empId || '').trim();
  const empCodeStr = String(empCode || '').trim();
  const deletedSet = new Set(Array.isArray(settings?._deletedIds) ? settings._deletedIds.map(String) : []);
  const list = Array.isArray(settings?.adjustments) ? settings.adjustments : [];
  return list.filter((a) => !isDeletedRecord(a, deletedSet) && doesMatchEmp(a, empIdStr, empCodeStr));
}

export function filterEmployeeLateIncidentsForSnapshot(settings, empId, empCode) {
  const empIdStr = String(empId || '').trim();
  const empCodeStr = String(empCode || '').trim();
  const deletedSet = new Set(Array.isArray(settings?._deletedIds) ? settings._deletedIds.map(String) : []);
  const list = Array.isArray(settings?.lateIncidents) ? settings.lateIncidents : [];
  return list.filter((li) => !isDeletedRecord(li, deletedSet) && doesMatchEmp(li, empIdStr, empCodeStr));
}

function isRealTimeValue(val) {
  if (val === null || val === undefined) return false;
  const clean = String(val).trim();
  if (EMPTY_TIME_TOKENS.has(clean)) return false;
  return !clean.includes('قيد العمل') && !clean.includes('غير مسجل');
}

function parseTimeToMinutes(timeStr) {
  if (!isRealTimeValue(timeStr)) return null;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  return h * 60 + min;
}

function calculateLatenessMinutes(scheduledStart, actualIn) {
  const sMins = parseTimeToMinutes(scheduledStart);
  const aMins = parseTimeToMinutes(actualIn);
  if (sMins === null || aMins === null) return 0;
  let diff = aMins - sMins;
  if (diff < -720) diff += 1440;
  else if (diff > 720) diff -= 1440;
  return Math.max(0, diff);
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
    shift?.timeOutDate && shift?.date && normalizeDateStr(shift.timeOutDate) > normalizeDateStr(shift.date)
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

function isShiftCancelledOrRejected(shift, { keepRejectedPhoto = false } = {}) {
  if (!shift) return true;
  if (shift.status === 'cancelled' || shift.isCancelled) return true;
  if (!keepRejectedPhoto && (shift.status === 'rejected_photo' || shift.isRejectedPhoto || shift.attendanceRejected)) {
    return true;
  }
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
      (!keepRejectedPhoto && statusLabel.includes('رفض الصورة')))
  ) {
    return true;
  }
  return false;
}

function hasCompletedShiftPunch(shift) {
  if (!shift || isShiftCancelledOrRejected(shift)) return false;
  if (shift.isLiveActive === true || shift.status === 'active') return false;
  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;
  if (isRealTimeValue(timeIn) && isRealTimeValue(timeOut)) return true;
  if (isRealTimeValue(timeIn) && !isRealTimeValue(timeOut)) return false;
  const explicitHours = parseFloat(
    shift.actualWorkedHours ?? shift.netHours ?? shift.hours ?? shift.workHours ?? 0
  ) || 0;
  return explicitHours > 0;
}

function deduplicateShiftClusters(shifts = [], { windowMinutes = 60, groupByBranch = true } = {}) {
  if (!Array.isArray(shifts) || shifts.length === 0) return [];
  const getBranchKey = (s) => (s?.branchId ? String(s.branchId).trim().toLowerCase() : 'default');

  const buckets = new Map();
  for (const s of shifts) {
    if (!s || !s.date) continue;
    const cleanD = normalizeDateStr(s.date);
    const key = groupByBranch ? `${cleanD}|${getBranchKey(s)}` : cleanD;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(s.date === cleanD ? s : { ...s, date: cleanD });
  }

  const clusters = [];
  for (const dayShifts of buckets.values()) {
    const dayClusters = [];
    for (const s of dayShifts) {
      const sInMins = parseTimeToMinutes(s.timeIn || s.checkIn);
      let foundCluster = false;
      for (const cluster of dayClusters) {
        const rep = cluster[0];
        const repInMins = parseTimeToMinutes(rep.timeIn || rep.checkIn);
        const isSameTime = (sInMins !== null && repInMins !== null)
          ? Math.abs(sInMins - repInMins) <= windowMinutes
          : (windowMinutes <= 20 && (!s.timeIn || !rep.timeIn || s.timeIn === rep.timeIn));
        if (isSameTime || (s.id && rep.id && String(s.id) === String(rep.id))) {
          cluster.push(s);
          foundCluster = true;
          break;
        }
      }
      if (!foundCluster) dayClusters.push([s]);
    }
    clusters.push(...dayClusters);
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

function isOffDayItem(item) {
  if (!item) return false;
  return Boolean(item.isOff || item.type === 'off' || item.type === 'rest' || item.type === 'weekly_rest');
}

function isNoShiftDayItem(item) {
  if (!item) return false;
  return Boolean(item.isNoShift || item.type === 'no_shift');
}

function getDayShiftsList(dayItem, targetBranchId = null) {
  if (!dayItem) return [];
  if (Array.isArray(dayItem.shifts) && dayItem.shifts.length > 0) {
    if (!targetBranchId) return dayItem.shifts;
    return dayItem.shifts.filter((s) => !s?.branchId || isBranchMatch(s.branchId, targetBranchId));
  }
  if (dayItem.start && dayItem.end && !isOffDayItem(dayItem) && !isNoShiftDayItem(dayItem)) {
    return [{ start: dayItem.start, end: dayItem.end, hours: dayItem.hours, branchId: dayItem.branchId }];
  }
  return [];
}

function getActiveSecondmentServer(emp, dateStr, settings = {}) {
  const empIdStr = String(emp?.id || '').trim();
  const empCodeStr = String(emp?.code || '').trim();
  const secondments = Array.isArray(settings?.secondments) ? settings.secondments : [];
  return secondments.find((sec) => {
    if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
    if (sec.status !== 'ACTIVE' && sec.status !== 'RECALLED' && sec.status !== 'EXPIRED') return false;
    if (!doesMatchEmp(sec, empIdStr, empCodeStr)) return false;
    const sDate = sec.startDate ? normalizeDateStr(sec.startDate) : '';
    const eDate = sec.endDate || (sec.recalledAt ? normalizeDateStr(sec.recalledAt) : '');
    if (sDate && dateStr < sDate) return false;
    if (eDate && dateStr > eDate) return false;
    return true;
  }) || null;
}

function isVariableScheduleEmployeeServer(emp, dateStr = null, settings = null) {
  if (!emp) return false;
  if (settings && dateStr) {
    const sec = getActiveSecondmentServer(emp, dateStr, settings);
    if (sec) {
      if (sec.scheduleType === 'fixed') return false;
      if (sec.scheduleType === 'variable') return true;
    }
  }
  return Boolean(
    emp.noMonthlySchedule === true ||
    emp.noMonthlySchedule === 'true' ||
    emp.noMonthlySchedule === 1 ||
    emp.isVariableHours === true ||
    emp.variableHours === true ||
    emp.hasNoRoster === true ||
    emp.scheduleType === 'flexible' ||
    emp.scheduleType === 'variable'
  );
}

export function getEmployeeDayScheduleServer(emp, dateStr, settings = {}, targetBranchId = null) {
  if (!emp || !dateStr) return null;
  const empIdStr = String(emp.id || '').trim();
  const empCodeStr = String(emp.code || '').trim();

  const hireDate = targetBranchId
    ? resolveEffectiveBranchHireDateServer(emp, targetBranchId)
    : normalizeDateStr(emp.hireDate || emp.hiring_date || emp.contractStartDate);
  if (hireDate && dateStr < hireDate) {
    return { type: 'off', isOff: true, isPreHire: true, hireDate, start: '', end: '', hours: 0, isFallback: false };
  }

  if (isVariableScheduleEmployeeServer(emp, dateStr, settings)) {
    const arDay = normalizeArabicDayName(arabicWeekday(dateStr));
    const restDays = (Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.length > 0 && emp.weeklyRestDays)
      || (Array.isArray(emp.weekly_off_days) && emp.weekly_off_days.length > 0 && emp.weekly_off_days)
      || (Array.isArray(emp.offDays) && emp.offDays.length > 0 && emp.offDays)
      || ['الجمعة'];
    const isOff = restDays.some((d) => normalizeArabicDayName(d) === arDay);
    return {
      type: isOff ? 'off' : 'shift',
      isOff,
      isNoShift: false,
      isFallback: true,
      start: '',
      end: '',
      hours: isOff ? 0 : (parseFloat(emp.workHoursPerDay || emp.workHours) || 8)
    };
  }

  // 1. Shift adjustment requests
  const reqs = Array.isArray(settings?.requests) ? settings.requests : [];
  const adjReq = reqs.find((r) => {
    if (!r || r.supersededByAdmin || r.status === 'superseded' || r.status === 'cancelled' || r.isCancelled || r.status === 'rejected' || r.rejected) {
      return false;
    }
    if (!doesMatchEmp(r, empIdStr, empCodeStr)) return false;
    const isAdj = r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update' || r.type === 'roster_edit_request' || r.type === 'schedule_edit';
    if (!isAdj) return false;
    if (!(r.status === 'approved' || r.adminApproved === true || (r.branchApproved && r.isDirectToAdmin))) return false;
    const effBId = targetBranchId || emp.branchId;
    if (r.branchId && effBId && !isBranchMatch(r.branchId, effBId)) return false;
    return r.date === dateStr || (Array.isArray(r.dates) && r.dates.includes(dateStr)) || r.schedule?.[dateStr] || r.newSchedule?.[dateStr] || r.replacementRestDate === dateStr;
  });

  if (adjReq) {
    const item = adjReq.schedule?.[dateStr] || adjReq.newSchedule?.[dateStr];
    if (item) {
      if (isNoShiftDayItem(item)) return { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, isFallback: false };
      if (isOffDayItem(item)) return { type: 'off', isOff: true, isNoShift: false, start: '', end: '', hours: 0, isFallback: false };
      return {
        ...item,
        start: item.start ? String(item.start).slice(0, 5) : '',
        end: item.end ? String(item.end).slice(0, 5) : '',
        isOff: false,
        isNoShift: false,
        isFallback: false
      };
    }
    if (adjReq.actionType === 'set_no_shift') return { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, isFallback: false };
    if (adjReq.actionType === 'set_rest_day' || adjReq.replacementRestDate === dateStr) {
      return { type: 'off', isOff: true, isNoShift: false, start: '', end: '', hours: 0, isFallback: false };
    }
  }

  // 2. Active secondment fixed schedule
  const sec = getActiveSecondmentServer(emp, dateStr, settings);
  if (sec && sec.scheduleType === 'fixed' && sec.schedule && (!targetBranchId || isBranchMatch(sec.targetBranchId, targetBranchId))) {
    const secItem = getScheduleItemFromMapServer(sec.schedule, dateStr);
    if (secItem) {
      if (isNoShiftDayItem(secItem)) return { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, isFallback: false };
      if (isOffDayItem(secItem)) return { type: 'off', isOff: true, isNoShift: false, start: '', end: '', hours: 0, isFallback: false };
      return {
        ...secItem,
        branchId: sec.targetBranchId,
        start: secItem.start ? String(secItem.start).slice(0, 5) : '',
        end: secItem.end ? String(secItem.end).slice(0, 5) : '',
        isOff: false,
        isNoShift: false,
        isFallback: false
      };
    }
  }

  // 3. Approved rosters (عزل صارم لجداول الفروع ومنع تسرب جدول فرع أو أختام isPreHire منتهية)
  const rosters = Array.isArray(settings?.rosters)
    ? settings.rosters
    : (Array.isArray(settings?.monthlyRoster) ? settings.monthlyRoster : []);
  const normOrg = normalizeOrgSettings(settings?.orgSettings);
  const targetCycleMonth = getPayrollMonthForDate(dateStr, normOrg);
  const targetCalMonth = normalizeDateStr(dateStr).slice(0, 7);
  const targetB = targetBranchId || null;
  const isMultiBranch = Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 1;

  const rosterExplicitlyTargetsBranch = (schedMap, bId) => {
    if (!schedMap || typeof schedMap !== 'object' || !bId) return false;
    return Object.values(schedMap).some((cell) => {
      if (!cell || typeof cell !== 'object') return false;
      if (cell.branchStates && typeof cell.branchStates === 'object') {
        if (Object.entries(cell.branchStates).some(([bk, bv]) => bv && isBranchMatch(bv.branchId || bk, bId))) return true;
      }
      if (Array.isArray(cell.shifts) && cell.shifts.some((sh) => sh?.branchId && isBranchMatch(sh.branchId, bId))) return true;
      return Boolean(!isOffDayItem(cell) && !isNoShiftDayItem(cell) && cell.branchId && isBranchMatch(cell.branchId, bId));
    });
  };

  const isUnifiedRosterServer = (r) =>
    Boolean(r && (r.isUnifiedMaster || String(r.id || '').includes('unified') || (r.isMultiBranch && !String(r.id || '').includes('_b_'))));

  const findBranchStateServer = (branchStates, bId) => {
    if (!branchStates || typeof branchStates !== 'object' || !bId) return null;
    if (branchStates[String(bId)] && typeof branchStates[String(bId)] === 'object') {
      return branchStates[String(bId)];
    }
    for (const [k, v] of Object.entries(branchStates)) {
      if (v && typeof v === 'object' && isBranchMatch(v.branchId || k, bId)) return v;
    }
    return null;
  };

  const approvedRosters = rosters.filter((r) => {
    if (!r || r.isFallback || r.isCancelled || r.isDeleted) return false;
    const isApp = r.status === 'approved' || r.status === 'active' || r.status === 'معتمد' || r.adminApproved === true || r.isApproved === true || r.branchApproved === true || !r.status;
    if (!isApp) return false;
    if (!doesMatchEmp(r, empIdStr, empCodeStr)) return false;
    const schedMap = r.schedule || r.dailySchedule || r.days;
    if (!schedMap) return false;
    if (targetB) {
      if (r.isUnifiedMaster) {
        if (isMultiBranch && !rosterExplicitlyTargetsBranch(schedMap, targetB)) return false;
      } else if (!r.branchId || r.branchId === 'all' || r.branchId === 'all_branches') {
        if (isMultiBranch) return false;
      } else if (!isBranchMatch(r.branchId, targetB)) {
        return false;
      }
    }
    const rMonth = normalizeRosterMonthStr(r.month || r.cycleMonth);
    if (rMonth && rMonth !== targetCycleMonth && rMonth !== targetCalMonth) {
      return false;
    }
    if (!rMonth && r.fromDate && r.toDate) {
      const cleanDate = normalizeDateStr(dateStr);
      if (cleanDate < normalizeDateStr(r.fromDate) || cleanDate > normalizeDateStr(r.toDate)) {
        return false;
      }
    }
    return true;
  });

  const scoredRosters = approvedRosters
    .map((r, idx) => {
      const rMonth = normalizeRosterMonthStr(r.month || r.cycleMonth);
      const schedMap = r.schedule || r.dailySchedule || r.days;
      const hasExactDate = Boolean(schedMap && schedMap[dateStr]);
      const hasDayItem = Boolean(getScheduleItemFromMapServer(schedMap, dateStr));
      let score = 0;
      if (rMonth) {
        if (targetCycleMonth && rMonth === targetCycleMonth) score += 1000;
        else if (targetCalMonth && rMonth === targetCalMonth) score += 900;
      } else if (r.fromDate && r.toDate) {
        score += 850;
      } else {
        score += 500;
      }
      const isUnifiedItem = isUnifiedRosterServer(r);
      if (targetB && r.branchId && isBranchMatch(r.branchId, targetB)) {
        score += isUnifiedItem ? 150 : 350;
      }
      if (targetB && !isUnifiedItem && String(r.id || '').includes(`_b_${targetB}`)) {
        score += 350;
      }
      if (!targetB && isUnifiedItem) score += 50;
      if (hasExactDate) score += 50;
      else if (hasDayItem) score += 20;
      return { r, score, idx };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const matchedRoster = scoredRosters[0]?.r || null;

  if (matchedRoster) {
    const schedMap = matchedRoster.schedule || matchedRoster.dailySchedule || matchedRoster.days;
    let rawItem = getScheduleItemFromMapServer(schedMap, dateStr);
    if (rawItem) {
      const effectiveHireForLookup = targetB
        ? resolveEffectiveBranchHireDateServer(emp, targetB)
        : (rawItem.branchId ? resolveEffectiveBranchHireDateServer(emp, rawItem.branchId) : hireDate);
      if (rawItem.isPreHire && (!effectiveHireForLookup || dateStr >= effectiveHireForLookup)) {
        const { isPreHire: _dropPre, disabled: _dropDis, ...cleanRaw } = rawItem;
        const hasInnerShifts = Array.isArray(cleanRaw.shifts) && cleanRaw.shifts.length > 0;
        rawItem = {
          ...cleanRaw,
          ...(hasInnerShifts ? { type: 'shift', isOff: false } : {}),
          ...(typeof cleanRaw.label === 'string' && cleanRaw.label.includes('خارج نطاق التعاقد') ? { label: '' } : {})
        };
      }

      const rawShiftsArr = Array.isArray(rawItem.shifts) && rawItem.shifts.length > 0 ? rawItem.shifts : null;
      const explicitBranchState = targetB ? findBranchStateServer(rawItem.branchStates, targetB) : null;

      if (targetB && rawShiftsArr) {
        const branchMatchedShifts = rawShiftsArr.filter((s) => s?.branchId && isBranchMatch(s.branchId, targetB));
        const unbranchedShifts = rawShiftsArr.filter((s) => !s?.branchId);
        const primaryBId = emp?.branchesDetails?.[0]?.branchId || emp?.branchId;
        const usableShifts = branchMatchedShifts.length > 0
          ? branchMatchedShifts
          : (primaryBId && isBranchMatch(primaryBId, targetB) && isBranchMatch(matchedRoster.branchId || rawItem.branchId, targetB) ? unbranchedShifts : []);
        if (usableShifts.length > 0) {
          const firstS = usableShifts[0];
          const calcH = usableShifts.reduce((acc, s) => acc + (parseFloat(s?.hours) || 0), 0);
          return {
            ...rawItem,
            branchId: targetB,
            shifts: usableShifts,
            start: firstS.start ? String(firstS.start).slice(0, 5) : '',
            end: firstS.end ? String(firstS.end).slice(0, 5) : '',
            hours: calcH || 8,
            type: 'shift',
            isOff: false,
            isNoShift: false,
            isFallback: false
          };
        }
        if (explicitBranchState && isNoShiftDayItem(explicitBranchState)) {
          return {
            ...explicitBranchState,
            type: 'no_shift',
            isNoShift: true,
            isOff: false,
            isOtherBranchShift: true,
            branchId: targetB,
            start: '',
            end: '',
            hours: 0,
            isFallback: false
          };
        }
        return { type: 'other_branch', isOff: true, isRestInTargetBranch: true, isOtherBranchShift: true, start: '', end: '', hours: 0, isFallback: false, branchId: rawItem.branchId || matchedRoster.branchId };
      }

      if (explicitBranchState) {
        if (isNoShiftDayItem(explicitBranchState)) {
          return { ...explicitBranchState, type: 'no_shift', isNoShift: true, isOff: false, branchId: targetB, start: '', end: '', hours: 0, isFallback: false };
        }
        if (isOffDayItem(explicitBranchState)) {
          return { ...explicitBranchState, type: 'off', isOff: true, isNoShift: false, isRestInTargetBranch: true, branchId: targetB, start: '', end: '', hours: 0, isFallback: false };
        }
      }

      if (isNoShiftDayItem(rawItem)) {
        const noShiftOwnerB = rawItem.branchId || (isUnifiedRosterServer(matchedRoster) ? '' : matchedRoster.branchId);
        if (targetB && noShiftOwnerB && !isBranchMatch(noShiftOwnerB, targetB)) {
          return { type: 'off', isOff: true, isNoShift: false, isRestInTargetBranch: true, branchId: targetB, start: '', end: '', hours: 0, isFallback: false };
        }
        return { ...rawItem, type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, isFallback: false };
      }

      if (isOffDayItem(rawItem)) {
        return { ...rawItem, type: 'off', isOff: true, isNoShift: false, start: '', end: '', hours: 0, isFallback: false };
      }
      const itemBId = rawItem.branchId || matchedRoster.branchId;
      if (targetB && itemBId && !isBranchMatch(itemBId, targetB)) {
        return { type: 'other_branch', isOff: true, isRestInTargetBranch: true, isOtherBranchShift: true, start: '', end: '', hours: 0, isFallback: false, branchId: itemBId };
      }
      if (itemBId) {
        const itemBranchHire = resolveEffectiveBranchHireDateServer(emp, itemBId);
        if (itemBranchHire && dateStr < itemBranchHire) {
          return { type: 'off', isOff: true, isPreHire: true, hireDate: itemBranchHire, branchId: itemBId, start: '', end: '', hours: 0, isFallback: false };
        }
      }
      const shiftsArr = rawShiftsArr;
      const firstShift = shiftsArr?.[0] || rawItem;
      const calcH = shiftsArr
        ? shiftsArr.reduce((acc, s) => acc + (parseFloat(s?.hours) || 0), 0)
        : (parseFloat(rawItem.hours) || (parseTimeToMinutes(firstShift.end) !== null && parseTimeToMinutes(firstShift.start) !== null
          ? round2(((parseTimeToMinutes(firstShift.end) - parseTimeToMinutes(firstShift.start) + 1440) % 1440) / 60)
          : 8));
      return {
        ...rawItem,
        branchId: itemBId,
        start: firstShift.start ? String(firstShift.start).slice(0, 5) : '',
        end: firstShift.end ? String(firstShift.end).slice(0, 5) : '',
        hours: calcH || 8,
        isOff: false,
        isNoShift: false,
        isFallback: false
      };
    }
    return { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0, isFallback: false, isUnscheduledDay: true };
  }

  return null;
}

function hasApprovedRosterForEmp(emp, dateStr, settings = {}, targetBranchId = null) {
  if (!emp || isVariableScheduleEmployeeServer(emp, dateStr, settings)) return false;
  const empIdStr = String(emp.id || '').trim();
  const empCodeStr = String(emp.code || '').trim();
  const normOrg = normalizeOrgSettings(settings?.orgSettings);
  const targetCycleMonth = getPayrollMonthForDate(dateStr, normOrg);
  const targetCalMonth = normalizeDateStr(dateStr).slice(0, 7);
  const isMultiBranch = Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 1;
  const rosters = Array.isArray(settings?.rosters)
    ? settings.rosters
    : (Array.isArray(settings?.monthlyRoster) ? settings.monthlyRoster : []);
  return rosters.some((r) => {
    if (!r || r.isFallback || r.isCancelled || r.isDeleted) return false;
    const isApp = r.status === 'approved' || r.status === 'active' || r.status === 'معتمد' || r.adminApproved === true || r.isApproved === true || r.branchApproved === true || !r.status;
    if (!isApp) return false;
    if (!doesMatchEmp(r, empIdStr, empCodeStr)) return false;
    const schedMap = r.schedule || r.dailySchedule || r.days;
    if (!schedMap) return false;
    if (targetBranchId) {
      if (r.isUnifiedMaster) {
        if (isMultiBranch) {
          const hasBranchCell = Object.values(schedMap).some((cell) => {
            if (!cell || typeof cell !== 'object') return false;
            if (cell.branchStates && typeof cell.branchStates === 'object') {
              if (Object.entries(cell.branchStates).some(([bk, bv]) => bv && isBranchMatch(bv.branchId || bk, targetBranchId))) return true;
            }
            if (Array.isArray(cell.shifts) && cell.shifts.some((sh) => sh?.branchId && isBranchMatch(sh.branchId, targetBranchId))) return true;
            return Boolean(!isOffDayItem(cell) && !isNoShiftDayItem(cell) && cell.branchId && isBranchMatch(cell.branchId, targetBranchId));
          });
          if (!hasBranchCell) return false;
        }
      } else if (!r.branchId || r.branchId === 'all' || r.branchId === 'all_branches') {
        if (isMultiBranch) return false;
      } else if (!isBranchMatch(r.branchId, targetBranchId)) {
        return false;
      }
    }
    const rMonth = normalizeRosterMonthStr(r.month || r.cycleMonth);
    if (rMonth && rMonth !== targetCycleMonth && rMonth !== targetCalMonth) return false;
    return true;
  });
}

function collectPermissionsMap({ empIdStr, empCodeStr, requests, settings }) {
  const rawList = [];
  const sources = [
    ...(Array.isArray(requests) ? requests : []),
    ...(Array.isArray(settings?.requests) ? settings.requests : []),
    ...(Array.isArray(settings?.permissionRequests) ? settings.permissionRequests : []),
    ...(Array.isArray(settings?.permissions) ? settings.permissions : []),
    ...(Array.isArray(settings?.employeePermissions) ? settings.employeePermissions : [])
  ];

  for (const r of sources) {
    if (!r || !doesMatchEmp(r, empIdStr, empCodeStr)) continue;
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
    const rDate = normalizeDateStr(r.date || r.startDate || r.effectiveDate || r.reqDate);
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
  if (pType === 'late_permission' || perm.permType === 'late') return side === 'arrival';
  if (pType === 'early_leave' || perm.permType === 'early') return side === 'early';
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

function resolveEffectiveBreakHoursServer(shift, emp, rawTotalHours) {
  const hasExplicitBreak = shift && shift.breakHours !== undefined &&
    shift.breakHours !== null &&
    String(shift.breakHours).trim() !== '' &&
    String(shift.breakHours).trim() !== '—';
  if (hasExplicitBreak) {
    return Math.max(0, parseFloat(shift.breakHours) || 0);
  }
  if (shift && (shift.accumulatedPauseMs || shift.trackedBreakMs)) {
    const pauseMs = shift.accumulatedPauseMs || shift.trackedBreakMs || 0;
    const trackedBreak = round2(pauseMs / 3600000);
    if (trackedBreak > 0) return trackedBreak;
  }
  const empBreak = parseFloat(
    emp?.breakHours || emp?.defaultBreakHours || (emp?.branchesDetails && emp.branchesDetails[0]?.breakHours) || 0
  );
  if (empBreak > 0 && rawTotalHours >= 4.5 && !emp?.noMonthlySchedule) {
    return Math.min(empBreak, Math.max(0, rawTotalHours - 1));
  }
  return 0;
}

function calcRawDurationMinutesServer(timeIn, timeOut, options = {}) {
  if (!isRealTimeValue(timeIn) || !isRealTimeValue(timeOut)) return 0;
  if (options.startEpoch && options.endEpoch && Number(options.endEpoch) >= Number(options.startEpoch)) {
    const epochDiffMins = Math.round((Number(options.endEpoch) - Number(options.startEpoch)) / 60000);
    if (epochDiffMins <= 0) return 0;
    return Math.min(24 * 60, epochDiffMins);
  }
  const sMins = parseTimeToMinutes(timeIn);
  let eMins = parseTimeToMinutes(timeOut);
  if (sMins === null || eMins === null) return 0;
  if (sMins === eMins) return 0;

  const isDateCrossing = Boolean(
    options.startDate && options.endDate && normalizeDateStr(options.endDate) > normalizeDateStr(options.startDate)
  );
  if ((eMins < sMins || options.isOvernight || isDateCrossing) && eMins < sMins) {
    eMins += 24 * 60;
  }
  let durationMinutes = Math.max(0, eMins - sMins);
  if (durationMinutes > 24 * 60) durationMinutes = durationMinutes % (24 * 60);
  return durationMinutes;
}

function calculateShiftMetricsServer(shift, emp, settings, permsByDate = null) {
  if (!shift) {
    return {
      actualWorkedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      overtimeStatus: 'none',
      isOvertimeApproved: false,
      payableHours: 0,
      permissionHours: 0,
      breakHours: 0,
      rawElapsedHours: 0,
      isCancelled: false,
      isRejectedPhoto: false,
      isNoShiftDayWork: false,
      scheduledHours: 8
    };
  }
  if (isShiftCancelledOrRejected(shift)) {
    return {
      actualWorkedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      overtimeStatus: 'rejected',
      isOvertimeApproved: false,
      payableHours: 0,
      permissionHours: 0,
      breakHours: parseFloat(shift.breakHours) || 0,
      rawElapsedHours: 0,
      isCancelled: true,
      isRejectedPhoto: Boolean(shift.isRejectedPhoto || shift.status === 'rejected_photo'),
      isNoShiftDayWork: false,
      scheduledHours: 8
    };
  }

  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;

  let rawElapsedHours = 0;
  let effectiveBreak = 0;
  let actualWorkedHours = 0;

  if (isRealTimeValue(timeIn) && isRealTimeValue(timeOut)) {
    const rawMins = calcRawDurationMinutesServer(timeIn, timeOut, {
      startDate: shift.date,
      endDate: shift.timeOutDate || shift.endDate || shift.date,
      isOvernight: shift.isOvernight,
      startEpoch: shift.startEpoch,
      endEpoch: shift.endEpoch || shift.punchEpoch
    });
    rawElapsedHours = round2(rawMins / 60);
    effectiveBreak = resolveEffectiveBreakHoursServer(shift, emp, rawElapsedHours);
    actualWorkedHours = Math.max(0, round2(rawElapsedHours - effectiveBreak));
  } else {
    const base = parseFloat(
      shift._baseRawHours ?? shift.actualWorkedHours ?? shift.netHours ?? shift.hours ?? shift.workHours ?? 0
    ) || 0;
    effectiveBreak = resolveEffectiveBreakHoursServer(shift, emp, base);
    actualWorkedHours = (shift.actualWorkedHours !== undefined || shift.netHours !== undefined)
      ? Math.max(0, base)
      : Math.max(0, round2(base - effectiveBreak));
    rawElapsedHours = actualWorkedHours + effectiveBreak;
  }

  // Permissions check
  let permHours = 0;
  const isManualAdmin = Boolean(
    shift.isManual || shift.manualPunch || shift.editedByAdmin || shift.isAdminCreated || shift.unlinkPriorRequests || shift.decoupledDay
  );
  const shouldDecouplePerm = isManualAdmin && (shift.ignorePermissions !== false);
  const dateStr = normalizeDateStr(shift.date);
  if (!shouldDecouplePerm && permsByDate && dateStr) {
    const datePerms = permsByDate.get(dateStr) || [];
    const activePaid = datePerms.find((p) => classifyPermissionRecord(p) === 'paid' && !p.decoupledFromPunch && !p.voidedOnManualPunch);
    if (activePaid) {
      permHours = parseFloat(activePaid.hours) || (activePaid.durationMinutes ? round2(activePaid.durationMinutes / 60) : 0);
    }
  }

  const daySched = getEmployeeDayScheduleServer(emp, dateStr, settings, shift.branchId);
  const isPreHireSchedDay = Boolean(daySched && daySched.isPreHire);
  const isNoShiftDay = Boolean(daySched && !isPreHireSchedDay && !daySched.isOtherBranchShift && isNoShiftDayItem(daySched));
  const isRestDay = Boolean(daySched && !isPreHireSchedDay && !isNoShiftDay && (isOffDayItem(daySched) || daySched.isRestInTargetBranch === true));

  let schedHours = parseFloat(shift.scheduledHours);
  if (!Number.isFinite(schedHours) || schedHours <= 0) {
    schedHours = (daySched && daySched.hours > 0)
      ? daySched.hours
      : (parseFloat(emp?.workHoursPerDay || emp?.workHours) || 8);
  }

  let regularHours = 0;
  let overtimeHours = 0;
  if (isRestDay) {
    regularHours = 0;
    overtimeHours = actualWorkedHours;
  } else if (isNoShiftDay) {
    regularHours = actualWorkedHours;
    overtimeHours = 0;
  } else {
    regularHours = actualWorkedHours > schedHours ? schedHours : actualWorkedHours;
    overtimeHours = actualWorkedHours > schedHours ? round2(actualWorkedHours - schedHours) : 0;
  }

  const statusLabelStr = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isOtRejected = Boolean(
    shift.rejectedOvertime === true ||
    shift.overtimeStatus === 'rejected' ||
    statusLabelStr.includes('إضافي مرفوض') ||
    statusLabelStr.includes('إضافي مستبعد')
  );
  const isOtApproved = !isOtRejected && Boolean(
    shift.isOvertimeApproved === true ||
    shift.overtimeApproved === true ||
    shift.overtimeStatus === 'approved' ||
    (isManualAdmin && shift.adminApproved)
  );
  const overtimeStatus = overtimeHours <= 0 ? 'none' : (isOtRejected ? 'rejected' : (isOtApproved ? 'approved' : 'pending'));
  const payableHours = round2(regularHours + permHours + (isOtApproved ? overtimeHours : 0));

  return {
    actualWorkedHours,
    regularHours: round2(regularHours),
    overtimeHours: round2(overtimeHours),
    overtimeStatus,
    isOvertimeApproved: isOtApproved,
    payableHours,
    permissionHours: round2(permHours),
    breakHours: effectiveBreak,
    rawElapsedHours,
    isCancelled: false,
    isRejectedPhoto: false,
    isNoShiftDayWork: isNoShiftDay,
    scheduledHours: schedHours
  };
}

function resolveEffectiveBranchSalaryServer(branchDetail, emp) {
  if (!branchDetail) {
    return { salary: parseFloat(emp?.salary || emp?.baseSalary) || 0, inheritedPrimarySalary: false };
  }
  if (branchDetail.explicitZeroSalary) {
    return { salary: 0, inheritedPrimarySalary: false };
  }
  const bSal = parseFloat(branchDetail.salary ?? branchDetail.baseSalary);
  if (Number.isFinite(bSal) && bSal > 0) {
    return { salary: bSal, inheritedPrimarySalary: false };
  }
  return { salary: parseFloat(emp?.salary || emp?.baseSalary) || 0, inheritedPrimarySalary: true };
}

function resolveEmployeeApprovedLeaves(emp, settings = {}, cycleFilterFn = null) {
  const empIdStr = String(emp?.id || '').trim();
  const empCodeStr = String(emp?.code || '').trim();
  const allSources = [
    ...(Array.isArray(settings?.leaveRequests) ? settings.leaveRequests : []),
    ...(Array.isArray(settings?.requests) ? settings.requests : []),
    ...(Array.isArray(settings?.leaveHistory) ? settings.leaveHistory : [])
  ];
  const seen = new Map();
  for (const r of allSources) {
    if (!r || !doesMatchEmp(r, empIdStr, empCodeStr)) continue;
    const t = String(r.type || r.requestType || '').toLowerCase();
    const isLeave = t === 'leave' || t.includes('leave') || Boolean(r.leaveType);
    if (!isLeave) continue;
    if (r.status === 'cancelled' || r.isCancelled || r.status === 'rejected' || r.isRejected) continue;
    if (!(r.status === 'approved' || r.adminApproved === true)) continue;
    const key = String(r.id || `${r.startDate || r.date}_${r.leaveType || ''}`);
    if (!seen.has(key)) seen.set(key, r);
  }
  const list = Array.from(seen.values());
  if (!cycleFilterFn) return list;
  return list.filter((l) => {
    const s = normalizeDateStr(l.startDate || l.date);
    const e = normalizeDateStr(l.endDate || l.date || s);
    return (s && cycleFilterFn(s)) || (e && cycleFilterFn(e)) || (s && e && s <= e);
  });
}

function getEffectiveLatePolicyServer(settings = {}) {
  if (settings?.latePenaltyPolicy?.tiers?.length) return settings.latePenaltyPolicy;
  if (settings?.bylaws?.latePenaltyPolicy?.tiers?.length) return settings.bylaws.latePenaltyPolicy;
  if (settings?.orgSettings?.latePenaltyPolicy?.tiers?.length) return settings.orgSettings.latePenaltyPolicy;
  return DEFAULT_LATE_PENALTY_POLICY_SERVER;
}

function classifyLateTierServer(diffMinutes, policy) {
  const minutes = Math.max(0, Math.round(Number(diffMinutes) || 0));
  const rawTiers = policy?.tiers?.length ? policy.tiers : DEFAULT_LATE_PENALTY_POLICY_SERVER.tiers;
  const tiers = rawTiers.filter(Boolean);
  for (const tier of tiers) {
    const min = tier.minMinutes !== undefined ? tier.minMinutes : 0;
    const max = tier.maxMinutes !== undefined ? tier.maxMinutes : 9999;
    if (minutes >= min && minutes <= max) return tier;
  }
  return tiers[tiers.length - 1] || DEFAULT_LATE_PENALTY_POLICY_SERVER.tiers[0];
}

function getPenaltyForOccurrenceServer(tier, occurrenceNumber) {
  if (!tier?.penalties?.length) {
    return { occurrence: occurrenceNumber, action: 'grace', label: 'سماح', deductionMinutes: 0 };
  }
  const occ = Math.max(1, parseInt(occurrenceNumber, 10) || 1);
  const exact = tier.penalties.find((p) => p && p.occurrence === occ);
  if (exact) return exact;
  const def = tier.penalties.find((p) => p && p.isDefaultBeyond);
  return def || tier.penalties[tier.penalties.length - 1];
}

function evaluateTieredLatePenaltiesServer({
  emp,
  targetBranchId,
  cycleDateSet,
  allBranchShifts,
  allPermissions,
  requestsPool,
  lateIncidentsPool,
  settings,
  minuteRate
}) {
  const empIdStr = String(emp?.id || '').trim();
  const empCodeStr = String(emp?.code || '').trim();
  const policy = getEffectiveLatePolicyServer(settings);
  if (policy.enabled === false) {
    return { tieredLateDeduction: 0, tieredLateMinutes: 0, lateIncidentsList: [], byDate: new Map() };
  }

  const exemptPermDates = new Set();
  for (const p of allPermissions || []) {
    const cls = classifyPermissionRecord(p);
    if (cls === 'paid' || cls === 'unpaid') exemptPermDates.add(p.date);
  }

  // Index existing stored incidents for waivers/objections/overrides
  const storedByDate = new Map();
  for (const inc of lateIncidentsPool || []) {
    if (!inc || !doesMatchEmp(inc, empIdStr, empCodeStr)) continue;
    const d = normalizeDateStr(inc.date);
    if (!cycleDateSet.has(d)) continue;
    storedByDate.set(d, inc);
  }

  // Sort shifts chronologically for occurrence counting
  const sortedShifts = deduplicateShiftClusters(allBranchShifts, { windowMinutes: 60, groupByBranch: true })
    .filter((s) => s && !isShiftCancelledOrRejected(s) && cycleDateSet.has(normalizeDateStr(s.date)))
    .sort((a, b) => normalizeDateStr(a.date).localeCompare(normalizeDateStr(b.date)));

  const tierCounters = new Map();
  const lateIncidentsList = [];
  const byDate = new Map();
  let tieredLateDeduction = 0;
  let tieredLateMinutes = 0;

  for (const s of sortedShifts) {
    const dateStr = normalizeDateStr(s.date);
    if (exemptPermDates.has(dateStr)) continue;
    if (s.latePenaltyExempt || s.latePenaltyWaived) continue;

    const stored = storedByDate.get(dateStr);
    if (
      stored &&
      (stored.status === 'cancelled' ||
        stored.isCancelled ||
        stored.waived ||
        stored.actionType === 'grace' ||
        stored.status === 'approved_permission_exempt' ||
        stored.objection?.status === 'approved')
    ) {
      continue;
    }

    const hasApprovedObjection = (requestsPool || []).some((r) =>
      r &&
      doesMatchEmp(r, empIdStr, empCodeStr) &&
      (r.type === 'penalty_objection' || r.type === 'objection') &&
      (r.status === 'approved' || r.adminApproved === true || r.objection?.status === 'approved') &&
      (normalizeDateStr(r.date) === dateStr || (stored?.id && r.penaltyId === stored.id))
    );
    if (hasApprovedObjection) continue;

    const sched = getEmployeeDayScheduleServer(emp, dateStr, settings, s.branchId || targetBranchId);
    if (!sched || isOffDayItem(sched) || isNoShiftDayItem(sched) || !sched.start) continue;

    const timeIn = s.timeIn || s.checkIn;
    const lateMins = calculateLatenessMinutes(sched.start, timeIn);
    if (lateMins <= 0) continue;

    const tier = classifyLateTierServer(lateMins, policy);
    const tierKey = String(tier.id || tier.key || tier.name || 'tier');
    const occ = (tierCounters.get(tierKey) || 0) + 1;
    tierCounters.set(tierKey, occ);

    const rule = getPenaltyForOccurrenceServer(tier, occ);
    let dedMins = rule?.action === 'deduction' ? (parseFloat(rule.deductionMinutes) || 0) : 0;
    let penAmt = round2(dedMins * minuteRate);

    if (stored && stored.isManualOverride) {
      dedMins = parseFloat(stored.deductionMinutes) || 0;
      penAmt = parseFloat(stored.penaltyAmount) || round2(dedMins * minuteRate);
    }

    if (dedMins <= 0 && penAmt <= 0) continue;

    tieredLateDeduction = round2(tieredLateDeduction + penAmt);
    tieredLateMinutes += dedMins;

    const incEntry = {
      id: stored?.id || `late_inc_${empIdStr}_${dateStr}`,
      employeeId: empIdStr,
      employeeCode: empCodeStr,
      date: dateStr,
      branchId: s.branchId || targetBranchId || emp.branchId || '',
      scheduledStartTime: sched.start,
      actualPunchInTime: timeIn,
      lateMinutes: lateMins,
      tierName: tier.name || tierKey,
      occurrenceNumber: occ,
      actionLabel: rule?.label || `خصم ${dedMins} دقيقة`,
      deductionMinutes: dedMins,
      penaltyAmount: penAmt,
      status: 'approved'
    };
    lateIncidentsList.push(incEntry);

    const prev = byDate.get(dateStr) || { amount: 0, minutes: 0 };
    byDate.set(dateStr, { amount: round2(prev.amount + penAmt), minutes: prev.minutes + dedMins });
  }

  return {
    tieredLateDeduction: round2(tieredLateDeduction),
    tieredLateMinutes,
    lateIncidentsList,
    byDate
  };
}

function resolveFixedDayHoursApprovalStatusServer({ empIdStr, empCodeStr, dateStr, dayShifts, requestsPool }) {
  const shiftIdsSet = new Set(dayShifts.map((s) => s?.id).filter(Boolean).map(String));
  const deterministicId = `req_fdh_${empIdStr}_${dateStr}`;

  const matchingReqs = (requestsPool || [])
    .filter((r) => {
      if (!r || r.type !== 'fixed_day_hours_approval') return false;
      if (r.status === 'cancelled' || r.isCancelled === true) return false;
      const rDate = normalizeDateStr(r.date || r.targetDate);
      const idMatch = r.id && String(r.id) === deterministicId;
      const shiftMatch =
        (r.shiftId && shiftIdsSet.has(String(r.shiftId))) ||
        (Array.isArray(r.shiftIds) && r.shiftIds.some((sid) => shiftIdsSet.has(String(sid))));
      const empMatch = doesMatchEmp(r, empIdStr, empCodeStr);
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

function resolveDayEffectiveScheduleFixed({
  emp,
  branchDetail = null,
  dateStr,
  settings = {},
  targetBranchId = null,
  policy = null,
  hasWorkedHere = false,
  otherBranchActiveDates = null,
  isSecondaryOverlay = false
}) {
  const isFixedFullContracted = policy?.logicType === 'fixed_full' && !isSecondaryOverlay;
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
  const isOtherBranchDate = !hasWorkedHere && otherBranchActiveDates && otherBranchActiveDates.has(dateStr);
  const daySchedule = emp?.id
    ? getEmployeeDayScheduleServer(emp, dateStr, settings, targetBranchId)
    : null;

  const actualBranchHire = resolveEffectiveBranchHireDateServer(emp, branchDetail || targetBranchId);
  const isActualPreHire = Boolean(
    (actualBranchHire && dateStr < actualBranchHire) ||
    (!actualBranchHire && daySchedule?.isPreHire)
  );

  if (daySchedule && !daySchedule.isFallback) {
    if (isActualPreHire) {
      if (!isFixedFullContracted) {
        return { dayType: 'out_of_contract', isOff: true, isNoShift: false, isOtherBranch: false, isFallbackSchedule: false, start: '', end: '', hours: 0, shifts: [] };
      }
    }

    if (!hasWorkedHere && (daySchedule.isOtherBranchShift || isOtherBranchDate)) {
      if (!isFixedFullContracted) {
        return { dayType: 'other_branch', isOff: true, isNoShift: false, isOtherBranch: true, isFallbackSchedule: false, start: '', end: '', hours: 0, shifts: [] };
      }
    }

    if (hasWorkedHere && daySchedule.isOtherBranchShift) {
      return { dayType: 'workday', isOff: false, isNoShift: false, isOtherBranch: false, isFallbackSchedule: false, start: '', end: '', hours: policy?.workHoursPerDay || 8, shifts: [] };
    }

    if (isNoShiftDayItem(daySchedule)) {
      if (!isFixedFullContracted) {
        return { dayType: 'no_shift', isOff: false, isNoShift: true, isOtherBranch: false, isFallbackSchedule: false, start: '', end: '', hours: 0, shifts: [] };
      }
      return { dayType: 'no_shift', isOff: false, isNoShift: true, isOtherBranch: false, isFallbackSchedule: false, start: '', end: '', hours: policy?.workHoursPerDay || 8, shifts: [] };
    }

    if (isOffDayItem(daySchedule) && !daySchedule.isPreHire && !daySchedule.isOtherBranchShift) {
      const isMatchedTargetOff = !targetBranchId || !daySchedule.branchId || isBranchMatch(daySchedule.branchId, { id: targetBranchId });
      if (!isFixedFullContracted || isMatchedTargetOff) {
        return { dayType: 'rest', isOff: true, isNoShift: false, isOtherBranch: false, isFallbackSchedule: false, start: '', end: '', hours: 0, shifts: [] };
      }
    }

    const schedShifts = getDayShiftsList(daySchedule, targetBranchId);
    const hasExplicitWorkday = !isOffDayItem(daySchedule) && !isNoShiftDayItem(daySchedule) && (schedShifts.length > 0 || (daySchedule.start && daySchedule.end));
    if (hasExplicitWorkday || isFixedFullContracted) {
      const isVariableDay = Boolean(
        daySchedule.variable || daySchedule.isVariable || emp?.noMonthlySchedule || emp?.isVariableHours || emp?.variableHours || emp?.hasNoRoster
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

  const arDay = normalizeArabicDayName(arabicWeekday(dateStr));
  const rawRestDays =
    (Array.isArray(branchDetail?.weeklyRestDays) && branchDetail.weeklyRestDays.length > 0 && branchDetail.weeklyRestDays) ||
    (Array.isArray(emp?.weeklyRestDays) && emp.weeklyRestDays.length > 0 && emp.weeklyRestDays) ||
    (Array.isArray(emp?.weekly_off_days) && emp.weekly_off_days.length > 0 && emp.weekly_off_days) ||
    (Array.isArray(emp?.offDays) && emp.offDays.length > 0 && emp.offDays) ||
    ['الجمعة'];
  const isProfileRest = rawRestDays.some((d) => normalizeArabicDayName(d) === arDay);

  if (isProfileRest) {
    return { dayType: 'rest', isOff: true, isNoShift: false, isOtherBranch: false, isFallbackSchedule: true, start: '', end: '', hours: 0, shifts: [] };
  }
  if (!isFixedFullContracted && isOtherBranchDate) {
    return { dayType: 'other_branch', isOff: true, isNoShift: false, isOtherBranch: true, isFallbackSchedule: true, start: '', end: '', hours: 0, shifts: [] };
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

function evaluateCycleSpan({ sortedDates = [], todayStr = null, hireDate = null, termDate = null }) {
  if (!sortedDates.length) {
    return { cycleStart: '', cycleEnd: '', effectiveToday: todayStr || getEgyptDate(), effectiveStart: '', effectiveEnd: '', completedCycle: false };
  }
  const cycleStart = sortedDates[0];
  const cycleEnd = sortedDates[sortedDates.length - 1];
  const effectiveToday = todayStr ? normalizeDateStr(todayStr) : getEgyptDate();
  const cleanHire = hireDate ? normalizeDateStr(hireDate) : '';
  const cleanTerm = termDate ? normalizeDateStr(termDate) : '';

  const effectiveStart = (cleanHire && cleanHire > cycleStart) ? cleanHire : cycleStart;
  const upperBound = effectiveToday < cycleEnd ? effectiveToday : cycleEnd;
  const effectiveEnd = (cleanTerm && cleanTerm < upperBound) ? cleanTerm : upperBound;
  const completedCycle = Boolean(
    effectiveToday >= cycleEnd && effectiveStart === cycleStart && effectiveEnd === cycleEnd
  );

  return { cycleStart, cycleEnd, effectiveToday, effectiveStart, effectiveEnd, completedCycle };
}

function resolveRestDayOvertimeStatus(shift, empIdStr, empCodeStr, dateStr, requestsPool) {
  const statusLabel = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isManualAdmin = Boolean(shift.isManual || shift.manualPunch || shift.editedByAdmin || shift.isAdminCreated);
  if (shift.overtimeStatus === 'rejected' || shift.rejectedOvertime === true || statusLabel.includes('إضافي مرفوض') || statusLabel.includes('إضافي مستبعد')) {
    return 'rejected';
  }
  if (shift.overtimeStatus === 'approved' || shift.isOvertimeApproved === true || (isManualAdmin && shift.adminApproved)) {
    return 'approved';
  }
  const linkedReq = (requestsPool || []).find((r) => {
    if (!r) return false;
    const isOt = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
    if (!isOt) return false;
    if (shift.id && (r.shiftId === shift.id || r.id === shift.overtimeRequestId || r.id === shift.linkedRequestId)) return true;
    const rDate = normalizeDateStr(r.date || r.targetDate);
    return rDate === dateStr && doesMatchEmp(r, empIdStr, empCodeStr);
  });
  if (linkedReq) {
    if (linkedReq.status === 'rejected' || linkedReq.adminRejected === true) return 'rejected';
    if (linkedReq.status === 'approved' || linkedReq.adminApproved === true) return 'approved';
    return 'pending';
  }
  return 'pending';
}

function computeFixedSalaryBranchCycleServer({
  emp,
  branchDetail = null,
  monthStr = null,
  cycleDates = [],
  todayStr = null,
  shifts = [],
  requests = [],
  lateIncidents = [],
  settings = {},
  otherBranchActiveDates = null,
  isSecondaryOverlay = false,
  remainingFixedCap = null
}) {
  const safeEmp = emp || {};
  const empIdStr = String(safeEmp.id ?? '').trim();
  const empCodeStr = String(safeEmp.code ?? '').trim();
  const targetBranchId = branchDetail?.branchId || branchDetail?.id || safeEmp.branchId || null;

  const policy = resolveEffectiveWagePolicyServer(safeEmp, branchDetail, monthStr);
  const rates = calculateFixedSalaryRatesServer({
    monthlyBaseSalary: policy.monthlyBaseSalary,
    workDaysPerMonth: policy.workDaysPerMonth,
    workHoursPerDay: policy.workHoursPerDay,
    breakHours: policy.breakHours
  });
  const logicType = policy.logicType;
  const enableLatePenaltyPolicy = logicType === 'fixed_full' ? false : Boolean(policy.enableLatePenaltyPolicy);

  const cycleDateSet = new Set(cycleDates);
  const hireDate = resolveEffectiveBranchHireDateServer(safeEmp, branchDetail || targetBranchId) || null;
  const termDate = branchDetail?.terminationDate || safeEmp.terminationDate || safeEmp.resignationDate || null;
  const span = evaluateCycleSpan({ sortedDates: cycleDates, todayStr, hireDate, termDate });

  const effectiveEmp = {
    ...safeEmp,
    breakHours: policy.breakHours,
    defaultBreakHours: policy.breakHours,
    workHoursPerDay: policy.workHoursPerDay,
    workDaysPerMonth: policy.workDaysPerMonth
  };

  const shiftsByDateRaw = new Map();
  const branchAllShifts = [];
  const anyBranchWorkedDates = new Set();
  for (const s of shifts) {
    if (!s || !s.date) continue;
    if (isShiftCancelledOrRejected(s)) continue;
    if (!doesMatchEmp(s, empIdStr, empCodeStr)) continue;
    const cleanD = normalizeDateStr(s.date);
    if (!cycleDateSet.has(cleanD)) continue;
    if (hasCompletedShiftPunch(s)) {
      anyBranchWorkedDates.add(cleanD);
    }
    if (targetBranchId && s.branchId && !isBranchMatch(s.branchId, { id: targetBranchId, branchName: branchDetail?.branchName })) continue;
    const normalizedShift = s.date === cleanD ? s : { ...s, date: cleanD };
    branchAllShifts.push(normalizedShift);
    if (!shiftsByDateRaw.has(cleanD)) shiftsByDateRaw.set(cleanD, []);
    shiftsByDateRaw.get(cleanD).push(normalizedShift);
  }

  const completedShiftsByDate = new Map();
  for (const [d, list] of shiftsByDateRaw.entries()) {
    const deduped = deduplicateShiftClusters(list, { windowMinutes: 60, groupByBranch: true }).filter(hasCompletedShiftPunch);
    if (deduped.length > 0) completedShiftsByDate.set(d, deduped);
  }

  const leaveSources = resolveEmployeeApprovedLeaves(effectiveEmp, settings);
  const leaveFinancialPolicies = settings?.orgSettings?.leaveFinancialPolicies || {};
  const leavesByDate = new Map();
  for (const l of leaveSources) {
    if (targetBranchId && Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: targetBranchId, branchName: branchDetail?.branchName }))) {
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
    const cur = new Date(`${lStart}T12:00:00Z`);
    const end = new Date(`${(lEnd || lStart)}T12:00:00Z`);
    if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime())) {
      if (cycleDateSet.has(lStart) && !leavesByDate.has(lStart) && (!isExplicitAllBranches || !anyBranchWorkedDates.has(lStart))) {
        leavesByDate.set(lStart, { leave: l, isUnpaid, isAllBranchesLeave: isExplicitAllBranches });
      }
      continue;
    }
    while (cur <= end) {
      const ds = cur.toISOString().slice(0, 10);
      if (cycleDateSet.has(ds) && !leavesByDate.has(ds) && (!isExplicitAllBranches || !anyBranchWorkedDates.has(ds))) {
        leavesByDate.set(ds, { leave: l, isUnpaid, isAllBranchesLeave: isExplicitAllBranches });
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  const perms = collectPermissionsMap({ empIdStr, empCodeStr, requests, settings });
  const tieredSummary = enableLatePenaltyPolicy
    ? evaluateTieredLatePenaltiesServer({
        emp: effectiveEmp,
        targetBranchId,
        cycleDateSet,
        allBranchShifts: branchAllShifts,
        allPermissions: perms.allPermissions,
        requestsPool: requests,
        lateIncidentsPool: lateIncidents,
        settings,
        minuteRate: rates.minuteRate
      })
    : { tieredLateDeduction: 0, tieredLateMinutes: 0, lateIncidentsList: [], byDate: new Map() };

  let accomplishedWorkDaysCount = 0;
  let elapsedCalendarDaysCount = 0;
  const cycleTotalDaysCount = Math.max(1, cycleDates.length || 30);
  const proRataDailyRate = round2(rates.monthlySalary / cycleTotalDaysCount);
  let absenceDaysCount = 0;
  let absenceDeduction = 0;
  let unpaidLeaveDaysCount = 0;
  let unpaidLeaveDeduction = 0;
  let scheduledRestDaysCount = 0;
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

  for (const dateStr of cycleDates) {
    const dayShifts = completedShiftsByDate.get(dateStr) || [];
    const hasWorkedHere = dayShifts.length > 0;
    const leaveEntry = leavesByDate.get(dateStr) || null;
    const daySched = resolveDayEffectiveScheduleFixed({
      emp: effectiveEmp,
      branchDetail,
      dateStr,
      settings,
      targetBranchId,
      policy,
      hasWorkedHere,
      otherBranchActiveDates,
      isSecondaryOverlay
    });

    const inEffectiveSpan = Boolean(
      span.effectiveStart && span.effectiveEnd && dateStr >= span.effectiveStart && dateStr <= span.effectiveEnd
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

    const shiftMetricsList = dayShifts.map((s) => calculateShiftMetricsServer(s, effectiveEmp, settings, perms.byDate));
    let dayApprovedOt = 0;
    let dayPendingOt = 0;
    if (logicType !== 'fixed_full' && dayShifts.length > 0) {
      dayShifts.forEach((s, idx) => {
        const m = shiftMetricsList[idx];
        if (!m || m.isCancelled) return;
        if (daySched.isOff && (daySched.isFallbackSchedule || m.overtimeHours === 0) && m.actualWorkedHours > 0) {
          const otStatus = resolveRestDayOvertimeStatus(s, empIdStr, empCodeStr, dateStr, requests);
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
    baseRow.actualWorkedHours = round2(shiftMetricsList.reduce((acc, m) => acc + (m?.actualWorkedHours || 0), 0));

    if (inEffectiveSpan && dateStr <= span.effectiveToday) {
      elapsedCalendarDaysCount += 1;
    }

    if (logicType !== 'fixed_full' || isSecondaryOverlay) {
      if (daySched.dayType === 'rest' || daySched.dayType === 'no_shift' || daySched.dayType === 'other_branch') {
        baseRow.status = daySched.dayType;
        dailyBreakdownByDate[dateStr] = baseRow;
        continue;
      }
    }

    if (isSecondaryOverlay && !hasWorkedHere) {
      baseRow.status = dateStr > span.effectiveToday ? 'future' : 'other_branch';
      baseRow.isOtherBranch = true;
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    if (logicType === 'fixed_full') {
      accomplishedWorkDaysCount += 1;
      baseRow.earnedBase = isSecondaryOverlay ? rates.dailyRate : proRataDailyRate;
      const countLeavesInFixedFull = policy.countLeavesInFixedFull !== false;
      const isRosterLinkedRestDay = Boolean(countLeavesInFixedFull && daySched.dayType === 'rest' && !daySched.isRosterSkipped);
      if (isRosterLinkedRestDay) {
        scheduledRestDaysCount += 1;
        baseRow.isScheduledOff = true;
      }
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

    accomplishedWorkDaysCount += 1;
    baseRow.earnedBase = rates.dailyRate;

    if (logicType === 'fixed_punch_day') {
      const actualH = baseRow.actualWorkedHours;
      if (policy.requireMinHoursThreshold) {
        const scheduledH = daySched.hours > 0 ? daySched.hours : policy.workHoursPerDay;
        const requiredH = policy.thresholdMode === 'fixed_hours'
          ? round2(policy.thresholdValue)
          : round2(scheduledH * (policy.thresholdValue / 100));
        baseRow.requiredHours = requiredH;
        if (actualH < requiredH) {
          const appStatus = resolveFixedDayHoursApprovalStatusServer({
            empIdStr,
            empCodeStr,
            dateStr,
            dayShifts,
            requestsPool: requests
          });
          if (appStatus === 'approved') {
            baseRow.hoursDeficitStatus = 'approved';
            baseRow.status = 'hours_deficit_approved';
          } else if (appStatus === 'rejected') {
            baseRow.hoursDeficitStatus = 'rejected';
            baseRow.hoursDeficitReason = FIXED_HOURS_DEFICIT_REJECTION_REASON;
            baseRow.hoursDeficitDeduction = rates.dailyRate;
            baseRow.status = 'hours_deficit_rejected';
            hoursDeficitDaysCount += 1;
            fixedHoursDeficitDeduction += rates.dailyRate;
          } else {
            baseRow.hoursDeficitStatus = 'pending';
            baseRow.hoursDeficitReason = FIXED_HOURS_DEFICIT_PENDING_REASON;
            baseRow.hoursDeficitDeduction = rates.dailyRate;
            baseRow.status = 'hours_deficit_pending';
            pendingHoursApprovalDaysCount += 1;
            fixedHoursDeficitDeduction += rates.dailyRate;
          }
        } else {
          baseRow.status = 'worked';
        }
      } else {
        baseRow.status = 'worked';
      }
      baseRow.totalDayDeduction = round2(baseRow.hoursDeficitDeduction + dayTiered.amount);
      dailyBreakdownByDate[dateStr] = baseRow;
      continue;
    }

    // Logic 3 (fixed_actual_strict)
    const datePerms = perms.byDate.get(dateStr) || [];
    const activePaidPerms = [];
    const activeUnpaidPerms = [];
    let hasCancelledPerm = false;
    for (const p of datePerms) {
      const cls = classifyPermissionRecord(p);
      if (cls === 'paid') activePaidPerms.push(p);
      else if (cls === 'unpaid') activeUnpaidPerms.push(p);
      else if (cls === 'cancelled') hasCancelledPerm = true;
    }

    let strictLate = 0;
    let strictEarly = 0;
    dayShifts.forEach((shift, idx) => {
      const schedWindow =
        daySched.shifts?.[idx] ||
        daySched.shifts?.[0] ||
        (daySched.start && daySched.end ? { start: daySched.start, end: daySched.end } : null) ||
        (shift.scheduledStart && shift.scheduledEnd ? { start: shift.scheduledStart, end: shift.scheduledEnd } : null);
      if (!schedWindow?.start || !schedWindow?.end) return;

      const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
      const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;
      const rawLate = isRealTimeValue(timeIn) ? calculateLatenessMinutes(schedWindow.start, timeIn) : 0;
      const rawEarly = isRealTimeValue(timeOut)
        ? calculateEarlyExitMinutes(schedWindow.start, schedWindow.end, timeIn, timeOut, shift)
        : 0;

      const paidArrival = activePaidPerms.some((p) => doesPermissionCoverSide(p, 'arrival', schedWindow.start, schedWindow.end));
      const paidEarly = activePaidPerms.some((p) => doesPermissionCoverSide(p, 'early', schedWindow.start, schedWindow.end));

      if (!paidArrival && rawLate > policy.graceMinutes) strictLate += rawLate;
      if (!paidEarly && rawEarly > 0) strictEarly += rawEarly;
    });

    const strictDed = Math.min(rates.dailyRate, round2((strictLate + strictEarly) * rates.minuteRate));
    fixedStrictLateMinutes += strictLate;
    fixedStrictEarlyMinutes += strictEarly;
    fixedStrictTimeDeduction += strictDed;

    baseRow.strictLateMinutes = strictLate;
    baseRow.strictEarlyMinutes = strictEarly;
    baseRow.strictTimeDeduction = strictDed;
    baseRow.permissionStatus = activePaidPerms.length > 0
      ? 'paid'
      : (activeUnpaidPerms.length > 0 ? 'unpaid' : (hasCancelledPerm ? 'cancelled' : 'none'));
    baseRow.status = 'worked';
    baseRow.totalDayDeduction = round2(strictDed + dayTiered.amount);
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

function buildCycleDatesList(startDate, endDate) {
  const dates = [];
  if (!startDate || !endDate) return dates;
  const cur = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  if (Number.isNaN(cur.getTime()) || Number.isNaN(end.getTime()) || cur > end) return dates;
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

/**
 * بناء الملخص المالي والخط الزمني المعتمدان للموظف لدورة مالية كاملة (بغض النظر عن نافذة 45 يوماً)
 */
export function buildAuthoritativeEmployeeSnapshotPayroll({
  emp,
  settings = {},
  monthStr = null,
  todayStr = null
}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const normOrg = normalizeOrgSettings(safeSettings.orgSettings);
  const targetMonth = (monthStr && /^\d{4}-\d{2}$/.test(String(monthStr).trim().slice(0, 7)))
    ? String(monthStr).trim().slice(0, 7)
    : getActivePayrollMonth(normOrg);
  const cycleRange = getCycleDateRange(targetMonth, normOrg);
  const cycleDates = buildCycleDatesList(cycleRange.startDate, cycleRange.endDate);
  const cycleDateSet = new Set(cycleDates);
  const today = todayStr ? normalizeDateStr(todayStr) : getEgyptDate();

  if (!emp) {
    return {
      month: targetMonth,
      cycleRange,
      authoritativePayrollSummary: null,
      authoritativeTimeline: { rows: [], stats: {}, cycleDates, cycleRange }
    };
  }

  const empIdStr = String(emp.id || '').trim();
  const empCodeStr = String(emp.code || '').trim();
  const allBranchesList = Array.isArray(safeSettings.branches) ? safeSettings.branches : [];
  const allShifts = Array.isArray(safeSettings.shifts) ? safeSettings.shifts : [];
  const allRequests = Array.isArray(safeSettings.requests) ? safeSettings.requests : [];
  const allSecondments = Array.isArray(safeSettings.secondments) ? safeSettings.secondments : [];
  const allRosters = Array.isArray(safeSettings.rosters)
    ? safeSettings.rosters
    : (Array.isArray(safeSettings.monthlyRoster) ? safeSettings.monthlyRoster : []);

  const empShiftsPool = allShifts.filter((s) => s && doesMatchEmp(s, empIdStr, empCodeStr));
  const empRequestsPool = allRequests.filter((r) => r && doesMatchEmp(r, empIdStr, empCodeStr));
  const empAdjsPool = filterEmployeeAdjustmentsForSnapshot(safeSettings, empIdStr, empCodeStr);
  const empLateIncidentsPool = filterEmployeeLateIncidentsForSnapshot(safeSettings, empIdStr, empCodeStr);
  const empPerms = collectPermissionsMap({ empIdStr, empCodeStr, requests: empRequestsPool, settings: safeSettings });

  const effectiveFilterFn = (d) => {
    if (!d) return false;
    const clean = normalizeDateStr(d);
    return clean >= cycleRange.startDate && clean <= cycleRange.endDate;
  };

  let branches = Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 0
    ? emp.branchesDetails.map((b) => (b ? { ...b, _isContractedBranch: true } : b)).filter(Boolean)
    : [{
        branchId: emp.branchId || 'main',
        salary: emp.salary || 0,
        workHoursPerDay: emp.workHoursPerDay || emp.workHours || 8,
        workDaysPerMonth: emp.workDaysPerMonth || emp.workDays || 26,
        breakHours: emp.breakHours || emp.defaultBreakHours || 0,
        _isContractedBranch: true
      }];

  const defaultDetail = branches[0] || {};
  const empShiftsInPeriod = empShiftsPool.filter((s) => !isShiftCancelledOrRejected(s) && effectiveFilterFn(s.date));
  for (const s of empShiftsInPeriod) {
    if (!s.branchId) continue;
    if (!branches.some((b) => isBranchMatch(b.branchId, { id: s.branchId, name: s.branchName }))) {
      const mBranch = allBranchesList.find((br) => isBranchMatch(s.branchId, br));
      const canonBId = mBranch ? mBranch.id : s.branchId;
      if (!branches.some((b) => String(b.branchId) === String(canonBId))) {
        branches.push({
          branchId: canonBId,
          branchName: mBranch?.name || s.branchName || canonBId,
          salary: defaultDetail.salary || emp.salary || 0,
          workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || 8,
          workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || 26,
          breakHours: defaultDetail.breakHours || 0,
          isRoaming: true
        });
      }
    }
  }

  for (const sec of allSecondments) {
    if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') continue;
    if (!doesMatchEmp(sec, empIdStr, empCodeStr)) continue;
    if (!sec.targetBranchId || (sec.status !== 'ACTIVE' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED')) continue;
    const sDate = normalizeDateStr(sec.startDate);
    const eDate = normalizeDateStr(sec.endDate || sec.recalledAt || '9999-12-31');
    if (!(sDate <= cycleRange.endDate && eDate >= cycleRange.startDate)) continue;
    const mBranch = allBranchesList.find((br) => isBranchMatch(sec.targetBranchId, br));
    const canonBId = mBranch ? mBranch.id : sec.targetBranchId;
    const rawRate = parseFloat(sec.monthlyHourlyRate) || parseFloat(sec.hourlyRate) || 0;
    let secSalary = defaultDetail.salary || emp.salary || 0;
    let hourlyRateOverride = null;
    if (rawRate > 0) {
      const calcSec = calculateRatesAndSalariesServer({
        salaryInput: rawRate,
        workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || 8,
        workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || 26,
        breakHours: defaultDetail.breakHours || 0
      });
      secSalary = calcSec.monthlySalary;
      hourlyRateOverride = calcSec.hourlyRate;
    }
    const secAllowance = parseFloat(sec.secondmentAllowance || sec.allowance) || 0;
    const exIdx = branches.findIndex((b) => isBranchMatch(b.branchId, { id: canonBId }));
    if (exIdx >= 0) {
      branches[exIdx] = {
        ...branches[exIdx],
        isRoaming: false,
        isSecondment: true,
        salary: secSalary || branches[exIdx].salary,
        hourlyRateOverride: hourlyRateOverride || branches[exIdx].hourlyRateOverride,
        ...(hourlyRateOverride ? { wageMode: 'monthly_hourly', fixedSalaryConfig: null } : {}),
        secondmentAllowance: secAllowance + (branches[exIdx].secondmentAllowance || 0)
      };
    } else {
      branches.push({
        branchId: canonBId,
        branchName: mBranch?.name || sec.targetBranchName || canonBId,
        salary: secSalary,
        hourlyRateOverride,
        secondmentAllowance: secAllowance,
        workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || 8,
        workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || 26,
        breakHours: defaultDetail.breakHours || 0,
        ...(hourlyRateOverride
          ? { wageMode: 'monthly_hourly', fixedSalaryConfig: null }
          : {
              ...(defaultDetail.wageMode ? { wageMode: defaultDetail.wageMode } : {}),
              ...(defaultDetail.fixedSalaryConfig ? { fixedSalaryConfig: defaultDetail.fixedSalaryConfig } : {}),
              ...(defaultDetail.wageHistory ? { wageHistory: defaultDetail.wageHistory } : {})
            }),
        isSecondment: true
      });
    }
  }

  const hasPrimaryFixed = branches.some((br) => {
    if (!br || br.isRoaming || br.hourlyRateOverride) return false;
    if (br.isSecondment && !br._isContractedBranch) return false;
    return resolveEffectiveWagePolicyServer(emp, br, targetMonth).wageMode === 'fixed_salary';
  });
  const isSecFixedOverlay = (br) => Boolean(
    hasPrimaryFixed && br && !br.hourlyRateOverride && (br.isRoaming || (br.isSecondment && !br._isContractedBranch))
  );
  const orderedBranches = hasPrimaryFixed
    ? [...branches.filter((b) => !isSecFixedOverlay(b)), ...branches.filter((b) => isSecFixedOverlay(b))]
    : branches;

  let primaryFixedRemainingCap = 0;
  let totalHours = 0;
  let totalBaseEarnings = 0;
  let totalApprovedOvertimeHours = 0;
  let totalPendingOvertimeHours = 0;
  let totalOvertimeEarnings = 0;
  let totalAbsenceDaysCount = 0;
  let totalAbsenceDeduction = 0;
  let totalUnpaidLeaveDaysCount = 0;
  let totalUnpaidLeaveDeduction = 0;
  let totalFixedPaidLeaveDaysCount = 0;
  let totalFixedPaidLeaveHours = 0;
  let totalFixedPaidLeaveEarnings = 0;
  let totalFixedHoursDeficitDaysCount = 0;
  let totalFixedHoursDeficitDeduction = 0;
  let totalFixedPendingHoursApprovalDaysCount = 0;
  let totalFixedStrictLateMinutes = 0;
  let totalFixedStrictEarlyMinutes = 0;
  let totalFixedStrictTimeDeduction = 0;
  let totalTieredLateDeduction = 0;
  let totalFixedLateDeduction = 0;
  let totalFixedLateDeductionMinutes = 0;
  let totalAccomplishedWorkDaysCount = 0;
  let totalFixedNoShiftDaysCount = 0;
  let hasFixedSalaryBranch = false;
  let hasMonthlyHourlyBranch = false;
  let firstFixedLogicType = null;
  let anyFixedLatePolicyEnabled = false;
  let allFixedCompleted = true;
  let primaryFixedCycle = null;

  const fixedDailyBreakdown = {};
  const fixedCycleByBranchId = new Map();
  const fixedLateIncidentsList = [];
  const fixedBranchObjs = [];
  const perBranch = {};

  const buildOtherBranchDates = (bObj, isPrim) => {
    const set = new Set();
    for (const s of empShiftsInPeriod) {
      const belongs = s.branchId ? isBranchMatch(s.branchId, bObj) : isPrim;
      if (!belongs) set.add(normalizeDateStr(s.date));
    }
    for (const r of allRosters) {
      if (!r || !doesMatchEmp(r, empIdStr, empCodeStr)) continue;
      if (r.status && r.status !== 'approved' && !r.adminApproved) continue;
      const rMonth = normalizeRosterMonthStr(r.month || r.cycleMonth);
      if (rMonth && rMonth !== targetMonth) continue;
      const sched = r.schedule || r.dailySchedule || r.days;
      if (!sched || typeof sched !== 'object') continue;
      for (const d of cycleDates) {
        const item = getScheduleItemFromMapServer(sched, d);
        if (!item || isOffDayItem(item) || isNoShiftDayItem(item) || item.isOtherBranchShift) continue;
        const iBranch = item.branchId || r.branchId;
        if (iBranch && !isBranchMatch(iBranch, bObj)) set.add(d);
      }
    }
    return set;
  };

  for (const b of orderedBranches) {
    const bId = b.branchId || emp.branchId || 'main';
    const bObj = allBranchesList.find((br) => isBranchMatch(bId, br)) || { id: bId, branchId: bId, name: b.branchName || bId };
    const bName = b.branchName || bObj.name || bId;
    const isPrimaryBranch = isBranchMatch(emp.branchId || branches[0]?.branchId, bObj);
    const bPolicy = b.hourlyRateOverride ? { wageMode: 'monthly_hourly' } : resolveEffectiveWagePolicyServer(emp, b, targetMonth);

    if (bPolicy.wageMode === 'fixed_salary') {
      hasFixedSalaryBranch = true;
      fixedBranchObjs.push(bObj);
      const isSecOverlay = isSecFixedOverlay(b);
      const otherDates = buildOtherBranchDates(bObj, isPrimaryBranch);
      const fixedRes = computeFixedSalaryBranchCycleServer({
        emp,
        branchDetail: b,
        monthStr: targetMonth,
        cycleDates,
        todayStr: today,
        shifts: empShiftsPool,
        requests: empRequestsPool,
        lateIncidents: empLateIncidentsPool,
        settings: safeSettings,
        otherBranchActiveDates: otherDates,
        isSecondaryOverlay: isSecOverlay,
        remainingFixedCap: isSecOverlay ? primaryFixedRemainingCap : null
      });

      fixedCycleByBranchId.set(String(bId), fixedRes);
      if ((!primaryFixedCycle && !isSecOverlay) || (isPrimaryBranch && !isSecOverlay)) {
        primaryFixedCycle = fixedRes;
      }

      if (!isSecOverlay) {
        primaryFixedRemainingCap = round2(primaryFixedRemainingCap + Math.max(0, round2(fixedRes.monthlySalary - fixedRes.baseEarnings)));
      } else {
        primaryFixedRemainingCap = Math.max(0, round2(primaryFixedRemainingCap - fixedRes.baseEarnings));
      }

      if (!firstFixedLogicType) firstFixedLogicType = fixedRes.logicType;
      if (fixedRes.enableLatePenaltyPolicy) anyFixedLatePolicyEnabled = true;
      if (!isSecOverlay && !fixedRes.completedCycle) allFixedCompleted = false;

      let bActualWorkedHours = 0;
      let bNoShiftDaysCount = 0;
      for (const [dKey, row] of Object.entries(fixedRes.dailyBreakdownByDate || {})) {
        if (!row) continue;
        bActualWorkedHours += row.actualWorkedHours || 0;
        if (row.isNoShift) bNoShiftDaysCount += 1;
        const prev = fixedDailyBreakdown[dKey];
        if (!prev || (prev.isOtherBranch && !row.isOtherBranch) || (prev.shiftsCount === 0 && row.shiftsCount > 0)) {
          fixedDailyBreakdown[dKey] = row;
        }
      }
      bActualWorkedHours = round2(bActualWorkedHours);
      const bPaidLeaveHours = round2(fixedRes.paidLeaveDaysCount * bPolicy.workHoursPerDay);
      const bPaidLeaveEarnings = round2(fixedRes.paidLeaveDaysCount * fixedRes.dailyRate);

      perBranch[bId] = {
        branchId: bId,
        branchName: bName,
        hireDate: resolveEffectiveBranchHireDateServer(emp, b) || null,
        wageMode: 'fixed_salary',
        fixedLogicType: fixedRes.logicType,
        enableLatePenaltyPolicy: fixedRes.enableLatePenaltyPolicy,
        countLeavesInFixedFull: fixedRes.countLeavesInFixedFull !== false,
        isRosterLinked: fixedRes.isRosterLinked !== false,
        scheduledRestDaysCount: fixedRes.scheduledRestDaysCount || 0,
        accomplishedWorkDaysCount: fixedRes.accomplishedWorkDaysCount,
        paidWorkDaysCount: fixedRes.paidWorkDaysCount,
        elapsedCalendarDaysCount: fixedRes.elapsedCalendarDaysCount,
        cycleTotalDaysCount: fixedRes.cycleTotalDaysCount,
        proRataDailyRate: fixedRes.proRataDailyRate,
        completedCycle: fixedRes.completedCycle,
        hours: round2(bActualWorkedHours + bPaidLeaveHours),
        actualWorkedHours: bActualWorkedHours,
        baseEarnings: fixedRes.baseEarnings,
        netBaseEarnings: fixedRes.netBaseEarnings,
        rate: fixedRes.hourlyRate,
        dailyRate: fixedRes.dailyRate,
        hourlyRate: fixedRes.hourlyRate,
        monthlySalary: (b.isRoaming || isSecOverlay) ? 0 : fixedRes.monthlySalary,
        contractualMonthlySalary: (b.isRoaming || isSecOverlay) ? 0 : fixedRes.monthlySalary,
        absenceDaysCount: fixedRes.absenceDaysCount,
        absenceDeduction: fixedRes.absenceDeduction,
        unpaidLeaveDaysCount: fixedRes.unpaidLeaveDaysCount,
        unpaidLeaveDeduction: fixedRes.unpaidLeaveDeduction,
        hoursDeficitDaysCount: fixedRes.hoursDeficitDaysCount,
        fixedHoursDeficitDeduction: fixedRes.fixedHoursDeficitDeduction,
        pendingHoursApprovalDaysCount: fixedRes.pendingHoursApprovalDaysCount,
        fixedStrictLateMinutes: fixedRes.fixedStrictLateMinutes,
        fixedStrictEarlyMinutes: fixedRes.fixedStrictEarlyMinutes,
        fixedStrictTimeDeduction: fixedRes.fixedStrictTimeDeduction,
        tieredLateDeduction: fixedRes.tieredLateDeduction,
        lateDeduction: fixedRes.lateDeduction,
        approvedOtHours: fixedRes.approvedOtHours,
        pendingOtHours: fixedRes.pendingOtHours,
        otEarnings: fixedRes.otEarnings
      };

      totalHours += bActualWorkedHours;
      totalBaseEarnings = round2(totalBaseEarnings + fixedRes.baseEarnings);
      totalApprovedOvertimeHours = round2(totalApprovedOvertimeHours + fixedRes.approvedOtHours);
      totalPendingOvertimeHours = round2(totalPendingOvertimeHours + fixedRes.pendingOtHours);
      totalOvertimeEarnings = round2(totalOvertimeEarnings + fixedRes.otEarnings);
      totalAbsenceDaysCount += fixedRes.absenceDaysCount;
      totalAbsenceDeduction = round2(totalAbsenceDeduction + fixedRes.absenceDeduction);
      totalUnpaidLeaveDaysCount += fixedRes.unpaidLeaveDaysCount;
      totalUnpaidLeaveDeduction = round2(totalUnpaidLeaveDeduction + fixedRes.unpaidLeaveDeduction);
      totalFixedPaidLeaveDaysCount += fixedRes.paidLeaveDaysCount;
      totalFixedPaidLeaveHours = round2(totalFixedPaidLeaveHours + bPaidLeaveHours);
      totalFixedPaidLeaveEarnings = round2(totalFixedPaidLeaveEarnings + bPaidLeaveEarnings);
      totalFixedHoursDeficitDaysCount += fixedRes.hoursDeficitDaysCount;
      totalFixedHoursDeficitDeduction = round2(totalFixedHoursDeficitDeduction + fixedRes.fixedHoursDeficitDeduction);
      totalFixedPendingHoursApprovalDaysCount += fixedRes.pendingHoursApprovalDaysCount;
      totalFixedStrictLateMinutes += fixedRes.fixedStrictLateMinutes;
      totalFixedStrictEarlyMinutes += fixedRes.fixedStrictEarlyMinutes;
      totalFixedStrictTimeDeduction = round2(totalFixedStrictTimeDeduction + fixedRes.fixedStrictTimeDeduction);
      totalTieredLateDeduction = round2(totalTieredLateDeduction + fixedRes.tieredLateDeduction);
      totalFixedLateDeduction = round2(totalFixedLateDeduction + fixedRes.lateDeduction);
      totalFixedLateDeductionMinutes += fixedRes.lateDeductionMinutes;
      if (fixedRes.lateIncidentsList?.length) fixedLateIncidentsList.push(...fixedRes.lateIncidentsList);
      totalAccomplishedWorkDaysCount += fixedRes.accomplishedWorkDaysCount;
      totalFixedNoShiftDaysCount += bNoShiftDaysCount;
      continue;
    }

    hasMonthlyHourlyBranch = true;
    const { salary: branchEffSalary, inheritedPrimarySalary } = resolveEffectiveBranchSalaryServer(b, emp);
    const usePolicyHistory = Boolean(
      !b.explicitZeroSalary &&
      (bPolicy._fromHistory || (emp.wageMode === 'fixed_salary' && bPolicy.salaryInput > 0))
    );
    const effSalary = usePolicyHistory ? bPolicy.salaryInput : branchEffSalary;
    const effHours = usePolicyHistory
      ? (bPolicy.workHoursPerDay || 8)
      : (b.workHoursPerDay || b.workHours || emp.workHoursPerDay || emp.workHours || 8);
    const effDays = usePolicyHistory
      ? (bPolicy.workDaysPerMonth || 26)
      : (b.workDaysPerMonth || b.workDays || emp.workDaysPerMonth || emp.workDays || 26);
    const effBreak = usePolicyHistory
      ? (bPolicy.breakHours ?? 0)
      : (b.breakHours ?? emp.breakHours ?? emp.defaultBreakHours ?? 0);
    const rates = calculateRatesAndSalariesServer({
      salaryInput: effSalary,
      workHoursPerDay: effHours,
      workDaysPerMonth: effDays,
      breakHours: effBreak
    });
    let { dailyRate, hourlyRate: rate, monthlySalary } = rates;
    if (b.hourlyRateOverride) {
      rate = b.hourlyRateOverride;
      dailyRate = round2(rate * (parseFloat(b.workHoursPerDay || b.workHours) || 8));
      monthlySalary = round2(dailyRate * (parseFloat(b.workDaysPerMonth || b.workDays) || 26));
    }

    const bShiftsRaw = empShiftsInPeriod.filter((s) => {
      if (s.branchId) return isBranchMatch(s.branchId, bObj);
      return isPrimaryBranch;
    });
    const bShifts = deduplicateShiftClusters(bShiftsRaw, { windowMinutes: 60, groupByBranch: false });

    let bHours = 0;
    let bApprovedOt = 0;
    let bPendingOt = 0;
    const matchedDates = new Set();
    for (const s of bShifts) {
      const m = calculateShiftMetricsServer(s, emp, safeSettings, empPerms.byDate);
      bHours += round2(m.regularHours + m.permissionHours);
      if (m.isOvertimeApproved && m.overtimeHours > 0) {
        bApprovedOt += m.overtimeHours;
        if (s.date) matchedDates.add(normalizeDateStr(s.date));
      } else if (m.overtimeStatus === 'pending' && m.overtimeHours > 0) {
        bPendingOt += m.overtimeHours;
      }
    }

    for (const r of empRequestsPool) {
      if (!r || r.status === 'rejected' || r.isCancelled || r.status === 'cancelled') continue;
      const isOt = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
      if (!isOt || !(r.status === 'approved' || r.adminApproved === true)) continue;
      const rDate = normalizeDateStr(r.date || r.targetDate);
      if (!rDate || !effectiveFilterFn(rDate)) continue;
      if (r.branchId ? !isBranchMatch(r.branchId, bObj) : !isPrimaryBranch) continue;
      if (r.shiftId && bShifts.some((s) => s.id === r.shiftId)) continue;
      if (matchedDates.has(rDate)) continue;
      const otH = parseFloat(r.hours || r.overtimeHours || r.amount) || 0;
      if (otH > 0) bApprovedOt += otH;
    }

    bHours = round2(bHours);
    bApprovedOt = round2(bApprovedOt);
    bPendingOt = round2(bPendingOt);
    const bBaseEarn = round2(bHours * rate);
    const bOtEarn = round2(bApprovedOt * rate);

    perBranch[bId] = {
      branchId: bId,
      branchName: bName,
      hireDate: resolveEffectiveBranchHireDateServer(emp, b) || null,
      wageMode: 'monthly_hourly',
      fixedLogicType: null,
      hours: bHours,
      actualWorkedHours: bHours,
      actualWorkedEarnings: bBaseEarn,
      baseEarnings: bBaseEarn,
      paidLeaveDaysCount: 0,
      paidLeaveHours: 0,
      paidLeaveEarnings: 0,
      unpaidLeaveDaysCount: 0,
      rate,
      dailyRate,
      hourlyRate: rate,
      monthlySalary: b.isRoaming ? 0 : monthlySalary,
      contractualMonthlySalary: b.isRoaming ? 0 : monthlySalary,
      approvedOtHours: bApprovedOt,
      pendingOtHours: bPendingOt,
      otEarnings: bOtEarn,
      inheritedPrimarySalary
    };

    totalHours = round2(totalHours + bHours);
    totalBaseEarnings = round2(totalBaseEarnings + bBaseEarn);
    totalApprovedOvertimeHours = round2(totalApprovedOvertimeHours + bApprovedOt);
    totalPendingOvertimeHours = round2(totalPendingOvertimeHours + bPendingOt);
    totalOvertimeEarnings = round2(totalOvertimeEarnings + bOtEarn);
  }

  // Monthly hourly paid/unpaid leaves
  const empApprovedLeaves = resolveEmployeeApprovedLeaves(emp, safeSettings, effectiveFilterFn);
  const leaveFinancialPolicies = safeSettings?.orgSettings?.leaveFinancialPolicies || {};
  const leavesByDateTimeline = new Map();
  let mhPaidLeaveDays = 0;
  let mhPaidLeaveHours = 0;
  let mhPaidLeaveEarnings = 0;
  let mhUnpaidLeaveDays = 0;

  const workedDatesSet = new Set();
  const workedBranchDatesSet = new Set();
  const primaryBranchId = branches[0]?.branchId || emp.branchId || 'main';
  for (const s of empShiftsInPeriod) {
    if (!hasCompletedShiftPunch(s)) continue;
    const cleanD = normalizeDateStr(s.date);
    if (!cleanD) continue;
    workedDatesSet.add(cleanD);
    const matchedB = s.branchId
      ? (Object.values(perBranch).find((pb) => isBranchMatch(pb.branchId, { id: s.branchId, name: s.branchName })) || { branchId: s.branchId })
      : { branchId: primaryBranchId };
    workedBranchDatesSet.add(`${cleanD}__${String(matchedB.branchId || primaryBranchId)}`);
  }
  const branchRateInfo = perBranch[primaryBranchId] || Object.values(perBranch)[0] || { rate: 0, dailyRate: 0 };

  const fixedHandledAllBranchLeaveDates = new Set(
    Object.entries(fixedDailyBreakdown || {})
      .filter(([, row]) => row && row.isAllBranchesLeave && (row.status === 'unpaid_leave' || row.status === 'paid_leave' || row.ignoredLeaveForPayroll === true))
      .map(([ds]) => ds)
  );
  const countedMhLeaveKeys = new Set();
  for (const l of empApprovedLeaves) {
    const lStart = normalizeDateStr(l.startDate || l.date);
    const lEnd = normalizeDateStr(l.endDate || l.date || lStart);
    if (!lStart) continue;
    const lTypeClean = String(l.leaveType || l.type || 'annual').trim().toLowerCase();
    const isUnpaid = Boolean(
      lTypeClean === 'unpaid' || l.type === 'unpaid_leave' || l.leaveType === 'unpaid_leave' || l.isUnpaid === true || leaveFinancialPolicies[lTypeClean] === 'unpaid'
    );
    const isExplicitAllBranches = Boolean(
      !l.isSingleBranchOnly &&
      l.leaveScope !== 'branch_only' &&
      (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches')
    );
    const targetBranchEntry = !isExplicitAllBranches && l.branchId && l.branchId !== 'all'
      ? Object.values(perBranch).find((pb) => isBranchMatch(pb.branchId, { id: l.branchId, name: l.branchName }))
      : null;
    const lBranchId = isExplicitAllBranches ? primaryBranchId : (targetBranchEntry?.branchId || l.branchId || primaryBranchId);
    if (Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: lBranchId }))) {
      continue;
    }
    const cur = new Date(`${lStart}T12:00:00Z`);
    const end = new Date(`${(lEnd || lStart)}T12:00:00Z`);
    while (!Number.isNaN(cur.getTime()) && cur <= end) {
      const ds = cur.toISOString().slice(0, 10);
      if (cycleDateSet.has(ds)) {
        if (!leavesByDateTimeline.has(ds)) {
          leavesByDateTimeline.set(ds, { ...l, isUnpaid });
        }
        const dedupKey = `${ds}__${String(lBranchId)}`;
        const workedInSameBranch = workedBranchDatesSet.has(dedupKey);
        const blockedByAllBranches = isExplicitAllBranches && (workedDatesSet.has(ds) || fixedHandledAllBranchLeaveDates.has(ds));
        if ((!hasFixedSalaryBranch || hasMonthlyHourlyBranch) && !countedMhLeaveKeys.has(dedupKey) && !workedInSameBranch && !blockedByAllBranches) {
          const bEntry = targetBranchEntry || Object.values(perBranch).find((pb) => isBranchMatch(pb.branchId, { id: lBranchId })) || branchRateInfo;
          if (bEntry?.wageMode !== 'fixed_salary') {
            countedMhLeaveKeys.add(dedupKey);
            if (isUnpaid) {
              mhUnpaidLeaveDays += 1;
              if (bEntry) bEntry.unpaidLeaveDaysCount = (bEntry.unpaidLeaveDaysCount || 0) + 1;
            } else {
              mhPaidLeaveDays += 1;
              const dHours = parseFloat(emp.workHoursPerDay || emp.workHours) || 8;
              const dEarn = bEntry.dailyRate > 0 ? bEntry.dailyRate : round2(dHours * (bEntry.rate || 0));
              mhPaidLeaveHours = round2(mhPaidLeaveHours + dHours);
              mhPaidLeaveEarnings = round2(mhPaidLeaveEarnings + dEarn);
              if (bEntry) {
                bEntry.paidLeaveDaysCount = (bEntry.paidLeaveDaysCount || 0) + 1;
                bEntry.paidLeaveHours = round2((bEntry.paidLeaveHours || 0) + dHours);
                bEntry.paidLeaveEarnings = round2((bEntry.paidLeaveEarnings || 0) + dEarn);
                bEntry.hours = round2((bEntry.hours || 0) + dHours);
                bEntry.baseEarnings = round2((bEntry.baseEarnings || 0) + dEarn);
              }
            }
          }
        }
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  const paidLeaveDaysCount = mhPaidLeaveDays + totalFixedPaidLeaveDaysCount;
  const paidLeaveHours = round2(mhPaidLeaveHours + totalFixedPaidLeaveHours);
  const paidLeaveEarnings = round2(mhPaidLeaveEarnings + totalFixedPaidLeaveEarnings);
  const unpaidLeaveDaysCount = mhUnpaidLeaveDays + totalUnpaidLeaveDaysCount;
  const actualWorkedHours = round2(totalHours);
  const actualWorkedEarnings = hasFixedSalaryBranch
    ? round2(Math.max(0, totalBaseEarnings - totalFixedPaidLeaveEarnings))
    : round2(totalBaseEarnings);
  totalHours = round2(totalHours + paidLeaveHours);
  totalBaseEarnings = round2(totalBaseEarnings + mhPaidLeaveEarnings);

  // Adjustments & unmapped approved requests
  const empAdjs = empAdjsPool.filter((a) => effectiveFilterFn(a.date || a.createdAt));
  const existingAdjReqIds = new Set(empAdjs.map((a) => a.requestId || a.id).filter(Boolean).map(String));

  const unmappedBonusReqs = empRequestsPool.filter((r) => {
    if (!r || r.isCancelled || r.status === 'cancelled' || r.status === 'rejected') return false;
    if (!(r.status === 'approved' || r.adminApproved === true)) return false;
    if (r.type !== 'bonus') return false;
    if (existingAdjReqIds.has(String(r.id)) || existingAdjReqIds.has(`adj_bonus_${r.id}`)) return false;
    return effectiveFilterFn(r.date || r.startDate || r.createdAt);
  });

  const unmappedPenaltyReqs = empRequestsPool.filter((r) => {
    if (!r || r.isCancelled || r.status === 'cancelled' || r.status === 'rejected' || r.objection?.status === 'approved') return false;
    if (!(r.status === 'approved' || r.adminApproved === true)) return false;
    const idStr = String(r.id || '');
    if (idStr.startsWith('req_late') || idStr.startsWith('late_inc_') || r.type === 'lateness' || r.type === 'late_penalty') return false;
    const isPen = r.type === 'penalty' || r.type === 'disciplinary_penalty' || r.subType === 'disciplinary_penalty' || r.type === 'violation' || r.type === 'deduction' || idStr.startsWith('disc_');
    if (!isPen) return false;
    if (existingAdjReqIds.has(idStr) || existingAdjReqIds.has(`adj_pen_${idStr}`) || existingAdjReqIds.has(`adj_disc_${idStr}`)) return false;
    return effectiveFilterFn(r.date || r.startDate || r.createdAt);
  });

  const totalBonus = round2(
    empAdjs.filter((a) => a.type === 'bonus' || a.type === 'مكافأة').reduce((s, a) => s + (parseFloat(a.amount) || 0), 0) +
    unmappedBonusReqs.reduce((s, r) => s + (resolveAdjustmentAmountServer({ reqObj: r, empObj: emp, orgSettings: normOrg }).amount || 0), 0)
  );

  const manualDeductionsList = [
    ...empAdjs.filter((a) => {
      const aId = String(a.id || '');
      if (aId.startsWith('adj_late_') || aId.startsWith('late_inc_') || a.source === 'late_penalty_engine') return false;
      if (a.reason && (a.reason.includes('تأخير') || a.reason.includes('تأخر'))) return false;
      return a.type === 'deduction' || a.type === 'penalty' || a.type === 'خصم' || a.type === 'shortage';
    }).map((a) => ({ id: a.id, date: a.date, type: a.type, amount: parseFloat(a.amount) || 0, reason: a.reason || a.notes || a.description || 'خصم إداري' })),
    ...unmappedPenaltyReqs.map((r) => ({
      id: r.id,
      date: normalizeDateStr(r.date || r.startDate || r.createdAt),
      type: r.type,
      amount: resolveAdjustmentAmountServer({ reqObj: r, empObj: emp, orgSettings: normOrg }).amount || 0,
      reason: r.reason || r.ruleTitle || r.details || 'جزاء إداري'
    }))
  ];
  const manualDeduction = round2(manualDeductionsList.reduce((s, x) => s + (x.amount || 0), 0));

  // Late penalties for monthly_hourly (when not fixed_salary)
  const shouldRunLegacyLate = !isVariableScheduleEmployeeServer(emp, null, safeSettings) && (hasMonthlyHourlyBranch || !hasFixedSalaryBranch);
  let legacyLateDeduction = 0;
  let legacyLateMinutes = 0;
  let legacyIncidents = [];
  if (shouldRunLegacyLate) {
    const mhPolicy = resolveEffectiveWagePolicyServer(emp, null, targetMonth);
    let mhHourlyRate = 0;
    if (mhPolicy.wageMode === 'monthly_hourly') {
      const primRates = calculateRatesAndSalariesServer({
        salaryInput: mhPolicy.salaryInput || 0,
        workHoursPerDay: mhPolicy.workHoursPerDay || 8,
        workDaysPerMonth: mhPolicy.workDaysPerMonth || 26,
        breakHours: mhPolicy.breakHours ?? 0
      });
      mhHourlyRate = primRates.hourlyRate || 0;
    } else {
      const firstMhBranch = Object.values(perBranch).find(
        (pb) => pb && pb.wageMode === 'monthly_hourly' && pb.hourlyRate > 0
      );
      if (firstMhBranch) {
        mhHourlyRate = firstMhBranch.hourlyRate;
      } else {
        const primRates = calculateRatesAndSalariesServer({
          salaryInput: emp.salary || 0,
          workHoursPerDay: emp.workHoursPerDay || emp.workHours || 8,
          workDaysPerMonth: emp.workDaysPerMonth || emp.workDays || 26,
          breakHours: emp.breakHours ?? emp.defaultBreakHours ?? 0
        });
        mhHourlyRate = primRates.hourlyRate || 0;
      }
    }
    const mhMinuteRate = mhHourlyRate / 60;
    const mhRes = evaluateTieredLatePenaltiesServer({
      emp,
      targetBranchId: null,
      cycleDateSet,
      allBranchShifts: empShiftsInPeriod.filter((s) => !fixedBranchObjs.some((fb) => s.branchId && isBranchMatch(s.branchId, fb))),
      allPermissions: empPerms.allPermissions,
      requestsPool: empRequestsPool,
      lateIncidentsPool: empLateIncidentsPool,
      settings: safeSettings,
      minuteRate: mhMinuteRate
    });
    legacyLateDeduction = mhRes.tieredLateDeduction;
    legacyLateMinutes = mhRes.tieredLateMinutes;
    legacyIncidents = mhRes.lateIncidentsList;
  }

  const lateIncidentsList = [...legacyIncidents, ...fixedLateIncidentsList].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const lateDeduction = hasFixedSalaryBranch ? round2(legacyLateDeduction + totalFixedLateDeduction) : legacyLateDeduction;
  const lateDeductionMinutes = hasFixedSalaryBranch ? (legacyLateMinutes + totalFixedLateDeductionMinutes) : legacyLateMinutes;

  // Loans via serverLoansEngine
  const loanCalculation = computeEmployeeLoanDeductionsForPeriod(empIdStr, targetMonth, { ...safeSettings, orgSettings: normOrg });
  const loanDeduction = round2(loanCalculation?.totalDeduction || 0);
  const loansBreakdown = loanCalculation?.items || [];
  const deferredLoansBreakdown = loanCalculation?.deferredItems || [];

  // Per-Branch Allowances Attribution (aligned with payrollSummaryEngine.js)
  const anyExplicitBranchAllowances = Array.isArray(emp.branchesDetails)
    && emp.branchesDetails.some((bd) => Boolean(bd?.allowances?.hasExplicitConfig || bd?.allowances));
  const eligibleShiftsForDaily = empShiftsInPeriod.filter((s) => !s.excludeDailyAllowance && hasCompletedShiftPunch(s));
  const attendedDaysSet = new Set();

  let managementAllowance = 0;
  let transportAllowance = 0;
  let extraAllowance = 0;
  let dailyAllowanceTotal = 0;
  let dailyAllowanceRate = 0;

  orderedBranches.forEach((b, bIdx) => {
    const bId = b.branchId || emp.branchId || 'main';
    const bObj = allBranchesList.find((br) => isBranchMatch(bId, br)) || { id: bId, branchId: bId, name: b.branchName || bId };
    const pb = perBranch[bId];
    const isEligibleContractBranch = !b.isRoaming && !(b.isSecondment && !b._isContractedBranch);
    const bAllow = isEligibleContractBranch
      ? resolveEmployeeAllowancesByBranchServer(emp, bId, bIdx)
      : normalizeBranchAllowancesHelperServer({}, null);

    const bMgmt = bAllow.managementAllowance || 0;
    const bTrans = bAllow.transportAllowance || 0;
    const bExtra = bAllow.extraAllowancesTotal || 0;
    const bDailyRate = round2(bAllow.dailyAllowanceRate || 0);
    const bSecondment = round2(parseFloat(b.secondmentAllowance) || 0);
    const bAttendedSet = new Set();

    eligibleShiftsForDaily.forEach((s) => {
      const ds = normalizeDateStr(s.date);
      if (!ds) return;
      const sBranchId = s.branchId || orderedBranches[0]?.branchId || emp.branchId;
      if (anyExplicitBranchAllowances) {
        if (isBranchMatch(sBranchId, bObj)) {
          bAttendedSet.add(ds);
          attendedDaysSet.add(ds);
        }
      } else if (bDailyRate > 0) {
        bAttendedSet.add(ds);
        attendedDaysSet.add(ds);
      } else if (isBranchMatch(sBranchId, bObj)) {
        attendedDaysSet.add(ds);
      }
    });

    const bAttendedDaysCount = bAttendedSet.size;
    const bDailyTotal = round2(bAttendedDaysCount * bDailyRate);

    if (pb) {
      pb.managementAllowance = round2(bMgmt);
      pb.transportAllowance = round2(bTrans);
      pb.extraAllowance = round2(bExtra);
      pb.extraAllowances = bAllow.extraAllowances || [];
      pb.dailyAllowanceRate = bDailyRate;
      pb.dailyAllowances = bAllow.dailyAllowances || [];
      pb.attendedDaysCount = bAttendedDaysCount;
      pb.dailyAllowanceTotal = bDailyTotal;
      pb.secondmentAllowance = bSecondment;
      pb.totalAllowances = round2(bMgmt + bTrans + bExtra + bDailyTotal + bSecondment);
      pb.branchTotalCost = round2((pb.baseEarnings || 0) + (pb.otEarnings || 0) + pb.totalAllowances);
    }

    managementAllowance = round2(managementAllowance + bMgmt);
    transportAllowance = round2(transportAllowance + bTrans);
    extraAllowance = round2(extraAllowance + bExtra);
    dailyAllowanceTotal = round2(dailyAllowanceTotal + bDailyTotal);
    dailyAllowanceRate = round2(dailyAllowanceRate + bDailyRate);
  });

  const totalSecondmentAllowance = round2(branches.reduce((acc, b) => acc + (parseFloat(b.secondmentAllowance) || 0), 0));
  const totalAllowances = round2(managementAllowance + transportAllowance + extraAllowance + dailyAllowanceTotal + totalSecondmentAllowance);

  const unpaidLeaveDeduction = round2(totalUnpaidLeaveDeduction);
  const totalDeduction = hasFixedSalaryBranch
    ? round2(manualDeduction + loanDeduction + totalAbsenceDeduction + unpaidLeaveDeduction + totalFixedHoursDeficitDeduction + lateDeduction)
    : round2(manualDeduction + loanDeduction + totalAbsenceDeduction + lateDeduction);

  const totalEarnings = round2(totalBaseEarnings + totalOvertimeEarnings);
  const netSalary = round2(totalEarnings + totalBonus + totalAllowances - totalDeduction);
  const perBranchValues = Object.values(perBranch);
  const fixedContractualMonthlySalary = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.contractualMonthlySalary || 0) : 0), 0)
  );
  const hourlyContractualMonthlySalary = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.contractualMonthlySalary || 0) : 0), 0)
  );
  const fixedBaseEarnings = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.baseEarnings || 0) : 0), 0)
  );
  const hourlyBaseEarnings = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.baseEarnings || 0) : 0), 0)
  );
  const fixedHours = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.hours || 0) : 0), 0)
  );
  const hourlyHours = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.hours || 0) : 0), 0)
  );
  const contractualMonthlySalary = round2(perBranchValues.reduce((acc, b) => acc + (b.contractualMonthlySalary || 0), 0));
  const summaryWageMode = hasFixedSalaryBranch && hasMonthlyHourlyBranch
    ? 'mixed'
    : (hasFixedSalaryBranch ? 'fixed_salary' : 'monthly_hourly');

  const rate = branches.length === 1 ? (branchRateInfo.rate || 0) : (actualWorkedHours > 0 ? round2(totalBaseEarnings / actualWorkedHours) : (branchRateInfo.rate || 0));
  const dailyRate = branchRateInfo.dailyRate || round2(rate * (parseFloat(emp.workHoursPerDay || emp.workHours) || 8));
  const deficitMessage = totalFixedHoursDeficitDaysCount > 0 ? FIXED_HOURS_DEFICIT_REJECTION_REASON : null;

  // Build authoritativeTimeline
  const shiftsByDate = new Map();
  const dedupedAllShifts = deduplicateShiftClusters(
    empShiftsPool.filter((s) => !isShiftCancelledOrRejected(s, { keepRejectedPhoto: true }) && effectiveFilterFn(s.date)),
    { windowMinutes: 60, groupByBranch: true }
  );
  for (const s of dedupedAllShifts) {
    const d = normalizeDateStr(s.date);
    if (!shiftsByDate.has(d)) shiftsByDate.set(d, []);
    shiftsByDate.get(d).push(s);
  }

  const hireDate = normalizeDateStr(emp.hireDate || emp.hiring_date || emp.contractStartDate);
  const termDate = normalizeDateStr(emp.terminationDate || emp.resignationDate);
  const isFlexEmp = isVariableScheduleEmployeeServer(emp, null, safeSettings);
  const timelineRows = [];
  const stats = {
    wageMode: summaryWageMode,
    fixedLogicType: hasFixedSalaryBranch ? firstFixedLogicType : null,
    totalDays: cycleDates.length,
    workedShiftsCount: 0,
    restDaysCount: 0,
    restDaysWorkCount: 0,
    noShiftDaysCount: 0,
    leavesCount: 0,
    unpaidLeavesCount: 0,
    paidLeavesCount: 0,
    absenceDaysCount: 0,
    pendingDaysCount: 0,
    totalRegularHours: 0,
    totalOvertimeHours: 0,
    totalPayableHours: 0,
    accomplishedWorkDaysCount: totalAccomplishedWorkDaysCount,
    baseEarnings: totalBaseEarnings,
    absenceDeduction: totalAbsenceDeduction,
    unpaidLeaveDeduction,
    hoursDeficitDaysCount: totalFixedHoursDeficitDaysCount,
    fixedHoursDeficitDeduction: round2(totalFixedHoursDeficitDeduction),
    pendingHoursApprovalDaysCount: totalFixedPendingHoursApprovalDaysCount,
    fixedStrictLateMinutes: totalFixedStrictLateMinutes,
    fixedStrictEarlyMinutes: totalFixedStrictEarlyMinutes,
    fixedStrictTimeDeduction: round2(totalFixedStrictTimeDeduction),
    tieredLateDeduction: round2(totalTieredLateDeduction),
    lateDeduction
  };

  cycleDates.forEach((dateStr, idx) => {
    const seq = idx + 1;
    const dayName = arabicWeekday(dateStr);
    const daySched = getEmployeeDayScheduleServer(emp, dateStr, safeSettings, null);
    const dayShifts = shiftsByDate.get(dateStr);
    const dayLeave = leavesByDateTimeline.get(dateStr);
    const dayFixedRow = fixedDailyBreakdown[dateStr] || null;
    const hasRoster = hasApprovedRosterForEmp(emp, dateStr, safeSettings, null);

    let isScheduledOff = dayFixedRow ? Boolean(dayFixedRow.isScheduledOff) : Boolean(daySched && isOffDayItem(daySched) && !daySched.isPreHire);
    let isScheduledNoShift = dayFixedRow ? Boolean(dayFixedRow.isNoShift) : Boolean((daySched && isNoShiftDayItem(daySched)) || (!daySched && !isFlexEmp && !hasRoster));

    if (dayShifts && dayShifts.length > 0) {
      dayShifts.forEach((s, shiftIdx) => {
        const isRejPhoto = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo');
        const m = calculateShiftMetricsServer(s, emp, safeSettings, empPerms.byDate);
        const bId = s.branchId || primaryBranchId;
        const shiftBranchSched = s.branchId ? (getEmployeeDayScheduleServer(emp, dateStr, safeSettings, s.branchId) || daySched) : daySched;
        const shiftFixedCycle = fixedCycleByBranchId.get(String(bId)) || (!hasMonthlyHourlyBranch ? primaryFixedCycle : null);
        const shiftFixedRow = shiftFixedCycle?.dailyBreakdownByDate?.[dateStr] || null;
        const shiftIsRestDay = Boolean(
          shiftFixedRow
            ? shiftFixedRow.isScheduledOff
            : (shiftBranchSched ? (!shiftBranchSched.isPreHire && !isNoShiftDayItem(shiftBranchSched) && (isOffDayItem(shiftBranchSched) || shiftBranchSched.isRestInTargetBranch === true)) : isScheduledOff)
        );
        const isLogic1 = shiftFixedCycle?.logicType === 'fixed_full';
        const effH = isRejPhoto ? 0 : round2(m.regularHours + m.permissionHours);
        let otH = isLogic1 ? 0 : m.overtimeHours;
        let isOtApp = isLogic1 ? false : m.isOvertimeApproved;
        if (!isLogic1 && shiftFixedRow && dayShifts.length === 1 && otH === 0 && (shiftFixedRow.approvedOtHours > 0 || shiftFixedRow.pendingOtHours > 0)) {
          if (shiftFixedRow.approvedOtHours > 0) {
            otH = shiftFixedRow.approvedOtHours;
            isOtApp = true;
          } else {
            otH = shiftFixedRow.pendingOtHours;
            isOtApp = false;
          }
        }
        const totalShiftH = isRejPhoto ? 0 : (isLogic1 ? effH : (isOtApp ? round2(effH + otH) : effH));
        const bEntry = perBranch[bId] || branchRateInfo;
        const sRate = shiftFixedCycle ? shiftFixedCycle.hourlyRate : (bEntry.hourlyRate || rate);
        const dailyEarned = shiftFixedCycle && shiftIdx === 0 && !isRejPhoto ? (shiftFixedRow?.earnedBase ?? shiftFixedCycle.dailyRate ?? 0) : 0;
        const otEarn = (!isRejPhoto && isOtApp && !isLogic1) ? round2(otH * sRate) : 0;
        const shiftEarn = shiftFixedCycle ? round2(dailyEarned + otEarn) : round2(totalShiftH * sRate);

        stats.workedShiftsCount += 1;
        if (shiftIsRestDay) stats.restDaysWorkCount += 1;
        stats.totalRegularHours = round2(stats.totalRegularHours + effH);
        if (isOtApp && !isLogic1) stats.totalOvertimeHours = round2(stats.totalOvertimeHours + otH);
        stats.totalPayableHours = round2(stats.totalPayableHours + totalShiftH);

        let statusLabel = shiftIsRestDay ? 'وردية في يوم راحة أسبوعية' : 'وردية عمل عادية';
        let financialStatus = isRejPhoto ? '0.00 ج.م (رفض الصورة)' : `+${fmt(shiftEarn)} ج.م`;
        let reasonText = s.notes || s.details || '';
        const fixedMeta = shiftFixedCycle
          ? {
              wageMode: 'fixed_salary',
              fixedLogicType: shiftFixedCycle.logicType,
              earnedBase: shiftIdx === 0 ? dailyEarned : 0,
              requiredHours: shiftFixedRow?.requiredHours || 0,
              actualWorkedHours: shiftFixedRow?.actualWorkedHours ?? effH,
              hoursDeficitStatus: shiftFixedRow?.hoursDeficitStatus || 'none',
              hoursDeficitReason: shiftFixedRow?.hoursDeficitReason || null,
              hoursDeficitDeduction: shiftIdx === 0 ? (shiftFixedRow?.hoursDeficitDeduction || 0) : 0,
              strictLateMinutes: shiftIdx === 0 ? (shiftFixedRow?.strictLateMinutes || 0) : 0,
              strictEarlyMinutes: shiftIdx === 0 ? (shiftFixedRow?.strictEarlyMinutes || 0) : 0,
              strictTimeDeduction: shiftIdx === 0 ? (shiftFixedRow?.strictTimeDeduction || 0) : 0,
              tieredLateDeduction: shiftIdx === 0 ? (shiftFixedRow?.tieredLateDeduction || 0) : 0,
              tieredLateMinutes: shiftIdx === 0 ? (shiftFixedRow?.tieredLateMinutes || 0) : 0,
              permissionStatus: shiftFixedRow?.permissionStatus || 'none',
              dailyDeduction: shiftIdx === 0 ? (shiftFixedRow?.totalDayDeduction || 0) : 0
            }
          : {};

        if (shiftFixedCycle?.logicType === 'fixed_punch_day' && shiftIdx === 0 && shiftFixedRow) {
          if (shiftFixedRow.hoursDeficitStatus === 'rejected') {
            statusLabel = `⚠️ ${FIXED_HOURS_DEFICIT_REJECTION_REASON}`;
            financialStatus = `-${fmt(shiftFixedRow.hoursDeficitDeduction)} ج.م — ${FIXED_HOURS_DEFICIT_REJECTION_REASON}`;
            reasonText = FIXED_HOURS_DEFICIT_REJECTION_REASON;
          } else if (shiftFixedRow.hoursDeficitStatus === 'pending') {
            statusLabel = `⏳ ${shiftFixedRow.hoursDeficitReason}`;
            financialStatus = `موقوف مؤقتاً (-${fmt(shiftFixedRow.hoursDeficitDeduction)} ج.م) — ${shiftFixedRow.hoursDeficitReason}`;
            reasonText = shiftFixedRow.hoursDeficitReason;
          }
        }

        timelineRows.push({
          id: `shift_${s.id || dateStr}_${shiftIdx}`,
          seq,
          date: dateStr,
          dayName,
          type: 'shift',
          isRestDayWork: shiftIsRestDay,
          branchId: bId,
          branchName: s.branchName || bEntry.branchName || '',
          timeIn: s.timeIn || '—',
          timeOut: s.timeOut || '—',
          breakHours: m.breakHours,
          regularHours: effH,
          overtimeHours: otH,
          isOtApproved: isOtApp,
          totalHours: totalShiftH,
          earnings: isRejPhoto ? 0 : shiftEarn,
          typeLabel: statusLabel,
          statusLabel,
          financialStatus,
          reason: reasonText,
          ...fixedMeta
        });
      });
      return;
    }

    if (dayFixedRow?.status === 'out_of_contract' || (termDate && dateStr > termDate && (!hireDate || dateStr >= hireDate))) {
      timelineRows.push({
        id: `out_of_contract_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'out_of_contract',
        wageMode: summaryWageMode,
        timeIn: '—',
        timeOut: '—',
        regularHours: 0,
        overtimeHours: 0,
        totalHours: 0,
        earnings: 0,
        statusLabel: 'خارج الخدمة (بعد تاريخ انتهاء التعاقد)'
      });
      return;
    }

    if (dayLeave) {
      const leaveBranchObj = dayLeave.branchId && dayLeave.branchId !== 'all' ? { id: dayLeave.branchId, name: dayLeave.branchName } : null;
      const isExplicitAllLeave = Boolean(
        !dayLeave.isSingleBranchOnly &&
        dayLeave.leaveScope !== 'branch_only' &&
        (!dayLeave.branchId || dayLeave.branchId === 'all' || dayLeave.leaveScope === 'all_branches')
      );
      let leaveFixedCycle = null;
      if (isExplicitAllLeave) {
        leaveFixedCycle = primaryFixedCycle;
      } else if (leaveBranchObj) {
        for (const [fBId, fRes] of fixedCycleByBranchId.entries()) {
          if (isBranchMatch(fBId, leaveBranchObj)) {
            leaveFixedCycle = fRes;
            break;
          }
        }
      }
      const leaveFixedRow = leaveFixedCycle?.dailyBreakdownByDate?.[dateStr] || null;
      const isFixedFullIgnoreLeaves = Boolean(
        leaveFixedCycle?.logicType === 'fixed_full' && leaveFixedCycle?.countLeavesInFixedFull === false
      );
      const isUnpaidRaw = Boolean(dayLeave.isUnpaid);
      const isUnpaidEff = isFixedFullIgnoreLeaves ? false : isUnpaidRaw;
      stats.leavesCount += 1;
      if (isUnpaidEff) stats.unpaidLeavesCount += 1;
      else stats.paidLeavesCount += 1;
      timelineRows.push({
        id: `leave_${dayLeave.id || dateStr}_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'leave',
        branchId: dayLeave.branchId || null,
        branchName: dayLeave.branchName || null,
        isUnpaid: isUnpaidEff,
        timeIn: '—',
        timeOut: '—',
        regularHours: isUnpaidEff ? 0 : (parseFloat(emp.workHoursPerDay) || 8),
        overtimeHours: 0,
        totalHours: isUnpaidEff ? 0 : (parseFloat(emp.workHoursPerDay) || 8),
        earnings: isUnpaidEff ? 0 : (leaveFixedRow?.earnedBase ?? dailyRate),
        unpaidLeaveDeduction: isUnpaidEff ? (leaveFixedRow?.unpaidLeaveDeduction || 0) : 0,
        statusLabel: (isUnpaidRaw && isFixedFullIgnoreLeaves)
          ? 'إجازة (المنطق 1: صرف كامل بدون خصم)'
          : (isUnpaidEff ? 'إجازة بدون أجر' : 'إجازة معتمدة')
      });
      return;
    }

    const effDayHireDate = daySched?.branchId ? resolveEffectiveBranchHireDateServer(emp, daySched.branchId) : hireDate;
    const isGenuinePreHire = Boolean(
      (effDayHireDate && dateStr < effDayHireDate) ||
      (!effDayHireDate && daySched?.isPreHire)
    );
    if (isGenuinePreHire && dayFixedRow?.status !== 'full_salary_day') {
      timelineRows.push({ id: `prehire_${dateStr}`, seq, date: dateStr, dayName, type: 'pre_hire', timeIn: '—', timeOut: '—', regularHours: 0, overtimeHours: 0, totalHours: 0, earnings: 0, statusLabel: 'خارج العمل (قبل التعيين)' });
      return;
    }
    if (primaryFixedCycle?.logicType === 'fixed_full' && dayFixedRow?.status === 'full_salary_day') {
      const isRestWithinLogic1 = Boolean(isScheduledOff || dayFixedRow?.isScheduledOff);
      timelineRows.push({
        id: `fixed_full_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'full_salary_day',
        wageMode: 'fixed_salary',
        fixedLogicType: 'fixed_full',
        timeIn: '—',
        timeOut: '—',
        regularHours: 0,
        overtimeHours: 0,
        totalHours: 0,
        earnings: dayFixedRow.earnedBase,
        earnedBase: dayFixedRow.earnedBase,
        statusLabel: isRestWithinLogic1
          ? '✅ راحة مدفوعة (المنطق 1: راتب كامل ثابت)'
          : '✅ يوم محسوب بالراتب الثابت الكامل'
      });
      return;
    }
    if (isScheduledOff) {
      stats.restDaysCount += 1;
      timelineRows.push({ id: `rest_${dateStr}`, seq, date: dateStr, dayName, type: 'rest', timeIn: '—', timeOut: '—', regularHours: 0, overtimeHours: 0, totalHours: 0, earnings: 0, statusLabel: 'راحة أسبوعية مجدولة' });
      return;
    }
    if (isScheduledNoShift) {
      stats.noShiftDaysCount += 1;
      timelineRows.push({ id: `no_shift_${dateStr}`, seq, date: dateStr, dayName, type: 'no_shift', timeIn: '—', timeOut: '—', regularHours: 0, overtimeHours: 0, totalHours: 0, earnings: 0, statusLabel: '⏸️ ليس له وردية' });
      return;
    }
    if (dateStr < today || (primaryFixedCycle?.logicType === 'fixed_full' && dateStr <= today)) {
      stats.absenceDaysCount += 1;
      timelineRows.push({
        id: `abs_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'absence',
        timeIn: '—',
        timeOut: '—',
        regularHours: 0,
        overtimeHours: 0,
        totalHours: 0,
        earnings: 0,
        absenceDeduction: dayFixedRow?.absenceDeduction || 0,
        statusLabel: '🚫 غياب بدون إذن رسمي'
      });
      return;
    }

    stats.pendingDaysCount += 1;
    timelineRows.push({
      id: `pending_${dateStr}`,
      seq,
      date: dateStr,
      dayName,
      type: 'pending',
      timeIn: '—',
      timeOut: '—',
      regularHours: 0,
      overtimeHours: 0,
      totalHours: 0,
      earnings: 0,
      statusLabel: dateStr === today ? '⏳ اليوم الحالي بالدورة' : '⏳ يوم قادم في دورة الرواتب'
    });
  });

  const totalPaidWorkDaysCount = Object.values(perBranch).reduce(
    (acc, pb) => acc + (pb?.wageMode === 'fixed_salary' ? (pb.paidWorkDaysCount ?? pb.accomplishedWorkDaysCount ?? 0) : 0),
    0
  );

  const authoritativePayrollSummary = {
    month: targetMonth,
    cycleRange,
    wageMode: summaryWageMode,
    fixedLogicType: hasFixedSalaryBranch ? firstFixedLogicType : null,
    enableLatePenaltyPolicy: hasFixedSalaryBranch ? anyFixedLatePolicyEnabled : false,
    accomplishedWorkDaysCount: hasFixedSalaryBranch ? totalAccomplishedWorkDaysCount : 0,
    paidWorkDaysCount: hasFixedSalaryBranch ? totalPaidWorkDaysCount : 0,
    cycleTotalDaysCount: cycleDates.length || 30,
    completedCycle: hasFixedSalaryBranch ? allFixedCompleted : false,
    hours: totalHours,
    totalHours: round2(totalHours + totalApprovedOvertimeHours),
    regularHours: totalHours,
    actualWorkedHours,
    actualWorkedEarnings,
    paidLeaveDaysCount,
    paidLeaveHours,
    paidLeaveEarnings,
    approvedOvertimeHours: totalApprovedOvertimeHours,
    pendingOvertimeHours: totalPendingOvertimeHours,
    overtimeHours: totalApprovedOvertimeHours,
    overtimeEarnings: totalOvertimeEarnings,
    dailyRate,
    rate,
    hourlyRate: rate,
    monthlySalary: contractualMonthlySalary,
    contractualMonthlySalary,
    fixedContractualMonthlySalary,
    hourlyContractualMonthlySalary,
    fixedBaseEarnings,
    hourlyBaseEarnings,
    fixedHours,
    hourlyHours,
    salary: contractualMonthlySalary,
    baseEarnings: totalBaseEarnings,
    totalEarnings,
    totalBonus,
    totalAllowances,
    secondmentAllowance: totalSecondmentAllowance,
    managementAllowance,
    transportAllowance,
    extraAllowance,
    dailyAllowanceAmount: dailyAllowanceRate,
    attendedDaysCount: attendedDaysSet.size,
    dailyAllowanceTotal,
    totalDeduction,
    lateDeduction,
    lateDeductionMinutes,
    lateIncidentsCount: lateIncidentsList.length,
    lateIncidentsList,
    manualDeduction,
    manualDeductionsList,
    loanDeduction,
    loansDeduction: loanDeduction,
    loansBreakdown,
    deferredLoansBreakdown,
    absenceDeduction: totalAbsenceDeduction,
    absenceDaysCount: totalAbsenceDaysCount,
    noShiftDaysCount: hasFixedSalaryBranch ? totalFixedNoShiftDaysCount : stats.noShiftDaysCount,
    unpaidLeaveDaysCount,
    unpaidLeaveDeduction,
    hoursDeficitDaysCount: totalFixedHoursDeficitDaysCount,
    fixedHoursDeficitDeduction: round2(totalFixedHoursDeficitDeduction),
    pendingHoursApprovalDaysCount: totalFixedPendingHoursApprovalDaysCount,
    fixedStrictLateMinutes: totalFixedStrictLateMinutes,
    fixedStrictEarlyMinutes: totalFixedStrictEarlyMinutes,
    fixedStrictTimeDeduction: round2(totalFixedStrictTimeDeduction),
    tieredLateDeduction: round2(totalTieredLateDeduction),
    deficitMessage,
    fixedDailyBreakdown,
    netSalary,
    perBranch
  };

  return {
    month: targetMonth,
    cycleRange,
    authoritativePayrollSummary,
    authoritativeTimeline: {
      rows: timelineRows,
      stats,
      cycleDates,
      cycleRange
    }
  };
}
