/**
 * offlineSync.js
 * مزامنة ودمج البيانات بذكاء مع MariaDB & PHP API لحماية البيانات من التداخل والمسح بين الأجهزة
 * مجهز بتقنيات الـ Ultra-Low Latency, Adaptive Polling, والـ Optimistic UI
 */

import {
  API_BASE_URL,
  STORAGE_KEY,
  getActiveStorageKey,
  apiFetchSettings,
  apiSaveSettings,
  apiSaveSettingsSlice,
  apiFetchVersion,
  apiFetchLiveAttendance,
  clearActiveETags,
  apiSubmitRequestAtomic,
  apiHardDeleteEntity,
  apiPurgeAllRequests
} from './apiClient';
import {
  saveStateLocally,
  loadStateLocally,
  addToPendingQueue,
  clearPendingQueue,
  getPendingCount,
  getPendingQueue,
  clearLocalDatabase,
} from './offlineStorage';
import {
  deleteRequestLocal,
  clearAllRequestsLocal,
  bulkDeleteRequestsLocal,
  putRequestsBatch
} from './localDatabase';
export { clearLocalDatabase, saveStateLocally };
import { smartMergeStates, mergeLiveAttendanceIntoState } from './stateMerger';
import { normalizeState } from './formatters';
import { enqueueNewRequest, executeFullSync } from './syncEngine';

// ── قناة البث للمزامنة الفورية بين التبويبات والأجهزة ─────────────────────
const syncChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window
  ? new BroadcastChannel('pharmacy-hr-live-sync')
  : null;

export function broadcastStateChange(state, maybeSliceData) {
  try {
    if (!syncChannel || !state) return;
    let payload = state;
    if (typeof state === 'string') {
      if (maybeSliceData !== undefined) {
        payload = { [state]: maybeSliceData };
      } else {
        // حظر بث النصوص المجردة حتى لا تتسبب في أخطاء تحليل JSON في التبويبات الأخرى
        return;
      }
    }
    if (payload && typeof payload === 'object') {
      syncChannel.postMessage({ type: 'STATE_UPDATED', state: payload, timestamp: Date.now() });
    }
  } catch {}
}

export function listenToLiveBroadcasts(callback) {
  if (!syncChannel || typeof callback !== 'function') return () => {};
  const handler = (event) => {
    if (event.data && event.data.type === 'STATE_UPDATED') {
      callback(event.data.state);
    }
  };
  syncChannel.addEventListener('message', handler);
  return () => syncChannel.removeEventListener('message', handler);
}

// ── حالة الاتصال الحقيقية ومسبار النبض النشط ثلاثي المستويات (Tri-Tier Active Reachability Engine) ───
export const NETWORK_QUALITY = {
  OPTIMAL: 'OPTIMAL',             // اتصال ممتاز (< 800ms)
  DEGRADED_SLOW: 'DEGRADED_SLOW', // اتصال بطيء أو عالي التذبذب (> 1800ms)
  ROUTER_ONLY: 'ROUTER_ONLY',     // متصل بالراوتر ولكن النت مقطوع أو السيرفر غير متاح
  OFFLINE: 'OFFLINE'              // غير متصل بأي شبكة
};

let isNetworkOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;
let activeSyncPromise = null;
let heartbeatTimerId = null;
let currentNetworkQuality = isNetworkOffline ? NETWORK_QUALITY.OFFLINE : NETWORK_QUALITY.OPTIMAL;
let currentRttMs = 0;
const networkTelemetrySubscribers = new Set();

export function isOnline() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false && isNetworkOffline) {
    return false;
  }
  return !isNetworkOffline;
}

export function setConnectionStatus(online) {
  isNetworkOffline = !online;
  currentNetworkQuality = online ? NETWORK_QUALITY.OPTIMAL : NETWORK_QUALITY.OFFLINE;
  notifyTelemetry();
}

export function getNetworkTelemetry() {
  return {
    isOnline: !isNetworkOffline,
    quality: currentNetworkQuality,
    rttMs: currentRttMs,
    isSlowNetwork: currentNetworkQuality === NETWORK_QUALITY.DEGRADED_SLOW,
    isRouterOnly: currentNetworkQuality === NETWORK_QUALITY.ROUTER_ONLY
  };
}

export function subscribeToNetworkTelemetry(callback) {
  if (typeof callback !== 'function') return () => {};
  networkTelemetrySubscribers.add(callback);
  try {
    callback(getNetworkTelemetry());
  } catch {}
  return () => networkTelemetrySubscribers.delete(callback);
}

function notifyTelemetry() {
  const telemetry = getNetworkTelemetry();
  networkTelemetrySubscribers.forEach(cb => {
    try { cb(telemetry); } catch {}
  });
}

/**
 * 🚀 فحص الاتصال الفعلي ثلاثي المستويات (Tri-Tier Active Reachability Probe)
 * يضمن التمييز الدقيق بين:
 * 1. وصول كامل لخادم VPS
 * 2. اتصال بالراوتر المحلي فقط دون إنترنت
 * 3. اتصال ضعيف/بطيء جداً لتفعيل درع الحماية (Slow Network Shield)
 */
export async function verifyRealConnection(timeoutMs = 2500) {
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // المستوى 1: فحص الخادم السحابي VPS عبر نقطة /api/ping فائقة الخفة (< 30ms)
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const res = await fetch(`${API_BASE_URL}/ping`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal
    });
    if (timer) clearTimeout(timer);

    if (res.ok || res.status === 204 || res.status === 200) {
      const rtt = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime);
      currentRttMs = rtt;
      isNetworkOffline = false;
      currentNetworkQuality = rtt > 1800 ? NETWORK_QUALITY.DEGRADED_SLOW : NETWORK_QUALITY.OPTIMAL;
      notifyTelemetry();
      return true;
    }
  } catch {}

  // المستوى 1.5 الاحتياطي: فحص إصدار البيانات apiFetchVersion
  try {
    const vRes = await apiFetchVersion(STORAGE_KEY, { timeout: Math.min(timeoutMs, 2000), isBackground: true });
    if (vRes !== undefined && vRes !== null) {
      const rtt = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime);
      currentRttMs = rtt;
      isNetworkOffline = false;
      currentNetworkQuality = rtt > 1800 ? NETWORK_QUALITY.DEGRADED_SLOW : NETWORK_QUALITY.OPTIMAL;
      notifyTelemetry();
      return true;
    }
  } catch {}

  // المستوى 2: فحص وصول الإنترنت العام للتحقق من الاتصال بالراوتر فقط vs انقطاع النت
  try {
    const pubController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const pubTimer = pubController ? setTimeout(() => pubController.abort(), 1800) : null;
    await fetch('https://connectivitycheck.gstatic.com/generate_204', {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      signal: pubController?.signal
    });
    if (pubTimer) clearTimeout(pubTimer);

    // الإنترنت العام يعمل ولكن خادم الـ VPS لا يستجيب
    isNetworkOffline = true;
    currentNetworkQuality = NETWORK_QUALITY.ROUTER_ONLY;
    notifyTelemetry();
    return false;
  } catch {
    // انقطاع تام أو اتصال بالراوتر دون أي إنترنت
    isNetworkOffline = true;
    currentNetworkQuality = (typeof navigator !== 'undefined' && navigator.onLine)
      ? NETWORK_QUALITY.ROUTER_ONLY
      : NETWORK_QUALITY.OFFLINE;
    notifyTelemetry();
    return false;
  }
}

// ── جلب أحدث نسخة سحابية من MariaDB عبر PHP API ──────────────────────────
export async function fetchRemoteState(options = {}) {
  try {
    const rawData = await apiFetchSettings(STORAGE_KEY, options);
    if (rawData && rawData.notModified) {
      return { notModified: true };
    }
    if (rawData) {
      let parsed = rawData;
      if (typeof rawData === 'string') {
        try { parsed = JSON.parse(rawData); } catch { parsed = null; }
      }
      if (parsed === 'null' || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
      }
      return normalizeState(parsed);
    }
  } catch (e) {
    console.warn('[Sync] Failed to fetch remote state from Cloud API:', e);
  }
  return null;
}

// ── حفظ الحالة بدمج ذكي يمنع مسح طلبات الأجهزة الأخرى ───────────────────
let bgSyncTimer = null;
let bgPendingState = null;
let bgPendingSlice = null;
let bgPendingCallbacks = [];

/**
 * دالة المزامنة السحابية الصامتة في الخلفية (Background Asynchronous Cloud Sync)
 * تعمل بنظام التجميع الذكي (Debounced Buffer) وتمنع إرهاق الشبكة أو تجميد المتصفح
 */
async function dispatchBackgroundCloudSync(cleanUpdated, options = {}) {
  const { onSyncSuccess, onSyncFail, onQueuedOffline, sliceKey, sliceValue, slices } = options;
  bgPendingState = cleanUpdated;
  if (slices && typeof slices === 'object' && Object.keys(slices).length > 0) {
    const prevSlices = bgPendingSlice?.slices
      ? bgPendingSlice.slices
      : (bgPendingSlice?.sliceKey ? { [bgPendingSlice.sliceKey]: bgPendingSlice.sliceValue } : {});
    bgPendingSlice = { slices: { ...prevSlices, ...slices } };
  } else if (sliceKey && sliceValue !== undefined) {
    if (bgPendingSlice?.slices) {
      bgPendingSlice = { slices: { ...bgPendingSlice.slices, [sliceKey]: sliceValue } };
    } else if (bgPendingSlice?.sliceKey && bgPendingSlice.sliceKey !== sliceKey) {
      bgPendingSlice = { slices: { [bgPendingSlice.sliceKey]: bgPendingSlice.sliceValue, [sliceKey]: sliceValue } };
    } else {
      bgPendingSlice = { sliceKey, sliceValue };
    }
  } else {
    bgPendingSlice = null;
  }

  return new Promise((resolve) => {
    bgPendingCallbacks.push({ onSyncSuccess, onSyncFail, onQueuedOffline, resolve });

    if (bgSyncTimer) {
      clearTimeout(bgSyncTimer);
    }

    bgSyncTimer = setTimeout(async () => {
      bgSyncTimer = null;
      const callbacksToNotify = [...bgPendingCallbacks];
      bgPendingCallbacks = [];

      const stateToPush = bgPendingState;
      const sliceToPush = bgPendingSlice;
      bgPendingSlice = null;

      if (!stateToPush) {
        callbacksToNotify.forEach(cb => {
          try { cb.onSyncSuccess?.(null); } catch {}
          cb.resolve({ success: true });
        });
        return;
      }

      try {
        let res;
        // إذا كان هناك قسم محدد أو حزمة شرائح تم تعديلها، نستخدم مسار الحفظ الجزئي الخفيف جداً (< 20KB)
        if (sliceToPush && sliceToPush.slices) {
          res = await apiSaveSettingsSlice(sliceToPush.slices, null, {
            timeout: 25000,
            isBackground: true,
            keepalive: Boolean(options.keepalive)
          });
        } else if (sliceToPush && sliceToPush.sliceKey && sliceToPush.sliceValue !== undefined) {
          res = await apiSaveSettingsSlice(sliceToPush.sliceKey, sliceToPush.sliceValue, {
            timeout: 25000,
            isBackground: true,
            keepalive: Boolean(options.keepalive)
          });
        } else {
          res = await apiSaveSettings(getActiveStorageKey(), stateToPush, {
            timeout: 60000,
            isBackground: true
          });
        }

        if (!res?.success) {
          throw new Error(res?.error || 'Failed to save to Database');
        }

        isNetworkOffline = false;
        const finalState = res?.value && typeof res.value === 'object' ? normalizeState(res.value) : stateToPush;
        saveStateLocally(finalState).catch(() => {});
        clearPendingQueue().catch(() => {});
        broadcastStateChange(finalState);

        callbacksToNotify.forEach(cb => {
          try { cb.onSyncSuccess?.(finalState); } catch {}
          cb.resolve({ success: true, mergedState: finalState });
        });
      } catch (e) {
        isNetworkOffline = true;
        console.warn('[Sync] Background save error, queued for auto-sync:', e.message);
        if (sliceToPush && (sliceToPush.slices || (sliceToPush.sliceKey && sliceToPush.sliceValue !== undefined))) {
          const queuedSlices = sliceToPush.slices || { [sliceToPush.sliceKey]: sliceToPush.sliceValue };
          await addToPendingQueue({ type: 'SAVE_SLICE', slices: queuedSlices, timestamp: Date.now() }).catch(() => {});
        } else {
          await addToPendingQueue({ type: 'SAVE_STATE', state: stateToPush, timestamp: Date.now() }).catch(() => {});
        }
        callbacksToNotify.forEach(cb => {
          try { cb.onQueuedOffline?.(); } catch {}
          try { cb.onSyncFail?.(e.message); } catch {}
          cb.resolve({ success: false, queued: true, error: e.message });
        });
      }
    }, 150); // 150ms debounce buffer لتجميع العمليات المتتالية
  });
}

export async function smartSaveState(updatedState, options = {}) {
  const {
    onSyncSuccess,
    onSyncFail,
    onQueuedOffline,
    waitForServer = false,
    immediate = false,
    keepalive = false,
    sliceKey,
    sliceValue,
    slices
  } = options;
  const cleanUpdated = normalizeState(updatedState);
  const shouldWaitForServer = Boolean(waitForServer || immediate);

  // 1. بث التغيير لكافة التبويبات فورياً في نفس الجهاز (0ms Instant Local Broadcast)
  broadcastStateChange(cleanUpdated);

  // 2. تحديث الكاش المحلي في IndexedDB
  if (shouldWaitForServer) {
    try {
      await saveStateLocally(cleanUpdated);
    } catch (err) {
      console.warn('[Sync] Local storage write warning:', err);
    }
  } else {
    saveStateLocally(cleanUpdated).catch((err) => {
      console.warn('[Sync] Local storage write warning:', err);
    });
  }

  // إذا طلب العميل صراحة الحفظ الفوري المنتظر للسيرفر (مثل قرارات الجزاءات، الإعفاء، إعادة التفعيل، أو التصفير)
  if (shouldWaitForServer) {
    if (bgSyncTimer) {
      clearTimeout(bgSyncTimer);
      bgSyncTimer = null;
    }
    bgPendingState = null;
    bgPendingSlice = null;

    try {
      let res;
      const mergedSlices = (() => {
        if (slices && typeof slices === 'object' && Object.keys(slices).length > 0) return slices;
        if (sliceKey && sliceValue !== undefined) return { [sliceKey]: sliceValue };
        return null;
      })();

      if (mergedSlices) {
        res = await apiSaveSettingsSlice(mergedSlices, null, {
          timeout: 25000,
          keepalive: Boolean(keepalive || immediate),
          isBackground: false
        });
      } else {
        res = await apiSaveSettings(getActiveStorageKey(), cleanUpdated, {
          timeout: 60000,
          isBackground: false
        });
      }

      if (!res?.success) throw new Error(res?.error || 'Failed to save to Database');
      isNetworkOffline = false;
      const finalState = res?.value && typeof res.value === 'object' ? normalizeState(res.value) : cleanUpdated;
      saveStateLocally(finalState).catch(() => {});
      clearPendingQueue().catch(() => {});
      broadcastStateChange(finalState);
      onSyncSuccess?.(finalState);
      if (bgPendingCallbacks.length > 0) {
        const pendingCbs = bgPendingCallbacks.splice(0, bgPendingCallbacks.length);
        pendingCbs.forEach(cb => {
          try { cb.onSyncSuccess?.(finalState); } catch {}
          cb.resolve({ success: true, mergedState: finalState });
        });
      }
      return { success: true, queued: false, mergedState: finalState };
    } catch (e) {
      isNetworkOffline = true;
      console.warn('[Sync] Network error during save, queued for auto-sync:', e.message);
      await addToPendingQueue({ type: 'SAVE_STATE', state: cleanUpdated }).catch(() => {});
      onQueuedOffline?.();
      onSyncFail?.(e.message);
      if (bgPendingCallbacks.length > 0) {
        const pendingCbs = bgPendingCallbacks.splice(0, bgPendingCallbacks.length);
        pendingCbs.forEach(cb => {
          try { cb.onQueuedOffline?.(); } catch {}
          try { cb.onSyncFail?.(e.message); } catch {}
          cb.resolve({ success: false, queued: true, error: e.message });
        });
      }
      return { success: false, queued: true, error: e.message, mergedState: cleanUpdated };
    }
  }

  // 3. النمط التفاؤلي الفوري الافتراضي (True Optimistic UI):
  // إطلاق الحفظ السحابي في الخلفية بصمت مع دعم الشرائح الجزئية والحزم
  dispatchBackgroundCloudSync(cleanUpdated, { onSyncSuccess, onSyncFail, onQueuedOffline, sliceKey, sliceValue, slices, keepalive });

  // 4. إرجاع النتيجة فوراً للواجهة والمودال (< 5ms) لتأكيد الحفظ اللحظي بدون أي انتظار
  return { success: true, queued: false, mergedState: cleanUpdated };
}

// ── مزامنة يدوية مع دمج ذكي عند عودة الاتصال مع قفل التزامن (Concurrency Mutex) ──
export async function syncNow(onProgress) {
  // إذا كانت هناك عملية مزامنة جارية حالياً، نعيد نفس الوعد لمنع الازدواجية
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    try {
      onProgress?.('جاري المزامنة والدمج الذكي مع قاعدة البيانات...');
      const localState = await loadStateLocally();

      // محاولة مباشرة لجلب النسخة السحابية
      const remoteState = await fetchRemoteState({ timeout: 20000, useETag: false });
      
      if (!remoteState && isNetworkOffline) {
        return { success: false, reason: 'offline' };
      }

      isNetworkOffline = false;

      if (!localState) {
        if (remoteState && !remoteState.notModified) {
          await saveStateLocally(remoteState);
          return { success: true, mergedState: remoteState };
        }
        return { success: false, reason: 'no_data' };
      }

      const validRemote = remoteState && !remoteState.notModified ? remoteState : null;
      const mergedState = validRemote ? smartMergeStates(localState, validRemote) : localState;

      // فحص قائمة العمليات المعلقة محلياً
      const pendingQueue = await getPendingQueue().catch(() => []);
      const validPendingOps = Array.isArray(pendingQueue) ? pendingQueue.filter(Boolean) : [];
      const sliceOps = validPendingOps.filter(op => op.type === 'SAVE_SLICE' && op.slices && typeof op.slices === 'object');
      const fullOps = validPendingOps.filter(op => op.type === 'SAVE_STATE');
      const otherOps = validPendingOps.filter(op => op.type !== 'SAVE_SLICE' && op.type !== 'SAVE_STATE');
      const nowMs = Date.now();
      const hasFreshFullSave = fullOps.some(op => !op.timestamp || (nowMs - Number(op.timestamp)) < 30 * 60 * 1000);
      const hasPendingLocalMutations = sliceOps.length > 0 || otherOps.length > 0 || hasFreshFullSave;

      // تحسين هندسي فائق: إذا كانت النسخة السحابية صالحة ومحدثة ولا توجد تعديلات محلية حديثة معلقة
      // لا نعيد رفع 10MB عبر الإنترنت الضعيف! ننظف أي SAVE_STATE متقادم ونحفظ محلياً (< 10ms)
      if (validRemote && !hasPendingLocalMutations) {
        if (validPendingOps.length > 0) {
          await clearPendingQueue().catch(() => {});
        }
        await saveStateLocally(mergedState);
        broadcastStateChange(mergedState);
        onProgress?.('البيانات مطابقة للسحابة ومحدثة بنجاح ✅');
        return { success: true, mergedState };
      }

      // إذا كانت التعديلات المعلقة شرائح خفيفة فقط (بدون SAVE_STATE كامل حديث)، نرفعها عبر /api/settings/slice الخفيف
      if (validRemote && sliceOps.length > 0 && !hasFreshFullSave && otherOps.length === 0) {
        const combinedSlices = {};
        for (const op of sliceOps) {
          Object.assign(combinedSlices, op.slices);
        }
        await apiSaveSettingsSlice(combinedSlices, null, { timeout: 25000, isBackground: false });
        await saveStateLocally(mergedState);
        await clearPendingQueue();
        broadcastStateChange(mergedState);
        executeFullSync().catch(() => {});
        onProgress?.('تمت مزامنة الشرائح المعلقة بنجاح ✅');
        return { success: true, mergedState };
      }

      // إذا كانت هناك تعديلات محلية كاملة، يتم الرفع بمهلة آمنة 60 ثانية
      const res = await apiSaveSettings(STORAGE_KEY, mergedState, { timeout: 60000 });
      if (!res?.success) {
        throw new Error(res?.error || 'Manual sync save failed');
      }

      const finalState = res?.value && typeof res.value === 'object' ? normalizeState(res.value) : mergedState;
      await saveStateLocally(finalState);
      await clearPendingQueue();
      broadcastStateChange(finalState);
      executeFullSync().catch(() => {});
      onProgress?.('تمت المزامنة والدمج بنجاح ✅');
      return { success: true, mergedState: finalState };
    } catch (e) {
      console.warn('[Sync] Sync attempt encountered network issue:', e.message);
      isNetworkOffline = true;
      return { success: false, reason: e.message };
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

// ── استماع متطور لأحداث الاتصال ومسبار النبض السريع ───────────────────────
export function listenToConnectionChanges(onOnline, onOffline) {
  let isProbing = false;

  const triggerInstantReconnection = async () => {
    if (isProbing) return;
    isProbing = true;
    console.log('[Sync] Network connection detected, executing instant sync...');
    const syncRes = await syncNow();
    if (syncRes.success) {
      isNetworkOffline = false;
      onOnline?.(syncRes.mergedState);
    }
    isProbing = false;
  };

  const handleOnlineEvent = () => {
    triggerInstantReconnection();
  };

  const handleOfflineEvent = () => {
    console.log('[Sync] Native offline event triggered');
    isNetworkOffline = true;
    onOffline?.();
  };

  window.addEventListener('online', handleOnlineEvent);
  window.addEventListener('offline', handleOfflineEvent);

  // مسبار نبض نشط دوري متكيف (Heartbeat Probe مع Exponential Backoff)
  // يكتشف عودة الإنترنت بذكاء دون إرهاق الشبكة أو تكرار المحاولات الفاشلة
  let consecutiveProbeFailures = 0;
  let lastProbeAttempt = 0;

  const probeInterval = setInterval(async () => {
    if (isNetworkOffline && !isProbing) {
      const now = Date.now();
      const backoffMs = Math.min(30000, 3000 * Math.pow(1.5, Math.min(consecutiveProbeFailures, 6)));
      if (now - lastProbeAttempt < backoffMs) return;
      lastProbeAttempt = now;

      const isActuallyOnline = await verifyRealConnection(2500);
      if (isActuallyOnline) {
        console.log('[Sync] Active probe discovered internet is back! Syncing now...');
        await triggerInstantReconnection();
        if (!isNetworkOffline) {
          consecutiveProbeFailures = 0;
        } else {
          consecutiveProbeFailures++;
        }
      } else {
        consecutiveProbeFailures++;
      }
    } else {
      consecutiveProbeFailures = 0;
    }
  }, 2500);

  // استماع فوري لعودة التطبيق للواجهة على هواتف أندرويد والتابلت (Android App Resume / Screen Unlock)
  const handleVisibilityOrFocus = async () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      const isOnlineNow = await verifyRealConnection(2000);
      if (isOnlineNow) {
        console.log('[Sync] Mobile app resumed to foreground and network is verified, executing instant sync...');
        triggerInstantReconnection();
      }
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
  }
  window.addEventListener('focus', handleVisibilityOrFocus);

  // الاستماع لحدث استيقاظ الجهاز من السكون في سطح المكتب Electron
  let unsubDesktopResume = null;
  if (typeof window !== 'undefined' && window.desktopAPI?.onSystemResume) {
    unsubDesktopResume = window.desktopAPI.onSystemResume(() => {
      console.log('[Sync] Desktop OS resumed from sleep, checking connection...');
      triggerInstantReconnection();
    });
  }

  return () => {
    window.removeEventListener('online', handleOnlineEvent);
    window.removeEventListener('offline', handleOfflineEvent);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    window.removeEventListener('focus', handleVisibilityOrFocus);
    clearInterval(probeInterval);
    if (unsubDesktopResume) unsubDesktopResume();
  };
}

// ── قراءة الحالة المحلية فورياً وتطهيرها استباقياً لمنع الوميض (0ms Sanitized Instant Load) ───
export async function loadLocalStateFast() {
  try {
    const localData = await loadStateLocally();
    if (localData && typeof localData === 'object') {
      const normalized = normalizeState(localData);

      // استخراج كافة المعرفات المحذوفة نهائياً لتنقيتها فوراً قبل العرض
      const deletedSet = new Set((normalized._deletedIds || []).map(String));
      try {
        const rawLocalDeleted = localStorage.getItem('app_deleted_ids_snapshot');
        if (rawLocalDeleted) {
          const arr = JSON.parse(rawLocalDeleted);
          if (Array.isArray(arr)) arr.forEach(id => deletedSet.add(String(id)));
        }
      } catch {}

      // تنقية الطلبات والموظفين فقط بالمعرف الصريح أو البادئة المخصصة لمنع التداخل مع أرقام الإشعارات أو الحركات الأخرى
      if (deletedSet.size > 0) {
        const filterNotDeleted = (arr = [], prefix = 'req') => (arr || []).filter(r => {
          if (!r || !r.id) return false;
          const idStr = String(r.id);
          const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|perm_|medreq_|photo_punch_|punch_)/, '');
          return !deletedSet.has(idStr) && !deletedSet.has(`${prefix}_${rawId}`) && !deletedSet.has(`req_${rawId}`);
        });

        normalized.requests = filterNotDeleted(normalized.requests, 'req');
        normalized.leaveRequests = filterNotDeleted(normalized.leaveRequests, 'leave');
        normalized.loans = filterNotDeleted(normalized.loans, 'loan');
        normalized.shiftSwaps = filterNotDeleted(normalized.shiftSwaps, 'swap');
        normalized.permissionRequests = filterNotDeleted(normalized.permissionRequests, 'perm');

        normalized.employees = (normalized.employees || []).filter(e => {
          if (!e || !e.id) return false;
          const idStr = String(e.id);
          const rawId = idStr.replace(/^emp_/, '');
          return !deletedSet.has(idStr) && !deletedSet.has(rawId) && !deletedSet.has(`emp_${rawId}`) && !deletedSet.has(`emp_del_${rawId}`);
        });
      }

      // تنقية الإشعارات المقروءة مسبقاً لمنع ظهور وميض غير مقروء
      try {
        const rawReadNotifs = localStorage.getItem('app_read_notification_ids');
        if (rawReadNotifs) {
          const readIds = new Set(JSON.parse(rawReadNotifs));
          if (readIds.size > 0 && Array.isArray(normalized.notifications)) {
            normalized.notifications = normalized.notifications.map(n => {
              if (n && n.id && readIds.has(String(n.id))) {
                return { ...n, read: true };
              }
              return n;
            });
          }
        }
      } catch {}

      return normalized;
    }
  } catch (e) {
    console.warn('[Sync] Local storage load error:', e);
  }
  return null;
}

// ── إرسال ذري فائق السرعة للطلبات والإشعارات (< 2KB) مع حماية ضد السقوط ───────
export async function submitRequestFast(requestObj, notificationObj = null, options = {}) {
  const { onOptimisticUpdate } = options;

  // 1. تحديث وتنبيه الواجهة محلياً فورياً (0ms Optimistic UI)
  onOptimisticUpdate?.();

  try {
    // إدراج مباشر في محرك المزامنة التزايدية والـ Transactional Outbox
    const bId = requestObj.branchId || requestObj.branch_id || null;
    const enqueued = await enqueueNewRequest(requestObj, bId);
    console.log('⚡ [SyncEngine] تم إدراج وحفظ الطلب في المتجر المحلي وصندوق الإرسال:', enqueued.id);
    return { success: true, mode: 'outbox', requestId: enqueued.id };
  } catch (err) {
    console.warn('[SyncEngine] تعثر الإدراج المباشر، جاري الإدراج بطابور المزامنة الاحتياطي:', err.message);
    await addToPendingQueue({
      type: 'SUBMIT_REQUEST',
      request: requestObj,
      notification: notificationObj,
      timestamp: Date.now()
    }).catch(() => {});
    return { success: true, queued: true, mode: 'offline', requestId: requestObj.id };
  }
}

// ── تنفيذ الحذف النهائي البات للكيان من قاعدة البيانات السحابية والمحلية ──────
export async function hardDeleteEntityFast(type, id) {
  const idStr = String(id);
  const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_|emp_)/, '');
  const normType = String(type || '').toLowerCase();
  const isRequest = normType.includes('req') || normType === 'request' || normType.includes('leave') || normType.includes('loan') || normType.includes('swap');

  // 1. مسح فوري من قاعدة البيانات المحلية IndexedDB لمنع ارتداده عبر getAllLocalRequests
  if (isRequest) {
    try {
      deleteRequestLocal(idStr).catch(() => {});
      if (rawId) {
        deleteRequestLocal(rawId).catch(() => {});
        deleteRequestLocal(`req_${rawId}`).catch(() => {});
      }
    } catch {}
  }

  // 2. تسجيل فوري في localStorage لمنع أي وميض محلي مع عزل تام لكل صنف
  try {
    const rawLocalDeleted = localStorage.getItem('app_deleted_ids_snapshot');
    const list = rawLocalDeleted ? JSON.parse(rawLocalDeleted) : [];
    const set = new Set(list);
    set.add(idStr);

    if (isRequest) {
      set.add(`req_${rawId}`);
      set.add(`leave_${rawId}`);
      set.add(`swap_${rawId}`);
      set.add(`loan_${rawId}`);
      if (rawId) set.add(rawId);
    } else if (normType.includes('emp')) {
      set.add(`emp_${rawId}`);
      set.add(`emp_del_${rawId}`);
    } else if (normType.includes('notif')) {
      set.add(`notif_${rawId}`);
    }

    localStorage.setItem('app_deleted_ids_snapshot', JSON.stringify(Array.from(set).slice(-10000)));
  } catch {}

  // 3. إرسال أمر الحذف النهائي البات للسيرفر وقاعدة البيانات
  try {
    await apiHardDeleteEntity(type, id, STORAGE_KEY);
    console.log(`🗑️ [HardDelete] تم تنفيذ الحذف النهائي للـ ${type} (${id}) بنجاح.`);
  } catch (err) {
    console.warn(`[HardDelete] فشل إرسال أمر الحذف النهائي للسيرفر:`, err.message);
  }
}

// ── مسح وتطهير سجل الطلبات المنتهية مع استثناء وحماية الطلبات قيد الاعتماد ──
export async function purgeAllRequestsCloudAndLocal(preservedPending = []) {
  const nowIso = new Date().toISOString();

  // 1. مسح متجر IndexedDB المحلي للطلبات مع إعادة حفظ الطلبات قيد الاعتماد المستثناة
  try {
    await clearAllRequestsLocal();
    if (Array.isArray(preservedPending) && preservedPending.length > 0) {
      await putRequestsBatch(preservedPending);
    }
    localStorage.setItem('app_requests_cleared_at', nowIso);
  } catch (err) {
    console.warn('[PurgeAllRequests] Local clear warning:', err);
  }

  // 2. استدعاء السيرفر لحذف الطلبات المنتهية من قاعدة البيانات مع الحفاظ على قيد الاعتماد
  try {
    const res = await apiPurgeAllRequests(STORAGE_KEY, preservedPending);
    console.log('🗑️ [PurgeAllRequests] تم تطهير الطلبات المنتهية من السيرفر بنجاح:', res);
    return res;
  } catch (err) {
    console.warn('⚠️ [PurgeAllRequests] تعذر استدعاء السيرفر (تم التطهير محلياً):', err.message);
    return { success: false, error: err.message };
  }
}

// ── تحميل الحالة السحابية فائق السرعة مع مهلة ذكية وإعادة محاولة تلقائية ─────
export async function smartLoadState(options = {}) {
  const onProgress = options.onProgress;
  const isCurrentlyOnline = isOnline();

  // 1. فحص وجود بيانات سريعة محلياً لاستخدامها كواجهة فورية
  const localCache = await loadLocalStateFast();

  if (isCurrentlyOnline) {
    onProgress?.('جاري الاتصال بالسحابة ومزامنة البيانات...');
    try {
      // محاولة مباشرة لجلب أحدث وأدق نسخة حية من السحابة بدون كاش
      const remoteData = await fetchRemoteState({ timeout: 35000, useETag: false, isBackground: true });
      
      if (remoteData && !remoteData.notModified) {
        try {
          const activeRemoteRosterIds = new Set(
            (Array.isArray(remoteData.rosters) ? remoteData.rosters : [])
              .filter((r) => r && r.id && (r.status === 'approved' || r.adminApproved === true))
              .map((r) => String(r.id).trim().toLowerCase())
          );
          const rawLocalDeleted = typeof localStorage !== 'undefined' ? localStorage.getItem('app_deleted_ids_snapshot') : null;
          if (rawLocalDeleted) {
            const snapArr = JSON.parse(rawLocalDeleted);
            if (Array.isArray(snapArr) && snapArr.length > 0) {
              const filteredSnap = snapArr.filter((id) => !activeRemoteRosterIds.has(String(id).trim().toLowerCase()));
              if (filteredSnap.length !== snapArr.length && typeof localStorage !== 'undefined') {
                localStorage.setItem('app_deleted_ids_snapshot', JSON.stringify(filteredSnap.slice(-25000)));
              }
              remoteData._deletedIds = Array.from(new Set([...(remoteData._deletedIds || []), ...filteredSnap])).slice(-25000);
            }
          }
        } catch {}
        const normalized = normalizeState(remoteData);
        // دمج ذكي مع الكاش المحلي لحصانة القرارات الباتة (Terminal Decision Immunity) ومنع ارتداد الموافقات أو الرفض عند إعادة التحميل
        const finalMerged = localCache ? smartMergeStates(localCache, normalized) : normalized;
        await saveStateLocally(finalMerged);
        return { data: finalMerged, source: 'cloud' };
      }
    } catch (e) {
      console.warn('[Sync] Cloud fetch attempt failed, falling back to local storage:', e.message);
    }
  }

  // 2. إذا كنا أوفلاين ولم نحصل على بيانات سحابية، نستخدم الكاش المحلي
  if (localCache) {
    return { data: localCache, source: 'local_offline' };
  }

  return { data: null, source: 'none' };
}

export async function fetchLiveAttendanceSnapshot(date = '', options = {}) {
  try {
    const res = await apiFetchLiveAttendance(date, STORAGE_KEY, options);
    if (res && res.success) {
      return res;
    }
  } catch (e) {
    console.warn('[Sync] Live attendance snapshot fetch failed:', e?.message || e);
  }
  return null;
}

export { clearActiveETags, mergeLiveAttendanceIntoState };

// ── استطلاع ذكي متكيف في الخلفية (Adaptive Background Smart Polling) ────────
export function startSmartPolling({ onRemoteUpdate, intervalActive = 3500, intervalIdle = 15000 }) {
  let lastKnownVersion = null;
  let timerId = null;
  let isFetching = false;
  let pollFailures = 0;

  const checkVersion = async () => {
    if (!isOnline() || isFetching) return;
    
    try {
      isFetching = true;
      const vRes = await apiFetchVersion(STORAGE_KEY, { timeout: 8000, isBackground: true });
      const currentVer = typeof vRes?.version === 'number' ? vRes.version : (vRes?.updated_at || vRes?.timestamp);

      if (currentVer) {
        pollFailures = 0;
        if (lastKnownVersion !== null && currentVer !== lastKnownVersion) {
          const freshData = await fetchRemoteState({ timeout: 30000, useETag: false, isBackground: true });
          if (freshData && !freshData.notModified) {
            const localCurrent = await loadLocalStateFast();
            const merged = localCurrent ? smartMergeStates(localCurrent, freshData) : freshData;
            onRemoteUpdate?.(merged);
            await saveStateLocally(merged);
          }
        }
        lastKnownVersion = currentVer;
      }
    } catch (err) {
      pollFailures++;
    } finally {
      isFetching = false;
    }
  };

  const scheduleNext = () => {
    const isVisible = typeof document !== 'undefined' ? document.visibilityState === 'visible' : true;
    let delay = isVisible ? intervalActive : intervalIdle;
    if (pollFailures > 0) {
      delay = Math.min(45000, 3500 * Math.pow(1.8, Math.min(pollFailures, 6)));
    }
    timerId = setTimeout(async () => {
      await checkVersion();
      scheduleNext();
    }, delay);
  };

  // بدء الجدولة
  scheduleNext();

  // ضبط التوقيت فور عودة التبويب للواجهة
  const handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      clearTimeout(timerId);
      checkVersion().then(() => scheduleNext());
    }
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    clearTimeout(timerId);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
