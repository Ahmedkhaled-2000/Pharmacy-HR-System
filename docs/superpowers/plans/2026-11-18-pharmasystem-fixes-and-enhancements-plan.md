# حزمة الإصلاحات الجذرية والترقيات الذكية (Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** إصلاح شامل ومثبت بالأدلة لـ 4 محاور: (1) فلتر الشهر المستقل ودورة الرواتب في صفحة المكافآت والخصومات، (2) حماية أرقام وإعدادات الواتساب وهاتف المالك والتقرير اليومي من الارتداد، (3) عداد النسبة المئوية (0% - 100%) وتسريع محرك الذكاء الاصطناعي لكشك البصمة، (4) تطوير وضمان إرسال التقرير اليومي الشامل عن اليوم السابق وصمام تعويض الإرسال الفائت.

**Architecture:** 
- فك ارتباط كامل بين فلتر `AdjustmentsModule` المحلي وفلتر المنظومة العام مع تطبيق `createDatePredicate` لدعم دورة الرواتب.
- تطبيق الحفظ الثلاثي (Triple-Lock Persistence) مع تصحيح أسماء أعمدة `setting_key` و `setting_value` في `public.outstock_settings` وفحص `updatedAt` لمنع دهس الإعدادات.
- نظام قراءة تدفقي `ReadableStream` في `modelBufferLoader.js` وتوزيع أوزان مراحل الذكاء الاصطناعي لتقديم مؤشر تقدم دقيق (0% إلى 100%) مع كاش فوري (0ms Instant).
- صمام تعويض زمني في `daily-summary-daemon.js` لضمان إرسال تقرير اليوم السابق حتى لو توقف الخادم عند دقيقة الإرسال، مع مؤشرات مقارنة الأداء اليومية.

**Tech Stack:** React 18, Node.js (Express), PostgreSQL (Supabase), MediaPipe Vision, ONNX Runtime Web, Tailwind CSS.

**Spec:** `docs/superpowers/specs/2026-11-18-pharmasystem-fixes-and-enhancements-design.md`

## Global Constraints
- لا تغيير في هيكلية قواعد البيانات القائمة ولا كسر للتوافق العكسي (Zero Breaking Changes).
- دعم كامل لتوقيت القاهرة (`Africa/Cairo`) في كافة العمليات الزمنية والحسابية.
- الحفاظ على استقلالية كل شاشة وتفادي التأثير الجانبي على شاشات الرواتب والحضور الأخرى.

---

### Task 1: تحويل فلتر صفحة المكافآت والخصومات إلى فلتر مستقل ودعم دورة الرواتب

**Files:**
- Modify: `src/components/adjustments/AdjustmentsModule.jsx`

**Interfaces:**
- Consumes: `createDatePredicate`, `getCycleDateRange`, `formatCycleRangeArabic` from `src/utils/periodEngine.js`
- Produces: `effectiveFilterFn` يعتمد على `selectedMonth` المحلي و `orgSettings` فقط، مستقلاً تماماً عن `filterFn` الأبوي.

- [ ] **Step 1: استيراد دوال محرك الفترات `periodEngine.js` في `AdjustmentsModule.jsx`**
  استيراد `createDatePredicate`, `getCycleDateRange`, `formatCycleRangeArabic` من `../../utils/periodEngine`.

- [ ] **Step 2: بناء دالة التصفية المستقلة `effectiveFilterFn` في `AdjustmentsModule.jsx`**
  استبدال الاعتماد على `filterFn` القادم من الـ props بدالة مشتقة من `createDatePredicate` تعتمد على `selectedMonth` المحلي و `state.orgSettings`.

- [ ] **Step 3: إضافة أزرار التحكم السريع وشارة بيان دورة الرواتب**
  إضافة زر "الشهر الحالي" وزر "الشهر السابق" وخيار "كافة السجلات"، مع عرض شريط توضيحي يبين تاريخ بداية ونهاية الدورة المعتمدة (مثال: من 26 أكتوبر إلى 25 نوفمبر 2026).

- [ ] **Step 4: التحقق من تحديث الإجماليات وبطاقات الموظفين فورياً**
  التأكد من أن تغيير الشهر في حقل الشهر يحدث `totalBonuses`, `totalDeductions`, `net`, وبطاقات الموظفين وبنود المودال التفصيلي فوراً.

---

### Task 2: تصحيح أعمدة جدول `outstock_settings` وحل ارتداد أرقام وإعدادات الواتساب والتقرير اليومي

**Files:**
- Modify: `server/biometric-manager.js:8530-8685`
- Modify: `server/daily-summary-daemon.js:358-375`
- Modify: `server/hr-backend.js:1834-1848`
- Modify: `src/components/whatsapp/WhatsAppCenterModule.jsx:322-358`
- Modify: `src/components/whatsapp/DailySummarySection.jsx:95-125`

**Interfaces:**
- Database: `public.outstock_settings` columns: `setting_key VARCHAR(100)`, `setting_value JSONB`, `updated_at TIMESTAMPTZ`
- Frontend: `saveState` updates `state.orgSettings.biometricWhatsAppAlerts` and `state.orgSettings.dailySummaryConfig` atomically with instant local broadcast.

- [ ] **Step 1: تصحيح استعلامات SQL في `server/biometric-manager.js`**
  تعديل استعلامات `SELECT` و `INSERT` لتستخدم `setting_key` و `setting_value` بدلاً من `key` و `value` التي لا وجود لها في الجدول، والتأكد من تحويل القيمة إلى `JSONB`.

- [ ] **Step 2: تعزيز مسارات حفظ الإعدادات في `server/hr-backend.js`**
  تأمين `/api/settings` و `/api/settings/slice` بفحص الطابع الزمني `updatedAt`: عدم مسح أرقام `biometricWhatsAppAlerts` أو `dailySummaryConfig` إذا كانت الحالة المخزنة على السيرفر أحدث أو تحمل أرقاماً لم يرسلها العميل (Union Merge).

- [ ] **Step 3: تحديث حالة الـ State العام والـ DataContext في `WhatsAppCenterModule.jsx`**
  عند حفظ أرقام إشعارات الحضور أو أرقام المالك، تحديث `state.orgSettings.biometricWhatsAppAlerts` و `state.orgSettings.ownerPhone` في `setState` واستدعاء `saveState` مع شريحة `orgSettings`.

- [ ] **Step 4: حماية إعدادات التقرير اليومي الشامل من الارتداد في `DailySummarySection.jsx`**
  التأكد من حفظ وتزامن `dailySummaryConfig` في `state.orgSettings` والـ DataContext مع تحديث الطابع الزمني `updatedAt`.

---

### Task 3: عداد التحميل النسبي (0% إلى 100%) وتسريع محرك الذكاء الاصطناعي لكشك البصمة

**Files:**
- Modify: `src/utils/modelBufferLoader.js`
- Modify: `src/utils/faceApiHelper.js`
- Modify: `src/components/kiosk/ElectronicKioskView.jsx`

**Interfaces:**
- Produces: `subscribeFaceEngineProgress(callback)` in `src/utils/faceApiHelper.js` with progress numeric percentage (0 to 100).
- UI: Kiosk header badge displays: `⏳ جاري تجهيز المحرك... (X%)` with animated progress line until reaching `⚡ المحرك: جاهز فورياً (100%)`.

- [ ] **Step 1: بناء قارئ التدفق التدريجي للبايتات في `src/utils/modelBufferLoader.js`**
  تطوير دالة `fetchModelBufferWithProgress` لقراءة بايتات الاستجابة عبر `response.body.getReader()` وحساب نسبة التحميل `loadedBytes / totalBytes` وإرسالها إلى دالة رد النداء `onProgress`.

- [ ] **Step 2: إضافة نظام تتبع التقدم الموزون في `src/utils/faceApiHelper.js`**
  بناء دالة `subscribeFaceEngineProgress` وتوزيع أوزان مراحل التهيئة: (1) 0-25% لمعالم الوجه، (2) 25-70% لبصمة ArcFace، (3) 70-85% لـ WebAssembly و MediaPipe، (4) 85-100% لجلسة ONNX، مع القفز الفوري إلى 100% في حال وجود النماذج مسبقاً في `IndexedDB` أو `CacheStorage`.

- [ ] **Step 3: ربط عداد النسبة وشريط التقدم في واجهة كشك البصمة `ElectronicKioskView.jsx`**
  الاشتراك في `subscribeFaceEngineProgress` وتحديث شارة الحالة وشريط التقدم الرقمي بجانب ساعة الكشك.

- [ ] **Step 4: إزالة فترات الانتظار غير المبررة وتسريع وتيرة الإقلاع**
  تقليص تأخير `requestIdleCallback` إلى 100ms مع تعيين أولوية الجلب المنخفضة `priority: 'low'` لضمان سلاسة الواجهة.

---

### Task 4: صمام الأمان لتعويض الإرسال الفائت وترقيات التقرير اليومي الشامل للواتساب

**Files:**
- Modify: `server/daily-summary-daemon.js`
- Modify: `server/daily-summary-engine.js`
- Modify: `src/components/whatsapp/DailySummarySection.jsx`

**Interfaces:**
- Function: `getYesterdayCairoDate(currentCairoDate)` guarantees yesterday's date relative to Cairo timezone.
- Daemon Safety Valve: Dispatches when `currentCairoTime >= targetTime` if `lastDispatchedReportDate !== reportDateStr`.

- [ ] **Step 1: بناء صمام تعويض الإرسال الفائت (Missed Dispatch Catch-Up) في `daily-summary-daemon.js`**
  تعديل شرط الجدولة ليسمح بالإرسال إذا تجاوز الوقت الحالي موعد الإرسال اليومي ولم يكن تقرير الأمس قد تم إرساله بعد.

- [ ] **Step 2: إضافة مؤشرات مقارنة الأداء (Day-over-Day Trends) في `daily-summary-engine.js`**
  حساب نسبة التغير في المبيعات، الحضور، والتأخيرات بين يوم الأمس واليوم الذي قبله، وإدراجها كشريط مؤشرات في نص رسالة الواتساب وملف الـ PDF.

- [ ] **Step 3: توثيق آخر إرسال آلي وزر إعادة الإرسال الفوري في `DailySummarySection.jsx`**
  إظهار بطاقة توثيق واضحة لآخر إرسال آلي وتاريخه وحالته، مع إمكانية إعادة إرسال تقرير الأمس المنقضي بضغطة واحدة.

---

### Task 5: التحقق الشامل والبناء والرفع لخادم الإنتاج المباشر (Production VPS)

- [ ] **Step 1: تشغيل اختبارات الواجهة والتحقق من سلامة البناء (Build & Lint Check)**
  تشغيل `npm run build` للتأكد من خلو المشروع تماماً من أي أخطاء ترجمة.

- [ ] **Step 2: التحقق الميداني من الفلتر المستقل في صفحة المكافآت**
  التأكد من استجابة صفحة المكافآت والخصومات لتبديل الأشهر مع الحفاظ على دورة الرواتب.

- [ ] **Step 3: التحقق الميداني من ثبات أرقام الواتساب ومنع الارتداد**
  اختبار إضافة وحفظ الأرقام والتأكد من بقائها بعد الحفظ والمزامنة والتحديث.

- [ ] **Step 4: التحقق الميداني من كشك البصمة وعداد الذكاء الاصطناعي**
  فحص ظهور عداد النسبة المئوية وسرعة التحميل الفوري.

- [ ] **Step 5: نشر التحديثات على خادم الإنتاج VPS والتحقق الحي**
  رفع ونشر الحزم وتحديث Nginx والـ Backend على خادم الإنتاج 169.58.214.20 والتأكد من استقرار المنظومة بنسبة 100%.
