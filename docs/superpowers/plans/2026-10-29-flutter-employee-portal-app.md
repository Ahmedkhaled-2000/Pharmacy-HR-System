# Flutter Employee Mobile Portal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a production-grade, responsive, and visually stunning cross-platform Flutter application for pharmacy employees connecting to the live VPS backend (`https://169-58-214-20.sslip.io`), implementing strict 20-permission access controls, smart multi-branch routing, and offline caching.

**Architecture:** Clean Layered Architecture (Presentation with Riverpod & Flutter Animate, Domain Models, Repository Layer, and Network/Local Services using Dio & Hive).

**Tech Stack:** Flutter 3.47.8, Dart 3.13.7, `flutter_riverpod`, `dio`, `flutter_secure_storage`, `hive_flutter`, `geolocator`, `local_auth`, `google_fonts` (Cairo), `flutter_animate`, `shimmer`.

**Spec:** Derived from the live web Employee Portal (`src/components/employee-portal/EmployeePortalView.jsx`) and Top Management Permissions Module (`src/components/settings/SettingsModule.jsx`).

---

## Global Constraints

- **Backend Base URL:** `https://169-58-214-20.sslip.io/api`
- **Authentication:** JWT Bearer token stored in `flutter_secure_storage`.
- **Permissions Schema:** Must strictly honor all 20 canonical permissions from `SYSTEM_PERMISSION_CATALOG` (`canStartEnd`, `canLivePunch`, `canViewSalary`, `canApplyLoan`, etc.).
- **Biometric Punch Rule:** The employee CANNOT punch in/out from the personal portal unless `canStartEnd` is explicitly active. If disabled, render the security badge: `🔒 صلاحية بدء الوردية من هذه الصفحة مقيدة — استخدم صفحة البصمة الإلكترونية`.
- **Multi-Branch Staffing:** If an employee belongs to multiple branches (`isMultiBranchEmp`), they must be able to filter by branch (`جميع الفروع`, `فرع اختبار`, `فرع اداره`) and must explicitly select the target branch when punching.
- **Typography & Localization:** Full Arabic RTL layout support with Google Cairo font.

---

## Review Focus

1. **Permission Revocation:** When an admin turns off a permission (e.g. `canViewSalary`), the mobile app must immediately hide the section or redirect to dashboard without crashing.
2. **Multi-Branch Punch Routing:** When `canStartEnd` is active for a multi-branch employee, failing to select a branch must be blocked by validation before sending the request.
3. **GPS Geofence Validation:** Clock-in attempt outside branch coordinates must show distance delta and prevent punch submission.
4. **Token Expiry / 401 Handling:** Expired JWT must clear cache and navigate cleanly to Login with toast notification.
5. **Offline Mode:** App must open and display cached schedule and last known salary details if network drops.

---

## Task Decomposition

### Task 1: Project Scaffolding, Core Dependencies & Theme Setup

**Files:**
- Create: `pharma_employee_app/pubspec.yaml`
- Create: `pharma_employee_app/lib/core/theme/app_theme.dart`
- Create: `pharma_employee_app/lib/core/constants/app_colors.dart`
- Create: `pharma_employee_app/lib/main.dart`
- Test: `pharma_employee_app/test/theme_test.dart`

**Interfaces:**
- Produces: `AppTheme.darkTheme`, `AppTheme.lightTheme`, `AppColors` (Emerald Teal `#10B981`, Midnight `#0B1120`, Surface `#1E293B`, Coral `#F43F5E`, Amber `#F59E0B`).

- [ ] **Step 1: Initialize Flutter project directory**
Run: `flutter create --org com.pharma.employee --platforms android,ios pharma_employee_app`

- [ ] **Step 2: Configure dependencies in `pubspec.yaml`**
Add:
```yaml
dependencies:
  flutter:
    sdk: flutter
  flutter_riverpod: ^2.5.1
  dio: ^5.4.3+1
  flutter_secure_storage: ^9.0.0
  hive_flutter: ^1.1.0
  geolocator: ^11.0.0
  local_auth: ^2.2.0
  google_fonts: ^6.2.1
  intl: ^0.19.0
  flutter_animate: ^4.5.0
  shimmer: ^3.0.0
  cached_network_image: ^3.3.1
```

- [ ] **Step 3: Implement `AppColors` and `AppTheme` with Cairo typography**
In `lib/core/constants/app_colors.dart` and `lib/core/theme/app_theme.dart`.

- [ ] **Step 4: Verify initial build and test**
Run: `cd pharma_employee_app && flutter test`
Expected: PASS

---

### Task 2: Network Client, Authentication & 20-Permission Engine

**Files:**
- Create: `pharma_employee_app/lib/core/network/api_client.dart`
- Create: `pharma_employee_app/lib/data/models/user_model.dart`
- Create: `pharma_employee_app/lib/data/models/permission_model.dart`
- Create: `pharma_employee_app/lib/data/repositories/auth_repository.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/permission_gate.dart`
- Test: `pharma_employee_app/test/permission_model_test.dart`

**Interfaces:**
- Consumes: Backend `/api/employee/login`, `/api/employee/profile`
- Produces: `PermissionModel.isPermActive(String key, {bool defaultVal})`, `PermissionGate(permission: 'canViewSalary', child: ...)`

- [ ] **Step 1: Write unit test for `PermissionModel`**
Test mapping of all 20 permissions and override resolution:
```dart
test('canStartEnd defaults to false for personal punch restriction', () {
  final model = PermissionModel.fromMap({'canStartEnd': false});
  expect(model.canStartEnd, false);
});
```

- [ ] **Step 2: Implement `PermissionModel` covering 20 system permissions**
Include: `canViewSalary`, `canViewAdjustments`, `canAddAdjustment`, `canExportExcel`, `canApplyLoan`, `canApplyLeave`, `canApplyPermission`, `canApplySwap`, `canApplyResignation`, `canViewShifts`, `canViewRoster`, `canStartEnd`, `canLivePunch`, `canEnrollBiometric`, `canManualShift`, `canEditShift`, `canViewBylaws`, `canSubmitComplaint`, `canViewProfile`, `canViewBranchAddresses`.

- [ ] **Step 3: Implement `ApiClient` with Dio interceptors**
Attach Bearer Token from `flutter_secure_storage` and handle 401 logout redirect.

- [ ] **Step 4: Implement `PermissionGate` UI guard widget**
Hides child or shows lock badge if permission is disabled.

---

### Task 3: Multi-Branch Engine & Session State

**Files:**
- Create: `pharma_employee_app/lib/data/models/branch_model.dart`
- Create: `pharma_employee_app/lib/presentation/providers/branch_provider.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/branch_selector_sheet.dart`
- Test: `pharma_employee_app/test/branch_filter_test.dart`

**Interfaces:**
- Produces: `activeBranchProvider`, `isMultiBranchProvider`, `branchListProvider`.

- [ ] **Step 1: Write test for multi-branch filtering**
Verify switching branch ID updates filtered summaries.

- [ ] **Step 2: Implement `BranchModel` and `BranchState`**
Model fields: `id`, `name`, `code`, `latitude`, `longitude`, `geofenceRadiusMeters`.

- [ ] **Step 3: Build `BranchSelectorSheet` bottom modal**
Matches Image 3 (`جميع الفروع`, `فرع اختبار`, `فرع اداره`) with active indicator.

---

### Task 4: Pinterest-Inspired Executive Dashboard & Hero Punch Widget

**Files:**
- Create: `pharma_employee_app/lib/presentation/screens/dashboard_screen.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/hero_clock_in_card.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/geofence_status_chip.dart`
- Test: `pharma_employee_app/test/clock_in_card_test.dart`

**Interfaces:**
- Consumes: `userProvider`, `activeShiftProvider`, `permissionProvider`, `geolocator`.

- [ ] **Step 1: Implement `HeroClockInCard` widget**
- When `permission.canStartEnd == false`:
  Render container with:
  `🔒 صلاحية بدء الوردية من هذه الصفحة مقيدة — استخدم صفحة البصمة الإلكترونية`
  Hide clock-in slider/button.
- When `permission.canStartEnd == true`:
  Render pulsing circle timer (`06:24:18`), geofence GPS chip, branch dropdown for multi-branch staff, and swipe-to-punch action.

- [ ] **Step 2: Implement `GeofenceStatusChip`**
Calculates distance via `Geolocator.distanceBetween` and displays green *"داخل نطاق الفرع"* or red *"خارج نطاق الفرع (120م)"*.

---

### Task 5: 7-Day Shift Strip & Radial Activity Rings

**Files:**
- Create: `pharma_employee_app/lib/presentation/widgets/horizontal_shift_strip.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/radial_activity_rings.dart`

- [ ] **Step 1: Implement `HorizontalShiftStrip`**
7-day calendar scroll with color badges:
- ☀️ Morning (Sky Blue)
- 🌙 Evening (Royal Purple)
- 🌌 Night (Midnight)
- 🏖️ Off (Muted Grey)

- [ ] **Step 2: Implement `RadialActivityRings`**
Interactive circular progress rings showing:
1. Working hours (`140h / 180h`)
2. Leave balance (`21 days`)
3. Used permissions (`2 hrs`)
4. Medical loan usage (`350 / 1000 EGP`)

---

### Task 6: Bento Grid Quick Requests & Action Sheets

**Files:**
- Create: `pharma_employee_app/lib/presentation/widgets/bento_action_grid.dart`
- Create: `pharma_employee_app/lib/presentation/sheets/leave_request_sheet.dart`
- Create: `pharma_employee_app/lib/presentation/sheets/swap_shift_sheet.dart`
- Create: `pharma_employee_app/lib/presentation/sheets/loan_request_sheet.dart`

- [ ] **Step 1: Implement `BentoActionGrid`**
Responsive grid with smooth hover/tap animations (`flutter_animate`). Each card is wrapped in `PermissionGate` to respect Admin settings.

- [ ] **Step 2: Implement action request forms**
Form validation, date pickers, reason inputs, and API POST to `/api/employee/requests`.

---

### Task 7: Detailed Wage Breakdown & Multi-Branch Payslip Screen

**Files:**
- Create: `pharma_employee_app/lib/presentation/screens/salary_screen.dart`
- Create: `pharma_employee_app/lib/presentation/widgets/wage_rate_card.dart`

- [ ] **Step 1: Implement `SalaryScreen`**
Displays:
- Working hours calculation card
- Hourly rate, day rate, and base earnings
- Total bonuses (`+0.00 ج.م`), deductions (`-2500.00 ج.م`), and net salary
- Per-branch breakdown tab when `isMultiBranchEmp == true`

---

### Task 8: Offline Caching & Production Android Build

**Files:**
- Create: `pharma_employee_app/lib/core/storage/hive_storage.dart`

- [ ] **Step 1: Initialize Hive boxes**
Cache profile, monthly schedule, and last fetched salary offline.

- [ ] **Step 2: Run test suite & build APK**
Run: `flutter test && flutter build apk --release`
Expected: PASS and clean production APK output.

