# PharmaSystem Android App — Deep Audit, Recovery & Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover the accidentally orphaned Unified Login, Workspace Selection Hub, and full OutStock Pharmacy & Procurement Hubs from `feat/fixed-salary-modes` (`35305fc`), merge them cleanly with the `v1.2.82–v1.2.84` security/RBAC/updater/PDF improvements on `main`, modernize the Video Splash (full-length playback + motion dots without loading bar), unify 100% of Android & Flutter app icons, and eliminate every UI freeze, memory leak, and main-thread bottleneck.

**Architecture:** Use a controlled recovery branch off `feat/fixed-salary-modes` (or cherry-pick/3-way merge `feat/fixed-salary-modes` + working-tree `v1.2.82–v1.2.84` deltas) so **zero** work is lost from either stream: (1) full OutStock Pharmacy/Procurement, Unified Login, Workspace Selection, Fixed-Salary Payroll, and Backend/Web parity from `35305fc`, plus (2) Fail-Closed RBAC, SQL `employee_faces` sync, Bonus/Lateness 1:1 parity, `ApkUpdateDownloadService`, `Cairo` local fonts, and `SecurityTimeoutScope` from `v1.2.82–v1.2.84`. On top of the unified codebase, apply targeted native Android resource unification, `VideoSplashScreen` overhaul, and isolate/ticker/socket/list-virtualization performance engineering.

**Tech Stack:** Flutter 3.x / Dart (`^3.13.7`), Riverpod 3 (`flutter_riverpod ^3.4.3`), Hive AES-256 + `flutter_secure_storage`, Dio, Socket.IO, `video_player`, `google_mlkit_face_detection` + `onnxruntime`, Kotlin Android (`FlutterFragmentActivity`, `ForegroundService`, Adaptive Icons XML), Node.js Express (`server/hr-backend.js`).

**Spec / Forensic Audit Basis:** Deep repository audit of `main` (`8e12b68`) vs `feat/fixed-salary-modes` (`35305fc`) vs working tree (`v1.2.82–v1.2.84`), plus 5 visual UI reference screenshots.

---

## Forensic Root-Cause Findings (Why Features Disappeared & Why Issues Exist)

1. **Git Branch Split Accident (`git reflog` `HEAD@{0}`):**
   - Commit `8e12b68` on `main` is dated **2026-11-18**.
   - Commits `5828b87` (2026-12-04) through `35305fc` (2026-12-06) on `feat/fixed-salary-modes` added **92 Flutter files** (+31,601 lines) and **220 server/web files** (+110,426 lines), including:
     - Unified `LoginScreen` (`كود الموظف / يوزر الصيدلية / إدارة المشتريات`)
     - `WorkspaceSelectionScreen` (`بوابة مساحات العمل والأنظمة`) + `OutstockWorkspaceNotifier`
     - Complete `PharmacyOrdersHubScreen` (9-section `PharmacyNavigationDrawer`, KPI cards, filter chips, `NewCustomerOrderSheet`, `NewBranchStockOrderSheet`, `OrderDeliverySettlementSheet`, `OrderPdfInvoiceService`, `ThermalBluetoothPrintService`, `OutstockOfflineSyncService`, `OutstockRealtimeService`)
     - Complete `ProcurementManagerHubScreen` + 6 procurement screens
     - Fixed-salary payroll support & `DashboardScreen` `_elapsedNotifier`
   - A recent session checked out `main` (`8e12b68`) and implemented `v1.2.82–v1.2.84` directly as uncommitted edits on top of the outdated Nov 18 tree — accidentally overwriting `login_screen.dart` with a manual 2-tab switch (`دخول الموظفين (HR)` / `صيدلية OutStock`), creating a minimal 4-tab `OutstockPharmacyScreen` stub, bypassing `WorkspaceSelectionScreen`, and leaving 5 untracked test files (`outstock_enhancements_comprehensive_test.dart`, `outstock_pricing_and_branch_governance_test.dart`, `branch_ip_and_workspace_governance_test.dart`, `outstock_test.dart`, `session_and_biometric_resolution_test.dart`) unable to compile.
   - An accidental stray file named `'employeeUnifiedAccess')` was also created in the repository root.

2. **Confirmed Performance, Freeze & Crash Bottlenecks in Current Code:**
   - **1-Hz Full-Screen Rebuild Storms:** `DashboardScreen` (`lib/presentation/screens/dashboard_screen.dart:81-83`) and `BiometricKioskScreen` (`lib/presentation/screens/kiosk/biometric_kiosk_screen.dart:59-63`) call `setState(() {})` every 1 second inside `Timer.periodic`, forcing a full rebuild of 1,900–2,500-line widget trees (cards, images, bento grids, nav bars) every second. (Note: `feat/fixed-salary-modes` fixed `DashboardScreen` via `_elapsedNotifier`, which was lost on `main`, while `BiometricKioskScreen` still needs the same fix.)
   - **Main-Thread Image Decoding & ONNX Inference Freeze:** `FaceEmbeddingService` (`lib/core/services/face_embedding_service.dart:165-305`) executes `img.decodeImage`, `img.bakeOrientation`, `alignOrCropFace`, `img.flipHorizontal`, `img.adjustColor`, and `OrtSession.run` synchronously on the UI isolate, stalling frames for 400–2,500 ms. Also `_isInitFailed` (`line 125`) permanently bricks the face engine after a single transient init error.
   - **Un-debounced Socket Reload Storms:** `DashboardScreen._onRealtimeSocketEvent` (`lines 160-169`) triggers `loadData()` + `loadServerRequests()` immediately for every socket event with zero debounce/coalescing.
   - **Full-State Settings Write from Mobile:** `EmployeeRepository.saveFaceDescriptorToServer` (`lines 2008-2057`) and `uploadProfilePhoto` (`lines 2096+`) download the entire `pharmacy-tracker-data` blob and re-POST the entire `employees` array via `/settings/slice`.
   - **Video Splash Cutoff & Unwanted Loading Bar:** `VideoSplashScreen` (`lib/presentation/widgets/video_splash_screen.dart:22,60,196-301`) enforces `maxSplashWait = 3500ms` (chopping off videos > 3.5s) and `initialize().timeout(1500ms)`, renders a heavy white bottom loading card with `%` bar + spinner, and sits behind a blank white `launch_background.xml`.
   - **Non-Uniform Icons & Plaintext Security Fallback:** Missing Android Adaptive Icons (`mipmap-anydpi-v26/ic_launcher.xml`), missing monochrome notification icon (`@mipmap/ic_launcher` turns into a white square on Android 5+ status bar in `AppNotificationService` & `ApkUpdateDownloadService.kt`), mixed `Icons.local_pharmacy_rounded` / `🏥` emoji / `app_logo.png` in Flutter, and `SecurityService` falling back to unencrypted `SharedPreferences` instead of encrypted Hive (`resilient_secure_vault`).
   - **Hardcoded Biometric Login Fallback:** `AuthNotifier.loginWithBiometrics()` (`auth_provider.dart:165-169`) falls back to `'00'` / `'123'` instead of stored user credentials or biometric token refresh.

---

## Global Constraints

- **Backend / Schema Protection (`AGENTS.md`):** Do NOT drop, rename, or break existing PostgreSQL/Supabase or MariaDB tables/columns; all backend additions must be backward-compatible additive endpoints or safe fallbacks.
- **Zero Feature Loss:** Every bugfix from `v1.2.82–v1.2.84` (Fail-Closed RBAC, `MobileAppPermissionsPanel.jsx`, `/api/employee/permissions`, Bonus 1:1 dedup, 8-column Lateness PDF parity, SQL `employee_faces` sync, `ApkUpdateDownloadService.kt`, `Cairo` local fonts, `SecurityTimeoutScope`) MUST be preserved when restoring `feat/fixed-salary-modes`.
- **Single-Tenant / Multi-Tenant Isolation:** Keep OutStock direct branch terminals isolated from HR Portal (`isDirectBranchTerminal == true` -> no HR leakage), while unified employees see `WorkspaceSelectionScreen` only when `hasMultipleWorkspaces == true`.
- **Verification Before Completion:** Every task ends with concrete analyzer/test/build verification commands; final release requires `flutter analyze`, full `flutter test`, and release APK verification on real device / emulator via `android-cli`.

## Review Focus

1. **Upgrade Cache Preservation:** Upgrading from `v1.2.81`/`v1.2.84` to the recovered `v1.2.85+67` must NOT wipe `is_device_provisioned`, `provisioned_company_*`, `device_fingerprint`, `offline_outbox_box`, or `outstock_offline_outbox_box` (`VersionMigrationService` + tests must verify both outbox boxes survive).
2. **Permission Reinstall & Fail-Closed Parity inside Unified Workspaces:** Revoking HR or OutStock permissions from Owner/Admin portal must immediately block/hide the revoked workspace or screen via `mobile_permissions:updated` and `/api/employee/permissions` (`403` never queues offline).
3. **Splash Video Edge Cases on Low-End / Corrupted / Headless Devices:** If `splash_intro.mp4` takes > 1.5s to initialize on slow eMMC storage or fails on an emulator/test harness, `VideoSplashScreen` must gracefully fall back to the animated brand + motion dots without hanging forever, while on normal devices playing the **entire video** to completion before transitioning.
4. **Adaptive Icon Safe-Zone Clipping:** Foreground artwork in `ic_launcher_foreground.png` must fit inside Android's 66% center safe zone (`72dp` inside `108dp`) so `"pharmaSystem"` is never clipped on Pixel circle, Samsung squircle, or Xiaomi rounded-square masks.
5. **Main-Thread Frame Budget (< 16 ms) During Biometrics & Dashboard:** Face capture/embedding extraction (`w600k_mbf.onnx`), 1-Hz shift/kiosk clocks, and burst socket events must never drop frames or trigger ANRs.

---

## File Structure & Recovery Architecture

| Area | Action | Target Files |
| :--- | :--- | :--- |
| **Git & Branch Alignment** | Create clean recovery branch `feat/android-unified-recovery` from `feat/fixed-salary-modes` (`35305fc`), preserve `v1.2.82–v1.2.84` delta via structured patch, remove stray `'employeeUnifiedAccess')` | Repo root, `server/hr-backend.js`, `src/`, `pharma_employee_app/` |
| **Splash & Motion Dots** | Overhaul `VideoSplashScreen` (full video playback, remove bottom card & gradient, add `SplashMotionDots`), fix `launch_background.xml` & `styles.xml` | `lib/presentation/widgets/video_splash_screen.dart`, `lib/main.dart`, `android/app/src/main/res/drawable*/launch_background.xml` |
| **Unified App Icon** | Generate Adaptive Icons + monochrome status-bar icon + shared `PharmaBrandMark` widget | `android/app/src/main/res/mipmap-anydpi-v26/*`, `drawable/ic_stat_pharma.xml`, `AndroidManifest.xml`, `ApkUpdateDownloadService.kt`, `app_notification_service.dart`, `lib/presentation/widgets/pharma_brand_mark.dart` |
| **Unified Login & Workspace Hub** | Restore Unified `LoginScreen` (`role: 'auto'`), `AuthRepository`, `UserModel`, `WorkspaceSelectionScreen`, `OutstockWorkspaceNotifier`, `AppAuthGate` | `lib/presentation/screens/auth/login_screen.dart`, `lib/presentation/screens/workspace/workspace_selection_screen.dart`, `lib/presentation/providers/outstock/outstock_workspace_provider.dart`, `lib/data/models/user_model.dart`, `lib/main.dart` |
| **OutStock Pharmacy & Procurement Hubs** | Restore 9-section Pharmacy Hub + 7-screen Procurement Hub + PDF/Thermal printing + Offline/Realtime sync, integrated with Fail-Closed RBAC & `Cairo` fonts | `lib/presentation/screens/outstock/pharmacy/**`, `lib/presentation/screens/outstock/procurement/**`, `lib/data/models/outstock/**`, `lib/data/repositories/outstock/**`, `lib/core/services/outstock_*.dart`, delete stub `outstock_pharmacy_screen.dart` |
| **Performance & Bug Fixes** | Isolate-backed `FaceEmbeddingService`, `BiometricKioskScreen` `ValueNotifier` clock, socket debounce, secure Hive+timeout `SecurityService`, targeted face/photo APIs, `AuthNotifier` biometric fix | `lib/core/services/face_embedding_service.dart`, `lib/core/services/security_service.dart`, `lib/presentation/screens/dashboard_screen.dart`, `lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`, `lib/presentation/providers/auth_provider.dart`, `lib/data/repositories/employee_repository.dart`, `server/hr-backend.js` |

---

### Task 1: Forensic Branch Alignment & Preservation of `v1.2.82–v1.2.84` Deltas

**Files:**
- Snapshot working-tree diff (`main` -> working tree) for `server/`, `src/`, and `pharma_employee_app/`
- Create branch: `feat/android-unified-recovery` from `feat/fixed-salary-modes` (`35305fc`)
- Remove stray root file: `'employeeUnifiedAccess')`

**Interfaces:**
- Produces: Clean git branch `feat/android-unified-recovery` containing 100% of `35305fc` (Unified Access, Workspace Hub, Full OutStock Pharmacy & Procurement, Fixed-Salary Payroll, 220 server/web files) ready to receive `v1.2.82–v1.2.84` delta patches.

- [ ] **Step 1: Export clean safety backups of current working-tree modifications**

Run in PowerShell:
```powershell
git diff > "$env:TEMP\main_v1284_working_diff.patch"
New-Item -ItemType Directory -Force "$env:TEMP\v1284_untracked_backup" | Out-Null
Copy-Item -Recurse -Force pharma_employee_app/android/app/proguard-rules.pro, pharma_employee_app/android/app/src/main/kotlin/com/pharma/employee/pharma_employee_app/ApkUpdateDownloadService.kt, pharma_employee_app/android/app/src/main/res/xml, pharma_employee_app/assets/fonts, pharma_employee_app/assets/videos, pharma_employee_app/lib/core/services/version_migration_service.dart, pharma_employee_app/lib/presentation/screens/ledger/payslip_pdf_preview_screen.dart, pharma_employee_app/lib/presentation/widgets/video_splash_screen.dart, pharma_employee_app/lib/presentation/widgets/permission_gate.dart, src/components/settings/MobileAppPermissionsPanel.jsx "$env:TEMP\v1284_untracked_backup"
```
Expected: Patch and untracked new files safely backed up before branch switch.

- [ ] **Step 2: Delete accidental stray root file and verify `.git/packed-refs` health**

Check `.git/packed-refs` trailing newline/encoding so `flutter` CLI no longer prints `fatal: unterminated line in .git/packed-refs`, and remove `'employeeUnifiedAccess')`.
Run:
```powershell
Remove-Item -Force -LiteralPath "'employeeUnifiedAccess')" -ErrorAction SilentlyContinue
git gc --prune=now
```
Expected: `git status` clean of stray `'employeeUnifiedAccess')` file; `flutter --version` exits 0 without `packed-refs` errors.

- [ ] **Step 3: Branch `feat/android-unified-recovery` off `feat/fixed-salary-modes` (`35305fc`)**

Run:
```powershell
git checkout -b feat/android-unified-recovery feat/fixed-salary-modes
```
Expected: HEAD is at `35305fc` with all 92 Flutter files and 220 server/web files intact.

- [ ] **Step 4: Verify all 5 orphaned OutStock & Workspace tests now resolve imports**

Run:
```powershell
cd pharma_employee_app; flutter test --no-pub test/branch_ip_and_workspace_governance_test.dart test/outstock_enhancements_comprehensive_test.dart test/outstock_pricing_and_branch_governance_test.dart
```
Expected: All tests compile cleanly and PASS.

- [ ] **Step 5: Commit clean recovery baseline**

```powershell
git status -sb
```

---

### Task 2: Merge `v1.2.82–v1.2.84` Security, RBAC, Payroll Parity, Fonts & Updater Fixes onto `feat/android-unified-recovery`

**Files:**
- Modify: `server/hr-backend.js`, `src/components/settings/MobileAppPermissionsPanel.jsx`, `src/components/settings/SettingsModule.jsx`, `src/components/layout/DesktopLayout.jsx`, `src/utils/apiClient.js`
- Modify: `pharma_employee_app/pubspec.yaml`, `pharma_employee_app/lib/core/theme/app_theme.dart`
- Modify: `pharma_employee_app/android/app/build.gradle.kts`, `pharma_employee_app/android/app/src/main/AndroidManifest.xml`, `pharma_employee_app/android/app/src/main/kotlin/.../MainActivity.kt`
- Create: `pharma_employee_app/android/app/proguard-rules.pro`, `pharma_employee_app/android/app/src/main/kotlin/.../ApkUpdateDownloadService.kt`, `pharma_employee_app/android/app/src/main/res/xml/file_paths.xml`, `pharma_employee_app/lib/core/services/version_migration_service.dart`, `pharma_employee_app/lib/presentation/screens/ledger/payslip_pdf_preview_screen.dart`, `pharma_employee_app/lib/presentation/widgets/permission_gate.dart`
- Modify: `pharma_employee_app/lib/data/models/permission_model.dart`, `pharma_employee_app/lib/data/models/user_model.dart`, `pharma_employee_app/lib/data/repositories/employee_repository.dart`, `pharma_employee_app/lib/core/services/payroll_calculation_service.dart`, `pharma_employee_app/lib/core/services/attendance_pdf_service.dart`, `pharma_employee_app/lib/core/services/app_update_service.dart`, `pharma_employee_app/lib/presentation/widgets/dialogs/app_update_dialog.dart`

**Interfaces:**
- Preserves from `feat/fixed-salary-modes`: `UserModel.unifiedAccess`, `UserModel.outstockRole`, `UserModel.isOwner`, `UserModel.isDirectBranchTerminal`, `UserModel.canSwitchWorkspace`, `UserModel.isProcurementManager`, `UserModel.isPharmacyOutstockAuthorized`, `UserModel.wageMode`, `UserModel.fixedSalaryConfig`, `UserModel.wageHistory`.
- Merges from `v1.2.82–v1.2.84`: `PermissionModel.resolveHierarchical`, `PermissionModel.restrictedFallback`, `UserModel.mobileDisplayMode`, `UserModel.permissionsHash`, `VersionMigrationService.purgeOldCachesIfUpgraded` (preserving `outstock_offline_outbox_box` too!).

- [ ] **Step 1: Write regression tests verifying merged `UserModel` + Fail-Closed `PermissionModel` + `VersionMigrationService`**

Create/update `pharma_employee_app/test/unified_recovery_merge_test.dart`:
```dart
test('UserModel preserves both unifiedAccess workspace flags AND fail-closed RBAC fields', () {
  final user = UserModel.fromMap({
    'id': 'emp_11',
    'name': 'ندى اشرف',
    'code': '11',
    'role': 'employee',
    'mobileDisplayMode': 'lock',
    'permissionsHash': 'abc123',
    'unifiedAccess': {
      'isEnabled': true,
      'permissions': {
        'outstockHandling': {'enabled': true, 'role': 'procurement_manager'},
      },
    },
    'permissions': {'viewSalary': false, 'canAccessKiosk': true},
  });
  expect(user.isProcurementManager, isTrue);
  expect(user.canSwitchWorkspace, isTrue);
  expect(user.mobileDisplayMode, equals('lock'));
  expect(user.permissionsHash, equals('abc123'));
  expect(user.permissions.canViewSalary, isFalse);
  expect(user.permissions.canAccessKiosk, isTrue);
});
```

- [ ] **Step 2: Run test to verify it fails on missing `mobileDisplayMode`/`permissionsHash` in `35305fc`**

Run: `cd pharma_employee_app; flutter test --no-pub test/unified_recovery_merge_test.dart`
Expected: FAIL because `mobileDisplayMode` / `permissionsHash` aren't on `35305fc` `UserModel` yet.

- [ ] **Step 3: Port `v1.2.82–v1.2.84` backend RBAC & SQL `employee_faces` & web `MobileAppPermissionsPanel` onto `server/hr-backend.js` and `src/`**

Merge the `MobileAppPermissionsPanel.jsx`, `readMobilePermissionsFromDb` (`setting_key`/`setting_value`), `resolveAuthoritativeEmployeePermissions`, `/api/employee/permissions`, `x-permissions-hash`, and `/api/auth/login` + `/api/employee/dashboard-snapshot` permission enrichment **without** removing any `35305fc` OutStock or Fixed-Salary routes.
Verify syntax: `node --check server/hr-backend.js` (Expected: Exit 0).

- [ ] **Step 4: Port Flutter `v1.2.82–v1.2.84` assets, `Cairo` local fonts, `ApkUpdateDownloadService.kt`, `VersionMigrationService`, `PayrollCalculationService` dedup, `AttendancePdfService` 8-col parity, and Fail-Closed `PermissionModel` / `PermissionScreenGuard`**

Ensure `VersionMigrationService.purgeOldCachesIfUpgraded` explicitly preserves `outstock_offline_outbox_box` alongside `offline_outbox_box` and all `provisioned_*` keys.
Ensure `UserModel.toMap()` serializes BOTH `unifiedAccess`, `outstockRole`, `isOwner`, `wageMode`, `fixedSalaryConfig`, `wageHistory` AND `mobileDisplayMode`, `permissionsHash`, `isAdminFlag`, `isSuperAdminFlag`, `permissions.toMap()`.

- [ ] **Step 5: Run tests & commit**

Run:
```powershell
cd pharma_employee_app; flutter test --no-pub test/unified_recovery_merge_test.dart test/permission_reinstall_security_test.dart test/bonus_and_lateness_parity_test.dart test/payroll_and_pdf_parity_test.dart test/fixed_salary_payroll_test.dart
```
Expected: All PASS. Commit: `git commit -m "feat(recovery): merge v1.2.84 RBAC, payroll parity, Cairo fonts, and background updater onto unified architecture"`.

---

### Task 3: Restore Unified Login Screen (Exact Match to Image 2)

**Files:**
- Modify: `pharma_employee_app/lib/presentation/screens/auth/login_screen.dart`
- Modify: `pharma_employee_app/lib/data/repositories/auth_repository.dart`
- Test: `pharma_employee_app/test/unified_login_screen_test.dart`

**Interfaces:**
- `LoginScreen` accepts no forced mode toggle (`دخول الموظفين` / `صيدلية OutStock` tabs REMOVED completely).
- Single unified field label: `'كود الموظف / يوزر الصيدلية / إدارة المشتريات'`
- Single unified hint: `'كود الموظف، هاتف، أو يوزر الصيدلية المباشر'`
- Submits via `AuthRepository.login(username: code, password: pass, role: 'auto')` -> `/api/auth/login`.
- Biometric quick-login button shown ONLY when `themeSettings.isBiometricsEnabled && authState.isBiometricAvailable`.

- [ ] **Step 1: Write widget test asserting Unified Login UI parity with Image 2**

```dart
testWidgets('LoginScreen renders unified input without HR/OutStock mode toggle', (tester) async {
  // Pump ProviderScope + MaterialApp(home: LoginScreen())
  expect(find.text('نظام إدارة الصيدليات الموحد'), findsOneWidget);
  expect(find.text('كود الموظف / يوزر الصيدلية / إدارة المشتريات'), findsOneWidget);
  expect(find.text('كود الموظف، هاتف، أو يوزر الصيدلية المباشر'), findsOneWidget);
  expect(find.text('دخول الموظفين (HR)'), findsNothing);
  expect(find.text('صيدلية OutStock'), findsNothing);
});
```

- [ ] **Step 2: Run test to verify current state & verify `login_screen.dart` from `35305fc` + `SecurityTimeoutScope`**

Keep `35305fc`'s clean unified `LoginScreen` layout (matching Image 2 pixel-for-pixel: circular `PharmaBrandMark`, title `نظام إدارة الصيدليات الموحد`, subtitle `بوابة الموظف الذكية • الدخول المعتمد`, green company pill with `MAIN-001` badge, single card with unified input + password + green `تسجيل الدخول` button + `🔒 اتصال آمن وموثق...` + `إلغاء ربط الجهاز أو تغيير المؤسسة`), enhanced with `SecurityTimeoutScope` for `_loadProvisionedCompany()` so Keystore never leaks timers.

- [ ] **Step 3: Verify `AuthRepository.login` handles unified roles (`employee`, `outstock_branch`, `procurement_manager`, `owner`) cleanly**

Confirm `AuthRepository.login` sends `{'username': userCode, 'password': userPass, 'role': 'auto'}` and skips `/employee/dashboard-snapshot` when `authenticatedUser.isDirectBranchTerminal == true` (preventing unnecessary 404/HR calls for branch-only OutStock accounts).

- [ ] **Step 4: Run test and commit**

Run: `cd pharma_employee_app; flutter test --no-pub test/unified_login_screen_test.dart test/auth_repository_test.dart`
Expected: PASS. Commit: `git commit -m "fix(auth): restore unified login screen matching Image 2 design"`.

---

### Task 4: Restore Workspace Selection Portal (`بوابة مساحات العمل والأنظمة` — Exact Match to Image 1) & AppAuthGate Routing

**Files:**
- Keep/Modify: `pharma_employee_app/lib/presentation/screens/workspace/workspace_selection_screen.dart`
- Keep/Modify: `pharma_employee_app/lib/presentation/providers/outstock/outstock_workspace_provider.dart`
- Modify: `pharma_employee_app/lib/main.dart` (`AppAuthGate`)
- Modify: `pharma_employee_app/lib/presentation/widgets/navigation/enterprise_drawer.dart` (add `تبديل مساحة العمل / النظام` button when `canSwitchWorkspace && hasMultipleWorkspaces`)
- Test: `pharma_employee_app/test/workspace_routing_test.dart`

**Interfaces:**
- `OutstockWorkspaceNotifier._resolveWorkspacesForUser(UserModel user)` produces:
  - `'hr_portal'`: `بوابتي الشخصية (HR Portal)` (`الخدمات الذاتية`) — for all human employees (`!user.isDirectBranchTerminal`)
  - `'procurement_hub'`: `إدارة المشتريات (Procurement Hub)` (`مدير مشتريات (مركزي 🌐)`) — when `user.isProcurementManager`
  - `'pharmacy_hub'`: `بوابة الصيدلية (OutStock)` — when `user.isPharmacyOutstockAuthorized`
  - `'cosmetics_hub'`: when `user.isCosmeticsOfficer`
- `AppAuthGate` routes:
  1. `user.isDirectBranchTerminal` -> `PharmacyOrdersHubScreen` directly
  2. `workspaceState.hasMultipleWorkspaces && !workspaceState.hasUserExplicitlyChosenWorkspace` -> `WorkspaceSelectionScreen`
  3. `activeWsId == 'procurement_hub' || 'cosmetics_hub'` -> `ProcurementManagerHubScreen`
  4. `activeWsId == 'pharmacy_hub'` -> `PharmacyOrdersHubScreen`
  5. Otherwise -> `DashboardScreen(user: user)`

- [ ] **Step 1: Write widget & routing tests for `WorkspaceSelectionScreen` and `AppAuthGate`**

Verify:
- Multi-role employee (HR + Procurement Manager, like Image 1) lands on `WorkspaceSelectionScreen` showing `Unified Access Hub · المستخدم الموحد`, welcome banner `مرحباً بك يا ...`, `بوابتي الشخصية (HR Portal)` teal card, `إدارة المشتريات (Procurement Hub)` crimson card, and bottom `تسجيل الخروج من الحساب والمنظومة 🚪` button.
- Clicking `إدارة المشتريات` routes to `ProcurementManagerHubScreen`; clicking `بوابتي الشخصية` routes to `DashboardScreen`.
- Regular single-workspace employee lands directly on `DashboardScreen` without an extra click.
- Direct branch terminal (`اختبار`) lands directly on `PharmacyOrdersHubScreen` with zero HR access.

- [ ] **Step 2: Wire `OutstockWorkspaceNotifier.restoreSavedWorkspace()` cleanly + Fail-Closed reactive updates**

Ensure when `mobile_permissions:updated` or `authProvider` updates `user.unifiedAccess`, `OutstockWorkspaceNotifier.build()` recalculates `availableWorkspaces` reactively; if the user's currently active workspace is revoked by Admin, automatically reset `currentWorkspace` and redirect to `WorkspaceSelectionScreen` or `DashboardScreen`.

- [ ] **Step 3: Add `تبديل مساحة العمل` entry inside `EnterpriseDrawer` and keep it in `PharmacyNavigationDrawer` & `ProcurementNavigationDrawer`**

So users with multi-system permissions can switch seamlessly between HR Portal, Pharmacy OutStock, and Procurement Hub without logging out.

- [ ] **Step 4: Run tests and commit**

Run: `cd pharma_employee_app; flutter test --no-pub test/workspace_routing_test.dart test/branch_ip_and_workspace_governance_test.dart`
Expected: PASS. Commit: `git commit -m "feat(workspace): restore Unified Access Hub workspace selection and reactive routing"`.

---

### Task 5: Restore Complete OutStock Pharmacy & Procurement UIs (Exact Match to Images 3 & 5)

**Files:**
- Delete legacy stub: `pharma_employee_app/lib/presentation/screens/outstock/outstock_pharmacy_screen.dart` and `pharma_employee_app/lib/data/repositories/outstock_repository.dart` (replaced by `lib/data/repositories/outstock/outstock_repository.dart`)
- Verify/Modify:
  - `pharma_employee_app/lib/presentation/screens/outstock/pharmacy/pharmacy_orders_hub_screen.dart`
  - `pharma_employee_app/lib/presentation/widgets/navigation/pharmacy_navigation_drawer.dart`
  - All 7 section files under `lib/presentation/screens/outstock/pharmacy/sections/`
  - `new_customer_order_sheet.dart`, `new_branch_stock_order_sheet.dart`, `order_delivery_settlement_sheet.dart`, `branch_whatsapp_screen.dart`
  - All 7 files under `lib/presentation/screens/outstock/procurement/` + `procurement_navigation_drawer.dart`
- Test: `pharma_employee_app/test/pharmacy_hub_parity_test.dart`

- [ ] **Step 1: Write widget tests verifying Image 3 (Drawer) & Image 5 (Main Screen) parity**

Assert presence of:
- Header `طلبات عملاء الصيدلية 📦` + `+ طلب جديد` button + refresh + drawer button.
- 3 summary stat cards (`بانتظار الرد`, `جاهز للتسليم`, `قيد التجهيز`).
- Search input `بحث برقم الهاتف، اسم العميل، الصنف، أو رقم الطلب...`.
- Sub-tabs `طلبات العملاء الجارية 📦` and `الطلبات المسلمة 🛍️`.
- Filter chips (`الكل`, `بانتظار المشتريات ⏳`, `تم الرد والتوفر ✅`, `قيد التجهيز`).
- Order cards with `واتساب العميل`, `تعديل الطلب`, `فاتورة PDF`, `طباعة وقص`, and overflow menu `...`.
- All 9 Drawer items matching Image 3:
  1. `طلبات العملاء`
  2. `طلبات الفرع (نواقص ومخزون)`
  3. `طلبات محولة من وإلى`
  4. `مرتجعات طلبات العملاء`
  5. `متابعة طلبات المشتريات`
  6. `البحث عن الأصناف والبدائل 🔍💊`
  7. `الاستعلام وتصحيح الأصناف`
  8. `أصناف أعيد توافرها`
  9. `بوابة واتساب الفرع`

- [ ] **Step 2: Remove the conflicting minimal stub files and update any remaining imports**

Remove `lib/presentation/screens/outstock/outstock_pharmacy_screen.dart` and `lib/data/repositories/outstock_repository.dart` + obsolete `test/outstock_pharmacy_login_test.dart` (replacing it with unified tests), and ensure `DashboardScreen` drawer `'outstock'` entry routes through `OutstockWorkspaceNotifier` / `PharmacyOrdersHubScreen` / `ProcurementManagerHubScreen`.

- [ ] **Step 3: Audit `PharmacyOrdersHubScreen` & all 7 sections for `320dp @ 1.3x` RTL overflow & `Cairo` font**

Apply `Flexible`/`Expanded`/`FittedBox` where needed on chip rows and order action buttons (`واتساب العميل`, `تعديل الطلب`, `فاتورة PDF`, `طباعة وقص`) so zero `RenderFlex overflow` occurs on compact phones.

- [ ] **Step 4: Run all OutStock + Pharmacy + Procurement tests and commit**

Run:
```powershell
cd pharma_employee_app; flutter test --no-pub test/outstock_test.dart test/outstock_enhancements_comprehensive_test.dart test/outstock_pricing_and_branch_governance_test.dart test/pharmacy_hub_parity_test.dart test/responsive_no_overflow_test.dart
```
Expected: All PASS. Commit: `git commit -m "feat(outstock): restore full Pharmacy & Procurement Hubs matching Images 3 & 5"`.

---

### Task 6: Overhaul Intro Video Splash — Full Playback, Zero Loading Bar, Motion Dots & Seamless Entry

**Files:**
- Modify: `pharma_employee_app/lib/presentation/widgets/video_splash_screen.dart`
- Modify: `pharma_employee_app/lib/main.dart` (`AppAuthGate`)
- Modify: `pharma_employee_app/android/app/src/main/res/drawable/launch_background.xml` & `drawable-v21/launch_background.xml` & `values/styles.xml` & `values-night/styles.xml`
- Create/Update: `pharma_employee_app/test/video_splash_screen_test.dart`

**Interfaces:**
- Remove `progress` (`double`), `statusLabel` (`String`), white bottom card, `LinearProgressIndicator`, `%` pill, `CircularProgressIndicator`, and bottom 190px white gradient from `VideoSplashScreen`.
- New `VideoSplashScreen` signature:
  ```dart
  class VideoSplashScreen extends StatefulWidget {
    final bool isBootReady;
    final VoidCallback onCompletedOrSkipped;
    final Duration maxInitTimeout;
    final Duration? maxFallbackDuration; // used only if video fails/unavailable or in widget tests
  ```
- Playback Completion Contract:
  1. Video initializes (`assets/videos/splash_intro.mp4`), plays from `0ms` to `duration` **without** any premature 3500ms timer cutting it off!
  2. When `_controller!.value.position >= _controller!.value.duration - 50ms` (or `!isPlaying && position >= duration - 120ms`): `_videoFinished = true`.
  3. Only when **BOTH** `_videoFinished == true` (or `_videoFailed == true` after fallback duration) **AND** `widget.isBootReady == true` does `onCompletedOrSkipped()` fire — entering the app directly (`AnimatedSwitcher` 350ms fade transition in `AppAuthGate`, no abrupt jump!).
  4. Watchdog safety ceiling (`videoDuration + 2500ms`, or `6000ms` if init times out) prevents infinite hang on broken Android video decoders.
- Motion Dots Widget (`_SplashMotionDots`):
  - 4 sleek horizontal pill/circle dots at the bottom (`SafeArea`, `bottom: 36`) using staggered `AnimationController` (1200ms loop) with smooth sinusoidal wave (`scale` 0.75 -> 1.25, `translateY` 0 -> -6dp, `opacity` 0.45 -> 1.0) in brand palette (`#0D9488`, `#10B981`, `#0284C7`, `#0F766E`) — **zero text, zero progress bar, zero white card**.

- [ ] **Step 1: Write widget tests pinning the new Video Splash contract**

Test:
1. Renders zero `LinearProgressIndicator`, zero `CircularProgressIndicator`, zero `%` text, and zero `تم التجهيز بنجاح` card.
2. Renders `_SplashMotionDots` (`Key('splash_motion_dots')`).
3. Does NOT call `onCompletedOrSkipped` before video finishes even if `isBootReady == true`; calls `onCompletedOrSkipped` immediately once both video finishes (or fallback elapses) and `isBootReady == true`.

- [ ] **Step 2: Run test to verify it fails against current loading-bar `VideoSplashScreen`**

Run: `cd pharma_employee_app; flutter test --no-pub test/video_splash_screen_test.dart`
Expected: FAIL (finds `LinearProgressIndicator`, `%` text, etc.).

- [ ] **Step 3: Rewrite `VideoSplashScreen` and update `AppAuthGate` in `lib/main.dart`**

Also update `launch_background.xml` (`drawable` and `drawable-v21`) to show a clean branded surface (`#06121A` dark or `#F8FAFC` light matching video opening frame) with centered `@drawable/splash_brand_logo` so there is zero white-flash jarring transition before frame 1 of the video renders!
Wrap `AppAuthGate`'s active screen return in `AnimatedSwitcher(duration: Duration(milliseconds: 350))` for a cinematic fade out of the splash video straight into `LoginScreen` / `WorkspaceSelectionScreen` / `DashboardScreen` / `PharmacyOrdersHubScreen`.

- [ ] **Step 4: Run test and commit**

Run: `cd pharma_employee_app; flutter test --no-pub test/video_splash_screen_test.dart test/startup_resilience_test.dart`
Expected: PASS. Commit: `git commit -m "feat(splash): play full intro video directly into app with staggered motion dots"`.

---

### Task 7: Unify App Icon Across 100% of Android OS & Flutter UI

**Files:**
- Create: `pharma_employee_app/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`
- Create: `pharma_employee_app/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml`
- Create: `pharma_employee_app/android/app/src/main/res/values/ic_launcher_background.xml` (`#FFFFFF` clean white surface)
- Create: `pharma_employee_app/android/app/src/main/res/drawable-xxxhdpi/ic_launcher_foreground.png` (and `mdpi`..`xxhdpi` generated from `assets/images/app_logo.png` centered inside 66% Android Adaptive Icon safe zone `108dp` canvas = `432x432px` with logo scaled to `~284x284px`)
- Create: `pharma_employee_app/android/app/src/main/res/drawable/ic_launcher_monochrome.xml` (for Android 13+ themed icons)
- Create: `pharma_employee_app/android/app/src/main/res/drawable/ic_stat_pharma.xml` (24x24dp white-alpha vector silhouette of the `P` emblem for status-bar notifications!)
- Modify: `pharma_employee_app/android/app/src/main/AndroidManifest.xml` (`android:icon="@mipmap/ic_launcher"`, `android:roundIcon="@mipmap/ic_launcher_round"`, notification meta-data)
- Modify: `pharma_employee_app/android/app/src/main/kotlin/.../ApkUpdateDownloadService.kt` (`setSmallIcon(R.drawable.ic_stat_pharma)`)
- Modify: `pharma_employee_app/lib/core/services/app_notification_service.dart` (`@drawable/ic_stat_pharma`)
- Create: `pharma_employee_app/lib/presentation/widgets/pharma_brand_mark.dart`
- Modify: `enterprise_drawer.dart`, `pharmacy_navigation_drawer.dart`, `procurement_navigation_drawer.dart`, `device_provisioning_screen.dart`, `dashboard_screen.dart`, `login_screen.dart`, `biometric_kiosk_screen.dart`, `salary_ledger_screen.dart`, `video_splash_screen.dart`, `app_settings_screen.dart`, `theme_provider.dart`

- [ ] **Step 1: Generate Adaptive Icon foreground/legacy bitmaps cleanly from `assets/images/app_logo.png`**

Write and execute a small verification script (using Python Pillow or .NET `System.Drawing` in PowerShell) that produces crisp high-DPI `ic_launcher_foreground.png` (with proper 66% safe-zone inset so no text/ring is clipped) and matching `ic_launcher.png` / `ic_launcher_round.png` across `mdpi` (48/108), `hdpi` (72/162), `xhdpi` (96/216), `xxhdpi` (144/324), `xxxhdpi` (192/432).

- [ ] **Step 2: Author `mipmap-anydpi-v26/ic_launcher.xml`, `ic_launcher_round.xml`, `ic_stat_pharma.xml`, and wire `AndroidManifest.xml`, `ApkUpdateDownloadService.kt`, and `AppNotificationService`**

Verify with `aapt2` / Gradle `:app:processReleaseResources` that all Android XML resources compile with zero warnings/errors.

- [ ] **Step 3: Create `PharmaBrandMark` Flutter widget and replace fragmented brand icons across all screens & drawers**

Unify logo rendering via `PharmaBrandMark(size: ..., circular: ..., showBorder: ...)` backed by `assets/images/app_logo.png` (with `cacheWidth`/`cacheHeight` for GPU memory efficiency!) across:
- `LoginScreen`
- `DeviceProvisioningScreen`
- `DashboardScreen` AppBar & `EnterpriseDrawer`
- `PharmacyNavigationDrawer` (replace `'🏥'` emoji with `PharmaBrandMark` + OutStock badge!)
- `ProcurementNavigationDrawer` (replace emoji with `PharmaBrandMark` + Procurement badge!)
- `BiometricKioskScreen`, `SalaryLedgerScreen`, `VideoSplashScreen` fallback, `AppSettingsScreen`!

- [ ] **Step 4: Write widget test verifying `PharmaBrandMark` renders consistently and commit**

Run: `cd pharma_employee_app; flutter test --no-pub test/pharma_brand_mark_test.dart`
Commit: `git commit -m "feat(branding): unify Android adaptive launcher icon, notification vector, and Flutter PharmaBrandMark"`.

---

### Task 8: Deep Performance, Anti-Freeze & Reliability Engineering Overhaul

**Files:**
- Modify: `pharma_employee_app/lib/core/services/face_embedding_service.dart` (Isolate-backed image decoding, alignment, preprocessing & ONNX session inference + retryable init)
- Modify: `pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart` (Extract 1-Hz clock into `ValueNotifier<DateTime>` + `ValueListenableBuilder`, stop rebuilding 2,581-line screen every second!)
- Modify: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart` (Keep `_elapsedNotifier` + add 400ms socket reload debounce `Timer` + add `RepaintBoundary` & `memCacheWidth` on avatars)
- Modify: `pharma_employee_app/lib/core/services/security_service.dart` (Combine `35305fc`'s AES-256 encrypted Hive `resilient_secure_vault` with `v1.2.82`'s `SecurityTimeoutScope` and 1200ms Keystore timeouts — zero plaintext `SharedPreferences`, zero Keystore hangs!)
- Modify: `pharma_employee_app/lib/presentation/providers/auth_provider.dart` (Fix hardcoded `'00'` / `'123'` in `loginWithBiometrics()` to use stored user credentials/refresh flow; prevent wrong-user biometric login)
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart` & `server/hr-backend.js` (Add targeted `POST /api/employees/:id/photo` and rely on `POST /api/faces` server-side sync instead of downloading & re-uploading the full `pharmacy-tracker-data` `employees` array from mobile!)
- Modify: `pharma_employee_app/lib/presentation/screens/outstock/pharmacy/pharmacy_orders_hub_screen.dart` & `lib/presentation/screens/ledger/attendance_history_screen.dart` (Ensure `ListView.builder` / `SliverList.builder` + `RepaintBoundary` on cards so 100+ orders/attendance rows scroll at locked 60/120fps)

**Interfaces:**
- `FaceEmbeddingService.processAndExtractInIsolate(...)` runs `img.decodeImage` + `bakeOrientation` + `alignOrCropFace` + `preprocessFaceImageToBgrPlanar` inside `Isolate.run` / `compute`, leaving the UI thread 100% responsive during camera capture.
- `SecurityService.write` / `readWithTimeout` stores fallback secrets exclusively inside AES-256 encrypted Hive box (`resilient_secure_vault`) with `SecurityTimeoutScope` cancellation safety.

- [ ] **Step 1: Write unit & widget tests for `SecurityService` encrypted fallback + timeout, `BiometricKioskScreen` zero-root-rebuild clock, and `AuthNotifier.loginWithBiometrics` non-hardcoded code**

Run tests -> expect FAIL before fixes.

- [ ] **Step 2: Implement `SecurityService` (AES-256 encrypted Hive + `SecurityTimeoutScope`) and `AuthNotifier.loginWithBiometrics` fix**

Verify `startup_resilience_test.dart` & `resilient_vault_test.dart` both PASS.

- [ ] **Step 3: Move `FaceEmbeddingService` heavy image processing to `Isolate.run` / `compute` and remove sticky `_isInitFailed` lock**

Verify `face_alignment_and_embedding_test.dart` & `face_embedding_service_test.dart` PASS.

- [ ] **Step 4: Isolate `BiometricKioskScreen` 1-Hz clock via `ValueNotifier<DateTime>`, debounce `DashboardScreen` socket reloads (400ms), and replace full-array `/settings/slice` writes in `EmployeeRepository` with targeted backend sync**

Verify `node --check server/hr-backend.js` and `kiosk_*` + `dashboard` tests PASS.

- [ ] **Step 5: Run full `flutter analyze` and complete `flutter test` suite**

Run:
```powershell
cd pharma_employee_app; flutter analyze --no-pub; flutter test --no-pub --no-test-assets
```
Expected: 0 analyzer errors, 100% of unit & widget tests passing across ALL test files!

---

### Task 9: Real-Device / Emulator Verification (`android-cli` & `android-device-hub`) & Release Build

**Files:**
- Verify release APK & split-per-ABI APKs (`pharma_employee_app/build/app/outputs/flutter-apk/`)
- Verify on Android Emulator / Physical USB device via `android-cli` (`android run`, `android screen capture`, `android layout`)

- [ ] **Step 1: Build release split APKs & universal APK (`v1.2.85+67`)**

Run:
```powershell
cd pharma_employee_app
flutter build apk --release --split-per-abi --no-pub
flutter build apk --release --no-pub
```
Expected: All APKs built cleanly with R8/ProGuard enabled (`isMinifyEnabled = true`, `isShrinkResources = true`).

- [ ] **Step 2: Verify live flows via `android-cli` / `adb`**

1. Cold launch -> inspect `VideoSplashScreen` (full video plays with animated motion dots, zero loading bar, transitions directly).
2. Unified Login -> verify exact Image 2 layout and sign in as a multi-workspace employee -> lands on `WorkspaceSelectionScreen` (Image 1).
3. Switch to OutStock Pharmacy Hub -> verify Drawer (Image 3) & Orders Hub (Image 5) with `android screen capture` + `android layout`.
4. Test Launcher icon & notification icon on home screen & status bar (verify no clipping & no white square).
5. Verify HR Portal scroll smoothness, Biometric Kiosk clock & camera responsiveness (zero UI freeze).

- [ ] **Step 3: Update `GEMINI.md` changelog, update `graphify`, and prepare branch integration (`finishing-a-development-branch`)**

Run `graphify update .` (per workspace rule) and present branch integration options to the user.

---

## Genius Engineering Proposals to Elevate the Android App to World-Class Production Quality

1. **Cold-Start Native Splash-to-Video Seamless Handshake (Zero Black/White Flash):** Pre-extract the exact first frame of `splash_intro.mp4` as a lightweight `webp` inside Android `launch_background.xml` (`centerCrop`), and decode the video asynchronously on a single shared `VideoPlayerController` pre-warmed in `initState` — making cold launch look like a native Tier-1 banking/super-app transition.
2. **Pre-Warming Isolate Worker Pool for AI Biometrics (`FaceAIWorker`):** Keep a lightweight long-lived background `Isolate` spawned lazily when entering `BiometricKioskScreen` or `ElectronicBiometricsScreen` with `w600k_mbf.onnx` loaded once inside it — cutting consecutive kiosk employee scans from ~1,200ms down to < 180ms with 0 dropped UI frames.
3. **Delta Snapshot Caching + ETag / `x-permissions-hash` Conditional Fetch (`304 Not Modified`):** Instead of re-downloading and parsing the full employee snapshot on every pull-to-refresh or socket ping, send `If-None-Match` / `x-snapshot-hash` so unchanged refreshes return `304` in < 15ms and save 90% mobile data & battery.
4. **Unified Design Tokens (`PharmaDesignTokens`):** Centralize spacing (`4/8/12/16/20/24`), radii (`10/14/20/24`), shadows, and semantic status colors (`pending` amber, `ready` emerald, `in_progress` indigo, `unavailable` rose) across both HR Portal and OutStock Pharmacy/Procurement so both portals feel unmistakably like one cohesive enterprise product.
5. **Offline Outbox Conflict Resolver & Telemetry Banner:** Add a non-intrusive mini status chip in both HR and OutStock headers showing pending offline items (`معلق للمزامنة: N`) with tap-to-inspect retry/discard controls, plus structured local crash breadcrumbs (last 30 route/API events in Hive) attachable to support diagnostics.
6. **Automated CI Quality Gate for Android:** Add a GitHub Actions / local pre-release verification script running `flutter analyze`, `flutter test --no-pub --no-test-assets`, `flutter build apk --release`, and a static check ensuring `WorkspaceSelectionScreen`, `PharmacyOrdersHubScreen`, `LoginScreen`, and `VideoSplashScreen` widget contract tests can never silently regress on branch switches.
