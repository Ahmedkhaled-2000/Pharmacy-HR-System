# خطة التنفيذ المعتمدة: نظام إدارة والتحكم في صلاحيات صفحات تطبيق الأندرويد للهواتف الذكية (Android Dynamic Screen Permissions & Granular RBAC Suite)

> **وثيقة رقم:** `PLN-PHARMA-ANDROID-RBAC-2026`  
> **تاريخ الإعداد:** 18 نوفمبر 2026  
> **المرجع والهدف:** تلبية المتطلبات الإدارية العليا بتوفير لوحة تحكم كاملة وشاملة لصلاحيات صفحات وميزات تطبيق الأندرويد للهواتف الذكية مع دعم التخصيص للموظف، الفرع، أو التعميم العام، والإنفاذ اللحظي في الهاتف مع التنبيه المنبثق الفوري.  
> **المعمارية:** مصفوفة صلاحيات هرمية متعددة المستويات (Cascading RBAC: Employee > Branch > Global Organization > System Defaults) مع حارس تنقل مركزي في فلاتر (Centralized Flutter Navigation Guard & Real-Time Hydration).

---

## 1. 🎯 الأهداف الهندسية للمشروع (Core Objectives)

1. **إضافة لوحة إدارة الصلاحيات التفاعلية (Web Admin Panel):**
   - دمج وحدة تحكم متطورة داخل تبويب `📱 تطبيق الأندرويد (APK)` في صفحة إعدادات الإدارة العليا (`SettingsModule.jsx` و `AndroidAppDownloadCard.jsx`).
2. **تغطية شاملة لكافة صفحات وميزات تطبيق الأندرويد (Full Screen Coverage):**
   - تغطية الـ 20 شاشة وميزة في التطبيق (لوحة التحكم، البصمة والكشك، سجل الحضور، الجدول الشهري، الرواتب، المكافآت والخصومات، مركز الطلبات بكافة أنواعه الـ 6، الجزاءات، اللائحة، التقييمات، دليل الفروع، الملف الشخصي، الإعدادات).
3. **تخصيص هرمي ثلاثي النطاقات (Tri-Level Granular Scoping):**
   - نطاق التعميم العام (Global Default) على جميع الموظفين.
   - نطاق الفرع (Branch Override) لجميع موظفي فرع معين.
   - نطاق الموظف الفردي (Employee Override) باستثناءات دقيقة خاصة به.
4. **حارس الملاحة الفوري والنافذة المنبثقة في أندرويد (Flutter Navigation Guard & Access Denied Dialog):**
   - منع فتح أي شاشة ملغاة صلاحيتها فورياً سواء من الشريط السفلي، القائمة الجانبية (Drawer)، أو كروت الصفحة الرئيسية.
   - إظهار نافذة منبثقة راقية (Modal Dialog) بتصميم Fluent / Material 3 تهتز خفيفاً (Haptic Feedback) وتشعر الموظف بأن الصفحة غير مصرح له بدخولها بناءً على توجيهات الإدارة العليا.
5. **مزامنة فورية حية (Real-Time In-Memory Sync):**
   - تحديث الصلاحيات في الهاتف لحظياً عبر كاش الذاكرة وصندوق Hive دون اشتراط تسجيل الخروج.

---

## 2. 🏗️ معمارية البيانات والنموذج الهرمي (Data Model & Policy Engine)

### أ. هيكل كائن الصلاحيات في قاعدة البيانات (`orgSettings.mobileAppPermissions`)
```json
{
  "mobileAppPermissions": {
    "version": 1,
    "updatedAt": "2026-11-18T00:00:00.000Z",
    "updatedBy": "admin",
    "global": {
      "dashboard": true,
      "shifts": true,
      "roster": true,
      "requests": true,
      "leaves": true,
      "permissions": true,
      "loans": true,
      "swaps": true,
      "missedPunches": true,
      "resignations": true,
      "kiosk": true,
      "biometrics": true,
      "salary": true,
      "adjustments": true,
      "penalties": true,
      "bylaws": true,
      "evaluations": true,
      "branches": true,
      "profile": true,
      "settings": true
    },
    "branches": {
      "branch_101": {
        "salary": false,
        "loans": false
      }
    },
    "employees": {
      "emp_102": {
        "salary": false,
        "kiosk": true
      }
    }
  }
}
```

### ب. خوارزمية التقييم والوراثة (Evaluation Algorithm)
```text
ScreenPermission(screenId, user, settings) =
   IF user.isSuperAdmin == true THEN ALLOW (المالك مستثنى 100%)
   ELSE IF employeeOverrides[user.id] CONTAINS screenId THEN employeeOverrides[user.id][screenId]
   ELSE IF branchOverrides[user.branchId] CONTAINS screenId THEN branchOverrides[user.branchId][screenId]
   ELSE IF globalSettings CONTAINS screenId THEN globalSettings[screenId]
   ELSE DEFAULT_ALLOW (true)
```

---

## 3. 📱 حصر شاشات وميزات تطبيق الأندرويد المستهدفة (The 20 Managed Screens)

| الكود المعرف (Key) | اسم الشاشة في التطبيق | المسار البرمجي (Dart File) | نوع الوصول |
| :--- | :--- | :--- | :--- |
| `dashboard` | لوحة التحكم ومؤشرات الأداء | `dashboard_screen.dart` | التبويب السفلي (Index 0) |
| `shifts` | سجل حركات الحضور والانصراف | `attendance_history_screen.dart` | التبويب السفلي (Index 1) |
| `requests` | مركز الطلبات والموافقات | `requests_hub_screen.dart` | التبويب السفلي (Index 2) |
| `salary` | مسير الرواتب والمفردات المالية | `salary_ledger_screen.dart` | التبويب السفلي (Index 3) |
| `profile` | الملف الشخصي والبيانات الوظيفية | `profile_screen.dart` | التبويب السفلي (Index 4) |
| `roster` | الجدول الشهري ومناوبات الفروع | `monthly_roster_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `kiosk` | كشك البصمة الذكية والحضور السريع | `biometric_kiosk_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `biometrics` | البصمة الإلكترونية وتوثيق الملامح | `electronic_biometrics_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `adjustments` | كشف المكافآت والخصومات والبدلات | `employee_adjustments_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `penalties` | سجل الجزاءات والإنذارات التأديبية | `employee_penalties_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `bylaws` | لائحة العمل والتعليمات الإدارية | `bylaws_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `evaluations` | تقييمات الأداء الشهرية والسنوية | `evaluations_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `branches` | دليل الفروع وأرقام التواصل | `branch_directory_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `settings` | إعدادات التطبيق والمظهر | `app_settings_screen.dart` | قائمة الدرج / كروت الرئيسية |
| `leaves` | تقديم طلب إجازة | `leave_request_form.dart` | مركز الطلبات / اختصارات سريعة |
| `permissions`| تقديم طلب إذن انصراف/تأخير | `permission_form.dart` | مركز الطلبات / اختصارات سريعة |
| `missedPunches`| طلب تسجيل بصمة يدوية لنسيان التبصيم | `missed_punch_form.dart` | مركز الطلبات / اختصارات سريعة |
| `loans` | تقديم طلب سلفة مالية نقدية | `loan_request_form.dart` | مركز الطلبات / اختصارات سريعة |
| `swaps` | تقديم طلب تبديل وردية مع زميل | `shift_swap_form.dart` | مركز الطلبات / اختصارات سريعة |
| `resignations`| تقديم طلب استقالة وإخلاء طرف | `resignation_form.dart` | مركز الطلبات / اختصارات سريعة |

---

## 4. 📋 مراحل وخطة التنفيذ التفصيلية (Step-by-Step Execution Plan)

### المرحلة الأولى: تطوير واجهة تحكم الصلاحيات في لوحة الإدارة العليا (Web Frontend)
- [ ] **المهمة 1.1:** إنشاء المكون المتخصص `src/components/settings/AndroidPermissionsManager.jsx`:
  - شريط تحكم لاختيار النطاق (تبويبات: 🌐 التعميم على الجميع | 🏢 تخصيص لفرع | 👤 تخصيص لموظف).
  - قائمة منسدلة مع فلتر بحث سريع لاختيار الفرع أو الموظف.
  - مصفوفة تفاعلية مقسمة إلى 4 مجموعات بصرية جذابة مع مفاتيح تبديل (Modern Switch Toggles).
  - إظهار شارة الحالة التوريثية (موروث من التعميم العام / موروث من الفرع / استثناء مخصص).
  - أزرار سريعة: "تفعيل الكل"، "تعطيل الكل"، "استعادة الافتراضي"، "حفظ التغييرات".
- [ ] **المهمة 1.2:** دمج `AndroidPermissionsManager` داخل `AndroidAppDownloadCard.jsx` و `SettingsModule.jsx`:
  - ربط الحفظ بمحرك `saveState` المعتمد في `SettingsModule`.
  - إطلاق إشعار نجاح فوري `showToast('✅ تم حفظ وتحديث صلاحيات تطبيق الأندرويد بنجاح!')`.

### المرحلة الثانية: دعم السيرفر والـ API والمزامنة اللحظية (Backend & Real-Time Sync)
- [ ] **المهمة 2.1:** التحقق من تمرير `orgSettings.mobileAppPermissions` داخل نقطة النهاية `/api/employee-snapshot` في [server/hr-backend.js](file:///i:/Project/HR%20last/HR%20New/server/hr-backend.js).
- [ ] **المهمة 2.2:** إضافة بث فوري عبر الـ WebSocket في `server/biometric-manager.js` عند تعديل الصلاحيات لإجبار هواتف الموظفين المتصلة على تحديث كاش الصلاحيات في الذاكرة دون انتظار دورة البولينج.

### المرحلة الثالثة: بناء حارس الملاحة والنافذة المنبثقة في تطبيق الفلاتر (Flutter Mobile App)
- [ ] **المهمة 3.1:** إنشاء خدمة فحص الصلاحيات المركزية `pharma_employee_app/lib/core/services/mobile_permission_service.dart`:
  - دالة `bool canAccess(String screenKey, {UserModel? user, Map<String, dynamic>? orgSettings})` المطبقة للخوارزمية الهرمية.
  - دالة استخراج اسم الشاشة العربي الودود وأيقونتها.
- [ ] **المهمة 3.2:** إنشاء النافذة المنبثقة الراقية `AccessDeniedDialog` في `pharma_employee_app/lib/presentation/widgets/dialogs/access_denied_dialog.dart`:
  - تصميم Fluent / Material 3 راقٍ مع رأس بلون أحمر زمردي خفيف ودرع قفل `🔒`.
  - رسالة واضحة: `⛔ غير مصرح بالدخول | عذراً، تم تعطيل صلاحية الدخول إلى [اسم الصفحة] لحسابك بواسطة الإدارة العليا.`
  - دعم اهتزاز اللمس اللحظي الخفيف `HapticFeedback.mediumImpact()`.
  - زر إغلاق أنيق `[حسناً، فهمت]`.
- [ ] **المهمة 3.3:** تدعيم `dashboard_screen.dart`:
  - تغليف الانتقال في `_navigateGuarded(BuildContext context, String screenKey, Widget screen, String screenTitle)`.
  - اعتراض النقر على تبويبات الشريط السفلي (`onIndexChanged` في `ModernBottomBar`): إذا كان التبويب معطلاً (مثلاً مسير الرواتب `salary` أو الطلبات `requests`) يتم منع التبديل وإظهار نافذة `AccessDeniedDialog` فوراً.
  - اعتراض النقر في القائمة الجانبية `_handleDrawerTabSelected(tabId)`.
  - اعتراض كروت وإجراءات الصفحة الرئيسية.
- [ ] **المهمة 3.4:** تدعيم شاشة `RequestsHubScreen`:
  - فحص الصلاحيات عند الضغط على أي نوع من الطلبات الستة (إجازة، إذن، سلفة، تبديل، بصمة يدوية، استقالة).

### المرحلة الرابعة: الاختبارات الآلية والتحقق الميداني (Automated Unit Tests & Verification)
- [ ] **المهمة 4.1:** كتابة اختبارات آلية شاملة في `pharma_employee_app/test/mobile_permissions_test.dart`:
  - اختبار أسبقية استثناء الموظف على استثناء الفرع وعلى التعميم العام.
  - اختبار أسبقية استثناء الفرع على التعميم العام.
  - اختبار منع التنقل عند غياب الصلاحية.
  - اختبار تخطي المالك والمدير العام تلقائياً.
- [ ] **المهمة 4.2:** تشغيل كافة الاختبارات بنجاح 100%.

### المرحلة الخامسة: بناء حزمة الـ APK المحدثة والرفع على السيرفر (Release APK & VPS Deployment)
- [ ] **المهمة 5.1:** بناء حزمة الـ APK الإنتاجية `gradlew.bat assembleRelease`.
- [ ] **المهمة 5.2:** التحقق من البصمة الرقمية SHA-256 وحجم الملف وتوزيعه محلياً.
- [ ] **المهمة 5.3:** رفعه على خادم الـ VPS والتحقق من الرابط المباشر `HTTP 200 OK`.

---

## 5. 💡 مقترحات هندسية عبقرية لتطوير المنظومة (Genius Architectural Proposals)

1. **التحكم في وضع العرض (Display Mode: Stealth vs. Locked):**
   - إضافة خيار في لوحة الإدارة العليا:
     - **وضع الإخفاء التام (Stealth Mode):** إخفاء الأزرار والتبويبات غير المصرح بها تماماً لتخفيف واجهة الموظف.
     - **وضع القفل التفاعلي (Interactive Locked Mode - المقترح والمطلوب):** إبقاء الزر ظاهراً مع أيقونة قفل رمادية 🔒 وعند الضغط تظهر النافذة المنبثقة للتأكيد على الشفافية والوعي بالصلاحيات.
2. **زر تفاعلي لطلب فتح الصلاحية (Request Access Button):**
   - داخل النافذة المنبثقة `AccessDeniedDialog`، إضافة زر اختياري `[📩 إرسال طلب إتاحة للإدارة]` يتيح للموظف كتابة مبرر قصير يصل كإشعار فوري لمدير النظام مع زر موافقة لحظي يفتح له الشاشة تلقائياً!
3. **قوالب الصلاحيات الجاهزة (Role Preset Templates):**
   - إضافة قوالب سريعة في لوحة التحكم بضغطة زر واحدة:
     - `قالب الصيدلي الأساسي`: (حضور، كشك، جدول، لائحة، طلبات عادية، حجب سلف أو تعديلات).
     - `قالب الكاشير / موظف المبيعات`: (حضور بالـ GPS فقط، جدول، حجب مفردات متقدمة).
     - `قالب مدير الفرع`: (صلاحية لكافة الشاشات + كشك الفرع).
4. **سجل تدقيق وتتبع الصلاحيات (Audit Trail):**
   - تسجيل من قام بتعديل الصلاحيات وتاريخ التعديل مع إمكانية التراجع الفوري (Revert to Snapshot).
5. **الربط بالجدول الزمني والورديات (Time-Gated Screen Access):**
   - إمكانية قفل شاشات معينة (مثل تسجيل الحضور) خارج نطاق مواعيد العمل أو أيام الراحة الأسبوعية لضبط الرقابة الدقيقة.
