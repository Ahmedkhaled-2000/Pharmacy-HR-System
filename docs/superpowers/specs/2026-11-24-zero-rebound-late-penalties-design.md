# وثيقة التصميم المعماري: الحل الجذري والنهائي لمنع ارتداد إلغاء واستثناء جزاءات التأخير عبر الأجهزة المتزامنة
**وثيقة رقم:** `SPEC-HR-LATE-PENALTY-REBOUND-2026-001`  
**التاريخ:** 24 نوفمبر 2026  
**الحالة:** معتمدة رسمياً للتنفيذ (Approved)  
**الهدف:** القضاء الجذري والنهائي على ظاهرة الارتداد اللحظي أو المتأخر (Rebound / Rollback) لقرارات إلغاء أو استثناء أو تعديل جزاءات التأخير عند فتح المنظومة على أكثر من جهاز في نفس التوقيت، أو عند قيام جهاز آخر بعمليات حفظ دورية أو إعادة احتساب للدورة.

---

## 1. التشخيص المعماري وجذور الخلل (Root Cause Analysis)

عند اتخاذ قرار إلغاء أو استثناء جزاء تأخير على أحد الأجهزة (الجهاز أ)، كان يحدث ارتداد يعيد الجزاء إلى حالة الخصم المعتمد في الحالات التالية:
1. عند فتح صفحة جزاءات التأخير أو سجل الموظف الشامل على جهاز آخر (الجهاز ب).
2. عند قيام جهاز آخر بإرسال شريحة بيانات دورية (مثل شريحة ورديات `shifts` أو طلبات أو بصمات).
3. عند إعادة تحميل الصفحة (F5) أو استعادة البيانات من الكاش المحلي.

وقد كشف الفحص المتعمق لكافة طبقات النظام عن **4 ثغرات معمارية متداخلة**:

### أ. ثغرة السيرفر السحابي في الكتابة العمياء للشرائح (Server Slice Stale Clobber)
- في `server/hr-backend.js` بمسار `/api/settings/slice` و `/api/settings`:
  - بينما يمتلك السيرفر صمام أمان صارم لطلبات الموظفين (`reqArrayKeys`) يمنع كتابة أي طلب بحالة معلقة فوق طلب بات الاعتماد أو الإلغاء (`Terminal Decision Immunity`)، **كانت مصفوفتا `shifts` و `lateIncidents` تفتقران تماماً لهذا الصمام**.
  - كان السيرفر يقوم بكتابة عمياء مباشرة: `existing[k] = v;`. فإذا أرسل الجهاز (ب) شريحة `shifts` لا تحمل علامة `latePenaltyExempt: true`، كان السيرفر يمسح الإعفاء فورياً من قاعدة البيانات السحابية ويلغي قرار الإدارة العليا المتخذ على الجهاز (أ).

### ب. انقطاع تدفق أحداث السوكت اللحظية للجزاءات (Missing Realtime Socket Ingestion)
- في `src/hooks/useRealtimeSync.js`:
  - مستمع أحداث التعديل الذري `subscribeToEntityChanges` يحتوي على فروع لكافة الكيانات (`employee`, `shift`, `request`, `adjustment`, إلخ)، **ولكنه يسقط تماماً كيان `lateIncidents`** ويحوله إلى `default: return prev;`.
  - دالة صيانة الكيانات الحديثة من ارتداد الكاش السحابي `preserveRecentEntities` كانت تحمي الورديات والطلبات والسلف، وتتجاهل كلياً مصفوفة `lateIncidents`.

### ج. غياب حصانة القرارات الباتة في محرك دمج الحالات (`stateMerger.js`)
- في `src/utils/stateMerger.js`:
  - دالة `getItemTime` كانت تفحص حقول التوقيت القديمة وتهمل `modifiedAt` و `waivedAt`. وبما أن الوردية وواقعة التأخير تحتفظان بنفس تاريخ اليوم `date`، فإن المقارنة الزمنية كانت تسفر عن تعادل زمني (`localTime === remoteTime`)، مما يؤدي إلى استبدال النسخة المعفاة بنسخة قديمة غير معفاة.
  - دالة `resolveItemConflict` لم تكن تطبق حصانة القرارات النهائية على الجزاءات الملغاة أو المعفاة من الإدارة.

### د. نقص الأختام الزمنية وإعادة الاحتساب الديناميكي في الواجهات
- في `LatePenaltyPolicyModule.jsx` و `EmployeeComprehensiveDossierModal.jsx`:
  - عند حفظ الإلغاء أو الاستثناء، لم تكن الوردية في `shifts` تختم بحقل `updatedAt` بصيغة ISO الحديثة، مما يحرمها من الفوز في المقارنات الزمنية.
  - صفحة الجزاءات تقوم في خطوتها الثانية بإعادة احتساب دورة الموظف ديناميكياً عبر `recalculateEmployeeCycleLateness`؛ فإذا غابت راية الإعفاء عن الشفت بسبب كاش متأخر، كان المحرك يعيد توليد الجزاء كخصم نشط ويستبدل الإلغاء المسجل.

---

## 2. المعمارية المعتمدة للحل الجذري (Approved Architecture)

تعتمد المعمارية على **الحصانة الثلاثية المتكاملة مع حارس السيرفر الذري (Triple-Tier Immunity)** عبر 4 أركان غير قابلة للاختراق:

```mermaid
flowchart TD
    subgraph ClientA ["جهاز الإدارة العليا (الجهاز أ)"]
        UI_A["إلغاء / استثناء الجزاء"] --> Stamp_A["دمغ ثلاثي: shifts + lateIncidents + requests مع updatedAt و waivedAt"]
        Stamp_A --> Save_A["حفظ ذري عبر saveState مع بث Socket فوري"]
    end

    subgraph ServerSide ["السيرفر السحابي (VPS & PostgreSQL)"]
        Endpoint["مسار /api/settings/slice"]
        Arbiter["حارس القرارات الباتة (Server-Side Penalty Arbiter)"]
        Endpoint --> Arbiter
        Arbiter -- "فحص shifts" --> ShiftGuard{"هل الوردية معفاة سحابياً؟"}
        ShiftGuard -- "نعم والعميل قديم" --> PreserveShift["رفض المسح العرضي وتثبيت latePenaltyExempt"]
        ShiftGuard -- "تفعيل إداري جديد" --> AllowReactivateShift["اعتماد التفعيل الجديد"]
        Arbiter -- "فحص lateIncidents" --> IncGuard{"هل الواقعة ملغاة سحابياً؟"}
        IncGuard -- "نعم والعميل قديم" --> PreserveInc["رفض التراجع وتثبيت status: cancelled"]
        IncGuard -- "تفعيل إداري جديد" --> AllowReactivateInc["اعتماد التفعيل الجديد"]
        PreserveShift --> DB[(قاعدة بيانات PostgreSQL)]
        PreserveInc --> DB
    end

    subgraph ClientB ["الأجهزة المتزامنة الأخرى (الجهاز ب)"]
        SocketIn["استقبال entity:changed لمصفوفة lateIncidents و shifts"]
        PreserveEngine["محرك preserveRecentEntities في useRealtimeSync"]
        Merger["محرك دمج الحالات stateMerger بحصانة القرارات الإدارية"]
        SocketIn --> Merger
        PreserveEngine --> Merger
        Merger --> UI_B["شاشة الجزاءات والسجل الشامل تظهر ملغية بحصانة 100%"]
    end

    Save_A --> Endpoint
    Arbiter --> SocketIn
```

### الركن الأول: حارس السيرفر الذري للجزاءات والشفتات (`server/hr-backend.js`)
- في مساري `/api/settings/slice` و `/api/settings`:
  - تطبيق صمام أمان صارم لشريحتي `shifts` و `lateIncidents`:
    1. **لحماية الورديات المعفاة (`shifts`):** إذا كانت الوردية المسجلة بالسيرفر تحمل `latePenaltyExempt: true` أو `latePenaltyWaived: true` مع سبب استثناء، وأرسل جهاز متزامن وردية قديمة لنفس اليوم والموظف دون إعفاء (ولم تكن تحمل أمراً صريحاً بإعادة التفعيل `isReactivated: true` بتوقيت أحدث)، **يقوم السيرفر بحماية وتثبيت الإعفاء اللائحي ومنع مسحه**.
    2. **لحماية وقائع الجزاءات (`lateIncidents`):** إذا كانت الواقعة بالسيرفر تحمل حالة إلغاء إداري (`status: 'cancelled'`, `isCancelled: true`, `waiverSource: 'admin_manual_override'`)، يرفض السيرفر أي محاولة من أجهزة أخرى لإعادتها إلى `approved` أو `deduction` ما لم تكن مصحوبة بأمر تفعيل إداري رسمي يحمل توقيتاً أحدث.

### الركن الثاني: المزامنة اللحظية الشاملة وحماية الكاش في العميل (`src/hooks/useRealtimeSync.js`)
- **إضافة معالج أحداث السوكت:** إضافة حالة `case 'lateIncident': case 'lateIncidents':` في مستمع `subscribeToEntityChanges` لدعم التحديث اللحظي لجدول الجزاءات فور اتخاذ القرار من أي جهاز في أقل من 30ms مع الوميض البصري التفاعلي.
- **تأمين مصفوفة الجزاءات في دمج الكاش السحابي:** إدراج `lateIncidents` صراحة ضمن `preserveRecentEntities` مع تطبيق حصانة القرارات الباتة ومنع استبدال الواقعة الملغاة بواقعة قديمة.

### الركن الثالث: صيانة دمج الحالات وحسم التعارضات (`src/utils/stateMerger.js`)
- **ترقية حساب التوقيت في `getItemTime`:** إضافة حقول `modifiedAt` و `waivedAt` و `exemptedAt` و `cancellationDate` في استخراج التوقيت الأحدث لأي عنصر.
- **حصانة الجزاءات الإدارية في `resolveItemConflict`:** عند تعارض نسختين لنفس واقعة التأخير أو لنفس الوردية، تتمتع النسخة الملغاة أو المعفاة بقرار إداري بحصانة مطلقة وتتفوق على أي نسخة قديمة غير معفاة ما لم يثبت وجود أمر تفعيل إداري أحدث.

### الركن الرابع: ترقية واجهات القرار ومحرك الاحتساب اللائحي
- في `LatePenaltyPolicyModule.jsx` و `EmployeeComprehensiveDossierModal.jsx`:
  - وسم الوردية بالختم الزمني الحاسم: `updatedAt: new Date().toISOString()` و `waivedAt` لضمان تفوقها الزمني المطلق في أي مقارنة.
  - إحكام الربط المشترك بين كود الموظف ومعرفه الرقمي (`employeeId` / `employeeCode`) في `recalculateEmployeeCycleLateness` لضمان عدم فقدان مرجع الواقعة السابقة.

---

## 3. خطة التنفيذ والتحقق بالأدلة (Verification & Execution Plan)

1. **إنشاء اختبار تدقيق آلي شامل للمزامنة متعددة الأجهزة:**
   - ملف `tests/zero_rebound_multi_device_late_penalty_test.mjs` لمحاكاة سيناريو جهازين مفتوحين بالتزامن، وقيام الجهاز (ب) بإرسال كاش قديم والتحقق من صمود وثبات الإلغاء بنسبة 100%.
2. **تطبيق التعديلات البرمجية في الملفات الأربعة:**
   - `server/hr-backend.js`
   - `src/hooks/useRealtimeSync.js`
   - `src/utils/stateMerger.js`
   - `src/components/bylaws/LatePenaltyPolicyModule.jsx` و `src/components/employees/EmployeeComprehensiveDossierModal.jsx` و `src/utils/latePenaltyEngine.js`.
3. **تشغيل كافة اختبارات المشروع والتأكد من اجتيازها بنسبة 100%.**
4. **بناء نسخة الإنتاج الرسمية `npm run build` والتحقق من خلوها من أي أخطاء.**
5. **النشر الحي على خادم VPS (`169.58.214.20`) وإعادة تشغيل الحاويات وتأكيد استجابة الـ Endpoints بنجاح.**
