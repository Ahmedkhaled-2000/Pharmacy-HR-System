/**
 * leaveMutationEngine.js
 * Pure engine for mutating leave request type/attributes across all synchronized state slices
 * (requests, leaveRequests, leaveHistory, employees compOffBalance & nested leave arrays)
 * while preserving immutable submission and approval timestamps.
 */

import { calculateInclusiveLeaveDays } from './universalCalculationKernel.js';
import {
  normalizeLeaveTypeKey,
  resolveLeaveTypeInfo,
  addCalendarDaysIso
} from './requestHistoryHelper.js';
import { normalizeRequestIdCore } from './requestsSelector.js';
import { nextDecisionRevision } from './penaltyDecisionHelpers.js';

export function mutateLeaveRequestAttributes({
  state,
  targetLeave,
  newLeaveType,
  newStartDate = null,
  newEndDate = null,
  newDaysCount = null,
  newBranchId = undefined,
  newReason = undefined,
  actorName = 'الإدارة العليا',
  actorRole = 'admin'
}) {
  if (!state || !targetLeave) {
    return { updatedState: state, updatedRequest: targetLeave, touchedSlices: {} };
  }

  const nowIso = new Date().toISOString();
  const prevType = normalizeLeaveTypeKey(targetLeave);
  const nextType = normalizeLeaveTypeKey(newLeaveType || prevType);
  const typeInfo = resolveLeaveTypeInfo(nextType);

  const oldStartStr = String(targetLeave.startDate || targetLeave.date || '').slice(0, 10);
  const oldEndStr = String(targetLeave.endDate || oldStartStr).slice(0, 10);
  const oldDaysCount = calculateInclusiveLeaveDays(oldStartStr, oldEndStr);

  const curStart = String(newStartDate || oldStartStr || '').slice(0, 10);
  let curEnd = '';
  const parsedRequestedDays = newDaysCount !== null && newDaysCount !== undefined ? Math.max(1, Math.round(parseFloat(newDaysCount) || 0)) : null;
  if (newEndDate) {
    curEnd = String(newEndDate).slice(0, 10);
  } else if (parsedRequestedDays && curStart) {
    curEnd = addCalendarDaysIso(curStart, parsedRequestedDays - 1);
  } else {
    curEnd = String(oldEndStr || curStart).slice(0, 10);
  }
  if (curStart && curEnd && curEnd < curStart) {
    curEnd = curStart;
  }
  const effectiveDaysCount = calculateInclusiveLeaveDays(curStart, curEnd);

  const targetId = String(targetLeave.id || '');
  const targetCoreId = normalizeRequestIdCore(targetId);
  const empIdStr = String(targetLeave.employeeId || '').trim();
  const empCodeStr = String(targetLeave.employeeCode || '').trim();

  const effectiveBranchId = newBranchId !== undefined ? newBranchId : (targetLeave.branchId || '');
  const branchObj = (state.branches || []).find((b) => b && String(b.id) === String(effectiveBranchId));
  const effectiveBranchName = effectiveBranchId === 'all'
    ? 'كافة الفروع المخصص لها الموظف'
    : (branchObj?.name || targetLeave.branchName || '');

  const resolvedReason = newReason !== undefined
    ? String(newReason).trim()
    : (targetLeave.reason || targetLeave.details || '');

  const canonicalType =
    nextType === 'unpaid' ? 'unpaid_leave'
      : nextType === 'sick' ? 'sick_leave'
        : nextType === 'comp_off' ? 'comp_off'
          : 'leave';

  const typeChanged = prevType !== nextType;
  const datesChanged = Boolean((curStart && curStart !== oldStartStr) || (curEnd && curEnd !== oldEndStr) || effectiveDaysCount !== oldDaysCount);
  const auditAction = typeChanged && !datesChanged
    ? 'leave_type_changed'
    : (datesChanged && !typeChanged ? 'leave_duration_changed' : 'leave_attributes_changed');

  const matchesLeave = (r) => {
    if (!r) return false;
    const rId = String(r.id || '');
    const rCore = normalizeRequestIdCore(rId);
    const idMatch = Boolean(
      (targetId && (rId === targetId || (targetCoreId && rCore === targetCoreId))) ||
      (r.originalRequestId && (String(r.originalRequestId) === targetId || (targetCoreId && normalizeRequestIdCore(String(r.originalRequestId)) === targetCoreId)))
    );
    if (idMatch) return true;
    const empMatch = (empIdStr && String(r.employeeId) === empIdStr) || (empCodeStr && String(r.employeeCode) === empCodeStr);
    const rStart = String(r.startDate || r.date || '').slice(0, 10);
    const rEnd = String(r.endDate || rStart).slice(0, 10);
    return Boolean(empMatch && oldStartStr && rStart === oldStartStr && rEnd === oldEndStr);
  };

  const nextRev = nextDecisionRevision(targetLeave);
  const prevHistory = Array.isArray(targetLeave.actionHistory) ? targetLeave.actionHistory : [];
  const auditEntry = {
    action: auditAction,
    fromType: prevType,
    toType: nextType,
    toLabel: typeInfo.label,
    fromDays: oldDaysCount,
    toDays: effectiveDaysCount,
    fromRange: `${oldStartStr} ➔ ${oldEndStr}`,
    toRange: `${curStart} ➔ ${curEnd}`,
    actor: actorName,
    actorRole,
    at: nowIso,
    revision: nextRev
  };

  // Build explicit inclusive calendar date array if record previously tracked customDates/dates
  const buildInclusiveDateList = () => {
    if (!curStart || !curEnd) return [];
    const list = [];
    for (let i = 0; i < effectiveDaysCount && i < 366; i++) {
      list.push(addCalendarDaysIso(curStart, i));
    }
    return list;
  };

  const buildPatchedItem = (baseItem) => {
    const existingHistory = Array.isArray(baseItem?.actionHistory) ? baseItem.actionHistory : prevHistory;
    const nextDateList = Array.isArray(baseItem?.dates) || Array.isArray(baseItem?.customDates)
      ? buildInclusiveDateList()
      : null;
    return {
      ...baseItem,
      originalLeaveType: baseItem?.originalLeaveType || prevType,
      originalDaysCount: baseItem?.originalDaysCount !== undefined && baseItem?.originalDaysCount !== null ? baseItem.originalDaysCount : oldDaysCount,
      originalStartDate: baseItem?.originalStartDate || oldStartStr || baseItem?.startDate,
      originalEndDate: baseItem?.originalEndDate || oldEndStr || baseItem?.endDate,
      leaveType: nextType,
      leaveTypeLabel: typeInfo.label,
      type: canonicalType,
      typeLabel: `طلب ${typeInfo.label}`,
      isUnpaid: typeInfo.isUnpaid,
      startDate: curStart || baseItem.startDate,
      endDate: curEnd || baseItem.endDate,
      date: curStart || baseItem.date,
      daysCount: effectiveDaysCount,
      days: effectiveDaysCount,
      leaveDays: effectiveDaysCount,
      ...(nextDateList ? { dates: nextDateList, customDates: nextDateList } : {}),
      ...(effectiveBranchId ? {
        branchId: effectiveBranchId,
        isSingleBranchOnly: effectiveBranchId !== 'all',
        leaveScope: effectiveBranchId === 'all' ? 'all_branches' : 'branch_only',
        applyOnlyToBranch: effectiveBranchId !== 'all',
        ...(Array.isArray(baseItem?.cancelledBranchIds) && effectiveBranchId !== 'all'
          ? { cancelledBranchIds: baseItem.cancelledBranchIds.filter((cb) => String(cb) !== String(effectiveBranchId)) }
          : {})
      } : {}),
      ...(effectiveBranchName ? { branchName: effectiveBranchName } : {}),
      reason: resolvedReason || baseItem.reason || '',
      details: resolvedReason || baseItem.details || '',
      modifiedByAdmin: true,
      adminModified: true,
      decisionRevision: Math.max(nextRev, Number(baseItem?.decisionRevision || 0) + 1),
      decisionUpdatedAt: nowIso,
      leaveTypeUpdatedAt: nowIso,
      leaveTypeUpdatedBy: actorName,
      durationUpdatedAt: datesChanged ? nowIso : baseItem?.durationUpdatedAt,
      durationUpdatedBy: datesChanged ? actorName : baseItem?.durationUpdatedBy,
      updatedAt: nowIso,
      actionHistory: [...existingHistory, auditEntry]
    };
  };

  const updatedRequests = (state.requests || []).map((r) => (matchesLeave(r) ? buildPatchedItem(r) : r));
  const updatedLeaveRequests = (state.leaveRequests || []).map((r) => (matchesLeave(r) ? buildPatchedItem(r) : r));
  const updatedLeaveHistory = (state.leaveHistory || []).map((lh) => (matchesLeave(lh) ? buildPatchedItem(lh) : lh));

  const isApproved = targetLeave.status === 'approved' || targetLeave.adminApproved === true;
  const wasCompOff = prevType === 'comp_off';
  const isNowCompOff = nextType === 'comp_off';
  let compOffDelta = 0;

  const updatedEmployees = (state.employees || []).map((e) => {
    if (!e) return e;
    const isTargetEmp = (empIdStr && String(e.id) === empIdStr) || (empCodeStr && String(e.code) === empCodeStr);
    if (!isTargetEmp) return e;

    let curComp = parseFloat(e.compOffBalance || 0) || 0;
    if (isApproved) {
      if (wasCompOff && isNowCompOff) {
        compOffDelta = oldDaysCount - effectiveDaysCount;
        curComp = Math.max(0, curComp + compOffDelta);
      } else if (wasCompOff && !isNowCompOff) {
        compOffDelta = oldDaysCount;
        curComp = curComp + oldDaysCount;
      } else if (!wasCompOff && isNowCompOff) {
        compOffDelta = -effectiveDaysCount;
        curComp = Math.max(0, curComp - effectiveDaysCount);
      }
    }

    const patchNested = (arr) => Array.isArray(arr) ? arr.map((item) => (matchesLeave(item) ? buildPatchedItem(item) : item)) : [];

    return {
      ...e,
      compOffBalance: curComp,
      leaveHistory: patchNested(e.leaveHistory),
      approvedLeaves: patchNested(e.approvedLeaves),
      updatedAt: nowIso
    };
  });

  const updatedRequest =
    updatedRequests.find((r) => r && String(r.id) === targetId) ||
    updatedLeaveRequests.find((r) => r && String(r.id) === targetId) ||
    buildPatchedItem(targetLeave);

  const updatedState = {
    ...state,
    requests: updatedRequests,
    leaveRequests: updatedLeaveRequests,
    leaveHistory: updatedLeaveHistory,
    employees: updatedEmployees
  };

  return {
    updatedState,
    updatedRequest,
    touchedSlices: {
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      leaveHistory: updatedLeaveHistory,
      employees: updatedEmployees
    },
    prevType,
    nextType,
    typeInfo,
    compOffDelta
  };
}
