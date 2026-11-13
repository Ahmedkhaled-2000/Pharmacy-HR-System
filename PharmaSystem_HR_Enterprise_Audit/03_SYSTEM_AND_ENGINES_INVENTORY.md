# 📋 جرد وتقييم الأنظمة والمحركات الحالية
## 03_SYSTEM_AND_ENGINES_INVENTORY.md — الفحص الهيكلي التفصيلي لمحركات المنظومة (22 محركاً)

---

### 1. جدول الحصر والتقييم الشامل لمحركات المنظومة (Executive Engines Matrix)

| # | اسم المحرك (Engine Name) | الملفات والمكونات الأساسية | الحالة التشغيلية الفعلية | درجة النضج | الأولوية |
| :- | :--- | :--- | :--- | :-: | :-: |
| **1** | **HR Core Engine** | `src/context/DataContext.jsx`, `src/utils/stateMerger.js` | 🟡 يعمل جزئياً (تضارب في دمج الـ State) | 6.5/10 | P1 |
| **2** | **Employee Management** | `src/components/employees/*`, `server/hr-backend.js` | 🟢 يعمل بكفاءة مع حماية من المسح العرضي | 8.0/10 | P3 |
| **3** | **Requests Engine** | `src/components/requests/*`, `src/utils/requestLifecycle.js` | 🟡 يعمل جزئياً (ازدواجية الجدول والمصفوفة) | 6.0/10 | P0 |
| **4** | **Approval Workflow** | `src/components/approvals/*`, `server/hr-backend.js:3174` | 🔴 يعاني من خلل (غياب الذرية وارتداد الموافقات) | 4.5/10 | P0 |
| **5** | **Leave Management** | `src/components/leaves/*`, `src/utils/formatters.js` | 🟡 يعمل جزئياً (حساب الأرصدة بدون قيود قاعدة بيانات) | 6.5/10 | P1 |
| **6** | **Attendance & Biometric** | `server/biometric-manager.js`, `src/components/attendance/*` | 🟢 متقدم جداً (دعم ADMS، ليلية، وسرعة فائقة) | 8.5/10 | P1 |
| **7** | **Permissions & RBAC** | `src/utils/permissionUtils.js`, `server/hr-backend.js:144` | 🟠 يحتاج إعادة تصميم (تساهل في بعض ترويسات API) | 5.5/10 | P0 |
| **8** | **Payroll Engine** | `src/utils/unifiedPayrollEngine.js`, `PayrollModule.jsx` | 🟢 ممتاز (معيار الصيدليات المعتمد /26 وتدقيق 100%) | 9.0/10 | P2 |
| **9** | **Notifications Engine** | `src/context/NotificationContext.jsx`, `whatsapp-server.js` | 🟡 يعمل بكفاءة ولكن بدون Transactional Outbox | 7.0/10 | P1 |
| **10** | **Reporting Engine** | `src/components/finance/*`, `src/utils/excelExport.js` | 🟢 يعمل بكفاءة (تصدير Excel وطباعة حرارية) | 8.0/10 | P3 |
| **11** | **Authentication Engine** | `src/context/AuthContext.jsx`, `server/hr-backend.js:115` | 🟡 يعمل جزئياً (توكنات JWT مخصصة بدون جلسات ملغاة) | 7.0/10 | P1 |
| **12** | **Multi-Tenant Engine** | `server/saas-manager.js`, `server/hr-backend.js:170` | 🟢 متقدم (عزل الشركات عبر الدومينات والمفاتيح) | 8.0/10 | P2 |
| **13** | **Synchronization Engine**| `src/utils/syncEngine.js`, `src/utils/offlineSync.js` | 🟡 يعمل بكفاءة عالية أوفلاين لكن يفتقر لـ OCC | 7.5/10 | P0 |
| **14** | **Realtime Socket Engine** | `src/utils/socketClient.js`, `server/hr-backend.js:358` | 🟢 فائق السرعة (< 5ms عبر Socket.IO) | 8.5/10 | P2 |
| **15** | **Cache Engine** | `ioredis 6.0`, `server/hr-backend.js:460`, `api/db.php` | 🟢 سريع جداً (< 1ms في Redis) لكن يعاني من Stale Reads | 7.5/10 | P1 |
| **16** | **Background Jobs** | `payroll-loans-daemon.js`, `server/hr-backend.js:6696` | 🟡 يعمل جزئياً (معتمد على setInterval في العملية) | 6.0/10 | P2 |
| **17** | **Scheduler & Egypt Time**| `server/egypt-time.js`, `src/utils/timeEngine.js` | 🟢 ممتاز ومحصن ضد فروق التوقيت والتوقيت الصيفي | 9.5/10 | P4 |
| **18** | **Audit & APM Engine** | `server/error-sentinel.js`, `code-server-auditor.js` | 🟢 متقدم جداً (Falcon Sentinel + Breadcrumbs) | 8.5/10 | P2 |
| **19** | **File & Attachments** | `public.app_attachments`, `autoExtractStateAttachments` | 🟢 عزل الصور وقواعد Base64 من الـ JSONB بنجاح | 8.0/10 | P3 |
| **20** | **Search & Catalog** | `server/eda-drugeye-catalog.js`, `activeIngredientsHelper`| 🟢 يعمل بكفاءة للكتالوج الدوائي | 8.0/10 | P4 |
| **21** | **Integration Engine** | `server/whatsapp-server.js`, `drive_script.gs` | 🟡 يعمل لكنه معرض لانقطاع Baileys و Google Quota | 6.5/10 | P2 |
| **22** | **Data Export / Import** | `src/utils/archiveExcelParser.js`, `printHelper.js` | 🟢 ممتاز (تحليل فواتير ومطابقة أعمدة ذكية) | 8.5/10 | P3 |

---

### 2. الفحص الهندسي المعمق لأهم 6 محركات استراتيجية

#### 1. محرك مسار الموافقات (Approval Workflow Engine)
- **الملفات الأساسية:** `src/components/approvals/ApprovalCenterModule.jsx`, `src/utils/apiClient.js:643`, `server/hr-backend.js:3174-3400`.
- **الواجهات والمسارات:** `POST /api/requests/decide`, `POST /api/request/decide`.
- **الجداول المستخدمة:** `public.requests`, `public.request_status_history`, بالإضافة إلى مصفوفات `requests`, `leaveRequests`, `loans`, `shiftSwaps` داخل `public.app_settings`.
- **المعاملات والتزامن:** **غير ذري (Non-Atomic)**. يقوم الخادم بتحديث سطر جدول `requests`، ثم يجلب `app_settings` كاملاً للذاكرة، ويعدل المصفوفة محلياً، ثم يكتب المستند بالكامل في قاعدة البيانات.
- **الثغرة المكتشفة:**
  1. إذا حدثت عمليتا اعتماد في نفس اللحظة لطلبين مختلفين، تقوم العملية الثانية بالكتابة فوق تعديلات العملية الأولى في `app_settings` (Lost Update).
  2. في حال إرسال العميل حالة قديمة بعد ثوانٍ من الموافقة، ترتد حالة الطلب من `approved` إلى `pending` (Approval Reversion).
- **الحل الهندسي المستهدف:** نقل اعتماد الطلبات إلى مخزن إجراءات منضبط (Stored Procedure / Service Transaction) يحدث جدول `requests` ويسجل في `transactional_outbox` دون لمس مستند `app_settings`.

#### 2. محرك البصمات الحيوية وحساب الورديات (Biometric & Shift Settlement Engine)
- **الملفات الأساسية:** `server/biometric-manager.js` (9,680 سطر), `server/egypt-time.js`.
- **الواجهات والمسارات:** `/iclock/cdata`, `/cdata`, `/getrequest`, `/devicecmd`, `/api/biometric/*`.
- **الجداول المستخدمة:** `biometric_devices`, `biometric_raw_punches`, `shifts`, `employee_biometric_profiles`, `employee_secondments`.
- **طريقة معالجة الأخطاء والتزامن:**
  - يعتمد على خوارزمية البحث للوراء لمسافة 20 ساعة (`Interval '20 hours'`) لالتقاط بصمات الدخول في الورديات العابرة لمنتصف الليل (Overnight Cross-Midnight Shifts).
  - استخدام حارس الذاكرة `MAX_ADMS_BODY_BYTES = 10MB` لمنع هجمات حجب الخدمة عبر إغراق حزم البصمة.
- **التقييم وفرص التحسين:**
  - المحرك قوي جداً ومكتوب بعناية فائقة لدعم أجهزة ZKTeco، ولكن كثرة استدعاءات التحديث اللحظي للـ `activeShifts` في `app_settings` تسبب إجهاداً لـ PostgreSQL.
  - المقترح: عزل جدول `shifts` تماماً كجدول علائقي مستقل، واستخدام Redis Set للورديات النشطة `SET:active_shifts` لقراءتها في أقل من 0.2ms.

#### 3. محرك الرواتب والمسير الموحد (Unified Payroll Engine)
- **الملفات الأساسية:** `src/utils/unifiedPayrollEngine.js`, `src/utils/payrollTimelineHelper.js`, `src/components/payroll/PayrollModule.jsx`.
- **القواعد والمعادلات المعتمدة:**
  - تطبيق معيار الصيدليات الرسمي لحساب أجر الساعة: $\text{Hourly Rate} = \frac{\text{Base Hourly Rate}}{26}$.
  - احتساب ساعات العمل العادية، الإضافية، ساعات الانتداب بفرع خارجي، بدل الانتداب `secondmentAllowance`، والخصومات التأديبية التلقائية.
- **التقييم الهيكلي:**
  - **نسبة المطابقة الحالية:** 100% مطابقة تامة بين شاشة المسير وشاشة الخط الزمني وبطاقة اليوم والتقرير المطبوع لجميع الـ 31 موظفاً (مؤكدة عبر اختبار `scripts/verify_all_screens_complete.mjs`).
  - **نقطة التحسين:** الحسابات تتم في واجهة المتصفح (Client-side Execution). يجب نقل دالة الحساب الحاكمة إلى الخادم لتوليد مسير الرواتب الشهري المعتمد وحفظه في جدول `payroll_ledger` لمنع أي تلاعب محلي.

#### 4. محرك المزامنة وإدارة عدم الاتصال (Synchronization & Offline Engine)
- **الملفات الأساسية:** `src/utils/offlineSync.js`, `src/utils/syncEngine.js`, `src/utils/offlineStorage.js`.
- **المعالجة الهندسية:**
  - مسبار نبض ثلاثي المستويات (`OPTIMAL`, `DEGRADED_SLOW`, `ROUTER_ONLY`, `OFFLINE`).
  - طابور إرسال محلي في IndexedDB و LocalStorage للمتصفح، وصناديق Hive مشفرة في تطبيق الموبايل.
- **الخلل المرصود:**
  - يعتمد دمج الحالات على المقارنة بالـ `updatedAt` للـ Arrays (`stateMerger.js`). إذا كان وقت ساعة جهاز العميل غير مضبوط بدقة، قد تكتسح البيانات القديمة التحديثات الحديثة على الخادم.
  - التحسين المطلوب: فرض **Logical Versioning** (رقم إصدار تسلسلي رقمي `version: integer`) يتولى السيرفر حصراً زيادته، وإلغاء الاعتماد على ساعات أجهزة العملاء.

#### 5. محرك الأمان والصلاحيات (Authentication & RBAC Engine)
- **الملفات الأساسية:** `server/hr-backend.js:115-168`, `src/utils/permissionUtils.js`, `src/utils/apiClient.js:131`.
- **المعالجة الحالية:**
  - فحص توكن JWT مخصص (`timingSafeMatch`) مع توقيع HMAC SHA-256.
  - فحص بديل يتجاوز المصادقة إذا كان عنوان IP محلياً (`127.0.0.1` أو `172.*` أو `10.*`) أو إذا وُجدت ترويسات أجهزة الكشك (`x-device-token`).
- **المخاطرة الأمنية:**
  - الاعتماد على ترويسة `X-Forwarded-For` للتحقق من الشبكة الداخلية دون التأكد من أن Nginx هو الطرف الوحيد المسموح له بضبط هذه الترويسة، مما قد يتيح انتحال الصفة (IP Spoofing) في حال وجود ثغرة في إعدادات الوكيل العكسي.
  - غياب قائمة إبطال التوكنات (Token Blacklist / Revocation List). عند تغيير كلمة مرور المالك، لا تسقط جلسات الـ JWT فوراً إلا عند انتهاء صلاحيتها الزمنية.

#### 6. محرك الصيانة والمراقبة التلقائية (Falcon Sentinel & Health Auditor)
- **الملفات الأساسية:** `server/error-sentinel.js`, `server/code-server-auditor.js`, `public.system_health_audits`.
- **المعالجة الهندسية:**
  - اعتراض جميع الأخطاء 5xx، التقاط آخر 15 خطوة للعميل (Flight Recorder Breadcrumbs).
  - فحص ساعي دوري كل 60 دقيقة في الخلفية لجداول قاعدة البيانات وذاكرة V8 واستعلامات SQL البطيئة (`> 1500ms`).
  - التحكم عبر رسائل الواتساب مع رقم المطور السيادي.
- **فرص التطوير:**
  - ربط هذا المحرك بواجهة حية مخصصة في صفحة المطور (Developer Portal) لعرض مؤشرات الأداء بشكل لحظي بالرسوم البيانية التفاعلية.
