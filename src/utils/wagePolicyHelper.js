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

function normalizeDateOnly(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
  }
  return s.slice(0, 10);
}

function cleanBranchKeyLocal(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .trim()
    .toLowerCase()
    .replace(/^branch_/, '')
    .replace(/^br-?/i, '')
    .replace(/[-_\s]+/g, '');
}

function matchBranchDetailEntry(bd, target) {
  if (!bd || !target) return false;
  const cand = typeof target === 'object'
    ? String(target.branchId || target.id || target.branchCode || target.code || target.branchName || target.name || '').trim()
    : String(target).trim();
  if (!cand) return false;
  const candLow = cand.toLowerCase();
  const candClean = cleanBranchKeyLocal(cand);
  const fields = [bd.branchId, bd.id, bd.branchCode, bd.code, bd.branchName, bd.name].filter(Boolean);
  for (const f of fields) {
    const s = String(f).trim();
    if (s === cand || s.toLowerCase() === candLow) return true;
    const fc = cleanBranchKeyLocal(s);
    if (fc && candClean && fc === candClean) return true;
  }
  return false;
}

/**
 * استخراج تاريخ التعيين الفعلي للفرع بعزل تام:
 * - عند تمرير فرع محدد وله تاريخ تعيين صريح (bd.hireDate)، يُعتمد تاريخ ذلك الفرع حصراً دون تسرب من التعيين العام أو الفروع الأخرى.
 * - عند الاستعلام العام بدون فرع لموظف متعدد الفروع، يُؤخذ أقدم تاريخ تعيين بين التعيين العام والفروع النشطة حتى لا يحجب فرع حديث عملاً أقدم.
 */
export function resolveEffectiveBranchHireDate(emp, branchDetailOrId = null) {
  const globalHire = normalizeDateOnly(emp?.hireDate || emp?.hiring_date || emp?.contractStartDate);
  let bd = null;
  if (branchDetailOrId && typeof branchDetailOrId === 'object' && ('hireDate' in branchDetailOrId || 'salary' in branchDetailOrId || 'wageMode' in branchDetailOrId)) {
    bd = branchDetailOrId;
  } else if (branchDetailOrId) {
    const pool = [
      ...(Array.isArray(emp?.branchesDetails) ? emp.branchesDetails : []),
      ...(Array.isArray(emp?.archivedBranchesDetails) ? emp.archivedBranchesDetails : [])
    ];
    bd = pool.find((b) => matchBranchDetailEntry(b, branchDetailOrId)) || null;
  }
  const branchHire = normalizeDateOnly(bd?.hireDate);
  if (branchDetailOrId) {
    if (branchHire) return branchHire;
    return globalHire || '';
  }
  const candidates = [];
  if (globalHire) candidates.push(globalHire);
  if (Array.isArray(emp?.branchesDetails)) {
    for (const b of emp.branchesDetails) {
      const h = normalizeDateOnly(b?.hireDate);
      if (h) candidates.push(h);
    }
  }
  if (candidates.length === 0) return '';
  return candidates.sort()[0];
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
  const countLeavesInFixedFull = logicType === 'fixed_full'
    ? (cfg.countLeavesInFixedFull !== false)
    : true;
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
    countLeavesInFixedFull,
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

function normalizeAllowanceItemsList(rawList, legacyAmount, legacyTitle, fallbackTitle, defaultPrefix) {
  if (Array.isArray(rawList) && rawList.length > 0) {
    return rawList
      .filter((item) => item && typeof item === 'object')
      .map((item, idx) => ({
        id: item.id || `${defaultPrefix}_${idx + 1}`,
        title: String(item.title ?? item.name ?? fallbackTitle).trim() || fallbackTitle,
        amount: round2(Math.max(0, parseFloat(item.amount) || 0)),
        ...(item.branchId ? { branchId: String(item.branchId) } : {}),
        ...(item.branchName ? { branchName: String(item.branchName) } : {})
      }));
  }
  const singleAmt = round2(Math.max(0, parseFloat(legacyAmount) || 0));
  if (singleAmt > 0) {
    return [{
      id: `${defaultPrefix}_legacy_1`,
      title: String(legacyTitle || fallbackTitle).trim() || fallbackTitle,
      amount: singleAmt
    }];
  }
  return [];
}

function hasAnyAllowanceValue(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if ((parseFloat(obj.transportAllowance) || 0) > 0) return true;
  if ((parseFloat(obj.managementAllowance) || 0) > 0) return true;
  if ((parseFloat(obj.dailyAllowanceAmount) || 0) > 0) return true;
  if ((parseFloat(obj.extraAllowance) || 0) > 0) return true;
  if (Array.isArray(obj.dailyAllowances) && obj.dailyAllowances.some((d) => (parseFloat(d?.amount) || 0) > 0)) return true;
  if (Array.isArray(obj.extraAllowances) && obj.extraAllowances.some((e) => (parseFloat(e?.amount) || 0) > 0)) return true;
  if (Array.isArray(obj.customAllowances) && obj.customAllowances.some((e) => (parseFloat(e?.amount) || 0) > 0)) return true;
  return false;
}

/**
 * تطبيع بدلات فرع محدد (بدل يومي + انتقال + إدارة + بدلات مخصصة)
 * يدعم الوراثة الآمنة للبيانات القديمة على الفرع الرئيسي فقط إذا لم يضبط أي فرع بدلاته بعد
 */
export function normalizeBranchAllowancesHelper(rawAllowancesOrBranch = null, fallbackEmp = null, { allowRootFallback = false } = {}) {
  const bd = rawAllowancesOrBranch && typeof rawAllowancesOrBranch === 'object' ? rawAllowancesOrBranch : {};
  const explicitObj = bd.allowances && typeof bd.allowances === 'object' ? bd.allowances : null;
  const directOnBd = !explicitObj && (
    bd.transportAllowance !== undefined ||
    bd.managementAllowance !== undefined ||
    bd.dailyAllowances !== undefined ||
    bd.dailyAllowanceAmount !== undefined ||
    bd.extraAllowances !== undefined ||
    bd.customAllowances !== undefined ||
    bd.extraAllowance !== undefined
  ) ? bd : null;

  const hasExplicitConfig = Boolean(
    explicitObj?.hasExplicitConfig === true ||
    explicitObj ||
    directOnBd
  );

  const src = explicitObj || directOnBd || (allowRootFallback && fallbackEmp ? fallbackEmp : {});

  const dailyAllowances = normalizeAllowanceItemsList(
    src.dailyAllowances,
    src.dailyAllowanceAmount,
    src.dailyAllowanceTitle,
    'بدل يومي',
    'daily'
  );

  const rawExtra = Array.isArray(src.extraAllowances) && src.extraAllowances.length > 0
    ? src.extraAllowances
    : src.customAllowances;
  const extraAllowances = normalizeAllowanceItemsList(
    rawExtra,
    src.extraAllowance,
    src.extraAllowanceTitle,
    'أجر إضافي',
    'extra'
  );

  const transportAllowance = round2(Math.max(0, parseFloat(src.transportAllowance) || 0));
  const managementAllowance = round2(Math.max(0, parseFloat(src.managementAllowance) || 0));
  const dailyAllowanceRate = round2(dailyAllowances.reduce((sum, item) => sum + (parseFloat(item.amount) || 0), 0));
  const extraAllowancesTotal = round2(extraAllowances.reduce((sum, item) => sum + (parseFloat(item.amount) || 0), 0));
  const fixedMonthlyAllowancesTotal = round2(transportAllowance + managementAllowance + extraAllowancesTotal);

  return {
    hasExplicitConfig,
    transportAllowance,
    managementAllowance,
    dailyAllowances,
    dailyAllowanceAmount: dailyAllowanceRate,
    dailyAllowanceTitle: dailyAllowances[0]?.title || String(src.dailyAllowanceTitle || 'بدل يومي'),
    extraAllowances,
    customAllowances: extraAllowances.map((e) => ({ ...e })),
    extraAllowance: extraAllowancesTotal,
    extraAllowanceTitle: extraAllowances[0]?.title || String(src.extraAllowanceTitle || 'أجر إضافي'),
    dailyAllowanceRate,
    extraAllowancesTotal,
    fixedMonthlyAllowancesTotal
  };
}

/**
 * استخراج بدلات فرع محدد لموظف بدقة، مع عزل التوريث التراثي عن باقي الفروع
 */
export function resolveEmployeeAllowancesByBranch(emp, targetBranchId = null, branchIndex = null) {
  const safeEmp = emp && typeof emp === 'object' ? emp : {};
  const activeDetails = Array.isArray(safeEmp.branchesDetails) ? safeEmp.branchesDetails : [];
  const archivedDetails = Array.isArray(safeEmp.archivedBranchesDetails) ? safeEmp.archivedBranchesDetails : [];
  const allDetails = [...activeDetails, ...archivedDetails];

  const anyExplicitBranchConfig = allDetails.some((b) => Boolean(b?.allowances?.hasExplicitConfig || b?.allowances));

  let matchedBd = null;
  let matchedIdx = -1;
  if (targetBranchId) {
    matchedIdx = activeDetails.findIndex((b) => matchBranchDetailEntry(b, targetBranchId));
    if (matchedIdx >= 0) {
      matchedBd = activeDetails[matchedIdx];
    } else {
      matchedBd = archivedDetails.find((b) => matchBranchDetailEntry(b, targetBranchId)) || null;
    }
  } else if (branchIndex !== null && branchIndex !== undefined && activeDetails[branchIndex]) {
    matchedIdx = branchIndex;
    matchedBd = activeDetails[branchIndex];
  } else if (activeDetails.length > 0) {
    const primaryIdx = safeEmp.branchId
      ? activeDetails.findIndex((b) => matchBranchDetailEntry(b, safeEmp.branchId))
      : 0;
    matchedIdx = primaryIdx >= 0 ? primaryIdx : 0;
    matchedBd = activeDetails[matchedIdx];
  }

  if (matchedBd && (matchedBd.allowances || hasAnyAllowanceValue(matchedBd))) {
    return normalizeBranchAllowancesHelper(matchedBd, safeEmp, { allowRootFallback: false });
  }

  if (!anyExplicitBranchConfig) {
    const primaryBranchRef = safeEmp.branchId || activeDetails[0]?.branchId || '';
    const isPrimaryBranch = !targetBranchId
      || (primaryBranchRef && matchBranchDetailEntry({ branchId: primaryBranchRef }, targetBranchId))
      || matchedIdx === 0;
    if (isPrimaryBranch && hasAnyAllowanceValue(safeEmp)) {
      return normalizeBranchAllowancesHelper({}, safeEmp, { allowRootFallback: true });
    }
  }

  return normalizeBranchAllowancesHelper({}, null, { allowRootFallback: false });
}

/**
 * تجميع إجماليات البدلات عبر كافة الفروع النشطة لتحديث حقول الجذر التوافقية
 */
export function aggregateEmployeeAllowancesRollup(branchesDetails = []) {
  const list = Array.isArray(branchesDetails) ? branchesDetails : [];
  let transportAllowance = 0;
  let managementAllowance = 0;
  let dailyAllowanceAmount = 0;
  let extraAllowance = 0;
  const dailyAllowances = [];
  const extraAllowances = [];

  list.forEach((bd) => {
    if (!bd || typeof bd !== 'object') return;
    const norm = normalizeBranchAllowancesHelper(bd, null, { allowRootFallback: false });
    transportAllowance += norm.transportAllowance;
    managementAllowance += norm.managementAllowance;
    dailyAllowanceAmount += norm.dailyAllowanceRate;
    extraAllowance += norm.extraAllowancesTotal;
    norm.dailyAllowances.forEach((d) => {
      if ((parseFloat(d.amount) || 0) > 0) {
        dailyAllowances.push({
          ...d,
          branchId: bd.branchId || d.branchId || '',
          branchName: bd.branchName || d.branchName || ''
        });
      }
    });
    norm.extraAllowances.forEach((e) => {
      if ((parseFloat(e.amount) || 0) > 0) {
        extraAllowances.push({
          ...e,
          branchId: bd.branchId || e.branchId || '',
          branchName: bd.branchName || e.branchName || ''
        });
      }
    });
  });

  return {
    branchAllowancesEnabled: true,
    transportAllowance: round2(transportAllowance),
    managementAllowance: round2(managementAllowance),
    dailyAllowances,
    dailyAllowanceAmount: round2(dailyAllowanceAmount),
    dailyAllowanceTitle: dailyAllowances[0]?.title || 'بدل يومي',
    extraAllowances,
    customAllowances: extraAllowances.map((e) => ({ ...e })),
    extraAllowance: round2(extraAllowance),
    extraAllowanceTitle: extraAllowances[0]?.title || 'أجر إضافي'
  };
}
