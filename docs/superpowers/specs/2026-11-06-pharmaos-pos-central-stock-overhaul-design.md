# PharmaOS POS & Central Stock Integration Overhaul — Design Document

**Date:** 2026-11-06  
**Status:** In Review (Draft for Builder Check & Approval)  
**Author:** Lead Software Architect & Full-Stack Systems Engineer  
**Target:** PharmaOS Point-of-Sale (POS) & Central Stock Management Systems  

---

## 1. Intent and The Why

The primary goal of this overhaul is to transform **PharmaOS POS** and **Central Stock Management (نظام المخازن المركزية)** into a bulletproof, enterprise-grade pharmacy operating system rivaling top market solutions (e.g., El Ezaby, 19011, Care+, PharmaLine).

### Current Pain Points:
1. **Ledger & Batch Disconnect:** POS sales historically registered movements in `inventory_ledger` and `inventory_balances` with `batch_id = NULL`, bypassing real-time batch deduction (`inventory_batches`) and causing divergence between overall medication quantities and FEFO batch balances.
2. **Mock Batches on Cloud Search:** When pharmacists search online for products not yet cached in the POS terminal, fallback mock batches (`EDA-ONLINE` with fake dates) were injected, undermining physical stock integrity.
3. **Absence of Unified Owner Executive Command:** Business owners currently have to toggle across disparate tabs and screens to review POS shifts, central stock levels, audit logs, supplier invoices, and regulatory quarantines.
4. **Lack of Medical Insurance & Co-Pay Engine:** Pharmacies cannot service insured prescriptions, union discount cards, or corporate medical funds with automated co-pay splits and cosmetic-item exclusions.
5. **Offline Stock Visibility:** Offline sales lacked explicit item-level status badges indicating that stock deduction is temporarily provisional pending server synchronization.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals:
* **True Atomic FEFO Batch Deduction:** Direct DB transactional execution (`BEGIN ... COMMIT`) utilizing `deductStockAtomic` in `server/stock-manager.js` for all online sales.
* **Rapid Batch & Expiry Selection Modal:** A high-speed, keyboard-accessible modal (`Alt+B` or automatic on scan) allowing the pharmacist to confirm or switch the batch number and expiry date in milliseconds.
* **Resilient Offline Selling with UI Badging:** Uninterrupted offline sales permitting temporary provisional stock deductions when offline, accompanied by a prominent badge `⚠️ بيع غير متزامن (مخزون مؤقت)` on the invoice item.
* **Medical Insurance & Co-Pay Engine:** Support for insurance providers, customizable patient co-pay percentage (0%–100%), automatic exclusion of non-pharmaceutical/cosmetic items, and a master toggle switch in the Owner Hub to enable/disable the feature system-wide.
* **Unified Owner Executive Hub (`PharmaOwnerExecutiveHub`):** A single pane of glass aggregating POS sales reports, cashier shift closures (with blind cash drawer reconciliation), central warehouse balances, inter-branch transfer tracking, and batch recall quarantine controls.
* **UI/UX Modernization & Bugfixes:** Adherence to strict enterprise design standards: **100% Pure Light Theme**, zero mouse requirement (Zero-Mouse / Keyboard-Driven), high-contrast readability, and zero lag (elimination of intensive CSS blur filters and heavy transforms).

### Non-Goals:
* Replacing existing MariaDB/PostgreSQL sync schemas with non-relational storage.
* Altering unrelated HR or payroll calculation modules beyond existing spiff commission links.
* Eliminating offline-first capabilities; offline capability is preserved and strengthened.

### Anti-Goals:
* Hard blocking cashiers from completing emergency sales if cloud network latency spikes or internet goes down.
* Allowing duplicate stock ledger entries upon offline re-synchronization (prevented via strict idempotency keys).
* Mixing dark theme elements into POS and Stock dashboards.

---

## 3. Constraints

1. **Database & Sync:** Hybrid database environment (Supabase PostgreSQL in production cloud + MariaDB / MySQL locally). All queries must adhere to standard SQL syntax or use PostgreSQL compatibility layers.
2. **API Timeout:** Strict 15-second server timeout on cyberpanel/OpenLiteSpeed environments. Batch operations must be atomic and lock-free.
3. **UI Performance:** Sub-100ms response time on all barcode scans, hotkeys, and window switching.
4. **Theme Standard:** Pure Light Theme (`#ffffff`, slate borders `#cbd5e1`, emerald accents `#059669`, amber alerts `#d97706`) as specified in `GEMINI.md`.

---

## 4. Architectural Approaches

### Approaches Considered:
1. **Approach 1: Unified Atomic Online-Direct + Offline Outbox Engine (SELECTED)**  
   *Online:* Real-time transactional API calls directly allocate and deduct specific batches in `inventory_batches` and record movements in `inventory_ledger`.  
   *Offline:* Outbox Queue buffers the sale with the cashier's chosen batch or provisional negative balance. Re-sync applies idempotency keys atomically.  
   *Trade-off:* Requires unifying `outstock-manager.js` POS sync logic into the robust `stock-manager.js` engine, but provides 100% data integrity and zero stock divergence.
2. **Approach 2: Outbox-Only Deferred Queue Architecture (REJECTED)**  
   Buffers all sales to local queue even when online. Rejected due to latency in multi-terminal stock reflection and high risk of concurrent batch over-selling.
3. **Approach 3: Strict Online-Only Lock Engine (REJECTED)**  
   Disallows negative stock or offline sales. Rejected because it directly contradicts the user requirement to allow selling during network disconnection.

---

## 5. Architectural Decisions (As Decided by User)

1. **Rapid Pharmacist Batch Selection Modal:**  
   When an item is scanned or selected, if multiple batches exist (or if the pharmacist triggers `Alt+B`), a lightning-fast modal displays available batches sorted by FEFO (nearest expiry first), quantity in stock, and cost. The pharmacist can press `Enter` to confirm the top batch or use arrow keys/quick numbers (1, 2, 3) to select an alternative batch from the shelf.
2. **Provisional Offline Selling with UI Badging:**  
   If an item has zero known local stock or the terminal is offline, the sale proceeds without blocking. The invoice item displays an alert badge: `⚠️ رصيد مؤقت لحين المزامنة`, and the event is tagged for background reconciliation upon network restoration.
3. **Execution Phasing:**  
   - **Phase 1:** Core Data Integrity & Unified Backend Ledger (Atomic Batch Deduction, POS-to-Stock Ledger unification, and Sync Engine).  
   - **Phase 2:** POS Front-End Overhaul (Batch Modal, Offline Badging, Barcode handling, and UI bugfixes).  
   - **Phase 3:** Medical Insurance & Co-Pay Engine implementation.  
   - **Phase 4:** Unified Owner Executive Hub (`PharmaOwnerExecutiveHub`) & Central Stock synchronization.  
   - **Phase 5:** End-to-end mathematical verification, Vite production build, and live deployment.
4. **Medical Insurance & Co-Pay System:**  
   Supported in checkout and sales windows. Can be toggled on/off globally or per branch from the Owner Hub. Allows selecting provider (e.g., Syndicate, Corporate TPA, Universal Health Insurance), co-pay %, prescription number, and auto-excludes cosmetics from coverage.
5. **Unified Owner Hub:**  
   A dedicated executive view combining POS live shift audits, drawer discrepancies, stock balances, transfers, recalls, and insurance management.

---

## 6. Detailed Technical Specifications & Builder Resolutions

### 6.1. Offline Re-Sync & Conflict Handling (Resolved: Option A + Audit Log)
* When an offline sale synchronizes, `deductStockAtomic` respects the physical batch and expiry date selected by the pharmacist on the package, allowing temporary provisional negative stock on that specific batch if it was depleted online while offline.
* Every provisional or negative deduction is automatically flagged in `inventory_audit_logs` and highlighted in the **Owner Executive Hub** with an action button: `[مطابقة تسوية الجرد / ربط مع فاتورة توريد واردة]`.

### 6.2. Pharmacist Physical Package Batch Entry (Resolved)
* If an item has zero local system stock or is scanned from an uncached product, the rapid `PosBatchSelectionModal` features an **"إدخال تشغيلة وصلاحية من العلبة"** quick input.
* The pharmacist can scan or type the batch number and expiry date (`MM/YY` or `YYYY-MM-DD`). The system creates a provisional batch record and prints the exact batch on the receipt.

### 6.3. Insurance & Shift Drawer Auditing (Resolved)
* **Co-pay Collection:** The patient co-pay portion (e.g., 20%) is collected at checkout via Cash, Visa, or Wallet, and enters the cashier's active shift drawer.
* **Insurance Claim Tracking:** The remaining covered amount (e.g., 80%) is registered in `public.pos_insurance_claims` as an Accounts Receivable (A/R) balance against the insurance provider.
* **Shift Reconciliation:** In `PosShiftModal.jsx`, the shift closure summary lists:
  - النقدية الفعلية (Cash in Drawer)
  - مدفوعات الفيزا (Visa Card Total)
  - مسحوبات المحفظة (Wallet Deductions)
  - إجمالي مطالبات التأمين المعتمدة (Insurance Claims Total & Claims Count)

### 6.4. Regulatory Batch Quarantine Hard Block (Resolved)
* Recalled and quarantined batches are synchronized locally.
* Any attempt to scan or sell a quarantined batch triggers a hard stop: `⛔ صنف / تشغيلة مسحوبة رقابياً بأمر هيئة الدواء ويحظر بيعها نهائياً`.
* No supervisor override is permitted for regulatory recalls to protect the pharmacy against legal liabilities and patient harm.

### 6.5. Scope & Inter-Branch Transfers (Resolved)
* POS terminal sales deduct strictly from the terminal's registered branch location (`loc_branch_<branchId>`).
* Sister branch stock and Central Stock are displayed via the live inter-branch stock radar. If a customer requests an out-of-stock item, the cashier can initiate a background transfer order (`inventory_transfers`) without cross-branch ledger mutation during direct sale.

---

## 7. What's Left to the Builder
* Schema migrations in `schema_supabase.sql` and server endpoints.
* Component styling in Pure Light theme using existing CSS variable design system (`pos.css`, `stock.css`).
* Keyboard shortcuts mapping (`Alt+B` for batch modal, `F1..F12` preservation).


