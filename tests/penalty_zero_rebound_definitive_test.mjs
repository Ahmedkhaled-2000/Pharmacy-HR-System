import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { normalizeState } from '../src/utils/formatters.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';
import { recalculateEmployeeCycleLateness } from '../src/utils/latePenaltyEngine.js';
import {
  nextDecisionRevision,
  buildWaivedIncidentFields,
  buildActiveIncidentFields,
  buildWaivedShiftFields,
  buildActiveShiftFields,
  compareDecisionAuthority
} from '../src/utils/penaltyDecisionHelpers.js';

// Polyfill minimal localStorage for latePenaltyEngine in Node environment
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

const T1 = '2026-11-26T08:00:00.000Z';
const T2_SKEWED_BEHIND = '2026-11-26T07:00:00.000Z'; // Client clock 1 hour behind server!
const T3_SKEWED_BEHIND = '2026-11-26T06:00:00.000Z'; // Client clock 2 hours behind server!

// ── Test 1: recalculateEmployeeCycleLateness preserves cancelled req_late_inc_* instead of deleting it (preventing Requests Guard resurrection) ──
{
  const emp = {
    id: 'emp_1',
    code: '101',
    name: 'أحمد حسن',
    branchId: 'b1',
    salary: 6000,
    workDaysPerMonth: 30,
    workHoursPerDay: 8
  };
  const shift = {
    id: 'shift_1',
    employeeId: 'emp_1',
    employeeCode: '101',
    branchId: 'b1',
    date: '2026-11-15',
    timeIn: '10:30',
    timeOut: '18:00',
    lateMinutes: 90,
    ...buildWaivedShiftFields({ reason: 'عذر قهري', nowIso: T1, revision: 2 })
  };
  const incId = 'late_inc_emp_1_2026-11-15_1030';
  const state = {
    employees: [emp],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    rosters: [{
      employeeId: 'emp_1',
      month: '2026-11',
      schedule: { '2026-11-15': { type: 'shift', start: '09:00', end: '17:00', hours: 8, branchId: 'b1' } }
    }],
    shifts: [shift],
    lateIncidents: [{
      id: incId,
      shiftId: 'shift_1',
      employeeId: 'emp_1',
      employeeCode: '101',
      date: '2026-11-15',
      scheduledStartTime: '09:00',
      actualPunchInTime: '10:30',
      lateMinutes: 90,
      createdAt: '2026-11-15T10:35:00.000Z',
      ...buildWaivedIncidentFields({ reason: 'عذر قهري', nowIso: T1, revision: 2 })
    }],
    requests: [{
      id: `req_${incId}`,
      employeeId: 'emp_1',
      employeeCode: '101',
      type: 'penalty',
      subType: 'lateness',
      date: '2026-11-15',
      status: 'approved',
      adminApproved: true,
      amount: 100
    }]
  };

  const recalc = recalculateEmployeeCycleLateness({
    employeeId: 'emp_1',
    cycleFilterFn: null,
    state,
    payrollCycleId: '2026-11'
  });

  const outInc = recalc.incidents.find((i) => i.id === incId);
  assert.ok(outInc, 'Waived incident must remain in incidents');
  assert.strictEqual(outInc.status, 'cancelled');
  assert.strictEqual(outInc.isCancelled, true);
  assert.strictEqual(outInc.waived, true);
  assert.strictEqual(outInc.decisionRevision, 2, 'Recalculation must preserve decisionRevision');
  assert.strictEqual(outInc.updatedAt, T1, 'Recalculation must NOT stomp updatedAt on unchanged incident');

  const outReq = recalc.updatedRequests.find((r) => r.id === `req_${incId}`);
  assert.ok(outReq, 'Cancelled req_late_inc_* MUST stay in updatedRequests with status=cancelled so server Requests Guard never resurrects old approved request');
  assert.strictEqual(outReq.status, 'cancelled');
  assert.strictEqual(outReq.isCancelled, true);
  assert.strictEqual(outReq.adminApproved, false);
  assert.strictEqual(outReq.amount, 0);
  assert.strictEqual(outReq.decisionRevision, 2);
}

// ── Test 2: stateMerger protects 'modified' and 'overridden' lateIncidents from being clobbered by Section 5 isReqType ──
{
  const incId = 'late_inc_emp_2_2026-11-16_1000';
  const remoteCancelled = {
    lateIncidents: [{
      id: incId,
      employeeId: 'emp_2',
      tierId: 'tier_1',
      date: '2026-11-16',
      ...buildWaivedIncidentFields({ reason: 'إلغاء قديم', nowIso: T1, revision: 1 })
    }],
    requests: [{
      id: `req_${incId}`,
      employeeId: 'emp_2',
      type: 'penalty',
      subType: 'lateness',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      adminApproved: false,
      decisionRevision: 1,
      updatedAt: T1
    }]
  };

  // Client with clock 1 hour BEHIND server edits incident to manual 'modified' (rev 2)
  const localModified = {
    lateIncidents: [{
      id: incId,
      employeeId: 'emp_2',
      tierId: 'tier_1',
      date: '2026-11-16',
      deductionMinutes: 60,
      penaltyAmount: 120,
      isManualOverride: true,
      ...buildActiveIncidentFields({
        nowIso: T2_SKEWED_BEHIND,
        revision: 2,
        status: 'modified',
        decisionSource: 'admin_manual',
        overrideReason: 'تعديل إداري للخصم'
      })
    }],
    requests: [{
      id: `req_${incId}`,
      employeeId: 'emp_2',
      type: 'penalty',
      subType: 'lateness',
      status: 'modified',
      isCancelled: false,
      waived: false,
      adminApproved: true,
      isReactivated: true,
      reactivatedAt: T2_SKEWED_BEHIND,
      decisionRevision: 2,
      updatedAt: T2_SKEWED_BEHIND,
      amount: 120
    }]
  };

  const merged = smartMergeStates(localModified, remoteCancelled);
  const mInc = merged.lateIncidents.find((i) => i.id === incId);
  const mReq = merged.requests.find((r) => r.id === `req_${incId}`);
  assert.strictEqual(mInc.status, 'modified', 'Modified late incident must NOT be reverted to cancelled even with skewed clock');
  assert.strictEqual(mInc.isCancelled, false);
  assert.strictEqual(mInc.penaltyAmount, 120);
  assert.strictEqual(mInc.decisionRevision, 2);
  assert.strictEqual(mReq.status, 'modified', 'Modified penalty request must NOT be reverted to cancelled');
  assert.strictEqual(mReq.isCancelled, false);
  assert.strictEqual(mReq.decisionRevision, 2);

  // Now Admin re-cancels (rev 3) on an even more skewed clock (2 hours behind) -> must beat rev 2 active!
  const localReCancelled = {
    lateIncidents: [{
      id: incId,
      employeeId: 'emp_2',
      tierId: 'tier_1',
      date: '2026-11-16',
      ...buildWaivedIncidentFields({ reason: 'إعادة إلغاء نهائي', nowIso: T3_SKEWED_BEHIND, revision: 3 })
    }],
    requests: [{
      id: `req_${incId}`,
      employeeId: 'emp_2',
      type: 'penalty',
      subType: 'lateness',
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      adminApproved: false,
      isReactivated: false,
      reactivatedAt: null,
      decisionRevision: 3,
      cancelledAt: T3_SKEWED_BEHIND,
      updatedAt: T3_SKEWED_BEHIND,
      amount: 0
    }]
  };

  const mergedReCancel = smartMergeStates(localReCancelled, merged);
  const mcInc = mergedReCancel.lateIncidents.find((i) => i.id === incId);
  const mcReq = mergedReCancel.requests.find((r) => r.id === `req_${incId}`);
  assert.strictEqual(mcInc.status, 'cancelled', 'Re-cancellation (rev 3) must beat active modified (rev 2)');
  assert.strictEqual(mcInc.isCancelled, true);
  assert.strictEqual(mcInc.isReactivated, false);
  assert.strictEqual(mcInc.reactivatedAt, null);
  assert.strictEqual(mcInc.penaltyAmount, 0);
  assert.strictEqual(mcReq.status, 'cancelled');
  assert.strictEqual(mcReq.isCancelled, true);
  assert.strictEqual(mcReq.decisionRevision, 3);
}

// ── Test 3: normalizeState deduplication selects highest decisionRevision incident for same shift/date ──
{
  const norm = normalizeState({
    shifts: [{ id: 's_1', employeeId: 'emp_3', date: '2026-11-18', timeIn: '09:45' }],
    lateIncidents: [
      {
        id: 'inc_old',
        employeeId: 'emp_3',
        date: '2026-11-18',
        actualPunchInTime: '09:45',
        status: 'approved',
        penaltyAmount: 80,
        decisionRevision: 1,
        updatedAt: '2026-11-26T12:00:00.000Z'
      },
      {
        id: 'inc_new',
        employeeId: 'emp_3',
        date: '2026-11-18',
        actualPunchInTime: '09:45',
        status: 'cancelled',
        isCancelled: true,
        waived: true,
        penaltyAmount: 0,
        decisionRevision: 2,
        updatedAt: '2026-11-26T10:00:00.000Z'
      }
    ]
  });
  assert.strictEqual(norm.lateIncidents.length, 1);
  assert.strictEqual(norm.lateIncidents[0].id, 'inc_new', 'normalizeState dedup must keep higher decisionRevision incident');
  assert.strictEqual(norm.lateIncidents[0].status, 'cancelled');
}

// ── Test 4: Server protectShiftsAndLatePenaltiesAgainstStaleClobber honors decisionRevision even under client clock skew ──
{
  const backendSrc = fs.readFileSync(new URL('../server/hr-backend.js', import.meta.url), 'utf8');
  const startIdx = backendSrc.indexOf('const SERVER_TERMINAL_STATUS_SET = new Set');
  const endIdx = backendSrc.indexOf('// حفظ وتحديث الإعدادات والبيانات');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Could not locate server arbiter helpers in hr-backend.js');

  let snippet = backendSrc.slice(startIdx, endIdx);
  // Remove async saveSettingsToStorage function if present before protectShiftsAndLatePenaltiesAgainstStaleClobber
  const protectIdx = snippet.indexOf('function protectShiftsAndLatePenaltiesAgainstStaleClobber');
  const firstHelpers = snippet.slice(0, snippet.indexOf('async function saveSettingsToStorage'));
  const protectFnCode = snippet.slice(protectIdx);

  const sandbox = { Map, Set, Number, String, Boolean, Array, Object, Math, Date };
  vm.createContext(sandbox);
  vm.runInContext(`${firstHelpers}\n${protectFnCode}`, sandbox);

  const existingState = {
    shifts: [{
      id: 'shift_srv_1',
      employeeId: 'emp_9',
      date: '2026-11-20',
      ...buildWaivedShiftFields({ reason: 'معفى مسبقاً', nowIso: T1, revision: 1 })
    }],
    lateIncidents: [{
      id: 'inc_srv_1',
      shiftId: 'shift_srv_1',
      employeeId: 'emp_9',
      date: '2026-11-20',
      ...buildWaivedIncidentFields({ reason: 'معفى مسبقاً', nowIso: T1, revision: 1 })
    }]
  };

  // Case A: Skewed-clock client sends rev 2 reactivation (T2 < T1) -> server MUST allow it!
  const rev2Shifts = [{
    id: 'shift_srv_1',
    employeeId: 'emp_9',
    date: '2026-11-20',
    ...buildActiveShiftFields({ nowIso: T2_SKEWED_BEHIND, revision: 2 })
  }];
  const rev2Incidents = [{
    id: 'inc_srv_1',
    shiftId: 'shift_srv_1',
    employeeId: 'emp_9',
    date: '2026-11-20',
    deductionMinutes: 45,
    penaltyAmount: 90,
    ...buildActiveIncidentFields({ nowIso: T2_SKEWED_BEHIND, revision: 2, status: 'approved' })
  }];

  const resReact = sandbox.protectShiftsAndLatePenaltiesAgainstStaleClobber(existingState, rev2Shifts, rev2Incidents, T1);
  assert.strictEqual(resReact.protectedShifts[0].latePenaltyWaived, false, 'Server must allow rev 2 reactivation despite skewed clock');
  assert.strictEqual(resReact.protectedIncidents[0].isCancelled, false);
  assert.strictEqual(resReact.protectedIncidents[0].status, 'approved');

  // Case B: Stale client pushes rev 0/1 waived or unwaived -> server MUST protect rev 2!
  const existingRev2 = { shifts: resReact.protectedShifts, lateIncidents: resReact.protectedIncidents };
  const staleShifts = [{ id: 'shift_srv_1', employeeId: 'emp_9', date: '2026-11-20', latePenaltyWaived: true, latePenaltyExempt: true, decisionRevision: 1, updatedAt: '2026-11-26T23:59:59.000Z' }];
  const staleIncs = [{ id: 'inc_srv_1', shiftId: 'shift_srv_1', employeeId: 'emp_9', date: '2026-11-20', status: 'cancelled', isCancelled: true, waived: true, decisionRevision: 1, updatedAt: '2026-11-26T23:59:59.000Z' }];
  const resBlocked = sandbox.protectShiftsAndLatePenaltiesAgainstStaleClobber(existingRev2, staleShifts, staleIncs, T1);
  assert.strictEqual(resBlocked.protectedShifts[0].isReactivated, true, 'Server must block stale rev 1 cancellation against rev 2 active');
  assert.strictEqual(resBlocked.protectedIncidents[0].status, 'approved');

  // Case C: Admin re-cancels with rev 3 (skewed clock T3) -> server MUST accept rev 3 cancellation!
  const rev3Shifts = [{
    id: 'shift_srv_1',
    employeeId: 'emp_9',
    date: '2026-11-20',
    ...buildWaivedShiftFields({ reason: 'إلغاء نهائي', nowIso: T3_SKEWED_BEHIND, revision: 3 })
  }];
  const rev3Incs = [{
    id: 'inc_srv_1',
    shiftId: 'shift_srv_1',
    employeeId: 'emp_9',
    date: '2026-11-20',
    ...buildWaivedIncidentFields({ reason: 'إلغاء نهائي', nowIso: T3_SKEWED_BEHIND, revision: 3 })
  }];
  const resReCancel = sandbox.protectShiftsAndLatePenaltiesAgainstStaleClobber(existingRev2, rev3Shifts, rev3Incs, T1);
  assert.strictEqual(resReCancel.protectedShifts[0].latePenaltyWaived, true, 'Server must allow rev 3 re-cancellation despite skewed clock');
  assert.strictEqual(resReCancel.protectedIncidents[0].status, 'cancelled');
  assert.strictEqual(resReCancel.protectedIncidents[0].isCancelled, true);
  assert.strictEqual(resReCancel.protectedIncidents[0].isReactivated, false);
}

console.log('✅ All definitive zero-rebound penalty tests (engine + merger + normalizer + clock-skew + backend arbiter) passed!');
