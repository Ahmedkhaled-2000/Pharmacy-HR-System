/**
 * outstockApiClient.js
 * عميل الواجهة الأمامية لنظام النواقص والمشتريات (OutStock Handling System)
 * يتواصل مع مسارات /api/outstock/* ويدعم استرجاع وحفظ التوكن
 */

import { API_BASE_URL, getValidAuthToken } from './apiClient';
import {
  enqueueOfflineOrder,
  cacheOrders,
  getCachedOrders,
  cacheCustomers,
  getCachedCustomers,
  cacheDeficiencies,
  getCachedDeficiencies
} from './outstockOfflineStorage';

export function getOutstockToken() {
  try {
    return localStorage.getItem('outstock_token') ||
      localStorage.getItem('app_auth_token') ||
      localStorage.getItem('token') ||
      localStorage.getItem('pos_token') ||
      localStorage.getItem('app_token') || '';
  } catch {
    return '';
  }
}

export function setOutstockToken(token) {
  try {
    if (token) {
      localStorage.setItem('outstock_token', token);
      localStorage.setItem('app_auth_token', token);
    } else {
      localStorage.removeItem('outstock_token');
    }
  } catch { }
}

export function isTokenExpired(token) {
  if (!token || typeof token !== 'string') return true;
  try {
    const parts = token.split('.');
    if (parts.length >= 2) {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const jsonPayload = decodeURIComponent(atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
      const payload = JSON.parse(jsonPayload);
      if (payload && payload.exp) {
        return payload.exp * 1000 <= Date.now() + 30000;
      }
    }
  } catch { }
  return false;
}

export async function ensureValidOutstockToken(forceRefresh = false) {
  try {
    let token = getOutstockToken();
    if (!forceRefresh && token && !isTokenExpired(token)) {
      return token;
    }
    const freshToken = await getValidAuthToken();
    if (freshToken) {
      setOutstockToken(freshToken);
      return freshToken;
    }
  } catch (e) {
    console.warn('[OutstockApiClient] Token renewal error:', e);
  }
  return getOutstockToken();
}

// ── كاش الذاكرة الحية فائق السرعة ودمج الطلبات المتزامنة (SWR In-Memory Cache) ──
const outstockMemoryCache = new Map();
const outstockInFlightRequests = new Map();

/**
 * إبطال كاش الذاكرة الحية لنظام النواقص جزئياً أو كلياً
 */
export function invalidateOutstockCache(pattern = null) {
  if (!pattern) {
    outstockMemoryCache.clear();
    outstockInFlightRequests.clear();
    return;
  }
  for (const key of outstockMemoryCache.keys()) {
    if (key.includes(pattern)) {
      outstockMemoryCache.delete(key);
    }
  }
  for (const key of outstockInFlightRequests.keys()) {
    if (key.includes(pattern)) {
      outstockInFlightRequests.delete(key);
    }
  }
}

async function executeOutstockFetch(endpoint, options = {}, isRetry = false) {
  let token = getOutstockToken();
  if (!token || isTokenExpired(token)) {
    token = await ensureValidOutstockToken().catch(() => getOutstockToken());
  }

  const url = `${API_BASE_URL}/outstock/${endpoint.replace(/^\/+/, '')}`;

  // استخراج معرّفات الفرع والموظف لدعم التوثيق السلس في ترويسات الطلب
  let activeBranchId = '';
  let activeEmpCode = '';
  try {
    const bRaw = localStorage.getItem('app_current_branch') || localStorage.getItem('outstock_branch');
    if (bRaw) {
      const bObj = JSON.parse(bRaw);
      activeBranchId = bObj.id || bObj.code || bObj.branchCode || '';
    }
    const eRaw = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
    if (eRaw) {
      const eObj = JSON.parse(eRaw);
      activeEmpCode = eObj.code || eObj.employeeCode || eObj.id || '';
    }
  } catch { }

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
    ...(activeBranchId ? { 'x-branch-id': String(activeBranchId) } : {}),
    ...(activeEmpCode ? { 'x-employee-code': String(activeEmpCode) } : {}),
    ...options.headers
  };

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      cache: 'no-store'
    });

    const data = await res.json().catch(() => null);

    // 🛡️ معالج الاعتراض الذكي 401 (Self-Healing 401 Interceptor): تجديد التوكن وإعادة المحاولة تلقائياً لمرة واحدة
    if (res.status === 401 && !isRetry) {
      console.warn('[OutstockApiClient] 401 Unauthorized encountered. Attempting silent token renewal & auto-retry...');
      const renewedToken = await ensureValidOutstockToken(true);
      if (renewedToken) {
        return await executeOutstockFetch(endpoint, options, true);
      }
    }

    if (!res.ok) {
      const errorMsg = data?.error || `خطأ في الخادم (${res.status})`;
      return { success: false, error: errorMsg, status: res.status };
    }

    return data || { success: true };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { success: false, aborted: true, error: 'تم إلغاء الطلب السابق' };
    }
    console.warn('[OutstockApiClient Error]:', err.message);
    return { success: false, error: 'تعذر الاتصال بالخادم، يرجى التحقق من الشبكة', networkError: true };
  }
}

async function outstockRequest(endpoint, options = {}, ttlMs = 0, forceRefresh = false) {
  const method = (options.method || 'GET').toUpperCase();

  // في عمليات الكتابة، يتم الإرسال وإبطال الكاش المرتبط تلقائياً
  if (method !== 'GET') {
    const res = await executeOutstockFetch(endpoint, options);
    if (res?.success) {
      if (endpoint.startsWith('orders') || endpoint.startsWith('procurement')) {
        invalidateOutstockCache('orders');
        invalidateOutstockCache('procurement');
        invalidateOutstockCache('notifications');
        invalidateOutstockCache('owner');
        invalidateOutstockCache('reports');
      } else if (endpoint.startsWith('medications') || endpoint.startsWith('catalog')) {
        invalidateOutstockCache('medications');
        invalidateOutstockCache('catalog');
      } else {
        invalidateOutstockCache();
      }
    }
    return res;
  }

  // كاش SWR للعمليات بدون انتظار
  if (ttlMs > 0) {
    const cacheKey = `${endpoint}_${options.body || ''}`;
    const now = Date.now();
    const cached = outstockMemoryCache.get(cacheKey);

    if (!forceRefresh && cached && (now - cached.timestamp < ttlMs)) {
      return cached.data;
    }

    // عندما يمرر المستدعي AbortSignal، نتجنب مشاركة نفس الـ Promise حتى لا يلغي أحد المستدعين طلب الآخر
    if (options.signal) {
      const data = await executeOutstockFetch(endpoint, options);
      if (data && data.success) {
        outstockMemoryCache.set(cacheKey, { data, timestamp: Date.now() });
      }
      return data;
    }

    // دمج الطلبات المتزامنة المتطابقة
    if (outstockInFlightRequests.has(cacheKey)) {
      return outstockInFlightRequests.get(cacheKey);
    }

    const reqPromise = (async () => {
      try {
        const data = await executeOutstockFetch(endpoint, options);
        if (data && data.success) {
          // إذا لم يتم إبطال أو مسح الطلب أثناء وجوده في الهواء
          if (outstockInFlightRequests.has(cacheKey)) {
            outstockMemoryCache.set(cacheKey, { data, timestamp: Date.now() });
          }
        }
        return data;
      } finally {
        outstockInFlightRequests.delete(cacheKey);
      }
    })();

    outstockInFlightRequests.set(cacheKey, reqPromise);
    return reqPromise;
  }

  return executeOutstockFetch(endpoint, options);
}

// ── 1. المصادقة ─────────────────────────────────────────────────────────────
export async function outstockLogin(username, password) {
  const res = await outstockRequest('login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
  if (res?.success && res?.token) {
    setOutstockToken(res.token);
  }
  return res;
}

export async function outstockGetMe() {
  return await outstockRequest('me', { method: 'GET' });
}

export async function outstockChangePassword(oldPassword, newPassword) {
  return await outstockRequest('change-password', {
    method: 'POST',
    body: JSON.stringify({ oldPassword, newPassword })
  });
}

// ── 2. الفروع ────────────────────────────────────────────────────────────────
export async function outstockGetBranches(options = {}) {
  return await outstockRequest('branches', { method: 'GET' }, 60000, options.forceRefresh);
}

export async function outstockSaveBranch(branchData) {
  return await outstockRequest('branches', {
    method: 'POST',
    body: JSON.stringify(branchData)
  });
}

// ── 2.1 موظفو الفروع ────────────────────────────────────────────────────────
export async function outstockGetEmployees(branchId = '') {
  const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
  const res = await outstockRequest(`employees${qs}`, { method: 'GET' });
  if (res?.success && Array.isArray(res.employees)) {
    try {
      localStorage.setItem(`outstock_cached_employees_${branchId || 'all'}`, JSON.stringify(res.employees));
    } catch { }
    return res;
  }
  try {
    const cached = localStorage.getItem(`outstock_cached_employees_${branchId || 'all'}`) || localStorage.getItem('outstock_cached_employees_all');
    if (cached) {
      return { success: true, employees: JSON.parse(cached), isFromCache: true };
    }
  } catch { }
  return res || { success: false, employees: [] };
}

// ── 3. المستخدمين ───────────────────────────────────────────────────────────
export async function outstockGetUsers() {
  return await outstockRequest('users', { method: 'GET' });
}

export async function outstockSaveUser(userData) {
  return await outstockRequest('users', {
    method: 'POST',
    body: JSON.stringify(userData)
  });
}

// ── 4. العملاء ──────────────────────────────────────────────────────────────
export async function outstockGetCustomers(params = {}) {
  const qs = new URLSearchParams();
  if (params.search) qs.append('search', params.search);
  if (params.phone) qs.append('phone', params.phone);
  if (params.productSearch) qs.append('productSearch', params.productSearch);
  if (params.category_scope) qs.append('category_scope', params.category_scope);
  if (params.branchId) qs.append('branchId', params.branchId);

  const res = await outstockRequest(`customers?${qs.toString()}`, { method: 'GET' });
  if (res?.success && Array.isArray(res.customers)) {
    // تحديث الكاش العام إذا كان الطلب لكامل قائمة العملاء، أو دمج العميل بالذاكرة المحلية
    if (!params.phone && !params.search && !params.productSearch) {
      cacheCustomers(res.customers);
    } else if (res.customers.length > 0) {
      try {
        const cached = getCachedCustomers() || [];
        const merged = [...cached];
        res.customers.forEach((nc) => {
          const idx = merged.findIndex((c) => c.id === nc.id || (c.whatsapp_phone && c.whatsapp_phone === nc.whatsapp_phone));
          if (idx >= 0) merged[idx] = { ...merged[idx], ...nc };
          else merged.unshift(nc);
        });
        cacheCustomers(merged.slice(0, 500));
      } catch (_) { }
    }
    return res;
  }

  // دعم الأوفلاين: استرجاع من الكاش المحلي
  if (res?.networkError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    const cached = getCachedCustomers();
    if (cached && cached.length > 0) {
      let filtered = cached;
      if (params.search) {
        const s = String(params.search).toLowerCase().trim();
        filtered = filtered.filter(c =>
          (c.full_name && c.full_name.toLowerCase().includes(s)) ||
          (c.whatsapp_phone && c.whatsapp_phone.includes(s)) ||
          (c.customer_code && c.customer_code.toLowerCase().includes(s))
        );
      }
      if (params.phone) {
        const ph = String(params.phone).replace(/\D/g, '');
        filtered = filtered.filter(c =>
          (c.whatsapp_phone && c.whatsapp_phone.includes(ph)) ||
          (c.landline_phone && c.landline_phone.includes(ph))
        );
      }
      return { success: true, customers: filtered, isFromCache: true };
    }
  }

  return res;
}

export async function outstockGetCustomerHistory(customerId) {
  return await outstockRequest(`customers/${customerId}/history`, { method: 'GET' });
}

export async function outstockSaveCustomer(customerData) {
  return await outstockRequest('customers', {
    method: 'POST',
    body: JSON.stringify(customerData)
  });
}

// ── 5. طلبات العملاء ────────────────────────────────────────────────────────
export async function outstockGetOrders(params = {}, options = {}) {
  const qs = new URLSearchParams();
  if (params.branchId) qs.append('branchId', params.branchId);
  if (params.status) qs.append('status', params.status);
  if (params.orderType) qs.append('orderType', params.orderType);
  if (params.search) qs.append('search', params.search);
  if (params.dateFrom) qs.append('dateFrom', params.dateFrom);
  if (params.dateTo) qs.append('dateTo', params.dateTo);
  if (params.limit) qs.append('limit', String(params.limit));
  if (params.transferredOnly) qs.append('transferredOnly', String(params.transferredOnly));
  if (params.transferDirection) qs.append('transferDirection', params.transferDirection);

  const res = await outstockRequest(`orders?${qs.toString()}`, { method: 'GET' }, 15000, options.forceRefresh);
  if (res?.success && Array.isArray(res.orders)) {
    if (params.branchId && !params.orderType && !params.dateFrom && !params.transferredOnly) {
      try {
        cacheOrders(params.branchId, res.orders);
      } catch (_) { }
      try {
        const cached = getCachedOrders(params.branchId);
        if (Array.isArray(cached) && cached.length > 0) {
          const offlineOnly = cached.filter(o => o.is_offline_pending);
          if (offlineOnly.length > 0) {
            const serverIds = new Set(res.orders.map(o => o.id));
            const pendingToAdd = offlineOnly.filter(o => !serverIds.has(o.id));
            return { ...res, orders: [...pendingToAdd, ...res.orders] };
          }
        }
      } catch (_) { }
    }
    return res;
  }

  // استرجاع الكاش المحلي فورا عند انقطاع الشبكة مع دمج طلبات الأوفلاين
  if (params.branchId && (res?.networkError || (typeof navigator !== 'undefined' && !navigator.onLine))) {
    const cached = getCachedOrders(params.branchId);
    if (cached && cached.length > 0) {
      let filtered = cached;
      if (params.status === 'active') {
        filtered = filtered.filter(o => {
          const st = o.order_status || o.orderStatus;
          return st !== 'delivered' && st !== 'cancelled';
        });
      }
      if (params.orderType) {
        filtered = filtered.filter(o => (o.order_type || o.orderType || 'customer') === params.orderType);
      }
      if (params.search) {
        const s = String(params.search).toLowerCase().trim();
        filtered = filtered.filter(o =>
          (o.order_number && o.order_number.toLowerCase().includes(s)) ||
          (o.customer_name && o.customer_name.toLowerCase().includes(s)) ||
          (o.customer_phone && o.customer_phone.includes(s)) ||
          (o.barcode_data && o.barcode_data.includes(s))
        );
      }
      return { success: true, orders: filtered, isFromCache: true };
    }
  }

  return res;
}

export async function outstockGetTransferredOrders(params = {}) {
  return outstockGetOrders({
    ...params,
    transferredOnly: true
  });
}

export async function outstockCreateOrder(orderData) {
  // إذا كان الجهاز في وضع عدم الاتصال حالياً، يتم الحفظ في طابور الأوفلاين مباشرة
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    try {
      const offlineOrder = enqueueOfflineOrder(orderData);
      return {
        success: true,
        order: offlineOrder,
        isOffline: true,
        message: 'تم حفظ الطلب محلياً بنجاح (وضع عدم الاتصال)، وسيتم مزامنته تلقائياً فور عودة الاتصال'
      };
    } catch (e) {
      return { success: false, error: 'تعذر الحفظ محلياً: ' + e.message };
    }
  }

  const res = await outstockRequest('orders', {
    method: 'POST',
    body: JSON.stringify(orderData)
  });

  // إذا فشل الطلب بسبب انقطاع مفاجئ في الشبكة، نحفظه كأوفلاين بدون خسارة بيانات العميل
  if (res?.networkError) {
    try {
      const offlineOrder = enqueueOfflineOrder(orderData);
      return {
        success: true,
        order: offlineOrder,
        isOffline: true,
        message: 'تعذر الوصول للخادم - تم حفظ الطلب محلياً بنجاح وسيتم إرساله تلقائياً فور توفر الشبكة'
      };
    } catch (e) {
      return res;
    }
  }

  return res;
}

export async function outstockDeliverOrder(orderId, settlementData = {}) {
  return await outstockRequest(`orders/${orderId}/deliver`, {
    method: 'POST',
    body: JSON.stringify(settlementData)
  });
}

export const outstockSettleAndDeliverOrder = outstockDeliverOrder;

export async function outstockReceiveBranchStockOrder(orderId, payload = {}) {
  return await outstockRequest(`orders/${orderId}/receive-branch-stock`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockCancelOrderItem(orderId, payload = {}) {
  return await outstockRequest(`orders/${orderId}/cancel-item`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockMarkWhatsappNotified(orderId) {
  return await outstockRequest(`orders/${orderId}/whatsapp`, {
    method: 'POST'
  });
}

// ── 6. إدارة المشتريات ──────────────────────────────────────────────────────
export async function outstockGetProcurementAggregated(params = {}, options = {}) {
  const qs = new URLSearchParams();
  if (params.category || params.itemType) qs.append('category', params.category || params.itemType);
  if (params.branchId) qs.append('branchId', params.branchId);
  if (params.status) qs.append('status', params.status);
  if (params.cutoffTime) qs.append('cutoffTime', params.cutoffTime);
  if (params.dateFrom) qs.append('dateFrom', params.dateFrom);
  if (params.dateTo) qs.append('dateTo', params.dateTo);
  const shouldForce = Boolean(options.forceRefresh || params.forceRefresh);
  return await outstockRequest(`procurement/aggregated?${qs.toString()}`, { method: 'GET' }, 12000, shouldForce);
}

export async function outstockGetCyclesConfig() {
  return await outstockRequest('procurement/cycles-config', { method: 'GET' });
}

export async function outstockSaveCyclesConfig(data) {
  return await outstockRequest('procurement/cycles-config', {
    method: 'POST',
    body: JSON.stringify(data)
  });
}

export async function outstockBulkImportCustomers(customers) {
  return await outstockRequest('customers/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ customers })
  });
}

export async function outstockProcurementItemAction(payload) {
  return await outstockRequest('procurement/item-action', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockProcurementBatchItemActions(actions) {
  return await outstockRequest('procurement/batch-item-actions', {
    method: 'POST',
    body: JSON.stringify({ actions })
  });
}

export async function outstockConvertItemType(payload) {
  return await outstockRequest('procurement/convert-item-type', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetProcurementTracking(params = {}) {
  const qs = new URLSearchParams();
  if (params.branchId) qs.append('branchId', params.branchId);
  if (params.status) qs.append('status', params.status);
  if (params.category || params.itemType) qs.append('category', params.category || params.itemType);
  if (params.dateFrom) qs.append('dateFrom', params.dateFrom);
  if (params.dateTo) qs.append('dateTo', params.dateTo);
  return await outstockRequest(`procurement/delivery-tracking?${qs.toString()}`, { method: 'GET' });
}

export async function outstockGetUnavailableItems(params = {}, forceRefresh = false) {
  const safeParams = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safeParams.category_scope) qs.append('category_scope', safeParams.category_scope);
  if (safeParams.categoryScope) qs.append('category_scope', safeParams.categoryScope);
  if (safeParams.category) qs.append('category', safeParams.category);
  if (safeParams.itemType) qs.append('itemType', safeParams.itemType);
  if (safeParams.branchId) qs.append('branchId', safeParams.branchId);
  if (safeParams.search) qs.append('search', safeParams.search);
  const query = qs.toString();
  return await outstockRequest(`procurement/unavailable-items${query ? `?${query}` : ''}`, { method: 'GET' }, 15000, Boolean(forceRefresh));
}

export async function outstockNotifyRestocked(payload) {
  return await outstockRequest('procurement/notify-restocked', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockAddManualUnavailableItem(payload) {
  return await outstockRequest('procurement/unavailable-items', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockImportUnavailableItems(payload) {
  return await outstockRequest('procurement/unavailable-items/import', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

// ── 7. أدوية النواقص والرصيد ────────────────────────────────────────────────
export async function outstockGetDeficiencies(params = {}, forceRefresh = false) {
  const qs = new URLSearchParams();
  if (params.branchId) qs.append('branchId', params.branchId);
  if (params.search) qs.append('search', params.search);

  const res = await outstockRequest(`deficiencies?${qs.toString()}`, { method: 'GET' }, 15000, forceRefresh);
  if (res?.success && Array.isArray(res.deficiencies)) {
    if (params.branchId) cacheDeficiencies(params.branchId, res.deficiencies);
    return res;
  }

  // دعم الأوفلاين للنواقص
  if (params.branchId && (res?.networkError || (typeof navigator !== 'undefined' && !navigator.onLine))) {
    const cached = getCachedDeficiencies(params.branchId);
    if (cached && cached.length > 0) {
      let filtered = cached;
      if (params.search) {
        const s = String(params.search).toLowerCase().trim();
        filtered = filtered.filter(d =>
          (d.medication_name && d.medication_name.toLowerCase().includes(s))
        );
      }
      return { success: true, deficiencies: filtered, isFromCache: true };
    }
  }

  return res;
}

export async function outstockReorderDeficiency(deficiencyId, responsiblePharmacist) {
  return await outstockRequest('deficiencies/reorder', {
    method: 'POST',
    body: JSON.stringify({ deficiencyId, responsiblePharmacist })
  });
}

export async function outstockGetBranchStock(branchId = '', forceRefresh = false, includeDelivered = false, month = '', orderType = 'all', itemType = 'all') {
  const qs = new URLSearchParams();
  if (branchId && branchId !== 'all') qs.append('branchId', branchId);
  if (includeDelivered) qs.append('includeDelivered', 'true');
  if (month && month !== 'all') qs.append('month', month);
  if (orderType && orderType !== 'all') qs.append('orderType', orderType);
  if (itemType && itemType !== 'all') qs.append('itemType', itemType);
  const queryStr = qs.toString();
  return await outstockRequest(`branch-stock${queryStr ? `?${queryStr}` : ''}`, { method: 'GET' }, 15000, forceRefresh);
}

export async function outstockGetBranchStockItemOrders({ branchId = '', medicationName = '', unitType = '', month = '', orderType = 'all' } = {}, forceRefresh = false) {
  const qs = new URLSearchParams();
  if (branchId && branchId !== 'all') qs.append('branchId', branchId);
  if (medicationName) qs.append('medicationName', medicationName);
  if (unitType) qs.append('unitType', unitType);
  if (month && month !== 'all') qs.append('month', month);
  if (orderType && orderType !== 'all') qs.append('orderType', orderType);
  return await outstockRequest(`branch-stock/item-orders?${qs.toString()}`, { method: 'GET' }, 15000, forceRefresh);
}

// ── 8. لوحة المالك ──────────────────────────────────────────────────────────
export async function outstockGetOwnerOverview(monthOrForce = false, forceRefresh = false, orderType = 'all') {
  const isBoolArg = typeof monthOrForce === 'boolean';
  const actualForce = isBoolArg ? monthOrForce : Boolean(forceRefresh);
  const monthVal = !isBoolArg && typeof monthOrForce === 'string' ? monthOrForce.trim() : '';
  const qs = new URLSearchParams();
  if (monthVal && monthVal !== 'all') qs.append('month', monthVal);
  if (orderType && orderType !== 'all') qs.append('orderType', orderType);
  if (actualForce) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/overview${queryStr ? `?${queryStr}` : ''}`, { method: 'GET' }, 15000, actualForce);
}

export async function outstockGetOwnerRespondedItems(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.branchId && safe.branchId !== 'all') qs.append('branchId', safe.branchId);
  if (safe.decision && safe.decision !== 'all') qs.append('decision', safe.decision);
  if (safe.categoryScope) qs.append('categoryScope', safe.categoryScope);
  if (safe.itemType && safe.itemType !== 'all') qs.append('itemType', safe.itemType);
  if (safe.orderType && safe.orderType !== 'all') qs.append('orderType', safe.orderType);
  if (safe.month) qs.append('month', safe.month);
  if (safe.fromDate) qs.append('fromDate', safe.fromDate);
  if (safe.toDate) qs.append('toDate', safe.toDate);
  if (safe.search) qs.append('search', safe.search);
  if (safe.page) qs.append('page', String(safe.page));
  if (safe.pageSize) qs.append('pageSize', String(safe.pageSize));
  if (forceRefresh) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/responded-items${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 20000, forceRefresh);
}

export async function outstockGetOwnerSlaItems(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.branchId && safe.branchId !== 'all') qs.append('branchId', safe.branchId);
  if (safe.speedFilter && safe.speedFilter !== 'all') qs.append('speedFilter', safe.speedFilter);
  if (safe.decisionStage && safe.decisionStage !== 'all') qs.append('decisionStage', safe.decisionStage);
  if (safe.orderType && safe.orderType !== 'all') qs.append('orderType', safe.orderType);
  if (safe.month) qs.append('month', safe.month);
  if (safe.fromDate) qs.append('fromDate', safe.fromDate);
  if (safe.toDate) qs.append('toDate', safe.toDate);
  if (safe.search) qs.append('search', safe.search);
  if (safe.page) qs.append('page', String(safe.page));
  if (safe.pageSize) qs.append('pageSize', String(safe.pageSize));
  if (forceRefresh) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/sla-items${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 25000, forceRefresh);
}

export async function outstockGetProcurementMonitoring(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.month) qs.append('month', safe.month);
  if (safe.compareMonth) qs.append('compareMonth', safe.compareMonth);
  if (safe.branchId && safe.branchId !== 'all') qs.append('branchId', safe.branchId);
  if (safe.shortageScope) qs.append('shortageScope', safe.shortageScope);
  if (safe.itemType) qs.append('itemType', safe.itemType);
  if (safe.orderType && safe.orderType !== 'all') qs.append('orderType', safe.orderType);
  if (safe.search) qs.append('search', safe.search);
  if (forceRefresh) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/procurement-monitoring${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 25000, forceRefresh);
}

export async function outstockGetOwnerProcurementTeamKpi(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.branchId && safe.branchId !== 'all') qs.append('branchId', safe.branchId);
  if (safe.orderType && safe.orderType !== 'all') qs.append('orderType', safe.orderType);
  if (safe.dateRangeType) qs.append('dateRangeType', safe.dateRangeType);
  if (safe.month) qs.append('month', safe.month);
  if (safe.search) qs.append('search', safe.search);
  if (forceRefresh) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/procurement-team-kpi${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 20000, forceRefresh);
}

export async function outstockGetBranchFinancialOrders(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.branchId) qs.append('branchId', safe.branchId);
  if (safe.month) qs.append('month', safe.month);
  if (safe.fromDate) qs.append('fromDate', safe.fromDate);
  if (safe.toDate) qs.append('toDate', safe.toDate);
  if (safe.orderType) qs.append('orderType', safe.orderType);
  if (safe.status && safe.status !== 'all') qs.append('status', safe.status);
  if (safe.search) qs.append('search', safe.search);
  if (safe.page) qs.append('page', String(safe.page));
  if (safe.pageSize) qs.append('pageSize', String(safe.pageSize));
  const queryStr = qs.toString();
  return await outstockRequest(`owner/branch-financial-orders${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 20000, forceRefresh);
}

export async function outstockGetOwnerEmployeeSales(params = {}, forceRefresh = false) {
  const safe = params && typeof params === 'object' ? params : {};
  const qs = new URLSearchParams();
  if (safe.branchId && safe.branchId !== 'all') qs.append('branchId', safe.branchId);
  if (safe.orderType) qs.append('orderType', safe.orderType);
  if (safe.statusFilter && safe.statusFilter !== 'all') qs.append('statusFilter', safe.statusFilter);
  if (safe.smartSearch) qs.append('smartSearch', safe.smartSearch);
  if (safe.employeeSearch) qs.append('employeeSearch', safe.employeeSearch);
  if (safe.customerSearch) qs.append('customerSearch', safe.customerSearch);
  if (safe.fromDate) qs.append('fromDate', safe.fromDate);
  if (safe.toDate) qs.append('toDate', safe.toDate);
  if (safe.month) qs.append('month', safe.month);
  if (safe.compareMonth) qs.append('compareMonth', safe.compareMonth);
  if (safe.commissionType) qs.append('commissionType', safe.commissionType);
  if (safe.commissionValue !== undefined && safe.commissionValue !== null) qs.append('commissionValue', String(safe.commissionValue));
  if (safe.page) qs.append('page', String(safe.page));
  if (safe.pageSize) qs.append('pageSize', String(safe.pageSize));
  if (forceRefresh) qs.append('forceRefresh', '1');
  const queryStr = qs.toString();
  return await outstockRequest(`owner/employee-sales${queryStr ? `?${queryStr}` : ''}`, { method: 'GET', ...(safe.signal ? { signal: safe.signal } : {}) }, 25000, forceRefresh);
}

export async function outstockGetCrossBranchItemHistory(medicationName, limit = 80, forceRefresh = false) {
  const qs = new URLSearchParams({
    medicationName: String(medicationName || '').trim(),
    limit: String(limit)
  });
  return await outstockRequest(`medications/cross-branch-history?${qs.toString()}`, { method: 'GET' }, 15000, forceRefresh);
}

// ── 9. كتالوج أدوية هيئة الدواء المصرية ودراج آي (EDA & Drug Eye Catalog) ───
export async function outstockSearchMedications(term, limit = 15, itemType = null) {
  const clean = String(term || '').trim();
  // إذا لم يكن هناك نص ولا تصنيف محدد وطلب إكمال تلقائي صغير، نرجع مصفوفة فارغة لتفادي الاستعلام العشوائي
  if (!clean && (!itemType || itemType === 'all') && limit < 30) {
    return { success: true, medications: [] };
  }

  const params = { limit: String(limit) };
  if (clean) params.q = clean;
  if (itemType && itemType !== 'all') {
    params.itemType = itemType;
  }
  const qs = new URLSearchParams(params);
  const res = await outstockRequest(`medications/search?${qs.toString()}`, { method: 'GET' });
  if (res?.success && Array.isArray(res.medications)) {
    return res;
  }
  return { success: false, medications: [], error: res?.error || 'فشل البحث في كتالوج الأدوية' };
}

export async function outstockGetSubstitutes(genericName, excludeId = null) {
  if (!genericName) return { success: true, substitutes: [] };
  const qs = new URLSearchParams({ generic: genericName });
  if (excludeId) qs.append('excludeId', excludeId);

  return await outstockRequest(`medications/substitutes?${qs.toString()}`, { method: 'GET' });
}

export async function outstockSyncMedications(medications, source) {
  return await outstockRequest('medications/sync', {
    method: 'POST',
    body: JSON.stringify({ medications, source })
  });
}

export async function outstockGetMedicationStats() {
  return await outstockRequest('medications/stats', { method: 'GET' });
}

export async function outstockUpdateMedicationPrice({ medicationId, newPublicPrice, packSize, reason, decreeNumber }) {
  return await outstockRequest('medications/update-price', {
    method: 'POST',
    body: JSON.stringify({ medicationId, newPublicPrice, packSize, reason, decreeNumber })
  });
}

export async function outstockBulkUpdatePrices({ items, source, decreeNumber }) {
  return await outstockRequest('medications/bulk-price-update', {
    method: 'POST',
    body: JSON.stringify({ items, source, decreeNumber })
  });
}

export async function outstockSyncCloudCatalog() {
  return await outstockRequest('medications/sync-cloud', {
    method: 'POST',
    body: JSON.stringify({})
  });
}

export async function outstockGetPriceAuditLogs({ page = 1, limit = 50, search = '' } = {}) {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (search) qs.append('search', search);
  return await outstockRequest(`medications/price-audit-logs?${qs.toString()}`, { method: 'GET' });
}

// ── 10. إعدادات وهوية الصيدلية والشعار بالفاتورة ─────────────────────────────
export async function outstockGetSettings(options = {}) {
  const res = await outstockRequest('settings', { method: 'GET' }, 60000, options.forceRefresh);
  if (res?.success && res.settings) {
    try {
      localStorage.setItem('outstock_general_settings', JSON.stringify(res.settings));
    } catch { }
    return res;
  }

  // دعم استرجاع الإعدادات من التخزين المحلي في حال عدم توفر الاتصال
  try {
    const cached = localStorage.getItem('outstock_general_settings');
    if (cached) {
      return { success: true, settings: JSON.parse(cached), isFromCache: true };
    }
  } catch { }

  return res;
}

export async function outstockSaveSettings(settingsData) {
  const res = await outstockRequest('settings', {
    method: 'POST',
    body: JSON.stringify(settingsData)
  });

  if (res?.success && res.settings) {
    try {
      localStorage.setItem('outstock_general_settings', JSON.stringify(res.settings));
    } catch { }
  }

  return res;
}

// ── 11. كارتة الصنف، إضافة وتعديل الأدوية والتقارير المالية ──────────────
export async function outstockGetMedicationMasterCard(medicationId) {
  return await outstockRequest(`medications/${medicationId}/master-card`, { method: 'GET' });
}

export async function outstockAddNewMedication(medicationData) {
  return await outstockRequest('medications', {
    method: 'POST',
    body: JSON.stringify(medicationData)
  });
}

export async function outstockDeleteMedication(medicationId) {
  return await outstockRequest(`medications/${medicationId}`, {
    method: 'DELETE'
  });
}

export async function outstockUpdateMedicationDetails(medicationId, updateData) {
  return await outstockRequest(`medications/${medicationId}`, {
    method: 'PUT',
    body: JSON.stringify(updateData)
  });
}

export async function outstockGetFinancialReports({ branchId, fromDate, toDate, month, orderType = 'customer', signal, forceRefresh = false } = {}) {
  const qs = new URLSearchParams();
  if (branchId) qs.append('branchId', branchId);
  if (month) qs.append('month', month);
  if (fromDate) qs.append('fromDate', fromDate);
  if (toDate) qs.append('toDate', toDate);
  if (orderType) qs.append('orderType', orderType);
  if (forceRefresh) qs.append('forceRefresh', '1');
  return await outstockRequest(`reports/financial?${qs.toString()}`, { method: 'GET', ...(signal ? { signal } : {}) }, 45000, Boolean(forceRefresh));
}

export async function outstockGetEmployeeSalesReport({ branchId, dateFrom, dateTo, forceRefresh = false } = {}) {
  const qs = new URLSearchParams();
  if (branchId) qs.append('branchId', branchId);
  if (dateFrom) qs.append('dateFrom', dateFrom);
  if (dateTo) qs.append('dateTo', dateTo);
  return await outstockRequest(`reports/employee-sales?${qs.toString()}`, { method: 'GET' }, 20000, Boolean(forceRefresh));
}

export async function outstockGetRebalanceSuggestions(forceRefresh = false) {
  return await outstockRequest('reports/rebalance-suggestions', { method: 'GET' }, 15000, Boolean(forceRefresh));
}

// ── 12. التحقق من كود الموظف السري (طلب العميل وتسليم الطلب) ───────────────────
export async function outstockVerifyEmployeeCode(code) {
  const res = await outstockRequest('verify-employee-code', {
    method: 'POST',
    body: JSON.stringify({ code })
  });
  if (res?.success && res.token) {
    setOutstockToken(res.token);
  }
  return res;
}

// ── 13. البحث عن المواد الفعالة ──────────────────────────────────────────────
export async function outstockSearchActiveIngredients(query, limit = 30) {
  const qs = new URLSearchParams({ query: query || '', limit: String(limit) });
  return await outstockRequest(`active-ingredients?${qs.toString()}`, { method: 'GET' });
}

// ── 14. فريق المشتريات وصلاحيات الأعضاء ───────────────────────────────────────
export async function outstockGetProcurementTeam() {
  return await outstockRequest('procurement-team', { method: 'GET' });
}

export async function outstockAddProcurementTeamMember(userData) {
  return await outstockRequest('procurement-team', {
    method: 'POST',
    body: JSON.stringify(userData)
  });
}

export async function outstockUpdateProcurementTeamMember(id, userData) {
  return await outstockRequest(`procurement-team/${id}`, {
    method: 'PUT',
    body: JSON.stringify(userData)
  });
}

export async function outstockDeleteProcurementTeamMember(id) {
  return await outstockRequest(`procurement-team/${id}`, { method: 'DELETE' });
}

export async function outstockUpdateProcurementManagerProfile(profileData) {
  return await outstockRequest('procurement-manager/profile', {
    method: 'POST',
    body: JSON.stringify(profileData)
  });
}

// ── 15. صلاحيات الفروع (تعديل الأسعار والخصومات) ─────────────────────────────
export async function outstockGetBranchPermissions() {
  return await outstockRequest('settings/branch-permissions', { method: 'GET' });
}

export async function outstockSaveBranchPermissions(permissions) {
  return await outstockRequest('settings/branch-permissions', {
    method: 'POST',
    body: JSON.stringify(permissions)
  });
}

// ── 16. طلبات الاستعلام وتعديل وإضافة الأصناف ────────────────────────────────
export async function outstockGetMedicationRequests(params = {}) {
  const qs = new URLSearchParams();
  if (params.branchId) qs.append('branchId', params.branchId);
  if (params.status) qs.append('status', params.status);
  if (params.requestType) qs.append('requestType', params.requestType);
  if (params.categoryScope) qs.append('categoryScope', params.categoryScope);
  if (params.category_scope) qs.append('category_scope', params.category_scope);
  return await outstockRequest(`medication-requests?${qs.toString()}`, { method: 'GET' });
}

export async function outstockCreateMedicationRequest(requestData) {
  return await outstockRequest('medication-requests', {
    method: 'POST',
    body: JSON.stringify(requestData)
  });
}

export async function outstockReplyMedicationRequest(id, replyData) {
  return await outstockRequest(`medication-requests/${id}/reply`, {
    method: 'PUT',
    body: JSON.stringify(replyData)
  });
}

export async function outstockApproveNewItemRequest(id, medicationData) {
  return await outstockRequest(`medication-requests/${id}/approve-new-item`, {
    method: 'POST',
    body: JSON.stringify({ medicationData })
  });
}

export async function outstockSendMedicationRequestWhatsApp(id, payload = {}) {
  return await outstockRequest(`medication-requests/${id}/whatsapp`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockConvertMedicationRequestToOrder(id, payload = {}) {
  return await outstockRequest(`medication-requests/${id}/convert-to-order`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockMarkMedicationRequestsRead(payload = {}) {
  const body = typeof payload === 'string' ? { branchId: payload } : payload;
  return await outstockRequest('medication-requests/mark-read', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}

export async function outstockMarkMedicationRequestRead(id) {
  return await outstockRequest(`medication-requests/${id}/mark-read`, {
    method: 'POST'
  });
}

// ── 17. الموردين وحسابات الأجل ────────────────────────────────────────────────
export async function outstockGetSuppliers(params = {}) {
  const qs = new URLSearchParams();
  if (params?.month) qs.append('month', params.month);
  const qStr = qs.toString() ? `?${qs.toString()}` : '';
  return await outstockRequest(`suppliers${qStr}`, { method: 'GET' });
}

export async function outstockRolloverSupplierLimits({ targetMonth, previousMonth, supplierId } = {}) {
  return await outstockRequest('suppliers/rollover-credit-limits', {
    method: 'POST',
    body: JSON.stringify({ targetMonth, previousMonth, supplierId })
  });
}

export async function outstockSaveSupplierMonthlyLimit(supplierId, limitData) {
  return await outstockRequest(`suppliers/${supplierId}/monthly-limit`, {
    method: 'PUT',
    body: JSON.stringify(limitData)
  });
}

export async function outstockSaveSupplier(supplierData) {
  return await outstockRequest('suppliers', {
    method: 'POST',
    body: JSON.stringify(supplierData)
  });
}

export async function outstockUpdateSupplier(id, supplierData) {
  return await outstockRequest(`suppliers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(supplierData)
  });
}

export async function outstockDeleteSupplier(id) {
  return await outstockRequest(`suppliers/${id}`, { method: 'DELETE' });
}

export async function outstockGetSupplierWithdrawals(supplierId, params = {}) {
  const qs = new URLSearchParams();
  if (params.search) qs.append('search', params.search);
  if (params.month) qs.append('month', params.month);
  return await outstockRequest(`suppliers/${supplierId}/withdrawals?${qs.toString()}`, { method: 'GET' });
}

export async function outstockAddSupplierWithdrawal(supplierId, withdrawalData) {
  return await outstockRequest(`suppliers/${supplierId}/withdrawals`, {
    method: 'POST',
    body: JSON.stringify(withdrawalData)
  });
}

export async function outstockSettleSupplierClaim(supplierId, paymentData) {
  return await outstockRequest(`suppliers/${supplierId}/settle`, {
    method: 'POST',
    body: JSON.stringify(paymentData)
  });
}

export async function outstockGetSupplierPayments(supplierId) {
  return await outstockRequest(`suppliers/${supplierId}/payments`, { method: 'GET' });
}

// ── 18. فواتير الموردين والربط مع Google Drive ────────────────────────────────
export async function outstockGetSupplierInvoices(params = {}) {
  const qs = new URLSearchParams();
  if (params.supplierId) qs.append('supplierId', params.supplierId);
  if (params.dateFrom) qs.append('dateFrom', params.dateFrom);
  if (params.dateTo) qs.append('dateTo', params.dateTo);
  if (params.paymentStatus) qs.append('paymentStatus', params.paymentStatus);
  if (params.search) qs.append('search', params.search);
  if (params.limit) qs.append('limit', String(params.limit));
  return await outstockRequest(`supplier-invoices?${qs.toString()}`, { method: 'GET' });
}

export async function outstockGetSupplierInvoiceDetails(id) {
  return await outstockRequest(`supplier-invoices/${id}`, { method: 'GET' });
}

export async function outstockSaveSupplierInvoice(invoiceData) {
  return await outstockRequest('supplier-invoices', {
    method: 'POST',
    body: JSON.stringify(invoiceData)
  });
}

export async function outstockUpdateSupplierInvoice(id, invoiceData) {
  return await outstockRequest(`supplier-invoices/${id}`, {
    method: 'PUT',
    body: JSON.stringify(invoiceData)
  });
}

export async function outstockUploadInvoiceToDrive(data) {
  return await outstockRequest('supplier-invoices/upload-drive', {
    method: 'POST',
    body: JSON.stringify(data)
  });
}

// ── 19. مسحوبات الفروع الشهرية ────────────────────────────────────────────────
export async function outstockGetBranchWithdrawals(params = {}) {
  const qs = new URLSearchParams();
  if (params.monthPeriod) qs.append('monthPeriod', params.monthPeriod);
  if (params.branchId) qs.append('branchId', params.branchId);
  return await outstockRequest(`branch-withdrawals?${qs.toString()}`, { method: 'GET' });
}

export async function outstockSaveBranchWithdrawal(withdrawalData) {
  return await outstockRequest('branch-withdrawals', {
    method: 'POST',
    body: JSON.stringify(withdrawalData)
  });
}

export async function outstockUpdateBranchWithdrawal(id, withdrawalData) {
  return await outstockRequest(`branch-withdrawals/${id}`, {
    method: 'PUT',
    body: JSON.stringify(withdrawalData)
  });
}

export async function outstockDeleteBranchWithdrawal(id) {
  return await outstockRequest(`branch-withdrawals/${id}`, {
    method: 'DELETE'
  });
}

// ── 20. مقارنة خصومات الموردين المستخرجة من الفواتير ─────────────────────────
export async function outstockGetSupplierDiscountsComparison({ limit = 25, search = '' } = {}) {
  const qs = new URLSearchParams();
  if (limit) qs.append('limit', String(limit));
  if (search) qs.append('search', search);
  return await outstockRequest(`suppliers/discounts-comparison?${qs.toString()}`, { method: 'GET' });
}

// ── 21. بوابة الصيدلية المستقلة لمنصة i'SUPPLY ─────────────────────────────────
export async function outstockGetISupplyStatus() {
  return await outstockRequest('isupply/status', { method: 'GET' });
}

export async function outstockSaveISupplyConfig(configData) {
  return await outstockRequest('isupply/config', {
    method: 'POST',
    body: JSON.stringify(configData)
  });
}

export async function outstockTestISupplySession(credentials) {
  return await outstockRequest('isupply/test-session', {
    method: 'POST',
    body: JSON.stringify(credentials || {})
  });
}

export async function outstockSyncISupplyNow() {
  return await outstockRequest('isupply/sync-now', {
    method: 'POST',
    body: JSON.stringify({})
  });
}

export async function outstockGetISupplyFeeds(params = {}) {
  const qs = new URLSearchParams();
  if (params.search) qs.append('search', params.search);
  if (params.warehouse) qs.append('warehouse', params.warehouse);
  if (params.stockStatus) qs.append('stockStatus', params.stockStatus);
  if (params.minDiscount) qs.append('minDiscount', String(params.minDiscount));
  return await outstockRequest(`isupply/feeds?${qs.toString()}`, { method: 'GET' });
}

export async function outstockClearISupplySession() {
  return await outstockRequest('isupply/clear', {
    method: 'POST',
    body: JSON.stringify({})
  });
}

// ── 22. ملخص الإشعارات والعدادات الحية ─────────────────────────────────────────
export async function outstockGetNotificationsSummary(branchId = '', categoryScope = '', options = {}) {
  const qs = new URLSearchParams();
  if (branchId) {
    qs.append('branch_id', branchId);
    qs.append('branchId', branchId);
  }
  if (categoryScope) {
    qs.append('category_scope', categoryScope);
    qs.append('categoryScope', categoryScope);
  }
  return await outstockRequest(`notifications/summary?${qs.toString()}`, { method: 'GET' }, 15000, options.forceRefresh);
}

// ── 23. استلام الطلبيات من الموردين (Order Receipts Management) ─────────────────
export async function outstockSaveOrderReceipt(receiptData) {
  return await outstockRequest('order-receipts', {
    method: 'POST',
    body: JSON.stringify(receiptData)
  });
}

export async function outstockGetSupplierOrderReceiptsSummary() {
  return await outstockRequest('order-receipts/supplier-summary', { method: 'GET' });
}

export async function outstockGetOrderReceipts(params = {}) {
  const qs = new URLSearchParams();
  if (params.supplierId) qs.append('supplierId', params.supplierId);
  if (params.search) qs.append('search', params.search);
  if (params.medicationName) qs.append('medicationName', params.medicationName);
  if (params.barcode) qs.append('barcode', params.barcode);
  if (params.invoiceNumber) qs.append('invoiceNumber', params.invoiceNumber);
  if (params.employeeCode) qs.append('employeeCode', params.employeeCode);
  if (params.dateFrom) qs.append('dateFrom', params.dateFrom);
  if (params.dateTo) qs.append('dateTo', params.dateTo);
  if (params.limit) qs.append('limit', String(params.limit));
  return await outstockRequest(`order-receipts?${qs.toString()}`, { method: 'GET' });
}

export async function outstockGetOrderReceiptDetails(id) {
  return await outstockRequest(`order-receipts/${id}`, { method: 'GET' });
}

export async function outstockDeleteOrderReceipt(id) {
  return await outstockRequest(`order-receipts/${id}`, { method: 'DELETE' });
}

export async function outstockUpdateOrderReceipt(id, receiptData) {
  return await outstockRequest(`order-receipts/${id}`, {
    method: 'PUT',
    body: JSON.stringify(receiptData)
  });
}

export async function outstockGetMedicationByBarcode(barcode) {
  return await outstockRequest(`medications/barcode/${encodeURIComponent(barcode)}`, {
    method: 'GET'
  });
}

// ── 24. المزامنة اللحظية بين النوافذ والتبويبات (Instant Cross-Tab Sync) ─────────
const OUTSTOCK_SYNC_CHANNEL_NAME = 'outstock_realtime_sync_channel';

export function broadcastOutstockLocalMessage(payload) {
  try {
    if (typeof window !== 'undefined') {
      // 1. BroadcastChannel API
      if ('BroadcastChannel' in window) {
        const bc = new BroadcastChannel(OUTSTOCK_SYNC_CHANNEL_NAME);
        bc.postMessage(payload);
        bc.close();
      }
      // 2. LocalStorage Event (cross-tab fallback)
      localStorage.setItem('outstock_last_sync_signal', JSON.stringify({
        ...payload,
        _t: Date.now()
      }));
      // 3. In-tab CustomEvent
      window.dispatchEvent(new CustomEvent('outstock:sync_event', { detail: payload }));
    }
  } catch (err) {
    console.warn('[Outstock Sync] Failed to broadcast local message:', err);
  }
}

export function listenToOutstockLocalMessages(callback) {
  if (typeof window === 'undefined') return () => { };

  let bc = null;
  const channelListener = (event) => {
    if (event?.data) callback(event.data);
  };

  if ('BroadcastChannel' in window) {
    try {
      bc = new BroadcastChannel(OUTSTOCK_SYNC_CHANNEL_NAME);
      bc.onmessage = channelListener;
    } catch (_) { }
  }

  const storageListener = (e) => {
    if (e.key === 'outstock_last_sync_signal' && e.newValue) {
      try {
        const data = JSON.parse(e.newValue);
        callback(data);
      } catch (_) { }
    }
  };

  const customEventListener = (e) => {
    if (e.detail) callback(e.detail);
  };

  window.addEventListener('storage', storageListener);
  window.addEventListener('outstock:sync_event', customEventListener);

  return () => {
    if (bc) {
      try {
        bc.close();
      } catch (_) { }
    }
    window.removeEventListener('storage', storageListener);
    window.removeEventListener('outstock:sync_event', customEventListener);
  };
}

export const outstockListenBroadcast = listenToOutstockLocalMessages;
if (typeof window !== 'undefined') {
  window.outstockListenBroadcast = listenToOutstockLocalMessages;
}

// ==========================================
// PharmaFly ERP Integration Client APIs
// ==========================================

export async function outstockGetPharmaflyBranches() {
  return outstockRequest('pharmafly/branches');
}

export async function outstockGeneratePharmaflyKey(branchId) {
  return outstockRequest(`pharmafly/branches/${encodeURIComponent(branchId)}/generate-key`, {
    method: 'POST'
  });
}

export async function outstockTogglePharmaflyBranch(branchId, isEnabled) {
  return outstockRequest(`pharmafly/branches/${encodeURIComponent(branchId)}/toggle`, {
    method: 'POST',
    body: JSON.stringify({ isEnabled })
  });
}

export async function outstockGetPharmaflyStock(params = {}) {
  const query = new URLSearchParams();
  if (params.search) query.set('search', params.search);
  if (params.branch_id) query.set('branch_id', params.branch_id);
  if (params.in_stock) query.set('in_stock', params.in_stock);
  if (params.limit) query.set('limit', params.limit);
  return outstockRequest(`pharmafly/stock?${query.toString()}`);
}

export async function outstockGetPharmaflyLogs(params = {}) {
  const query = new URLSearchParams();
  if (params.branch_id) query.set('branch_id', params.branch_id);
  if (params.limit) query.set('limit', params.limit);
  return outstockRequest(`pharmafly/logs?${query.toString()}`);
}

// ── 10. العملاء والشكاوى والأصناف التي أعيد توافرها ─────────────────────────────
export async function outstockDeleteCustomer(customerId) {
  return outstockRequest(`customers/${encodeURIComponent(customerId)}`, {
    method: 'DELETE'
  });
}

export async function outstockSendOrderComplaint(orderId, payload) {
  return outstockRequest(`orders/${encodeURIComponent(orderId)}/complaint`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetOwnerComplaints(params = {}, options = {}) {
  const query = new URLSearchParams();
  if (params.status) query.set('status', params.status);
  if (params.branchId) query.set('branchId', params.branchId);
  if (params.orderType) query.set('orderType', params.orderType);
  if (params.category_scope) query.set('category_scope', params.category_scope);
  if (params.categoryScope) query.set('category_scope', params.categoryScope);
  return outstockRequest(`owner/complaints?${query.toString()}`, { method: 'GET' }, 15000, Boolean(options.forceRefresh || params.forceRefresh));
}

export async function outstockUpdateComplaintStatus(complaintId, payload) {
  return outstockRequest(`owner/complaints/${encodeURIComponent(complaintId)}/status`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockReplyComplaintOwner(complaintId, payload) {
  return outstockRequest(`owner/complaints/${encodeURIComponent(complaintId)}/reply`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockReplyComplaintProcurement(complaintId, payload) {
  return outstockRequest(`procurement/complaints/${encodeURIComponent(complaintId)}/reply`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockAckOwnerReplyProcurement(complaintId) {
  return outstockRequest(`procurement/complaints/${encodeURIComponent(complaintId)}/ack-owner-reply`, {
    method: 'POST',
    body: JSON.stringify({})
  });
}

export async function outstockMarkBranchComplaintsSeen(payload = {}) {
  return outstockRequest('pharmacy/complaints/mark-seen', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetRestockedItems(params = {}) {
  const query = new URLSearchParams();
  if (params.branchId) query.set('branchId', params.branchId);
  if (params.search) query.set('search', params.search);
  if (params.status) query.set('status', params.status);
  return outstockRequest(`pharmacy/restocked-items?${query.toString()}`);
}

export async function outstockMarkRestockedContacted(deficiencyId, payload = {}) {
  return outstockRequest(`pharmacy/restocked-items/${encodeURIComponent(deficiencyId)}/contacted`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

// ── 16. تعديل وحذف الطلبات والبنود ──────────────────────────────────────────
export async function outstockUpdateOrder(orderId, payload) {
  return outstockRequest(`orders/${encodeURIComponent(orderId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockUpdateOrderDeposit(orderId, payload) {
  let bodyData = payload;
  if (typeof payload === 'number' || typeof payload === 'string') {
    bodyData = { paidAmount: parseFloat(payload || 0) };
  } else if (payload && typeof payload === 'object') {
    if (!('paidAmount' in payload)) {
      if ('amount' in payload) bodyData = { ...payload, paidAmount: payload.amount };
      else if ('newDepositAmount' in payload) bodyData = { ...payload, paidAmount: payload.newDepositAmount };
      else if ('depositAmount' in payload) bodyData = { ...payload, paidAmount: payload.depositAmount };
    }
  }
  return outstockRequest(`orders/${encodeURIComponent(orderId)}/deposit`, {
    method: 'PUT',
    body: JSON.stringify(bodyData)
  });
}

export async function outstockDeleteOrder(orderId, refundPayload = {}) {
  return outstockRequest(`orders/${encodeURIComponent(orderId)}`, {
    method: 'DELETE',
    body: JSON.stringify(refundPayload)
  });
}

export async function outstockDeleteOrderItem(orderId, itemId) {
  return outstockRequest(`orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE'
  });
}

// ── 17. تصعيد شكوى استعلام صنف ──────────────────────────────────────────────
export async function outstockSendInquiryComplaint(inquiryId, payload) {
  return outstockRequest(`inquiries/${encodeURIComponent(inquiryId)}/complaint`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

// ── 18. محفظة العميل الإلكترونية ─────────────────────────────────────────────
export async function outstockAdjustCustomerWallet(customerId, payload) {
  return outstockRequest(`customers/${encodeURIComponent(customerId)}/wallet/adjust`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetCustomerWalletTransactions(customerId) {
  return outstockRequest(`customers/${encodeURIComponent(customerId)}/wallet/transactions`);
}

export async function outstockRequestWalletOtp(customerId, payload = {}) {
  return outstockRequest(`customers/${encodeURIComponent(customerId)}/wallet/request-otp`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockVerifyWalletOtp(customerId, payload) {
  return outstockRequest(`customers/${encodeURIComponent(customerId)}/wallet/verify-otp`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

// ── 19. مرتجعات طلبات العملاء (Order Returns) ─────────────────────────────────
export async function outstockCreateOrderReturn(orderId, payload) {
  return outstockRequest(`orders/${encodeURIComponent(orderId)}/returns`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetOrderReturns(params = {}) {
  const query = new URLSearchParams();
  if (params.branchId) query.append('branchId', params.branchId);
  if (params.status) query.append('status', params.status);
  if (params.orderType && params.orderType !== 'all') query.append('orderType', params.orderType);
  if (params.search) query.append('search', params.search);
  if (params.dateFrom) query.append('dateFrom', params.dateFrom);
  if (params.dateTo) query.append('dateTo', params.dateTo);
  const qStr = query.toString();
  return outstockRequest(`order-returns${qStr ? `?${qStr}` : ''}`);
}

export async function outstockReplyOrderReturn(returnId, payload) {
  return outstockRequest(`order-returns/${encodeURIComponent(returnId)}/reply`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

// ── 20. تحويل صنف (دواء <-> مستحضر تجميل) ───────────────────────────────────
export async function outstockConvertMedicationType(medicationId, itemType) {
  return outstockRequest(`medications/${encodeURIComponent(medicationId)}/convert-type`, {
    method: 'POST',
    body: JSON.stringify({ itemType })
  });
}

// ── 21. عملاء مستحضرات التجميل والتسويق الجماعي ──────────────────────────────
export async function outstockGetCosmeticsCustomers(params = {}) {
  const query = new URLSearchParams();
  if (params.search) query.append('search', params.search);
  if (params.branchId) query.append('branchId', params.branchId);
  const qStr = query.toString();
  return outstockRequest(`cosmetics/customers${qStr ? `?${qStr}` : ''}`);
}

export async function outstockSendCosmeticsPromoWhatsapp(payload) {
  return outstockRequest('cosmetics/send-promo-whatsapp', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetCosmeticsCustomerOrders(customerId) {
  return outstockRequest(`cosmetics/customers/${encodeURIComponent(customerId)}/orders`);
}

// ── 22. تصفير ومسح بيانات النظام وإدارة النسخ الاحتياطية ────────────────────────
export async function outstockGetPurgeTelemetry() {
  return outstockRequest('admin/purge-telemetry');
}

export async function outstockPurgeSystem({ confirmationPhrase, ownerPassword, scope = 'full_operational', resetCustomerStats = true }) {
  return outstockRequest('admin/purge-system', {
    method: 'POST',
    body: JSON.stringify({ confirmationPhrase, ownerPassword, scope, resetCustomerStats })
  });
}

export async function outstockGetBackupArchives() {
  return outstockRequest('admin/backups');
}

export async function outstockDownloadBackup(backupId) {
  const token = getOutstockToken();
  const url = `${API_BASE_URL}/outstock/admin/backups/${encodeURIComponent(backupId)}/download`;
  try {
    const res = await fetch(url, {
      headers: {
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      }
    });
    if (!res.ok) throw new Error('فشل تحميل ملف النسخة الاحتياطية');
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `${backupId}.json`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function outstockRestoreBackup(backupId, { confirmationPhrase, ownerPassword }) {
  return outstockRequest(`admin/backups/${encodeURIComponent(backupId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ confirmationPhrase, ownerPassword })
  });
}

export async function outstockPurgeOrders(confirmationPhrase) {
  return outstockRequest('admin/purge-orders', {
    method: 'POST',
    body: JSON.stringify({ confirmationPhrase })
  });
}

// ── 23. الميزات الذكية والذكاء الاصطناعي (AI & Intelligent Matching) ─────────
export async function outstockScanPrescriptionAI(imageBase64, mimeType = 'image/jpeg') {
  return outstockRequest('ai/scan-prescription', {
    method: 'POST',
    body: JSON.stringify({ imageBase64, mimeType })
  });
}

export async function outstockGetTransferSuggestions(medicationName, excludeBranchId = null) {
  const query = new URLSearchParams();
  if (medicationName) query.append('medicationName', medicationName);
  if (excludeBranchId) query.append('excludeBranchId', excludeBranchId);
  return outstockRequest(`transfer-suggestions?${query.toString()}`, {}, 15000);
}

export async function outstockGetPredictiveRestock(branchId = null, limit = 40) {
  const query = new URLSearchParams();
  if (branchId) query.append('branchId', branchId);
  if (limit) query.append('limit', limit);
  return outstockRequest(`predictive/restock-suggestions?${query.toString()}`, {}, 20000);
}

export async function outstockConvertPredictiveToOrder(payload) {
  return outstockRequest('predictive/convert-to-order', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockConvertRequestItemType(requestId, targetItemType = 'cosmetics', updateCatalog = true) {
  return outstockRequest(`medication-requests/${encodeURIComponent(requestId)}/convert-type`, {
    method: 'PUT',
    body: JSON.stringify({ targetItemType, updateCatalog })
  });
}

// ── 24. استوديو قوالب واتساب OutStock ومراقبة النظام الشاملة ────────────────────
export async function outstockGetWhatsappTemplates() {
  return outstockRequest('whatsapp-templates');
}

export async function outstockSaveWhatsappTemplates(payload) {
  return outstockRequest('whatsapp-templates', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockResetWhatsappTemplates(templateKey = null) {
  return outstockRequest('whatsapp-templates/reset', {
    method: 'POST',
    body: JSON.stringify({ templateKey })
  });
}

export async function outstockTestSendWhatsappTemplate(payload) {
  return outstockRequest('whatsapp-templates/test-send', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetMonitoringReport(params = {}) {
  const query = new URLSearchParams();
  if (params.fromDate) query.append('fromDate', params.fromDate);
  if (params.toDate) query.append('toDate', params.toDate);
  if (params.rangeMode) query.append('rangeMode', params.rangeMode);
  if (params.branchId) query.append('branchId', params.branchId);
  if (params.orderType && params.orderType !== 'all') query.append('orderType', params.orderType);
  if (params.sections) query.append('sections', JSON.stringify(params.sections));
  const qStr = query.toString();
  return outstockRequest(`monitoring/comprehensive-report${qStr ? `?${qStr}` : ''}`, {}, 25000);
}

export async function outstockDownloadMonitoringPdf(params = {}) {
  const query = new URLSearchParams();
  if (params.fromDate) query.append('fromDate', params.fromDate);
  if (params.toDate) query.append('toDate', params.toDate);
  if (params.rangeMode) query.append('rangeMode', params.rangeMode);
  if (params.branchId) query.append('branchId', params.branchId);
  if (params.sections) query.append('sections', JSON.stringify(params.sections));
  const url = `${API_BASE_URL}/outstock/monitoring/comprehensive-report/pdf?${query.toString()}`;
  const getHeaders = () => {
    const tk = getOutstockToken() || localStorage.getItem('pharmacy_hr_token') || '';
    return tk ? { 'Authorization': `Bearer ${tk}` } : {};
  };
  try {
    let res = await fetch(url, { headers: getHeaders() });
    if (res.status === 401) {
      // محاولة تحديث توكن HR تلقائياً أو إعادة المحاولة بالتوكن المحدث
      const hrToken = localStorage.getItem('pharmacy_hr_token');
      if (hrToken) {
        res = await fetch(url, { headers: { 'Authorization': `Bearer ${hrToken}` } });
      }
    }
    if (!res.ok) throw new Error('فشل توليد ملف الـ PDF التنفيذي');
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const cairoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `OutStock_Monitoring_Report_${params.fromDate || cairoDate}.pdf`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function outstockSendMonitoringReport(payload) {
  return outstockRequest('monitoring/send-report', {
    method: 'POST',
    body: JSON.stringify(payload)
  }, 45000);
}

export async function outstockGetMonitoringConfig() {
  return outstockRequest('monitoring/config');
}

export async function outstockSaveMonitoringConfig(payload) {
  return outstockRequest('monitoring/config', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetMonitoringHistory() {
  return outstockRequest('monitoring/history');
}

// ── 25. مركز تقارير واتساب المشتريات وتعدد الأرقام والجدولة ─────────────────
export async function outstockGetProcurementWaRecipients() {
  return outstockRequest('procurement/whatsapp/recipients', { method: 'GET' });
}

export async function outstockSaveProcurementWaRecipient(payload) {
  const isUpdate = Boolean(payload?.id);
  return outstockRequest(
    isUpdate ? `procurement/whatsapp/recipients/${encodeURIComponent(payload.id)}` : 'procurement/whatsapp/recipients',
    {
      method: isUpdate ? 'PUT' : 'POST',
      body: JSON.stringify(payload)
    }
  );
}

export async function outstockDeleteProcurementWaRecipient(id) {
  return outstockRequest(`procurement/whatsapp/recipients/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
}

export async function outstockSendProcurementWaHelp(id) {
  return outstockRequest(`procurement/whatsapp/recipients/${encodeURIComponent(id)}/send-help`, {
    method: 'POST',
    body: JSON.stringify({})
  }, 20000);
}

export async function outstockPreviewProcurementWaReport(filters = {}) {
  return outstockRequest('procurement/whatsapp/reports/preview', {
    method: 'POST',
    body: JSON.stringify(filters)
  }, 20000);
}

export async function outstockSendProcurementWaReport(payload = {}) {
  return outstockRequest('procurement/whatsapp/reports/send', {
    method: 'POST',
    body: JSON.stringify(payload)
  }, 45000);
}

export async function outstockDownloadProcurementWaExcel(filters = {}) {
  const token = getOutstockToken();
  const url = `${API_BASE_URL}/outstock/procurement/whatsapp/reports/export-excel`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(filters)
    });
    if (!res.ok) throw new Error('فشل توليد شيت الإكسل الاحترافي');
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `Procurement_Orders_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function outstockGetProcurementWaSchedules() {
  return outstockRequest('procurement/whatsapp/schedules', { method: 'GET' });
}

export async function outstockSaveProcurementWaSchedule(payload = {}) {
  return outstockRequest('procurement/whatsapp/schedules', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function outstockDeleteProcurementWaSchedule(id) {
  return outstockRequest(`procurement/whatsapp/schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
}

export async function outstockRunProcurementWaScheduleNow(id) {
  return outstockRequest(`procurement/whatsapp/schedules/${encodeURIComponent(id)}/run-now`, {
    method: 'POST',
    body: JSON.stringify({})
  }, 45000);
}

export async function outstockGetProcurementWaBotSettings() {
  return outstockRequest('procurement/whatsapp/bot-settings', { method: 'GET' });
}

export async function outstockSaveProcurementWaBotSettings(payload = {}) {
  return outstockRequest('procurement/whatsapp/bot-settings', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockGetProcurementWaCommandsCatalog() {
  return outstockRequest('procurement/whatsapp/commands-catalog', { method: 'GET' });
}

export async function outstockGetProcurementWaReportTemplates() {
  return outstockRequest('procurement/whatsapp/report-templates', { method: 'GET' });
}

export async function outstockSaveProcurementWaReportTemplate(payload = {}) {
  return outstockRequest('procurement/whatsapp/report-templates', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
}

export async function outstockResetProcurementWaReportTemplate(templateKey = null) {
  return outstockRequest('procurement/whatsapp/report-templates/reset', {
    method: 'POST',
    body: JSON.stringify({ templateKey })
  });
}





