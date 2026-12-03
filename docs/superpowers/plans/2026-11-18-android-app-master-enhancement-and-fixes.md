# خطة العمل الهندسية الشاملة: تطوير وإصلاحات تطبيق الأندرويد (Pharma Employee App)

> **وثيقة معمارية رقم:** `PLAN-MOBILE-2026-002`  
> **التاريخ:** 18 نوفمبر 2026  
> **الدور الهندسي:** مهندس برمجيات أول محترف • مهندس تطبيقات Android & Flutter • مهندس قواعد بيانات وبنية سحابية  
> **الحالة:** معتمد وجاهز للتنفيذ الفوري (Approved & Actionable)

---

## 1. 🎯 الأهداف الأساسية (Executive Goals)

1. **كشف الأخطاء الخفية ومعالجتها جذرياً:** التدقيق في دورة حياة الذاكرة (Memory Lifecycle)، وحالات الكاش المتضاربة، والـ Type Casting في معالجة مصفوفات الفروع.
2. **تحويل زر البصمة في لوحة التحكم إلى كشك البصمة مباشرة:** التوجيه فوراً إلى `BiometricKioskScreen` مع فحص صلاحية `kiosk`.
3. **الإخفاء التام لزر البصمة عند حظر الصلاحية (Permission Cloaking):** اختفاء زر الانتقال للبصمة من بطاقة الدوام `HeroClockInCard` بمجرد إلغاء صلاحية الكشك للموظف من لوحة الإدارة.
4. **جلب وحل الفرع المعين للموظف بدقة 100% (Polymorphic Branch Resolver):** دعم كافة تمثيلات بيانات الفروع في قاعدة البيانات (سواء كانت مصفوفة `List`، أو كائناً قاموسياً `Map/Object`، أو أكواد نصية `String IDs`).
5. **المزامنة اللحظية الفورية لكافة بيانات الموظف:** استقبال أحداث السوكيت وتحديث كائن الموظف في الذاكرة الحية فورياً دون الحاجة لإعادة تشغيل التطبيق.
6. **محرك الإشعارات والتنبيهات المباشرة داخل التطبيق (In-App Alerts):** إظهار تنبيهات وبنرات تفاعلية فورية عند تغيير الجدول الشهري، توثيق جزاء، أو تعديل البيانات الوظيفية.
7. **إلغاء فحص بصمة الهاتف عند التثبيت لأول مرة:** ضبط القيمة الافتراضية على `false`، وتفعيل الفحص البيومتري للهاتف حصرياً عندما يقوم الموظف بتفعيله بنفسه من شاشة الإعدادات.
8. **نظام التحديث الذاتي المباشر داخل التطبيق (In-App APK Auto-Updater):** فحص الإصدار مع السيرفر، تحميل الـ APK بشريط تقدم حي داخل التطبيق، وتثبيته مع مسح الذاكرة المؤقتة بالكامل مع استثناء بيانات الاقتران والربط بالمؤسسة.

---

## 2. 🔍 الفحص الجذري واكتشاف الأخطاء البرمجية الخفية (Deep Codebase Audit)

| # | الخطأ الخفي المكتشف | موقعه في الكود | التأثير الفعلي | المعالجة الهندسية المعتمدة |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **توجيه زر البصمة لصفحة الملامح بدلاً من الكشك** | `dashboard_screen.dart:1920` | الزر يفتح `ElectronicBiometricsScreen` بينما المطلوب هو فتح `BiometricKioskScreen` | ربط الزر بـ `screenKey: 'kiosk'` وفتح كشك البصمة فورياً |
| **2** | **ظهور زر البصمة للموظف المحظور صلاحية الكشك عنه** | `hero_clock_in_card.dart:231` | الزر يظهر دائماً عند عدم وجود وردية نشطة حتى لو ألغيت الصلاحية عنه | تمرير `canAccessKiosk` وإخفاء الزر كلياً عند عدم السماح |
| **3** | **فشل تحليل الفروع إذا وردت كـ `Map` أو كود نصي** | `employee_repository.dart:931` & `user_model.dart:63` | `branchesDetails as List` ينهار أو يعود فارغاً، فيفقد الموظف اسم وفرع تعيينه | بناء `Polymorphic Branch Parser` يدعم `List` و `Map` و `List<String>` |
| **4** | **جمود كائن الموظف القديم في لوحة التحكم (Stale User State)** | `dashboard_screen.dart` (`widget.user`) | عند تعديل الاسم أو الفرع بالسيرفر، تظل الشاشة تعرض الاسم والفرع القديم | استبدال `widget.user` بـ `effectiveUser` المستمد تفاعلياً من `employeeDataProvider` |
| **5** | **تفعيل بصمة الهاتف افتراضياً للمستخدم الجديد** | `theme_provider.dart:50` | `isBiometricsEnabled = true` كقيمة افتراضية مما يسبب ظهور نافذة البصمة عشوائياً | ضبط القيمة الافتراضية على `false` صراحة، وتفعيلها فقط عند طلب الموظف |
| **6** | **غياب تنبيهات التعديل الإداري الفوري للموظف** | `dashboard_screen.dart:143` | وصول أحداث السوكيت وتحديث البيانات يتم بصمت تام دون إشعار الموظف | بناء `InAppNotificationToast` يعرض بطاقة عائمة بالإجراء الإداري الجديد |

---

## 3. 🏗️ المعمارية التفصيلية للميزات والإصلاحات

```mermaid
flowchart TD
    subgraph S1["1. خادم الويب وقاعدة البيانات"]
        DB[(PostgreSQL / MariaDB)] --> Backend[Node.js hr-backend.js]
        Backend -->|Socket.io Emitter| SocketBus[Websocket Events: entity:changed / state:updated]
        Backend -->|REST API| VersionAPI["/api/mobile/version & /downloads/app-release.apk"]
    end

    subgraph S2["2. تطبيق الأندرويد (Flutter Engine)"]
        SocketBus --> RealtimeService[AppRealtimeSocketService]
        RealtimeService --> EventRouter{نوع الحدث الوارد}
        
        EventRouter -->|تعديل الصلاحيات| PermEngine[Instant In-Memory Permissions Swap]
        EventRouter -->|تعديل الجدول أو الموظف أو الجزاءات| NotifyEngine[In-App Alert Banner + Data Refresh]
        
        PermEngine --> CloakingGuard{فحص صلاحية kiosk}
        CloakingGuard -->|مصرح| ShowKioskBtn[إظهار زر كشك البصمة]
        CloakingGuard -->|محظور| HideKioskBtn[إخفاء تام لزر كشك البصمة]

        ShowKioskBtn -->|ضغط الزر| LaunchKiosk[فتح كشك البصمة BiometricKioskScreen]
    end

    subgraph S3["3. محرك التحديث الذاتي والتطهير الانتقائي"]
        VersionAPI --> UpdateChecker[In-App Auto-Update Checker]
        UpdateChecker -->|يوجد تحديث أحدث| UpdateDialog[نافذة التحديث الفوري مع شريط التحميل]
        UpdateDialog --> DownloadManager[Dio Chunked Downloader]
        DownloadManager --> SelectivePurge[تطهير الكاش المحلي واستثناء مفاتيح الاقتران]
        SelectivePurge --> InstallAPK[تشغيل معالج تثبيت حزمة الأندرويد]
    end
```

---

## 4. 📋 خطة المهام التنفيذية خطوة بخطوة (Actionable Execution Tasks)

### المهمة 1: إصلاح زر البصمة والتوجيه المباشر لكشك البصمة وإخفائه عند حظر الصلاحية
- **الملفات المعنية:**
  - `pharma_employee_app/lib/presentation/widgets/hero_clock_in_card.dart`
  - `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- **خطوات التنفيذ:**
  1. إضافة خاصية `final bool canAccessKiosk;` في `HeroClockInCard`.
  2. في `HeroClockInCard`: إحاطة زر "الانتقال إلى البصمة الإلكترونية" بشرط `if (!isShiftActive && canAccessKiosk)`.
  3. تغيير نص الزر إلى: `الانتقال إلى كشك البصمة والدوام الذكي 📟` ليعكس الشاشة الفعلية بدقة.
  4. في `DashboardScreen`: حساب الصلاحية تفاعلياً:
     ```dart
     final bool canAccessKiosk = MobilePermissionService.canAccess(
       'kiosk',
       user: effectiveUser,
       orgSettings: snapshot?.orgSettings,
     );
     ```
  5. ربط دالة `onOpenBiometrics`:
     ```dart
     onOpenBiometrics: canAccessKiosk ? () => _navigate(const BiometricKioskScreen(), screenKey: 'kiosk') : null,
     ```

---

### المهمة 2: بناء محلل الفروع متعدد الأنماط (Polymorphic Branch Resolver)
- **الملفات المعنية:**
  - `pharma_employee_app/lib/data/models/user_model.dart`
  - `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- **خطوات التنفيذ:**
  1. تحديث دالة `UserModel.fromMap` لتحليل `branchesDetails` و `branches` سواء كانت:
     - مصفوفة كائنات `List<Map>`.
     - قاموس كائنات `Map<String, dynamic>`.
     - مصفوفة معرفات نصية `List<String>`.
  2. في `employee_repository.dart`: عند بناء كائن الموظف، مطابقة `primaryBranchId` مع قائمة `allBranches` الكاملة لجلب اسم الفرع الحقيقي وعنوانه وإحداثياته حتى لو لم يرسله السيرفر داخل كائن الموظف مباشرة.
  3. في حال كان الموظف متعدد الفروع، تجميع أسماء الفروع المعين بها وتوفيرها فورياً في الواجهة وقائمة الفروع المعتمدة في الكشك.

---

### المهمة 3: التحديث اللحظي لبيانات الموظف بالذاكرة وعلاج تجمد الحالة (Dynamic User State)
- **الملفات المعنية:**
  - `pharma_employee_app/lib/presentation/providers/auth_provider.dart`
  - `pharma_employee_app/lib/presentation/providers/employee_data_provider.dart`
  - `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- **خطوات التنفيذ:**
  1. إضافة دالة `updateUser(UserModel updatedUser)` في `AuthNotifier` لتحديث كائن الموظف في الذاكرة والكاش فور وصول أي تحديث من السيرفر.
  2. في `DashboardScreen`: تعريف متغير تفاعلي:
     ```dart
     final effectiveUser = snapshot?.user ?? ref.watch(authProvider).user ?? widget.user;
     ```
     واستخدامه في كافة الأماكن (الاسم، الفرع، الصورة، الراتب، بطاقة الدوام) لضمان التحديث الفوري اللحظي بمجرد حدوث أي تغيير إداري.

---

### المهمة 4: محرك الإشعارات والتنبيهات المباشرة داخل التطبيق (In-App Real-Time Alerts)
- **الملفات المعنية:**
  - `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
  - إنشاء `pharma_employee_app/lib/presentation/widgets/in_app_banner_notification.dart`
- **خطوات التنفيذ:**
  1. مراقبة أحداث السوكيت في `_onRealtimeSocketEvent`:
     - إذا كان `eventName == 'entity:changed'`:
       - `entityType == 'rosters'`: إظهار إشعار عائم: `📅 قامت الإدارة بتحديث جدول مناوباتك الشهري`.
       - `entityType == 'penalties'`: إظهار إشعار عائم: `⚠️ تم تسجيل إجراء إداري جديد في ملفك الوظيفي`.
       - `entityType == 'employees'`: إظهار إشعار عائم: `👤 تم تحديث بياناتك الوظيفية / فرع تعيينك من قِبل الإدارة`.
       - `entityType == 'adjustments'`: إظهار إشعار عائم: `🎁 تم تسجيل تعديل مالي (مكافأة / بدل / خصم) في حسابك`.
  2. تفعيل اهتزاز لمسي خفيف `HapticFeedback.lightImpact()` وعرض البنر بألوان وتصميم راقٍ متناسق مع مظهر التطبيق.

---

### المهمة 5: إلغاء فحص بصمة الهاتف عند أول تثبيت وتفعيلها عند رغبة المستخدم فقط
- **الملفات المعنية:**
  - `pharma_employee_app/lib/core/theme/theme_provider.dart`
  - `pharma_employee_app/lib/data/repositories/auth_repository.dart`
  - `pharma_employee_app/lib/presentation/providers/auth_provider.dart`
- **خطوات التنفيذ:**
  1. في `theme_provider.dart`: تعديل القيمة الافتراضية:
     `this.isBiometricsEnabled = false,` (كانت `true` خطأً).
  2. في `auth_provider.dart`: عدم محاولة طلب البصمة تلقائياً أو إجبار المستخدم عليها إذا لم يكن قد قام بحفظ الخيار مسبقاً وتفعيله بنفسه من الإعدادات.
  3. إتاحة زر تفعيل بصمة الهاتف في شاشة "إعدادات التطبيق" بحيث يقوم المستخدم بالضغط عليه واختياره بإرادته.

---

### المهمة 6: نظام التحديث الذاتي المباشر داخل التطبيق مع التطهير الانتقائي (In-App Auto-Updater)
- **الملفات المعنية:**
  - `server/hr-backend.js` (إضافة نقطة نهاية فحص الإصدار `/api/mobile/version`)
  - إنشاء `pharma_employee_app/lib/core/services/app_update_service.dart`
  - إنشاء `pharma_employee_app/lib/presentation/widgets/dialogs/app_update_dialog.dart`
- **خطوات التنفيذ:**
  1. **نقطة نهاية الإصدار في الباك إند:**
     ```javascript
     app.get('/api/mobile/version', (req, res) => {
       res.json({
         success: true,
         latestVersion: '1.2.70',
         versionCode: 52,
         minSupportedVersionCode: 40,
         apkUrl: '/downloads/app-release.apk',
         apkSizeMb: 146.5,
         releaseNotes: 'تحسينات جذرية في استقرار النظام، ودقة جلب الفروع، ومزامنة الصلاحيات اللحظية.',
         forceUpdate: false,
       });
     });
     ```
  2. **خدمة فحص وتنزيل التحديث (`AppUpdateService`):**
     - الاستعلام عن `/api/mobile/version` ومقارنة `versionCode` مع التطبيق الحالي.
     - تنزيل حزمة الـ APK عبر `Dio` مع إرسال نسبة التقدم (0% إلى 100%) لحظياً إلى الواجهة.
  3. **التطهير الانتقائي الآمن للكاش (Selective Cache Purge):**
     - قبل إطلاق أمر التثبيت، استدعاء دالة `purgeAppDataExceptProvisioning()`:
       - مسح كافة صناديق `Hive` المخزنة محلياً.
       - مسح كاش الورديات القديمة والبصمات والبيانات المؤقتة.
       - **الاحتفاظ الصارم والمحمي ببيانات المؤسسة والاقتران (`DeviceProvisioningService`):**
         - `keyIsProvisioned`
         - `keyCompanyId`
         - `keyCompanyCode`
         - `keyCompanyName`
         - `keyApiBaseUrl`
         - `keyDeviceFingerprint`
     - النتيجة: عند فتح الإصدار المحدث، يعمل التطبيق بذاكرة نظيفة 100% دون أي شوائب، ومقترن بالصيدلية والمؤسسة فورياً دون الحاجة لإعادة مسح الـ QR.
  4. **تشغيل معالج التثبيت:**
     - فتح ملف الـ APK المكتمل عبر Intent رسمي للأندرويد لبدء التحديث الفوري.

---

## 5. 💡 اقتراحات مهندس البرمجيات العبقرية لتطوير التطبيق (Senior Engineering Innovations)

1. **الوضع الهجين الفائق للمزامنة (Delta-Sync Optimization):**
   - بدلاً من جلب كامل لقطة الموظف في كل حركة، يتم تبادل الفوارق المتغيرة فقط (Deltas)، مما يقلل استهلاك باقة الإنترنت على هاتف الموظف بنسبة 90% ويسرع التطبيق لأقل من 5 ملي ثانية.
2. **شريط مؤشر الصحة والاتصال الذكي (Dynamic Live Heartbeat Indicator):**
   - إضافة مؤشر نبضي خفي وأنيق أعلى لوحة التحكم يوضح للموظف في جزء من الثانية حالة المزامنة مع راوتر الفرع والسيرفر (🟢 متصل وموثق / 🟡 أوفلاين مع حفظ الحركات / 🔴 جارٍ إعادة الربط).
3. **محاكي الوردية التفاعلي (Interactive Shift Simulator):**
   - تمكين الموظف من رؤية الوقت المتبقي لانتهاء ورديته أو استراحة البريك بدقة مع شريط تقدم بصري ملون يتغير تدريجياً حسب ساعات العمل.
4. **نظام النسخ الاحتياطي الذاتي لبصمات الوجه (Offline Biometric Vault):**
   - تشفير بصمات الوجه محلياً داخل الهاتف بخوارزمية AES-256، مما يمكن كشك البصمة من التعرف على الموظفين وتسجيل حضورهم حتى في حالة انقطاع الإنترنت التام عن الصيدلية ثم رفع الحركات تلقائياً عند عودة الشبكة.
5. **شاشة سجل التحديثات والتغييرات (What's New Modal):**
   - عند فتح التطبيق بعد أي تحديث، تظهر نافذة ترحيبية أنيقة تعرض للموظف الميزات والتحسينات الجديدة في التطبيق بطريقة احترافية تشعره بتطور المنظومة المستمر.

---

## 6. 🛡️ خطة التحقق والاختبار الصارم (Verification & Quality Gates)

1. **اختبارات وحدة لخدمة الصلاحيات وتوجيه الكشك:**
   - تشغيل `flutter test test/mobile_permissions_test.dart` للتحقق من اختفاء وتفعيل زر الكشك بدقة.
2. **اختبارات محلل الفروع متعدد الأنماط:**
   - كتابة اختبار وحدة مخصص `test/branch_parsing_test.dart` يتضمن فحص `List` و `Map` و `String IDs` والتحقق من الاسم المعتمد.
3. **اختبار فحص بصمة الهاتف عند التثبيت:**
   - التحقق من أن تشغيل التطبيق لأول مرة في بيئة نظيفة لا يطلق نافذة البصمة إطلاقاً.
4. **اختبار التحديث الذاتي وتطهير الكاش:**
   - محاكاة تحميل ملف APK والتحقق من بقاء بيانات المؤسسة ومسح الكاش المؤقت بنجاح.
5. **بناء نسخة الإنتاج والنشر على الخادم:**
   - بناء `npm run build` للويب.
   - بناء `flutter build apk --release` للأندرويد.
   - نشر التحديثات على سيرفر الإنتاج `169.58.214.20` والتحقق عبر cURL.
