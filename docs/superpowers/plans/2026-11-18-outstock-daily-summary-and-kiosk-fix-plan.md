# OutStock Daily Summary & Kiosk AI Engine Freeze Resolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the comprehensive 360° OutStock supply chain reporting into the automated Daily Summary (WhatsApp & PDF), including unavailable items and branch complaints, and radically resolve the kiosk AI engine 78% freeze.

**Architecture:** 
1. Build `fetchOutstockDailySummaryData(db, targetDate)` in `server/daily-summary-engine.js` querying all OutStock PostgreSQL tables for the target day.
2. Wire `db` into `daily-summary-daemon.js` (for both API endpoints and background daemon).
3. Extend WhatsApp text formatter and PDF generator with dedicated OutStock KPI cards, unavailable items table, branch complaints table, and supplier activity table.
4. Overhaul `faceApiHelper.js` with WebGL GPU timeout guards, CPU SIMD fast-path on kiosk/mobile, error status dispatching, and granular 70-100% progress steps.

**Tech Stack:** Node.js (Express), PostgreSQL (pg Pool), React 18, Tailwind CSS, Cairo/Noto Sans Arabic Fonts, MediaPipe FaceLandmarker, ONNX Runtime Web.

**Spec:** [2026-11-18-outstock-daily-summary-and-kiosk-fix-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-11-18-outstock-daily-summary-and-kiosk-fix-design.md)

---

## Global Constraints
- Preserve full backward compatibility; if OutStock tables are empty or DB fails, summary returns zeroed OutStock data without failing.
- Keep Arabic RTL typography with Cairo and Noto Sans Arabic fonts in PDF.
- Strictly adhere to pure light theme.
- Evidence before assertions: verify with live API calls and builds.

---

## Review Focus
1. What if `outstock_orders` has no rows for `targetDate`? (Handled: defaults to 0).
2. What if `outstock_order_complaints` table is missing on older instances? (Handled: wrapped in `try/catch` with fallback empty array).
3. What if MediaPipe WebGL GPU creation stalls on mobile/kiosk? (Handled: 4-second timeout race fallback to CPU).
4. What if `db` is temporarily busy or reconnecting? (Handled: resilient queries with `COALESCE`).
5. What if an error occurs during model initialization? (Handled: `setEngineStatus('error')` called, allowing retry).

---

### Task 1: OutStock Data Extractor Engine (`server/daily-summary-engine.js`)

**Files:**
- Modify: `server/daily-summary-engine.js`

**Interfaces:**
- Produces: `fetchOutstockDailySummaryData(db, targetDate)` returning structured OutStock telemetry.
- Produces: updated `compileDailySummaryData(state, targetDate, { outstockData })`.

- [ ] **Step 1: Implement `fetchOutstockDailySummaryData(db, targetDate)`**
  Add robust parallel SQL queries for:
  - Orders created today (`outstock_orders` where `created_at::date = targetDate`).
  - Collections from delivered orders (`outstock_branch_sales` where `created_at::date = targetDate`).
  - Procurement items status counts: `available_by_procurement`, `unavailable_in_market`, `pending`.
  - Detailed list of `unavailableItems` (medication name, order number, customer, branch, notes).
  - Supplier invoices received today (`outstock_supplier_invoices` where `invoice_date = targetDate`).
  - Order receipts received at branches today (`outstock_order_receipts` where `receipt_date = targetDate`).
  - Supplier payments today (`outstock_supplier_payments` where `payment_date = targetDate`).
  - Branch withdrawals today (`outstock_branch_withdrawals` where `withdrawal_date = targetDate`).
  - Branch complaints today (`outstock_order_complaints` where `created_at::date = targetDate`).
  - Branch-by-branch OutStock aggregation mapping.

- [ ] **Step 2: Update `compileDailySummaryData`**
  Merge `outstockData` into the returned summary object under `summary.outstock`.

---

### Task 2: Wire OutStock DB into Daemon & API Routes (`server/daily-summary-daemon.js` & `server/hr-backend.js`)

**Files:**
- Modify: `server/daily-summary-daemon.js`
- Modify: `server/hr-backend.js`

**Interfaces:**
- Consumes: `fetchOutstockDailySummaryData` from Task 1.
- Passes: `db` to `startDailySummarySchedulerDaemon` and `dispatchDailySummaryNow`.

- [ ] **Step 1: Update `dispatchDailySummaryNow` and scheduler in `daily-summary-daemon.js`**
  - Pass `db` into `dispatchDailySummaryNow`.
  - Await `fetchOutstockDailySummaryData(db, dateStr)` before calling `compileDailySummaryData`.
  - Pass `db` to `startDailySummarySchedulerDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io, db)`.

- [ ] **Step 2: Update API endpoints in `registerDailySummaryRoutes`**
  - In `GET /api/whatsapp/daily-summary`: fetch `outstockData` via `fetchOutstockDailySummaryData(db, targetDate)` and pass to `compileDailySummaryData`.
  - In `GET /api/whatsapp/daily-summary/pdf`: do the same.
  - In `POST /api/whatsapp/daily-summary/send`: pass `db` to `dispatchDailySummaryNow`.

- [ ] **Step 3: Update `server/hr-backend.js`**
  - Pass `db` into `startDailySummarySchedulerDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io, db)`.

---

### Task 3: WhatsApp Text Message & Executive PDF Generation (`server/daily-summary-engine.js`)

**Files:**
- Modify: `server/daily-summary-engine.js`

- [ ] **Step 1: Enhance `formatDailySummaryWhatsAppMessage(summary)`**
  - Add section for OutStock supply chain (Customer Orders, Procurement SLA, Supplier Invoices & Receipts, Financial Movements).
  - Add branch complaints count and summary.
  - Add list of unavailable items (if any).
  - Add per-branch OutStock summary line in branch cards.

- [ ] **Step 2: Enhance `generateDailySummaryPdfHtml(summary)`**
  - Add 4 colored OutStock KPI cards (Customer Orders, Collections, Procurement SLA, Supplier Deliveries).
  - Add a dedicated table for **الأصناف التي تعذر توفيرها في السوق (Unavailable Medications)**.
  - Add a dedicated table for **شكاوى الفروع الواردة اليوم (Branch Complaints)**.
  - Add supplier invoices and branch receipts summary table.
  - Add per-branch OutStock stats in the branches overview table.

---

### Task 4: Radical Root-Cause Resolution for Kiosk 78% Freeze (`src/utils/faceApiHelper.js` & `ElectronicKioskView.jsx`)

**Files:**
- Modify: `src/utils/faceApiHelper.js`
- Modify: `src/components/kiosk/ElectronicKioskView.jsx`

- [ ] **Step 1: Implement WebGL GPU Timeout Guard & Prioritized CPU Fast-Path**
  - In `faceApiHelper.js`, wrap the GPU delegate attempt in a 3500ms timeout race.
  - If GPU fails or exceeds 3500ms, abort immediately and fall back to CPU with WebAssembly SIMD.
  - Wrap `FilesetResolver.forVisionTasks` in an 8-second timeout per candidate.

- [ ] **Step 2: Error Notification & Auto-Recovery in `catch`**
  - When an error occurs, call `setEngineStatus('error')` and `setEngineProgress(0)`.
  - Provide an auto-retry once in safe CPU mode.

- [ ] **Step 3: Smooth Granular Progress Steps (70% - 100%)**
  - Replace single jump to 78% with progressive milestones (72%, 76%, 82%, 88%, 94%, 100%).

- [ ] **Step 4: Update `ElectronicKioskView.jsx`**
  - Add error state badge with click-to-retry button (`⚠️ تعذر إقلاع المحرك - انقر لإعادة المحاولة`).
  - Ensure PIN code input is always immediately available and interactive regardless of engine status.

---

### Task 5: Testing, VPS Deployment & Live Verification

**Files:**
- Modify: `scripts/deploy_all.cjs`
- Target VPS: `admin@169.58.214.20`

- [ ] **Step 1: Run frontend build (`npm run build`)**
  Ensure zero syntax or build errors.

- [ ] **Step 2: Deploy to VPS**
  Deploy bundle and backend files to production server, restart `hr-backend-server`.

- [ ] **Step 3: Live Verification**
  - Call `GET /api/whatsapp/daily-summary` and verify `summary.outstock` contains valid structured data.
  - Call `GET /api/whatsapp/daily-summary/pdf` and verify PDF generation contains OutStock tables, unavailable items, and complaints.
  - Verify kiosk AI engine status endpoint and behavior.
