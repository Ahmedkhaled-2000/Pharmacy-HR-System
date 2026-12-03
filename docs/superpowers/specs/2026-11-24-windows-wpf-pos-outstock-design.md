# مواصفة التصميم المعماري النهائية: إعادة هيكلة وبناء تطبيق الويندوز الموحد (WPF .NET 10) لنظامي POS و OutStock

**وثيقة رقم:** `PS-WIN-WPF-2026-001`  
**تاريخ الإعداد:** 24 نوفمبر 2026  
**الحالة:** مواصفة محدّثة ومكتملة بناءً على قرارات المالك ومراجعة قابلية البناء الهندسية (`Builder Check`)  
**التصنيف:** معمارية تطبيقات سطح المكتب الأصلية (Native Windows Desktop — C# / WPF / .NET 10)

---

## 1. النية والهدف والقرارات الحاكمة المعتمدة (Intent, Goals & Governance)

### 1.1 مشكلة الواقع الراهن (Verified Baseline Findings)
أظهر الفحص الهندسي العميق لمسار `src-windows/` ومقارنته مع واجهات الويب (`src/components/pos/`, `src/components/outstock/`) والخادم (`server/outstock-manager.js`, `server/stock-manager.js`, `server/hr-backend.js`):
1. **ازدواجية وتضخم أغلفة WinUI 3:** توجد حالياً بيئتان مكررتان بـ WinUI 3 (`PharmaPOS.App` و `PharmaSystem.App`) تعتمدان على تجاوزات MSBuild (`Directory.Build.targets`, `run_xaml_compiler.bat`) بمخرجات نشر ~172 ميجابايت لكل منهما، وتفتقران لـ `DataGrid` قياسي مرن والطباعة الحرارية الصامتة الأصلية.
2. **فصل فعلي جاهز للطبقات الأساسية:** `PharmaSystem.Core`, `PharmaSystem.Infrastructure`, `PharmaSystem.Modules.POS`, و `PharmaSystem.Modules.OutOfStock` خالية تماماً من أي اعتماد على WinUI، مما يسمح بترقيتها لـ `net10.0-windows` وربطها مباشرة بـ WPF.
3. **الثغرات الوظيفية الموثقة في الكود الحالي:**
   - `PosCheckoutViewModel` يحقن قيم `"b1"`, `"c_101"`, `"Panadol Extra 24 Tab"` بسعر `52.00m` ولا يحفظ في SQLite أو Outbox ولا يطبع.
   - `OrdersDashboardViewModel` يعرض طلبيْن ثابتين في الذاكرة دون ربط بالخادم أو SQLite.
   - `SyncBackgroundEngine` (`lines 103-108`) يرسل `op.PayloadJson` مزدوج التسلسل إلى مسار غير موجود (`api/sync/{entityType}`) بدلاً من مسارات الخادم الفعلية.
   - `AuthService` لا يتصل بـ `/api/auth/login` و `/api/outstock/login` ولا يدعم تعدد الشركات (`require_workspace_selection`, `company_code`, `storage_key`).
   - `DataSyncSeeder.cs` و `seed_state.json` يضمنان بيانات لشركة محددة داخل مستودع ويندوز، و `CatalogSeeder` لا يحوي سوى 10 أصناف تجريبية.

### 1.2 القرارات الحاكمة المعتمدة من المالك (Locked Decisions)
1. **إلغاء وأرشفة جميع مشاريع WinUI 3 بالكامل (بما فيها `PharmaSystem.App`):** التحول الكامل في تطبيق سطح المكتب إلى **WPF على `.NET 10` (`net10.0-windows`)** بدمج POS + OutStock في تطبيق موحد واحد (`PharmaUnified.Wpf`)، مع إبقاء HR والحسابات على الويب مؤقتاً.
2. **تضمين الكتالوج المصري الكامل أوفلاين من اليوم الأول:** تضمين ملف `server/data/eg_drugs.json.gz` (5.98 ميجابايت) داخل التطبيق لفك ضغطه وفهرسته في SQLite بالخلفية عند أول تشغيل، مع مطابقة المعرّفات السحابية (`ServerMedicationId`) والأسعار وأرصدة الفروع تلقائياً فور الاتصال.
3. **عدم المساس بالخادم أو PostgreSQL (`AGENTS.md` Rule #2):** تبقى البيانات التي يديرها الويب محلياً (الورديات Z-Report، الطيارين/الدليفري، الرقابة الأمنية `LocalPosAuditLogs`، الأمراض المزمنة، الفواتير المعلقة، وذمم البيع الآجل) مخزنة محلياً في SQLite WAL + مزامنة LAN Peer داخل الفرع، مع مطابقة اختصارات الويب (`F1..F12`) وإضافة `Ctrl+H` (تعليق/استرجاع فاتورة) و `Ctrl+F9` (تسجيل نقص OutStock سريع من الكاشير).
4. **مركز واتساب كامل + صفر حزم NuGet خارجية للطباعة والتصدير:** دعم ربط QR وإدارة جلسة `whatsapp-server.js` (`/whatsapp/*`) بجانب `/api/outstock/whatsapp/*`، والاعتماد حصراً على WPF `FixedDocument` (طباعة صامتة + `Microsoft Print to PDF` / `.xps`) و ESC/POS Raster و UTF-8 BOM CSV / Excel SpreadsheetML (`*.xls`) دون تنزيل `ClosedXML` أو `QuestPDF`.

### 1.3 تحديث الحوكمة المطلوب (`AGENTS.md` & `ARCHITECTURE.md`)
في أول مهمة من خطة التنفيذ، يتم تحديث:
- `AGENTS.md` (`PS-AGENTS-2026-001` البند 3): استبدال WinUI 3 بـ **C# / WPF (.NET 10, `net10.0-windows`) / XAML**، مع الإبقاء على حظر Electron/WebView كواجهة أساسية وحظر تعديل الخادم وقواعد بيانات Supabase/PostgreSQL.
- `ARCHITECTURE.md`: توثيق الحل الجديد `PharmaUnified.Wpf` و `PharmaUnified.Wpf.UI` وأرشفة أغلفة WinUI 3.

---

## 2. هيكلة الحل والمشاريع (`src-windows/PharmaSystem.sln` -> `.NET 10`)

يُعاد هيكلة `src-windows/PharmaSystem.sln` ليترجم ويُختبر كاملاً على `.NET SDK 10.0.404` (`net10.0-windows`) بدون أي إشارة لـ `Microsoft.WindowsAppSDK` أو `Windows 10 WinRT 19041` أو حيل `Directory.Build.targets`:

| المشروع | الإطار والاعتماديات | المسار والمسؤولية الهندسية | الإجراء |
| :--- | :--- | :--- | :--- |
| `PharmaSystem.Core` | `net10.0-windows`, `CommunityToolkit.Mvvm (8.3.2)`, `System.Text.Json (8.0.5)` | العقود والواجهات (`IOutboxEndpointRouter`, `IRuntimeConfigProvider`, `IPrintDriver`, `IRealtimeBridge`), نماذج POS و OutStock و Tenant | **ترقية وتوسيع العقود** |
| `PharmaSystem.Infrastructure` | `net10.0-windows`, `Microsoft.Data.Sqlite (8.0.10)`, `Polly (8.4.2)`, `Microsoft.Extensions.Http (8.0.1)`, `System.Security.Cryptography.ProtectedData (8.0.0)` | `PharmaDbContext` المقسم حسب الشركة، `CatalogSeeder` (`eg_drugs.json.gz`), `DurableOutboxService` (`Fold-on-Pending` + `OutboxRetryClassifier`), `ApiClient` (`Get/Post/Put/Delete`), `SyncBackgroundEngine`, `SocketIoRealtimeClient` (فوق `ClientWebSocket`), `LanPeerSyncEngine`, `AuthService` + `WindowsCredentialStore`, `EscPosThermalDriver` + `BarcodeLabelEngine` (Code128 نقي بـ C#) + `QrBitmapEncoder` | **إصلاح وتوسيع شامل** |
| `PharmaSystem.Modules.POS` | `net10.0-windows`, `CommunityToolkit.Mvvm` | محركات الحساب (`PosSalesEngine`, `PosSearchEngine`, `PosFefoEngine`, `PosDiscountInsuranceEngine`, `PosShiftZReportEngine`, `PosDeliveryEngine`, `PosAuditSecurityService`, `PosReportsAggregator`) + جميع ViewModels شاشات POS والنوافذ الـ 20+ | **استبدال الكود الوهمي بمحركات كاملة** |
| `PharmaSystem.Modules.OutOfStock` | `net10.0-windows`, `CommunityToolkit.Mvvm` | `EdaSearchService` الموحد، `OutstockSlaEngine`, `OutstockOrdersService`, `OutstockProcurementService`, `OutstockSuppliersService`, `OutstockCustomersWalletService`, `OutstockOwnerAnalyticsService`, `WhatsAppBridgeClient` + جميع ViewModels البوابات الثلاث | **بناء كامل لخدمة الـ 40 تبويب** |
| `PharmaSystem.Modules.HR`, `Accounting`, `Inventory`, `SovereignAdmin` | `net10.0-windows` | تحديث `TargetFramework` فقط إلى `net10.0-windows` (إزالة `-10.0.19041.0`) كي تظل وحدات المنطق والنواة واختبارات `PayrollEngineTests` تترجم بنجاح كمرجع غير واجهي | **مواءمة TFM فقط بدون واجهات WinUI** |
| `PharmaUnified.Wpf.UI` *(جديد)* | `net10.0-windows` (`UseWPF=true`) | مكتبة التصميم (Pure Light Theme، ألوان دلالية، خط `Cairo` مضمن)، `VirtualizingDataGrid`، `MedicationAutoSuggestBox`، `KpiCard`، `StatusBadge`، `NotificationBannerHost`، `BarcodePreviewControl` | **إنشاء جديد (Pure WPF)** |
| `PharmaUnified.Wpf` *(جديد)* | `net10.0-windows` (`UseWPF=true`), `Microsoft.Extensions.DependencyInjection (8.0.1)` | التطبيق الموحد: `LoginWindow` متعدد الشركات، `UnifiedShellWindow` (محول POS ⇄ OutStock + Ctrl+K)، `PosWorkspaceView` (Multi-Window MDI/Tabs + 20+ حوار)، `OutstockWorkspaceView` (بوابات الصيدلية والمشتريات والمالك الـ 40)، `CustomerDisplayWindow` (شاشة العميل)، `SyncInspectorWindow`، و `DeviceSettingsWindow` | **إنشاء جديد** |
| `PharmaUnified.Pos.Tests`, `PharmaUnified.OutStock.Tests`, `PharmaSystem.Sync.Tests`, `PharmaSystem.Core.Tests` | `net10.0-windows`, `xunit`, `Microsoft.NET.Test.Sdk` | اختبارات شاملة تشمل استبدال `SeederTests` ببيانات اختبار اصطناعية (`synthetic_seed_state.json`) | **تحديث وإضافة اختبارات** |
| **أرشيف WinUI 3** (`PharmaPOS.App`, `PharmaSystem.App`, `PharmaSystem.UI`, `Directory.Build.targets`, `run_xaml_compiler.bat`, `PharmaSystem.Installer`, `seed_state.json` الحية) | معزولة / محذوفة من `PharmaSystem.sln` | تنقل/تُزال من الـ `.sln` النشط لإلغاء حيل WinUI 3 وخلو المستودع من بيانات شركة عميلة في `seed_state.json` | **أرشفة وعزل تام** |
| `PharmaUnified.Installer` *(ترقية `PharmaPOS.Installer`)* | `net10.0-windows` | حزمة النشر التنفيذية الموحدة **`PharmaUnifiedSetup.exe`** (تغلف `payload.zip` لـ `PharmaUnified.Wpf.exe` + `eg_drugs.json.gz`) مع دعم التحديث الصامت `/silent /install-dir=...` وأرقام `version_code >= 10000` وحماية مجلد `%LocalAppData%\PharmaUnified\` | **ترقية لمثبت WPF الموحد** |

---

## 3. التصميم البصري، اختصارات الكاشير، والبيئة الموحدة (UI & Hotkeys)

### 3.1 نظام الهوية البصرية (`Pure Light Theme` + `RTL Cairo`)
- **الألوان الثابتة:** خلفية عامة `#F8FAFC`، بطاقات وجداول `#FFFFFF` بحدود `#E2E8F0`، خلفيات حقول ومجسات `#F1F5F9`، نص رئيسي `#0F172A`، ثانوي `#64748B`، أساسي `#0D9488`، طبي `#0284C7`، نواقص/مشتريات `#E11D48`، تحذير `#D97706`، خطر `#DC2626`، نجاح `#16A34A`.
- **الاتجاه والخطوط:** `FlowDirection="RightToLeft"` لجميع الواجهات، مع `FlowDirection="LeftToRight"` لأكواد الباركود وأرقام الهواتف والـ JSON. يتم استخدام حزمة الخطوط `"Cairo, Segoe UI, Tahoma, Arial"` لضمان التشكيل العربي المتقن عبر كل أجهزة ويندوز دون فشل موارد خط مفقودة.

### 3.2 اختصارات الكاشير المعتمدة 1:1 مع Web POS (`PosRightSidebar.jsx` + `PosSalesWindow.jsx`)
تلتزم كل شاشات البيع باختصارات الويب الحالية منعاً لإعادة تدريب الصيادلة، مع إضافة اختصارين غير متعارضين للعمليات المطلوبة حديثاً:
- **`F1`**: فتح نافذة بيع جديدة (`OpenNewSalesWindow`)
- **`F2`**: مقتنص البدائل الذكية لنفس المادة الفعالة (`PosSubstitutesDialog`)
- **`F3` أو `/`**: تركيز مؤشر البحث والباركود فوراً
- **`F4`**: مركز تقارير الـ POS والتحليلات (`PosReportsCenterWindow`)
- **`F5`**: سداد نقدي + طباعة ريسيت 80mm وفتح الدرج (`Cash Payment + Receipt`)
- **`F6`**: سداد فيزا / محافظ / متعدد (`PosPaymentDialog` بـ Visa/Multi-Tender)
- **`F7`**: شاشة تتبع وتوصيل الدليفري (`PosDeliveryDialog`)
- **`F8`**: الأصناف السريعة الأكثر مبيعاً (`PosQuickItemsDialog`)
- **`F9`**: شاشة مرتجع المبيعات (`PosReturnsDialog`)
- **`F10`**: بورصة تبادل الرواكد (`PosDeadStockExchangeDialog`)
- **`F11`**: مركز الواتساب (`PosWhatsAppDialog`)
- **`F12`**: فتح / إغلاق الوردية والتقفيل الأعمى (`PosShiftDialog` Z-Report)
- **`Shift + Enter`**: كاش فوري سريع بدون حوار (`Quick Instant Cash Checkout`)
- **`Ctrl + 1..4`**: تبديل نوع الفاتورة (`1`: نقدي `OTC`, `2`: روشتة `Rx`, `3`: طلبية `Order`, `4`: توصيل `Delivery`) — وعند التركيز على بند: تعديل وحدة البيع (علبة/شريط)
- **`Ctrl + M`**: إضافة صنف غير مكود يدوياً
- **`Ctrl + P`**: تطبيق كود الخصم / عرض ترويجي (`Promo Code`)
- **`+` / `-` / `*` / `Delete`**: زيادة كمية، إنقاص كمية، تعديل كمية مباشر، حذف البند (مع تسجيل `LINE_ITEM_VOID` رقابياً)
- **`Esc`**: إلغاء الحوار المنبثق أو مسح بحث الفاتورة
- **إضافات غير متعارضة معتمدة لـ V1:**
  - **`Ctrl + H`**: تعليق الفاتورة الحالية في `LocalHeldBills` أو فتح درج الفواتير المعلقة (`HOLD_BILL`)
  - **`Ctrl + F9`**: تسجيل نقص OutStock فوري أو طلبية عميل مباشرة من البند المحدد في شاشة الكاشير
  - **`Ctrl + Shift + D`**: فتح درج النقدية يدوياً بدون بيع (يُسجل `NO_SALE_DRAWER_OPEN` في `LocalPosAuditLogs`)
  - **`Ctrl + K`**: لوحة الأوامر السريعة (Command Palette)

---

## 4. المصادقة الموحدة متعددة الشركات والتبديل بين المساحات (`Multi-Tenant Auth`)

### 4.1 مسار الدخول والتعامل مع تعدد الشركات (`server/hr-backend.js:5226-5830`)
1. يتصل `AuthService` بـ `POST /api/auth/login` كمسار أساسي موحد، مع خيار زر واضح `"دخول مستخدمي النواقص / المخازن"` يستدعي `POST /api/outstock/login` كمسار رديف لحسابات `2806`/`outstock_users`.
2. **معالجة حالات الخادم الموثقة:**
   - إذا رد الخادم بـ `require_company_code: true` (HTTP 400): تُظهر واجهة الدخول حقل **كود الشركة (`company_code`)** تلقائياً لإعادة الإرسال.
   - إذا رد الخادم بـ `require_workspace_selection: true` مع مصفوفة `companies[]`: تُعرض بطاقات اختيار الشركة للمستخدم ثم يُعاد إرسال الطلب متضمناً `company_id`.
   - إذا رد بـ `is_suspended: true` (HTTP 403): تُعرض رسالة الإيقاف الرسمية وتُمنع الجلسة.
   - **قاعدة ربط حسابات `/api/outstock/login` و `2806` (التي لا ترجع `company_id` أو `storage_key`):** تُربط هذه الحسابات حتمياً بـ **`company_id = "comp_primary_default"`** و `storage_key = "pharmacy-tracker-data"` (`server/hr-backend.js:240,5753`). ونظراً لأن `/api/auth/login` لحساب `2806` يتجاوز تحقق الشركة على الخادم، يمنع العميل إدخال `company_code` ثانوي عند الدخول بـ `2806`.
   - **حماية الشركات الثانوية (`IsCloudStockEnabled = (company_id == "comp_primary_default")`) — نطاق محلي مستقل محدد (`Local-Only Standalone Scope`):** نظراً لأن جداول Stock/POS/OutStock وبوابة الواتساب و`outstock_users` بالخادم غير مفصولة بـ `company_id`، يلتزم أي حساب يتبع شركة ثانوية (`company_id != "comp_primary_default"`) بما يلي: (1) يرفض العميل دخول حسابات `outstock_users`/`outstock_branches` العامة تحت كود شركة ثانوية ويقبل فقط حسابات المؤسسة (`owner`/`admin`/`branch`/`pos`/`employee`)، (2) تقرأ الفروع والموظفين وإعدادات المنظمة من `/api/settings?key={storageKey}` فقط وتفحص أكواد الكاشير محلياً من `LocalEmployees`، (3) **في `PosWorkspaceView`:** تعمل نقاط البيع (بدعم البيع التقديري `allowNegative` من كتالوج `eg_drugs.json.gz` وإدخال فواتير/باتشات محلية في `LocalStockItems` عبر `PosReceivedInvoicesDialog`)، والورديات، وذمم الآجل، والدليفري، والطباعة على SQLite `tenants/{company_id}/local_cache.db` فقط مع كتم كافة مسارات `/api/stock/*` و `/api/pos/*` و `/api/outstock/*` و VPS `/whatsapp/*` (ويتاح الواتساب فيها فقط عبر خادم محلي `:3100`)، و(4) **في `OutstockWorkspaceView`:** يُخفى/يُعطّل بالكامل كل تبويبات المشتريات والموردين والـ `iSupply`/`PharmaFly` وبوابة المالك السحابية ومحفظة OTP، وتُقتصر المساحة على **سجل نواقص وطلبات العملاء المحلي للجهاز** (`orders` و `deficiencies` في SQLite فقط) بشارة `"الوضع المحلي للشركة — المزامنة السحابية مقتصرة على الشركة الأساسية حالياً"`.
3. **حفظ الجلسة، التشغيل الأوفلاين البارد (`Cold Boot`)، وربط الفرع بالمحطة (`Workstation Branch Binding`):**
   - يُخزن التوكن (`JWT`), `company_id`, `company_code`, `storage_key`, `branchId`, وملف الصلاحيات مشفراً في `WindowsCredentialStore` (`ProtectedData` DPAPI) لدعم الاستئناف التلقائي للجلسة الأخيرة أوفلاين.
   - أثناء المزامنة أونلاين لـ `/api/settings?key={Uri.EscapeDataString(storageKey ?? "pharmacy-tracker-data")}`، تُحفظ بيانات `LocalBranches`، `posTerminals`، وأكواد/صلاحيات الموظفين (`LocalEmployees` مع عمود `UnifiedAccessJson` وتجزئات `PBKDF2` لكلمات المرور المعيّنة فقط — وأي حساب كلمة سره فارغة بالسيرفر يُلزم بدخول أونلاين واحد أولاً ولا تُحفظ أي كلمات سر افتراضية كـ `181013`/`123`/`1234` في الكود).
   - **منع تناقض صلاحية المالك أوفلاين:** لا ينسخ `/api/settings` كلمات سر المالك/الأدمن (`ownerPassword`/`adminPassword`) في أجهزة الكاشير؛ بل يقتصر الدخول البارد أوفلاين لحسابات `owner`, `admin`, `outstock_users`, و `2806` (وكذلك فتح `OutstockOwnerGateDialog` أو `PosOwnerMultiBranchHubView` أوفلاين) على توفر مُدقق `PBKDF2` محمي بـ DPAPI مُسجّل من دخول أونلاين ناجح سابق على نفس الجهاز (وإلا يتطلب التحقق أونلاين). أما اعتماد الكاشير في `PosPaymentDialog` / المرتجع فيفحص كود الموظف في `LocalEmployees` أو `POST /api/outstock/verify-employee-code`.
   - **ربط المحطة بالفرع (`TerminalCode` + `DefaultBranchId`):** يُعرّف كل جهاز كاشير في `DeviceSettingsWindow` رمز المحطة (`TerminalCode`) والفرع الافتراضي (`DefaultBranchId` من `LocalBranches`). أي دخول برقم وظيفي دون `branchId` (`owner`, `admin`, `2806`, موظف إدارة) يرتبط تلقائياً بـ `Terminal.DefaultBranchId` (أو يختار فرعاً عند أول تشغيل — لا يستخدم `'main'` الوهمي أبداً)، ويُمنع تغيير الفرع النشط أثناء وجود وردية مفتوحة على المحطة.
   - ترسل الترويسات `x-company-id`, `x-company-code`, `x-pos-terminal` مع كل طلب وتُعزل قواعد البيانات بالمسار `%LocalAppData%\PharmaUnified\tenants\{company_id ?? "comp_primary_default"}\local_cache.db` مع إزالة `seed_state.json` التجاري الحي واعتماد `TestFixtures/synthetic_seed_state.json` للاختبارات.

### 4.2 التحقق بالصلاحيات والتحويل الفوري (`Unified Workspace Switcher` — تطابق خادم `hr-backend.js:5660-5817`)
تُقرأ الصلاحيات الحقيقية الصادرة من الخادم في `unifiedAccess.permissions` (`hrPersonalPortal`, `branchManager`, `topManagement`, `outstockHandling`, `accountsSystem`) ومصفوفة `permissions` الخاصة بـ OutStock (`can_edit_items`, `can_view_orders`, `can_change_status`, `can_access_suppliers`, ..., `can_access_pharmafly`, `can_delivery_tracking`, `category_scope`):
- **صلاحية الدخول إلى `PosWorkspaceView`:** تُمنح لـ: `role == "owner"` / `isOwner`, `role == "admin"`, `role == "pos"` (`org.posTerminals[]`), `role == "branch"`, `role == "stock"` (`2806`), **أو** أي موظف HR مفعّل لديه `branchManager.enabled == true` أو `topManagement.enabled == true` أو `outstockHandling.enabled == true` (ولا تستخدم أي تسمية وهمية كـ `posCashier`). وترث الأدوار متعددة الفروع بدون `branchId` فرع المحطة (`Terminal.DefaultBranchId`).
- **صلاحية الدخول إلى `OutstockWorkspaceView`:** تُمنح لـ: `role == "owner"` (مباشرةً)، `role == "branch"` (بوابة الصيدلية الـ 12 تبويب)، `role == "outstock_*"`, `unifiedAccess.permissions.outstockHandling.enabled == true`, ولـ `role == "admin"` **فقط بعد اجتياز بوابة تحقق المالك `OutstockOwnerGateDialog`** (تحقق عبر `/api/auth/login` أونلاين أو مُدقق المالك الموثق بـ DPAPI على الجهاز أوفلاين، مطابقاً لـ `AppRoutes.jsx:3413`)؛ بينما يظل `2806` مقصوراً على POS والمخزن فقط.
- **الشريط العلوي الدائم:** يعرض زر التحويل `POS ⇄ OutStock` (`Ctrl+Shift+W`) عندما تتوفر للمستخدم صلاحية المساحتين (`owner`, `admin` بعد الفتح، `branch`, أو موظف بصلاحية `outstockHandling`).
- **قفل لوحة المالك في POS (`PosOwnerMultiBranchHubView` & `PharmaOwnerExecutiveHubView`):** لا تُضمن رموز PIN الوهمية (`1511`, `9999`, `1234`) أو كلمة سر `owner@pharma2026`؛ بل تُفتح تلقائياً للمسجل بصفة `role == "owner"`, أو بالتحقق أونلاين (أو من مُدقق المالك DPAPI المسجل مسبقاً على نفس الجهاز أوفلاين).

---

## 5. مصفوفة التطابق الكامل مع الويب (Web 1:1 Parity Specification)

### 5.1 مساحة نقاط البيع (`PosWorkspaceView`) — كافة الشاشات والـ 20+ نافذة والتقارير
1. **رأس الأوامر بـ 4 قوائم منسدلة (`PosDashboard.jsx`) + الشريط الجانبي (`PosRightSidebar.jsx`) + مدير النوافذ المتعددة (`PosMultiWindowManager`):**
   - **نوافذ البيع المتعددة (`PosMultiWindowCanvas`):** تشغيل عدة فواتير مفتوحة متزامنة (ألسنة Tabs + إمكانية فك نافذة بيع مستقلة / مقارنة) مع تحديث فوري لنوافذ **`CustomerDisplayWindow`** على الشاشة الثانية تلقائياً (`System.Windows.Forms.Screen.AllScreens` أو `SystemParameters`) بدون أي نص ثابت.
   - **كل نافذة بيع (`PosSalesTabView`):**
     - بحث سريع (>= 3 أحرف عربي/إنجليزي/مادة فعالة) + محلل باركود `Code128 / EAN13 / PharmaFly QR / GS1-128 & DataMatrix` لاستخراج `GTIN + BatchNumber + ExpiryDate`.
     - اختيار باتش تلقائي بـ `FEFO` ومنع بيع الباتش الموقوف (`is_quarantined`) مع إمكانية الاختيار اليدوي (`PosBatchSelectionDialog`).
     - بيع بالعلبة أو الشريط (`Pack / Unit`)، تحذير التداخل الدوائي (`Drug-Drug Interaction`)، مقتنص البدائل (`PosSubstitutesDialog`), صنف غير مكود (`Ctrl+M`)، كود خصم / خصم موظفين/عميل (`posDiscountService`), تقسيم التأمين (`PosInsuranceModal` / `/api/pos/insurance/policies`), وإرفاق/مسح روشتة `AI OCR` (`PosInvoiceOcrDialog` / `/api/outstock/ai/scan-prescription`).
     - **زر ونمط "تسجيل نقص OutStock من الكاشير (`Ctrl+F9`)":** إذا كان الصنف نافداً أو بطلب خاص ينشئ طلبية `OutStock` أو استعلام نواقص للعميل الحاضر مباشرة من الفاتورة.
2. **نوافذ العمليات والتحصيل والحوكمة:**
   - **`PosPaymentDialog`:** طرق السداد الـ 5 المطابقة للويب (`cash`, `card`, `telecom_wallet` لـ InstaPay/Vodafone Cash، `customer_wallet` عبر `request-otp`/`verify-otp` على الرصيد الموجب فقط `wallet_balance >= 0`، و `split`)، مع إضافة خيار **البيع الآجل المحلي (`credit_deferred`)** متاحاً كدفع مستقل أو كالجزء المتبقي داخل `split`.
     - **حكم `customer_wallet` (أونلاين فقط في `comp_primary_default` + تحقق ثم خصم ثنائي الطور):** نظراً لأن `sale-checkout` لا يخصم من محفظة العميل وأن كود OTP الخادم يسري لـ 10 دقائق فقط بالذاكرة (`server/outstock-manager.js:5347`)، يُعطّل اختيار `customer_wallet` (منفرداً أو ضمن `split`) أوفلاين وعند `IsCloudStockEnabled == false`. وعند التنفيذ أونلاين للشركة الأساسية: (1) يُرسل الكود عبر `POST .../wallet/request-otp`، (2) يُتحقق لحظياً عبر `POST .../wallet/verify-otp` (الذي يثبت `record.verified = true` دون مسح الكود قبل الخصم)، (3) عند تأكيد الدفع يُنفذ الخصم الفعلي `POST .../wallet/adjust` بإرسال **`type: "withdraw"`** (المطابق لعقد الخادم `outstock-manager.js:5400` و `posCustomerService.js:242` — يحظر إرسال `"debit"` المرفوض بـ HTTP 400!) مع `otpCode`, `employeeCode`, `verificationMethod: "otp"` قبل الحفظ المحلي والـ Outbox؛ وإن تعذر الحفظ المحلي بعد نجاح خصم المحفظة يُطلق تلقائياً استرداد تعويضي (`type: "refund_to_wallet"`).
     - **توافق `pharma_pos_sales.change_amount` (`POSContext.jsx:645` + `stock-manager.js:1418`):** يحتفظ الحقل `remainingAmount` في حمولة `POST /api/stock/pos/sale-checkout` بمعنى **الباقي النقدي المرتجع للعميل (`Math.max(0, paidAmount - totalAmount)`)** مطابقةً للويب منعاً لتلويث عمود `change_amount` في PostgreSQL؛ بينما يُحفظ صافي الدين الآجل **`creditRemainingAmount = Math.max(0, totalAmount - paidAmount)`** داخل `sale_data` JSON وفي الجدول المحلي **`LocalCustomerDebts`**. التحقق بالكود (`verify-employee-code` أو الهاش المحلي أوفلاين) ثم طباعة الريسيت وفتح الدرج.
   - **`PosReturnsDialog` (`F9`):** مرتجع مبيعات العملاء يرسل الحدث `eventType: "sale.return"` حصراً عبر `POST /api/pos/sync-event` (مطابقاً لـ `PosReturnsModal.jsx:191-199`). وإذا كانت الفاتورة الأصلية من نوع `credit_deferred` وبها رصيد آجل غير مسدد في `LocalCustomerDebts`، يُخصم مبلغ المرتجع من دين العميل أولاً ثم يُصرف الفائض فقط إن وُجد نقداً من `cashRefunds` بالوردية (بينما تُصرف مرتجعات الكاش والفيزا مباشرة من الدرج كالويب). وتُتبع الكميات المرتجعة جزئياً عبر خطوات متتالية في `LocalSalesReturns` محلياً مع تمرير لاحقة رقم المرتجع (`{invoiceNumber}#R{seq}` عند `seq >= 2`) في `sale.return` لتفادي تصادم `idempotency_key` (`server/outstock-manager.js:14181`).
   - **`PosCustomerDebtsDialog`:** تلتزم واجهة الخادم `server/outstock-manager.js:5400` برفض `type: "credit"` (HTTP 400) وتتطلب `employeeCode` صريحاً؛ لذا تُسجل وتُسوى ديون الآجل محلياً في `LocalCustomerDebts` + `LocalCustomerDebtPayments` مع طباعة إيصال السداد وتحديث حركة الدرج. وعند رغبة العميل بإيداع مبلغ مقدم/فائض في محفظته السحابية، تُرسل الواجهة **`type: "deposit"`** مع `employeeCode` الفعلي إلى `POST /api/outstock/customers/:id/wallet/adjust`.
   - **كافة الحوارات المساندة في قوائم POS الأربعة:**
     - القائمة 1 (المخزن): `PosBranchTransferReceiveDialog` (استلام تحويل بكود `/api/stock/transfers/receive-by-code` — أونلاين فقط)، `PosWarehouseReturnDialog` (أونلاين: يتحقق من `GET /api/stock/locations`؛ ففي مرتجع `central_to_supplier` يستدعي `POST /api/stock/returns`، أما في `branch_to_central` فإن لم يوجد `'loc_central'` يوجه التحويل بـ `POST /api/stock/transfers` إلى `'loc_central_main'` لتفادي خطأ FK `23503` في `stock-manager.js:3351`!)، `PosReceivedInvoicesDialog` (يعرض التحويلات المستلمة عبر `/api/stock/transfers`؛ وفي الشركة الأساسية يضم مسح فواتير المشتريات بالذكاء الاصطناعي أونلاين عبر `POST /api/stock/ai-scan-invoice` مع مطابقة الأصناف لـ `LocalMedicationCatalog`/`/api/stock/medications/search` واختيار المورد ليُسند افتراضياً لمخزون الفرع `loc_branch_{branchId}` — مع إتاحة اختيار موقع لمستوى المالك/`2806` — ثم يرفع الإضافة الحقيقية via `POST /api/stock/receipts` أونلاين فقط؛ بينما يقتصر الإدخال اليدوي المباشر في `LocalStockItems` على وضع الشركات الثانوية المستقل `IsCloudStockEnabled == false`)، `PosBranchStockDialog` (`/api/pos/inter-branch-stock`), `PosQuickItemsDialog` (تعديل محلي لأزرار الأصناف السريعة).
     - القائمة 2 (المخزون): رادار `FEFO` وتواريخ الصلاحية، `PosDeadStockExchangeDialog` (يستعلم أونلاين عن المخزون قريب الانتهاء عبر `GET /api/stock/locations` و`/api/stock/branches/{branchId}/sub-warehouses` ثم `GET /api/stock/balances?locationId={locId}&filter=near_expiry` متقاطعاً مع `/api/stock/batches` لحالة الحجز `is_quarantined` — شامل المستودع الرئيسي للفرع ومستودعاته الفرعية — مع اختيار وجهة وإنشاء إذن تحويل معلق `pending_approval` via `POST /api/stock/transfers` وخيار `/dispatch` للمصرح لهم)، `PosScrapStockDialog` (`/api/stock/scrap` — مقيّد بأصناف ذات `ServerMedicationId` وباتش معروف)، `PosItemCardexDialog` (`/api/stock/ledger`)، `PosLabelPrintDialog` (طباعة باركود `50x25mm` وفق قوالب `/api/stock/label-templates`).
     - القائمة 3 (العملاء): `PosCustomerDialog`, `PosCustomerHistoryDialog`, `PosCustomerDebtsDialog` (تُسجل الديون على مستوى محطة الفرع في `LocalCustomerDebts` مع شارة توضيحية), `PosPatientHistoryDialog` (يحفظ `drug_allergies`, `chronic_diseases`, و `clinical_notes` في `LocalPatientProfiles` + يدمج وسم `[CLINICAL_JSON:{...}]` داخل حقل `outstock_customers.notes` مع الحفاظ على الملاحظات وإرسال `fullName` و `whatsappPhone` عند المزامنة), `PosChronicRefillDialog`.
     - القائمة 4 (التقارير والواتساب والمالك): `PosReportsCenterWindow` (نظراً لأن `GET /api/pos/sales` و `sales-summary` بالخادم تقبل تاريخاً واحداً فقط `?date=YYYY-MM-DD`: تقرأ فلاتر `today` و `yesterday` السحابة والمحلي مع إزالة التكرار، بينما تجمع فلاتر `week`/`month`/`custom` من المحلي ومن جدول الكاش `LocalCloudSalesCache` مع زر اختياري `"مزامنة الأيام الناقصة"` بحد أقصى 31 يوماً وتخزين الملخصات بدون `rx_image`؛ وتبقى `shifts` و `security` محلية لنقطة البيع بتوضيح صريح عند الدخول عن بعد)، `PosWhatsAppDialog`, `PosOwnerMultiBranchHubView`, `PharmaOwnerExecutiveHubView`, و `PosShortcutsGuideDialog`.

### 5.2 مساحة نواقص الأدوية والمشتريات (`OutstockWorkspaceView`) — مطابقة دقيقة 100% لـ `OutstockSystemView.jsx`

#### أ) بوابة الصيدلية / الفرع (12 تبويباً مطابقة لـ `OutstockSystemView.jsx:1099`)
| المعرف المطابق للويب (`activeTab`) | المقابل في WPF View | الوظيفة والربط البرمجي |
| :--- | :--- | :--- |
| `orders` | `PharmacyOrdersView` | سجل طلبيات العملاء، طلب جديد (+ AI مسح روشتة)، تسديد عربون، تسليم وتسوية، حذف بند، تنبيه واتساب، شكوى تأخير |
| `branch_orders` | `BranchInternalOrdersView` | طلبيات التزويد للفرع، متابعة حالة المشتريات، استلام لصالح مخزون الفرع (`receive-branch-stock`) |
| `transferred_orders` | `TransferredOrdersView` | الطلبيات المحولة بين الفروع وتأكيد استلامها |
| `order_returns` | `PharmacyOrderReturnsView` | مرتجعات طلبيات العملاء والفرع، الردود عليها وتحديث الرصيد |
| `customers` | `OutstockCustomersView` | عملاء الفرع الموحدين مع POS، رصيد المحفظة (OTP)، الذمم المحلية، واستيراد جماعي |
| `procurement_tracking` | `PharmacyDeliveryTrackingView` | متابعة حالة توصيل وتجهيز الأصناف المستلمة من المشتريات بالفرع |
| `deficiencies` | `PharmacyDeficienciesView` | نواقص أرفف الصيدلية وإعادة الطلب (`deficiencies/reorder`) والربط بالتنبؤ (`predictive/restock-suggestions`) |
| `branch_medication_search` | `BranchMedicationSearchView` | البحث المتقدم في الكتالوج، البطاقة الشاملة للدواء (`master-card`), البدائل، اقتراحات التحويل من فروع أخرى (`transfer-suggestions`) |
| `inquiries` | `PharmacyInquiriesView` | الاستعلام وتصحيح بيانات/أسعار الأصناف (`medication-requests`)، متابعة رد المشتريات، وتحويل الرد لطلبية |
| `restocked_items` | `PharmacyRestockedItemsView` | الأصناف العائدة للسوق للتواصل مع العملاء وتسجيل `contacted` |
| `pharmacy_complaints` | `PharmacyComplaintsView` | رفع ومتابعة شكاوى التأخير أو العجز تجاه المشتريات والمالك |
| `whatsapp` | `OutstockWhatsAppView` | مركز الواتساب الكامل (إرسال إشعارات الفرع + حالة الجلسة + ربط QR عند التصريح) |

#### ب) بوابة المشتريات والتجميل (مضبوطة بـ `allowedProcurementTabs` في `OutstockSystemView.jsx:862-887`)
| المعرف المطابق للويب (`activeTab`) | المقابل في WPF View | شرط الصلاحية والربط البرمجي |
| :--- | :--- | :--- |
| `branch_orders` | `ProcurementAggregatedOrdersView` | مصفوفة التجميع الذكي لكل الفروع (`procurement/aggregated`), ردود فردية وجماعية (`item-action`, `batch-item-actions`), تحويل نوع الصنف (`convert-item-type`), ورادار SLA (`OutstockSlaEngine`) |
| `customer_returns` | `ProcurementCustomerReturnsView` | مشروطة لـ Cosmetics بـ `can_access_order_returns`؛ مراجعة واعتماد مرتجعات الفروع (`order-returns/:id/reply`) |
| `procurement_inquiries` | `ProcurementInquiriesView` | الرد على استفسارات الفروع واعتماد إضافة دواء جديد (`approve-new-item`) |
| `delivery_tracking` | `ProcurementDeliveryTrackingView` | `can_delivery_tracking`؛ تتبع خطوط سير وتسليم الأصناف لكل الفروع |
| `unavailable_items` | `ProcurementUnavailableItemsView` | سجل العجز السوقي، إضافة يدوية، استيراد، وإشعار إعادة التوفر |
| `procurement_responded_archive` | `ProcurementRespondedArchiveView` | أرشيف كل الأصناف التي تم حسمها والرد عليها |
| `procurement_restocked_items` | `ProcurementRestockedItemsView` | إدارة الأصناف المعاد توفيرها وبث التنبيهات (`notify-restocked`) |
| `procurement_suppliers` | `ProcurementSuppliersCenterView` | **بـ 6 تبويبات فرعية مطابقة للويب (`lines 529-566`):** (1) `accounts`: حسابات الموردين وحدود الائتمان الشهرية وترحيلها والتسويات (`settle`, `payments`) (2) `order_receiving`: استلام ومطابقة فواتير التوريد (`order-receipts`) (3) `invoices`: فواتير الموردين والأرشفة لـ Drive (`supplier-invoices`) (4) `withdrawals`: مسحوبات الفروع الشهرية (`branch-withdrawals`) (5) `discounts_comparison`: مقارنة خصومات الشركات + تكامل **i'SUPPLY** (فحص الجلسة، المزامنة، العروض `isupply/*`) (6) `pharmafly_sync` (بشرط `can_access_pharmafly`): ربط PharmaFly ومفاتيح الفروع وسجلها |
| `procurement_team` | `ProcurementTeamView` | إدارة أعضاء فريق المشتريات وتخصيص الفروع والـ `category_scope` |
| `procurement_whatsapp` | `ProcurementWhatsAppView` | إشعارات الواتساب وإدارة الجلسة والحملات عبر `whatsapp-server.js` |
| `procurement_medications` | `ProcurementMedicationsCatalogView` | الكتالوج المركزي: إضافة/تعديل/حذف، تحديث الأسعار الفردي والمجمع بالقرارات، `price-audit-logs`, ومزامنة السحابة (`sync-cloud`) |
| `procurement_complaints` | `ProcurementComplaintsView` | الرد ومعالجة الشكاوى الواردة من الفروع |
| `cosmetics_customers` | `CosmeticsCustomersCrmView` | يظهر لـ `cosmetics_officer` أو `can_access_cosmetics_customers`؛ عملاء التجميل وحملات الواتساب الترويجية (`cosmetics/send-promo-whatsapp`) |

#### ج) بوابة المالك والإدارة العليا في OutStock (16 تبويباً مطابقة لـ `OutstockSystemView.jsx:1108-1124 + 2516`)
`owner_branches` (تضم طلبيات وأرصدة كل الفروع), `owner_returns`, `owner_complaints`, `owner_inquiries`, `owner_procurement` (مع الاقتراحات التنبؤية `predictive/*`), `owner_procurement_team_kpi`, `owner_procurement_responded`, `owner_procurement_speed` (تقارير SLA), `owner_financial_reports` (`reports/financial`), `owner_employee_sales`, `owner_suppliers`, `owner_team`, `owner_medications`, `owner_customers`, **`owner_whatsapp`** (مركز واتساب المالك الكامل + QR Pairing + Broadcast), و **`owner_settings`** (إعدادات OutStock والدورات `cycles-config`, صلاحيات الفروع `settings/branch-permissions`, النسخ الاحتياطي واستعادة `admin/backups`, والتصفير السيادي المحمي `admin/purge-system`).

---

## 6. طبقة البيانات، المزامنة أوفلاين، والبث اللحظي

### 6.1 قاعدة البيانات المحلية المقسمة (`PharmaDbContext`) وكتالوج الأدوية الكامل
- **مسار قاعدة البيانات لكل شركة:** `%LocalAppData%\PharmaUnified\tenants\{company_id}\local_cache.db` بإعدادات `Journal Mode=WAL; Busy Timeout=5000; Synchronous=NORMAL`.
- **تهيئة كتالوج الأدوية من اليوم الأول (`CatalogSeeder` + تفادي تضارب الباركود والمعرّفات):**
  - يُضغط ويرفق `server/data/eg_drugs.json.gz` (5.98 ميجابايت) مع مخرجات `PharmaUnified.Wpf`.
  - عند الإقلاع الأول لأي قاعدة بيانات جديدة (إن كان `COUNT(LocalMedicationCatalog) < 1000`)، يُشغل مسار غير متزامن `SeedFromCompressedGzipAsync` يقرأ التدفق المضغوط ويدرج كل الأصناف دفعة واحدة بمعاملة SQLite وحيدة، مع ملء `NormalizedArabicName` (توحيد الألف والهمزات والتاء المربوطة والأرقام الهندية) وبناء **فهرس غير فريد** `IX_LocalMedicationCatalog_Barcode` على `Barcode` (نظراً لوجود أصناف مميزة تشترك بنفس الباركود مثل `6221000000010` بين شراب وعلبة في `eg_drugs.json`).
  - يُحفظ المعرف المحلي الثابت `"eg-*"` في حقل `CatalogSeedKey`، وتظل قيمة `ServerMedicationId = NULL` إلى أن يطابق البحث الأونلاين (`/api/stock/medications/search` أو `/api/outstock/medications/search`) المعرف السحابي الحقيقي (UUID أو `eg-*` المعتمد).
  - **عند مسح باركود مشترك بين أكثر من صنف بالـ POS:** تُفتح قائمة اختيار سريعة باللوحة (سهم أعلى/أسفل + Enter) لاختيار الشكل الدوائي والعبوة الدقيقة. وفي حمولة `sale-checkout` أوفلاين، يُرسل `productId = ServerMedicationId` إن كان مُحققاً، أو **`productId = null` مع إرسال `tradeNameAr` و `tradeNameEn` و `barcode` الدقيقة** ليستعلم السيرفر بالاسم أولاً (`stock-manager.js:1444`) دون إثارة خطأ FK `23503`.
- **مصفوفة الجداول المحلية (التصنيف الصارم بلا لبس):**
  1. **الجداول الـ 12 القائمة (تُصان وتُوسع بإضافة أعمدة غير تكسيرية):** `OutboxOperations`, `LocalEmployees` (`+ UnifiedAccessJson TEXT NULL`), `LocalBranches`, `LocalRequests`, `LocalOrgSettings`, `LocalFaceDescriptors`, `LocalMedicationCatalog`, `LocalStockItems`, `LocalSalesOrders`, `LocalSalesOrderLines`, `LocalAccountLedger`, `LocalSystemUsers`.
  2. **جداول محلية للجهاز (Terminal-Local في SQLite بدون تعديل خادم — مثل Web `localStorage`):** `LocalPosShifts` (`(CompanyId, BranchId, TerminalCode)`), `LocalHeldBills` (`(CompanyId, BranchId, TerminalCode)`), `LocalQuickItems` (`(CompanyId, BranchId, TerminalCode)`), `LocalCustomerDebts` & `LocalCustomerDebtPayments` (`(CompanyId, BranchId, CustomerId)` بالمحطة), `LocalPatientProfiles` (`CustomerId PRIMARY KEY`), `LocalDeliveryPilots`, `LocalDeliveryZones`, `LocalDeliverySettlements`, `LocalPosAuditLogs`, `LocalChronicRefills`.
     *(ملاحظة معمارية لـ `LanPeerSyncEngine`: يظل محرك UDP على المنفذ `45892` مُشعراً استشارياً خفيفاً داخل شبكة الفرع لإخطار الأجهزة الشقيقة بتحديث أرصدة المخزون بعد عمليات البيع أو الفواتير، وليس محرك مزامنة قواعد بيانات موزع عبر إعادة التشغيل).*
  3. **جداول الكاش التشغيلي المرتبطة بـ APIs الخادم الحية:** `LocalCloudSalesCache` (ملخصات `/api/pos/sales?date=` للأيام المؤرشفة بدون `rx_image`), `LocalSalesReturns` (`/api/pos/sync-event` للعملاء عبر `sale.return` + تتبع المرتجعات الجزئية المتعاقبة), `LocalLabelTemplates` (`/api/stock/label-templates`), `LocalDiscountConfig` (`/api/pos/discounts/config`), `LocalInsurancePolicies` (`/api/pos/insurance/policies`), `LocalCustomers` & `LocalCustomerWalletTx` (`/api/outstock/customers*`), `LocalOutstockOrders`, `LocalOutstockOrderItems`, `LocalOutstockOrderReturns`, `LocalOutstockDeficiencies`, `LocalMedicationRequests`, `LocalOutstockComplaints`, `LocalSuppliers`, `LocalSupplierInvoices`, `LocalSupplierPayments`, `LocalOrderReceipts`, `LocalBranchWithdrawals`, `LocalUnavailableItems`, `LocalProcurementCycles`, `LocalOutstockSettings`, `LocalSyncCheckpoints`.

### 6.2 سياسة الكتابة أوفلاين والتوجيه الحتمي (`IOutboxEndpointRouter`)

| النطاق والعملية | الوضع أوفلاين | سياسة المزامنة والتوجيه الدقيق |
| :--- | :--- | :--- |
| بيع POS مكتمل (`pos_sale + create` شامل الآجل أو الدفع المقسم غير `customer_wallet`) | **مسموح 100% أوفلاين** | يُحفظ محلياً فوراً ويُطبع، وتُدرج عملية في Outbox ترسل جسم JSON مباشرة إلى `POST /api/stock/pos/sale-checkout` مع `X-Idempotency-Key` بحيث يظل `remainingAmount` = فائض الكاش (`change_amount`) ويُدرج `creditRemainingAmount` ضمن الحمولة |
| بيع `customer_wallet` (OTP منفرد أو ضمن `split`) | **أونلاين فقط (`IsCloudStockEnabled == true`)** | تحقق OTP وخصم `wallet/adjust` (`type: "withdraw"`) متزامناً قبل الحفظ المحلي والـ Outbox |
| مرتجع مبيعات العملاء (`pos_sale_return`) أو حدث POS (`pos_sync_event`) | **مسموح أوفلاين** | `POST /api/pos/sync-event` مع `eventType: "sale.return"` |
| هالك (`stock_scrap`) ومرتجع الموردين (`warehouse_return: central_to_supplier`) | **مسموح للأصناف المزامنة فقط (`ServerMedicationId != null` + `BatchId != null`)** | `POST /api/stock/scrap` و `POST /api/stock/returns` (`central_to_supplier`) |
| استلام فواتير واستيراد OCR (`receipts`, `ai-scan-invoice`), تحويل الرواكد ومرتجع الفرع للمركزي (`transfers`, `branch_to_central`), واستلام تحويل بكود (`receive-by-code`) | **أونلاين فقط في الشركة الأساسية** | تُنفذ مباشرة أمام `/api/stock/ai-scan-invoice` ثم `/api/stock/receipts`، `/api/stock/transfers` (شاملاً تحويل `branch_to_central` عند غياب `'loc_central'`)، و `/api/stock/transfers/receive-by-code` |
| طلبية OutStock جديدة (`outstock_order + create`) | **مسموح أوفلاين** (وإن كان العميل محلياً جديداً `local_cust_*` يُرسل **`customerId: null`** مع كامل كائن `customer` وبذلك يطابق الخادم الهاتف أو ينشئه آلياً بلا خطأ FK `23503`) | يولد `local_ord_{guid}`؛ يُرفع عند الاتصال عبر `POST /api/outstock/orders` |
| تعديل / إضافة أو حذف بند / تعديل عربون على طلبية **غير مزامنة بعد** (`local_ord_*`) | **مسموح أوفلاين (Fold-on-Pending)** | **دمج مباشر (`Fold`) داخل جسم `PayloadJson` لعملية الـ `create` المعلقة في Outbox** قبل رفعها، أو إلغاء صف الـ `create` إذا أُلغيت الطلبية بالكامل؛ فلا تتولد أبداً عمليات تابعة لمعرّفات `item_*` غير موجودة بعد! |
| تعديل/عربون/حذف/تسليم/إلغاء بند/مرتجع على طلبية **مزمنة سابقاً** (`serverId != null`) + إعادة طلب نقص (`deficiencies/reorder`) | **أونلاين فقط (يتطلب `serverId != null` + اتصال نشط)** | محجوب في الواجهة أوفلاين لتفادي تعارضات أقفال رد المشتريات واشتراطات الخادم (`outstock-manager.js:4369,5033,5587,9284`) |
| عميل OutStock جديد/تحديث، استعلام دواء جديد (`medication-requests`)، شكوى على طلبية مزامنة | **مسموح أوفلاين** | `POST /api/outstock/customers` (إذا رد السيرفر بـ HTTP 400 لتكرار رقم الهاتف، تجلب الخدمة العميل عبر `GET /api/outstock/customers?phone=...` وتوحّد معرّفه محلياً بدل عزله!)، `medication-requests`, `orders/:serverId/complaint` |
| **عمليات المشتريات والموردين المالية وحساسات OTP والإعدادات الحاكمة:** فواتير الموردين، استلام طلبيات الموردين، تسويات وسحوبات الموردين، سحوبات الفروع، أفعال المشتريات المجمعة، اعتماد صنف جديد، تسعير المركزي، إعدادات الدورات والصلاحيات، محفظة العميل OTP (`wallet/adjust`), تصفير النظام، `iSupply`, `PharmaFly` | **قراءة من الكاش محلياً، التعديل محظور أوفلاين** (تُعرض شارة واضحة "يتطلب اتصالاً مباشراً بالخادم") | تُنفذ مباشرة أمام API مع Lock واضح أثناء الطلب وتحديث الكاش المحلي والـ UI فوراً بالاستجابة الحية |

- **معالجة أخطاء Outbox في `SyncBackgroundEngine` (`OutboxRetryClassifier` — متوافق مع `IdempotencyShield` 45s TTL وأخطاء قاعدة البيانات المؤقتة):**
  - **`TransientFailure` (إعادة محاولة بـ Backoff `15s -> 50s -> 2m -> 5m`):** انقطاع الشبكة (`HttpRequestException`), `TaskCanceledException`، HTTP `408`, `429`, `502`, `503`, `504`، HTTP `409 Conflict` بقفل `IN_PROGRESS` (`isDuplicate: true` / `"قيد المعالجة"` بمهلة دنيا `>= 50s`)، **وكذلك استجابات HTTP `500` العامة أو المؤقتة (PostgreSQL pool/deadlock/timeout) بحد أقصى `5 محاولات` (`MaxAttempts = 5`) قبل النقل للحجز اليدوي إن استمر فشلها**.
  - **`Quarantined` (عزل فوري على `Attempt 1` في `SyncInspectorWindow` دون إيقاف الطابور):** استجابات HTTP `4xx` غير قفل التزامن ومطابقة العملاء المكررة (`400`, `401`, `403`, `404`, `409` تعارض نهائي, `422`)، **أو** استجابات HTTP `500` الحاملة لأخطاء قيود SQL الحتمية غير القابلة للإعادة (`23503`, `23505`, `violates check constraint`, `invalid input syntax`).

### 6.3 البث اللحظي وتحديثات ويندوز الآمنة (`SocketIoRealtimeClient` + `app:update_available`)
- تطبيق بروتوكول Engine.IO v4 + Socket.IO v4 فوق `System.Net.WebSockets.ClientWebSocket` مباشرة (`wss://{host}/socket.io/?EIO=4&transport=websocket` أو `ws://`): إرسال حزمة `40{"token":"..."}` والرد بـ `3` على نبضة `2` وإرسال `42["join_room",{...}]`.
- استقبال ومعالجة أحداث POS/Stock/OutStock/Auth (`pos:sale_synced`, `stock:transfer_*`, `stock:balance_updated`, `stock:batch_quarantined`, `outstock:*`, `auth:session_revoked`, `permissions:employee_access_updated`) وإطلاق أحداث C# داخلياً لتحديث الشاشات والكاش فورياً.
- **حماية تحديثات التطبيق (`app:update_available` & `/api/app/update-manifest?platform=windows`):** نظراً لأن مسار REST `/api/app/update-manifest` (`server/hr-backend.js:6851-6862`) لا يعيد حقل `platform` في JSON ويرد افتراضياً بملف أندرويد `.apk` عند غياب سجل ويندوز (`6866`):
  - **عند فحص REST (`/api/app/update-manifest?platform=windows`):** يقبل التحديث فقط إذا كان `download_url` لا ينتهي بـ `.apk` وينتهي بـ `.exe` أو `.msi` أو `.zip` وتجاوز `latest_version_code` إصدار الويندوز الحالي (`>= 10000`)؛ ولا يشترط وجود `platform` في JSON الاستجابة.
  - **عند استقبال Socket.IO `app:update_available`:** يتحقق من `platform == "windows"` **مع** امتداد `.exe`/`.msi`/`.zip`.
  - عند توفر تحديث ويندوز معتمد، يتيح `NotificationBannerHost` تنزيل `PharmaUnifiedSetup.exe` وتشغيل الترقية الصامتة (`/silent /install-dir=...`) مع الحفاظ الكامل على `%LocalAppData%\PharmaUnified\`.

---

## 7. الطباعة الصامتة، الباركود، مركز الواتساب، وخطة التحقق

### 7.1 محرك الطباعة والدرج والملصقات (Zero-External-NuGet Native Pipeline)
1. **الطابعات والإعدادات المحلية (`DeviceSettingsWindow`):** تعيين واختبار `ReceiptPrinterName` (80mm/58mm), `BarcodeLabelPrinterName` (50x25mm), `DocumentPrinterName` (A4/PDF).
2. **الريسيت الحراري (`ThermalReceiptRenderer` + `EscPosThermalDriver`):**
   - رسم الفاتورة وبوليصة التوصيل وZ-Report بـ WPF `DrawingVisual` + `Cairo` (عرض `576px` لـ 80mm و `384px` لـ 58mm @ 203 DPI)، تحويلها لـ Bitmap أحادي اللون، وتغليفها بأوامر ESC/POS `GS v 0` مع `GetPaperCutCommand()` (`GS V 66 0`) وإرسالها صامتاً عبر `winspool.drv` (تضمن ظهور العربية بشكل مثالي 100% دون مشاكل CodePage)، مع دعم وضع بديل `WpfFlowDocumentSilent` عبر `System.Printing.PrintQueue`.
   - فتح درج النقدية (`KickCashDrawer`: `ESC p 0 25 250`) تلقائياً عند وجود دفع نقدي أو زر `NO_SALE`.
3. **ملصق الباركود `50x25mm` (`BarcodeLabelEngine`):** تطبيق خوارزمية **Code128 Set B/C** خالصة بـ C# ورسمها عبر `DrawingVisual` بـ WPF للطباعة الصامتة وفق قالب `/api/stock/label-templates`.
4. **التقارير وفواتير A4 و Excel (صفر حزم إضافية):**
   - التقارير والفواتير الرسمية: توليد WPF `FixedDocument` / `FlowDocument` للطباعة المباشرة أو التصدير الصامت عبر `Microsoft Print to PDF` / `.xps` (وإتاحة `/whatsapp/render-pdf` أونلاين عند إرسال الفواتير للواتساب).
   - التصدير الجدولي لـ Excel: توليد ملفات **UTF-8 with BOM `.csv`** و **SpreadsheetML Excel XML (`*.xls`)** بأعمدة عربية RTL منسقة وتظليل صفوف جاهزة للفتح المباشر في Microsoft Excel.

### 7.2 مركز الواتساب الكامل (`WhatsAppBridgeClient` + `QrBitmapEncoder` عبر VPS Proxy / خادم محلي اختياري)
- **طوبولوجيا الاتصال (لا حزم Node/Chromium مدمجة بالمثبت وعزل الشركات الثانوية):** للشركة الأساسية (`comp_primary_default`) يتصل مركز الواتساب افتراضياً بالبوابة الوسيطة الموثقة على الخادم **`{ServerBaseUrl}/whatsapp/*`** (عبر Nginx Reverse Proxy المعتمد للويب)، مع إعداد اختياري متاح في `DeviceSettingsWindow` للاتصال بخادم LAN/محلي (`http://127.0.0.1:3100`) إن شغّله الفرع بـ `run_whatsapp_server.bat`. أما الشركات الثانوية (`company_id != "comp_primary_default"`) فيُمنع اتصالها بـ `{ServerBaseUrl}/whatsapp/*` أو `/api/outstock/whatsapp/*` المشتركة وتعمل فقط إذا عُيّن لها خادم محلي خاص `:3100`.
- **المسارات الفعلية في `server/whatsapp-server.js` وإدارة الجلسات (`sessionId`):**
  - استعلام الحالة وصورة QR مباشرة عبر **`GET /whatsapp/status?sessionId=...`** (التي تُرجع `qrCodeDataUrl` أو `qr` داخل JSON — بدون مسار `/whatsapp/qr` غير الموجود بالخادم!)، وإدارة الجلسة عبر `POST /whatsapp/restart`, `POST /whatsapp/logout`, `POST /whatsapp/force-reset`.
  - إرسال الرسائل الفردية عبر Express (`/api/outstock/whatsapp/send`, `/api/outstock/orders/:id/whatsapp`, `/api/outstock/cosmetics/send-promo-whatsapp`). وعند الإرسال الجماعي (`/send-bulk`)، تُستخدم الجلسة الموحدة النشطة **`sessionId = "hr_main"`** (أو تكرار آمن عبر `/api/outstock/whatsapp/send` عند تفعيل جلسات الفروع `branch_{id}` / `procurement`) لتفادي خلل الجلسة المقطوعة في `whatsapp-server.js:1111`.
  - عرض الـ **QR Code** من `qrCodeDataUrl` (Bitmap PNG جاهز أو ترميز نص `qr` عبر `QrBitmapEncoder` بـ C#) مع مؤقت التحديث ومؤشر الحالة (`CONNECTED` / `QR_READY` / `DISCONNECTED`).

### 7.3 خطة التحقق الميداني (`Verification Gates`)
- اجتياز بناء الحل الكامل على `.NET 10`: `dotnet build src-windows/PharmaSystem.sln -c Release` بصفر أخطاء.
- اجتياز اختبارات xUnit: `dotnet test src-windows/PharmaSystem.sln --no-restore` شاملة اختبارات البحث والنطق العربي، `FEFO` ومنع الباتش الموقوف، `Outbox` (`Fold-on-Pending` وتصنيف الـ 4xx/500 إلى `Quarantined`)، تعدد الشركات وعزل الـ DB، `Code128` و ESC/POS Raster bytes، وViewModels نقاط البيع والنواقص الـ 40، بالإضافة لتحديث خريطة `graphify update .`.
