# 🧪 الاستراتيجية الشاملة للاختبارات وضمان الجودة
## 17_TESTING_STRATEGY.md — خطة الاختبارات متعددة المستويات، اختبارات التزامن، ومكافحة الانتكاس

---

### 1. هرم الاختبارات المؤسسي المعتمد (Enterprise Testing Pyramid)

لتحقيق اعتمادية مطلقة وضمان عدم عودة أي خطأ بعد معالجته، تنقسم خطة الاختبارات إلى 6 مستويات تكاملية:

```mermaid
flowchart TD
    E2E["🎭 1. اختبارات المستخدم الشاملة (E2E Tests)<br/>• Playwright User Journeys<br/>• Full System Screen Parity"] -->
    Integration["🔄 2. اختبارات التكامل (Integration Tests)<br/>• API + Middleware + DB Transactions<br/>• Outbox Relay & WhatsApp Mocks"] -->
    Concurrency["⚡ 3. اختبارات التزامن والذرية (Concurrency & Race Tests)<br/>• Parallel Double Approvals<br/>• Simultaneous Shift Punch Contention"] -->
    NetworkResilience["🌐 4. اختبارات الصمود والشبكة (Resilience Tests)<br/>• Chaos Disconnection & FIFO Outbox Replay<br/>• Idempotency Deduplication Checks"] -->
    Unit["🧩 5. اختبارات الوحدة (Unit Tests)<br/>• Pure Math (/26 Hourly Rate Calculations)<br/>• Time Engine & Overnight Date Resolvers"] -->
    RegressionGuard["🛡️ 6. درع منع الانتكاس (Automated Regression Suite)<br/>• verify_all_screens_complete.mjs (100% Parity)"]
```

---

### 2. المواصفات التفصيلية للمستويات الهندسية الستة

#### 1. اختبارات التزامن العالي (High-Concurrency & Race-Condition Tests)
- **الهدف:** إثبات استحالة حدوث ارتداد الموافقات أو التحديثات المفقودة (Lost Updates).
- **سيناريو الاختبار المؤتمت:**
  إطلاق 5 طلبات متزامنة في نفس الميلي ثانية (`Promise.all`) لنفس الطلب:
  - الطلب 1: اعتماد من الإدارة (`POST /api/requests/decide`).
  - الطلب 2: رفض من الإدارة (`POST /api/requests/decide`).
  - الطلب 3: حفظ حالة قديمة من مدير الفرع (`POST /api/settings`).
  - الطلب 4: محاولة تعديل الموظف للطلب (`POST /api/requests/edit`).
  - الطلب 5: قراءة متزامنة للحالة (`GET /api/requests/:id`).
- **معيار النجاح:**
  - يتم قبول الطلب الأول فقط واعتماد المعاملة الذرية وزيادة الـ `version`.
  - تفشل الطلبات المتعارضة برمز `409 Conflict` مع رسالة خطأ واضحة.
  - تستحيل عودة الطلب إلى حالة `PENDING` أو ضياع قرار الاعتماد.

#### 2. اختبارات متباينة القوة وعدم التكرار (Idempotency Verification Tests)
- **السيناريو:**
  إرسال نفس طلب السلفة أو طلب الإجازة 10 مرات متتالية بنفس ترويسة `Idempotency-Key`.
- **معيار النجاح:**
  - يتم إنشاء سطر واحد فقط في جدول `requests` وخصم واحد فقط في الرواتب.
  - كافة الطلبات التسعة التالية تتلقى نفس استجابة النجاح الأولى في أقل من 5ms دون أي تكرار.

#### 3. اختبارات مرونة المزامنة غير المتصلة (Offline Outbox & Chaos Tests)
- **السيناريو:**
  1. فصل الإنترنت عن جهاز الكشك أو هاتف الموظف.
  2. تسجيل بصمة حضور، أخذ استراحة، وإنهاء وردية أوفلاين.
  3. تقديم 3 طلبات إجازة وسلفة أثناء الانقطاع.
  4. إعادة وصل الإنترنت فجأة.
- **معيار النجاح:**
  - تفريغ طابور الـ Outbox بترتيب زمني صارم (FIFO).
  - تثبيت الوردية في الخادم وتحديث ساعات العمل بدقة دون أي فقدان لحركات الاستراحة.

#### 4. اختبارات سلامة قيود قاعدة البيانات (Database Integrity Tests)
- **السيناريو:**
  - محاولة إدخال قيد محاسبي غير متوازن (المدين $\neq$ الدائن).
  - محاولة حذف فرع مرتبط به موظفون نشطون أو فواتير.
  - محاولة إدخال بصمتين متطابقتين لنفس الموظف على نفس الماكينة في نفس الثانية.
- **معيار النجاح:**
  - رفض قاعدة البيانات للعمليات فوراً عبر قيود `CHECK` و `FOREIGN KEY RESTRICT` و `UNIQUE`.

---

### 3. درع الحماية المستمرة (Continuous Regression Guard)

قبل دمج أو نشر أي تعديل مستقبلي، يجب أن يجتاز النظام بنجاح تام الاختبار السيادي المعتمد:
```bash
node scripts/verify_all_screens_complete.mjs
```
- يفحص بدقة متناهية أجور وساعات وبدلات وسلف كافة الـ 31 موظفاً عبر الشاشات الـ 4 الأساسية:
  1. مسير الرواتب الموحد (`PayrollModule`).
  2. الخط الزمني للورديات (`payrollTimelineHelper`).
  3. تفاصيل حركات اليوم وسجل البصمات (`DayDetailsModal` & `AttendancePunchesModal`).
  4. قسائم الرواتب الرسمية المطبوعة (`PayslipPrintModal`).
- لا يُسمح بالنشر إلا عند تحقيق: **`31 / 31 EMPLOYEES HAVE 100% PARITY ACROSS ALL 4 SCREENS`**.
