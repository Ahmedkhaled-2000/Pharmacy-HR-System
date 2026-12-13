# OutStock Owner Portal Overhaul (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve the 5 newly identified functional, data-consistency, mobile-overlap, performance, and drill-down gaps across the OutStock Owner Portal (`Monitoring`, `Archive`, `SLA Speed Radar`, `Financial Reports`, `Employee Sales`) and verify every fix on Desktop + Mobile viewports using `playwright-cli`.

**Architecture:** Shift all heavy owner analytics, month-to-month comparisons, and branch drill-downs to parallelized PostgreSQL CTE endpoints with short-TTL Redis caching and fast-path Cairo business-minutes calculation (`< 50ms` response). On the frontend, pair `min-width` desktop tables with zero-overlap mobile card views (`< 768px`), explicit month selectors + comparison radars (`current` or any target `YYYY-MM`), and modal drill-downs for order/item procurement timelines.

**Tech Stack:** React 18, Lucide Icons, Tailwind/Custom CSS (`outstock.css`), Node.js/Express (`server/outstock-manager.js`, `server/eda-drugeye-catalog.js`), PostgreSQL + Redis, `node:test`/`node:assert`, `oxlint`, `vite`, `playwright-cli`.

---

## Global Constraints & Verified Live Diagnostics

1. **Zero Data Loss:** All SQL migrations and backfills must be additive (`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `WHERE ... IS NULL`). Never delete or truncate operational data.
2. **Verified Live DB Root Causes (2026-12-09):**
   - **Unavailable Mismatch (`284` vs `169`):** `outstock_order_items` has `284` rows (`254` unique branch+med+unit keys) with `item_status IN ('unavailable_in_market','unavailable')`, whereas `outstock_deficiencies` has `186` active `market_shortage` rows (`169` unique keys), `101` `restocked_available` rows (`94` unique), and `26` `contacted` rows (`21` unique). Meanwhile `responded-items` checked `d.status = 'restocked'` instead of `'restocked_available'`, causing `Restocked` card to show `0`.
   - **Mobile Overlap in Archive:** Inline `style={{ minWidth: '100%' }}` on `<table className="outstock-table">` overrode `.outstock-table { min-width: 650px }`, cramming 5 wide columns into ~`330px` on mobile.
   - **SLA `in_preparation` & `final_decision_at`:** Historical items before `2026-12-09` lacked `in_preparation_at`; `deliver`/`receive-branch-stock`/`cancel-item`/`notify-restocked` do not set `final_decision_at`; `in_preparation` items currently get a `'fast'` SLA badge instead of a distinct `"قيد التجهيز - بانتظار الحسم"` state; and `sla-items` instantiates `new Intl.DateTimeFormat` 6,000 times per request (`LIMIT 3000`).
   - **Financial & Employee Sales:** Financial matrix rows need a per-branch orders modal with per-item procurement decision timestamps and fast month switching; Employee Sales detail table needs compact columns (`رقم الطلب`, `اسم الصنف`, `اسم الصيدلي الحاجز`, `زر تفاصيل أيقوني`) + month filter + month-to-month comparison radar.

## Review Focus

- `outstock_deficiencies.status` values include `'market_shortage'`, `'restocked_available'`, `'restocked'`, and `'contacted'`; queries must match `'restocked_available'` alongside `'restocked'`.
- Switching filters rapidly in `SLA` or `Financial Reports` must cancel or ignore stale out-of-order responses (`AbortController` / request sequence ID) and update top KPI cards together with table data.
- `in_preparation` items with `final_decision_at IS NULL` must NEVER masquerade as finalized `'fast'` SLA decisions.
- Mobile viewports (`390x844`) must have zero text overlap across adjacent columns/badges (`scrollWidth <= clientWidth` or clean stacked cards).
- Any month comparison picker must handle `YYYY-MM` boundaries in `Africa/Cairo` (including DST `+02:00`/`+03:00` and 28/29/30/31-day months).

---

### Task 1: Procurement Monitoring Reconciliation, Month Filter & Comparison Radar

**Files:**
- Modify: `server/outstock-manager.js` (add `GET /api/outstock/owner/procurement-monitoring`)
- Modify: `src/utils/outstockApiClient.js` (add `outstockGetProcurementMonitoring`)
- Modify: `src/components/outstock/owner/OwnerProcurementMonitoringTab.jsx`
- Test: `tests/outstock_owner_overhaul_phase2_test.mjs`

**Interfaces:**
- Produces: `GET /api/outstock/owner/procurement-monitoring?month=YYYY-MM&compareMonth=YYYY-MM|prev&branchId=all|...&shortageScope=active|all` returning `{ success, kpis, comparison, unavailableItems, branchBreakdown, chronicShortages }`.
- Consumes: `outstock_order_items`, `outstock_deficiencies`, `outstock_orders`, `outstock_branches`.

- [ ] **Step 1: Write failing test** for monitoring reconciliation & comparison contract in `tests/outstock_owner_overhaul_phase2_test.mjs` asserting `activeShortageItemsCount` (`186`/`169`) is reconciled with `historicalUnavailableItemsCount` (`284`) and `restockedAvailableCount` (`101`), plus `comparison` delta fields.
- [ ] **Step 2: Run test to verify failure** (`node tests/outstock_owner_overhaul_phase2_test.mjs`).
- [ ] **Step 3: Implement `GET /api/outstock/owner/procurement-monitoring`** in `server/outstock-manager.js`:
  - Compute monthly KPIs (`fulfillmentRate`, `fulfilledItems`, `activeMarketShortageUniqueCount`, `activeMarketShortageRowsCount`, `historicalUnavailableOrderItemsCount`, `restockedAvailableCount`, `pendingOrInPrepCount`) using sargable Cairo month bounds.
  - Compute `comparison` against `compareMonth` (default previous month, or `'current'`, or any selected `YYYY-MM`).
  - Return `branchBreakdown` (per-branch fulfillment % and shortages) + `chronicShortages` (medications unavailable across >=2 branches) + reconciled `unavailableItems` list with scope toggle (`active_shortage` vs `all_historical_unavailable`).
- [ ] **Step 4: Upgrade `OwnerProcurementMonitoringTab.jsx`:**
  - Add **Month Filter (`شهر محدد` / `كل الأوقات`)** + **Comparison Radar (`مقارنة بالشهر الحالي` أو `أي شهر آخر`)** showing delta badges (`+X%`, `-Y صنف`) on every top KPI card.
  - Display clear reconciled breakdown on the Unavailable card: e.g., `169 صنف عجز سوقي نشط` (table parity 100%!) + subtitle `من إجمالي 284 بند تاريخي (101 أُعيد توافرها، 26 تم التواصل)`.
  - Add Branch Fulfillment Matrix + Chronic Multi-Branch Shortages strip + `Eye` icon button per row opening `UnifiedItem360Modal`.
- [ ] **Step 5: Run test to verify pass.**

---

### Task 2: Fix Archive Table Mobile Overlap & Restocked Status Mapping

**Files:**
- Modify: `server/outstock-manager.js` (`GET /api/outstock/owner/responded-items` — fix `'restocked_available'` mapping & add `month` param)
- Modify: `src/components/outstock/owner/OwnerProcurementRespondedOrdersTab.jsx`
- Modify: `src/components/outstock/outstock.css` (responsive desktop-table / mobile-card utility classes)
- Test: `tests/outstock_owner_overhaul_phase2_test.mjs`

- [ ] **Step 1: Write failing test** verifying `responded-items` matches `d.status IN ('restocked_available', 'restocked')` and `OwnerProcurementRespondedOrdersTab.jsx` renders mobile-safe card layout without `minWidth: '100%'` table squeeze.
- [ ] **Step 2: Fix backend `categoryExpr` in `GET /api/outstock/owner/responded-items`** to check `d.status IN ('restocked_available', 'restocked')` and support `month=YYYY-MM` query filter.
- [ ] **Step 3: Upgrade `OwnerProcurementRespondedOrdersTab.jsx` & `outstock.css`:**
  - Remove inline `style={{ minWidth: '100%' }}` on `.outstock-table` (use `.outstock-desktop-only` table with proper `min-width: 780px` and `overflow: hidden` cells).
  - Add `.outstock-mobile-only` stacked cards (`< 768px`) showing: 2-line med name + type badge + quantity, branch pill + decision badge, compact 3-stage timeline chips, and `Eye` details button — zero horizontal overlap!
  - Add `شهر محدد` (`<input type="month">`) option in the date filter.
- [ ] **Step 4: Run tests to verify pass.**

---

### Task 3: Item-Level SLA Speed Radar Optimization, Month Filter, KPI Sync & `in_preparation` Integrity

**Files:**
- Modify: `server/outstock-manager.js`:
  - Optimize `toCairoWallClockDateServer` & `calculateNetBusinessMinutesServer` (hoist `Intl.DateTimeFormat`, add O(1) full-days math shortcut).
  - Update `deliver`, `receive-branch-stock`, `cancel-item`, and `notify-restocked` to stamp `final_decision_at = COALESCE(final_decision_at, CURRENT_TIMESTAMP)` when an item leaves `pending`/`in_preparation`.
  - Safe non-destructive startup backfill `WHERE final_decision_at IS NULL AND item_status IN ('delivered', 'restocked')`.
  - Upgrade `GET /api/outstock/owner/sla-items` to support `month=YYYY-MM`, distinguish `in_preparation` (pending final decision) from finalized `'fast'/'standard'/'late'/'critical'` buckets, and cache summary+items in Redis/memory (`30s` TTL, invalidated on item status change).
- Modify: `src/components/outstock/owner/OwnerProcurementResponseSpeedTab.jsx`
- Test: `tests/outstock_owner_overhaul_phase2_test.mjs`

- [ ] **Step 1: Write failing test** checking:
  - `in_preparation` items with `final_decision_at === null` do not inflate `'fast'` finalized count (`stageType === 'in_preparation'` has distinct `bucket: 'in_preparation'`).
  - `deliver` / `receive-branch-stock` / `cancel-item` stamp `final_decision_at`.
  - `calculateNetBusinessMinutesServer` parity and `< 50ms` execution on 3,000 items.
- [ ] **Step 2: Implement server SLA speed & integrity fixes** in `server/outstock-manager.js`.
- [ ] **Step 3: Upgrade `OwnerProcurementResponseSpeedTab.jsx`:**
  - Add **`شهر محدد` (`month_pick`)** filter with prev/next arrows.
  - Add `AbortController` / request sequence guard so rapid filter changes never display stale data.
  - Dim/skeleton top KPI cards (`isLoading`) during filter switches so cards & table always stay synchronized.
  - Display clear distinction for items that reached `in_preparation` (`تجهيز: X د | بانتظار الحسم النهائي`) vs items finalized directly (`تجهيز: لم يمر بها | حسم مباشر: Y د`) vs items with both stages.
  - Add responsive mobile cards (`< 768px`) alongside clean desktop table.
- [ ] **Step 4: Run tests to verify pass.**

---

### Task 4: Financial Reports Branch Orders Drill-Down Modal & Instant Month Switching

**Files:**
- Modify: `server/outstock-manager.js` (add `GET /api/outstock/owner/branch-financial-orders`)
- Modify: `server/eda-drugeye-catalog.js` (parallelize `getFinancialReportsData` queries via `Promise.all` + add Redis 45s cache wrapper)
- Modify: `src/utils/outstockApiClient.js` (add `outstockGetBranchFinancialOrders` + client month prefetch helper)
- Modify: `src/components/outstock/owner/OwnerFinancialReportsTab.jsx`
- Test: `tests/outstock_owner_overhaul_phase2_test.mjs`

**Interfaces:**
- Produces: `GET /api/outstock/owner/branch-financial-orders?branchId=...&fromDate=...&toDate=...&status=all|delivered|active|cancelled&page=1&pageSize=40` returning branch summary + paginated orders with embedded per-item status & 3-stage procurement timestamps (`sent_to_procurement_at`, `in_preparation_at`, `final_decision_at`, `delivered_at`).

- [ ] **Step 1: Write failing test** for `branch-financial-orders` contract & `getFinancialReportsData` parallelization.
- [ ] **Step 2: Parallelize `getFinancialReportsData`** in `server/eda-drugeye-catalog.js` using `Promise.all` for independent queries (`deliveredRes`, `approvedReturnsRes`, `costRes`, `depositsRes`, `lostRes`, `branchMatrixRes`, `topLostRes`, `recentSalesRes`, `staleRes`, `prevRes`).
- [ ] **Step 3: Implement `GET /api/outstock/owner/branch-financial-orders`** in `server/outstock-manager.js` + Redis cache invalidation on `deliver`/`sale`/`return`.
- [ ] **Step 4: Upgrade `OwnerFinancialReportsTab.jsx`:**
  - Add **Icon Button (`Eye`)** in every row of `مصفوفة المقارنة المالية للفروع والصيدليات` opening a sleek **Branch Financial Orders Modal** (with status tabs: `الكل`, `المسلمة`, `نشطة بعربون`, `ملغاة/مرتجعة` + search).
  - Clicking any order in the modal reveals full order details + every item with its 3-stage procurement timestamps (`إرسال` / `قيد التجهيز` / `القرار النهائي` / `التسليم`).
  - Add client-side prefetching for adjacent months (`selectedMonth - 1` and `selectedMonth + 1`) + `AbortController` for instant, lag-free month navigation.
- [ ] **Step 5: Run tests to verify pass.**

---

### Task 5: Employee Sales Detail Table Overhaul, Details Modal & Month Comparison Radar

**Files:**
- Modify: `server/outstock-manager.js` (add `GET /api/outstock/owner/employee-sales` supporting server aggregation, paginated detail rows, `month`, and `compareMonth`)
- Modify: `src/utils/outstockApiClient.js` (add `outstockGetOwnerEmployeeSales`)
- Modify: `src/components/outstock/owner/OwnerEmployeeSalesReportTab.jsx`
- Test: `tests/outstock_owner_overhaul_phase2_test.mjs`

- [ ] **Step 1: Write failing test** for `GET /api/outstock/owner/employee-sales` month comparison & slim detail rows (`order_number`, `items_summary`, `pharmacist_name`).
- [ ] **Step 2: Implement `GET /api/outstock/owner/employee-sales`** in `server/outstock-manager.js` (replaces `limit=5000` raw fetch with fast SQL aggregation + paginated orders + optional `compareMonth` KPIs & employee rank deltas).
- [ ] **Step 3: Upgrade `OwnerEmployeeSalesReportTab.jsx`:**
  - Add **Month Selector (`شهر محدد`)** + **Comparison Radar (`مقارنة بالشهر الحالي` أو `مقارنة بأي شهر آخر YYYY-MM`)** showing delta % cards and per-employee sales growth.
  - Redesign `السجل التفصيلي لحجوزات العملاء المنسوبة للموظفين` to show **only 4 clean columns** (`رقم الطلب`, `اسم الصنف (سطرين + شارة عدد الأصناف)`, `اسم الصيدلي الحاجز`, `زر أيقوني للتفاصيل Eye`) + Mobile Card view (`< 768px`).
  - Clicking the `Eye` icon button opens the full professional **Order Details Modal** displaying customer info, branch, booking & delivering staff, amounts/deposits/remaining, and all items with procurement reply timestamps.
- [ ] **Step 4: Run tests to verify pass.**

---

### Task 6: Verification with `node --test`, `oxlint`, `vite build`, and `playwright-cli`

**Files:**
- Verify: All modified files + `tests/outstock_owner_overhaul_phase2_test.mjs`

- [ ] **Step 1: Run backend syntax checks & unit/regression tests:**
  - `node --check server/outstock-manager.js`
  - `node --check server/eda-drugeye-catalog.js`
  - `node tests/outstock_owner_and_complaints_test.mjs`
  - `node tests/outstock_owner_overhaul_test.mjs`
  - `node tests/outstock_owner_overhaul_phase2_test.mjs`
- [ ] **Step 2: Run lint & production build:**
  - `.\node_modules\.bin\oxlint.cmd --quiet src`
  - `.\node_modules\.bin\vite.cmd build`
- [ ] **Step 3: Browser E2E & Mobile Overlap Verification via `playwright-cli`:**
  - Open Owner Portal at desktop (`1440x900`) and mobile (`390x844`):
    ```bash
    playwright-cli open https://169-58-214-20.sslip.io
    playwright-cli resize 390 844
    playwright-cli snapshot
    ```
  - Verify each of the 5 Owner tabs (`متابعة المشتريات`, `أرشيف الردود`, `رادار SLA`, `التقارير المالية`, `مبيعات الموظفين`):
    - Use `playwright-cli eval` to assert zero horizontal bounding-box collision between adjacent table cells/cards on `390x844`.
    - Test Month Filter switching & Comparison Radar rendering (`playwright-cli requests` / `console error` check = 0 errors).
    - Click details icon buttons in `Financial Reports` branch matrix, `Employee Sales` detail log, and `Monitoring` shortages -> verify modals open, populate orders + item procurement timestamps, and close cleanly on `Escape`.
    - Capture verification screenshots (`playwright-cli screenshot --filename=...`) before closing (`playwright-cli close`).
