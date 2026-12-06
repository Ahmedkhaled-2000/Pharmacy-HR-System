import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import {
  resolveEffectiveWagePolicyServer,
  calculateFixedSalaryRatesServer,
  evaluateShiftFixedHoursDeficit,
  suppressFixedFullOvertimeInState,
  applyCheckoutFixedSalarySideEffects
} from '../server/fixed-salary-helpers.js';
import { resolveAdjustmentAmountServer } from '../server/adjustment-helpers.js';
import { enforceDecisionRBAC, resolveVerifiedActorContext } from '../server/request-rbac-guard.js';
import { applyServerRequestDecisionSideEffects } from '../server/request-decision-executor.js';
import { executeShiftMutationCore } from '../server/shifts-mutate-handler.js';
import { registerBiometricRoutes, clearPunchDebounce } from '../server/biometric-manager.js';
import { SERVER_TYPE_LABELS, normalizeServerRequestTypeKey } from '../server/request-whatsapp-templates.js';

const baseOrgSettings = {
  payrollStartDay: 21,
  payrollEndDay: 20,
  biometricWhatsAppAlerts: { enabled: false, antiBounceEnabled: false }
};

function makeLogic2Emp(overrides = {}) {
  return {
    id: 'emp_l2',
    code: '201',
    name: 'سارة علي',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 3600,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 1,
    fixedSalaryConfig: {
      monthlyBaseSalary: 3600,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHoursPerDay: 1,
      logicType: 'fixed_punch_day',
      requireMinHoursThreshold: true,
      thresholdMode: 'percentage',
      thresholdValue: 75,
      enableLatePenaltyPolicy: false
    },
    ...overrides
  };
}

function makeLogic1Emp(overrides = {}) {
  return {
    id: 'emp_l1',
    code: '101',
    name: 'أحمد منصور',
    branchId: 'br_main',
    wageMode: 'fixed_salary',
    salary: 1800,
    workHoursPerDay: 8,
    workDaysPerMonth: 26,
    breakHours: 1,
    fixedSalaryConfig: {
      monthlyBaseSalary: 1800,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHoursPerDay: 1,
      logicType: 'fixed_full',
      requireMinHoursThreshold: false,
      enableLatePenaltyPolicy: false
    },
    ...overrides
  };
}

describe('Task 4: Server-Side Fixed Salary Helpers, Deficit Workflow & Atomic Decide', () => {
  it('Test 1: Biometric/non-admin short shift (09:00..15:00 with 1h break = 5h < 6h required) creates req_fdh_${empId}_${date} admin_only pending and marks shift pending', () => {
    const emp = makeLogic2Emp();
    const shift = {
      id: 'shift_bio_1',
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.name,
      branchId: 'br_main',
      date: '2026-12-03',
      timeIn: '09:00',
      timeOut: '15:00',
      breakHours: 1,
      scheduledHours: 8,
      status: 'completed',
      source: 'biometric_device'
    };
    const state = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي', managerId: 'emp_mgr' }],
      shifts: [shift],
      requests: [
        {
          id: 'legacy_fdh_dup',
          type: 'fixed_day_hours_approval',
          employeeId: emp.id,
          date: '2026-12-03',
          status: 'pending'
        }
      ],
      notifications: []
    };

    const res = evaluateShiftFixedHoursDeficit({
      emp,
      shift,
      state,
      isAdminDirect: false,
      nowIso: '2026-12-03T15:05:00.000Z'
    });

    assert.equal(res.updatedShift.fixedHoursApprovalStatus, 'pending');
    assert.ok(res.createdOrUpdatedRequest, 'Should create fixed_day_hours_approval request');
    assert.equal(res.createdOrUpdatedRequest.id, 'req_fdh_emp_l2_2026-12-03');
    assert.equal(res.createdOrUpdatedRequest.type, 'fixed_day_hours_approval');
    assert.equal(res.createdOrUpdatedRequest.targetApproval, 'admin_only');
    assert.equal(res.createdOrUpdatedRequest.status, 'pending');
    assert.equal(res.createdOrUpdatedRequest.actualWorkedHours, 5);
    assert.equal(res.createdOrUpdatedRequest.requiredHours, 6);
    assert.ok(Array.isArray(res.supersededRequestIds) && res.supersededRequestIds.includes('legacy_fdh_dup'));
    assert.equal(normalizeServerRequestTypeKey('fixed_day_hours_approval'), 'fixed_day_hours_approval');
    assert.ok(SERVER_TYPE_LABELS.fixed_day_hours_approval);
  });

  it('Test 2: enforceDecisionRBAC blocks branch manager (403) from approving fixed_day_hours_approval and allows owner/admin', () => {
    const fdhReq = {
      id: 'req_fdh_emp_l2_2026-12-03',
      type: 'fixed_day_hours_approval',
      employeeId: 'emp_l2',
      branchId: 'br_main',
      date: '2026-12-03',
      status: 'pending'
    };
    const settings = {
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي', managerId: 'emp_mgr' }],
      employees: [{ id: 'emp_mgr', code: '99', name: 'مدير فرع', branchId: 'br_main', isBranchManager: true }],
      approvalRules: [
        { id: 'rule_fixed_day_hours_approval', requestType: 'fixed_day_hours_approval', reqBranch: true, reqAdmin: true }
      ]
    };

    const branchActor = resolveVerifiedActorContext({
      headers: { 'x-app-role': 'branch', 'x-app-branch-id': 'br_main' },
      authUser: { role: 'branch', branchId: 'br_main', empId: 'emp_mgr' },
      settings,
      isInternalIp: false
    });
    const branchRbac = enforceDecisionRBAC({
      verifiedActor: branchActor,
      decision: 'approve',
      existingRequest: fdhReq,
      settings
    });
    assert.equal(branchRbac.allowed, false);
    assert.equal(branchRbac.statusCode, 403);

    const adminActor = resolveVerifiedActorContext({
      authUser: { role: 'owner' },
      settings,
      isInternalIp: false
    });
    const adminRbac = enforceDecisionRBAC({
      verifiedActor: adminActor,
      decision: 'approve',
      existingRequest: fdhReq,
      settings
    });
    assert.equal(adminRbac.allowed, true);
    assert.equal(adminRbac.forceRole, 'owner');
  });

  it('Test 3: applyServerRequestDecisionSideEffects sets approved on approve and rejected + exact deficit reason on reject', async () => {
    const baseShift = {
      id: 'shift_bio_3',
      employeeId: 'emp_l2',
      employeeCode: '201',
      date: '2026-12-03',
      timeIn: '09:00',
      timeOut: '15:00',
      breakHours: 1,
      fixedHoursApprovalStatus: 'pending'
    };
    const baseReq = {
      id: 'req_fdh_emp_l2_2026-12-03',
      type: 'fixed_day_hours_approval',
      targetApproval: 'admin_only',
      employeeId: 'emp_l2',
      employeeCode: '201',
      date: '2026-12-03',
      shiftId: 'shift_bio_3',
      status: 'pending'
    };

    // Approve
    const approveSettings = {
      employees: [makeLogic2Emp()],
      shifts: [{ ...baseShift }],
      requests: [{ ...baseReq, status: 'approved', adminApproved: true }]
    };
    const approveOut = await applyServerRequestDecisionSideEffects({
      settings: approveSettings,
      decidedRequest: approveSettings.requests[0],
      decision: 'approve',
      actorName: 'المالك',
      actorRole: 'owner',
      nowIso: '2026-12-03T18:00:00.000Z'
    });
    assert.equal(approveSettings.shifts[0].fixedHoursApprovalStatus, 'approved');
    assert.equal(approveSettings.shifts[0].fixedHoursDeficitReason, null);
    assert.ok(approveOut.touchedSlices.includes('shifts'));

    // Reject
    const rejectSettings = {
      employees: [makeLogic2Emp()],
      shifts: [{ ...baseShift }],
      requests: [{ ...baseReq, status: 'rejected', adminApproved: false, rejected: true }]
    };
    const rejectOut = await applyServerRequestDecisionSideEffects({
      settings: rejectSettings,
      decidedRequest: rejectSettings.requests[0],
      decision: 'reject',
      actorName: 'المالك',
      actorRole: 'owner',
      nowIso: '2026-12-03T18:05:00.000Z'
    });
    assert.equal(rejectSettings.shifts[0].fixedHoursApprovalStatus, 'rejected');
    assert.equal(rejectSettings.shifts[0].fixedHoursDeficitReason, 'لم يتم قضاء عدد الساعات المعتمدة لك');
    assert.ok(rejectOut.touchedSlices.includes('shifts'));
  });

  it('Test 4: Second split shift / edit bringing day actualWorkedHours >= 6h clears pending/rejected deficit and cancels pending req_fdh_*', async () => {
    const emp = makeLogic2Emp();
    const firstShift = {
      id: 'shift_split_1',
      employeeId: emp.id,
      employeeCode: emp.code,
      branchId: 'br_main',
      date: '2026-12-04',
      timeIn: '09:00',
      timeOut: '13:00',
      breakHours: 1,
      actualWorkedHours: 3,
      fixedHoursApprovalStatus: 'rejected',
      fixedHoursDeficitReason: 'لم يتم قضاء عدد الساعات المعتمدة لك',
      decisionRevision: 1
    };
    const secondShift = {
      id: 'shift_split_2',
      employeeId: emp.id,
      employeeCode: emp.code,
      branchId: 'br_main',
      date: '2026-12-04',
      timeIn: '17:00',
      timeOut: '21:00',
      breakHours: 0,
      actualWorkedHours: 4,
      isSplitShift: true
    };
    const openFdhReq = {
      id: 'req_fdh_emp_l2_2026-12-04',
      type: 'fixed_day_hours_approval',
      targetApproval: 'admin_only',
      employeeId: emp.id,
      date: '2026-12-04',
      shiftId: 'shift_split_1',
      status: 'pending',
      decisionRevision: 1
    };

    const existingState = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      shifts: [firstShift],
      requests: [openFdhReq],
      permissions: [],
      lateIncidents: [],
      _deletedIds: []
    };

    const mutOut = await executeShiftMutationCore({
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: emp.id,
        employeeCode: emp.code,
        shiftPatch: secondShift
      },
      storageKey: 'test_key',
      isInternalIp: true,
      db: null,
      withSettingsWriteLock: async (_k, fn) => fn(),
      getSettingsFromStorage: async () => existingState,
      saveTargetedSlicesToStorage: async () => ({ version: 2, updated_at: '2026-12-04T21:05:00.000Z' }),
      invalidatePayrollSnapshotCache: async () => {},
      resolveVerifiedActorContext: () => ({ verifiedRole: 'owner', isVerifiedAdminOrOwner: true, actorName: 'المالك' })
    });

    assert.equal(mutOut.success, true);
    const savedSecond = existingState.shifts.find((s) => s.id === 'shift_split_2');
    const savedFirst = existingState.shifts.find((s) => s.id === 'shift_split_1');
    const savedReq = existingState.requests.find((r) => r.id === 'req_fdh_emp_l2_2026-12-04');
    assert.equal(savedSecond.fixedHoursApprovalStatus, 'none');
    assert.equal(savedSecond.fixedHoursDeficitReason, null);
    assert.equal(savedFirst.fixedHoursApprovalStatus, 'none');
    assert.equal(savedFirst.fixedHoursDeficitReason, null);
    assert.equal(savedReq.status, 'cancelled');
    assert.equal(savedReq.isCancelled, true);
  });

  it('Test 5: Direct Owner/Admin UPSERT_SHIFT and manual_punch admin approval bypass generating fixed_day_hours_approval (status = approved)', async () => {
    const emp = makeLogic2Emp();

    // 5A: Direct Owner UPSERT_SHIFT with short hours (5h < 6h)
    const upsertState = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      shifts: [],
      requests: [],
      permissions: [],
      lateIncidents: [],
      _deletedIds: []
    };

    const upsertOut = await executeShiftMutationCore({
      body: {
        action: 'UPSERT_SHIFT',
        employeeId: emp.id,
        employeeCode: emp.code,
        shiftPatch: {
          id: 'shift_admin_direct_1',
          employeeId: emp.id,
          employeeCode: emp.code,
          branchId: 'br_main',
          date: '2026-12-05',
          timeIn: '09:00',
          timeOut: '15:00',
          breakHours: 1,
          scheduledHours: 8,
          isManual: true,
          adminApproved: true,
          status: 'completed'
        }
      },
      storageKey: 'test_key',
      isInternalIp: true,
      db: null,
      withSettingsWriteLock: async (_k, fn) => fn(),
      getSettingsFromStorage: async () => upsertState,
      saveTargetedSlicesToStorage: async () => ({ version: 3, updated_at: '2026-12-05T15:05:00.000Z' }),
      invalidatePayrollSnapshotCache: async () => {},
      resolveVerifiedActorContext: () => ({ verifiedRole: 'owner', isVerifiedAdminOrOwner: true, actorName: 'المالك' })
    });

    assert.equal(upsertOut.success, true);
    assert.equal(upsertState.shifts[0].fixedHoursApprovalStatus, 'approved');
    assert.equal(upsertState.requests.filter((r) => r.type === 'fixed_day_hours_approval').length, 0);

    // 5B: manual_punch admin approval with short hours (5h < 6h)
    const manualSettings = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      shifts: [],
      requests: [],
      lateIncidents: [],
      adjustments: []
    };
    const manualReq = {
      id: 'req_mp_1',
      type: 'manual_punch',
      employeeId: emp.id,
      employeeCode: emp.code,
      branchId: 'br_main',
      date: '2026-12-06',
      timeIn: '09:00',
      timeOut: '15:00',
      breakHours: 1,
      status: 'approved',
      adminApproved: true
    };
    await applyServerRequestDecisionSideEffects({
      settings: manualSettings,
      decidedRequest: manualReq,
      decision: 'approve',
      actorName: 'المالك',
      actorRole: 'owner',
      nowIso: '2026-12-06T16:00:00.000Z'
    });
    assert.equal(manualSettings.shifts[0].fixedHoursApprovalStatus, 'approved');
    assert.equal(manualSettings.requests.filter((r) => r.type === 'fixed_day_hours_approval').length, 0);
  });

  it('Test 6: isCancel on an approved permission clears hasApprovedPermission/permissionApproved/latePenaltyWaived on shift, updates permissionRequests to cancelled, and restores waived lateIncidents', async () => {
    const emp = makeLogic2Emp({
      fixedSalaryConfig: {
        monthlyBaseSalary: 3600,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 1,
        logicType: 'fixed_actual_strict',
        enableLatePenaltyPolicy: true,
        graceMinutes: 15
      }
    });

    const permReq = {
      id: 'req_perm_1',
      type: 'permission',
      employeeId: emp.id,
      employeeCode: emp.code,
      date: '2026-12-07',
      hours: 2,
      compensationType: 'paid',
      status: 'cancelled',
      isCancelled: true,
      adminApproved: false
    };

    const settings = {
      employees: [emp],
      requests: [{ ...permReq }],
      permissionRequests: [
        {
          id: 'req_perm_1',
          type: 'permission',
          employeeId: emp.id,
          employeeCode: emp.code,
          date: '2026-12-07',
          hours: 2,
          status: 'approved',
          adminApproved: true
        }
      ],
      permissions: [
        {
          id: 'req_perm_1',
          type: 'permission',
          employeeId: emp.id,
          date: '2026-12-07',
          status: 'approved'
        }
      ],
      shifts: [
        {
          id: 'shift_perm_1',
          employeeId: emp.id,
          employeeCode: emp.code,
          date: '2026-12-07',
          timeIn: '10:30',
          timeOut: '17:00',
          hasApprovedPermission: true,
          permissionApproved: true,
          latePenaltyWaived: true,
          permissionId: 'req_perm_1',
          decisionRevision: 2
        }
      ],
      lateIncidents: [
        {
          id: 'inc_1',
          employeeId: emp.id,
          employeeCode: emp.code,
          date: '2026-12-07',
          lateMinutes: 90,
          originalDeductionMinutes: 90,
          originalPenaltyAmount: 50,
          deductionMinutes: 0,
          penaltyAmount: 0,
          status: 'cancelled',
          isCancelled: true,
          waived: true,
          latePenaltyWaived: true,
          waiverSource: 'permission_approved'
        }
      ]
    };

    const out = await applyServerRequestDecisionSideEffects({
      settings,
      decidedRequest: permReq,
      decision: 'cancel',
      actorName: 'المالك',
      actorRole: 'owner',
      nowIso: '2026-12-07T18:00:00.000Z'
    });

    assert.equal(settings.permissionRequests[0].status, 'cancelled');
    assert.equal(settings.permissionRequests[0].isCancelled, true);
    assert.equal(settings.shifts[0].hasApprovedPermission, false);
    assert.equal(settings.shifts[0].permissionApproved, false);
    assert.equal(settings.shifts[0].latePenaltyWaived, false);
    assert.equal(settings.lateIncidents[0].status, 'pending');
    assert.equal(settings.lateIncidents[0].isCancelled, false);
    assert.equal(settings.lateIncidents[0].latePenaltyWaived, false);
    assert.equal(settings.lateIncidents[0].deductionMinutes, 90);
    assert.ok(out.touchedSlices.includes('permissionRequests'));
    assert.ok(out.touchedSlices.includes('shifts'));
    assert.ok(out.touchedSlices.includes('lateIncidents'));
  });

  it('Test 7: resolveAdjustmentAmountServer computes days and hours bonuses/deductions using fixed_salary gross workHoursPerDay without <150 guessing or break subtraction', () => {
    const emp = makeLogic1Emp({
      salary: 1800,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 1,
      fixedSalaryConfig: {
        monthlyBaseSalary: 1800,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 1,
        logicType: 'fixed_full'
      }
    });

    const rates = calculateFixedSalaryRatesServer({
      monthlyBaseSalary: 1800,
      workDaysPerMonth: 26,
      workHoursPerDay: 8,
      breakHours: 1
    });
    assert.equal(rates.dailyRate, 69.23);
    assert.equal(rates.hourlyRate, 8.65);

    const dayBonus = resolveAdjustmentAmountServer({
      reqObj: { id: 'adj_1', type: 'bonus', unitType: 'days', unitValue: 2, date: '2026-12-05' },
      empObj: emp
    });
    assert.equal(dayBonus.amount, 138.46);

    const hourDeduction = resolveAdjustmentAmountServer({
      reqObj: { id: 'adj_2', type: 'penalty', unitType: 'hours', unitValue: 3, date: '2026-12-05' },
      empObj: emp
    });
    assert.equal(hourDeduction.amount, 25.95);

    const resolvedPolicy = resolveEffectiveWagePolicyServer(emp, null, '2026-12');
    assert.equal(resolvedPolicy.wageMode, 'fixed_salary');
    assert.equal(resolvedPolicy.monthlyBaseSalary, 1800);
  });

  it('Test 8: Logic 1 (fixed_full) suppresses overtime approval request generation in biometric ADMS check-out', async () => {
    const emp = makeLogic1Emp();
    clearPunchDebounce(emp.id);

    const app = express();
    app.use(express.text({ type: '*/*' }));

    let state = {
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي', managerId: 'emp_mgr' }],
      shifts: [
        {
          id: 'shift_l1_active',
          employeeId: emp.id,
          employeeCode: emp.code,
          employeeName: emp.name,
          branchId: 'br_main',
          date: '2026-12-05',
          actualPunchDate: '2026-12-05',
          timeIn: '09:00',
          timeOut: '—',
          breakHours: 1,
          status: 'active',
          isLiveActive: true
        }
      ],
      activeShifts: {
        [emp.id]: {
          shiftId: 'shift_l1_active',
          employeeId: emp.id,
          branchId: 'br_main',
          date: '2026-12-05',
          actualPunchDate: '2026-12-05',
          timeIn: '09:00'
        }
      },
      requests: [],
      notifications: [],
      secondments: [],
      orgSettings: baseOrgSettings
    };

    const fakeDb = {
      query: async (sql) => {
        const q = String(sql);
        if (q.includes('FROM public.system_companies')) return { rows: [] };
        if (q.includes('FROM public.biometric_devices')) {
          return { rows: [{ serial_number: 'SN_FIXED_TEST', device_name: 'جهاز الاختبار', branch_id: 'br_main', branch_name: 'الفرع الرئيسي', company_id: 'comp_primary_default' }] };
        }
        if (q.includes('FROM public.employee_biometric_profiles')) {
          return { rows: [{ employee_id: emp.id, device_user_pin: emp.code }] };
        }
        return { rows: [] };
      }
    };

    const fakeIo = { to: () => ({ emit: () => {} }), emit: () => {} };

    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;
    globalThis.setTimeout = (...args) => { const t = origSetTimeout(...args); t?.unref?.(); return t; };
    globalThis.setInterval = (...args) => { const t = origSetInterval(...args); t?.unref?.(); return t; };
    try {
      registerBiometricRoutes(
        app,
        fakeDb,
        fakeIo,
        null,
        async () => JSON.parse(JSON.stringify(state)),
        async (_k, nextState) => { state = JSON.parse(JSON.stringify(nextState)); }
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.setInterval = origSetInterval;
    }

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      // 09:00 -> 20:00 with 1h break = 10h net > 8h scheduled, normally 2h OT, but Logic 1 must suppress!
      const body = `${emp.code}\t2026-12-05 20:00:00\t255\t1\t0\t0`;
      const resp = await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=SN_FIXED_TEST&table=ATTLOG`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body
      });
      assert.equal(resp.status, 200);
      await new Promise((r) => setTimeout(r, 80));

      const closed = state.shifts.find((s) => s.id === 'shift_l1_active');
      assert.equal(closed.overtimeHours, 0);
      assert.equal(closed.overtimeStatus, 'none');
      assert.equal(state.requests.filter((r) => r.type === 'overtime').length, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('Test 9: End-to-end biometric ADMS check-out for Logic 2 short shift triggers fixed_day_hours_approval request', async () => {
    const emp = makeLogic2Emp({ id: 'emp_l2_e2e', code: '202' });
    clearPunchDebounce(emp.id);

    const app = express();
    app.use(express.text({ type: '*/*' }));

    let state = {
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي', managerId: 'emp_mgr' }],
      shifts: [
        {
          id: 'shift_l2_active',
          employeeId: emp.id,
          employeeCode: emp.code,
          employeeName: emp.name,
          branchId: 'br_main',
          date: '2026-12-08',
          actualPunchDate: '2026-12-08',
          timeIn: '09:00',
          timeOut: '—',
          breakHours: 1,
          status: 'active',
          isLiveActive: true
        }
      ],
      activeShifts: {
        [emp.id]: {
          shiftId: 'shift_l2_active',
          employeeId: emp.id,
          branchId: 'br_main',
          date: '2026-12-08',
          actualPunchDate: '2026-12-08',
          timeIn: '09:00'
        }
      },
      requests: [],
      notifications: [],
      secondments: [],
      orgSettings: baseOrgSettings
    };

    const fakeDb = {
      query: async (sql) => {
        const q = String(sql);
        if (q.includes('FROM public.system_companies')) return { rows: [] };
        if (q.includes('FROM public.biometric_devices')) {
          return { rows: [{ serial_number: 'SN_FIXED_L2', device_name: 'جهاز الاختبار 2', branch_id: 'br_main', branch_name: 'الفرع الرئيسي', company_id: 'comp_primary_default' }] };
        }
        if (q.includes('FROM public.employee_biometric_profiles')) {
          return { rows: [{ employee_id: emp.id, device_user_pin: emp.code }] };
        }
        return { rows: [] };
      }
    };

    const fakeIo = { to: () => ({ emit: () => {} }), emit: () => {} };

    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;
    globalThis.setTimeout = (...args) => { const t = origSetTimeout(...args); t?.unref?.(); return t; };
    globalThis.setInterval = (...args) => { const t = origSetInterval(...args); t?.unref?.(); return t; };
    try {
      registerBiometricRoutes(
        app,
        fakeDb,
        fakeIo,
        null,
        async () => JSON.parse(JSON.stringify(state)),
        async (_k, nextState) => { state = JSON.parse(JSON.stringify(nextState)); }
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.setInterval = origSetInterval;
    }

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      // 09:00 -> 15:00 with 1h break = 5h net < 6h required -> creates req_fdh_emp_l2_e2e_2026-12-08
      const body = `${emp.code}\t2026-12-08 15:00:00\t255\t1\t0\t0`;
      const resp = await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=SN_FIXED_L2&table=ATTLOG`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body
      });
      assert.equal(resp.status, 200);
      await new Promise((r) => setTimeout(r, 80));

      const closed = state.shifts.find((s) => s.id === 'shift_l2_active');
      assert.equal(closed.fixedHoursApprovalStatus, 'pending');
      const fdhReq = state.requests.find((r) => r.id === 'req_fdh_emp_l2_e2e_2026-12-08');
      assert.ok(fdhReq, 'Expected deterministic fixed_day_hours_approval request from biometric check-out');
      assert.equal(fdhReq.type, 'fixed_day_hours_approval');
      assert.equal(fdhReq.targetApproval, 'admin_only');
      assert.equal(fdhReq.status, 'pending');
      assert.equal(fdhReq.actualWorkedHours, 5);
      assert.equal(fdhReq.requiredHours, 6);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('Test 10: Kiosk checkout helper suppresses Logic 1 (fixed_full) overtime requests & clears OT fields', () => {
    const emp = makeLogic1Emp({ id: 'emp_l1_kiosk', code: '105' });
    const shift = {
      id: 'shift_kiosk_l1',
      employeeId: emp.id,
      employeeCode: emp.code,
      branchId: 'br_main',
      date: '2026-12-06',
      timeIn: '09:00',
      timeOut: '19:00',
      breakHours: 1,
      scheduledHours: 8,
      hours: 9,
      actualWorkedHours: 9,
      regularHours: 8,
      overtimeHours: 1,
      overtimeStatus: 'pending',
      overtimeRequestId: 'req_ot_stale_l1',
      status: 'completed'
    };
    const explicitOtReq = {
      id: 'req_ot_stale_l1',
      shiftId: 'shift_kiosk_l1',
      employeeId: emp.id,
      type: 'overtime',
      date: '2026-12-06',
      hours: 1,
      status: 'pending'
    };
    const existing = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      shifts: [shift],
      requests: [explicitOtReq],
      notifications: []
    };

    const out = applyCheckoutFixedSalarySideEffects({
      existing,
      closedShift: shift,
      empObj: emp,
      branchId: 'br_main',
      nowIso: '2026-12-06T19:05:00.000Z'
    });
    assert.equal(out.logic1Suppressed, true);
    assert.equal(out.updatedShift.overtimeHours, 0);
    assert.equal(out.updatedShift.overtimeStatus, 'none');
    assert.equal(out.updatedShift.overtimeRequestId, undefined);
    assert.equal(existing.requests.filter((r) => r.type === 'overtime').length, 0);

    const supCheck = suppressFixedFullOvertimeInState({
      existing,
      closedShift: shift,
      explicitOtReq,
      empObj: emp,
      branchId: 'br_main'
    });
    assert.equal(supCheck.suppressed, true);
  });

  it('Test 11: Kiosk live/offline checkout helper generates admin_only req_fdh_* for Logic 2 deficit and cancels it when split shift completes hours', () => {
    const emp = makeLogic2Emp({ id: 'emp_l2_kiosk', code: '205' });
    const shortShift = {
      id: 'shift_kiosk_l2_1',
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.name,
      branchId: 'br_main',
      date: '2026-12-07',
      timeIn: '09:00',
      timeOut: '14:30',
      breakHours: 1,
      scheduledHours: 8,
      hours: 4.5,
      actualWorkedHours: 4.5,
      status: 'completed',
      source: 'kiosk'
    };
    const existing = {
      orgSettings: baseOrgSettings,
      employees: [emp],
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي', managerId: 'emp_mgr' }],
      shifts: [shortShift],
      requests: [],
      notifications: []
    };

    const res1 = applyCheckoutFixedSalarySideEffects({
      existing,
      closedShift: shortShift,
      empObj: emp,
      branchId: 'br_main',
      nowIso: '2026-12-07T14:35:00.000Z'
    });

    assert.equal(res1.updatedShift.fixedHoursApprovalStatus, 'pending');
    assert.ok(res1.fdhRequest);
    assert.equal(res1.fdhRequest.id, 'req_fdh_emp_l2_kiosk_2026-12-07');
    assert.equal(res1.fdhRequest.targetApproval, 'admin_only');
    assert.equal(res1.fdhRequest.status, 'pending');
    assert.equal(existing.shifts[0].fixedHoursApprovalStatus, 'pending');
    assert.equal(existing.requests.length, 1);
    assert.equal(existing.notifications.length, 1);

    // Offline second split shift in same day pushes net hours to 4.5 + 2.5 = 7.0 >= 6h -> clears & cancels
    const secondShift = {
      id: 'shift_kiosk_l2_2',
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.name,
      branchId: 'br_main',
      date: '2026-12-07',
      timeIn: '17:00',
      timeOut: '19:30',
      breakHours: 0,
      scheduledHours: 8,
      hours: 2.5,
      actualWorkedHours: 2.5,
      status: 'completed',
      source: 'kiosk_offline'
    };
    existing.shifts.unshift(secondShift);
    const res2 = applyCheckoutFixedSalarySideEffects({
      existing,
      closedShift: secondShift,
      empObj: emp,
      branchId: 'br_main',
      nowIso: '2026-12-07T19:35:00.000Z'
    });
    assert.equal(res2.updatedShift.fixedHoursApprovalStatus, 'none');
    assert.equal(existing.shifts.find((s) => s.id === 'shift_kiosk_l2_1').fixedHoursApprovalStatus, 'none');
    assert.equal(existing.requests[0].status, 'cancelled');
  });
});
