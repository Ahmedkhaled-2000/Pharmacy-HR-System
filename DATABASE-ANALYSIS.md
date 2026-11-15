# تحليل وتدقيق قواعد البيانات والعلاقات (Database Analysis & Schema Specification)

**وثيقة رقم:** `PS-DB-SPEC-2026-001`  
**تاريخ التحليل:** 15 نوفمبر 2026  
**النطاق:** تحليل قاعدة بيانات Supabase PostgreSQL وقاعدة بيانات SQLite المحلية للديسكتوب  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. مخطط قاعدة البيانات السحابية المركزية (PostgreSQL / Supabase)

### 1.1 جداول الحالة وبيانات الموارد البشرية (Core JSONB & Biometrics)
* **`public.app_settings`:**
  - `key_name` (VARCHAR(191) PK): المفتاح الأساسي مثل `'pharmacy-tracker-data'` لحفظ شجرة الموظفين والرواتب والورديات.
  - `value_data` (JSONB): بيانات الحالة المجمعة، مفهرسة عبر GIN Index (`idx_app_settings_val_gin`).
  - `version` (INT): رقم إصدار الحالة لمنع التعديل المتزامن (Optimistic Concurrency).
  - `updated_at` (TIMESTAMPTZ): وقت آخر تحديث ذري.
* **`public.employee_faces`:**
  - `employee_id` (VARCHAR(100) PK): كود أو معرف الموظف.
  - `descriptor` (JSONB): مصفوفة معاملات الوجه (512-dimensional float array).
  - `hand_descriptor` (JSONB): بصمة الكف التكميلية.
  - `biometric_type` (VARCHAR(50)): نوع البصمة.
  - `updated_at` (TIMESTAMPTZ).
* **`public.sync_logs`:**
  - `id` (BIGSERIAL PK), `action_type`, `entity_key`, `version`, `client_ip`, `created_at`.

### 1.2 جداول منظومة النواقص والمشتريات (Out of Stock Relational Schema)
* **`public.outstock_users`:** مستخدمو النواقص والمشتريات (`id`, `username`, `password`, `role`, `branch_id`).
* **`public.outstock_branches`:** بيانات الفروع المستهدفة وأرقام واتساب المخصصة.
* **`public.outstock_customers`:** سجل العملاء، مفهرس برقم الواتساب الفريد (`whatsapp_phone UNIQUE`).
* **`public.outstock_orders`:** طلبات النواقص الرئيسية (`id`, `order_number UNIQUE`, `branch_id`, `customer_id`, `total_amount`, `paid_amount`, `order_status`, `barcode_data`).
* **`public.outstock_order_items`:** بنود الأدوية بالطلب (`id`, `order_id FK`, `medication_name`, `quantity`, `unit_price`, `item_status`).
* **`public.outstock_deficiencies`:** أدوية النواقص وسجل نقص السوق المرتبط بالعميل.
* **`public.outstock_branch_stock`:** رصيد أصناف النواقص المستلمة بالفرع (`branch_id`, `medication_name`, `available_quantity`).
* **`public.eda_drugeye_catalog`:** كتالوج الأدوية الرسمي (50,000+ صنف، الاسم التجاري، المادة الفعالة، السعر، والباركود الدولي).

---

## 2. مخطط قاعدة البيانات المحلية لتطبيق الديسكتوب (Local SQLite Schema)

تعمل قاعدة بيانات SQLite محلياً في المسار: `%LocalAppData%\PharmaSystem\local_cache.db` وتتضمن:

```sql
-- 1. جدول طابور العمليات غير المتزامنة (Durable Outbox Queue)
CREATE TABLE IF NOT EXISTS OutboxOperations (
    OperationId TEXT PRIMARY KEY,               -- UUID v4
    EntityType TEXT NOT NULL,                   -- 'SalesOrder', 'ShortageOrder', 'AttendancePunch', 'StockTransfer'
    ActionType TEXT NOT NULL,                   -- 'CREATE', 'UPDATE', 'DELETE'
    PayloadJson TEXT NOT NULL,                  -- Serialized Entity JSON
    IdempotencyKey TEXT NOT NULL UNIQUE,        -- SHA-256 Hash لمنع التكرار نهائياً
    CreatedAtUtc TEXT NOT NULL,                 -- ISO 8601 UTC
    Status TEXT NOT NULL DEFAULT 'Pending',     -- 'Pending', 'Syncing', 'Synced', 'Failed', 'Conflict'
    RetryCount INTEGER NOT NULL DEFAULT 0,
    LastAttemptAtUtc TEXT NULL,
    ErrorMessage TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_status_date ON OutboxOperations (Status, CreatedAtUtc);

-- 2. جدول الموظفين المحفوظين محلياً للتشغيل دون إنترنت
CREATE TABLE IF NOT EXISTS LocalEmployees (
    EmployeeId TEXT PRIMARY KEY,
    Code TEXT NOT NULL,
    FullName TEXT NOT NULL,
    BranchId TEXT NOT NULL,
    JobTitle TEXT NOT NULL,
    BaseSalary REAL NOT NULL,
    HashedPin TEXT NULL,
    IsActive INTEGER NOT NULL DEFAULT 1,
    UpdatedAtUtc TEXT NOT NULL
);

-- 3. جدول بصمات الوجه المحلية للتعرف الفوري دون اتصال
CREATE TABLE IF NOT EXISTS LocalFaceDescriptors (
    EmployeeId TEXT PRIMARY KEY,
    DescriptorFloats BLOB NOT NULL,             -- 512 Floats (2048 bytes) للتنفيذ فائق السرعة بالذاكرة
    UpdatedAtUtc TEXT NOT NULL,
    FOREIGN KEY (EmployeeId) REFERENCES LocalEmployees(EmployeeId) ON DELETE CASCADE
);

-- 4. جدول كتالوج الأدوية المدمج (EDA DrugEye Catalog)
CREATE TABLE IF NOT EXISTS LocalMedicationCatalog (
    Id TEXT PRIMARY KEY,
    TradeName TEXT NOT NULL,
    GenericName TEXT NULL,
    Barcode TEXT NULL,
    PublicPrice REAL NOT NULL,
    Manufacturer TEXT NULL,
    DosageForm TEXT NULL,
    IsActive INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_med_name ON LocalMedicationCatalog (TradeName);
CREATE INDEX IF NOT EXISTS idx_med_barcode ON LocalMedicationCatalog (Barcode);
```

---

## 3. استراتيجية سلامة البيانات والتحويل (Data Integrity Strategy)

1. **الذرية الكاملة (ACID Transactions):** لا يتم اعتماد أي فاتورة مبيعات أو أمر نقص محلياً إلا بعد نجاح كتابتها في جدول الكيان وجدول الـ `OutboxOperations` داخل نفس معاملة SQLite (`db.Database.BeginTransaction()`).
2. **منع التكرار (Idempotency):** توليد `IdempotencyKey` من (معرف الفرع + معرف المستخدم + التوقيت بالمللي ثانية + رقم تسلسلي عشوائي) يمنع معالجة نفس العملية مرتين على السيرفر المركزي حتى لو أُعيد إرسالها عدة مرات بسبب تقطع الشبكة.
