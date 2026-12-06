/**
 * wageFormHelper.js
 * أدوات تطبيع نموذج الأجور للفروع المتعددة، إدارة wageHistory المؤرخ بالدورة، ومحاكاة الأثر المالي (What-If)
 */

import { getActivePayrollMonth } from './periodEngine.js';
import { calculateFixedSalaryRates, resolveEffectiveWagePolicy } from './wagePolicyHelper.js';
import { calculateRatesAndSalaries } from './branchMatcher.js';
import { computeEmployeeSummaryPure } from './payrollSummaryEngine.js';

const VALID_FIXED_LOGICS = new Set(['fixed_full', 'fixed_punch_day', 'fixed_actual_strict']);

export const FIXED_SALARY_LOGIC_OPTIONS = [
  {
    value: 'fixed_full',
    badge: 'راتب كامل',
    title: 'المنطق 1: راتب كامل ثابت',
    subtitle: 'يُصرف الراتب الشهري كاملاً بغض النظر عن البصمات (خصم الإجازة بدون أجر فقط، 0 إضافي، 0 لائحة تأخير).'
  },
  {
    value: 'fixed_punch_day',
    badge: 'باليوم والبصمة',
    title: 'المنطق 2: احتساب اليوم بالبصمة',
    subtitle: 'يُحتسب اليوم عند وجود بصمة دخول وخروج، مع اعتماد الإضافي وخيار الحد الأدنى للساعات ولائحة التأخير.'
  },
  {
    value: 'fixed_actual_strict',
    badge: 'التزام صارم',
    title: 'المنطق 3: التزام صارم بالدقائق',
    subtitle: 'خصم دقائق التأخير والخروج المبكر بعد فترة السماح (مع الأذونات وسقف يومي = أجر اليوم) ولائحة تأخير اختيارية.'
  }
];

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function normalizeCycleMonth(raw) {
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

export function resolveActiveCycleMonth(orgSettings = {}, fallbackDate = new Date()) {
  try {
    const cycle = getActivePayrollMonth(orgSettings || {}, fallbackDate);
    if (normalizeCycleMonth(cycle)) return normalizeCycleMonth(cycle);
  } catch {
    // Fallback to YYYY-MM below if periodEngine encounters invalid settings
  }
  const d = fallbackDate instanceof Date ? fallbackDate : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 7) : d.toISOString().slice(0, 7);
}

export function getPreviousCycleMonth(cycleStr) {
  const norm = normalizeCycleMonth(cycleStr) || new Date().toISOString().slice(0, 7);
  const [yStr, mStr] = norm.split('-');
  let y = parseInt(yStr, 10);
  let m = parseInt(mStr, 10) - 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

export function getFixedLogicBadgeLabel(logicType) {
  const opt = FIXED_SALARY_LOGIC_OPTIONS.find((o) => o.value === logicType);
  return opt ? opt.badge : 'راتب كامل';
}

export function normalizeFixedSalaryConfig(rawCfg = {}, baseDefaults = {}, defaultCycle = null) {
  const cfg = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const workHoursPerDay = parseFloat(
    cfg.workHoursPerDay ?? cfg.workHours ?? baseDefaults.workHoursPerDay ?? baseDefaults.workHours
  ) || 8;
  const workDaysPerMonth = parseFloat(
    cfg.workDaysPerMonth ?? cfg.workDays ?? baseDefaults.workDaysPerMonth ?? baseDefaults.workDays
  ) || 26;
  const breakHoursPerDay = Math.max(
    0,
    parseFloat(
      cfg.breakHoursPerDay ?? cfg.breakHours ?? baseDefaults.breakHours ?? baseDefaults.defaultBreakHours
    ) || 0
  );
  const monthlyBaseSalary = Math.max(
    0,
    parseFloat(cfg.monthlyBaseSalary ?? baseDefaults.salary ?? baseDefaults.baseSalary) || 0
  );
  const logicType = normalizeLogicType(cfg.logicType);
  const enableLatePenaltyPolicy = logicType === 'fixed_full' ? false : Boolean(cfg.enableLatePenaltyPolicy);
  const requireMinHoursThreshold = Boolean(cfg.requireMinHoursThreshold);
  const thresholdMode = cfg.thresholdMode === 'fixed_hours' ? 'fixed_hours' : 'percentage';
  const parsedThreshold = parseFloat(cfg.thresholdValue);
  const thresholdValue = Number.isFinite(parsedThreshold) && parsedThreshold > 0
    ? parsedThreshold
    : (thresholdMode === 'fixed_hours' ? workHoursPerDay : 75);
  const parsedGrace = Number(cfg.graceMinutes);
  const graceMinutes = Number.isFinite(parsedGrace) && parsedGrace >= 0 ? Math.floor(parsedGrace) : 15;
  const effectiveFromCycle = normalizeCycleMonth(cfg.effectiveFromCycle) || normalizeCycleMonth(defaultCycle) || null;

  return {
    logicType,
    monthlyBaseSalary: round2(monthlyBaseSalary),
    workDaysPerMonth,
    workHoursPerDay,
    breakHoursPerDay,
    enableLatePenaltyPolicy,
    requireMinHoursThreshold,
    thresholdMode,
    thresholdValue,
    graceMinutes,
    effectiveFromCycle
  };
}

function cloneWageHistoryList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      ...entry,
      ...(entry.fixedSalaryConfig ? { fixedSalaryConfig: { ...entry.fixedSalaryConfig } } : {})
    }));
}

export function normalizeBranchWageFormState(rawBranch = {}, fallbackEmp = null, defaultCycle = null) {
  const bd = rawBranch && typeof rawBranch === 'object' ? rawBranch : {};
  const empFallback = fallbackEmp && typeof fallbackEmp === 'object' ? fallbackEmp : null;
  const hasExplicitBranchPolicy = Boolean(bd.wageMode || bd.fixedSalaryConfig);

  const wageMode = normalizeWageMode(
    bd.wageMode ?? (hasExplicitBranchPolicy ? 'monthly_hourly' : empFallback?.wageMode)
  );

  const rawSalary = bd.salary !== undefined && bd.salary !== null && bd.salary !== ''
    ? bd.salary
    : (wageMode === 'fixed_salary' && bd.fixedSalaryConfig?.monthlyBaseSalary !== undefined
      ? bd.fixedSalaryConfig.monthlyBaseSalary
      : (!hasExplicitBranchPolicy && empFallback?.salary !== undefined ? empFallback.salary : ''));

  const rawHours = bd.workHoursPerDay ?? bd.workHours ?? bd.fixedSalaryConfig?.workHoursPerDay ?? (!hasExplicitBranchPolicy ? (empFallback?.workHoursPerDay ?? empFallback?.workHours) : undefined);
  const rawDays = bd.workDaysPerMonth ?? bd.workDays ?? bd.fixedSalaryConfig?.workDaysPerMonth ?? (!hasExplicitBranchPolicy ? (empFallback?.workDaysPerMonth ?? empFallback?.workDays) : undefined);
  const rawBreak = bd.breakHours ?? bd.defaultBreakHours ?? bd.fixedSalaryConfig?.breakHoursPerDay ?? (!hasExplicitBranchPolicy ? (empFallback?.breakHours ?? empFallback?.defaultBreakHours) : undefined);

  const effectiveCycle = normalizeCycleMonth(
    bd.effectiveFromCycle ?? bd.fixedSalaryConfig?.effectiveFromCycle ?? (!hasExplicitBranchPolicy ? empFallback?.fixedSalaryConfig?.effectiveFromCycle : null) ?? defaultCycle
  );

  const rawCfg = bd.fixedSalaryConfig || (!hasExplicitBranchPolicy ? empFallback?.fixedSalaryConfig : null) || {};
  const fixedSalaryConfig = normalizeFixedSalaryConfig(
    { ...rawCfg, effectiveFromCycle: effectiveCycle },
    {
      salary: rawSalary,
      workHours: rawHours,
      workDays: rawDays,
      breakHours: rawBreak
    },
    effectiveCycle
  );

  const wageHistory = Array.isArray(bd.wageHistory) && bd.wageHistory.length > 0
    ? cloneWageHistoryList(bd.wageHistory)
    : (!hasExplicitBranchPolicy && Array.isArray(empFallback?.wageHistory)
      ? cloneWageHistoryList(empFallback.wageHistory)
      : []);

  return {
    id: bd.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    branchId: bd.branchId || '',
    branchName: bd.branchName || '',
    branchCode: bd.branchCode || '',
    salary: rawSalary !== undefined && rawSalary !== null && rawSalary !== '' ? String(rawSalary) : '',
    workHours: rawHours !== undefined && rawHours !== null && rawHours !== '' ? String(rawHours) : '',
    workDays: rawDays !== undefined && rawDays !== null && rawDays !== '' ? String(rawDays) : '',
    breakHours: rawBreak !== undefined && rawBreak !== null && rawBreak !== '' ? String(rawBreak) : '',
    wageMode,
    effectiveFromCycle: effectiveCycle,
    fixedSalaryConfig,
    wageHistory,
    ...(bd.explicitZeroSalary ? { explicitZeroSalary: true } : {}),
    ...(bd.hireDate ? { hireDate: bd.hireDate } : {}),
    ...(bd.terminationDate ? { terminationDate: bd.terminationDate } : {}),
    ...(bd.payrollGraceCycle ? { payrollGraceCycle: bd.payrollGraceCycle } : {}),
    ...(Array.isArray(bd.weeklyRestDays) ? { weeklyRestDays: [...bd.weeklyRestDays] } : {}),
    ...(bd.archivedAt ? { archivedAt: bd.archivedAt } : {})
  };
}

export function computeBranchPreviewRates(bd = {}) {
  const wageMode = normalizeWageMode(bd.wageMode);
  const salaryNum = parseFloat(bd.salary ?? bd.fixedSalaryConfig?.monthlyBaseSalary ?? 0) || 0;
  const workHours = parseFloat(bd.workHours ?? bd.workHoursPerDay ?? bd.fixedSalaryConfig?.workHoursPerDay ?? 8) || 8;
  const workDays = parseFloat(bd.workDays ?? bd.workDaysPerMonth ?? bd.fixedSalaryConfig?.workDaysPerMonth ?? 26) || 26;
  const breakHours = Math.max(0, parseFloat(bd.breakHours ?? bd.defaultBreakHours ?? bd.fixedSalaryConfig?.breakHoursPerDay ?? 0) || 0);

  if (wageMode === 'fixed_salary') {
    const fixedRates = calculateFixedSalaryRates({
      monthlyBaseSalary: salaryNum,
      workDaysPerMonth: workDays,
      workHoursPerDay: workHours,
      breakHours
    });
    return {
      wageMode: 'fixed_salary',
      ...fixedRates
    };
  }

  const legacyRates = calculateRatesAndSalaries({
    salaryInput: salaryNum,
    workHoursPerDay: workHours,
    workDaysPerMonth: workDays,
    breakHours
  });
  return {
    wageMode: 'monthly_hourly',
    ...legacyRates,
    minuteRate: legacyRates.hourlyRate > 0 ? legacyRates.hourlyRate / 60 : 0,
    workHoursPerDay: workHours,
    workDaysPerMonth: workDays,
    breakHours
  };
}

function findPriorBranchConfig(editingEmp, branchId) {
  if (!editingEmp) return null;
  const targetId = branchId ? String(branchId) : '';
  const allPrior = [
    ...(Array.isArray(editingEmp.branchesDetails) ? editingEmp.branchesDetails : []),
    ...(Array.isArray(editingEmp.archivedBranchesDetails) ? editingEmp.archivedBranchesDetails : [])
  ];
  if (targetId) {
    const matched = allPrior.find((b) => b && String(b.branchId) === targetId);
    if (matched) return matched;
  }
  if (allPrior.length === 0 && (editingEmp.salary !== undefined || editingEmp.wageMode)) {
    return editingEmp;
  }
  if (!targetId || String(editingEmp.branchId || '') === targetId) {
    return editingEmp;
  }
  return null;
}

function sortWageHistory(entries) {
  return [...entries].sort((a, b) => {
    const ca = normalizeCycleMonth(a?.effectiveFromCycle) || '0000-00';
    const cb = normalizeCycleMonth(b?.effectiveFromCycle) || '0000-00';
    if (ca !== cb) return ca.localeCompare(cb);
    const ta = a?.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
    const tb = b?.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
    return ta - tb;
  });
}

function buildUpdatedWageHistory({
  existingHistory,
  priorBranch,
  editingEmp,
  wageMode,
  salaryNum,
  workHours,
  workDays,
  breakHours,
  normalizedCfg,
  effectiveCycle,
  nowIso
}) {
  const history = cloneWageHistoryList(existingHistory);
  const priorMode = priorBranch ? normalizeWageMode(priorBranch.wageMode ?? editingEmp?.wageMode) : null;
  const hasModeSwitch = Boolean(priorBranch && priorMode !== wageMode);
  const shouldVersionHistory = wageMode === 'fixed_salary' || history.length > 0 || hasModeSwitch;

  if (!shouldVersionHistory) {
    return [];
  }

  if (history.length === 0 && priorBranch) {
    const priorHasData = priorBranch.salary !== undefined || priorBranch.wageMode || editingEmp?.salary !== undefined;
    if (priorHasData) {
      const priorSalary = priorBranch.salary !== undefined && priorBranch.salary !== ''
        ? String(priorBranch.salary)
        : String(editingEmp?.salary ?? 0);
      const priorHours = String(priorBranch.workHoursPerDay || priorBranch.workHours || editingEmp?.workHoursPerDay || editingEmp?.workHours || 8);
      const priorDays = String(priorBranch.workDaysPerMonth || priorBranch.workDays || editingEmp?.workDaysPerMonth || editingEmp?.workDays || 26);
      const priorBreak = String(priorBranch.breakHours ?? priorBranch.defaultBreakHours ?? editingEmp?.breakHours ?? 0);
      const rawPriorCycle = normalizeCycleMonth(
        priorBranch.effectiveFromCycle || priorBranch.fixedSalaryConfig?.effectiveFromCycle
      );
      const priorCycle = rawPriorCycle && rawPriorCycle < effectiveCycle
        ? rawPriorCycle
        : getPreviousCycleMonth(effectiveCycle);

      history.push({
        effectiveFromCycle: priorCycle,
        wageMode: priorMode,
        salary: priorSalary,
        workHoursPerDay: priorHours,
        workDaysPerMonth: priorDays,
        breakHours: priorBreak,
        ...(priorMode === 'fixed_salary'
          ? {
              fixedSalaryConfig: normalizeFixedSalaryConfig(
                priorBranch.fixedSalaryConfig || editingEmp?.fixedSalaryConfig || {},
                {
                  salary: priorSalary,
                  workHours: priorHours,
                  workDays: priorDays,
                  breakHours: priorBreak
                },
                priorCycle
              )
            }
          : {}),
        updatedAt: nowIso
      });
    }
  }

  const nextEntry = {
    effectiveFromCycle: effectiveCycle,
    wageMode,
    salary: String(salaryNum),
    workHoursPerDay: String(workHours),
    workDaysPerMonth: String(workDays),
    breakHours: String(breakHours),
    ...(wageMode === 'fixed_salary' ? { fixedSalaryConfig: { ...normalizedCfg } } : {}),
    updatedAt: nowIso
  };

  const existingIdx = history.findIndex((h) => normalizeCycleMonth(h?.effectiveFromCycle) === effectiveCycle);
  if (existingIdx >= 0) {
    history[existingIdx] = nextEntry;
  } else {
    history.push(nextEntry);
  }

  return sortWageHistory(history);
}

export function buildBranchWageSavePayload({
  branchesDetails = [],
  archivedBranchesDetails = [],
  editingEmp = null,
  branches = [],
  orgSettings = {},
  activeCycleOverride = null
} = {}) {
  const activeCycle = normalizeCycleMonth(activeCycleOverride) || resolveActiveCycleMonth(orgSettings);
  const nowIso = new Date().toISOString();

  const buildSingleBranchRecord = (bd, { isArchived = false } = {}) => {
    const branchObj = (branches || []).find((b) => String(b.id) === String(bd.branchId));
    const salaryNum = bd.explicitZeroSalary ? 0 : (parseFloat(bd.salary) || 0);
    const workHours = parseFloat(bd.workHours ?? bd.workHoursPerDay) || 8;
    const workDays = parseFloat(bd.workDays ?? bd.workDaysPerMonth) || 26;
    const breakHours = Math.max(0, parseFloat(bd.breakHours ?? bd.defaultBreakHours) || 0);
    const wageMode = normalizeWageMode(bd.wageMode);
    const effectiveCycle = normalizeCycleMonth(
      bd.effectiveFromCycle || bd.fixedSalaryConfig?.effectiveFromCycle
    ) || activeCycle;

    const normalizedCfg = wageMode === 'fixed_salary'
      ? normalizeFixedSalaryConfig(
          { ...(bd.fixedSalaryConfig || {}), monthlyBaseSalary: salaryNum, workHoursPerDay: workHours, workDaysPerMonth: workDays, breakHoursPerDay: breakHours, effectiveFromCycle: effectiveCycle },
          { salary: salaryNum, workHours, workDays, breakHours },
          effectiveCycle
        )
      : null;

    const priorBranch = findPriorBranchConfig(editingEmp, bd.branchId);
    const baseHistory = Array.isArray(bd.wageHistory) && bd.wageHistory.length > 0
      ? bd.wageHistory
      : (Array.isArray(priorBranch?.wageHistory) ? priorBranch.wageHistory : []);

    const nextWageHistory = isArchived
      ? cloneWageHistoryList(baseHistory)
      : buildUpdatedWageHistory({
          existingHistory: baseHistory,
          priorBranch,
          editingEmp,
          wageMode,
          salaryNum,
          workHours,
          workDays,
          breakHours,
          normalizedCfg,
          effectiveCycle,
          nowIso
        });

    return {
      branchId: bd.branchId,
      branchName: branchObj ? branchObj.name : (bd.branchName || 'فرع غير معروف'),
      branchCode: branchObj ? (branchObj.branchCode || '') : (bd.branchCode || ''),
      salary: String(salaryNum),
      workHoursPerDay: String(workHours),
      workDaysPerMonth: String(workDays),
      breakHours: String(breakHours),
      defaultBreakHours: breakHours,
      wageMode,
      fixedSalaryConfig: normalizedCfg,
      wageHistory: nextWageHistory,
      ...(bd.explicitZeroSalary ? { explicitZeroSalary: true } : {}),
      ...(bd.hireDate ? { hireDate: bd.hireDate } : {}),
      ...(bd.terminationDate ? { terminationDate: bd.terminationDate } : {}),
      ...(bd.payrollGraceCycle ? { payrollGraceCycle: bd.payrollGraceCycle } : {}),
      ...(Array.isArray(bd.weeklyRestDays) ? { weeklyRestDays: [...bd.weeklyRestDays] } : {}),
      ...(isArchived ? { archivedAt: bd.archivedAt || nowIso } : {})
    };
  };

  const rawValidBranches = (branchesDetails || [])
    .filter((bd) => bd && bd.branchId && String(bd.branchId).trim())
    .map((bd) => buildSingleBranchRecord(bd, { isArchived: false }));

  const seenBIds = new Set();
  const validBranchesDetails = rawValidBranches.filter((bd) => {
    const key = String(bd.branchId);
    if (seenBIds.has(key)) return false;
    seenBIds.add(key);
    return true;
  });

  let finalBranchesDetails = validBranchesDetails;
  if (finalBranchesDetails.length === 0) {
    const firstBd = branchesDetails[0] || {};
    const fallbackBranchId = firstBd.branchId || editingEmp?.branchId || branches[0]?.id || '';
    const fallbackRecord = buildSingleBranchRecord(
      {
        ...firstBd,
        branchId: fallbackBranchId,
        salary: firstBd.salary !== undefined && firstBd.salary !== '' ? firstBd.salary : (editingEmp?.salary ?? 0),
        workHours: firstBd.workHours !== undefined && firstBd.workHours !== '' ? firstBd.workHours : (editingEmp?.workHoursPerDay ?? 8),
        workDays: firstBd.workDays !== undefined && firstBd.workDays !== '' ? firstBd.workDays : (editingEmp?.workDaysPerMonth ?? 26),
        breakHours: firstBd.breakHours !== undefined && firstBd.breakHours !== '' ? firstBd.breakHours : (editingEmp?.breakHours ?? 0)
      },
      { isArchived: false }
    );
    finalBranchesDetails = [fallbackRecord];
  }

  const activeBranchIdsSet = new Set(finalBranchesDetails.map((b) => String(b.branchId)));
  const validArchivedBranchesDetails = (archivedBranchesDetails || [])
    .filter((ab) => ab && ab.branchId && !activeBranchIdsSet.has(String(ab.branchId)))
    .map((ab) => buildSingleBranchRecord(ab, { isArchived: true }));

  const primary = finalBranchesDetails[0];
  const rootWageFields = {
    salary: primary.salary,
    workHoursPerDay: primary.workHoursPerDay,
    workDaysPerMonth: primary.workDaysPerMonth,
    breakHours: primary.breakHours,
    defaultBreakHours: primary.defaultBreakHours,
    wageMode: primary.wageMode,
    fixedSalaryConfig: primary.fixedSalaryConfig ? { ...primary.fixedSalaryConfig } : null,
    wageHistory: cloneWageHistoryList(primary.wageHistory)
  };

  return {
    activeCycle,
    branchesDetails: finalBranchesDetails,
    archivedBranchesDetails: validArchivedBranchesDetails,
    rootWageFields
  };
}

export function buildSimulatedEmployeeForWhatIf({
  editingEmp = null,
  branchesDetails = [],
  archivedBranchesDetails = [],
  branches = [],
  orgSettings = {},
  overrides = {},
  activeCycleOverride = null
} = {}) {
  const payload = buildBranchWageSavePayload({
    branchesDetails,
    archivedBranchesDetails,
    editingEmp,
    branches,
    orgSettings,
    activeCycleOverride
  });

  const baseEmp = editingEmp ? JSON.parse(JSON.stringify(editingEmp)) : {};
  const simId = baseEmp.id || '__what_if_sim_emp__';

  return {
    ...baseEmp,
    ...overrides,
    id: simId,
    branchId: payload.branchesDetails[0]?.branchId || baseEmp.branchId || '',
    ...payload.rootWageFields,
    branchesDetails: payload.branchesDetails,
    archivedBranchesDetails: payload.archivedBranchesDetails
  };
}

export function runWhatIfCycleSimulation({
  state = {},
  editingEmp = null,
  simulatedEmployee,
  monthStr = null
} = {}) {
  const targetCycle = normalizeCycleMonth(monthStr) || resolveActiveCycleMonth(state?.orgSettings);
  const simEmpId = String(simulatedEmployee?.id || editingEmp?.id || '__what_if_sim_emp__');

  let currentSummary = null;
  if (editingEmp?.id && Array.isArray(state?.employees)) {
    const existsInState = state.employees.some((e) => e && String(e.id) === String(editingEmp.id));
    if (existsInState) {
      currentSummary = computeEmployeeSummaryPure(editingEmp.id, state, { monthStr: targetCycle });
    }
  }

  const baseEmployees = Array.isArray(state?.employees) ? state.employees : [];
  let replaced = false;
  const simEmployees = baseEmployees.map((e) => {
    if (e && String(e.id) === simEmpId) {
      replaced = true;
      return simulatedEmployee;
    }
    return e;
  });
  if (!replaced) {
    simEmployees.push(simulatedEmployee);
  }

  const simulatedState = {
    ...state,
    employees: simEmployees
  };

  const simulatedSummary = computeEmployeeSummaryPure(simEmpId, simulatedState, { monthStr: targetCycle });
  const currentNet = round2(currentSummary?.netSalary || 0);
  const simulatedNet = round2(simulatedSummary?.netSalary || 0);

  return {
    monthStr: targetCycle,
    currentSummary,
    simulatedSummary,
    deltaNetSalary: round2(simulatedNet - currentNet)
  };
}

/**
 * مزامنة تعديل الموظف السريع (EmployeeModal) مع ملف الموظف الكامل:
 * يحدّث الجذر + الفرع الأساسي في branchesDetails + fixedSalaryConfig + wageHistory دون مساس بالفروع الثانوية
 */
export function buildQuickEmployeeWageSyncPayload({
  editingEmp = null,
  salary = 0,
  workHoursPerDay = 8,
  workDaysPerMonth = 26,
  wageMode = 'monthly_hourly',
  fixedLogicType = 'fixed_full',
  branches = [],
  orgSettings = {},
  activeCycleOverride = null
} = {}) {
  const activeCycle = normalizeCycleMonth(activeCycleOverride) || resolveActiveCycleMonth(orgSettings);
  const normMode = normalizeWageMode(wageMode);
  const normLogic = normalizeLogicType(fixedLogicType);
  const salaryNum = Math.max(0, parseFloat(salary) || 0);
  const hoursNum = parseFloat(workHoursPerDay) || 8;
  const daysNum = parseFloat(workDaysPerMonth) || 26;

  const existingBranches = Array.isArray(editingEmp?.branchesDetails) ? editingEmp.branchesDetails : [];
  const hasExistingBranches = existingBranches.length > 0;
  let primaryIdx = 0;
  if (hasExistingBranches && editingEmp?.branchId) {
    const matchedIdx = existingBranches.findIndex((b) => b && String(b.branchId) === String(editingEmp.branchId));
    if (matchedIdx >= 0) primaryIdx = matchedIdx;
  }
  const primaryRaw = hasExistingBranches ? existingBranches[primaryIdx] : null;
  const breakHours = Math.max(
    0,
    parseFloat(
      primaryRaw?.breakHours ??
      primaryRaw?.defaultBreakHours ??
      primaryRaw?.fixedSalaryConfig?.breakHoursPerDay ??
      editingEmp?.breakHours ??
      editingEmp?.defaultBreakHours ??
      editingEmp?.fixedSalaryConfig?.breakHoursPerDay
    ) || 0
  );

  const priorPolicy = editingEmp ? resolveEffectiveWagePolicy(editingEmp, primaryRaw, activeCycle) : null;
  const wageChanged = Boolean(
    !editingEmp ||
    priorPolicy.wageMode !== normMode ||
    Math.abs((priorPolicy.salaryInput || 0) - salaryNum) > 0.001 ||
    Math.abs((priorPolicy.workHoursPerDay || 8) - hoursNum) > 0.01 ||
    Math.abs((priorPolicy.workDaysPerMonth || 26) - daysNum) > 0.01 ||
    (normMode === 'fixed_salary' && priorPolicy.logicType !== normLogic)
  );

  const effectiveCycle = wageChanged
    ? activeCycle
    : (normalizeCycleMonth(
        primaryRaw?.effectiveFromCycle ||
        primaryRaw?.fixedSalaryConfig?.effectiveFromCycle ||
        editingEmp?.fixedSalaryConfig?.effectiveFromCycle
      ) || activeCycle);

  const baseFixedCfg = primaryRaw?.fixedSalaryConfig || editingEmp?.fixedSalaryConfig || {};
  const primaryInput = {
    ...(primaryRaw || {}),
    branchId: primaryRaw?.branchId || editingEmp?.branchId || branches[0]?.id || '',
    branchName: primaryRaw?.branchName || editingEmp?.branchName || '',
    branchCode: primaryRaw?.branchCode || '',
    salary: String(salaryNum),
    workHours: String(hoursNum),
    workDays: String(daysNum),
    breakHours: String(breakHours),
    wageMode: normMode,
    effectiveFromCycle: effectiveCycle,
    fixedSalaryConfig: normMode === 'fixed_salary'
      ? {
          ...baseFixedCfg,
          logicType: normLogic,
          monthlyBaseSalary: salaryNum,
          workHoursPerDay: hoursNum,
          workDaysPerMonth: daysNum,
          breakHoursPerDay: breakHours,
          enableLatePenaltyPolicy: normLogic === 'fixed_full' ? false : Boolean(baseFixedCfg.enableLatePenaltyPolicy),
          effectiveFromCycle: effectiveCycle
        }
      : null,
    wageHistory: Array.isArray(primaryRaw?.wageHistory) && primaryRaw.wageHistory.length > 0
      ? primaryRaw.wageHistory
      : (Array.isArray(editingEmp?.wageHistory) ? editingEmp.wageHistory : [])
  };

  const payload = buildBranchWageSavePayload({
    branchesDetails: [primaryInput],
    archivedBranchesDetails: [],
    editingEmp,
    branches,
    orgSettings,
    activeCycleOverride: effectiveCycle
  });

  const nextBranchesDetails = hasExistingBranches
    ? existingBranches.map((b, idx) => (idx === primaryIdx ? payload.branchesDetails[0] : b))
    : null;

  return {
    activeCycle,
    effectiveCycle,
    wageChanged,
    rootWageFields: payload.rootWageFields,
    branchesDetails: nextBranchesDetails
  };
}
