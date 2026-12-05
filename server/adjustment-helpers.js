/**
 * server/adjustment-helpers.js
 * مساعدات احتساب ومزامنة المكافآت والخصومات على الخادم (مبلغ ثابت | عدد أيام | عدد ساعات)
 * متطابقة حسابياً 100% مع محرك calculateRatesAndSalaries بالواجهة.
 */

import {
  resolveEffectiveWagePolicyServer,
  calculateFixedSalaryRatesServer,
  resolveBranchDetailForEmployeeServer,
  getPayrollMonthForDateServer
} from './fixed-salary-helpers.js';

export function calculateRatesAndSalariesServer(input = {}) {
  const salaryInput = input?.salaryInput ?? input?.salary ?? input?.baseSalary ?? 0;
  const workHoursPerDay = input?.workHoursPerDay ?? input?.workHours ?? 8;
  const workDaysPerMonth = input?.workDaysPerMonth ?? input?.workDays ?? 26;
  const breakHours = input?.breakHours ?? input?.defaultBreakHours ?? 0;

  const rawSalary = parseFloat(salaryInput) || 0;
  const hours = parseFloat(workHoursPerDay) || 8;
  const days = parseFloat(workDaysPerMonth) || 26;
  const breakH = parseFloat(breakHours) || 0;
  const netHours = Math.max(1, hours - breakH);

  let monthlySalary = 0;
  let dailyRate = 0;
  let hourlyRate = 0;

  if (rawSalary <= 0 || days <= 0 || hours <= 0) {
    return { monthlySalary: 0, dailyRate: 0, hourlyRate: 0, netHours, workHoursPerDay: hours, workDaysPerMonth: days };
  }

  if (rawSalary >= 2000) {
    monthlySalary = rawSalary;
    dailyRate = Math.round((monthlySalary / days) * 100) / 100;
    hourlyRate = Math.round((dailyRate / netHours) * 100) / 100;
  } else if (rawSalary >= 150) {
    monthlySalary = Math.round(rawSalary * hours * 100) / 100;
    dailyRate = Math.round((monthlySalary / days) * 100) / 100;
    hourlyRate = Math.round((dailyRate / netHours) * 100) / 100;
  } else {
    hourlyRate = rawSalary;
    dailyRate = Math.round(hourlyRate * netHours * 100) / 100;
    monthlySalary = Math.round(dailyRate * days * 100) / 100;
  }

  return {
    monthlySalary,
    dailyRate,
    hourlyRate,
    netHours,
    workHoursPerDay: hours,
    workDaysPerMonth: days
  };
}

export function normalizeUnitTypeServer(item) {
  if (!item || typeof item !== 'object') return 'fixed';
  const u = String(item.unitType || item.calculationUnit || item.basis || '').trim().toLowerCase();
  if (u === 'days' || u === 'day') return 'days';
  if (u === 'hours' || u === 'hour') return 'hours';
  if (u === 'fixed' || u === 'fixed_amount' || u === 'amount') return 'fixed';
  if (item.impactType === 'deduction_days' || parseFloat(item.deductionDays) > 0 || parseFloat(item.daysCount) > 0) return 'days';
  if (item.impactType === 'deduction_hours' || parseFloat(item.deductionHours) > 0 || parseFloat(item.hoursCount) > 0) return 'hours';
  return 'fixed';
}

export function resolveAdjustmentAmountServer({ reqObj, empObj = null, targetBranchId = null, orgSettings = null }) {
  if (!reqObj || typeof reqObj !== 'object') return { amount: 0, unitType: 'fixed', unitValue: 0 };
  const unitType = normalizeUnitTypeServer(reqObj);
  const directAmount = parseFloat(reqObj.amount ?? reqObj.penaltyAmount);

  let unitValue = parseFloat(reqObj.unitValue);
  if (!Number.isFinite(unitValue) || unitValue <= 0) {
    if (unitType === 'days') {
      unitValue = parseFloat(reqObj.daysCount ?? reqObj.deductionDays ?? reqObj.penaltyDays ?? reqObj.impactVal) || 0;
    } else if (unitType === 'hours') {
      unitValue = parseFloat(reqObj.hoursCount ?? reqObj.deductionHours ?? reqObj.penaltyHours ?? reqObj.impactVal) || 0;
    } else {
      unitValue = Number.isFinite(directAmount) ? directAmount : (parseFloat(reqObj.impactVal) || 0);
    }
  }

  if (unitType === 'fixed') {
    const fixedAmt = Number.isFinite(directAmount) && directAmount > 0 ? directAmount : (parseFloat(reqObj.impactVal) || unitValue || 0);
    return {
      amount: Math.max(0, Math.round(fixedAmt * 100) / 100),
      unitType: 'fixed',
      unitValue: Math.max(0, Math.round(fixedAmt * 100) / 100)
    };
  }

  const branchRef = targetBranchId || reqObj.targetBranchId || reqObj.branchId || empObj?.branchId || null;
  const reqDateStr = String(reqObj.date || reqObj.startDate || reqObj.createdAt || '').slice(0, 10);
  const cycleMonth = String(
    reqObj.cycleMonth ||
    reqObj.month ||
    (orgSettings && reqDateStr ? getPayrollMonthForDateServer(reqDateStr, orgSettings) : reqDateStr.slice(0, 7)) ||
    ''
  ).slice(0, 7) || null;
  const branchDetail = resolveBranchDetailForEmployeeServer(empObj, branchRef);
  const policy = resolveEffectiveWagePolicyServer(empObj, branchDetail, cycleMonth);

  let calc;
  if (policy.wageMode === 'fixed_salary') {
    calc = calculateFixedSalaryRatesServer({
      monthlyBaseSalary: policy.monthlyBaseSalary,
      workHoursPerDay: policy.workHoursPerDay,
      workDaysPerMonth: policy.workDaysPerMonth,
      breakHours: policy.breakHours
    });
  } else {
    let salary = policy._fromHistory ? policy.salaryInput : (parseFloat(empObj?.salary) || 0);
    let workHours = policy._fromHistory ? policy.workHoursPerDay : (parseFloat(empObj?.workHoursPerDay) || parseFloat(empObj?.workHours) || 8);
    let workDays = policy._fromHistory ? policy.workDaysPerMonth : (parseFloat(empObj?.workDaysPerMonth) || parseFloat(empObj?.workDays) || 26);
    let breakHours = policy._fromHistory ? policy.breakHours : (parseFloat(empObj?.breakHours ?? empObj?.defaultBreakHours) || 0);

    if (!policy._fromHistory && branchDetail) {
      const bdSal = parseFloat(branchDetail.salary);
      if (branchDetail.salary !== undefined && branchDetail.salary !== null && branchDetail.salary !== '' && ((Number.isFinite(bdSal) && bdSal > 0) || branchDetail.explicitZeroSalary)) {
        salary = bdSal || 0;
      }
      workHours = parseFloat(branchDetail.workHoursPerDay) || parseFloat(branchDetail.workHours) || workHours;
      workDays = parseFloat(branchDetail.workDaysPerMonth) || parseFloat(branchDetail.workDays) || workDays;
      breakHours = parseFloat(branchDetail.breakHours) || breakHours;
    }

    calc = calculateRatesAndSalariesServer({
      salaryInput: salary,
      workHoursPerDay: workHours,
      workDaysPerMonth: workDays,
      breakHours
    });
  }

  const rate = unitType === 'days' ? calc.dailyRate : calc.hourlyRate;
  const computed = Math.round(unitValue * rate * 100) / 100;
  const finalAmount = computed > 0 ? computed : (Number.isFinite(directAmount) && directAmount > 0 ? Math.round(directAmount * 100) / 100 : 0);

  return {
    amount: finalAmount,
    unitType,
    unitValue: Math.round(unitValue * 1000) / 1000
  };
}

export function upsertAdjustmentFromRequestServer({
  settings,
  decidedRequest,
  empObj = null,
  normKind = 'bonus',
  nowIso = new Date().toISOString()
}) {
  if (!settings || !decidedRequest) return null;
  if (!Array.isArray(settings.adjustments)) settings.adjustments = [];

  const resolved = resolveAdjustmentAmountServer({
    reqObj: decidedRequest,
    empObj,
    targetBranchId: decidedRequest.targetBranchId || decidedRequest.branchId,
    orgSettings: settings?.orgSettings || null
  });
  if (resolved.amount <= 0) return null;

  const isBonus = normKind === 'bonus';
  const reqIdStr = String(decidedRequest.id);
  const reqDate = String(decidedRequest.date || decidedRequest.startDate || decidedRequest.createdAt || nowIso).slice(0, 10);
  const reasonText = String(decidedRequest.reason || decidedRequest.details || decidedRequest.ruleTitle || '').trim();
  const unitTag = resolved.unitType === 'days'
    ? `${resolved.unitValue} يوم · ${resolved.amount} ج.م`
    : resolved.unitType === 'hours'
      ? `${resolved.unitValue} ساعة · ${resolved.amount} ج.م`
      : `${resolved.amount} ج.م`;
  const desc = `${isBonus ? 'مكافأة معتمدة' : 'خصم إداري معتمد'} (${unitTag})${reasonText ? ` — ${reasonText}` : ''}`;

  const existingIdx = settings.adjustments.findIndex(
    (a) => a && (String(a.requestId) === reqIdStr || String(a.id) === `adj_pen_${reqIdStr}` || String(a.id) === `adj_bonus_${reqIdStr}` || String(a.id) === `adj_disc_${reqIdStr}` || String(a.id) === `adj_req_${reqIdStr}`)
  );

  const existingEntry = existingIdx >= 0 ? settings.adjustments[existingIdx] : null;
  const nextDecisionRev = Math.max(
    (Number(existingEntry?.decisionRevision) || 0) + 1,
    Number(decidedRequest.decisionRevision) || 0,
    1
  );

  const entry = {
    ...(existingEntry || {}),
    id: existingEntry ? existingEntry.id : `${isBonus ? 'adj_bonus' : 'adj_pen'}_${reqIdStr}`,
    requestId: decidedRequest.id,
    appliedRequestId: decidedRequest.id,
    employeeId: decidedRequest.employeeId,
    employeeName: empObj?.name || decidedRequest.employeeName || '',
    employeeCode: empObj?.code || decidedRequest.employeeCode || '',
    branchId: decidedRequest.targetBranchId || decidedRequest.branchId || empObj?.branchId || null,
    branchName: decidedRequest.branchName || '',
    type: isBonus ? 'bonus' : 'deduction',
    subType: decidedRequest.subType === 'disciplinary_penalty' ? 'disciplinary_penalty' : (isBonus ? 'bonus' : 'manual_penalty'),
    unitType: resolved.unitType,
    unitValue: resolved.unitValue,
    daysCount: resolved.unitType === 'days' ? resolved.unitValue : undefined,
    hoursCount: resolved.unitType === 'hours' ? resolved.unitValue : undefined,
    hideFinancialEquivalentFromBranch: resolved.unitType !== 'fixed' || Boolean(decidedRequest.hideFinancialEquivalentFromBranch),
    amount: resolved.amount,
    description: desc,
    notes: decidedRequest.adminNotes ? `${desc} (${decidedRequest.adminNotes})` : desc,
    reason: reasonText || desc,
    date: reqDate,
    status: 'approved',
    adminApproved: true,
    approvedAt: decidedRequest.approvedAt || existingEntry?.approvedAt || nowIso,
    approvedBy: decidedRequest.approvedBy || existingEntry?.approvedBy || 'الإدارة العليا',
    decisionRevision: nextDecisionRev,
    decisionUpdatedAt: nowIso,
    modifiedByAdmin: Boolean(decidedRequest.modifiedByAdmin),
    createdAt: existingEntry?.createdAt || nowIso,
    updatedAt: nowIso
  };

  if (existingIdx >= 0) {
    settings.adjustments[existingIdx] = entry;
  } else {
    settings.adjustments.unshift(entry);
  }
  return entry;
}
