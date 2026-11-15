# PharmaSystem Windows Desktop — Comprehensive Native Enterprise Suite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and package a production-grade Windows Native Enterprise Desktop Application (`PharmaSystem.exe` in MSIX) unifying HR & Egyptian Labor Law Payroll, Medication Out-of-Stock, Point of Sale (POS), Central Warehouses, Sovereign Owner Control Center, and Dual Biometric Attendance (ONNX AI Facial Recognition + LAN Hardware Terminals).

**Architecture:** Modular Clean Architecture with Feature Slices in C# and WinUI 3 / XAML under a unified solution (`PharmaSystem.sln`). Backed by a local SQLite database, Durable Transactional Outbox for 0ms offline resilience, and Polly-driven background sync to PostgreSQL/Supabase.

**Tech Stack:** C# 12 / .NET 8 LTS (or 10 preview), WinUI 3, Windows App SDK 1.6+, CommunityToolkit.Mvvm, Microsoft.Extensions.DependencyInjection, Microsoft.Data.Sqlite / EF Core, Microsoft.ML.OnnxRuntime, Win32 `winspool.drv` Raw ESC/POS, DirectWrite/GDI+ Arabic shaping, and MSIX packaging.

**Spec:** [2026-11-15-pharmasystem-windows-desktop-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-15-pharmasystem-windows-desktop-design.md)

## Global Constraints

- 100% Native Windows Desktop UI using C#, WinUI 3, and XAML — no React, Electron, Tauri, or WebViews as primary UI.
- All 28 HR screens and the complete Executive Management (الإدارة العليا) Dashboard must be implemented with full feature parity.
- Dual Biometric Attendance: Native ONNX AI Face Recognition (512D) + LAN socket connection for physical biometric terminals (ZKTeco/standalone).
- Arabic RTL layout as primary, with seamless LTR toggle and Windows 11 Fluent typography (Segoe UI Variable / Cairo).
- Zero data loss: Local mutations must persist into a Durable Transactional Outbox before network transmission.
- Hardware integrations: Thermal receipt printing via raw ESC/POS with Arabic bitmap rasterization and USB HID barcode scanner support.
- Encrypted credential storage: Tokens and secrets protected via Windows DPAPI / Windows Credential Manager.

## Review Focus

1. **Network Disruption during POS Checkout:** Checkout completes locally, stores receipt in SQLite, prints receipt, and queues outbox item; syncs when online without duplicate charges or order IDs.
2. **Facial Biometric Matching under Poor Lighting:** ONNX face embedding distance `>= 0.85` matches, while `< 0.85` triggers instant PIN fallback without UI freeze.
3. **Arabic Thermal Receipt Formatting:** Arabic text prints connected, RTL, without question marks or character reversing on 80mm/58mm thermal printers.
4. **Sudden Terminal Crash / Power Loss:** Unsaved draft states restored from SQLite on reboot; outbox resumes without skipping or double-executing pending mutations.
5. **Multi-Role Sovereign Permission Gating:** User with `HR_Access=BranchManager` and `POS_Access=None` cannot navigate to POS or execute POS commands even if forged.

---

## Plan Tasks

### Task 1: Governance & System Audit Documentation Deliverables
**Files:**
- Create: `Engineering-Skills-and-Tools-Assessment.md`
- Create: `ENGINEERING-STANDARDS.md`
- Create: `ARCHITECTURE.md`
- Create: `TOOLCHAIN.md`
- Create: `SKILLS-REGISTRY.md`
- Create: `CODING-STANDARDS.md`
- Create: `TESTING-STRATEGY.md`
- Create: `CONTRIBUTING.md`
- Create: `AGENTS.md`
- Create: `SYSTEM-AUDIT-REPORT.md`
- Create: `DATABASE-ANALYSIS.md`
- Create: `API-DOCUMENTATION.md`
- Create: `SYNC-ENGINE-DESIGN.md`
- Create: `SECURITY-ASSESSMENT.md`

- [ ] **Step 1: Compile Engineering Skills and Tools Assessment (`Engineering-Skills-and-Tools-Assessment.md`)**
  Audit local environment, list installed tools, assess .NET SDK, WinUI 3, Windows App SDK, SQLite, Polly, ONNX Runtime, and classify into Essential/Recommended/Optional.
- [ ] **Step 2: Generate Architecture & Standards Guides (`ARCHITECTURE.md`, `ENGINEERING-STANDARDS.md`, `CODING-STANDARDS.md`, `TOOLCHAIN.md`, `SKILLS-REGISTRY.md`)**
  Formulate the structural blueprint, C# naming conventions, MVVM patterns, git commit workflows, and toolchain configurations.
- [ ] **Step 3: Conduct Full System Audit (`SYSTEM-AUDIT-REPORT.md`, `DATABASE-ANALYSIS.md`, `API-DOCUMENTATION.md`, `SYNC-ENGINE-DESIGN.md`, `SECURITY-ASSESSMENT.md`)**
  Document existing schemas (Supabase PostgreSQL `app_settings`, `outstock_*` tables, biometric desks), REST API contracts, and security vectors.
- [ ] **Step 4: Commit Documentation Suite**
  `git add *.md && git commit -m "docs: deliver comprehensive system audit, architecture, and engineering governance documentation"`

---

### Task 2: Solution Architecture & Project Scaffolding
**Files:**
- Create: `src-windows/PharmaSystem.sln`
- Create: `src-windows/src/PharmaSystem.App/PharmaSystem.App.csproj`
- Create: `src-windows/src/PharmaSystem.UI/PharmaSystem.UI.csproj`
- Create: `src-windows/src/PharmaSystem.Core/PharmaSystem.Core.csproj`
- Create: `src-windows/src/PharmaSystem.Modules.HR/PharmaSystem.Modules.HR.csproj`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/PharmaSystem.Modules.OutOfStock.csproj`
- Create: `src-windows/src/PharmaSystem.Modules.POS/PharmaSystem.Modules.POS.csproj`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/PharmaSystem.Modules.Inventory.csproj`
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/PharmaSystem.Modules.SovereignAdmin.csproj`
- Create: `src-windows/src/PharmaSystem.Infrastructure/PharmaSystem.Infrastructure.csproj`
- Create: `src-windows/tests/PharmaSystem.Core.Tests/PharmaSystem.Core.Tests.csproj`

- [ ] **Step 1: Scaffold .NET Solution and Class Libraries**
  Configure TargetFramework `net8.0-windows10.0.19041.0` (or `net10.0-windows10.0.19041.0`), Windows App SDK dependencies, and project references.
- [ ] **Step 2: Verify Solution Builds Cleanly**
  Run: `dotnet build src-windows/PharmaSystem.sln`
  Expected: Build succeeds with 0 errors.
- [ ] **Step 3: Commit Scaffolding**
  `git add src-windows/ && git commit -m "chore(windows): scaffold modular clean architecture solution for PharmaSystem Windows Desktop"`

---

### Task 3: Core Domain Models, Enums & Result Pattern (`PharmaSystem.Core`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Core/Common/Result.cs`
- Create: `src-windows/src/PharmaSystem.Core/Enums/SystemEnums.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/Auth/UserSession.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/HR/Employee.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/HR/AttendanceRecord.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/POS/SalesOrder.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/OutOfStock/OutstockOrder.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/Inventory/WarehouseStock.cs`
- Create: `src-windows/src/PharmaSystem.Core/Interfaces/IAuthService.cs`
- Create: `src-windows/src/PharmaSystem.Core/Interfaces/IOutboxService.cs`
- Create: `src-windows/src/PharmaSystem.Core/Interfaces/ISyncEngine.cs`
- Test: `src-windows/tests/PharmaSystem.Core.Tests/ResultTests.cs`

- [ ] **Step 1: Write Unit Test for Result<T> Pattern**
  Test success, failure, exception propagation, and monadic chaining (`Bind`, `Map`).
- [ ] **Step 2: Implement Result<T> and Domain Entities**
  Define immutable records and domain entities with XML documentation.
- [ ] **Step 3: Run Tests to Verify**
  Run: `dotnet test src-windows/tests/PharmaSystem.Core.Tests/`
  Expected: All tests pass.
- [ ] **Step 4: Commit Core Domain**
  `git commit -m "feat(core): implement domain entities, interfaces, and Result pattern"`

---

### Task 4: Design System & Custom Controls (`PharmaSystem.UI`)
**Files:**
- Create: `src-windows/src/PharmaSystem.UI/Styles/Colors.xaml`
- Create: `src-windows/src/PharmaSystem.UI/Styles/Typography.xaml`
- Create: `src-windows/src/PharmaSystem.UI/Styles/ControlStyles.xaml`
- Create: `src-windows/src/PharmaSystem.UI/Controls/EnterpriseDataGrid.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.UI/Controls/CommandPalette.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.UI/Controls/OfflineStatusBar.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.UI/Controls/SyncInspectorDrawer.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.UI/Converters/ValueConverters.cs`

- [ ] **Step 1: Define Design Tokens & Arabic RTL Typography**
  Create light/dark theme brushes, Cairo/Segoe font families, and high-contrast accessibility tokens.
- [ ] **Step 2: Implement High-Performance Virtualized EnterpriseDataGrid**
  Support column sorting, multi-column filtering, freeze headers, and row virtualization for 50,000+ items.
- [ ] **Step 3: Implement Universal Command Palette (`Ctrl+K`) and Sync Inspector Drawer**
  Global keyboard shortcut listener, fuzzy search for actions and records, and slide-out outbox visualizer.
- [ ] **Step 4: Commit Design System**
  `git commit -m "feat(ui): implement PharmaSystem.UI design tokens, custom controls, and RTL support"`

---

### Task 5: Local Persistence & Durable Transactional Outbox (`PharmaSystem.Infrastructure`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/PharmaDbContext.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/Entities/OutboxOperationEntity.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Outbox/DurableOutboxService.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/CatalogSeeder.cs`
- Test: `src-windows/tests/PharmaSystem.Sync.Tests/OutboxTests.cs`

- [ ] **Step 1: Write Unit Test for Durable Outbox Deduplication & Ordering**
  Test FIFO ordering, unique idempotency key rejection, and state transitions (`Pending` -> `Syncing` -> `Synced`).
- [ ] **Step 2: Implement SQLite DbContext and DurableOutboxService**
  Using SQLite with WAL mode, foreign keys enabled, and deterministic UUID generation.
- [ ] **Step 3: Implement Pre-Bundled EDA Catalog Seeder**
  Unpack bundled `eda_catalog_seed.db` to `%LocalAppData%\PharmaSystem\` on initial launch.
- [ ] **Step 4: Run Tests & Verify**
  Run: `dotnet test src-windows/tests/PharmaSystem.Sync.Tests/`
  Expected: All outbox tests pass.
- [ ] **Step 5: Commit Persistence Engine**
  `git commit -m "feat(infra): implement SQLite local database, catalog seeder, and durable outbox service"`

---

### Task 6: Network Sync Engine & Real-Time Gateway (`PharmaSystem.Infrastructure`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Infrastructure/Remote/ApiClient.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Remote/SupabaseRealtimeClient.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Sync/SyncBackgroundEngine.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Security/WindowsCredentialStore.cs`

- [ ] **Step 1: Implement ApiClient with Polly Resilience Pipeline**
  Configure exponential backoff with jitter, retry limits (max 5), circuit breaker, and timeout policies.
- [ ] **Step 2: Implement Windows DPAPI Credential Store**
  Encrypt JWT tokens and refresh tokens via `ProtectedData.Protect` or `PasswordVault`.
- [ ] **Step 3: Implement SyncBackgroundEngine**
  Listen to `NetworkChange.NetworkAddressChanged`, ping health endpoint, and dispatch queued outbox mutations.
- [ ] **Step 4: Commit Sync Engine**
  `git commit -m "feat(infra): implement resilient API client, DPAPI store, and background sync worker"`

---

### Task 7: Sovereign Owner Control Center & Granular RBAC (`PharmaSystem.Modules.SovereignAdmin`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/Services/SovereignSecurityService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/ViewModels/SovereignDashboardViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/ViewModels/RbacMatrixViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/Views/SovereignDashboardView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.SovereignAdmin/Views/RbacMatrixView.xaml(.cs)`

- [ ] **Step 1: Implement Per-Module Granular RBAC Verification**
  Enforce permissions per system independently (`HR`, `OutOfStock`, `POS`, `Inventory`, `Admin`).
- [ ] **Step 2: Build Sovereign Admin Dashboard & User Editor Views**
  User accounts list, reset password, assign branch scopes, and live permission toggle switches.
- [ ] **Step 3: Commit Sovereign Module**
  `git commit -m "feat(admin): implement sovereign owner control center and independent granular RBAC matrix"`

---

### Task 8: Host Application Shell, Navigation & Detachable Windows (`PharmaSystem.App`)
**Files:**
- Create: `src-windows/src/PharmaSystem.App/App.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.App/Views/MainWindow.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.App/Views/LoginWindow.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.App/Views/SecondaryDisplayWindow.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.App/ViewModels/ShellViewModel.cs`
- Create: `src-windows/src/PharmaSystem.App/ViewModels/LoginViewModel.cs`
- Create: `src-windows/src/PharmaSystem.App/Services/NavigationService.cs`

- [ ] **Step 1: Build Application Shell with NavigationView & TabView**
  Mica Alt title bar, branch selector, offline status badge, and dynamic navigation items filtered by user RBAC.
- [ ] **Step 2: Implement Detachable Window Architecture**
  Allow detaching Attendance Kiosk or POS Customer Facing Display to a second monitor.
- [ ] **Step 3: Build Unified Login Window**
  Single sign-on, branch switching, offline PIN authorization, and DPAPI session saving.
- [ ] **Step 4: Commit Application Shell**
  `git commit -m "feat(app): implement WinUI 3 shell, navigation service, login window, and multi-monitor detachment"`

---

### Task 9: Human Resources & Payroll Module — All 28 Screens & Executive Radar (`PharmaSystem.Modules.HR`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.HR/Services/EgyptianLaborPayrollEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Services/LatePenaltyEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Services/SecondmentEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/ViewModels/ExecutiveDashboardViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/ViewModels/EmployeeDirectoryViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/ViewModels/PayrollProcessingViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Dashboard/ExecutiveDashboardView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Employees/EmployeeDirectoryView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Payroll/PayrollProcessingView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Attendance/AttendanceLogsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Roster/RosterScheduleView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Requests/EmployeeRequestsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Directives/AdminDirectivesView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Directives/BranchDirectivesView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Loans/LoansAndMedsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Finance/IncomeExpensesView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Finance/FinancialReportsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Settings/BylawsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Settings/HrSettingsView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Archive/PharmacyArchiveView.xaml(.cs)`
- Test: `src-windows/tests/PharmaSystem.Core.Tests/PayrollEngineTests.cs`

- [ ] **Step 1: Port and Unit-Test Egyptian Labor Law Payroll Calculations**
  Verify gross to net, income tax brackets, social insurance deductions, overtime tiers, and late penalty waivers.
- [ ] **Step 2: Build Executive / Senior Management Radar View**
  Live branch tracker, daily absenteeism alerts, overtime approvals, and financial reconciliation.
- [ ] **Step 3: Implement Remaining HR Screens & ViewModels**
  Complete employee directory, leaves tracking, secondments, loans/meds installment manager, and bylaws.
- [ ] **Step 4: Commit HR & Executive Module**
  `git commit -m "feat(hr): implement complete 28-screen HR suite, executive dashboard, and Egyptian payroll engine"`

---

### Task 10: Dual Biometric Attendance Engine (`PharmaSystem.Infrastructure` & `PharmaSystem.Modules.HR`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Infrastructure/Biometrics/FaceRecognitionEngine.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Biometrics/HardwareBiometricClient.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/ViewModels/AttendanceKioskViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.HR/Views/Attendance/AttendanceKioskView.xaml(.cs)`

- [ ] **Step 1: Implement Native AI Face Recognition Engine via ONNX Runtime**
  Webcam capture via `Windows.Media.Capture`, landmark preprocessing, 512D embedding extraction, and cosine distance comparison (`Threshold >= 0.85`).
- [ ] **Step 2: Implement LAN Socket Client for Physical Biometric Terminals**
  TCP/IP connection (port 4370) for ZKTeco and standalone terminals, pulling real-time punch timestamps.
- [ ] **Step 3: Build Biometric Attendance Kiosk View**
  Live camera viewfinder, touch PIN numpad, barcode badge scanner hook, and instant punch feedback sound/toast.
- [ ] **Step 4: Commit Dual Biometric Engine**
  `git commit -m "feat(biometrics): implement native ONNX AI face recognition and LAN biometric terminal socket client"`

---

### Task 11: Medication Out of Stock & Procurement Module (`PharmaSystem.Modules.OutOfStock`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/EdaSearchService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/WhatsAppDispatcherClient.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/ViewModels/OrdersDashboardViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/ViewModels/EdaCatalogViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Views/Orders/OrdersDashboardView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Views/Catalog/EdaCatalogView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Views/Deficiencies/DeficienciesView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Views/WhatsApp/WhatsAppCenterView.xaml(.cs)`

- [ ] **Step 1: Implement In-Memory Frozen Search over 50,000+ EDA Medications**
  Sub-millisecond name, active ingredient, and barcode search using `FrozenDictionary`.
- [ ] **Step 2: Build Orders Dashboard, Deficiencies Tracker & WhatsApp Center**
  New customer order dialog, order status progression (`pending_procurement` -> `procured` -> `delivered`), and automated WhatsApp updates.
- [ ] **Step 3: Commit Out of Stock Module**
  `git commit -m "feat(outstock): implement medication deficiencies, EDA catalog in-memory search, and WhatsApp center"`

---

### Task 12: Point of Sale (POS) & Cashier Operations Module (`PharmaSystem.Modules.POS`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosSalesEngine.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Hardware/EscPosThermalDriver.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/ViewModels/PosCheckoutViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Views/PosCheckoutView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Views/CashRegisterView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Views/ShiftCloseDialog.xaml(.cs)`
- Test: `src-windows/tests/PharmaSystem.Pos.Tests/PosCartTests.cs`

- [ ] **Step 1: Write Unit Test for Cart Calculation, Fractions (Strips/Units), and Taxes**
  Test item additions, line-item discounts, overall discount, tax calculations, and change calculation.
- [ ] **Step 2: Implement Direct GDI+ Thermal Receipt Driver (`EscPosThermalDriver.cs`)**
  Render receipt into a 203 DPI monochrome bitmap with perfect Arabic RTL font shaping; send raw bytes to `winspool.drv`.
- [ ] **Step 3: Build POS Checkout View, Cash Register, and Shift Close Dialog**
  Keyboard-driven shortcuts (F1-F12), barcode scanner integration, customer search, cash/card split payments.
- [ ] **Step 4: Run Tests & Verify**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/`
  Expected: All POS tests pass.
- [ ] **Step 5: Commit POS Module**
  `git commit -m "feat(pos): implement cashier sales engine, GDI+ Arabic thermal receipt driver, and shift close reconciliation"`

---

### Task 13: Central Inventory & Warehouses Module (`PharmaSystem.Modules.Inventory`)
**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/Services/CentralStockEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/ViewModels/WarehouseListViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/ViewModels/StockTransferViewModel.cs`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/Views/WarehouseListView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/Views/StockTransfersView.xaml(.cs)`
- Create: `src-windows/src/PharmaSystem.Modules.Inventory/Views/ExpiryTrackingView.xaml(.cs)`

- [ ] **Step 1: Implement Multi-Warehouse Stock Transfer & Batch Tracking**
  Stock transfer workflow (Dispatched -> In-Transit -> Received -> Reconciled) with expiry alerts.
- [ ] **Step 2: Build Warehouse List, Stock Transfers, and Expiry Tracking Views**
  Filter by warehouse, branch dispensary, batch number, and near-expiry highlighting.
- [ ] **Step 3: Commit Inventory Module**
  `git commit -m "feat(inventory): implement central warehouse management, inter-branch transfers, and expiry tracking"`

---

### Task 14: Comprehensive Verification & Automated Test Suite
**Files:**
- Modify: `src-windows/tests/PharmaSystem.Core.Tests/`
- Modify: `src-windows/tests/PharmaSystem.Sync.Tests/`
- Modify: `src-windows/tests/PharmaSystem.Pos.Tests/`

- [ ] **Step 1: Run Full Solution Unit Tests**
  Run: `dotnet test src-windows/PharmaSystem.sln`
  Expected: 100% tests pass.
- [ ] **Step 2: Run End-to-End Offline Outbox Simulation**
  Simulate 100 offline POS sales + 50 biometric punches -> restore network -> verify 0 duplicates in PostgreSQL.
- [ ] **Step 3: Commit Test Suite Updates**
  `git commit -m "test: verify complete test suite across domain, sync, and POS calculation engines"`

---

### Task 15: MSIX Packaging, Code Signing & Production Installer
**Files:**
- Create: `src-windows/src/PharmaSystem.Package/Package.appxmanifest`
- Create: `src-windows/src/PharmaSystem.Package/Images/` (App icons, tile assets, splash screen)
- Create: `scripts/build_windows_msix.ps1`
- Create: `RELEASE-GUIDE.md`
- Create: `USER-GUIDE.md`

- [ ] **Step 1: Configure Package.appxmanifest with Official Visual Identity Assets**
  Extract and generate Windows square tiles (44x44, 71x71, 150x150, 310x310), splash screen, and package capabilities.
- [ ] **Step 2: Build Production MSIX Package (x64)**
  Run: `powershell -ExecutionPolicy Bypass -File scripts/build_windows_msix.ps1`
  Expected: Signed `PharmaSystem_1.0.0.0_x64.msix` produced in `dist-windows/`.
- [ ] **Step 3: Test Installation & First Launch on Clean Environment**
  Verify database extraction, DPAPI storage, desktop shortcut creation, and notification registration.
- [ ] **Step 4: Commit Packaging Pipeline & Release Guides**
  `git commit -m "build(msix): configure MSIX packaging, automated build script, and release documentation"`
