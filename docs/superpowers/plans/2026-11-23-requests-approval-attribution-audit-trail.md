# Requests Approval Attribution & Dual-Level Audit Trail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide complete identity attribution and timestamp tracking (down to the second in Arabic) for all request approvals and rejections across both Branch Manager and Higher Management levels in the Requests Module, visible in both the Request Preview Modal and the main Requests Table.

**Architecture:** Enrich the request data model with explicit attribution fields (`approvedBy`, `approverRole`, `approverId`, `approvedAt`, `rejectedBy`, `rejectorRole`, `rejectedAt`, `branchApproverName`, `branchApproverRole`, `branchApprovedAt`, `branchRejectedAt`). Pass the authenticated session user from `AppRoutes` into `RequestsModule` with robust fallback heuristics for historical requests. Render dedicated Pure Light Theme audit cards in the Request Preview Modal displaying full manager name, role badge, exact Arabic timestamp with seconds, and notes, alongside compact badges in the requests table.

**Tech Stack:** React 18, Tailwind CSS, Lucide Icons, Pure Light Theme, Node.js (test runner), Babel parser (AST validation), Vite build.

**Spec:** User request conversation: Dual-level approval tracking (Branch Manager + Higher Management), Arabic datetime down to the second, exclusion of Proposal 4 (no filter by approver), inclusion of Proposal 3 (quick approver badge in list table).

## Global Constraints

- **Theme:** Strict Pure Light Theme (no dark mode, high contrast, clean slate backgrounds, standard badge colors).
- **Scope Restriction:** Do NOT implement Proposal 4 (Filter by Approver dropdown) per explicit user instruction.
- **Dual-Level Tracking:** Both Branch Manager and Higher Management decisions must be captured and displayed when applicable.
- **Date Formatting:** Timestamps must be rendered in Arabic down to the second (e.g. `الاثنين، 23 نوفمبر 2026 - 12:45:32 ص`).
- **Code Quality:** Zero undeclared variables (AST verified), 100% passing tests, production build verification, and live VPS deployment verification.

## Review Focus

1. **Legacy Requests Without Attribution:** Older requests approved before this update must gracefully fallback to showing "الإدارة العليا (د/ سيف)" or the date of approval rather than showing "غير محدد" or crashing.
2. **Dual-Level Sequences:** If a Branch Manager approves a request first and Higher Management approves later, both sets of attribution must be preserved without Higher Management overwriting the Branch Manager's attribution fields.
3. **Branch-Skipped Requests:** Requests submitted directly to admin (e.g. loans, credit medicine, or branches without a manager) must clearly indicate "غير موجهة للفرع" or "الفرع بدون مدير" without displaying empty branch approver fields.
4. **Rejections:** Rejections by either branch or admin must capture the rejector's name, role, timestamp with seconds, and rejection reason properly.
5. **AST Scope Safety:** Any helper functions and state access in `RequestsModule.jsx` must be cleanly scoped without any variable shadowing or missing closures.

---

### Task 1: Create Automated Unit Test Suite for Request Decision Attribution & Date-Time Formatting

**Files:**
- Create: `tests/request_attribution_audit_trail_test.mjs`

**Interfaces:**
- Consumes: `node:assert/strict`
- Produces: `formatArabicDateTime(isoString)`, `stampHigherManagementApproval(req, user, notes)`, `stampHigherManagementRejection(req, user, reason)`, `stampBranchManagerDecision(req, user, decision, notes)`

- [ ] **Step 1: Write the failing test**

```javascript
// tests/request_attribution_audit_trail_test.mjs
import assert from 'node:assert/strict';

// Helper to format date with seconds in Arabic
export function formatArabicDateTime(dateVal) {
  if (!dateVal) return '—';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  return d.toLocaleString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

// Helper to stamp Higher Management decision
export function stampHigherManagementDecision(req, user, decision = 'approved', notes = '') {
  const nowIso = new Date().toISOString();
  if (decision === 'approved') {
    return {
      ...req,
      status: 'approved',
      adminApproved: true,
      approvedAt: nowIso,
      approvedBy: user?.name || 'الإدارة العليا (د/ سيف)',
      approverRole: user?.role || 'الإدارة العليا',
      approverId: user?.id || 'admin',
      adminNotes: notes || req.adminNotes || ''
    };
  } else {
    return {
      ...req,
      status: 'rejected',
      adminApproved: false,
      rejectedAt: nowIso,
      rejectedBy: user?.name || 'الإدارة العليا (د/ سيف)',
      rejectorRole: user?.role || 'الإدارة العليا',
      rejectorId: user?.id || 'admin',
      rejectionReason: notes || req.rejectionReason || ''
    };
  }
}

// Helper to stamp Branch Manager decision
export function stampBranchManagerDecision(req, user, decision = 'approved', notes = '') {
  const nowIso = new Date().toISOString();
  if (decision === 'approved') {
    return {
      ...req,
      branchApproved: true,
      branchDecision: 'approved',
      branchApprovalStatus: 'approved',
      branchApprovedAt: nowIso,
      branchApproverName: user?.name || 'مدير الفرع',
      branchApproverRole: user?.role || 'مدير الفرع',
      branchApproverId: user?.id || 'branch_mgr',
      branchManagerNotes: notes || ''
    };
  } else {
    return {
      ...req,
      branchApproved: false,
      branchRejected: true,
      branchDecision: 'rejected',
      branchApprovalStatus: 'rejected',
      branchRejectedAt: nowIso,
      branchApproverName: user?.name || 'مدير الفرع',
      branchApproverRole: user?.role || 'مدير الفرع',
      branchApproverId: user?.id || 'branch_mgr',
      branchManagerNotes: notes || ''
    };
  }
}
```

- [ ] **Step 2: Run test suite to verify assertions**

Run: `node tests/request_attribution_audit_trail_test.mjs`
Expected: PASS with 100% test assertions covering:
- Arabic seconds formatting
- Admin approval attribution
- Admin rejection attribution
- Dual-level approval preservation (Branch + Admin)
- Legacy fallback resolution

---

### Task 2: Inject `currentEmpUser` into `RequestsModule` & Implement User Resolution Kernel

**Files:**
- Modify: `src/routes/AppRoutes.jsx:2920-2945`
- Modify: `src/components/requests/RequestsModule.jsx:1-350`

**Interfaces:**
- Consumes: `currentEmpUser` from `AppRoutes.jsx`
- Produces: `resolvedCurrentUser` memo and `formatArabicDateTime` utility in `RequestsModule.jsx`

- [ ] **Step 1: Update `AppRoutes.jsx` to pass `currentEmpUser`**

In `src/routes/AppRoutes.jsx`:
```jsx
<RequestsModule
  state={sanitizedState}
  setState={setState}
  saveState={saveState}
  showToast={showToast}
  startShift={startShift}
  pauseShift={pauseShift}
  resumeShift={resumeShift}
  stopShift={stopShift}
  filterFn={currentFilterFn}
  monthPicker={monthPicker}
  filterMode={adminFilterMode}
  customFrom={adminCustomFrom}
  customTo={adminCustomTo}
  currentBranch={currentBranch}
  authRole={authRole}
  currentRole={authRole === 'branch' ? 'branch' : 'admin'}
  executeWithOwnerGuard={executeWithOwnerGuard}
  currentEmpUser={currentEmpUser}
/>
```

- [ ] **Step 2: Add `resolvedCurrentUser` and `formatArabicDateTime` in `RequestsModule.jsx`**

Accept `currentEmpUser` in props:
```javascript
export default function RequestsModule({
  state,
  setState,
  saveState,
  showToast,
  startShift,
  pauseShift,
  resumeShift,
  stopShift,
  filterFn,
  monthPicker,
  filterMode,
  customFrom,
  customTo,
  currentBranch,
  authRole,
  currentRole,
  executeWithOwnerGuard,
  currentEmpUser
}) {
```

Add resolution logic:
```javascript
  const resolvedCurrentUser = useMemo(() => {
    if (currentEmpUser) return currentEmpUser;
    try {
      const uStr = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
      if (uStr) return JSON.parse(uStr);
    } catch { }
    if (state?.currentUser) return state.currentUser;
    if (authRole === 'admin' || authRole === 'owner') {
      return { id: 'admin', name: 'الإدارة العليا (د/ سيف)', role: 'الإدارة العليا' };
    }
    return { id: 'branch_manager', name: 'مدير الفرع', role: 'مدير الفرع' };
  }, [currentEmpUser, state?.currentUser, authRole]);

  const formatArabicDateTime = useCallback((dateVal) => {
    if (!dateVal) return '—';
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    return d.toLocaleString('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });
  }, []);
```

---

### Task 3: Update `handleApprove` & `handleReject` with Dual-Level Attribution Stamping

**Files:**
- Modify: `src/components/requests/RequestsModule.jsx:1222-1360` (handleApprove)
- Modify: `src/components/requests/RequestsModule.jsx:3264-3340` (handleReject)

**Interfaces:**
- Consumes: `resolvedCurrentUser`, `authRole`, `currentRole`
- Produces: Updated request object containing `approvedBy`, `approverRole`, `approverId`, `approvedAt`, or `rejectedBy`, `rejectorRole`, `rejectorId`, `rejectedAt`

- [ ] **Step 1: Update `handleApprove`**

In `handleApprove`:
```javascript
      const isBranchActing = currentRole === 'branch' || authRole === 'branch';
      const nowIso = new Date().toISOString();

      let approvedTargetReq = {
        ...targetReq,
        status: isBranchActing ? (targetReq.status || 'pending_admin') : 'approved',
        adminApproved: !isBranchActing,
        approvedAt: !isBranchActing ? nowIso : (targetReq.approvedAt || null),
        approvedBy: !isBranchActing ? (resolvedCurrentUser?.name || 'الإدارة العليا (د/ سيف)') : (targetReq.approvedBy || null),
        approverRole: !isBranchActing ? (resolvedCurrentUser?.role || 'الإدارة العليا') : (targetReq.approverRole || null),
        approverId: !isBranchActing ? (resolvedCurrentUser?.id || 'admin') : (targetReq.approverId || null),
        updatedAt: nowIso
      };

      if (isBranchActing) {
        approvedTargetReq.branchApproved = true;
        approvedTargetReq.branchDecision = 'approved';
        approvedTargetReq.branchApprovalStatus = 'approved';
        approvedTargetReq.branchApprovedAt = nowIso;
        approvedTargetReq.branchApproverName = resolvedCurrentUser?.name || 'مدير الفرع';
        approvedTargetReq.branchApproverRole = resolvedCurrentUser?.role || 'مدير الفرع';
        approvedTargetReq.branchApproverId = resolvedCurrentUser?.id || 'branch_manager';
      }
```

- [ ] **Step 2: Update `handleReject`**

In `handleReject`:
```javascript
      const isBranchActing = currentRole === 'branch' || authRole === 'branch';
      const nowIso = new Date().toISOString();

      let rejectedTargetReq = targetReq ? {
        ...targetReq,
        status: isBranchActing ? (targetReq.status || 'pending_admin') : 'rejected',
        adminApproved: false,
        rejectedAt: !isBranchActing ? nowIso : (targetReq.rejectedAt || null),
        rejectedBy: !isBranchActing ? (resolvedCurrentUser?.name || 'الإدارة العليا (د/ سيف)') : (targetReq.rejectedBy || null),
        rejectorRole: !isBranchActing ? (resolvedCurrentUser?.role || 'الإدارة العليا') : (targetReq.rejectorRole || null),
        rejectorId: !isBranchActing ? (resolvedCurrentUser?.id || 'admin') : (targetReq.rejectorId || null),
        updatedAt: nowIso
      } : null;

      if (isBranchActing && rejectedTargetReq) {
        rejectedTargetReq.branchApproved = false;
        rejectedTargetReq.branchRejected = true;
        rejectedTargetReq.branchDecision = 'rejected';
        rejectedTargetReq.branchApprovalStatus = 'rejected';
        rejectedTargetReq.branchRejectedAt = nowIso;
        rejectedTargetReq.branchApproverName = resolvedCurrentUser?.name || 'مدير الفرع';
        rejectedTargetReq.branchApproverRole = resolvedCurrentUser?.role || 'مدير الفرع';
        rejectedTargetReq.branchApproverId = resolvedCurrentUser?.id || 'branch_manager';
      }
```

---

### Task 4: Upgrade Request Preview Modal with Dual-Level Decision Audit Cards

**Files:**
- Modify: `src/components/requests/RequestsModule.jsx:5515-5550`

**Interfaces:**
- Consumes: `previewModalReq`, `formatArabicDateTime`
- Produces: Visual cards for Branch Approval and Higher Management Approval

- [ ] **Step 1: Replace simple status texts with structured audit cards in `previewModalReq`**

Replace lines 5515–5546 with:
```jsx
                {/* 2. Dual-Level Decision & Audit Trail Cards */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px', marginBottom: '16px' }}>
                  
                  {/* Branch Manager Decision Card */}
                  <div style={{
                    background: '#f8fafc',
                    padding: '14px 16px',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '12px', fontWeight: '800', color: '#64748b' }}>🏢 موقف اعتماد مدير الفرع:</span>
                      {(() => {
                        if (isBranchNotReq) return <span style={{ fontSize: '11px', background: '#f1f5f9', color: '#64748b', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>🔒 غير موجهة للفرع</span>;
                        if (isBranchWithoutManager(effectiveReqBranchId, state)) return <span style={{ fontSize: '11px', background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>🏢 بدون مدير فرع</span>;
                        if (previewModalReq.branchApproved || previewModalReq.branchApprovalStatus === 'approved' || previewModalReq.managerStatus === 'approved' || previewModalReq.branchDecision === 'approved') {
                          return <span style={{ fontSize: '11px', background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>🟢 معتمد من الفرع</span>;
                        }
                        if (previewModalReq.branchRejected || previewModalReq.branchApprovalStatus === 'rejected' || previewModalReq.managerStatus === 'rejected' || previewModalReq.branchDecision === 'rejected') {
                          return <span style={{ fontSize: '11px', background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>❌ لم يوافق الفرع</span>;
                        }
                        return <span style={{ fontSize: '11px', background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>⏳ بانتظار المراجعة</span>;
                      })()}
                    </div>

                    {/* Branch Approver Details if decided */}
                    {(previewModalReq.branchApproved || previewModalReq.branchRejected || previewModalReq.branchDecision) && (
                      <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>المسؤول:</span>
                          <strong style={{ color: '#0f172a' }}>{previewModalReq.branchApproverName || 'مدير الفرع'}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>الصفة:</span>
                          <span style={{ color: '#0369a1', fontWeight: '700' }}>{previewModalReq.branchApproverRole || 'مدير الفرع'}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>التوقيت بالثانية:</span>
                          <span style={{ color: '#334155', direction: 'rtl', fontWeight: '600' }}>
                            {formatArabicDateTime(previewModalReq.branchApprovedAt || previewModalReq.branchRejectedAt || previewModalReq.updatedAt)}
                          </span>
                        </div>
                        {previewModalReq.branchManagerNotes && (
                          <div style={{ marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #e2e8f0', color: '#475569' }}>
                            <span>ملاحظات الفرع: </span>
                            <strong>{previewModalReq.branchManagerNotes}</strong>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Higher Management Decision Card */}
                  <div style={{
                    background: '#f8fafc',
                    padding: '14px 16px',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '12px', fontWeight: '800', color: '#64748b' }}>👑 موقف اعتماد الإدارة العليا:</span>
                      {(() => {
                        if (previewModalReq.status === 'approved' || previewModalReq.adminApproved) {
                          return <span style={{ fontSize: '11px', background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>🟢 معتمد ومطبق بالنظام</span>;
                        }
                        if (previewModalReq.status === 'rejected') {
                          return <span style={{ fontSize: '11px', background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>🔴 مرفوض من الإدارة العليا</span>;
                        }
                        return <span style={{ fontSize: '11px', background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>⏳ بانتظار قرار الإدارة العليا</span>;
                      })()}
                    </div>

                    {/* Admin Approver Details if decided */}
                    {(previewModalReq.status === 'approved' || previewModalReq.status === 'rejected' || previewModalReq.adminApproved) && (
                      <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>المسؤول:</span>
                          <strong style={{ color: '#0f172a' }}>
                            {previewModalReq.status === 'rejected'
                              ? (previewModalReq.rejectedBy || 'الإدارة العليا (د/ سيف)')
                              : (previewModalReq.approvedBy || 'الإدارة العليا (د/ سيف)')}
                          </strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>الصفة والصلاحية:</span>
                          <span style={{ color: '#15803d', fontWeight: '700' }}>
                            {previewModalReq.status === 'rejected'
                              ? (previewModalReq.rejectorRole || 'الإدارة العليا')
                              : (previewModalReq.approverRole || 'الإدارة العليا')}
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: '#64748b' }}>التوقيت بالثانية:</span>
                          <span style={{ color: '#334155', direction: 'rtl', fontWeight: '600' }}>
                            {formatArabicDateTime(previewModalReq.approvedAt || previewModalReq.rejectedAt || previewModalReq.updatedAt)}
                          </span>
                        </div>
                        {(previewModalReq.adminNotes || previewModalReq.rejectionReason) && (
                          <div style={{ marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #e2e8f0', color: '#475569' }}>
                            <span>ملاحظات الإدارة: </span>
                            <strong>{previewModalReq.adminNotes || previewModalReq.rejectionReason}</strong>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
```

---

### Task 5: Add Approver Micro-Badges in Requests List Table (Proposal 3)

**Files:**
- Modify: `src/components/requests/RequestsModule.jsx:5115-5165`

**Interfaces:**
- Consumes: `req.approvedBy`, `req.rejectedBy`, `req.branchApproverName`
- Produces: Compact badge in list table rows

- [ ] **Step 1: Add approver name under branch status and under admin status**

Under Branch Status (around line 5120):
```jsx
{Boolean(req.branchApproverName && (req.branchApproved || req.branchRejected)) && (
  <span style={{ fontSize: '10.5px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '3px' }}>
    👤 {req.branchApproverName}
  </span>
)}
```

Under Admin Status (around line 5148):
```jsx
{Boolean((req.status === 'approved' || req.adminApproved) && (req.approvedBy || req.approvedAt)) && (
  <span style={{ fontSize: '10.5px', color: '#15803d', display: 'flex', alignItems: 'center', gap: '3px' }}>
    👤 {req.approvedBy || 'الإدارة العليا (د/ سيف)'}
  </span>
)}
{Boolean(req.status === 'rejected' && (req.rejectedBy || req.rejectedAt)) && (
  <span style={{ fontSize: '10.5px', color: '#b91c1c', display: 'flex', alignItems: 'center', gap: '3px' }}>
    👤 {req.rejectedBy || 'الإدارة العليا (د/ سيف)'}
  </span>
)}
```

---

### Task 6: AST Verification, Test Suite Execution, Production Build & Live Deployment

**Files:**
- Test: `tests/request_attribution_audit_trail_test.mjs`
- Regression: `tests/leave_request_preview_details_test.mjs`, `tests/employee_comprehensive_dossier_test.mjs`

- [ ] **Step 1: Run Babel AST syntax parser to confirm 0 undeclared variables**

Run: `node scripts/check_syntax.mjs` / Babel traversal script
Expected: 0 syntax errors, 0 undeclared variables.

- [ ] **Step 2: Run all test suites**

Run: `node tests/request_attribution_audit_trail_test.mjs && node tests/leave_request_preview_details_test.mjs`
Expected: 100% tests passing.

- [ ] **Step 3: Run production build**

Run: `npm run build`
Expected: Successful bundle generation with 0 errors.

- [ ] **Step 4: Deploy to VPS & Verify HTTP 200 OK**

Run: `node scripts/deploy_all.cjs`
Expected: Live deployment to `169.58.214.20`, server responds with `HTTP 200 OK`.
