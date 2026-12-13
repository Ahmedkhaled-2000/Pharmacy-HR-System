/**
 * outstock-manager.js
 * نظام إدارة ومتابعة نواقص وطلبات أدوية العملاء والفروع وإدارة المشتريات (OutStock Handling System)
 * صُمم بأعلى المعايير الهندسية للمزامنة الفورية وقواعد البيانات المعزولة
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';
import QRCode from 'qrcode';
import {
  initEdaMedicationTables,
  searchEdaMedications,
  searchEdaMedicationsByBarcode,
  getMedicationsSyncStatus,
  getDrugEyeSubstitutes,
  syncOrUpdateMedications,
  updateMedicationPrice,
  bulkUpdateMedicationPrices,
  syncCatalogFromCloud,
  getPriceAuditLogs,
  addNewMedication,
  updateMedicationDetails,
  getMedicationMasterCard,
  getFinancialReportsData,
  searchActiveIngredients,
  normalizeOutstockItemType,
  SEED_EDA_DRUG_EYE_MEDICATIONS
} from './eda-drugeye-catalog.js';
import { deductStockAtomic } from './stock-manager.js';
import { enqueueWhatsAppOutbox } from './whatsapp-outbox.js';
import {
  ensureOutstockRollupAndPerfSchema,
  runSafeHistoricalBackfillAndRollupWarmup,
  syncOrderAndItemsMaterializedState,
  syncItemSlaSnapshots,
  scheduleDailyRollupRefresh,
  calculateNetBusinessMinutesFast
} from './outstock-rollup-engine.js';
import {
  OUTSTOCK_TEMPLATE_GROUPS,
  OUTSTOCK_TEMPLATE_CATALOG,
  PROCUREMENT_CONTROLLED_TEMPLATE_KEYS,
  normalizeOutstockTemplatesConfig,
  renderOutstockTemplate,
  invalidateOutstockTemplatesCache,
  getOutstockTemplatesConfigFromDb,
  resolveOwnerWhatsappPhones
} from './outstock-whatsapp-templates.js';
import {
  DEFAULT_MONITORING_SECTIONS,
  ensureOutstockMonitoringSchema,
  getOutstockMonitoringConfig,
  saveOutstockMonitoringConfig,
  compileOutstockMonitoringReport,
  formatOutstockMonitoringWhatsAppMessage,
  buildOutstockMonitoringPdfHtml,
  renderOutstockPdfBuffer,
  dispatchOutstockMonitoringReport,
  handleOutstockOwnerBotCommand
} from './outstock-monitoring-engine.js';
import {
  compileProcurementBranchOrdersReport,
  formatProcurementReportWhatsAppChunks,
  buildProcurementReportExcelBuffer,
  sendProcurementGatewayMessage
} from './outstock-procurement-reports.js';
import {
  ensureProcurementWhatsAppSchema,
  canManageProcurementRecipients,
  listProcurementRecipients,
  upsertProcurementRecipient,
  deleteProcurementRecipient,
  listProcurementSchedules,
  upsertProcurementSchedule,
  deleteProcurementSchedule,
  createDispatchAndTokens,
  dispatchProcurementReportBundle,
  renderProcurementMagicActionHtml,
  executeProcurementDecisionsAtomic,
  buildProcurementCommandsHelpMessage,
  handleIncomingProcurementWhatsAppCommand,
  startProcurementReportSchedulerDaemon,
  normalizeEgyptPhone,
  getProcurementWaBotSettings,
  saveProcurementWaBotSettings,
  PROCUREMENT_REPORT_PRESETS,
  resolveProcurementReportFilters,
  getProcurementCommandsCatalog,
  resolvePublicAppBaseUrl,
  sanitizePublicBaseUrl,
  NON_COSMETICS_PROCUREMENT_CATEGORIES
} from './outstock-procurement-wa-control.js';

// ── طابور إرسال رسائل الواتساب الذكي وتوزيع الأحمال (WhatsApp Queue & Rate Limiter) ──
const whatsAppDispatchQueue = [];
let isProcessingWhatsAppQueue = false;

async function processWhatsAppQueue() {
  if (isProcessingWhatsAppQueue) return;
  isProcessingWhatsAppQueue = true;

  while (whatsAppDispatchQueue.length > 0) {
    const item = whatsAppDispatchQueue.shift();
    try {
      const res = await dispatchSingleWhatsApp(item.params);
      item.resolve(res);
    } catch (err) {
      item.resolve(false);
    }
    // فاصل زمني ديناميكي آمن (1200ms) لمنع تصنيف الرقم كـ Spam أو إرهاق السيرفر
    await new Promise(r => setTimeout(r, 1200));
  }

  isProcessingWhatsAppQueue = false;
}

/**
 * استخلاص صلاحيات النطاق والتصنيفات الخاصة بالمستخدم الحالي بشكل موحد وآمن
 */
function resolveUserOutstockAccessFlags(user = {}, query = {}) {
  const rawRole = String(user?.role || '').toLowerCase().trim();
  const normRole = rawRole.replace(/^outstock_/, '');
  const isOwnerAdmin = (
    ['owner', 'admin', 'developer'].includes(normRole) ||
    user?.isOwner === true ||
    user?.username === 'saif'
  );
  const isOwnerOrMgr = (
    isOwnerAdmin ||
    normRole === 'procurement_manager' ||
    user?.isProcurementManager === true ||
    user?.username === 'admin-stock'
  );
  const isCosmeticsOfficer = !isOwnerOrMgr && (
    user?.permissions?.category_scope === 'cosmetics' ||
    user?.category_scope === 'cosmetics' ||
    ['cosmetics_officer', 'procurement_cosmetics'].includes(normRole) ||
    query?.category_scope === 'cosmetics' ||
    query?.categoryScope === 'cosmetics'
  );
  const isProcurementNonCosmetics = !isOwnerAdmin && !isCosmeticsOfficer && (
    ['procurement_manager', 'procurement_officer', 'procurement', 'procurement_team'].includes(normRole) ||
    user?.isProcurementManager === true ||
    user?.username === 'admin-stock'
  );
  const canViewMedicalSupplies = isOwnerOrMgr
    ? true
    : (isCosmeticsOfficer
      ? false
      : Boolean(user?.permissions?.can_view_medical_supplies ?? user?.can_view_medical_supplies));
  const canViewPaperwork = isOwnerOrMgr
    ? true
    : (isCosmeticsOfficer
      ? false
      : Boolean(user?.permissions?.can_view_paperwork ?? user?.can_view_paperwork));

  return {
    isOwnerAdmin,
    isOwnerOrMgr,
    isCosmeticsOfficer,
    isProcurementNonCosmetics,
    canViewMedicalSupplies,
    canViewPaperwork
  };
}

function buildProcurementReportActorScope(user = {}, requestedCategory = null) {
  const flags = resolveUserOutstockAccessFlags(user);
  if (flags.isCosmeticsOfficer) {
    return { role: 'cosmetics_officer', allowed_categories: ['cosmetics'] };
  }
  const cleanCat = String(requestedCategory || '').trim().toLowerCase();
  if (flags.isOwnerOrMgr && (cleanCat === 'cosmetics' || cleanCat === 'cosmetic')) {
    return { role: 'owner_observer', allowed_categories: ['cosmetics'] };
  }
  if (flags.isProcurementNonCosmetics) {
    const allowed = ['medication'];
    if (flags.canViewMedicalSupplies) allowed.push('medical_supplies');
    if (flags.canViewPaperwork) allowed.push('paperwork');
    return { role: 'procurement_manager', allowed_categories: allowed };
  }
  return null;
}

/**
 * بناء شرط SQL موحد لتصفية التصنيفات الأربعة (الدوائي / المستلزمات الطبية / الورقيات / التجميل)
 * - عند اختيار 'non_cosmetics' أو 'all' من المشتريات: يتم استبعاد مستحضرات التجميل نهائياً
 * - عند اختيار 'cosmetics' صراحة من المالك أو مدير المشتريات: يتم إظهار مستحضرات التجميل فقط
 */
function buildItemTypeSqlFilter(columnExpr, requestedFilter, accessFlags) {
  if (accessFlags?.isCosmeticsOfficer) {
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') IN ('cosmetics', 'cosmetic') `;
  }
  const cleanFilter = String(requestedFilter || '').trim().toLowerCase();
  const nonCosmGuard = accessFlags?.isProcurementNonCosmetics
    ? ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') NOT IN ('cosmetics', 'cosmetic') `
    : '';

  if (cleanFilter === 'cosmetics' || cleanFilter === 'cosmetic') {
    if (accessFlags?.isProcurementNonCosmetics && !accessFlags?.isOwnerOrMgr) {
      return ` AND 1=0 `;
    }
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') IN ('cosmetics', 'cosmetic') `;
  }
  if (cleanFilter === 'medical_supplies' || cleanFilter === 'medical_supply') {
    if (!accessFlags?.canViewMedicalSupplies) {
      return ` AND 1=0 `;
    }
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') = 'medical_supplies' `;
  }
  if (cleanFilter === 'paperwork' || cleanFilter === 'stationery' || cleanFilter === 'paper') {
    if (!accessFlags?.canViewPaperwork) {
      return ` AND 1=0 `;
    }
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') = 'paperwork' `;
  }
  if (cleanFilter === 'non_cosmetics' || cleanFilter === 'medication_supplies_paperwork' || cleanFilter === 'medication_and_supplies') {
    const allowed = ['medication'];
    if (accessFlags?.canViewMedicalSupplies) allowed.push('medical_supplies');
    if (accessFlags?.canViewPaperwork) allowed.push('paperwork');
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') IN (${allowed.map(t => `'${t}'`).join(', ')}) `;
  }
  if (cleanFilter === 'medication') {
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') = 'medication' `;
  }
  // في حالة 'all' أو عدم التحديد: استبعاد المستلزمات والورقيات ما لم تُمنح صلاحيتها + عزل التجميل عن المشتريات
  const hiddenTypes = [];
  if (accessFlags?.isProcurementNonCosmetics) hiddenTypes.push('cosmetics', 'cosmetic');
  if (!accessFlags?.canViewMedicalSupplies) hiddenTypes.push('medical_supplies');
  if (!accessFlags?.canViewPaperwork) hiddenTypes.push('paperwork');
  if (hiddenTypes.length > 0) {
    return ` AND COALESCE(NULLIF(LOWER(${columnExpr}), ''), 'medication') NOT IN (${hiddenTypes.map(t => `'${t}'`).join(', ')}) `;
  }
  return nonCosmGuard;
}

// ── موجه الجلسات المعياري الموحد لنظام الواتساب (Canonical Session Resolver) ──────
export function resolveCanonicalBranchSessionId(branchId) {
  if (!branchId) return null;
  const raw = String(branchId).trim().replace(/^branch_+/i, '');
  if (!raw || raw === 'main' || raw === 'default' || raw === 'all') return 'hr_main';
  return `branch_${raw}`;
}

async function dispatchSingleWhatsApp({
  phone,
  message,
  imageUrl = null,
  images = null,
  branchId = null,
  branchName = null,
  senderRole = null,
  preferredSessionId = null,
  strictSession = false
}) {
  if (!phone || !message) return false;
  let normalized = String(phone).replace(/\D/g, '');
  if (normalized.startsWith('01') && normalized.length === 11) {
    normalized = '2' + normalized;
  } else if (normalized.startsWith('1') && normalized.length === 10) {
    normalized = '20' + normalized;
  }
  if (normalized.length < 10) return false;

  // هرمية الجلسات الذكية: الجلسة الفعالة أولاً
  const sessionsToTry = [];
  if (preferredSessionId) {
    const prefClean = String(preferredSessionId).trim();
    if (prefClean) sessionsToTry.push(prefClean);
  } else if (senderRole === 'procurement' || senderRole === 'procurement_manager' || senderRole === 'outstock_procurement' || senderRole === 'procurement_officer') {
    sessionsToTry.push('procurement');
  } else if (branchId) {
    const sId = resolveCanonicalBranchSessionId(branchId);
    if (sId && sId !== 'hr_main') sessionsToTry.push(sId);
  }

  // واتساب الإدارة العليا hr_main يكون Fallback فقط إذا لم يكن التوجيه صارماً للفرع
  if (!strictSession && !sessionsToTry.includes('hr_main')) {
    sessionsToTry.push('hr_main');
  }

  const waUrls = [
    process.env.WHATSAPP_SERVER_URL,
    'http://hr-whatsapp-server:3100/send',
    'http://hr-whatsapp:3100/send',
    'http://127.0.0.1:3100/send'
  ].filter(Boolean);

  const bodyPayload = {
    phone: normalized,
    message: message,
    strictSession: Boolean(strictSession)
  };
  if (imageUrl) {
    bodyPayload.imageUrl = imageUrl;
  }
  if (Array.isArray(images) && images.length > 0) {
    bodyPayload.images = images;
  }

  for (const sId of sessionsToTry) {
    for (const u of waUrls) {
      try {
        const res = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...bodyPayload, sessionId: sId }),
          signal: AbortSignal.timeout(6000)
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data?.success) {
            console.log(`[OutStock WhatsApp Router] 🚀 Message successfully sent to +${normalized} via session [${sId}]`);
            return true;
          }
        }
      } catch (_) { /* intentional: safe fallback */ }
    }
  }
  return false;
}

async function sendOutstockWhatsApp(params) {
  return new Promise((resolve) => {
    whatsAppDispatchQueue.push({ params, resolve });
    processWhatsAppQueue().catch(() => { });
  });
}

const sendInternalWhatsAppAlert = async (phone, msg) => {
  return sendOutstockWhatsApp({ phone, message: msg });
};

// ── توليد توكن مصادقة آمن ──────────────────────────────────────────────────
function generateToken(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 86400 * 30 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

// ── التحقق من التوكن ───────────────────────────────────────────────────────
function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
    if (sig !== expectedSig) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function toStdDigits(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48));
}

// ── 1. تهيئة جداول النظام في قاعدة بيانات PostgreSQL ─────────────────────────
export async function initOutstockTables(db) {
  try {
    const schemaSql = `
      -- 1. جدول مستخدمي نظام النواقص (معزول عن يوزرات الرواتب)
      CREATE TABLE IF NOT EXISTS public.outstock_users (
          id VARCHAR(36) PRIMARY KEY,
          username VARCHAR(100) NOT NULL UNIQUE,
          password VARCHAR(255) NOT NULL,
          full_name VARCHAR(150) NOT NULL,
          role VARCHAR(50) NOT NULL, -- 'owner', 'procurement', 'branch'
          branch_id VARCHAR(50) NULL,
          phone VARCHAR(50) NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_users_user ON public.outstock_users (username);
      CREATE INDEX IF NOT EXISTS idx_outstock_users_branch ON public.outstock_users (branch_id);

      -- 2. جدول صلاحيات مسؤولي المشتريات المساعدين (فروع محددة)
      CREATE TABLE IF NOT EXISTS public.outstock_user_branch_access (
          id VARCHAR(36) PRIMARY KEY,
          user_id VARCHAR(36) NOT NULL REFERENCES public.outstock_users(id) ON DELETE CASCADE,
          branch_id VARCHAR(50) NOT NULL,
          assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_outstock_user_branch UNIQUE (user_id, branch_id)
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_user_branch ON public.outstock_user_branch_access (user_id, branch_id);

      -- 3. جدول فروع النواقص والمشتريات (مربوط بفروع المنظومة الرئيسية)
      CREATE TABLE IF NOT EXISTS public.outstock_branches (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          code VARCHAR(50) NULL,
          phone VARCHAR(50) NULL,
          whatsapp_phone VARCHAR(50) NULL,
          address TEXT NULL,
          username VARCHAR(100) NULL,
          password VARCHAR(255) NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 4. جدول العملاء المسجلين (رقم الواتساب فريد قطيعاً)
      CREATE TABLE IF NOT EXISTS public.outstock_customers (
          id VARCHAR(36) PRIMARY KEY,
          customer_code VARCHAR(50) NOT NULL UNIQUE,
          full_name VARCHAR(150) NOT NULL,
          whatsapp_phone VARCHAR(30) NOT NULL UNIQUE,
          landline_phone VARCHAR(30) NULL,
          address TEXT NULL,
          primary_branch_id VARCHAR(50) NOT NULL,
          notes TEXT NULL,
          total_orders_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_cust_phone ON public.outstock_customers (whatsapp_phone);
      CREATE INDEX IF NOT EXISTS idx_outstock_cust_name ON public.outstock_customers (full_name);
      CREATE INDEX IF NOT EXISTS idx_outstock_cust_branch ON public.outstock_customers (primary_branch_id);

      -- 5. جدول طلبات العملاء الرئيسية
      CREATE TABLE IF NOT EXISTS public.outstock_orders (
          id VARCHAR(36) PRIMARY KEY,
          order_number VARCHAR(50) NOT NULL UNIQUE,
          branch_id VARCHAR(50) NOT NULL,
          customer_id VARCHAR(36) NOT NULL REFERENCES public.outstock_customers(id) ON DELETE RESTRICT,
          total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          paid_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          remaining_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          discount_type VARCHAR(20) NOT NULL DEFAULT 'none',
          discount_value NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          net_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          order_status VARCHAR(50) NOT NULL DEFAULT 'pending_procurement',
          expected_pickup_date DATE NULL,
          expected_pickup_time VARCHAR(50) NULL,
          responsible_pharmacist VARCHAR(100) NOT NULL,
          customer_notes TEXT NULL,
          barcode_data VARCHAR(100) NOT NULL,
          delivered_at TIMESTAMPTZ NULL,
          whatsapp_notified_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_orders_branch ON public.outstock_orders (branch_id, order_status);
      CREATE INDEX IF NOT EXISTS idx_outstock_orders_cust ON public.outstock_orders (customer_id);
      CREATE INDEX IF NOT EXISTS idx_outstock_orders_barcode ON public.outstock_orders (barcode_data);
      CREATE INDEX IF NOT EXISTS idx_outstock_orders_status ON public.outstock_orders (order_status);

      -- 6. جدول بنود الأدوية بالطلب
      CREATE TABLE IF NOT EXISTS public.outstock_order_items (
          id VARCHAR(36) PRIMARY KEY,
          order_id VARCHAR(36) NOT NULL REFERENCES public.outstock_orders(id) ON DELETE CASCADE,
          medication_name VARCHAR(255) NOT NULL,
          unit_type VARCHAR(20) NOT NULL DEFAULT 'pack', -- 'pack', 'strip'
          quantity INTEGER NOT NULL DEFAULT 1,
          unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          total_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          item_status VARCHAR(50) NOT NULL DEFAULT 'pending',
          procurement_notes TEXT NULL,
          pruned_from_bill BOOLEAN NOT NULL DEFAULT false,
          pruned_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_items_order ON public.outstock_order_items (order_id);
      CREATE INDEX IF NOT EXISTS idx_outstock_items_med ON public.outstock_order_items (medication_name);
      CREATE INDEX IF NOT EXISTS idx_outstock_items_status ON public.outstock_order_items (item_status);

      -- 7. جدول أدوية النواقص والعملاء المرتبطين
      CREATE TABLE IF NOT EXISTS public.outstock_deficiencies (
          id VARCHAR(36) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          medication_name VARCHAR(255) NOT NULL,
          unit_type VARCHAR(20) NOT NULL DEFAULT 'pack',
          customer_id VARCHAR(36) NOT NULL REFERENCES public.outstock_customers(id) ON DELETE CASCADE,
          original_order_id VARCHAR(36) NOT NULL REFERENCES public.outstock_orders(id) ON DELETE CASCADE,
          original_item_id VARCHAR(36) NOT NULL REFERENCES public.outstock_order_items(id) ON DELETE CASCADE,
          requested_quantity INTEGER NOT NULL DEFAULT 1,
          status VARCHAR(50) NOT NULL DEFAULT 'market_shortage',
          restocked_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_defic_branch ON public.outstock_deficiencies (branch_id);
      CREATE INDEX IF NOT EXISTS idx_outstock_defic_med ON public.outstock_deficiencies (medication_name);
      CREATE INDEX IF NOT EXISTS idx_outstock_defic_cust ON public.outstock_deficiencies (customer_id);

      -- 8. جدول رصيد أصناف النواقص المستلمة بالفرع
      CREATE TABLE IF NOT EXISTS public.outstock_branch_stock (
          id VARCHAR(120) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          medication_name VARCHAR(255) NOT NULL,
          unit_type VARCHAR(20) NOT NULL DEFAULT 'pack',
          available_quantity INTEGER NOT NULL DEFAULT 0,
          delivered_quantity INTEGER NOT NULL DEFAULT 0,
          unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          last_procured_at TIMESTAMPTZ NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_outstock_branch_stock UNIQUE (branch_id, medication_name, unit_type)
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_stock_branch ON public.outstock_branch_stock (branch_id);

      -- 9. جدول سجل الرقابة والعمليات
      CREATE TABLE IF NOT EXISTS public.outstock_audit_logs (
          id BIGSERIAL PRIMARY KEY,
          user_id VARCHAR(36) NULL,
          username VARCHAR(100) NULL,
          branch_id VARCHAR(50) NULL,
          action_type VARCHAR(100) NOT NULL,
          action VARCHAR(100) NULL,
          target_entity VARCHAR(50) NOT NULL,
          target_id VARCHAR(100) NOT NULL,
          entity_type VARCHAR(50) NULL,
          entity_id VARCHAR(100) NULL,
          details JSONB NULL,
          details_json JSONB NULL,
          performed_by_code VARCHAR(50) NULL,
          performed_by_name VARCHAR(100) NULL,
          client_ip VARCHAR(45) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_audit_created ON public.outstock_audit_logs (created_at DESC);

      -- 10. جدول إعدادات نظام النواقص وهوية الصيدلية والشعار
      CREATE TABLE IF NOT EXISTS public.outstock_settings (
          setting_key VARCHAR(100) PRIMARY KEY,
          setting_value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 11. جدول مبيعات الفروع المباشرة للطلبات المسلمة والتحصيل اليومي
      CREATE TABLE IF NOT EXISTS public.outstock_branch_sales (
          id VARCHAR(100) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          order_id VARCHAR(100) NOT NULL,
          customer_name VARCHAR(150) NULL,
          customer_phone VARCHAR(50) NULL,
          total_order_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
          advance_deposit NUMERIC(12, 2) NOT NULL DEFAULT 0,
          remaining_collected NUMERIC(12, 2) NOT NULL DEFAULT 0,
          net_collected_now NUMERIC(12, 2) NOT NULL DEFAULT 0,
          payment_method VARCHAR(50) NOT NULL DEFAULT 'cash',
          collected_by VARCHAR(100) NULL,
          receipt_number VARCHAR(100) NULL,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_branch_sales_branch ON public.outstock_branch_sales (branch_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_outstock_branch_sales_order ON public.outstock_branch_sales (order_id);

      -- 12. جدول الموردين وحسابات الأجل والليمت
      CREATE TABLE IF NOT EXISTS public.outstock_suppliers (
          id VARCHAR(36) PRIMARY KEY,
          supplier_code VARCHAR(50) NOT NULL UNIQUE,
          name VARCHAR(200) NOT NULL,
          phone VARCHAR(50) NULL,
          address TEXT NULL,
          account_type VARCHAR(20) NOT NULL DEFAULT 'credit', -- 'credit', 'cash'
          credit_limit NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          credit_duration_days INTEGER NOT NULL DEFAULT 30,
          credit_duration_text VARCHAR(100) NULL,
          google_drive_folder_id VARCHAR(150) NULL,
          google_drive_folder_url TEXT NULL,
          notes TEXT NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_supp_code ON public.outstock_suppliers (supplier_code);
      CREATE INDEX IF NOT EXISTS idx_outstock_supp_name ON public.outstock_suppliers (name);

      -- 13. جدول فواتير الموردين والربط مع Google Drive
      CREATE TABLE IF NOT EXISTS public.outstock_supplier_invoices (
          id VARCHAR(36) PRIMARY KEY,
          invoice_number VARCHAR(100) NOT NULL,
          supplier_id VARCHAR(36) NOT NULL REFERENCES public.outstock_suppliers(id) ON DELETE RESTRICT,
          invoice_date DATE NOT NULL,
          due_date DATE NULL,
          subtotal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          net_total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          payment_status VARCHAR(50) NOT NULL DEFAULT 'unpaid',
          entry_mode VARCHAR(30) NOT NULL DEFAULT 'manual', -- 'ai_vision', 'excel', 'manual'
          drive_file_id VARCHAR(150) NULL,
          drive_file_url TEXT NULL,
          drive_file_name VARCHAR(255) NULL,
          recorded_by VARCHAR(100) NULL,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_supplier_invoice UNIQUE (supplier_id, invoice_number)
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_invoices_supp ON public.outstock_supplier_invoices (supplier_id);
      CREATE INDEX IF NOT EXISTS idx_outstock_invoices_date ON public.outstock_supplier_invoices (invoice_date);

      -- 14. جدول بنود فواتير الموردين
      CREATE TABLE IF NOT EXISTS public.outstock_supplier_invoice_items (
          id VARCHAR(36) PRIMARY KEY,
          invoice_id VARCHAR(36) NOT NULL REFERENCES public.outstock_supplier_invoices(id) ON DELETE CASCADE,
          medication_name VARCHAR(255) NOT NULL,
          quantity INTEGER NOT NULL DEFAULT 1,
          unit_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
          total_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          public_price NUMERIC(12, 2) NULL,
          expiry_date VARCHAR(20) NULL,
          batch_number VARCHAR(50) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_inv_items ON public.outstock_supplier_invoice_items (invoice_id);
      CREATE INDEX IF NOT EXISTS idx_outstock_inv_med ON public.outstock_supplier_invoice_items (medication_name);

      -- 15. جدول سداد مطالبات الموردين
      CREATE TABLE IF NOT EXISTS public.outstock_supplier_payments (
          id VARCHAR(36) PRIMARY KEY,
          supplier_id VARCHAR(36) NOT NULL REFERENCES public.outstock_suppliers(id) ON DELETE RESTRICT,
          invoice_id VARCHAR(36) NULL REFERENCES public.outstock_supplier_invoices(id) ON DELETE SET NULL,
          payment_amount NUMERIC(14, 2) NOT NULL,
          payment_date DATE NOT NULL,
          payment_method VARCHAR(50) NOT NULL DEFAULT 'cash',
          reference_number VARCHAR(100) NULL,
          paid_by VARCHAR(100) NULL,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 16. جدول مسحوبات الفروع
      CREATE TABLE IF NOT EXISTS public.outstock_branch_withdrawals (
          id VARCHAR(36) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          supplier_id VARCHAR(36) NULL REFERENCES public.outstock_suppliers(id) ON DELETE SET NULL,
          invoice_id VARCHAR(36) NULL REFERENCES public.outstock_supplier_invoices(id) ON DELETE SET NULL,
          month_period VARCHAR(7) NOT NULL, -- 'YYYY-MM'
          withdrawal_date DATE NOT NULL,
          amount NUMERIC(14, 2) NOT NULL,
          invoices_count INTEGER NOT NULL DEFAULT 1,
          recorded_by VARCHAR(100) NULL,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_withd_branch ON public.outstock_branch_withdrawals (branch_id, month_period);
      ALTER TABLE public.outstock_branch_withdrawals ADD COLUMN IF NOT EXISTS items_count INTEGER DEFAULT 1;

      -- 17. جدول طلبات الاستعلام وتعديل وإضافة الأصناف بين الفروع والمشتريات
      CREATE TABLE IF NOT EXISTS public.outstock_medication_requests (
          id VARCHAR(36) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          request_type VARCHAR(30) NOT NULL, -- 'inquiry', 'correction', 'new_item'
          medication_name VARCHAR(255) NOT NULL,
          medication_id VARCHAR(100) NULL,
          requested_data JSONB NULL,
          pharmacist_notes TEXT NULL,
          submitted_by VARCHAR(100) NOT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'pending', -- 'pending', 'replied', 'approved', 'rejected'
          procurement_reply JSONB NULL,
          replied_by VARCHAR(100) NULL,
          replied_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS item_type VARCHAR(50) DEFAULT 'medication';
      CREATE INDEX IF NOT EXISTS idx_outstock_med_req_branch ON public.outstock_medication_requests (branch_id, status);
      CREATE INDEX IF NOT EXISTS idx_outstock_med_req_item_type ON public.outstock_medication_requests (item_type);
      ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS item_type VARCHAR(50) DEFAULT 'medication';
      CREATE INDEX IF NOT EXISTS idx_outstock_med_item_type ON public.outstock_medications (item_type);

      -- 18. جدول إعدادات وجلسة بوابة i'SUPPLY المستقلة
      CREATE TABLE IF NOT EXISTS public.outstock_isupply_config (
          id VARCHAR(50) PRIMARY KEY DEFAULT 'default',
          pharmacy_name VARCHAR(200) NULL,
          pharmacy_code VARCHAR(100) NULL,
          account_phone VARCHAR(50) NULL,
          auth_token TEXT NULL,
          session_cookie TEXT NULL,
          is_connected BOOLEAN NOT NULL DEFAULT false,
          auto_sync_enabled BOOLEAN NOT NULL DEFAULT true,
          last_sync_at TIMESTAMPTZ NULL,
          last_sync_status VARCHAR(50) NULL,
          last_sync_message TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 19. جدول أسعار وعروض الموزعين الحية من منصة i'SUPPLY
      CREATE TABLE IF NOT EXISTS public.outstock_isupply_market_feeds (
          id VARCHAR(50) PRIMARY KEY,
          medication_name VARCHAR(255) NOT NULL,
          barcode VARCHAR(50) NULL,
          public_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          best_distributor_name VARCHAR(150) NULL,
          best_discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
          best_buy_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          distributors_data JSONB NOT NULL DEFAULT '[]'::jsonb,
          stock_status VARCHAR(50) NOT NULL DEFAULT 'in_stock',
          quota_limit INTEGER NULL,
          bonus_info VARCHAR(150) NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_isupply_feeds_med ON public.outstock_isupply_market_feeds (medication_name);

      -- 20. جدول الحدود الائتمانية الشهرية للموردين
      CREATE TABLE IF NOT EXISTS public.outstock_supplier_monthly_limits (
          id VARCHAR(36) PRIMARY KEY,
          supplier_id VARCHAR(36) NOT NULL REFERENCES public.outstock_suppliers(id) ON DELETE CASCADE,
          month_period VARCHAR(7) NOT NULL, -- 'YYYY-MM'
          credit_limit NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
          credit_term_days INTEGER DEFAULT 30,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_supp_month UNIQUE (supplier_id, month_period)
      );
      CREATE INDEX IF NOT EXISTS idx_supp_month_period ON public.outstock_supplier_monthly_limits (month_period);

      -- 21. جدول استلام الطلبيات من الموردين
      CREATE TABLE IF NOT EXISTS public.outstock_order_receipts (
          id VARCHAR(36) PRIMARY KEY,
          supplier_id VARCHAR(36) NOT NULL REFERENCES public.outstock_suppliers(id) ON DELETE RESTRICT,
          invoice_number VARCHAR(100) NOT NULL,
          receipt_date DATE NOT NULL,
          receiving_employee_code VARCHAR(50) NOT NULL,
          receiving_employee_name VARCHAR(150) NOT NULL,
          items_count INTEGER NOT NULL DEFAULT 0,
          total_quantity INTEGER NOT NULL DEFAULT 0,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_order_rec_supp ON public.outstock_order_receipts (supplier_id);
      CREATE INDEX IF NOT EXISTS idx_order_rec_date ON public.outstock_order_receipts (receipt_date);
      CREATE INDEX IF NOT EXISTS idx_order_rec_inv ON public.outstock_order_receipts (invoice_number);
      CREATE INDEX IF NOT EXISTS idx_order_rec_emp ON public.outstock_order_receipts (receiving_employee_code);

      -- 22. جدول أصناف الطلبيات المستلمة
      CREATE TABLE IF NOT EXISTS public.outstock_order_receipt_items (
          id VARCHAR(36) PRIMARY KEY,
          order_receipt_id VARCHAR(36) NOT NULL REFERENCES public.outstock_order_receipts(id) ON DELETE CASCADE,
          medication_id VARCHAR(100) NULL,
          medication_name VARCHAR(255) NOT NULL,
          trade_name_en VARCHAR(255) NULL,
          barcode VARCHAR(100) NULL,
          unit_name VARCHAR(50) DEFAULT 'علبة',
          quantity_received INTEGER NOT NULL DEFAULT 1,
          public_price NUMERIC(12, 2) NULL,
          batch_number VARCHAR(50) NULL,
          expiry_date VARCHAR(20) NULL,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_order_rec_items_rec ON public.outstock_order_receipt_items (order_receipt_id);
      CREATE INDEX IF NOT EXISTS idx_order_rec_items_med ON public.outstock_order_receipt_items (medication_name);
      CREATE INDEX IF NOT EXISTS idx_order_rec_items_bar ON public.outstock_order_receipt_items (barcode);

      -- 30. جدول إعدادات ربط منظومة PharmaFly لكل فرع
      CREATE TABLE IF NOT EXISTS public.outstock_pharmafly_config (
          branch_id VARCHAR(50) PRIMARY KEY,
          api_key VARCHAR(100) NOT NULL UNIQUE,
          is_enabled BOOLEAN NOT NULL DEFAULT true,
          last_sync_at TIMESTAMPTZ NULL,
          last_sync_status VARCHAR(50) NOT NULL DEFAULT 'idle',
          last_sync_message TEXT NULL,
          stock_items_count INTEGER NOT NULL DEFAULT 0,
          invoices_count INTEGER NOT NULL DEFAULT 0,
          agent_version VARCHAR(50) NULL,
          ip_address VARCHAR(50) NULL,
          sync_interval_minutes INTEGER NOT NULL DEFAULT 15,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pharmafly_cfg_key ON public.outstock_pharmafly_config (api_key);

      -- 31. جدول مخزون وأرصدة الفروع المسحوبة من PharmaFly
      CREATE TABLE IF NOT EXISTS public.outstock_pharmafly_branch_stock (
          id VARCHAR(120) PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          item_code VARCHAR(100) NULL,
          barcode VARCHAR(100) NULL,
          trade_name_ar VARCHAR(255) NOT NULL,
          trade_name_en VARCHAR(255) NULL,
          public_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          buy_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          quantity_units NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          quantity_packs NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          pack_size INTEGER NOT NULL DEFAULT 1,
          batch_number VARCHAR(100) NULL,
          expiry_date VARCHAR(50) NULL,
          location_shelf VARCHAR(100) NULL,
          raw_data JSONB NULL,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pharmafly_stock_branch ON public.outstock_pharmafly_branch_stock (branch_id);
      CREATE INDEX IF NOT EXISTS idx_pharmafly_stock_barcode ON public.outstock_pharmafly_branch_stock (barcode);
      CREATE INDEX IF NOT EXISTS idx_pharmafly_stock_ar ON public.outstock_pharmafly_branch_stock (trade_name_ar);
      CREATE INDEX IF NOT EXISTS idx_pharmafly_stock_en ON public.outstock_pharmafly_branch_stock (trade_name_en);

      -- 32. جدول سجلات مزامنة PharmaFly
      CREATE TABLE IF NOT EXISTS public.outstock_pharmafly_sync_logs (
          id SERIAL PRIMARY KEY,
          branch_id VARCHAR(50) NOT NULL,
          sync_type VARCHAR(50) NOT NULL DEFAULT 'full',
          status VARCHAR(50) NOT NULL,
          items_synced INTEGER NOT NULL DEFAULT 0,
          invoices_synced INTEGER NOT NULL DEFAULT 0,
          message TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pharmafly_logs_branch ON public.outstock_pharmafly_sync_logs (branch_id, created_at DESC);

      -- 22. جدول أرشيف النسخ الاحتياطية لنظام النواقص والمشتريات (تأمين تلقائي قبل التصفير)
      CREATE TABLE IF NOT EXISTS public.outstock_backup_archives (
          id VARCHAR(60) PRIMARY KEY,
          backup_name VARCHAR(255) NOT NULL,
          backup_scope VARCHAR(50) NOT NULL DEFAULT 'full_operational',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_by VARCHAR(100) NOT NULL,
          total_records INTEGER NOT NULL DEFAULT 0,
          file_path TEXT NULL,
          file_size_bytes BIGINT NOT NULL DEFAULT 0,
          row_counts_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          backup_data JSONB NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outstock_backups_created ON public.outstock_backup_archives (created_at DESC);

      -- 23. جدول فواتير ومبيعات نظام نقاط البيع الصيدلي (PharmaOS POS Sales)
      CREATE TABLE IF NOT EXISTS public.pharma_pos_sales (
          id VARCHAR(100) PRIMARY KEY,
          invoice_number VARCHAR(100) NOT NULL,
          idempotency_key VARCHAR(150) UNIQUE,
          branch_id VARCHAR(50) NOT NULL,
          branch_name VARCHAR(150) NULL,
          cashier_id VARCHAR(100) NULL,
          cashier_name VARCHAR(150) NULL,
          employee_code VARCHAR(50) NULL,
          employee_name VARCHAR(150) NULL,
          invoice_type VARCHAR(50) NOT NULL DEFAULT 'otc', -- 'otc', 'rx', 'customer_order', 'delivery'
          payment_method VARCHAR(50) NOT NULL DEFAULT 'cash',
          total_amount NUMERIC NOT NULL DEFAULT 0,
          discount_amount NUMERIC NOT NULL DEFAULT 0,
          discount_type VARCHAR(20) DEFAULT 'percentage',
          paid_amount NUMERIC NOT NULL DEFAULT 0,
          change_amount NUMERIC NOT NULL DEFAULT 0,
          items_count INTEGER NOT NULL DEFAULT 0,
          customer_id VARCHAR(100) NULL,
          customer_name VARCHAR(150) NULL,
          customer_phone VARCHAR(50) NULL,
          delivery_details JSONB NULL,
          rx_image TEXT NULL,
          sale_data JSONB NOT NULL,
          synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_sales_branch ON public.pharma_pos_sales (branch_id);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_inv_num ON public.pharma_pos_sales (invoice_number);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_type ON public.pharma_pos_sales (invoice_type);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_emp ON public.pharma_pos_sales (employee_code);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_created ON public.pharma_pos_sales (created_at DESC);
    `;

    await db.query(schemaSql);
    console.log('✅ [OutStock Engine] تم إنشاء والتحقق من جداول نظام النواقص والمشتريات و iSupply و PharmaFly واستلام الطلبيات بنجاح.');

    // التحقق من أعمدة طريقة التسليم بالطلب
    try {
      await db.query(`
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS delivery_type VARCHAR(50) DEFAULT 'branch_pickup';
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS delivery_target_branch VARCHAR(100) NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS delivery_target_branch_id VARCHAR(50) NULL;
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_delivery_target ON public.outstock_orders (delivery_target_branch_id, delivery_type);
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS order_category VARCHAR(30) DEFAULT 'medication';
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS order_receiver_code VARCHAR(50) NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS order_receiver_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS delivered_by_code VARCHAR(50) NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS delivered_by_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS payment_splits JSONB NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS medication_image_url TEXT NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS order_type VARCHAR(30) DEFAULT 'customer';
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS branch_request_reason TEXT NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS sent_to_procurement_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS procurement_replied_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS procurement_replied_by VARCHAR(150) NULL;
        ALTER TABLE public.outstock_orders ALTER COLUMN customer_id DROP NOT NULL;

        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS item_type VARCHAR(30) DEFAULT 'medication';
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS notes TEXT;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS sent_to_procurement_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS procurement_replied_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS procurement_replied_by VARCHAR(150) NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS delivered_by VARCHAR(150) NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS is_price_estimated BOOLEAN DEFAULT false;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS price_min NUMERIC(10, 2) NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS price_max NUMERIC(10, 2) NULL;

        CREATE INDEX IF NOT EXISTS idx_outstock_items_type ON public.outstock_order_items (item_type);
        CREATE INDEX IF NOT EXISTS idx_outstock_items_proc_reply ON public.outstock_order_items (procurement_replied_at);
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_type_branch ON public.outstock_orders (order_type, branch_id);

        -- فهارس تسريع الأداء الفائقة لنظام النواقص والمشتريات
        CREATE INDEX IF NOT EXISTS idx_outstock_items_proc_perf ON public.outstock_order_items (item_status, item_type, order_id) WHERE pruned_from_bill = false;
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_active_perf ON public.outstock_orders (order_status, branch_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_transferred_perf ON public.outstock_orders (delivery_type, delivery_target_branch_id, branch_id) WHERE delivery_type = 'other_branch_pickup';

        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS item_type VARCHAR(30) DEFAULT 'medication';
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS image_url TEXT NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS brand VARCHAR(150) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS target_skin_type VARCHAR(100) NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS usage_instructions TEXT NULL;
        ALTER TABLE public.outstock_medications ADD COLUMN IF NOT EXISTS estimated_cost_price NUMERIC(10, 2) NULL;
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_item_type ON public.outstock_medications (item_type);

        ALTER TABLE public.outstock_users ADD COLUMN IF NOT EXISTS permissions JSONB DEFAULT '{}';
        ALTER TABLE public.outstock_users ADD COLUMN IF NOT EXISTS created_by VARCHAR(36) NULL;

        ALTER TABLE public.outstock_branch_sales ADD COLUMN IF NOT EXISTS payment_splits JSONB NULL;
        ALTER TABLE public.outstock_branch_sales ADD COLUMN IF NOT EXISTS collected_by_code VARCHAR(50) NULL;

        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS employee_code VARCHAR(50) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS employee_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS attachment_url TEXT NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS attachment_name TEXT NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS customer_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(50) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS customer_address TEXT NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS customer_id VARCHAR(36) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC(10,2) DEFAULT 0.00;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50) DEFAULT 'cash';
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS requested_quantity INTEGER DEFAULT 1;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS requested_unit VARCHAR(20) DEFAULT 'pack';
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS converted_order_id VARCHAR(36) NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS whatsapp_notified_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_medication_requests ADD COLUMN IF NOT EXISTS is_read_by_branch BOOLEAN DEFAULT false;

        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS warehouse_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS distributor_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS trade_name_en VARCHAR(255) NULL;
        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS trade_name_ar VARCHAR(255) NULL;
        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS barcode VARCHAR(100) NULL;
        ALTER TABLE public.outstock_isupply_market_feeds ADD COLUMN IF NOT EXISTS pack_size INT DEFAULT 1;

        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS items_count INTEGER DEFAULT 1;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS invoice_file_data TEXT NULL;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS recorded_by_code VARCHAR(50) NULL;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS source_system VARCHAR(50) DEFAULT 'manual';
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS external_invoice_id VARCHAR(100) NULL;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS branch_id VARCHAR(50) NULL;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(14, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_supplier_invoices ADD COLUMN IF NOT EXISTS payment_terms VARCHAR(100) NULL;

        ALTER TABLE public.outstock_branch_withdrawals ADD COLUMN IF NOT EXISTS items_count INTEGER DEFAULT 1;
        ALTER TABLE public.outstock_branch_withdrawals ADD COLUMN IF NOT EXISTS invoice_file_data TEXT NULL;
        ALTER TABLE public.outstock_branch_withdrawals ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS zone VARCHAR(100) NULL;
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS wallet_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS has_complaint BOOLEAN DEFAULT false;
        ALTER TABLE public.outstock_orders ADD COLUMN IF NOT EXISTS complaint_notes TEXT NULL;
        ALTER TABLE public.outstock_orders ALTER COLUMN customer_id DROP NOT NULL;

        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS image_url TEXT NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS item_link TEXT NULL;

        CREATE TABLE IF NOT EXISTS public.outstock_customer_wallet_transactions (
          id VARCHAR(64) PRIMARY KEY,
          customer_id VARCHAR(36) NOT NULL REFERENCES public.outstock_customers(id) ON DELETE CASCADE,
          order_id VARCHAR(36) NULL,
          transaction_type VARCHAR(50) NOT NULL,
          amount NUMERIC(10, 2) NOT NULL,
          previous_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          new_balance NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          notes TEXT NULL,
          created_by_code VARCHAR(50) NULL,
          created_by_name VARCHAR(100) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_outstock_wallet_cust ON public.outstock_customer_wallet_transactions (customer_id);

        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS contacted_customer_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS contacted_by VARCHAR(100) NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS contact_notes TEXT NULL;
        ALTER TABLE public.outstock_deficiencies ALTER COLUMN customer_id DROP NOT NULL;
        ALTER TABLE public.outstock_deficiencies ALTER COLUMN original_order_id DROP NOT NULL;
        ALTER TABLE public.outstock_deficiencies ALTER COLUMN original_item_id DROP NOT NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS barcode VARCHAR(100) NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS notes TEXT NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS registered_by VARCHAR(100) NULL;
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS source VARCHAR(50) DEFAULT 'order';
        ALTER TABLE public.outstock_deficiencies ADD COLUMN IF NOT EXISTS item_type VARCHAR(50) DEFAULT 'medication';
        CREATE INDEX IF NOT EXISTS idx_outstock_defic_item_type ON public.outstock_deficiencies (item_type);
        ALTER TABLE public.outstock_branches ADD COLUMN IF NOT EXISTS whatsapp_phone VARCHAR(50) NULL;

        CREATE TABLE IF NOT EXISTS public.outstock_order_complaints (
          id VARCHAR(64) PRIMARY KEY,
          order_id VARCHAR(64) NOT NULL,
          order_number VARCHAR(50),
          branch_id VARCHAR(64) NOT NULL,
          branch_name VARCHAR(150),
          complaint_type VARCHAR(64) NOT NULL,
          pharmacist_name VARCHAR(128),
          notes TEXT,
          order_created_at TIMESTAMPTZ,
          procurement_replied_at TIMESTAMPTZ,
          status VARCHAR(32) DEFAULT 'pending',
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_outstock_complaints_order ON public.outstock_order_complaints (order_id);
        CREATE INDEX IF NOT EXISTS idx_outstock_complaints_branch ON public.outstock_order_complaints (branch_id);
        CREATE INDEX IF NOT EXISTS idx_outstock_complaints_status ON public.outstock_order_complaints (status);

        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS procurement_reply TEXT;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS procurement_replied_at TIMESTAMPTZ;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS procurement_responder_name VARCHAR(128);
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS owner_reply TEXT;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS owner_replied_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS owner_responder_name VARCHAR(128) NULL;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS order_type VARCHAR(30) DEFAULT 'customer';
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS procurement_seen_owner_reply_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS branch_seen_updates_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS messages_thread JSONB DEFAULT '[]'::jsonb;
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS item_id VARCHAR(64);
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS medication_name VARCHAR(255);
        ALTER TABLE public.outstock_order_complaints ADD COLUMN IF NOT EXISTS selected_items JSONB NULL;
        CREATE INDEX IF NOT EXISTS idx_outstock_complaints_order_type ON public.outstock_order_complaints (order_type);

        -- 1. ترقية جدول العملاء لدعم الخصم التلقائي المشروط
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS discount_type VARCHAR(20) DEFAULT 'none';
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS discount_value NUMERIC(10, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(10, 2) DEFAULT 0.00;
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS discount_scope VARCHAR(50) DEFAULT 'all';
        ALTER TABLE public.outstock_customers ADD COLUMN IF NOT EXISTS eligible_items JSONB NULL;

        -- 2. ترقية جدول حركات المحفظة لدعم التوثيق والأمان والوسائل
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS branch_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS employee_code VARCHAR(50) NOT NULL DEFAULT 'SYSTEM';
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS employee_name VARCHAR(150) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS verification_method VARCHAR(30) DEFAULT 'employee_code';
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS otp_code VARCHAR(10) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS qr_token VARCHAR(128) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS receipt_number VARCHAR(64) NULL;
        ALTER TABLE public.outstock_customer_wallet_transactions ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50) DEFAULT 'cash';

        -- 3. إنشاء جدول مرتجعات طلبات العملاء (Customer Order Returns)
        CREATE TABLE IF NOT EXISTS public.outstock_order_returns (
          id VARCHAR(64) PRIMARY KEY,
          order_id VARCHAR(64) NOT NULL REFERENCES public.outstock_orders(id) ON DELETE CASCADE,
          order_number VARCHAR(50) NOT NULL,
          branch_id VARCHAR(64) NOT NULL,
          branch_name VARCHAR(150),
          customer_id VARCHAR(64) NULL REFERENCES public.outstock_customers(id) ON DELETE SET NULL,
          customer_name VARCHAR(150),
          customer_phone VARCHAR(50),
          return_type VARCHAR(30) NOT NULL,
          items JSONB NOT NULL,
          total_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          down_payment_refund NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          general_return_reason TEXT NOT NULL,
          refund_destination VARCHAR(30) DEFAULT 'wallet',
          created_by_code VARCHAR(50) NOT NULL,
          created_by_name VARCHAR(150) NOT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'pending_procurement',
          procurement_replied_at TIMESTAMPTZ NULL,
          procurement_replied_by VARCHAR(150) NULL,
          procurement_rejection_reason TEXT NULL,
          wallet_credited BOOLEAN DEFAULT false,
          wallet_transaction_id VARCHAR(64) NULL,
          whatsapp_owner_notified_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS idx_outstock_returns_branch ON public.outstock_order_returns(branch_id, status);
        CREATE INDEX IF NOT EXISTS idx_outstock_returns_order ON public.outstock_order_returns(order_id);
        CREATE INDEX IF NOT EXISTS idx_outstock_returns_status ON public.outstock_order_returns(status);

        -- 4. ترقية جدول بنود الطلبات لدعم تعديل الكميات وملاحظات المشتريات والبدائل المقترحة وتوقيت كل مرحلة قرار
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS original_quantity INTEGER NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS procurement_modified_qty BOOLEAN DEFAULT FALSE;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS procurement_notes TEXT NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS suggested_substitutes JSONB DEFAULT '[]'::jsonb;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS in_preparation_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS in_preparation_by VARCHAR(150) NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS final_decision_at TIMESTAMPTZ NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS final_decision_by VARCHAR(150) NULL;
        ALTER TABLE public.outstock_order_items ADD COLUMN IF NOT EXISTS medication_id VARCHAR(100) NULL;

        -- 4.1 جدول أحداث وخط زمن قرارات الأصناف (Append-Only Item Timeline)
        CREATE TABLE IF NOT EXISTS public.outstock_order_item_events (
          id BIGSERIAL PRIMARY KEY,
          order_id VARCHAR(36) NOT NULL REFERENCES public.outstock_orders(id) ON DELETE CASCADE,
          item_id VARCHAR(36) NOT NULL REFERENCES public.outstock_order_items(id) ON DELETE CASCADE,
          branch_id VARCHAR(50) NULL,
          from_status VARCHAR(50) NULL,
          to_status VARCHAR(50) NOT NULL,
          actor_name VARCHAR(150) NULL,
          actor_code VARCHAR(50) NULL,
          notes TEXT NULL,
          metadata JSONB NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_item_events_item_time ON public.outstock_order_item_events (item_id, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_item_events_order ON public.outstock_order_item_events (order_id, created_at DESC);

        -- 4.2 ترحيل آمن غير متلف للطوابع الزمنية التاريخية دون المساس بالبيانات المسجلة مسبقاً
        UPDATE public.outstock_order_items
        SET in_preparation_at = procurement_replied_at,
            in_preparation_by = procurement_replied_by
        WHERE item_status = 'in_preparation'
          AND in_preparation_at IS NULL
          AND procurement_replied_at IS NOT NULL;

        UPDATE public.outstock_order_items
        SET final_decision_at = COALESCE(procurement_replied_at, delivered_at, updated_at),
            final_decision_by = COALESCE(final_decision_by, procurement_replied_by, delivered_by)
        WHERE item_status IN ('available_by_procurement', 'available', 'delivered', 'unavailable_in_market', 'unavailable', 'restocked')
          AND final_decision_at IS NULL
          AND COALESCE(procurement_replied_at, delivered_at) IS NOT NULL;

        -- 5. توسيع حقل معرف رصيد الفرع وإضافة سعر الوحدة لمنع أخطاء الاستعلامات
        ALTER TABLE public.outstock_branch_stock ALTER COLUMN id TYPE VARCHAR(120);
        ALTER TABLE public.outstock_branch_stock ADD COLUMN IF NOT EXISTS unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00;

        -- 5.1 مزامنة تصنيف الأصناف التاريخية بجدول النواقص لمنع تسرب الأدوية لمسؤول التجميل
        UPDATE public.outstock_deficiencies d
        SET item_type = i.item_type
        FROM public.outstock_order_items i
        WHERE d.original_item_id = i.id
          AND i.item_type IS NOT NULL AND i.item_type <> ''
          AND (d.item_type IS NULL OR d.item_type = '' OR (d.item_type = 'medication' AND i.item_type <> 'medication'));

        UPDATE public.outstock_deficiencies d
        SET item_type = m.item_type
        FROM public.outstock_medications m
        WHERE (
            LOWER(TRIM(d.medication_name)) = LOWER(TRIM(m.trade_name_ar))
            OR LOWER(TRIM(d.medication_name)) = LOWER(TRIM(m.trade_name_en))
            OR (d.barcode IS NOT NULL AND d.barcode <> '' AND d.barcode = m.gtin_barcode)
          )
          AND m.item_type IS NOT NULL AND m.item_type <> '' AND m.item_type <> 'medication'
          AND (d.item_type IS NULL OR d.item_type = '' OR d.item_type = 'medication');
      `);
    } catch (migErr) {
      console.warn('⚠️ [OutStock Schema Migrations Warning]:', migErr.message);
    }

    await ensureOutstockMonitoringSchema(db);
    await ensureProcurementWhatsAppSchema(db);

    // 6. تفعيل امتداد البحث الثلاثي السريع (pg_trgm) وفهارس GIN وفهارس المطابقة التامة لتسريع البحث في الأدوية والعملاء
    try {
      await db.query(`
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_trgm_ar ON public.outstock_medications USING gin (trade_name_ar gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_trgm_en ON public.outstock_medications USING gin (trade_name_en gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_trgm_norm ON public.outstock_medications USING gin (search_normalized gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_trim_ar ON public.outstock_medications (LOWER(TRIM(trade_name_ar)));
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_trim_en ON public.outstock_medications (LOWER(TRIM(trade_name_en)));
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_ar_trgm ON public.outstock_medications USING gin (LOWER(trade_name_ar) gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_lower_en_trgm ON public.outstock_medications USING gin (LOWER(trade_name_en) gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_barcode ON public.outstock_medications (barcode);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_gtin_barcode ON public.outstock_medications (gtin_barcode);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_category ON public.outstock_medications (category);
        CREATE INDEX IF NOT EXISTS idx_outstock_meds_created_at ON public.outstock_medications (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_outstock_cust_trgm_name ON public.outstock_customers USING gin (full_name gin_trgm_ops);
      `);
    } catch (trgmErr) {
      console.warn('⚠️ [OutStock pg_trgm Warning]:', trgmErr.message);
    }

    try {
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_outstock_items_status ON public.outstock_order_items (item_status);
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_created ON public.outstock_orders (created_at);
        CREATE INDEX IF NOT EXISTS idx_outstock_orders_resp_pharm ON public.outstock_orders (responsible_pharmacist);
        CREATE INDEX IF NOT EXISTS idx_order_items_med_norm ON public.outstock_order_items (LOWER(TRIM(medication_name)), created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_order_items_med_id ON public.outstock_order_items (medication_id) WHERE medication_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_returns_status_created ON public.outstock_order_returns (status, created_at DESC, branch_id);
        CREATE INDEX IF NOT EXISTS idx_branch_stock_norm ON public.outstock_branch_stock (branch_id, LOWER(TRIM(medication_name)), LOWER(TRIM(unit_type)));
      `);
    } catch (err) { console.warn("⚠️ [Outstock Index Warn]:", err.message); /* intentional: non-fatal */ }

    // 6.1 فهارس الأداء المتقدمة (Partial + Covering INCLUDE + Trigram GIN) لتحمّل آلاف الطلبات والأصناف
    try {
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_orders_cust_created_at
          ON public.outstock_orders (created_at DESC, branch_id)
          INCLUDE (order_status, net_amount, paid_amount, remaining_amount)
          WHERE COALESCE(order_type, 'customer') <> 'branch';
        CREATE INDEX IF NOT EXISTS idx_orders_cust_delivered_at
          ON public.outstock_orders (delivered_at DESC, branch_id)
          INCLUDE (net_amount, paid_amount, discount_value)
          WHERE order_status IN ('delivered', 'partially_delivered')
            AND COALESCE(order_type, 'customer') <> 'branch';
        CREATE INDEX IF NOT EXISTS idx_orders_active_pipeline
          ON public.outstock_orders (branch_id, order_status, created_at DESC)
          WHERE order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered');
        CREATE INDEX IF NOT EXISTS idx_order_items_sla_covering
          ON public.outstock_order_items (item_status, sent_to_procurement_at DESC)
          INCLUDE (order_id, medication_name, in_preparation_at, final_decision_at, procurement_replied_at, procurement_replied_by)
          WHERE COALESCE(pruned_from_bill, false) = false;
        CREATE INDEX IF NOT EXISTS idx_branch_sales_created_branch
          ON public.outstock_branch_sales (created_at DESC, branch_id)
          INCLUDE (net_collected_now, total_order_amount);
      `);
    } catch (covErr) { console.warn("⚠️ [Outstock Covering Index Warn]:", covErr.message); }

    try {
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_orders_number_trgm ON public.outstock_orders USING gin (order_number gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS idx_order_items_med_trgm ON public.outstock_order_items USING gin (medication_name gin_trgm_ops);
      `);
    } catch (trgmIdxErr) { console.warn("⚠️ [Outstock Order Trgm Warn]:", trgmIdxErr.message); }

    // تهيئة كتالوج أدوية هيئة الدواء المصرية ودراج آي والأسعار الرسمية
    await initEdaMedicationTables(db);

    // تهيئة جداول التجميع اليومي المسبق (Rollup) والفهارس والأعمدة المحسوبة دون مسح أي بيانات
    await ensureOutstockRollupAndPerfSchema(db);
    setTimeout(() => {
      runSafeHistoricalBackfillAndRollupWarmup(db).catch(() => {});
    }, 2500);

    // غرس حساب المالك الافتراضي (out / 123)
    const checkOwner = await db.query("SELECT id FROM public.outstock_users WHERE username = 'out'");
    if (checkOwner.rows.length === 0) {
      await db.query(`
        INSERT INTO public.outstock_users (id, username, password, full_name, role, is_active)
        VALUES ('outstock_owner_root', 'out', '123', 'المالك والمشرف العام (OutStock Master)', 'owner', true)
      `);
      console.log('👑 [OutStock Engine] تم إنشاء حساب المالك المبدئي بنجاح (المستخدم: out / كلمة المرور: 123)');
    }

    // إزالة حساب admin-stock نهائياً والاعتماد الحصري على الموظف المعين كمدير مشتريات
    try {
      await db.query("DELETE FROM public.outstock_users WHERE username = 'admin-stock'");
    } catch (cleanStockErr) {
      console.warn('[OutStock Clean Admin-Stock Warn]:', cleanStockErr.message);
    }

    // مزامنة فروع الـ HR المسجلة في app_state / app_settings تلقائياً (دليل الفروع فقط دون لمس بيانات الدخول)
    try {
      let settingsData = null;
      const legacyRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
      if (legacyRes.rows.length > 0) {
        settingsData = typeof legacyRes.rows[0].value_data === 'string' ? JSON.parse(legacyRes.rows[0].value_data) : legacyRes.rows[0].value_data;
      }

      if (settingsData && Array.isArray(settingsData.branches)) {
        for (const b of settingsData.branches) {
          if (!b || !b.id || !b.name) continue;
          const bCode = b.branchCode || b.code || b.id;
          const bPhone = b.phone || (Array.isArray(b.phones) && b.phones[0]?.number) || null;
          let bWhatsapp = b.whatsappPhone || b.whatsapp_phone || null;
          if (!bWhatsapp && Array.isArray(b.phones)) {
            const foundWa = b.phones.find(p => p.type === 'whatsapp' || (p.number && p.number.replace(/\D/g, '').startsWith('01') && p.number.replace(/\D/g, '').length === 11));
            if (foundWa) bWhatsapp = foundWa.number;
          }
          if (!bWhatsapp && bPhone && String(bPhone).replace(/\D/g, '').startsWith('01') && String(bPhone).replace(/\D/g, '').length === 11) {
            bWhatsapp = bPhone;
          }

          // مزامنة معلومات الفرع الأساسية مع حقل الواتساب المعتمد
          await db.query(`
            INSERT INTO public.outstock_branches (id, name, code, phone, whatsapp_phone, address, is_active, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, true, CURRENT_TIMESTAMP)
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              code = EXCLUDED.code,
              phone = CASE WHEN public.outstock_branches.phone IS NOT NULL AND public.outstock_branches.phone <> '' THEN public.outstock_branches.phone ELSE EXCLUDED.phone END,
              whatsapp_phone = CASE WHEN public.outstock_branches.whatsapp_phone IS NOT NULL AND public.outstock_branches.whatsapp_phone <> '' THEN public.outstock_branches.whatsapp_phone ELSE EXCLUDED.whatsapp_phone END,
              address = CASE WHEN public.outstock_branches.address IS NOT NULL AND public.outstock_branches.address <> '' THEN public.outstock_branches.address ELSE EXCLUDED.address END,
              updated_at = CURRENT_TIMESTAMP
          `, [String(b.id), String(b.name), bCode, bPhone, bWhatsapp, b.address || null]);
        }
        console.log(`🏢 [OutStock Engine] تمت مزامنة دليل ${settingsData.branches.length} فروع من منظومة الرواتب بنجاح (مع دعم أرقام الواتساب المعتمدة).`);
      }

      // تصحيح فوري لأي طلبات سابقة كان بها تسليم جزئي وصنف غير متوفر وتحولت بالخطأ لـ delivered مع وجود عربون معلق
      try {
        const repairRes = await db.query(`
          UPDATE public.outstock_orders o
          SET order_status = 'partially_delivered', updated_at = CURRENT_TIMESTAMP
          WHERE o.order_status = 'delivered'
            AND EXISTS (
              SELECT 1 FROM public.outstock_order_items i 
              WHERE i.order_id = o.id AND i.item_status = 'delivered'
            )
            AND EXISTS (
              SELECT 1 FROM public.outstock_order_items i 
              WHERE i.order_id = o.id AND (
                i.item_status IN ('unavailable_in_market', 'unavailable', 'pending', 'in_preparation')
                OR (i.pruned_from_bill = true AND i.item_status NOT IN ('cancelled_by_customer', 'returned'))
              )
            )
            AND (o.paid_amount > 0 OR EXISTS (
              SELECT 1 FROM public.outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'unavailable_in_market'
            ))
        `);
        if (repairRes.rowCount > 0) {
          console.log(`🛡️ [OutStock Engine] تم استعادة وتصحيح ${repairRes.rowCount} طلب تسليم جزئي كان به أصناف غير متوفرة أو عربون معلق إلى حالة partially_delivered بنجاح.`);
        }
      } catch (cleanErr) {
        console.warn('⚠️ [OutStock Partially Delivered Orders Repair Warning]:', cleanErr.message);
      }

      // 🛡️ صمام أمان تلقائي لتسوية رصيد الفروع للأصناف المرتجعة المعتمدة من المشتريات
      try {
        const approvedReturns = await db.query(`
          SELECT branch_id, items 
          FROM public.outstock_order_returns 
          WHERE status = 'approved'
        `);
        let fixedStockCount = 0;
        for (const ret of approvedReturns.rows) {
          const itemsArr = Array.isArray(ret.items)
            ? ret.items
            : (typeof ret.items === 'string' ? JSON.parse(ret.items || '[]') : []);
          for (const itm of itemsArr) {
            const medName = String(itm.medicationName || itm.name || '').trim();
            const retQty = parseInt(itm.quantity || 1, 10);
            if (medName && retQty > 0) {
              const upd = await db.query(`
                UPDATE public.outstock_branch_stock
                SET available_quantity = GREATEST(0, available_quantity - $1),
                    updated_at = CURRENT_TIMESTAMP
                WHERE branch_id = $2 
                  AND LOWER(TRIM(medication_name)) = LOWER(TRIM($3))
                  AND available_quantity > 0
              `, [retQty, ret.branch_id, medName]);
              if (upd.rowCount > 0) fixedStockCount += upd.rowCount;
            }
          }
        }
        if (fixedStockCount > 0) {
          console.log(`🛡️ [OutStock Engine] تم تصفير وتسوية ${fixedStockCount} صنف مرتجع معتمد كان معلقاً على رصيد الفروع بنجاح.`);
        }

        // تصحيح أي إيصالات مرتجعات سابقة تم تسجيل قيمة الصنف فيها بالخطأ رغم أن العربون 0
        await db.query(`
          UPDATE public.outstock_order_returns
          SET total_refund_amount = 0.00
          WHERE down_payment_refund <= 0.01 AND total_refund_amount > 0.01
        `);
      } catch (stkWarn) {
        console.warn('⚠️ [OutStock Branch Stock Returns Cleanup Warning]:', stkWarn.message);
      }
    } catch (syncErr) {
      console.warn('⚠️ [OutStock Sync Startup Warn]:', syncErr.message);
    }
  } catch (err) {
    console.error('❌ [OutStock Engine] خطأ في تهيئة جداول النواقص:', err.message);
  }
}

// ── فحص تعارض اسم المستخدم مع منظومة الـ HR ──────────────────────────────
export async function checkUsernameCollisionWithHr(username, db, getSettingsFromStorage) {
  if (!username) return null;
  const cleanUser = String(username).trim().toLowerCase();
  const stdUser = toStdDigits(cleanUser);

  // 1. فحص أسماء الحسابات الأساسية في HR
  if (['admin', 'owner', 'developer', 'superadmin', 'root'].includes(cleanUser)) {
    return `اسم المستخدم "${username}" محجوز لإدارة المنظومة الرئيسية (HR).`;
  }

  // 2. فحص إعدادات المنظومة (فروع وموظفي الـ HR)
  try {
    let settings = null;
    if (typeof getSettingsFromStorage === 'function') {
      settings = await getSettingsFromStorage('pharmacy-tracker-data');
    }
    if (!settings && db) {
      const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
      settings = res.rows[0]?.value_data;
    }

    if (settings) {
      const org = settings.orgSettings || {};
      const ownerUser = String(org.ownerUsername || 'owner').toLowerCase();
      const adminUser = String(org.adminUsername || org.adminUser || 'admin').toLowerCase();
      if (cleanUser === ownerUser || (stdUser && toStdDigits(ownerUser) === stdUser)) {
        return `اسم المستخدم "${username}" محجوز لحساب مالك المنظومة (Owner).`;
      }
      if (cleanUser === adminUser || (stdUser && toStdDigits(adminUser) === stdUser)) {
        return `اسم المستخدم "${username}" محجوز لحساب أدمن المنظومة (Admin).`;
      }

      // فحص فروع الـ HR
      if (Array.isArray(settings.branches)) {
        const foundHrBranch = settings.branches.find(b => {
          if (!b) return false;
          const bUser = String(b.username || '').trim().toLowerCase();
          const bCode = String(b.branchCode || b.code || '').trim().toLowerCase();
          const bId = String(b.id || '').trim().toLowerCase();
          return (
            bUser === cleanUser ||
            bCode === cleanUser ||
            bId === cleanUser ||
            (stdUser && (toStdDigits(bUser) === stdUser || toStdDigits(bCode) === stdUser || toStdDigits(bId) === stdUser))
          );
        });
        if (foundHrBranch) {
          return `⛔ لا يمكن استخدام اسم المستخدم "${username}" لأنه مستخدم بالفعل لفرع (${foundHrBranch.name}) في نظام الـ HR. يرجى تخصيص اسم مستخدم مستقل لنظام النواقص والمشتريات (OutStock) مثل: out_${cleanUser}`;
        }
      }

      // فحص موظفي الـ HR
      if (Array.isArray(settings.employees)) {
        const foundEmp = settings.employees.find(e => {
          if (!e) return false;
          const eCode = String(e.code || e.employeeCode || '').trim().toLowerCase();
          const eUser = String(e.username || '').trim().toLowerCase();
          return (
            eCode === cleanUser ||
            eUser === cleanUser ||
            (stdUser && (toStdDigits(eCode) === stdUser || toStdDigits(eUser) === stdUser))
          );
        });
        if (foundEmp) {
          return `⛔ لا يمكن استخدام اسم المستخدم "${username}" لأنه كود/اسم مستخدم لموظف (${foundEmp.name || foundEmp.fullName}) في نظام الـ HR.`;
        }
      }
    }
  } catch (err) {
    console.warn('[checkUsernameCollisionWithHr Warn]:', err.message);
  }

  return null; // لا يوجد تعارض
}

// ── 2. تسجيل مسارات الـ API وخادم المزامنة ────────────────────────────────────
export function registerOutstockRoutes(app, db, io, JWT_SECRET, getSettingsFromStorage, saveSettingsToStorage) {
  const STORAGE_KEY = 'pharmacy-tracker-data';

  // دالة مساعدة لقراءة إعدادات الـ HR بشكل آمن مع الرجوع لقاعدة البيانات مباشرة عند اللزوم
  const getSafeHrSettings = async () => {
    try {
      if (typeof getSettingsFromStorage === 'function') {
        const s = await getSettingsFromStorage(STORAGE_KEY);
        if (s && typeof s === 'object') return s;
      }
    } catch (_) { /* intentional: safe fallback */ }
    try {
      const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
      if (sRes.rows.length > 0) {
        const val = sRes.rows[0].value_data;
        return typeof val === 'string' ? JSON.parse(val) : val;
      }
    } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
    return null;
  };

  // كاش ذاكرة سريع لأسماء الفروع لتسريع استعلامات الطلبات اللحظية
  const branchNamesCache = new Map();
  const getCachedBranchName = async (branchId) => {
    if (!branchId) return null;
    const cleanId = String(branchId).replace(/^usr_branch_/, '');
    if (branchNamesCache.has(cleanId)) return branchNamesCache.get(cleanId);
    try {
      const bLook = await db.query('SELECT name FROM public.outstock_branches WHERE id = $1', [cleanId]);
      const name = bLook.rows[0]?.name || null;
      if (name) branchNamesCache.set(cleanId, name);
      return name;
    } catch {
      return null;
    }
  };

  // ── دوال التحقق والتطبيع الذكية لصور طلبات النواقص (Outstock Images Universal Engine) ──
  const isOutstockVirtualImageUrl = (url) => {
    if (!url || typeof url !== 'string') return false;
    const clean = url.trim();
    return clean.startsWith('/api/outstock/') ||
      clean.includes('/api/outstock/order-items/') ||
      clean.includes('/api/outstock/orders/');
  };

  const normalizeIncomingImageData = (img) => {
    if (!img || typeof img !== 'string') return null;
    const trimmed = img.trim();
    if (!trimmed) return null;

    // منع تخزين الروابط الافتراضية النسبية إطلاقاً
    if (isOutstockVirtualImageUrl(trimmed)) {
      return null;
    }

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }

    if (trimmed.startsWith('data:image/')) {
      return trimmed;
    }

    // إذا كانت صورة Base64 خاماً من الكاميرا أو تطبيق الموبايل بدون ترويسة
    if (trimmed.startsWith('/9j/')) {
      return `data:image/jpeg;base64,${trimmed}`;
    }
    if (trimmed.startsWith('iVBORw0KGgo')) {
      return `data:image/png;base64,${trimmed}`;
    }
    if (trimmed.startsWith('UklGR')) {
      return `data:image/webp;base64,${trimmed}`;
    }
    if (trimmed.startsWith('R0lGOD')) {
      return `data:image/gif;base64,${trimmed}`;
    }

    if (trimmed.length > 100 && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
      return `data:image/jpeg;base64,${trimmed.replace(/\s/g, '')}`;
    }

    return trimmed;
  };

  // خدمة SVG بديلة مصممة بطابع صيدلاني فاخر بدلاً من الخطأ 404
  const serveFallbackImageSvg = (res, title = 'صورة الصنف', subtitle = 'غير متوفرة حالياً أو تمت أرشفتها') => {
    const cleanTitle = String(title || 'صورة الصنف').slice(0, 45).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cleanSub = String(subtitle || '').slice(0, 50).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400" style="background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;">
      <defs>
        <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#f8fafc" />
          <stop offset="100%" stop-color="#f1f5f9" />
        </linearGradient>
      </defs>
      <rect width="600" height="400" fill="url(#bgGrad)" rx="16"/>
      <rect x="20" y="20" width="560" height="360" rx="14" fill="none" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="6,6"/>
      <g transform="translate(300, 140)">
        <circle cx="0" cy="0" r="48" fill="#e0f2fe"/>
        <path d="M-18 -8 L-12 -16 L12 -16 L18 -8 L24 -8 C26.2 -8 28 -6.2 28 -4 L28 18 C28 20.2 26.2 22 24 22 L-24 22 C-26.2 22 -28 20.2 -28 18 L-28 -4 C-28 -6.2 -26.2 -8 -24 -8 Z" fill="#0284c7"/>
        <circle cx="0" cy="7" r="9" fill="#ffffff"/>
        <circle cx="0" cy="7" r="5" fill="#0284c7"/>
      </g>
      <text x="300" y="235" text-anchor="middle" font-size="18" font-weight="800" fill="#0f172a" dir="rtl">${cleanTitle}</text>
      <text x="300" y="268" text-anchor="middle" font-size="13.5" font-weight="600" fill="#64748b" dir="rtl">${cleanSub || '📷 صورة مرفقة بالطلب (أرشيف)'}</text>
      <text x="300" y="325" text-anchor="middle" font-size="12" font-weight="700" fill="#0d9488">صيدليات مداواة — منظومة النواقص المركزية</text>
    </svg>`;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(svg);
  };

  const streamImageBufferOrFallback = (res, raw, title, subtitle) => {
    if (!raw || typeof raw !== 'string') {
      return serveFallbackImageSvg(res, title, subtitle);
    }
    const trimmed = raw.trim();

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return res.redirect(trimmed);
    }

    let mimeType = 'image/jpeg';
    let cleanBase64 = '';

    if (trimmed.startsWith('data:image/')) {
      const commaIdx = trimmed.indexOf(',');
      if (commaIdx !== -1) {
        const meta = trimmed.slice(0, commaIdx);
        const match = meta.match(/image\/([a-zA-Z0-9+.-]+)/);
        if (match) mimeType = `image/${match[1]}`;
        cleanBase64 = trimmed.slice(commaIdx + 1).replace(/\s/g, '');
      }
    } else if (trimmed.startsWith('/9j/')) {
      mimeType = 'image/jpeg';
      cleanBase64 = trimmed.replace(/\s/g, '');
    } else if (trimmed.startsWith('iVBORw0KGgo')) {
      mimeType = 'image/png';
      cleanBase64 = trimmed.replace(/\s/g, '');
    } else if (trimmed.startsWith('UklGR')) {
      mimeType = 'image/webp';
      cleanBase64 = trimmed.replace(/\s/g, '');
    } else if (trimmed.startsWith('R0lGOD')) {
      mimeType = 'image/gif';
      cleanBase64 = trimmed.replace(/\s/g, '');
    } else if (trimmed.length > 100 && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
      mimeType = 'image/jpeg';
      cleanBase64 = trimmed.replace(/\s/g, '');
    }

    if (cleanBase64) {
      try {
        const imgBuffer = Buffer.from(cleanBase64, 'base64');
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
        return res.status(200).send(imgBuffer);
      } catch (err) {
        console.warn('[Stream Image Buffer Error]:', err.message);
      }
    }

    return serveFallbackImageSvg(res, title, subtitle);
  };

  // خدمة صور طلبات وأدوية النواقص بأعلى سرعة مع كاش المتصفح وحل الروابط الذكي
  app.get('/api/outstock/orders/:id/image', async (req, res) => {
    try {
      const { id } = req.params;
      const result = await db.query(`
        SELECT o.id, o.order_number, o.medication_image_url, b.name as branch_name
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        WHERE o.id = $1
      `, [id]);
      if (result.rows.length === 0) {
        return serveFallbackImageSvg(res, 'طلب غير موجود', 'الطلب غير متوفر في النظام');
      }

      const ord = result.rows[0];
      const title = `طلب #${ord.order_number || ord.id}`;
      const subtitle = ord.branch_name ? `فرع ${ord.branch_name}` : 'طلب صيدلية';
      let raw = ord.medication_image_url;

      // إذا كان الرابط افتراضياً يشير لبند آخر، نحاول تتبعه
      if (isOutstockVirtualImageUrl(raw)) {
        const refItemMatch = raw.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
        if (refItemMatch) {
          const refRes = await db.query('SELECT image_url FROM public.outstock_order_items WHERE id = $1', [refItemMatch[1]]);
          if (refRes.rows[0]?.image_url && !isOutstockVirtualImageUrl(refRes.rows[0].image_url)) {
            raw = refRes.rows[0].image_url;
          }
        }
      }

      // إذا لم يكن بالطلب صورة، ابحث في بنود الطلب
      if (!raw || isOutstockVirtualImageUrl(raw)) {
        const itemRes = await db.query(`
          SELECT image_url FROM public.outstock_order_items
          WHERE order_id = $1 AND image_url IS NOT NULL AND image_url <> '' AND image_url NOT LIKE '/api/%'
          LIMIT 1
        `, [id]);
        if (itemRes.rows[0]?.image_url) {
          raw = itemRes.rows[0].image_url;
        }
      }

      return streamImageBufferOrFallback(res, raw, title, subtitle);
    } catch (err) {
      console.warn('[Order Image Endpoint Error]:', err.message);
      return serveFallbackImageSvg(res, 'خطأ في جلب الصورة', 'يرجى المحاولة مرة أخرى');
    }
  });

  app.get('/api/outstock/order-items/:id/image', async (req, res) => {
    try {
      const { id } = req.params;
      const result = await db.query(`
        SELECT i.id, i.medication_name, i.image_url, o.id as order_id, o.order_number,
               o.medication_image_url, b.name as branch_name
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        WHERE i.id = $1
      `, [id]);

      // إذا لم يُعثر على البند مباشرة بمعرفه
      if (result.rows.length === 0) {
        const defCheck = await db.query(`
          SELECT d.medication_name, b.name as branch_name
          FROM public.outstock_deficiencies d
          LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
          WHERE d.id = $1
        `, [id]);
        if (defCheck.rows.length > 0) {
          const medName = defCheck.rows[0].medication_name;
          const brName = defCheck.rows[0].branch_name;
          return serveFallbackImageSvg(res, medName, brName ? `فرع ${brName}` : 'بند نواقص');
        }
        return serveFallbackImageSvg(res, 'صنف غير متوفر', 'تم تحديث أو أرشفة هذا البند');
      }

      const row = result.rows[0];
      const title = row.medication_name || 'صورة الصنف';
      const subtitle = row.branch_name ? `فرع ${row.branch_name}` : (row.order_number ? `طلب #${row.order_number}` : 'طلب صيدلية');
      let raw = row.image_url;

      // 1. إذا كان رابطاً افتراضياً يشير لبند آخر، نحاول استخراج صورة البند المشار إليه
      if (isOutstockVirtualImageUrl(raw)) {
        const refItemMatch = raw.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
        if (refItemMatch) {
          const refRes = await db.query('SELECT image_url FROM public.outstock_order_items WHERE id = $1', [refItemMatch[1]]);
          if (refRes.rows[0]?.image_url && !isOutstockVirtualImageUrl(refRes.rows[0].image_url)) {
            raw = refRes.rows[0].image_url;
          }
        }
      }

      // 2. إذا لم يكن بالبند صورة صالحة، ابحث في صورة الطلب الرئيسي
      if (!raw || isOutstockVirtualImageUrl(raw)) {
        if (row.medication_image_url && !isOutstockVirtualImageUrl(row.medication_image_url)) {
          raw = row.medication_image_url;
        }
      }

      // 3. إذا لم يكن بالطلب صورة، ابحث في أي بند آخر في نفس الطلب
      if (!raw || isOutstockVirtualImageUrl(raw)) {
        const otherItemRes = await db.query(`
          SELECT image_url FROM public.outstock_order_items
          WHERE order_id = $1 AND image_url IS NOT NULL AND image_url <> '' AND image_url NOT LIKE '/api/%'
          LIMIT 1
        `, [row.order_id]);
        if (otherItemRes.rows[0]?.image_url) {
          raw = otherItemRes.rows[0].image_url;
        }
      }

      // 4. إذا لم توجد صورة بالطلب، ابحث في كتالوج الأدوية ومستحضرات التجميل
      if (!raw || isOutstockVirtualImageUrl(raw)) {
        if (row.medication_name) {
          const medCatalogRes = await db.query(`
            SELECT image_url FROM public.outstock_medications
            WHERE (LOWER(trade_name_en) = LOWER($1) OR LOWER(trade_name_ar) = LOWER($1))
              AND image_url IS NOT NULL AND image_url <> ''
            LIMIT 1
          `, [row.medication_name.trim()]);
          if (medCatalogRes.rows[0]?.image_url) {
            raw = medCatalogRes.rows[0].image_url;
          }
        }
      }

      return streamImageBufferOrFallback(res, raw, title, subtitle);
    } catch (err) {
      console.warn('[OrderItem Image Endpoint Error]:', err.message);
      return serveFallbackImageSvg(res, 'خطأ في جلب الصورة', 'يرجى المحاولة مرة أخرى');
    }
  });

  // دالة بث موحدة وآمنة عبر Socket.io + كاش مجزّأ ذكي (Scoped Analytics Cache)
  const ownerAnalyticsCache = new Map();
  const getCurrentCairoMonthTag = () => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).slice(0, 7);
    } catch {
      return new Date().toISOString().slice(0, 7);
    }
  };
  const getOwnerCache = (key) => {
    const entry = ownerAnalyticsCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      ownerAnalyticsCache.delete(key);
      return null;
    }
    return entry.data;
  };
  const setOwnerCache = (key, data, ttlMs = 30000, meta = {}) => {
    if (ownerAnalyticsCache.size > 400) {
      const oldestKey = ownerAnalyticsCache.keys().next().value;
      if (oldestKey) ownerAnalyticsCache.delete(oldestKey);
    }
    ownerAnalyticsCache.set(key, {
      data,
      expiresAt: Date.now() + ttlMs,
      isHistorical: Boolean(meta.isHistorical)
    });
  };
  const invalidateOwnerAnalyticsCache = (eventName = '') => {
    // مسح كلي عند تعديل الإعدادات أو المرتجعات أو التوافر التاريخي؛ ومسح ذكي للشهر الحالي فقط عند طلبات اليوم العادية
    const isGlobalEvent = /settings_|return_|restocked/.test(String(eventName || ''));
    if (isGlobalEvent) {
      ownerAnalyticsCache.clear();
      return;
    }
    const curYm = getCurrentCairoMonthTag();
    for (const [k, entry] of ownerAnalyticsCache.entries()) {
      if (!entry.isHistorical || k.includes(curYm) || k.includes(':all:') || k.startsWith('overview:all')) {
        ownerAnalyticsCache.delete(k);
      }
    }
  };

  const broadcastOutstock = (event, data) => {
    try {
      if (/^outstock:(order_|item_|items_|sale_|return_|unavailable_|branch_stock_|settings_|restocked)/.test(String(event || ''))) {
        invalidateOwnerAnalyticsCache(event);
      }
      if (io && typeof io.emit === 'function') {
        io.emit(event, data);
      }
    } catch (err) {
      console.warn(`[Outstock Socket Warning ${event}]:`, err.message);
    }
  };

  // فحص صحة جلسة التوكن
  const authMiddleware = async (req, res, next) => {
    try {
      const authHeader = req.headers['authorization'] || '';
      let token = '';
      if (authHeader.startsWith('Bearer ')) {
        token = authHeader.substring(7).trim();
      } else if (req.headers['x-auth-token']) {
        token = req.headers['x-auth-token'];
      }

      let payload = token ? verifyToken(token, JWT_SECRET) : null;

      // 🛡️ دعم مباشر ومركزي لأجهزة نقاط البيع المعتمدة (POS & Branch Terminals)
      if (!payload) {
        const posTerminal = req.headers['x-pos-terminal'] || req.headers['x-device-token'];
        if (posTerminal) {
          payload = { id: `pos_${posTerminal}`, username: `pos_${posTerminal}`, role: 'pos', isPos: true, isFallbackAuth: true };
        }
      }

      // 🛡️ صمام أمان الجلسات المعتمدة للفروع والموظفين المسجلين (Resilient Branch/Employee Auth Fallback)
      if (!payload) {
        const reqBranchId = req.headers['x-branch-id'] || req.headers['x-branch-code'] || req.body?.branchId;
        const reqEmpCode = req.headers['x-employee-code'] || req.body?.orderReceiverCode;
        if (reqBranchId || reqEmpCode) {
          try {
            const appSettings = await getSafeHrSettings();
            const branches = Array.isArray(appSettings?.branches) ? appSettings.branches : [];
            const emps = Array.isArray(appSettings?.employees) ? appSettings.employees : [];

            let matchedEmp = null;
            if (reqEmpCode) {
              const cleanC = toStdDigits(String(reqEmpCode).trim());
              matchedEmp = emps.find(e => {
                if (!e) return false;
                return toStdDigits(String(e.code || e.employeeCode || '')).trim() === cleanC ||
                  toStdDigits(String(e.id || '')).trim() === cleanC;
              });
            }

            let matchedBranch = null;
            if (reqBranchId) {
              const cleanB = String(reqBranchId).trim();
              matchedBranch = branches.find(b => b && (String(b.id) === cleanB || String(b.code || b.branchCode) === cleanB));
              if (!matchedBranch && db) {
                const bRes = await db.query('SELECT * FROM public.outstock_branches WHERE id = $1 OR code = $1 LIMIT 1', [cleanB]);
                if (bRes.rows.length > 0) matchedBranch = bRes.rows[0];
              }
            }

            if (matchedEmp || matchedBranch) {
              payload = {
                id: matchedEmp ? `hr_emp_${matchedEmp.id}` : `branch_${matchedBranch?.id || reqBranchId}`,
                username: matchedEmp?.code || matchedBranch?.code || reqEmpCode || reqBranchId,
                fullName: matchedEmp?.name || matchedEmp?.fullName || matchedBranch?.name || 'صيدلي الفرع',
                name: matchedEmp?.name || matchedEmp?.fullName || matchedBranch?.name || 'صيدلي الفرع',
                role: 'outstock_branch',
                branchId: matchedBranch?.id || matchedEmp?.branchId || matchedEmp?.branch || reqBranchId,
                branchData: matchedBranch || null,
                isBranchVerified: true,
                isFallbackAuth: true
              };
            }
          } catch (_) { }
        }
      }

      if (!payload || (!payload.id && !payload.username && !payload.userId)) {
        return res.status(401).json({ success: false, error: 'غير مصرح - مطلوب توكن صالح' });
      }

      // توحيد المعرف id إذا كان قادماً من أي نوع توكن صادرة عن المنظومة
      if (!payload.id) {
        payload.id = payload.userId || payload.username;
      }

      // تنظيف وتوحيد الأدوار وإزالة البادئة إن وجدت
      let cleanRole = String(payload.role || '').toLowerCase();
      if (cleanRole.startsWith('outstock_')) {
        cleanRole = cleanRole.replace('outstock_', '');
      }

      // 🔍 التحقق الذكي مما إذا كان المستخدم موظفاً معتمداً كمدير مشتريات أو مسؤول تجميل أو فريق مشتريات
      let isEmpProcMgr = (
        cleanRole === 'procurement_manager' ||
        payload.outstockRole === 'procurement_manager' ||
        payload.isProcurementManager === true ||
        payload.permissions?.can_manage_team === true
      );
      let isEmpCosmetics = (
        cleanRole === 'cosmetics_officer' ||
        cleanRole === 'procurement_cosmetics' ||
        payload.outstockRole === 'cosmetics_officer' ||
        payload.permissions?.category_scope === 'cosmetics'
      );
      let isEmpProcTeam = (
        cleanRole === 'procurement_officer' ||
        cleanRole === 'procurement' ||
        cleanRole === 'procurement_team'
      );
      let hrEmpCustomPerms = null;

      // إذا لم يكن محدداً مباشرة في التوكن ولكن المعرف لموظف، نتحقق من إعدادات الموارد البشرية
      if (payload.id) {
        try {
          const appSettings = await getSafeHrSettings();
          const empAccessMap = appSettings?.orgSettings?.employeeUnifiedAccess || {};
          const emps = appSettings?.employees || [];
          const cleanId = String(payload.id).replace('hr_emp_', '').trim();
          const matchedEmp = emps.find(e =>
            String(e.id) === cleanId ||
            String(e.code) === cleanId ||
            (payload.username && (String(e.code) === String(payload.username) || String(e.username || '').toLowerCase() === String(payload.username).toLowerCase()))
          );
          const empAccess = empAccessMap[cleanId] ||
            empAccessMap[payload.id] ||
            (matchedEmp ? (empAccessMap[matchedEmp.id] || empAccessMap[matchedEmp.code]) : null) ||
            empAccessMap[payload.username] ||
            empAccessMap[payload.userId];

          if (empAccess?.isEnabled !== false && empAccess?.permissions?.outstockHandling?.enabled) {
            const assignedRole = empAccess.permissions.outstockHandling.role;
            if (assignedRole === 'procurement_manager') {
              isEmpProcMgr = true;
            } else if (assignedRole === 'cosmetics_officer' || assignedRole === 'procurement_cosmetics') {
              isEmpCosmetics = true;
            } else if (assignedRole === 'procurement_team' || assignedRole === 'procurement_officer') {
              isEmpProcTeam = true;
            } else if (assignedRole === 'branch' || assignedRole === 'pharmacy' || assignedRole === 'pharmacy_hub') {
              cleanRole = 'branch';
              const explicitBranch = empAccess.permissions.outstockHandling.assignedBranchId ||
                (Array.isArray(empAccess.permissions.outstockHandling.assignedBranchIds) && empAccess.permissions.outstockHandling.assignedBranchIds.length > 0
                  ? empAccess.permissions.outstockHandling.assignedBranchIds[0]
                  : null);
              if (explicitBranch) {
                payload.branchId = explicitBranch;
                payload.allowedBranches = [explicitBranch];
              }
            }
            hrEmpCustomPerms = empAccess.permissions.outstockHandling.customPermissions || empAccess.permissions.outstockHandling.permissions;

            if (empAccess.permissions.outstockHandling.assignedBranchIds && Array.isArray(empAccess.permissions.outstockHandling.assignedBranchIds)) {
              payload.allowedBranches = empAccess.permissions.outstockHandling.assignedBranchIds;
            }
          }
        } catch (_) { /* intentional: safe fallback */ }
      }

      if (['owner', 'admin', 'developer'].includes(cleanRole) || payload.username === 'saif') {
        payload.role = 'owner';
      } else if (isEmpProcMgr) {
        payload.role = 'procurement_manager';
      } else if (isEmpCosmetics) {
        payload.role = 'cosmetics_officer';
      } else if (isEmpProcTeam || ['procurement', 'procurement_officer'].includes(cleanRole)) {
        payload.role = 'procurement_officer';
      } else if (['branch', 'pharmacy', 'pos'].includes(cleanRole)) {
        payload.role = 'outstock_branch';
        payload.isPos = true;
      } else {
        payload.role = cleanRole;
      }

      // دمج صلاحيات HR المحدثة لحظياً إن وجدت
      if (hrEmpCustomPerms && typeof hrEmpCustomPerms === 'object') {
        payload.permissions = {
          ...(payload.permissions || {}),
          ...hrEmpCustomPerms
        };
        Object.assign(payload, hrEmpCustomPerms);
      }

      // إذا كان المستخدم مدير مشتريات أو مالك، فله كافة الصلاحيات وإدارة الفريق
      if (payload.role === 'procurement_manager' || payload.role === 'owner') {
        payload.permissions = {
          can_edit_items: true,
          can_view_orders: true,
          can_change_status: true,
          can_access_suppliers: true,
          can_access_supplier_accounts: true,
          can_access_order_receiving: true,
          can_access_supplier_invoices: true,
          can_access_branch_withdrawals: true,
          can_access_discounts_comparison: true,
          can_access_pharmafly: true,
          can_access_order_returns: true,
          can_delivery_tracking: true,
          can_unavailable_items: true,
          can_access_procurement_whatsapp: true,
          can_access_medications_catalog: true,
          can_access_complaints: true,
          can_access_cosmetics_customers: true,
          can_view_medical_supplies: true,
          can_view_paperwork: true,
          can_manage_team: true
        };
        Object.assign(payload, payload.permissions);
      } else if (!hrEmpCustomPerms && payload.id && (payload.role === 'procurement_officer' || payload.role === 'procurement' || payload.role === 'cosmetics_officer')) {
        try {
          const uRow = await db.query('SELECT permissions, role FROM public.outstock_users WHERE id = $1 OR LOWER(username) = $2', [payload.id, String(payload.username || '').toLowerCase()]);
          if (uRow.rows.length > 0) {
            if (uRow.rows[0].permissions) {
              payload.permissions = {
                ...(payload.permissions || {}),
                ...uRow.rows[0].permissions
              };
              Object.assign(payload, uRow.rows[0].permissions);
            }
            if (uRow.rows[0].role) payload.role = uRow.rows[0].role;
          }
        } catch (_) { /* intentional: safe fallback */ }
      }

      // إذا كان المستخدم مسؤول مستحضرات تجميل، تأكيد صلاحيات التوريد والرد والاعتماد وتغيير الحالة والمرتجعات
      if (payload.role === 'cosmetics_officer' || payload.permissions?.category_scope === 'cosmetics') {
        payload.role = 'cosmetics_officer';
        payload.permissions = {
          can_edit_items: true,
          can_view_orders: true,
          can_change_status: true,
          can_access_order_returns: true,
          can_access_cosmetics_customers: true,
          can_delivery_tracking: true,
          can_unavailable_items: true,
          can_access_procurement_whatsapp: true,
          can_access_complaints: true,
          ...(payload.permissions || {}),
          category_scope: 'cosmetics',
          can_view_medical_supplies: false,
          can_view_paperwork: false,
          can_access_suppliers: Boolean(payload.permissions?.can_access_suppliers),
          can_access_supplier_accounts: Boolean(payload.permissions?.can_access_supplier_accounts),
          can_access_order_receiving: Boolean(payload.permissions?.can_access_order_receiving),
          can_access_supplier_invoices: Boolean(payload.permissions?.can_access_supplier_invoices),
          can_access_branch_withdrawals: Boolean(payload.permissions?.can_access_branch_withdrawals),
          can_access_discounts_comparison: Boolean(payload.permissions?.can_access_discounts_comparison)
        };
      } else if (payload.permissions && payload.permissions.can_access_suppliers) {
        // إذا كان المستخدم يملك صلاحية الموردين العامة، تفعيل الصلاحيات الفرعية فقط إذا كانت ممنوحة صراحة
        if (payload.permissions.can_access_supplier_accounts === undefined) payload.permissions.can_access_supplier_accounts = false;
        if (payload.permissions.can_access_order_receiving === undefined) payload.permissions.can_access_order_receiving = false;
        if (payload.permissions.can_access_supplier_invoices === undefined) payload.permissions.can_access_supplier_invoices = false;
        if (payload.permissions.can_access_branch_withdrawals === undefined) payload.permissions.can_access_branch_withdrawals = false;
        if (payload.permissions.can_access_discounts_comparison === undefined) payload.permissions.can_access_discounts_comparison = false;
      }

      // في حال كان المستخدم فرعاً ولم يتم تعيين branchId في التوكن
      if (!payload.branchId && (payload.role === 'outstock_branch' || payload.role === 'branch')) {
        try {
          const bCheck = await db.query(
            'SELECT * FROM public.outstock_branches WHERE LOWER(username) = $1 OR username = $2 OR id = $3 LIMIT 1',
            [String(payload.username || '').toLowerCase(), toStdDigits(payload.username), payload.id]
          );
          if (bCheck.rows.length > 0) {
            payload.branchId = bCheck.rows[0].id;
            payload.branchData = bCheck.rows[0];
            payload.role = 'outstock_branch';
          } else {
            payload.branchId = payload.id;
          }
        } catch (bErr) {
          console.warn('[Outstock authMiddleware Branch Enrich Err]:', bErr.message);
          payload.branchId = payload.id;
        }
      }

      // إثراء الفروع المصرح بها لأعضاء المشتريات إن وجدت
      const normRole = String(payload.role || '').replace('outstock_', '');
      const isExecutive = normRole === 'owner' || normRole === 'procurement_manager' || payload.username === 'saif' || payload.username === 'admin-stock';
      if (!isExecutive) {
        if (!Array.isArray(payload.allowedBranches) || payload.allowedBranches.length === 0) {
          try {
            const baRes = await db.query('SELECT branch_id FROM public.outstock_user_branch_access WHERE user_id = $1', [payload.id]);
            if (baRes.rows.length > 0) {
              payload.allowedBranches = baRes.rows.map(r => r.branch_id);
            } else if (payload.branch_id || payload.branchId) {
              payload.allowedBranches = [payload.branch_id || payload.branchId];
            } else if (payload.permissions?.assignedBranchIds && Array.isArray(payload.permissions.assignedBranchIds) && payload.permissions.assignedBranchIds.length > 0) {
              payload.allowedBranches = payload.permissions.assignedBranchIds;
            } else if (payload.permissions?.allowed_branches && Array.isArray(payload.permissions.allowed_branches) && payload.permissions.allowed_branches.length > 0) {
              payload.allowedBranches = payload.permissions.allowed_branches;
            }
          } catch (_) { /* intentional: safe fallback */ }
        }
      }

      req.outstockUser = payload;
      next();
    } catch (err) {
      return res.status(401).json({ success: false, error: 'خطأ في التحقق من الهوية' });
    }
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 1. مسارات المصادقة وتسجيل الدخول
  // ───────────────────────────────────────────────────────────────────────────
  app.post('/api/outstock/login', async (req, res) => {
    try {
      const { username, password } = req.body || {};
      const cleanUser = String(username || '').trim().toLowerCase();
      const cleanPass = String(password || '').trim();
      const stdUser = toStdDigits(cleanUser);
      const stdPass = toStdDigits(cleanPass);

      if (!cleanUser || !cleanPass) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
      }

      // 0.1 فحص حساب مستخدم المخازن (2806 / 2806)
      if ((cleanUser === '2806' || stdUser === '2806') && (cleanPass === '2806' || stdPass === '2806')) {
        const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
          id: 'stock_manager_2806',
          username: '2806',
          role: 'stock',
          displayName: 'أمين المخازن المعتمد (2806)',
          exp: Math.floor(Date.now() / 1000) + (86400 * 30)
        })).toString('base64url');
        const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
        const token = `${header}.${payload}.${sig}`;
        return res.json({
          success: true,
          token,
          role: 'stock',
          user: {
            id: 'stock_manager_2806',
            username: '2806',
            role: 'stock',
            name: 'أمين المخازن المعتمد (2806)',
            fullName: 'أمين المخازن المعتمد (2806)',
            allBranchesAccess: true
          }
        });
      }

      // ⛔ منع صريح ليوزر owner القديم ويوزر admin-stock الملغى
      if (cleanUser === 'owner') {
        return res.status(401).json({
          success: false,
          error: 'تم إلغاء حساب owner القديم نهائياً. يرجى تسجيل الدخول بحساب المالك المعتمد (saif).'
        });
      }
      if (cleanUser === 'admin-stock') {
        return res.status(401).json({
          success: false,
          error: 'تم إلغاء حساب admin-stock نهائياً. يتم الدخول كمدير مشتريات فقط من خلال حساب الموظف المعتمد.'
        });
      }

      // 👑 فحص المالك المعتمد (saif أو أي مالك مسجل في systemOwners)
      const appSettings = await getSafeHrSettings();
      const org = appSettings?.orgSettings || {};
      const storedOwnerPass = org.ownerPassword || '181013';

      let matchedOwner = null;
      if (cleanUser === 'saif' && (
        cleanPass === '181013' || stdPass === '181013' ||
        cleanPass === storedOwnerPass || (stdPass && toStdDigits(storedOwnerPass) === stdPass)
      )) {
        matchedOwner = {
          id: 'owner_master_saif',
          username: 'saif',
          fullName: 'سيف (المالك)',
          name: 'سيف (المالك)',
          isPrimaryOwner: true
        };
      } else {
        const systemOwners = Array.isArray(org.systemOwners) ? org.systemOwners : [];
        const found = systemOwners.find(o => {
          if (!o || o.isActive === false) return false;
          const u = String(o.username || '').trim().toLowerCase();
          const p = String(o.password || '').trim();
          return (u === cleanUser || (stdUser && toStdDigits(u) === stdUser)) &&
            (cleanPass === p || (stdPass && toStdDigits(p) === stdPass));
        });
        if (found) {
          matchedOwner = {
            id: found.id || `owner_${found.username}`,
            username: found.username,
            fullName: found.fullName || found.name || 'مالك المنظومة',
            name: found.fullName || found.name || 'مالك المنظومة',
            isPrimaryOwner: Boolean(found.isPrimaryOwner),
            ...found
          };
        }
      }

      if (matchedOwner) {
        const ownerPayload = {
          ...matchedOwner,
          role: 'owner',
          isOwner: true,
          permissions: {
            can_edit_items: true,
            can_view_orders: true,
            can_change_status: true,
            can_access_suppliers: true,
            can_access_supplier_accounts: true,
            can_access_order_receiving: true,
            can_access_supplier_invoices: true,
            can_access_branch_withdrawals: true,
            can_access_discounts_comparison: true,
            can_manage_team: true,
            ...(matchedOwner.permissions || {})
          }
        };
        const token = generateToken(ownerPayload, JWT_SECRET);
        return res.json({
          success: true,
          token,
          user: ownerPayload
        });
      }

      // 1. البحث في جدول outstock_users أولاً (باستثناء admin-stock)
      const userRes = await db.query(
        "SELECT * FROM public.outstock_users WHERE (LOWER(username) = $1 OR username = $2) AND is_active = true AND username <> 'admin-stock'",
        [cleanUser, stdUser]
      );

      if (userRes.rows.length > 0) {
        const user = userRes.rows[0];
        const uPass = String(user.password || '').trim();
        if (cleanPass === uPass || (stdPass && toStdDigits(uPass) === stdPass)) {
          let allowedBranches = [];
          if (user.role === 'procurement' || user.role === 'procurement_officer' || user.role === 'cosmetics_officer') {
            const accessRes = await db.query(
              'SELECT branch_id FROM public.outstock_user_branch_access WHERE user_id = $1',
              [user.id]
            );
            allowedBranches = accessRes.rows.map(r => r.branch_id);
          }

          let branchData = null;
          if (user.branch_id) {
            const bDbRes = await db.query('SELECT * FROM public.outstock_branches WHERE id = $1', [user.branch_id]);
            if (bDbRes.rows.length > 0) {
              branchData = bDbRes.rows[0];
            }
          }

          const targetRole = user.role === 'branch' ? 'outstock_branch' : (
            ['procurement', 'procurement_officer', 'cosmetics_officer', 'procurement_manager'].includes(user.role)
              ? `outstock_${user.role}`
              : user.role
          );
          let userPermissions = user.permissions || (
            user.role === 'procurement_manager' || user.role === 'owner'
              ? { can_edit_items: true, can_view_orders: true, can_change_status: true, can_access_suppliers: true, can_manage_team: true }
              : {}
          );

          const isCosmetics = user.role === 'cosmetics_officer' || userPermissions.category_scope === 'cosmetics';
          const effectiveCategoryScope = isCosmetics ? 'cosmetics' : (userPermissions.category_scope || 'all');
          const isMgrOrOwner = user.role === 'procurement_manager' || user.role === 'owner' || user.username === 'admin-stock' || user.username === 'saif';
          const canViewMedicalSupplies = isMgrOrOwner ? true : (isCosmetics ? false : Boolean(userPermissions.can_view_medical_supplies));
          const canViewPaperwork = isMgrOrOwner ? true : (isCosmetics ? false : Boolean(userPermissions.can_view_paperwork));
          userPermissions = {
            ...userPermissions,
            can_view_medical_supplies: canViewMedicalSupplies,
            can_view_paperwork: canViewPaperwork,
            ...(isCosmetics ? { category_scope: 'cosmetics' } : {})
          };

          const userPayload = {
            id: user.id,
            username: user.username,
            fullName: user.full_name,
            name: user.full_name,
            role: targetRole,
            category_scope: effectiveCategoryScope,
            branchId: user.branch_id,
            allowedBranches,
            branchData,
            permissions: userPermissions,
            ...(userPermissions || {})
          };

          const token = generateToken(userPayload, JWT_SECRET);

          return res.json({
            success: true,
            token,
            user: userPayload
          });
        }
      }

      // 2. البحث في فروع النواقص المسجلة مباشرة (outstock_branches)
      const branchRes = await db.query(
        'SELECT * FROM public.outstock_branches WHERE (LOWER(username) = $1 OR username = $2) AND is_active = true',
        [cleanUser, stdUser]
      );

      if (branchRes.rows.length > 0) {
        const branch = branchRes.rows[0];
        const bPass = String(branch.password || '').trim();
        if (cleanPass === bPass || (stdPass && toStdDigits(bPass) === stdPass)) {
          const token = generateToken({
            id: `branch_user_${branch.id}`,
            username: branch.username || branch.code || branch.id,
            fullName: branch.name,
            role: 'outstock_branch',
            branchId: branch.id,
            branchData: branch
          }, JWT_SECRET);

          return res.json({
            success: true,
            token,
            user: {
              id: `branch_user_${branch.id}`,
              username: branch.username || branch.code || branch.id,
              fullName: branch.name,
              name: branch.name,
              role: 'outstock_branch',
              branchId: branch.id,
              branchData: branch
            }
          });
        }
      }

      // 3. البحث في موظفي الـ HR الحاصلين على صلاحية النواقص وإدارة المشتريات
      try {
        const appSettings = await getSafeHrSettings();
        const org = appSettings?.orgSettings || {};
        const empAccessMap = org.employeeUnifiedAccess || {};
        const emps = appSettings?.employees || [];

        const matchedEmp = emps.find(item => {
          if (!item) return false;
          const eCode = String(item.code || '').trim().toLowerCase();
          const eId = String(item.id || '').trim().toLowerCase();
          const eUser = String(item.username || '').trim().toLowerCase();
          const ePhone = String(item.phone || '').trim();
          const uAccess = empAccessMap[item.id] || empAccessMap[item.code] || null;
          const uCustomUser = uAccess?.username ? String(uAccess.username).trim().toLowerCase() : '';

          return (
            eCode === cleanUser ||
            eId === cleanUser ||
            eUser === cleanUser ||
            ePhone === cleanUser ||
            (uCustomUser && uCustomUser === cleanUser) ||
            (stdUser && (toStdDigits(eCode) === stdUser || toStdDigits(eId) === stdUser || toStdDigits(eUser) === stdUser || toStdDigits(ePhone) === stdUser || (uCustomUser && toStdDigits(uCustomUser) === stdUser)))
          );
        });

        if (matchedEmp) {
          const uAccess = empAccessMap[matchedEmp.id] || empAccessMap[matchedEmp.code] || null;
          const ePass = String(matchedEmp.password || '').trim();
          const uPass = uAccess?.password ? String(uAccess.password).trim() : '';

          const isPassOk = cleanPass === ePass ||
            (uPass && cleanPass === uPass) ||
            (stdPass && toStdDigits(ePass) === stdPass) ||
            (uPass && stdPass && toStdDigits(uPass) === stdPass) ||
            (!ePass && !uPass && (cleanPass === '123' || stdPass === '123'));

          if (isPassOk && uAccess?.isEnabled !== false && uAccess?.permissions?.outstockHandling?.enabled) {
            const outstockPerm = uAccess.permissions.outstockHandling;
            const isProcMgr = outstockPerm.role === 'procurement_manager';
            const role = isProcMgr ? 'procurement_manager' : (
              outstockPerm.role === 'cosmetics_officer' ? 'cosmetics_officer' : (
                outstockPerm.role === 'branch' ? 'outstock_branch' : 'procurement_officer'
              )
            );

            const savedPerms = outstockPerm.permissions || outstockPerm.customPermissions || {};
            const userPermissions = {
              can_edit_items: savedPerms.can_edit_items !== undefined ? Boolean(savedPerms.can_edit_items) : true,
              can_view_orders: savedPerms.can_view_orders !== false,
              can_change_status: savedPerms.can_change_status !== undefined ? Boolean(savedPerms.can_change_status) : true,
              can_access_suppliers: savedPerms.can_access_suppliers !== undefined ? Boolean(savedPerms.can_access_suppliers) : true,
              can_access_supplier_accounts: savedPerms.can_access_supplier_accounts !== undefined ? Boolean(savedPerms.can_access_supplier_accounts) : isProcMgr,
              can_access_order_receiving: savedPerms.can_access_order_receiving !== undefined ? Boolean(savedPerms.can_access_order_receiving) : true,
              can_access_supplier_invoices: savedPerms.can_access_supplier_invoices !== undefined ? Boolean(savedPerms.can_access_supplier_invoices) : isProcMgr,
              can_access_branch_withdrawals: savedPerms.can_access_branch_withdrawals !== undefined ? Boolean(savedPerms.can_access_branch_withdrawals) : isProcMgr,
              can_access_discounts_comparison: savedPerms.can_access_discounts_comparison !== undefined ? Boolean(savedPerms.can_access_discounts_comparison) : isProcMgr,
              can_access_pharmafly: Boolean(savedPerms.can_access_pharmafly),
              can_access_order_returns: savedPerms.can_access_order_returns !== undefined ? Boolean(savedPerms.can_access_order_returns) : (role === 'cosmetics_officer' || isProcMgr),
              can_delivery_tracking: savedPerms.can_delivery_tracking !== undefined ? Boolean(savedPerms.can_delivery_tracking) : true,
              can_unavailable_items: savedPerms.can_unavailable_items !== undefined ? Boolean(savedPerms.can_unavailable_items) : true,
              can_access_procurement_whatsapp: savedPerms.can_access_procurement_whatsapp !== undefined ? Boolean(savedPerms.can_access_procurement_whatsapp) : true,
              can_access_medications_catalog: Boolean(savedPerms.can_access_medications_catalog),
              can_access_complaints: savedPerms.can_access_complaints !== undefined ? Boolean(savedPerms.can_access_complaints) : true,
              can_access_cosmetics_customers: savedPerms.can_access_cosmetics_customers !== undefined ? Boolean(savedPerms.can_access_cosmetics_customers) : (role === 'cosmetics_officer' || isProcMgr),
              can_view_medical_supplies: isProcMgr ? true : (role === 'cosmetics_officer' ? false : Boolean(savedPerms.can_view_medical_supplies)),
              can_view_paperwork: isProcMgr ? true : (role === 'cosmetics_officer' ? false : Boolean(savedPerms.can_view_paperwork)),
              can_manage_team: savedPerms.can_manage_team !== undefined ? Boolean(savedPerms.can_manage_team) : isProcMgr,
              category_scope: role === 'cosmetics_officer' ? 'cosmetics' : (savedPerms.category_scope || 'all')
            };

            const userPayload = {
              id: matchedEmp.id,
              username: uAccess.username || matchedEmp.username || matchedEmp.code || cleanUser,
              fullName: matchedEmp.fullName || matchedEmp.name,
              name: matchedEmp.fullName || matchedEmp.name,
              role: role === 'outstock_branch' ? 'outstock_branch' : `outstock_${role}`,
              originalRole: role,
              isProcurementManager: isProcMgr,
              allBranchesAccess: isProcMgr || outstockPerm.allBranchesAccess || outstockPerm.assignedBranchId === 'ALL' || outstockPerm.assignedBranchId === 'all',
              branchId: outstockPerm.assignedBranchId || matchedEmp.branchId,
              allowedBranches: outstockPerm.assignedBranchIds || (outstockPerm.assignedBranchId ? [outstockPerm.assignedBranchId] : []),
              permissions: userPermissions,
              ...userPermissions
            };

            const token = generateToken(userPayload, JWT_SECRET);
            return res.json({
              success: true,
              token,
              user: userPayload
            });
          }
        }
      } catch (hrLoginErr) {
        console.warn('[Outstock HR Employee Login Check Warn]:', hrLoginErr.message);
      }

      return res.status(401).json({ success: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة في نظام النواقص' });
    } catch (err) {
      console.error('[OutStock Login Error]:', err);
      res.status(500).json({ success: false, error: 'حدث خطأ في الخادم أثناء تسجيل الدخول لنظام النواقص' });
    }
  });

  // فحص الجلسة الحالية
  app.get('/api/outstock/me', authMiddleware, async (req, res) => {
    try {
      res.json({ success: true, user: req.outstockUser });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تغيير كلمة المرور (يدعم outstock_users وحسابات المالك في app_settings)
  app.post('/api/outstock/change-password', authMiddleware, async (req, res) => {
    try {
      const { oldPassword, newPassword } = req.body || {};
      if (!newPassword || String(newPassword).trim().length < 3) {
        return res.status(400).json({ success: false, error: 'كلمة المرور الجديدة يجب أن تكون 3 أحرف على الأقل' });
      }
      if (req.outstockUser?.isFallbackAuth) {
        return res.status(401).json({ success: false, error: 'غير مصرح - يرجى تسجيل الدخول بحساب فعلي أولاً' });
      }

      const userId = req.outstockUser.id;
      const userRes = await db.query('SELECT * FROM public.outstock_users WHERE id = $1', [userId]);
      if (userRes.rows.length > 0) {
        const user = userRes.rows[0];
        if (String(user.password || '').trim() !== String(oldPassword || '').trim()) {
          return res.status(400).json({ success: false, error: 'كلمة المرور الحالية غير صحيحة' });
        }
        await db.query('UPDATE public.outstock_users SET password = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [String(newPassword).trim(), userId]);
        return res.json({ success: true, message: 'تم تحديث كلمة المرور بنجاح' });
      }

      // دعم تغيير كلمة مرور المالك المسجل في app_settings (saif أو systemOwners)
      if (req.outstockUser?.role === 'owner') {
        const appSetRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
        if (appSetRes.rows.length > 0) {
          const rawVal = appSetRes.rows[0].value_data;
          const appData = typeof rawVal === 'string' ? JSON.parse(rawVal) : (rawVal || {});
          const org = appData.orgSettings || {};
          const cleanOld = String(oldPassword || '').trim();
          const stdOld = toStdDigits(cleanOld);
          const cleanNew = String(newPassword).trim();
          const uName = String(req.outstockUser?.username || '').trim().toLowerCase();

          if (uName === 'saif' || userId === 'owner_master_saif') {
            const currentPass = String(org.ownerPassword || '181013').trim();
            if (cleanOld !== currentPass && stdOld !== toStdDigits(currentPass)) {
              return res.status(400).json({ success: false, error: 'كلمة المرور الحالية للمالك غير صحيحة' });
            }
            org.ownerPassword = cleanNew;
            appData.orgSettings = org;
            await db.query(
              "UPDATE public.app_settings SET value_data = $1::jsonb WHERE key_name = 'pharmacy-tracker-data'",
              [JSON.stringify(appData)]
            );
            return res.json({ success: true, message: 'تم تحديث كلمة مرور المالك بنجاح' });
          }

          const systemOwners = Array.isArray(org.systemOwners) ? org.systemOwners : [];
          const idx = systemOwners.findIndex(o => o && (o.id === userId || String(o.username || '').trim().toLowerCase() === uName));
          if (idx !== -1) {
            const currentPass = String(systemOwners[idx].password || '').trim();
            if (cleanOld !== currentPass && stdOld !== toStdDigits(currentPass)) {
              return res.status(400).json({ success: false, error: 'كلمة المرور الحالية غير صحيحة' });
            }
            systemOwners[idx].password = cleanNew;
            org.systemOwners = systemOwners;
            appData.orgSettings = org;
            await db.query(
              "UPDATE public.app_settings SET value_data = $1::jsonb WHERE key_name = 'pharmacy-tracker-data'",
              [JSON.stringify(appData)]
            );
            return res.json({ success: true, message: 'تم تحديث كلمة مرور المالك بنجاح' });
          }
        }
      }

      res.status(404).json({ success: false, error: 'المستخدم غير موجود' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1.5 كتالوج هيئة الدواء المصرية ودراج آي (EDA & Drug Eye Medications Engine)
  // ───────────────────────────────────────────────────────────────────────────

  // بحث ذكي لحظي وسريع جداً عن الأدوية المصرية ومطابقتها مع دعم تصنيف الأدوية ومستحضرات التجميل
  app.get('/api/outstock/medications/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const limit = parseInt(req.query.limit || 40, 10);
      const itemType = req.query.itemType || req.query.category || null;
      const medications = await searchEdaMedications(db, q, limit, itemType);
      res.json({ success: true, medications });
    } catch (err) {
      console.warn('[Medication Search Warn]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // فحص مباشر وفوري بالباركود الدولي (Barcode GTIN Lookup)
  app.get('/api/outstock/medications/barcode/:barcode', async (req, res) => {
    try {
      const barcode = String(req.params.barcode || '').trim();
      if (!barcode) {
        return res.status(400).json({ success: false, error: 'يرجى تقديم باركود صالح' });
      }

      const medication = await searchEdaMedicationsByBarcode(db, barcode);
      if (!medication) {
        return res.status(404).json({ success: false, error: 'لم يتم العثور على دواء بهذا الباركود' });
      }

      res.json({ success: true, medication });
    } catch (err) {
      console.warn('[Medication Barcode Warn]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حالة المزامنة اللحظية الشاملة وتاريخ آخر تحديث سحابي
  app.get('/api/outstock/medications/sync-status', async (req, res) => {
    try {
      const status = await getMedicationsSyncStatus(db);
      res.json(status);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });



  // مزامنة واستيراد قوائم التسعير الجبري الجديدة من هيئة الدواء أو ملفات Drug Eye
  app.post('/api/outstock/medications/sync', authMiddleware, async (req, res) => {
    try {
      const { medications, source } = req.body || {};
      if (!Array.isArray(medications) || medications.length === 0) {
        return res.status(400).json({ success: false, error: 'مطلوب مصفوفة أدوية صالحة للتحديث' });
      }

      const result = await syncOrUpdateMedications(db, medications, source || 'تحديث قائمة أسعار هيئة الدواء الرسمية');
      broadcastOutstock('outstock:medications_synced', { timestamp: new Date().toISOString(), result });
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إحصائيات كتالوج الأدوية المصرية وسجل تحريك الأسعار
  app.get('/api/outstock/medications/stats', authMiddleware, async (req, res) => {
    try {
      const catScope = req.query.category_scope || req.query.categoryScope || null;
      const isCosmScope = catScope === 'cosmetics' || req.outstockUser?.category_scope === 'cosmetics' || req.outstockUser?.role === 'cosmetics_officer';
      const whereMeds = isCosmScope ? "WHERE item_type = 'cosmetics'" : '';

      const statsRes = await db.query(`
        SELECT
          COUNT(*)::int as total_medications,
          COUNT(*) FILTER (WHERE is_table_drug = true)::int as table_drugs_count,
          COUNT(*) FILTER (WHERE is_refrigerated = true)::int as refrigerated_count,
          (SELECT COUNT(*)::int FROM public.outstock_price_audit_logs) as total_price_revisions
        FROM public.outstock_medications
        ${whereMeds}
      `);

      const recentRevisionsRes = await db.query(`
        SELECT * FROM public.outstock_price_audit_logs
        ORDER BY created_at DESC
        LIMIT 20
      `);

      res.json({
        success: true,
        stats: statsRes.rows[0],
        recentRevisions: recentRevisionsRes.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث سعر صنف محدد من شاشة البيع أو الإدارة وتعميمه لحظياً مع التوثيق
  app.post('/api/outstock/medications/update-price', authMiddleware, async (req, res) => {
    try {
      const isOwnerOrMgr = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'outstock_procurement_manager' ||
        req.outstockUser?.isProcurementManager ||
        req.outstockUser?.username === 'saif' ||
        req.outstockUser?.username === 'admin-stock';
      if (!isOwnerOrMgr && req.outstockUser?.permissions?.can_edit_items === false) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية تعديل بيانات أو أسعار الأصناف' });
      }

      const { medicationId, newPublicPrice, packSize, reason, decreeNumber } = req.body || {};
      const changedBy = req.user?.username || req.user?.full_name || 'صيدلي الفرع';

      const result = await updateMedicationPrice(db, {
        medicationId,
        newPublicPrice,
        packSize,
        reason: reason || 'تعديل السعر الرسمي عند البيع/الاستلام',
        changedBy,
        decreeNumber
      });

      broadcastOutstock('outstock:price_updated', result);
      res.json(result);
    } catch (err) {
      console.warn('[Update Price Warn]:', err.message);
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // تحديث جماعي للأسعار من ملفات الإكسل أو منشورات هيئة الدواء
  app.post('/api/outstock/medications/bulk-price-update', authMiddleware, async (req, res) => {
    try {
      const isOwnerOrMgr = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'outstock_procurement_manager' ||
        req.outstockUser?.isProcurementManager ||
        req.outstockUser?.username === 'saif';
      if (!isOwnerOrMgr && req.outstockUser?.permissions?.can_edit_items === false) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية تعديل أسعار الأصناف جماعياً' });
      }
      if (req.outstockUser?.isFallbackAuth) {
        return res.status(403).json({ success: false, error: 'غير مصرح - يتطلب جلسة مصادقة فعالة' });
      }

      const { items, source, decreeNumber } = req.body || {};
      const changedBy = req.user?.username || 'إدارة المشتريات';

      const result = await bulkUpdateMedicationPrices(db, {
        items,
        source: source || 'منشور التسعيرة الجبرية - هيئة الدواء',
        decreeNumber,
        changedBy
      });

      broadcastOutstock('outstock:bulk_prices_updated', {
        timestamp: new Date().toISOString(),
        summary: result
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // مزامنة كتالوج الأدوية سحابياً مع التحديثات الرسمية
  app.post('/api/outstock/medications/sync-cloud', authMiddleware, async (req, res) => {
    try {
      const result = await syncCatalogFromCloud(db, (progress) => {
        try {
          broadcastOutstock('outstock:cloud_sync_progress', progress);
        } catch { }
      });
      if (result.success) {
        broadcastOutstock('outstock:cloud_sync_completed', result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // استرجاع سجل تدقيق وتاريخ تغيرات الأسعار الرسمية
  app.get('/api/outstock/medications/price-audit-logs', authMiddleware, async (req, res) => {
    try {
      const { page, limit, search } = req.query || {};
      const result = await getPriceAuditLogs(db, { page, limit, search });
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // كارتة الصنف الشاملة والبدائل وسجل تحريك الأسعار
  app.get('/api/outstock/medications/:id/master-card', authMiddleware, async (req, res) => {
    try {
      const result = await getMedicationMasterCard(db, req.params.id);
      res.json(result);
    } catch (err) {
      res.status(404).json({ success: false, error: err.message });
    }
  });

  // إضافة صنف دوائي جديد للكتالوج المركزي (متاح للمالك وللصيدلي بالفرع)
  app.post('/api/outstock/medications', authMiddleware, async (req, res) => {
    try {
      const userRole = (req.outstockUser?.role === 'owner' || req.outstockUser?.role === 'admin') ? 'owner' : 'branch';
      const username = req.outstockUser?.username || req.outstockUser?.full_name || 'صيدلي الفرع';

      const result = await addNewMedication(db, req.body, userRole, username);
      broadcastOutstock('outstock:medication_added', result);
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // تعديل بيانات الصنف أو السعر
  // (الصيدلي بالفرع مصرح له فقط بزيادة السعر إلى سعر أعلى وليس أقل، بينما المالك يعدل كامل البيانات)
  app.put('/api/outstock/medications/:id', authMiddleware, async (req, res) => {
    try {
      const isOwnerOrMgr = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'outstock_procurement_manager' ||
        req.outstockUser?.isProcurementManager ||
        req.outstockUser?.username === 'saif' ||
        req.outstockUser?.username === 'admin-stock';
      if (!isOwnerOrMgr && req.outstockUser?.permissions?.can_edit_items === false) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية تعديل بيانات أو أسعار الأصناف' });
      }

      const userRole = (req.outstockUser?.role === 'owner' || req.outstockUser?.role === 'admin') ? 'owner' : 'branch';
      const username = req.outstockUser?.username || req.outstockUser?.full_name || 'المستخدم';

      const result = await updateMedicationDetails(db, req.params.id, req.body, userRole, username);
      broadcastOutstock('outstock:price_updated', result);
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // حذف صنف من كتالوج وتسعير الأدوية نهائياً
  app.delete('/api/outstock/medications/:id', authMiddleware, async (req, res) => {
    try {
      const canDelete = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.username === 'admin-stock' ||
        Boolean(req.outstockUser?.permissions?.can_edit_items);
      if (!canDelete) {
        return res.status(403).json({ success: false, error: 'غير مصرح بحذف الأصناف من كتالوج الأدوية' });
      }

      const medId = req.params.id;
      const medCheck = await db.query('SELECT * FROM public.outstock_medications WHERE id = $1', [medId]);
      if (medCheck.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الصنف المطلوب حذفه غير موجود بالكتالوج' });
      }

      const med = medCheck.rows[0];

      // حذف الصنف من الكتالوج
      await db.query('DELETE FROM public.outstock_medications WHERE id = $1', [medId]);

      // توثيق الحذف في سجل التدقيق الرقابي
      try {
        await db.query(`
          INSERT INTO public.outstock_audit_logs (
            user_id, username, action_type, target_entity, target_id, details_json, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
        `, [
          req.outstockUser.id,
          req.outstockUser.username,
          'delete_medication',
          'medication',
          medId,
          JSON.stringify({
            trade_name_ar: med.trade_name_ar,
            trade_name_en: med.trade_name_en,
            generic_name: med.generic_name,
            public_price: med.public_price,
            deleted_by: req.outstockUser.username
          })
        ]);
      } catch (logErr) {
        console.warn('[Audit Log Delete Med Warning]:', logErr.message);
      }

      broadcastOutstock('outstock:medication_deleted', {
        medicationId: medId,
        trade_name_ar: med.trade_name_ar,
        deletedBy: req.outstockUser.username
      });

      res.json({
        success: true,
        message: `تم حذف صنف (${med.trade_name_ar}) من كتالوج الأدوية بنجاح`
      });
    } catch (err) {
      console.error('[Delete Medication Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // استرجاع تحليلات التقارير المالية للمالك والفروع
  app.get('/api/outstock/reports/financial', authMiddleware, async (req, res) => {
    try {
      const canViewFinancial = !req.outstockUser?.isFallbackAuth && (
        req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'admin' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'outstock_procurement_manager' ||
        req.outstockUser?.isOwner === true
      );
      if (!canViewFinancial) {
        return res.status(403).json({ success: false, error: 'غير مصرح - التقارير المالية متاحة للمالك والإدارة فقط' });
      }
      const { branchId, fromDate, toDate, month, orderType = 'customer', forceRefresh } = req.query || {};
      let effFrom = fromDate || null;
      let effTo = toDate || null;
      if (!effFrom && !effTo && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const [yr, mo] = String(month).split('-').map(Number);
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        effFrom = `${month}-01`;
        effTo = `${month}-${String(lastDay).padStart(2, '0')}`;
      }
      const cleanOrderType = ['customer', 'branch', 'all'].includes(String(orderType || '').toLowerCase())
        ? String(orderType).toLowerCase()
        : 'customer';
      const curYm = getCurrentCairoMonthTag();
      const isHistorical = Boolean(effTo && effTo.slice(0, 7) < curYm);
      const cacheKey = `fin:${cleanOrderType}:${branchId || 'all'}:${effFrom || ''}:${effTo || ''}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(cacheKey);
        if (cached) return res.json(cached);
      }
      const result = await getFinancialReportsData(db, { branchId, fromDate: effFrom, toDate: effTo, orderType: cleanOrderType });
      if (result?.success) setOwnerCache(cacheKey, result, isHistorical ? 180000 : 45000, { isHistorical });
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── إعدادات وهوية نظام النواقص العامة ومناطق التوصيل وواتساب المشتريات ──
  app.get('/api/outstock/settings', authMiddleware, async (req, res) => {
    try {
      const row = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings'");
      const settings = row.rows[0]?.setting_value ? { ...row.rows[0].setting_value } : {};

      // في حال لم يتم تعيين شعار بعد في إعدادات النواقص، جلب الشعار من orgSettings تلقائياً كـ Fallback
      if (!settings.pharmacyLogo && !settings.logoUrl) {
        try {
          const appSetRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
          const appVal = appSetRes.rows[0]?.value_data;
          const fallbackLogo = appVal?.orgSettings?.logoUrl || appVal?.orgSettings?.logo || '';
          if (fallbackLogo) {
            settings.pharmacyLogo = fallbackLogo;
            settings.logoUrl = fallbackLogo;
          }
        } catch { }
      }

      res.json({ success: true, settings });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/settings', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.isFallbackAuth) {
        return res.status(403).json({ success: false, error: 'غير مصرح - يتطلب جلسة مصادقة فعالة' });
      }
      const incoming = req.body || {};
      const existing = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings'");
      const prev = existing.rows[0]?.setting_value || {};

      const isOwner = req.outstockUser?.role === 'owner' || req.outstockUser?.isOwner === true;

      // 🔒 حماية أمنية مشددة: تعديل الإعدادات السيادية للمنظومة متاح للمالك فقط
      const isModifyingProcPhone = incoming.procurementWhatsappPhone !== undefined && String(incoming.procurementWhatsappPhone).trim() !== String(prev.procurementWhatsappPhone || '').trim();
      const isModifyingCosmPhone = incoming.cosmeticsWhatsappPhone !== undefined && String(incoming.cosmeticsWhatsappPhone).trim() !== String(prev.cosmeticsWhatsappPhone || '').trim();
      const ownerOnlyKeys = ['ownerWhatsappPhones', 'pharmacyName', 'pharmacyLogo', 'logoUrl', 'pharmacySlogan', 'pharmacyInvoiceFooter', 'deliveryZones', 'returns_allowed_days', 'returnsAllowedDays', 'returnsPolicyNotes', 'speedSlaBuckets', 'procurementSlaWorkingHours'];
      const touchesOwnerKeys = ownerOnlyKeys.some((k) => incoming[k] !== undefined && JSON.stringify(incoming[k]) !== JSON.stringify(prev[k]));

      if ((isModifyingProcPhone || isModifyingCosmPhone || touchesOwnerKeys) && !isOwner) {
        return res.status(403).json({
          success: false,
          error: 'غير مصرح - تعديل إعدادات المنظومة وهوية الصيدلية وأرقام الإدارة متاح لحساب المالك فقط 🔒'
        });
      }

      const merged = { ...prev, ...incoming };

      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('general_settings', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(merged)]);

      broadcastOutstock('outstock:settings_updated', { settings: merged });
      res.json({ success: true, settings: merged, message: 'تم حفظ وتحديث الإعدادات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 1.5 استوديو قوالب واتساب نظام OutStock (قراءة / تعديل / استعادة / اختبار) ──
  app.get('/api/outstock/whatsapp-templates', authMiddleware, async (req, res) => {
    try {
      const config = await getOutstockTemplatesConfigFromDb(db, true);
      res.json({
        success: true,
        groups: OUTSTOCK_TEMPLATE_GROUPS,
        catalog: OUTSTOCK_TEMPLATE_CATALOG,
        config
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/whatsapp-templates', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح — تعديل قوالب نظام OutStock متاح للمالك فقط 🔒' });
      }
      const { templates = {}, templateKey = null, text = null, enabled = true } = req.body || {};
      const current = await getOutstockTemplatesConfigFromDb(db, true);
      const nextRaw = {
        configRevision: Number(current.configRevision || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: req.outstockUser?.fullName || req.outstockUser?.username || 'owner',
        templates: { ...current.templates }
      };

      if (templateKey && typeof text === 'string') {
        const existingParts = nextRaw.templates[templateKey]?.parts;
        nextRaw.templates[templateKey] = {
          key: templateKey,
          text,
          enabled: enabled !== false,
          ...(req.body?.parts && typeof req.body.parts === 'object' ? { parts: req.body.parts } : (existingParts ? { parts: existingParts } : {})),
          updatedAt: nextRaw.updatedAt
        };
      } else if (templates && typeof templates === 'object') {
        for (const [k, v] of Object.entries(templates)) {
          if (typeof v === 'string') {
            nextRaw.templates[k] = { key: k, text: v, enabled: true, parts: nextRaw.templates[k]?.parts, updatedAt: nextRaw.updatedAt };
          } else if (v && typeof v === 'object') {
            nextRaw.templates[k] = {
              key: k,
              text: typeof v.text === 'string' ? v.text : (nextRaw.templates[k]?.text || ''),
              enabled: v.enabled !== false,
              parts: v.parts && typeof v.parts === 'object' ? v.parts : nextRaw.templates[k]?.parts,
              updatedAt: nextRaw.updatedAt
            };
          }
        }
      }

      const normalized = normalizeOutstockTemplatesConfig(nextRaw);
      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('outstock_whatsapp_templates', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(normalized)]);

      invalidateOutstockTemplatesCache();
      broadcastOutstock('outstock:templates_updated', { config: normalized });
      res.json({ success: true, config: normalized, message: '✅ تم حفظ وتعميم قوالب OutStock بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/whatsapp-templates/reset', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح — استعادة القوالب متاح للمالك فقط 🔒' });
      }
      const { templateKey = null } = req.body || {};
      const current = await getOutstockTemplatesConfigFromDb(db, true);
      let nextRaw;
      if (templateKey) {
        const nextTemplates = { ...current.templates };
        delete nextTemplates[templateKey];
        nextRaw = {
          configRevision: Number(current.configRevision || 0) + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: req.outstockUser?.fullName || req.outstockUser?.username || 'owner',
          templates: nextTemplates
        };
      } else {
        nextRaw = {
          configRevision: Number(current.configRevision || 0) + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: req.outstockUser?.fullName || req.outstockUser?.username || 'owner',
          templates: {}
        };
      }

      const normalized = normalizeOutstockTemplatesConfig(nextRaw);
      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('outstock_whatsapp_templates', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(normalized)]);

      invalidateOutstockTemplatesCache();
      broadcastOutstock('outstock:templates_updated', { config: normalized });
      res.json({
        success: true,
        config: normalized,
        message: templateKey ? '🔄 تم استعادة القالب للنص الافتراضي بنجاح' : '🔄 تم استعادة كافة القوالب الافتراضية بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/whatsapp-templates/test-send', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      const { templateKey, text = null, phone = null } = req.body || {};
      const def = OUTSTOCK_TEMPLATE_CATALOG.find((t) => t.key === templateKey);
      if (!def) {
        return res.status(404).json({ success: false, error: 'القالب غير موجود' });
      }

      const cfg = await getOutstockTemplatesConfigFromDb(db, true);
      const overrideCfg = typeof text === 'string'
        ? { ...cfg, templates: { ...cfg.templates, [templateKey]: { key: templateKey, text, enabled: true } } }
        : cfg;
      const rendered = renderOutstockTemplate(templateKey, def.sampleData || {}, overrideCfg);

      let targetPhones = phone ? [String(phone).trim()] : await resolveOwnerWhatsappPhones(db, getSafeHrSettings);
      targetPhones = targetPhones.filter(Boolean);
      if (targetPhones.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد رقم هاتف أو إضافة رقم للمالك أولاً' });
      }

      const testMsg = `🧪 *معاينة تجريبية لقالب: ${def.title}*\n━━━━━━━━━━━━━━━━━━\n${rendered}`;
      const sent = await sendOutstockWhatsApp({ phone: targetPhones[0], message: testMsg });
      res.json({
        success: Boolean(sent),
        phone: targetPhones[0],
        message: sent ? `✅ تم إرسال الرسالة التجريبية إلى ${targetPhones[0]}` : '⚠️ تعذر التسليم عبر خادم الواتساب، تأكد من اقتران الجلسة'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 1.6 تبويب مراقبة النظام والتقرير الشامل (تقارير + PDF + جدولة + سجل) ──
  app.get('/api/outstock/monitoring/comprehensive-report', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح — مراقبة النظام الشاملة متاحة للمالك فقط 🔒' });
      }
      const { fromDate, toDate, rangeMode = 'today', branchId = 'all', orderType = 'all', sections } = req.query || {};
      let includedSections = DEFAULT_MONITORING_SECTIONS;
      if (sections) {
        try {
          includedSections = { ...DEFAULT_MONITORING_SECTIONS, ...JSON.parse(sections) };
        } catch { }
      }

      const [reportData, templatesConfig] = await Promise.all([
        compileOutstockMonitoringReport(db, {
          fromDate,
          toDate,
          rangeMode,
          branchId,
          orderType,
          includedSections,
          getSettingsFromStorage: getSafeHrSettings
        }),
        getOutstockTemplatesConfigFromDb(db)
      ]);

      const whatsappMessage = formatOutstockMonitoringWhatsAppMessage(reportData, templatesConfig);
      const pdfHtml = buildOutstockMonitoringPdfHtml(reportData);

      res.json({
        success: true,
        report: reportData,
        whatsappMessage,
        pdfHtml
      });
    } catch (err) {
      console.error('[OutStock Monitoring Report Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/monitoring/comprehensive-report/pdf', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).send('غير مصرح');
      }
      const { fromDate, toDate, rangeMode = 'today', branchId = 'all', sections } = req.query || {};
      let includedSections = DEFAULT_MONITORING_SECTIONS;
      if (sections) {
        try {
          includedSections = { ...DEFAULT_MONITORING_SECTIONS, ...JSON.parse(sections) };
        } catch { }
      }

      const reportData = await compileOutstockMonitoringReport(db, {
        fromDate,
        toDate,
        rangeMode,
        branchId,
        includedSections,
        getSettingsFromStorage: getSafeHrSettings
      });
      const pdfHtml = buildOutstockMonitoringPdfHtml(reportData);
      const pdfBuffer = await renderOutstockPdfBuffer(pdfHtml);
      if (!pdfBuffer) {
        return res.status(502).send('تعذر توليد ملف PDF عبر خادم الطباعة');
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="OutStock_Monitoring_${reportData.meta.fromDate}_to_${reportData.meta.toDate}.pdf"`);
      res.setHeader('Content-Length', pdfBuffer.length);
      res.end(pdfBuffer);
    } catch (err) {
      res.status(500).send(err.message);
    }
  });

  app.post('/api/outstock/monitoring/send-report', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح — متاح للمالك فقط 🔒' });
      }
      const {
        fromDate = null,
        toDate = null,
        rangeMode = 'today',
        branchId = 'all',
        includedSections = DEFAULT_MONITORING_SECTIONS,
        customPhones = null,
        attachPdf = true
      } = req.body || {};

      const result = await dispatchOutstockMonitoringReport(db, {
        fromDate,
        toDate,
        rangeMode,
        branchId,
        includedSections,
        customPhones,
        attachPdf: attachPdf !== false,
        dispatchType: 'manual',
        createdBy: req.outstockUser?.fullName || req.outstockUser?.username || 'owner',
        getSettingsFromStorage: getSafeHrSettings
      });

      if (!result.success) {
        return res.status(400).json(result);
      }

      res.json({
        success: true,
        message: `✅ تم إرسال التقرير الشامل (${attachPdf !== false ? 'رسالة + PDF احترافي' : 'رسالة نصية'}) إلى ${result.sentCount} من أصل ${result.results.length} رقم بنجاح!`,
        ...result
      });
    } catch (err) {
      console.error('[OutStock Monitoring Send Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/monitoring/config', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      const [config, ownerRoutingPhones] = await Promise.all([
        getOutstockMonitoringConfig(db, getSafeHrSettings),
        resolveOwnerWhatsappPhones(db, getSafeHrSettings)
      ]);
      res.json({ success: true, config, ownerRoutingPhones });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/monitoring/config', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح — تعديل جدولة المراقبة للمالك فقط 🔒' });
      }
      const saved = await saveOutstockMonitoringConfig(
        db,
        req.body || {},
        req.outstockUser?.fullName || req.outstockUser?.username || 'owner'
      );
      broadcastOutstock('outstock:monitoring_config_updated', { config: saved });
      res.json({ success: true, config: saved, message: '✅ تم حفظ إعدادات الجدولة وأرقام المالك بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/monitoring/history', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      await ensureOutstockMonitoringSchema(db);
    await ensureProcurementWhatsAppSchema(db);
      const rowsRes = await db.query(
        'SELECT * FROM public.outstock_monitoring_dispatches ORDER BY dispatched_at DESC LIMIT 30'
      );
      res.json({ success: true, history: rowsRes.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/whatsapp/owner-command', async (req, res) => {
    try {
      const { senderPhone, message } = req.body || {};
      const botRes = await handleOutstockOwnerBotCommand(db, {
        senderPhone,
        message,
        getSettingsFromStorage: getSafeHrSettings
      });
      if (!botRes) {
        return res.json({ success: true, handled: false });
      }
      return res.json({ success: true, handled: true, ...botRes });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. إدارة الفروع ومزامنتها من منظومة الرواتب
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/branches', authMiddleware, async (req, res) => {
    try {
      // جلب فروع النواقص المسجلة
      const outstockBranchesRes = await db.query('SELECT * FROM public.outstock_branches ORDER BY name ASC');
      const outstockBranches = outstockBranchesRes.rows;

      // جلب الفروع المسجلة مسبقاً في منظومة الرواتب من app_settings
      let hrBranches = [];
      try {
        if (typeof getSettingsFromStorage === 'function') {
          const mainState = await getSettingsFromStorage('pharmacy-tracker-data');
          if (mainState && Array.isArray(mainState.branches)) {
            hrBranches = mainState.branches;
          }
        }
      } catch (e) {
        console.warn('[OutStock Sync HR Branches Warning]:', e.message);
      }

      res.json({
        success: true,
        branches: outstockBranches,
        hrBranches
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // جلب موظفي وصيادلة الفروع من قاعدة بيانات الـ HR لاستخدامهم في مسؤولي الطلبات (مع استبعاد الدليفري والطيارين)
  app.get('/api/outstock/employees', authMiddleware, async (req, res) => {
    try {
      const { branchId } = req.query || {};
      let employees = [];
      try {
        if (typeof getSettingsFromStorage === 'function') {
          const mainState = await getSettingsFromStorage('pharmacy-tracker-data');
          if (mainState && Array.isArray(mainState.employees)) {
            employees = mainState.employees;
          }
        } else {
          const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
          const sData = sRes.rows[0]?.value_data;
          if (sData && Array.isArray(sData.employees)) {
            employees = sData.employees;
          }
        }
      } catch (e) {
        console.warn('[Outstock Get Employees Warning]:', e.message);
      }

      const DELIVERY_REGEX = /(طيار|دليفري|توصيل|سائق|مندوب توصيل|delivery|driver)/i;
      // استبعاد المستقيلين والمفصولين وعمال الدليفري
      let eligible = employees.filter((emp) => {
        if (!emp || emp.isTerminated || emp.status === 'تم الاستقالة' || emp.status === 'مفصول') return false;
        const job = `${emp.jobTitle || ''} ${emp.role || ''} ${emp.department || ''}`;
        return !DELIVERY_REGEX.test(job);
      });

      // إذا حُدد فرع، نحاول التصفية بالفرع، وإذا كانت النتيجة فارغة نُعيد كافة موظفي الصيدلية النشطين
      if (branchId) {
        const branchMatched = eligible.filter((emp) => {
          return String(emp.branchId) === String(branchId) ||
            String(emp.branch) === String(branchId) ||
            String(emp.workplace) === String(branchId);
        });
        if (branchMatched.length > 0) {
          eligible = branchMatched;
        }
      }

      res.json({
        success: true,
        employees: eligible.map((e) => ({
          id: e.id,
          code: e.code || e.employeeCode || '',
          phone: e.phone || e.whatsappPhone || '',
          name: e.name || e.fullName || '',
          jobTitle: e.jobTitle || 'صيدلي',
          branch: e.branch || '',
          branchId: e.branchId || ''
        }))
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حفظ أو تعديل فرع في نظام النواقص (مع الفصل التام عن يوزرات الـ HR)
  app.post('/api/outstock/branches', authMiddleware, async (req, res) => {
    try {
      const { id, name, code, phone, address, username, password, isActive } = req.body || {};
      if (!id || !name) {
        return res.status(400).json({ success: false, error: 'معرّف واسم الفرع مطلوبان' });
      }

      const cleanUser = username ? String(username).trim().toLowerCase() : null;
      const cleanPass = password ? String(password).trim() : null;

      if (cleanUser) {
        // 1. التحقق الصارم من عدم التعارض مع أي حساب في نظام الـ HR (فروع وموظفين وإدارة)
        const hrCollision = await checkUsernameCollisionWithHr(cleanUser, db, getSettingsFromStorage);
        if (hrCollision) {
          return res.status(400).json({ success: false, error: hrCollision });
        }

        // 2. التحقق من عدم تكرار اسم المستخدم في فروع النواقص الأخرى
        const dupBranchRes = await db.query(
          'SELECT id FROM public.outstock_branches WHERE LOWER(username) = $1 AND id <> $2',
          [cleanUser, id]
        );
        if (dupBranchRes.rows.length > 0) {
          return res.status(400).json({ success: false, error: 'اسم المستخدم هذا مستخدم بالفعل لفرع آخر في نظام النواقص' });
        }

        // 3. التحقق من عدم تكرار اسم المستخدم في جدول مستخدمي النواقص
        const dupUserRes = await db.query(
          'SELECT id FROM public.outstock_users WHERE LOWER(username) = $1 AND id <> $2 AND (branch_id IS NULL OR branch_id <> $3)',
          [cleanUser, `usr_branch_${id}`, id]
        );
        if (dupUserRes.rows.length > 0) {
          return res.status(400).json({ success: false, error: 'اسم المستخدم هذا مستخدم بالفعل لمستخدم آخر في نظام النواقص' });
        }
      }

      await db.query(`
        INSERT INTO public.outstock_branches (id, name, code, phone, address, username, password, is_active, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          code = EXCLUDED.code,
          phone = EXCLUDED.phone,
          address = EXCLUDED.address,
          username = EXCLUDED.username,
          password = CASE WHEN $7 IS NOT NULL AND $7 <> '' THEN $7 ELSE public.outstock_branches.password END,
          is_active = EXCLUDED.is_active,
          updated_at = CURRENT_TIMESTAMP
      `, [id, name, code || null, phone || null, address || null, cleanUser, cleanPass, isActive !== false]);

      // مزامنة فورية مع بيانات app_settings ('pharmacy-tracker-data') لضمان ثبات وتحديث الهاتف في كامل المنظومة
      try {
        const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
        if (sRes.rows.length > 0 && sRes.rows[0].value_data) {
          const trackerData = sRes.rows[0].value_data;
          if (Array.isArray(trackerData.branches)) {
            let found = false;
            trackerData.branches = trackerData.branches.map(b => {
              if (String(b.id) === String(id)) {
                found = true;
                return {
                  ...b,
                  name: name || b.name,
                  phone: phone || b.phone,
                  address: address || b.address
                };
              }
              return b;
            });
            if (found) {
              await db.query(
                "UPDATE public.app_settings SET value_data = $1, updated_at = CURRENT_TIMESTAMP WHERE key_name = 'pharmacy-tracker-data'",
                [JSON.stringify(trackerData)]
              );
            }
          }
        }
      } catch (syncAppErr) {
        console.warn('[Sync Outstock Branch to App Settings Warn]:', syncAppErr.message);
      }

      // أيضاً إضافة/تحديث حساب الفرع في outstock_users برتبة 'branch' لتسجيل الدخول السلس
      if (cleanUser && cleanPass) {
        await db.query(`
          INSERT INTO public.outstock_users (id, username, password, full_name, role, branch_id, is_active, updated_at)
          VALUES ($1, $2, $3, $4, 'branch', $5, true, CURRENT_TIMESTAMP)
          ON CONFLICT (id) DO UPDATE SET
            username = EXCLUDED.username,
            password = EXCLUDED.password,
            full_name = EXCLUDED.full_name,
            role = 'branch',
            branch_id = EXCLUDED.branch_id,
            is_active = true,
            updated_at = CURRENT_TIMESTAMP
        `, [`usr_branch_${id}`, cleanUser, cleanPass, `فرع: ${name}`, id]);
      }

      res.json({ success: true, message: 'تم حفظ بيانات وحساب الفرع في نظام النواقص بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. إدارة مستخدمي المشتريات ومسؤولي الفروع
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/users', authMiddleware, async (req, res) => {
    try {
      const usersRes = await db.query(`
        SELECT u.id, u.username, u.full_name, u.role, u.branch_id, u.phone, u.is_active, u.created_at,
               COALESCE(json_agg(a.branch_id) FILTER (WHERE a.branch_id IS NOT NULL), '[]') as allowed_branches
        FROM public.outstock_users u
        LEFT JOIN public.outstock_user_branch_access a ON u.id = a.user_id
        GROUP BY u.id
        ORDER BY u.created_at DESC
      `);
      res.json({ success: true, users: usersRes.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/users', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser?.isFallbackAuth || !['owner', 'procurement_manager', 'outstock_procurement_manager'].includes(req.outstockUser?.role)) {
        return res.status(403).json({ success: false, error: 'غير مصرح - إدارة حسابات المشتريات متاحة للمالك ومدير المشتريات فقط' });
      }
      const { id, username, password, fullName, role, branchId, phone, isActive, allowedBranches } = req.body || {};
      if (!username || !fullName) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم والاسم الكامل مطلوبان' });
      }

      const cleanUser = String(username).trim().toLowerCase();
      const rawPass = password !== undefined && password !== null ? String(password).trim() : '';
      if (!id && !rawPass) {
        return res.status(400).json({ success: false, error: 'كلمة المرور مطلوبة عند إنشاء مستخدم جديد' });
      }
      const cleanPass = rawPass;
      const targetId = id || `usr_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;

      // 1. التحقق الصارم من عدم التعارض مع أي حساب في نظام الـ HR
      const hrCollision = await checkUsernameCollisionWithHr(cleanUser, db, getSettingsFromStorage);
      if (hrCollision) {
        return res.status(400).json({ success: false, error: hrCollision });
      }

      // 2. التحقق من عدم التكرار في جدول مستخدمي النواقص
      const dupUser = await db.query(
        'SELECT id FROM public.outstock_users WHERE LOWER(username) = $1 AND id <> $2',
        [cleanUser, targetId]
      );
      if (dupUser.rows.length > 0) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم مستخدم بالفعل في نظام النواقص' });
      }

      // 3. التحقق من عدم التكرار كاسم مستخدم لفرع في جدول فروع النواقص
      const dupBranch = await db.query(
        'SELECT id FROM public.outstock_branches WHERE LOWER(username) = $1 AND id <> $2',
        [cleanUser, branchId || '']
      );
      if (dupBranch.rows.length > 0) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم مستخدم كاسم مستخدم لفرع في نظام النواقص' });
      }

      await db.query(`
        INSERT INTO public.outstock_users (id, username, password, full_name, role, branch_id, phone, is_active, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username,
          password = CASE WHEN $3 <> '' THEN $3 ELSE public.outstock_users.password END,
          full_name = EXCLUDED.full_name,
          role = EXCLUDED.role,
          branch_id = EXCLUDED.branch_id,
          phone = EXCLUDED.phone,
          is_active = EXCLUDED.is_active,
          updated_at = CURRENT_TIMESTAMP
      `, [targetId, cleanUser, cleanPass, fullName, role || 'procurement', branchId || null, phone || null, isActive !== false]);

      // تحديث الفروع المصرح بها لمسؤول المشتريات المساعد
      if (Array.isArray(allowedBranches)) {
        await db.query('DELETE FROM public.outstock_user_branch_access WHERE user_id = $1', [targetId]);
        for (const bId of allowedBranches) {
          if (bId) {
            await db.query(
              'INSERT INTO public.outstock_user_branch_access (id, user_id, branch_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
              [`acc_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`, targetId, bId]
            );
          }
        }
      }

      res.json({ success: true, message: 'تم حفظ المستخدم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 4. إدارة العملاء ومنع تكرار رقم الهاتف
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/customers', authMiddleware, async (req, res) => {
    try {
      const { search, branchId, productSearch, itemType, phone, limit } = req.query;
      const parsedLimit = Math.min(5000, Math.max(50, parseInt(limit || 2000, 10) || 2000));
      let query = `
        SELECT c.*, b.name as branch_name,
               (SELECT COUNT(*) FROM public.outstock_orders o WHERE o.customer_id = c.id) as real_orders_count,
               (
                 SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                   'name', oi.medication_name,
                   'itemType', COALESCE(oi.item_type, 'medication'),
                   'status', oi.item_status
                 )), '[]'::jsonb)
                 FROM public.outstock_orders o2
                 JOIN public.outstock_order_items oi ON o2.id = oi.order_id
                 WHERE o2.customer_id = c.id
               ) as requested_products
        FROM public.outstock_customers c
        LEFT JOIN public.outstock_branches b ON c.primary_branch_id = b.id
        WHERE 1=1
      `;
      const params = [];

      if (phone && String(phone).trim()) {
        const cleanP = String(phone).replace(/\D/g, '');
        if (cleanP) {
          const shortP = cleanP.startsWith('0') ? cleanP.slice(1) : (cleanP.startsWith('20') ? cleanP.slice(2) : cleanP);
          params.push(`%${cleanP}%`, `%${shortP}%`);
          const p1 = params.length - 1;
          const p2 = params.length;
          query += ` AND (
            regexp_replace(COALESCE(c.whatsapp_phone, ''), '\\D', '', 'g') ILIKE $${p1} 
            OR regexp_replace(COALESCE(c.whatsapp_phone, ''), '\\D', '', 'g') ILIKE $${p2} 
            OR regexp_replace(COALESCE(c.landline_phone, ''), '\\D', '', 'g') ILIKE $${p1} 
            OR regexp_replace(COALESCE(c.landline_phone, ''), '\\D', '', 'g') ILIKE $${p2}
            OR c.whatsapp_phone ILIKE $${p1} 
            OR c.landline_phone ILIKE $${p1}
          )`;
        }
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const sParam = params.length;
        query += ` AND (
          c.full_name ILIKE $${sParam} OR c.whatsapp_phone ILIKE $${sParam} OR c.customer_code ILIKE $${sParam}
          OR EXISTS (
            SELECT 1 FROM public.outstock_orders o_s
            JOIN public.outstock_order_items oi_s ON o_s.id = oi_s.order_id
            WHERE o_s.customer_id = c.id AND oi_s.medication_name ILIKE $${sParam}
          )
        )`;
      }

      if (productSearch && String(productSearch).trim()) {
        params.push(`%${String(productSearch).trim()}%`);
        const psParam = params.length;
        query += ` AND EXISTS (
          SELECT 1 FROM public.outstock_orders o_ps
          JOIN public.outstock_order_items oi_ps ON o_ps.id = oi_ps.order_id
          WHERE o_ps.customer_id = c.id AND oi_ps.medication_name ILIKE $${psParam}
        )`;
      }

      if (branchId && branchId !== 'all') {
        params.push(branchId);
        query += ` AND c.primary_branch_id = $${params.length}`;
      }

      if (itemType) {
        params.push(itemType);
        query += ` AND EXISTS (
          SELECT 1 FROM public.outstock_orders o_it
          JOIN public.outstock_order_items oi_it ON o_it.id = oi_it.order_id
          WHERE o_it.customer_id = c.id AND oi_it.item_type = $${params.length}
        )`;
      }

      query += ` ORDER BY c.created_at DESC LIMIT ${parsedLimit}`;
      const result = await db.query(query, params);
      res.json({ success: true, customers: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // جلب سجل العميل التفصيلي وطلباته السابقة
  app.get('/api/outstock/customers/:id/history', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;
      const custRes = await db.query('SELECT * FROM public.outstock_customers WHERE id = $1', [customerId]);
      if (custRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'العميل غير موجود' });
      }

      const ordersRes = await db.query(`
        SELECT o.*, b.name as branch_name,
               COALESCE(
                 json_agg(json_build_object(
                   'id', i.id,
                   'medicationName', i.medication_name,
                   'unitType', i.unit_type,
                   'quantity', i.quantity,
                   'unitPrice', i.unit_price,
                   'totalPrice', i.total_price,
                   'itemStatus', i.item_status,
                   'prunedFromBill', i.pruned_from_bill
                 )) FILTER (WHERE i.id IS NOT NULL),
                 '[]'::json
               ) as items
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
        WHERE o.customer_id = $1
        GROUP BY o.id, b.name
        ORDER BY o.created_at DESC
      `, [customerId]);

      res.json({
        success: true,
        customer: custRes.rows[0],
        orders: ordersRes.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إضافة أو تعديل عميل مع فرض فرادة رقم الواتساب وحفظ المنطقة والملاحظات وشروط الخصم
  app.post('/api/outstock/customers', authMiddleware, async (req, res) => {
    try {
      const {
        id, fullName, whatsappPhone, landlinePhone, address, branchId, notes, zone,
        discountType, discountValue, minOrderAmount, discountScope, eligibleItems
      } = req.body || {};
      if (!fullName || !whatsappPhone) {
        return res.status(400).json({ success: false, error: 'اسم العميل ورقم الواتساب مطلوبان' });
      }

      // تنقية رقم الهاتف
      const cleanPhone = String(whatsappPhone).replace(/\D/g, '');
      if (cleanPhone.length < 9) {
        return res.status(400).json({ success: false, error: 'رقم هاتف الواتساب غير صالح' });
      }

      // فحص عدم التكرار
      const targetId = id || `cust_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const dupRes = await db.query(
        'SELECT id, full_name FROM public.outstock_customers WHERE whatsapp_phone = $1 AND id <> $2',
        [cleanPhone, targetId]
      );

      if (dupRes.rows.length > 0) {
        return res.status(400).json({
          success: false,
          error: `رقم الهاتف هذا (${cleanPhone}) مسجل بالفعل للعميل "${dupRes.rows[0].full_name}"!`
        });
      }

      const custCode = `CUST-${cleanPhone.slice(-4)}-${Math.floor(100 + Math.random() * 900)}`;

      const insertRes = await db.query(`
        INSERT INTO public.outstock_customers (
          id, customer_code, full_name, whatsapp_phone, landline_phone, address, primary_branch_id, notes, zone,
          discount_type, discount_value, min_order_amount, discount_scope, eligible_items, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET
          full_name = EXCLUDED.full_name,
          whatsapp_phone = EXCLUDED.whatsapp_phone,
          landline_phone = EXCLUDED.landline_phone,
          address = EXCLUDED.address,
          primary_branch_id = COALESCE(NULLIF(EXCLUDED.primary_branch_id, ''), public.outstock_customers.primary_branch_id),
          notes = EXCLUDED.notes,
          zone = EXCLUDED.zone,
          discount_type = COALESCE(EXCLUDED.discount_type, public.outstock_customers.discount_type),
          discount_value = COALESCE(EXCLUDED.discount_value, public.outstock_customers.discount_value),
          min_order_amount = COALESCE(EXCLUDED.min_order_amount, public.outstock_customers.min_order_amount),
          discount_scope = COALESCE(EXCLUDED.discount_scope, public.outstock_customers.discount_scope),
          eligible_items = COALESCE(EXCLUDED.eligible_items, public.outstock_customers.eligible_items),
          updated_at = CURRENT_TIMESTAMP
        RETURNING *
      `, [
        targetId, custCode, fullName, cleanPhone, landlinePhone || null, address || null, branchId || 'main', notes || null, zone || null,
        discountType || 'none', parseFloat(discountValue || 0), parseFloat(minOrderAmount || 0), discountScope || 'all',
        eligibleItems ? JSON.stringify(eligibleItems) : null
      ]);

      // ⚡ بث فوري لتحديث بيانات العملاء
      broadcastOutstock('outstock:customer_updated', { customer: insertRes.rows[0], branchId });

      res.json({ success: true, customer: insertRes.rows[0], message: 'تم حفظ بيانات العميل بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حذف عميل مسجل مع فك ارتباط الطلبات التاريخية بأمان
  app.delete('/api/outstock/customers/:id', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;

      // 1. فك ارتباط الطلبات التاريخية للعميل حتى لا تتأثر الحسابات أو تقارير المبيعات
      await db.query('UPDATE public.outstock_orders SET customer_id = NULL WHERE customer_id = $1', [customerId]);

      // 2. فك ارتباط أو حذف النواقص المرتبطة بهذا العميل
      await db.query('DELETE FROM public.outstock_deficiencies WHERE customer_id = $1', [customerId]);

      // 3. حذف سجل العميل
      const delRes = await db.query('DELETE FROM public.outstock_customers WHERE id = $1 RETURNING *', [customerId]);
      if (delRes.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'العميل غير موجود' });
      }

      broadcastOutstock('outstock:customer_deleted', { customerId, deletedCustomer: delRes.rows[0] });
      res.json({ success: true, message: 'تم حذف العميل بنجاح' });
    } catch (err) {
      console.error('[Delete Customer Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 5. إدارة طلبات العملاء (إنشاء، استعلام، تسليم، وبث لحظي)
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/orders', authMiddleware, async (req, res) => {
    try {
      const { branchId, status, search, limit, orderType, dateFrom, dateTo, transferredOnly, transferDirection } = req.query;
      let query = `
        SELECT o.id, o.order_number, o.branch_id, o.customer_id, o.total_amount, o.paid_amount,
               o.remaining_amount, o.discount_type, o.discount_value, o.net_amount, o.order_status,
               o.expected_pickup_date, o.expected_pickup_time, o.responsible_pharmacist, o.customer_notes,
               o.barcode_data, o.delivered_at, o.whatsapp_notified_at, o.created_at, o.updated_at,
               o.delivery_type, o.delivery_target_branch, o.delivery_target_branch_id, o.order_category,
               o.order_receiver_code, o.order_receiver_name, o.delivered_by_code, o.delivered_by_name,
               o.payment_splits, o.order_type, o.branch_request_reason, o.sent_to_procurement_at,
               o.procurement_replied_at, o.procurement_replied_by,
               COALESCE(o.has_complaint, false) as has_complaint,
               o.complaint_notes,
               (SELECT COUNT(*)::int FROM public.outstock_order_complaints oc WHERE oc.order_id = o.id) as complaints_count,
               (SELECT oc.status FROM public.outstock_order_complaints oc WHERE oc.order_id = o.id ORDER BY oc.created_at DESC LIMIT 1) as latest_complaint_status,
               (o.medication_image_url IS NOT NULL AND o.medication_image_url <> '') as has_medication_image,
               CASE 
                 WHEN o.medication_image_url IS NULL OR o.medication_image_url = '' THEN NULL
                 WHEN o.medication_image_url LIKE 'http%' THEN o.medication_image_url
                 ELSE ('/api/outstock/orders/' || o.id || '/image')
               END as medication_image_url,
               c.full_name as customer_name, c.whatsapp_phone as customer_phone, c.address as customer_address,
               b.name as branch_name,
               COALESCE(tb.name, o.delivery_target_branch) as target_branch_name,
               COALESCE(json_agg(
                 json_build_object(
                   'id', i.id,
                   'medicationName', i.medication_name,
                   'medication_name', i.medication_name,
                   'unitType', i.unit_type,
                   'unit_type', i.unit_type,
                   'itemType', COALESCE(i.item_type, 'medication'),
                   'item_type', COALESCE(i.item_type, 'medication'),
                   'quantity', i.quantity,
                   'originalQuantity', i.original_quantity,
                   'original_quantity', i.original_quantity,
                   'procurementModifiedQty', COALESCE(i.procurement_modified_qty, false),
                   'procurement_modified_qty', COALESCE(i.procurement_modified_qty, false),
                   'unitPrice', i.unit_price,
                   'unit_price', i.unit_price,
                   'totalPrice', i.total_price,
                   'total_price', i.total_price,
                   'itemStatus', i.item_status,
                   'item_status', i.item_status,
                   'status', i.item_status,
                   'hasImage', (i.image_url IS NOT NULL AND i.image_url <> ''),
                   'imageUrl', CASE 
                     WHEN i.image_url IS NULL OR i.image_url = '' THEN NULL
                     WHEN i.image_url LIKE 'http%' THEN i.image_url
                     ELSE ('/api/outstock/order-items/' || i.id || '/image')
                   END,
                   'image_url', CASE 
                     WHEN i.image_url IS NULL OR i.image_url = '' THEN NULL
                     WHEN i.image_url LIKE 'http%' THEN i.image_url
                     ELSE ('/api/outstock/order-items/' || i.id || '/image')
                   END,
                   'itemLink', i.item_link,
                   'item_link', i.item_link,
                   'procurementNotes', i.procurement_notes,
                   'procurement_notes', i.procurement_notes,
                   'suggestedSubstitutes', COALESCE(i.suggested_substitutes, '[]'::jsonb),
                   'suggested_substitutes', COALESCE(i.suggested_substitutes, '[]'::jsonb),
                   'prunedFromBill', i.pruned_from_bill,
                   'pruned_from_bill', i.pruned_from_bill,
                   'isPriceEstimated', COALESCE(i.is_price_estimated, false),
                   'priceMin', i.price_min,
                   'priceMax', i.price_max,
                   'sentToProcurementAt', COALESCE(i.sent_to_procurement_at, o.created_at),
                   'inPreparationAt', i.in_preparation_at,
                   'inPreparationBy', i.in_preparation_by,
                   'finalDecisionAt', i.final_decision_at,
                   'finalDecisionBy', i.final_decision_by,
                   'procurementRepliedAt', i.procurement_replied_at,
                   'procurementRepliedBy', i.procurement_replied_by,
                   'deliveredAt', CASE 
                     WHEN COALESCE(i.pruned_from_bill, false) = true OR i.item_status IN ('unavailable_in_market', 'unavailable', 'cancelled_by_customer', 'returned')
                     THEN NULL 
                     ELSE COALESCE(i.delivered_at, o.delivered_at) 
                   END,
                   'itemDeliveredAt', i.delivered_at,
                   'is_item_delivered', (COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered'),
                   'isItemDelivered', (COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered'),
                   'deliveredBy', CASE 
                     WHEN COALESCE(i.pruned_from_bill, false) = true OR i.item_status IN ('unavailable_in_market', 'unavailable', 'cancelled_by_customer', 'returned')
                     THEN NULL 
                     ELSE COALESCE(i.delivered_by, o.delivered_by_name) 
                   END
                 ) ORDER BY i.created_at ASC
               ) FILTER (WHERE i.id IS NOT NULL), '[]') as items
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_branches tb ON o.delivery_target_branch_id = tb.id
        LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
        WHERE 1=1
      `;
      const params = [];

      const isTransferredQuery = transferredOnly === 'true' || transferredOnly === true;
      const targetBranchParam = branchId || (req.outstockUser.role === 'outstock_branch' || req.outstockUser.role === 'branch' ? (req.outstockUser.branchId || req.outstockUser.id) : null);

      if (isTransferredQuery) {
        query += ` AND o.delivery_type = 'other_branch_pickup'`;
        if (targetBranchParam) {
          // جلب اسم الفرع من كاش الذاكرة اللحظي لتسريع الاستجابة
          const targetBranchName = await getCachedBranchName(targetBranchParam);

          if (transferDirection === 'to') {
            // محولة إلى هذا الفرع (واردة للاستلام لدينا)
            params.push(targetBranchParam);
            const pId = params.length;
            if (targetBranchName) {
              params.push(targetBranchName);
              const pName = params.length;
              query += ` AND (o.delivery_target_branch_id = $${pId} OR o.delivery_target_branch = $${pName} OR o.delivery_target_branch ILIKE '%' || $${pName} || '%') AND o.branch_id <> $${pId}`;
            } else {
              query += ` AND (o.delivery_target_branch_id = $${pId} OR o.delivery_target_branch ILIKE '%' || $${pId} || '%') AND o.branch_id <> $${pId}`;
            }
          } else if (transferDirection === 'from') {
            // محولة من هذا الفرع (صادرة لفرع آخر)
            params.push(targetBranchParam);
            query += ` AND o.branch_id = $${params.length}`;
          } else {
            // كلاهما (الكل)
            params.push(targetBranchParam);
            const pId = params.length;
            if (targetBranchName) {
              params.push(targetBranchName);
              const pName = params.length;
              query += ` AND (o.branch_id = $${pId} OR o.delivery_target_branch_id = $${pId} OR o.delivery_target_branch = $${pName} OR o.delivery_target_branch ILIKE '%' || $${pName} || '%')`;
            } else {
              query += ` AND (o.branch_id = $${pId} OR o.delivery_target_branch_id = $${pId} OR o.delivery_target_branch ILIKE '%' || $${pId} || '%')`;
            }
          }
        }
      } else {
        // استبعاد الطلبات المحولة بين الفروع من طلبات الفرع العادية
        query += ` AND (o.delivery_type <> 'other_branch_pickup' OR o.delivery_type IS NULL)`;
        // إذا كان المستخدم فرع صيدلية فيرى طلبات فرعه فقط
        const userRoleNorm = String(req.outstockUser.role || '').replace('outstock_', '');
        const isBranchUser = userRoleNorm === 'branch';
        const isRestrictedOfficer = (userRoleNorm === 'procurement_officer' || userRoleNorm === 'procurement' || userRoleNorm === 'cosmetics_officer') &&
          Array.isArray(req.outstockUser.allowedBranches) && req.outstockUser.allowedBranches.length > 0;

        if (isBranchUser) {
          const rawBId = branchId || req.outstockUser.branchId || req.outstockUser.id;
          const cleanBId = String(rawBId).replace(/^usr_branch_/, '');
          params.push(cleanBId);
          query += ` AND o.branch_id = $${params.length}`;
        } else if (isRestrictedOfficer) {
          // موظف مشتريات محدد بفروع معينة
          if (branchId && branchId !== 'all') {
            const cleanBId = String(branchId).replace(/^usr_branch_/, '');
            const allowedClean = req.outstockUser.allowedBranches.map(b => String(b).replace(/^usr_branch_/, ''));
            if (allowedClean.includes(cleanBId)) {
              params.push(cleanBId);
              query += ` AND o.branch_id = $${params.length}`;
            } else {
              query += ` AND 1=0`;
            }
          } else {
            const allowedClean = req.outstockUser.allowedBranches.map(b => String(b).replace(/^usr_branch_/, ''));
            params.push(allowedClean);
            query += ` AND o.branch_id = ANY($${params.length}::text[])`;
          }
        } else if (branchId && branchId !== 'all') {
          const cleanBId = String(branchId).replace(/^usr_branch_/, '');
          params.push(cleanBId);
          query += ` AND o.branch_id = $${params.length}`;
        }
      }

      if (orderType) {
        params.push(orderType);
        query += ` AND COALESCE(o.order_type, 'customer') = $${params.length}`;
      }

      if (status && status !== 'all') {
        if (status === 'active') {
          query += ` AND o.order_status <> 'delivered' AND o.order_status <> 'cancelled' AND o.order_status <> 'returned' AND o.order_status <> 'all_returned'`;
        } else {
          params.push(status);
          query += ` AND o.order_status = $${params.length}`;
        }
      }

      if (dateFrom) {
        params.push(dateFrom);
        query += ` AND o.created_at >= $${params.length}::date`;
      }

      if (dateTo) {
        params.push(dateTo);
        query += ` AND o.created_at <= ($${params.length}::date + INTERVAL '1 day')`;
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (o.order_number ILIKE $${params.length} OR o.barcode_data ILIKE $${params.length} OR c.full_name ILIKE $${params.length} OR c.whatsapp_phone ILIKE $${params.length})`;
      }

      query += ` GROUP BY o.id, c.full_name, c.whatsapp_phone, c.address, b.name, tb.name ORDER BY o.created_at DESC LIMIT ${parseInt(limit || 200, 10)}`;

      const result = await db.query(query, params);
      res.json({ success: true, orders: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إنشاء طلب عميل جديد
  app.post('/api/outstock/orders', authMiddleware, async (req, res) => {
    try {
      const {
        branchId: bodyBranchId,
        customer, // { id, fullName, whatsappPhone, landlinePhone, address }
        items,    // [ { medicationName, unitType, quantity, unitPrice, isPriceEstimated, priceMin, priceMax } ]
        paidAmount,
        discountType,
        discountValue,
        expectedPickupDate,
        expectedPickupTime,
        responsiblePharmacist,
        customerNotes,
        deliveryType = 'branch_pickup',
        deliveryTargetBranch = null,
        deliveryTargetBranchId = null,
        orderCategory = 'medication', // 'medication' (دوائي) أو 'cosmetics' (تجميل)
        orderType = 'customer',       // 'customer' (طلب عميل) أو 'branch' (طلب نواقص رصيد الفرع)
        branchRequestReason = null,
        orderReceiverCode = null,
        orderReceiverName = null,
        paymentSplits = null,
        medicationImageUrl = null
      } = req.body || {};

      let branchId = bodyBranchId;
      if (!branchId || branchId === 'main') {
        branchId = req.outstockUser?.branchId || req.outstockUser?.branchData?.id || req.outstockUser?.id || bodyBranchId;
      }

      const isBranchOrder = orderType === 'branch';

      if (!branchId || (!isBranchOrder && !customer) || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, error: 'البيانات غير مكتملة: مطلوب تحديد الفرع والعميل والأصناف' });
      }

      // 1. ضمان وجود أو إنشاء العميل
      let customerId = customer?.id || null;
      let cleanPhone = customer?.whatsappPhone ? String(customer.whatsappPhone).replace(/\D/g, '') : '';

      if (isBranchOrder && !customerId && !customer?.fullName) {
        // إنشاء أو ربط العميل النظامي الخاص برصيد الفرع بدون أي تعارض في أرقام الهواتف
        const cleanBranchCode = `BRANCH-${branchId}`;
        const branchNum = String(branchId).replace(/\D/g, '') || '0';
        const branchSysPhone = `000000${branchNum.slice(-5).padStart(5, '0')}`;

        const branchCustRes = await db.query(
          'SELECT id FROM public.outstock_customers WHERE customer_code = $1 OR whatsapp_phone = $2 LIMIT 1',
          [cleanBranchCode, branchSysPhone]
        );
        if (branchCustRes.rows.length > 0) {
          customerId = branchCustRes.rows[0].id;
        } else {
          customerId = `cust_branch_${branchId}`;
          try {
            const insRes = await db.query(`
              INSERT INTO public.outstock_customers (id, customer_code, full_name, whatsapp_phone, primary_branch_id)
              VALUES ($1, $2, $3, $4, $5)
              ON CONFLICT (whatsapp_phone) DO UPDATE 
              SET customer_code = EXCLUDED.customer_code,
                  full_name = EXCLUDED.full_name,
                  primary_branch_id = EXCLUDED.primary_branch_id,
                  updated_at = CURRENT_TIMESTAMP
              RETURNING id
            `, [customerId, cleanBranchCode, `طلب مخزون فرع (${branchId})`, branchSysPhone, branchId]);
            if (insRes.rows.length > 0) {
              customerId = insRes.rows[0].id;
            }
          } catch (cErr) {
            // كإجراء أمان إضافي: استرجاع أي سجل عميل لنفس الكود أو المعرف
            const fallbackRes = await db.query('SELECT id FROM public.outstock_customers WHERE customer_code = $1 OR id = $2 LIMIT 1', [cleanBranchCode, customerId]);
            if (fallbackRes.rows.length > 0) {
              customerId = fallbackRes.rows[0].id;
            } else {
              throw cErr;
            }
          }
        }
      } else if (!customerId && customer) {
        // فحص هل العميل موجود برقم الهاتف
        const existingCust = await db.query(
          'SELECT id FROM public.outstock_customers WHERE whatsapp_phone = $1',
          [cleanPhone]
        );
        if (existingCust.rows.length > 0) {
          customerId = existingCust.rows[0].id;
        } else {
          customerId = `cust_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          const custCode = `CUST-${cleanPhone.slice(-4)}-${Math.floor(100 + Math.random() * 900)}`;
          await db.query(`
            INSERT INTO public.outstock_customers (id, customer_code, full_name, whatsapp_phone, landline_phone, address, primary_branch_id, zone, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          `, [customerId, custCode, customer.fullName, cleanPhone, customer.landlinePhone || null, customer.address || null, branchId, customer.zone || null, customer.notes || null]);
          broadcastOutstock('outstock:customer_updated', {
            customer: {
              id: customerId,
              customer_code: custCode,
              full_name: customer.fullName,
              whatsapp_phone: cleanPhone,
              primary_branch_id: branchId
            },
            branchId
          });
        }
      }

      // تحديث بيانات العميل المسجل إذا تم إدخال أي تعديل عليها
      if (customerId && customer?.fullName) {
        await db.query(`
          UPDATE public.outstock_customers
          SET full_name = COALESCE($1, full_name),
              landline_phone = COALESCE($2, landline_phone),
              address = COALESCE($3, address),
              zone = COALESCE($4, zone),
              notes = COALESCE($5, notes),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $6
        `, [
          customer.fullName ? String(customer.fullName).trim() : null,
          customer.landlinePhone ? String(customer.landlinePhone).trim() : null,
          customer.address ? String(customer.address).trim() : null,
          customer.zone ? String(customer.zone).trim() : null,
          customer.notes ? String(customer.notes).trim() : null,
          customerId
        ]);
      }

      // 2. احتساب إجمالي الأصناف (مع دعم متوسط السعر التقديري)
      let totalAmount = 0;
      items.forEach(item => {
        const qty = parseInt(item.quantity || 1, 10);
        let price = parseFloat(item.unitPrice || 0);
        if (item.isPriceEstimated) {
          const pMin = parseFloat(item.priceMin || 0);
          const pMax = parseFloat(item.priceMax || pMin || 0);
          if (pMin > 0 || pMax > 0) {
            price = (pMin + pMax) / 2;
          }
        }
        totalAmount += qty * price;
      });

      // احتساب الخصم
      const discVal = parseFloat(discountValue || 0);
      let discountAmount = 0;
      if (discountType === 'percentage') {
        discountAmount = (totalAmount * discVal) / 100;
      } else if (discountType === 'amount') {
        discountAmount = discVal;
      }
      const netAmount = Math.max(0, totalAmount - discountAmount);
      const paid = parseFloat(paidAmount || 0);
      const remaining = Math.max(0, netAmount - paid);

      // توليد رقم الطلب والباركود
      const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const orderId = `ord_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const prefix = isBranchOrder ? 'BRN' : 'ORD';
      const orderNumber = `${prefix}-${branchId.slice(0, 4).toUpperCase()}-${todayStr}-${Math.floor(1000 + Math.random() * 9000)}`;
      const barcodeData = cleanPhone ? `${cleanPhone}-${orderNumber.slice(-4)}` : orderNumber;

      // حل اسم ومعرف الفرع المحول إليه بدقة في حال اختيار الاستلام من فرع آخر
      let finalTargetBranchId = deliveryTargetBranchId || null;
      let finalTargetBranchName = deliveryTargetBranch || null;

      if (deliveryType === 'other_branch_pickup') {
        if (finalTargetBranchId && !finalTargetBranchName) {
          try {
            const bRes = await db.query('SELECT name FROM public.outstock_branches WHERE id = $1', [finalTargetBranchId]);
            if (bRes.rows.length > 0) finalTargetBranchName = bRes.rows[0].name;
          } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
        } else if (!finalTargetBranchId && finalTargetBranchName) {
          try {
            const bRes = await db.query('SELECT id FROM public.outstock_branches WHERE LOWER(name) = LOWER($1)', [finalTargetBranchName.trim()]);
            if (bRes.rows.length > 0) finalTargetBranchId = bRes.rows[0].id;
          } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
        }
      }

      const cleanOrderMedicationImage = normalizeIncomingImageData(medicationImageUrl);

      // إدراج رأس الطلب مع التصنيف ونوع الطلب والتوقيت
      await db.query(`
        INSERT INTO public.outstock_orders (
          id, order_number, branch_id, customer_id, total_amount, paid_amount, remaining_amount,
          discount_type, discount_value, net_amount, order_status, expected_pickup_date,
          expected_pickup_time, responsible_pharmacist, customer_notes, barcode_data,
          delivery_type, delivery_target_branch, delivery_target_branch_id, order_category, order_receiver_code,
          order_receiver_name, payment_splits, medication_image_url,
          order_type, branch_request_reason, sent_to_procurement_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending_procurement', $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22::jsonb, $23, $24, $25, CURRENT_TIMESTAMP)
      `, [
        orderId, orderNumber, branchId, customerId, totalAmount, paid, remaining,
        discountType || 'none', discVal, netAmount,
        expectedPickupDate || null, expectedPickupTime || null,
        responsiblePharmacist || 'الصيدلي المسؤول', customerNotes || null, barcodeData,
        deliveryType || 'branch_pickup', finalTargetBranchName, finalTargetBranchId,
        orderCategory || 'medication',
        orderReceiverCode || null,
        orderReceiverName || null,
        paymentSplits ? JSON.stringify(paymentSplits) : null,
        cleanOrderMedicationImage || null,
        orderType || 'customer',
        branchRequestReason || null
      ]);

      // إدراج بنود الأصناف مع تصنيف الصنف (دواء / مستحضرات) وتوقيت الإرسال
      const insertedItems = [];
      for (const it of items) {
        const itemId = `item_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        const qty = parseInt(it.quantity || 1, 10);
        const isEst = Boolean(it.isPriceEstimated);
        const pMin = (it.priceMin !== undefined && it.priceMin !== null && it.priceMin !== '') ? parseFloat(it.priceMin) : null;
        const pMax = (it.priceMax !== undefined && it.priceMax !== null && it.priceMax !== '') ? parseFloat(it.priceMax) : null;
        let price = parseFloat(it.unitPrice || 0);
        if (isEst && (pMin > 0 || pMax > 0)) {
          price = (pMin + (pMax || pMin)) / 2;
        }
        const total = qty * price;
        const itemType = normalizeOutstockItemType(it.itemType || it.item_type || 'medication');
        const imgUrl = normalizeIncomingImageData(it.imageUrl || it.image_url) || (cleanOrderMedicationImage || null);
        const itmLink = it.itemLink || it.item_link || null;

        await db.query(`
          INSERT INTO public.outstock_order_items (
            id, order_id, medication_name, unit_type, quantity, unit_price, total_price, item_status,
            is_price_estimated, price_min, price_max, item_type, image_url, item_link, sent_to_procurement_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
        `, [
          itemId, orderId, it.medicationName, it.unitType || 'pack',
          qty, price, total, isEst, pMin, pMax, itemType, imgUrl, itmLink
        ]);

        await recordOrderItemEvent(db, {
          orderId,
          itemId,
          branchId,
          fromStatus: null,
          toStatus: 'pending',
          actorName: responsiblePharmacist || orderReceiverName || 'صيدلي الفرع',
          actorCode: orderReceiverCode || null,
          notes: `إرسال طلب ${isBranchOrder ? 'رصيد فرع' : 'عميل'} للصنف (${qty} ${it.unitType === 'strip' ? 'شريط' : 'علبة'})`
        });

        insertedItems.push({
          id: itemId,
          orderId,
          medicationName: it.medicationName,
          unitType: it.unitType || 'pack',
          itemType,
          quantity: qty,
          unitPrice: price,
          totalPrice: total,
          itemStatus: 'pending',
          isPriceEstimated: isEst,
          priceMin: pMin,
          priceMax: pMax,
          imageUrl: imgUrl,
          itemLink: itmLink,
          sentToProcurementAt: new Date().toISOString()
        });
      }

      // زيادة عداد طلبات العميل إذا كان مسجلاً
      if (customerId && !isBranchOrder) {
        await db.query('UPDATE public.outstock_customers SET total_orders_count = total_orders_count + 1 WHERE id = $1', [customerId]);
      }

      // حل اسم الفرع الحقيقي لعرضه بالاسم بدلاً من الرمز
      let currentBranchName = branchId;
      try {
        const bRes = await db.query('SELECT name FROM public.outstock_branches WHERE id = $1', [branchId]);
        if (bRes.rows.length > 0 && bRes.rows[0].name) {
          currentBranchName = bRes.rows[0].name;
        }
      } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }

      const fullOrder = {
        id: orderId,
        orderNumber,
        branchId,
        branchName: currentBranchName,
        customerId,
        customerName: isBranchOrder ? 'طلب خاص برصيد الفرع' : (customer?.fullName || 'عميل نقدي'),
        customerPhone: cleanPhone,
        customerAddress: customer?.address || null,
        totalAmount,
        paidAmount: paid,
        remainingAmount: remaining,
        netAmount,
        orderStatus: 'pending_procurement',
        orderType: orderType || 'customer',
        branchRequestReason,
        expectedPickupDate,
        expectedPickupTime,
        responsiblePharmacist,
        barcodeData,
        deliveryType: deliveryType || 'branch_pickup',
        deliveryTargetBranch: finalTargetBranchName,
        deliveryTargetBranchId: finalTargetBranchId,
        orderCategory: orderCategory || 'medication',
        orderReceiverCode,
        orderReceiverName,
        paymentSplits,
        medicationImageUrl,
        items: insertedItems,
        sentToProcurementAt: new Date().toISOString(),
        createdAt: new Date().toISOString()
      };

      // تحديث الحقول المحسوبة وجدول التجميع اليومي المسبق بالخلفية دون تأخير الاستجابة
      syncOrderAndItemsMaterializedState(db, orderId).then(() => scheduleDailyRollupRefresh(db)).catch(() => {});

      // ⚡ بث فوري عبر الـ Socket.io لإدارة المشتريات والمالك والفروع
      broadcastOutstock('outstock:order_created', { order: fullOrder, branchId, targetBranchId: finalTargetBranchId });

      // إذا كان الطلب محولاً إلى فرع آخر، يتم بث إشعار مخصص للفرع المحول إليه والفرع المصدر
      if (deliveryType === 'other_branch_pickup') {
        broadcastOutstock('outstock:order_transferred', {
          order: fullOrder,
          orderId,
          orderNumber,
          fromBranchId: branchId,
          fromBranchName: currentBranchName,
          toBranchId: finalTargetBranchId,
          toBranchName: finalTargetBranchName,
          customerName: customer?.fullName,
          customerPhone: cleanPhone,
          timestamp: new Date().toISOString()
        });
      }

      // إرسال إشعار واتساب تلقائي لإدارة المشتريات وفريقها ومسؤول مستحضرات التجميل (متعدد الأرقام + روابط القرار السريع)
      (async () => {
        try {
          const procBotSettings = await getProcurementWaBotSettings(db).catch(() => ({ realtimeOrderAlertsEnabled: true }));
          if (procBotSettings.realtimeOrderAlertsEnabled === false) {
            return; // إشعارات الطلبات الفورية للمشتريات موقوفة عبر إعدادات البوت/الأوامر
          }
          const setRow = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings'");
          const generalSettings = setRow.rows[0]?.setting_value || {};
          const procPhone = generalSettings.procurementWhatsappPhone;
          const cosmPhone = generalSettings.cosmeticsWhatsappPhone;

          // جلب كافة مستلمي الواتساب المفعلين من جدول تعدد الأرقام
          const allRecipients = await listProcurementRecipients(db).catch(() => []);
          const realtimeRecipients = allRecipients.filter((r) => r.is_active !== false && r.can_receive_realtime_orders !== false);

          const cosmItems = insertedItems.filter(it => it.itemType === 'cosmetics' || it.item_type === 'cosmetics');
          const medItems = insertedItems.filter(it => it.itemType !== 'cosmetics' && it.item_type !== 'cosmetics');

          const targets = [];
          const seenTargetKeys = new Set();

          const pushTarget = (rcp, roleType, itemsSubset) => {
            if (!itemsSubset || itemsSubset.length === 0) return;
            const normPhone = normalizeEgyptPhone(rcp.phone);
            if (!normPhone || normPhone.length < 10) return;
            // التحقق من نطاق الفروع للمستلم
            if (Array.isArray(rcp.allowed_branches) && rcp.allowed_branches.length > 0 && !rcp.allowed_branches.map(String).includes(String(branchId))) {
              return;
            }
            const tKey = `${roleType}__${normPhone}`;
            if (seenTargetKeys.has(tKey)) return;
            seenTargetKeys.add(tKey);

            const imgs = [];
            if (roleType === 'procurement' && medicationImageUrl) imgs.push(medicationImageUrl);
            itemsSubset.forEach((it) => {
              if (it.imageUrl && !imgs.includes(it.imageUrl)) imgs.push(it.imageUrl);
            });
            targets.push({
              recipient: rcp,
              roleType,
              phone: normPhone,
              items: itemsSubset,
              images: imgs
            });
          };

          // 1) مطابقة المستلمين المسجلين في جدول تعدد الأرقام (مع عزل تام للتجميل عن المشتريات)
          for (const rcp of realtimeRecipients) {
            const allowedCats = Array.isArray(rcp.allowed_categories) && rcp.allowed_categories.length > 0
              ? rcp.allowed_categories.map((x) => String(x).toLowerCase())
              : [...NON_COSMETICS_PROCUREMENT_CATEGORIES];

            if (rcp.role === 'cosmetics_officer') {
              pushTarget(rcp, 'cosmetics', cosmItems);
            } else {
              const matchedMedSide = medItems.filter((it) => allowedCats.includes(String(it.itemType || it.item_type || 'medication').toLowerCase()));
              pushTarget(rcp, 'procurement', matchedMedSide);
              if (rcp.role === 'owner_observer' && allowedCats.includes('cosmetics') && cosmItems.length > 0) {
                pushTarget(rcp, 'cosmetics', cosmItems);
              }
            }
          }

          // 2) Fallback للإعدادات القديمة إن لم يغطّها الجدول
          if (cosmItems.length > 0 && cosmPhone) {
            pushTarget({ id: null, label: 'مسؤول التجميل', phone: cosmPhone, allowed_branches: [] }, 'cosmetics', cosmItems);
          }
          if (medItems.length > 0 && procPhone) {
            pushTarget({ id: null, label: 'مدير المشتريات', phone: procPhone, allowed_branches: [] }, 'procurement', medItems);
          }

          const branchSession = resolveCanonicalBranchSessionId(branchId);
          const sessionsToTry = branchSession && branchSession !== 'hr_main' ? [branchSession, 'hr_main'] : ['hr_main'];
          const publicBase = await resolvePublicAppBaseUrl(db);

          for (const target of targets) {
            const normalizedPhone = target.phone;

            // إنشاء أكواد قصيرة وروابط قرار سريع لبنود الطلب
            const mockReportData = {
              allItems: target.items.map((it) => ({
                itemId: it.id,
                branchId,
                medicationName: it.medicationName,
                normalizedStatus: 'pending'
              }))
            };
            const tokMeta = await createDispatchAndTokens(db, {
              recipient: target.recipient,
              source: 'realtime_order',
              filters: { branchId, orderId: fullOrder.id },
              reportData: mockReportData,
              hasExcel: false,
              baseUrl: publicBase,
              createdBy: 'realtime_order'
            }).catch(() => ({ shortCodeByItemId: {}, batchPortalUrl: '' }));

            const itmsSummary = target.items.map((it, idx) => {
              const unitLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
              const rawT = it.itemType || it.item_type;
              const typeBadge = rawT === 'cosmetics'
                ? ' [مستحضر تجميل]'
                : (rawT === 'medical_supplies'
                  ? ' [مستلزمات طبية 🩺]'
                  : (rawT === 'paperwork' ? ' [ورقيات 📄]' : ''));
              const sc = tokMeta.shortCodeByItemId?.[String(it.id)];
              const scPrefix = sc ? `[\`${sc}\`] ` : '';
              return `  ${idx + 1}. ${scPrefix}${it.medicationName} (${it.quantity} ${unitLabel})${typeBadge}`;
            }).join('\n');

            const paidNum = parseFloat(fullOrder.paidAmount || 0);
            const remainingNum = parseFloat(fullOrder.remainingAmount || 0);
            const totalNum = parseFloat(fullOrder.netAmount || fullOrder.totalAmount || 0);

            const tplCfg = await getOutstockTemplatesConfigFromDb(db);
            const tplKey = target.roleType === 'cosmetics' ? 'new_cosmetics_order_to_officer' : 'new_med_order_to_procurement';
            const tplParts = tplCfg?.templates?.[tplKey]?.parts || {};
            const itmsSummaryWithParts = target.items.map((it, idx) => {
              const unitLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
              const rawT = it.itemType || it.item_type;
              const typeBadge = rawT === 'cosmetics'
                ? ' [مستحضر تجميل]'
                : (rawT === 'medical_supplies'
                  ? ' [مستلزمات طبية 🩺]'
                  : (rawT === 'paperwork' ? ' [ورقيات 📄]' : ''));
              const sc = tokMeta.shortCodeByItemId?.[String(it.id)];
              const scPrefix = (tplParts.showShortCode !== false && sc) ? `[\`${sc}\`] ` : '';
              return `  ${idx + 1}. ${scPrefix}${it.medicationName} (${it.quantity} ${unitLabel})${typeBadge}`;
            }).join('\n');

            let waMsg = renderOutstockTemplate(tplKey, {
              branch_name: currentBranchName,
              order_number: fullOrder.orderNumber,
              pharmacist_name: fullOrder.orderReceiverName || fullOrder.responsiblePharmacist || 'صيدلي الفرع',
              items_list: itmsSummaryWithParts,
              paid_amount: paidNum.toFixed(2),
              remaining_amount: remainingNum.toFixed(2),
              total_amount: totalNum.toFixed(2),
              notes_line: fullOrder.customerNotes ? `📝 *ملاحظات الطلب:* ${fullOrder.customerNotes}\n` : '',
              time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })
            }, tplCfg);
            if (!waMsg) continue;

            if (tplParts.showPortalLink !== false && tokMeta.batchPortalUrl) {
              waMsg += `\n\n⚡ *رابط القرار السريع (متوفر / تعديل كمية / قيد التجهيز / غير متوفر):*\n${tokMeta.batchPortalUrl}\n💡 أو أرسل بالرد: \`متوفر P...\` | \`اوامر المشتريات\``;
            }

            const waUrls = ['http://hr-whatsapp-server:3100/send', 'http://127.0.0.1:3100/send'];

            let sentSuccessfully = false;
            for (const sId of sessionsToTry) {
              if (sentSuccessfully) break;
              for (const u of waUrls) {
                try {
                  const bodyPayload = {
                    sessionId: sId,
                    phone: normalizedPhone,
                    message: waMsg
                  };
                  const targetImages = target.images || [];
                  if (targetImages.length > 0) {
                    bodyPayload.imageUrl = targetImages[0];
                    if (targetImages.length > 1) {
                      bodyPayload.images = targetImages.slice(1);
                    }
                  }

                  const wRes = await fetch(u, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyPayload),
                    signal: AbortSignal.timeout(6000)
                  });
                  if (wRes.ok) {
                    const resData = await wRes.json().catch(() => ({}));
                    if (resData?.success) {
                      sentSuccessfully = true;
                      if (resData.messageId && tokMeta.dispatchId) {
                        await db.query('UPDATE public.outstock_procurement_wa_dispatches SET wa_message_id = $1 WHERE id = $2', [resData.messageId, tokMeta.dispatchId]).catch(() => {});
                      }
                      break;
                    }
                  }
                } catch (_) { /* intentional: safe fallback */ }
              }
            }
            if (!sentSuccessfully) {
              await enqueueWhatsAppOutbox(db, {
                sessionId: sessionsToTry[0] || 'hr_main',
                strictSession: false,
                recipientPhone: normalizedPhone,
                recipientName: target.recipient?.label || 'إدارة المشتريات',
                message: waMsg,
                imageUrl: targetImages[0] || null,
                images: targetImages.slice(1),
                sourceModule: 'outstock_procurement',
                dedupeKey: `proc_order_${fullOrder.id}_${normalizedPhone}`,
                priority: 2,
                expiresInHours: 24,
                unpaired: true,
                lastError: `تعذر الإرسال عبر (${sessionsToTry.join(', ')}) — محفوظ في طابور الإرسال التلقائي`,
                metadata: { orderId: fullOrder.id, branchId, dispatchId: tokMeta.dispatchId || null }
              }).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('[Auto WhatsApp Order Notification Warning]:', e.message);
        }
      })();

      res.json({
        success: true,
        order: fullOrder,
        message: 'تم تسجيل طلب العميل وإرساله لإدارة المشتريات بنجاح'
      });
    } catch (err) {
      console.error('[OutStock Create Order Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تسليم الطلب للعميل وتسوية باقي المبلغ وإدراجه في مبيعات الفرع اليومية
  app.post('/api/outstock/orders/:id/deliver', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const {
        collectedAmount,
        paymentMethod = 'cash',
        notes = '',
        cashierName = '',
        receiptNumber = '',
        deliveredByCode = null,
        deliveredByName = null,
        paymentSplits = null,
        deliveredItemIds = null,
        depositUsed = null
      } = req.body || {};

      const orderRes = await db.query(`
        SELECT o.*, c.full_name as customer_name, c.whatsapp_phone as customer_phone
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE o.id = $1
      `, [orderId]);

      if (orderRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }

      const order = orderRes.rows[0];

      // جلب جميع الأصناف النشطة للطلب (غير المشطوبة)
      const allItemsRes = await db.query(`
        SELECT * FROM public.outstock_order_items
        WHERE order_id = $1 AND COALESCE(pruned_from_bill, false) = false
      `, [orderId]);
      const allActiveItems = allItemsRes.rows;

      if (allActiveItems.length === 0) {
        return res.status(400).json({ success: false, error: 'لا توجد أصناف نشطة في هذا الطلب' });
      }

      let targetItems = [];
      let isPartialDelivery = false;
      let remainingActiveItems = [];

      if (Array.isArray(deliveredItemIds) && deliveredItemIds.length > 0) {
        // تحديد الأصناف المختارة للتسليم
        const targetIdsStr = deliveredItemIds.map(String);
        targetItems = allActiveItems.filter(i => targetIdsStr.includes(String(i.id)));

        if (targetItems.length === 0) {
          return res.status(400).json({ success: false, error: 'الأصناف المحددة للتسليم غير موجودة في هذا الطلب' });
        }

        // التحقق من الأصناف المختارة: يجب أن تكون المشتريات قد ردت عليها
        const unrepliedInTarget = targetItems.filter(
          i => !i.procurement_replied_at && i.item_status === 'pending'
        );
        if (unrepliedInTarget.length > 0) {
          const itemNames = unrepliedInTarget.map(r => `"${r.medication_name}"`).join('، ');
          return res.status(400).json({
            success: false,
            error: `⚠️ لا يمكن تسليم الأصناف المختارة لوجود صنف معلق بانتظار رد المشتريات: (${itemNames})`
          });
        }

        // فحص الأصناف المتبقية التي لم تسلَّم بعد
        remainingActiveItems = allActiveItems.filter(
          i => !targetIdsStr.includes(String(i.id)) && i.item_status !== 'delivered' && i.item_status !== 'returned'
        );
        isPartialDelivery = remainingActiveItems.length > 0;
      } else {
        // في حال لم يتم تمرير أصناف محددة: التحقق التقليدي من عدم وجود أي صنف معلق
        const pendingItems = allActiveItems.filter(
          i => !i.procurement_replied_at && i.item_status === 'pending'
        );
        if (pendingItems.length > 0) {
          const itemNames = pendingItems.map(r => `"${r.medication_name}"`).join('، ');
          return res.status(400).json({
            success: false,
            error: `⚠️ لا يمكن تسليم الطلب بالكامل لوجود أصناف معلقة بانتظار رد المشتريات: (${itemNames}). يرجى اختيار الأصناف المتوفرة لتسليمها جزئياً أو انتظار رد المشتريات.`
          });
        }
        targetItems = allActiveItems.filter(i => i.item_status !== 'delivered');
        isPartialDelivery = false;
        remainingActiveItems = [];
      }

      // حساب إجمالي قيمة الأصناف المسلمة في هذه العملية
      let deliveringItemsTotal = 0;
      targetItems.forEach(it => {
        deliveringItemsTotal += parseInt(it.quantity || 1, 10) * parseFloat(it.unit_price || 0);
      });

      const previousPaid = parseFloat(order.paid_amount || 0);

      // تحديد مقدار العربون المستقطع لهذه الأصناف المسلمة (سحب كامل العربون أم الاحتفاظ به للمتبقي أم تخصيص يدوي)
      let actualDepositUsed = 0;
      if (depositUsed !== undefined && depositUsed !== null) {
        actualDepositUsed = Math.min(previousPaid, Math.max(0, parseFloat(depositUsed)));
      } else if (isPartialDelivery) {
        actualDepositUsed = Math.min(previousPaid, deliveringItemsTotal);
      } else {
        actualDepositUsed = previousPaid;
      }

      // حساب المتبقي المطلوب تحصيله الآن للأصناف المسلمة
      const deliveryDue = Math.max(0, deliveringItemsTotal - actualDepositUsed);
      const nowCollected = collectedAmount !== undefined ? Math.max(0, parseFloat(collectedAmount)) : deliveryDue;

      // تحديث الأصناف المسلمة فقط مع توثيق وقت الحسم النهائي إذا لم يكن مسجلاً
      const targetItemIds = targetItems.map(t => t.id);
      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'delivered',
            delivered_at = CURRENT_TIMESTAMP,
            delivered_by = COALESCE($3, delivered_by),
            final_decision_at = COALESCE(final_decision_at, CURRENT_TIMESTAMP),
            final_decision_by = COALESCE(final_decision_by, procurement_replied_by, $3),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ANY($1) AND order_id = $2
      `, [targetItemIds, orderId, deliveredByName || cashierName || null]);

      // خصم الكميات من رصيد الفرع المؤقت للأصناف المسلمة فقط مع تطبيع اسم الصنف والوحدة وتسجيل الحدث
      for (const item of targetItems) {
        const qtyDelivered = Math.max(1, parseInt(item.quantity || 1, 10));
        await adjustBranchStockAtomic(db, {
          branchId: order.branch_id,
          medicationName: item.medication_name,
          unitType: item.unit_type || 'pack',
          deltaAvailable: -qtyDelivered,
          deltaDelivered: qtyDelivered
        });
        await recordOrderItemEvent(db, {
          orderId,
          itemId: item.id,
          branchId: order.branch_id,
          fromStatus: item.item_status || 'available_by_procurement',
          toStatus: 'delivered',
          actorName: deliveredByName || cashierName || 'صيدلي الفرع',
          actorCode: deliveredByCode || null,
          notes: `تم تسليم (${qtyDelivered}) من الصنف للعميل`
        });
      }

      let newOrderStatus = 'delivered';
      let newRemaining = 0;
      let remainingDeposit = 0;
      const netTotal = isPartialDelivery ? deliveringItemsTotal : parseFloat(order.net_amount || deliveringItemsTotal);

      if (isPartialDelivery) {
        newOrderStatus = 'partially_delivered';
        // العربون المتبقي المحجوز للأصناف قيد الرد
        remainingDeposit = Math.max(0, previousPaid - actualDepositUsed);

        // إجمالي قيمة الأصناف المتبقية
        let remainingItemsTotal = 0;
        remainingActiveItems.forEach(it => {
          remainingItemsTotal += parseInt(it.quantity || 1, 10) * parseFloat(it.unit_price || 0);
        });
        newRemaining = Math.max(0, remainingItemsTotal - remainingDeposit);

        await db.query(`
          UPDATE public.outstock_orders
          SET order_status = $1,
              paid_amount = $2,
              remaining_amount = $3,
              delivered_by_code = COALESCE($4, delivered_by_code),
              delivered_by_name = COALESCE($5, delivered_by_name),
              payment_splits = COALESCE($6::jsonb, payment_splits),
              delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $7
        `, [
          newOrderStatus,
          remainingDeposit,
          newRemaining,
          deliveredByCode,
          deliveredByName,
          paymentSplits ? JSON.stringify(paymentSplits) : null,
          orderId
        ]);
      } else {
        newOrderStatus = 'delivered';
        const newTotalPaid = previousPaid + nowCollected;
        newRemaining = Math.max(0, netTotal - newTotalPaid);

        await db.query(`
          UPDATE public.outstock_orders
          SET order_status = 'delivered',
              paid_amount = $1,
              remaining_amount = $2,
              delivered_by_code = COALESCE($3, delivered_by_code),
              delivered_by_name = COALESCE($4, delivered_by_name),
              payment_splits = COALESCE($5::jsonb, payment_splits),
              delivered_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $6
        `, [
          newTotalPaid,
          newRemaining,
          deliveredByCode,
          deliveredByName,
          paymentSplits ? JSON.stringify(paymentSplits) : null,
          orderId
        ]);
      }

      // في حال وجود فائض مدفوع (عربون أكثر من الإجمالي) واختيار إضافته للمحفظة
      const netTotalForCheck = isPartialDelivery ? deliveringItemsTotal : parseFloat(order.net_amount || 0);
      if (req.body.refundToWallet && order.customer_id && previousPaid > netTotalForCheck && !isPartialDelivery) {
        const refundAmt = previousPaid - netTotalForCheck;
        await db.query(`
          UPDATE public.outstock_customers
          SET wallet_balance = COALESCE(wallet_balance, 0) + $1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
        `, [refundAmt, order.customer_id]);
        const transId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        await db.query(`
          INSERT INTO public.outstock_customer_wallet_transactions
          (id, customer_id, order_id, amount, transaction_type, notes, created_by)
          VALUES ($1, $2, $3, $4, 'deposit', $5, $6)
        `, [transId, order.customer_id, orderId, refundAmt, `استرداد فائض عربون طلب رقم ${order.order_number || ''}`, cashierName || 'صيدلي الفرع']);
      }

      // إدراج حركة التحصيل في جدول مبيعات الفروع المباشرة
      const saleId = `sale_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const cashier = cashierName || deliveredByName || req.outstockUser?.username || req.outstockUser?.full_name || 'صيدلي الفرع';
      const rcpt = receiptNumber || `REC-${order.order_number || Date.now()}`;
      const saleNotes = isPartialDelivery
        ? [notes, `(تسليم جزئي لـ ${targetItems.length} صنف متوفر - متبقي ${remainingActiveItems.length} صنف قيد الرد)`].filter(Boolean).join(' - ')
        : (notes || `تسليم طلب العميل ${order.customer_name || ''}`);

      await db.query(`
        INSERT INTO public.outstock_branch_sales (
          id, branch_id, order_id, customer_name, customer_phone,
          total_order_amount, advance_deposit, remaining_collected, net_collected_now,
          payment_method, collected_by, receipt_number, notes, payment_splits, collected_by_code, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, CURRENT_TIMESTAMP)
      `, [
        saleId, order.branch_id, orderId, order.customer_name || 'عميل نقدي', order.customer_phone || '',
        deliveringItemsTotal, actualDepositUsed, nowCollected, nowCollected,
        paymentMethod, cashier, rcpt, saleNotes,
        paymentSplits ? JSON.stringify(paymentSplits) : null,
        deliveredByCode || null
      ]);

      // ترحيل المبيعات تلقائياً إلى سجلات مبيعات الفرع اليومية في منظومة الـ HR (app_settings -> pharmacy-tracker-data)
      try {
        const todayStr = new Date().toISOString().slice(0, 10);
        const settingsRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
        if (settingsRes.rows.length > 0) {
          const currentSettings = settingsRes.rows[0].value_data || {};
          const branchSales = Array.isArray(currentSettings.branchSales) ? [...currentSettings.branchSales] : [];

          branchSales.push({
            id: `sale_outstock_${orderId}`,
            branchId: order.branch_id,
            date: todayStr,
            totalSales: netTotal,
            cashSales: paymentMethod === 'cash' ? (nowCollected + previousPaid) : 0,
            visaSales: (paymentMethod === 'visa' || paymentMethod === 'card') ? nowCollected : 0,
            notes: `مبيعات طلب نواقص مسلّم رقم ${order.order_number} للعميل ${order.customer_name || ''}`,
            createdAt: new Date().toISOString(),
            createdBy: cashier
          });

          await db.query(
            "UPDATE public.app_settings SET value_data = $1, updated_at = CURRENT_TIMESTAMP WHERE key_name = 'pharmacy-tracker-data'",
            [JSON.stringify({ ...currentSettings, branchSales })]
          );
        }
      } catch (hrSaleErr) {
        console.warn('[HR BranchSales Sync Warning]:', hrSaleErr.message);
      }

      // إيداع باقي المبلغ في محفظة العميل إن وجد
      const refundToWallet = parseFloat(req.body.refundToWallet || 0);
      if (refundToWallet > 0 && order.customer_id) {
        try {
          await db.query(`
            UPDATE public.outstock_customers
            SET wallet_balance = COALESCE(wallet_balance, 0) + $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
          `, [refundToWallet, order.customer_id]);

          const txId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          const empCode = req.body.refundEmployeeCode || deliveredByCode || 'SYSTEM';
          await db.query(`
            INSERT INTO public.outstock_customer_wallet_transactions (
              id, customer_id, order_id, transaction_type, amount, notes,
              employee_code, employee_name, branch_id, payment_method, verification_method, created_at
            ) VALUES ($1, $2, $3, 'deposit', $4, $5, $6, $7, $8, 'return_settlement', 'employee_code', CURRENT_TIMESTAMP)
          `, [
            txId,
            order.customer_id,
            orderId,
            refundToWallet,
            `إيداع باقي حساب تسليم طلب #${order.order_number || ''}`,
            empCode,
            cashier,
            order.branch_id
          ]);

          broadcastOutstock('outstock:customer_wallet_updated', {
            customerId: order.customer_id,
            transactionId: txId,
            amount: refundToWallet,
            type: 'deposit'
          });
        } catch (wErr) {
          console.warn('[Wallet Refund Warning]:', wErr.message);
        }
      }

      // ⚡ بث فوري للأحداث
      broadcastOutstock('outstock:order_delivered', {
        orderId,
        branchId: order.branch_id,
        targetBranchId: order.delivery_target_branch_id,
        collectedAmount: nowCollected,
        netTotal,
        paymentMethod
      });
      broadcastOutstock('outstock:sale_recorded', {
        saleId,
        branchId: order.branch_id,
        orderId,
        netTotal: deliveringItemsTotal,
        collectedAmount: nowCollected
      });

      // تحديث الحقول المحسوبة للطلب وتحديث التجميع اليومي المسبق
      syncOrderAndItemsMaterializedState(db, orderId)
        .then(() => scheduleDailyRollupRefresh(db, [order.created_at ? new Date(order.created_at).toISOString().slice(0, 10) : null]))
        .catch(() => {});

      res.json({
        success: true,
        message: isPartialDelivery
          ? `✅ تم التسليم الجزئي بنجاح (${targetItems.length} صنف متوفر) وتحصيل ${nowCollected.toFixed(2)} ج.م (عربون مستقطع: ${actualDepositUsed.toFixed(2)} ج.م، محجوز للمتبقي: ${remainingDeposit.toFixed(2)} ج.م)`
          : `✅ تم تسليم الطلب للعميل بنجاح وتحصيل ${nowCollected.toFixed(2)} ج.م وإدراجها في مبيعات الفرع`,
        saleId,
        orderId,
        isPartialDelivery,
        deliveredItemsCount: targetItems.length,
        remainingItemsCount: remainingActiveItems.length,
        actualDepositUsed,
        remainingDeposit,
        collectedAmount: nowCollected,
        remainingAmount: newRemaining
      });
    } catch (err) {
      console.error('[Deliver Order Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تأكيد استلام بضاعة ونواقص الفرع في عهدة الصيدلية (للطلبات من نوع branch)
  app.post('/api/outstock/orders/:id/receive-branch-stock', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const { receiverName, receiverCode, notes } = req.body || {};
      const pharmacistName = receiverName || req.outstockUser.fullName || req.outstockUser.username || 'الصيدلي';
      const pharmacistCode = receiverCode || '';

      const orderRes = await db.query('SELECT * FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (orderRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }

      await db.query(`
        UPDATE public.outstock_orders
        SET order_status = 'delivered',
            delivered_at = CURRENT_TIMESTAMP,
            delivered_by_name = $1,
            delivered_by_code = $2,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
      `, [pharmacistName, pharmacistCode, orderId]);

      const receivingItemsRes = await db.query(`
        SELECT id, medication_name, unit_type, quantity, item_status
        FROM public.outstock_order_items
        WHERE order_id = $1 AND item_status IN ('available_by_procurement', 'available')
      `, [orderId]);

      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'delivered',
            delivered_at = CURRENT_TIMESTAMP,
            delivered_by = $1,
            final_decision_at = COALESCE(final_decision_at, CURRENT_TIMESTAMP),
            final_decision_by = COALESCE(final_decision_by, procurement_replied_by, $1),
            updated_at = CURRENT_TIMESTAMP
        WHERE order_id = $2 AND item_status IN ('available_by_procurement', 'available')
      `, [pharmacistName, orderId]);

      const orderBranchId = orderRes.rows[0].branch_id;
      for (const recItm of receivingItemsRes.rows) {
        const recQty = Math.max(1, parseInt(recItm.quantity || 1, 10));
        await adjustBranchStockAtomic(db, {
          branchId: orderBranchId,
          medicationName: recItm.medication_name,
          unitType: recItm.unit_type || 'pack',
          deltaAvailable: -recQty,
          deltaDelivered: recQty
        });
        await recordOrderItemEvent(db, {
          orderId,
          itemId: recItm.id,
          branchId: orderBranchId,
          fromStatus: recItm.item_status,
          toStatus: 'delivered',
          actorName: pharmacistName,
          actorCode: pharmacistCode || null,
          notes: `تأكيد استلام طلب رصيد الفرع (${recQty})`
        });
      }

      syncOrderAndItemsMaterializedState(db, orderId)
        .then(() => scheduleDailyRollupRefresh(db, [orderRes.rows[0]?.created_at ? new Date(orderRes.rows[0].created_at).toISOString().slice(0, 10) : null]))
        .catch(() => {});

      broadcastOutstock('outstock:order_updated', { id: orderId, order_status: 'delivered' });
      broadcastOutstock('outstock:refresh_notifications', {});
      res.json({ success: true, message: 'تم تأكيد استلام البضاعة في عهدة الفرع بنجاح 📦' });
    } catch (err) {
      console.error('[Receive Branch Stock Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // إلغاء صنف محدد من الطلب من قِبل الفرع (استبعاده تلقائياً من طلبات المشتريات وتسوية العربون)
  // ───────────────────────────────────────────────────────────────────────────
  app.post('/api/outstock/orders/:id/cancel-item', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const {
        itemId,
        reason = 'إلغاء الصنف بطلب من العميل',
        refundDestination = 'wallet', // 'cash' | 'wallet' | 'keep_as_deposit'
        refundAmount = 0,
        employeeCode = '',
        employeeName = ''
      } = req.body || {};

      if (!itemId) {
        return res.status(400).json({ success: false, error: 'معرّف الصنف مطلوب للإلغاء' });
      }

      const ordRes = await db.query(`
        SELECT o.*, c.full_name as customer_name, c.whatsapp_phone as customer_phone, b.name as branch_name
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        WHERE o.id = $1
      `, [orderId]);

      if (ordRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }
      const order = ordRes.rows[0];

      const itRes = await db.query('SELECT * FROM public.outstock_order_items WHERE id = $1 AND order_id = $2', [itemId, orderId]);
      if (itRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الصنف غير موجود بهذا الطلب' });
      }
      const item = itRes.rows[0];

      if (item.item_status === 'delivered') {
        return res.status(400).json({ success: false, error: 'لا يمكن إلغاء صنف تم تسليمه للعميل بالفعل، يرجى استخدام نظام المرتجعات' });
      }

      // وسم الصنف كمشطوب وملغي بطلب العميل
      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'cancelled_by_customer',
            pruned_from_bill = true,
            pruned_at = CURRENT_TIMESTAMP,
            final_decision_at = COALESCE(final_decision_at, CURRENT_TIMESTAMP),
            procurement_notes = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND order_id = $3
      `, [`تم إلغاء الصنف بطلب العميل: ${reason}`, itemId, orderId]);

      await recordOrderItemEvent(db, {
        orderId,
        itemId,
        branchId: order.branch_id,
        fromStatus: item.item_status,
        toStatus: 'cancelled_by_customer',
        actorName: employeeName || 'صيدلي الفرع',
        actorCode: employeeCode || null,
        notes: reason
      });

      // تسوية العربون المسترد إن وُجد
      const refundNum = parseFloat(refundAmount) || 0;
      let walletTxId = null;
      if (refundNum > 0) {
        const curPaid = parseFloat(order.paid_amount || 0);
        const updatedPaid = Math.max(0, curPaid - refundNum);
        await db.query('UPDATE public.outstock_orders SET paid_amount = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [updatedPaid, orderId]);

        if (refundDestination === 'wallet' && order.customer_id) {
          await db.query('UPDATE public.outstock_customers SET wallet_balance = COALESCE(wallet_balance, 0) + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [refundNum, order.customer_id]);
          walletTxId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          await db.query(`
            INSERT INTO public.outstock_customer_wallet_transactions (
              id, customer_id, order_id, transaction_type, amount, notes,
              created_by_code, created_by_name, branch_id, verification_method, payment_method, created_at
            ) VALUES ($1, $2, $3, 'refund_to_wallet', $4, $5, $6, $7, $8, 'employee_code', 'return_settlement', CURRENT_TIMESTAMP)
          `, [
            walletTxId, order.customer_id, orderId, refundNum,
            `استرداد عربون صنف ملغي (${item.medication_name}) من طلب #${order.order_number}`,
            employeeCode || 'PHARMACIST', employeeName || 'صيدلي الفرع', order.branch_id
          ]);
          broadcastOutstock('outstock:customer_wallet_updated', { customerId: order.customer_id, transactionId: walletTxId, amount: refundNum });
        }
      }

      // إعادة حساب إجماليات الطلب وحالته
      await recalculateOrderTotals(db, orderId);
      await updateOrderStatusByItems(db, orderId);

      // بث تحديث الطلب لجميع الواجهات (المشتريات والصيدلية)
      broadcastOutstock('outstock:order_updated', { orderId, branchId: order.branch_id });
      broadcastOutstock('outstock:item_cancelled', { orderId, itemId, medicationName: item.medication_name });

      res.json({
        success: true,
        message: `تم إلغاء الصنف (${item.medication_name}) بنجاح واستبعاده تلقائياً من قوائم المشتريات`,
        itemId,
        refundAmount: refundNum,
        walletTxId
      });
    } catch (err) {
      console.error('[Cancel Item Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // إرسال إشعار واتساب لإدارة المشتريات عند تعديل الصيدلية لأي صنف في طلب العميل
  // ───────────────────────────────────────────────────────────────────────────
  async function sendOrderModificationWhatsAppNotification({
    order,
    branchId,
    branchName,
    responsiblePharmacist,
    customerNotes,
    modifiedItems = [],
    allItems = []
  }) {
    try {
      if (!Array.isArray(modifiedItems) || modifiedItems.length === 0) {
        return;
      }

      const procBotSettings = await getProcurementWaBotSettings(db).catch(() => ({ realtimeOrderAlertsEnabled: true }));
      if (procBotSettings.realtimeOrderAlertsEnabled === false) {
        return;
      }

      const setRow = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings'");
      const generalSettings = setRow.rows[0]?.setting_value || {};
      const procPhone = generalSettings.procurementWhatsappPhone;
      const cosmPhone = generalSettings.cosmeticsWhatsappPhone;

      const cosmModified = modifiedItems.filter(it => it.itemType === 'cosmetics' || it.item_type === 'cosmetics');
      const medModified = modifiedItems.filter(it => it.itemType !== 'cosmetics' && it.item_type !== 'cosmetics');
      const cosmAll = Array.isArray(allItems) ? allItems.filter(it => it.itemType === 'cosmetics' || it.item_type === 'cosmetics') : [];
      const medAll = Array.isArray(allItems) ? allItems.filter(it => it.itemType !== 'cosmetics' && it.item_type !== 'cosmetics') : [];

      const targets = [];
      // 1) إذا تم تعديل أي صنف مستحضرات تجميل، يرسل حصراً لمسؤول مستحضرات التجميل
      if (cosmModified.length > 0 && cosmPhone) {
        targets.push({
          roleType: 'cosmetics',
          phone: cosmPhone,
          title: '💄 *تنبيه: تم تعديل صنف مستحضرات تجميل في طلب العميل!*',
          modified: cosmModified,
          currentList: cosmAll,
          alertFooter: '⚠️ *تنبيه لمسؤول مستحضرات التجميل:* تم تعديل صنف تجميل في هذا الطلب من قِبل الصيدلية، يرجى اعتماده وتوفيره.'
        });
      }

      // 2) إذا تم تعديل أي صنف دوائي، يرسل حصراً لإدارة المشتريات
      if (medModified.length > 0 && procPhone) {
        targets.push({
          roleType: 'procurement',
          phone: procPhone,
          title: '🔄 *تنبيه: تم تعديل صنف دوائي في طلب نواقص عميل من قِبل الصيدلية!*',
          modified: medModified,
          currentList: medAll,
          alertFooter: '⚠️ *تنبيه لإدارة المشتريات:* تم تعديل صنف في هذا الطلب وإعادة إرساله من قِبل الصيدلية، يرجى اعتماده وتوفيره بناءً على الصنف الجديد المعدل.'
        });
      }

      if (targets.length === 0) return;

      const branchSession = resolveCanonicalBranchSessionId(branchId);
      const sessionsToTry = branchSession && branchSession !== 'hr_main' ? [branchSession, 'hr_main'] : ['hr_main'];

      const paidNum = parseFloat(order.paid_amount || order.paidAmount || 0);
      const remainingNum = parseFloat(order.remaining_amount || order.remainingAmount || 0);
      const totalNum = parseFloat(order.net_amount || order.total_amount || order.totalAmount || 0);

      for (const target of targets) {
        let cleanPhone = String(target.phone).replace(/\D/g, '');
        if (cleanPhone.length < 9) continue;
        const normalizedPhone = (cleanPhone.startsWith('01') && cleanPhone.length === 11) ? ('2' + cleanPhone) : cleanPhone;

        // تجميع صور الأصناف المعدلة الخاصة بهذا الهدف فقط
        const itemImages = [];
        target.modified.forEach(it => {
          const img = it.imageUrl || it.image_url;
          if (img && !itemImages.includes(img)) {
            itemImages.push(img);
          }
        });

        // صياغة تفاصيل البنود المعدلة الخاصة بهذا الهدف فقط
        const modifiedDetails = target.modified.map((it, idx) => {
          const unitLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
          const rawT = it.itemType || it.item_type;
          const typeBadge = rawT === 'cosmetics'
            ? ' [مستحضر تجميل]'
            : (rawT === 'medical_supplies'
              ? ' [مستلزمات طبية 🩺]'
              : (rawT === 'paperwork' ? ' [ورقيات 📄]' : ''));

          if (it.changeType === 'removed') {
            return `  ${idx + 1}. ❌ *تم حذف هذا الصنف من الطلب:* ~${it.medicationName}~ (${it.quantity} ${unitLabel})`;
          }

          let line = `  ${idx + 1}. *الصنف الجديد المعدل:* ${it.medicationName}${typeBadge}\n`;
          line += `     📦 الكمية المطلوبة: ${it.quantity} ${unitLabel}\n`;
          if (it.previousMedicationName && it.previousMedicationName.trim().toLowerCase() !== it.medicationName.trim().toLowerCase()) {
            line += `     ↩️ الصنف السابق قبل التعديل: ~${it.previousMedicationName}~\n`;
            line += `     ✏️ الإجراء: [تم تغيير اسم الصنف من قِبل الصيدلية]\n`;
          } else if (it.changeType === 'substitute' || it.changeType === 'added') {
            line += `     ✨ الإجراء: [صنف بديل / مضاف جديد]\n`;
          } else if (it.changeType === 'quantity_changed') {
            line += `     🔢 الإجراء: [تعديل الكمية: كانت ${it.previousQuantity} وأصبحت ${it.quantity}]\n`;
          } else {
            line += `     ✏️ الإجراء: [تعديل صنف]\n`;
          }
          if (it.unitPrice > 0) {
            line += `     💵 السعر: ${parseFloat(it.unitPrice).toFixed(2)} ج.م\n`;
          }
          return line;
        }).join('\n');

        // ملخص أصناف هذا الهدف بعد التعديل
        const currentItemsSummary = (Array.isArray(target.currentList) && target.currentList.length > 0)
          ? target.currentList.map((it, idx) => {
            const uLabel = it.unitType === 'strip' ? 'شريط' : 'علبة';
            return `  ${idx + 1}. ${it.medicationName} (${it.quantity} ${uLabel})`;
          }).join('\n')
          : '  (لا توجد أصناف)';

        const tplCfgMod = await getOutstockTemplatesConfigFromDb(db);
        const modTplKey = target.roleType === 'cosmetics' ? 'order_item_modified_cosmetics' : 'order_item_modified_procurement';
        const waMsg = renderOutstockTemplate(modTplKey, {
          branch_name: branchName || branchId,
          order_number: order.order_number || order.orderNumber,
          pharmacist_name: responsiblePharmacist || 'صيدلي الفرع',
          time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
          date: new Date().toLocaleDateString('ar-EG'),
          pickup_branch_line: (order.delivery_type === 'other_branch_pickup' && order.delivery_target_branch)
            ? `🔄 *التسليم في فرع:* ${order.delivery_target_branch}\n`
            : '',
          modified_details: modifiedDetails,
          current_items_list: currentItemsSummary,
          paid_amount: paidNum.toFixed(2),
          remaining_amount: remainingNum.toFixed(2),
          total_amount: totalNum.toFixed(2),
          notes_line: customerNotes ? `📝 *ملاحظات الطلب:* ${customerNotes}\n` : ''
        }, tplCfgMod);
        if (!waMsg) continue;

        const waUrls = ['http://hr-whatsapp-server:3100/send', 'http://127.0.0.1:3100/send'];

        let sentSuccessfully = false;
        for (const sId of sessionsToTry) {
          if (sentSuccessfully) break;
          for (const u of waUrls) {
            try {
              const bodyPayload = {
                sessionId: sId,
                phone: normalizedPhone,
                message: waMsg
              };
              if (itemImages.length > 0) {
                bodyPayload.imageUrl = itemImages[0];
                if (itemImages.length > 1) {
                  bodyPayload.images = itemImages.slice(1);
                }
              }

              const wRes = await fetch(u, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bodyPayload),
                signal: AbortSignal.timeout(6000)
              });
              if (wRes.ok) {
                const resData = await wRes.json().catch(() => ({}));
                if (resData?.success) {
                  sentSuccessfully = true;
                  break;
                }
              }
            } catch (_) { /* intentional: safe fallback */ }
          }
        }
      }
    } catch (err) {
      console.warn('[Order Modification WhatsApp Alert Warning]:', err.message);
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // تعديل الطلب بالكامل أو تعديل أصناف الطلب
  // ───────────────────────────────────────────────────────────────────────────
  app.put('/api/outstock/orders/:id', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const orderCheck = await db.query('SELECT * FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (orderCheck.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }
      const existingOrder = orderCheck.rows[0];

      // فحص هل ردت المشتريات على الطلب
      const itemsCheck = await db.query("SELECT COUNT(*) as replied_count FROM public.outstock_order_items WHERE order_id = $1 AND (item_status <> 'pending' OR procurement_replied_at IS NOT NULL OR pruned_from_bill = true)", [orderId]);
      const repliedCount = parseInt(itemsCheck.rows[0]?.replied_count || 0, 10);
      if (existingOrder.procurement_replied_at || repliedCount > 0) {
        // إذا ردت المشتريات بالفعل (كلياً أو جزئياً):
        // 1. الأصناف المعتمدة مقفلة تماماً ومحمية من أي تعديل أو حذف
        // 2. الأصناف غير المتوفرة (أو المعلقة) يسمح بتعديلها أو استبدالها بصنف بديل وإعادة إرسالها للمشتريات
        const {
          customer,
          items,
          paidAmount = 0,
          discountType,
          discountValue,
          expectedPickupDate,
          expectedPickupTime,
          responsiblePharmacist,
          customerNotes,
          deliveryType = 'branch_pickup',
          deliveryTargetBranch,
          deliveryTargetBranchId,
          paymentSplits
        } = req.body || {};

        const modifiedItems = [];

        // معالجة تعديل الأصناف غير المتوفرة إن أُرسلت في الطلب
        if (Array.isArray(items) && items.length > 0) {
          const existingItemsRes = await db.query(
            'SELECT * FROM public.outstock_order_items WHERE order_id = $1',
            [orderId]
          );
          const existingItems = existingItemsRes.rows;

          const isDecidedOrProtected = (itm) => {
            const s = String(itm.item_status || '').toLowerCase();
            return [
              'available_by_procurement',
              'available',
              'delivered',
              'in_preparation',
              'unavailable_in_market',
              'unavailable',
              'cancelled_by_customer',
              'returned'
            ].includes(s);
          };

          const submittedWithId = items.filter((it) => it.id).map((it) => String(it.id));

          // أ) تحديث أو إضافة الأصناف المرسلة
          for (const it of items) {
            const qty = parseInt(it.quantity || 1, 10);
            const isEst = Boolean(it.isPriceEstimated);
            const pMin = (it.priceMin !== undefined && it.priceMin !== null && it.priceMin !== '') ? parseFloat(it.priceMin) : null;
            const pMax = (it.priceMax !== undefined && it.priceMax !== null && it.priceMax !== '') ? parseFloat(it.priceMax) : null;
            let price = parseFloat(it.unitPrice || 0);
            if (isEst && (pMin > 0 || pMax > 0)) {
              price = (pMin + (pMax || pMin)) / 2;
            }
            const total = qty * price;
            const itemType = normalizeOutstockItemType(it.itemType || it.item_type || 'medication');
            const rawImg = it.imageUrl || it.image_url || null;
            let imgUrl = normalizeIncomingImageData(rawImg);
            const itmLink = it.itemLink || it.item_link || null;

            if (it.id) {
              const matchedExisting = existingItems.find((ex) => String(ex.id) === String(it.id));
              if (matchedExisting) {
                // الحفاظ على الصورة الحقيقية السابقة إذا كان المدخل فارغاً أو رابطاً افتراضياً
                if (!imgUrl && matchedExisting.image_url && !isOutstockVirtualImageUrl(matchedExisting.image_url)) {
                  imgUrl = matchedExisting.image_url;
                }
                if (!imgUrl && isOutstockVirtualImageUrl(rawImg)) {
                  const refItemMatch = rawImg.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
                  if (refItemMatch) {
                    const foundPrev = existingItems.find((ex) => String(ex.id) === String(refItemMatch[1]));
                    if (foundPrev && foundPrev.image_url && !isOutstockVirtualImageUrl(foundPrev.image_url)) {
                      imgUrl = foundPrev.image_url;
                    }
                  }
                }
                if (!imgUrl && existingOrder.medication_image_url && !isOutstockVirtualImageUrl(existingOrder.medication_image_url)) {
                  imgUrl = existingOrder.medication_image_url;
                }
                const oldName = String(matchedExisting.medication_name || '').trim();
                const newName = String(it.medicationName || '').trim();
                const oldQty = parseInt(matchedExisting.quantity || 1, 10);
                const isNameDiff = oldName.toLowerCase() !== newName.toLowerCase();
                const isQtyDiff = oldQty !== qty;

                // 🛡️ حماية سيادية للقرارات: إذا كان الصنف معتمداً أو اتُخذ فيه قرار سارٍ ولم يتغير اسمه، نحافظ على قراره وحالته بالكامل
                if (isDecidedOrProtected(matchedExisting) && !isNameDiff) {
                  // إذا تغيرت الكمية أو السعر فقط، نحدث السعر والكمية مع الحفاظ الصارم على حالة البند وقرار المشتريات
                  if (isQtyDiff || price !== parseFloat(matchedExisting.unit_price || 0)) {
                    await db.query(`
                      UPDATE public.outstock_order_items
                      SET quantity = $1,
                          unit_price = $2,
                          total_price = $3,
                          is_price_estimated = $4,
                          price_min = $5,
                          price_max = $6,
                          updated_at = CURRENT_TIMESTAMP
                      WHERE id = $7 AND order_id = $8
                    `, [qty, price, total, isEst, pMin, pMax, matchedExisting.id, orderId]);
                  }
                  continue;
                }

                if (isNameDiff || isQtyDiff) {
                  modifiedItems.push({
                    changeType: isNameDiff ? 'modified' : 'quantity_changed',
                    medicationName: newName,
                    previousMedicationName: isNameDiff ? oldName : null,
                    quantity: qty,
                    previousQuantity: oldQty,
                    unitType: it.unitType || 'pack',
                    itemType: it.itemType || matchedExisting.item_type || 'medication',
                    unitPrice: price,
                    imageUrl: imgUrl
                  });
                }

                // صنف معلق أو تغير اسمه بالكامل: يعاد كـ pending لإدارة المشتريات
                await db.query(`
                  UPDATE public.outstock_order_items
                  SET medication_name = $1,
                      unit_type = $2,
                      quantity = $3,
                      unit_price = $4,
                      total_price = $5,
                      item_status = 'pending',
                      pruned_from_bill = false,
                      pruned_at = NULL,
                      is_price_estimated = $6,
                      price_min = $7,
                      price_max = $8,
                      item_type = $9,
                      image_url = $10,
                      item_link = $11,
                      sent_to_procurement_at = CURRENT_TIMESTAMP,
                      in_preparation_at = NULL,
                      in_preparation_by = NULL,
                      final_decision_at = NULL,
                      final_decision_by = NULL,
                      procurement_replied_at = NULL,
                      procurement_replied_by = NULL,
                      procurement_notes = NULL,
                      updated_at = CURRENT_TIMESTAMP
                  WHERE id = $12 AND order_id = $13
                `, [
                  String(it.medicationName).trim(),
                  it.unitType || 'pack',
                  qty, price, total,
                  isEst, pMin, pMax,
                  itemType, imgUrl, itmLink,
                  matchedExisting.id, orderId
                ]);
              }
            } else {
              // صنف بديل جديد أضيف في الطلب
              if (!imgUrl && isOutstockVirtualImageUrl(rawImg)) {
                const refItemMatch = rawImg.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
                if (refItemMatch) {
                  const foundPrev = existingItems.find((ex) => String(ex.id) === String(refItemMatch[1]));
                  if (foundPrev && foundPrev.image_url && !isOutstockVirtualImageUrl(foundPrev.image_url)) {
                    imgUrl = foundPrev.image_url;
                  }
                }
              }
              if (!imgUrl && existingOrder.medication_image_url && !isOutstockVirtualImageUrl(existingOrder.medication_image_url)) {
                imgUrl = existingOrder.medication_image_url;
              }
              const newId = `item_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
              modifiedItems.push({
                changeType: 'substitute',
                medicationName: String(it.medicationName).trim(),
                previousMedicationName: null,
                quantity: qty,
                previousQuantity: null,
                unitType: it.unitType || 'pack',
                itemType: itemType,
                unitPrice: price,
                imageUrl: imgUrl
              });

              await db.query(`
                INSERT INTO public.outstock_order_items (
                  id, order_id, medication_name, unit_type, quantity, unit_price, total_price, item_status,
                  pruned_from_bill, is_price_estimated, price_min, price_max, item_type, image_url, item_link, sent_to_procurement_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', false, $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
              `, [
                newId, orderId, String(it.medicationName).trim(), it.unitType || 'pack',
                qty, price, total, isEst, pMin, pMax, itemType, imgUrl, itmLink
              ]);
            }
          }

          // ب) حذف أي صنف غير معتمد تم حذفه من قبل المستخدم
          for (const ex of existingItems) {
            if (!isDecidedOrProtected(ex) && !submittedWithId.includes(String(ex.id))) {
              modifiedItems.push({
                changeType: 'removed',
                medicationName: ex.medication_name,
                previousMedicationName: ex.medication_name,
                quantity: ex.quantity,
                unitType: ex.unit_type || 'pack',
                itemType: ex.item_type || 'medication'
              });
              await db.query('DELETE FROM public.outstock_order_items WHERE id = $1 AND order_id = $2', [ex.id, orderId]);
            }
          }

          if (discountType !== undefined || discountValue !== undefined) {
            await db.query(`
              UPDATE public.outstock_orders
              SET discount_type = COALESCE($1, discount_type),
                  discount_value = COALESCE($2, discount_value)
              WHERE id = $3
            `, [discountType || 'none', parseFloat(discountValue || 0), orderId]);
          }

          // إعادة احتساب الإجماليات وحالة الطلب
          await recalculateOrderTotals(db, orderId);
          await updateOrderStatusByItems(db, orderId);
        }

        const paid = Math.max(0, parseFloat(paidAmount !== undefined ? paidAmount : (existingOrder.paid_amount || 0)));
        const ordCurrent = await db.query('SELECT net_amount, total_amount FROM public.outstock_orders WHERE id = $1', [orderId]);
        const netAmount = parseFloat(ordCurrent.rows[0]?.net_amount || ordCurrent.rows[0]?.total_amount || 0);
        const remaining = Math.max(0, netAmount - paid);

        await db.query(`
          UPDATE public.outstock_orders
          SET paid_amount = $1,
              remaining_amount = $2,
              customer_notes = COALESCE($3, customer_notes),
              expected_pickup_date = COALESCE($4, expected_pickup_date),
              expected_pickup_time = COALESCE($5, expected_pickup_time),
              responsible_pharmacist = COALESCE($6, responsible_pharmacist),
              delivery_type = COALESCE($7, delivery_type),
              delivery_target_branch = COALESCE($8, delivery_target_branch),
              delivery_target_branch_id = COALESCE($9, delivery_target_branch_id),
              payment_splits = COALESCE($10::jsonb, payment_splits),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $11
        `, [
          paid, remaining,
          customerNotes || null,
          expectedPickupDate || null,
          expectedPickupTime || null,
          responsiblePharmacist || null,
          deliveryType || null,
          deliveryTargetBranch || null,
          deliveryTargetBranchId || null,
          paymentSplits ? JSON.stringify(paymentSplits) : null,
          orderId
        ]);

        if (existingOrder.customer_id && customer) {
          await db.query(`
            UPDATE public.outstock_customers
            SET full_name = COALESCE($1, full_name),
                whatsapp_phone = COALESCE($2, whatsapp_phone),
                landline_phone = COALESCE($3, landline_phone),
                address = COALESCE($4, address),
                zone = COALESCE($5, zone),
                notes = COALESCE($6, notes),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $7
          `, [
            customer.fullName ? String(customer.fullName).trim() : null,
            customer.whatsappPhone ? String(customer.whatsappPhone).replace(/\D/g, '') : null,
            customer.landlinePhone ? String(customer.landlinePhone).trim() : null,
            customer.address ? String(customer.address).trim() : null,
            customer.zone ? String(customer.zone).trim() : null,
            customer.notes ? String(customer.notes).trim() : null,
            existingOrder.customer_id
          ]);
        }

        // إرسال إشعار واتساب وبث فوري للمشتريات بالصنف المعدل
        if (modifiedItems.length > 0) {
          let branchDisplayName = existingOrder.branch_id;
          try {
            const bRes = await db.query('SELECT name FROM public.outstock_branches WHERE id = $1', [existingOrder.branch_id]);
            if (bRes.rows.length > 0 && bRes.rows[0].name) {
              branchDisplayName = bRes.rows[0].name;
            }
          } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }

          const allCurrentRes = await db.query(
            'SELECT medication_name, quantity, unit_type, item_type FROM public.outstock_order_items WHERE order_id = $1 AND (pruned_from_bill = false OR pruned_from_bill IS NULL) ORDER BY created_at ASC',
            [orderId]
          );

          sendOrderModificationWhatsAppNotification({
            order: { ...existingOrder, paid_amount: paid, remaining_amount: remaining, net_amount: netAmount },
            branchId: existingOrder.branch_id,
            branchName: branchDisplayName,
            responsiblePharmacist: responsiblePharmacist || existingOrder.responsible_pharmacist || req.outstockUser?.name || 'صيدلي الفرع',
            customerNotes: customerNotes !== undefined ? customerNotes : existingOrder.customer_notes,
            modifiedItems,
            allItems: allCurrentRes.rows.map(r => ({ medicationName: r.medication_name, quantity: r.quantity, unitType: r.unit_type, itemType: r.item_type }))
          }).catch(e => console.warn('[Order Mod WA Alert Error]:', e.message));

          broadcastOutstock('outstock:procurement_alert', {
            type: 'item_modified',
            orderId,
            orderNumber: existingOrder.order_number,
            branchId: existingOrder.branch_id,
            branchName: branchDisplayName,
            modifiedItems,
            message: `🔄 قامت الصيدلية بتعديل صنف في طلب نواقص عميل #${existingOrder.order_number}`
          });
        }

        broadcastOutstock('outstock:order_updated', {
          orderId,
          branchId: existingOrder.branch_id,
          paidAmount: paid,
          remainingAmount: remaining
        });

        return res.json({
          success: true,
          message: 'تم تحديث بيانات الطلب بنجاح وتعديل الأصناف غير المتوفرة وإرسال إشعار للمشتريات',
          orderId
        });
      }

      // إذا لم تكن المشتريات قد ردت بعد: تعديل الطلب بالكامل
      const {
        customer,
        items,
        paidAmount = 0,
        discountType = 'none',
        discountValue = 0,
        expectedPickupDate,
        expectedPickupTime,
        responsiblePharmacist,
        customerNotes,
        deliveryType = 'branch_pickup',
        deliveryTargetBranch,
        deliveryTargetBranchId,
        orderCategory = 'medication',
        paymentSplits
      } = req.body || {};

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال صنف واحد على الأقل في الطلب' });
      }

      // 1. جلب الأصناف السابقة قبل التعديل للمقارنة واكتشاف البنود المعدلة
      const prevItemsRes = await db.query(
        'SELECT * FROM public.outstock_order_items WHERE order_id = $1 ORDER BY created_at ASC',
        [orderId]
      );
      const previousItems = prevItemsRes.rows;

      const modifiedItems = [];
      const matchedPrevIds = [];

      items.forEach((it, idx) => {
        const newName = String(it.medicationName || '').trim();
        const newQty = parseInt(it.quantity || 1, 10);
        let matchedPrev = null;
        if (it.id) {
          matchedPrev = previousItems.find((p) => String(p.id) === String(it.id));
        } else if (idx < previousItems.length) {
          matchedPrev = previousItems[idx];
        }

        if (matchedPrev) {
          matchedPrevIds.push(String(matchedPrev.id));
          const oldName = String(matchedPrev.medication_name || '').trim();
          const oldQty = parseInt(matchedPrev.quantity || 1, 10);
          const isNameDiff = oldName.toLowerCase() !== newName.toLowerCase();
          const isQtyDiff = oldQty !== newQty;
          if (isNameDiff || isQtyDiff) {
            modifiedItems.push({
              changeType: isNameDiff ? 'modified' : 'quantity_changed',
              medicationName: newName,
              previousMedicationName: isNameDiff ? oldName : null,
              quantity: newQty,
              previousQuantity: oldQty,
              unitType: it.unitType || 'pack',
              itemType: it.itemType || matchedPrev.item_type || 'medication',
              unitPrice: parseFloat(it.unitPrice || 0),
              imageUrl: it.imageUrl || null
            });
          }
        } else {
          // صنف جديد تماماً أضيف للطلب
          modifiedItems.push({
            changeType: 'added',
            medicationName: newName,
            previousMedicationName: null,
            quantity: newQty,
            previousQuantity: null,
            unitType: it.unitType || 'pack',
            itemType: it.itemType || 'medication',
            unitPrice: parseFloat(it.unitPrice || 0),
            imageUrl: it.imageUrl || null
          });
        }
      });

      // رصد أي صنف سابق تم حذفه
      previousItems.forEach(prev => {
        if (!matchedPrevIds.includes(String(prev.id))) {
          modifiedItems.push({
            changeType: 'removed',
            medicationName: prev.medication_name,
            previousMedicationName: prev.medication_name,
            quantity: prev.quantity,
            unitType: prev.unit_type || 'pack',
            itemType: prev.item_type || 'medication'
          });
        }
      });

      // حساب الإجماليات
      let totalAmount = 0;
      for (const it of items) {
        const qty = parseInt(it.quantity || 1, 10);
        const isEst = Boolean(it.isPriceEstimated);
        const pMin = (it.priceMin !== undefined && it.priceMin !== null && it.priceMin !== '') ? parseFloat(it.priceMin) : null;
        const pMax = (it.priceMax !== undefined && it.priceMax !== null && it.priceMax !== '') ? parseFloat(it.priceMax) : null;
        let price = parseFloat(it.unitPrice || 0);
        if (isEst && (pMin > 0 || pMax > 0)) {
          price = (pMin + (pMax || pMin)) / 2;
        }
        totalAmount += qty * price;
      }

      const discVal = parseFloat(discountValue || 0);
      let netAmount = totalAmount;
      if (discountType === 'amount') netAmount = Math.max(0, totalAmount - discVal);
      else if (discountType === 'percentage') netAmount = Math.max(0, totalAmount - (totalAmount * discVal / 100));

      const paid = parseFloat(paidAmount || 0);
      const remaining = Math.max(0, netAmount - paid);

      // تحديث بيانات العميل
      if (existingOrder.customer_id && customer) {
        await db.query(`
          UPDATE public.outstock_customers
          SET full_name = COALESCE($1, full_name),
              whatsapp_phone = COALESCE($2, whatsapp_phone),
              landline_phone = COALESCE($3, landline_phone),
              address = COALESCE($4, address),
              zone = COALESCE($5, zone),
              notes = COALESCE($6, notes),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $7
        `, [
          customer.fullName ? String(customer.fullName).trim() : null,
          customer.whatsappPhone ? String(customer.whatsappPhone).replace(/\D/g, '') : null,
          customer.landlinePhone ? String(customer.landlinePhone).trim() : null,
          customer.address ? String(customer.address).trim() : null,
          customer.zone ? String(customer.zone).trim() : null,
          customer.notes ? String(customer.notes).trim() : null,
          existingOrder.customer_id
        ]);
      }

      // تحديث الطلب
      await db.query(`
        UPDATE public.outstock_orders
        SET total_amount = $1,
            paid_amount = $2,
            remaining_amount = $3,
            discount_type = $4,
            discount_value = $5,
            net_amount = $6,
            expected_pickup_date = $7,
            expected_pickup_time = $8,
            responsible_pharmacist = COALESCE($9, responsible_pharmacist),
            customer_notes = $10,
            delivery_type = $11,
            delivery_target_branch = $12,
            delivery_target_branch_id = $13,
            order_category = $14,
            payment_splits = $15::jsonb,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $16
      `, [
        totalAmount, paid, remaining,
        discountType || 'none', discVal, netAmount,
        expectedPickupDate || null, expectedPickupTime || null,
        responsiblePharmacist || null, customerNotes || null,
        deliveryType || 'branch_pickup', deliveryTargetBranch || null, deliveryTargetBranchId || null,
        orderCategory || 'medication',
        paymentSplits ? JSON.stringify(paymentSplits) : null,
        orderId
      ]);

      // حذف البنود القديمة وإعادة إدراج الجديدة
      await db.query('DELETE FROM public.outstock_order_items WHERE order_id = $1', [orderId]);

      const insertedItems = [];
      for (const it of items) {
        const itemId = `item_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        const qty = parseInt(it.quantity || 1, 10);
        const isEst = Boolean(it.isPriceEstimated);
        const pMin = (it.priceMin !== undefined && it.priceMin !== null && it.priceMin !== '') ? parseFloat(it.priceMin) : null;
        const pMax = (it.priceMax !== undefined && it.priceMax !== null && it.priceMax !== '') ? parseFloat(it.priceMax) : null;
        let price = parseFloat(it.unitPrice || 0);
        if (isEst && (pMin > 0 || pMax > 0)) {
          price = (pMin + (pMax || pMin)) / 2;
        }
        const total = qty * price;
        const itemType = it.itemType || it.item_type || 'medication';
        let rawImg = it.imageUrl || it.image_url || null;
        let imgUrl = normalizeIncomingImageData(rawImg);

        // إذا كانت الصورة فارغة أو كانت رابطاً افتراضياً، استرجع الصورة الحقيقية السابقة
        if (!imgUrl) {
          if (isOutstockVirtualImageUrl(rawImg)) {
            const refMatch = rawImg.match(/\/api\/outstock\/order-items\/([^/]+)\/image/);
            if (refMatch) {
              const matchedRef = previousItems.find(p => String(p.id) === String(refMatch[1]));
              if (matchedRef && matchedRef.image_url && !isOutstockVirtualImageUrl(matchedRef.image_url)) {
                imgUrl = matchedRef.image_url;
              }
            }
          }
          if (!imgUrl && it.id) {
            const matchedById = previousItems.find(p => String(p.id) === String(it.id));
            if (matchedById && matchedById.image_url && !isOutstockVirtualImageUrl(matchedById.image_url)) {
              imgUrl = matchedById.image_url;
            }
          }
          if (!imgUrl && it.medicationName) {
            const normName = String(it.medicationName).trim().toLowerCase();
            const matchedByName = previousItems.find(p => String(p.medication_name || '').trim().toLowerCase() === normName && p.image_url && !isOutstockVirtualImageUrl(p.image_url));
            if (matchedByName) {
              imgUrl = matchedByName.image_url;
            }
          }
          if (!imgUrl && existingOrder.medication_image_url && !isOutstockVirtualImageUrl(existingOrder.medication_image_url)) {
            imgUrl = existingOrder.medication_image_url;
          }
        }
        const itmLink = it.itemLink || it.item_link || null;

        await db.query(`
          INSERT INTO public.outstock_order_items (
            id, order_id, medication_name, unit_type, quantity, unit_price, total_price, item_status,
            is_price_estimated, price_min, price_max, item_type, image_url, item_link, sent_to_procurement_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
        `, [
          itemId, orderId, it.medicationName, it.unitType || 'pack',
          qty, price, total, isEst, pMin, pMax, itemType, imgUrl, itmLink
        ]);

        await recordOrderItemEvent(db, {
          orderId,
          itemId,
          branchId,
          fromStatus: null,
          toStatus: 'pending',
          actorName: responsiblePharmacist || orderReceiverName || 'صيدلي الفرع',
          actorCode: orderReceiverCode || null,
          notes: `إرسال طلب ${isBranchOrder ? 'رصيد فرع' : 'عميل'} للصنف (${qty} ${it.unitType === 'strip' ? 'شريط' : 'علبة'})`
        });

        insertedItems.push({
          id: itemId, orderId, medicationName: it.medicationName, unitType: it.unitType || 'pack',
          itemType, quantity: qty, unitPrice: price, totalPrice: total, itemStatus: 'pending',
          isPriceEstimated: isEst, priceMin: pMin, priceMax: pMax, imageUrl: imgUrl, itemLink: itmLink
        });
      }

      // إرسال إشعار واتساب وبث فوري للمشتريات بالصنف المعدل
      if (modifiedItems.length > 0) {
        let branchDisplayName = existingOrder.branch_id;
        try {
          const bRes = await db.query('SELECT name FROM public.outstock_branches WHERE id = $1', [existingOrder.branch_id]);
          if (bRes.rows.length > 0 && bRes.rows[0].name) {
            branchDisplayName = bRes.rows[0].name;
          }
        } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }

        sendOrderModificationWhatsAppNotification({
          order: { ...existingOrder, paid_amount: paid, remaining_amount: remaining, net_amount: netAmount },
          branchId: existingOrder.branch_id,
          branchName: branchDisplayName,
          responsiblePharmacist: responsiblePharmacist || existingOrder.responsible_pharmacist || req.outstockUser?.name || 'صيدلي الفرع',
          customerNotes: customerNotes !== undefined ? customerNotes : existingOrder.customer_notes,
          modifiedItems,
          allItems: insertedItems.map(r => ({ medicationName: r.medicationName, quantity: r.quantity, unitType: r.unitType, itemType: r.itemType }))
        }).catch(e => console.warn('[Order Mod WA Alert Error]:', e.message));

        broadcastOutstock('outstock:procurement_alert', {
          type: 'item_modified',
          orderId,
          orderNumber: existingOrder.order_number,
          branchId: existingOrder.branch_id,
          branchName: branchDisplayName,
          modifiedItems,
          message: `🔄 قامت الصيدلية بتعديل صنف في طلب نواقص عميل #${existingOrder.order_number}`
        });
      }

      broadcastOutstock('outstock:order_updated', { orderId, branchId: existingOrder.branch_id });
      res.json({ success: true, message: 'تم تحديث بيانات الطلب بنجاح وإرسال إشعار للمشتريات بالصنف المعدل', orderId });
    } catch (err) {
      console.error('[Update Order Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // تعديل العربون / المبلغ المدفوع فقط (متاح حتى بعد رد المشتريات)
  // ───────────────────────────────────────────────────────────────────────────
  app.put('/api/outstock/orders/:id/deposit', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      let rawPaid = req.body?.paidAmount ?? req.body?.amount ?? req.body?.newDepositAmount ?? req.body?.depositAmount;
      if (rawPaid === undefined && typeof req.body === 'number') {
        rawPaid = req.body;
      }
      if (rawPaid === undefined && typeof req.body === 'string' && !isNaN(parseFloat(req.body))) {
        rawPaid = parseFloat(req.body);
      }
      const paymentSplits = req.body?.paymentSplits || null;
      const notes = req.body?.notes || null;

      const orderRes = await db.query('SELECT * FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (orderRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      const order = orderRes.rows[0];

      const newPaid = Math.max(0, parseFloat(rawPaid !== undefined && rawPaid !== null ? rawPaid : 0));
      const netTotal = parseFloat(order.net_amount || order.total_amount || 0);
      const newRemaining = Math.max(0, netTotal - newPaid);

      await db.query(`
        UPDATE public.outstock_orders
        SET paid_amount = $1,
            remaining_amount = $2,
            payment_splits = COALESCE($3::jsonb, payment_splits),
            customer_notes = CASE WHEN $4::text IS NOT NULL THEN COALESCE(customer_notes || ' - ' || $4, $4) ELSE customer_notes END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $5
      `, [newPaid, newRemaining, paymentSplits ? JSON.stringify(paymentSplits) : null, notes || null, orderId]);

      broadcastOutstock('outstock:order_updated', { orderId, branchId: order.branch_id, paidAmount: newPaid, remainingAmount: newRemaining });
      res.json({ success: true, message: 'تم تحديث مبلغ العربون بنجاح', paidAmount: newPaid, remainingAmount: newRemaining });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // حذف الطلب بالكامل (متاح فقط قبل رد المشتريات)
  // ───────────────────────────────────────────────────────────────────────────
  app.delete('/api/outstock/orders/:id', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const { refundDestination = 'cash', employeeCode, employeeName, notes } = req.body || {};
      const orderRes = await db.query('SELECT * FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (orderRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      const order = orderRes.rows[0];

      if (order.order_status === 'delivered' || order.order_status === 'completed') {
        return res.status(400).json({ success: false, error: 'لا يمكن حذف طلب تم تسليمه، يرجى استخدام نظام المرتجعات' });
      }

      // فحص هل قامت المشتريات بتوفير أصناف متوفرة وجاهزة للتسليم بالفرع ولم تسلَّم بعد
      const itemsRes = await db.query("SELECT * FROM public.outstock_order_items WHERE order_id = $1", [orderId]);
      const allItems = itemsRes.rows;

      const undeliveredAvailableItems = allItems.filter(i =>
        !i.pruned_from_bill &&
        i.item_status !== 'delivered' &&
        i.item_status !== 'returned' &&
        (i.item_status === 'available_by_procurement' || i.item_status === 'available')
      );

      // إذا كانت هناك أصناف وفرتها المشتريات بالفعل وجاهزة للتسليم بالفرع ولم تسلم بعد، يُمنع الحذف ويُطلب تسليمها أو عمل مرتجع للأصناف المتوفرة
      if (undeliveredAvailableItems.length > 0) {
        return res.status(400).json({
          success: false,
          error: 'لا يمكن حذف الطلب بعد أن قامت إدارة المشتريات بتوفيره بالفرع، يرجى تسليمه للعميل أو عمل مرتجع للأصناف المتوفرة'
        });
      }

      // تسوية العربون إن وجد
      const paidAmount = parseFloat(order.paid_amount || 0);
      let walletRefundTxId = null;
      let newWalletBalance = null;

      if (paidAmount > 0 && order.customer_id) {
        if (refundDestination === 'wallet') {
          const custRes = await db.query('SELECT wallet_balance, full_name, whatsapp_phone FROM public.outstock_customers WHERE id = $1', [order.customer_id]);
          if (custRes.rows.length > 0) {
            const cust = custRes.rows[0];
            const prevBal = parseFloat(cust.wallet_balance || 0);
            newWalletBalance = prevBal + paidAmount;
            await db.query('UPDATE public.outstock_customers SET wallet_balance = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newWalletBalance, order.customer_id]);

            walletRefundTxId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
            const genReceiptNum = `RCP-REF-${Date.now().toString().slice(-6)}`;
            await db.query(`
              INSERT INTO public.outstock_customer_wallet_transactions (
                id, customer_id, order_id, transaction_type, amount, previous_balance, new_balance,
                notes, created_by_code, created_by_name, branch_id, verification_method, payment_method, receipt_number, created_at
              ) VALUES ($1, $2, $3, 'refund_to_wallet', $4, $5, $6, $7, $8, $9, $10, 'system_cancel', 'cancel_deposit_refund', $11, CURRENT_TIMESTAMP)
            `, [
              walletRefundTxId, order.customer_id, orderId, paidAmount, prevBal, newWalletBalance,
              notes || `استرداد عربون لإلغاء طلب غير متوفر #${order.order_number}`,
              employeeCode || req.outstockUser?.code || '',
              employeeName || req.outstockUser?.name || 'صيدلي الفرع',
              order.branch_id,
              genReceiptNum
            ]);

            broadcastOutstock('outstock:customer_wallet_updated', {
              customerId: order.customer_id,
              newBalance: newWalletBalance,
              transactionId: walletRefundTxId,
              receiptNumber: genReceiptNum
            });
          }
        } else {
          // استرداد نقدي فوري (كاش) مع حماية تسجيل التدقيق الرقابي
          const genReceiptNum = `RCP-CSH-${Date.now().toString().slice(-6)}`;
          try {
            await db.query(`
              INSERT INTO public.outstock_audit_logs (
                branch_id, action_type, target_entity, target_id, entity_type, entity_id,
                performed_by_code, performed_by_name, details, details_json, created_at
              ) VALUES ($1, 'cash_deposit_refund', 'outstock_orders', $2, 'outstock_orders', $2, $3, $4, $5::jsonb, $5::jsonb, CURRENT_TIMESTAMP)
            `, [
              order.branch_id,
              orderId,
              employeeCode || req.outstockUser?.code || '',
              employeeName || req.outstockUser?.name || 'صيدلي الفرع',
              JSON.stringify({
                orderNumber: order.order_number,
                paidAmount,
                refundDestination: 'cash',
                receiptNumber: genReceiptNum,
                notes: notes || 'استرداد نقدي فوري لعربون طلب ملغى'
              })
            ]);
          } catch (auditErr) {
            console.warn('[Audit Log Insert Warning]:', auditErr.message);
          }
        }
      }

      const hasDeliveredItems = allItems.some(i => i.item_status === 'delivered');

      if (hasDeliveredItems) {
        // إذا كان هناك تسليم جزئي سابق، لا نحذف سجل الطلب نهائياً لمنع ضياع سجل مبيعات ومخزون الأصناف المسلمة للعميل
        // بل نسوي العربون، ونلغي الأصناف المتبقية غير المتوفرة، وننقل الطلب لحالة التسليم المكتمل (delivered)
        await db.query(`
          UPDATE public.outstock_order_items
          SET item_status = 'cancelled_by_customer',
              pruned_from_bill = true,
              pruned_at = CURRENT_TIMESTAMP,
              procurement_notes = COALESCE(procurement_notes, '') || ' [تم الإلغاء وتسوية العربون لعدم التوفر]',
              updated_at = CURRENT_TIMESTAMP
          WHERE order_id = $1 AND item_status <> 'delivered' AND item_status <> 'returned'
        `, [orderId]);

        await db.query(`
          UPDATE public.outstock_orders
          SET order_status = 'delivered',
              paid_amount = 0,
              remaining_amount = 0,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $1
        `, [orderId]);

        await recalculateOrderTotals(db, orderId);

        broadcastOutstock('outstock:order_updated', { orderId, branchId: order.branch_id });
        broadcastOutstock('outstock:order_delivered', { orderId, branchId: order.branch_id, isSettled: true });

        return res.json({
          success: true,
          message: 'تم تسوية واسترداد العربون وإلغاء الصنف غير المتوفر بنجاح، وتثبيت الأصناف المستلمة للعميل',
          refundAmount: paidAmount,
          refundDestination,
          newWalletBalance,
          isPartialSettled: true
        });
      }

      await db.query('DELETE FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (order.customer_id) {
        await db.query('UPDATE public.outstock_customers SET total_orders_count = GREATEST(0, total_orders_count - 1) WHERE id = $1', [order.customer_id]);
      }

      broadcastOutstock('outstock:order_deleted', { orderId, branchId: order.branch_id });
      res.json({
        success: true,
        message: 'تم إلغاء وحذف الطلب وتسوية العربون بنجاح',
        refundAmount: paidAmount,
        refundDestination,
        newWalletBalance
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // حذف صنف من الطلب (متاح فقط قبل رد المشتريات عليه)
  // ───────────────────────────────────────────────────────────────────────────
  app.delete('/api/outstock/orders/:orderId/items/:itemId', authMiddleware, async (req, res) => {
    try {
      const { orderId, itemId } = req.params;
      const itmRes = await db.query('SELECT * FROM public.outstock_order_items WHERE id = $1 AND order_id = $2', [itemId, orderId]);
      if (itmRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الصنف غير موجود في هذا الطلب' });
      const itm = itmRes.rows[0];

      const canDelete = (!itm.procurement_replied_at && (itm.item_status === 'pending' || !itm.item_status)) ||
        itm.item_status === 'unavailable' || itm.item_status === 'unavailable_in_market';

      if (!canDelete) {
        return res.status(400).json({ success: false, error: 'لا يمكن حذف الصنف بعد أن قامت إدارة المشتريات بتوفيره بالفرع' });
      }

      await db.query('DELETE FROM public.outstock_order_items WHERE id = $1', [itemId]);

      // إعادة احتساب إجمالي الطلب
      const sumRes = await db.query('SELECT COALESCE(SUM(total_price), 0) as new_total FROM public.outstock_order_items WHERE order_id = $1', [orderId]);
      const newTotal = parseFloat(sumRes.rows[0]?.new_total || 0);

      const ordRes = await db.query('SELECT * FROM public.outstock_orders WHERE id = $1', [orderId]);
      if (ordRes.rows.length > 0) {
        const ord = ordRes.rows[0];
        const discVal = parseFloat(ord.discount_value || 0);
        let net = newTotal;
        if (ord.discount_type === 'amount') net = Math.max(0, newTotal - discVal);
        else if (ord.discount_type === 'percentage') net = Math.max(0, newTotal - (newTotal * discVal / 100));
        const rem = Math.max(0, net - parseFloat(ord.paid_amount || 0));

        await db.query(`
          UPDATE public.outstock_orders
          SET total_amount = $1, net_amount = $2, remaining_amount = $3, updated_at = CURRENT_TIMESTAMP
          WHERE id = $4
        `, [newTotal, net, rem, orderId]);
      }

      broadcastOutstock('outstock:order_updated', { orderId });
      res.json({ success: true, message: 'تم حذف الصنف من الطلب بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // تصعيد شكوى لعدم الرد على استعلام صنف
  // ───────────────────────────────────────────────────────────────────────────
  app.post('/api/outstock/inquiries/:id/complaint', authMiddleware, async (req, res) => {
    try {
      const inqId = req.params.id;
      const inqRes = await db.query(`
        SELECT r.*, b.name as resolved_branch_name
        FROM public.outstock_medication_requests r
        LEFT JOIN public.outstock_branches b ON r.branch_id = b.id
        WHERE r.id = $1
      `, [inqId]);
      if (inqRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الاستعلام غير موجود' });
      const inq = inqRes.rows[0];

      const { notes = '', pharmacistName = '' } = req.body || {};
      const complaintId = `comp_inq_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const branchLabel = inq.resolved_branch_name || inq.branch_id || 'الفرع';
      const reporterName = pharmacistName || inq.employee_name || inq.submitted_by || 'صيدلي الفرع';
      const complaintNotes = notes || `تصعيد لعدم الرد على استعلام صنف: ${inq.medication_name}`;
      const initThread = [{
        id: `msg_${Date.now()}`,
        sender_role: 'branch',
        sender_name: reporterName,
        message: complaintNotes,
        action_type: 'complaint',
        created_at: new Date().toISOString()
      }];

      await db.query(`
        INSERT INTO public.outstock_order_complaints (
          id, order_id, order_number, branch_id, branch_name, complaint_type,
          pharmacist_name, notes, order_created_at, status, order_type, messages_thread, created_at
        ) VALUES ($1, $2, $3, $4, $5, 'delayed_inquiry_response', $6, $7, $8, 'pending', 'inquiry', $9::jsonb, CURRENT_TIMESTAMP)
      `, [
        complaintId, inqId, `INQ-${String(inqId).slice(-6).toUpperCase()}`,
        inq.branch_id, branchLabel,
        reporterName,
        complaintNotes,
        inq.created_at,
        JSON.stringify(initThread)
      ]);

      broadcastOutstock('outstock:complaint_created', { complaintId, branchId: inq.branch_id });

      // 🚨 إرسال تنبيه سيادي فوري عبر الواتساب للمالك لتأخر الرد على الاستعلام
      (async () => {
        try {
          const ownerPhonesList = await resolveOwnerWhatsappPhones(db, getSafeHrSettings);
          if (ownerPhonesList.length > 0) {
            const tplCfg = await getOutstockTemplatesConfigFromDb(db);
            const dateStr = new Date().toLocaleDateString('ar-EG');
            const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            const ownerMsg = renderOutstockTemplate('inquiry_complaint_to_owner', {
              branch_name: branchLabel,
              medication_name: inq.medication_name,
              pharmacist_name: reporterName,
              created_at: new Date(inq.created_at).toLocaleString('ar-EG'),
              date: dateStr,
              time: timeStr,
              notes: notes || 'تأخر غير مبرر في مراجعة وتوفير أو تسعير الصنف من قبل المشتريات'
            }, tplCfg);

            if (ownerMsg) {
              for (const ownerPhone of ownerPhonesList) {
                await sendOutstockWhatsApp({
                  phone: ownerPhone,
                  message: ownerMsg,
                  branchName: inq.branch_name,
                  branchId: inq.branch_id,
                  preferredSessionId: resolveCanonicalBranchSessionId(inq.branch_id),
                  strictSession: false
                });
              }
            }
          }
        } catch (waEscErr) {
          console.warn('[Inquiry Complaint Owner WA Alert Warn]:', waEscErr.message);
        }
      })();

      res.json({ success: true, message: '🚨 تم تصعيد شكوى عدم الرد للمالك وإدارة المشتريات بنجاح وإرسال التنبيه السيادي' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // محفظة العميل: شحن / خصم / تسوية رصيد مع التوثيق الذري والتحقق المشدد
  // ───────────────────────────────────────────────────────────────────────────
  const activeWalletOtps = new Map(); // customerId -> { otp, qrToken, expiresAt, phone }

  app.post('/api/outstock/customers/:id/wallet/request-otp', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;
      const { method = 'otp', type = 'otp', amount = 0 } = req.body || {};
      const isQr = method === 'qr_scanner' || type === 'qr_scanner' || method === 'qr' || type === 'qr';

      const custRes = await db.query('SELECT id, full_name, whatsapp_phone FROM public.outstock_customers WHERE id = $1', [customerId]);
      if (custRes.rows.length === 0) return res.status(404).json({ success: false, error: 'العميل غير موجود' });
      const cust = custRes.rows[0];
      const phone = cust.whatsapp_phone;

      if (!phone || !String(phone).trim()) {
        return res.status(400).json({ success: false, error: 'العميل ليس لديه رقم واتساب مسجل لإرسال رمز الأمان' });
      }

      const otp = Math.floor(1000 + Math.random() * 9000).toString();
      const qrToken = `SEC-QR-${Date.now()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      const expiresAt = Date.now() + 10 * 60 * 1000;

      activeWalletOtps.set(customerId, { otp, qrToken, expiresAt, phone });

      let qrDataUrl = null;
      try {
        if (isQr) {
          qrDataUrl = await QRCode.toDataURL(qrToken, { width: 350, margin: 2 });
        }
      } catch (qrErr) {
        console.warn('[QR Code Generation Warn]:', qrErr?.message);
      }

      try {
        const amtStr = parseFloat(amount || 0) > 0 ? `المبلغ المطلوب سحبه: *${parseFloat(amount).toFixed(2)} ج.م*\n` : '';
        const tplCfg = await getOutstockTemplatesConfigFromDb(db);
        const waMsg = renderOutstockTemplate(isQr ? 'wallet_qr_code' : 'wallet_otp_code', {
          customer_name: cust.full_name,
          amount_line: amtStr,
          otp_code: otp,
          qr_token: qrToken
        }, tplCfg);

        if (waMsg) {
          await sendOutstockWhatsApp({
            phone,
            message: waMsg,
            imageUrl: qrDataUrl,
            branchName: req.outstockUser?.branchData?.name || null
          });
        }
      } catch (waErr) {
        console.warn('[Wallet OTP WA Warn]:', waErr.message);
      }

      res.json({
        success: true,
        message: isQr ? 'تم إرسال رمز QR المشفر لواتساب العميل بنجاح' : 'تم إرسال رمز الأمان OTP لرقم واتساب العميل بنجاح',
        qrToken,
        qrDataUrl,
        expiresInSeconds: 600
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/customers/:id/wallet/verify-otp', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;
      const { otp, qrToken } = req.body || {};
      const record = activeWalletOtps.get(customerId);
      if (!record || record.expiresAt < Date.now()) {
        return res.status(400).json({ success: false, error: 'انتهت صلاحية رمز الأمان أو لم يتم طلبه بعد، يرجى طلب رمز جديد' });
      }

      const isOtpValid = otp && String(otp).trim() === record.otp;
      const isQrValid = qrToken && String(qrToken).trim() === record.qrToken;

      if (!isOtpValid && !isQrValid) {
        return res.status(400).json({ success: false, error: 'رمز التحقق OTP أو كود الـ QR غير صحيح!' });
      }

      record.verified = true;
      res.json({ success: true, verified: true, message: 'تم التحقق من هوية العميل بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/customers/:id/wallet/adjust', authMiddleware, async (req, res) => {
    const client = await db.connect();
    try {
      const customerId = req.params.id;
      const {
        amount,
        type = 'deposit',
        paymentMethod = 'cash',
        notes = '',
        employeeCode = '',
        employeeName = '',
        branchId = null,
        branchName = null,
        verificationMethod = 'employee_code',
        otpCode = null,
        qrToken = null,
        receiptNumber = null
      } = req.body || {};

      const delta = Math.abs(parseFloat(amount || 0));
      if (delta <= 0) {
        client.release();
        return res.status(400).json({ success: false, error: 'يرجى إدخال مبلغ صالح للمحفظة' });
      }

      if (!employeeCode || !String(employeeCode).trim()) {
        client.release();
        return res.status(400).json({ success: false, error: '⚠️ إدخال كود الموظف إلزامي لتوثيق وتأكيد المعاملة المالية' });
      }

      const isWithdrawal = type === 'withdraw' || type === 'withdrawal' || type === 'charge';
      const isDeposit = type === 'deposit' || type === 'refund_to_wallet';

      if (!isWithdrawal && !isDeposit) {
        client.release();
        return res.status(400).json({ success: false, error: 'نوع المعاملة غير صالح' });
      }

      if (isWithdrawal && (verificationMethod === 'otp' || verificationMethod === 'qr_scanner')) {
        const record = activeWalletOtps.get(customerId);
        if (!record || record.expiresAt < Date.now()) {
          client.release();
          return res.status(400).json({ success: false, error: 'انتهت صلاحية رمز الأمان، يرجى طلب كود جديد' });
        }
        if (verificationMethod === 'otp' && (!otpCode || String(otpCode).trim() !== record.otp)) {
          client.release();
          return res.status(400).json({ success: false, error: 'كود الـ OTP المدخل غير مطابق للكود المرسل للعميل' });
        }
        if (verificationMethod === 'qr_scanner' && (!qrToken || String(qrToken).trim() !== record.qrToken)) {
          client.release();
          return res.status(400).json({ success: false, error: 'رمز الـ QR الممسوح غير صالح' });
        }
        activeWalletOtps.delete(customerId);
      }

      await client.query('BEGIN');

      const custRes = await client.query('SELECT * FROM public.outstock_customers WHERE id = $1 FOR UPDATE', [customerId]);
      if (custRes.rows.length === 0) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(404).json({ success: false, error: 'العميل غير موجود' });
      }
      const cust = custRes.rows[0];
      const prevBal = parseFloat(cust.wallet_balance || 0);

      let newBal = prevBal;
      if (isDeposit) {
        newBal = prevBal + delta;
      } else {
        if (delta > prevBal) {
          await client.query('ROLLBACK');
          client.release();
          return res.status(400).json({ success: false, error: `الرصيد المتاح (${prevBal.toFixed(2)} ج.م) لا يكفي لخصم ${delta.toFixed(2)} ج.م` });
        }
        newBal = Math.max(0, prevBal - delta);
      }

      await client.query('UPDATE public.outstock_customers SET wallet_balance = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newBal, customerId]);

      const txId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const genReceiptNum = receiptNumber || `RCP-WAL-${Date.now().toString().slice(-6)}`;
      const effBranchId = branchId || req.outstockUser?.branchId || cust.primary_branch_id || 'main';
      const effBranchName = branchName || req.outstockUser?.branchData?.name || 'الفرع الرئيسي';
      const effEmpName = employeeName || req.outstockUser?.fullName || req.outstockUser?.username || 'صيدلي الفرع';

      await client.query(`
        INSERT INTO public.outstock_customer_wallet_transactions (
          id, customer_id, transaction_type, amount, previous_balance, new_balance,
          notes, created_by_code, created_by_name, branch_id, branch_name,
          verification_method, otp_code, qr_token, receipt_number, payment_method, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CURRENT_TIMESTAMP)
      `, [
        txId, customerId, type, delta, prevBal, newBal,
        notes || (isDeposit ? 'شحن رصيد نقدي' : 'سحب / صرف من الرصيد'),
        employeeCode.trim(), effEmpName, effBranchId, effBranchName,
        verificationMethod || 'employee_code', otpCode || null, qrToken || null,
        genReceiptNum, paymentMethod || 'cash'
      ]);

      await client.query('COMMIT');
      client.release();

      broadcastOutstock('outstock:customer_wallet_updated', {
        customerId,
        newBalance: newBal,
        transactionId: txId,
        receiptNumber: genReceiptNum
      });

      try {
        const cleanPhone = cust.whatsapp_phone;
        if (cleanPhone) {
          const actionText = isDeposit ? 'تم إيداع مبلغ' : 'تم خصم / سحب مبلغ';
          const tplCfg = await getOutstockTemplatesConfigFromDb(db);
          const waText = renderOutstockTemplate('wallet_adjust_notice', {
            branch_name: effBranchName,
            customer_name: cust.full_name,
            action_text: actionText,
            amount: delta.toFixed(2),
            payment_method: paymentMethod || 'نقدي',
            previous_balance: prevBal.toFixed(2),
            new_balance: newBal.toFixed(2),
            receipt_number: genReceiptNum,
            employee_name: effEmpName
          }, tplCfg);
          if (waText) {
            sendOutstockWhatsApp({
              phone: cleanPhone,
              message: waText,
              branchName: effBranchName
            }).catch((err) => console.warn('[Wallet Adjust WA Warn]:', err?.message));
          }
        }
      } catch (_) { /* intentional: safe fallback */ }

      res.json({
        success: true,
        message: `تم ${isDeposit ? 'إيداع' : 'خصم'} ${delta.toFixed(2)} ج.م بنجاح`,
        newBalance: newBal,
        walletBalance: newBal,
        transactionId: txId,
        receiptNumber: genReceiptNum
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* intentional: safe rollback */ }
      client.release();
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/customers/:id/wallet/transactions', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;
      const result = await db.query(`
        SELECT t.*, c.full_name as customer_name, c.whatsapp_phone as customer_phone
        FROM public.outstock_customer_wallet_transactions t
        LEFT JOIN public.outstock_customers c ON t.customer_id = c.id
        WHERE t.customer_id = $1
        ORDER BY t.created_at DESC
        LIMIT 100
      `, [customerId]);
      res.json({ success: true, transactions: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 19. إدارة مرتجعات طلبات العملاء (Customer Order Returns Engine)
  // ───────────────────────────────────────────────────────────────────────────
  app.post('/api/outstock/orders/:id/returns', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const {
        returnType = 'partial',
        items = [],
        totalRefundAmount = 0,
        downPaymentRefund = 0,
        generalReturnReason = '',
        refundDestination = 'wallet',
        employeeCode = '',
        employeeName = ''
      } = req.body || {};

      if (!employeeCode || !String(employeeCode).trim()) {
        return res.status(400).json({ success: false, error: '⚠️ إدخال كود الموظف إلزامي لتسجيل طلب المرتجع' });
      }

      if (!generalReturnReason || !String(generalReturnReason).trim()) {
        return res.status(400).json({ success: false, error: '⚠️ يرجى تدوين سبب المرتجع الإجباري' });
      }

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, error: '⚠️ يرجى تحديد صنف واحد على الأقل للمرتجع' });
      }

      const ordRes = await db.query(`
        SELECT o.*, c.full_name as customer_name, c.whatsapp_phone as customer_phone, b.name as branch_name
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        WHERE o.id = $1
      `, [orderId]);

      if (ordRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }
      const order = ordRes.rows[0];

      // ── التحقق من مهلة المرتجع المحددة يدوياً من إعدادات المالك (returns_allowed_days) ──
      try {
        const settingsRow = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings'");
        const genSettings = settingsRow.rows[0]?.setting_value || {};
        const allowedDays = parseInt(genSettings.returns_allowed_days ?? genSettings.returnsAllowedDays ?? 14, 10);

        const baseActionDate = order.procurement_replied_at || order.delivered_at || order.created_at;
        if (baseActionDate && allowedDays > 0) {
          const diffDays = (Date.now() - new Date(baseActionDate).getTime()) / (1000 * 60 * 60 * 24);
          if (diffDays > allowedDays) {
            return res.status(400).json({
              success: false,
              error: `⚠️ انتهت مهلة المرتجع المسموحة لهذا الطلب (${allowedDays} يوم من تاريخ رد المشتريات). لا يمكن قبول طلب المرتجع بعد انقضاء هذه المهلة المحددة من المالك.`
            });
          }
        }
      } catch (checkErr) {
        console.warn('[Return Allowed Days Check Warning]:', checkErr.message);
      }

      // ── شرط إلزامي: لا يمكن عمل مرتجع لأي صنف إلا بعد رد إدارة المشتريات عليه أولاً ──
      for (const retItm of items) {
        let dbItem = null;
        if (retItm.itemId) {
          const itRes = await db.query(
            'SELECT * FROM public.outstock_order_items WHERE id = $1 AND order_id = $2',
            [retItm.itemId, orderId]
          );
          if (itRes.rows.length > 0) dbItem = itRes.rows[0];
        }
        if (!dbItem && retItm.medicationName) {
          const itRes = await db.query(
            'SELECT * FROM public.outstock_order_items WHERE order_id = $1 AND (medication_name ILIKE $2 OR medication_name = $2) LIMIT 1',
            [orderId, retItm.medicationName]
          );
          if (itRes.rows.length > 0) dbItem = itRes.rows[0];
        }

        if (dbItem) {
          const isReplied = Boolean(
            dbItem.procurement_replied_at ||
            ['available_by_procurement', 'available', 'delivered', 'unavailable', 'unavailable_in_market'].includes(dbItem.item_status)
          );
          if (!isReplied) {
            return res.status(400).json({
              success: false,
              error: `⚠️ لا يمكن عمل مرتجع للصنف (${dbItem.medication_name}) لأن إدارة المشتريات لم تقم بالرد عليه بعد. (في حال رغبة العميل بالإلغاء، يرجى حذف الصنف أو إلغاء الطلب واسترداد العربون)`
            });
          }
        }
      }

      const returnId = `ret_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const effBranchId = order.branch_id || req.outstockUser?.branchId || 'main';
      const effBranchName = order.branch_name || req.outstockUser?.branchData?.name || 'الفرع';
      const effEmpName = employeeName || req.outstockUser?.fullName || 'مسؤول الصيدلية';

      // ── في حال كان العميل قد دفع عربون، يتم إرجاع قيمة العربون فقط للعميل. وفي حال لم يدفع عربون، يكون المبلغ المسترد صفر ──
      let walletTxId = null;
      let walletCredited = false;
      const orderPaidAmount = parseFloat(order.paid_amount || 0);
      const customerRefundAmt = orderPaidAmount > 0
        ? Math.min(orderPaidAmount, parseFloat(downPaymentRefund > 0 ? downPaymentRefund : orderPaidAmount))
        : 0;

      if (refundDestination === 'wallet' && order.customer_id && customerRefundAmt > 0) {
        try {
          const custRes = await db.query('SELECT wallet_balance, full_name, whatsapp_phone FROM public.outstock_customers WHERE id = $1', [order.customer_id]);
          if (custRes.rows.length > 0) {
            const cust = custRes.rows[0];
            const prevB = parseFloat(cust.wallet_balance || 0);
            const newB = prevB + customerRefundAmt;
            await db.query('UPDATE public.outstock_customers SET wallet_balance = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newB, order.customer_id]);

            walletTxId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
            const genReceiptNum = `RCP-RET-${Date.now().toString().slice(-6)}`;
            await db.query(`
              INSERT INTO public.outstock_customer_wallet_transactions (
                id, customer_id, order_id, transaction_type, amount, previous_balance, new_balance,
                notes, created_by_code, created_by_name, branch_id, branch_name,
                verification_method, payment_method, receipt_number, created_at
              ) VALUES ($1, $2, $3, 'refund_to_wallet', $4, $5, $6, $7, $8, $9, $10, $11, 'system_return', 'return_settlement', $12, CURRENT_TIMESTAMP)
            `, [
              walletTxId, order.customer_id, orderId, customerRefundAmt, prevB, newB,
              `استرداد فوري لعربون مرتجع طلب #${order.order_number} (${generalReturnReason.trim()})`,
              employeeCode.trim(), effEmpName, effBranchId, effBranchName,
              genReceiptNum
            ]);

            walletCredited = true;
            broadcastOutstock('outstock:customer_wallet_updated', {
              customerId: order.customer_id,
              newBalance: newB,
              transactionId: walletTxId,
              receiptNumber: genReceiptNum
            });

            // إرسال رسالة واتساب فورية لرقم العميل
            if (cust.whatsapp_phone) {
              const tplCfgRet = await getOutstockTemplatesConfigFromDb(db);
              const custMsg = renderOutstockTemplate('return_wallet_refund', {
                branch_name: effBranchName,
                customer_name: cust.full_name,
                refund_amount: customerRefundAmt.toFixed(2),
                order_number: order.order_number,
                return_reason: generalReturnReason.trim(),
                previous_balance: prevB.toFixed(2),
                new_balance: newB.toFixed(2),
                receipt_number: genReceiptNum,
                employee_name: effEmpName
              }, tplCfgRet);

              if (custMsg) {
                sendOutstockWhatsApp({
                  phone: cust.whatsapp_phone,
                  message: custMsg,
                  branchName: effBranchName
                }).catch((e) => console.warn('[Return Customer WA Warn]:', e.message));
              }
            }
          }
        } catch (wErr) {
          console.error('[Return Wallet Immediate Credit Error]:', wErr);
        }
      }

      // إذا تم استرداد العربون، يتم خصم هذا المبلغ من مدفوعات الطلب المسجلة
      if (customerRefundAmt > 0) {
        await db.query(`
          UPDATE public.outstock_orders 
          SET paid_amount = GREATEST(0, paid_amount - $1),
              updated_at = CURRENT_TIMESTAMP 
          WHERE id = $2
        `, [customerRefundAmt, orderId]);
      }

      await db.query(`
        INSERT INTO public.outstock_order_returns (
          id, order_id, order_number, branch_id, branch_name, customer_id, customer_name, customer_phone,
          return_type, items, total_refund_amount, down_payment_refund, general_return_reason,
          refund_destination, created_by_code, created_by_name, status, wallet_credited, wallet_transaction_id, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, 'pending_procurement', $17, $18, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [
        returnId, orderId, order.order_number, effBranchId, effBranchName,
        order.customer_id, order.customer_name, order.customer_phone,
        returnType, JSON.stringify(items), customerRefundAmt, customerRefundAmt,
        generalReturnReason.trim(), (customerRefundAmt > 0 ? refundDestination : 'none'), employeeCode.trim(), effEmpName,
        walletCredited, walletTxId
      ]);

      // ── تحديث بنود الطلب في جدول outstock_order_items لإزالة/تعديل الأصناف المرتجعة من طلب العميل ──
      for (const retItm of items) {
        const retQty = parseInt(retItm.quantity || 1, 10);
        const reasonText = (retItm.returnReason || generalReturnReason).trim();

        let dbItem = null;
        if (retItm.itemId) {
          const itRes = await db.query(
            'SELECT * FROM public.outstock_order_items WHERE id = $1 AND order_id = $2',
            [retItm.itemId, orderId]
          );
          if (itRes.rows.length > 0) dbItem = itRes.rows[0];
        }
        if (!dbItem && retItm.medicationName) {
          const itRes = await db.query(
            'SELECT * FROM public.outstock_order_items WHERE order_id = $1 AND (medication_name ILIKE $2 OR medication_name = $2) AND pruned_from_bill = false LIMIT 1',
            [orderId, retItm.medicationName]
          );
          if (itRes.rows.length > 0) dbItem = itRes.rows[0];
        }

        if (dbItem) {
          const currentQty = parseInt(dbItem.quantity || 1, 10);
          const unitPrice = parseFloat(dbItem.unit_price || 0);

          if (retQty >= currentQty) {
            // إرجاع كامل للصنف: وسمه كمرتجع وشطبه من فاتورة العميل
            await db.query(`
              UPDATE public.outstock_order_items
              SET item_status = 'returned',
                  pruned_from_bill = true,
                  pruned_at = CURRENT_TIMESTAMP,
                  procurement_notes = CASE 
                    WHEN procurement_notes IS NULL OR procurement_notes = '' THEN $1
                    ELSE procurement_notes || E'\n' || $1
                  END,
                  notes = CASE 
                    WHEN notes IS NULL OR notes = '' THEN $1
                    ELSE notes || E'\n' || $1
                  END,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $2
            `, [`[صنف مرتجع بالكامل: ${reasonText} بواسطة ${effEmpName}]`, dbItem.id]);
          } else {
            // إرجاع جزئي للكمية: تقليص كمية الصنف في طلب العميل وتعديل إجمالي سعره
            const remainingQty = Math.max(1, currentQty - retQty);
            const newTotal = remainingQty * unitPrice;
            await db.query(`
              UPDATE public.outstock_order_items
              SET quantity = $1,
                  total_price = $2,
                  procurement_notes = CASE 
                    WHEN procurement_notes IS NULL OR procurement_notes = '' THEN $3
                    ELSE procurement_notes || E'\n' || $3
                  END,
                  notes = CASE 
                    WHEN notes IS NULL OR notes = '' THEN $3
                    ELSE notes || E'\n' || $3
                  END,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $4
            `, [
              remainingQty,
              newTotal,
              `[تم إرجاع كمية (${retQty}) من الصنف لسبب: ${reasonText} بواسطة ${effEmpName}]`,
              dbItem.id
            ]);
          }
        }
      }

      // ── فحص هل تم إرجاع كافة أصناف الطلب أم تبقى أصناف نشطة ──
      const remainingItemsRes = await db.query(`
        SELECT COUNT(*) as active_count
        FROM public.outstock_order_items
        WHERE order_id = $1 AND pruned_from_bill = false AND item_status <> 'returned'
      `, [orderId]);

      const activeCount = parseInt(remainingItemsRes.rows[0]?.active_count || 0, 10);
      const isAllReturned = activeCount === 0 || returnType === 'full';

      if (isAllReturned) {
        // تحويل كافة أصناف الطلب إلى مرتجع: إزالة الطلب من شاشة طلبات العملاء وتحويل حالته إلى returned
        await db.query(`
          UPDATE public.outstock_orders
          SET order_status = 'returned',
              has_complaint = true,
              complaint_notes = COALESCE(complaint_notes || E'\n', '') || 'تم تحويل كافة أصناف الطلب إلى مرتجع: ' || $1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
        `, [generalReturnReason.trim(), orderId]);
      } else {
        // تبقى أصناف نشطة: إعادة احتساب مجاميع الفاتورة وتحديث حالة الطلب
        await recalculateOrderTotals(db, orderId);
        await updateOrderStatusByItems(db, orderId);
        await db.query(`
          UPDATE public.outstock_orders
          SET has_complaint = true,
              complaint_notes = COALESCE(complaint_notes || E'\n', '') || 'طلب مرتجع جزئي قيد انتظار المشتريات: ' || $1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
        `, [generalReturnReason.trim(), orderId]);
      }

      broadcastOutstock('outstock:order_return_created', {
        returnId,
        orderId,
        orderNumber: order.order_number,
        branchId: effBranchId,
        branchName: effBranchName
      });

      // 📲 إرسال إشعار واتساب تلقائي لمسؤول المشتريات بتفاصيل المرتجع
      (async () => {
        try {
          const pmRes = await db.query(`
            SELECT phone, full_name, username 
            FROM public.outstock_users 
            WHERE role IN ('procurement_manager', 'procurement') AND is_active = true AND phone IS NOT NULL AND phone <> ''
          `);

          const tplCfgPm = await getOutstockTemplatesConfigFromDb(db);
          const itmsList = items.map((it, idx) => `${idx + 1}. ${it.medicationName || it.name} (${it.quantity || 1} وحدة) - السبب: ${it.returnReason || generalReturnReason}`).join('\n');
          const pmAlert = renderOutstockTemplate('return_created_to_procurement', {
            branch_name: effBranchName,
            order_number: order.order_number,
            employee_name: effEmpName,
            employee_code: employeeCode.trim(),
            items_list: itmsList,
            refund_amount: parseFloat(totalRefundAmount || 0).toFixed(2),
            refund_destination: refundDestination === 'wallet' ? 'محفظة العميل' : (refundDestination === 'cash' ? 'نقدي' : refundDestination),
            return_reason: generalReturnReason.trim(),
            datetime: new Date().toLocaleString('ar-EG')
          }, tplCfgPm);

          if (pmAlert) {
            for (const pm of pmRes.rows) {
              if (pm.phone) {
                sendOutstockWhatsApp({ phone: pm.phone, message: pmAlert, branchName: effBranchName }).catch(() => { });
              }
            }
          }
        } catch (pmWaErr) {
          console.warn('[Procurement Return Alert WA Warn]:', pmWaErr.message);
        }
      })();

      res.json({
        success: true,
        message: '✅ تم إرسال طلب المرتجع لإدارة المشتريات بنجاح، وتمت تسوية محفظة العميل',
        returnId,
        walletCredited
      });
    } catch (err) {
      console.error('[Create Order Return Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/order-returns', authMiddleware, async (req, res) => {
    try {
      const { branchId, status, search, dateFrom, dateTo, page, pageSize, orderType = 'all' } = req.query || {};
      const user = req.outstockUser;
      const isCosmeticsOfficer =
        req.query.category_scope === 'cosmetics' ||
        req.query.categoryScope === 'cosmetics' ||
        user.permissions?.category_scope === 'cosmetics' ||
        user.category_scope === 'cosmetics' ||
        ['cosmetics_officer', 'outstock_cosmetics_officer', 'procurement_cosmetics'].includes(user.role);

      // فحص صلاحية مسؤول مستحضرات التجميل لعرض المرتجعات
      if (user.role === 'cosmetics_officer' && !user.permissions?.can_access_order_returns && !user.permissions?.can_manage_team) {
        return res.status(403).json({ success: false, error: 'غير مصرح - لم يتم منح صلاحية متابعة المرتجعات لحسابك' });
      }

      let baseWhere = 'WHERE 1=1';
      const baseParams = [];

      if (user.role === 'outstock_branch' || user.role === 'branch') {
        baseParams.push(user.branchId || user.id);
        baseWhere += ` AND r.branch_id = $${baseParams.length}`;
      } else if (branchId && branchId !== 'all') {
        baseParams.push(branchId);
        baseWhere += ` AND r.branch_id = $${baseParams.length}`;
      }

      if (isCosmeticsOfficer) {
        baseWhere += ` AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(r.items) itm
          WHERE (itm->>'itemType') = 'cosmetics'
        )`;
      }

      if (search && String(search).trim()) {
        baseParams.push(`%${String(search).trim()}%`);
        baseWhere += ` AND (r.order_number ILIKE $${baseParams.length} OR r.customer_name ILIKE $${baseParams.length} OR r.customer_phone ILIKE $${baseParams.length})`;
      }

      if (dateFrom) {
        baseParams.push(dateFrom);
        baseWhere += ` AND r.created_at >= $${baseParams.length}::date`;
      }
      if (dateTo) {
        baseParams.push(dateTo);
        baseWhere += ` AND r.created_at <= ($${baseParams.length}::date + INTERVAL '1 day')`;
      }

      // 1) عدادات دقيقة مستقلة عن تبويب الحالة النشط + فصل طلبات العملاء عن عجز الفرع
      const countsRes = await db.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE r.status = 'pending_procurement')::int AS pending_procurement,
          COUNT(*) FILTER (WHERE r.status = 'approved')::int AS approved,
          COUNT(*) FILTER (WHERE r.status = 'rejected')::int AS rejected,
          COUNT(*) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
          COUNT(*) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders,
          COALESCE(SUM(jsonb_array_length(COALESCE(r.items, '[]'::jsonb))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch'), 0)::int AS customer_items,
          COALESCE(SUM(jsonb_array_length(COALESCE(r.items, '[]'::jsonb))) FILTER (WHERE o.order_type = 'branch'), 0)::int AS branch_items,
          COALESCE(SUM(r.total_refund_amount), 0) AS total_refund_sum
        FROM public.outstock_order_returns r
        LEFT JOIN public.outstock_orders o ON r.order_id = o.id
        ${baseWhere}
      `, baseParams);

      const countsRow = countsRes.rows[0] || {
        total: 0,
        pending_procurement: 0,
        approved: 0,
        rejected: 0,
        customer_orders: 0,
        branch_orders: 0,
        customer_items: 0,
        branch_items: 0,
        total_refund_sum: 0
      };

      const params = [...baseParams];
      let statusWhere = '';
      if (status && status !== 'all') {
        params.push(status);
        statusWhere = ` AND r.status = $${params.length}`;
      }
      const cleanOrderType = String(orderType || 'all').toLowerCase();
      if (cleanOrderType === 'branch') {
        statusWhere += ` AND o.order_type = 'branch'`;
      } else if (cleanOrderType === 'customer') {
        statusWhere += ` AND COALESCE(o.order_type, 'customer') <> 'branch'`;
      }

      const limitNum = Math.min(500, Math.max(20, parseInt(pageSize || 200, 10) || 200));
      const pageNum = Math.max(1, parseInt(page || 1, 10) || 1);
      const offsetNum = (pageNum - 1) * limitNum;
      params.push(limitNum, offsetNum);

      const query = `
        SELECT r.*, o.paid_amount as order_paid_amount, o.net_amount as order_net_amount, o.order_type
        FROM public.outstock_order_returns r
        LEFT JOIN public.outstock_orders o ON r.order_id = o.id
        ${baseWhere}
        ${statusWhere}
        ORDER BY r.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;
      const result = await db.query(query, params);

      // ── حجب بيانات العميل الشخصية (الاسم، الهاتف) عن شاشة المشتريات لحماية الخصوصية ──
      const isProcRole = ['procurement_manager', 'procurement_officer', 'cosmetics_officer', 'procurement'].includes(user.role);
      const sanitizedReturns = result.rows.map(row => {
        let processedItems = row.items;
        if (isCosmeticsOfficer && Array.isArray(processedItems)) {
          processedItems = processedItems.filter(it => it.itemType === 'cosmetics');
        }
        return {
          ...row,
          items: processedItems,
          customer_name: isProcRole ? 'عميل الصيدلية (محجوب للخصوصية)' : row.customer_name,
          customer_phone: isProcRole ? '' : row.customer_phone
        };
      });

      res.json({
        success: true,
        returns: sanitizedReturns,
        counts: {
          total: parseInt(countsRow.total || 0, 10),
          pending_procurement: parseInt(countsRow.pending_procurement || 0, 10),
          approved: parseInt(countsRow.approved || 0, 10),
          rejected: parseInt(countsRow.rejected || 0, 10),
          customer_orders: parseInt(countsRow.customer_orders || 0, 10),
          branch_orders: parseInt(countsRow.branch_orders || 0, 10),
          customer_items: parseInt(countsRow.customer_items || 0, 10),
          branch_items: parseInt(countsRow.branch_items || 0, 10),
          total_refund_sum: parseFloat(countsRow.total_refund_sum || 0)
        },
        page: pageNum,
        pageSize: limitNum
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/order-returns/:id/reply', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const isCosmeticsOfficer = user.role === 'cosmetics_officer';
      const isProcOrOwner = user.role === 'owner' ||
        user.role === 'procurement_manager' ||
        user.role === 'procurement_officer' ||
        user.role === 'procurement' ||
        isCosmeticsOfficer;
      if (!isProcOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - اعتماد أو رفض المرتجعات متاح لإدارة المشتريات والمالك فقط' });
      }

      if (isCosmeticsOfficer && !user.permissions?.can_access_order_returns && !user.permissions?.can_manage_team) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية اعتماد المرتجعات' });
      }

      const returnId = req.params.id;
      // تسوية قرار الاعتماد أو الرفض سواء أُرسل عبر decision أو action
      let decision = req.body?.decision;
      if (!decision && req.body?.action) {
        decision = (req.body.action === 'approve' || req.body.action === 'approved') ? 'approved' : 'rejected';
      }
      const { rejectionReason = '' } = req.body || {};

      if (!['approved', 'rejected'].includes(decision)) {
        return res.status(400).json({ success: false, error: 'القرار يجب أن يكون إما اعتماد (approved) أو رفض (rejected)' });
      }

      const retRes = await db.query('SELECT * FROM public.outstock_order_returns WHERE id = $1', [returnId]);
      if (retRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'سجل المرتجع غير موجود' });
      }
      const returnRecord = retRes.rows[0];

      if (returnRecord.status !== 'pending_procurement') {
        return res.status(400).json({ success: false, error: `تم الرد مسبقاً على هذا المرتجع بحالة: ${returnRecord.status}` });
      }

      const responderName = user.fullName || user.username || 'إدارة المشتريات';

      if (decision === 'approved') {
        let walletTxId = returnRecord.wallet_transaction_id || null;
        let walletCredited = returnRecord.wallet_credited || false;
        const downPayment = parseFloat(returnRecord.down_payment_refund || 0);

        // إذا لم تكن المحفظة قد شُحنت بعد وكان هناك عربون
        if (!walletCredited && downPayment > 0 && returnRecord.customer_id) {
          try {
            const custRes = await db.query('SELECT wallet_balance FROM public.outstock_customers WHERE id = $1', [returnRecord.customer_id]);
            if (custRes.rows.length > 0) {
              const prevB = parseFloat(custRes.rows[0].wallet_balance || 0);
              const newB = prevB + downPayment;
              await db.query('UPDATE public.outstock_customers SET wallet_balance = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newB, returnRecord.customer_id]);

              walletTxId = `wtx_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
              await db.query(`
                INSERT INTO public.outstock_customer_wallet_transactions (
                  id, customer_id, order_id, transaction_type, amount, previous_balance, new_balance,
                  notes, created_by_code, created_by_name, branch_id, branch_name,
                  verification_method, payment_method, receipt_number, created_at
                ) VALUES ($1, $2, $3, 'refund_to_wallet', $4, $5, $6, $7, 'SYSTEM', $8, $9, $10, 'employee_code', 'return_settlement', $11, CURRENT_TIMESTAMP)
              `, [
                walletTxId, returnRecord.customer_id, returnRecord.order_id, downPayment, prevB, newB,
                `تسوية عربون مرتجع الطلب #${returnRecord.order_number}`,
                responderName, returnRecord.branch_id, returnRecord.branch_name, `RET-RCP-${Date.now().toString().slice(-6)}`
              ]);

              walletCredited = true;
              broadcastOutstock('outstock:customer_wallet_updated', { customerId: returnRecord.customer_id, newBalance: newB });
            }
          } catch (wErr) {
            console.error('[Return Wallet Auto-Credit Error]:', wErr);
          }
        }

        await db.query(`
          UPDATE public.outstock_order_returns
          SET status = 'approved',
              procurement_replied_at = CURRENT_TIMESTAMP,
              procurement_replied_by = $1,
              wallet_credited = $2,
              wallet_transaction_id = $3,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $4
        `, [responderName, walletCredited, walletTxId, returnId]);

        // 🔄 تسوية رصيد الفرع: خصم الكميات المرتجعة المعتمدة من رصيد الفرع فورياً حتى لا يظل الصنف معلقاً على الفرع
        try {
          const returnItemsArr = Array.isArray(returnRecord.items)
            ? returnRecord.items
            : (typeof returnRecord.items === 'string' ? JSON.parse(returnRecord.items || '[]') : []);

          for (const itm of returnItemsArr) {
            const medName = String(itm.medicationName || itm.name || '').trim();
            const retQty = parseInt(itm.quantity || 1, 10);
            if (medName && retQty > 0) {
              await db.query(`
                UPDATE public.outstock_branch_stock
                SET available_quantity = GREATEST(0, available_quantity - $1),
                    updated_at = CURRENT_TIMESTAMP
                WHERE branch_id = $2 AND LOWER(TRIM(medication_name)) = LOWER(TRIM($3))
              `, [retQty, returnRecord.branch_id, medName]);
            }
          }
        } catch (stockDeductErr) {
          console.error('[Return Approval Stock Deduct Error]:', stockDeductErr);
        }

        if (returnRecord.return_type === 'full') {
          await db.query("UPDATE public.outstock_orders SET order_status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [returnRecord.order_id]);
        }

        // تحديث إجماليات وحالة الطلب والتجميع اليومي
        try {
          await recalculateOrderTotals(db, returnRecord.order_id);
          await updateOrderStatusByItems(db, returnRecord.order_id);
          await syncOrderAndItemsMaterializedState(db, returnRecord.order_id);
          scheduleDailyRollupRefresh(db, [returnRecord.created_at ? new Date(returnRecord.created_at).toISOString().slice(0, 10) : null]);
        } catch (totErr) {
          console.warn('[Return Approval Recalculate Totals Warn]:', totErr.message);
        }

        broadcastOutstock('outstock:order_return_updated', {
          returnId,
          orderId: returnRecord.order_id,
          status: 'approved',
          walletCredited
        });

        broadcastOutstock('outstock:branch_stock_updated', {
          branchId: returnRecord.branch_id
        });

        // 📱 إشعار صيدلية الفرع عبر الواتساب باعتماد المرتجع وتسوية العهدة
        try {
          const branchInfo = await getBranchContactInfo(db, returnRecord.branch_id);
          if (branchInfo?.phone) {
            const dateStr = new Date().toLocaleDateString('ar-EG');
            const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            let returnItemsList = '';
            const itemsArr = Array.isArray(returnRecord.items)
              ? returnRecord.items
              : (typeof returnRecord.items === 'string' ? JSON.parse(returnRecord.items || '[]') : []);
            itemsArr.forEach((it, idx) => {
              const u = it.unitType === 'strip' ? 'شريط' : 'علبة';
              returnItemsList += `  ${idx + 1}. *${it.medicationName || it.name}* (${it.quantity} ${u})\n`;
            });
            const tplCfgRetApp = await getOutstockTemplatesConfigFromDb(db);
            const branchMsg = renderOutstockTemplate('return_approved_to_branch', {
              branch_name: branchInfo.name,
              order_number: returnRecord.order_number,
              customer_name: returnRecord.customer_name || 'عميل نقدي',
              refund_amount: returnRecord.total_refund_amount,
              wallet_line: walletCredited ? `💳 *تسوية العربون:* تم إيداع (${returnRecord.down_payment_refund || 0} ج.م) بمحفظة العميل بنجاح\n` : '',
              responder_name: responderName,
              date: dateStr,
              time: timeStr,
              items_list: returnItemsList || '  • تفاصيل الأصناف مسجلة بالمنظومة\n'
            }, tplCfgRetApp);
            if (branchMsg) {
              await sendOutstockWhatsApp({ phone: branchInfo.phone, message: branchMsg, branchName: branchInfo.name });
            }
          }
        } catch (waRetErr) {
          console.warn('[Branch Return Approval WA Warn]:', waRetErr.message);
        }

        res.json({
          success: true,
          message: `✅ تم اعتماد المرتجع بنجاح وتصحيح العهدة ${walletCredited ? 'وتم تحويل العربون لمحفظة العميل' : ''}`,
          walletCredited
        });
      } else {
        if (!rejectionReason || !String(rejectionReason).trim()) {
          return res.status(400).json({ success: false, error: '⚠️ سبب الرفض إلزامي عند رفض المرتجع' });
        }

        await db.query(`
          UPDATE public.outstock_order_returns
          SET status = 'rejected',
              procurement_replied_at = CURRENT_TIMESTAMP,
              procurement_replied_by = $1,
              procurement_rejection_reason = $2,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $3
        `, [responderName, rejectionReason.trim(), returnId]);

        try {
          const ownerPhonesList = await resolveOwnerWhatsappPhones(db, getSafeHrSettings);
          if (ownerPhonesList.length > 0) {
            const tplCfgRej = await getOutstockTemplatesConfigFromDb(db);
            const ownerMsg = renderOutstockTemplate('return_rejected_to_owner', {
              order_number: returnRecord.order_number,
              branch_name: returnRecord.branch_name,
              refund_amount: returnRecord.total_refund_amount,
              responder_name: responderName,
              rejection_reason: rejectionReason.trim()
            }, tplCfgRej);
            if (ownerMsg) {
              for (const ownerPhone of ownerPhonesList) {
                await sendOutstockWhatsApp({ phone: ownerPhone, message: ownerMsg });
              }
              await db.query('UPDATE public.outstock_order_returns SET whatsapp_owner_notified_at = CURRENT_TIMESTAMP WHERE id = $1', [returnId]);
            }
          }
        } catch (waOwnerErr) {
          console.warn('[Notify Owner Return Rejection WA Warn]:', waOwnerErr.message);
        }

        broadcastOutstock('outstock:order_return_updated', {
          returnId,
          orderId: returnRecord.order_id,
          status: 'rejected',
          rejectionReason: rejectionReason.trim()
        });

        res.json({
          success: true,
          message: 'تم تسجيل رفض المرتجع وإخطار الفرع والمالك بنجاح'
        });
      }
    } catch (err) {
      console.error('[Reply Order Return Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── تحويل نوع الصنف (دواء <-> مستلزمات طبية <-> مستحضر تجميل) ──
  app.post('/api/outstock/medications/:id/convert-type', authMiddleware, async (req, res) => {
    try {
      const medId = req.params.id;
      const { itemType = 'cosmetics' } = req.body || {};
      const targetType = normalizeOutstockItemType(itemType);
      const targetCategory = targetType === 'cosmetics'
        ? 'مستحضرات تجميل'
        : (targetType === 'medical_supplies'
          ? 'المستلزمات الطبية'
          : (targetType === 'paperwork' ? 'الورقيات والمطبوعات' : 'أدوية'));
      const targetDepartment = targetType === 'cosmetics'
        ? 'مستحضرات تجميل'
        : (targetType === 'medical_supplies'
          ? 'مستلزمات طبية'
          : (targetType === 'paperwork' ? 'ورقيات' : 'أدوية'));
      const targetLabel = targetType === 'cosmetics'
        ? 'مستحضر تجميل'
        : (targetType === 'medical_supplies'
          ? 'مستلزمات طبية'
          : (targetType === 'paperwork' ? 'ورقيات' : 'دواء'));

      await db.query(`
        UPDATE public.outstock_medications
        SET item_type = $1, category = $2, department = $3, updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `, [targetType, targetCategory, targetDepartment, medId]);

      res.json({ success: true, message: `تم تحويل الصنف بنجاح إلى ${targetLabel}`, itemType: targetType });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── استرجاع البدائل والمثائل الدوائية التلقائية (AI Drug Eye Alternative Recommender) ──
  app.get('/api/outstock/medications/substitutes', async (req, res) => {
    try {
      const { name, medicationName, medId } = req.query || {};
      const searchName = String(name || medicationName || '').trim();

      if (!searchName && !medId) {
        return res.status(400).json({ success: false, error: 'اسم الصنف أو معرفه مطلوب' });
      }

      let targetMed = null;
      if (medId) {
        const mRes = await db.query('SELECT * FROM public.outstock_medications WHERE id = $1 LIMIT 1', [medId]);
        targetMed = mRes.rows[0];
      }

      if (!targetMed && searchName) {
        // تطبيع اسم الصنف واستخراج الكلمات المفتاحية
        const parenMatch = searchName.match(/\(([^)]+)\)/);
        const enInParens = parenMatch ? parenMatch[1].trim() : '';
        const arWithoutParens = searchName.replace(/\([^)]*\)/g, ' ').trim();
        const noiseRx = /\b(\d+[\s-]*(قرص|أقراص|اقراص|كبسول|كبسولات|شريط|علبة|مل|ملجم|جم|tabs?|caps?|tablets?|capsules?|syrup|susp|f\.c\.|mg|gm|ml))\b/gi;
        const cleanAr = arWithoutParens.replace(noiseRx, ' ').replace(/[0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
        const cleanEn = enInParens.replace(noiseRx, ' ').replace(/[0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

        const mRes = await db.query(
          `SELECT * FROM public.outstock_medications
           WHERE LOWER(trade_name_en) = LOWER($1) OR LOWER(trade_name_ar) = LOWER($1)
              OR invoice_display_name ILIKE $2
              OR (LENGTH($3) >= 3 AND (trade_name_en ILIKE $4 OR trade_name_ar ILIKE $4))
              OR (LENGTH($5) >= 3 AND (trade_name_en ILIKE $6 OR trade_name_ar ILIKE $6))
           ORDER BY CASE 
             WHEN LOWER(trade_name_en) = LOWER($1) OR LOWER(trade_name_ar) = LOWER($1) THEN 1
             WHEN LENGTH($5) >= 3 AND trade_name_en ILIKE $6 THEN 2
             ELSE 3
           END
           LIMIT 1`,
          [
            searchName,
            `%${searchName}%`,
            cleanAr,
            `%${cleanAr.split(' ')[0] || ''}%`,
            cleanEn,
            `%${cleanEn.split(' ')[0] || ''}%`
          ]
        );
        targetMed = mRes.rows[0];
      }

      if (!targetMed && searchName && Array.isArray(SEED_EDA_DRUG_EYE_MEDICATIONS)) {
        const parenMatch = searchName.match(/\(([^)]+)\)/);
        const enInParens = parenMatch ? parenMatch[1].trim().toLowerCase() : '';
        const arWithoutParens = searchName.replace(/\([^)]*\)/g, ' ').trim();
        const cleanAr = arWithoutParens.replace(/[0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
        const cleanEn = enInParens.replace(/[0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

        const seedFound = SEED_EDA_DRUG_EYE_MEDICATIONS.find(s => {
          const sEn = s.trade_name_en.toLowerCase();
          const sAr = s.trade_name_ar;
          return (
            (cleanEn && (sEn.includes(cleanEn) || cleanEn.includes(sEn) || sEn.startsWith(cleanEn.split(' ')[0]))) ||
            (cleanAr && (sAr.includes(cleanAr) || cleanAr.includes(sAr) || sAr.startsWith(cleanAr.split(' ')[0]))) ||
            sEn.includes(searchName.toLowerCase()) ||
            searchName.toLowerCase().includes(sEn) ||
            sAr.includes(searchName) ||
            searchName.includes(sAr) ||
            (s.generic_name && searchName.toLowerCase().includes(s.generic_name.toLowerCase()))
          );
        });
        if (seedFound) {
          targetMed = {
            id: seedFound.eda_reg_no,
            trade_name_en: seedFound.trade_name_en,
            trade_name_ar: seedFound.trade_name_ar,
            generic_name: seedFound.generic_name,
            dosage_form: seedFound.dosage_form,
            public_price: seedFound.public_price,
            pack_size: seedFound.pack_size,
            unit_name: seedFound.unit_name,
            manufacturer: seedFound.manufacturer
          };
        }
      }

      if (!targetMed || !targetMed.generic_name) {
        return res.json({
          success: true,
          medication: targetMed || { trade_name_ar: searchName, trade_name_en: searchName },
          substitutes: [],
          message: 'لم يتم العثور على مادة فعالة مسجلة للصنف لاستخراج المثائل'
        });
      }

      const rawGeneric = targetMed.generic_name.trim();
      const subsRes = await db.query(`
        SELECT id, trade_name_ar, trade_name_en, generic_name, dosage_form, pack_size, unit_name, public_price, unit_price, manufacturer, market_status
        FROM public.outstock_medications
        WHERE LOWER(generic_name) = LOWER($1) AND (id <> $2 OR $2 IS NULL)
        ORDER BY public_price ASC
        LIMIT 12
      `, [rawGeneric, targetMed.id || '']);

      let finalSubstitutes = subsRes.rows.map(s => ({
        ...s,
        public_price: parseFloat(s.public_price || 0),
        unit_price: parseFloat(s.unit_price || 0),
        pack_size: parseInt(s.pack_size || 1, 10),
        isExactGeneric: true
      }));

      if (finalSubstitutes.length < 5 && Array.isArray(SEED_EDA_DRUG_EYE_MEDICATIONS)) {
        const seedSubs = SEED_EDA_DRUG_EYE_MEDICATIONS.filter(s =>
          s.generic_name && s.generic_name.toLowerCase() === rawGeneric.toLowerCase() &&
          s.trade_name_en.toLowerCase() !== (targetMed.trade_name_en || '').toLowerCase()
        ).map(s => ({
          id: s.eda_reg_no,
          trade_name_ar: s.trade_name_ar,
          trade_name_en: s.trade_name_en,
          generic_name: s.generic_name,
          dosage_form: s.dosage_form,
          pack_size: s.pack_size,
          unit_name: s.unit_name,
          public_price: s.public_price,
          unit_price: parseFloat((s.public_price / (s.pack_size || 1)).toFixed(2)),
          manufacturer: s.manufacturer,
          isExactGeneric: true
        }));

        seedSubs.forEach(ss => {
          if (!finalSubstitutes.some(fs => fs.trade_name_en.toLowerCase() === ss.trade_name_en.toLowerCase())) {
            finalSubstitutes.push(ss);
          }
        });
      }

      res.json({
        success: true,
        medication: targetMed,
        genericName: targetMed.generic_name,
        substitutesCount: finalSubstitutes.length,
        substitutes: finalSubstitutes
      });
    } catch (err) {
      console.error('[Get Substitutes Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── بوابة التتبع المباشر لطلب العميل وكود الاستلام الذكي (Customer Order Live Tracking) ──
  app.get('/api/outstock/public/track-order/:orderIdentifier', async (req, res) => {
    try {
      const orderIdent = req.params.orderIdentifier;
      if (!orderIdent) return res.status(400).json({ success: false, error: 'رقم الطلب مطلوب' });

      const ordRes = await db.query(`
        SELECT o.id, o.order_number, o.branch_id, COALESCE(b.name, o.branch_id) as branch_name, b.phone as branch_phone, o.order_status,
               o.delivery_type, o.delivery_target_branch, o.delivery_target_branch_id,
               o.total_amount, o.paid_amount, o.remaining_amount, o.discount_value, o.net_amount,
               o.created_at, o.procurement_replied_at, o.order_category,
               c.full_name as customer_name
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE o.order_number = $1 OR o.id = $1
        LIMIT 1
      `, [orderIdent]);

      if (ordRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود، يرجى التأكد من رقم الطلب' });
      }

      const ord = ordRes.rows[0];

      const itmRes = await db.query(`
        SELECT medication_name, unit_type, quantity, item_status
        FROM public.outstock_order_items
        WHERE order_id = $1 AND COALESCE(pruned_from_bill, false) = false
        ORDER BY id ASC
      `, [ord.id]);

      let progressStage = 1;
      let progressPercentage = 25;
      let statusLabel = 'تم استلام الطلب بالصيدلية';
      let statusColor = '#0284c7';

      if (ord.order_status === 'waiting_procurement' || ord.order_status === 'pending') {
        progressStage = 2;
        progressPercentage = 45;
        statusLabel = 'قيد المتابعة والتوفير لدى إدارة المشتريات';
        statusColor = '#d97706';
      } else if (ord.order_status === 'available_by_procurement' || ord.order_status === 'in_transit') {
        progressStage = 3;
        progressPercentage = 75;
        statusLabel = 'تم توفير الأدوية وهو في طريقه لصيدلية الفرع';
        statusColor = '#059669';
      } else if (ord.order_status === 'ready_for_pickup') {
        progressStage = 4;
        progressPercentage = 90;
        statusLabel = 'الأدوية جاهزة بالصيدلية للاستلام الفوري';
        statusColor = '#10b981';
      } else if (ord.order_status === 'delivered' || ord.order_status === 'completed') {
        progressStage = 5;
        progressPercentage = 100;
        statusLabel = 'تم تسليم الطلب بالكامل للعميل بنجاح';
        statusColor = '#16a34a';
      } else if (ord.order_status === 'cancelled') {
        statusLabel = 'تم إلغاء الطلب';
        statusColor = '#dc2626';
      }

      const pickupBranchId = ord.delivery_target_branch_id || ord.branch_id;
      const bInfo = await getBranchContactInfo(db, pickupBranchId);

      const qrData = `OUTSTOCK-PICKUP|${ord.order_number}|${ord.id}|${ord.remaining_amount}`;
      let qrCodeImage = null;
      try {
        qrCodeImage = await QRCode.toDataURL(qrData, { width: 220, margin: 1 });
      } catch (_) { /* intentional: safe fallback */ }

      res.json({
        success: true,
        order: {
          orderNumber: ord.order_number,
          orderStatus: ord.order_status,
          statusLabel,
          statusColor,
          progressStage,
          progressPercentage,
          orderCategory: ord.order_category,
          customerName: ord.customer_name ? ord.customer_name.split(' ')[0] + ' ***' : 'عميل الصيدلية',
          createdAt: ord.created_at,
          pickupBranchName: bInfo.name || ord.branch_name,
          pickupBranchPhone: bInfo.phone,
          remainingToPay: parseFloat(ord.remaining_amount || 0),
          paidAmount: parseFloat(ord.paid_amount || 0),
          items: itmRes.rows.map(it => ({
            name: it.medication_name,
            quantity: it.quantity,
            unit: it.unit_type === 'strip' ? 'شريط' : 'علبة',
            isAvailable: it.item_status === 'available_by_procurement' || it.item_status === 'delivered'
          })),
          qrCodeImage
        }
      });
    } catch (err) {
      console.error('[Track Order Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── عملاء مستحضرات التجميل ──
  app.get('/api/outstock/cosmetics/customers', authMiddleware, async (req, res) => {
    try {
      const { search, branchId } = req.query || {};
      let query = `
        SELECT DISTINCT c.id, c.customer_code, c.full_name, c.whatsapp_phone, c.address, c.zone,
               b.name as branch_name,
               COUNT(o.id) as total_cosmetics_orders,
               MAX(o.created_at) as last_order_date
        FROM public.outstock_customers c
        JOIN public.outstock_orders o ON c.id = o.customer_id
        JOIN public.outstock_order_items i ON o.id = i.order_id
        LEFT JOIN public.outstock_branches b ON c.primary_branch_id = b.id
        WHERE (i.item_type = 'cosmetics' OR o.order_category = 'cosmetics')
      `;
      const params = [];
      if (branchId && branchId !== 'all') {
        params.push(branchId);
        query += ` AND o.branch_id = $${params.length}`;
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (i.medication_name ILIKE $${params.length} OR c.full_name ILIKE $${params.length} OR c.whatsapp_phone ILIKE $${params.length})`;
      }
      query += ` GROUP BY c.id, b.name ORDER BY last_order_date DESC LIMIT 200`;
      const result = await db.query(query, params);
      res.json({ success: true, customers: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── سجل طلبات العميل لمستحضرات التجميل (سجل قراءة فقط لمسؤول التجميل) ──
  app.get('/api/outstock/cosmetics/customers/:id/orders', authMiddleware, async (req, res) => {
    try {
      const customerId = req.params.id;
      const ordersRes = await db.query(`
        SELECT o.id, o.order_number, o.created_at, o.order_status, o.total_amount, o.net_amount, o.paid_amount,
               b.name as branch_name,
               json_agg(
                 json_build_object(
                   'id', i.id,
                   'medication_name', i.medication_name,
                   'quantity', i.quantity,
                   'unit_price', i.unit_price,
                   'total_price', i.total_price,
                   'item_type', i.item_type,
                   'item_status', i.item_status
                 )
               ) as items
        FROM public.outstock_orders o
        JOIN public.outstock_order_items i ON o.id = i.order_id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        WHERE o.customer_id = $1 AND (i.item_type = 'cosmetics' OR o.order_category = 'cosmetics')
        GROUP BY o.id, b.name
        ORDER BY o.created_at DESC
        LIMIT 100
      `, [customerId]);

      res.json({ success: true, orders: ordersRes.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/cosmetics/send-promo-whatsapp', authMiddleware, async (req, res) => {
    try {
      const { customerIds = [], message = '' } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ success: false, error: 'نص الرسالة الترويجية مطلوب' });
      }
      if (!Array.isArray(customerIds) || customerIds.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى اختيار عميل واحد على الأقل' });
      }

      const custs = await db.query('SELECT whatsapp_phone, full_name FROM public.outstock_customers WHERE id = ANY($1)', [customerIds]);
      let sentCount = 0;
      for (const c of custs.rows) {
        if (c.whatsapp_phone) {
          try {
            const personalizedMsg = message.replace(/{customer_name}/g, c.full_name);
            await sendOutstockWhatsApp({ phone: c.whatsapp_phone, message: personalizedMsg });
            sentCount++;
          } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
        }
      }
      res.json({ success: true, message: `تم إرسال الحملة الترويجية لـ ${sentCount} عميل بنجاح`, sentCount });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });


  // ───────────────────────────────────────────────────────────────────────────
  // ── منظومة مسح وتصفير نظام النواقص وحفظ النسخ الاحتياطية والاستعادة ────────
  // ── (مع الحماية الصارمة لقاعدة بيانات الأدوية المصرية وإعدادات النظام) ───────
  // ───────────────────────────────────────────────────────────────────────────

  // دالة مساعدة للتحقق من كلمة مرور المالك المشرف
  const verifyOwnerSecret = async (callerUser, providedPassword) => {
    if (!providedPassword || String(providedPassword).trim().length === 0) {
      return false;
    }
    const cleanPass = String(providedPassword).trim();
    const stdPass = toStdDigits(cleanPass);

    // 1. فحص كود المالك الأساسي saif
    if (cleanPass === '181013' || stdPass === '181013') {
      return true;
    }

    // 2. فحص كلمة مرور المستخدم الحالي في outstock_users
    if (callerUser?.id || callerUser?.username) {
      try {
        const uRes = await db.query(
          "SELECT password FROM public.outstock_users WHERE (id = $1 OR username = $2) AND is_active = true",
          [callerUser.id || '', callerUser.username || '']
        );
        if (uRes.rows.length > 0) {
          const p = String(uRes.rows[0].password || '').trim();
          if (p && (cleanPass === p || stdPass === toStdDigits(p))) {
            return true;
          }
        }
      } catch (_) { /* intentional: safe fallback */ }
    }

    // 3. فحص مالك النظام out في outstock_users
    try {
      const outRes = await db.query("SELECT password FROM public.outstock_users WHERE username = 'out' AND is_active = true");
      if (outRes.rows.length > 0) {
        const p = String(outRes.rows[0].password || '').trim();
        if (p && (cleanPass === p || stdPass === toStdDigits(p))) {
          return true;
        }
      }
    } catch (_) { /* intentional: safe fallback */ }

    // 4. فحص إعدادات المنظومة الرئيسية وملاك الـ HR
    try {
      const appSettings = await getSafeHrSettings();
      const org = appSettings?.orgSettings || {};
      const storedOwnerPass = String(org.ownerPassword || org.adminPassword || '181013').trim();
      if (cleanPass === storedOwnerPass || stdPass === toStdDigits(storedOwnerPass)) {
        return true;
      }
      if (Array.isArray(org.systemOwners)) {
        const match = org.systemOwners.find(o => {
          const p = String(o?.password || '').trim();
          return p && (cleanPass === p || stdPass === toStdDigits(p));
        });
        if (match) return true;
      }
    } catch (_) { /* intentional: safe fallback */ }

    return false;
  };

  // دالة مساعدة لحساب عدد السجلات بأمان دون إطلاق أخطاء
  const safeCount = async (tableName, whereClause = '') => {
    try {
      const res = await db.query(`SELECT COUNT(*) as cnt FROM public.${tableName} ${whereClause}`);
      return parseInt(res.rows[0]?.cnt || 0, 10);
    } catch (_) {
      return 0;
    }
  };

  // دالة مساعدة لجلب كافة بيانات جدول بأمان
  const safeSelectAll = async (tableName, whereClause = '') => {
    try {
      const res = await db.query(`SELECT * FROM public.${tableName} ${whereClause}`);
      return res.rows || [];
    } catch (_) {
      return [];
    }
  };

  // 1. تقرير القياسات الحية قبل التصفير (Telemetry & Pre-flight Counts)
  app.get('/api/outstock/admin/purge-telemetry', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - خاص بالمالك والمشرف العام فقط' });
      }

      // جلب إحصائيات الجداول المراد تصفيرها
      const [
        ordersCount,
        orderItemsCount,
        complaintsCount,
        receiptsCount,
        receiptItemsCount,
        returnsCount,
        deficienciesCount,
        branchSalesCount,
        branchWithdrawalsCount,
        medicationRequestsCount,
        supplierInvoicesCount,
        supplierInvoiceItemsCount,
        supplierPaymentsCount,
        walletTransactionsCount,
        branchStockLogsCount,
        customersWithOrdersCount
      ] = await Promise.all([
        safeCount('outstock_orders'),
        safeCount('outstock_order_items'),
        safeCount('outstock_order_complaints'),
        safeCount('outstock_order_receipts'),
        safeCount('outstock_order_receipt_items'),
        safeCount('outstock_order_returns'),
        safeCount('outstock_deficiencies'),
        safeCount('outstock_branch_sales'),
        safeCount('outstock_branch_withdrawals'),
        safeCount('outstock_medication_requests'),
        safeCount('outstock_supplier_invoices'),
        safeCount('outstock_supplier_invoice_items'),
        safeCount('outstock_supplier_payments'),
        safeCount('outstock_customer_wallet_transactions'),
        safeCount('outstock_branch_stock'),
        safeCount('outstock_customers', 'WHERE total_orders_count > 0')
      ]);

      // جلب إحصائيات الأصول المحمية والمحصنة تماماً من المسح
      const [
        medicationsCount,
        priceAuditLogsCount,
        settingsCount,
        branchesCount,
        usersCount,
        suppliersCount,
        supplierLimitsCount,
        totalCustomersCount
      ] = await Promise.all([
        safeCount('outstock_medications'),
        safeCount('outstock_price_audit_logs'),
        safeCount('outstock_settings'),
        safeCount('outstock_branches'),
        safeCount('outstock_users'),
        safeCount('outstock_suppliers'),
        safeCount('outstock_supplier_monthly_limits'),
        safeCount('outstock_customers')
      ]);

      res.json({
        success: true,
        telemetry: {
          toWipe: {
            ordersCount,
            orderItemsCount,
            complaintsCount,
            receiptsCount,
            receiptItemsCount,
            returnsCount,
            deficienciesCount,
            branchSalesCount,
            branchWithdrawalsCount,
            medicationRequestsCount,
            supplierInvoicesCount,
            supplierInvoiceItemsCount,
            supplierPaymentsCount,
            walletTransactionsCount,
            branchStockLogsCount,
            customersWithOrdersCount,
            totalPurgeableRecords: (
              ordersCount + orderItemsCount + complaintsCount + receiptsCount +
              receiptItemsCount + returnsCount + deficienciesCount + branchSalesCount +
              branchWithdrawalsCount + medicationRequestsCount + supplierInvoicesCount +
              supplierInvoiceItemsCount + supplierPaymentsCount + walletTransactionsCount
            )
          },
          strictlyPreserved: {
            medicationsCount,
            priceAuditLogsCount,
            settingsCount,
            branchesCount,
            usersCount,
            suppliersCount,
            supplierLimitsCount,
            totalCustomersCount,
            isMedicationsDatabaseProtected: true,
            isHrSystemIsolated: true,
            isSettingsProtected: true
          }
        }
      });
    } catch (err) {
      console.error('[Purge Telemetry Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. تصفير ومسح النظام مع النسخ الاحتياطي الإلزامي المسبق (Full Purge & Zero Reset)
  app.post('/api/outstock/admin/purge-system', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - عملية تصفير ومسح النظام متاحة للمالك والمشرف العام فقط' });
      }

      const {
        confirmationPhrase,
        ownerPassword,
        scope = 'full_operational', // 'full_operational' أو 'orders_only'
        resetCustomerStats = true
      } = req.body || {};

      const EXPECTED_PHRASE = 'تأكيد تصفير نظام النواقص وحفظ النسخة الاحتياطية';
      if (confirmationPhrase !== EXPECTED_PHRASE) {
        return res.status(400).json({
          success: false,
          error: `يرجى كتابة عبارة التأكيد المطابقة تماماً: "${EXPECTED_PHRASE}"`
        });
      }

      // التحقق الصارم من كلمة مرور المالك
      const isPassValid = await verifyOwnerSecret(req.outstockUser, ownerPassword);
      if (!isPassValid) {
        return res.status(403).json({
          success: false,
          error: 'كلمة مرور المالك غير صحيحة، تم رفض طلب التصفير لحماية البيانات'
        });
      }

      // ── المرحلة 1: إنشاء النسخة الاحتياطية الكاملة والمؤرشفة قبل أي تعديل ──
      const backupId = `outstock_bkp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const nowCairo = new Date().toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' });
      const backupName = `نسخة احتياطية لنظام النواقص قبل التصفير (${nowCairo})`;

      // جلب البيانات من كافة الجداول التشغيلية
      const [
        orders,
        orderItems,
        complaints,
        receipts,
        receiptItems,
        returns,
        branchSales,
        branchWithdrawals,
        medicationRequests,
        deficiencies,
        supplierInvoices,
        supplierInvoiceItems,
        supplierPayments,
        walletTransactions,
        customersSnapshot
      ] = await Promise.all([
        safeSelectAll('outstock_orders'),
        safeSelectAll('outstock_order_items'),
        safeSelectAll('outstock_order_complaints'),
        safeSelectAll('outstock_order_receipts'),
        safeSelectAll('outstock_order_receipt_items'),
        safeSelectAll('outstock_order_returns'),
        safeSelectAll('outstock_branch_sales'),
        safeSelectAll('outstock_branch_withdrawals'),
        safeSelectAll('outstock_medication_requests'),
        safeSelectAll('outstock_deficiencies'),
        safeSelectAll('outstock_supplier_invoices'),
        safeSelectAll('outstock_supplier_invoice_items'),
        safeSelectAll('outstock_supplier_payments'),
        safeSelectAll('outstock_customer_wallet_transactions'),
        db.query('SELECT id, customer_code, full_name, whatsapp_phone, total_orders_count, wallet_balance FROM public.outstock_customers').then(r => r.rows).catch(() => [])
      ]);

      const rowCounts = {
        orders: orders.length,
        orderItems: orderItems.length,
        complaints: complaints.length,
        receipts: receipts.length,
        receiptItems: receiptItems.length,
        returns: returns.length,
        branchSales: branchSales.length,
        branchWithdrawals: branchWithdrawals.length,
        medicationRequests: medicationRequests.length,
        deficiencies: deficiencies.length,
        supplierInvoices: supplierInvoices.length,
        supplierInvoiceItems: supplierInvoiceItems.length,
        supplierPayments: supplierPayments.length,
        walletTransactions: walletTransactions.length,
        customersSnapshot: customersSnapshot.length
      };

      const totalRecords = Object.values(rowCounts).reduce((a, b) => a + b, 0);

      const backupPayload = {
        version: '1.0',
        system: 'Pharmacy OutStock System',
        backupId,
        backupName,
        createdAt: new Date().toISOString(),
        createdBy: req.outstockUser.fullName || req.outstockUser.username || 'المالك والمشرف العام',
        scope,
        resetCustomerStats,
        rowCounts,
        tables: {
          outstock_orders: orders,
          outstock_order_items: orderItems,
          outstock_order_complaints: complaints,
          outstock_order_receipts: receipts,
          outstock_order_receipt_items: receiptItems,
          outstock_order_returns: returns,
          outstock_branch_sales: branchSales,
          outstock_branch_withdrawals: branchWithdrawals,
          outstock_medication_requests: medicationRequests,
          outstock_deficiencies: deficiencies,
          outstock_supplier_invoices: supplierInvoices,
          outstock_supplier_invoice_items: supplierInvoiceItems,
          outstock_supplier_payments: supplierPayments,
          outstock_customer_wallet_transactions: walletTransactions,
          outstock_customers_snapshot: customersSnapshot
        }
      };

      // حفظ النسخة في ملف محلي على الخادم لضمان عدم ضياعها
      const backupDir = path.resolve(process.cwd(), 'backups', 'outstock');
      try {
        fs.mkdirSync(backupDir, { recursive: true });
      } catch (_) { /* intentional: safe fallback */ }
      const backupFilePath = path.join(backupDir, `${backupId}.json`);
      const backupJsonStr = JSON.stringify(backupPayload);
      fs.writeFileSync(backupFilePath, backupJsonStr, 'utf8');
      const fileSizeBytes = Buffer.byteLength(backupJsonStr, 'utf8');

      // تسجيل النسخة في جدول أرشيف النسخ الاحتياطية بقاعدة البيانات
      await db.query(`
        INSERT INTO public.outstock_backup_archives (
          id, backup_name, backup_scope, created_at, created_by, total_records, file_path, file_size_bytes, row_counts_json, backup_data
        ) VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4, $5, $6, $7, $8, $9)
      `, [
        backupId,
        backupName,
        scope,
        req.outstockUser.fullName || req.outstockUser.username || 'المالك والمشرف العام',
        totalRecords,
        backupFilePath,
        fileSizeBytes,
        JSON.stringify(rowCounts),
        backupPayload
      ]);

      // ── المرحلة 2: تنفيذ المسح والتصفير داخل معاملة ذرية مؤمنة (Atomic Transaction) ──
      const client = await db.connect();
      let wipedCounts = {};
      try {
        await client.query('BEGIN');

        // حذف السجلات المرتبطة بالطلبات بالترتيب لتجنب أي قيود Foreign Keys
        await client.query('DELETE FROM public.outstock_order_complaints');
        try { await client.query('DELETE FROM public.outstock_order_returns'); } catch (_) { /* intentional: table may not exist */ }
        await client.query('DELETE FROM public.outstock_branch_sales');
        try { await client.query('DELETE FROM public.outstock_medication_requests'); } catch (_) { /* intentional: table may not exist */ }
        await client.query('DELETE FROM public.outstock_deficiencies');
        await client.query('DELETE FROM public.outstock_order_items');
        await client.query('DELETE FROM public.outstock_orders');

        // إذا كان التصفير شاملاً لدورة العمل التشغيلية بالكامل (تشمل الموردين واستلاماتهم ومسحوبات الفروع)
        if (scope === 'full_operational') {
          try { await client.query('DELETE FROM public.outstock_order_receipt_items'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_order_receipts'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_branch_withdrawals'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_supplier_invoice_items'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_supplier_invoices'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_supplier_payments'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_customer_wallet_transactions'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_branch_stock'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_pharmafly_branch_stock'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_pharmafly_sync_logs'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_isupply_market_feeds'); } catch (_) { /* intentional: table may not exist */ }
        }

        // تصفير عداد طلبات العملاء مع الحفاظ الكامل على بيانات العملاء وأرقام هواتفهم
        if (resetCustomerStats) {
          await client.query('UPDATE public.outstock_customers SET total_orders_count = 0');
        }

        // ⚠️ التحقق الصارم والحتمي من سلامة قاعدة بيانات الأدوية والأسعار:
        // لا يتم مسح أي صنف في outstock_medications إطلاقاً
        const verifyMeds = await client.query('SELECT COUNT(*) as cnt FROM public.outstock_medications');
        const intactMedsCount = parseInt(verifyMeds.rows[0]?.cnt || 0, 10);

        await client.query('COMMIT');
        wipedCounts = rowCounts;
        console.log(`🧹 [OutStock Purge Success]: تم التصفير بنجاح، وكتالوج الأدوية سليم بنسبة 100% ويحتوي على ${intactMedsCount} صنفاً.`);
      } catch (transErr) {
        await client.query('ROLLBACK');
        throw transErr;
      } finally {
        client.release();
      }

      // بث إشعار التصفير لجميع الأجهزة النشطة
      broadcastOutstock('outstock:system_purged', {
        backupId,
        timestamp: new Date().toISOString(),
        scope,
        totalRecords
      });
      broadcastOutstock('outstock:orders_purged', { timestamp: new Date().toISOString() });

      res.json({
        success: true,
        message: '✅ تم مسح وتصفير بيانات نظام النواقص بنجاح تام بعد حفظ النسخة الاحتياطية المؤرشفة',
        backupId,
        backupName,
        totalRecordsBackedUp: totalRecords,
        wipedCounts,
        safetyNotice: '🛡️ قاعدة بيانات الأدوية المصرية (EDA / Drug Eye) وكتالوج مستحضرات التجميل وإعدادات الصيدلية وهوية الفروع محفوظة ومحمية بنسبة 100%.'
      });
    } catch (err) {
      console.error('[Purge System Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // مسار التوافق القديم لمسح الطلبات
  app.post('/api/outstock/admin/purge-orders', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - عملية تصفير الطلبات متاحة للمالك والمشرف العام فقط' });
      }

      const { confirmationPhrase } = req.body || {};
      if (confirmationPhrase !== 'تأكيد تصفير كافة الطلبات') {
        return res.status(400).json({ success: false, error: 'يرجى كتابة عبارة التأكيد المطابقة تماماً: "تأكيد تصفير كافة الطلبات"' });
      }

      await db.query('DELETE FROM public.outstock_order_complaints');
      await db.query('DELETE FROM public.outstock_order_receipts');
      await db.query('DELETE FROM public.outstock_branch_sales');
      await db.query('DELETE FROM public.outstock_deficiencies');
      await db.query('DELETE FROM public.outstock_order_items');
      await db.query('DELETE FROM public.outstock_orders');
      await db.query('UPDATE public.outstock_customers SET total_orders_count = 0');

      broadcastOutstock('outstock:orders_purged', { timestamp: new Date().toISOString() });
      res.json({ success: true, message: '✅ تم مسح وتصفير كافة طلبات النظام بنجاح مع الحفاظ التام على سجل العملاء ومحافظهم وكتالوج الأدوية' });
    } catch (err) {
      console.error('[Purge Orders Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. استرجاع قائمة النسخ الاحتياطية المؤرشفة
  app.get('/api/outstock/admin/backups', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - خاص بالمالك والمشرف العام فقط' });
      }

      const result = await db.query(`
        SELECT id, backup_name, backup_scope, created_at, created_by, total_records, file_path, file_size_bytes, row_counts_json
        FROM public.outstock_backup_archives
        ORDER BY created_at DESC
        LIMIT 50
      `);

      res.json({
        success: true,
        backups: result.rows.map(r => ({
          ...r,
          total_records: parseInt(r.total_records || 0, 10),
          file_size_bytes: parseInt(r.file_size_bytes || 0, 10),
          formattedSize: (parseInt(r.file_size_bytes || 0, 10) / 1024).toFixed(1) + ' KB'
        }))
      });
    } catch (err) {
      console.error('[Get Backups Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. تحميل ملف النسخة الاحتياطية بصيغة JSON
  app.get('/api/outstock/admin/backups/:id/download', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - خاص بالمالك والمشرف العام فقط' });
      }

      const backupId = req.params.id;
      const result = await db.query('SELECT * FROM public.outstock_backup_archives WHERE id = $1', [backupId]);
      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'ملف النسخة الاحتياطية غير موجود' });
      }

      const record = result.rows[0];
      let backupPayload = record.backup_data;

      // إذا لم يكن مخزناً بالكامل في الـ DB نحاول قراءته من القرص
      if (!backupPayload && record.file_path && fs.existsSync(record.file_path)) {
        try {
          const raw = fs.readFileSync(record.file_path, 'utf8');
          backupPayload = JSON.parse(raw);
        } catch (_) { /* intentional: safe fallback */ }
      }

      if (!backupPayload) {
        return res.status(404).json({ success: false, error: 'محتوى النسخة الاحتياطية غير متاح للتنزيل' });
      }

      const fileName = `${backupId}.json`;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(JSON.stringify(backupPayload, null, 2));
    } catch (err) {
      console.error('[Download Backup Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. استعادة النسخة الاحتياطية (Rollback / Restore Backup)
  app.post('/api/outstock/admin/backups/:id/restore', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح - خاص بالمالك والمشرف العام فقط' });
      }

      const backupId = req.params.id;
      const { confirmationPhrase, ownerPassword } = req.body || {};

      if (confirmationPhrase !== 'تأكيد استعادة النسخة الاحتياطية') {
        return res.status(400).json({
          success: false,
          error: 'يرجى كتابة عبارة التأكيد المطابقة تماماً: "تأكيد استعادة النسخة الاحتياطية"'
        });
      }

      const isPassValid = await verifyOwnerSecret(req.outstockUser, ownerPassword);
      if (!isPassValid) {
        return res.status(403).json({ success: false, error: 'كلمة مرور المالك غير صحيحة، تم رفض الاستعادة' });
      }

      const result = await db.query('SELECT * FROM public.outstock_backup_archives WHERE id = $1', [backupId]);
      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'النسخة الاحتياطية المحددة غير موجودة' });
      }

      const record = result.rows[0];
      let backupPayload = record.backup_data;
      if (!backupPayload && record.file_path && fs.existsSync(record.file_path)) {
        try {
          const raw = fs.readFileSync(record.file_path, 'utf8');
          backupPayload = JSON.parse(raw);
        } catch (_) { /* intentional: safe fallback */ }
      }

      if (!backupPayload || !backupPayload.tables) {
        return res.status(400).json({ success: false, error: 'بيانات النسخة الاحتياطية غير صالحة أو تالفة' });
      }

      const tables = backupPayload.tables;
      const restoreScope = record.backup_scope || backupPayload.scope || 'full_operational';
      const client = await db.connect();

      try {
        await client.query('BEGIN');

        // حذف السجلات الحالية تمهيداً للاستعادة النظيفة حسب النطاق
        await client.query('DELETE FROM public.outstock_order_complaints');
        try { await client.query('DELETE FROM public.outstock_order_returns'); } catch (_) { /* intentional: table may not exist */ }
        await client.query('DELETE FROM public.outstock_branch_sales');
        try { await client.query('DELETE FROM public.outstock_medication_requests'); } catch (_) { /* intentional: table may not exist */ }
        await client.query('DELETE FROM public.outstock_deficiencies');
        await client.query('DELETE FROM public.outstock_order_items');
        await client.query('DELETE FROM public.outstock_orders');

        if (restoreScope === 'full_operational' || Array.isArray(tables.outstock_order_receipts)) {
          try { await client.query('DELETE FROM public.outstock_order_receipt_items'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_order_receipts'); } catch (_) { /* intentional: table may not exist */ }
        }
        if (restoreScope === 'full_operational' || Array.isArray(tables.outstock_branch_withdrawals)) {
          try { await client.query('DELETE FROM public.outstock_branch_withdrawals'); } catch (_) { /* intentional: table may not exist */ }
        }
        if (restoreScope === 'full_operational') {
          try { await client.query('DELETE FROM public.outstock_supplier_invoice_items'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_supplier_invoices'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_supplier_payments'); } catch (_) { /* intentional: table may not exist */ }
          try { await client.query('DELETE FROM public.outstock_customer_wallet_transactions'); } catch (_) { /* intentional: table may not exist */ }
        }

        // استعادة الطلبات (Orders) بكامل الأعمدة الحديثة
        if (Array.isArray(tables.outstock_orders) && tables.outstock_orders.length > 0) {
          for (const o of tables.outstock_orders) {
            await client.query(`
              INSERT INTO public.outstock_orders (
                id, order_number, branch_id, customer_id, total_amount, paid_amount, remaining_amount,
                discount_type, discount_value, net_amount, order_status, expected_pickup_date,
                expected_pickup_time, responsible_pharmacist, customer_notes, barcode_data,
                delivery_type, delivery_target_branch, delivery_target_branch_id, order_category,
                order_receiver_code, order_receiver_name, delivered_by_code, delivered_by_name,
                payment_splits, order_type, branch_request_reason, sent_to_procurement_at,
                procurement_replied_at, procurement_replied_by, has_complaint, complaint_notes,
                delivered_at, whatsapp_notified_at, created_at, updated_at
              ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                $17, $18, $19, $20, $21, $22, $23, $24, $25::jsonb, $26, $27, $28, $29, $30,
                $31, $32, $33, $34, $35, $36
              )
              ON CONFLICT (id) DO NOTHING
            `, [
              o.id, o.order_number, o.branch_id, o.customer_id || null, o.total_amount || 0, o.paid_amount || 0, o.remaining_amount || 0,
              o.discount_type || 'none', o.discount_value || 0, o.net_amount || 0, o.order_status || 'pending_procurement',
              o.expected_pickup_date || null, o.expected_pickup_time || null, o.responsible_pharmacist || null,
              o.customer_notes || null, o.barcode_data || null, o.delivery_type || 'branch_pickup',
              o.delivery_target_branch || null, o.delivery_target_branch_id || null, o.order_category || 'medication',
              o.order_receiver_code || null, o.order_receiver_name || null, o.delivered_by_code || null, o.delivered_by_name || null,
              o.payment_splits ? JSON.stringify(o.payment_splits) : null, o.order_type || 'customer', o.branch_request_reason || null,
              o.sent_to_procurement_at || o.created_at, o.procurement_replied_at || null, o.procurement_replied_by || null,
              Boolean(o.has_complaint), o.complaint_notes || null,
              o.delivered_at || null, o.whatsapp_notified_at || null, o.created_at, o.updated_at || o.created_at
            ]);
          }
        }

        // استعادة بنود الطلبات (Order Items)
        if (Array.isArray(tables.outstock_order_items) && tables.outstock_order_items.length > 0) {
          for (const item of tables.outstock_order_items) {
            await client.query(`
              INSERT INTO public.outstock_order_items (
                id, order_id, medication_name, unit_type, quantity, original_quantity, procurement_modified_qty,
                unit_price, total_price, item_status, item_type, procurement_notes,
                pruned_from_bill, pruned_at, sent_to_procurement_at, procurement_replied_at, procurement_replied_by,
                delivered_at, delivered_by, created_at, updated_at
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
              ON CONFLICT (id) DO NOTHING
            `, [
              item.id, item.order_id, item.medication_name, item.unit_type || 'pack', item.quantity || 1,
              item.original_quantity ?? null, Boolean(item.procurement_modified_qty),
              item.unit_price || 0, item.total_price || 0, item.item_status || 'pending', item.item_type || 'medication',
              item.procurement_notes || null, Boolean(item.pruned_from_bill), item.pruned_at || null,
              item.sent_to_procurement_at || item.created_at, item.procurement_replied_at || null, item.procurement_replied_by || null,
              item.delivered_at || null, item.delivered_by || null, item.created_at, item.updated_at || item.created_at
            ]);
          }
        }

        // استعادة النواقص (Deficiencies)
        if (Array.isArray(tables.outstock_deficiencies) && tables.outstock_deficiencies.length > 0) {
          for (const d of tables.outstock_deficiencies) {
            await client.query(`
              INSERT INTO public.outstock_deficiencies (
                id, branch_id, customer_id, original_order_id, original_item_id, medication_name, unit_type,
                requested_quantity, item_type, barcode, notes, source, status, restocked_at, created_at, updated_at
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
              ON CONFLICT (id) DO NOTHING
            `, [
              d.id, d.branch_id, d.customer_id || null, d.original_order_id || null, d.original_item_id || null,
              d.medication_name, d.unit_type || 'pack', d.requested_quantity || 1, d.item_type || 'medication',
              d.barcode || null, d.notes || null, d.source || null, d.status || 'market_shortage',
              d.restocked_at || null, d.created_at, d.updated_at || d.created_at
            ]);
          }
        }

        // استعادة فواتير وبنود وسدادات الموردين قبل استلامات الطلبات والخصومات المرتبطة بها
        if (Array.isArray(tables.outstock_supplier_invoices) && tables.outstock_supplier_invoices.length > 0) {
          for (const inv of tables.outstock_supplier_invoices) {
            try {
              await client.query(`
                INSERT INTO public.outstock_supplier_invoices (
                  id, invoice_number, supplier_id, invoice_date, due_date, subtotal_amount, discount_amount,
                  tax_amount, net_total_amount, paid_amount, remaining_amount, payment_status, payment_terms,
                  entry_mode, drive_file_id, drive_file_url, drive_file_name, recorded_by, notes, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
                ON CONFLICT (id) DO NOTHING
              `, [
                inv.id, inv.invoice_number, inv.supplier_id, inv.invoice_date, inv.due_date || null,
                inv.subtotal_amount || 0, inv.discount_amount || 0, inv.tax_amount || 0, inv.net_total_amount || 0,
                inv.paid_amount || 0, inv.remaining_amount || 0, inv.payment_status || 'unpaid', inv.payment_terms || null,
                inv.entry_mode || 'manual', inv.drive_file_id || null, inv.drive_file_url || null, inv.drive_file_name || null,
                inv.recorded_by || null, inv.notes || null, inv.created_at, inv.updated_at || inv.created_at
              ]);
            } catch (e) { console.warn('[Restore Supplier Invoice Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_supplier_invoice_items) && tables.outstock_supplier_invoice_items.length > 0) {
          for (const itm of tables.outstock_supplier_invoice_items) {
            try {
              await client.query(`
                INSERT INTO public.outstock_supplier_invoice_items (
                  id, invoice_id, medication_name, quantity, unit_price, discount_percent, total_price,
                  public_price, expiry_date, batch_number, created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                ON CONFLICT (id) DO NOTHING
              `, [
                itm.id, itm.invoice_id, itm.medication_name, itm.quantity || 1, itm.unit_price || 0,
                itm.discount_percent || 0, itm.total_price || 0, itm.public_price ?? null,
                itm.expiry_date || null, itm.batch_number || null, itm.created_at
              ]);
            } catch (e) { console.warn('[Restore Supplier Invoice Item Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_supplier_payments) && tables.outstock_supplier_payments.length > 0) {
          for (const p of tables.outstock_supplier_payments) {
            try {
              await client.query(`
                INSERT INTO public.outstock_supplier_payments (
                  id, supplier_id, invoice_id, payment_amount, payment_date, payment_method, reference_number, paid_by, notes, created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (id) DO NOTHING
              `, [
                p.id, p.supplier_id, p.invoice_id || null, p.payment_amount || 0, p.payment_date,
                p.payment_method || 'cash', p.reference_number || null, p.paid_by || null, p.notes || null, p.created_at
              ]);
            } catch (e) { console.warn('[Restore Supplier Payment Warn]:', e.message); }
          }
        }

        // استعادة إيصالات استلام الطلبيات وبنودها بالأعمدة الحقيقية
        if (Array.isArray(tables.outstock_order_receipts) && tables.outstock_order_receipts.length > 0) {
          for (const r of tables.outstock_order_receipts) {
            try {
              await client.query(`
                INSERT INTO public.outstock_order_receipts (
                  id, supplier_id, invoice_number, receipt_date, receiving_employee_code,
                  receiving_employee_name, items_count, total_quantity, notes, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                ON CONFLICT (id) DO NOTHING
              `, [
                r.id, r.supplier_id, r.invoice_number || r.receipt_number || 'REC', r.receipt_date || (r.created_at ? String(r.created_at).slice(0, 10) : new Date().toISOString().slice(0, 10)),
                r.receiving_employee_code || 'SYSTEM', r.receiving_employee_name || 'مسؤول المشتريات',
                r.items_count || 0, r.total_quantity || 0, r.notes || null, r.created_at, r.updated_at || r.created_at
              ]);
            } catch (e) { console.warn('[Restore Order Receipt Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_order_receipt_items) && tables.outstock_order_receipt_items.length > 0) {
          for (const ri of tables.outstock_order_receipt_items) {
            try {
              await client.query(`
                INSERT INTO public.outstock_order_receipt_items (
                  id, order_receipt_id, medication_id, medication_name, trade_name_en, barcode,
                  unit_name, quantity_received, public_price, batch_number, expiry_date, notes, created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                ON CONFLICT (id) DO NOTHING
              `, [
                ri.id, ri.order_receipt_id, ri.medication_id || null, ri.medication_name, ri.trade_name_en || null,
                ri.barcode || null, ri.unit_name || 'علبة', ri.quantity_received || 1, ri.public_price ?? null,
                ri.batch_number || null, ri.expiry_date || null, ri.notes || null, ri.created_at
              ]);
            } catch (e) { console.warn('[Restore Order Receipt Item Warn]:', e.message); }
          }
        }

        // استعادة مبيعات الفروع بالأعمدة الحقيقية
        if (Array.isArray(tables.outstock_branch_sales) && tables.outstock_branch_sales.length > 0) {
          for (const s of tables.outstock_branch_sales) {
            try {
              await client.query(`
                INSERT INTO public.outstock_branch_sales (
                  id, branch_id, order_id, customer_name, customer_phone, total_order_amount,
                  advance_deposit, remaining_collected, net_collected_now, payment_method,
                  payment_splits, collected_by, collected_by_code, receipt_number, notes, created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16)
                ON CONFLICT (id) DO NOTHING
              `, [
                s.id, s.branch_id, s.order_id, s.customer_name || null, s.customer_phone || null,
                s.total_order_amount || 0, s.advance_deposit || 0, s.remaining_collected || 0,
                s.net_collected_now || 0, s.payment_method || 'cash',
                s.payment_splits ? JSON.stringify(s.payment_splits) : null,
                s.collected_by || null, s.collected_by_code || null, s.receipt_number || null, s.notes || null, s.created_at
              ]);
            } catch (e) { console.warn('[Restore Branch Sale Warn]:', e.message); }
          }
        }

        // استعادة الشكاوى، المرتجعات، مسحوبات الفروع، الاستعلامات، ومحفظة العملاء
        if (Array.isArray(tables.outstock_order_complaints) && tables.outstock_order_complaints.length > 0) {
          for (const c of tables.outstock_order_complaints) {
            try {
              await client.query(`
                INSERT INTO public.outstock_order_complaints (
                  id, order_id, order_number, branch_id, branch_name, complaint_type, pharmacist_name,
                  notes, order_created_at, procurement_replied_at, procurement_reply, procurement_responder_name,
                  owner_reply, owner_replied_at, owner_responder_name, order_type, messages_thread,
                  item_id, medication_name, selected_items, status, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, $19, $20::jsonb, $21, $22, $23)
                ON CONFLICT (id) DO NOTHING
              `, [
                c.id, c.order_id, c.order_number || null, c.branch_id, c.branch_name || null, c.complaint_type || 'delayed_response',
                c.pharmacist_name || null, c.notes || null, c.order_created_at || null, c.procurement_replied_at || null,
                c.procurement_reply || null, c.procurement_responder_name || null, c.owner_reply || null,
                c.owner_replied_at || null, c.owner_responder_name || null, c.order_type || 'customer',
                c.messages_thread ? JSON.stringify(c.messages_thread) : '[]',
                c.item_id || null, c.medication_name || null, c.selected_items ? JSON.stringify(c.selected_items) : null,
                c.status || 'pending', c.created_at, c.updated_at || c.created_at
              ]);
            } catch (e) { console.warn('[Restore Complaint Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_order_returns) && tables.outstock_order_returns.length > 0) {
          for (const ret of tables.outstock_order_returns) {
            try {
              await client.query(`
                INSERT INTO public.outstock_order_returns (
                  id, order_id, order_number, branch_id, branch_name, customer_id, customer_name, customer_phone,
                  return_type, items, total_refund_amount, down_payment_refund, general_return_reason,
                  status, created_by_code, created_by_name, procurement_reply, replied_by, replied_at, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
                ON CONFLICT (id) DO NOTHING
              `, [
                ret.id, ret.order_id, ret.order_number || null, ret.branch_id, ret.branch_name || null,
                ret.customer_id || null, ret.customer_name || null, ret.customer_phone || null,
                ret.return_type || 'partial', JSON.stringify(ret.items || []), ret.total_refund_amount || 0,
                ret.down_payment_refund || 0, ret.general_return_reason || null, ret.status || 'pending_procurement',
                ret.created_by_code || null, ret.created_by_name || null, ret.procurement_reply || null,
                ret.replied_by || null, ret.replied_at || null, ret.created_at, ret.updated_at || ret.created_at
              ]);
            } catch (e) { console.warn('[Restore Return Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_branch_withdrawals) && tables.outstock_branch_withdrawals.length > 0) {
          for (const w of tables.outstock_branch_withdrawals) {
            try {
              await client.query(`
                INSERT INTO public.outstock_branch_withdrawals (
                  id, branch_id, supplier_id, invoice_id, month_period, withdrawal_date, amount,
                  invoices_count, items_count, recorded_by, notes, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                ON CONFLICT (id) DO NOTHING
              `, [
                w.id, w.branch_id, w.supplier_id || null, w.invoice_id || null, w.month_period,
                w.withdrawal_date, w.amount || 0, w.invoices_count || 1, w.items_count || 1,
                w.recorded_by || null, w.notes || null, w.created_at, w.updated_at || w.created_at
              ]);
            } catch (e) { console.warn('[Restore Branch Withdrawal Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_medication_requests) && tables.outstock_medication_requests.length > 0) {
          for (const mr of tables.outstock_medication_requests) {
            try {
              await client.query(`
                INSERT INTO public.outstock_medication_requests (
                  id, branch_id, request_type, medication_name, medication_id, requested_data,
                  pharmacist_notes, submitted_by, status, procurement_reply, replied_by, replied_at,
                  item_type, employee_code, employee_name, is_read_by_branch, created_at, updated_at
                ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18)
                ON CONFLICT (id) DO NOTHING
              `, [
                mr.id, mr.branch_id, mr.request_type, mr.medication_name, mr.medication_id || null,
                mr.requested_data ? JSON.stringify(mr.requested_data) : null, mr.pharmacist_notes || null,
                mr.submitted_by || 'صيدلي', mr.status || 'pending',
                mr.procurement_reply ? JSON.stringify(mr.procurement_reply) : null,
                mr.replied_by || null, mr.replied_at || null, mr.item_type || 'medication',
                mr.employee_code || null, mr.employee_name || null, Boolean(mr.is_read_by_branch),
                mr.created_at, mr.updated_at || mr.created_at
              ]);
            } catch (e) { console.warn('[Restore Med Request Warn]:', e.message); }
          }
        }

        if (Array.isArray(tables.outstock_customer_wallet_transactions) && tables.outstock_customer_wallet_transactions.length > 0) {
          for (const wt of tables.outstock_customer_wallet_transactions) {
            try {
              await client.query(`
                INSERT INTO public.outstock_customer_wallet_transactions (
                  id, customer_id, transaction_type, amount, balance_before, balance_after,
                  branch_id, branch_name, employee_code, employee_name, notes, created_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                ON CONFLICT (id) DO NOTHING
              `, [
                wt.id, wt.customer_id, wt.transaction_type || 'deposit', wt.amount || 0,
                wt.balance_before || 0, wt.balance_after || 0, wt.branch_id || null, wt.branch_name || null,
                wt.employee_code || 'SYSTEM', wt.employee_name || null, wt.notes || null, wt.created_at
              ]);
            } catch (e) { console.warn('[Restore Wallet Tx Warn]:', e.message); }
          }
        }

        // استعادة إحصائيات العملاء إن وجدت في اللقطة
        if (Array.isArray(tables.outstock_customers_snapshot) && tables.outstock_customers_snapshot.length > 0) {
          for (const c of tables.outstock_customers_snapshot) {
            try {
              await client.query(`
                UPDATE public.outstock_customers
                SET total_orders_count = $1, wallet_balance = COALESCE($2, wallet_balance)
                WHERE id = $3
              `, [c.total_orders_count || 0, c.wallet_balance || 0, c.id]);
            } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
          }
        }

        await client.query('COMMIT');
      } catch (restErr) {
        await client.query('ROLLBACK');
        throw restErr;
      } finally {
        client.release();
      }

      broadcastOutstock('outstock:orders_updated', { timestamp: new Date().toISOString() });
      res.json({
        success: true,
        message: '✅ تم استعادة النسخة الاحتياطية بنجاح وعودة كافة البيانات كما كانت'
      });
    } catch (err) {
      console.error('[Restore Backup Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تسجيل إرسال رسالة واتساب
  app.post('/api/outstock/orders/:id/whatsapp', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      await db.query('UPDATE public.outstock_orders SET whatsapp_notified_at = CURRENT_TIMESTAMP WHERE id = $1', [orderId]);
      res.json({ success: true, message: 'تم تسجيل إرسال الواتساب بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 5.1 بوابة إرسال رسائل الواتساب المباشرة للفرع مع عزل الجلسات ──
  app.post(['/api/outstock/whatsapp/send', '/api/whatsapp/send'], authMiddleware, async (req, res) => {
    try {
      const { phone, message, branchId, orderId, requestId, imageUrl, images } = req.body || {};
      if (!phone || !message) {
        return res.status(400).json({ success: false, error: 'رقم الهاتف ونص الرسالة مطلوبان' });
      }

      const targetBranchId = branchId || req.user?.branchId || req.user?.branch_id || req.user?.assignedBranchId;
      const sId = resolveCanonicalBranchSessionId(targetBranchId);

      const sent = await dispatchSingleWhatsApp({
        phone,
        message,
        imageUrl,
        images,
        branchId: targetBranchId,
        preferredSessionId: sId,
        strictSession: false
      });

      if (sent) {
        if (orderId) {
          await db.query('UPDATE public.outstock_orders SET whatsapp_notified_at = CURRENT_TIMESTAMP WHERE id = $1', [orderId]).catch(() => {});
        }
        if (requestId) {
          await db.query('UPDATE public.outstock_medication_requests SET whatsapp_notified_at = CURRENT_TIMESTAMP WHERE id = $1', [requestId]).catch(() => {});
        }
        return res.json({
          success: true,
          message: 'تم إرسال رسالة الواتساب بنجاح عبر خادم الفرع المعتمد',
          sessionId: sId
        });
      } else {
        return res.status(502).json({
          success: false,
          error: 'تعذر تسليم الرسالة عبر خادم الواتساب، يرجى التأكد من تشغيل جلسة الفرع'
        });
      }
    } catch (err) {
      console.error('[OutStock WhatsApp API Error]:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 5.2 استعلام حالة اتصال جلسة واتساب الفرع المخصصة ──
  app.get(['/api/outstock/whatsapp/status', '/api/whatsapp/status'], authMiddleware, async (req, res) => {
    try {
      const targetBranchId = req.query.branchId || req.user?.branchId || req.user?.branch_id || req.user?.assignedBranchId;
      const sId = resolveCanonicalBranchSessionId(targetBranchId);

      const waUrls = [
        process.env.WHATSAPP_SERVER_URL ? `${process.env.WHATSAPP_SERVER_URL.replace(/\/send$/, '')}/status` : null,
        'http://hr-whatsapp-server:3100/status',
        'http://hr-whatsapp:3100/status',
        'http://127.0.0.1:3100/status'
      ].filter(Boolean);

      for (const u of waUrls) {
        try {
          const fetchRes = await fetch(`${u}?sessionId=${encodeURIComponent(sId)}`, {
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(3000)
          });
          if (fetchRes.ok) {
            const data = await fetchRes.json().catch(() => ({}));
            return res.json({
              success: true,
              connected: data.connected === true,
              sessionId: sId,
              branchId: targetBranchId,
              phone: data.phone || data.user || null,
              qr: data.qr || null,
              status: data.status || (data.connected ? 'connected' : 'disconnected')
            });
          }
        } catch (_) {}
      }

      return res.json({
        success: true,
        connected: false,
        sessionId: sId,
        branchId: targetBranchId,
        message: 'خادم الواتساب قيد الاستجابة'
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 5.3 التحقق من اتصال جهاز الصيدلية براوتر الفرع المعتمد في نظام الـ HR ──
  app.get('/api/outstock/branch/verify-ip', authMiddleware, async (req, res) => {
    try {
      // 1. استثناء المالك والمشرف العام
      if (req.user?.isOwner || req.user?.username === 'saif' || req.user?.code === 'saif' || req.user?.role === 'owner') {
        return res.json({
          success: true,
          isAuthorized: true,
          isOwnerBypass: true,
          message: 'تم السماح بالدخول بصلاحية المالك والمشرف العام'
        });
      }

      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
      const targetBranchId = req.query.branchId || req.user?.branchId || req.user?.branch_id || req.user?.assignedBranchId;

      const hrSettings = await getSafeHrSettings();
      const branchesList = Array.isArray(hrSettings?.branches) ? hrSettings.branches : [];

      const branchObj = branchesList.find(b =>
        b && (String(b.id) === String(targetBranchId) || String(b.code || b.branchCode) === String(targetBranchId))
      );

      if (!branchObj) {
        return res.json({
          success: true,
          isAuthorized: true,
          currentIp: clientIp,
          message: 'الفرع غير مقيد بشبكة راوتر محددة'
        });
      }

      const branchAllowed = branchObj.allowedIps || branchObj.routerIPs || [];
      const isIpRestrictionEnabled = branchObj.ipRestrictionEnabled !== false && Array.isArray(branchAllowed) && branchAllowed.length > 0;

      if (!isIpRestrictionEnabled) {
        return res.json({
          success: true,
          isAuthorized: true,
          currentIp: clientIp,
          targetBranchName: branchObj.name,
          message: 'تقييد الـ IP غير مفعل لهذا الفرع'
        });
      }

      const allowedIpStrings = branchAllowed.map(e => (typeof e === 'string' ? e : e?.ip || '').trim()).filter(Boolean);
      const isMatch = allowedIpStrings.some(allowed => {
        if (allowed === clientIp) return true;
        if (allowed.endsWith('.*')) return clientIp.startsWith(allowed.slice(0, -2));
        return false;
      });

      if (isMatch) {
        return res.json({
          success: true,
          isAuthorized: true,
          currentIp: clientIp,
          targetBranchName: branchObj.name,
          message: 'متصل بشبكة راوتر الفرع المعتمدة بنجاح'
        });
      }

      // كشف محاولة الفتح من فرع آخر
      const otherBranch = branchesList.find(b => {
        if (!b || String(b.id) === String(branchObj.id)) return false;
        const otherList = b.allowedIps || b.routerIPs || [];
        return otherList.some(e => {
          const oIp = (typeof e === 'string' ? e : e?.ip || '').trim();
          if (oIp === clientIp) return true;
          if (oIp.endsWith('.*')) return clientIp.startsWith(oIp.slice(0, -2));
          return false;
        });
      });

      const routerLabels = branchAllowed.map(e => (typeof e === 'string' ? '' : e?.label)).filter(Boolean).join(' / ');

      if (otherBranch) {
        return res.json({
          success: true,
          isAuthorized: false,
          reason: 'wrong_branch_ip',
          currentIp: clientIp,
          targetBranchName: branchObj.name,
          detectedBranchName: otherBranch.name,
          emergencyPin: branchObj.emergencyPin || '',
          message: `🚫 لا يمكنك فتح منظومة صيدلية [${branchObj.name}] أثناء التواجد في فرع [${otherBranch.name}].\nأنت متصل حالياً من شبكة راوتر: [${otherBranch.name}].`
        });
      }

      return res.json({
        success: true,
        isAuthorized: false,
        reason: 'unauthorized_branch_ip',
        currentIp: clientIp,
        targetBranchName: branchObj.name,
        emergencyPin: branchObj.emergencyPin || '',
        allowedRouters: routerLabels,
        message: `❌ غير مصرح بفتح منظومة صيدلية [${branchObj.name}] من هذه الشبكة.\nعنوان الـ IP الحالي (${clientIp}) غير مسجل في شبكة راوتر هذا الفرع.${routerLabels ? `\nالراوتر المعتمد: ${routerLabels}` : ''}`
      });
    } catch (err) {
      console.error('[Verify Branch IP Error]:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 6. تصعيد شكوى تأخير الرد أو الصنف لم يتوفر للمالك مباشرة (Req 6) ──
  app.post('/api/outstock/orders/:id/complaint', authMiddleware, async (req, res) => {
    try {
      const orderId = req.params.id;
      const { complaintType, notes, pharmacistName, itemId, itemIds, selectedItems, medicationName, itemName } = req.body || {};

      if (!complaintType) {
        return res.status(400).json({ success: false, error: 'نوع الشكوى مطلوب' });
      }

      // جلب تفاصيل الطلب مع الفرع والعميل
      const orderRes = await db.query(`
        SELECT o.*, b.name as branch_name, c.full_name as customer_name, c.whatsapp_phone as customer_phone
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE o.id = $1
      `, [orderId]);

      if (orderRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلب غير موجود' });
      }

      const order = orderRes.rows[0];
      const complaintId = `comp_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const reporter = pharmacistName || req.user?.fullName || req.user?.username || 'الصيدلي بالفرع';

      // جلب أصناف الطلب لإرفاقها في الشكوى
      const itemsRes = await db.query(`
        SELECT id, medication_name, unit_type, quantity, item_status, procurement_notes
        FROM public.outstock_order_items
        WHERE order_id = $1
      `, [orderId]);

      // تجهيز بيانات الأصناف المختارة للشكوى (سواء متعددة أو صنف مفرد)
      let selectedItemsJson = null;
      if (Array.isArray(selectedItems) && selectedItems.length > 0) {
        selectedItemsJson = JSON.stringify(selectedItems);
      } else if (Array.isArray(itemIds) && itemIds.length > 0) {
        const matched = itemsRes.rows.filter(it => itemIds.includes(String(it.id)));
        selectedItemsJson = JSON.stringify(matched.map(it => ({
          id: it.id,
          medicationName: it.medication_name,
          quantity: it.quantity,
          unitType: it.unit_type
        })));
      }

      // تحديد الصنف الخاص بالشكوى إن وُجد
      let specificMedicationName = medicationName || itemName || null;
      let specificItemId = itemId || (Array.isArray(itemIds) && itemIds.length > 0 ? itemIds[0] : null);
      if (!specificMedicationName && selectedItemsJson) {
        try {
          const parsed = JSON.parse(selectedItemsJson);
          specificMedicationName = parsed.map(p => p.medicationName).filter(Boolean).join('، ');
        } catch (_) { /* intentional: safe fallback */ }
      }
      if (specificItemId && !specificMedicationName) {
        const matchedItem = itemsRes.rows.find(it => String(it.id) === String(specificItemId));
        if (matchedItem) specificMedicationName = matchedItem.medication_name;
      }

      // تحديد نوع الطلب (طلب عميل أم طلب رصيد للفرع)
      const orderType = (order.order_type === 'branch') ? 'branch' : 'customer';
      const resolvedBranchName = order.branch_name || 'الفرع';
      const nowIso = new Date().toISOString();
      const complaintTypeLabels = {
        delayed_response: 'تأخر رد إدارة المشتريات على الطلب',
        available_but_not_arrived: 'صنف تم تأكيد توفره ولم يصل / تأخر توريده',
        wrong_quantity: 'نقص أو اختلاف في الكمية الموردة',
        wrong_item_or_quality: 'صنف مختلف أو مشكلة جودة / تاريخ صلاحية',
        urgent_branch_need: 'احتياج عاجل للفرع وتأخر التنفيذ',
        other: 'ملاحظة / شكوى إدارية أخرى'
      };
      const complaintTypeLabel = complaintTypeLabels[complaintType] || (orderType === 'branch'
        ? 'شكوى متعلقة بطلب رصيد الفرع'
        : 'صنف لم يتوفر بالرغم من موافقة المشتريات');

      const initialThread = [
        {
          id: `msg_${Date.now()}_init`,
          senderRole: 'pharmacy',
          senderName: reporter,
          message: (notes && String(notes).trim()) ? String(notes).trim() : complaintTypeLabel,
          complaintType,
          createdAt: nowIso
        }
      ];

      // إدراج الشكوى مع حفظ نوع الطلب وسجل المحادثة وتهيئة مؤشرات القراءة
      await db.query(`
        INSERT INTO public.outstock_order_complaints (
          id, order_id, order_number, branch_id, branch_name, order_type, complaint_type, pharmacist_name,
          notes, order_created_at, procurement_replied_at, status, item_id, medication_name, selected_items,
          messages_thread, procurement_seen_owner_reply_at, branch_seen_updates_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', $12, $13, $14, $15::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      `, [
        complaintId,
        orderId,
        order.order_number,
        order.branch_id,
        resolvedBranchName,
        orderType,
        complaintType,
        reporter,
        notes || null,
        order.created_at,
        order.procurement_replied_at || null,
        specificItemId,
        specificMedicationName,
        selectedItemsJson,
        JSON.stringify(initialThread)
      ]);

      // تحديث حالة الطلب بأن عليه شكوى
      await db.query(`
        UPDATE public.outstock_orders
        SET has_complaint = true, complaint_notes = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [notes || 'تم تصعيد شكوى للمالك وإدارة المشتريات بخصوص هذا الطلب', orderId]);

      const complaintData = {
        id: complaintId,
        orderId,
        orderNumber: order.order_number,
        orderType,
        branchId: order.branch_id,
        branchName: resolvedBranchName,
        customerName: order.customer_name,
        customerPhone: order.customer_phone,
        complaintType,
        pharmacistName: reporter,
        notes,
        orderCreatedAt: order.created_at,
        procurementRepliedAt: order.procurement_replied_at,
        itemId: specificItemId,
        medicationName: specificMedicationName,
        selectedItems: selectedItemsJson ? JSON.parse(selectedItemsJson) : null,
        messagesThread: initialThread,
        items: itemsRes.rows,
        createdAt: nowIso
      };

      const orderKindPrefix = orderType === 'branch' ? 'طلب فرع' : 'طلب عميل';

      // 1. ⚡ بث فوري للمالك
      broadcastOutstock('outstock:owner_complaint_escalation', {
        ...complaintData,
        message: `🚨 شكوى عاجلة (${orderKindPrefix}) من فرع "${resolvedBranchName}": ${complaintTypeLabel} (طلب #${order.order_number})`
      });

      // 2. ⚡ بث تنبيه فوري لإدارة المشتريات
      broadcastOutstock('outstock:procurement_alert', {
        type: 'complaint_alert',
        complaintId,
        orderId,
        orderNumber: order.order_number,
        orderType,
        branchId: order.branch_id,
        branchName: resolvedBranchName,
        complaintType,
        message: `⚠️ شكوى جديدة (${orderKindPrefix}) من فرع [${resolvedBranchName}] على طلب #${order.order_number}: ${complaintTypeLabel}`
      });

      // 3. 📲 إرسال إشعار فوري لهاتف المالك عبر واتساب إذا كانت الميزة مفعلة
      (async () => {
        try {
          const ownerPhonesList = await resolveOwnerWhatsappPhones(db, getSafeHrSettings);

          if (ownerPhonesList.length > 0) {
            const itmsSummary = (Array.isArray(itemsRes.rows) && itemsRes.rows.length > 0)
              ? itemsRes.rows.map((it, idx) => {
                const uLabel = it.unit_type === 'strip' ? 'شريط' : 'علبة';
                return `  ${idx + 1}. ${it.medication_name} (${it.quantity} ${uLabel})`;
              }).join('\n')
              : '  (لا توجد أصناف مسجلة)';

            const paidNum = parseFloat(order.paid_amount || 0);
            const remainingNum = parseFloat(order.remaining_amount || 0);

            const tplCfgComp = await getOutstockTemplatesConfigFromDb(db);
            const tplKey = orderType === 'branch' ? 'branch_order_complaint_to_owner' : 'complaint_to_owner';
            const waMsg = renderOutstockTemplate(tplKey, {
              branch_name: resolvedBranchName,
              order_number: order.order_number,
              reporter_name: reporter,
              complaint_type_label: complaintTypeLabel,
              items_list: itmsSummary,
              branch_request_reason: order.branch_request_reason || 'تغطية نواقص الفرع',
              paid_amount: paidNum.toFixed(2),
              remaining_amount: remainingNum.toFixed(2),
              notes: notes || 'لا يوجد تفاصيل إضافية'
            }, tplCfgComp);
            if (!waMsg) return;

            const branchSession = order.branch_id ? (order.branch_id.startsWith('branch_') ? order.branch_id : `branch_${order.branch_id}`) : 'hr_main';
            const sessionsToTry = [branchSession, 'hr_main'];
            const waUrls = ['http://hr-whatsapp-server:3100/send', 'http://127.0.0.1:3100/send'];

            for (const rawPhone of ownerPhonesList) {
              const cleanPh = String(rawPhone || '').replace(/\D/g, '');
              if (!cleanPh) continue;
              const normalizedPhone = (cleanPh.startsWith('01') && cleanPh.length === 11) ? ('2' + cleanPh) : cleanPh;

              let sent = false;
              for (const sId of sessionsToTry) {
                if (sent) break;
                for (const u of waUrls) {
                  try {
                    const wRes = await fetch(u, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ sessionId: sId, phone: normalizedPhone, message: waMsg }),
                      signal: AbortSignal.timeout(5000)
                    });
                    if (wRes.ok) {
                      const resData = await wRes.json().catch(() => ({}));
                      if (resData?.success) {
                        sent = true;
                        break;
                      }
                    }
                  } catch { }
                }
              }
            }
          }
        } catch (waErr) {
          console.warn('[Complaint WhatsApp Alert Error]:', waErr?.message);
        }
      })();

      broadcastOutstock('outstock:refresh_notifications', { branchId: order.branch_id });

      res.json({
        success: true,
        message: 'تم إرسال الشكوى للمالك وإدارة المشتريات بنجاح',
        complaintId,
        orderType
      });
    } catch (err) {
      console.error('[Order Complaint Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // دالة مساعدة لإشعار فريق المشتريات عبر الواتساب برد المالك على الشكوى
  async function notifyProcurementOnOwnerComplaintReply(updatedComplaint, ownerReplyText, ownerResponderName) {
    try {
      const phonesSet = new Set();
      try {
        const usersRes = await db.query(`
          SELECT username, phone, whatsapp_phone
          FROM public.outstock_users
          WHERE is_active = true AND role IN ('procurement_manager', 'procurement', 'procurement_officer')
        `);
        (usersRes.rows || []).forEach(u => {
          const ph = normalizeEgyptPhone(u.whatsapp_phone || u.phone || '');
          if (ph) phonesSet.add(ph);
        });
      } catch (_) { /* intentional: fallback to recipients table */ }
      try {
        const recips = await listProcurementRecipients(db);
        (recips || []).filter(r => r.is_active !== false).forEach(r => {
          const ph = normalizeEgyptPhone(r.phone || r.whatsapp_phone || '');
          if (ph) phonesSet.add(ph);
        });
      } catch (_) { /* intentional */ }

      const targetPhones = Array.from(phonesSet);
      if (targetPhones.length === 0) return;

      const tplCfg = await getOutstockTemplatesConfigFromDb(db);
      const waMsg = renderOutstockTemplate('complaint_owner_reply_to_procurement', {
        order_number: updatedComplaint.order_number || '',
        branch_name: updatedComplaint.branch_name || 'الفرع',
        order_type_label: updatedComplaint.order_type === 'branch' ? 'طلب فرع' : 'طلب عميل',
        owner_name: ownerResponderName || 'المالك',
        owner_reply: ownerReplyText || 'تمت مراجعة الشكوى من المالك',
        status_label: updatedComplaint.status === 'resolved' ? 'معتمدة ومغلقة ✅' : 'مفتوحة للمتابعة 🔔'
      }, tplCfg);
      if (!waMsg) return;

      const branchSession = updatedComplaint.branch_id
        ? (updatedComplaint.branch_id.startsWith('branch_') ? updatedComplaint.branch_id : `branch_${updatedComplaint.branch_id}`)
        : 'hr_main';
      const sessionsToTry = [branchSession, 'hr_main'];
      const waUrls = ['http://hr-whatsapp-server:3100/send', 'http://127.0.0.1:3100/send'];

      for (const normPhone of targetPhones) {
        let sent = false;
        for (const sId of sessionsToTry) {
          if (sent) break;
          for (const u of waUrls) {
            try {
              const wRes = await fetch(u, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: sId, phone: normPhone, message: waMsg }),
                signal: AbortSignal.timeout(5000)
              });
              if (wRes.ok) {
                const resData = await wRes.json().catch(() => ({}));
                if (resData?.success) {
                  sent = true;
                  break;
                }
              }
            } catch { }
          }
        }
      }
    } catch (e) {
      console.warn('[Owner Reply -> Procurement WA Warn]:', e?.message);
    }
  }

  // ── رد وتوضيح مدير المشتريات على الشكوى (مع دعم المتابعة وتحديث المحادثة) ──
  app.put('/api/outstock/procurement/complaints/:id/reply', authMiddleware, async (req, res) => {
    try {
      const complaintId = req.params.id;
      const { procurementReply, responderName, markOwnerSeen = true } = req.body || {};
      if (!procurementReply || !String(procurementReply).trim()) {
        return res.status(400).json({ success: false, error: 'يرجى كتابة رد وتوضيح إدارة المشتريات' });
      }

      const finalResponder = responderName || req.outstockUser?.fullName || req.user?.fullName || req.user?.username || 'مدير المشتريات';
      const trimmedReply = String(procurementReply).trim();
      const msgEntry = JSON.stringify([{
        id: `msg_${Date.now()}_proc`,
        senderRole: 'procurement',
        senderName: finalResponder,
        message: trimmedReply,
        createdAt: new Date().toISOString()
      }]);

      const updated = await db.query(`
        UPDATE public.outstock_order_complaints
        SET procurement_reply = $1,
            procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_responder_name = $2,
            status = CASE WHEN status = 'resolved' THEN 'pending_owner' ELSE 'pending_owner' END,
            messages_thread = COALESCE(messages_thread, '[]'::jsonb) || $4::jsonb,
            procurement_seen_owner_reply_at = CASE WHEN $5 THEN CURRENT_TIMESTAMP ELSE procurement_seen_owner_reply_at END,
            branch_seen_updates_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
        RETURNING *
      `, [trimmedReply, finalResponder, complaintId, msgEntry, Boolean(markOwnerSeen)]);

      if (updated.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'الشكوى غير موجودة' });
      }

      const updatedComplaint = updated.rows[0];
      broadcastOutstock('outstock:complaint_updated', { complaint: updatedComplaint });
      broadcastOutstock('outstock:branch_complaint_reply', {
        complaint: updatedComplaint,
        branchId: updatedComplaint.branch_id,
        senderRole: 'procurement',
        message: `💬 رد جديد من إدارة المشتريات على شكوى طلب #${updatedComplaint.order_number}`
      });
      broadcastOutstock('outstock:owner_complaint_escalation', {
        complaint: updatedComplaint,
        message: `💬 رد مدير المشتريات على شكوى طلب #${updatedComplaint.order_number} وبانتظار قراركم`
      });
      broadcastOutstock('outstock:refresh_notifications', { branchId: updatedComplaint.branch_id });

      // 📲 إرسال إشعار فوري لهاتف المالك عبر واتساب برد وتوضيح إدارة المشتريات
      (async () => {
        try {
          const ownerPhonesList = await resolveOwnerWhatsappPhones(db, getSafeHrSettings);
          if (ownerPhonesList.length > 0) {
            let itmsSummary = '';
            try {
              const itmRes = await db.query(
                'SELECT medication_name, quantity, unit_type FROM public.outstock_order_items WHERE order_id = $1 ORDER BY created_at ASC',
                [updatedComplaint.order_id]
              );
              if (itmRes.rows.length > 0) {
                itmsSummary = itmRes.rows.map((it, idx) => {
                  const uLabel = it.unit_type === 'strip' ? 'شريط' : 'علبة';
                  return `  ${idx + 1}. ${it.medication_name} (${it.quantity} ${uLabel})`;
                }).join('\n');
              }
            } catch (_) { /* intentional: safe fallback */ }

            const tplCfgCompReply = await getOutstockTemplatesConfigFromDb(db);
            const waMsg = renderOutstockTemplate('complaint_proc_reply_to_owner', {
              branch_name: updatedComplaint.branch_name,
              order_number: updatedComplaint.order_number,
              responder_name: finalResponder,
              items_block: itmsSummary ? `💊 *الأصناف المطلوبة:*\n${itmsSummary}\n` : '',
              procurement_reply: trimmedReply
            }, tplCfgCompReply);
            if (!waMsg) return;

            const branchSession = updatedComplaint.branch_id ? (updatedComplaint.branch_id.startsWith('branch_') ? updatedComplaint.branch_id : `branch_${updatedComplaint.branch_id}`) : 'hr_main';
            const sessionsToTry = [branchSession, 'hr_main'];
            const waUrls = ['http://hr-whatsapp-server:3100/send', 'http://127.0.0.1:3100/send'];

            for (const ownerPhone of ownerPhonesList) {
              const cleanPh = String(ownerPhone).replace(/\D/g, '');
              if (!cleanPh) continue;
              const normalizedPhone = (cleanPh.startsWith('01') && cleanPh.length === 11) ? ('2' + cleanPh) : cleanPh;
              let sent = false;
              for (const sId of sessionsToTry) {
                if (sent) break;
                for (const u of waUrls) {
                  try {
                    const wRes = await fetch(u, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ sessionId: sId, phone: normalizedPhone, message: waMsg }),
                      signal: AbortSignal.timeout(5000)
                    });
                    if (wRes.ok) {
                      const resData = await wRes.json().catch(() => ({}));
                      if (resData?.success) {
                        sent = true;
                        break;
                      }
                    }
                  } catch { }
                }
              }
            }
          }
        } catch (waErr) {
          console.warn('[Complaint Reply WhatsApp Alert Error]:', waErr?.message);
        }
      })();

      res.json({
        success: true,
        complaint: updatedComplaint,
        message: 'تم إرسال رد وتوضيح المشتريات بنجاح وإخطار المالك والفرع'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── جلب الشكاوى المرفوعة للمالك وللمشتريات وللفروع (مع إحصاءات الحالة الدقيقة ونوع الطلب) ──
  app.get('/api/outstock/owner/complaints', authMiddleware, async (req, res) => {
    try {
      const { status, branchId, orderType } = req.query;
      const user = req.outstockUser;
      const isCosmeticsOfficer =
        req.query.category_scope === 'cosmetics' ||
        req.query.categoryScope === 'cosmetics' ||
        user.permissions?.category_scope === 'cosmetics' ||
        user.category_scope === 'cosmetics' ||
        ['cosmetics_officer', 'outstock_cosmetics_officer', 'procurement_cosmetics'].includes(user.role);

      const baseFromWhere = [`1=1`];
      const baseParams = [];

      if (isCosmeticsOfficer) {
        baseFromWhere.push(`(
          (c.item_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.outstock_order_items oi
            WHERE oi.id::text = c.item_id AND oi.item_type = 'cosmetics'
          ))
          OR (c.item_id IS NULL AND EXISTS (
            SELECT 1 FROM public.outstock_order_items oi
            WHERE oi.order_id = c.order_id AND oi.item_type = 'cosmetics'
          ) AND NOT EXISTS (
            SELECT 1 FROM public.outstock_order_items oi
            WHERE oi.order_id = c.order_id AND (oi.item_type = 'medication' OR oi.item_type IS NULL) AND oi.medication_name = c.medication_name
          ))
          OR EXISTS (
            SELECT 1 FROM public.outstock_medication_requests mr
            WHERE mr.id = c.order_id AND mr.item_type = 'cosmetics'
          )
        )`);
      }

      if (branchId && String(branchId).toUpperCase() !== 'ALL') {
        baseParams.push(branchId);
        baseFromWhere.push(`c.branch_id = $${baseParams.length}`);
      }

      if (orderType && String(orderType).toLowerCase() !== 'all') {
        baseParams.push(String(orderType).toLowerCase());
        baseFromWhere.push(`COALESCE(c.order_type, o.order_type, 'customer') = $${baseParams.length}`);
      }

      const baseWhereSql = baseFromWhere.join(' AND ');

      // حساب ملخص الإحصاءات الكامل بصرف النظر عن التبويب المحدد (دون كسر العدادات)
      const countsRes = await db.query(`
        SELECT
          COUNT(*) as total_all,
          COUNT(*) FILTER (WHERE c.status IN ('pending', 'pending_procurement', 'pending_owner')) as pending_all,
          COUNT(*) FILTER (WHERE c.status IN ('pending', 'pending_procurement') AND c.procurement_reply IS NULL) as pending_procurement,
          COUNT(*) FILTER (WHERE c.status IN ('pending', 'pending_owner', 'pending_procurement')) as pending_owner,
          COUNT(*) FILTER (WHERE c.status = 'owner_replied' OR (c.owner_reply IS NOT NULL AND TRIM(c.owner_reply) <> '' AND c.status <> 'resolved')) as owner_replied,
          COUNT(*) FILTER (WHERE c.status = 'resolved') as resolved,
          COUNT(*) FILTER (WHERE COALESCE(c.order_type, o.order_type, 'customer') = 'branch') as branch_orders,
          COUNT(*) FILTER (WHERE COALESCE(c.order_type, o.order_type, 'customer') = 'customer') as customer_orders,
          COUNT(*) FILTER (WHERE c.owner_reply IS NOT NULL AND TRIM(c.owner_reply) <> '' AND c.procurement_seen_owner_reply_at IS NULL) as unread_owner_replies
        FROM public.outstock_order_complaints c
        LEFT JOIN public.outstock_orders o ON c.order_id = o.id
        WHERE ${baseWhereSql}
      `, baseParams);
      const cr = countsRes.rows[0] || {};
      const counts = {
        all: parseInt(cr.total_all || 0, 10),
        pending: parseInt(cr.pending_all || 0, 10),
        pending_procurement: parseInt(cr.pending_procurement || 0, 10),
        pending_owner: parseInt(cr.pending_owner || 0, 10),
        owner_replied: parseInt(cr.owner_replied || 0, 10),
        resolved: parseInt(cr.resolved || 0, 10),
        branch_orders: parseInt(cr.branch_orders || 0, 10),
        customer_orders: parseInt(cr.customer_orders || 0, 10),
        unread_owner_replies_for_procurement: parseInt(cr.unread_owner_replies || 0, 10)
      };

      const listParams = [...baseParams];
      let statusWhereSql = '';
      if (status && status !== 'all') {
        if (status === 'pending_owner' || status === 'pending') {
          statusWhereSql = ` AND c.status IN ('pending_owner', 'pending', 'pending_procurement')`;
        } else if (status === 'owner_replied') {
          statusWhereSql = ` AND (c.status = 'owner_replied' OR (c.owner_reply IS NOT NULL AND TRIM(c.owner_reply) <> '' AND c.status <> 'resolved'))`;
        } else {
          listParams.push(status);
          statusWhereSql = ` AND c.status = $${listParams.length}`;
        }
      }

      const query = `
        SELECT c.*,
               COALESCE(c.branch_name, b.name, 'الفرع') as branch_name,
               COALESCE(c.order_type, o.order_type, 'customer') as order_type,
               o.branch_request_reason, o.order_receiver_name, o.customer_notes,
               o.total_amount, o.net_amount, o.paid_amount,
               cust.full_name as customer_name, cust.whatsapp_phone as customer_phone,
               COALESCE((
                 SELECT json_agg(json_build_object(
                   'id', oi.id,
                   'medication_name', oi.medication_name,
                   'quantity', oi.quantity,
                   'unit_type', oi.unit_type,
                   'item_type', oi.item_type,
                   'item_status', oi.item_status,
                   'procurement_notes', oi.procurement_notes
                 ))
                 FROM public.outstock_order_items oi
                 WHERE oi.order_id = c.order_id
               ), '[]'::json) as order_items
        FROM public.outstock_order_complaints c
        LEFT JOIN public.outstock_orders o ON c.order_id = o.id
        LEFT JOIN public.outstock_branches b ON c.branch_id = b.id
        LEFT JOIN public.outstock_customers cust ON o.customer_id = cust.id
        WHERE ${baseWhereSql}
        ${statusWhereSql}
        ORDER BY c.created_at DESC
        LIMIT 200
      `;

      const result = await db.query(query, listParams);
      res.json({ success: true, complaints: result.rows, counts });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── تحديث حالة الشكوى أو إرسال رد/توجيه من قبل المالك (مع إشعار المشتريات والصيدلية) ──
  async function handleOwnerComplaintResponse(req, res, { defaultStatus = 'resolved' } = {}) {
    try {
      const user = req.outstockUser;
      const isOwner = user?.role === 'owner' || user?.isOwner;
      if (!isOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - هذا الإجراء متاح للمالك فقط' });
      }

      const complaintId = req.params.id;
      const { status, ownerNotes, ownerReply } = req.body || {};
      const finalReply = String(ownerReply || ownerNotes || '').trim();
      const targetStatus = status || defaultStatus;
      if (targetStatus === 'owner_replied' && !finalReply) {
        return res.status(400).json({ success: false, error: 'يرجى كتابة نص رد المالك قبل الإرسال' });
      }

      const ownerName = user?.fullName || user?.name || user?.username || 'المالك';
      const msgEntry = finalReply
        ? JSON.stringify([{
            id: `msg_${Date.now()}_owner`,
            senderRole: 'owner',
            senderName: ownerName,
            message: finalReply,
            statusDecision: targetStatus,
            createdAt: new Date().toISOString()
          }])
        : '[]';

      const updated = await db.query(`
        UPDATE public.outstock_order_complaints
        SET status = $1,
            owner_reply = COALESCE(NULLIF($2, ''), owner_reply),
            owner_replied_at = CURRENT_TIMESTAMP,
            owner_responder_name = $3,
            messages_thread = COALESCE(messages_thread, '[]'::jsonb) || $4::jsonb,
            procurement_seen_owner_reply_at = NULL,
            branch_seen_updates_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $5
        RETURNING *
      `, [targetStatus, finalReply, ownerName, msgEntry, complaintId]);

      if (updated.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'الشكوى غير موجودة' });
      }

      const updatedComplaint = updated.rows[0];
      broadcastOutstock('outstock:complaint_updated', { complaint: updatedComplaint });
      broadcastOutstock('outstock:owner_replied_complaint', {
        complaint: updatedComplaint,
        complaintId: updatedComplaint.id,
        orderId: updatedComplaint.order_id,
        orderNumber: updatedComplaint.order_number,
        orderType: updatedComplaint.order_type || 'customer',
        branchId: updatedComplaint.branch_id,
        branchName: updatedComplaint.branch_name,
        ownerReply: finalReply || updatedComplaint.owner_reply,
        ownerName,
        status: targetStatus,
        message: `👑 رد جديد من المالك على شكوى طلب #${updatedComplaint.order_number} (${updatedComplaint.branch_name || 'الفرع'})`
      });
      broadcastOutstock('outstock:procurement_alert', {
        type: 'owner_complaint_reply',
        complaintId: updatedComplaint.id,
        orderId: updatedComplaint.order_id,
        orderNumber: updatedComplaint.order_number,
        orderType: updatedComplaint.order_type || 'customer',
        branchId: updatedComplaint.branch_id,
        branchName: updatedComplaint.branch_name,
        ownerReply: finalReply || updatedComplaint.owner_reply,
        ownerName,
        message: `👑 توجيه/رد المالك على شكوى طلب #${updatedComplaint.order_number}: ${(finalReply || 'تمت مراجعة الشكوى').slice(0, 120)}`
      });
      broadcastOutstock('outstock:branch_complaint_reply', {
        complaint: updatedComplaint,
        branchId: updatedComplaint.branch_id,
        senderRole: 'owner',
        message: `👑 رد المالك على شكوى طلب #${updatedComplaint.order_number}`
      });
      broadcastOutstock('outstock:refresh_notifications', { branchId: updatedComplaint.branch_id });

      // 📲 إشعار المشتريات عبر واتساب برد المالك (بدون إعاقة الاستجابة)
      notifyProcurementOnOwnerComplaintReply(updatedComplaint, finalReply || updatedComplaint.owner_reply, ownerName);

      res.json({
        success: true,
        complaint: updatedComplaint,
        message: targetStatus === 'resolved'
          ? 'تم اعتماد وحل الشكوى وإخطار إدارة المشتريات والفرع بنجاح'
          : 'تم إرسال رد المالك إلى إدارة المشتريات والفرع بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  }

  app.put('/api/outstock/owner/complaints/:id/status', authMiddleware, (req, res) =>
    handleOwnerComplaintResponse(req, res, { defaultStatus: 'resolved' })
  );

  app.post('/api/outstock/owner/complaints/:id/reply', authMiddleware, (req, res) =>
    handleOwnerComplaintResponse(req, res, { defaultStatus: req.body?.closeComplaint ? 'resolved' : 'owner_replied' })
  );

  // اعتماد قراءة/اطلاع المشتريات على رد المالك
  app.post('/api/outstock/procurement/complaints/:id/ack-owner-reply', authMiddleware, async (req, res) => {
    try {
      const updated = await db.query(`
        UPDATE public.outstock_order_complaints
        SET procurement_seen_owner_reply_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
        RETURNING *
      `, [req.params.id]);
      if (updated.rowCount === 0) return res.status(404).json({ success: false, error: 'الشكوى غير موجودة' });
      broadcastOutstock('outstock:refresh_notifications', { branchId: updated.rows[0].branch_id });
      res.json({ success: true, complaint: updated.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث مؤشر قراءة الفرع لردود المشتريات والمالك
  app.post('/api/outstock/pharmacy/complaints/mark-seen', authMiddleware, async (req, res) => {
    try {
      const branchId = req.body?.branchId || req.outstockUser?.branchId;
      const complaintId = req.body?.complaintId || null;
      if (!branchId && !complaintId) {
        return res.json({ success: true, updated: 0 });
      }
      const resUpd = complaintId
        ? await db.query(`UPDATE public.outstock_order_complaints SET branch_seen_updates_at = CURRENT_TIMESTAMP WHERE id = $1`, [complaintId])
        : await db.query(`UPDATE public.outstock_order_complaints SET branch_seen_updates_at = CURRENT_TIMESTAMP WHERE branch_id = $1 AND branch_seen_updates_at IS NULL`, [branchId]);
      broadcastOutstock('outstock:refresh_notifications', { branchId });
      res.json({ success: true, updated: resUpd.rowCount || 0 });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 7. جلب الأصناف التي أُعيد توافرها للفرع (Req 7) ──
  app.get('/api/outstock/pharmacy/restocked-items', authMiddleware, async (req, res) => {
    try {
      const { branchId, search, status } = req.query;
      let query = `
        SELECT d.*,
               c.full_name as customer_name,
               c.whatsapp_phone as customer_phone,
               c.landline_phone as customer_landline,
               c.address as customer_address,
               c.zone as customer_zone,
               c.notes as customer_notes,
               o.order_number,
               o.created_at as order_created_at,
               o.responsible_pharmacist,
               b.name as branch_name
        FROM public.outstock_deficiencies d
        LEFT JOIN public.outstock_customers c ON d.customer_id = c.id
        LEFT JOIN public.outstock_orders o ON d.original_order_id = o.id
        LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
        WHERE d.status IN ('restocked_available', 'contacted')
      `;
      const params = [];

      if (branchId) {
        params.push(branchId);
        query += ` AND d.branch_id = $${params.length}`;
      }

      if (status) {
        params.push(status);
        query += ` AND d.status = $${params.length}`;
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (d.medication_name ILIKE $${params.length} OR c.full_name ILIKE $${params.length} OR c.whatsapp_phone ILIKE $${params.length} OR o.order_number ILIKE $${params.length})`;
      }

      query += ` ORDER BY d.restocked_at DESC NULLS LAST, d.created_at DESC LIMIT 200`;

      const result = await db.query(query, params);
      res.json({ success: true, items: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── تسجيل التواصل مع العميل بخصوص صنف أُعيد توفره ──
  app.post('/api/outstock/pharmacy/restocked-items/:id/contacted', authMiddleware, async (req, res) => {
    try {
      const deficiencyId = req.params.id;
      const { pharmacistName, notes } = req.body || {};

      const updated = await db.query(`
        UPDATE public.outstock_deficiencies
        SET status = 'contacted',
            contacted_customer_at = CURRENT_TIMESTAMP,
            contacted_by = $1,
            contact_notes = $2,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
        RETURNING *
      `, [pharmacistName || req.user?.fullName || req.user?.username || 'الصيدلي', notes || null, deficiencyId]);

      if (updated.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'البند غير موجود' });
      }

      broadcastOutstock('outstock:restocked_contacted', { item: updated.rows[0] });
      res.json({ success: true, item: updated.rows[0], message: 'تم تسجيل التواصل مع العميل بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ملخص عدادات الإشعارات اللحظية لشارات التبويبات (Notification Badges Summary)
  app.get('/api/outstock/notifications/summary', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const branchId = req.query.branchId || req.query.branch_id || user?.branchId || null;

      // فحص النطاق والصلاحيات بشكل موحد
      const accessFlags = resolveUserOutstockAccessFlags(user, req.query);
      const isCosmeticsOfficer = accessFlags.isCosmeticsOfficer;
      const requestedScope = req.query.category_scope || req.query.categoryScope || (
        isCosmeticsOfficer
          ? 'cosmetics'
          : (['procurement_manager', 'procurement_officer', 'procurement'].includes(String(user.role || '').replace(/^outstock_/, ''))
            ? ((accessFlags.canViewMedicalSupplies || accessFlags.canViewPaperwork) ? 'medication_supplies_paperwork' : 'medication')
            : null)
      );

      const pendingItemsFilter = requestedScope
        ? buildItemTypeSqlFilter('i.item_type', requestedScope, accessFlags)
        : buildItemTypeSqlFilter('i.item_type', 'all', accessFlags);
      const pendingInquiriesFilter = requestedScope
        ? buildItemTypeSqlFilter('r.item_type', requestedScope, accessFlags)
        : buildItemTypeSqlFilter('r.item_type', 'all', accessFlags);

      // 1. عدد طلبات الفروع المجمعة التي لم يتم الرد عليها من المشتريات
      const pendingOrdersRes = await db.query(`
        SELECT COUNT(DISTINCT o.id) as count
        FROM public.outstock_orders o
        JOIN public.outstock_order_items i ON o.id = i.order_id
        WHERE i.item_status = 'pending'
          AND COALESCE(i.pruned_from_bill, false) = false
          AND o.order_status NOT IN ('delivered', 'cancelled')
          ${pendingItemsFilter}
      `);
      const pendingBranchOrdersCount = parseInt(pendingOrdersRes.rows[0]?.count || 0, 10);

      // 2. عدد الاستعلامات وتصحيح الأصناف المعلقة بانتظار رد المشتريات
      const pendingInquiriesRes = await db.query(`
        SELECT COUNT(*) as count
        FROM public.outstock_medication_requests r
        WHERE r.status = 'pending'
          ${pendingInquiriesFilter}
      `);
      const pendingInquiriesCount = parseInt(pendingInquiriesRes.rows[0]?.count || 0, 10);

      // 3. للفرع: الاستعلامات التي ردت عليها المشتريات ولم يقرأها الصيدلي بعد
      let branchRepliedInquiriesCount = 0;
      if (branchId) {
        const cleanBId = String(branchId).replace(/^usr_branch_/, '');
        const repliedRes = await db.query(`
          SELECT COUNT(*) as count
          FROM public.outstock_medication_requests
          WHERE branch_id = $1 AND status IN ('resolved', 'approved')
            AND COALESCE(is_read_by_branch, false) = false
        `, [cleanBId]);
        branchRepliedInquiriesCount = parseInt(repliedRes.rows[0]?.count || 0, 10);
      }

      // 4. للفرع: طلبيات تم توفيرها من المشتريات وأصبحت جاهزة للتسليم
      let branchReadyOrdersCount = 0;
      if (branchId) {
        const cleanBId = String(branchId).replace(/^usr_branch_/, '');
        const readyRes = await db.query(`
          SELECT COUNT(DISTINCT o.id) as count
          FROM public.outstock_orders o
          JOIN public.outstock_order_items i ON o.id = i.order_id
          WHERE o.branch_id = $1
            AND i.item_status = 'available_by_procurement'
            AND o.order_status NOT IN ('delivered', 'cancelled')
        `, [cleanBId]);
        branchReadyOrdersCount = parseInt(readyRes.rows[0]?.count || 0, 10);
      }

      // 5. للفرع: أصناف أُعيد توافرها وبانتظار التواصل مع العملاء
      let branchRestockedItemsCount = 0;
      if (branchId) {
        const restockedRes = await db.query(`
          SELECT COUNT(*) as count
          FROM public.outstock_deficiencies
          WHERE branch_id = $1 AND status = 'restocked_available'
        `, [branchId]);
        branchRestockedItemsCount = parseInt(restockedRes.rows[0]?.count || 0, 10);
      }

      // 6. للمالك: عدد الشكاوى المعلقة المصعدة من الفروع (يشمل pending و pending_procurement و pending_owner)
      const complaintsRes = await db.query(`
        SELECT COUNT(*) as count
        FROM public.outstock_order_complaints
        WHERE status IN ('pending', 'pending_procurement', 'pending_owner')
      `);
      const ownerPendingComplaintsCount = parseInt(complaintsRes.rows[0]?.count || 0, 10);

      // 6.ب. لإدارة المشتريات: عدد شكاوى الفروع بانتظار رد وتوضيح المشتريات + عدد ردود المالك غير المقروءة
      let procurementPendingComplaintsCount = 0;
      let procurementOwnerRepliesUnreadCount = 0;
      try {
        let cosmeticsCond = '';
        if (isCosmeticsOfficer) {
          cosmeticsCond = ` AND (
            EXISTS (
              SELECT 1 FROM public.outstock_order_items oi
              WHERE oi.order_id = public.outstock_order_complaints.order_id AND oi.item_type = 'cosmetics'
            )
            OR EXISTS (
              SELECT 1 FROM public.outstock_medication_requests mr
              WHERE mr.id = public.outstock_order_complaints.order_id AND mr.item_type = 'cosmetics'
            )
          )`;
        }
        const procCompRes = await db.query(`
          SELECT
            COUNT(*) FILTER (WHERE status IN ('pending', 'pending_procurement') AND procurement_reply IS NULL) as pending_proc,
            COUNT(*) FILTER (WHERE owner_reply IS NOT NULL AND TRIM(owner_reply) <> '' AND procurement_seen_owner_reply_at IS NULL) as unread_owner_replies
          FROM public.outstock_order_complaints
          WHERE 1=1 ${cosmeticsCond}
        `);
        procurementPendingComplaintsCount = parseInt(procCompRes.rows[0]?.pending_proc || 0, 10);
        procurementOwnerRepliesUnreadCount = parseInt(procCompRes.rows[0]?.unread_owner_replies || 0, 10);
      } catch (pcErr) {
        console.warn('[Procurement Pending Complaints Count Warn]:', pcErr?.message);
      }

      // 6.ج. للفرع: عدد الشكاوى المرفوعة من هذا الفرع والتي ما زالت قيد المتابعة + التحديثات الجديدة
      let branchPendingComplaintsCount = 0;
      let branchComplaintUpdatesCount = 0;
      if (branchId && branchId !== 'all') {
        try {
          const bCompRes = await db.query(`
            SELECT
              COUNT(*) FILTER (WHERE status <> 'resolved') as open_cnt,
              COUNT(*) FILTER (WHERE (procurement_reply IS NOT NULL OR owner_reply IS NOT NULL) AND branch_seen_updates_at IS NULL) as updates_cnt
            FROM public.outstock_order_complaints
            WHERE branch_id = $1
          `, [branchId]);
          branchPendingComplaintsCount = parseInt(bCompRes.rows[0]?.open_cnt || 0, 10);
          branchComplaintUpdatesCount = parseInt(bCompRes.rows[0]?.updates_cnt || 0, 10);
        } catch (bcErr) {
          console.warn('[Branch Pending Complaints Count Warn]:', bcErr?.message);
        }
      }

      // 7. عدد المرتجعات المعلقة بانتظار رد المشتريات (للفرع والمشتريات)
      let pendingReturnsCount = 0;
      let branchPendingReturnsCount = 0;
      try {
        let retQuery = `SELECT COUNT(*) as count FROM public.outstock_order_returns WHERE status = 'pending_procurement'`;
        const retParams = [];
        if (branchId && !['owner', 'procurement_manager', 'procurement_officer', 'procurement', 'cosmetics_officer'].includes(user.role)) {
          retParams.push(branchId);
          retQuery += ` AND branch_id = $${retParams.length}`;
        }
        if (isCosmeticsOfficer) {
          retQuery += ` AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(items) itm
            WHERE (itm->>'itemType') = 'cosmetics'
          )`;
        }
        const returnsRes = await db.query(retQuery, retParams);
        pendingReturnsCount = parseInt(returnsRes.rows[0]?.count || 0, 10);

        // عداد الفرع المحدد حصراً (لمنع ظهور الإشعار الوهمي للفروع التي ليس لديها مرتجعات)
        if (branchId && branchId !== 'all') {
          const bRetRes = await db.query(
            `SELECT COUNT(*) as count FROM public.outstock_order_returns WHERE status = 'pending_procurement' AND branch_id = $1`,
            [branchId]
          );
          branchPendingReturnsCount = parseInt(bRetRes.rows[0]?.count || 0, 10);
        }
      } catch (retErr) {
        console.warn('[Pending Returns Count Warn]:', retErr?.message);
      }

      // 8. عدد الأصناف غير المتوفرة بالسوق حالياً (عد الأصناف الفريدة بدون تكرار الفروع أو الطلبات)
      let marketUnavailableItemsCount = 0;
      try {
        const resolvedDefTypeExpr = `COALESCE(NULLIF(LOWER(d.item_type), ''), NULLIF(LOWER(oi.item_type), ''), 'medication')`;
        const unavailTypeFilter = requestedScope
          ? buildItemTypeSqlFilter(resolvedDefTypeExpr, requestedScope, accessFlags)
          : buildItemTypeSqlFilter(resolvedDefTypeExpr, 'all', accessFlags);
        const unavailSql = `
          SELECT COUNT(DISTINCT LOWER(TRIM(d.medication_name))) as count
          FROM public.outstock_deficiencies d
          LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
          WHERE d.status = 'market_shortage'
            ${unavailTypeFilter}
        `;
        const unavailRes = await db.query(unavailSql);
        marketUnavailableItemsCount = parseInt(unavailRes.rows[0]?.count || 0, 10);
      } catch (uErr) {
        console.warn('[Market Unavailable Count Warn]:', uErr?.message);
      }

      const summaryData = {
        pendingBranchOrdersCount,
        pendingInquiriesCount,
        branchRepliedInquiriesCount,
        branchReadyOrdersCount,
        branchRestockedItemsCount,
        ownerPendingComplaintsCount,
        procurementPendingComplaintsCount,
        procurementOwnerRepliesUnreadCount,
        branchPendingComplaintsCount,
        branchComplaintUpdatesCount,
        pendingReturnsCount,
        branchPendingReturnsCount,
        marketUnavailableItemsCount
      };

      res.json({
        success: true,
        counts: summaryData,
        summary: summaryData
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 6. إدارة المشتريات (تجميع الأصناف، قرار التوفير، شطب الصنف، والأصناف غير المتوفرة)
  // ───────────────────────────────────────────────────────────────────────────

  // جلب طلبات الفروع مجمعة حسب الصنف والفرع مع دعم تصنيف الأدوية ومستحضرات التجميل
  app.get('/api/outstock/procurement/aggregated', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      let branchFilter = '';
      const params = [];

      // إذا كان مسؤول مشتريات مساعد وله فروع محددة (استثناء المالك ومدير المشتريات العام)
      const userRoleNorm = String(user.role || '').replace('outstock_', '');
      const isExecutiveProcurement = userRoleNorm === 'owner' || userRoleNorm === 'procurement_manager' || user.username === 'admin-stock';
      if (!isExecutiveProcurement && (userRoleNorm === 'procurement' || userRoleNorm === 'procurement_officer' || userRoleNorm === 'cosmetics_officer') && Array.isArray(user.allowedBranches) && user.allowedBranches.length > 0) {
        if (req.query.branchId && req.query.branchId !== 'all') {
          if (user.allowedBranches.includes(req.query.branchId)) {
            params.push(req.query.branchId);
            branchFilter = ` AND (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) = $${params.length}`;
          } else {
            branchFilter = ` AND 1=0`;
          }
        } else {
          params.push(user.allowedBranches);
          branchFilter = ` AND (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) = ANY($${params.length})`;
        }
      } else if (req.query.branchId && req.query.branchId !== 'all') {
        params.push(req.query.branchId);
        branchFilter = ` AND (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) = $${params.length}`;
      }

      // فلترة نوع الصنف (دوائي / مستلزمات طبية / مستحضرات تجميل / دواء ومستلزمات)
      const categoryParam = req.query.category || req.query.itemType || null;
      const accessFlags = resolveUserOutstockAccessFlags(user, req.query);
      const categoryFilter = buildItemTypeSqlFilter('i.item_type', categoryParam, accessFlags);

      // فلترة حالة البنود المعلقة وقيد التجهيز
      const statusParam = req.query.status || 'all_active';
      let statusFilter = '';
      if (statusParam === 'pending') {
        statusFilter = ` AND i.item_status = 'pending'`;
      } else if (statusParam === 'in_preparation') {
        statusFilter = ` AND i.item_status = 'in_preparation'`;
      } else {
        statusFilter = ` AND i.item_status IN ('pending', 'in_preparation')`;
      }

      // فلتر وقت دورة الشراء المحددة (Cutoff Time بتوقيت القاهرة) مثال: "14:00"
      let cutoffFilter = '';
      if (req.query.cutoffTime && String(req.query.cutoffTime).includes(':')) {
        params.push(req.query.cutoffTime);
        cutoffFilter = ` AND ((o.created_at AT TIME ZONE 'Africa/Cairo')::time <= $${params.length}::time)`;
      }

      // فلترة الفترة الزمنية (من تاريخ / إلى تاريخ بتوقيت القاهرة شاملةً ليوم الانتهاء بالكامل)
      let dateFilter = '';
      if (req.query.dateFrom) {
        params.push(req.query.dateFrom);
        dateFilter += ` AND (o.created_at AT TIME ZONE 'Africa/Cairo')::date >= $${params.length}::date`;
      }
      if (req.query.dateTo) {
        params.push(req.query.dateTo);
        dateFilter += ` AND (o.created_at AT TIME ZONE 'Africa/Cairo')::date <= $${params.length}::date`;
      }

      const query = `
        SELECT i.medication_name, i.unit_type, COALESCE(i.item_type, 'medication') as item_type,
               CASE 
                 WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL 
                 THEN o.delivery_target_branch_id 
                 ELSE o.branch_id 
               END as branch_id,
               CASE 
                 WHEN o.delivery_type = 'other_branch_pickup' 
                 THEN COALESCE(tb.name, o.delivery_target_branch, b.name) 
                 ELSE b.name 
               END as branch_name,
               SUM(i.quantity) as total_requested_qty,
               COUNT(DISTINCT o.id) as orders_count,
               MAX(CASE 
                 WHEN COALESCE(i.image_url, o.medication_image_url) IS NULL OR COALESCE(i.image_url, o.medication_image_url) = '' THEN NULL
                 WHEN COALESCE(i.image_url, o.medication_image_url) LIKE 'http%' THEN COALESCE(i.image_url, o.medication_image_url)
                 ELSE ('/api/outstock/order-items/' || i.id || '/image')
               END) as medication_image_url,
               MAX(NULLIF(i.item_link, '')) as item_link,
               json_agg(json_build_object(
                 'itemId', i.id,
                 'orderId', o.id,
                 'orderNumber', o.order_number,
                 'orderType', COALESCE(o.order_type, 'customer'),
                 'orderTypeLabel', CASE WHEN o.order_type = 'branch' THEN 'طلب رصيد للفرع (عجز رفوف)' ELSE 'طلب عميل نقدي' END,
                 'deliveryType', o.delivery_type,
                 'isTransferred', CASE WHEN o.delivery_type = 'other_branch_pickup' THEN true ELSE false END,
                 'sourceBranchId', o.branch_id,
                 'sourceBranchName', b.name,
                 'targetBranchId', o.delivery_target_branch_id,
                 'targetBranchName', COALESCE(tb.name, o.delivery_target_branch),
                 'responsiblePharmacist', COALESCE(o.responsible_pharmacist, 'الصيدلي المسؤول'),
                 'branchRequestReason', o.branch_request_reason,
                 'pharmacistNotes', COALESCE(o.customer_notes, i.notes, ''),
                 'urgencyLevel', CASE WHEN o.customer_notes ILIKE '%عاجل%' OR i.notes ILIKE '%عاجل%' THEN 'urgent' ELSE 'normal' END,
                 'medicationName', i.medication_name,
                 'quantity', i.quantity,
                 'originalQuantity', COALESCE(i.original_quantity, i.quantity),
                 'unitPrice', i.unit_price,
                 'unitType', i.unit_type,
                 'itemStatus', i.item_status,
                 'itemType', COALESCE(i.item_type, 'medication'),
                 'procurementNotes', i.procurement_notes,
                 'createdAt', o.created_at,
                 'sentToProcurementAt', COALESCE(i.sent_to_procurement_at, o.created_at),
                 'customerName', CASE WHEN o.order_type = 'branch' THEN 'طلب خاص برصيد الفرع' ELSE 'طلب عميل نقدي' END,
                 'hasImage', (COALESCE(i.image_url, o.medication_image_url) IS NOT NULL AND COALESCE(i.image_url, o.medication_image_url) <> ''),
                 'imageUrl', CASE 
                   WHEN i.image_url IS NULL OR i.image_url = '' THEN NULL
                   WHEN i.image_url LIKE 'http%' THEN i.image_url
                   ELSE ('/api/outstock/order-items/' || i.id || '/image')
                 END,
                 'itemLink', i.item_link,
                 'medicationImageUrl', CASE 
                   WHEN COALESCE(i.image_url, o.medication_image_url) IS NULL OR COALESCE(i.image_url, o.medication_image_url) = '' THEN NULL
                   WHEN COALESCE(i.image_url, o.medication_image_url) LIKE 'http%' THEN COALESCE(i.image_url, o.medication_image_url)
                   ELSE ('/api/outstock/order-items/' || i.id || '/image')
                 END
               )) as item_details
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_branches tb ON o.delivery_target_branch_id = tb.id
        WHERE COALESCE(i.pruned_from_bill, false) = false
          AND o.order_status NOT IN ('delivered', 'cancelled', 'returned', 'all_returned')
        ${statusFilter}
        ${branchFilter}
        ${categoryFilter}
        ${cutoffFilter}
        ${dateFilter}
        GROUP BY i.medication_name, i.unit_type, COALESCE(i.item_type, 'medication'),
                 CASE 
                   WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL 
                   THEN o.delivery_target_branch_id 
                   ELSE o.branch_id 
                 END,
                 CASE 
                   WHEN o.delivery_type = 'other_branch_pickup' 
                   THEN COALESCE(tb.name, o.delivery_target_branch, b.name) 
                   ELSE b.name 
                 END
        ORDER BY MAX(o.created_at) DESC, total_requested_qty DESC
      `;

      const result = await db.query(query, params);

      // استخراج أعلى خصم ومورد مطابق لكل صنف مجمع (Supplier Best-Price Matcher غير حساس لحالة الأحرف)
      const uniqueMedNames = [...new Set((result.rows || []).map(r => String(r.medication_name || '').trim().toLowerCase()).filter(Boolean))];
      const bestSuppliersMap = new Map();

      if (uniqueMedNames.length > 0) {
        try {
          const suppDiscRes = await db.query(`
            SELECT DISTINCT ON (LOWER(TRIM(itm.medication_name)))
              LOWER(TRIM(itm.medication_name)) as med_key,
              TRIM(itm.medication_name) as medication_name,
              s.id as supplier_id,
              s.name as supplier_name,
              s.supplier_code,
              itm.discount_percent,
              itm.unit_price,
              COALESCE(itm.public_price, itm.unit_price * 1.25) as public_price,
              (COALESCE(itm.public_price, itm.unit_price * 1.25) - itm.unit_price) as savings_per_pack
            FROM public.outstock_supplier_invoice_items itm
            JOIN public.outstock_supplier_invoices i ON itm.invoice_id = i.id
            JOIN public.outstock_suppliers s ON i.supplier_id = s.id
            WHERE LOWER(TRIM(itm.medication_name)) = ANY($1) AND itm.discount_percent > 0
            ORDER BY LOWER(TRIM(itm.medication_name)), itm.discount_percent DESC
          `, [uniqueMedNames]);

          suppDiscRes.rows.forEach(r => {
            bestSuppliersMap.set(r.med_key, {
              supplierId: r.supplier_id,
              supplierName: r.supplier_name,
              supplierCode: r.supplier_code,
              discountPercent: parseFloat(Number(r.discount_percent || 0).toFixed(2)),
              unitPrice: parseFloat(Number(r.unit_price || 0).toFixed(2)),
              publicPrice: parseFloat(Number(r.public_price || 0).toFixed(2)),
              savingsPerPack: parseFloat(Number(r.savings_per_pack || 0).toFixed(2))
            });
          });
        } catch (e) {
          console.warn('[Supplier Best-Price Matcher query warning]:', e.message);
        }
      }

      // إرفاق بيانات المورد الأفضل بكل صنف مجمع
      const aggregatedWithBestSupplier = (result.rows || []).map(row => {
        const key = String(row.medication_name || '').trim().toLowerCase();
        return {
          ...row,
          bestSupplierMatch: bestSuppliersMap.get(key) || null
        };
      });

      // استخراج قائمة الطلبات الفردية التفصيلية (Individual Branch Requests)
      const individualOrders = [];
      aggregatedWithBestSupplier.forEach(group => {
        (group.item_details || []).forEach(d => {
          individualOrders.push({
            ...d,
            medicationName: group.medication_name,
            unitType: group.unit_type,
            itemType: group.item_type,
            branchId: group.branch_id,
            branchName: group.branch_name,
            bestSupplierMatch: group.bestSupplierMatch
          });
        });
      });
      individualOrders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

      res.json({
        success: true,
        aggregated: aggregatedWithBestSupplier,
        individualOrders,
        totalItemsCount: individualOrders.length
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── إعدادات وتثبيت مواعيد دورات المشتريات الافتراضية ────────────────────────
  app.get('/api/outstock/procurement/cycles-config', authMiddleware, async (req, res) => {
    try {
      const row = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'procurement_cycles_config'");
      const config = row.rows[0]?.setting_value || {
        morningCutoff: '14:00',
        eveningCutoff: '22:00',
        updatedAt: null,
        updatedBy: null
      };
      res.json({ success: true, config });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/cycles-config', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const canConfigure = user.role === 'owner' || user.role === 'procurement_manager' || user.isProcurementManager || user.isOwner;
      if (!canConfigure) {
        return res.status(403).json({ success: false, error: 'غير مصرح - تعديل وتثبيت أوقات الدورات متاح للمالك ومدير المشتريات فقط' });
      }

      const { morningCutoff = '14:00', eveningCutoff = '22:00' } = req.body || {};
      const replierName = await resolveEmployeeCleanName(db, user, 'إدارة المشتريات');

      const configData = {
        morningCutoff: String(morningCutoff).trim(),
        eveningCutoff: String(eveningCutoff).trim(),
        updatedAt: new Date().toISOString(),
        updatedBy: replierName
      };

      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('procurement_cycles_config', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(configData)]);

      broadcastOutstock('outstock:cycles_config_updated', { config: configData });

      res.json({
        success: true,
        message: 'تم حفظ وتثبيت مواعيد الدورات الافتراضية بنجاح ⏰',
        config: configData
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── استيراد مجمع لقاعدة بيانات عملاء المجموعة (Excel / CSV Bulk Import) ──
  app.post('/api/outstock/customers/bulk-import', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      if (user.role !== 'owner' && !user.isOwner && user.role !== 'procurement_manager') {
        return res.status(403).json({ success: false, error: 'غير مصرح - استيراد قاعدة بيانات العملاء متاح للمالك فقط' });
      }

      const { customers = [] } = req.body || {};
      if (!Array.isArray(customers) || customers.length === 0) {
        return res.status(400).json({ success: false, error: 'قائمة بيانات العملاء فارغة' });
      }

      let imported = 0;
      let updated = 0;
      let skipped = 0;

      for (const c of customers) {
        const fullName = String(c.fullName || c.name || '').trim();
        let phone = String(c.whatsappPhone || c.phone || '').replace(/\D/g, '').trim();
        if (phone.startsWith('20') && phone.length === 12) phone = phone.slice(1);
        if (phone.startsWith('0020') && phone.length === 14) phone = phone.slice(3);

        if (!fullName || phone.length < 10) {
          skipped++;
          continue;
        }

        const landline = c.landlinePhone || c.landline || null;
        const branchId = c.primaryBranchId || c.branchId || 'main';
        const address = c.address || null;
        const notes = c.notes || null;
        const zone = c.zone || null;
        const code = c.customerCode || `CUST-${phone.slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
        const custId = `c_${Date.now()}_${Math.random().toString(36).substr(2, 7)}`;

        const insertRes = await db.query(`
          INSERT INTO public.outstock_customers (
            id, customer_code, full_name, whatsapp_phone, landline_phone, address, primary_branch_id, notes, zone, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          ON CONFLICT (whatsapp_phone) DO UPDATE SET
            full_name = EXCLUDED.full_name,
            address = COALESCE(EXCLUDED.address, public.outstock_customers.address),
            primary_branch_id = COALESCE(EXCLUDED.primary_branch_id, public.outstock_customers.primary_branch_id),
            zone = COALESCE(EXCLUDED.zone, public.outstock_customers.zone),
            notes = COALESCE(EXCLUDED.notes, public.outstock_customers.notes),
            updated_at = CURRENT_TIMESTAMP
          RETURNING (xmax = 0) AS is_inserted
        `, [custId, code, fullName, phone, landline, address, branchId, notes, zone]);

        if (insertRes.rows[0]?.is_inserted) {
          imported++;
        } else {
          updated++;
        }
      }

      broadcastOutstock('outstock:customers_updated', { count: imported + updated });
      res.json({
        success: true,
        message: `تم استيراد ${imported} عميل جديد وتحديث ${updated} عميل بنجاح (${skipped} تم تخطيهم لعدم اكتمال البيانات)`,
        imported,
        updated,
        skipped
      });
    } catch (err) {
      console.error('[OutStock Bulk Import Customers Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحويل وتصحيح نوع الصنف بين دوائي ومستحضرات تجميل ونقله بين شاشة المشتريات ومسؤول التجميل
  app.post('/api/outstock/procurement/convert-item-type', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const canConvert = user.role === 'owner' ||
        user.role === 'procurement_manager' ||
        user.role === 'procurement_cosmetics' ||
        user.role === 'cosmetics_officer' ||
        user.role === 'procurement' ||
        user.role === 'procurement_officer' ||
        user.username === 'admin-stock' ||
        user.permissions?.can_change_status;
      if (!canConvert) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية تعديل تصنيف الأصناف' });
      }

      const { itemIds, branchId, medicationName, targetItemType, updateCatalog = true } = req.body || {};

      if (!medicationName || !targetItemType) {
        return res.status(400).json({ success: false, error: 'اسم الصنف والتصنيف الجديد مطلوبان' });
      }

      const cleanTargetType = normalizeOutstockItemType(targetItemType);
      const typeLabelAr = cleanTargetType === 'cosmetics'
        ? 'مستحضرات تجميل'
        : (cleanTargetType === 'medical_supplies'
          ? 'مستلزمات طبية'
          : (cleanTargetType === 'paperwork' ? 'ورقيات' : 'صنف دوائي'));
      const targetCatalogCategory = cleanTargetType === 'cosmetics'
        ? 'مستحضرات تجميل'
        : (cleanTargetType === 'medical_supplies'
          ? 'المستلزمات الطبية'
          : (cleanTargetType === 'paperwork' ? 'الورقيات والمطبوعات' : 'أدوية'));
      const targetCatalogDept = cleanTargetType === 'cosmetics'
        ? 'مستحضرات تجميل'
        : (cleanTargetType === 'medical_supplies'
          ? 'مستلزمات طبية'
          : (cleanTargetType === 'paperwork' ? 'ورقيات' : 'أدوية'));
      const replierName = await resolveEmployeeCleanName(db, user, 'إدارة المشتريات');

      let updatedCount = 0;
      let affectedBranchIds = new Set();
      if (branchId) affectedBranchIds.add(branchId);

      // 1. تحديث بنود الطلبات المعلقة في outstock_order_items
      if (Array.isArray(itemIds) && itemIds.length > 0) {
        const updateRes = await db.query(
          `UPDATE public.outstock_order_items
           SET item_type = $1,
               procurement_notes = CASE 
                 WHEN procurement_notes IS NULL OR procurement_notes = '' THEN $2
                 ELSE procurement_notes || E'\n' || $2
               END,
               notes = CASE 
                 WHEN notes IS NULL OR notes = '' THEN $2
                 ELSE notes || E'\n' || $2
               END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($3)
           RETURNING id, order_id`,
          [
            cleanTargetType,
            `[تم تصحيح نوع الصنف إلى (${typeLabelAr}) ونقله بواسطة ${replierName}]`,
            itemIds
          ]
        );
        updatedCount = updateRes.rowCount || 0;
      } else {
        const params = [medicationName];
        let branchClause = '';
        if (branchId && branchId !== 'all') {
          params.push(branchId);
          branchClause = `AND (o.branch_id = $2 OR o.delivery_target_branch_id = $2)`;
        }

        const updateRes = await db.query(
          `UPDATE public.outstock_order_items i
           SET item_type = '${cleanTargetType}',
               procurement_notes = CASE 
                 WHEN i.procurement_notes IS NULL OR i.procurement_notes = '' THEN '[تم تصحيح نوع الصنف إلى (${typeLabelAr}) ونقله بواسطة ${replierName}]'
                 ELSE i.procurement_notes || E'\n[تم تصحيح نوع الصنف إلى (${typeLabelAr}) ونقله بواسطة ${replierName}]'
               END,
               notes = CASE 
                 WHEN i.notes IS NULL OR i.notes = '' THEN '[تم تصحيح نوع الصنف إلى (${typeLabelAr}) ونقله بواسطة ${replierName}]'
                 ELSE i.notes || E'\n[تم تصحيح نوع الصنف إلى (${typeLabelAr}) ونقله بواسطة ${replierName}]'
               END,
               updated_at = CURRENT_TIMESTAMP
           FROM public.outstock_orders o
           WHERE i.order_id = o.id AND (i.medication_name ILIKE $1 OR i.medication_name = $1) AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation')
           ${branchClause}
           RETURNING i.id, o.branch_id`,
          params
        );
        updatedCount = updateRes.rowCount || 0;
        (updateRes.rows || []).forEach(r => { if (r.branch_id) affectedBranchIds.add(r.branch_id); });
      }

      // 2. تحديث كتالوج الأدوية والمستحضرات الرئيسي وجدول النواقص لتصحيح التصنيف التلقائي مستقبلاً
      if (updateCatalog !== false) {
        try {
          await db.query(
            `UPDATE public.outstock_medications
             SET item_type = $1,
                 category = $2,
                 department = $3,
                 updated_at = CURRENT_TIMESTAMP
             WHERE LOWER(TRIM(trade_name_ar)) = LOWER(TRIM($4))
                OR LOWER(TRIM(trade_name_en)) = LOWER(TRIM($4))`,
            [cleanTargetType, targetCatalogCategory, targetCatalogDept, medicationName]
          );
          await db.query(
            `UPDATE public.outstock_deficiencies
             SET item_type = $1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE LOWER(TRIM(medication_name)) = LOWER(TRIM($2))`,
            [cleanTargetType, medicationName]
          );
        } catch (catErr) {
          console.warn('[Convert Item Type Catalog Update Warn]:', catErr.message);
        }
      }

      // 3. تسجيل في سجل التدقيق
      try {
        await db.query(
          `INSERT INTO public.outstock_audit_logs (user_id, username, action, entity_type, entity_id, details, created_at)
           VALUES ($1, $2, 'CONVERT_ITEM_TYPE', 'order_item', $3, $4, CURRENT_TIMESTAMP)`,
          [
            user.id || null,
            user.username || 'procurement',
            medicationName,
            JSON.stringify({
              medicationName,
              targetItemType: cleanTargetType,
              typeLabelAr,
              updatedCount,
              branchId,
              convertedBy: replierName
            })
          ]
        );
      } catch (_) { /* intentional: safe fallback */ }

      // 4. بث لحظي عبر Socket.io لكافة شاشات المشتريات ومسؤولي التجميل والفروع
      broadcastOutstock('outstock:item_type_converted', {
        medicationName,
        targetItemType: cleanTargetType,
        typeLabelAr,
        branchId,
        updatedCount,
        convertedBy: replierName,
        convertedAt: new Date().toISOString()
      });
      broadcastOutstock('outstock:order_created', { branchId });
      broadcastOutstock('outstock:items_status_updated', { branchId, medicationName });

      res.json({
        success: true,
        message: `تم تحويل نوع الصنف (${medicationName}) إلى (${typeLabelAr}) بنجاح ونقله للقسم المختص`,
        targetItemType: cleanTargetType,
        typeLabelAr,
        updatedCount
      });
    } catch (err) {
      console.error('[Convert Item Type Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // اتخاذ قرار من المشتريات (توفير / عدم توفر بالسوق / تعديل كمية وملاحظات)
  app.post('/api/outstock/procurement/item-action', authMiddleware, async (req, res) => {
    try {
      const isOwnerOrMgr = req.outstockUser.role === 'owner' ||
        req.outstockUser.role === 'procurement_manager' ||
        req.outstockUser.role === 'outstock_procurement_manager' ||
        req.outstockUser.isProcurementManager ||
        req.outstockUser.isOwner ||
        req.outstockUser.username === 'saif' ||
        req.outstockUser.username === 'admin-stock';

      if (!isOwnerOrMgr && req.outstockUser.permissions?.can_change_status === false) {
        return res.status(403).json({ success: false, error: 'غير مصرح - تم إلغاء صلاحية اتخاذ القرار وتوريد الأصناف وتغيير الحالات لحسابك' });
      }

      const { branchId, medicationName, unitType, action, notes, itemIds, modifiedQuantity, itemAdjustments, substitutes } = req.body || {};
      // action: 'available' أو 'unavailable'

      if (!branchId || !medicationName || !action) {
        return res.status(400).json({ success: false, error: 'الفرع واسم الصنف والإجراء مطلوبان' });
      }

      const replierName = await resolveEmployeeCleanName(db, req.outstockUser, 'إدارة المشتريات والتوريدات');

      const actionResult = await executeSingleItemProcurementAction(db, {
        branchId,
        medicationName,
        unitType: unitType || 'pack',
        action,
        notes: notes || '',
        itemIds,
        modifiedQuantity,
        itemAdjustments,
        replierName,
        substitutes: Array.isArray(substitutes) ? substitutes : []
      });

      if (!actionResult.success) {
        return res.status(404).json({ success: false, error: actionResult.error });
      }

      // ⚡ بث فوري عبر Socket.io لكافة الفروع المتأثرة والمالك والمشتريات
      for (const bId of actionResult.affectedBranchIds) {
        const itemUpdatePayload = {
          branchId: bId,
          medicationName,
          unitType,
          action,
          count: actionResult.itemsToUpdate.length,
          repliedBy: replierName,
          repliedAt: new Date().toISOString(),
          modifiedCount: actionResult.modified.length,
          suppliedCount: actionResult.supplied.length,
          unavailableCount: actionResult.unavailable.length,
          inPreparationCount: (actionResult.inPreparation || []).length
        };
        broadcastOutstock('outstock:item_status_updated', itemUpdatePayload);
        broadcastOutstock('outstock:items_status_updated', itemUpdatePayload);
        broadcastOutstock('outstock:branch_order_replied', itemUpdatePayload);
        broadcastOutstock('outstock:refresh_notifications', { branchId: bId });
      }

      // 📱 إرسال تقرير الواتساب لفرع الصيدلية تلقائياً (المتطلبان 19 و 20)
      const waReport = await sendProcurementDecisionWhatsAppToBranch({
        db,
        branchId,
        replierName,
        suppliedItems: actionResult.supplied,
        unavailableItems: actionResult.unavailable,
        modifiedItems: actionResult.modified,
        hasPendingItems: Boolean(actionResult.hasPendingItems)
      });

      let resMsg = 'تم تطبيق قرار المشتريات بنجاح';
      if (action === 'available') {
        if (actionResult.modified.length > 0) {
          resMsg = 'تم اعتماد تعديل الكمية وتوفيرها وإرسالها لرصيد الفرع وإشعار الواتساب';
        } else {
          resMsg = 'تم توفير الصنف بنجاح وإرساله لرصيد الفرع وإشعار الواتساب';
        }
      } else if (action === 'unavailable') {
        resMsg = 'تم شطب الصنف لعدم التوفر بالسوق وتحويله للنواقص وإشعار الفرع عبر الواتساب';
      } else if (action === 'in_preparation') {
        resMsg = 'تم وضع الصنف قيد التجهيز والتوريد من المشتريات بنجاح 🚚';
      }

      res.json({
        success: true,
        message: resMsg,
        whatsAppSent: Boolean(waReport?.success),
        whatsAppPhone: waReport?.phone || null,
        suppliedCount: actionResult.supplied.length,
        modifiedCount: actionResult.modified.length,
        unavailableCount: actionResult.unavailable.length,
        inPreparationCount: (actionResult.inPreparation || []).length
      });
    } catch (err) {
      console.error('[OutStock Item Action Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال دفعة قرارات مجمعة من المشتريات وتوحيد رسائل الواتساب لكل فرع
  app.post('/api/outstock/procurement/batch-item-actions', authMiddleware, async (req, res) => {
    try {
      const isCosmeticsRole = ['cosmetics_officer', 'outstock_cosmetics_officer', 'procurement_cosmetics'].includes(req.outstockUser.role) || req.outstockUser.permissions?.category_scope === 'cosmetics';
      const isProcRole = ['owner', 'admin', 'developer', 'procurement_manager', 'procurement_officer', 'procurement', 'procurement_team'].includes(req.outstockUser.role);
      const canChange = isProcRole || isCosmeticsRole || req.outstockUser.permissions?.can_change_status;
      if (!canChange) {
        return res.status(403).json({ success: false, error: 'غير مصرح - ليس لديك صلاحية اتخاذ قرار بشأن الأصناف' });
      }

      const { actions } = req.body || {};
      if (!Array.isArray(actions) || actions.length === 0) {
        return res.status(400).json({ success: false, error: 'قائمة القرارات مطلوبة' });
      }

      const replierName = await resolveEmployeeCleanName(db, req.outstockUser, 'إدارة المشتريات والتوريدات');
      const allAffectedBranchIds = new Set();
      // تجميع البنود لكل فرع لإرسال رسالة واتساب واحدة موحدة لكل صيدلية
      const branchSummaryMap = new Map();

      let successCount = 0;

      for (const act of actions) {
        if (!act.branchId || !act.medicationName || !act.action) continue;

        const actionResult = await executeSingleItemProcurementAction(db, {
          branchId: act.branchId,
          medicationName: act.medicationName,
          unitType: act.unitType || 'pack',
          action: act.action,
          notes: act.notes || '',
          itemIds: act.itemIds || null,
          modifiedQuantity: act.modifiedQuantity || null,
          itemAdjustments: act.itemAdjustments || null,
          replierName,
          substitutes: Array.isArray(act.substitutes) ? act.substitutes : []
        });

        if (actionResult.success) {
          successCount++;
          (actionResult.affectedBranchIds || []).forEach(b => allAffectedBranchIds.add(b));

          if (!branchSummaryMap.has(act.branchId)) {
            branchSummaryMap.set(act.branchId, {
              supplied: [],
              unavailable: [],
              modified: [],
              hasPendingItems: false
            });
          }
          const bSummary = branchSummaryMap.get(act.branchId);
          bSummary.supplied.push(...actionResult.supplied);
          bSummary.unavailable.push(...actionResult.unavailable);
          bSummary.modified.push(...actionResult.modified);
          if (actionResult.hasPendingItems) {
            bSummary.hasPendingItems = true;
          }
        }
      }

      // ⚡ بث التحديثات اللحظية لجميع الفروع المتأثرة
      for (const bId of allAffectedBranchIds) {
        const itemUpdatePayload = {
          branchId: bId,
          batchCount: successCount,
          repliedBy: replierName,
          repliedAt: new Date().toISOString()
        };
        broadcastOutstock('outstock:item_status_updated', itemUpdatePayload);
        broadcastOutstock('outstock:items_status_updated', itemUpdatePayload);
        broadcastOutstock('outstock:branch_order_replied', itemUpdatePayload);
        broadcastOutstock('outstock:refresh_notifications', { branchId: bId });
      }

      // 📱 إرسال تقرير واتساب موحد لكل فرع يحتوي على كافة أصناف الدفعة
      const waReports = [];
      for (const [bId, summary] of branchSummaryMap.entries()) {
        try {
          const waRes = await sendProcurementDecisionWhatsAppToBranch({
            db,
            branchId: bId,
            replierName,
            suppliedItems: summary.supplied,
            unavailableItems: summary.unavailable,
            modifiedItems: summary.modified,
            hasPendingItems: Boolean(summary.hasPendingItems)
          });
          waReports.push({ branchId: bId, ...waRes });
        } catch (waErr) {
          console.warn(`[Batch WA Warn] Failed to send to branch ${bId}:`, waErr.message);
        }
      }

      res.json({
        success: true,
        message: `تم اعتماد وتطبيق (${successCount}) قرار بنجاح وإرسال تقارير الواتساب للفروع`,
        processedCount: successCount,
        waReports
      });
    } catch (err) {
      console.error('[OutStock Batch Item Actions Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // متابعة تسليم الأصناف بالفروع (تشمل الأصناف المتوفرة بانتظار التسليم والمسلّمة)
  app.get('/api/outstock/procurement/delivery-tracking', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const { branchId, status = 'all', category, itemType, dateFrom, dateTo } = req.query;

      const accessFlags = resolveUserOutstockAccessFlags(user, req.query);
      const catFilterVal = accessFlags.isCosmeticsOfficer ? 'cosmetics' : (category || itemType || null);

      let itemStatusCondition = `(i.item_status = 'available_by_procurement' OR i.item_status = 'delivered')`;
      if (status === 'pending') {
        itemStatusCondition = `i.item_status = 'available_by_procurement'`;
      } else if (status === 'delivered') {
        itemStatusCondition = `i.item_status = 'delivered'`;
      }

      let extraWhere = '';
      const params = [];

      if (branchId && branchId !== 'all') {
        params.push(branchId);
        extraWhere += ` AND b.id = $${params.length}`;
      }

      extraWhere += buildItemTypeSqlFilter('i.item_type', catFilterVal, accessFlags);

      if (dateFrom) {
        params.push(dateFrom);
        extraWhere += ` AND COALESCE(i.procurement_replied_at, o.created_at) >= $${params.length}::date`;
      }
      if (dateTo) {
        params.push(dateTo);
        extraWhere += ` AND COALESCE(i.procurement_replied_at, o.created_at) <= ($${params.length}::date + INTERVAL '1 day')`;
      }

      const result = await db.query(`
        SELECT b.id as branch_id, b.name as branch_name,
               COUNT(DISTINCT CASE WHEN i.item_status = 'available_by_procurement' THEN o.id END) as pending_delivery_orders,
               COUNT(DISTINCT CASE WHEN i.item_status = 'delivered' THEN o.id END) as delivered_orders_count,
               COALESCE(SUM(CASE WHEN i.item_status = 'available_by_procurement' THEN i.quantity ELSE 0 END), 0) as undelivered_items_count,
               COALESCE(SUM(CASE WHEN i.item_status = 'delivered' THEN i.quantity ELSE 0 END), 0) as delivered_items_count,
               COALESCE(json_agg(json_build_object(
                 'itemId', i.id,
                 'orderId', o.id,
                 'orderNumber', o.order_number,
                 'orderType', COALESCE(o.order_type, 'customer'),
                 'customerName', CASE WHEN o.order_type = 'branch' THEN 'طلب خاص برصيد الفرع' ELSE COALESCE(c.full_name, 'عميل نقدي') END,
                 'customerPhone', CASE WHEN o.order_type = 'branch' THEN 'الفرع' ELSE COALESCE(c.whatsapp_phone, '') END,
                 'createdAt', o.created_at,
                 'sentToProcurementAt', COALESCE(i.sent_to_procurement_at, o.created_at),
                 'procurementRepliedAt', i.procurement_replied_at,
                 'procurementRepliedBy', i.procurement_replied_by,
                 'deliveredAt', CASE 
                   WHEN COALESCE(i.pruned_from_bill, false) = true OR i.item_status IN ('unavailable_in_market', 'unavailable', 'cancelled_by_customer', 'returned')
                   THEN NULL 
                   ELSE COALESCE(i.delivered_at, o.delivered_at) 
                 END,
                 'itemDeliveredAt', i.delivered_at,
                 'is_item_delivered', (COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered'),
                 'isItemDelivered', (COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered'),
                 'deliveredBy', CASE 
                   WHEN COALESCE(i.pruned_from_bill, false) = true OR i.item_status IN ('unavailable_in_market', 'unavailable', 'cancelled_by_customer', 'returned')
                   THEN NULL 
                   ELSE COALESCE(i.delivered_by, o.delivered_by_name) 
                 END,
                 'medicationName', i.medication_name,
                 'quantity', i.quantity,
                 'unitType', i.unit_type,
                 'itemStatus', i.item_status,
                 'itemType', COALESCE(i.item_type, 'medication')
               )) FILTER (WHERE o.id IS NOT NULL AND i.id IS NOT NULL), '[]') as items
        FROM public.outstock_branches b
        LEFT JOIN public.outstock_orders o ON b.id = (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) AND o.order_status <> 'cancelled'
        LEFT JOIN public.outstock_order_items i ON o.id = i.order_id AND ${itemStatusCondition}
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE 1=1 ${extraWhere}
        GROUP BY b.id, b.name
        ORDER BY pending_delivery_orders DESC
      `, params);

      res.json({ success: true, tracking: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // شاشة الأصناف غير المتوفرة وإشعار الفرع عند توفرها مع استرجاع العملاء
  app.get('/api/outstock/procurement/unavailable-items', authMiddleware, async (req, res) => {
    try {
      const { search = '', branchId = '', category = '', category_scope = '', categoryScope = '', itemType = '' } = req.query || {};
      const accessFlags = resolveUserOutstockAccessFlags(req.outstockUser, req.query);
      const requestedCategory = category || itemType || category_scope || categoryScope || 'all';

      let whereClause = `WHERE d.status = 'market_shortage'`;
      const queryParams = [];

      // فرض عزل التصنيف الصارم (مسؤول التجميل يرى مستحضرات التجميل فقط + احترام صلاحية المستلزمات الطبية)
      const resolvedItemTypeExpr = `COALESCE(NULLIF(d.item_type, ''), NULLIF(oi.item_type, ''), 'medication')`;
      whereClause += buildItemTypeSqlFilter(resolvedItemTypeExpr, requestedCategory, accessFlags);

      if (branchId && branchId !== 'all') {
        queryParams.push(branchId);
        whereClause += ` AND (d.branch_id = $${queryParams.length} OR d.branch_id = 'all')`;
      }

      if (search && String(search).trim()) {
        queryParams.push(`%${String(search).trim()}%`);
        whereClause += ` AND (d.medication_name ILIKE $${queryParams.length} OR COALESCE(b.name, '') ILIKE $${queryParams.length} OR COALESCE(d.barcode, '') ILIKE $${queryParams.length})`;
      }

      const result = await db.query(`
        SELECT MAX(TRIM(d.medication_name)) as medication_name,
               COALESCE(NULLIF(LOWER(d.unit_type), ''), 'pack') as unit_type,
               d.branch_id,
               ${resolvedItemTypeExpr} as item_type,
               COALESCE(b.name, CASE WHEN d.branch_id = 'all' THEN 'كافة الفروع / الإدارة العامة' ELSE 'الفرع الرئيسي' END) as branch_name,
               MAX(d.barcode) as barcode,
               MAX(d.notes) as notes,
               MAX(d.source) as source,
               MAX(d.created_at) as created_at,
               COUNT(c.id) as customers_waiting_count,
               COUNT(DISTINCT oi.order_id)::int as orders_count,
               SUM(COALESCE(d.requested_quantity, 1)) as total_wanted_qty,
               COALESCE(
                 json_agg(
                   json_build_object(
                     'deficiencyId', d.id,
                     'customerId', c.id,
                     'customerName', c.full_name,
                     'customerPhone', c.whatsapp_phone,
                     'customerAddress', c.address,
                     'requestedQuantity', d.requested_quantity,
                     'createdAt', d.created_at,
                     'notes', d.notes,
                     'orderId', oi.order_id,
                     'itemType', ${resolvedItemTypeExpr}
                   )
                 ) FILTER (WHERE c.id IS NOT NULL),
                 '[]'::json
               ) as waiting_customers
        FROM public.outstock_deficiencies d
        LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
        LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON d.customer_id = c.id
        ${whereClause}
        GROUP BY LOWER(TRIM(d.medication_name)), COALESCE(NULLIF(LOWER(d.unit_type), ''), 'pack'), d.branch_id, b.name, ${resolvedItemTypeExpr}
        ORDER BY customers_waiting_count DESC, total_wanted_qty DESC
      `, queryParams);

      const rows = result.rows || [];
      const uniqueMedKeys = new Set();
      let totalOrdersCount = 0;
      let totalWantedQty = 0;
      for (const r of rows) {
        const mk = String(r.medication_name || '').trim().toLowerCase();
        if (mk) uniqueMedKeys.add(mk);
        totalOrdersCount += parseInt(r.orders_count || r.customers_waiting_count || 0, 10) || 0;
        totalWantedQty += parseInt(r.total_wanted_qty || 0, 10) || 0;
      }

      res.json({
        success: true,
        unavailableItems: rows,
        summary: {
          uniqueMedicationsCount: uniqueMedKeys.size,
          totalBranchRows: rows.length,
          totalOrdersCount,
          totalWantedQty
        }
      });
    } catch (err) {
      console.error('Fetch unavailable items error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تسجيل صنف ناقص يدوياً من إدارة المشتريات
  app.post('/api/outstock/procurement/unavailable-items', authMiddleware, async (req, res) => {
    try {
      const {
        medicationName,
        medication_name,
        barcode = null,
        unitType,
        unit_type = 'pack',
        requestedQuantity,
        requested_quantity = 1,
        branchId,
        branch_id = 'all',
        notes = null,
        itemType,
        item_type
      } = req.body || {};

      const resolvedName = medicationName || medication_name;
      if (!resolvedName || !String(resolvedName).trim()) {
        return res.status(400).json({ success: false, error: 'اسم الصنف أو الدواء مطلوب' });
      }

      const accessFlags = resolveUserOutstockAccessFlags(req.outstockUser, req.query);
      const cleanMedName = String(resolvedName).trim();
      const cleanQty = Math.max(1, parseInt(requestedQuantity ?? requested_quantity ?? 1, 10) || 1);
      const cleanUnit = (unitType || unit_type) === 'strip' ? 'strip' : 'pack';
      const rawBranch = branchId ?? branch_id;
      const cleanBranch = rawBranch && String(rawBranch).trim() ? String(rawBranch).trim() : 'all';
      const cleanBarcode = barcode && String(barcode).trim() ? String(barcode).trim() : null;
      const cleanNotes = notes && String(notes).trim() ? String(notes).trim() : null;
      const cleanItemType = accessFlags.isCosmeticsOfficer
        ? 'cosmetics'
        : normalizeOutstockItemType(itemType || item_type || 'medication');
      const registeredBy = req.user?.full_name || req.user?.name || req.user?.username || 'مسؤول المشتريات';

      const defId = 'def_man_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

      await db.query(`
        INSERT INTO public.outstock_deficiencies (
          id, branch_id, medication_name, unit_type, requested_quantity,
          status, barcode, notes, registered_by, source, item_type, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          'market_shortage', $6, $7, $8, 'manual', $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `, [defId, cleanBranch, cleanMedName, cleanUnit, cleanQty, cleanBarcode, cleanNotes, registeredBy, cleanItemType]);

      // بث عبر السوكيت لإشعار شاشات المشتريات والفروع
      broadcastOutstock('outstock:unavailable_items_updated', {
        medicationName: cleanMedName,
        branchId: cleanBranch,
        unitType: cleanUnit,
        requestedQuantity: cleanQty,
        itemType: cleanItemType
      });

      res.json({
        success: true,
        message: 'تم تسجيل الصنف الناقص بالسوق بنجاح',
        deficiencyId: defId,
        itemType: cleanItemType
      });
    } catch (err) {
      console.error('Error adding manual unavailable item:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // استيراد مجمع لأصناف نواقص السوق من شيت إكسل
  app.post('/api/outstock/procurement/unavailable-items/import', authMiddleware, async (req, res) => {
    try {
      const { items = [], defaultBranchId = 'all', fallbackBranchId } = req.body || {};

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, error: 'لم يتم توفير أصناف للاستيراد' });
      }

      const accessFlags = resolveUserOutstockAccessFlags(req.outstockUser, req.query);
      const registeredBy = req.user?.full_name || req.user?.name || req.user?.username || 'استيراد إكسل';
      let insertedCount = 0;

      for (const it of items) {
        const medName = String(it.medicationName || it.medication_name || it.name || it.item_name || '').trim();
        if (!medName) continue;

        const branchId = it.branchId || it.branch_id || fallbackBranchId || defaultBranchId || 'all';
        const unitType = (it.unitType || it.unit_type) === 'strip' ? 'strip' : 'pack';
        const qty = Math.max(1, parseInt(it.requestedQuantity || it.requested_quantity || it.qty || 1, 10) || 1);
        const barcode = it.barcode ? String(it.barcode).trim() : null;
        const notes = it.notes ? String(it.notes).trim() : (it.reason || null);
        const itemType = accessFlags.isCosmeticsOfficer
          ? 'cosmetics'
          : normalizeOutstockItemType(it.itemType || it.item_type || 'medication', it.category || '', it.department || '');

        const defId = 'def_imp_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7) + '_' + insertedCount;

        await db.query(`
          INSERT INTO public.outstock_deficiencies (
            id, branch_id, medication_name, unit_type, requested_quantity,
            status, barcode, notes, registered_by, source, item_type, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            'market_shortage', $6, $7, $8, 'excel_import', $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          )
        `, [defId, branchId, medName, unitType, qty, barcode, notes, registeredBy, itemType]);

        insertedCount++;
      }

      broadcastOutstock('outstock:unavailable_items_updated', {
        importedCount: insertedCount
      });

      res.json({
        success: true,
        message: `تم استيراد ${insertedCount} صنف ناقص بنجاح`,
        insertedCount
      });
    } catch (err) {
      console.error('Error importing unavailable items:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال إشعار للفرع عند توفر صنف كان ناقصاً مع استرجاع بيانات العملاء
  app.post('/api/outstock/procurement/notify-restocked', authMiddleware, async (req, res) => {
    try {
      const { branchId, medicationName, unitType } = req.body || {};
      if (!branchId || !medicationName) {
        return res.status(400).json({ success: false, error: 'الفرع واسم الصنف مطلوبان' });
      }

      // جلب العملاء الذين طلبوا هذا الصنف
      const defRes = await db.query(`
        SELECT d.id, c.id as customer_id, c.full_name, c.whatsapp_phone, d.requested_quantity
        FROM public.outstock_deficiencies d
        JOIN public.outstock_customers c ON d.customer_id = c.id
        WHERE (d.branch_id = $1 OR d.branch_id = 'all') AND LOWER(d.medication_name) = LOWER($2) AND d.unit_type = $3 AND d.status = 'market_shortage'
      `, [branchId, medicationName, unitType || 'pack']);

      // تحديث حالة النواقص وتوثيق حسم الأصناف المعاد توافرها
      await db.query(`
        UPDATE public.outstock_deficiencies
        SET status = 'restocked_available', restocked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE (branch_id = $1 OR branch_id = 'all') AND LOWER(medication_name) = LOWER($2) AND unit_type = $3 AND status = 'market_shortage'
      `, [branchId, medicationName, unitType || 'pack']);

      await db.query(`
        UPDATE public.outstock_order_items i
        SET final_decision_at = COALESCE(i.final_decision_at, CURRENT_TIMESTAMP),
            updated_at = CURRENT_TIMESTAMP
        FROM public.outstock_deficiencies d
        WHERE d.original_item_id = i.id
          AND (d.branch_id = $1 OR d.branch_id = 'all')
          AND LOWER(TRIM(d.medication_name)) = LOWER(TRIM($2))
          AND i.final_decision_at IS NULL
      `, [branchId, medicationName]);
      invalidateOwnerAnalyticsCache();

      const waitingCustomers = defRes.rows;

      // ⚡ بث فوري للفرع مع بيانات العملاء كاملة
      const restockPayload = {
        branchId,
        medicationName,
        unitType,
        waitingCustomers,
        message: `الصنف (${medicationName}) أصبح متوفراً الآن! يمكنك التواصل مع العملاء لحجزه.`
      };
      broadcastOutstock('outstock:restocked_alert', restockPayload);
      broadcastOutstock('outstock:item_restocked', restockPayload);
      broadcastOutstock('outstock:unavailable_items_updated', restockPayload);

      // 📱 إرسال رسالة واتساب تلقائية إلى الصيدلية التي طلبت هذا الصنف مسبقاً (المتطلب 8)
      try {
        const cleanReplier = await resolveEmployeeCleanName(db, req.outstockUser, 'إدارة المشتريات والتوريدات');
        const targetBranches = new Set();
        if (branchId && branchId !== 'all') targetBranches.add(branchId);

        // جلب كافة الفروع الأخرى المسجلة لنفس الصنف في النواقص
        const brRes = await db.query(`
          SELECT DISTINCT branch_id FROM public.outstock_deficiencies
          WHERE LOWER(medication_name) = LOWER($1) AND unit_type = $2 AND branch_id <> 'all'
        `, [medicationName, unitType || 'pack']);
        brRes.rows.forEach(r => {
          if (r.branch_id) targetBranches.add(r.branch_id);
        });

        for (const bId of targetBranches) {
          const branchInfo = await getBranchContactInfo(db, bId);
          if (branchInfo.phone) {
            const dateStr = new Date().toLocaleDateString('ar-EG');
            const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            const unitName = unitType === 'strip' ? 'شريط' : 'علبة';

            const tplCfgRestock = await getOutstockTemplatesConfigFromDb(db);
            const restockMsg = renderOutstockTemplate('restocked_item_branch_alert', {
              branch_name: branchInfo.name,
              medication_name: medicationName,
              unit_name: unitName,
              replier_name: cleanReplier,
              date: dateStr,
              time: timeStr,
              waiting_customers_line: waitingCustomers.length > 0 ? `👥 يوجد (${waitingCustomers.length}) عميل مسجل بانتظار هذا الصنف بفرعكم.\n` : ''
            }, tplCfgRestock);

            if (restockMsg) {
              await sendGenericOutstockWhatsApp({ phone: branchInfo.phone, message: restockMsg });
            }
          }
        }
      } catch (waErr) {
        console.warn('[Notify Restocked WA Error]:', waErr.message);
      }

      res.json({
        success: true,
        waitingCustomers,
        message: 'تم إشعار الفرع بنجاح واسترجاع بيانات العملاء للتواصل معهم وإرسال رسالة الواتساب للفرع'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 7. صفحة أدوية النواقص والرصيد بالفرع
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/deficiencies', authMiddleware, async (req, res) => {
    try {
      const { branchId, search } = req.query;
      let query = `
        SELECT d.medication_name, d.unit_type, d.branch_id, b.name as branch_name,
               COUNT(d.id) as requests_count,
               SUM(d.requested_quantity) as total_qty,
               COALESCE(s.available_quantity, 0) as current_branch_stock,
               json_agg(json_build_object(
                 'id', d.id,
                 'customerId', c.id,
                 'customerName', c.full_name,
                 'customerPhone', c.whatsapp_phone,
                 'customerAddress', c.address,
                 'requestedQuantity', d.requested_quantity,
                 'status', d.status,
                 'createdAt', d.created_at
               )) as customers
        FROM public.outstock_deficiencies d
        LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON d.customer_id = c.id
        LEFT JOIN public.outstock_branch_stock s ON d.branch_id = s.branch_id AND LOWER(d.medication_name) = LOWER(s.medication_name) AND d.unit_type = s.unit_type
        WHERE 1=1
      `;
      const params = [];

      if (branchId) {
        params.push(branchId);
        query += ` AND d.branch_id = $${params.length}`;
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (d.medication_name ILIKE $${params.length} OR c.full_name ILIKE $${params.length} OR c.whatsapp_phone ILIKE $${params.length})`;
      }

      query += ' GROUP BY d.medication_name, d.unit_type, d.branch_id, b.name, s.available_quantity ORDER BY requests_count DESC';

      const result = await db.query(query, params);
      res.json({ success: true, deficiencies: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إعادة طلب صنف ناقص لصالح عميل
  app.post('/api/outstock/deficiencies/reorder', authMiddleware, async (req, res) => {
    try {
      const { deficiencyId, responsiblePharmacist } = req.body || {};
      const defRes = await db.query(`
        SELECT d.*, c.full_name, c.whatsapp_phone
        FROM public.outstock_deficiencies d
        JOIN public.outstock_customers c ON d.customer_id = c.id
        WHERE d.id = $1
      `, [deficiencyId]);

      if (defRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'بند النواقص غير موجود' });
      }

      const def = defRes.rows[0];
      const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const newOrderId = `ord_re_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const orderNumber = `ORD-${def.branch_id.slice(0, 4).toUpperCase()}-${todayStr}-${Math.floor(1000 + Math.random() * 9000)}`;
      const barcodeData = `${def.whatsapp_phone}-${orderNumber.slice(-4)}`;

      // إنشاء طلب جديد
      await db.query(`
        INSERT INTO public.outstock_orders (
          id, order_number, branch_id, customer_id, total_amount, paid_amount, remaining_amount,
          order_status, responsible_pharmacist, customer_notes, barcode_data
        ) VALUES ($1, $2, $3, $4, 0.00, 0.00, 0.00, 'pending_procurement', $5, 'إعادة طلب من صفحة النواقص', $6)
      `, [newOrderId, orderNumber, def.branch_id, def.customer_id, responsiblePharmacist || 'الصيدلي المسؤول', barcodeData]);

      // إدراج الصنف
      const newItemId = `item_re_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      await db.query(`
        INSERT INTO public.outstock_order_items (
          id, order_id, medication_name, unit_type, quantity, item_status
        ) VALUES ($1, $2, $3, $4, $5, 'pending')
      `, [newItemId, newOrderId, def.medication_name, def.unit_type, def.requested_quantity]);

      // تحديث حالة بند النواقص
      await db.query("UPDATE public.outstock_deficiencies SET status = 'reordered_by_branch', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [deficiencyId]);

      // ⚡ بث فوري
      const reorderPayload = {
        order: {
          id: newOrderId,
          orderNumber,
          branchId: def.branch_id,
          customerId: def.customer_id,
          customerName: def.full_name,
          customerPhone: def.whatsapp_phone,
          items: [{ medicationName: def.medication_name, quantity: def.requested_quantity, unitType: def.unit_type }]
        },
        branchId: def.branch_id
      };
      broadcastOutstock('outstock:order_created', reorderPayload);
      broadcastOutstock('outstock:deficiency_reordered', { deficiencyId, branchId: def.branch_id });

      res.json({ success: true, message: 'تم إعادة طلب الصنف وظهوره في صفحة طلبات العملاء وإرساله للمشتريات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // رصيد أصناف النواقص بالفرع (مع المطابقة الفعلية للكميات المطلوبة والمسلمة والمتبقية وفلتر الشهر ونوع الطلب ونوع الصنف)
  app.get('/api/outstock/branch-stock', authMiddleware, async (req, res) => {
    try {
      const { branchId, includeDelivered, month = '', orderType = 'all', itemType = 'all' } = req.query;
      const showDelivered = includeDelivered === 'true' || includeDelivered === '1';
      const hasMonth = Boolean(month && month !== 'all' && /^\d{4}-\d{2}$/.test(String(month)));
      const { fromDate, toDate } = hasMonth ? monthToRangeDates(String(month)) : { fromDate: null, toDate: null };
      const { startUtc, endUtc } = resolveCairoDateRangeBounds(fromDate, toDate);
      const cleanOrderType = String(orderType || 'all').trim().toLowerCase();
      const cleanItemType = String(itemType || 'all').trim().toLowerCase();

      const params = [];
      let branchCondStock = '';
      let branchCondOrders = '';
      if (branchId && branchId !== 'all') {
        params.push(String(branchId).trim());
        branchCondStock = ` AND s.branch_id = $${params.length}`;
        branchCondOrders = ` AND o.branch_id = $${params.length}`;
      }
      let monthCondOrders = '';
      if (startUtc) {
        params.push(startUtc);
        monthCondOrders += ` AND o.created_at >= $${params.length}::timestamptz`;
      }
      if (endUtc) {
        params.push(endUtc);
        monthCondOrders += ` AND o.created_at < $${params.length}::timestamptz`;
      }

      let postWhere = '';
      if (cleanOrderType === 'customer') {
        postWhere += ` AND customer_orders_count > 0`;
      } else if (cleanOrderType === 'branch') {
        postWhere += ` AND branch_orders_count > 0`;
      } else if (cleanOrderType === 'mixed') {
        postWhere += ` AND customer_orders_count > 0 AND branch_orders_count > 0`;
      }

      if (cleanItemType && cleanItemType !== 'all') {
        if (cleanItemType === 'cosmetics' || cleanItemType === 'cosmetic') {
          postWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(item_type)), ''), 'medication') IN ('cosmetics', 'cosmetic')`;
        } else if (cleanItemType === 'non_cosmetics' || cleanItemType === 'medication_supplies_paperwork') {
          postWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(item_type)), ''), 'medication') NOT IN ('cosmetics', 'cosmetic')`;
        } else {
          params.push(cleanItemType);
          postWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(item_type)), ''), 'medication') = $${params.length}`;
        }
      }

      const sql = `
        WITH item_agg AS (
          SELECT
            o.branch_id,
            LOWER(TRIM(i.medication_name)) AS med_key,
            MAX(TRIM(i.medication_name)) AS med_display_name,
            CASE
              WHEN LOWER(TRIM(COALESCE(i.unit_type, 'pack'))) IN ('strip', 'شريط', 'شرائط', 'sub') THEN 'strip'
              ELSE 'pack'
            END AS norm_unit,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status NOT IN ('cancelled_by_customer', 'returned', 'unavailable', 'unavailable_in_market')), 0)::int AS requested_quantity,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup', 'delivered')), 0)::int AS procured_quantity,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered'), 0)::int AS delivered_items_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup')), 0)::int AS pending_delivery_qty,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status <> 'cancelled_by_customer') AS orders_count,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered') AS delivered_orders_count,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup')) AS pending_orders_count,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status <> 'cancelled_by_customer' AND COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders_count,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status <> 'cancelled_by_customer' AND o.order_type = 'branch')::int AS branch_orders_count,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status NOT IN ('cancelled_by_customer', 'returned', 'unavailable', 'unavailable_in_market') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0)::int AS customer_requested_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status NOT IN ('cancelled_by_customer', 'returned', 'unavailable', 'unavailable_in_market') AND o.order_type = 'branch'), 0)::int AS branch_requested_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered' AND COALESCE(o.order_type, 'customer') <> 'branch'), 0)::int AS customer_delivered_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status = 'delivered' AND o.order_type = 'branch'), 0)::int AS branch_delivered_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup') AND COALESCE(o.order_type, 'customer') <> 'branch'), 0)::int AS customer_pending_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(i.pruned_from_bill, false) = false AND i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup') AND o.order_type = 'branch'), 0)::int AS branch_pending_qty,
            MAX(COALESCE(i.item_type, 'medication')) AS item_type,
            MAX(i.unit_price) AS latest_unit_price,
            MAX(COALESCE(i.final_decision_at, i.procurement_replied_at, i.updated_at)) AS last_procured_at
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          WHERE 1=1 ${branchCondOrders} ${monthCondOrders}
          GROUP BY o.branch_id, LOWER(TRIM(i.medication_name)), 4
        ),
        stock_norm AS (
          SELECT
            s.branch_id,
            LOWER(TRIM(s.medication_name)) AS med_key,
            MAX(TRIM(s.medication_name)) AS med_display_name,
            CASE
              WHEN LOWER(TRIM(COALESCE(s.unit_type, 'pack'))) IN ('strip', 'شريط', 'شرائط', 'sub') THEN 'strip'
              ELSE 'pack'
            END AS norm_unit,
            COALESCE(SUM(s.available_quantity), 0)::int AS raw_available_qty,
            COALESCE(SUM(s.delivered_quantity), 0)::int AS raw_delivered_qty,
            MAX(s.unit_price) AS unit_price,
            MAX(s.last_procured_at) AS last_procured_at,
            MAX(s.id) AS id
          FROM public.outstock_branch_stock s
          WHERE 1=1 ${branchCondStock}
          GROUP BY s.branch_id, LOWER(TRIM(s.medication_name)), 4
        ),
        merged AS (
          SELECT
            COALESCE(sn.id, 'stk_agg_' || COALESCE(sn.branch_id, ia.branch_id) || '_' || md5(COALESCE(sn.med_key, ia.med_key) || '_' || COALESCE(sn.norm_unit, ia.norm_unit))) AS id,
            COALESCE(sn.branch_id, ia.branch_id) AS branch_id,
            b.name AS branch_name,
            COALESCE(sn.med_display_name, ia.med_display_name) AS medication_name,
            COALESCE(sn.norm_unit, ia.norm_unit) AS unit_type,
            COALESCE(ia.item_type, m_cat.item_type, 'medication') AS item_type,
            COALESCE(ia.requested_quantity, COALESCE(sn.raw_available_qty, 0) + COALESCE(sn.raw_delivered_qty, 0))::int AS requested_quantity,
            COALESCE(ia.procured_quantity, COALESCE(sn.raw_available_qty, 0) + COALESCE(sn.raw_delivered_qty, 0))::int AS procured_quantity,
            GREATEST(COALESCE(sn.raw_delivered_qty, 0), COALESCE(ia.delivered_items_qty, 0))::int AS delivered_quantity,
            GREATEST(
              0,
              COALESCE(
                sn.raw_available_qty - GREATEST(0, COALESCE(ia.delivered_items_qty, 0) - COALESCE(sn.raw_delivered_qty, 0)),
                ia.pending_delivery_qty,
                0
              )
            )::int AS available_quantity,
            COALESCE(ia.pending_delivery_qty, 0)::int AS pending_delivery_qty,
            COALESCE(ia.orders_count, 0)::int AS orders_count,
            COALESCE(ia.delivered_orders_count, 0)::int AS delivered_orders_count,
            COALESCE(ia.pending_orders_count, 0)::int AS pending_orders_count,
            COALESCE(ia.customer_orders_count, 0)::int AS customer_orders_count,
            COALESCE(ia.branch_orders_count, 0)::int AS branch_orders_count,
            COALESCE(ia.customer_requested_qty, 0)::int AS customer_requested_qty,
            COALESCE(ia.branch_requested_qty, 0)::int AS branch_requested_qty,
            COALESCE(ia.customer_delivered_qty, 0)::int AS customer_delivered_qty,
            COALESCE(ia.branch_delivered_qty, 0)::int AS branch_delivered_qty,
            COALESCE(ia.customer_pending_qty, 0)::int AS customer_pending_qty,
            COALESCE(ia.branch_pending_qty, 0)::int AS branch_pending_qty,
            CASE
              WHEN COALESCE(ia.customer_orders_count, 0) > 0 AND COALESCE(ia.branch_orders_count, 0) > 0 THEN 'mixed'
              WHEN COALESCE(ia.branch_orders_count, 0) > 0 THEN 'branch'
              WHEN COALESCE(ia.customer_orders_count, 0) > 0 THEN 'customer'
              ELSE 'unlinked'
            END AS stock_order_scope,
            COALESCE(NULLIF(sn.unit_price, 0), ia.latest_unit_price, 0) AS unit_price,
            COALESCE(sn.last_procured_at, ia.last_procured_at) AS last_procured_at
          FROM stock_norm sn
          FULL OUTER JOIN item_agg ia
            ON sn.branch_id = ia.branch_id
           AND sn.med_key = ia.med_key
           AND sn.norm_unit = ia.norm_unit
          LEFT JOIN LATERAL (
            SELECT item_type
            FROM public.outstock_medications med
            WHERE ia.item_type IS NULL
              AND (LOWER(TRIM(med.trade_name_en)) = COALESCE(sn.med_key, ia.med_key)
                OR LOWER(TRIM(med.trade_name_ar)) = COALESCE(sn.med_key, ia.med_key))
            LIMIT 1
          ) m_cat ON true
          LEFT JOIN public.outstock_branches b ON COALESCE(sn.branch_id, ia.branch_id) = b.id
        )
        SELECT *
        FROM merged
        WHERE ${hasMonth
          ? (showDelivered ? '(orders_count > 0 OR available_quantity > 0)' : '(orders_count > 0 AND available_quantity > 0)')
          : (showDelivered ? '(available_quantity > 0 OR delivered_quantity > 0 OR procured_quantity > 0)' : 'available_quantity > 0')}
          ${postWhere}
        ORDER BY available_quantity DESC, delivered_quantity DESC, medication_name ASC
      `;

      const result = await db.query(sql, params);
      res.json({ success: true, month: hasMonth ? month : 'all', orderType: cleanOrderType, itemType: cleanItemType, stock: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تفاصيل طلبات صنف محدد داخل رصيد فرع (للمالك والمشرف العام)
  app.get('/api/outstock/branch-stock/item-orders', authMiddleware, async (req, res) => {
    try {
      const { branchId, medicationName, unitType, month = '', orderType = 'all' } = req.query || {};
      if (!medicationName || !String(medicationName).trim()) {
        return res.status(400).json({ success: false, error: 'اسم الصنف مطلوب' });
      }
      const cleanMed = String(medicationName).trim();
      const params = [cleanMed];
      let branchCond = '';
      if (branchId && branchId !== 'all') {
        params.push(String(branchId).trim());
        branchCond = ` AND o.branch_id = $${params.length}`;
      }
      let unitCond = '';
      if (unitType) {
        const normUnit = normalizeOutstockUnitType(unitType);
        const aliases = normUnit === 'strip'
          ? ['strip', 'شريط', 'شرائط', 'sub']
          : ['', 'pack', 'علبة', 'عبوة', 'base'];
        params.push(aliases);
        unitCond = ` AND LOWER(TRIM(COALESCE(i.unit_type, 'pack'))) = ANY($${params.length}::text[])`;
      }
      let monthCond = '';
      if (month && month !== 'all' && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(String(month));
        const { startUtc, endUtc } = resolveCairoDateRangeBounds(mr.fromDate, mr.toDate);
        if (startUtc) {
          params.push(startUtc);
          monthCond += ` AND o.created_at >= $${params.length}::timestamptz`;
        }
        if (endUtc) {
          params.push(endUtc);
          monthCond += ` AND o.created_at < $${params.length}::timestamptz`;
        }
      }
      let orderTypeCond = '';
      const cleanOt = String(orderType || 'all').trim().toLowerCase();
      if (cleanOt === 'branch') {
        orderTypeCond = ` AND o.order_type = 'branch'`;
      } else if (cleanOt === 'customer') {
        orderTypeCond = ` AND COALESCE(o.order_type, 'customer') <> 'branch'`;
      }

      const ordersRes = await db.query(`
        SELECT
          o.id AS order_id,
          o.order_number,
          o.branch_id,
          b.name AS branch_name,
          COALESCE(o.order_type, 'customer') AS order_type,
          o.order_status,
          o.branch_request_reason,
          o.responsible_pharmacist,
          o.order_receiver_code,
          o.order_receiver_name,
          o.delivered_by_name,
          o.delivered_by_code,
          o.paid_amount,
          o.net_amount,
          o.remaining_amount,
          o.created_at AS order_created_at,
          o.delivered_at AS order_delivered_at,
          c.full_name AS customer_name,
          c.whatsapp_phone AS customer_phone,
          i.id AS item_id,
          i.medication_name,
          i.unit_type,
          i.item_type,
          i.quantity,
          i.original_quantity,
          i.unit_price,
          i.total_price,
          i.item_status,
          i.pruned_from_bill,
          i.procurement_notes,
          i.procurement_replied_by,
          i.sent_to_procurement_at,
          i.in_preparation_at,
          i.in_preparation_by,
          i.final_decision_at,
          i.final_decision_by,
          i.procurement_replied_at,
          i.delivered_at AS item_delivered_at,
          i.delivered_by AS item_delivered_by
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE LOWER(TRIM(i.medication_name)) = LOWER(TRIM($1))
          ${branchCond}
          ${unitCond}
          ${monthCond}
          ${orderTypeCond}
        ORDER BY o.created_at DESC
        LIMIT 250
      `, params);

      const isProcRole = ['procurement_manager', 'procurement_officer', 'cosmetics_officer', 'procurement'].includes(req.outstockUser?.role);
      const itemIds = ordersRes.rows.map(r => r.item_id).filter(Boolean);
      const eventsByItem = new Map();

      if (itemIds.length > 0) {
        try {
          const evRes = await db.query(`
            SELECT item_id, from_status, to_status, actor_name, actor_code, notes, created_at
            FROM public.outstock_order_item_events
            WHERE item_id = ANY($1::text[])
            ORDER BY created_at ASC
          `, [itemIds]);
          for (const ev of evRes.rows) {
            if (!eventsByItem.has(ev.item_id)) eventsByItem.set(ev.item_id, []);
            eventsByItem.get(ev.item_id).push(ev);
          }
        } catch (_) { /* optional events */ }
      }

      const orders = ordersRes.rows.map(r => ({
        ...r,
        customer_name: isProcRole ? 'عميل الصيدلية' : r.customer_name,
        customer_phone: isProcRole ? '' : r.customer_phone,
        events: eventsByItem.get(r.item_id) || []
      }));

      res.json({ success: true, medicationName: cleanMed, orders });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 8. لوحة المالك والإشراف العام (KPIs, SLAs, Enterprise Overview)
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/owner/overview', authMiddleware, async (req, res) => {
    try {
      const { month = 'all', orderType = 'all', forceRefresh = '' } = req.query || {};
      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').toLowerCase())
        ? String(orderType || 'all').toLowerCase()
        : 'all';
      const hasMonth = Boolean(month && month !== 'all' && /^\d{4}-\d{2}$/.test(String(month)));
      const { fromDate, toDate } = hasMonth ? monthToRangeDates(String(month)) : { fromDate: null, toDate: null };
      const { startUtc, endUtc } = resolveCairoDateRangeBounds(fromDate, toDate);

      const curYm = getCurrentCairoMonthTag();
      const isHistorical = Boolean(hasMonth && String(month) < curYm);
      const ovCacheKey = `overview:${month}:${cleanOrderType}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(ovCacheKey);
        if (cached) return res.json(cached);
      }

      const ovParams = [];
      let orderDateWhere = 'WHERE 1=1';
      let defDateAnd = '';
      if (startUtc) {
        ovParams.push(startUtc);
        orderDateWhere += ` AND o.created_at >= $${ovParams.length}::timestamptz`;
        defDateAnd += ` AND d.created_at >= $${ovParams.length}::timestamptz`;
      }
      if (endUtc) {
        ovParams.push(endUtc);
        orderDateWhere += ` AND o.created_at < $${ovParams.length}::timestamptz`;
        defDateAnd += ` AND d.created_at < $${ovParams.length}::timestamptz`;
      }

      const typeFilterSql = cleanOrderType === 'branch'
        ? ` AND o.order_type = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
          : '';
      const defTypeFilterSql = cleanOrderType === 'branch'
        ? ` AND d.order_type = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(d.order_type, 'customer') <> 'branch'`
          : '';

      const [totalsRes, branchStatsRes, procurementKpisRes, splitItemsRes] = await Promise.all([
        // 1. إحصائيات عامة دقيقة مع فصل طلبات العملاء عن طلبات عجز الفروع
        db.query(`
          SELECT
            COUNT(o.id)::int as total_orders,
            COUNT(o.id) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered'))::int as delivered_orders,
            COUNT(o.id) FILTER (WHERE o.order_status = 'pending_procurement')::int as pending_procurement_orders,
            COUNT(o.id) FILTER (WHERE o.order_status = 'ready_for_pickup')::int as ready_orders,
            COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int as customer_total_orders,
            COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status IN ('delivered', 'partially_delivered'))::int as customer_delivered_orders,
            COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('delivered', 'partially_delivered', 'cancelled', 'returned', 'all_returned'))::int as customer_pending_orders,
            COUNT(o.id) FILTER (WHERE o.order_type = 'branch')::int as branch_total_orders,
            COUNT(o.id) FILTER (WHERE o.order_type = 'branch' AND o.order_status IN ('delivered', 'partially_delivered'))::int as branch_delivered_orders,
            COUNT(o.id) FILTER (WHERE o.order_type = 'branch' AND o.order_status NOT IN ('delivered', 'cancelled'))::int as open_branch_stock_orders,
            COALESCE(SUM(o.paid_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('cancelled', 'returned', 'all_returned')), 0) as total_deposits_collected,
            COALESCE(SUM(o.remaining_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('delivered', 'cancelled', 'returned', 'all_returned')), 0) as pending_receivables,
            COALESCE(SUM(o.net_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status IN ('delivered', 'partially_delivered')), 0) as realized_revenue,
            (SELECT COUNT(*) FROM public.outstock_customers)::int as total_customers,
            (SELECT COUNT(DISTINCT LOWER(TRIM(d.medication_name))) FROM public.outstock_deficiencies d WHERE d.status = 'market_shortage' ${defDateAnd} ${defTypeFilterSql})::int as active_deficiencies_count,
            (SELECT COUNT(*) FROM public.outstock_deficiencies d WHERE d.status = 'market_shortage' ${defDateAnd} ${defTypeFilterSql})::int as active_deficiencies_rows_count,
            (SELECT COUNT(*) FROM public.outstock_order_complaints WHERE status IN ('pending', 'pending_procurement', 'pending_owner'))::int as pending_complaints_count,
            (SELECT COUNT(*) FROM public.outstock_order_returns WHERE status = 'pending_procurement')::int as pending_returns_count
          FROM public.outstock_orders o
          ${orderDateWhere}
        `, ovParams),
        // 2. إحصائيات كل فرع مفصولة لطلبات العملاء وطلبات عجز الفرع
        db.query(`
          WITH order_agg AS (
            SELECT
              o.branch_id,
              COUNT(o.id)::int as total_orders,
              COUNT(o.id) FILTER (WHERE o.order_status IN ('delivered', 'partially_delivered'))::int as delivered_orders,
              COUNT(o.id) FILTER (WHERE o.order_status NOT IN ('delivered', 'partially_delivered', 'cancelled', 'returned', 'all_returned'))::int as active_orders,
              COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int as customer_orders,
              COUNT(o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status IN ('delivered', 'partially_delivered'))::int as customer_delivered_orders,
              COUNT(o.id) FILTER (WHERE o.order_type = 'branch')::int as branch_orders,
              COUNT(o.id) FILTER (WHERE o.order_type = 'branch' AND o.order_status IN ('delivered', 'partially_delivered'))::int as branch_delivered_orders,
              COALESCE(SUM(o.paid_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('cancelled', 'returned', 'all_returned')), 0) as paid_amount,
              COALESCE(SUM(o.remaining_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('delivered', 'cancelled', 'returned', 'all_returned')), 0) as remaining_amount,
              COALESCE(SUM(o.net_amount) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status IN ('delivered', 'partially_delivered')), 0) as net_revenue
            FROM public.outstock_orders o
            ${orderDateWhere} ${typeFilterSql}
            GROUP BY o.branch_id
          ),
          item_br_agg AS (
            SELECT
              o.branch_id,
              COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status <> 'cancelled_by_customer')::int as customer_items,
              COUNT(i.id) FILTER (WHERE o.order_type = 'branch' AND i.item_status <> 'cancelled_by_customer')::int as branch_items
            FROM public.outstock_order_items i
            JOIN public.outstock_orders o ON i.order_id = o.id
            ${orderDateWhere} ${typeFilterSql}
            GROUP BY o.branch_id
          ),
          stock_agg AS (
            SELECT
              s.branch_id,
              COALESCE(SUM(s.available_quantity), 0)::int as staging_stock_qty
            FROM public.outstock_branch_stock s
            GROUP BY s.branch_id
          )
          SELECT b.id, b.name, b.phone,
                 COALESCE(oa.total_orders, 0) as total_orders,
                 COALESCE(oa.delivered_orders, 0) as delivered_orders,
                 COALESCE(oa.active_orders, 0) as active_orders,
                 COALESCE(oa.customer_orders, 0) as customer_orders,
                 COALESCE(oa.customer_delivered_orders, 0) as customer_delivered_orders,
                 COALESCE(oa.branch_orders, 0) as branch_orders,
                 COALESCE(oa.branch_delivered_orders, 0) as branch_delivered_orders,
                 COALESCE(iba.customer_items, 0) as customer_items,
                 COALESCE(iba.branch_items, 0) as branch_items,
                 COALESCE(sa.staging_stock_qty, 0) as staging_stock_qty,
                 COALESCE(oa.paid_amount, 0) as paid_amount,
                 COALESCE(oa.remaining_amount, 0) as remaining_amount,
                 COALESCE(oa.net_revenue, 0) as net_revenue
          FROM public.outstock_branches b
          LEFT JOIN order_agg oa ON b.id = oa.branch_id
          LEFT JOIN item_br_agg iba ON b.id = iba.branch_id
          LEFT JOIN stock_agg sa ON b.id = sa.branch_id
          ORDER BY total_orders DESC, b.name ASC
        `, ovParams),
        // 3. أداء المشتريات (الأصناف الفريدة المتوفرة مقابل غير المتوفرة بدون تكرار الطلبات)
        db.query(`
          SELECT
            COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int as total_items_handled,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int as unique_items_handled,
            COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'delivered'))::int as fulfilled_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'delivered'))::int as unique_fulfilled_items,
            COUNT(i.id) FILTER (WHERE i.item_status IN ('unavailable_in_market', 'unavailable'))::int as unavailable_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE i.item_status IN ('unavailable_in_market', 'unavailable'))::int as unique_unavailable_items,
            COUNT(i.id) FILTER (WHERE i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int as pending_procurement_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int as unique_pending_items,
            COUNT(i.id) FILTER (WHERE i.item_status = 'in_preparation')::int as in_preparation_items
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          ${orderDateWhere} ${typeFilterSql}
        `, ovParams),
        // 4. تفصيل الأصناف بين طلبات العملاء وطلبات عجز الفروع
        db.query(`
          SELECT
            COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS customer_items_total,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS customer_unique_items,
            COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status = 'delivered')::int AS customer_items_delivered,
            COUNT(i.id) FILTER (WHERE o.order_type = 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS branch_items_total,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE o.order_type = 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS branch_unique_items,
            COUNT(i.id) FILTER (WHERE o.order_type = 'branch' AND i.item_status = 'delivered')::int AS branch_items_delivered
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          ${orderDateWhere}
        `, ovParams)
      ]);

      const rawSummary = totalsRes.rows[0] || {};
      const splitItm = splitItemsRes.rows[0] || {};
      const scopedSummary = cleanOrderType === 'customer'
        ? {
          ...rawSummary,
          total_orders: rawSummary.customer_total_orders || 0,
          delivered_orders: rawSummary.customer_delivered_orders || 0,
          pending_procurement_orders: rawSummary.customer_pending_orders || 0,
          ready_orders: 0
        }
        : cleanOrderType === 'branch'
          ? {
            ...rawSummary,
            total_orders: rawSummary.branch_total_orders || 0,
            delivered_orders: rawSummary.branch_delivered_orders || 0,
            pending_procurement_orders: rawSummary.open_branch_stock_orders || 0,
            ready_orders: 0
          }
          : rawSummary;

      const splitSummary = {
        customer: {
          orders: parseInt(rawSummary.customer_total_orders || 0, 10),
          deliveredOrders: parseInt(rawSummary.customer_delivered_orders || 0, 10),
          openOrders: parseInt(rawSummary.customer_pending_orders || 0, 10),
          items: parseInt(splitItm.customer_items_total || 0, 10),
          uniqueItems: parseInt(splitItm.customer_unique_items || 0, 10),
          deliveredItems: parseInt(splitItm.customer_items_delivered || 0, 10)
        },
        branch: {
          orders: parseInt(rawSummary.branch_total_orders || 0, 10),
          deliveredOrders: parseInt(rawSummary.branch_delivered_orders || 0, 10),
          openOrders: parseInt(rawSummary.open_branch_stock_orders || 0, 10),
          items: parseInt(splitItm.branch_items_total || 0, 10),
          uniqueItems: parseInt(splitItm.branch_unique_items || 0, 10),
          deliveredItems: parseInt(splitItm.branch_items_delivered || 0, 10)
        }
      };

      const ovPayload = {
        success: true,
        month: hasMonth ? month : 'all',
        orderType: cleanOrderType,
        summary: scopedSummary,
        splitSummary,
        branches: branchStatsRes.rows,
        procurementKpi: procurementKpisRes.rows[0]
      };
      setOwnerCache(ovCacheKey, ovPayload, isHistorical ? 120000 : 30000, { isHistorical });
      res.json(ovPayload);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── محرك حساب دقائق العمل الصافية بتوقيت القاهرة (محسّن للأداء الفائق ومطابق لـ outstockSlaEngine.js) ──
  const CAIRO_SLA_FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });

  function monthToRangeDates(monthStr) {
    if (!monthStr || !/^\d{4}-\d{2}$/.test(String(monthStr))) return { fromDate: null, toDate: null };
    const [yr, mo] = String(monthStr).split('-').map(Number);
    if (!(yr > 2000 && mo >= 1 && mo <= 12)) return { fromDate: null, toDate: null };
    const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
    return {
      fromDate: `${monthStr}-01`,
      toDate: `${monthStr}-${String(lastDay).padStart(2, '0')}`
    };
  }

  function getCurrentCairoMonthStr() {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).slice(0, 7);
    } catch {
      return new Date().toISOString().slice(0, 7);
    }
  }

  function resolveCompareMonthPeriod(selectedMonth, compareParam) {
    const cleanCmp = String(compareParam || 'prev').trim();
    if (cleanCmp === 'none') return null;
    if (cleanCmp === 'current') return getCurrentCairoMonthStr();
    if (/^\d{4}-\d{2}$/.test(cleanCmp)) return cleanCmp;
    const baseMonth = /^\d{4}-\d{2}$/.test(String(selectedMonth || '')) ? String(selectedMonth) : getCurrentCairoMonthStr();
    const [yr, mo] = baseMonth.split('-').map(Number);
    const prevDate = new Date(Date.UTC(yr, mo - 2, 1));
    return `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function toCairoWallClockDateServer(dateInput) {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(dt.getTime())) return new Date(NaN);
    try {
      const parts = {};
      for (const p of CAIRO_SLA_FMT.formatToParts(dt)) {
        parts[p.type] = p.value;
      }
      const h = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
      return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, Number(parts.minute), Number(parts.second)));
    } catch {
      return dt;
    }
  }

  function calculateNetBusinessMinutesServer(startDate, endDate, customConfig = {}) {
    const config = {
      excludedDays: [5],
      workStartHour: 9,
      workStartMinute: 0,
      workEndHour: 18,
      workEndMinute: 0,
      useWorkingHoursOnly: true,
      ...(customConfig || {})
    };
    const rawStart = new Date(startDate);
    const rawEnd = endDate ? new Date(endDate) : new Date();
    if (Number.isNaN(rawStart.getTime()) || Number.isNaN(rawEnd.getTime()) || rawStart >= rawEnd) return 0;
    if (!config.useWorkingHoursOnly) {
      return Math.max(1, Math.round((rawEnd.getTime() - rawStart.getTime()) / 60000));
    }

    const excludedDays = Array.isArray(config.excludedDays) ? config.excludedDays : [5];
    const startMinDay = (config.workStartHour ?? 9) * 60 + (config.workStartMinute ?? 0);
    const endMinDay = (config.workEndHour ?? 18) * 60 + (config.workEndMinute ?? 0);
    const isFullDay = endMinDay <= startMinDay;
    const dailyWorkMins = isFullDay ? 1440 : (endMinDay - startMinDay);

    let current = toCairoWallClockDateServer(rawStart);
    const end = toCairoWallClockDateServer(rawEnd);
    let totalNetMinutes = 0;

    // اختصار O(1) للأسابيع الكاملة بين تاريخين متباعدين
    const diffDays = Math.floor((end.getTime() - current.getTime()) / 86400000);
    if (diffDays >= 14) {
      const fullWeeks = Math.floor((diffDays - 2) / 7);
      if (fullWeeks > 0) {
        const workDaysPerWeek = Math.max(0, 7 - excludedDays.length);
        totalNetMinutes += fullWeeks * workDaysPerWeek * dailyWorkMins;
        current.setUTCDate(current.getUTCDate() + fullWeeks * 7);
      }
    }

    let guard = 0;
    while (current < end && guard < 400) {
      guard++;
      const dow = current.getUTCDay();
      if (excludedDays.includes(dow)) {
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
        const endToday = new Date(current);
        endToday.setUTCHours(config.workEndHour ?? 18, config.workEndMinute ?? 0, 0, 0);
        const stepEnd = endToday < end ? endToday : end;
        totalNetMinutes += Math.round((stepEnd.getTime() - current.getTime()) / 60000);
        current = stepEnd;
        if (current.getTime() === endToday.getTime()) {
          current.setUTCDate(current.getUTCDate() + 1);
          current.setUTCHours(config.workStartHour ?? 9, config.workStartMinute ?? 0, 0, 0);
        }
      }
    }
    return Math.max(1, totalNetMinutes);
  }

  // ── 8.1 أرشيف الأصناف التي تم الرد عليها (Server-Paginated + أزمنة المراحل الثلاث) ──
  app.get('/api/outstock/owner/responded-items', authMiddleware, async (req, res) => {
    try {
      const {
        branchId = 'all',
        decision = 'all',
        categoryScope = '',
        itemType = '',
        orderType = 'all',
        fromDate = '',
        toDate = '',
        month = '',
        search = '',
        page = '1',
        pageSize = '60'
      } = req.query || {};

      let effFrom = fromDate || null;
      let effTo = toDate || null;
      if (!effFrom && !effTo && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(month);
        effFrom = mr.fromDate;
        effTo = mr.toDate;
      }
      const { startUtc, endUtc } = resolveCairoDateRangeBounds(effFrom, effTo);
      const baseParams = [];
      let baseWhere = 'WHERE 1=1';

      if (branchId && branchId !== 'all') {
        baseParams.push(String(branchId).trim());
        baseWhere += ` AND o.branch_id = $${baseParams.length}`;
      }
      const effType = String(itemType || categoryScope || '').trim().toLowerCase();
      if (effType && effType !== 'all') {
        if (effType === 'cosmetics' || effType === 'cosmetic') {
          baseWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(i.item_type)), ''), 'medication') IN ('cosmetics', 'cosmetic')`;
        } else if (effType === 'non_cosmetics' || effType === 'medication_supplies_paperwork') {
          baseWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(i.item_type)), ''), 'medication') NOT IN ('cosmetics', 'cosmetic')`;
        } else {
          baseParams.push(effType);
          baseWhere += ` AND COALESCE(NULLIF(LOWER(TRIM(i.item_type)), ''), 'medication') = $${baseParams.length}`;
        }
      }
      if (startUtc) {
        baseParams.push(startUtc);
        baseWhere += ` AND COALESCE(i.final_decision_at, i.procurement_replied_at, i.in_preparation_at, o.created_at) >= $${baseParams.length}::timestamptz`;
      }
      if (endUtc) {
        baseParams.push(endUtc);
        baseWhere += ` AND COALESCE(i.final_decision_at, i.procurement_replied_at, i.in_preparation_at, o.created_at) < $${baseParams.length}::timestamptz`;
      }
      if (search && String(search).trim()) {
        baseParams.push(`%${String(search).trim()}%`);
        const sIdx = baseParams.length;
        baseWhere += ` AND (
          i.medication_name ILIKE $${sIdx}
          OR o.order_number ILIKE $${sIdx}
          OR COALESCE(b.name, '') ILIKE $${sIdx}
          OR COALESCE(c.full_name, '') ILIKE $${sIdx}
          OR COALESCE(i.procurement_replied_by, i.final_decision_by, i.in_preparation_by, '') ILIKE $${sIdx}
        )`;
      }

      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').toLowerCase())
        ? String(orderType || 'all').toLowerCase()
        : 'all';
      const orderTypeSqlFilter = cleanOrderType === 'branch'
        ? ` AND o.order_type = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
          : '';

      const categoryExpr = `
        CASE
          WHEN EXISTS (SELECT 1 FROM public.outstock_deficiencies d WHERE d.original_item_id = i.id AND d.status IN ('restocked_available', 'restocked'))
            OR LOWER(COALESCE(i.item_status, '')) LIKE '%restock%' THEN 'restocked'
          WHEN LOWER(COALESCE(i.item_status, '')) IN ('unavailable', 'unavailable_in_market')
            OR LOWER(COALESCE(i.item_status, '')) LIKE '%shortage%' THEN 'unavailable'
          WHEN LOWER(COALESCE(i.item_status, '')) IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup') THEN 'available'
          WHEN LOWER(COALESCE(i.item_status, '')) = 'in_preparation' THEN 'in_preparation'
          WHEN LOWER(COALESCE(i.item_status, '')) IN ('pending', 'pending_procurement') THEN 'pending'
          WHEN LOWER(COALESCE(i.item_status, '')) LIKE '%return%' THEN 'returned'
          WHEN LOWER(COALESCE(i.item_status, '')) LIKE '%cancel%' THEN 'cancelled'
          ELSE 'pending'
        END
      `;

      const params = [...baseParams];
      let decisionWhere = orderTypeSqlFilter;
      if (decision && decision !== 'all') {
        if (decision === 'pending') {
          decisionWhere += ` AND (${categoryExpr}) IN ('pending', 'in_preparation')`;
        } else if (decision === 'pending_only') {
          decisionWhere += ` AND (${categoryExpr}) = 'pending'`;
        } else {
          params.push(decision);
          decisionWhere += ` AND (${categoryExpr}) = $${params.length}`;
        }
      }

      const limitNum = Math.min(250, Math.max(20, parseInt(pageSize || 60, 10) || 60));
      const pageNum = Math.max(1, parseInt(page || 1, 10) || 1);
      const offsetNum = (pageNum - 1) * limitNum;
      const rowsParams = [...params, limitNum, offsetNum];

      const [statsRes, countFilteredRes, rowsRes] = await Promise.all([
        db.query(`
          SELECT
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter})::int AS total,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter})::int AS unique_total,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter})::int AS orders_total,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'available')::int AS fulfilled,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'available')::int AS unique_fulfilled,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'available')::int AS orders_fulfilled,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'unavailable')::int AS unavailable,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'unavailable')::int AS unique_unavailable,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'unavailable')::int AS orders_unavailable,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'restocked')::int AS restocked,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'restocked')::int AS unique_restocked,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'restocked')::int AS orders_restocked,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) IN ('pending', 'in_preparation'))::int AS pending,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) IN ('pending', 'in_preparation'))::int AS unique_pending,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) IN ('pending', 'in_preparation'))::int AS orders_pending,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'pending')::int AS pending_only,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'pending')::int AS unique_pending_only,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'pending')::int AS orders_pending_only,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'in_preparation')::int AS in_preparation,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'in_preparation')::int AS unique_in_preparation,
            COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'in_preparation')::int AS orders_in_preparation,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'returned')::int AS returned,
            COUNT(*) FILTER (WHERE 1=1 ${orderTypeSqlFilter} AND (${categoryExpr}) = 'cancelled')::int AS cancelled,
            -- تفصيل نوع الطلب (عميل مقابل عجز فرع) على نفس النطاق
            COUNT(*) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_unique_items,
            COUNT(DISTINCT i.order_id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
            COUNT(*) FILTER (WHERE o.order_type = 'branch')::int AS branch_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE o.order_type = 'branch')::int AS branch_unique_items,
            COUNT(DISTINCT i.order_id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          ${baseWhere}
        `, baseParams),
        db.query(`
          SELECT COUNT(*)::int AS cnt
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          ${baseWhere} ${decisionWhere}
        `, params),
        db.query(`
          SELECT
            o.id AS order_id,
            o.order_number,
            COALESCE(o.order_type, 'customer') AS order_type,
            o.branch_id,
            COALESCE(b.name, 'الفرع') AS branch_name,
            c.full_name AS customer_name,
            c.whatsapp_phone AS customer_phone,
            COALESCE(o.order_receiver_name, o.responsible_pharmacist, 'صيدلي الفرع') AS pharmacist_name,
            o.order_receiver_code AS pharmacist_code,
            o.created_at AS order_created_at,
            o.delivered_at AS order_delivered_at,
            i.id AS item_id,
            i.medication_name,
            i.quantity,
            i.original_quantity,
            COALESCE(i.unit_type, 'pack') AS unit_type,
            COALESCE(i.unit_price, 0) AS unit_price,
            COALESCE(i.total_price, 0) AS total_price,
            COALESCE(i.item_type, 'medication') AS item_type,
            i.item_status,
            (${categoryExpr}) AS decision_category,
            i.procurement_notes,
            COALESCE(i.final_decision_by, i.procurement_replied_by, o.procurement_replied_by, i.in_preparation_by) AS procurement_replied_by,
            COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) AS sent_to_procurement_at,
            i.in_preparation_at,
            i.in_preparation_by,
            COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN COALESCE(i.procurement_replied_at, o.procurement_replied_at) ELSE NULL END) AS final_decision_at,
            i.final_decision_by,
            COALESCE(i.procurement_replied_at, o.procurement_replied_at) AS procurement_replied_at,
            i.delivered_at AS item_delivered_at,
            i.suggested_substitutes,
            COALESCE(
              i.last_supplier_name,
              (SELECT MAX(s.name) FROM public.outstock_supplier_invoice_items ii JOIN public.outstock_supplier_invoices inv ON ii.invoice_id = inv.id JOIN public.outstock_suppliers s ON inv.supplier_id = s.id WHERE LOWER(TRIM(ii.medication_name)) = LOWER(TRIM(i.medication_name))),
              CASE WHEN (${categoryExpr}) = 'unavailable' THEN 'عجز سوقي' ELSE '—' END
            ) AS supplier_name
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          ${baseWhere} ${decisionWhere}
          ORDER BY COALESCE(i.final_decision_at, i.procurement_replied_at, i.in_preparation_at, o.created_at) DESC
          LIMIT $${rowsParams.length - 1} OFFSET $${rowsParams.length}
        `, rowsParams)
      ]);

      const stRow = statsRes.rows[0] || {};
      const totalCount = parseInt(countFilteredRes.rows[0]?.cnt || 0, 10);

      const isProcRole = ['procurement_manager', 'procurement_officer', 'cosmetics_officer', 'procurement'].includes(req.outstockUser?.role);
      const items = rowsRes.rows.map((r) => ({
        orderId: r.order_id,
        orderNumber: r.order_number,
        orderType: r.order_type,
        branchId: r.branch_id,
        branchName: r.branch_name,
        customerName: isProcRole ? 'عميل الصيدلية' : r.customer_name,
        customerPhone: isProcRole ? '' : r.customer_phone,
        pharmacistName: r.pharmacist_name,
        pharmacistCode: r.pharmacist_code,
        itemId: r.item_id,
        medicationName: r.medication_name,
        quantity: parseInt(r.quantity || 1, 10),
        originalQuantity: r.original_quantity ? parseInt(r.original_quantity, 10) : null,
        unitType: r.unit_type,
        unitPrice: parseFloat(r.unit_price || 0),
        totalPrice: parseFloat(r.total_price || 0),
        itemType: r.item_type,
        itemStatus: r.item_status,
        decisionCategory: r.decision_category,
        isRestocked: r.decision_category === 'restocked',
        isAvailable: r.decision_category === 'available',
        isUnavailable: r.decision_category === 'unavailable',
        isInPreparation: r.decision_category === 'in_preparation',
        isPending: r.decision_category === 'pending' || r.decision_category === 'in_preparation',
        isReturned: r.decision_category === 'returned',
        isCancelled: r.decision_category === 'cancelled',
        procurementNotes: r.procurement_notes || '',
        procurementRepliedBy: r.procurement_replied_by || (r.decision_category === 'pending' ? 'بانتظار قرار المشتريات' : '—'),
        sentToProcurementAt: r.sent_to_procurement_at,
        inPreparationAt: r.in_preparation_at,
        inPreparationBy: r.in_preparation_by,
        finalDecisionAt: r.decision_category === 'in_preparation' || r.decision_category === 'pending' ? null : r.final_decision_at,
        finalDecisionBy: r.decision_category === 'in_preparation' || r.decision_category === 'pending' ? null : r.final_decision_by,
        procurementRepliedAt: r.decision_category === 'in_preparation' || r.decision_category === 'pending' ? null : r.procurement_replied_at,
        directResolutionWithoutPrep: Boolean(!r.in_preparation_at && r.final_decision_at && r.decision_category !== 'in_preparation' && r.decision_category !== 'pending'),
        deliveredAt: r.item_delivered_at || r.order_delivered_at,
        createdAt: r.order_created_at,
        supplierName: r.supplier_name || '—',
        suggestedSubstitutes: Array.isArray(r.suggested_substitutes) ? r.suggested_substitutes : []
      }));

      const total = parseInt(stRow.total || 0, 10);
      const fulfilled = parseInt(stRow.fulfilled || 0, 10);
      const restocked = parseInt(stRow.restocked || 0, 10);
      const pending = parseInt(stRow.pending || 0, 10);
      const inPreparation = parseInt(stRow.in_preparation || 0, 10);
      const pendingOnly = parseInt(stRow.pending_only ?? Math.max(0, pending - inPreparation), 10);

      res.json({
        success: true,
        items,
        stats: {
          total,
          uniqueTotal: parseInt(stRow.unique_total || 0, 10),
          ordersTotal: parseInt(stRow.orders_total || 0, 10),
          fulfilled,
          uniqueFulfilled: parseInt(stRow.unique_fulfilled || 0, 10),
          ordersFulfilled: parseInt(stRow.orders_fulfilled || 0, 10),
          unavailable: parseInt(stRow.unavailable || 0, 10),
          uniqueUnavailable: parseInt(stRow.unique_unavailable || 0, 10),
          ordersUnavailable: parseInt(stRow.orders_unavailable || 0, 10),
          restocked,
          uniqueRestocked: parseInt(stRow.unique_restocked || 0, 10),
          ordersRestocked: parseInt(stRow.orders_restocked || 0, 10),
          pending,
          pendingOnly,
          inPreparation,
          uniquePending: parseInt(stRow.unique_pending || 0, 10),
          uniquePendingOnly: parseInt(stRow.unique_pending_only || 0, 10),
          uniqueInPreparation: parseInt(stRow.unique_in_preparation || 0, 10),
          ordersPending: parseInt(stRow.orders_pending || 0, 10),
          ordersPendingOnly: parseInt(stRow.orders_pending_only || 0, 10),
          ordersInPreparation: parseInt(stRow.orders_in_preparation || 0, 10),
          returned: parseInt(stRow.returned || 0, 10),
          cancelled: parseInt(stRow.cancelled || 0, 10),
          fulfillmentRate: total > 0 ? Math.round(((fulfilled + restocked) / total) * 100) : 0,
          byOrderType: {
            customer: {
              orders: parseInt(stRow.customer_orders || 0, 10),
              items: parseInt(stRow.customer_items || 0, 10),
              uniqueItems: parseInt(stRow.customer_unique_items || 0, 10)
            },
            branch: {
              orders: parseInt(stRow.branch_orders || 0, 10),
              items: parseInt(stRow.branch_items || 0, 10),
              uniqueItems: parseInt(stRow.branch_unique_items || 0, 10)
            }
          }
        },
        pagination: {
          page: pageNum,
          pageSize: limitNum,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limitNum))
        }
      });
    } catch (err) {
      console.error('[Owner Responded Items Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.2 رادار سرعة استجابة المشتريات على مستوى كل صنف وكل مرحلة قرار (Item-Level SLA) ──
  app.get('/api/outstock/owner/sla-items', authMiddleware, async (req, res) => {
    try {
      const {
        branchId = 'all',
        speedFilter = 'all',
        decisionStage = 'all', // 'all' | 'in_preparation' | 'available' | 'unavailable' | 'pending'
        orderType = 'all', // 'all' | 'customer' | 'branch'
        fromDate = '',
        toDate = '',
        month = '',
        search = '',
        page = '1',
        pageSize = '60',
        forceRefresh = ''
      } = req.query || {};

      let effFrom = fromDate || null;
      let effTo = toDate || null;
      if (!effFrom && !effTo && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(month);
        effFrom = mr.fromDate;
        effTo = mr.toDate;
      }

      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').toLowerCase())
        ? String(orderType || 'all').toLowerCase()
        : 'all';
      const curYm = getCurrentCairoMonthTag();
      const isHistorical = Boolean(effTo && effTo.slice(0, 7) < curYm);
      const slaCacheKey = `sla:${cleanOrderType}:${branchId}:${speedFilter}:${decisionStage}:${effFrom || ''}:${effTo || ''}:${String(search || '').trim().toLowerCase()}:${page}:${pageSize}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(slaCacheKey);
        if (cached) return res.json(cached);
      }

      // جلب إعدادات مصفوفة السرعة وساعات العمل المخزنة
      let slaBuckets = { fastMinutes: 360, standardMinutes: 720, lateMinutes: 1440 };
      let workingHoursConfig = { excludedDays: [5], workStartHour: 9, workStartMinute: 0, workEndHour: 18, workEndMinute: 0, useWorkingHoursOnly: true };
      try {
        const cfgRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings' LIMIT 1");
        const cfg = cfgRes.rows[0]?.setting_value || {};
        if (cfg.speedSlaBuckets) slaBuckets = { ...slaBuckets, ...cfg.speedSlaBuckets };
        if (cfg.procurementSlaWorkingHours || cfg.procurement_sla_working_hours) {
          workingHoursConfig = { ...workingHoursConfig, ...(cfg.procurementSlaWorkingHours || cfg.procurement_sla_working_hours) };
        }
      } catch (_) { /* fallback defaults */ }

      const { startUtc, endUtc } = resolveCairoDateRangeBounds(effFrom, effTo);
      const params = [];
      let whereSql = `WHERE i.item_status <> 'cancelled_by_customer'`;

      if (branchId && branchId !== 'all') {
        params.push(String(branchId).trim());
        whereSql += ` AND o.branch_id = $${params.length}`;
      }
      if (startUtc) {
        params.push(startUtc);
        whereSql += ` AND COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) >= $${params.length}::timestamptz`;
      }
      if (endUtc) {
        params.push(endUtc);
        whereSql += ` AND COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) < $${params.length}::timestamptz`;
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const sIdx = params.length;
        whereSql += ` AND (
          i.medication_name ILIKE $${sIdx}
          OR o.order_number ILIKE $${sIdx}
          OR COALESCE(b.name, '') ILIKE $${sIdx}
          OR COALESCE(c.full_name, '') ILIKE $${sIdx}
          OR COALESCE(i.final_decision_by, i.procurement_replied_by, i.in_preparation_by, '') ILIKE $${sIdx}
        )`;
      }

      const rawRes = await db.query(`
        SELECT
          i.id AS item_id,
          i.order_id,
          o.order_number,
          COALESCE(o.order_type, 'customer') AS order_type,
          o.branch_id,
          COALESCE(b.name, 'الفرع') AS branch_name,
          c.full_name AS customer_name,
          i.medication_name,
          i.quantity,
          COALESCE(i.unit_type, 'pack') AS unit_type,
          COALESCE(i.item_type, 'medication') AS item_type,
          i.item_status,
          i.procurement_notes,
          COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) AS sent_at,
          i.in_preparation_at,
          i.in_preparation_by,
          COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_at ELSE NULL END) AS final_at,
          COALESCE(i.final_decision_by, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_by ELSE NULL END) AS final_by,
          i.procurement_replied_at,
          i.procurement_replied_by,
          i.delivered_at,
          i.prep_business_minutes,
          i.final_business_minutes,
          i.prep_to_final_minutes,
          i.sla_bucket
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        ${whereSql}
        ORDER BY COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) DESC
        LIMIT 3000
      `, params);

      const now = new Date();
      const fastLimit = Number(slaBuckets.fastMinutes || 360);
      const stdLimit = Number(slaBuckets.standardMinutes || 720);
      const lateLimit = Number(slaBuckets.lateMinutes || 1440);

      let totalPrepMin = 0, prepCount = 0;
      let totalAvailMin = 0, availCount = 0;
      let totalUnavailMin = 0, unavailCount = 0;
      let totalPrepToFinalMin = 0, prepToFinalCount = 0;
      let decidedTotalMin = 0, decidedCount = 0;
      let fastCount = 0, standardCount = 0, lateCount = 0, criticalCount = 0, pendingCount = 0;
      const responderMap = new Map();

      const byOtAgg = {
        customer: { items: 0, decided: 0, totalMin: 0, orders: new Set() },
        branch: { items: 0, decided: 0, totalMin: 0, orders: new Set() }
      };

      const analyzedAll = rawRes.rows.map((r) => {
        const st = String(r.item_status || 'pending').toLowerCase();
        const sentAt = r.sent_at ? new Date(r.sent_at) : null;
        const inPrepAt = r.in_preparation_at ? new Date(r.in_preparation_at) : null;
        const finalAt = r.final_at ? new Date(r.final_at) : null;
        const otKey = r.order_type === 'branch' ? 'branch' : 'customer';

        let stageType = 'pending';
        if (['available_by_procurement', 'available', 'delivered', 'ready_for_pickup'].includes(st)) stageType = 'available';
        else if (['unavailable', 'unavailable_in_market'].includes(st)) stageType = 'unavailable';
        else if (st === 'in_preparation') stageType = 'in_preparation';

        // استخدام الدقائق المحسوبة وقت الكتابة إذا كانت متوفرة لتفادي إعادة الحساب في Node
        const prepMinutes = r.prep_business_minutes !== null && r.prep_business_minutes !== undefined
          ? parseInt(r.prep_business_minutes, 10)
          : ((sentAt && inPrepAt) ? calculateNetBusinessMinutesServer(sentAt, inPrepAt, workingHoursConfig) : null);
        const finalMinutes = r.final_business_minutes !== null && r.final_business_minutes !== undefined
          ? parseInt(r.final_business_minutes, 10)
          : ((sentAt && finalAt) ? calculateNetBusinessMinutesServer(sentAt, finalAt, workingHoursConfig) : null);
        const prepToFinalMinutes = r.prep_to_final_minutes !== null && r.prep_to_final_minutes !== undefined
          ? parseInt(r.prep_to_final_minutes, 10)
          : ((inPrepAt && finalAt) ? calculateNetBusinessMinutesServer(inPrepAt, finalAt, workingHoursConfig) : null);

        let responseMinutes = null;
        let bucket = 'pending';
        const isFinalized = Boolean(finalAt);
        if (finalAt && sentAt) {
          responseMinutes = finalMinutes;
          if (responseMinutes <= fastLimit) bucket = 'fast';
          else if (responseMinutes <= stdLimit) bucket = 'standard';
          else if (responseMinutes <= lateLimit) bucket = 'late';
          else bucket = 'critical';
        } else if (stageType === 'in_preparation' && inPrepAt && sentAt) {
          responseMinutes = prepMinutes;
          bucket = 'in_preparation';
        } else if (sentAt) {
          responseMinutes = calculateNetBusinessMinutesServer(sentAt, now, workingHoursConfig);
          if (responseMinutes > lateLimit) bucket = 'critical';
          else if (responseMinutes > stdLimit) bucket = 'late';
          else bucket = 'pending';
        }

        // إحصاء تفصيل نوع الطلب قبل التصفية بـ orderType حتى تبقى العدادات شاملة
        byOtAgg[otKey].items += 1;
        byOtAgg[otKey].orders.add(r.order_id);
        if (isFinalized && sentAt) {
          byOtAgg[otKey].decided += 1;
          byOtAgg[otKey].totalMin += (responseMinutes || 0);
        }

        const matchesOrderType = cleanOrderType === 'all' || otKey === cleanOrderType;
        if (matchesOrderType) {
          if (prepMinutes !== null) { totalPrepMin += prepMinutes; prepCount++; }
          if (stageType === 'available' && finalMinutes !== null) { totalAvailMin += finalMinutes; availCount++; }
          if (stageType === 'unavailable' && finalMinutes !== null) { totalUnavailMin += finalMinutes; unavailCount++; }
          if (prepToFinalMinutes !== null) { totalPrepToFinalMin += prepToFinalMinutes; prepToFinalCount++; }

          if (isFinalized && sentAt) {
            decidedCount++;
            decidedTotalMin += (responseMinutes || 0);
            if (bucket === 'fast') fastCount++;
            else if (bucket === 'standard') standardCount++;
            else if (bucket === 'late') lateCount++;
            else if (bucket === 'critical') criticalCount++;

            const respName = r.final_by || r.procurement_replied_by || r.in_preparation_by || 'غير محدد';
            if (!responderMap.has(respName)) responderMap.set(respName, { name: respName, count: 0, totalMin: 0 });
            const rEntry = responderMap.get(respName);
            rEntry.count += 1;
            rEntry.totalMin += (responseMinutes || 0);
          } else {
            pendingCount++;
          }
        }

        return {
          itemId: r.item_id,
          orderId: r.order_id,
          orderNumber: r.order_number,
          orderType: otKey,
          branchId: r.branch_id,
          branchName: r.branch_name,
          customerName: r.customer_name,
          medicationName: r.medication_name,
          quantity: parseInt(r.quantity || 1, 10),
          unitType: r.unit_type,
          itemType: r.item_type,
          itemStatus: r.item_status,
          stageType,
          procurementNotes: r.procurement_notes || '',
          sentAt: r.sent_at,
          inPreparationAt: r.in_preparation_at,
          inPreparationBy: r.in_preparation_by,
          finalDecisionAt: r.final_at,
          finalDecisionBy: r.final_by,
          repliedBy: r.final_by || r.procurement_replied_by || r.in_preparation_by || '—',
          prepMinutes,
          finalMinutes,
          prepToFinalMinutes,
          responseMinutes: responseMinutes ?? 0,
          isDecided: Boolean(isFinalized),
          isInPreparationOnly: Boolean(!isFinalized && stageType === 'in_preparation'),
          bucket
        };
      });

      const scopedByOrderType = cleanOrderType === 'all'
        ? analyzedAll
        : analyzedAll.filter((it) => it.orderType === cleanOrderType);

      const filtered = scopedByOrderType.filter((it) => {
        if (speedFilter !== 'all' && it.bucket !== speedFilter) return false;
        if (decisionStage !== 'all' && it.stageType !== decisionStage) return false;
        return true;
      });

      const limitNum = Math.min(250, Math.max(20, parseInt(pageSize || 60, 10) || 60));
      const pageNum = Math.max(1, parseInt(page || 1, 10) || 1);
      const offsetNum = (pageNum - 1) * limitNum;
      const paged = filtered.slice(offsetNum, offsetNum + limitNum);

      const inPrepAvg = prepCount > 0 ? Math.round(totalPrepMin / prepCount) : 0;
      const prepToFinalAvg = prepToFinalCount > 0 ? Math.round(totalPrepToFinalMin / prepToFinalCount) : 0;

      const topResponders = Array.from(responderMap.values())
        .map(x => ({ name: x.name, count: x.count, avgMinutes: x.count > 0 ? Math.round(x.totalMin / x.count) : 0 }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      const slaPayload = {
        success: true,
        items: paged,
        slaBuckets,
        workingHoursConfig,
        metrics: {
          totalItems: scopedByOrderType.length,
          totalReplied: decidedCount,
          avgMinutes: decidedCount > 0 ? Math.round(decidedTotalMin / decidedCount) : 0,
          fastCount,
          standardCount,
          lateCount,
          criticalCount,
          pendingCount,
          fastRate: decidedCount > 0 ? Math.round((fastCount / decidedCount) * 100) : 0,
          lateRate: decidedCount > 0 ? Math.round(((lateCount + criticalCount) / decidedCount) * 100) : 0,
          byOrderType: {
            customer: {
              items: byOtAgg.customer.items,
              orders: byOtAgg.customer.orders.size,
              decided: byOtAgg.customer.decided,
              avgMinutes: byOtAgg.customer.decided > 0 ? Math.round(byOtAgg.customer.totalMin / byOtAgg.customer.decided) : 0
            },
            branch: {
              items: byOtAgg.branch.items,
              orders: byOtAgg.branch.orders.size,
              decided: byOtAgg.branch.decided,
              avgMinutes: byOtAgg.branch.decided > 0 ? Math.round(byOtAgg.branch.totalMin / byOtAgg.branch.decided) : 0
            }
          },
          stageAverages: {
            inPreparationAvgMin: inPrepAvg,
            inPreparationCount: prepCount,
            availableAvgMin: availCount > 0 ? Math.round(totalAvailMin / availCount) : 0,
            availableCount: availCount,
            unavailableAvgMin: unavailCount > 0 ? Math.round(totalUnavailMin / unavailCount) : 0,
            unavailableCount: unavailCount,
            prepToFinalAvgMin: prepToFinalAvg
          },
          bottleneckStage: prepToFinalAvg > inPrepAvg ? 'procurement_sourcing' : 'initial_triage',
          topResponders
        },
        pagination: {
          page: pageNum,
          pageSize: limitNum,
          totalCount: filtered.length,
          totalPages: Math.max(1, Math.ceil(filtered.length / limitNum))
        }
      };
      setOwnerCache(slaCacheKey, slaPayload, isHistorical ? 180000 : 30000, { isHistorical });
      res.json(slaPayload);
    } catch (err) {
      console.error('[Owner SLA Items Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.3 سجل طلبات الصنف عبر جميع الفروع (Cross-Branch Item 360° History) ──
  app.get('/api/outstock/medications/cross-branch-history', authMiddleware, async (req, res) => {
    try {
      const { medicationName = '', limit = '80' } = req.query || {};
      const cleanMed = String(medicationName || '').trim();
      if (!cleanMed) {
        return res.status(400).json({ success: false, error: 'اسم الصنف مطلوب' });
      }
      const limitNum = Math.min(200, Math.max(10, parseInt(limit || 80, 10) || 80));

      const [summaryRes, byBranchRes, historyRes] = await Promise.all([
        db.query(`
          SELECT
            COUNT(DISTINCT o.id)::int AS total_orders,
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
            COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders,
            COUNT(DISTINCT o.branch_id)::int AS branches_count,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status <> 'cancelled_by_customer'), 0)::int AS total_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status <> 'cancelled_by_customer' AND COALESCE(o.order_type, 'customer') <> 'branch'), 0)::int AS customer_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status <> 'cancelled_by_customer' AND o.order_type = 'branch'), 0)::int AS branch_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status = 'delivered'), 0)::int AS delivered_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup')), 0)::int AS available_qty,
            COUNT(i.id) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market'))::int AS unavailable_count,
            COALESCE(AVG(NULLIF(i.unit_price, 0)), 0) AS avg_unit_price,
            MAX(o.created_at) AS last_ordered_at
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          WHERE LOWER(TRIM(i.medication_name)) = LOWER(TRIM($1))
        `, [cleanMed]),
        db.query(`
          SELECT
            o.branch_id,
            COALESCE(b.name, o.branch_id) AS branch_name,
            COUNT(DISTINCT o.id)::int AS orders_count,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status <> 'cancelled_by_customer'), 0)::int AS total_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status = 'delivered'), 0)::int AS delivered_qty,
            COALESCE(SUM(i.quantity) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup')), 0)::int AS available_qty,
            COUNT(i.id) FILTER (WHERE i.item_status IN ('unavailable', 'unavailable_in_market'))::int AS unavailable_count,
            MAX(o.created_at) AS last_ordered_at
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          WHERE LOWER(TRIM(i.medication_name)) = LOWER(TRIM($1))
          GROUP BY o.branch_id, b.name
          ORDER BY total_qty DESC
        `, [cleanMed]),
        db.query(`
          SELECT
            i.id AS item_id,
            o.id AS order_id,
            o.order_number,
            COALESCE(o.order_type, 'customer') AS order_type,
            o.branch_id,
            COALESCE(b.name, o.branch_id) AS branch_name,
            COALESCE(o.order_receiver_name, o.responsible_pharmacist) AS pharmacist_name,
            c.full_name AS customer_name,
            i.quantity,
            i.original_quantity,
            i.unit_type,
            i.unit_price,
            i.total_price,
            i.item_status,
            i.procurement_notes,
            COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at) AS sent_to_procurement_at,
            i.in_preparation_at,
            i.in_preparation_by,
            COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_at ELSE NULL END) AS final_decision_at,
            COALESCE(i.final_decision_by, i.procurement_replied_by) AS procurement_replied_by,
            i.delivered_at,
            o.created_at AS order_created_at
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          WHERE LOWER(TRIM(i.medication_name)) = LOWER(TRIM($1))
          ORDER BY o.created_at DESC
          LIMIT $2
        `, [cleanMed, limitNum])
      ]);

      const isProcRole = ['procurement_manager', 'procurement_officer', 'cosmetics_officer', 'procurement'].includes(req.outstockUser?.role);
      const history = historyRes.rows.map(r => ({
        ...r,
        customer_name: isProcRole ? 'عميل الصيدلية' : r.customer_name
      }));

      res.json({
        success: true,
        medicationName: cleanMed,
        summary: summaryRes.rows[0] || {},
        byBranch: byBranchRes.rows,
        history
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.4 لوحة متابعة إدارة المشتريات المتكاملة (توحيد النواقص + نوع الصنف + فلتر الشهر + فصل الطلبات عن الأصناف) ──
  app.get('/api/outstock/owner/procurement-monitoring', authMiddleware, async (req, res) => {
    try {
      const {
        month = 'all', // 'all' | 'YYYY-MM'
        compareMonth = 'prev', // 'prev' | 'current' | 'none' | 'YYYY-MM'
        branchId = 'all',
        shortageScope = 'active', // 'active' (market_shortage in deficiencies) | 'all' (all unavailable order items)
        itemType = 'all', // 'all' | 'non_cosmetics' | 'medication' | 'cosmetics' | 'medical_supplies' | 'paperwork'
        orderType = 'all', // 'all' | 'customer' | 'branch'
        search = '',
        forceRefresh = ''
      } = req.query || {};

      const cleanItemType = String(itemType || 'all').trim().toLowerCase() || 'all';
      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').trim().toLowerCase())
        ? String(orderType || 'all').trim().toLowerCase()
        : 'all';
      const orderTypeItemCond = cleanOrderType === 'branch'
        ? ` AND o.order_type = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
          : '';
      const orderTypeDefCond = cleanOrderType === 'branch'
        ? ` AND COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(d.order_type, o_def.order_type, 'customer') <> 'branch'`
          : '';

      const buildMonTypeWhere = (colExpr, paramList) => {
        if (!cleanItemType || cleanItemType === 'all') return '';
        if (cleanItemType === 'cosmetics' || cleanItemType === 'cosmetic') {
          return ` AND COALESCE(NULLIF(LOWER(TRIM(${colExpr})), ''), 'medication') IN ('cosmetics', 'cosmetic')`;
        }
        if (cleanItemType === 'non_cosmetics' || cleanItemType === 'medication_supplies_paperwork') {
          return ` AND COALESCE(NULLIF(LOWER(TRIM(${colExpr})), ''), 'medication') NOT IN ('cosmetics', 'cosmetic')`;
        }
        paramList.push(cleanItemType);
        return ` AND COALESCE(NULLIF(LOWER(TRIM(${colExpr})), ''), 'medication') = $${paramList.length}`;
      };

      const curYm = getCurrentCairoMonthTag();
      const isHistorical = Boolean(month && month !== 'all' && String(month) < curYm);
      const cacheKey = `procmon:${cleanOrderType}:${month}:${compareMonth}:${branchId}:${shortageScope}:${cleanItemType}:${String(search || '').trim().toLowerCase()}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(cacheKey);
        if (cached) return res.json(cached);
      }

      const defTypeExpr = `COALESCE(NULLIF(LOWER(TRIM(d.item_type)), ''), NULLIF(LOWER(TRIM(oi.item_type)), ''), 'medication')`;

      const computeMonthKpis = async (targetMonth) => {
        const { fromDate, toDate } = targetMonth && targetMonth !== 'all' ? monthToRangeDates(targetMonth) : { fromDate: null, toDate: null };
        const { startUtc, endUtc } = resolveCairoDateRangeBounds(fromDate, toDate);

        const itemParams = [];
        let itemWhere = `WHERE i.item_status <> 'cancelled_by_customer'`;
        itemWhere += buildMonTypeWhere('i.item_type', itemParams);
        if (branchId && branchId !== 'all') {
          itemParams.push(String(branchId).trim());
          itemWhere += ` AND o.branch_id = $${itemParams.length}`;
        }
        if (startUtc) {
          itemParams.push(startUtc);
          itemWhere += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) >= $${itemParams.length}::timestamptz`;
        }
        if (endUtc) {
          itemParams.push(endUtc);
          itemWhere += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) < $${itemParams.length}::timestamptz`;
        }

        const defParams = [];
        let defWhere = 'WHERE 1=1';
        defWhere += buildMonTypeWhere(defTypeExpr, defParams);
        if (branchId && branchId !== 'all') {
          defParams.push(String(branchId).trim());
          defWhere += ` AND (d.branch_id = $${defParams.length} OR d.branch_id = 'all')`;
        }
        if (startUtc) {
          defParams.push(startUtc);
          defWhere += ` AND d.created_at >= $${defParams.length}::timestamptz`;
        }
        if (endUtc) {
          defParams.push(endUtc);
          defWhere += ` AND d.created_at < $${defParams.length}::timestamptz`;
        }

        const [itemRes, defRes] = await Promise.all([
          db.query(`
            SELECT
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond})::int AS total_items_handled,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeItemCond})::int AS unique_items_handled,
              COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeItemCond})::int AS total_orders_handled,
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS fulfilled_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS unique_fulfilled_items,
              COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS fulfilled_orders_count,
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS historical_unavailable_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS historical_unavailable_unique,
              COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS historical_unavailable_orders,
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable') AND NOT EXISTS (SELECT 1 FROM public.outstock_deficiencies d2 WHERE d2.original_item_id = i.id AND d2.status IN ('restocked_available', 'restocked')))::int AS unrestocked_unavailable_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable') AND NOT EXISTS (SELECT 1 FROM public.outstock_deficiencies d2 WHERE d2.original_item_id = i.id AND d2.status IN ('restocked_available', 'restocked')))::int AS unrestocked_unavailable_unique,
              COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('unavailable_in_market', 'unavailable') AND NOT EXISTS (SELECT 1 FROM public.outstock_deficiencies d2 WHERE d2.original_item_id = i.id AND d2.status IN ('restocked_available', 'restocked')))::int AS unrestocked_unavailable_orders,
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int AS pending_procurement_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int AS unique_pending_items,
              COUNT(DISTINCT i.order_id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int AS pending_orders_count,
              COUNT(i.id) FILTER (WHERE 1=1 ${orderTypeItemCond} AND i.item_status = 'in_preparation')::int AS in_preparation_items,
              -- تفصيل طلبات العملاء مقابل عجز الفرع (غير متأثر بفلتر النوع لإبراز الكفتين)
              COUNT(DISTINCT i.order_id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS cust_orders,
              COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS cust_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS cust_unique_items,
              COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS cust_fulfilled,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS cust_unavail_unique,
              COUNT(DISTINCT i.order_id) FILTER (WHERE o.order_type = 'branch')::int AS br_orders,
              COUNT(i.id) FILTER (WHERE o.order_type = 'branch')::int AS br_items,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE o.order_type = 'branch')::int AS br_unique_items,
              COUNT(i.id) FILTER (WHERE o.order_type = 'branch' AND i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS br_fulfilled,
              COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE o.order_type = 'branch' AND i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS br_unavail_unique
            FROM public.outstock_order_items i
            JOIN public.outstock_orders o ON i.order_id = o.id
            ${itemWhere}
          `, itemParams),
          db.query(`
            SELECT
              COUNT(*) FILTER (WHERE d.status = 'market_shortage' ${orderTypeDefCond})::int AS active_shortage_rows,
              COUNT(DISTINCT LOWER(TRIM(d.medication_name))) FILTER (WHERE d.status = 'market_shortage' ${orderTypeDefCond})::int AS active_shortage_unique,
              COUNT(DISTINCT (d.branch_id || '|' || LOWER(TRIM(d.medication_name)) || '|' || CASE WHEN LOWER(TRIM(COALESCE(d.unit_type, 'pack'))) IN ('strip','شريط','شرائط','sub') THEN 'strip' ELSE 'pack' END))
                FILTER (WHERE d.status = 'market_shortage' ${orderTypeDefCond})::int AS active_shortage_branch_groups,
              COUNT(DISTINCT oi.order_id) FILTER (WHERE d.status = 'market_shortage' ${orderTypeDefCond})::int AS active_shortage_orders_count,
              COUNT(*) FILTER (WHERE d.status IN ('restocked_available', 'restocked') ${orderTypeDefCond})::int AS restocked_rows,
              COUNT(DISTINCT LOWER(TRIM(d.medication_name))) FILTER (WHERE d.status IN ('restocked_available', 'restocked') ${orderTypeDefCond})::int AS restocked_unique,
              COUNT(*) FILTER (WHERE d.status = 'contacted' ${orderTypeDefCond})::int AS contacted_rows,
              COUNT(DISTINCT LOWER(TRIM(d.medication_name))) FILTER (WHERE d.status = 'market_shortage' AND COALESCE(d.order_type, o_def.order_type, 'customer') <> 'branch')::int AS cust_active_shortage_unique,
              COUNT(DISTINCT LOWER(TRIM(d.medication_name))) FILTER (WHERE d.status = 'market_shortage' AND COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch')::int AS br_active_shortage_unique
            FROM public.outstock_deficiencies d
            LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
            LEFT JOIN public.outstock_orders o_def ON COALESCE(d.original_order_id, oi.order_id) = o_def.id
            ${defWhere}
          `, defParams)
        ]);

        const ir = itemRes.rows[0] || {};
        const dr = defRes.rows[0] || {};
        const fulfilled = parseInt(ir.fulfilled_items || 0, 10);
        const histUnavail = parseInt(ir.historical_unavailable_items || 0, 10);
        const decided = fulfilled + histUnavail;
        const fulfillmentRate = decided > 0 ? Math.round((fulfilled / decided) * 100) : (parseInt(ir.total_items_handled || 0, 10) > 0 ? 100 : 0);

        return {
          totalItemsHandled: parseInt(ir.total_items_handled || 0, 10),
          uniqueItemsHandled: parseInt(ir.unique_items_handled || 0, 10),
          totalOrdersHandled: parseInt(ir.total_orders_handled || 0, 10),
          fulfilledItems: fulfilled,
          uniqueFulfilledItems: parseInt(ir.unique_fulfilled_items || 0, 10),
          fulfilledOrdersCount: parseInt(ir.fulfilled_orders_count || 0, 10),
          historicalUnavailableItems: histUnavail,
          historicalUnavailableUnique: parseInt(ir.historical_unavailable_unique || 0, 10),
          historicalUnavailableOrders: parseInt(ir.historical_unavailable_orders || 0, 10),
          unrestockedUnavailableItems: parseInt(ir.unrestocked_unavailable_items || 0, 10),
          unrestockedUnavailableUnique: parseInt(ir.unrestocked_unavailable_unique || 0, 10),
          unrestockedUnavailableOrders: parseInt(ir.unrestocked_unavailable_orders || 0, 10),
          activeShortageRows: parseInt(dr.active_shortage_rows || 0, 10),
          activeShortageUnique: parseInt(dr.active_shortage_unique || 0, 10),
          activeShortageBranchGroups: parseInt(dr.active_shortage_branch_groups || dr.active_shortage_unique || 0, 10),
          activeShortageOrdersCount: parseInt(dr.active_shortage_orders_count || dr.active_shortage_rows || 0, 10),
          restockedRows: parseInt(dr.restocked_rows || 0, 10),
          restockedUnique: parseInt(dr.restocked_unique || 0, 10),
          contactedRows: parseInt(dr.contacted_rows || 0, 10),
          pendingProcurementItems: parseInt(ir.pending_procurement_items || 0, 10),
          uniquePendingItems: parseInt(ir.unique_pending_items || 0, 10),
          pendingOrdersCount: parseInt(ir.pending_orders_count || 0, 10),
          inPreparationItems: parseInt(ir.in_preparation_items || 0, 10),
          fulfillmentRate,
          byOrderType: {
            customer: {
              orders: parseInt(ir.cust_orders || 0, 10),
              items: parseInt(ir.cust_items || 0, 10),
              uniqueItems: parseInt(ir.cust_unique_items || 0, 10),
              fulfilledItems: parseInt(ir.cust_fulfilled || 0, 10),
              unavailableUnique: parseInt(ir.cust_unavail_unique || 0, 10),
              activeShortageUnique: parseInt(dr.cust_active_shortage_unique || 0, 10)
            },
            branch: {
              orders: parseInt(ir.br_orders || 0, 10),
              items: parseInt(ir.br_items || 0, 10),
              uniqueItems: parseInt(ir.br_unique_items || 0, 10),
              fulfilledItems: parseInt(ir.br_fulfilled || 0, 10),
              unavailableUnique: parseInt(ir.br_unavail_unique || 0, 10),
              activeShortageUnique: parseInt(dr.br_active_shortage_unique || 0, 10)
            }
          }
        };
      };

      const { fromDate, toDate } = month && month !== 'all' ? monthToRangeDates(month) : { fromDate: null, toDate: null };
      const { startUtc, endUtc } = resolveCairoDateRangeBounds(fromDate, toDate);

      const cmpTargetMonth = resolveCompareMonthPeriod(month === 'all' ? getCurrentCairoMonthStr() : month, compareMonth);

      const [kpis, compareKpis, branchRes, listRes, chronicRes] = await Promise.all([
        computeMonthKpis(month),
        cmpTargetMonth ? computeMonthKpis(cmpTargetMonth) : Promise.resolve(null),
        (() => {
          const bParams = [];
          const itemTypeCond = buildMonTypeWhere('i.item_type', bParams);
          const defTypeCond = buildMonTypeWhere(defTypeExpr, bParams);
          let dateJoin = '';
          let defJoin = '';
          if (startUtc) {
            bParams.push(startUtc);
            dateJoin += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) >= $${bParams.length}::timestamptz`;
            defJoin += ` AND d.created_at >= $${bParams.length}::timestamptz`;
          }
          if (endUtc) {
            bParams.push(endUtc);
            dateJoin += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) < $${bParams.length}::timestamptz`;
            defJoin += ` AND d.created_at < $${bParams.length}::timestamptz`;
          }
          let brWhere = '';
          if (branchId && branchId !== 'all') {
            bParams.push(String(branchId).trim());
            brWhere = `WHERE b.id = $${bParams.length}`;
          }
          return db.query(`
            WITH item_br AS (
              SELECT
                o.branch_id,
                COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'delivered', 'ready_for_pickup'))::int AS fulfilled_items,
                COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS unavailable_items,
                COUNT(i.id) FILTER (WHERE i.item_status IN ('unavailable_in_market', 'unavailable'))::int AS unavailable_orders_items,
                COUNT(i.id) FILTER (WHERE i.item_status IN ('pending', 'pending_procurement', 'in_preparation'))::int AS pending_items
              FROM public.outstock_order_items i
              JOIN public.outstock_orders o ON i.order_id = o.id
              WHERE i.item_status <> 'cancelled_by_customer' ${orderTypeItemCond} ${itemTypeCond} ${dateJoin}
              GROUP BY o.branch_id
            ),
            def_br AS (
              SELECT
                d.branch_id,
                COUNT(DISTINCT LOWER(TRIM(d.medication_name)))
                  FILTER (WHERE d.status = 'market_shortage')::int AS active_shortages
              FROM public.outstock_deficiencies d
              LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
              LEFT JOIN public.outstock_orders o_def ON COALESCE(d.original_order_id, oi.order_id) = o_def.id
              WHERE 1=1 ${orderTypeDefCond} ${defTypeCond} ${defJoin}
              GROUP BY d.branch_id
            )
            SELECT
              b.id AS branch_id,
              b.name AS branch_name,
              COALESCE(ib.fulfilled_items, 0) AS fulfilled_items,
              COALESCE(ib.unavailable_items, 0) AS unavailable_items,
              COALESCE(ib.unavailable_orders_items, 0) AS unavailable_orders_items,
              COALESCE(ib.pending_items, 0) AS pending_items,
              COALESCE(db2.active_shortages, 0) AS active_shortages
            FROM public.outstock_branches b
            LEFT JOIN item_br ib ON b.id = ib.branch_id
            LEFT JOIN def_br db2 ON b.id = db2.branch_id
            ${brWhere}
            ORDER BY COALESCE(ib.fulfilled_items, 0) + COALESCE(ib.unavailable_items, 0) DESC, b.name ASC
          `, bParams);
        })(),
        (() => {
          const lParams = [];
          if (shortageScope === 'all') {
            let w = `WHERE i.item_status IN ('unavailable_in_market', 'unavailable') ${orderTypeItemCond}`;
            w += buildMonTypeWhere('i.item_type', lParams);
            if (branchId && branchId !== 'all') {
              lParams.push(String(branchId).trim());
              w += ` AND o.branch_id = $${lParams.length}`;
            }
            if (startUtc) {
              lParams.push(startUtc);
              w += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) >= $${lParams.length}::timestamptz`;
            }
            if (endUtc) {
              lParams.push(endUtc);
              w += ` AND COALESCE(i.sent_to_procurement_at, o.created_at) < $${lParams.length}::timestamptz`;
            }
            if (search && String(search).trim()) {
              lParams.push(`%${String(search).trim()}%`);
              w += ` AND (i.medication_name ILIKE $${lParams.length} OR COALESCE(b.name, '') ILIKE $${lParams.length})`;
            }
            return db.query(`
              SELECT
                MAX(TRIM(i.medication_name)) AS medication_name,
                CASE WHEN LOWER(TRIM(COALESCE(i.unit_type, 'pack'))) IN ('strip','شريط','شرائط','sub') THEN 'strip' ELSE 'pack' END AS unit_type,
                MAX(COALESCE(i.item_type, 'medication')) AS item_type,
                COUNT(DISTINCT o.branch_id)::int AS branches_count,
                STRING_AGG(DISTINCT COALESCE(b.name, o.branch_id), '، ') AS branch_name,
                COUNT(DISTINCT o.customer_id)::int AS customers_waiting_count,
                COUNT(DISTINCT o.id)::int AS orders_count,
                COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders_count,
                COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders_count,
                CASE
                  WHEN COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch') > 0
                   AND COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch') > 0 THEN 'mixed'
                  WHEN COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch') > 0 THEN 'branch'
                  ELSE 'customer'
                END AS order_type_scope,
                SUM(COALESCE(i.quantity, 1))::int AS total_wanted_qty,
                COUNT(i.id)::int AS occurrences_count,
                MAX(COALESCE(i.final_decision_at, i.procurement_replied_at, o.created_at)) AS created_at,
                MAX(i.procurement_notes) AS notes
              FROM public.outstock_order_items i
              JOIN public.outstock_orders o ON i.order_id = o.id
              LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
              ${w}
              GROUP BY LOWER(TRIM(i.medication_name)), 2
              ORDER BY orders_count DESC, total_wanted_qty DESC
              LIMIT 500
            `, lParams);
          }

          let w = `WHERE d.status = 'market_shortage' ${orderTypeDefCond}`;
          w += buildMonTypeWhere(defTypeExpr, lParams);
          if (branchId && branchId !== 'all') {
            lParams.push(String(branchId).trim());
            w += ` AND (d.branch_id = $${lParams.length} OR d.branch_id = 'all')`;
          }
          if (startUtc) {
            lParams.push(startUtc);
            w += ` AND d.created_at >= $${lParams.length}::timestamptz`;
          }
          if (endUtc) {
            lParams.push(endUtc);
            w += ` AND d.created_at < $${lParams.length}::timestamptz`;
          }
          if (search && String(search).trim()) {
            lParams.push(`%${String(search).trim()}%`);
            w += ` AND (d.medication_name ILIKE $${lParams.length} OR COALESCE(b.name, '') ILIKE $${lParams.length})`;
          }
          return db.query(`
            SELECT
              MAX(TRIM(d.medication_name)) AS medication_name,
              CASE WHEN LOWER(TRIM(COALESCE(d.unit_type, 'pack'))) IN ('strip','شريط','شرائط','sub') THEN 'strip' ELSE 'pack' END AS unit_type,
              MAX(${defTypeExpr}) AS item_type,
              COUNT(DISTINCT d.branch_id)::int AS branches_count,
              STRING_AGG(DISTINCT COALESCE(b.name, CASE WHEN d.branch_id = 'all' THEN 'كافة الفروع' ELSE d.branch_id END), '، ') AS branch_name,
              COUNT(DISTINCT d.customer_id)::int AS customers_waiting_count,
              COUNT(DISTINCT oi.order_id)::int AS orders_count,
              COUNT(DISTINCT COALESCE(d.original_order_id, oi.order_id)) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') <> 'branch')::int AS customer_orders_count,
              COUNT(DISTINCT COALESCE(d.original_order_id, oi.order_id)) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch')::int AS branch_orders_count,
              CASE
                WHEN COUNT(*) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') <> 'branch') > 0
                 AND COUNT(*) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch') > 0 THEN 'mixed'
                WHEN COUNT(*) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch') > 0 THEN 'branch'
                ELSE 'customer'
              END AS order_type_scope,
              SUM(COALESCE(d.requested_quantity, 1))::int AS total_wanted_qty,
              COUNT(d.id)::int AS occurrences_count,
              MAX(d.created_at) AS created_at,
              MAX(d.notes) AS notes
            FROM public.outstock_deficiencies d
            LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
            LEFT JOIN public.outstock_orders o_def ON COALESCE(d.original_order_id, oi.order_id) = o_def.id
            LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
            ${w}
            GROUP BY LOWER(TRIM(d.medication_name)), 2
            ORDER BY customers_waiting_count DESC, total_wanted_qty DESC
            LIMIT 500
          `, lParams);
        })(),
        (() => {
          const cParams = [];
          let cw = `WHERE d.status = 'market_shortage' ${orderTypeDefCond}`;
          cw += buildMonTypeWhere(defTypeExpr, cParams);
          if (branchId && branchId !== 'all') {
            cParams.push(String(branchId).trim());
            cw += ` AND (d.branch_id = $${cParams.length} OR d.branch_id = 'all')`;
          }
          return db.query(`
            SELECT
              MAX(TRIM(d.medication_name)) AS medication_name,
              COUNT(DISTINCT d.branch_id)::int AS branches_count,
              SUM(COALESCE(d.requested_quantity, 1))::int AS total_wanted_qty,
              COUNT(DISTINCT d.customer_id)::int AS customers_count,
              COUNT(*) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') <> 'branch')::int AS customer_orders_count,
              COUNT(*) FILTER (WHERE COALESCE(d.order_type, o_def.order_type, 'customer') = 'branch')::int AS branch_orders_count,
              STRING_AGG(DISTINCT COALESCE(b.name, d.branch_id), '، ') AS branch_names
            FROM public.outstock_deficiencies d
            LEFT JOIN public.outstock_order_items oi ON d.original_item_id = oi.id
            LEFT JOIN public.outstock_orders o_def ON COALESCE(d.original_order_id, oi.order_id) = o_def.id
            LEFT JOIN public.outstock_branches b ON d.branch_id = b.id
            ${cw}
            GROUP BY LOWER(TRIM(d.medication_name))
            HAVING COUNT(DISTINCT d.branch_id) >= 2 OR SUM(COALESCE(d.requested_quantity, 1)) >= 3
            ORDER BY branches_count DESC, total_wanted_qty DESC
            LIMIT 8
          `, cParams).catch(() => ({ rows: [] }));
        })()
      ]);

      const comparison = compareKpis ? {
        compareMonth: cmpTargetMonth,
        compareKpis,
        deltas: {
          fulfillmentRateDelta: kpis.fulfillmentRate - compareKpis.fulfillmentRate,
          fulfilledDelta: kpis.fulfilledItems - compareKpis.fulfilledItems,
          activeShortageDelta: kpis.activeShortageUnique - compareKpis.activeShortageUnique,
          historicalUnavailableDelta: kpis.historicalUnavailableUnique - compareKpis.historicalUnavailableUnique,
          pendingDelta: kpis.pendingProcurementItems - compareKpis.pendingProcurementItems
        }
      } : null;

      const branchBreakdown = (branchRes.rows || []).map(b => {
        const f = parseInt(b.fulfilled_items || 0, 10);
        const u = parseInt(b.unavailable_orders_items || b.unavailable_items || 0, 10);
        const tot = f + u;
        return {
          ...b,
          fulfilled_items: f,
          unavailable_items: parseInt(b.unavailable_items || 0, 10),
          unavailable_orders_items: u,
          pending_items: parseInt(b.pending_items || 0, 10),
          active_shortages: parseInt(b.active_shortages || 0, 10),
          fulfillment_rate: tot > 0 ? Math.round((f / tot) * 100) : 100
        };
      });

      const payload = {
        success: true,
        month,
        itemType: cleanItemType,
        orderType: cleanOrderType,
        shortageScope,
        kpis,
        comparison,
        branchBreakdown,
        chronicShortages: chronicRes.rows || [],
        unavailableItems: listRes.rows || []
      };
      setOwnerCache(cacheKey, payload, isHistorical ? 180000 : 30000, { isHistorical });
      res.json(payload);
    } catch (err) {
      console.error('[Owner Procurement Monitoring Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.5 تفاصيل طلبات فرع محدد من التقارير المالية مع أزمنة ردود المشتريات ──
  app.get('/api/outstock/owner/branch-financial-orders', authMiddleware, async (req, res) => {
    try {
      const {
        branchId = '',
        fromDate = '',
        toDate = '',
        month = '',
        orderType = 'customer',
        status = 'all', // 'all' | 'delivered' | 'active' | 'cancelled'
        search = '',
        page = '1',
        pageSize = '40'
      } = req.query || {};

      if (!branchId || branchId === 'all') {
        return res.status(400).json({ success: false, error: 'معرّف الفرع مطلوب' });
      }

      let effFrom = fromDate || null;
      let effTo = toDate || null;
      if (!effFrom && !effTo && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(month);
        effFrom = mr.fromDate;
        effTo = mr.toDate;
      }
      const { startUtc, endUtc } = resolveCairoDateRangeBounds(effFrom, effTo);

      const cleanOrderType = ['customer', 'branch', 'all'].includes(String(orderType || 'customer').toLowerCase())
        ? String(orderType || 'customer').toLowerCase()
        : 'customer';
      const params = [String(branchId).trim()];
      let whereSql = `WHERE o.branch_id = $1`;
      if (cleanOrderType === 'branch') {
        whereSql += ` AND o.order_type = 'branch'`;
      } else if (cleanOrderType === 'customer') {
        whereSql += ` AND COALESCE(o.order_type, 'customer') <> 'branch'`;
      }

      if (status === 'delivered') {
        whereSql += ` AND o.order_status IN ('delivered', 'partially_delivered')`;
        if (startUtc) {
          params.push(startUtc);
          whereSql += ` AND COALESCE(o.delivered_at, o.created_at) >= $${params.length}::timestamptz`;
        }
        if (endUtc) {
          params.push(endUtc);
          whereSql += ` AND COALESCE(o.delivered_at, o.created_at) < $${params.length}::timestamptz`;
        }
      } else {
        if (status === 'active') {
          whereSql += ` AND o.order_status IN ('pending_procurement', 'in_preparation', 'partially_restocked', 'ready_for_pickup', 'partially_delivered')`;
        } else if (status === 'cancelled') {
          whereSql += ` AND o.order_status IN ('cancelled', 'returned', 'all_returned')`;
        }
        if (startUtc) {
          params.push(startUtc);
          whereSql += ` AND o.created_at >= $${params.length}::timestamptz`;
        }
        if (endUtc) {
          params.push(endUtc);
          whereSql += ` AND o.created_at < $${params.length}::timestamptz`;
        }
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const sIdx = params.length;
        whereSql += ` AND (o.order_number ILIKE $${sIdx} OR COALESCE(c.full_name, '') ILIKE $${sIdx} OR COALESCE(c.whatsapp_phone, '') ILIKE $${sIdx})`;
      }

      const limitNum = Math.min(100, Math.max(10, parseInt(pageSize || 40, 10) || 40));
      const pageNum = Math.max(1, parseInt(page || 1, 10) || 1);
      const offsetNum = (pageNum - 1) * limitNum;

      const countRes = await db.query(`
        SELECT COUNT(*)::int AS cnt
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        ${whereSql}
      `, params);
      const totalCount = parseInt(countRes.rows[0]?.cnt || 0, 10);

      params.push(limitNum, offsetNum);
      const ordRes = await db.query(`
        SELECT
          o.id,
          o.order_number,
          COALESCE(o.order_type, 'customer') AS order_type,
          o.branch_request_reason,
          o.order_status,
          o.total_amount,
          o.discount_value,
          o.net_amount,
          o.paid_amount,
          o.remaining_amount,
          o.responsible_pharmacist,
          o.order_receiver_code,
          o.order_receiver_name,
          o.delivered_by_name,
          o.delivered_by_code,
          o.created_at,
          o.delivered_at,
          c.full_name AS customer_name,
          c.whatsapp_phone AS customer_phone,
          COALESCE(json_agg(
            json_build_object(
              'id', i.id,
              'medicationName', i.medication_name,
              'itemType', COALESCE(i.item_type, 'medication'),
              'unitType', COALESCE(i.unit_type, 'pack'),
              'quantity', i.quantity,
              'unitPrice', i.unit_price,
              'totalPrice', i.total_price,
              'itemStatus', i.item_status,
              'prunedFromBill', COALESCE(i.pruned_from_bill, false),
              'procurementNotes', i.procurement_notes,
              'procurementRepliedBy', COALESCE(i.final_decision_by, i.procurement_replied_by, i.in_preparation_by),
              'sentToProcurementAt', COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at),
              'inPreparationAt', i.in_preparation_at,
              'inPreparationBy', i.in_preparation_by,
              'finalDecisionAt', COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_at ELSE NULL END),
              'finalDecisionBy', i.final_decision_by,
              'deliveredAt', COALESCE(i.delivered_at, o.delivered_at)
            ) ORDER BY i.created_at ASC
          ) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
        ${whereSql}
        GROUP BY o.id, c.full_name, c.whatsapp_phone
        ORDER BY o.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `, params);

      res.json({
        success: true,
        orderType: cleanOrderType,
        orders: ordRes.rows,
        pagination: {
          page: pageNum,
          pageSize: limitNum,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limitNum))
        }
      });
    } catch (err) {
      console.error('[Owner Branch Financial Orders Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.6 تقرير مبيعات وحجوزات الموظفين المجمع من الخادم + أبطال المتابعة بالأصناف المتوفرة + رادار مقارنة الشهور ──
  app.get('/api/outstock/owner/employee-sales', authMiddleware, async (req, res) => {
    try {
      const {
        branchId = 'all',
        orderType = 'customer', // 'customer' | 'branch' | 'all'
        statusFilter = 'all', // 'all' | 'delivered' | 'pending' | 'cancelled'
        smartSearch = '',
        search = '',
        employeeSearch = '',
        customerSearch = '',
        fromDate = '',
        toDate = '',
        month = '',
        compareMonth = 'prev', // 'prev' | 'current' | 'none' | 'YYYY-MM'
        commissionType = 'fixed',
        commissionValue = '5',
        page = '1',
        pageSize = '60',
        forceRefresh = ''
      } = req.query || {};

      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'customer').toLowerCase())
        ? String(orderType || 'customer').toLowerCase()
        : 'customer';
      const unifiedSearch = String(smartSearch || search || '').trim();
      let effFrom = fromDate || null;
      let effTo = toDate || null;
      if (!effFrom && !effTo && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(month);
        effFrom = mr.fromDate;
        effTo = mr.toDate;
      }

      const curYm = getCurrentCairoMonthTag();
      const isHistorical = Boolean(effTo && effTo.slice(0, 7) < curYm);
      const cacheKey = `empsales:${cleanOrderType}:${branchId}:${statusFilter}:${effFrom || ''}:${effTo || ''}:${compareMonth}:${commissionType}:${commissionValue}:${unifiedSearch}:${employeeSearch}:${customerSearch}:${page}:${pageSize}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(cacheKey);
        if (cached) return res.json(cached);
      }

      const buildOrdersWhere = (rangeFrom, rangeTo, otOverride = cleanOrderType) => {
        const { startUtc, endUtc } = resolveCairoDateRangeBounds(rangeFrom, rangeTo);
        const p = [];
        let w = 'WHERE 1=1';
        if (otOverride === 'branch') {
          w += ` AND o.order_type = 'branch'`;
        } else if (otOverride === 'customer') {
          w += ` AND COALESCE(o.order_type, 'customer') <> 'branch'`;
        }
        if (branchId && branchId !== 'all') {
          p.push(String(branchId).trim());
          w += ` AND o.branch_id = $${p.length}`;
        }
        if (statusFilter === 'delivered') {
          w += ` AND o.order_status IN ('delivered', 'partially_delivered')`;
        } else if (statusFilter === 'ready_for_pickup') {
          w += ` AND o.order_status IN ('ready_for_pickup', 'partially_available')`;
        } else if (statusFilter === 'in_preparation') {
          w += ` AND o.order_status = 'in_preparation'`;
        } else if (statusFilter === 'pending_procurement') {
          w += ` AND o.order_status IN ('pending_procurement', 'pending')`;
        } else if (statusFilter === 'unavailable') {
          w += ` AND o.order_status IN ('all_unavailable', 'unavailable_in_market', 'unavailable')`;
        } else if (statusFilter === 'cancelled') {
          w += ` AND o.order_status IN ('cancelled', 'returned', 'all_returned')`;
        } else if (statusFilter === 'pending') {
          w += ` AND o.order_status NOT IN ('delivered', 'partially_delivered', 'cancelled', 'returned', 'all_returned')`;
        }
        if (startUtc) {
          p.push(startUtc);
          w += ` AND o.created_at >= $${p.length}::timestamptz`;
        }
        if (endUtc) {
          p.push(endUtc);
          w += ` AND o.created_at < $${p.length}::timestamptz`;
        }
        if (unifiedSearch) {
          p.push(`%${unifiedSearch}%`);
          const idx = p.length;
          w += ` AND (
            o.order_number ILIKE $${idx}
            OR COALESCE(o.order_receiver_code, '') ILIKE $${idx}
            OR COALESCE(o.order_receiver_name, o.responsible_pharmacist, '') ILIKE $${idx}
            OR COALESCE(o.delivered_by_code, '') ILIKE $${idx}
            OR COALESCE(o.delivered_by_name, '') ILIKE $${idx}
            OR COALESCE(c.full_name, '') ILIKE $${idx}
            OR COALESCE(c.whatsapp_phone, '') ILIKE $${idx}
            OR EXISTS (
              SELECT 1 FROM public.outstock_order_items si
              WHERE si.order_id = o.id AND si.medication_name ILIKE $${idx}
            )
          )`;
        }
        if (employeeSearch && String(employeeSearch).trim()) {
          p.push(`%${String(employeeSearch).trim()}%`);
          const idx = p.length;
          w += ` AND (
            COALESCE(o.order_receiver_code, '') ILIKE $${idx}
            OR COALESCE(o.order_receiver_name, o.responsible_pharmacist, '') ILIKE $${idx}
            OR COALESCE(o.delivered_by_code, '') ILIKE $${idx}
            OR COALESCE(o.delivered_by_name, '') ILIKE $${idx}
          )`;
        }
        if (customerSearch && String(customerSearch).trim()) {
          p.push(`%${String(customerSearch).trim()}%`);
          const idx = p.length;
          w += ` AND (
            o.order_number ILIKE $${idx}
            OR COALESCE(c.full_name, '') ILIKE $${idx}
            OR COALESCE(c.whatsapp_phone, '') ILIKE $${idx}
          )`;
        }
        return { whereSql: w, params: p };
      };

      const curQ = buildOrdersWhere(effFrom, effTo);
      const splitQ = buildOrdersWhere(effFrom, effTo, 'all');
      const commValNum = parseFloat(commissionValue) || 0;

      const computeSummaryAndEmps = async (qObj) => {
        const [ovRes, empRes] = await Promise.all([
          db.query(`
            WITH ord_item_flags AS (
              SELECT
                o.id,
                o.order_status,
                o.net_amount,
                o.total_amount,
                o.paid_amount,
                COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS booked_items_cnt,
                COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup', 'delivered'))::int AS avail_items_cnt,
                COUNT(i.id) FILTER (WHERE i.item_status = 'delivered')::int AS deliv_items_cnt
              FROM public.outstock_orders o
              LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
              LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
              ${qObj.whereSql}
              GROUP BY o.id
            )
            SELECT
              COUNT(id)::int AS total_booked,
              COUNT(id) FILTER (WHERE avail_items_cnt > 0 OR order_status IN ('ready_for_pickup', 'partially_available', 'delivered', 'partially_delivered'))::int AS total_available_orders,
              COUNT(id) FILTER (WHERE order_status IN ('delivered', 'partially_delivered'))::int AS total_delivered,
              COALESCE(SUM(booked_items_cnt), 0)::int AS total_booked_items,
              COALESCE(SUM(avail_items_cnt), 0)::int AS total_available_items,
              COALESCE(SUM(deliv_items_cnt), 0)::int AS total_delivered_items,
              COALESCE(SUM(COALESCE(net_amount, total_amount, 0)), 0) AS total_sales,
              COALESCE(SUM(COALESCE(net_amount, total_amount, 0)) FILTER (WHERE order_status IN ('delivered', 'partially_delivered')), 0) AS delivered_sales,
              COALESCE(SUM(COALESCE(paid_amount, 0)), 0) AS total_deposits
            FROM ord_item_flags
          `, qObj.params),
          db.query(`
            WITH ord_per_emp AS (
              SELECT
                o.id,
                o.branch_id,
                o.order_status,
                o.net_amount,
                o.total_amount,
                o.paid_amount,
                o.sent_to_procurement_at,
                o.created_at,
                COALESCE(NULLIF(TRIM(o.order_receiver_code), ''), 'بدون كود') AS emp_code,
                COALESCE(NULLIF(TRIM(o.order_receiver_name), ''), NULLIF(TRIM(o.responsible_pharmacist), ''), 'صيدلي الفرع') AS emp_name,
                COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS booked_items_cnt,
                COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup', 'delivered'))::int AS avail_items_cnt,
                COUNT(i.id) FILTER (WHERE i.item_status = 'delivered')::int AS deliv_items_cnt
              FROM public.outstock_orders o
              LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
              LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
              ${qObj.whereSql}
              GROUP BY o.id
            )
            SELECT
              ope.emp_code,
              ope.emp_name,
              MAX(COALESCE(b.name, 'الفرع')) AS branch_name,
              COUNT(ope.id)::int AS total_orders,
              COUNT(ope.id) FILTER (WHERE COALESCE(ope.sent_to_procurement_at, ope.created_at) IS NOT NULL)::int AS sent_to_proc_orders,
              COUNT(ope.id) FILTER (WHERE ope.avail_items_cnt > 0 OR ope.order_status IN ('ready_for_pickup', 'partially_available', 'delivered', 'partially_delivered'))::int AS available_orders,
              COUNT(ope.id) FILTER (WHERE ope.order_status IN ('delivered', 'partially_delivered'))::int AS delivered_orders,
              COUNT(ope.id) FILTER (WHERE ope.order_status IN ('cancelled', 'returned', 'all_returned'))::int AS cancelled_orders,
              COUNT(ope.id) FILTER (WHERE ope.order_status NOT IN ('delivered', 'partially_delivered', 'cancelled', 'returned', 'all_returned'))::int AS pending_orders,
              COALESCE(SUM(ope.booked_items_cnt), 0)::int AS booked_items,
              COALESCE(SUM(ope.avail_items_cnt), 0)::int AS available_items,
              COALESCE(SUM(ope.deliv_items_cnt), 0)::int AS delivered_items,
              COALESCE(SUM(COALESCE(ope.net_amount, ope.total_amount, 0)) FILTER (WHERE ope.order_status NOT IN ('cancelled', 'returned', 'all_returned')), 0) AS total_sales_amount,
              COALESCE(SUM(COALESCE(ope.net_amount, ope.total_amount, 0)) FILTER (WHERE ope.order_status IN ('delivered', 'partially_delivered')), 0) AS delivered_sales_amount,
              COALESCE(SUM(COALESCE(ope.paid_amount, 0)) FILTER (WHERE ope.order_status NOT IN ('cancelled', 'returned', 'all_returned')), 0) AS total_deposit_amount
            FROM ord_per_emp ope
            LEFT JOIN public.outstock_branches b ON ope.branch_id = b.id
            GROUP BY ope.emp_code, ope.emp_name
            ORDER BY delivered_items DESC, delivered_orders DESC, total_sales_amount DESC
          `, qObj.params)
        ]);

        const ov = ovRes.rows[0] || {};
        const totalBooked = parseInt(ov.total_booked || 0, 10);
        const totalAvailableOrders = parseInt(ov.total_available_orders || 0, 10);
        const totalDelivered = parseInt(ov.total_delivered || 0, 10);
        const totalBookedItems = parseInt(ov.total_booked_items || 0, 10);
        const totalAvailableItems = parseInt(ov.total_available_items || 0, 10);
        const totalDeliveredItems = parseInt(ov.total_delivered_items || 0, 10);

        const employees = (empRes.rows || []).map(e => {
          const totOrd = parseInt(e.total_orders || 0, 10);
          const availOrd = parseInt(e.available_orders || 0, 10);
          const delOrd = parseInt(e.delivered_orders || 0, 10);
          const bookedItm = parseInt(e.booked_items || 0, 10);
          const availItm = parseInt(e.available_items || 0, 10);
          const delItm = parseInt(e.delivered_items || 0, 10);
          const delSales = parseFloat(e.delivered_sales_amount || 0);
          const totSales = parseFloat(e.total_sales_amount || 0);
          const commissionEarned = commissionType === 'fixed'
            ? delOrd * commValNum
            : (delSales * commValNum) / 100;
          const orderDeliveryRate = availOrd > 0 ? Math.round((delOrd / availOrd) * 100) : 0;
          const itemDeliveryRate = availItm > 0 ? Math.round((delItm / availItm) * 100) : 0;
          const fulfillmentRate = availItm > 0 ? itemDeliveryRate : orderDeliveryRate;
          return {
            code: e.emp_code,
            name: e.emp_name,
            branchName: e.branch_name,
            totalOrders: totOrd,
            sentToProcurementOrders: parseInt(e.sent_to_proc_orders || totOrd, 10),
            availableOrders: availOrd,
            deliveredOrders: delOrd,
            pendingOrders: parseInt(e.pending_orders || 0, 10),
            cancelledOrders: parseInt(e.cancelled_orders || 0, 10),
            bookedItems: bookedItm,
            availableItems: availItm,
            deliveredItems: delItm,
            orderDeliveryRate,
            itemDeliveryRate,
            conversionRate: fulfillmentRate,
            fulfillmentRate,
            avgOrderValue: totOrd > 0 ? Math.round(totSales / totOrd) : 0,
            totalSalesAmount: totSales,
            deliveredSalesAmount: delSales,
            totalDepositAmount: parseFloat(e.total_deposit_amount || 0),
            commissionEarned: parseFloat(commissionEarned.toFixed(2)),
            earnedCommission: parseFloat(commissionEarned.toFixed(2))
          };
        });

        const totalCommissions = parseFloat(employees.reduce((acc, e) => acc + (e.commissionEarned || 0), 0).toFixed(2));

        return {
          overallStats: {
            totalBooked,
            totalAvailableOrders,
            totalDelivered,
            totalBookedItems,
            totalAvailableItems,
            totalDeliveredItems,
            totalSales: parseFloat(ov.total_sales || 0),
            deliveredSales: parseFloat(ov.delivered_sales || 0),
            totalDeposits: parseFloat(ov.total_deposits || 0),
            totalCommissions,
            overallFulfillmentRate: totalAvailableItems > 0
              ? Math.round((totalDeliveredItems / totalAvailableItems) * 100)
              : (totalAvailableOrders > 0 ? Math.round((totalDelivered / totalAvailableOrders) * 100) : 0),
            orderFulfillmentRate: totalAvailableOrders > 0 ? Math.round((totalDelivered / totalAvailableOrders) * 100) : 0,
            itemFulfillmentRate: totalAvailableItems > 0 ? Math.round((totalDeliveredItems / totalAvailableItems) * 100) : 0
          },
          employees
        };
      };

      const cmpTargetMonth = resolveCompareMonthPeriod(month && month !== 'all' ? month : getCurrentCairoMonthStr(), compareMonth);
      const cmpRange = cmpTargetMonth ? monthToRangeDates(cmpTargetMonth) : null;

      const limitNum = Math.min(120, Math.max(15, parseInt(pageSize || 60, 10) || 60));
      const pageNum = Math.max(1, parseInt(page || 1, 10) || 1);
      const offsetNum = (pageNum - 1) * limitNum;

      const detailParams = [...curQ.params, limitNum, offsetNum];

      // أعلى 3 موظفين في حجز طلبات العملاء ومتابعة تسليمها (مربوط بالطلبات والأصناف المتوفرة + المسلمة معاً)
      const top3Params = [];
      let top3Where = `WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('cancelled', 'returned', 'all_returned')`;
      if (branchId && branchId !== 'all') {
        top3Params.push(String(branchId).trim());
        top3Where += ` AND o.branch_id = $${top3Params.length}`;
      }
      const { startUtc: t3Start, endUtc: t3End } = resolveCairoDateRangeBounds(effFrom, effTo);
      if (t3Start) {
        top3Params.push(t3Start);
        top3Where += ` AND o.created_at >= $${top3Params.length}::timestamptz`;
      }
      if (t3End) {
        top3Params.push(t3End);
        top3Where += ` AND o.created_at < $${top3Params.length}::timestamptz`;
      }

      const [curData, cmpData, detailCountRes, detailRowsRes, top3Res, splitRes] = await Promise.all([
        computeSummaryAndEmps(curQ),
        cmpRange ? computeSummaryAndEmps(buildOrdersWhere(cmpRange.fromDate, cmpRange.toDate)) : Promise.resolve(null),
        db.query(`
          SELECT COUNT(*)::int AS cnt
          FROM public.outstock_orders o
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          ${curQ.whereSql}
        `, curQ.params),
        db.query(`
          SELECT
            o.id,
            o.order_number,
            COALESCE(o.order_type, 'customer') AS order_type,
            o.branch_request_reason,
            o.branch_id,
            COALESCE(b.name, 'الفرع') AS branch_name,
            o.order_receiver_code,
            COALESCE(o.order_receiver_name, o.responsible_pharmacist, 'صيدلي الفرع') AS order_receiver_name,
            o.responsible_pharmacist,
            o.delivered_by_code,
            o.delivered_by_name,
            o.total_amount,
            o.discount_value,
            o.net_amount,
            o.paid_amount,
            o.remaining_amount,
            o.order_status,
            o.created_at,
            o.delivered_at,
            c.full_name AS customer_name,
            c.whatsapp_phone AS customer_phone,
            COALESCE(json_agg(
              json_build_object(
                'id', i.id,
                'medicationName', i.medication_name,
                'medication_name', i.medication_name,
                'itemType', COALESCE(i.item_type, 'medication'),
                'unitType', COALESCE(i.unit_type, 'pack'),
                'quantity', i.quantity,
                'unitPrice', i.unit_price,
                'totalPrice', i.total_price,
                'itemStatus', i.item_status,
                'procurementNotes', i.procurement_notes,
                'procurementRepliedBy', COALESCE(i.final_decision_by, i.procurement_replied_by, i.in_preparation_by),
                'sentToProcurementAt', COALESCE(i.sent_to_procurement_at, o.sent_to_procurement_at, o.created_at),
                'inPreparationAt', i.in_preparation_at,
                'finalDecisionAt', COALESCE(i.final_decision_at, CASE WHEN LOWER(COALESCE(i.item_status, '')) NOT IN ('pending', 'pending_procurement', 'in_preparation') THEN i.procurement_replied_at ELSE NULL END),
                'deliveredAt', COALESCE(i.delivered_at, o.delivered_at)
              ) ORDER BY i.created_at ASC
            ) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
          FROM public.outstock_orders o
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
          LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
          ${curQ.whereSql}
          GROUP BY o.id, b.name, c.full_name, c.whatsapp_phone
          ORDER BY o.created_at DESC
          LIMIT $${detailParams.length - 1} OFFSET $${detailParams.length}
        `, detailParams),
        db.query(`
          WITH emp_orders AS (
            SELECT
              o.id,
              o.branch_id,
              o.order_status,
              o.sent_to_procurement_at,
              o.created_at,
              COALESCE(NULLIF(TRIM(o.order_receiver_code), ''), 'بدون كود') AS emp_code,
              COALESCE(NULLIF(TRIM(o.order_receiver_name), ''), NULLIF(TRIM(o.responsible_pharmacist), ''), 'صيدلي الفرع') AS emp_name,
              COUNT(i.id) FILTER (WHERE i.item_status <> 'cancelled_by_customer')::int AS booked_items_cnt,
              COUNT(i.id) FILTER (WHERE i.item_status IN ('available_by_procurement', 'available', 'ready_for_pickup', 'delivered'))::int AS avail_items_cnt,
              COUNT(i.id) FILTER (WHERE i.item_status = 'delivered')::int AS deliv_items_cnt
            FROM public.outstock_orders o
            LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
            ${top3Where}
            GROUP BY o.id
          )
          SELECT
            eo.emp_code,
            eo.emp_name,
            MAX(COALESCE(b.name, 'الفرع')) AS branch_name,
            COUNT(eo.id)::int AS total_booked_orders,
            COUNT(eo.id) FILTER (WHERE COALESCE(eo.sent_to_procurement_at, eo.created_at) IS NOT NULL)::int AS sent_to_proc_orders,
            COUNT(eo.id) FILTER (WHERE eo.avail_items_cnt > 0 OR eo.order_status IN ('ready_for_pickup', 'partially_available', 'delivered', 'partially_delivered'))::int AS available_orders,
            COUNT(eo.id) FILTER (WHERE eo.order_status IN ('delivered', 'partially_delivered'))::int AS delivered_orders,
            COALESCE(SUM(eo.booked_items_cnt), 0)::int AS booked_items,
            COALESCE(SUM(eo.avail_items_cnt), 0)::int AS available_items,
            COALESCE(SUM(eo.deliv_items_cnt), 0)::int AS delivered_items
          FROM emp_orders eo
          LEFT JOIN public.outstock_branches b ON eo.branch_id = b.id
          GROUP BY eo.emp_code, eo.emp_name
          ORDER BY delivered_items DESC, delivered_orders DESC, available_items DESC, total_booked_orders DESC
          LIMIT 3
        `, top3Params).catch(() => ({ rows: [] })),
        db.query(`
          SELECT
            COUNT(DISTINCT o.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
            COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS customer_items,
            COUNT(DISTINCT o.id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders,
            COUNT(i.id) FILTER (WHERE o.order_type = 'branch' AND i.item_status <> 'cancelled_by_customer')::int AS branch_items
          FROM public.outstock_orders o
          LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
          LEFT JOIN public.outstock_order_items i ON o.id = i.order_id
          ${splitQ.whereSql}
        `, splitQ.params).catch(() => ({ rows: [{}] }))
      ]);

      const top3BookedEmployees = (top3Res?.rows || []).map((t, i) => {
        const booked = parseInt(t.total_booked_orders || 0, 10);
        const sent = parseInt(t.sent_to_proc_orders || booked, 10);
        const availOrders = parseInt(t.available_orders || 0, 10);
        const delivered = parseInt(t.delivered_orders || 0, 10);
        const bookedItems = parseInt(t.booked_items || 0, 10);
        const availableItems = parseInt(t.available_items || 0, 10);
        const deliveredItems = parseInt(t.delivered_items || 0, 10);
        const orderDeliveryRate = availOrders > 0 ? Math.min(100, Math.round((delivered / availOrders) * 100)) : 0;
        const itemDeliveryRate = availableItems > 0 ? Math.min(100, Math.round((deliveredItems / availableItems) * 100)) : 0;
        return {
          rank: i + 1,
          code: t.emp_code,
          name: t.emp_name,
          branchName: t.branch_name,
          totalOrders: booked,
          sentToProcurementOrders: sent,
          availableOrders: availOrders,
          deliveredOrders: delivered,
          orderDeliveryRate,
          bookedItems,
          availableItems,
          deliveredItems,
          itemDeliveryRate,
          fulfillmentRate: availableItems > 0 ? itemDeliveryRate : orderDeliveryRate
        };
      });

      const spRow = splitRes?.rows?.[0] || {};
      const splitSummary = {
        customer: {
          orders: parseInt(spRow.customer_orders || 0, 10),
          items: parseInt(spRow.customer_items || 0, 10)
        },
        branch: {
          orders: parseInt(spRow.branch_orders || 0, 10),
          items: parseInt(spRow.branch_items || 0, 10)
        }
      };

      const totalCount = parseInt(detailCountRes.rows[0]?.cnt || 0, 10);
      const comparison = cmpData ? {
        compareMonth: cmpTargetMonth,
        compareOverallStats: cmpData.overallStats,
        deltas: {
          bookedDelta: curData.overallStats.totalBooked - cmpData.overallStats.totalBooked,
          deliveredDelta: curData.overallStats.totalDelivered - cmpData.overallStats.totalDelivered,
          salesDelta: parseFloat((curData.overallStats.totalSales - cmpData.overallStats.totalSales).toFixed(2)),
          salesPct: cmpData.overallStats.totalSales > 0
            ? parseFloat((((curData.overallStats.totalSales - cmpData.overallStats.totalSales) / cmpData.overallStats.totalSales) * 100).toFixed(1))
            : null,
          fulfillmentDelta: curData.overallStats.overallFulfillmentRate - cmpData.overallStats.overallFulfillmentRate
        }
      } : null;

      const payload = {
        success: true,
        orderType: cleanOrderType,
        month: month || 'all',
        splitSummary,
        overallStats: curData.overallStats,
        top3BookedEmployees,
        employees: curData.employees,
        comparison,
        orders: detailRowsRes.rows,
        pagination: {
          page: pageNum,
          pageSize: limitNum,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limitNum))
        }
      };
      setOwnerCache(cacheKey, payload, isHistorical ? 180000 : 30000, { isHistorical });
      res.json(payload);
    } catch (err) {
      console.error('[Owner Employee Sales Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 8.7 تقييم أداء مسؤولي المشتريات على الخادم (بدلاً من جلب 1000 طلب للعميل) ──
  app.get('/api/outstock/owner/procurement-team-kpi', authMiddleware, async (req, res) => {
    try {
      const {
        branchId = 'all',
        orderType = 'all', // 'all' | 'customer' | 'branch'
        dateRangeType = 'month', // 'today' | 'week' | 'month' | 'month_pick' | 'all'
        month = '',
        search = '',
        forceRefresh = ''
      } = req.query || {};

      const cleanOrderType = ['all', 'customer', 'branch'].includes(String(orderType || 'all').toLowerCase())
        ? String(orderType || 'all').toLowerCase()
        : 'all';

      let fromDate = null;
      let toDate = null;
      const todayCairo = getCurrentCairoMonthTag();
      const fullTodayCairo = (() => {
        try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()); }
        catch { return new Date().toISOString().slice(0, 10); }
      })();

      if (dateRangeType === 'today') {
        fromDate = fullTodayCairo;
        toDate = fullTodayCairo;
      } else if (dateRangeType === 'week') {
        fromDate = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
        toDate = fullTodayCairo;
      } else if (dateRangeType === 'month') {
        fromDate = `${todayCairo}-01`;
        toDate = fullTodayCairo;
      } else if (dateRangeType === 'month_pick' && month && /^\d{4}-\d{2}$/.test(String(month))) {
        const mr = monthToRangeDates(String(month));
        fromDate = mr.fromDate;
        toDate = mr.toDate;
      }

      const isHistorical = Boolean(toDate && toDate.slice(0, 7) < todayCairo);
      const kpiCacheKey = `teamkpi:${cleanOrderType}:${branchId}:${dateRangeType}:${month}:${String(search || '').trim().toLowerCase()}`;
      if (forceRefresh !== '1' && forceRefresh !== 'true') {
        const cached = getOwnerCache(kpiCacheKey);
        if (cached) return res.json(cached);
      }

      const { startUtc, endUtc } = resolveCairoDateRangeBounds(fromDate, toDate);
      const params = [];
      let whereSql = `WHERE COALESCE(NULLIF(TRIM(COALESCE(i.final_decision_by, i.procurement_replied_by, o.procurement_replied_by, i.in_preparation_by)), ''), '') <> ''`;
      if (branchId && branchId !== 'all') {
        params.push(String(branchId).trim());
        whereSql += ` AND o.branch_id = $${params.length}`;
      }
      if (startUtc) {
        params.push(startUtc);
        whereSql += ` AND o.created_at >= $${params.length}::timestamptz`;
      }
      if (endUtc) {
        params.push(endUtc);
        whereSql += ` AND o.created_at < $${params.length}::timestamptz`;
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        whereSql += ` AND COALESCE(i.final_decision_by, i.procurement_replied_by, o.procurement_replied_by, i.in_preparation_by, '') ILIKE $${params.length}`;
      }

      const otFilter = cleanOrderType === 'branch'
        ? ` AND o.order_type = 'branch'`
        : cleanOrderType === 'customer'
          ? ` AND COALESCE(o.order_type, 'customer') <> 'branch'`
          : '';

      const officerExpr = `TRIM(COALESCE(NULLIF(TRIM(i.final_decision_by), ''), NULLIF(TRIM(i.procurement_replied_by), ''), NULLIF(TRIM(o.procurement_replied_by), ''), TRIM(i.in_preparation_by)))`;
      const availCond = `LOWER(COALESCE(i.item_status, '')) IN ('available', 'available_by_procurement', 'delivered', 'ready_for_pickup', 'restocked', 'restocked_available')`;
      const unavailCond = `(LOWER(COALESCE(i.item_status, '')) IN ('unavailable', 'unavailable_in_market') OR COALESCE(i.pruned_from_bill, false) = true)`;

      const [teamRes, splitRes] = await Promise.all([
        db.query(`
          SELECT
            ${officerExpr} AS officer_name,
            COUNT(i.id)::int AS total_handled,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name)))::int AS unique_handled,
            COUNT(DISTINCT i.order_id)::int AS handled_orders_count,
            COUNT(i.id) FILTER (WHERE ${availCond})::int AS fulfilled_count,
            COUNT(i.id) FILTER (WHERE ${unavailCond})::int AS unavailable_count,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE ${unavailCond})::int AS unique_unavailable_count,
            COUNT(DISTINCT i.order_id) FILTER (WHERE ${unavailCond})::int AS unavailable_orders_count,
            COUNT(i.id) FILTER (WHERE NOT (${availCond}) AND NOT (${unavailCond}))::int AS pending_count,
            COALESCE(SUM(COALESCE(i.total_price, i.quantity * i.unit_price, 0)) FILTER (WHERE ${availCond}), 0) AS total_value_fulfilled,
            COALESCE(AVG(COALESCE(i.final_business_minutes, i.prep_business_minutes)) FILTER (WHERE COALESCE(i.final_business_minutes, i.prep_business_minutes) > 0), 0) AS avg_response_min,
            COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_items,
            COUNT(DISTINCT i.order_id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
            COUNT(i.id) FILTER (WHERE o.order_type = 'branch')::int AS branch_items,
            COUNT(DISTINCT i.order_id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          ${whereSql} ${otFilter}
          GROUP BY 1
          ORDER BY fulfilled_count DESC, total_handled DESC
        `, params),
        db.query(`
          SELECT
            COUNT(DISTINCT i.order_id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_orders,
            COUNT(i.id) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE COALESCE(o.order_type, 'customer') <> 'branch')::int AS customer_unique_items,
            COUNT(DISTINCT i.order_id) FILTER (WHERE o.order_type = 'branch')::int AS branch_orders,
            COUNT(i.id) FILTER (WHERE o.order_type = 'branch')::int AS branch_items,
            COUNT(DISTINCT LOWER(TRIM(i.medication_name))) FILTER (WHERE o.order_type = 'branch')::int AS branch_unique_items
          FROM public.outstock_order_items i
          JOIN public.outstock_orders o ON i.order_id = o.id
          ${whereSql}
        `, params)
      ]);

      const team = (teamRes.rows || []).map((r) => {
        const fulfilled = parseInt(r.fulfilled_count || 0, 10);
        const unavail = parseInt(r.unavailable_count || 0, 10);
        const total = parseInt(r.total_handled || 0, 10);
        const decided = fulfilled + unavail;
        const fulfillmentRate = decided > 0 ? Math.round((fulfilled / decided) * 100) : (total > 0 ? 100 : 0);
        const avgMin = Math.round(parseFloat(r.avg_response_min || 0));
        return {
          name: r.officer_name,
          totalHandled: total,
          uniqueHandledCount: parseInt(r.unique_handled || 0, 10),
          handledOrdersCount: parseInt(r.handled_orders_count || 0, 10),
          fulfilledCount: fulfilled,
          unavailableCount: unavail,
          uniqueUnavailableCount: parseInt(r.unique_unavailable_count || 0, 10),
          unavailableOrdersCount: parseInt(r.unavailable_orders_count || 0, 10),
          pendingCount: parseInt(r.pending_count || 0, 10),
          totalValueFulfilled: parseFloat(r.total_value_fulfilled || 0),
          avgResponseMin: avgMin,
          fulfillmentRate,
          customerItems: parseInt(r.customer_items || 0, 10),
          customerOrders: parseInt(r.customer_orders || 0, 10),
          branchItems: parseInt(r.branch_items || 0, 10),
          branchOrders: parseInt(r.branch_orders || 0, 10)
        };
      });

      const sp = splitRes.rows[0] || {};
      const payload = {
        success: true,
        orderType: cleanOrderType,
        byOrderType: {
          customer: {
            orders: parseInt(sp.customer_orders || 0, 10),
            items: parseInt(sp.customer_items || 0, 10),
            uniqueItems: parseInt(sp.customer_unique_items || 0, 10)
          },
          branch: {
            orders: parseInt(sp.branch_orders || 0, 10),
            items: parseInt(sp.branch_items || 0, 10),
            uniqueItems: parseInt(sp.branch_unique_items || 0, 10)
          }
        },
        team
      };
      setOwnerCache(kpiCacheKey, payload, isHistorical ? 180000 : 30000, { isHistorical });
      res.json(payload);
    } catch (err) {
      console.error('[Owner Procurement Team KPI Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ملاحظة معمارية: مسارات GET/POST /api/outstock/settings موحدة في القسم الأول أعلى الملف لمنع التكرار والالتفاف الأمني.

  // ───────────────────────────────────────────────────────────────────────────
  // دوال مساعدة لربط Google Drive والتحقق
  // ───────────────────────────────────────────────────────────────────────────
  async function callGoogleDriveWebhook(action, payload) {
    try {
      let driveConfig = null;
      if (typeof getSettingsFromStorage === 'function') {
        const settings = await getSettingsFromStorage('pharmacy-tracker-data');
        driveConfig = settings?.orgSettings?.driveConfig;
      }
      if (!driveConfig && db) {
        const res = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
        const settings = res.rows[0]?.value_data;
        driveConfig = settings?.orgSettings?.driveConfig;
      }

      if (!driveConfig || !driveConfig.serviceUrl || !driveConfig.serviceUrl.startsWith('http')) {
        return { success: false, error: 'Google Drive Webhook غير مهيأ في إعدادات المنظومة' };
      }

      const serviceUrl = driveConfig.serviceUrl;
      const bodyData = JSON.stringify({
        action,
        parentFolderId: driveConfig.parentFolderId || '',
        ...payload
      });

      return new Promise((resolve) => {
        const parsedUrl = new URL(serviceUrl);
        const transport = parsedUrl.protocol === 'http:' ? http : https;
        const req = transport.request(serviceUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
            'Content-Length': Buffer.byteLength(bodyData)
          },
          timeout: 60000
        }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            const redirectUrl = res.headers.location;
            const redirectTransport = redirectUrl.startsWith('http:') ? http : https;
            const getReq = redirectTransport.get(redirectUrl, { timeout: 60000 }, (redirectRes) => {
              let body = '';
              redirectRes.on('data', chunk => { body += chunk; });
              redirectRes.on('end', () => {
                try {
                  resolve(JSON.parse(body));
                } catch (e) {
                  resolve({ success: false, error: 'استجابة غير صالحة من Google Drive: ' + body.slice(0, 200) });
                }
              });
            });
            getReq.on('error', err => resolve({ success: false, error: err.message }));
            getReq.on('timeout', () => { getReq.destroy(); resolve({ success: false, error: 'انتهت مهلة استجابة Google Drive' }); });
            return;
          }

          let body = '';
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              resolve({ success: false, error: 'استجابة غير صالحة من Google Drive: ' + body.slice(0, 200) });
            }
          });
        });
        req.on('error', err => resolve({ success: false, error: err.message }));
        req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'انتهت مهلة استجابة Google Drive' }); });
        req.write(bodyData);
        req.end();
      });
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 10.1 فحص كود الموظف السري (طلب العميل وتسليم الطلب)
  // ───────────────────────────────────────────────────────────────────────────
  app.post('/api/outstock/verify-employee-code', async (req, res) => {
    try {
      const { code } = req.body || {};
      const cleanCode = toStdDigits(String(code || '').trim());
      if (!cleanCode) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال كود الموظف' });
      }

      let settings = null;
      if (typeof getSettingsFromStorage === 'function') {
        settings = await getSettingsFromStorage('pharmacy-tracker-data');
      }
      if (!settings && db) {
        const r = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
        settings = r.rows[0]?.value_data;
      }

      if (!settings || !Array.isArray(settings.employees)) {
        return res.status(404).json({ success: false, error: 'قاعدة بيانات الموظفين غير متاحة' });
      }

      const emp = settings.employees.find(e => {
        if (!e) return false;
        const eCode = toStdDigits(String(e.code || e.employeeCode || '').trim());
        const eId = toStdDigits(String(e.id || '').trim());
        return eCode === cleanCode || eId === cleanCode;
      });

      if (!emp) {
        return res.status(404).json({ success: false, error: 'كود الموظف غير صحيح أو غير مسجل بالنظام' });
      }

      // 🛡️ إصدار توكن مصادقة رسمي فوري للموظف المصرح له لضمان اعتماد طلبات النواقص
      const empBranchId = emp.branchId || emp.branch || null;
      const tokenPayload = {
        id: `hr_emp_${emp.id}`,
        userId: emp.id,
        username: emp.code || emp.employeeCode || emp.id,
        fullName: emp.name || emp.fullName,
        name: emp.name || emp.fullName,
        role: 'outstock_branch',
        branchId: empBranchId,
        employeeCode: emp.code || cleanCode,
        isEmployeeVerified: true
      };
      const token = generateToken(tokenPayload, JWT_SECRET);

      res.json({
        success: true,
        token,
        employee: {
          id: emp.id,
          code: emp.code || emp.employeeCode,
          name: emp.name || emp.fullName,
          branchId: empBranchId,
          jobTitle: emp.jobTitle || emp.role
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.2 البحث عن المواد الفعالة (Active Ingredients Typeahead)
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/active-ingredients', async (req, res) => {
    try {
      const { query = '', limit = 30 } = req.query;
      const results = await searchActiveIngredients(db, query, parseInt(limit, 10));
      res.json({ success: true, data: results });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.3 إدارة فريق المشتريات وصلاحيات الأعضاء
  // ───────────────────────────────────────────────────────────────────────────
  function isUserProcurementManagerOrOwner(user) {
    if (!user) return false;
    const rawRole = String(user.role || '').toLowerCase();
    const normRole = rawRole.replace('outstock_', '');
    return (
      normRole === 'owner' ||
      normRole === 'procurement_manager' ||
      rawRole === 'owner' ||
      rawRole === 'procurement_manager' ||
      rawRole === 'outstock_procurement_manager' ||
      Boolean(user.isProcurementManager) ||
      Boolean(user.isOwner) ||
      Boolean(user.permissions?.can_manage_team) ||
      Boolean(user.can_manage_team) ||
      user.username === 'saif' ||
      user.username === 'admin-stock'
    );
  }

  app.get('/api/outstock/procurement-team', authMiddleware, async (req, res) => {
    try {
      const isManagerOrOwner = isUserProcurementManagerOrOwner(req.outstockUser);
      if (!isManagerOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - إدارة فريق المشتريات متاحة للمدير والمالك فقط' });
      }

      const usersRes = await db.query(`
        SELECT u.id, u.username, u.full_name, u.role, u.phone, u.is_active, u.permissions, u.created_at,
               COALESCE(json_agg(ba.branch_id) FILTER (WHERE ba.branch_id IS NOT NULL), '[]') as assigned_branches
        FROM public.outstock_users u
        LEFT JOIN public.outstock_user_branch_access ba ON u.id = ba.user_id
        WHERE u.role IN ('procurement_officer', 'cosmetics_officer', 'procurement') 
          AND u.role <> 'procurement_manager' 
          AND u.username <> 'admin-stock'
        GROUP BY u.id, u.username, u.full_name, u.role, u.phone, u.is_active, u.permissions, u.created_at
        ORDER BY u.created_at ASC
      `);

      let team = [...usersRes.rows];

      // دمج موظفي الموارد البشرية الحاصلين على صلاحية فريق المشتريات ومستحضرات التجميل (مع استبعاد مدير المشتريات)
      try {
        const settings = await getSafeHrSettings();
        const org = settings?.orgSettings || {};
        const empAccessMap = org.employeeUnifiedAccess || {};
        const emps = settings?.employees || [];

        const validProcurementRoles = ['procurement_team', 'procurement_officer', 'cosmetics_officer'];

        for (const [empId, acc] of Object.entries(empAccessMap)) {
          if (!acc || acc.isEnabled === false) continue;
          const outstockPerm = acc.permissions?.outstockHandling;
          if (!outstockPerm?.enabled) continue;

          const rawRole = outstockPerm.role;
          if (!validProcurementRoles.includes(rawRole) || rawRole === 'procurement_manager') continue;

          const empObj = emps.find(e => String(e.id) === String(empId) || String(e.code) === String(empId));
          const empName = empObj?.name || empObj?.fullName || `موظف #${empId}`;
          const empUser = acc.username || empObj?.code || empObj?.phone || empId;

          // فحص هل الموظف موجود مسبقاً في قائمة المستخدمين
          const existingIndex = team.findIndex(m =>
            String(m.id) === String(empId) ||
            String(m.id) === `hr_emp_${empId}` ||
            String(m.employee_id) === String(empId) ||
            (m.username && empUser && String(m.username).toLowerCase() === String(empUser).toLowerCase()) ||
            (m.full_name && empName && m.full_name.trim().toLowerCase() === empName.trim().toLowerCase())
          );

          const role = rawRole === 'cosmetics_officer' ? 'cosmetics_officer' : 'procurement_officer';

          const assignedBranches = outstockPerm.assignedBranchIds ||
            (outstockPerm.assignedBranchId && outstockPerm.assignedBranchId !== 'all' && outstockPerm.assignedBranchId !== 'ALL'
              ? [outstockPerm.assignedBranchId]
              : []);

          const allBranches = outstockPerm.assignedBranchId === 'ALL' ||
            outstockPerm.assignedBranchId === 'all' ||
            outstockPerm.allBranchesAccess === true;

          const customPerms = outstockPerm.permissions || outstockPerm.customPermissions || {};

          const hrMemberData = {
            id: existingIndex >= 0 ? team[existingIndex].id : `hr_emp_${empId}`,
            employee_id: empId,
            username: existingIndex >= 0 ? team[existingIndex].username : empUser,
            full_name: empName,
            role: role,
            phone: empObj?.phone || acc.phone || (existingIndex >= 0 ? team[existingIndex].phone : ''),
            is_active: true,
            is_hr_integrated: true,
            assigned_branches: assignedBranches,
            all_branches_access: allBranches,
            permissions: {
              can_edit_items: customPerms.can_edit_items !== undefined ? Boolean(customPerms.can_edit_items) : (outstockPerm.can_edit_items !== false),
              can_view_orders: customPerms.can_view_orders !== false,
              can_change_status: customPerms.can_change_status !== undefined ? Boolean(customPerms.can_change_status) : true,
              can_access_suppliers: customPerms.can_access_suppliers !== undefined ? Boolean(customPerms.can_access_suppliers) : true,
              can_access_supplier_accounts: Boolean(customPerms.can_access_supplier_accounts),
              can_access_order_receiving: customPerms.can_access_order_receiving !== undefined ? Boolean(customPerms.can_access_order_receiving) : true,
              can_access_supplier_invoices: Boolean(customPerms.can_access_supplier_invoices),
              can_access_branch_withdrawals: Boolean(customPerms.can_access_branch_withdrawals),
              can_access_discounts_comparison: Boolean(customPerms.can_access_discounts_comparison),
              can_access_pharmafly: Boolean(customPerms.can_access_pharmafly),
              can_access_order_returns: customPerms.can_access_order_returns !== undefined ? Boolean(customPerms.can_access_order_returns) : (role === 'cosmetics_officer'),
              can_delivery_tracking: customPerms.can_delivery_tracking !== undefined ? Boolean(customPerms.can_delivery_tracking) : true,
              can_unavailable_items: customPerms.can_unavailable_items !== undefined ? Boolean(customPerms.can_unavailable_items) : true,
              can_access_procurement_whatsapp: customPerms.can_access_procurement_whatsapp !== undefined ? Boolean(customPerms.can_access_procurement_whatsapp) : true,
              can_access_medications_catalog: Boolean(customPerms.can_access_medications_catalog),
              can_access_complaints: customPerms.can_access_complaints !== undefined ? Boolean(customPerms.can_access_complaints) : true,
              can_access_cosmetics_customers: customPerms.can_access_cosmetics_customers !== undefined ? Boolean(customPerms.can_access_cosmetics_customers) : (role === 'cosmetics_officer'),
              can_view_medical_supplies: role === 'cosmetics_officer' ? false : Boolean(customPerms.can_view_medical_supplies),
              can_view_paperwork: role === 'cosmetics_officer' ? false : Boolean(customPerms.can_view_paperwork),
              can_manage_team: Boolean(customPerms.can_manage_team),
              category_scope: role === 'cosmetics_officer' ? 'cosmetics' : (customPerms.category_scope || 'all')
            },
            created_at: acc.updatedAt || new Date().toISOString()
          };

          if (existingIndex >= 0) {
            team[existingIndex] = {
              ...team[existingIndex],
              ...hrMemberData,
              is_hr_integrated: true
            };
          } else {
            team.push(hrMemberData);
          }
        }
      } catch (hrMergeErr) {
        console.warn('[Procurement Team HR Merge Warn]:', hrMergeErr.message);
      }

      // استبعاد أي حساب مدير مشتريات أو حساب إداري من صفحة فريق المشتريات
      team = team.filter(m => m.role !== 'procurement_manager' && m.username !== 'admin-stock');

      // حل وتأكيد الاسم العربي الكامل الصريح لجميع الأعضاء لإظهار الاسم بدلاً من الكود
      for (let i = 0; i < team.length; i++) {
        const m = team[i];
        if (!m.full_name || /^\d+$/.test(String(m.full_name).trim()) || String(m.full_name).includes('كود')) {
          const clean = await resolveEmployeeCleanName(db, m.username || m.id, m.full_name || 'مسؤول مشتريات');
          if (clean) m.full_name = clean;
        }
      }

      res.json({ success: true, team });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement-team', authMiddleware, async (req, res) => {
    try {
      const isManagerOrOwner = isUserProcurementManagerOrOwner(req.outstockUser);
      if (!isManagerOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - إضافة موظف مشتريات متاحة للمدير والمالك فقط' });
      }

      const {
        username,
        password,
        fullName,
        phone,
        role: rawRole,
        category_scope: rawCategoryScope,
        permissions,
        assignedBranches,
        allowed_branches
      } = req.body || {};
      const cleanUser = String(username || '').trim().toLowerCase();
      const cleanPass = String(password || '').trim();

      if (!cleanUser || !cleanPass || !fullName) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم وكلمة المرور والاسم الكامل حقول مطلوبة' });
      }

      const collisionErr = await checkUsernameCollisionWithHr(cleanUser, db, getSettingsFromStorage);
      if (collisionErr) {
        return res.status(400).json({ success: false, error: collisionErr });
      }

      const exists = await db.query('SELECT id FROM public.outstock_users WHERE LOWER(username) = $1', [cleanUser]);
      if (exists.rows.length > 0) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم مسجل بالفعل في نظام النواقص' });
      }

      const isCosmetics = rawRole === 'cosmetics_officer' || rawCategoryScope === 'cosmetics' || permissions?.category_scope === 'cosmetics' || req.body?.category_scope === 'cosmetics';
      const effectiveRole = isCosmetics ? 'cosmetics_officer' : (rawRole || 'procurement_officer');
      const effectiveCategoryScope = isCosmetics ? 'cosmetics' : (rawCategoryScope || permissions?.category_scope || 'all');

      const permsSource = (permissions && typeof permissions === 'object') ? permissions : req.body || {};
      const defaultPerms = {
        can_edit_items: permsSource.can_edit_items !== undefined ? Boolean(permsSource.can_edit_items) : true,
        can_view_orders: permsSource.can_view_orders !== false,
        can_change_status: permsSource.can_change_status !== undefined ? Boolean(permsSource.can_change_status) : true,
        can_access_suppliers: permsSource.can_access_suppliers !== undefined ? Boolean(permsSource.can_access_suppliers) : true,
        can_access_supplier_accounts: Boolean(permsSource.can_access_supplier_accounts),
        can_access_order_receiving: permsSource.can_access_order_receiving !== undefined ? Boolean(permsSource.can_access_order_receiving) : true,
        can_access_supplier_invoices: Boolean(permsSource.can_access_supplier_invoices),
        can_access_branch_withdrawals: Boolean(permsSource.can_access_branch_withdrawals),
        can_access_discounts_comparison: Boolean(permsSource.can_access_discounts_comparison),
        can_access_pharmafly: Boolean(permsSource.can_access_pharmafly),
        can_access_order_returns: Boolean(permsSource.can_access_order_returns),
        can_delivery_tracking: permsSource.can_delivery_tracking !== undefined ? Boolean(permsSource.can_delivery_tracking) : true,
        can_unavailable_items: permsSource.can_unavailable_items !== undefined ? Boolean(permsSource.can_unavailable_items) : true,
        can_access_procurement_whatsapp: permsSource.can_access_procurement_whatsapp !== undefined ? Boolean(permsSource.can_access_procurement_whatsapp) : true,
        can_access_medications_catalog: Boolean(permsSource.can_access_medications_catalog),
        can_access_complaints: permsSource.can_access_complaints !== undefined ? Boolean(permsSource.can_access_complaints) : true,
        can_access_cosmetics_customers: Boolean(permsSource.can_access_cosmetics_customers),
        can_view_medical_supplies: isCosmetics ? false : Boolean(permsSource.can_view_medical_supplies),
        can_view_paperwork: isCosmetics ? false : Boolean(permsSource.can_view_paperwork),
        can_manage_team: Boolean(permsSource.can_manage_team),
        category_scope: effectiveCategoryScope
      };

      const newId = `proc_emp_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      await db.query(`
        INSERT INTO public.outstock_users (id, username, password, full_name, role, phone, permissions, created_by, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, true)
      `, [newId, cleanUser, cleanPass, fullName.trim(), effectiveRole, phone || null, JSON.stringify(defaultPerms), req.outstockUser.id]);

      const branchesList = Array.isArray(assignedBranches) ? assignedBranches : (Array.isArray(allowed_branches) ? allowed_branches : []);
      if (branchesList.length > 0) {
        for (const bId of branchesList) {
          if (!bId) continue;
          await db.query(`
            INSERT INTO public.outstock_user_branch_access (id, user_id, branch_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (user_id, branch_id) DO NOTHING
          `, [`uba_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`, newId, String(bId)]);
        }
      }

      res.json({
        success: true,
        message: 'تم إضافة عضو فريق المشتريات وتحديد صلاحياته بنجاح',
        user: { id: newId, username: cleanUser, fullName: fullName.trim(), role: effectiveRole, permissions: defaultPerms, assignedBranches: branchesList }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/procurement-team/:id', authMiddleware, async (req, res) => {
    try {
      const isManagerOrOwner = isUserProcurementManagerOrOwner(req.outstockUser);
      if (!isManagerOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - تعديل الموظف متاح للمدير والمالك فقط' });
      }

      const targetId = req.params.id;
      if (String(targetId).startsWith('hr_emp_')) {
        const empId = String(targetId).replace('hr_emp_', '').trim();
        const {
          username,
          fullName,
          phone,
          password,
          role: rawRole,
          category_scope: rawCategoryScope,
          permissions,
          assignedBranches,
          allowed_branches,
          isActive
        } = req.body || {};

        let settings = await getSafeHrSettings();
        if (!settings) {
          return res.status(500).json({ success: false, error: 'تعذر الوصول لبيانات منظومة الـ HR' });
        }

        settings.orgSettings = settings.orgSettings || {};
        settings.orgSettings.employeeUnifiedAccess = settings.orgSettings.employeeUnifiedAccess || {};

        let empAccess = settings.orgSettings.employeeUnifiedAccess[empId];
        const emps = settings.employees || [];
        let matchedEmp = emps.find(e => String(e.id) === String(empId) || String(e.code) === String(empId));
        if (!empAccess && matchedEmp) {
          empAccess = settings.orgSettings.employeeUnifiedAccess[String(matchedEmp.id)] ||
            settings.orgSettings.employeeUnifiedAccess[String(matchedEmp.code)];
        }
        if (!empAccess) {
          empAccess = {
            id: empId,
            username: username ? String(username).trim() : (matchedEmp?.code || empId),
            password: password ? String(password).trim() : (matchedEmp?.password || '123'),
            fullName: fullName ? String(fullName).trim() : (matchedEmp?.name || ''),
            phone: phone !== undefined ? String(phone || '').trim() : (matchedEmp?.phone || ''),
            isEnabled: true,
            permissions: {}
          };
          settings.orgSettings.employeeUnifiedAccess[empId] = empAccess;
        }

        // تحديث البيانات الأساسية (اسم المستخدم، الاسم، رقم الهاتف، كلمة المرور)
        if (username && String(username).trim()) {
          const cleanU = String(username).trim();
          empAccess.username = cleanU;
          if (matchedEmp) {
            matchedEmp.username = cleanU;
          }
        }
        if (fullName && String(fullName).trim()) {
          const cleanN = String(fullName).trim();
          empAccess.fullName = cleanN;
          empAccess.name = cleanN;
          if (matchedEmp) {
            matchedEmp.fullName = cleanN;
            matchedEmp.name = cleanN;
          }
        }
        if (phone !== undefined) {
          const cleanP = String(phone || '').trim();
          empAccess.phone = cleanP;
          if (matchedEmp) {
            matchedEmp.phone = cleanP;
          }
        }
        if (password && String(password).trim()) {
          const cleanPass = String(password).trim();
          empAccess.password = cleanPass;
          if (matchedEmp) {
            matchedEmp.password = cleanPass;
          }
        }

        const isCosmetics = rawRole === 'cosmetics_officer' ||
          rawCategoryScope === 'cosmetics' ||
          permissions?.category_scope === 'cosmetics' ||
          req.body?.category_scope === 'cosmetics' ||
          req.body?.role === 'cosmetics_officer';

        const branchesList = Array.isArray(assignedBranches) ? assignedBranches : (Array.isArray(allowed_branches) ? allowed_branches : null);

        empAccess.permissions = empAccess.permissions || {};
        empAccess.permissions.outstockHandling = empAccess.permissions.outstockHandling || { enabled: true };

        const outPerm = empAccess.permissions.outstockHandling;
        outPerm.enabled = isActive !== false;
        outPerm.role = isCosmetics ? 'cosmetics_officer' : (rawRole === 'procurement_manager' ? 'procurement_manager' : 'procurement_team');

        if (branchesList !== null) {
          outPerm.assignedBranchIds = branchesList;
          outPerm.assignedBranchId = (branchesList.length === 1) ? branchesList[0] : (isCosmetics && branchesList.length === 0 ? 'ALL' : (branchesList.length === 0 ? 'all' : 'multiple'));
          outPerm.allBranchesAccess = branchesList.length === 0 || branchesList.includes('ALL') || branchesList.includes('all');
        }

        const permsSource = (permissions && typeof permissions === 'object') ? permissions : req.body || {};
        const cleanPerms = {
          can_edit_items: permsSource.can_edit_items !== undefined ? Boolean(permsSource.can_edit_items) : true,
          can_view_orders: permsSource.can_view_orders !== false,
          can_change_status: permsSource.can_change_status !== undefined ? Boolean(permsSource.can_change_status) : true,
          can_access_suppliers: permsSource.can_access_suppliers !== undefined ? Boolean(permsSource.can_access_suppliers) : true,
          can_access_supplier_accounts: Boolean(permsSource.can_access_supplier_accounts),
          can_access_order_receiving: permsSource.can_access_order_receiving !== undefined ? Boolean(permsSource.can_access_order_receiving) : true,
          can_access_supplier_invoices: Boolean(permsSource.can_access_supplier_invoices),
          can_access_branch_withdrawals: Boolean(permsSource.can_access_branch_withdrawals),
          can_access_discounts_comparison: Boolean(permsSource.can_access_discounts_comparison),
          can_access_pharmafly: Boolean(permsSource.can_access_pharmafly),
          can_access_order_returns: Boolean(permsSource.can_access_order_returns),
          can_delivery_tracking: permsSource.can_delivery_tracking !== undefined ? Boolean(permsSource.can_delivery_tracking) : true,
          can_unavailable_items: permsSource.can_unavailable_items !== undefined ? Boolean(permsSource.can_unavailable_items) : true,
          can_access_procurement_whatsapp: permsSource.can_access_procurement_whatsapp !== undefined ? Boolean(permsSource.can_access_procurement_whatsapp) : true,
          can_access_medications_catalog: Boolean(permsSource.can_access_medications_catalog),
          can_access_complaints: permsSource.can_access_complaints !== undefined ? Boolean(permsSource.can_access_complaints) : true,
          can_access_cosmetics_customers: Boolean(permsSource.can_access_cosmetics_customers),
          can_view_medical_supplies: isCosmetics ? false : Boolean(permsSource.can_view_medical_supplies),
          can_view_paperwork: isCosmetics ? false : Boolean(permsSource.can_view_paperwork),
          can_manage_team: Boolean(permsSource.can_manage_team),
          category_scope: isCosmetics ? 'cosmetics' : 'all'
        };

        outPerm.permissions = cleanPerms;
        outPerm.customPermissions = cleanPerms;
        outPerm.can_edit_items = cleanPerms.can_edit_items;

        empAccess.updatedAt = new Date().toISOString();
        settings.orgSettings.updatedAt = empAccess.updatedAt;

        if (typeof saveSettingsToStorage === 'function') {
          await saveSettingsToStorage(STORAGE_KEY, settings, '127.0.0.1');
        }
        await db.query(
          "UPDATE public.app_settings SET value_data = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE key_name = 'pharmacy-tracker-data'",
          [JSON.stringify(settings)]
        );

        // مزامنة فورية كاملة في جدول outstock_users
        try {
          const effectiveUsername = username ? String(username).trim() : (empAccess.username || matchedEmp?.username || matchedEmp?.code || empId);
          const effectiveFullName = fullName ? String(fullName).trim() : (empAccess.fullName || empAccess.name || matchedEmp?.fullName || matchedEmp?.name || '');
          const effectivePhone = phone !== undefined ? String(phone || '').trim() : (empAccess.phone || matchedEmp?.phone || '');
          const effectivePassword = password && String(password).trim() ? String(password).trim() : (empAccess.password || matchedEmp?.password || '123');

          const uRes = await db.query(
            "SELECT id FROM public.outstock_users WHERE id = $1 OR LOWER(username) = $2 OR full_name = $3",
            [targetId, String(effectiveUsername).toLowerCase(), effectiveFullName]
          );

          let outUserId = null;
          if (uRes.rows.length > 0) {
            outUserId = uRes.rows[0].id;
            await db.query(`
              UPDATE public.outstock_users
              SET username = $1,
                  full_name = $2,
                  phone = $3,
                  password = $4,
                  role = $5,
                  permissions = $6::jsonb,
                  is_active = $7,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $8
            `, [
              effectiveUsername,
              effectiveFullName,
              effectivePhone,
              effectivePassword,
              outPerm.role,
              JSON.stringify(cleanPerms),
              isActive !== false,
              outUserId
            ]);
          } else {
            outUserId = targetId;
            await db.query(`
              INSERT INTO public.outstock_users (id, username, password, full_name, role, phone, permissions, created_by, is_active)
              VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
              ON CONFLICT (id) DO UPDATE SET
                username = EXCLUDED.username,
                password = EXCLUDED.password,
                full_name = EXCLUDED.full_name,
                role = EXCLUDED.role,
                phone = EXCLUDED.phone,
                permissions = EXCLUDED.permissions,
                is_active = EXCLUDED.is_active,
                updated_at = CURRENT_TIMESTAMP
            `, [
              outUserId,
              effectiveUsername,
              effectivePassword,
              effectiveFullName,
              outPerm.role,
              effectivePhone,
              JSON.stringify(cleanPerms),
              req.outstockUser.id || 'system',
              isActive !== false
            ]);
          }

          if (outUserId && branchesList !== null) {
            await db.query('DELETE FROM public.outstock_user_branch_access WHERE user_id = $1', [outUserId]);
            for (const bId of branchesList) {
              if (!bId) continue;
              await db.query(`
                INSERT INTO public.outstock_user_branch_access (id, user_id, branch_id)
                VALUES ($1, $2, $3)
                ON CONFLICT (user_id, branch_id) DO NOTHING
              `, [`uba_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`, outUserId, String(bId)]);
            }
          }
        } catch (syncErr) {
          console.warn('[Outstock Users DB Sync Warn]:', syncErr.message);
        }

        broadcastOutstock('outstock:procurement_team_updated', {
          id: targetId,
          employeeId: empId,
          username: empAccess.username,
          fullName: empAccess.fullName,
          role: outPerm.role,
          assignedBranches: outPerm.assignedBranchIds,
          permissions: cleanPerms
        });

        return res.json({
          success: true,
          message: 'تم تحديث بيانات وصلاحيات وتوزيع فروع موظف المشتريات المربوط بالـ HR بنجاح'
        });
      }

      const {
        username,
        fullName,
        phone,
        password,
        role: rawRole,
        category_scope: rawCategoryScope,
        permissions,
        assignedBranches,
        allowed_branches,
        isActive
      } = req.body || {};

      const userRes = await db.query('SELECT * FROM public.outstock_users WHERE id = $1', [targetId]);
      if (userRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود' });
      }
      const existingUser = userRes.rows[0];

      let updatedPass = existingUser.password;
      if (password && String(password).trim()) {
        updatedPass = String(password).trim();
      }

      let updatedUser = existingUser.username;
      if (username && String(username).trim()) {
        const cleanUser = String(username).trim().toLowerCase();
        if (cleanUser !== String(existingUser.username).toLowerCase()) {
          const collision = await db.query('SELECT id FROM public.outstock_users WHERE LOWER(username) = $1 AND id <> $2', [cleanUser, targetId]);
          if (collision.rows.length > 0) {
            return res.status(400).json({ success: false, error: 'اسم المستخدم مسجل مسبقاً لعضو آخر' });
          }
          updatedUser = cleanUser;
        }
      }

      const isCosmetics = rawRole === 'cosmetics_officer' ||
        rawCategoryScope === 'cosmetics' ||
        permissions?.category_scope === 'cosmetics' ||
        req.body?.category_scope === 'cosmetics' ||
        req.body?.role === 'cosmetics_officer';
      const effectiveRole = isCosmetics ? 'cosmetics_officer' : (rawRole || existingUser.role || 'procurement_officer');
      const effectiveCategoryScope = isCosmetics ? 'cosmetics' : (rawCategoryScope || 'all');

      const permsSource = (permissions && typeof permissions === 'object') ? permissions : req.body || {};
      const mergedPerms = {
        ...(existingUser.permissions || {}),
        can_edit_items: permsSource.can_edit_items !== undefined ? Boolean(permsSource.can_edit_items) : Boolean(existingUser.permissions?.can_edit_items),
        can_view_orders: permsSource.can_view_orders !== undefined ? Boolean(permsSource.can_view_orders) : (existingUser.permissions?.can_view_orders !== false),
        can_change_status: permsSource.can_change_status !== undefined ? Boolean(permsSource.can_change_status) : Boolean(existingUser.permissions?.can_change_status),
        can_access_suppliers: permsSource.can_access_suppliers !== undefined ? Boolean(permsSource.can_access_suppliers) : Boolean(existingUser.permissions?.can_access_suppliers),
        can_access_supplier_accounts: permsSource.can_access_supplier_accounts !== undefined ? Boolean(permsSource.can_access_supplier_accounts) : Boolean(existingUser.permissions?.can_access_supplier_accounts),
        can_access_order_receiving: permsSource.can_access_order_receiving !== undefined ? Boolean(permsSource.can_access_order_receiving) : Boolean(existingUser.permissions?.can_access_order_receiving),
        can_access_supplier_invoices: permsSource.can_access_supplier_invoices !== undefined ? Boolean(permsSource.can_access_supplier_invoices) : Boolean(existingUser.permissions?.can_access_supplier_invoices),
        can_access_branch_withdrawals: permsSource.can_access_branch_withdrawals !== undefined ? Boolean(permsSource.can_access_branch_withdrawals) : Boolean(existingUser.permissions?.can_access_branch_withdrawals),
        can_access_discounts_comparison: permsSource.can_access_discounts_comparison !== undefined ? Boolean(permsSource.can_access_discounts_comparison) : Boolean(existingUser.permissions?.can_access_discounts_comparison),
        can_access_pharmafly: permsSource.can_access_pharmafly !== undefined ? Boolean(permsSource.can_access_pharmafly) : Boolean(existingUser.permissions?.can_access_pharmafly),
        can_access_order_returns: permsSource.can_access_order_returns !== undefined ? Boolean(permsSource.can_access_order_returns) : Boolean(existingUser.permissions?.can_access_order_returns),
        can_delivery_tracking: permsSource.can_delivery_tracking !== undefined ? Boolean(permsSource.can_delivery_tracking) : (existingUser.permissions?.can_delivery_tracking !== false),
        can_unavailable_items: permsSource.can_unavailable_items !== undefined ? Boolean(permsSource.can_unavailable_items) : (existingUser.permissions?.can_unavailable_items !== false),
        can_access_procurement_whatsapp: permsSource.can_access_procurement_whatsapp !== undefined ? Boolean(permsSource.can_access_procurement_whatsapp) : (existingUser.permissions?.can_access_procurement_whatsapp !== false),
        can_access_medications_catalog: permsSource.can_access_medications_catalog !== undefined ? Boolean(permsSource.can_access_medications_catalog) : Boolean(existingUser.permissions?.can_access_medications_catalog),
        can_access_complaints: permsSource.can_access_complaints !== undefined ? Boolean(permsSource.can_access_complaints) : (existingUser.permissions?.can_access_complaints !== false),
        can_access_cosmetics_customers: permsSource.can_access_cosmetics_customers !== undefined ? Boolean(permsSource.can_access_cosmetics_customers) : Boolean(existingUser.permissions?.can_access_cosmetics_customers),
        can_view_medical_supplies: isCosmetics ? false : (permsSource.can_view_medical_supplies !== undefined ? Boolean(permsSource.can_view_medical_supplies) : Boolean(existingUser.permissions?.can_view_medical_supplies)),
        can_view_paperwork: isCosmetics ? false : (permsSource.can_view_paperwork !== undefined ? Boolean(permsSource.can_view_paperwork) : Boolean(existingUser.permissions?.can_view_paperwork)),
        can_manage_team: permsSource.can_manage_team !== undefined ? Boolean(permsSource.can_manage_team) : Boolean(existingUser.permissions?.can_manage_team),
        category_scope: effectiveCategoryScope
      };

      await db.query(`
        UPDATE public.outstock_users
        SET username = $1,
            full_name = COALESCE($2, full_name),
            phone = COALESCE($3, phone),
            password = $4,
            role = $5,
            permissions = $6::jsonb,
            is_active = COALESCE($7, is_active),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $8
      `, [updatedUser, fullName ? fullName.trim() : null, phone || null, updatedPass, effectiveRole, JSON.stringify(mergedPerms), isActive !== undefined ? Boolean(isActive) : null, targetId]);

      const branchesList = Array.isArray(assignedBranches) ? assignedBranches : (Array.isArray(allowed_branches) ? allowed_branches : null);
      if (branchesList !== null) {
        await db.query('DELETE FROM public.outstock_user_branch_access WHERE user_id = $1', [targetId]);
        for (const bId of branchesList) {
          if (!bId) continue;
          await db.query(`
            INSERT INTO public.outstock_user_branch_access (id, user_id, branch_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (user_id, branch_id) DO NOTHING
          `, [`uba_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`, targetId, String(bId)]);
        }
      }

      // مزامنة التحديثات مع employeeUnifiedAccess إن كان الموظف مسجلاً في منظومة الـ HR
      try {
        const hrSettings = await getSafeHrSettings();
        if (hrSettings && hrSettings.orgSettings?.employeeUnifiedAccess) {
          const empAccessMap = hrSettings.orgSettings.employeeUnifiedAccess;
          const emps = hrSettings.employees || [];
          for (const [eId, acc] of Object.entries(empAccessMap)) {
            const empObj = emps.find(e => String(e.id) === String(eId) || String(e.code) === String(eId));
            const empName = empObj?.name || empObj?.fullName || '';
            const empUser = acc.username || empObj?.code || empObj?.phone || '';
            if (
              String(eId) === String(targetId) ||
              (existingUser.username && empUser && String(existingUser.username).toLowerCase() === String(empUser).toLowerCase()) ||
              (existingUser.full_name && empName && existingUser.full_name.trim().toLowerCase() === empName.trim().toLowerCase())
            ) {
              if (updatedUser) {
                acc.username = updatedUser;
                if (empObj) empObj.username = updatedUser;
              }
              if (fullName) {
                acc.fullName = fullName.trim();
                acc.name = fullName.trim();
                if (empObj) {
                  empObj.fullName = fullName.trim();
                  empObj.name = fullName.trim();
                }
              }
              if (phone) {
                acc.phone = phone;
                if (empObj) empObj.phone = phone;
              }
              if (password) {
                acc.password = updatedPass;
                if (empObj) empObj.password = updatedPass;
              }
              acc.permissions = acc.permissions || {};
              acc.permissions.outstockHandling = acc.permissions.outstockHandling || { enabled: true };
              const outPerm = acc.permissions.outstockHandling;
              outPerm.role = isCosmetics ? 'cosmetics_officer' : (effectiveRole === 'procurement_manager' ? 'procurement_manager' : 'procurement_team');
              outPerm.permissions = mergedPerms;
              outPerm.customPermissions = mergedPerms;
              outPerm.can_edit_items = mergedPerms.can_edit_items;
              if (branchesList !== null) {
                outPerm.assignedBranchIds = branchesList;
                outPerm.assignedBranchId = branchesList.length === 1 ? branchesList[0] : (branchesList.length === 0 ? 'ALL' : 'multiple');
                outPerm.allBranchesAccess = branchesList.length === 0 || branchesList.includes('ALL') || branchesList.includes('all');
              }
              acc.updatedAt = new Date().toISOString();
              hrSettings.orgSettings.updatedAt = acc.updatedAt;
              if (typeof saveSettingsToStorage === 'function') {
                await saveSettingsToStorage(STORAGE_KEY, hrSettings, '127.0.0.1');
              }
              await db.query("UPDATE public.app_settings SET value_data = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE key_name = 'pharmacy-tracker-data'", [JSON.stringify(hrSettings)]);
              break;
            }
          }
        }
      } catch (hrSyncErr) {
        console.warn('[Procurement Team HR Sync Warn]:', hrSyncErr.message);
      }

      broadcastOutstock('outstock:procurement_team_updated', {
        id: targetId,
        username: updatedUser,
        fullName: fullName || existingUser.full_name,
        role: effectiveRole,
        assignedBranches: branchesList,
        permissions: mergedPerms
      });

      res.json({ success: true, message: 'تم تحديث بيانات وصلاحيات الموظف بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/outstock/procurement-team/:id', authMiddleware, async (req, res) => {
    try {
      const isManagerOrOwner = isUserProcurementManagerOrOwner(req.outstockUser);
      if (!isManagerOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - حذف الموظف متاح للمدير والمالك فقط' });
      }
      if (!isManagerOrOwner) {
        return res.status(403).json({ success: false, error: 'غير مصرح - حذف الموظف متاح للمدير والمالك فقط' });
      }

      const targetId = req.params.id;
      if (String(targetId).startsWith('hr_emp_')) {
        return res.status(400).json({
          success: false,
          error: 'هذا الحساب مرتبط بمنظومة الموارد البشرية. لإلغاء دوره كمدير مشتريات أو إزالته، يرجى تعديله من شاشة صلاحيات الموظفين.'
        });
      }

      const targetUser = await db.query('SELECT username, role FROM public.outstock_users WHERE id = $1', [targetId]);
      if (targetUser.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المستخدم غير موجود' });
      }

      if (targetUser.rows[0].username === 'admin-stock' || targetUser.rows[0].role === 'procurement_manager') {
        return res.status(400).json({ success: false, error: 'لا يمكن حذف الحساب الجذري لمدير المشتريات' });
      }

      await db.query('DELETE FROM public.outstock_user_branch_access WHERE user_id = $1', [targetId]);
      await db.query('DELETE FROM public.outstock_users WHERE id = $1', [targetId]);

      res.json({ success: true, message: 'تم حذف عضو فريق المشتريات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement-manager/profile', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'procurement_manager' && req.outstockUser.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const { username, password, fullName, phone } = req.body || {};
      const targetId = req.outstockUser.id;

      if (username) {
        const cleanUser = String(username).trim().toLowerCase();
        const checkUser = await db.query('SELECT id FROM public.outstock_users WHERE LOWER(username) = $1 AND id <> $2', [cleanUser, targetId]);
        if (checkUser.rows.length > 0) {
          return res.status(400).json({ success: false, error: 'اسم المستخدم مستخدم بالفعل' });
        }
        await db.query('UPDATE public.outstock_users SET username = $1 WHERE id = $2', [cleanUser, targetId]);
      }

      if (password && String(password).trim()) {
        await db.query('UPDATE public.outstock_users SET password = $1 WHERE id = $2', [String(password).trim(), targetId]);
      }

      if (fullName) {
        await db.query('UPDATE public.outstock_users SET full_name = $1 WHERE id = $2', [fullName.trim(), targetId]);
      }

      if (phone !== undefined) {
        await db.query('UPDATE public.outstock_users SET phone = $1 WHERE id = $2', [phone, targetId]);
      }

      res.json({ success: true, message: 'تم تحديث بيانات مدير المشتريات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.4 إعدادات صلاحيات الفروع (تعديل الأسعار والخصومات)
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/settings/branch-permissions', authMiddleware, async (req, res) => {
    try {
      const row = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'branch_permissions'");
      const permissions = row.rows[0]?.setting_value || {
        global_price_edit_disabled: false,
        global_discounts_disabled: false,
        branch_rules: {}
      };
      res.json({ success: true, permissions });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/settings/branch-permissions', authMiddleware, async (req, res) => {
    try {
      if (req.outstockUser.role !== 'owner' && req.outstockUser.role !== 'procurement_manager') {
        return res.status(403).json({ success: false, error: 'غير مصرح - تعديل صلاحيات الفروع متاح للمالك ومدير المشتريات فقط' });
      }

      const permissions = req.body || {};
      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('branch_permissions', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(permissions)]);

      broadcastOutstock('outstock:branch_permissions_updated', permissions);
      res.json({ success: true, permissions });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.5 طلبات الاستعلام والتعديل وإضافة الأصناف (Inquiry & Correction Page)
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/medication-requests', authMiddleware, async (req, res) => {
    try {
      const accessFlags = resolveUserOutstockAccessFlags(req.outstockUser, req.query);
      const { branchId, status, requestType, categoryScope, category_scope } = req.query;
      const targetScope = accessFlags.isCosmeticsOfficer
        ? 'cosmetics'
        : (categoryScope || category_scope || req.outstockUser?.permissions?.category_scope || 'all');

      let query = `
        SELECT r.*, b.name as branch_name
        FROM public.outstock_medication_requests r
        LEFT JOIN public.outstock_branches b ON r.branch_id = b.id
        WHERE 1=1
      `;
      const params = [];

      if (req.outstockUser.role === 'outstock_branch' || req.outstockUser.role === 'branch') {
        const rawBId = branchId || req.outstockUser.branchId || req.outstockUser.id;
        const bId = String(rawBId).replace(/^usr_branch_/, '');
        params.push(bId);
        query += ` AND r.branch_id = $${params.length}`;
      } else if (branchId && branchId !== 'all') {
        const bId = String(branchId).replace(/^usr_branch_/, '');
        params.push(bId);
        query += ` AND r.branch_id = $${params.length}`;
      }

      if (status) {
        params.push(status);
        query += ` AND r.status = $${params.length}`;
      }

      if (requestType) {
        params.push(requestType);
        query += ` AND r.request_type = $${params.length}`;
      }

      query += buildItemTypeSqlFilter('r.item_type', targetScope, accessFlags);

      query += ' ORDER BY r.created_at DESC LIMIT 200';
      const result = await db.query(query, params);

      // 🔒 حماية خصوصية بيانات العميل: إخفاء بيانات العميل والعربون عن مسؤولي المشتريات ومستحضرات التجميل
      const isProcurementRole = [
        'procurement_manager',
        'procurement_officer',
        'cosmetics_officer',
        'outstock_cosmetics_officer',
        'procurement_cosmetics',
        'procurement'
      ].includes(req.outstockUser?.role);

      const rows = result.rows.map((r) => {
        if (isProcurementRole) {
          return {
            ...r,
            customer_name: null,
            customer_phone: null,
            customer_address: null,
            customer_id: null,
            deposit_amount: 0,
            payment_method: null
          };
        }
        return r;
      });

      res.json({ success: true, requests: rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/medication-requests', authMiddleware, async (req, res) => {
    try {
      const {
        branchId: bodyBranchId,
        requestType, // 'inquiry', 'correction', 'new_item'
        medicationName,
        medicationId = null,
        requestedData = {},
        proposedData = null,
        pharmacistNotes = '',
        notes = '',
        submittedBy = '',
        requestedBy = '',
        employeeCode = null,
        employeeName = null,
        attachmentUrl = null,
        attachmentName = null,
        itemType: reqItemType = null,
        customerName = null,
        customerPhone = null,
        customerAddress = null,
        customerId = null,
        depositAmount = 0,
        paymentMethod = 'cash',
        requestedQuantity = 1,
        requestedUnit = 'pack'
      } = req.body || {};

      let branchId = bodyBranchId || req.outstockUser.branchId || req.outstockUser.id;
      if (!branchId || !requestType || !medicationName) {
        return res.status(400).json({ success: false, error: 'الفرع ونوع الطلب واسم الصنف حقول إجبارية' });
      }

      const finalEmployeeCode = employeeCode || req.body?.employee_code || null;
      const finalEmployeeName = employeeName || req.body?.employee_name || null;
      const finalNotes = pharmacistNotes || notes || '';
      const finalRequestedData = proposedData || requestedData || {};
      const submitter = submittedBy || requestedBy || finalEmployeeName || req.outstockUser.fullName || req.outstockUser.username || 'صيدلي الفرع';
      const finalAttachmentUrl = attachmentUrl || req.body?.attachment_url || null;
      const finalAttachmentName = attachmentName || req.body?.attachment_name || null;

      const finalCustomerName = (customerName || req.body?.customer_name || '').trim() || null;
      const finalCustomerPhone = (customerPhone || req.body?.customer_phone || '').trim() || null;
      const finalCustomerAddress = (customerAddress || req.body?.customer_address || '').trim() || null;
      const finalCustomerId = customerId || req.body?.customer_id || null;
      const finalDepositAmount = parseFloat(depositAmount ?? req.body?.deposit_amount ?? 0) || 0;
      const finalPaymentMethod = paymentMethod || req.body?.payment_method || 'cash';
      const finalRequestedQuantity = parseInt(requestedQuantity ?? req.body?.requested_quantity ?? 1, 10) || 1;
      const finalRequestedUnit = requestedUnit || req.body?.requested_unit || 'pack';

      let finalItemType = reqItemType || req.body?.item_type;
      if (!finalItemType && medicationId) {
        try {
          const medCheck = await db.query('SELECT item_type, category FROM public.outstock_medications WHERE id = $1 LIMIT 1', [medicationId]);
          if (medCheck.rows.length > 0) {
            finalItemType = medCheck.rows[0].item_type || (medCheck.rows[0].category?.includes('تجميل') ? 'cosmetics' : 'medication');
          }
        } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }
      }
      if (!finalItemType) {
        const cat = (req.body?.category || finalRequestedData?.category || medicationName || '');
        finalItemType = cat.includes('تجميل') || cat.includes('شامبو') || cat.includes('كريم') || cat.includes('سيروم') ? 'cosmetics' : 'medication';
      }

      const reqId = `mreq_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;

      await db.query(`
        INSERT INTO public.outstock_medication_requests (
          id, branch_id, request_type, medication_name, medication_id, requested_data, pharmacist_notes, submitted_by, status,
          employee_code, employee_name, attachment_url, attachment_name, item_type,
          customer_name, customer_phone, customer_address, customer_id, deposit_amount, payment_method, requested_quantity, requested_unit
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'pending',
          $9, $10, $11, $12, $13,
          $14, $15, $16, $17, $18, $19, $20, $21
        )
      `, [
        reqId, branchId, requestType, medicationName.trim(), medicationId, JSON.stringify(finalRequestedData), finalNotes, submitter,
        finalEmployeeCode, finalEmployeeName, finalAttachmentUrl, finalAttachmentName, finalItemType,
        finalCustomerName, finalCustomerPhone, finalCustomerAddress, finalCustomerId, finalDepositAmount, finalPaymentMethod, finalRequestedQuantity, finalRequestedUnit
      ]);

      const newRecord = {
        id: reqId,
        branchId,
        requestType,
        medicationName: medicationName.trim(),
        medicationId,
        requestedData: finalRequestedData,
        proposedData: finalRequestedData,
        pharmacistNotes: finalNotes,
        submittedBy: submitter,
        employeeCode: finalEmployeeCode,
        employeeName: finalEmployeeName,
        attachment_url: finalAttachmentUrl,
        attachment_name: finalAttachmentName,
        itemType: finalItemType,
        item_type: finalItemType,
        customer_name: finalCustomerName,
        customerName: finalCustomerName,
        customer_phone: finalCustomerPhone,
        customerPhone: finalCustomerPhone,
        customer_address: finalCustomerAddress,
        customerAddress: finalCustomerAddress,
        customer_id: finalCustomerId,
        customerId: finalCustomerId,
        deposit_amount: finalDepositAmount,
        depositAmount: finalDepositAmount,
        payment_method: finalPaymentMethod,
        paymentMethod: finalPaymentMethod,
        requested_quantity: finalRequestedQuantity,
        requestedQuantity: finalRequestedQuantity,
        requested_unit: finalRequestedUnit,
        requestedUnit: finalRequestedUnit,
        status: 'pending',
        createdAt: new Date().toISOString()
      };

      broadcastOutstock('outstock:medication_request_created', newRecord);
      res.json({ success: true, request: newRecord, message: 'تم إرسال الطلب لإدارة المشتريات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 📲 إرسال رسالة واتساب تفاعلية للعميل بطلب يدوي من الصيدلي بعد رد المشتريات
  // 📲 إرسال رسالة واتساب تفاعلية للعميل بطلب يدوي من الصيدلي بعد رد المشتريات
  app.post('/api/outstock/medication-requests/:id/whatsapp', authMiddleware, async (req, res) => {
    try {
      const reqId = req.params.id;
      const queryRes = await db.query(`
        SELECT r.*, b.name as branch_name, b.phone as branch_phone
        FROM public.outstock_medication_requests r
        LEFT JOIN public.outstock_branches b ON r.branch_id = b.id
        WHERE r.id = $1
      `, [reqId]);

      if (queryRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'طلب الاستعلام غير موجود' });
      }

      const item = queryRes.rows[0];
      const rawPhone = item.customer_phone || req.body?.phone;
      if (!rawPhone) {
        return res.status(400).json({ success: false, error: 'لا يوجد رقم هاتف مسجل للعميل في هذا الطلب' });
      }

      const normalizedPhone = String(rawPhone).replace(/\D/g, '');
      if (normalizedPhone.length < 10) {
        return res.status(400).json({ success: false, error: 'رقم هاتف العميل غير صحيح (أقل من 10 أرقام)' });
      }

      const branchName = item.branch_name || 'الصيدلية';
      const custName = item.customer_name || 'عميلنا العزيز';
      const medName = item.medication_name || 'الصنف المطلوب';
      const qty = item.requested_quantity || 1;
      const unit = item.requested_unit === 'strip' ? 'شريط' : (item.requested_unit === 'pack' ? 'علبة' : (item.requested_unit || 'وحدة'));
      const deposit = parseFloat(item.deposit_amount || 0);

      // تفاصيل رد المشتريات والأصناف المعتمدة
      const replyData = typeof item.procurement_reply === 'object' && item.procurement_reply !== null
        ? item.procurement_reply
        : (typeof item.procurement_reply === 'string'
          ? (() => { try { return JSON.parse(item.procurement_reply); } catch { return {}; } })()
          : {});

      const replyNotes = replyData.notes || replyData.responseNotes || replyData.message || (typeof replyData === 'string' ? replyData : '');
      const replyStatus = item.status === 'approved' ? 'معتمد ومتاح للطلب'
        : (item.status === 'replied' || item.status === 'resolved' ? 'تمت الإفادة وتحديد الموقف' : 'تحت المتابعة');

      const itemsList = Array.isArray(replyData.items) && replyData.items.length > 0
        ? replyData.items
        : [{
          medicationName: medName,
          quantity: qty,
          unit: unit,
          price: replyData.approvedPrice || replyData.price || replyData.current_price || null,
          isAvailable: replyData.isAvailable !== false
        }];

      const approvedPrice = replyData.approvedPrice || replyData.price || replyData.current_price || (itemsList[0]?.price ? parseFloat(itemsList[0].price) : null);
      const isAvailable = replyData.isAvailable !== undefined ? replyData.isAvailable : (itemsList[0]?.isAvailable !== false);
      const totalEstimated = itemsList.reduce((acc, it) => {
        const p = parseFloat(it.price || 0);
        const q = parseInt(it.quantity || 1, 10);
        return acc + (p * q);
      }, 0) || (approvedPrice ? parseFloat(approvedPrice) * qty : 0);
      const remainingAmount = totalEstimated > 0 ? Math.max(0, totalEstimated - deposit) : 0;

      let replySection = '';
      if (itemsList.length > 1) {
        replySection += `📦 *الأصناف والأسعار المعتمدة:*\n` + itemsList.map((it, idx) => {
          const availTxt = it.isAvailable !== false ? 'متاح للتوفير 🟢' : 'غير متوفر بالأسواق حالياً 🔴';
          const pTxt = it.price ? ` - *${parseFloat(it.price).toFixed(2)} ج.م*` : '';
          return `  ${idx + 1}. *${it.medicationName}* (${it.quantity || 1} ${it.unit || 'علبة'})${pTxt} [${availTxt}]`;
        }).join('\n') + `\n`;
        if (totalEstimated > 0) {
          replySection += `🏷️ *إجمالي القيمة التقديرية:* *${totalEstimated.toFixed(2)} ج.م*\n`;
        }
      } else {
        if (approvedPrice) {
          replySection += `💵 *السعر المحدد من المشتريات:* *${parseFloat(approvedPrice).toFixed(2)} ج.م* (للوحدة)\n`;
          if (qty > 1) {
            replySection += `🏷️ *إجمالي القيمة (${qty} ${unit}):* *${totalEstimated.toFixed(2)} ج.م*\n`;
          }
        }
        replySection += `📦 *موقف الصنف:* ${isAvailable ? 'متاح للتوفير 🟢' : 'غير متوفر بالأسواق حالياً 🔴'}\n`;
      }
      if (replyNotes) {
        replySection += `📋 *إفادة إدارة المشتريات:*\n"${replyNotes}"\n`;
      }

      let depositSection = '';
      if (deposit > 0) {
        depositSection = `💰 *مبلغ العربون المسجل:* ${deposit.toFixed(2)} ج.م (طريقة الدفع: ${item.payment_method || 'نقدي'})\n`;
        if (totalEstimated > 0) {
          depositSection += `🛒 *المبلغ المتبقي عند الاستلام:* ${remainingAmount.toFixed(2)} ج.م\n`;
        }
      }

      const customMsg = req.body?.customMessage;
      let waMessage = '';
      if (customMsg && String(customMsg).trim()) {
        waMessage = String(customMsg).trim();
      } else {
        const dateStr = new Date().toLocaleDateString('ar-EG');
        const tplCfgInq = await getOutstockTemplatesConfigFromDb(db);
        waMessage = renderOutstockTemplate('inquiry_customer_notify', {
          customer_name: custName,
          branch_name: branchName,
          medication_name: medName,
          quantity: String(qty),
          unit,
          reply_status: replyStatus,
          reply_section: replySection ? `${replySection}━━━━━━━━━━━━━━━━━━━━━━━━━━\n` : '',
          deposit_section: depositSection ? `${depositSection}━━━━━━━━━━━━━━━━━━━━━━━━━━\n` : '',
          date: dateStr
        }, tplCfgInq) || '';
      }

      // إرسال عبر خادم الواتساب مع توجيه صارم ومباشر لجلسة الفرع المقترن
      const branchSessionId = resolveCanonicalBranchSessionId(item.branch_id);
      const sent = await sendOutstockWhatsApp({
        phone: normalizedPhone,
        message: waMessage,
        branchName,
        branchId: item.branch_id,
        preferredSessionId: branchSessionId,
        strictSession: true
      });

      await db.query(`
        UPDATE public.outstock_medication_requests
        SET whatsapp_notified_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
      `, [reqId]);

      // تجهيز رابط مباشر للواتساب أيضاً لراحة الصيدلي
      let cleanPhone = normalizedPhone;
      if (cleanPhone.startsWith('0')) cleanPhone = '2' + cleanPhone;
      else if (!cleanPhone.startsWith('2')) cleanPhone = '20' + cleanPhone;
      const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(waMessage)}`;

      res.json({
        success: true,
        sent,
        message: sent ? 'تم إرسال رسالة الواتساب للعميل بنجاح عبر رقم الفرع 📲' : 'تم تجهيز الرسالة وفتح رابط الواتساب 📲',
        whatsappUrl: waUrl,
        notifiedAt: new Date().toISOString()
      });
    } catch (err) {
      console.error('[Inquiry Customer WhatsApp Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🛍️ تحويل الاستعلام إلى طلب عميل رسمي بعد رد المشتريات
  app.post('/api/outstock/medication-requests/:id/convert-to-order', authMiddleware, async (req, res) => {
    try {
      const reqId = req.params.id;
      const { orderId } = req.body || {};

      await db.query(`
        UPDATE public.outstock_medication_requests
        SET status = 'converted_to_order',
            converted_order_id = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [orderId || null, reqId]);

      broadcastOutstock('outstock:medication_request_updated', {
        id: reqId,
        status: 'converted_to_order',
        convertedOrderId: orderId
      });

      res.json({ success: true, message: 'تم تحويل الاستعلام إلى طلب عميل بنجاح 🛍️' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 💄 تحويل نوع الصنف بالاستعلام/المعاملة بين أدوية ومستلزمات طبية ومستحضرات تجميل
  app.put('/api/outstock/medication-requests/:id/convert-type', authMiddleware, async (req, res) => {
    try {
      const reqId = req.params.id;
      const { targetItemType = 'cosmetics', updateCatalog = true } = req.body || {};

      if (!['cosmetics', 'medication', 'medical_supplies', 'paperwork'].includes(targetItemType)) {
        return res.status(400).json({ success: false, error: 'نوع الصنف المستهدف غير صالح' });
      }
      const cleanTargetType = normalizeOutstockItemType(targetItemType);

      const qRes = await db.query('SELECT * FROM public.outstock_medication_requests WHERE id = $1', [reqId]);
      if (qRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المعاملة غير موجودة' });
      }

      const reqRow = qRes.rows[0];

      await db.query(`
        UPDATE public.outstock_medication_requests
        SET item_type = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [cleanTargetType, reqId]);

      if (updateCatalog && reqRow.medication_name) {
        try {
          await db.query(`
            UPDATE public.outstock_medications
            SET item_type = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE LOWER(TRIM(trade_name_ar)) = LOWER(TRIM($2))
               OR LOWER(TRIM(trade_name_en)) = LOWER(TRIM($2))
          `, [cleanTargetType, reqRow.medication_name.trim()]);
        } catch (_) { /* intentional: safe fallback */ }
      }

      broadcastOutstock('outstock:requests_updated', {
        id: reqId,
        itemType: cleanTargetType
      });
      broadcastOutstock('outstock:refresh_notifications', {});

      const msgLabel = cleanTargetType === 'cosmetics'
        ? 'تم تحويل المعاملة بنجاح إلى مسؤول مستحضرات التجميل 💄'
        : (cleanTargetType === 'medical_supplies'
          ? 'تم تحويل المعاملة (مستلزمات طبية) بنجاح إلى مدير المشتريات 🩺'
          : (cleanTargetType === 'paperwork'
            ? 'تم تحويل المعاملة (ورقيات) بنجاح إلى مدير المشتريات 📄'
            : 'تم تحويل المعاملة بنجاح إلى مدير المشتريات 💊'));

      res.json({
        success: true,
        message: msgLabel,
        itemType: cleanTargetType
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تعليم ردود الاستعلامات كمقروءة من قبل الفرع
  app.post('/api/outstock/medication-requests/mark-read', authMiddleware, async (req, res) => {
    try {
      const { id, branchId } = req.body || {};
      const targetBranch = String(branchId || req.outstockUser.branchId || req.outstockUser.id || '').replace(/^usr_branch_/, '');
      if (id) {
        await db.query(`UPDATE public.outstock_medication_requests SET is_read_by_branch = true, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [id]);
      } else if (targetBranch && targetBranch !== 'all') {
        await db.query(`UPDATE public.outstock_medication_requests SET is_read_by_branch = true, updated_at = CURRENT_TIMESTAMP WHERE branch_id = $1 AND status IN ('resolved', 'approved', 'replied')`, [targetBranch]);
      }
      broadcastOutstock('outstock:refresh_notifications', {});
      res.json({ success: true, message: 'تم تعليم الاستعلام كمقروء' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/medication-requests/:id/mark-read', authMiddleware, async (req, res) => {
    try {
      const reqId = req.params.id;
      await db.query(`UPDATE public.outstock_medication_requests SET is_read_by_branch = true, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [reqId]);
      broadcastOutstock('outstock:refresh_notifications', {});
      res.json({ success: true, message: 'تم تعليم الاستعلام كمقروء' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/medication-requests/:id/reply', authMiddleware, async (req, res) => {
    try {
      const canReply = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_change_status;
      if (!canReply) {
        return res.status(403).json({ success: false, error: 'غير مصرح - الرد على الطلبات متاح لفريق المشتريات' });
      }

      const reqId = req.params.id;
      const {
        status = 'replied',
        procurementReply = {},
        notes = '',
        responseNotes = '',
        items = [],
        approvedPrice = null,
        isAvailable = true
      } = req.body || {};
      const replier = req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات';

      const inqResBefore = await db.query('SELECT * FROM public.outstock_medication_requests WHERE id = $1', [reqId]);
      if (inqResBefore.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'طلب الاستعلام غير موجود' });
      }
      const reqItem = inqResBefore.rows[0];

      // بناء محتوى الرد المنظم والشامل
      const finalNotes = String(notes || responseNotes || procurementReply.notes || procurementReply.message || '').trim();
      const finalItems = Array.isArray(items) && items.length > 0
        ? items
        : (Array.isArray(procurementReply.items) && procurementReply.items.length > 0
          ? procurementReply.items
          : [{
            medicationName: reqItem?.medication_name || 'الصنف المطلوب',
            quantity: reqItem?.requested_quantity || 1,
            unit: reqItem?.requested_unit || 'علبة',
            price: approvedPrice !== null && approvedPrice !== undefined ? approvedPrice : (procurementReply.approvedPrice || procurementReply.price || null),
            isAvailable: isAvailable !== undefined ? isAvailable : (procurementReply.isAvailable !== false),
            notes: ''
          }]);

      const effectiveApprovedPrice = approvedPrice !== null && approvedPrice !== undefined && approvedPrice !== ''
        ? parseFloat(approvedPrice)
        : (finalItems[0]?.price !== undefined && finalItems[0]?.price !== null && finalItems[0]?.price !== '' ? parseFloat(finalItems[0].price) : null);

      const effectiveIsAvailable = isAvailable !== undefined
        ? Boolean(isAvailable)
        : (finalItems[0]?.isAvailable !== undefined ? Boolean(finalItems[0].isAvailable) : true);

      const finalReplyData = {
        ...procurementReply,
        notes: finalNotes,
        responseNotes: finalNotes,
        message: finalNotes,
        items: finalItems,
        approvedPrice: effectiveApprovedPrice,
        price: effectiveApprovedPrice,
        isAvailable: effectiveIsAvailable,
        repliedBy: replier,
        repliedAt: new Date().toISOString()
      };

      await db.query(`
        UPDATE public.outstock_medication_requests
        SET status = $1,
            procurement_reply = $2::jsonb,
            replied_by = $3,
            replied_at = CURRENT_TIMESTAMP,
            is_read_by_branch = false,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `, [status, JSON.stringify(finalReplyData), replier, reqId]);

      // 📱 إشعار صيدلية الفرع عبر الواتساب برد إدارة المشتريات
      if (reqItem?.branch_id) {
        try {
          const branchInfo = await getBranchContactInfo(db, reqItem.branch_id);
          if (branchInfo?.phone) {
            const dateStr = new Date().toLocaleDateString('ar-EG');
            const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            const replyNotes = finalNotes || 'تمت مراجعة الاستعلام والرد رسمياً من إدارة المشتريات';
            const reqTypeLabel = reqItem.request_type === 'new_item' ? 'طلب إدراج صنف جديد'
              : (reqItem.request_type === 'price_update' ? 'تصحيح سعر صنف' : 'استفسار وتصحيح صنف');

            // ملخص الأصناف والأسعار المعتمدة للفرع
            let itemsSummary = '';
            if (finalItems && finalItems.length > 0) {
              itemsSummary = `📦 *الأصناف والأسعار المعتمدة:*\n` + finalItems.map((it, idx) => {
                const availTxt = it.isAvailable !== false ? 'متاح للتوفير 🟢' : 'غير متوفر حالياً 🔴';
                const pTxt = it.price ? ` - ${parseFloat(it.price).toFixed(2)} ج.م` : '';
                return `  ${idx + 1}. *${it.medicationName}* (${it.quantity || 1} ${it.unit || 'علبة'})${pTxt} [${availTxt}]`;
              }).join('\n') + `\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
            }

            const tplCfgReqReply = await getOutstockTemplatesConfigFromDb(db);
            const waMsg = renderOutstockTemplate('medication_request_reply', {
              branch_name: branchInfo.name,
              medication_name: reqItem.medication_name,
              request_type_label: reqTypeLabel,
              replier_name: replier,
              date: dateStr,
              time: timeStr,
              items_summary: itemsSummary || '',
              reply_notes: replyNotes
            }, tplCfgReqReply);

            // إرسال الإشعار عبر جلسة المشتريات (procurement: 01124633223)
            if (waMsg) {
              await sendOutstockWhatsApp({
                phone: branchInfo.phone,
                message: waMsg,
                branchName: branchInfo.name,
                branchId: reqItem.branch_id,
                preferredSessionId: 'procurement',
                senderRole: 'procurement'
              });
            }
          }
        } catch (waInqErr) {
          console.warn('[Medication Request Reply WA Warn]:', waInqErr.message);
        }
      }

      broadcastOutstock('outstock:medication_request_updated', { id: reqId, status, repliedBy: replier });
      res.json({ success: true, message: 'تم حفظ رد إدارة المشتريات واعتماد الأصناف بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/medication-requests/:id/approve-new-item', authMiddleware, async (req, res) => {
    try {
      const canEdit = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_edit_items;
      if (!canEdit) {
        return res.status(403).json({ success: false, error: 'غير مصرح - اعتماد الأصناف يتطلب صلاحية التعديل على الأصناف' });
      }

      const reqId = req.params.id;
      const reqRes = await db.query('SELECT * FROM public.outstock_medication_requests WHERE id = $1', [reqId]);
      if (reqRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'طلب الصنف غير موجود' });
      }

      const rData = reqRes.rows[0];
      const payloadData = req.body.medicationData || rData.requested_data || {};

      const addRes = await addNewMedication(db, {
        tradeName: payloadData.tradeName || payloadData.name || rData.medication_name,
        arabicName: payloadData.arabicName,
        invoiceDisplayName: payloadData.invoiceDisplayName || payloadData.invoice_display_name,
        activeIngredients: payloadData.activeIngredients || payloadData.active_ingredients_list || payloadData.active_ingredient,
        dosageForm: payloadData.dosageForm || payloadData.dosage_form,
        packSize: payloadData.packSize || payloadData.pack_size,
        unitName: payloadData.unitName || payloadData.unit_name,
        price: payloadData.price || payloadData.current_price,
        company: payloadData.company || payloadData.company_name,
        barcode: payloadData.barcode,
        notes: payloadData.notes
      }, req.outstockUser.role);

      if (!addRes.success) {
        return res.status(400).json({ success: false, error: addRes.error || 'فشل إضافة الصنف' });
      }

      const replier = req.outstockUser.fullName || req.outstockUser.username;
      await db.query(`
        UPDATE public.outstock_medication_requests
        SET status = 'approved',
            medication_id = $1,
            procurement_reply = $2::jsonb,
            replied_by = $3,
            replied_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `, [addRes.medication?.id || null, JSON.stringify({ message: 'تم اعتماد الصنف وإضافته لكتالوج الأدوية الرسمي بنجاح', medication: addRes.medication }), replier, reqId]);

      // 📱 إشعار صيدلية الفرع عبر الواتساب باعتماد الصنف بالكتالوج الرسمي
      if (rData.branch_id) {
        try {
          const branchInfo = await getBranchContactInfo(db, rData.branch_id);
          if (branchInfo?.phone) {
            const dateStr = new Date().toLocaleDateString('ar-EG');
            const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            const finalMedName = addRes.medication?.tradeName || rData.medication_name;
            const finalPrice = addRes.medication?.price || payloadData.price || 'محدد بالكتالوج';
            const tplCfgApprove = await getOutstockTemplatesConfigFromDb(db);
            const waMsg = renderOutstockTemplate('new_item_approved_branch', {
              branch_name: branchInfo.name,
              medication_name: finalMedName,
              approved_price: String(finalPrice),
              replier_name: replier,
              date: dateStr,
              time: timeStr
            }, tplCfgApprove);
            if (waMsg) {
              await sendOutstockWhatsApp({
                phone: branchInfo.phone,
                message: waMsg,
                branchName: branchInfo.name,
                branchId: rData.branch_id,
                preferredSessionId: 'procurement',
                senderRole: 'procurement',
                strictSession: true
              });
            }
          }
        } catch (waApproveErr) {
          console.warn('[Medication Request Approve WA Warn]:', waApproveErr.message);
        }
      }

      broadcastOutstock('outstock:medication_request_updated', { id: reqId, status: 'approved', medication: addRes.medication });
      res.json({ success: true, message: 'تم اعتماد الصنف وإدراجه في قاعدة الأدوية بنجاح', medication: addRes.medication });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.6 إدارة الموردين وحسابات الأجل والليمت
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/suppliers', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'procurement_officer' ||
        req.outstockUser?.username === 'admin-stock' ||
        Boolean(req.outstockUser?.permissions?.can_access_suppliers) ||
        Boolean(req.outstockUser?.permissions?.can_access_supplier_accounts) ||
        Boolean(req.outstockUser?.permissions?.can_access_supplier_invoices) ||
        Boolean(req.outstockUser?.permissions?.can_access_order_receiving);
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بالوصول لحسابات وبيانات الموردين' });
      }

      const month = req.query.month ? String(req.query.month).trim() : null;

      let result;
      if (month) {
        // فلترة شهرية دقيقة: تصفير المسحوبات والمديونيات مع دعم الحد الائتماني للشهر المحدد أو الأساسي
        result = await db.query(`
          SELECT s.*,
                 s.supplier_code as code,
                 s.account_type as payment_type,
                 COALESCE(ml.credit_limit, s.credit_limit, 0.00) as credit_limit,
                 COALESCE(ml.credit_term_days, s.credit_duration_days, 30) as credit_term_days,
                 COALESCE(inv_stats.total_invoices_count, 0) as total_invoices_count,
                 COALESCE(inv_stats.total_purchases_amount, 0) as total_invoices_amount,
                 COALESCE(inv_stats.total_purchases_amount, 0) as total_purchases_amount,
                 COALESCE(inv_stats.total_paid_amount, 0) as total_paid_amount,
                 COALESCE(inv_stats.total_remaining_amount, 0) as current_balance,
                 COALESCE(inv_stats.total_remaining_amount, 0) as total_remaining_amount,
                 COALESCE(inv_stats.overdue_invoices_count, 0) as overdue_invoices_count,
                 COALESCE(with_stats.total_withdrawals_amount, 0) as total_withdrawals_amount,
                 COALESCE(with_stats.total_withdrawals_count, 0) as total_withdrawals_count,
                 CASE WHEN ml.id IS NOT NULL THEN true ELSE false END as has_monthly_limit_set
          FROM public.outstock_suppliers s
          LEFT JOIN public.outstock_supplier_monthly_limits ml 
            ON s.id = ml.supplier_id AND ml.month_period = $1
          LEFT JOIN (
            SELECT supplier_id,
                   COUNT(id) as total_invoices_count,
                   SUM(net_total_amount) as total_purchases_amount,
                   SUM(paid_amount) as total_paid_amount,
                   SUM(remaining_amount) as total_remaining_amount,
                   COUNT(id) FILTER (WHERE due_date < CURRENT_DATE AND remaining_amount > 0) as overdue_invoices_count
            FROM public.outstock_supplier_invoices
            WHERE TO_CHAR(invoice_date, 'YYYY-MM') = $1
            GROUP BY supplier_id
          ) inv_stats ON s.id = inv_stats.supplier_id
          LEFT JOIN (
            SELECT supplier_id,
                   SUM(amount) as total_withdrawals_amount,
                   COUNT(id) as total_withdrawals_count
            FROM public.outstock_branch_withdrawals
            WHERE month_period = $1
            GROUP BY supplier_id
          ) with_stats ON s.id = with_stats.supplier_id
          WHERE s.is_active = true
          ORDER BY s.created_at DESC
        `, [month]);
      } else {
        result = await db.query(`
          SELECT s.*,
                 s.supplier_code as code,
                 s.account_type as payment_type,
                 s.credit_duration_days as credit_term_days,
                 COALESCE(inv_stats.total_invoices_count, 0) as total_invoices_count,
                 COALESCE(inv_stats.total_purchases_amount, 0) as total_invoices_amount,
                 COALESCE(inv_stats.total_purchases_amount, 0) as total_purchases_amount,
                 COALESCE(inv_stats.total_paid_amount, 0) as total_paid_amount,
                 COALESCE(inv_stats.total_remaining_amount, 0) as current_balance,
                 COALESCE(inv_stats.total_remaining_amount, 0) as total_remaining_amount,
                 COALESCE(inv_stats.overdue_invoices_count, 0) as overdue_invoices_count
          FROM public.outstock_suppliers s
          LEFT JOIN (
            SELECT supplier_id,
                   COUNT(id) as total_invoices_count,
                   SUM(net_total_amount) as total_purchases_amount,
                   SUM(paid_amount) as total_paid_amount,
                   SUM(remaining_amount) as total_remaining_amount,
                   COUNT(id) FILTER (WHERE due_date < CURRENT_DATE AND remaining_amount > 0) as overdue_invoices_count
            FROM public.outstock_supplier_invoices
            GROUP BY supplier_id
          ) inv_stats ON s.id = inv_stats.supplier_id
          WHERE s.is_active = true
          ORDER BY s.created_at DESC
        `);
      }

      res.json({ success: true, suppliers: result.rows, selectedMonth: month || null });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/suppliers', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const b = req.body || {};
      const inputCode = b.supplierCode || b.supplier_code || b.code;
      const name = b.name;
      const phone = b.phone;
      const address = b.address || b.contact_person || '';
      const accountType = b.accountType || b.account_type || b.payment_type || 'credit';
      const creditLimit = b.creditLimit !== undefined ? b.creditLimit : (b.credit_limit !== undefined ? b.credit_limit : 0);
      const creditDurationDays = b.creditDurationDays !== undefined ? b.creditDurationDays : (b.credit_term_days !== undefined ? b.credit_term_days : 30);
      const creditDurationText = b.creditDurationText || b.credit_duration_text || `${creditDurationDays} يوم`;
      const notes = b.notes || '';

      if (!name || !name.trim()) {
        return res.status(400).json({ success: false, error: 'اسم المورد حقل إجباري' });
      }

      let sCode = inputCode ? String(inputCode).trim() : '';
      if (!sCode) {
        const countRes = await db.query('SELECT COUNT(*) FROM public.outstock_suppliers');
        const nextNum = parseInt(countRes.rows[0].count || 0, 10) + 1;
        sCode = `SUP-${String(nextNum).padStart(3, '0')}`;
      }

      const dup = await db.query('SELECT id FROM public.outstock_suppliers WHERE supplier_code = $1', [sCode]);
      if (dup.rows.length > 0) {
        sCode = `${sCode}-${Math.floor(10 + Math.random() * 90)}`;
      }

      const sId = `sup_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const folderName = `[${sCode}] ${name.trim()}`;

      let driveFolderId = null;
      let driveFolderUrl = null;
      try {
        const driveRes = await callGoogleDriveWebhook('create_or_get_supplier_folder', { folderName });
        if (driveRes && driveRes.success) {
          driveFolderId = driveFolderId || driveRes.folderId;
          driveFolderUrl = driveFolderUrl || driveRes.folderUrl;
        }
      } catch (dErr) {
        console.warn('⚠️ [Google Drive Supplier Folder Warning]:', dErr.message);
      }

      await db.query(`
        INSERT INTO public.outstock_suppliers (
          id, supplier_code, name, phone, address, account_type, credit_limit, credit_duration_days,
          credit_duration_text, google_drive_folder_id, google_drive_folder_url, notes, is_active
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true)
      `, [
        sId, sCode, name.trim(), phone || null, address || null,
        accountType, parseFloat(creditLimit || 0), parseInt(creditDurationDays || 30, 10),
        creditDurationText || `${creditDurationDays} يوم`,
        driveFolderId, driveFolderUrl, notes || null
      ]);

      res.json({
        success: true,
        supplier: {
          id: sId,
          supplier_code: sCode,
          code: sCode,
          name: name.trim(),
          phone,
          account_type: accountType,
          payment_type: accountType,
          credit_limit: parseFloat(creditLimit || 0),
          credit_term_days: parseInt(creditDurationDays || 30, 10),
          google_drive_folder_url: driveFolderUrl
        },
        message: 'تم إضافة المورد وإنشاء مجلد الأرشفة في Google Drive بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/suppliers/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers || req.outstockUser.permissions?.can_access_supplier_accounts;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const sId = req.params.id;
      const b = req.body || {};
      const name = b.name;
      const phone = b.phone;
      const address = b.address || b.contact_person;
      const accountType = b.accountType || b.account_type || b.payment_type;
      const creditLimit = b.creditLimit !== undefined ? b.creditLimit : b.credit_limit;
      const creditDurationDays = b.creditDurationDays !== undefined ? b.creditDurationDays : b.credit_term_days;
      const creditDurationText = b.creditDurationText || b.credit_duration_text;
      const notes = b.notes;

      await db.query(`
        UPDATE public.outstock_suppliers
        SET name = COALESCE($1, name),
            phone = COALESCE($2, phone),
            address = COALESCE($3, address),
            account_type = COALESCE($4, account_type),
            credit_limit = COALESCE($5, credit_limit),
            credit_duration_days = COALESCE($6, credit_duration_days),
            credit_duration_text = COALESCE($7, credit_duration_text),
            notes = COALESCE($8, notes),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $9
      `, [
        name ? name.trim() : null, phone, address, accountType,
        creditLimit !== undefined && creditLimit !== '' ? parseFloat(creditLimit) : null,
        creditDurationDays !== undefined && creditDurationDays !== '' ? parseInt(creditDurationDays, 10) : null,
        creditDurationText, notes, sId
      ]);

      // مزامنة الحد الائتماني للشهر المحدد إذا تم تمريره
      const activeMonth = b.month || b.monthPeriod || req.query.month;
      if (activeMonth && creditLimit !== undefined && creditLimit !== '') {
        const cLimit = parseFloat(creditLimit || 0);
        const cDays = parseInt(creditDurationDays || 30, 10);
        await db.query(`
          INSERT INTO public.outstock_supplier_monthly_limits (
            id, supplier_id, month_period, credit_limit, credit_term_days, notes, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
          ON CONFLICT (supplier_id, month_period)
          DO UPDATE SET credit_limit = EXCLUDED.credit_limit,
                        credit_term_days = EXCLUDED.credit_term_days,
                        updated_at = CURRENT_TIMESTAMP
        `, [
          `sml_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
          sId,
          activeMonth,
          cLimit,
          cDays,
          notes || null
        ]);
      }

      res.json({ success: true, message: 'تم تحديث بيانات المورد والحد الائتماني بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/outstock/suppliers/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers || req.outstockUser.permissions?.can_access_supplier_accounts;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const sId = req.params.id;
      // فحص شامل لكافة المعاملات المالية وسجلات الاستلام والمسحوبات لتجنب Foreign Key Constraints
      const [invCount, receiptCount, withCount, ordCount] = await Promise.all([
        db.query('SELECT COUNT(*) FROM public.outstock_supplier_invoices WHERE supplier_id = $1', [sId]).catch(() => ({ rows: [{ count: 0 }] })),
        db.query('SELECT COUNT(*) FROM public.outstock_order_receipts WHERE supplier_id = $1', [sId]).catch(() => ({ rows: [{ count: 0 }] })),
        db.query('SELECT COUNT(*) FROM public.outstock_branch_withdrawals WHERE supplier_id = $1', [sId]).catch(() => ({ rows: [{ count: 0 }] })),
        db.query('SELECT COUNT(*) FROM public.outstock_supplier_payments WHERE supplier_id = $1', [sId]).catch(() => ({ rows: [{ count: 0 }] }))
      ]);

      const totalRelated = parseInt(invCount.rows[0]?.count || 0, 10) +
        parseInt(receiptCount.rows[0]?.count || 0, 10) +
        parseInt(withCount.rows[0]?.count || 0, 10) +
        parseInt(ordCount.rows[0]?.count || 0, 10);

      if (totalRelated > 0) {
        await db.query('UPDATE public.outstock_suppliers SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [sId]);
        return res.json({
          success: true,
          message: 'تم إيقاف تنشيط المورد وأرشفته بنجاح نظراً لوجود معاملات مالية وسجلات استلام مسجلة له'
        });
      }

      await db.query('DELETE FROM public.outstock_suppliers WHERE id = $1', [sId]);
      res.json({ success: true, message: 'تم حذف المورد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تدوير واستعمال الحد الائتماني من الشهر السابق لجميع الموردين أو لمورد محدد
  app.post('/api/outstock/suppliers/rollover-credit-limits', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بتعديل الحدود الائتمانية' });
      }

      const { targetMonth, previousMonth, supplierId } = req.body || {};
      if (!targetMonth || !previousMonth) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد الشهر الحالي والشهر السابق' });
      }

      let suppliersQuery = 'SELECT id, credit_limit, credit_duration_days FROM public.outstock_suppliers WHERE is_active = true';
      const params = [];
      if (supplierId) {
        suppliersQuery += ' AND id = $1';
        params.push(supplierId);
      }
      const supps = await db.query(suppliersQuery, params);

      for (const sup of supps.rows) {
        const prevRes = await db.query(
          'SELECT credit_limit, credit_term_days FROM public.outstock_supplier_monthly_limits WHERE supplier_id = $1 AND month_period = $2',
          [sup.id, previousMonth]
        );
        const limitToCopy = prevRes.rows.length > 0 ? parseFloat(prevRes.rows[0].credit_limit) : parseFloat(sup.credit_limit || 0);
        const daysToCopy = prevRes.rows.length > 0 ? parseInt(prevRes.rows[0].credit_term_days, 10) : parseInt(sup.credit_duration_days || 30, 10);

        await db.query(`
          INSERT INTO public.outstock_supplier_monthly_limits (
            id, supplier_id, month_period, credit_limit, credit_term_days, updated_at
          ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
          ON CONFLICT (supplier_id, month_period)
          DO UPDATE SET credit_limit = EXCLUDED.credit_limit,
                        credit_term_days = EXCLUDED.credit_term_days,
                        updated_at = CURRENT_TIMESTAMP
        `, [
          `sml_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
          sup.id,
          targetMonth,
          limitToCopy,
          daysToCopy
        ]);
      }

      res.json({
        success: true,
        message: `تم نسخ واعتماد الحد الائتماني من شهر ${previousMonth} إلى شهر ${targetMonth} بنجاح`
      });
    } catch (err) {
      console.error('Error rolling over credit limits:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث أو تعيين الحد الائتماني الشهري لمورد معين
  app.put('/api/outstock/suppliers/:id/monthly-limit', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بتعديل الحدود الائتمانية' });
      }

      const sId = req.params.id;
      const { monthPeriod, creditLimit, creditTermDays, notes } = req.body || {};
      if (!monthPeriod) {
        return res.status(400).json({ success: false, error: 'الشهر المحاسبي مطلوب' });
      }

      const cLimit = parseFloat(creditLimit || 0);
      const cDays = parseInt(creditTermDays || 30, 10);

      await db.query(`
        INSERT INTO public.outstock_supplier_monthly_limits (
          id, supplier_id, month_period, credit_limit, credit_term_days, notes, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
        ON CONFLICT (supplier_id, month_period)
        DO UPDATE SET credit_limit = EXCLUDED.credit_limit,
                      credit_term_days = EXCLUDED.credit_term_days,
                      notes = EXCLUDED.notes,
                      updated_at = CURRENT_TIMESTAMP
      `, [
        `sml_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        sId,
        monthPeriod,
        cLimit,
        cDays,
        notes || null
      ]);

      res.json({ success: true, message: 'تم تحديث الحد الائتماني الشهري للمورد' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/suppliers/:id/withdrawals', authMiddleware, async (req, res) => {
    try {
      const sId = req.params.id;
      const { search, month } = req.query;

      let query = `
        SELECT i.*,
               COALESCE(json_agg(
                 json_build_object(
                   'id', itm.id,
                   'medicationName', itm.medication_name,
                   'quantity', itm.quantity,
                   'unitPrice', itm.unit_price,
                   'discountPercent', itm.discount_percent,
                   'totalPrice', itm.total_price,
                   'publicPrice', itm.public_price,
                   'expiryDate', itm.expiry_date,
                   'batchNumber', itm.batch_number
                 )
               ) FILTER (WHERE itm.id IS NOT NULL), '[]') as items
        FROM public.outstock_supplier_invoices i
        LEFT JOIN public.outstock_supplier_invoice_items itm ON i.id = itm.invoice_id
        WHERE i.supplier_id = $1
      `;
      const params = [sId];

      if (month) {
        params.push(`${month}%`);
        query += ` AND i.invoice_date::text LIKE $${params.length}`;
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (i.invoice_number ILIKE $${params.length} OR EXISTS (
          SELECT 1 FROM public.outstock_supplier_invoice_items itm2 WHERE itm2.invoice_id = i.id AND itm2.medication_name ILIKE $${params.length}
        ))`;
      }

      query += ' GROUP BY i.id ORDER BY i.invoice_date DESC';
      const result = await db.query(query, params);

      // تسطيح بنود الفواتير في مصفوفة مسحوبات مباشرة للفرونت إند
      const withdrawals = [];
      result.rows.forEach((inv) => {
        const items = Array.isArray(inv.items) ? inv.items : [];
        if (items.length === 0) {
          withdrawals.push({
            id: inv.id,
            invoice_number: inv.invoice_number,
            invoice_date: inv.invoice_date,
            medication_name: inv.notes || 'فاتورة توريد عامة',
            quantity: 1,
            public_price: parseFloat(inv.net_total_amount || 0),
            discount_percent: 0,
            buy_price: parseFloat(inv.net_total_amount || 0),
            total_price: parseFloat(inv.net_total_amount || 0),
            barcode: ''
          });
        } else {
          items.forEach((itm) => {
            withdrawals.push({
              id: itm.id,
              invoice_number: inv.invoice_number,
              invoice_date: inv.invoice_date,
              medication_name: itm.medicationName || 'صنف دوائي',
              quantity: itm.quantity || 1,
              public_price: itm.publicPrice || itm.unitPrice || 0,
              discount_percent: itm.discountPercent || 0,
              buy_price: itm.unitPrice || 0,
              total_price: itm.totalPrice || ((itm.quantity || 1) * (itm.unitPrice || 0)),
              barcode: itm.barcode || ''
            });
          });
        }
      });

      res.json({ success: true, invoices: result.rows, withdrawals });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إضافة مسحوب يدوي للمورد مباشرة
  app.post('/api/outstock/suppliers/:id/withdrawals', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const sId = req.params.id;
      const b = req.body || {};
      const recorder = req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات';

      // دعم الفواتير المتعددة وعدد الأصناف والملف المرفوع
      if (Array.isArray(b.invoices) && b.invoices.length > 0) {
        const itemsCount = parseInt(b.items_count || b.itemsCount || 1, 10);
        const notes = b.notes || '';
        const fileBase64 = b.file_base64 || b.fileBase64 || null;
        const fileName = b.file_name || b.fileName || null;
        let cumulativeTotal = 0;

        for (const inv of b.invoices) {
          const invNum = inv.invoice_number?.trim() || `MAN-${Date.now().toString().slice(-6)}`;
          const invDate = inv.invoice_date || new Date().toISOString().slice(0, 10);
          const invAmount = parseFloat(inv.amount || 0);
          if (invAmount <= 0) continue;

          cumulativeTotal += invAmount;
          const invId = `sinv_man_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;

          await db.query(`
            INSERT INTO public.outstock_supplier_invoices (
              id, supplier_id, invoice_number, invoice_date, subtotal_amount, discount_amount, net_total_amount,
              paid_amount, remaining_amount, payment_status, recorded_by, notes, drive_file_name,
              drive_file_url, invoice_file_data, items_count
            ) VALUES ($1, $2, $3, $4, $5, 0, $6, 0, $6, 'unpaid', $7, $8, $9, $10, $11, $12)
          `, [invId, sId, invNum, invDate, invAmount, invAmount, recorder, notes, fileName, fileBase64 ? 'attached_local' : null, fileBase64 || null, itemsCount]);

          const itemId = `itm_man_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
          await db.query(`
            INSERT INTO public.outstock_supplier_invoice_items (
              id, invoice_id, medication_name, quantity, unit_price, public_price, discount_percent, total_price
            ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7)
          `, [itemId, invId, `مسحوب (${itemsCount} صنف)`, itemsCount, invAmount, invAmount, invAmount]);
        }

        return res.json({ success: true, totalAdded: cumulativeTotal, message: 'تم تسجيل المسحوبات اليدوية وتحديث كشف حساب المورد بنجاح' });
      }

      // النمط الفردي القديم
      const medicationName = b.medication_name || b.medicationName || 'مسحوب يدوي';
      const quantity = parseInt(b.quantity || 1, 10);
      const buyPrice = parseFloat(b.buy_price || b.unitPrice || b.amount || 0);
      const publicPrice = parseFloat(b.public_price || b.publicPrice || buyPrice);
      const discountPercent = parseFloat(b.discount_percent || 0);
      const totalPrice = parseFloat((quantity * buyPrice).toFixed(2));
      const invoiceNumber = b.invoice_number || `MAN-${Date.now().toString().slice(-6)}`;
      const invoiceDate = b.invoice_date || new Date().toISOString().slice(0, 10);
      const notes = b.notes || '';

      const invId = `sinv_man_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;

      await db.query(`
        INSERT INTO public.outstock_supplier_invoices (
          id, supplier_id, invoice_number, invoice_date, subtotal_amount, discount_amount, net_total_amount,
          paid_amount, remaining_amount, payment_status, recorded_by, notes
        ) VALUES ($1, $2, $3, $4, $5, 0, $6, 0, $6, 'unpaid', $7, $8)
      `, [invId, sId, invoiceNumber, invoiceDate, totalPrice, totalPrice, recorder, notes]);

      const itemId = `itm_man_${Date.now()}`;
      await db.query(`
        INSERT INTO public.outstock_supplier_invoice_items (
          id, invoice_id, medication_name, quantity, unit_price, public_price, discount_percent, total_price
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [itemId, invId, medicationName, quantity, buyPrice, publicPrice, discountPercent, totalPrice]);

      res.json({ success: true, message: 'تم تسجيل المسحوب اليدوي للمورد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/suppliers/:id/settle', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const sId = req.params.id;
      const b = req.body || {};
      const paymentMethod = b.paymentMethod || b.method || 'cash';
      const paymentDate = b.paymentDate;
      const referenceNumber = b.referenceNumber || '';
      const invoiceId = b.invoiceId || null;
      const notes = b.notes || '';
      const amount = parseFloat(b.paymentAmount ?? b.amount ?? 0);

      if (amount <= 0) {
        return res.status(400).json({ success: false, error: 'مبلغ السداد يجب أن يكون أكبر من صفر' });
      }

      const pId = `spay_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const pDate = paymentDate || new Date().toISOString().slice(0, 10);
      const paidBy = req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات';

      await db.query(`
        INSERT INTO public.outstock_supplier_payments (
          id, supplier_id, invoice_id, payment_amount, payment_date, payment_method, reference_number, paid_by, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [pId, sId, invoiceId, amount, pDate, paymentMethod, referenceNumber, paidBy, notes]);

      let remainingToAllocate = amount;
      let invoicesToPay = [];
      if (invoiceId) {
        const invRes = await db.query('SELECT * FROM public.outstock_supplier_invoices WHERE id = $1', [invoiceId]);
        invoicesToPay = invRes.rows;
      } else {
        const invRes = await db.query(`
          SELECT * FROM public.outstock_supplier_invoices
          WHERE supplier_id = $1 AND remaining_amount > 0
          ORDER BY invoice_date ASC, created_at ASC
        `, [sId]);
        invoicesToPay = invRes.rows;
      }

      for (const inv of invoicesToPay) {
        if (remainingToAllocate <= 0) break;
        const invRemaining = parseFloat(inv.remaining_amount || 0);
        const invPaid = parseFloat(inv.paid_amount || 0);
        const allocate = Math.min(invRemaining, remainingToAllocate);

        const newPaid = invPaid + allocate;
        const newRemaining = Math.max(0, parseFloat(inv.net_total_amount) - newPaid);
        const newStatus = newRemaining === 0 ? 'paid' : 'partially_paid';

        await db.query(`
          UPDATE public.outstock_supplier_invoices
          SET paid_amount = $1, remaining_amount = $2, payment_status = $3, updated_at = CURRENT_TIMESTAMP
          WHERE id = $4
        `, [newPaid, newRemaining, newStatus, inv.id]);

        remainingToAllocate -= allocate;
      }

      res.json({ success: true, message: 'تم تسجيل سداد المطالبة وتسوية رصيد الفواتير بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/suppliers/:id/payments', authMiddleware, async (req, res) => {
    try {
      const sId = req.params.id;
      const result = await db.query(`
        SELECT p.*, i.invoice_number
        FROM public.outstock_supplier_payments p
        LEFT JOIN public.outstock_supplier_invoices i ON p.invoice_id = i.id
        WHERE p.supplier_id = $1
        ORDER BY p.payment_date DESC, p.created_at DESC
      `, [sId]);
      res.json({ success: true, payments: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.7 فواتير الموردين والربط مع Google Drive
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/supplier-invoices', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const { supplierId, dateFrom, dateTo, search, paymentStatus, limit = 100 } = req.query;
      let query = `
        SELECT i.*, s.name as supplier_name, s.supplier_code, s.google_drive_folder_url,
               COUNT(itm.id) as items_count
        FROM public.outstock_supplier_invoices i
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        LEFT JOIN public.outstock_supplier_invoice_items itm ON i.id = itm.invoice_id
        WHERE 1=1
      `;
      const params = [];

      if (supplierId) {
        params.push(supplierId);
        query += ` AND i.supplier_id = $${params.length}`;
      }

      if (dateFrom) {
        params.push(dateFrom);
        query += ` AND i.invoice_date >= $${params.length}`;
      }

      if (dateTo) {
        params.push(dateTo);
        query += ` AND i.invoice_date <= $${params.length}`;
      }

      if (paymentStatus) {
        params.push(paymentStatus);
        query += ` AND i.payment_status = $${params.length}`;
      }

      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (i.invoice_number ILIKE $${params.length} OR s.name ILIKE $${params.length} OR s.supplier_code ILIKE $${params.length} OR EXISTS (
          SELECT 1 FROM public.outstock_supplier_invoice_items itm2 WHERE itm2.invoice_id = i.id AND itm2.medication_name ILIKE $${params.length}
        ))`;
      }

      query += ` GROUP BY i.id, s.name, s.supplier_code, s.google_drive_folder_url ORDER BY i.invoice_date DESC LIMIT ${parseInt(limit, 10)}`;
      const result = await db.query(query, params);
      res.json({ success: true, invoices: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/supplier-invoices/:id', authMiddleware, async (req, res) => {
    try {
      const invId = req.params.id;
      const invRes = await db.query(`
        SELECT i.*, s.name as supplier_name, s.supplier_code, s.google_drive_folder_url
        FROM public.outstock_supplier_invoices i
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        WHERE i.id = $1
      `, [invId]);

      if (invRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الفاتورة غير موجودة' });
      }

      const itemsRes = await db.query(
        'SELECT * FROM public.outstock_supplier_invoice_items WHERE invoice_id = $1 ORDER BY id ASC',
        [invId]
      );

      res.json({
        success: true,
        invoice: {
          ...invRes.rows[0],
          items: itemsRes.rows
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  /**
   * 🚀 مزامنة وتحديث أسعار الأدوية في الكتالوج المركزي تلقائياً من واقع فواتير المشتريات
   * القاعدة الرقابية (EDA التسعير الجبري):
   * إذا ورد سعر بيع للجمهور أعلى من السعر المسجل بالكتالوج للصنف، يتم رفع السعر رسمياً
   * واحتساب سعر الوحدة/الشريط الجديد وتوثيق ذلك في سجل الرقابة وتعميمه لحظياً عبر السوكيت.
   */
  async function syncMedicationPricesFromInvoice(dbClient, { invoiceNumber, supplierName, items, recordedBy, broadcastOutstock }) {
    if (!Array.isArray(items) || items.length === 0) {
      return { updatedCount: 0, updatedItems: [] };
    }

    const updatedItems = [];

    for (const item of items) {
      const pubPrice = parseFloat(item.publicPrice || item.public_price || 0);
      if (isNaN(pubPrice) || pubPrice <= 0) continue;

      const medName = String(item.medicationName || item.medication_name || item.name || '').trim();
      const barcode = String(item.barcode || item.gtin_barcode || '').trim();
      const medId = item.medicationId || item.medication_id || null;

      let foundMed = null;

      // 1. المطابقة عبر الباركود الدولي
      if (barcode) {
        const barRes = await dbClient.query(
          'SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size, dosage_form FROM public.outstock_medications WHERE gtin_barcode = $1 LIMIT 1',
          [barcode]
        );
        if (barRes.rows.length > 0) foundMed = barRes.rows[0];
      }

      // 2. المطابقة عبر المعرّف المباشر id
      if (!foundMed && medId) {
        const idRes = await dbClient.query(
          'SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size, dosage_form FROM public.outstock_medications WHERE id = $1 LIMIT 1',
          [medId]
        );
        if (idRes.rows.length > 0) foundMed = idRes.rows[0];
      }

      // 3. المطابقة عبر الاسم (التجاري إنجليزي أو عربي أو اسم الفاتورة المعتمد)
      if (!foundMed && medName) {
        const nameRes = await dbClient.query(
          `SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size, dosage_form
           FROM public.outstock_medications
           WHERE LOWER(TRIM(trade_name_en)) = LOWER(TRIM($1))
              OR TRIM(trade_name_ar) = TRIM($1)
              OR (invoice_display_name IS NOT NULL AND LOWER(TRIM(invoice_display_name)) = LOWER(TRIM($1)))
           LIMIT 1`,
          [medName]
        );
        if (nameRes.rows.length > 0) {
          foundMed = nameRes.rows[0];
        } else {
          // محاولة بحث مرن يبدأ بالاسم
          const ilikeRes = await dbClient.query(
            `SELECT id, trade_name_ar, trade_name_en, public_price, unit_price, pack_size, dosage_form
             FROM public.outstock_medications
             WHERE trade_name_en ILIKE $1 OR trade_name_ar ILIKE $1
             ORDER BY LENGTH(trade_name_en) ASC LIMIT 1`,
            [`${medName}%`]
          );
          if (ilikeRes.rows.length > 0) {
            foundMed = ilikeRes.rows[0];
          }
        }
      }

      if (!foundMed) continue;

      const currentPublic = parseFloat(foundMed.public_price || 0);

      // شرط التحديث: السعر الجديد يجب أن يكون أعلى من السعر الحالي المسجل
      if (pubPrice > currentPublic) {
        // حماية أمان ضد أخطاء الإدخال المبالغ فيها (أكثر من 4 أضعاف)
        if (currentPublic > 0 && pubPrice > currentPublic * 4.0) {
          console.warn(`⚠️ [Price Sync Safeguard]: السعر المدخل (${pubPrice}) يتجاوز 4 أضعاف السعر الحالي (${currentPublic}) للصنف ${foundMed.trade_name_ar}`);
          continue;
        }

        const packSize = Math.max(1, parseInt(foundMed.pack_size || 1, 10));
        const newUnitPrice = parseFloat((pubPrice / packSize).toFixed(2));
        const oldUnitPrice = parseFloat(foundMed.unit_price || 0);

        // تحديث سعر الصنف بالكتالوج المركزي
        await dbClient.query(
          `UPDATE public.outstock_medications
           SET public_price = $1, unit_price = $2, updated_at = CURRENT_TIMESTAMP
           WHERE id = $3`,
          [pubPrice, newUnitPrice, foundMed.id]
        );

        // توثيق التحديث في سجل التدقيق الرقابي للأسعار
        const displayName = `${foundMed.trade_name_ar || ''} (${foundMed.trade_name_en || ''})`.trim();
        const sourceLabel = `فاتورة توريد مورد (${supplierName || 'مشتريات'})`;
        await dbClient.query(
          `INSERT INTO public.outstock_price_audit_logs (
             medication_id, trade_name, old_public_price, new_public_price,
             old_unit_price, new_unit_price, revision_source, decree_number, changed_by, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)`,
          [
            foundMed.id,
            displayName,
            currentPublic,
            pubPrice,
            oldUnitPrice,
            newUnitPrice,
            sourceLabel,
            `فاتورة #${invoiceNumber}`,
            recordedBy || 'مسؤول المشتريات'
          ]
        );

        updatedItems.push({
          medication_id: foundMed.id,
          trade_name_ar: foundMed.trade_name_ar,
          trade_name_en: foundMed.trade_name_en,
          old_public_price: currentPublic,
          new_public_price: pubPrice,
          old_unit_price: oldUnitPrice,
          new_unit_price: newUnitPrice,
          pack_size: packSize
        });
      }
    }

    if (updatedItems.length > 0 && typeof broadcastOutstock === 'function') {
      try {
        broadcastOutstock('outstock:price_updated', {
          source: 'supplier_invoice',
          invoiceNumber,
          supplierName,
          count: updatedItems.length,
          items: updatedItems,
          timestamp: new Date().toISOString()
        });
        broadcastOutstock('outstock:catalog_changed', {
          updatedCount: updatedItems.length,
          timestamp: new Date().toISOString()
        });
      } catch (e) {
        console.warn('⚠️ [Outstock Socket Broadcast Warning]:', e.message);
      }
    }

    return {
      updatedCount: updatedItems.length,
      updatedItems
    };
  }

  app.post('/api/outstock/supplier-invoices', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const b = req.body || {};
      const invoiceNumber = b.invoiceNumber || b.invoice_number;
      const supplierId = b.supplierId || b.supplier_id;
      const invoiceDate = b.invoiceDate || b.invoice_date;
      const dueDate = b.dueDate || b.due_date || null;
      const subtotalAmount = b.subtotalAmount || b.subtotal_amount || b.total_amount || 0;
      const discountAmount = b.discountAmount || b.discount_amount || 0;
      const netTotalAmount = b.netTotalAmount || b.net_total_amount || b.net_amount || (subtotalAmount - discountAmount);
      const paidAmount = b.paidAmount || b.paid_amount || 0;
      const entryMode = b.entryMode || b.entry_mode || 'manual';
      const fileBase64 = b.fileBase64 || b.file_base64 || b.attachedFileBase64 || null;
      const fileName = b.fileName || b.file_name || null;
      const mimeType = b.mimeType || b.mime_type || null;
      const items = Array.isArray(b.items) ? b.items : [];
      const branchId = b.branchId || b.branch_id || null;
      const notes = b.notes || '';

      if (!invoiceNumber || !supplierId || !invoiceDate) {
        return res.status(400).json({ success: false, error: 'رقم الفاتورة والمورد وتاريخ الفاتورة حقول إلزامية' });
      }

      const suppRes = await db.query('SELECT * FROM public.outstock_suppliers WHERE id = $1', [supplierId]);
      if (suppRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المورد غير مسجل' });
      }
      const supplier = suppRes.rows[0];

      let driveFolderId = supplier.google_drive_folder_id;
      let driveFolderUrl = supplier.google_drive_folder_url;

      if (!driveFolderId) {
        const folderName = `[${supplier.supplier_code}] ${supplier.name}`;
        const folderRes = await callGoogleDriveWebhook('create_or_get_supplier_folder', { folderName });
        if (folderRes && folderRes.success) {
          driveFolderId = folderRes.folderId;
          driveFolderUrl = folderRes.folderUrl;
          await db.query('UPDATE public.outstock_suppliers SET google_drive_folder_id = $1, google_drive_folder_url = $2 WHERE id = $3', [driveFolderId, driveFolderUrl, supplierId]);
        }
      }

      let driveFileId = null;
      let driveFileUrl = null;
      let savedFileName = fileName || `Inv_${invoiceNumber}_${Date.now()}`;

      if (fileBase64 && driveFolderId) {
        try {
          const uploadRes = await callGoogleDriveWebhook('upload_file', {
            folderId: driveFolderId,
            fileName: savedFileName,
            mimeType: mimeType || 'application/pdf',
            base64Data: fileBase64
          });

          if (uploadRes && uploadRes.success) {
            driveFileId = uploadRes.fileId;
            driveFileUrl = uploadRes.fileUrl || uploadRes.webViewLink;
          }
        } catch (uploadErr) {
          console.warn('⚠️ [Drive Invoice Upload Warning]:', uploadErr.message);
        }
      }

      const invId = `sinv_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const net = parseFloat(netTotalAmount || 0);
      const paid = parseFloat(paidAmount || 0);
      const remaining = Math.max(0, net - paid);
      let pStatus = 'unpaid';
      if (remaining === 0 && net > 0) pStatus = 'paid';
      else if (paid > 0 && remaining > 0) pStatus = 'partially_paid';

      const recorder = b.recorded_by || b.recorded_by_name || req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات';
      const recorderCode = b.recorded_by_code || b.created_by_employee_code || null;

      await db.query(`
        INSERT INTO public.outstock_supplier_invoices (
          id, invoice_number, supplier_id, invoice_date, due_date, subtotal_amount, discount_amount,
          tax_amount, payment_terms, net_total_amount, paid_amount, remaining_amount, payment_status, entry_mode,
          drive_file_id, drive_file_url, drive_file_name, invoice_file_data, branch_id, recorded_by, recorded_by_code, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
      `, [
        invId, String(invoiceNumber).trim(), supplierId, invoiceDate, dueDate,
        parseFloat(subtotalAmount || 0), parseFloat(discountAmount || 0),
        parseFloat(b.taxAmount || b.tax_amount || 0), b.paymentTerms || b.payment_terms || null,
        net, paid, remaining, pStatus, entryMode,
        driveFileId, driveFileUrl, savedFileName, fileBase64 || null, branchId, recorder, recorderCode, notes
      ]);

      if (Array.isArray(items) && items.length > 0) {
        for (const item of items) {
          const itmId = `sitm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          const medName = item.medicationName || item.medication_name || item.name || 'صنف دوائي';
          const qty = parseInt(item.quantity || 1, 10);
          const uPrice = parseFloat(item.unitPrice || item.unit_price || item.buy_price || 0);
          const disc = parseFloat(item.discountPercent || item.discount_percent || 0);
          const tot = parseFloat(item.totalPrice || item.total_price || (qty * uPrice).toFixed(2));
          const pub = item.publicPrice || item.public_price ? parseFloat(item.publicPrice || item.public_price) : null;

          await db.query(`
            INSERT INTO public.outstock_supplier_invoice_items (
              id, invoice_id, medication_name, quantity, unit_price, discount_percent, total_price,
              public_price, expiry_date, batch_number
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          `, [
            itmId, invId, medName, qty, uPrice, disc, tot, pub,
            item.expiryDate || item.expiry_date || null,
            item.batchNumber || item.batch_number || null
          ]);
        }
      }

      if (paid > 0) {
        const payId = `spay_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        await db.query(`
          INSERT INTO public.outstock_supplier_payments (
            id, supplier_id, invoice_id, payment_amount, payment_date, payment_method, paid_by, notes
          ) VALUES ($1, $2, $3, $4, $5, 'cash', $6, 'دفعة مقدمة مع الفاتورة')
        `, [payId, supplierId, invId, paid, invoiceDate, recorder]);
      }

      if (branchId) {
        const monthPeriod = invoiceDate.slice(0, 7);
        const wId = `bwith_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        await db.query(`
          INSERT INTO public.outstock_branch_withdrawals (
            id, branch_id, supplier_id, invoice_id, month_period, withdrawal_date, amount, recorded_by, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `, [wId, branchId, supplierId, invId, monthPeriod, invoiceDate, net, recorder, `فاتورة توريد #${invoiceNumber}`]);
      }

      // 🚀 المزامنة وتحديث الأسعار التلقائي بالكتالوج المركزي إذا ورد سعر بيع أعلى
      let priceSyncResult = { updatedCount: 0, updatedItems: [] };
      try {
        priceSyncResult = await syncMedicationPricesFromInvoice(db, {
          invoiceNumber,
          supplierName: supplier.name,
          items,
          recordedBy: recorder,
          broadcastOutstock
        });
      } catch (priceErr) {
        console.warn('⚠️ [Price Sync Error in Supplier Invoice]:', priceErr.message);
      }

      res.json({
        success: true,
        invoiceId: invId,
        driveFileUrl,
        priceUpdatedCount: priceSyncResult.updatedCount,
        priceUpdates: priceSyncResult.updatedItems,
        message: priceSyncResult.updatedCount > 0
          ? `تم تسجيل الفاتورة وتحديث وتعميم الأسعار الجديدة لـ ${priceSyncResult.updatedCount} صنف بالكتالوج بنجاح`
          : 'تم تسجيل وحفظ فاتورة المورد وأرشفة الملف بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تعديل فاتورة مورد مسجلة وتحديث أصنافها وبياناتها المالية
  app.put('/api/outstock/supplier-invoices/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' ||
        req.outstockUser.role === 'procurement_manager' ||
        req.outstockUser.permissions?.can_access_suppliers ||
        req.outstockUser.permissions?.can_access_supplier_invoices;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بتعديل فواتير الموردين' });
      }

      const invId = req.params.id;
      const b = req.body || {};
      const {
        invoiceNumber,
        invoiceDate,
        dueDate,
        paymentTerms,
        subtotalAmount,
        discountAmount,
        netTotalAmount,
        paidAmount,
        notes,
        items
      } = b;

      const existingInv = await db.query('SELECT * FROM public.outstock_supplier_invoices WHERE id = $1', [invId]);
      if (existingInv.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الفاتورة غير موجودة' });
      }

      const sub = subtotalAmount !== undefined ? parseFloat(subtotalAmount) : parseFloat(existingInv.rows[0].subtotal_amount || 0);
      const disc = discountAmount !== undefined ? parseFloat(discountAmount) : parseFloat(existingInv.rows[0].discount_amount || 0);
      const net = netTotalAmount !== undefined ? parseFloat(netTotalAmount) : Math.max(0, sub - disc);
      const paid = paidAmount !== undefined ? parseFloat(paidAmount) : parseFloat(existingInv.rows[0].paid_amount || 0);
      const rem = Math.max(0, net - paid);
      const payStatus = rem <= 0 ? 'paid' : (paid > 0 ? 'partially_paid' : 'unpaid');

      await db.query(`
        UPDATE public.outstock_supplier_invoices
        SET invoice_number = COALESCE($1, invoice_number),
            invoice_date = COALESCE($2, invoice_date),
            due_date = $3,
            payment_terms = COALESCE($4, payment_terms),
            subtotal_amount = $5,
            discount_amount = $6,
            net_total_amount = $7,
            paid_amount = $8,
            remaining_amount = $9,
            payment_status = $10,
            notes = COALESCE($11, notes),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $12
      `, [
        invoiceNumber ? String(invoiceNumber).trim() : null,
        invoiceDate || null,
        dueDate || null,
        paymentTerms || null,
        sub,
        disc,
        net,
        paid,
        rem,
        payStatus,
        notes !== undefined ? notes : null,
        invId
      ]);

      if (Array.isArray(items) && items.length > 0) {
        await db.query('DELETE FROM public.outstock_supplier_invoice_items WHERE invoice_id = $1', [invId]);
        for (const item of items) {
          const itmId = `sitm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          const medName = item.medicationName || item.medication_name || item.name || 'صنف دوائي';
          const qty = parseInt(item.quantity || 1, 10);
          const uPrice = parseFloat(item.unitPrice || item.unit_price || item.buy_price || 0);
          const itemDisc = parseFloat(item.discountPercent || item.discount_percent || 0);
          const tot = parseFloat(item.totalPrice || item.total_price || (qty * uPrice).toFixed(2));
          const pub = item.publicPrice || item.public_price ? parseFloat(item.publicPrice || item.public_price) : null;

          await db.query(`
            INSERT INTO public.outstock_supplier_invoice_items (
              id, invoice_id, medication_name, quantity, unit_price, discount_percent, total_price,
              public_price, expiry_date, batch_number
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          `, [
            itmId, invId, medName, qty, uPrice, itemDisc, tot, pub,
            item.expiryDate || item.expiry_date || null,
            item.batchNumber || item.batch_number || null
          ]);
        }
      }

      // 🚀 المزامنة وتحديث الأسعار التلقائي بالكتالوج المركزي عند تعديل الفاتورة
      let priceSyncResult = { updatedCount: 0, updatedItems: [] };
      try {
        const suppRes = await db.query('SELECT name FROM public.outstock_suppliers WHERE id = $1', [existingInv.rows[0].supplier_id]);
        const suppName = suppRes.rows[0]?.name || 'المورد';
        priceSyncResult = await syncMedicationPricesFromInvoice(db, {
          invoiceNumber: invoiceNumber ? String(invoiceNumber).trim() : existingInv.rows[0].invoice_number,
          supplierName: suppName,
          items,
          recordedBy: req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات',
          broadcastOutstock
        });
      } catch (priceErr) {
        console.warn('⚠️ [Price Sync Error in Update Invoice]:', priceErr.message);
      }

      res.json({
        success: true,
        priceUpdatedCount: priceSyncResult.updatedCount,
        priceUpdates: priceSyncResult.updatedItems,
        message: priceSyncResult.updatedCount > 0
          ? `تم تحديث بيانات الفاتورة وتعميم الأسعار الجديدة لـ ${priceSyncResult.updatedCount} صنف بنجاح`
          : 'تم تحديث بيانات الفاتورة وبنودها بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/supplier-invoices/upload-drive', authMiddleware, async (req, res) => {
    try {
      const { supplierId, fileName, mimeType, fileBase64 } = req.body || {};
      if (!supplierId || !fileBase64) {
        return res.status(400).json({ success: false, error: 'المورد ومحتوى الملف مطلوبان' });
      }

      const suppRes = await db.query('SELECT * FROM public.outstock_suppliers WHERE id = $1', [supplierId]);
      if (suppRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المورد غير موجود' });
      }
      const supplier = suppRes.rows[0];

      let driveFolderId = supplier.google_drive_folder_id;
      if (!driveFolderId) {
        const folderName = `[${supplier.supplier_code}] ${supplier.name}`;
        const folderRes = await callGoogleDriveWebhook('create_or_get_supplier_folder', { folderName });
        if (folderRes && folderRes.success) {
          driveFolderId = folderRes.folderId;
          await db.query('UPDATE public.outstock_suppliers SET google_drive_folder_id = $1, google_drive_folder_url = $2 WHERE id = $3', [driveFolderId, folderRes.folderUrl, supplierId]);
        }
      }

      if (!driveFolderId) {
        return res.status(500).json({ success: false, error: 'تعذر إنشاء مجلد المورد في Google Drive' });
      }

      const uploadRes = await callGoogleDriveWebhook('upload_file', {
        folderId: driveFolderId,
        fileName: fileName || `File_${Date.now()}`,
        mimeType: mimeType || 'application/pdf',
        base64Data: fileBase64
      });

      if (!uploadRes.success) {
        return res.status(500).json({ success: false, error: uploadRes.error || 'فشل رفع الملف إلى Google Drive' });
      }

      res.json({
        success: true,
        fileId: uploadRes.fileId,
        fileUrl: uploadRes.fileUrl || uploadRes.webViewLink,
        message: 'تم رفع الملف وحفظه بمجلد المورد بنجاح'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 10.8 مسحوبات الفروع
  // ───────────────────────────────────────────────────────────────────────────
  app.get('/api/outstock/branch-withdrawals', authMiddleware, async (req, res) => {
    try {
      const { monthPeriod = new Date().toISOString().slice(0, 7), branchId } = req.query;

      let query = `
        SELECT w.*, b.name as branch_name, s.name as supplier_name, s.supplier_code, i.invoice_number
        FROM public.outstock_branch_withdrawals w
        LEFT JOIN public.outstock_branches b ON w.branch_id = b.id
        LEFT JOIN public.outstock_suppliers s ON w.supplier_id = s.id
        LEFT JOIN public.outstock_supplier_invoices i ON w.invoice_id = i.id
        WHERE w.month_period = $1
      `;
      const params = [monthPeriod];

      if (branchId) {
        params.push(branchId);
        query += ` AND w.branch_id = $${params.length}`;
      }

      query += ' ORDER BY w.withdrawal_date DESC, w.created_at DESC';
      const result = await db.query(query, params);

      const summaryRes = await db.query(`
        SELECT w.branch_id, b.name as branch_name,
               COALESCE(SUM(w.amount), 0) as total_amount,
               COALESCE(SUM(w.amount), 0) as total_cost,
               COALESCE(SUM(COALESCE(w.items_count, 1)), 0) as items_count,
               COUNT(w.id) as withdrawals_count,
               MAX(w.withdrawal_date) as last_withdrawal_date
        FROM public.outstock_branch_withdrawals w
        LEFT JOIN public.outstock_branches b ON w.branch_id = b.id
        WHERE w.month_period = $1
        GROUP BY w.branch_id, b.name
      `, [monthPeriod]);

      res.json({
        success: true,
        monthPeriod,
        withdrawals: result.rows,
        extraWithdrawals: result.rows,
        branchesSummary: summaryRes.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/branch-withdrawals', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const branchId = req.body.branchId || req.body.branch_id;
      const amount = req.body.amount;
      const itemsCount = parseInt(req.body.itemsCount || req.body.items_count || 1);
      const withdrawalDate = req.body.withdrawalDate || req.body.withdrawal_date;
      const supplierId = req.body.supplierId || req.body.supplier_id || null;
      const invoiceId = req.body.invoiceId || req.body.invoice_id || null;
      const notes = req.body.notes || '';
      const numAmount = parseFloat(amount || 0);

      if (!branchId || numAmount <= 0) {
        return res.status(400).json({ success: false, error: 'الفرع والمبلغ أكبر من صفر حقول إلزامية' });
      }

      const wDate = withdrawalDate || new Date().toISOString().slice(0, 10);
      const monthPeriod = wDate.slice(0, 7);
      const wId = `bwith_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const recorder = req.outstockUser.fullName || req.outstockUser.username || 'مسؤول المشتريات';

      await db.query(`
        INSERT INTO public.outstock_branch_withdrawals (
          id, branch_id, supplier_id, invoice_id, month_period, withdrawal_date, amount, items_count, recorded_by, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [wId, branchId, supplierId, invoiceId, monthPeriod, wDate, numAmount, itemsCount, recorder, notes]);

      res.json({ success: true, message: 'تم تسجيل مسحوبات الفرع بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/branch-withdrawals/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const { id } = req.params;
      const branchId = req.body.branchId || req.body.branch_id;
      const amount = req.body.amount;
      const itemsCount = parseInt(req.body.itemsCount || req.body.items_count || 1);
      const withdrawalDate = req.body.withdrawalDate || req.body.withdrawal_date;
      const supplierId = req.body.supplierId || req.body.supplier_id || null;
      const notes = req.body.notes || '';
      const numAmount = parseFloat(amount || 0);

      if (!branchId || numAmount <= 0) {
        return res.status(400).json({ success: false, error: 'الفرع والمبلغ أكبر من صفر حقول إلزامية' });
      }

      const wDate = withdrawalDate || new Date().toISOString().slice(0, 10);
      const monthPeriod = wDate.slice(0, 7);

      const updateRes = await db.query(`
        UPDATE public.outstock_branch_withdrawals
        SET branch_id = $1,
            supplier_id = $2,
            month_period = $3,
            withdrawal_date = $4,
            amount = $5,
            items_count = $6,
            notes = $7,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $8
      `, [branchId, supplierId, monthPeriod, wDate, numAmount, itemsCount, notes, id]);

      if (updateRes.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'سجل المسحوب غير موجود' });
      }

      res.json({ success: true, message: 'تم تحديث مسحوب الفرع بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/outstock/branch-withdrawals/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser.role === 'owner' || req.outstockUser.role === 'procurement_manager' || req.outstockUser.permissions?.can_access_suppliers;
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }

      const { id } = req.params;
      const delRes = await db.query('DELETE FROM public.outstock_branch_withdrawals WHERE id = $1', [id]);
      if (delRes.rowCount === 0) {
        return res.status(404).json({ success: false, error: 'سجل المسحوب غير موجود' });
      }

      res.json({ success: true, message: 'تم حذف مسحوب الفرع بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 12. محرك مقارنة خصومات الموردين المستخرج من الفواتير (Discounts Comparison Engine) ──
  app.get('/api/outstock/suppliers/discounts-comparison', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'procurement_officer' ||
        req.outstockUser?.username === 'admin-stock' ||
        Boolean(req.outstockUser?.permissions?.can_access_suppliers) ||
        Boolean(req.outstockUser?.permissions?.can_view_orders);
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بالوصول لمقارنة الخصومات' });
      }

      const limitRaw = parseInt(req.query.limit, 10);
      const limit = isNaN(limitRaw) || limitRaw <= 0 ? 25 : Math.min(limitRaw, 500);
      const search = req.query.search ? String(req.query.search).trim() : '';

      // 1. استعلام أعلى الأصناف طلباً ومسحوباً من واقع فواتير الموردين
      let topItemsSql = `
        SELECT 
          TRIM(itm.medication_name) as medication_name,
          MAX(COALESCE(itm.public_price, itm.unit_price * 1.25)) as public_price,
          SUM(itm.quantity) as total_quantity_invoiced,
          COUNT(DISTINCT i.id) as invoices_count,
          COUNT(DISTINCT s.id) as suppliers_count,
          MAX(i.invoice_date) as last_purchased_date
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices i ON itm.invoice_id = i.id
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        WHERE 1=1
      `;
      const topItemsParams = [];

      if (search) {
        topItemsParams.push(`%${search}%`);
        topItemsSql += ` AND (itm.medication_name ILIKE $${topItemsParams.length} OR s.name ILIKE $${topItemsParams.length})`;
      }

      topItemsSql += `
        GROUP BY TRIM(itm.medication_name)
        ORDER BY total_quantity_invoiced DESC, invoices_count DESC
        LIMIT ${limit}
      `;

      const topItemsRes = await db.query(topItemsSql, topItemsParams);
      const topMedNames = topItemsRes.rows.map(r => r.medication_name);

      if (topMedNames.length === 0) {
        return res.json({
          success: true,
          limit,
          kpis: {
            topDiscountSupplier: null,
            maxRecordedDiscount: null,
            marketAverageDiscount: 0,
            potentialMonthlySavings: 0,
            totalItemsCompared: 0
          },
          itemsComparison: []
        });
      }

      // 2. جلب تفاصيل خصم كل مورد لكل صنف من الأصناف المختارة
      const breakdownRes = await db.query(`
        SELECT 
          TRIM(itm.medication_name) as medication_name,
          s.id as supplier_id,
          s.name as supplier_name,
          s.supplier_code,
          AVG(itm.discount_percent) as avg_discount,
          MAX(itm.discount_percent) as max_discount,
          MIN(itm.unit_price) as min_buy_price,
          AVG(itm.unit_price) as avg_buy_price,
          SUM(itm.quantity) as supplier_quantity,
          MAX(i.invoice_date) as last_invoice_date
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices i ON itm.invoice_id = i.id
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        WHERE TRIM(itm.medication_name) = ANY($1)
        GROUP BY TRIM(itm.medication_name), s.id, s.name, s.supplier_code
        ORDER BY TRIM(itm.medication_name), max_discount DESC
      `, [topMedNames]);

      // 3. جلب عروض i'SUPPLY المزامنة محلياً لهذه الأصناف إن وجدت
      const isupplyRes = await db.query(`
        SELECT * FROM public.outstock_isupply_market_feeds
        WHERE TRIM(medication_name) = ANY($1)
      `, [topMedNames]);
      const isupplyMap = new Map();
      isupplyRes.rows.forEach(feed => {
        isupplyMap.set(feed.medication_name.trim().toLowerCase(), feed);
      });

      // خريطة لتجميع الموردين لكل صنف
      const breakdownMap = new Map();
      breakdownRes.rows.forEach(row => {
        const key = row.medication_name;
        if (!breakdownMap.has(key)) breakdownMap.set(key, []);
        breakdownMap.get(key).push({
          supplier_id: row.supplier_id,
          supplier_name: row.supplier_name,
          supplier_code: row.supplier_code,
          avg_discount: parseFloat(Number(row.avg_discount || 0).toFixed(2)),
          max_discount: parseFloat(Number(row.max_discount || 0).toFixed(2)),
          min_buy_price: parseFloat(Number(row.min_buy_price || 0).toFixed(2)),
          avg_buy_price: parseFloat(Number(row.avg_buy_price || 0).toFixed(2)),
          quantity: parseInt(row.supplier_quantity || 0, 10),
          last_invoice_date: row.last_invoice_date
        });
      });

      // إحصائيات الموردين لحساب ملك الخصومات (Market Champion)
      const supplierWinsCount = {};
      const supplierDiscountsAccum = {};
      let totalPotentialSavings = 0;

      const itemsComparison = topItemsRes.rows.map((item, idx) => {
        const suppliersList = breakdownMap.get(item.medication_name) || [];
        // فرز الموردين تنازلياً حسب أعلى نسبة خصم
        suppliersList.sort((a, b) => b.max_discount - a.max_discount);

        const bestSupplier = suppliersList.length > 0 ? suppliersList[0] : null;
        const worstSupplier = suppliersList.length > 1 ? suppliersList[suppliersList.length - 1] : bestSupplier;

        if (bestSupplier) {
          const sName = bestSupplier.supplier_name;
          supplierWinsCount[sName] = (supplierWinsCount[sName] || 0) + 1;
        }

        suppliersList.forEach(s => {
          if (!supplierDiscountsAccum[s.supplier_name]) {
            supplierDiscountsAccum[s.supplier_name] = { totalDisc: 0, count: 0 };
          }
          supplierDiscountsAccum[s.supplier_name].totalDisc += s.max_discount;
          supplierDiscountsAccum[s.supplier_name].count += 1;
        });

        // فارق الوفر بالعلبة الواحدة بين أفضل مورد وأسوأ مورد (أو متوسط باقي الموردين)
        let savingsPerPack = 0;
        if (bestSupplier && worstSupplier && worstSupplier !== bestSupplier) {
          savingsPerPack = Math.max(0, worstSupplier.avg_buy_price - bestSupplier.min_buy_price);
        } else if (bestSupplier) {
          savingsPerPack = parseFloat((Number(item.public_price || 0) * (bestSupplier.max_discount / 100) * 0.1).toFixed(2));
        }

        const totalItemQty = parseInt(item.total_quantity_invoiced || 1, 10);
        totalPotentialSavings += savingsPerPack * totalItemQty;

        // مطابقة مع سوق i'SUPPLY
        const isupplyFeed = isupplyMap.get(item.medication_name.toLowerCase()) || null;
        let isupplyComp = null;
        if (isupplyFeed) {
          const liveDisc = Number(isupplyFeed.best_discount_percent || 0);
          const currentBestDisc = bestSupplier ? bestSupplier.max_discount : 0;
          isupplyComp = {
            distributor_name: isupplyFeed.best_distributor_name,
            discount_percent: liveDisc,
            buy_price: Number(isupplyFeed.best_buy_price || 0),
            stock_status: isupplyFeed.stock_status,
            quota_limit: isupplyFeed.quota_limit,
            bonus_info: isupplyFeed.bonus_info,
            is_better_than_invoices: liveDisc > currentBestDisc,
            diff_percent: parseFloat((liveDisc - currentBestDisc).toFixed(2))
          };
        }

        return {
          rank: idx + 1,
          medication_name: item.medication_name,
          public_price: parseFloat(Number(item.public_price || 0).toFixed(2)),
          total_quantity_invoiced: totalItemQty,
          invoices_count: parseInt(item.invoices_count || 1, 10),
          suppliers_count: parseInt(item.suppliers_count || suppliersList.length, 10),
          last_purchased_date: item.last_purchased_date,
          best_supplier: bestSupplier,
          worst_supplier: worstSupplier,
          savings_per_pack: parseFloat(savingsPerPack.toFixed(2)),
          suppliers_breakdown: suppliersList,
          isupply_market_comparison: isupplyComp
        };
      });

      // 4. استخراج أعلى خصم مسجل في قاعدة البيانات بالكامل
      const maxDiscQuery = await db.query(`
        SELECT 
          itm.medication_name,
          itm.discount_percent,
          s.name as supplier_name,
          i.invoice_date
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices i ON itm.invoice_id = i.id
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        ORDER BY itm.discount_percent DESC
        LIMIT 1
      `);
      const maxRecorded = maxDiscQuery.rows.length > 0 ? {
        medication_name: maxDiscQuery.rows[0].medication_name,
        discount_percent: parseFloat(Number(maxDiscQuery.rows[0].discount_percent || 0).toFixed(2)),
        supplier_name: maxDiscQuery.rows[0].supplier_name,
        invoice_date: maxDiscQuery.rows[0].invoice_date
      } : null;

      // 5. حساب المورد الأكثر تصدراً وتنافسية (Top Discount Champion)
      let championSupplier = null;
      let maxWins = -1;
      for (const [suppName, wins] of Object.entries(supplierWinsCount)) {
        if (wins > maxWins) {
          maxWins = wins;
          const accum = supplierDiscountsAccum[suppName];
          const avgD = accum && accum.count > 0 ? (accum.totalDisc / accum.count).toFixed(1) : 0;
          championSupplier = {
            name: suppName,
            winsCount: wins,
            avgDiscount: parseFloat(avgD),
            totalComparedItems: topMedNames.length
          };
        }
      }

      // متوسط الخصم العام
      const overallAvgQuery = await db.query(`
        SELECT AVG(discount_percent) as market_avg FROM public.outstock_supplier_invoice_items
      `);
      const marketAvgDiscount = overallAvgQuery.rows.length > 0
        ? parseFloat(Number(overallAvgQuery.rows[0].market_avg || 0).toFixed(1))
        : 0;

      res.json({
        success: true,
        limit,
        totalItemsCompared: itemsComparison.length,
        kpis: {
          topDiscountSupplier: championSupplier,
          maxRecordedDiscount: maxRecorded,
          marketAverageDiscount: marketAvgDiscount,
          potentialMonthlySavings: parseFloat(totalPotentialSavings.toFixed(2))
        },
        itemsComparison
      });
    } catch (err) {
      console.error('Error in discounts comparison:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 13. بوابة الصيدلية المستقلة لمنصة i'SUPPLY (Session Bridge / Headless Gateway) ──
  app.get('/api/outstock/isupply/status', authMiddleware, async (req, res) => {
    try {
      const cfgRes = await db.query('SELECT * FROM public.outstock_isupply_config WHERE id = $1', ['default']);
      const countRes = await db.query('SELECT COUNT(*) as total FROM public.outstock_isupply_market_feeds');
      const totalFeeds = parseInt(countRes.rows[0]?.total || 0, 10);

      const cfg = cfgRes.rows[0] || {
        pharmacy_name: '',
        pharmacy_code: '',
        account_phone: '',
        is_connected: false,
        auto_sync_enabled: true,
        last_sync_at: null,
        last_sync_status: 'idle',
        last_sync_message: ''
      };

      res.json({
        success: true,
        config: {
          ...cfg,
          auth_token_masked: cfg.auth_token ? '••••••••••••' : null
        },
        totalFeeds
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/isupply/config', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.username === 'admin-stock';
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'صلاحية الإعدادات للمالك ومدير المشتريات فقط' });
      }

      const { pharmacyName, pharmacyCode, accountPhone, authToken, autoSyncEnabled } = req.body || {};

      await db.query(`
        INSERT INTO public.outstock_isupply_config (
          id, pharmacy_name, pharmacy_code, account_phone, auth_token, auto_sync_enabled, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
        ON CONFLICT (id) DO UPDATE SET
          pharmacy_name = COALESCE(EXCLUDED.pharmacy_name, outstock_isupply_config.pharmacy_name),
          pharmacy_code = COALESCE(EXCLUDED.pharmacy_code, outstock_isupply_config.pharmacy_code),
          account_phone = COALESCE(EXCLUDED.account_phone, outstock_isupply_config.account_phone),
          auth_token = CASE WHEN EXCLUDED.auth_token IS NOT NULL AND EXCLUDED.auth_token <> '' THEN EXCLUDED.auth_token ELSE outstock_isupply_config.auth_token END,
          auto_sync_enabled = COALESCE(EXCLUDED.auto_sync_enabled, outstock_isupply_config.auto_sync_enabled),
          updated_at = CURRENT_TIMESTAMP
      `, [
        'default',
        pharmacyName || null,
        pharmacyCode || null,
        accountPhone || null,
        authToken || null,
        autoSyncEnabled !== undefined ? autoSyncEnabled : true
      ]);

      res.json({ success: true, message: 'تم حفظ إعدادات بوابة iSupply بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // فحص واعتماد الجلسة مع i'SUPPLY (بدون محاكاة وهمية - التحقق الحقيقي من وجود مفتاح الربط أو تنبيه المستخدم)
  app.post('/api/outstock/isupply/test-session', authMiddleware, async (req, res) => {
    try {
      const { accountPhone, authToken } = req.body || {};
      const cfgRes = await db.query('SELECT * FROM public.outstock_isupply_config WHERE id = $1', ['default']);
      const phone = accountPhone || cfgRes.rows[0]?.account_phone;
      const token = authToken || cfgRes.rows[0]?.auth_token;

      if (!phone || !token || String(token).trim().length < 8) {
        await db.query(`
          UPDATE public.outstock_isupply_config
          SET is_connected = false, last_sync_status = 'not_configured',
              last_sync_message = 'الربط المباشر مع API منصة iSupply يتطلب رقم الحساب ورمز API/Token فعلي من iSupply؛ يمكنك استخدام المزامنة من فواتير الموردين المسجلة بالنظام.',
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 'default'
        `);
        return res.status(400).json({
          success: false,
          isConnected: false,
          requiresCredentials: true,
          error: 'يتطلب الربط المباشر مع منصة iSupply إدخال رقم الهاتف المسجل ورمز API Token الفعلي. سيتم الاعتماد على فواتير الموردين الحقيقية فقط في المزامنة.'
        });
      }

      // في غياب بوابة API خارجية مفعلة في المتغيرات البيئية، نسجل حالة التحقق الصادقة دون تزييف مصافحة
      const apiEndpoint = process.env.ISUPPLY_API_URL || '';
      if (!apiEndpoint) {
        await db.query(`
          UPDATE public.outstock_isupply_config
          SET is_connected = false, last_sync_status = 'pending_gateway',
              last_sync_message = 'تم حفظ بيانات الحساب، لكن بوابة ISUPPLY_API_URL الخارجية غير مفعلة على الخادم حالياً (يتم التجميع من فواتير الموردين الحقيقية فقط).',
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 'default'
        `);
        return res.json({
          success: true,
          isConnected: false,
          mode: 'supplier_invoices_only',
          message: 'تم التحقق من البيانات المحفوظة. تنبيه: بوابة iSupply API الخارجية غير مفعلة على الخادم؛ ستعتمد المزامنة على أسعار وخصومات فواتير الموردين الحقيقية فقط.',
          accountPhone: phone
        });
      }

      const probe = await fetch(apiEndpoint, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${String(token).trim()}` },
        signal: AbortSignal.timeout(5000)
      }).catch(() => null);

      const isUp = Boolean(probe && probe.ok);
      await db.query(`
        UPDATE public.outstock_isupply_config
        SET is_connected = $1, last_sync_status = $2,
            last_sync_message = $3,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 'default'
      `, [isUp, isUp ? 'connected' : 'unreachable', isUp ? 'تم الاتصال ببوابة iSupply الخارجية بنجاح' : 'تعذر الوصول لبوابة iSupply الخارجية']);

      res.json({
        success: isUp,
        isConnected: isUp,
        message: isUp ? 'تم الاتصال ببوابة iSupply الخارجية بنجاح 🟢' : 'تعذر الوصول لبوابة iSupply الخارجية',
        accountPhone: phone
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // مزامنة عروض وأسعار الموزعين الحقيقية فقط من فواتير الموردين المسجلة بقاعدة البيانات (إلغاء البيانات التجريبية)
  app.post('/api/outstock/isupply/sync-now', authMiddleware, async (req, res) => {
    try {
      const startTime = Date.now();

      // تنظيف أي بيانات تجريبية سابقة مولدة اصطناعياً (prefix = isf_ أو بدون بيانات فواتير حقيقية)
      await db.query(`DELETE FROM public.outstock_isupply_market_feeds WHERE id LIKE 'isf\\_%' ESCAPE '\\'`);

      // استخراج العروض الحقيقية من بنود فواتير الموردين المسجلة فعلياً + بيانات الكتالوج
      const realOffersRes = await db.query(`
        SELECT
          LOWER(TRIM(itm.medication_name)) as med_key,
          MAX(TRIM(itm.medication_name)) as medication_name,
          s.id as supplier_id,
          s.name as supplier_name,
          MAX(itm.discount_percent) as best_discount_percent,
          MIN(NULLIF(itm.unit_price, 0)) as best_buy_price,
          MAX(COALESCE(itm.public_price, m.public_price, 0)) as public_price,
          MAX(COALESCE(m.trade_name_ar, '')) as trade_name_ar,
          MAX(COALESCE(m.trade_name_en, '')) as trade_name_en,
          MAX(COALESCE(m.gtin_barcode, m.barcode, '')) as barcode,
          MAX(COALESCE(m.pack_size, 1)) as pack_size,
          MAX(i.invoice_date) as last_invoice_date
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices i ON itm.invoice_id = i.id
        JOIN public.outstock_suppliers s ON i.supplier_id = s.id
        LEFT JOIN public.outstock_medications m
          ON LOWER(TRIM(itm.medication_name)) = LOWER(TRIM(COALESCE(m.trade_name_en, '')))
          OR LOWER(TRIM(itm.medication_name)) = LOWER(TRIM(COALESCE(m.trade_name_ar, '')))
        WHERE TRIM(itm.medication_name) <> ''
        GROUP BY LOWER(TRIM(itm.medication_name)), s.id, s.name
        ORDER BY med_key ASC, best_discount_percent DESC
      `);

      // تجميع العروض الحقيقية حسب الصنف
      const byMed = new Map();
      (realOffersRes.rows || []).forEach(r => {
        if (!byMed.has(r.med_key)) byMed.set(r.med_key, []);
        byMed.get(r.med_key).push(r);
      });

      let syncedCount = 0;
      for (const [medKey, offers] of byMed.entries()) {
        offers.sort((a, b) => parseFloat(b.best_discount_percent || 0) - parseFloat(a.best_discount_percent || 0));
        const best = offers[0];
        const pubPrice = parseFloat(best.public_price || 0);
        const itemDists = offers.map(o => ({
          name: o.supplier_name,
          warehouse: 'فواتير الموردين المسجلة',
          discount: parseFloat(Number(o.best_discount_percent || 0).toFixed(2)),
          cash_discount: parseFloat(Number(o.best_discount_percent || 0).toFixed(2)),
          buy_price: parseFloat(Number(o.best_buy_price || 0).toFixed(2)),
          stock: 'in_stock',
          quota: null,
          bonus: null,
          lastInvoiceDate: o.last_invoice_date
        }));

        const feedId = `real_inv_${crypto.createHash('md5').update(medKey).digest('hex').slice(0, 20)}`;
        await db.query(`
          INSERT INTO public.outstock_isupply_market_feeds (
            id, medication_name, trade_name_ar, trade_name_en, barcode, public_price,
            best_distributor_name, warehouse_name, best_discount_percent, best_buy_price,
            distributors_data, stock_status, quota_limit, bonus_info, pack_size, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'in_stock', NULL, NULL, $12, CURRENT_TIMESTAMP)
          ON CONFLICT (id) DO UPDATE SET
            medication_name = EXCLUDED.medication_name,
            trade_name_ar = EXCLUDED.trade_name_ar,
            trade_name_en = EXCLUDED.trade_name_en,
            barcode = EXCLUDED.barcode,
            public_price = EXCLUDED.public_price,
            best_distributor_name = EXCLUDED.best_distributor_name,
            warehouse_name = EXCLUDED.warehouse_name,
            best_discount_percent = EXCLUDED.best_discount_percent,
            best_buy_price = EXCLUDED.best_buy_price,
            distributors_data = EXCLUDED.distributors_data,
            pack_size = EXCLUDED.pack_size,
            updated_at = CURRENT_TIMESTAMP
        `, [
          feedId,
          best.medication_name,
          best.trade_name_ar || '',
          best.trade_name_en || '',
          best.barcode || '',
          pubPrice,
          best.supplier_name,
          'فواتير الموردين الحقيقية',
          parseFloat(Number(best.best_discount_percent || 0).toFixed(2)),
          parseFloat(Number(best.best_buy_price || 0).toFixed(2)),
          JSON.stringify(itemDists),
          Number(best.pack_size) || 1
        ]);
        syncedCount++;
      }

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const syncMsg = syncedCount > 0
        ? `تمت مزامنة عروض ${syncedCount} صنف من واقع فواتير الموردين الحقيقية خلال ${elapsed} ثانية`
        : 'لا توجد عروض مسجلة في فواتير الموردين حتى الآن (تم إزالة العروض الوهمية التجريبية)';

      await db.query(`
        UPDATE public.outstock_isupply_config
        SET last_sync_at = CURRENT_TIMESTAMP,
            last_sync_status = $1,
            last_sync_message = $2,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 'default'
      `, [syncedCount > 0 ? 'success' : 'empty_real_data', syncMsg]);

      res.json({
        success: true,
        itemsSynced: syncedCount,
        elapsedSeconds: elapsed,
        message: syncMsg
      });
    } catch (err) {
      console.error('Error syncing iSupply real supplier feeds:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/isupply/feeds', authMiddleware, async (req, res) => {
    try {
      const search = req.query.search ? String(req.query.search).trim() : '';
      const warehouse = req.query.warehouse ? String(req.query.warehouse).trim() : '';
      const stockStatus = req.query.stockStatus ? String(req.query.stockStatus).trim() : '';
      const minDiscount = parseFloat(req.query.minDiscount || 0);

      let query = 'SELECT * FROM public.outstock_isupply_market_feeds WHERE 1=1';
      const params = [];

      if (search) {
        params.push(`%${search}%`);
        query += ` AND (
          medication_name ILIKE $${params.length}
          OR COALESCE(trade_name_ar, '') ILIKE $${params.length}
          OR COALESCE(trade_name_en, '') ILIKE $${params.length}
          OR COALESCE(barcode, '') ILIKE $${params.length}
          OR COALESCE(best_distributor_name, '') ILIKE $${params.length}
          OR COALESCE(warehouse_name, '') ILIKE $${params.length}
        )`;
      }

      if (warehouse && warehouse !== 'all') {
        params.push(`%${warehouse}%`);
        query += ` AND (
          best_distributor_name ILIKE $${params.length}
          OR COALESCE(warehouse_name, '') ILIKE $${params.length}
          OR distributors_data::text ILIKE $${params.length}
        )`;
      }

      if (stockStatus && stockStatus !== 'all') {
        if (stockStatus === 'in_stock') {
          query += " AND stock_status = 'in_stock'";
        } else if (stockStatus === 'bonus_available') {
          query += " AND bonus_info IS NOT NULL AND bonus_info <> ''";
        }
      }

      if (minDiscount > 0) {
        params.push(minDiscount);
        query += ` AND best_discount_percent >= $${params.length}`;
      }

      query += ' ORDER BY best_discount_percent DESC, medication_name ASC LIMIT 500';
      const result = await db.query(query, params);
      res.json({ success: true, feeds: result.rows, total: result.rows.length });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/isupply/clear', authMiddleware, async (req, res) => {
    try {
      await db.query(`
        UPDATE public.outstock_isupply_config
        SET is_connected = false, last_sync_status = 'disconnected',
            last_sync_message = 'تم قطع الاتصال وإعادة الضبط',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 'default'
      `);
      res.json({ success: true, message: 'تم إعادة ضبط جلسة iSupply' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 23. استلام الطلبيات من الموردين (Order Receipts Management Portal) ──
  app.post('/api/outstock/order-receipts', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'procurement_officer' ||
        req.outstockUser?.username === 'admin-stock' ||
        Boolean(req.outstockUser?.permissions?.can_access_suppliers);
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح باستلام طلبيات الموردين' });
      }

      const {
        supplierId,
        invoiceNumber,
        receiptDate,
        receivingEmployeeCode,
        receivingEmployeeName,
        notes,
        items
      } = req.body || {};

      if (!supplierId || !invoiceNumber || !receivingEmployeeCode) {
        return res.status(400).json({ success: false, error: 'المورد ورقم الفاتورة وكود الموظف المستلم حقول إلزامية' });
      }

      const validItems = Array.isArray(items) ? items.filter(it => it.medication_name && String(it.medication_name).trim()) : [];
      if (validItems.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال صنف واحد على الأقل في الطلبية' });
      }

      const receiptId = `rec_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      let totalQty = 0;
      validItems.forEach(it => {
        totalQty += parseInt(it.quantity_received || it.quantity || 1, 10);
      });

      // 1) حفظ سجل ترويسة الطلبية
      await db.query(`
        INSERT INTO public.outstock_order_receipts (
          id, supplier_id, invoice_number, receipt_date,
          receiving_employee_code, receiving_employee_name,
          items_count, total_quantity, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [
        receiptId,
        supplierId,
        String(invoiceNumber).trim(),
        receiptDate || new Date().toISOString().slice(0, 10),
        String(receivingEmployeeCode).trim(),
        String(receivingEmployeeName || 'الموظف المستلم').trim(),
        validItems.length,
        totalQty,
        notes || null
      ]);

      // 2) حفظ بنود الطلبية المستلمة
      for (const it of validItems) {
        const itemId = `reci_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        await db.query(`
          INSERT INTO public.outstock_order_receipt_items (
            id, order_receipt_id, medication_id, medication_name, trade_name_en,
            barcode, unit_name, quantity_received, public_price, batch_number, expiry_date, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        `, [
          itemId,
          receiptId,
          it.medication_id || it.id || null,
          String(it.medication_name).trim(),
          it.trade_name_en || null,
          it.barcode || it.gtin_barcode || null,
          it.unit_name || 'علبة',
          parseInt(it.quantity_received || it.quantity || 1, 10),
          it.public_price ? parseFloat(it.public_price) : null,
          it.batch_number || null,
          it.expiry_date || null,
          it.notes || null
        ]);
      }

      res.json({
        success: true,
        message: 'تم تسجيل استلام الطلبية بنجاح',
        receiptId
      });
    } catch (err) {
      console.error('Error saving order receipt:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ملخص بطاقات الموردين لاستلام الطلبيات
  app.get('/api/outstock/order-receipts/supplier-summary', authMiddleware, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT s.id as supplier_id,
               s.name as supplier_name,
               s.supplier_code,
               s.phone as supplier_phone,
               COUNT(DISTINCT r.id) as total_receipts_count,
               COALESCE(SUM(r.items_count), 0) as total_items_count,
               COALESCE(SUM(r.total_quantity), 0) as total_quantity_received,
               MAX(r.receipt_date) as last_receipt_date
        FROM public.outstock_suppliers s
        LEFT JOIN public.outstock_order_receipts r ON s.id = r.supplier_id
        WHERE s.is_active = true
        GROUP BY s.id, s.name, s.supplier_code, s.phone
        ORDER BY total_receipts_count DESC, s.name ASC
      `);
      res.json({ success: true, summaries: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // سجل الطلبيات المستلمة مع البحث متعدد الحقول
  app.get('/api/outstock/order-receipts', authMiddleware, async (req, res) => {
    try {
      const {
        supplierId,
        search,
        medicationName,
        barcode,
        invoiceNumber,
        employeeCode,
        dateFrom,
        dateTo,
        limit = 100
      } = req.query;

      let query = `
        SELECT r.*,
               s.name as supplier_name,
               s.supplier_code,
               COALESCE(
                 json_agg(
                   json_build_object(
                     'id', itm.id,
                     'medication_name', itm.medication_name,
                     'trade_name_en', itm.trade_name_en,
                     'barcode', itm.barcode,
                     'unit_name', itm.unit_name,
                     'quantity_received', itm.quantity_received,
                     'public_price', itm.public_price,
                     'batch_number', itm.batch_number,
                     'expiry_date', itm.expiry_date
                   )
                 ) FILTER (WHERE itm.id IS NOT NULL), '[]'::json
               ) as items
        FROM public.outstock_order_receipts r
        JOIN public.outstock_suppliers s ON r.supplier_id = s.id
        LEFT JOIN public.outstock_order_receipt_items itm ON r.id = itm.order_receipt_id
        WHERE 1=1
      `;
      const params = [];

      if (supplierId && supplierId !== 'all') {
        params.push(supplierId);
        query += ` AND r.supplier_id = $${params.length}`;
      }

      if (dateFrom) {
        params.push(dateFrom);
        query += ` AND r.receipt_date >= $${params.length}`;
      }

      if (dateTo) {
        params.push(dateTo);
        query += ` AND r.receipt_date <= $${params.length}`;
      }

      if (invoiceNumber && String(invoiceNumber).trim()) {
        params.push(`%${String(invoiceNumber).trim()}%`);
        query += ` AND r.invoice_number ILIKE $${params.length}`;
      }

      if (employeeCode && String(employeeCode).trim()) {
        params.push(`%${String(employeeCode).trim()}%`);
        query += ` AND (r.receiving_employee_code ILIKE $${params.length} OR r.receiving_employee_name ILIKE $${params.length})`;
      }

      if (barcode && String(barcode).trim()) {
        params.push(`%${String(barcode).trim()}%`);
        query += ` AND EXISTS (
          SELECT 1 FROM public.outstock_order_receipt_items itm2 
          WHERE itm2.order_receipt_id = r.id AND itm2.barcode ILIKE $${params.length}
        )`;
      }

      if (medicationName && String(medicationName).trim()) {
        params.push(`%${String(medicationName).trim()}%`);
        query += ` AND EXISTS (
          SELECT 1 FROM public.outstock_order_receipt_items itm3 
          WHERE itm3.order_receipt_id = r.id AND (itm3.medication_name ILIKE $${params.length} OR itm3.trade_name_en ILIKE $${params.length})
        )`;
      }

      // بحث عام موحد يشمل كل الحقول
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        query += ` AND (
          r.invoice_number ILIKE $${params.length} OR
          r.receiving_employee_code ILIKE $${params.length} OR
          r.receiving_employee_name ILIKE $${params.length} OR
          s.name ILIKE $${params.length} OR
          s.supplier_code ILIKE $${params.length} OR
          EXISTS (
            SELECT 1 FROM public.outstock_order_receipt_items itm4 
            WHERE itm4.order_receipt_id = r.id AND (
              itm4.medication_name ILIKE $${params.length} OR
              itm4.trade_name_en ILIKE $${params.length} OR
              itm4.barcode ILIKE $${params.length}
            )
          )
        )`;
      }

      query += ` GROUP BY r.id, s.name, s.supplier_code ORDER BY r.receipt_date DESC, r.created_at DESC LIMIT ${parseInt(limit, 10)}`;

      const result = await db.query(query, params);
      res.json({ success: true, receipts: result.rows });
    } catch (err) {
      console.error('Error fetching order receipts:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تفاصيل طلبية استلام واحدة
  app.get('/api/outstock/order-receipts/:id', authMiddleware, async (req, res) => {
    try {
      const recId = req.params.id;
      const recRes = await db.query(`
        SELECT r.*, s.name as supplier_name, s.supplier_code
        FROM public.outstock_order_receipts r
        JOIN public.outstock_suppliers s ON r.supplier_id = s.id
        WHERE r.id = $1
      `, [recId]);

      if (recRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الطلبية غير موجودة' });
      }

      const itemsRes = await db.query(
        'SELECT * FROM public.outstock_order_receipt_items WHERE order_receipt_id = $1 ORDER BY id ASC',
        [recId]
      );

      res.json({
        success: true,
        receipt: {
          ...recRes.rows[0],
          items: itemsRes.rows
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تعديل طلبية استلام مسجلة وتحديث أصنافها
  app.put('/api/outstock/order-receipts/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' ||
        req.outstockUser?.role === 'procurement_manager' ||
        req.outstockUser?.role === 'procurement_officer' ||
        req.outstockUser?.username === 'admin-stock' ||
        Boolean(req.outstockUser?.permissions?.can_access_suppliers) ||
        Boolean(req.outstockUser?.permissions?.can_access_order_receiving);
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بتعديل طلبيات الموردين' });
      }

      const recId = req.params.id;
      const { supplierId, invoiceNumber, receiptDate, notes, items } = req.body || {};

      const existing = await db.query('SELECT id FROM public.outstock_order_receipts WHERE id = $1', [recId]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'سجل الطلبية غير موجود' });
      }

      const validItems = Array.isArray(items) ? items.filter(it => it.medication_name && String(it.medication_name).trim()) : [];
      let totalQty = 0;
      validItems.forEach(it => {
        totalQty += parseInt(it.quantity_received || it.quantity || 1, 10);
      });

      // 1) تحديث الترويسة
      await db.query(`
        UPDATE public.outstock_order_receipts
        SET supplier_id = COALESCE($1, supplier_id),
            invoice_number = COALESCE($2, invoice_number),
            receipt_date = COALESCE($3, receipt_date),
            items_count = $4,
            total_quantity = $5,
            notes = COALESCE($6, notes),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $7
      `, [
        supplierId || null,
        invoiceNumber ? String(invoiceNumber).trim() : null,
        receiptDate || null,
        validItems.length,
        totalQty,
        notes !== undefined ? notes : null,
        recId
      ]);

      // 2) تحديث البنود
      if (validItems.length > 0) {
        await db.query('DELETE FROM public.outstock_order_receipt_items WHERE order_receipt_id = $1', [recId]);
        for (const it of validItems) {
          const itemId = `reci_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
          await db.query(`
            INSERT INTO public.outstock_order_receipt_items (
              id, order_receipt_id, medication_id, medication_name, trade_name_en,
              barcode, unit_name, quantity_received, public_price, batch_number, expiry_date, notes
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          `, [
            itemId,
            recId,
            it.medication_id || it.id || null,
            String(it.medication_name).trim(),
            it.trade_name_en || null,
            it.barcode || it.gtin_barcode || null,
            it.unit_name || 'علبة',
            parseInt(it.quantity_received || it.quantity || 1, 10),
            it.public_price ? parseFloat(it.public_price) : null,
            it.batch_number || null,
            it.expiry_date || null,
            it.notes || null
          ]);
        }
      }

      res.json({
        success: true,
        message: 'تم تحديث بيانات الطلبية المستلمة وأصنافها بنجاح'
      });
    } catch (err) {
      console.error('Error updating order receipt:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حذف طلبية استلام
  app.delete('/api/outstock/order-receipts/:id', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' || req.outstockUser?.role === 'procurement_manager';
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'صلاحية الحذف لمدير المشتريات والمالك فقط' });
      }
      const recId = req.params.id;
      await db.query('DELETE FROM public.outstock_order_receipts WHERE id = $1', [recId]);
      res.json({ success: true, message: 'تم حذف سجل الطلبية المستلمة' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 24. بوابة الربط الآلي مع منظومة PharmaFly لكافة الفروع (PharmaFly ERP Gateway) ──

  // وظيفة وسيطة للتحقق من مفتاح فرع PharmaFly
  async function verifyPharmaflyBranchKey(req) {
    const rawKey = req.headers['x-branch-key'] || req.query.apiKey || req.body?.apiKey;
    if (!rawKey) return null;
    const cleanKey = String(rawKey).trim();
    const cfgRes = await db.query(
      'SELECT c.*, b.name as branch_name FROM public.outstock_pharmafly_config c LEFT JOIN public.outstock_branches b ON c.branch_id = b.id WHERE c.api_key = $1 AND c.is_enabled = true',
      [cleanKey]
    );
    if (cfgRes.rows.length === 0) return null;
    return cfgRes.rows[0];
  }

  // 1) مصافحة وفحص الاتصال لوكيل الفرع (Handshake)
  app.post('/api/outstock/pharmafly/agent/handshake', async (req, res) => {
    try {
      const branchCfg = await verifyPharmaflyBranchKey(req);
      if (!branchCfg) {
        return res.status(401).json({ success: false, error: 'مفتاح الفرع غير صالح أو تم تعطيله' });
      }

      const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
      const agentVersion = req.body?.agentVersion || '1.0.0';

      await db.query(`
        UPDATE public.outstock_pharmafly_config
        SET ip_address = $1, agent_version = $2, last_sync_status = 'online', updated_at = CURRENT_TIMESTAMP
        WHERE branch_id = $3
      `, [clientIp, agentVersion, branchCfg.branch_id]);

      res.json({
        success: true,
        message: `تم التحقق والمصادقة مع السيرفر السحابي بنجاح - فرع: ${branchCfg.branch_name}`,
        branchId: branchCfg.branch_id,
        branchName: branchCfg.branch_name,
        syncIntervalMinutes: branchCfg.sync_interval_minutes || 15,
        serverTime: new Date().toISOString()
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2) مزامنة مخزون وأرصدة الفرع من PharmaFly (Sync Branch Stock)
  app.post('/api/outstock/pharmafly/agent/sync-stock', async (req, res) => {
    try {
      const branchCfg = await verifyPharmaflyBranchKey(req);
      if (!branchCfg) {
        return res.status(401).json({ success: false, error: 'مفتاح الفرع غير صالح أو تم تعطيله' });
      }

      const branchId = branchCfg.branch_id;
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (items.length === 0) {
        return res.status(400).json({ success: false, error: 'قائمة الأصناف فارغة' });
      }

      const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
      let insertedCount = 0;

      for (const it of items) {
        const itemCode = it.item_code ? String(it.item_code).trim() : null;
        const barcode = it.barcode ? String(it.barcode).trim() : null;
        const tradeNameAr = it.trade_name_ar ? String(it.trade_name_ar).trim() : (it.trade_name_en ? String(it.trade_name_en).trim() : 'صنف دوائي');
        const tradeNameEn = it.trade_name_en ? String(it.trade_name_en).trim() : null;
        const pubPrice = parseFloat(it.public_price || 0);
        const buyPrice = parseFloat(it.buy_price || 0);
        const qtyUnits = parseFloat(it.quantity_units !== undefined ? it.quantity_units : (it.quantity || 0));
        const packSize = parseInt(it.pack_size || 1, 10);
        const qtyPacks = it.quantity_packs !== undefined ? parseFloat(it.quantity_packs) : parseFloat((qtyUnits / (packSize || 1)).toFixed(2));
        const batchNum = it.batch_number ? String(it.batch_number).trim() : null;
        const expiryDate = it.expiry_date ? String(it.expiry_date).trim() : null;
        const locationShelf = it.location_shelf ? String(it.location_shelf).trim() : null;

        const uniqueKey = `${branchId}_${itemCode || barcode || tradeNameAr.replace(/\\s+/g, '_')}`.slice(0, 115);

        await db.query(`
          INSERT INTO public.outstock_pharmafly_branch_stock (
            id, branch_id, item_code, barcode, trade_name_ar, trade_name_en,
            public_price, buy_price, quantity_units, quantity_packs, pack_size,
            batch_number, expiry_date, location_shelf, synced_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CURRENT_TIMESTAMP)
          ON CONFLICT (id) DO UPDATE SET
            barcode = COALESCE(EXCLUDED.barcode, public.outstock_pharmafly_branch_stock.barcode),
            trade_name_ar = EXCLUDED.trade_name_ar,
            trade_name_en = COALESCE(EXCLUDED.trade_name_en, public.outstock_pharmafly_branch_stock.trade_name_en),
            public_price = EXCLUDED.public_price,
            buy_price = EXCLUDED.buy_price,
            quantity_units = EXCLUDED.quantity_units,
            quantity_packs = EXCLUDED.quantity_packs,
            pack_size = EXCLUDED.pack_size,
            batch_number = COALESCE(EXCLUDED.batch_number, public.outstock_pharmafly_branch_stock.batch_number),
            expiry_date = COALESCE(EXCLUDED.expiry_date, public.outstock_pharmafly_branch_stock.expiry_date),
            location_shelf = COALESCE(EXCLUDED.location_shelf, public.outstock_pharmafly_branch_stock.location_shelf),
            synced_at = CURRENT_TIMESTAMP
        `, [
          uniqueKey, branchId, itemCode, barcode, tradeNameAr, tradeNameEn,
          pubPrice, buyPrice, qtyUnits, qtyPacks, packSize,
          batchNum, expiryDate, locationShelf
        ]);

        // تحديث أو إثراء كتالوج الأدوية المركزي إذا وجد سعر رسمي أعلى أو باركود
        if (barcode && pubPrice > 0) {
          try {
            await db.query(`
              INSERT INTO public.outstock_medications (
                trade_name_ar, trade_name_en, barcode, gtin_barcode, public_price, pack_size, updated_at
              ) VALUES ($1, $2, $3, $3, $4, $5, CURRENT_TIMESTAMP)
              ON CONFLICT (barcode) DO UPDATE SET
                public_price = CASE WHEN EXCLUDED.public_price > public.outstock_medications.public_price THEN EXCLUDED.public_price ELSE public.outstock_medications.public_price END,
                updated_at = CURRENT_TIMESTAMP
            `, [tradeNameAr, tradeNameEn || tradeNameAr, barcode, pubPrice, packSize]);
          } catch (_) { /* intentional: safe fallback */ }
        }

        insertedCount++;
      }

      // تحديث حالة الفرع في الإعدادات وسجلات المزامنة
      await db.query(`
        UPDATE public.outstock_pharmafly_config
        SET last_sync_at = CURRENT_TIMESTAMP,
            last_sync_status = 'success',
            last_sync_message = $1,
            stock_items_count = (SELECT COUNT(*) FROM public.outstock_pharmafly_branch_stock WHERE branch_id = $2),
            ip_address = $3,
            updated_at = CURRENT_TIMESTAMP
        WHERE branch_id = $2
      `, [`تمت مزامنة أرصدة ${insertedCount} صنف بنجاح من فارما فلاي`, branchId, clientIp]);

      await db.query(`
        INSERT INTO public.outstock_pharmafly_sync_logs (
          branch_id, sync_type, status, items_synced, message
        ) VALUES ($1, 'stock', 'success', $2, $3)
      `, [branchId, insertedCount, `تم تحديث أرصدة ${insertedCount} صنف من خادم فارما فلاي بالفرع`]);

      broadcastOutstock('pharmafly:stock_synced', {
        branchId,
        branchName: branchCfg.branch_name,
        itemsCount: insertedCount,
        timestamp: new Date().toISOString()
      });

      res.json({
        success: true,
        message: `تم استلام وتحديث أرصدة ${insertedCount} صنف بنجاح`,
        syncedCount: insertedCount,
        branchId
      });
    } catch (err) {
      console.error('Error syncing pharmafly stock:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3) مزامنة فواتير التوريد والمشتريات من PharmaFly (Sync Invoices)
  app.post('/api/outstock/pharmafly/agent/sync-invoices', async (req, res) => {
    try {
      const branchCfg = await verifyPharmaflyBranchKey(req);
      if (!branchCfg) {
        return res.status(401).json({ success: false, error: 'مفتاح الفرع غير صالح أو تم تعطيله' });
      }

      const branchId = branchCfg.branch_id;
      const invoices = Array.isArray(req.body?.invoices) ? req.body.invoices : [];
      if (invoices.length === 0) {
        return res.status(400).json({ success: false, error: 'قائمة الفواتير فارغة' });
      }

      let insertedInvoices = 0;
      for (const inv of invoices) {
        const invNum = inv.invoice_number ? String(inv.invoice_number).trim() : null;
        if (!invNum) continue;

        const supplierName = inv.supplier_name ? String(inv.supplier_name).trim() : 'مورد غير محدد';
        const invDate = inv.invoice_date || new Date().toISOString().slice(0, 10);
        const subtotal = parseFloat(inv.subtotal_amount || 0);
        const discount = parseFloat(inv.discount_amount || 0);
        const netTotal = parseFloat(inv.net_total_amount || (subtotal - discount));
        const paid = parseFloat(inv.paid_amount || 0);
        const remaining = Math.max(0, netTotal - paid);
        const itemsList = Array.isArray(inv.items) ? inv.items : [];

        // العثور على المورد أو إنشاؤه تلقائياً
        let supplierId = null;
        const supRes = await db.query(
          'SELECT id FROM public.outstock_suppliers WHERE name ILIKE $1 OR supplier_code = $2 LIMIT 1',
          [`%${supplierName}%`, inv.supplier_code || '']
        );
        if (supRes.rows.length > 0) {
          supplierId = supRes.rows[0].id;
        } else {
          supplierId = `sup_pf_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
          await db.query(`
            INSERT INTO public.outstock_suppliers (id, supplier_code, name, account_type, notes)
            VALUES ($1, $2, $3, 'credit', 'تم إنشاؤه تلقائياً عبر مزامنة PharmaFly')
          `, [supplierId, inv.supplier_code || `PF-SUP-${Date.now().toString().slice(-4)}`, supplierName]);
        }

        // إدراج أو تحديث الفاتورة
        const invId = `inv_pf_${branchId}_${invNum}`.slice(0, 36);
        await db.query(`
          INSERT INTO public.outstock_supplier_invoices (
            id, invoice_number, supplier_id, invoice_date, subtotal_amount,
            discount_amount, net_total_amount, paid_amount, remaining_amount,
            payment_status, entry_mode, source_system, external_invoice_id,
            branch_id, items_count, recorded_by, notes, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pharmafly', 'pharmafly', $11, $12, $13, 'وكيل PharmaFly بالفرع', $14, CURRENT_TIMESTAMP)
          ON CONFLICT (supplier_id, invoice_number) DO UPDATE SET
            subtotal_amount = EXCLUDED.subtotal_amount,
            discount_amount = EXCLUDED.discount_amount,
            net_total_amount = EXCLUDED.net_total_amount,
            paid_amount = EXCLUDED.paid_amount,
            remaining_amount = EXCLUDED.remaining_amount,
            source_system = 'pharmafly',
            branch_id = EXCLUDED.branch_id,
            items_count = EXCLUDED.items_count,
            updated_at = CURRENT_TIMESTAMP
        `, [
          invId, invNum, supplierId, invDate, subtotal,
          discount, netTotal, paid, remaining,
          remaining <= 0 ? 'paid' : (paid > 0 ? 'partially_paid' : 'unpaid'),
          inv.external_id || invNum, branchId, Math.max(1, itemsList.length),
          `تمت المزامنة آلياً من فارما فلاي - فرع: ${branchCfg.branch_name}`
        ]);

        // حفظ بنود الفاتورة إذا وجدت
        if (itemsList.length > 0) {
          await db.query('DELETE FROM public.outstock_supplier_invoice_items WHERE invoice_id = $1', [invId]);
          for (const item of itemsList) {
            const itName = item.medication_name || item.name || 'بند دوائي';
            const itQty = parseInt(item.quantity || 1, 10);
            const itPub = parseFloat(item.public_price || 0);
            const itDisc = parseFloat(item.discount_percent || 0);
            const itBuy = parseFloat(item.buy_price || (itPub * (1 - itDisc / 100)));
            const itTotal = itQty * itBuy;

            await db.query(`
              INSERT INTO public.outstock_supplier_invoice_items (
                id, invoice_id, medication_name, barcode, quantity,
                public_price, discount_percent, buy_price, total_price,
                expiry_date, batch_number
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            `, [
              `pf_it_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
              invId, itName, item.barcode || null, itQty,
              itPub, itDisc, itBuy, itTotal,
              item.expiry_date || null, item.batch_number || null
            ]);
          }
        }

        insertedInvoices++;
      }

      await db.query(`
        UPDATE public.outstock_pharmafly_config
        SET last_sync_at = CURRENT_TIMESTAMP,
            invoices_count = invoices_count + $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE branch_id = $2
      `, [insertedInvoices, branchId]);

      await db.query(`
        INSERT INTO public.outstock_pharmafly_sync_logs (
          branch_id, sync_type, status, invoices_synced, message
        ) VALUES ($1, 'invoices', 'success', $2, $3)
      `, [branchId, insertedInvoices, `تم استيراد ${insertedInvoices} فاتورة توريد من فارما فلاي`]);

      broadcastOutstock('pharmafly:invoices_synced', {
        branchId,
        invoicesCount: insertedInvoices,
        timestamp: new Date().toISOString()
      });

      res.json({
        success: true,
        message: `تم استيراد ${insertedInvoices} فاتورة توريد بنجاح`,
        syncedCount: insertedInvoices
      });
    } catch (err) {
      console.error('Error syncing pharmafly invoices:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4) جلب فروع المنظومة وحالة ربط PharmaFly لكل فرع (Branches Management)
  app.get('/api/outstock/pharmafly/branches', authMiddleware, async (req, res) => {
    try {
      const branchesRes = await db.query(`
        SELECT b.id, b.name, b.code, b.phone, b.address, b.is_active,
               c.api_key, c.is_enabled, c.last_sync_at, c.last_sync_status,
               c.last_sync_message, c.stock_items_count, c.invoices_count,
               c.agent_version, c.ip_address, c.sync_interval_minutes
        FROM public.outstock_branches b
        LEFT JOIN public.outstock_pharmafly_config c ON b.id = c.branch_id
        ORDER BY b.name ASC
      `);

      // تهيئة مفاتيح افتراضية لأي فرع ليس له تكوين بعد
      const branches = [];
      for (const row of branchesRes.rows) {
        if (!row.api_key) {
          const genKey = `pf_live_${row.id}_${Math.random().toString(36).substr(2, 8)}`;
          await db.query(`
            INSERT INTO public.outstock_pharmafly_config (branch_id, api_key, is_enabled)
            VALUES ($1, $2, true)
            ON CONFLICT (branch_id) DO NOTHING
          `, [row.id, genKey]);
          row.api_key = genKey;
          row.is_enabled = true;
          row.last_sync_status = 'idle';
          row.stock_items_count = 0;
          row.invoices_count = 0;
        }
        branches.push(row);
      }

      res.json({ success: true, branches });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5) توليد أو إعادة تعيين مفتاح الربط للفرع (Generate New Key)
  app.post('/api/outstock/pharmafly/branches/:branchId/generate-key', authMiddleware, async (req, res) => {
    try {
      const canAccess = req.outstockUser?.role === 'owner' || req.outstockUser?.role === 'procurement_manager';
      if (!canAccess) {
        return res.status(403).json({ success: false, error: 'غير مصرح بتوليد مفاتيح الربط' });
      }

      const { branchId } = req.params;
      const newKey = `pf_live_${branchId}_${Math.random().toString(36).substr(2, 6)}${Date.now().toString(36)}`;

      await db.query(`
        INSERT INTO public.outstock_pharmafly_config (branch_id, api_key, is_enabled, updated_at)
        VALUES ($1, $2, true, CURRENT_TIMESTAMP)
        ON CONFLICT (branch_id) DO UPDATE SET
          api_key = EXCLUDED.api_key,
          updated_at = CURRENT_TIMESTAMP
      `, [branchId, newKey]);

      res.json({ success: true, apiKey: newKey, message: 'تم توليد مفتاح ربط جديد للفرع بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6) تفعيل أو تعطيل ربط الفرع (Toggle Branch Enable)
  app.post('/api/outstock/pharmafly/branches/:branchId/toggle', authMiddleware, async (req, res) => {
    try {
      const { branchId } = req.params;
      const { isEnabled } = req.body || {};
      await db.query(`
        UPDATE public.outstock_pharmafly_config
        SET is_enabled = $1, updated_at = CURRENT_TIMESTAMP
        WHERE branch_id = $2
      `, [Boolean(isEnabled), branchId]);

      res.json({ success: true, message: isEnabled ? 'تم تفعيل ربط الفرع' : 'تم تعطيل ربط الفرع مؤقتاً' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7) البحث في مخزون وأرصدة الفروع المسحوبة من PharmaFly (Cross-Branch Stock Query)
  app.get('/api/outstock/pharmafly/stock', authMiddleware, async (req, res) => {
    try {
      const search = req.query.search ? String(req.query.search).trim() : '';
      const branchId = req.query.branchId ? String(req.query.branchId).trim() : 'all';
      const stockFilter = req.query.stockFilter || 'all'; // 'all', 'in_stock', 'zero'

      let query = `
        SELECT s.*, b.name as branch_name, b.code as branch_code
        FROM public.outstock_pharmafly_branch_stock s
        LEFT JOIN public.outstock_branches b ON s.branch_id = b.id
        WHERE 1=1
      `;
      const params = [];

      if (branchId !== 'all') {
        params.push(branchId);
        query += ` AND s.branch_id = $${params.length}`;
      }

      if (search) {
        params.push(`%${search}%`);
        query += ` AND (
          s.trade_name_ar ILIKE $${params.length}
          OR COALESCE(s.trade_name_en, '') ILIKE $${params.length}
          OR COALESCE(s.barcode, '') ILIKE $${params.length}
          OR COALESCE(s.item_code, '') ILIKE $${params.length}
        )`;
      }

      if (stockFilter === 'in_stock') {
        query += ' AND s.quantity_units > 0';
      } else if (stockFilter === 'zero') {
        query += ' AND s.quantity_units <= 0';
      }

      query += ' ORDER BY s.quantity_units DESC, s.trade_name_ar ASC LIMIT 300';
      const result = await db.query(query, params);

      res.json({ success: true, stock: result.rows, total: result.rows.length });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8) سجلات المزامنة التشخيصية (Sync Logs)
  app.get('/api/outstock/pharmafly/logs', authMiddleware, async (req, res) => {
    try {
      const branchId = req.query.branchId || 'all';
      let query = `
        SELECT l.*, b.name as branch_name
        FROM public.outstock_pharmafly_sync_logs l
        LEFT JOIN public.outstock_branches b ON l.branch_id = b.id
        WHERE 1=1
      `;
      const params = [];
      if (branchId !== 'all') {
        params.push(branchId);
        query += ` AND l.branch_id = $${params.length}`;
      }
      query += ' ORDER BY l.created_at DESC LIMIT 100';
      const result = await db.query(query, params);
      res.json({ success: true, logs: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 12. محرك الجدولة والمزامنة السحابية التلقائية اليومية للأدوية (Automated Daily Cloud Sync) ──
  let catalogSyncRunning = false;
  async function runAutomatedCatalogSync() {
    if (catalogSyncRunning) return;
    try {
      catalogSyncRunning = true;
      console.log('⏰ [Cron Engine] بدء فحص ومزامنة أسعار الأدوية اليومية التلقائية...');
      const syncResult = await syncCatalogFromCloud(db);
      if (syncResult && syncResult.success && syncResult.priceChanges > 0) {
        console.log(`⚡ [Cron Engine] تم تحديث ${syncResult.priceChanges} صنف دوائي وبث التعديلات فورياً.`);
        broadcastOutstock('outstock:cloud_sync_completed', syncResult);
      }
    } catch (cronErr) {
      console.warn('⚠️ [Cron Sync Warning]:', cronErr.message);
    } finally {
      catalogSyncRunning = false;
    }
  }

  // تشغيل أولي بعد 45 ثانية من إقلاع السيرفر
  setTimeout(runAutomatedCatalogSync, 45000)?.unref?.();
  // ثم تشغيل دوري كل 24 ساعة (أوتوماتيكي بالكامل بدون تدخل يدوي)
  setInterval(runAutomatedCatalogSync, 24 * 60 * 60 * 1000)?.unref?.();

  // ───────────────────────────────────────────────────────────────────────────
  // منظومة نقاط البيع الصيدلي المتطورة (PharmaOS POS Routes & Real-time Sync)
  // ───────────────────────────────────────────────────────────────────────────

  // 1. فحص رصيد الصنف اللحظي عبر كافة فروع الصيدليات (Inter-Branch Stock Inspector)
  app.get('/api/pos/inter-branch-stock', async (req, res) => {
    try {
      const { name, barcode, productId, currentBranchId } = req.query || {};
      const cleanName = String(name || '').trim();
      const cleanBarcode = String(barcode || '').trim();

      // جلب جميع الفروع النشطة
      const branchesRes = await db.query('SELECT id, name, phone, whatsapp_phone, address FROM public.outstock_branches WHERE is_active = true ORDER BY name ASC');
      let branches = branchesRes.rows;

      if (!branches || branches.length === 0) {
        try {
          const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
          const sData = sRes.rows[0]?.value_data;
          if (sData && Array.isArray(sData.branches)) {
            branches = sData.branches.map((b) => ({
              id: b.id,
              name: b.name,
              phone: b.phone || '01000000000',
              address: b.address || 'القاهرة'
            }));
          }
        } catch (_) { /* intentional: safe fallback */ }
      }

      // فحص المخزون الفعلي الحقيقي من منظومة المخازن inventory_balances ومخازن الفروع الفرعية
      let realStockMap = {};
      let subWarehouseMap = {};
      try {
        const invStockRes = await db.query(`
          SELECT loc.id as location_id, loc.name_ar as location_name, loc.branch_id,
                 loc.is_sub_warehouse, loc.sub_warehouse_type,
                 COALESCE(SUM(b.quantity_on_hand), 0) as total_qty
          FROM public.inventory_locations loc
          LEFT JOIN public.inventory_balances b ON b.location_id = loc.id
          LEFT JOIN public.outstock_medications m ON b.medication_id = m.id
            AND (LOWER(m.trade_name_ar) = LOWER($1) OR LOWER(m.trade_name_en) = LOWER($1) OR m.gtin_barcode = $2)
          WHERE loc.branch_id IS NOT NULL AND loc.is_active = true
          GROUP BY loc.id, loc.name_ar, loc.branch_id, loc.is_sub_warehouse, loc.sub_warehouse_type;
        `, [cleanName, cleanBarcode || '']);

        invStockRes.rows.forEach((r) => {
          if (r.branch_id) {
            const qty = parseFloat(r.total_qty || 0);
            if (!r.is_sub_warehouse) {
              realStockMap[r.branch_id] = (realStockMap[r.branch_id] || 0) + qty;
            } else {
              if (!subWarehouseMap[r.branch_id]) subWarehouseMap[r.branch_id] = [];
              subWarehouseMap[r.branch_id].push({
                locationId: r.location_id,
                name: r.location_name,
                type: r.sub_warehouse_type,
                boxes: Math.floor(Math.max(0, qty)),
                totalQty: qty
              });
            }
          }
        });

        if (cleanName) {
          const legacyStockRes = await db.query(`
            SELECT branch_id, available_quantity, unit_type
            FROM public.outstock_branch_stock
            WHERE LOWER(medication_name) = LOWER($1) OR medication_name ILIKE $2
          `, [cleanName, `%${cleanName}%`]);
          legacyStockRes.rows.forEach((r) => {
            if (realStockMap[r.branch_id] === undefined) {
              realStockMap[r.branch_id] = parseFloat(r.available_quantity || 0);
            }
          });
        }
      } catch (stkErr) {
        console.warn('⚠️ [Stock Query Warning in inter-branch]:', stkErr.message);
      }

      // بناء قائمة الأرصدة الواقعية الحقيقية لكل فرع مع تفاصيل المخازن الفرعية
      const branchStockResults = branches.map((b) => {
        const isCurrent = String(b.id) === String(currentBranchId);
        const actualBoxes = realStockMap[b.id] !== undefined ? parseFloat(realStockMap[b.id]) : 0;
        const wholeBoxes = Math.floor(Math.max(0, actualBoxes));
        const fractionStrips = Math.round((actualBoxes - wholeBoxes) * 3);

        return {
          id: b.id,
          name: b.name,
          phone: b.whatsapp_phone || b.phone || '01000000000',
          address: b.address || 'القاهرة الكبرى',
          isCurrent,
          boxes: wholeBoxes,
          strips: fractionStrips,
          status: actualBoxes > 5 ? 'high' : actualBoxes > 0 ? 'low' : 'empty',
          subWarehouses: subWarehouseMap[b.id] || []
        };
      });

      res.json({
        success: true,
        productName: cleanName,
        barcode: cleanBarcode,
        branches: branchStockResults
      });
    } catch (err) {
      console.warn('[POS Inter-Branch Stock Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. استقبال وتأكيد حدث المزامنة الخلفية للفواتير والمرتجعات من نقاط البيع (POS Outbox Event Sync)
  app.post('/api/pos/sync-event', async (req, res) => {
    try {
      const { eventType, idempotencyKey, payload, type } = req.body || {};
      const resolvedEventType = eventType || type || 'sale.created';
      if (!payload) {
        return res.status(400).json({ success: false, error: 'بيانات الحدث مفقودة' });
      }

      // ── أ) معالجة فواتير المبيعات الصادرة من POS ──
      if (resolvedEventType === 'sale.created') {
        const {
          id,
          invoiceNumber,
          branchId,
          branchName,
          cashierId,
          cashierName,
          cashierEmpCode,
          invoiceType = 'otc',
          paymentMethod = 'cash',
          totalAmount = 0,
          discountAmount = 0,
          paidAmount = 0,
          remainingAmount = 0,
          items = [],
          customerName,
          customerPhone,
          deliveryDetails,
          rxImage,
          createdAt
        } = payload;

        const effectiveKey = idempotencyKey || payload.idempotencyKey || `pos_${branchId}_${invoiceNumber}_${id}`;

        const insertRes = await db.query(`
          INSERT INTO public.pharma_pos_sales (
            id, invoice_number, idempotency_key, branch_id, branch_name,
            cashier_id, cashier_name, employee_code, employee_name,
            invoice_type, payment_method, total_amount, discount_amount,
            paid_amount, change_amount, items_count,
            customer_name, customer_phone, delivery_details, rx_image,
            sale_data, synced_at, created_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12, $13,
            $14, $15, $16,
            $17, $18, $19, $20,
            $21, CURRENT_TIMESTAMP, COALESCE($22::timestamptz, CURRENT_TIMESTAMP)
          )
          ON CONFLICT (idempotency_key) DO UPDATE SET
            synced_at = CURRENT_TIMESTAMP
          RETURNING (xmax = 0) AS is_new_insert;
        `, [
          id || `sale_${Date.now()}`,
          invoiceNumber || `INV-${Date.now()}`,
          effectiveKey,
          branchId || 'main',
          branchName || 'الفرع الرئيسي',
          cashierId || null,
          cashierName || 'كاشير الصيدلية',
          cashierEmpCode || null,
          cashierName || null,
          invoiceType,
          paymentMethod,
          parseFloat(totalAmount) || 0,
          parseFloat(discountAmount) || 0,
          parseFloat(paidAmount) || 0,
          parseFloat(remainingAmount) || 0,
          Array.isArray(items) ? items.length : 0,
          customerName || null,
          customerPhone || null,
          deliveryDetails ? JSON.stringify(deliveryDetails) : null,
          rxImage ? String(rxImage) : null,
          JSON.stringify(payload),
          createdAt || new Date().toISOString()
        ]);

        const isNewSale = Boolean(insertRes?.rows?.[0]?.is_new_insert);

        // 🛡️ ترحيل الخصم المخزني للدفتر المركزي والأرصدة (فقط للفواتير الجديدة لمنع الخصم المزدوج قطيعاً)
        if (isNewSale && Array.isArray(items) && items.length > 0 && branchId) {
          const locId = `loc_branch_${branchId}`;

          for (let itIdx = 0; itIdx < items.length; itIdx++) {
            const item = items[itIdx];
            try {
              const medName = item.tradeNameAr || item.tradeNameEn || item.name;
              const soldQty = parseFloat(item.quantity) || 1;
              const unitType = item.unitType || 'base';

              // 1. تحديث الجدول القديم outstock_branch_stock للتوافق التراجعي مع توثيق الكمية المسلمة
              if (medName) {
                await adjustBranchStockAtomic(db, {
                  branchId,
                  medicationName: medName,
                  unitType: unitType || 'pack',
                  deltaAvailable: -Math.abs(soldQty),
                  deltaDelivered: Math.abs(soldQty)
                });
              }

              // 2. البحث عن معرف الصنف في الكتالوج المركزي
              let medicationId = item.productId || null;
              let packSize = 1;
              let unitCost = item.unitCost ? parseFloat(item.unitCost) : 0;

              if (!medicationId && medName) {
                const medRes = await db.query(`
                  SELECT id, pack_size, unit_price FROM public.outstock_medications
                  WHERE LOWER(trade_name_ar) = LOWER($1) OR LOWER(trade_name_en) = LOWER($1) OR gtin_barcode = $2
                  LIMIT 1
                `, [medName, item.barcode || '']);
                if (medRes.rows.length > 0) {
                  medicationId = medRes.rows[0].id;
                  packSize = Math.max(1, parseInt(medRes.rows[0].pack_size || 1, 10));
                  if (!unitCost) unitCost = parseFloat(medRes.rows[0].unit_price || 0) * 0.75;
                }
              }

              const baseQty = (unitType === 'strip' || unitType === 'sub')
                ? soldQty / packSize
                : (unitType === 'piece')
                  ? soldQty / (packSize * 10)
                  : soldQty;

              if (medicationId) {
                let targetBatchId = item.chosenBatchId || item.selectedBatch?.id || item.batchId || null;

                // إذا كان الصنف مدخلاً يدوياً من العلبة أثناء الأوفلاين
                if (!targetBatchId && (item.selectedBatch?.batchNumber || item.batchNumber)) {
                  const bNum = (item.selectedBatch?.batchNumber || item.batchNumber).trim();
                  const bExp = item.selectedBatch?.expiryDate || item.expiryDate || '2028-12-31';
                  const genBatchId = `batch_${medicationId}_${bNum.replace(/[^a-zA-Z0-9]/g, '_')}`;

                  await db.query(`
                    INSERT INTO public.inventory_batches (
                      id, medication_id, batch_number, expiry_date, cost_price, public_price
                    ) VALUES ($1, $2, $3, $4, $5, $6)
                    ON CONFLICT (id) DO NOTHING;
                  `, [genBatchId, medicationId, bNum, bExp, unitCost, item.unitPrice || 0]);

                  targetBatchId = genBatchId;
                }

                const ledgerIdempKey = `pos_sale_${branchId}_${invoiceNumber}_${medicationId}_${itIdx}`;
                await deductStockAtomic(db, {
                  locationId: locId,
                  medicationId,
                  quantity: baseQty,
                  specifiedBatchId: targetBatchId,
                  documentType: 'pos_invoice',
                  documentNumber: invoiceNumber,
                  idempotencyKey: ledgerIdempKey,
                  user: { id: cashierEmpCode || cashierId || 'pos', name: cashierName || 'كاشير الفرع', role: 'cashier' },
                  allowNegative: true,
                  notes: item.isProvisionalStock ? 'بيع مؤقت لحين المزامنة' : 'مبيعات نقاط البيع POS'
                });
              }
            } catch (dedErr) {
              console.warn('[POS Sync Stock Deduction Warning]:', dedErr.message);
            }
          }
        } else if (!isNewSale) {
          console.log(`[POS-Sync] Duplicate sale event skipped for key: ${effectiveKey}`);
        }

        // بث إشعار لحظي للمالك ومديري الفروع
        broadcastOutstock('pos:sale_synced', {
          invoiceNumber,
          branchId,
          branchName,
          cashierEmpCode,
          cashierName,
          invoiceType,
          totalAmount,
          createdAt: createdAt || new Date().toISOString()
        });
      }

      // ── ب) معالجة مرتجعات المبيعات من POS (Sale Returns) ──
      else if (resolvedEventType === 'sale.return' || resolvedEventType === 'SALE_RETURN') {
        const {
          invoiceNumber,
          branchId,
          cashierEmpCode,
          cashierEmpName,
          items = [],
          returnReason
        } = payload;

        const locId = `loc_branch_${branchId || 'main'}`;

        for (let retIdx = 0; retIdx < items.length; retIdx++) {
          const item = items[retIdx];
          try {
            const medName = item.tradeNameAr || item.tradeNameEn || item.name;
            const retQty = parseFloat(item.returnedQty || item.quantity || 1);
            const unitType = item.unitType || 'base';

            if (medName) {
              // 1. إعادة الكمية لجدول outstock_branch_stock للتوافق التراجعي
              await db.query(`
                UPDATE public.outstock_branch_stock
                SET available_quantity = available_quantity + $1,
                    updated_at = CURRENT_TIMESTAMP
                WHERE branch_id = $2 AND LOWER(medication_name) = LOWER($3)
              `, [retQty, branchId, medName]);
            }

            // 2. البحث عن الصنف لتسجيل حركة الارتجاع في الدفتر المركزي
            let medicationId = item.productId || null;
            let packSize = 1;
            let unitCost = item.unitCost ? parseFloat(item.unitCost) : 0;

            if (!medicationId && medName) {
              const medRes = await db.query(`
                SELECT id, pack_size, unit_price FROM public.outstock_medications
                WHERE LOWER(trade_name_ar) = LOWER($1) OR LOWER(trade_name_en) = LOWER($1) OR gtin_barcode = $2
                LIMIT 1
              `, [medName, item.barcode || '']);
              if (medRes.rows.length > 0) {
                medicationId = medRes.rows[0].id;
                packSize = Math.max(1, parseInt(medRes.rows[0].pack_size || 1, 10));
                if (!unitCost) unitCost = parseFloat(medRes.rows[0].unit_price || 0) * 0.75;
              }
            }

            const baseQty = (unitType === 'strip' || unitType === 'sub') ? (retQty / packSize) : retQty;

            if (medicationId) {
              const retIdempKey = `pos_return_${branchId}_${invoiceNumber}_${medicationId}_${retIdx}`;
              const balanceId = `${locId}_${medicationId}_default`;

              // أ) تسجيل حركة مرتجع في الدفتر المركزي
              await db.query(`
                INSERT INTO public.inventory_ledger (
                  transaction_id, idempotency_key, movement_type, location_id,
                  medication_id, batch_id, quantity_base, unit_cost, total_cost,
                  document_type, document_number, performed_by_id, performed_by_name,
                  performed_by_role, notes, created_at
                ) VALUES (
                  $1, $2, 'pos_return', $3, $4, NULL, $5, $6, ($5 * $6),
                  'pos_invoice', $7, $8, $9, 'cashier', $10, CURRENT_TIMESTAMP
                )
                ON CONFLICT (idempotency_key) DO NOTHING;
              `, [
                `tx_ret_${Date.now()}`,
                retIdempKey,
                locId,
                medicationId,
                baseQty,
                unitCost,
                invoiceNumber,
                cashierEmpCode || 'pos',
                cashierEmpName || 'صيدلي الكاشير',
                `مرتجع مبيعات POS: ${returnReason || 'رغبة العميل'}`
              ]);

              // ب) زيادة الرصيد اللحظي بالموقع
              await db.query(`
                INSERT INTO public.inventory_balances (
                  id, location_id, medication_id, batch_id, quantity_on_hand, avg_unit_cost, last_movement_at, updated_at
                ) VALUES ($1, $2, $3, NULL, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT (location_id, medication_id, batch_id) DO UPDATE SET
                  quantity_on_hand = public.inventory_balances.quantity_on_hand + EXCLUDED.quantity_on_hand,
                  last_movement_at = CURRENT_TIMESTAMP,
                  updated_at = CURRENT_TIMESTAMP;
              `, [balanceId, locId, medicationId, baseQty, unitCost]);
            }
          } catch (retErr) {
            console.warn('[POS Sync Return Warning]:', retErr.message);
          }
        }

        broadcastOutstock('pos:return_synced', { invoiceNumber, branchId, returnReason });
      }

      res.json({ success: true, message: 'تمت مزامنة ومعالجة حركة نقاط البيع بنجاح في منظومة المخازن' });
    } catch (err) {
      console.warn('[POS Sync-Event Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. ملخص المبيعات اللحظي للمالك ومديري الفروع مع تصنيفات الفواتير
  app.get('/api/pos/sales-summary', async (req, res) => {
    try {
      const { branchId, date } = req.query || {};
      let whereClause = 'WHERE 1=1';
      const params = [];

      if (branchId && branchId !== 'all') {
        params.push(branchId);
        whereClause += ` AND branch_id = $${params.length}`;
      }

      if (date) {
        params.push(date);
        whereClause += ` AND created_at::date = $${params.length}::date`;
      } else {
        whereClause += ` AND created_at::date = CURRENT_DATE`;
      }

      const summaryRes = await db.query(`
        SELECT
          COUNT(*) as total_invoices,
          COALESCE(SUM(total_amount), 0) as total_revenue,
          COALESCE(SUM(discount_amount), 0) as total_discounts,
          COUNT(CASE WHEN invoice_type = 'otc' THEN 1 END) as otc_count,
          COALESCE(SUM(CASE WHEN invoice_type = 'otc' THEN total_amount ELSE 0 END), 0) as otc_revenue,
          COUNT(CASE WHEN invoice_type = 'rx' THEN 1 END) as rx_count,
          COALESCE(SUM(CASE WHEN invoice_type = 'rx' THEN total_amount ELSE 0 END), 0) as rx_revenue,
          COUNT(CASE WHEN invoice_type = 'customer_order' THEN 1 END) as customer_order_count,
          COALESCE(SUM(CASE WHEN invoice_type = 'customer_order' THEN total_amount ELSE 0 END), 0) as customer_order_revenue,
          COUNT(CASE WHEN invoice_type = 'delivery' THEN 1 END) as delivery_count,
          COALESCE(SUM(CASE WHEN invoice_type = 'delivery' THEN total_amount ELSE 0 END), 0) as delivery_revenue,
          COUNT(DISTINCT cashier_id) as active_cashiers,
          COUNT(DISTINCT employee_code) as active_employees
        FROM public.pharma_pos_sales
        ${whereClause}
      `, params);

      const recentSalesRes = await db.query(`
        SELECT id, invoice_number, branch_id, branch_name, cashier_name, employee_code, employee_name,
               invoice_type, payment_method, total_amount, discount_amount, items_count,
               customer_name, customer_phone, delivery_details, created_at
        FROM public.pharma_pos_sales
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT 50
      `, params);

      res.json({
        success: true,
        summary: summaryRes.rows[0] || {},
        recentSales: recentSalesRes.rows
      });
    } catch (err) {
      console.warn('[POS Sales Summary Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. استرجاع فواتير المبيعات مع دعم الفلترة حسب نوع الفاتورة والتاريخ
  app.get('/api/pos/sales', async (req, res) => {
    try {
      const { branchId, invoiceType, date, search, limit = 100 } = req.query || {};
      let whereClause = 'WHERE 1=1';
      const params = [];

      if (branchId && branchId !== 'all') {
        params.push(branchId);
        whereClause += ` AND branch_id = $${params.length}`;
      }

      if (invoiceType && invoiceType !== 'all') {
        params.push(invoiceType);
        whereClause += ` AND invoice_type = $${params.length}`;
      }

      if (date) {
        params.push(date);
        whereClause += ` AND created_at::date = $${params.length}::date`;
      }

      if (search) {
        params.push(`%${search.trim()}%`);
        whereClause += ` AND (invoice_number ILIKE $${params.length} OR customer_phone ILIKE $${params.length} OR customer_name ILIKE $${params.length} OR employee_code ILIKE $${params.length})`;
      }

      params.push(parseInt(limit) || 100);
      const limitParam = `$${params.length}`;

      const salesRes = await db.query(`
        SELECT *
        FROM public.pharma_pos_sales
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT ${limitParam}
      `, params);

      res.json({
        success: true,
        sales: salesRes.rows
      });
    } catch (err) {
      console.warn('[POS Sales Query Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. استرجاع وحفظ سياسات الخصم والبروموكود للمالك (POS Discounts & Promo Codes API)
  app.get('/api/pos/discounts/config', async (req, res) => {
    try {
      const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pos_discount_settings'");
      const config = sRes.rows[0]?.value_data || null;
      res.json({ success: true, config });
    } catch (err) {
      console.warn('[Get Discount Config Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/pos/discounts/config', async (req, res) => {
    try {
      const { config } = req.body || {};
      if (!config) return res.status(400).json({ success: false, error: 'بيانات الإعدادات مفقودة' });

      await db.query(`
        INSERT INTO public.app_settings (key_name, value_data, updated_at)
        VALUES ('pos_discount_settings', $1, CURRENT_TIMESTAMP)
        ON CONFLICT (key_name) DO UPDATE SET
          value_data = EXCLUDED.value_data,
          updated_at = CURRENT_TIMESTAMP;
      `, [JSON.stringify(config)]);

      res.json({ success: true, message: 'تم حفظ وتحديث سياسات الخصم والبروموكود بنجاح' });
    } catch (err) {
      console.warn('[Save Discount Config Error]:', err.message);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 🌟 [OUTSTOCK AI SUITE]: المنظومات الذكية الأربعة
  // ───────────────────────────────────────────────────────────────────────────

  // 1. فحص وقراءة صورة الروشتة والأدوية بالرؤية الحاسوبية (Gemini Vision OCR Reader)
  app.post('/api/outstock/ai/scan-prescription', authMiddleware, async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg' } = req.body || {};
      if (!imageBase64) {
        return res.status(400).json({ success: false, error: 'صورة الروشتة أو علبة الدواء مطلوبة للفحص' });
      }

      // جلب مفتاح Gemini API من قاعدة البيانات أو البيئة
      let apiKey = process.env.GEMINI_API_KEY || '';
      try {
        const cfgRes = await db.query("SELECT config_value FROM public.developer_system_config WHERE config_key = 'main_config'");
        if (cfgRes.rows.length > 0 && cfgRes.rows[0].config_value?.gemini_api_key) {
          apiKey = cfgRes.rows[0].config_value.gemini_api_key;
        }
      } catch (err) { console.warn("⚠️ [Outstock Audit Warn]:", err.message); /* intentional: non-fatal */ }

      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: 'مفتاح Google Gemini API غير مضبوط بالسيرفر. يرجى تفعيله من بوابة المطور.'
        });
      }

      let cleanBase64 = imageBase64;
      let detectedMime = mimeType;
      if (cleanBase64.includes(';base64,')) {
        const parts = cleanBase64.split(';base64,');
        detectedMime = parts[0].replace('data:', '') || mimeType;
        cleanBase64 = parts[1];
      }

      const promptText = `أنت خبير صيدلي واستشاري قراءة وتدقيق الروشتات الطبية المكتوبة بخط اليد وعلب ومستحضرات الأدوية والتجميل.
قم بفحص هذه الصورة واستخراج كافة أسماء الأدوية والمستحضرات المكتوبة فيها بدقة عالية جداً.
فك شفرة خط يد الطبيب واعتمد أسماء الأدوية المتداولة في السوق المصري والعربي.
أرجع النتيجة حصراً بصيغة JSON التالية الصالحة مباشرة لـ JSON.parse وبدون أي علامات markdown إضافية:
{
  "patientName": "اسم المريض إن وجد بالروشتة أو null",
  "doctorSpecialty": "تخصص الطبيب أو العيادة إن وجد أو null",
  "notes": "أي تشخيص أو تعليمات عامة مدونة",
  "items": [
    {
      "medicationName": "اسم الصنف التجاري أو العلمي الصحيح بالإنجليزية أو العربية",
      "form": "أقراص أو كبسولات أو شراب أو مرهم أو حقن أو قطرة أو كريم أو لوشن",
      "dosageInstructions": "طريقة الاستخدام والجرعة إن وجدت مثلا: قرص بعد الأكل كل 12 ساعة",
      "quantity": 1,
      "itemType": "medication"
    }
  ]
}
إذا كان الصنف مستحضر تجميل أو شامبو أو غسول بشرة أو واقي شمس، اجعل itemType قيمته "cosmetics"، وإلا اجعلها "medication".`;

      const candidateModels = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
      let lastErr = null;
      let parsedData = null;

      for (const model of candidateModels) {
        try {
          const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const bodyPayload = {
            contents: [
              {
                parts: [
                  { text: promptText },
                  {
                    inlineData: {
                      mimeType: detectedMime,
                      data: cleanBase64
                    }
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: "application/json"
            }
          };

          const apiResp = await fetch(geminiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload)
          });

          if (!apiResp.ok) {
            const errTxt = await apiResp.text();
            lastErr = new Error(`Gemini ${model} HTTP ${apiResp.status}: ${errTxt.slice(0, 120)}`);
            continue;
          }

          const resJson = await apiResp.json();
          const rawText = resJson?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (rawText) {
            let sanitized = rawText.trim();
            if (sanitized.startsWith('```json')) sanitized = sanitized.replace(/^```json/, '').replace(/```$/, '').trim();
            else if (sanitized.startsWith('```')) sanitized = sanitized.replace(/^```/, '').replace(/```$/, '').trim();
            parsedData = JSON.parse(sanitized);
            break;
          }
        } catch (e) {
          lastErr = e;
        }
      }

      if (!parsedData || !Array.isArray(parsedData.items)) {
        throw new Error(lastErr?.message || 'لم يتمكن الذكاء الاصطناعي من استخراج أدوية من الصورة');
      }

      res.json({
        success: true,
        patientName: parsedData.patientName || null,
        doctorSpecialty: parsedData.doctorSpecialty || null,
        notes: parsedData.notes || '',
        items: parsedData.items,
        detectedCount: parsedData.items.length
      });
    } catch (err) {
      console.warn('[Gemini Vision OCR Error]:', err.message);
      res.status(500).json({ success: false, error: `فشل فحص الروشتة بالذكاء الاصطناعي: ${err.message}` });
    }
  });

  // 2. اقتراح الفروع المتوفر بها رصيد للصنف للتحويل الفوري (Smart Stock Transfer Matcher)
  app.get('/api/outstock/transfer-suggestions', authMiddleware, async (req, res) => {
    try {
      const { medicationName, excludeBranchId } = req.query;
      const cleanMed = String(medicationName || '').trim();
      if (!cleanMed || cleanMed.length < 2) {
        return res.json({ success: true, matches: [] });
      }

      // تجهيز مصطلحات البحث الذكية لدعم الأسماء المركبة (عربي / إنجليزي / الاسم الأساسي بدون تفاصيل العبوة)
      const searchTerms = new Set();
      searchTerms.add(cleanMed);

      // استخراج الاسم قبل الأقواس (مثلاً: "بوننا 3 - 10 اكياس" من "بوننا 3 - 10 اكياس (bonna 3 - 10 sachets)")
      const parenMatch = cleanMed.match(/^([^(]+)\s*\(([^)]+)\)/);
      if (parenMatch) {
        const beforeParen = parenMatch[1].trim();
        const insideParen = parenMatch[2].trim();
        if (beforeParen.length >= 2) searchTerms.add(beforeParen);
        if (insideParen.length >= 2) searchTerms.add(insideParen);
      }

      // استخراج الاسم الأساسي قبل الشرطة (مثلاً: "بوننا 3" من "بوننا 3 - 10 اكياس")
      const dashParts = cleanMed.split(/\s*[-–—]\s*/);
      if (dashParts.length > 1 && dashParts[0].trim().length >= 2) {
        searchTerms.add(dashParts[0].trim());
      }

      const termConditions = [];
      const params = [];
      let paramIdx = 1;

      for (const term of searchTerms) {
        const sanitized = term.replace(/[%_]/g, ' ').replace(/\s+/g, ' ').trim();
        if (sanitized.length >= 2) {
          termConditions.push(`s.medication_name ILIKE $${paramIdx}`);
          params.push(`%${sanitized}%`);
          paramIdx++;

          // مطابقة عكسية إذا كان اسم الصنف في المخزون أقصر وموجوداً داخل جملة البحث
          if (sanitized.length >= 4) {
            termConditions.push(`($${paramIdx} ILIKE ('%' || TRIM(s.medication_name) || '%') AND LENGTH(TRIM(s.medication_name)) >= 3)`);
            params.push(sanitized);
            paramIdx++;
          }
        }
      }

      if (termConditions.length === 0) {
        return res.json({ success: true, matches: [] });
      }

      let query = `
        SELECT 
          s.id,
          s.branch_id,
          COALESCE(b.name, s.branch_id) as branch_name,
          s.medication_name,
          s.unit_type,
          s.available_quantity,
          COALESCE(NULLIF(s.unit_price, 0), m.unit_price, m.public_price, 0.00) as unit_price,
          s.updated_at
        FROM public.outstock_branch_stock s
        LEFT JOIN public.outstock_branches b ON s.branch_id = b.id
        LEFT JOIN public.outstock_medications m ON (
          LOWER(TRIM(m.trade_name_ar)) = LOWER(TRIM(s.medication_name))
          OR LOWER(TRIM(m.trade_name_en)) = LOWER(TRIM(s.medication_name))
        )
        WHERE (${termConditions.join(' OR ')})
          AND s.available_quantity > 0
      `;

      if (excludeBranchId && String(excludeBranchId).trim()) {
        params.push(String(excludeBranchId).trim());
        query += ` AND s.branch_id <> $${paramIdx}`;
        paramIdx++;
      }

      query += ` ORDER BY s.available_quantity DESC LIMIT 6`;

      const result = await db.query(query, params);
      res.json({
        success: true,
        matches: result.rows.map(r => ({
          branch_id: r.branch_id,
          branch_name: r.branch_name,
          branchId: r.branch_id,
          branchName: r.branch_name,
          medication_name: r.medication_name,
          medicationName: r.medication_name,
          available_quantity: parseInt(r.available_quantity, 10),
          availableQuantity: parseInt(r.available_quantity, 10),
          unit_price: parseFloat(Number(r.unit_price || 0).toFixed(2)),
          unitPrice: parseFloat(Number(r.unit_price || 0).toFixed(2)),
          unit_type: r.unit_type || 'علبة',
          unitType: r.unit_type || 'علبة'
        }))
      });
    } catch (err) {
      console.warn('⚠️ [Transfer Suggestions Error]:', err.message);
      res.status(500).json({ success: false, error: err.message, matches: [] });
    }
  });

  // 3. التنبؤ الاستباقي بنواقص الأدوية ومعدل السحب (AI Predictive Restocking)
  app.get('/api/outstock/predictive/restock-suggestions', authMiddleware, async (req, res) => {
    try {
      const { branchId, limit = 40 } = req.query;

      // أ) تحليل استهلاك النواقص والطلبات للفرع خلال آخر 30 يوماً
      let demandSql = `
        SELECT 
          TRIM(i.medication_name) as medication_name,
          COALESCE(i.item_type, 'medication') as item_type,
          COALESCE(i.unit_type, 'علبة') as unit_type,
          COUNT(i.id) as request_count,
          SUM(COALESCE(i.quantity, 1)) as total_units_requested,
          MAX(o.created_at) as last_requested_at
        FROM public.outstock_order_items i
        JOIN public.outstock_orders o ON i.order_id = o.id
        WHERE o.created_at >= CURRENT_DATE - INTERVAL '30 days'
      `;
      const demandParams = [];
      if (branchId && branchId !== 'all') {
        demandParams.push(branchId);
        demandSql += ` AND (o.branch_id = $1 OR o.delivery_target_branch_id = $1)`;
      }
      demandSql += ` GROUP BY TRIM(i.medication_name), COALESCE(i.item_type, 'medication'), COALESCE(i.unit_type, 'علبة') ORDER BY total_units_requested DESC LIMIT 150`;

      const demandRes = await db.query(demandSql, demandParams);
      if (demandRes.rows.length === 0) {
        return res.json({ success: true, suggestions: [], summary: { totalCritical: 0, totalHigh: 0, totalModerate: 0 } });
      }

      // ب) فحص الرصيد الحالي المتوفر في مخزون الفرع لكل صنف
      const medNames = demandRes.rows.map(r => r.medication_name);
      let stockSql = `
        SELECT 
          TRIM(medication_name) as medication_name,
          SUM(available_quantity) as current_stock,
          COALESCE(AVG(unit_price), 0.00) as avg_price
        FROM public.outstock_branch_stock
        WHERE TRIM(medication_name) = ANY($1)
      `;
      const stockParams = [medNames];
      if (branchId && branchId !== 'all') {
        stockParams.push(branchId);
        stockSql += ` AND branch_id = $2`;
      }
      stockSql += ` GROUP BY TRIM(medication_name)`;
      const stockRes = await db.query(stockSql, stockParams);
      const stockMap = new Map();
      stockRes.rows.forEach(r => {
        stockMap.set(r.medication_name.toLowerCase(), {
          stock: parseInt(r.current_stock || 0, 10),
          price: parseFloat(Number(r.avg_price || 0).toFixed(2))
        });
      });

      // ج) حساب معدل السحب اليومي وتوقع الأيام المتبقية
      const suggestions = [];
      demandRes.rows.forEach(row => {
        const medKey = row.medication_name.toLowerCase();
        const currentStockData = stockMap.get(medKey) || { stock: 0, price: 0 };
        const currentStock = currentStockData.stock;
        const totalUnits = parseInt(row.total_units_requested || 1, 10);
        const dailyBurnRate = totalUnits / 30;

        const daysRemaining = dailyBurnRate > 0 ? Math.floor(currentStock / dailyBurnRate) : 999;

        if (daysRemaining <= 7 || currentStock === 0) {
          let urgency = 'MODERATE';
          if (currentStock === 0 || daysRemaining <= 1) {
            urgency = 'CRITICAL';
          } else if (daysRemaining <= 3) {
            urgency = 'HIGH';
          }

          const suggestedReorderQty = Math.max(3, Math.ceil(dailyBurnRate * 14));

          suggestions.push({
            medicationName: row.medication_name,
            itemType: row.item_type,
            unitType: row.unit_type,
            currentStock,
            monthlyDemand: totalUnits,
            dailyBurnRate: parseFloat(dailyBurnRate.toFixed(2)),
            daysRemaining,
            urgency,
            suggestedReorderQty,
            estimatedUnitPrice: currentStockData.price,
            lastRequestedAt: row.last_requested_at
          });
        }
      });

      const urgencyScore = { CRITICAL: 0, HIGH: 1, MODERATE: 2 };
      suggestions.sort((a, b) => {
        if (urgencyScore[a.urgency] !== urgencyScore[b.urgency]) {
          return urgencyScore[a.urgency] - urgencyScore[b.urgency];
        }
        return a.daysRemaining - b.daysRemaining;
      });

      res.json({
        success: true,
        suggestions: suggestions.slice(0, parseInt(limit, 10)),
        summary: {
          totalCritical: suggestions.filter(s => s.urgency === 'CRITICAL').length,
          totalHigh: suggestions.filter(s => s.urgency === 'HIGH').length,
          totalModerate: suggestions.filter(s => s.urgency === 'MODERATE').length
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. تحويل التنبؤ الاستباقي إلى طلب عجز فرع فوري بنقرة واحدة
  app.post('/api/outstock/predictive/convert-to-order', authMiddleware, async (req, res) => {
    try {
      const { branchId, medicationName, quantity, unitType, itemType, pharmacistName } = req.body;
      if (!branchId || !medicationName) {
        return res.status(400).json({ success: false, error: 'الفرع واسم الصنف مطلوبان' });
      }

      const orderId = `ord_pred_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const orderNumber = `PRD-${Date.now().toString().slice(-6)}`;
      const qty = parseInt(quantity || 3, 10);

      // إنشاء الطلب في جدول outstock_orders
      await db.query(`
        INSERT INTO public.outstock_orders (
          id, order_number, branch_id, order_type, order_status,
          responsible_pharmacist, customer_notes, branch_request_reason,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, 'branch', 'pending_procurement',
          $4, 'طلب استباقي آلي بناءً على تنبؤات معدل السحب (AI Predictive Restock)', 'نقص وشيك متوقع بناءً على معدل السحب',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `, [orderId, orderNumber, branchId, pharmacistName || 'النظام الذكي']);

      // إنشاء البند في جدول outstock_order_items
      const itemId = `itm_pred_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      await db.query(`
        INSERT INTO public.outstock_order_items (
          id, order_id, medication_name, quantity, original_quantity,
          unit_type, item_type, item_status, sent_to_procurement_at,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $4,
          $5, $6, 'pending_procurement', CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
      `, [itemId, orderId, medicationName, qty, unitType || 'علبة', itemType || 'medication']);

      if (io) {
        io.emit('outstock:order_created', {
          orderId,
          orderNumber,
          branchId,
          orderType: 'branch',
          isPredictive: true,
          medicationName
        });
      }

      res.json({
        success: true,
        orderId,
        orderNumber,
        message: `تم إنشاء طلب التوريد الاستباقي برقم #${orderNumber} بنجاح وإرساله للمشتريات ⚡`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // مسارات تقارير واتساب المشتريات، تعدد الأرقام، الإكسل الفاخر، والروابط السريعة
  // ══════════════════════════════════════════════════════════════════════════════
  const resolveRequestPublicBase = async (req) => {
    return await resolvePublicAppBaseUrl(db, req);
  };

  app.get('/api/outstock/procurement/whatsapp/recipients', authMiddleware, async (req, res) => {
    try {
      const recipients = await listProcurementRecipients(db);
      res.json({
        success: true,
        recipients,
        canManage: canManageProcurementRecipients(req.outstockUser)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/recipients', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({
          success: false,
          error: 'غير مصرح — إضافة وإدارة أرقام مدير وفريق المشتريات متاحة للمالك ومدير المشتريات فقط 🔒'
        });
      }
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const result = await upsertProcurementRecipient(db, req.body || {}, actorName);
      broadcastOutstock('outstock:procurement_wa_recipients_updated', { configRevision: result.configRevision });
      res.json({ success: true, ...result, message: 'تم حفظ رقم المشتريات بنجاح ✅' });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/procurement/whatsapp/recipients/:id', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح — التعديل متاح للمالك ومدير المشتريات فقط 🔒' });
      }
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const result = await upsertProcurementRecipient(db, { ...(req.body || {}), id: req.params.id }, actorName);
      broadcastOutstock('outstock:procurement_wa_recipients_updated', { configRevision: result.configRevision });
      res.json({ success: true, ...result, message: 'تم تحديث بيانات الرقم بنجاح ✅' });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/outstock/procurement/whatsapp/recipients/:id', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح — الحذف متاح للمالك ومدير المشتريات فقط 🔒' });
      }
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const result = await deleteProcurementRecipient(db, req.params.id, actorName);
      broadcastOutstock('outstock:procurement_wa_recipients_updated', { configRevision: result.configRevision });
      res.json({ success: true, ...result, message: 'تم حذف الرقم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/recipients/:id/send-help', authMiddleware, async (req, res) => {
    try {
      const recipients = await listProcurementRecipients(db);
      const rcp = recipients.find((r) => String(r.id) === String(req.params.id));
      if (!rcp) return res.status(404).json({ success: false, error: 'المستلم غير موجود' });
      const tplCfg = await getOutstockTemplatesConfigFromDb(db);
      const helpMsg = buildProcurementCommandsHelpMessage(rcp, tplCfg);
      const sendRes = await sendProcurementGatewayMessage({ phone: rcp.phone, message: helpMsg });
      if (!sendRes.success) {
        return res.status(503).json({ success: false, error: sendRes.error || 'تعذر إرسال رسالة الأوامر' });
      }
      res.json({ success: true, message: `تم إرسال دليل أوامر الواتساب إلى ${rcp.label} بنجاح ✅` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/reports/preview', authMiddleware, async (req, res) => {
    try {
      const rawFilters = req.body || {};
      const filters = resolveProcurementReportFilters(rawFilters.reportType || 'custom', rawFilters);
      const actorScope = buildProcurementReportActorScope(req.outstockUser, filters.category || filters.itemType);
      const reportData = await compileProcurementBranchOrdersReport(db, filters, actorScope);
      const previewChunks = await formatProcurementReportWhatsAppChunks(db, reportData, {
        splitByStatus: Boolean(filters.splitByStatus),
        includeDeficienciesMessage: Boolean(filters.includeDeficiencies),
        includeIndividualBranchList: Boolean(filters.includeIndividualBranchList),
        individualOnly: Boolean(filters.individualOnly),
        deficienciesOnly: Boolean(filters.deficienciesOnly),
        batchCode: 'PREVIEW'
      });
      const publicBaseUrl = await resolveRequestPublicBase(req);
      res.json({
        success: true,
        summary: reportData.summary,
        branchScopeLabel: reportData.branchScopeLabel,
        categoryScopeLabel: reportData.categoryScopeLabel,
        previewChunks,
        deficienciesCount: reportData.deficiencies.length,
        publicBaseUrl
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/reports/export-excel', authMiddleware, async (req, res) => {
    try {
      const rawFilters = req.body || {};
      const filters = resolveProcurementReportFilters(rawFilters.reportType || 'custom', rawFilters);
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'إدارة المشتريات');
      const actorScope = buildProcurementReportActorScope(req.outstockUser, filters.category || filters.itemType);
      const reportData = await compileProcurementBranchOrdersReport(db, filters, actorScope);
      const excelRes = await buildProcurementReportExcelBuffer(reportData, {
        actorName,
        splitByStatus: filters.splitByStatus !== false,
        includeDeficienciesSheet: Boolean(filters.includeDeficiencies),
        includeIndividualSheet: filters.includeIndividualExcelSheet !== false,
        deficienciesOnly: Boolean(filters.deficienciesOnly)
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${excelRes.fileName}"`);
      res.send(excelRes.buffer);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/reports/send', authMiddleware, async (req, res) => {
    try {
      const { filters = {}, format = 'both', recipientIds = [], customPhones = [] } = req.body || {};
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'إدارة المشتريات');
      const result = await dispatchProcurementReportBundle(db, {
        filters,
        format,
        recipientIds,
        customPhones,
        source: 'manual_ui',
        actorName,
        baseUrl: await resolveRequestPublicBase(req)
      });
      if (!result.success && (!result.results || result.results.length === 0)) {
        return res.status(400).json(result);
      }
      res.json({
        success: result.success,
        results: result.results,
        message: result.success
          ? 'تم إرسال تقرير طلبات الفروع والإكسل عبر الواتساب بنجاح ✅'
          : 'تعذر إرسال التقرير للأرقام المختارة (تحقق من اتصال خادم الواتساب)'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── إعدادات التحكم في بوت وأوامر الواتساب للمشتريات وقائمة الأوامر ──────────
  app.get('/api/outstock/procurement/whatsapp/bot-settings', authMiddleware, async (req, res) => {
    try {
      const settings = await getProcurementWaBotSettings(db, true);
      const publicBaseUrl = await resolveRequestPublicBase(req);
      res.json({
        success: true,
        settings,
        publicBaseUrl,
        canManage: canManageProcurementRecipients(req.outstockUser),
        presets: PROCUREMENT_REPORT_PRESETS
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/procurement/whatsapp/bot-settings', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح — التحكم في بوت المشتريات للمالك ومدير المشتريات فقط 🔒' });
      }
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const settings = await saveProcurementWaBotSettings(db, req.body || {}, actorName);
      broadcastOutstock('outstock:procurement_wa_bot_settings_updated', { settings });
      res.json({ success: true, settings, message: '✅ تم حفظ إعدادات التحكم في بوت ورسائل المشتريات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/procurement/whatsapp/commands-catalog', authMiddleware, async (req, res) => {
    try {
      const settings = await getProcurementWaBotSettings(db);
      res.json({
        success: true,
        catalog: getProcurementCommandsCatalog(),
        settings,
        canManage: canManageProcurementRecipients(req.outstockUser)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── قوالب تقارير المشتريات الخاصة بمدير المشتريات (تفعيل/إزالة أجزاء + حفظ + استعادة الأصل) ──
  app.get('/api/outstock/procurement/whatsapp/report-templates', authMiddleware, async (req, res) => {
    try {
      const config = await getOutstockTemplatesConfigFromDb(db, true);
      const catalog = OUTSTOCK_TEMPLATE_CATALOG.filter((t) => PROCUREMENT_CONTROLLED_TEMPLATE_KEYS.includes(t.key));
      res.json({
        success: true,
        catalog,
        config,
        canManage: canManageProcurementRecipients(req.outstockUser)
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/outstock/procurement/whatsapp/report-templates', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح — تعديل قوالب تقارير المشتريات للمالك ومدير المشتريات فقط 🔒' });
      }
      const { templateKey, text, enabled = true, parts = null } = req.body || {};
      if (!templateKey || !PROCUREMENT_CONTROLLED_TEMPLATE_KEYS.includes(templateKey)) {
        return res.status(400).json({ success: false, error: 'مفتاح القالب غير مسموح بتعديله من هذه الشاشة' });
      }
      const current = await getOutstockTemplatesConfigFromDb(db, true);
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const existingEntry = current.templates?.[templateKey] || {};
      const nextRaw = {
        configRevision: Number(current.configRevision || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actorName,
        templates: {
          ...current.templates,
          [templateKey]: {
            key: templateKey,
            text: typeof text === 'string' && text.trim() ? text : existingEntry.text,
            enabled: enabled !== false,
            parts: parts && typeof parts === 'object' ? parts : (existingEntry.parts || {}),
            updatedAt: new Date().toISOString()
          }
        }
      };

      const normalized = normalizeOutstockTemplatesConfig(nextRaw);
      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('outstock_whatsapp_templates', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(normalized)]);
      invalidateOutstockTemplatesCache();
      broadcastOutstock('outstock:templates_updated', { config: normalized });
      res.json({ success: true, config: normalized, message: '✅ تم حفظ قالب التقرير وتفعيل أجزائه بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/report-templates/reset', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      const { templateKey = null } = req.body || {};
      if (templateKey && !PROCUREMENT_CONTROLLED_TEMPLATE_KEYS.includes(templateKey)) {
        return res.status(400).json({ success: false, error: 'مفتاح القالب غير مسموح' });
      }
      const current = await getOutstockTemplatesConfigFromDb(db, true);
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const nextTemplates = { ...current.templates };
      if (templateKey) {
        delete nextTemplates[templateKey];
      } else {
        PROCUREMENT_CONTROLLED_TEMPLATE_KEYS.forEach((k) => { delete nextTemplates[k]; });
      }
      const normalized = normalizeOutstockTemplatesConfig({
        configRevision: Number(current.configRevision || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actorName,
        templates: nextTemplates
      });
      await db.query(`
        INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
        VALUES ('outstock_whatsapp_templates', $1::jsonb, CURRENT_TIMESTAMP)
        ON CONFLICT (setting_key) DO UPDATE SET
          setting_value = EXCLUDED.setting_value,
          updated_at = CURRENT_TIMESTAMP
      `, [JSON.stringify(normalized)]);
      invalidateOutstockTemplatesCache();
      broadcastOutstock('outstock:templates_updated', { config: normalized });
      res.json({ success: true, config: normalized, message: '🔄 تم استعادة القالب الأصلي بجميع أجزائه الافتراضية بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/outstock/procurement/whatsapp/schedules', authMiddleware, async (req, res) => {
    try {
      const schedules = await listProcurementSchedules(db);
      res.json({ success: true, schedules });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/schedules', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح — إدارة الجدولة للمالك ومدير المشتريات فقط' });
      }
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const schedules = await upsertProcurementSchedule(db, req.body || {}, actorName);
      res.json({ success: true, schedules, message: 'تم حفظ الجدولة التلقائية بنجاح ⏰' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/outstock/procurement/whatsapp/schedules/:id/run-now', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      const schedules = await listProcurementSchedules(db);
      const sch = schedules.find((s) => String(s.id) === String(req.params.id));
      if (!sch) return res.status(404).json({ success: false, error: 'الجدولة غير موجودة' });
      const actorName = await resolveEmployeeCleanName(db, req.outstockUser, 'مدير المشتريات');
      const schFilters = resolveProcurementReportFilters(
        sch.report_type || sch.filters_json?.reportType || 'all_active_orders',
        sch.filters_json || {}
      );
      const dispRes = await dispatchProcurementReportBundle(db, {
        filters: schFilters,
        format: sch.output_format || 'both',
        recipientIds: Array.isArray(sch.recipient_ids) ? sch.recipient_ids : [],
        source: 'scheduled_manual_run',
        actorName: `تشغيل يدوي (${sch.name} - ${actorName})`,
        baseUrl: await resolveRequestPublicBase(req)
      });
      res.json({
        success: dispRes.success,
        results: dispRes.results,
        message: dispRes.success ? `✅ تم تشغيل جدولة "${sch.name}" وإرسال التقرير بنجاح` : '⚠️ تعذر إرسال التقرير'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/outstock/procurement/whatsapp/schedules/:id', authMiddleware, async (req, res) => {
    try {
      if (!canManageProcurementRecipients(req.outstockUser)) {
        return res.status(403).json({ success: false, error: 'غير مصرح' });
      }
      const schedules = await deleteProcurementSchedule(db, req.params.id);
      res.json({ success: true, schedules });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // بوابة استقبال أوامر وقرارات الواتساب الواردة من whatsapp-server.js
  app.post('/api/outstock/whatsapp/inbound-decision', async (req, res) => {
    try {
      const { senderPhone, senderLid, quotedMessageId, message } = req.body || {};
      const botRes = await handleIncomingProcurementWhatsAppCommand(
        db,
        io,
        { senderPhone, senderLid, quotedMessageId, message },
        {
          baseUrl: await resolveRequestPublicBase(req),
          executeSingleItemProcurementAction,
          sendProcurementDecisionWhatsAppToBranch,
          getDrugEyeSubstitutes
        }
      );
      res.json({ success: true, ...botRes });
    } catch (err) {
      res.status(500).json({ success: false, handled: false, error: err.message });
    }
  });

  // عرض بطاقة القرار التفاعلية (GET غير مُغيّر للحالة لحمايتها من معاينة الروابط)
  app.get('/api/outstock/wa-action/view/:token', async (req, res) => {
    try {
      const html = await renderProcurementMagicActionHtml(db, req.params.token, { getDrugEyeSubstitutes });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err) {
      res.status(500).send(`تعذر تحميل البطاقة: ${err.message}`);
    }
  });

  // جلب بدائل Drug Eye للصنف داخل بطاقة القرار السريع (مقيد بتوكن صالح)
  app.get('/api/outstock/wa-action/substitutes/:token', async (req, res) => {
    try {
      const tokHash = crypto.createHash('sha256').update(String(req.params.token || '').trim()).digest('hex');
      const tRes = await db.query('SELECT id, expires_at, status FROM public.outstock_procurement_wa_tokens WHERE token_hash = $1 LIMIT 1', [tokHash]);
      if (tRes.rows.length === 0) return res.status(404).json({ success: false, error: 'رابط غير صالح' });
      const med = String(req.query.med || '').trim();
      if (!med) return res.json({ success: true, substitutes: [] });
      const subRes = await getDrugEyeSubstitutes(db, med);
      res.json({ success: true, substitutes: Array.isArray(subRes?.substitutes) ? subRes.substitutes.slice(0, 5) : [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تنفيذ القرار من البطاقة التفاعلية عبر POST ذري
  app.post('/api/outstock/wa-action/execute', async (req, res) => {
    try {
      const { token, pin = '', actions = [] } = req.body || {};
      if (!token) return res.status(400).json({ success: false, error: 'التوكن مطلوب' });
      const tokHash = crypto.createHash('sha256').update(String(token).trim()).digest('hex');
      const tRes = await db.query('SELECT * FROM public.outstock_procurement_wa_tokens WHERE token_hash = $1 LIMIT 1', [tokHash]);
      if (tRes.rows.length === 0) return res.status(404).json({ success: false, error: 'رابط غير صالح' });
      const tok = tRes.rows[0];
      if (new Date(tok.expires_at).getTime() < Date.now() && tok.status === 'active') {
        return res.status(410).json({ success: false, error: 'انتهت صلاحية رابط القرار السريع' });
      }
      const execRes = await executeProcurementDecisionsAtomic(
        db,
        io,
        {
          actions,
          via: 'wa_magic_link',
          tokenRow: tok,
          pin
        },
        { executeSingleItemProcurementAction, sendProcurementDecisionWhatsAppToBranch }
      );
      if (!execRes.success) {
        return res.status(execRes.alreadyDecided ? 409 : 400).json(execRes);
      }
      res.json(execRes);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 10. تقرير مبيعات وأداء الموظفين الدقيق من الخادم (بدون حد الـ 1000 سجل) ──
  app.get('/api/outstock/reports/employee-sales', authMiddleware, async (req, res) => {
    try {
      const user = req.outstockUser;
      const isAllowed = user?.role === 'owner' || user?.role === 'procurement_manager' || user?.role === 'admin' || user?.isOwner;
      if (!isAllowed) {
        return res.status(403).json({ success: false, error: 'غير مصرح - هذا التقرير متاح للمالك والإدارة العليا' });
      }

      const { dateFrom, dateTo, branchId } = req.query;
      const params = [];
      let whereClause = `COALESCE(o.order_type, 'customer') <> 'branch' AND o.order_status NOT IN ('cancelled', 'returned', 'all_returned')`;

      if (branchId && String(branchId).toLowerCase() !== 'all') {
        params.push(branchId);
        whereClause += ` AND o.branch_id = $${params.length}`;
      }
      if (dateFrom) {
        params.push(dateFrom);
        whereClause += ` AND (o.created_at AT TIME ZONE 'Africa/Cairo')::date >= $${params.length}::date`;
      }
      if (dateTo) {
        params.push(dateTo);
        whereClause += ` AND (o.created_at AT TIME ZONE 'Africa/Cairo')::date <= $${params.length}::date`;
      }

      const ordersRes = await db.query(`
        SELECT o.id, o.order_number, o.branch_id, b.name as branch_name,
               COALESCE(NULLIF(TRIM(o.created_by_employee_code), ''), 'UNASSIGNED') as emp_code,
               COALESCE(NULLIF(TRIM(o.created_by_employee_name), ''), o.responsible_pharmacist, 'غير مسجل') as emp_name,
               o.order_status, o.total_amount, o.net_amount, o.paid_amount, o.remaining_amount,
               o.customer_id, c.full_name as customer_name, c.whatsapp_phone as customer_phone,
               o.created_at,
               COALESCE((
                 SELECT json_agg(json_build_object(
                   'id', oi.id,
                   'medication_name', oi.medication_name,
                   'quantity', oi.quantity,
                   'unit_type', oi.unit_type,
                   'unit_price', oi.unit_price,
                   'item_status', oi.item_status
                 ))
                 FROM public.outstock_order_items oi
                 WHERE oi.order_id = o.id
               ), '[]'::json) as items
        FROM public.outstock_orders o
        LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
        LEFT JOIN public.outstock_customers c ON o.customer_id = c.id
        WHERE ${whereClause}
        ORDER BY o.created_at DESC
        LIMIT 5000
      `, params);

      const empMap = new Map();
      let grandOrders = 0;
      let grandDelivered = 0;
      let grandNetSales = 0;
      let grandCollected = 0;

      for (const ord of ordersRes.rows || []) {
        const key = `${ord.emp_code}::${ord.emp_name}`;
        if (!empMap.has(key)) {
          empMap.set(key, {
            empCode: ord.emp_code,
            empName: ord.emp_name,
            branchNames: new Set(),
            totalOrders: 0,
            deliveredOrders: 0,
            pendingOrders: 0,
            totalGrossSales: 0,
            totalNetSales: 0,
            totalPaidCollected: 0,
            totalRemaining: 0,
            orders: []
          });
        }
        const agg = empMap.get(key);
        if (ord.branch_name) agg.branchNames.add(ord.branch_name);
        const gross = parseFloat(ord.total_amount || 0);
        const net = parseFloat(ord.net_amount || ord.total_amount || 0);
        const paid = parseFloat(ord.paid_amount || 0);
        const rem = parseFloat(ord.remaining_amount || 0);
        const isDeliv = ord.order_status === 'delivered' || ord.order_status === 'partially_delivered';

        agg.totalOrders += 1;
        if (isDeliv) agg.deliveredOrders += 1;
        else agg.pendingOrders += 1;
        agg.totalGrossSales += gross;
        agg.totalNetSales += net;
        agg.totalPaidCollected += paid;
        agg.totalRemaining += rem;
        agg.orders.push(ord);

        grandOrders += 1;
        if (isDeliv) grandDelivered += 1;
        grandNetSales += net;
        grandCollected += paid;
      }

      const employees = Array.from(empMap.values())
        .map(e => ({
          empCode: e.empCode,
          empName: e.empName,
          branches: Array.from(e.branchNames),
          totalOrders: e.totalOrders,
          deliveredOrders: e.deliveredOrders,
          pendingOrders: e.pendingOrders,
          deliveryRate: e.totalOrders > 0 ? Math.round((e.deliveredOrders / e.totalOrders) * 100) : 0,
          totalGrossSales: Number(e.totalGrossSales.toFixed(2)),
          totalNetSales: Number(e.totalNetSales.toFixed(2)),
          totalPaidCollected: Number(e.totalPaidCollected.toFixed(2)),
          totalRemaining: Number(e.totalRemaining.toFixed(2)),
          orders: e.orders
        }))
        .sort((a, b) => b.totalNetSales - a.totalNetSales);

      res.json({
        success: true,
        employees,
        summary: {
          employeesCount: employees.length,
          totalOrders: grandOrders,
          deliveredOrders: grandDelivered,
          totalNetSales: Number(grandNetSales.toFixed(2)),
          totalPaidCollected: Number(grandCollected.toFixed(2))
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 11. توصيات التوازن وإعادة توزيع المخزون الراكد بين الفروع (Strategic Rebalancing) ──
  app.get('/api/outstock/reports/rebalance-suggestions', authMiddleware, async (req, res) => {
    try {
      const sugRes = await db.query(`
        SELECT
          s.branch_id as from_branch_id,
          fb.name as from_branch_name,
          s.medication_name,
          s.unit_type,
          s.available_quantity as surplus_qty,
          s.unit_price,
          o.branch_id as to_branch_id,
          tb.name as to_branch_name,
          COUNT(oi.id) as needed_orders_count,
          COALESCE(SUM(oi.quantity), 0) as needed_qty
        FROM public.outstock_branch_stock s
        JOIN public.outstock_branches fb ON s.branch_id = fb.id
        JOIN public.outstock_order_items oi
          ON LOWER(TRIM(oi.medication_name)) = LOWER(TRIM(s.medication_name))
          AND COALESCE(oi.unit_type, 'pack') = COALESCE(s.unit_type, 'pack')
        JOIN public.outstock_orders o ON oi.order_id = o.id
        JOIN public.outstock_branches tb ON o.branch_id = tb.id
        WHERE s.available_quantity > 0
          AND o.branch_id <> s.branch_id
          AND COALESCE(oi.pruned_from_bill, false) = false
          AND oi.item_status IN ('pending', 'pending_procurement', 'in_preparation')
          AND o.order_status NOT IN ('delivered', 'cancelled', 'returned', 'all_returned')
        GROUP BY s.branch_id, fb.name, s.medication_name, s.unit_type, s.available_quantity, s.unit_price, o.branch_id, tb.name
        ORDER BY needed_qty DESC, s.available_quantity DESC
        LIMIT 50
      `);

      res.json({
        success: true,
        suggestions: sugRes.rows || []
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}

// ── دوال مساعدة لإعادة الحساب وتحديث حالات الطلبات ─────────────────────────
async function updateOrderStatusByItems(db, orderId) {
  try {
    const itemsRes = await db.query(
      'SELECT item_status, pruned_from_bill FROM public.outstock_order_items WHERE order_id = $1',
      [orderId]
    );
    const allItems = itemsRes.rows;
    if (allItems.length === 0) return;

    const orderRes = await db.query(
      'SELECT paid_amount, order_status FROM public.outstock_orders WHERE id = $1',
      [orderId]
    );
    if (orderRes.rows.length === 0) return;
    const curOrder = orderRes.rows[0];
    const currentPaid = parseFloat(curOrder.paid_amount || 0);

    const anyDelivered = allItems.some(i => i.item_status === 'delivered');
    const allDeliveredStrict = allItems.length > 0 && allItems.every(i => i.item_status === 'delivered' || i.item_status === 'returned');
    const hasUnavailable = allItems.some(i => i.pruned_from_bill || i.item_status === 'unavailable_in_market' || i.item_status === 'unavailable');
    const hasInPreparation = allItems.some(i => !i.pruned_from_bill && i.item_status === 'in_preparation');
    const hasPending = allItems.some(i => !i.pruned_from_bill && (i.item_status === 'pending' || !i.item_status || i.item_status === 'pending_procurement'));
    const hasAvailable = allItems.some(i => !i.pruned_from_bill && (i.item_status === 'available_by_procurement' || i.item_status === 'available'));
    const allNonDeliveredCancelled = allItems.every(i => i.item_status === 'delivered' || i.item_status === 'returned' || i.item_status === 'cancelled_by_customer');

    let newStatus = 'pending_procurement';

    if (anyDelivered) {
      if (allDeliveredStrict) {
        // كافة الأصناف في الطلب تم تسليمها للعميل بالفعل
        newStatus = 'delivered';
      } else if (allNonDeliveredCancelled && currentPaid <= 0.01) {
        // الأصناف الأخرى أُلغيت رسمياً بطلب العميل وتمت تسوية واسترداد العربون بالكامل
        newStatus = 'delivered';
      } else {
        // حماية هندسية حاسمة: طالما أن هناك صنفاً لم يُسلَّم (سواء غير متوفر بالسوق، أو قيد التجهيز، أو بانتظار تسوية العربون):
        // يظل الطلب حتماً في حالة 'partially_delivered' ولا يُمسح ولا يُغلق كـ delivered في أي حال من الأحوال
        newStatus = 'partially_delivered';
      }
    } else {
      const anyReturned = allItems.some(i => i.item_status === 'returned');
      const allCancelled = allItems.every(i => i.item_status === 'cancelled_by_customer' || i.item_status === 'returned');
      const validItems = allItems.filter(i => !i.pruned_from_bill && i.item_status !== 'returned' && i.item_status !== 'cancelled_by_customer');

      if (allCancelled) {
        newStatus = 'cancelled';
      } else if (validItems.length === 0) {
        newStatus = anyReturned ? 'returned' : 'all_unavailable';
      } else {
        const allAvailable = validItems.every(i => i.item_status === 'available_by_procurement' || i.item_status === 'available');
        const someAvailable = validItems.some(i => i.item_status === 'available_by_procurement' || i.item_status === 'available');

        if (allAvailable && !hasUnavailable) {
          newStatus = 'ready_for_pickup';
        } else if (someAvailable || hasUnavailable) {
          newStatus = 'partially_available';
        } else if (hasInPreparation) {
          newStatus = 'in_preparation';
        } else {
          newStatus = 'pending_procurement';
        }
      }
    }

    if (newStatus === 'partially_delivered') {
      await db.query(
        'UPDATE public.outstock_orders SET order_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND order_status <> $1',
        [newStatus, orderId]
      );
    } else {
      await db.query(
        'UPDATE public.outstock_orders SET order_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND order_status <> $1 AND order_status <> $3 AND order_status <> $4',
        [newStatus, orderId, 'delivered', 'returned']
      );
    }
  } catch (e) {
    console.warn('[OutStock Update Order Status Warning]:', e.message);
  }
}


function normalizeOutstockUnitType(unitType = 'pack') {
  const clean = String(unitType || 'pack').trim().toLowerCase();
  if (['strip', 'شريط', 'شرائط', 'sub'].includes(clean)) return 'strip';
  return 'pack';
}

async function recordOrderItemEvent(db, {
  orderId,
  itemId,
  branchId = null,
  fromStatus = null,
  toStatus,
  actorName = null,
  actorCode = null,
  notes = null,
  metadata = null
}) {
  if (!orderId || !itemId || !toStatus) return;
  try {
    await db.query(`
      INSERT INTO public.outstock_order_item_events (
        order_id, item_id, branch_id, from_status, to_status, actor_name, actor_code, notes, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, CURRENT_TIMESTAMP)
    `, [
      String(orderId),
      String(itemId),
      branchId ? String(branchId) : null,
      fromStatus ? String(fromStatus) : null,
      String(toStatus),
      actorName ? String(actorName) : null,
      actorCode ? String(actorCode) : null,
      notes ? String(notes) : null,
      metadata ? JSON.stringify(metadata) : null
    ]);
  } catch (evtErr) {
    console.warn('⚠️ [OutStock Item Event Warn]:', evtErr.message);
  }
}

async function adjustBranchStockAtomic(db, {
  branchId,
  medicationName,
  unitType = 'pack',
  deltaAvailable = 0,
  deltaDelivered = 0
}) {
  if (!branchId || !medicationName) return;
  const cleanBranch = String(branchId).trim();
  const cleanMed = String(medicationName).trim();
  const normUnit = normalizeOutstockUnitType(unitType);
  const unitAliases = normUnit === 'strip'
    ? ['strip', 'شريط', 'شرائط', 'sub']
    : ['', 'pack', 'علبة', 'عبوة', 'base'];

  try {
    const upd = await db.query(`
      UPDATE public.outstock_branch_stock
      SET available_quantity = GREATEST(0, available_quantity + $1),
          delivered_quantity = GREATEST(0, delivered_quantity + $2),
          updated_at = CURRENT_TIMESTAMP
      WHERE branch_id = $3
        AND LOWER(TRIM(medication_name)) = LOWER(TRIM($4))
        AND LOWER(TRIM(COALESCE(unit_type, 'pack'))) = ANY($5::text[])
    `, [Math.round(deltaAvailable), Math.round(deltaDelivered), cleanBranch, cleanMed, unitAliases]);

    if (upd.rowCount === 0 && deltaDelivered > 0) {
      const safeBranchTag = cleanBranch.replace(/\D/g, '').slice(-8) || 'br';
      const stockId = `stk_${safeBranchTag}_${crypto.randomBytes(6).toString('hex')}`;
      await db.query(`
        INSERT INTO public.outstock_branch_stock (
          id, branch_id, medication_name, unit_type, available_quantity, delivered_quantity, unit_price, updated_at
        ) VALUES ($1, $2, $3, $4, 0, $5, 0, CURRENT_TIMESTAMP)
        ON CONFLICT (branch_id, medication_name, unit_type) DO UPDATE SET
          delivered_quantity = GREATEST(0, public.outstock_branch_stock.delivered_quantity + EXCLUDED.delivered_quantity),
          updated_at = CURRENT_TIMESTAMP
      `, [stockId, cleanBranch, cleanMed, normUnit, Math.round(deltaDelivered)]);
    }
  } catch (stkErr) {
    console.warn('⚠️ [OutStock Branch Stock Adjust Warn]:', stkErr.message);
  }
}

function getCairoUtcOffsetString(dateStr) {
  try {
    const probe = new Date(`${dateStr}T12:00:00Z`);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      timeZoneName: 'shortOffset'
    }).formatToParts(probe);
    const tzPart = parts.find(p => p.type === 'timeZoneName')?.value || 'GMT+2';
    const match = tzPart.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
    if (match) {
      return `${match[1]}${String(match[2]).padStart(2, '0')}:${String(match[3] || '00').padStart(2, '0')}`;
    }
  } catch (_) {}
  return '+02:00';
}

function resolveCairoDateRangeBounds(fromDate = null, toDate = null) {
  let startUtc = null;
  let endUtc = null;
  if (fromDate) {
    const cleanFrom = String(fromDate).slice(0, 10);
    const offset = getCairoUtcOffsetString(cleanFrom);
    const parsed = new Date(`${cleanFrom}T00:00:00${offset}`);
    if (!Number.isNaN(parsed.getTime())) startUtc = parsed.toISOString();
  }
  if (toDate) {
    const cleanTo = String(toDate).slice(0, 10);
    const dNext = new Date(`${cleanTo}T12:00:00Z`);
    if (!Number.isNaN(dNext.getTime())) {
      dNext.setUTCDate(dNext.getUTCDate() + 1);
      const nextStr = dNext.toISOString().slice(0, 10);
      const nextOffset = getCairoUtcOffsetString(nextStr);
      const parsedEnd = new Date(`${nextStr}T00:00:00${nextOffset}`);
      if (!Number.isNaN(parsedEnd.getTime())) endUtc = parsedEnd.toISOString();
    }
  }
  return { startUtc, endUtc };
}

async function recalculateOrderTotals(db, orderId) {
  try {
    const itemsRes = await db.query(
      "SELECT quantity, unit_price FROM public.outstock_order_items WHERE order_id = $1 AND pruned_from_bill = false AND item_status <> 'returned'",
      [orderId]
    );

    let newTotal = 0;
    itemsRes.rows.forEach(it => {
      newTotal += parseInt(it.quantity || 1, 10) * parseFloat(it.unit_price || 0);
    });

    const orderRes = await db.query('SELECT paid_amount, discount_type, discount_value FROM public.outstock_orders WHERE id = $1', [orderId]);
    if (orderRes.rows.length === 0) return;

    const order = orderRes.rows[0];
    const discVal = parseFloat(order.discount_value || 0);
    let discountAmount = 0;
    if (order.discount_type === 'percentage') {
      discountAmount = (newTotal * discVal) / 100;
    } else if (order.discount_type === 'amount') {
      discountAmount = discVal;
    }

    const net = Math.max(0, newTotal - discountAmount);
    const paid = parseFloat(order.paid_amount || 0);
    const remaining = Math.max(0, net - paid);

    await db.query(`
      UPDATE public.outstock_orders
      SET total_amount = $1, net_amount = $2, remaining_amount = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
    `, [newTotal, net, remaining, orderId]);
  } catch (e) {
    console.warn('[OutStock Recalculate Order Totals Warning]:', e.message);
  }
}

async function getBranchContactInfo(db, branchId) {
  let branchName = 'الفرع';
  let branchPhone = '';

  const isLandline = (p) => {
    if (!p) return true;
    const digits = String(p).replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('01')) return false;
    if (digits.startsWith('02') || digits.startsWith('03') || digits.startsWith('04') || digits.startsWith('05') || digits.startsWith('06') || digits.startsWith('08') || digits.startsWith('09')) return true;
    return digits.length < 10;
  };

  try {
    const res = await db.query('SELECT name, phone, whatsapp_phone FROM public.outstock_branches WHERE id = $1', [branchId]);
    if (res.rows.length > 0) {
      branchName = res.rows[0].name || branchName;
      const waPh = res.rows[0].whatsapp_phone;
      const ph = res.rows[0].phone;
      if (waPh && !isLandline(waPh)) {
        branchPhone = String(waPh).trim();
      } else if (ph && !isLandline(ph)) {
        branchPhone = String(ph).trim();
      } else {
        branchPhone = String(waPh || ph || '').trim();
      }
    }
  } catch (_) { /* intentional: safe fallback */ }

  // إذا كان الرقم ما زال أرضياً أو غير موجود، نبحث في بيانات الـ HR المحفوظة في app_settings

  if (!branchPhone || isLandline(branchPhone)) {
    try {
      const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
      const sData = typeof sRes.rows[0]?.value_data === 'string' ? JSON.parse(sRes.rows[0].value_data) : sRes.rows[0]?.value_data;
      if (sData && Array.isArray(sData.branches)) {
        const found = sData.branches.find(b => String(b.id) === String(branchId) || b.name === branchName);
        if (found) {
          branchName = found.name || branchName;
          const candidate = found.whatsappPhone || found.whatsapp_phone || (Array.isArray(found.phones) ? found.phones.find(p => !isLandline(p?.number || p))?.number : null) || found.phone;
          if (candidate && !isLandline(candidate)) {
            branchPhone = String(candidate).trim();
          }
        }
      }
    } catch (_) { /* intentional: safe fallback */ }
  }

  return { name: branchName, phone: branchPhone };
}

async function resolveEmployeeCleanName(db, userOrId, fallback = 'إدارة المشتريات والتوريدات') {
  if (!userOrId) return fallback;
  let candidateName = '';
  let candidateCode = '';

  if (typeof userOrId === 'object') {
    candidateName = userOrId.full_name || userOrId.fullName || userOrId.name || '';
    candidateCode = userOrId.username || userOrId.code || userOrId.id || '';
  } else if (typeof userOrId === 'string') {
    const s = userOrId.trim();
    if (/^\d+$/.test(s)) {
      candidateCode = s;
    } else {
      candidateName = s;
    }
  }

  // إذا وجد اسم مرشح ولا يقتصر على أرقام الكود فقط
  if (candidateName && !/^\d+$/.test(candidateName.trim())) {
    const cleaned = candidateName
      .replace(/\s*\(?\s*كود\s*:\s*\d+\s*\)?/gi, '')
      .replace(/\s*\(?\s*\d+\s*\)?$/g, '')
      .trim();
    if (cleaned && !/^\d+$/.test(cleaned)) return cleaned;
  }

  // البحث في موظفي الـ HR عبر جدول app_settings
  try {
    const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data'");
    const sData = typeof sRes.rows[0]?.value_data === 'string' ? JSON.parse(sRes.rows[0].value_data) : sRes.rows[0]?.value_data;
    const emps = Array.isArray(sData?.employees) ? sData.employees : [];
    const matched = emps.find(e =>
      String(e.id) === String(candidateCode) ||
      String(e.code) === String(candidateCode) ||
      String(e.username) === String(candidateCode) ||
      (candidateName && (String(e.name) === String(candidateName) || String(e.fullName) === String(candidateName)))
    );
    if (matched && (matched.name || matched.fullName)) {
      const realName = (matched.name || matched.fullName).trim();
      return realName
        .replace(/\s*\(?\s*كود\s*:\s*\d+\s*\)?/gi, '')
        .replace(/\s*\(?\s*\d+\s*\)?$/g, '')
        .trim();
    }
  } catch (_) { /* intentional: safe fallback */ }

  // البحث في جدول outstock_users
  try {
    const uRes = await db.query(
      "SELECT full_name FROM public.outstock_users WHERE (id = $1 OR username = $2) AND full_name IS NOT NULL AND full_name <> ''",
      [candidateCode, candidateCode]
    );
    if (uRes.rows.length > 0 && uRes.rows[0].full_name && !/^\d+$/.test(uRes.rows[0].full_name.trim())) {
      return uRes.rows[0].full_name
        .replace(/\s*\(?\s*كود\s*:\s*\d+\s*\)?/gi, '')
        .replace(/\s*\(?\s*\d+\s*\)?$/g, '')
        .trim();
    }
  } catch (_) { /* intentional: safe fallback */ }

  return (candidateName && !/^\d+$/.test(candidateName.trim())) ? candidateName : fallback;
}

async function sendGenericOutstockWhatsApp({ phone, message, sessions = ['procurement', 'hr_main', 'default'] }) {
  if (!phone || !message) return false;
  let cleanPhone = String(phone).replace(/\D/g, '');
  if (cleanPhone.startsWith('01') && cleanPhone.length === 11) cleanPhone = '2' + cleanPhone;
  if (cleanPhone.length < 10) return false;

  const waUrls = [
    process.env.WHATSAPP_SERVER_URL,
    'http://hr-whatsapp-server:3100/send',
    'http://hr-whatsapp:3100/send',
    'http://127.0.0.1:3100/send'
  ].filter(Boolean);

  for (const sId of sessions) {
    for (const u of waUrls) {
      try {
        const bodyPayload = { sessionId: sId, phone: cleanPhone, message };
        const wRes = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(6000)
        });
        if (wRes.ok) {
          const resData = await wRes.json().catch(() => ({}));
          if (resData?.success) return true;
        }
      } catch (_) { /* intentional: safe fallback */ }
    }
  }
  return false;
}

async function sendProcurementDecisionWhatsAppToBranch({ db, branchId, replierName, suppliedItems = [], unavailableItems = [], modifiedItems = [], hasPendingItems = false }) {
  try {
    if (suppliedItems.length === 0 && unavailableItems.length === 0 && modifiedItems.length === 0) {
      return { success: false, reason: 'empty_report' };
    }

    const branchInfo = await getBranchContactInfo(db, branchId);
    if (!branchInfo.phone) {
      console.log(`[OutStock WhatsApp Notification] No phone registered for branch ${branchInfo.name} (${branchId}), skipping.`);
      return { success: false, reason: 'no_phone', branchName: branchInfo.name };
    }

    let cleanPhone = String(branchInfo.phone).replace(/\D/g, '');
    if (cleanPhone.startsWith('01') && cleanPhone.length === 11) {
      cleanPhone = '2' + cleanPhone;
    }
    if (cleanPhone.length < 10) {
      return { success: false, reason: 'invalid_phone', branchName: branchInfo.name };
    }

    const dateStr = new Date().toLocaleDateString('ar-EG');
    const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

    // استخراج الاسم النظيف للمسؤول بدون أي أكواد
    const cleanReplier = await resolveEmployeeCleanName(db, replierName, 'إدارة المشتريات والتوريدات');

    let decisionsSections = '';

    if (suppliedItems.length > 0) {
      decisionsSections += `✅ *أولاً: الأصناف التي تم توفيرها (مشحونة لرصيد الفرع):*\n`;
      suppliedItems.forEach((it, idx) => {
        const unit = it.unitType === 'strip' ? 'شريط' : 'علبة';
        const orderTxt = it.orderNumber ? ` [طلب #${it.orderNumber}]` : '';
        decisionsSections += `  ${idx + 1}. *${it.medicationName}* - الكمية: (${it.quantity} ${unit})${orderTxt}\n`;
      });
      decisionsSections += `\n`;
    }

    if (modifiedItems.length > 0) {
      decisionsSections += `⚠️ *ثانياً: الأصناف التي تم تعديل كمياتها من المشتريات:*\n`;
      modifiedItems.forEach((it, idx) => {
        const unit = it.unitType === 'strip' ? 'شريط' : 'علبة';
        const orderTxt = it.orderNumber ? ` [طلب #${it.orderNumber}]` : '';
        decisionsSections += `  ${idx + 1}. *${it.medicationName}*${orderTxt}\n`;
        decisionsSections += `     • الكمية المطلوبة سابقاً: ~${it.originalQuantity}~ ⬅️ المعتمدة: *(${it.quantity} ${unit})*\n`;
        if (it.notes) {
          decisionsSections += `     • 💬 ملحوظة المشتريات: "${it.notes}"\n`;
        }
      });
      decisionsSections += `\n`;
    }

    if (unavailableItems.length > 0) {
      decisionsSections += `❌ *ثالثاً: الأصناف غير المتوفرة بالسوق (نواقص عامة):*\n`;
      unavailableItems.forEach((it, idx) => {
        const unit = it.unitType === 'strip' ? 'شريط' : 'علبة';
        const orderTxt = it.orderNumber ? ` [طلب #${it.orderNumber}]` : '';
        const notesTxt = it.notes ? ` (${it.notes})` : '';
        decisionsSections += `  ${idx + 1}. *${it.medicationName}* - الكمية: (${it.quantity} ${unit})${orderTxt}${notesTxt}\n`;

        // إرفاق البدائل الذكية المقترحة لواتساب الفرع فقط (لتوجيه الصيادلة)
        if (Array.isArray(it.substitutes) && it.substitutes.length > 0) {
          decisionsSections += `     • 🔄 *البدائل والمثائل المقترحة بالأسواق (للصيدلية فقط):*\n`;
          it.substitutes.forEach((sub) => {
            const sName = typeof sub === 'object' ? (sub.name || sub.trade_name_ar || sub.trade_name_en || sub.invoice_display_name) : sub;
            const sPrice = typeof sub === 'object' && sub.price ? ` - السعر: ${sub.price} ج.م` : '';
            decisionsSections += `        - ${sName}${sPrice}\n`;
          });
        }
      });
      decisionsSections += `\n`;
    }

    const pendingNotice = hasPendingItems
      ? `⏳ *تنبيه:* باقي أصناف الطلب ما زالت معلقة وقيد المتابعة والتوفير لدى إدارة المشتريات.\n\n`
      : '';

    const tplCfgDecision = await getOutstockTemplatesConfigFromDb(db);
    const msg = renderOutstockTemplate('procurement_decision_report', {
      branch_name: branchInfo.name,
      replier_name: cleanReplier,
      date: dateStr,
      time: timeStr,
      decisions_sections: decisionsSections,
      pending_notice: pendingNotice
    }, tplCfgDecision);

    if (!msg) {
      return { success: false, reason: 'template_disabled', branchName: branchInfo.name };
    }

    const sessionsToTry = ['procurement'];
    const waUrls = [
      process.env.WHATSAPP_SERVER_URL,
      'http://hr-whatsapp-server:3100/send',
      'http://hr-whatsapp:3100/send',
      'http://127.0.0.1:3100/send'
    ].filter(Boolean);

    let sentSuccessfully = false;
    for (const sId of sessionsToTry) {
      if (sentSuccessfully) break;
      for (const u of waUrls) {
        try {
          const bodyPayload = {
            sessionId: sId,
            phone: cleanPhone,
            message: msg,
            strictSession: true
          };
          const wRes = await fetch(u, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload),
            signal: AbortSignal.timeout(6000)
          });
          if (wRes.ok) {
            const resData = await wRes.json().catch(() => ({}));
            if (resData?.success) {
              sentSuccessfully = true;
              console.log(`[OutStock WhatsApp Notification] ✅ Successfully sent procurement report to branch ${branchInfo.name} (${cleanPhone})`);
              break;
            }
          }
        } catch (_) { /* intentional: safe fallback */ }
      }
    }

    return {
      success: sentSuccessfully,
      message: msg,
      branchName: branchInfo.name,
      phone: cleanPhone
    };
  } catch (err) {
    console.warn('[OutStock WhatsApp Notification Error]:', err.message);
    return { success: false, error: err.message };
  }
}

async function executeSingleItemProcurementAction(db, {
  branchId,
  medicationName,
  unitType = 'pack',
  action,
  notes = '',
  itemIds = null,
  modifiedQuantity = null,
  itemAdjustments = null,
  replierName = 'مسؤول المشتريات',
  substitutes = []
}) {
  let itemsToUpdate = [];
  if (Array.isArray(itemIds) && itemIds.length > 0) {
    const itmRes = await db.query(
      `SELECT i.*, o.order_number, o.branch_id, o.order_type, o.delivery_type, o.delivery_target_branch_id, o.customer_id, o.total_amount, o.paid_amount, o.discount_type, o.discount_value, o.net_amount
       FROM public.outstock_order_items i
       JOIN public.outstock_orders o ON i.order_id = o.id
       WHERE i.id = ANY($1)`,
      [itemIds]
    );
    itemsToUpdate = itmRes.rows;
  } else {
    const itmRes = await db.query(
      `SELECT i.*, o.order_number, o.branch_id, o.order_type, o.delivery_type, o.delivery_target_branch_id, o.customer_id, o.total_amount, o.paid_amount, o.discount_type, o.discount_value, o.net_amount
       FROM public.outstock_order_items i
       JOIN public.outstock_orders o ON i.order_id = o.id
       WHERE (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) = $1
         AND LOWER(i.medication_name) = LOWER($2) AND i.unit_type = $3 AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation')`,
      [branchId, medicationName, unitType]
    );
    itemsToUpdate = itmRes.rows;
  }

  if (itemsToUpdate.length === 0) {
    return { success: false, error: 'لم يتم العثور على بنود معلقة لهذا الصنف', itemsCount: 0 };
  }

  let totalProcuredQty = 0;
  const supplied = [];
  const unavailable = [];
  const inPreparation = [];
  const modified = [];
  const affectedOrders = new Set();
  const affectedBranchIds = new Set();
  affectedBranchIds.add(branchId);

  const adjMap = new Map();
  if (Array.isArray(itemAdjustments)) {
    itemAdjustments.forEach(adj => {
      if (adj && adj.itemId) adjMap.set(String(adj.itemId), adj);
    });
  }

  for (const item of itemsToUpdate) {
    if (item.branch_id) affectedBranchIds.add(item.branch_id);
    if (item.delivery_target_branch_id) affectedBranchIds.add(item.delivery_target_branch_id);
    affectedOrders.add(item.order_id);

    if (action === 'available') {
      let finalQty = item.quantity;
      let finalNotes = notes || 'تم التوفير من إدارة المشتريات';
      let isQtyModified = false;
      const originalQty = item.original_quantity || item.quantity;

      if (adjMap.has(String(item.id))) {
        const customAdj = adjMap.get(String(item.id));
        if (customAdj.modifiedQuantity != null) {
          finalQty = Math.max(1, parseInt(customAdj.modifiedQuantity, 10));
          isQtyModified = finalQty !== originalQty;
        }
        if (customAdj.notes) {
          finalNotes = customAdj.notes;
        }
      } else if (modifiedQuantity != null) {
        finalQty = Math.max(1, parseInt(modifiedQuantity, 10));
        isQtyModified = finalQty !== originalQty;
      }

      const unitPrice = parseFloat(item.unit_price || 0);
      const newTotalPrice = finalQty * unitPrice;

      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'available_by_procurement',
            original_quantity = COALESCE(original_quantity, $1),
            quantity = $2,
            total_price = $3,
            procurement_modified_qty = $4,
            procurement_notes = $5,
            procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $6,
            final_decision_at = CURRENT_TIMESTAMP,
            final_decision_by = $6,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $7
      `, [
        originalQty,
        finalQty,
        newTotalPrice,
        isQtyModified,
        finalNotes,
        replierName,
        item.id
      ]);

      await recordOrderItemEvent(db, {
        orderId: item.order_id,
        itemId: item.id,
        branchId: item.branch_id || branchId,
        fromStatus: item.item_status || 'pending',
        toStatus: 'available_by_procurement',
        actorName: replierName,
        notes: finalNotes,
        metadata: { quantity: finalQty, originalQuantity: originalQty, isQtyModified }
      });

      totalProcuredQty += finalQty;

      await db.query(`
        UPDATE public.outstock_orders
        SET procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [replierName, item.order_id]);

      await recalculateOrderTotals(db, item.order_id);
      await updateOrderStatusByItems(db, item.order_id);

      const itemReportObj = {
        itemId: item.id,
        orderId: item.order_id,
        orderNumber: item.order_number,
        medicationName: item.medication_name,
        unitType: item.unit_type,
        quantity: finalQty,
        originalQuantity: originalQty,
        notes: finalNotes
      };

      if (isQtyModified) {
        modified.push(itemReportObj);
      } else {
        supplied.push(itemReportObj);
      }
    } else if (action === 'unavailable') {
      let finalNotes = notes || 'غير متوفر بالسوق المحلي حالياً';
      if (Array.isArray(substitutes) && substitutes.length > 0) {
        const subNames = substitutes.map(s => typeof s === 'object' ? (s.name || s.trade_name_ar || s.trade_name_en || s.invoice_display_name) : s).filter(Boolean);
        if (subNames.length > 0) {
          finalNotes += ` [البدائل المقترحة: ${subNames.join('، ')}]`;
        }
      }

      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'unavailable_in_market',
            pruned_from_bill = true,
            pruned_at = CURRENT_TIMESTAMP,
            procurement_notes = $1,
            suggested_substitutes = $2,
            procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $3,
            final_decision_at = CURRENT_TIMESTAMP,
            final_decision_by = $3,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
      `, [finalNotes, JSON.stringify(Array.isArray(substitutes) ? substitutes : []), replierName, item.id]);

      await recordOrderItemEvent(db, {
        orderId: item.order_id,
        itemId: item.id,
        branchId: item.branch_id || branchId,
        fromStatus: item.item_status || 'pending',
        toStatus: 'unavailable_in_market',
        actorName: replierName,
        notes: finalNotes
      });

      await db.query(`
        UPDATE public.outstock_orders
        SET procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [replierName, item.order_id]);

      await recalculateOrderTotals(db, item.order_id);
      await updateOrderStatusByItems(db, item.order_id);

      const defId = `def_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const defBranchId = (item.delivery_type === 'other_branch_pickup' && item.delivery_target_branch_id)
        ? item.delivery_target_branch_id
        : item.branch_id;

      const defItemType = normalizeOutstockItemType(item.item_type || item.itemType || 'medication');
      const defOrderType = item.order_type === 'branch' ? 'branch' : 'customer';
      await db.query(`
        INSERT INTO public.outstock_deficiencies (
          id, branch_id, medication_name, unit_type, customer_id, original_order_id, original_item_id, requested_quantity, status, item_type, order_type
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'market_shortage', $9, $10)
      `, [defId, defBranchId, item.medication_name, item.unit_type, item.customer_id, item.order_id, item.id, item.quantity, defItemType, defOrderType]);

      unavailable.push({
        itemId: item.id,
        orderId: item.order_id,
        orderNumber: item.order_number,
        medicationName: item.medication_name,
        unitType: item.unit_type,
        quantity: item.quantity,
        notes: finalNotes,
        substitutes: Array.isArray(substitutes) ? substitutes : []
      });
    } else if (action === 'in_preparation') {
      const finalNotes = notes || 'جاري التجهيز والتوريد من المشتريات';

      await db.query(`
        UPDATE public.outstock_order_items
        SET item_status = 'in_preparation',
            procurement_notes = $1,
            procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $2,
            in_preparation_at = COALESCE(in_preparation_at, CURRENT_TIMESTAMP),
            in_preparation_by = COALESCE(in_preparation_by, $2),
            final_decision_at = NULL,
            final_decision_by = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $3
      `, [finalNotes, replierName, item.id]);

      await recordOrderItemEvent(db, {
        orderId: item.order_id,
        itemId: item.id,
        branchId: item.branch_id || branchId,
        fromStatus: item.item_status || 'pending',
        toStatus: 'in_preparation',
        actorName: replierName,
        notes: finalNotes
      });

      await db.query(`
        UPDATE public.outstock_orders
        SET procurement_replied_at = CURRENT_TIMESTAMP,
            procurement_replied_by = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [replierName, item.order_id]);

      await recalculateOrderTotals(db, item.order_id);
      await updateOrderStatusByItems(db, item.order_id);

      inPreparation.push({
        itemId: item.id,
        orderId: item.order_id,
        orderNumber: item.order_number,
        medicationName: item.medication_name,
        unitType: item.unit_type,
        quantity: item.quantity,
        notes: finalNotes
      });
    }
  }

  if (action === 'available' && totalProcuredQty > 0) {
    const safeBranchTag = String(branchId).replace(/\D/g, '').slice(-8) || 'br';
    const stockId = `stk_${safeBranchTag}_${crypto.randomBytes(6).toString('hex')}`;
    const firstItem = itemsToUpdate[0];
    const itemUnitPrice = parseFloat(firstItem?.unit_price || 0);
    const normMedName = String(medicationName || '').trim();
    const normUnit = normalizeOutstockUnitType(unitType || 'pack');
    await db.query(`
      INSERT INTO public.outstock_branch_stock (
        id, branch_id, medication_name, unit_type, available_quantity, unit_price, last_procured_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (branch_id, medication_name, unit_type) DO UPDATE SET
        available_quantity = public.outstock_branch_stock.available_quantity + EXCLUDED.available_quantity,
        unit_price = CASE WHEN EXCLUDED.unit_price > 0 THEN EXCLUDED.unit_price ELSE public.outstock_branch_stock.unit_price END,
        last_procured_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    `, [stockId, branchId, normMedName, normUnit, totalProcuredQty, itemUnitPrice]);
  }

  let hasPendingItems = false;
  if (affectedOrders.size > 0) {
    try {
      const pendRes = await db.query(`
        SELECT 1 FROM public.outstock_order_items
        WHERE order_id = ANY($1) AND item_status IN ('pending', 'pending_procurement') AND COALESCE(pruned_from_bill, false) = false
        LIMIT 1
      `, [Array.from(affectedOrders)]);
      hasPendingItems = pendRes.rows.length > 0;
    } catch (pendErr) {
      console.warn('[Check Pending Items Warn]:', pendErr.message);
    }
  }

  const updatedItemIds = itemsToUpdate.map((x) => x.id).filter(Boolean);
  if (updatedItemIds.length > 0) {
    syncItemSlaSnapshots(db, updatedItemIds)
      .then(() => scheduleDailyRollupRefresh(db, itemsToUpdate.map((x) => x.created_at ? new Date(x.created_at).toISOString().slice(0, 10) : null)))
      .catch(() => {});
  }

  return {
    success: true,
    branchId,
    medicationName,
    unitType,
    action,
    replierName,
    totalProcuredQty,
    itemsToUpdate,
    affectedBranchIds: Array.from(affectedBranchIds),
    affectedOrders: Array.from(affectedOrders),
    supplied,
    unavailable,
    inPreparation,
    modified,
    hasPendingItems
  };
}
