/**
 * outstockOrderTypeHelper.js
 * المرجع المركزي الموحد لتصنيفات نوع الطلب في منظومة OutStock:
 * - 'customer': طلب عميل
 * - 'branch': طلب عجز فرع (عجز رف)
 * - 'mixed': مشترك (يضم طلبات عملاء وعجز فرع لنفس الصنف)
 */

export const OUTSTOCK_ORDER_TYPES = {
  customer: {
    type: 'customer',
    label: 'طلب عميل',
    itemBadgeLabel: '👤 صنف طلب عميل',
    badgeLabel: '👤 طلب عميل',
    shortLabel: 'طلب عميل',
    emoji: '👤',
    color: '#0369a1',
    darkText: '#0c4a6e',
    bg: '#e0f2fe',
    border: '#bae6fd'
  },
  branch: {
    type: 'branch',
    label: 'عجز فرع (عجز رف)',
    itemBadgeLabel: '📦 صنف عجز فرع',
    badgeLabel: '📦 عجز فرع',
    shortLabel: 'عجز فرع',
    emoji: '📦',
    color: '#b45309',
    darkText: '#92400e',
    bg: '#fef3c7',
    border: '#fde68a'
  },
  mixed: {
    type: 'mixed',
    label: 'عميل + عجز فرع',
    itemBadgeLabel: '🔀 عميل + عجز فرع',
    badgeLabel: '🔀 مشترك',
    shortLabel: 'مشترك',
    emoji: '🔀',
    color: '#6d28d9',
    darkText: '#5b21b6',
    bg: '#f5f3ff',
    border: '#ddd6fe'
  },
  unlinked: {
    type: 'unlinked',
    label: 'رصيد فرع مباشر',
    itemBadgeLabel: '🏷️ رصيد مباشر',
    badgeLabel: '🏷️ رصيد فرع',
    shortLabel: 'رصيد مباشر',
    emoji: '🏷️',
    color: '#475569',
    darkText: '#334155',
    bg: '#f1f5f9',
    border: '#cbd5e1'
  }
};

export const ORDER_TYPE_FILTER_PILLS = [
  { id: 'all', label: '🌐 الكل (عملاء + عجز فرع)' },
  { id: 'customer', label: '👤 طلبات العملاء فقط' },
  { id: 'branch', label: '📦 عجز الفروع (عجز رف)' }
];

export const STOCK_ORDER_TYPE_FILTER_PILLS = [
  { id: 'all', label: '🌐 الكل' },
  { id: 'customer', label: '👤 طلب عميل' },
  { id: 'branch', label: '📦 عجز فرع' },
  { id: 'mixed', label: '🔀 مشترك' }
];

export function normalizeOutstockOrderType(val) {
  if (!val) return 'customer';
  if (typeof val === 'object') {
    const custCnt = Number(val.customer_orders_count ?? val.customerOrdersCount ?? 0);
    const brCnt = Number(val.branch_orders_count ?? val.branchOrdersCount ?? 0);
    if (custCnt > 0 && brCnt > 0) return 'mixed';
    if (brCnt > 0 && custCnt === 0) return 'branch';
    if (custCnt > 0 && brCnt === 0) return 'customer';
    const raw = val.stock_order_scope ?? val.order_type_scope ?? val.order_type ?? val.orderType ?? '';
    return normalizeOutstockOrderType(raw);
  }
  const s = String(val).trim().toLowerCase();
  if (s === 'mixed') return 'mixed';
  if (s === 'unlinked' || s === 'unlinked_stock') return 'unlinked';
  if (s === 'branch' || s === 'branch_stock' || s.includes('عجز فرع') || s.includes('عجز رف')) return 'branch';
  return 'customer';
}

export function getOutstockOrderTypeMeta(val) {
  const key = normalizeOutstockOrderType(val);
  return OUTSTOCK_ORDER_TYPES[key] || OUTSTOCK_ORDER_TYPES.customer;
}
