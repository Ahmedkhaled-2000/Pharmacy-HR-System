/**
 * server/requests-decide-handler.js
 * المعالج الذري المركزي لقرارات وتعديلات الطلبات (/api/requests/decide)، ومزامنة الأوفلاين (DECIDE_REQUEST)،
 * وتفريغ دفعات التقديم (/api/requests/submit) بعزل متعدد المنشآت وبث دلتا Socket.IO فائق السرعة.
 */

import { enforceFrozenCycleRequestGuard } from './request-attributes-core.js';
import { applyServerRequestDecisionSideEffects } from './request-decision-executor.js';

const TERMINAL_STATUS_SET = new Set(['approved', 'rejected', 'cancelled', 'waived', 'paid', 'partial', 'modified', 'overridden']);

function buildDecideIdVariations(targetId) {
  const rawId = String(targetId || '').replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
  return new Set([
    String(targetId || ''),
    rawId,
    `req_${rawId}`,
    `leave_${rawId}`,
    `swap_${rawId}`,
    `res_${rawId}`,
    `loan_${rawId}`,
    `perm_${rawId}`
  ]);
}

function emitTargetedDeltaEvents(io, updatedSlicesDelta = {}, nowIso = new Date().toISOString(), originClientId = null) {
  if (!io || !updatedSlicesDelta || typeof updatedSlicesDelta !== 'object') return;
  const sliceMap = {
    requests: updatedSlicesDelta.requests,
    adjustments: updatedSlicesDelta.adjustments,
    shifts: updatedSlicesDelta.shifts,
    lateIncidents: updatedSlicesDelta.lateIncidents,
    employees: updatedSlicesDelta.employees,
    leaveRequests: updatedSlicesDelta.leaveRequests,
    leaveHistory: updatedSlicesDelta.leaveHistory,
    loans: updatedSlicesDelta.loans,
    shiftSwaps: updatedSlicesDelta.shiftSwaps,
    resignationRequests: updatedSlicesDelta.resignationRequests,
    permissionRequests: updatedSlicesDelta.permissionRequests
  };

  for (const [sliceName, items] of Object.entries(sliceMap)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item || !item.id) continue;
      io.emit('entity:changed', {
        entityType: sliceName,
        entityId: String(item.id),
        data: item,
        action: 'update',
        ...(originClientId ? { clientId: originClientId } : {}),
        timestamp: nowIso
      });
    }
  }

  const delIds = Array.isArray(updatedSlicesDelta.deletedIds) ? updatedSlicesDelta.deletedIds : [];
  for (const delId of delIds) {
    if (!delId) continue;
    const dStr = String(delId);
    if (dStr.startsWith('adj_') || updatedSlicesDelta._removedAdjustmentIds?.includes(dStr)) {
      io.emit('entity:changed', {
        entityType: 'adjustments',
        entityId: dStr,
        data: { id: dStr },
        action: 'delete',
        ...(originClientId ? { clientId: originClientId } : {}),
        timestamp: nowIso
      });
    }
  }
  if (delIds.length > 0) {
    io.emit('entity:changed', {
      entityType: '_deletedIds',
      entityId: 'all',
      data: delIds,
      action: 'append',
      ...(originClientId ? { clientId: originClientId } : {}),
      timestamp: nowIso
    });
  }
}

export async function handleAtomicRequestDecide(req, res, deps) {
  const {
    db,
    redis = null,
    io,
    verifyClientRequest,
    getAuthFromReq,
    resolveTenantStorageKey,
    withSettingsWriteLock,
    getSettingsFromStorage,
    saveTargetedSlicesToStorage,
    invalidatePayrollSnapshotCache,
    dispatchRequestWhatsAppAlert,
    resolveVerifiedActorContext,
    enforceDecisionRBAC,
    sanitizeIncomingRequestForActor,
    getServerDecisionRevision = (it) => Number(it?.decisionRevision || 0),
    requestBatchQueue = [],
    outboxManager = null,
    unifiedIntegrationEngine = null,
    persistMobilePermissionsToDb = null
  } = deps;

  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    let {
      requestId,
      id,
      decision = 'approve',
      status,
      newStatus,
      adminApproved,
      branchApproved,
      reason = '',
      comment = '',
      overrides = {},
      request: reqItem,
      shifts: incomingShifts,
      lateIncidents: incomingLateIncidents,
      adjustments: incomingAdjustments,
      removedAdjustmentIds: bodyRemovedAdjIds,
      deletedIds: incomingDeletedIds,
      employees: incomingEmployees,
      leaveHistory: incomingLeaveHistory,
      actorName = 'الإدارة',
      originClientId = null
    } = req.body || {};
    const key = resolveTenantStorageKey(req, req.body?.key);

    const targetId = String(requestId || id || reqItem?.id || '').trim();
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Missing requestId or id' });
    }

    const idVariations = buildDecideIdVariations(targetId);
    const decideAuthUser = getAuthFromReq(req);
    const decideClientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || req.ip || '';
    const decideIsInternalIp = decideClientIp.includes('127.0.0.1') || decideClientIp.includes('::1') || decideClientIp === 'localhost' || decideClientIp.startsWith('172.') || decideClientIp.startsWith('10.');
    const explicitStatus = String(newStatus || status || '').toLowerCase();
    const nowIso = new Date().toISOString();

    const lockSaveResult = await withSettingsWriteLock(key, async () => {
      const settings = await getSettingsFromStorage(key);
      if (!settings || typeof settings !== 'object') {
        throw Object.assign(new Error('تعذر تحميل حالة النظام الحالية'), { statusCode: 500 });
      }

      const verifiedActor = resolveVerifiedActorContext({
        req,
        authUser: decideAuthUser,
        body: req.body,
        settings,
        isInternalIp: decideIsInternalIp
      });

      const findInSettings = (sObj) => {
        const pools = ['requests', 'permissionRequests', 'permissions', 'leaveRequests', 'loans', 'shiftSwaps', 'resignationRequests', 'leaveHistory'];
        for (const arrName of pools) {
          if (!Array.isArray(sObj?.[arrName])) continue;
          const hit = sObj[arrName].find((item) => {
            if (!item || !item.id) return false;
            const iId = String(item.id);
            const iRaw = iId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_|lhist_)/, '');
            return idVariations.has(iId) || idVariations.has(iRaw) || (item.originalRequestId && idVariations.has(String(item.originalRequestId)));
          });
          if (hit) return hit;
        }
        return null;
      };

      const existingBeforePatch = findInSettings(settings);

      const rbacCheck = enforceDecisionRBAC({
        verifiedActor,
        decision,
        existingRequest: existingBeforePatch,
        incomingRequest: reqItem,
        explicitStatus,
        settings
      });
      if (!rbacCheck.allowed) {
        return { rejected: true, statusCode: rbacCheck.statusCode || 403, body: { success: false, error: rbacCheck.error } };
      }

      const isUpdateAttributes = decision === 'update_attributes';
      if (isUpdateAttributes && !verifiedActor.isVerifiedAdminOrOwner) {
        return {
          rejected: true,
          statusCode: 403,
          body: { success: false, error: '⛔ غير مصرح: تعديل خصائص الطلب متاح للإدارة العليا والمالك فقط' }
        };
      }

      const effectiveRole = verifiedActor.verifiedRole === 'owner'
        ? 'owner'
        : (rbacCheck.forceRole || verifiedActor.verifiedRole || 'employee');
      const frozenGuard = enforceFrozenCycleRequestGuard({
        request: existingBeforePatch || reqItem,
        updates: { ...(reqItem || {}), ...(overrides || {}), ...(req.body || {}) },
        orgSettings: settings?.orgSettings || {},
        verifiedRole: effectiveRole
      });
      if (!frozenGuard.allowed) {
        return {
          rejected: true,
          statusCode: frozenGuard.statusCode || 403,
          body: {
            success: false,
            code: 'CYCLE_FROZEN',
            cycleMonth: frozenGuard.cycleMonth,
            error: frozenGuard.error
          }
        };
      }

      const isBranchRole = effectiveRole === 'branch' || effectiveRole === 'branch_manager' || (!verifiedActor.isVerifiedAdminOrOwner && branchApproved !== undefined);
      if (isBranchRole && reqItem && typeof reqItem === 'object') {
        reqItem = sanitizeIncomingRequestForActor({
          incomingReq: reqItem,
          existingReq: existingBeforePatch,
          verifiedActor,
          settings
        });
        if (rbacCheck.forcePendingAdmin) adminApproved = false;
      }

      let resolvedActorName = actorName;
      if (isBranchRole) {
        if (!resolvedActorName || ['الإدارة', 'الادارة', 'admin', 'مدير الفرع', ''].includes(resolvedActorName.trim())) {
          resolvedActorName = req.body?.branchApproverName || reqItem?.branchApproverName || 'مدير الفرع';
        }
      } else {
        if (!resolvedActorName || ['الإدارة', 'الادارة', 'admin', ''].includes(resolvedActorName.trim())) {
          resolvedActorName = req.body?.approvedBy || reqItem?.approvedBy || verifiedActor.actorName || 'د/ سيف مقرب (المدير العام والمالك)';
        }
      }

      const isCancel = !isUpdateAttributes && (decision === 'cancel' || explicitStatus === 'cancelled' || explicitStatus === 'waived');
      const isReactivate = !isUpdateAttributes && !isCancel && decision === 'reactivate';
      const isApprove = !isUpdateAttributes && !isCancel && (isReactivate || decision === 'approve' || explicitStatus === 'approved' || explicitStatus === 'modified' || explicitStatus === 'overridden' || (adminApproved === true && !isBranchRole));
      const isReject = !isUpdateAttributes && !isCancel && !isReactivate && (decision === 'reject' || explicitStatus === 'rejected');
      const cancellationMode = isCancel ? (req.body?.cancellationMode || reqItem?.cancellationMode || 'full_recalc') : null;
      const reactivationMode = isReactivate ? (req.body?.reactivationMode || req.body?.compensationType || reqItem?.reactivationMode || reqItem?.compensationType || 'paid') : null;

      let finalBranchApproved = false;
      let finalBranchDecision = null;
      let finalAdminApproved = false;
      let finalStatus = 'pending';

      if (isBranchRole) {
        if (isCancel) {
          finalStatus = 'cancelled';
        } else if (isApprove || branchApproved === true) {
          finalBranchApproved = true;
          finalBranchDecision = 'approved';
          const allowBranchAutoComplete = !rbacCheck.forcePendingAdmin && rbacCheck.policy && rbacCheck.policy.requiresAdmin === false;
          finalAdminApproved = Boolean(existingBeforePatch?.adminApproved === true || allowBranchAutoComplete);
          finalStatus = finalAdminApproved ? 'approved' : 'pending_admin';
        } else if (isReject || branchApproved === false) {
          finalBranchDecision = 'rejected';
          finalStatus = 'pending_admin';
        } else {
          finalStatus = rbacCheck.forcePendingAdmin ? 'pending_admin' : String(explicitStatus || 'pending_admin').toLowerCase();
          finalBranchApproved = Boolean(branchApproved);
          finalAdminApproved = Boolean(existingBeforePatch?.adminApproved === true);
          finalBranchDecision = branchApproved ? 'approved' : (branchApproved === false ? 'rejected' : null);
        }
      } else {
        if (isCancel) {
          finalStatus = explicitStatus === 'waived' ? 'waived' : 'cancelled';
        } else if (isApprove) {
          finalAdminApproved = true;
          finalBranchApproved = true;
          finalBranchDecision = 'approved';
          finalStatus = ['modified', 'overridden'].includes(explicitStatus) ? explicitStatus : 'approved';
        } else if (isReject) {
          finalBranchDecision = 'rejected';
          finalStatus = 'rejected';
        } else {
          finalStatus = String(explicitStatus || 'approved').toLowerCase();
          finalAdminApproved = ['approved', 'completed', 'paid', 'partial', 'modified', 'overridden'].includes(finalStatus);
          finalBranchApproved = finalAdminApproved;
          finalBranchDecision = finalAdminApproved ? 'approved' : null;
        }
      }

      const rawOverrideInput = {
        ...(reqItem && typeof reqItem === 'object' ? reqItem : {}),
        ...(overrides && typeof overrides === 'object' ? overrides : {})
      };
      if (isUpdateAttributes) {
        delete rawOverrideInput._compOffDeducted;
        delete rawOverrideInput._compOffDeductedDays;
        delete rawOverrideInput._compOffCredited;
        delete rawOverrideInput.originalType;
        delete rawOverrideInput.originalLeaveType;
        delete rawOverrideInput.originalDaysCount;
        delete rawOverrideInput.originalStartDate;
        delete rawOverrideInput.originalEndDate;
        delete rawOverrideInput.originalHours;
        delete rawOverrideInput.originalDurationMinutes;
        delete rawOverrideInput.originalUnitType;
        delete rawOverrideInput.originalUnitValue;
        delete rawOverrideInput.originalAmount;
        delete rawOverrideInput.originalDate;
        delete rawOverrideInput.decisionRevision;
      }
      const resolvedOverrides = {
        ...rawOverrideInput,
        ...(req.body?.compensationType !== undefined ? { compensationType: req.body.compensationType } : {}),
        ...(req.body?.isPaid !== undefined ? { isPaid: req.body.isPaid } : {}),
        ...(req.body?.isUnpaid !== undefined ? { isUnpaid: req.body.isUnpaid } : {}),
        ...(req.body?.hours !== undefined ? { hours: req.body.hours } : {}),
        ...(req.body?.durationMinutes !== undefined ? { durationMinutes: req.body.durationMinutes } : {}),
        ...(req.body?.leaveType !== undefined ? { leaveType: req.body.leaveType } : {}),
        ...(req.body?.startDate !== undefined ? { startDate: req.body.startDate } : {}),
        ...(req.body?.endDate !== undefined ? { endDate: req.body.endDate } : {}),
        ...(req.body?.daysCount !== undefined ? { daysCount: req.body.daysCount } : {}),
        ...(reason ? { adminNotes: reason } : {}),
        clientDeltas: {
          ...(Array.isArray(incomingShifts) ? { shifts: incomingShifts } : {}),
          ...(Array.isArray(incomingLateIncidents) ? { lateIncidents: incomingLateIncidents } : {})
        }
      };

      for (const queuedItem of requestBatchQueue) {
        if (queuedItem?.request?.id && idVariations.has(String(queuedItem.request.id))) {
          if (!isUpdateAttributes) {
            queuedItem.request.status = finalStatus;
            queuedItem.request.adminApproved = finalAdminApproved;
            queuedItem.request.branchApproved = finalBranchApproved;
            if (finalBranchDecision) queuedItem.request.branchDecision = finalBranchDecision;
          }
          queuedItem.request.updatedAt = nowIso;
        }
      }

      let matched = false;
      const incomingItemRev = getServerDecisionRevision(reqItem);
      let resolvedDecisionRev = Math.max(incomingItemRev, 1);
      const serverTouchedSlices = new Set(['requests']);
      const patchedSpecialtyMap = new Map();

      const patchArray = (arrName) => {
        if (!Array.isArray(settings[arrName])) return;
        let arrMatched = false;
        const matchedItems = [];
        settings[arrName] = settings[arrName].map((item) => {
          if (!item) return item;
          const iId = String(item.id || '');
          const iRaw = iId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
          if (!idVariations.has(iId) && !idVariations.has(iRaw)) return item;
          matched = true;
          arrMatched = true;
          const nextRev = Math.max(incomingItemRev, getServerDecisionRevision(item) + 1);
          resolvedDecisionRev = Math.max(resolvedDecisionRev, nextRev);
          const updated = {
            ...item,
            ...(reqItem && typeof reqItem === 'object' ? reqItem : {}),
            id: item.id,
            status: finalStatus,
            adminApproved: finalAdminApproved,
            branchApproved: finalBranchApproved,
            ...(finalBranchDecision ? { branchDecision: finalBranchDecision } : {}),
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          if (isBranchRole) {
            if (isApprove) {
              updated.branchRejected = false;
              updated.branchApprovedAt = updated.branchApprovedAt || nowIso;
              updated.branchApproverName = resolvedActorName;
              updated.branchAutoApprovedByAdmin = false;
            } else if (isReject) {
              updated.branchRejected = true;
              updated.branchRejectedAt = updated.branchRejectedAt || nowIso;
              updated.branchRejecterName = resolvedActorName;
              if (reason || comment) updated.branchComment = reason || comment;
            }
          }
          if (finalAdminApproved) {
            updated.isCancelled = false;
            updated.waived = false;
            updated.cancelledAt = null;
            updated.waivedAt = null;
            updated.approvedAt = item.approvedAt || reqItem?.approvedAt || nowIso;
            updated.approvedBy = item.approvedBy || resolvedActorName;
            if (!isBranchRole && !updated.branchApprovedAt && !updated.submittedByBranchManager) {
              updated.branchAutoApprovedByAdmin = true;
            }
            if (isReactivate) {
              updated.isReactivated = true;
              updated.reactivatedAt = reqItem?.reactivatedAt || nowIso;
              updated.reactivatedBy = resolvedActorName;
              updated.reactivationMode = reactivationMode;
              updated.compensationType = reactivationMode;
              updated.isPaid = reactivationMode === 'paid';
              updated.isUnpaid = reactivationMode === 'unpaid';
            }
          } else if (finalStatus === 'cancelled' || finalStatus === 'waived') {
            updated.isCancelled = true;
            updated.waived = true;
            updated.adminApproved = false;
            updated.cancelledAt = nowIso;
            updated.waivedAt = nowIso;
            updated.cancelledBy = resolvedActorName;
            updated.cancellationMode = cancellationMode;
            updated.waiveLatePenaltyOnCancel = Boolean(cancellationMode === 'hours_only' && updated.permType !== 'early');
          } else if (isReject && !isBranchRole) {
            updated.rejectedAt = updated.rejectedAt || nowIso;
            updated.rejectedBy = resolvedActorName;
            if (reason || comment) updated.rejectionReason = reason || comment;
          }
          matchedItems.push(updated);
          return updated;
        });
        if (arrMatched) {
          serverTouchedSlices.add(arrName);
          if (arrName !== 'requests' && matchedItems.length > 0) {
            patchedSpecialtyMap.set(arrName, matchedItems);
          }
        }
      };

      if (!isUpdateAttributes) {
        ['requests', 'leaveRequests', 'leaveHistory', 'loans', 'shiftSwaps', 'resignationRequests', 'permissionRequests', 'permissions'].forEach(patchArray);
      } else if (existingBeforePatch) {
        matched = true;
      }

      if (!matched && reqItem && reqItem.id) {
        const freshItem = {
          ...reqItem,
          status: isUpdateAttributes ? (reqItem.status || 'approved') : finalStatus,
          adminApproved: isUpdateAttributes ? Boolean(reqItem.adminApproved) : finalAdminApproved,
          branchApproved: isUpdateAttributes ? Boolean(reqItem.branchApproved) : finalBranchApproved,
          ...(finalBranchDecision && !isUpdateAttributes ? { branchDecision: finalBranchDecision } : {}),
          decisionRevision: resolvedDecisionRev,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
        const targetArrName = freshItem.type === 'leave' || freshItem.leaveType ? 'leaveRequests'
          : freshItem.type === 'loan' ? 'loans'
            : freshItem.type === 'swap' || freshItem.swapType ? 'shiftSwaps'
              : freshItem.type === 'resignation' ? 'resignationRequests' : 'requests';
        if (!Array.isArray(settings[targetArrName])) settings[targetArrName] = [];
        settings[targetArrName] = [freshItem, ...settings[targetArrName].filter((x) => x && !idVariations.has(String(x.id)))];
        serverTouchedSlices.add(targetArrName);
        if (targetArrName !== 'requests') {
          patchedSpecialtyMap.set(targetArrName, [freshItem]);
        }
      }

      const canApplyAdminSideEffects = verifiedActor.isVerifiedAdminOrOwner || Boolean(rbacCheck.policy && rbacCheck.policy.requiresAdmin === false && finalAdminApproved);
      const canonicalDecidedReq = isUpdateAttributes
        ? (existingBeforePatch || findInSettings(settings) || reqItem)
        : (findInSettings(settings) || reqItem);

      let execOutcome = { touchedSlices: [], decidedRequest: canonicalDecidedReq, deltaResult: {} };
      if (canApplyAdminSideEffects && canonicalDecidedReq && (isUpdateAttributes || finalAdminApproved || (!isBranchRole && isReject) || isCancel)) {
        execOutcome = await applyServerRequestDecisionSideEffects({
          db,
          settings,
          decidedRequest: canonicalDecidedReq,
          decision: isUpdateAttributes ? 'update_attributes' : (finalAdminApproved ? 'approve' : (isCancel ? 'cancel' : 'reject')),
          overrides: resolvedOverrides,
          actorName: resolvedActorName,
          actorRole: isBranchRole ? 'branch' : effectiveRole,
          decidedVia: 'api_decide',
          nowIso,
          touchedSlices: serverTouchedSlices
        });
      }

      const dRes = execOutcome.deltaResult || {};
      const extraChangedShifts = [];
      if (canApplyAdminSideEffects && !isUpdateAttributes && Array.isArray(incomingShifts) && incomingShifts.length > 0) {
        const shiftMap = new Map((settings.shifts || []).map((s) => [String(s.id), s]));
        for (const s of incomingShifts) {
          if (s && s.id) {
            const exS = shiftMap.get(String(s.id));
            const mergedShift = { ...(exS || {}), ...s, decisionRevision: Math.max(getServerDecisionRevision(s), getServerDecisionRevision(exS) + 1), decisionUpdatedAt: nowIso, updatedAt: nowIso };
            shiftMap.set(String(s.id), mergedShift);
            extraChangedShifts.push(mergedShift);
          }
        }
        settings.shifts = Array.from(shiftMap.values());
        serverTouchedSlices.add('shifts');
      }

      if (canApplyAdminSideEffects && Array.isArray(bodyRemovedAdjIds) && bodyRemovedAdjIds.length > 0) {
        const remSet = new Set(bodyRemovedAdjIds.map(String));
        settings.adjustments = (settings.adjustments || []).filter((a) => a && !remSet.has(String(a.id)));
        settings._deletedIds = Array.from(new Set([...(settings._deletedIds || []), ...remSet])).slice(-25000);
        serverTouchedSlices.add('adjustments');
        serverTouchedSlices.add('_deletedIds');
      }

      // Accept explicit small client adjustment delta ONLY when executor did not already manage it
      if (canApplyAdminSideEffects && (dRes.changedAdjustments?.length || 0) === 0 && Array.isArray(incomingAdjustments) && incomingAdjustments.length > 0 && incomingAdjustments.length <= 20) {
        const adjMap = new Map((settings.adjustments || []).map((a) => [String(a.id), a]));
        for (const adj of incomingAdjustments) {
          if (adj && adj.id && (String(adj.requestId || '') === targetId || idVariations.has(String(adj.requestId || '')))) {
            const exA = adjMap.get(String(adj.id));
            const nextAdj = { ...(exA || {}), ...adj, decisionRevision: Math.max(getServerDecisionRevision(adj), getServerDecisionRevision(exA) + 1), decisionUpdatedAt: nowIso, updatedAt: adj.updatedAt || nowIso };
            adjMap.set(String(adj.id), nextAdj);
            dRes.changedAdjustments = [...(dRes.changedAdjustments || []), nextAdj];
            serverTouchedSlices.add('adjustments');
          }
        }
        settings.adjustments = Array.from(adjMap.values());
      }

      if (canApplyAdminSideEffects && Array.isArray(incomingDeletedIds) && incomingDeletedIds.length > 0) {
        settings._deletedIds = Array.from(new Set([...(settings._deletedIds || []), ...incomingDeletedIds.map(String)])).slice(-25000);
        serverTouchedSlices.add('_deletedIds');
      }

      if (canApplyAdminSideEffects && (dRes.changedEmployees?.length || 0) === 0 && Array.isArray(incomingEmployees) && incomingEmployees.length > 0 && incomingEmployees.length <= 10) {
        const empMap = new Map((settings.employees || []).map((e) => [String(e.id), e]));
        for (const emp of incomingEmployees) {
          if (emp && emp.id) {
            const updatedEmp = { ...(empMap.get(String(emp.id)) || {}), ...emp, updatedAt: emp.updatedAt || nowIso };
            empMap.set(String(emp.id), updatedEmp);
            dRes.changedEmployees = [...(dRes.changedEmployees || []), updatedEmp];
          }
        }
        settings.employees = Array.from(empMap.values());
        serverTouchedSlices.add('employees');
      }

      if (canApplyAdminSideEffects && (dRes.changedLeaveHistory?.length || 0) === 0 && Array.isArray(incomingLeaveHistory) && incomingLeaveHistory.length > 0 && incomingLeaveHistory.length <= 10) {
        const lhMap = new Map((settings.leaveHistory || []).map((lh) => [String(lh.id), lh]));
        for (const lh of incomingLeaveHistory) {
          if (lh && lh.id) {
            const exL = lhMap.get(String(lh.id));
            const nextLh = { ...(exL || {}), ...lh, decisionRevision: Math.max(getServerDecisionRevision(lh), getServerDecisionRevision(exL) + 1), decisionUpdatedAt: nowIso, updatedAt: lh.updatedAt || nowIso };
            lhMap.set(String(lh.id), nextLh);
            dRes.changedLeaveHistory = [...(dRes.changedLeaveHistory || []), nextLh];
          }
        }
        settings.leaveHistory = Array.from(lhMap.values());
        serverTouchedSlices.add('leaveHistory');
      }

      settings._requestsUpdatedAt = nowIso;
      settings.updatedAt = nowIso;

      const touchedSlicesMap = {
        _requestsUpdatedAt: nowIso
      };
      for (const sName of serverTouchedSlices) {
        if (settings[sName] !== undefined) touchedSlicesMap[sName] = settings[sName];
      }
      if (execOutcome.touchedSlices) {
        for (const sName of execOutcome.touchedSlices) {
          if (settings[sName] !== undefined) touchedSlicesMap[sName] = settings[sName];
        }
      }

      const allRemovedAdjIds = Array.from(new Set([
        ...(Array.isArray(dRes.removedAdjustmentIds) ? dRes.removedAdjustmentIds : []),
        ...(Array.isArray(bodyRemovedAdjIds) ? bodyRemovedAdjIds : [])
      ].filter(Boolean).map(String)));

      const adjustmentSyncDelta = (dRes.changedAdjustments?.length > 0 || allRemovedAdjIds.length > 0)
        ? { upserts: dRes.changedAdjustments || [], deleteIds: allRemovedAdjIds }
        : null;

      if (db) {
        const finalReqObj = execOutcome.decidedRequest || (settings.requests || []).find((r) => r && idVariations.has(String(r.id))) || reqItem;
        if (finalReqObj) {
          try {
            await db.query(
              `UPDATE public.requests
               SET request_type = COALESCE($1::text, request_type),
                   status = COALESCE($2::text, status),
                   payload = COALESCE($3::jsonb, payload),
                   completed_at = CASE WHEN $2::text IN ('APPROVED', 'REJECTED', 'COMPLETED', 'CANCELLED', 'MODIFIED', 'OVERRIDDEN') THEN NOW() ELSE completed_at END,
                   updated_at = NOW()
               WHERE id = ANY($4::text[])`,
              [
                finalReqObj.type ? String(finalReqObj.type) : null,
                isUpdateAttributes ? null : String(finalStatus || 'approved').toUpperCase(),
                JSON.stringify(finalReqObj),
                Array.from(idVariations)
              ]
            );
          } catch { }
        }
      }

      const saveRes = await saveTargetedSlicesToStorage({
        db,
        redis,
        storageKey: key,
        existingState: settings,
        touchedSlicesMap,
        adjustmentSyncDelta,
        clientIp: req.ip || 'request-decide',
        syncLogAction: isUpdateAttributes ? 'UPDATE_ATTRIBUTES' : 'DECIDE_REQUEST',
        invalidatePayrollCache: invalidatePayrollSnapshotCache
      });

      if (touchedSlicesMap.orgSettings?.mobileAppPermissions && typeof persistMobilePermissionsToDb === 'function') {
        persistMobilePermissionsToDb(touchedSlicesMap.orgSettings.mobileAppPermissions).catch(() => { });
      }

      const finalReqSnapshot =
        execOutcome.decidedRequest ||
        (settings.requests || []).find((r) => r && idVariations.has(String(r.id))) ||
        (settings.leaveRequests || []).find((r) => r && idVariations.has(String(r.id))) ||
        (settings.permissionRequests || []).find((r) => r && idVariations.has(String(r.id))) ||
        reqItem;

      const resolveSpecDelta = (arrName, execArr) => {
        if (Array.isArray(execArr) && execArr.length > 0) return execArr;
        const patched = patchedSpecialtyMap.get(arrName);
        return Array.isArray(patched) && patched.length > 0 ? patched : null;
      };

      const leaveDelta = resolveSpecDelta('leaveRequests', dRes.changedLeaveRequests);
      const lhDelta = resolveSpecDelta('leaveHistory', dRes.changedLeaveHistory);
      const permDelta = resolveSpecDelta('permissionRequests', dRes.changedPermissionRequests);
      const loansDelta = resolveSpecDelta('loans', dRes.changedLoans);
      const swapsDelta = resolveSpecDelta('shiftSwaps', dRes.changedShiftSwaps);
      const resigDelta = resolveSpecDelta('resignationRequests', dRes.changedResignationRequests);

      const updatedSlicesDelta = {
        requests: finalReqSnapshot ? [finalReqSnapshot] : [],
        ...(dRes.changedAdjustments?.length ? { adjustments: dRes.changedAdjustments } : {}),
        ...((dRes.changedShifts?.length || extraChangedShifts.length) ? { shifts: [...(dRes.changedShifts || []), ...extraChangedShifts] } : {}),
        ...(dRes.changedLateIncidents?.length ? { lateIncidents: dRes.changedLateIncidents } : {}),
        ...(dRes.changedEmployees?.length ? { employees: dRes.changedEmployees } : {}),
        ...(leaveDelta ? { leaveRequests: leaveDelta } : {}),
        ...(lhDelta ? { leaveHistory: lhDelta } : {}),
        ...(permDelta ? { permissionRequests: permDelta } : {}),
        ...(loansDelta ? { loans: loansDelta } : {}),
        ...(swapsDelta ? { shiftSwaps: swapsDelta } : {}),
        ...(resigDelta ? { resignationRequests: resigDelta } : {}),
        ...((allRemovedAdjIds.length > 0 || incomingDeletedIds?.length > 0)
          ? { deletedIds: Array.from(new Set([...allRemovedAdjIds, ...(incomingDeletedIds || []).map(String)])) }
          : {}),
        ...(allRemovedAdjIds.length > 0 ? { _removedAdjustmentIds: allRemovedAdjIds } : {})
      };

      return {
        rejected: false,
        isUpdateAttributes,
        isBranchRole,
        isApprove,
        isReject,
        isCancel,
        finalStatus,
        finalAdminApproved,
        finalBranchApproved,
        finalBranchDecision,
        resolvedActorName,
        effectiveRole,
        newVer: saveRes.version,
        resolvedDecisionRev: Math.max(resolvedDecisionRev, Number(finalReqSnapshot?.decisionRevision) || 1),
        savedReqSnapshot: finalReqSnapshot,
        settings,
        updatedSlicesDelta
      };
    });

    if (lockSaveResult?.rejected) {
      return res.status(lockSaveResult.statusCode || 403).json(lockSaveResult.body);
    }

    const {
      isUpdateAttributes,
      isBranchRole,
      isReject,
      isCancel,
      finalStatus,
      finalAdminApproved,
      finalBranchApproved,
      finalBranchDecision,
      resolvedActorName,
      effectiveRole
    } = lockSaveResult;

    const savedReqSnapshot = lockSaveResult.savedReqSnapshot;
    const effectiveStatus = isUpdateAttributes ? (savedReqSnapshot?.status || reqItem?.status || 'approved') : finalStatus;
    const effectiveAdminApproved = isUpdateAttributes ? Boolean(savedReqSnapshot?.adminApproved ?? reqItem?.adminApproved) : finalAdminApproved;
    const effectiveBranchApproved = isUpdateAttributes ? Boolean(savedReqSnapshot?.branchApproved ?? reqItem?.branchApproved) : finalBranchApproved;
    const effectiveBranchDecision = isUpdateAttributes ? (savedReqSnapshot?.branchDecision ?? reqItem?.branchDecision ?? null) : finalBranchDecision;

    const broadcastPayload = {
      requestId: targetId,
      id: targetId,
      decision,
      status: effectiveStatus,
      adminApproved: effectiveAdminApproved,
      branchApproved: effectiveBranchApproved,
      branchDecision: effectiveBranchDecision,
      branchRejected: !isUpdateAttributes && isBranchRole && isReject,
      decisionRevision: lockSaveResult.resolvedDecisionRev,
      updatedAt: nowIso,
      ...(originClientId ? { clientId: originClientId, originClientId } : {}),
      request: savedReqSnapshot ? {
        ...savedReqSnapshot,
        status: effectiveStatus,
        adminApproved: effectiveAdminApproved,
        branchApproved: effectiveBranchApproved,
        branchDecision: effectiveBranchDecision,
        decisionRevision: lockSaveResult.resolvedDecisionRev,
        updatedAt: nowIso
      } : {
        id: targetId,
        status: effectiveStatus,
        adminApproved: effectiveAdminApproved,
        branchApproved: effectiveBranchApproved,
        branchDecision: effectiveBranchDecision,
        decisionRevision: lockSaveResult.resolvedDecisionRev,
        updatedAt: nowIso
      },
      timestamp: nowIso
    };

    if (io) {
      io.emit('request:updated', broadcastPayload);
      io.emit('entity:changed', {
        entityType: 'requests',
        entityId: targetId,
        data: broadcastPayload,
        action: effectiveStatus,
        ...(originClientId ? { clientId: originClientId } : {}),
        timestamp: nowIso
      });
      emitTargetedDeltaEvents(io, lockSaveResult.updatedSlicesDelta, nowIso, originClientId);
      if (lockSaveResult.settings?.orgSettings?.mobileAppPermissions && String(savedReqSnapshot?.type || '').toLowerCase() === 'mobile_permission_unlock') {
        io.emit('mobile_permissions:updated', lockSaveResult.settings.orgSettings.mobileAppPermissions);
      }
    }

    if (!isUpdateAttributes && isBranchRole && !finalAdminApproved && finalStatus === 'pending_admin' && typeof dispatchRequestWhatsAppAlert === 'function') {
      const forwardedReq = lockSaveResult.settings?.requests?.find((r) => r && idVariations.has(String(r.id))) || broadcastPayload.request;
      dispatchRequestWhatsAppAlert({
        db,
        storageKey: key,
        getSettingsFromStorage,
        request: forwardedReq,
        triggerSource: 'branch_forward'
      }).catch(() => { });
    } else if (!isUpdateAttributes && db && (finalAdminApproved || isReject || isCancel)) {
      db.query('UPDATE public.whatsapp_request_messages SET consumed_at = NOW() WHERE request_id = ANY($1::text[]) AND consumed_at IS NULL', [Array.from(idVariations)]).catch(() => { });
    }

    const clientSafeDelta = { ...lockSaveResult.updatedSlicesDelta };
    delete clientSafeDelta._removedAdjustmentIds;

    if (outboxManager?.enqueueEvent) {
      outboxManager.enqueueEvent(
        db,
        'REQUEST_DECISION_UPDATED',
        'REQUEST',
        targetId,
        {
          targetId,
          finalStatus: effectiveStatus,
          finalAdminApproved: effectiveAdminApproved,
          finalBranchApproved: effectiveBranchApproved,
          finalBranchDecision: effectiveBranchDecision,
          actorName: resolvedActorName,
          actorRole: effectiveRole,
          timestamp: nowIso
        }
      ).catch(() => { });
    }
    if (unifiedIntegrationEngine?.publishEvent) {
      try {
        unifiedIntegrationEngine.publishEvent('REQUEST_DECIDED', {
          requestId: targetId,
          finalStatus: effectiveStatus,
          finalAdminApproved: effectiveAdminApproved,
          finalBranchApproved: effectiveBranchApproved,
          actorName: resolvedActorName,
          actorRole: effectiveRole,
          timestamp: nowIso
        });
      } catch { }
    }

    return res.json({
      success: true,
      message: isUpdateAttributes ? `تم تحديث خصائص الطلب (${targetId}) بنجاح` : `تم اعتماد/تحديث قرار الطلب (${targetId}) فورياً بنجاح وثبات تام`,
      requestId: targetId,
      status: effectiveStatus,
      adminApproved: effectiveAdminApproved,
      request: broadcastPayload.request,
      updatedSlicesDelta: clientSafeDelta,
      version: lockSaveResult.newVer,
      updated_at: nowIso
    });
  } catch (err) {
    console.error('[API /requests/decide Error]:', err);
    return res.status(err?.statusCode || 500).json({ success: false, error: err.message });
  }
}

export async function handleSyncPushRequestDecisionOp({
  opType,
  opPayload = {},
  storageKey = 'pharmacy-tracker-data',
  req = null,
  authUser = null,
  isInternalIp = false,
  resolveVerifiedActorContext = null,
  enforceDecisionRBAC = null,
  db,
  redis = null,
  io = null,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveTargetedSlicesToStorage,
  invalidatePayrollSnapshotCache = null,
  getServerDecisionRevision = (it) => Number(it?.decisionRevision || 0),
  branch_id = null
}) {
  const reqId = String(opPayload.request_id || opPayload.requestId || opPayload.id || '').trim();
  if (!reqId) {
    return { blocked: false, effectiveReq: null, updatedSlicesDelta: {} };
  }

  const decisionLower = String(opPayload.decision || '').toLowerCase().trim();
  const isUpdateAttributes = opType === 'UPDATE_ATTRIBUTES' || decisionLower === 'update_attributes';
  const rawStatus = String(opPayload.status || opPayload.new_status || '');
  const newStatus = (rawStatus ? rawStatus : (opType.includes('APPROVE') ? 'APPROVED' : (opType.includes('REJECT') ? 'REJECTED' : 'PENDING'))).toUpperCase();
  const cleanStatus = newStatus.toLowerCase();

  const preSettings = await getSettingsFromStorage(storageKey);
  const idVars = buildDecideIdVariations(reqId);
  const findExistingPush = (sObj) => {
    const pools = ['requests', 'permissionRequests', 'permissions', 'leaveRequests', 'loans', 'shiftSwaps', 'resignationRequests', 'leaveHistory'];
    for (const arrName of pools) {
      if (!Array.isArray(sObj?.[arrName])) continue;
      const hit = sObj[arrName].find((r) => r && (idVars.has(String(r.id)) || (r.originalRequestId && idVars.has(String(r.originalRequestId)))));
      if (hit) return hit;
    }
    return null;
  };
  const existingPre = findExistingPush(preSettings) || opPayload.request || { id: reqId, ...(opPayload.additional_data || {}) };

  const verifiedActor = typeof resolveVerifiedActorContext === 'function'
    ? resolveVerifiedActorContext({
      req,
      authUser,
      body: { ...opPayload, role: opPayload.actor_role || opPayload.reviewer?.role },
      settings: preSettings || {},
      isInternalIp
    })
    : {
      verifiedRole: String(opPayload.actor_role || opPayload.reviewer?.role || 'admin').toLowerCase(),
      isVerifiedAdminOrOwner: ['owner', 'admin', 'super_admin'].includes(String(opPayload.actor_role || opPayload.reviewer?.role || 'admin').toLowerCase()),
      isVerifiedBranchManager: ['branch', 'branch_manager'].includes(String(opPayload.actor_role || opPayload.reviewer?.role || '').toLowerCase())
    };

  let rbacCheck = { allowed: true, forceRole: verifiedActor.verifiedRole, policy: null };
  if (typeof enforceDecisionRBAC === 'function') {
    const inferredDecision = isUpdateAttributes
      ? 'update_attributes'
      : (decisionLower || (opType.includes('REJECT') ? 'reject' : 'approve'));
    rbacCheck = enforceDecisionRBAC({
      verifiedActor,
      decision: inferredDecision,
      existingRequest: existingPre,
      incomingRequest: opPayload.request || opPayload,
      explicitStatus: cleanStatus,
      settings: preSettings || {}
    });
    if (!rbacCheck.allowed) {
      return {
        blocked: true,
        terminal: true,
        code: 'FORBIDDEN',
        statusCode: rbacCheck.statusCode || 403,
        error: rbacCheck.error
      };
    }
  }

  const actorRole = verifiedActor.verifiedRole === 'owner'
    ? 'owner'
    : (rbacCheck.forceRole || verifiedActor.verifiedRole || 'employee');
  const actorName = String(
    opPayload.actor_name ||
    opPayload.reviewer?.name ||
    opPayload.approvedBy ||
    (actorRole === 'branch' || actorRole === 'branch_manager' ? 'مدير الفرع' : 'الإدارة العليا')
  );
  const comment = String(opPayload.comment || opPayload.reason || '');
  const additional = (opPayload.additional_data && typeof opPayload.additional_data === 'object') ? opPayload.additional_data : {};
  const mergedOverrides = { ...additional, ...(opPayload.overrides && typeof opPayload.overrides === 'object' ? opPayload.overrides : {}) };
  if (isUpdateAttributes) {
    delete mergedOverrides._compOffDeducted;
    delete mergedOverrides._compOffDeductedDays;
    delete mergedOverrides._compOffCredited;
    delete mergedOverrides.originalType;
    delete mergedOverrides.originalLeaveType;
    delete mergedOverrides.originalDaysCount;
    delete mergedOverrides.originalStartDate;
    delete mergedOverrides.originalEndDate;
    delete mergedOverrides.originalHours;
    delete mergedOverrides.originalDurationMinutes;
    delete mergedOverrides.decisionRevision;
  }

  const frozenGuard = enforceFrozenCycleRequestGuard({
    request: existingPre,
    updates: mergedOverrides,
    orgSettings: preSettings?.orgSettings || {},
    verifiedRole: actorRole
  });
  if (!frozenGuard.allowed) {
    return { blocked: true, terminal: true, code: 'CYCLE_FROZEN', statusCode: 403, error: frozenGuard.error };
  }

  const syncNowIso = new Date().toISOString();
  const curReq = await db.query('SELECT status, branch_id, payload FROM public.requests WHERE id = ANY($1::text[]) LIMIT 1', [Array.from(idVars)]);
  const fromStatus = curReq.rows[0]?.status || 'PENDING';
  const bId = curReq.rows[0]?.branch_id || branch_id;
  const curPayload = (curReq.rows[0]?.payload && typeof curReq.rows[0].payload === 'object') ? curReq.rows[0].payload : {};

  const isAdminApproved = isUpdateAttributes
    ? Boolean(curPayload.adminApproved || existingPre?.adminApproved || ['approved', 'completed', 'paid', 'partial', 'modified', 'overridden'].includes(String(curPayload.status || cleanStatus).toLowerCase()))
    : (!rbacCheck.forcePendingAdmin && ['approved', 'completed', 'paid', 'partial', 'modified', 'overridden'].includes(cleanStatus));

  if (!isUpdateAttributes) {
    curPayload.status = rbacCheck.forcePendingAdmin ? 'pending_admin' : cleanStatus;
    curPayload.adminApproved = isAdminApproved;
    const isBranchActor = actorRole === 'branch' || actorRole === 'branch_manager' || opPayload.branchApproved !== undefined;
    if (isBranchActor) {
      if (decisionLower === 'approve' || opPayload.branchApproved === true || (opType.includes('APPROVE') && !opType.includes('REJECT'))) {
        curPayload.branchApproved = true;
        curPayload.branchDecision = 'approved';
        curPayload.branchRejected = false;
        curPayload.branchApprovedAt = curPayload.branchApprovedAt || opPayload.branchApprovedAt || syncNowIso;
        curPayload.branchApproverName = actorName;
      } else if (decisionLower === 'reject' || opPayload.branchRejected === true || opType.includes('REJECT')) {
        curPayload.branchApproved = false;
        curPayload.branchDecision = 'rejected';
        curPayload.branchRejected = true;
        curPayload.branchRejectedAt = curPayload.branchRejectedAt || opPayload.branchRejectedAt || syncNowIso;
        curPayload.branchRejecterName = actorName;
        if (comment) curPayload.branchComment = comment;
      }
    } else if (isAdminApproved) {
      curPayload.branchApproved = true;
      curPayload.branchDecision = 'approved';
      if (!curPayload.branchApprovedAt && !curPayload.submittedByBranchManager) curPayload.branchAutoApprovedByAdmin = true;
    }
    if (curPayload.status === 'approved' && isAdminApproved) {
      curPayload.approvedAt = syncNowIso;
      curPayload.approvedBy = actorName;
    } else if (cleanStatus === 'rejected') {
      curPayload.rejectedAt = syncNowIso;
      curPayload.rejectedBy = actorName;
      if (comment) curPayload.rejectionReason = comment;
    }
  }

  const pushSyncRes = await withSettingsWriteLock(storageKey, async () => {
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings || typeof settings !== 'object') {
      throw new Error('Failed to load settings state during sync/push');
    }

    const existingInLock = findExistingPush(settings);
    let foundReq = null;
    if (!isUpdateAttributes) {
      const patchArr = (arrName) => {
        if (!Array.isArray(settings[arrName])) return;
        settings[arrName] = settings[arrName].map((item) => {
          if (!item) return item;
          if (idVars.has(String(item.id)) || (item.requestId && idVars.has(String(item.requestId)))) {
            const nextRev = Math.max(getServerDecisionRevision(item) + 1, Number(curPayload.decisionRevision) || 1);
            const merged = {
              ...item,
              ...curPayload,
              id: item.id,
              status: curPayload.status,
              adminApproved: isAdminApproved,
              decisionRevision: nextRev,
              decisionUpdatedAt: syncNowIso,
              updatedAt: syncNowIso
            };
            foundReq = foundReq || merged;
            return merged;
          }
          return item;
        });
      };
      ['requests', 'leaveRequests', 'leaveHistory', 'loans', 'shiftSwaps', 'resignationRequests', 'permissionRequests', 'permissions'].forEach(patchArr);
    } else {
      foundReq = existingInLock;
    }

    const effectiveReq = foundReq || { ...curPayload, id: reqId, status: isUpdateAttributes ? (curPayload.status || existingPre?.status || 'approved') : curPayload.status, adminApproved: isAdminApproved };
    const pushTouchedSlices = new Set(['requests']);
    let execOut = { touchedSlices: [], decidedRequest: effectiveReq, deltaResult: {} };

    const effectivePushStatus = String(curPayload.status || cleanStatus || '').toLowerCase();
    if (isUpdateAttributes || (effectivePushStatus !== 'pending_admin' && !rbacCheck.forcePendingAdmin)) {
      execOut = await applyServerRequestDecisionSideEffects({
        db,
        settings,
        decidedRequest: effectiveReq,
        decision: isUpdateAttributes ? 'update_attributes' : (isAdminApproved ? 'approve' : (cleanStatus === 'cancelled' ? 'cancel' : 'reject')),
        overrides: mergedOverrides,
        actorName,
        actorRole,
        decidedVia: 'sync_push',
        nowIso: syncNowIso,
        touchedSlices: pushTouchedSlices
      });
    }

    settings._requestsUpdatedAt = syncNowIso;
    settings.updatedAt = syncNowIso;

    const touchedSlicesMap = { _requestsUpdatedAt: syncNowIso };
    for (const sName of pushTouchedSlices) {
      if (settings[sName] !== undefined) touchedSlicesMap[sName] = settings[sName];
    }
    if (execOut.touchedSlices) {
      for (const sName of execOut.touchedSlices) {
        if (settings[sName] !== undefined) touchedSlicesMap[sName] = settings[sName];
      }
    }

    const dRes = execOut.deltaResult || {};
    const allRemovedAdjIds = Array.isArray(dRes.removedAdjustmentIds) ? dRes.removedAdjustmentIds.map(String) : [];
    const adjustmentSyncDelta = (dRes.changedAdjustments?.length > 0 || allRemovedAdjIds.length > 0)
      ? { upserts: dRes.changedAdjustments || [], deleteIds: allRemovedAdjIds }
      : null;

    await saveTargetedSlicesToStorage({
      db,
      redis,
      storageKey,
      existingState: settings,
      touchedSlicesMap,
      adjustmentSyncDelta,
      clientIp: 'sync-push',
      syncLogAction: isUpdateAttributes ? 'PUSH_UPDATE_ATTRIBUTES' : 'PUSH_DECIDE_REQUEST',
      invalidatePayrollCache: invalidatePayrollSnapshotCache
    });

    const finalPushReq = execOut.decidedRequest || effectiveReq;
    const updatedSlicesDelta = {
      requests: finalPushReq ? [finalPushReq] : [],
      ...(dRes.changedAdjustments?.length ? { adjustments: dRes.changedAdjustments } : {}),
      ...(dRes.changedShifts?.length ? { shifts: dRes.changedShifts } : {}),
      ...(dRes.changedLateIncidents?.length ? { lateIncidents: dRes.changedLateIncidents } : {}),
      ...(dRes.changedEmployees?.length ? { employees: dRes.changedEmployees } : {}),
      ...(dRes.changedLeaveRequests?.length ? { leaveRequests: dRes.changedLeaveRequests } : {}),
      ...(dRes.changedLeaveHistory?.length ? { leaveHistory: dRes.changedLeaveHistory } : {}),
      ...(dRes.changedPermissionRequests?.length ? { permissionRequests: dRes.changedPermissionRequests } : {}),
      ...(dRes.changedLoans?.length ? { loans: dRes.changedLoans } : {}),
      ...(allRemovedAdjIds.length ? { deletedIds: allRemovedAdjIds, _removedAdjustmentIds: allRemovedAdjIds } : {})
    };

    return { effectiveReq: finalPushReq, updatedSlicesDelta };
  });

  const savedReqPayload = pushSyncRes?.effectiveReq || curPayload;
  await db.query(
    `UPDATE public.requests
     SET status = COALESCE($1::text, status),
         payload = $2::jsonb,
         completed_at = CASE WHEN $1::text IN ('APPROVED', 'REJECTED', 'COMPLETED', 'CANCELLED', 'MODIFIED', 'OVERRIDDEN') THEN NOW() ELSE completed_at END,
         updated_at = NOW()
     WHERE id = ANY($3::text[])`,
    [isUpdateAttributes ? null : String(savedReqPayload.status || newStatus).toUpperCase(), JSON.stringify(savedReqPayload), Array.from(idVars)]
  );

  if (io) {
    io.emit('request:updated', {
      requestId: reqId,
      id: reqId,
      status: isUpdateAttributes ? (savedReqPayload.status || cleanStatus) : cleanStatus,
      adminApproved: isAdminApproved,
      branchApproved: Boolean(savedReqPayload.branchApproved),
      request: savedReqPayload,
      updatedAt: syncNowIso
    });
    if (pushSyncRes?.updatedSlicesDelta) {
      emitTargetedDeltaEvents(io, pushSyncRes.updatedSlicesDelta, syncNowIso);
    }
  }

  return {
    blocked: false,
    reqId,
    fromStatus,
    newStatus: isUpdateAttributes ? String(savedReqPayload.status || newStatus).toUpperCase() : newStatus,
    bId,
    actorName,
    actorRole,
    comment,
    effectiveReq: savedReqPayload
  };
}

export async function flushTenantRequestBatches({
  queue,
  defaultKey = 'pharmacy-tracker-data',
  db = null,
  redis = null,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveTargetedSlicesToStorage,
  invalidatePayrollSnapshotCache = null,
  io = null,
  serverTerminalStatuses = TERMINAL_STATUS_SET
}) {
  if (!Array.isArray(queue) || queue.length === 0) return;
  const batch = queue.splice(0, queue.length);
  const byTenant = new Map();
  for (const item of batch) {
    const tKey = String(item?.key || defaultKey || 'pharmacy-tracker-data');
    if (!byTenant.has(tKey)) byTenant.set(tKey, []);
    byTenant.get(tKey).push(item);
  }

  const sortByDateDesc = (a, b) => {
    const tA = new Date(a.createdAt || a.created_at || a.date || 0).getTime();
    const tB = new Date(b.createdAt || b.created_at || b.date || 0).getTime();
    return tB - tA;
  };

  for (const [targetKey, tenantItems] of byTenant.entries()) {
    const saveRes = await withSettingsWriteLock(targetKey, async () => {
      const settings = await getSettingsFromStorage(targetKey);
      if (!settings || typeof settings !== 'object') return null;

      const reqMap = new Map((settings.requests || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));
      const leaveMap = new Map((settings.leaveRequests || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));
      const loansMap = new Map((settings.loans || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));
      const swapsMap = new Map((settings.shiftSwaps || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));
      const resMap = new Map((settings.resignationRequests || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));
      const permMap = new Map((settings.permissionRequests || []).filter((r) => r && r.id).map((r) => [String(r.id), r]));

      const touchedKeys = new Set(['requests', '_requestsUpdatedAt']);
      const newNotifs = [];

      for (const item of tenantItems) {
        if (item.request && item.request.id) {
          let r = item.request;
          const rId = String(r.id);
          const existingR = reqMap.get(rId) || leaveMap.get(rId) || loansMap.get(rId) || swapsMap.get(rId) || resMap.get(rId) || permMap.get(rId);
          if (existingR && (existingR.adminApproved === true || serverTerminalStatuses.has(String(existingR.status).toLowerCase()) || existingR.isCancelled === true)) {
            r = {
              ...r,
              status: existingR.status,
              adminApproved: existingR.adminApproved,
              decisionRevision: existingR.decisionRevision,
              approvedAt: existingR.approvedAt || r.approvedAt,
              approvedBy: existingR.approvedBy || r.approvedBy,
              rejectedAt: existingR.rejectedAt || r.rejectedAt,
              rejectedBy: existingR.rejectedBy || r.rejectedBy,
              branchApproved: existingR.branchApproved !== undefined ? existingR.branchApproved : r.branchApproved,
              updatedAt: existingR.updatedAt || new Date().toISOString()
            };
          }
          reqMap.set(rId, r);

          const cleanItemType = String(r.type || '').trim().toLowerCase();
          const cleanItemLeaveType = String(r.leaveType || '').trim().toLowerCase();
          const isItemLeave = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'unpaid_leave', 'casual_leave', 'annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(cleanItemType) || Boolean(cleanItemLeaveType) || String(rId).startsWith('req_leave_');
          if (isItemLeave) {
            leaveMap.set(rId, { ...r, type: 'leave', leaveType: r.leaveType || 'annual' });
            touchedKeys.add('leaveRequests');
          } else if (['loan', 'advance', 'meds', 'credit_medicine'].includes(cleanItemType)) {
            loansMap.set(rId, { ...r, type: r.type || 'loan' });
            touchedKeys.add('loans');
          } else if (['swap', 'shift_swap'].includes(cleanItemType)) {
            swapsMap.set(rId, { ...r, type: 'swap' });
            touchedKeys.add('shiftSwaps');
          } else if (['resignation', 'resignation_request'].includes(cleanItemType)) {
            resMap.set(rId, { ...r, type: 'resignation' });
            touchedKeys.add('resignationRequests');
          } else if (['permission', 'permission_request'].includes(cleanItemType)) {
            permMap.set(rId, { ...r, type: 'permission' });
            touchedKeys.add('permissionRequests');
          }
        }
        if (item.notification && item.notification.id) newNotifs.push(item.notification);
      }

      settings.requests = Array.from(reqMap.values()).sort(sortByDateDesc);
      settings.leaveRequests = Array.from(leaveMap.values()).sort(sortByDateDesc);
      settings.loans = Array.from(loansMap.values()).sort(sortByDateDesc);
      settings.shiftSwaps = Array.from(swapsMap.values()).sort(sortByDateDesc);
      settings.resignationRequests = Array.from(resMap.values()).sort(sortByDateDesc);
      settings.permissionRequests = Array.from(permMap.values()).sort(sortByDateDesc);

      if (newNotifs.length > 0) {
        const notifMap = new Map();
        for (const n of newNotifs) if (n?.id) notifMap.set(String(n.id), n);
        for (const n of (settings.notifications || [])) if (n?.id && !notifMap.has(String(n.id))) notifMap.set(String(n.id), n);
        settings.notifications = Array.from(notifMap.values()).slice(0, 300);
        touchedKeys.add('notifications');
      }

      const nowIso = new Date().toISOString();
      settings._requestsUpdatedAt = nowIso;
      const touchedSlicesMap = { _requestsUpdatedAt: nowIso };
      for (const k of touchedKeys) {
        if (settings[k] !== undefined) touchedSlicesMap[k] = settings[k];
      }

      return await saveTargetedSlicesToStorage({
        db,
        redis,
        storageKey: targetKey,
        existingState: settings,
        touchedSlicesMap,
        clientIp: 'batch-worker',
        syncLogAction: 'BATCH_SUBMIT_REQUEST',
        invalidatePayrollCache: invalidatePayrollSnapshotCache
      });
    });

      if (saveRes && io) {
      io.emit('requests:batch_saved', {
        key: targetKey,
        count: tenantItems.length,
        version: saveRes.version,
        updated_at: saveRes.updated_at
      });
    }
  }
}

/**
 * المعالج الذري للاعتماد أو الرفض الجماعي للطلبات في قفل تزامن واحد وحفظ واحد (< 35ms للدفعة)
 */
export async function handleAtomicBatchRequestDecide(req, res, deps) {
  const {
    db,
    redis = null,
    io,
    verifyClientRequest,
    getAuthFromReq,
    resolveTenantStorageKey,
    withSettingsWriteLock,
    getSettingsFromStorage,
    saveTargetedSlicesToStorage,
    invalidatePayrollSnapshotCache,
    resolveVerifiedActorContext,
    enforceDecisionRBAC,
    sanitizeIncomingRequestForActor,
    getServerDecisionRevision = (it) => Number(it?.decisionRevision || 0),
    outboxManager = null,
    unifiedIntegrationEngine = null
  } = deps;

  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const {
      items = [],
      decision = 'approve',
      actorName = 'الإدارة',
      reason = '',
      originClientId = null
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'Missing items array for batch decision' });
    }

    const key = resolveTenantStorageKey(req, req.body?.key);
    const decideAuthUser = getAuthFromReq(req);
    const decideClientIp = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || req.ip || '';
    const decideIsInternalIp = decideClientIp.includes('127.0.0.1') || decideClientIp.includes('::1') || decideClientIp === 'localhost' || decideClientIp.startsWith('172.') || decideClientIp.startsWith('10.');
    const nowIso = new Date().toISOString();

    const batchOutcome = await withSettingsWriteLock(key, async () => {
      const settings = await getSettingsFromStorage(key);
      if (!settings || typeof settings !== 'object') {
        throw Object.assign(new Error('تعذر تحميل حالة النظام الحالية'), { statusCode: 500 });
      }

      const verifiedActor = resolveVerifiedActorContext({
        req,
        authUser: decideAuthUser,
        body: req.body,
        settings,
        isInternalIp: decideIsInternalIp
      });

      const serverTouchedSlices = new Set(['requests']);
      const deltaBuckets = {
        requests: [],
        adjustments: [],
        shifts: [],
        lateIncidents: [],
        employees: [],
        leaveRequests: [],
        leaveHistory: [],
        permissionRequests: [],
        loans: [],
        shiftSwaps: [],
        resignationRequests: [],
        deletedIds: []
      };
      const removedAdjIdsAll = new Set();
      const decidedResults = [];
      const rejectedItems = [];

      const findInSettings = (sObj, idVars) => {
        const pools = ['requests', 'permissionRequests', 'permissions', 'leaveRequests', 'loans', 'shiftSwaps', 'resignationRequests', 'leaveHistory'];
        for (const arrName of pools) {
          if (!Array.isArray(sObj?.[arrName])) continue;
          const hit = sObj[arrName].find((item) => {
            if (!item || !item.id) return false;
            const iId = String(item.id);
            const iRaw = iId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_|lhist_)/, '');
            return idVars.has(iId) || idVars.has(iRaw) || (item.originalRequestId && idVars.has(String(item.originalRequestId)));
          });
          if (hit) return hit;
        }
        return null;
      };

      for (const rawItem of items) {
        const targetId = String(rawItem?.requestId || rawItem?.id || rawItem?.request?.id || '').trim();
        if (!targetId) continue;
        const itemDecision = String(rawItem?.decision || decision || 'approve').toLowerCase();
        const explicitStatus = String(rawItem?.newStatus || rawItem?.status || (itemDecision === 'reject' ? 'rejected' : 'approved')).toLowerCase();
        const idVariations = buildDecideIdVariations(targetId);
        const existingBeforePatch = findInSettings(settings, idVariations);
        let reqItem = rawItem?.request || existingBeforePatch;

        const rbacCheck = enforceDecisionRBAC({
          verifiedActor,
          decision: itemDecision,
          existingRequest: existingBeforePatch,
          incomingRequest: reqItem,
          explicitStatus,
          settings
        });
        if (!rbacCheck.allowed) {
          rejectedItems.push({ requestId: targetId, error: rbacCheck.error, statusCode: rbacCheck.statusCode || 403 });
          continue;
        }

        const effectiveRole = verifiedActor.verifiedRole === 'owner'
          ? 'owner'
          : (rbacCheck.forceRole || verifiedActor.verifiedRole || 'employee');
        const frozenGuard = enforceFrozenCycleRequestGuard({
          request: existingBeforePatch || reqItem,
          updates: reqItem || {},
          orgSettings: settings?.orgSettings || {},
          verifiedRole: effectiveRole
        });
        if (!frozenGuard.allowed) {
          rejectedItems.push({ requestId: targetId, error: frozenGuard.error, statusCode: frozenGuard.statusCode || 403 });
          continue;
        }

        const isBranchRole = effectiveRole === 'branch' || effectiveRole === 'branch_manager' || (!verifiedActor.isVerifiedAdminOrOwner && rawItem?.branchApproved !== undefined);
        if (isBranchRole && reqItem && typeof reqItem === 'object') {
          reqItem = sanitizeIncomingRequestForActor({
            incomingReq: reqItem,
            existingReq: existingBeforePatch,
            verifiedActor,
            settings
          });
        }

        let resolvedActorName = rawItem?.actorName || actorName;
        if (isBranchRole) {
          if (!resolvedActorName || ['الإدارة', 'الادارة', 'admin', 'مدير الفرع', ''].includes(resolvedActorName.trim())) {
            resolvedActorName = reqItem?.branchApproverName || 'مدير الفرع';
          }
        } else if (!resolvedActorName || ['الإدارة', 'الادارة', 'admin', ''].includes(resolvedActorName.trim())) {
          resolvedActorName = reqItem?.approvedBy || verifiedActor.actorName || 'د/ سيف مقرب (المدير العام والمالك)';
        }

        const isApprove = itemDecision === 'approve' || explicitStatus === 'approved';
        const isReject = !isApprove && (itemDecision === 'reject' || explicitStatus === 'rejected');
        const finalBranchApproved = isBranchRole ? Boolean(isApprove) : Boolean(isApprove || existingBeforePatch?.branchApproved);
        const finalBranchDecision = isApprove ? 'approved' : (isReject ? 'rejected' : null);
        const allowBranchAuto = isBranchRole && isApprove && !rbacCheck.forcePendingAdmin && rbacCheck.policy && rbacCheck.policy.requiresAdmin === false;
        const finalAdminApproved = isBranchRole
          ? Boolean(existingBeforePatch?.adminApproved === true || allowBranchAuto)
          : Boolean(isApprove);
        const finalStatus = isBranchRole
          ? (finalAdminApproved ? 'approved' : 'pending_admin')
          : (isApprove ? 'approved' : 'rejected');

        let matched = false;
        const patchArr = (arrName) => {
          if (!Array.isArray(settings[arrName])) return;
          let arrMatched = false;
          settings[arrName] = settings[arrName].map((it) => {
            if (!it) return it;
            const iId = String(it.id || '');
            const iRaw = iId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
            if (!idVariations.has(iId) && !idVariations.has(iRaw)) return it;
            matched = true;
            arrMatched = true;
            const nextRev = Math.max(getServerDecisionRevision(reqItem), getServerDecisionRevision(it) + 1);
            const updated = {
              ...it,
              ...(reqItem && typeof reqItem === 'object' ? reqItem : {}),
              id: it.id,
              status: finalStatus,
              adminApproved: finalAdminApproved,
              branchApproved: finalBranchApproved,
              ...(finalBranchDecision ? { branchDecision: finalBranchDecision } : {}),
              decisionRevision: nextRev,
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso
            };
            if (isBranchRole) {
              if (isApprove) {
                updated.branchRejected = false;
                updated.branchApprovedAt = updated.branchApprovedAt || nowIso;
                updated.branchApproverName = resolvedActorName;
                updated.branchAutoApprovedByAdmin = false;
              } else if (isReject) {
                updated.branchRejected = true;
                updated.branchRejectedAt = updated.branchRejectedAt || nowIso;
                updated.branchRejecterName = resolvedActorName;
              }
            }
            if (finalAdminApproved) {
              updated.isCancelled = false;
              updated.waived = false;
              updated.cancelledAt = null;
              updated.waivedAt = null;
              updated.approvedAt = it.approvedAt || reqItem?.approvedAt || nowIso;
              updated.approvedBy = it.approvedBy || resolvedActorName;
              if (!isBranchRole && !updated.branchApprovedAt && !updated.submittedByBranchManager) {
                updated.branchAutoApprovedByAdmin = true;
              }
            } else if (isReject && !isBranchRole) {
              updated.rejectedAt = updated.rejectedAt || nowIso;
              updated.rejectedBy = resolvedActorName;
              if (rawItem?.reason || reason) updated.rejectionReason = rawItem?.reason || reason;
            }
            if (arrName !== 'requests' && Array.isArray(deltaBuckets[arrName])) {
              deltaBuckets[arrName].push(updated);
            }
            return updated;
          });
          if (arrMatched) serverTouchedSlices.add(arrName);
        };

        ['requests', 'leaveRequests', 'leaveHistory', 'loans', 'shiftSwaps', 'resignationRequests', 'permissionRequests', 'permissions'].forEach(patchArr);

        if (!matched && reqItem && reqItem.id) {
          const freshItem = {
            ...reqItem,
            status: finalStatus,
            adminApproved: finalAdminApproved,
            branchApproved: finalBranchApproved,
            ...(finalBranchDecision ? { branchDecision: finalBranchDecision } : {}),
            decisionRevision: Math.max(getServerDecisionRevision(reqItem), 1),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso
          };
          const targetArrName = freshItem.type === 'leave' || freshItem.leaveType ? 'leaveRequests'
            : freshItem.type === 'loan' ? 'loans'
              : freshItem.type === 'swap' || freshItem.swapType ? 'shiftSwaps'
                : freshItem.type === 'resignation' ? 'resignationRequests' : 'requests';
          if (!Array.isArray(settings[targetArrName])) settings[targetArrName] = [];
          settings[targetArrName] = [freshItem, ...settings[targetArrName].filter((x) => x && !idVariations.has(String(x.id)))];
          serverTouchedSlices.add(targetArrName);
        }

        const canonicalReq = findInSettings(settings, idVariations) || reqItem;
        const canApplySideEffects = verifiedActor.isVerifiedAdminOrOwner || Boolean(rbacCheck.policy && rbacCheck.policy.requiresAdmin === false && finalAdminApproved);
        let execOut = { touchedSlices: [], decidedRequest: canonicalReq, deltaResult: {} };
        if (canApplySideEffects && canonicalReq && (finalAdminApproved || (!isBranchRole && isReject))) {
          execOut = await applyServerRequestDecisionSideEffects({
            db,
            settings,
            decidedRequest: canonicalReq,
            decision: finalAdminApproved ? 'approve' : 'reject',
            overrides: { ...(rawItem?.overrides || {}), ...(reason ? { adminNotes: reason } : {}) },
            actorName: resolvedActorName,
            actorRole: isBranchRole ? 'branch' : effectiveRole,
            decidedVia: 'api_decide_batch',
            nowIso,
            touchedSlices: serverTouchedSlices
          });
        }

        const dRes = execOut.deltaResult || {};
        if (Array.isArray(dRes.changedAdjustments)) deltaBuckets.adjustments.push(...dRes.changedAdjustments);
        if (Array.isArray(dRes.changedShifts)) deltaBuckets.shifts.push(...dRes.changedShifts);
        if (Array.isArray(dRes.changedLateIncidents)) deltaBuckets.lateIncidents.push(...dRes.changedLateIncidents);
        if (Array.isArray(dRes.changedEmployees)) deltaBuckets.employees.push(...dRes.changedEmployees);
        if (Array.isArray(dRes.changedLeaveRequests)) deltaBuckets.leaveRequests.push(...dRes.changedLeaveRequests);
        if (Array.isArray(dRes.changedLeaveHistory)) deltaBuckets.leaveHistory.push(...dRes.changedLeaveHistory);
        if (Array.isArray(dRes.changedPermissionRequests)) deltaBuckets.permissionRequests.push(...dRes.changedPermissionRequests);
        if (Array.isArray(dRes.changedLoans)) deltaBuckets.loans.push(...dRes.changedLoans);
        if (Array.isArray(dRes.removedAdjustmentIds)) {
          dRes.removedAdjustmentIds.forEach((rid) => {
            if (rid) {
              removedAdjIdsAll.add(String(rid));
              deltaBuckets.deletedIds.push(String(rid));
            }
          });
        }

        const finalReqSnap = execOut.decidedRequest || canonicalReq;
        if (finalReqSnap) deltaBuckets.requests.push(finalReqSnap);
        decidedResults.push({
          requestId: targetId,
          status: finalStatus,
          adminApproved: finalAdminApproved,
          branchApproved: finalBranchApproved,
          request: finalReqSnap
        });

        if (db && finalReqSnap) {
          db.query(
            `UPDATE public.requests
             SET request_type = COALESCE($1::text, request_type),
                 status = COALESCE($2::text, status),
                 payload = COALESCE($3::jsonb, payload),
                 completed_at = CASE WHEN $2::text IN ('APPROVED', 'REJECTED', 'COMPLETED', 'CANCELLED', 'MODIFIED', 'OVERRIDDEN') THEN NOW() ELSE completed_at END,
                 updated_at = NOW()
             WHERE id = ANY($4::text[])`,
            [finalReqSnap.type ? String(finalReqSnap.type) : null, String(finalStatus).toUpperCase(), JSON.stringify(finalReqSnap), Array.from(idVariations)]
          ).catch(() => { });
        }
      }

      if (decidedResults.length === 0 && rejectedItems.length > 0) {
        return { rejected: true, statusCode: rejectedItems[0].statusCode || 403, body: { success: false, error: rejectedItems[0].error, rejectedItems } };
      }

      settings._requestsUpdatedAt = nowIso;
      settings.updatedAt = nowIso;
      const touchedSlicesMap = { _requestsUpdatedAt: nowIso };
      for (const sName of serverTouchedSlices) {
        if (settings[sName] !== undefined) touchedSlicesMap[sName] = settings[sName];
      }

      const adjustmentSyncDelta = (deltaBuckets.adjustments.length > 0 || removedAdjIdsAll.size > 0)
        ? { upserts: deltaBuckets.adjustments, deleteIds: Array.from(removedAdjIdsAll) }
        : null;

      const saveRes = await saveTargetedSlicesToStorage({
        db,
        redis,
        storageKey: key,
        existingState: settings,
        touchedSlicesMap,
        adjustmentSyncDelta,
        clientIp: req.ip || 'request-decide-batch',
        syncLogAction: 'BATCH_DECIDE_REQUEST',
        invalidatePayrollCache: invalidatePayrollSnapshotCache
      });

      const updatedSlicesDelta = {};
      for (const [bKey, bArr] of Object.entries(deltaBuckets)) {
        if (Array.isArray(bArr) && bArr.length > 0) {
          if (bKey === 'deletedIds') {
            updatedSlicesDelta.deletedIds = Array.from(new Set(bArr));
          } else {
            const dedup = new Map();
            bArr.forEach((it) => { if (it && it.id) dedup.set(String(it.id), it); });
            updatedSlicesDelta[bKey] = Array.from(dedup.values());
          }
        }
      }

      return {
        rejected: false,
        newVer: saveRes.version,
        decidedResults,
        rejectedItems,
        updatedSlicesDelta
      };
    });

    if (batchOutcome?.rejected) {
      return res.status(batchOutcome.statusCode || 403).json(batchOutcome.body);
    }

    if (io) {
      for (const resItem of batchOutcome.decidedResults) {
        io.emit('request:updated', {
          requestId: resItem.requestId,
          id: resItem.requestId,
          decision,
          status: resItem.status,
          adminApproved: resItem.adminApproved,
          branchApproved: resItem.branchApproved,
          request: resItem.request,
          updatedAt: nowIso,
          ...(originClientId ? { clientId: originClientId, originClientId } : {}),
          timestamp: nowIso
        });
      }
      emitTargetedDeltaEvents(io, batchOutcome.updatedSlicesDelta, nowIso, originClientId);
    }

    if (unifiedIntegrationEngine?.publishEvent) {
      try {
        unifiedIntegrationEngine.publishEvent('REQUESTS_BATCH_DECIDED', {
          count: batchOutcome.decidedResults.length,
          decision,
          timestamp: nowIso
        });
      } catch { }
    }
    if (outboxManager?.enqueueEvent && batchOutcome.decidedResults.length > 0) {
      outboxManager.enqueueEvent(
        db,
        'REQUESTS_BATCH_DECIDED',
        'REQUEST',
        batchOutcome.decidedResults.map((r) => r.requestId).join(',').slice(0, 120),
        { count: batchOutcome.decidedResults.length, decision, timestamp: nowIso }
      ).catch(() => { });
    }

    return res.json({
      success: true,
      processedCount: batchOutcome.decidedResults.length,
      rejectedItems: batchOutcome.rejectedItems,
      results: batchOutcome.decidedResults,
      updatedSlicesDelta: batchOutcome.updatedSlicesDelta,
      version: batchOutcome.newVer,
      updated_at: nowIso
    });
  } catch (err) {
    console.error('[API /requests/decide-batch Error]:', err);
    return res.status(err?.statusCode || 500).json({ success: false, error: err.message });
  }
}
