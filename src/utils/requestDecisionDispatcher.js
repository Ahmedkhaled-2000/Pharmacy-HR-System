/**
 * requestDecisionDispatcher.js
 * المجمع الموحد والذري السريع لقرارات وتعديلات الطلبات:
 * 1. إرسال طلب خادم ذري واحد (/api/requests/decide أو /api/requests/decide-batch) دون تكرار saveSettingsSlice أو saveState.
 * 2. انتظار تأكيد الخادم السريع (< 100ms) قبل تثبيت IndexedDB أو BroadcastChannel.
 * 3. التحديث الدالّي (Functional setState) + حاجز حماية التزامن (Mutation Fence) لمنع الارتداد اللحظي ومسح التحديثات المتزامنة.
 * 4. إظهار رفض الدورات المجمدة / الصلاحيات (4xx) فوراً دون حفظ محلي زائف.
 * 5. التراجع التلقائي لطابور Offline Outbox فقط عند انقطاع الشبكة الفعلي أو أخطاء 5xx.
 */

async function resolveOriginClientIdSafe() {
  if (typeof window === 'undefined') return null;
  try {
    const mod = await import('./socketClient.js');
    return mod?.CLIENT_SESSION_ID || null;
  } catch {
    return null;
  }
}

const inFlightRequestFence = new Map();
const recentlyCommittedFence = new Map();
const FENCE_TTL_MS = 20000;

function normalizeFenceId(rawId) {
  const s = String(rawId || '').trim();
  if (!s) return '';
  return s.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|adj_|lhist_)/, '');
}

export function markRequestMutationInFlight(requestIds = [], meta = {}) {
  const now = Date.now();
  const list = Array.isArray(requestIds) ? requestIds : [requestIds];
  for (const id of list) {
    const s = String(id || '').trim();
    if (!s) continue;
    const raw = normalizeFenceId(s);
    const entry = { ...meta, startedAt: now, expiresAt: now + 30000 };
    inFlightRequestFence.set(s, entry);
    if (raw) inFlightRequestFence.set(raw, entry);
  }
}

export function clearRequestMutationInFlight(requestIds = []) {
  const list = Array.isArray(requestIds) ? requestIds : [requestIds];
  for (const id of list) {
    const s = String(id || '').trim();
    if (!s) continue;
    const raw = normalizeFenceId(s);
    inFlightRequestFence.delete(s);
    if (raw) inFlightRequestFence.delete(raw);
  }
}

export function markRequestMutationCommitted(reqItems = []) {
  const now = Date.now();
  const list = Array.isArray(reqItems) ? reqItems : [reqItems];
  for (const r of list) {
    if (!r || !r.id) continue;
    const s = String(r.id).trim();
    const raw = normalizeFenceId(s);
    const entry = {
      status: String(r.status || '').toLowerCase(),
      adminApproved: Boolean(r.adminApproved),
      branchApproved: Boolean(r.branchApproved),
      decisionRevision: Number(r.decisionRevision || 0),
      committedAt: now,
      expiresAt: now + FENCE_TTL_MS
    };
    recentlyCommittedFence.set(s, entry);
    if (raw) recentlyCommittedFence.set(raw, entry);
  }
  if (recentlyCommittedFence.size > 500) {
    for (const [k, v] of recentlyCommittedFence.entries()) {
      if (!v || now > v.expiresAt) recentlyCommittedFence.delete(k);
    }
  }
}

export function isRequestMutationProtected(reqId, incomingItem = null) {
  const s = String(reqId || incomingItem?.id || '').trim();
  if (!s) return false;
  const raw = normalizeFenceId(s);
  const now = Date.now();
  const inFlight = inFlightRequestFence.get(s) || (raw ? inFlightRequestFence.get(raw) : null);
  if (inFlight && now <= inFlight.expiresAt) {
    return true;
  }
  const committed = recentlyCommittedFence.get(s) || (raw ? recentlyCommittedFence.get(raw) : null);
  if (committed && now <= committed.expiresAt) {
    if (!incomingItem) return true;
    const incRev = Number(incomingItem.decisionRevision || 0);
    if (incRev > committed.decisionRevision) return false;
    return true;
  }
  return false;
}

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
    'loans',
    'shiftSwaps',
    'resignationRequests',
    'rosters',
    'finances',
    'transactions',
    'notifications'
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

function extractLocalChangedDelta(baseState, nextState) {
  if (!baseState || !nextState || baseState === nextState) return null;
  const keys = [
    'requests',
    'adjustments',
    'shifts',
    'lateIncidents',
    'employees',
    'leaveRequests',
    'leaveHistory',
    'permissionRequests',
    'permissions',
    'loans',
    'shiftSwaps',
    'resignationRequests',
    'rosters',
    'finances',
    'transactions',
    'notifications'
  ];
  const delta = {};
  let hasAny = false;
  for (const k of keys) {
    const prevArr = baseState[k];
    const nextArr = nextState[k];
    if (prevArr === nextArr || !Array.isArray(nextArr)) continue;
    const prevSet = new Set(Array.isArray(prevArr) ? prevArr : []);
    const changed = nextArr.filter((item) => item && !prevSet.has(item));
    if (changed.length > 0) {
      delta[k] = changed;
      hasAny = true;
    }
  }
  if (Array.isArray(nextState._deletedIds) && nextState._deletedIds !== baseState._deletedIds) {
    const prevDel = new Set((baseState._deletedIds || []).map(String));
    const newDel = nextState._deletedIds.map(String).filter((id) => !prevDel.has(id));
    if (newDel.length > 0) {
      delta.deletedIds = newDel;
      hasAny = true;
    }
  }
  return hasAny ? delta : null;
}

function mergeFunctionalAuthoritativeState(prevState, currentState, nextState, serverDelta) {
  const base = prevState || nextState || currentState;
  const localDelta = extractLocalChangedDelta(currentState, nextState);
  let merged = localDelta ? applyDeltaToLocalState(base, localDelta) : base;
  if (nextState?.activeShifts && nextState.activeShifts !== currentState?.activeShifts) {
    merged = { ...merged, activeShifts: nextState.activeShifts };
  }
  if (serverDelta) {
    merged = applyDeltaToLocalState(merged, serverDelta);
  }
  return merged;
}

function notifyCommittedVersionAndLocalRequests(srvRes, fallbackReq = null) {
  try {
    const decidedList = Array.isArray(srvRes?.updatedSlicesDelta?.requests) && srvRes.updatedSlicesDelta.requests.length > 0
      ? srvRes.updatedSlicesDelta.requests
      : (srvRes?.request ? [srvRes.request] : (fallbackReq ? [fallbackReq] : []));
    if (decidedList.length > 0) {
      markRequestMutationCommitted(decidedList);
      if (typeof window !== 'undefined') {
        import('./localDatabase.js')
          .then(({ putRequestsBatch }) => putRequestsBatch(decidedList))
          .catch(() => { });
      }
    }
    if (typeof window !== 'undefined' && srvRes?.version) {
      window.dispatchEvent(new CustomEvent('hr:server-version-applied', {
        detail: { version: srvRes.version, updated_at: srvRes.updated_at || null }
      }));
    }
  } catch { }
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

  const targetReqId = payload?.requestId || payload?.id || payload?.request?.id;
  markRequestMutationInFlight(targetReqId, { decision: payload?.decision });

  try {
    const originClientId = payload?.originClientId || (await resolveOriginClientIdSafe());
    const enrichedPayload = {
      ...(originClientId ? { originClientId } : {}),
      ...payload
    };
    const srvRes = await submitDecisionFn(enrichedPayload, { keepalive: true });
    if (srvRes && srvRes.success === false) {
      const bizErr = new Error(srvRes.error || 'تعذر تنفيذ وحفظ الطلب على الخادم');
      bizErr.status = srvRes.statusCode || 400;
      bizErr.isClientRejection = true;
      throw bizErr;
    }

    notifyCommittedVersionAndLocalRequests(srvRes, payload?.request);

    let capturedAuthoritative = null;
    if (setState) {
      setState((prev) => {
        capturedAuthoritative = mergeFunctionalAuthoritativeState(prev, currentState, nextState, srvRes?.updatedSlicesDelta);
        return capturedAuthoritative;
      });
    }
    const authoritativeState = capturedAuthoritative || mergeFunctionalAuthoritativeState(nextState || currentState, currentState, nextState, srvRes?.updatedSlicesDelta);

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

    let capturedFallback = null;
    if (setState) {
      setState((prev) => {
        capturedFallback = mergeFunctionalAuthoritativeState(prev, currentState, nextState, null);
        return capturedFallback;
      });
    }
    const localFallbackState = capturedFallback || nextState || currentState;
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
  } finally {
    clearRequestMutationInFlight(targetReqId);
  }
}

export async function dispatchBatchRequestDecisions({
  currentState,
  nextState,
  setState,
  items = [],
  decision = 'approve',
  actorName = '',
  reason = '',
  showToast = null,
  onServerSuccess = null,
  onServerRejected = null,
  deps = {}
}) {
  const submitBatchFn = deps.submitBatchFn || (await import('./apiClient.js')).apiSubmitBatchRequestDecisions;
  const offlineMod = (!deps.saveStateLocallyFn || !deps.broadcastStateChangeFn) ? await import('./offlineSync.js') : null;
  const saveStateLocallyFn = deps.saveStateLocallyFn || offlineMod.saveStateLocally;
  const broadcastStateChangeFn = deps.broadcastStateChangeFn || offlineMod.broadcastStateChange;

  const targetIds = items.map((it) => it?.requestId || it?.id || it?.request?.id).filter(Boolean);
  markRequestMutationInFlight(targetIds, { decision });

  try {
    const originClientId = await resolveOriginClientIdSafe();
    const srvRes = await submitBatchFn({
      items,
      decision,
      actorName,
      reason,
      ...(originClientId ? { originClientId } : {})
    });
    if (srvRes && srvRes.success === false) {
      const bizErr = new Error(srvRes.error || 'تعذر تنفيذ الدفعة على الخادم');
      bizErr.status = srvRes.statusCode || 400;
      bizErr.isClientRejection = true;
      throw bizErr;
    }

    notifyCommittedVersionAndLocalRequests(srvRes);

    let capturedAuthoritative = null;
    if (setState) {
      setState((prev) => {
        capturedAuthoritative = mergeFunctionalAuthoritativeState(prev, currentState, nextState, srvRes?.updatedSlicesDelta);
        return capturedAuthoritative;
      });
    }
    const authoritativeState = capturedAuthoritative || mergeFunctionalAuthoritativeState(nextState || currentState, currentState, nextState, srvRes?.updatedSlicesDelta);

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
      const msg = err?.message || '⛔ تم رفض تنفيذ الدفعة من الخادم';
      showToast?.(msg.startsWith('⚠️') || msg.startsWith('🔒') || msg.startsWith('⛔') ? msg : `⚠️ ${msg}`);
      onServerRejected?.(err);
      return { ok: false, mode: 'rejected', error: msg };
    }
    return { ok: false, mode: 'error', error: err?.message };
  } finally {
    clearRequestMutationInFlight(targetIds);
  }
}
