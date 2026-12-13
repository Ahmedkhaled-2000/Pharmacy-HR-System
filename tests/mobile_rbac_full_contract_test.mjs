import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as rbac from '../server/mobile-rbac-core.js';
import { evaluateServerApprovalPolicy, enforceDecisionRBAC } from '../server/request-rbac-guard.js';

const rootDir = process.cwd();
const backendSource = fs.readFileSync(path.join(rootDir, 'server', 'hr-backend.js'), 'utf8');
const settingsModuleSource = fs.readFileSync(
  path.join(rootDir, 'src', 'components', 'settings', 'SettingsModule.jsx'),
  'utf8'
);
const androidPermSource = fs.readFileSync(
  path.join(rootDir, 'src', 'components', 'settings', 'AndroidPermissionsManager.jsx'),
  'utf8'
);

test('1. SettingsModule removes bottom MobileAppPermissionsPanel duplicate and unifies to AndroidPermissionsManager', () => {
  assert.equal(
    settingsModuleSource.includes('<MobileAppPermissionsPanel'),
    false,
    'Duplicate bottom MobileAppPermissionsPanel must be removed from SettingsModule.jsx'
  );
  assert.ok(
    settingsModuleSource.includes('<AndroidAppDownloadCard') &&
      settingsModuleSource.includes('<AndroidPermissionsManager'),
    'SettingsModule.jsx must use AndroidAppDownloadCard & unified AndroidPermissionsManager'
  );
});

test('2. AndroidPermissionsManager covers all 25 canonical screens and exposes unified keys', () => {
  const matches = androidPermSource.match(/category:\s*'(attendance|finance|requests|governance)'/g) || [];
  assert.equal(matches.length, 25, 'Expected 25 unified screens across the 4 category cards');
  for (const requiredKey of [
    'canViewDashboard',
    'canStartEnd',
    'canEnrollBiometric',
    'canExportExcel',
    'canAccessRequestsHub',
    'canViewPenalties',
    'canSubmitComplaint',
    'canEditPersonalProfile',
    'canViewSettings'
  ]) {
    assert.ok(androidPermSource.includes(requiredKey), `AndroidPermissionsManager must manage ${requiredKey}`);
  }
});

test('3. Server normalizeMobilePermMap retains dashboard, requests, penalties, and settings without silent drop', () => {
  const normalized = rbac.normalizeMobilePermMap({
    dashboard: false,
    requests: false,
    penalties: false,
    settings: false,
    salary: false,
    branches: false,
  });

  assert.equal(normalized.canViewDashboard, false);
  assert.equal(normalized.canAccessRequestsHub, false);
  assert.equal(normalized.canViewPenalties, false);
  assert.equal(normalized.canViewSettings, false);
  assert.equal(normalized.canViewSalary, false);
  assert.equal(normalized.canViewBranchAddresses, false);
  assert.equal(normalized.canViewAddresses, false);
});

test('4. Server resolveAuthoritativeEmployeePermissions respects Stealth/Hidden mode, SuperAdmin bypass, and Employee Override priority', () => {
  const settings = {
    orgSettings: {
      mobileAppPermissions: {
        displayMode: 'stealth',
        global: {
          canViewDashboard: false,
          canAccessRequestsHub: false,
          canViewPenalties: false,
          canViewSalary: false,
        },
        branches: {
          br_a: {
            canViewSalary: true,
          }
        },
        employees: {
          '00': {
            canViewPenalties: false,
          },
          '205': {
            canViewSalary: false,
            canViewPenalties: true,
          }
        }
      }
    }
  };

  const emp205 = { id: 'e205', code: '205', branchId: 'br_a' };
  const res205 = rbac.resolveAuthoritativeEmployeePermissions(emp205, settings);
  assert.equal(res205.displayMode, 'stealth');
  assert.equal(res205.permissions.canViewDashboard, false);
  assert.equal(res205.permissions.canAccessRequestsHub, false);
  assert.equal(res205.permissions.canViewSalary, false);
  assert.equal(res205.permissions.canViewPenalties, true);

  const owner = { id: 'owner_1', code: '00', isOwner: true, branchId: 'br_a' };
  const resOwner = rbac.resolveAuthoritativeEmployeePermissions(owner, settings);
  assert.equal(resOwner.permissions.canViewDashboard, true);
  assert.equal(resOwner.permissions.canViewSalary, true);
  assert.equal(resOwner.permissions.canViewPenalties, false);
});

test('5. Server resolves per-permission screenBlockModes independently across Global/Branch/Employee', () => {
  const settings = {
    orgSettings: {
      mobileAppPermissions: {
        displayMode: 'stealth',
        global: { canAccessKiosk: false, canViewSalary: false, canViewPenalties: false },
        globalBlockModes: { canAccessKiosk: 'locked', canViewPenalties: 'stealth' },
        branchesBlockModes: { br_a: { canViewSalary: 'locked' } },
        employeesBlockModes: { '205': { canViewPenalties: 'locked' } }
      }
    }
  };

  const emp205 = { id: 'e205', code: '205', branchId: 'br_a' };
  const res = rbac.resolveAuthoritativeEmployeePermissions(emp205, settings);
  assert.equal(res.screenBlockModes.canAccessKiosk, 'locked');
  assert.equal(res.screenBlockModes.canViewSalary, 'locked');
  assert.equal(res.screenBlockModes.canViewPenalties, 'locked');

  const empOther = { id: 'e300', code: '300', branchId: 'br_b' };
  const resOther = rbac.resolveAuthoritativeEmployeePermissions(empOther, settings);
  assert.equal(resOther.screenBlockModes.canAccessKiosk, 'locked');
  assert.equal(resOther.screenBlockModes.canViewPenalties, 'stealth');
  assert.equal(resOther.screenBlockModes.canViewSalary, 'stealth');
});

test('6. Timed Employee Grants (minutes/hours/days/date_range/permanent), auto-expiry pruning & manual revoke', () => {
  const nowMs = Date.UTC(2026, 11, 7, 12, 0, 0);
  const settings = {
    orgSettings: {
      mobileAppPermissions: {
        displayMode: 'locked',
        global: { canAccessKiosk: false, canViewSalary: false }
      }
    }
  };

  // Grant 45 minutes to employee 205 ONLY
  const grantRes = rbac.applyTimedPermissionGrantToSettings({
    settings,
    decidedRequest: { id: 'req_u1', type: 'mobile_permission_unlock', employeeId: 'e205', employeeCode: '205', employeeName: 'Test Emp', permissionKey: 'canAccessKiosk' },
    grantSpec: { durationMode: 'minutes', durationValue: 45 },
    actorName: 'د/ سيف',
    nowIso: new Date(nowMs).toISOString()
  });
  assert.equal(grantRes.applied, true);
  assert.equal(grantRes.grant.permKey, 'canAccessKiosk');

  // Within 45 minutes -> unlocked for 205, still locked for 206
  const activeRes = rbac.resolveAuthoritativeEmployeePermissions({ id: 'e205', code: '205' }, settings, null, nowMs + 10 * 60 * 1000);
  assert.equal(activeRes.permissions.canAccessKiosk, true);
  assert.equal(activeRes.activeTimedGrants.length, 1);

  const otherEmpRes = rbac.resolveAuthoritativeEmployeePermissions({ id: 'e206', code: '206' }, settings, null, nowMs + 10 * 60 * 1000);
  assert.equal(otherEmpRes.permissions.canAccessKiosk, false);

  // After 46 minutes -> automatically reverted to false!
  const expiredRes = rbac.resolveAuthoritativeEmployeePermissions({ id: 'e205', code: '205' }, settings, null, nowMs + 46 * 60 * 1000);
  assert.equal(expiredRes.permissions.canAccessKiosk, false);
  assert.equal(expiredRes.activeTimedGrants.length, 0);

  // Date range & permanent test + manual revoke
  rbac.applyTimedPermissionGrantToSettings({
    settings,
    decidedRequest: { id: 'req_u2', type: 'mobile_permission_unlock', employeeId: 'e205', employeeCode: '205', permissionKey: 'canViewSalary' },
    grantSpec: { durationMode: 'permanent', permanent: true },
    nowIso: new Date(nowMs).toISOString()
  });
  const permGrantRes = rbac.resolveAuthoritativeEmployeePermissions({ id: 'e205', code: '205' }, settings, null, nowMs + 365 * 86400 * 1000);
  assert.equal(permGrantRes.permissions.canViewSalary, true);

  const revokeOut = rbac.revokeTimedPermissionGrantFromSettings({ settings, empIdentifier: '205', permKey: 'canViewSalary' });
  assert.equal(revokeOut.revoked, true);
  const afterRevoke = rbac.resolveAuthoritativeEmployeePermissions({ id: 'e205', code: '205' }, settings, null, nowMs);
  assert.equal(afterRevoke.permissions.canViewSalary, false);
});

test('7. mobile_permission_unlock request RBAC blocks branch managers (403) and allows admin/owner', () => {
  const reqObj = { id: 'req_unlock_1', type: 'mobile_permission_unlock', employeeId: 'e205', permissionKey: 'canAccessKiosk' };
  const policy = evaluateServerApprovalPolicy(reqObj, {});
  assert.equal(policy.normType, 'mobile_permission_unlock');
  assert.equal(policy.requiresAdmin, true);
  assert.equal(policy.requiresBranch, false);

  const branchDeny = enforceDecisionRBAC({
    verifiedActor: { verifiedRole: 'branch', isVerifiedBranchManager: true, isVerifiedAdminOrOwner: false },
    decision: 'approve',
    existingRequest: reqObj
  });
  assert.equal(branchDeny.allowed, false);
  assert.equal(branchDeny.statusCode, 403);

  const adminAllow = enforceDecisionRBAC({
    verifiedActor: { verifiedRole: 'admin', isVerifiedBranchManager: false, isVerifiedAdminOrOwner: true },
    decision: 'approve',
    existingRequest: reqObj
  });
  assert.equal(adminAllow.allowed, true);
});

test('8. Dashboard snapshot branches retain phones, whatsappPhone, and address fields', () => {
  assert.ok(backendSource.includes('phones: Array.isArray(b.phones) ? b.phones : []'));
  assert.ok(backendSource.includes("whatsappPhone: b.whatsappPhone || b.whatsapp_phone || ''"));
  assert.ok(backendSource.includes("address: b.address || ''"));
});
