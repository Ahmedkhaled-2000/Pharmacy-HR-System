# Smart Biometric Kiosk, Face AI & Performance Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Overhaul the Flutter Employee Mobile App (`pharma_employee_app`) with interactive voice/text liveness detection (blink detection & 3D micro-movement), forced camera on all kiosk punches, web-parity photo approval fallback, strict branch locking, 10x instant cold-start acceleration, screen brightness flash ring, persistent ongoing shift chronometer notification, and fix the biometric reset approval bug.

**Architecture:** Layered Flutter architecture using Riverpod for state management, Dio for network synchronization with offline-first local cache (Hive & FlutterSecureStorage), ONNX Runtime with ArcFace 512D and adaptive Gamma/CLAHE enhancement for biometrics, Google ML Kit for real-time face landmark classification and blink detection, and Android Native Chronometer Notification via `flutter_local_notifications`.

**Tech Stack:** Flutter 3.13+, Dart 3.13+, Riverpod, ONNX Runtime (`w600k_mbf.onnx`), Google ML Kit Face Detection, `flutter_local_notifications`, `screen_brightness`, `cached_network_image`, `dio`, `flutter_secure_storage`.

**Spec:** [smart-kiosk-and-face-ai-master-plan.md](file:///C:/Users/Ahmed%20Khaled/.gemini/antigravity/brain/21e62db4-b17e-46a2-87bf-fc46ebde07f3/smart-kiosk-and-face-ai-master-plan.md)

## Global Constraints
- Target match percentage threshold for face recognition is strictly 70.0% (`similarity >= 0.70`).
- Pure light theme 100% adherence and RTL Arabic layout.
- Android ongoing notification MUST use `usesChronometer: true` and `ongoing: true` for zero battery consumption.
- Screen brightness must be restored to the user's previous system setting upon exiting the scanner modal.
- Never block the UI thread during cold-start: use local storage cache first (`stale-while-revalidate`).

## Review Focus
- Employee whose biometric reset was approved by admin must immediately show "بصمة الوجه غير مسجلة" or "طلب إعادة تعيين معتمد" and not "البصمة معتمدة ونشطة".
- Extreme dark lighting condition where front camera has no hardware flash must illuminate the face via 100% screen brightness and glowing studio ring.
- Kiosk punch with valid PIN must NEVER record punch directly without opening face camera modal.
- Single-branch employees must not have access to switch branches on the kiosk.
- Persistent chronometer notification must automatically appear on shift start and clear on shift end.

---

### Task 1: Fix Biometric Reset Approval Bug & Synchronize Face State

**Files:**
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/governance/electronic_biometrics_screen.dart`
- Test: `pharma_employee_app/test/biometric_reset_state_test.dart`

**Interfaces:**
- Consumes: `EmployeeDataSnapshot`, `UserModel`, `/settings`, `/faces`
- Produces: `hasFaceDescriptor` correctly reflecting `biometricFaceResetAt` vs `face_registered_at`, preventing resurrection of deleted face descriptors from `allFaces` map.

- [ ] **Step 1: Write the failing test for biometric reset state**

```dart
// test/biometric_reset_state_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  test('Employee with biometricFaceResetAt newer than approvedAt must have hasFaceDescriptor == false', () {
    final empJson = {
      'id': 'emp_1',
      'code': '00',
      'name': 'Ahmed Khaled',
      'biometricFaceResetAt': '2026-10-31T01:00:00Z',
      'biometricFaceApprovedAt': '2026-10-20T00:00:00Z',
      'has_face_descriptor': false,
    };
    final allFaces = {'emp_1': '[0.1, 0.2, 0.3]', '00': '[0.1, 0.2, 0.3]'};
    final snapshot = EmployeeRepository.parseSnapshotForTest(empJson: empJson, allFaces: allFaces);
    expect(snapshot.hasFaceDescriptor, isFalse);
    expect(snapshot.faceDescriptor, isNull);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/biometric_reset_state_test.dart`
Expected: FAIL

- [ ] **Step 3: Implement reset timestamp check in `EmployeeRepository` & `ElectronicBiometricsScreen`**

In `employee_repository.dart`:
Compare `biometricFaceResetAt` (or `biometricResetAt`) with `biometricFaceApprovedAt` (or `biometricApprovedAt` / `face_registered_at`). If `resetAt != null` and is newer than any approval date (or no approval date exists):
- Force `hasFaceDescriptor = false` and `faceDescriptor = null`.
- Clean out stale descriptors from `allFaces` for both `empId` and `empCode`.
In `electronic_biometrics_screen.dart`:
Display a dedicated approved-reset badge: "🔄 تمت الموافقة على إعادة تعيين بصمتك - يرجى تسجيل بصمتك الجديدة الآن".

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/biometric_reset_state_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/data/repositories/employee_repository.dart pharma_employee_app/lib/presentation/screens/governance/electronic_biometrics_screen.dart test/biometric_reset_state_test.dart
git commit -m "fix(biometrics): resolve biometric reset approval state and clear stale descriptors"
```

---

### Task 2: High-Speed Instant Cold-Start & Cache-First Architecture

**Files:**
- Modify: `pharma_employee_app/lib/data/repositories/auth_repository.dart`
- Modify: `pharma_employee_app/lib/presentation/providers/auth_provider.dart`
- Modify: `pharma_employee_app/lib/presentation/providers/employee_data_provider.dart`
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Test: `pharma_employee_app/test/instant_cold_start_test.dart`

**Interfaces:**
- Consumes: `FlutterSecureStorage`
- Produces: Instant user restore `< 50ms` from cached credentials & snapshot, background stale-while-revalidate sync, eliminating duplicate network calls.

- [ ] **Step 1: Write the failing test for cache-first session restore**

```dart
// test/instant_cold_start_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/data/repositories/auth_repository.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';

void main() {
  test('tryRestoreSessionFast returns cached user synchronously without waiting for network', () async {
    final mockStorage = MockStorage({'cached_user_profile': '{"id":"1","code":"00","name":"Ahmed"}'});
    final repo = AuthRepository(storage: mockStorage);
    final user = await repo.tryRestoreSessionFast();
    expect(user, isNotNull);
    expect(user!.code, equals('00'));
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/instant_cold_start_test.dart`
Expected: FAIL with `tryRestoreSessionFast` undefined.

- [ ] **Step 3: Implement fast session restore and background sync**

In `auth_repository.dart`:
- Save serialized `UserModel` to `cached_user_profile` in `FlutterSecureStorage` upon successful login.
- Implement `tryRestoreSessionFast()` to read and return cached `UserModel` immediately.
In `auth_provider.dart` & `employee_data_provider.dart`:
- Set `isCheckingSession = false` immediately upon loading cached user.
- Eliminate duplicate calls to `fetchEmployeeData` in `login()`.
- Use `compute(jsonDecode, ...)` for processing large JSON strings in `EmployeeRepository`.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/instant_cold_start_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/data/repositories/auth_repository.dart pharma_employee_app/lib/presentation/providers/auth_provider.dart pharma_employee_app/lib/presentation/providers/employee_data_provider.dart pharma_employee_app/lib/data/repositories/employee_repository.dart test/instant_cold_start_test.dart
git commit -m "perf(core): 10x instant cold-start with local cache and background sync"
```

---

### Task 3: Persistent Ongoing Shift Notification with Live Chronometer

**Files:**
- Modify: `pharma_employee_app/lib/core/services/app_notification_service.dart`
- Modify: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- Modify: `pharma_employee_app/lib/presentation/providers/employee_data_provider.dart`
- Test: `pharma_employee_app/test/ongoing_shift_notification_test.dart`

**Interfaces:**
- Consumes: `AppNotificationService`, `FlutterLocalNotificationsPlugin`, `EmployeeDataSnapshot.isShiftActive`
- Produces: `showOngoingShiftNotification`, `cancelOngoingShiftNotification`

- [ ] **Step 1: Write test for ongoing notification parameters**

```dart
// test/ongoing_shift_notification_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/app_notification_service.dart';

void main() {
  test('Ongoing shift notification configuration uses chronometer and ongoing flags', () {
    final details = AppNotificationService.getOngoingShiftNotificationDetails();
    expect(details.ongoing, isTrue);
    expect(details.autoCancel, isFalse);
    expect(details.usesChronometer, isTrue);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/ongoing_shift_notification_test.dart`
Expected: FAIL

- [ ] **Step 3: Implement ongoing shift chronometer notification**

In `app_notification_service.dart`:
- Implement `showOngoingShiftNotification({required String branchName, required DateTime startTime, required bool isOnBreak})` with `usesChronometer: true`, `when: startTime.millisecondsSinceEpoch`, `ongoing: true`, `autoCancel: false`, `priority: Priority.high`.
- Implement `cancelOngoingShiftNotification()`.
In `dashboard_screen.dart`:
- Listen to `employeeDataProvider`: if `snapshot.isShiftActive == true`, trigger `showOngoingShiftNotification`; if `false`, call `cancelOngoingShiftNotification`.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/ongoing_shift_notification_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/core/services/app_notification_service.dart pharma_employee_app/lib/presentation/screens/dashboard_screen.dart pharma_employee_app/lib/presentation/providers/employee_data_provider.dart test/ongoing_shift_notification_test.dart
git commit -m "feat(notifications): add persistent ongoing shift notification with live chronometer"
```

---

### Task 4: Interactive Voice & Text Liveness Engine (Blink & 3D Pose)

**Files:**
- Modify: `pharma_employee_app/lib/presentation/widgets/biometrics/face_camera_scanner_modal.dart`
- Modify: `pharma_employee_app/lib/core/services/face_embedding_service.dart`
- Test: `pharma_employee_app/test/face_liveness_test.dart`

**Interfaces:**
- Consumes: `GoogleMlKitFaceDetection`, `FaceEmbeddingService`
- Produces: Interactive liveness detection state machine with text & audio guidance for eye blink.

- [ ] **Step 1: Write test for eye blink detection state machine**

```dart
// test/face_liveness_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/face_embedding_service.dart';

void main() {
  test('BlinkTracker detects transition from open to closed to open', () {
    final tracker = BlinkTracker();
    expect(tracker.isBlinkVerified, isFalse);
    tracker.feedEyeOpen(0.8);
    tracker.feedEyeOpen(0.1); // Eyes closed
    tracker.feedEyeOpen(0.85); // Eyes reopened
    expect(tracker.isBlinkVerified, isTrue);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/face_liveness_test.dart`
Expected: FAIL

- [ ] **Step 3: Implement `BlinkTracker` and Interactive UI/Voice Guidance**

In `face_embedding_service.dart`:
- Implement `BlinkTracker` class to track `open -> closed (<0.20) -> open (>0.60)`.
In `face_camera_scanner_modal.dart`:
- Add animated blinking eye widget in the HUD.
- Add audio chime and prominent text instruction:
  - Phase 1: `"يرجى توجيه وجهك داخل الإطار"`
  - Phase 2: `"👁️ يرجى الرمش بعينيك الآن للتحقق من الحيوية"`
  - Phase 3: `"✅ تم التحقق من الحيوية! جارٍ المطابقة..."`
- Run ArcFace 512D inference only after liveness is confirmed.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/face_liveness_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/presentation/widgets/biometrics/face_camera_scanner_modal.dart pharma_employee_app/lib/core/services/face_embedding_service.dart test/face_liveness_test.dart
git commit -m "feat(ai): interactive text and voice liveness detection with blink verification"
```

---

### Task 5: Screen Brightness Boost & Luminous Studio Ring Light

**Files:**
- Modify: `pharma_employee_app/pubspec.yaml`
- Modify: `pharma_employee_app/lib/presentation/widgets/biometrics/face_camera_scanner_modal.dart`
- Modify: `pharma_employee_app/lib/core/services/face_embedding_service.dart`
- Test: `pharma_employee_app/test/screen_brightness_and_gamma_test.dart`

**Interfaces:**
- Consumes: `screen_brightness` plugin, `FaceEmbeddingService`
- Produces: 100% screen brightness hardware boost + glowing white studio ring overlay + adaptive gamma low-light enhancement.

- [ ] **Step 1: Write test for adaptive gamma low-light enhancer**

```dart
// test/screen_brightness_and_gamma_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/core/services/face_embedding_service.dart';

void main() {
  test('calculateGammaCorrection applies aggressive boost for very dark images', () {
    expect(FaceEmbeddingService.calculateGammaCorrection(30), closeTo(0.42, 0.05));
    expect(FaceEmbeddingService.calculateGammaCorrection(70), closeTo(0.55, 0.05));
    expect(FaceEmbeddingService.calculateGammaCorrection(150), equals(1.0));
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/screen_brightness_and_gamma_test.dart`
Expected: FAIL

- [ ] **Step 3: Add `screen_brightness` and implement torch boost & ring light**

In `pubspec.yaml`:
- Add `screen_brightness: ^2.1.0`.
In `face_camera_scanner_modal.dart`:
- On `_toggleTorch`:
  - Call `ScreenBrightness().setScreenBrightness(1.0)`.
  - Toggle `_isTorchOn` to display a high-intensity luminous white ring light border (`#FFFBEB` with blur 24) around the oval scanner cutout.
  - In `dispose()`, restore previous brightness with `ScreenBrightness().resetScreenBrightness()`.
In `face_embedding_service.dart`:
- Implement `calculateGammaCorrection` and image luminance enhancement.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/screen_brightness_and_gamma_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/pubspec.yaml pharma_employee_app/lib/presentation/widgets/biometrics/face_camera_scanner_modal.dart pharma_employee_app/lib/core/services/face_embedding_service.dart test/screen_brightness_and_gamma_test.dart
git commit -m "feat(camera): add 100% screen brightness boost, studio ring light and adaptive gamma"
```

---

### Task 6: Strict Branch Locking in Biometric Kiosk

**Files:**
- Modify: `pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`
- Test: `pharma_employee_app/test/kiosk_branch_lock_test.dart`

**Interfaces:**
- Consumes: `UserModel`, `BranchModel`
- Produces: Locked non-changeable branch badge for single-branch employees, dropdown selection for multi-branch employees/admins.

- [ ] **Step 1: Write test for branch lock condition**

```dart
// test/kiosk_branch_lock_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/presentation/screens/kiosk/biometric_kiosk_screen.dart';
import 'package:pharma_employee_app/data/models/user_model.dart';
import 'package:pharma_employee_app/data/models/branch_model.dart';

void main() {
  test('Single branch user cannot switch branch in kiosk', () {
    final singleUser = UserModel(id: '1', code: '00', name: 'User 1', branchId: 'b1', branches: [BranchModel(id: 'b1', name: 'Main Branch')]);
    expect(BiometricKioskScreen.canUserSwitchBranch(singleUser), isFalse);

    final multiUser = UserModel(id: '2', code: '01', name: 'User 2', branchId: 'b1', branches: [BranchModel(id: 'b1', name: 'Branch 1'), BranchModel(id: 'b2', name: 'Branch 2')]);
    expect(BiometricKioskScreen.canUserSwitchBranch(multiUser), isTrue);
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/kiosk_branch_lock_test.dart`
Expected: FAIL

- [ ] **Step 3: Implement branch locking logic in `BiometricKioskScreen`**

In `biometric_kiosk_screen.dart`:
- Implement `static bool canUserSwitchBranch(UserModel? user)`.
- If `!canUserSwitchBranch(user)`:
  - Render a locked branch card with a lock icon: `🔒 الفرع المعتمد: [اسم الفرع]`.
  - Prevent branch dropdown selection.
- If `canUserSwitchBranch(user)`:
  - Render dropdown with `user.branches` only.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/kiosk_branch_lock_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart test/kiosk_branch_lock_test.dart
git commit -m "feat(kiosk): enforce strict branch locking for single-branch employees"
```

---

### Task 7: Forced Face Camera on Punch & Photo Approval Fallback

**Files:**
- Modify: `pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart`
- Modify: `pharma_employee_app/lib/data/repositories/employee_repository.dart`
- Test: `pharma_employee_app/test/kiosk_face_punch_and_photo_test.dart`

**Interfaces:**
- Consumes: `FaceCameraScannerModal`, `EmployeeRepository.recordPunch`, `EmployeeRepository.uploadAttachment`
- Produces: Seamless punch verification via face camera, and interactive fallback button for photo punch approval request.

- [ ] **Step 1: Write test for photo punch request submission payload**

```dart
// test/kiosk_face_punch_and_photo_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:pharma_employee_app/data/repositories/employee_repository.dart';

void main() {
  test('Photo punch request payload builds correct biometric_verification structure', () {
    final payload = EmployeeRepository.buildPhotoPunchRequestPayload(
      employeeId: '1',
      employeeCode: '00',
      actionType: 'start_shift',
      photoUrl: '/api/attachments?id=123',
      branchId: 'b1',
      branchName: 'Main',
    );
    expect(payload['type'], equals('biometric_verification'));
    expect(payload['status'], equals('pending'));
    expect(payload['photoUrl'], contains('/api/attachments?id=123'));
  });
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `flutter test test/kiosk_face_punch_and_photo_test.dart`
Expected: FAIL

- [ ] **Step 3: Implement forced camera punch and photo approval fallback**

In `biometric_kiosk_screen.dart`:
- Replace direct `_executeKioskPunch` calls in keypad employee card with `_onPunchActionPressed(targetUser, actionType)`.
- Launch `FaceCameraScannerModal` for the matched user.
- If verified ($\ge 70\%$): execute punch.
- If not matched or no descriptor registered:
  - Display alert modal with action: `[ 📸 التقاط صورة وتوثيق الحضور بطلب اعتماد ]`.
  - When pressed: capture photo, upload via `repo.uploadPhotoAttachment`, submit `biometric_verification` request, record pending punch, and display green confirmation card matching web kiosk.

- [ ] **Step 4: Run test to verify it passes**

Run: `flutter test test/kiosk_face_punch_and_photo_test.dart`
Expected: PASS

- [ ] **Step 5: Commit changes**

```bash
git add pharma_employee_app/lib/presentation/screens/kiosk/biometric_kiosk_screen.dart pharma_employee_app/lib/data/repositories/employee_repository.dart test/kiosk_face_punch_and_photo_test.dart
git commit -m "feat(kiosk): force face camera on all punches and add photo approval fallback"
```

---

### Task 8: Verification, Regression Suite & Release APK Build

**Files:**
- Output APK: `pharma_employee_app/build/app/outputs/flutter-apk/app-release.apk`
- Desktop Destination: `C:\Users\Ahmed Khaled\Desktop\بوابة_الموظف_flutter.apk`
- Project Destination: `pharma_employee_app/pharma_employee_app.apk`

- [ ] **Step 1: Run full unit test suite**

Run: `cd pharma_employee_app && flutter test`
Expected: All tests PASS.

- [ ] **Step 2: Run static analysis**

Run: `flutter analyze`
Expected: 0 errors.

- [ ] **Step 3: Build release APK**

Run: `flutter build apk --release`
Expected: Build successfully finishes.

- [ ] **Step 4: Copy and distribute APK files**

Copy generated APK to Desktop and project folder.

- [ ] **Step 5: Final Git commit and memory log**

Update `GEMINI.md` changelog.
Commit:
```bash
git add .
git commit -m "release: production APK with smart kiosk, face AI liveness, photo approval & speed overhaul"
```

