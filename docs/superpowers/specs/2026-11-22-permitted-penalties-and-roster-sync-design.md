# وثيقة التصميم المعماري: معالجة خصم الجزاءات المسموح بها والمزامنة التلقائية للجداول الشهرية مع الرواتب
**وثيقة رقم:** `PS-DESIGN-2026-004`  
**التاريخ:** 22 نوفمبر 2026  
**الحالة:** معتمد للمراجعة والتنفيذ (Approved for Implementation)  
**الأنظمة المعنية:** `LatePenaltyPolicyModule`, `BranchMonthlyRosterModule`, `DataContext (computeEmpSummary)`, `PayslipPrintModal`, `printHelper`, `latePenaltyEngine`, `AttendancePunchesModal`

---

## 1. ملخص المشكلة ونطاق العمل (Problem Statement & Scope)

### 1.1 المشكلة المرصودة في الواقع العملي:
- عند استعراض شاشة لائحة الجزاءات والتأخيرات (`LatePenaltyPolicyModule`) للموظف "إياد عمرو محمد الصغير" (كود 156) لدورة شهر نوفمبر 2026:
  - إجمالي الوقائع الظاهرة: 7 وقائع تأخير.
  - 5 وقائع منها مصنفة "سماح تلقائي (لائحة - المرة #1 / #2)" بخصم 0 دقيقة و 0.00 ج.م.
  - واقعتان فقط عليهما خصم مالي:
    - 2026-11-16 (تأخير 16 دقيقة -> خصم 30 دقيقة = -8.43 ج.م).
    - 2026-11-18 (تأخير 27 دقيقة -> خصم 60 دقيقة = -16.86 ج.م).
  - إجمالي الخصم المعتمد في شاشة اللائحة = **-25.29 ج.م (90 دقيقة)**.
- ولكن عند فتح وطباعة **كشف المرتب والبصمات الرسمي (A4)** لنفس الموظف ونفس الشهر:
  - ظهر بند: "ثانياً: وقائع وجزاءات التأخير اللائحي (6 واقعة) - إجمالي الخصم: -193.89 ج.م (690 دقيقة)".
  - تم خصم 4 وقائع إضافية أيام السبت (2026-10-24، 2026-10-31، 2026-11-07، 2026-11-14).
  - إجمالي الخصم الزائد غير المستحق = **168.60 ج.م (600 دقيقة)**.

---

## 2. التشخيص الجذري لأسباب الخلل (Root Cause Analysis)

### الخلل الأول: انفصال الحساب اللحظي عن البيانات المخزنة (Split-Brain Architecture)
- شاشة اللائحة `LatePenaltyPolicyModule.jsx` تستخدم `useMemo` يستدعي دالة `recalculateEmployeeCycleLateness` لحظياً في الذاكرة. هذه الدالة تقرأ أحدث جدول شهري معتمد من `state.rosters`.
- في المقابل، محرك الرواتب `computeEmpSummary` في `DataContext.jsx` ونافذة الطباعة `PayslipPrintModal.jsx` وملف الطباعة `printHelper.js` يقرؤون مباشرة من المصفوفات المخزنة `state.lateIncidents` و `state.requests` و `state.shifts`.

### الخلل الثاني: غياب المزامنة التفاعلية التلقائية (Missing Reactive Schedule Sync)
- عند التقاط البصمات لأول مرة، حُسبت التأخيرات وفق موعد افتراضي للفرع (15:00)، فسُجل على الموظف تأخيرات أيام السبت (167، 193، 192، 184 دقيقة).
- لاحقاً، تم تعديل الجدول الشهري للفرع واعتماد وردية السبت لتبدأ الساعة 18:30 (وتنتهي 01:00).
- حضر الموظف أيام السبت الساعة: 17:47، 18:13، 18:12، 18:04 (أي قبل بداية الشفت بـ 17 إلى 43 دقيقة).
- تعديل الجدول وحفظه في `BranchMonthlyRosterModule` لم يقم بتشغيل محرك إعادة احتساب التأخيرات المخزنة تلقائياً؛ فظلت السجلات القديمة عالقة في `lateIncidents` و `shifts` و `requests`.
- دالة `syncEmployeeLatenessOnScheduleOrPunchChange` كانت مكتوبة وموجودة في `src/utils/latePenaltyEngine.js` ولكنها لم تكن مربوطة إطلاقاً بأي معالج حفظ جداول أو بصمات!

### الخلل الثالث: تلوث كائنات الورديات بخصومات قديمة غير مطهرة (Stale Shift Penalty Stamping)
- في كائنات `state.shifts`، ظلت الحقول `penaltyAmount` و `latenessMinutes` تحتفظ بالقيم القديمة (مثل 33.72 و 50.58 و 67.44) حتى لو تم تعديل موعد الشفت أو إعفاؤه.

### الخلل الرابع: اتساع نطاق التأثير عبر المؤسسة (Enterprise Audit Findings)
- كشف الفحص الشامل لدورة نوفمبر 2026 عن وجود **21 موظفاً** لديهم تباين بين السجلات المخزنة وإعادة الاحتساب الفعلي وفق الجداول والبصمات، مما تسبب في إما خصومات زائدة غير مستحقة أو خصومات ناقصة.

---

## 3. المعمارية المعتمدة للحل الجذري (Target Architectural Solution)

```mermaid
flowchart TD
    subgraph DataTriggers["محفزات التغيير التفاعلية (Reactive Triggers)"]
        RosterSave["حفظ / تعديل الجدول الشهري (BranchMonthlyRosterModule)"]
        PunchEdit["تعديل / إضافة بصمة (Attendance / PunchesModal)"]
        ManualRecalc["زر إعادة احتساب دورة التأخيرات (LatePenaltyPolicyModule)"]
        StateLoad["تحميل التطبيق ومطابقة الدورات (Auto-Healing on App Load)"]
    end

    subgraph LateEngine["محرك التأخيرات الموحد (latePenaltyEngine.js)"]
        Recalc["recalculateEmployeeCycleLateness\n(استعلام الجدول الشهري الفعلي + ساعات العمل + اللائحة)"]
        AutoGrace["حساب السماح اللائحي تلقائياً (actionType: 'grace', amt: 0)"]
        SyncShifts["تطهير خصومات الورديات (shifts.latenessMinutes = 0, penaltyAmount = 0)"]
        SyncRequests["تسوية طلبات الخصم في requests وإلغاء الملغى"]
    end

    subgraph PayrollEngine["محرك الرواتب والطباعة (DataContext & PayslipPrintModal)"]
        PayrollSummary["computeEmpSummary (حساب صافي الراتب بدقة متناهية)"]
        PayslipView["PayslipPrintModal & printHelper (طباعة الوقائع اللائحية المعتمدة فقط)"]
    end

    RosterSave -->|Trigger Auto-Sync| Recalc
    PunchEdit -->|Trigger Auto-Sync| Recalc
    ManualRecalc -->|Trigger Auto-Sync| Recalc
    StateLoad -->|Audit & Heal Cycle| Recalc

    Recalc --> AutoGrace
    Recalc --> SyncShifts
    Recalc --> SyncRequests

    SyncShifts --> PayrollSummary
    SyncRequests --> PayrollSummary
    AutoGrace --> PayslipView
    PayrollSummary --> PayslipView
```

### ركائز الحل الأربعة:
1. **الركيزة الأولى: المزامنة التلقائية الفورية عند حفظ الجداول أو البصمات (Reactive Auto-Sync Hook):**
   - عند حفظ الجدول الشهري في `BranchMonthlyRosterModule.jsx`، يتم استدعاء دالة المزامنة لكافة موظفي الفرع في تلك الدورة لتحديث `lateIncidents` و `requests` و `shifts` ذرياً.
   - عند تعديل أو إضافة أي بصمة في `AttendancePunchesModal.jsx` أو `AttendanceModule.jsx`، يتم استدعاء المزامنة للموظف المعني.
2. **الركيزة الثانية: التعافي الذاتي ومطابقة الرواتب في `DataContext.jsx` و `PayslipPrintModal.jsx` (Self-Healing Payroll Guard):**
   - في `computeEmpSummary`، عند استخراج وقائع التأخير، استبعاد أي واقعة أو طلب جزاء يخص يوماً تبين من الجدول الفعلي أو البصمات أن الموظف حضر فيه مبكراً أو في الموعد (`actualIn <= scheduledStart`).
   - استبعاد الوقائع ذات `actionType === 'grace'` أو `penaltyAmount === 0` أو `deductionMinutes === 0` من جداول الخصم المالي في كشف الراتب.
3. **الركيزة الثالثة: تطهير الورديات والطلبات العالقة (Clean Stale Shift & Request Reconciliation):**
   - عندما يصبح الموظف غير متأخر في يوم ما، يتم فوراً تصفير `shift.latenessMinutes = 0` و `shift.penaltyAmount = 0` ووضع `shift.latePenaltyExempt = true`.
   - إلغاء أو حذف أي طلب جزاء قديم في `state.requests` ارتبط بتلك الواقعة الملغاة (`status = 'cancelled'`).
4. **الركيزة الرابعة: سكريبت تسوية وتطهير شامل لكافة موظفي المؤسسة في خادم الإنتاج (Enterprise Data Migration & Reconciliation):**
   - تشغيل سكريبت التسوية الشامل `scripts/reconcile_all_employees_late_penalties.mjs` لمعالجة الـ 21 موظفاً وتصحيح `lateIncidents` و `shifts` و `requests` وحفظ الحالة على خادم VPS الحي.

---

## 4. خطة التحقق والضمانات (Verification & Testing Strategy)
- كتابة اختبار وحدة وتكامل صارم `tests/permitted_penalties_payroll_sync_test.mjs` يغطي:
  1. التحقق من أن واقعة السبت للموظف 156 (حضور 17:47 وموعد 18:30) لا تُسجل تأخيراً ولا ينتج عنها أي خصم مالي.
  2. التحقق من أن الوقائع ذات السماح التلقائي (`actionType: 'grace'`) لا تظهر كخصم في كشف الراتب إطلاقاً.
  3. التحقق من مزامنة `shift.latenessMinutes` وتطهير الخصومات القديمة عند تغيير جدول المواعيد.
  4. التحقق من مطابقة الحساب بين `LatePenaltyPolicyModule` و `computeEmpSummary` و `PayslipPrintModal`.
- تشغيل كافة أجنحة الاختبار السابقة للتأكد من عدم حدوث أي تراجع.
- بناء الإنتاج `npm run build` للتأكد من خلو المشروع من أي أخطاء ترجمة.
