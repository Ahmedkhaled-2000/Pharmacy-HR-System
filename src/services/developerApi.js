/**
 * developerApi.js
 * عميل API السيادي الموحّد لبوابة المطور السحابية (/developer)
 * يفرض تمرير توكن المطور JWT ومعالجة انتهاء الصلاحية تلقائياً دون تسريب بيانات
 */

import {
  API_BASE_URL,
  getDeveloperToken,
  getDeveloperAuthHeaders,
  clearDeveloperSession
} from '../utils/apiClient';

function normalizeEndpoint(endpoint = '') {
  const clean = String(endpoint || '').trim();
  if (!clean) return API_BASE_URL;
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
  if (clean.startsWith('/api/')) return `${API_BASE_URL}${clean.slice(4)}`;
  if (clean === '/api') return API_BASE_URL;
  return `${API_BASE_URL}${clean.startsWith('/') ? clean : `/${clean}`}`;
}

export async function devFetch(endpoint, options = {}) {
  const url = normalizeEndpoint(endpoint);
  const { headers: customHeaders = {}, rawResponse = false, ...rest } = options;

  const isFormData = typeof FormData !== 'undefined' && rest.body instanceof FormData;
  const headers = getDeveloperAuthHeaders({
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...customHeaders
  });

  const res = await fetch(url, {
    cache: 'no-store',
    ...rest,
    headers
  });

  if (res.status === 401 || res.status === 403) {
    if (!endpoint.includes('/developer/login')) {
      clearDeveloperSession();
      try {
        window.dispatchEvent(new CustomEvent('hr:developer-session-expired', { detail: { status: res.status } }));
      } catch { }
    }
  }

  if (rawResponse) return res;

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = { success: res.ok, status: res.status };
  }

  if (!res.ok && data && typeof data === 'object' && data.success === undefined) {
    data.success = false;
  }
  return data;
}

export async function developerLogin({ username, password }) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const res = await fetch(`${API_BASE_URL}/developer/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: cleanUser, password: cleanPass }),
    cache: 'no-store'
  });

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = { success: false, error: 'تعذر قراءة استجابة خادم المصادقة' };
  }

  if (res.ok && data?.success && data?.token) {
    try {
      localStorage.setItem('developer_token', data.token);
      localStorage.setItem('app_auth_token', data.token);
      localStorage.setItem('app_auth_role', 'developer');
      localStorage.setItem('developer_user', JSON.stringify(data.user || { username: cleanUser, role: 'developer' }));
      localStorage.removeItem('app_is_impersonating');
      localStorage.removeItem('app_impersonated_company');
    } catch { }
  }
  return data;
}

export function hasActiveDeveloperSession() {
  return Boolean(getDeveloperToken());
}

export const developerApi = {
  devFetch,
  login: developerLogin,
  updateSecurityPassword: (payload) => devFetch('/developer/security/update-password', { method: 'POST', body: JSON.stringify(payload) }),
  getCompanies: () => devFetch('/developer/companies'),
  createCompany: (payload) => devFetch('/developer/companies', { method: 'POST', body: JSON.stringify(payload) }),
  renewCompany: (id, payload) => devFetch(`/developer/companies/${encodeURIComponent(id)}/renew`, { method: 'POST', body: JSON.stringify(payload) }),
  getRenewals: () => devFetch('/developer/renewals'),
  approveRenewal: (id, payload = {}) => devFetch(`/developer/renewals/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(payload) }),
  rejectRenewal: (id, payload = {}) => devFetch(`/developer/renewals/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify(payload) }),
  verifyReceiptAi: (payload) => devFetch('/developer/verify-receipt-ai', { method: 'POST', body: JSON.stringify(payload) }),
  getAnnouncements: () => devFetch('/developer/announcements'),
  createAnnouncement: (payload) => devFetch('/developer/announcements', { method: 'POST', body: JSON.stringify(payload) }),
  deleteAnnouncement: (id) => devFetch(`/developer/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runBillingDunning: (payload) => devFetch('/developer/billing/run-dunning', { method: 'POST', body: JSON.stringify(payload) }),
  getAffiliatePayouts: (affiliateId = '') => devFetch(`/developer/affiliates/payouts${affiliateId ? `?affiliate_id=${encodeURIComponent(affiliateId)}` : ''}`),
  createAffiliatePayout: (payload) => devFetch('/developer/affiliates/payouts', { method: 'POST', body: JSON.stringify(payload) }),
  getTelemetryImpact: () => devFetch('/developer/telemetry/impact'),
  createDeploymentMarker: (payload) => devFetch('/developer/deployments', { method: 'POST', body: JSON.stringify(payload) }),
  getTickets: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return devFetch(`/developer/tickets${qs ? `?${qs}` : ''}`);
  },
  replyToTicket: (id, payload) => devFetch(`/developer/tickets/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify(payload) }),
  getHealthTelemetry: () => devFetch('/developer/health/telemetry'),
  runReconcile: () => devFetch('/developer/reconcile/run', { method: 'POST' }),
  flushOutbox: () => devFetch('/developer/outbox/flush', { method: 'POST' })
};

export default developerApi;
