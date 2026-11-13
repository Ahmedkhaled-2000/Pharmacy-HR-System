# 🔗 خريطة التكامل والربط الشامل للعمليات
## 09_FULL_INTEGRATION_MAP.md — التتبع الطبوغرافي الشامل من زر الواجهة إلى قاعدة البيانات

---

### 1. منهجية خريطة التكامل (Integration Tracing Model)

لضمان سلامة كل عملية داخل **PharmaSystem HR**، يتم تتبع مسار التنفيذ الكامل وفق النموذج المؤسسي الإلزامي الصارم:

$$\text{Page} \rightarrow \text{Component} \rightarrow \text{Button} \rightarrow \text{Handler} \rightarrow \text{Function} \rightarrow \text{API} \rightarrow \text{Middleware} \rightarrow \text{Backend Service} \rightarrow \text{Database} \rightarrow \text{Outbox} \rightarrow \text{Side Effects} \rightarrow \text{UI Update}$$

---

### 2. التتبع الكامل لأهم 5 مسارات تشغيلية في المنظومة

---

#### المسار الأول: تقديم طلب إجازة موظف (Employee Leave Application Workflow)

```mermaid
flowchart TD
    Step1["📱 Page: EmployeePortalView.jsx<br/>/portal/requests/leave"] -->
    Step2["🧩 Component: leave_request_form.dart / LeaveRequestModal.jsx"] -->
    Step3["🔘 Button: 'إرسال طلب الإجازة' (Submit)"] -->
    Step4["⚡ Handler: onSubmit / handleSubmitRequest"] -->
    Step5["📦 Function: enqueueNewRequest() في syncEngine.js"] -->
    Step6["🌐 API Call: POST /api/sync/push أو /api/requests"] -->
    Step7["🛡️ Middleware: verifyClientRequest() + express.json()"] -->
    Step8["⚙️ Backend Service: requestBatchQueue + hr-backend.js:5358"] -->
    Step9["🗄️ Database Table: INSERT INTO public.requests (status: PENDING)"] -->
    Step10["📬 Outbox / Broadcast: io.emit('request:created')"] -->
    Step11["💬 Notification: إرسال تنبيه واتساب للمدير المباشر"] -->
    Step12["🔄 Sync & UI: ظهور الطلب في شاشة ApprovalCenterModule فوراً"]
```

- **تدقيق نقاط المسار:**
  - **الربط بالزر:** سليم؛ الزر يستدعي المعالج الصحيح مع فحص التحقق من المدخلات (Validation).
  - **طبقة الشبكة:** يدعم العمل أوفلاين عبر `offline_outbox_box` في حال انقطاع النت.
  - **نقطة الضعف المرصودة:** يتم إدراج الطلب في جدول `requests` وأيضاً دمجه في مصفوفة `leaveRequests` داخل `app_settings`. إذا فشل أحدهما يحدث انقسام في البيانات.

---

#### المسار الثاني: اعتماد طلب إجازة من الإدارة (Leave Approval Decision Workflow)

```mermaid
flowchart TD
    Step1["🏢 Page: ApprovalCenterModule.jsx"] -->
    Step2["🧩 Component: RequestDetailsModal.jsx"] -->
    Step3["🔘 Button: 'اعتماد الطلب نهائياً' (Approve)"] -->
    Step4["⚡ Handler: handleApproveRequest(requestId)"] -->
    Step5["📦 Function: apiSubmitRequestDecision() في apiClient.js:643"] -->
    Step6["🌐 API Call: POST /api/requests/decide"] -->
    Step7["🛡️ Middleware: verifyClientRequest() [Auth Guard]"] -->
    Step8["⚙️ Backend: hr-backend.js:3174 (decide handler)"] -->
    Step9["🗄️ Database 1: UPDATE public.requests SET status = 'APPROVED'"] -->
    Step10["🗄️ Database 2: INSERT INTO public.request_status_history"] -->
    Step11["🗄️ Database 3: UPDATE public.app_settings (jsonb_set array)"] -->
    Step12["💬 Side Effect: sendUniversalWhatsAppAlert() للموظف"] -->
    Step13["⚡ Realtime: io.emit('request:updated')"] -->
    Step14["🖥️ UI Update: تحول شارة الطلب إلى 'معتمد أخضر' لكافة الأجهزة"]
```

- **تدقيق نقاط المسار:**
  - **الخلل الحرج:** الخطوات 9 و 10 و 11 غير محاطة بمعاملة ذرية `BEGIN TRANSACTION`.
  - **التأثير:** الخطوة 11 (تحديث JSONB) قد تفشل أو تتأخر، فيبقى الطلب معتمداً في جدول `requests` ومسجلاً كمعلق في `app_settings`!

---

#### المسار الثالث: تسجيل حركة بصمة على ماكينة ZKTeco (Biometric Punch Workflow)

```mermaid
flowchart TD
    Step1["⏰ Hardware: ماكينة البصمة ZKTeco (MB20)"] -->
    Step2["🔘 Action: موظف يضع بصمة إصبعه أو وجهه"] -->
    Step3["🌐 HTTP POST: /cdata?SN=... (ADMS Push Port 80)"] -->
    Step4["🛡️ Reverse Proxy: Nginx Bypass (لا توجيه لـ 443)"] -->
    Step5["⚙️ Backend Service: biometric-manager.js:parseCdata()"] -->
    Step6["🗄️ Database 1: INSERT INTO public.biometric_raw_punches"] -->
    Step7["🕒 Algorithm: resolveOvernightOperationalDate() (توقيت مصر)"] -->
    Step8["🗄️ Database 2: UPDATE / INSERT INTO public.shifts"] -->
    Step9["⚡ Cache Update: Redis SET hr:settings:activeShifts"] -->
    Step10["💬 Notification: إرسال رسالة واتساب لحظية للموظف"] -->
    Step11["📡 WebSocket: io.emit('delta:sync', { activeShifts })"] -->
    Step12["🖥️ UI Update: تفعيل شارة 'حضور حي 🟢' وعداد الوردية في المتصفح"]
```

- **تدقيق نقاط المسار:**
  - **التقييم:** محرك البصمات من أفضل محركات النظام، ويعالج بدقة الورديات العابرة لمنتصف الليل (`Overnight Shifts`) بفضل نافذة الاسترداد الحاكمة لمسافة 20 ساعة.

---

#### المسار الرابع: احتساب واعتماد مسير الرواتب الشهري (Payroll Ledger Workflow)

```mermaid
flowchart TD
    Step1["💰 Page: PayrollModule.jsx"] -->
    Step2["🧩 Component: PayrollTableGrid.jsx"] -->
    Step3["🔘 Button: 'تحديث الحسابات وتدقيق المسير'"] -->
    Step4["📦 Function: calculateAuthoritativeCycleSummary() في unifiedPayrollEngine.js"] -->
    Step5["⚙️ Core Math: Hourly Rate = Monthly Hourly Rate / 26"] -->
    Step6["🔍 Settlement: استرداد أقساط السلف عبر computeEmployeeLoanDeductionsForPeriod()"] -->
    Step7["🔄 Secondment: مطابقة الفروع وحساب بدل الانتداب secondmentAllowance"] -->
    Step8["📑 Modal: PayslipPrintModal.jsx (طباعة كشوف A4 المعتمدة)"] -->
    Step9["💾 Save: حفظ مسير الشهر في الأرشيف المالي"]
```

- **تدقيق نقاط المسار:**
  - **التقييم:** الحسابات دقيقة بنسبة 100% ومطابقة بين كافة الشاشات والتقارير المطبوعة.

---

#### المسار الخامس: القيد المحاسبي المزدوج في الحسابات العامة (General Ledger Entry)

```mermaid
flowchart TD
    Step1["📒 Page: AccountsSystemView.jsx"] -->
    Step2["🧩 Component: NewJournalEntryModal.jsx"] -->
    Step3["🔘 Button: 'ترحيل القيد اليومي' (Post Entry)"] -->
    Step4["⚡ Handler: handlePostJournalEntry()"] -->
    Step5["🌐 API: POST /api/accounts/journal-entries"] -->
    Step6["⚙️ Backend: hr-backend.js:636 (acc_journal_entries)"] -->
    Step7["🛡️ DB Constraint: chk_balanced_entry (total_debit = total_credit)"] -->
    Step8["🗄️ DB 1: INSERT INTO public.acc_journal_entries"] -->
    Step9["🗄️ DB 2: INSERT INTO public.acc_journal_lines (Lines detail)"] -->
    Step10["🗄️ DB 3: UPDATE acc_accounts SET current_balance = ..."] -->
    Step11["🖥️ UI Update: تحديث ميزان المراجعة والأرصدة في الوقت الحقيقي"]
```

- **تدقيق نقاط المسار:**
  - **التقييم:** معمارية محاسبية ممتازة ومحصنة بقيد التوازن الشكلي (`chk_balanced_entry`).

---

### 3. خريطة الارتباطات والاعتماديات بين الوحدات (Cross-Module Dependency Matrix)

| الوحدة المصدرية | تعتمد على الوحدات التالية | طبيعة الارتباط | نقطة الخطورة المحتملة |
| :--- | :--- | :--- | :--- |
| **الرواتب (Payroll)** | الورديات + البصمات + السلف + الانتدابات + اللوائح | ارتباط وظيفي وحسابي كامل | أي تكرار أو حذف في سجلات الورديات يشوه صافي الراتب. |
| **البصمات (Attendance)** | ماكينات ZK + الفروع + الموظفين + توقيت مصر | استقبال عتادي وشبكي لحظي | انقطاع الكهرباء أو الإنترنت بالفرع يؤخر وصول الحزم. |
| **الطلبات (Requests)** | الموظفين + صلاحيات الإدارة + إشعارات الواتساب | مسار اعتماد متسلسل | ارتداد الحالة عند حفظ العميل لـ State قديمة. |
| **المخزون (Stock)** | الأدوية + فروع المبيعات + فواتير الموردين | حركات جردية ومشتريات | تحديث الأرصدة بدون Row Lock قد يسبب رصيد سالب. |
| **المزامنة (Sync)** | Redis + PostgreSQL + WebSockets + LocalDB | نقل وبث البيانات بين الطبقات | تضارب نسختين بحجم 4MB عند الاستعادة. |
