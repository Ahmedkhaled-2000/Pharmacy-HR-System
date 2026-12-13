/**
 * src/utils/attendanceIndexEngine.js
 * ⚡ محرك هياكل البيانات عالية السرعة لنافذة سجل البصمات (EmployeeAttendancePartition + Cycle LRU + Row ViewModels)
 *
 * يحوّل:
 * 1. البحث والتجميع من O(AllShifts + K²) إلى O(EmpShifts) وفهرسة الشهور بـ Map<cycleMonth, Shift[]> في O(1).
 * 2. حساب تفاصيل الصفوف (الساعات، الإضافي، الأذونات، الانتداب، الأسعار، الملاحظات) مرة واحدة في useMemo بدلاً من إعادة حسابها أثناء Render.
 * 3. بناء Partition معزول على مستوى الموظف متوافق مع buildCycleDataPartition لتسريع buildCycleAttendanceTimeline و getShiftHoursMetrics في O(1).
 */

import { buildCycleDataPartition } from './payrollPartitionEngine.js';
import { getPayrollMonthForDate } from './periodEngine.js';
import { getShiftHoursMetrics, isApprovedPermissionForDate } from './latePenaltyEngine.js';
import { getAuthoritativeEmployeeRates } from './unifiedPayrollEngine.js';
import { isBranchMatch } from './branchMatcher.js';
import {
  arabicWeekday,
  getPunchMethodDetails,
  isShiftManualPunch,
  getShiftStartEpoch
} from './formatters.js';

export function buildBranchesIndexMap(branches = []) {
  const byKey = new Map();
  const list = Array.isArray(branches) ? branches : [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!b || typeof b !== 'object') continue;
    if (b.id !== undefined && b.id !== null) byKey.set(String(b.id), b);
    if (b.branchId !== undefined && b.branchId !== null) byKey.set(String(b.branchId), b);
    if (b.code !== undefined && b.code !== null) byKey.set(String(b.code), b);
    if (b.branchCode !== undefined && b.branchCode !== null) byKey.set(String(b.branchCode), b);
    if (b.name) byKey.set(`name:${String(b.name).trim().toLowerCase()}`, b);
  }
  return byKey;
}

export function resolveBranchCanonicalKeyFast(shift, branchesByKey) {
  if (!shift) return 'default';
  if (shift.branchId !== undefined && shift.branchId !== null && shift.branchId !== '') {
    const b = branchesByKey?.get(String(shift.branchId));
    if (b?.id) return String(b.id);
    return String(shift.branchId);
  }
  if (shift.branchName) {
    const b = branchesByKey?.get(`name:${String(shift.branchName).trim().toLowerCase()}`);
    if (b?.id) return String(b.id);
    return String(shift.branchName).trim();
  }
  return 'default';
}

export function resolveBranchNameFast(bId, branchesByKey, fallbackName = '') {
  if (!bId) return fallbackName || '';
  const b = branchesByKey?.get(String(bId));
  if (b?.name) return b.name;
  return fallbackName || `فرع ${bId}`;
}

/**
 * التحقق السريع من انتماء العنصر للموظف باستخدام Set مفاتيح الموظف
 */
function buildEmpKeysSet(employee) {
  const keys = new Set();
  if (!employee) return keys;
  if (employee.id !== undefined && employee.id !== null && employee.id !== '') keys.add(String(employee.id).trim());
  if (employee.code !== undefined && employee.code !== null && employee.code !== '') keys.add(String(employee.code).trim());
  return keys;
}

function itemMatchesEmp(item, empKeys) {
  if (!item || typeof item !== 'object' || empKeys.size === 0) return false;
  const candidates = [
    item.employeeId,
    item.empId,
    item.employeeCode,
    item.empCode,
    item.requesterId,
    item.requesterEmpId,
    item.requesterEmpCode,
    item.targetEmployeeId,
    item.targetEmpCode,
    item.peerEmployeeId
  ];
  for (let i = 0; i < candidates.length; i++) {
    const v = candidates[i];
    if (v !== undefined && v !== null && v !== '' && empKeys.has(String(v).trim())) {
      return true;
    }
  }
  return false;
}

/**
 * إزالة التكرار الخطية O(K) لبصمات نفس الفرع واليوم بدلاً من الحلقة المزدوجة O(K²)
 */
export function deduplicateShiftsLinear(rawShifts = [], branchesByKey) {
  const map = new Map();
  const slotMap = new Map(); // canonicalBranch|date|timeIn5 -> canonical mapKey

  const pickBetter = (existing, incoming) => {
    if (incoming.isLiveActive && !existing.isLiveActive) return incoming;
    if (!incoming.isLiveActive && existing.isLiveActive) return existing;

    const pIsManual = Boolean(incoming.isManual || incoming.manualPunch || incoming.adminApproved || incoming.editedByAdmin);
    const exIsManual = Boolean(existing.isManual || existing.manualPunch || existing.adminApproved || existing.editedByAdmin);
    if (pIsManual && !exIsManual) return incoming;
    if (!pIsManual && exIsManual) return existing;

    const pRev = Number(incoming.decisionRevision || 0);
    const exRev = Number(existing.decisionRevision || 0);
    if (pRev !== exRev) return pRev > exRev ? incoming : existing;

    const pHasOut = Boolean(incoming.timeOut && incoming.timeOut !== '—' && incoming.timeOut !== '' && incoming.timeOut !== 'غير مسجل' && incoming.timeOut !== 'قيد العمل الآن');
    const exHasOut = Boolean(existing.timeOut && existing.timeOut !== '—' && existing.timeOut !== '' && existing.timeOut !== 'غير مسجل' && existing.timeOut !== 'قيد العمل الآن');
    if (pHasOut && !exHasOut) return incoming;
    if (!pHasOut && exHasOut) return existing;

    const pHrs = parseFloat(incoming.actualWorkedHours || incoming.hours || 0);
    const exHrs = parseFloat(existing.actualWorkedHours || existing.hours || 0);
    if (pHrs > exHrs) return incoming;
    return existing;
  };

  for (let i = 0; i < rawShifts.length; i++) {
    const p = rawShifts[i];
    if (!p || !p.date) continue;
    const bKey = resolveBranchCanonicalKeyFast(p, branchesByKey);
    const pInPrefix = p.timeIn ? String(p.timeIn).slice(0, 5) : '';
    const idKey = p.id ? `id_${p.id}` : '';
    const slotKey = (bKey !== 'default' && pInPrefix) ? `${bKey}|${p.date}|${pInPrefix}` : '';

    let matchedKey = null;
    if (idKey && map.has(idKey)) {
      matchedKey = idKey;
    } else if (slotKey && slotMap.has(slotKey)) {
      matchedKey = slotMap.get(slotKey);
    }

    if (!matchedKey) {
      const canonicalKey = idKey || slotKey || `row_${i}_${p.date}`;
      map.set(canonicalKey, p);
      if (slotKey) slotMap.set(slotKey, canonicalKey);
    } else {
      const winner = pickBetter(map.get(matchedKey), p);
      map.set(matchedKey, winner);
      if (slotKey && !slotMap.has(slotKey)) slotMap.set(slotKey, matchedKey);
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const dateA = String(a?.date || '').trim();
    const dateB = String(b?.date || '').trim();
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    if (a?.isLiveActive && !b?.isLiveActive) return -1;
    if (!a?.isLiveActive && b?.isLiveActive) return 1;
    const aManual = Boolean(a?.isManual || a?.manualPunch || a?.adminApproved);
    const bManual = Boolean(b?.isManual || b?.manualPunch || b?.adminApproved);
    if (aManual && !bManual) return -1;
    if (!aManual && bManual) return 1;
    return String(b?.timeIn || '').localeCompare(String(a?.timeIn || ''));
  });
}

function isShiftValidForDisplay(p) {
  if (!p) return false;
  if (p.status === 'cancelled' || p.isCancelled) return false;
  const isRejectedPhoto = p.isRejectedPhoto || p.status === 'rejected_photo' || (typeof p.statusLabel === 'string' && p.statusLabel.includes('رفض الصورة'));
  const isOvertimeOnlyRejection = p.rejectedOvertime === true || (typeof p.statusLabel === 'string' && (p.statusLabel.includes('إضافي مرفوض') || p.statusLabel.includes('حضور معتمد')));
  if (
    !isRejectedPhoto &&
    !isOvertimeOnlyRejection &&
    (p.status === 'rejected' || p.rejected || (typeof p.statusLabel === 'string' && (p.statusLabel.includes('ملغي') || p.statusLabel.includes('بصمة ملغاة') || p.statusLabel === 'مرفوض')))
  ) {
    return false;
  }
  return true;
}

/**
 * بناء مخزن فهرسة الموظف الواحد في O(N) عند تغير الموظف أو مصفوفات الحالة
 */
export function buildEmployeeAttendancePartition(employee, state, extraHistoricalShifts = []) {
  if (!employee || !state) return null;

  const empKeys = buildEmpKeysSet(employee);
  const branchesByKey = buildBranchesIndexMap(state.branches || []);
  const orgSettings = state.orgSettings || {};

  // تصفية كافة المصفوفات على مستوى الموظف فقط مرة واحدة
  const rawShiftsMap = new Map();
  const ingestShift = (s) => {
    if (!isShiftValidForDisplay(s) || !itemMatchesEmp(s, empKeys)) return;
    if (s.id) {
      const k = String(s.id);
      const prev = rawShiftsMap.get(k);
      if (!prev || Number(s.decisionRevision || 0) >= Number(prev.decisionRevision || 0)) {
        rawShiftsMap.set(k, s);
      }
    } else {
      rawShiftsMap.set(`noid_${rawShiftsMap.size}`, s);
    }
  };
  for (const s of state.shifts || []) ingestShift(s);
  for (const s of extraHistoricalShifts || []) ingestShift(s);

  const empShiftsAll = Array.from(rawShiftsMap.values());
  const empRequestsAll = (state.requests || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empLeaveRequests = (state.leaveRequests || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empLeaveHistory = (state.leaveHistory || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empPermissions = (state.permissions || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empPermissionRequests = (state.permissionRequests || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empUnifiedPerms = (state.employeePermissions || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empShiftSwaps = (state.shiftSwaps || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empSecondments = (state.secondments || []).filter((r) => itemMatchesEmp(r, empKeys));
  const empLateIncidents = (state.lateIncidents || []).filter((r) => itemMatchesEmp(r, empKeys));

  // فهرسة الطلبات حسب المعرف والتاريخ في O(1)
  const requestsById = new Map();
  const otReqsByDate = new Map();
  const penaltyReqsByDate = new Map();
  for (let i = 0; i < empRequestsAll.length; i++) {
    const r = empRequestsAll[i];
    if (!r) continue;
    if (r.id) requestsById.set(String(r.id), r);
    if (r.shiftId) requestsById.set(`shift:${r.shiftId}`, r);
    const dStr = String(r.date || r.targetDate || r.details?.shiftDate || '').slice(0, 10);
    if (!dStr) continue;
    if (r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي') {
      if (!otReqsByDate.has(dStr)) otReqsByDate.set(dStr, []);
      otReqsByDate.get(dStr).push(r);
    } else if (r.type === 'penalty' || r.type === 'جزاء' || r.type === 'خصم' || r.type === 'إنذار' || r.type === 'disciplinary') {
      if (!penaltyReqsByDate.has(dStr)) penaltyReqsByDate.set(dStr, []);
      penaltyReqsByDate.get(dStr).push(r);
    }
  }

  // فهرسة البصمات حسب دورة الرواتب وحسب التاريخ
  const shiftsByCycle = new Map();
  const shiftsByDate = new Map();
  for (let i = 0; i < empShiftsAll.length; i++) {
    const s = empShiftsAll[i];
    const dStr = String(s.date || '').slice(0, 10);
    if (!dStr) continue;
    if (!shiftsByDate.has(dStr)) shiftsByDate.set(dStr, []);
    shiftsByDate.get(dStr).push(s);

    const cycleMonth = s.payrollMonth || getPayrollMonthForDate(dStr, orgSettings);
    if (cycleMonth) {
      if (!shiftsByCycle.has(cycleMonth)) shiftsByCycle.set(cycleMonth, []);
      shiftsByCycle.get(cycleMonth).push(s);
    }
  }

  // بناء حالة مقلّمة على مستوى الموظف الواحد لربطها مباشرة مع buildCycleDataPartition
  const scopedStateBase = {
    ...state,
    employees: [employee],
    shifts: empShiftsAll,
    requests: empRequestsAll,
    leaveRequests: empLeaveRequests,
    leaveHistory: empLeaveHistory,
    permissions: empPermissions,
    permissionRequests: empPermissionRequests,
    employeePermissions: empUnifiedPerms,
    shiftSwaps: empShiftSwaps,
    secondments: empSecondments,
    lateIncidents: empLateIncidents
  };

  return {
    employee,
    empKeys,
    branchesByKey,
    empShiftsAll,
    shiftsByCycle,
    shiftsByDate,
    empRequestsAll,
    requestsById,
    otReqsByDate,
    penaltyReqsByDate,
    empSecondments,
    scopedStateBase
  };
}

/**
 * استرجاع بصمات الفترة وإثراؤها وإزالة تكرارها في O(K) بدلاً من مسح state.shifts بالكامل
 */
export function resolveEmployeePeriodPunches(partition, {
  modalMonth,
  modalFilterMode,
  customFrom,
  customTo,
  activePeriodFilter,
  activeShift,
  livePunch,
  todayStrNow,
  isSuppressedByLeave,
  activeElapsedHours
}) {
  if (!partition) return { rawMonthPunches: [], enrichedMonthPunches: [], monthPunches: [] };

  let candidateShifts = [];
  if (modalFilterMode === 'month' && modalMonth && (!customFrom && !customTo)) {
    // O(1) Cycle Bucket Lookup
    const bucket = partition.shiftsByCycle.get(modalMonth) || [];
    candidateShifts = bucket.filter((p) => activePeriodFilter(p.date));
  } else {
    candidateShifts = partition.empShiftsAll.filter((p) => activePeriodFilter(p.date));
  }

  const defaultSchedH = parseFloat(partition.employee?.workHoursPerDay || partition.employee?.workHours || 8);
  const nowMs = Date.now();

  const enrichedMonthPunches = candidateShifts.map((p) => {
    if (p.status === 'completed' || p.isCompleted) {
      const schedH = parseFloat(p.scheduledHours || defaultSchedH);
      let resolvedTimeOut = p.timeOut;
      if (!resolvedTimeOut || resolvedTimeOut === '—' || resolvedTimeOut === '' || resolvedTimeOut === 'قيد العمل الآن') {
        if (p.timeIn && p.timeIn !== '—') {
          const [inH, inM] = String(p.timeIn).split(':').map(Number);
          if (!isNaN(inH)) {
            const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
            resolvedTimeOut = `${String(Math.floor(outTotalMins / 60)).padStart(2, '0')}:${String(outTotalMins % 60).padStart(2, '0')}`;
          }
        }
      }
      return {
        ...p,
        isLiveActive: false,
        isStaleUnclosed: false,
        timeOut: resolvedTimeOut || '—',
        hours: (p.hours && p.hours > 0) ? p.hours : schedH,
        netHours: (p.netHours && p.netHours > 0) ? p.netHours : schedH,
        regularHours: (p.regularHours && p.regularHours > 0) ? p.regularHours : schedH,
        actualWorkedHours: (p.actualWorkedHours && p.actualWorkedHours > 0) ? p.actualWorkedHours : schedH,
        statusLabel: (p.statusLabel && !p.statusLabel.includes('قيد العمل')) ? p.statusLabel : 'حضور مكتمل'
      };
    }

    const hasTimeOut = Boolean(p.timeOut && p.timeOut !== '—' && p.timeOut !== '' && p.timeOut !== 'قيد العمل الآن');
    const pEpoch = getShiftStartEpoch(p);
    const isWithinSafetyValve = pEpoch > 0 && (nowMs - pEpoch < 20 * 3600 * 1000);
    const isLiveNow = !hasTimeOut && !isSuppressedByLeave && isWithinSafetyValve && (p.isLiveActive || p.date === todayStrNow);
    const isStaleUnclosed = !hasTimeOut && !isLiveNow;

    if (isLiveNow) {
      const isNight = Boolean(p.isOvernight || (p.date && p.date < todayStrNow));
      const liveElapsed = pEpoch > 0
        ? Math.max(0, Math.round(((nowMs - pEpoch) / 3600000) * 10) / 10)
        : activeElapsedHours;
      return {
        ...p,
        isLiveActive: true,
        isStaleUnclosed: false,
        isOvernight: isNight,
        timeOut: 'قيد العمل الآن',
        hours: p.hours || liveElapsed,
        netHours: p.netHours || liveElapsed
      };
    }

    if (isStaleUnclosed) {
      return {
        ...p,
        isLiveActive: false,
        isStaleUnclosed: true,
        timeOut: p.timeOut || 'غير مسجل'
      };
    }

    return {
      ...p,
      isLiveActive: false
    };
  });

  const alreadyHasLivePunch = enrichedMonthPunches.some(
    (p) => p.isLiveActive || (activeShift && p.date === activeShift.date && p.timeIn === activeShift.timeIn)
  );
  const rawMonthCombined = (livePunch && !alreadyHasLivePunch)
    ? [livePunch, ...enrichedMonthPunches]
    : enrichedMonthPunches;

  const monthPunches = deduplicateShiftsLinear(rawMonthCombined, partition.branchesByKey);
  return { rawMonthPunches: candidateShifts, enrichedMonthPunches, monthPunches };
}

/**
 * إنشاء حالة مزودة بـ _payrollPartition معزول على مستوى الموظف لتسريع calculateShiftMetrics و buildCycleAttendanceTimeline
 */
export function buildScopedPartitionedState(partition, targetMonth) {
  if (!partition?.scopedStateBase) return null;
  const payrollPart = buildCycleDataPartition(partition.scopedStateBase, targetMonth);
  return {
    ...partition.scopedStateBase,
    _payrollPartition: payrollPart
  };
}

function timeToMinsSimple(tStr) {
  if (!tStr || typeof tStr !== 'string' || !tStr.includes(':')) return null;
  const [h, m] = tStr.slice(0, 5).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

/**
 * حساب ميتاداتا تعدد الورديات في نفس اليوم والفرع ومؤشرات ورديات الفروع الأخرى (بدون أي أعباء أثناء Render)
 */
export function computeSameDayAndCrossBranchMeta(shiftsList = [], branchesByKey = null) {
  const metaMap = new Map();
  const list = (Array.isArray(shiftsList) ? shiftsList : []).filter((s) => s && s.status !== 'cancelled' && !s.isCancelled);
  if (list.length === 0) return metaMap;

  const byDate = new Map();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const dStr = String(s.date || '').slice(0, 10);
    if (!dStr) continue;
    if (!byDate.has(dStr)) byDate.set(dStr, []);
    byDate.get(dStr).push(s);
  }

  for (const [dStr, dateShifts] of byDate.entries()) {
    const byBranch = new Map();
    for (const s of dateShifts) {
      const bKey = resolveBranchCanonicalKeyFast(s, branchesByKey);
      if (!byBranch.has(bKey)) byBranch.set(bKey, []);
      byBranch.get(bKey).push(s);
    }

    for (const [bKey, bShifts] of byBranch.entries()) {
      const sorted = [...bShifts].sort((a, b) => String(a.timeIn || a.checkIn || '').localeCompare(String(b.timeIn || b.checkIn || '')));
      const otherBranchCoverageHints = [];
      for (const [otherBKey, otherShifts] of byBranch.entries()) {
        if (otherBKey === bKey) continue;
        for (const os of otherShifts) {
          otherBranchCoverageHints.push({
            branchId: os.branchId || otherBKey,
            branchName: resolveBranchNameFast(os.branchId, branchesByKey, os.branchName),
            timeIn: (os.timeIn || os.checkIn || '—').slice(0, 5),
            timeOut: (os.timeOut || os.checkOut || '—').slice(0, 5)
          });
        }
      }

      for (let idx = 0; idx < sorted.length; idx++) {
        const s = sorted[idx];
        let sameDaySiblingMeta = null;
        if (sorted.length >= 2) {
          const prev = idx > 0 ? sorted[idx - 1] : null;
          let gapHours = null;
          if (prev) {
            const pInM = timeToMinsSimple(prev.timeIn || prev.checkIn);
            const pOutM = timeToMinsSimple(prev.timeOut || prev.checkOut);
            const cInM = timeToMinsSimple(s.timeIn || s.checkIn);
            if (pOutM !== null && cInM !== null) {
              let effectivePrevOutM = pOutM;
              if (pInM !== null && pOutM <= pInM) effectivePrevOutM += 1440;
              let effectiveCurrInM = cInM;
              if (effectiveCurrInM < effectivePrevOutM) effectiveCurrInM += 1440;
              const diffM = effectiveCurrInM - effectivePrevOutM;
              if (diffM >= 0 && diffM <= 1440) {
                gapHours = Math.round((diffM / 60) * 100) / 100;
              }
            }
          }
          sameDaySiblingMeta = {
            order: idx + 1,
            total: sorted.length,
            prevTimeIn: prev ? (prev.timeIn || prev.checkIn || '—').slice(0, 5) : null,
            prevTimeOut: prev ? (prev.timeOut || prev.checkOut || '—').slice(0, 5) : null,
            gapHours
          };
        }
        const payload = { sameDaySiblingMeta, otherBranchCoverageHints };
        if (s.id) metaMap.set(String(s.id), payload);
        metaMap.set(`${dStr}_${(s.timeIn || s.checkIn || '').slice(0, 5)}`, payload);
      }
    }
  }

  return metaMap;
}

/**
 * حساب نموذج العرض الكامل لصف البصمة (Row ViewModel) مرة واحدة في useMemo بدلاً من Render Loop
 */
export function buildShiftRowViewModel(p, {
  partition,
  stateWithPartition,
  employee,
  getBranchRate,
  branchObjOverride = null,
  sameDayMetaMap = null
}) {
  const dateStr = p.date || new Date(p.timestamp || Date.now()).toISOString().slice(0, 10);
  const dayName = arabicWeekday(dateStr);
  const isRejectedPhoto = Boolean(p.isRejectedPhoto || p.status === 'rejected_photo' || (typeof p.statusLabel === 'string' && p.statusLabel.includes('رفض الصورة')));
  const shiftMetrics = getShiftHoursMetrics(p, stateWithPartition);
  const regH = shiftMetrics.regularHours;
  const otH = shiftMetrics.isOvertimeApproved ? shiftMetrics.overtimeHours : 0;
  const totalH = shiftMetrics.displayNetHours.toFixed(2);
  const breakH = shiftMetrics.breakHours > 0 ? shiftMetrics.breakHours.toFixed(2) : (p.breakHours ? parseFloat(p.breakHours).toFixed(2) : null);

  const bIdForRate = branchObjOverride?.branchId || p.branchId || employee?.branchId;
  const shiftRate = getBranchRate(bIdForRate, dateStr);
  const shiftEarned = isRejectedPhoto ? '0.00' : (shiftMetrics.payableHours * shiftRate).toFixed(2);
  const pendingOtAmount = (!shiftMetrics.isOvertimeApproved && shiftMetrics.overtimeStatus === 'pending' && shiftMetrics.overtimeHours > 0)
    ? (shiftMetrics.overtimeHours * shiftRate).toFixed(2)
    : null;

  const isPermDecoupled = Boolean(p.unlinkPriorRequests || p.decoupledDay || p.ignorePermissions || p.hasApprovedPermission === false);
  const perm = isPermDecoupled ? null : isApprovedPermissionForDate(employee?.id, dateStr, stateWithPartition);
  const hasPerm = !isPermDecoupled && (Boolean(p.hasApprovedPermission) || Boolean(perm));
  const permHours = isPermDecoupled ? 0 : (p.permissionHours || perm?.hours || (perm?.durationMinutes ? Math.round((perm.durationMinutes / 60) * 100) / 100 : 0));

  const linkedOtReq = (
    (p.requestId && partition.requestsById.get(String(p.requestId))) ||
    (p.linkedRequestId && partition.requestsById.get(String(p.linkedRequestId))) ||
    (p.overtimeRequestId && partition.requestsById.get(String(p.overtimeRequestId))) ||
    (p.id && partition.requestsById.get(`shift:${p.id}`)) ||
    (partition.otReqsByDate.get(dateStr)?.[0]) ||
    null
  );

  const linkedPenaltyReq = (
    (p.penaltyRequestId && partition.requestsById.get(String(p.penaltyRequestId))) ||
    (p.linkedPenaltyId && partition.requestsById.get(String(p.linkedPenaltyId))) ||
    (partition.penaltyReqsByDate.get(dateStr)?.[0]) ||
    null
  );

  const isManualAdminShift = Boolean(
    p.isManual || p.manualPunch || p.editedByAdmin || p.isAdminCreated || p.unlinkPriorRequests || p.decoupledDay
  );

  const isOtExplicitlyRejected = !isManualAdminShift
    ? Boolean(
        p.overtimeStatus === 'rejected' ||
        p.rejectedOvertime === true ||
        shiftMetrics.overtimeStatus === 'rejected' ||
        (linkedOtReq && (linkedOtReq.status === 'rejected' || linkedOtReq.adminRejected === true))
      )
    : Boolean(p.overtimeStatus === 'rejected' && p.rejectedOvertime === true);

  const isOtExplicitlyApproved = !isOtExplicitlyRejected && Boolean(
    p.overtimeStatus === 'approved' ||
    p.isOvertimeApproved === true ||
    shiftMetrics.isOvertimeApproved === true ||
    (!isManualAdminShift && linkedOtReq && (linkedOtReq.status === 'approved' || linkedOtReq.adminApproved === true))
  );

  const isOtPending = !isOtExplicitlyRejected && !isOtExplicitlyApproved && Boolean(
    p.overtimeStatus === 'pending' ||
    shiftMetrics.overtimeStatus === 'pending' ||
    (!isManualAdminShift && linkedOtReq && (linkedOtReq.status === 'pending' || linkedOtReq.status === 'pending_admin'))
  );

  const finalOtHours = shiftMetrics.overtimeHours > 0 ? shiftMetrics.overtimeHours : (parseFloat(p.overtimeHours) || 0);
  const effectiveOtStatus = isOtExplicitlyRejected
    ? 'rejected'
    : isOtExplicitlyApproved
      ? 'approved'
      : isOtPending
        ? 'pending'
        : (p.overtimeStatus || 'none');
  const effectiveOtHours = isOtExplicitlyApproved ? finalOtHours : (linkedOtReq?.hours || p.overtimeHours || 0);
  const effectivePenaltyStatus = linkedPenaltyReq
    ? (linkedPenaltyReq.status === 'approved' ? 'approved' : linkedPenaltyReq.status === 'rejected' ? 'rejected' : 'pending')
    : (p.penaltyStatus || null);

  let cleanNotes = p.notes || p.note || p.statusLabel || '';
  if (effectiveOtStatus === 'approved') {
    cleanNotes = cleanNotes
      .replace(/❌\s*(تم رفض الساعات الإضافية|إضافي مرفوض)[^|]*/g, '')
      .replace(/إضافي\s*قيد\s*الاعتماد/g, 'إضافي معتمد')
      .replace(/قيد\s*الاعتماد/g, 'معتمد')
      .replace(/\|\s*\|/g, '|')
      .trim()
      .replace(/^\|\s*|\s*\|$/g, '');
  } else if (effectiveOtStatus === 'rejected') {
    cleanNotes = cleanNotes.replace(/إضافي\s*قيد\s*الاعتماد/g, 'إضافي مرفوض').replace(/قيد\s*الاعتماد/g, 'مرفوض');
  } else if (effectiveOtStatus === 'none') {
    cleanNotes = cleanNotes
      .replace(/❌\s*(تم رفض الساعات الإضافية|إضافي مرفوض)[^|]*/g, '')
      .replace(/⏳?\s*إضافي\s*قيد\s*الاعتماد[^|]*/g, '')
      .replace(/\|\s*\|/g, '|')
      .trim()
      .replace(/^\|\s*|\s*\|$/g, '');
  }
  if (effectivePenaltyStatus === 'approved') {
    cleanNotes = cleanNotes.replace(/جزاء\s*قيد\s*الاعتماد/g, 'جزاء معتمد').replace(/خصم\s*قيد\s*الاعتماد/g, 'خصم معتمد');
  } else if (effectivePenaltyStatus === 'rejected') {
    cleanNotes = cleanNotes.replace(/جزاء\s*قيد\s*الاعتماد/g, 'جزاء مرفوض / ملغي').replace(/خصم\s*قيد\s*الاعتماد/g, 'خصم مرفوض / ملغي');
  }

  const branchRef = {
    id: p.branchId || branchObjOverride?.branchId || employee?.branchId,
    branchId: p.branchId || branchObjOverride?.branchId || employee?.branchId,
    name: p.branchName || branchObjOverride?.branchName
  };
  const isSecondmentPunch = Boolean(
    p.isSecondment ||
    p.is_secondment_punch ||
    branchObjOverride?.isSecondment ||
    partition.empSecondments.some((s) =>
      s &&
      isBranchMatch(s.targetBranchId, branchRef) &&
      s.assignmentType !== 'permanent_transfer' &&
      (!dateStr || ((!s.startDate || dateStr >= String(s.startDate).slice(0, 10)) && (!s.endDate || dateStr <= String(s.endDate).slice(0, 10)))) &&
      (s.status === 'ACTIVE' || s.status === 'RECALLED' || s.status === 'EXPIRED')
    )
  );

  const punchMethod = getPunchMethodDetails(p);
  const branchDisplayName = resolveBranchNameFast(p.branchId, partition.branchesByKey, p.branchName);
  const isManualPunch = isShiftManualPunch(p);
  const extraShiftMeta = (p.id && sameDayMetaMap?.get(String(p.id)))
    || sameDayMetaMap?.get(`${dateStr}_${(p.timeIn || p.checkIn || '').slice(0, 5)}`)
    || null;
  const sameDaySiblingMeta = extraShiftMeta?.sameDaySiblingMeta || null;
  const otherBranchCoverageHints = Array.isArray(extraShiftMeta?.otherBranchCoverageHints)
    ? extraShiftMeta.otherBranchCoverageHints
    : [];
  const operationalShiftDateBadge = (p.actualPunchDate && String(p.actualPunchDate).slice(0, 10) !== dateStr)
    ? {
        actualPunchDate: String(p.actualPunchDate).slice(0, 10),
        operationalDate: dateStr,
        autoReconciled: Boolean(p.autoReconciledToNextDay)
      }
    : null;

  const detailsPayload = {
    punch: p,
    date: dateStr,
    dayName,
    employee,
    hourlyRate: shiftRate,
    regH,
    otH,
    totalH,
    breakH,
    shiftEarned,
    pendingOtAmount,
    hasPerm,
    perm,
    permHours,
    effectiveOtStatus,
    effectiveOtHours,
    effectivePenaltyStatus,
    linkedPenaltyReq: branchObjOverride ? linkedPenaltyReq : null,
    linkedOtReq,
    isManualShift: isManualPunch,
    isRejectedPhoto,
    cleanNotes,
    source: p.source || 'kiosk'
  };

  return {
    punch: p,
    dateStr,
    dayName,
    isRejectedPhoto,
    shiftMetrics,
    regH,
    otH,
    totalH,
    breakH,
    shiftRate,
    shiftEarned,
    pendingOtAmount,
    hasPerm,
    perm,
    permHours,
    linkedOtReq,
    linkedPenaltyReq,
    isOtExplicitlyRejected,
    isOtExplicitlyApproved,
    isOtPending,
    finalOtHours,
    effectiveOtStatus,
    effectiveOtHours,
    effectivePenaltyStatus,
    cleanNotes,
    isSecondmentPunch,
    punchMethod,
    branchDisplayName,
    isManualPunch,
    sameDaySiblingMeta,
    otherBranchCoverageHints,
    operationalShiftDateBadge,
    detailsPayload
  };
}

/**
 * كاش LRU خفيف للدورات الزمنية داخل المودال لتنقل 0ms بين الشهور المزورة
 */
export function createCycleLruCache(maxEntries = 8) {
  const cache = new Map();
  return {
    get(key) {
      if (!cache.has(key)) return null;
      const val = cache.get(key);
      cache.delete(key);
      cache.set(key, val);
      return val;
    },
    set(key, val) {
      if (cache.has(key)) cache.delete(key);
      else if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, val);
    },
    clear() {
      cache.clear();
    },
    has(key) {
      return cache.has(key);
    },
    get size() {
      return cache.size;
    }
  };
}

export function getAuthoritativeRateFast(employee, branchId, stateWithPartition, dateStr = null) {
  if (!branchId) return 0;
  const rates = getAuthoritativeEmployeeRates(employee, branchId, stateWithPartition, dateStr);
  return rates?.hourlyRate || 0;
}
