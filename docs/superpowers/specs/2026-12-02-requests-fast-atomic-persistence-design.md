# تصميم تسريع وحوكمة حفظ واعتماد وتعديل الطلبات والمكافآت والخصومات

**التاريخ:** 2026-12-02  
**الحالة:** وثيقة تصميم معتمدة جزئياً — بانتظار المراجعة والاعتماد النهائي  
**المجال:** Frontend (`React`) + Backend (`Express` / `Socket.IO`) + `Redis` + `PostgreSQL`

---

## 1. الغرض والسبب (Intent & Why)

عند اعتماد أو تعديل أي طلب من شاشة **تفاصيل ومعاينة الطلب الكاملة** (خاصةً طلبات المكافآت والخصومات، وكذلك الإجازات، الأذونات، والبصمات اليدوية)، يستغرق زر الحفظ (`⏳ جاري الحفظ...`) وقتاً طويلاً (ثوانٍ متعددة قد تصل لعشرات الثواني تحت الحمل)، وأحياناً لا يظهر أثر التعديل أو المكافأة/الخصم في سجل الموظف (`adjustments`) أو يرتد بعد المزامنة.

### الأسباب الجذرية المؤكدة في الكود الحالي
1. **تتابع 4 عمليات كتابة متسلسلة من الواجهة لنفس القرار الواحد** في `RequestsModule.jsx` (`handleSavePreviewAdjustmentAttributes`، `handleSavePreviewLeaveAttributes`، `handleSavePreviewPermissionComp`، `handleSavePreviewPermissionDuration`، `handleApprove`، `handleReject`) و`useRequestsManager.js` و`BranchManagerView.jsx`:
   - `apiSubmitRequestDecision` ← ثم `apiSaveSettingsSlice` (بإرسال كامل المصفوفات) ← ثم `saveStateLocally` ← ثم `saveState` (`smartSaveState` التي تعيد الإرسال عبر `/api/settings/slice` أو `/api/settings`).
   - كما يشغّل `BranchManagerView.jsx` استدعاءَيْ `apiSubmitRequestDecision` و`saveState` بالتوازي مما يُحدث تسابقاً على `withSettingsWriteLock`.
2. **تضخم كتابة PostgreSQL وتكرارها تحت قفل `withSettingsWriteLock`:**
   - في `server/hr-backend.js`، `saveSettingsToStorage` يحوّل كامل مستند الشركة الضخم (`pharmacy-tracker-data`) عبر `JSON.stringify` مرتين ثم يكتب كامل عمود `value_data` (`JSONB`) في `public.app_settings`.
   - جدول `public.app_settings` يحتوي على فهرس `idx_app_settings_val_gin` (`USING GIN (value_data)`) غير مستخدم بأي استعلام `@>` أو `?` في المشروع، لكنه يُجبر PostgreSQL على إعادة فهرسة كامل محتوى قاعدة البيانات في كل `UPDATE`.
3. **ثغرة `update_attributes` وتناقض رتب القرار (`decisionRevision`) في المكافآت والخصومات:**
   - في `POST /api/requests/decide`، المسار `isUpdateAttributes` يستثني تشغيل `applyServerRequestDecisionSideEffects` (`if (!isUpdateAttributes ...)`), ولا يضمّن حقول المكافآت/الخصومات في `patchAttrKeys`.
   - في `mutateAdjustmentRequestAndSyncState` (`src/utils/adjustmentCalculationEngine.js`), الكائن `syncedAdjustment` يُبنى بدون `decisionRevision` أو `decisionUpdatedAt` أو `adminApproved`، وحين يمر عبر `stateMerger.js` أو `protectApprovedSideEffectsAgainstStaleClobber` قد يربح السجل الخادمي الأقدم أو تضيع التعديلات عند ابتلاع الأخطاء عبر `.catch(...)`.
   - استقبال مصفوفة `adjustments` كاملة في `hr-backend.js` يرفع `decisionRevision` على **جميع** مكافآت وخصومات الشركة عشوائياً ويبث كامل المصفوفات عبر Socket (`entityId: 'all'`).

---

## 2. الأهداف والقيود (Goals, Non-Goals & Anti-Goals)

### الأهداف (Goals)
1. جعل زمن استجابة حفظ/اعتماد/تعديل أي طلب من الخادم وقاعدة البيانات **سريعاً جداً (`< 100ms` نموذجياً في PG+Redis)** وإزالة تعليق `⏳ جاري الحفظ...`.
2. **ضمان عدم اختفاء أو طمس** أي مكافأة أو خصم (أو إجازة/إذن/بصمة/سلفة) عند التعديل أو الاعتماد أو تزامن التبويبات/الفروع.
3. توحيد السلطة الحسابية على الخادم لكلٍ من: **المكافآت والخصومات (`adjustments`)**، **تعديل الإجازات ورصيد `compOffBalance`**، و**تعديل احتساب وساعات الأذونات وتأثيراتها على التأخيرات** — مع قبول الدلتا المصغرة من الواجهة للتحقق/التكامل بدون إرسال مصفوفات كاملة.
4. تفعيل **حظر تعديل/اعتماد الطلبات داخل الدورات المجمدة (`4xx`) لغير المالك على مستوى الخادم (`API` + `Offline Sync Push`)**.
5. دعم `update_attributes` في **طابور العمل بدون إنترنت (`Offline Outbox`)** عبر `enqueueRequestDecision` و`POST /api/sync/push` (`DECIDE_REQUEST`).

### غير الأهداف (Non-Goals)
- إعادة تصميم شاشات المستخدم بصرياً خارج نوافذ ومؤشرات الحفظ والأخطاء الضرورية.
- إلغاء `public.app_settings` أو كسر التوافق مع الوحدات الأخرى (`POS`, `Stock`, `Accounts`, `Payroll`).

### الموانع الصارمة (Anti-Goals)
- يُمنع تحرير زر الحفظ أو تثبيت `IndexedDB` / `BroadcastChannel` قبل تأكيد الخادم (إلا في حالة انقطاع الشبكة الفعلي عبر `Offline Outbox`)، ويُمنع ابتلاع أخطاء `4xx` أو `5xx` بصمت.
- يُمنع إعادة بناء بنية الـ Backend أو المساس بالبيانات القديمة في `public.app_settings` و`public.requests`.

---

## 3. البدائل المدروسة ولماذا تم اختيار الخيار الثاني (Approaches)

### الخيار الأول (مستبعد)
- الإبقاء على إعادة كتابة صف الـ JSONB الكامل مع `idx_app_settings_val_gin` في كل قرار طلب، والاكتفاء بتقليل نداءات الواجهة من 4 إلى 1 وتصحيح `update_attributes`.
- **سبب الاستبعاد:** يظل عنق الزجاجة الأساسي في PostgreSQL (إعادة ضغط وكتابة وفهرسة كامل مستند `app_settings` في كل ضغطة زر) قائماً ويتفاقم مع نمو حجم البيانات.

### الخيار الثاني (المعتمد): التحديث الذري الجزئي (`jsonb_set`) + جدول مسقط خفيف مفهرس (`public.adjustment_entries`)
- نداء خادم ذري واحد (`POST /api/requests/decide`) ينفذ منطق التعديل والاعتماد والآثار الجانبية بالكامل على الخادم (مع رفض الدورات المجمدة لغير المالك)، ويحدث PostgreSQL ذرياً عبر `jsonb_set` للشرائح المتأثرة فقط + تحديث `public.requests` + `public.adjustment_entries` + Redis، ثم يرد بحزمة الدلتا الموثقة للواجهة التي تقفل الزر لحظياً (`< 100ms`) وتثبّت النتيجة فورياً وتُظهر أي خطأ `4xx` مباشرةً.

---

## 4. التفاصيل المعمارية المقررة (Architecture & Decisions)

### 4.1 قاعدة البيانات (`PostgreSQL` + `Redis`)
1. **جدول `public.adjustment_entries` بمفتاح أساسي مركب متعدد المنشآت (`Multi-Tenant`):** *(قرار هندسي معتمد)*
   - الأعمدة: `storage_key VARCHAR(191) NOT NULL DEFAULT 'pharmacy-tracker-data'`, `id VARCHAR(120) NOT NULL`, `request_id VARCHAR(120) NULL`, `employee_id VARCHAR(100) NOT NULL`, `branch_id VARCHAR(64) NULL`, `kind VARCHAR(32) NOT NULL`, `unit_type VARCHAR(24) NOT NULL DEFAULT 'fixed'`, `unit_value NUMERIC(12,3) NOT NULL DEFAULT 0`, `amount NUMERIC(12,2) NOT NULL DEFAULT 0`, `effective_date VARCHAR(20) NULL`, `status VARCHAR(32) NOT NULL DEFAULT 'approved'`, `decision_revision INTEGER NOT NULL DEFAULT 1`, `is_deleted BOOLEAN NOT NULL DEFAULT FALSE`, `payload JSONB NOT NULL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
   - **`PRIMARY KEY (storage_key, id)`** لمنع أي تصادم بين المنشآت (`companies` / `storage_key`).
   - فهارس: `(storage_key, employee_id, effective_date DESC)`, `(storage_key, request_id)`, `(storage_key, is_deleted, updated_at DESC)`.
   - **الترحيل الشامل والكتابة العابرة (`Write-Through` + `Soft-Delete`):**
     - عند الإقلاع (idempotent under lock): تعبئة `public.adjustment_entries` من جميع صفوف `public.app_settings` (`FOR EACH key_name`).
     - جميع مسارات تعديل أو حذف `adjustments` (`/api/requests/decide`, `/api/sync/push`, `/api/requests/submit`, `POST /api/settings/slice` لشريحة `adjustments`, `POST /api/settings`, وإزالة خصومات `manual_punch` / `penalty_objection` / `cancel`) تكتب وتُعلّم `is_deleted = TRUE` في `public.adjustment_entries` ذرياً ضمن نفس التحديث حتى لا يُحيي الدمج عند الإقلاع (`Cold Boot`) أي سجل محذوف أو يطمس تعديلاً يدوياً.
2. **إزالة فهرس `idx_app_settings_val_gin` غير المستخدم:**
   - إزالة الفهرس (`DROP INDEX IF EXISTS public.idx_app_settings_val_gin;`) في الترحيل وتحديث ملفات التعريف (`schema.sql`, `database/schema_postgresql.sql`, `database/schema_supabase.sql`, `server/hr-backend.js`).
3. **التحديث الذري المستهدف عبر `jsonb_set` (`saveTargetedSlicesToStorage`):** *(قرار هندسي معتمد)*
   - عند تحديث شرائح محددة (بقائمة صريحة مثل `requests`, `adjustments`, `leaveRequests`, `leaveHistory`, `permissionRequests`, `permissions`, `shifts`, `lateIncidents`, `employees`, `loans`, `_deletedIds` دون مرفقات Base64 كبيرة):
     - تُطبَّق حراسات حماية الطمس (`protectShiftsAndLatePenaltiesAgainstStaleClobber`, `protectApprovedSideEffectsAgainstStaleClobber`) في الذاكرة **فقط** على الشرائح الداخلة ضمن `touchedSlices` (مع الحفاظ على حراسة `shifts`/`rosters` إذا مُرّرت).
     - تُكتب الشرائح المتأثرة إلى PostgreSQL عبر `jsonb_set` متداخل في `UPDATE public.app_settings` (مع استبدال `SAVE_STATE` الكامل في هذه المسارات) وإلى `Redis` + `sync_logs` (`TARGETED_SLICE`) مع إبطال كاش الرواتب غير المجمد فقط بالخلفية.
     - تُبقي `/api/requests/submit` آلية تجميع الدفعات **لكل `storage_key` على حدة (`Map<key, batch[]>`)** باستخدام `saveTargetedSlicesToStorage` لمنع اختلاط مفاتيح المنشآت.

### 4.2 الخادم والسلطة الحسابية الموحدة (`server/hr-backend.js` + `server/request-decision-executor.js` + `server/state-clobber-guard.js`)
1. **تفعيل قفل الدورة المجمدة على الخادم (`4xx` لغير المالك):** *(حسب قرارك)*
   - في كلٍ من `POST /api/requests/decide` و`POST /api/sync/push` (`DECIDE_REQUEST`): تحديد شهر الدورة للطلب (وتاريخ التعديل الجديد عند تغيير التاريخ في الإجازات/المكافآت)، فإذا كانت الدورة مجمدة (`isCycleFrozen(cycleMonth, settings.orgSettings)`) ولم يكن الفاعل `owner` (حسب `verifiedActor.verifiedRole === 'owner'`), يرفض الخادم الطلب برمز `403` برسالة واضحة: `🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب التعديل صلاحية المالك`.
2. **نقل/توحيد السلطة الحسابية على الخادم لثلاثة مسارات (`approve` + `update_attributes` + `cancel`/`reject`):** *(حسب قرارك)*
   - **المكافآت والخصومات (`adjustments`):**
     - توسيع `patchAttrKeys` (أو دمج الحقول المفحوصة من `sanitizeIncomingRequestForActor`) لحفظ كافة حقول المكافآت والخصومات في `public.requests` و`settings.requests`.
     - تشغيل `applyServerRequestDecisionSideEffects` أيضاً لـ `update_attributes`: يعيد الخادم احتساب القيمة المالية (`resolveAdjustmentAmountServer`)، يحدّث أو يُنشئ السجل في `settings.adjustments` مع رفع `decisionRevision` للسجل المتأثر فقط، ويزيل أي سجل مكرر لنفس `requestId` عند تبديل النوع (`bonus` ↔ `penalty`) بإضافته إلى `_deletedIds` و`public.adjustment_entries (is_deleted = TRUE)`.
   - **الإجازات ورصيد `compOffBalance`:**
     - ترحيل منطق احتساب فروقات الرصيد (`mutateLeaveRequestAttributes`) إلى دالة نقية مشتركة/خادمية في `request-decision-executor.js`: عند تعديل نوع الإجازة (مثلاً `comp_off` ↔ `annual` / `unpaid`) أو عدد الأيام، يعيد الخادم احتساب فرق `compOffBalance` بالضبط للموظف (`previousCompOffUsed - nextCompOffUsed`) ويحدّث `leaveRequests` + `leaveHistory` + `employees` مع قبول الدلتا المصغرة من الواجهة للتحقق المتبادل.
   - **الأذونات (`paid` / `unpaid` وتعديل الساعات):**
     - ترحيل منطق تحديث الإذن وتأثيره على التأخيرات (`rebuildEmployeeLatenessAfterPermissionChange` المصغّر المشترك بين العميل والخادم) إلى الخادم: عند تحويل الإذن إلى `unpaid` أو تغيير مدته (`hours` / `startTime` / `endTime`), يعيد الخادم احتساب `lateIncidents` و`shifts` لهذا اليوم أو الدورة للموظف مع قبول الدلتا المصغرة (`shiftsDelta`, `lateIncidentsDelta`) عند إرسالها والتحقق من اتساقها.
3. **إرجاع حزمة الدلتا الموثقة وبث `Socket.IO` خفيف بدون إرسال مصفوفات كاملة:** *(قرار هندسي معتمد)*
   - يعيد `POST /api/requests/decide` الحقول: `request`, `updatedSlicesDelta` (`requestsDelta`, `adjustmentsDelta`, `shiftsDelta`, `lateIncidentsDelta`, `employeesDelta`, `leaveRequestsDelta`, `leaveHistoryDelta`, `loansDelta`, `deletedIds`), `version`.
   - يبث الخادم `request:updated` + رسائل `entity:changed` ذرية لكل عنصر محدث أو محذوف (`entityId: item.id`, `action: 'update' | 'delete'`) بدلاً من بث `entityId: 'all'` بكامل آلاف السجلات في الذاكرة (مع تأكد معالج `useRealtimeSync.js` من دعم `action: 'delete' | 'update'` على `adjustments`, `shifts`, `lateIncidents`, `employees`, `leaveHistory`, `leaveRequests`).

### 4.3 الواجهة وطابور العمل بدون إنترنت (`Frontend` + `Offline Outbox`)
1. **مسار موحد ينتظر تأكيد الخادم السريع (`dispatchAtomicRequestDecision`):** *(حسب قرارك)*
   - استبدال الاستدعاءات الأربعة المتسلسلة (`decide` -> `slice` -> `saveStateLocally` -> `saveState`) في كلٍ من:
     - `RequestsModule.jsx` (`handleSavePreviewAdjustmentAttributes`, `handleSavePreviewLeaveAttributes`, `handleSavePreviewPermissionComp`, `handleSavePreviewPermissionDuration`, `handleApprove`, `handleReject`, `handleCancel`).
     - `useRequestsManager.js` (`handleApproveRequest`, `handleRejectRequest`).
     - `BranchManagerView.jsx` (`handleManagerApproveRequest`, `handleManagerRejectRequest`).
   - **خطوات التنفيذ لكل ضغطة زر:**
     1. قفل الزر مؤقتاً (`isSavingPreviewAttr = true` أو حالة قفل مماثلة).
     2. احتساب الحالة المحلية المتوقعة لتوليد الدلتا المصغرة (`updates` + دلتا اختيارية مصغرة للمعاينة).
     3. إرسال طلب وحيد ذري `POST /api/requests/decide`.
     4. **عند نجاح الخادم (`< 100ms`):** تطبيق `res.updatedSlicesDelta` الموثّق في `React state` + `IndexedDB` (`saveStateLocally`) + `BroadcastChannel`، تحرير الزر فوراً وإغلاق النافذة (في `approve_modified` / `approve`) وإظهار إشعار النجاح — **بدون أي نداء لاحق لـ `apiSaveSettingsSlice` أو `saveState` أو `enqueueRequestDecision`**.
     5. **عند رفض الخادم (`4xx` مثل دورة مجمدة أو صلاحيات):** عدم حفظ التغيير محلياً أو بثه، تحرير الزر فوراً وإظهار رسالة الخطأ الصريحة للمستخدم.
     6. **عند انقطاع الشبكة أو خطأ `5xx`:** تطبيق التعديل محلياً مع وضع علامة "بانتظار المزامنة"، وإضافته إلى `Offline Outbox` عبر `enqueueRequestDecision` (دون إضاعة عمل المستخدم).
2. **دعم `update_attributes` في `Offline Outbox` (`syncEngine.js` + `POST /api/sync/push`):** *(حسب قرارك)*
   - توسيع `enqueueRequestDecision` لتقبل `decision: 'update_attributes'` مع حمولة التعديلات (`updates`, `adminNotes`, `request` patch).
   - دعم `DECIDE_REQUEST` بحالة `decision === 'update_attributes'` في `POST /api/sync/push` بالمنطق الموحد نفسه (`applyServerRequestDecisionSideEffects` + فحص الدورة المجمدة + `saveTargetedSlicesToStorage`) مع تلافي ازدواج التنفيذ عند الاتصال بالإنترنت.
3. **اتساق `mutateAdjustmentRequestAndSyncState`:**
   - ضمان تمرير `decisionRevision`, `decisionUpdatedAt`, `status: 'approved'`, `adminApproved: true` على `syncedAdjustment` في العميل وتوحيد مطابقة المعرفات (`requestId`, `adj_bonus_`, `adj_pen_`, `adj_disc_`, `adj_req_`, `adj_`).

---

## 5. ما يُترك للمنفذ (Left to the Builder)
- تصميم واجهة الدالة المشتركة `dispatchAtomicRequestDecision` وترتيب المعاملات في `src/utils/`.
- مشاركة وحدة احتساب الأذونات/التأخيرات والإجازات النقية بين الواجهة والخادم (مثل استخلاص النواة النقية على غرار `server/loans-settlement-core.js` دون كسر الاعتماديات).
- بناء اختبارات الأداء والتكامل (`node:test`) وقياس زمن تنفيذ `POST /api/requests/decide` قبل التعديل وبعده عبر `server/performance-profiler.js`.
