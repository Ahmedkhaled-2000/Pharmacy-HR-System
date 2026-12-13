/**
 * apiClient.js
 * عميل الاتصال المباشر بـ MariaDB 10.11 & PHP Backend
 * يدعم المزامنة السريعة، الـ Smart Polling، وإدارة البيانات الحيوية
 */

export const STORAGE_KEY = 'pharmacy-tracker-data';

/**
 * ⚡ مستكشف المفتاح السيادي للشركة النشطة (Multi-Tenant Sovereign Key Resolver)
 * يعزل تخزين كل مؤسسة تماماً لمنع تداخل أو ارتداد البيانات
 */
export function getActiveStorageKey() {
  if (typeof window === 'undefined') return STORAGE_KEY;
  try {
    // 1. إذا كان المطور في وضع الدخول الشبح (Ghost Impersonation)
    if (localStorage.getItem('app_is_impersonating') === 'true') {
      const impComp = JSON.parse(localStorage.getItem('app_impersonated_company') || '{}');
      if (impComp?.storage_key) return impComp.storage_key;
    }
    // 2. إذا كانت هناك مؤسسة محددة صراحة
    const explicitTenant = localStorage.getItem('app_tenant_storage_key');
    if (explicitTenant) return explicitTenant;

    // 3. استخراج المفتاح من توكن JWT المشفر
    const token = localStorage.getItem('app_auth_token');
    if (token && token.includes('.')) {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(atob(parts[1]));
        if (payload?.storage_key) return payload.storage_key;
      }
    }
  } catch { }
  return STORAGE_KEY;
}

export const WORK_DAYS_PER_MONTH = 26;
export const WORK_HOURS_PER_DAY = 8;

// تحديد رابط الـ API تلقائياً مع الحماية المطلقة من أخطاء Mixed Content
const getApiBaseUrl = () => {
  // 1. أولوية الرابط المخصص المحفوظ في التخزين المحلي (سواء في تطبيق سطح المكتب أو المتصفح)
  if (typeof window !== 'undefined') {
    try {
      const customApi = localStorage.getItem('app_custom_cloud_api_url');
      if (customApi && customApi.startsWith('http')) {
        let clean = customApi.replace(/\/+$/, '');
        if (/169[\.\-]58[\.\-]214[\.\-]20|63[\.\-]183[\.\-]147[\.\-]199|sslip\.io|pharmacore\.site/i.test(clean)) {
          clean = 'https://pharmasystem.net/api';
          try { localStorage.setItem('app_custom_cloud_api_url', clean); } catch {}
        }
        if (window.location?.protocol === 'https:' && clean.startsWith('http:')) {
          clean = clean.replace(/^http:/, 'https:');
        }
        return clean;
      }
    } catch { }
  }

  // 2. في بيئة المتصفح المباشرة: استخدام نفس المنشأ (Same-Origin) دائماً إذا لم نكن على localhost/electron
  if (typeof window !== 'undefined' && window.location) {
    const { origin, hostname, protocol } = window.location;
    const isLocal = !hostname || hostname === 'localhost' || hostname === '127.0.0.1';
    const isApp = protocol === 'app:' || protocol === 'file:' || protocol === 'capacitor:';
    if (!isLocal && !isApp && origin && origin.startsWith('http')) {
      return `${origin}/api`;
    }
  }

  // 3. إذا تم تحديد الرابط في متغيرات البيئة (.env)
  if (import.meta.env?.VITE_API_URL && import.meta.env.VITE_API_URL.startsWith('http')) {
    let envUrl = import.meta.env.VITE_API_URL.replace(/\/+$/, '');
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && envUrl.startsWith('http:')) {
      envUrl = envUrl.replace(/^http:/, 'https:');
    }
    return envUrl;
  }

  // 4. الرابط السحابي المركزي الموثوق والمشفر عالمياً (HTTPS)
  return 'https://pharmasystem.net/api';
};

export const API_BASE_URL = getApiBaseUrl();

/**
 * دالة استخراج الدومين الفرعي الحقيقي واستبعاد عناوين الـ IP وخدمات الـ wildcard
 */
export function extractValidSubdomain(hostname) {
  if (!hostname || typeof hostname !== 'string') return '';
  const cleanHost = hostname.trim().toLowerCase().split(':')[0];
  if (!cleanHost || ['localhost', '127.0.0.1'].includes(cleanHost)) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(cleanHost)) return '';

  const parts = cleanHost.split('.');

  // معالجة خدمات الدومينات البديلة للـ IP مثل sslip.io و nip.io
  if (cleanHost.endsWith('.sslip.io') || cleanHost.endsWith('.nip.io') || cleanHost.endsWith('.traefik.me')) {
    if (parts.length <= 3) return '';
    const sub = parts[0];
    if (['www', 'api', 'admin', 'portal', 'mail'].includes(sub) || /^\d+-\d+-\d+-\d+$/.test(sub)) return '';
    return sub;
  }

  // الدومينات المخصصة القياسية (مثل alamal.pharmasystem.net)
  if (parts.length >= 3) {
    const sub = parts[0];
    if (['www', 'api', 'admin', 'portal', 'mail'].includes(sub) || /^\d+-\d+-\d+-\d+$/.test(sub)) return '';
    return sub;
  }

  return '';
}

/**
 * دالة مساعدة متقدمة لتنفيذ طلبات الـ HTTP مع مهلة زمنية ذكية وحاجز حماية (Circuit Breaker)
 * لمنع انهيار المتصفح أو تسريب الذاكرة عند حدوث أخطاء سحابية 500
 */
const activeETags = new Map();
const inFlightRequests = new Map();

export function clearActiveETags(endpointMatch = '') {
  if (!endpointMatch) {
    activeETags.clear();
    return;
  }
  for (const k of Array.from(activeETags.keys())) {
    if (k.includes(endpointMatch)) {
      activeETags.delete(k);
    }
  }
}

export function getActiveETagSnapshot() {
  return Object.fromEntries(activeETags.entries());
}

/**
 * قراءة وتحليل رد JSON بأمان مع منع تخزين ETag إلا بعد اكتمال القراءة بنجاح (Zero Poisoned ETag)
 */
export async function parseJsonAndCommitETag({ response, cleanUrl, useETag = false, etagMap = activeETags }) {
  const etag = response?.headers?.get?.('ETag') || response?.headers?.get?.('etag') || null;
  try {
    const parsedJson = await response.json();
    if (etag && useETag && parsedJson && typeof parsedJson === 'object') {
      etagMap.set(cleanUrl, etag);
    }
    return parsedJson;
  } catch (err) {
    etagMap.delete(cleanUrl);
    throw err;
  }
}

// حاجز الحماية السحابي لمنع تكرار الاتصال العقيم بالسيرفر (Circuit Breaker)
let consecutiveServerErrors = 0;
let circuitBreakerCoolingUntil = 0;

export function isBackendHealthy() {
  return Date.now() >= circuitBreakerCoolingUntil;
}

export function resetBackendCircuitBreaker() {
  consecutiveServerErrors = 0;
  circuitBreakerCoolingUntil = 0;
}

function parseJwtPayloadUnsafe(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

function isTokenFresh(token, bufferMs = 60000) {
  const payload = parseJwtPayloadUnsafe(token);
  return Boolean(payload && (!payload.exp || payload.exp * 1000 > Date.now() + bufferMs));
}

export function getDeveloperToken() {
  if (typeof window === 'undefined') return '';
  try {
    const candidates = [
      localStorage.getItem('developer_token'),
      localStorage.getItem('app_auth_token'),
      localStorage.getItem('app_dev_backup_token')
    ].filter(Boolean);
    for (const tok of candidates) {
      const payload = parseJwtPayloadUnsafe(tok);
      const isDev = payload && (payload.role === 'developer' || payload.is_developer === true);
      if (isDev && (!payload.exp || payload.exp * 1000 > Date.now() + 5000)) {
        return tok;
      }
    }
  } catch { }
  return '';
}

export function getDeveloperAuthHeaders(extraHeaders = {}) {
  const devToken = getDeveloperToken();
  return {
    ...extraHeaders,
    ...(devToken ? { Authorization: `Bearer ${devToken}` } : {})
  };
}

export function clearDeveloperSession() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('developer_token');
    localStorage.removeItem('developer_user');
    if (localStorage.getItem('app_auth_role') === 'developer') {
      localStorage.removeItem('app_auth_token');
      localStorage.removeItem('app_auth_role');
    }
  } catch { }
}

function decodeJwtPayloadClient(token) {
  try {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch {
    return null;
  }
}

function isJwtRoleCompatible(token, activeRole) {
  if (!token) return false;
  const payload = decodeJwtPayloadClient(token);
  const tokRole = String(payload?.role || '').trim().toLowerCase();
  const role = String(activeRole || '').trim().toLowerCase();
  if (!role || role === 'none') return true;
  if (role === 'owner') return tokRole === 'owner' || tokRole === 'developer';
  if (role === 'admin' || role === 'super_admin') {
    if (tokRole === 'admin' || tokRole === 'owner' || tokRole === 'super_admin' || tokRole === 'developer') return true;
    // Unified-access permissioned employee acting in Top Management portal holds an employee/multi-role JWT
    const hasEmpSession = Boolean(localStorage.getItem('app_current_emp_user') || localStorage.getItem('app_emp_id_snapshot') || localStorage.getItem('app_emp_code_snapshot'));
    return Boolean(hasEmpSession && (tokRole === 'employee' || payload?.originalRole === 'employee' || tokRole === 'procurement_manager'));
  }
  if (role === 'branch') {
    const hasEmpSession = Boolean(localStorage.getItem('app_current_emp_user') || localStorage.getItem('app_emp_id_snapshot'));
    return tokRole === 'branch' || tokRole === 'owner' || (hasEmpSession && (tokRole === 'employee' || payload?.originalRole === 'employee'));
  }
  return true;
}

export async function getValidAuthToken() {
  if (typeof window === 'undefined') return '';
  try {
    const isDevOrRegRoute =
      window.location?.pathname?.startsWith('/developer') ||
      window.location?.pathname?.startsWith('/register');
    const isImpersonating = localStorage.getItem('app_is_impersonating') === 'true';

    if (isDevOrRegRoute && !isImpersonating) {
      const devTok = getDeveloperToken();
      if (devTok) return devTok;
    }

    const role = localStorage.getItem('app_auth_role') || (localStorage.getItem('app_is_admin') === 'true' ? 'admin' : '');
    let token = localStorage.getItem('app_auth_token') || localStorage.getItem('archive_token') || '';
    if (token && isTokenFresh(token) && isJwtRoleCompatible(token, role)) {
      return token;
    }

    // عدم تشغيل أي تجديد صامت داخل مسارات المطور/التسجيل أو دون دور جلسة صريح
    if (!role || role === 'none' || role === 'developer' || (isDevOrRegRoute && !isImpersonating)) {
      return isDevOrRegRoute && !isImpersonating ? getDeveloperToken() : '';
    }

    let username = '';
    let password = '';

    if (role === 'owner') {
      const ownerObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_owner') || localStorage.getItem('app_owner_user') || '{}'); } catch { return {}; } })();
      const rawOwnerUser = localStorage.getItem('app_owner_username_snapshot') || ownerObj.username || '';
      username = (rawOwnerUser && rawOwnerUser.trim().toLowerCase() !== 'owner') ? rawOwnerUser : 'saif';
      password = localStorage.getItem('app_owner_password_snapshot') || ownerObj.password || '';
    } else if (role === 'admin') {
      username = localStorage.getItem('app_admin_username_snapshot') || 'admin';
      password = localStorage.getItem('app_admin_password_snapshot') || '';
      if (!password) {
        const eObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_emp_user') || '{}'); } catch { return {}; } })();
        const empCode = localStorage.getItem('app_emp_code_snapshot') || eObj.code || eObj.id || '';
        const empPass = localStorage.getItem('app_emp_password_snapshot') || eObj.password || '';
        if (empCode && empPass) {
          username = empCode;
          password = empPass;
        }
      }
    } else if (role === 'branch') {
      const bObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_branch') || '{}'); } catch { return {}; } })();
      username = localStorage.getItem('app_branch_id_snapshot') || bObj.id || bObj.branchCode || '';
      password = localStorage.getItem('app_branch_password_snapshot') || bObj.password || bObj.managerPin || '';
    } else if (role === 'employee' || role === 'kiosk') {
      const eObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_emp_user') || '{}'); } catch { return {}; } })();
      username = localStorage.getItem('app_emp_code_snapshot') || eObj.code || eObj.id || '';
      password = localStorage.getItem('app_emp_password_snapshot') || eObj.password || '';
    }

    if (username && password) {
      const cleanUrl = `${API_BASE_URL}/auth/login`;
      const res = await fetch(cleanUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, role }),
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.token) {
          localStorage.setItem('app_auth_token', data.token);
          return data.token;
        }
      }
    }
  } catch (e) {
    console.warn('[ApiClient] Silent auth token renewal error:', e);
  }
  return localStorage.getItem('app_auth_token') || '';
}

async function request(endpoint, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const isMutation = method === 'POST' || method === 'PUT' || method === 'DELETE';

  if (isMutation) {
    resetBackendCircuitBreaker();
  }

  // إذا كان السيرفر في وضع التبريد والحماية من الانهيار، نسمح دائماً بعمليات الحفظ
  if (Date.now() < circuitBreakerCoolingUntil && options.isBackground && !isMutation) {
    throw new Error(`[CircuitBreaker] الخادم قيد إعادة التشغيل والتبريد مؤقتاً.`);
  }

  // منع تكرار الطلبات المتطابقة المتزامنة (In-Flight Request De-duplication)
  const dedupeKey = !isMutation ? `${method}:${endpoint}:${Boolean(options.useETag)}` : null;
  if (dedupeKey && inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey);
  }
  // إعادة استخدام تنزيل كامل قيد التقدم إذا طلب استطلاع الخلفية نفس المسار عبر ETag بالتزامن
  const fullFetchKey = (!isMutation && options.useETag) ? `${method}:${endpoint}:false` : null;
  if (fullFetchKey && inFlightRequests.has(fullFetchKey)) {
    return inFlightRequests.get(fullFetchKey);
  }

  const executeRequest = async () => {
    const maxRetries = options.retries !== undefined ? options.retries : (isMutation ? 2 : 1);
    const baseTimeoutMs = options.timeout || (isMutation ? 45000 : 25000);

    let lastError = null;
    let lastCleanUrl = '';

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const cleanUrl = `${API_BASE_URL}/${endpoint.replace(/^\/+/, '')}`;
      lastCleanUrl = cleanUrl;
      const separator = endpoint.includes('?') ? '&' : '?';
      const antiCacheQuery = options.useETag ? '' : (options.noCache !== false ? `${separator}_cb=${Date.now()}_${Math.random().toString(36).slice(2, 7)}` : '');
      const url = options.useETag ? cleanUrl : `${cleanUrl}${antiCacheQuery}`;
      const timeoutMs = baseTimeoutMs;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        try { controller.abort(); } catch { }
      }, timeoutMs);

      const appRole = (typeof localStorage !== 'undefined' && localStorage.getItem('app_auth_role')) || 'owner';
      let authToken = '';
      try {
        authToken = localStorage.getItem('app_auth_token') || localStorage.getItem('archive_token') || '';
        const tokenCompatible = isJwtRoleCompatible(authToken, appRole);
        if ((!authToken || !tokenCompatible) && isMutation && endpoint !== 'auth/login') {
          authToken = await getValidAuthToken();
        }
        if (authToken && !isJwtRoleCompatible(authToken, appRole)) {
          authToken = '';
        }
      } catch { }

      let appPass = '123';
      let appEmpCode = '';
      let appBranchId = '';

      if (typeof localStorage !== 'undefined') {
        const eObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_emp_user') || '{}'); } catch { return {}; } })();
        if (appRole === 'owner') {
          const ownerObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_owner') || localStorage.getItem('app_owner_user') || '{}'); } catch { return {}; } })();
          appPass = localStorage.getItem('app_owner_password_snapshot') || ownerObj.password || '181013';
        } else if (appRole === 'admin') {
          appEmpCode = localStorage.getItem('app_emp_code_snapshot') || eObj.code || eObj.id || '';
          appPass = localStorage.getItem('app_admin_password_snapshot') || localStorage.getItem('app_emp_password_snapshot') || eObj.password || '123';
        } else if (appRole === 'branch') {
          const bObj = (() => { try { return JSON.parse(localStorage.getItem('app_current_branch') || '{}'); } catch { return {}; } })();
          appBranchId = localStorage.getItem('app_branch_id_snapshot') || bObj.id || '';
          appEmpCode = localStorage.getItem('app_emp_code_snapshot') || eObj.code || eObj.id || '';
          appPass = localStorage.getItem('app_branch_password_snapshot') || bObj.password || bObj.managerPin || localStorage.getItem('app_emp_password_snapshot') || eObj.password || '1234';
        } else if (appRole === 'employee' || appRole === 'kiosk') {
          appEmpCode = localStorage.getItem('app_emp_code_snapshot') || eObj.code || eObj.id || '';
          appPass = localStorage.getItem('app_emp_password_snapshot') || eObj.password || '123';
        }
      }

      const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
        ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
        'X-Tenant-Key': getActiveStorageKey(),
        'X-App-Role': appRole,
        'X-App-Password': appPass,
        ...(appEmpCode ? { 'X-App-Emp-Code': appEmpCode } : {}),
        ...(appBranchId ? { 'X-App-Branch-Id': appBranchId } : {}),
        ...options.headers,
      };

      if (options.useETag && activeETags.has(cleanUrl)) {
        headers['If-None-Match'] = activeETags.get(cleanUrl);
      }

      // ⚡ حماية صارمة ضد انهيار Fetch مع keepalive: true
      // تنص مواصفة المتصفحات (W3C Fetch) على كوتة قصوى 64 KiB لكافة طلبات keepalive مجتمعة.
      // إذا كانت هناك حمولة تزيد عن 48KB أو طلبات متزامنة، يرمي المتصفح TypeError: Failed to fetch.
      let safeKeepalive = false;
      if (options.keepalive) {
        const bodyLen = typeof options.body === 'string'
          ? options.body.length
          : (options.body?.size || 0);
        if (bodyLen > 0 && bodyLen < 48000) {
          safeKeepalive = true;
        }
      }

      const { keepalive: _discardKeepalive, ...sanitizedOptions } = options;

      const config = {
        ...sanitizedOptions,
        ...(safeKeepalive ? { keepalive: true } : {}),
        headers,
        cache: 'no-store',
        signal: controller.signal,
      };

      try {
        const response = await fetch(url, config);
        clearTimeout(timeoutId);

        // استجابة صحيحة -> تصفير عداد الأخطاء
        consecutiveServerErrors = 0;
        circuitBreakerCoolingUntil = 0;

        if (response.status === 304) {
          return { notModified: true, status: 304 };
        }

        // إذا كان الخطأ 401 في عملية كتابة، نحاول تجديد التوكن وإعادة المحاولة لمرة واحدة
        if (response.status === 401 && isMutation && attempt === 0 && endpoint !== 'auth/login') {
          try {
            localStorage.removeItem('app_auth_token');
            await getValidAuthToken();
          } catch { }
          continue;
        }

        if (!response.ok) {
          const errorText = await response.text();
          let errorJson;
          try { errorJson = JSON.parse(errorText); } catch { /* ignore */ }

          // عند حدوث خطأ 500 متكرر من الخادم
          if (response.status >= 500) {
            consecutiveServerErrors++;
            if (consecutiveServerErrors >= 4) {
              circuitBreakerCoolingUntil = Date.now() + 15000;
              console.warn(`[ApiClient] خادم السحابة يواجه مشكلة (${response.status}) - تم تفعيل الحفظ المحلي الذكي.`);
            }
          }

          const apiErr = new Error(errorJson?.error || `HTTP ${response.status}: ${response.statusText}`);
          apiErr.status = response.status;
          apiErr.code = errorJson?.code || null;
          apiErr.isClientRejection = response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 408 && response.status !== 429;
          throw apiErr;
        }

        // تخزين ETag فقط بعد نجاح قراءة وتحليل الرد كاملاً لتجنب 304 الزائف عند انقطاع الشبكة
        return await parseJsonAndCommitETag({
          response,
          cleanUrl,
          useETag: Boolean(options.useETag),
          etagMap: activeETags
        });
      } catch (error) {
        clearTimeout(timeoutId);
        if (!isMutation && lastCleanUrl) {
          activeETags.delete(lastCleanUrl);
        }
        lastError = error;

        if (error?.isClientRejection) {
          throw error;
        }

        if (error.name !== 'AbortError' && !error.message?.includes('CircuitBreaker')) {
          console.warn(`[ApiClient] ${endpoint} (محاولة ${attempt + 1}/${maxRetries + 1}): ${error.message}`);
        }

        if (attempt < maxRetries) {
          const backoffDelay = (attempt + 1) * 350;
          await new Promise((res) => setTimeout(res, backoffDelay));
        }
      }
    }

    if (lastError?.name === 'AbortError') {
      throw new Error(`انتهت مهلة الاتصال بالخادم. سيتم الاعتماد على الحفظ المحلي.`);
    }
    throw lastError || new Error(`تعذر الاتصال بالخادم.`);
  };

  const reqPromise = executeRequest();
  if (dedupeKey) {
    inFlightRequests.set(dedupeKey, reqPromise);
    reqPromise.finally(() => {
      inFlightRequests.delete(dedupeKey);
    });
  }

  return reqPromise;
}

// ── 0. مصادقة وتسجيل الدخول السحابي ─────────────────────────────────────────
export async function apiLogin(usernameOrCreds, password = '', role = 'auto', companyCode = undefined) {
  let targetUser = '';
  let targetPass = '';
  let targetRole = role || 'auto';
  let targetCompanyCode = '';

  if (typeof usernameOrCreds === 'object' && usernameOrCreds !== null) {
    targetUser = String(usernameOrCreds.username || '').trim();
    targetPass = String(usernameOrCreds.password || '').trim();
    targetRole = usernameOrCreds.role || role || 'auto';
    // إذا تم تمرير كود الشركة صراحة (حتى لو فارغ '')، يتم اعتماده بدون حقن كود قديم من الكاش
    if (usernameOrCreds.company_code !== undefined || usernameOrCreds.companyCode !== undefined) {
      targetCompanyCode = String(usernameOrCreds.company_code ?? usernameOrCreds.companyCode ?? '').trim();
    } else if (typeof localStorage !== 'undefined') {
      targetCompanyCode = localStorage.getItem('app_company_code') || '';
    }
  } else {
    targetUser = String(usernameOrCreds || '').trim();
    targetPass = String(password || '').trim();
    targetRole = role || 'auto';
    if (companyCode !== undefined) {
      targetCompanyCode = String(companyCode || '').trim();
    } else if (typeof localStorage !== 'undefined') {
      targetCompanyCode = localStorage.getItem('app_company_code') || '';
    }
  }

  // كشف الدومين الفرعي تلقائياً من رابط المتصفح
  const detectedSubdomain = typeof window !== 'undefined' ? extractValidSubdomain(window.location?.hostname) : null;

  let rolesToTry = targetRole === 'auto' ? ['auto'] : [targetRole, 'auto'];
  const cleanUrl = `${API_BASE_URL}/auth/login`;
  let lastResponse = null;

  for (const currentRole of rolesToTry) {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(targetCompanyCode ? { 'X-Company-Code': targetCompanyCode } : {}),
        ...(detectedSubdomain ? { 'X-Subdomain': detectedSubdomain } : {})
      };

      const res = await fetch(cleanUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          username: targetUser,
          password: targetPass,
          role: currentRole,
          company_code: targetCompanyCode || undefined
        }),
        cache: 'no-store'
      });

      const data = await res.json();
      if (res.ok && data?.success) {
        if (!data.role) data.role = currentRole;
        if (data.token) {
          try {
            localStorage.setItem('app_auth_token', data.token);
            if (data.company?.company_code) {
              localStorage.setItem('app_company_code', data.company.company_code);
            }
            if (data.company?.id) {
              localStorage.setItem('company_id', data.company.id);
            }
            if (data.company?.storage_key) {
              localStorage.setItem('company_storage_key', data.company.storage_key);
            }
          } catch { }
        }
        return data;
      }

      // إذا تطلب السيرفر اختيار مساحة عمل (Workspace Selection) أو إدخال كود الشركة
      if (data?.require_workspace_selection || data?.require_company_code) {
        return data;
      }

      if (res.status === 403 && data?.is_suspended) {
        return data;
      }
      lastResponse = data;
    } catch (err) {
      console.warn('[ApiClient] apiLogin network error:', err);
      return {
        success: false,
        networkError: true,
        error: 'تعذر الاتصال بخادم السحابة، يرجى التأكد من اتصال الهاتف بالإنترنت.'
      };
    }
  }

  return lastResponse || {
    success: false,
    error: 'اسم المستخدم أو كلمة المرور غير صحيحة'
  };
}

// ── 0.1 تعديل وتعيين بيانات دخول المالك ذرّياً مع طرد كافة الأجهزة الأخرى ──────
export async function apiUpdateOwnerCredentials({
  currentPassword = '',
  newUsername = 'owner',
  newPassword = '',
  clientId = '',
  logoutAllDevices = true
} = {}) {
  resetBackendCircuitBreaker();
  const res = await request('auth/owner/update-credentials', {
    method: 'POST',
    body: JSON.stringify({
      currentPassword,
      newUsername,
      newPassword,
      clientId,
      logoutAllDevices
    }),
    timeout: 30000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
  if (res?.token) {
    try {
      localStorage.setItem('app_auth_token', res.token);
    } catch { }
  }
  return res;
}

// ── 0.2 تسجيل خروج المالك الفوري من كافة الأجهزة ────────────────────────────
export async function apiTerminateOwnerSessions({
  currentPassword = '',
  exceptCurrentDevice = false,
  clientId = '',
  terminateAdmin = false
} = {}) {
  resetBackendCircuitBreaker();
  const res = await request('auth/owner/terminate-all-sessions', {
    method: 'POST',
    body: JSON.stringify({
      currentPassword,
      exceptCurrentDevice,
      clientId,
      terminateAdmin
    }),
    timeout: 30000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
  if (res?.token) {
    try {
      localStorage.setItem('app_auth_token', res.token);
    } catch { }
  }
  return res;
}

// ── 0.3 حفظ صلاحيات الدخول الموحد للموظف ──────────────────────────────────────
export async function apiSaveEmployeeAccessConfig(employeeId, accessConfig) {
  resetBackendCircuitBreaker();
  return await request('auth/permissions/save-employee-access', {
    method: 'POST',
    body: JSON.stringify({ employeeId, accessConfig }),
    timeout: 25000,
    retries: 2,
    noCache: true
  });
}

// ── 0.4 إدارة المالكين المتعددين ──────────────────────────────────────────────
export async function apiManageSystemOwners(action, ownerData, ownerId) {
  resetBackendCircuitBreaker();
  return await request('auth/owners/manage', {
    method: 'POST',
    body: JSON.stringify({ action, ownerData, ownerId }),
    timeout: 25000,
    retries: 2,
    noCache: true
  });
}

// ── 0.5 تعيين وتعميم هوية النظام المركزية ─────────────────────────────────────
export async function apiSaveBrandIdentity(brandData) {
  resetBackendCircuitBreaker();
  return await request('system/brand-identity', {
    method: 'POST',
    body: JSON.stringify(brandData),
    timeout: 25000,
    retries: 2,
    noCache: true
  });
}

// ── 1. دوال إعدادات وبيانات التطبيق الرئيسية (Settings / State) ────────────────
export async function apiFetchSettings(key = null, options = {}) {
  const activeKey = key || getActiveStorageKey();
  const res = await request(`settings?key=${encodeURIComponent(activeKey)}`, {
    method: 'GET',
    timeout: options.timeout || 35000,
    retries: options.retries !== undefined ? options.retries : 1,
    useETag: options.useETag !== undefined ? options.useETag : true,
    noCache: options.noCache !== undefined ? options.noCache : false,
    isBackground: options.isBackground !== undefined ? options.isBackground : true
  });
  if (res?.notModified) return { notModified: true };
  let val = res?.value || null;
  if (val && typeof val === 'object') {
    try {
      const sStr = JSON.stringify(val);
      if (sStr.includes('/api/attachments') && (sStr.includes('63.183.147.199') || sStr.includes('63-183-147-199') || sStr.includes('169.58.214.20') || sStr.includes('169-58-214-20') || sStr.includes('pharmacore.site'))) {
        val = JSON.parse(sStr.replace(/https?:\/\/(?:63\.183\.147\.199|63-183-147-199\.sslip\.io|169\.58\.214\.20|169-58-214-20\.sslip\.io|(?:[a-z0-9-]+\.)?pharmacore\.site)(?::\d+)?\/api\/attachments/gi, '/api/attachments'));
      }
    } catch { }
  }
  return val;
}

export async function apiSaveSettings(key = null, value = undefined, options = {}) {
  resetBackendCircuitBreaker();
  const activeKey = (typeof key === 'string' && key) ? key : getActiveStorageKey();
  const payloadValue = value !== undefined ? value : key;
  return await request('settings', {
    method: 'POST',
    body: JSON.stringify({ key: activeKey, value: payloadValue }),
    timeout: options.timeout || 60000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true,
    isBackground: options.isBackground || false
  });
}

// ── حفظ جزء محدد فقط أو مجموعة شرائح (Slice / Batch Slices Saving) بحجم خفيف جداً (< 20KB) وسرعة فائقة ──
export async function apiSaveSettingsSlice(sliceKeyOrSlices, sliceValueOrOptions = null, options = {}) {
  resetBackendCircuitBreaker();
  const activeKey = getActiveStorageKey();
  let bodyPayload = { key: activeKey };
  let opts = {};

  if (typeof sliceKeyOrSlices === 'object' && sliceKeyOrSlices !== null) {
    bodyPayload.slices = sliceKeyOrSlices;
    opts = (sliceValueOrOptions && typeof sliceValueOrOptions === 'object')
      ? sliceValueOrOptions
      : (options && typeof options === 'object' ? options : {});
  } else {
    bodyPayload.sliceKey = sliceKeyOrSlices;
    bodyPayload.sliceValue = sliceValueOrOptions;
    opts = options || {};
  }

  return await request('settings/slice', {
    method: 'POST',
    body: JSON.stringify(bodyPayload),
    timeout: opts.timeout || 25000,
    retries: opts.retries !== undefined ? opts.retries : 2,
    noCache: true,
    isBackground: opts.isBackground || false,
    keepalive: Boolean(opts.keepalive)
  });
}

// ── اعتماد / رفض الطلبات ذرية وفورية فائقة السرعة (< 50ms) وحفظها المباشر في السيرفر ──
export async function apiSubmitRequestDecision(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('requests/decide', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 3,
    noCache: true,
    isBackground: options.isBackground || false,
    keepalive: Boolean(options.keepalive)
  });
}

// ── اعتماد / رفض دفعة طلبات في معاملة ذرية واحدة ──
export async function apiSubmitBatchRequestDecisions(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('requests/decide-batch', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 30000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true,
    isBackground: options.isBackground || false,
    keepalive: Boolean(options.keepalive)
  });
}

// ── حفظ واعتماد الجدول الشهري ذرياً وبسرعة فائقة (< 50ms) مع إعادة مطابقة البصمات والجزاءات ──
export async function apiSaveRosterAtomic(payload, options = {}) {
  resetBackendCircuitBreaker();
  let originClientId = payload?.originClientId || null;
  if (!originClientId && typeof window !== 'undefined') {
    try {
      const mod = await import('./socketClient.js');
      originClientId = mod?.CLIENT_SESSION_ID || null;
    } catch { }
  }
  const bodyStr = JSON.stringify({
    key: payload?.key || getActiveStorageKey(),
    ...(originClientId ? { originClientId } : {}),
    ...payload
  });
  const byteSize = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(bodyStr).length : bodyStr.length * 2;
  const allowKeepalive = options.keepalive !== false && byteSize < 60000;
  const res = await request('rosters/save', {
    method: 'POST',
    body: bodyStr,
    timeout: options.timeout || 25000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true,
    isBackground: options.isBackground || false,
    keepalive: allowKeepalive
  });
  if (res?.success && res?.version && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('hr:server-version-applied', {
        detail: { version: res.version, updated_at: res.updated_at }
      }));
    } catch { }
  }
  return res;
}

// ── تأجيل استحقاق السلفة أو ترحيل الأقساط ذرياً عبر الخادم ──
export async function apiDeferLoan(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('loans/defer', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true
  });
}

// ── تحديث بيانات وجدول استحقاق السلفة ذرياً عبر الخادم ──
export async function apiUpdateLoanSchedule(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('loans/update-schedule', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true
  });
}

// ── تسجيل سداد نقدي للسلفة مع سياسة توزيع الفائض ذرياً عبر الخادم ──
export async function apiRecordLoanPayment(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('loans/record-payment', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true
  });
}

// ── أرشفة / استعادة السلف المسددة بالكامل من القائمة التنفيذية ذرياً عبر الخادم ──
export async function apiArchiveSettledLoans(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('loans/archive-settled', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true
  });
}


// ══════════════════════════════════════════════════════════════════════════════
// 🚀 apiRecordPunch - نقطة الاتصال الذرية الفائقة الخفة للبصمات
// < 1KB طلب - < 20ms استجابة - 3 إعادة محاولة تلقائية مع تأخر تصاعدي
// هذه هي الطريقة الصحيحة الوحيدة لتسجيل الحضور والانصراف من الكشك!
// ══════════════════════════════════════════════════════════════════════════════
export async function apiRecordPunch(punchData = {}, options = {}) {
  resetBackendCircuitBreaker();
  const {
    employeeId,
    branchId,
    actionType,      // 'check_in' | 'check_out'
    time,            // 'HH:MM'
    date,            // 'YYYY-MM-DD'
    shiftId,
    shiftData,       // كائن بيانات الوردية في activeShifts
    shiftRecord,     // سجل الوردية في shifts[]
    requestId        // معرف طلب فريد لمنع الازدواجية
  } = punchData;

  const body = {
    employeeId,
    branchId: branchId || '',
    actionType: actionType || 'check_in',
    time: time || new Date().toTimeString().slice(0, 5),
    date: date || new Date().toISOString().slice(0, 10),
    shiftId,
    shiftData,
    shiftRecord,
    requestId: requestId || `punch_${employeeId}_${Date.now()}`
  };

  return await request('punches/record', {
    method: 'POST',
    body: JSON.stringify(body),
    timeout: options.timeout || 15000,
    retries: options.retries !== undefined ? options.retries : 3, // 3 إعادات تلقائية لضمان وصول البصمة
    noCache: true,
    isBackground: false // البصمة ليست خلفية - لها أولوية عالية
  });
}
// ══════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// 🚀 apiSyncPunchOutbox - مزامنة دفعات البصمات المعلقة أوفلاين
// ترسل مصفوفة البصمات وتضمن تطبيقها بتوقيتها الأصلي وحسم التعارضات
// ══════════════════════════════════════════════════════════════════════════════
export async function apiSyncPunchOutbox(punches = [], options = {}) {
  resetBackendCircuitBreaker();
  if (!Array.isArray(punches) || punches.length === 0) {
    return { success: true, syncedIds: [] };
  }

  return await request('punches/sync-outbox', {
    method: 'POST',
    body: JSON.stringify({ punches }),
    timeout: options.timeout || 35000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true,
    isBackground: false
  });
}
// ══════════════════════════════════════════════════════════════════════════════



// ── 1.1 الإرسال الذري الخفيف للطلبات (< 2KB) لضمان الوصول الفوري دون إرسال كامل قاعدة البيانات ──
export async function apiSubmitRequestAtomic(requestObj, notificationObj = null, key = null) {
  resetBackendCircuitBreaker();
  return await request('requests/submit', {
    method: 'POST',
    body: JSON.stringify({ key: key || getActiveStorageKey(), request: requestObj, notification: notificationObj }),
    timeout: 25000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
}

// ── 1.1.1 الإرسال الذري لطلبات التعيين والتوظيف العامة من بوابة الوظائف ──
export async function apiSubmitRecruitmentApplication(applicationObj, notificationObj = null, key = null) {
  resetBackendCircuitBreaker();
  return await request('recruitment/apply', {
    method: 'POST',
    body: JSON.stringify({ key: key || getActiveStorageKey(), application: applicationObj, notification: notificationObj }),
    timeout: 25000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
}

// ── 1.2 الحذف النهائي البات للكيانات (موظف / طلب) من قاعدة البيانات السحابية ──
export async function apiHardDeleteEntity(type, id, key = null) {
  resetBackendCircuitBreaker();
  return await request('entity/delete', {
    method: 'POST',
    body: JSON.stringify({ key: key || getActiveStorageKey(), type, id }),
    timeout: 20000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
}

// ── 1.2.1 مسح وتطهير سجل الطلبات بالكامل من السيرفر وقاعدة البيانات ──
export async function apiPurgeAllRequests(key = null, preservedPending = []) {
  resetBackendCircuitBreaker();
  return await request('requests/purge-all', {
    method: 'POST',
    body: JSON.stringify({ key: key || getActiveStorageKey(), preservedPending }),
    timeout: 30000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
}

// ── 1.3 المزامنة التزايدية الذكية للطلبات (Incremental Delta Sync & Batch Push) ──
export async function apiPushSyncBatch(operationsBatch) {
  resetBackendCircuitBreaker();
  return await request('sync/push', {
    method: 'POST',
    body: JSON.stringify({ operations: operationsBatch }),
    timeout: 25000,
    retries: 2,
    noCache: true,
    isBackground: false
  });
}

export async function apiFetchDeltaSync(sinceSequence = 0, branchId = null) {
  const params = new URLSearchParams();
  if (sinceSequence) params.append('since_sequence', String(sinceSequence));
  if (branchId) params.append('branch_id', String(branchId));
  const qs = params.toString() ? `?${params.toString()}` : '';

  return await request(`sync/delta${qs}`, {
    method: 'GET',
    timeout: 25000,
    retries: 2,
    noCache: true,
    isBackground: true
  });
}

// ── 2. فحص الإصدار للمزامنة الخفيفة (Ultra-Fast Smart Polling & Realtime SSE) ────
export async function apiFetchVersion(key = STORAGE_KEY, options = {}) {
  return await request(`sync/version?key=${encodeURIComponent(key)}`, {
    method: 'GET',
    timeout: options.timeout || 3500,
    noCache: true,
    isBackground: options.isBackground !== undefined ? options.isBackground : true
  });
}

// 🚀 جلب لقطة الحضور الحي الخفيفة (< 25KB) بدون تنزيل الحالة الكاملة
export async function apiFetchLiveAttendance(date = '', key = null, options = {}) {
  const activeKey = key || getActiveStorageKey();
  const dateParam = date ? `&date=${encodeURIComponent(String(date).slice(0, 10))}` : '';
  return await request(`attendance/live?key=${encodeURIComponent(activeKey)}${dateParam}`, {
    method: 'GET',
    timeout: options.timeout || 6000,
    retries: options.retries !== undefined ? options.retries : 1,
    noCache: true,
    isBackground: options.isBackground !== undefined ? options.isBackground : true
  });
}

export function apiCreateEventSource(key = STORAGE_KEY, onVersionChange) {
  // تعطيل الـ Long-Lived Stream لتجنب استنزاف حد الاتصالات الـ 5 (5 Connections Limit) على الاستضافة المشتركة
  // يتم الاعتماد على Adaptive Version Polling فائق الخفة والسرعة (< 20ms) وبدون أي اتصالات معلقة
  return null;
}

// ── 3. دوال البصمات الحيوية (Biometrics / Faces & Hands) ──────────────────────
export async function apiFetchFaces(employeeId = null) {
  const endpoint = employeeId ? `faces?employee_id=${encodeURIComponent(employeeId)}` : 'faces';
  const res = await request(endpoint, { method: 'GET' });
  return res?.data || (employeeId ? null : []);
}

export async function apiSaveFace(employeeId, data = {}) {
  return await request('faces', {
    method: 'POST',
    body: JSON.stringify({
      employee_id: employeeId,
      descriptor: data.descriptor || null,
      hand_descriptor: data.hand_descriptor || null,
      biometric_type: data.biometric_type || 'face',
    }),
  });
}

export async function apiDeleteFace(employeeId, type = 'all') {
  const query = type && type !== 'all'
    ? `faces?employee_id=${encodeURIComponent(employeeId)}&type=${encodeURIComponent(type)}`
    : `faces?employee_id=${encodeURIComponent(employeeId)}`;
  return await request(query, {
    method: 'DELETE',
  });
}

// ── 4. دوال النسخ الاحتياطي (Full Backup / Restore) ───────────────────────────
export async function apiExportBackup() {
  return await request('backup/export', { method: 'POST' });
}

export async function apiImportBackup(payload) {
  return await request('backup/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ── 5. تصفير ومسح السيرفر وقاعدة البيانات بالكامل (Full Factory Reset) ───────
export async function apiSystemReset(wipedState = null, key = STORAGE_KEY, ownerPassword = '') {
  return await request('system/reset', {
    method: 'POST',
    body: JSON.stringify({ key, state: wipedState, confirm: 'CONFIRM_RESET', ownerPassword }),
    timeout: 25000,
    noCache: true
  });
}

// ── 6. فحص سلامة الاتصال والمصادقة (Auth & Health Check) ──────────────────────
export async function apiHealthCheck() {
  return await request('health', { method: 'GET' });
}


export async function apiVerifySession() {
  return await request('auth/session', { method: 'GET' });
}

// ── 7. مسارات لقطات كشف الرواتب المادية وتجميد الدورات (Payroll Snapshots & Ledger) ──
export async function apiMutateShift(payload, options = {}) {
  resetBackendCircuitBreaker();
  return await request('shifts/mutate', {
    method: 'POST',
    body: JSON.stringify({ key: payload?.key || getActiveStorageKey(), ...payload }),
    timeout: options.timeout || 20000,
    retries: options.retries !== undefined ? options.retries : 2,
    noCache: true,
    isBackground: options.isBackground || false,
    keepalive: Boolean(options.keepalive)
  });
}

export async function apiFetchEmployeeShifts(employeeId, params = {}, options = {}) {
  if (!employeeId) return { success: false, shifts: [] };
  const qs = new URLSearchParams();
  qs.set('key', params.key || getActiveStorageKey());
  if (params.employeeCode) qs.set('employeeCode', String(params.employeeCode));
  if (params.month) qs.set('month', String(params.month));
  if (params.fromDate) qs.set('fromDate', String(params.fromDate));
  if (params.toDate) qs.set('toDate', String(params.toDate));
  if (params.limit) qs.set('limit', String(params.limit));
  return await request(`shifts/employee/${encodeURIComponent(String(employeeId))}?${qs.toString()}`, {
    method: 'GET',
    timeout: options.timeout || 10000,
    retries: options.retries !== undefined ? options.retries : 1,
    noCache: true,
    isBackground: options.isBackground !== undefined ? options.isBackground : true
  });
}

export async function apiFetchPayrollSummary(month, branchId = 'all', options = {}) {
  const bScope = branchId || 'all';
  const query = `payroll/summary?month=${encodeURIComponent(month)}&branchId=${encodeURIComponent(bScope)}${options.frozenOnly ? '&frozenOnly=1' : ''}`;
  return await request(query, {
    method: 'GET',
    timeout: options.timeout || 4000,
    isBackground: options.isBackground !== undefined ? options.isBackground : true
  });
}

export async function apiSavePayrollSnapshot(payload) {
  if (!payload || !payload.month) return null;
  return await request('payroll/snapshots', {
    method: 'POST',
    body: JSON.stringify(payload),
    timeout: 8000,
    isBackground: !payload.isFrozen
  });
}

export async function apiUnfreezePayrollSnapshot(month, branchId = 'all') {
  if (!month) return null;
  return await request('payroll/unfreeze', {
    method: 'POST',
    body: JSON.stringify({ month, branchId: branchId || 'all' }),
    timeout: 6000
  });
}

// ── 7. إدارة وحوكمة صلاحيات تطبيق الأندرويد (Android Mobile Permissions RBAC) ──
export async function apiFetchMobilePermissions() {
  return await request('settings/mobile-permissions', { method: 'GET', noCache: true });
}

export async function apiSaveMobilePermissions(permissionsConfig) {
  return await request('settings/mobile-permissions', {
    method: 'POST',
    body: JSON.stringify({ permissions: permissionsConfig }),
    noCache: true
  });
}

export async function apiRevokeMobileTimedGrant({ employeeCode, employeeId, permKey, grantId, actorName }) {
  return await request('settings/mobile-permissions/revoke-grant', {
    method: 'POST',
    body: JSON.stringify({ employeeCode, employeeId, permKey, grantId, actorName }),
    noCache: true
  });
}
