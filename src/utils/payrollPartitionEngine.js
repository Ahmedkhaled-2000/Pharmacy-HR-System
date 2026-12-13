/**
 * payrollPartitionEngine.js
 * 🧬 محرك هياكل البيانات عالي الأداء لمسير الرواتب (High-Performance Payroll Data Structures)
 *
 * يحتوي على 3 هياكل بيانات أساسية تحول تعقيد حساب الرواتب من O(E × D × N) إلى O(N + E × D):
 * 1. CycleDataPartition — تقسيم وفهرسة بيانات الدورة الزمنية مرة واحدة (O(N)) مع تقليم الشهور غير المطلوبة.
 * 2. EmployeeCycleDayGrid — شبكة يومية مضغوطة بـ TypedArray (31 يوماً × Bitmask) لتوحيد الرواتب والخط الزمني والإكسيل.
 * 3. computeEmployeeDataHash — بصمة تفاضلية ذرية على مستوى كل موظف (Dirty-Employee Incremental Memo).
 */

import { getCycleDateRange } from './periodEngine.js';
import { cleanBranchKey } from './branchMatcher.js';
import { isLeaveRequestItem, toCleanDateOnly } from './formatters.js';

export const DAY_FLAG = {
  HAS_SHIFT: 1 << 0,
  IS_SCHEDULED: 1 << 1,
  IS_WEEKLY_OFF: 1 << 2,
  HAS_PAID_LEAVE: 1 << 3,
  HAS_UNPAID_LEAVE: 1 << 4,
  HAS_PERMISSION: 1 << 5,
  IS_SECONDMENT: 1 << 6,
  PENALTY_WAIVED: 1 << 7
};

const ID_PREFIX_REGEX = /^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/;

const HEAVY_EMP_FIELDS = new Set([
  'photoUrl',
  'photo',
  'faceDescriptor',
  'face_descriptor',
  'handDescriptor',
  'hand_descriptor',
  'documents',
  'attachments',
  'images',
  'drivePhotoUrl'
]);

const HEAVY_EVENT_FIELDS = new Set([
  'photoUrl',
  'photo',
  'inPhotoUrl',
  'outPhotoUrl',
  'checkInPhoto',
  'checkOutPhoto',
  'faceDescriptor',
  'face_descriptor',
  'handDescriptor',
  'attachments',
  'images'
]);

function stripHeavyFields(obj, excludedSet) {
  if (!obj || typeof obj !== 'object') return obj;
  let hasHeavy = false;
  for (const key of excludedSet) {
    if (key in obj && obj[key] !== undefined) {
      hasHeavy = true;
      break;
    }
  }
  if (!hasHeavy) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!excludedSet.has(k)) out[k] = v;
  }
  return out;
}

function addDaysIso(dateStr, deltaDays) {
  if (!dateStr || dateStr.length < 10) return dateStr;
  const d = new Date(dateStr.slice(0, 10) + 'T12:00:00Z');
  if (isNaN(d.getTime())) return dateStr;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function buildCycleDayDatesList(monthStr, orgSettings = {}) {
  const dates = [];
  if (monthStr && typeof monthStr === 'string' && monthStr.length >= 7) {
    const targetMonth = monthStr.slice(0, 7);
    const range = getCycleDateRange(targetMonth, orgSettings);
    if (range?.startDate && range?.endDate) {
      const cur = new Date(range.startDate + 'T12:00:00Z');
      const end = new Date(range.endDate + 'T12:00:00Z');
      if (!isNaN(cur.getTime()) && !isNaN(end.getTime()) && cur <= end) {
        let guard = 0;
        while (cur <= end && guard < 62) {
          const y = cur.getUTCFullYear();
          const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
          const d = String(cur.getUTCDate()).padStart(2, '0');
          dates.push(`${y}-${m}-${d}`);
          cur.setUTCDate(cur.getUTCDate() + 1);
          guard++;
        }
        return { dates, range };
      }
    }
    const [y, m] = targetMonth.split('-').map(Number);
    if (!isNaN(y) && !isNaN(m)) {
      const daysInMonth = new Date(y, m, 0).getDate();
      for (let d = 1; d <= daysInMonth; d++) {
        dates.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
      }
      return {
        dates,
        range: {
          startDate: `${targetMonth}-01`,
          endDate: `${targetMonth}-${String(daysInMonth).padStart(2, '0')}`
        }
      };
    }
  }
  return { dates, range: null };
}

/**
 * ⚡ بناء جدول فروع سريع O(1) لجميع الصيغ الممكنة (id, branchId, code, branchCode, cleanKey, name)
 */
export function buildBranchLookup(branches = []) {
  const exactMap = new Map();
  const cleanMap = new Map();
  const nameList = [];

  for (let i = 0; i < branches.length; i++) {
    const b = branches[i];
    if (!b) continue;
    const rawKeys = [b.id, b.branchId, b.code, b.branchCode].filter(Boolean);
    for (const rk of rawKeys) {
      const s = String(rk).trim();
      if (!s) continue;
      if (!exactMap.has(s)) exactMap.set(s, b);
      const low = s.toLowerCase();
      if (!exactMap.has(low)) exactMap.set(low, b);
      const ck = cleanBranchKey(s);
      if (ck && !cleanMap.has(ck)) cleanMap.set(ck, b);
    }
    const rawNames = [b.name, b.branchName].filter(Boolean);
    for (const rn of rawNames) {
      const lowName = String(rn).trim().toLowerCase();
      if (lowName) {
        if (!exactMap.has(lowName)) exactMap.set(lowName, b);
        nameList.push({ name: lowName, branch: b });
      }
    }
  }

  return { exactMap, cleanMap, nameList };
}

export function resolveBranchFast(candidate, branchLookup) {
  if (!candidate || !branchLookup) return null;
  let str = '';
  if (typeof candidate === 'object') {
    str = String(candidate.id || candidate.branchId || candidate.branchCode || candidate.code || candidate.name || '').trim();
  } else {
    str = String(candidate).trim();
  }
  if (!str) return null;

  const direct = branchLookup.exactMap.get(str) || branchLookup.exactMap.get(str.toLowerCase());
  if (direct) return direct;

  const ck = cleanBranchKey(str);
  if (ck) {
    const byClean = branchLookup.cleanMap.get(ck);
    if (byClean) return byClean;
  }

  if (str.length >= 4 && branchLookup.nameList.length > 0) {
    const low = str.toLowerCase();
    for (let i = 0; i < branchLookup.nameList.length; i++) {
      const item = branchLookup.nameList[i];
      if (item.name.includes(low) || low.includes(item.name)) return item.branch;
    }
  }
  return null;
}

function addItemToEmpBucket(map, item, empCanonicalIdMap) {
  if (!item) return;
  const keys = new Set();
  const rawIds = [
    item.employeeId,
    item.empId,
    item.employeeCode,
    item.empCode,
    item.requesterId,
    item.requesterEmpId,
    item.requesterEmpCode,
    item.targetEmployeeId,
    item.targetEmpId,
    item.targetEmpCode,
    item.peerEmployeeId
  ];
  for (let i = 0; i < rawIds.length; i++) {
    const val = rawIds[i];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const s = String(val).trim();
      keys.add(s);
      const canon = empCanonicalIdMap.get(s);
      if (canon) keys.add(canon);
    }
  }
  keys.forEach((k) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  });
}

function getOrCreateReqBucket(reqBucketsByEmp, key) {
  let b = reqBucketsByEmp.get(key);
  if (!b) {
    b = {
      all: [],
      leaves: [],
      permissions: [],
      permissionsByDate: new Map(),
      shiftAdj: [],
      swaps: [],
      overtimeReqs: [],
      objections: [],
      lateReqs: [],
      loanReqs: [],
      _seenIds: new Set()
    };
    reqBucketsByEmp.set(key, b);
  }
  return b;
}

function collectRequestKeysForBucket(r, empCanonicalIdMap) {
  const keys = new Set();
  const candidates = [
    r.employeeId,
    r.empId,
    r.employeeCode,
    r.empCode,
    r.requesterId,
    r.requesterEmpId,
    r.requesterEmpCode,
    r.targetEmployeeId,
    r.targetEmpId,
    r.targetEmpCode,
    r.peerEmployeeId
  ];
  for (let i = 0; i < candidates.length; i++) {
    const v = candidates[i];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      const s = String(v).trim();
      keys.add(s);
      const canon = empCanonicalIdMap.get(s);
      if (canon) keys.add(canon);
    }
  }
  return keys;
}

function classifyAndAddRequestToBucket(bucket, r, sourceKind) {
  if (!r) return;
  if (r.id) {
    const dedupKey = `${sourceKind}:${r.id}`;
    if (bucket._seenIds.has(dedupKey)) return;
    bucket._seenIds.add(dedupKey);
  }
  if (sourceKind === 'requests' || sourceKind === 'permissions') {
    bucket.all.push(r);
  }

  const t = String(r.type || r.requestType || r.subType || '').toLowerCase();

  // Leaves
  if (
    sourceKind === 'leaveRequests' ||
    sourceKind === 'leaveHistory' ||
    isLeaveRequestItem(r)
  ) {
    bucket.leaves.push({ ...r, _sourceKind: sourceKind });
  }

  // Permissions
  const isPermType =
    sourceKind === 'permissions' ||
    t.includes('perm') ||
    t.includes('إذن') ||
    t.includes('اذن') ||
    r.permType === 'late' ||
    r.permType === 'early' ||
    t === 'late_permission' ||
    t === 'early_leave' ||
    t === 'permission';
  if (isPermType) {
    bucket.permissions.push(r);
    const pDate = String(r.date || r.startDate || r.effectiveDate || r.reqDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
    if (pDate) {
      if (!bucket.permissionsByDate.has(pDate)) bucket.permissionsByDate.set(pDate, []);
      bucket.permissionsByDate.get(pDate).push(r);
    }
  }

  // Shift Adjustments
  if (t === 'shift_adjustment' || t === 'roster_edit' || t === 'roster_update' || t === 'roster_edit_request' || t === 'schedule_edit') {
    bucket.shiftAdj.push(r);
  }

  // Shift Swaps
  if (sourceKind === 'shiftSwaps' || t === 'shift_swap' || t === 'swap') {
    bucket.swaps.push(r);
  }

  // Overtime
  if (t === 'overtime' || t === 'extra_hours' || t === 'طلب اضافي' || t === 'إضافي' || (parseFloat(r.overtimeHours) > 0 && String(r.id || '').includes('ot'))) {
    bucket.overtimeReqs.push(r);
  }

  // Penalty Objections
  if (t === 'penalty_objection' || t === 'objection') {
    bucket.objections.push(r);
  }

  // Late penalty requests
  const idStr = String(r.id || '');
  if (t === 'lateness' || t === 'late_penalty' || t === 'penalty' || idStr.startsWith('req_late_')) {
    bucket.lateReqs.push(r);
  }

  // Loans / Meds
  if (t === 'loan' || t === 'advance' || t === 'meds' || t === 'credit_medicine') {
    bucket.loanReqs.push(r);
  }
}

/**
 * ⚡ Structure 1: بناء مخزن الدورة المفهرس والمقصوص زمنياً (O(N))
 * تُستدعى مرة واحدة وتُستخدم من كشف الرواتب وTimeline وExcel ومحرك التأخيرات والإجازات والسلف.
 */
export function buildCycleDataPartition(state, monthStr = null, options = {}) {
  if (!state || typeof state !== 'object') return null;

  const orgSettings = state.orgSettings || {};
  const { dates: dayDates, range } = buildCycleDayDatesList(monthStr, orgSettings);
  const dateToSlot = new Map();
  for (let i = 0; i < dayDates.length; i++) {
    dateToSlot.set(dayDates[i], i);
  }

  const empByKey = new Map();
  const canonicalEmpId = new Map();
  for (const emp of state.employees || []) {
    if (!emp) continue;
    const idStr = emp.id !== undefined && emp.id !== null ? String(emp.id).trim() : '';
    const codeStr = emp.code !== undefined && emp.code !== null ? String(emp.code).trim() : '';
    const canon = idStr || codeStr;
    if (idStr) {
      empByKey.set(idStr, emp);
      canonicalEmpId.set(idStr, canon);
    }
    if (codeStr) {
      empByKey.set(codeStr, emp);
      canonicalEmpId.set(codeStr, canon);
    }
  }

  const branchLookup = buildBranchLookup(state.branches || []);

  // Build _deletedIds Set ONCE instead of per-employee
  const deletedIdsSet = new Set();
  if (Array.isArray(state._deletedIds)) {
    for (let i = 0; i < state._deletedIds.length; i++) {
      const id = state._deletedIds[i];
      if (!id) continue;
      const idStr = String(id);
      const rawId = idStr.replace(ID_PREFIX_REGEX, '');
      deletedIdsSet.add(idStr);
      if (rawId) deletedIdsSet.add(rawId);
    }
  }

  // Build cancelled IDs + signatures ONCE
  const cancelledReqIdsSet = new Set(deletedIdsSet);
  const cancelledLeaveSigsByEmp = new Map();
  const markCancelledSource = (reqList) => {
    for (let i = 0; i < reqList.length; i++) {
      const req = reqList[i];
      if (!req) continue;
      const isReqCancelled = req.isCancelled === true || req.status === 'cancelled' || req.status === 'rejected' || req.isRejected === true;
      if (!isReqCancelled) continue;
      if (req.id) {
        const idStr = String(req.id);
        const rawId = idStr.replace(ID_PREFIX_REGEX, '');
        cancelledReqIdsSet.add(idStr);
        if (rawId) cancelledReqIdsSet.add(rawId);
      }
      const s = toCleanDateOnly(req.startDate || req.date);
      const e = toCleanDateOnly(req.endDate || req.date) || s;
      if (s) {
        const sig = `${s}_${e}`;
        const rEmpId = req.employeeId ? String(req.employeeId).trim() : '';
        const rEmpCode = req.employeeCode ? String(req.employeeCode).trim() : '';
        if (rEmpId) {
          if (!cancelledLeaveSigsByEmp.has(rEmpId)) cancelledLeaveSigsByEmp.set(rEmpId, new Set());
          cancelledLeaveSigsByEmp.get(rEmpId).add(sig);
        }
        if (rEmpCode && rEmpCode !== rEmpId) {
          if (!cancelledLeaveSigsByEmp.has(rEmpCode)) cancelledLeaveSigsByEmp.set(rEmpCode, new Set());
          cancelledLeaveSigsByEmp.get(rEmpCode).add(sig);
        }
      }
    }
  };
  markCancelledSource(state.requests || []);
  markCancelledSource(state.leaveRequests || []);

  // Index Shifts by Employee and by Employee+Date
  const shiftsByEmp = new Map();
  const shiftsByEmpDate = new Map();
  for (const s of state.shifts || []) {
    if (!s) continue;
    addItemToEmpBucket(shiftsByEmp, s, canonicalEmpId);
    const dStr = s.date ? String(s.date).slice(0, 10) : '';
    if (dStr) {
      const k1 = s.employeeId ? String(s.employeeId).trim() : '';
      const k2 = s.employeeCode ? String(s.employeeCode).trim() : '';
      const canon = (k1 && canonicalEmpId.get(k1)) || (k2 && canonicalEmpId.get(k2)) || k1 || k2;
      for (const ek of new Set([canon, k1, k2].filter(Boolean))) {
        let dMap = shiftsByEmpDate.get(ek);
        if (!dMap) {
          dMap = new Map();
          shiftsByEmpDate.set(ek, dMap);
        }
        if (!dMap.has(dStr)) dMap.set(dStr, []);
        dMap.get(dStr).push(s);
      }
    }
  }

  const adjustmentsByEmp = new Map();
  for (const a of state.adjustments || []) addItemToEmpBucket(adjustmentsByEmp, a, canonicalEmpId);

  const secondmentsByEmp = new Map();
  for (const sec of state.secondments || []) addItemToEmpBucket(secondmentsByEmp, sec, canonicalEmpId);

  const loansByEmp = new Map();
  for (const l of state.loans || []) addItemToEmpBucket(loansByEmp, l, canonicalEmpId);

  const lateIncidentsByEmp = new Map();
  for (const inc of state.lateIncidents || []) addItemToEmpBucket(lateIncidentsByEmp, inc, canonicalEmpId);

  const rostersByEmp = new Map();
  for (const r of state.rosters || []) addItemToEmpBucket(rostersByEmp, r, canonicalEmpId);

  // Pre-partition requests/leaves/permissions/swaps by employee
  const reqBucketsByEmp = new Map();
  const ingestReqList = (list, sourceKind) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;
      const empKeys = collectRequestKeysForBucket(item, canonicalEmpId);
      empKeys.forEach((k) => {
        const bucket = getOrCreateReqBucket(reqBucketsByEmp, k);
        classifyAndAddRequestToBucket(bucket, item, sourceKind);
      });
    }
  };
  ingestReqList(state.requests, 'requests');
  ingestReqList(state.leaveRequests, 'leaveRequests');
  ingestReqList(state.leaveHistory, 'leaveHistory');
  ingestReqList(state.permissions, 'permissions');
  ingestReqList(state.permissionRequests, 'permissions');
  ingestReqList(state.employeePermissions, 'permissions');
  ingestReqList(state.shiftSwaps, 'shiftSwaps');

  return {
    _isPayrollPartition: true,
    monthStr: monthStr ? String(monthStr).slice(0, 7) : null,
    targetBranchId: options.targetBranchId || null,
    cycleStart: range?.startDate || null,
    cycleEnd: range?.endDate || null,
    dayDates,
    dateToSlot,
    empByKey,
    canonicalEmpId,
    branchLookup,
    deletedIdsSet,
    cancelledReqIdsSet,
    cancelledLeaveSigsByEmp,
    shiftsByEmp,
    shiftsByEmpDate,
    adjustmentsByEmp,
    secondmentsByEmp,
    loansByEmp,
    lateIncidentsByEmp,
    rostersByEmp,
    reqBucketsByEmp,
    // Shared per-partition memo maps
    resolvedRosterMemo: new Map(),
    dayScheduleMemo: new Map(),
    schedShiftMemo: new Map(),
    shiftMetricsMemo: new WeakMap(),
    approvedLeavesMemo: new Map(),
    unifiedLoansMemo: new Map()
  };
}

/**
 * ⚡ استخراج بيانات مصفوفة لموظف بالاعتماد على partition بأسلوب O(1) مع إزالة التكرار
 */
export function getPartitionedEmpItems(map, empOrId, fallbackId = null) {
  if (!map) return [];
  const k1 = typeof empOrId === 'object' && empOrId !== null
    ? (empOrId.id !== undefined && empOrId.id !== null ? String(empOrId.id).trim() : (fallbackId ? String(fallbackId).trim() : ''))
    : (empOrId !== undefined && empOrId !== null ? String(empOrId).trim() : (fallbackId ? String(fallbackId).trim() : ''));
  const k2 = typeof empOrId === 'object' && empOrId !== null && empOrId.code !== undefined && empOrId.code !== null
    ? String(empOrId.code).trim()
    : '';
  const l1 = k1 ? (map.get(k1) || []) : [];
  const l2 = (k2 && k2 !== k1) ? (map.get(k2) || []) : [];
  if (l1.length > 0 && l2.length === 0) return l1;
  if (l2.length > 0 && l1.length === 0) return l2;
  if (l1.length === 0 && l2.length === 0) return [];
  const seenObj = new Set();
  const seenIds = new Set();
  const res = [];
  for (let i = 0; i < l1.length; i++) {
    const it = l1[i];
    if (!it) continue;
    seenObj.add(it);
    if (it.id) seenIds.add(String(it.id));
    res.push(it);
  }
  for (let i = 0; i < l2.length; i++) {
    const it = l2[i];
    if (!it || seenObj.has(it)) continue;
    if (it.id && seenIds.has(String(it.id))) continue;
    seenObj.add(it);
    if (it.id) seenIds.add(String(it.id));
    res.push(it);
  }
  return res;
}

/**
 * ⚡ تقليم حزمة البيانات قبل إرسالها إلى Web Worker (Cycle-Scoped Pruning + Heavy Field Stripping)
 * يقلّص زمن Structured Clone وحجم الذاكرة بنسبة 70%-90% في قواعد البيانات متعددة الشهور.
 */
export function pruneStateForPayrollCycle(state, monthStr = null) {
  if (!state || typeof state !== 'object') return state;

  const orgSettings = state.orgSettings || {};
  const { range } = buildCycleDayDatesList(monthStr, orgSettings);
  const winStart = range?.startDate ? addDaysIso(range.startDate, -2) : null;
  const winEnd = range?.endDate ? addDaysIso(range.endDate, 2) : null;

  const inCycleWindow = (dStr) => {
    if (!winStart || !winEnd) return true;
    if (!dStr) return true;
    const clean = String(dStr).slice(0, 10);
    return clean >= winStart && clean <= winEnd;
  };

  const lightweightEmployees = (state.employees || []).map((e) => stripHeavyFields(e, HEAVY_EMP_FIELDS));

  const prunedShifts = [];
  for (const s of state.shifts || []) {
    if (!s) continue;
    if (winStart && winEnd && s.date && !inCycleWindow(s.date)) continue;
    prunedShifts.push(stripHeavyFields(s, HEAVY_EVENT_FIELDS));
  }

  const prunedLateIncidents = [];
  for (const inc of state.lateIncidents || []) {
    if (!inc) continue;
    if (winStart && winEnd && inc.date && !inCycleWindow(inc.date)) continue;
    prunedLateIncidents.push(inc);
  }

  const prunedAdjustments = [];
  for (const adj of state.adjustments || []) {
    if (!adj) continue;
    if (winStart && winEnd && adj.date && !inCycleWindow(adj.date)) continue;
    prunedAdjustments.push(adj);
  }

  const prunedRequests = [];
  for (const r of state.requests || []) {
    if (!r) continue;
    const t = String(r.type || r.subType || '').toLowerCase();
    // Preserve loans/meds/objections/roster edits regardless of createdAt date; prune pure dated punch/late items outside window
    const isAlwaysNeededType =
      t === 'loan' ||
      t === 'advance' ||
      t === 'meds' ||
      t === 'credit_medicine' ||
      t === 'penalty_objection' ||
      t === 'objection' ||
      t === 'roster_update' ||
      t === 'roster_edit' ||
      t === 'shift_adjustment' ||
      t === 'shift_swap' ||
      t === 'swap' ||
      t === 'variable_schedule' ||
      isLeaveRequestItem(r);

    if (!isAlwaysNeededType && winStart && winEnd) {
      const sD = toCleanDateOnly(r.date || r.startDate || r.targetDate);
      const eD = toCleanDateOnly(r.endDate || r.date || r.startDate);
      if (sD && eD && (eD < winStart || sD > winEnd)) continue;
    } else if (isLeaveRequestItem(r) && winStart && winEnd) {
      const sD = toCleanDateOnly(r.startDate || r.date);
      const eD = toCleanDateOnly(r.endDate || r.date) || sD;
      if (sD && eD && (eD < winStart || sD > winEnd)) continue;
    }
    prunedRequests.push(stripHeavyFields(r, HEAVY_EVENT_FIELDS));
  }

  const slimOrgSettings = {
    payrollPeriodType: orgSettings.payrollPeriodType,
    payrollPayoutStartDay: orgSettings.payrollPayoutStartDay,
    payrollPayoutEndDay: orgSettings.payrollPayoutEndDay,
    payrollPayoutDay: orgSettings.payrollPayoutDay,
    payrollPayoutStartTime: orgSettings.payrollPayoutStartTime,
    payrollPayoutEndTime: orgSettings.payrollPayoutEndTime,
    payrollCustomFrom: orgSettings.payrollCustomFrom,
    payrollCustomTo: orgSettings.payrollCustomTo,
    payrollPeriodFrozen: orgSettings.payrollPeriodFrozen,
    isPeriodFrozen: orgSettings.isPeriodFrozen,
    latePenaltyPolicy: orgSettings.latePenaltyPolicy,
    latePolicy: orgSettings.latePolicy,
    leaveFinancialPolicies: orgSettings.leaveFinancialPolicies,
    jobs: orgSettings.jobs,
    jobsList: orgSettings.jobsList
  };

  return {
    employees: lightweightEmployees,
    branches: state.branches || [],
    jobs: state.jobs,
    shifts: prunedShifts,
    requests: prunedRequests,
    leaveRequests: state.leaveRequests || [],
    leaveHistory: state.leaveHistory || [],
    permissions: state.permissions || [],
    permissionRequests: state.permissionRequests || [],
    employeePermissions: state.employeePermissions || [],
    shiftSwaps: state.shiftSwaps || [],
    adjustments: prunedAdjustments,
    lateIncidents: prunedLateIncidents,
    loans: state.loans || [],
    secondments: state.secondments || [],
    rosters: state.rosters || [],
    _deletedIds: state._deletedIds || [],
    latePenaltyPolicy: state.latePenaltyPolicy,
    latePolicy: state.latePolicy,
    bylaws: state.bylaws ? { latePenaltyPolicy: state.bylaws.latePenaltyPolicy } : undefined,
    orgSettings: slimOrgSettings
  };
}

function serializeFixedCfg(cfg) {
  if (!cfg || typeof cfg !== 'object') return '';
  return [
    cfg.logicType || '',
    cfg.monthlyBaseSalary ?? '',
    cfg.workDaysPerMonth ?? '',
    cfg.workHoursPerDay ?? '',
    cfg.breakHoursPerDay ?? cfg.breakHours ?? '',
    cfg.enableLatePenaltyPolicy ? '1' : '0',
    cfg.countLeavesInFixedFull === false ? '0' : '1',
    cfg.requireMinHoursThreshold ? '1' : '0',
    cfg.thresholdMode || '',
    cfg.thresholdValue ?? '',
    cfg.graceMinutes ?? '',
    cfg.effectiveFromCycle || ''
  ].join(':');
}

function serializeWageHistory(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return list
    .map((wh) => `${wh?.effectiveFromCycle || ''}:${wh?.wageMode || ''}:${wh?.salary ?? wh?.baseSalary ?? ''}:${wh?.workDaysPerMonth ?? ''}:${wh?.workHoursPerDay ?? ''}:${wh?.breakHours ?? ''}:${serializeFixedCfg(wh?.fixedSalaryConfig)}:${wh?.updatedAt || ''}`)
    .join(';');
}

/**
 * ⚡ بصمات محتوى مستقرة (Content-Based Signatures) لمنع إلغاء الـ Worker على تغييرات المراجع الوهمية
 */
export function computePayrollStabilitySignatures(state, monthStr = null) {
  const rosters = state?.rosters || [];
  let rUpdatedAcc = 0;
  let rSchedLen = 0;
  for (let i = 0; i < rosters.length; i++) {
    const r = rosters[i];
    if (!r) continue;
    const tStr = String(r.updatedAt || r.approvedAt || r.createdAt || '');
    for (let c = 0; c < tStr.length; c++) rUpdatedAcc = ((rUpdatedAcc << 5) - rUpdatedAcc + tStr.charCodeAt(c)) | 0;
    if (r.schedule && typeof r.schedule === 'object') rSchedLen += Object.keys(r.schedule).length;
  }
  const rostersSig = `${rosters.length}_${rSchedLen}_${rUpdatedAcc}`;

  const secs = state?.secondments || [];
  let sAcc = 0;
  for (let i = 0; i < secs.length; i++) {
    const sec = secs[i];
    if (!sec) continue;
    sAcc += (parseFloat(sec.secondmentAllowance || sec.allowance || 0) || 0) + (sec.status === 'ACTIVE' ? 1000 : 1);
  }
  const secondmentsSig = `${secs.length}_${sAcc.toFixed(1)}`;

  const os = state?.orgSettings || {};
  const lp = state?.latePenaltyPolicy || state?.bylaws?.latePenaltyPolicy || os.latePenaltyPolicy || os.latePolicy || {};
  const frozenInfo = monthStr ? os.payrollPeriodFrozen?.[monthStr] : null;
  const lpTiersSig = Array.isArray(lp?.tiers)
    ? lp.tiers.map((t) => `${t?.id || ''}:${(t?.penalties || []).map((p) => `${p?.occurrence || ''}=${p?.deductionMinutes ?? 0}`).join(',')}`).join(';')
    : '';
  const orgPayrollSig = [
    os.payrollPeriodType || 'cycle',
    os.payrollPayoutStartDay ?? 21,
    os.payrollPayoutEndDay ?? os.payrollPayoutDay ?? 20,
    os.payrollPayoutStartTime || '00:00',
    os.payrollPayoutEndTime || '03:00',
    os.payrollCustomFrom || '',
    os.payrollCustomTo || '',
    frozenInfo?.isFrozen ? '1' : '0',
    lp?.enabled === false ? '0' : '1',
    lp?.graceMinutes ?? lp?.grace ?? '',
    lpTiersSig,
    JSON.stringify(os.leaveFinancialPolicies || {})
  ].join(':');

  const emps = state?.employees || [];
  let empSalaryAcc = 0;
  let empPolicyHash = 0;
  for (let i = 0; i < emps.length; i++) {
    const e = emps[i];
    if (!e) continue;
    empSalaryAcc += (parseFloat(e.salary) || 0) + (parseFloat(e.dailyAllowanceAmount) || 0) + (parseFloat(e.managementAllowance) || 0) + (parseFloat(e.transportAllowance) || 0) + (parseFloat(e.fixedSalaryConfig?.monthlyBaseSalary) || 0);
    const branchesSig = Array.isArray(e.branchesDetails)
      ? e.branchesDetails.map((b) => {
          const al = b?.allowances;
          const alSig = al ? `${al.hasExplicitConfig ? 1 : 0}:${al.transportAllowance ?? 0}:${al.managementAllowance ?? 0}:${al.dailyAllowanceAmount ?? 0}:${al.extraAllowance ?? 0}` : '';
          return `${b?.branchId || ''}:${b?.wageMode || ''}:${b?.salary ?? ''}:${b?.workDaysPerMonth ?? ''}:${b?.workHoursPerDay ?? ''}:${b?.breakHours ?? ''}:${b?.hireDate || ''}:${b?.terminationDate || ''}:${b?.explicitZeroSalary ? 1 : 0}:${alSig}:${serializeFixedCfg(b?.fixedSalaryConfig)}:${serializeWageHistory(b?.wageHistory)}`;
        }).join(',')
      : '';
    const archivedSig = Array.isArray(e.archivedBranchesDetails)
      ? e.archivedBranchesDetails.map((ad) => `${ad?.branchId || ''}:${ad?.wageMode || ''}:${ad?.salary ?? ''}:${ad?.terminationDate || ''}:${serializeFixedCfg(ad?.fixedSalaryConfig)}:${serializeWageHistory(ad?.wageHistory)}`).join(',')
      : '';
    const pStr = `${e.wageMode || ''}|${serializeFixedCfg(e.fixedSalaryConfig)}|${serializeWageHistory(e.wageHistory)}|${e.hireDate || e.hiring_date || e.contractStartDate || ''}|${e.terminationDate || e.resignationDate || ''}|${branchesSig}|${archivedSig}`;
    for (let c = 0; c < pStr.length; c++) empPolicyHash = ((empPolicyHash << 5) - empPolicyHash + pStr.charCodeAt(c)) | 0;
  }
  const employeesSig = `${emps.length}_${empSalaryAcc.toFixed(1)}_${empPolicyHash}`;

  return { rostersSig, secondmentsSig, orgPayrollSig, employeesSig };
}

/**
 * ⚡ Structure 3: بصمة التغييرات الذرية على مستوى الموظف الفردي (Dirty-Employee Incremental Cache)
 * أي تعديل في بصمة/سلفة/جزاء لموظف واحد يغيّر بصمته وحده فقط دون الـ 29 موظفاً الآخرين.
 */
export function computeEmployeeDataHash(empId, state, partition = null, monthStr = null, targetBranchId = null) {
  if (!empId || !state) return '';
  const p = partition || state._payrollPartition;
  const eIdStr = String(empId).trim();
  const emp = p ? p.empByKey.get(eIdStr) : (state.employees || []).find((e) => e && (String(e.id) === eIdStr || String(e.code) === eIdStr));
  if (!emp) return `missing_${eIdStr}`;

  const shifts = p ? getPartitionedEmpItems(p.shiftsByEmp, emp, eIdStr) : [];
  const incs = p ? getPartitionedEmpItems(p.lateIncidentsByEmp, emp, eIdStr) : [];
  const adjs = p ? getPartitionedEmpItems(p.adjustmentsByEmp, emp, eIdStr) : [];
  const loans = p ? getPartitionedEmpItems(p.loansByEmp, emp, eIdStr) : [];
  const secs = p ? getPartitionedEmpItems(p.secondmentsByEmp, emp, eIdStr) : [];
  const rosters = p ? getPartitionedEmpItems(p.rostersByEmp, emp, eIdStr) : [];
  const bucket = p ? (p.reqBucketsByEmp.get(String(emp.id)) || p.reqBucketsByEmp.get(String(emp.code || ''))) : null;
  const reqs = bucket ? bucket.all : [];
  const leaves = bucket ? bucket.leaves : [];

  let h = 2166136261;
  const mix = (str) => {
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };

  mix(`${emp.id}|${emp.code}|${emp.salary}|${emp.rate}|${emp.branchId}|${emp.workDaysPerMonth}|${emp.workHoursPerDay}|${emp.breakHours}|${emp.noMonthlySchedule}|${emp.dailyAllowanceAmount}|${emp.managementAllowance}|${emp.transportAllowance}|${emp.extraAllowance}|${emp.wageMode || ''}|${emp.hireDate || emp.hiring_date || emp.contractStartDate || ''}|${emp.terminationDate || emp.resignationDate || ''}|${serializeFixedCfg(emp.fixedSalaryConfig)}|${serializeWageHistory(emp.wageHistory)}|${monthStr || ''}|${targetBranchId || 'all'}`);
  if (Array.isArray(emp.branchesDetails)) {
    for (const bd of emp.branchesDetails) {
      if (bd) {
        const al = bd.allowances;
        const alSig = al ? `${al.hasExplicitConfig ? 1 : 0}:${al.transportAllowance ?? 0}:${al.managementAllowance ?? 0}:${al.dailyAllowanceAmount ?? 0}:${al.extraAllowance ?? 0}` : '';
        mix(`${bd.branchId}:${bd.salary}:${bd.workHoursPerDay}:${bd.workDaysPerMonth}:${bd.breakHours}:${bd.isResigned}:${bd.status}:${bd.wageMode || ''}:${bd.hireDate || ''}:${bd.terminationDate || ''}:${alSig}:${serializeFixedCfg(bd.fixedSalaryConfig)}:${serializeWageHistory(bd.wageHistory)}`);
      }
    }
  }
  if (Array.isArray(emp.archivedBranchesDetails)) {
    for (const ad of emp.archivedBranchesDetails) {
      if (ad) mix(`${ad.branchId}:${ad.salary}:${ad.terminationDate}:${ad.payrollGraceCycle}:${ad.wageMode || ''}:${serializeFixedCfg(ad.fixedSalaryConfig)}`);
    }
  }

  for (const s of shifts) {
    mix(`${s.id}|${s.date}|${s.timeIn}|${s.timeOut}|${s.breakHours}|${s.status}|${s.overtimeStatus}|${s.latePenaltyExempt}|${s.latePenaltyWaived}|${s.penaltyAmount}|${s.fixedHoursApprovalStatus || ''}|${s.fixedHoursDeficitReason || ''}|${s.fixedStrictLateMinutes ?? ''}|${s.fixedStrictEarlyMinutes ?? ''}|${s.updatedAt}`);
  }
  for (const inc of incs) {
    mix(`${inc.id}|${inc.date}|${inc.status}|${inc.waived}|${inc.isCancelled}|${inc.isReactivated}|${inc.deductionMinutes}|${inc.penaltyAmount}|${inc.decisionRevision}`);
  }
  for (const a of adjs) mix(`${a.id}|${a.date}|${a.type}|${a.amount}|${a.branchId}`);
  for (const l of loans) {
    const schedSig = Array.isArray(l.installmentSchedule)
      ? l.installmentSchedule.map((e) => `${e?.dueMonth || ''}:${e?.status || ''}:${e?.paidAmount || 0}`).join(',')
      : '';
    mix(`${l.id}|${l.amount}|${l.paidAmount}|${l.status}|${l.paymentsHistory?.length || 0}|${l.dueMonth || ''}|${l.firstInstallmentMonth || ''}|${l.startMonth || ''}|${l.scheduleUpdatedAt || ''}|${l.deferralsLog?.length || 0}|${schedSig}`);
  }
  for (const r of reqs) {
    const reqSchedSig = Array.isArray(r.installmentSchedule)
      ? r.installmentSchedule.map((e) => `${e?.dueMonth || ''}:${e?.status || ''}:${e?.paidAmount || 0}`).join(',')
      : '';
    mix(`${r.id}|${r.type}|${r.status}|${r.adminApproved}|${r.adminRejected ? '1' : '0'}|${r.isCancelled}|${r.date || r.targetDate || ''}|${r.shiftId || ''}|${r.amount}|${r.paidAmount}|${r.decisionRevision}|${r.dueMonth || ''}|${r.firstInstallmentMonth || ''}|${r.startMonth || ''}|${r.scheduleUpdatedAt || ''}|${r.deferralsLog?.length || 0}|${reqSchedSig}`);
  }
  for (const lv of leaves) mix(`${lv.id}|${lv.startDate}|${lv.endDate}|${lv.status}|${lv.isCancelled}|${lv.leaveType}`);
  for (const sec of secs) mix(`${sec.id}|${sec.status}|${sec.startDate}|${sec.endDate}|${sec.secondmentAllowance}|${sec.hourlyRate}`);
  for (const ros of rosters) mix(`${ros.id}|${ros.month}|${ros.status}|${ros.updatedAt || ros.approvedAt || ''}`);

  const os = state.orgSettings || {};
  const lp = state.latePenaltyPolicy || state.bylaws?.latePenaltyPolicy || os.latePenaltyPolicy || os.latePolicy || {};
  const lpSig = Array.isArray(lp?.tiers)
    ? `${lp.enabled !== false ? '1' : '0'}:${lp.tiers.map((t) => `${t?.id || ''}=${(t?.penalties || []).map((p) => p?.deductionMinutes ?? 0).join(',')}`).join(';')}`
    : '';
  mix(`${os.payrollPeriodType}|${os.payrollPayoutStartDay}|${os.payrollPayoutEndDay}|${os.payrollCustomFrom}|${os.payrollCustomTo}|${lpSig}`);

  return (h >>> 0).toString(36);
}

/**
 * ⚡ Structure 2: بناء شبكة 31 يوماً ثنائية التمثيل (Typed-Array Bitmask) لموظف خلال الدورة
 */
export function buildEmployeeCycleDayGrid(emp, partition, state, targetBranchId = null) {
  if (!emp || !partition) return null;
  const len = partition.dayDates.length;
  const flags = new Uint8Array(len);
  const workedMins = new Uint16Array(len);
  const scheduledMins = new Uint16Array(len);
  const otApprovedMins = new Uint16Array(len);
  const lateMins = new Uint16Array(len);

  const shiftsMap = partition.shiftsByEmpDate.get(String(emp.id)) ||
    (emp.code ? partition.shiftsByEmpDate.get(String(emp.code)) : null);

  const bucket = partition.reqBucketsByEmp.get(String(emp.id)) ||
    (emp.code ? partition.reqBucketsByEmp.get(String(emp.code)) : null);

  if (shiftsMap) {
    for (let i = 0; i < len; i++) {
      const dateStr = partition.dayDates[i];
      const dayShifts = shiftsMap.get(dateStr);
      if (dayShifts && dayShifts.length > 0) {
        const hasValid = dayShifts.some((s) => s && !s.isCancelled && s.status !== 'cancelled' && !s.isRejectedPhoto && s.status !== 'rejected_photo');
        if (hasValid) flags[i] |= DAY_FLAG.HAS_SHIFT;
        if (dayShifts.some((s) => s && (s.latePenaltyExempt || s.latePenaltyWaived))) {
          flags[i] |= DAY_FLAG.PENALTY_WAIVED;
        }
      }
      if (bucket?.permissionsByDate?.has(dateStr)) {
        const dayPerms = bucket.permissionsByDate.get(dateStr);
        if (dayPerms.some((p) => p && (p.status === 'approved' || p.adminApproved || p.branchApproved) && !p.isCancelled && p.status !== 'rejected')) {
          flags[i] |= DAY_FLAG.HAS_PERMISSION;
        }
      }
    }
  }

  // Mark secondment days in grid
  const empSecs = getPartitionedEmpItems(partition.secondmentsByEmp, emp);
  for (const sec of empSecs) {
    if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') continue;
    if (sec.status !== 'ACTIVE' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED') continue;
    if (targetBranchId && sec.targetBranchId && String(sec.targetBranchId) !== String(targetBranchId)) continue;
    const sD = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
    const eD = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
    for (let i = 0; i < len; i++) {
      const d = partition.dayDates[i];
      if ((!sD || d >= sD) && (!eD || d <= eD)) {
        flags[i] |= DAY_FLAG.IS_SECONDMENT;
      }
    }
  }

  // Mark leave days in grid
  if (bucket && bucket.leaves.length > 0) {
    for (const lv of bucket.leaves) {
      if (!lv || lv.isCancelled || lv.status === 'cancelled' || lv.status === 'rejected') continue;
      if (lv.status !== 'approved' && !lv.adminApproved) continue;
      const isUnpaid = lv.leaveType === 'unpaid' || lv.type === 'unpaid_leave' || lv.isUnpaid === true;
      const sD = String(lv.startDate || lv.date || '').slice(0, 10);
      const eD = String(lv.endDate || lv.date || sD).slice(0, 10);
      if (!sD) continue;
      for (let i = 0; i < len; i++) {
        const d = partition.dayDates[i];
        if (d >= sD && d <= eD) {
          flags[i] |= isUnpaid ? DAY_FLAG.HAS_UNPAID_LEAVE : DAY_FLAG.HAS_PAID_LEAVE;
        }
      }
    }
  }

  return {
    dayDates: partition.dayDates,
    dateToSlot: partition.dateToSlot,
    flags,
    workedMins,
    scheduledMins,
    otApprovedMins,
    lateMins
  };
}
