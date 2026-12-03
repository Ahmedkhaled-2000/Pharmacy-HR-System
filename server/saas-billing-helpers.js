/**
 * server/saas-billing-helpers.js
 * Pure & safe domain helpers for Multi-Tenant SaaS auth, quoting, invoicing,
 * affiliate commissions, storage-key provisioning, and SQL identifier allowlists.
 */

import crypto from 'crypto';

export const PLAN_DEFAULT_PRICES = {
  free: 0,
  starter: 450,
  pro: 850,
  enterprise: 1450,
  custom: 0
};

export const DEFAULT_ENABLED_MODULES = [
  'dashboard', 'branches', 'biometrics', 'payroll', 'requests',
  'bylaws', 'pos_system', 'stock_inventory', 'outstock_shortages',
  'accounts', 'whatsapp_center'
];

export function hashPasswordScrypt(plain) {
  const raw = String(plain || '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPasswordScrypt(plain, stored) {
  const candidate = String(plain || '');
  const target = String(stored || '');
  if (!candidate || !target) return false;

  if (target.startsWith('scrypt:')) {
    const parts = target.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    try {
      const derived = crypto.scryptSync(candidate, salt, 64);
      const storedBuf = Buffer.from(hexHash, 'hex');
      if (derived.length !== storedBuf.length) return false;
      return crypto.timingSafeEqual(derived, storedBuf);
    } catch {
      return false;
    }
  }

  const bufA = Buffer.from(candidate);
  const bufB = Buffer.from(target);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeNumericParam(val, fallback = null) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

export function calculateDiscountAmountPure(amount, type, value) {
  const amt = Math.max(0, Number(amount) || 0);
  const val = Math.max(0, Number(value) || 0);
  if (amt <= 0 || val <= 0) return 0;
  if (type === 'percentage') {
    const cappedPct = Math.min(100, val);
    return Math.round((amt * cappedPct / 100) * 100) / 100;
  }
  return Math.min(amt, Math.round(val * 100) / 100);
}

export function isDiscountEligibleForCompany(discount, companyId = null) {
  if (!discount || !discount.is_active) return { valid: false, reason: 'كود الخصم غير مفعل' };
  if (discount.expires_at && new Date(discount.expires_at).getTime() <= Date.now()) {
    return { valid: false, reason: 'كود الخصم منتهي الصلاحية' };
  }
  const used = parseInt(discount.used_count || 0, 10);
  const maxUses = parseInt(discount.max_uses || 0, 10);
  if (maxUses > 0 && used >= maxUses) {
    return { valid: false, reason: 'تجاوز كود الخصم الحد الأقصى للاستخدام' };
  }
  if (discount.target_company_id && discount.target_company_id !== 'all' && discount.target_company_id !== companyId) {
    return { valid: false, reason: 'هذا الكود مخصص لمؤسسة أخرى' };
  }
  return { valid: true };
}

export function calculateAuthoritativeQuote({
  planId = 'pro',
  planRow = null,
  durationMonths = 1,
  discount = null,
  modulesCatalog = [],
  selectedModuleIds = []
}) {
  const normalizedPlan = String(planId || 'pro').trim().toLowerCase();
  const months = normalizedPlan === 'free' ? 1200 : Math.max(1, parseInt(durationMonths, 10) || 1);

  if (normalizedPlan === 'free') {
    return {
      planId: 'free',
      monthlyPrice: 0,
      grossAmount: 0,
      discountAmount: 0,
      netAmount: 0,
      periodMonths: months,
      isFree: true
    };
  }

  let monthlyPrice = 0;
  if (normalizedPlan === 'custom' && Array.isArray(modulesCatalog) && modulesCatalog.length > 0 && Array.isArray(selectedModuleIds)) {
    const selectedSet = new Set(selectedModuleIds.map(String));
    monthlyPrice = modulesCatalog
      .filter((m) => m && selectedSet.has(String(m.module_id || m.id)))
      .reduce((sum, m) => sum + (Number(m.price_monthly) || 0), 0);
  }

  if (monthlyPrice <= 0) {
    const dbBase = Number(planRow?.base_price || 0);
    monthlyPrice = dbBase > 0 ? dbBase : (PLAN_DEFAULT_PRICES[normalizedPlan] ?? PLAN_DEFAULT_PRICES.pro);
  }

  const grossAmount = Math.round(monthlyPrice * months * 100) / 100;
  const discountAmount = discount
    ? calculateDiscountAmountPure(grossAmount, discount.discount_type, discount.discount_value)
    : 0;
  const netAmount = Math.max(0, Math.round((grossAmount - discountAmount) * 100) / 100);

  return {
    planId: normalizedPlan,
    monthlyPrice,
    grossAmount,
    discountAmount,
    netAmount,
    periodMonths: months,
    isFree: false
  };
}

export function calculateAffiliateCommission({ netAmount, commissionPercent = 15 }) {
  const amt = Math.max(0, Number(netAmount) || 0);
  const pct = Math.max(0, Math.min(100, Number(commissionPercent) || 0));
  if (amt <= 0 || pct <= 0) return 0;
  return Math.round((amt * pct / 100) * 100) / 100;
}

export function buildTenantStorageKey(companyCode, compId = '') {
  const asciiSlug = String(companyCode || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const suffix = String(compId || crypto.randomBytes(3).toString('hex'))
    .replace(/[^a-z0-9]/gi, '')
    .slice(-6)
    .toLowerCase() || crypto.randomBytes(3).toString('hex');
  return asciiSlug ? `tenant_${asciiSlug}_${suffix}` : `tenant_org_${suffix}`;
}

export function buildSubdomainSlug(companyCode, compId = '') {
  const ascii = String(companyCode || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 24);
  if (ascii.length >= 2) return ascii;
  const idTail = String(compId || crypto.randomBytes(3).toString('hex'))
    .replace(/[^a-z0-9]/gi, '')
    .slice(-6)
    .toLowerCase();
  return `pharma${idTail}`;
}

export function buildInitialTenantState({
  companyName,
  companyCode,
  companyId,
  ownerUsername,
  ownerPassword,
  planId = 'pro',
  enabledModules = [],
  branches = []
}) {
  const modules = Array.isArray(enabledModules) && enabledModules.length > 0
    ? enabledModules
    : DEFAULT_ENABLED_MODULES;

  const initialBranches = Array.isArray(branches) && branches.length > 0
    ? branches
    : [{ id: `br_${Date.now()}`, name: 'المركز الرئيسي', code: 'HQ', isMain: true }];

  return {
    orgSettings: {
      orgName: companyName,
      logoUrl: '',
      ownerUsername: String(ownerUsername || '').trim().toLowerCase(),
      ownerPassword: String(ownerPassword || '').trim(),
      requirePasswordChangeOnFirstLogin: false,
      companyId,
      companyCode,
      payrollPayoutDay: 25,
      planId,
      enabledModules: modules,
      ownerModificationLocks: {}
    },
    employees: [],
    branches: initialBranches,
    shifts: [],
    requests: [],
    loans: [],
    adjustments: [],
    logs: [],
    bylaws: {
      gracePeriodMinutes: 15,
      resetPeriodDays: 30,
      latePenalties: [
        { occurrence: 1, action: 'تنبيه', deductionFraction: 0 },
        { occurrence: 2, action: 'إنذار كتابي', deductionFraction: 0 },
        { occurrence: 3, action: 'خصم ¼ يوم', deductionFraction: 0.25 },
        { occurrence: 4, action: 'خصم ½ يوم', deductionFraction: 0.5 },
        { occurrence: 5, action: 'خصم يوم', deductionFraction: 1.0 }
      ]
    },
    approvalRules: [
      { id: 'rule_leave', requestType: 'leave', name: 'طلبات الإجازات', reqBranch: true, reqAdmin: true },
      { id: 'rule_loan', requestType: 'loan', name: 'طلبات السلف', reqBranch: false, reqAdmin: true },
      { id: 'rule_permission', requestType: 'permission', name: 'طلبات الأذونات', reqBranch: true, reqAdmin: true }
    ],
    jobs: [
      { id: 'job_1', title: 'مدير الصيدلية', isManagement: true },
      { id: 'job_2', title: 'صيدلي أول', isManagement: false },
      { id: 'job_3', title: 'مساعد صيدلي', isManagement: false },
      { id: 'job_4', title: 'كاشير', isManagement: false }
    ],
    notifications: []
  };
}

export function sanitizeSqlIdentifier(name, allowSet = null) {
  const str = String(name || '').trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(str)) {
    throw new Error(`Invalid SQL identifier rejected: ${str}`);
  }
  if (allowSet && !allowSet.has(str)) {
    throw new Error(`SQL identifier not in allowlist: ${str}`);
  }
  return str;
}
