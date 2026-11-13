# PharmaOS POS & Central Stock Integration Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify PharmaOS POS and Central Stock into a high-integrity, atomic pharmacy operating system with true FEFO batch deduction, rapid batch selection modal, resilient offline selling with provisional stock badging, a medical insurance co-pay engine, and an integrated Owner Executive Command Hub.

**Architecture:** 
A hybrid atomic architecture where online sales execute direct transactional database deductions (`BEGIN ... COMMIT`) via `deductStockAtomic` in `server/stock-manager.js`, modifying `inventory_batches` and recording immutable ledger movements in `inventory_ledger`. Offline sales persist in an Outbox queue with cashier-selected batches, displaying an inline provisional status badge, and sync idempotently upon reconnection. Medical insurance is managed through a configurable co-pay engine with a master toggle in the unified `PharmaOwnerExecutiveHub`.

**Tech Stack:** 
Node.js, Express, PostgreSQL / Supabase, MariaDB sync engine, React 18, Vite, Tailwind CSS, Lucide React, Pure Light Design System.

**Spec:** [docs/superpowers/specs/2026-11-06-pharmaos-pos-central-stock-overhaul-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-06-pharmaos-pos-central-stock-overhaul-design.md)

---

## Global Constraints
- Pure Light Theme (`#ffffff` surfaces, slate borders `#cbd5e1`, emerald accents `#059669`, amber alerts `#d97706`).
- Zero-Lag UI performance (no heavy backdrop blurs, no layout thrashing).
- Strict 15-second server timeout limit; all DB operations must be indexed and lock-free.
- Zero-loss data integrity: no batch deductions without ledger idempotency keys.
- Offline resilience: POS must never crash or block cashiers during network interruptions.

## Review Focus
1. **Concurrency Collision:** Two cashiers selling the same last unit of a batch simultaneously online → `deductStockAtomic` handles row-locking via `FOR UPDATE` and raises insufficient stock or allocates next FEFO batch.
2. **Offline Divergence:** Offline sale with provisional batch syncing after another sale depleted that batch → sync handler gracefully allows provisional negative batch balance and logs an audit reconciliation event.
3. **Cosmetics Insurance Leak:** Prescription contains both medical and cosmetic items → insurance calculation must strictly exclude cosmetics from coverage, attributing 100% of their cost to the patient's out-of-pocket amount.
4. **Fractional Deduction Accuracy:** Selling 1 strip or 2 tablets of a 3-strip pack → fractional conversion (`strip / pack_size`) accurately deducts decimal quantities in `inventory_batches` without rounding errors.
5. **Shift Drawer Discrepancy:** Shift closure under blind count accurately calculates cash discrepancy (`actual_cash - expected_cash`) without exposing expected cash beforehand.

---

### Task 1: Backend Atomic Batch Deduction & POS-to-Stock Ledger Unification

**Files:**
- Modify: `server/stock-manager.js:360-450`
- Modify: `server/outstock-manager.js:13220-13420`
- Create: `scripts/test-pos-atomic-deduction.js`

**Interfaces:**
- Consumes: `deductStockAtomic(client, options)`, `recordLedgerMovement(client, options)`
- Produces: `POST /api/stock/pos/sale-checkout`, unified `/api/pos/sync-event` handler

- [ ] **Step 1: Write test script `scripts/test-pos-atomic-deduction.js`**
  Write an automated Node.js test script verifying:
  - Atomic deduction of a specific `batch_id` reduces `inventory_batches.quantity_on_hand` and `inventory_balances.quantity_on_hand`.
  - Immutable movement entry is recorded in `inventory_ledger` with matching `batch_id` and document number.
  - Idempotent re-execution with same `idempotencyKey` does not double-deduct.
  - Provisional negative stock is allowed when `allowNegative: true`.

- [ ] **Step 2: Run test to verify initial state / failure**
  Run: `node scripts/test-pos-atomic-deduction.js`
  Expected: FAIL or shows existing `NULL batch_id` behavior.

- [ ] **Step 3: Implement `POST /api/stock/pos/sale-checkout` in `server/stock-manager.js`**
  Create atomic endpoint that accepts:
  `{ branchId, invoiceNumber, idempotencyKey, cashierId, cashierName, items, totalAmount, paidAmount, paymentMethod, customerId, insuranceDetails }`.
  Loop through `items`:
  - Extract `productId`, `chosenBatchId`, `quantity`, `unitType`, `packSize`.
  - Calculate `quantityBase = (unitType === 'strip') ? quantity / packSize : (unitType === 'piece') ? quantity / (packSize * 10) : quantity`.
  - Execute `deductStockAtomic` using `specifiedBatchId: chosenBatchId` or FEFO fallback, setting `documentType: 'pos_invoice'`, `documentNumber: invoiceNumber`.
  - Commit transaction and broadcast WebSocket event `pos:sale_synced`.

- [ ] **Step 4: Refactor `/api/pos/sync-event` in `server/outstock-manager.js`**
  Replace naive SQL insert in lines 13350-13386 with a call to the atomic stock deduction function so that offline synced sales also deduct their specific `batch_id` instead of writing `NULL`.

- [ ] **Step 5: Run test to verify pass**
  Run: `node scripts/test-pos-atomic-deduction.js`
  Expected: PASS with 100% ledger, batch, and balance parity.

- [ ] **Step 6: Commit Task 1**
  ```bash
  git add server/stock-manager.js server/outstock-manager.js scripts/test-pos-atomic-deduction.js
  git commit -m "feat(stock): atomic pos sale checkout and batch ledger integration"
  ```

---

### Task 2: Rapid Pharmacist Batch & Expiry Selection Modal

**Files:**
- Modify: `src/components/pos/PosBatchSelectionModal.jsx`
- Modify: `src/components/pos/PosSalesWindow.jsx:1000-1080`
- Modify: `src/utils/stockApiClient.js`

**Interfaces:**
- Consumes: `stockGetBatches({ medication_id, location_id })`
- Produces: `PosBatchSelectionModal` with keyboard selection (`Enter`, `ArrowUp/Down`, numbers 1-9, `Alt+N` for package manual entry)

- [ ] **Step 1: Update `stockApiClient.js` with batch lookup helper**
  Ensure `stockGetBatches` accurately queries batches by `medication_id` and `location_id`, returning active, non-quarantined batches with `quantity_on_hand > 0`, `expiry_date`, and `batch_number`.

- [ ] **Step 2: Upgrade `PosBatchSelectionModal.jsx`**
  - Implement zero-mouse keyboard shortcuts:
    - `ArrowUp / ArrowDown` to navigate batches.
    - `1..9` quick keys to select batch by row index.
    - `Enter` to confirm selected batch and return to cart.
    - `Alt+N` to toggle "إدخال تشغيلة يدوياً من العلبة" (Manual Batch Entry from Box) for uncached or newly received stock.
  - Visual indicators:
    - Expiry status: الأخضر (ساري > 6 أشهر)، الأصفر (قريب الانتهاء 1-6 أشهر)، الأحمر (منتهي الصلاحية - محظور الاختيار).
    - عرض رصيد كل تشغيلة وسعر البيع.

- [ ] **Step 3: Integrate with `PosSalesWindow.jsx`**
  - Remove hardcoded mock batches `EDA-ONLINE` in lines 1029 and 449.
  - When scanning or selecting a product with multiple batches, open `PosBatchSelectionModal`.
  - When product has single batch, auto-select it immediately without modal delay.
  - Attach `selectedBatch: { id, batchNumber, expiryDate, qtyBase }` to the cart item line.

- [ ] **Step 4: Manual test of batch modal workflow in POS**
  Verify scanning or searching an item loads real batches and selecting a batch embeds its batch number in the cart line.

- [ ] **Step 5: Commit Task 2**
  ```bash
  git add src/components/pos/PosBatchSelectionModal.jsx src/components/pos/PosSalesWindow.jsx src/utils/stockApiClient.js
  git commit -m "feat(pos): rapid keyboard-driven FEFO batch selection modal"
  ```

---

### Task 3: Resilient Offline Selling with Provisional Stock Badging

**Files:**
- Modify: `src/utils/posOfflineSync.js`
- Modify: `src/components/pos/PosSalesWindow.jsx`
- Modify: `src/components/pos/pos.css`

**Interfaces:**
- Consumes: Cart item line with `selectedBatch`
- Produces: Inline item badge `isProvisionalStock`, updated `deductLocalStock`

- [ ] **Step 1: Enhance `posOfflineSync.js` deduction**
  Update `deductLocalStock(items)` to ensure that if an item is not found in `pharma_pos_products`, it adds a provisional product entry with negative or provisional batch tracking, rather than silently failing.

- [ ] **Step 2: Add Provisional Badge in `PosSalesWindow.jsx`**
  If an item has `isProvisionalStock: true` or is added while offline with zero confirmed local stock:
  Render a high-contrast, elegant amber pill:
  `<span className="pos-badge-provisional">⚠️ رصيد مؤقت لحين المزامنة</span>`
  alongside the batch and expiry info.

- [ ] **Step 3: Style the Badge in `pos.css`**
  Add Pure Light styles for `.pos-badge-provisional`:
  ```css
  .pos-badge-provisional {
    background: #fef3c7;
    color: #b45309;
    border: 1px solid #fde68a;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  ```

- [ ] **Step 4: Verify offline sale workflow**
  Simulate offline mode by checking that sales complete smoothly and items reflect the provisional badge.

- [ ] **Step 5: Commit Task 3**
  ```bash
  git add src/utils/posOfflineSync.js src/components/pos/PosSalesWindow.jsx src/components/pos/pos.css
  git commit -m "feat(pos): resilient offline selling and provisional stock badging"
  ```

---

### Task 4: Medical Insurance & Co-Pay Engine

**Files:**
- Create: `src/services/posInsuranceService.js`
- Modify: `server/stock-manager.js` (add insurance endpoints & table migration)
- Modify: `src/components/pos/PosPaymentModal.jsx`
- Modify: `src/components/pos/PosSalesWindow.jsx`
- Modify: `src/components/pos/PosShiftModal.jsx`

**Interfaces:**
- Produces: `calculateInsuranceSplit(cart, policy)`, `posGetInsurancePolicies()`, `posSaveInsurancePolicy()`
- Schema: `public.pos_insurance_policies`, `public.pos_insurance_claims`

- [ ] **Step 1: Create DB Tables & Backend Endpoints in `server/stock-manager.js`**
  - Table `public.pos_insurance_policies` (`id`, `name`, `code`, `copay_percent`, `max_claim_limit`, `is_active`, `notes`, `created_at`).
  - Table `public.pos_insurance_claims` (`id`, `policy_id`, `policy_name`, `invoice_id`, `invoice_number`, `branch_id`, `patient_name`, `prescription_number`, `total_amount`, `copay_amount`, `claim_amount`, `status`, `created_at`).
  - Endpoints:
    - `GET /api/pos/insurance/policies`
    - `POST /api/pos/insurance/policies`
    - `POST /api/pos/insurance/claims`
    - `GET /api/pos/insurance/claims/summary`

- [ ] **Step 2: Create `src/services/posInsuranceService.js`**
  Implement:
  - `calculateInsuranceSplit(cartItems, policy)`:
    - Inspects each item: if `item.category === 'cosmetics'` or `item.type === 'cosmetics'`, covered = 0%, copay = 100%.
    - If medication: patient copay = `lineTotal * (policy.copay_percent / 100)`, insurance claim = `lineTotal - copay`.
    - Returns `{ coveredSubtotal, excludedSubtotal, patientTotal, insuranceTotal }`.

- [ ] **Step 3: Integrate Insurance in `PosSalesWindow.jsx` & `PosPaymentModal.jsx`**
  - Add insurance selector in `PosSalesWindow.jsx` (optional toggle for Rx/Prescription window).
  - In `PosPaymentModal.jsx`, display the breakdown:
    - إجمالي الفاتورة (Total)
    - استبعاد تجميل (Cosmetics Excluded)
    - مساهمة التأمين (Insurance Covered)
    - المطلوب سداده من المريض (Patient Co-Pay)
  - Allow paying the patient co-pay via Cash, Card, or Wallet.

- [ ] **Step 4: Update `PosShiftModal.jsx` Shift Summary**
  Add an "إجمالي مطالبات التأمين المعتمدة" card and count in shift closure so cashiers balance both cash and insurance slips.

- [ ] **Step 5: Verify Insurance calculations and cosmetics exclusion**
  Run test script to verify that a cart with 100 EGP medication (20% co-pay) + 50 EGP cosmetics charges patient 70 EGP (20 + 50) and insurance 80 EGP.

- [ ] **Step 6: Commit Task 4**
  ```bash
  git add src/services/posInsuranceService.js server/stock-manager.js src/components/pos/PosPaymentModal.jsx src/components/pos/PosSalesWindow.jsx src/components/pos/PosShiftModal.jsx
  git commit -m "feat(pos): medical insurance and co-pay calculation engine"
  ```

---

### Task 5: Master Owner Executive Command Hub (`PharmaOwnerExecutiveHub`)

**Files:**
- Create: `src/components/pos/PharmaOwnerExecutiveHub.jsx`
- Modify: `src/components/pos/PosSystemView.jsx`
- Modify: `src/components/stock/StockSystemView.jsx`
- Modify: `src/components/layout/DesktopLayout.jsx`

**Interfaces:**
- Consumes: POS metrics, Stock overview, Shift logs, Insurance config
- Produces: Unified Owner Center with 5 tabs:
  1. `kpi_overview` - مؤشرات أداء المبيعات والمخزون الموحدة
  2. `pos_shifts` - رقابة الورديات وإقفال الدرج الأعمى
  3. `stock_radar` - كشاف المخازن المركزية والتحويلات اللحظية
  4. `batch_quarantine` - رادار الحجر والمنشورات الرقابية الفورية
  5. `insurance_settings` - إدارة جهات التأمين والمفتاح الرئيسي

- [ ] **Step 1: Implement `PharmaOwnerExecutiveHub.jsx`**
  - Full-width modern interface adhering to Pure Light Theme standards.
  - KPI Cards: إجمالي مبيعات اليوم، صافي الأرباح، قيمة المخزون الحالي، عدد الورديات المفتوحة، التنبيهات الحرجة.
  - Tab 1: Live POS shifts table with Blind Drawer variances (العجز والزيادة).
  - Tab 2: Stock Balances & Inter-Branch in-transit goods tracker.
  - Tab 3: Regulatory batch quarantine controller (Freeze/Unfreeze batch with instant WebSocket broadcast).
  - Tab 4: Insurance master toggle (`enable_insurance_module`) and insurance policies CRUD.

- [ ] **Step 2: Bind in Navigation (`PosSystemView.jsx` & `StockSystemView.jsx` & `DesktopLayout.jsx`)**
  - Ensure pressing `Alt+O` or clicking "بوابة المالك التنفيذية" opens this unified hub.
  - Owner-only access gate (`authRole === 'owner'`).

- [ ] **Step 3: Test Owner Hub interaction**
  Verify toggling insurance updates POS immediately, and quarantining a batch blocks it at the register.

- [ ] **Step 4: Commit Task 5**
  ```bash
  git add src/components/pos/PharmaOwnerExecutiveHub.jsx src/components/pos/PosSystemView.jsx src/components/stock/StockSystemView.jsx src/components/layout/DesktopLayout.jsx
  git commit -m "feat(owner): unified executive command hub for pos and central stock"
  ```

---

### Task 6: Mathematical Audit, Zero-Lag Verification & Production Build

**Files:**
- Create: `scripts/audit-pos-stock-integration.js`
- Build Output: `dist/`

- [ ] **Step 1: Run integration audit script `scripts/audit-pos-stock-integration.js`**
  Verify:
  - 100% mathematical integrity across all 31 employee attendance and payroll calculations.
  - POS sales ledger entries match physical batch deductions without orphan balances.
  - Zero mock batches in online search results.

- [ ] **Step 2: Run Vite production build**
  Run: `npm run build`
  Expected: Successful clean build without syntax errors or missing dependencies.

- [ ] **Step 3: Commit Task 6 & Update GEMINI.md**
  Update `GEMINI.md` with active changelog for the POS & Central Stock overhaul.
  ```bash
  git add GEMINI.md scripts/audit-pos-stock-integration.js
  git commit -m "docs: complete pos and central stock overhaul changelog and audit"
  ```

