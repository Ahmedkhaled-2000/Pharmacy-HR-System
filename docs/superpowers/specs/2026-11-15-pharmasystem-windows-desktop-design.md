# PharmaSystem Windows Desktop — Comprehensive Native Enterprise Suite Architecture (HR + Out of Stock + POS + Central Inventory + Sovereign Admin)

**Document ID:** `2026-11-15-pharmasystem-windows-desktop-design`  
**Date:** 2026-11-15  
**Status:** Approved Architecture Draft (Enhanced with Full HR Matrix & Executive Dashboard)  
**Authors:** Principal Software Architect, Windows Native Desktop Engineer, Enterprise Security & Systems Architect  

---

## 1. Intent and The Why

PharmaSystem is a mission-critical enterprise pharmacy management suite operating across multi-branch retail and warehouse networks. The desktop environment requires an uncompromising, high-performance, and offline-resilient native Windows application that unifies:
1. **Complete Human Resources & Payroll Suite:** Full 28-screen matrix covering attendance, biometric verification, Egyptian labor law payroll engine, advance settlements, shift scheduling, secondments/roster, employee self-service, branch manager operations, and the comprehensive **Executive / Senior Management Dashboard (لوحة الإدارة العليا)**.
2. **Medication Out-of-Stock & Procurement:** Customer shortage orders, deficiency tracking, EDA DrugEye catalog lookups, WhatsApp customer notification dispatching, and procurement pipelines.
3. **Point of Sale (POS):** Fast cashier sales checkout, thermal receipt printing with native Arabic GDI shaping, cash drawer kickout, customer returns, and shift cash-up reconciliation.
4. **Central Warehouses & Stock (المخازن المركزية):** Multi-warehouse inventory, stock transfers, batch and expiration date tracking, minimum stock thresholds, and inventory audits.
5. **Sovereign Owner Control Center (التحكم السيادي للمالك):** Full granular RBAC assignment per system independently, user/password management with live updates, and system-wide security auditing.
6. **Dual Biometric Attendance Pipeline:** Native ONNX AI facial recognition via webcam + LAN socket integration with physical biometric hardware devices (e.g. ZKTeco) + fast PIN/Barcode fallback.

---

## 2. Exhaustive HR & Executive Management Matrix (تغطية شاملة بنسبة 100%)

The native desktop application integrates **every screen, tab, and menu** existing in the web and mobile systems:

### 2.1 Executive / Senior Management Dashboard (لوحة الإدارة العليا)
- **Live Branch Pulse (رادار الفروع اللحظي):** Real-time monitoring of active branch status, opened shifts, and working pharmacists.
- **Attendance & Punctuality Command:**
  - *Daily Absenteeism Surveillance:* Real-time list of absent employees per branch with automated WhatsApp/SMS inquiry triggers.
  - *Lateness & Early Departure Management:* Minute-by-minute lateness auditing with tiered deduction tiers (قانون العمل المصري) and administrative grace/waiver exceptions (سماح استثناء إداري).
  - *Overtime & Additional Hours Approvals:* Multi-branch overtime queue with one-click administrative sign-off.
- **Secondments & Roaming Tracker (إدارة الانتدابات الميدانية):** Tracking temporary employee transfers between branches, secondment schedules, and dynamic payroll cost-center allocation.
- **Financial Reconciliation Bar:** Live tracking of daily sales per branch, safe cash balances, petty cash floats, and branch comparison analytics.

### 2.2 Complete HR Screens & Menus Directory (28 شاشة وقائمة تفصيلية)
1. `dashboard`: لوحة المتابعة الشاملة ومؤشرات الأداء اللحظية (Executive Dashboard).
2. `employees`: سجل وبيانات الموظفين، العقود، الملفات الشخصية، وأرشيف المستندات.
3. `attendance`: سجل الحضور والانصراف التفصيلي، ساعات العمل الفعلية، وسجلات التأخير.
4. `electronic-attendance`: الحضور الإلكتروني وسجلات البصمات الحيوية المباشرة.
5. `roster`: جدول الورديات والمناوبات وتوزيع ساعات العمل والانتدابات المؤقتة (Secondments & Roster).
6. `branches`: إدارة الفروع والصيدليات، إحداثيات الـ GPS، وأوقات العمل الرسمية.
7. `requests`: مركز طلبات الموظفين (سلف، إجازات، مأموريات، استقالة، تظلمات).
8. `leaves-tracking`: تتبع وتدقيق رصيد الإجازات السنوية والمرضية والاعتيادية وحساب المستحقات.
9. `permissions-management`: إدارة وتدقيق أذونات التأخير وساعات الاستئذان المعتمدة.
10. `payroll`: مسير الرواتب الإلكتروني الشامل ومحرك الاستحقاقات والاستقطاعات والبدلات والتأمينات وفق قانون العمل المصري.
11. `adjustments-module`: المكافآت، الخصومات، الجزاءات الإدارية، وعجز الجرد ومستحقات العجز.
12. `admin-directives`: التوجيهات والقرارات الإدارية العليا والتعاميم الرسمية.
13. `branch-directives`: توجيهات وملاحظات مديري الفروع الميدانية وتقارير المتابعة.
14. `whatsapp-center`: مركز إرسال إشعارات ومسيرات الواتساب التلقائي وفواتير الرواتب.
15. `bylaws`: لائحة الجزاءات والسياسات الداخلية ولائحة العمل التنظيمية المعتمدة.
16. `resignation`: تسويات نهاية الخدمة ومستحقات الاستقالة وإخلاء الطرف وحساب مكافأة نهاية الخدمة.
17. `evaluations`: تقييم أداء الموظفين الدوري ونقاط الجودة والمعايير المهنية.
18. `loans-meds`: السلف النقدية ومشتريات الأدوية للموظفين بالتقسيط وتتبع الأقساط الشهرية.
19. `income-expenses`: الإيرادات والمصروفات والعهد النقدية للفروع وتدقيق المصاريف النثرية.
20. `financial-reports`: التقارير المالية والتحليلية ومقارنات ربحية وإنتاجية الفروع.
21. `settings`: إعدادات النظام، قواعد الحسابات، سياسات التأخير، معايير الشفتات، وأيام العطلات.
22. `notifications`: مركز الإشعارات والتنبيهات المباشرة وسجل التدقيق.
23. `approvals` / `approval-rules`: مصفوفة سلاسل الاعتمادات والموافقات الإدارية متعددة المستويات.
24. `pharmacy-archive`: أرشيف وثائق الصيدلية والفواتير والموردين والعقود السحابية.
25. `accounts`: إدارة حسابات المستخدمين وصلاحيات تسجيل الدخول للفروع والموظفين.
26. `kiosk`: كشك الحضور والانصراف البيومتري المباشر (Biometric Kiosk).
27. `outstock`: منظومة نواقص الأدوية والطلبيات وكتالوج EDA DrugEye ومركز المشتريات.
28. `owner-permissions`: لوحة التحكم السيادية للمالك وتخصيص صلاحيات المنظومة بالكامل.

---

## 3. Cutting-Edge Desktop Architectural Innovations (اقتراحات التطوير العبقرية لسطح المكتب)

To elevate this application above typical desktop software, the plan incorporates **6 cutting-edge Windows native innovations**:

1. **Dual-Screen & Detachable Window Architecture (تعدد الشاشات والنوافذ المستقلة):**
   - The **Biometric Attendance Kiosk** can be detached into an independent full-screen window running on a secondary touch monitor positioned at the pharmacy entrance, while the pharmacist works simultaneously on POS or HR on the primary screen.
   - The **POS Customer Facing Display (CFD)** can run on a dedicated pole display or secondary screen showing real-time scanned items, total, and pharmacy branding.

2. **Sub-Millisecond In-Memory Query Engine (.NET Frozen Collections & LINQ):**
   - Utilizing .NET 8 `FrozenDictionary` and `Memory<T>` to maintain the entire 50,000+ EDA DrugEye medication catalog and branch inventory in RAM. Barcode and name lookups complete in **< 0.1ms (Zero Latency)** with zero GC allocation.

3. **Native DirectWrite / GDI+ Thermal Printing Engine:**
   - Bypassing standard blurry HTML/XAML print rasterization. Direct bitmap rasterization with native Windows GDI+ ensures **flawless Arabic cursive shaping** and high-contrast, razor-sharp 203 DPI printing on standard 80mm/58mm ESC/POS receipt printers.

4. **Universal Command Palette (`Ctrl + K` Power Bar):**
   - A global spotlight search accessible anywhere via `Ctrl+K` enabling instant keyboard-driven actions: jump to any employee file, create an out-of-stock order, search a medication, approve a leave request, or switch branches without touching the mouse.

5. **Visual Sync Inspector & Conflict Resolution Drawer (لوحة فحص المزامنة الذاتية):**
   - A dedicated slide-out drawer providing full transparency into the Durable Outbox: view pending mutations, simulated retry timelines, network latency graphs, and visual side-by-side conflict resolution for discrepancies.

6. **Windows 11 Connected Standby & Resilient Session Preservation:**
   - Full integration with Windows App SDK Application Lifecycle APIs. If the terminal loses power or enters sleep mode during an active POS checkout or payroll edit, the application state is persisted atomically to SQLite and restored seamlessly upon wake-up without losing a single keystroke.

---

## 4. Structural Architecture & Project Layout

```
src-windows/
├── PharmaSystem.sln
├── src/
│   ├── PharmaSystem.App/                     # WinUI 3 Host & Application Shell
│   │   ├── Views/MainWindow.xaml             # Shell NavigationView, TabView, TitleBar, Quick Actions
│   │   ├── Views/LoginWindow.xaml            # Unified Login Dialog / Multi-role switcher
│   │   ├── Views/SecondaryDisplayWindow.xaml # Detachable Kiosk / Customer Facing Display
│   │   ├── ViewModels/ShellViewModel.cs      # Master navigation, active branch, sync status
│   │   ├── ViewModels/LoginViewModel.cs      # Authentication, token acquisition, role loading
│   │   └── App.xaml                          # Application entry point, global styles & DI container
│   │
│   ├── PharmaSystem.UI/                      # PharmaSystem Design System Library
│   │   ├── Styles/Colors.xaml                # Enterprise color palette, brush tokens
│   │   ├── Styles/Typography.xaml            # Arabic (Segoe UI Variable / Cairo) scales
│   │   ├── Styles/Controls.xaml              # Custom Buttons, Inputs, Cards, Badges, Status pills
│   │   ├── Controls/EnterpriseDataGrid.xaml  # High-performance virtualized table
│   │   ├── Controls/OfflineStatusBar.xaml    # Real-time connectivity and sync status indicator
│   │   ├── Controls/CommandPalette.xaml      # Ctrl+K Spotlight Universal Action Bar
│   │   ├── Controls/SyncInspectorDrawer.xaml # Visual Outbox & Conflict Resolution Drawer
│   │   └── Converters/                       # XAML converters (currency, dates, booleans, statuses)
│   │
│   ├── PharmaSystem.Core/                    # Shared Domain & Contracts
│   │   ├── Models/                           # User, Branch, Permission, AuthToken, Notification
│   │   ├── Enums/                            # UserRole, SystemModule, OrderStatus, SyncStatus
│   │   ├── Interfaces/                       # IAuthService, IOutboxService, ISyncEngine, IBiometricService
│   │   ├── Common/Result.cs                  # Explicit Result<T> error handling pattern
│   │   └── Events/                           # NetworkStatusChangedEvent, EntitySyncedEvent
│   │
│   ├── PharmaSystem.Modules.HR/              # Human Resources & Payroll Module (All 28 Screens)
│   │   ├── Views/Dashboard/ExecutiveDashboardView.xaml # Full Executive / Senior Management Radar
│   │   ├── Views/Employees/EmployeeDirectoryView.xaml  # Employees master directory
│   │   ├── Views/Attendance/AttendanceKioskView.xaml   # Biometric Kiosk (detachable)
│   │   ├── Views/Payroll/PayrollProcessingView.xaml    # Egyptian Labor Law payroll engine
│   │   ├── Views/Secondments/SecondmentManagerView.xaml# Roaming & Transfer schedules
│   │   ├── ViewModels/                       # ViewModels for all HR and Executive screens
│   │   └── Services/                         # EgyptianLaborPayrollEngine, AttendanceCalculator
│   │
│   ├── PharmaSystem.Modules.OutOfStock/      # Medication Deficiencies & Procurement Module
│   │   ├── Views/Orders/OrdersDashboardView.xaml       # Shortage orders management
│   │   ├── Views/Catalog/EdaCatalogView.xaml           # 50,000+ EDA DrugEye catalog search
│   │   ├── ViewModels/                       # OrdersViewModel, EdaCatalogViewModel
│   │   └── Services/                         # EdaSearchService, WhatsAppDispatcherClient
│   │
│   ├── PharmaSystem.Modules.POS/             # Point of Sale & Cashier Module
│   │   ├── Views/PosCheckoutView.xaml        # High-speed cashier sales screen
│   │   ├── ViewModels/PosCheckoutViewModel.cs# Cart, pricing, discounts, and barcode parser
│   │   └── Services/                         # PosSalesEngine, ThermalReceiptService
│   │
│   ├── PharmaSystem.Modules.Inventory/       # Central Warehouses & Stock Module
│   │   ├── Views/WarehouseListView.xaml      # Multi-warehouse stock tracking
│   │   ├── Views/StockTransfersView.xaml     # Inter-branch stock transfers
│   │   └── Services/                         # CentralStockEngine, TransferCoordinatorService
│   │
│   ├── PharmaSystem.Modules.SovereignAdmin/  # Sovereign Owner Control Center Module
│   │   ├── Views/SovereignDashboardView.xaml # Master security & license radar
│   │   ├── Views/RbacMatrixView.xaml         # Per-module granular permissions editor
│   │   ├── Views/UserAccountsView.xaml       # User credentials & password manager
│   │   └── Services/                         # SovereignSecurityService, PermissionMatrixProvider
│   │
│   └── PharmaSystem.Infrastructure/          # Data Persistence, Biometrics & Hardware Integration
│       ├── LocalStorage/PharmaDbContext.cs   # SQLite EF Core database context
│       ├── Outbox/DurableOutboxService.cs    # Local persistent outbox for offline mutations
│       ├── Sync/SyncBackgroundEngine.cs      # Exponential backoff, jitter, network health checker
│       ├── Biometrics/FaceRecognitionEngine.cs # ONNX Runtime webcam face detection (512D)
│       ├── Biometrics/HardwareBiometricClient.cs # TCP/IP socket client for ZKTeco terminals
│       ├── Hardware/EscPosThermalDriver.cs   # Direct GDI+ bitmap rasterization for Arabic receipts
│       └── Security/WindowsCredentialStore.cs# DPAPI & Windows Credential Manager wrapper
│
└── tests/
    ├── PharmaSystem.Core.Tests/              # Domain logic & Egyptian payroll calculation tests
    ├── PharmaSystem.Sync.Tests/              # Offline outbox & conflict resolution test suite
    ├── PharmaSystem.Pos.Tests/               # POS cart calculations, discounts, and tax tests
    └── PharmaSystem.ViewModels.Tests/        # MVVM command & state transitions tests
```

---

## 5. What Is Left to The Builder

1. **Control Template Micro-Paddings:** Pixel-level padding adjustments for custom controls.
2. **Printer Profiles:** Vendor-specific ESC/POS initializers (Epson, Xprinter, Bixolon).
3. **Local SQLite Migrations:** EF Core migration bundle.
4. **Local MSIX Self-Signed Certificate:** Developer signing setup.

---

## 6. Verification & Test Plan

1. **Unit Testing:** Egyptian labor law calculations, POS cart totals, outbox serialization, and face similarity matching algorithms.
2. **Integration Testing:** Network drop simulations during checkout and order creation, outbox crash-recovery testing, and SQLite-to-PostgreSQL delta parity.
3. **Hardware & Biometric Testing:** Physical thermal printer receipt output verification, barcode scanner wedge testing, and ONNX face recognition latency benchmark (<200ms per frame).
4. **Clean Machine MSIX Verification:** Full installation and run on a clean Windows 10/11 system.
