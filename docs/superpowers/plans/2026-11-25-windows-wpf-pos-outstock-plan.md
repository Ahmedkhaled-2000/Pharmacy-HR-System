# Unified WPF (.NET 10) POS & OutStock Windows Application Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild and consolidate the Pharmacy Windows Desktop application onto pure **WPF (.NET 10 / `net10.0-windows`)**, uniting **POS** and **OutStock** into one single native RTL desktop suite (`PharmaUnified.Wpf`) with 1:1 Web functional parity, full offline SQLite + Outbox reliability, and direct ESC/POS + barcode thermal printing.

**Architecture:** Archive all legacy WinUI 3 app/UI shells (`PharmaPOS.App`, `PharmaSystem.App`, `PharmaSystem.UI`, `Directory.Build.targets`, `run_xaml_compiler.bat`) and retarget all shared core/infrastructure/module libraries cleanly to `net10.0-windows`. Layer pure WPF UI (`PharmaUnified.Wpf.UI` + `PharmaUnified.Wpf`) cleanly on top of upgraded offline-first domain engines (`PharmaSystem.Modules.POS`, `PharmaSystem.Modules.OutOfStock`) and fixed SQLite WAL, multi-tenant DPAPI Auth, `Fold-on-Pending` Outbox sync, `ClientWebSocket` Socket.IO v4, and zero-external-NuGet ESC/POS/Code128 printing (`PharmaSystem.Infrastructure`).

**Tech Stack:** C# / .NET 10 SDK (`10.0.404`, `net10.0-windows`, WPF), `CommunityToolkit.Mvvm (8.3.2)`, `Microsoft.Data.Sqlite (8.0.10)`, `Polly (8.4.2)`, `Microsoft.Extensions.DependencyInjection (8.0.1)`, `Microsoft.Extensions.Http (8.0.1)`, `System.Security.Cryptography.ProtectedData (8.0.0)`, `System.Net.WebSockets.ClientWebSocket`, `System.Printing`, `winspool.drv`, `xUnit (2.9.2)`.

**Spec:** [2026-11-24-windows-wpf-pos-outstock-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-24-windows-wpf-pos-outstock-design.md) (`PS-WIN-WPF-2026-001`)

## Global Constraints
- **.NET Target & Dependencies:** Target `net10.0-windows` exclusively using already-cached NuGet packages (`CommunityToolkit.Mvvm`, `Microsoft.Data.Sqlite`, `Polly`, `Microsoft.Extensions.*`, `System.Security.Cryptography.ProtectedData`, `xUnit`) — **zero** new external NuGet UI/PDF/Excel package downloads (`ClosedXML`, `QuestPDF`, `SocketIOClient`).
- **Native WPF Only:** Pure WPF + XAML + `Pure Light Theme` (`#F8FAFC` / `#FFFFFF` / `#0D9488` / `#0284C7` / `#E11D48`), `FlowDirection="RightToLeft"` (`FlowDirection="LeftToRight"` for codes/phones/barcodes), font stack `"Cairo, Segoe UI, Tahoma, Arial"`; **no** WebView2 or Electron shells.
- **Zero Backend or Database Mutations (`AGENTS.md` Rule #2):** Never modify `server/*.js` or PostgreSQL/Supabase schemas; every client call must strictly conform to verified live API contracts.
- **Security & Multi-Tenancy:** Partition SQLite DBs at `%LocalAppData%\PharmaUnified\tenants\{company_id ?? "comp_primary_default"}\local_cache.db`; enforce `IsCloudStockEnabled = (company_id == "comp_primary_default")`; ship zero customer production `seed_state.json` data and zero hardcoded password/PIN backdoors (`saif/181013`, `admin/123`, `1511`, `9999`, `1234`, `owner@pharma2026`).
- **Build & Test Discipline:** Pass `--no-restore` when packages are cached; verify every task with green `dotnet test` / `dotnet build`; update knowledge graph via `graphify update .` upon code modifications.

## Review Focus
1. **Shared/Duplicate Barcodes & Offline `ServerMedicationId == null` Checkout:** Scanning shared barcode `"6221000000010"` (`eg-1` syrup vs `eg-2` tabs) from `eg_drugs.json.gz` must not fail SQLite `UNIQUE` constraint, must trigger disambiguation in `PosSalesViewModel`, and must serialize `productId = null` + exact `tradeNameAr` / `tradeNameEn` / `barcode` into Outbox `sale-checkout` (preventing PostgreSQL FK `23503`). *(Pinned in Task 2 Step 1, Task 5 Step 1, Task 6 Step 1)*
2. **Sequential Partial Customer Returns (`F9`) vs Server `retIdempKey`:** Performing a second partial return on the same invoice item must pass `invoiceNumber = "{orig}#R{seq}"` (`seq >= 2`) to `POST /api/pos/sync-event` (`sale.return`), avoiding server `ON CONFLICT DO NOTHING` loss while decrementing `LocalCustomerDebts` before drawer `cashRefunds`. *(Pinned in Task 6 Step 1)*
3. **`OutboxRetryClassifier` vs `IdempotencyShield` 45s Lock & Transient PG `500`s:** HTTP `409` with `isDuplicate: true` / `"قيد المعالجة"` must schedule `TransientFailure` with minimum `>= 50s` backoff; unknown/pool/deadlock `500` JSON errors retry up to `MaxAttempts = 5`, while deterministic SQL errors (`23503`/`23505`/`violates`) quarantine immediately on attempt 1. *(Pinned in Task 4 Step 1)*
4. **Offline OutStock Order Folding & Duplicate Phone Customer Reconciliation:** Editing/adding/removing items or changing deposit on an unsynced `local_ord_*` order must mutate the pending `create` payload atomically (`Fold-on-Pending`), omit `local_cust_*` IDs on `POST /api/outstock/orders`, and resolve `HTTP 400` duplicate phone on `POST /api/outstock/customers` via `GET .../customers?phone=...`. *(Pinned in Task 4 Step 1 & Task 7 Step 1)*
5. **Secondary Tenant & Role Gate Enforcement (`2806`, `admin`, `OutstockOwnerGate`, No Hardcoded PINs):** Attempting secondary `company_code` with `2806` or logging into `outstock_*` under non-primary tenants is rejected client-side; `IsCloudStockEnabled == false` mutes all cloud Stock/POS/OutStock/VPS WhatsApp routes; cold offline login fails without prior online DPAPI verifier or synced non-empty password hash; `admin` requires `OutstockOwnerGate` before entering `OutstockWorkspaceView`. *(Pinned in Task 3 Step 1 & Task 9 Step 1)*

---

### Task 1: Governance Cutover & Clean `.NET 10` Solution Restructuring

**Files:**
- Modify: `AGENTS.md:18-30`
- Modify: `ARCHITECTURE.md` (desktop blueprint section)
- Modify: `src-windows/PharmaSystem.sln`
- Modify: `src-windows/Directory.Build.props`
- Delete / Archive: `src-windows/Directory.Build.targets`, `src-windows/src/PharmaSystem.App/run_xaml_compiler.bat`, `src-windows/assets/seed_state.json`, WinUI csprojs (`PharmaPOS.App`, `PharmaSystem.App`, `PharmaSystem.UI`, `PharmaSystem.Installer`) moved cleanly under `src-windows/archive/` or removed from `.sln`
- Modify: `src-windows/src/PharmaSystem.Core/PharmaSystem.Core.csproj`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/PharmaSystem.Infrastructure.csproj`
- Modify: `src-windows/src/PharmaSystem.Modules.POS/PharmaSystem.Modules.POS.csproj`
- Modify: `src-windows/src/PharmaSystem.Modules.OutOfStock/PharmaSystem.Modules.OutOfStock.csproj`
- Modify: `src-windows/src/PharmaSystem.Modules.{HR,Accounting,Inventory,SovereignAdmin}/*.csproj`
- Modify: `src-windows/tests/PharmaSystem.{Core,Pos,Sync}.Tests/*.csproj`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/PharmaUnified.Wpf.UI.csproj`
- Create: `src-windows/src/PharmaUnified.Wpf/PharmaUnified.Wpf.csproj`, `App.xaml`, `App.xaml.cs`
- Create: `src-windows/tests/PharmaUnified.OutStock.Tests/PharmaUnified.OutStock.Tests.csproj`
- Create: `src-windows/tests/PharmaSystem.Sync.Tests/TestFixtures/synthetic_seed_state.json`
- Modify: `src-windows/tests/PharmaSystem.Sync.Tests/SeederTests.cs`

**Interfaces:**
- Produces: Clean solution `src-windows/PharmaSystem.sln` building purely on `net10.0-windows` with zero `WindowsAppSDK` / WinRT `10.0.19041.0` references in active projects.

- [ ] **Step 1: Update `AGENTS.md` Rule #3 & `ARCHITECTURE.md`**
  Authorize **C# / WPF (.NET 10, `net10.0-windows`) / XAML** for the unified Windows POS & OutStock desktop app in `AGENTS.md` (`PS-AGENTS-2026-001` Rule #3) and update `ARCHITECTURE.md` to reference `PS-WIN-WPF-2026-001` and list `PharmaUnified.Wpf`, `PharmaUnified.Wpf.UI`, and `PharmaUnified.Installer` while keeping Rule #2 (no backend/PostgreSQL mutations) and Electron/WebView prohibitions intact.

- [ ] **Step 2: Archive WinUI projects, delete `seed_state.json` & MSBuild hacks, and retarget libraries to `net10.0-windows`**
  Move WinUI-only folders (`PharmaPOS.App`, `PharmaSystem.App`, `PharmaSystem.UI`, `PharmaSystem.Installer`) to `src-windows/archive/` (removing them from `PharmaSystem.sln` while temporarily keeping `PharmaPOS.Installer` until upgraded in Task 7), delete `src-windows/Directory.Build.targets` and live customer `src-windows/assets/seed_state.json`, update all kept `.csproj` files (`Core`, `Infrastructure`, `Modules.*`, `PharmaPOS.Installer`, `Tests`) to `<TargetFramework>net10.0-windows</TargetFramework>` without `<SupportedOSPlatformVersion>` or `Microsoft.WindowsAppSDK`.

- [ ] **Step 3: Scaffold WPF projects & synthetic test fixture, write failing `SeederTests`, and verify build**
  Create `PharmaUnified.Wpf.UI` (`UseWPF=true`), `PharmaUnified.Wpf` (`OutputType=WinExe`, `UseWPF=true`, references `Core`, `Infrastructure`, `Modules.POS`, `Modules.OutOfStock`, `PharmaUnified.Wpf.UI`), `PharmaUnified.OutStock.Tests`, and `TestFixtures/synthetic_seed_state.json` (with 35 synthetic employees + 3 branches). Rewrite `SeederTests.cs` to target synthetic fixtures (`synthetic_seed_state.json` via `MockHttpMessageHandler`, asserting synthetic-only data and failing initially until `DataSyncSeeder` supports injected tenant/stream seeding in Task 2/3, OR running `ResultTests` / `PayrollEngineTests` green).
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore --filter "FullyQualifiedName~ResultTests|FullyQualifiedName~PayrollEngineTests"`
  Expected: PASS on `ResultTests` / `PayrollEngineTests` under `.NET 10`.

- [ ] **Step 4: Full solution build check (`Release`)**
  Run: `dotnet build src-windows/PharmaSystem.sln -c Release --no-restore`
  Expected: `0 Error(s)` and fast incremental build (`< 15s`), zero WinUI/PRI targets invoked.

- [ ] **Step 5: Commit**
  Stage governance updates, `.sln`, `.csproj` retargeting, synthetic fixture, and WPF scaffolds and commit `chore(win-wpf): migrate solution to .NET 10 WPF and archive WinUI 3 shells`.

---

### Task 2: Per-Tenant SQLite WAL Schema (`PharmaDbContext`) & Day-1 `eg_drugs.json.gz` `CatalogSeeder`

**Files:**
- Modify: `src-windows/src/PharmaSystem.Core/Models/OutOfStock/MedicationCatalogItem.cs`
- Modify: `src-windows/src/PharmaSystem.Core/Models/POS/SalesOrder.cs`
- Create: `src-windows/src/PharmaSystem.Core/Models/POS/PosDomainModels.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/PharmaDbContext.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/CatalogSeeder.cs`
- Modify: `src-windows/src/PharmaUnified.Wpf/PharmaUnified.Wpf.csproj` (embed/copy `../../server/data/eg_drugs.json.gz`)
- Modify: `src-windows/tests/PharmaSystem.Sync.Tests/SeederTests.cs`
- Test: `src-windows/tests/PharmaSystem.Sync.Tests/TenantDatabaseAndCatalogTests.cs`

**Interfaces:**
- Consumes: Task 1 `.NET 10` projects (`PharmaSystem.Core`, `PharmaSystem.Infrastructure`).
- Produces:
  - `PharmaDbContext(string companyId, string? baseRootPath = null)` resolving `%LocalAppData%\PharmaUnified\tenants\{companyId}\local_cache.db` (defaulting null/empty -> `"comp_primary_default"`), configuring WAL + `busy_timeout=5000` + `synchronous=NORMAL`, plus non-destructive idempotent schema migrations (`ALTER TABLE` safe column checks + `CREATE TABLE IF NOT EXISTS` for all Tier-1, Tier-2 Terminal-Local including `LocalPatientProfiles`, and Tier-3 Cloud Cache including `LocalCloudSalesCache`).
  - `CatalogSeeder.SeedFromCompressedGzipAsync(Stream gzipStream, CancellationToken ct) -> Task<int>` inserting `eg_drugs.json.gz` with non-unique index `IX_LocalMedicationCatalog_Barcode`, `CatalogSeedKey`, `ServerMedicationId` (`NULL` initially), `NormalizedArabicName`.
  - `ArabicTextNormalizer.NormalizeForSearch(string? input) -> string`.

- [ ] **Step 1: Write failing tests in `TenantDatabaseAndCatalogTests.cs`**
  Assert:
  1. Two `PharmaDbContext` instances for `"comp_primary_default"` and `"comp_sec_99"` create physically isolated SQLite files under separate `tenants/{id}/local_cache.db` folders.
  2. `InitializeSchemaAsync` creates `LocalPosShifts`, `LocalHeldBills`, `LocalCustomerDebts`, `LocalCustomerDebtPayments`, `LocalPatientProfiles`, `LocalPosAuditLogs`, `LocalCloudSalesCache`, `OutboxOperations` (+ `DependsOnLocalId`), `LocalEmployees` (+ `UnifiedAccessJson`), and `IX_LocalMedicationCatalog_Barcode` without failure when invoked twice.
  3. `SeedFromCompressedGzipAsync` inserts two synthetic drugs sharing duplicate barcode `"6221000000010"` (`"eg-1"` and `"eg-2"`) cleanly into `LocalMedicationCatalog` with `ServerMedicationId == null`, populating `NormalizedArabicName` (e.g. `"أوجمنتين ١ جم"` -> `"اوجمنتين 1 جم"`).

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaSystem.Sync.Tests/PharmaSystem.Sync.Tests.csproj --no-restore --filter FullyQualifiedName~TenantDatabaseAndCatalogTests`
  Expected: FAIL (missing tenant constructor, new tables, or `SeedFromCompressedGzipAsync`).

- [ ] **Step 3: Implement `ArabicTextNormalizer`, `PharmaDbContext` tenant pathing & migrations, and GZip `CatalogSeeder`**
  Implement `PharmaDbContext` tenant pathing, `EnsureColumnExistsAsync` safe helper (querying `PRAGMA table_info`), all new tables from Spec §6.1 with composite indices `(CompanyId, BranchId, TerminalCode)` where specified, and single-transaction buffered `SeedFromCompressedGzipAsync(Stream)` + unit test integration (`eg_drugs.json.gz` wired as `CopyToOutputDirectory=PreserveNewest` in `PharmaUnified.Wpf.csproj`).

- [ ] **Step 4: Run tests and verify pass**
  Run: `dotnet test src-windows/tests/PharmaSystem.Sync.Tests/PharmaSystem.Sync.Tests.csproj --no-restore --filter "FullyQualifiedName~TenantDatabaseAndCatalogTests|FullyQualifiedName~SeederTests"`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(data): partition SQLite per tenant, add desktop tables, and seed eg_drugs gzip catalog"`

---

### Task 3: Multi-Tenant `AuthService`, Hardened `ApiClient`, `DataSyncSeeder` & Workspace RBAC

**Files:**
- Modify: `src-windows/src/PharmaSystem.Core/Enums/SystemEnums.cs`
- Modify: `src-windows/src/PharmaSystem.Core/Models/Auth/UserSession.cs`
- Create: `src-windows/src/PharmaSystem.Core/Contracts/IAuthService.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Remote/ApiClient.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/LocalStorage/DataSyncSeeder.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Security/WindowsCredentialStore.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Security/AuthService.cs`
- Modify: `src-windows/tests/PharmaSystem.Core.Tests/UserIsolationAndUnifiedAuthTests.cs`
- Test: `src-windows/tests/PharmaSystem.Sync.Tests/MultiTenantAuthTests.cs`

**Interfaces:**
- Consumes: `PharmaDbContext` (Task 2), `WindowsCredentialStore`.
- Produces:
  - `ApiClient` with `PutAsync`, `DeleteAsync`, `DownloadBytesAsync`, `SendRawJsonAsync(HttpMethod, string endpoint, string rawJson, IReadOnlyDictionary<string,string>? headers, CancellationToken)` sending `Authorization`, `x-company-id`, `x-company-code`, `x-pos-terminal`.
  - `UserSession` extended with `CompanyId`, `CompanyCode`, `StorageKey`, `BranchId`, `BranchName`, `OutstockRole`, `CategoryScope`, `IsCloudStockEnabled` (`CompanyId == "comp_primary_default"`), `CanAccessPos`, `CanAccessOutstock`, `RequiresOwnerGateForOutstock` (`Role == Admin`), `AllowedOutstockTabs`.
  - `AuthService.LoginOnlineAsync(LoginRequest, CancellationToken) -> Task<LoginOutcome>` handling `require_company_code`, `require_workspace_selection` + `Companies[]`, `is_suspended`, `POST /api/auth/login` & optional `POST /api/outstock/login` fallback, rejecting `2806` + non-primary `company_code`, rejecting `outstock_*` logins on secondary companies, and saving salted PBKDF2 offline verifiers + DPAPI session snapshot.
  - `AuthService.LoginOfflineColdAsync(string username, string password, string? companyId, CancellationToken)` — ZERO hardcoded backdoors; requires prior online DPAPI verifier for `owner`/`admin`/`outstock_users`/`2806`, or non-empty PBKDF2 synced hash in `LocalEmployees`/`LocalBranches`.
  - `AuthService.ResolveWorkstationBranch(UserSession session, string? defaultTerminalBranchId) -> string?`.

- [ ] **Step 1: Write failing tests in `MultiTenantAuthTests.cs` and update `UserIsolationAndUnifiedAuthTests.cs`**
  Remove hardcoded `"saif"/"181013"` and `"admin"/"123"` reliance from `UserIsolationAndUnifiedAuthTests.cs` (seed explicit salted PBKDF2 hashes in test setup). Add tests in `MultiTenantAuthTests.cs` verifying:
  1. `saif/181013` and `admin/123` FAIL cold offline without prior DPAPI verifier or test-seeded hash.
  2. `POST /api/auth/login` returning `require_company_code: true` or `require_workspace_selection: true` surfaces typed prompt states without throwing.
  3. Logging in with `2806` binds deterministically to `comp_primary_default` and rejects manual secondary `company_code`; logging into secondary company sets `IsCloudStockEnabled == false` and blocks `outstock_users` logins while reading `/api/settings?key={storageKey}` cleanly (`LocalEmployees.UnifiedAccessJson`).
  4. `role == "branch"` unlocks both POS & OutStock; `role == "admin"` unlocks POS directly and sets `RequiresOwnerGateForOutstock == true`; `role == "stock"` (`2806`) gets POS + workstation `DefaultBranchId` resolution (no `'main'` hardcode) and `CanAccessOutstock == false`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore --filter "FullyQualifiedName~MultiTenantAuthTests|FullyQualifiedName~UserIsolationAndUnifiedAuthTests"`
  Expected: FAIL.

- [ ] **Step 3: Implement hardened `ApiClient`, DPAPI PBKDF2 `AuthService`, RBAC mapper, and dynamic `DataSyncSeeder`**
  Implement `System.Security.Cryptography.Rfc2898DeriveBytes.Pbkdf2` helpers, remove all hardcoded credentials from `AuthService.cs` & `DataSyncSeeder.cs`, parameterize `/api/settings?key={Uri.EscapeDataString(storageKey)}`, and enforce `IsCloudStockEnabled` + `posTerminals[]`/`branchManager`/`topManagement`/`outstockHandling` permission resolution matching `hr-backend.js:5660-5817`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore --filter "FullyQualifiedName~MultiTenantAuthTests|FullyQualifiedName~UserIsolationAndUnifiedAuthTests"`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(auth): add multi-tenant PBKDF2 auth, workspace RBAC gates, and remove static backdoors"`

---

### Task 4: Durable Outbox (`Fold-on-Pending`, `OutboxRetryClassifier`, `IOutboxEndpointRouter`), Secondary Isolation Gate, & `SocketIoRealtimeClient`

**Files:**
- Create: `src-windows/src/PharmaSystem.Core/Contracts/SyncContracts.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Outbox/DurableOutboxService.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Sync/OutboxEndpointRouter.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Sync/OutboxRetryClassifier.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Sync/SyncBackgroundEngine.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Remote/SupabaseRealtimeClient.cs` -> replace/add `SocketIoRealtimeClient.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Sync/LanPeerSyncEngine.cs`
- Modify: `src-windows/tests/PharmaSystem.Sync.Tests/OutboxTests.cs`
- Test: `src-windows/tests/PharmaSystem.Sync.Tests/RealtimeAndClassifierTests.cs`

**Interfaces:**
- Consumes: `PharmaDbContext`, `ApiClient`, `UserSession` (`IsCloudStockEnabled`).
- Produces:
  - `DurableOutboxService.FoldOfflineOrderCreateAsync(string localOrderId, Func<OutstockCreateOrderPayload, OutstockCreateOrderPayload> mutator, CancellationToken)` + `CancelOfflineOrderCreateAsync(string localOrderId, CancellationToken)`.
  - `IOutboxEndpointRouter.Resolve(OutboxOperationEntity op) -> OutboxRouteDescriptor` (HTTP Method + Path + whether secondary-company gated).
  - `OutboxRetryClassifier.Classify(HttpStatusCode? status, string? responseBody, Exception? ex, int attemptCount) -> RetryDecision` (`Success`, `TransientFailure(TimeSpan delay)`, `ReconcileDuplicateCustomer`, `Quarantined(string reason)`).
  - `SocketIoRealtimeClient` implementing `IRealtimeBridge` (Engine.IO v4 `40`, ping-pong `2`/`3`, `42["join_room",...]`, typed events for `pos:*`, `stock:*`, `outstock:*`, `auth:session_revoked`, `app:update_available` filtered to `platform == "windows"` + non-`.apk` `.exe/.msi/.zip` check).

- [ ] **Step 1: Write failing tests in `OutboxTests.cs` and `RealtimeAndClassifierTests.cs`**
  Assert:
  1. `SyncBackgroundEngine` sends **unwrapped** raw JSON body (fixing double-serialization bug!) to real routes (`/api/stock/pos/sale-checkout`, `/api/pos/sync-event`, `/api/outstock/orders`, etc.) with `X-Idempotency-Key` header.
  2. Creating offline `local_ord_1` -> modifying items/deposit via `FoldOfflineOrderCreateAsync` results in ONE `OutboxOperations` row containing final items + `customerId: null` + full `customer` object; cancelling removes the pending row cleanly.
  3. `OutboxRetryClassifier`: HTTP `409` with `"isDuplicate":true` or `"قيد المعالجة"` returns `TransientFailure` with delay `>= TimeSpan.FromSeconds(50)`; HTTP `500` with PG pool/timeout retries up to `attempt 5` then quarantines; HTTP `500` with `23503`/`23505` or non-lock HTTP `400`/`404`/`422` returns `Quarantined` on attempt 1; HTTP `400` on `POST /api/outstock/customers` returns `ReconcileDuplicateCustomer` triggering `GET /api/outstock/customers?phone=...`.
  4. When `session.IsCloudStockEnabled == false`, Outbox skips dispatching POS/OutStock cloud sync endpoints cleanly while marking terminal state non-blocking.
  5. `SocketIoRealtimeClient` parses Engine.IO frames `0{...}`, `2` (replies `3`), and `42["outstock:order_created",{...}]`, plus verifies `app:update_available` ignores `.apk` and non-`windows` platforms.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaSystem.Sync.Tests/PharmaSystem.Sync.Tests.csproj --no-restore --filter "FullyQualifiedName~OutboxTests|FullyQualifiedName~RealtimeAndClassifierTests"`
  Expected: FAIL.

- [ ] **Step 3: Implement `OutboxEndpointRouter`, `OutboxRetryClassifier`, `Fold-on-Pending`, fixed `SyncBackgroundEngine`, and `SocketIoRealtimeClient`**
  Implement Engine.IO v4 / Socket.IO v4 `ClientWebSocket` state machine cleanly with exponential reconnect, update `LanPeerSyncEngine` to attach `CompanyId`/`BranchId`/`TerminalCode` on advisory stock balance packets, and complete `SyncBackgroundEngine` with dependency-free non-blocking queue isolation (`Quarantined` skipped per row).

- [ ] **Step 4: Run tests to verify pass**
  Run: `dotnet test src-windows/tests/PharmaSystem.Sync.Tests/PharmaSystem.Sync.Tests.csproj --no-restore --filter "FullyQualifiedName~OutboxTests|FullyQualifiedName~RealtimeAndClassifierTests"`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(sync): fix outbox routing, add Fold-on-Pending, 45s 409 classifier, and ClientWebSocket Socket.IO"`

---

### Task 5: Shared Egyptian Drug Search (`EdaSearchService` / `PosSearchEngine`), FEFO Engine, GS1/PharmaFly Scanner & Clinical Notes Codec

**Files:**
- Modify: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/EdaSearchService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosSearchAndBarcodeEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosFefoEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosPatientProfileCodec.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosDrugInteractionService.cs`
- Create: `src-windows/tests/PharmaUnified.OutStock.Tests/SearchAndClinicalCodecTests.cs`
- Modify: `src-windows/tests/PharmaSystem.Pos.Tests/PosCartTests.cs`

**Interfaces:**
- Consumes: `PharmaDbContext`, `MedicationCatalogItem`.
- Produces:
  - `PosSearchAndBarcodeEngine.SearchAsync(string query, string branchId, int limit = 25, CancellationToken)` returning multi-match candidates (SQLite indexed query + Arabic phonetic tolerance + Levenshtein `<= 2` + indication keyword aliases + attached `LocalStockItems` balances).
  - `PosSearchAndBarcodeEngine.ParseScannedInput(string rawScan) -> ScannedBarcodeResult` (handles EAN13/Code128, PharmaFly QR payloads, GS1-128 `(01)GTIN(10)Batch(17)YYMMDD` AI markers).
  - `PosFefoEngine.AllocateBatches(IReadOnlyList<StockBatch> availableBatches, decimal requestedBaseQty, string? specifiedBatchId = null) -> Result<IReadOnlyList<BatchAllocation>>` ordering earliest non-expired first and rejecting `IsQuarantined == true`.
  - `PosPatientProfileCodec.EncodeNotesWithClinical(string? plainNotes, PatientClinicalProfile profile) -> string` & `Decode(string? serverNotes) -> (string PlainNotes, PatientClinicalProfile Profile)` storing compact `[CLINICAL_JSON:{...}]` safely while preserving existing text notes.
  - `PosDrugInteractionService.DetectInteractions(IReadOnlyList<CartItem> items, PatientClinicalProfile? patient) -> IReadOnlyList<DrugInteractionAlert>`.

- [ ] **Step 1: Write failing unit tests in `SearchAndClinicalCodecTests.cs` & `PosCartTests.cs`**
  Assert:
  1. Searching `"بنادول"`, `"banadol"`, or indication `"مسكن"` matches seeded catalog; scanning shared barcode `"6221000000010"` returns BOTH `"eg-1"` and `"eg-2"` candidates rather than throwing or hiding one.
  2. Parsing GS1-128 `"01062210000000101727123110LOT889"` extracts `Gtin = "06221000000010"`, `ExpiryDate = 2027-12-31`, `BatchNumber = "LOT889"`.
  3. `PosFefoEngine` selects earliest expiry batch first, splits across two batches when first has insufficient qty, and throws validation failure on `IsQuarantined == true`.
  4. `PosPatientProfileCodec` round-trips allergies (`"Penicillin"`) + chronic (`"Hypertension"`) + plain pharmacist note cleanly without truncating or corrupting human notes.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore --filter "FullyQualifiedName~SearchAndClinicalCodecTests|FullyQualifiedName~PosCartTests"`
  Expected: FAIL.

- [ ] **Step 3: Implement search normalization, GS1/PharmaFly parser, FEFO allocator, & Clinical JSON notes codec**
  Build pure C# algorithms matching `posEngine.js` behavior, integrate `OnlineSearchReconciliationAsync` updating `LocalMedicationCatalog.ServerMedicationId` by barcode+trade name when online responses arrive, and keep everything UI-agnostic.

- [ ] **Step 4: Run tests to verify pass**
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore --filter "FullyQualifiedName~SearchAndClinicalCodecTests|FullyQualifiedName~PosCartTests"`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(pos-core): add Arabic phonetic search, GS1 barcode parser, FEFO allocator, and clinical notes codec"`

---

### Task 6: Complete POS Business Engines, Checkout/Return/Shift/Debt/Audit Logic & Zero-NuGet Print/Export Pipeline

**Files:**
- Modify: `src-windows/src/PharmaSystem.Modules.POS/Services/PosSalesEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosCheckoutCoordinator.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosShiftZReportEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosReturnsAndDebtsEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosDeliveryEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosAuditSecurityService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosDiscountInsuranceEngine.cs`
- Create: `src-windows/src/PharmaSystem.Modules.POS/Services/PosReportsAggregator.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Hardware/Code128Encoder.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Hardware/EscPosRasterRenderer.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Hardware/TabularReportExporter.cs`
- Modify: `src-windows/src/PharmaSystem.Infrastructure/Hardware/EscPosThermalDriver.cs`
- Test: `src-windows/tests/PharmaSystem.Pos.Tests/PosWorkflowEnginesTests.cs`
- Test: `src-windows/tests/PharmaSystem.Pos.Tests/PrintingAndCode128Tests.cs`

**Interfaces:**
- Consumes: `PharmaDbContext`, `DurableOutboxService`, `ApiClient`, `PosFefoEngine`, `UserSession`.
- Produces:
  - `PosCheckoutCoordinator.CompleteSaleAsync(CheckoutRequest, CancellationToken) -> Task<Result<CompletedSaleResult>>` (enforces `IsCloudStockEnabled` & online-only guard for `customer_wallet` -> runs `verify-otp` -> `type: "withdraw"` BEFORE SQLite/Outbox write -> auto `refund_to_wallet` compensation on SQLite error; sets `remainingAmount = Math.Max(0, paid - total)` and `creditRemainingAmount = Math.Max(0, total - paid)`; serializes `productId = ServerMedicationId` or `null` when unverified seed; updates `LocalCustomerDebts`, `LocalPosShifts`, and kicks cash drawer).
  - `PosReturnsAndDebtsEngine.ProcessCustomerReturnAsync(...)` (decrements `LocalCustomerDebts` before drawer `cashRefunds` on `credit_deferred` sales; appends `#R{seq}` on `invoiceNumber` for `seq >= 2` when queuing `sale.return` Outbox; settles debts locally and uses `type: "deposit"` + mandatory `employeeCode` if explicitly topping up cloud wallet).
  - `PosReportsAggregator` merging today/yesterday single-date `/api/pos/sales?date=...` + `LocalCloudSalesCache` (max 31-day capped sequential backfill, stripping `rx_image`), deduplicating via `IdempotencyKey`, and exposing all 6 Web report projections (`shifts`, `sales`, `items`, `traffic`, `security`, `kpis`).
  - `PosDiscountInsuranceEngine.ComputeDiscountsAndInsurance(IReadOnlyList<CartItem> items, DiscountConfig config, InsurancePolicy? policy, string? promoCode) -> DiscountInsuranceBreakdown` persisting configs/claims in `LocalDiscountConfig` / `LocalInsurancePolicies`.
  - `Code128Encoder.EncodeBars(string text) -> bool[]`, `EscPosRasterRenderer.EncodeMonochromeBitmap(byte[] grayPixels, int widthPx, int heightPx, bool cutPaper, bool kickDrawer) -> byte[]`, `TabularReportExporter.ExportUtf8BomCsvAsync(...)` & `ExportSpreadsheetMlXlsAsync(...)`.

- [ ] **Step 1: Write failing tests in `PosWorkflowEnginesTests.cs` and `PrintingAndCode128Tests.cs`**
  Assert:
  1. `customer_wallet` tender fails offline AND when `IsCloudStockEnabled == false`; online checkout sends `type: "withdraw"` (never `"debit"`) and sends automatic `"refund_to_wallet"` if SQLite commit throws.
  2. `credit_deferred` checkout sends `remainingAmount = 0` (`change_amount = 0`) + `creditRemainingAmount = netTotal` in Outbox JSON, records `LocalCustomerDebts`, and sequential partial `ProcessCustomerReturnAsync` reduces debt before incrementing shift `cashRefunds` AND queues second partial return as `"{inv}#R2"`.
  3. Day-1 offline sale for unverified `"eg-1"` (`ServerMedicationId == null`) serializes `"productId": null` with `"tradeNameAr"` & `"barcode"`.
  4. `Code128Encoder` produces valid start-B + check-digit + stop patterns for `"6221000000010"`; `EscPosRasterRenderer` emits `GS v 0` (`1D 76 30`), `GS V 66 0`, and `ESC p 0` (`1B 70 00`); `TabularReportExporter` writes valid UTF-8 BOM CSV & RTL SpreadsheetML XML.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore`
  Expected: FAIL.

- [ ] **Step 3: Implement POS workflow engines, `PosReportsAggregator`, `Code128Encoder`, `EscPosRasterRenderer`, & `TabularReportExporter`**
  Keep methods focused (`< 45 lines`), route warehouse `branch_to_central` returns defensively (`loc_central` presence check vs `/api/stock/transfers` fallback to `loc_central_main`), and enumerate Windows `LocalPrintServer` queues cleanly.

- [ ] **Step 4: Run tests to verify pass**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(pos): implement checkout/wallet compensation, sequential returns, reports aggregator, Code128, and ESC/POS raster printing"`

---

### Task 7: OutStock Services, SLA Radar, WhatsApp Bridge, QR Encoder & `PharmaUnified.Installer`

**Files:**
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/OutstockOrdersService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/OutstockProcurementService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/OutstockSuppliersService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/OutstockOwnerAnalyticsService.cs`
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/OutstockSlaEngine.cs`
- Modify: `src-windows/src/PharmaSystem.Modules.OutOfStock/Services/WhatsAppDispatcherClient.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Hardware/QrBitmapEncoder.cs`
- Modify / Rename: `src-windows/src/PharmaPOS.Installer/*` -> `src-windows/src/PharmaUnified.Installer/PharmaUnified.Installer.csproj`, `Program.cs`, `InstallerEngine.cs`
- Create: `src-windows/src/PharmaSystem.Infrastructure/Remote/WindowsAutoUpdateService.cs`
- Test: `src-windows/tests/PharmaUnified.OutStock.Tests/OutstockServicesAndWhatsAppTests.cs`

**Interfaces:**
- Consumes: `ApiClient`, `PharmaDbContext`, `DurableOutboxService`, `UserSession` (`IsCloudStockEnabled`, `CategoryScope`).
- Produces:
  - Full OutStock service methods mapping 1:1 to `outstockApiClient.js` endpoints (orders, transferred orders, inquiries/approve-new-item, deficiencies/reorder, aggregated procurement matrix + `OutstockSlaEngine`, suppliers accounts/limit rollover/withdrawals/settle/invoices/receipts/discounts-comparison/`i'SUPPLY`/`PharmaFly`, cosmetics promo CRM filtered strictly by `CategoryScope == "cosmetics"`, owner speed KPIs, financial reports, cycles config, backups & double-confirmed purge).
  - `WhatsAppDispatcherClient` wrapping `{ServerBaseUrl}/whatsapp/status?sessionId=...` (reading `qrCodeDataUrl` / `qr`), `/restart`, `/logout`, `/force-reset`, `/send-bulk` (`sessionId = "hr_main"` default or sequential fallback), plus secondary-company check requiring custom `:3100` local URL when `IsCloudStockEnabled == false`.
  - `WindowsAutoUpdateService` asserting REST `!download_url.EndsWith(".apk")` + extension `.exe/.msi/.zip` (ignoring absent `platform` JSON field!) and verifying `platform == "windows"` on Socket.IO events, triggering silent `PharmaUnifiedSetup.exe /silent /install-dir=...` using `version_code >= 10000` and preserving `%LocalAppData%\PharmaUnified\`.

- [ ] **Step 1: Write failing unit tests in `OutstockServicesAndWhatsAppTests.cs`**
  Assert:
  1. `OutstockSlaEngine` computes breach/warning statuses accurately matching `outstockSlaEngine.js`; cosmetics officer filter isolates `item_type = cosmetics` cleanly.
  2. `WhatsAppDispatcherClient` parses `/whatsapp/status` `qrCodeDataUrl` + `status` without calling non-existent `/whatsapp/qr`, uses `hr_main` cleanly for `/send-bulk`, and refuses VPS `/whatsapp/*` calls when `session.IsCloudStockEnabled == false` unless local `:3100` endpoint is set.
  3. `WindowsAutoUpdateService` rejects Android `.apk` fallback from `/api/app/update-manifest?platform=windows` (`version_code: 52`), accepts valid `.exe` when `latest_version_code > currentCode`, and parses `PharmaUnifiedSetup.exe /silent /install-dir=...` CLI arguments properly without touching `%LocalAppData%\PharmaUnified\`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaUnified.OutStock.Tests/PharmaUnified.OutStock.Tests.csproj --no-restore`
  Expected: FAIL.

- [ ] **Step 3: Implement OutStock services, SLA engine, WhatsApp client, QR matrix encoder, AutoUpdateService, and `PharmaUnified.Installer`**
  Implement pure C# Byte-mode QR encoder (`QrBitmapEncoder`) when raw `qr` string arrives without `qrCodeDataUrl`, upgrade `InstallerEngine` to parse `/silent` and `/install-dir=` CLI flags, bundle `eg_drugs.json.gz` cleanly, and wire all OutStock REST + Outbox offline fallback paths (`Fold-on-Pending`).

- [ ] **Step 4: Run tests to verify pass**
  Run: `dotnet test src-windows/tests/PharmaUnified.OutStock.Tests/PharmaUnified.OutStock.Tests.csproj --no-restore`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(outstock): implement portal services, SLA engine, WhatsApp QR client, auto-update guard, and silent installer"`

---

### Task 8: Pure Light UI Component Library (`PharmaUnified.Wpf.UI`)

**Files:**
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Themes/PureLightTheme.xaml`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Themes/ControlTemplates.xaml`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Themes/Generic.xaml`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Converters/WpfValueConverters.cs`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/VirtualizingDataGrid.cs`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/MedicationAutoSuggestBox.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/KpiCard.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/StatusBadge.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/NotificationBannerHost.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/CommandPaletteOverlay.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf.UI/Controls/BarcodeAndReceiptPreviewControl.xaml(.cs)`
- Test: `src-windows/tests/PharmaSystem.Pos.Tests/WpfThemeAndControlsSmokeTests.cs`

**Interfaces:**
- Produces: Merged `PureLightTheme.xaml` resource dictionary matching Web colors (`#F8FAFC`, `#FFFFFF`, `#F1F5F9`, `#0F172A`, `#64748B`, `#0D9488`, `#0284C7`, `#E11D48`, `#D97706`, `#DC2626`, `#16A34A`) and RTL defaults + `"Cairo, Segoe UI, Tahoma, Arial"`, reusable controls usable cleanly in XAML across `PharmaUnified.Wpf`.

- [ ] **Step 1: Write failing STA resource-load test (`WpfThemeAndControlsSmokeTests.cs`)**
  Use `[STAThread]` helper in xUnit verifying `PureLightTheme.xaml` + `Generic.xaml` + controls (`KpiCard`, `StatusBadge`, `NotificationBannerHost`, `MedicationAutoSuggestBox`, `VirtualizingDataGrid`) instantiate cleanly with `FlowDirection.RightToLeft` and zero missing `DynamicResource`/`StaticResource` keys.

- [ ] **Step 2: Run test to verify failure**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore --filter FullyQualifiedName~WpfThemeAndControlsSmokeTests`
  Expected: FAIL.

- [ ] **Step 3: Implement Pure Light theme resources, converters, and custom WPF controls**
  Ensure virtualized `DataGrid` (`EnableRowVirtualization=True`, `VirtualizationMode="Recycling"`) for large 20k+ drug catalogs, crisp keyboard navigation (Up/Down/Enter/Esc in `MedicationAutoSuggestBox` supporting duplicate barcode candidate disambiguation), and `Ctrl+K` `CommandPaletteOverlay`.

- [ ] **Step 4: Run test and build UI library to verify pass**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore --filter FullyQualifiedName~WpfThemeAndControlsSmokeTests`
  Expected: PASS (100%).

- [ ] **Step 5: Commit**
  `git commit -m "feat(ui): build Pure Light RTL WPF control library and virtualized components"`

---

### Task 9: Unified Shell, Multi-Tenant Login & Full POS Workspace + All 20+ POS Dialogs (`PharmaUnified.Wpf`)

**Files:**
- Modify: `src-windows/src/PharmaSystem.Modules.POS/ViewModels/PosCheckoutViewModel.cs` (rewrite removing mock Panadol/"b1"/"c_101")
- Create: `src-windows/src/PharmaSystem.Modules.POS/ViewModels/{PosWorkspaceViewModel,PosMultiWindowManagerViewModel,PosPaymentViewModel,PosShiftViewModel,PosReturnsViewModel,PosDeliveryViewModel,PosCustomerViewModel,PosCustomerDebtsViewModel,PosPatientHistoryViewModel,PosDeadStockExchangeViewModel,PosReceivedInvoicesViewModel,PosWarehouseAndTransferViewModel,PosReportsCenterViewModel,PosOwnerHubViewModel,PosLabelsAndQuickItemsViewModel}.cs`
- Create: `src-windows/src/PharmaUnified.Wpf/ViewModels/{LoginViewModel,UnifiedShellViewModel,DeviceSettingsViewModel,SyncInspectorViewModel}.cs`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/{LoginWindow,UnifiedShellWindow,OutstockOwnerGateDialog,DeviceSettingsWindow,SyncInspectorWindow,CustomerDisplayWindow}.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/POS/{PosWorkspaceView,PosRightSidebar,PosSalesTabView,PosDetachedSalesWindow,PosPaymentDialog,PosReturnsDialog,PosShiftDialog,PosDeliveryDialog,PosCustomerDialog,PosCustomerHistoryDialog,PosCustomerDebtsDialog,PosPatientHistoryDialog,PosChronicRefillDialog,PosInsuranceDialog,PosSubstitutesDialog,PosBatchSelectionDialog,PosDeadStockExchangeDialog,PosReceivedInvoicesDialog,PosInvoiceOcrDialog,PosBranchStockDialog,PosBranchTransferReceiveDialog,PosWarehouseReturnDialog,PosScrapStockDialog,PosItemCardexDialog,PosLabelPrintDialog,PosQuickItemsDialog,PosWhatsAppDialog,PosShortcutsGuideDialog,PosReportsCenterWindow,PosOwnerMultiBranchHubView,PharmaOwnerExecutiveHubView,HoldBillDrawerDialog}.xaml(.cs)`
- Test: `src-windows/tests/PharmaSystem.Pos.Tests/PosViewModelsParityTests.cs`

**Interfaces:**
- Consumes: Tasks 2–8 services & UI library (`IAuthService`, `DurableOutboxService`, `PosCheckoutCoordinator`, `PosSearchAndBarcodeEngine`, `PosReportsAggregator`, `EscPosThermalDriver`, `WhatsAppDispatcherClient`).
- Produces: Complete functional WPF POS application with all 4 header dropdown menus, 16-item right sidebar + shortcuts ledger (`F1..F12`, `Shift+Enter`, `Ctrl+M`, `Ctrl+P`, `Ctrl+1..4`, `+ / - / * / Del`, `Esc`, `Ctrl+H` Hold/Resume, `Ctrl+F9` Quick OutStock Shortage, `Ctrl+Shift+D` Drawer `NO_SALE`, `Ctrl+K`), secondary-screen live `CustomerDisplayWindow`, and ViewModels bound with zero static/mock data.

- [ ] **Step 1: Write failing parity tests in `PosViewModelsParityTests.cs`**
  Assert:
  1. `PosCheckoutViewModel` starts with empty cart (zero hardcoded Panadol/b1/c_101), adds/disambiguates duplicate barcodes, toggles `Hold/Resume` into `LocalHeldBills` + logs `HOLD_BILL`, detects branch changes only when shift is closed, and fires `CustomerDisplayStateChanged` live.
  2. Keyboard dispatcher maps `F1..F12`, `Shift+Enter`, `Ctrl+H`, `Ctrl+F9`, `Ctrl+Shift+D`, `Ctrl+M`, `Ctrl+P` deterministically while ignoring letter shortcuts when typing inside inputs cleanly (`/` and `F3` focus search).
  3. `PosDeadStockExchangeViewModel` calls `GET /api/stock/locations` + `/api/stock/branches/{id}/sub-warehouses` + `/api/stock/balances?filter=near_expiry` -> submits `POST /api/stock/transfers`; `PosWarehouseReturnViewModel` falls back to `POST /api/stock/transfers` targeting `loc_central_main` when `loc_central` is absent; `PosReceivedInvoicesViewModel` runs `/api/stock/ai-scan-invoice` -> item matching -> `POST /api/stock/receipts` (defaulting `loc_branch_{branchId}`).
  4. `LoginViewModel` triggers `company_code` prompt, workspace selection cards, `OutstockOwnerGateDialog` for `admin`, workstation branch picker for `2806`, and suppresses hardcoded owner PINs in `PosOwnerHubViewModel`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore --filter FullyQualifiedName~PosViewModelsParityTests`
  Expected: FAIL.

- [ ] **Step 3: Implement `LoginWindow`, `UnifiedShellWindow`, `DeviceSettingsWindow`, `SyncInspectorWindow`, `CustomerDisplayWindow`, and all POS ViewModels + XAML Views/Dialogs**
  Wire DI in `App.xaml.cs` with `SingleInstance` Named Pipe check (`IpcBridgeEngine`), secondary monitor auto-detection (`System.Windows.Forms.Screen` / Win32 `EnumDisplayMonitors`), live Socket.IO + Outbox counter bindings, `FixedDocument` silent printing / `Win32` printer testing, and all POS modals.

- [ ] **Step 4: Run tests & release build**
  Run: `dotnet test src-windows/tests/PharmaSystem.Pos.Tests/PharmaSystem.Pos.Tests.csproj --no-restore && dotnet build src-windows/src/PharmaUnified.Wpf/PharmaUnified.Wpf.csproj -c Release --no-restore`
  Expected: PASS (100%), zero compile errors.

- [ ] **Step 5: Commit**
  `git commit -m "feat(wpf-pos): implement unified shell, multi-tenant login, multi-window POS, customer display, and all 20+ POS dialogs"`

---

### Task 10: Complete OutStock Portals in `PharmaUnified.Wpf` (`OutstockWorkspaceView` Across All 3 Portals & Exact Web Tabs)

**Files:**
- Modify: `src-windows/src/PharmaSystem.Modules.OutOfStock/ViewModels/OrdersDashboardViewModel.cs` (replace hardcoded 2 orders cleanly)
- Create: `src-windows/src/PharmaSystem.Modules.OutOfStock/ViewModels/{OutstockShellViewModel,PharmacyOrdersViewModel,BranchSubPortalsViewModel,ProcurementOrdersViewModel,ProcurementSuppliersViewModel,ProcurementSubPortalsViewModel,OwnerOutstockPortalViewModel,OutstockWhatsAppViewModel}.cs`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/OutStock/OutstockWorkspaceView.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/OutStock/Pharmacy/{PharmacyOrdersView,BranchInternalOrdersView,TransferredOrdersView,PharmacyOrderReturnsView,OutstockCustomersView,PharmacyDeliveryTrackingView,PharmacyDeficienciesView,BranchMedicationSearchView,PharmacyInquiriesView,PharmacyRestockedItemsView,PharmacyComplaintsView,OutstockWhatsAppView}.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/OutStock/Procurement/{ProcurementAggregatedOrdersView,ProcurementCustomerReturnsView,ProcurementInquiriesView,ProcurementDeliveryTrackingView,ProcurementUnavailableItemsView,ProcurementRespondedArchiveView,ProcurementRestockedItemsView,ProcurementSuppliersCenterView,ProcurementTeamView,ProcurementWhatsAppView,ProcurementMedicationsCatalogView,ProcurementComplaintsView,CosmeticsCustomersCrmView}.xaml(.cs)`
- Create: `src-windows/src/PharmaUnified.Wpf/Views/OutStock/Owner/{OwnerBranchesOverviewView,OwnerReturnsOversightView,OwnerComplaintsEscalationView,OwnerInquiriesOversightView,OwnerProcurementDeskView,OwnerProcurementTeamKpiView,OwnerProcurementRespondedView,OwnerProcurementSpeedView,OwnerFinancialReportsView,OwnerEmployeeSalesView,OwnerSuppliersAccountsView,OwnerTeamManagementView,OwnerMedicationsManagementView,OwnerCustomersDirectoryView,OwnerWhatsAppView,OwnerOutstockSettingsView}.xaml(.cs)`
- Test: `src-windows/tests/PharmaUnified.OutStock.Tests/OutstockViewModelsParityTests.cs`

**Interfaces:**
- Consumes: Task 7 OutStock services, Task 4 `DurableOutboxService` (`Fold-on-Pending`) + `SocketIoRealtimeClient`, `UserSession` (`AllowedOutstockTabs`, `IsCloudStockEnabled`, `CategoryScope`).
- Produces: Complete 1:1 parity across **12 Branch tabs**, **permission-filtered Procurement/Cosmetics tabs** (including all 6 `ProcurementSuppliersCenterView` subtabs: `accounts`, `order_receiving`, `invoices`, `withdrawals`, `discounts_comparison` + `i'SUPPLY`, `pharmafly_sync` gated on `can_access_pharmafly`), and **16 Owner Executive tabs** (`owner_branches` .. `owner_whatsapp`, `owner_settings`), with secondary-company standalone mode restricting cleanly to local `orders` + `deficiencies`.

- [ ] **Step 1: Write failing tests in `OutstockViewModelsParityTests.cs`**
  Assert:
  1. `OutstockShellViewModel` computes exact 12 tabs for `outstock_branch`/`branch`, exact `allowedProcurementTabs` for `procurement`/`cosmetics_officer` (suppressing `pharmafly_sync` unless `can_access_pharmafly == true`), and exact 16 owner tabs for `owner`/`admin`-after-`OutstockOwnerGate` (including `owner_whatsapp`, `owner_returns`).
  2. When `session.IsCloudStockEnabled == false`, shell hides cloud Procurement/Suppliers/`iSupply`/`PharmaFly`/Owner portals and activates local-only `orders` + `deficiencies` with banner message.
  3. Clicking POS `Ctrl+F9` Quick Shortage opens/submits directly into `OutstockOrdersService` (offline `Fold-on-Pending` or deficiency record) and notifies `NotificationBannerHost` upon real-time Socket.IO events (`outstock:item_status_updated`, `outstock:order_created`).

- [ ] **Step 2: Run tests to verify failure**
  Run: `dotnet test src-windows/tests/PharmaUnified.OutStock.Tests/PharmaUnified.OutStock.Tests.csproj --no-restore --filter FullyQualifiedName~OutstockViewModelsParityTests`
  Expected: FAIL.

- [ ] **Step 3: Implement OutStock ViewModels & XAML views for Branch (12), Procurement/Cosmetics (13 + 6 subtabs), and Owner (16)**
  Ensure lazy tab initialization (matching Web's `visitedTabs` pattern so switching tabs only loads data on first visit while keeping live Socket.IO invalidation), and enforce offline read-only locks with explicit tooltip indicators for online-only financial/procurement actions.

- [ ] **Step 4: Run all OutStock + POS + Sync + Core tests**
  Run: `dotnet test src-windows/PharmaSystem.sln --no-restore`
  Expected: PASS 100% across all test assemblies.

- [ ] **Step 5: Commit**
  `git commit -m "feat(wpf-outstock): implement all Pharmacy, Procurement/Suppliers/iSupply, and Owner OutStock portals"`

---

### Task 11: Installer Build, End-to-End Smoke Verification & Knowledge Graph Update

**Files:**
- Modify: `src-windows/scripts/` (add `build_wpf_release.ps1` replacing WinUI MSIX helper)
- Create: `src-windows/tests/PharmaSystem.Pos.Tests/AppDiCompositionAndStartupSmokeTests.cs`

**Interfaces:**
- Consumes: Completed `PharmaUnified.Wpf`, `PharmaUnified.Installer`.
- Produces: Verified self-contained / desktop Release build, packaged `PharmaUnifiedSetup.exe` (`version_code >= 10000`) tested against temp install dir without touching `%LocalAppData%\PharmaUnified\`, zero regressions across full test suite, and refreshed `graphify-out/`.

- [ ] **Step 1: Write DI & XAML view instantiation smoke test (`AppDiCompositionAndStartupSmokeTests.cs`)**
  Verify full Microsoft `ServiceProvider` resolution of every registered ViewModel, Service, and STA Window/UserControl without runtime XAML parse exceptions or circular DI errors.

- [ ] **Step 2: Run full solution Release build & full xUnit test suite**
  Run: `dotnet build src-windows/PharmaSystem.sln -c Release --no-restore && dotnet test src-windows/PharmaSystem.sln -c Release --no-restore`
  Expected: Zero build warnings/errors on critical analyzers, 100% test pass rate across `Core.Tests`, `Pos.Tests`, `OutStock.Tests`, and `Sync.Tests`.

- [ ] **Step 3: Publish `PharmaUnified.Wpf`, package `PharmaUnifiedSetup.exe`, and run silent installer smoke test**
  Run `build_wpf_release.ps1` -> `dotnet publish` (`win-x64`) -> zip `payload.zip` with `eg_drugs.json.gz` -> build `PharmaUnified.Installer` -> run `PharmaUnifiedSetup.exe /silent /install-dir="$env:TEMP\PharmaTestInstall"` and assert `PharmaUnified.Wpf.exe` + `eg_drugs.json.gz` exist cleanly in target folder and test tenant DB directory remains untouched.

- [ ] **Step 4: Update knowledge graph (`graphify`)**
  Run: `graphify update .`
  Expected: Knowledge graph refreshed cleanly over updated C# / WPF source tree.

- [ ] **Step 5: Final commit**
  `git commit -m "chore(release): add WPF DI smoke tests, build script, silent setup packaging, and refresh graphify graph"`
