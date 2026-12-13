/**
 * saas-manager.js
 * وحدة إدارة منصة البرمجيات كخدمة (Multi-Tenant SaaS Management Engine)
 * وبوابة مطور النظام (Super Admin Developer Portal Backend)
 * 
 * تشمل:
 * 1. عزل قواعد البيانات والمشتركين (Tenant Isolation & Partitioning)
 * 2. إدارة وتتبع الاشتراكات وفترات السماح والإيقاف
 * 3. مصنع أكواد الدعوة والخصومات متعددة الشهور (Multi-Month Discount Engine)
 * 4. نظام إدارة الأعطال والصيانة الجزئية للشاشات وبيئة تجربة المطور (Sandbox)
 * 5. تسعير الصفحات وترابط الموديولات
 * 6. الدفتر المالي للمصروفات والإيرادات وصافي الأرباح (P&L Ledger)
 * 7. مركز مراسلات الواتساب وتنزيل خادم الواتساب المحلي
 * 8. تسجيل الشركات الجديدة والدفع
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import falconSentinel from './error-sentinel.js';
import falconHealthAuditor from './code-server-auditor.js';
import {
  PLAN_DEFAULT_PRICES,
  DEFAULT_ENABLED_MODULES,
  hashPasswordScrypt,
  verifyPasswordScrypt,
  sanitizeNumericParam,
  calculateDiscountAmountPure,
  isDiscountEligibleForCompany,
  calculateAuthoritativeQuote,
  calculateAffiliateCommission,
  buildTenantStorageKey,
  buildSubdomainSlug,
  buildInitialTenantState
} from './saas-billing-helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, '..');

export const DEFAULT_DEV_USER = process.env.DEVELOPER_USER || 'developer';
export const DEFAULT_DEV_PASS = process.env.DEVELOPER_PASS || 'Dev@Master#2026';

// ── 1. تهيئة جداول الـ SaaS في قاعدة البيانات وتغذية الكتالوج ────────────────
export async function initSaasTables(db) {
  try {
    const schemaSql = `
      -- جدول الشركات والمشتركين
      CREATE TABLE IF NOT EXISTS public.system_companies (
          id VARCHAR(50) PRIMARY KEY,
          company_name VARCHAR(255) NOT NULL,
          company_code VARCHAR(50) UNIQUE NOT NULL,
          phone VARCHAR(50) NOT NULL,
          email VARCHAR(150) NULL,
          owner_name VARCHAR(150) NOT NULL,
          owner_username VARCHAR(100) UNIQUE NOT NULL,
          owner_password_hash VARCHAR(255) NOT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'active',
          plan_id VARCHAR(50) NOT NULL DEFAULT 'starter',
          enabled_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
          subscription_start TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          subscription_end TIMESTAMPTZ NOT NULL,
          grace_period_days INTEGER NOT NULL DEFAULT 5,
          storage_key VARCHAR(100) NOT NULL UNIQUE,
          db_schema VARCHAR(100) NOT NULL UNIQUE,
          suspension_reason TEXT NULL,
          custom_admin_suspension_msg TEXT NULL,
          custom_staff_suspension_msg TEXT NULL,
          
          applied_discount_code VARCHAR(50) NULL,
          discount_type VARCHAR(20) NULL,
          discount_value NUMERIC(10, 2) DEFAULT 0.00,
          discount_duration_months INTEGER DEFAULT 1,
          discount_months_remaining INTEGER DEFAULT 0,
          discount_start_date TIMESTAMPTZ NULL,
          discount_end_date TIMESTAMPTZ NULL,
          
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_comp_code ON public.system_companies(company_code);
      CREATE INDEX IF NOT EXISTS idx_sys_comp_status ON public.system_companies(status);

      -- جدول كتالوج الشاشات والأسعار والترابط
      CREATE TABLE IF NOT EXISTS public.system_modules_catalog (
          module_id VARCHAR(50) PRIMARY KEY,
          name_ar VARCHAR(150) NOT NULL,
          category VARCHAR(50) NOT NULL,
          price_monthly NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          required_dependencies JSONB NOT NULL DEFAULT '[]'::jsonb,
          description TEXT NULL,
          is_core BOOLEAN NOT NULL DEFAULT false,
          icon VARCHAR(30) NULL
      );

      -- جدول باقات الاشتراكات الجاهزة
      CREATE TABLE IF NOT EXISTS public.system_plans (
          id VARCHAR(50) PRIMARY KEY,
          name_ar VARCHAR(100) NOT NULL,
          description TEXT NULL,
          billing_cycle VARCHAR(30) NOT NULL DEFAULT 'monthly',
          base_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          included_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول أكواد الدعوة والخصومات متعددة الشهور
      CREATE TABLE IF NOT EXISTS public.system_discount_codes (
          id VARCHAR(50) PRIMARY KEY,
          code VARCHAR(50) UNIQUE NOT NULL,
          title VARCHAR(150) NOT NULL,
          discount_type VARCHAR(20) NOT NULL DEFAULT 'percentage',
          discount_value NUMERIC(10, 2) NOT NULL,
          duration_months INTEGER NOT NULL DEFAULT 1,
          max_uses INTEGER NOT NULL DEFAULT 100,
          used_count INTEGER NOT NULL DEFAULT 0,
          target_company_id VARCHAR(50) NULL,
          notes TEXT NULL,
          expires_at TIMESTAMPTZ NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_disc_code ON public.system_discount_codes(code);

      -- جدول فواتير ومدفوعات الشركات
      CREATE TABLE IF NOT EXISTS public.system_invoices (
          id VARCHAR(50) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL,
          invoice_number VARCHAR(50) UNIQUE NOT NULL,
          amount NUMERIC(12, 2) NOT NULL,
          discount_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          net_amount NUMERIC(12, 2) NOT NULL,
          discount_code VARCHAR(50) NULL,
          discount_month_seq INTEGER NOT NULL DEFAULT 1,
          payment_method VARCHAR(50) NOT NULL,
          payment_proof_url TEXT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'approved',
          period_months INTEGER NOT NULL DEFAULT 1,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول مصروفات تشغيل المنظومة والمطور
      CREATE TABLE IF NOT EXISTS public.system_expenses (
          id VARCHAR(50) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          category VARCHAR(100) NOT NULL,
          amount NUMERIC(12, 2) NOT NULL,
          expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول حالة الصيانة والأعطال الجزئية
      CREATE TABLE IF NOT EXISTS public.system_maintenance_status (
          id VARCHAR(50) PRIMARY KEY DEFAULT 'global_config',
          is_global_outage BOOLEAN NOT NULL DEFAULT false,
          global_outage_message TEXT NULL,
          disabled_screens JSONB NOT NULL DEFAULT '[]'::jsonb,
          screen_messages JSONB NOT NULL DEFAULT '{}'::jsonb,
          developer_sandbox_active BOOLEAN NOT NULL DEFAULT true,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول قنوات ومحافظ السداد والتحويل الفوري المعتمدة
      CREATE TABLE IF NOT EXISTS public.system_payment_methods (
          id VARCHAR(50) PRIMARY KEY,
          title VARCHAR(150) NOT NULL,
          type VARCHAR(50) NOT NULL DEFAULT 'custom',
          account_identifier VARCHAR(255) NOT NULL,
          account_name VARCHAR(150) NULL,
          badge_text VARCHAR(50) NULL,
          instructions TEXT NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول إعدادات وترويسة الفاتورة الرسمية وسندات الاشتراك
      CREATE TABLE IF NOT EXISTS public.system_invoice_settings (
          id VARCHAR(50) PRIMARY KEY DEFAULT 'global_invoice_config',
          issuer_name VARCHAR(255) NOT NULL DEFAULT 'PharmaSystem SaaS Solutions',
          issuer_email VARCHAR(150) NOT NULL DEFAULT 'support@pharmasystem.net',
          tax_number VARCHAR(100) NOT NULL DEFAULT '849-291-772',
          issuer_phone VARCHAR(50) NULL DEFAULT '',
          invoice_title VARCHAR(150) NOT NULL DEFAULT 'فاتورة اشتراك سحابية رسمية',
          invoice_subtitle VARCHAR(255) NOT NULL DEFAULT 'منظومة إدارة الصيدليات والموارد البشرية (SaaS Cloud)',
          service_title VARCHAR(255) NOT NULL DEFAULT 'اشتراك منظومة إدارة الصيدليات السحابية المتكاملة',
          service_description VARCHAR(255) NOT NULL DEFAULT 'تشمل الحضور، مسير الرواتب، البصمة الذكية، والتقارير',
          footer_notice TEXT NOT NULL DEFAULT 'تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً ومسجلاً سحابياً.',
          free_license_notice TEXT NOT NULL DEFAULT 'تم اعتماد هذا الاشتراك مجاناً وبشكل دائم ورسمي من إدارة المنظومة (ترخيص معتمد غير خاضع لأي مستحقات مالية).',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول تعميمات المطور للإدارة العليا
      CREATE TABLE IF NOT EXISTS public.system_announcements (
          id VARCHAR(50) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          content TEXT NOT NULL,
          target_company_id VARCHAR(50) NOT NULL DEFAULT 'all',
          priority VARCHAR(20) NOT NULL DEFAULT 'normal',
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول النسخ الاحتياطية واللقطات الفردية للشركات (Tenant Snapshots)
      CREATE TABLE IF NOT EXISTS public.system_company_backups (
          id VARCHAR(50) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL,
          snapshot_name VARCHAR(255) NOT NULL,
          snapshot_data JSONB NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          created_by VARCHAR(100) NOT NULL DEFAULT 'developer',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_comp_backups ON public.system_company_backups(company_id);

      -- جدول سجل الأخطاء والانهيارات اللحظية (Bug Sentry Logs)
      CREATE TABLE IF NOT EXISTS public.system_error_logs (
          id VARCHAR(50) PRIMARY KEY,
          company_id VARCHAR(50) NULL,
          company_code VARCHAR(50) NULL,
          error_message TEXT NOT NULL,
          error_stack TEXT NULL,
          screen_name TEXT NULL,
          user_role VARCHAR(50) NULL,
          user_agent TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_err_created ON public.system_error_logs(created_at DESC);

      -- جدول شبكة الوكلاء والمسوقين بالعمولة (Affiliate Hub)
      CREATE TABLE IF NOT EXISTS public.system_affiliates (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(150) NOT NULL,
          phone VARCHAR(50) NOT NULL,
          email VARCHAR(150) NULL,
          promo_code VARCHAR(50) UNIQUE NOT NULL,
          commission_percent NUMERIC(5, 2) NOT NULL DEFAULT 15.00,
          total_earned NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          total_paid NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          status VARCHAR(20) NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول تذاكر ومحادثات الدعم الفني المباشر (In-App Support Tickets)
      CREATE TABLE IF NOT EXISTS public.system_support_tickets (
          id VARCHAR(50) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL,
          company_name VARCHAR(255) NOT NULL,
          title VARCHAR(255) NOT NULL,
          category VARCHAR(50) NOT NULL DEFAULT 'technical',
          priority VARCHAR(20) NOT NULL DEFAULT 'normal',
          status VARCHAR(20) NOT NULL DEFAULT 'open',
          messages JSONB NOT NULL DEFAULT '[]'::jsonb,
          last_reply_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_tickets_comp ON public.system_support_tickets(company_id);
      CREATE INDEX IF NOT EXISTS idx_sys_tickets_status ON public.system_support_tickets(status);

      -- جدول سجلات الرقابة الأمنية (Security Audit Logs)
      CREATE TABLE IF NOT EXISTS public.system_audit_logs (
          id VARCHAR(50) PRIMARY KEY,
          actor_username VARCHAR(100) NOT NULL,
          action_type VARCHAR(100) NOT NULL,
          details TEXT NULL,
          target_company_id VARCHAR(50) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- إضافة عمود affiliate_id لجدول الشركات إذا لم يكن موجوداً
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS affiliate_id VARCHAR(50) NULL;

      -- إضافة أعمدة بيانات التوثيق والعقد لجدول الشركات
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS commercial_reg VARCHAR(100);
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS tax_number VARCHAR(100);
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS legal_rep_title VARCHAR(100);
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS address TEXT;

      -- جدول نماذج وصيغ العقود القانونية المتعددة
      CREATE TABLE IF NOT EXISTS public.system_contract_templates (
          id VARCHAR(50) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          description TEXT NULL,
          contract_type VARCHAR(50) NOT NULL DEFAULT 'saas_standard',
          articles JSONB NOT NULL DEFAULT '[]'::jsonb,
          is_default BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- جدول العقود القانونية وسجلات الاشتراكات المعتمدة
      CREATE TABLE IF NOT EXISTS public.system_contracts (
          id VARCHAR(50) PRIMARY KEY,
          contract_number VARCHAR(100) UNIQUE NOT NULL,
          company_id VARCHAR(50) NULL,
          client_name VARCHAR(255) NOT NULL,
          client_phone VARCHAR(50) NULL,
          commercial_reg VARCHAR(100) NULL,
          tax_number VARCHAR(100) NULL,
          legal_rep VARCHAR(150) NULL,
          legal_rep_title VARCHAR(100) NULL,
          address TEXT NULL,
          branches_count INT NOT NULL DEFAULT 1,
          employees_count INT NOT NULL DEFAULT 10,
          plan_type VARCHAR(50) NOT NULL DEFAULT 'pro',
          plan_name VARCHAR(100) NOT NULL,
          subscription_model VARCHAR(50) NOT NULL DEFAULT 'annual',
          subscription_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          setup_fee NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          start_date DATE NOT NULL,
          end_date DATE NOT NULL,
          grace_period_days INT NOT NULL DEFAULT 5,
          sla_uptime VARCHAR(50) NOT NULL DEFAULT '99.5%',
          payment_terms TEXT NULL,
          custom_clauses TEXT NULL,
          template_id VARCHAR(50) NULL,
          articles JSONB NOT NULL DEFAULT '[]'::jsonb,
          status VARCHAR(50) NOT NULL DEFAULT 'active',
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_contracts_comp ON public.system_contracts(company_id);
      CREATE INDEX IF NOT EXISTS idx_sys_contracts_num ON public.system_contracts(contract_number);

      -- تحديث أعمدة جدول سجل الأخطاء والانهيارات اللحظية
      ALTER TABLE public.system_error_logs ALTER COLUMN screen_name TYPE TEXT;
      ALTER TABLE public.system_error_logs ALTER COLUMN target_file TYPE TEXT;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS ai_analysis JSONB NULL;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS code_snippet TEXT NULL;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS target_file VARCHAR(255) NULL;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS target_line INT NULL;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS occurrence_count INT NOT NULL DEFAULT 1;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS severity VARCHAR(32) NOT NULL DEFAULT 'HIGH';
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'open';
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ NULL;
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS error_fingerprint VARCHAR(64) NULL;
      CREATE INDEX IF NOT EXISTS idx_sys_err_fp ON public.system_error_logs(error_fingerprint);

      -- تحديث أعمدة الأخطاء والدعم الفني والفوترة الآلية (Observability 2.0 + SLA + Dunning + Affiliates)
      ALTER TABLE public.system_error_logs ADD COLUMN IF NOT EXISTS release_version VARCHAR(50) NULL;
      ALTER TABLE public.system_support_tickets ADD COLUMN IF NOT EXISTS first_developer_reply_at TIMESTAMPTZ NULL;
      ALTER TABLE public.system_support_tickets ADD COLUMN IF NOT EXISTS sla_first_response_minutes INTEGER NULL;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS last_dunning_stage VARCHAR(30) NULL;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS last_dunning_sent_at TIMESTAMPTZ NULL;

      CREATE TABLE IF NOT EXISTS public.system_deployment_markers (
          id VARCHAR(50) PRIMARY KEY,
          release_version VARCHAR(50) NOT NULL,
          notes TEXT NULL,
          deployed_by VARCHAR(100) NOT NULL DEFAULT 'developer',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_dep_markers_created ON public.system_deployment_markers(created_at DESC);

      CREATE TABLE IF NOT EXISTS public.system_affiliate_payouts (
          id VARCHAR(50) PRIMARY KEY,
          affiliate_id VARCHAR(50) NOT NULL,
          amount NUMERIC(12, 2) NOT NULL,
          notes TEXT NULL,
          paid_by VARCHAR(100) NOT NULL DEFAULT 'developer',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sys_aff_payouts_aff ON public.system_affiliate_payouts(affiliate_id, created_at DESC);

      -- جدول إعدادات المطور السيادي (بوابة الواتساب والذكاء الاصطناعي)
      CREATE TABLE IF NOT EXISTS public.developer_system_config (
          config_key VARCHAR(100) PRIMARY KEY,
          config_value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 🛡️ جدول إعدادات المصادقة والتوجيه السيادي للمؤسسات (Central Multi-Tenant Auth Settings)
      CREATE TABLE IF NOT EXISTS public.system_auth_settings (
          id VARCHAR(50) PRIMARY KEY DEFAULT 'global_auth_config',
          company_code_mode VARCHAR(30) NOT NULL DEFAULT 'smart', -- 'required' | 'smart' | 'hidden'
          enable_phone_global_login BOOLEAN NOT NULL DEFAULT true,
          enable_workspace_switcher BOOLEAN NOT NULL DEFAULT true,
          enable_subdomain_routing BOOLEAN NOT NULL DEFAULT true,
          enable_mobile_tenant_binding BOOLEAN NOT NULL DEFAULT true,
          root_domain VARCHAR(100) NOT NULL DEFAULT 'pharmasystem.net',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- ترقية جدول الشركات لدعم الدومينات الفرعية وسياسات تطبيق الأندرويد والكود القصير
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS subdomain VARCHAR(100) NULL;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS custom_cname VARCHAR(150) NULL;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS pairing_short_code VARCHAR(30) NULL;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS android_fleet_policies JSONB NOT NULL DEFAULT '{"force_kiosk":false,"enforce_geofence":false,"geofence_radius_meters":150,"allow_offline_punches":true,"session_timeout_hours":720,"min_app_version":"2.5.0","block_rooted_devices":true,"wipe_on_tamper":false}'::jsonb;
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS primary_brand_color VARCHAR(20) DEFAULT '#0d9488';
      ALTER TABLE public.system_companies ADD COLUMN IF NOT EXISTS vps_server_url VARCHAR(255) NULL;

      CREATE INDEX IF NOT EXISTS idx_sys_comp_subdomain ON public.system_companies(subdomain);
      CREATE INDEX IF NOT EXISTS idx_sys_comp_pairing_code ON public.system_companies(pairing_short_code);

      -- 📱 جدول تسجيل وإدارة أسطول أجهزة الأندرويد والكشك المركزي (Central Android Fleet Registry)
      CREATE TABLE IF NOT EXISTS public.system_mobile_devices (
          id VARCHAR(100) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL REFERENCES public.system_companies(id) ON DELETE CASCADE,
          device_fingerprint VARCHAR(255) NOT NULL,
          device_model VARCHAR(150) NULL,
          app_version VARCHAR(50) NULL,
          branch_id VARCHAR(50) NULL,
          branch_name VARCHAR(150) NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'active', -- 'active' | 'blocked' | 'wiped'
          pairing_method VARCHAR(30) NOT NULL DEFAULT 'qr', -- 'qr' | 'short_code' | 'deep_link' | 'manual'
          last_ip VARCHAR(50) NULL,
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          paired_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          device_meta JSONB NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE INDEX IF NOT EXISTS idx_sys_mob_dev_comp ON public.system_mobile_devices(company_id);
      CREATE INDEX IF NOT EXISTS idx_sys_mob_dev_fp ON public.system_mobile_devices(device_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_sys_mob_dev_status ON public.system_mobile_devices(status);

      -- 📥 جدول طلبات تجديد الاشتراكات التعاقدية الواردة من المؤسسات
      CREATE TABLE IF NOT EXISTS public.system_renewal_requests (
          id VARCHAR(50) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL REFERENCES public.system_companies(id) ON DELETE CASCADE,
          contract_id VARCHAR(50) NULL REFERENCES public.system_contracts(id) ON DELETE SET NULL,
          contract_number VARCHAR(100) NULL,
          company_name VARCHAR(255) NOT NULL,
          owner_name VARCHAR(150) NULL,
          owner_phone VARCHAR(100) NULL,
          plan_id VARCHAR(50) NOT NULL,
          subscription_model VARCHAR(50) NOT NULL DEFAULT 'annual',
          duration_months INT NOT NULL DEFAULT 12,
          amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
          payment_method VARCHAR(50) NOT NULL DEFAULT 'bank_transfer',
          transaction_reference VARCHAR(150) NULL,
          payment_proof_url TEXT NULL,
          ai_ocr_result JSONB NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
          notes TEXT NULL,
          rejection_reason TEXT NULL,
          invoice_id VARCHAR(50) NULL,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          approved_at TIMESTAMPTZ NULL,
          approved_by VARCHAR(100) NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sys_renewal_comp ON public.system_renewal_requests(company_id);
      CREATE INDEX IF NOT EXISTS idx_sys_renewal_status ON public.system_renewal_requests(status);
    `;

    await db.query(schemaSql);

    // تغذية الموديولات الافتراضية
    const defaultModules = [
      { id: 'dashboard', name_ar: 'لوحة القيادة والموظفين والورديات', category: 'core', price_monthly: 150.00, required_dependencies: [], description: 'الملف الوظيفي، الحضور والانصراف، والشفتات', is_core: true, icon: '📊' },
      { id: 'branches', name_ar: 'إدارة الفروع ومبيعات الصيدليات', category: 'operations', price_monthly: 120.00, required_dependencies: ['dashboard'], description: 'ربط ومتابعة الفروع ومبيعات الصيدليات', is_core: false, icon: '🏢' },
      { id: 'biometrics', name_ar: 'البصمة الحيوية للوجه واليد بالذكاء الاصطناعي', category: 'addons', price_monthly: 180.00, required_dependencies: ['dashboard'], description: 'كشك البصمة الإلكتروني وبصمة الوجه واليد', is_core: false, icon: '📸' },
      { id: 'payroll', name_ar: 'مسير الرواتب المعتمد والمكافآت والخصومات', category: 'hr', price_monthly: 160.00, required_dependencies: ['dashboard'], description: 'حساب مفردات الأجور تلقائياً وقسائم الرواتب', is_core: false, icon: '💰' },
      { id: 'requests', name_ar: 'مركز الطلبات والموافقات والاستقالات', category: 'hr', price_monthly: 110.00, required_dependencies: ['dashboard'], description: 'اعتماد الإجازات والسلف وساعات الاستئذان', is_core: false, icon: '📋' },
      { id: 'bylaws', name_ar: 'لائحة العمل والجزاءات التأديبية وعداد التكرار', category: 'hr', price_monthly: 100.00, required_dependencies: ['dashboard', 'payroll'], description: 'تطبيق بنود اللائحة واحتساب الغرامات آلياً', is_core: false, icon: '⚖️' },
      { id: 'pos_system', name_ar: 'نقاط البيع ومبيعات الكاشير والتوصيل (POS)', category: 'operations', price_monthly: 250.00, required_dependencies: ['dashboard'], description: 'نقاط البيع، درج النقدية، الطيارين، والفواتير الحرارية', is_core: false, icon: '🛒' },
      { id: 'stock_inventory', name_ar: 'إدارة المستودعات، المخزون، والباركود وتواريخ الصلاحية', category: 'operations', price_monthly: 220.00, required_dependencies: ['dashboard'], description: 'الجرد الدوري، الباركود، التحويلات، وتواريخ الصلاحية', is_core: false, icon: '📦' },
      { id: 'outstock_shortages', name_ar: 'نظام إدارة النواقص وطلبيات الأدوية (Out-Stock)', category: 'operations', price_monthly: 140.00, required_dependencies: ['dashboard'], description: 'تسجيل وتتبع نواقص العملاء وربطها بالموردين', is_core: false, icon: '💊' },
      { id: 'accounts', name_ar: 'شجرة الحسابات العامة وقيود اليومية (ERP)', category: 'finance', price_monthly: 220.00, required_dependencies: ['dashboard'], description: 'النظام المحاسبي، الخزائن، وميزان المراجعة', is_core: false, icon: '🏛️' },
      { id: 'income_expenses', name_ar: 'المصروفات والإيرادات والتقارير المالية والأرباح', category: 'finance', price_monthly: 130.00, required_dependencies: ['dashboard'], description: 'المصروفات النقدية وصافي أرباح الصيدليات', is_core: false, icon: '📈' },
      { id: 'pharmacy_archive', name_ar: 'أرشيف الفواتير السحابي والذكاء الاصطناعي للموردين', category: 'addons', price_monthly: 190.00, required_dependencies: ['dashboard'], description: 'أرشفة الفواتير ومطابقة أسعار الموردين', is_core: false, icon: '🗄️' },
      { id: 'whatsapp_center', name_ar: 'مركز مراسلات الواتساب التلقائي وكشوف الرواتب', category: 'addons', price_monthly: 140.00, required_dependencies: ['dashboard'], description: 'إرسال مفردات الرواتب والتنبيهات المباشرة', is_core: false, icon: '💬' },
      { id: 'recruitment', name_ar: 'بوابة التوظيف العامة وتقييم المقابلات', category: 'hr', price_monthly: 90.00, required_dependencies: ['dashboard'], description: 'استقبال طلبات التوظيف وفرز السير الذاتية', is_core: false, icon: '🎯' }
    ];

    for (const m of defaultModules) {
      await db.query(`
        INSERT INTO public.system_modules_catalog (module_id, name_ar, category, price_monthly, required_dependencies, description, is_core, icon)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
        ON CONFLICT (module_id) DO UPDATE
        SET name_ar = EXCLUDED.name_ar, required_dependencies = EXCLUDED.required_dependencies, description = EXCLUDED.description;
      `, [m.id, m.name_ar, m.category, m.price_monthly, JSON.stringify(m.required_dependencies), m.description, m.is_core, m.icon]);
    }

    // باقات الاشتراكات الجاهزة بما فيها الخطة المجانية الدائمة
    const defaultPlans = [
      { id: 'free', name_ar: 'الاشتراك المجاني الدائم (Free Lifetime)', description: 'اشتراك مجاني دائم غير محدد بمدة وبدون أي رسوم اشتراك', billing_cycle: 'lifetime', base_price: 0.00, included_modules: defaultModules.map(m => m.id) },
      { id: 'starter', name_ar: 'باقة الصيدلية الفردية (Starter)', description: 'الأساسيات: الحضور، الورديات، الموظفين، والطلبات', billing_cycle: 'monthly', base_price: PLAN_DEFAULT_PRICES.starter, included_modules: ['dashboard', 'requests', 'payroll', 'income_expenses'] },
      { id: 'pro', name_ar: 'باقة السلاسل المتوسطة (Pro Series)', description: 'الفروع، البصمة الحيوية، اللائحة التأديبية، ومركز الواتساب', billing_cycle: 'monthly', base_price: PLAN_DEFAULT_PRICES.pro, included_modules: ['dashboard', 'branches', 'biometrics', 'payroll', 'requests', 'bylaws', 'income_expenses', 'whatsapp_center'] },
      { id: 'enterprise', name_ar: 'باقة المنظومة المتكاملة (Enterprise ERP)', description: 'كافة شاشات وموديولات النظام بما فيها شجرة الحسابات وأرشيف الفواتير', billing_cycle: 'monthly', base_price: PLAN_DEFAULT_PRICES.enterprise, included_modules: defaultModules.map(m => m.id) },
      { id: 'custom', name_ar: 'باقة مخصصة (اختر شاشاتك بنفسك)', description: 'حرية كاملة لتحديد الصفحات التي تناسب صيدليتك بسعر مرن وديناميكي', billing_cycle: 'monthly', base_price: 0.00, included_modules: ['dashboard'] }
    ];

    for (const p of defaultPlans) {
      await db.query(`
        INSERT INTO public.system_plans (id, name_ar, description, billing_cycle, base_price, included_modules, is_active)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, true)
        ON CONFLICT (id) DO UPDATE
        SET name_ar = EXCLUDED.name_ar,
            included_modules = EXCLUDED.included_modules,
            base_price = CASE WHEN public.system_plans.base_price = 0 AND EXCLUDED.base_price > 0 THEN EXCLUDED.base_price ELSE public.system_plans.base_price END;
      `, [p.id, p.name_ar, p.description, p.billing_cycle, p.base_price, JSON.stringify(p.included_modules)]);
    }

    // 🛡️ تغذية إعدادات المصادقة والتوجيه المركزية الافتراضية
    try {
      await db.query(`
        INSERT INTO public.system_auth_settings (
          id, company_code_mode, enable_phone_global_login, enable_workspace_switcher,
          enable_subdomain_routing, enable_mobile_tenant_binding, root_domain, updated_at
        ) VALUES (
          'global_auth_config', 'smart', true, true, true, true, 'pharmasystem.net', CURRENT_TIMESTAMP
        ) ON CONFLICT (id) DO NOTHING;
      `);

      // توليد أكواد اقتران ودومينات افتراضية للشركات القديمة التي تفتقدها
      const compsWithoutCode = await db.query(`
        SELECT id, company_name, company_code FROM public.system_companies 
        WHERE pairing_short_code IS NULL OR subdomain IS NULL
      `);
      for (const comp of compsWithoutCode.rows) {
        const cleanSlug = String(comp.company_code || comp.id).toLowerCase().replace(/[^a-z0-9]/g, '');
        const randomHex = crypto.randomBytes(2).toString('hex').toUpperCase();
        const shortCode = `${cleanSlug.slice(0, 4).toUpperCase()}-${randomHex}`;
        await db.query(`
          UPDATE public.system_companies 
          SET pairing_short_code = COALESCE(pairing_short_code, $1),
              subdomain = COALESCE(subdomain, $2)
          WHERE id = $3
        `, [shortCode, cleanSlug, comp.id]);
      }
    } catch (authSeedErr) {
      console.warn('[SaaS Auth Settings Seed Warn]:', authSeedErr.message);
    }

    // قنوات السداد المعتمدة الافتراضية الأولية فقط إن كان الجدول فارغاً
    try {
      const existingPms = await db.query('SELECT COUNT(*) FROM public.system_payment_methods');
      if (parseInt(existingPms.rows[0]?.count || 0, 10) === 0) {
        await db.query(`
          INSERT INTO public.system_payment_methods (id, title, type, account_identifier, account_name, badge_text, instructions, is_active, sort_order)
          VALUES 
          ('pm_instapay', 'انستاباي (InstaPay)', 'instapay', 'pharmasystem@instapay', 'حساب انستاباي المعتمد', 'موصى به', 'تحويل فوري عبر تطبيق انستاباي', true, 1),
          ('pm_vodafone', 'محفظة كاش (فودافون كاش)', 'wallet', '01000000000', 'محفظة كاش الرسمية', 'فوري', 'تحويل عبر محفظة الهاتف الذكي', true, 2),
          ('pm_bank_cib', 'تحويل بنكي رسمي', 'bank', 'EG3800020001000000123456789', 'بنك مصر / CIB', 'بنك مصر / CIB', 'تحويل بنكي مباشر عبر رقم الآيبان IBAN', true, 3)
          ON CONFLICT (id) DO NOTHING;
        `);
      }
    } catch { }

    // حالة الصيانة الافتراضية
    await db.query(`
      INSERT INTO public.system_maintenance_status (id, is_global_outage, disabled_screens, developer_sandbox_active)
      VALUES ('global_config', false, '[]'::jsonb, true)
      ON CONFLICT (id) DO NOTHING;
    `);

    // إعدادات الفاتورة الرسمية الافتراضية
    await db.query(`
      INSERT INTO public.system_invoice_settings (id, issuer_name, issuer_email, tax_number, footer_notice, free_license_notice)
      VALUES (
        'global_invoice_config',
        'PharmaSystem SaaS Solutions',
        'support@pharmasystem.net',
        '849-291-772',
        'تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً ومسجلاً سحابياً.',
        'تم اعتماد هذا الاشتراك مجاناً وبشكل دائم ورسمي من إدارة المنظومة (ترخيص معتمد غير خاضع لأي مستحقات مالية).'
      )
      ON CONFLICT (id) DO NOTHING;
    `);

    // التأكد من تسجيل المنظومة الحالية كشركة أولى باشتراك مجاني دائم للحفاظ عليها
    await db.query(`
      INSERT INTO public.system_companies (
          id, company_name, company_code, phone, email, owner_name, owner_username, owner_password_hash,
          status, plan_id, enabled_modules, subscription_start, subscription_end, grace_period_days,
          storage_key, db_schema, suspension_reason
      )
      VALUES (
          'comp_primary_default',
          'منظومة الصيدليات الطبية (الفرع الرئيسي)',
          'MAIN-001',
          '01000000000',
          'primary@pharmasystem.net',
          'المالك الأساسي',
          'owner',
          'owner123',
          'active',
          'free',
          $1::jsonb,
          NOW(),
          NOW() + INTERVAL '100 years',
          30,
          'pharmacy-tracker-data',
          'public',
          NULL
      )
      ON CONFLICT (id) DO NOTHING;
    `, [JSON.stringify(defaultModules.map(m => m.id))]);

    // تغذية نماذج العقود القانونية الافتراضية الأربعة إن كان الجدول فارغاً
    try {
      const existingTpls = await db.query('SELECT COUNT(*) FROM public.system_contract_templates');
      if (parseInt(existingTpls.rows[0]?.count || 0, 10) === 0) {
        const defaultTemplates = [
          {
            id: 'tpl_saas_standard',
            title: 'عقد ترخيص استخدام سحابي قياسي (Standard SaaS MSA)',
            description: 'نموذج العقد السحابي القياسي للصيدليات والمؤسسات المتوسطة، يشمل ترخيص الاستخدام وسرية البيانات وضمان التشغيل.',
            contract_type: 'saas_standard',
            is_default: true,
            articles: [
              { id: 'art_1', title: 'البند الأول: موضوع العقد ونطاق ترخيص الاستخدام (Scope of License)', badge: 'ترخيص الاستخدام', content: 'يمنح الطرف الأول (الشركة المطورة) بموجب هذا العقد للطرف الثاني (المؤسسة المتعاقدة) ترخيصاً تشغيلياً محدوداً، غير حصري، وغير قابل للتحويل للغير، لاستخدام المنظومة السحابية المتكاملة لإدارة الموارد البشرية والورديات والرواتب ومشتريات الصيدليات (Pharma HR System)، بما يشمل تطبيق الويب (PWA)، وتطبيق سطح المكتب (Desktop App)، وتطبيق كشك الفروع الذكي (Electronic Kiosk). ويسري هذا الترخيص حصرياً داخل النطاق الجغرافي لجمهورية مصر العربية ولعدد الفروع وقوة العمل المحددة في ملحق الاشتراك المرفق بهذا العقد.' },
              { id: 'art_2', title: 'البند الثاني: الملكية الفكرية وحماية الشفرة المصدرية (IP & Source Code Protection)', badge: 'حماية المطور', content: 'يقر الطرف الثاني إقراراً صريحاً وقاطعاً بأن كافة حقوق الملكية الفكرية، وحقوق الطبع والنشر، والعلامات التجارية، والشفرة المصدرية البرمجية (Source Code)، وهندسة قواعد البيانات، وخوارزميات الذكاء الاصطناعي للتعرف على الوجه، والتصميمات الرقمية للنظام هي ملكية حصرية وأبدية للطرف الأول وحده. يُحظر حظراً مطلقاً على الطرف الثاني أو تابعيه أو أي طرف خارجي من قبله محاولة فك الشفرة أو الهندسة العكسية (Reverse Engineering) أو التعديل أو النسخ أو إعادة بيع أو تأجير المنظومة من الباطن.' },
              { id: 'art_3', title: 'البند الثالث: سرية البيانات وحمايتها الفائقة (Data Privacy & Confidentiality)', badge: 'حماية المؤسسة', content: 'يقر ويلتزم الطرف الأول بأن جميع البيانات الرقمية، والمعلومات الشخصية، وسجلات الحضور والبصمات، وملفات الموظفين، وكشوف الحسابات والرواتب المدخلة على النظام هي ملكية خاصة، حصرية، وسرية للطرف الثاني. يتعهد الطرف الأول بتطبيق أحدث المعايير الأمنية للتشفير (SSL/TLS & AES-256) وضمان عزل قواعد البيانات الخاصة بالطرف الثاني عزلاً تاماً وفق قانون حماية البيانات الشخصية المصري رقم 151 لسنة 2020.' },
              { id: 'art_4', title: 'البند الرابع: المقابل المالي ومواعيد السداد وفترة السماح (Payment Terms & Grace Period)', badge: 'شروط السداد', content: 'يلتزم الطرف الثاني بسداد القيمة التعاقدية للاشتراك ورسوم التأسيس المحددة في هذا العقد في مواعيد استحقاقها المحددة. يُمنح الطرف الثاني فترة سماح رسمية قدرها (5 أيام عمل) تبدأ من تاريخ استحقاق الفاتورة الدورية. وفي حال انقضاء فترة السماح دون سداد، يحق للطرف الأول إيقاف وتعليق صلاحيات الدخول للنظام مؤقتاً حتى تمام التسوية دون أي مسؤولية.' },
              { id: 'art_5', title: 'البند الخامس: اتفاقية مستوى الخدمة والجاهزية والدعم الفني (SLA 99.5% & Support)', badge: 'حماية المؤسسة', content: 'يلتزم الطرف الأول بضمان استقرار الخوادم وجاهزية النظام للعمل بنسبة توافر شهري لا تقل عن 99.5% (Uptime SLA)، وتقديم الدعم الفني التقني على مدار أيام العمل المعتادة، والاستجابة للأعطال الطارئة خلال ساعتين، وإجراء نسخ احتياطي يومي مشفر تلقائياً.' },
              { id: 'art_6', title: 'البند السادس: التجهيز، التدريب، ومحاضر الاستلام (Onboarding & Training)', badge: 'التنفيذ والتشغيل', content: 'يلتزم الطرف الأول بتجهيز وإعداد الحساب السحابي المؤسسي للطرف الثاني، وربط الفروع، وتقديم جلسات تدريبية عملية لمديري الفروع ومسؤولي الموارد البشرية والحسابات على كافة وظائف النظام.' },
              { id: 'art_7', title: 'البند السابع: القوة القاهرة وحدود المسؤولية القانونية (Force Majeure & Limitation of Liability)', badge: 'الاستقرار القانوني', content: 'لا يُعتبر أي من الطرفين مسؤولاً عن التأخير الناتج عن القوة القاهرة الخارجة عن الإرادة المعقولة. وتنحصر أقصى مسؤولية مالية للطرف الأول تجاه الطرف الثاني في حدود ما دفعه الطرف الثاني خلال فترة الثلاثة أشهر السابقة للواقعة فقط.' },
              { id: 'art_8', title: 'البند الثامن: سريان العقد ومدته والتجديد التلقائي (Term & Auto-Renewal)', badge: 'المدة والسريان', content: 'يسري هذا العقد لمدة عام ميلادي كامل تبدأ من تاريخ توقيعه وسداد الدفعة الأولى، ويتجدد تلقائياً لمدد مماثلة ما لم يخطر أحد الطرفين الآخر كتابياً بعدم الرغبة في التجديد قبل النهاية بـ 30 يوماً على الأقل.' },
              { id: 'art_9', title: 'البند التاسع: إنهاء التعاقد وحق تصدير البيانات (Termination & Data Handover)', badge: 'حقوق المؤسسة', content: 'في حال انتهاء التعاقد، يلتزم الطرف الأول بالحفاظ على بيانات الطرف الثاني وتوفير آلية تصدير رقمية كاملة (Excel / JSON) لكافة سجلات الحضور والرواتب والموظفين لمدة 15 يوماً من تاريخ الانتهاء.' },
              { id: 'art_10', title: 'البند العاشر: القانون الواجب التطبيق وفض النزاعات (Governing Law & Jurisdiction)', badge: 'الاختصاص القضائي', content: 'يخضع هذا العقد ويفسر وتنفذ أحكامه وفقاً للقوانين السارية في جمهورية مصر العربية، ويكون الاختصاص القضائي المكاني منعقداً لمحاكم القاهرة/الجيزة الاقتصادية في حال تعذر الحل الودي.' }
            ]
          },
          {
            id: 'tpl_saas_enterprise',
            title: 'عقد اتفاقية مستوى الخدمة وضمان التشغيل للمؤسسات الكبرى (Enterprise SLA 99.9%)',
            description: 'عقد موسع للسلاسل والشركات الكبرى يتضمن ضمان توفر بنسبة 99.9%، استجابة طارئة خلال ساعة واحدة، ونسخ احتياطي متعدد المراكز.',
            contract_type: 'saas_enterprise_sla',
            is_default: false,
            articles: [
              { id: 'art_1', title: 'البند الأول: الترخيص المؤسسي الموسع وشبكة الفروع (Enterprise Multi-Branch License)', badge: 'ترخيص سلاسل كبرى', content: 'يمنح الطرف الأول للطرف الثاني ترخيصاً مؤسسياً شاملاً غير حصري لإدارة شبكة الفروع والمستودعات والإدارات المركزية التابعة للطرف الثاني مع ربط كافة أجهزة البصمة والتطبيقات المكتبية والمحمولة دون قيود على التوسع الرأسي للفروع المعتمدة في ملحق التعاقد.' },
              { id: 'art_2', title: 'البند الثاني: جاهزية الخدمة الصارمة (SLA 99.9% Guarantee & High Availability)', badge: 'ضمان التوافر العالي', content: 'يضمن الطرف الأول توفر النظام والاتصال بقواعد البيانات السحابية بنسبة 99.9% على مدار الشهر (High Availability Cluster). وفي حال نزول نسبة التوافر عن 99.9% دون أسباب صيانة مجدولة، يستحق الطرف الثاني رصيداً تعويضياً يعادل 10% من قيمة الاشتراك الشهري عن كل نصف ساعة تعطل إضافية.' },
              { id: 'art_3', title: 'البند الثالث: الاستجابة الطارئة وقنوات الدعم المباشرة (Dedicated 24/7 Priority Support)', badge: 'دعم أولوي مباشر', content: 'يوفر الطرف الأول مدير حساب تقني مخصص (Dedicated Technical Account Manager) مع خط طوارئ هاتفي وبوابة تذاكر ذات أولوية قصوى، مع التزام رسمي ببدء الاستجابة والتشخيص للأعطال الحرجة في مدة لا تتجاوز 60 دقيقة من وقت الإبلاغ.' },
              { id: 'art_4', title: 'البند الرابع: حماية البيانات والنسخ الاحتياطي الجغرافي المعزول (Isolated Georedundant Backups)', badge: 'أمان فائق وعزل', content: 'يلتزم الطرف الأول بتوفير قاعدة بيانات معزولة تماماً (Isolated Schema/Database) للطرف الثاني مع تشفير كامل لكافة السجلات والاتصالات والتقارير المالية، وتنفيذ نسخ احتياطي يومي متزامن مع نسخة خارجية جغرافياً لضمان التعافي الفوري من الكوارث (Disaster Recovery).' },
              { id: 'art_5', title: 'البند الخامس: شروط السداد المؤسسي والفواتير الضريبية (Enterprise Invoicing & Payment)', badge: 'شروط السداد', content: 'يتم سداد المقابل المالي بموجب فواتير ضريبية إلكترونية معتمدة تصدر سنوياً أو نصف سنوياً، وتمنح المؤسسة فترة سماح 15 يوماً عمل قبل أي إجراء احترازي.' },
              { id: 'art_6', title: 'البند السادس: التدريب والتأهيل الميداني للكوادر (On-Site & Executive Training)', badge: 'التدريب المؤسسي', content: 'يلتزم الطرف الأول بعقد ورش عمل حضورية وعن بُعد لتدريب مسؤولي الفروع والموارد البشرية والحسابات، وتقديم دليل تدريبي مصور وشروحات فيديو مخصصة لمؤسسة الطرف الثاني.' },
              { id: 'art_7', title: 'البند السابع: التحديثات الدورية والتطوير المستمر (Continuous Upgrades)', badge: 'التطوير البرمجي', content: 'يحصل الطرف الثاني تلقائياً على كافة التحديثات والتحسينات البرمجية الدورية والترقيات الأمنية دون أي رسوم إضافية طوال سريان العقد.' },
              { id: 'art_8', title: 'البند الثامن: سرية المعلومات التجارية وعدم الإفشاء (Enterprise NDA & Data Ownership)', badge: 'حماية الأسرار', content: 'تعتبر كافة بيانات المبيعات والأجور والموظفين والموردين أسراراً تجارية مقدسة، ويلتزم الطرف الأول بالحفاظ الكامل على سريتها التامة وعدم إفشائها تحت طائلة المسؤولية المدنية والجنائية الكاملة.' },
              { id: 'art_9', title: 'البند التاسع: الاستمرارية وتسليم البيانات عند الإنهاء (Continuity & Data Handover)', badge: 'ترحيل البيانات', content: 'عند رغبة أي من الطرفين في إنهاء التعاقد، يلتزم الطرف الأول بتسليم نسخة احتياطية كاملة وشاملة من كافة قواعد بيانات المؤسسة بصيغة قابلة للاستيراد ومرافقة تقنية تضمن الانتقال السلس دون انقطاع.' },
              { id: 'art_10', title: 'البند العاشر: القانون الحاكم وتسوية المنازعات (Governing Law & Arbitration)', badge: 'التحكيم والقانون', content: 'يخضع هذا العقد لأحكام القانون المصري، ويتم فض أي نزاع ينشأ عنه ودياً، وفي حال تعذر ذلك يتم اللجوء إلى مركز القاهرة الإقليمي للتحكيم التجاري الدولي (CRCICA) أو المحاكم المختصة.' }
            ]
          },
          {
            id: 'tpl_saas_maintenance',
            title: 'عقد الصيانة السنوية والدعم الفني الميداني (Annual Maintenance & Support)',
            description: 'عقد سنوي يركز على صيانة أجهزة البصمة، الدعم الفني، الزيارات الدورية للفروع، وتحديثات البرمجيات الدورية.',
            contract_type: 'saas_maintenance',
            is_default: false,
            articles: [
              { id: 'art_1', title: 'البند الأول: نطاق خدمات الصيانة والدعم الفني (Scope of Maintenance Services)', badge: 'نطاق الصيانة', content: 'يشمل هذا العقد تقديم خدمات الصيانة الفنية والتشغيلية لمنظومة البرمجيات وأجهزة كشك البصمة الإلكترونية المرتبطة بالفروع، مع معالجة أي أعطال برمجية أو أخطاء تشغيلية ناتجة عن بيئة الاستخدام.' },
              { id: 'art_2', title: 'البند الثاني: الزيارات الدورية والفحص الوقائي (Periodic Preventive Visits)', badge: 'زيارات وقائية', content: 'يلتزم الطرف الأول بإجراء زيارات فنية دورية (ربع سنوية أو نصف سنوية وفق الاتفاق) أو جلسات تدقيق سحابية لفحص كفاءة أجهزة البصمة واستقرار الربط وسرعة المزامنة بين الفروع والخادم المركزي.' },
              { id: 'art_3', title: 'البند الثالث: الصيانة الطارئة وزمن الاستجابة (Emergency On-Site Response)', badge: 'طوارئ الأعطال', content: 'يلتزم الطرف الأول بالاستجابة لبلاغات الأعطال الحرجة التي تؤدي لتوقف تسجيل الحضور أو تعطل العمل خلال 4 ساعات عمل داخل النطاق الحضري وتقديم بدائل تشغيلية فورية.' },
              { id: 'art_4', title: 'البند الرابع: استبدال وتحديث الأجهزة الطرفية (Hardware Integration & Swap)', badge: 'الأجهزة الطرفية', content: 'في حال تلف جهاز البصمة بسبب عيب مصنعي خلال فترة الضمان، يقوم الطرف الأول بتوفير جهاز بديل مؤقت لحين إتمام الإصلاح أو الاستبدال لضمان عدم توقف تسجيل البصمات.' },
              { id: 'art_5', title: 'البند الخامس: التحديثات السنوية وترقيات الأمان (Software Updates & Security)', badge: 'ترقيات البرمجيات', content: 'يشمل العقد تثبيت كافة التحديثات التراكمية وسد الثغرات الأمنية وترقية محركات قواعد البيانات مجاناً.' },
              { id: 'art_6', title: 'البند السادس: رسوم الصيانة وطريقة الدفع (Maintenance Fees & Invoicing)', badge: 'المقابل المالي', content: 'تُسدد أتعاب الصيانة والدعم الفني سنوياً مقدماً في بداية فترة التعاقد.' },
              { id: 'art_7', title: 'البند السابع: استثناءات الصيانة وسوء الاستخدام (Maintenance Exclusions)', badge: 'شروط الاستخدام', content: 'لا تغطي بنود هذا العقد الأعطال الناتجة عن سوء الاستخدام المتعمد، أو سكب السوائل، أو التوصيلات الكهربائية غير المطابقة للمواصفات، أو محاولة فتح الأجهزة بواسطة فنيين غير معتمدين.' },
              { id: 'art_8', title: 'البند الثامن: مدة العقد والتجديد (Contract Term & Renewal)', badge: 'المدة والسريان', content: 'مدة هذا العقد عام ميلادي واحد يبدأ من تاريخ التوقيع، ويتجدد باتفاق الطرفين كتابياً.' },
              { id: 'art_9', title: 'البند التاسع: سرية البيانات التشغيلية (Confidentiality & Non-Disclosure)', badge: 'سرية السجلات', content: 'يلتزم الفنيون وممثلو الطرف الأول بالحفاظ الكامل على سرية كافة البيانات التي قد يطلعون عليها أثناء تنفيذ أعمال الصيانة.' },
              { id: 'art_10', title: 'البند العاشر: القانون الساري والاختصاص القضائي (Governing Law)', badge: 'القانون المصري', content: 'تخضع أحكام هذا العقد للقوانين المصرية والمحاكم المختصة بالقاهرة والجيزة.' }
            ]
          },
          {
            id: 'tpl_saas_pilot',
            title: 'عقد التشغيل التجريبي والطيار (Pilot Trial & NDA Agreement)',
            description: 'عقد تشغيل تجريبي لمدة (30 إلى 60 يوماً) لتقييم المنظومة عملياً مع شروط سرية البيانات الكاملة وعدم الإفشاء.',
            contract_type: 'saas_pilot_trial',
            is_default: false,
            articles: [
              { id: 'art_1', title: 'البند الأول: الهدف من التشغيل التجريبي (Purpose of Pilot)', badge: 'التشغيل التجريبي', content: 'يهدف هذا العقد إلى إتاحة المنظومة للطرف الثاني لفترة تجريبية استطلاعية مدتها المتفق عليها (30-60 يوماً) بهدف تقييم كفاءة النظام واختبار ملائمته لاحتياجات الفروع قبل إبرام العقد النهائي.' },
              { id: 'art_2', title: 'البند الثاني: سرية البيانات واتفاقية عدم الإفشاء (Strict NDA & Confidentiality)', badge: 'عدم إفشاء وسرية', content: 'يلتزم الطرفان بالحفاظ التام على سرية كافة البيانات الفنية، وأسرار العمل، وكشوف الموظفين والرواتب، وعدم كشف أي معلومات لطرف ثالث تحت أي ظرف.' },
              { id: 'art_3', title: 'البند الثالث: المقابل المالي للتشغيل التجريبي (Pilot Fees & Commitment)', badge: 'التكلفة والرسوم', content: 'يتم تقديم فترة التشغيل التجريبي إما مجاناً أو برسم رمزي متفق عليه يخصم لاحقاً من قيمة الاشتراك السنوي في حال التعاقد النهائي.' },
              { id: 'art_4', title: 'البند الرابع: الدعم الفني خلال فترة التجربة (Trial Onboarding & Assistance)', badge: 'الدعم والمساعدة', content: 'يقدم الطرف الأول الإرشادات التقنية اللازمة لمساعدة فريق الطرف الثاني على الاستفادة القصوى من فترة التجربة ورصد أي ملاحظات.' },
              { id: 'art_5', title: 'البند الخامس: حق تصدير البيانات بنهاية التجربة (Data Handover & Export Guarantee)', badge: 'تصدير السجلات', content: 'في حال قرر الطرف الثاني عدم استكمال التعاقد بعد انتهاء الفترة التجريبية، يلتزم الطرف الأول بتوفير آلية تصدير كاملة لكافة السجلات التي أُدخلت، ثم حذف الحساب بأمان تام.' },
              { id: 'art_6', title: 'البند السادس: حماية الملكية الفكرية للنظام (IP Protection during Pilot)', badge: 'حماية المطور', content: 'تظل المنظومة بكافة شفراتها وحقوقها ملكاً خالصاً للطرف الأول، ولا يمنح هذا العقد التجريبي أي حق ملكية أو تصرف للطرف الثاني.' },
              { id: 'art_7', title: 'البند السابع: إنهاء التجربة قبل موعدها (Early Termination)', badge: 'مرونة الإنهاء', content: 'يحق لأي من الطرفين إنهاء الفترة التجريبية في أي وقت بإخطار الطرف الآخر دون أي شروط جزائية.' },
              { id: 'art_8', title: 'البند الثامن: الانتقال للعقد السنوي الدائم (Transition to Full SaaS Agreement)', badge: 'التعاقد النهائي', content: 'في حال رغبة الطرف الثاني بالاستمرار، يتم تحويل الحساب فوراً إلى اشتراك معتمد مع احتفاظه بكافة بياناته وسجلاته التراكمية دون أي انقطاع.' },
              { id: 'art_9', title: 'البند التاسع: حدود المسؤولية أثناء التجربة (Limitation of Liability during Pilot)', badge: 'إخلاء المسؤولية', content: 'يقبل الطرف الثاني أن المنظومة تُقدم خلال فترة الاختبار على أساس حالتها، ولا يتحمل الطرف الأول أي أضرار غير مباشرة قد تنشأ أثناء مرحلة التجربة.' },
              { id: 'art_10', title: 'البند العاشر: القانون الحاكم (Governing Law)', badge: 'القانون المصري', content: 'يخضع هذا الاتفاق التجريبي لأحكام القانون المصري.' }
            ]
          }
        ];

        for (const tpl of defaultTemplates) {
          await db.query(`
            INSERT INTO public.system_contract_templates (id, title, description, contract_type, articles, is_default)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6)
            ON CONFLICT (id) DO UPDATE
            SET title = EXCLUDED.title, description = EXCLUDED.description, articles = EXCLUDED.articles, is_default = EXCLUDED.is_default;
          `, [tpl.id, tpl.title, tpl.description, tpl.contract_type, JSON.stringify(tpl.articles), tpl.is_default]);
        }
      }
    } catch (tplErr) {
      console.warn('⚠️ [Contract Templates Seed Warning]:', tplErr.message);
    }

    console.log('🏛️ [SaaS Engine] جداول وبوابات الـ Multi-Tenant وأكواد الخصم والشركات جاهزة ومحدثة بنجاح.');
  } catch (err) {
    console.error('❌ [SaaS Init Tables Error]:', err.message);
  }
}

// ── 2. دوال مساعدة للعزل وحساب الخصم والتوثيق ─────────────────────────────────
export function timingSafeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateJwtToken(payload, secret, expiresInSeconds = 86400 * 30) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function calculateDiscountAmount(baseAmount, discountType, discountValue) {
  let discount = 0;
  if (discountType === 'percentage') {
    discount = (baseAmount * (parseFloat(discountValue) || 0)) / 100;
  } else if (discountType === 'fixed') {
    discount = parseFloat(discountValue) || 0;
  }
  if (discount > baseAmount) discount = baseAmount;
  if (discount < 0) discount = 0;
  return Math.round(discount * 100) / 100;
}

// ── 3. ربط مسارات الـ API الخاصة بالمطور والـ SaaS بتطبيق Express ──────────────
export function registerSaasRoutes(app, db, io, JWT_SECRET, getSettingsFromStorage, saveSettingsToStorage) {

  // ميدلوير التحقق من صلاحيات مطور النظام (Super Admin Guard)
  const requireDeveloper = (req, res, next) => {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول بحساب مطور النظام' });
    }
    const token = authHeader.substring(7).trim();
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return res.status(401).json({ success: false, error: 'توكن غير صالح' });
      const [headerB64, payloadB64, signatureB64] = parts;
      const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
      if (!timingSafeMatch(signatureB64, expectedSig)) {
        return res.status(401).json({ success: false, error: 'توقيع أمني غير صالح' });
      }
      const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
        return res.status(401).json({ success: false, error: 'انتهت صلاحية جلسة المطور، يرجى إعادة تسجيل الدخول' });
      }
      if (payload.role !== 'developer' && !payload.is_developer) {
        return res.status(403).json({ success: false, error: 'هذه الشاشة مخصصة فقط لمطور النظام السيادي' });
      }
      req.developer = payload;
      next();
    } catch {
      return res.status(401).json({ success: false, error: 'فشل التحقق من هوية المطور' });
    }
  };

  // استخراج وتحقق هوية المستخدم أو المالك من ترويسة الطلب
  const getAuthFromReq = (req) => {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.substring(7).trim();
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [headerB64, payloadB64, signatureB64] = parts;
      const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
      if (!timingSafeMatch(signatureB64, expectedSig)) return null;
      const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch {
      return null;
    }
  };

  // إرسال بث مخصص لغرفة المطورين المعزولة فقط لمنع تسرب الأخطاء أو التذاكر أو الطلبات للمستأجرين
  const emitToDevelopers = (event, payload) => {
    try {
      if (io && typeof io.to === 'function') {
        io.to('room:developer').emit(event, payload);
      }
    } catch { }
  };

  // التحقق من هوية المستأجر أو المطور مع منع ثغرات IDOR عبر المعرفات
  const requireTenantOrDev = (req, res, next) => {
    const auth = getAuthFromReq(req);
    if (!auth) {
      return res.status(401).json({ success: false, error: 'مطلوب تسجيل الدخول للوصول إلى بيانات الاشتراك والدعم' });
    }
    req.tenantAuth = auth;
    next();
  };

  // ── [A] مصادقة المطور ───────────────────────────────────────────────────────
  app.post('/api/developer/login', async (req, res) => {
    try {
      const { username = '', password = '' } = req.body;
      const cleanUser = String(username).trim().toLowerCase();
      const cleanPass = String(password).trim();

      if (!cleanUser || !cleanPass) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم وكلمة المرور مطلوبان' });
      }

      const devUser = (process.env.DEVELOPER_USER || DEFAULT_DEV_USER).toLowerCase();
      const devPass = process.env.DEVELOPER_PASS || DEFAULT_DEV_PASS;

      let isValid = false;
      let dbRowFound = false;
      try {
        const checkDb = await db.query(
          "SELECT config_value FROM public.developer_system_config WHERE config_key = 'auth_credentials' LIMIT 1"
        );
        if (checkDb.rows.length > 0 && checkDb.rows[0].config_value) {
          dbRowFound = true;
          const cred = checkDb.rows[0].config_value;
          const dbUser = String(cred.username || devUser).trim().toLowerCase();
          if (cleanUser === dbUser && verifyPasswordScrypt(cleanPass, cred.password_hash)) {
            isValid = true;
          }
        }
      } catch { }

      if (!isValid && !dbRowFound && cleanUser === devUser && timingSafeMatch(cleanPass, devPass)) {
        isValid = true;
      }

      if (!isValid) {
        return res.status(401).json({ success: false, error: 'اسم مستخدم المطور أو كلمة المرور غير صحيحة' });
      }

      const token = generateJwtToken({
        username: cleanUser,
        role: 'developer',
        is_developer: true,
        displayName: 'مطور النظام (Super Admin)'
      }, JWT_SECRET);

      res.json({
        success: true,
        token,
        role: 'developer',
        user: { username: cleanUser, role: 'developer', name: 'مطور النظام (Super Admin)' }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/security/update-password', requireDeveloper, async (req, res) => {
    try {
      const { current_password, new_password, new_username } = req.body || {};
      if (!new_password || String(new_password).trim().length < 8) {
        return res.status(400).json({ success: false, error: 'كلمة المرور الجديدة يجب أن لا تقل عن 8 أحرف' });
      }
      const devUser = (new_username ? String(new_username) : (req.developer?.username || DEFAULT_DEV_USER)).trim().toLowerCase();
      const devPass = process.env.DEVELOPER_PASS || DEFAULT_DEV_PASS;

      let currentOk = false;
      const checkDb = await db.query(
        "SELECT config_value FROM public.developer_system_config WHERE config_key = 'auth_credentials' LIMIT 1"
      );
      if (checkDb.rows.length > 0 && checkDb.rows[0].config_value?.password_hash) {
        currentOk = verifyPasswordScrypt(String(current_password || '').trim(), checkDb.rows[0].config_value.password_hash);
      } else {
        currentOk = timingSafeMatch(String(current_password || '').trim(), devPass);
      }
      if (!currentOk) {
        return res.status(401).json({ success: false, error: 'كلمة المرور الحالية غير صحيحة' });
      }

      const hashed = hashPasswordScrypt(String(new_password).trim());
      await db.query(`
        INSERT INTO public.developer_system_config (config_key, config_value, updated_at)
        VALUES ('auth_credentials', $1::jsonb, NOW())
        ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()
      `, [JSON.stringify({ username: devUser, password_hash: hashed, updated_at: new Date().toISOString() })]);

      res.json({ success: true, message: 'تم تحديث كلمة مرور المطور وتشفيرها بنجاح (scrypt)' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/me', requireDeveloper, (req, res) => {
    res.json({ success: true, developer: req.developer });
  });

  // ── [B] إدارة الشركات والاشتراكات ──────────────────────────────────────────
  // جلب كافة الشركات مع إحصائيات اشتراكاتها وعدّاد الخصم
  app.get('/api/developer/companies', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT c.*,
               COALESCE((SELECT COUNT(*) FROM jsonb_array_elements(s.value_data->'employees')), 0) as employees_count,
               COALESCE((SELECT COUNT(*) FROM jsonb_array_elements(s.value_data->'branches')), 0) as branches_count
        FROM public.system_companies c
        LEFT JOIN public.app_settings s ON s.key_name = c.storage_key
        ORDER BY c.created_at DESC
      `);

      const now = Date.now();
      const companies = result.rows.map(comp => {
        const isFree = comp.plan_id === 'free';
        const endTs = comp.subscription_end ? new Date(comp.subscription_end).getTime() : null;
        const diffDays = endTs ? Math.ceil((endTs - now) / (1000 * 60 * 60 * 24)) : (isFree ? 99999 : 0);
        return {
          ...comp,
          days_left: isFree ? 99999 : diffDays,
          is_expiring_soon: !isFree && diffDays <= 7 && diffDays > 0,
          is_in_grace: !isFree && diffDays <= 0 && Math.abs(diffDays) <= (comp.grace_period_days || 5),
          is_expired: !isFree && diffDays < -(comp.grace_period_days || 5)
        };
      });

      res.json({ success: true, companies });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إضافة شركة جديدة يدوياً من لوحة المطور (مع معالج التهيئة الذكي Zero-Friction Wizard)
  app.post('/api/developer/companies', requireDeveloper, async (req, res) => {
    try {
      const {
        company_name,
        company_code,
        phone = '',
        email = '',
        owner_name = 'المالك',
        owner_username,
        owner_password,
        plan_id = 'pro',
        enabled_modules = [],
        subscription_months = 1,
        grace_period_days = 5,
        discount_code = '',
        commercial_reg = '',
        tax_number = '',
        legal_rep_title = 'المدير العام والممثل القانوني',
        address = '',
        initial_branches = [],
        send_welcome_whatsapp = false
      } = req.body || {};

      if (!company_name || !owner_username || !owner_password) {
        return res.status(400).json({ success: false, error: 'اسم الشركة واسم مستخدم المالك وكلمة المرور حقول مطلوبة' });
      }

      const cleanUser = String(owner_username).trim().toLowerCase();
      const existingUser = await db.query('SELECT id FROM public.system_companies WHERE owner_username = $1 LIMIT 1', [cleanUser]);
      if (existingUser.rows.length > 0) {
        return res.status(409).json({ success: false, error: 'اسم مستخدم المالك مسجل لشركة أخرى مسبقاً' });
      }

      const cleanCode = (company_code ? String(company_code).trim() : 'COMP-' + Math.floor(1000 + Math.random() * 9000)).toUpperCase();
      const compId = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const storageKey = buildTenantStorageKey(cleanCode, compId);
      const dbSchema = storageKey;
      const cleanSubdomain = buildSubdomainSlug(cleanCode, compId);
      const pairingShortCode = `${cleanSubdomain.slice(0, 4).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      const parsedGrace = parseInt(grace_period_days, 10);
      const graceDays = Number.isNaN(parsedGrace) ? 5 : Math.max(0, parsedGrace);
      const subMonths = Math.max(1, parseInt(subscription_months, 10) || 1);

      let appliedDiscount = null;
      let linkedAffiliate = null;
      if (discount_code && String(discount_code).trim()) {
        const cleanDiscCode = String(discount_code).trim().toUpperCase();
        const discRes = await db.query('SELECT * FROM public.system_discount_codes WHERE code = $1 LIMIT 1', [cleanDiscCode]);
        if (discRes.rows.length > 0) {
          const candidateDisc = discRes.rows[0];
          const elig = isDiscountEligibleForCompany(candidateDisc, compId);
          if (!elig.valid) {
            return res.status(400).json({ success: false, error: elig.reason });
          }
          appliedDiscount = candidateDisc;
          await db.query('UPDATE public.system_discount_codes SET used_count = used_count + 1 WHERE id = $1', [appliedDiscount.id]);
        }
        const affRes = await db.query("SELECT * FROM public.system_affiliates WHERE UPPER(promo_code) = $1 AND status = 'active' LIMIT 1", [cleanDiscCode]);
        if (affRes.rows.length > 0) {
          linkedAffiliate = affRes.rows[0];
        }
      }

      const planRes = await db.query('SELECT * FROM public.system_plans WHERE id = $1 LIMIT 1', [plan_id]);
      const planRow = planRes.rows[0] || null;
      const modulesCatalogRes = await db.query('SELECT * FROM public.system_modules_catalog');

      const activeModulesList = Array.isArray(enabled_modules) && enabled_modules.length > 0
        ? enabled_modules
        : (Array.isArray(planRow?.included_modules) && planRow.included_modules.length > 0 ? planRow.included_modules : DEFAULT_ENABLED_MODULES);

      const quote = calculateAuthoritativeQuote({
        planId: plan_id,
        planRow,
        durationMonths: subMonths,
        discount: appliedDiscount,
        modulesCatalog: modulesCatalogRes.rows,
        selectedModuleIds: activeModulesList
      });

      const subEnd = new Date();
      if (plan_id === 'free') {
        subEnd.setFullYear(subEnd.getFullYear() + 100);
      } else {
        subEnd.setMonth(subEnd.getMonth() + subMonths);
      }

      const durationMonths = appliedDiscount ? (parseInt(appliedDiscount.duration_months, 10) || 0) : 0;
      const remainingMonths = Math.max(0, durationMonths - 1);

      await db.query(`
        INSERT INTO public.system_companies (
            id, company_name, company_code, phone, email, owner_name, owner_username, owner_password_hash,
            status, plan_id, enabled_modules, subscription_start, subscription_end, grace_period_days,
            storage_key, db_schema, subdomain, pairing_short_code, affiliate_id,
            applied_discount_code, discount_type, discount_value,
            discount_duration_months, discount_months_remaining, discount_start_date, discount_end_date,
            commercial_reg, tax_number, legal_rep_title, address
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9, $10::jsonb, NOW(), $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, NOW(), $23, $24, $25, $26, $27)
      `, [
        compId, company_name.trim(), cleanCode, phone || '', email || '', owner_name || 'المالك', cleanUser, String(owner_password).trim(),
        plan_id, JSON.stringify(activeModulesList), subEnd.toISOString(), graceDays, storageKey, dbSchema,
        cleanSubdomain, pairingShortCode, linkedAffiliate ? linkedAffiliate.id : null,
        appliedDiscount ? appliedDiscount.code : null, appliedDiscount ? appliedDiscount.discount_type : null, appliedDiscount ? appliedDiscount.discount_value : 0,
        durationMonths, remainingMonths, appliedDiscount ? subEnd.toISOString() : null,
        commercial_reg || null, tax_number || null, legal_rep_title || null, address || null
      ]);

      const provisionedBranches = Array.isArray(initial_branches) && initial_branches.length > 0
        ? initial_branches.filter(b => b && b.name).map((b, idx) => ({
            id: b.id || `br_${Date.now()}_${idx}`,
            name: String(b.name).trim(),
            code: String(b.code || `BR${idx + 1}`).trim().toUpperCase(),
            phone: b.phone || '',
            address: b.address || '',
            isMain: idx === 0
          }))
        : [{ id: `br_${Date.now()}`, name: 'المركز الرئيسي', code: 'HQ', isMain: true }];

      const initialCompanyState = buildInitialTenantState({
        companyName: company_name.trim(),
        companyCode: cleanCode,
        companyId: compId,
        ownerUsername: cleanUser,
        ownerPassword: String(owner_password).trim(),
        planId: plan_id,
        enabledModules: activeModulesList,
        branches: provisionedBranches
      });

      await saveSettingsToStorage(storageKey, initialCompanyState, 'saas-provisioner');

      let createdInvoiceNum = null;
      if (!quote.isFree && quote.netAmount >= 0) {
        createdInvoiceNum = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
        await db.query(`
          INSERT INTO public.system_invoices (id, company_id, invoice_number, amount, discount_amount, net_amount, discount_code, status, period_months, payment_method, notes)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 'approved', $8, 'manual', $9)
        `, [
          `inv_${Date.now()}`, compId, createdInvoiceNum, quote.grossAmount, quote.discountAmount, quote.netAmount,
          appliedDiscount ? appliedDiscount.code : null, quote.periodMonths,
          `فاتورة تأسيس اشتراك (${planRow?.name_ar || plan_id}) لمدة ${quote.periodMonths} شهر`
        ]);

        if (linkedAffiliate && quote.netAmount > 0) {
          const commissionAmt = calculateAffiliateCommission({
            netAmount: quote.netAmount,
            commissionPercent: linkedAffiliate.commission_percent
          });
          if (commissionAmt > 0) {
            await db.query(`
              UPDATE public.system_affiliates
              SET total_earned = total_earned + $1,
                  balance = balance + $1
              WHERE id = $2
            `, [commissionAmt, linkedAffiliate.id]);
          }
        }
      }

      if (send_welcome_whatsapp && phone) {
        sendCompanySubscriptionWhatsApp(compId).catch(() => {});
      }

      res.json({
        success: true,
        message: 'تم إنشاء الشركة وتجهيز جداولها وبيئتها المعزولة بنجاح',
        companyId: compId,
        storageKey,
        companyCode: cleanCode,
        subdomain: cleanSubdomain,
        pairingShortCode,
        invoiceNumber: createdInvoiceNum,
        netAmount: quote.netAmount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث تفاصيل وصلاحيات شاشات الشركة وبيانات دخول المالك بالكامل
  app.put('/api/developer/companies/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const {
        company_name,
        company_code,
        owner_name,
        owner_username,
        owner_password,
        phone,
        email,
        plan_id,
        enabled_modules,
        subscription_start,
        subscription_end,
        grace_period_days,
        status,
        suspension_reason,
        custom_admin_suspension_msg,
        custom_staff_suspension_msg,
        discount_months_remaining,
        commercial_reg,
        tax_number,
        legal_rep_title,
        address
      } = req.body;

      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      }
      const comp = compRes.rows[0];

      const cleanUser = owner_username ? String(owner_username).trim().toLowerCase() : comp.owner_username;
      const cleanPass = owner_password ? String(owner_password).trim() : comp.owner_password_hash;
      const cleanName = company_name ? String(company_name).trim() : comp.company_name;
      const cleanCode = company_code ? String(company_code).trim().toUpperCase() : comp.company_code;

      const targetPlan = plan_id || comp.plan_id;
      let finalStart = subscription_start ? new Date(subscription_start).toISOString() : comp.subscription_start;
      if (!finalStart) finalStart = new Date().toISOString();

      let finalEnd = null;
      if (targetPlan === 'free') {
        finalEnd = new Date(Date.now() + 3650 * 24 * 60 * 60 * 1000).toISOString();
      } else if (subscription_end) {
        finalEnd = new Date(subscription_end).toISOString();
      } else if (req.body.duration_months && parseInt(req.body.duration_months, 10) > 0) {
        const base = new Date(finalStart);
        base.setMonth(base.getMonth() + parseInt(req.body.duration_months, 10));
        finalEnd = base.toISOString();
      } else {
        finalEnd = comp.subscription_end;
      }

      await db.query(`
        UPDATE public.system_companies
        SET company_name = $1,
            company_code = $2,
            owner_name = COALESCE($3, owner_name),
            owner_username = $4,
            owner_password_hash = $5,
            phone = COALESCE($6, phone),
            email = COALESCE($7, email),
            plan_id = COALESCE($8, plan_id),
            enabled_modules = COALESCE($9::jsonb, enabled_modules),
            subscription_end = $10::timestamptz,
            grace_period_days = COALESCE($11, grace_period_days),
            status = COALESCE($12, status),
            suspension_reason = COALESCE($13, suspension_reason),
            custom_admin_suspension_msg = COALESCE($14, custom_admin_suspension_msg),
            custom_staff_suspension_msg = COALESCE($15, custom_staff_suspension_msg),
            discount_months_remaining = COALESCE($16, discount_months_remaining),
            commercial_reg = COALESCE($17, commercial_reg),
            tax_number = COALESCE($18, tax_number),
            legal_rep_title = COALESCE($19, legal_rep_title),
            address = COALESCE($20, address),
            subscription_start = $21::timestamptz,
            updated_at = NOW()
        WHERE id = $22
      `, [
        cleanName,
        cleanCode,
        owner_name !== undefined ? owner_name : comp.owner_name,
        cleanUser,
        cleanPass,
        phone !== undefined ? phone : comp.phone,
        email !== undefined ? email : comp.email,
        targetPlan,
        enabled_modules ? JSON.stringify(enabled_modules) : null,
        finalEnd,
        grace_period_days !== undefined ? parseInt(grace_period_days, 10) : null,
        status || comp.status,
        suspension_reason !== undefined ? suspension_reason : comp.suspension_reason,
        custom_admin_suspension_msg !== undefined ? custom_admin_suspension_msg : comp.custom_admin_suspension_msg,
        custom_staff_suspension_msg !== undefined ? custom_staff_suspension_msg : comp.custom_staff_suspension_msg,
        discount_months_remaining !== undefined ? parseInt(discount_months_remaining, 10) : null,
        commercial_reg !== undefined ? commercial_reg : comp.commercial_reg,
        tax_number !== undefined ? tax_number : comp.tax_number,
        legal_rep_title !== undefined ? legal_rep_title : comp.legal_rep_title,
        address !== undefined ? address : comp.address,
        finalStart,
        id
      ]);

      // مزامنة البيانات المعزولة مع app_settings (orgSettings)
      try {
        const tenantData = await getSettingsFromStorage(comp.storage_key);
        if (tenantData && typeof tenantData === 'object') {
          if (!tenantData.orgSettings) tenantData.orgSettings = {};
          if (cleanName) tenantData.orgSettings.orgName = cleanName;
          if (cleanCode) tenantData.orgSettings.companyCode = cleanCode;
          if (cleanUser) tenantData.orgSettings.ownerUsername = cleanUser;
          if (cleanPass) tenantData.orgSettings.ownerPassword = cleanPass;
          tenantData.orgSettings.planId = targetPlan;
          if (enabled_modules) tenantData.orgSettings.enabledModules = enabled_modules;
          if (!tenantData.orgSettings.subscription) tenantData.orgSettings.subscription = {};
          tenantData.orgSettings.subscription.planId = targetPlan;
          tenantData.orgSettings.subscription.startDate = finalStart;
          tenantData.orgSettings.subscription.endDate = finalEnd;
          tenantData.orgSettings.subscription.status = status || comp.status || 'active';
          await saveSettingsToStorage(comp.storage_key, tenantData, 'developer_company_update');
        }
      } catch (syncErr) {
        console.warn('Tenant data sync warning:', syncErr.message);
      }

      // إشعار الأجهزة المتصلة بتحديث البيانات لحظياً
      io.emit(`tenant:${id}:info_updated`, { company_name: cleanName, status: status || comp.status, plan_id: plan_id || comp.plan_id });

      // إرسال إشعار تفاصيل الاشتراك بالواتساب لأرقام المدير العام إن طُلب ذلك
      if (req.body.send_whatsapp_alert) {
        sendCompanySubscriptionWhatsApp(id).catch(waErr => {
          console.warn('[saas-manager] WhatsApp dispatch warning on edit:', waErr.message);
        });
      }

      res.json({ success: true, message: 'تم تحديث كافة بيانات الشركة والاشتراك والموديولات بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تغيير باقة ونوع اشتراك الشركة بشكل سريع وفوري (Quick Change Company Plan)
  app.put('/api/developer/companies/:id/plan', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const {
        plan_id,
        sync_default_modules = true,
        subscription_start,
        subscription_end,
        duration_months,
        phone,
        send_whatsapp_alert = false
      } = req.body;

      if (!plan_id) {
        return res.status(400).json({ success: false, error: 'معرّف الباقة مطلوب' });
      }

      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      }
      const comp = compRes.rows[0];

      // جلب الموديولات الافتراضية للباقة إن طُلب المزامنة
      let newModules = comp.enabled_modules;
      if (sync_default_modules) {
        const planRes = await db.query('SELECT * FROM public.system_plans WHERE id = $1', [plan_id]);
        if (planRes.rows.length > 0 && planRes.rows[0].included_modules) {
          newModules = planRes.rows[0].included_modules;
        }
      }

      // تحديد تواريخ الاشتراك وعدد الأشهر
      let newStart = subscription_start ? new Date(subscription_start).toISOString() : comp.subscription_start;
      if (!newStart) newStart = new Date().toISOString();

      let newEnd = comp.subscription_end;
      if (plan_id === 'free' || duration_months === 'lifetime') {
        newEnd = new Date(Date.now() + 3650 * 24 * 60 * 60 * 1000).toISOString(); // 10 years (lifetime)
      } else if (subscription_end) {
        newEnd = new Date(subscription_end).toISOString();
      } else if (duration_months && parseInt(duration_months, 10) > 0) {
        const base = new Date(newStart);
        base.setMonth(base.getMonth() + parseInt(duration_months, 10));
        newEnd = base.toISOString();
      } else {
        const base = new Date(newStart);
        base.setFullYear(base.getFullYear() + 1);
        newEnd = base.toISOString();
      }

      const newPhone = phone !== undefined ? String(phone).trim() : comp.phone;

      await db.query(`
        UPDATE public.system_companies
        SET plan_id = $1,
            enabled_modules = $2::jsonb,
            subscription_start = $3::timestamptz,
            subscription_end = $4::timestamptz,
            phone = $5,
            status = 'active',
            updated_at = NOW()
        WHERE id = $6
      `, [
        plan_id,
        JSON.stringify(newModules),
        newStart,
        newEnd,
        newPhone,
        id
      ]);

      // مزامنة التخزين المعزول
      try {
        const tenantData = await getSettingsFromStorage(comp.storage_key);
        if (tenantData && typeof tenantData === 'object') {
          if (!tenantData.orgSettings) tenantData.orgSettings = {};
          tenantData.orgSettings.planId = plan_id;
          if (newModules) tenantData.orgSettings.enabledModules = newModules;
          if (!tenantData.orgSettings.subscription) tenantData.orgSettings.subscription = {};
          tenantData.orgSettings.subscription.planId = plan_id;
          tenantData.orgSettings.subscription.startDate = newStart;
          tenantData.orgSettings.subscription.endDate = newEnd;
          tenantData.orgSettings.subscription.status = 'active';
          if (newPhone) tenantData.orgSettings.generalManagerPhone = newPhone;
          await saveSettingsToStorage(comp.storage_key, tenantData, 'developer_company_plan_update');
        }
      } catch (syncErr) {
        console.warn('Tenant data sync warning (plan change):', syncErr.message);
      }

      io.emit(`tenant:${id}:info_updated`, { plan_id, enabled_modules: newModules, subscription_start: newStart, subscription_end: newEnd });
      io.emit('company_subscription_updated', { company_id: id, plan_id, subscription_start: newStart, subscription_end: newEnd });

      // إرسال إشعار الواتساب التلقائي إن طُلب
      let waResult = null;
      if (send_whatsapp_alert) {
        try {
          waResult = await sendCompanySubscriptionWhatsApp(id);
        } catch (waErr) {
          console.warn('[WhatsApp Alert Error]:', waErr.message);
        }
      }

      res.json({
        success: true,
        message: `تم ترقية وتغيير باقة [${comp.company_name}] إلى باقة [${plan_id}] بنجاح`,
        plan_id,
        enabled_modules: newModules,
        subscription_start: newStart,
        subscription_end: newEnd,
        whatsapp_result: waResult
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال إشعار تفاصيل وباقة الاشتراك عبر واتساب للمدير العام (أرقام متعددة) دون تخريب رقم الشركة المسجل
  app.post('/api/developer/companies/:id/send-subscription-whatsapp', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { custom_message, extra_phone, custom_phone, persist_phone = false } = req.body || {};
      const targetPhone = extra_phone || custom_phone;

      if (targetPhone && persist_phone) {
        await db.query(`
          UPDATE public.system_companies
          SET phone = $1, updated_at = NOW()
          WHERE id = $2
        `, [String(targetPhone).trim(), id]);
      }

      const waRes = await sendCompanySubscriptionWhatsApp(id, custom_message, targetPhone || null);
      res.json(waRes);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حذف مؤسسة / شركة نهائياً مع تنظيف قواعد بياناتها وتخزينها المعزول
  app.delete('/api/developer/companies/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      if (id === 'comp_primary_default') {
        return res.status(403).json({ success: false, error: '⚠️ حماية سيادية: لا يمكن حذف المنظومة الأساسية للفرع الرئيسي!' });
      }

      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة أو تم حذفها بالفعل' });
      }
      const comp = compRes.rows[0];

      // 1. حذف التخزين المعزول من جدول app_settings
      if (comp.storage_key) {
        await db.query('DELETE FROM public.app_settings WHERE key_name = $1', [comp.storage_key]);
      }

      // 2. حذف السجلات المرتبطة بالشركة
      await db.query('DELETE FROM public.system_invoices WHERE company_id = $1', [id]);
      await db.query('DELETE FROM public.system_company_backups WHERE company_id = $1', [id]);
      await db.query('DELETE FROM public.system_error_logs WHERE company_id = $1', [id]);
      await db.query('DELETE FROM public.system_support_tickets WHERE company_id = $1', [id]);

      // 3. حذف الشركة نهائياً من جدول system_companies
      await db.query('DELETE FROM public.system_companies WHERE id = $1', [id]);

      // 4. تدوين الحدث في سجل الرقابة
      await db.query(`
        INSERT INTO public.system_audit_logs (id, actor_username, action_type, details, target_company_id)
        VALUES ($1, 'developer', 'COMPANY_PERMANENTLY_DELETED', $2, $3)
      `, [`audit_${Date.now()}`, `حذف نهائي للشركة (${comp.company_name}) وكافة بياناتها المعزولة`, id]);

      // 5. إشعار الأجهزة والتطبيقات بالسوكيت
      io.emit('tenant:deleted', { companyId: id, storageKey: comp.storage_key });

      res.json({ success: true, message: `✅ تم حذف شركة (${comp.company_name}) وكافة سجلاتها وبياناتها المعزولة نهائياً بنجاح` });
    } catch (err) {
      console.error('[DeleteCompany Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تغيير حالة الشركة (تنشيط، إيقاف، فترة سماح) مع تسجيل سبب الإيقاف
  app.post('/api/developer/companies/:id/status', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { status = 'active', suspension_reason = '', custom_admin_msg = '', custom_staff_msg = '' } = req.body;

      await db.query(`
        UPDATE public.system_companies
        SET status = $1,
            suspension_reason = $2,
            custom_admin_suspension_msg = CASE WHEN $3 <> '' THEN $3 ELSE custom_admin_suspension_msg END,
            custom_staff_suspension_msg = CASE WHEN $4 <> '' THEN $4 ELSE custom_staff_suspension_msg END,
            updated_at = NOW()
        WHERE id = $5
      `, [status, suspension_reason, custom_admin_msg, custom_staff_msg, id]);

      // بث فوري عبر السوكيت لإغلاق وتوجيه شاشات مستخدمي هذه الشركة لحظياً
      io.emit(`tenant:status_changed`, { companyId: id, status, suspension_reason });

      res.json({ success: true, message: `تم تعديل حالة الشركة إلى (${status}) بنجاح` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تجديد اشتراك الشركة لعدد أشهر وتطبيق الخصم التلقائي إن وُجد
  app.post('/api/developer/companies/:id/renew', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { months = 1, amount = 0, payment_method = 'manual', notes = '' } = req.body;

      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      }
      const comp = compRes.rows[0];

      // حساب نهاية الاشتراك الجديدة
      const currentEnd = new Date(comp.subscription_end);
      const baseStart = currentEnd > new Date() ? currentEnd : new Date();
      baseStart.setMonth(baseStart.getMonth() + parseInt(months, 10));

      // حساب الخصم إذا كانت الشركة تتمتع بخصم ممتد متبقي منه أشهر
      let discountAmount = 0;
      let newRemaining = comp.discount_months_remaining || 0;
      let monthSeq = (comp.discount_duration_months || 1) - newRemaining + 1;

      if (newRemaining > 0 && comp.discount_value > 0) {
        discountAmount = calculateDiscountAmount(amount, comp.discount_type, comp.discount_value);
        newRemaining = Math.max(0, newRemaining - 1);
      }

      const netAmount = Math.max(0, amount - discountAmount);

      await db.query(`
        UPDATE public.system_companies
        SET subscription_end = $1,
            status = 'active',
            discount_months_remaining = $2,
            updated_at = NOW()
        WHERE id = $3
      `, [baseStart, newRemaining, id]);

      // تسجيل الفاتورة
      const invNum = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
      await db.query(`
        INSERT INTO public.system_invoices (id, company_id, invoice_number, amount, discount_amount, net_amount, discount_code, discount_month_seq, status, period_months, payment_method, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'approved', $9, $10, $11)
      `, [
        `inv_${Date.now()}`, id, invNum, amount, discountAmount, netAmount,
        comp.applied_discount_code, monthSeq, parseInt(months, 10), payment_method, notes
      ]);

      let commissionCredited = 0;
      if (comp.affiliate_id && netAmount > 0) {
        try {
          const affQ = await db.query("SELECT * FROM public.system_affiliates WHERE id = $1 AND status = 'active' LIMIT 1", [comp.affiliate_id]);
          if (affQ.rows.length > 0) {
            commissionCredited = calculateAffiliateCommission({ netAmount, commissionPercent: affQ.rows[0].commission_percent });
            if (commissionCredited > 0) {
              await db.query(`
                UPDATE public.system_affiliates
                SET total_earned = total_earned + $1,
                    balance = balance + $1
                WHERE id = $2
              `, [commissionCredited, affQ.rows[0].id]);
            }
          }
        } catch { }
      }

      res.json({
        success: true,
        message: 'تم تجديد الاشتراك بنجاح',
        new_subscription_end: baseStart,
        discount_applied: discountAmount,
        discount_months_remaining: newRemaining,
        invoice_number: invNum,
        commission_credited: commissionCredited
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [C1] إدارة نماذج وصيغ العقود القانونية المتعددة (Contract Templates) ───────
  app.get('/api/developer/contract-templates', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_contract_templates ORDER BY is_default DESC, created_at ASC');
      res.json({ success: true, templates: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/contract-templates', requireDeveloper, async (req, res) => {
    try {
      const { title, description = '', contract_type = 'saas_standard', articles = [], is_default = false } = req.body;
      if (!title || !title.trim()) {
        return res.status(400).json({ success: false, error: 'عنوان نموذج العقد مطلوب' });
      }
      const id = `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await db.query(`
        INSERT INTO public.system_contract_templates (id, title, description, contract_type, articles, is_default, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW(), NOW())
      `, [id, title.trim(), description, contract_type, JSON.stringify(articles), !!is_default]);

      res.json({ success: true, message: 'تم حفظ نموذج العقد القانوني بنجاح', template_id: id });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/developer/contract-templates/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { title, description, contract_type, articles, is_default } = req.body;
      await db.query(`
        UPDATE public.system_contract_templates
        SET title = COALESCE($1, title),
            description = COALESCE($2, description),
            contract_type = COALESCE($3, contract_type),
            articles = CASE WHEN $4::jsonb IS NOT NULL THEN $4::jsonb ELSE articles END,
            is_default = COALESCE($5, is_default),
            updated_at = NOW()
        WHERE id = $6
      `, [title, description, contract_type, articles ? JSON.stringify(articles) : null, is_default, id]);

      res.json({ success: true, message: 'تم تحديث نموذج العقد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/contract-templates/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const tplRes = await db.query('SELECT * FROM public.system_contract_templates WHERE id = $1', [id]);
      if (tplRes.rows[0]?.is_default) {
        return res.status(400).json({ success: false, error: 'لا يمكن حذف النماذج القانونية الأساسية للمنظومة' });
      }
      await db.query('DELETE FROM public.system_contract_templates WHERE id = $1', [id]);
      res.json({ success: true, message: 'تم حذف نموذج العقد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [C2] إدارة سجلات العقود والاشتراكات المعتمدة (Contracts & Subscriptions) ──
  app.get('/api/developer/contracts', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_contracts ORDER BY created_at DESC');
      res.json({ success: true, contracts: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/contracts', requireDeveloper, async (req, res) => {
    try {
      const {
        contractNumber,
        contract_number = contractNumber,
        companyId,
        company_id = companyId,
        clientName,
        client_name = clientName,
        clientPhone,
        client_phone = clientPhone,
        commercialRegister,
        commercial_reg = commercialRegister,
        taxNumber,
        tax_number = taxNumber,
        representativeName,
        legal_rep = representativeName,
        representativeTitle,
        legal_rep_title = representativeTitle,
        clientAddress,
        address = clientAddress,
        branchesCount,
        branches_count = branchesCount || 1,
        employeesCount,
        employees_count = employeesCount || 10,
        planType,
        plan_type = planType || 'pro',
        planName,
        plan_name = planName || 'باقة الأعمال والنمو',
        subscriptionModel,
        subscription_model = subscriptionModel || 'annual',
        subscriptionPrice,
        subscription_price = subscriptionPrice || 0,
        setupFee,
        setup_fee = setupFee || 0,
        startDate,
        start_date = startDate || new Date().toISOString().slice(0, 10),
        endDate,
        end_date = endDate || new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString().slice(0, 10),
        gracePeriodDays,
        grace_period_days = gracePeriodDays || 5,
        slaUptime,
        sla_uptime = slaUptime || '99.5%',
        paymentTerms,
        payment_terms = paymentTerms,
        customClauses,
        custom_clauses = customClauses,
        templateId,
        template_id = templateId,
        articles = [],
        status = 'active',
        notes = ''
      } = req.body;

      if (!client_name || !contract_number) {
        return res.status(400).json({ success: false, error: 'اسم العميل ورقم العقد حقول مطلوبة' });
      }

      const id = `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      await db.query(`
        INSERT INTO public.system_contracts (
            id, contract_number, company_id, client_name, client_phone, commercial_reg, tax_number,
            legal_rep, legal_rep_title, address, branches_count, employees_count, plan_type, plan_name,
            subscription_model, subscription_price, setup_fee, start_date, end_date, grace_period_days,
            sla_uptime, payment_terms, custom_clauses, template_id, articles, status, notes, created_at, updated_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25::jsonb, $26, $27, NOW(), NOW()
        )
        ON CONFLICT (contract_number) DO UPDATE
        SET client_name = EXCLUDED.client_name,
            client_phone = EXCLUDED.client_phone,
            commercial_reg = EXCLUDED.commercial_reg,
            tax_number = EXCLUDED.tax_number,
            legal_rep = EXCLUDED.legal_rep,
            legal_rep_title = EXCLUDED.legal_rep_title,
            address = EXCLUDED.address,
            branches_count = EXCLUDED.branches_count,
            employees_count = EXCLUDED.employees_count,
            plan_type = EXCLUDED.plan_type,
            plan_name = EXCLUDED.plan_name,
            subscription_model = EXCLUDED.subscription_model,
            subscription_price = EXCLUDED.subscription_price,
            setup_fee = EXCLUDED.setup_fee,
            start_date = EXCLUDED.start_date,
            end_date = EXCLUDED.end_date,
            grace_period_days = EXCLUDED.grace_period_days,
            sla_uptime = EXCLUDED.sla_uptime,
            payment_terms = EXCLUDED.payment_terms,
            custom_clauses = EXCLUDED.custom_clauses,
            template_id = EXCLUDED.template_id,
            articles = EXCLUDED.articles,
            status = EXCLUDED.status,
            notes = EXCLUDED.notes,
            updated_at = NOW();
      `, [
        id, contract_number, company_id || null, client_name, client_phone || null, commercial_reg || null, tax_number || null,
        legal_rep || null, legal_rep_title || null, address || null, parseInt(branches_count, 10) || 1, parseInt(employees_count, 10) || 10,
        plan_type, plan_name, subscription_model, parseFloat(subscription_price) || 0, parseFloat(setup_fee) || 0,
        start_date, end_date, parseInt(grace_period_days, 10) || 5, sla_uptime, payment_terms || null,
        custom_clauses || null, template_id || null, JSON.stringify(articles), status, notes || null
      ]);

      res.json({ success: true, message: 'تم اعتماد وحفظ العقد بنجاح في قاعدة البيانات السحابية', contract_id: id });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/developer/contracts/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const {
        contractNumber,
        contract_number = contractNumber,
        companyId,
        company_id = companyId,
        clientName,
        client_name = clientName,
        clientPhone,
        client_phone = clientPhone,
        commercialRegister,
        commercial_reg = commercialRegister,
        taxNumber,
        tax_number = taxNumber,
        representativeName,
        legal_rep = representativeName,
        representativeTitle,
        legal_rep_title = representativeTitle,
        clientAddress,
        address = clientAddress,
        branchesCount,
        branches_count = branchesCount,
        employeesCount,
        employees_count = employeesCount,
        planType,
        plan_type = planType,
        planName,
        plan_name = planName,
        subscriptionModel,
        subscription_model = subscriptionModel,
        subscriptionPrice,
        subscription_price = subscriptionPrice,
        setupFee,
        setup_fee = setupFee,
        startDate,
        start_date = startDate,
        endDate,
        end_date = endDate,
        gracePeriodDays,
        grace_period_days = gracePeriodDays,
        slaUptime,
        sla_uptime = slaUptime,
        paymentTerms,
        payment_terms = paymentTerms,
        customClauses,
        custom_clauses = customClauses,
        templateId,
        template_id = templateId,
        articles,
        status,
        notes
      } = req.body;

      await db.query(`
        UPDATE public.system_contracts
        SET contract_number = COALESCE($1, contract_number),
            company_id = COALESCE($2, company_id),
            client_name = COALESCE($3, client_name),
            client_phone = COALESCE($4, client_phone),
            commercial_reg = COALESCE($5, commercial_reg),
            tax_number = COALESCE($6, tax_number),
            legal_rep = COALESCE($7, legal_rep),
            legal_rep_title = COALESCE($8, legal_rep_title),
            address = COALESCE($9, address),
            branches_count = COALESCE($10, branches_count),
            employees_count = COALESCE($11, employees_count),
            plan_type = COALESCE($12, plan_type),
            plan_name = COALESCE($13, plan_name),
            subscription_model = COALESCE($14, subscription_model),
            subscription_price = COALESCE($15, subscription_price),
            setup_fee = COALESCE($16, setup_fee),
            start_date = COALESCE($17::date, start_date),
            end_date = COALESCE($18::date, end_date),
            grace_period_days = COALESCE($19, grace_period_days),
            sla_uptime = COALESCE($20, sla_uptime),
            payment_terms = COALESCE($21, payment_terms),
            custom_clauses = COALESCE($22, custom_clauses),
            template_id = COALESCE($23, template_id),
            articles = CASE WHEN $24::jsonb IS NOT NULL THEN $24::jsonb ELSE articles END,
            status = COALESCE($25, status),
            notes = COALESCE($26, notes),
            updated_at = NOW()
        WHERE id = $27
      `, [
        contract_number, company_id, client_name, client_phone, commercial_reg, tax_number,
        legal_rep, legal_rep_title, address, branches_count ? parseInt(branches_count, 10) : null,
        employees_count ? parseInt(employees_count, 10) : null, plan_type, plan_name, subscription_model,
        subscription_price !== undefined ? parseFloat(subscription_price) : null,
        setup_fee !== undefined ? parseFloat(setup_fee) : null,
        start_date || null, end_date || null, grace_period_days ? parseInt(grace_period_days, 10) : null,
        sla_uptime, payment_terms, custom_clauses, template_id,
        articles ? JSON.stringify(articles) : null, status, notes, id
      ]);

      res.json({ success: true, message: 'تم تحديث بيانات العقد القانوني بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/contracts/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      await db.query('DELETE FROM public.system_contracts WHERE id = $1', [id]);
      res.json({ success: true, message: 'تم حذف العقد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [C] مصنع أكواد الدعوة والخصومات متعددة الشهور ────────────────────────────
  app.get('/api/developer/discounts', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_discount_codes ORDER BY created_at DESC');
      res.json({ success: true, discounts: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/discounts', requireDeveloper, async (req, res) => {
    try {
      const {
        code,
        title,
        discount_type = 'percentage',
        discount_value = 0,
        duration_months = 1,
        max_uses = 100,
        target_company_id = null,
        expires_at = null,
        notes = ''
      } = req.body;

      if (!code || !title || !discount_value) {
        return res.status(400).json({ success: false, error: 'كود الخصم واسم الحملة وقيمة الخصم حقول مطلوبة' });
      }

      const cleanCode = String(code).trim().toUpperCase();
      const discId = `disc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      await db.query(`
        INSERT INTO public.system_discount_codes (id, code, title, discount_type, discount_value, duration_months, max_uses, target_company_id, expires_at, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (code) DO UPDATE
        SET title = EXCLUDED.title,
            discount_type = EXCLUDED.discount_type,
            discount_value = EXCLUDED.discount_value,
            duration_months = EXCLUDED.duration_months,
            max_uses = EXCLUDED.max_uses,
            expires_at = EXCLUDED.expires_at,
            is_active = true
      `, [discId, cleanCode, title, discount_type, parseFloat(discount_value), parseInt(duration_months, 10), parseInt(max_uses, 10), target_company_id || null, expires_at || null, notes]);

      res.json({ success: true, message: 'تم إنشاء وتفعيل كود الخصم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث وتعديل كود الخصم بعد إنشائه
  app.put('/api/developer/discounts/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const {
        code,
        title,
        discount_type,
        discount_value,
        duration_months,
        max_uses,
        expires_at,
        is_active,
        notes
      } = req.body;

      await db.query(`
        UPDATE public.system_discount_codes
        SET code = COALESCE($1, code),
            title = COALESCE($2, title),
            discount_type = COALESCE($3, discount_type),
            discount_value = COALESCE($4, discount_value),
            duration_months = COALESCE($5, duration_months),
            max_uses = COALESCE($6, max_uses),
            expires_at = $7,
            is_active = COALESCE($8, is_active),
            notes = COALESCE($9, notes)
        WHERE id = $10
      `, [
        code ? String(code).trim().toUpperCase() : null,
        title,
        discount_type,
        discount_value !== undefined ? parseFloat(discount_value) : null,
        duration_months !== undefined ? parseInt(duration_months, 10) : null,
        max_uses !== undefined ? parseInt(max_uses, 10) : null,
        expires_at !== undefined ? (expires_at ? new Date(expires_at) : null) : null,
        is_active,
        notes,
        id
      ]);

      res.json({ success: true, message: 'تم تحديث كود الخصم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/discounts/:id', requireDeveloper, async (req, res) => {
    try {
      await db.query('DELETE FROM public.system_discount_codes WHERE id = $1', [req.params.id]);
      res.json({ success: true, message: 'تم حذف كود الخصم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // فحص والتحقق من كود الخصم العام في صفحة التسجيل
  app.post('/api/discounts/validate', async (req, res) => {
    try {
      const { code = '', baseAmount = 0 } = req.body;
      const cleanCode = String(code).trim().toUpperCase();

      const result = await db.query(`
        SELECT * FROM public.system_discount_codes
        WHERE code = $1 AND is_active = true AND (expires_at IS NULL OR expires_at > NOW()) AND used_count < max_uses
        LIMIT 1
      `, [cleanCode]);

      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'كود الخصم غير صحيح، أو منتهي الصلاحية، أو تجاوز الحد الأقصى للاستخدام' });
      }

      const disc = result.rows[0];
      const discountAmount = calculateDiscountAmount(parseFloat(baseAmount) || 0, disc.discount_type, disc.discount_value);
      const netAmount = Math.max(0, (parseFloat(baseAmount) || 0) - discountAmount);

      res.json({
        success: true,
        code: disc.code,
        title: disc.title,
        discount_type: disc.discount_type,
        discount_value: disc.discount_value,
        duration_months: disc.duration_months,
        discount_amount: discountAmount,
        net_amount: netAmount,
        summary_message: disc.duration_months > 1
          ? `🎉 كود سارٍ! خصم ${disc.discount_type === 'percentage' ? `${disc.discount_value}%` : `${disc.discount_value} ج.م`} سارٍ لمدة ${disc.duration_months} أشهر متتالية.`
          : `🎉 كود سارٍ! خصم ${disc.discount_type === 'percentage' ? `${disc.discount_value}%` : `${disc.discount_value} ج.م`} للشهر الأول.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [D] كتالوج الموديولات والأسعار والترابط ──────────────────────────────────
  app.get('/api/developer/modules', async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_modules_catalog ORDER BY is_core DESC, price_monthly DESC');
      res.json({ success: true, modules: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/developer/modules/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { name_ar, price_monthly, required_dependencies, description, icon } = req.body;

      await db.query(`
        UPDATE public.system_modules_catalog
        SET name_ar = COALESCE($1, name_ar),
            price_monthly = CASE WHEN $2::numeric IS NOT NULL THEN $2::numeric ELSE price_monthly END,
            required_dependencies = CASE WHEN $3::jsonb IS NOT NULL THEN $3::jsonb ELSE required_dependencies END,
            description = COALESCE($4, description),
            icon = COALESCE($5, icon)
        WHERE module_id = $6
      `, [
        name_ar,
        price_monthly !== undefined ? parseFloat(price_monthly) || 0 : null,
        required_dependencies !== undefined ? JSON.stringify(required_dependencies) : null,
        description,
        icon,
        id
      ]);

      io.emit('system:modules_updated', { module_id: id });
      res.json({ success: true, message: 'تم تحديث موديول الكتالوج والسعر والترابط بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/plans', async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_plans WHERE is_active = true ORDER BY base_price ASC');
      res.json({ success: true, plans: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [E] نظام الأعطال والصيانة الجزئية وبيئة تجربة المطور (Sandbox) ───────────
  // فحص حالة الصيانة (عام للعملاء والواجهة)
  app.get('/api/system/maintenance-status', async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_maintenance_status WHERE id = $1 LIMIT 1', ['global_config']);
      if (result.rows.length > 0) {
        res.json({ success: true, ...result.rows[0] });
      } else {
        res.json({ success: true, is_global_outage: false, disabled_screens: [] });
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تبديل حالة صيانة شاشة معينة
  app.post('/api/developer/maintenance/toggle-screen', requireDeveloper, async (req, res) => {
    try {
      const { screen_id, disabled = true, message = '' } = req.body;
      if (!screen_id) return res.status(400).json({ success: false, error: 'معرف الشاشة مطلوب' });

      const currentRes = await db.query('SELECT disabled_screens, screen_messages FROM public.system_maintenance_status WHERE id = $1', ['global_config']);
      let disabledScreens = currentRes.rows[0]?.disabled_screens || [];
      let screenMessages = currentRes.rows[0]?.screen_messages || {};

      if (disabled) {
        if (!disabledScreens.includes(screen_id)) disabledScreens.push(screen_id);
        if (message) screenMessages[screen_id] = message;
      } else {
        disabledScreens = disabledScreens.filter(s => s !== screen_id);
        delete screenMessages[screen_id];
      }

      await db.query(`
        UPDATE public.system_maintenance_status
        SET disabled_screens = $1::jsonb,
            screen_messages = $2::jsonb,
            updated_at = NOW()
        WHERE id = 'global_config'
      `, [JSON.stringify(disabledScreens), JSON.stringify(screenMessages)]);

      io.emit('system:maintenance_updated', { disabledScreens, screenMessages });
      res.json({ success: true, disabled_screens: disabledScreens, screen_messages: screenMessages });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تبديل التعطيل العام للنظام
  app.post('/api/developer/maintenance/toggle-global', requireDeveloper, async (req, res) => {
    try {
      const { is_global = true, message = 'المنظومة متوقفة حالياً لإجراء ترقية مجدولة في الخوادم السحابية.' } = req.body;

      await db.query(`
        UPDATE public.system_maintenance_status
        SET is_global_outage = $1,
            global_outage_message = $2,
            updated_at = NOW()
        WHERE id = 'global_config'
      `, [is_global, message]);

      io.emit('system:global_outage', { is_global, message });
      res.json({ success: true, is_global_outage: is_global, global_outage_message: message });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تبديل وضع Sandbox للمطور
  app.post('/api/developer/maintenance/toggle-sandbox', requireDeveloper, async (req, res) => {
    try {
      const { active = true } = req.body;
      await db.query('UPDATE public.system_maintenance_status SET developer_sandbox_active = $1 WHERE id = $2', [active, 'global_config']);
      res.json({ success: true, developer_sandbox_active: active });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [Payment Methods] قنوات ووسائل السداد المعتمدة ───────────────────────
  app.get('/api/system/payment-methods', async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_payment_methods WHERE is_active = true ORDER BY sort_order ASC, created_at ASC');
      res.json({ success: true, payment_methods: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/payment-methods', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_payment_methods ORDER BY sort_order ASC, created_at ASC');
      res.json({ success: true, payment_methods: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/payment-methods', requireDeveloper, async (req, res) => {
    try {
      const { title, type = 'custom', account_identifier, account_name = '', badge_text = '', instructions = '', is_active = true, sort_order = 0 } = req.body;
      if (!title || !account_identifier) {
        return res.status(400).json({ success: false, error: 'اسم القناة ورقم الحساب/المعرف مطلوبان' });
      }
      const pmId = `pm_${Date.now()}`;
      await db.query(`
        INSERT INTO public.system_payment_methods (id, title, type, account_identifier, account_name, badge_text, instructions, is_active, sort_order)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [pmId, title, type, account_identifier, account_name, badge_text, instructions, is_active !== false, parseInt(sort_order, 10) || 0]);

      io.emit('system:payment_methods_updated');
      res.json({ success: true, message: 'تمت إضافة وسيلة السداد بنجاح', id: pmId });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/developer/payment-methods/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { title, type, account_identifier, account_name, badge_text, instructions, is_active, sort_order } = req.body;
      await db.query(`
        UPDATE public.system_payment_methods
        SET title = COALESCE($1, title),
            type = COALESCE($2, type),
            account_identifier = COALESCE($3, account_identifier),
            account_name = COALESCE($4, account_name),
            badge_text = COALESCE($5, badge_text),
            instructions = COALESCE($6, instructions),
            is_active = CASE WHEN $7::boolean IS NOT NULL THEN $7::boolean ELSE is_active END,
            sort_order = CASE WHEN $8::integer IS NOT NULL THEN $8::integer ELSE sort_order END,
            updated_at = NOW()
        WHERE id = $9
      `, [title, type, account_identifier, account_name, badge_text, instructions, is_active, sort_order !== undefined ? parseInt(sort_order, 10) : null, id]);

      io.emit('system:payment_methods_updated');
      res.json({ success: true, message: 'تم تحديث وسيلة السداد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/payment-methods/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      await db.query('DELETE FROM public.system_payment_methods WHERE id = $1', [id]);
      io.emit('system:payment_methods_updated');
      res.json({ success: true, message: 'تم حذف وسيلة السداد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [Invoice Customization] إعدادات وترويسة فاتورة الشراء والسندات ────────────
  app.get('/api/system/invoice-settings', async (req, res) => {
    try {
      let result = await db.query('SELECT * FROM public.system_invoice_settings WHERE id = $1', ['global_invoice_config']);
      if (result.rows.length === 0) {
        await db.query(`
          INSERT INTO public.system_invoice_settings (id, issuer_name, issuer_email, tax_number, footer_notice, free_license_notice)
          VALUES ('global_invoice_config', 'PharmaSystem SaaS Solutions', 'support@pharmasystem.net', '849-291-772', 'تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً ومسجلاً سحابياً.', 'تم اعتماد هذا الاشتراك مجاناً وبشكل دائم ورسمي من إدارة المنظومة (ترخيص معتمد غير خاضع لأي مستحقات مالية).')
          ON CONFLICT (id) DO NOTHING;
        `);
        result = await db.query('SELECT * FROM public.system_invoice_settings WHERE id = $1', ['global_invoice_config']);
      }
      res.json({ success: true, settings: result.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/invoice-settings', requireDeveloper, async (req, res) => {
    try {
      let result = await db.query('SELECT * FROM public.system_invoice_settings WHERE id = $1', ['global_invoice_config']);
      if (result.rows.length === 0) {
        await db.query(`
          INSERT INTO public.system_invoice_settings (id, issuer_name, issuer_email, tax_number, footer_notice, free_license_notice)
          VALUES ('global_invoice_config', 'PharmaSystem SaaS Solutions', 'support@pharmasystem.net', '849-291-772', 'تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً ومسجلاً سحابياً.', 'تم اعتماد هذا الاشتراك مجاناً وبشكل دائم ورسمي من إدارة المنظومة (ترخيص معتمد غير خاضع لأي مستحقات مالية).')
          ON CONFLICT (id) DO NOTHING;
        `);
        result = await db.query('SELECT * FROM public.system_invoice_settings WHERE id = $1', ['global_invoice_config']);
      }
      res.json({ success: true, settings: result.rows[0] || {} });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/developer/invoice-settings', requireDeveloper, async (req, res) => {
    try {
      const {
        issuer_name,
        issuer_email,
        tax_number,
        issuer_phone,
        invoice_title,
        invoice_subtitle,
        service_title,
        service_description,
        footer_notice,
        free_license_notice
      } = req.body;

      await db.query(`
        INSERT INTO public.system_invoice_settings (
          id, issuer_name, issuer_email, tax_number, issuer_phone,
          invoice_title, invoice_subtitle, service_title, service_description,
          footer_notice, free_license_notice, updated_at
        )
        VALUES ('global_invoice_config', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
        ON CONFLICT (id) DO UPDATE SET
          issuer_name = EXCLUDED.issuer_name,
          issuer_email = EXCLUDED.issuer_email,
          tax_number = EXCLUDED.tax_number,
          issuer_phone = EXCLUDED.issuer_phone,
          invoice_title = EXCLUDED.invoice_title,
          invoice_subtitle = EXCLUDED.invoice_subtitle,
          service_title = EXCLUDED.service_title,
          service_description = EXCLUDED.service_description,
          footer_notice = EXCLUDED.footer_notice,
          free_license_notice = EXCLUDED.free_license_notice,
          updated_at = NOW();
      `, [
        issuer_name || 'PharmaSystem SaaS Solutions',
        issuer_email || 'support@pharmasystem.net',
        tax_number || '849-291-772',
        issuer_phone || '',
        invoice_title || 'فاتورة اشتراك سحابية رسمية',
        invoice_subtitle || 'منظومة إدارة الصيدليات والموارد البشرية (SaaS Cloud)',
        service_title || 'اشتراك منظومة إدارة الصيدليات السحابية المتكاملة',
        service_description || 'تشمل الحضور، مسير الرواتب، البصمة الذكية، والتقارير',
        footer_notice || 'تعتبر هذه الفاتورة سنداً إلكترونياً معتمداً ومسجلاً سحابياً.',
        free_license_notice || 'تم اعتماد هذا الاشتراك مجاناً وبشكل دائم ورسمي من إدارة المنظومة (ترخيص معتمد غير خاضع لأي مستحقات مالية).'
      ]);

      io.emit('system:invoice_settings_updated');
      res.json({ success: true, message: 'تم حفظ بيانات وترويسة الفاتورة بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تعديل بيانات فاتورة مسجلة (مع تطهير القيم الرقمية الفارغة لمنع انهيار PostgreSQL NUMERIC)
  app.put('/api/developer/invoices/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { invoice_number, amount, discount_amount, net_amount, discount_code, period_months, payment_method, status, notes } = req.body;
      const cleanAmt = sanitizeNumericParam(amount);
      const cleanDiscAmt = sanitizeNumericParam(discount_amount);
      const cleanNetAmt = sanitizeNumericParam(net_amount);
      const parsedMonths = sanitizeNumericParam(period_months);
      const cleanMonths = parsedMonths !== null ? Math.max(1, Math.round(parsedMonths)) : null;

      await db.query(`
        UPDATE public.system_invoices
        SET invoice_number = COALESCE(NULLIF($1, ''), invoice_number),
            amount = COALESCE($2, amount),
            discount_amount = COALESCE($3, discount_amount),
            net_amount = COALESCE($4, net_amount),
            discount_code = COALESCE($5, discount_code),
            period_months = COALESCE($6, period_months),
            payment_method = COALESCE(NULLIF($7, ''), payment_method),
            status = COALESCE(NULLIF($8, ''), status),
            notes = COALESCE($9, notes)
        WHERE id = $10
      `, [invoice_number || null, cleanAmt, cleanDiscAmt, cleanNetAmt, discount_code !== undefined ? discount_code : null, cleanMonths, payment_method || null, status || null, notes !== undefined ? notes : null, id]);

      res.json({ success: true, message: 'تم تعديل بيانات الفاتورة بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حذف فاتورة مسجلة من قبل المطور وتحديث السجل المالي
  app.delete('/api/developer/invoices/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const invCheck = await db.query('SELECT * FROM public.system_invoices WHERE id = $1', [id]);
      if (invCheck.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الفاتورة غير موجودة' });
      }

      await db.query('DELETE FROM public.system_invoices WHERE id = $1', [id]);
      await db.query('UPDATE public.system_renewal_requests SET invoice_id = NULL WHERE invoice_id = $1', [id]);

      res.json({ success: true, message: 'تم حذف الفاتورة بنجاح وتحديث السجل المالي' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [F] تعميمات المطور للإدارة العليا ───────────────────────────────────────
  app.get('/api/developer/announcements', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_announcements ORDER BY created_at DESC');
      res.json({ success: true, announcements: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/announcements', requireDeveloper, async (req, res) => {
    try {
      const { title, content, target_company_id = 'all', priority = 'normal' } = req.body;
      if (!title || !content) return res.status(400).json({ success: false, error: 'عنوان ومحتوى التعميم مطلوبان' });

      const annId = `ann_${Date.now()}`;
      await db.query(`
        INSERT INTO public.system_announcements (id, title, content, target_company_id, priority)
        VALUES ($1, $2, $3, $4, $5)
      `, [annId, title, content, target_company_id, priority]);

      io.emit('announcement:broadcast', { id: annId, title, content, target_company_id, priority });
      res.json({ success: true, message: 'تم بث التعميم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/announcements/:id', requireDeveloper, async (req, res) => {
    try {
      await db.query('DELETE FROM public.system_announcements WHERE id = $1', [req.params.id]);
      res.json({ success: true, message: 'تم حذف التعميم بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // جلب التعميمات النشطة للإدارة العليا داخل لوحة الشركة
  app.get('/api/company/announcements', async (req, res) => {
    try {
      const companyId = req.headers['x-company-id'] || req.query.company_id || 'all';
      const result = await db.query(`
        SELECT * FROM public.system_announcements
        WHERE is_active = true AND (target_company_id = 'all' OR target_company_id = $1)
        ORDER BY created_at DESC LIMIT 10
      `, [companyId]);
      res.json({ success: true, announcements: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [G] المالية: الإيرادات، المصروفات، وصافي الأرباح (P&L Ledger) ────────────
  app.get('/api/developer/invoices', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT i.*, c.company_name, c.owner_name, c.phone as owner_phone
        FROM public.system_invoices i
        LEFT JOIN public.system_companies c ON c.id = i.company_id
        ORDER BY i.created_at DESC
      `);
      res.json({ success: true, invoices: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/invoices/:id/approve', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      await db.query("UPDATE public.system_invoices SET status = 'approved' WHERE id = $1", [id]);
      res.json({ success: true, message: 'تم اعتماد الفاتورة وتأكيد التحصيل' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/expenses', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_expenses ORDER BY expense_date DESC, created_at DESC');
      res.json({ success: true, expenses: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/expenses', requireDeveloper, async (req, res) => {
    try {
      const { title, category = 'other', amount = 0, expense_date = new Date().toISOString().slice(0, 10), notes = '' } = req.body;
      if (!title || !amount) return res.status(400).json({ success: false, error: 'عنوان وقيمة المصروف حقول مطلوبة' });

      const expId = `exp_${Date.now()}`;
      await db.query(`
        INSERT INTO public.system_expenses (id, title, category, amount, expense_date, notes)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [expId, title, category, parseFloat(amount), expense_date, notes]);

      res.json({ success: true, message: 'تم تسجيل المصروف بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/expenses/:id', requireDeveloper, async (req, res) => {
    try {
      await db.query('DELETE FROM public.system_expenses WHERE id = $1', [req.params.id]);
      res.json({ success: true, message: 'تم حذف المصروف بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ملخص الأرباح والخسائر الشامل (P&L Financial Summary)
  app.get('/api/developer/financial-summary', requireDeveloper, async (req, res) => {
    try {
      const revRes = await db.query("SELECT COALESCE(SUM(net_amount), 0) as total_revenue, COUNT(*) as invoice_count FROM public.system_invoices WHERE status = 'approved'");
      const expRes = await db.query("SELECT COALESCE(SUM(amount), 0) as total_expenses, COUNT(*) as expense_count FROM public.system_expenses");

      const totalRevenue = parseFloat(revRes.rows[0]?.total_revenue || 0);
      const totalExpenses = parseFloat(expRes.rows[0]?.total_expenses || 0);
      const netProfit = totalRevenue - totalExpenses;

      // إحصائيات الشهر الحالي
      const monthRevRes = await db.query("SELECT COALESCE(SUM(net_amount), 0) as month_rev FROM public.system_invoices WHERE status = 'approved' AND created_at >= date_trunc('month', CURRENT_DATE)");
      const monthExpRes = await db.query("SELECT COALESCE(SUM(amount), 0) as month_exp FROM public.system_expenses WHERE expense_date >= date_trunc('month', CURRENT_DATE)");

      const monthRevenue = parseFloat(monthRevRes.rows[0]?.month_rev || 0);
      const monthExpenses = parseFloat(monthExpRes.rows[0]?.month_exp || 0);
      const monthNetProfit = monthRevenue - monthExpenses;

      res.json({
        success: true,
        total_revenue: totalRevenue,
        total_expenses: totalExpenses,
        net_profit: netProfit,
        month_revenue: monthRevenue,
        month_expenses: monthExpenses,
        month_net_profit: monthNetProfit,
        profit_margin: totalRevenue > 0 ? Math.round((netProfit / totalRevenue) * 100) : 0
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [H] مركز الواتساب وبث الرسائل وتنزيل خادم الواتساب المحلي ─────────────────
  app.post('/api/developer/whatsapp/broadcast', requireDeveloper, async (req, res) => {
    try {
      const { message, target = 'all', company_id = null } = req.body;
      if (!message) return res.status(400).json({ success: false, error: 'نص الرسالة مطلوب' });

      let targetPhones = [];
      if (target === 'all') {
        const compRes = await db.query('SELECT phone, owner_name, company_name FROM public.system_companies WHERE phone IS NOT NULL AND phone <> \'\'');
        targetPhones = compRes.rows;
      } else if (company_id) {
        const compRes = await db.query('SELECT phone, owner_name, company_name FROM public.system_companies WHERE id = $1', [company_id]);
        targetPhones = compRes.rows;
      }

      const uniqueTargets = [];
      const seenPhones = new Set();
      for (const comp of targetPhones) {
        const rawPhones = String(comp.phone || '').split(/[,;|\n]+/).map(p => p.trim()).filter(p => p.length >= 8);
        for (const p of rawPhones) {
          if (!seenPhones.has(p)) {
            seenPhones.add(p);
            uniqueTargets.push({ phone: p, companyName: comp.company_name || '' });
          }
        }
      }

      if (uniqueTargets.length === 0) {
        return res.status(400).json({ success: false, error: 'لا توجد أرقام هواتف صالحة ضمن الفئة المختارة' });
      }

      const jobId = `wa_bcast_${Date.now()}`;
      if (uniqueTargets.length <= 1) {
        const one = uniqueTargets[0];
        const sendRes = await sendWhatsAppViaSession('dev_master', one.phone, message, { strictSession: true }).catch(() => null);
        const ok = Boolean(sendRes && (sendRes === true || sendRes.success));
        return res.json({
          success: ok,
          job_id: jobId,
          message: ok
            ? `✅ تم إرسال الرسالة بنجاح عبر واتساب المطور إلى ${one.phone}.`
            : `⚠️ تعذر الإرسال: ${sendRes?.error || 'تأكد من اقتران جلسة dev_master وصحة الرقم.'}`,
          recipients_count: ok ? 1 : 0,
          total_queued: 1
        });
      }

      res.status(202).json({
        success: true,
        queued: true,
        job_id: jobId,
        total_queued: uniqueTargets.length,
        recipients_count: uniqueTargets.length,
        message: `🚀 جاري بث الرسالة عبر واتساب المطور السيادي (dev_master) إلى ${uniqueTargets.length} مستلم في الخلفية...`
      });

      setImmediate(async () => {
        let sentCount = 0;
        let failedCount = 0;
        for (let idx = 0; idx < uniqueTargets.length; idx++) {
          const item = uniqueTargets[idx];
          try {
            const sendRes = await sendWhatsAppViaSession('dev_master', item.phone, message, { strictSession: true });
            if (sendRes && (sendRes === true || sendRes.success)) sentCount++;
            else failedCount++;
          } catch {
            failedCount++;
          }
          emitToDevelopers('whatsapp:broadcast_progress', {
            jobId,
            processed: idx + 1,
            total: uniqueTargets.length,
            sentCount,
            failedCount,
            done: idx + 1 === uniqueTargets.length
          });
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // مسار تنزيل حزمة خادم الواتساب المحلي المستقل
  app.get('/api/developer/whatsapp/download-server', (req, res) => {
    try {
      const filesToInclude = [
        'run_whatsapp_server.bat',
        'WhatsApp-Server-Control.hta',
        'whatsapp-manager.vbs',
        'start-whatsapp-server.bat',
        'start-whatsapp-server.ps1'
      ];

      // إذا كان الملف متاحاً، نقوم بإرساله للتنزيل المباشر
      const mainBatPath = path.join(ROOT_DIR, 'run_whatsapp_server.bat');
      if (fs.existsSync(mainBatPath)) {
        res.download(mainBatPath, 'تشغيل_سيرفر_الواتساب_المحلي.bat');
      } else {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="run_whatsapp.bat"');
        res.send(`@echo off\nchcp 65001 >nul\ntitle WhatsApp Gateway Server\nnode server/whatsapp-server.js\npause`);
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [I] صفحة التسجيل والاشتراك والدفع للشركات الجديدة ────────────────────────
  app.post('/api/auth/register-company', async (req, res) => {
    try {
      const {
        company_name,
        company_code,
        phone,
        email,
        owner_name,
        owner_username,
        owner_password,
        plan_id = 'starter',
        duration_months,
        months,
        enabled_modules = [],
        discount_code = '',
        payment_method = 'instapay',
        transaction_reference = '',
        payment_proof_url = ''
      } = req.body || {};

      if (!company_name || !owner_username || !owner_password || !phone) {
        return res.status(400).json({ success: false, error: 'اسم الشركة واسم المالك ورقم الهاتف وبيانات الدخول حقول مطلوبة' });
      }

      const cleanUser = String(owner_username).trim().toLowerCase();
      const existingUser = await db.query('SELECT id FROM public.system_companies WHERE owner_username = $1 LIMIT 1', [cleanUser]);
      if (existingUser.rows.length > 0) {
        return res.status(409).json({ success: false, error: 'اسم مستخدم المالك هذا مسجل لشركة أخرى مسبقاً، يرجى اختيار اسم مستخدم آخر' });
      }

      const cleanCode = (company_code ? String(company_code).trim() : 'CO-' + Math.floor(1000 + Math.random() * 9000)).toUpperCase();
      const compId = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const storageKey = buildTenantStorageKey(cleanCode, compId);
      const cleanSubdomain = buildSubdomainSlug(cleanCode, compId);
      const pairingShortCode = `${cleanSubdomain.slice(0, 4).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      let appliedDiscount = null;
      let linkedAffiliate = null;
      if (discount_code && String(discount_code).trim()) {
        const cleanDisc = String(discount_code).trim().toUpperCase();
        const discRes = await db.query('SELECT * FROM public.system_discount_codes WHERE code = $1 LIMIT 1', [cleanDisc]);
        if (discRes.rows.length > 0) {
          const elig = isDiscountEligibleForCompany(discRes.rows[0], compId);
          if (elig.valid) {
            appliedDiscount = discRes.rows[0];
            await db.query('UPDATE public.system_discount_codes SET used_count = used_count + 1 WHERE id = $1', [appliedDiscount.id]);
          }
        }
        const affRes = await db.query("SELECT * FROM public.system_affiliates WHERE UPPER(promo_code) = $1 AND status = 'active' LIMIT 1", [cleanDisc]);
        if (affRes.rows.length > 0) linkedAffiliate = affRes.rows[0];
      }

      const planRes = await db.query('SELECT * FROM public.system_plans WHERE id = $1 LIMIT 1', [plan_id]);
      const planRow = planRes.rows[0] || null;
      const modulesCatalogRes = await db.query('SELECT * FROM public.system_modules_catalog');
      const finalModules = Array.isArray(enabled_modules) && enabled_modules.length > 0
        ? enabled_modules
        : (Array.isArray(planRow?.included_modules) && planRow.included_modules.length > 0 ? planRow.included_modules : DEFAULT_ENABLED_MODULES);

      const monthsCount = Math.max(1, parseInt(duration_months ?? months ?? 1, 10) || 1);
      const quote = calculateAuthoritativeQuote({
        planId: plan_id,
        planRow,
        durationMonths: monthsCount,
        discount: appliedDiscount,
        modulesCatalog: modulesCatalogRes.rows,
        selectedModuleIds: finalModules
      });

      const requiresReceiptApproval = quote.netAmount > 0 && Boolean(payment_proof_url);
      const initialCompanyStatus = requiresReceiptApproval ? 'pending_verification' : 'active';
      const subEnd = new Date();
      if (quote.isFree) subEnd.setFullYear(subEnd.getFullYear() + 100);
      else subEnd.setMonth(subEnd.getMonth() + monthsCount);

      const durationMonths = appliedDiscount ? parseInt(appliedDiscount.duration_months, 10) : 0;
      const remainingMonths = Math.max(0, durationMonths - 1);

      await db.query(`
        INSERT INTO public.system_companies (
            id, company_name, company_code, phone, email, owner_name, owner_username, owner_password_hash,
            status, plan_id, enabled_modules, subscription_start, subscription_end, grace_period_days,
            storage_key, db_schema, subdomain, pairing_short_code, affiliate_id,
            applied_discount_code, discount_type, discount_value,
            discount_duration_months, discount_months_remaining, discount_start_date, discount_end_date
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, NOW(), $12, 7, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, NOW(), $23)
      `, [
        compId, company_name.trim(), cleanCode, phone, email || '', owner_name || 'المالك', cleanUser, String(owner_password).trim(),
        initialCompanyStatus, plan_id, JSON.stringify(finalModules), subEnd, storageKey, storageKey,
        cleanSubdomain, pairingShortCode, linkedAffiliate ? linkedAffiliate.id : null,
        appliedDiscount ? appliedDiscount.code : null, appliedDiscount ? appliedDiscount.discount_type : null, appliedDiscount ? appliedDiscount.discount_value : 0,
        durationMonths, remainingMonths, appliedDiscount ? subEnd : null
      ]);

      const initialCompanyState = buildInitialTenantState({
        companyName: company_name.trim(),
        companyCode: cleanCode,
        companyId: compId,
        ownerUsername: cleanUser,
        ownerPassword: String(owner_password).trim(),
        planId: plan_id,
        enabledModules: finalModules
      });

      await saveSettingsToStorage(storageKey, initialCompanyState, 'saas-register');

      const invNum = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
      const invStatus = requiresReceiptApproval ? 'pending' : 'approved';
      await db.query(`
        INSERT INTO public.system_invoices (id, company_id, invoice_number, amount, discount_amount, net_amount, discount_code, status, period_months, payment_method, payment_proof_url)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      `, [
        `inv_${Date.now()}`, compId, invNum, quote.grossAmount, quote.discountAmount, quote.netAmount,
        appliedDiscount ? appliedDiscount.code : null, invStatus, quote.periodMonths, payment_method, payment_proof_url || null
      ]);

      if (requiresReceiptApproval) {
        const regReqId = `renew_reg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await db.query(`
          INSERT INTO public.system_renewal_requests (
            id, company_id, contract_number, company_name, owner_name, owner_phone,
            plan_id, subscription_model, duration_months, amount, payment_method,
            transaction_reference, payment_proof_url, status, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'monthly', $8, $9, $10, $11, $12, 'pending', 'اشتراك تأسيسي بانتظار مراجعة الإيصال')
        `, [
          regReqId, compId, `REG-${cleanCode}`, company_name.trim(), owner_name || cleanUser, phone,
          plan_id, quote.periodMonths, quote.netAmount, payment_method, transaction_reference || '', payment_proof_url
        ]);
        emitToDevelopers('saas:new_renewal_request', { id: regReqId, company_id: compId, company_name: company_name.trim(), amount: quote.netAmount });
      } else if (linkedAffiliate && quote.netAmount > 0) {
        const comm = calculateAffiliateCommission({ netAmount: quote.netAmount, commissionPercent: linkedAffiliate.commission_percent });
        if (comm > 0) {
          await db.query('UPDATE public.system_affiliates SET total_earned = total_earned + $1, balance = balance + $1 WHERE id = $2', [comm, linkedAffiliate.id]);
        }
      }

      const token = generateJwtToken({
        username: cleanUser,
        role: 'owner',
        tenant_id: compId,
        company_id: compId,
        storage_key: storageKey,
        displayName: owner_name || cleanUser
      }, JWT_SECRET);

      res.json({
        success: true,
        message: requiresReceiptApproval
          ? 'تم تسجيل المؤسسة واستلام إيصال السداد بنجاح! جاري المراجعة والتفعيل الفوري.'
          : 'تم تسجيل شركتك بنجاح! مرحباً بك في المنظومة.',
        token,
        company_id: compId,
        company_code: cleanCode,
        storage_key: storageKey,
        status: initialCompanyStatus,
        pending_verification: requiresReceiptApproval,
        net_amount: quote.netAmount,
        discount_applied: quote.discountAmount,
        discount_months_remaining: remainingMonths
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [J] استعلام ومتابعة اشتراك المؤسسة وسجل الفواتير للإدارة العليا (محمي ومقيد بالمستأجر) ─
  app.get('/api/tenant/subscription-details', requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;

      const scopedCompanyId = auth?.tenant_id || auth?.company_id || '';
      if (!isDev && req.query.company_id && scopedCompanyId && String(req.query.company_id) !== String(scopedCompanyId)) {
        return res.status(403).json({ success: false, error: 'غير مصرح لك بعرض اشتراك مؤسسة أخرى' });
      }
      if (!isDev && req.query.storage_key && auth?.storage_key && String(req.query.storage_key) !== String(auth.storage_key)) {
        return res.status(403).json({ success: false, error: 'غير مصرح لك بالوصول لمفتاح تخزين آخر' });
      }

      let companyId = isDev ? (req.query.company_id || scopedCompanyId) : scopedCompanyId;
      let companyCode = isDev ? (req.query.company_code || auth?.company_code) : auth?.company_code;
      let storageKey = isDev ? (req.query.storage_key || auth?.storage_key) : auth?.storage_key;

      let comp = null;
      if (companyId) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1 LIMIT 1', [companyId]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && storageKey) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE storage_key = $1 LIMIT 1', [storageKey]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && companyCode) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE LOWER(company_code) = LOWER($1) LIMIT 1', [String(companyCode).trim()]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && auth?.username) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE owner_username = $1 LIMIT 1', [auth.username.toLowerCase()]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && isDev) {
        const defaultRes = await db.query("SELECT * FROM public.system_companies WHERE id = 'comp_primary_default' LIMIT 1");
        comp = defaultRes.rows[0] || (await db.query('SELECT * FROM public.system_companies ORDER BY created_at ASC LIMIT 1')).rows[0];
      }

      if (!comp) {
        return res.status(404).json({ success: false, error: 'تعذر العثور على بيانات اشتراك الشركة' });
      }

      const modulesRes = await db.query('SELECT * FROM public.system_modules_catalog ORDER BY is_core DESC, price_monthly DESC');
      const plansRes = await db.query('SELECT * FROM public.system_plans WHERE is_active = true');

      const planNames = {
        starter: 'باقة الصيدلية الفردية (Starter)',
        pro: 'باقة السلاسل المتوسطة (Pro Series)',
        enterprise: 'باقة المنظومة المتكاملة (Enterprise ERP)',
        free: 'الاشتراك المجاني الدائم (Free Lifetime)',
        custom: 'باقة مخصصة (Custom Plan)'
      };
      const matchedPlan = plansRes.rows.find(p => p.id === comp.plan_id);
      const effectiveBasePrice = Number(matchedPlan?.base_price || 0) > 0
        ? Number(matchedPlan.base_price)
        : (PLAN_DEFAULT_PRICES[comp.plan_id] ?? 850);

      const plan = matchedPlan
        ? { ...matchedPlan, base_price: effectiveBasePrice }
        : { name_ar: planNames[comp.plan_id] || (comp.plan_id ? comp.plan_id.toUpperCase() : 'Pro Series'), base_price: effectiveBasePrice };

      const invoicesRes = await db.query(`
        SELECT * FROM public.system_invoices
        WHERE company_id = $1
        ORDER BY created_at DESC
      `, [comp.id]);

      const contractRes = await db.query(`
        SELECT * FROM public.system_contracts
        WHERE company_id = $1 AND status = 'active'
        ORDER BY created_at DESC LIMIT 1
      `, [comp.id]);
      const activeContract = contractRes.rows[0] || null;

      // جلب طلب التجديد المعلق إن وجد
      const pendingRenewalRes = await db.query(`
        SELECT * FROM public.system_renewal_requests
        WHERE company_id = $1 AND status = 'pending'
        ORDER BY requested_at DESC LIMIT 1
      `, [comp.id]);
      const pendingRenewal = pendingRenewalRes.rows[0] || null;
      const isFreePlan = comp.plan_id === 'free' || Number(plan.base_price) === 0;

      res.json({
        success: true,
        is_free_plan: isFreePlan,
        contract: activeContract,
        pending_renewal: pendingRenewal,
        company: {
          id: comp.id,
          company_name: comp.company_name,
          company_code: comp.company_code,
          phone: comp.phone,
          email: comp.email,
          owner_name: comp.owner_name,
          owner_username: comp.owner_username,
          plan_id: comp.plan_id,
          plan_name: plan.name_ar,
          base_price: isFreePlan ? 0 : plan.base_price,
          is_free_plan: isFreePlan,
          status: comp.status,
          subscription_start: comp.subscription_start,
          subscription_end: comp.subscription_end,
          grace_period_days: comp.grace_period_days,
          enabled_modules: comp.enabled_modules || [],
          applied_discount_code: comp.applied_discount_code,
          discount_type: comp.discount_type,
          discount_value: comp.discount_value,
          discount_duration_months: comp.discount_duration_months,
          discount_months_remaining: comp.discount_months_remaining,
          discount_start_date: comp.discount_start_date,
          discount_end_date: comp.discount_end_date
        },
        invoices: invoicesRes.rows,
        modules: modulesRes.rows,
        plans: plansRes.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تطبيق كود خصم ترويجي على الشركة (محمي ومقيد بهوية الشركة وبفحص target_company_id)
  app.post('/api/tenant/apply-promo', requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;
      const { code, company_id } = req.body || {};
      if (!code) return res.status(400).json({ success: false, error: 'كود الخصم مطلوب' });

      const targetCompId = isDev ? (company_id || auth?.tenant_id || auth?.company_id || 'comp_primary_default') : (auth?.tenant_id || auth?.company_id);
      if (!targetCompId) {
        return res.status(403).json({ success: false, error: 'تعذر تحديد هوية المؤسسة من الجلسة' });
      }

      const cleanCode = String(code).trim().toUpperCase();
      const discRes = await db.query('SELECT * FROM public.system_discount_codes WHERE code = $1 LIMIT 1', [cleanCode]);
      if (discRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'كود الخصم غير صحيح أو غير موجود' });
      }

      const disc = discRes.rows[0];
      const elig = isDiscountEligibleForCompany(disc, targetCompId);
      if (!elig.valid) {
        return res.status(400).json({ success: false, error: elig.reason });
      }

      const compCheck = await db.query('SELECT applied_discount_code, discount_months_remaining FROM public.system_companies WHERE id = $1 LIMIT 1', [targetCompId]);
      if (compCheck.rows[0]?.applied_discount_code === disc.code && (compCheck.rows[0]?.discount_months_remaining || 0) > 0) {
        return res.status(409).json({ success: false, error: 'كود الخصم مفعل بالفعل لهذه المؤسسة' });
      }

      const affRes = await db.query("SELECT id FROM public.system_affiliates WHERE UPPER(promo_code) = $1 AND status = 'active' LIMIT 1", [cleanCode]);
      const affId = affRes.rows[0]?.id || null;

      await db.query(`
        UPDATE public.system_companies
        SET applied_discount_code = $1,
            discount_type = $2,
            discount_value = $3,
            discount_duration_months = $4,
            discount_months_remaining = $5,
            discount_start_date = NOW(),
            discount_end_date = NOW() + ($6 || ' months')::interval,
            affiliate_id = COALESCE(affiliate_id, $7),
            updated_at = NOW()
        WHERE id = $8
      `, [disc.code, disc.discount_type, disc.discount_value, disc.duration_months, disc.duration_months, `${disc.duration_months}`, affId, targetCompId]);

      await db.query('UPDATE public.system_discount_codes SET used_count = used_count + 1 WHERE id = $1', [disc.id]);

      res.json({
        success: true,
        message: `تم تفعيل كود الخصم (${disc.code}) بنجاح! خصم ${disc.discount_type === 'percentage' ? `${disc.discount_value}%` : `${disc.discount_value} ج.م`} سارٍ لـ ${disc.duration_months} أشهر.`,
        discount: disc
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 📥 تسجيل وتقديم طلب تجديد اشتراك المؤسسة استناداً لبنود العقد القانوني حصراً (Contract-Locked + Auth Enforced)
  app.post(['/api/tenant/subscription/renew', '/api/tenant/renew-request'], requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;
      const {
        payment_method = 'bank_transfer',
        transaction_reference = '',
        payment_proof_url = '',
        receipt_url = '',
        notes = '',
        company_id,
        company_code
      } = req.body || {};

      const effectiveProof = payment_proof_url || receipt_url || '';

      let comp = null;
      const targetId = isDev ? (company_id || auth?.tenant_id || auth?.company_id) : (auth?.tenant_id || auth?.company_id);
      if (targetId) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1 LIMIT 1', [targetId]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && auth?.storage_key) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE storage_key = $1 LIMIT 1', [auth.storage_key]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && isDev && (company_code || req.query.company_code)) {
        const code = String(company_code || req.query.company_code).trim().toUpperCase();
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE UPPER(company_code) = $1 LIMIT 1', [code]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }
      if (!comp && auth?.username && !isDev) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE owner_username = $1 LIMIT 1', [auth.username.toLowerCase()]);
        if (compRes.rows.length > 0) comp = compRes.rows[0];
      }

      if (!comp) {
        return res.status(404).json({ success: false, error: 'تعذر التحقق من هوية الشركة في الجلسة' });
      }

      const contractRes = await db.query(`
        SELECT * FROM public.system_contracts
        WHERE company_id = $1 AND status = 'active'
        ORDER BY created_at DESC LIMIT 1
      `, [comp.id]);
      const contract = contractRes.rows[0];

      const planRes = await db.query('SELECT * FROM public.system_plans WHERE id = $1 LIMIT 1', [comp.plan_id || 'pro']);
      const planRow = planRes.rows[0] || null;

      let durationMonths = 12;
      let subscriptionModel = contract?.subscription_model || 'annual';
      if (subscriptionModel === 'monthly') durationMonths = 1;
      else if (subscriptionModel === 'quarterly') durationMonths = 3;
      else if (subscriptionModel === 'semi_annual') durationMonths = 6;
      else if (subscriptionModel === 'annual') durationMonths = 12;
      else if (subscriptionModel === 'lifetime') durationMonths = 120;

      let renewalAmount = 0;
      if (subscriptionModel === 'lifetime' || comp.plan_id === 'free') {
        renewalAmount = 0;
      } else if (contract?.subscription_price && parseFloat(contract.subscription_price) > 0) {
        renewalAmount = parseFloat(contract.subscription_price);
      } else {
        const quote = calculateAuthoritativeQuote({ planId: comp.plan_id || 'pro', planRow, durationMonths });
        renewalAmount = quote.netAmount;
      }

      const requestId = `renew_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const contractNum = contract?.contract_number || `CNT-2026-${comp.company_code || '001'}`;

      const newReq = await db.query(`
        INSERT INTO public.system_renewal_requests (
          id, company_id, contract_id, contract_number, company_name,
          owner_name, owner_phone, plan_id, subscription_model, duration_months,
          amount, payment_method, transaction_reference, payment_proof_url,
          status, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', $15)
        RETURNING *
      `, [
        requestId,
        comp.id,
        contract?.id || null,
        contractNum,
        comp.company_name,
        comp.owner_name || comp.owner_username || 'المدير العام',
        comp.phone,
        comp.plan_id || 'pro',
        subscriptionModel,
        durationMonths,
        renewalAmount,
        payment_method,
        transaction_reference,
        effectiveProof || null,
        notes || 'طلب تجديد معتمد تعاقدياً عبر بوابة المؤسسة'
      ]);

      const savedRequest = newReq.rows[0];

      emitToDevelopers('renewal_request:created', savedRequest);
      emitToDevelopers('saas:new_renewal_request', savedRequest);

      try {
        const cfg = await getDeveloperConfig();
        const devPhones = Array.from(new Set([
          ...(Array.isArray(cfg?.developer_phones) ? cfg.developer_phones : []),
          cfg?.developer_phone
        ].map(p => String(p || '').trim()).filter(Boolean)));
        if (devPhones.length > 0) {
          const devAlertMsg =
            `🔔 *[طلب تجديد اشتراك وارد من مؤسسة]*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🏢 *المؤسسة:* ${comp.company_name} (${comp.company_code})\n` +
            `👤 *المالك / المدير:* ${comp.owner_name || comp.owner_username}\n` +
            `📞 *الهاتف:* ${comp.phone}\n` +
            `📜 *رقم العقد:* ${contractNum}\n` +
            `📦 *نظام الاشتراك:* ${subscriptionModel} (${durationMonths} شهر)\n` +
            `💰 *المبلغ التعاقدي المطلوب:* ${renewalAmount.toLocaleString()} ج.م\n` +
            `💳 *وسيلة السداد:* ${payment_method}\n` +
            `🔖 *رقم المرجع / الحوالة:* ${transaction_reference || 'قيد الإرفاق'}\n` +
            `⏰ *التاريخ:* ${new Date().toLocaleTimeString('ar-EG')} - ${new Date().toLocaleDateString('ar-EG')}\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `⚡ يرجى الدخول لتبويب طابور التجديدات وOCR في لوحة المطور للاعتماد الفوري.`;

          for (const dPhone of devPhones) {
            sendWhatsAppViaSession('dev_master', dPhone, devAlertMsg, { strictSession: true }).catch(() => { });
          }
        }
      } catch (subErr) {
        console.warn('⚠️ [SaaS Renew Alert Warn]:', subErr.message);
      }

      res.json({
        success: true,
        message: 'تم تسجيل طلب تجديد الاشتراك بنجاح! بانتظار اعتماد المطور وإصدار الفاتورة الرسمية.',
        request: savedRequest,
        invoice_number: `REQ-${requestId.slice(-6).toUpperCase()}`,
        net_amount: renewalAmount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [I] إدارة طلبات تجديد الاشتراكات الواردة من المؤسسات (Renewals Hub) ─────────
  app.get('/api/developer/renewals', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT r.*, c.company_code, c.subdomain, c.subscription_end as current_subscription_end, c.status as company_status
        FROM public.system_renewal_requests r
        LEFT JOIN public.system_companies c ON c.id = r.company_id
        ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.requested_at DESC
      `);

      const pendingCount = result.rows.filter(r => r.status === 'pending').length;
      res.json({ success: true, requests: result.rows, pending_count: pendingCount });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // اعتماد طلب التجديد: تمديد الاشتراك + توليد الفاتورة الرسمية + إرسال واتساب المطور للمدير العام تلقائياً
  app.post('/api/developer/renewals/:id/approve', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const reqRes = await db.query('SELECT * FROM public.system_renewal_requests WHERE id = $1', [id]);
      if (reqRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'طلب التجديد غير موجود' });
      }
      const renewReq = reqRes.rows[0];
      if (renewReq.status === 'approved') {
        return res.status(400).json({ success: false, error: 'تم اعتماد هذا الطلب مسبقاً' });
      }

      // جلب بيانات الشركة
      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [renewReq.company_id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة المعنية غير موجودة' });
      }
      const comp = compRes.rows[0];

      // حساب تاريخ الانتهاء الجديد
      const now = new Date();
      let baseDate = now;
      if (comp.subscription_end) {
        const curEnd = new Date(comp.subscription_end);
        if (curEnd > now) baseDate = curEnd; // إذا كان الاشتراك سارياً، نمدد من تاريخ انتهائه القادم
      }
      const newEnd = new Date(baseDate);
      newEnd.setMonth(newEnd.getMonth() + parseInt(renewReq.duration_months || 12, 10));
      const newEndStr = newEnd.toISOString().slice(0, 10);

      // إنشاء الفاتورة الرسمية المعتمدة المسددة
      const invId = `inv_${Date.now()}`;
      const invNum = `INV-${new Date().getFullYear()}-${comp.company_code || '001'}-${Math.floor(100 + Math.random() * 900)}`;
      const notes = `فاتورة تجديد اشتراك رسمي (${renewReq.subscription_model}) معتمدة بموجب العقد رقم [${renewReq.contract_number || 'رسمي'}] - المرجع: ${renewReq.transaction_reference || 'مسدد'}`;

      await db.query(`
        INSERT INTO public.system_invoices (
          id, company_id, invoice_number, amount, discount_amount, net_amount,
          discount_code, status, period_months, payment_method, notes
        ) VALUES ($1, $2, $3, $4, 0.00, $4, NULL, 'approved', $5, $6, $7)
      `, [
        invId, comp.id, invNum, renewReq.amount,
        renewReq.duration_months, renewReq.payment_method, notes
      ]);

      // تحديث بيانات الشركة وتمديد الاشتراك
      await db.query(`
        UPDATE public.system_companies
        SET subscription_end = $1,
            status = 'active',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
      `, [newEndStr, comp.id]);

      // تحديث التخزين المعزول للشركة (بإصلاح getSettingsFromStorage وتوحيد المفاتيح المعتمدة)
      try {
        const tenantData = await getSettingsFromStorage(comp.storage_key);
        if (tenantData && typeof tenantData === 'object') {
          tenantData.orgSettings = tenantData.orgSettings || {};
          tenantData.orgSettings.planId = comp.plan_id;
          tenantData.orgSettings.subscription = {
            ...(tenantData.orgSettings.subscription || {}),
            planId: comp.plan_id,
            plan_id: comp.plan_id,
            status: 'active',
            startDate: comp.subscription_start || now.toISOString(),
            endDate: newEndStr,
            subscription_end: newEndStr,
            duration_months: renewReq.duration_months,
            updated_at: new Date().toISOString()
          };
          await saveSettingsToStorage(comp.storage_key, tenantData, 'developer_renewal_approve');
        }
      } catch (syncErr) {
        console.warn('Tenant sync warning on renewal approve:', syncErr.message);
      }

      if (comp.affiliate_id && parseFloat(renewReq.amount || 0) > 0) {
        try {
          const affQ = await db.query("SELECT * FROM public.system_affiliates WHERE id = $1 AND status = 'active' LIMIT 1", [comp.affiliate_id]);
          if (affQ.rows.length > 0) {
            const comm = calculateAffiliateCommission({
              netAmount: parseFloat(renewReq.amount),
              commissionPercent: affQ.rows[0].commission_percent
            });
            if (comm > 0) {
              await db.query('UPDATE public.system_affiliates SET total_earned = total_earned + $1, balance = balance + $1 WHERE id = $2', [comm, affQ.rows[0].id]);
            }
          }
        } catch { }
      }

      await db.query(`
        UPDATE public.system_renewal_requests
        SET status = 'approved',
            invoice_id = $1,
            approved_at = CURRENT_TIMESTAMP,
            approved_by = 'developer'
        WHERE id = $2
      `, [invId, id]);

      io.emit(`tenant:${comp.id}:info_updated`, { status: 'active', subscription_end: newEndStr });
      io.emit('company_subscription_updated', { company_id: comp.id, subscription_end: newEndStr, status: 'active' });
      emitToDevelopers('renewal_request:approved', { id, invoice_id: invId, invoice_number: invNum, new_subscription_end: newEndStr });

      // 📲 الإرسال التلقائي الفوري لإشعار الفاتورة والتجديد عبر واتساب المطور السيادي (dev_master) حصراً
      const rawPhones = String(comp.phone || '')
        .split(/[,;|\n]+/)
        .map(p => p.trim())
        .filter(p => p.length >= 8);

      let rootDomain = 'pharmasystem.net';
      try {
        const q = await db.query('SELECT root_domain FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
        if (q.rows[0]?.root_domain) rootDomain = q.rows[0].root_domain;
      } catch (authErr) {
        console.warn('⚠️ [Root Domain Fetch Warn]:', authErr.message); // intentional: default fallback
      }
      const directUrl = comp.subdomain ? `https://${comp.subdomain}.${rootDomain}` : `https://${rootDomain}`;

      const modelNamesAr = {
        monthly: 'اشتراك شهري',
        quarterly: 'اشتراك ربع سنوي (3 أشهر)',
        semi_annual: 'اشتراك نصف سنوي (6 أشهر)',
        annual: 'اشتراك سنوي كامل (12 شهر)',
        lifetime: 'اشتراك دائم'
      };
      const modelAr = modelNamesAr[renewReq.subscription_model] || `${renewReq.duration_months} شهر`;

      const paymentMethodsAr = {
        bank_transfer: 'تحويل بنكي رسمي',
        instapay: 'إنستاباي (InstaPay)',
        vodafone_cash: 'فودافون كاش / محفظة إلكترونية',
        cash: 'نقدي معتمد للمطور'
      };
      const methodAr = paymentMethodsAr[renewReq.payment_method] || renewReq.payment_method;

      const renewDateStr = new Date().toLocaleDateString('ar-EG');
      const endDateAr = new Date(newEndStr).toLocaleDateString('ar-EG');
      const diffDays = Math.ceil((newEnd.getTime() - Date.now()) / (1000 * 60 * 60 * 24));

      const officialRenewMsg =
        `🏥 *منظومة إدارة الصيدليات الموحدة (PharmaSystem) — إشعار سداد وتجديد اشتراك رسمي*
عناية الدكتور/ *${comp.owner_name || comp.owner_username || 'المدير العام'}* — المدير العام لصيدليات *[${comp.company_name}]*.
تحية طيبة وبعد،،

تم بنجاح اعتماد وتأكيد تجديد اشتراك منظومتكم السحابية وإصدار الفاتورة الرسمية المعتمدة:
━━━━━━━━━━━━━━━━━━━━
📄 *رقم الفاتورة الرسمية:* \`${invNum}\`
📜 *رقم العقد القانوني:* \`${renewReq.contract_number || 'معتمد'}\`
📦 *الباقة ونظام الاشتراك:* ${comp.plan_id.toUpperCase()} (${modelAr})
💰 *صافي المبلغ المسدد:* ${parseFloat(renewReq.amount).toLocaleString()} ج.م
💳 *وسيلة السداد:* ${methodAr}
🔖 *رقم المرجع / الحوالة:* ${renewReq.transaction_reference || 'مسدد ومطابق'}
📅 *تاريخ اعتماد التجديد:* ${renewDateStr}
⏳ *تاريخ انتهاء الاشتراك الجديد:* ${endDateAr}
⌛ *المدة المتبقية الجديدة:* ${diffDays} يوم
🔑 *كود المؤسسة للربط:* \`${comp.company_code}\`
🌐 *رابط الدخول المباشر:* ${directUrl}
━━━━━━━━━━━━━━━━━━━━
✨ نشكركم على ثقتكم الغالية، ونتمنى لكم ولطاقم العمل دوام التقدم والازدهار.
👨‍💻 *بوابة مطور المنظومة السيادي — الدعم والخدمات السحابية*`;

      let waSentCount = 0;
      for (const p of rawPhones) {
        try {
          const sentRes = await sendWhatsAppViaSession('dev_master', p, officialRenewMsg, { strictSession: true });
          if (sentRes && (sentRes === true || sentRes.success)) waSentCount++;
        } catch (waErr) {
          console.warn('⚠️ [SaaS Renew WhatsApp Warn]:', waErr.message); // intentional: continue other recipients
        }
      }

      res.json({
        success: true,
        message: `✅ تم اعتماد التجديد بنجاح! تم تمديد الاشتراك حتى (${newEndStr}) وتوليد الفاتورة (${invNum}) وإرسال إشعار الواتساب إلى (${waSentCount}) رقم للمدير العام.`,
        invoice_number: invNum,
        new_subscription_end: newEndStr,
        wa_sent_count: waSentCount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // رفض طلب التجديد
  app.post('/api/developer/renewals/:id/reject', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { rejection_reason = 'لم يتم استلام أو مطابقة التحويل البنكي' } = req.body;
      await db.query(`
        UPDATE public.system_renewal_requests
        SET status = 'rejected',
            rejection_reason = $1,
            approved_at = CURRENT_TIMESTAMP,
            approved_by = 'developer'
        WHERE id = $2
      `, [rejection_reason, id]);

      io.emit('renewal_request:rejected', { id, rejection_reason });
      res.json({ success: true, message: 'تم رفض طلب التجديد وتسجيل السبب بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🤖 فحص وتدقيق إيصال التحويل البنكي بالذكاء الاصطناعي (Gemini Vision OCR)
  app.post('/api/developer/renewals/:id/verify-receipt-ai', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const rowRes = await db.query('SELECT * FROM public.system_renewal_requests WHERE id = $1', [id]);
      if (rowRes.rows.length === 0) return res.status(404).json({ success: false, error: 'طلب التجديد غير موجود' });
      const renewReq = rowRes.rows[0];

      if (!renewReq.payment_proof_url) {
        return res.status(400).json({ success: false, error: 'لا يوجد إيصال مرفق لفحصه' });
      }

      const cfg = await getDeveloperConfig();
      const apiKey = cfg.gemini_api_key || process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(400).json({ success: false, error: 'مفتاح Gemini API غير مهيأ في إعدادات المطور' });
      }

      const promptText = `أنت خبير تدقيق مالي محاسبي. افحص صورة إيصال التحويل البنكي أو إنستاباي هذه واستخرج بدقة JSON فقط بالصيغة:
{
  "extracted_amount": رقم المبلغ المحول,
  "transaction_reference": "رقم العملية أو المرجع",
  "sender_name": "اسم المحول",
  "recipient_name": "اسم المستلم أو الحساب",
  "transfer_date": "تاريخ التحويل",
  "is_valid_receipt": true,
  "confidence_percentage": 95,
  "notes": "ملاحظات التدقيق المحاسبي"
}`;

      const base64Data = renewReq.payment_proof_url.replace(/^data:image\/\w+;base64,/, '');
      const mimeType = renewReq.payment_proof_url.match(/^data:(image\/\w+);base64,/)?.[1] || 'image/jpeg';

      const geminiModel = cfg.gemini_model || 'gemini-2.5-flash';
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${apiKey}`;
      const geminiResp = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: promptText },
              { inline_data: { mime_type: mimeType, data: base64Data } }
            ]
          }],
          generationConfig: { response_mime_type: 'application/json', temperature: 0.1 }
        }),
        signal: AbortSignal.timeout(15000)
      });

      if (!geminiResp.ok) {
        return res.status(500).json({ success: false, error: 'تعذر الاتصال بـ Gemini AI لتدقيق الإيصال' });
      }

      const geminiJson = await geminiResp.json();
      const rawText = geminiJson.candidates?.[0]?.content?.parts?.[0]?.text;
      const parsedOcr = JSON.parse(rawText || '{}');

      const expectedAmount = parseFloat(renewReq.amount);
      const isAmountMatched = Math.abs((parsedOcr.extracted_amount || 0) - expectedAmount) < 1;

      const finalAudit = {
        ...parsedOcr,
        expected_amount: expectedAmount,
        is_amount_matched: isAmountMatched,
        verified_at: new Date().toISOString()
      };

      await db.query('UPDATE public.system_renewal_requests SET ai_ocr_result = $1 WHERE id = $2', [JSON.stringify(finalAudit), id]);
      res.json({ success: true, ocr: finalAudit });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.1] وضع الدخول الشبح ومحاكاة شاشات العميل (Ghost Login / Impersonation) ─
  app.post('/api/developer/impersonate/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      }
      const comp = compRes.rows[0];

      // تسجيل الحدث في سجل الرقابة
      await db.query(`
        INSERT INTO public.system_audit_logs (id, actor_username, action_type, details, target_company_id)
        VALUES ($1, 'developer', 'GHOST_IMPERSONATION_START', $2, $3)
      `, [`audit_${Date.now()}`, `دخول شبح كمالك لشركة: ${comp.company_name} (${comp.company_code})`, comp.id]);

      // إصدار توكن محاكاة خاص
      const token = generateJwtToken({
        username: comp.owner_username,
        role: 'owner',
        is_impersonating: true,
        original_role: 'developer',
        tenant_id: comp.id,
        storage_key: comp.storage_key,
        company_name: comp.company_name,
        company_code: comp.company_code,
        displayName: `محاكاة: ${comp.company_name}`
      }, JWT_SECRET);

      res.json({
        success: true,
        message: `تم تفعيل وضع الدخول الشبح لشركة (${comp.company_name})`,
        token,
        company: {
          id: comp.id,
          name: comp.company_name,
          code: comp.company_code,
          storage_key: comp.storage_key,
          subscription_end: comp.subscription_end,
          status: comp.status
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.2] محرك النسخ الاحتياطي والاستعادة الفردية للشركات (Tenant Snapshots) ───
  app.post('/api/developer/companies/:id/backup', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { name = '' } = req.body;
      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      const comp = compRes.rows[0];

      const tenantData = await getSettingsFromStorage(comp.storage_key);
      if (!tenantData) {
        return res.status(400).json({ success: false, error: 'لا توجد بيانات محفوظة لهذه الشركة حالياً' });
      }

      const snapshotName = name.trim() || `نسخة احتياطية - ${new Date().toLocaleDateString('ar-EG')} ${new Date().toLocaleTimeString('ar-EG')}`;
      const backupId = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const dataStr = JSON.stringify(tenantData);
      const sizeBytes = Buffer.byteLength(dataStr, 'utf8');

      await db.query(`
        INSERT INTO public.system_company_backups (id, company_id, snapshot_name, snapshot_data, size_bytes, created_by)
        VALUES ($1, $2, $3, $4::jsonb, $5, 'developer')
      `, [backupId, comp.id, snapshotName, dataStr, sizeBytes]);

      res.json({
        success: true,
        message: 'تم إنشاء النسخة الاحتياطية بنجاح',
        backup: { id: backupId, snapshot_name: snapshotName, size_bytes: sizeBytes, created_at: new Date() }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/companies/:id/backups', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const result = await db.query(`
        SELECT id, company_id, snapshot_name, size_bytes, created_by, created_at
        FROM public.system_company_backups
        WHERE company_id = $1
        ORDER BY created_at DESC
      `, [id]);
      res.json({ success: true, backups: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/companies/:id/backup/download/:backupId', requireDeveloper, async (req, res) => {
    try {
      const { id, backupId } = req.params;
      const result = await db.query('SELECT snapshot_name, snapshot_data FROM public.system_company_backups WHERE id = $1 AND company_id = $2', [backupId, id]);
      if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'النسخة غير موجودة' });

      const backup = result.rows[0];
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="backup_${id}_${Date.now()}.json"`);
      res.send(JSON.stringify(backup.snapshot_data, null, 2));
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/companies/:id/restore', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { backup_id, custom_json } = req.body;
      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      const comp = compRes.rows[0];

      let targetData = null;
      if (backup_id) {
        const bkRes = await db.query('SELECT snapshot_data FROM public.system_company_backups WHERE id = $1 AND company_id = $2', [backup_id, id]);
        if (bkRes.rows.length === 0) return res.status(404).json({ success: false, error: 'النسخة الاحتياطية المحددة غير موجودة' });
        targetData = bkRes.rows[0].snapshot_data;
      } else if (custom_json) {
        targetData = typeof custom_json === 'string' ? JSON.parse(custom_json) : custom_json;
      }

      if (!targetData || typeof targetData !== 'object') {
        return res.status(400).json({ success: false, error: 'بيانات الاستعادة غير صالحة' });
      }

      // أخذ لقطة أمان تراجعية قبل الاستبدال
      const currentData = await getSettingsFromStorage(comp.storage_key);
      if (currentData) {
        const safetyId = `bk_safety_rollback_${Date.now()}`;
        await db.query(`
          INSERT INTO public.system_company_backups (id, company_id, snapshot_name, snapshot_data, size_bytes, created_by)
          VALUES ($1, $2, $3, $4::jsonb, $5, 'developer_auto_safety')
        `, [safetyId, comp.id, `لقطة أمان تراجعية تلقائية قبل استعادة ${new Date().toLocaleTimeString('ar-EG')}`, JSON.stringify(currentData), Buffer.byteLength(JSON.stringify(currentData), 'utf8')]);
      }

      // استبدال بيانات الشركة
      await saveSettingsToStorage(comp.storage_key, targetData, 'developer_restore');

      // إشعار الأجهزة المتصلة
      io.emit(`tenant:${comp.id}:data_restored`, { timestamp: Date.now() });

      // تسجيل في الرقابة
      await db.query(`
        INSERT INTO public.system_audit_logs (id, actor_username, action_type, details, target_company_id)
        VALUES ($1, 'developer', 'TENANT_DATA_RESTORED', $2, $3)
      `, [`audit_${Date.now()}`, `استعادة بيانات لشركة: ${comp.company_name}`, comp.id]);

      res.json({ success: true, message: 'تمت استعادة بيانات الشركة بنجاح وتحديث كافة الأجهزة المتصلة' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.3] محرك الرصد ومصيدة الأخطاء السيادية مع Google Gemini AI & Developer WhatsApp ───────

  // استخراج وتحديد مسار الملف ورقم السطر من الـ Stack Trace
  function parseStackTraceForSource(errorStack) {
    if (!errorStack || typeof errorStack !== 'string') return null;
    const lines = errorStack.split('\n');
    for (const line of lines) {
      if (line.includes('node_modules') || line.includes('chrome-extension://')) continue;
      const match = line.match(/(?:at\s+.*?\s+\(?|\()?(?:https?:\/\/[^\/]+(?:\/assets\/|\/))?([a-zA-Z0-9_\-\.\/]+?\.(?:jsx?|tsx?|cjs|mjs|vue|html)):(\d+)(?::(\d+))?\)?/);
      if (match) {
        let cleanPath = match[1].replace(/\\/g, '/');
        const lineNum = parseInt(match[2], 10);
        if (cleanPath.startsWith('http://') || cleanPath.startsWith('https://')) {
          try {
            cleanPath = new URL(cleanPath).pathname;
          } catch { }
        }
        return { file: cleanPath, line: lineNum };
      }
    }
    return null;
  }

  // قراءة مقتطف الكود الحقيقي حول السطر المنهار
  function extractSourceCodeSnippet(filePath, targetLine) {
    if (!filePath || !targetLine) return null;
    try {
      const candidates = [
        path.resolve(ROOT_DIR, filePath),
        path.resolve(ROOT_DIR, 'src', filePath),
        path.resolve(ROOT_DIR, filePath.replace(/^.*?src\//, 'src/')),
        path.resolve(ROOT_DIR, filePath.replace(/^.*?server\//, 'server/')),
        path.resolve(process.cwd(), filePath)
      ];
      let resolved = null;
      for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
          resolved = c;
          break;
        }
      }

      if (resolved) {
        const content = fs.readFileSync(resolved, 'utf8');
        const allLines = content.split('\n');
        const start = Math.max(0, targetLine - 8);
        const end = Math.min(allLines.length, targetLine + 8);
        const snippetLines = [];
        for (let i = start; i < end; i++) {
          const lineNo = i + 1;
          const isTarget = lineNo === targetLine;
          snippetLines.push(`${isTarget ? '>> ' : '   '}${String(lineNo).padStart(4, ' ')} | ${allLines[i]}`);
        }
        return {
          snippet: snippetLines.join('\n'),
          resolvedPath: path.relative(ROOT_DIR, resolved).replace(/\\/g, '/')
        };
      }
    } catch (err) {
      console.warn('[Source Snippet Warning]:', err.message);
    }
    return null;
  }

  // حساب البصمة الفريدة للخطأ (Error Fingerprint)
  function computeErrorFingerprint(errorMessage, targetFile, targetLine) {
    const raw = `${String(errorMessage || '').slice(0, 300)}:${targetFile || ''}:${targetLine || ''}`;
    return crypto.createHash('md5').update(raw).digest('hex');
  }

  // جلب إعدادات المطور السيادي (Gemini Key & Developer WhatsApp & Central AI Model)
  async function getDeveloperConfig() {
    try {
      const res = await db.query("SELECT config_value FROM public.developer_system_config WHERE config_key = 'main_config'");
      if (res.rows.length > 0 && res.rows[0].config_value) {
        const val = res.rows[0].config_value;
        const phones = Array.isArray(val.developer_phones)
          ? val.developer_phones
          : (val.developer_phone ? [val.developer_phone] : []);
        return {
          gemini_api_key: process.env.GEMINI_API_KEY || '',
          gemini_model: 'gemini-3.5-flash',
          developer_phone: val.developer_phone || phones[0] || '',
          developer_phones: phones,
          wa_alerts_enabled: true,
          alert_severity: 'critical_only',
          auto_ai_analysis: true,
          ...val
        };
      }
    } catch { }
    return {
      gemini_api_key: process.env.GEMINI_API_KEY || '',
      gemini_model: 'gemini-3.5-flash',
      developer_phone: '',
      developer_phones: [],
      wa_alerts_enabled: true,
      alert_severity: 'critical_only',
      auto_ai_analysis: true
    };
  }

  // حفظ إعدادات المطور السيادي
  async function saveDeveloperConfig(config) {
    await db.query(`
      INSERT INTO public.developer_system_config (config_key, config_value, updated_at)
      VALUES ('main_config', $1::jsonb, CURRENT_TIMESTAMP)
      ON CONFLICT (config_key) DO UPDATE
      SET config_value = EXCLUDED.config_value, updated_at = CURRENT_TIMESTAMP;
    `, [JSON.stringify(config)]);
  }

  // إرسال رسالة واتساب عبر جلسة محددة مع مهلة وحماية
  async function sendWhatsAppViaSession(sessionId = 'dev_master', phone, message, options = {}) {
    if (!phone || !message) return { success: false, error: 'رقم الهاتف ونص الرسالة مطلوبان' };

    // تطهير وتوحيد رقم الهاتف بالصيغة الدولية مع دعم الأرقام المصرية بكافة أطوالها
    let normalized = String(phone).replace(/\D/g, '');
    if (normalized.startsWith('00')) normalized = normalized.replace(/^00+/, '');
    if (normalized.startsWith('01')) {
      normalized = '2' + normalized;
    } else if (normalized.startsWith('1') && (normalized.length === 10 || normalized.length === 11)) {
      normalized = '20' + normalized;
    }
    if (normalized.length < 9) return { success: false, error: 'رقم الهاتف غير صالح' };

    const waUrls = [
      'http://hr-whatsapp-server:3100/send',
      'http://127.0.0.1:3100/send'
    ];

    let lastError = null;
    for (const waUrl of waUrls) {
      try {
        const resp = await fetch(waUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionId || 'dev_master',
            phone: normalized,
            message,
            strictSession: options.strictSession !== false // عزل تام ومنع الارتداد لأي جلسة أخرى
          }),
          signal: AbortSignal.timeout(18000) // مهلة 18 ثانية كافية لمحاكاة الكتابة واستلام ACK من سيرفرات واتساب
        });

        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.success !== false) {
          return { success: true, messageId: data.messageId, sessionId: data.sessionId };
        } else {
          lastError = data.error || `HTTP ${resp.status}`;
        }
      } catch (err) {
        lastError = err.name === 'TimeoutError' ? 'انتهت مهلة استجابة خادم الواتساب (Timeout 18s)' : err.message;
      }
    }
    return { success: false, error: lastError || 'تعذر الاتصال بخادم الواتساب' };
  }

  // دالة إرسال إشعار تفاصيل وباقة اشتراك الشركة عبر واتساب للمدير العام (تدعم أرقام متعددة وتمرير رقم مؤقت بدون استبدال الرقم الأصلي)
  async function sendCompanySubscriptionWhatsApp(companyId, customMsg = null, overridePhone = null) {
    if (!companyId) return { success: false, error: 'معرّف الشركة مطلوب' };
    const compQ = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [companyId]);
    if (compQ.rows.length === 0) return { success: false, error: 'الشركة غير موجودة' };
    const comp = compQ.rows[0];

    // استخراج أرقام الهاتف مع دعم الأرقام المتعددة المفصولة بفواصل أو أسطر
    const phoneSource = overridePhone ? String(overridePhone) : String(comp.phone || '');
    const rawPhones = phoneSource
      .split(/[,;|\n]+/)
      .map(p => p.trim())
      .filter(p => p.length >= 8);

    if (rawPhones.length === 0) {
      return { success: false, error: 'لا يوجد رقم هاتف / واتساب مسجل للمدير العام لهذه المؤسسة' };
    }

    const planNames = {
      free: 'الاشتراك المجاني الدائم (Free Lifetime)',
      starter: 'باقة الصيدلية الفردية (Starter)',
      pro: 'باقة السلاسل المتوسطة (Pro Series)',
      enterprise: 'باقة المنظومة المتكاملة (Enterprise ERP)',
      custom: 'باقة مخصصة (Custom Plan)'
    };
    const planName = planNames[comp.plan_id] || comp.plan_id || 'الاشتراك المعتمد';

    const startDateStr = comp.subscription_start ? new Date(comp.subscription_start).toLocaleDateString('ar-EG') : 'تاريخ الإنشاء';
    const isLifetime = comp.plan_id === 'free' || !comp.subscription_end;
    const endDateStr = isLifetime ? 'دائم مدى الحياة (غير محدد)' : (comp.subscription_end ? new Date(comp.subscription_end).toLocaleDateString('ar-EG') : 'غير محدد');

    const now = Date.now();
    const endMs = comp.subscription_end ? new Date(comp.subscription_end).getTime() : now;
    const diffDays = Math.ceil((endMs - now) / (1000 * 60 * 60 * 24));
    const daysLeftText = isLifetime ? 'دائم مفتوح (مجاني)' : (diffDays > 0 ? `${diffDays} يوم` : (diffDays === 0 ? 'ينتهي اليوم' : `منتهي منذ ${Math.abs(diffDays)} يوم`));

    let rootDomain = 'pharmasystem.net';
    try {
      const q = await db.query('SELECT root_domain FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
      if (q.rows[0]?.root_domain) rootDomain = q.rows[0].root_domain;
    } catch (authErr) {
      console.warn('⚠️ [Root Domain Fetch Warn]:', authErr.message); // intentional: default fallback
    }

    const directUrl = comp.subdomain ? `https://${comp.subdomain}.${rootDomain}` : `https://${rootDomain}`;

    const defaultMsg = `🏥 *منظومة إدارة الصيدليات الموحدة (PharmaSystem) — إشعار اشتراك رسمي*
عناية الدكتور/ *${comp.owner_name || comp.owner_username || 'المدير العام'}* المحترم،
تحية طيبة وبعد،،

نحيط سيادتكم علماً بتحديث وتفاصيل باقة اشتراك صيدليات *[${comp.company_name}]*:
━━━━━━━━━━━━━━━━━━━━
📦 *الباقة المعتمدة:* ${planName}
📅 *تاريخ بدء الاشتراك:* ${startDateStr}
⏳ *تاريخ انتهاء الاشتراك:* ${endDateStr}
⌛ *المدة المتبقية:* ${daysLeftText}
🔑 *كود المؤسسة للربط:* \`${comp.company_code}\`
🌐 *رابط الدخول المباشر:* ${directUrl}
━━━━━━━━━━━━━━━━━━━━
✨ نتمنى لكم ولطاقم العمل دوام التوفيق والنجاح.
📞 للدعم الفني والخدمات السحابية المباشرة مع المطور.`;

    const finalMsg = customMsg || defaultMsg;
    const results = [];

    for (const rawPhone of rawPhones) {
      // إرسال الإشعار حصرياً عبر جلسة واتساب المطور السيادي (dev_master)
      // حظر تام لأي اعتماد أو ارتداد على واتساب إدارة الصيدليات (hr_main)
      const res = await sendWhatsAppViaSession('dev_master', rawPhone, finalMsg, { strictSession: true });
      const isSent = Boolean(res && (res === true || res.success));
      results.push({ phone: rawPhone, sent: isSent, error: res?.error || null });
    }

    const anySent = results.some(r => r.sent);
    const sentCount = results.filter(r => r.sent).length;
    return {
      success: anySent,
      sentCount,
      totalCount: rawPhones.length,
      results,
      message: anySent
        ? `✅ تم إرسال إشعار الواتساب بنجاح عبر قناة المطور (dev_master) إلى (${sentCount} من أصل ${rawPhones.length} رقم)`
        : `⚠️ تعذر إرسال الإشعار: جلسة واتساب المطور (dev_master) غير متصلة أو حدث خطأ أثناء الإرسال (${results[0]?.error || 'يرجى مسح رمز QR لواتساب المطور من لوحة التحكم'}). تم حظر الاعتماد على واتساب الإدارة نهائياً.`,
      sampleMsg: finalMsg
    };
  }

  // استدعاء وكيل Google Gemini AI الذكي للتشخيص البرمجي
  async function diagnoseErrorWithGemini(errorData, sourceSnippet, apiKey) {
    const key = apiKey || process.env.GEMINI_API_KEY;
    if (!key) {
      return {
        severity: 'HIGH',
        title_ar: 'خطأ استثنائي في النظام',
        root_cause_ar: 'لم يتم ضبط مفتاح Google Gemini API لتشخيص الخطأ آلياً. يرجى إدخال المفتاح في إعدادات المطور.',
        target_file: errorData.target_file || errorData.screen_name,
        target_line: errorData.target_line,
        fix_snippet: null,
        prevention_tip: 'قم بضبط مفتاح Gemini API لتفعيل التشخيص الذكي التلقائي.'
      };
    }

    const promptText = `أنت مهندس برمجيات استشاري أول (Principal Full-Stack Architect & Autonomous Code Doctor) لنظام إدارة الصيدليات والموارد البشرية (React 18 + Node.js + PostgreSQL).
حدث خطأ برمجي في النظام، والمطلوب منك تحليله بدقة متناهية وإعطاء السبب الجذري وكود الترقيع البرمجي (Drop-in fix).

بيانات الخطأ:
- رسالة الخطأ: ${errorData.error_message}
- المسار / الشاشة: ${errorData.screen_name || 'عام'}
- المؤسسة المتأثرة: ${errorData.company_code || 'عام'}
- الملف المتأثر: ${errorData.target_file || 'غير محدد'}
- السطر المتأثر: ${errorData.target_line || 'غير محدد'}
- الـ Stack Trace:
${errorData.error_stack || 'لا يوجد stack trace'}

${sourceSnippet ? `كود المصدر حول السطر المنهار (Source Code Snippet):\n${sourceSnippet}` : ''}

قم بالرد حصراً بصيغة JSON مهيكلة ومطابقة تماماً لهذا المخطط (بدون markdown code fences إضافية):
{
  "severity": "CRITICAL",
  "title_ar": "عنوان موجز ومباشر للخطأ بالعربية",
  "root_cause_ar": "شرح هندسي دقيق لجذر المشكلة ولماذا حدثت في الكود باللغة العربية",
  "target_file": "${errorData.target_file || 'اسم الملف'}",
  "target_line": ${errorData.target_line || 0},
  "fix_snippet": "// الكود البرمجي المقترح للتصحيح والترقيع",
  "prevention_tip": "نصيحة معمارية لمنع تكرار هذا الخطأ مستقبلاً باللغة العربية"
}
`;

    const candidateModels = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
    let lastError = null;

    for (const model of candidateModels) {
      try {
        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: promptText }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.1
            }
          }),
          signal: AbortSignal.timeout(22000)
        });

        if (!resp.ok) {
          const errText = await resp.text();
          if (resp.status === 404) {
            lastError = new Error(`Model ${model} not available: ${errText.slice(0, 100)}`);
            continue;
          }
          throw new Error(`Gemini API HTTP ${resp.status}: ${errText.slice(0, 150)}`);
        }

        const json = await resp.json();
        const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) throw new Error('استجابة فارغة من Gemini');

        const parsed = JSON.parse(rawText);
        return {
          severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(parsed.severity) ? parsed.severity : 'HIGH',
          title_ar: parsed.title_ar || 'خطأ برمجي',
          root_cause_ar: parsed.root_cause_ar || 'تم رصد الخطأ بواسطة Gemini AI',
          target_file: parsed.target_file || errorData.target_file,
          target_line: parsed.target_line || errorData.target_line,
          fix_snippet: parsed.fix_snippet || null,
          prevention_tip: parsed.prevention_tip || 'مراجعة معايير الكود والحماية من null values'
        };
      } catch (err) {
        lastError = err;
      }
    }

    console.warn('[Gemini AI Diagnosis Error]:', lastError?.message);
    return {
      severity: 'HIGH',
      title_ar: 'تعذر اكتمال تشخيص Gemini AI',
      root_cause_ar: `حدث خطأ أثناء التواصل مع Google Gemini: ${lastError?.message || 'تعذر الوصول للنماذج'}`,
      target_file: errorData.target_file,
      target_line: errorData.target_line,
      fix_snippet: null,
      prevention_tip: 'تأكد من صحة مفتاح Gemini API واتصال السيرفر بالإنترنت.'
    };
  }

  // محدد معدل التنبيهات على واتساب المطور (Anti-Spam Debounce)
  const developerAlertDebounceMap = new Map();

  async function dispatchDeveloperWhatsAppAlert(errorRecord, aiAnalysis, config) {
    const devPhones = Array.from(new Set([
      ...(Array.isArray(config?.developer_phones) ? config.developer_phones : []),
      config?.developer_phone
    ].map(p => String(p || '').trim()).filter(Boolean)));
    if (!config?.wa_alerts_enabled || devPhones.length === 0) return false;

    const severity = aiAnalysis?.severity || errorRecord?.severity || 'HIGH';
    if (config.alert_severity === 'critical_only' && severity !== 'CRITICAL') {
      return false;
    }

    const fp = errorRecord.error_fingerprint || errorRecord.id;
    const lastSent = developerAlertDebounceMap.get(fp) || 0;
    const now = Date.now();
    // نافذة صمت 15 دقيقة للأخطاء المتطابقة منعاً للإزعاج
    if (now - lastSent < 15 * 60 * 1000) {
      console.log(`[Developer WA Alert] Debounced identical error: ${fp}`);
      return false;
    }
    developerAlertDebounceMap.set(fp, now);

    const hostUrl = (process.env.VITE_APP_URL || process.env.PUBLIC_APP_URL || 'https://pharmasystem.net').replace(/\/+$/, '');
    const errLink = `${hostUrl}/developer?tab=telemetry&err=${encodeURIComponent(errorRecord.id)}`;

    const isCritical = severity === 'CRITICAL';
    const alertMsg =
      `🚨 *[تنبيه الحارس السيادي الذكي - Google Gemini AI]*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `💥 *مستوى الخطورة:* ${isCritical ? '🔴 حرج عاجل (CRITICAL Crash)' : '🟠 خطأ برمجي (HIGH)'}\n` +
      `🏢 *المؤسسة:* ${errorRecord.company_code || 'عام'}\n` +
      `🏷️ *الإصدار:* ${errorRecord.release_version || process.env.npm_package_version || '1.2.69'}\n` +
      `📍 *الشاشة / الملف:* ${errorRecord.target_file ? `${errorRecord.target_file}:${errorRecord.target_line || ''}` : (errorRecord.screen_name || 'عام')}\n` +
      `🛑 *نص الخطأ:* \`${String(errorRecord.error_message).slice(0, 160)}\`\n\n` +
      (aiAnalysis?.root_cause_ar ? `🤖 *تشخيص Gemini AI:* \n${aiAnalysis.root_cause_ar}\n\n` : '') +
      (aiAnalysis?.fix_snippet ? `🛠️ *كود الترقيع المقترح:* \n\`\`\`${String(aiAnalysis.fix_snippet).slice(0, 220)}\`\`\`\n\n` : '') +
      `📊 *عداد التكرار:* تكرر ${errorRecord.occurrence_count || 1} مرة\n` +
      `🔗 *رابط الفحص في بوابة المطور:* \n${errLink}\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `👨‍💻 *بوابة مطور النظام السيادي - Gemini AI Agent*`;

    let anySent = false;
    for (const phone of devPhones) {
      const alertRes = await sendWhatsAppViaSession('dev_master', phone, alertMsg, { strictSession: true }).catch(() => null);
      if (alertRes && (alertRes === true || alertRes.success)) anySent = true;
    }
    return anySent;
  }

  // تسجيل خطأ جديد من المتصفح أو الباك إند
  app.post('/api/telemetry/report-error', async (req, res) => {
    try {
      const {
        error_message = '',
        error_stack = '',
        screen_name = '',
        company_id = '',
        company_code = '',
        user_role = '',
        release_version = '',
        user_agent = req.headers['user-agent'] || ''
      } = req.body;

      if (!error_message) return res.status(400).json({ success: false });

      // تجاهل أخطاء انقطاع الاتصال الطبيعية ومهلة الإنترنت لتفادي تلويث سجل مصيدة الأخطاء البرمجية
      const isTransientNetwork = /Failed to fetch|NetworkError|AbortError|انتهت مهلة الاتصال بالخادم|تعذر الاتصال بالخادم|Load failed|The user aborted|net::ERR_|Network request failed|HTTP 50[234]|Bad Gateway|Gateway Timeout|Service Unavailable/i.test(error_message);
      if (isTransientNetwork) {
        return res.json({ success: true, ignored: true, reason: 'transient_network_offline' });
      }

      // تجاهل أخطاء الـ ServiceWorker البيئية لشهادات الـ IP المجرد وزواحف البحث وتجاوز الكوتة المعالج ذاتياً
      const isEnvironmentalNoise = /Failed to (register|update) a ServiceWorker|An SSL certificate error occurred|An unknown error occurred when fetching the script|^Rejected$|quota exceeded|QuotaExceededError/i.test(error_message) ||
        /bot|google|crawl|spider|slurp|read-aloud/i.test(user_agent);
      if (isEnvironmentalNoise) {
        return res.json({ success: true, ignored: true, reason: 'environmental_noise_filtered' });
      }

      // استخراج الملف والسطر المسبب ومقتطف الكود
      const srcInfo = parseStackTraceForSource(error_stack);
      const target_file = srcInfo?.file || null;
      const target_line = srcInfo?.line || null;
      const codeInfo = extractSourceCodeSnippet(target_file, target_line);
      const code_snippet = codeInfo?.snippet || null;
      const error_fingerprint = computeErrorFingerprint(error_message, target_file, target_line);

      // فحص إذا كان هناك خطأ مفتوح مطابق مسجل حديثاً (خلال آخر 24 ساعة)
      const existing = await db.query(`
        SELECT id, occurrence_count, ai_analysis, severity, status
        FROM public.system_error_logs
        WHERE error_fingerprint = $1 AND status = 'open' AND created_at > (CURRENT_TIMESTAMP - INTERVAL '24 hours')
        ORDER BY created_at DESC LIMIT 1
      `, [error_fingerprint]);

      let recordId = '';
      let isNew = false;
      let finalRecord = null;

      if (existing.rows.length > 0) {
        recordId = existing.rows[0].id;
        const updated = await db.query(`
          UPDATE public.system_error_logs
          SET occurrence_count = occurrence_count + 1,
              created_at = CURRENT_TIMESTAMP
          WHERE id = $1
          RETURNING *
        `, [recordId]);
        finalRecord = updated.rows[0];
      } else {
        isNew = true;
        recordId = `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const inserted = await db.query(`
          INSERT INTO public.system_error_logs (
            id, company_id, company_code, error_message, error_stack, screen_name, user_role, user_agent,
            target_file, target_line, code_snippet, error_fingerprint, occurrence_count, severity, status, release_version
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, 'HIGH', 'open', $13)
          RETURNING *
        `, [
          recordId, company_id || null, company_code || null,
          String(error_message).slice(0, 1000), String(error_stack).slice(0, 4000),
          screen_name || '', user_role || '', user_agent,
          target_file, target_line, code_snippet, error_fingerprint, release_version || process.env.npm_package_version || '1.2.69'
        ]);
        finalRecord = inserted.rows[0];
      }

      res.json({ success: true, id: recordId, isNew });

      setImmediate(async () => {
        try {
          emitToDevelopers('telemetry:error_captured', {
            id: recordId,
            company_id: company_id || null,
            company_code,
            error_message,
            screen_name,
            target_file,
            target_line,
            release_version: finalRecord.release_version || null,
            occurrence_count: finalRecord.occurrence_count,
            created_at: new Date()
          });

          const config = await getDeveloperConfig();

          if (config.auto_ai_analysis && (!finalRecord.ai_analysis || isNew)) {
            const aiResult = await diagnoseErrorWithGemini(finalRecord, code_snippet, config.gemini_api_key);
            await db.query(`
              UPDATE public.system_error_logs
              SET ai_analysis = $1::jsonb,
                  severity = $2,
                  target_file = COALESCE($3, target_file),
                  target_line = COALESCE($4, target_line)
              WHERE id = $5
            `, [JSON.stringify(aiResult), aiResult.severity || 'HIGH', aiResult.target_file || target_file, aiResult.target_line || target_line, recordId]);

            emitToDevelopers('telemetry:error_analyzed', {
              id: recordId,
              ai_analysis: aiResult,
              severity: aiResult.severity || 'HIGH'
            });

            // إرسال تنبيه واتساب المطور
            await dispatchDeveloperWhatsAppAlert(finalRecord, aiResult, config);
          } else if (finalRecord.ai_analysis && isNew) {
            await dispatchDeveloperWhatsAppAlert(finalRecord, finalRecord.ai_analysis, config);
          }
        } catch (bgErr) {
          console.warn('[Telemetry Background Task Warning]:', bgErr.message);
        }
      });

    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/developer/telemetry/stats', requireDeveloper, async (req, res) => {
    try {
      const startPing = Date.now();
      await db.query('SELECT 1');
      const dbLatencyMs = Date.now() - startPing;

      const errorsRes = await db.query("SELECT * FROM public.system_error_logs WHERE status != 'resolved' ORDER BY created_at DESC LIMIT 80");
      const companiesCountRes = await db.query('SELECT COUNT(*) FROM public.system_companies');

      let totalSockets = 0;
      try {
        totalSockets = io?.engine?.clientsCount || io?.sockets?.sockets?.size || 0;
      } catch { }

      res.json({
        success: true,
        stats: {
          db_latency_ms: dbLatencyMs,
          connected_clients: totalSockets,
          total_companies: parseInt(companiesCountRes.rows[0]?.count || 0, 10),
          recent_errors_count: errorsRes.rows.length,
          server_uptime_seconds: Math.floor(process.uptime()),
          memory_usage_mb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
          sentinel: {
            total_errors_captured: falconSentinel.stats.totalErrorsCaptured,
            total_alerts_sent: falconSentinel.stats.totalAlertsSent,
            total_suppressed: falconSentinel.stats.totalSuppressed,
            slow_queries_count: falconSentinel.stats.slowQueriesCount,
            event_loop_lag_ms: falconSentinel.stats.lastEventLoopLagMs,
            is_muted: Date.now() < falconSentinel.muteUntil,
            mute_remaining_seconds: Math.max(0, Math.round((falconSentinel.muteUntil - Date.now()) / 1000))
          },
          auditor: {
            total_audits_run: falconHealthAuditor.stats.totalAuditsRun,
            total_issues_found: falconHealthAuditor.stats.totalIssuesFound,
            total_issues_fixed: falconHealthAuditor.stats.totalIssuesFixed,
            last_audit_time: falconHealthAuditor.stats.lastAuditTime,
            last_audit_status: falconHealthAuditor.stats.lastAuditStatus,
            is_audit_running: falconHealthAuditor.isAuditRunning
          }
        },
        errors: errorsRes.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 📊 [Observability 2.0] تجميع الأخطاء حسب الشركة والإصدار + علامات النشر (Deployment Markers)
  app.get('/api/developer/telemetry/impact', requireDeveloper, async (req, res) => {
    try {
      const [byCompany, byRelease, markers] = await Promise.all([
        db.query(`
          SELECT COALESCE(company_code, 'SYSTEM') as company_code, company_id,
                 COUNT(*)::int as error_groups, COALESCE(SUM(occurrence_count), 0)::int as total_occurrences,
                 MAX(created_at) as last_seen
          FROM public.system_error_logs WHERE status != 'resolved'
          GROUP BY COALESCE(company_code, 'SYSTEM'), company_id
          ORDER BY total_occurrences DESC LIMIT 15
        `),
        db.query(`
          SELECT COALESCE(release_version, '1.2.69') as release_version,
                 COUNT(*)::int as error_groups, COALESCE(SUM(occurrence_count), 0)::int as total_occurrences
          FROM public.system_error_logs
          GROUP BY COALESCE(release_version, '1.2.69')
          ORDER BY MAX(created_at) DESC LIMIT 10
        `),
        db.query('SELECT * FROM public.system_deployment_markers ORDER BY created_at DESC LIMIT 15')
      ]);
      res.json({
        success: true,
        by_company: byCompany.rows,
        by_release: byRelease.rows,
        deployments: markers.rows
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/deployments', requireDeveloper, async (req, res) => {
    try {
      const { release_version, notes = '' } = req.body || {};
      if (!release_version) return res.status(400).json({ success: false, error: 'رقم الإصدار مطلوب' });
      const id = `dep_${Date.now()}`;
      await db.query(
        'INSERT INTO public.system_deployment_markers (id, release_version, notes, deployed_by) VALUES ($1, $2, $3, $4)',
        [id, String(release_version).trim(), String(notes || '').trim(), req.developer?.username || 'developer']
      );
      res.json({ success: true, id, message: `تم تسجيل علامة النشر للإصدار ${release_version}` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 💳 [Billing & Dunning Automation] مسح الاشتراكات القريبة من الانتهاء وإرسال تذكيرات التحصيل الآلية
  app.post('/api/developer/billing/run-dunning', requireDeveloper, async (req, res) => {
    try {
      const { send_whatsapp = false, dry_run = true } = req.body || {};
      const compsRes = await db.query(`
        SELECT * FROM public.system_companies
        WHERE plan_id != 'free' AND status != 'suspended' AND subscription_end IS NOT NULL
      `);
      const now = Date.now();
      const candidates = [];
      let remindedCount = 0;

      for (const comp of compsRes.rows) {
        const diffDays = Math.ceil((new Date(comp.subscription_end).getTime() - now) / (1000 * 60 * 60 * 24));
        const graceDays = parseInt(comp.grace_period_days ?? 5, 10);
        let stage = null;
        if (diffDays <= 7 && diffDays > 3) stage = 'reminder_7d';
        else if (diffDays <= 3 && diffDays > 0) stage = 'reminder_3d';
        else if (diffDays <= 0 && Math.abs(diffDays) <= graceDays) stage = 'grace_warning';
        else if (diffDays < -graceDays) stage = 'overdue_suspend_candidate';

        if (!stage) continue;
        let wasSent = false;
        if (!dry_run && send_whatsapp && comp.last_dunning_stage !== stage && comp.phone) {
          const waRes = await sendCompanySubscriptionWhatsApp(comp.id).catch(() => null);
          if (waRes?.success) {
            remindedCount++;
            wasSent = true;
            await db.query(
              'UPDATE public.system_companies SET last_dunning_stage = $1, last_dunning_sent_at = NOW() WHERE id = $2',
              [stage, comp.id]
            );
          }
        }

        candidates.push({
          company_id: comp.id,
          company_name: comp.company_name,
          company_code: comp.company_code,
          days_left: diffDays,
          stage,
          last_dunning_stage: comp.last_dunning_stage || null,
          sent: wasSent
        });
      }

      res.json({
        success: true,
        dry_run: Boolean(dry_run),
        candidates,
        reminded_count: remindedCount,
        message: dry_run
          ? `تم رصد ${candidates.length} مؤسسة ضمن دورة التحصيل والتذكير.`
          : `تم إرسال ${remindedCount} تذكير تجديد آلي بنجاح.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🧪 [Falcon Sentinel] إطلاق اختبار تجريبي فوري لاصطياد خطأ وإرسال تنبيه لواتساب المطور
  app.post('/api/developer/telemetry/test-alert', requireDeveloper, async (req, res) => {
    try {
      const cfg = await getDeveloperConfig();
      if (!cfg.developer_phone) {
        return res.status(400).json({ success: false, error: 'يرجى حفظ رقم هاتف المطور في الإعدادات أولاً.' });
      }

      const mockErr = new Error('اختبار تجريبي لمحرك اصطياد الأخطاء السيادي (Falcon Sentinel Test)');
      mockErr.stack = `Error: اختبار تجريبي لمحرك اصطياد الأخطاء السيادي\n    at testAlertRoute (${path.join(__dirname, 'saas-manager.js')}:3830:15)`;

      await falconSentinel.captureError(mockErr, {
        source: 'MANUAL_DEV_TEST',
        severity: 'CRITICAL',
        screen_name: 'DEVELOPER_PORTAL_TEST',
        target_file: 'server/saas-manager.js',
        target_line: 3830
      });

      res.json({ success: true, message: `✅ تم إطلاق استثناء الاختبار بنجاح، جاري إرسال التقرير اللحظي إلى هاتف المطور (${cfg.developer_phone}).` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🔇 [Falcon Sentinel] تفعيل الصمت المؤقت لتنبيهات الواتساب
  app.post('/api/developer/telemetry/mute', requireDeveloper, async (req, res) => {
    try {
      const { minutes = 30 } = req.body;
      falconSentinel.muteUntil = Date.now() + (parseInt(minutes, 10) * 60 * 1000);
      res.json({ success: true, message: `تم تفعيل الصمت المؤقت لمدة ${minutes} دقيقة بنجاح.`, muteUntil: falconSentinel.muteUntil });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🔔 [Falcon Sentinel] إلغاء الصمت المؤقت لتنبيهات الواتساب
  app.post('/api/developer/telemetry/unmute', requireDeveloper, async (req, res) => {
    try {
      falconSentinel.muteUntil = 0;
      res.json({ success: true, message: 'تم إلغاء الصمت المؤقت وتفعيل كافة التنبيهات الفورية بنجاح.' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🦅 [Falcon Auditor] إطلاق الفحص الشامل اليدوي للأكواد والمخططات والخوادم
  app.post('/api/developer/audit/run', requireDeveloper, async (req, res) => {
    try {
      const result = await falconHealthAuditor.runFullAudit({ trigger: 'MANUAL_DEV' });
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 📜 [Falcon Auditor] جلب سجل الفحوصات السابقة
  app.get('/api/developer/audit/history', requireDeveloper, async (req, res) => {
    try {
      const audits = await db.query('SELECT * FROM public.system_health_audits ORDER BY created_at DESC LIMIT 25');
      res.json({ success: true, audits: audits.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🛠️ [Falcon Auditor] تطبيق الترقيع التلقائي بنقرة زر
  app.post('/api/developer/audit/remediate', requireDeveloper, async (req, res) => {
    try {
      const { issueType, details } = req.body;
      const result = await falconHealthAuditor.applyRemediation(issueType, details);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete('/api/developer/telemetry/errors', requireDeveloper, async (req, res) => {
    try {
      await db.query('DELETE FROM public.system_error_logs');
      res.json({ success: true, message: 'تم تفريغ سجل الأخطاء بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🧹 بث إشارة تطهير وتحرير التخزين المحلي لكافة أجهزة العملاء المتصلة فورياً
  app.post('/api/developer/telemetry/purge-client-storage', requireDeveloper, async (req, res) => {
    try {
      io.emit('client:purge_storage', { timestamp: Date.now() });
      res.json({ success: true, message: 'تم بث أمر تطهير التخزين المؤقت لكافة أجهزة المتصفحات المتصلة بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.3.B] مسارات إعدادات المطور، Google Gemini AI، وبوابة واتساب المطور ───────

  // جلب إعدادات المطور (مفتاح Gemini المقنع ورقم الهاتف وإعدادات التنبيه)
  app.get('/api/developer/config', requireDeveloper, async (req, res) => {
    try {
      const cfg = await getDeveloperConfig();
      const rawKey = cfg.gemini_api_key || '';
      const maskedKey = rawKey ? (rawKey.slice(0, 6) + '••••••••' + rawKey.slice(-4)) : '';
      res.json({
        success: true,
        config: {
          ...cfg,
          gemini_api_key: maskedKey,
          has_gemini_key: Boolean(rawKey)
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // حفظ إعدادات المطور
  app.post('/api/developer/config', requireDeveloper, async (req, res) => {
    try {
      const existing = await getDeveloperConfig();
      const { gemini_api_key, gemini_model, developer_phone, developer_phones, wa_alerts_enabled, alert_severity, auto_ai_analysis } = req.body;

      let phonesList = [];
      if (Array.isArray(developer_phones)) {
        phonesList = developer_phones.map(p => String(p).trim()).filter(Boolean);
      } else if (typeof developer_phones === 'string') {
        phonesList = developer_phones.split(/[\n,;]+/).map(p => p.trim()).filter(Boolean);
      } else if (developer_phone) {
        phonesList = [String(developer_phone).trim()];
      } else if (Array.isArray(existing.developer_phones)) {
        phonesList = existing.developer_phones;
      } else if (existing.developer_phone) {
        phonesList = [existing.developer_phone];
      }

      // إزالة التكرار
      phonesList = [...new Set(phonesList)];
      const primaryPhone = developer_phone ? String(developer_phone).trim() : (phonesList[0] || '');

      const updated = {
        ...existing,
        gemini_model: gemini_model ? String(gemini_model).trim() : (existing.gemini_model || 'gemini-3.5-flash'),
        developer_phone: primaryPhone,
        developer_phones: phonesList,
        wa_alerts_enabled: wa_alerts_enabled !== undefined ? Boolean(wa_alerts_enabled) : existing.wa_alerts_enabled,
        alert_severity: alert_severity || existing.alert_severity,
        auto_ai_analysis: auto_ai_analysis !== undefined ? Boolean(auto_ai_analysis) : existing.auto_ai_analysis
      };

      if (gemini_api_key && typeof gemini_api_key === 'string' && !gemini_api_key.includes('••••')) {
        updated.gemini_api_key = gemini_api_key.trim();
      }

      await saveDeveloperConfig(updated);

      // تفريغ كاش الصقر السيادي ليعتمد الأرقام الجديدة فوراً
      if (falconSentinel) {
        falconSentinel.cachedConfig = null;
        falconSentinel.lastConfigFetch = 0;
      }

      res.json({ success: true, message: 'تم حفظ إعدادات المطور وأرقام الواتساب المصرح لها بنجاح', config: updated });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // فحص صلاحية مفتاح Google Gemini API
  app.post('/api/developer/gemini/validate', requireDeveloper, async (req, res) => {
    try {
      const { apiKey, model } = req.body;
      const cfg = await getDeveloperConfig();
      const keyToTest = apiKey || cfg.gemini_api_key;
      if (!keyToTest) {
        return res.status(400).json({ success: false, error: 'يرجى تزويد مفتاح Gemini API للفحص.' });
      }

      const primaryModel = model || cfg.gemini_model || 'gemini-3.5-flash';
      const candidateModels = [primaryModel, 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'].filter((v, i, a) => a.indexOf(v) === i);
      let lastErrText = '';
      let successfulModel = '';

      for (const m of candidateModels) {
        try {
          const testResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${keyToTest}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: 'أجب بكلمة واحدة فقط: جاهز' }] }]
            }),
            signal: AbortSignal.timeout(12000)
          });

          if (testResp.ok) {
            successfulModel = m;
            break;
          } else {
            lastErrText = await testResp.text();
            if (testResp.status === 404) {
              continue; // try next candidate model
            }
            return res.status(400).json({ success: false, error: `فشل فحص المفتاح (${testResp.status}): ${lastErrText.slice(0, 150)}` });
          }
        } catch (e) {
          lastErrText = e.message;
        }
      }

      if (!successfulModel) {
        return res.status(400).json({ success: false, error: `تعذر الاتصال بـ Gemini: ${lastErrText.slice(0, 150)}` });
      }

      res.json({ success: true, message: `✅ مفتاح Google Gemini API صالح ويعمل بنجاح فائق السرعة عبر طراز (${successfulModel})!` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // فحص حالة بوابة واتساب المطور المستقلة
  app.get('/api/developer/whatsapp/status', requireDeveloper, async (req, res) => {
    const waUrls = [
      'http://hr-whatsapp-server:3100/status?sessionId=dev_master',
      'http://127.0.0.1:3100/status?sessionId=dev_master'
    ];
    for (const u of waUrls) {
      try {
        const resp = await fetch(u, { signal: AbortSignal.timeout(4000) });
        if (resp.ok) {
          const data = await resp.json();
          return res.json({ success: true, ...data });
        }
      } catch { }
    }
    res.json({ success: false, sessionId: 'dev_master', status: 'DISCONNECTED', message: 'خادم الواتساب غير متاح' });
  });

  // تصفير جلسة واتساب المطور وتوليد رمز QR جديد
  app.post('/api/developer/whatsapp/force-reset', requireDeveloper, async (req, res) => {
    const waUrls = [
      'http://hr-whatsapp-server:3100/force-reset?sessionId=dev_master',
      'http://127.0.0.1:3100/force-reset?sessionId=dev_master'
    ];
    for (const u of waUrls) {
      try {
        const resp = await fetch(u, { method: 'POST', signal: AbortSignal.timeout(5000) });
        if (resp.ok) {
          const data = await resp.json();
          return res.json({ success: true, ...data });
        }
      } catch { }
    }
    res.status(500).json({ success: false, error: 'تعذر تصفير جلسة واتساب المطور' });
  });

  // طلب رمز اقتران برقم الهاتف لواتساب المطور (Pairing Code)
  app.post('/api/developer/whatsapp/pair-code', requireDeveloper, async (req, res) => {
    const { phone, forceReset } = req.body || {};
    const waUrls = [
      'http://hr-whatsapp-server:3100/pair-code?sessionId=dev_master',
      'http://127.0.0.1:3100/pair-code?sessionId=dev_master'
    ];
    for (const u of waUrls) {
      try {
        const resp = await fetch(u, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'dev_master', phone, forceReset: Boolean(forceReset) }),
          signal: AbortSignal.timeout(22000)
        });
        const data = await resp.json().catch(() => ({}));
        return res.status(resp.status).json(data);
      } catch { }
    }
    res.status(500).json({ success: false, error: 'تعذر طلب رمز الاقتران من خادم واتساب المطور' });
  });

  // تسجيل خروج وفك ارتباط واتساب المطور
  app.post('/api/developer/whatsapp/logout', requireDeveloper, async (req, res) => {
    const waUrls = [
      'http://hr-whatsapp-server:3100/logout?sessionId=dev_master',
      'http://127.0.0.1:3100/logout?sessionId=dev_master'
    ];
    for (const u of waUrls) {
      try {
        const resp = await fetch(u, { method: 'POST', signal: AbortSignal.timeout(5000) });
        if (resp.ok) {
          const data = await resp.json();
          return res.json({ success: true, ...data });
        }
      } catch { }
    }
    res.status(500).json({ success: false, error: 'تعذر فك ارتباط واتساب المطور' });
  });

  // إرسال رسالة تجريبية إلى هاتف المطور للتأكد من وصول التنبيهات
  app.post('/api/developer/whatsapp/test', requireDeveloper, async (req, res) => {
    try {
      const { phone } = req.body;
      const cfg = await getDeveloperConfig();
      const targetPhone = phone || cfg.developer_phone;
      if (!targetPhone) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف المطور أولاً.' });
      }

      const testMsg =
        `👋 *[رسالة اختبار واتساب المطور السيادي]*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `✅ تم ربط بوابة واتساب المطور المستقلة على سيرفر الـ VPS بنجاح.\n` +
        `🛡️ هذه القناة مخصصة حصرياً لك لإرسال تنبيهات الأخطاء والانهيارات البرمجية فور وقوعها.\n` +
        `🤖 مدعومة بمستشار الذكاء الاصطناعي Google Gemini AI Agent.\n` +
        `⏰ التوقيت: ${new Date().toLocaleTimeString('ar-EG')} - ${new Date().toLocaleDateString('ar-EG')}\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `👨‍💻 *بوابة مطور النظام السيادي*`;

      const sent = await sendWhatsAppViaSession('dev_master', targetPhone, testMsg, { strictSession: true });
      if (sent && (sent === true || sent.success)) {
        res.json({ success: true, message: `✅ تم إرسال رسالة الاختبار بنجاح إلى الرقم (${targetPhone})` });
      } else {
        res.status(500).json({ success: false, error: sent?.error || 'تعذر إرسال الرسالة، يرجى التأكد من مسح رمز QR واقتران واتساب المطور أولاً.' });
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال رسالة مباشرة لأي رقم هاتف حصرياً عبر جلسة واتساب المطور السيادي (dev_master)
  app.post('/api/developer/whatsapp/direct-send', requireDeveloper, async (req, res) => {
    try {
      const { phone, message } = req.body;
      if (!phone || !message) {
        return res.status(400).json({ success: false, error: 'رقم الهاتف ونص الرسالة مطلوبان.' });
      }

      const sent = await sendWhatsAppViaSession('dev_master', phone, message, { strictSession: true });
      if (sent && (sent === true || sent.success)) {
        res.json({ success: true, message: `✅ تم إرسال الرسالة بنجاح عبر واتساب المطور السيادي (dev_master).`, messageId: sent.messageId });
      } else {
        res.status(500).json({ success: false, error: sent?.error || 'تعذر إرسال الرسالة، يرجى التأكد من اقتران واتساب المطور السيادي أولاً.' });
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحليل فوري لخطأ مسجل بواسطة Google Gemini AI بطلب من المطور
  app.post('/api/developer/telemetry/analyze/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const rowRes = await db.query('SELECT * FROM public.system_error_logs WHERE id = $1', [id]);
      if (rowRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'سجل الخطأ غير موجود' });
      }
      const errorRecord = rowRes.rows[0];
      const cfg = await getDeveloperConfig();

      const sourceRes = extractSourceCodeSnippet(errorRecord.target_file, errorRecord.target_line);
      const sourceSnippet = sourceRes?.snippet || errorRecord.code_snippet || '';

      const aiAnalysis = await diagnoseErrorWithGemini(errorRecord, sourceSnippet, cfg.gemini_api_key);

      await db.query(`
        UPDATE public.system_error_logs
        SET ai_analysis = $1::jsonb,
            severity = $2,
            target_file = COALESCE($3, target_file),
            target_line = COALESCE($4, target_line)
        WHERE id = $5
      `, [JSON.stringify(aiAnalysis), aiAnalysis.severity || 'HIGH', aiAnalysis.target_file || null, aiAnalysis.target_line || null, id]);

      io.emit('telemetry:error_analyzed', {
        id,
        ai_analysis: aiAnalysis,
        severity: aiAnalysis.severity || 'HIGH'
      });

      res.json({ success: true, ai_analysis: aiAnalysis });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال تقرير الخطأ وتحليل Gemini إلى واتساب المطور يدوياً
  app.post('/api/developer/telemetry/send-wa-alert/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const rowRes = await db.query('SELECT * FROM public.system_error_logs WHERE id = $1', [id]);
      if (rowRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'سجل الخطأ غير موجود' });
      }
      const errorRecord = rowRes.rows[0];
      const cfg = await getDeveloperConfig();
      if (!cfg.developer_phone) {
        return res.status(400).json({ success: false, error: 'لم يتم حفظ رقم هاتف المطور في الإعدادات.' });
      }

      // إرسال فوري بتجاوز فلتر الخطورة
      const sent = await dispatchDeveloperWhatsAppAlert(errorRecord, errorRecord.ai_analysis, {
        ...cfg,
        alert_severity: 'all'
      });

      if (sent) {
        res.json({ success: true, message: '✅ تم إرسال تقرير الخطأ إلى واتساب المطور بنجاح.' });
      } else {
        res.status(500).json({ success: false, error: 'تعذر إرسال التنبيه، تأكد من اقتران واتساب المطور وصحة الرقم.' });
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تحديث حالة الخطأ (محلول / مفتوح / تم التجاهل)
  app.patch('/api/developer/telemetry/errors/:id', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      const resolvedAt = status === 'resolved' ? new Date() : null;
      await db.query(`
        UPDATE public.system_error_logs
        SET status = $1, resolved_at = $2
        WHERE id = $3
      `, [status || 'resolved', resolvedAt, id]);

      res.json({ success: true, status });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.4] شبكة الوكلاء والمسوقين بالعمولة (Affiliate & Partner Network) ───────
  app.get('/api/developer/affiliates', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT a.*, 
          (SELECT COUNT(*) FROM public.system_companies c WHERE c.affiliate_id = a.id) as companies_count
        FROM public.system_affiliates a
        ORDER BY a.created_at DESC
      `);
      res.json({ success: true, affiliates: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/affiliates', requireDeveloper, async (req, res) => {
    try {
      const { name, phone, email, promo_code, commission_percent = 15 } = req.body;
      if (!name || !phone || !promo_code) {
        return res.status(400).json({ success: false, error: 'الاسم ورقم الهاتف وكود الخصم حقول مطلوبة' });
      }

      const cleanCode = String(promo_code).trim().toUpperCase();
      const affId = `aff_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      await db.query(`
        INSERT INTO public.system_affiliates (id, name, phone, email, promo_code, commission_percent)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (promo_code) DO UPDATE
        SET name = EXCLUDED.name,
            phone = EXCLUDED.phone,
            email = EXCLUDED.email,
            commission_percent = EXCLUDED.commission_percent,
            status = 'active'
      `, [affId, name, phone, email || '', cleanCode, parseFloat(commission_percent)]);

      // تسجيل كود الخصم تلقائياً
      await db.query(`
        INSERT INTO public.system_discount_codes (id, code, title, discount_type, discount_value, duration_months, max_uses, notes)
        VALUES ($1, $2, $3, 'percentage', 20.00, 3, 500, $4)
        ON CONFLICT (code) DO NOTHING
      `, [`disc_aff_${cleanCode}`, cleanCode, `خصم خاص عبر الوكيل: ${name}`, `كود تسويقي تابع للوكيل ${name} (${phone})`]);

      res.json({ success: true, message: 'تم حفظ وتفعيل الوكيل بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/affiliates/:id/payout', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { amount = 0, notes = '' } = req.body;
      const payoutAmt = parseFloat(amount);
      if (!Number.isFinite(payoutAmt) || payoutAmt <= 0) return res.status(400).json({ success: false, error: 'المبلغ يجب أن يكون أكبر من صفر' });

      await db.query(`
        UPDATE public.system_affiliates
        SET total_paid = total_paid + $1,
            balance = GREATEST(0, balance - $1)
        WHERE id = $2
      `, [payoutAmt, id]);

      await db.query(`
        INSERT INTO public.system_affiliate_payouts (id, affiliate_id, amount, notes, paid_by)
        VALUES ($1, $2, $3, $4, $5)
      `, [`pay_${Date.now()}`, id, payoutAmt, String(notes || 'صرف عمولة مسوق'), req.developer?.username || 'developer']);

      res.json({ success: true, message: 'تم تسجيل صرف العمولة للوكيل وتوثيقها بالدفتر بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/developer/affiliates/payouts', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query(`
        SELECT p.*, a.name as affiliate_name, a.promo_code
        FROM public.system_affiliate_payouts p
        LEFT JOIN public.system_affiliates a ON a.id = p.affiliate_id
        ORDER BY p.created_at DESC LIMIT 50
      `);
      res.json({ success: true, payouts: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── [K.5] مركز تذاكر ومحادثات الدعم الفني المباشر (Support Ticketing + SLA + Errors Link) ──
  app.get('/api/developer/tickets', requireDeveloper, async (req, res) => {
    try {
      const result = await db.query('SELECT * FROM public.system_support_tickets ORDER BY last_reply_at DESC');
      const errRes = await db.query(`
        SELECT id, company_id, company_code, error_message, screen_name, severity, occurrence_count, created_at
        FROM public.system_error_logs
        WHERE company_id IS NOT NULL
        ORDER BY created_at DESC LIMIT 120
      `);
      const errsByComp = new Map();
      for (const e of errRes.rows) {
        const list = errsByComp.get(e.company_id) || [];
        if (list.length < 10) {
          list.push(e);
          errsByComp.set(e.company_id, list);
        }
      }
      const tickets = result.rows.map((t) => ({
        ...t,
        recent_company_errors: errsByComp.get(t.company_id) || []
      }));
      res.json({ success: true, tickets });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/developer/tickets/:id/reply', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { message, status } = req.body;
      if (!message) return res.status(400).json({ success: false, error: 'نص الرد مطلوب' });

      const replyObj = {
        sender: 'developer',
        sender_name: 'مطور المنظومة (الدعم الفني)',
        message: message.trim(),
        timestamp: new Date().toISOString()
      };

      await db.query(`
        UPDATE public.system_support_tickets
        SET messages = messages || $1::jsonb,
            status = COALESCE($2, status),
            first_developer_reply_at = COALESCE(first_developer_reply_at, NOW()),
            sla_first_response_minutes = COALESCE(
              sla_first_response_minutes,
              GREATEST(1, ROUND(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60)::int)
            ),
            last_reply_at = NOW()
        WHERE id = $3
      `, [JSON.stringify([replyObj]), status || null, id]);

      io.emit(`ticket:${id}:reply`, replyObj);
      res.json({ success: true, message: 'تم إرسال رد الدعم الفني بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/tenant/tickets', requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;
      const compId = isDev ? (req.query.company_id || auth?.tenant_id || 'comp_primary_default') : (auth?.tenant_id || auth?.company_id);
      if (!compId) return res.status(403).json({ success: false, error: 'تعذر تحديد هوية المؤسسة من الجلسة' });
      const result = await db.query('SELECT * FROM public.system_support_tickets WHERE company_id = $1 ORDER BY last_reply_at DESC', [compId]);
      res.json({ success: true, tickets: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/tenant/tickets', requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;
      const { title, category = 'technical', priority = 'normal', message, company_id, company_name } = req.body;
      if (!title || !message) return res.status(400).json({ success: false, error: 'عنوان التذكرة وتفاصيل المشكلة حقول مطلوبة' });

      const targetCompId = isDev ? (company_id || auth?.tenant_id || 'comp_primary_default') : (auth?.tenant_id || auth?.company_id);
      if (!targetCompId) return res.status(403).json({ success: false, error: 'تعذر تحديد هوية المؤسسة من الجلسة' });

      const targetCompName = company_name || 'الشركة';
      const ticketId = `tkt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const initialMessage = {
        sender: 'client',
        sender_name: auth?.displayName || 'مسؤول الصيدلية',
        message: message.trim(),
        timestamp: new Date().toISOString()
      };

      await db.query(`
        INSERT INTO public.system_support_tickets (id, company_id, company_name, title, category, priority, status, messages)
        VALUES ($1, $2, $3, $4, $5, $6, 'open', $7::jsonb)
      `, [ticketId, targetCompId, targetCompName, title.trim(), category, priority, JSON.stringify([initialMessage])]);

      emitToDevelopers('saas:new_support_ticket', { id: ticketId, title, company_id: targetCompId, company_name: targetCompName, priority });
      res.json({ success: true, message: 'تم فتح تذكرة الدعم الفني بنجاح، سيقوم المطور بالرد قريباً', ticket_id: ticketId });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/tenant/tickets/:id/reply', requireTenantOrDev, async (req, res) => {
    try {
      const auth = req.tenantAuth;
      const isDev = auth?.role === 'developer' || auth?.is_developer === true;
      const compId = auth?.tenant_id || auth?.company_id;
      const { id } = req.params;
      const { message } = req.body;
      if (!message) return res.status(400).json({ success: false, error: 'نص الرسالة مطلوب' });

      const replyObj = {
        sender: 'client',
        sender_name: auth?.displayName || 'العميل',
        message: message.trim(),
        timestamp: new Date().toISOString()
      };

      const updRes = isDev
        ? await db.query(
            `UPDATE public.system_support_tickets SET messages = messages || $1::jsonb, status = 'open', last_reply_at = NOW() WHERE id = $2 RETURNING id`,
            [JSON.stringify([replyObj]), id]
          )
        : await db.query(
            `UPDATE public.system_support_tickets SET messages = messages || $1::jsonb, status = 'open', last_reply_at = NOW() WHERE id = $2 AND company_id = $3 RETURNING id`,
            [JSON.stringify([replyObj]), id, compId]
          );

      if (updRes.rowCount === 0 || !updRes.rows?.length) {
        return res.status(404).json({ success: false, error: 'التذكرة غير موجودة أو غير مصرح بالوصول إليها' });
      }

      io.emit(`ticket:${id}:reply`, replyObj);
      res.json({ success: true, message: 'تم إرسال رسالتك بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ════════════════════════════════════════════════════════════════════════════
  // 🛡️ [MULTI-TENANT AUTH, SUBDOMAINS & ANDROID FLEET MANAGEMENT APIs]
  // ════════════════════════════════════════════════════════════════════════════

  // 1. استرجاع إعدادات المصادقة والتوجيه المركزية
  app.get('/api/system/auth-settings', async (req, res) => {
    try {
      let result = await db.query('SELECT * FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
      if (result.rows.length === 0) {
        await db.query(`
          INSERT INTO public.system_auth_settings (
            id, company_code_mode, enable_phone_global_login, enable_workspace_switcher,
            enable_subdomain_routing, enable_mobile_tenant_binding, root_domain
          ) VALUES ('global_auth_config', 'smart', true, true, true, true, 'pharmasystem.net')
          ON CONFLICT (id) DO NOTHING;
        `);
        result = await db.query('SELECT * FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
      }
      res.json({ success: true, settings: result.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.1 استعلام العلامة التجارية وهوية المؤسسة للدومين الفرعي أو البوابة المركزية (Tenant Branding)
  app.get('/api/system/tenant-branding', async (req, res) => {
    try {
      let sub = req.query.subdomain || req.query.sub;
      if (!sub) {
        const host = req.get('host') || req.hostname || '';
        const cleanHost = host.split(':')[0].toLowerCase();
        if (cleanHost && !['localhost', '127.0.0.1'].includes(cleanHost) && !/^\d+\.\d+\.\d+\.\d+$/.test(cleanHost)) {
          const parts = cleanHost.split('.');
          if (cleanHost.endsWith('.sslip.io') || cleanHost.endsWith('.nip.io') || cleanHost.endsWith('.traefik.me')) {
            if (parts.length > 3 && !['www', 'api', 'admin', 'portal'].includes(parts[0])) {
              sub = parts[0];
            }
          } else if (parts.length >= 3 && !['www', 'api', 'admin', 'portal'].includes(parts[0])) {
            sub = parts[0];
          }
        }
      }

      if (sub && db) {
        const compQ = await db.query(`
          SELECT c.id, c.company_name, c.company_code, c.subdomain, c.storage_key, c.primary_brand_color, s.value_data
          FROM public.system_companies c
          LEFT JOIN public.app_settings s ON s.key_name = c.storage_key
          WHERE LOWER(c.subdomain) = LOWER($1) OR LOWER(c.company_code) = LOWER($1)
          LIMIT 1
        `, [String(sub).trim()]);

        if (compQ.rows.length > 0) {
          const row = compQ.rows[0];
          const valData = row.value_data || {};
          const org = valData.orgSettings || {};
          return res.json({
            success: true,
            is_subdomain: true,
            subdomain: row.subdomain,
            company_id: row.id,
            company_code: row.company_code,
            company_name: row.company_name || org.orgName || 'نظام إدارة الصيدليات',
            general_manager: org.generalManagerName || 'المدير العام للصيدليات',
            logo_url: org.logoUrl || null,
            brand_color: row.primary_brand_color || '#0d9488'
          });
        }
      }

      // في حال الدخول بالدومين الرئيسي الأصلي المركزي
      return res.json({
        success: true,
        is_subdomain: false,
        company_name: 'بوابة تسجيل الدخول المركزية',
        general_manager: null,
        brand_color: '#0d9488'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. تحديث إعدادات المصادقة والتوجيه المركزية من لوحة المطور
  app.put('/api/developer/auth-settings', requireDeveloper, async (req, res) => {
    try {
      const {
        company_code_mode = 'smart',
        enable_phone_global_login = true,
        enable_workspace_switcher = true,
        enable_subdomain_routing = true,
        enable_mobile_tenant_binding = true,
        root_domain = 'pharmasystem.net'
      } = req.body;

      await db.query(`
        INSERT INTO public.system_auth_settings (
          id, company_code_mode, enable_phone_global_login, enable_workspace_switcher,
          enable_subdomain_routing, enable_mobile_tenant_binding, root_domain, updated_at
        ) VALUES ('global_auth_config', $1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (id) DO UPDATE SET
          company_code_mode = EXCLUDED.company_code_mode,
          enable_phone_global_login = EXCLUDED.enable_phone_global_login,
          enable_workspace_switcher = EXCLUDED.enable_workspace_switcher,
          enable_subdomain_routing = EXCLUDED.enable_subdomain_routing,
          enable_mobile_tenant_binding = EXCLUDED.enable_mobile_tenant_binding,
          root_domain = EXCLUDED.root_domain,
          updated_at = NOW();
      `, [company_code_mode, enable_phone_global_login, enable_workspace_switcher, enable_subdomain_routing, enable_mobile_tenant_binding, root_domain]);

      io.emit('system:auth_settings_updated', { company_code_mode, root_domain });
      res.json({ success: true, message: 'تم حفظ وتعميم إعدادات المصادقة والتوجيه بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. جلب وتوليد بيانات ورمز اقتران الشركة (QR Code & Pairing Token) لتطبيق الأندرويد
  app.get('/api/developer/companies/:id/provision-token', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [id]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الشركة غير موجودة' });
      }
      const comp = compRes.rows[0];

      // التأكد من وجود كود قصير وساب دومين (مع إمكانية إعادة التوليد الفوري)
      let shortCode = comp.pairing_short_code;
      let sub = comp.subdomain;
      if (!shortCode || req.query.regenerate === 'true') {
        const cleanSlug = String(comp.company_code || comp.id).toLowerCase().replace(/[^a-z0-9]/g, '');
        const randomHex = crypto.randomBytes(2).toString('hex').toUpperCase();
        shortCode = `${cleanSlug.slice(0, 4).toUpperCase()}-${randomHex}`;
        await db.query('UPDATE public.system_companies SET pairing_short_code = $1 WHERE id = $2', [shortCode, id]);
      }
      if (!sub) {
        sub = String(comp.company_code || comp.id).toLowerCase().replace(/[^a-z0-9]/g, '');
        await db.query('UPDATE public.system_companies SET subdomain = $1 WHERE id = $2', [sub, id]);
      }

      const authSettingsQ = await db.query('SELECT root_domain FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
      const rootDomain = authSettingsQ.rows[0]?.root_domain || 'pharmasystem.net';

      // 🌐 تحديد عنوان الخادم والـ VPS المستهدف للمؤسسة (Server IP / API Host)
      const detectedProto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
      let effectiveServerUrl = (req.query.vps_url || comp.vps_server_url || `${detectedProto}://${req.get('host')}`).trim().replace(/\/+$/, '');
      if (effectiveServerUrl.startsWith('http://') && !effectiveServerUrl.includes('localhost') && !effectiveServerUrl.includes('127.0.0.1')) {
        effectiveServerUrl = `https://${effectiveServerUrl.substring(7)}`;
      } else if (!effectiveServerUrl.startsWith('http://') && !effectiveServerUrl.startsWith('https://')) {
        effectiveServerUrl = `https://${effectiveServerUrl}`;
      }

      // توليد كائن الباركود الذكي للتهيئة متضمناً عنوان خادم الـ VPS والـ IP بدقة
      const qrPayload = JSON.stringify({
        v: 1,
        t: 'pharma_provision',
        cid: comp.id,
        code: comp.company_code,
        pin: shortCode,
        sub: sub,
        name: comp.company_name,
        color: comp.primary_brand_color || '#0d9488',
        srv: effectiveServerUrl
      });

      const magicLink = `https://${sub}.${rootDomain}/pair?code=${shortCode}`;
      const deepLink = `pharmasystem://pair?code=${shortCode}&host=${encodeURIComponent(effectiveServerUrl.replace(/^https?:\/\//, ''))}&srv=${encodeURIComponent(effectiveServerUrl)}`;

      res.json({
        success: true,
        pairing_short_code: shortCode,
        subdomain: sub,
        root_domain: rootDomain,
        vps_server_url: comp.vps_server_url || effectiveServerUrl,
        effective_server_url: effectiveServerUrl,
        qr_payload: qrPayload,
        magic_link: magicLink,
        deep_link: deepLink,
        company: {
          id: comp.id,
          name: comp.company_name,
          code: comp.company_code,
          subdomain: sub,
          vps_server_url: comp.vps_server_url || effectiveServerUrl,
          brand_color: comp.primary_brand_color || '#0d9488',
          android_fleet_policies: comp.android_fleet_policies || {}
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3.1 حفظ وتحديث عنوان خادم الـ VPS والـ IP الخاص بالمؤسسة لتطبيق الأندرويد
  app.put('/api/developer/companies/:id/vps-url', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      let { vps_server_url } = req.body;
      if (vps_server_url) {
        vps_server_url = String(vps_server_url).trim().replace(/\/+$/, '');
        if (!vps_server_url.startsWith('http://') && !vps_server_url.startsWith('https://')) {
          vps_server_url = `https://${vps_server_url}`;
        }
      }
      await db.query('UPDATE public.system_companies SET vps_server_url = $1, updated_at = NOW() WHERE id = $2', [vps_server_url || null, id]);
      res.json({
        success: true,
        message: 'تم تحديث عنوان خادم الـ VPS والـ IP للمؤسسة بنجاح',
        vps_server_url: vps_server_url || null
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. نقطة نهاية ربط وتهيئة جهاز الأندرويد لمرة واحدة فقط (Android One-Time Device Pairing API)
  app.post('/api/provision/pair', async (req, res) => {
    try {
      const {
        pairingCode,
        qrData,
        deviceFingerprint,
        deviceModel,
        appVersion,
        branchId
      } = req.body;

      let targetComp = null;
      let cleanInput = String(pairingCode || '').trim().toUpperCase();

      // فحص كائن الـ QR إذا تم إرساله
      if (!cleanInput && qrData) {
        try {
          const parsed = typeof qrData === 'string' ? JSON.parse(qrData) : qrData;
          if (parsed && (parsed.pin || parsed.cid || parsed.code)) {
            cleanInput = String(parsed.pin || parsed.code || '').trim().toUpperCase();
            if (parsed.cid) {
              const compById = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [parsed.cid]);
              if (compById.rows.length > 0) targetComp = compById.rows[0];
            }
          }
        } catch (parseErr) {
          console.warn('⚠️ [Company Parse Input Warn]:', parseErr.message); // intentional: fallback to raw input
        }
      }

      // البحث عن الشركة بالكود القصير أو كود الشركة أو الدومين الفرعي
      if (!targetComp && cleanInput) {
        const findComp = await db.query(`
          SELECT * FROM public.system_companies 
          WHERE UPPER(pairing_short_code) = $1 
             OR UPPER(company_code) = $1 
             OR LOWER(subdomain) = LOWER($1)
          LIMIT 1
        `, [cleanInput]);
        if (findComp.rows.length > 0) {
          targetComp = findComp.rows[0];
        }
      }

      if (!targetComp) {
        return res.status(404).json({
          success: false,
          error: 'كود التهيئة أو رمز الـ QR غير صحيح أو غير مسجل بالمنظومة'
        });
      }

      if (targetComp.status === 'suspended') {
        return res.status(403).json({
          success: false,
          error: `تم إيقاف حساب شركة (${targetComp.company_name}) من قبل إدارة المنظومة`
        });
      }

      if (targetComp.plan_id !== 'free' && targetComp.subscription_end) {
        const endTs = new Date(targetComp.subscription_end).getTime();
        const graceDays = parseInt(targetComp.grace_period_days ?? 5, 10);
        if (Number.isFinite(endTs) && Date.now() > endTs + graceDays * 24 * 60 * 60 * 1000) {
          return res.status(403).json({
            success: false,
            subscription_expired: true,
            error: `انتهى اشتراك شركة (${targetComp.company_name}) وتجاوزت فترة السماح (${graceDays} يوم). يرجى التجديد لتفعيل الربط.`
          });
        }
      }

      // تسجيل أو تحديث جهاز الأندرويد في سجل الأسطول
      const fp = String(deviceFingerprint || req.headers['x-device-fingerprint'] || `fp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      const devId = `mob_${crypto.createHash('md5').update(fp).digest('hex').slice(0, 16)}`;
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';

      // فحص حالة الحظر للجهاز
      const existingDev = await db.query('SELECT status FROM public.system_mobile_devices WHERE id = $1', [devId]);
      if (existingDev.rows.length > 0 && existingDev.rows[0].status === 'blocked') {
        return res.status(403).json({
          success: false,
          error: '⛔ تم حظر هذا الجهاز من الاتصال بالمنظومة من قبل المطور'
        });
      }

      await db.query(`
        INSERT INTO public.system_mobile_devices (
          id, company_id, device_fingerprint, device_model, app_version, branch_id,
          status, pairing_method, last_ip, last_seen_at, paired_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE SET
          company_id = EXCLUDED.company_id,
          device_model = COALESCE(EXCLUDED.device_model, public.system_mobile_devices.device_model),
          app_version = COALESCE(EXCLUDED.app_version, public.system_mobile_devices.app_version),
          branch_id = COALESCE(EXCLUDED.branch_id, public.system_mobile_devices.branch_id),
          last_ip = EXCLUDED.last_ip,
          last_seen_at = NOW();
      `, [
        devId,
        targetComp.id,
        fp,
        deviceModel || 'Android Device',
        appVersion || '2.5.0',
        branchId || null,
        qrData ? 'qr' : 'short_code',
        clientIp
      ]);

      const authSettingsQ = await db.query('SELECT root_domain FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
      const rootDomain = authSettingsQ.rows[0]?.root_domain || 'pharmasystem.net';

      // جلب فروع الشركة لتهيئتها في الكشك فورياً
      let companyBranches = [];
      try {
        const tenantState = await getSettingsFromStorage(targetComp.storage_key);
        companyBranches = Array.isArray(tenantState?.branches) ? tenantState.branches.map(b => ({ id: b.id, name: b.name, code: b.code })) : [];
      } catch (stgErr) {
        console.warn('⚠️ [Company Branches Fetch Warn]:', stgErr.message); // intentional: default empty branches
      }

      const detectedProto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
      let compVpsUrl = (targetComp.vps_server_url || `${detectedProto}://${req.get('host')}`).trim().replace(/\/+$/, '');
      if (compVpsUrl.startsWith('http://') && !compVpsUrl.includes('localhost') && !compVpsUrl.includes('127.0.0.1')) {
        compVpsUrl = `https://${compVpsUrl.substring(7)}`;
      } else if (!compVpsUrl.startsWith('http://') && !compVpsUrl.startsWith('https://')) {
        compVpsUrl = `https://${compVpsUrl}`;
      }

      res.json({
        success: true,
        message: 'تم ربط وتهيئة جهاز الأندرويد بنجاح',
        company: {
          id: targetComp.id,
          name: targetComp.company_name,
          code: targetComp.company_code,
          subdomain: targetComp.subdomain,
          vps_server_url: targetComp.vps_server_url || compVpsUrl,
          storage_key: targetComp.storage_key,
          brand_color: targetComp.primary_brand_color || '#0d9488',
          branches: companyBranches
        },
        android_fleet_policies: targetComp.android_fleet_policies || {
          force_kiosk: false,
          enforce_geofence: false,
          geofence_radius_meters: 150,
          allow_offline_punches: true,
          session_timeout_hours: 720,
          min_app_version: '2.5.0'
        },
        device: {
          id: devId,
          fingerprint: fp,
          paired_at: new Date().toISOString()
        },
        api_base_url: `${compVpsUrl}/api`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. استرجاع قائمة هواتف وأجهزة الأندرويد المسجلة في الأسطول (Android Fleet Hub)
  app.get('/api/developer/mobile-devices', requireDeveloper, async (req, res) => {
    try {
      const { company_id, status } = req.query;
      let queryStr = `
        SELECT d.*, c.company_name, c.company_code, c.subdomain
        FROM public.system_mobile_devices d
        JOIN public.system_companies c ON c.id = d.company_id
        WHERE 1=1
      `;
      const params = [];
      if (company_id && company_id !== 'all') {
        params.push(company_id);
        queryStr += ` AND d.company_id = $${params.length}`;
      }
      if (status && status !== 'all') {
        params.push(status);
        queryStr += ` AND d.status = $${params.length}`;
      }
      queryStr += ' ORDER BY d.last_seen_at DESC';

      const result = await db.query(queryStr, params);
      res.json({ success: true, devices: result.rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. اتخاذ إجراءات التحكم عن بُعد في جهاز أندرويد (Block / Unblock / Remote Wipe / Delete)
  app.post('/api/developer/mobile-devices/:id/action', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { action } = req.body; // 'block' | 'unblock' | 'wipe' | 'delete'

      const devRes = await db.query('SELECT * FROM public.system_mobile_devices WHERE id = $1', [id]);
      if (devRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'الجهاز غير موجود' });
      }
      const dev = devRes.rows[0];

      if (action === 'delete') {
        await db.query('DELETE FROM public.system_mobile_devices WHERE id = $1', [id]);
        io.emit(`device:${dev.device_fingerprint}:wipe`, { deviceId: id, reason: 'deleted_by_admin' });
        return res.json({ success: true, message: 'تم حذف الجهاز من أسطول المنظومة بنجاح' });
      }

      if (action === 'wipe') {
        await db.query("UPDATE public.system_mobile_devices SET status = 'wiped', last_seen_at = NOW() WHERE id = $1", [id]);
        // بث أمر مسح الذاكرة الفوري للجهاز عبر السوكت
        io.emit(`device:${dev.device_fingerprint}:wipe`, { deviceId: id, reason: 'remote_wipe_command' });
        return res.json({ success: true, message: 'تم إرسال أمر مسح الذاكرة وفك الارتباط للجهاز عن بُعد بنجاح ⚡' });
      }

      if (action === 'block' || action === 'unblock') {
        const newStatus = action === 'block' ? 'blocked' : 'active';
        await db.query('UPDATE public.system_mobile_devices SET status = $1, last_seen_at = NOW() WHERE id = $2', [newStatus, id]);
        io.emit(`device:${dev.device_fingerprint}:status`, { status: newStatus });
        return res.json({ success: true, message: `تم ${action === 'block' ? 'حظر' : 'إلغاء حظر'} الجهاز بنجاح` });
      }

      res.status(400).json({ success: false, error: 'إجراء غير معروف' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. تحديث وتخصيص الدومين الفرعي وهوية الشركة (Subdomain & Brand Identity)
  app.put('/api/developer/companies/:id/subdomain', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { subdomain, custom_cname, primary_brand_color, pairing_short_code } = req.body;

      const cleanSub = String(subdomain || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (cleanSub.length < 2) {
        return res.status(400).json({ success: false, error: 'الدومين الفرعي يجب أن يتكون من حرفين أو رقمين على الأقل' });
      }

      // فحص عدم تكرار الدومين الفرعي في شركة أخرى
      const existingSub = await db.query(
        'SELECT id, company_name FROM public.system_companies WHERE LOWER(subdomain) = $1 AND id <> $2',
        [cleanSub, id]
      );
      if (existingSub.rows.length > 0) {
        return res.status(409).json({
          success: false,
          error: `الدومين الفرعي (${cleanSub}) محجوز بالفعل لشركة (${existingSub.rows[0].company_name})`
        });
      }

      // فحص عدم تكرار الكود القصير إذا تم تعديله
      let cleanShortCode = pairing_short_code ? String(pairing_short_code).trim().toUpperCase() : null;
      if (cleanShortCode) {
        const existingPin = await db.query(
          'SELECT id, company_name FROM public.system_companies WHERE UPPER(pairing_short_code) = $1 AND id <> $2',
          [cleanShortCode, id]
        );
        if (existingPin.rows.length > 0) {
          return res.status(409).json({
            success: false,
            error: `كود التهيئة (${cleanShortCode}) مستخدم بالفعل لشركة أخرى`
          });
        }
      }

      await db.query(`
        UPDATE public.system_companies
        SET subdomain = $1,
            custom_cname = $2,
            primary_brand_color = COALESCE($3, primary_brand_color),
            pairing_short_code = COALESCE($4, pairing_short_code),
            updated_at = NOW()
        WHERE id = $5
      `, [cleanSub, custom_cname || null, primary_brand_color || null, cleanShortCode, id]);

      res.json({
        success: true,
        message: 'تم تحديث الدومين الفرعي وهوية الشركة بنجاح',
        subdomain: cleanSub,
        custom_cname: custom_cname || null
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. تحديث سياسات تطبيق الأندرويد والتحكم في الأسطول (Android Fleet Policies)
  app.put('/api/developer/companies/:id/android-policies', requireDeveloper, async (req, res) => {
    try {
      const { id } = req.params;
      const { policies } = req.body;
      if (!policies || typeof policies !== 'object') {
        return res.status(400).json({ success: false, error: 'بيانات السياسات مطلوبة' });
      }

      await db.query(`
        UPDATE public.system_companies
        SET android_fleet_policies = $1::jsonb,
            updated_at = NOW()
        WHERE id = $2
      `, [JSON.stringify(policies), id]);

      io.emit(`company:${id}:policies_updated`, { policies });
      res.json({ success: true, message: 'تم تعميم وتحديث سياسات أجهزة الأندرويد بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return { requireDeveloper, getDeveloperConfig, saveDeveloperConfig };
}


