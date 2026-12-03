/**
 * outstockItemTypeHelper.js
 * المرجع المركزي الموحد لتصنيفات الأصناف الأربعة وصلاحيات المشتريات في نظام OutStock
 * القيم القياسية: 'medication' | 'medical_supplies' | 'paperwork' | 'cosmetics'
 */

export const OUTSTOCK_ITEM_TYPES = {
  medication: {
    type: 'medication',
    label: 'صنف دوائي',
    shortLabel: 'دوائي',
    badgeLabel: '💊 دوائي',
    fullBadgeLabel: '💊 صنف دوائي',
    emoji: '💊',
    color: '#059669',
    darkText: '#047857',
    bg: '#ecfdf5',
    bgStrong: '#dcfce7',
    border: '#a7f3d0'
  },
  medical_supplies: {
    type: 'medical_supplies',
    label: 'مستلزمات طبية',
    shortLabel: 'مستلزمات',
    badgeLabel: '🩺 مستلزمات طبية',
    fullBadgeLabel: '🩺 مستلزمات طبية',
    emoji: '🩺',
    color: '#0284c7',
    darkText: '#0369a1',
    bg: '#e0f2fe',
    bgStrong: '#bae6fd',
    border: '#7dd3fc'
  },
  paperwork: {
    type: 'paperwork',
    label: 'ورقيات',
    shortLabel: 'ورقيات',
    badgeLabel: '📄 ورقيات',
    fullBadgeLabel: '📄 ورقيات ومطبوعات',
    emoji: '📄',
    color: '#d97706',
    darkText: '#b45309',
    bg: '#fffbeb',
    bgStrong: '#fef3c7',
    border: '#fde68a'
  },
  cosmetics: {
    type: 'cosmetics',
    label: 'مستحضرات تجميل',
    shortLabel: 'مستحضر',
    badgeLabel: '💄 مستحضر',
    fullBadgeLabel: '💄 مستحضر تجميل',
    emoji: '💄',
    color: '#db2777',
    darkText: '#be185d',
    bg: '#fdf2f8',
    bgStrong: '#fce7f3',
    border: '#fbcfe8'
  }
};

export function normalizeOutstockItemType(itemOrType) {
  if (!itemOrType) return 'medication';
  if (typeof itemOrType === 'object') {
    const raw =
      itemOrType.item_type ??
      itemOrType.itemType ??
      itemOrType.category_type ??
      '';
    if (raw) return normalizeOutstockItemType(raw);
    const catDept = `${itemOrType.category || ''} ${itemOrType.department || ''}`.toLowerCase();
    if (catDept.includes('تجميل') || catDept.includes('cosmetic')) return 'cosmetics';
    if (catDept.includes('مستلزم') || catDept.includes('medical suppl')) return 'medical_supplies';
    if (catDept.includes('ورقي') || catDept.includes('مطبوع') || catDept.includes('stationery') || catDept.includes('paperwork')) return 'paperwork';
    return 'medication';
  }

  const clean = String(itemOrType).trim().toLowerCase();
  if (clean === 'cosmetics' || clean === 'cosmetic' || clean.includes('تجميل')) {
    return 'cosmetics';
  }
  if (
    clean === 'medical_supplies' ||
    clean === 'medical_supply' ||
    clean === 'supplies' ||
    clean.includes('مستلزم')
  ) {
    return 'medical_supplies';
  }
  if (
    clean === 'paperwork' ||
    clean === 'stationery' ||
    clean === 'paper' ||
    clean === 'papers' ||
    clean.includes('ورقي') ||
    clean.includes('مطبوع')
  ) {
    return 'paperwork';
  }
  return 'medication';
}

export function getOutstockItemTypeMeta(itemOrType) {
  const type = normalizeOutstockItemType(itemOrType);
  return OUTSTOCK_ITEM_TYPES[type] || OUTSTOCK_ITEM_TYPES.medication;
}

function resolveRestrictedCategoryPermission(user, permKey) {
  if (!user) return true;
  const rawRole = String(user.role || '').toLowerCase().trim();
  const normRole = rawRole.replace(/^outstock_/, '');
  if (
    ['owner', 'admin', 'developer', 'procurement_manager'].includes(normRole) ||
    user.isOwner === true ||
    user.isProcurementManager === true ||
    user.username === 'saif' ||
    user.username === 'admin-stock'
  ) {
    return true;
  }
  const isCosmetics =
    normRole === 'cosmetics_officer' ||
    normRole === 'procurement_cosmetics' ||
    user.originalRole === 'cosmetics_officer' ||
    user.category_scope === 'cosmetics' ||
    user.permissions?.category_scope === 'cosmetics';
  if (isCosmetics) return false;

  if (user.permissions?.[permKey] !== undefined) {
    return Boolean(user.permissions[permKey]);
  }
  if (user[permKey] !== undefined) {
    return Boolean(user[permKey]);
  }
  return false;
}

export function hasMedicalSuppliesPermission(user) {
  return resolveRestrictedCategoryPermission(user, 'can_view_medical_supplies');
}

export function hasPaperworkPermission(user) {
  return resolveRestrictedCategoryPermission(user, 'can_view_paperwork');
}
