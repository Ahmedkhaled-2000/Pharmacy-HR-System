/**
 * requestDecisionDispatcher.js
 * المجمع الموحد والذري السريع لقرارات وتعديلات الطلبات:
 * 1. إرسال طلب خادم ذري واحد (/api/requests/decide) دون تكرار saveSettingsSlice أو saveState.
 * 2. انتظار تأكيد الخادم السريع (< 100ms) قبل تثبيت IndexedDB أو BroadcastChannel.
 * 3. إظهار رفض الدورات المجمدة / الصلاحيات (4xx) فوراً دون حفظ محلي زائف.
 * 4. التراجع التلقائي لطابور Offline Outbox فقط عند انقطاع الشبكة الفعلي أو أخطاء 5xx.
 */

function mergeArrayByDelta(existingArr, deltaItems, deletedSet = null) {
  const base = Array.isArray(existingArr) ? [...existingArr] : [];
  const filteredBase = deletedSet && deletedSet.size > 0
    ? base.filter((it) => !(it && it.id && deletedSet.has(String(it.id))))
    : base;
  if (!Array.isArray(deltaItems) || deltaItems.length === 0) return filteredBase;

  const byId = new Map();
  filteredBase.forEach((it, idx) => {
    if (it && it.id) byId.set(String(it.id), idx);
  });

  const next = [...filteredBase];
  for (const dItem of deltaItems) {
    if (!dItem || !dItem.id) continue;
    const dId = String(dItem.id);
    if (deletedSet && deletedSet.has(dId)) continue;
    const idx = byId.get(dId);
    if (idx !== undefined && idx >= 0) {
      next[idx] = { ...next[idx], ...dItem };
    } else {
      next.unshift(dItem);
      byId.set(dId, 0);
      // rebuild index map only when multiple insertions occur
      if (deltaItems.length > 1) {
        byId.clear();
        next.forEach((it, i) => { if (it && it.id) byId.set(String(it.id), i); });
      }
    }
  }
  return next;
}

export function applyDeltaToLocalState(prevState, updatedSlicesDelta) {
  if (!prevState || typeof prevState !== 'object') return prevState;
  if (!updatedSlicesDelta || typeof updatedSlicesDelta !== 'object') return prevState;

  const delIds = Array.isArray(updatedSlicesDelta.deletedIds) ? updatedSlicesDelta.deletedIds.map(String) : [];
  const delSet = new Set(delIds);
  const nextDeleted = delIds.length > 0
    ? Array.from(new Set([...(Array.isArray(prevState._deletedIds) ? prevState._deletedIds.map(String) : []), ...delIds])).slice(-25000)
    : prevState._deletedIds;

  const next = {
    ...prevState,
    ...(nextDeleted !== undefined ? { _deletedIds: nextDeleted } : {})
  };

  const sliceKeys = [
    'requests',
    'adjustments',
    'shifts',
    'lateIncidents',
    'employees',
    'leaveRequests',
    'leaveHistory',
    'permissionRequests',
    'permissions',
    'loans'
  ];

  for (const k of sliceKeys) {
    const hasDelta = Array.isArray(updatedSlicesDelta[k]) && updatedSlicesDelta[k].length > 0;
    const shouldPruneDeleted = delSet.size > 0 && Array.isArray(prevState[k]);
    if (hasDelta || shouldPruneDeleted) {
      next[k] = mergeArrayByDelta(prevState[k], updatedSlicesDelta[k] || [], delSet);
    }
  }
  return next;
}

export async function dispatchAtomicRequestDecision({
  currentState,
  nextState,
  setState,
  payload,
  offlineOutboxMeta = null,
  showToast = null,
  onServerSuccess = null,
  onServerRejected = null,
  onQueuedOffline = null,
  deps = {}
}) {
  const submitDecisionFn = deps.submitDecisionFn || (await import('./apiClient.js')).apiSubmitRequestDecision;
  const offlineMod = (!deps.saveStateLocallyFn || !deps.broadcastStateChangeFn) ? await import('./offlineSync.js') : null;
  const saveStateLocallyFn = deps.saveStateLocallyFn || offlineMod.saveStateLocally;
  const broadcastStateChangeFn = deps.broadcastStateChangeFn || offlineMod.broadcastStateChange;
  const enqueueRequestDecisionFn = deps.enqueueRequestDecisionFn || (offlineOutboxMeta ? (await import('./syncEngine.js')).enqueueRequestDecision : null);

  try {
    const srvRes = await submitDecisionFn(payload, { keepalive: true });
    if (srvRes && srvRes.success === false) {
      const bizErr = new Error(srvRes.error || 'تعذر تنفيذ وحفظ الطلب على الخادم');
      bizErr.status = srvRes.statusCode || 400;
      bizErr.isClientRejection = true;
      throw bizErr;
    }

    const authoritativeBase = nextState || currentState;
    const authoritativeState = srvRes?.updatedSlicesDelta
      ? applyDeltaToLocalState(authoritativeBase, srvRes.updatedSlicesDelta)
      : authoritativeBase;

    if (setState) setState(authoritativeState);
    try { await saveStateLocallyFn(authoritativeState); } catch { }
    try { broadcastStateChangeFn(authoritativeState); } catch { }
    onServerSuccess?.(srvRes, authoritativeState);

    return {
      ok: true,
      mode: 'server',
      response: srvRes,
      state: authoritativeState
    };
  } catch (err) {
    const status = Number(err?.status || 0);
    const isClientRejection = Boolean(
      err?.isClientRejection ||
      (status >= 400 && status < 500 && status !== 408 && status !== 429)
    );

    if (isClientRejection) {
      const msg = err?.message || '⛔ تم رفض الإجراء من الخادم';
      showToast?.(msg.startsWith('⚠️') || msg.startsWith('🔒') || msg.startsWith('⛔') ? msg : `⚠️ ${msg}`);
      onServerRejected?.(err);
      return {
        ok: false,
        mode: 'rejected',
        error: msg
      };
    }

    // Network interruption or transient 5xx: preserve user work locally + queue to Offline Outbox
    const localFallbackState = nextState || currentState;
    if (setState && localFallbackState) setState(localFallbackState);
    try { if (localFallbackState) await saveStateLocallyFn(localFallbackState); } catch { }
    try { if (localFallbackState) broadcastStateChangeFn(localFallbackState); } catch { }

    if (offlineOutboxMeta && enqueueRequestDecisionFn) {
      try {
        await enqueueRequestDecisionFn(offlineOutboxMeta);
      } catch (qErr) {
        console.warn('[RequestDispatcher] Outbox enqueue warning:', qErr?.message);
      }
    }

    onQueuedOffline?.(localFallbackState, err);
    return {
      ok: true,
      mode: 'offline_queued',
      state: localFallbackState,
      error: err?.message
    };
  }
}
