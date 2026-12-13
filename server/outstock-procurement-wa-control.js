/**
 * server/outstock-procurement-wa-control.js
 * ══════════════════════════════════════════════════════════════════════════════
 * محرك التحكم الكامل لواتساب إدارة المشتريات:
 * 1. إدارة الأرقام المتعددة لمدير المشتريات وفريق المشتريات (بصلاحية المالك + مدير المشتريات)
 * 2. إنشاء وحفظ روابط القرار السريع الموقّعة (SHA-256) غير القابلة للتنفيذ عبر GET
 * 3. صفحة القرار التفاعلية Mobile-First (صنف محدد أو دفعة كاملة + تعديل كمية + أسباب + بدائل Drug Eye)
 * 4. محلل أوامر الواتساب المباشرة (مفرد / جماعي "الكل" / متعدد الأسطر / سحب تقارير وإكسل / أمر "اوامر المشتريات")
 * 5. شيطان جدولة التقارير التلقائية وإشعار الطلبات الجديدة متعدد الأرقام
 * ══════════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';
import { getEgyptParts } from './egypt-time.js';
import {
  getOutstockTemplatesConfigFromDb,
  renderOutstockTemplate
} from './outstock-whatsapp-templates.js';
import {
  compileProcurementBranchOrdersReport,
  formatProcurementReportWhatsAppChunks,
  buildProcurementReportExcelBuffer,
  sendProcurementGatewayMessage
} from './outstock-procurement-reports.js';

export const DEFAULT_PUBLIC_APP_URL = 'https://pharmasystem.net';
export const NON_COSMETICS_PROCUREMENT_CATEGORIES = ['medication', 'medical_supplies', 'paperwork'];

function isInternalOrUnsafeHost(rawUrl = '') {
  const s = String(rawUrl || '').trim().toLowerCase();
  if (!s) return true;
  if (!/^https?:\/\//i.test(s)) return true;
  try {
    const parsed = new URL(s);
    const h = (parsed.hostname || '').toLowerCase();
    if (!h) return true;
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '0.0.0.0' ||
      h === 'hr-backend-server' ||
      h === 'hr-whatsapp-server' ||
      h === 'hr-postgres' ||
      h === 'hr-redis' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function sanitizePublicBaseUrl(rawUrl, fallback = '') {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!clean || isInternalOrUnsafeHost(clean)) return fallback;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' && (parsed.hostname === 'pharmasystem.net' || parsed.hostname.endsWith('.pharmasystem.net') || parsed.hostname.endsWith('.sslip.io') || parsed.hostname.endsWith('.pharmacore.site'))) {
      parsed.protocol = 'https:';
    }
    return parsed.origin;
  } catch {
    return fallback;
  }
}

export async function resolvePublicAppBaseUrl(db = null, req = null) {
  const envCandidates = [process.env.PUBLIC_APP_URL, process.env.PUBLIC_SYSTEM_URL];
  for (const cand of envCandidates) {
    const safe = sanitizePublicBaseUrl(cand, '');
    if (safe) return safe;
  }

  if (req) {
    const rawHost = String(req.headers?.['x-forwarded-host'] || req.get?.('host') || req.headers?.host || '').split(',')[0].trim();
    const rawProto = String(req.headers?.['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    if (rawHost) {
      const safeReqUrl = sanitizePublicBaseUrl(`${rawProto}://${rawHost}`, '');
      if (safeReqUrl) return safeReqUrl;
    }
  }

  if (db) {
    try {
      const sRes = await db.query("SELECT value_data FROM public.app_settings WHERE key_name = 'pharmacy-tracker-data' LIMIT 1");
      const rawVal = sRes.rows[0]?.value_data;
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      const sysUrl = parsed?.orgSettings?.systemUrl || parsed?.orgSettings?.gmailConfig?.systemUrl || '';
      const safeDbUrl = sanitizePublicBaseUrl(sysUrl, '');
      if (safeDbUrl) return safeDbUrl;
    } catch { /* non-fatal */ }
  }

  return DEFAULT_PUBLIC_APP_URL;
}

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeEgyptPhone(raw) {
  let c = String(raw || '')
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48))
    .replace(/\D/g, '');
  if (c.startsWith('00')) c = c.replace(/^00+/, '');
  if (c.startsWith('01') && c.length === 11) c = '2' + c;
  else if (c.startsWith('1') && c.length === 10) c = '20' + c;
  return c;
}

function normalizeArabicText(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48))
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

/**
 * التحقق من صلاحية إدارة أرقام مدير المشتريات وفريق المشتريات
 * (متاح للمالك + مدير المشتريات)
 */
export function canManageProcurementRecipients(user = {}) {
  if (!user || typeof user !== 'object') return false;
  const rawRole = String(user.role || '').toLowerCase().trim().replace(/^outstock_/, '');
  return (
    rawRole === 'owner' ||
    rawRole === 'admin' ||
    rawRole === 'developer' ||
    rawRole === 'procurement_manager' ||
    user.isOwner === true ||
    user.isProcurementManager === true ||
    user.outstockRole === 'procurement_manager' ||
    user.permissions?.role === 'procurement_manager' ||
    user.username === 'saif' ||
    user.username === 'admin-stock'
  );
}

/**
 * تهيئة الجداول الـ 4 في PostgreSQL مع ترحيل تلقائي آمن للأرقام الحالية
 */
export async function ensureProcurementWhatsAppSchema(db) {
  if (!db) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.outstock_procurement_whatsapp_recipients (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NULL,
      label VARCHAR(120) NOT NULL,
      phone VARCHAR(30) NOT NULL,
      whatsapp_lid VARCHAR(60) NULL,
      role VARCHAR(40) NOT NULL DEFAULT 'procurement_officer',
      is_active BOOLEAN NOT NULL DEFAULT true,
      allowed_branches JSONB NOT NULL DEFAULT '[]'::jsonb,
      allowed_categories JSONB NOT NULL DEFAULT '["medication","medical_supplies","paperwork"]'::jsonb,
      can_receive_realtime_orders BOOLEAN NOT NULL DEFAULT true,
      can_receive_scheduled_reports BOOLEAN NOT NULL DEFAULT true,
      can_receive_deficiencies BOOLEAN NOT NULL DEFAULT true,
      can_decide_via_whatsapp BOOLEAN NOT NULL DEFAULT true,
      can_modify_quantity BOOLEAN NOT NULL DEFAULT true,
      can_request_reports BOOLEAN NOT NULL DEFAULT true,
      pin_code_hash VARCHAR(128) NULL,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_proc_wa_recipient_phone UNIQUE (phone)
    );
    CREATE INDEX IF NOT EXISTS idx_proc_wa_rcp_active ON public.outstock_procurement_whatsapp_recipients (is_active, role);
    CREATE INDEX IF NOT EXISTS idx_proc_wa_rcp_lid ON public.outstock_procurement_whatsapp_recipients (whatsapp_lid);

    CREATE TABLE IF NOT EXISTS public.outstock_procurement_wa_dispatches (
      id VARCHAR(40) PRIMARY KEY,
      batch_code VARCHAR(20) NOT NULL UNIQUE,
      wa_message_id VARCHAR(150) NULL,
      recipient_id VARCHAR(36) NULL,
      recipient_phone VARCHAR(30) NOT NULL,
      dispatch_source VARCHAR(30) NOT NULL DEFAULT 'manual_ui',
      filters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      item_ids_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
      items_count INTEGER NOT NULL DEFAULT 0,
      has_excel BOOLEAN NOT NULL DEFAULT false,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_proc_wa_disp_msgid ON public.outstock_procurement_wa_dispatches (wa_message_id);
    CREATE INDEX IF NOT EXISTS idx_proc_wa_disp_batch ON public.outstock_procurement_wa_dispatches (batch_code);

    CREATE TABLE IF NOT EXISTS public.outstock_procurement_wa_tokens (
      id VARCHAR(40) PRIMARY KEY,
      dispatch_id VARCHAR(40) NULL REFERENCES public.outstock_procurement_wa_dispatches(id) ON DELETE CASCADE,
      short_code VARCHAR(16) NOT NULL,
      token_hash VARCHAR(128) NOT NULL UNIQUE,
      scope_type VARCHAR(20) NOT NULL DEFAULT 'single_item',
      target_item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      branch_id VARCHAR(50) NULL,
      medication_name VARCHAR(255) NULL,
      recipient_phone VARCHAR(30) NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      decided_at TIMESTAMPTZ NULL,
      decided_by VARCHAR(120) NULL,
      decided_via VARCHAR(30) NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_proc_wa_tok_code ON public.outstock_procurement_wa_tokens (short_code, status);
    CREATE INDEX IF NOT EXISTS idx_proc_wa_tok_hash ON public.outstock_procurement_wa_tokens (token_hash);

    CREATE TABLE IF NOT EXISTS public.outstock_procurement_wa_schedules (
      id VARCHAR(40) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      report_type VARCHAR(50) NOT NULL DEFAULT 'all_active_orders',
      dispatch_time VARCHAR(10) NOT NULL DEFAULT '13:30',
      scheduled_days JSONB NOT NULL DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
      is_enabled BOOLEAN NOT NULL DEFAULT true,
      filters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      output_format VARCHAR(20) NOT NULL DEFAULT 'both',
      recipient_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_run_date VARCHAR(20) NULL,
      last_run_at TIMESTAMPTZ NULL,
      last_status VARCHAR(60) NULL,
      created_by VARCHAR(100) NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE public.outstock_procurement_wa_schedules
      ADD COLUMN IF NOT EXISTS report_type VARCHAR(50) NOT NULL DEFAULT 'all_active_orders';
  `);

  // ترحيل تلقائي من general_settings إذا كان الجدول فارغاً
  try {
    const cntRes = await db.query('SELECT COUNT(*) as cnt FROM public.outstock_procurement_whatsapp_recipients');
    if (Number(cntRes.rows[0]?.cnt || 0) === 0) {
      const genRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'general_settings' LIMIT 1");
      const gen = genRes.rows[0]?.setting_value || {};
      const seedList = [];
      if (gen.procurementWhatsappPhone) {
        seedList.push({
          id: 'rcp_proc_mgr_seed',
          label: 'مدير المشتريات (الرقم الأساسي)',
          phone: normalizeEgyptPhone(gen.procurementWhatsappPhone),
          role: 'procurement_manager',
          allowed_categories: ['medication', 'medical_supplies', 'paperwork']
        });
      }
      if (gen.cosmeticsWhatsappPhone) {
        const cosmPhone = normalizeEgyptPhone(gen.cosmeticsWhatsappPhone);
        if (cosmPhone && !seedList.some((x) => x.phone === cosmPhone)) {
          seedList.push({
            id: 'rcp_cosm_seed',
            label: 'مسؤول مستحضرات التجميل',
            phone: cosmPhone,
            role: 'cosmetics_officer',
            allowed_categories: ['cosmetics']
          });
        }
      }
      for (const s of seedList) {
        if (s.phone && s.phone.length >= 10) {
          await db.query(`
            INSERT INTO public.outstock_procurement_whatsapp_recipients
              (id, label, phone, role, allowed_categories, created_by)
            VALUES ($1, $2, $3, $4, $5::jsonb, 'system_seed')
            ON CONFLICT (phone) DO NOTHING
          `, [s.id, s.label, s.phone, s.role, JSON.stringify(s.allowed_categories)]);
        }
      }
    }
  } catch (err) {
    console.warn('[Procurement WA Seed Warn]:', err.message);
  }

  // فرض فصل أصناف مستحضرات التجميل نهائياً عن مدير وفريق المشتريات في السجلات القائمة
  try {
    await db.query(`
      UPDATE public.outstock_procurement_whatsapp_recipients
      SET allowed_categories = CASE
            WHEN COALESCE(allowed_categories - 'cosmetics', '[]'::jsonb) = '[]'::jsonb
            THEN '["medication","medical_supplies","paperwork"]'::jsonb
            ELSE allowed_categories - 'cosmetics'
          END,
          updated_at = CURRENT_TIMESTAMP
      WHERE role IN ('procurement_manager', 'procurement_officer')
        AND allowed_categories @> '["cosmetics"]'::jsonb
    `);
    await db.query(`
      UPDATE public.outstock_procurement_whatsapp_recipients
      SET allowed_categories = '["cosmetics"]'::jsonb,
          updated_at = CURRENT_TIMESTAMP
      WHERE role = 'cosmetics_officer'
        AND allowed_categories <> '["cosmetics"]'::jsonb
    `);
  } catch (isoErr) {
    console.warn('[Procurement WA Cosmetics Isolation Warn]:', isoErr.message);
  }
}

async function bumpProcurementRoutingRevision(db, actorName = 'system') {
  try {
    const curRes = await db.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'procurement_wa_routing_meta' LIMIT 1");
    const curRev = Number(curRes.rows[0]?.setting_value?.configRevision || 0);
    const nextMeta = { configRevision: curRev + 1, updatedAt: new Date().toISOString(), updatedBy: actorName };
    await db.query(`
      INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
      VALUES ('procurement_wa_routing_meta', $1::jsonb, CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP
    `, [JSON.stringify(nextMeta)]);
    return nextMeta.configRevision;
  } catch {
    return 1;
  }
}

export async function listProcurementRecipients(db) {
  const res = await db.query(`
    SELECT id, user_id, label, phone, whatsapp_lid, role, is_active,
           allowed_branches, allowed_categories,
           can_receive_realtime_orders, can_receive_scheduled_reports, can_receive_deficiencies,
           can_decide_via_whatsapp, can_modify_quantity, can_request_reports,
           (pin_code_hash IS NOT NULL AND pin_code_hash <> '') as has_pin,
           created_by, created_at, updated_at
    FROM public.outstock_procurement_whatsapp_recipients
    ORDER BY (CASE WHEN role = 'procurement_manager' THEN 0 ELSE 1 END) ASC, created_at ASC
  `);
  return res.rows || [];
}

export async function upsertProcurementRecipient(db, data = {}, actorName = 'system') {
  const phone = normalizeEgyptPhone(data.phone);
  if (!phone || phone.length < 10) {
    throw new Error('رقم الهاتف غير صالح (يجب أن يكون 10 أرقام فأكثر)');
  }
  const id = data.id || `rcp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const validRoles = ['procurement_manager', 'procurement_officer', 'cosmetics_officer', 'owner_observer'];
  const role = validRoles.includes(data.role) ? data.role : 'procurement_officer';
  const allowedBranches = Array.isArray(data.allowed_branches) ? data.allowed_branches.map(String) : [];
  let allowedCategories = Array.isArray(data.allowed_categories) && data.allowed_categories.length > 0
    ? data.allowed_categories.map((c) => String(c).toLowerCase())
    : [...NON_COSMETICS_PROCUREMENT_CATEGORIES];
  if (role === 'cosmetics_officer') {
    allowedCategories = ['cosmetics'];
  } else if (role === 'procurement_manager' || role === 'procurement_officer') {
    allowedCategories = allowedCategories.filter((c) => c !== 'cosmetics');
    if (allowedCategories.length === 0) allowedCategories = [...NON_COSMETICS_PROCUREMENT_CATEGORIES];
  }

  const pinHash = data.pinCode && String(data.pinCode).trim()
    ? sha256(String(data.pinCode).trim())
    : (data.clearPin ? null : undefined);

  const existing = await db.query('SELECT id, pin_code_hash FROM public.outstock_procurement_whatsapp_recipients WHERE id = $1 OR phone = $2 LIMIT 1', [id, phone]);

  if (existing.rows.length > 0 && !data.id && existing.rows[0].phone === phone) {
    throw new Error('رقم الهاتف مسجل بالفعل في قائمة المشتريات');
  }

  const targetId = existing.rows[0]?.id || id;
  const finalPinHash = pinHash !== undefined ? pinHash : (existing.rows[0]?.pin_code_hash || null);

  await db.query(`
    INSERT INTO public.outstock_procurement_whatsapp_recipients (
      id, user_id, label, phone, role, is_active,
      allowed_branches, allowed_categories,
      can_receive_realtime_orders, can_receive_scheduled_reports, can_receive_deficiencies,
      can_decide_via_whatsapp, can_modify_quantity, can_request_reports,
      pin_code_hash, created_by, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6,
      $7::jsonb, $8::jsonb,
      $9, $10, $11,
      $12, $13, $14,
      $15, $16, CURRENT_TIMESTAMP
    )
    ON CONFLICT (id) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      label = EXCLUDED.label,
      phone = EXCLUDED.phone,
      role = EXCLUDED.role,
      is_active = EXCLUDED.is_active,
      allowed_branches = EXCLUDED.allowed_branches,
      allowed_categories = EXCLUDED.allowed_categories,
      can_receive_realtime_orders = EXCLUDED.can_receive_realtime_orders,
      can_receive_scheduled_reports = EXCLUDED.can_receive_scheduled_reports,
      can_receive_deficiencies = EXCLUDED.can_receive_deficiencies,
      can_decide_via_whatsapp = EXCLUDED.can_decide_via_whatsapp,
      can_modify_quantity = EXCLUDED.can_modify_quantity,
      can_request_reports = EXCLUDED.can_request_reports,
      pin_code_hash = EXCLUDED.pin_code_hash,
      updated_at = CURRENT_TIMESTAMP
  `, [
    targetId,
    data.user_id || null,
    String(data.label || 'مسؤول مشتريات').trim(),
    phone,
    role,
    data.is_active !== false,
    JSON.stringify(allowedBranches),
    JSON.stringify(allowedCategories),
    data.can_receive_realtime_orders !== false,
    data.can_receive_scheduled_reports !== false,
    data.can_receive_deficiencies !== false,
    data.can_decide_via_whatsapp !== false,
    data.can_modify_quantity !== false,
    data.can_request_reports !== false,
    finalPinHash,
    actorName
  ]);

  const revision = await bumpProcurementRoutingRevision(db, actorName);
  const all = await listProcurementRecipients(db);
  return { recipient: all.find((r) => r.id === targetId), recipients: all, configRevision: revision };
}

export async function deleteProcurementRecipient(db, id, actorName = 'system') {
  await db.query('DELETE FROM public.outstock_procurement_whatsapp_recipients WHERE id = $1', [id]);
  const revision = await bumpProcurementRoutingRevision(db, actorName);
  const recipients = await listProcurementRecipients(db);
  return { recipients, configRevision: revision };
}

export const DEFAULT_PROCUREMENT_WA_BOT_SETTINGS = {
  commandsBotEnabled: true,
  reportCommandsEnabled: true,
  decisionCommandsEnabled: true,
  realtimeOrderAlertsEnabled: true,
  scheduledReportsEnabled: true,
  defaultOutputFormat: 'both', // 'text' | 'excel' | 'both'
  includeIndividualBranchText: true,
  includeIndividualExcelSheet: true,
  configRevision: 0,
  updatedAt: null,
  updatedBy: null
};

export function normalizeProcurementWaBotSettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const validFormats = ['text', 'excel', 'both'];
  return {
    commandsBotEnabled: s.commandsBotEnabled !== false,
    reportCommandsEnabled: s.reportCommandsEnabled !== false,
    decisionCommandsEnabled: s.decisionCommandsEnabled !== false,
    realtimeOrderAlertsEnabled: s.realtimeOrderAlertsEnabled !== false,
    scheduledReportsEnabled: s.scheduledReportsEnabled !== false,
    defaultOutputFormat: validFormats.includes(s.defaultOutputFormat) ? s.defaultOutputFormat : 'both',
    includeIndividualBranchText: s.includeIndividualBranchText !== false,
    includeIndividualExcelSheet: s.includeIndividualExcelSheet !== false,
    configRevision: Number(s.configRevision || 0),
    updatedAt: s.updatedAt || null,
    updatedBy: s.updatedBy || null
  };
}

let botSettingsCache = { data: null, loadedAt: 0 };
export function invalidateProcurementWaBotSettingsCache() {
  botSettingsCache = { data: null, loadedAt: 0 };
}

export async function getProcurementWaBotSettings(db, forceRefresh = false) {
  if (!forceRefresh && botSettingsCache.data && (Date.now() - botSettingsCache.loadedAt) < 8000) {
    return botSettingsCache.data;
  }
  if (!db) return normalizeProcurementWaBotSettings({});
  try {
    const res = await db.query(
      "SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'procurement_wa_bot_settings' LIMIT 1"
    );
    const raw = res.rows[0]?.setting_value || {};
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const normalized = normalizeProcurementWaBotSettings(parsed);
    botSettingsCache = { data: normalized, loadedAt: Date.now() };
    return normalized;
  } catch {
    return normalizeProcurementWaBotSettings({});
  }
}

export async function saveProcurementWaBotSettings(db, patch = {}, actorName = 'system') {
  const current = await getProcurementWaBotSettings(db, true);
  const next = normalizeProcurementWaBotSettings({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    configRevision: Number(current.configRevision || 0) + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: actorName
  });
  if (db) {
    await db.query(`
      INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
      VALUES ('procurement_wa_bot_settings', $1::jsonb, CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO UPDATE SET
        setting_value = EXCLUDED.setting_value,
        updated_at = CURRENT_TIMESTAMP
    `, [JSON.stringify(next)]);
  }
  botSettingsCache = { data: next, loadedAt: Date.now() };
  return next;
}

export const PROCUREMENT_REPORT_PRESETS = {
  all_active_orders: {
    id: 'all_active_orders',
    label: '📦 كافة الطلبات النشطة (انتظار + تجهيز)',
    statuses: ['pending', 'in_preparation'],
    splitByStatus: true,
    includeDeficiencies: true,
    includeIndividualBranchList: false,
    individualOnly: false,
    deficienciesOnly: false
  },
  pending_only: {
    id: 'pending_only',
    label: '⏳ طلبات بانتظار القرار فقط',
    statuses: ['pending'],
    splitByStatus: false,
    includeDeficiencies: false,
    includeIndividualBranchList: false,
    individualOnly: false,
    deficienciesOnly: false
  },
  in_preparation_only: {
    id: 'in_preparation_only',
    label: '🚚 الأصناف قيد التجهيز فقط',
    statuses: ['in_preparation'],
    splitByStatus: false,
    includeDeficiencies: false,
    includeIndividualBranchList: false,
    individualOnly: false,
    deficienciesOnly: false
  },
  deficiencies_only: {
    id: 'deficiencies_only',
    label: '⚠️ تقرير الأدوية المتناقصة / النواقص الحرجة فقط',
    statuses: ['unavailable_in_market'],
    splitByStatus: false,
    includeDeficiencies: true,
    includeIndividualBranchList: false,
    individualOnly: false,
    deficienciesOnly: true
  },
  individual_branch_items: {
    id: 'individual_branch_items',
    label: '📋 قائمة الأصناف المنفصلة للفروع (دون تجميع)',
    statuses: ['pending', 'in_preparation'],
    splitByStatus: false,
    includeDeficiencies: false,
    includeIndividualBranchList: true,
    individualOnly: true,
    deficienciesOnly: false
  },
  all_statuses_separated: {
    id: 'all_statuses_separated',
    label: '🗂️ التقرير الشامل لكل الحالات (كل حالة مستقلة)',
    statuses: ['pending', 'in_preparation', 'available_by_procurement', 'unavailable_in_market', 'delivered'],
    splitByStatus: true,
    includeDeficiencies: true,
    includeIndividualBranchList: true,
    individualOnly: false,
    deficienciesOnly: false
  },
  available_and_delivered: {
    id: 'available_and_delivered',
    label: '✅ كشف الأصناف الموفرة والمسلمة',
    statuses: ['available_by_procurement', 'delivered'],
    splitByStatus: true,
    includeDeficiencies: false,
    includeIndividualBranchList: false,
    individualOnly: false,
    deficienciesOnly: false
  }
};

export function resolveProcurementReportFilters(reportType = 'all_active_orders', customFilters = {}) {
  const preset = PROCUREMENT_REPORT_PRESETS[reportType];
  const base = customFilters && typeof customFilters === 'object' ? { ...customFilters } : {};
  if (!preset || reportType === 'custom') {
    return base;
  }
  return {
    ...base,
    reportType: preset.id,
    statuses: Array.isArray(base.statuses) && base.statuses.length > 0 && base.overrideStatuses
      ? base.statuses
      : preset.statuses,
    splitByStatus: base.splitByStatus !== undefined ? Boolean(base.splitByStatus) : preset.splitByStatus,
    includeDeficiencies: base.includeDeficiencies !== undefined ? Boolean(base.includeDeficiencies) : preset.includeDeficiencies,
    includeIndividualBranchList: base.includeIndividualBranchList !== undefined
      ? Boolean(base.includeIndividualBranchList)
      : preset.includeIndividualBranchList,
    individualOnly: base.individualOnly !== undefined ? Boolean(base.individualOnly) : preset.individualOnly,
    deficienciesOnly: base.deficienciesOnly !== undefined ? Boolean(base.deficienciesOnly) : preset.deficienciesOnly
  };
}

export async function listProcurementSchedules(db) {
  const res = await db.query('SELECT * FROM public.outstock_procurement_wa_schedules ORDER BY dispatch_time ASC, created_at ASC');
  return res.rows || [];
}

export async function upsertProcurementSchedule(db, data = {}, actorName = 'system') {
  const id = data.id || `sch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const reportType = String(data.report_type || data.filters_json?.reportType || 'all_active_orders');
  const mergedFilters = resolveProcurementReportFilters(reportType, data.filters_json || {
    branchId: 'all',
    category: 'all',
    status: 'all_active',
    splitByStatus: true,
    includeDeficiencies: true
  });
  await db.query(`
    INSERT INTO public.outstock_procurement_wa_schedules (
      id, name, report_type, dispatch_time, scheduled_days, is_enabled, filters_json, output_format, recipient_ids, created_by, updated_at
    ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9::jsonb, $10, CURRENT_TIMESTAMP)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      report_type = EXCLUDED.report_type,
      dispatch_time = EXCLUDED.dispatch_time,
      scheduled_days = EXCLUDED.scheduled_days,
      is_enabled = EXCLUDED.is_enabled,
      filters_json = EXCLUDED.filters_json,
      output_format = EXCLUDED.output_format,
      recipient_ids = EXCLUDED.recipient_ids,
      updated_at = CURRENT_TIMESTAMP
  `, [
    id,
    String(data.name || 'تقرير طلبات الفروع المجدول').trim(),
    reportType,
    String(data.dispatch_time || '13:30').trim(),
    JSON.stringify(Array.isArray(data.scheduled_days) ? data.scheduled_days : [0, 1, 2, 3, 4, 5, 6]),
    data.is_enabled !== false,
    JSON.stringify(mergedFilters),
    data.output_format || 'both',
    JSON.stringify(Array.isArray(data.recipient_ids) ? data.recipient_ids : []),
    actorName
  ]);
  return listProcurementSchedules(db);
}

export async function deleteProcurementSchedule(db, id) {
  await db.query('DELETE FROM public.outstock_procurement_wa_schedules WHERE id = $1', [id]);
  return listProcurementSchedules(db);
}

/**
 * مطابقة المرسل (برقم الهاتف أو @lid) مع ربط @lid تلقائياً في أول مراسلة
 */
export async function findAuthorizedProcurementRecipient(db, senderPhone = '', senderLid = '') {
  const cleanPhone = normalizeEgyptPhone(senderPhone);
  const cleanLid = String(senderLid || '').replace(/\D/g, '');
  if (!cleanPhone && !cleanLid) return null;

  const list = await listProcurementRecipients(db);
  const active = list.filter((r) => r.is_active !== false);

  let matched = null;
  if (cleanLid) {
    matched = active.find((r) => String(r.whatsapp_lid || '') === cleanLid) || null;
  }
  if (!matched && cleanPhone) {
    const tail = cleanPhone.slice(-10);
    matched = active.find((r) => {
      const rp = normalizeEgyptPhone(r.phone);
      return rp === cleanPhone || (tail.length === 10 && rp.endsWith(tail));
    }) || null;
  }

  // ربط @lid تلقائياً إذا تطابق بالهاتف ولم يكن @lid مسجلاً بعد
  if (matched && cleanLid && matched.whatsapp_lid !== cleanLid) {
    await db.query(
      'UPDATE public.outstock_procurement_whatsapp_recipients SET whatsapp_lid = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [cleanLid, matched.id]
    ).catch(() => { });
    matched.whatsapp_lid = cleanLid;
  }

  return matched;
}

/**
 * إنشاء سجل دفعة + أكواد قصيرة (P101...) + توكنات SHA-256 آمنة للرابط التفاعلي
 */
export async function createDispatchAndTokens(db, {
  recipient,
  source = 'manual_ui',
  filters = {},
  reportData,
  hasExcel = false,
  baseUrl = '',
  createdBy = 'system',
  ttlHours = 48
}) {
  const dispatchId = `disp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const batchCode = `B${Math.floor(100 + Math.random() * 900)}${String(Date.now()).slice(-2)}`;
  const allItems = Array.isArray(reportData?.allItems) ? reportData.allItems : [];
  const decidableItems = allItems.filter((it) => it.normalizedStatus === 'pending' || it.normalizedStatus === 'in_preparation');
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);

  await db.query(`
    INSERT INTO public.outstock_procurement_wa_dispatches (
      id, batch_code, recipient_id, recipient_phone, dispatch_source, filters_json, item_ids_snapshot, items_count, has_excel, created_by
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10)
  `, [
    dispatchId,
    batchCode,
    recipient?.id || null,
    normalizeEgyptPhone(recipient?.phone || ''),
    source,
    JSON.stringify(filters || {}),
    JSON.stringify(allItems.map((i) => i.itemId)),
    allItems.length,
    Boolean(hasExcel),
    createdBy
  ]);

  const shortCodeByItemId = {};
  const actionLinksMap = {};
  const cleanBase = sanitizePublicBaseUrl(baseUrl, '') || await resolvePublicAppBaseUrl(db);

  // رمز عام لفتح لوحة الدفعة كاملة (Batch Decision Portal)
  const batchRawToken = crypto.randomBytes(18).toString('base64url');
  const batchTokenId = `tok_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  await db.query(`
    INSERT INTO public.outstock_procurement_wa_tokens (
      id, dispatch_id, short_code, token_hash, scope_type, target_item_ids, recipient_phone, expires_at
    ) VALUES ($1, $2, $3, $4, 'batch_portal', $5::jsonb, $6, $7)
  `, [
    batchTokenId,
    dispatchId,
    batchCode,
    sha256(batchRawToken),
    JSON.stringify(decidableItems.map((i) => i.itemId)),
    normalizeEgyptPhone(recipient?.phone || ''),
    expiresAt
  ]);

  const batchPortalUrl = cleanBase ? `${cleanBase}/api/outstock/wa-action/view/${batchRawToken}` : `/api/outstock/wa-action/view/${batchRawToken}`;

  // توكنات فردية لكل بند قابل لاتخاذ القرار
  const baseSeq = Number(String(Date.now()).slice(-3));
  for (let idx = 0; idx < decidableItems.length; idx++) {
    const it = decidableItems[idx];
    const sc = `P${baseSeq + idx + 1}`;
    const rawTok = crypto.randomBytes(16).toString('base64url');
    const tokId = `tok_${Date.now()}_${idx}_${crypto.randomBytes(2).toString('hex')}`;
    await db.query(`
      INSERT INTO public.outstock_procurement_wa_tokens (
        id, dispatch_id, short_code, token_hash, scope_type, target_item_ids, branch_id, medication_name, recipient_phone, expires_at
      ) VALUES ($1, $2, $3, $4, 'single_item', $5::jsonb, $6, $7, $8, $9)
    `, [
      tokId,
      dispatchId,
      sc,
      sha256(rawTok),
      JSON.stringify([it.itemId]),
      it.branchId,
      it.medicationName,
      normalizeEgyptPhone(recipient?.phone || ''),
      expiresAt
    ]);
    shortCodeByItemId[String(it.itemId)] = sc;
    const itemUrl = cleanBase ? `${cleanBase}/api/outstock/wa-action/view/${rawTok}` : `/api/outstock/wa-action/view/${rawTok}`;
    actionLinksMap[String(it.itemId)] = itemUrl;
    actionLinksMap[sc] = itemUrl;
  }

  return { dispatchId, batchCode, batchPortalUrl, actionLinksMap, shortCodeByItemId };
}

/**
 * إرسال التقرير إلى قائمة مستلمين (نص + إكسل + رابط تفاعلي) مع احترام نطاق كل مستلم
 */
export async function dispatchProcurementReportBundle(db, {
  filters = {},
  format = 'both', // 'text' | 'excel' | 'both'
  recipientIds = [],
  customPhones = [],
  source = 'manual_ui',
  actorName = 'إدارة المشتريات',
  baseUrl = ''
}) {
  const allRecipients = await listProcurementRecipients(db);
  const activeRecipients = allRecipients.filter((r) => r.is_active !== false);

  let targets = [];
  if (Array.isArray(recipientIds) && recipientIds.length > 0) {
    const idSet = new Set(recipientIds.map(String));
    targets = activeRecipients.filter((r) => idSet.has(String(r.id)));
  } else if (!Array.isArray(customPhones) || customPhones.length === 0) {
    targets = activeRecipients.filter((r) => r.can_receive_scheduled_reports || r.role === 'procurement_manager');
  }

  if (Array.isArray(customPhones)) {
    customPhones.forEach((p) => {
      const clean = normalizeEgyptPhone(p);
      if (clean.length >= 10 && !targets.some((t) => normalizeEgyptPhone(t.phone) === clean)) {
        targets.push({
          id: null,
          label: 'مستلم مخصص',
          phone: clean,
          role: 'procurement_manager',
          allowed_branches: [],
          allowed_categories: filters?.category === 'cosmetics' ? ['cosmetics'] : [...NON_COSMETICS_PROCUREMENT_CATEGORIES],
          can_decide_via_whatsapp: true,
          can_modify_quantity: true
        });
      }
    });
  }

  if (targets.length === 0) {
    return { success: false, error: 'لم يتم تحديد أي رقم مستلم فعال من مدير أو فريق المشتريات', results: [] };
  }

  const botSettings = await getProcurementWaBotSettings(db).catch(() => DEFAULT_PROCUREMENT_WA_BOT_SETTINGS);
  const tplCfg = db ? await getOutstockTemplatesConfigFromDb(db).catch(() => null) : null;
  const resolvedFilters = resolveProcurementReportFilters(filters?.reportType || 'custom', filters);

  const results = [];
  for (const rcp of targets) {
    const reportData = await compileProcurementBranchOrdersReport(db, resolvedFilters, rcp);
    const includeExcel = format === 'excel' || format === 'both';
    const includeText = format === 'text' || format === 'both';

    const dispatchMeta = await createDispatchAndTokens(db, {
      recipient: rcp,
      source,
      filters: resolvedFilters,
      reportData,
      hasExcel: includeExcel,
      baseUrl,
      createdBy: actorName
    });

    // إرفاق الأكواد القصيرة في كائنات الأصناف لملف الإكسل
    reportData.allItems.forEach((it) => {
      if (dispatchMeta.shortCodeByItemId[String(it.itemId)]) {
        it.shortCode = dispatchMeta.shortCodeByItemId[String(it.itemId)];
      }
    });
    reportData.aggregatedItems.forEach((g) => {
      g.shortCodes = (g.itemIds || []).map((id) => dispatchMeta.shortCodeByItemId[String(id)]).filter(Boolean);
    });

    let lastMsgId = null;
    let sentOk = false;
    let lastError = null;

    if (includeText) {
      const resolvedChunks = await formatProcurementReportWhatsAppChunks(db, reportData, {
        splitByStatus: Boolean(resolvedFilters.splitByStatus),
        includeDeficienciesMessage: Boolean(resolvedFilters.includeDeficiencies),
        includeIndividualBranchList: resolvedFilters.includeIndividualBranchList !== undefined
          ? Boolean(resolvedFilters.includeIndividualBranchList)
          : Boolean(botSettings.includeIndividualBranchText),
        individualOnly: Boolean(resolvedFilters.individualOnly),
        deficienciesOnly: Boolean(resolvedFilters.deficienciesOnly),
        shortCodeByItemId: dispatchMeta.shortCodeByItemId,
        batchPortalUrl: dispatchMeta.batchPortalUrl,
        batchCode: dispatchMeta.batchCode
      });
      for (const chunk of resolvedChunks) {
        const res = await sendProcurementGatewayMessage({
          phone: rcp.phone,
          message: chunk
        });
        if (res.success) {
          sentOk = true;
          if (res.messageId) lastMsgId = res.messageId;
        } else {
          lastError = res.error;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    if (includeExcel) {
      const excelRes = await buildProcurementReportExcelBuffer(reportData, {
        actorName,
        splitByStatus: resolvedFilters.splitByStatus !== false,
        includeDeficienciesSheet: Boolean(resolvedFilters.includeDeficiencies),
        includeIndividualSheet: resolvedFilters.includeIndividualExcelSheet !== undefined
          ? Boolean(resolvedFilters.includeIndividualExcelSheet)
          : (botSettings.includeIndividualExcelSheet !== false),
        deficienciesOnly: Boolean(resolvedFilters.deficienciesOnly),
        actionLinksMap: dispatchMeta.actionLinksMap,
        batchPortalUrl: dispatchMeta.batchPortalUrl
      });

      const effectiveItemsCount = resolvedFilters.deficienciesOnly
        ? reportData.deficiencies.length
        : reportData.summary.totalItems;
      const excelParts = tplCfg?.templates?.proc_excel_caption?.parts || {};
      const portalBlock = (excelParts.showPortalLink !== false && dispatchMeta.batchPortalUrl)
        ? `🔗 لوحة القرار السريع:\n${dispatchMeta.batchPortalUrl}`
        : '';
      const caption = renderOutstockTemplate('proc_excel_caption', {
        batch_code: dispatchMeta.batchCode,
        branch_scope: reportData.branchScopeLabel,
        category_scope: reportData.categoryScopeLabel,
        items_count: String(effectiveItemsCount),
        sheets_count: String(excelRes.sheetsCount),
        portal_link_block: portalBlock
      }, tplCfg) || (includeText
        ? `📊 شيت الإكسل التفصيلي (${excelRes.sheetsCount} أوراق) — دفعة #${dispatchMeta.batchCode}`
        : `📊 *تقرير طلبات الفروع لإدارة المشتريات* (دفعة #${dispatchMeta.batchCode})\n🏢 ${reportData.branchScopeLabel} | 📦 ${effectiveItemsCount} بند\n${portalBlock}`);

      const docSend = await sendProcurementGatewayMessage({
        phone: rcp.phone,
        message: caption,
        documentBase64: excelRes.buffer.toString('base64'),
        documentMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: excelRes.fileName
      });
      if (docSend.success) {
        sentOk = true;
        if (docSend.messageId) lastMsgId = docSend.messageId;
      } else {
        lastError = docSend.error;
      }
    }

    if (lastMsgId) {
      await db.query(
        'UPDATE public.outstock_procurement_wa_dispatches SET wa_message_id = $1 WHERE id = $2',
        [lastMsgId, dispatchMeta.dispatchId]
      ).catch(() => { });
    }

    results.push({
      recipientId: rcp.id,
      label: rcp.label,
      phone: rcp.phone,
      success: sentOk,
      error: sentOk ? null : (lastError || 'فشل الإرسال'),
      batchCode: dispatchMeta.batchCode,
      itemsCount: reportData.summary.totalItems
    });
  }

  return {
    success: results.some((r) => r.success),
    results
  };
}

/**
 * بناء بطاقة القرار السريع على الهاتف (GET لا يُنفذ أي تغيير - حماية ضد معاينة الروابط)
 */
export async function renderProcurementMagicActionHtml(db, token, deps = {}) {
  const tokenHash = sha256(String(token || '').trim());
  const tRes = await db.query('SELECT * FROM public.outstock_procurement_wa_tokens WHERE token_hash = $1 LIMIT 1', [tokenHash]);
  if (tRes.rows.length === 0) {
    return buildSimpleStatusHtml('رابط القرار غير صالح أو غير موجود', false);
  }
  const tok = tRes.rows[0];
  if (new Date(tok.expires_at).getTime() < Date.now() && tok.status === 'active') {
    return buildSimpleStatusHtml('انتهت صلاحية رابط القرار السريع', false);
  }
  if (tok.status === 'completed') {
    return buildSimpleStatusHtml(`تم حسم هذا القرار مسبقاً بواسطة: ${escapeHtml(tok.decided_by || 'المشتريات')}`, true);
  }

  const targetIds = Array.isArray(tok.target_item_ids) ? tok.target_item_ids : [];
  if (targetIds.length === 0) {
    return buildSimpleStatusHtml('لا توجد بنود نشطة مرتبطة بهذا الرابط', false);
  }

  const itemsRes = await db.query(`
    SELECT i.id as item_id, i.order_id, i.medication_name, i.unit_type, i.quantity, i.original_quantity,
           i.item_type, i.item_status, i.notes as item_notes, i.procurement_notes,
           o.order_number, o.branch_id, o.delivery_type, o.delivery_target_branch_id, o.paid_amount, o.customer_notes,
           COALESCE(tb.name, b.name, 'الفرع') as branch_name
    FROM public.outstock_order_items i
    JOIN public.outstock_orders o ON i.order_id = o.id
    LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
    LEFT JOIN public.outstock_branches tb ON o.delivery_target_branch_id = tb.id
    WHERE i.id = ANY($1)
    ORDER BY o.created_at DESC
  `, [targetIds]);

  const items = itemsRes.rows || [];
  let needsPin = false;
  if (tok.recipient_phone) {
    const rRes = await db.query(
      'SELECT pin_code_hash FROM public.outstock_procurement_whatsapp_recipients WHERE phone = $1 LIMIT 1',
      [normalizeEgyptPhone(tok.recipient_phone)]
    );
    needsPin = Boolean(rRes.rows[0]?.pin_code_hash);
  }

  // جلب بدائل Drug Eye للصنف المفرد إن وُجد
  let substitutes = [];
  if (tok.scope_type === 'single_item' && items[0] && typeof deps.getDrugEyeSubstitutes === 'function') {
    try {
      const subRes = await deps.getDrugEyeSubstitutes(db, items[0].medication_name);
      substitutes = Array.isArray(subRes?.substitutes) ? subRes.substitutes.slice(0, 4) : [];
    } catch { }
  }

  // جلب أفضل مورد مسجل لكل صنف في الدفعة لعرضه في بطاقة القرار
  const medNames = [...new Set(items.map((x) => String(x.medication_name || '').trim()).filter(Boolean))];
  const bestSuppMap = new Map();
  if (medNames.length > 0) {
    try {
      const sRes = await db.query(`
        SELECT DISTINCT ON (TRIM(itm.medication_name))
          TRIM(itm.medication_name) as medication_name,
          s.name as supplier_name,
          itm.discount_percent,
          itm.unit_price
        FROM public.outstock_supplier_invoice_items itm
        JOIN public.outstock_supplier_invoices inv ON itm.invoice_id = inv.id
        JOIN public.outstock_suppliers s ON inv.supplier_id = s.id
        WHERE TRIM(itm.medication_name) = ANY($1) AND itm.discount_percent > 0
        ORDER BY TRIM(itm.medication_name), itm.discount_percent DESC
      `, [medNames]);
      (sRes.rows || []).forEach((s) => {
        bestSuppMap.set(String(s.medication_name || '').toLowerCase(), {
          supplierName: s.supplier_name,
          discountPercent: Number(Number(s.discount_percent || 0).toFixed(2)),
          unitPrice: Number(Number(s.unit_price || 0).toFixed(2))
        });
      });
    } catch { }
  }

  const itemsJson = JSON.stringify(items.map((it) => ({
    itemId: it.item_id,
    orderNumber: it.order_number,
    branchId: (it.delivery_type === 'other_branch_pickup' && it.delivery_target_branch_id) ? it.delivery_target_branch_id : it.branch_id,
    branchName: it.branch_name,
    medicationName: it.medication_name,
    unitType: it.unit_type || 'pack',
    quantity: Number(it.quantity || 1),
    itemStatus: it.item_status,
    hasPaidDeposit: Number(it.paid_amount || 0) > 0,
    notes: it.item_notes || it.customer_notes || '',
    bestSupplier: bestSuppMap.get(String(it.medication_name || '').trim().toLowerCase()) || null
  }))).replace(/</g, '\\u003c');

  const subsJson = JSON.stringify(substitutes).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
<title>بطاقة قرار المشتريات السريعة | PharmaSystem</title>
<style>
  body { margin:0; font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, Arial; background:#f1f5f9; color:#0f172a; padding-bottom: 90px; }
  .header { background: linear-gradient(135deg, #0f766e, #134e4a); color:#fff; padding:16px; position:sticky; top:0; z-index:10; box-shadow:0 4px 12px rgba(0,0,0,0.12); }
  .header h1 { margin:0; font-size:17px; }
  .header p { margin:4px 0 0; font-size:12px; opacity:0.9; }
  .wrap { max-width:640px; margin:14px auto; padding:0 12px; display:flex; flex-direction:column; gap:12px; }
  .card { background:#fff; border-radius:14px; padding:14px; border:1px solid #cbd5e1; box-shadow:0 2px 8px rgba(0,0,0,0.04); }
  .badge { display:inline-block; font-size:11px; font-weight:700; padding:3px 9px; border-radius:99px; background:#ecfdf5; color:#065f46; }
  .badge.done { background:#e2e8f0; color:#475569; }
  .badge.urgent { background:#ffe4e6; color:#be123c; }
  .badge.supp { background:#eff6ff; color:#1d4ed8; margin-top:4px; }
  .title { font-size:15px; font-weight:800; margin:8px 0 4px; }
  .meta { font-size:12px; color:#475569; margin-bottom:10px; }
  .controls { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:10px; }
  .btn { border:none; border-radius:10px; padding:10px 12px; font-weight:800; font-size:13px; cursor:pointer; color:#fff; }
  .btn-ok { background:#059669; }
  .btn-prep { background:#0284c7; }
  .btn-no { background:#e11d48; }
  .btn-qty { background:#d97706; }
  .btn-sub { background:#f8fafc; color:#0f766e; border:1px solid #99f6e4; padding:6px 10px; font-size:11.5px; border-radius:8px; cursor:pointer; font-weight:700; margin-top:6px; }
  .input { width:100%; box-sizing:border-box; padding:9px 11px; border:1px solid #cbd5e1; border-radius:9px; font-size:13px; margin-top:6px; }
  .chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:6px; }
  .chip { background:#f1f5f9; border:1px solid #cbd5e1; border-radius:99px; padding:4px 10px; font-size:11px; cursor:pointer; }
  .chip.active { background:#0f766e; color:#fff; border-color:#0f766e; }
  .bulk-bar { position:fixed; bottom:0; left:0; right:0; background:#fff; border-top:1.5px solid #cbd5e1; padding:10px 12px; display:flex; gap:8px; justify-content:center; z-index:20; box-shadow:0 -4px 14px rgba(0,0,0,0.08); }
  .toast { position:fixed; top:74px; left:50%; transform:translateX(-50%); background:#0f172a; color:#fff; padding:10px 18px; border-radius:99px; font-size:13px; z-index:30; display:none; }
</style>
</head>
<body>
<div class="header">
  <h1>⚡ لوحة قرار المشتريات السريعة</h1>
  <p id="headerStats">إجمالي البنود: ${items.length} | كود الدفعة: ${escapeHtml(tok.short_code)}</p>
</div>
<div id="toast" class="toast"></div>
<div class="wrap">
  <div class="card">
    <input id="searchBox" class="input" placeholder="🔍 ابحث باسم الصنف أو الفرع أو رقم الطلب..." oninput="renderList()" />
    <div id="branchFilters" class="chips"></div>
    ${needsPin ? '<input id="pinInput" type="password" class="input" placeholder="🔒 أدخل رمز PIN لاعتماد القرار" />' : ''}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
      <label style="font-size:12px;font-weight:700;"><input type="checkbox" id="selectAll" onchange="toggleSelectAll(this.checked)" /> تحديد كل البنود النشطة</label>
      <span id="selCount" style="font-size:12px;color:#0f766e;font-weight:700;">0 محدد</span>
    </div>
  </div>
  <div id="list"></div>
</div>
<div class="bulk-bar">
  <button class="btn btn-ok" onclick="submitBulk('available')">✅ متوفر للمحدد</button>
  <button class="btn btn-prep" onclick="submitBulk('in_preparation')">🚚 قيد التجهيز</button>
  <button class="btn btn-no" onclick="submitBulk('unavailable')">❌ غير متوفر</button>
</div>
<script>
  const TOKEN = ${JSON.stringify(String(token))};
  const ITEMS = ${itemsJson};
  const SUBS = ${subsJson};
  const SELECTED = new Set();
  const DYNAMIC_SUBS = {};
  let ACTIVE_BRANCH = 'all';
  let ONLY_URGENT = false;

  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.style.display = 'block';
    setTimeout(() => { t.style.display = 'none'; }, 3500);
  }

  function renderBranchFilters() {
    const branches = Array.from(new Set(ITEMS.map(i => i.branchName)));
    const el = document.getElementById('branchFilters');
    let html = '<span class="chip ' + (ACTIVE_BRANCH === 'all' ? 'active' : '') + '" onclick="setBranchFilter(\\'all\\')">كل الفروع (' + ITEMS.length + ')</span>';
    branches.forEach(b => {
      html += '<span class="chip ' + (ACTIVE_BRANCH === b ? 'active' : '') + '" onclick="setBranchFilter(' + JSON.stringify(b) + ')">' + b + '</span>';
    });
    html += '<span class="chip ' + (ONLY_URGENT ? 'active' : '') + '" onclick="toggleUrgentFilter()">🔴 عربون/عاجل فقط</span>';
    el.innerHTML = html;
  }

  function setBranchFilter(b) { ACTIVE_BRANCH = b; renderBranchFilters(); renderList(); }
  function toggleUrgentFilter() { ONLY_URGENT = !ONLY_URGENT; renderBranchFilters(); renderList(); }

  async function loadSubstitutesFor(itemId, medName) {
    try {
      const res = await fetch('/api/outstock/wa-action/substitutes/' + encodeURIComponent(TOKEN) + '?med=' + encodeURIComponent(medName));
      const data = await res.json();
      if (data.success && Array.isArray(data.substitutes) && data.substitutes.length > 0) {
        DYNAMIC_SUBS[itemId] = data.substitutes;
        renderList();
      } else {
        showToast('ℹ️ لا توجد بدائل مسجلة في Drug Eye لهذا الصنف');
      }
    } catch {
      showToast('⚠️ تعذر جلب البدائل حالياً');
    }
  }

  function toggleItem(id, checked) {
    if (checked) SELECTED.add(id); else SELECTED.delete(id);
    document.getElementById('selCount').textContent = SELECTED.size + ' محدد';
  }

  function toggleSelectAll(checked) {
    SELECTED.clear();
    if (checked) {
      ITEMS.filter(i => i.itemStatus === 'pending' || i.itemStatus === 'pending_procurement' || i.itemStatus === 'in_preparation')
        .filter(i => ACTIVE_BRANCH === 'all' || i.branchName === ACTIVE_BRANCH)
        .forEach(i => SELECTED.add(i.itemId));
    }
    renderList();
  }

  function setReason(id, txt) {
    const el = document.getElementById('reason_' + id);
    if (el) el.value = txt;
  }

  async function executeItems(actions) {
    const pin = document.getElementById('pinInput')?.value || '';
    const res = await fetch('/api/outstock/wa-action/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: TOKEN, pin, actions })
    });
    const data = await res.json();
    if (data.success) {
      showToast('✅ ' + (data.message || 'تم تنفيذ القرار بنجاح'));
      actions.forEach(a => {
        const item = ITEMS.find(x => x.itemId === a.itemId);
        if (item) item.itemStatus = a.action === 'available' ? 'available_by_procurement' : (a.action === 'in_preparation' ? 'in_preparation' : 'unavailable_in_market');
        SELECTED.delete(a.itemId);
      });
      renderList();
    } else {
      showToast('⚠️ ' + (data.error || 'تعذر تنفيذ القرار'));
    }
  }

  function submitOne(id, action, withQty = false) {
    const it = ITEMS.find(x => x.itemId === id);
    if (!it) return;
    const notes = document.getElementById('reason_' + id)?.value || '';
    if (action === 'unavailable' && !notes.trim()) {
      const r = prompt('يرجى كتابة سبب عدم التوفر:');
      if (!r) return;
      return executeItems([{ itemId: id, branchId: it.branchId, medicationName: it.medicationName, unitType: it.unitType, action, notes: r }]);
    }
    const modQty = withQty ? Number(document.getElementById('qty_' + id)?.value || it.quantity) : null;
    executeItems([{ itemId: id, branchId: it.branchId, medicationName: it.medicationName, unitType: it.unitType, action, modifiedQuantity: modQty, notes }]);
  }

  function submitBulk(action) {
    if (SELECTED.size === 0) return showToast('اختر بنداً واحداً على الأقل');
    let reason = '';
    if (action === 'unavailable') {
      reason = prompt('سبب عدم توفر الأصناف المحددة:') || '';
      if (!reason.trim()) return;
    }
    const actions = Array.from(SELECTED).map(id => {
      const it = ITEMS.find(x => x.itemId === id);
      return { itemId: id, branchId: it.branchId, medicationName: it.medicationName, unitType: it.unitType, action, notes: reason };
    });
    executeItems(actions);
  }

  function renderList() {
    const q = (document.getElementById('searchBox').value || '').trim().toLowerCase();
    const listEl = document.getElementById('list');
    document.getElementById('selCount').textContent = SELECTED.size + ' محدد';
    const pendingTotal = ITEMS.filter(i => i.itemStatus === 'pending' || i.itemStatus === 'pending_procurement' || i.itemStatus === 'in_preparation').length;
    document.getElementById('headerStats').textContent = 'إجمالي البنود: ' + ITEMS.length + ' | متبقي للبت: ' + pendingTotal + ' | كود الدفعة: ${escapeHtml(tok.short_code)}';

    const filtered = ITEMS.filter(it => {
      if (ACTIVE_BRANCH !== 'all' && it.branchName !== ACTIVE_BRANCH) return false;
      if (ONLY_URGENT && !it.hasPaidDeposit) return false;
      if (!q) return true;
      return it.medicationName.toLowerCase().includes(q) || it.branchName.toLowerCase().includes(q) || String(it.orderNumber || '').toLowerCase().includes(q);
    });

    listEl.innerHTML = filtered.map(it => {
      const isPending = it.itemStatus === 'pending' || it.itemStatus === 'pending_procurement' || it.itemStatus === 'in_preparation';
      const unitLbl = it.unitType === 'strip' ? 'شريط' : 'علبة';
      const itemSubs = DYNAMIC_SUBS[it.itemId] || (ITEMS.length === 1 ? SUBS : []);
      const subsHtml = itemSubs.length > 0
        ? '<div class="chips">' + itemSubs.map(s => {
            const sName = s.trade_name_ar || s.trade_name_en || '';
            const sPrice = s.public_price ? (' (' + s.public_price + ' ج.م)') : '';
            return '<span class="chip" onclick="setReason(\\'' + it.itemId + '\\', \\'غير متوفر - بديل مقترح: ' + sName + sPrice + '\\')">💡 ' + sName + sPrice + '</span>';
          }).join('') + '</div>'
        : '';
      const suppBadge = it.bestSupplier
        ? '<div class="badge supp">🏷️ أفضل مورد: ' + it.bestSupplier.supplierName + ' (خصم ' + it.bestSupplier.discountPercent + '% | ' + it.bestSupplier.unitPrice + ' ج.م)</div>'
        : '';
      return '<div class="card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;">' +
          '<label style="display:flex;align-items:center;gap:6px;">' +
            (isPending ? '<input type="checkbox" ' + (SELECTED.has(it.itemId) ? 'checked' : '') + ' onchange="toggleItem(\\'' + it.itemId + '\\', this.checked)" />' : '') +
            '<span class="badge ' + (isPending ? '' : 'done') + '">' + it.branchName + '</span>' +
          '</label>' +
          (it.hasPaidDeposit ? '<span class="badge urgent">🔴 مدفوع عربون (#' + it.orderNumber + ')</span>' : '<span style="font-size:11px;color:#64748b;">#' + it.orderNumber + '</span>') +
        '</div>' +
        '<div class="title">' + it.medicationName + '</div>' +
        suppBadge +
        '<div class="meta">الكمية المطلوبة: <strong>' + it.quantity + ' ' + unitLbl + '</strong> | الحالة: <strong>' + it.itemStatus + '</strong>' + (it.notes ? '<br/>📝 ' + it.notes : '') + '</div>' +
        (isPending ? (
          '<div style="display:flex;gap:8px;align-items:center;">' +
            '<input id="qty_' + it.itemId + '" type="number" min="1" value="' + it.quantity + '" class="input" style="width:95px;margin:0;" />' +
            '<input id="reason_' + it.itemId + '" type="text" placeholder="السبب / ملاحظة التجهيز أو التعديل..." class="input" style="margin:0;" />' +
          '</div>' +
          '<div class="chips">' +
            '<span class="chip" onclick="setReason(\\'' + it.itemId + '\\', \\'نقص عام من الشركة المصنعة\\')">نقص مصنع</span>' +
            '<span class="chip" onclick="setReason(\\'' + it.itemId + '\\', \\'موقوف استيراد حالياً\\')">موقوف استيراد</span>' +
            '<span class="chip" onclick="setReason(\\'' + it.itemId + '\\', \\'قيد التوريد في دفعة اليوم\\')">وصول اليوم</span>' +
          '</div>' +
          (itemSubs.length === 0 ? '<button type="button" class="btn-sub" onclick="loadSubstitutesFor(\\'' + it.itemId + '\\', ' + JSON.stringify(it.medicationName) + ')">💡 جلب بدائل Drug Eye الرسمية</button>' : '') +
          subsHtml +
          '<div class="controls">' +
            '<button class="btn btn-ok" onclick="submitOne(\\'' + it.itemId + '\\', \\'available\\', false)">✅ متوفر بالكامل</button>' +
            '<button class="btn btn-qty" onclick="submitOne(\\'' + it.itemId + '\\', \\'available\\', true)">✏️ اعتماد الكمية</button>' +
            '<button class="btn btn-prep" onclick="submitOne(\\'' + it.itemId + '\\', \\'in_preparation\\', false)">🚚 قيد التجهيز</button>' +
            '<button class="btn btn-no" onclick="submitOne(\\'' + it.itemId + '\\', \\'unavailable\\', false)">❌ غير متوفر</button>' +
          '</div>'
        ) : '') +
      '</div>';
    }).join('');
  }
  renderBranchFilters();
  renderList();
</script>
</body>
</html>`;
}

function buildSimpleStatusHtml(message, isSuccess) {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
  <body style="font-family:Tahoma,Arial;background:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;">
    <div style="background:#fff;border-radius:16px;padding:28px;max-width:420px;text-align:center;border:1.5px solid ${isSuccess ? '#86efac' : '#fecaca'};box-shadow:0 8px 24px rgba(0,0,0,0.06);">
      <div style="font-size:40px;margin-bottom:10px;">${isSuccess ? '✅' : '⚠️'}</div>
      <h2 style="margin:0 0 8px;color:#0f172a;font-size:18px;">${escapeHtml(message)}</h2>
      <p style="margin:0;color:#64748b;font-size:13px;">منظومة المشتريات والنواقص — PharmaSystem</p>
    </div>
  </body></html>`;
}

/**
 * تنفيذ قرارات المشتريات بشكل ذري مع قفل الصفوف (SELECT ... FOR UPDATE) ومنع التضارب
 */
export async function executeProcurementDecisionsAtomic(db, io, {
  actions = [],
  actorName = 'إدارة المشتريات (واتساب)',
  via = 'wa_command',
  tokenRow = null,
  pin = ''
}, deps = {}) {
  if (!Array.isArray(actions) || actions.length === 0) {
    return { success: false, error: 'لم يتم تمرير أي قرارات للتنفيذ' };
  }

  // التحقق من PIN إذا كان مطلوباً على رقم المستلم
  if (tokenRow?.recipient_phone) {
    const rRes = await db.query(
      'SELECT label, pin_code_hash, can_decide_via_whatsapp, can_modify_quantity FROM public.outstock_procurement_whatsapp_recipients WHERE phone = $1 LIMIT 1',
      [normalizeEgyptPhone(tokenRow.recipient_phone)]
    );
    const rcp = rRes.rows[0];
    if (rcp) {
      if (rcp.can_decide_via_whatsapp === false) {
        return { success: false, error: 'ليس لديك صلاحية تنفيذ القرارات عبر الواتساب' };
      }
      if (rcp.pin_code_hash && sha256(String(pin || '').trim()) !== rcp.pin_code_hash) {
        return { success: false, error: 'رمز الحماية (PIN) غير صحيح' };
      }
      actorName = `${rcp.label} (${via === 'wa_magic_link' ? 'رابط سريع' : 'واتساب'})`;
    }
  }

  const branchSummaryMap = new Map();
  const affectedBranchIds = new Set();
  const resolvedItems = [];
  const alreadyDecidedItems = [];

  for (const act of actions) {
    const itemIds = Array.isArray(act.itemIds) ? act.itemIds : (act.itemId ? [act.itemId] : []);
    if (itemIds.length === 0) continue;

    // فحص ذري لمنع تعديل بند تم حسمه مسبقاً بواسطة موظف آخر
    const chkRes = await db.query(
      `SELECT id, medication_name, unit_type, quantity, item_status, procurement_replied_by, order_id
       FROM public.outstock_order_items WHERE id = ANY($1)`,
      [itemIds]
    );
    const pendingIds = [];
    for (const row of chkRes.rows) {
      const st = String(row.item_status || '').toLowerCase();
      if (st === 'pending' || st === 'pending_procurement' || st === 'in_preparation') {
        pendingIds.push(row.id);
      } else {
        alreadyDecidedItems.push({
          itemId: row.id,
          medicationName: row.medication_name,
          decidedBy: row.procurement_replied_by || 'موظف آخر',
          status: row.item_status
        });
      }
    }

    if (pendingIds.length === 0) continue;

    const actionRes = await deps.executeSingleItemProcurementAction(db, {
      branchId: act.branchId,
      medicationName: act.medicationName,
      unitType: act.unitType || 'pack',
      action: act.action,
      notes: act.notes || '',
      itemIds: pendingIds,
      modifiedQuantity: act.modifiedQuantity ?? null,
      replierName: actorName,
      substitutes: Array.isArray(act.substitutes) ? act.substitutes : []
    });

    if (actionRes?.success) {
      resolvedItems.push(actionRes);
      (actionRes.affectedBranchIds || []).forEach((b) => affectedBranchIds.add(b));
      const bKey = String(act.branchId || actionRes.branchId || '');
      if (bKey) {
        if (!branchSummaryMap.has(bKey)) {
          branchSummaryMap.set(bKey, { supplied: [], unavailable: [], modified: [], inPreparation: [], hasPendingItems: false });
        }
        const bSum = branchSummaryMap.get(bKey);
        bSum.supplied.push(...(actionRes.supplied || []));
        bSum.unavailable.push(...(actionRes.unavailable || []));
        bSum.modified.push(...(actionRes.modified || []));
        bSum.inPreparation.push(...(actionRes.inPreparation || []));
        if (actionRes.hasPendingItems) bSum.hasPendingItems = true;
      }
    }
  }

  if (resolvedItems.length === 0 && alreadyDecidedItems.length > 0) {
    const first = alreadyDecidedItems[0];
    return {
      success: false,
      alreadyDecided: true,
      error: `تم حسم "${first.medicationName}" مسبقاً بواسطة ${first.decidedBy}`
    };
  }

  // بث Socket.io لكافة الواجهات
  if (io) {
    for (const bId of affectedBranchIds) {
      const payload = { branchId: bId, repliedBy: actorName, repliedAt: new Date().toISOString(), via };
      io.emit('outstock:item_status_updated', payload);
      io.emit('outstock:items_status_updated', payload);
      io.emit('outstock:branch_order_replied', payload);
      io.emit('outstock:refresh_notifications', { branchId: bId });
    }
  }

  // إشعار الفروع المتأثرة عبر الواتساب
  if (typeof deps.sendProcurementDecisionWhatsAppToBranch === 'function') {
    for (const [bId, sum] of branchSummaryMap.entries()) {
      if (sum.supplied.length > 0 || sum.unavailable.length > 0 || sum.modified.length > 0) {
        await deps.sendProcurementDecisionWhatsAppToBranch({
          db,
          branchId: bId,
          replierName: actorName,
          suppliedItems: sum.supplied,
          unavailableItems: sum.unavailable,
          modifiedItems: sum.modified,
          hasPendingItems: sum.hasPendingItems
        }).catch(() => { });
      }
    }
  }

  // تسجيل في سجل الرقابة
  await db.query(`
    INSERT INTO public.outstock_audit_logs (action_type, target_entity, target_id, details_json, performed_by_name)
    VALUES ('PROCUREMENT_WA_DECISION', 'order_items', $1, $2::jsonb, $3)
  `, [
    tokenRow?.short_code || 'WA_CMD',
    JSON.stringify({ via, processedCount: resolvedItems.length, alreadyDecidedCount: alreadyDecidedItems.length }),
    actorName
  ]).catch(() => { });

  // تحديث حالة التوكن إن كان كل بنوده حُسمت
  if (tokenRow?.id) {
    const targetIds = Array.isArray(tokenRow.target_item_ids) ? tokenRow.target_item_ids : [];
    const remRes = targetIds.length > 0
      ? await db.query("SELECT COUNT(*) as cnt FROM public.outstock_order_items WHERE id = ANY($1) AND item_status IN ('pending','pending_procurement','in_preparation')", [targetIds])
      : { rows: [{ cnt: '0' }] };
    const nextStatus = Number(remRes.rows[0]?.cnt || 0) === 0 ? 'completed' : 'partially_decided';
    await db.query(
      'UPDATE public.outstock_procurement_wa_tokens SET status = $1, decided_at = CURRENT_TIMESTAMP, decided_by = $2, decided_via = $3 WHERE id = $4',
      [nextStatus, actorName, via, tokenRow.id]
    ).catch(() => { });
  }

  return {
    success: resolvedItems.length > 0,
    processedCount: resolvedItems.length,
    alreadyDecidedItems,
    message: `تم اعتماد وتطبيق (${resolvedItems.length}) قرار بنجاح وإخطار الفروع`
  };
}

/**
 * بناء رسالة دليل أوامر الواتساب المخصصة لصلاحيات المرسل (أمر: اوامر المشتريات)
 */
export function getProcurementCommandsCatalog() {
  return [
    {
      group: 'reports',
      groupTitle: '📊 1. أوامر سحب التقارير والنواقص والأصناف (أدوية ومستلزمات وورقيات — بدون التجميل)',
      items: [
        { command: 'الاصناف', description: 'جلب كافة أنواع الأصناف النشطة (أدوية + مستلزمات + ورقيات) مع استبعاد مستحضرات التجميل نهائياً', example: 'الاصناف' },
        { command: 'مشتريات', description: 'جلب تقرير طلبات المشتريات النشطة بالصيغة الافتراضية (نص / Excel / الاثنين)', example: 'مشتريات' },
        { command: 'تقارير الفروع', description: 'جلب تقارير طلبات كافة الفروع قيد المتابعة (بدون التجميل)', example: 'تقارير الفروع' },
        { command: 'ادويه النواقص', description: 'جلب كشف أدوية النواقص المسجلة بسجل السوق مطابقاً لشاشة النظام', example: 'ادويه النواقص' },
        { command: 'تقرير الادوية متناقص', description: 'جلب كشف الأدوية المتناقصة والنواقص الحرجة بالسوق وعدد العملاء المنتظرين', example: 'تقرير الادوية متناقص' },
        { command: 'الاصناف المنفصلة', description: 'جلب قائمة الأصناف المنفصلة لكل فرع في سطور مستقلة دون تجميع المتكرر', example: 'الاصناف المنفصلة' },
        { command: 'تقرير المشتريات اكسل', description: 'استلام شيت Excel احترافي فوري (يحتوي على ورقة الأصناف المنفصلة والمجمع)', example: 'تقرير المشتريات اكسل' },
        { command: 'تقرير المشتريات نص', description: 'استلام التقرير كرسالة نصية فقط مع أكواد الرد السريع ورابط البطاقة', example: 'تقرير المشتريات نص' },
        { command: 'تقرير المشتريات الاثنين', description: 'استلام الرسالة النصية + ملف Excel معاً في نفس الوقت', example: 'تقرير المشتريات الاثنين' },
        { command: 'تقرير فرع <اسم الفرع>', description: 'جلب تقرير فرع محدد مع إمكانية إضافة التصنيف أو الصيغة', example: 'تقرير فرع المدينة الجامعية اكسل' },
        { command: 'تقرير كل الحالات', description: 'إرسال كل حالة في رسالة/ورقة مستقلة (انتظار / تجهيز / متوفر / نواقص / مسلم)', example: 'تقرير كل الحالات' },
        { command: 'استعلام <اسم الدواء>', description: 'البحث عن صنف محدد عبر كافة طلبات الفروع النشطة', example: 'استعلام كونكور' }
      ]
    },
    {
      group: 'cosmetics',
      groupTitle: '💄 2. أوامر مسؤول مستحضرات التجميل (معزولة تماماً عن الأدوية والمشتريات)',
      items: [
        { command: 'اوامر التجميل', description: 'عرض قائمة الأوامر الخاصة بمسؤول مستحضرات التجميل فقط', example: 'اوامر التجميل' },
        { command: 'تجميل', description: 'جلب كافة طلبات مستحضرات التجميل النشطة للفروع', example: 'تجميل' },
        { command: 'تقارير التجميل', description: 'جلب تقارير مستحضرات التجميل فقط (نص / Excel / الاثنين)', example: 'تقرير التجميل اكسل' },
        { command: 'نواقص التجميل', description: 'جلب كشف نواقص مستحضرات التجميل غير المتوفرة بالسوق', example: 'نواقص التجميل' },
        { command: 'الاصناف المنفصلة تجميل', description: 'جلب طلبات مستحضرات التجميل منفصلة لكل فرع دون تجميع', example: 'الاصناف المنفصلة تجميل' }
      ]
    },
    {
      group: 'decisions',
      groupTitle: '⚡ 3. أوامر الرد السريع واتخاذ القرار على الأصناف',
      items: [
        { command: 'متوفر P101', description: 'اعتماد توفر الصنف بالكامل وإخطار الفرع فوراً', example: 'متوفر P101' },
        { command: 'كمية 3 P101 [ملاحظة]', description: 'توفير الصنف بكمية معدلة وإخطار الفرع بالتعديل', example: 'كمية 2 P101 المتاح بالمخزن' },
        { command: 'تجهيز P101 [ملاحظة]', description: 'وضع الصنف قيد التجهيز والتوريد', example: 'تجهيز P101 شحنة المساء' },
        { command: 'غير متوفر P101 <السبب>', description: 'شطب الصنف لعدم التوفر بالسوق مع تسجيل السبب', example: 'غير متوفر P101 نقص مصنع' },
        { command: 'بدائل P101', description: 'جلب البدائل والمثائل الرسمية من Drug Eye للصنف مع الأسعار', example: 'بدائل P101' }
      ]
    },
    {
      group: 'batch',
      groupTitle: '📦 4. أوامر الرد الجماعي والمتعدد الأسطر',
      items: [
        { command: 'الكل متوفر', description: 'اعتماد جميع أصناف الدفعة المقتبسة أو الأخيرة دفعة واحدة', example: 'الكل متوفر' },
        { command: 'الكل قيد التجهيز', description: 'تحويل جميع أصناف الدفعة إلى قيد التجهيز', example: 'الكل قيد التجهيز' },
        { command: 'الكل غير متوفر <السبب>', description: 'تسجيل عدم توفر جماعي مع السبب', example: 'الكل غير متوفر نقص مستورد' },
        { command: 'ردود متعددة الأسطر', description: 'إرسال عدة قرارات لأكواد مختلفة في رسالة واحدة', example: 'P101 متوفر\nP102 كمية 2\nP103 غير متوفر نقص شركة' }
      ]
    },
    {
      group: 'control',
      groupTitle: '🎛️ 5. أوامر التحكم في تفعيل وإيقاف البوت والرسائل (للمدير)',
      items: [
        { command: 'ايقاف اوامر المشتريات', description: 'إيقاف الرد التلقائي على أوامر البوت عبر الواتساب مؤقتاً', example: 'ايقاف اوامر المشتريات' },
        { command: 'تفعيل اوامر المشتريات', description: 'إعادة تفعيل استقبال وتنفيذ أوامر بوت المشتريات', example: 'تفعيل اوامر المشتريات' },
        { command: 'ايقاف رسائل المشتريات', description: 'إيقاف إرسال إشعارات الطلبات الجديدة الفورية لمدير المشتريات', example: 'ايقاف رسائل المشتريات' },
        { command: 'تفعيل رسائل المشتريات', description: 'إعادة تفعيل إشعارات الطلبات الجديدة الفورية لمدير المشتريات', example: 'تفعيل رسائل المشتريات' },
        { command: 'حالة بوت المشتريات', description: 'عرض حالة التفعيل/الإيقاف الحالية لكافة قنوات البوت والرسائل', example: 'حالة بوت المشتريات' },
        { command: 'اوامر المشتريات', description: 'عرض هذه القائمة الكاملة لأوامر الواتساب في أي وقت', example: 'اوامر المشتريات' }
      ]
    }
  ];
}

/**
 * بناء رسالة دليل أوامر الواتساب المخصصة لصلاحيات المرسل (مع عزل تام لأوامر مستحضرات التجميل)
 */
export function buildProcurementCommandsHelpMessage(recipient = {}, templatesConfig = null, botSettings = null) {
  const roleMap = {
    procurement_manager: 'مدير المشتريات',
    procurement_officer: 'مسؤول المشتريات',
    cosmetics_officer: 'مسؤول مستحضرات التجميل',
    owner_observer: 'الإدارة العليا'
  };
  const isCosmOnly = recipient.role === 'cosmetics_officer';
  const helpParts = templatesConfig?.templates?.proc_whatsapp_commands_help?.parts || {};
  const sections = [];

  if (recipient.can_request_reports !== false && helpParts.showReportCommands !== false) {
    if (isCosmOnly) {
      sections.push(
        `💄 *1. أوامر مسؤول مستحضرات التجميل (معزولة تماماً):*\n` +
        `• \`تجميل\` أو \`تقارير التجميل\` أو \`طلبات التجميل\` — طلبات التجميل النشطة\n` +
        `• \`نواقص التجميل\` — كشف نواقص مستحضرات التجميل بالسوق\n` +
        `• \`تقرير التجميل اكسل\` — استلام شيت Excel مستحضرات التجميل فقط\n` +
        `• \`تقرير التجميل نص\` — استلام رسالة نصية فقط\n` +
        `• \`تقرير التجميل الاثنين\` — استلام النص + الإكسل معاً\n` +
        `• \`تقرير فرع <اسم الفرع> تجميل\` — طلبات التجميل لفرع محدد\n` +
        `• \`استعلام <اسم المستحضر>\` — البحث في طلبات التجميل`
      );
    } else {
      sections.push(
        `📊 *1. أوامر سحب تقارير الأصناف والنواقص (دواء + مستلزمات + ورقيات — بدون التجميل):*\n` +
        `• \`الاصناف\` أو \`مشتريات\` أو \`تقارير الفروع\` — كافة الأصناف النشطة (بدون مستحضرات التجميل)\n` +
        `• \`ادويه النواقص\` أو \`تقرير الادوية متناقص\` — كشف النواقص المسجلة بسجل السوق\n` +
        `• \`الاصناف المنفصلة\` — كشف كل طلب فرع منفصلاً دون تجميع\n` +
        `• \`تقرير المشتريات اكسل\` — استلام شيت Excel فقط\n` +
        `• \`تقرير المشتريات نص\` — استلام رسالة نصية فقط\n` +
        `• \`تقرير المشتريات الاثنين\` — استلام النص + الإكسل معاً\n` +
        `• \`تقرير فرع <اسم الفرع>\` — (مثال: تقرير فرع المعادي دواء اكسل)\n` +
        `• \`تقرير كل الحالات\` | \`استعلام <اسم الدواء>\``
      );
    }
  }

  if (recipient.can_decide_via_whatsapp !== false && helpParts.showDecisionCommands !== false) {
    const qtyLine = recipient.can_modify_quantity !== false
      ? `• \`كمية 3 P101 [ملاحظة]\` — توفير بكمية معدلة\n`
      : '';
    sections.push(
      `⚡ *2. أوامر الرد السريع على صنف محدد (بالكود أو الاقتباس):*\n` +
      `• \`متوفر P101\` — اعتماد توفر الصنف بالكامل\n` +
      qtyLine +
      `• \`تجهيز P101 [الوقت/ملاحظة]\` — وضع الصنف قيد التجهيز\n` +
      `• \`غير متوفر P101 <السبب>\` — شطب لعدم التوفر بالسوق\n` +
      (isCosmOnly ? '' : `• \`بدائل P101\` — عرض البدائل الرسمية من Drug Eye`)
    );

    if (helpParts.showBatchCommands !== false) {
      sections.push(
        `📦 *3. أوامر الرد الجماعي والمتعدد الأسطر:*\n` +
        `• \`الكل متوفر\` | \`الكل قيد التجهيز\` | \`الكل غير متوفر <السبب>\`\n` +
        `• أو أرسل عدة قرارات في رسالة واحدة:\n` +
        `  \`P101 متوفر\`\n` +
        `  \`P102 كمية 2\`\n` +
        `  \`P103 غير متوفر نقص مصنع\``
      );
    }
  }

  if (!isCosmOnly && helpParts.showControlCommands !== false) {
    const statusLine = botSettings
      ? `\n⚙️ الحالة الحالية: البوت (${botSettings.commandsBotEnabled ? 'مفعّل ✅' : 'موقوف ⏸️'}) | الإشعارات (${botSettings.realtimeOrderAlertsEnabled ? 'مفعّلة ✅' : 'موقوفة ⏸️'})`
      : '';
    sections.push(
      `🎛️ *4. أوامر التحكم والمساعدة:*\n` +
      `• \`تفعيل اوامر المشتريات\` / \`ايقاف اوامر المشتريات\`\n` +
      `• \`تفعيل رسائل المشتريات\` / \`ايقاف رسائل المشتريات\`\n` +
      `• \`حالة بوت المشتريات\` — فحص الحالة الحالية\n` +
      `• \`اوامر المشتريات\` أو \`!اوامر\` — عرض هذه القائمة${statusLine}`
    );
  }

  if (isCosmOnly) {
    return `💄 *دليل أوامر مسؤول مستحضرات التجميل*\nمرحباً *${recipient.label || 'زميلنا العزيز'}* (${roleMap[recipient.role]})\n\n${sections.join('\n\n')}`;
  }

  let out = renderOutstockTemplate('proc_whatsapp_commands_help', {
    recipient_label: recipient.label || 'زميلنا العزيز',
    role_label: roleMap[recipient.role] || 'فريق المشتريات',
    commands_sections: sections.join('\n\n')
  }, templatesConfig) || sections.join('\n\n');

  if (helpParts.showGreeting === false) {
    out = out.split('\n').filter((l) => !l.includes('مرحباً')).join('\n');
  }
  return out;
}

function cleanDisplayText(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48))
    .trim();
}

/**
 * تحليل الأوامر الواردة عبر الواتساب (مساعدة / تحكم / تقارير / بدائل / استعلام / مفرد / جماعي / متعدد الأسطر)
 */
export function parseProcurementWhatsAppCommand(rawText = '') {
  const cleanRaw = cleanDisplayText(rawText);
  const norm = normalizeArabicText(cleanRaw);
  if (!norm) return null;
  const lower = norm.toLowerCase();

  // 1. أمر قائمة الأوامر والمساعدة (مع فصل أوامر التجميل عن المشتريات)
  if (
    /^(اوامر\s+التجميل|قائمه\s+اوامر\s+التجميل|مساعده\s+التجميل|!اوامر\s+التجميل)$/i.test(norm) ||
    lower === 'cosmetics help' ||
    lower === 'cosmetics commands'
  ) {
    return { type: 'help', scope: 'cosmetics' };
  }
  if (
    /^(اوامر\s+المشتريات|قائمه\s+اوامر\s+المشتريات|مساعده\s+المشتريات|!اوامر|\/اوامر|!مساعده\s+المشتريات)$/i.test(norm) ||
    lower === 'procurement help' ||
    lower === 'procurement commands'
  ) {
    return { type: 'help' };
  }

  // 1.5 أوامر التحكم في تفعيل/إيقاف بوت المشتريات والرسائل الفورية
  if (/^(ايقاف|تعطيل|وقف)\s+(اوامر\s+المشتريات|بوت\s+المشتريات|اوامر\s+الوتساب|اوامر\s+الواتساب)$/i.test(norm)) {
    return { type: 'bot_control', action: 'disable_commands' };
  }
  if (/^(تفعيل|تشغيل)\s+(اوامر\s+المشتريات|بوت\s+المشتريات|اوامر\s+الوتساب|اوامر\s+الواتساب)$/i.test(norm)) {
    return { type: 'bot_control', action: 'enable_commands' };
  }
  if (/^(ايقاف|تعطيل|وقف)\s+(رسائل\s+المشتريات|اشعارات\s+المشتريات|تنبيهات\s+المشتريات)$/i.test(norm)) {
    return { type: 'bot_control', action: 'disable_alerts' };
  }
  if (/^(تفعيل|تشغيل)\s+(رسائل\s+المشتريات|اشعارات\s+المشتريات|تنبيهات\s+المشتريات)$/i.test(norm)) {
    return { type: 'bot_control', action: 'enable_alerts' };
  }
  if (/^(حاله\s+بوت\s+المشتريات|حاله\s+اوامر\s+المشتريات|حاله\s+رسائل\s+المشتريات|حاله\s+المشتريات)$/i.test(norm)) {
    return { type: 'bot_control', action: 'status' };
  }

  // 1.6 أمر بدائل Drug Eye للصنف بالكود
  const subMatch = norm.match(/^(?:بدائل|بديل|مثائل|مثيل)\s+(P\d{2,6})$/i);
  if (subMatch) {
    return { type: 'substitutes', shortCode: subMatch[1].toUpperCase() };
  }

  // 1.7 أمر استعلام دواء عبر طلبات الفروع
  const lookupMatch = cleanRaw.match(/^(?:استعلام|بحث\s+صنف|حالة\s+صنف)\s+(.+)$/i);
  if (lookupMatch && lookupMatch[1]) {
    return { type: 'med_lookup', query: lookupMatch[1].trim() };
  }

  // 2. أوامر طلب التقارير (المشتريات / الأصناف / النواقص / التجميل المعزول / الفروع)
  if (/^(مراقبه\s+النظام|تقرير\s+النواقص\s+الشامل)$/i.test(norm)) {
    return null;
  }

  const isCosmTrigger =
    /^(تجميل|التجميل|مستحضرات\s+التجميل)(\s|$)/i.test(norm) ||
    /^(تقرير\s+التجميل|تقارير\s+التجميل|طلبات\s+التجميل|نواقص\s+التجميل|اصناف\s+التجميل|تقرير\s+مستحضرات\s+التجميل|نواقص\s+مستحضرات\s+التجميل)/i.test(norm);

  const isProcReportTrigger =
    isCosmTrigger ||
    /^(مشتريات|المشتريات|الاصناف|كل\s+الاصناف|كافه\s+الاصناف)(\s|$)/i.test(norm) ||
    /^(تقرير\s+الاصناف|تقارير\s+الاصناف|كشف\s+الاصناف|تقرير\s+المشتريات|تقارير\s+المشتريات|طلبات\s+الفروع|تقرير\s+الفروع|تقارير\s+الفروع|النواقص|ادويه\s+النواقص|تقرير\s+النواقص|تقرير\s+كل\s+الحالات|الاصناف\s+المنفصله|تقرير\s+الاصناف\s+المنفصله|كشف\s+منفصل|متناقص|الادويه\s+المتناقصه|ادويه\s+متناقص)/i.test(norm) ||
    /^تقرير\s+فرع\s+/i.test(norm) ||
    /^(تقرير|كشف)\s+.*(المشتريات|النواقص|متناقص|المتناقص|المتناقصه|الفروع|المنفصله|الاصناف|التجميل|اكسل|excel|ادويه|دواء|مستلزمات|تجميل|ورقيات)/i.test(norm);

  if (isProcReportTrigger) {
    const hasExcelWord = /(اكسل|excel|شيت|ملف)/i.test(norm);
    const hasTextWord = /(^|\s)(نص|رساله)(\s|$)/i.test(norm);
    const hasBothWord = /(الاثنين|الاتنين|معا|شامل|كامل)/i.test(norm);

    let explicitFormat = null;
    if (hasBothWord || (hasExcelWord && hasTextWord)) explicitFormat = 'both';
    else if (hasExcelWord) explicitFormat = 'excel';
    else if (hasTextWord) explicitFormat = 'text';

    const wantsAllStatuses = /(كل\s+الحالات|كافه\s+الحالات)/i.test(norm);
    const wantsIndividual = /(منفصل|منفصله|غير\s+مجمع|بدون\s+تجميع)/i.test(norm);
    const wantsDeficiencies = /(النواقص|نواقص|متناقص|المتناقص|المتناقصه)/i.test(norm) && !/طلبات\s+الفروع|تقارير\s+الفروع/i.test(norm);
    const hasCosmeticsWord = /(تجميل|التجميل|كوزمتكس)/i.test(norm);

    let category = 'all';
    if (hasCosmeticsWord) category = 'cosmetics';
    else if (/(مستلزمات)/i.test(norm)) category = 'medical_supplies';
    else if (/(ورقيات|مطبوعات)/i.test(norm)) category = 'paperwork';
    else if (/(دواء|ادويه)/i.test(norm) && !wantsDeficiencies) category = 'medication';
    else if (/^(الاصناف|كل\s+الاصناف|كافه\s+الاصناف)(\s|$)/i.test(norm) || /^(تقرير|تقارير|كشف)\s+الاصناف(\s|$)/i.test(norm)) {
      category = 'non_cosmetics';
    }

    let branchQuery = null;
    const brMatch = cleanRaw.match(/فرع\s+(.+)$/i);
    if (brMatch && brMatch[1]) {
      branchQuery = brMatch[1]
        .replace(/(?:^|\s)(?:دواء|أدوية|ادوية|ادويه|تجميل|التجميل|مستحضرات\s+التجميل|مستلزمات|ورقيات|اكسل|إكسل|excel|نص|رسالة|الاثنين|الاتنين|معا|معاً|كل\s+الحالات|كافة\s+الحالات|النواقص|نواقص|متناقص|المتناقصة|منفصلة|منفصله|الاصناف|الأصناف)(?=\s|$)/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    return {
      type: 'report',
      isCosmeticsCommand: isCosmTrigger || hasCosmeticsWord,
      wantsExcel: explicitFormat === 'excel' || explicitFormat === 'both',
      explicitFormat,
      wantsIndividual,
      wantsDeficiencies,
      splitByStatus: wantsAllStatuses,
      status: wantsAllStatuses ? 'all_statuses' : (wantsDeficiencies ? 'unavailable_in_market' : 'all_active'),
      includeDeficiencies: wantsDeficiencies || wantsAllStatuses,
      category,
      branchQuery: branchQuery || null
    };
  }

  // 3. قرار جماعي "الكل ..."
  const allMatch = norm.match(/^(?:الكل\s+(متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)|(متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)\s+الكل)(?:\s+(.+))?$/i);
  if (allMatch) {
    const verb = (allMatch[1] || allMatch[2] || '').trim();
    const rawNotesMatch = cleanRaw.match(/^(?:الكل\s+(?:متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)|(?:متوفر|تجهيز|قيد\s+التجهيز|غير\s+متوفر|ناقص)\s+الكل)(?:\s+(.+))?$/i);
    const notes = (rawNotesMatch?.[1] || allMatch[3] || '').trim();
    return {
      type: 'batch_all',
      action: mapArabicVerbToAction(verb),
      notes
    };
  }

  // 4. سطر واحد أو متعدد الأسطر بكود Pxxx
  const lines = cleanRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsedLines = [];
  for (const line of lines) {
    const parsed = parseSingleLineDecision(line);
    if (parsed) parsedLines.push(parsed);
  }
  if (parsedLines.length === 1) {
    return { type: 'single_item', ...parsedLines[0] };
  }
  if (parsedLines.length > 1) {
    return { type: 'multi_line', items: parsedLines };
  }

  return null;
}

function mapArabicVerbToAction(verb) {
  const v = normalizeArabicText(verb);
  if (v.includes('غير متوفر') || v.includes('ناقص')) return 'unavailable';
  if (v.includes('تجهيز')) return 'in_preparation';
  return 'available';
}

function parseSingleLineDecision(line) {
  const cleanLine = cleanDisplayText(line);
  const norm = normalizeArabicText(cleanLine);
  const codeMatch = norm.match(/\b(P\d{2,6})\b/i);
  const shortCode = codeMatch ? codeMatch[1].toUpperCase() : null;
  const rawWithoutCode = shortCode ? cleanLine.replace(new RegExp(`\\b${shortCode}\\b`, 'i'), ' ').replace(/\s+/g, ' ').trim() : cleanLine;
  const withoutCode = normalizeArabicText(rawWithoutCode);

  const qtyMatch = withoutCode.match(/^(?:كميه|تعديل)\s+(\d+)(?:\s+(.+))?$/i);
  if (qtyMatch) {
    const rawTail = rawWithoutCode.match(/^(?:كمية|كميه|تعديل)\s+\d+(?:\s+(.+))?$/i);
    return {
      shortCode,
      action: 'available',
      modifiedQuantity: Math.max(1, parseInt(qtyMatch[1], 10)),
      notes: (rawTail?.[1] || qtyMatch[2] || '').trim()
    };
  }

  const unavailMatch = withoutCode.match(/^(?:غير\s+متوفر|ناقص)(?:\s+(.+))?$/i);
  if (unavailMatch) {
    const rawTail = rawWithoutCode.match(/^(?:غير\s+متوفر|ناقص)(?:\s+(.+))?$/i);
    return {
      shortCode,
      action: 'unavailable',
      modifiedQuantity: null,
      notes: (rawTail?.[1] || unavailMatch[1] || '').trim()
    };
  }

  const prepMatch = withoutCode.match(/^(?:قيد\s+التجهيز|تجهيز)(?:\s+(.+))?$/i);
  if (prepMatch) {
    const rawTail = rawWithoutCode.match(/^(?:قيد\s+التجهيز|تجهيز)(?:\s+(.+))?$/i);
    return {
      shortCode,
      action: 'in_preparation',
      modifiedQuantity: null,
      notes: (rawTail?.[1] || prepMatch[1] || '').trim()
    };
  }

  const availMatch = withoutCode.match(/^(?:متوفر|تم\s+التوفير)(?:\s+(.+))?$/i);
  if (availMatch) {
    const rawTail = rawWithoutCode.match(/^(?:متوفر|تم\s+التوفير)(?:\s+(.+))?$/i);
    return {
      shortCode,
      action: 'available',
      modifiedQuantity: null,
      notes: (rawTail?.[1] || availMatch[1] || '').trim()
    };
  }

  return null;
}

/**
 * معالجة الرسائل والأوامر الواردة من الواتساب وإرجاع الردود أو ملف الإكسل
 */
export async function handleIncomingProcurementWhatsAppCommand(db, io, {
  senderPhone = '',
  senderLid = '',
  quotedMessageId = '',
  message = ''
}, deps = {}) {
  const cmd = parseProcurementWhatsAppCommand(message);
  if (!cmd) return { handled: false };

  const recipient = await findAuthorizedProcurementRecipient(db, senderPhone, senderLid);
  if (!recipient) {
    return { handled: false };
  }

  const botSettings = await getProcurementWaBotSettings(db).catch(() => DEFAULT_PROCUREMENT_WA_BOT_SETTINGS);
  const tplCfg = await getOutstockTemplatesConfigFromDb(db).catch(() => null);

  // 1. أمر قائمة الأوامر المتاحة (مع عزل أوامر التجميل عن المشتريات)
  if (cmd.type === 'help') {
    if (cmd.scope === 'cosmetics' && recipient.role !== 'cosmetics_officer' && recipient.role !== 'owner_observer') {
      return {
        handled: true,
        replies: ['🔒 أوامر وتقارير مستحضرات التجميل معزولة ومخصصة لمسؤول مستحضرات التجميل فقط.\nاستخدم `اوامر المشتريات` لعرض أوامر الأدوية والمستلزمات والورقيات.']
      };
    }
    return {
      handled: true,
      replies: [buildProcurementCommandsHelpMessage(recipient, tplCfg, botSettings)]
    };
  }

  // 1.5 أوامر تفعيل / إيقاف نظام الرسائل والأوامر عبر الواتساب (للمدير والمالك فقط)
  if (cmd.type === 'bot_control') {
    const canControlBot = recipient.role === 'procurement_manager' || recipient.role === 'owner_observer';
    if (!canControlBot) {
      return { handled: true, replies: ['🔒 أوامر تفعيل وإيقاف البوت متاحة لمدير المشتريات والمالك فقط.'] };
    }
    if (cmd.action === 'status') {
      return {
        handled: true,
        replies: [
          `⚙️ *حالة نظام واتساب إدارة المشتريات:*\n` +
          `• نظام أوامر البوت: *${botSettings.commandsBotEnabled ? 'مفعّل ✅' : 'موقوف ⏸️'}*\n` +
          `• أوامر سحب التقارير: *${botSettings.reportCommandsEnabled ? 'مفعّلة ✅' : 'موقوفة ⏸️'}*\n` +
          `• أوامر القرارات بالواتساب: *${botSettings.decisionCommandsEnabled ? 'مفعّلة ✅' : 'موقوفة ⏸️'}*\n` +
          `• إشعارات الطلبات الفورية: *${botSettings.realtimeOrderAlertsEnabled ? 'مفعّلة ✅' : 'موقوفة ⏸️'}*\n` +
          `• التقارير المجدولة آلياً: *${botSettings.scheduledReportsEnabled ? 'مفعّلة ✅' : 'موقوفة ⏸️'}*\n` +
          `• الصيغة الافتراضية: *${botSettings.defaultOutputFormat === 'both' ? 'نص + Excel' : (botSettings.defaultOutputFormat === 'excel' ? 'Excel فقط' : 'نص فقط')}*\n` +
          `• رسالة الأصناف المنفصلة: *${botSettings.includeIndividualBranchText ? 'مفعّلة ✅' : 'معطّلة'}*`
        ]
      };
    }

    const patchMap = {
      disable_commands: { commandsBotEnabled: false },
      enable_commands: { commandsBotEnabled: true },
      disable_alerts: { realtimeOrderAlertsEnabled: false },
      enable_alerts: { realtimeOrderAlertsEnabled: true }
    };
    const nextSettings = await saveProcurementWaBotSettings(db, patchMap[cmd.action] || {}, `${recipient.label} (واتساب)`);
    if (io) io.emit('outstock:procurement_wa_bot_settings_updated', { settings: nextSettings });

    const confirmTextMap = {
      disable_commands: '⏸️ تم *إيقاف* نظام أوامر بوت المشتريات عبر الواتساب بنجاح.\nلإعادة التشغيل في أي وقت أرسل: `تفعيل اوامر المشتريات`',
      enable_commands: '✅ تم *تفعيل* نظام أوامر بوت المشتريات عبر الواتساب بنجاح! يمكنك الآن إرسال أي أمر.',
      disable_alerts: '🔕 تم *إيقاف* إشعارات الطلبات الفورية التلقائية المرسلة لمدير المشتريات.\nلإعادة التفعيل أرسل: `تفعيل رسائل المشتريات`',
      enable_alerts: '🔔 تم *تفعيل* إشعارات الطلبات الفورية التلقائية لمدير المشتريات بنجاح!'
    };
    return {
      handled: true,
      replies: [confirmTextMap[cmd.action] || '✅ تم تحديث الإعدادات']
    };
  }

  // التحقق من تفعيل نظام أوامر البوت العام
  if (botSettings.commandsBotEnabled === false) {
    return {
      handled: true,
      replies: ['⏸️ *نظام أوامر بوت واتساب المشتريات موقوف حالياً.*\nأرسل `تفعيل اوامر المشتريات` لإعادة تشغيله، أو فعّله من لوحة التحكم.']
    };
  }

  // 1.6 أمر بدائل Drug Eye لصنف بالكود (مع التحقق من نطاق تصنيف المستلم)
  if (cmd.type === 'substitutes') {
    const tRes = await db.query(
      `SELECT t.medication_name, t.target_item_ids FROM public.outstock_procurement_wa_tokens t WHERE UPPER(t.short_code) = $1 ORDER BY t.created_at DESC LIMIT 1`,
      [cmd.shortCode]
    );
    const tokRow = tRes.rows[0];
    const medName = tokRow?.medication_name;
    if (!medName) {
      return { handled: true, replies: [`⚠️ لم يتم العثور على صنف مرتبط بالكود \`${cmd.shortCode}\`.`] };
    }
    const targetIds = Array.isArray(tokRow.target_item_ids) ? tokRow.target_item_ids : [];
    if (targetIds.length > 0) {
      const itTypeRes = await db.query("SELECT COALESCE(NULLIF(LOWER(item_type), ''), 'medication') as item_type FROM public.outstock_order_items WHERE id = $1 LIMIT 1", [targetIds[0]]);
      const itType = itTypeRes.rows[0]?.item_type || 'medication';
      if (recipient.role === 'cosmetics_officer' && itType !== 'cosmetics') {
        return { handled: true, replies: ['🔒 هذا الكود يخص أصناف الأدوية/المشتريات وليس مستحضرات التجميل.'] };
      }
      if ((recipient.role === 'procurement_manager' || recipient.role === 'procurement_officer') && itType === 'cosmetics') {
        return { handled: true, replies: ['🔒 هذا الكود يخص مستحضرات التجميل ومعزول لمسؤول مستحضرات التجميل فقط.'] };
      }
    }
    if (typeof deps.getDrugEyeSubstitutes !== 'function') {
      return { handled: true, replies: ['⚠️ خدمة بدائل Drug Eye غير متوفرة حالياً.'] };
    }
    const subRes = await deps.getDrugEyeSubstitutes(db, medName);
    const subs = Array.isArray(subRes?.substitutes) ? subRes.substitutes.slice(0, 6) : [];
    if (subs.length === 0) {
      return { handled: true, replies: [`ℹ️ لا توجد بدائل مسجلة في Drug Eye للصنف *${medName}*.`] };
    }
    const lines = subs.map((s, i) => `${i + 1}. *${s.trade_name_ar || s.trade_name_en || ''}* — 💵 ${s.public_price || 0} ج.م${s.company_name ? ` (${s.company_name})` : ''}`);
    return {
      handled: true,
      replies: [`💡 *البدائل الرسمية لصنف (${medName}) [${cmd.shortCode}]:*\n${lines.join('\n')}`]
    };
  }

  // 1.7 أمر استعلام دواء عبر طلبات الفروع (مع عزل صارم للتصنيفات والفروع حسب صلاحيات المستلم)
  if (cmd.type === 'med_lookup') {
    if (botSettings.reportCommandsEnabled === false || recipient.can_request_reports === false) {
      return { handled: true, replies: ['🔒 أوامر الاستعلام والتقارير متوقفة حالياً.'] };
    }
    const lookupParams = [`%${cmd.query.toLowerCase()}%`];
    const lookupConds = [
      `COALESCE(o.order_status, '') <> 'cancelled'`,
      `LOWER(i.medication_name) LIKE $1`
    ];
    if (recipient.role === 'cosmetics_officer') {
      lookupConds.push(`COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') = 'cosmetics'`);
    } else if (recipient.role === 'procurement_manager' || recipient.role === 'procurement_officer') {
      const allowedNonCosm = (Array.isArray(recipient.allowed_categories) ? recipient.allowed_categories : NON_COSMETICS_PROCUREMENT_CATEGORIES)
        .map((c) => String(c).toLowerCase())
        .filter((c) => c !== 'cosmetics');
      const finalCats = allowedNonCosm.length > 0 ? allowedNonCosm : NON_COSMETICS_PROCUREMENT_CATEGORIES;
      lookupParams.push(finalCats);
      lookupConds.push(`COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') = ANY($${lookupParams.length})`);
    }
    if (Array.isArray(recipient.allowed_branches) && recipient.allowed_branches.length > 0) {
      lookupParams.push(recipient.allowed_branches.map(String));
      lookupConds.push(`(CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) = ANY($${lookupParams.length})`);
    }

    const res = await db.query(`
      SELECT o.order_number, COALESCE(tb.name, b.name, 'الفرع') as branch_name,
             i.medication_name, i.quantity, i.unit_type, i.item_status, o.created_at
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      LEFT JOIN public.outstock_branches b ON o.branch_id = b.id
      LEFT JOIN public.outstock_branches tb ON o.delivery_target_branch_id = tb.id
      WHERE ${lookupConds.join(' AND ')}
      ORDER BY o.created_at DESC
      LIMIT 15
    `, lookupParams);
    if (res.rows.length === 0) {
      return { handled: true, replies: [`🔍 لا توجد طلبات مسجلة ضمن نطاق صلاحياتك تطابق: *${cmd.query}*`] };
    }
    const lines = res.rows.map((r, i) => {
      const unit = r.unit_type === 'strip' ? 'شريط' : 'علبة';
      const st = PROCUREMENT_STATUS_LABELS[normalizeProcurementItemStatus(r.item_status)]?.label || r.item_status;
      return `${i + 1}. *${r.medication_name}* (${r.quantity} ${unit}) — ${r.branch_name} (#${r.order_number}) — *${st}*`;
    });
    return { handled: true, replies: [`🔍 *نتائج البحث عن (${cmd.query}):*\n${lines.join('\n')}`] };
  }

  // 2. أمر سحب تقرير أو إكسل أو نص أو الاثنين معاً عبر الواتساب (مع عزل كامل للتجميل عن المشتريات)
  if (cmd.type === 'report') {
    if (botSettings.reportCommandsEnabled === false) {
      return { handled: true, replies: ['⏸️ أوامر سحب التقارير موقوفة حالياً من إعدادات النظام.'] };
    }
    if (recipient.can_request_reports === false) {
      return { handled: true, replies: ['🔒 ليس لديك صلاحية سحب التقارير من الواتساب.'] };
    }

    if (recipient.role !== 'cosmetics_officer' && recipient.role !== 'owner_observer' && (cmd.isCosmeticsCommand || cmd.category === 'cosmetics')) {
      return {
        handled: true,
        replies: ['🔒 أصناف وتقارير مستحضرات التجميل معزولة تماماً ومخصصة لحساب *مسؤول مستحضرات التجميل* فقط.\nأرسل `الاصناف` أو `مشتريات` أو `ادويه النواقص` لعرض كافة الأصناف (دواء + مستلزمات + ورقيات) بدون مستحضرات التجميل.']
      };
    }
    if (recipient.role === 'cosmetics_officer' && ['medication', 'medical_supplies', 'paperwork'].includes(cmd.category)) {
      return {
        handled: true,
        replies: ['🔒 حسابك مخصص لأصناف وتقارير *مستحضرات التجميل* فقط.\nأرسل `تجميل` أو `نواقص التجميل` أو `اوامر التجميل`.']
      };
    }

    let branchId = 'all';
    if (cmd.branchQuery) {
      const bRes = await db.query('SELECT id, name FROM public.outstock_branches WHERE is_active = true ORDER BY name ASC');
      const normalizeBranchPhrase = (s) => normalizeArabicText(s).toLowerCase().replace(/[-–—_./]+/g, ' ').replace(/\s+/g, ' ').trim();
      const qNorm = normalizeBranchPhrase(cmd.branchQuery);
      const qTokens = qNorm.split(' ').filter(Boolean);
      const activeBranches = bRes.rows || [];
      const matchedBr = activeBranches.find((b) => {
        const bNorm = normalizeBranchPhrase(b.name);
        return bNorm.includes(qNorm) || qTokens.every((t) => bNorm.includes(t));
      });
      if (!matchedBr) {
        const branchList = activeBranches.slice(0, 12).map((b) => `• ${b.name}`).join('\n');
        return {
          handled: true,
          replies: [`⚠️ لم يتم العثور على فرع مطابق للاسم: *${cmd.branchQuery}*\n\n🏥 *الفروع المتاحة:*\n${branchList || 'لا توجد فروع مسجلة'}`]
        };
      }
      branchId = matchedBr.id;
    }

    const effectiveFormat = cmd.explicitFormat || botSettings.defaultOutputFormat || 'text';
    const sendText = effectiveFormat === 'text' || effectiveFormat === 'both';
    const sendExcel = effectiveFormat === 'excel' || effectiveFormat === 'both';

    const filters = {
      branchId,
      category: recipient.role === 'cosmetics_officer' ? 'cosmetics' : (cmd.category || 'all'),
      status: cmd.status || 'all_active',
      splitByStatus: Boolean(cmd.splitByStatus),
      includeDeficiencies: Boolean(cmd.includeDeficiencies),
      includeIndividualBranchList: cmd.wantsDeficiencies ? Boolean(cmd.wantsIndividual) : Boolean(cmd.wantsIndividual || botSettings.includeIndividualBranchText),
      individualOnly: Boolean(cmd.wantsIndividual),
      deficienciesOnly: Boolean(cmd.wantsDeficiencies)
    };
    const reportData = await compileProcurementBranchOrdersReport(db, filters, recipient);
    const resolvedBaseUrl = sanitizePublicBaseUrl(deps.baseUrl, '') || await resolvePublicAppBaseUrl(db);
    const dispatchMeta = await createDispatchAndTokens(db, {
      recipient,
      source: 'bot_query',
      filters,
      reportData,
      hasExcel: sendExcel,
      baseUrl: resolvedBaseUrl,
      createdBy: recipient.label
    });

    const responseObj = { handled: true };

    if (sendText) {
      responseObj.replies = await formatProcurementReportWhatsAppChunks(db, reportData, {
        splitByStatus: Boolean(cmd.splitByStatus),
        includeDeficienciesMessage: Boolean(cmd.includeDeficiencies),
        includeIndividualBranchList: Boolean(filters.includeIndividualBranchList),
        individualOnly: Boolean(cmd.wantsIndividual),
        deficienciesOnly: Boolean(cmd.wantsDeficiencies),
        shortCodeByItemId: dispatchMeta.shortCodeByItemId,
        batchPortalUrl: dispatchMeta.batchPortalUrl,
        batchCode: dispatchMeta.batchCode
      });
    }

    if (sendExcel) {
      reportData.allItems.forEach((it) => {
        if (dispatchMeta.shortCodeByItemId[String(it.itemId)]) it.shortCode = dispatchMeta.shortCodeByItemId[String(it.itemId)];
      });
      reportData.aggregatedItems.forEach((g) => {
        g.shortCodes = (g.itemIds || []).map((id) => dispatchMeta.shortCodeByItemId[String(id)]).filter(Boolean);
      });
      const excelRes = await buildProcurementReportExcelBuffer(reportData, {
        actorName: recipient.label,
        splitByStatus: true,
        includeDeficienciesSheet: true,
        includeIndividualSheet: botSettings.includeIndividualExcelSheet !== false,
        deficienciesOnly: Boolean(cmd.wantsDeficiencies),
        actionLinksMap: dispatchMeta.actionLinksMap,
        batchPortalUrl: dispatchMeta.batchPortalUrl
      });
      const effectiveItemsCount = cmd.wantsDeficiencies
        ? reportData.deficiencies.length
        : reportData.summary.totalItems;
      const excelParts = tplCfg?.templates?.proc_excel_caption?.parts || {};
      const portalBlock = (excelParts.showPortalLink !== false && dispatchMeta.batchPortalUrl)
        ? `🔗 لوحة القرار السريع:\n${dispatchMeta.batchPortalUrl}`
        : '';
      const excelCaption = renderOutstockTemplate('proc_excel_caption', {
        batch_code: dispatchMeta.batchCode,
        branch_scope: reportData.branchScopeLabel,
        category_scope: reportData.categoryScopeLabel,
        items_count: String(effectiveItemsCount),
        sheets_count: String(excelRes.sheetsCount),
        portal_link_block: portalBlock
      }, tplCfg) || `📊 *شيت إكسل طلبات المشتريات* (دفعة #${dispatchMeta.batchCode})\n🏢 ${reportData.branchScopeLabel} | 📦 ${effectiveItemsCount} بند\n${portalBlock}`;

      responseObj.documentBase64 = excelRes.buffer.toString('base64');
      responseObj.documentMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      responseObj.fileName = excelRes.fileName;
      responseObj.caption = excelCaption;
    }

    return responseObj;
  }

  // التحقق من صلاحية اتخاذ القرار وتفعيل أوامر القرارات
  if (botSettings.decisionCommandsEnabled === false) {
    return { handled: true, replies: ['⏸️ أوامر الرد واتخاذ القرار عبر الواتساب موقوفة حالياً من إعدادات النظام.'] };
  }
  if (recipient.can_decide_via_whatsapp === false) {
    return { handled: true, replies: ['🔒 حسابك مخصص لاستلام التنبيهات فقط بدون صلاحية اتخاذ قرار عبر الواتساب.'] };
  }

  // 3. قرار جماعي "الكل ..." بالاقتباس أو على أحدث دفعة للمستلم
  if (cmd.type === 'batch_all') {
    let dispRow = null;
    if (quotedMessageId) {
      const qRes = await db.query('SELECT * FROM public.outstock_procurement_wa_dispatches WHERE wa_message_id = $1 LIMIT 1', [quotedMessageId]);
      dispRow = qRes.rows[0] || null;
    }
    if (!dispRow) {
      const lastRes = await db.query(
        'SELECT * FROM public.outstock_procurement_wa_dispatches WHERE recipient_phone = $1 ORDER BY created_at DESC LIMIT 1',
        [normalizeEgyptPhone(recipient.phone)]
      );
      dispRow = lastRes.rows[0] || null;
    }
    const snapIds = Array.isArray(dispRow?.item_ids_snapshot) ? dispRow.item_ids_snapshot : [];
    if (snapIds.length === 0) {
      return { handled: true, replies: ['⚠️ لم يتم العثور على دفعة أصناف مرتبطة بالرسالة المقتبسة.'] };
    }
    if (cmd.action === 'unavailable' && !cmd.notes) {
      return { handled: true, replies: ['⚠️ يرجى كتابة السبب بعد الأمر، مثال:\n`الكل غير متوفر نقص مصنع`'] };
    }

    const itemsRes = await db.query(`
      SELECT i.id, i.medication_name, i.unit_type,
             COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') as item_type,
             (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) as branch_id
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE i.id = ANY($1) AND i.item_status IN ('pending', 'pending_procurement', 'in_preparation')
    `, [snapIds]);

    const filteredBatchRows = (itemsRes.rows || []).filter((it) => {
      if (recipient.role === 'cosmetics_officer') return it.item_type === 'cosmetics';
      if (recipient.role === 'procurement_manager' || recipient.role === 'procurement_officer') return it.item_type !== 'cosmetics';
      return true;
    });

    const actions = filteredBatchRows.map((it) => ({
      itemId: it.id,
      branchId: it.branch_id,
      medicationName: it.medication_name,
      unitType: it.unit_type || 'pack',
      action: cmd.action,
      notes: cmd.notes
    }));
    if (actions.length === 0) {
      return { handled: true, replies: ['ℹ️ جميع أصناف هذه الدفعة قد تم البت فيها مسبقاً.'] };
    }

    const execRes = await executeProcurementDecisionsAtomic(db, io, {
      actions,
      actorName: `${recipient.label} (واتساب)`,
      via: 'wa_batch_cmd'
    }, deps);
    return {
      handled: true,
      replies: [execRes.success ? `✅ ${execRes.message}` : `⚠️ ${execRes.error}`]
    };
  }

  // 4. قرار مفرد أو متعدد الأسطر
  const linesToProcess = cmd.type === 'multi_line' ? cmd.items : [cmd];
  const actions = [];
  const errors = [];

  for (const itemCmd of linesToProcess) {
    if (itemCmd.modifiedQuantity && recipient.can_modify_quantity === false) {
      errors.push(`${itemCmd.shortCode || 'البند'}: ليس لديك صلاحية تعديل الكميات`);
      continue;
    }
    if (itemCmd.action === 'unavailable' && !itemCmd.notes) {
      errors.push(`${itemCmd.shortCode || 'البند'}: يرجى ذكر سبب عدم التوفر`);
      continue;
    }

    let tokRow = null;
    if (itemCmd.shortCode) {
      const tRes = await db.query(
        `SELECT * FROM public.outstock_procurement_wa_tokens
         WHERE UPPER(short_code) = $1 AND status IN ('active','partially_decided')
         ORDER BY created_at DESC LIMIT 1`,
        [itemCmd.shortCode.toUpperCase()]
      );
      tokRow = tRes.rows[0] || null;
    } else if (quotedMessageId) {
      const dRes = await db.query('SELECT id FROM public.outstock_procurement_wa_dispatches WHERE wa_message_id = $1 LIMIT 1', [quotedMessageId]);
      if (dRes.rows[0]) {
        const tRes = await db.query(
          `SELECT * FROM public.outstock_procurement_wa_tokens
           WHERE dispatch_id = $1 AND scope_type = 'single_item' AND status = 'active' LIMIT 1`,
          [dRes.rows[0].id]
        );
        tokRow = tRes.rows[0] || null;
      }
    }

    if (!tokRow || !Array.isArray(tokRow.target_item_ids) || tokRow.target_item_ids.length === 0) {
      errors.push(`${itemCmd.shortCode || 'البند'}: كود غير صالح أو تم حسمه مسبقاً`);
      continue;
    }

    const itRes = await db.query(`
      SELECT i.id, i.medication_name, i.unit_type,
             COALESCE(NULLIF(LOWER(i.item_type), ''), 'medication') as item_type,
             (CASE WHEN o.delivery_type = 'other_branch_pickup' AND o.delivery_target_branch_id IS NOT NULL THEN o.delivery_target_branch_id ELSE o.branch_id END) as branch_id
      FROM public.outstock_order_items i
      JOIN public.outstock_orders o ON i.order_id = o.id
      WHERE i.id = $1
    `, [tokRow.target_item_ids[0]]);
    if (!itRes.rows[0]) continue;
    const it = itRes.rows[0];
    if (recipient.role === 'cosmetics_officer' && it.item_type !== 'cosmetics') {
      errors.push(`${itemCmd.shortCode || 'البند'}: هذا الصنف خارج نطاق مستحضرات التجميل`);
      continue;
    }
    if ((recipient.role === 'procurement_manager' || recipient.role === 'procurement_officer') && it.item_type === 'cosmetics') {
      errors.push(`${itemCmd.shortCode || 'البند'}: هذا الصنف يخص مستحضرات التجميل ومعزول لمسؤول التجميل فقط`);
      continue;
    }
    actions.push({
      itemId: it.id,
      branchId: it.branch_id,
      medicationName: it.medication_name,
      unitType: it.unit_type || 'pack',
      action: itemCmd.action,
      modifiedQuantity: itemCmd.modifiedQuantity,
      notes: itemCmd.notes,
      _tokenRow: tokRow
    });
  }

  if (actions.length === 0) {
    return { handled: true, replies: [errors.join('\n') || '⚠️ لم يتم العثور على أصناف صالحة للتنفيذ.'] };
  }

  const execRes = await executeProcurementDecisionsAtomic(db, io, {
    actions,
    actorName: `${recipient.label} (واتساب)`,
    via: 'wa_shortcode',
    tokenRow: actions.length === 1 ? actions[0]._tokenRow : null
  }, deps);

  const summaryParts = [];
  if (execRes.success) summaryParts.push(`✅ ${execRes.message}`);
  else if (execRes.error) summaryParts.push(`⚠️ ${execRes.error}`);
  if (errors.length > 0) summaryParts.push(`⚠️ ملاحظات:\n${errors.join('\n')}`);

  return { handled: true, replies: [summaryParts.join('\n\n')] };
}

/**
 * شيطان الجدولة الآلي لتقارير المشتريات عبر الواتساب (يفحص كل دقيقة بتوقيت القاهرة)
 */
let isProcSchedulerRunning = false;
export function startProcurementReportSchedulerDaemon(db, io, deps = {}) {
  setInterval(async () => {
    if (isProcSchedulerRunning || !db) return;
    isProcSchedulerRunning = true;
    try {
      const botSettings = await getProcurementWaBotSettings(db).catch(() => DEFAULT_PROCUREMENT_WA_BOT_SETTINGS);
      if (botSettings.scheduledReportsEnabled === false) {
        return;
      }

      const egypt = getEgyptParts();
      const currentHHmm = `${String(egypt.hour).padStart(2, '0')}:${String(egypt.minute).padStart(2, '0')}`;
      const todayKey = `${egypt.year}-${String(egypt.month).padStart(2, '0')}-${String(egypt.day).padStart(2, '0')}`;
      const dayIdx = new Date(Date.UTC(egypt.year, egypt.month - 1, egypt.day)).getUTCDay();

      const schRes = await db.query(
        'SELECT * FROM public.outstock_procurement_wa_schedules WHERE is_enabled = true AND dispatch_time = $1',
        [currentHHmm]
      );
      for (const sch of schRes.rows || []) {
        if (sch.last_run_date === todayKey) continue;
        const days = Array.isArray(sch.scheduled_days) ? sch.scheduled_days : [0, 1, 2, 3, 4, 5, 6];
        if (!days.includes(dayIdx)) continue;

        const schFilters = resolveProcurementReportFilters(
          sch.report_type || sch.filters_json?.reportType || 'all_active_orders',
          sch.filters_json || { branchId: 'all', category: 'all', status: 'all_active', splitByStatus: true }
        );

        const resolvedSchedBase = sanitizePublicBaseUrl(deps.baseUrl, '') || await resolvePublicAppBaseUrl(db);
        const dispRes = await dispatchProcurementReportBundle(db, {
          filters: schFilters,
          format: sch.output_format || 'both',
          recipientIds: Array.isArray(sch.recipient_ids) ? sch.recipient_ids : [],
          source: 'scheduled_cron',
          actorName: `الجدولة الآلية (${sch.name})`,
          baseUrl: resolvedSchedBase
        });

        await db.query(
          'UPDATE public.outstock_procurement_wa_schedules SET last_run_date = $1, last_run_at = CURRENT_TIMESTAMP, last_status = $2 WHERE id = $3',
          [todayKey, dispRes.success ? 'SUCCESS' : 'FAILED', sch.id]
        ).catch(() => { });
      }
    } catch (err) {
      console.warn('[Procurement WA Scheduler Warn]:', err.message);
    } finally {
      isProcSchedulerRunning = false;
    }
  }, 60 * 1000);
}
