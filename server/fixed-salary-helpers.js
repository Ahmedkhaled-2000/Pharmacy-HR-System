/**
 * server/fixed-salary-helpers.js
 * مساعدات سياسة الراتب الثابت الأساسي وسير عمل اعتماد نقص ساعات اليوم على الخادم
 * (Self-contained for Docker /app/server/ — zero ../src/ imports, 100% parity with src/utils/wagePolicyHelper.js)
 */

export const FIXED_HOURS_DEFICIT_REJECTION_REASON = 'لم يتم قضاء عدد الساعات المعتمدة لك';
export const FIXED_HOURS_DEFICIT_PENDING_REASON = 'بانتظار موافقة الإدارة العليا على ساعات اليوم';

const VALID_FIXED_LOGICS = new Set(['fixed_full', 'fixed_punch_day', 'fixed_actual_strict']);
const EMPTY_TIME_TOKENS = new Set(['', '—', 'غير مسجل', 'قيد العمل']);

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalizeCycleMonth(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(trimmed) ? trimmed : null;
}

function normalizeWageMode(raw) {
  return String(raw || '').trim() === 'fixed_salary' ? 'fixed_salary' : 'monthly_hourly';
}

function normalizeLogicType(raw) {
  const clean = String(raw || '').trim();
  return VALID_FIXED_LOGICS.has(clean) ? clean : 'fixed_full';
}

export function getPayrollMonthForDateServer(dateStr, orgSettings = {}) {
  const clean = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const startDay = parseInt(orgSettings?.payrollStartDay, 10) || 21;
  const endDay = parseInt(orgSettings?.payrollEndDay, 10) || 20;
  let cy = y;
  let cm = m;
  if (startDay > endDay && d >= startDay) {
    cm += 1;
    if (cm > 12) {
      cm = 1;
      cy += 1;
    }
  }
  return `${cy}-${String(cm).padStart(2, '0')}`;
}

/**
 * حساب معدلات الأجر للراتب الثابت الأساسي بدون تخمين رقمي وبدون طرح البريك من أجر الساعة
 */
export function calculateFixedSalaryRatesServer(input = {}) {
  const rawMonthly = parseFloat(
    input?.monthlyBaseSalary ?? input?.salaryInput ?? input?.salary ?? input?.baseSalary ?? 0
  ) || 0;
  const hours = parseFloat(input?.workHoursPerDay ?? input?.workHours) || 8;
  const days = parseFloat(input?.workDaysPerMonth ?? input?.workDays) || 26;
  const breakH = Math.max(
    0,
    parseFloat(input?.breakHours ?? input?.breakHoursPerDay ?? input?.defaultBreakHours) || 0
  );
  const netHours = Math.max(1, hours - breakH);

  if (rawMonthly <= 0 || days <= 0 || hours <= 0) {
    return {
      monthlySalary: 0,
      dailyRate: 0,
      hourlyRate: 0,
      minuteRate: 0,
      netHours,
      workHoursPerDay: hours,
      workDaysPerMonth: days,
      breakHours: breakH
    };
  }

  const monthlySalary = round2(rawMonthly);
  const dailyRate = round2(monthlySalary / days);
  const hourlyRate = round2(dailyRate / hours);
  const minuteRate = hourlyRate > 0 ? hourlyRate / 60 : 0;

  return {
    monthlySalary,
    dailyRate,
    hourlyRate,
    minuteRate,
    netHours,
    workHoursPerDay: hours,
    workDaysPerMonth: days,
    breakHours: breakH
  };
}

function buildPolicyResultServer(source = {}, fallbackEmp = {}, overrides = {}, fromHistory = false) {
  const hasExplicitBranchPolicy = Boolean(
    source && source !== fallbackEmp && (source.wageMode || source.fixedSalaryConfig)
  );
  const wageMode = normalizeWageMode(
    overrides.wageMode !== undefined
      ? overrides.wageMode
      : (source.wageMode ?? (hasExplicitBranchPolicy ? 'monthly_hourly' : fallbackEmp.wageMode))
  );

  const cfg = overrides.fixedSalaryConfig !== undefined
    ? (overrides.fixedSalaryConfig || {})
    : (source.fixedSalaryConfig || (!hasExplicitBranchPolicy ? fallbackEmp.fixedSalaryConfig : null) || {});

  const workHoursPerDay = parseFloat(
    cfg.workHoursPerDay ?? cfg.workHours ?? source.workHoursPerDay ?? source.workHours ?? fallbackEmp.workHoursPerDay ?? fallbackEmp.workHours
  ) || 8;
  const workDaysPerMonth = parseFloat(
    cfg.workDaysPerMonth ?? cfg.workDays ?? source.workDaysPerMonth ?? source.workDays ?? fallbackEmp.workDaysPerMonth ?? fallbackEmp.workDays
  ) || 26;
  const breakHours = Math.max(
    0,
    parseFloat(
      cfg.breakHoursPerDay ?? cfg.breakHours ?? source.breakHours ?? source.defaultBreakHours ?? fallbackEmp.breakHours ?? fallbackEmp.defaultBreakHours
    ) || 0
  );

  const explicitZero = Boolean(source?.explicitZeroSalary);
  const sourceSalRaw = explicitZero
    ? 0
    : (parseFloat(overrides.salary ?? source.salary ?? source.baseSalary) || 0);
  const fallbackSalRaw = explicitZero
    ? 0
    : (parseFloat(fallbackEmp.salary ?? fallbackEmp.baseSalary) || 0);
  const cfgFixedSal = parseFloat(cfg.monthlyBaseSalary) || 0;

  let salaryInput = 0;
  let monthlyBaseSalary = 0;
  if (wageMode === 'fixed_salary') {
    if (explicitZero) {
      monthlyBaseSalary = 0;
    } else if (!hasExplicitBranchPolicy && source !== fallbackEmp && sourceSalRaw > 0) {
      monthlyBaseSalary = sourceSalRaw;
    } else {
      monthlyBaseSalary = cfgFixedSal > 0 ? cfgFixedSal : (sourceSalRaw > 0 ? sourceSalRaw : fallbackSalRaw);
    }
    salaryInput = monthlyBaseSalary;
  } else {
    salaryInput = sourceSalRaw > 0 ? sourceSalRaw : fallbackSalRaw;
    monthlyBaseSalary = 0;
  }

  const logicType = normalizeLogicType(cfg.logicType);
  const enableLatePenaltyPolicy = logicType === 'fixed_full' ? false : Boolean(cfg.enableLatePenaltyPolicy);
  const requireMinHoursThreshold = Boolean(cfg.requireMinHoursThreshold);
  const thresholdMode = cfg.thresholdMode === 'fixed_hours' ? 'fixed_hours' : 'percentage';
  const parsedThresholdVal = parseFloat(cfg.thresholdValue);
  const thresholdValue = Number.isFinite(parsedThresholdVal) && parsedThresholdVal > 0
    ? parsedThresholdVal
    : (thresholdMode === 'fixed_hours' ? workHoursPerDay : 75);
  const parsedGrace = parseFloat(cfg.graceMinutes);
  const graceMinutes = Number.isFinite(parsedGrace) && parsedGrace >= 0 ? parsedGrace : 15;
  const effectiveFromCycle = normalizeCycleMonth(
    overrides.effectiveFromCycle !== undefined ? overrides.effectiveFromCycle : cfg.effectiveFromCycle
  );

  const result = {
    wageMode,
    salaryInput,
    monthlyBaseSalary,
    workHoursPerDay,
    workDaysPerMonth,
    breakHours,
    logicType,
    enableLatePenaltyPolicy,
    requireMinHoursThreshold,
    thresholdMode,
    thresholdValue,
    graceMinutes,
    effectiveFromCycle
  };

  if (fromHistory) {
    Object.defineProperty(result, '_fromHistory', { value: true, enumerable: false });
  }

  return result;
}

/**
 * استخراج سياسة الأجر الفعالة للموظف أو الفرع لدورة مالية محددة مع دعم wageHistory
 */
export function resolveEffectiveWagePolicyServer(emp, branchDetail = null, monthStr = null) {
  if (!emp && !branchDetail) {
    return buildPolicyResultServer({}, {}, { wageMode: 'monthly_hourly' }, false);
  }

  const safeEmp = emp || {};
  const source = branchDetail || safeEmp;
  const targetCycle = normalizeCycleMonth(monthStr);

  const branchHasOwnConfig = Boolean(branchDetail && (branchDetail.wageMode || branchDetail.fixedSalaryConfig));
  const historyList = Array.isArray(branchDetail?.wageHistory) && branchDetail.wageHistory.length > 0
    ? branchDetail.wageHistory
    : (!branchHasOwnConfig && Array.isArray(safeEmp.wageHistory) && safeEmp.wageHistory.length > 0
      ? safeEmp.wageHistory
      : null);

  if (historyList && targetCycle) {
    const normalizedEntries = historyList
      .map((entry, idx) => {
        const cycle = normalizeCycleMonth(entry?.effectiveFromCycle);
        return cycle ? { entry, cycle, idx } : null;
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (a.cycle !== b.cycle) return a.cycle.localeCompare(b.cycle);
        const ta = a.entry?.updatedAt ? Date.parse(a.entry.updatedAt) || 0 : 0;
        const tb = b.entry?.updatedAt ? Date.parse(b.entry.updatedAt) || 0 : 0;
        if (ta !== tb) return ta - tb;
        return a.idx - b.idx;
      });

    const eligible = normalizedEntries.filter((item) => item.cycle <= targetCycle);
    if (eligible.length > 0) {
      const chosen = eligible[eligible.length - 1].entry;
      return buildPolicyResultServer(
        { ...source, ...chosen },
        safeEmp,
        {
          wageMode: chosen.wageMode,
          salary: chosen.salary ?? chosen.baseSalary,
          fixedSalaryConfig: chosen.fixedSalaryConfig || {},
          effectiveFromCycle: chosen.effectiveFromCycle
        },
        true
      );
    }

    const legacySalary = source.previousSalary ?? source.legacySalary ?? source.salary ?? safeEmp.salary ?? 0;
    return buildPolicyResultServer(
      { ...source, salary: legacySalary },
      safeEmp,
      {
        wageMode: 'monthly_hourly',
        salary: legacySalary,
        fixedSalaryConfig: {},
        effectiveFromCycle: null
      },
      Boolean(source.previousSalary !== undefined || source.legacySalary !== undefined)
    );
  }

  const currentPolicy = buildPolicyResultServer(source, safeEmp, {}, false);
  if (
    targetCycle &&
    currentPolicy.wageMode === 'fixed_salary' &&
    currentPolicy.effectiveFromCycle &&
    targetCycle < currentPolicy.effectiveFromCycle
  ) {
    const legacySalary = source.previousSalary ?? source.legacySalary ?? source.salary ?? safeEmp.salary ?? 0;
    return buildPolicyResultServer(
      { ...source, salary: legacySalary },
      safeEmp,
      {
        wageMode: 'monthly_hourly',
        salary: legacySalary,
        fixedSalaryConfig: {},
        effectiveFromCycle: null
      },
      false
    );
  }

  return currentPolicy;
}

function matchBranchRef(candidateId, targetBranchId, branches = []) {
  if (!targetBranchId) return true;
  if (!candidateId) return false;
  const cand = String(candidateId).trim().toLowerCase();
  const targ = String(targetBranchId).trim().toLowerCase();
  if (cand === targ) return true;
  const bObj = (Array.isArray(branches) ? branches : []).find(
    (b) => b && (
      String(b.id || '').trim().toLowerCase() === targ ||
      String(b.code || b.branchCode || '').trim().toLowerCase() === targ ||
      String(b.name || '').trim().toLowerCase() === targ
    )
  );
  if (!bObj) return false;
  return (
    cand === String(bObj.id || '').trim().toLowerCase() ||
    (bObj.branchCode && cand === String(bObj.branchCode).trim().toLowerCase()) ||
    (bObj.code && cand === String(bObj.code).trim().toLowerCase()) ||
    (bObj.name && cand === String(bObj.name).trim().toLowerCase())
  );
}

export function resolveBranchDetailForEmployeeServer(emp, branchId, branches = []) {
  if (!emp || !branchId) return null;
  const pool = [
    ...(Array.isArray(emp.branchesDetails) ? emp.branchesDetails : []),
    ...(Array.isArray(emp.archivedBranchesDetails) ? emp.archivedBranchesDetails : [])
  ];
  return pool.find((bd) => bd && (
    matchBranchRef(bd.branchId || bd.id, branchId, branches) ||
    (bd.branchName && matchBranchRef(bd.branchName, branchId, branches))
  )) || null;
}

function doesRecordMatchEmp(rec, empIdStr, empCodeStr) {
  if (!rec) return false;
  const rId = String(rec.employeeId ?? rec.empId ?? '').trim();
  const rCode = String(rec.employeeCode ?? rec.code ?? '').trim();
  return Boolean(
    (empIdStr && (rId === empIdStr || rCode === empIdStr)) ||
    (empCodeStr && (rId === empCodeStr || rCode === empCodeStr))
  );
}

function isRealTimeToken(val) {
  if (val === null || val === undefined) return false;
  const clean = String(val).trim();
  if (EMPTY_TIME_TOKENS.has(clean)) return false;
  return !clean.includes('قيد العمل') && !clean.includes('غير مسجل');
}

function isShiftCancelledOrRejectedServer(shift) {
  if (!shift) return true;
  if (shift.status === 'cancelled' || shift.isCancelled) return true;
  if (shift.status === 'rejected_photo' || shift.isRejectedPhoto || shift.attendanceRejected) return true;
  const statusLabel = typeof shift.statusLabel === 'string' ? shift.statusLabel : '';
  const isOvertimeOnlyRejection = Boolean(
    shift.rejectedOvertime === true ||
    shift.overtimeStatus === 'rejected' ||
    statusLabel.includes('إضافي مرفوض') ||
    statusLabel.includes('إضافي مستبعد') ||
    statusLabel.includes('حضور معتمد')
  );
  if ((shift.status === 'rejected' || shift.rejected) && !isOvertimeOnlyRejection) return true;
  return false;
}

function isCompletedShiftServer(shift) {
  if (!shift || isShiftCancelledOrRejectedServer(shift)) return false;
  if (shift.isLiveActive === true || shift.status === 'active') return false;
  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;
  if (isRealTimeToken(timeIn) && isRealTimeToken(timeOut)) return true;
  if (isRealTimeToken(timeIn) && !isRealTimeToken(timeOut)) return false;
  const explicitHours = parseFloat(
    shift.actualWorkedHours ?? shift.netHours ?? shift.hours ?? shift.workHours ?? 0
  ) || 0;
  return explicitHours > 0;
}

function parseTimeMinutes(timeStr) {
  if (!isRealTimeToken(timeStr)) return null;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  return h * 60 + min;
}

function computeShiftNetWorkedHoursServer(shift, policyBreakHours = 0) {
  if (!shift) return 0;
  const hasExplicitBreak = shift.breakHours !== undefined && shift.breakHours !== null && shift.breakHours !== '';
  const breakH = hasExplicitBreak
    ? Math.max(0, parseFloat(shift.breakHours) || 0)
    : Math.max(0, parseFloat(policyBreakHours) || 0);

  const timeIn = shift.timeIn || shift.checkIn || shift.inTime || shift.startTime;
  const timeOut = shift.timeOut || shift.checkOut || shift.outTime || shift.endTime;
  const inMins = parseTimeMinutes(timeIn);
  const outMinsRaw = parseTimeMinutes(timeOut);

  if (inMins !== null && outMinsRaw !== null) {
    let diffMins = outMinsRaw - inMins;
    const isDateCrossing = Boolean(
      shift.timeOutDate && shift.date && String(shift.timeOutDate).slice(0, 10) > String(shift.date).slice(0, 10)
    );
    if (diffMins < 0 || (diffMins === 0 && (shift.isOvernight || isDateCrossing))) {
      diffMins += 24 * 60;
    }
    if (diffMins <= 1) return 0;
    const grossHours = diffMins / 60;
    return Math.max(0, round2(grossHours - breakH));
  }

  return Math.max(0, round2(
    parseFloat(shift.actualWorkedHours ?? shift.netHours ?? shift.hours ?? shift.workHours ?? 0) || 0
  ));
}

function resolveScheduledDayHoursForDeficit({ emp, policy, dateStr, shift, state = {}, targetBranchId = null }) {
  const empIdStr = String(emp?.id || shift?.employeeId || '').trim();
  const empCodeStr = String(emp?.code || shift?.employeeCode || '').trim();
  const branches = Array.isArray(state?.branches) ? state.branches : [];

  // Skip deficit checks on approved leave days
  const hasApprovedLeave = (Array.isArray(state?.requests) ? state.requests : []).some((r) => {
    if (!r || r.isCancelled || r.status === 'cancelled' || r.status === 'rejected') return false;
    if (r.type !== 'leave' && !r.leaveType) return false;
    if (!(r.status === 'approved' || r.adminApproved === true)) return false;
    if (!doesRecordMatchEmp(r, empIdStr, empCodeStr)) return false;
    const s = String(r.startDate || r.date || '').slice(0, 10);
    const e = String(r.endDate || r.date || s).slice(0, 10);
    return Boolean(s && dateStr >= s && dateStr <= e);
  });
  if (hasApprovedLeave) {
    return { skipDay: true, scheduledDayHours: 0 };
  }

  const rosters = Array.isArray(state?.rosters) ? state.rosters : [];
  const calMonth = dateStr.slice(0, 7);
  const cycleMonth = getPayrollMonthForDateServer(dateStr, state?.orgSettings || {});
  const approvedRoster = rosters.find((ros) => {
    if (!ros || ros.isFallback) return false;
    const isApproved = ros.status === 'approved' || ros.adminApproved === true || ros.isApproved === true || ros.branchApproved === true;
    if (!isApproved) return false;
    if (!doesRecordMatchEmp(ros, empIdStr, empCodeStr)) return false;
    if (targetBranchId && ros.branchId && !matchBranchRef(ros.branchId, targetBranchId, branches)) return false;
    const rMonth = String(ros.month || ros.cycleMonth || '').slice(0, 7);
    if (rMonth && rMonth !== calMonth && rMonth !== cycleMonth) return false;
    return Boolean(ros.schedule && typeof ros.schedule === 'object');
  });

  if (approvedRoster) {
    const dayItem = approvedRoster.schedule[dateStr];
    if (dayItem) {
      if (dayItem.isOff || dayItem.type === 'off' || dayItem.isNoShift || dayItem.type === 'no_shift') {
        return { skipDay: true, scheduledDayHours: 0 };
      }
      if (Array.isArray(dayItem.shifts) && dayItem.shifts.length > 0) {
        const branchFiltered = targetBranchId
          ? dayItem.shifts.filter((s) => !s?.branchId || matchBranchRef(s.branchId, targetBranchId, branches))
          : dayItem.shifts;
        const sumH = branchFiltered.reduce((acc, s) => acc + (parseFloat(s?.hours) || 0), 0);
        if (sumH > 0) return { skipDay: false, scheduledDayHours: round2(sumH) };
      }
      if (parseFloat(dayItem.hours) > 0) {
        return { skipDay: false, scheduledDayHours: round2(parseFloat(dayItem.hours)) };
      }
    }
  }

  const shiftSched = parseFloat(shift?.scheduledHours);
  return {
    skipDay: false,
    scheduledDayHours: Number.isFinite(shiftSched) && shiftSched > 0 ? round2(shiftSched) : (policy.workHoursPerDay || 8)
  };
}

/**
 * تقييم عجز ساعات اليوم للمنطق الثاني (fixed_punch_day) وتوليد/إلغاء طلب fixed_day_hours_approval
 */
export function evaluateShiftFixedHoursDeficit({
  emp,
  shift,
  dayShifts = null,
  state = {},
  actorContext = null,
  isAdminDirect = false,
  nowIso = new Date().toISOString()
}) {
  if (!shift || !shift.date || !isCompletedShiftServer(shift)) {
    return {
      updatedShift: shift,
      createdOrUpdatedRequest: null,
      cancelledRequest: null,
      supersededRequestIds: [],
      clearedSiblingShifts: [],
      notification: null
    };
  }

  const employees = Array.isArray(state?.employees) ? state.employees : [];
  const branches = Array.isArray(state?.branches) ? state.branches : [];
  const empIdRaw = String(emp?.id || shift.employeeId || '').trim();
  const empCodeRaw = String(emp?.code || shift.employeeCode || '').trim();
  const resolvedEmp = emp || employees.find((e) => e && (
    (empIdRaw && (String(e.id) === empIdRaw || String(e.code || '') === empIdRaw)) ||
    (empCodeRaw && (String(e.id) === empCodeRaw || String(e.code || '') === empCodeRaw))
  )) || null;

  const empIdStr = String(resolvedEmp?.id || shift.employeeId || '').trim();
  const empCodeStr = String(resolvedEmp?.code || shift.employeeCode || '').trim();
  const dateStr = String(shift.date).slice(0, 10);
  const targetBranchId = shift.branchId || resolvedEmp?.branchId || null;
  const branchDetail = resolveBranchDetailForEmployeeServer(resolvedEmp, targetBranchId, branches);
  const cycleMonth = getPayrollMonthForDateServer(dateStr, state?.orgSettings || {});
  const policy = resolveEffectiveWagePolicyServer(resolvedEmp, branchDetail, cycleMonth || dateStr.slice(0, 7));

  if (policy.wageMode !== 'fixed_salary' || policy.logicType !== 'fixed_punch_day' || !policy.requireMinHoursThreshold) {
    return {
      updatedShift: shift,
      createdOrUpdatedRequest: null,
      cancelledRequest: null,
      supersededRequestIds: [],
      clearedSiblingShifts: [],
      notification: null
    };
  }

  const schedInfo = resolveScheduledDayHoursForDeficit({
    emp: resolvedEmp,
    policy,
    dateStr,
    shift,
    state,
    targetBranchId
  });
  if (schedInfo.skipDay) {
    return {
      updatedShift: shift,
      createdOrUpdatedRequest: null,
      cancelledRequest: null,
      supersededRequestIds: [],
      clearedSiblingShifts: [],
      notification: null
    };
  }

  const scheduledDayHours = schedInfo.scheduledDayHours || policy.workHoursPerDay || 8;
  const requiredHours = policy.thresholdMode === 'fixed_hours'
    ? round2(policy.thresholdValue)
    : round2(scheduledDayHours * (policy.thresholdValue / 100));

  // Build day shifts list (including the evaluated shift, replacing any matching ID in state.shifts)
  const sourcePool = Array.isArray(dayShifts)
    ? dayShifts
    : (Array.isArray(state?.shifts) ? state.shifts : []);
  const dayShiftsMap = new Map();
  for (const s of sourcePool) {
    if (!s || !isCompletedShiftServer(s)) continue;
    if (!doesRecordMatchEmp(s, empIdStr, empCodeStr)) continue;
    if (String(s.date || '').slice(0, 10) !== dateStr) continue;
    if (targetBranchId && s.branchId && !matchBranchRef(s.branchId, targetBranchId, branches)) continue;
    const key = String(s.id || `${s.timeIn || ''}_${s.timeOut || ''}`);
    dayShiftsMap.set(key, s);
  }
  const evaluatedKey = String(shift.id || `${shift.timeIn || ''}_${shift.timeOut || ''}`);
  dayShiftsMap.set(evaluatedKey, shift);
  const effectiveDayShifts = Array.from(dayShiftsMap.values());

  const actualWorkedHours = round2(
    effectiveDayShifts.reduce((acc, s) => acc + computeShiftNetWorkedHoursServer(s, policy.breakHours), 0)
  );

  const deterministicReqId = `req_fdh_${empIdStr}_${dateStr}`;
  const requestsPool = Array.isArray(state?.requests) ? state.requests : [];
  const matchingReqs = requestsPool
    .filter((r) => {
      if (!r || r.type !== 'fixed_day_hours_approval') return false;
      if (r.status === 'cancelled' || r.isCancelled === true) return false;
      const rDate = String(r.date || r.targetDate || '').slice(0, 10);
      return String(r.id) === deterministicReqId || (doesRecordMatchEmp(r, empIdStr, empCodeStr) && rDate === dateStr);
    })
    .sort((a, b) => {
      const aCanon = String(a.id) === deterministicReqId ? 1 : 0;
      const bCanon = String(b.id) === deterministicReqId ? 1 : 0;
      if (aCanon !== bCanon) return bCanon - aCanon;
      return (Number(b.decisionRevision) || 0) - (Number(a.decisionRevision) || 0);
    });

  const canonicalExisting = matchingReqs.find((r) => String(r.id) === deterministicReqId) || null;
  const activeExisting = matchingReqs[0] || null;
  const legacyPendingIds = matchingReqs
    .filter((r) => String(r.id) !== deterministicReqId && String(r.status || 'pending').toLowerCase() === 'pending')
    .map((r) => String(r.id));

  // Case 1: Day total meets or exceeds requiredHours -> clear pending/rejected status & cancel any open pending request
  if (actualWorkedHours >= requiredHours) {
    const updatedShift = {
      ...shift,
      fixedHoursApprovalStatus: 'none',
      fixedHoursDeficitReason: null
    };

    const clearedSiblingShifts = [];
    for (const s of effectiveDayShifts) {
      if (!s || (shift.id && String(s.id) === String(shift.id)) || s === shift) continue;
      if (s.fixedHoursApprovalStatus === 'pending' || s.fixedHoursApprovalStatus === 'rejected') {
        clearedSiblingShifts.push({
          ...s,
          fixedHoursApprovalStatus: 'none',
          fixedHoursDeficitReason: null,
          decisionRevision: (Number(s.decisionRevision) || 0) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        });
      }
    }

    const openPendingReq = matchingReqs.find((r) => String(r.status || 'pending').toLowerCase() === 'pending') || null;
    const cancelledRequest = openPendingReq
      ? {
          ...openPendingReq,
          status: 'cancelled',
          isCancelled: true,
          cancelledAt: nowIso,
          cancellationReason: 'اكتمل الحد الأدنى لساعات العمل اليومية بعد تحديث البصمة',
          decisionRevision: (Number(openPendingReq.decisionRevision) || 0) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        }
      : null;

    return {
      updatedShift,
      createdOrUpdatedRequest: null,
      cancelledRequest,
      supersededRequestIds: legacyPendingIds.filter((id) => !cancelledRequest || id !== String(cancelledRequest.id)),
      clearedSiblingShifts,
      notification: null
    };
  }

  // Case 2: Deficit exists (actualWorkedHours < requiredHours)
  const effectiveAdminDirect = Boolean(isAdminDirect || actorContext?.isVerifiedAdminOrOwner);
  if (effectiveAdminDirect) {
    const openPendingReq = matchingReqs.find((r) => String(r.status || 'pending').toLowerCase() === 'pending') || null;
    const cancelledRequest = openPendingReq
      ? {
          ...openPendingReq,
          status: 'cancelled',
          isCancelled: true,
          cancelledAt: nowIso,
          cancellationReason: 'تم اعتماد الوردية مباشرة بواسطة الإدارة العليا',
          decisionRevision: (Number(openPendingReq.decisionRevision) || 0) + 1,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso
        }
      : null;

    return {
      updatedShift: {
        ...shift,
        fixedHoursApprovalStatus: 'approved',
        fixedHoursDeficitReason: null
      },
      createdOrUpdatedRequest: null,
      cancelledRequest,
      supersededRequestIds: legacyPendingIds.filter((id) => !cancelledRequest || id !== String(cancelledRequest.id)),
      clearedSiblingShifts: [],
      notification: null
    };
  }

  // Check if an existing terminal decision already stands for this day
  if (activeExisting) {
    const st = String(activeExisting.status || '').toLowerCase();
    if (st === 'approved' || activeExisting.adminApproved === true) {
      return {
        updatedShift: {
          ...shift,
          fixedHoursApprovalStatus: 'approved',
          fixedHoursDeficitReason: null
        },
        createdOrUpdatedRequest: null,
        cancelledRequest: null,
        supersededRequestIds: legacyPendingIds,
        clearedSiblingShifts: [],
        notification: null
      };
    }
    if (st === 'rejected' || activeExisting.adminRejected === true) {
      return {
        updatedShift: {
          ...shift,
          fixedHoursApprovalStatus: 'rejected',
          fixedHoursDeficitReason: FIXED_HOURS_DEFICIT_REJECTION_REASON
        },
        createdOrUpdatedRequest: null,
        cancelledRequest: null,
        supersededRequestIds: legacyPendingIds,
        clearedSiblingShifts: [],
        notification: null
      };
    }
  }

  const branchObj = branches.find((b) => b && matchBranchRef(b.id, targetBranchId, branches)) || null;
  const empName = resolvedEmp?.name || shift.employeeName || '';
  const createdOrUpdatedRequest = {
    ...(canonicalExisting || {}),
    id: deterministicReqId,
    type: 'fixed_day_hours_approval',
    requestType: 'fixed_day_hours_approval',
    typeLabel: 'اعتماد نقص ساعات يوم (راتب ثابت)',
    targetApproval: 'admin_only',
    isDirectToAdmin: true,
    branchNotRequired: true,
    employeeId: resolvedEmp?.id ?? shift.employeeId,
    employeeCode: empCodeStr,
    employeeName: empName,
    jobTitle: resolvedEmp?.jobTitle || '',
    branchId: targetBranchId || '',
    branchName: shift.branchName || branchObj?.name || '',
    date: dateStr,
    shiftId: shift.id || null,
    shiftIds: effectiveDayShifts.map((s) => s.id).filter(Boolean),
    actualWorkedHours,
    requiredHours,
    scheduledHours: scheduledDayHours,
    deficitHours: round2(Math.max(0, requiredHours - actualWorkedHours)),
    thresholdMode: policy.thresholdMode,
    thresholdValue: policy.thresholdValue,
    status: 'pending',
    branchApproved: false,
    adminApproved: false,
    managerStatus: 'skipped',
    branchApprovalStatus: 'skipped',
    reason: `تحقق صافي ساعات العمل (${actualWorkedHours} س) وهو أقل من الحد الأدنى المطلوب (${requiredHours} س) بتاريخ ${dateStr}.`,
    details: `الموظف: ${empName} | التاريخ: ${dateStr} | الصافي الفعلي: ${actualWorkedHours} س | المطلوب: ${requiredHours} س`,
    source: shift.punchOutSource || shift.source || 'biometric_device',
    decisionRevision: (Number(canonicalExisting?.decisionRevision) || 0) + 1,
    decisionUpdatedAt: nowIso,
    createdAt: canonicalExisting?.createdAt || nowIso,
    updatedAt: nowIso
  };

  const notification = {
    id: `notif_fdh_${empIdStr}_${dateStr}`,
    type: 'fixed_day_hours_approval',
    title: `⏳ اعتماد نقص ساعات يوم (${empName})`,
    message: `حقق الموظف ${empName} صافي ${actualWorkedHours} س من أصل ${requiredHours} س مطلوبة بتاريخ ${dateStr}.`,
    date: dateStr,
    timestamp: nowIso,
    read: false,
    targetRole: 'admin',
    branchId: targetBranchId || '',
    employeeId: resolvedEmp?.id ?? shift.employeeId,
    requestId: deterministicReqId
  };

  return {
    updatedShift: {
      ...shift,
      fixedHoursApprovalStatus: 'pending',
      fixedHoursDeficitReason: FIXED_HOURS_DEFICIT_PENDING_REASON,
      fixedHoursRequestId: deterministicReqId
    },
    createdOrUpdatedRequest,
    cancelledRequest: null,
    supersededRequestIds: legacyPendingIds,
    clearedSiblingShifts: [],
    notification
  };
}
