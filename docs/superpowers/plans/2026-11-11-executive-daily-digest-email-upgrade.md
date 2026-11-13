# Executive Daily Digest Email Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the Executive Daily Digest email system to eliminate stale requests, split requests into pending-admin and approved-today sections, accurately detail shifts and elapsed hours for today, and add executive operational health indicators.

**Architecture:** Refactor `compileDailyDigestData` in `src/utils/digestDataEngine.js` to compile strict date-scoped and admin-pending requests, compute dynamic active shift hours, and support multi-shift attendance per employee. Update `generateDailyDigestHTML` in `src/utils/gmailService.js` to render the enriched shift table, dedicated pending/approved request sections, operational health banner, and 1-click action links.

**Tech Stack:** JavaScript (ES Modules), React 18, Vite, Node.js (verification).

**Spec:** `docs/superpowers/specs/2026-11-11-executive-daily-digest-email-upgrade-design.md`

## Global Constraints

- Preserve pure light theme styling and high-contrast email client compatibility (inline CSS, `<table>` layout).
- Strict backward compatibility: `compileDailyDigestData` and `generateDailyDigestHTML` signatures must accept existing callers (`useDailyDigestCron.js`, `GmailConfigCard.jsx`).
- Zero data loss: All request types and leave requests must continue to be mapped via `DIGEST_REQUEST_TYPE_MAP`.
- All tests must pass: `scripts/verify_all_screens_complete.mjs` and `oxlint`.

## Review Focus

1. Requests with missing or varied date formats (`date`, `createdAt`, `startDate`, `effectiveDate`) must resolve correctly without throwing errors.
2. Active overnight shifts (started before midnight, e.g. 23:00 yesterday) must show active status and elapsed hours without negative numbers or NaN.
3. Employees with multiple shifts on the same day (e.g. morning + evening or branch secondment) must appear for all shifts worked rather than being dropped.
4. Requests approved today must be separated from historical approved requests even if `approvedAt` is missing but `updatedAt` matches `targetDate`.
5. Empty state handling: If there are 0 pending requests or 0 approved requests today, render clean, reassuring Arabic status notices instead of broken tables.

---

### Task 1: Upgrade `compileDailyDigestData` in `src/utils/digestDataEngine.js`

**Files:**
- Modify: `src/utils/digestDataEngine.js`
- Test: `scripts/test_digest_engine.mjs` (Create)

**Interfaces:**
- Consumes: `state` (employees, branches, shifts, activeShifts, requests, leaveRequests, branchSales) and `targetDate`.
- Produces: `digestData` object with enriched `branchSummaries[].presentEmployees`, `requestsSummary.pendingAdminRequests`, `requestsSummary.approvedTodayRequests`, `requestsSummary.pendingAdminCount`, `requestsSummary.approvedTodayCount`, and updated `totalHoursToday`.

- [ ] **Step 1: Write verification test for `digestDataEngine.js`**

Create `scripts/test_digest_engine.mjs` to test:
- Filtering pending requests vs. approved-today requests.
- Excluding old historical approved requests (e.g. from 2026-10-01).
- Calculating active shift elapsed hours dynamically.
- Preserving multiple shifts for an employee on the same date.

- [ ] **Step 2: Run test to verify it fails with current code**

Run: `node scripts/test_digest_engine.mjs`  
Expected: FAIL on old requests being included or active hours missing.

- [ ] **Step 3: Implement new request categorization and dynamic hours calculation in `src/utils/digestDataEngine.js`**

- In `compileDailyDigestData`:
  - Calculate `elapsedHours` for active shifts using current time vs start time.
  - Calculate total hours today as `completedShiftsHours + activeShiftsElapsedHours`.
  - Allow multiple shifts per employee in `branchSummaries[].presentEmployees` by tagging each entry with `shiftId` and shift name (`وردية صباحية`, `وردية مسائية`, `وردية ليلية`, or schedule label).
  - Filter `pendingAdminRequests`: strictly requests where `status === 'pending' || status === 'pending_admin' || (!adminApproved && branchApproved)` excluding already approved/rejected. Sort by `createdAt` descending.
  - Filter `approvedTodayRequests`: requests where `(status === 'approved' || adminStatus === 'approved')` and approval date matches `targetDate`.
  - Set `requestsSummary`:
    - `totalToday`: total requests created or decided today.
    - `pendingAdminCount`: count of actionable pending requests.
    - `approvedTodayCount`: count of requests approved today.
    - `pendingAdminRequests`: list of pending requests with duration waiting.
    - `approvedTodayRequests`: list of approved requests today.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/test_digest_engine.mjs`  
Expected: PASS.

---

### Task 2: Upgrade Email Template in `src/utils/gmailService.js`

**Files:**
- Modify: `src/utils/gmailService.js`
- Test: `scripts/test_digest_email_html.mjs` (Create)

**Interfaces:**
- Consumes: `digestData` produced by Task 1 and `orgSettings`.
- Produces: Complete, responsive HTML email string returned by `generateDailyDigestHTML(digestData, orgSettings)`.

- [ ] **Step 1: Write HTML output test**

Create `scripts/test_digest_email_html.mjs` to assert that `generateDailyDigestHTML`:
- Contains Operational Health Banner.
- Contains the 4 updated KPI cards (with accurate today's requests and hours).
- Renders the enriched shifts table containing: `الموظف`, `الوردية`, `الحضور`, `الانصراف`, `مدة العمل`, `الحالة`, `نوع التسجيل`.
- Contains separate sections for `طلبات بانتظار قرار الإدارة العليا` and `طلبات تم اعتمادها اليوم فقط`.
- Contains 1-Click Action Links (`/?tab=requests`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/test_digest_email_html.mjs`  
Expected: FAIL on missing sections/columns.

- [ ] **Step 3: Update `generateDailyDigestHTML` in `src/utils/gmailService.js`**

- Add Operational Health Banner at top showing system stability and attendance rate.
- Update the 4 KPI cards:
  - Attendance Rate: `present / total` + active on duty now.
  - Actual Hours Worked: Total hours (completed + active so far).
  - Requests: `pendingAdminCount` pending decision, and `approvedTodayCount` approved today.
  - Branch Sales: Today's sales + branch counts.
- Re-architect Branch Attendance Table:
  - Columns: `الموظف والكود`, `الوردية`, `الحضور`, `الانصراف`, `مدة العمل`, `الحالة`, `نوع البصمة`.
  - Badges: Green for active, blue for completed, purple/indigo for night shifts.
- Re-architect Section 2 (Requests):
  - Sub-section 2.1: `⏳ طلبات بانتظار قرار الإدارة العليا` with employee, branch, type, details, wait time, and direct action link.
  - Sub-section 2.2: `✅ قرارات اليوم المعتمدة` with employee, branch, type, details, and approval timestamp.
  - Clean fallback messages when lists are empty.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/test_digest_email_html.mjs`  
Expected: PASS.

---

### Task 3: Full Integration & Code Quality Verification

**Files:**
- Test: `scripts/verify_all_screens_complete.mjs`
- Lint: `oxlint`
- Build: `npm run build`

- [ ] **Step 1: Run comprehensive payroll & screen verification**

Run: `node scripts/verify_all_screens_complete.mjs`  
Expected: 100% PASS for all 31 employees with 0 deviations.

- [ ] **Step 2: Run linter and syntax check**

Run: `npx oxlint src/utils/digestDataEngine.js src/utils/gmailService.js`  
Expected: 0 errors.

- [ ] **Step 3: Build production bundle**

Run: `npm run build`  
Expected: Build succeeds without errors.

- [ ] **Step 4: Update architectural knowledge and changelog**

- Run `graphify update .`
- Update `GEMINI.md` active changelog with details of the upgrade.

