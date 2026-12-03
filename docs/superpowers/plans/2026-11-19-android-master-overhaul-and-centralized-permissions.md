# Android Master Overhaul & Centralized Permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete overhaul and refinement of the Android Pharma application (`pharma_employee_app`): eliminate local phone biometrics, implement strict multi-branch segmentation & routing, centralize system permissions with dynamic workspace switching tied to `OwnerAccessAndIdentityModule.jsx`, and completely modernize the Out Stock pharmacy subsystem with dedicated sub-screens (Branch Orders, Procurement Tracking, Inquiries & Catalog Correction, Restocked Items, Transfers, Returns with time limit enforcement), real-time customer lookup & autofill by phone, medication catalog autocomplete, and employee secret code authentication.

**Architecture:** Flutter Riverpod state management + resilient Dio HTTP client + WebSocket real-time updates + Multi-Tier Offline Sync. Node.js backend with PostgreSQL & Redis caching.

**Tech Stack:** Dart 3.x, Flutter 3.24+, Riverpod 2.x, PostgreSQL, Node.js (Express), Socket.io.

---

## Tasks Breakdown

- [ ] **Task 1: Complete Elimination of Phone Biometrics (Local Auth)**
  - Remove biometric login toggle and tile from `app_settings_screen.dart`.
  - Remove biometric quick-login button, prompt, and dialogs from `login_screen.dart`.
  - Clean up `theme_provider.dart` (`isBiometricsEnabled`) and `auth_provider.dart` / `auth_repository.dart` (`loginWithBiometrics`, `canCheckBiometrics`).
  - Verify app builds and logs in cleanly without any local biometric prompt.

- [ ] **Task 2: Multi-Branch Employee Breakdown & Mandatory Request Routing**
  - Update `dashboard_screen.dart` and `employee_data_provider.dart`: when "جميع الفروع (ملخص شامل)" is selected, render KPI metrics, attendance cards, and shift summaries segmented per branch with distinct badges.
  - Update request forms (`leave_request_form.dart`, `loan_request_form.dart`, `permission_form.dart`, `shift_swap_form.dart`):
    - When "جميع الفروع" is active, render a mandatory branch selection dropdown (`اختر الفرع التابع له هذا الطلب *`).
    - Ensure `branchId` is sent with the request payload so branch managers receive their respective requests and the audit trail identifies which branch manager approved it.
    - When a specific branch is selected, lock to that branch automatically.

- [ ] **Task 3: Dynamic Workspace Switching & Centralized System Permissions**
  - Modify `enterprise_drawer.dart`: show the "تبديل مسار العمل / مساحات العمل 🔄" button ONLY when `user.unifiedAccess?.isEnabled == true` and the user has multiple valid workspaces.
  - In `app_realtime_socket_service.dart`: listen to the backend socket event `permissions:employee_access_updated`.
  - When permissions update event arrives: update `user.unifiedAccess` in `authProvider`, refresh `outstockWorkspaceProvider`, and seamlessly show/hide the workspace switcher.
  - In `outstock_workspace_provider.dart`: resolve systems from the 5 unified access pillars (`hrPersonalPortal`, `branchManager`, `topManagement`, `outstockHandling`, `accountsSystem`).

- [ ] **Task 4: OutStock Branch Name Resolution & Direct Branch Clean-up**
  - Fix `user_model.dart` and `pharmacy_orders_hub_screen.dart`: correctly resolve branch name from `map['name']`, `map['branchData']`, `map['branchName']`, and `currentWorkspace.assignedBranchName`, removing the hardcoded fallback "الفرع الرئيسي".
  - Remove the bottom floating workspace switcher button (`Positioned` in `pharmacy_orders_hub_screen.dart`).
  - When logged in as direct pharmacy branch user (`user.isOutstockBranch` without unified access): hide workspace switcher icons in appBar and drawer.
  - Display the current active page/tab title clearly in the appBar header (e.g., `طلبات العملاء`, `طلبات الفرع`, `متابعة المشتريات`, etc.).

- [ ] **Task 5: Customer Phone Recognition & Real-time Autofill + Medication Autocomplete**
  - In `new_customer_order_sheet.dart`: add debounced phone number change listener.
  - When phone is entered (validating 11 digits starting with 01): call `getCustomers(search: phone)` from central DB.
  - If customer found: autofill customer name, zone, and address fields immediately.
  - In all medication input fields across all sheets: connect to `searchMedications` autocomplete with suggestions dropdown.

- [ ] **Task 6: Employee Secret Code Authentication Modal (`EmployeeCodeAuthModal`)**
  - Create reusable `EmployeeCodeAuthSheet` in `pharma_employee_app/lib/presentation/widgets/dialogs/employee_code_auth_sheet.dart`.
  - Verify employee code against `POST /api/outstock/verify-employee-code`.
  - Prompt before creating orders, submitting inquiries, or processing returns when in branch mode.
  - Attach authenticated pharmacist code and name to the payload.

- [ ] **Task 7: Dedicated OutStock Pharmacy Sub-Screens**
  - **Screen A: طلبات الفرع (المخزون الداخلي - `BranchStockOrdersScreen`)**:
    - Separate from customer orders.
    - Dedicated order sheet (`NewBranchStockOrderSheet`) with reason, urgency, item category (دواء / مستحضرات), whole pack qty, and general notes.
    - Confirm branch receipt button (`استلام بالفرع 📦`) upon procurement availability.
  - **Screen B: متابعة طلبات المشتريات (`ProcurementTrackingScreen`)**:
    - Stats pills: الكل, تم التوفير, قيد الطلب, غير متوفر بالسوق.
    - Detailed items table/cards with procurement status, notes, branch receive, and WhatsApp customer notification.
  - **Screen C: الاستعلام وتصحيح الأصناف (`ItemInquiriesScreen`)**:
    - Subtabs: كافة المعاملات, استعلامات الأسعار والتوفر, طلبات تصحيح بيانات صنف, طلبات اعتماد صنف جديد.
    - Modals for: New Inquiry (with deposit & dual receipt), Catalog Correction (with camera photo), New Item.
    - Actions: معاينة رد المشتريات, إنشاء طلب العميل, إرسال واتساب للعميل.
  - **Screen D: أصناف أعيد توافرها (`RestockedItemsScreen`)**:
    - KPI cards, contact status, customer info, direct WhatsApp, call, mark contacted, and create new order.
  - **Screen E: طلبات محولة من وإلى (`BranchTransfersScreen`)**:
    - Track inward and outward branch transfers.
  - **Screen F: مرتجعات طلبات العملاء (`CustomerReturnsScreen`)**:
    - Track returns, validate 14-day return limit from procurement reply date, record reason and pharmacist code.

- [ ] **Task 8: Customer Orders Return Button & Procurement Response Info**
  - In customer orders card: display procurement reply date/time and responder name (`order.procurementRepliedAt`, `order.procurementRepliedBy`).
  - Add "تسجيل مرتجع ↩️" button on deliverable/replied orders when within the allowed return days limit (`diffDays <= allowedDays`).

- [ ] **Task 9: Comprehensive Tests, Release APK Build, and VPS Deployment**
  - Run `flutter test` across all unit, widget, and permission test suites.
  - Build signed release APK (`app-release.apk`).
  - Deploy server and web updates to production VPS (`169.58.214.20`).
  - Verify health and end-to-end functionality.

