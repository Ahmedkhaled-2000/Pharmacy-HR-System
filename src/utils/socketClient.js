/**
 * socketClient.js
 * عميل اتصال WebSockets فائق السرعة عبر Socket.io
 * يتيح المزامنة اللحظية بين الأجهزة في أقل من 5 مللي ثانية
 */

import { io } from 'socket.io-client';
import { safeStorage } from './safeStorage';

const getSocketUrl = () => {
  // 1. أولوية الرابط المخصص المحفوظ في التخزين المحلي
  if (typeof window !== 'undefined') {
    try {
      const customApi = localStorage.getItem('app_custom_cloud_api_url');
      if (customApi && customApi.startsWith('http')) {
        let clean = customApi.replace(/\/+$/, '').replace(/\/api$/, '');
        if (/169[\.\-]58[\.\-]214[\.\-]20|63[\.\-]183[\.\-]147[\.\-]199|sslip\.io|pharmacore\.site/i.test(clean)) {
          clean = 'https://pharmasystem.net';
          try { localStorage.setItem('app_custom_cloud_api_url', `${clean}/api`); } catch {}
        }
        if (window.location?.protocol === 'https:' && clean.startsWith('http:')) {
          clean = clean.replace(/^http:/, 'https:');
        }
        return clean;
      }
    } catch {}
  }

  if (typeof window !== 'undefined' && window.location) {
    const { hostname, origin, protocol } = window.location;
    const isLocalhost = !hostname || hostname === 'localhost' || hostname === '127.0.0.1';
    const isApp = protocol === 'app:' || protocol === 'file:' || protocol === 'capacitor:';

    if (!isLocalhost && !isApp && origin && origin.startsWith('http')) {
      return origin;
    }
  }

  // في بيئة التطوير المحلي أو المنصات الأخرى
  if (import.meta.env?.VITE_SOCKET_URL) {
    let sUrl = import.meta.env.VITE_SOCKET_URL;
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && sUrl.startsWith('http:')) {
      sUrl = sUrl.replace(/^http:/, 'https:');
    }
    return sUrl;
  }
  return 'https://pharmasystem.net';
};

export const SOCKET_SERVER_URL = getSocketUrl();

let socket = null;

export function getSocket() {
  if (!SOCKET_SERVER_URL) return null;

  if (!socket && typeof window !== 'undefined') {
    socket = io(SOCKET_SERVER_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 10000,
      randomizationFactor: 0.5,
      timeout: 6000,
      autoConnect: true,
      auth: (cb) => {
        try {
          const tok = localStorage.getItem('developer_token') || localStorage.getItem('app_auth_token') || '';
          cb({ token: tok });
        } catch {
          cb({});
        }
      }
    });

    socket.on('connect', () => {
      console.log(`⚡ [Socket.io] متصل بخادم المزامنة اللحظية: ${SOCKET_SERVER_URL} (ID: ${socket.id})`);
      if (currentRoomSubscription) {
        let freshToken = currentRoomSubscription.token || '';
        try {
          freshToken = currentRoomSubscription.role === 'developer'
            ? (localStorage.getItem('developer_token') || localStorage.getItem('app_auth_token') || '')
            : (localStorage.getItem('app_auth_token') || '');
        } catch { }
        socket.emit('join_room', { ...currentRoomSubscription, token: freshToken });
      }
    });

    socket.on('disconnect', (reason) => {
      // انقطاع الاتصال المؤقت - إعادة الاتصال ستتم تلقائياً
    });

    socket.on('connect_error', (err) => {
      // إبقاء المحاولة النشطة لإعادة الاتصال التلقائي بدون تعطيل السوكت
    });

    // 🧹 استجابة فورية لإشارة تطهير وتحرير التخزين المحلي الصادرة من المطور السحابي
    socket.on('client:purge_storage', () => {
      console.log('🧹 [Socket.io] Received remote client:purge_storage signal. Evicting stale storage...');
      try { safeStorage.pruneExpiredStorage(); } catch {}
    });

    // 📢 تمرير الإشعارات السحابية وأحداث الصيانة وتبديل حالة المؤسسة لنافذة التطبيق
    socket.on('announcement:broadcast', (payload) => {
      try { window.dispatchEvent(new CustomEvent('hr:system-announcement', { detail: payload })); } catch {}
    });
    socket.on('system:global_outage', (payload) => {
      try { window.dispatchEvent(new CustomEvent('hr:global-outage', { detail: payload })); } catch {}
    });
    socket.on('system:maintenance_updated', (payload) => {
      try { window.dispatchEvent(new CustomEvent('hr:maintenance-updated', { detail: payload })); } catch {}
    });
    socket.on('tenant:status_changed', (payload) => {
      try { window.dispatchEvent(new CustomEvent('hr:tenant-status', { detail: payload })); } catch {}
    });
    socket.on('tenant:deleted', (payload) => {
      try { window.dispatchEvent(new CustomEvent('hr:tenant-status', { detail: { ...payload, status: 'deleted' } })); } catch {}
    });
  }
  return socket;
}

let currentRoomSubscription = null;

/**
 * 🚀 الانضمام الفوري لغرفة المزامنة المخصصة حسب الدور والفرع والموظف
 * مع إعادة الانضمام التلقائي في حال انقطاع السوكت وعودته
 */
export function joinSyncRoom({ role = 'none', branchId = null, employeeId = null, deviceId = null, token = null }) {
  let resolvedToken = token;
  if (!resolvedToken && typeof window !== 'undefined') {
    try {
      resolvedToken = role === 'developer'
        ? (localStorage.getItem('developer_token') || localStorage.getItem('app_auth_token') || '')
        : (localStorage.getItem('app_auth_token') || '');
    } catch { }
  }
  currentRoomSubscription = { role, branchId, employeeId, deviceId, token: resolvedToken || '' };
  const s = getSocket();
  if (s && s.connected) {
    s.emit('join_room', currentRoomSubscription);
    console.log(`📡 [Socket.io] Joined room for role: ${role}, branch: ${branchId}, emp: ${employeeId}`);
  }
}

/**
 * 🚀 الاشتراك في أحداث مزامنة دفعات البصمات (Punches Batch Synced)
 * يُمكن الواجهات من تحديث الحركات فوراً عند تفريغ طابور الأوفلاين دون تنزيل 5MB
 */
export function subscribeToBatchPunches(onBatchPunches) {
  const s = getSocket();
  if (!s || typeof onBatchPunches !== 'function') return () => {};

  const handler = (payload) => {
    try {
      console.log(`⚡ [Socket.io] punches:batch_synced received (${payload?.count || 0} punches)`);
      onBatchPunches(payload);
    } catch (e) {
      console.warn('[Socket.io] Error in batch punches handler:', e);
    }
  };

  s.on('punches:batch_synced', handler);
  return () => s.off('punches:batch_synced', handler);
}

/**
 * فحص زمن استجابة الـ WebSocket السريع (Fast Ping Probe)
 */
export function probeSocketLatency(timeoutMs = 2000) {
  const s = getSocket();
  if (!s || !s.connected) return Promise.reject(new Error('Socket disconnected'));

  return new Promise((resolve, reject) => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const timer = setTimeout(() => reject(new Error('Socket ping timeout')), timeoutMs);

    s.emit('ping:probe', { clientTimestamp: Date.now() }, (res) => {
      clearTimeout(timer);
      const rtt = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      resolve({ rtt, serverTime: res?.serverTime });
    });
  });
}

/**
 * الاشتراك الفوري في أحداث تحديث الحالة من جميع الأجهزة
 */
export function subscribeToLiveState(callback, key = 'pharmacy-tracker-data') {
  const s = getSocket();
  if (!s || typeof callback !== 'function') return () => {};

  const handler = (payload) => {
    if (
      payload &&
      ((payload.clientId && payload.clientId === CLIENT_SESSION_ID) ||
        (payload.originClientId && payload.originClientId === CLIENT_SESSION_ID))
    ) {
      return;
    }
    if (payload && (!payload.key || payload.key === key)) {
      console.log('⚡ [Socket.io] استلام تحديث فوري جديد من جهاز آخر (Realtime Sync)');
      callback(payload.value);
    }
  };

  s.on('state:updated', handler);

  return () => {
    s.off('state:updated', handler);
  };
}

/**
 * الاشتراك الفوري في أحداث تحديث البصمات الحيوية
 */
export function subscribeToLiveFaces(onUpdated, onDeleted) {
  const s = getSocket();
  if (!s) return () => {};

  const updateHandler = (payload) => onUpdated?.(payload);
  const deleteHandler = (payload) => onDeleted?.(payload);

  s.on('face:updated', updateHandler);
  s.on('face:deleted', deleteHandler);

  return () => {
    s.off('face:updated', updateHandler);
    s.off('face:deleted', deleteHandler);
  };
}

/**
 * الاشتراك الفوري في أحداث إرسال وحفظ الطلبات اللحظية والدفعية (< 5ms)
 */
export function subscribeToLiveRequests(onRequestCreated, onBatchSaved, onPurged) {
  const s = getSocket();
  if (!s) return () => {};

  const createHandler = (payload) => {
    try {
      onRequestCreated?.(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling request:created:', e);
    }
  };

  const batchHandler = (payload) => {
    try {
      onBatchSaved?.(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling requests:batch_saved:', e);
    }
  };

  const purgeHandler = (payload) => {
    try {
      onPurged?.(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling requests:purged:', e);
    }
  };

  s.on('request:created', createHandler);
  s.on('requests:batch_saved', batchHandler);
  s.on('requests:purged', purgeHandler);

  return () => {
    s.off('request:created', createHandler);
    s.off('requests:batch_saved', batchHandler);
    s.off('requests:purged', purgeHandler);
  };
}

/**
 * بث تحديث قرار أو رد على طلب للموظفين فورياً (< 5ms) عبر الـ WebSocket
 */
export function emitLiveRequestUpdated(payload) {
  const s = getSocket();
  if (s && s.connected) {
    try {
      s.emit('request:update', payload);
      return true;
    } catch (e) {
      console.warn('[Socket.io] Error emitting request:update:', e);
    }
  }
  return false;
}

/**
 * الاشتراك الفوري في أحداث قرارات وردود الإدارة ومدير الفرع على الطلبات (< 5ms)
 */
export function subscribeToLiveRequestUpdates(onUpdated) {
  const s = getSocket();
  if (!s || typeof onUpdated !== 'function') return () => {};

  const updateHandler = (payload) => {
    try {
      if (payload && ((payload.clientId && payload.clientId === CLIENT_SESSION_ID) || (payload.originClientId && payload.originClientId === CLIENT_SESSION_ID))) {
        return;
      }
      onUpdated?.(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling request:updated:', e);
    }
  };

  s.on('request:updated', updateHandler);

  return () => {
    s.off('request:updated', updateHandler);
  };
}

/**
 * حفظ وبث الحالة مباشرة عبر الـ WebSocket
 */
export function emitSaveState(state, key = 'pharmacy-tracker-data') {
  const s = getSocket();
  if (s && s.connected) {
    s.emit('state:save', { key, value: state });
    return true;
  }
  return false;
}

/**
 * الاشتراك في إشارات المزامنة التزايدية الخفيفة جداً (Sync Hints < 50 bytes)
 */
export function subscribeToSyncHints(callback) {
  const s = getSocket();
  if (!s || typeof callback !== 'function') return () => {};

  const handler = (payload) => {
    try {
      callback(payload);
    } catch (err) {
      console.warn('[Socket.io] Error in sync hint callback:', err);
    }
  };

  s.on('sync:hint', handler);

  return () => {
    s.off('sync:hint', handler);
  };
}

export function emitSyncHint(payload) {
  const s = getSocket();
  if (s && s.connected) {
    s.emit('sync:hint', payload);
    return true;
  }
  return false;
}

// معرف جلسة فريد للجهاز/التبويب الحالي لمنع الصدى الذاتي (Self-Echo Prevention)
export const CLIENT_SESSION_ID = typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : `client_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

/**
 * بث تغيير ذري لحظي لكائن معين (موظف، وردية، طلب، سلفة، إلخ) لجميع الأجهزة (< 20ms)
 * @param {Object} params
 * @param {string} params.entityType - نوع الكيان ('employee'|'shift'|'roster'|'request'|'adjustment'|'loan'|'branch'|'bylaws'|'settings')
 * @param {string|number} params.entityId - معرف العنصر
 * @param {Object} params.data - البيانات المعدلة
 * @param {'update'|'create'|'delete'} [params.action='update'] - نوع العملية
 */
export function emitEntityChange({ entityType, entityId, data, action = 'update', meta = {} }) {
  const s = getSocket();
  if (!entityType) return false;

  const payload = {
    entityType,
    entityId: entityId ? String(entityId) : (data?.id ? String(data.id) : null),
    data,
    action,
    meta,
    clientId: CLIENT_SESSION_ID,
    timestamp: new Date().toISOString()
  };

  if (s && s.connected) {
    try {
      s.emit('entity:change', payload);
      return true;
    } catch (e) {
      console.warn('[Socket.io] Error emitting entity:change:', e);
    }
  }
  return false;
}

/**
 * الاشتراك في التغييرات والقرارات الذرية اللحظية الواردة من الأجهزة الأخرى (< 30ms)
 * @param {Function} onEntityChanged - دالة معالجة التغيير
 */
export function subscribeToEntityChanges(onEntityChanged) {
  const s = getSocket();
  if (!s || typeof onEntityChanged !== 'function') return () => {};

  const handler = (payload) => {
    try {
      // تجاهل التحديث إذا كان مرسلاً من نفس النافذة أو الجلسة الحالية
      if (
        payload &&
        ((payload.clientId && payload.clientId === CLIENT_SESSION_ID) ||
          (payload.originClientId && payload.originClientId === CLIENT_SESSION_ID))
      ) {
        return;
      }
      onEntityChanged(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling entity:changed:', e);
    }
  };

  s.on('entity:changed', handler);

  return () => {
    s.off('entity:changed', handler);
  };
}

/**
 * 🚀 الاشتراك في أحداث البصمات الذرية الفورية من نقطة الاتصال الخفيفة /api/punches/record
 * يُمكّن لوحة الإدارة والكشاكش من مزامنة الحضور فوراً (< 30ms) دون إعادة جلب 6MB
 * @param {Function} onPunchRecorded - دالة تستقبل { employeeId, actionType, activeShifts, date, time }
 */
export function subscribeToPunchRecorded(onPunchRecorded) {
  const s = getSocket();
  if (!s || typeof onPunchRecorded !== 'function') return () => {};

  const handler = (payload) => {
    try {
      // تجاهل البصمات الصادرة من نفس الجهاز لمنع الحلقات
      if (payload && payload.clientId && payload.clientId === CLIENT_SESSION_ID) return;
      console.log(`⚡ [Socket.io] punch:recorded - emp ${payload?.employeeId} - ${payload?.actionType} at ${payload?.time}`);
      onPunchRecorded(payload);
    } catch (e) {
      console.warn('[Socket.io] Error handling punch:recorded:', e);
    }
  };

  s.on('punch:recorded', handler);

  return () => {
    s.off('punch:recorded', handler);
  };
}


// قناة البث المحلي الفوري لإبطال الجلسات بين التبويبات والنوافذ (0ms Cross-Tab Broadcast)
const authRevocationChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window
  ? new BroadcastChannel('pharmacy-auth-revocation-channel')
  : null;

/**
 * بث أمر إبطال وطرد الجلسات الفوري لجميع الأجهزة والصفحات المتصلة (< 10ms)
 * يدعم البث عبر: WebSockets + BroadcastChannel + localStorage StorageEvent
 * @param {Object} params
 * @param {'owner'|'admin'|'branch'|'employee'} params.role - الدور المستهدف
 * @param {string|number} [params.targetId] - معرف الموظف أو الفرع
 * @param {string} [params.targetCode] - كود الموظف أو كود الفرع
 * @param {number} [params.sessionVersion] - رقم إصدار الجلسة الجديد
 * @param {string} [params.exceptClientId] - استثناء الجهاز الحالي إن وجد
 * @param {string} [params.reason] - سبب الإبطال ('password_changed' | 'manual_termination' | 'suspended')
 * @param {boolean} [params.includeAdmin] - هل يشمل طرد جلسات الأدمن أيضاً
 */
export function emitRevokeSession({ role, targetId = null, targetCode = null, sessionVersion = null, exceptClientId = null, reason = 'password_changed', includeAdmin = false }) {
  if (!role) return false;

  const payload = {
    role,
    targetId: targetId ? String(targetId) : null,
    targetCode: targetCode ? String(targetCode) : null,
    sessionVersion: sessionVersion !== null ? Number(sessionVersion) : null,
    exceptClientId: exceptClientId || null,
    reason,
    includeAdmin: Boolean(includeAdmin),
    clientId: CLIENT_SESSION_ID,
    timestamp: new Date().toISOString()
  };

  // 1. بث فوري محلياً للتبويبات والنوافذ الأخرى على نفس المتصفح/الجهاز عبر BroadcastChannel
  try {
    authRevocationChannel?.postMessage(payload);
  } catch (e) {
    console.warn('[BroadcastChannel] Error posting revocation:', e);
  }

  // 2. إطلاق حدث التخزين المحلي storage event لكافة التبويبات الأخرى
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('pharmacy_auth_revocation_event', JSON.stringify({ ...payload, _t: Date.now() }));
    }
  } catch {}

  // 3. بث فوري سحابي عبر WebSockets لجميع الأجهزة الأخرى عبر السيرفر (< 5ms)
  const s = getSocket();
  if (s && s.connected) {
    try {
      s.emit('auth:revoke_session', payload);
      return true;
    } catch (e) {
      console.warn('[Socket.io] Error emitting auth:revoke_session:', e);
    }
  }
  return false;
}

/**
 * الاشتراك في إشارات إبطال وطرد الجلسات اللحظية الواردة من السيرفر أو الأجهزة الأخرى (< 10ms)
 * يشترك عبر 3 قنوات متوازية: WebSockets + BroadcastChannel + Window Storage Event
 * @param {Function} onRevoked - دالة استدعاء عند تلقي أمر الإبطال
 */
export function subscribeToSessionRevocations(onRevoked) {
  if (typeof onRevoked !== 'function') return () => {};

  const safeHandler = (payload) => {
    try {
      if (!payload || !payload.role) return;
      onRevoked(payload);
    } catch (e) {
      console.warn('[SessionRevocation] Error handling revocation signal:', e);
    }
  };

  // 1. الاستماع عبر WebSockets
  const s = getSocket();
  if (s) {
    s.on('auth:session_revoked', safeHandler);
  }

  // 2. الاستماع عبر BroadcastChannel
  const bcHandler = (event) => {
    if (event?.data) safeHandler(event.data);
  };
  authRevocationChannel?.addEventListener('message', bcHandler);

  // 3. الاستماع عبر Storage Event (للتبويبات الأخرى في نفس المتصفح)
  const storageHandler = (e) => {
    if (e.key === 'pharmacy_auth_revocation_event' && e.newValue) {
      try {
        const parsed = JSON.parse(e.newValue);
        safeHandler(parsed);
      } catch {}
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', storageHandler);
  }

  return () => {
    if (s) {
      s.off('auth:session_revoked', safeHandler);
    }
    authRevocationChannel?.removeEventListener('message', bcHandler);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', storageHandler);
    }
  };
}



