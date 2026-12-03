/**
 * src/utils/shiftDecisionDispatcher.js
 * المجمع الموحد والذري لقرارات وتعديلات البصمات والورديات (0ms Optimistic UI + Server Authority):
 * 1. تحديث فوري للواجهة عبر Functional setState (بدون Stale Closure).
 * 2. ترقية حتمية لرتبة القرار decisionRevision و decisionUpdatedAt لمنع أي ارتداد.
 * 3. إرسال دلتا خفيفة (< 2KB) إلى POST /api/shifts/mutate مع مفتاح منع التكرار clientMutationId.
 * 4. التراجع الفوري (Rollback) عند رفض الخادم (4xx مثل CYCLE_FROZEN أو تعارض المراجعة).
 * 5. تحويل فشل الشبكة أو 5xx فقط إلى طابور Offline Outbox (SHIFT_MUTATE) بدون رفع 10MB كاملة.
 */

import { applyDeltaToLocalState } from './requestDecisionDispatcher.js';

export function getNextShiftDecisionRevision(...items) {
  let best = 0;
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = Number(it.decisionRevision);
      if (Number.isFinite(r) && r > best) best = r;
    }
  }
  return best + 1;
}

export function stampShiftDecision(shiftObj, prevShift = null, {
  isManual = false,
  nowIso = new Date().toISOString(),
  mutationId = null
} = {}) {
  if (!shiftObj || typeof shiftObj !== 'object') return shiftObj;
  const rev = getNextShiftDecisionRevision(shiftObj, prevShift);
  return {
    ...shiftObj,
    decisionRevision: rev,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso,
    ...(mutationId ? { lastMutationId: mutationId } : {}),
    ...(isManual || shiftObj.isManual || shiftObj.manualPunch || shiftObj.editedByAdmin
      ? { manualApprovedAt: prevShift?.manualApprovedAt || shiftObj.manualApprovedAt || nowIso }
      : {})
  };
}

export function createClientMutationId(prefix = 'smut') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * تنفيذ تعديل أو قرار وردية بنمط 0ms Optimistic UI مع حماية كاملة من الارتداد
 */
export async function dispatchAtomicShiftMutation({
  setState,
  applyOptimisticState,
  mutatePayload,
  showToast = null,
  onSyncStatusChange = null,
  onServerSuccess = null,
  onServerRejected = null,
  onQueuedOffline = null,
  deps = {}
}) {
  const mutateFn = deps.mutateShiftFn || (await import('./apiClient.js')).apiMutateShift;
  const offlineMod = (!deps.saveStateLocallyFn || !deps.broadcastStateChangeFn) ? await import('./offlineSync.js') : null;
  const saveStateLocallyFn = deps.saveStateLocallyFn || offlineMod.saveStateLocally;
  const broadcastStateChangeFn = deps.broadcastStateChangeFn || offlineMod.broadcastStateChange;
  const enqueueShiftMutationFn = deps.enqueueShiftMutationFn || (await import('./syncEngine.js')).enqueueShiftMutation;

  const clientMutationId = mutatePayload?.clientMutationId || createClientMutationId();
  const payloadWithId = { ...mutatePayload, clientMutationId };

  let previousSnapshot = null;
  let optimisticSnapshot = null;

  if (typeof setState === 'function' && typeof applyOptimisticState === 'function') {
    setState((prev) => {
      previousSnapshot = prev;
      optimisticSnapshot = applyOptimisticState(prev, payloadWithId);
      return optimisticSnapshot;
    });
  }

  onSyncStatusChange?.('saving', clientMutationId);

  if (optimisticSnapshot) {
    try { saveStateLocallyFn(optimisticSnapshot).catch(() => {}); } catch {}
    try { broadcastStateChangeFn(optimisticSnapshot); } catch {}
  }

  try {
    const srvRes = await mutateFn(payloadWithId, { keepalive: true });
    if (srvRes && srvRes.success === false) {
      const bizErr = new Error(srvRes.error || 'تعذر تثبيت التعديل على الخادم');
      bizErr.status = srvRes.statusCode || 400;
      bizErr.code = srvRes.code || 'SHIFT_MUTATE_REJECTED';
      bizErr.isClientRejection = true;
      throw bizErr;
    }

    let authoritativeSnapshot = optimisticSnapshot;
    if (srvRes?.updatedSlicesDelta && typeof setState === 'function') {
      setState((prev) => {
        const merged = applyDeltaToLocalState(prev, srvRes.updatedSlicesDelta);
        if (srvRes.updatedSlicesDelta.activeShifts) {
          merged.activeShifts = srvRes.updatedSlicesDelta.activeShifts;
        }
        if (srvRes.updatedSlicesDelta._endedShiftEmpIds) {
          merged._endedShiftEmpIds = srvRes.updatedSlicesDelta._endedShiftEmpIds;
        }
        authoritativeSnapshot = merged;
        return merged;
      });
    }

    if (authoritativeSnapshot) {
      try { await saveStateLocallyFn(authoritativeSnapshot); } catch {}
      try { broadcastStateChangeFn(authoritativeSnapshot); } catch {}
    }

    onSyncStatusChange?.('synced', clientMutationId, srvRes);
    onServerSuccess?.(srvRes, authoritativeSnapshot);

    return {
      ok: true,
      mode: 'server',
      response: srvRes,
      state: authoritativeSnapshot
    };
  } catch (err) {
    const status = Number(err?.status || err?.statusCode || 0);
    const isClientRejection = Boolean(
      err?.isClientRejection ||
      (status >= 400 && status < 500 && status !== 408 && status !== 429)
    );

    if (isClientRejection) {
      if (previousSnapshot && typeof setState === 'function') {
        setState(previousSnapshot);
        try { await saveStateLocallyFn(previousSnapshot); } catch {}
        try { broadcastStateChangeFn(previousSnapshot); } catch {}
      }
      const msg = err?.message || '⛔ تم رفض الإجراء من الخادم';
      showToast?.(msg.startsWith('⚠️') || msg.startsWith('🔒') || msg.startsWith('⛔') ? msg : `⚠️ ${msg}`);
      onSyncStatusChange?.('rejected', clientMutationId, err);
      onServerRejected?.(err);
      return {
        ok: false,
        mode: 'rejected',
        error: msg
      };
    }

    // انقطاع الشبكة أو خطأ 5xx عابر -> جدولة الدلتا في Offline Outbox (بدلاً من رفع 10MB)
    try {
      await enqueueShiftMutationFn(payloadWithId);
    } catch (qErr) {
      console.warn('[ShiftDispatcher] Outbox enqueue warning:', qErr?.message);
    }

    onSyncStatusChange?.('queued', clientMutationId, err);
    onQueuedOffline?.(optimisticSnapshot, err);
    return {
      ok: true,
      mode: 'offline_queued',
      state: optimisticSnapshot,
      error: err?.message
    };
  }
}
