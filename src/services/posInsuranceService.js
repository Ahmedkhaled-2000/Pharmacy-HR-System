/**
 * posInsuranceService.js
 * محرك التأمين الصحي والروشتات التعاقدية (Medical Insurance & Co-Pay Engine)
 * - احتساب نسب التحمل للمريض بدقة متناهية (0% إلى 100%).
 * - الاستبعاد التلقائي الحتمي لمستحضرات التجميل والأصناف غير المغطاة تأمينياً.
 * - دعم الحدود القصوى للتحمل (Claim Limits).
 * - دعم العمل أوفلاين مع كاش محلي للسياسات.
 */

import { stockGetInsurancePolicies, stockSaveInsurancePolicy } from '../utils/stockApiClient.js';

const STORAGE_KEYS = {
  POLICIES: 'pharma_pos_insurance_policies',
  ENABLED: 'pharma_pos_insurance_enabled',
  ACTIVE_CLAIM: 'pharma_pos_active_claim'
};

/**
 * فحص ما إذا كان موديول التأمين مفعلاً بالمنظومة
 */
export function isInsuranceModuleEnabled() {
  try {
    const val = localStorage.getItem(STORAGE_KEYS.ENABLED);
    return val === null ? true : val === 'true'; // الافتراضي مفعل
  } catch {
    return true;
  }
}

/**
 * تفعيل أو إيقاف موديول التأمين (مفتاح التحكم للمالك)
 */
export function setInsuranceModuleEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEYS.ENABLED, String(Boolean(enabled)));
    window.dispatchEvent(new CustomEvent('pos:insurance-toggle', { detail: { enabled: Boolean(enabled) } }));
  } catch (e) {
    console.error('Failed to set insurance enabled flag:', e);
  }
}

/**
 * جلب سياسات التأمين من الكاش المحلي
 */
export function getLocalInsurancePolicies() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.POLICIES);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch { }

  // سياسات افتراضية قياسية معتمدة للصيدليات المصرية
  return [
    { id: 'pol_syndicate_eng', name: 'نقابة المهندسين (تحمل 15%)', code: 'ENG-SYND', copay_percent: 15.00, is_active: true },
    { id: 'pol_syndicate_doc', name: 'نقابة الأطباء (تحمل 10%)', code: 'DOC-SYND', copay_percent: 10.00, is_active: true },
    { id: 'pol_nextcare', name: 'شركة نكست كير NextCare (تحمل 20%)', code: 'NEXTCARE', copay_percent: 20.00, is_active: true },
    { id: 'pol_axa', name: 'شركة أكسا AXA للتأمين (تحمل 10%)', code: 'AXA', copay_percent: 10.00, is_active: true },
    { id: 'pol_metlife', name: 'شركة متلايف MetLife (تحمل 20%)', code: 'METLIFE', copay_percent: 20.00, is_active: true },
    { id: 'pol_universal_health', name: 'التأمين الصحي الشامل (تحمل 5%)', code: 'UHI', copay_percent: 5.00, is_active: true }
  ];
}

/**
 * مزامنة السياسات من السيرفر وحفظها محلياً
 */
export async function syncInsurancePolicies() {
  try {
    const res = await stockGetInsurancePolicies();
    if (res?.success && Array.isArray(res.policies) && res.policies.length > 0) {
      localStorage.setItem(STORAGE_KEYS.POLICIES, JSON.stringify(res.policies));
      return res.policies;
    }
  } catch (err) {
    console.warn('[Insurance Sync] Using local cached policies:', err.message);
  }
  return getLocalInsurancePolicies();
}

/**
 * احتساب تقسيم الفاتورة التأمينية واستبعاد التجميل
 * @param {Array} cartItems سلة المنتجات
 * @param {Object} policy سياسة التأمين المحددة
 * @returns {Object} تفاصيل التحمل والمطالبة
 */
export function calculateInsuranceSplit(cartItems = [], policy = null) {
  const subtotal = cartItems.reduce((sum, it) => sum + (it.lineTotal || 0), 0);

  if (!policy || !policy.copay_percent && policy.copay_percent !== 0) {
    return {
      hasInsurance: false,
      subtotal,
      coveredSubtotal: 0,
      excludedSubtotal: subtotal,
      patientTotal: subtotal,
      insuranceTotal: 0,
      copayPercent: 0,
      itemsBreakdown: cartItems.map((it) => ({ ...it, isCovered: false, patientShare: it.lineTotal, insuranceShare: 0 }))
    };
  }

  const copayRate = Math.min(100, Math.max(0, parseFloat(policy.copay_percent) || 0));
  let coveredSubtotal = 0;
  let excludedSubtotal = 0;
  let patientTotal = 0;
  let insuranceTotal = 0;

  const itemsBreakdown = cartItems.map((item) => {
    const lineTotal = parseFloat(item.lineTotal || 0);
    const category = (item.category || '').toLowerCase();
    const type = (item.type || item.itemType || '').toLowerCase();
    const name = (item.tradeNameAr || item.tradeNameEn || '').toLowerCase();

    // فحص ما إذا كان الصنف مستحضر تجميل أو عناية شخصية مستبعدة
    const isCosmetic =
      category.includes('cosmet') ||
      category.includes('تجميل') ||
      category.includes('عنايه') ||
      category.includes('عناية') ||
      type === 'cosmetics' ||
      name.includes('كريم تفتيح') ||
      name.includes('واقي شمس') ||
      name.includes('مستحضر');

    if (isCosmetic) {
      // مستبعد تماماً: المريض يدفع 100%
      excludedSubtotal += lineTotal;
      patientTotal += lineTotal;
      return {
        ...item,
        isCovered: false,
        patientShare: lineTotal,
        insuranceShare: 0,
        exclusionReason: 'مستحضر تجميل غير مغطى تأمينياً'
      };
    } else {
      // مغطى: يطبق التحمل
      coveredSubtotal += lineTotal;
      const patientShare = parseFloat((lineTotal * (copayRate / 100)).toFixed(2));
      const insuranceShare = parseFloat((lineTotal - patientShare).toFixed(2));
      patientTotal += patientShare;
      insuranceTotal += insuranceShare;

      return {
        ...item,
        isCovered: true,
        patientShare,
        insuranceShare
      };
    }
  });

  // تطبيق السقف التأميني (Max Claim Limit) في حال تجاوزه
  if (policy.max_claim_limit && insuranceTotal > parseFloat(policy.max_claim_limit)) {
    const limit = parseFloat(policy.max_claim_limit);
    const overflow = insuranceTotal - limit;
    insuranceTotal = limit;
    patientTotal = parseFloat((patientTotal + overflow).toFixed(2));
  }

  return {
    hasInsurance: true,
    policyId: policy.id,
    policyName: policy.name,
    copayPercent: copayRate,
    subtotal: parseFloat(subtotal.toFixed(2)),
    coveredSubtotal: parseFloat(coveredSubtotal.toFixed(2)),
    excludedSubtotal: parseFloat(excludedSubtotal.toFixed(2)),
    patientTotal: parseFloat(patientTotal.toFixed(2)),
    insuranceTotal: parseFloat(insuranceTotal.toFixed(2)),
    itemsBreakdown
  };
}
