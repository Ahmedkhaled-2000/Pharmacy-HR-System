-- ==============================================================================
-- 🚀 PHARMACY HR & ARCHIVE SYSTEM - PURE SUPABASE POSTGRESQL SCHEMA
-- NON-DESTRUCTIVE SCHEMA & INITIALIZATION SCRIPT (الحفاظ الكامل على البيانات واللوائح القائمة)
-- Host: aws-0-eu-west-1.pooler.supabase.com:6543 / db.jjosopujlxgkhrragumj.supabase.co:5432
-- ==============================================================================

-- 1. جدول حالة وإعدادات وبيانات النظام الرئيسية (Main JSONB State Store)
CREATE TABLE IF NOT EXISTS public.app_settings (
    key_name VARCHAR(191) PRIMARY KEY,
    value_data JSONB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_app_settings_updated ON public.app_settings (updated_at DESC);
DROP INDEX IF EXISTS public.idx_app_settings_val_gin;

CREATE TABLE IF NOT EXISTS public.adjustment_entries (
    storage_key VARCHAR(191) NOT NULL DEFAULT 'pharmacy-tracker-data',
    id VARCHAR(120) NOT NULL,
    request_id VARCHAR(120) NULL,
    employee_id VARCHAR(100) NOT NULL DEFAULT '',
    branch_id VARCHAR(64) NULL,
    kind VARCHAR(32) NOT NULL DEFAULT 'bonus',
    unit_type VARCHAR(24) NOT NULL DEFAULT 'fixed',
    unit_value NUMERIC(12, 3) NOT NULL DEFAULT 0,
    amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    effective_date VARCHAR(20) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'approved',
    decision_revision INTEGER NOT NULL DEFAULT 1,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (storage_key, id)
);
CREATE INDEX IF NOT EXISTS idx_adj_entries_emp_date ON public.adjustment_entries (storage_key, employee_id, effective_date DESC);
CREATE INDEX IF NOT EXISTS idx_adj_entries_req_id ON public.adjustment_entries (storage_key, request_id);
CREATE INDEX IF NOT EXISTS idx_adj_entries_active_updated ON public.adjustment_entries (storage_key, is_deleted, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.shift_entries (
    storage_key VARCHAR(191) NOT NULL DEFAULT 'pharmacy-tracker-data',
    id VARCHAR(120) NOT NULL,
    employee_id VARCHAR(100) NOT NULL DEFAULT '',
    employee_code VARCHAR(64) NULL,
    branch_id VARCHAR(64) NULL,
    shift_date VARCHAR(20) NOT NULL DEFAULT '',
    payroll_month VARCHAR(7) NULL,
    time_in VARCHAR(20) NULL,
    time_out VARCHAR(20) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'completed',
    overtime_status VARCHAR(24) NOT NULL DEFAULT 'none',
    is_manual BOOLEAN NOT NULL DEFAULT FALSE,
    decision_revision INTEGER NOT NULL DEFAULT 1,
    decision_updated_at TIMESTAMPTZ NULL,
    manual_approved_at TIMESTAMPTZ NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ NULL,
    last_mutation_id VARCHAR(100) NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (storage_key, id)
);
CREATE INDEX IF NOT EXISTS idx_shift_entries_emp_date ON public.shift_entries (storage_key, employee_id, shift_date DESC);
CREATE INDEX IF NOT EXISTS idx_shift_entries_emp_month ON public.shift_entries (storage_key, employee_id, payroll_month) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_shift_entries_active_updated ON public.shift_entries (storage_key, is_deleted, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shift_entries_mutation_id ON public.shift_entries (storage_key, last_mutation_id) WHERE last_mutation_id IS NOT NULL;

-- 2. جدول النسخ الاحتياطية والتاريخية للحالة (Audit & Snapshots)
CREATE TABLE IF NOT EXISTS public.app_settings_backups (
    id BIGSERIAL PRIMARY KEY,
    key_name VARCHAR(191) NOT NULL,
    value_data JSONB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    client_ip VARCHAR(45) NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_app_backups_key_date ON public.app_settings_backups (key_name, created_at DESC);

-- 3. جدول البصمات الحيوية للموظفين (بصمة الوجه وبصمة اليد)
CREATE TABLE IF NOT EXISTS public.employee_faces (
    employee_id VARCHAR(100) PRIMARY KEY,
    descriptor JSONB NULL,
    hand_descriptor JSONB NULL,
    biometric_type VARCHAR(50) NOT NULL DEFAULT 'face',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_employee_faces_type ON public.employee_faces (biometric_type);
CREATE INDEX IF NOT EXISTS idx_employee_faces_updated ON public.employee_faces (updated_at DESC);

-- 4. جدول سجلات المزامنة الخفيفة (Lightweight Multi-Device Sync Logs)
CREATE TABLE IF NOT EXISTS public.sync_logs (
    id BIGSERIAL PRIMARY KEY,
    action_type VARCHAR(50) NOT NULL,
    entity_key VARCHAR(191) NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    client_ip VARCHAR(45) NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sync_logs_key_date ON public.sync_logs (entity_key, created_at DESC);

-- ==============================================================================
-- جداول نظام أرشيف الصيدلية (Pharmacy Archive Subsystem)
-- ==============================================================================

-- 5. جدول الموردين
CREATE TABLE IF NOT EXISTS public.archive_suppliers (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    phone VARCHAR(50) NULL,
    email VARCHAR(255) NULL,
    address TEXT NULL,
    tax_number VARCHAR(100) NULL,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_archive_suppliers_name ON public.archive_suppliers (name);

-- 6. جدول موظفي الأرشيف والمخازن
CREATE TABLE IF NOT EXISTS public.archive_employees (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(100) NULL DEFAULT 'أمين مخزن',
    phone VARCHAR(50) NULL,
    active SMALLINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_archive_employees_active ON public.archive_employees (active);

-- 7. جدول الفواتير المؤرشفة
CREATE TABLE IF NOT EXISTS public.archive_invoices (
    id VARCHAR(36) PRIMARY KEY,
    invoice_number VARCHAR(100) NOT NULL,
    supplier_id VARCHAR(36) NOT NULL REFERENCES public.archive_suppliers(id) ON DELETE CASCADE,
    invoice_date TIMESTAMPTZ NOT NULL,
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    discount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    net_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    status VARCHAR(50) NOT NULL DEFAULT 'ARCHIVED',
    file_url TEXT NULL,
    drive_file_id VARCHAR(255) NULL,
    file_name VARCHAR(255) NULL,
    file_type VARCHAR(50) NULL,
    upload_mode VARCHAR(50) NOT NULL DEFAULT 'AUTO_EXTRACT',
    receiver_id VARCHAR(36) NULL,
    entry_clerk_id VARCHAR(36) NULL,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_archive_inv_num ON public.archive_invoices (invoice_number);
CREATE INDEX IF NOT EXISTS idx_archive_inv_supplier ON public.archive_invoices (supplier_id);
CREATE INDEX IF NOT EXISTS idx_archive_inv_date ON public.archive_invoices (invoice_date DESC);

-- 8. جدول بنود وأصناف الفواتير
CREATE TABLE IF NOT EXISTS public.archive_invoice_items (
    id VARCHAR(36) PRIMARY KEY,
    invoice_id VARCHAR(36) NOT NULL REFERENCES public.archive_invoices(id) ON DELETE CASCADE,
    product_name VARCHAR(255) NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    discount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    total_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    selling_price NUMERIC(10, 2) NULL,
    batch_number VARCHAR(100) NULL,
    expiry_date DATE NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_archive_items_invoice ON public.archive_invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS idx_archive_items_product ON public.archive_invoice_items (product_name);

-- 9. جدول مطابقة أعمدة الإكسيل للموردين
CREATE TABLE IF NOT EXISTS public.archive_column_mappings (
    id VARCHAR(36) PRIMARY KEY,
    supplier_id VARCHAR(36) NOT NULL REFERENCES public.archive_suppliers(id) ON DELETE CASCADE,
    raw_column_name VARCHAR(255) NOT NULL,
    standard_field VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_archive_supp_raw_col UNIQUE (supplier_id, raw_column_name)
);

-- 10. جدول إعدادات الأرشيف ومفاتيح الربط
CREATE TABLE IF NOT EXISTS public.archive_system_settings (
    key_name VARCHAR(100) PRIMARY KEY,
    value_data TEXT NOT NULL,
    description TEXT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 11. جدول سجلات الرفع والمعالجة
CREATE TABLE IF NOT EXISTS public.archive_import_logs (
    id VARCHAR(36) PRIMARY KEY,
    file_name VARCHAR(255) NOT NULL,
    file_type VARCHAR(50) NOT NULL,
    upload_mode VARCHAR(50) NOT NULL,
    status VARCHAR(50) NOT NULL,
    items_extracted INTEGER NOT NULL DEFAULT 0,
    error_message TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ==============================================================================
-- جداول منظومة الحسابات العامة وشجرة الحسابات (General Ledger & Chart of Accounts)
-- ==============================================================================

-- 12. جدول شجرة الحسابات (Chart of Accounts)
CREATE TABLE IF NOT EXISTS public.acc_accounts (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    name_ar VARCHAR(255) NOT NULL,
    name_en VARCHAR(255) NULL,
    account_type VARCHAR(50) NOT NULL, -- 'asset', 'liability', 'equity', 'revenue', 'expense', 'cogs'
    nature VARCHAR(10) NOT NULL,       -- 'debit' أو 'credit'
    parent_id VARCHAR(36) NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
    level INTEGER NOT NULL DEFAULT 1,
    is_parent BOOLEAN NOT NULL DEFAULT false,
    currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
    opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    is_active BOOLEAN NOT NULL DEFAULT true,
    is_system BOOLEAN NOT NULL DEFAULT false,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_acc_accounts_code ON public.acc_accounts(code);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_parent ON public.acc_accounts(parent_id);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_type ON public.acc_accounts(account_type);

-- 13. جدول مراكز التكلفة (Cost Centers)
CREATE TABLE IF NOT EXISTS public.acc_cost_centers (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    branch_id VARCHAR(50) NULL,
    parent_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 14. جدول الخزائن والحسابات البنكية ونقاط البيع والمحافظ (Treasury, POS & Wallets)
CREATE TABLE IF NOT EXISTS public.acc_treasuries (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    treasury_type VARCHAR(50) NOT NULL, -- 'cashbox', 'bank', 'pos', 'instapay', 'wallet'
    branch_id VARCHAR(50) NULL,
    account_id VARCHAR(36) NOT NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
    commission_account_id VARCHAR(36) NULL REFERENCES public.acc_accounts(id) ON DELETE SET NULL,
    fee_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00, -- نسبة الخصم/العمولة (مثل 1.50% للفيزا و1.00% للمحافظ)
    fee_fixed NUMERIC(10, 2) NOT NULL DEFAULT 0.00,      -- مبلغ ثابت إضافي لكل معاملة إن وجد
    current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 15. جدول القيود اليومية العامة (General Journal Entries Header)
CREATE TABLE IF NOT EXISTS public.acc_journal_entries (
    id VARCHAR(36) PRIMARY KEY,
    entry_number VARCHAR(50) NOT NULL UNIQUE,
    entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
    doc_type VARCHAR(50) NOT NULL DEFAULT 'manual', -- 'manual', 'sale', 'purchase', 'payroll', 'expense', 'transfer'
    doc_reference VARCHAR(100) NULL,
    branch_id VARCHAR(50) NULL,
    cost_center_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
    narration TEXT NOT NULL,
    total_debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    total_credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    status VARCHAR(30) NOT NULL DEFAULT 'posted',
    created_by VARCHAR(100) NULL,
    posted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_balanced_entry CHECK (total_debit = total_credit)
);

CREATE INDEX IF NOT EXISTS idx_acc_entries_date ON public.acc_journal_entries(entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_acc_entries_branch ON public.acc_journal_entries(branch_id);
CREATE INDEX IF NOT EXISTS idx_acc_entries_doctype ON public.acc_journal_entries(doc_type);

-- 16. جدول تفاصيل وسطور القيود (Journal Entry Lines)
CREATE TABLE IF NOT EXISTS public.acc_journal_lines (
    id VARCHAR(36) PRIMARY KEY,
    entry_id VARCHAR(36) NOT NULL REFERENCES public.acc_journal_entries(id) ON DELETE CASCADE,
    account_id VARCHAR(36) NOT NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
    cost_center_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
    branch_id VARCHAR(50) NULL,
    line_desc TEXT NULL,
    debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_positive_amounts CHECK (debit >= 0 AND credit >= 0),
    CONSTRAINT chk_debit_or_credit CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS idx_acc_lines_entry ON public.acc_journal_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_acc_lines_account ON public.acc_journal_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_acc_lines_branch ON public.acc_journal_lines(branch_id);
CREATE INDEX IF NOT EXISTS idx_acc_lines_cc ON public.acc_journal_lines(cost_center_id);

-- 17. جدول الفترات والسنوات المالية (Fiscal Years)
CREATE TABLE IF NOT EXISTS public.acc_fiscal_years (
    id VARCHAR(36) PRIMARY KEY,
    year_name VARCHAR(50) NOT NULL UNIQUE,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    is_closed BOOLEAN NOT NULL DEFAULT false,
    closed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ==============================================================================
-- 18. إعدادات الأمان وسياسات الوصول (Row Level Security - RLS)
-- ==============================================================================
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_faces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_column_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archive_import_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl text;
BEGIN
    FOR tbl IN 
        SELECT tablename FROM pg_tables WHERE schemaname = 'public'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS "Allow Full Access" ON public.%I', tbl);
        EXECUTE format('CREATE POLICY "Allow Full Access" ON public.%I FOR ALL USING (true) WITH CHECK (true)', tbl);
    END LOOP;
END $$;

-- ==============================================================================
-- 13. إدراج الحالة الابتدائية مع الحفاظ التام على الإعدادات واللوائح في حال وجودها مسبقاً (DO NOTHING)
-- ==============================================================================
INSERT INTO public.app_settings (key_name, value_data, version, updated_at)
VALUES (
    'pharmacy-tracker-data',
    jsonb_build_object(
        'orgSettings', jsonb_build_object(
            'orgName', 'منظومة إدارة الموارد البشرية والرواتب',
            'logoUrl', '',
            'ownerUsername', 'owner',
            'ownerPassword', 'owner123',
            'adminUsername', 'admin',
            'adminPassword', '123',
            'payrollPayoutStartDay', 26,
            'payrollPayoutEndDay', 25,
            'payrollPayoutDay', 25,
            'ownerModificationLocks', jsonb_build_object(
                'lockEditSalary', false,
                'lockEditAllowances', false,
                'lockApproveLoans', false,
                'lockDirectBonusDeduction', false,
                'lockEditCutoffRules', false,
                'lockDeleteEmployee', true,
                'lockTerminateEmployee', false,
                'lockSuspendBiometric', false,
                'lockDeleteShifts', true,
                'lockEditPastShifts', false,
                'lockManualShiftEntry', false,
                'lockManageBranches', false,
                'lockManageJobs', false,
                'lockEditSystemPermissions', false,
                'lockApproveRequests', false,
                'lockApproveLeaves', false,
                'lockApprovePermissions', false,
                'lockApproveDisciplinaryPenalties', false,
                'lockApproveShiftSwaps', false,
                'lockApproveRosters', false,
                'lockApproveManualPunches', false,
                'lockApproveResignations', false,
                'lockApproveBonuses', false,
                'lockApproveComplaints', false,
                'lockRejectRequests', false,
                'lockDeleteRequests', false,
                'lockEditEvaluations', false,
                'lockDeletePenalties', false,
                'lockFactoryReset', true,
                'lockRestoreBackup', true,
                'lockChangeAdminCredentials', true,
                'lockEditOrgSettings', false
            ),
            'gmailConfig', jsonb_build_object(
                'enabled', true,
                'userEmail', '',
                'appPassword', '',
                'targetAdminEmail', '',
                'serviceUrl', 'https://script.google.com/macros/s/AKfycbzAHjkD2l2MvE5G6XLLj3jNM3k3B5e4SJ_kXdJtD2L-rUVUnh9BWlDSC0wCIqAk5syO/exec',
                'sendOnRequest', true,
                'sendOnDecision', true,
                'sendOnPenalty', true,
                'sendDailyDigest', true
            )
        ),
        'jobs', jsonb_build_array(
            jsonb_build_object('id', 'job_pharmacist', 'title', 'صيدلي', 'type', 'medical', 'isManagement', false),
            jsonb_build_object('id', 'job_pharmacy_manager', 'title', 'مدير صيدلية', 'type', 'medical', 'isManagement', true),
            jsonb_build_object('id', 'job_assistant_pharmacist', 'title', 'مساعد صيدلي', 'type', 'medical', 'isManagement', false),
            jsonb_build_object('id', 'job_cashier', 'title', 'كاشير', 'type', 'administrative', 'isManagement', false),
            jsonb_build_object('id', 'job_inventory_manager', 'title', 'أمين مخزن', 'type', 'administrative', 'isManagement', false),
            jsonb_build_object('id', 'job_delivery', 'title', 'مسؤول توصيل (طيار)', 'type', 'operational', 'isManagement', false),
            jsonb_build_object('id', 'job_general_manager', 'title', 'المدير العام / المالك', 'type', 'management', 'isManagement', true),
            jsonb_build_object('id', 'job_hr_manager', 'title', 'مدير الموارد البشرية', 'type', 'management', 'isManagement', true),
            jsonb_build_object('id', 'job_accountant', 'title', 'محاسب مالي', 'type', 'administrative', 'isManagement', false),
            jsonb_build_object('id', 'job_worker', 'title', 'خدمات معاونة / عامل', 'type', 'operational', 'isManagement', false)
        ),
        'branches', '[]'::jsonb,
        'employees', '[]'::jsonb,
        'shifts', '[]'::jsonb,
        'requests', '[]'::jsonb,
        'loans', '[]'::jsonb,
        'logs', '[]'::jsonb,
        'bylaws', jsonb_build_object(
            'gracePeriodMinutes', 15,
            'resetPeriodDays', 30,
            'latePenalties', jsonb_build_array(
                jsonb_build_object('occurrence', 1, 'action', 'تنبيه', 'deductionFraction', 0),
                jsonb_build_object('occurrence', 2, 'action', 'إنذار كتابي', 'deductionFraction', 0),
                jsonb_build_object('occurrence', 3, 'action', 'خصم ¼ يوم', 'deductionFraction', 0.25),
                jsonb_build_object('occurrence', 4, 'action', 'خصم ½ يوم', 'deductionFraction', 0.5),
                jsonb_build_object('occurrence', 5, 'action', 'خصم يوم', 'deductionFraction', 1.0)
            ),
            'earlyExitPenalties', jsonb_build_array(
                jsonb_build_object('occurrence', 1, 'action', 'إنذار', 'deductionFraction', 0),
                jsonb_build_object('occurrence', 2, 'action', 'خصم ¼ يوم', 'deductionFraction', 0.25),
                jsonb_build_object('occurrence', 3, 'action', 'خصم ½ يوم', 'deductionFraction', 0.5),
                jsonb_build_object('occurrence', 4, 'action', 'خصم يوم', 'deductionFraction', 1.0)
            ),
            'deductionOptions', jsonb_build_array(
                jsonb_build_object('label', 'تنبيه / إنذار', 'value', 0),
                jsonb_build_object('label', 'خصم ¼ يوم', 'value', 0.25),
                jsonb_build_object('label', 'خصم ½ يوم', 'value', 0.5),
                jsonb_build_object('label', 'خصم يوم كامل', 'value', 1.0),
                jsonb_build_object('label', 'خصم يومين', 'value', 2.0),
                jsonb_build_object('label', 'خصم ثلاث أيام', 'value', 3.0)
            )
        ),
        'approvalRules', jsonb_build_array(
            jsonb_build_object('id', 'rule_leave_over_3_days', 'requestType', 'long_leave', 'name', 'طلبات الإجازة أكثر من ثلاث أيام في الشهر', 'reqBranch', false, 'reqAdmin', true, 'requiresBranchManager', false, 'requiresSuperAdmin', true),
            jsonb_build_object('id', 'rule_salary_loan_high', 'requestType', 'loan', 'name', 'طلبات السلف المالية التي تتجاوز 50% من الراتب', 'reqBranch', false, 'reqAdmin', true, 'requiresBranchManager', false, 'requiresSuperAdmin', true),
            jsonb_build_object('id', 'rule_resignation_notice', 'requestType', 'resignation', 'name', 'طلبات الاستقالة وفسخ التعاقد', 'reqBranch', true, 'reqAdmin', true, 'requiresBranchManager', true, 'requiresSuperAdmin', true)
        )
    ),
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT (key_name) DO NOTHING;

-- ==============================================================================
-- 14. حماية الكوتة وإلغاء بث الجداول الكبيرة عبر Supabase Realtime Publication
-- لمنع استنزاف الـ Egress والـ Bandwidth عند تحديث الـ JSONB الضخم
-- ==============================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime DROP TABLE public.app_settings;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime DROP TABLE public.app_settings_backups;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END IF;
END $$;

-- ==============================================================================
-- 15. منظومة إدارة ومزامنة الطلبات المتقدمة فائقة الخفة (Ultra-Low Quota Requests & Delta Sync)
-- ==============================================================================

-- 15.1 جدول الطلبات العلائقي المركزي المنفصل
CREATE TABLE IF NOT EXISTS public.requests (
    id VARCHAR(36) PRIMARY KEY,
    idempotency_key VARCHAR(64) UNIQUE NOT NULL,
    request_type VARCHAR(50) NOT NULL,
    employee_id VARCHAR(100) NOT NULL,
    employee_name VARCHAR(255) NULL,
    employee_code VARCHAR(50) NULL,
    branch_id VARCHAR(50) NOT NULL,
    department_id VARCHAR(50) NULL,
    target_role VARCHAR(50) NOT NULL DEFAULT 'admin',
    priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL',
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    change_sequence BIGSERIAL UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    queued_at TIMESTAMPTZ NULL,
    sent_at TIMESTAMPTZ NULL,
    delivered_at TIMESTAMPTZ NULL,
    received_at TIMESTAMPTZ NULL,
    read_at TIMESTAMPTZ NULL,
    acknowledged_at TIMESTAMPTZ NULL,
    completed_at TIMESTAMPTZ NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ NULL,
    deleted_by VARCHAR(100) NULL
);

CREATE INDEX IF NOT EXISTS idx_requests_emp ON public.requests(employee_id);
CREATE INDEX IF NOT EXISTS idx_requests_branch ON public.requests(branch_id);
CREATE INDEX IF NOT EXISTS idx_requests_status ON public.requests(status);
CREATE INDEX IF NOT EXISTS idx_requests_type ON public.requests(request_type);
CREATE INDEX IF NOT EXISTS idx_requests_priority ON public.requests(priority);
CREATE INDEX IF NOT EXISTS idx_requests_seq ON public.requests(change_sequence ASC);
CREATE INDEX IF NOT EXISTS idx_requests_created ON public.requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_idemp ON public.requests(idempotency_key);

-- 15.2 جدول تاريخ وتتبع حركات وحالات الطلب (Audit Trail & State Machine)
CREATE TABLE IF NOT EXISTS public.request_status_history (
    id BIGSERIAL PRIMARY KEY,
    request_id VARCHAR(36) NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
    from_status VARCHAR(30) NULL,
    to_status VARCHAR(30) NOT NULL,
    actor_id VARCHAR(100) NOT NULL,
    actor_name VARCHAR(255) NULL,
    actor_role VARCHAR(50) NOT NULL,
    comment TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_req_hist_req ON public.request_status_history(request_id);

-- 15.3 جدول تأكيدات وإشعارات الاستلام والتسليم (Acknowledgements)
CREATE TABLE IF NOT EXISTS public.request_acknowledgements (
    id BIGSERIAL PRIMARY KEY,
    request_id VARCHAR(36) NOT NULL REFERENCES public.requests(id) ON DELETE CASCADE,
    user_id VARCHAR(100) NOT NULL,
    device_id VARCHAR(100) NOT NULL,
    ack_type VARCHAR(30) NOT NULL, -- 'DELIVERED', 'READ', 'ACKNOWLEDGED'
    timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_req_ack_req_user ON public.request_acknowledgements(request_id, user_id);

-- 15.4 جدول تتبع التغييرات التزايدية (Monotonic Delta Change Log)
CREATE TABLE IF NOT EXISTS public.change_log (
    sequence BIGSERIAL PRIMARY KEY,
    entity_type VARCHAR(50) NOT NULL,
    entity_id VARCHAR(100) NOT NULL,
    branch_id VARCHAR(50) NULL,
    operation VARCHAR(20) NOT NULL, -- 'INSERT', 'UPDATE', 'DELETE'
    delta_payload JSONB NULL,
    actor_id VARCHAR(100) NULL,
    correlation_id VARCHAR(64) NULL,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_change_log_seq ON public.change_log(sequence ASC);
CREATE INDEX IF NOT EXISTS idx_change_log_branch_seq ON public.change_log(branch_id, sequence ASC);
CREATE INDEX IF NOT EXISTS idx_change_log_entity ON public.change_log(entity_type, entity_id);

-- 15.5 صندوق استلام السيرفر لمنع التكرار (Server Inbox & Deduplication)
CREATE TABLE IF NOT EXISTS public.server_inbox (
    id BIGSERIAL PRIMARY KEY,
    client_operation_id VARCHAR(100) NOT NULL,
    idempotency_key VARCHAR(64) UNIQUE NOT NULL,
    device_id VARCHAR(100) NOT NULL,
    user_id VARCHAR(100) NOT NULL,
    operation_type VARCHAR(50) NOT NULL,
    payload JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at TIMESTAMPTZ NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PROCESSED',
    error_message TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_server_inbox_idemp ON public.server_inbox(idempotency_key);

-- 15.6 جدول حالة ومؤشر مزامنة الأجهزة (Sync State per Device)
CREATE TABLE IF NOT EXISTS public.sync_state (
    device_id VARCHAR(100) NOT NULL,
    user_id VARCHAR(100) NOT NULL,
    branch_id VARCHAR(50) NULL,
    last_server_cursor BIGINT NOT NULL DEFAULT 0,
    last_successful_sync TIMESTAMPTZ NULL,
    last_attempted_sync TIMESTAMPTZ NULL,
    sync_status VARCHAR(30) NOT NULL DEFAULT 'IDLE',
    error_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id, user_id)
);

-- 15.7 طابور العمليات المتعثرة (Dead Letter Queue)
CREATE TABLE IF NOT EXISTS public.dead_letter_operations (
    id BIGSERIAL PRIMARY KEY,
    operation_id VARCHAR(100) NOT NULL,
    device_id VARCHAR(100) NULL,
    user_id VARCHAR(100) NULL,
    operation_type VARCHAR(50) NOT NULL,
    payload JSONB NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 1,
    last_error TEXT NOT NULL,
    first_failed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_failed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 15.8 تريجر تسجيل التغييرات التلقائي في change_log
CREATE OR REPLACE FUNCTION public.fn_requests_change_tracker()
RETURNS TRIGGER AS $$
DECLARE
    op VARCHAR(20);
    rec RECORD;
BEGIN
    IF (TG_OP = 'DELETE') THEN
        op := 'DELETE';
        rec := OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        op := 'UPDATE';
        rec := NEW;
    ELSE
        op := 'INSERT';
        rec := NEW;
    END IF;

    INSERT INTO public.change_log (
        entity_type, entity_id, branch_id, operation, delta_payload, timestamp
    ) VALUES (
        'request',
        rec.id,
        rec.branch_id,
        op,
        row_to_json(rec)::jsonb,
        CURRENT_TIMESTAMP
    );

    RETURN rec;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_requests_changelog ON public.requests;
CREATE TRIGGER trg_requests_changelog
AFTER INSERT OR UPDATE OR DELETE ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.fn_requests_change_tracker();

-- 15.9 دالة ترحيل الطلبات السابقة من app_settings دون فقدان أي بيانات (Zero Data Loss)
CREATE OR REPLACE FUNCTION public.migrate_legacy_requests_from_app_settings()
RETURNS INTEGER AS $$
DECLARE
    state_json JSONB := NULL;
    req_item JSONB;
    inserted_count INTEGER := 0;
    req_id VARCHAR(100);
    req_idemp VARCHAR(191);
    col_name TEXT;
BEGIN
    BEGIN
        SELECT column_name INTO col_name
        FROM information_schema.columns 
        WHERE table_schema = 'public' 
          AND table_name = 'app_settings' 
          AND column_name IN ('key_name', 'key')
        ORDER BY CASE WHEN column_name = 'key_name' THEN 1 ELSE 2 END
        LIMIT 1;

        IF col_name IS NOT NULL THEN
            EXECUTE format('SELECT value_data FROM public.app_settings WHERE %I = ''pharmacy-tracker-data'' LIMIT 1', col_name)
            INTO state_json;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        state_json := NULL;
    END;

    IF state_json IS NULL OR NOT (state_json ? 'requests') THEN
        RETURN 0;
    END IF;

    FOR req_item IN SELECT jsonb_array_elements(state_json->'requests')
    LOOP
        BEGIN
            req_id := SUBSTRING(COALESCE(req_item->>'id', gen_random_uuid()::text) FROM 1 FOR 100);
            req_idemp := SUBSTRING(COALESCE(req_item->>'idempotency_key', 'legacy_' || req_id) FROM 1 FOR 191);

            INSERT INTO public.requests (
                id,
                idempotency_key,
                request_type,
                employee_id,
                employee_name,
                employee_code,
                branch_id,
                department_id,
                target_role,
                priority,
                status,
                payload,
                created_at,
                updated_at
            ) VALUES (
                req_id,
                req_idemp,
                SUBSTRING(COALESCE(req_item->>'type', req_item->>'requestType', 'general') FROM 1 FOR 100),
                SUBSTRING(COALESCE(req_item->>'employeeId', req_item->>'empId', 'unknown') FROM 1 FOR 100),
                SUBSTRING(req_item->>'employeeName' FROM 1 FOR 255),
                SUBSTRING(req_item->>'employeeCode' FROM 1 FOR 100),
                SUBSTRING(COALESCE(req_item->>'branchId', 'BR01') FROM 1 FOR 100),
                SUBSTRING(req_item->>'departmentId' FROM 1 FOR 100),
                SUBSTRING(COALESCE(req_item->>'targetRole', 'admin') FROM 1 FOR 100),
                SUBSTRING(COALESCE(req_item->>'priority', 'NORMAL') FROM 1 FOR 50),
                SUBSTRING(COALESCE(req_item->>'status', 'PENDING') FROM 1 FOR 50),
                req_item,
                COALESCE((req_item->>'createdAt')::timestamptz, CURRENT_TIMESTAMP),
                COALESCE((req_item->>'updatedAt')::timestamptz, CURRENT_TIMESTAMP)
            )
            ON CONFLICT (idempotency_key) DO NOTHING;

            IF FOUND THEN
                inserted_count := inserted_count + 1;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END LOOP;

    RETURN inserted_count;
END;
$$ LANGUAGE plpgsql;

-- 15.10 تفعيل RLS على الجداول الجديدة
ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dead_letter_operations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl text;
    new_tables text[] := ARRAY[
        'requests', 'request_status_history', 'request_acknowledgements', 
        'change_log', 'server_inbox', 'sync_state', 'dead_letter_operations'
    ];
BEGIN
    FOREACH tbl IN ARRAY new_tables
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS "Allow Authenticated Access" ON public.%I', tbl);

-- ==============================================================================
-- 16. جداول منظومة أجهزة البصمة الحيوية اللحظية (Biometric Terminals / ADMS)
-- ==============================================================================

-- 16.1 جدول أجهزة البصمة المتصلة بالسحابة
CREATE TABLE IF NOT EXISTS public.biometric_devices (
    id VARCHAR(36) PRIMARY KEY,
    device_name VARCHAR(100) NOT NULL,
    serial_number VARCHAR(100) NOT NULL UNIQUE,
    branch_id VARCHAR(50) NULL,
    branch_name VARCHAR(100) NULL,
    ip_address VARCHAR(45) NULL,
    protocol VARCHAR(20) NOT NULL DEFAULT 'ADMS',
    status VARCHAR(20) NOT NULL DEFAULT 'ONLINE',
    last_heartbeat TIMESTAMPTZ NULL,
    firmware_version VARCHAR(50) NULL,
    device_type VARCHAR(50) DEFAULT 'MB20',
    settings JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_biometric_dev_serial ON public.biometric_devices (serial_number);
CREATE INDEX IF NOT EXISTS idx_biometric_dev_branch ON public.biometric_devices (branch_id);

-- 16.2 جدول سجلات البصمة الخام اللحظية (Immutable Event Stream)
CREATE TABLE IF NOT EXISTS public.biometric_raw_punches (
    id BIGSERIAL PRIMARY KEY,
    device_serial VARCHAR(100) NOT NULL,
    device_user_pin VARCHAR(50) NOT NULL,
    punch_time TIMESTAMPTZ NOT NULL,
    verify_type VARCHAR(30) DEFAULT 'FINGERPRINT',
    raw_punch_state SMALLINT DEFAULT 0,
    employee_id VARCHAR(100) NULL,
    employee_name VARCHAR(255) NULL,
    branch_id VARCHAR(50) NULL,
    action_type VARCHAR(50) NULL,
    process_status VARCHAR(30) NOT NULL DEFAULT 'PROCESSED',
    process_notes TEXT NULL,
    raw_payload TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_raw_punches_dev_time ON public.biometric_raw_punches (device_serial, punch_time DESC);
CREATE INDEX IF NOT EXISTS idx_raw_punches_emp ON public.biometric_raw_punches (employee_id);
CREATE INDEX IF NOT EXISTS idx_raw_punches_status ON public.biometric_raw_punches (process_status);

-- 16.3 جدول ربط بصمات وأرقام PIN الموظفين بالأجهزة
CREATE TABLE IF NOT EXISTS public.employee_biometric_profiles (
    id VARCHAR(36) PRIMARY KEY,
    employee_id VARCHAR(100) NOT NULL UNIQUE,
    device_user_pin VARCHAR(50) NOT NULL UNIQUE,
    card_rfid VARCHAR(50) NULL,
    privilege VARCHAR(20) DEFAULT 'USER',
    notes TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_emp_bio_pin ON public.employee_biometric_profiles (device_user_pin);


