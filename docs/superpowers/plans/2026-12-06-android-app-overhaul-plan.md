# خطة التنفيذ الهندسية الشاملة لتطوير وإصلاح تطبيق الأندرويد (`pharma_employee_app`)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** القضاء التام على بطء الإقلاع وتجمده، ومنع تسريب الإشعارات بعد تسجيل الخروج، وإطلاق شاشة افتتاح بالفيديو وشريط تحميل، واستكمال تفاصيل الرواتب وكشف PDF المطابق للإدارة العليا، وتوفير محرك تحديث ذاتي يعمل بالخلفية مع الاستكمال ومسح كاش النسخة القديمة، وإصلاح كافة التداخلات البصرية في جميع شاشات تطبيق الأندرويد.

**Architecture:** تحسين مسار الإقلاع بتغليف مخزن المفاتيح بمهل زمنية واسترجاع موازٍ، وتفعيل عزل تام لجلسات المستخدمين وسوكيت الإشعارات والذاكرة المحلية عند تسجيل الخروج. على مستوى الأندرويد الأصلي، إضافة خدمة تحميل بالخلفية بنمط `ForegroundService` تدعم `HTTP Range 206` والتثبيت عبر `FileProvider`، مع ترقية محرك الرواتب والـ PDF وتغليف الواجهات بقواعد تجاوب RTL تمنع التداخل على كافة الشاشات.

**Tech Stack:** Flutter 3.x (Dart 3.13), Riverpod 3, Hive Flutter, Dio, Socket.io Client, Video Player, `pdf` & `printing` (A4 Portrait + Cairo local `.ttf`), Kotlin Android (`ForegroundService`, `FileProvider`, `MethodChannel`, `EventChannel`), Node.js Express (`server/hr-backend.js`).

**Spec:** [2026-12-06-android-app-overhaul-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-06-android-app-overhaul-design.md)

## Global Constraints

- الحفاظ الصارم على بيانات ربط المؤسسة (`is_device_provisioned`, `provisioned_company_*`, `provisioned_api_base_url`, `device_fingerprint`) عند التحديث أو مسح الكاش أو تسجيل الخروج.
- عدم تعديل جداول قاعدة البيانات في PostgreSQL/Supabase أو كسر توافق واجهة الويب الحالية.
- تضمين خطوط `Cairo` محلياً في `assets/fonts/` وعدم الاعتماد على تحميل الخطوط من الإنترنت وقت التشغيل أو توليد الـ PDF.
- تغليف كل عمليات `FlutterSecureStorage` بمهلة لا تتجاوز `1200ms` مع fallback آمن حتى لا يتوقف التطبيق على اللوجو أبداً.
- كل التعديلات البصرية تخضع لاختبار مقاسات `320x640` و`360x800` وتكبير خط `1.3x` في اتجاه `RTL` بدون أي `RenderFlex overflow`.

## Review Focus

- توقف Android Keystore أو استعادة نسخة احتياطية (`allowBackup`) على أجهزة Xiaomi/Samsung/Huawei: يجب ألا يُجمّد الإقلاع أكثر من 1.2 ثانية ويعود للمسار الاحتياطي بسلاسة.
- تبديل الحساب السريع (تسجيل خروج الموظف أ ثم دخول الموظف ب بدون إغلاق التطبيق): يجب ألا يرى الموظف ب أي إشعار، وردية، أو سوكيت يخص الموظف أ.
- إغلاق التطبيق أو قفل الشاشة أثناء تحميل التحديث ثم فتحه بعد ساعات: يجب استكمال التحميل من آخر بايت (`HTTP 206`) أو عرض التثبيت الفوري عند اكتماله دون إعادة التحميل.
- مقاطع الفيديو على الهواتف الضعيفة ذات كوديك محدود: فشل تهيئة `VideoPlayerController` يجب أن يتحول تلقائياً لعرض اللوجو وشريط التقدم دون شاشة سوداء أو انهيار.
- تعدد الفروع الطويلة في سجل البصمات وكشف الرواتب مع إضافي معتمد: يجب ألا يتداخل اسم الفرع مع التاريخ أو الشارات عند عرض 320dp.

---

### Task 1: تأمين الإقلاع الفوري ومنع التجمّد على شاشة اللوجو + تسريع الهواتف الضعيفة

**Files:**
- Modify: `pharma_employee_app/android/app/src/main/AndroidManifest.xml`
- Modify: `pharma_employee_app/android/app/build.gradle.kts`
- Modify: `pharma_employee_app/lib/core/services/security_service.dart`
- Modify: `pharma_employee_app/lib/core/network/api_client.dart`
- Modify: `pharma_employee_app/lib/core/services/network_connectivity_service.dart`
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Modify: `pharma_employee_app/lib/core/theme/app_theme.dart`
- Modify: `pharma_employee_app/lib/main.dart`
- Modify: `pharma_employee_app/pubspec.yaml`
- Add Assets: `pharma_employee_app/assets/fonts/Cairo-Regular.ttf`, `pharma_employee_app/assets/fonts/Cairo-Bold.ttf`
- Test: `pharma_employee_app/test/startup_resilience_test.dart`

**Interfaces:**
- Produces: `Future<void> SecurityService.readWithTimeout(String key, {Duration timeout})`, `Future<void> ApiClient.warmUpMemoryCache()`, `Future<void> ApiClient.invalidateSessionMemoryCache()`

- [ ] **Step 1: Write the failing test**

```dart
test('SecurityService read returns fallback/null within timeout when storage hangs', () async {
  // Simulate hanging storage adapter and verify read completes <= 1300ms
});

test('EmployeeRepository.fetchEmployeeData deduplicates concurrent in-flight requests', () async {
  // Fire two concurrent fetchEmployeeData('102') calls and assert single HTTP GET
});
```

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/startup_resilience_test.dart` (from `pharma_employee_app`)
Expected: FAIL (missing test/helpers).

- [ ] **Step 3: Implement Keystore timeout/fallback & Manifest hardening**
- In `AndroidManifest.xml`: set `android:allowBackup="false"` and `android:fullBackupContent="false"`.
- In `security_service.dart`: wrap `read`, `write`, `delete` with `.timeout(const Duration(milliseconds: 1200))` and an in-memory + `SharedPreferences` fallback cache for non-secret flags (`is_device_provisioned`, `provisioned_*`).
- In `api_client.dart`: cache `jwt_token`, `provisioned_api_base_url`, `provisioned_company_id`, `provisioned_company_code`, `device_fingerprint` in memory (`_cachedHeaders`) so `onRequest` performs zero Keystore reads per request.

- [ ] **Step 4: Implement parallel boot, non-blocking network check, single-flight fetch & local Cairo font**
- Bundle `Cairo-Regular.ttf` and `Cairo-Bold.ttf` in `assets/fonts/` and register `family: Cairo` in `pubspec.yaml`; remove `GoogleFonts.cairo()` from `app_theme.dart`.
- In `network_connectivity_service.dart`: resolve local `Connectivity().checkConnectivity()` immediately on `initialize()` and run the HTTP `/api/system/time-check` probe unawaited in background.
- In `employee_repository.dart`: add `_inFlightFetches` map for single-flight deduplication and move large JSON parsing (`> 40KB`) to `compute(...)`.
- In `main.dart`: run `Hive.initFlutter()`, `AppNotificationService.initialize()`, and `ApiClient.warmUpMemoryCache()` via `Future.wait` with `1500ms` guard before hydrating `AuthNotifier`.
- In `android/app/build.gradle.kts`: configure `isMinifyEnabled = true`, `isShrinkResources = true` in `release` buildType (preserving ProGuard rules for ONNX Runtime & ML Kit).

- [ ] **Step 5: Run tests & static analysis**
Run: `flutter analyze; flutter test test/startup_resilience_test.dart`
Expected: PASS.

- [ ] **Step 6: Commit**
```bash
git add pharma_employee_app/
git commit -m "perf(android): eliminate keystore startup hangs, parallelize boot, and bundle local Cairo fonts"
```

---

### Task 2: استبدال شاشة الافتتاح بالفيديو المرفق مع شريط تحميل احترافي

**Files:**
- Modify: `pharma_employee_app/pubspec.yaml` (add `video_player: ^2.9.2` and `assets/videos/splash_intro.mp4`)
- Copy Asset: `media_1796566706114_a3252552.mp4` → `pharma_employee_app/assets/videos/splash_intro.mp4`
- Create: `pharma_employee_app/lib/presentation/widgets/video_splash_screen.dart`
- Modify: `pharma_employee_app/lib/main.dart` (`AppAuthGate` integrates `VideoSplashScreen` with boot stage progress `0.0..1.0`)
- Test: `pharma_employee_app/test/video_splash_screen_test.dart`

**Interfaces:**
- Produces: `VideoSplashScreen({required double progress, required String statusLabel, required VoidCallback onCompletedOrSkipped})`

- [ ] **Step 1: Write the failing widget test**
Verify `VideoSplashScreen` renders progress bar, percentage label, status text, and safely shows fallback logo when video controller fails or in widget test environment without crashing.

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/video_splash_screen_test.dart`
Expected: FAIL.

- [ ] **Step 3: Implement `VideoSplashScreen` and wire into `AppAuthGate`**
- Copy MP4 to `assets/videos/splash_intro.mp4` and register in `pubspec.yaml`.
- Initialize `VideoPlayerController.asset('assets/videos/splash_intro.mp4')` with `setVolume(0)` and `setLooping(false)`, wrapped in `try/catch` + `Future.timeout(1500ms)` fallback to animated brand logo.
- Render sleek medical-teal gradient progress bar at bottom (`TweenAnimationBuilder` smoothing `0% -> 100%`) synced with actual boot stages (`تهيئة الذاكرة الآمنة` -> `التحقق من الصيدلية` -> `استعادة الجلسة`).
- Transition once initialization is complete and video completes (with a hard `3.5s` ceiling so slow devices never stall).

- [ ] **Step 4: Run test & verify**
Run: `flutter test test/video_splash_screen_test.dart`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add pharma_employee_app/
git commit -m "feat(splash): replace static opening logo with embedded MP4 splash and progress bar"
```

---

### Task 3: القضاء الجذري على تسريب الإشعارات بعد تسجيل الخروج (عميل + خادم)

**Files:**
- Modify: `pharma_employee_app/lib/presentation/providers/auth_provider.dart`
- Modify: `pharma_employee_app/lib/core/services/app_realtime_socket_service.dart`
- Modify: `pharma_employee_app/lib/core/services/notification_persistence_service.dart`
- Modify: `pharma_employee_app/lib/core/services/shift_persistence_service.dart`
- Modify: `pharma_employee_app/lib/core/services/app_notification_service.dart`
- Modify: `pharma_employee_app/lib/data/models/user_model.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- Modify: `server/hr-backend.js`
- Test: `pharma_employee_app/test/notification_isolation_test.dart`

**Interfaces:**
- Produces: `Future<void> NotificationPersistenceService.reset()`, `Future<void> ShiftPersistenceService.clearSessionCacheOnLogout()`, `Future<void> AppNotificationService.cancelAllNotifications()`, `void AppRealtimeSocketService.disconnect({bool clearSession = true})`

- [ ] **Step 1: Write the failing test**
Test:
1. Logging in User A, populating `NotificationPersistenceService` & `ShiftPersistenceService` & `snapshot_last_active`, calling `logout()` + `reset()`, then logging in User B -> `NotificationPersistenceService` has 0 items from User A, `getCachedEmployeeSnapshotSync('B')` returns `null` (never falls back to User A's snapshot).
2. `UserModel(id: '1', code: '105', name: 'Ahmed', jobTitle: 'مدير وردية')` has `isAdmin == false` unless `role == 'admin' || role == 'owner'`.
3. `dashboard-snapshot` notification filtering excludes non-matching `employeeId`/`employeeCode` and `overtime_alert` for non-admins.

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/notification_isolation_test.dart`
Expected: FAIL.

- [ ] **Step 3: Implement complete session & notification isolation**
- In `app_realtime_socket_service.dart`:
  - Fix `'join'` -> `'join_room'` with `{ employeeId, branchId, role }`.
  - In `disconnect({bool clearSession = true})`: clear `_currentUser = null`, `_currentToken = null`, and remove stale socket handlers.
- In `notification_persistence_service.dart`:
  - Add `reset()` clearing `_readIds`, `_pushedSystemIds`, `_deletedIds`, `_currentEmpCode = null`, `_isLoaded = false`.
- In `shift_persistence_service.dart`:
  - Remove cross-user fallback loop over arbitrary `snapshot_*` keys and stop writing/reading un-scoped `snapshot_last_active` / `current_active_shift` across different users; add `clearSessionCacheOnLogout()` to delete `current_active_shift` and `snapshot_last_active`.
  - Fix `main.dart:150` so ongoing shift notification is only restored for the currently authenticated user (`storedCode`), never `getShiftStateSync('', '')`.
- In `app_notification_service.dart`:
  - Add `cancelAllNotifications()` calling `_notificationsPlugin.cancelAll()`.
- In `auth_provider.dart`:
  - In `logout()`: call `AppRealtimeSocketService.instance.disconnect(clearSession: true)`, `NotificationPersistenceService.instance.reset()`, `AppNotificationService.cancelAllNotifications()`, `ShiftPersistenceService.instance.clearSessionCacheOnLogout()`, `ApiClient.invalidateSessionMemoryCache()`.
- In `user_model.dart`:
  - Add explicit `role` and `isAdminFlag` fields from backend; stop inferring `isAdmin` from `jobTitle.contains('مدير')`.
- In `dashboard_screen.dart`:
  - Remove `_dispatchNewSystemNotifications(list)` from `build()`/`_getLiveNotifications()` and trigger it strictly inside `ref.listen<EmployeeDataState>(employeeDataProvider, ...)` when `snapshot.user.id == widget.user.id` and `snapshot.user.code == widget.user.code`.
  - Filter `_onRealtimeSocketEvent` payloads by verifying target `employeeId`/`employeeCode` matches `widget.user` when present.
- In `server/hr-backend.js`:
  - In `/api/employee/dashboard-snapshot`: exclude notifications whose `id` is in `settings._deletedIds` and validate branch/role scoping.
  - Scope Socket.io emissions (`request:updated`, `entity:changed`) to `room:employee:<id>` / `room:branch:<branchId>` / `room:admin:live` when targeting specific employees, while keeping backward compatibility for admin clients.

- [ ] **Step 4: Run tests**
Run: `flutter test test/notification_isolation_test.dart`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add pharma_employee_app/ server/hr-backend.js
git commit -m "fix(security): eliminate cross-user notification leakage across logout, socket, and Hive cache"
```

---

### Task 4: إثراء بيانات الرواتب في الخادم وصفحة الرواتب + مطابقة كشف الإدارة العليا (PDF A4 Portrait)

**Files:**
- Modify: `server/hr-backend.js` (`/api/employee/dashboard-snapshot`)
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Modify: `pharma_employee_app/lib/core/services/payroll_calculation_service.dart`
- Modify: `pharma_employee_app/lib/data/models/salary_slip_model.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/ledger/salary_ledger_screen.dart`
- Modify: `pharma_employee_app/lib/core/services/attendance_pdf_service.dart`
- Create: `pharma_employee_app/lib/presentation/screens/ledger/payslip_pdf_preview_screen.dart`
- Test: `pharma_employee_app/test/payroll_and_pdf_parity_test.dart`

**Interfaces:**
- Produces:
  - `PayrollCalculationService.classifyLoans(...)` returning monthly cash, installment cash, monthly medicine, installment medicine items with `{ totalAmount, paidAmount, deductedThisMonth, remainingBalance, installmentLabel }`.
  - `AttendancePdfService.generateOfficialPayslipPdf(...)` returning `Future<Uint8List>` (A4 Portrait using bundled `assets/fonts/Cairo-Regular.ttf` & `Cairo-Bold.ttf`).
  - `PayslipPdfPreviewScreen` wrapping `PdfPreview`.

- [ ] **Step 1: Write the failing tests**
Test:
1. `PayrollCalculationService.computePayroll` accurately separates: monthly cash loans (deducted only in `diff == 0`), installment loans (`currentInstallmentNumber/installmentsCount`, capped by `remainingAmount`), credit medicine loans, approved vs pending vs rejected overtime hours, late incidents (`lateMinutes`, `deductionMinutes`, `penaltyAmount`), absence days, and daily attendance allowance.
2. `AttendancePdfService.generateOfficialPayslipPdf` generates valid non-empty `%PDF-` bytes in A4 Portrait without network calls.

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/payroll_and_pdf_parity_test.dart`
Expected: FAIL.

- [ ] **Step 3: Enrich `/api/employee/dashboard-snapshot` & Flutter parsing**
- In `server/hr-backend.js`: return employee-filtered `lateIncidents`, `adjustments`, `evaluations`, `secondments`, `announcements`, `latePenaltyPolicy`, and `weeklySchedule`/`branchesDetails` on `enrichedUser`.
- In `employee_repository.dart`: store `lateIncidents` and `secondments` in `EmployeeDataSnapshot` and pass them through to `SalaryLedgerScreen`.

- [ ] **Step 4: Upgrade `SalaryLedgerScreen` & `PayrollCalculationService`**
- Port exact `loansEngine.js` logic into `PayrollCalculationService`.
- Display complete breakdown sections in `SalaryLedgerScreen`:
  1. تفاصيل الساعات والأجر (الأساسي، الإضافي المعتمد، قيد الاعتماد، المرفوض، البريك، توزيع الفروع).
  2. السلف النقدية الشهرية، السلف المقسطة (القسط X من Y، الأصل، المسدد، المخصوم، المتبقي)، والأدوية الآجل (المستهلك والمخصوم).
  3. وقائع وجزاءات التأخير اللائحي، الجزاءات الإدارية، وأيام الغياب غير المبرر.
  4. البدلات الثابتة واليومية وبدلات الانتداب والمكافآت.

- [ ] **Step 5: Rebuild `AttendancePdfService` to match Upper Management A4 Portrait PDF + add `PayslipPdfPreviewScreen`**
- Load Cairo fonts from `rootBundle.load('assets/fonts/Cairo-Regular.ttf')` and `Cairo-Bold.ttf`.
- Render `pw.MultiPage(pageFormat: PdfPageFormat.a4, ...)` mirroring `PayslipPrintModal.jsx` / `printHelper.js` (الصورة 2):
  - الترويسة الرسمية، بطاقة الموظف، بطاقات احتساب سعر الساعة لكل فرع، جدول البصمات والإجازات والراحات، جدول الانتداب، ثانياً (التأخيرات)، ثالثاً (السلف والأدوية)، رابعاً (الغياب)، خامساً (البدلات والمكافآت والجزاءات)، الصندوق المالي النهائي، والتوقيعات الثلاثية.
- Replace the simplified bottom sheet trigger with `PayslipPdfPreviewScreen` showing the live A4 PDF directly with Print, Share, and Save to Downloads buttons.

- [ ] **Step 6: Run tests**
Run: `flutter test test/payroll_and_pdf_parity_test.dart`
Expected: PASS.

- [ ] **Step 7: Commit**
```bash
git add server/hr-backend.js pharma_employee_app/
git commit -m "feat(payroll): full salary/loan/lateness breakdown and 1:1 Upper Management A4 PDF payslip"
```

---

### Task 5: محرك التحديث الذاتي بالخلفية + الاستكمال (`HTTP Range`) + مسح كاش النسخة القديمة

**Files:**
- Modify: `pharma_employee_app/pubspec.yaml` (bump version & add `package_info_plus` if needed or use native MethodChannel)
- Modify: `pharma_employee_app/android/app/src/main/AndroidManifest.xml` (add `REQUEST_INSTALL_PACKAGES`, `FOREGROUND_SERVICE_DATA_SYNC`, `FileProvider`, `<service>`)
- Create: `pharma_employee_app/android/app/src/main/kotlin/com/pharma/employee/pharma_employee_app/ApkUpdateDownloadService.kt`
- Modify: `pharma_employee_app/android/app/src/main/kotlin/com/pharma/employee/pharma_employee_app/MainActivity.kt`
- Create: `pharma_employee_app/lib/core/services/app_update_service.dart`
- Create: `pharma_employee_app/lib/core/services/version_migration_service.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/app_update_dialog.dart`
- Modify: `pharma_employee_app/lib/main.dart`, `pharma_employee_app/lib/presentation/screens/settings/app_settings_screen.dart`
- Test: `pharma_employee_app/test/version_migration_and_update_test.dart`

**Interfaces:**
- Produces:
  - Kotlin MethodChannel `com.pharma.employee/updater`: `startBackgroundDownload`, `getDownloadStatus`, `installApk`, `canRequestPackageInstalls`, `openInstallPermissionSettings`, `getAppVersionInfo`.
  - Kotlin EventChannel `com.pharma.employee/updater_progress`: `{ status, downloadedBytes, totalBytes, percent, apkPath, error }`.
  - Dart `VersionMigrationService.purgeOldCachesIfUpgraded({required int currentVersionCode})`.

- [ ] **Step 1: Write the failing test**
Test:
1. `VersionMigrationService.purgeOldCachesIfUpgraded`: when `stored_version_code < currentVersionCode`, deletes `employee_cache_box`, `shift_state_box` (while keeping `offline_outbox_box`), temp files, and **preserves 100%** of `is_device_provisioned`, `provisioned_company_*`, `provisioned_api_base_url`, and `device_fingerprint`.
2. `AppUpdateService`: parses `/api/app/update-manifest`, detects `readyToInstall` when cached `.apk` matches `latestVersionCode` and `sha256` without re-downloading.

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/version_migration_and_update_test.dart`
Expected: FAIL.

- [ ] **Step 3: Implement native `ApkUpdateDownloadService.kt` + `MainActivity.kt` + Manifest**
- Implement `ForegroundService` (`FOREGROUND_SERVICE_TYPE_DATA_SYNC`) acquiring `PARTIAL_WAKE_LOCK`, writing to `getExternalFilesDir("updates")/update_v<code >.apk.part`, sending `Range: bytes=<existingSize>-` on resume, checking `206 Partial Content` / `ETag`, updating system progress notification, verifying `SHA-256` & size, renaming `.part` -> `.apk`, and persisting state in `SharedPreferences`.
- Implement `installApk(path)` in `MainActivity.kt` using `FileProvider` (`${applicationId}.fileprovider` + `res/xml/file_paths.xml`) and `canRequestPackageInstalls()` guard.

- [ ] **Step 4: Implement `AppUpdateService`, `VersionMigrationService`, and UI dialog**
- Add `AppUpdateService` communicating with the Kotlin service + `/api/app/update-manifest`.
- Add `VersionMigrationService.purgeOldCachesIfUpgraded` on boot AND immediately before invoking `installApk`.
- Add `AppUpdateDialog` showing download progress, background-safe notice ("يمكنك إغلاق التطبيق أو قفل الشاشة وسيتواصل التحميل تلقائياً"), and instant "تثبيت التحديث المكتمل" state when reopened later.
- Wire manual check button into `AppSettingsScreen` and auto-check into `DashboardScreen`.

- [ ] **Step 5: Run tests**
Run: `flutter test test/version_migration_and_update_test.dart`
Expected: PASS.

- [ ] **Step 6: Commit**
```bash
git add pharma_employee_app/
git commit -m "feat(updater): resumable background APK downloader, FileProvider installer, and safe cache purge on upgrade"
```

---

### Task 6: إصلاح تداخل سجل البصمات وفحص وإصلاح التداخلات في كل الشاشات

**Files:**
- Modify: `pharma_employee_app/lib/presentation/screens/ledger/attendance_history_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/widgets/navigation/modern_bottom_bar.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/ledger/monthly_roster_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/ledger/employee_adjustments_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/requests/category_requests_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/requests/requests_hub_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/governance/employee_penalties_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/widgets/navigation/notification_sheet.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/profile/profile_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/widgets/bento_action_grid.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/settings/app_settings_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/widgets/navigation/enterprise_drawer.dart`
- Test: `pharma_employee_app/test/responsive_no_overflow_test.dart`

**Interfaces:**
- Produces: Zero `RenderFlex overflow` across `320x640` and `360x800` viewports with `TextScaler.linear(1.3)` and long Arabic branch names (`المدينه الجامعيه - عزبه سعد`).

- [ ] **Step 1: Write the failing widget overflow tests**
Create widget tests rendering `AttendanceHistoryScreen`, `DashboardScreen`, `MonthlyRosterScreen`, `RequestsHubScreen`, `EmployeePenaltiesScreen`, `EmployeeAdjustmentsScreen`, `SalaryLedgerScreen`, `ProfileScreen`, and `NotificationSheet` inside `MediaQuery(size: Size(320, 640), textScaler: TextScaler.linear(1.3))` with long branch names and active overtime badges, asserting `tester.takeException() == null` and verifying in `AttendanceHistoryScreen` that the branch name widget's `dy` is strictly greater than the date widget's `dy` (below the date!).

- [ ] **Step 2: Run test to verify it fails**
Run: `flutter test test/responsive_no_overflow_test.dart`
Expected: FAIL with RenderFlex overflow and branch-below-date position assertion failure.

- [ ] **Step 3: Fix `AttendanceHistoryScreen` & `ModernBottomBar` & all 11 audited screens**
- `attendance_history_screen.dart`: move `r.branchName` badge into a `Column` directly **below** `r.date` inside `Expanded`; wrap overtime badge & status in `Wrap`/`Flexible`; wrap summary metrics in `Expanded` + `FittedBox(fit: BoxFit.scaleDown)`.
- `modern_bottom_bar.dart`: wrap with `SafeArea(top: false)` so Android system navigation keys never overlap the bottom bar.
- Apply `Expanded`/`Flexible`, `Wrap`, `SingleChildScrollView(scrollDirection: Axis.horizontal)` for filter chips, `overflow: TextOverflow.ellipsis`, and `mainAxisExtent` on grids across the remaining 11 audited files.

- [ ] **Step 4: Run tests & full verification suite**
Run: `flutter analyze; flutter test`
Expected: 100% PASS, 0 analyzer errors.

- [ ] **Step 5: Build split APKs & inspect on connected Android device/emulator (`adb` / `android` CLI)**
Run:
`flutter build apk --release --split-per-abi`
Verify visual rendering on device/emulator screenshots via `adb exec-out screencap -p` / `android screen capture` across Attendance History, Salary Ledger, PDF Preview, and Dashboard.

- [ ] **Step 6: Update `GEMINI.md` & `graphify update .` & Commit**
```bash
graphify update .
git add pharma_employee_app/ GEMINI.md
git commit -m "fix(ui): place branch below date in attendance history and eliminate all layout overlaps across app"
```
