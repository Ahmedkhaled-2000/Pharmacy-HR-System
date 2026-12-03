# خطة التنفيذ المعمارية: الحل الجذري لمنع ارتداد قرارات الطلبات عبر الأجهزة المتزامنة
**وثيقة رقم:** `PLAN-HR-REQ-REBOUND-2026-001`  
**التاريخ:** 22 نوفمبر 2026  
**المرجع:** `docs/superpowers/specs/2026-11-22-multi-device-request-rebound-permanent-fix.md`  

---

## خطة المهام التفصيلية (Step-by-Step Tasks)

### 📌 المهمة 1: تأمين الخادم وقواعد البيانات ضد التخفيض القسري للحالات الباتة (Server-Side Terminal Immunity)
- **الملفات المستهدفة:** `server/hr-backend.js`
- **التفاصيل البرمجية:**
  - في معالج الحفظ المقطعي `/api/save-settings-slice` ومعالج `/api/save-settings`:
    - عند استقبال شريحة `requests` من أي جهاز:
    - فحص قائمة الطلبات الحالية في قاعدة البيانات وذاكرة Redis.
    - تحديد الحالات الباتة المعتمدة: `const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'cancelled', 'paid', 'waived', 'completed'])`.
    - إذا كان الطلب مسجلاً كحالة باتة (`approved` / `rejected`) في السيرفر بينما الشريحة الواردة تحمله كـ `pending` أو `pending_admin`:
      - حماية السجل الرسمي ورفض خفض الحالة (Downgrade Rejection).
      - تثبيت قرار الاعتماد وتحديث طابع الوقت وتغذية الذاكرة.

### 📌 المهمة 2: المزامنة اللحظية الشاملة لكافة المصفوفات الفرعية (Multi-Slice Synchronization)
- **الملفات المستهدفة:** `src/hooks/useRealtimeSync.js`
- **التفاصيل البرمجية:**
  - في `handleIncomingRequestPayload` ومستمع `unsubEntityChanges` للكيان `requests`:
    - عند وصول أي تحديث لحالة طلب:
    - تحديث مصفوفة `state.requests`.
    - تحديث الطلب المناظر ذرياً في:
      - `state.leaveRequests`
      - `state.loans`
      - `state.shiftSwaps`
      - `state.permissionRequests`
      - `state.resignationRequests`
    - حماية الحالات الباتة محلياً لمنع مسحها عند وصول أي استقصاء قديم.

### 📌 المهمة 3: ضبط وتطهير قنوات الحفظ في واجهة إدارة الطلبات (Clean Mutation Stream)
- **الملفات المستهدفة:** `src/components/requests/RequestsModule.jsx` و `src/hooks/useRequestsManager.js`
- **التفاصيل البرمجية:**
  - في `RequestsModule.jsx`:
    - في دالتي `performApprove` و `performReject`:
    - إضافة بث السوكت اللحظي الفوري: `emitLiveRequestUpdated` و `emitEntityChange`.
    - الاعتماد على `apiSubmitRequestDecision` لنقل وتثبيت قرار الطلب في السيرفر.
    - استبعاد `requests` من كائن `slicesToSave` الممرر لـ `apiSaveSettingsSlice` لمنع الكتابة الفوقية التنافسية.
    - الاقتصار في `slicesToSave` على الشرائح الفرعية التي تغيرت فعلياً (مثل `shifts`, `rosters`, `adjustments`).

### 📌 المهمة 4: تحصين تجميع الطلبات في الواجهة (allRequests Dedup & Consistency)
- **الملفات المستهدفة:** `src/components/requests/RequestsModule.jsx`
- **التفاصيل البرمجية:**
  - في دالة `useMemo` الخاصة بـ `allRequests`:
    - التحقق عند معالجة المصفوفات التخصصية (`leaveRequests`, `loans`, `shiftSwaps`):
    - إذا كان الطلب موجوداً بالفعل في `existingIds` أو له حالة معتمدة، يتم اعتماد الحالة الأحدث والأعلى سلطة ومنع ظهور النسخة المعلقة القديمة.

### 📌 المهمة 5: إنشاء وتشغيل جناح اختبارات التحقق من التزامن المتعدد (Automated Verification)
- **الملفات المستهدفة:** `tests/multi_device_request_rebound_test.mjs`
- **التفاصيل:**
  - محاكاة جهازين (الجهاز أ والجهاز ب) مفتوحين في نفس اللحظة.
  - الجهاز أ يعتمد طلباً.
  - الجهاز ب يرسل شريحة قديمة تحمل الطلب كـ `pending`.
  - التحقق من رفض السيرفر للتخفيض وبقاء الطلب معتمداً بنسبة 100%.
  - التحقق من تحديث كافة المصفوفات المتخصصة في كلا الجهازين.

### 📌 المهمة 6: بناء الإنتاج الرسمي واختبارات المنظومة الإجمالية (Production Build & System Test)
- تشغيل كافة اختبارات النظام (`npm test` أو مشغل اختبارات المشروع).
- تشغيل بناء الإنتاج `npm run build` للتأكد من خلو المشروع من أخطاء الـ Bundling و الـ Assets.

### 📌 المهمة 7: النشر المباشر على خادم الإنتاج السحابي VPS (Live VPS Deployment)
- نقل الحزم المحدثة وكود الخادم إلى السيرفر الحي (`169.58.214.20`).
- إعادة تشغيل الخدمات والتأكد من استقرار المزامنة اللحظية على الأجهزة الحية.
