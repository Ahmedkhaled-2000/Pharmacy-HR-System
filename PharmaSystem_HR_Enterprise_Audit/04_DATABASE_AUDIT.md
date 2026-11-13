# 🗄️ التدقيق الشامل لقاعدة البيانات والعلاقات
## 04_DATABASE_AUDIT.md — الفحص الهيكلي العميق لقواعد البيانات (PostgreSQL 16 & Supabase)

---

### 1. ملخص البنية والبيئة التشغيلية لقواعد البيانات

| الخاصية | الواقع المكتشف بالأدلة البرمجية | التقييم الهندسي والملاحظات |
| :--- | :--- | :--- |
| **محرك قاعدة البيانات الأساسي** | **PostgreSQL 16-Alpine** داخل حاوية Docker على VPS المحلي (`127.0.0.1:5432`). | مضبوط بذاكرة مؤقتة ممتازة (`shared_buffers=2048MB`, `effective_cache_size=5120MB`). |
| **محرك قاعدة البيانات الاحتياطي/السحابي** | **Supabase PostgreSQL** على المضيف `aws-0-eu-west-2.pooler.supabase.com` المنفذ `6543`. | يعمل بنمط Transaction Pooler؛ مهيأ للنسخ الاحتياطي السحابي والطوارئ. |
| **إجمالي الجداول المعرفة بالنظام** | **79 جدولاً علائقياً رسمياً** مقسمة هيكلياً إلى 7 نطاقات وظيفية مستقلة (System Scopes). | انظر `server/backup-engine.js:33`. |
| **إدارة حوض الاتصالات (Connection Pool)** | مكتبة `pg.Pool` (Node.js) مع إعدادات: `max: 30`, `idleTimeout: 30000ms`, `connTimeout: 8000ms`. | كافية للأحمال العادية، ولكنها قد تختنق عند تدفق آلاف بصمات ADMS المتزامنة. |
| **مخزن الحالة الهجين** | جدول `public.app_settings` يخزن مستند JSONB هائل الحجم بحقل `value_data`. | مزود بفهرس `GIN (value_data)`، ولكنه يمثل نقطة اختناق كتابة هائلة. |

---

### 2. تدقيق الجداول ونطاقات النظام الـ 7 (The 7 Database Scopes Audit)

#### النطاق الأول: الموارد البشرية وشؤون الموظفين (HR Scope - 10 جداول)
1. `app_settings`: المخزن العام للحالة (JSONB).
   - **التقييم:** مفهرس بـ `idx_app_settings_val_gin`، لكن الكتابة المتكررة عليه تسبب Bloat ضخم في جداول PostgreSQL و WAL logs.
2. `requests`: جدول الطلبات السريعة للعميل.
   - **التقييم:** يمتلك `idx_requests_idempotency_key UNIQUE`، و `idx_requests_status`. ممتاز، ولكنه يعاني من نقص القيود المرجعية `FOREIGN KEY` مع جدول الموظفين الفعلي.
3. `request_status_history`: جدول تاريخ تدقيق انتقالات الحالات.
   - **التقييم:** ممتاز للرقابة والتتبع، لكنه لا يحوي قيد منع الحذف المتتالي أو التعديل (Append-Only Table).
4. `request_acknowledgements`: توثيق علم الموظف بالقرارات.
5. `employee_faces`: بصمات الوجه الرقمية المشفرة (128-d descriptor).
6. `app_versions`: مانيفست تحديثات التطبيقات والنسخ الإجبارية.
7. `devices`: الأجهزة المتصلة وحالات التنشيط / الحظر / المسح عن بُعد.
8. `sync_logs`: سجل عمليات المزامنة والتوقيت وعناوين IP.
9. `audit_logs`: سجل التدقيق الأمني للعمليات الإدارية الحساسة.
10. `change_log`: سجل التغييرات والترقيات البرمجية.

#### النطاق الثاني: الحركات الحيوية وأجهزة البصمة (Biometric ADMS Scope - 8 جداول)
- `biometric_devices`: ماكينات البصمة وسيريال كل ماكينة وفروعها وتوقيت آخر نبضة.
- `biometric_raw_punches`: الحركات الخام للبصمات كما ترد من ماكينات ZKTeco عبر مسار `/cdata`.
  - **ملاحظة إيجابية:** مسجل بها `punch_time`, `action_type`, `verify_type`, `device_sn`.
  - **ملاحظة حرجة:** يجب التأكد من وجود فهرس مركب `(device_sn, pin, punch_time)` لمنع تكرار تسجيل نفس البصمة عند إعادة إرسال الجهاز لحزم البيانات.
- `biometric_device_users`: مستخدمي الماكينات المسجلين عتادياً.
- `biometric_templates`: قوالب البصمات الحيوية (بصمات أصابع ووجوه).
- `biometric_device_commands`: أوامر الأجهزة المعلقة (`DATA USER`, `INFO`, `REBOOT`).
- `employee_branch_pins`: أرقام PIN المعتمدة لكل موظف بكل فرع.
- `employee_biometric_profiles`: البروفايلات الحيوية الموحدة.
- `biometric_dispatch_logs`: سجلات ترحيل البصمات بين الفروع.

#### النطاق الثالث: المالية ودفتر الحسابات العام (Accounting Scope - 5 جداول)
- `acc_accounts`: دليل الحسابات الشجري.
  - **ملاحظة إيجابية:** قيد مرجعي ذاتي `parent_id REFERENCES acc_accounts(id) ON DELETE RESTRICT` لمنع حذف حساب رئيسي تحته حسابات فرعية.
- `acc_cost_centers`: مراكز التكلفة المرتبطة بالفروع.
- `acc_treasuries`: الخزائن النقدية وحسابات البنوك وبوابات الدفع.
- `acc_journal_entries`: قيود اليومية المحاسبية.
  - **ميزة معمارية قوية:** قيد التحقق الصارم لتوازن القيد:
    `CONSTRAINT chk_balanced_entry CHECK (total_debit = total_credit)`
- `acc_journal_lines`: أسطر القيود اليومية (المدين والدائن).
  - مفهرسة ومقيدة بـ `ON DELETE CASCADE` مع القيد الرئيسي.

#### النطاق الرابع: النواقص والمشتريات (Outstock Scope - 32 جدولاً)
- يشمل منظومة سلاسل الإمداد المتكاملة: `outstock_orders`, `outstock_medications`, `outstock_suppliers`, `outstock_branches`, `outstock_branch_stock`.
- يمتاز بفهارس دقيقة على الأسعار، والربط بالكتالوج الدوائي الموحد.

#### النطاق الخامس: المخازن والمستودعات والباركود (Inventory & Stock Scope)
- تديره `server/stock-manager.js`: حركات المخزون، التحويلات بين الفروع، تواريخ الصلاحية، ودفعات التشغيل (Batches).

#### النطاق السادس: الأرشيف الذكي والوثائق (Archive Scope - 7 جداول)
- `archive_invoices`, `archive_invoice_items`, `archive_suppliers`, `archive_employees` وغيرها، مسؤولة عن أرشفة فواتير الأدوية وتحليلها بالذكاء الاصطناعي.

#### النطاق السابع: منصة إدارة المشتركين والشركات (SaaS Scope - 16 جدولاً)
- `system_companies`, `system_plans`, `system_mobile_devices`, `system_invoices`, `system_support_tickets`.
- تضمن العزل التام للمؤسسات المتعددة وحظر الأجهزة المسروقة أو المنتهية اشتراكاتها.

---

### 3. الثغرات الهيكلية المكتشفة في قاعدة البيانات (Identified Database Vulnerabilities)

#### أ. فجوة القيود المرجعية (Missing Foreign Key Constraints)
- جدول `public.requests` يحتوي على أعمدة `employee_id` و `branch_id` ولكنها معرفة كـ `VARCHAR` مجردة بدون `FOREIGN KEY REFERENCES employees(id)`.
- **الخطر:** إمكانية بقاء طلبات يتيمة (Orphaned Requests) في حال تعديل أو حذف كود الموظف، مما يسبب أخطاء في شاشات التقارير.

#### ب. غياب القفل على مستوى الصف (Absence of Row-Level Locking)
- عند جلب السجلات لتحديثها (مثل فحص حالة الطلب أو تعديل رصيد الخزينة)، يتم استخدام `SELECT ... LIMIT 1` بدلاً من `SELECT ... FOR UPDATE`.
- **الخطر:** إذا دخل طلبان متزامنان لاعتماد نفس الإجازة أو الصرف من نفس الخزينة، يقرأ الطرفان نفس الحالة الابتدائية، ويحدث ما يعرف بـ **Double Spending / Double Approval**.

#### ج. تضخم حقل JSONB وغياب التقسيم (Table Bloat & JSONB Vacuuming)
- جدول `app_settings` يتعرض لعمليات `UPDATE` مكثفة (أحياناً عدة مرات كل دقيقة).
- محرك MVCC في PostgreSQL ينشئ نسخة جديدة من السطر (Dead Tuple) عند كل تحديث.
- عدم تفعيل إعدادات `autovacuum` مكثفة على هذا الجدول تحديداً يسبب زيادة حجم ملف قاعدة البيانات على القرص وبطء استعلامات الـ Read.

---

### 4. حزمة التحسينات والتوصيات الإلزامية لقاعدة البيانات (Database Action Plan)

1. **إضافة قيود المفاتيح الأجنبية الآمنة:**
   ```sql
   -- ربط سجلات البصمات والطلبات بالموظفين والفروع مع منع الحذف العرضي
   ALTER TABLE public.requests 
   ADD CONSTRAINT fk_requests_branch 
   FOREIGN KEY (branch_id) REFERENCES public.outstock_branches(id) ON DELETE RESTRICT;
   ```

2. **تدريع منع تكرار البصمات (Idempotent Raw Punches Constraint):**
   ```sql
   -- منع إدخال نفس بصمة الموظف على نفس الماكينة في نفس الثانية
   CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_punches_dedupe 
   ON public.biometric_raw_punches (device_sn, pin, punch_time);
   ```

3. **ضبط إعدادات الأوتوفاكيوم (Autovacuum Tuning for Hot Tables):**
   ```sql
   ALTER TABLE public.app_settings SET (
       autovacuum_vacuum_scale_factor = 0.02,
       autovacuum_vacuum_threshold = 50,
       autovacuum_vacuum_cost_limit = 1000
   );
   ```

4. **إضافة فهارس تغطية للاستعلامات الأكثر تكراراً:**
   - فهرس مركب على `shifts (employee_id, date DESC)`.
   - فهرس مركب على `requests (employee_id, status, created_at DESC)`.
   - فهرس جزئي للطلبات المعلقة فقط:
     `CREATE INDEX idx_requests_active_pending ON public.requests (branch_id, created_at DESC) WHERE status = 'PENDING';`
