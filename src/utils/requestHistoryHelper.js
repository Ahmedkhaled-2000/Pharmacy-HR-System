/**
 * requestHistoryHelper.js
 * Shared pure helpers for:
 * 1. Unified leave type catalog & metadata
 * 2. Employee cycle permissions history & KPI stats (deduplicated across arrays)
 * 3. Employee cycle leaves history, overlap detection & KPI stats (deduplicated across arrays)
 * 4. Live financial impact preview for permission paid/unpaid toggle
 */

import { calculateInclusiveLeaveDays } from './universalCalculationKernel.js';
import { getCycleDateRange, getPayrollMonthForDate, isDateInCycleRange } from './periodEngine.js';
import { calculateEmployeeLeaveStats, arabicWeekday } from './formatters.js';
import { normalizeRequestIdCore } from './requestsSelector.js';
import { getAuthoritativeEmployeeRates } from './unifiedPayrollEngine.js';
import { getDecisionRevision, getDecisionTimestampMs } from './penaltyDecisionHelpers.js';
import {
  computeAdjustmentMonetaryBreakdown,
  formatAdjustmentDisplayForRole,
  normalizeAdjustmentKind,
  normalizeAdjustmentUnitType,
  resolveAdjustmentUnitValue,
  isPlainAdjustmentRequest
} from './adjustmentCalculationEngine.js';

export const LEAVE_TYPE_CATALOG = [
  {
    key: 'annual',
    label: 'إجازة سنوية اعتيادية',
    shortLabel: 'سنوية',
    icon: '🏖️',
    isUnpaid: false,
    deductsFrom: 'annual',
    badgeBg: '#dcfce7',
    badgeText: '#15803d',
    badgeBorder: '#86efac',
    impactNote: 'مدفوعة الأجر (تُخصم من رصيد الإجازات السنوي)'
  },
  {
    key: 'casual',
    label: 'إجازة عارضة',
    shortLabel: 'عارضة',
    icon: '🌴',
    isUnpaid: false,
    deductsFrom: 'annual',
    badgeBg: '#e0f2fe',
    badgeText: '#0369a1',
    badgeBorder: '#bae6fd',
    impactNote: 'مدفوعة الأجر (تُخصم من رصيد الإجازات السنوي)'
  },
  {
    key: 'sick',
    label: 'إجازة مرضية',
    shortLabel: 'مرضية',
    icon: '🏥',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#fee2e2',
    badgeText: '#b91c1c',
    badgeBorder: '#fecaca',
    impactNote: 'مدفوعة الأجر (إجازة مرضية بدون خصم من الرصيد السنوي)'
  },
  {
    key: 'unpaid',
    label: 'إجازة بدون أجر',
    shortLabel: 'بدون أجر',
    icon: '💸',
    isUnpaid: true,
    deductsFrom: 'salary',
    badgeBg: '#fef3c7',
    badgeText: '#b45309',
    badgeBorder: '#fcd34d',
    impactNote: 'غير مدفوعة الأجر (تؤثر على أيام الاستحقاق بالراتب)'
  },
  {
    key: 'comp_off',
    label: 'إجازة بدل راحة (Comp-Off)',
    shortLabel: 'بدل راحة',
    icon: '🛋️',
    isUnpaid: false,
    deductsFrom: 'comp_off',
    badgeBg: '#f3e8ff',
    badgeText: '#7e22ce',
    badgeBorder: '#d8b4fe',
    impactNote: 'مدفوعة الأجر (تُخصم من رصيد بدل الراحة المتاح للموظف)'
  },
  {
    key: 'official',
    label: 'إجازة رسمية / مأمورية',
    shortLabel: 'رسمية',
    icon: '🏛️',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#d1fae5',
    badgeText: '#065f46',
    badgeBorder: '#6ee7b7',
    impactNote: 'مدفوعة الأجر بالكامل (مناسبة / عطلة رسمية)'
  },
  {
    key: 'marriage',
    label: 'إجازة زواج',
    shortLabel: 'زواج',
    icon: '💍',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#ede9fe',
    badgeText: '#6d28d9',
    badgeBorder: '#c4b5fd',
    impactNote: 'مدفوعة الأجر بالكامل'
  },
  {
    key: 'maternity',
    label: 'إجازة وضع ورعاية طفل',
    shortLabel: 'وضع',
    icon: '👶',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#fce7f3',
    badgeText: '#be185d',
    badgeBorder: '#fbcfe8',
    impactNote: 'مدفوعة الأجر بالكامل'
  },
  {
    key: 'bereavement',
    label: 'إجازة وفاة / حداد',
    shortLabel: 'وفاة',
    icon: '🖤',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#f1f5f9',
    badgeText: '#334155',
    badgeBorder: '#cbd5e1',
    impactNote: 'مدفوعة الأجر بالكامل'
  },
  {
    key: 'paternity',
    label: 'إجازة رعاية طفل / أبوة',
    shortLabel: 'أبوة',
    icon: '👨‍👧',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#e0e7ff',
    badgeText: '#3730a3',
    badgeBorder: '#c7d2fe',
    impactNote: 'مدفوعة الأجر بالكامل'
  },
  {
    key: 'weekly_rest',
    label: 'راحة أسبوعية',
    shortLabel: 'راحة أسبوعية',
    icon: '🛋️',
    isUnpaid: false,
    deductsFrom: 'none',
    badgeBg: '#e0f2fe',
    badgeText: '#0369a1',
    badgeBorder: '#bae6fd',
    impactNote: 'راحة أسبوعية بدون خصم'
  }
];

export function normalizeLeaveTypeKey(reqOrKey) {
  if (!reqOrKey) return 'annual';
  const raw = typeof reqOrKey === 'string'
    ? reqOrKey
    : String(reqOrKey.leaveType || reqOrKey.type || '').trim();
  const clean = raw.trim().toLowerCase();
  if (clean === 'annual' || clean === 'annual_leave' || clean === 'leave' || clean === 'leave_request') return 'annual';
  if (clean === 'casual' || clean === 'casual_leave') return 'casual';
  if (clean === 'sick' || clean === 'sick_leave') return 'sick';
  if (clean === 'unpaid' || clean === 'unpaid_leave') return 'unpaid';
  if (clean === 'comp_off' || clean === 'leave_comp_off') return 'comp_off';
  if (clean === 'official' || clean.includes('رسمي')) return 'official';
  if (clean === 'marriage') return 'marriage';
  if (clean === 'maternity') return 'maternity';
  if (clean === 'bereavement') return 'bereavement';
  if (clean === 'paternity') return 'paternity';
  if (clean === 'weekly_rest') return 'weekly_rest';
  return 'annual';
}

export function resolveLeaveTypeInfo(reqOrKey) {
  const key = normalizeLeaveTypeKey(reqOrKey);
  return LEAVE_TYPE_CATALOG.find((t) => t.key === key) || LEAVE_TYPE_CATALOG[0];
}

function buildEmployeeMatchers(req, employee) {
  const empIdSet = new Set(
    [req?.employeeId, req?.empId, req?.employeeCode, employee?.id, employee?.code]
      .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
      .map((v) => String(v).trim())
  );
  return (item) => {
    if (!item || typeof item !== 'object') return false;
    const iId = item.employeeId !== undefined && item.employeeId !== null ? String(item.employeeId).trim() : '';
    const iEmpId = item.empId !== undefined && item.empId !== null ? String(item.empId).trim() : '';
    const iCode = item.employeeCode !== undefined && item.employeeCode !== null ? String(item.employeeCode).trim() : '';
    return Boolean((iId && empIdSet.has(iId)) || (iEmpId && empIdSet.has(iEmpId)) || (iCode && empIdSet.has(iCode)));
  };
}

function resolvePermDurationHours(perm) {
  if (!perm) return 0;
  let hrs = parseFloat(perm.hours);
  if (!isNaN(hrs) && hrs > 0) return Math.round(hrs * 100) / 100;
  if (perm.durationMinutes) {
    return Math.round((parseFloat(perm.durationMinutes) / 60) * 100) / 100;
  }
  const st = perm.startTime || perm.fromTime;
  const et = perm.endTime || perm.toTime;
  if (st && et) {
    const [h1, m1] = String(st).split(':').map(Number);
    const [h2, m2] = String(et).split(':').map(Number);
    if (!isNaN(h1) && !isNaN(h2)) {
      let diff = (h2 * 60 + (m2 || 0)) - (h1 * 60 + (m1 || 0));
      if (diff < 0) diff += 24 * 60;
      return Math.round((diff / 60) * 100) / 100;
    }
  }
  return 0;
}

function pickHigherAuthorityRecord(prev, cur) {
  if (!prev) return cur;
  const pRev = getDecisionRevision(prev);
  const cRev = getDecisionRevision(cur);
  if (cRev !== pRev) {
    return cRev > pRev ? { ...prev, ...cur } : { ...cur, ...prev };
  }
  const pTime = getDecisionTimestampMs(prev);
  const cTime = getDecisionTimestampMs(cur);
  if (cTime !== pTime) {
    return cTime > pTime ? { ...prev, ...cur } : { ...cur, ...prev };
  }
  if (cur.isCancelled && !prev.isCancelled) return { ...prev, ...cur };
  return { ...prev, ...cur };
}

function resolveStatusMeta(item) {
  const st = String(item?.status || '').trim().toLowerCase();
  if (item?.isCancelled || st === 'cancelled' || st === 'waived') {
    return { key: 'cancelled', label: '🚫 ملغى', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' };
  }
  if (item?.isRejected || st === 'rejected') {
    return { key: 'rejected', label: '❌ مرفوض', bg: '#fee2e2', color: '#b91c1c', border: '#fecaca' };
  }
  if (st === 'approved' || item?.adminApproved === true) {
    return { key: 'approved', label: '🟢 معتمد', bg: '#dcfce7', color: '#15803d', border: '#86efac' };
  }
  if (st === 'pending_admin' || item?.branchApproved) {
    return { key: 'pending_admin', label: '🟡 بانتظار الإدارة', bg: '#fef3c7', color: '#b45309', border: '#fde68a' };
  }
  return { key: 'pending', label: '⏳ معلق', bg: '#fff7ed', color: '#c2410c', border: '#fed7aa' };
}

/**
 * Computes deduplicated permissions for the employee during the payroll cycle
 * of the previewed permission request.
 */
export function getEmployeeCyclePermissionsHistory({ state, req, employee = null }) {
  const empty = {
    cycleMonth: '',
    cycleRange: null,
    allInCycle: [],
    previousInCycle: [],
    summary: {
      totalInCycle: 0,
      previousCount: 0,
      approvedCount: 0,
      pendingCount: 0,
      exceptionalCount: 0,
      paidHours: 0,
      unpaidHours: 0,
      maxPermissionsPerMonth: 2,
      maxHoursPerPermission: 2,
      isOverQuota: false
    }
  };
  if (!state || !req) return empty;

  const permPolicy = state.permissionPolicy || state.orgSettings?.permissionPolicy || {};
  const effectiveCycleSettings = {
    ...(state.orgSettings || {}),
    payrollPayoutStartDay: parseInt(permPolicy.cycleStartDay, 10) || state.orgSettings?.payrollPayoutStartDay || 21,
    payrollPayoutEndDay: parseInt(permPolicy.cycleEndDay, 10) || state.orgSettings?.payrollPayoutEndDay || 20
  };

  const reqDate = String(
    req.date || req.startDate || req.reqDate || req.effectiveDate || (req.createdAt ? req.createdAt.slice(0, 10) : '')
  ).slice(0, 10);
  if (!reqDate) return empty;

  const cycleMonth = getPayrollMonthForDate(reqDate, effectiveCycleSettings);
  const cycleRange = getCycleDateRange(cycleMonth, effectiveCycleSettings);
  const isSameEmployee = buildEmployeeMatchers(req, employee);

  const isPermRecord = (r) => {
    if (!r || typeof r !== 'object') return false;
    const t = String(r.type || r.requestType || '').trim().toLowerCase();
    return Boolean(
      t === 'permission' ||
      t === 'permission_request' ||
      t === 'إذن' ||
      t === 'اذن' ||
      t === 'late_permission' ||
      t === 'early_permission' ||
      t === 'early_leave' ||
      r.permType
    );
  };

  const deletedSet = new Set((state._deletedIds || []).map(String));
  const combined = [
    ...(state.requests || []),
    ...(state.permissionRequests || []),
    ...(state.permissions || [])
  ];

  const dedup = new Map();
  for (const item of combined) {
    if (!isPermRecord(item)) continue;
    if (!isSameEmployee(item)) continue;
    if (item.id && deletedSet.has(String(item.id))) continue;
    const coreId = item.id ? normalizeRequestIdCore(String(item.id)) : '';
    const dStr = String(
      item.date || item.startDate || item.reqDate || item.effectiveDate || (item.createdAt ? item.createdAt.slice(0, 10) : '')
    ).slice(0, 10);
    if (!dStr || !isDateInCycleRange(dStr, cycleRange)) continue;

    const mapKey = coreId || `${dStr}_${item.startTime || ''}_${item.endTime || ''}`;
    dedup.set(mapKey, pickHigherAuthorityRecord(dedup.get(mapKey), item));
  }

  const currentCoreId = req.id ? normalizeRequestIdCore(String(req.id)) : '';
  const allInCycle = Array.from(dedup.values())
    .map((p) => {
      const pDate = String(p.date || p.startDate || p.reqDate || p.effectiveDate || (p.createdAt ? p.createdAt.slice(0, 10) : '')).slice(0, 10);
      const pCore = p.id ? normalizeRequestIdCore(String(p.id)) : '';
      const isCurrent = Boolean((req.id && String(p.id) === String(req.id)) || (currentCoreId && pCore === currentCoreId));
      const hours = resolvePermDurationHours(p);
      const isUnpaid = Boolean(p.compensationType === 'unpaid' || p.isUnpaid === true || p.isUnpaidPermission === true);
      const statusMeta = resolveStatusMeta(p);
      return {
        ...p,
        resolvedDate: pDate,
        weekdayLabel: arabicWeekday(pDate),
        resolvedHours: hours,
        compensationMode: isUnpaid ? 'unpaid' : 'paid',
        isUnpaid,
        isCurrent,
        statusMeta
      };
    })
    .sort((a, b) => String(b.resolvedDate || '').localeCompare(String(a.resolvedDate || '')) || getDecisionTimestampMs(b) - getDecisionTimestampMs(a));

  const previousInCycle = allInCycle.filter((p) => !p.isCurrent);
  const activePerms = allInCycle.filter((p) => p.statusMeta.key !== 'cancelled' && p.statusMeta.key !== 'rejected');
  const prevActivePerms = previousInCycle.filter((p) => p.statusMeta.key !== 'cancelled' && p.statusMeta.key !== 'rejected');
  const approvedPerms = allInCycle.filter((p) => p.statusMeta.key === 'approved');

  const maxPerMonth = parseInt(permPolicy.maxPermissionsPerMonth, 10) || 2;
  const maxHoursPerPerm = parseFloat(permPolicy.maxHoursPerPermission) || 2;

  const paidHours = Math.round(approvedPerms.filter((p) => !p.isUnpaid).reduce((s, p) => s + (p.resolvedHours || 0), 0) * 100) / 100;
  const unpaidHours = Math.round(approvedPerms.filter((p) => p.isUnpaid).reduce((s, p) => s + (p.resolvedHours || 0), 0) * 100) / 100;
  const normalActiveCount = activePerms.filter((p) => !p.isExceptional).length;

  return {
    cycleMonth,
    cycleRange,
    allInCycle,
    previousInCycle,
    summary: {
      totalInCycle: activePerms.length,
      previousCount: prevActivePerms.length,
      approvedCount: approvedPerms.length,
      pendingCount: activePerms.filter((p) => p.statusMeta.key === 'pending' || p.statusMeta.key === 'pending_admin').length,
      exceptionalCount: activePerms.filter((p) => p.isExceptional).length,
      normalActiveCount,
      paidHours,
      unpaidHours,
      maxPermissionsPerMonth: maxPerMonth,
      maxHoursPerPermission: maxHoursPerPerm,
      isOverQuota: normalActiveCount > maxPerMonth
    }
  };
}

/**
 * Computes deduplicated leaves for the employee during the payroll cycle
 * of the previewed leave request, including balance & date overlap analysis.
 */
export function getEmployeeCycleLeavesHistory({ state, req, employee = null }) {
  const empty = {
    cycleMonth: '',
    cycleRange: null,
    allInCycle: [],
    previousInCycle: [],
    summary: {
      totalCount: 0,
      previousCount: 0,
      approvedDaysInCycle: 0,
      paidDaysInCycle: 0,
      unpaidDaysInCycle: 0,
      pendingDaysInCycle: 0,
      remainingAnnualDays: 21,
      annualTotal: 21,
      takenAnnualDays: 0,
      compOffBalance: 0,
      hasOverlap: false
    }
  };
  if (!state || !req) return empty;

  const orgSettings = state.orgSettings || {};
  const curStart = String(req.startDate || req.date || (req.createdAt ? req.createdAt.slice(0, 10) : '')).slice(0, 10);
  const curEnd = String(req.endDate || curStart).slice(0, 10);
  if (!curStart) return empty;

  const cycleMonth = getPayrollMonthForDate(curStart, orgSettings);
  const cycleRange = getCycleDateRange(cycleMonth, orgSettings);
  const isSameEmployee = buildEmployeeMatchers(req, employee);

  const isLeaveRecord = (r) => {
    if (!r || typeof r !== 'object') return false;
    const t = String(r.type || r.requestType || '').trim().toLowerCase();
    const lt = String(r.leaveType || '').trim().toLowerCase();
    return Boolean(
      t === 'leave' ||
      t === 'leave_request' ||
      t.includes('leave') ||
      ['annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'weekly_rest'].includes(t) ||
      lt ||
      String(r.id || '').startsWith('req_leave_')
    );
  };

  const deletedSet = new Set((state._deletedIds || []).map(String));
  const combined = [
    ...(state.requests || []),
    ...(state.leaveRequests || []),
    ...(state.leaveHistory || []),
    ...(Array.isArray(employee?.leaveHistory) ? employee.leaveHistory : []),
    ...(Array.isArray(employee?.approvedLeaves) ? employee.approvedLeaves : [])
  ];

  const dedup = new Map();
  for (const item of combined) {
    if (!isLeaveRecord(item)) continue;
    if (!isSameEmployee(item)) continue;
    if (item.id && deletedSet.has(String(item.id))) continue;
    const lStart = String(item.startDate || item.date || '').slice(0, 10);
    const lEnd = String(item.endDate || lStart).slice(0, 10);
    if (!lStart) continue;
    if (lEnd < cycleRange.startDate || lStart > cycleRange.endDate) continue;

    const coreId = item.id ? normalizeRequestIdCore(String(item.id)) : '';
    const mapKey = coreId || `${lStart}_${lEnd}_${item.leaveType || item.type || ''}`;
    dedup.set(mapKey, pickHigherAuthorityRecord(dedup.get(mapKey), item));
  }

  const currentCoreId = req.id ? normalizeRequestIdCore(String(req.id)) : '';
  const allInCycle = Array.from(dedup.values())
    .map((lv) => {
      const lStart = String(lv.startDate || lv.date || '').slice(0, 10);
      const lEnd = String(lv.endDate || lStart).slice(0, 10);
      const lCore = lv.id ? normalizeRequestIdCore(String(lv.id)) : '';
      const isCurrent = Boolean((req.id && String(lv.id) === String(req.id)) || (currentCoreId && lCore === currentCoreId));
      const daysCount = calculateInclusiveLeaveDays(lStart, lEnd);
      const typeInfo = resolveLeaveTypeInfo(lv);
      const statusMeta = resolveStatusMeta(lv);
      const overlapsCurrent = !isCurrent && statusMeta.key !== 'cancelled' && statusMeta.key !== 'rejected' && Boolean(lStart <= curEnd && lEnd >= curStart);
      return {
        ...lv,
        resolvedStartDate: lStart,
        resolvedEndDate: lEnd,
        resolvedDaysCount: daysCount,
        leaveTypeKey: typeInfo.key,
        leaveTypeInfo: typeInfo,
        statusMeta,
        isCurrent,
        overlapsCurrent
      };
    })
    .sort((a, b) => String(b.resolvedStartDate || '').localeCompare(String(a.resolvedStartDate || '')) || getDecisionTimestampMs(b) - getDecisionTimestampMs(a));

  const previousInCycle = allInCycle.filter((l) => !l.isCurrent);
  const activeLeaves = allInCycle.filter((l) => l.statusMeta.key !== 'cancelled' && l.statusMeta.key !== 'rejected');
  const approvedLeaves = activeLeaves.filter((l) => l.statusMeta.key === 'approved');
  const pendingLeaves = activeLeaves.filter((l) => l.statusMeta.key === 'pending' || l.statusMeta.key === 'pending_admin');

  const leaveStats = employee ? calculateEmployeeLeaveStats(employee, state, curStart.slice(0, 4)) : { annualTotal: 21, takenAnnualDays: 0, remainingAnnualDays: 21 };

  return {
    cycleMonth,
    cycleRange,
    allInCycle,
    previousInCycle,
    summary: {
      totalCount: activeLeaves.length,
      previousCount: previousInCycle.filter((l) => l.statusMeta.key !== 'cancelled' && l.statusMeta.key !== 'rejected').length,
      approvedDaysInCycle: approvedLeaves.reduce((s, l) => s + (l.resolvedDaysCount || 0), 0),
      paidDaysInCycle: approvedLeaves.filter((l) => !l.leaveTypeInfo.isUnpaid).reduce((s, l) => s + (l.resolvedDaysCount || 0), 0),
      unpaidDaysInCycle: approvedLeaves.filter((l) => l.leaveTypeInfo.isUnpaid).reduce((s, l) => s + (l.resolvedDaysCount || 0), 0),
      pendingDaysInCycle: pendingLeaves.reduce((s, l) => s + (l.resolvedDaysCount || 0), 0),
      remainingAnnualDays: leaveStats.remainingAnnualDays ?? 21,
      annualTotal: leaveStats.annualTotal ?? 21,
      takenAnnualDays: leaveStats.takenAnnualDays ?? 0,
      compOffBalance: parseFloat(employee?.compOffBalance || 0) || 0,
      hasOverlap: previousInCycle.some((l) => l.overlapsCurrent)
    }
  };
}

/**
 * Formats decimal hours as readable Arabic duration text (e.g. "2 ساعة و 30 دقيقة").
 */
export function formatPermissionDurationArabic(hoursVal) {
  const num = parseFloat(hoursVal);
  if (!Number.isFinite(num) || num <= 0) return '0 دقيقة';
  const totalMins = Math.round(num * 60);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h > 0 && m > 0) return `${h} ساعة و ${m} دقيقة`;
  if (h > 0) return `${h} ساعة`;
  return `${m} دقيقة`;
}

/**
 * Adds deltaMinutes to HH:MM (wrapping within 24h) and returns HH:MM.
 */
export function addMinutesToHHMM(hhmm, deltaMinutes) {
  if (!hhmm || typeof hhmm !== 'string') return '';
  const parts = hhmm.trim().slice(0, 5).split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return hhmm;
  const total = ((parts[0] * 60 + parts[1] + Math.round(deltaMinutes)) % (24 * 60) + (24 * 60)) % (24 * 60);
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Computes synchronized permission start/end times from requested duration.
 */
export function computeSyncedPermissionTimeRange({ perm, targetHours, syncTimeRange = true, newStartTime = null, newEndTime = null }) {
  const origStart = String(newStartTime || perm?.startTime || perm?.fromTime || '08:00').trim().slice(0, 5);
  const origEnd = String(newEndTime || perm?.endTime || perm?.toTime || '10:00').trim().slice(0, 5);
  const clampedHours = Math.max(0.25, Math.min(24, Math.round((parseFloat(targetHours) || 0) * 100) / 100));
  const totalMins = Math.round(clampedHours * 60);
  if (!syncTimeRange) {
    return { startTime: origStart, endTime: origEnd, hours: clampedHours, durationMinutes: totalMins };
  }
  if (perm?.permType === 'early') {
    return {
      startTime: addMinutesToHHMM(origEnd, -totalMins),
      endTime: origEnd,
      hours: clampedHours,
      durationMinutes: totalMins
    };
  }
  return {
    startTime: origStart,
    endTime: addMinutesToHHMM(origStart, totalMins),
    hours: clampedHours,
    durationMinutes: totalMins
  };
}

/**
 * Adds signed integer days to YYYY-MM-DD using UTC calendar math (no DST drift).
 */
export function addCalendarDaysIso(dateStr, daysDelta = 0) {
  if (!dateStr) return '';
  const clean = String(dateStr).trim().slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return clean;
  const dt = new Date(Date.UTC(y, m - 1, d + Math.trunc(daysDelta)));
  return dt.toISOString().slice(0, 10);
}

/**
 * Estimates the financial impact of switching a permission between paid and unpaid.
 */
export function computePermissionFinancialImpactPreview({ perm, employee, targetCompensationType, targetHours = null, state }) {
  const hours = targetHours !== null && targetHours !== undefined && !isNaN(parseFloat(targetHours))
    ? Math.max(0, Math.round(parseFloat(targetHours) * 100) / 100)
    : resolvePermDurationHours(perm);
  const rates = employee ? getAuthoritativeEmployeeRates(employee, perm?.branchId, state) : { hourlyRate: 0 };
  const hourlyRate = parseFloat(rates?.hourlyRate) || 0;
  const amount = Math.round(hours * hourlyRate * 100) / 100;
  const isUnpaid = targetCompensationType === 'unpaid';
  return {
    hours,
    hourlyRate,
    estimatedAmount: amount,
    isUnpaid,
    summaryText: isUnpaid
      ? `⚠️ غير مدفوع: إعفاء من جزاء التأخير فقط، ولا تُحتسب ${hours} س ضمن ساعات العمل${amount > 0 ? ` (فرق أجر تقريبي: -${amount.toFixed(2)} ج.م)` : ''}.`
      : `✅ مدفوع الأجر: تُحتسب ${hours} س ضمن ساعات العمل وتُعفى من جزاء التأخير${amount > 0 ? ` (قيمة ساعات الإذن: +${amount.toFixed(2)} ج.م)` : ''}.`
  };
}

/**
 * Dry-run preview of changing permission duration (hours + synced range + shift/financial diff).
 */
export function computePermissionDurationEditPreview({ perm, employee, targetHours, targetCompensationType = null, syncTimeRange = true, state }) {
  const prevHours = resolvePermDurationHours(perm);
  const nextHours = Math.max(0.25, Math.min(24, Math.round((parseFloat(targetHours) || prevHours || 1) * 100) / 100));
  const compMode = targetCompensationType || ((perm?.compensationType === 'unpaid' || perm?.isUnpaid === true || perm?.isUnpaidPermission === true) ? 'unpaid' : 'paid');
  const rates = employee ? getAuthoritativeEmployeeRates(employee, perm?.branchId, state) : { hourlyRate: 0 };
  const hourlyRate = parseFloat(rates?.hourlyRate) || 0;
  const prevAmount = compMode === 'unpaid' ? 0 : Math.round(prevHours * hourlyRate * 100) / 100;
  const nextAmount = compMode === 'unpaid' ? 0 : Math.round(nextHours * hourlyRate * 100) / 100;
  const amountDelta = Math.round((nextAmount - prevAmount) * 100) / 100;
  const hoursDelta = Math.round((nextHours - prevHours) * 100) / 100;
  const syncedRange = computeSyncedPermissionTimeRange({ perm, targetHours: nextHours, syncTimeRange });

  // Check employee shift punch on that date to warn if reduced permission exposes uncovered lateness
  const permDate = String(perm?.date || perm?.startDate || perm?.reqDate || '').slice(0, 10);
  const isSameEmp = buildEmployeeMatchers(perm, employee);
  const matchingShift = permDate
    ? (state?.shifts || []).find((s) => s && !s.isCancelled && s.status !== 'cancelled' && isSameEmp(s) && String(s.date || '').slice(0, 10) === permDate)
    : null;

  let reductionWarning = '';
  if (hoursDelta < 0 && matchingShift && (matchingShift.timeIn || matchingShift.checkIn) && perm?.permType !== 'early') {
    const punchIn = String(matchingShift.timeIn || matchingShift.checkIn).slice(0, 5);
    const [pH, pM] = punchIn.split(':').map(Number);
    const [eH, eM] = String(syncedRange.endTime || '00:00').split(':').map(Number);
    if (!isNaN(pH) && !isNaN(eH)) {
      const punchMins = pH * 60 + (pM || 0);
      const permEndMins = eH * 60 + (eM || 0);
      if (punchMins > permEndMins && punchMins - permEndMins <= 360) {
        reductionWarning = `⚠️ تنبيه: موظف بصم حضوره الساعة ${punchIn}، وتخفيض الإذن إلى (${syncedRange.endTime}) قد يترك ${punchMins - permEndMins} دقيقة تحت فحص لائحة التأخير.`;
      }
    }
  }

  return {
    prevHours,
    nextHours,
    hoursDelta,
    hourlyRate,
    prevAmount,
    nextAmount,
    amountDelta,
    compMode,
    durationLabel: formatPermissionDurationArabic(nextHours),
    syncedRange,
    hasRecordedShift: Boolean(matchingShift),
    reductionWarning
  };
}

/**
 * Dry-run preview for Leave Duration & Type edits (Punch Radar + Overlap + Balance + Financial Delta).
 */
export function computeLeaveEditImpactPreview({
  req,
  employee,
  targetLeaveType,
  targetStartDate,
  targetEndDate,
  state,
  allInCycle = []
}) {
  const curType = normalizeLeaveTypeKey(req);
  const nextType = normalizeLeaveTypeKey(targetLeaveType || curType);
  const nextInfo = resolveLeaveTypeInfo(nextType);
  const oldStart = String(req?.startDate || req?.date || '').slice(0, 10);
  const oldEnd = String(req?.endDate || oldStart).slice(0, 10);
  const nextStart = String(targetStartDate || oldStart).slice(0, 10);
  const nextEndRaw = String(targetEndDate || nextStart).slice(0, 10);
  const nextEnd = nextEndRaw < nextStart ? nextStart : nextEndRaw;

  const oldDays = calculateInclusiveLeaveDays(oldStart, oldEnd);
  const newDays = calculateInclusiveLeaveDays(nextStart, nextEnd);
  const daysDelta = newDays - oldDays;

  const isSameEmp = buildEmployeeMatchers(req, employee);
  const currentCoreId = req?.id ? normalizeRequestIdCore(String(req.id)) : '';

  // 1. Date overlap check against other leaves in cycle
  const overlappingLeaves = (allInCycle || []).filter((lv) => {
    const lvCore = lv?.id ? normalizeRequestIdCore(String(lv.id)) : '';
    const isSelf = Boolean((req?.id && String(lv?.id) === String(req.id)) || (currentCoreId && lvCore === currentCoreId));
    if (isSelf) return false;
    if (lv?.statusMeta?.key === 'cancelled' || lv?.statusMeta?.key === 'rejected') return false;
    return Boolean(lv.resolvedStartDate && lv.resolvedEndDate && lv.resolvedStartDate <= nextEnd && lv.resolvedEndDate >= nextStart);
  });

  // 2. Punch & Shift Conflict Radar (detect worked shifts falling inside the target leave range)
  const conflictingShiftDates = Array.from(
    new Set(
      (state?.shifts || [])
        .filter((s) => {
          if (!s || !s.date) return false;
          if (s.isCancelled || s.status === 'cancelled' || s.status === 'rejected' || s.isRejectedPhoto) return false;
          if (!isSameEmp(s)) return false;
          const d = String(s.date).slice(0, 10);
          return d >= nextStart && d <= nextEnd && Boolean(s.timeIn || (parseFloat(s.hours) || 0) > 0);
        })
        .map((s) => String(s.date).slice(0, 10))
    )
  ).sort();

  // 3. Financial daily rate preview (for unpaid leave days delta)
  const rates = employee ? getAuthoritativeEmployeeRates(employee, req?.branchId, state) : { dailyRate: 0, hourlyRate: 0 };
  const dailyRate = parseFloat(rates?.dailyRate) || ((parseFloat(rates?.hourlyRate) || 0) * 8) || 0;
  const estFinancialAmount = Math.round(newDays * dailyRate * 100) / 100;

  return {
    oldStart,
    oldEnd,
    nextStart,
    nextEnd,
    oldDays,
    newDays,
    daysDelta,
    curType,
    nextType,
    nextInfo,
    dailyRate,
    estFinancialAmount,
    overlappingLeaves,
    conflictingShiftDates
  };
}

/**
 * سجل المكافآت والخصومات للموظف خلال الدورة المالية الخاصة بالطلب المعاين (بدون تكرار بين requests و adjustments)
 */
export function getEmployeeCycleAdjustmentsHistory({ state, req, employee = null, viewerRole = 'admin' }) {
  const empty = {
    cycleMonth: '',
    cycleRange: null,
    allInCycle: [],
    summary: {
      totalCount: 0,
      bonusCount: 0,
      deductionCount: 0,
      pendingCount: 0,
      totalBonusAmount: 0,
      totalDeductionAmount: 0,
      netAdjustmentAmount: 0
    }
  };
  if (!state || !req) return empty;

  const refDate = String(req.date || req.startDate || req.createdAt || new Date().toISOString()).slice(0, 10);
  const cycleMonth = getPayrollMonthForDate(refDate, state.orgSettings || {});
  const cycleRange = getCycleDateRange(cycleMonth, state.orgSettings || {});
  const isSameEmp = buildEmployeeMatchers(req, employee);
  const currentCoreId = req?.id ? normalizeRequestIdCore(String(req.id)) : '';

  const dedupeMap = new Map();

  // 1. من سجل requests
  (state.requests || []).forEach((r) => {
    if (!r || !isPlainAdjustmentRequest(r) || !isSameEmp(r)) return;
    const itemDate = String(r.date || r.startDate || r.createdAt || '').slice(0, 10);
    if (itemDate && cycleRange && !isDateInCycleRange(itemDate, cycleRange)) return;
    const key = r.id ? `req_${normalizeRequestIdCore(String(r.id))}` : `raw_${Math.random()}`;
    dedupeMap.set(key, { ...r, _sourceTable: 'requests', resolvedDate: itemDate });
  });

  // 2. من سجل adjustments المعتمدة (مع منع التكرار مع الطلبات المرتبطة بـ requestId)
  (state.adjustments || []).forEach((a) => {
    if (!a || !isSameEmp(a)) return;
    const itemDate = String(a.date || a.createdAt || '').slice(0, 10);
    if (itemDate && cycleRange && !isDateInCycleRange(itemDate, cycleRange)) return;
    const linkedCore = a.requestId ? normalizeRequestIdCore(String(a.requestId)) : '';
    if (linkedCore && dedupeMap.has(`req_${linkedCore}`)) {
      const prev = dedupeMap.get(`req_${linkedCore}`);
      dedupeMap.set(`req_${linkedCore}`, {
        ...prev,
        amount: prev.amount ?? a.amount,
        status: prev.status || 'approved',
        adminApproved: true
      });
      return;
    }
    const key = a.id ? `adj_${String(a.id)}` : `adj_raw_${Math.random()}`;
    dedupeMap.set(key, {
      ...a,
      status: a.status || 'approved',
      adminApproved: true,
      _sourceTable: 'adjustments',
      resolvedDate: itemDate
    });
  });

  let bonusCount = 0;
  let deductionCount = 0;
  let pendingCount = 0;
  let totalBonusAmount = 0;
  let totalDeductionAmount = 0;

  const list = Array.from(dedupeMap.values()).map((item) => {
    const kind = normalizeAdjustmentKind(item);
    const unitType = normalizeAdjustmentUnitType(item);
    const unitValue = resolveAdjustmentUnitValue(item, unitType);
    const statusMeta = resolveStatusMeta(item);
    const isCurrent = Boolean(
      (req?.id && String(item.id) === String(req.id)) ||
      (currentCoreId && item.id && normalizeRequestIdCore(String(item.id)) === currentCoreId)
    );
    const breakdown = viewerRole === 'branch'
      ? { amount: parseFloat(item.amount) || 0 }
      : computeAdjustmentMonetaryBreakdown({
        emp: employee,
        employeeId: item.employeeId || req.employeeId,
        branchId: item.targetBranchId || item.branchId || req.branchId,
        date: item.resolvedDate,
        unitType,
        unitValue,
        explicitAmount: unitType === 'fixed' ? (item.amount ?? unitValue) : item.amount,
        state
      });

    const effectiveAmt = parseFloat(item.amount) > 0 ? parseFloat(item.amount) : (breakdown.amount || 0);
    const display = formatAdjustmentDisplayForRole({ ...item, amount: effectiveAmt }, viewerRole);

    if (statusMeta.key !== 'cancelled' && statusMeta.key !== 'rejected') {
      if (statusMeta.key === 'pending' || statusMeta.key === 'pending_admin') {
        pendingCount++;
      } else if (kind === 'bonus') {
        bonusCount++;
        totalBonusAmount += effectiveAmt;
      } else {
        deductionCount++;
        totalDeductionAmount += effectiveAmt;
      }
    }

    return {
      ...item,
      kind,
      unitType,
      unitValue,
      resolvedAmount: effectiveAmt,
      display,
      statusMeta,
      isCurrent
    };
  }).sort((a, b) => String(b.resolvedDate || '').localeCompare(String(a.resolvedDate || '')));

  return {
    cycleMonth,
    cycleRange,
    allInCycle: list,
    summary: {
      totalCount: list.length,
      bonusCount,
      deductionCount,
      pendingCount,
      totalBonusAmount: Math.round(totalBonusAmount * 100) / 100,
      totalDeductionAmount: Math.round(totalDeductionAmount * 100) / 100,
      netAdjustmentAmount: Math.round((totalBonusAmount - totalDeductionAmount) * 100) / 100
    }
  };
}

/**
 * معاينة الأثر المالي الفوري لتعديل طلب مكافأة/خصم بالإدارة العليا
 */
export function computeAdjustmentEditImpactPreview({
  req,
  employee,
  targetKind,
  targetUnitType,
  targetUnitValue,
  targetBranchId,
  targetDate,
  state,
  cycleSummary = null
}) {
  const origKind = req?.originalType ? normalizeAdjustmentKind(req.originalType) : normalizeAdjustmentKind(req);
  const origUnitType = req?.originalUnitType ? normalizeAdjustmentUnitType(req.originalUnitType) : normalizeAdjustmentUnitType(req);
  const origUnitValue = req?.originalUnitValue !== undefined ? Number(req.originalUnitValue) : resolveAdjustmentUnitValue(req, origUnitType);

  const origBreakdown = computeAdjustmentMonetaryBreakdown({
    emp: employee,
    employeeId: req?.employeeId,
    branchId: req?.originalBranchId || req?.targetBranchId || req?.branchId,
    date: req?.originalDate || req?.date,
    unitType: origUnitType,
    unitValue: origUnitValue,
    explicitAmount: req?.originalAmount ?? req?.amount,
    state
  });

  const nextKind = normalizeAdjustmentKind(targetKind || origKind);
  const nextUnitType = normalizeAdjustmentUnitType(targetUnitType || origUnitType);
  const nextUnitValue = targetUnitValue !== undefined && targetUnitValue !== ''
    ? Math.max(0, parseFloat(targetUnitValue) || 0)
    : origUnitValue;

  const nextBreakdown = computeAdjustmentMonetaryBreakdown({
    emp: employee,
    employeeId: req?.employeeId,
    branchId: targetBranchId || req?.targetBranchId || req?.branchId,
    date: targetDate || req?.date,
    unitType: nextUnitType,
    unitValue: nextUnitValue,
    explicitAmount: nextUnitType === 'fixed' ? nextUnitValue : null,
    state
  });

  const signedOriginal = (origKind === 'bonus' ? 1 : -1) * origBreakdown.amount;
  const signedNext = (nextKind === 'bonus' ? 1 : -1) * nextBreakdown.amount;
  const signedDelta = Math.round((signedNext - signedOriginal) * 100) / 100;
  const amountDelta = Math.round((nextBreakdown.amount - origBreakdown.amount) * 100) / 100;

  const monthlySalary = nextBreakdown.baseSalary || 0;
  const projectedCycleDeductions = nextKind === 'penalty'
    ? (cycleSummary?.totalDeductionAmount || 0) + nextBreakdown.amount
    : (cycleSummary?.totalDeductionAmount || 0);
  const deductionRatioPct = monthlySalary > 0 ? Math.round((projectedCycleDeductions / monthlySalary) * 1000) / 10 : 0;

  return {
    origKind,
    origUnitType,
    origUnitValue,
    origBreakdown,
    nextKind,
    nextUnitType,
    nextUnitValue,
    nextBreakdown,
    signedDelta,
    amountDelta,
    deductionRatioPct,
    isHighDeductionRisk: nextKind === 'penalty' && monthlySalary > 0 && deductionRatioPct >= 25
  };
}
