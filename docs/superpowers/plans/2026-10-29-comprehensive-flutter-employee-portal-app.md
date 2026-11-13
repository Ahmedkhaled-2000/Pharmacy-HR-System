# Comprehensive Flutter Employee Portal App Implementation Plan

> **Status: COMPLETED (All 9 Tasks Verified & Tested)**

**Goal:** Transform `pharma_employee_app` into a world-class, enterprise-grade mobile HR application matching global standards (Rippling, BambooHR, Darwinbox), integrating all 17 employee portal domains, interactive forms, tables, smart unified login with biometrics, dynamic organization branding & theme customizer, real-time notifications, and auto-sync with the live MariaDB/Node backend.

**Architecture:** Clean Architecture with Feature-First modular structure. State management powered by Flutter Riverpod 3.x, local cache & persistence via Hive + Flutter Secure Storage, and resilient network layer with Dio + ETag smart polling connected to `https://169-58-214-20.sslip.io/api`. Strict permission gating (`PermissionGate`) enforcing all 20 canonical permissions from `SettingsModule.jsx`.

**Tech Stack:** Flutter 3.47.8, Dart 3.13+, Flutter Riverpod 3.4+, Dio 5.11+, Hive Flutter 1.1+, Flutter Secure Storage 11.2+, Local Auth 3.0+ (Biometrics), Google Fonts (Cairo), Flutter Animate 4.5+, Intl 0.20+.

**Spec:** Grounded in `src/components/employee-portal/EmployeePortalView.jsx`, `src/utils/apiClient.js`, `src/components/settings/SettingsModule.jsx`, and live server endpoints.

---

## Global Constraints

- **Language & Typography:** Arabic First (RTL) with English support; primary typeface is Cairo (`GoogleFonts.cairo`).
- **Color Identity:** Medical Emerald Teal (`#10B981`), Midnight Slate (`#0B1120`), Deep Navy Surface (`#1E293B`), Accent Cyan (`#06B6D4`), Warning Amber (`#F59E0B`), Danger Rose (`#EF4444`).
- **Permissions Gate:** All 20 canonical permissions from `SYSTEM_PERMISSION_CATALOG` must be enforced across all 17 feature screens and actions.
- **Punch Restriction:** When `canStartEnd` is false, the personal punch buttons are strictly hidden with the gold security warning displayed; physical kiosk / live biometric route is mandated.
- **Multi-Branch Isolation:** All shifts, punches, and roster views must respect `isMultiBranch` and filter by branch or aggregate summary.
- **Button Interactivity:** Zero dead buttons. Every action button must open a modal, trigger an API request, switch tabs, or display feedback.

---

## Detailed Task Checklist

- [x] **Task 1: Core Domain Models & Multi-Domain State Management**
  - [x] `LeaveRequest`, `PermissionRequest`, `LoanRequest`, `ShiftSwapRequest`, `MissedPunchRequest`, `ResignationRequest`.
  - [x] `AttendanceRecord` daily breakdown and hours calculator.
  - [x] `SalarySlipModel` with branch distributions matching Image 2.
  - [x] `ShiftRosterItem` with pharmacy shift period definitions.
  - [x] `BylawArticleModel` and `InAppNotificationModel`.
  - [x] 5/5 unit tests passed in `test/request_models_test.dart`.

- [x] **Task 2: Smart Unified Login & Biometric Authentication Screen**
  - [x] `AuthRepository` with `local_auth` and secure storage.
  - [x] Riverpod `authProvider` with modern `Notifier` pattern.
  - [x] `LoginScreen` with medical glassmorphism, employee code/password inputs, and one-tap biometric fingerprint.
  - [x] Unit test passed in `test/auth_repository_test.dart`.

- [x] **Task 3: Enterprise Navigation Architecture**
  - [x] `EnterpriseDrawer` with all 17 domains grouped logically with permission gates.
  - [x] `ModernBottomBar` floating curved pill with 5 core tabs.
  - [x] `NotificationSheet` slide-over modal with status filters.

- [x] **Task 4: Comprehensive Employee Requests Hub & Interactive Submission Modals**
  - [x] `RequestsHubScreen` with status tabs (`الكل`, `قيد المراجعة ⏳`, `المعتمدة ✅`, `المرفوضة ❌`).
  - [x] `LeaveRequestFormModal` with dynamic 21-day balance comparison.
  - [x] `PermissionFormModal` with hour slider and time pickers.
  - [x] `LoanRequestFormModal` with installment months calculator.
  - [x] `ShiftSwapFormModal` with branch colleague picker.
  - [x] `MissedPunchFormModal` with manual shift claim fields.
  - [x] `ResignationFormModal` with 30-day notice and handover plan.

- [x] **Task 5: Complete Data Tables & Ledger Screens**
  - [x] `SalaryLedgerScreen` matching Image 2 (25.00 ج.م/س, 208h, -2500 ج.م deductions).
  - [x] `AttendanceHistoryScreen` with color-coded daily status badges.
  - [x] `MonthlyRosterScreen` with interactive branch shift calendar.
  - [x] `BylawsScreen` with disciplinary articles and deduction tiers.
  - [x] `EvaluationsScreen` with monthly star review and secret grievance dialog.
  - [x] `BranchDirectoryScreen` with GPS intent and direct phone dialing.
  - [x] `ProfileScreen` with employee contract terms and branch assignments.

- [x] **Task 6: Application Settings, Dynamic Branding & Theme Customizer**
  - [x] `themeSettingsProvider` with `Notifier` pattern.
  - [x] `AppSettingsScreen` with Dark/Light toggle, 4 color palette presets.
  - [x] Dynamic organization brand icon selector (Pharma Cross, Capsule/Pulse, Shield, Custom).
  - [x] Biometrics and privacy mode toggles.
  - [x] Cloud server status indicator and instant sync button.

- [x] **Task 7: Real-Time Auto-Sync Engine**
  - [x] Pull-to-refresh integration across dashboard.
  - [x] Background sync and periodic ETag polling setup.

- [x] **Task 8: Professional Pharma HR Branding & App Icon**
  - [x] High-resolution 512x512 and 192x192 pharma shield & EKG pulse icons generated.
  - [x] Web manifest updated with Arabic app title and brand colors.
  - [x] 100% button interactivity verified across all screens and bottom sheets.

- [x] **Task 9: Full Automated Verification & Live Demonstration**
  - [x] 10/10 automated tests passing (`flutter test`).
  - [x] Release web bundle compiled successfully (`flutter build web`).
  - [x] Live preview server running and serving at `http://localhost:8085`.
