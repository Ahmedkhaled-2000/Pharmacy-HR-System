/**
 * server/outstock-procurement-reports.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك تجميع وتصنيف وإرسال تقارير طلبات الفروع والنواقص لإدارة المشتريات
 * - فلترة مرنة حسب: الفرع (محدد/متعدد/الكل)، التصنيف (4 أنواع/الكل)، الحالة (كل حالة على حدة/النشط)
 * - عزل صارم للصلاحيات (مسؤول التجميل يرى التجميل فقط، ومسؤول الفروع المقيد يرى فروعه فقط)
 * - خصوصية العملاء: عدم كشف أي رقم هاتف أو اسم عميل في تقارير المشتريات
 * - تقسيم آمن للرسائل النصية الطويلة (~3500 حرف) + دمج مع مولد ExcelJS الاحترافي
 * ══════════════════════════════════════════════════════════════════════════════
 */

import {
  getOutstockTemplatesConfigFromDb,
  renderOutstockTemplate
} from './outstock-whatsapp-templates.js';
import { buildProcurementReportExcelBuffer } from './outstock-procurement-excel.js';

export const PROCUREMENT_STATUS_LABELS = {
  pending: { key: 'pending', badge: '⏳ بانتظار القرار', label: 'بانتظار القرار' },
  in_preparation: { key: 'in_preparation', badge: '🚚 قيد التجهيز', label: 'قيد التجهيز' },
  available_by_procurement: { key: 'available_by_procurement', badge: '✅ متوفر بالمشتريات', label: 'متوفر بالمشتريات' },
  unavailable_in_market: { key: 'unavailable_in_market', badge: '⚠️ النواقص (غير متوفر بالسوق)', label: 'غير متوفر بالسوق' },
  delivered: { key: 'delivered', badge: '📦 المسلمة', label: 'تم التسليم' }
};

export const PROCUREMENT_CATEGORY_LABELS = {
  all: 'كافة التصنيفات',
  non_cosmetics: '💊🩺📄 كافة الأصناف (بدون التجميل)',
  medication: '💊 الأدوية',
  medical_supplies: '🩺 المستلزمات الطبية',
  paperwork: '📄 الورقيات والمطبوعات',
  cosmetics: '💄 مستحضرات التجميل',
  medication_supplies_paperwork: '💊🩺📄 أدوية ومستلزمات وورقيات'
};

export const NON_COSMETICS_CATEGORIES = ['medication', 'medical_supplies', 'paperwork'];

export function normalizeProcurementItemStatus(status, prunedFromBill = false) {
  const s = String(status || '').toLowerCase().trim();
  if (s === 'cancelled' || s === 'cancelled_by_customer') return 'cancelled';
  if (s === 'returned') return 'returned';
  if (s === 'delivered') return 'delivered';
  if (s === 'available' || s === 'available_by_procurement') return 'available_by_procurement';
  if (s === 'in_preparation') return 'in_preparation';
  if (prunedFromBill || s === 'unavailable' || s === 'unavailable_in_market') return 'unavailable_in_market';
  return 'pending';
}

export function normalizeCategoryList(rawCategories, recipientScope = null) {
  const allCats = ['medication', 'medical_supplies', 'paperwork', 'cosmetics'];
  let requested = [];

  if (Array.isArray(rawCategories) && rawCategories.length > 0) {
    rawCategories.forEach((c) => {
      const clean = String(c || '').trim().toLowerCase();
      if (clean === 'all') requested.push(...allCats);
      else if (clean === 'non_cosmetics' || clean === 'medication_supplies_paperwork' || clean === 'medication_and_supplies') {
        requested.push(...NON_COSMETICS_CATEGORIES);
      } else if (allCats.includes(clean)) {
        requested.push(clean);
      }
    });
  } else if (typeof rawCategories === 'string' && rawCategories.trim()) {
    const clean = rawCategories.trim().toLowerCase();
    if (clean === 'all') requested = [...allCats];
    else if (clean === 'non_cosmetics' || clean === 'medication_supplies_paperwork' || clean === 'medication_and_supplies') {
      requested = [...NON_COSMETICS_CATEGORIES];
    } else if (allCats.includes(clean)) {
      requested = [clean];
    } else {
      requested = [...allCats];
    }
  } else {
    requested = [...allCats];
  }

  requested = [...new Set(requested)];

  if (recipientScope) {
    const scopeRole = String(recipientScope.role || '').toLowerCase().trim();
    if (scopeRole === 'cosmetics_officer') {
      return requested.includes('cosmetics') ? ['cosmetics'] : [];
    }
    if (scopeRole === 'procurement_manager' || scopeRole === 'procurement_officer') {
      const allowedNonCosm = (Array.isArray(recipientScope.allowed_categories) && recipientScope.allowed_categories.length > 0)
        ? recipientScope.allowed_categories.map((x) => String(x).toLowerCase()).filter((c) => c !== 'cosmetics')
        : NON_COSMETICS_CATEGORIES;
      const effectiveAllowed = allowedNonCosm.length > 0 ? allowedNonCosm : NON_COSMETICS_CATEGORIES;
      const allowedSet = new Set(effectiveAllowed);
      return requested.filter((c) => c !== 'cosmetics' && allowedSet.has(c));
    }
    if (Array.isArray(recipientScope.allowed_categories) && recipientScope.allowed_categories.length > 0) {
      const allowedSet = new Set(recipientScope.allowed_categories.map((x) => String(x).toLowerCase()));
      requested = requested.filter((c) => allowedSet.has(c));
    }
  }

  return requested;
}

export function splitTextIntoSafeChunks(text, maxLen = 3500) {
  const str = String(text || '').trim();
  if (!str) return [];
  if (str.length <= maxLen) return [str];

  const lines = str.split('\n');
  const chunks = [];
  let current = '';

  for (const line of lines) {
    if (current && (current.length + line.length + 1) > maxLen) {
      chunks.push(current.trim());
      current = line;
    } else if (!current && line.length > maxLen) {
      for (let i = 0; i < line.length; i += maxLen) {
        chunks.push(line.slice(i, i + maxLen));
      }
      current = '';
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * استعلام وتجميع تقرير طلبات الفروع والنواقص بكافة الأبعاد (الفروع، التصنيفات، الحالات)
 */
export async function compileProcurementBranchOrdersReport(db, filters = {}, actorScope = null) {
  const params = [];
  const conditions = [`COALESCE(o.order_status, '') NOT IN ('cancelled', 'returned', 'all_returned')`];

  // 1. نطاق الفروع (تداخل الطلب مع صلاحية المستلم)
  let requestedBranchIds = [];
  if (Array.isArray(filters.branchIds) && filters.branchIds.length > 0 && !filters.branchIds.includes('all')) {
    requestedBranchIds = filters.branchIds.map(String).filter(Boolean);
  } else if (filters.branchId && filters.branchId !== 'all') {
    requestedBranchIds = [String(filters.branchId)];
  }

  const allowedBranches = Array.isArray(actorScope?.allowed_branches) && actorScope.allowed_branches.length > 0
    ? actorScope.allowed_branches.map(String)
    : null;

  let effectiveBranchIds = requestedBranchIds;
  if (allowedBranches) {
    effectiveBranchIds = requestedBranchIds.length > 0
      ? requestedBranchIds.filter((b) => allowedBranches.includes(b))
      : allowedBranches;
    if (effectiveBranchIds.length === 0) {
      conditions.push('1=0');
    }
  }

  const branchExpr = `(CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END)`;
  if (effectiveBranchIds.length > 0) {
    params.push(effectiveBranchIds);
    conditions.push(`${branchExpr} = ANY($${params.length})`);
  }

  // 2. نطاق التصنيفات الأربعة (مع فرض عزل التجميل عن المشتريات)
  const effectiveCategories = normalizeCategoryList(filters.categories || filters.category || filters.itemType, actorScope);
  if (effectiveCategories.length === 0) {
    conditions.push('1=0');
  } else if (effectiveCategories.length < 4) {
    params.push(effectiveCategories);
    conditions.push(`COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') = ANY($${params.length})`);
  }

  // 3. فلترة التواريخ ووقت القطع بتوقيت القاهرة شاملةً ليوم الانتهاء بالكامل
  if (filters.dateFrom) {
    params.push(String(filters.dateFrom).slice(0, 10));
    conditions.push(`(o.created_at AT TIME ZONE 'Africa/Cairo')::date >= $${params.length}::date`);
  }
  if (filters.dateTo) {
    params.push(String(filters.dateTo).slice(0, 10));
    conditions.push(`(o.created_at AT TIME ZONE 'Africa/Cairo')::date <= $${params.length}::date`);
  }
  if (filters.cutoffTime && String(filters.cutoffTime).includes(':')) {
    params.push(String(filters.cutoffTime).trim());
    conditions.push(`((o.created_at AT TIME ZONE 'Africa/Cairo')::time <= $${params.length}::time)`);
  }

  // 4. تطبيع الحالات المطلوبة وتطبيقها داخل SQL قبل LIMIT لمنع إسقاط السجلات الأقدم
  const requestedStatuses = Array.isArray(filters.statuses) && filters.statuses.length > 0
    ? new Set(filters.statuses.map(String))
    : (filters.status === 'pending'
      ? new Set(['pending'])
      : filters.status === 'in_preparation'
        ? new Set(['in_preparation'])
        : filters.status === 'available_by_procurement'
          ? new Set(['available_by_procurement'])
          : filters.status === 'unavailable_in_market'
            ? new Set(['unavailable_in_market'])
            : filters.status === 'delivered'
              ? new Set(['delivered'])
              : filters.status === 'all_statuses'
                ? new Set(['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'])
                : new Set(['pending', 'in_preparation']));

  const normalizedStatusSql = `(CASE
    WHEN LOWER(COALESCE(i.item_status, '')) IN ('cancelled', 'cancelled_by_customer') THEN 'cancelled'
    WHEN LOWER(COALESCE(i.item_status, '')) = 'returned' THEN 'returned'
    WHEN LOWER(COALESCE(i.item_status, '')) = 'delivered' THEN 'delivered'
    WHEN LOWER(COALESCE(i.item_status, '')) IN ('available', 'available_by_procurement') THEN 'available_by_procurement'
    WHEN LOWER(COALESCE(i.item_status, '')) = 'in_preparation' THEN 'in_preparation'
    WHEN COALESCE(i.pruned_from_bill, false) = true OR LOWER(COALESCE(i.item_status, '')) IN ('unavailable', 'unavailable_in_market') THEN 'unavailable_in_market'
    ELSE 'pending'
  END)`;

  if (requestedStatuses.size > 0 && requestedStatuses.size < 5) {
    params.push(Array.from(requestedStatuses));
    conditions.push(`${normalizedStatusSql} = ANY($${params.length})`);
  } else {
    conditions.push(`${normalizedStatusSql} NOT IN ('cancelled', 'returned')`);
  }

  const itemsQuery = `
    SELECT
      i.id as item_id,
      i.order_id,
      o.order_number,
      COALESCE(o.order_type, 'customer') as order_type,
      o.paid_amount,
      o.customer_notes,
      o.responsible_pharmacist,
      o.created_at as order_created_at,
      ${branchExpr} as effective_branch_id,
      CASE
        WHEN o.delivery_type = 'other_branch_pickup' THEN COALESCE(tb.name, o.delivery_target_branch, b.name, 'الفرع')
        ELSE COALESCE(b.name, 'الفرع')
      END as branch_name,
      i.medication_name,
      COALESCE(NULLIF(i.unit_type, ''), 'pack') as unit_type,
      COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') as item_type,
      COALESCE(i.quantity, 1) as quantity,
      COALESCE(i.original_quantity, i.quantity, 1) as original_quantity,
      COALESCE(i.unit_price, 0) as unit_price,
      i.item_status,
      COALESCE(i.pruned_from_bill, false) as pruned_from_bill,
      i.notes as item_notes,
      i.procurement_notes,
      i.procurement_replied_at,
      i.procurement_replied_by
    FROM public.outstock_order_items i
    JOIN public.outstock_orders o ON i.order_id = o.id
    LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
    LEFT JOIN public.outstock_branches tb ON o.delivery_target_branch_id = tb.id
    WHERE ${conditions.join(' AND ')}
    ORDER BY (CASE WHEN COALESCE(o.paid_amount, 0) > 0 THEN 0 ELSE 1 END) ASC, o.created_at DESC
    LIMIT 5000
  `;

  const itemsRes = await db.query(itemsQuery, params);
  const rawRows = itemsRes.rows || [];

  // مطابقة أفضل مورد وأعلى خصم (غير حساس لحالة الأحرف)
  const medNames = [...new Set(rawRows.map((r) => String(r.medication_name || '').trim().toLowerCase()).filter(Boolean))];
  const bestSuppliersMap = new Map();
  if (medNames.length > 0) {
    try {
      const suppRes = await db.query(`
        SELECT DISTINCT ON (LOWER(TRIM(itm.medication_name)))
          LOWER(TRIM(itm.medication_name)) as med_key,
          s.id as supplier_id,
          s.name as supplier_name,
          itm.discount_percent,
          itm.unit_price
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices inv ON itm.invoice_id = inv.id
        JOIN public.outstock_suppliers s ON inv.supplier_id = s.id
        WHERE LOWER(TRIM(itm.medication_name)) = ANY($1) AND itm.discount_percent > 0
        ORDER BY LOWER(TRIM(itm.medication_name)), itm.discount_percent DESC
      `, [medNames]);
      suppRes.rows.forEach((s) => {
        bestSuppliersMap.set(s.med_key, {
          supplierId: s.supplier_id,
          supplierName: s.supplier_name,
          discountPercent: Number(Number(s.discount_percent || 0).toFixed(2)),
          unitPrice: Number(Number(s.unit_price || 0).toFixed(2))
        });
      });
    } catch { /* non-fatal */ }
  }

  const itemsByStatus = {
    pending: [],
    in_preparation: [],
    available_by_procurement: [],
    unavailable_in_market: [],
    delivered: []
  };

  const allItems = [];
  rawRows.forEach((r) => {
    const normStatus = normalizeProcurementItemStatus(r.item_status, r.pruned_from_bill);
    if (!requestedStatuses.has(normStatus)) return;
    const notesJoined = `${r.customer_notes || ''} ${r.item_notes || ''}`;
    const itemObj = {
      itemId: r.item_id,
      orderId: r.order_id,
      orderNumber: r.order_number,
      orderType: r.order_type,
      hasPaidDeposit: Number(r.paid_amount || 0) > 0,
      urgencyLevel: notesJoined.includes('عاجل') ? 'urgent' : 'normal',
      branchId: r.effective_branch_id,
      branchName: r.branch_name || 'الفرع',
      responsiblePharmacist: r.responsible_pharmacist || 'الصيدلي المسؤول',
      medicationName: r.medication_name,
      unitType: r.unit_type,
      itemType: r.item_type,
      quantity: Number(r.quantity || 1),
      originalQuantity: Number(r.original_quantity || r.quantity || 1),
      unitPrice: Number(r.unit_price || 0),
      normalizedStatus: normStatus,
      rawStatus: r.item_status,
      pharmacistNotes: r.item_notes || r.customer_notes || '',
      procurementNotes: r.procurement_notes || '',
      repliedBy: r.procurement_replied_by || null,
      repliedAt: r.procurement_replied_at || null,
      createdAt: r.order_created_at,
      bestSupplierMatch: bestSuppliersMap.get(String(r.medication_name || '').trim().toLowerCase()) || null
    };
    itemsByStatus[normStatus].push(itemObj);
    allItems.push(itemObj);
  });

  // تجميع حسب الصنف والوحدة لأمر الشراء الموحد
  const aggMap = new Map();
  allItems.forEach((it) => {
    const key = `${String(it.medicationName || '').trim().toLowerCase()}__${it.unitType}__${it.itemType}`;
    if (!aggMap.has(key)) {
      aggMap.set(key, {
        medicationName: it.medicationName,
        unitType: it.unitType,
        itemType: it.itemType,
        totalQuantity: 0,
        weightedPriceSum: 0,
        weightedPriceQty: 0,
        branchQtyMap: new Map(),
        shortCodes: [],
        itemIds: [],
        bestSupplierMatch: it.bestSupplierMatch
      });
    }
    const g = aggMap.get(key);
    g.totalQuantity += it.quantity;
    if (it.unitPrice > 0 && it.quantity > 0) {
      g.weightedPriceSum += it.unitPrice * it.quantity;
      g.weightedPriceQty += it.quantity;
    }
    g.branchQtyMap.set(it.branchName, (g.branchQtyMap.get(it.branchName) || 0) + it.quantity);
    g.itemIds.push(it.itemId);
  });

  const aggregatedItems = Array.from(aggMap.values()).map((g) => ({
    medicationName: g.medicationName,
    unitType: g.unitType,
    itemType: g.itemType,
    totalQuantity: g.totalQuantity,
    avgUnitPrice: g.weightedPriceQty > 0 ? Number((g.weightedPriceSum / g.weightedPriceQty).toFixed(2)) : 0,
    branchesSummary: Array.from(g.branchQtyMap.entries()).map(([b, q]) => `${b} (${q})`).join(' | '),
    itemIds: g.itemIds,
    shortCodes: g.shortCodes,
    bestSupplierMatch: g.bestSupplierMatch
  }));

  // استعلام أدوية النواقص المسجلة (outstock_deficiencies) مطابق تماماً لشاشة النظام
  let deficiencies = [];
  if (filters.includeDeficiencies !== false) {
    const defParams = [];
    const resolvedDefItemTypeExpr = `COALESCE(NULLIF(LOWER(d.item_type), ''), NULLIF(LOWER(oi.item_type), ''), 'medication')`;
    const resolvedBranchNameExpr = `COALESCE(b.name, CASE WHEN d.branch_id = 'all' THEN 'كافة الفروع / الإدارة العامة' ELSE 'الفرع' END)`;
    const resolvedMedKeyExpr = `LOWER(TRIM(d.medication_name))`;
    const resolvedUnitExpr = `COALESCE(NULLIF(LOWER(d.unit_type), ''), 'pack')`;
    const defConds = [`d.status = 'market_shortage'`];
    if (effectiveBranchIds.length > 0) {
      defParams.push(effectiveBranchIds);
      defConds.push(`(d.branch_id = ANY($${defParams.length}) OR d.branch_id = 'all')`);
    }
    if (effectiveCategories.length === 0) {
      defConds.push('1=0');
    } else if (effectiveCategories.length < 4) {
      defParams.push(effectiveCategories);
      defConds.push(`${resolvedDefItemTypeExpr} = ANY($${defParams.length})`);
    }

    try {
      const defRes = await db.query(`
        SELECT
          d.branch_id,
          ${resolvedBranchNameExpr} as branch_name,
          MAX(TRIM(d.medication_name)) as medication_name,
          ${resolvedUnitExpr} as unit_type,
          ${resolvedDefItemTypeExpr} as item_type,
          SUM(COALESCE(d.requested_quantity, 1)) as total_requested_qty,
          COUNT(DISTINCT COALESCE(d.customer_id, d.id)) as waiting_customers_count,
          MAX(d.created_at) as latest_at
        FROM public.outstock_deficiencies d
        LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
        LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
        WHERE ${defConds.join(' AND ')}
        GROUP BY d.branch_id, ${resolvedBranchNameExpr}, ${resolvedMedKeyExpr}, ${resolvedUnitExpr}, ${resolvedDefItemTypeExpr}
        ORDER BY waiting_customers_count DESC, total_requested_qty DESC
        LIMIT 2000
      `, defParams);

      deficiencies = (defRes.rows || []).map((r) => ({
        branchId: r.branch_id,
        branchName: r.branch_name,
        medicationName: r.medication_name,
        unitType: r.unit_type,
        itemType: r.item_type,
        totalRequestedQty: Number(r.total_requested_qty || 1),
        waitingCustomersCount: Number(r.waiting_customers_count || 1),
        latestAt: r.latest_at
      }));
    } catch (e) {
      console.warn('[Procurement Deficiencies Query Warn]:', e.message);
    }
  }

  // أسماء النطاقات للعرض
  let branchScopeLabel = 'كافة الفروع';
  if (effectiveBranchIds.length > 0) {
    try {
      const bNamesRes = await db.query('SELECT name FROM public.outstock_branches WHERE id = ANY($1) ORDER BY name ASC', [effectiveBranchIds]);
      if (bNamesRes.rows.length > 0) {
        branchScopeLabel = bNamesRes.rows.map((x) => x.name).join('، ');
      }
    } catch { }
    if (branchScopeLabel === 'كافة الفروع') {
      const uniqueBranchNames = [...new Set(allItems.map((i) => i.branchName).filter(Boolean))];
      if (uniqueBranchNames.length > 0) branchScopeLabel = uniqueBranchNames.join('، ');
    }
  }

  const isAllNonCosm = effectiveCategories.length === 3 && NON_COSMETICS_CATEGORIES.every((c) => effectiveCategories.includes(c));
  const categoryScopeLabel = effectiveCategories.length === 4
    ? 'كافة التصنيفات'
    : (isAllNonCosm
      ? '💊🩺📄 كافة الأصناف (دواء + مستلزمات + ورقيات — بدون التجميل)'
      : (effectiveCategories.length === 0
        ? 'بدون تصنيفات مصرحة'
        : effectiveCategories.map((c) => PROCUREMENT_CATEGORY_LABELS[c] || c).join(' + ')));

  const deficienciesTotalQty = deficiencies.reduce((acc, d) => acc + Number(d.totalRequestedQty || 1), 0);
  const deficienciesWaitingCustomers = deficiencies.reduce((acc, d) => acc + Number(d.waitingCustomersCount || 1), 0);
  const isDeficienciesOnly = Boolean(filters.deficienciesOnly);

  return {
    branchScopeLabel,
    categoryScopeLabel,
    effectiveBranchIds,
    effectiveCategories,
    requestedStatuses: Array.from(requestedStatuses),
    summary: {
      totalItems: isDeficienciesOnly ? deficiencies.length : allItems.length,
      totalQuantity: isDeficienciesOnly ? deficienciesTotalQty : allItems.reduce((acc, i) => acc + i.quantity, 0),
      pendingCount: isDeficienciesOnly ? 0 : itemsByStatus.pending.length,
      inPreparationCount: isDeficienciesOnly ? 0 : itemsByStatus.in_preparation.length,
      availableCount: isDeficienciesOnly ? 0 : itemsByStatus.available_by_procurement.length,
      unavailableCount: isDeficienciesOnly ? deficiencies.length : itemsByStatus.unavailable_in_market.length,
      deliveredCount: isDeficienciesOnly ? 0 : itemsByStatus.delivered.length,
      deficienciesCount: deficiencies.length,
      deficienciesTotalQty,
      deficienciesWaitingCustomers,
      branchesCount: new Set((isDeficienciesOnly ? deficiencies : allItems).map((i) => i.branchId)).size
    },
    itemsByStatus,
    aggregatedItems,
    allItems,
    deficiencies
  };
}

/**
 * تنسيق رسائل الواتساب النصية المقطعة بأمان (مع دعم كل حالة على حدة + النواقص + الأكواد والرابط)
 */
export async function formatProcurementReportWhatsAppChunks(db, reportData, options = {}) {
  const tplCfg = db ? await getOutstockTemplatesConfigFromDb(db) : null;
  const now = new Date();
  const generatedAt = `${now.toLocaleDateString('ar-EG')} ${now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
  const shortCodeByItemId = options.shortCodeByItemId || {};
  const batchPortalUrl = options.batchPortalUrl || '';
  const batchCode = options.batchCode || 'B100';
  const splitByStatus = Boolean(options.splitByStatus);
  const includeIndividualBranchList = Boolean(options.includeIndividualBranchList);
  const individualOnly = Boolean(options.individualOnly);
  const messages = [];

  const getParts = (key) => (tplCfg?.templates?.[key]?.parts || {});

  const formatLine = (it, idx, parts = {}, includeOrderMeta = false) => {
    const unit = it.unitType === 'strip' ? 'شريط' : 'علبة';
    const sc = shortCodeByItemId[String(it.itemId)] || it.shortCode || `P${idx + 101}`;
    const codeTag = parts.showShortCode !== false ? `[\`${sc}\`] ` : '';
    const priorityTag = (parts.showPriority !== false && (it.hasPaidDeposit || it.urgencyLevel === 'urgent')) ? ' 🔴' : '';
    const suppTag = (parts.showSupplier !== false && it.bestSupplierMatch)
      ? ` | 🏷️ ${it.bestSupplierMatch.supplierName} (${it.bestSupplierMatch.discountPercent}%)`
      : '';
    const noteText = it.procurementNotes || it.pharmacistNotes || '';
    const noteTag = (parts.showNotes !== false && noteText)
      ? (it.procurementNotes ? ` — 💬 ${it.procurementNotes}` : ` — 📝 ${it.pharmacistNotes}`)
      : '';

    if (includeOrderMeta) {
      const metaSegments = [];
      if (parts.showOrderNumber !== false && it.orderNumber) metaSegments.push(`#${it.orderNumber}`);
      if (parts.showTimestamp !== false && it.createdAt) {
        const d = new Date(it.createdAt);
        if (!Number.isNaN(d.getTime())) {
          metaSegments.push(`⏰ ${d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`);
        }
      }
      if (parts.showPharmacist !== false && it.responsiblePharmacist) metaSegments.push(it.responsiblePharmacist);
      const metaStr = metaSegments.length > 0 ? ` — ${metaSegments.join(' | ')}` : '';
      return `  ${idx + 1}. ${codeTag}*${it.medicationName}* (${it.quantity} ${unit})${metaStr}${priorityTag}${suppTag}${noteTag}`;
    }

    return `${idx + 1}. ${codeTag}*${it.medicationName}* (${it.quantity} ${unit}) — ${it.branchName}${priorityTag}${suppTag}${noteTag}`;
  };

  const buildPortalBlock = (parts) => {
    if (parts?.showPortalLink === false || !batchPortalUrl) return '';
    return `🔗 *لوحة القرار السريع (تعديل كمية / سبب / كل الأصناف):*\n${batchPortalUrl}`;
  };

  const allItemsFallback = (Array.isArray(reportData.allItems) && reportData.allItems.length > 0)
    ? reportData.allItems
    : ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered']
      .flatMap((st) => reportData.itemsByStatus?.[st] || []);

  if (!individualOnly && !options.deficienciesOnly) {
    if (splitByStatus) {
      const sepParts = getParts('proc_status_separated_report');
      const statusOrder = ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'];
      for (const stKey of statusOrder) {
        const list = reportData.itemsByStatus?.[stKey] || [];
        if (list.length === 0) continue;
        const meta = PROCUREMENT_STATUS_LABELS[stKey];
        const block = list.map((it, idx) => formatLine(it, idx, sepParts, false)).join('\n');
        const rendered = renderOutstockTemplate('proc_status_separated_report', {
          status_badge: meta.badge,
          branch_scope: reportData.branchScopeLabel,
          items_count: String(list.length),
          items_block: block,
          portal_link_block: (stKey === 'pending' || stKey === 'in_preparation') ? buildPortalBlock(sepParts) : ''
        }, tplCfg) || `${meta.badge} (${list.length})\n${block}`;
        if (rendered) messages.push(...splitTextIntoSafeChunks(rendered, 3500));
      }
    } else if (!includeIndividualBranchList) {
      const hdrParts = getParts('proc_branch_orders_report_header');
      if (allItemsFallback.length > 0) {
        const block = allItemsFallback.map((it, idx) => formatLine(it, idx, hdrParts, false)).join('\n');
        const rendered = renderOutstockTemplate('proc_branch_orders_report_header', {
          batch_code: batchCode,
          branch_scope: reportData.branchScopeLabel,
          category_scope: reportData.categoryScopeLabel,
          items_count: String(allItemsFallback.length),
          items_block: block,
          portal_link_block: buildPortalBlock(hdrParts),
          generated_at: generatedAt
        }, tplCfg) || block;
        if (rendered) messages.push(...splitTextIntoSafeChunks(rendered, 3500));
      }
    }
  }

  // رسالة الأصناف المنفصلة للفروع (عدم التجميع حتى لو تكرر نفس الصنف بنفس الفرع)
  if (!options.deficienciesOnly && (includeIndividualBranchList || individualOnly) && allItemsFallback.length > 0) {
    const indParts = getParts('proc_individual_branch_items_report');
    const byBranch = new Map();
    const sorted = [...allItemsFallback].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    sorted.forEach((it) => {
      const bKey = it.branchName || 'الفرع';
      if (!byBranch.has(bKey)) byBranch.set(bKey, []);
      byBranch.get(bKey).push(it);
    });

    const branchBlocks = [];
    let runningIdx = 0;
    for (const [bName, bItems] of byBranch.entries()) {
      const lines = bItems.map((it) => {
        const line = formatLine(it, runningIdx, indParts, true);
        runningIdx++;
        return line;
      }).join('\n');
      branchBlocks.push(`🏥 *${bName} (${bItems.length} طلب منفصل):*\n${lines}`);
    }

    const renderedInd = renderOutstockTemplate('proc_individual_branch_items_report', {
      batch_code: batchCode,
      branch_scope: reportData.branchScopeLabel,
      category_scope: reportData.categoryScopeLabel,
      items_count: String(allItemsFallback.length),
      branches_count: String(byBranch.size),
      items_block: branchBlocks.join('\n\n'),
      portal_link_block: buildPortalBlock(indParts),
      generated_at: generatedAt
    }, tplCfg) || branchBlocks.join('\n\n');
    if (renderedInd) messages.push(...splitTextIntoSafeChunks(renderedInd, 3500));
  }

  // إضافة رسالة مستقلة بأدوية النواقص الحرجة / المتناقصة
  const deficiencies = reportData.deficiencies || [];
  if (deficiencies.length > 0 && (options.deficienciesOnly || options.includeDeficienciesMessage || splitByStatus || reportData.requestedStatuses?.includes('unavailable_in_market'))) {
    const defParts = getParts('proc_deficiencies_report');
    const defBlock = deficiencies.map((d, idx) => {
      const unit = d.unitType === 'strip' ? 'شريط' : 'علبة';
      const brTag = defParts.showBranchName !== false ? ` — ${d.branchName}` : '';
      const custTag = defParts.showWaitingCustomers !== false ? ` | 👥 ${d.waitingCustomersCount} عميل` : '';
      return `${idx + 1}. *${d.medicationName}* (${d.totalRequestedQty} ${unit})${brTag}${custTag}`;
    }).join('\n');
    const defRendered = renderOutstockTemplate('proc_deficiencies_report', {
      branch_scope: reportData.branchScopeLabel,
      deficiencies_count: String(deficiencies.length),
      deficiencies_block: defBlock,
      generated_at: generatedAt
    }, tplCfg) || defBlock;
    if (defRendered) messages.push(...splitTextIntoSafeChunks(defRendered, 3500));
  }

  if (messages.length === 0) {
    messages.push(
      options.deficienciesOnly
        ? `✅ لا توجد أصناف نواقص مسجلة حالياً ضمن النطاق (${reportData.branchScopeLabel} — ${reportData.categoryScopeLabel}).`
        : `✅ لا توجد بنود مطابقة للفلاتر المختارة حالياً (${reportData.branchScopeLabel} — ${reportData.categoryScopeLabel}).`
    );
  }

  return messages;
}

/**
 * إرسال رسالة أو ملف Excel إلى بوابة الواتساب مع استرجاع waMessageId
 */
export async function sendProcurementGatewayMessage({
  phone,
  jid = null,
  message = '',
  documentBase64 = null,
  documentMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  fileName = null,
  preferredSessions = ['procurement', 'hr_main']
}) {
  let cleanPhone = String(phone || '').replace(/\D/g, '');
  if (cleanPhone.startsWith('01') && cleanPhone.length === 11) cleanPhone = '2' + cleanPhone;
  if (!jid && cleanPhone.length < 10) {
    return { success: false, error: 'رقم هاتف غير صالح' };
  }

  const waUrls = [
    process.env.WHATSAPP_SERVER_URL,
    'http://hr-whatsapp-server:3100/send',
    'http://hr-whatsapp:3100/send',
    'http://127.0.0.1:3100/send'
  ].filter(Boolean);

  for (const sId of preferredSessions) {
    for (const url of waUrls) {
      try {
        const payload = {
          sessionId: sId,
          ...(jid ? { jid } : { phone: cleanPhone }),
          message: message || '',
          ...(documentBase64 ? { documentBase64, documentMimeType, fileName } : {})
        };
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15000)
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success) {
          return {
            success: true,
            sessionId: data.sessionId || sId,
            messageId: data.messageId || null,
            phone: data.phone || cleanPhone
          };
        }
      } catch { /* fallback next url/session */ }
    }
  }

  return { success: false, error: 'تعذر الوصول إلى خادم الواتساب أو الجلسة غير متصلة' };
}

export { buildProcurementReportExcelBuffer };
