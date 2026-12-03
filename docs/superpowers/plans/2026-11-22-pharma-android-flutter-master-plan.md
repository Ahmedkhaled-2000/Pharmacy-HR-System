# 📱 خطة التطوير والإصلاحات الهندسية المعمارية الشاملة لتطبيق PharmaSystem Android (Flutter)

> **وثيقة رقم:** `PS-MOBILE-PLAN-2026-001`  
> **تاريخ الإعداد:** 22 نوفمبر 2026  
> **الصفة الهندسية:** Lead Principal Software & Mobile Architect, Flutter Core Specialist & Senior UI/UX Engineer  
> **النطاق:** فحص جذور المشكلات، هندسة الحلول، وخطة العمل التنفيذية لتطبيق أندرويد الصيدليات الموحد  
> **الحالة:** جاهزة للاعتماد والمراجعة (Ready for Review & Execution)

---

## 1. 📌 ملخص الفحص الهندسي العميق والجذور التقنية (Root Causes Diagnosis)

### 🔴 المشكلة الأولى: انهيار التطبيق فجأة عند الضغط على "تفاصيل الاستعلام" في شاشة مركز الاستعلامات
* **الملف المعني:** `pharma_employee_app/lib/presentation/screens/outstock/pharmacy/sections/item_inquiries_section.dart` (السطور 90–335 و 800–845).
* **الجذر البرمجي الدقيق (The Root Causes):**
  1. **خطأ الـ Constraints غير المحدودة في فلاتر (Unbounded Width RenderWrap Assertion):**  
     داخل دالة `_showReplyDetailsModal` يتم بناء `AlertDialog`، وتمرير ودجت `Wrap` مباشرة داخل وسيط `actions: [ Wrap(...) ]`. في Material 3 بداخل إطار عمل Flutter، يتم قياس ودجات `actions` عبر `OverflowBar` بقيود عرض غير محدودة (`constraints.maxWidth == double.infinity`). وعندما يتم قياس `RenderWrap` ذي الاتجاه الأفقي بعرض لانهائي، يرمي محرك فلاتر فوراً الاستثناء الشهير:  
     `A RenderWrap must not be given unbounded width.`  
     مما يفجر استثناء الواجهة الذي يلتقطه `ErrorWidget.builder` في `main.dart` ويحول التطبيق فورياً لشاشة الانهيار والحماية الحمراء (كما ظهر في الصورة 2).
  2. **خطأ عدم تطابق نوع البيانات (Type Mismatch on procurement_reply):**  
     حقل `procurement_reply` في قاعدة بيانات PostgreSQL وخادم Node.js نوعه `JSONB`، ويعود في استجابة الـ API ككائن خريطة `Map<String, dynamic>` (يحتوي `notes`, `items`, `approvedPrice`...). الكود في السطر 95 والسطر 183 يعامل `replyText` كنص ويمرره مباشرة إلى ودجت `Text(replyText)`. تمرير `Map` إلى `Text` يسبب انهيار وقت التشغيل: `type '_Map<String, dynamic>' is not a subtype of type 'String'`.
  3. **غياب شاشة مخصصة لحالة "بانتظار الرد (Pending)":**  
     الزر المعروض على البطاقة هو "تفاصيل الاستعلام ℹ️" (للطلبات المعلقة كما بالصورة 1)، لكن الدالة المستدعاة كانت تفترض أن الطلب تم الرد عليه من إدارة المشتريات وتحاول طباعة إيصال أو إرسال واتساب لرد لم يصدر بعد!

---

### 🔴 المشكلة الثانية: تجمد التطبيق وتعطل زر تسجيل الدخول بعد تسجيل الخروج
* **الملفات المعنية:**  
  - `pharma_employee_app/lib/main.dart` (السطور 212–340 - `AppAuthGate`).
  - `pharma_employee_app/lib/presentation/screens/auth/login_screen.dart` (السطر 53).
  - `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart` (السطور 1650–1662).
  - `pharma_employee_app/lib/presentation/screens/workspace/workspace_selection_screen.dart` (السطور 58–65).
* **الجذر البرمجي الدقيق (The Root Causes):**
  1. **تدمير بوابة المصادقة الجذرية (`AppAuthGate`) عبر `pushAndRemoveUntil`:**  
     في التطبيق، تم تصميم `AppAuthGate` في `main.dart` كبوابة تفاعلية (Reactive Root Gate) تراقب `authProvider` وتغير الشاشة تلقائياً بين `LoginScreen` و `DashboardScreen` و `WorkspaceSelectionScreen`.  
     عند الضغط على "تسجيل الخروج"، كانت دوال الخروج تقوم باستدعاء:  
     `Navigator.of(context, rootNavigator: true).pushAndRemoveUntil(MaterialPageRoute(builder: (_) => const LoginScreen()), (route) => false);`  
     هذا الاستدعاء مسح ودمر شجرة الملاحة الجذرية بما فيها `AppAuthGate` واستبدلها بـ `LoginScreen` معزولة تماماً.
  2. **غياب التوجيه بعد نجاح تسجيل الدخول في `LoginScreen`:**  
     داخل `_submitLogin` في `LoginScreen`، يعتمد المبرمج على الملاحظة:  
     `// التوجيه يدار تلقائياً وبتناغم كامل عبر AppAuthGate عند تحديث حالة authProvider`  
     `await ref.read(authProvider.notifier).login(code, pass);`  
     وبما أن `AppAuthGate` تم نسفها من الـ Navigator عند الخروج، فإن `LoginScreen` المعزولة تظل معروضة على الشاشة للأبد بعد نجاح تسجيل الدخول! حالة `authState.isAuthenticated` تصبح `true`، ولكن لا توجد أي ودجت تستبدل الشاشة، فيبدو التطبيق متجمداً والزر لا يستجيب لأي ضغطة إضافية حتى يتم قتل التطبيق وتشغيله من جديد!

---

### 🔴 المشكلة الثالثة: ظهور صلاحيات ومساحات عمل لموظفين لم يمنحها المالك لهم
* **الملفات المعنية:**  
  - `server/hr-backend.js` (السطور 5499–5513).
  - `pharma_employee_app/lib/data/models/user_model.dart` (السطور 48–100).
  - `pharma_employee_app/lib/data/repositories/employee_repository.dart` (السطور 1162–1167).
  - `pharma_employee_app/lib/presentation/providers/outstock/outstock_workspace_provider.dart` (السطور 139–170).
* **الجذر البرمجي الدقيق (The Root Causes):**
  1. **تسريب الصلاحيات في السيرفر عبر حقل `outstockRole` المنفصل:**  
     في `server/hr-backend.js`، عند تسجيل دخول الموظف، كان السيرفر يفحص `isProcMgr` بشكل صحيح، ولكنه عند تعيين `outstockRole` كان يكتب:  
     `outstockRole: isProcMgr ? 'procurement_manager' : (uAccess?.permissions?.outstockHandling?.role || null)`  
     إذا كان المالك قد عيّن دور مدير مشتريات سابقاً ثم عطل الصلاحية بجعل `enabled: false` أو `isEnabled: false`، فإن `outstockRole` كان يظل محتفظاً بقيمة `'procurement_manager'`!
  2. **تجاوز فحص `enabled` في `user_model.dart` و `employee_repository.dart`:**  
     داخل `user_model.dart` (السطر 70):  
     `return outstockRole == 'procurement_manager' || ...`  
     هذا الشرط يتحقق من السلسلة النصية لـ `outstockRole` حتى لو كان كائن `unifiedAccess` يحمل `isEnabled: false` أو `outstockHandling.enabled: false`.  
     وكذلك في `employee_repository.dart` (السطر 1162): تم استخراج الدور دون التأكد من أن الصلاحية مفعلة `enabled == true`.  
     هذا التراخي سمح لموظف مثل بلال (الصورة 4) بالحصول على بطاقة "مدير مشتريات (مركزي)" في بوابة مساحات العمل رغم عدم اعتمادها من المالك!

---

### 🔴 المشكلة الرابعة: جلب وعرض بيانات الفرعين معاً عند تحديد فرع معين في سجل البصمات والورديات
* **الملفات المعنية:**  
  - `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart` (السطر 66 والسطر 1895).
  - `pharma_employee_app/lib/presentation/screens/ledger/attendance_history_screen.dart` (السطور 45–60).
* **الجذر البرمجي الدقيق (The Root Causes):**
  1. **انعزال متغير الفرع المختار (`_selectedBranchId`) داخل حالة `DashboardScreen` المحلية:**  
     في `DashboardScreen`، كان اختيار الفرع من الهيدر العلوي يخزن في متغير محلي `_selectedBranchId` خاص بـ State الهوم، ولم يكن مربوطاً بـ Riverpod Provider عام.
  2. **إسقاط الفلترة بالفرع في `AttendanceHistoryScreen`:**  
     عند التنقل لتبويب "سجل البصمات"، يتم استدعاء `const AttendanceHistoryScreen()` دون تمرير أي فرع. وداخل الشاشة، كان كود الفلترة يقتصر فقط على:  
     `allRecords.where((r) => currentCycleRange.containsDateStr(r.date)).toList()`  
     دون أي فلترة على `r.branchId` أو `r.branchName`. ولهذا تظهر ورديات "عماد القيم - المخزن" و "المدينة الجامعية - عزبة سعد" متداخلة معاً في نفس القائمة (كما ظهر في الصورة 5).

---

### 🔴 المشكلة الخامسة: عدم تثبيت الفرع المحدد تلقائياً في شاشات تقديم الطلبات ومنع تبديله إلا في وضع "جميع الفروع"
* **الملفات المعنية:**  
  - `pharma_employee_app/lib/presentation/screens/requests/leave_request_form.dart` (السطور 57–72).
  - `pharma_employee_app/lib/presentation/screens/requests/permission_form.dart` (السطور 32–47).
  - `pharma_employee_app/lib/presentation/screens/requests/loan_request_form.dart` (السطور 33–48).
  - `pharma_employee_app/lib/presentation/screens/requests/missed_punch_form.dart`.
  - `pharma_employee_app/lib/presentation/screens/requests/shift_swap_form.dart`.
* **الجذر البرمجي الدقيق (The Root Causes):**
  1. **التعيين الافتراضي الأعمى لأول فرع:**  
     كافة نماذج الطلبات كانت تقرأ `user.branches.first` أو `user.branchId` عند فتح النموذج، متجاهلة تماماً الفرع الذي يتواجد فيه الموظف حالياً أو الفرع الذي اختاره من الهيدر العلوي.
  2. **إتاحة قائمة الفروع دائماً للتغيير العشوائي:**  
     حقل "الفرع المطلوب للطلب" كان يظهر كـ Dropdown قابل للفتح والتبديل بحرية (كما بالصورة 6)، مما يسمح للموظف بتقديم إجازة أو إذن على فرع بينما هو يعمل في فرع آخر، مما يربك مديري الفروع والاعتمادات.

---

## 2. 🏗️ المعمارية الهندسية الشاملة للحلول (Architectural Master Plan)

```mermaid
flowchart TD
    subgraph StateManagement ["Riverpod Core State Architecture"]
        BFilter["activeBranchFilterProvider (StateNotifier)"]
        AuthNotifier["authProvider (AuthNotifier)"]
        WSNotifier["outstockWorkspaceProvider"]
    end

    subgraph AuthLifecycle ["1. دورة تسجيل الدخول والخروج المناعية"]
        LogoutBtn["تسجيل الخروج"] --> ResetAll["تفريغ الكاش والـ Reset"]
        ResetAll --> GateNav["التوجيه الحصري إلى AppAuthGate"]
        GateNav --> LoginUI["LoginScreen داخل شجرة AppAuthGate"]
        LoginUI --> AuthListen["ref.listen(authProvider) -> تبديل فوري 0ms"]
    end

    subgraph SecurityShield ["2. صمام أمان الصلاحيات وحوكمة المالك"]
        ServerResp["استجابة السيرفر"] --> StrictCheck{"هل الصلاحية مفعلة صراحة؟\nisEnabled == true && enabled == true"}
        StrictCheck -- "نعم" --> GrantAccess["منح مساحة العمل"]
        StrictCheck -- "لا / ملغاة" --> StripAccess["حجب فوري لمساحة المشتريات والتجميل"]
    end

    subgraph MultiBranchSync ["3. تزامن الفروع وسجل البصمات والطلبات"]
        BranchPicker["اختيار الفرع من الهيدر"] --> BFilter
        BFilter --> AttendHist["سجل البصمات: فلترة دقيقة حسب الفرع المختار"]
        BFilter --> ReqForms["نماذج الطلبات: قفل وتثبيت الفرع تلقائياً"]
        ReqForms --> ModeCheck{"هل الوضع: جميع الفروع؟"}
        ModeCheck -- "فرع محدد" --> LockBranch["قفل الحقل 🔒 ومنع التبديل"]
        ModeCheck -- "جميع الفروع" --> UnlockBranch["فتح الـ Dropdown للاختيار"]
    end
```

---

## 3. 📋 خطة المهام التنفيذية خطوة بخطوة (Actionable Execution Tasks)

### 🧩 المهمة الأولى: إعادة هندسة نافذة تفاصيل الاستعلام وإصلاح انهيار `ItemInquiriesSection`
* **الملفات المستهدفة:**
  - تعديل: `pharma_employee_app/lib/presentation/screens/outstock/pharmacy/sections/item_inquiries_section.dart`
  - إنشاء: ودجت تفاصيل الاستعلام المستقلة والآمنة `InquiryDetailsSheet`.
* **خطوات العمل الدقيقة:**
  1. إزالة استخدام `AlertDialog` مع `Wrap` داخل `actions` نهائياً لتفادي استثناء `Unbounded Width`.
  2. استبدال النافذة بـ `showModalBottomSheet` حديثة ذات حواف دائرية وانزلاق سلس متوافقة مع الـ Design System (نظام التصميم الموحد).
  3. المعالجة الذكية لحقل `procurement_reply`:
     - إذا كان `Map`: استخراج `notes` أو `message` و `items` و `approvedPrice` بدقة وأمان.
     - إذا كان `String`: عرضه كنص.
     - إذا كان `null` والطلب `pending`: إظهار بطاقة توضيحية احترافية بحالة المتابعة لدى المشتريات (مع وقت وتاريخ الإرسال، وبيانات الصيدلي المسؤول، وبيانات العميل، وتفاصيل الاستفسار).
  4. تطهير دالة `_formatDateTime` لمنع أي `RangeError` عبر استخدام `length >= 16 ? raw.substring(0, 16) : raw`.
  5. دعم أزرار تفاعلية واضحة: (نسخ الرد، طلب عميل فوري بالصنف، واتساب العميل، وطباعة الإيصال إن وجد رد).

---

### 🧩 المهمة الثانية: إصلاح تجمد تسجيل الدخول وتحصين دورة الخروج في `AppAuthGate`
* **الملفات المستهدفة:**
  - تعديل: `pharma_employee_app/lib/presentation/screens/auth/login_screen.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/workspace/workspace_selection_screen.dart`
  - تعديل: `pharma_employee_app/lib/presentation/widgets/navigation/pharmacy_navigation_drawer.dart`
  - تعديل: `pharma_employee_app/lib/presentation/widgets/navigation/procurement_navigation_drawer.dart`
* **خطوات العمل الدقيقة:**
  1. منع استخدام `Navigator.pushAndRemoveUntil` لتوجيه المستخدم إلى `LoginScreen` مجردة.
  2. تحويل وجهة الخروج الحتمية لتكون: `Navigator.of(context, rootNavigator: true).pushAndRemoveUntil(MaterialPageRoute(builder: (_) => const AppAuthGate()), (route) => false);`.
  3. داخل `LoginScreen`:
     - إضافة مستمع تفاعلي `ref.listen<AuthState>(authProvider, (prev, next) { ... })`.
     - بمجرد نجاح تسجيل الدخول (`next.isAuthenticated == true && next.user != null`)، يتم فحص حالة الـ Navigator وتوجيهه بسلاسة ودون أدنى تعليق إلى الشاشة المناسبة (بوابة مساحات العمل أو الداشبورد).
  4. تفريغ وتنظيف مؤشرات ومتحكمات النصوص `_codeController` و `_passwordController` عند الخروج.

---

### 🧩 المهمة الثالثة: سد ثغرة تسريب الصلاحيات وحوكمة وصول الموظفين
* **الملفات المستهدفة:**
  - تعديل: `server/hr-backend.js` (مسار `/api/auth/login`).
  - تعديل: `pharma_employee_app/lib/data/models/user_model.dart`.
  - تعديل: `pharma_employee_app/lib/data/repositories/employee_repository.dart`.
  - تعديل: `pharma_employee_app/lib/presentation/providers/outstock/outstock_workspace_provider.dart`.
* **خطوات العمل الدقيقة:**
  1. في خادم السيرفر `server/hr-backend.js`:
     - منع تعيين `outstockRole` إلا إذا كانت الصلاحية مفعلة صراحة: `(uAccess?.isEnabled !== false && uAccess?.permissions?.outstockHandling?.enabled === true)`.
  2. في `user_model.dart`:
     - إعادة كتابة `isProcurementManager` و `isCosmeticsOfficer` و `isPharmacyOutstockAuthorized`:
       التحقق الصارم من أن كائن `unifiedAccess` مفعل (`isEnabled !== false`) وأن الصلاحية الفرعية مفعلة (`enabled == true`).
       عدم الاعتماد على مجرد نص `outstockRole` القديم المخزن إن كانت صلاحيات المالك الحالية تعطل ذلك.
  3. في `employee_repository.dart`:
     - تطهير استخراج `resolvedOutstockRole` بحيث لا يُقرأ إلا إذا كان `outstockHandling['enabled'] == true`.
  4. في `outstock_workspace_provider.dart`:
     - التأكد من أن المستخدم صاحب الدور الفردي بالـ HR ينتقل مباشرة لبوابته الشخصية دون عرض مساحات عمل غير مصرح له بها.

---

### 🧩 المهمة الرابعة: إنشاء محرك إدارة الفروع الموحد وفلترة سجل البصمات بدقة 100%
* **الملفات المستهدفة:**
  - إنشاء: `pharma_employee_app/lib/presentation/providers/active_branch_provider.dart`.
  - تعديل: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`.
  - تعديل: `pharma_employee_app/lib/presentation/screens/ledger/attendance_history_screen.dart`.
* **خطوات العمل الدقيقة:**
  1. إنشاء `ActiveBranchNotifier` في Riverpod لتخزين وإدارة الفرع النشط للموظف المتعدد الفروع:
     - القيمة الافتراضية: فرع الموظف الأول، أو 'all' (جميع الفروع) وفق اختياره.
     - يوفر دوال: `setBranch(String branchId, String branchName)` و `setAllBranches()`.
  2. ربط اختيار الفرع في هيدر الداشبورد بالـ Provider الجديد.
  3. في `AttendanceHistoryScreen`:
     - الاستماع إلى `activeBranchFilterProvider`.
     - إضافة فلترة ذكية للسجلات:
       إذا كان الفرع المختار محدد (`!= 'all' && != ''`): تتم تصفية سجلات البصمات والورديات لتشمل فقط الوردية التابعة لهذا الفرع بمطابقة الـ `branchId` أو الـ `branchName`.
     - إضافة شريط فلترة علوي أنيق داخل شاشة السجل يوضح الفرع المفلتر ويتيح التبديل السريع بين الفروع أو "عرض جميع الفروع".

---

### 🧩 المهمة الخامسة: تثبيت الفرع وقفله تلقائياً في شاشات تقديم كافة الطلبات
* **الملفات المستهدفة:**
  - تعديل: `pharma_employee_app/lib/presentation/screens/requests/leave_request_form.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/requests/permission_form.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/requests/loan_request_form.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/requests/missed_punch_form.dart`
  - تعديل: `pharma_employee_app/lib/presentation/screens/requests/shift_swap_form.dart`
* **خطوات العمل الدقيقة:**
  1. قراءة `activeBranchFilterProvider` عند فتح أي نموذج طلب.
  2. تطبيق منطق العمل الذكي المطلوب:
     - **الحالة الأولى (الموظف محدد فرعاً معيناً):**
       - يتم ضبط `_selectedBranchId` و `_selectedBranchName` تلقائياً على هذا الفرع المختار.
       - يتم قفل حقل اختيار الفرع في الواجهة (Locked Mode) وإظهاره في كارت أنيق يحمل أيقونة القفل `🔒` وشارة "الفرع المعتمد للطلب: [اسم الفرع] (مثبت تلقائياً حسب الفرع المختار)".
       - منع فتح الـ Dropdown أو تبديل الفرع لتفادي أي أخطاء بشرية.
     - **الحالة الثانية (الموظف في وضع "جميع الفروع" أو حسابه بفرع واحد):**
       - في وضع "جميع الفروع"، يتاح له اختيار الفرع التابع له هذا الطلب من القائمة المنسدلة لاعتماده من مدير ذلك الفرع.

---

## 4. 💡 اقتراحات عبقرية احترافية لتطوير تطبيق أندرويد الصيدليات وجعله متكاملاً وخالياً من الأخطاء

1. **إضافة نظام المزامنة اللحظية في الخلفية مع WebSocket Heartbeat الذكي:**
   تزويد التطبيق بنظام نبضات ذري (Smart Ping-Pong) لخدمة السوكيت، بحيث إذا تم تعديل صلاحيات الموظف أو طلباته في الـ Web Dashboard من قِبل المالك، تتحدث واجهة هاتف الموظف في جزء من الثانية (0ms) دون الحاجة لإعادة الدخول.
2. **شريط حالة الشبكة والـ Offline Mode المحسّن (Connectivity Banner):**
   إظهار كبسولة طافية عائمة في أعلى التطبيق توضح حالة الاتصال وقائمة الطلبات والبصمات المعلقة التي تنتظر المزامنة تلقائياً بمجرد عودة الإنترنت.
3. **تفعيل الـ Haptic Feedback (الاهتزاز اللمسي الذكي):**
   إضافة اهتزازات لمسية خفيفة عند مسح البصمة، قبول الطلب، أو تأكيد الاستعلام، مما يمنح التطبيق طابع الـ Native Premium العالي.
4. **تحديث الكاش الذكي التزايدي (Incremental Hive Storage):**
   فصل كاش الورديات عن كاش الطلبات لتفادي إعادة قراءة المستندات الضخمة وتحسين سرعة استجابة الشاشات بمعدل 60FPS ثابت على كافة أجهزة أندرويد الاقتصادية.
5. **معالج أخطاء مخصص لكل قطاع (Section-Level Error Boundaries):**
   بدلاً من استدعاء شاشة استعادة النظام على كامل التطبيق عند حدوث خطأ في ودجت فرعية، يتم عزل الخطأ داخل البطاقة أو القسم فقط مع زر "إعادة محاولة تحميل القسم"، مما يحافظ على استمرارية عمل بقية شاشات التطبيق بنسبة 100%.

---

## 5. 🛡️ خطة التحقق والضمان الهندسي (Verification & Testing Plan)

1. **اختبار مركز الاستعلامات:**
   - فتح استعلام معلق والضغط على "تفاصيل الاستعلام" والتأكد من فتح النافذة بنعومة تامة دون أي انهيار.
   - فتح استعلام تم الرد عليه واختبار نسخ الرد وإنشاء الطلب.
2. **اختبار دورة تسجيل الدخول والخروج:**
   - تسجيل الخروج من الداشبورد ومن شاشة مساحات العمل.
   - تسجيل الدخول مجدداً لنفس الموظف ولموظف آخر والتأكد من التحويل التلقائي الفوري دون تجمد.
3. **اختبار تدقيق الصلاحيات:**
   - الدخول بحساب الموظف بلال والتأكد من حجب مساحة المشتريات وعرض بوابته الشخصية فقط.
   - اختبار منح وإلغاء الصلاحية من لوحة المالك والتحقق من التحديث الفوري.
4. **اختبار فلترة الفروع وسجل البصمات:**
   - الدخول بموظف متعدد الفروع واختيار فرع "عماد القيم - المخزن".
   - فتح "سجل البصمات" والتأكد من ظهور ورديات هذا الفرع فقط.
   - التبديل لفرع "المدينة الجامعية" والتأكد من تحديث القائمة فوراً.
   - التبديل لوضع "كافة الفروع" والتأكد من عرض ورديات كافة الفروع.
5. **اختبار قفل وتثبيت الفرع في الطلبات:**
   - فتح نموذج طلب إجازة أثناء تحديد فرع معين والتأكد من قفل الفرع تلقائياً وظهور أيقونة القفل.
   - التبديل لوضع "جميع الفروع" وفتح النموذج والتأكد من إمكانية اختيار الفرع يدوياً.
