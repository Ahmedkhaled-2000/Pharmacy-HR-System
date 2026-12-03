import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveVerifiedActorContext,
  evaluateServerApprovalPolicy,
  enforceDecisionRBAC,
  sanitizeIncomingRequestForActor
} from '../server/request-rbac-guard.js';
import { isPrivilegedExceptionalIssuer, validateIncomingPermissionSubmission } from '../server/permission-policy-guard.js';
import { serverIsDualApprovalRequest, explainServerRequestRouting } from '../server/request-whatsapp-notifier.js';
import { isDualApprovalRequest, doesRequestRequireAdminApproval } from '../src/utils/jobsHelper.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';

const mockSettings = {
  branches: [
    {
      id: 'branch_1789142992139',
      name: 'منار الكومي-الحضرة الجديدة',
      branchCode: 'BR-102',
      managerId: 'emp_1789231088793',
      managerName: 'ادهم سمير محمد أبراهيم',
      password: 'branch_secret_102'
    }
  ],
  employees: [
    {
      id: 'emp_1789231088793',
      code: '104',
      name: 'ادهم سمير محمد أبراهيم',
      branchId: 'branch_1789142992139',
      isBranchManager: true,
      managedBranches: ['branch_1789142992139'],
      workspacePermissions: ['branch_manager', 'portal']
    },
    {
      id: 'emp_1789231275270',
      code: '105',
      name: 'محمد احمد محمد حسين',
      branchId: 'branch_1789142992139'
    }
  ],
  approvalRules: [
    { id: 'rule_permission', requestType: 'permission', reqBranch: true, reqAdmin: true },
    { id: 'rule_roster_edit', requestType: 'roster_edit', reqBranch: true, reqAdmin: true },
    { id: 'rule_leave', requestType: 'leave', reqBranch: true, reqAdmin: true },
    { id: 'rule_bonus', requestType: 'bonus', reqBranch: false, reqAdmin: true }
  ]
};

describe('RBAC Request Guard, Dual Approval Rules & Exceptional Permission WhatsApp Routing', () => {
  it('1. Switched Branch Manager with employee JWT + X-App-Role=branch is recognized and allowed to submit perm_exc_* (fixes 403 missed WA)', () => {
    const actor = resolveVerifiedActorContext({
      headers: {
        'x-app-role': 'branch',
        'x-app-branch-id': 'branch_1789142992139',
        'x-app-password': ''
      },
      authUser: { role: 'employee', empId: 'emp_1789231088793', code: '104' },
      body: { role: 'branch' },
      settings: mockSettings,
      isInternalIp: false
    });

    assert.equal(actor.verifiedRole, 'branch');
    assert.equal(actor.isVerifiedBranchManager, true);
    assert.equal(actor.isVerifiedAdminOrOwner, false);
    assert.equal(actor.authSource, 'jwt_emp_branch_manager');

    const privileged = isPrivilegedExceptionalIssuer({
      authUser: { role: 'employee', empId: 'emp_1789231088793', code: '104' },
      headers: { 'x-app-role': 'branch', 'x-app-branch-id': 'branch_1789142992139' },
      bodyReq: { isExceptional: true },
      settings: mockSettings,
      isInternalIp: false
    });
    assert.equal(privileged, true);

    const permExcValidation = validateIncomingPermissionSubmission({
      newReq: {
        id: 'perm_exc_1796133876545_nyj1s',
        type: 'permission',
        employeeId: 'emp_1789231275270',
        branchId: 'branch_1789142992139',
        date: '2026-12-01',
        hours: 2,
        isExceptional: true,
        submittedByBranchManager: true,
        targetApproval: 'admin_only',
        status: 'pending_admin'
      },
      settings: mockSettings,
      issuerContext: {
        authUser: { role: 'employee', empId: 'emp_1789231088793', code: '104' },
        headers: { 'x-app-role': 'branch', 'x-app-branch-id': 'branch_1789142992139' },
        isInternalIp: false
      }
    });
    assert.equal(permExcValidation.allowed, true);
  });

  it('2. Blocks Branch Manager from self-approving perm_exc_* / submittedByBranchManager even when client spoofs role="admin"', () => {
    const spoofedActor = resolveVerifiedActorContext({
      headers: { 'x-app-role': 'branch', 'x-app-branch-id': 'branch_1789142992139', 'x-app-password': 'branch_secret_102' },
      authUser: { role: 'employee', empId: 'emp_1789231088793', code: '104' },
      body: { role: 'admin', newStatus: 'approved', adminApproved: true },
      settings: mockSettings,
      isInternalIp: false
    });

    assert.equal(spoofedActor.verifiedRole, 'branch');
    assert.equal(spoofedActor.isVerifiedAdminOrOwner, false);

    const rbacRes = enforceDecisionRBAC({
      verifiedActor: spoofedActor,
      decision: 'approve',
      existingRequest: {
        id: 'perm_exc_1796133876545_nyj1s',
        type: 'permission',
        employeeId: 'emp_1789231275270',
        branchId: 'branch_1789142992139',
        isExceptional: true,
        submittedByBranchManager: true,
        targetApproval: 'admin_only',
        status: 'pending_admin',
        adminApproved: false
      },
      explicitStatus: 'approved',
      settings: mockSettings
    });

    assert.equal(rbacRes.allowed, false);
    assert.equal(rbacRes.statusCode, 403);
  });

  it('3. Stage-1 Branch approval on normal Dual-Approval request forces pending_admin and NEVER jumps to approved', () => {
    const branchActor = resolveVerifiedActorContext({
      headers: { 'x-app-role': 'branch', 'x-app-branch-id': 'branch_1789142992139', 'x-app-password': 'branch_secret_102' },
      authUser: null,
      body: { role: 'admin', newStatus: 'approved' },
      settings: mockSettings,
      isInternalIp: false
    });

    for (const type of ['permission', 'leave', 'roster_edit']) {
      const res = enforceDecisionRBAC({
        verifiedActor: branchActor,
        decision: 'approve',
        existingRequest: {
          id: `req_${type}_1`,
          type,
          employeeId: 'emp_1789231275270',
          branchId: 'branch_1789142992139',
          status: 'pending',
          branchApproved: false,
          adminApproved: false
        },
        explicitStatus: 'approved',
        settings: mockSettings
      });

      assert.equal(res.allowed, true);
      assert.equal(res.forceRole, 'branch');
      assert.equal(res.forcePendingAdmin, true, `${type} must stay pending_admin after stage-1 branch approval`);
    }
  });

  it('4. sanitizeIncomingRequestForActor strips forged adminApproved=true on slice/submit from non-admin actors', () => {
    const branchActor = {
      verifiedRole: 'branch',
      isVerifiedAdminOrOwner: false,
      isVerifiedBranchManager: true
    };

    const sanitizedSubmit = sanitizeIncomingRequestForActor({
      incomingReq: {
        id: 'perm_exc_999',
        type: 'permission',
        status: 'approved',
        adminApproved: true,
        approvedBy: 'مدير الفرع',
        approvedAt: '2026-12-01T14:04:53.026Z',
        branchApproved: true,
        submittedByBranchManager: true
      },
      existingReq: null,
      verifiedActor: branchActor,
      settings: mockSettings
    });

    assert.equal(sanitizedSubmit.adminApproved, false);
    assert.equal(sanitizedSubmit.status, 'pending_admin');
    assert.equal(sanitizedSubmit.approvedBy, null);
    assert.equal(sanitizedSubmit.approvedAt, null);

    const existingApproved = {
      id: 'req_existing_1',
      type: 'leave',
      status: 'approved',
      adminApproved: true,
      approvedAt: '2026-12-01T10:00:00.000Z',
      approvedBy: 'د/ سيف',
      isCancelled: false,
      waived: false
    };
    const tamperedSlice = sanitizeIncomingRequestForActor({
      incomingReq: { ...existingApproved, status: 'cancelled', adminApproved: false, isCancelled: true },
      existingReq: existingApproved,
      verifiedActor: branchActor,
      settings: mockSettings
    });

    assert.equal(tamperedSlice.status, 'approved');
    assert.equal(tamperedSlice.adminApproved, true);
    assert.equal(tamperedSlice.isCancelled, false);
  });

  it('5. Dynamic approvalRules govern both server WhatsApp routing and frontend doesRequestRequireAdminApproval', () => {
    assert.equal(evaluateServerApprovalPolicy({ type: 'roster_edit' }, mockSettings).requiresAdmin, true);
    assert.equal(doesRequestRequireAdminApproval({ type: 'roster_edit' }, mockSettings), true);
    assert.equal(isDualApprovalRequest({ type: 'roster_edit' }, mockSettings), true);
    assert.equal(serverIsDualApprovalRequest({ id: 'r1', type: 'roster_edit' }, mockSettings), true);

    const branchOnlyRosterSettings = {
      ...mockSettings,
      approvalRules: [
        { id: 'rule_roster_edit', requestType: 'roster_edit', reqBranch: true, reqAdmin: false }
      ]
    };
    assert.equal(evaluateServerApprovalPolicy({ type: 'roster_edit' }, branchOnlyRosterSettings).requiresAdmin, false);
    assert.equal(doesRequestRequireAdminApproval({ type: 'roster_edit' }, branchOnlyRosterSettings), false);
    assert.equal(serverIsDualApprovalRequest({ id: 'r2', type: 'roster_edit' }, branchOnlyRosterSettings), false);

    // Branch manager forwarding perm_exc_* goes directly to admin only (not branch loop)
    const routing = explainServerRequestRouting({
      id: 'perm_exc_1796133876545_nyj1s',
      type: 'permission',
      employeeId: 'emp_1789231275270',
      branchId: 'branch_1789142992139',
      submittedByBranchManager: true,
      targetApproval: 'admin_only',
      isExceptional: true
    }, mockSettings);
    assert.equal(routing.isDirectToAdmin, true);
    assert.equal(routing.mode, 'admin_only');
  });

  it('6. smartMergeStates lets server higher-revision pending_admin override poisoned local branch self-approval cache', () => {
    const localCached = {
      requests: [{
        id: 'perm_exc_1796133876545_nyj1s',
        type: 'permission',
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        submittedByBranchManager: true,
        targetApproval: 'admin_only',
        isExceptional: true,
        approvedBy: 'مدير الفرع',
        approvedAt: '2026-12-01T14:04:53.026Z',
        decisionRevision: 1,
        updatedAt: '2026-12-01T14:05:22.159Z'
      }]
    };
    const remoteServer = {
      requests: [{
        id: 'perm_exc_1796133876545_nyj1s',
        type: 'permission',
        status: 'pending_admin',
        adminApproved: false,
        branchApproved: true,
        submittedByBranchManager: true,
        targetApproval: 'admin_only',
        isExceptional: true,
        approvedBy: null,
        approvedAt: null,
        decisionRevision: 2,
        decisionUpdatedAt: '2026-12-01T15:17:24.213Z',
        updatedAt: '2026-12-01T15:17:24.213Z'
      }]
    };

    const merged = smartMergeStates(localCached, remoteServer);
    const req = merged.requests.find(r => r && r.id === 'perm_exc_1796133876545_nyj1s');
    assert.equal(req.status, 'pending_admin');
    assert.equal(req.adminApproved, false);
    assert.equal(req.approvedBy, null);
    assert.equal(req.approvedAt, null);
    assert.equal(req.decisionRevision, 2);
  });
});
