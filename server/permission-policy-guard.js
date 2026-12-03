/**
 * permission-policy-guard.js
 * وحدة مركزية في الخادم لاستخراج سياسة الأذونات، حساب الدورة الشهرية (مثل 21 إلى 20)،
 * والتحقق من الرصيد الشهري وصلاحية إصدار الأذونات الاستثنائية.
 */

import { resolveVerifiedActorContext } from './request-rbac-guard.js';

export const DEFAULT_SERVER_PERMISSION_POLICY = {
  maxHoursPerPermission: 2,
  maxPermissionsPerMonth: 2,
  cycleStartDay: 21,
  cycleEndDay: 20
};

function daysInMonth(year, month) {
  const y = parseInt(year, 10);
  const m = parseInt(month, 10);
  if (isNaN(y) || isNaN(m) || m < 1 || m > 12) return 30;
  return new Date(y, m, 0).getDate();
}

function clampDay(year, month, day) {
  const maxD = daysInMonth(year, month);
  const d = parseInt(day, 10) || 1;
  return Math.min(Math.max(1, d), maxD);
}

export function resolveEffectivePermissionPolicy(settings = {}) {
  const top = settings?.permissionPolicy && typeof settings.permissionPolicy === 'object'
    ? settings.permissionPolicy
    : null;
  const nested = settings?.orgSettings?.permissionPolicy && typeof settings.orgSettings.permissionPolicy === 'object'
    ? settings.orgSettings.permissionPolicy
    : null;

  const topTime = top?.updatedAt ? new Date(top.updatedAt).getTime() : 0;
  const nestedTime = nested?.updatedAt ? new Date(nested.updatedAt).getTime() : 0;
  const chosen = (nestedTime > topTime ? nested : top) || nested || top || {};

  const org = settings?.orgSettings || {};
  const maxHours = parseFloat(chosen.maxHoursPerPermission);
  const maxCount = parseInt(chosen.maxPermissionsPerMonth, 10);
  const sDay = parseInt(chosen.cycleStartDay ?? org.payrollPayoutStartDay, 10);
  let eDay = parseInt(chosen.cycleEndDay ?? org.payrollPayoutEndDay ?? org.payrollPayoutDay, 10);

  const cycleStartDay = !isNaN(sDay) && sDay >= 1 && sDay <= 31 ? sDay : DEFAULT_SERVER_PERMISSION_POLICY.cycleStartDay;
  let cycleEndDay = !isNaN(eDay) && eDay >= 1 && eDay <= 31 ? eDay : DEFAULT_SERVER_PERMISSION_POLICY.cycleEndDay;
  if (cycleStartDay > 1 && cycleEndDay === cycleStartDay) {
    cycleEndDay = cycleStartDay - 1;
  }

  return {
    maxHoursPerPermission: !isNaN(maxHours) && maxHours > 0 ? maxHours : DEFAULT_SERVER_PERMISSION_POLICY.maxHoursPerPermission,
    maxPermissionsPerMonth: !isNaN(maxCount) && maxCount > 0 ? maxCount : DEFAULT_SERVER_PERMISSION_POLICY.maxPermissionsPerMonth,
    cycleStartDay,
    cycleEndDay,
    updatedAt: chosen.updatedAt || null
  };
}

export function getCycleDateRangeForMonth(monthStr, policy) {
  const [yStr, mStr] = String(monthStr || '').slice(0, 7).split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const startDay = policy.cycleStartDay || 21;
  const endDay = policy.cycleEndDay || 20;
  const isCrossMonth = startDay > endDay || (startDay > 1 && (endDay - startDay) < 20);

  if (isCrossMonth) {
    let prevY = y;
    let prevM = m - 1;
    if (prevM < 1) {
      prevM = 12;
      prevY = y - 1;
    }
    const cStart = clampDay(prevY, prevM, startDay);
    const cEnd = clampDay(y, m, endDay);
    return {
      month: `${y}-${String(m).padStart(2, '0')}`,
      startDate: `${prevY}-${String(prevM).padStart(2, '0')}-${String(cStart).padStart(2, '0')}`,
      endDate: `${y}-${String(m).padStart(2, '0')}-${String(cEnd).padStart(2, '0')}`
    };
  }

  const cStart = clampDay(y, m, startDay);
  const cEnd = clampDay(y, m, endDay);
  return {
    month: `${y}-${String(m).padStart(2, '0')}`,
    startDate: `${y}-${String(m).padStart(2, '0')}-${String(cStart).padStart(2, '0')}`,
    endDate: `${y}-${String(m).padStart(2, '0')}-${String(cEnd).padStart(2, '0')}`
  };
}

export function getPermissionCycleRangeForDate(dateStr, policy) {
  const cleanDate = String(dateStr || new Date().toISOString()).slice(0, 10);
  const [y, m, d] = cleanDate.split('-').map(Number);
  if (isNaN(y) || isNaN(m) || isNaN(d)) {
    const fallbackMonth = new Date().toISOString().slice(0, 7);
    return getCycleDateRangeForMonth(fallbackMonth, policy);
  }

  const startDay = policy.cycleStartDay || 21;
  const endDay = policy.cycleEndDay || 20;
  const isCrossMonth = startDay > endDay || (startDay > 1 && (endDay - startDay) < 20);

  let cycleY = y;
  let cycleM = m;
  if (isCrossMonth && d > endDay) {
    cycleM = m + 1;
    if (cycleM > 12) {
      cycleM = 1;
      cycleY = y + 1;
    }
  }

  return getCycleDateRangeForMonth(`${cycleY}-${String(cycleM).padStart(2, '0')}`, policy);
}

export function isPermissionRequestItem(req) {
  if (!req || typeof req !== 'object') return false;
  const t = String(req.type || req.requestType || '').toLowerCase().trim();
  const st = String(req.subType || '').toLowerCase().trim();
  const pt = String(req.permType || '').toLowerCase().trim();
  return (
    t === 'permission' ||
    t === 'permission_request' ||
    t === 'late_permission' ||
    t === 'early_permission' ||
    t === 'early_leave' ||
    t === 'إذن' ||
    t === 'اذن' ||
    st === 'permission' ||
    pt === 'late' ||
    pt === 'early'
  );
}

function isEmployeeIdentityMatch(req, empId, empCode) {
  if (!req) return false;
  const rId = String(req.employeeId || req.empId || '').trim();
  const rCode = String(req.employeeCode || req.empCode || '').trim();
  if (empId && (rId === empId || rCode === empId)) return true;
  if (empCode && (rId === empCode || rCode === empCode)) return true;
  return false;
}

function isInactiveOrCancelledPermission(req) {
  const s = String(req?.status || '').toLowerCase().trim();
  return (
    s === 'rejected' ||
    s === 'cancelled' ||
    s === 'waived' ||
    req?.isRejected === true ||
    req?.isCancelled === true
  );
}

function resolvePermissionHours(req) {
  const explicitHours = parseFloat(req?.hours ?? req?.hoursCount);
  if (!isNaN(explicitHours) && explicitHours > 0) return explicitHours;

  const mins = parseFloat(req?.durationMinutes);
  if (!isNaN(mins) && mins > 0) return Math.round((mins / 60) * 100) / 100;

  const start = req?.startTime || req?.fromTime || req?.exitTime;
  const end = req?.endTime || req?.toTime || req?.returnTime;
  if (start && end && String(start).includes(':') && String(end).includes(':')) {
    const [h1, m1] = String(start).split(':').map(Number);
    const [h2, m2] = String(end).split(':').map(Number);
    if (!isNaN(h1) && !isNaN(h2)) {
      let diff = (h2 * 60 + (m2 || 0)) - (h1 * 60 + (m1 || 0));
      if (diff <= 0) diff += 24 * 60;
      return Math.round((diff / 60) * 100) / 100;
    }
  }
  return 0;
}

export function isPrivilegedExceptionalIssuer({ authUser = null, headers = {}, bodyReq = {}, settings = {}, isInternalIp = false }) {
  const actor = resolveVerifiedActorContext({
    headers,
    authUser,
    body: bodyReq,
    settings,
    isInternalIp
  });
  return Boolean(actor.isVerifiedAdminOrOwner || actor.isVerifiedBranchManager);
}

export function validateIncomingPermissionSubmission({
  newReq,
  settings = {},
  pendingQueueItems = [],
  issuerContext = {}
}) {
  if (!isPermissionRequestItem(newReq)) {
    return { allowed: true };
  }

  const policy = resolveEffectivePermissionPolicy(settings);
  const reqId = String(newReq.id || '').trim();
  const isExceptional = Boolean(newReq.isExceptional === true || String(newReq.reason || '').startsWith('[إذن استثنائي]'));

  if (isExceptional) {
    const canIssueExceptional = isPrivilegedExceptionalIssuer({
      ...issuerContext,
      bodyReq: newReq,
      settings
    });
    if (!canIssueExceptional) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'EXCEPTIONAL_PERMISSION_FORBIDDEN',
        error: 'غير مصرح: إصدار الإذن الاستثنائي متاح لمدير الفرع والإدارة العليا فقط'
      };
    }
    return { allowed: true, policy, isExceptional: true };
  }

  // التحقق من مدة الإذن الواحد
  const reqHours = resolvePermissionHours(newReq);
  if (reqHours > policy.maxHoursPerPermission + 0.01) {
    return {
      allowed: false,
      statusCode: 422,
      code: 'PERMISSION_HOURS_EXCEEDED',
      error: `الحد الأقصى المسموح به للإذن الواحد هو ${policy.maxHoursPerPermission} ساعة`
    };
  }

  const empId = String(newReq.employeeId || newReq.employee_id || '').trim();
  const empCode = String(newReq.employeeCode || newReq.employee_code || '').trim();
  const reqDate = String(newReq.date || newReq.startDate || newReq.createdAt || new Date().toISOString()).slice(0, 10);
  const cycleRange = getPermissionCycleRangeForDate(reqDate, policy);

  const combined = new Map();
  const addSource = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || !isPermissionRequestItem(item)) continue;
      if (!isEmployeeIdentityMatch(item, empId, empCode)) continue;
      const itemId = String(item.id || `${item.date || ''}_${item.startTime || ''}_${item.endTime || ''}`);
      if (itemId === reqId) continue;
      const existing = combined.get(itemId);
      combined.set(itemId, existing ? { ...existing, ...item } : item);
    }
  };

  addSource(settings?.requests);
  addSource(settings?.permissionRequests);
  addSource(settings?.permissions);
  addSource(pendingQueueItems.map((q) => q?.request).filter(Boolean));

  const activePerms = Array.from(combined.values()).filter((item) => !isInactiveOrCancelledPermission(item));

  // منع تكرار إذن عادي لنفس الموظف في نفس التاريخ
  const hasSameDate = activePerms.some((item) => {
    if (item.isExceptional === true) return false;
    const d = String(item.date || item.startDate || item.createdAt || '').slice(0, 10);
    return d === reqDate;
  });
  if (hasSameDate) {
    return {
      allowed: false,
      statusCode: 422,
      code: 'PERMISSION_DUPLICATE_DATE',
      error: `يوجد بالفعل إذن نشط مسجل لك بتاريخ ${reqDate}. لا يمكن إرسال أكثر من إذن في نفس اليوم.`
    };
  }

  const usedInCycle = activePerms.filter((item) => {
    if (item.isExceptional === true) return false;
    const d = String(item.date || item.startDate || item.createdAt || '').slice(0, 10);
    return d >= cycleRange.startDate && d <= cycleRange.endDate;
  }).length;

  if (usedInCycle >= policy.maxPermissionsPerMonth) {
    return {
      allowed: false,
      statusCode: 422,
      code: 'PERMISSION_QUOTA_EXCEEDED',
      error: `لقد استنفدت الحد الأقصى للأذونات (${policy.maxPermissionsPerMonth} إذن) في الدورة من ${cycleRange.startDate} إلى ${cycleRange.endDate}. لإصدار إذن استثنائي يرجى الرجوع إلى مدير الفرع أو الإدارة العليا.`
    };
  }

  return {
    allowed: true,
    policy,
    cycleRange,
    usedInCycle
  };
}
