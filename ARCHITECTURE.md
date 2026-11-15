# المعمارية الشاملة لمنظومة سطح المكتب (Architecture Blueprint)

**وثيقة رقم:** `PS-ARCH-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** المخطط المعماري الكامل لتطبيق PharmaSystem Windows Native Suite  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. المعمارية الطبقية المعيارية (Modular Clean Architecture)

تم تقسيم المنظومة إلى 6 طبقات هندسية واضحة ومستقلة:

```
┌────────────────────────────────────────────────────────────────────────┐
│             Presentation Layer (WinUI 3 / XAML Controls)               │
│   PharmaSystem.App Host Shell  |  PharmaSystem.UI Design System        │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│              Feature Modules (MVVM ViewModels & Views)                 │
│  ├── Modules.HR (All 28 Screens + Executive Dashboard)                 │
│  ├── Modules.OutOfStock (Deficiencies, EDA Catalog, WhatsApp Center)   │
│  ├── Modules.POS (Cashier Checkout, Receipt Engine, Shift Close)       │
│  ├── Modules.Inventory (Warehouses, Inter-Branch Transfers, Expiry)    │
│  └── Modules.SovereignAdmin (Independent Granular RBAC & Security)     │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│             Domain Layer (PharmaSystem.Core)                            │
│  Entities | Value Objects | Interfaces | Domain Events | Result<T>     │
└───────────────────────────────────▲────────────────────────────────────┘
                                    │
┌───────────────────────────────────┴────────────────────────────────────┐
│          Infrastructure Layer (PharmaSystem.Infrastructure)            │
│  ├── SQLite Persistence & Pre-Bundled EDA Medication DB                │
│  ├── Durable Transactional Outbox (0ms Offline Resilience)             │
│  ├── Polly-Driven Sync Engine (Exponential Backoff with Jitter)        │
│  ├── Dual Biometrics: ONNX Face Recognition (512D) + LAN Terminal TCP  │
│  ├── Thermal Printer ESC/POS GDI+ Rasterizer (Arabic RTL Shaping)      │
│  └── Windows DPAPI & Credential Manager Encrypted Storage              │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. تفصيل المشاريع داخل الحل البرمجي (`PharmaSystem.sln`)

1. **`PharmaSystem.App` (WinUI 3 Project):** نقطة انطلاق التطبيق المكتبي، إدارة النوافذ المتعددة، شريط التنقل الرئيسي، وتهيئة حاوية حقن التبعيات (DI Container).
2. **`PharmaSystem.UI` (Class Library):** مكتبة التصميم الموحدة، قواميس الألوان والأيقونات والخطوط العربية، ومكونات الجداول فائقة السرعة (`EnterpriseDataGrid`).
3. **`PharmaSystem.Core` (Class Library):** النواة المجردة لعقود البيانات، واجهات الخدمات، ونمط النتائج، دون أي ارتباط بأطر واجهة المستخدم.
4. **`PharmaSystem.Modules.HR` (Class Library):** موديول الموارد البشرية والرواتب بكافة شاشاته الـ 28 ولوحة الإدارة العليا.
5. **`PharmaSystem.Modules.OutOfStock` (Class Library):** موديول النواقص والمشتريات وبحث كتالوج EDA.
6. **`PharmaSystem.Modules.POS` (Class Library):** موديول الكاشير والمبيعات السريعة والورديات.
7. **`PharmaSystem.Modules.Inventory` (Class Library):** موديول المخازن المركزية والتحويلات وتتبع الصلاحيات.
8. **`PharmaSystem.Modules.SovereignAdmin` (Class Library):** موديول التحكم السيادي وتخصيص الصلاحيات المستقلة لكل نظام.
9. **`PharmaSystem.Infrastructure` (Class Library):** محركات التخزين المحلي، المزامنة الذكية، البصمة الحيوية، والعتاد.
