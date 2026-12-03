/**
 * server/request-attributes-core.js
 * المحرك الخادمي المشترك لحساب وتعديل خصائص الطلبات (المكافآت والخصومات، الإجازات ورصيد compOff، والأذونات والتأخيرات)
 * وحارس إقفال وتجميد دورات الرواتب على مستوى الـ API.
 */

import { resolveAdjustmentAmountServer, normalizeUnitTypeServer } from './adjustment-helpers.js';

export function getPayrollMonthForDateServer(dateStr, orgSettings = {}) {
  const clean = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const startDay = parseInt(orgSettings?.payrollStartDay, 10) || 21;
  const endDay = parseInt(orgSettings?.payrollEndDay, 10) || 20;
  let cy = y;
  let cm = m;
  if (startDay > endDay && d >= startDay) {
    cm += 1;
    if (cm > 12) {
      cm = 1;
      cy += 1;
    }
  }
  return `${cy}-${String(cm).padStart(2, '0')}`;
}

export function isCycleFrozenServer(monthStr, orgSettings = {}) {
  if (!monthStr || !orgSettings || typeof orgSettings !== 'object') return false;
  const entry = orgSettings.payrollPeriodFrozen?.[monthStr];
  if (entry === true || entry?.isFrozen === true || entry?.frozen === true) return true;
  if (Array.isArray(orgSettings.frozenMonths) && orgSettings.frozenMonths.includes(monthStr)) return true;
  return false;
}

export function enforceFrozenCycleRequestGuard({
  request = null,
  updates = null,
  orgSettings = {},
  verifiedRole = 'admin'
} = {}) {
  if (String(verifiedRole || '').toLowerCase() === 'owner') {
    return { allowed: true };
  }
  const explicitDates = [
    request?.startDate,
    request?.endDate,
    request?.date,
    request?.targetDate,
    request?.punchDate,
    updates?.startDate,
    updates?.endDate,
    updates?.date,
    updates?.targetDate,
    updates?.punchDate
  ]
    .filter(Boolean)
    .map((v) => String(v).slice(0, 10));

  if (explicitDates.length === 0 && (request?.createdAt || updates?.createdAt)) {
    explicitDates.push(String(updates?.createdAt || request?.createdAt).slice(0, 10));
  }

  const candidateCycles = new Set();
  const addDateAndCycles = (dateVal) => {
    if (!dateVal) return;
    if (/^\d{4}-\d{2}$/.test(dateVal)) {
      candidateCycles.add(dateVal);
      return;
    }
    const cm = getPayrollMonthForDateServer(dateVal, orgSettings);
    if (cm) candidateCycles.add(cm);
  };

  explicitDates.forEach(addDateAndCycles);

  const addSpannedCycles = (startStr, endStr) => {
    if (!startStr || !endStr || !/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endStr)) return;
    const [fromStr, toStr] = startStr <= endStr ? [startStr, endStr] : [endStr, startStr];
    const startMs = Date.parse(`${fromStr}T12:00:00Z`);
    const endMs = Date.parse(`${toStr}T12:00:00Z`);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return;
    const maxSteps = 90;
    let steps = 0;
    for (let ms = startMs; ms <= endMs && steps < maxSteps; ms += 86400000, steps++) {
      addDateAndCycles(new Date(ms).toISOString().slice(0, 10));
    }
    addDateAndCycles(toStr);
  };

  addSpannedCycles(
    String(updates?.startDate || request?.startDate || '').slice(0, 10),
    String(updates?.endDate || request?.endDate || '').slice(0, 10)
  );
  if (request?.startDate && request?.endDate) {
    addSpannedCycles(String(request.startDate).slice(0, 10), String(request.endDate).slice(0, 10));
  }

  for (const cycleMonth of candidateCycles) {
    if (cycleMonth && isCycleFrozenServer(cycleMonth, orgSettings)) {
      return {
        allowed: false,
        statusCode: 403,
        cycleMonth,
        error: `🔒 دورة الراتب (${cycleMonth}) مقفلة/مجمدة؛ يتطلب تعديل أو اعتماد الطلب صلاحية المالك.`
      };
    }
  }
  return { allowed: true };
}

function nextBump(...items) {
  let maxRev = 0;
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = Number(it.decisionRevision) || 0;
      if (r > maxRev) maxRev = r;
    }
  }
  return maxRev + 1;
}

function appendDeletedServerIds(settings, ids = []) {
  if (!settings || !Array.isArray(ids) || ids.length === 0) return;
  if (!Array.isArray(settings._deletedIds)) settings._deletedIds = [];
  const existing = new Set(settings._deletedIds.map(String));
  for (const id of ids) {
    const s = String(id || '').trim();
    if (s && !existing.has(s)) {
      settings._deletedIds.push(s);
      existing.add(s);
    }
  }
  if (settings._deletedIds.length > 25000) {
    settings._deletedIds = settings._deletedIds.slice(-25000);
  }
}

function calcInclusiveDaysServer(startDate, endDate) {
  const s = String(startDate || '').slice(0, 10);
  const e = String(endDate || startDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 1;
  const sMs = Date.parse(`${s}T00:00:00Z`);
  const eMs = /^\d{4}-\d{2}-\d{2}$/.test(e) ? Date.parse(`${e}T00:00:00Z`) : sMs;
  if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs < sMs) return 1;
  return Math.max(1, Math.round((eMs - sMs) / 86400000) + 1);
}

function addDaysIsoServer(startDate, offsetDays) {
  const s = String(startDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function normalizeLeaveKeyServer(val) {
  if (val && typeof val === 'object') {
    const raw = String(val.leaveType || val.type || '').toLowerCase().trim();
    return normalizeLeaveKeyServer(raw);
  }
  const s = String(val || 'annual').toLowerCase().trim();
  if (s === 'comp_off' || s === 'leave_comp_off' || s.includes('بدل راحة')) return 'comp_off';
  if (s === 'unpaid' || s === 'unpaid_leave' || s.includes('بدون أجر')) return 'unpaid';
  if (s === 'sick' || s === 'sick_leave' || s.includes('مرض')) return 'sick';
  if (s === 'emergency' || s === 'emergency_leave' || s.includes('عارض') || s.includes('طوارئ')) return 'emergency';
  if (s === 'weekly_rest' || s.includes('أسبوع')) return 'weekly_rest';
  return 'annual';
}

const LEAVE_LABELS_SERVER = {
  annual: 'إجازة سنوية مدفوعة',
  sick: 'إجازة مرضية',
  emergency: 'إجازة عارضة / طارئة',
  unpaid: 'إجازة بدون أجر',
  comp_off: 'إجازة بدل راحة',
  weekly_rest: 'راحة أسبوعية'
};

export function resolveAdjustmentUpdateServer({
  settings,
  reqItem,
  updates = {},
  empObj = null,
  actorName = 'الإدارة العليا',
  actorRole = 'admin',
  nowIso = new Date().toISOString()
}) {
  if (!settings || !reqItem) {
    return { updatedRequest: reqItem, upsertedAdjustment: null, removedAdjustmentIds: [], touchedSlices: [] };
  }
  if (!Array.isArray(settings.requests)) settings.requests = [];
  if (!Array.isArray(settings.adjustments)) settings.adjustments = [];

  const normKind = (val, item) => {
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const k = String(val).toLowerCase().trim();
      return k === 'bonus' ? 'bonus' : 'penalty';
    }
    const fallback = String(item?.type ?? item?.subType ?? '').toLowerCase().trim();
    return fallback === 'bonus' ? 'bonus' : 'penalty';
  };
  const nextKind = normKind(updates.type ?? updates.kind, reqItem);
  const isBonus = nextKind === 'bonus';

  const mergedProbe = {
    ...reqItem,
    ...updates,
    unitType: updates.unitType ?? reqItem.unitType ?? normalizeUnitTypeServer(reqItem),
    targetBranchId: updates.targetBranchId !== undefined ? updates.targetBranchId : (reqItem.targetBranchId ?? reqItem.branchId ?? null)
  };
  const resolved = resolveAdjustmentAmountServer({
    reqObj: mergedProbe,
    empObj,
    targetBranchId: mergedProbe.targetBranchId
  });

  const targetBranchId = mergedProbe.targetBranchId || empObj?.branchId || null;
  const branchObj = (settings.branches || []).find((b) => b && String(b.id) === String(targetBranchId));
  const branchName = branchObj?.name || updates.branchName || reqItem.branchName || '';
  const nextDate = String(updates.date || reqItem.date || nowIso).slice(0, 10);
  const nextReason = String(updates.reason !== undefined ? updates.reason : (updates.details !== undefined ? updates.details : (reqItem.reason || reqItem.details || ''))).trim();
  const nextAdminNotes = String(updates.adminNotes !== undefined ? updates.adminNotes : (reqItem.adminNotes || '')).trim();
  const reqIdStr = String(reqItem.id);

  // Locate ALL existing adjustment rows pointing to this request to enforce single canonical ID & detect kind flips
  const matchingExistingAdjs = settings.adjustments.filter(
    (a) => a && (
      String(a.requestId) === reqIdStr ||
      String(a.appliedRequestId) === reqIdStr ||
      String(a.id) === `adj_bonus_${reqIdStr}` ||
      String(a.id) === `adj_pen_${reqIdStr}` ||
      String(a.id) === `adj_disc_${reqIdStr}` ||
      String(a.id) === `adj_req_${reqIdStr}` ||
      String(a.id) === `adj_${reqIdStr}`
    )
  );
  const canonicalAdjId = `${isBonus ? 'adj_bonus' : 'adj_pen'}_${reqIdStr}`;
  const matchingSamePrefix = matchingExistingAdjs.find((a) => String(a.id) === canonicalAdjId) || null;
  const basePrevAdj = matchingSamePrefix || matchingExistingAdjs[0] || null;

  const nextRev = nextBump(reqItem, ...matchingExistingAdjs);
  const isApprovedNow = Boolean(
    reqItem.adminApproved === true ||
    ['approved', 'modified', 'overridden'].includes(String(reqItem.status || '').toLowerCase()) ||
    updates.mode === 'approve_modified'
  );

  const isChangedFromOrig = Boolean(
    reqItem.modifiedByAdmin ||
    updates.modifiedByAdmin ||
    nextKind !== normKind(reqItem.originalType, reqItem) ||
    resolved.unitType !== normalizeUnitTypeServer({ unitType: reqItem.originalUnitType || reqItem.unitType }) ||
    Math.abs(resolved.unitValue - (parseFloat(reqItem.originalUnitValue ?? reqItem.unitValue) || 0)) > 0.001 ||
    nextDate !== String(reqItem.originalDate || reqItem.date || '').slice(0, 10)
  );

  const updatedRequest = {
    ...reqItem,
    type: isBonus ? 'bonus' : (reqItem.type === 'disciplinary_penalty' ? 'disciplinary_penalty' : 'penalty'),
    subType: isBonus ? 'bonus' : (reqItem.subType === 'disciplinary_penalty' ? 'disciplinary_penalty' : 'manual_penalty'),
    typeLabel: isBonus ? 'إضافة مكافأة / حافز' : 'خصم / جزاء مالي',
    unitType: resolved.unitType,
    unitValue: resolved.unitValue,
    daysCount: resolved.unitType === 'days' ? resolved.unitValue : undefined,
    hoursCount: resolved.unitType === 'hours' ? resolved.unitValue : undefined,
    amount: resolved.amount,
    targetBranchId,
    branchId: targetBranchId || reqItem.branchId || null,
    branchName,
    date: nextDate,
    reason: nextReason,
    details: nextReason,
    adminNotes: nextAdminNotes,
    hideFinancialEquivalentFromBranch: resolved.unitType !== 'fixed' || Boolean(reqItem.hideFinancialEquivalentFromBranch),
    originalType: reqItem.originalType || normKind(reqItem.type, reqItem),
    originalUnitType: reqItem.originalUnitType || normalizeUnitTypeServer(reqItem),
    originalUnitValue: reqItem.originalUnitValue !== undefined ? reqItem.originalUnitValue : (parseFloat(reqItem.unitValue) || resolved.unitValue),
    originalAmount: reqItem.originalAmount !== undefined ? reqItem.originalAmount : (parseFloat(reqItem.amount) || resolved.amount),
    originalDate: reqItem.originalDate || String(reqItem.date || nextDate).slice(0, 10),
    modifiedByAdmin: isChangedFromOrig,
    isModified: isChangedFromOrig,
    adminEditedAt: nowIso,
    adminEditedBy: actorName,
    adminEditedRole: actorRole,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso
  };

  settings.requests = settings.requests.map((r) => (r && String(r.id) === reqIdStr ? { ...r, ...updatedRequest, id: r.id } : r));

  const touchedSlices = new Set(['requests']);
  const removedAdjustmentIds = [];

  for (const prevAdj of matchingExistingAdjs) {
    if (String(prevAdj.id) !== canonicalAdjId) {
      removedAdjustmentIds.push(String(prevAdj.id));
    }
  }

  let upsertedAdjustment = null;
  if (isApprovedNow && resolved.amount > 0) {
    const unitTag = resolved.unitType === 'days'
      ? `${resolved.unitValue} يوم · ${resolved.amount} ج.م`
      : resolved.unitType === 'hours'
        ? `${resolved.unitValue} ساعة · ${resolved.amount} ج.م`
        : `${resolved.amount} ج.م`;
    const desc = `${isBonus ? 'مكافأة معتمدة' : 'خصم إداري معتمد'} (${unitTag})${nextReason ? ` — ${nextReason}` : ''}`;

    upsertedAdjustment = {
      ...(basePrevAdj || {}),
      id: canonicalAdjId,
      requestId: updatedRequest.id,
      appliedRequestId: updatedRequest.id,
      employeeId: empObj?.id ?? updatedRequest.employeeId,
      employeeName: empObj?.name || updatedRequest.employeeName || '',
      employeeCode: empObj?.code || updatedRequest.employeeCode || '',
      branchId: targetBranchId,
      branchName,
      type: isBonus ? 'bonus' : 'deduction',
      subType: updatedRequest.subType === 'disciplinary_penalty' ? 'disciplinary_penalty' : (isBonus ? 'bonus' : 'manual_penalty'),
      unitType: resolved.unitType,
      unitValue: resolved.unitValue,
      daysCount: resolved.unitType === 'days' ? resolved.unitValue : undefined,
      hoursCount: resolved.unitType === 'hours' ? resolved.unitValue : undefined,
      hideFinancialEquivalentFromBranch: resolved.unitType !== 'fixed' || Boolean(updatedRequest.hideFinancialEquivalentFromBranch),
      amount: resolved.amount,
      description: desc,
      notes: nextAdminNotes ? `${desc} (${nextAdminNotes})` : desc,
      reason: nextReason || desc,
      date: nextDate,
      status: 'approved',
      adminApproved: true,
      approvedAt: updatedRequest.approvedAt || basePrevAdj?.approvedAt || nowIso,
      approvedBy: updatedRequest.approvedBy || basePrevAdj?.approvedBy || actorName,
      modifiedByAdmin: updatedRequest.modifiedByAdmin,
      decisionRevision: nextRev,
      decisionUpdatedAt: nowIso,
      createdAt: basePrevAdj?.createdAt || nowIso,
      updatedAt: nowIso
    };

    const removeSet = new Set(removedAdjustmentIds);
    settings.adjustments = settings.adjustments.filter((a) => a && !removeSet.has(String(a.id)));
    const curIdx = settings.adjustments.findIndex((a) => a && String(a.id) === canonicalAdjId);
    if (curIdx >= 0) {
      settings.adjustments[curIdx] = upsertedAdjustment;
    } else {
      settings.adjustments.unshift(upsertedAdjustment);
    }
    if (Array.isArray(settings._deletedIds)) {
      settings._deletedIds = settings._deletedIds.filter((d) => String(d) !== canonicalAdjId);
    }
    touchedSlices.add('adjustments');
  } else if (removedAdjustmentIds.length > 0) {
    const removeSet = new Set(removedAdjustmentIds);
    settings.adjustments = settings.adjustments.filter((a) => a && !removeSet.has(String(a.id)));
    touchedSlices.add('adjustments');
  }

  if (removedAdjustmentIds.length > 0) {
    appendDeletedServerIds(settings, removedAdjustmentIds);
    touchedSlices.add('_deletedIds');
  }

  return {
    updatedRequest,
    upsertedAdjustment,
    removedAdjustmentIds,
    touchedSlices: Array.from(touchedSlices)
  };
}

export function resolveLeaveUpdateServer({
  settings,
  reqItem,
  updates = {},
  empObj = null,
  actorName = 'الإدارة العليا',
  actorRole = 'admin',
  nowIso = new Date().toISOString()
}) {
  if (!settings || !reqItem) {
    return { updatedRequest: reqItem, updatedEmployee: empObj, touchedSlices: [] };
  }
  if (!Array.isArray(settings.requests)) settings.requests = [];
  if (!Array.isArray(settings.leaveRequests)) settings.leaveRequests = [];
  if (!Array.isArray(settings.leaveHistory)) settings.leaveHistory = [];
  if (!Array.isArray(settings.employees)) settings.employees = [];

  const prevType = normalizeLeaveKeyServer(reqItem);
  const nextType = normalizeLeaveKeyServer(updates.leaveType ?? updates.type ?? prevType);
  const oldStart = String(reqItem.startDate || reqItem.date || nowIso).slice(0, 10);
  const oldEnd = String(reqItem.endDate || oldStart).slice(0, 10);
  const prevDays = Math.max(1, parseInt(reqItem.daysCount || reqItem.days, 10) || calcInclusiveDaysServer(oldStart, oldEnd));

  const nextStart = String(updates.startDate || oldStart).slice(0, 10);
  const reqDaysArg = updates.daysCount !== undefined && updates.daysCount !== null ? Math.max(1, Math.round(parseFloat(updates.daysCount) || 1)) : null;
  let nextEnd = updates.endDate ? String(updates.endDate).slice(0, 10) : (reqDaysArg ? addDaysIsoServer(nextStart, reqDaysArg - 1) : oldEnd);
  if (nextEnd < nextStart) nextEnd = nextStart;
  const nextDays = calcInclusiveDaysServer(nextStart, nextEnd);

  const label = LEAVE_LABELS_SERVER[nextType] || LEAVE_LABELS_SERVER.annual;
  const canonicalType = nextType === 'unpaid' ? 'unpaid_leave'
    : nextType === 'sick' ? 'sick_leave'
      : nextType === 'comp_off' ? 'comp_off'
        : 'leave';

  const reqIdStr = String(reqItem.id);
  const nextRev = nextBump(reqItem);

  const updatedRequest = {
    ...reqItem,
    originalLeaveType: reqItem.originalLeaveType || prevType,
    originalDaysCount: reqItem.originalDaysCount ?? prevDays,
    originalStartDate: reqItem.originalStartDate || oldStart,
    originalEndDate: reqItem.originalEndDate || oldEnd,
    leaveType: nextType,
    leaveTypeLabel: label,
    type: canonicalType,
    typeLabel: `طلب ${label}`,
    isUnpaid: nextType === 'unpaid',
    startDate: nextStart,
    date: nextStart,
    endDate: nextEnd,
    daysCount: nextDays,
    days: nextDays,
    leaveDays: nextDays,
    reason: updates.reason !== undefined ? String(updates.reason).trim() : (reqItem.reason || ''),
    modifiedByAdmin: true,
    adminModified: true,
    leaveTypeUpdatedAt: nowIso,
    leaveTypeUpdatedBy: actorName,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso
  };

  const isApprovedNow = Boolean(reqItem.adminApproved === true || ['approved', 'modified', 'overridden'].includes(String(reqItem.status || '').toLowerCase()));
  const wasCompOffUsed = isApprovedNow && (reqItem._compOffDeducted === true || prevType === 'comp_off');
  const prevCompOffDays = wasCompOffUsed ? (parseFloat(reqItem._compOffDeductedDays ?? prevDays) || 0) : 0;
  const nextCompOffDays = (isApprovedNow && nextType === 'comp_off') ? nextDays : 0;
  const compOffDelta = nextCompOffDays - prevCompOffDays;

  updatedRequest._compOffDeducted = nextCompOffDays > 0;
  updatedRequest._compOffDeductedDays = nextCompOffDays;

  const touchedSlices = new Set(['requests']);
  const patchLeaveList = (list) => list.map((it) => {
    if (!it) return it;
    if (String(it.id) === reqIdStr || String(it.originalRequestId) === reqIdStr || String(it.id) === `lhist_${reqIdStr}`) {
      return { ...it, ...updatedRequest, id: it.id, originalRequestId: it.originalRequestId || updatedRequest.id };
    }
    return it;
  });

  settings.requests = patchLeaveList(settings.requests);
  const prevLrCount = settings.leaveRequests.length;
  settings.leaveRequests = patchLeaveList(settings.leaveRequests);
  if (settings.leaveRequests.some((lr) => lr && (String(lr.id) === reqIdStr || String(lr.originalRequestId) === reqIdStr))) {
    touchedSlices.add('leaveRequests');
  } else if (isApprovedNow && prevLrCount >= 0) {
    settings.leaveRequests.unshift({ ...updatedRequest, originalRequestId: updatedRequest.id });
    touchedSlices.add('leaveRequests');
  }

  settings.leaveHistory = patchLeaveList(settings.leaveHistory);
  if (settings.leaveHistory.some((lh) => lh && (String(lh.id) === reqIdStr || String(lh.originalRequestId) === reqIdStr || String(lh.id) === `lhist_${reqIdStr}`))) {
    touchedSlices.add('leaveHistory');
  } else if (isApprovedNow) {
    settings.leaveHistory.unshift({ ...updatedRequest, id: `lhist_${updatedRequest.id}`, originalRequestId: updatedRequest.id });
    touchedSlices.add('leaveHistory');
  }

  let updatedEmployee = empObj;
  if (empObj && compOffDelta !== 0) {
    const nextBalance = Math.max(0, Math.round(((parseFloat(empObj.compOffBalance) || 0) - compOffDelta) * 100) / 100);
    updatedEmployee = { ...empObj, compOffBalance: nextBalance, updatedAt: nowIso };
    settings.employees = settings.employees.map((e) => (e && String(e.id) === String(empObj.id) ? updatedEmployee : e));
    touchedSlices.add('employees');
  }

  return {
    updatedRequest,
    updatedEmployee,
    touchedSlices: Array.from(touchedSlices)
  };
}

export function resolvePermissionUpdateServer({
  settings,
  reqItem,
  updates = {},
  clientDeltas = {},
  empObj = null,
  actorName = 'الإدارة العليا',
  actorRole = 'admin',
  nowIso = new Date().toISOString()
}) {
  if (!settings || !reqItem) {
    return { updatedRequest: reqItem, updatedShifts: [], updatedLateIncidents: [], touchedSlices: [] };
  }
  if (!Array.isArray(settings.requests)) settings.requests = [];
  if (!Array.isArray(settings.permissionRequests)) settings.permissionRequests = [];
  if (!Array.isArray(settings.permissions)) settings.permissions = [];
  if (!Array.isArray(settings.shifts)) settings.shifts = [];
  if (!Array.isArray(settings.lateIncidents)) settings.lateIncidents = [];

  const modeRaw = updates.compensationType ?? (updates.isUnpaid === true || updates.isUnpaidPermission === true ? 'unpaid' : undefined) ?? reqItem.compensationType;
  const mode = (modeRaw === 'unpaid' || updates.isUnpaid === true || updates.isUnpaidPermission === true) ? 'unpaid' : 'paid';
  const isPaid = mode === 'paid';

  const prevHours = parseFloat(reqItem.hours) || ((parseFloat(reqItem.durationMinutes) || 120) / 60);
  const nextHours = Math.max(0.25, Math.min(24, Math.round((parseFloat(updates.hours ?? prevHours) || 1) * 100) / 100));
  const durationMinutes = parseInt(updates.durationMinutes, 10) || Math.round(nextHours * 60);
  const nextStartTime = updates.startTime ?? reqItem.startTime ?? '';
  const nextEndTime = updates.endTime ?? reqItem.endTime ?? '';
  const reqIdStr = String(reqItem.id);
  const permDate = String(updates.date || reqItem.date || reqItem.startDate || '').slice(0, 10);
  const empIdStr = String(empObj?.id || reqItem.employeeId || '');
  const empCodeStr = String(empObj?.code || reqItem.employeeCode || '');

  const matchEmp = (item) => Boolean(item && ((empIdStr && String(item.employeeId || '') === empIdStr) || (empCodeStr && String(item.employeeCode || '') === empCodeStr)));
  const nextRev = nextBump(reqItem);

  const updatedRequest = {
    ...reqItem,
    originalHours: reqItem.originalHours ?? prevHours,
    originalDurationMinutes: reqItem.originalDurationMinutes ?? (parseInt(reqItem.durationMinutes, 10) || Math.round(prevHours * 60)),
    originalStartTime: reqItem.originalStartTime || reqItem.startTime || '',
    originalEndTime: reqItem.originalEndTime || reqItem.endTime || '',
    compensationType: mode,
    isPaid,
    isUnpaid: !isPaid,
    isUnpaidPermission: !isPaid,
    hours: nextHours,
    durationMinutes,
    durationText: updates.durationText || `${nextHours} ساعة`,
    startTime: nextStartTime,
    endTime: nextEndTime,
    compensationUpdatedAt: nowIso,
    compensationUpdatedBy: actorName,
    durationUpdatedAt: nowIso,
    durationUpdatedBy: actorName,
    modifiedByAdmin: true,
    adminModified: true,
    decisionRevision: nextRev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso
  };

  const patchPermArr = (arr) => arr.map((r) => (r && (String(r.id) === reqIdStr || String(r.id) === `perm_${reqIdStr.replace(/^req_/, '')}`) ? { ...r, ...updatedRequest, id: r.id } : r));
  settings.requests = patchPermArr(settings.requests);
  settings.permissionRequests = patchPermArr(settings.permissionRequests);
  settings.permissions = patchPermArr(settings.permissions);

  const touchedSlices = new Set(['requests']);
  if (settings.permissionRequests.some((r) => r && String(r.id) === reqIdStr)) touchedSlices.add('permissionRequests');
  if (settings.permissions.some((r) => r && String(r.id) === reqIdStr)) touchedSlices.add('permissions');

  const isApproved = Boolean(reqItem.adminApproved === true || ['approved', 'modified', 'overridden'].includes(String(reqItem.status || '').toLowerCase()));
  const updatedShifts = [];
  const updatedLateIncidents = [];

  if (isApproved && permDate) {
    const clientShiftById = new Map((Array.isArray(clientDeltas.shifts) ? clientDeltas.shifts : []).filter((s) => s && s.id).map((s) => [String(s.id), s]));
    const clientIncById = new Map((Array.isArray(clientDeltas.lateIncidents) ? clientDeltas.lateIncidents : []).filter((i) => i && i.id).map((i) => [String(i.id), i]));

    settings.shifts = settings.shifts.map((s) => {
      if (!s || !matchEmp(s) || String(s.date || '').slice(0, 10) !== permDate) return s;
      const lateMins = parseFloat(s.lateMinutes) || 0;
      const uncoveredLateMinutes = Math.max(0, Math.round(lateMins - durationMinutes));
      const fullyExemptPaid = isPaid && uncoveredLateMinutes === 0;
      const clientOverride = clientShiftById.get(String(s.id));
      const patchedShift = {
        ...s,
        ...(clientOverride && typeof clientOverride === 'object' ? clientOverride : {}),
        id: s.id,
        hasApprovedPermission: true,
        permissionApproved: true,
        permissionUnpaid: !isPaid,
        isUnpaidPermission: !isPaid,
        approvedPermissionHours: nextHours,
        approvedPermissionMinutes: durationMinutes,
        uncoveredLateMinutes,
        latePenaltyExempt: fullyExemptPaid,
        latePenaltyWaived: fullyExemptPaid,
        ...(fullyExemptPaid ? { penaltyAmount: 0, deductionMinutes: 0 } : { deductionMinutes: uncoveredLateMinutes }),
        decisionRevision: Math.max(nextRev, (Number(s.decisionRevision) || 0) + 1),
        decisionUpdatedAt: nowIso,
        updatedAt: nowIso
      };
      updatedShifts.push(patchedShift);
      return patchedShift;
    });
    if (updatedShifts.length > 0) touchedSlices.add('shifts');

    settings.lateIncidents = settings.lateIncidents.map((inc) => {
      if (!inc || !matchEmp(inc) || String(inc.date || '').slice(0, 10) !== permDate) return inc;
      const lateMins = parseFloat(inc.lateMinutes) || 0;
      const uncovered = Math.max(0, Math.round(lateMins - durationMinutes));
      const clientInc = clientIncById.get(String(inc.id));
      let patchedInc;
      if (clientInc && typeof clientInc === 'object') {
        patchedInc = {
          ...inc,
          ...clientInc,
          id: inc.id,
          decisionRevision: Math.max(nextRev, (Number(inc.decisionRevision) || 0) + 1),
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
      } else if (isPaid && uncovered === 0) {
        patchedInc = {
          ...inc,
          status: 'cancelled',
          isCancelled: true,
          waived: true,
          latePenaltyWaived: true,
          waiverSource: inc.waiverSource || 'permission_approved',
          deductionMinutes: 0,
          penaltyAmount: 0,
          decisionRevision: Math.max(nextRev, (Number(inc.decisionRevision) || 0) + 1),
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
      } else {
        patchedInc = {
          ...inc,
          deductionMinutes: uncovered,
          latePenaltyWaived: false,
          waived: false,
          isCancelled: false,
          status: inc.status === 'cancelled' && inc.waiverSource === 'permission_approved' ? 'pending' : inc.status,
          decisionRevision: Math.max(nextRev, (Number(inc.decisionRevision) || 0) + 1),
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
      }
      updatedLateIncidents.push(patchedInc);
      return patchedInc;
    });
    if (updatedLateIncidents.length > 0) touchedSlices.add('lateIncidents');
  }

  return {
    updatedRequest,
    updatedShifts,
    updatedLateIncidents,
    touchedSlices: Array.from(touchedSlices)
  };
}
