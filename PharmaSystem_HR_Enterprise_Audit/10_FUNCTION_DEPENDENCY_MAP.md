# 🗺️ خريطة تبعيات الدوال وتنظيم الأكواد
## 10_FUNCTION_DEPENDENCY_MAP.md — تحليل الدوال المركزية، التكرار المنطقي، ودوال God Functions

---

### 1. تحليل الدوال الحاكمة المركزية (Core Authoritative Functions)

تم فحص مسارات الاستدعاء، المدخلات، المخرجات، ومسؤوليات الدوال الأكثر تأثيراً في استقرار المنظومة:

#### أ. حزمة محرك الرواتب الموحد (`src/utils/unifiedPayrollEngine.js`)
1. **`getAuthoritativeEmployeeRates(emp, bylaws)`:**
   - **المسؤولية:** الحساب السيادي المعتمد لسعر الساعة اليومي والإضافي والغياب وفق معيار الصيدليات الرسمي:
     $$\text{Hourly Rate} = \frac{\text{Monthly Base Hourly}}{26}$$
   - **الاستدعاءات:** تستدعى في `PayrollModule.jsx`, `payrollTimelineHelper.js`, `AttendancePunchesModal.jsx`, و `DayDetailsModal.jsx`.
   - **الحالة الهندسية:** دالة نقية (Pure Function)، خالية من الآثار الجانبية، وحققت تطابقاً بنسبة 100% لجميع الموظفين.
2. **`calculateAuthoritativeCycleSummary(employees, shifts, rosters, ...)`:**
   - **المسؤولية:** تجميع كامل حركات الشهر للدورة المالية (ساعات عادية، إضافي، تأخير، غياب، سلف، بدلات انتداب، وصافي الراتب).
   - **الاعتماديات:** تعتمد على `loansEngine.js`, `secondmentEngine.js`, `disciplinaryPenaltyEngine.js`.

#### ب. حزمة محرك الانتداب والنقل (`src/utils/secondmentEngine.js`)
1. **`getActiveSecondment(employeeId, date, secondments)`:**
   - **المسؤولية:** فحص ما إذا كان للموظف قرار انتداب نشط في تاريخ معين لفرع غير فرعه الأساسي.
   - **التحصين الأخير:** تم تدريعها لتستبعد قرارات النقل الدائم (`assignmentType === 'permanent_transfer'`)، مما قضى على خطأ ظهور الموظف المنقول كمنتدب في الفرعين.

#### ج. حزمة محرك التوقيت السيادي (`server/egypt-time.js`)
1. **`getEgyptParts(epoch)` / `getEgyptDate()` / `getEgyptTime()`:**
   - **المسؤولية:** حساب التاريخ والوقت بدقة متناهية وفق التوقيت الرسمي لجمهورية مصر العربية (`Africa/Cairo`) مع الإدارة الآلية للتوقيت الصيفي والشتوي ومواسم فرق التوقيت.
   - **الاستدعاءات:** مستخدمة في أكثر من 80 موضعاً في خادم البصمة والـ Backend لمنع أي خلل زمني.

---

### 2. رصد دوال الـ God Functions والملفات العملاقة (God Functions Analysis)

أظهر التدقيق وجود دوال تتولى مهام متعددة تفوق حدود مسؤوليتها الهندسية (Violating Single Responsibility Principle):

#### 1. دالة `saveSettingsToStorage(key, stateValue, clientIp)` في `server/hr-backend.js`
- **الطول:** تتجاوز **540 سطراً برمجياً متواصلاً** (من السطر 1000 إلى 1540)!
- **المهام التي تقوم بها الدالة الواحدة:**
  1. فحص وجود مرفقات Base64 واستخراجها لجدول `app_attachments`.
  2. تقليص مصفوفة `_deletedIds` إلى حد أقصى 25,000 عنصر.
  3. حماية الموظفين من المسح العرضي (Accidental Wipe Protection).
  4. فحص الورديات النشطة ودمجها مع قاعدة البيانات (Active Shift Merge Guard).
  5. معالجة تسوية الورديات العابرة لمنتصف الليل لمسافة 20 ساعة.
  6. معالجة روابط الدومينات البديلة (sslip.io).
  7. الاتصال بـ Redis وتحديث مفتاح الإصدار `hr:version:*`.
  8. تنفيذ استعلام `INSERT INTO app_settings ... ON CONFLICT UPDATE` في PostgreSQL.
  9. تسجيل حركة المزامنة في جدول `sync_logs`.
  10. مزامنة الفروع تلقائياً مع نظام النواقص `syncBranchesToOutstock`.
  11. بث تحديث WebSocket `io.emit('state:updated')`.
- **التقييم الهندسي:** **God Function كلاسيكية حرجة**. أي خطأ غير متوقع في أي خطوة من هذه الخطوات الـ 11 يؤدي إلى انهيار عملية الحفظ بالكامل أو فقدان اتساق البيانات.
- **التوصية:** تفكيكها فوراً إلى Pipeline مستقل يحتوي على 5 Middleware منفصلة ومتخصصة داخل معمارية الخدمات.

---

### 3. اكتشاف تكرار منطق العمل التجاري (Business Logic Duplication)

تم اكتشاف تكرار نفس المنطق البرمجي عبر عدة ملفات مختلفة بدلاً من الاعتماد على مصدر واحد:

#### أ. دالة مطابقة الفروع (`isBranchMatch`)
- **أماكن وجودها:**
  1. `src/utils/branchMatcher.js:5` (الواجهة الأمامية)
  2. `server/biometric-manager.js:28` (خادم البصمة)
  3. `src/utils/unifiedPayrollEngine.js:35` (محرك الرواتب)
- **المخاطرة:** إذا تم تعديل قواعد مطابقة الفروع في أحدهما (مثلاً لدعم كود الفرع الرقمي أو المسافات)، ولم يتم تعديل البقية في نفس اللحظة، سيحدث خلل في احتساب رواتب الانتداب أو استقبال بصمات الفرع!
- **الحل:** توحيد دالة `isBranchMatch` في حزمة مشتركة واستدعاؤها في الخادم والواجهة كمعيار مؤسسي موحد.

#### ب. دالة احتساب فارق الدقائق بين البصمات (`calculatePunchMinutesDiff`)
- موجودة في `server/egypt-time.js` ومكررة في `src/utils/timeEngine.js` مع اختلافات طفيفة في معالجة الساعات الصباحية المبكرة (00:00 - 05:00 فجراً).

---

### 4. خريطة هيكلة الوحدات المقترحة (Refactored Module Boundaries)

```
server/
├── core/
│   ├── time-authority.js         (Authoritative Egypt Time)
│   ├── transaction-manager.js    (Unit of Work & ACID Wrapper)
│   └── idempotency-shield.js     (Deduplication Engine)
├── domains/
│   ├── hr/
│   │   ├── employee-service.js
│   │   ├── leave-service.js
│   │   └── request-service.js
│   ├── biometric/
│   │   ├── adms-parser.js
│   │   ├── shift-settler.js
│   │   └── device-dispatcher.js
│   ├── payroll/
│   │   ├── payroll-engine.js
│   │   └── loan-settlement.js
│   └── accounting/
│       └── ledger-service.js
└── infrastructure/
    ├── database-pool.js
    ├── redis-broker.js
    ├── socket-hub.js
    └── outbox-worker.js
```
