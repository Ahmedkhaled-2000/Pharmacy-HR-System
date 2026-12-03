# Multi-Tier Resilient Secure Storage & APK Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement a Multi-Tier Resilient Secure Storage Vault (Android KeyStore EncryptedSharedPreferences with automatic Hive AES-256 fallback) in `pharma_employee_app` to eliminate Keystore `-41` crashes on 100% of Android devices, sanitize UI pairing errors, verify with automated tests, and compile the unified release APK.

**Architecture:** 
1. **Tier 1 (Hardware-backed):** `FlutterSecureStorage` using Android Jetpack `EncryptedSharedPreferences` (AES-256-GCM MasterKey), preventing heavy RSA-2048 prime generation in TEE.
2. **Tier 2 (Self-Healing Fallback):** Transparent automatic fallback to a locally encrypted Hive box (`resilient_secure_vault`) using AES-256 with key derivation via SHA-256 from device/app unique entropy whenever KeyStore/KeyMint throws a `PlatformException` or `KeyStoreException`.
3. **Encapsulation & UI Sanitization:** All services (`DeviceProvisioningService`, `ApiClient`, `AuthRepository`) route through unified `SecurityService` APIs, while `DeviceProvisioningScreen` sanitizes errors into friendly Arabic guidance.

**Tech Stack:** Flutter 3, Dart, `flutter_secure_storage: ^11.2.0`, `hive_flutter: ^1.1.0`, `crypto: ^3.0.6`, Android Jetpack Security.

**Spec:** [docs/superpowers/specs/2026-11-17-android-multi-tier-resilient-vault-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-17-android-multi-tier-resilient-vault-design.md)

## Global Constraints
- Zero new third-party dependencies added to `pubspec.yaml`.
- Seamless data retrieval across app restarts even if fallback mode is activated.
- Never leak raw Java/KeyStore stack traces to the mobile UI.
- All Flutter code must pass `flutter analyze` with 0 errors.

## Review Focus
- Keystore Code -41 memory allocation error handled silently without crashing the app.
- Corrupted or cleared hardware storage recovers immediately without losing pairing state.
- Offline device provisioning successfully stores server URL and company credentials.
- Release APK builds cleanly without Dex or ProGuard minification issues.

---

### Task 1: Engineer the Multi-Tier Resilient Storage Engine in `SecurityService.dart`

**Files:**
- Modify: `pharma_employee_app/lib/core/services/security_service.dart`

**Interfaces:**
- Produces:
  - `Future<void> write(String key, String value)`
  - `Future<String?> read(String key)`
  - `Future<void> delete(String key)`
  - `Future<void> deleteAll()`
  - `Future<Uint8List> getOrCreateMasterCipherKey()`
  - `bool get isFallbackActive`

- [ ] **Step 1: Update AndroidOptions in `SecurityService.dart`**
  Set `encryptedSharedPreferences: true`, `resetOnError: true`, and remove explicit RSA key cipher algorithm to rely on Jetpack Security's AES MasterKey.

- [ ] **Step 2: Implement TEE Health Probe and Lazy Fallback Initialization**
  Add a probe test inside `SecurityService`. If `_storage.write` or `_storage.read` throws a `PlatformException` or `KeyStoreException`, catch it, mark `_isFallbackActive = true`, and initialize an AES-256 encrypted Hive box (`_resilient_secure_vault`).

- [ ] **Step 3: Implement Hardware-Derived AES-256 Key Derivation for Hive**
  Derive a 32-byte key from device and app salt using `sha256` from `package:crypto/crypto.dart`.

- [ ] **Step 4: Wrap all operations with self-healing fallback**
  Ensure `write`, `read`, `delete`, and `deleteAll` attempt Tier 1 first, and immediately route to Tier 2 if Tier 1 fails or has failed previously.

---

### Task 2: Encapsulate and Refactor Storage Callers (`DeviceProvisioningService`, `ApiClient`, `AuthRepository`)

**Files:**
- Modify: `pharma_employee_app/lib/core/services/device_provisioning_service.dart`
- Modify: `pharma_employee_app/lib/core/network/api_client.dart`
- Modify: `pharma_employee_app/lib/data/repositories/auth_repository.dart`

**Interfaces:**
- Consumes: `SecurityService.instance.write(key, value)`, `SecurityService.instance.read(key)`, `SecurityService.instance.delete(key)`

- [ ] **Step 1: Refactor `DeviceProvisioningService.dart`**
  Remove direct field `_storage = SecurityService.instance.secureStorage`. Route all `isProvisioned`, `getOrCreateDeviceFingerprint`, `pairDevice`, and `unpairDevice` calls through `SecurityService.instance.write / read / delete`.

- [ ] **Step 2: Refactor `ApiClient.dart`**
  Route dynamic VPS server URL reads and writes through `SecurityService.instance`.

- [ ] **Step 3: Refactor `AuthRepository.dart`**
  Replace direct `_storage` read/write of JWT tokens and cached user profiles with `SecurityService.instance`.

---

### Task 3: Sanitize Error Presentation in `DeviceProvisioningScreen.dart`

**Files:**
- Modify: `pharma_employee_app/lib/presentation/screens/auth/device_provisioning_screen.dart`

- [ ] **Step 1: Implement error message sanitizer**
  In `_handlePairing`, catch errors and transform technical stack traces (like `PlatformException`, `java.security`, `DioException`) into clear, actionable Arabic messages:
  - If network connection fails: "تعذر الاتصال بخادم المنظومة. يرجى التحقق من الاتصال بالإنترنت أو عنوان الخادم."
  - If code is invalid: "كود الربط غير صالح أو تم استخدامه مسبقاً."
  - If generic/fallback error: Clean Arabic description without technical dump.

- [ ] **Step 2: Add visual feedback and retry capability**
  Improve error card styling with a retry option and clear instructions.

---

### Task 4: Static Analysis & Automated Fallback Testing

**Files:**
- Create: `pharma_employee_app/test/resilient_vault_test.dart`

- [ ] **Step 1: Write Unit Test verifying Resilient Vault fallback**
  Create a test checking that key read, write, and persistence succeed seamlessly under normal and simulated failure scenarios.

- [ ] **Step 2: Execute Flutter Tests**
  Run: `flutter test test/resilient_vault_test.dart` in `pharma_employee_app`.
  Expected: PASS.

- [ ] **Step 3: Run Flutter Static Analysis**
  Run: `flutter analyze` inside `pharma_employee_app`.
  Expected: 0 errors.

---

### Task 5: Build Unified Release APK (`app-release.apk`)

**Files:**
- Output: `pharma_employee_app/build/app/outputs/flutter-apk/app-release.apk`
- Copy to: `dist-android/PharmaEmployee_v1.0.0.apk`

- [ ] **Step 1: Compile Release APK**
  Run: `flutter build apk --release` inside `pharma_employee_app`.

- [ ] **Step 2: Verify Artifact**
  Check that the APK file exists, verify its size, and copy it to `dist-android/PharmaEmployee_v1.0.0.apk`.
