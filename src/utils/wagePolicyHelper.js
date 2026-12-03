/**
 * wagePolicyHelper.js
 * طبقة سياسة الأجر المؤرخة بالدورة وحاسبة معدلات الراتب الثابت الأساسي
 * Cycle-versioned wage policy resolver and explicit fixed_salary rate calculator.
 */

const VALID_FIXED_LOGICS = new Set(['fixed_full', 'fixed_punch_day', 'fixed_actual_strict']);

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

/**
 * حساب معدلات الأجر للراتب الثابت الأساسي بدون أي تخمين رقمي وبدون طرح البريك من أجر الساعة
 * - dailyRate = round2(monthlyBaseSalary / workDaysPerMonth)
 * - hourlyRate = round2(dailyRate / workHoursPerDay)
 * - minuteRate = hourlyRate / 60 (unrounded intermediate)
 */
export function calculateFixedSalaryRates(input = {}) {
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

function buildPolicyResult(source = {}, fallbackEmp = {}, overrides = {}, fromHistory = false) {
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
 * استخراج سياسة الأجر الفعالة للموظف أو الفرع لدورة مالية محددة مع عزل الدورات المغلقة عبر wageHistory
 */
export function resolveEffectiveWagePolicy(emp, branchDetail = null, monthStr = null) {
  if (!emp && !branchDetail) {
    return buildPolicyResult({}, {}, { wageMode: 'monthly_hourly' }, false);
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
      return buildPolicyResult(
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

    // Requested cycle precedes earliest wageHistory entry -> fall back safely to monthly_hourly
    const legacySalary = source.previousSalary ?? source.legacySalary ?? source.salary ?? safeEmp.salary ?? 0;
    return buildPolicyResult(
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

  // No applicable wageHistory: respect fixedSalaryConfig.effectiveFromCycle if querying an earlier cycle
  const currentPolicy = buildPolicyResult(source, safeEmp, {}, false);
  if (
    targetCycle &&
    currentPolicy.wageMode === 'fixed_salary' &&
    currentPolicy.effectiveFromCycle &&
    targetCycle < currentPolicy.effectiveFromCycle
  ) {
    const legacySalary = source.previousSalary ?? source.legacySalary ?? source.salary ?? safeEmp.salary ?? 0;
    return buildPolicyResult(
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
