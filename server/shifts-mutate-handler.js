/**
 * server/shifts-mutate-handler.js
 * المعالج الذري المركزي لعمليات البصمات والورديات (POST /api/shifts/mutate)
 * والاستعلام المفهرس عن بصمات الموظف (GET /api/shifts/employee/:empId)
 * يمنع ارتداد التعديلات عبر decision_revision المتزايد، حارس الدورات المجمدة، إسقاط public.shift_entries، وبث الدلتا فقط.
 */

import { enforceFrozenCycleRequestGuard } from './request-attributes-core.js';
import { queryEmployeeShiftsFromProjection } from './targeted-storage.js';
import { evaluateShiftFixedHoursDeficit } from './fixed-salary-helpers.js';

const recentMutationCache = new Map();
const MAX_MUTATION_CACHE = 400;

function recordMutationCache(cacheKey, payload) {
  if (!cacheKey) return;
  if (recentMutationCache.size >= MAX_MUTATION_CACHE) {
    const oldestKey = recentMutationCache.keys().next().value;
    if (oldestKey) recentMutationCache.delete(oldestKey);
  }
  recentMutationCache.set(cacheKey, payload);
}

function appendAuditTrail(shiftObj, entry) {
  const prev = Array.isArray(shiftObj?.actionHistory) ? shiftObj.actionHistory : [];
  return [...prev.slice(-14), entry];
}

function isEmpShiftMatch(shift, empIdStr, empCodeStr) {
  if (!shift) return false;
  const sEmpId = String(shift.employeeId || '');
  const sEmpCode = String(shift.employeeCode || '');
  return (
    (empIdStr && (sEmpId === empIdStr || sEmpCode === empIdStr)) ||
    (empCodeStr && (sEmpId === empCodeStr || sEmpCode === empCodeStr))
  );
}

function cleanOvertimeNote(rawNote, mode, otHours, regHours) {
  const cleaned = String(rawNote || '')
    .replace(/⏳?\s*إضافي قيد الاعتماد\s*(\(\+?[0-9.]+\s*س\))?/g, '')
    .replace(/قيد الاعتماد/g, '')
    .trim();
  if (mode === 'approved') {
    return cleaned
      ? `${cleaned} | ✅ إضافي معتمد (+${otHours} س)`
      : `✅ ساعات عمل وإضافي معتمد (أساسي: ${regHours} س + إضافي: ${otHours} س)`;
  }
  return cleaned
    ? `${cleaned} | ❌ تم رفض الساعات الإضافية (+${otHours} س)`
    : `ساعات الوردية الأساسية (${regHours} س) — ❌ تم رفض الساعات الإضافية (+${otHours} س) بواسطة الإدارة العليا`;
}

function emitShiftDeltaEvents(io, {
  modifiedShifts = [],
  deletedShiftIds = [],
  modifiedRequests = [],
  deletedRequestIds = [],
  modifiedPermissions = [],
  lateIncidents = null,
  activeShifts = null,
  endedEmpIds = null,
  addedDeletedIds = [],
  employeeId = '',
  action = 'MUTATE',
  version = 1,
  nowIso = new Date().toISOString()
}) {
  if (!io) return;

  for (const s of modifiedShifts) {
    if (!s || !s.id) continue;
    io.emit('entity:changed', {
      entityType: 'shifts',
      entityId: String(s.id),
      data: s,
      action: 'update',
      timestamp: nowIso
    });
  }

  for (const delId of deletedShiftIds) {
    if (!delId) continue;
    io.emit('entity:changed', {
      entityType: 'shifts',
      entityId: String(delId),
      data: { id: String(delId) },
      action: 'delete',
      timestamp: nowIso
    });
  }

  for (const r of modifiedRequests) {
    if (!r || !r.id) continue;
    io.emit('entity:changed', {
      entityType: 'requests',
      entityId: String(r.id),
      data: r,
      action: 'update',
      timestamp: nowIso
    });
  }

  for (const rId of deletedRequestIds) {
    if (!rId) continue;
    io.emit('entity:changed', {
      entityType: 'requests',
      entityId: String(rId),
      data: { id: String(rId) },
      action: 'delete',
      timestamp: nowIso
    });
  }

  for (const p of modifiedPermissions) {
    if (!p || !p.id) continue;
    io.emit('entity:changed', {
      entityType: 'permissions',
      entityId: String(p.id),
      data: p,
      action: 'update',
      timestamp: nowIso
    });
  }

  if (Array.isArray(lateIncidents)) {
    for (const inc of lateIncidents) {
      if (!inc || !inc.id) continue;
      io.emit('entity:changed', {
        entityType: 'lateIncidents',
        entityId: String(inc.id),
        data: inc,
        action: 'update',
        timestamp: nowIso
      });
    }
  }

  if (activeShifts && typeof activeShifts === 'object') {
    io.emit('entity:changed', {
      entityType: 'activeShifts',
      entityId: 'all',
      data: activeShifts,
      action: 'update',
      timestamp: nowIso
    });
  }

  if (Array.isArray(endedEmpIds)) {
    io.emit('entity:changed', {
      entityType: '_endedShiftEmpIds',
      entityId: 'all',
      data: endedEmpIds,
      action: 'update',
      timestamp: nowIso
    });
  }

  if (addedDeletedIds.length > 0) {
    io.emit('entity:changed', {
      entityType: '_deletedIds',
      entityId: 'all',
      data: addedDeletedIds,
      action: 'append',
      timestamp: nowIso
    });
  }

  io.emit('shift:mutated', {
    employeeId: String(employeeId || ''),
    action,
    modifiedShiftIds: modifiedShifts.map((s) => String(s.id)).filter(Boolean),
    deletedShiftIds: deletedShiftIds.map(String),
    version,
    timestamp: nowIso
  });
}

export async function executeShiftMutationCore({
  body = {},
  storageKey = 'pharmacy-tracker-data',
  req = null,
  authUser = null,
  isInternalIp = false,
  clientIp = '127.0.0.1',
  db,
  redis = null,
  io = null,
  withSettingsWriteLock,
  getSettingsFromStorage,
  saveTargetedSlicesToStorage,
  invalidatePayrollSnapshotCache,
  resolveVerifiedActorContext,
  getServerDecisionRevision = (it) => Number(it?.decisionRevision || 0)
}) {
  const {
    action = 'UPSERT_SHIFT',
    employeeId = '',
    employeeCode = '',
    shiftPatch = null,
    shiftId = '',
    date = '',
    timeIn = '',
    tombstones = [],
    targets = [],
    overtimeDecision = 'approved',
    updatedRequestsDelta = [],
    updatedPermissionsDelta = [],
    updatedIncidentsDelta = [],
    updatedEmployeeShifts = null,
    updatedEmployeeIncidents = null,
    updatedEmployeeRequests = null,
    clearActiveShift = false,
    expectedRevision = null,
    clientMutationId = ''
  } = body || {};

  const actionNorm = String(action || '').toUpperCase().trim();
  const mutationCacheKey = clientMutationId ? `${storageKey}:${clientMutationId}` : '';

  if (mutationCacheKey && recentMutationCache.has(mutationCacheKey)) {
    return { ...recentMutationCache.get(mutationCacheKey), replayed: true };
  }

  const outcome = await withSettingsWriteLock(storageKey, async () => {
    const existing = (await getSettingsFromStorage(storageKey)) || {};
    if (!Array.isArray(existing.shifts)) existing.shifts = [];
    if (!Array.isArray(existing.requests)) existing.requests = [];
    if (!Array.isArray(existing.permissions)) existing.permissions = [];
    if (!Array.isArray(existing.lateIncidents)) existing.lateIncidents = [];
    if (!Array.isArray(existing._deletedIds)) existing._deletedIds = [];

    const verifiedActor = typeof resolveVerifiedActorContext === 'function'
      ? resolveVerifiedActorContext({ req, authUser, body, settings: existing, isInternalIp })
      : { verifiedRole: 'admin', isVerifiedAdminOrOwner: true, actorName: 'الإدارة العليا' };

    if (!verifiedActor.isVerifiedAdminOrOwner && !isInternalIp) {
      return {
        blocked: true,
        statusCode: 403,
        code: 'FORBIDDEN_ROLE',
        error: 'غير مصرح: تعديل أو اعتماد سجل البصمات يقتصر على الإدارة العليا أو المالك.'
      };
    }

    // فحص حارس الدورة المجمدة لجميع التواريخ المتأثرة (بما فيها التاريخ السابق عند ترحيل الوردية تشغيلياً)
    const candidateDates = new Set();
    if (date) candidateDates.add(String(date).slice(0, 10));
    if (body?.previousDate) candidateDates.add(String(body.previousDate).slice(0, 10));
    if (shiftPatch?.date) candidateDates.add(String(shiftPatch.date).slice(0, 10));
    if (shiftPatch?.actualPunchDate) candidateDates.add(String(shiftPatch.actualPunchDate).slice(0, 10));
    if (Array.isArray(targets)) {
      targets.forEach((t) => { if (t?.date) candidateDates.add(String(t.date).slice(0, 10)); });
    }
    if (Array.isArray(updatedEmployeeShifts)) {
      updatedEmployeeShifts.forEach((s) => { if (s?.date) candidateDates.add(String(s.date).slice(0, 10)); });
    }
    for (const dStr of candidateDates) {
      const cycleCheck = enforceFrozenCycleRequestGuard({
        request: { date: dStr },
        orgSettings: existing.orgSettings || {},
        verifiedRole: verifiedActor.verifiedRole
      });
      if (!cycleCheck.allowed) {
        return {
          blocked: true,
          statusCode: cycleCheck.statusCode || 403,
          code: 'CYCLE_FROZEN',
          error: cycleCheck.error
        };
      }
    }

    const nowIso = new Date().toISOString();
    const actorName = body?.actorName || verifiedActor?.actorName || (verifiedActor.verifiedRole === 'owner' ? 'المالك' : 'الإدارة العليا');
    const empIdStr = String(employeeId || shiftPatch?.employeeId || '');
    const empCodeStr = String(employeeCode || shiftPatch?.employeeCode || '');

    const touchedSlicesMap = {};
    const modifiedShifts = [];
    const deletedShiftIds = [];
    const modifiedRequests = [];
    const deletedRequestIds = [];
    const modifiedPermissions = [];
    const modifiedIncidents = [];
    const addedDeletedIds = [];

    if (actionNorm === 'UPSERT_SHIFT' || actionNorm === 'CLOSE_LIVE_SHIFT') {
      if (!shiftPatch || typeof shiftPatch !== 'object') {
        return { blocked: true, statusCode: 400, code: 'INVALID_PAYLOAD', error: 'بيانات الوردية مطلوبة' };
      }

      const targetId = String(shiftPatch.id || shiftId || `punch_manual_${Date.now()}`);
      const exIdx = existing.shifts.findIndex((s) => s && String(s.id) === targetId);
      const exShift = exIdx >= 0 ? existing.shifts[exIdx] : null;
      const exRev = getServerDecisionRevision(exShift);
      const inRev = getServerDecisionRevision(shiftPatch);

      if (expectedRevision !== null && expectedRevision !== undefined && exRev > Number(expectedRevision)) {
        return {
          blocked: true,
          statusCode: 409,
          code: 'REVISION_CONFLICT',
          currentRevision: exRev,
          error: 'تم تحديث هذه البصمة بقرار أحدث على جهاز آخر؛ يرجى مراجعة التحديث الأخير.'
        };
      }

      const nextRev = Math.max(exRev, inRev) + 1;
      const mergedShift = {
        ...(exShift || {}),
        ...shiftPatch,
        id: targetId,
        decisionRevision: nextRev,
        decisionUpdatedAt: nowIso,
        lastMutationId: clientMutationId || shiftPatch.lastMutationId || null,
        updatedAt: nowIso,
        createdAt: exShift?.createdAt || shiftPatch.createdAt || nowIso,
        ...(shiftPatch.isManual || shiftPatch.manualPunch || shiftPatch.editedByAdmin
          ? { manualApprovedAt: exShift?.manualApprovedAt || shiftPatch.manualApprovedAt || nowIso }
          : {}),
        actionHistory: appendAuditTrail(exShift || shiftPatch, {
          action: actionNorm,
          at: nowIso,
          by: actorName,
          role: verifiedActor.verifiedRole,
          rev: nextRev,
          timeIn: shiftPatch.timeIn,
          timeOut: shiftPatch.timeOut
        })
      };

      if (exIdx >= 0) {
        existing.shifts[exIdx] = mergedShift;
      } else {
        existing.shifts.unshift(mergedShift);
      }

      // تقييم عجز ساعات اليوم للراتب الثابت الأساسي (إلغاء الطلب المعلق عند الاكتمال، أو اعتماد مباشر بواسطة الإدارة)
      const isShiftCompletedForDeficit = Boolean(
        mergedShift &&
        !mergedShift.isLiveActive &&
        mergedShift.status !== 'active' &&
        mergedShift.status !== 'cancelled' &&
        !mergedShift.isCancelled &&
        ((mergedShift.timeOut && mergedShift.timeOut !== '—' && !String(mergedShift.timeOut).includes('قيد العمل')) ||
          (parseFloat(mergedShift.actualWorkedHours ?? mergedShift.netHours ?? mergedShift.hours ?? 0) || 0) > 0)
      );

      let finalMergedShift = mergedShift;
      if (isShiftCompletedForDeficit) {
        const empObj = (Array.isArray(existing.employees) ? existing.employees : []).find(
          (e) => e && ((empIdStr && (String(e.id) === empIdStr || String(e.code || '') === empIdStr)) || (empCodeStr && (String(e.id) === empCodeStr || String(e.code || '') === empCodeStr)))
        ) || null;
        const deficitEval = evaluateShiftFixedHoursDeficit({
          emp: empObj,
          shift: mergedShift,
          state: existing,
          actorContext: verifiedActor,
          isAdminDirect: Boolean(verifiedActor?.isVerifiedAdminOrOwner),
          nowIso
        });
        if (deficitEval.updatedShift) {
          finalMergedShift = deficitEval.updatedShift;
          const curIdx = existing.shifts.findIndex((s) => s && String(s.id) === targetId);
          if (curIdx >= 0) existing.shifts[curIdx] = finalMergedShift;
        }
        if (Array.isArray(deficitEval.clearedSiblingShifts) && deficitEval.clearedSiblingShifts.length > 0) {
          const sibMap = new Map(deficitEval.clearedSiblingShifts.map((s) => [String(s.id), s]));
          existing.shifts = existing.shifts.map((s) => (s && sibMap.has(String(s.id)) ? sibMap.get(String(s.id)) : s));
          deficitEval.clearedSiblingShifts.forEach((s) => modifiedShifts.push(s));
        }
        if (Array.isArray(deficitEval.supersededRequestIds) && deficitEval.supersededRequestIds.length > 0) {
          const supSet = new Set(deficitEval.supersededRequestIds.map(String));
          existing.requests = existing.requests.filter((r) => !(r && supSet.has(String(r.id))));
          deficitEval.supersededRequestIds.forEach((rid) => {
            deletedRequestIds.push(String(rid));
            addedDeletedIds.push(String(rid));
          });
          touchedSlicesMap.requests = existing.requests;
        }
        const fdhReqUpdate = deficitEval.cancelledRequest || deficitEval.createdOrUpdatedRequest;
        if (fdhReqUpdate) {
          const rIdx = existing.requests.findIndex((r) => r && String(r.id) === String(fdhReqUpdate.id));
          if (rIdx >= 0) existing.requests[rIdx] = fdhReqUpdate;
          else existing.requests.unshift(fdhReqUpdate);
          modifiedRequests.push(fdhReqUpdate);
          touchedSlicesMap.requests = existing.requests;
        }
      }

      modifiedShifts.push(finalMergedShift);
      touchedSlicesMap.shifts = existing.shifts;

      // إزالة معرّف الوردية من _deletedIds إذا كانت مضافة أو مفعّلة حديثاً
      const lowerId = targetId.toLowerCase();
      const prevDelLen = existing._deletedIds.length;
      existing._deletedIds = existing._deletedIds.filter((d) => {
        if (!d) return false;
        const ds = String(d).toLowerCase();
        return ds !== lowerId && ds !== `shift_${lowerId}` && ds !== `punch_${lowerId}`;
      });
      if (existing._deletedIds.length !== prevDelLen) {
        touchedSlicesMap._deletedIds = existing._deletedIds;
      }

      // تنظيف activeShifts عند إغلاق الوردية الحية
      if (actionNorm === 'CLOSE_LIVE_SHIFT' || clearActiveShift) {
        const nextActive = { ...(existing.activeShifts || {}) };
        if (empIdStr) delete nextActive[empIdStr];
        if (empCodeStr) delete nextActive[empCodeStr];
        Object.keys(nextActive).forEach((k) => {
          const v = nextActive[k];
          if (
            k === empIdStr ||
            (empCodeStr && k === empCodeStr) ||
            (v && (
              String(v.id) === targetId ||
              String(v.shiftId) === targetId ||
              (isEmpShiftMatch(v, empIdStr, empCodeStr) && (!shiftPatch.date || v.date === shiftPatch.date))
            ))
          ) {
            delete nextActive[k];
          }
        });
        existing.activeShifts = nextActive;
        touchedSlicesMap.activeShifts = nextActive;

        const endedSet = new Set([
          ...(Array.isArray(existing._endedShiftEmpIds) ? existing._endedShiftEmpIds : []),
          empIdStr,
          empCodeStr
        ].filter(Boolean));
        existing._endedShiftEmpIds = Array.from(endedSet);
        touchedSlicesMap._endedShiftEmpIds = existing._endedShiftEmpIds;
      } else if (shiftPatch.isLiveActive && existing.activeShifts) {
        const nextActive = { ...(existing.activeShifts || {}) };
        const curAct = nextActive[empIdStr] || (empCodeStr && nextActive[empCodeStr]);
        if (curAct && (String(curAct.shiftId) === targetId || String(curAct.id) === targetId)) {
          const updAct = {
            ...curAct,
            branchId: mergedShift.branchId,
            branchName: mergedShift.branchName,
            timeIn: mergedShift.timeIn || curAct.timeIn,
            date: mergedShift.date || curAct.date
          };
          if (empIdStr) nextActive[empIdStr] = updAct;
          if (empCodeStr) nextActive[empCodeStr] = updAct;
          existing.activeShifts = nextActive;
          touchedSlicesMap.activeShifts = nextActive;
        }
      }
    } else if (actionNorm === 'SET_OVERTIME_STATUS') {
      const targetList = Array.isArray(targets) ? targets : [];
      if (targetList.length === 0) {
        return { blocked: true, statusCode: 400, code: 'EMPTY_TARGETS', error: 'لا توجد ورديات مستهدفة' };
      }
      const isApprove = String(overtimeDecision || '').toLowerCase() !== 'rejected';
      const targetReqIds = new Set();
      const targetDates = new Set();

      for (const t of targetList) {
        if (!t) continue;
        const tId = t.shiftId ? String(t.shiftId) : '';
        const tDate = t.date ? String(t.date).slice(0, 10) : '';
        if (tDate) targetDates.add(tDate);
        if (Array.isArray(t.requestIds)) t.requestIds.forEach((rid) => rid && targetReqIds.add(String(rid)));

        const idx = existing.shifts.findIndex((s) =>
          s && (
            (tId && String(s.id) === tId) ||
            (tDate && isEmpShiftMatch(s, empIdStr, empCodeStr) && s.date === tDate && (!t.timeIn || s.timeIn === t.timeIn))
          )
        );
        if (idx >= 0) {
          const exS = existing.shifts[idx];
          const nextRev = Math.max(getServerDecisionRevision(exS), Number(t.decisionRevision || 0)) + 1;
          const otH = Number(t.overtimeHours ?? exS.overtimeHours ?? 0) || 0;
          const regH = Number(t.regularHours ?? exS.regularHours ?? exS.hours ?? 8) || 0;
          const newNote = t.note || cleanOvertimeNote(exS.notes || exS.note, isApprove ? 'approved' : 'rejected', otH, regH);

          const updatedS = isApprove
            ? {
                ...exS,
                overtimeHours: otH,
                overtimeStatus: 'approved',
                isOvertimeApproved: true,
                rejectedOvertime: false,
                adminApproved: true,
                status: exS.status === 'completed' ? 'completed' : 'approved',
                statusLabel: 'حضور معتمد (مع إضافي معتمد)',
                note: newNote,
                notes: newNote,
                approvedBy: actorName,
                approvedAt: nowIso,
                decisionRevision: nextRev,
                decisionUpdatedAt: nowIso,
                lastMutationId: clientMutationId || null,
                updatedAt: nowIso,
                actionHistory: appendAuditTrail(exS, {
                  action: 'APPROVE_OVERTIME',
                  at: nowIso,
                  by: actorName,
                  rev: nextRev,
                  overtimeHours: otH
                })
              }
            : {
                ...exS,
                hours: regH,
                netHours: regH,
                regularHours: regH,
                overtimeHours: otH,
                overtimeStatus: 'rejected',
                isOvertimeApproved: false,
                rejectedOvertime: true,
                adminApproved: t.keepAdminApproved !== undefined ? Boolean(t.keepAdminApproved) : true,
                status: exS.status === 'completed' ? 'completed' : 'approved',
                statusLabel: 'حضور معتمد (إضافي مرفوض)',
                note: newNote,
                notes: newNote,
                rejectedBy: actorName,
                rejectedAt: nowIso,
                decisionRevision: nextRev,
                decisionUpdatedAt: nowIso,
                lastMutationId: clientMutationId || null,
                updatedAt: nowIso,
                actionHistory: appendAuditTrail(exS, {
                  action: 'REJECT_OVERTIME',
                  at: nowIso,
                  by: actorName,
                  rev: nextRev,
                  overtimeHours: otH
                })
              };

          existing.shifts[idx] = updatedS;
          modifiedShifts.push(updatedS);
        }
      }

      if (modifiedShifts.length > 0) {
        touchedSlicesMap.shifts = existing.shifts;
      }

      // تحديث طلبات الإضافي المرتبطة في requests
      const shiftIdSet = new Set(modifiedShifts.map((s) => String(s.id)));
      let reqChanged = false;
      existing.requests = existing.requests.map((r) => {
        if (!r) return r;
        const rDate = String(r.date || r.targetDate || r.details?.shiftDate || '').slice(0, 10);
        const isOtReq = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
        const isMatched =
          (r.id && targetReqIds.has(String(r.id))) ||
          (r.shiftId && shiftIdSet.has(String(r.shiftId))) ||
          (isOtReq && isEmpShiftMatch(r, empIdStr, empCodeStr) && targetDates.has(rDate) && r.status !== 'cancelled');
        if (!isMatched) return r;
        reqChanged = true;
        const rRev = getServerDecisionRevision(r) + 1;
        const updR = isApprove
          ? {
              ...r,
              status: 'approved',
              adminApproved: true,
              branchApproved: true,
              adminRejected: false,
              rejected: false,
              resolvedAt: nowIso,
              approvedBy: actorName,
              decisionRevision: rRev,
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso,
              adminNote: 'تم اعتماد الساعات الإضافية من سجل البصمات'
            }
          : {
              ...r,
              status: 'rejected',
              adminApproved: false,
              branchApproved: false,
              adminRejected: true,
              rejected: true,
              resolvedAt: nowIso,
              rejectedBy: actorName,
              decisionRevision: rRev,
              decisionUpdatedAt: nowIso,
              updatedAt: nowIso,
              adminNote: 'تم رفض الساعات الإضافية بواسطة الإدارة العليا من سجل البصمات'
            };
        modifiedRequests.push(updR);
        return updR;
      });
      if (reqChanged) {
        touchedSlicesMap.requests = existing.requests;
      }
    } else if (actionNorm === 'DELETE_SHIFT') {
      const targetIdStr = String(shiftId || shiftPatch?.id || '');
      const cleanRaw = targetIdStr.replace(/^(shift_|punch_)/, '');
      const targetDate = String(date || shiftPatch?.date || '').slice(0, 10);
      const targetIn = String(timeIn || shiftPatch?.timeIn || '');

      const nextShifts = [];
      for (const s of existing.shifts) {
        if (!s) continue;
        const sId = String(s.id || '');
        const matchById = (targetIdStr && sId === targetIdStr) || (cleanRaw && sId === cleanRaw);
        const matchBySlot = Boolean(targetDate && targetIn && isEmpShiftMatch(s, empIdStr, empCodeStr) && s.date === targetDate && s.timeIn === targetIn);
        if (matchById || matchBySlot) {
          if (sId) deletedShiftIds.push(sId);
          continue;
        }
        nextShifts.push(s);
      }
      if (targetIdStr && !deletedShiftIds.includes(targetIdStr)) deletedShiftIds.push(targetIdStr);
      existing.shifts = nextShifts;
      touchedSlicesMap.shifts = existing.shifts;

      // حذف طلبات الإضافي المرتبطة وإلغاء ساعات الأذونات في requests و permissions
      const assocReqIds = [];
      const nextRequests = [];
      for (const r of existing.requests) {
        if (!r) continue;
        const matchShiftId = (targetIdStr && String(r.shiftId) === targetIdStr) || (cleanRaw && String(r.shiftId) === cleanRaw) || (targetIdStr && String(r.id).includes(targetIdStr));
        const matchOtReq = r.type === 'overtime' && isEmpShiftMatch(r, empIdStr, empCodeStr) && targetDate && String(r.date || '').slice(0, 10) === targetDate;
        if (matchShiftId || matchOtReq) {
          if (r.id) {
            const rid = String(r.id);
            const cleanRid = rid.replace(/^req_/, '');
            assocReqIds.push(rid, `req_${cleanRid}`, cleanRid);
            deletedRequestIds.push(rid);
          }
          continue;
        }
        const rDate = String(r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
        const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
        const isPerm = t.includes('perm') || t.includes('إذن') || t.includes('اذن') || r.permType === 'late' || r.permType === 'early';
        if (targetDate && isEmpShiftMatch(r, empIdStr, empCodeStr) && rDate === targetDate && isPerm) {
          const origHours = r.originalHours || r.hours || (r.durationMinutes ? Math.round((r.durationMinutes / 60) * 100) / 100 : 0);
          const voidedR = {
            ...r,
            voidedOnShiftDelete: true,
            hours: 0,
            effectiveHours: 0,
            durationMinutes: 0,
            originalHours: origHours,
            decisionRevision: getServerDecisionRevision(r) + 1,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            notes: (r.notes ? r.notes + ' | ' : '') + '[سقطت ساعات الإذن لحذف وردية اليوم ولن تُجمع مرة أخرى]'
          };
          modifiedRequests.push(voidedR);
          nextRequests.push(voidedR);
          continue;
        }
        nextRequests.push(r);
      }
      existing.requests = nextRequests;
      touchedSlicesMap.requests = existing.requests;

      // إسقاط ساعات الإذن أيضاً في شريحة permissions
      let permChanged = false;
      existing.permissions = existing.permissions.map((p) => {
        if (!p) return p;
        const pDate = String(p.date || p.startDate || '').slice(0, 10);
        if (targetDate && isEmpShiftMatch(p, empIdStr, empCodeStr) && pDate === targetDate) {
          permChanged = true;
          const origHours = p.originalHours || p.hours || (p.durationMinutes ? Math.round((p.durationMinutes / 60) * 100) / 100 : 0);
          const voidedP = {
            ...p,
            voidedOnShiftDelete: true,
            hours: 0,
            effectiveHours: 0,
            durationMinutes: 0,
            originalHours: origHours,
            decisionRevision: getServerDecisionRevision(p) + 1,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            notes: (p.notes ? p.notes + ' | ' : '') + '[سقطت ساعات الإذن لحذف وردية اليوم ولن تُجمع مرة أخرى]'
          };
          modifiedPermissions.push(voidedP);
          return voidedP;
        }
        return p;
      });
      if (permChanged) {
        touchedSlicesMap.permissions = existing.permissions;
      }

      // تنظيف activeShifts إن وجدت الوردية المحذوفة نشطة
      if (existing.activeShifts && typeof existing.activeShifts === 'object') {
        const nextActive = { ...existing.activeShifts };
        let activeChanged = false;
        Object.keys(nextActive).forEach((k) => {
          const act = nextActive[k];
          if (act && isEmpShiftMatch(act, empIdStr, empCodeStr) && (String(act.id) === targetIdStr || String(act.id) === cleanRaw || (targetDate && act.date === targetDate))) {
            delete nextActive[k];
            activeChanged = true;
          }
        });
        if (activeChanged) {
          existing.activeShifts = nextActive;
          touchedSlicesMap.activeShifts = nextActive;
        }
      }

      const existingDelSet = new Set(existing._deletedIds.map(String));
      const allNewDeletes = [...deletedShiftIds, ...tombstones, ...assocReqIds].filter(Boolean).map(String);
      for (const td of allNewDeletes) {
        if (!existingDelSet.has(td)) {
          existingDelSet.add(td);
          existing._deletedIds.push(td);
          addedDeletedIds.push(td);
        }
      }
      if (existing._deletedIds.length > 25000) {
        existing._deletedIds = existing._deletedIds.slice(-25000);
      }
      touchedSlicesMap._deletedIds = existing._deletedIds;
    } else if (actionNorm === 'RECONCILE_EMPLOYEE_SHIFTS') {
      if (Array.isArray(updatedEmployeeShifts)) {
        const otherShifts = existing.shifts.filter((s) => s && !isEmpShiftMatch(s, empIdStr, empCodeStr));
        const exById = new Map(existing.shifts.filter((s) => s && s.id).map((s) => [String(s.id), s]));
        const stampedEmpShifts = updatedEmployeeShifts.map((s) => {
          if (!s || !s.id) return s;
          const exS = exById.get(String(s.id));
          const rev = Math.max(getServerDecisionRevision(exS), getServerDecisionRevision(s)) + 1;
          const bumped = { ...s, decisionRevision: rev, decisionUpdatedAt: nowIso, updatedAt: nowIso };
          modifiedShifts.push(bumped);
          return bumped;
        });
        existing.shifts = [...stampedEmpShifts, ...otherShifts];
        touchedSlicesMap.shifts = existing.shifts;
      }
      if (Array.isArray(updatedEmployeeIncidents)) {
        const otherIncs = existing.lateIncidents.filter((i) => i && !isEmpShiftMatch(i, empIdStr, empCodeStr));
        existing.lateIncidents = [...updatedEmployeeIncidents, ...otherIncs];
        modifiedIncidents.push(...updatedEmployeeIncidents);
        touchedSlicesMap.lateIncidents = existing.lateIncidents;
      }
      if (Array.isArray(updatedEmployeeRequests)) {
        const otherReqs = existing.requests.filter((r) => r && !isEmpShiftMatch(r, empIdStr, empCodeStr));
        existing.requests = [...updatedEmployeeRequests, ...otherReqs];
        modifiedRequests.push(...updatedEmployeeRequests);
        touchedSlicesMap.requests = existing.requests;
      }
    } else {
      return { blocked: true, statusCode: 400, code: 'UNKNOWN_ACTION', error: `إجراء غير مدعوم: ${actionNorm}` };
    }

    // دمج أي دلتا إضافية للطلبات والأذونات ووقائع التأخير المرسلة مع التعديل (مثل فك الارتباط في handleSaveEdit)
    if (Array.isArray(updatedRequestsDelta) && updatedRequestsDelta.length > 0) {
      const byId = new Map(existing.requests.filter((r) => r && r.id).map((r, i) => [String(r.id), i]));
      for (const dr of updatedRequestsDelta) {
        if (!dr || !dr.id) continue;
        const rId = String(dr.id);
        const idx = byId.get(rId);
        const prevR = idx !== undefined ? existing.requests[idx] : null;
        const bumpedR = {
          ...(prevR || {}),
          ...dr,
          decisionRevision: Math.max(getServerDecisionRevision(prevR), getServerDecisionRevision(dr)) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
        if (idx !== undefined) {
          existing.requests[idx] = bumpedR;
        } else {
          existing.requests.unshift(bumpedR);
          byId.set(rId, 0);
        }
        modifiedRequests.push(bumpedR);
      }
      touchedSlicesMap.requests = existing.requests;
    }

    if (Array.isArray(updatedPermissionsDelta) && updatedPermissionsDelta.length > 0) {
      const byId = new Map(existing.permissions.filter((p) => p && p.id).map((p, i) => [String(p.id), i]));
      for (const dp of updatedPermissionsDelta) {
        if (!dp || !dp.id) continue;
        const pId = String(dp.id);
        const idx = byId.get(pId);
        const prevP = idx !== undefined ? existing.permissions[idx] : null;
        const bumpedP = {
          ...(prevP || {}),
          ...dp,
          decisionRevision: Math.max(getServerDecisionRevision(prevP), getServerDecisionRevision(dp)) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
        if (idx !== undefined) existing.permissions[idx] = bumpedP;
        else existing.permissions.unshift(bumpedP);
        modifiedPermissions.push(bumpedP);
      }
      touchedSlicesMap.permissions = existing.permissions;
    }

    if (Array.isArray(updatedIncidentsDelta) && updatedIncidentsDelta.length > 0) {
      const byId = new Map(existing.lateIncidents.filter((i) => i && i.id).map((i, idx) => [String(i.id), idx]));
      for (const di of updatedIncidentsDelta) {
        if (!di || !di.id) continue;
        const iId = String(di.id);
        const idx = byId.get(iId);
        const prevI = idx !== undefined ? existing.lateIncidents[idx] : null;
        const bumpedI = {
          ...(prevI || {}),
          ...di,
          decisionRevision: Math.max(getServerDecisionRevision(prevI), getServerDecisionRevision(di)) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        };
        if (idx !== undefined) existing.lateIncidents[idx] = bumpedI;
        else existing.lateIncidents.unshift(bumpedI);
        modifiedIncidents.push(bumpedI);
      }
      touchedSlicesMap.lateIncidents = existing.lateIncidents;
    }

    const shiftSyncDelta = (modifiedShifts.length > 0 || deletedShiftIds.length > 0)
      ? {
          upserts: modifiedShifts,
          deleteIds: deletedShiftIds,
          mutationId: clientMutationId || null
        }
      : null;

    const savedRes = await saveTargetedSlicesToStorage({
      db,
      redis,
      storageKey,
      existingState: existing,
      touchedSlicesMap,
      shiftSyncDelta,
      clientIp,
      syncLogAction: `SHIFT_MUTATE_${actionNorm}`,
      invalidatePayrollCache: invalidatePayrollSnapshotCache
    });

    emitShiftDeltaEvents(io, {
      modifiedShifts,
      deletedShiftIds,
      modifiedRequests,
      deletedRequestIds,
      modifiedPermissions,
      lateIncidents: modifiedIncidents.length > 0 ? modifiedIncidents : null,
      activeShifts: touchedSlicesMap.activeShifts || null,
      endedEmpIds: touchedSlicesMap._endedShiftEmpIds || null,
      addedDeletedIds,
      employeeId: empIdStr || empCodeStr,
      action: actionNorm,
      version: savedRes.version,
      nowIso
    });

    return {
      success: true,
      action: actionNorm,
      version: savedRes.version,
      updatedAt: savedRes.updated_at || nowIso,
      updatedSlicesDelta: {
        shifts: modifiedShifts,
        requests: modifiedRequests,
        permissions: modifiedPermissions,
        lateIncidents: modifiedIncidents,
        ...(touchedSlicesMap.activeShifts ? { activeShifts: touchedSlicesMap.activeShifts } : {}),
        ...(touchedSlicesMap._endedShiftEmpIds ? { _endedShiftEmpIds: touchedSlicesMap._endedShiftEmpIds } : {}),
        deletedIds: [...deletedShiftIds, ...deletedRequestIds, ...addedDeletedIds]
      }
    };
  });

  if (!outcome.blocked && mutationCacheKey) {
    recordMutationCache(mutationCacheKey, outcome);
  }
  return outcome;
}

export async function handleAtomicShiftMutate(req, res, deps) {
  const {
    db,
    redis = null,
    io = null,
    verifyClientRequest,
    getAuthFromReq,
    resolveTenantStorageKey,
    withSettingsWriteLock,
    getSettingsFromStorage,
    saveTargetedSlicesToStorage,
    invalidatePayrollSnapshotCache,
    resolveVerifiedActorContext,
    getServerDecisionRevision
  } = deps;

  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const storageKey = resolveTenantStorageKey(req, req.body?.key);
    const authUser = getAuthFromReq(req);
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || req.ip || '127.0.0.1';
    const isInternalIp = clientIp.includes('127.0.0.1') || clientIp.includes('::1') || clientIp === 'localhost' || clientIp.startsWith('172.') || clientIp.startsWith('10.');

    const outcome = await executeShiftMutationCore({
      body: req.body || {},
      storageKey,
      req,
      authUser,
      isInternalIp,
      clientIp,
      db,
      redis,
      io,
      withSettingsWriteLock,
      getSettingsFromStorage,
      saveTargetedSlicesToStorage,
      invalidatePayrollSnapshotCache,
      resolveVerifiedActorContext,
      getServerDecisionRevision
    });

    if (outcome?.blocked) {
      return res.status(outcome.statusCode || 400).json({
        success: false,
        code: outcome.code || 'SHIFT_MUTATE_BLOCKED',
        error: outcome.error || 'تعذر تنفيذ التعديل على الوردية',
        ...(outcome.currentRevision !== undefined ? { currentRevision: outcome.currentRevision } : {})
      });
    }

    return res.json(outcome);
  } catch (err) {
    console.error('[API /shifts/mutate Error]:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
}

export async function handleQueryEmployeeShifts(req, res, deps) {
  const {
    db,
    verifyClientRequest,
    resolveTenantStorageKey,
    getSettingsFromStorage
  } = deps;

  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const storageKey = resolveTenantStorageKey(req, req.query?.key);
    const employeeId = String(req.params?.empId || req.query?.employeeId || '').trim();
    const employeeCode = String(req.query?.employeeCode || '').trim();
    const month = String(req.query?.month || '').trim();
    const fromDate = String(req.query?.fromDate || '').trim();
    const toDate = String(req.query?.toDate || '').trim();
    const limit = parseInt(req.query?.limit, 10) || 500;

    if (!employeeId && !employeeCode) {
      return res.status(400).json({ success: false, error: 'employeeId or employeeCode is required' });
    }

    let shifts = [];
    let source = 'projection';
    if (db) {
      shifts = await queryEmployeeShiftsFromProjection(db, storageKey, {
        employeeId,
        employeeCode,
        month,
        fromDate,
        toDate,
        limit
      });
    }

    if (!shifts || shifts.length === 0) {
      const settings = await getSettingsFromStorage(storageKey);
      const deletedSet = new Set(Array.isArray(settings?._deletedIds) ? settings._deletedIds.map(String) : []);
      const all = Array.isArray(settings?.shifts) ? settings.shifts : [];
      shifts = all.filter((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return false;
        if (s.id && deletedSet.has(String(s.id))) return false;
        if (!isEmpShiftMatch(s, employeeId, employeeCode)) return false;
        const d = String(s.date || '').slice(0, 10);
        if (fromDate && d < fromDate) return false;
        if (toDate && d > toDate) return false;
        return true;
      }).slice(0, limit);
      source = 'fallback';
    }

    return res.json({ success: true, source, count: shifts.length, shifts });
  } catch (err) {
    console.error('[API GET /shifts/employee Error]:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
}
