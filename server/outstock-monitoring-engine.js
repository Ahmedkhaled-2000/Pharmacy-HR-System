/**
 * server/outstock-monitoring-engine.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك مراقبة نظام OutStock الشامل (Enterprise Monitoring, Executive PDF & Cron)
 * يجمع في استعلامات متوازية فائقة السرعة:
 * 1. التقارير المالية، التحصيل، المبيعات الضائعة، وأداء موظفي الفروع
 * 2. مصفوفة طلبات الفروع، التحويلات، والأرصدة المحتجزة بالصيدليات
 * 3. تقرير مدير المشتريات وكفاءة الفريق (KPIs & Business-Hours SLA)
 * 4. تفاصيل ردود المشتريات الكاملة (الموفر، المعدل، قيد التجهيز، العجز، الاستعلامات)
 * 5. طلبات العملاء النشطة والمتأخرة، محافظ العملاء، والمرتجعات
 * 6. نواقص الأدوية، العجز السوقي، والأصناف المعاد توفرها بانتظار العملاء
 * 7. الشكاوى المصعدة للمالك وفواتير وسدادات الموردين ومسحوبات الفروع
 * 8. توليد رسالة واتساب تنفيذية + ملف PDF احترافي متعدد الصفحات برسوم بيانية SVG
 * 9. شيطان جدولة آلية يومي/أسبوعي بأوقات مخصصة وأرقام مالك متعددة
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { getEgyptParts } from './egypt-time.js';
import falconSentinel from './error-sentinel.js';
import {
  getOutstockTemplatesConfigFromDb,
  renderOutstockTemplate,
  resolveOwnerWhatsappPhones
} from './outstock-whatsapp-templates.js';

const DEFAULT_SLA_BUCKETS = {
  fastMinutes: 15,
  standardMinutes: 45,
  lateMinutes: 120
};

const DEFAULT_SLA_WORKING_HOURS = {
  excludedDays: [5],
  workStartHour: 9,
  workStartMinute: 0,
  workEndHour: 18,
  workEndMinute: 0,
  useWorkingHoursOnly: true
};

export const DEFAULT_MONITORING_SECTIONS = {
  financial: true,
  branches: true,
  procurementKpi: true,
  procurementReplies: true,
  customerOrders: true,
  deficiencies: true,
  complaintsAndSuppliers: true
};

export const DEFAULT_MONITORING_CONFIG = {
  enabled: false,
  frequency: 'daily', // 'daily' | 'weekly' | 'custom_days'
  dispatchTime: '22:00', // HH:mm بتوقيت مصر
  scheduledDays: [0, 1, 2, 3, 4, 5, 6],
  reportRangeMode: 'today', // 'today' | 'yesterday' | 'last_7_days' | 'month_to_date'
  branchScope: 'all',
  attachPdf: true,
  recipientPhones: [], // [{ phone, label, active }]
  includedSections: { ...DEFAULT_MONITORING_SECTIONS },
  lastDispatchedDate: null,
  lastDispatchedAt: null,
  lastStatus: null
};

const inMemoryMonitoringDispatches = new Set();
let isDispatchingScheduledMonitoring = false;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0.00';
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtInt(n) {
  const num = Math.round(Number(n || 0));
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('en-US');
}

function formatSlaDurationServer(totalMinutes) {
  if (!totalMinutes || totalMinutes < 1) return 'أقل من دقيقة';
  const mins = Math.round(totalMinutes);
  if (mins < 60) return `${mins} دقيقة`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours} س و ${remMins} د` : `${hours} ساعة`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} يوم و ${remHours} س` : `${days} يوم`;
}

function toCairoPseudoDate(dateInput) {
  const parts = getEgyptParts(dateInput instanceof Date ? dateInput : new Date(dateInput));
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0));
}

/**
 * مطابقة 100% لمحرك SLA في الواجهة الأمامية بتوقيت القاهرة (Africa/Cairo)
 */
export function calculateNetBusinessMinutesServer(startDate, endDate, customConfig = {}) {
  const config = { ...DEFAULT_SLA_WORKING_HOURS, ...customConfig };
  const rawStart = new Date(startDate);
  const rawEnd = endDate ? new Date(endDate) : new Date();
  if (isNaN(rawStart.getTime()) || isNaN(rawEnd.getTime()) || rawStart >= rawEnd) return 0;

  if (!config.useWorkingHoursOnly) {
    return Math.max(1, Math.round((rawEnd.getTime() - rawStart.getTime()) / 60000));
  }

  const excludedDays = Array.isArray(config.excludedDays) ? config.excludedDays : [5];
  const startMinDay = (config.workStartHour ?? 9) * 60 + (config.workStartMinute ?? 0);
  const endMinDay = (config.workEndHour ?? 18) * 60 + (config.workEndMinute ?? 0);
  const isFullDay = endMinDay <= startMinDay;

  // تحويل الأوقات إلى إحداثيات القاهرة الثابتة (UTC representation of Africa/Cairo clock)
  let current = toCairoPseudoDate(rawStart);
  const end = toCairoPseudoDate(rawEnd);
  let totalNetMinutes = 0;
  let guard = 0;

  while (current < end && guard < 4000) {
    guard++;
    const dayOfWeek = current.getUTCDay();
    if (excludedDays.includes(dayOfWeek)) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
      continue;
    }

    if (isFullDay) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(0, 0, 0, 0);
      const stepEnd = nextDay < end ? nextDay : end;
      totalNetMinutes += Math.round((stepEnd.getTime() - current.getTime()) / 60000);
      current = stepEnd;
      continue;
    }

    const curMinDay = current.getUTCHours() * 60 + current.getUTCMinutes();
    if (curMinDay < startMinDay) {
      current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      if (current >= end) break;
    } else if (curMinDay >= endMinDay) {
      const nextDay = new Date(current);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      nextDay.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      current = nextDay < end ? nextDay : new Date(end);
    } else {
      const endOfToday = new Date(current);
      endOfToday.setUTCHours(config.workEndHour ?? 18, config.workEndMinute ?? 0, 0, 0);
      const stepEnd = endOfToday < end ? endOfToday : end;
      totalNetMinutes += Math.round((stepEnd.getTime() - current.getTime()) / 60000);
      current = stepEnd;
      if (current.getTime() === endOfToday.getTime()) {
        current.setUTCDate(current.getUTCDate() + 1);
        current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
      }
    }
  }
  return Math.max(1, totalNetMinutes);
}

function addDaysCairo(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function resolveDateRangeFromMode(mode = 'today', customFrom = null, customTo = null) {
  const today = getEgyptParts().date;
  if (mode === 'custom' && customFrom && customTo) {
    return { fromDate: String(customFrom).slice(0, 10), toDate: String(customTo).slice(0, 10), label: `من ${customFrom} إلى ${customTo}` };
  }
  if (mode === 'yesterday') {
    const yest = addDaysCairo(today, -1);
    return { fromDate: yest, toDate: yest, label: `أمس (${yest})` };
  }
  if (mode === 'last_7_days') {
    const start = addDaysCairo(today, -6);
    return { fromDate: start, toDate: today, label: `آخر 7 أيام (${start} ➔ ${today})` };
  }
  if (mode === 'month_to_date') {
    const first = `${today.slice(0, 7)}-01`;
    return { fromDate: first, toDate: today, label: `الشهر الحالي (${first} ➔ ${today})` };
  }
  return { fromDate: today, toDate: today, label: `اليوم (${today})` };
}

function normalizePhoneEgypt(raw) {
  let clean = String(raw || '').replace(/\D/g, '');
  if (!clean) return '';
  if (clean.startsWith('201') && clean.length === 12) return '0' + clean.slice(2);
  if (clean.startsWith('1') && clean.length === 10) return '0' + clean;
  return clean;
}

function toWaInternational(raw) {
  let clean = String(raw || '').replace(/\D/g, '');
  if (!clean) return '';
  if (clean.startsWith('01') && clean.length === 11) return '2' + clean;
  if (clean.startsWith('1') && clean.length === 10) return '20' + clean;
  return clean;
}

function timeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return 1320;
  const parts = timeStr.trim().split(':').map(Number);
  const h = isNaN(parts[0]) ? 22 : parts[0];
  const m = isNaN(parts[1]) ? 0 : parts[1];
  return h * 60 + m;
}

export async function ensureOutstockMonitoringSchema(db) {
  if (!db) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.outstock_monitoring_dispatches (
        id VARCHAR(80) PRIMARY KEY,
        dispatch_date VARCHAR(10) NOT NULL,
        period_from VARCHAR(10) NOT NULL,
        period_to VARCHAR(10) NOT NULL,
        branch_scope VARCHAR(80) NOT NULL DEFAULT 'all',
        dispatch_type VARCHAR(30) NOT NULL DEFAULT 'manual',
        status VARCHAR(30) NOT NULL DEFAULT 'success',
        recipient_phones JSONB NOT NULL DEFAULT '[]'::jsonb,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        attach_pdf BOOLEAN NOT NULL DEFAULT true,
        health_score INTEGER NOT NULL DEFAULT 100,
        summary_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
        results JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by VARCHAR(120) NULL,
        dispatched_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_mon_disp_date ON public.outstock_monitoring_dispatches (dispatch_date DESC, dispatched_at DESC);
      CREATE INDEX IF NOT EXISTS idx_outstock_mon_disp_type ON public.outstock_monitoring_dispatches (dispatch_type, dispatch_date);
    `);
  } catch (err) {
    console.warn('[OutStock Monitoring Schema Warn]:', err.message);
  }
}

export function normalizeMonitoringConfig(raw = {}, fallbackOwnerPhones = []) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const list = [];
  const seen = new Set();

  const pushRecipient = (entry, idx) => {
    const phoneRaw = typeof entry === 'string' ? entry : entry?.phone;
    const phone = normalizePhoneEgypt(phoneRaw);
    if (!phone || phone.length < 10 || seen.has(phone)) return;
    seen.add(phone);
    list.push({
      phone,
      label: (typeof entry === 'object' && entry?.label) ? String(entry.label).trim() : (idx === 0 ? 'المالك الرئيسي' : `مالك / مشرف #${list.length + 1}`),
      active: typeof entry === 'object' ? entry?.active !== false : true
    });
  };

  if (Array.isArray(safe.recipientPhones)) {
    safe.recipientPhones.forEach(pushRecipient);
  }
  if (list.length === 0 && Array.isArray(fallbackOwnerPhones)) {
    fallbackOwnerPhones.forEach(pushRecipient);
  }

  const schedDays = Array.isArray(safe.scheduledDays)
    ? safe.scheduledDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [0, 1, 2, 3, 4, 5, 6];

  return {
    ...DEFAULT_MONITORING_CONFIG,
    ...safe,
    enabled: Boolean(safe.enabled),
    frequency: ['daily', 'weekly', 'custom_days'].includes(safe.frequency) ? safe.frequency : 'daily',
    dispatchTime: /^\d{2}:\d{2}$/.test(String(safe.dispatchTime || '')) ? String(safe.dispatchTime) : '22:00',
    scheduledDays: schedDays.length > 0 ? schedDays : [0, 1, 2, 3, 4, 5, 6],
    reportRangeMode: ['today', 'yesterday', 'last_7_days', 'month_to_date'].includes(safe.reportRangeMode) ? safe.reportRangeMode : 'today',
    branchScope: safe.branchScope ? String(safe.branchScope) : 'all',
    attachPdf: safe.attachPdf !== false,
    recipientPhones: list,
    includedSections: {
      ...DEFAULT_MONITORING_SECTIONS,
      ...(safe.includedSections && typeof safe.includedSections === 'object' ? safe.includedSections : {})
    }
  };
}

export async function getOutstockMonitoringConfig(db, getSettingsFromStorage = null) {
  const fallbackOwners = await resolveOwnerWhatsappPhones(db, getSettingsFromStorage).catch(() => []);
  if (!db) return normalizeMonitoringConfig({}, fallbackOwners);
  try {
    const res = await db.query(
      "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'outstock_monitoring_config' LIMIT 1"
    );
    const raw = res.rows[0]?.setting_value || {};
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizeMonitoringConfig(parsed, fallbackOwners);
  } catch {
    return normalizeMonitoringConfig({}, fallbackOwners);
  }
}

export async function saveOutstockMonitoringConfig(db, incoming, updatedBy = 'owner') {
  const current = await getOutstockMonitoringConfig(db);
  const merged = normalizeMonitoringConfig({
    ...current,
    ...(incoming && typeof incoming === 'object' ? incoming : {}),
    updatedBy,
    updatedAt: new Date().toISOString()
  });

  if (db) {
    await db.query(`
      INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
      VALUES ('outstock_monitoring_config', $1::jsonb, CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO UPDATE SET
        setting_value = EXCLUDED.setting_value,
        updated_at = CURRENT_TIMESTAMP
    `, [JSON.stringify(merged)]);
  }
  return merged;
}

/**
 * المحرك الشامل لتجميع كافة بيانات وتقارير نظام OutStock
 */
export async function compileOutstockMonitoringReport(db, {
  fromDate = null,
  toDate = null,
  rangeMode = 'today',
  branchId = 'all',
  orderType = 'all',
  includedSections = DEFAULT_MONITORING_SECTIONS,
  getSettingsFromStorage = null
} = {}) {
  const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').toLowerCase())
    ? String(orderType || 'all').toLowerCase()
    : 'all';
  const orderTypeSqlCondO = cleanOrderType === 'branch'
    ? ` AND o.order_type = 'branch'`
    : cleanOrderType === 'customer'
      ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
      : '';
  const resolvedRange = resolveDateRangeFromMode(
    (fromDate && toDate) ? 'custom' : rangeMode,
    fromDate,
    toDate
  );
  const effectiveFrom = resolvedRange.fromDate;
  const effectiveTo = resolvedRange.toDate;
  const effectiveBranch = branchId && branchId !== 'all' ? String(branchId) : null;

  // حساب الفترة المقابلة السابقة للمقارنة (Delta Comparison)
  const daySpan = Math.max(
    1,
    Math.round((new Date(effectiveTo).getTime() - new Date(effectiveFrom).getTime()) / 86400000) + 1
  );
  const prevTo = addDaysCairo(effectiveFrom, -1);
  const prevFrom = addDaysCairo(prevTo, -(daySpan - 1));

  // جلب الإعدادات العامة (الشعار، SLA، ساعات العمل)
  let generalSettings = {};
  let orgName = 'مجموعة الصيدليات — نظام OutStock';
  try {
    const genRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings' LIMIT 1");
    generalSettings = genRes.rows[0]?.setting_value || {};
    if (generalSettings.pharmacyName) orgName = generalSettings.pharmacyName;
  } catch { }

  if (typeof getSettingsFromStorage === 'function') {
    try {
      const hrState = await getSettingsFromStorage('pharmacy-tracker-data');
      const org = hrState?.orgSettings || {};
      if (!generalSettings.pharmacyName && (org.pharmacyName || org.companyName)) {
        orgName = org.pharmacyName || org.companyName;
      }
      if (!generalSettings.pharmacyLogo && !generalSettings.logoUrl && (org.logoUrl || org.logo)) {
        generalSettings.pharmacyLogo = org.logoUrl || org.logo;
      }
    } catch { }
  }

  const slaBuckets = { ...DEFAULT_SLA_BUCKETS, ...(generalSettings.speedSlaBuckets || {}) };
  const slaWorkingHours = { ...DEFAULT_SLA_WORKING_HOURS, ...(generalSettings.procurementSlaWorkingHours || generalSettings.procurement_sla_working_hours || {}) };

  const branchClauseO = effectiveBranch ? ' AND o.branch_id = $3 ' : '';
  const branchClauseS = effectiveBranch ? ' AND s.branch_id = $3 ' : '';
  const branchClauseC = effectiveBranch ? ' AND c.branch_id = $3 ' : '';
  const branchClauseD = effectiveBranch ? ' AND d.branch_id = $3 ' : '';
  const branchClauseR = effectiveBranch ? ' AND r.branch_id = $3 ' : '';
  const branchClauseRet = effectiveBranch ? ' AND ret.branch_id = $3 ' : '';
  const branchClauseW = effectiveBranch ? ' AND w.branch_id = $3 ' : '';
  const params = effectiveBranch ? [effectiveFrom, effectiveTo, effectiveBranch] : [effectiveFrom, effectiveTo];
  const prevParams = effectiveBranch ? [prevFrom, prevTo, effectiveBranch] : [prevFrom, prevTo];

  const [
    ordersRes,
    prevOrdersRes,
    salesRes,
    branchMatrixRes,
    itemsPeriodRes,
    allPendingItemsRes,
    inquiriesRes,
    deficienciesActiveRes,
    deficienciesPeriodRes,
    topLostMedsRes,
    complaintsRes,
    returnsRes,
    walletSummaryRes,
    suppliersSummaryRes,
    receiptsSummaryRes,
    withdrawalsSummaryRes,
    stuckOrdersRes,
    overdueOrdersRes,
    employeeSalesRes,
    marginAlertsRes,
    selectedBranchRes
  ] = await Promise.all([
    // 1. ملخص الطلبات في الفترة
    db.query(`
      SELECT
        COUNT(o.id) as total_orders,
        COUNT(o.id) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered')) as delivered_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'pending_procurement') as pending_procurement_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'partially_restocked') as partially_restocked_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'ready_for_pickup') as ready_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'partially_delivered') as partially_delivered_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'cancelled') as cancelled_orders,
        COUNT(o.id) FILTER (WHERE o.order_status IN ('returned', 'all_returned')) as returned_orders,
        COUNT(o.id) FILTER (WHERE o.order_type = 'branch') as branch_stock_orders,
        COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch') as customer_orders,
        (SELECT COUNT(i_c.id)::int FROM public.outstock_order_items i_c JOIN public.outstock_orders o_c ON i_c.order_id = o_c.id WHERE COALESCE(o_c.order_type, 'customer') <> 'branch' AND i_c.item_status <> 'cancelled_by_customer' AND (o_c.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date ${effectiveBranch ? ' AND o_c.branch_id = $3 ' : ''}) as customer_items_count,
        (SELECT COUNT(i_b.id)::int FROM public.outstock_order_items i_b JOIN public.outstock_orders o_b ON i_b.order_id = o_b.id WHERE o_b.order_type = 'branch' AND i_b.item_status <> 'cancelled_by_customer' AND (o_b.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date ${effectiveBranch ? ' AND o_b.branch_id = $3 ' : ''}) as branch_items_count,
        COUNT(o.id) FILTER (WHERE o.delivery_type = 'other_branch_pickup') as transferred_orders,
        COALESCE(SUM(o.net_amount) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as delivered_sales,
        COALESCE(SUM(COALESCE(o.discount_value, GREATEST(0, COALESCE(o.total_amount, 0) - COALESCE(o.net_amount, 0)))) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as delivered_discounts,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status NOT IN ('cancelled', 'returned', 'all_returned') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as total_deposits,
        COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'partially_restocked', 'ready_for_pickup', 'partially_delivered') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as pending_receivables,
        COALESCE((
          SELECT SUM(i_lost.total_price)
          FROM public.outstock_order_items i_lost
          JOIN public.outstock_orders o_lost ON i_lost.order_id = o_lost.id
          WHERE (i_lost.item_status IN ('unavailable', 'unavailable_in_market') OR o_lost.order_status = 'cancelled')
            AND (i_lost.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
            ${effectiveBranch ? ' AND o_lost.branch_id = $3 ' : ''}
        ), 0) as exact_lost_revenue_total
      FROM public.outstock_orders o
      WHERE (o.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      ${branchClauseO} ${orderTypeSqlCondO}
    `, params).catch(() => ({ rows: [{}] })),

    // 2. مقارنة الفترة السابقة (Delta)
    db.query(`
      SELECT
        COUNT(o.id) as total_orders,
        COALESCE(SUM(o.net_amount) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as delivered_sales,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status NOT IN ('cancelled', 'returned', 'all_returned') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0) as total_deposits
      FROM public.outstock_orders o
      WHERE (o.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      ${branchClauseO} ${orderTypeSqlCondO}
    `, prevParams).catch(() => ({ rows: [{}] })),

    // 3. مبيعات وتحصيلات الفروع الفعلية
    db.query(`
      SELECT
        COUNT(s.id) as receipts_count,
        COALESCE(SUM(s.net_collected_now), 0) as collected_now_total,
        COALESCE(SUM(s.advance_deposit), 0) as advance_used_total
      FROM public.outstock_branch_sales s
      WHERE (s.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      ${branchClauseS}
    `, params).catch(() => ({ rows: [{}] })),

    // 4. مصفوفة الفروع (Orders + Stock)
    db.query(`
      SELECT
        b.id,
        b.name,
        b.phone,
        COUNT(DISTINCT o.id) as total_orders,
        COUNT(DISTINCT o.id) FILTER (WHERE o.order_status = 'delivered') as delivered_orders,
        COUNT(DISTINCT o.id) FILTER (WHERE o.order_status IN ('pending_procurement', 'partially_restocked')) as pending_orders,
        COUNT(DISTINCT o.id) FILTER (WHERE o.order_status = 'ready_for_pickup') as ready_orders,
        COUNT(DISTINCT o.id) FILTER (WHERE o.delivery_type = 'other_branch_pickup') as transferred_orders,
        COALESCE(SUM(o.net_amount) FILTER (WHERE o.order_status = 'delivered'), 0) as delivered_sales,
        COALESCE(SUM(o.paid_amount) FILTER (WHERE o.order_status NOT IN ('cancelled', 'returned')), 0) as deposits_collected,
        COALESCE(SUM(o.remaining_amount) FILTER (WHERE o.order_status IN ('pending_procurement', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')), 0) as remaining_amount,
        COALESCE((SELECT SUM(bs.available_quantity) FROM public.outstock_branch_stock bs WHERE bs.branch_id = b.id), 0) as staging_stock_qty
      FROM public.outstock_branches b
      LEFT JOIN public.outstock_orders o
        ON b.id = o.branch_id
        AND (o.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      ${effectiveBranch ? 'WHERE b.id = $3' : ''}
      GROUP BY b.id, b.name, b.phone
      ORDER BY total_orders DESC, delivered_sales DESC
    `, params).catch(() => ({ rows: [] })),

    // 5. كافة بنود الأصناف المحدثة أو المنشأة في الفترة (لتحليل المشتريات و SLA وردود المشتريات)
    db.query(`
      SELECT
        i.id, i.order_id, i.medication_name, i.unit_type, i.quantity,
        COALESCE(i.original_quantity, i.quantity) as original_quantity,
        i.unit_price, i.total_price, i.item_status, i.item_type,
        i.procurement_modified_qty, i.procurement_notes, i.suggested_substitutes,
        i.procurement_replied_by, i.procurement_replied_at,
        COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) as sent_at,
        i.created_at, i.updated_at,
        o.order_number, o.order_type, o.branch_id,
        COALESCE(b.name, o.branch_id) as branch_name
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
      WHERE (
        (i.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
        OR (i.procurement_replied_at IS NOT NULL AND (i.procurement_replied_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date)
      )
      ${branchClauseO} ${orderTypeSqlCondO}
      ORDER BY COALESCE(i.procurement_replied_at, i.created_at) DESC
      LIMIT 800
    `, params).catch(() => ({ rows: [] })),

    // 6. جميع البنود المعلقة حالياً في النظام (لمراقبة الاختناقات الحية بغض النظر عن تاريخ الإنشاء)
    db.query(`
      SELECT
        i.id, i.order_id, i.medication_name, i.quantity, i.unit_type, i.item_type,
        COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) as sent_at,
        o.order_number, o.branch_id, COALESCE(b.name, o.branch_id) as branch_name
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
      WHERE i.item_status IN ('pending', 'in_preparation')
        AND COALESCE(i.pruned_from_bill, false) = false
        AND o.order_status NOT IN ('delivered', 'cancelled', 'returned')
        ${effectiveBranch ? ' AND o.branch_id = $1 ' : ''}
      ORDER BY sent_at ASC
      LIMIT 300
    `, effectiveBranch ? [effectiveBranch] : []).catch(() => ({ rows: [] })),

    // 7. استعلامات وتصحيح الأصناف في الفترة + المعلق
    db.query(`
      SELECT
        r.*, COALESCE(b.name, r.branch_id) as branch_name
      FROM public.outstock_medication_requests r
      LEFT JOIN public.outstock_branches b ON r.branch_id = b.id
      WHERE (
        (r.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
        OR (r.replied_at IS NOT NULL AND (r.replied_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date)
        OR r.status = 'pending'
      )
      ${branchClauseR}
      ORDER BY r.created_at DESC
      LIMIT 150
    `, params).catch(() => ({ rows: [] })),

    // 8. نواقص الأدوية النشطة والمعاد توفرها حالياً
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE d.status = 'market_shortage') as active_shortages,
        COUNT(*) FILTER (WHERE d.status = 'market_shortage' AND COALESCE(d.item_type, 'medication') = 'medication') as med_shortages,
        COUNT(*) FILTER (WHERE d.status = 'market_shortage' AND d.item_type = 'cosmetics') as cosm_shortages,
        COUNT(*) FILTER (WHERE d.status = 'market_shortage' AND d.item_type IN ('medical_supplies', 'paperwork')) as supplies_shortages,
        COUNT(*) FILTER (WHERE d.status = 'restocked_available') as restocked_waiting_contact,
        COUNT(*) FILTER (WHERE d.status = 'contacted') as restocked_contacted
      FROM public.outstock_deficiencies d
      WHERE 1=1 ${effectiveBranch ? ' AND d.branch_id = $1 ' : ''}
    `, effectiveBranch ? [effectiveBranch] : []).catch(() => ({ rows: [{}] })),

    // 9. حركة النواقص في الفترة + قائمة العجز النشط
    db.query(`
      SELECT
        d.id, d.branch_id, COALESCE(b.name, d.branch_id) as branch_name,
        d.medication_name, d.unit_type, d.requested_quantity, d.status, d.item_type,
        d.restocked_at, d.contacted_customer_at, d.created_at,
        c.full_name as customer_name, c.whatsapp_phone as customer_phone
      FROM public.outstock_deficiencies d
      LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
      LEFT JOIN public.outstock_customers c ON d.customer_id = c.id
      WHERE (
        d.status IN ('market_shortage', 'restocked_available')
        OR (d.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      )
      ${branchClauseD}
      ORDER BY d.created_at DESC
      LIMIT 120
    `, params).catch(() => ({ rows: [] })),

    // 10. أعلى 10 أصناف نزيفاً للإيرادات بسبب العجز (تشمل unavailable و unavailable_in_market)
    db.query(`
      SELECT
        i.medication_name,
        SUM(i.quantity) as total_lost_qty,
        COALESCE(SUM(i.total_price), 0) as total_lost_amount,
        COUNT(DISTINCT o.branch_id) as branches_count,
        COUNT(DISTINCT o.id) as orders_count
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE (i.item_status IN ('unavailable', 'unavailable_in_market') OR o.order_status = 'cancelled')
        AND (i.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
        ${branchClauseO}
      GROUP BY i.medication_name
      ORDER BY total_lost_amount DESC, total_lost_qty DESC
      LIMIT 10
    `, params).catch(() => ({ rows: [] })),

    // 11. شكاوى الفروع المصعدة
    db.query(`
      SELECT
        c.*, COALESCE(b.name, c.branch_name, c.branch_id) as resolved_branch_name
      FROM public.outstock_order_complaints c
      LEFT JOIN public.outstock_branches b ON c.branch_id = b.id
      WHERE (
        c.status <> 'resolved'
        OR (c.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      )
      ${branchClauseC}
      ORDER BY c.created_at DESC
      LIMIT 80
    `, params).catch(() => ({ rows: [] })),

    // 12. مرتجعات العملاء
    db.query(`
      SELECT
        ret.*, COALESCE(b.name, ret.branch_name, ret.branch_id) as resolved_branch_name
      FROM public.outstock_order_returns ret
      LEFT JOIN public.outstock_branches b ON ret.branch_id = b.id
      WHERE (
        ret.status = 'pending_procurement'
        OR (ret.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      )
      ${branchClauseRet}
      ORDER BY ret.created_at DESC
      LIMIT 80
    `, params).catch(() => ({ rows: [] })),

    // 13. ملخص محافظ العملاء
    db.query(`
      SELECT
        (SELECT COALESCE(SUM(wallet_balance), 0) FROM public.outstock_customers WHERE wallet_balance > 0) as total_wallet_liability,
        (SELECT COUNT(*) FROM public.outstock_customers WHERE wallet_balance > 0) as customers_with_balance,
        COALESCE(SUM(wt.amount) FILTER (WHERE wt.transaction_type IN ('deposit', 'refund_to_wallet')), 0) as period_deposits,
        COALESCE(SUM(wt.amount) FILTER (WHERE wt.transaction_type IN ('withdraw', 'withdrawal', 'charge')), 0) as period_withdrawals,
        COUNT(wt.id) as period_tx_count
      FROM public.outstock_customer_wallet_transactions wt
      WHERE (wt.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
      ${effectiveBranch ? ' AND wt.branch_id = $3 ' : ''}
    `, params).catch(() => ({ rows: [{}] })),

    // 14. فواتير وسدادات الموردين
    db.query(`
      SELECT
        (SELECT COUNT(*) FROM public.outstock_supplier_invoices WHERE invoice_date BETWEEN $1::date AND $2::date) as invoices_count,
        (SELECT COALESCE(SUM(net_total_amount), 0) FROM public.outstock_supplier_invoices WHERE invoice_date BETWEEN $1::date AND $2::date) as invoices_total,
        (SELECT COALESCE(SUM(discount_amount), 0) FROM public.outstock_supplier_invoices WHERE invoice_date BETWEEN $1::date AND $2::date) as invoices_discounts,
        (SELECT COALESCE(SUM(remaining_amount), 0) FROM public.outstock_supplier_invoices WHERE payment_status <> 'paid') as total_open_payables,
        (SELECT COUNT(*) FROM public.outstock_supplier_payments WHERE payment_date BETWEEN $1::date AND $2::date) as payments_count,
        (SELECT COALESCE(SUM(payment_amount), 0) FROM public.outstock_supplier_payments WHERE payment_date BETWEEN $1::date AND $2::date) as payments_total
    `, [effectiveFrom, effectiveTo]).catch(() => ({ rows: [{}] })),

    // 15. استلامات الطلبيات من الموردين
    db.query(`
      SELECT
        COUNT(*) as receipts_count,
        COALESCE(SUM(items_count), 0) as total_items,
        COALESCE(SUM(total_quantity), 0) as total_qty
      FROM public.outstock_order_receipts
      WHERE receipt_date BETWEEN $1::date AND $2::date
    `, [effectiveFrom, effectiveTo]).catch(() => ({ rows: [{}] })),

    // 16. مسحوبات الفروع
    db.query(`
      SELECT
        COUNT(w.id) as withdrawals_count,
        COALESCE(SUM(w.amount), 0) as withdrawals_total
      FROM public.outstock_branch_withdrawals w
      WHERE w.withdrawal_date BETWEEN $1::date AND $2::date
      ${branchClauseW}
    `, params).catch(() => ({ rows: [{}] })),

    // 17. رادار الطلبات الجاهزة للاستلام المتوقفة (> 48 ساعة دون تسليم أو إخطار)
    db.query(`
      SELECT
        o.id, o.order_number, o.branch_id, COALESCE(b.name, o.branch_id) as branch_name,
        o.net_amount, o.paid_amount, o.remaining_amount, o.whatsapp_notified_at,
        o.procurement_replied_at, o.created_at,
        COALESCE(c.full_name, 'عميل الصيدلية') as customer_name,
        c.whatsapp_phone as customer_phone
      FROM public.outstock_orders o
      LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
      LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
      WHERE o.order_status = 'ready_for_pickup'
        AND COALESCE(o.procurement_replied_at, o.updated_at, o.created_at) < NOW() - INTERVAL '48 hours'
        ${effectiveBranch ? ' AND o.branch_id = $1 ' : ''}
      ORDER BY COALESCE(o.procurement_replied_at, o.created_at) ASC
      LIMIT 25
    `, effectiveBranch ? [effectiveBranch] : []).catch(() => ({ rows: [] })),

    // 18. طلبات العملاء المتجاوزة لموعد التسليم المتوقع
    db.query(`
      SELECT
        o.id, o.order_number, o.branch_id, COALESCE(b.name, o.branch_id) as branch_name,
        o.expected_pickup_date, o.order_status, o.remaining_amount,
        COALESCE(c.full_name, 'عميل الصيدلية') as customer_name,
        c.whatsapp_phone as customer_phone
      FROM public.outstock_orders o
      LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
      LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
      WHERE o.expected_pickup_date IS NOT NULL
        AND o.expected_pickup_date < (NOW() AT TIME ZONE 'Africa/Cairo')::date
        AND o.order_status NOT IN ('delivered', 'cancelled', 'returned')
        ${effectiveBranch ? ' AND o.branch_id = $1 ' : ''}
      ORDER BY o.expected_pickup_date ASC
      LIMIT 25
    `, effectiveBranch ? [effectiveBranch] : []).catch(() => ({ rows: [] })),

    // 19. مبيعات وحجوزات موظفي الفروع (Top Pharmacists)
    db.query(`
      SELECT
        COALESCE(NULLIF(TRIM(o.delivered_by_name), ''), NULLIF(TRIM(o.order_receiver_name), ''), NULLIF(TRIM(o.responsible_pharmacist), ''), 'صيدلي الفرع') as emp_name,
        COALESCE(NULLIF(TRIM(o.delivered_by_code), ''), NULLIF(TRIM(o.order_receiver_code), ''), '—') as emp_code,
        COUNT(o.id) as total_orders,
        COUNT(o.id) FILTER (WHERE o.order_status = 'delivered') as delivered_orders,
        COALESCE(SUM(o.net_amount) FILTER (WHERE o.order_status = 'delivered'), 0) as delivered_sales
      FROM public.outstock_orders o
      WHERE (o.created_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN $1::date AND $2::date
        ${branchClauseO}
      GROUP BY 1, 2
      ORDER BY delivered_sales DESC, total_orders DESC
      LIMIT 12
    `, params).catch(() => ({ rows: [] })),

    // 20. كاشف هامش الربح في فواتير الموردين (Margin Guard)
    db.query(`
      SELECT
        itm.medication_name, itm.unit_price as buy_price, itm.public_price, itm.discount_percent,
        s.name as supplier_name, inv.invoice_number
      FROM public.outstock_supplier_invoice_items itm
      JOIN public.outstock_supplier_invoices inv ON itm.invoice_id = inv.id
      JOIN public.outstock_suppliers s ON inv.supplier_id = s.id
      WHERE inv.invoice_date BETWEEN $1::date AND $2::date
        AND itm.public_price IS NOT NULL AND itm.public_price > 0
        AND itm.unit_price >= (itm.public_price * 0.92)
      ORDER BY (itm.unit_price / NULLIF(itm.public_price, 0)) DESC
      LIMIT 10
    `, [effectiveFrom, effectiveTo]).catch(() => ({ rows: [] })),

    effectiveBranch
      ? db.query('SELECT id, name FROM public.outstock_branches WHERE id = $1 LIMIT 1', [effectiveBranch]).catch(() => ({ rows: [] }))
      : Promise.resolve({ rows: [] })
  ]);

  const ord = ordersRes.rows[0] || {};
  const prevOrd = prevOrdersRes.rows[0] || {};
  const sales = salesRes.rows[0] || {};
  const branches = branchMatrixRes.rows || [];
  const periodItems = itemsPeriodRes.rows || [];
  const allPendingItems = allPendingItemsRes.rows || [];
  const inquiries = inquiriesRes.rows || [];
  const defSummary = deficienciesActiveRes.rows[0] || {};
  const defList = deficienciesPeriodRes.rows || [];
  const topLostMeds = topLostMedsRes.rows || [];
  const complaints = complaintsRes.rows || [];
  const returns = returnsRes.rows || [];
  const wallet = walletSummaryRes.rows[0] || {};
  const supp = suppliersSummaryRes.rows[0] || {};
  const receipts = receiptsSummaryRes.rows[0] || {};
  const withdrawals = withdrawalsSummaryRes.rows[0] || {};
  const stuckOrders = stuckOrdersRes.rows || [];
  const overdueOrders = overdueOrdersRes.rows || [];
  const employeeSales = employeeSalesRes.rows || [];
  const marginAlerts = marginAlertsRes.rows || [];

  // حساب إجمالي المبيعات الضائعة خلال الفترة بالكامل بدون حد الـ 10 أصناف
  const lostRevenueTotal = Number(ord.exact_lost_revenue_total ?? topLostMeds.reduce((acc, r) => acc + Number(r.total_lost_amount || 0), 0));
  const deliveredSales = Number(ord.delivered_sales || 0);
  const pendingReceivables = Number(ord.pending_receivables || 0);
  const totalDeposits = Number(ord.total_deposits || 0);
  const collectionRate = (deliveredSales + pendingReceivables) > 0
    ? Number(((deliveredSales / (deliveredSales + pendingReceivables)) * 100).toFixed(1))
    : 100;

  // حساب نسب التغيير عن الفترة السابقة
  const prevSales = Number(prevOrd.delivered_sales || 0);
  const prevOrderCount = Number(prevOrd.total_orders || 0);
  const salesDeltaPct = prevSales > 0 ? Number((((deliveredSales - prevSales) / prevSales) * 100).toFixed(1)) : null;
  const ordersDeltaPct = prevOrderCount > 0 ? Number((((Number(ord.total_orders || 0) - prevOrderCount) / prevOrderCount) * 100).toFixed(1)) : null;

  // تحليل أداء المشتريات و SLA الفريق
  const procStats = {
    totalHandled: 0,
    suppliedCount: 0,
    modifiedCount: 0,
    inPreparationCount: 0,
    unavailableCount: 0,
    pendingCount: 0,
    fulfillmentRate: 100,
    avgResponseMinutes: 0,
    avgResponseFormatted: '—',
    slaBucketsCount: { fast: 0, standard: 0, late: 0, critical: 0 },
    teamKpis: [],
    repliedItemsDetails: [],
    criticalDelayedItems: []
  };

  const officerMap = new Map();
  let totalResponseMins = 0;
  let repliedCountForSla = 0;

  for (const it of periodItems) {
    const st = String(it.item_status || '').toLowerCase();
    const isSupplied = st === 'available_by_procurement' || st === 'available' || st === 'delivered';
    const isModified = Boolean(it.procurement_modified_qty) && isSupplied;
    const isUnavail = st === 'unavailable_in_market' || st === 'unavailable';
    const isPrep = st === 'in_preparation';
    const isReplied = Boolean(it.procurement_replied_at || isSupplied || isUnavail || isPrep);

    procStats.totalHandled++;
    if (isModified) procStats.modifiedCount++;
    else if (isSupplied) procStats.suppliedCount++;
    else if (isUnavail) procStats.unavailableCount++;
    else if (isPrep) procStats.inPreparationCount++;
    else procStats.pendingCount++;

    if (isReplied) {
      const endRef = it.procurement_replied_at || it.updated_at || new Date();
      const mins = calculateNetBusinessMinutesServer(it.sent_at || it.created_at, endRef, slaWorkingHours);
      if (mins > 0) {
        totalResponseMins += mins;
        repliedCountForSla++;
        if (mins <= slaBuckets.fastMinutes) procStats.slaBucketsCount.fast++;
        else if (mins <= slaBuckets.standardMinutes) procStats.slaBucketsCount.standard++;
        else if (mins <= slaBuckets.lateMinutes) procStats.slaBucketsCount.late++;
        else procStats.slaBucketsCount.critical++;
      }

      const officer = String(it.procurement_replied_by || 'إدارة المشتريات').trim();
      if (!officerMap.has(officer)) {
        officerMap.set(officer, {
          name: officer,
          totalHandled: 0,
          fulfilled: 0,
          modified: 0,
          unavailable: 0,
          inPreparation: 0,
          totalValue: 0,
          totalMins: 0,
          minsSamples: 0
        });
      }
      const oEntry = officerMap.get(officer);
      oEntry.totalHandled++;
      if (isSupplied) {
        oEntry.fulfilled++;
        oEntry.totalValue += Number(it.total_price || 0);
      }
      if (isModified) oEntry.modified++;
      if (isUnavail) oEntry.unavailable++;
      if (isPrep) oEntry.inPreparation++;
      if (mins > 0) {
        oEntry.totalMins += mins;
        oEntry.minsSamples++;
      }

      if (procStats.repliedItemsDetails.length < 40) {
        procStats.repliedItemsDetails.push({
          medicationName: it.medication_name,
          branchName: it.branch_name || it.branch_id,
          orderNumber: it.order_number,
          quantity: Number(it.quantity || 1),
          originalQuantity: Number(it.original_quantity || it.quantity || 1),
          unitType: it.unit_type === 'strip' ? 'شريط' : 'علبة',
          unitPrice: Number(it.unit_price || 0),
          decision: isModified ? 'تعديل كمية وتوفير' : (isSupplied ? 'تم التوفير' : (isUnavail ? 'عجز سوقي' : 'قيد التجهيز')),
          decisionCode: isModified ? 'modified' : (isSupplied ? 'supplied' : (isUnavail ? 'unavailable' : 'in_preparation')),
          repliedBy: officer,
          notes: it.procurement_notes || '',
          responseMinutes: mins,
          repliedAt: it.procurement_replied_at
        });
      }
    }
  }

  const decidedTotal = procStats.suppliedCount + procStats.modifiedCount + procStats.unavailableCount;
  procStats.fulfillmentRate = decidedTotal > 0
    ? Math.round(((procStats.suppliedCount + procStats.modifiedCount) / decidedTotal) * 100)
    : 100;
  procStats.avgResponseMinutes = repliedCountForSla > 0 ? Math.round(totalResponseMins / repliedCountForSla) : 0;
  procStats.avgResponseFormatted = repliedCountForSla > 0 ? formatSlaDurationServer(procStats.avgResponseMinutes) : '—';

  procStats.teamKpis = Array.from(officerMap.values())
    .map((e) => {
      const avgM = e.minsSamples > 0 ? Math.round(e.totalMins / e.minsSamples) : 0;
      return {
        ...e,
        fulfillmentRate: (e.fulfilled + e.unavailable) > 0
          ? Math.round((e.fulfilled / (e.fulfilled + e.unavailable)) * 100)
          : (e.totalHandled > 0 ? Math.round((e.fulfilled / e.totalHandled) * 100) : 100),
        avgResponseMinutes: avgM,
        avgResponseFormatted: avgM > 0 ? formatSlaDurationServer(avgM) : '—'
      };
    })
    .sort((a, b) => b.totalHandled - a.totalHandled);

  // فحص الأصناف المعلقة الحية التي تجاوزت الحد الحرج
  const nowDate = new Date();
  for (const pItem of allPendingItems) {
    const waitMins = calculateNetBusinessMinutesServer(pItem.sent_at, nowDate, slaWorkingHours);
    if (waitMins > slaBuckets.lateMinutes) {
      procStats.criticalDelayedItems.push({
        medicationName: pItem.medication_name,
        branchName: pItem.branch_name || pItem.branch_id,
        orderNumber: pItem.order_number,
        quantity: pItem.quantity,
        waitMinutes: waitMins,
        waitFormatted: formatSlaDurationServer(waitMins)
      });
    }
  }

  // تصنيف الشكاوى والمرتجعات والاستعلامات
  const pendingOwnerComplaints = complaints.filter((c) => c.status !== 'resolved');
  const resolvedComplaints = complaints.filter((c) => c.status === 'resolved');
  const pendingReturns = returns.filter((r) => r.status === 'pending_procurement');
  const approvedReturns = returns.filter((r) => r.status === 'approved');
  const rejectedReturns = returns.filter((r) => r.status === 'rejected');
  const pendingInquiries = inquiries.filter((r) => r.status === 'pending');
  const repliedInquiries = inquiries.filter((r) => r.status !== 'pending');

  // حساب مؤشر صحة المنظومة (Executive Health Score 0-100)
  let healthScore = 100;
  if (decidedTotal > 0 && procStats.fulfillmentRate < 85) {
    healthScore -= Math.min(25, Math.round((85 - procStats.fulfillmentRate) * 0.6));
  }
  if (pendingOwnerComplaints.length > 0) {
    healthScore -= Math.min(20, pendingOwnerComplaints.length * 4);
  }
  if (procStats.criticalDelayedItems.length > 0) {
    healthScore -= Math.min(18, procStats.criticalDelayedItems.length * 2);
  }
  if (stuckOrders.length > 0) {
    healthScore -= Math.min(15, stuckOrders.length * 2);
  }
  if (overdueOrders.length > 0) {
    healthScore -= Math.min(12, overdueOrders.length * 2);
  }
  healthScore = Math.max(15, Math.min(100, healthScore));
  const healthBadge = healthScore >= 85 ? '🟢 ممتاز' : (healthScore >= 65 ? '🟡 جيد يحتاج متابعة' : '🔴 حرج يتطلب تدخلاً');

  // استخلاصات ذكية وتنبيهات عاجلة للمالك
  const urgentAlerts = [];
  if (pendingOwnerComplaints.length > 0) {
    urgentAlerts.push(`يوجد ${pendingOwnerComplaints.length} شكوى فرع مصعدة بانتظار قرار المالك.`);
  }
  if (procStats.criticalDelayedItems.length > 0) {
    urgentAlerts.push(`يوجد ${procStats.criticalDelayedItems.length} صنف معلق لدى المشتريات تجاوز مهلة الرد الحرجة (${formatSlaDurationServer(slaBuckets.lateMinutes)}).`);
  }
  if (stuckOrders.length > 0) {
    urgentAlerts.push(`يوجد ${stuckOrders.length} طلب جاهز للاستلام بالفرع مضى عليه أكثر من 48 ساعة دون تسليم للعميل.`);
  }
  if (overdueOrders.length > 0) {
    urgentAlerts.push(`يوجد ${overdueOrders.length} طلب عميل تجاوز موعد التسليم المتوقع.`);
  }
  if (Number(defSummary.restocked_waiting_contact || 0) > 0) {
    urgentAlerts.push(`تم إعادة توفير ${defSummary.restocked_waiting_contact} صنف ناقص ولم يتم التواصل مع العملاء المنتظرين بعد.`);
  }
  if (pendingReturns.length > 0) {
    urgentAlerts.push(`يوجد ${pendingReturns.length} طلب مرتجع بانتظار اعتماد إدارة المشتريات.`);
  }
  if (marginAlerts.length > 0) {
    urgentAlerts.push(`تنبيه هامش ربح: ${marginAlerts.length} صنف في فواتير الموردين سعر شرائه يتجاوز 92% من سعر الجمهور.`);
  }

  const branchScopeLabel = effectiveBranch
    ? (selectedBranchRes.rows[0]?.name || effectiveBranch)
    : `كافة الفروع (${branches.length} فرع)`;

  const cairoNow = getEgyptParts();
  const generatedAt = `${cairoNow.date} ${String(cairoNow.hour).padStart(2, '0')}:${String(cairoNow.minute).padStart(2, '0')} بتوقيت مصر`;

  return {
    meta: {
      orgName,
      pharmacyLogo: generalSettings.pharmacyLogo || generalSettings.logoUrl || '',
      slogan: generalSettings.slogan || 'نظام إدارة النواقص والمشتريات المركزي (OutStock)',
      fromDate: effectiveFrom,
      toDate: effectiveTo,
      periodLabel: resolvedRange.label,
      prevPeriodLabel: `${prevFrom} ➔ ${prevTo}`,
      branchId: effectiveBranch || 'all',
      branchScopeLabel,
      includedSections: { ...DEFAULT_MONITORING_SECTIONS, ...(includedSections || {}) },
      generatedAt,
      healthScore,
      healthBadge,
      slaBuckets,
      slaWorkingHours
    },
    financial: {
      totalOrders: Number(ord.total_orders || 0),
      deliveredOrders: Number(ord.delivered_orders || 0),
      deliveredSales,
      deliveredDiscounts: Number(ord.delivered_discounts || 0),
      totalDeposits,
      pendingReceivables,
      collectionRate,
      collectedNowOnDelivery: Number(sales.collected_now_total || 0),
      deliveryReceiptsCount: Number(sales.receipts_count || 0),
      lostRevenueTotal,
      salesDeltaPct,
      ordersDeltaPct,
      employeeSales
    },
    branches: {
      totalBranches: branches.length,
      orderTypeFilter: cleanOrderType,
      branchStockOrders: Number(ord.branch_stock_orders || 0),
      branchStockItems: Number(ord.branch_items_count || 0),
      customerOrdersCount: Number(ord.customer_orders || 0),
      customerItemsCount: Number(ord.customer_items_count || 0),
      transferredOrdersCount: Number(ord.transferred_orders || 0),
      pendingOrdersCount: Number(ord.pending_procurement_orders || 0) + Number(ord.partially_restocked_orders || 0),
      readyOrdersCount: Number(ord.ready_orders || 0),
      matrix: branches.map((b) => ({
        id: b.id,
        name: b.name,
        phone: b.phone || '',
        totalOrders: Number(b.total_orders || 0),
        deliveredOrders: Number(b.delivered_orders || 0),
        pendingOrders: Number(b.pending_orders || 0),
        readyOrders: Number(b.ready_orders || 0),
        transferredOrders: Number(b.transferred_orders || 0),
        deliveredSales: Number(b.delivered_sales || 0),
        depositsCollected: Number(b.deposits_collected || 0),
        remainingAmount: Number(b.remaining_amount || 0),
        stagingStockQty: Number(b.staging_stock_qty || 0)
      })),
      stuckReadyOrders: stuckOrders
    },
    procurement: {
      ...procStats,
      allLivePendingCount: allPendingItems.length,
      inquiriesTotal: inquiries.length,
      inquiriesPendingCount: pendingInquiries.length,
      inquiriesRepliedCount: repliedInquiries.length,
      inquiriesList: inquiries.slice(0, 25)
    },
    customersAndReturns: {
      totalOrders: Number(ord.customer_orders || 0),
      partiallyDeliveredCount: Number(ord.partially_delivered_orders || 0),
      cancelledCount: Number(ord.cancelled_orders || 0),
      returnedOrdersCount: Number(ord.returned_orders || 0),
      overdueOrders,
      wallet: {
        totalLiability: Number(wallet.total_wallet_liability || 0),
        customersWithBalance: Number(wallet.customers_with_balance || 0),
        periodDeposits: Number(wallet.period_deposits || 0),
        periodWithdrawals: Number(wallet.period_withdrawals || 0),
        periodTxCount: Number(wallet.period_tx_count || 0)
      },
      returns: {
        total: returns.length,
        pendingCount: pendingReturns.length,
        approvedCount: approvedReturns.length,
        rejectedCount: rejectedReturns.length,
        totalRefunded: approvedReturns.reduce((s, r) => s + Number(r.total_refund_amount || 0), 0),
        pendingRefundAmount: pendingReturns.reduce((s, r) => s + Number(r.total_refund_amount || 0), 0),
        list: returns.slice(0, 25)
      }
    },
    deficiencies: {
      activeShortages: Number(defSummary.active_shortages || 0),
      medShortages: Number(defSummary.med_shortages || 0),
      cosmShortages: Number(defSummary.cosm_shortages || 0),
      suppliesShortages: Number(defSummary.supplies_shortages || 0),
      restockedWaitingContact: Number(defSummary.restocked_waiting_contact || 0),
      restockedContacted: Number(defSummary.restocked_contacted || 0),
      topLostMeds,
      items: defList.slice(0, 40)
    },
    complaintsAndSuppliers: {
      complaintsTotal: complaints.length,
      pendingOwnerComplaintsCount: pendingOwnerComplaints.length,
      resolvedComplaintsCount: resolvedComplaints.length,
      complaintsList: complaints.slice(0, 25),
      suppliers: {
        invoicesCount: Number(supp.invoices_count || 0),
        invoicesTotal: Number(supp.invoices_total || 0),
        invoicesDiscounts: Number(supp.invoices_discounts || 0),
        totalOpenPayables: Number(supp.total_open_payables || 0),
        paymentsCount: Number(supp.payments_count || 0),
        paymentsTotal: Number(supp.payments_total || 0),
        receiptsCount: Number(receipts.receipts_count || 0),
        receiptsTotalQty: Number(receipts.total_qty || 0),
        withdrawalsCount: Number(withdrawals.withdrawals_count || 0),
        withdrawalsTotal: Number(withdrawals.withdrawals_total || 0),
        marginAlerts
      }
    },
    urgentAlerts
  };
}

/**
 * تنسيق رسالة الواتساب التنفيذية المكثفة باستخدام القالب المخصص
 */
export function formatOutstockMonitoringWhatsAppMessage(reportData, templatesConfig = null) {
  const { meta, financial, branches, procurement, customersAndReturns, deficiencies, complaintsAndSuppliers, urgentAlerts } = reportData;
  const inc = meta.includedSections || DEFAULT_MONITORING_SECTIONS;

  const deltaStr = financial.salesDeltaPct !== null
    ? ` (${financial.salesDeltaPct >= 0 ? '+' : ''}${financial.salesDeltaPct}% عن الفترة السابقة)`
    : '';

  const financial_summary = inc.financial
    ? `• المبيعات المسلمة: *${fmtMoney(financial.deliveredSales)} ج.م* (${fmtInt(financial.deliveredOrders)} طلب)${deltaStr}\n` +
      `• العربونات المحصلة: *${fmtMoney(financial.totalDeposits)} ج.م* | المتبقي: *${fmtMoney(financial.pendingReceivables)} ج.م* (${financial.collectionRate}%)\n` +
      `• مبيعات مفقودة (عجز/إلغاء): *${fmtMoney(financial.lostRevenueTotal)} ج.م*`
    : '_تم استبعاد هذا القسم من التقرير_';

  const branches_summary = inc.branches
    ? `• إجمالي طلبات الفروع: *${fmtInt(financial.totalOrders)}* (عملاء: ${fmtInt(branches.customerOrdersCount)} | رصيد فروع: ${fmtInt(branches.branchStockOrders)})\n` +
      `• قيد المتابعة: *${fmtInt(branches.pendingOrdersCount)}* | جاهز للاستلام: *${fmtInt(branches.readyOrdersCount)}* | محول: *${fmtInt(branches.transferredOrdersCount)}*\n` +
      `• طلبات جاهزة متوقفة (+48 س): *${fmtInt(branches.stuckReadyOrders.length)}*`
    : '_تم استبعاد هذا القسم من التقرير_';

  const procurement_kpi_summary = inc.procurementKpi
    ? `• نسبة نجاح التوفير: *${procurement.fulfillmentRate}%* | متوسط سرعة الرد: *${procurement.avgResponseFormatted}*\n` +
      `• SLA الردود: 🟢 فوري (${procurement.slaBucketsCount.fast}) | 🟡 قياسي (${procurement.slaBucketsCount.standard}) | 🔴 متأخر (${procurement.slaBucketsCount.late}) | 🚨 حرج (${procurement.slaBucketsCount.critical})\n` +
      `• أصناف معلقة حالياً: *${fmtInt(procurement.allLivePendingCount)}* (تجاوزت الحد الحرج: *${fmtInt(procurement.criticalDelayedItems.length)}*)`
    : '_تم استبعاد هذا القسم من التقرير_';

  const procurement_replies_summary = inc.procurementReplies
    ? `• موفر: *${fmtInt(procurement.suppliedCount)}* | معدل كمية: *${fmtInt(procurement.modifiedCount)}* | قيد التجهيز: *${fmtInt(procurement.inPreparationCount)}* | عجز سوقي: *${fmtInt(procurement.unavailableCount)}*\n` +
      `• استعلامات وتصحيح الأصناف: *${fmtInt(procurement.inquiriesTotal)}* (تم الرد: ${fmtInt(procurement.inquiriesRepliedCount)} | معلق: ${fmtInt(procurement.inquiriesPendingCount)})`
    : '_تم استبعاد هذا القسم من التقرير_';

  const customers_summary = inc.customerOrders
    ? `• طلبات متجاوزة لموعد التسليم: *${fmtInt(customersAndReturns.overdueOrders.length)}* | تسليم جزئي: *${fmtInt(customersAndReturns.partiallyDeliveredCount)}*\n` +
      `• المرتجعات: *${fmtInt(customersAndReturns.returns.total)}* (قيد الاعتماد: ${fmtInt(customersAndReturns.returns.pendingCount)} | معتمد: ${fmtInt(customersAndReturns.returns.approvedCount)} | مرفوض: ${fmtInt(customersAndReturns.returns.rejectedCount)})\n` +
      `• أرصدة محافظ العملاء القائمة: *${fmtMoney(customersAndReturns.wallet.totalLiability)} ج.م* (${fmtInt(customersAndReturns.wallet.customersWithBalance)} عميل)`
    : '_تم استبعاد هذا القسم من التقرير_';

  const deficiencies_summary = inc.deficiencies
    ? `• نواقص السوق النشطة: *${fmtInt(deficiencies.activeShortages)} صنف* (أدوية: ${fmtInt(deficiencies.medShortages)} | تجميل: ${fmtInt(deficiencies.cosmShortages)} | مستلزمات: ${fmtInt(deficiencies.suppliesShortages || 0)})\n` +
      `• أُعيد توفيره بانتظار إبلاغ العملاء: *${fmtInt(deficiencies.restockedWaitingContact)}* | تم إبلاغهم: *${fmtInt(deficiencies.restockedContacted)}*`
    : '_تم استبعاد هذا القسم من التقرير_';

  const s = complaintsAndSuppliers.suppliers;
  const complaints_suppliers_summary = inc.complaintsAndSuppliers
    ? `• الشكاوى المصعدة للمالك: *${fmtInt(complaintsAndSuppliers.pendingOwnerComplaintsCount)}* مفتوحة | *${fmtInt(complaintsAndSuppliers.resolvedComplaintsCount)}* محلولة\n` +
      `• فواتير الموردين: *${fmtInt(s.invoicesCount)}* بقيمة *${fmtMoney(s.invoicesTotal)} ج.م* | مديونيات مفتوحة: *${fmtMoney(s.totalOpenPayables)} ج.م*\n` +
      `• السدادات: *${fmtMoney(s.paymentsTotal)} ج.م* | مسحوبات الفروع: *${fmtMoney(s.withdrawalsTotal)} ج.م*`
    : '_تم استبعاد هذا القسم من التقرير_';

  const urgent_actions_block = urgentAlerts.length > 0
    ? `🚨 *تنبيهات عاجلة تتطلب تدخل المالك:*\n${urgentAlerts.slice(0, 6).map((a) => `• ${a}`).join('\n')}\n\n`
    : '✅ *لا توجد تنبيهات حرجة — كافة المسارات تعمل بانضباط تام.*\n\n';

  const rendered = renderOutstockTemplate('monitoring_comprehensive_digest', {
    org_name: meta.orgName,
    period_label: meta.periodLabel,
    branch_scope_label: meta.branchScopeLabel,
    health_score: String(meta.healthScore),
    health_badge: meta.healthBadge,
    financial_summary,
    branches_summary,
    procurement_kpi_summary,
    procurement_replies_summary,
    customers_summary,
    deficiencies_summary,
    complaints_suppliers_summary,
    urgent_actions_block,
    generated_at: meta.generatedAt
  }, templatesConfig);

  return rendered || `تقرير مراقبة نظام OutStock (${meta.periodLabel}) - صحة النظام: ${meta.healthScore}%`;
}

/**
 * توليد رسوم بيانية SVG نقية عالية الدقة بدون أي مكتبات خارجية لطباعة PDF فائقة الجودة
 */
function buildBranchBarChartSvg(branchesMatrix) {
  const top = (branchesMatrix || []).slice(0, 6);
  if (top.length === 0) return '<div style="text-align:center;color:#94a3b8;padding:24px;">لا توجد بيانات فروع للعرض البياني</div>';

  const maxVal = Math.max(1, ...top.map((b) => Math.max(b.totalOrders, 1)));
  const width = 420;
  const height = 195;
  const barGroupW = Math.floor((width - 40) / top.length);
  const barW = Math.min(22, Math.max(10, Math.floor(barGroupW * 0.34)));

  const bars = top.map((b, idx) => {
    const cx = 20 + idx * barGroupW + barGroupW / 2;
    const hTotal = Math.round((b.totalOrders / maxVal) * 115);
    const hDeliv = Math.round((b.deliveredOrders / maxVal) * 115);
    const shortName = escapeHtml(String(b.name || '').replace(/^فرع\s*/i, '').slice(0, 11));
    return `
      <g>
        <rect x="${cx - barW - 2}" y="${145 - hTotal}" width="${barW}" height="${Math.max(2, hTotal)}" rx="4" fill="#0d9488" />
        <rect x="${cx + 2}" y="${145 - hDeliv}" width="${barW}" height="${Math.max(2, hDeliv)}" rx="4" fill="#0284c7" />
        <text x="${cx - barW / 2 - 2}" y="${140 - hTotal}" text-anchor="middle" font-size="9" font-weight="800" fill="#0f766e">${b.totalOrders}</text>
        <text x="${cx + barW / 2 + 2}" y="${140 - hDeliv}" text-anchor="middle" font-size="9" font-weight="800" fill="#0369a1">${b.deliveredOrders}</text>
        <text x="${cx}" y="162" text-anchor="middle" font-size="9.5" font-weight="700" fill="#334155">${shortName}</text>
      </g>
    `;
  }).join('');

  return `
    <svg width="100%" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="display:block;font-family:Cairo,Tajawal,sans-serif;">
      <line x1="16" y1="145" x2="${width - 16}" y2="145" stroke="#cbd5e1" stroke-width="1.2" />
      ${bars}
      <g transform="translate(115, 178)">
        <rect x="0" y="0" width="10" height="10" rx="2" fill="#0d9488" />
        <text x="15" y="9" font-size="9.5" font-weight="700" fill="#334155">إجمالي الطلبات</text>
        <rect x="110" y="0" width="10" height="10" rx="2" fill="#0284c7" />
        <text x="125" y="9" font-size="9.5" font-weight="700" fill="#334155">الطلبات المسلمة</text>
      </g>
    </svg>
  `;
}

function buildProcurementDonutSvg(proc) {
  const segments = [
    { label: 'تم التوفير', val: proc.suppliedCount, color: '#16a34a' },
    { label: 'تعديل كمية', val: proc.modifiedCount, color: '#0284c7' },
    { label: 'قيد التجهيز', val: proc.inPreparationCount, color: '#d97706' },
    { label: 'عجز سوقي', val: proc.unavailableCount, color: '#dc2626' },
    { label: 'معلق', val: proc.pendingCount, color: '#94a3b8' }
  ];
  const total = segments.reduce((s, x) => s + x.val, 0);
  const r = 52;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const circles = total > 0
    ? segments.filter((s) => s.val > 0).map((s) => {
      const len = (s.val / total) * circ;
      const el = `<circle cx="75" cy="75" r="${r}" fill="transparent" stroke="${s.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" />`;
      offset += len;
      return el;
    }).join('')
    : `<circle cx="75" cy="75" r="${r}" fill="transparent" stroke="#e2e8f0" stroke-width="18" />`;

  const legend = segments.map((s, idx) => `
    <div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;margin-bottom:5px;">
      <span style="display:flex;align-items:center;gap:6px;font-weight:700;color:#334155;">
        <span style="width:9px;height:9px;border-radius:3px;background:${s.color};display:inline-block;"></span>
        ${s.label}
      </span>
      <strong style="color:#0f172a;">${s.val}</strong>
    </div>
  `).join('');

  return `
    <div style="display:flex;align-items:center;gap:14px;">
      <svg width="150" height="150" viewBox="0 0 150 150" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0;transform:rotate(-90deg);">
        ${circles}
        <g transform="rotate(90 75 75)">
          <text x="75" y="72" text-anchor="middle" font-size="18" font-weight="900" fill="#0f766e">${proc.fulfillmentRate}%</text>
          <text x="75" y="88" text-anchor="middle" font-size="9.5" font-weight="700" fill="#64748b">نسبة التلبية</text>
        </g>
      </svg>
      <div style="flex:1;">${legend}</div>
    </div>
  `;
}

/**
 * بناء مستند PDF التنفيذي الاحترافي جداً متعدد الصفحات لنظام OutStock
 */
export function buildOutstockMonitoringPdfHtml(reportData) {
  const { meta, financial, branches, procurement, customersAndReturns, deficiencies, complaintsAndSuppliers, urgentAlerts } = reportData;
  const inc = meta.includedSections || DEFAULT_MONITORING_SECTIONS;

  const logoHtml = meta.pharmacyLogo
    ? `<img src="${escapeHtml(meta.pharmacyLogo)}" alt="Logo" style="max-height:58px;max-width:115px;object-fit:contain;border-radius:10px;border:1px solid #e2e8f0;background:#fff;padding:3px;" />`
    : `<div style="width:52px;height:52px;border-radius:12px;background:linear-gradient(135deg,#0d9488,#0f766e);color:#fff;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:900;">💊</div>`;

  const alertsHtml = urgentAlerts.length > 0
    ? urgentAlerts.map((a) => `<li style="margin-bottom:4px;">${escapeHtml(a)}</li>`).join('')
    : '<li>كافة مؤشرات التشغيل والطلبات والشكاوى مستقرة ولا توجد اختناقات حرجة.</li>';

  const branchRowsHtml = branches.matrix.map((b) => {
    const rate = b.totalOrders > 0 ? Math.round((b.deliveredOrders / b.totalOrders) * 100) : 0;
    return `
      <tr>
        <td style="font-weight:800;color:#0f172a;">${escapeHtml(b.name)}</td>
        <td class="num">${fmtInt(b.totalOrders)}</td>
        <td class="num" style="color:#15803d;font-weight:800;">${fmtInt(b.deliveredOrders)}</td>
        <td class="num" style="color:#d97706;font-weight:800;">${fmtInt(b.pendingOrders)}</td>
        <td class="num" style="color:#0284c7;font-weight:800;">${fmtInt(b.readyOrders)}</td>
        <td class="num">${fmtInt(b.transferredOrders)}</td>
        <td class="num">${fmtInt(b.stagingStockQty)}</td>
        <td class="num" style="font-weight:800;">${fmtMoney(b.deliveredSales)}</td>
        <td class="num">${fmtMoney(b.depositsCollected)}</td>
        <td class="num" style="color:#b45309;">${fmtMoney(b.remainingAmount)}</td>
        <td class="num"><span class="pill ${rate >= 70 ? 'pill-green' : rate >= 40 ? 'pill-amber' : 'pill-red'}">${rate}%</span></td>
      </tr>
    `;
  }).join('');

  const teamKpiRowsHtml = procurement.teamKpis.length > 0
    ? procurement.teamKpis.map((m) => `
      <tr>
        <td style="font-weight:800;color:#0f172a;">${escapeHtml(m.name)}</td>
        <td class="num">${fmtInt(m.totalHandled)}</td>
        <td class="num" style="color:#15803d;font-weight:800;">${fmtInt(m.fulfilled)}</td>
        <td class="num" style="color:#0284c7;">${fmtInt(m.modified)}</td>
        <td class="num" style="color:#d97706;">${fmtInt(m.inPreparation)}</td>
        <td class="num" style="color:#dc2626;">${fmtInt(m.unavailable)}</td>
        <td class="num"><span class="pill ${m.fulfillmentRate >= 80 ? 'pill-green' : m.fulfillmentRate >= 55 ? 'pill-amber' : 'pill-red'}">${m.fulfillmentRate}%</span></td>
        <td class="num">${escapeHtml(m.avgResponseFormatted)}</td>
        <td class="num" style="font-weight:800;">${fmtMoney(m.totalValue)} ج.م</td>
      </tr>
    `).join('')
    : '<tr><td colspan="9" class="empty-cell">لا توجد ردود مسجلة لفريق المشتريات خلال الفترة المحددة.</td></tr>';

  const repliesRowsHtml = procurement.repliedItemsDetails.length > 0
    ? procurement.repliedItemsDetails.slice(0, 30).map((it) => {
      const badgeCls = it.decisionCode === 'supplied' ? 'pill-green' : it.decisionCode === 'modified' ? 'pill-blue' : it.decisionCode === 'unavailable' ? 'pill-red' : 'pill-amber';
      const qtyTxt = it.decisionCode === 'modified' ? `${it.originalQuantity} ➔ ${it.quantity} ${it.unitType}` : `${it.quantity} ${it.unitType}`;
      return `
        <tr>
          <td style="font-weight:800;">${escapeHtml(it.medicationName)}</td>
          <td>${escapeHtml(it.branchName)}</td>
          <td class="num">#${escapeHtml(it.orderNumber || '—')}</td>
          <td class="num">${escapeHtml(qtyTxt)}</td>
          <td><span class="pill ${badgeCls}">${escapeHtml(it.decision)}</span></td>
          <td>${escapeHtml(it.repliedBy)}</td>
          <td class="num">${formatSlaDurationServer(it.responseMinutes)}</td>
          <td style="color:#475569;font-size:10px;">${escapeHtml(it.notes || '—')}</td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="8" class="empty-cell">لا توجد تفاصيل ردود مشتريات مسجلة في هذه الفترة.</td></tr>';

  const topLostRowsHtml = deficiencies.topLostMeds.length > 0
    ? deficiencies.topLostMeds.map((m, idx) => `
      <tr>
        <td class="num">${idx + 1}</td>
        <td style="font-weight:800;color:#991b1b;">${escapeHtml(m.medication_name)}</td>
        <td class="num">${fmtInt(m.total_lost_qty)}</td>
        <td class="num">${fmtInt(m.orders_count)}</td>
        <td class="num">${fmtInt(m.branches_count)}</td>
        <td class="num" style="font-weight:900;color:#dc2626;">${fmtMoney(m.total_lost_amount)} ج.م</td>
      </tr>
    `).join('')
    : '<tr><td colspan="6" class="empty-cell">لا توجد خسائر مبيعات مسجلة بسبب العجز في هذه الفترة.</td></tr>';

  const activeDefRowsHtml = deficiencies.items.slice(0, 25).map((d) => {
    const stBadge = d.status === 'restocked_available'
      ? '<span class="pill pill-blue">أُعيد توفيره (بانتظار العميل)</span>'
      : d.status === 'contacted'
        ? '<span class="pill pill-green">تم إبلاغ العميل</span>'
        : '<span class="pill pill-red">عجز سوقي نشط</span>';
    return `
      <tr>
        <td style="font-weight:800;">${escapeHtml(d.medication_name)}</td>
        <td>${escapeHtml(d.branch_name || d.branch_id)}</td>
        <td class="num">${fmtInt(d.requested_quantity)} ${d.unit_type === 'strip' ? 'شريط' : 'علبة'}</td>
        <td>${escapeHtml(d.customer_name || 'طلب فرع / عام')}</td>
        <td>${stBadge}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="5" class="empty-cell">لا توجد نواقص نشطة مسجلة حالياً.</td></tr>';

  const complaintsRowsHtml = complaintsAndSuppliers.complaintsList.slice(0, 15).map((c) => {
    const stPill = c.status === 'resolved'
      ? '<span class="pill pill-green">تم الحل</span>'
      : c.status === 'pending_owner'
        ? '<span class="pill pill-amber">بانتظار المالك</span>'
        : '<span class="pill pill-red">مفتوحة</span>';
    return `
      <tr>
        <td class="num">#${escapeHtml(c.order_number || '—')}</td>
        <td style="font-weight:800;">${escapeHtml(c.resolved_branch_name || c.branch_id)}</td>
        <td>${c.complaint_type === 'delayed_response' ? 'تأخر رد المشتريات' : 'عدم توفر رغم الموافقة'}</td>
        <td style="font-size:10px;">${escapeHtml(c.notes || '—')}</td>
        <td style="font-size:10px;color:#0f766e;">${escapeHtml(c.procurement_reply || 'لم ترد المشتريات بعد')}</td>
        <td>${stPill}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="6" class="empty-cell">لا توجد شكاوى مصعدة في هذه الفترة.</td></tr>';

  const empRowsHtml = financial.employeeSales.slice(0, 10).map((e, idx) => `
    <tr>
      <td class="num">${idx + 1}</td>
      <td style="font-weight:800;">${escapeHtml(e.emp_name)}</td>
      <td class="num">${escapeHtml(e.emp_code)}</td>
      <td class="num">${fmtInt(e.total_orders)}</td>
      <td class="num" style="color:#15803d;font-weight:800;">${fmtInt(e.delivered_orders)}</td>
      <td class="num" style="font-weight:900;color:#0f766e;">${fmtMoney(e.delivered_sales)} ج.م</td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="empty-cell">لا توجد حركات مبيعات مسجلة للموظفين خلال الفترة.</td></tr>';

  const stuckRowsHtml = branches.stuckReadyOrders.slice(0, 12).map((o) => `
    <tr>
      <td class="num" style="font-weight:800;">#${escapeHtml(o.order_number)}</td>
      <td>${escapeHtml(o.branch_name)}</td>
      <td>${escapeHtml(o.customer_name)}</td>
      <td class="num">${fmtMoney(o.remaining_amount)} ج.م</td>
      <td>${o.whatsapp_notified_at ? '<span class="pill pill-green">تم إخطاره</span>' : '<span class="pill pill-red">لم يُخطر</span>'}</td>
    </tr>
  `).join('');

  const sup = complaintsAndSuppliers.suppliers;

  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8" />
  <title>تقرير مراقبة نظام OutStock الشامل</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet">
  <style>
    @page { size: A4 portrait; margin: 11mm 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body {
      font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: 0;
      direction: rtl;
      text-align: right;
      font-size: 11px;
      line-height: 1.45;
    }
    .hero-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: linear-gradient(135deg, #0f172a 0%, #0f766e 100%);
      color: #ffffff;
      padding: 16px 20px;
      border-radius: 14px;
      margin-bottom: 14px;
    }
    .hero-brand { display: flex; align-items: center; gap: 12px; }
    .hero-brand h1 { margin: 0; font-size: 18px; font-weight: 900; color: #ffffff; }
    .hero-brand p { margin: 2px 0 0; font-size: 11px; color: #ccfbf1; }
    .hero-meta { text-align: left; font-size: 10.5px; color: #e2e8f0; }
    .hero-meta .badge {
      display: inline-block;
      background: rgba(255,255,255,0.18);
      border: 1px solid rgba(255,255,255,0.3);
      padding: 3px 10px;
      border-radius: 20px;
      font-weight: 900;
      color: #ffffff;
      margin-bottom: 4px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 9px;
      margin-bottom: 14px;
    }
    .kpi-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-top: 3px solid #0d9488;
      border-radius: 10px;
      padding: 9px 11px;
    }
    .kpi-card.danger { border-top-color: #dc2626; background: #fef2f2; }
    .kpi-card.info { border-top-color: #0284c7; }
    .kpi-card.amber { border-top-color: #d97706; }
    .kpi-label { font-size: 9.5px; color: #64748b; font-weight: 800; }
    .kpi-value { font-size: 15px; font-weight: 900; color: #0f172a; margin-top: 2px; }
    .kpi-sub { font-size: 9px; color: #64748b; margin-top: 2px; }
    .two-col { display: grid; grid-template-columns: 1.2fr 1fr; gap: 12px; margin-bottom: 14px; }
    .panel {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 12px 14px;
      margin-bottom: 12px;
      break-inside: avoid;
    }
    .panel-title {
      font-size: 12.5px;
      font-weight: 900;
      color: #0f766e;
      margin: 0 0 8px;
      padding-bottom: 6px;
      border-bottom: 1.5px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .alert-box {
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-right: 4px solid #d97706;
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 14px;
      break-inside: avoid;
    }
    table { width: 100%; border-collapse: collapse; font-size: 10px; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th {
      background: #f1f5f9;
      color: #1e293b;
      font-weight: 800;
      padding: 6px 7px;
      border-bottom: 1.5px solid #cbd5e1;
      text-align: right;
    }
    td {
      padding: 5.5px 7px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: middle;
    }
    tbody tr:nth-child(even) { background: #f8fafc; }
    .num { text-align: center; font-variant-numeric: tabular-nums; }
    .empty-cell { text-align: center; color: #94a3b8; padding: 14px; }
    .pill { display: inline-block; padding: 2px 7px; border-radius: 10px; font-size: 9px; font-weight: 800; white-space: nowrap; }
    .pill-green { background: #dcfce7; color: #15803d; }
    .pill-blue { background: #e0f2fe; color: #0369a1; }
    .pill-amber { background: #fef3c7; color: #b45309; }
    .pill-red { background: #fee2e2; color: #b91c1c; }
    .sla-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
    .sla-box { border-radius: 8px; padding: 7px; text-align: center; border: 1px solid #e2e8f0; }
    .footer {
      margin-top: 14px;
      padding-top: 8px;
      border-top: 1px solid #cbd5e1;
      text-align: center;
      font-size: 9.5px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="hero-header">
    <div class="hero-brand">
      ${logoHtml}
      <div>
        <h1>التقرير التنفيذي الشامل لمراقبة نظام OutStock</h1>
        <p>${escapeHtml(meta.orgName)} — ${escapeHtml(meta.slogan)}</p>
      </div>
    </div>
    <div class="hero-meta">
      <div class="badge">صحة المنظومة: ${meta.healthScore}% (${escapeHtml(meta.healthBadge)})</div>
      <div>📅 الفترة: <strong>${escapeHtml(meta.periodLabel)}</strong></div>
      <div>🏢 النطاق: <strong>${escapeHtml(meta.branchScopeLabel)}</strong></div>
      <div>⏰ ${escapeHtml(meta.generatedAt)}</div>
    </div>
  </div>

  ${inc.financial ? `
  <div class="kpi-grid">
    <div class="kpi-card">
      <div class="kpi-label">💰 المبيعات المسلمة</div>
      <div class="kpi-value" style="color:#0f766e;">${fmtMoney(financial.deliveredSales)} ج.م</div>
      <div class="kpi-sub">${fmtInt(financial.deliveredOrders)} طلب مكتمل ${financial.salesDeltaPct !== null ? `(${financial.salesDeltaPct >= 0 ? '+' : ''}${financial.salesDeltaPct}%)` : ''}</div>
    </div>
    <div class="kpi-card info">
      <div class="kpi-label">💳 العربونات والمتبقي</div>
      <div class="kpi-value" style="color:#0369a1;">${fmtMoney(financial.totalDeposits)} ج.م</div>
      <div class="kpi-sub">متبقي للتحصيل: ${fmtMoney(financial.pendingReceivables)} ج.م (${financial.collectionRate}%)</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">⚡ كفاءة توفير المشتريات</div>
      <div class="kpi-value" style="color:#15803d;">${procurement.fulfillmentRate}%</div>
      <div class="kpi-sub">متوسط الرد: ${escapeHtml(procurement.avgResponseFormatted)} | معلق: ${fmtInt(procurement.allLivePendingCount)}</div>
    </div>
    <div class="kpi-card danger">
      <div class="kpi-label">📉 مبيعات مفقودة ونواقص</div>
      <div class="kpi-value" style="color:#dc2626;">${fmtMoney(financial.lostRevenueTotal)} ج.م</div>
      <div class="kpi-sub">نواقص نشطة: ${fmtInt(deficiencies.activeShortages)} | شكاوى مفتوحة: ${fmtInt(complaintsAndSuppliers.pendingOwnerComplaintsCount)}</div>
    </div>
  </div>
  ` : ''}

  <div class="alert-box">
    <div style="font-weight:900;color:#92400e;font-size:11.5px;margin-bottom:5px;">🚨 الاستخلاصات التنفيذية والتنبيهات العاجلة للمالك:</div>
    <ul style="margin:0;padding-right:18px;font-size:10.5px;color:#78350f;">${alertsHtml}</ul>
  </div>

  <div class="two-col">
    <div class="panel" style="margin-bottom:0;">
      <div class="panel-title"><span>📊 مقارنة طلبات وتسليمات الفروع</span><span>${branches.totalBranches} فرع</span></div>
      ${buildBranchBarChartSvg(branches.matrix)}
    </div>
    <div class="panel" style="margin-bottom:0;">
      <div class="panel-title"><span>🎯 توزيع قرارات إدارة المشتريات</span><span>${fmtInt(procurement.totalHandled)} صنف</span></div>
      ${buildProcurementDonutSvg(procurement)}
    </div>
  </div>

  ${inc.branches ? `
  <div class="panel">
    <div class="panel-title"><span>🏢 تقرير طلبات وأرصدة الفروع التفصيلي</span><span>رصيد محول: ${fmtInt(branches.transferredOrdersCount)} طلب</span></div>
    <table>
      <thead>
        <tr>
          <th>الفرع</th><th class="num">إجمالي الطلبات</th><th class="num">المسلمة</th><th class="num">معلقة</th>
          <th class="num">جاهزة</th><th class="num">محولة</th><th class="num">عهدة الفرع</th>
          <th class="num">مبيعات مسلمة</th><th class="num">عربونات</th><th class="num">متبقي</th><th class="num">الإنجاز</th>
        </tr>
      </thead>
      <tbody>${branchRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  ${inc.procurementKpi ? `
  <div class="panel">
    <div class="panel-title"><span>⚡ تقرير مدير المشتريات وأداء الفريق (KPIs & Business-Hours SLA)</span><span>متوسط الرد: ${escapeHtml(procurement.avgResponseFormatted)}</span></div>
    <div class="sla-strip">
      <div class="sla-box" style="background:#f0fdf4;border-color:#bbf7d0;"><div style="font-size:9.5px;color:#15803d;font-weight:800;">🟢 رد فوري</div><div style="font-size:14px;font-weight:900;color:#166534;">${fmtInt(procurement.slaBucketsCount.fast)}</div></div>
      <div class="sla-box" style="background:#fefce8;border-color:#fef08a;"><div style="font-size:9.5px;color:#a16207;font-weight:800;">🟡 رد قياسي</div><div style="font-size:14px;font-weight:900;color:#854d0e;">${fmtInt(procurement.slaBucketsCount.standard)}</div></div>
      <div class="sla-box" style="background:#fff7ed;border-color:#fed7aa;"><div style="font-size:9.5px;color:#c2410c;font-weight:800;">🔴 رد متأخر</div><div style="font-size:14px;font-weight:900;color:#9a3412;">${fmtInt(procurement.slaBucketsCount.late)}</div></div>
      <div class="sla-box" style="background:#fef2f2;border-color:#fecaca;"><div style="font-size:9.5px;color:#b91c1c;font-weight:800;">🚨 حرج جداً</div><div style="font-size:14px;font-weight:900;color:#991b1b;">${fmtInt(procurement.slaBucketsCount.critical)}</div></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>مسؤول المشتريات</th><th class="num">معالج</th><th class="num">موفر</th><th class="num">معدل كمية</th>
          <th class="num">تجهيز</th><th class="num">عجز</th><th class="num">التلبية</th><th class="num">متوسط الرد</th><th class="num">قيمة الموفر</th>
        </tr>
      </thead>
      <tbody>${teamKpiRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  ${inc.procurementReplies ? `
  <div class="panel">
    <div class="panel-title"><span>📋 سجل تفاصيل ردود المشتريات والاستعلامات</span><span>استعلامات الأصناف: ${fmtInt(procurement.inquiriesTotal)} (معلق: ${fmtInt(procurement.inquiriesPendingCount)})</span></div>
    <table>
      <thead>
        <tr>
          <th>الصنف</th><th>الفرع</th><th class="num">الطلب</th><th class="num">الكمية</th>
          <th>القرار</th><th>المسؤول</th><th class="num">الاستجابة</th><th>ملاحظات المشتريات</th>
        </tr>
      </thead>
      <tbody>${repliesRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  ${inc.deficiencies ? `
  <div class="panel">
    <div class="panel-title"><span>💊 نواقص الأدوية والعجز السوقي (نشط: ${fmtInt(deficiencies.activeShortages)} | أُعيد توفيره: ${fmtInt(deficiencies.restockedWaitingContact)})</span><span>رادار الخسائر</span></div>
    <table style="margin-bottom:10px;">
      <thead>
        <tr><th class="num">#</th><th>الصنف المسبب للخسارة</th><th class="num">الكمية المفقودة</th><th class="num">عدد الطلبات</th><th class="num">الفروع المتأثرة</th><th class="num">الإيراد المفقود</th></tr>
      </thead>
      <tbody>${topLostRowsHtml}</tbody>
    </table>
    <table>
      <thead>
        <tr><th>الصنف الناقص</th><th>الفرع</th><th class="num">الكمية</th><th>العميل</th><th>الحالة الحالية</th></tr>
      </thead>
      <tbody>${activeDefRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  ${inc.customerOrders ? `
  <div class="panel">
    <div class="panel-title">
      <span>👥 طلبات العملاء والمحافظ والمرتجعات وأفضل الصيادلة</span>
      <span>محافظ قائمة: ${fmtMoney(customersAndReturns.wallet.totalLiability)} ج.م | مرتجعات: ${fmtInt(customersAndReturns.returns.total)}</span>
    </div>
    ${stuckRowsHtml ? `
    <div style="font-size:10.5px;font-weight:800;color:#b45309;margin:4px 0 6px;">⏳ طلبات جاهزة للاستلام متوقفة بالفرع (+48 ساعة):</div>
    <table style="margin-bottom:10px;">
      <thead><tr><th class="num">الطلب</th><th>الفرع</th><th>العميل</th><th class="num">المتبقي</th><th>حالة إخطار الواتساب</th></tr></thead>
      <tbody>${stuckRowsHtml}</tbody>
    </table>` : ''}
    <table>
      <thead><tr><th class="num">#</th><th>اسم الصيدلي / الموظف</th><th class="num">الكود</th><th class="num">الحجوزات</th><th class="num">المسلمة</th><th class="num">إجمالي المبيعات</th></tr></thead>
      <tbody>${empRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  ${inc.complaintsAndSuppliers ? `
  <div class="panel">
    <div class="panel-title"><span>🛡️ الشكاوى المصعدة للمالك وحسابات الموردين ومسحوبات الفروع</span><span>شكاوى مفتوحة: ${fmtInt(complaintsAndSuppliers.pendingOwnerComplaintsCount)}</span></div>
    <div class="kpi-grid" style="margin-bottom:10px;">
      <div class="kpi-card"><div class="kpi-label">فواتير الموردين</div><div class="kpi-value">${fmtMoney(sup.invoicesTotal)} ج.م</div><div class="kpi-sub">${fmtInt(sup.invoicesCount)} فاتورة | خصم: ${fmtMoney(sup.invoicesDiscounts)}</div></div>
      <div class="kpi-card info"><div class="kpi-label">سدادات الموردين</div><div class="kpi-value">${fmtMoney(sup.paymentsTotal)} ج.م</div><div class="kpi-sub">${fmtInt(sup.paymentsCount)} عملية سداد</div></div>
      <div class="kpi-card amber"><div class="kpi-label">مديونيات موردين قائمة</div><div class="kpi-value">${fmtMoney(sup.totalOpenPayables)} ج.م</div><div class="kpi-sub">استلامات طلبيات: ${fmtInt(sup.receiptsCount)} (${fmtInt(sup.receiptsTotalQty)} وحدة)</div></div>
      <div class="kpi-card"><div class="kpi-label">مسحوبات الفروع</div><div class="kpi-value">${fmtMoney(sup.withdrawalsTotal)} ج.م</div><div class="kpi-sub">${fmtInt(sup.withdrawalsCount)} حركة مسحوبات</div></div>
    </div>
    <table>
      <thead><tr><th class="num">الطلب</th><th>الفرع</th><th>نوع الشكوى</th><th>تفاصيل الفرع</th><th>رد المشتريات</th><th>الحالة</th></tr></thead>
      <tbody>${complaintsRowsHtml}</tbody>
    </table>
  </div>
  ` : ''}

  <div class="footer">
    تم توليد واعتماد هذا التقرير التنفيذي آلياً عبر محرك مراقبة نظام OutStock — PharmaSystem Enterprise Edition 2026
  </div>
</body>
</html>`;
}

export async function renderOutstockPdfBuffer(pdfHtml) {
  const urls = [
    'http://hr-whatsapp-server:3100/render-pdf',
    'http://hr-whatsapp:3100/render-pdf',
    'http://127.0.0.1:3100/render-pdf'
  ];
  for (const u of urls) {
    try {
      const resp = await fetch(u, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: pdfHtml }),
        signal: AbortSignal.timeout(20000)
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.success && data.pdfBase64) {
          return Buffer.from(data.pdfBase64, 'base64');
        }
      }
    } catch { }
  }
  return null;
}

async function sendMonitoringWhatsAppPayload({ phone, message, pdfHtml, fileName }) {
  const intl = toWaInternational(phone);
  if (!intl || intl.length < 10) return { success: false, error: 'رقم غير صالح' };

  const waUrls = [
    process.env.WHATSAPP_SERVER_URL,
    'http://hr-whatsapp-server:3100/send',
    'http://hr-whatsapp:3100/send',
    'http://127.0.0.1:3100/send'
  ].filter(Boolean);

  for (const sessionId of ['hr_main', 'default']) {
    for (const u of waUrls) {
      try {
        const resp = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            phone: intl,
            message,
            ...(pdfHtml ? { pdfHtml, fileName } : {}),
            strictSession: false
          }),
          signal: AbortSignal.timeout(25000)
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data?.success) {
          return { success: true, sessionId };
        }
      } catch (err) {
        /* try next fallback */
      }
    }
  }
  return { success: false, error: 'تعذر الإرسال عبر خادم الواتساب' };
}

/**
 * إرسال التقرير الشامل فوراً (رسالة + PDF) لعدة أرقام للمالك مع التوثيق في PostgreSQL
 */
export async function dispatchOutstockMonitoringReport(db, {
  fromDate = null,
  toDate = null,
  rangeMode = 'today',
  branchId = 'all',
  includedSections = DEFAULT_MONITORING_SECTIONS,
  customPhones = null,
  attachPdf = true,
  dispatchType = 'manual',
  createdBy = 'owner',
  getSettingsFromStorage = null
} = {}) {
  const [reportData, templatesConfig, monConfig] = await Promise.all([
    compileOutstockMonitoringReport(db, { fromDate, toDate, rangeMode, branchId, includedSections, getSettingsFromStorage }),
    getOutstockTemplatesConfigFromDb(db),
    getOutstockMonitoringConfig(db, getSettingsFromStorage)
  ]);

  const message = formatOutstockMonitoringWhatsAppMessage(reportData, templatesConfig);
  const pdfHtml = attachPdf ? buildOutstockMonitoringPdfHtml(reportData) : null;
  const fileName = `OutStock_Monitoring_${reportData.meta.fromDate}_to_${reportData.meta.toDate}.pdf`;

  // تجميع قائمة الأرقام المستلمة (المخصصة أو أرقام المالك المفعلة)
  let targetPhones = [];
  if (Array.isArray(customPhones) && customPhones.length > 0) {
    targetPhones = customPhones.map(normalizePhoneEgypt).filter((p) => p.length >= 10);
  } else {
    targetPhones = (monConfig.recipientPhones || [])
      .filter((r) => r && r.active !== false && r.phone)
      .map((r) => normalizePhoneEgypt(r.phone));
  }
  if (targetPhones.length === 0) {
    targetPhones = await resolveOwnerWhatsappPhones(db, getSettingsFromStorage);
  }
  targetPhones = [...new Set(targetPhones)];

  if (targetPhones.length === 0) {
    return {
      success: false,
      error: 'لم يتم تسجيل أي رقم هاتف للمالك لاستلام التقرير الشامل.',
      reportData
    };
  }

  const results = [];
  for (let i = 0; i < targetPhones.length; i++) {
    const phone = targetPhones[i];
    const sendRes = await sendMonitoringWhatsAppPayload({ phone, message, pdfHtml, fileName });
    results.push({ phone, ...sendRes });
    if (i < targetPhones.length - 1) {
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  const sentCount = results.filter((r) => r.success).length;
  const failedCount = results.length - sentCount;
  const todayCairo = getEgyptParts().date;
  const dispatchId = `mon_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  if (db) {
    try {
      await db.query(`
        INSERT INTO public.outstock_monitoring_dispatches (
          id, dispatch_date, period_from, period_to, branch_scope, dispatch_type,
          status, recipient_phones, sent_count, failed_count, attach_pdf,
          health_score, summary_snapshot, results, created_by, dispatched_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, CURRENT_TIMESTAMP)
      `, [
        dispatchId,
        todayCairo,
        reportData.meta.fromDate,
        reportData.meta.toDate,
        reportData.meta.branchId,
        dispatchType,
        sentCount > 0 ? 'success' : 'failed',
        JSON.stringify(targetPhones),
        sentCount,
        failedCount,
        Boolean(attachPdf),
        reportData.meta.healthScore,
        JSON.stringify({
          deliveredSales: reportData.financial.deliveredSales,
          totalOrders: reportData.financial.totalOrders,
          fulfillmentRate: reportData.procurement.fulfillmentRate,
          activeShortages: reportData.deficiencies.activeShortages,
          pendingComplaints: reportData.complaintsAndSuppliers.pendingOwnerComplaintsCount
        }),
        JSON.stringify(results),
        createdBy
      ]);
    } catch (err) {
      console.warn('[OutStock Monitoring Log Warn]:', err.message);
    }
  }

  return {
    success: sentCount > 0,
    dispatchId,
    sentCount,
    failedCount,
    results,
    reportData,
    message
  };
}

/**
 * شيطان جدولة الإرسال التلقائي لتقرير مراقبة نظام OutStock بتوقيت القاهرة
 */
export function startOutstockMonitoringSchedulerDaemon(db, io = null, getSettingsFromStorage = null) {
  const CHECK_INTERVAL_MS = 60 * 1000;
  console.log('⏰ [OutStock Monitoring Daemon] تم تفعيل خدمة جدولة التقرير الشامل لمراقبة نظام OutStock');
  falconSentinel.registerDaemon('outstock-monitoring-daemon', CHECK_INTERVAL_MS);

  setInterval(() => {
    falconSentinel.daemonHeartbeat('outstock-monitoring-daemon', CHECK_INTERVAL_MS);
  }, 45000);

  const checkAndDispatch = async () => {
    if (isDispatchingScheduledMonitoring || !db) return;
    try {
      falconSentinel.daemonHeartbeat('outstock-monitoring-daemon', CHECK_INTERVAL_MS);
      const config = await getOutstockMonitoringConfig(db, getSettingsFromStorage);
      if (!config.enabled) return;

      const egypt = getEgyptParts();
      const currentDate = egypt.date;
      const currentDay = new Date(`${currentDate}T12:00:00Z`).getUTCDay();
      const currentTime = `${String(egypt.hour).padStart(2, '0')}:${String(egypt.minute).padStart(2, '0')}`;

      if ((config.frequency === 'weekly' || config.frequency === 'custom_days') && !config.scheduledDays.includes(currentDay)) {
        return;
      }

      const dedupKey = `${currentDate}__${config.dispatchTime}`;
      if (inMemoryMonitoringDispatches.has(dedupKey) || config.lastDispatchedDate === currentDate) {
        return;
      }

      // فحص قاعدة البيانات لمنع التكرار عند إعادة تشغيل السيرفر
      const existingRes = await db.query(
        "SELECT id FROM public.outstock_monitoring_dispatches WHERE dispatch_date = $1 AND dispatch_type = 'scheduled' AND status = 'success' LIMIT 1",
        [currentDate]
      ).catch(() => ({ rows: [] }));
      if (existingRes.rows.length > 0) {
        inMemoryMonitoringDispatches.add(dedupKey);
        return;
      }

      const currentMins = timeToMinutes(currentTime);
      const targetMins = timeToMinutes(config.dispatchTime);
      const diff = currentMins - targetMins;
      if (diff < 0 || diff > 180) {
        return;
      }

      isDispatchingScheduledMonitoring = true;
      const res = await dispatchOutstockMonitoringReport(db, {
        rangeMode: config.reportRangeMode,
        branchId: config.branchScope,
        includedSections: config.includedSections,
        attachPdf: config.attachPdf,
        dispatchType: 'scheduled',
        createdBy: 'scheduler_daemon',
        getSettingsFromStorage
      });

      inMemoryMonitoringDispatches.add(dedupKey);
      const updated = {
        ...config,
        lastDispatchedDate: currentDate,
        lastDispatchedAt: new Date().toISOString(),
        lastStatus: res.success ? 'success' : 'failed'
      };
      await saveOutstockMonitoringConfig(db, updated, 'scheduler_daemon');

      if (io) {
        io.emit('outstock:monitoring_dispatched', {
          date: currentDate,
          sentCount: res.sentCount,
          failedCount: res.failedCount,
          healthScore: res.reportData?.meta?.healthScore
        });
      }
    } catch (err) {
      console.error('[OutStock Monitoring Daemon Error]:', err.message);
    } finally {
      isDispatchingScheduledMonitoring = false;
    }
  };

  setTimeout(checkAndDispatch, 20000);
  setInterval(checkAndDispatch, CHECK_INTERVAL_MS);
}

/**
 * معالج أوامر المالك التفاعلية عبر الواتساب (Interactive Owner OutStock Bot)
 */
export async function handleOutstockOwnerBotCommand(db, { senderPhone, message, getSettingsFromStorage = null } = {}) {
  const cleanSender = normalizePhoneEgypt(senderPhone);
  if (!cleanSender || !message) return null;

  const ownerPhones = await resolveOwnerWhatsappPhones(db, getSettingsFromStorage);
  const normalizedOwners = ownerPhones.map(normalizePhoneEgypt);
  if (!normalizedOwners.includes(cleanSender)) {
    return null; // غير مصرح إلا لأرقام المالك المسجلة
  }

  const cleanMsg = String(message).trim().toLowerCase();
  const isOutstockCmd =
    cleanMsg.includes('تقرير النواقص') ||
    cleanMsg.includes('مراقبة النظام') ||
    cleanMsg.includes('تقرير المشتريات') ||
    cleanMsg === 'النواقص' ||
    cleanMsg === 'outstock' ||
    cleanMsg === 'outstock report';

  if (!isOutstockCmd) return null;

  const rangeMode = cleanMsg.includes('أمس') || cleanMsg.includes('امس')
    ? 'yesterday'
    : (cleanMsg.includes('أسبوع') || cleanMsg.includes('اسبوع') ? 'last_7_days'
      : (cleanMsg.includes('شهر') ? 'month_to_date' : 'today'));

  const [reportData, templatesConfig] = await Promise.all([
    compileOutstockMonitoringReport(db, { rangeMode, branchId: 'all', getSettingsFromStorage }),
    getOutstockTemplatesConfigFromDb(db)
  ]);

  const replyText = formatOutstockMonitoringWhatsAppMessage(reportData, templatesConfig);
  const pdfHtml = buildOutstockMonitoringPdfHtml(reportData);
  const pdfBuffer = await renderOutstockPdfBuffer(pdfHtml);

  return {
    reply: replyText,
    pdfBase64: pdfBuffer ? pdfBuffer.toString('base64') : null,
    fileName: `OutStock_Monitoring_${reportData.meta.fromDate}_to_${reportData.meta.toDate}.pdf`
  };
}
