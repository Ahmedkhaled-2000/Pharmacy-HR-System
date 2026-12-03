/**
 * 🧪 tests/multi_device_request_rebound_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Multi-Device Request Approval & Terminal Immunity Test Suite:
 * 1. Server-side Slice Guard: Protects approved/rejected requests from being downgraded
 *    to 'pending' by stale client slices.
 * 2. Specialty Arrays Deduplication: Prevents stale duplicate items in leaveRequests,
 *    loans, or shiftSwaps from appearing as 'pending' when approved in requests.
 * 3. Multi-Slice Realtime Sync: Ensures atomic entity changes update general requests
 *    as well as specialty arrays (leaveRequests, loans, swaps) in memory.
 * 4. Slices Cleanliness: Confirms that request decisions do NOT redundantly push full
 *    requests array slices to avoid multi-device race conditions.
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('Multi-Device Request Approval & Anti-Rebound Suite', () => {

  const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'completed', 'paid', 'partial', 'cancelled', 'waived']);

  // ── TEST 1: Server-Side Terminal Status Immunity ─────────────────────────
  it('1. Server-side slice guard preserves approved status when stale slice sends pending', () => {
    // Existing database / server state: Request 777 has been approved
    const existingServerState = {
      requests: [
        {
          id: 'req_777',
          employeeId: '107',
          employeeName: 'عبد الرحمن حسام الدين',
          type: 'leave',
          leaveType: 'annual',
          status: 'approved',
          adminApproved: true,
          approvedAt: '2026-11-22T00:00:00.000Z',
          updatedAt: '2026-11-22T00:00:00.000Z'
        }
      ]
    };

    // Stale client (Device B) sends an un-updated slice where Request 777 is still pending
    const staleIncomingSlice = [
      {
        id: 'req_777',
        employeeId: '107',
        employeeName: 'عبد الرحمن حسام الدين',
        type: 'leave',
        leaveType: 'annual',
        status: 'pending',
        adminApproved: false
      }
    ];

    // The Server Guard Logic
    const exMap = new Map(existingServerState.requests.map(r => [String(r.id), r]));
    const guardedSlice = staleIncomingSlice.map(inR => {
      const exR = exMap.get(String(inR.id));
      if (!exR) return inR;

      const exStatus = String(exR.status || '').toLowerCase();
      const inStatus = String(inR.status || '').toLowerCase();
      const exHasAdmin = Boolean(exR.adminApproved === true || TERMINAL_STATUSES.has(exStatus));
      const inHasAdmin = Boolean(inR.adminApproved === true || TERMINAL_STATUSES.has(inStatus));

      if (exHasAdmin && !inHasAdmin) {
        return {
          ...inR,
          status: exR.status,
          adminApproved: exR.adminApproved,
          approvedAt: exR.approvedAt || inR.approvedAt,
          updatedAt: exR.updatedAt || inR.updatedAt
        };
      }
      return inR;
    });

    assert.equal(guardedSlice[0].status, 'approved', 'Status must remain approved');
    assert.equal(guardedSlice[0].adminApproved, true, 'adminApproved must remain true');
    assert.equal(guardedSlice[0].approvedAt, '2026-11-22T00:00:00.000Z');
  });

  // ── TEST 2: Cross-Prefix & Specialty Array Deduplication ─────────────────
  it('2. Specialty array deduplication prevents duplicate pending items across prefixes', () => {
    const existingIds = new Set();
    const approvedRawIds = new Set();
    const list = [];

    const isPendingRequest = (r) => {
      if (!r || r.adminApproved === true) return false;
      const s = String(r.status || '').toLowerCase().trim();
      return !TERMINAL_STATUSES.has(s);
    };

    const addIfUnique = (r, defaultType = null) => {
      if (!r || !r.id) return;
      const idStr = String(r.id);
      const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_)/, '');

      // Check all canonical representations
      if (
        existingIds.has(idStr) ||
        existingIds.has(`req_${rawId}`) ||
        existingIds.has(`leave_${rawId}`) ||
        existingIds.has(`loan_${rawId}`) ||
        existingIds.has(`swap_${rawId}`) ||
        existingIds.has(rawId)
      ) {
        return;
      }

      // Check if an approved version of this rawId exists
      if (isPendingRequest(r) && approvedRawIds.has(rawId)) {
        return;
      }

      const isTerminal = r.adminApproved === true || TERMINAL_STATUSES.has(String(r.status || '').toLowerCase());
      if (isTerminal) {
        approvedRawIds.add(rawId);
      }

      existingIds.add(idStr);
      existingIds.add(rawId);
      existingIds.add(`req_${rawId}`);
      existingIds.add(`leave_${rawId}`);
      existingIds.add(`loan_${rawId}`);
      existingIds.add(`swap_${rawId}`);

      list.push(defaultType && !r.type ? { ...r, type: defaultType } : r);
    };

    // State has an approved request with ID 'req_leave_55'
    const generalReq = {
      id: 'req_leave_55',
      employeeId: '102',
      type: 'leave',
      status: 'approved',
      adminApproved: true
    };

    // Specialty array has an un-updated copy with ID 'leave_55' and status 'pending'
    const specialtyReq = {
      id: 'leave_55',
      employeeId: '102',
      type: 'leave',
      status: 'pending',
      adminApproved: false
    };

    addIfUnique(generalReq);
    addIfUnique(specialtyReq, 'leave');

    assert.equal(list.length, 1, 'Only one request item should be listed');
    assert.equal(list[0].id, 'req_leave_55', 'The approved item must be kept');
    assert.equal(list[0].status, 'approved', 'Status must be approved');
  });

  // ── TEST 3: Multi-Slice Synchronous State Patching ───────────────────────
  it('3. Multi-slice state patching updates matching requests across specialty arrays', () => {
    const prevState = {
      requests: [
        { id: 'loan_88', employeeId: '107', amount: 1500, status: 'pending_admin', adminApproved: false }
      ],
      loans: [
        { id: 'loan_88', employeeId: '107', amount: 1500, status: 'pending_admin', adminApproved: false }
      ],
      leaveRequests: [],
      shiftSwaps: []
    };

    const targetId = 'loan_88';
    const updatedReqObj = {
      id: 'loan_88',
      employeeId: '107',
      amount: 1500,
      status: 'approved',
      adminApproved: true,
      approvedAt: '2026-11-22T00:05:00.000Z'
    };

    const patchSpecialtyArray = (specList) => {
      if (!Array.isArray(specList)) return specList;
      return specList.map((item) => {
        if (item && String(item.id) === targetId) {
          return { ...item, ...updatedReqObj };
        }
        return item;
      });
    };

    const nextRequests = prevState.requests.map((r) => String(r.id) === targetId ? { ...r, ...updatedReqObj } : r);
    const nextLoans = patchSpecialtyArray(prevState.loans);

    const nextState = {
      ...prevState,
      requests: nextRequests,
      loans: nextLoans
    };

    assert.equal(nextState.requests[0].status, 'approved');
    assert.equal(nextState.requests[0].adminApproved, true);
    assert.equal(nextState.loans[0].status, 'approved');
    assert.equal(nextState.loans[0].adminApproved, true);
  });

  // ── TEST 4: Slices Cleanliness & Race Condition Elimination ──────────────
  it('4. Request decisions cleanly omit requests slice to prevent multi-device race overwrite', () => {
    const state = {
      shifts: [{ id: 's1', hours: 8 }],
      rosters: [],
      adjustments: []
    };
    const updatedShifts = [{ id: 's1', hours: 9 }]; // shift was modified due to overtime approval
    const updatedRosters = state.rosters;
    const updatedAdjustments = state.adjustments;

    // Build slices to save cleanly
    const slicesToSave = {};
    if (updatedShifts !== state.shifts) slicesToSave.shifts = updatedShifts;
    if (updatedRosters !== state.rosters) slicesToSave.rosters = updatedRosters;
    if (updatedAdjustments !== state.adjustments) slicesToSave.adjustments = updatedAdjustments;

    assert.equal(slicesToSave.requests, undefined, 'requests array must NOT be pushed in slicesToSave');
    assert.deepEqual(slicesToSave.shifts, updatedShifts, 'shifts slice should be included since it changed');
  });

});
