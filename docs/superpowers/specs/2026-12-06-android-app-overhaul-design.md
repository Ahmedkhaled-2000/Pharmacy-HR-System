# المواصفات الهندسية الشاملة لتطوير وإصلاح تطبيق الأندرويد (`pharma_employee_app`)

**التاريخ:** 6 ديسمبر 2026  
**النطاق:** تطبيق الموظفين لنظام إدارة الصيدليات (`pharma_employee_app/`) + مسار `dashboard-snapshot` وسوكيت الإشعارات في الخادم (`server/hr-backend.js`)  
**الحالة:** مسودة تصميم هندسي للمراجعة والاعتماد

---

## 1. ملخص الفحص المعماري العميق (Deep Audit Findings)

بعد فحص الشيفرة المصدرية لتطبيق Flutter وطبقة الـ Android الأصلية وخادم `hr-backend.js` ومحرك الرواتب والطباعة في الويب، تم رصد الأسباب الجذرية الدقيقة لكل مشكلة:

| المحور | السبب الجذري المرصود في الكود | الملفات المتأثرة |
| :--- | :--- | :--- |
| **بطء الإقلاع والتوقف على اللوجو** | 1) قراءات `FlutterSecureStorage` (Android Keystore RSA/AES) في `DeviceProvisioningService.isProvisioned()` و`AuthNotifier._initSession()` تعمل **بلا مهلة زمنية (Timeout)**، مما يسبب جموداً أبدياً على أجهزة MIUI/ColorOS/Samsung عند تعطل Keystore أو استعادة النسخ الاحتياطي (`allowBackup`).<br>2) سباق تهيئة في `main.dart`: `AuthNotifier` و`EmployeeDataNotifier` يستدعيان `ShiftPersistenceService.getCachedEmployeeSnapshotSync` قبل اكتمال `Hive.initFlutter()`.<br>3) `NetworkConnectivityService.initialize()` ينتظر فحص شبكة يصل إلى 4.5 ثوانٍ.<br>4) استدعاء مزدوج لـ `fetchEmployeeData` من `EmployeeDataNotifier` و`RequestsNotifier`، وقراءة 5 مفاتيح Keystore متسلسلة في كل طلب HTTP داخل `ApiClient`.<br>5) تحميل خطوط `GoogleFonts.cairo()` من الإنترنت أثناء التشغيل، وعدم تفعيل R8/ShrinkResources/ABI splits في `build.gradle.kts`. | `lib/main.dart`, `lib/core/services/security_service.dart`, `lib/core/services/network_connectivity_service.dart`, `lib/core/network/api_client.dart`, `lib/core/theme/app_theme.dart`, `android/app/build.gradle.kts`, `android/app/src/main/AndroidManifest.xml` |
| **تسريب الإشعارات بعد الخروج** | 1) `AuthNotifier.logout()` لا يقطع اتصال `AppRealtimeSocketService` ولا يصفر `_currentUser`/`_currentToken`/`_listeners`، كما يرسل العميل حدث `join` بينما الخادم يستمع لـ `join_room`، والخادم يبث `io.emit('request:updated')` عالمياً.<br>2) `NotificationPersistenceService` يحتفظ بـ `_readIds` و`_pushedSystemIds` و`_deletedIds` و`_currentEmpCode` في الذاكرة بعد الخروج.<br>3) `ShiftPersistenceService` يستخدم مفاتيح عامة (`current_active_shift`, `snapshot_last_active`) وحلقة احتياطية تقرأ **أي** `snapshot_*` في Hive.<br>4) `logout()` لا يستدعي `cancelAll()` لإشعارات شريط الهاتف.<br>5) `_getLiveNotifications()` يُستدعى داخل `build()` ويطلق إشعارات النظام أثناء إعادة البناء.<br>6) `UserModel.isAdmin` يعتمد على احتواء المسمى الوظيفي على كلمة `'مدير'` مما قد يكشف تنبيهات الإدارة.<br>7) مسار `/api/employee/dashboard-snapshot` لا يستبعد `_deletedIds` من الإشعارات العامة. | `lib/presentation/providers/auth_provider.dart`, `lib/core/services/app_realtime_socket_service.dart`, `lib/core/services/notification_persistence_service.dart`, `lib/core/services/shift_persistence_service.dart`, `lib/core/services/app_notification_service.dart`, `lib/presentation/screens/dashboard_screen.dart`, `lib/data/models/user_model.dart`, `server/hr-backend.js` |
| **شاشة الافتتاح بالفيديو** | لا يوجد مشغل فيديو أو أصل MP4 مدمج؛ `AppAuthGate` يعرض `app_logo.png` ثابتاً مع `CircularProgressIndicator`. | `lib/main.dart`, `pubspec.yaml`, `assets/videos/` |
| **نقص تفاصيل صفحة الرواتب** | مسار `/api/employee/dashboard-snapshot` لا يرجع `lateIncidents`, `adjustments`, `evaluations`, `secondments`, `announcements`, `latePenaltyPolicy`. كما أن `SalaryLedgerScreen` و`PayrollCalculationService` لا يفصلان السلف الشهرية عن المقسطة عن الأدوية الآجل ولا يعرضان تفاصيل التأخيرات والغيابات والإضافي المعتمدة والمعلقة. | `server/hr-backend.js`, `lib/data/repositories/employee_repository.dart`, `lib/core/services/payroll_calculation_service.dart`, `lib/presentation/screens/ledger/salary_ledger_screen.dart` |
| **عدم تطابق كشف الراتب PDF** | `AttendancePdfService` يولد PDF أفقي مختصر ويعتمد على `PdfGoogleFonts.cairoRegular()` عبر الإنترنت، ولا يطابق كشف الإدارة العليا العمودي A4 (`PayslipPrintModal.jsx` / `printHelper.js`) من حيث الترويسة، بطاقة حساب سعر الساعة لكل فرع، الجداول الخمسة (أولاً..خامساً)، وساعات الراحة الأسبوعية والإجازات. | `lib/core/services/attendance_pdf_service.dart`, `lib/presentation/screens/ledger/salary_ledger_screen.dart`, `assets/fonts/` |
| **التحديث في الخلفية والاستكمال** | حزمة التحديث الذاتي غير موجودة حالياً في هذا الفرع (`pubspec.yaml` على `1.0.0+1` و`MainActivity.kt` 5 أسطر فقط)، بينما نقاط الخادم `/api/app/update-manifest` و`/api/mobile/version` جاهزة في `server/hr-backend.js`. | `android/.../MainActivity.kt`, `android/.../AndroidManifest.xml`, `lib/core/services/app_update_service.dart`, `lib/presentation/widgets/app_update_dialog.dart` |
| **مسح كاش النسخة القديمة** | لا توجد آلية Version Migration لمسح كاش Hive/Temp/CachedImages عند الترقية مع الحفاظ الصارم على مفاتيح ربط المؤسسة (`provisioned_*`, `device_fingerprint`). | `lib/core/services/version_migration_service.dart`, `lib/main.dart` |
| **التداخلات البصرية (UI Overlaps)** | تداخل مؤكد بالصورة في `AttendanceHistoryScreen` (اسم الفرع الطويل يتداخل مع التاريخ وشارة الإضافي)، وتداخل شريط النظام السفلي مع `ModernBottomBar`، بالإضافة إلى صفوف `Row` غير مرنة في 10 شاشات/مكونات أخرى. | `attendance_history_screen.dart`, `modern_bottom_bar.dart`, `dashboard_screen.dart`, `monthly_roster_screen.dart`, `employee_adjustments_screen.dart`, `category_requests_screen.dart`, `requests_hub_screen.dart`, `employee_penalties_screen.dart`, `notification_sheet.dart`, `profile_screen.dart`, `bento_action_grid.dart`, `app_settings_screen.dart`, `enterprise_drawer.dart` |

---

## 2. الأهداف وغير الأهداف (Goals & Non-Goals)

- **الأهداف:**
  1. إقلاع فوري وموثوق (< 1.5 ثانية على الهواتف الضعيفة) بدون أي تعليق على شاشة الافتتاح.
  2. عزل تام للجلسات والإشعارات (Zero Notification/Data Leakage) عند تسجيل الخروج أو تبديل الحساب.
  3. شاشة افتتاح احترافية بالفيديو المرفق (`1.27 MB`) مع شريط تقدم فعلي متدرج وآمن ضد تعطل الكوديك.
  4. تطابق 100% بين كشف الراتب في الويب (الإدارة العليا) وتطبيق الأندرويد (عرضاً وتفصيلاً وملف PDF عمودي A4).
  5. محرك تحديث ذاتي يعمل في الخلفية مع شاشة مغلقة أو تطبيق مغلق، يدعم الاستكمال (`HTTP Range 206`) والتثبيت المباشر ومسح كاش النسخة القديمة نهائياً مع إبقاء ربط المؤسسة.
  6. تصفير جميع التداخلات البصرية في كل الشاشات وعلى كافة مقاسات الشاشات وتكبير الخطوط.
- **غير الأهداف:**
  - عدم تغيير هيكل جداول PostgreSQL/Supabase الأساسية أو كسر التوافق مع عملاء الويب الحاليين.

---

## 3. المعمارية والحلول الهندسية التفصيلية

### 3.1 الإقلاع الفائق والأداء على الهواتف الضعيفة
1. **تأمين Keystore ومنع التعليق الأبدي (`Timeout + Fallback`):**
   - تغليف جميع عمليات `SecurityService.read/write/delete` بمهلة قصوى (`Duration(milliseconds: 1200)`) مع Fallback آمن إلى `SharedPreferences` مشفر بمفتاح محلي احتياطي إذا تعطل Android Keystore على الجهاز، مع ضبط `android:allowBackup="false"` و`android:fullBackupContent="false"` في `AndroidManifest.xml`.
2. **ترتيب التهيئة المتوازية (`BootOrchestrator`):**
   - تشغيل `Hive.initFlutter()` و`AppNotificationService.initialize()` و`DeviceProvisioningService.warmupCache()` بالتوازي داخل `Future.wait` بمهلة إجمالية `1800ms` قبل السماح للواجهة بالاعتماد على الكاش، أو مع إظهار تقدم فوري في شاشة الفيديو.
   - عدم انتظار فحص الشبكة HTTP في المسار الحرج للإقلاع (`NetworkConnectivityService` يبدأ بالخلفية عبر `Connectivity().checkConnectivity()` المحلي الفوري ثم يتحقق بالـ HTTP لا تزامنياً).
3. **ذاكرة كاش في الـ RAM لـ `ApiClient`:**
   - الاحتفاظ بقيم `jwt_token`, `provisioned_company_id`, `provisioned_company_code`, `provisioned_api_base_url`, `device_fingerprint` في ذاكرة `ApiClient` وتحديثها فقط عند Login/Logout/Pair/Unpair، لإلغاء 5 قراءات Keystore في كل طلب شبكة.
4. **منع الازدواجية وتخفيف المعالجة:**
   - تطبيق **Single-Flight Pattern** في `EmployeeRepository.fetchEmployeeData` لمشاركة نفس الـ `Future` بين `EmployeeDataNotifier` و`RequestsNotifier`.
   - نقل فك تشفير JSON الكبير (`> 40 KB`) وتحليل السجلات إلى `Isolate` (`compute`) لتفادي تقطيع الإطارات على الهواتف الضعيفة.
   - تضمين خطوط `Cairo-Regular.ttf` و`Cairo-Bold.ttf` محلياً داخل `assets/fonts/` وإزالة الاعتماد الشبكي من `AppTheme` و`AttendancePdfService`.
   - تفعيل `isMinifyEnabled = true`, `isShrinkResources = true` وبناء حزم مقسمة حسب المعالج (`--split-per-abi`) لتقليص حجم التحميل والذاكرة.

### 3.2 شاشة الافتتاح بالفيديو وشريط التحميل الاحترافي
- نسخ الفيديو المرفق إلى `assets/videos/splash_intro.mp4`.
- إنشاء `VideoSplashScreen` باستخدام `video_player` (عرض نظيف بملء الإطار `BoxFit.cover` أو `contain` متناسب مع خلفية متطابقة لأول إطار لمنع الوميض).
- شريط تحميل احترافي أسفل الشاشة بتدرج زمردي طبي (`LinearProgressIndicator` مخصص بزوايا دائرية + نسبة مئوية + تسمية المرحلة الحالية: `تهيئة النظام` → `التحقق من الصيدلية` → `استعادة الجلسة` → `جاهز`).
- صمام أمان: إذا فشل مشغل الفيديو على أي هاتف ضعيف أو تأخرت التهيئة، ينتقل بسلاسة لعرض الشعار المتحرك ولا يمنع الدخول بعد `3.5s` كحد أقصى.

### 3.3 العزل الكامل للإشعارات ومنع التسريب (Zero-Leak Isolation)
1. عند استدعاء `AuthNotifier.logout()`:
   - قطع اتصال `AppRealtimeSocketService.instance.disconnect(clearSession: true)` ومسح `_currentUser` و`_currentToken`.
   - استدعاء `NotificationPersistenceService.instance.reset()` لتصفير `_readIds`, `_pushedSystemIds`, `_deletedIds`, `_currentEmpCode`, `_isLoaded`.
   - استدعاء `AppNotificationService.cancelAllNotifications()` لمسح أي إشعارات باقية للمستخدم السابق في شريط النظام.
   - تصفير المفاتيح العالمية في `ShiftPersistenceService`: حذف `current_active_shift` و`snapshot_last_active` وعدم قراءة مفاتيح مستخدم آخر مطلقاً (إزالة حلقة المسح الشامل لـ `snapshot_*`).
2. إصلاح Socket.io في العميل والخادم:
   - توحيد حدث الانضمام إلى `'join_room'` مع تمرير `{ employeeId, branchId, companyId, role: 'employee' }`.
   - في الخادم (`hr-backend.js`): إرفاق `targetEmployeeId` / `room:employee:<id>` للأحداث الفردية، والتحقق في العميل داخل `_onRealtimeSocketEvent` من مطابقة `employeeId`/`employeeCode` للمستخدم الحالي قبل التحديث أو التنبيه.
3. فصل إطلاق إشعارات النظام عن دالة `build()`:
   - نقل `_dispatchNewSystemNotifications` من `_getLiveNotifications` إلى مستمع تفاعلي (`ref.listen` على `employeeDataProvider`) بحيث لا يُطلق إلا عند تغير البيانات فعلياً ولحساب الموظف المطابق فقط.
4. تدقيق الصلاحيات والمسار الخادمي:
   - استبدال `UserModel.isAdmin` القائم على النص بصلاحية صريحة (`role == 'admin' || role == 'owner' || isAdminFlag`).
   - فلترة `settings._deletedIds` داخل `/api/employee/dashboard-snapshot` لمنع عودة الإشعارات المحذوفة.

### 3.4 تفاصيل صفحة الرواتب ومطابقة كشف الإدارة العليا PDF
1. **إثراء `/api/employee/dashboard-snapshot`:** تضمين `lateIncidents`, `adjustments`, `evaluations`, `secondments`, `announcements`, `latePenaltyPolicy` الخاصة بالموظف فقط.
2. **ترقية `PayrollCalculationService` و`SalaryLedgerScreen`:**
   - تصنيف السلف إلى 3 فئات مستقلة: **سلف نقدية شهرية**، **سلف مقسطة (رقم القسط + المتبقي)**، **مشتريات أدوية بالآجل (شهرية/مقسطة)**.
   - عرض تفصيلي للساعات: أساسي، بريك، إضافي معتمد، إضافي قيد الاعتماد، إضافي مرفوض، وتفصيل أجر كل فرع.
   - عرض جدول **وقائع التأخير اللائحي** وجدول **الجزاءات الإدارية** وجدول **أيام الغياب غير المبرر** و**البدلات الثابتة واليومية والانتداب**.
3. **إعادة بناء `AttendancePdfService` ليطابق كشف الإدارة العليا (`PayslipPrintModal.jsx` / الصورة 2) 1:1:**
   - مقاس **A4 عمودي (`PdfPageFormat.a4`)** باستخدام `pw.MultiPage` وخطوط Cairo المحلية المدمجة.
   - نفس الترتيب والتلوين والشارات في الصورة 2: الترويسة، بطاقة بيانات الموظف، بطاقات احتساب سعر الساعة لكل فرع، جداول البصمات لكل فرع + الراحات والإجازات، جدول الانتداب، ثانياً (التأخيرات)، ثالثاً (السلف والأدوية)، رابعاً (الغياب)، خامساً (البدلات والمكافآت والجزاءات)، الصندوق المالي النهائي، والتوقيعات الثلاثية.
   - شاشة معاينة تفاعلية (`PayslipPdfPreviewScreen`) عبر `PdfPreview` مع أزرار الطباعة والمشاركة والحفظ في Downloads.

### 3.5 محرك التحديث الذاتي في الخلفية والاستكمال ومسح الكاش
1. **خدمة تحميل أصلية في الخلفية (`ApkUpdateDownloadService.kt` + `WorkManager`):**
   - Foreground Service بنمط `dataSync` مع `PARTIAL_WAKE_LOCK` وإشعار تقدم حي ثابت في شريط الهاتف (يعمل حتى عند إغلاق التطبيق أو قفل الشاشة).
   - يدعم الاستكمال (`HTTP Range: bytes=<offset>-` والتحقق من `206` و`ETag`/`Content-Length`) في ملف مؤقت `.apk.part`، والتحقق من `SHA-256` قبل اعتماده.
   - حفظ حالة التحديث (`UpdateDownloadState` في `SharedPreferences`) بحيث إذا فُتح التطبيق لاحقاً ووجد الملف مكتمل التحقق، يعرض زر **"تثبيت التحديث الجاهز الآن"** مباشرة دون إعادة التحميل.
2. **التثبيت ومسح كاش النسخة القديمة (`VersionMigrationService`):**
   - إذن `REQUEST_INSTALL_PACKAGES` و`FileProvider` في `MainActivity.kt` و`AndroidManifest.xml`.
   - فحص `PackageInfo.versionCode` عند الإقلاع (وقبل التثبيت): مسح صناديق Hive القديمة (`employee_cache_box`, `shift_state_box`)، وكاش الصور (`CachedNetworkImage` / `DefaultCacheManager`)، ومجلدات `tmp` وملفات APK السابقة، مع **الحفاظ المطلق على مفاتيح الاقتران المؤسسي** (`is_device_provisioned`, `provisioned_company_*`, `provisioned_api_base_url`, `device_fingerprint`) وطابور البصمات المعلقة غير المزامنة.

### 3.6 معالجة التداخلات البصرية (Layout & RTL Responsive Guard)
- إصلاح تداخل `AttendanceHistoryScreen` بوضع اسم الفرع كشارة أسفل التاريخ داخل `Column` ضمن `Expanded`، وفصل شارات الحالة والإضافي في `Wrap` محاذٍ للطرف الآخر.
- تغليف `ModernBottomBar` بـ `SafeArea(top: false)` لمنع تداخل أزرار التنقل بنظام أندرويد.
- إصلاح جميع صفوف `Row` غير المرنة وشرائح الفلترة والبطاقات في الشاشات الاثنتي عشرة المرصودة، والتحقق بمقاسات `320dp` و`360dp` وتكبير خط `1.3x`.
