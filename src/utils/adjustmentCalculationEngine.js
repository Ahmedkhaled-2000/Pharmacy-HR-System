/**
 * adjustmentCalculationEngine.js
 * المحرك الموحد لحساب وإدارة المكافآت والخصومات بمختلف وحدات الاحتساب:
 * (مبلغ ثابت | عدد أيام | عدد ساعات) مع حماية السرية المالية التامة بصفحة مدير الفرع.
 */

import { calculateRatesAndSalaries, isBranchMatch } from './branchMatcher.js';
import { getAuthoritativeEmployeeRates } from './unifiedPayrollEngine.js';
import { resolveEffectiveWagePolicy } from './wagePolicyHelper.js';

export const ADJUSTMENT_UNIT_TYPES = [
  {
    key: 'fixed',
    label: 'مبلغ ثابت (ج.م)',
    shortLabel: 'مبلغ ثابت',
    unitSuffix: 'ج.م',
    icon: '💵',
    step: '1',
    min: '1',
    placeholder: 'مثال: 150',
    quickValues: [50, 100, 150, 200, 300, 500]
  },
  {
    key: 'days',
    label: 'بعدد الأيام (يوم)',
    shortLabel: 'بعدد الأيام',
    unitSuffix: 'يوم',
    icon: '📅',
    step: '0.25',
    min: '0.25',
    placeholder: 'مثال: 1 أو 0.5 أو 2',
    quickValues: [0.25, 0.5, 1, 1.5, 2, 3]
  },
  {
    key: 'hours',
    label: 'بعدد الساعات (ساعة)',
    shortLabel: 'بعدد الساعات',
    unitSuffix: 'ساعة',
    icon: '⏱️',
    step: '0.5',
    min: '0.5',
    placeholder: 'مثال: 2 أو 3.5',
    quickValues: [0.5, 1, 2, 3, 4, 8]
  }
];

export const ADJUSTMENT_QUICK_REASONS = {
  bonus: [
    'تميز في المبيعات وتحقيق التارجت',
    'تغطية عجز وشيفت إضافي بالفرع',
    'إنجاز جرد ومراجعة شاملة بدقة',
    'التزام وانضباط مثالي وحسن التعامل'
  ],
  penalty: [
    'إهمال في العمل أو ترتيب الرفوف',
    'تأخر متكرر غير مبرر عن الموعد',
    'خطأ في الصرف أو العهدة المالية',
    'عدم الالتزام بالزي أو تعليمات العمل'
  ]
};

export function normalizeAdjustmentKind(rawTypeOrItem) {
  const raw = typeof rawTypeOrItem === 'string'
    ? rawTypeOrItem
    : (rawTypeOrItem?.type || rawTypeOrItem?.subType || '');
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'bonus' || clean === 'reward' || clean === 'مكافأة') return 'bonus';
  return 'penalty';
}

export function normalizeAdjustmentUnitType(rawOrItem) {
  if (!rawOrItem) return 'fixed';
  if (typeof rawOrItem === 'string') {
    const clean = rawOrItem.trim().toLowerCase();
    if (clean === 'days' || clean === 'day' || clean === 'deduction_days' || clean === 'bonus_days') return 'days';
    if (clean === 'hours' || clean === 'hour' || clean === 'deduction_hours' || clean === 'bonus_hours') return 'hours';
    return 'fixed';
  }
  const u = String(rawOrItem.unitType || rawOrItem.calculationUnit || rawOrItem.basis || '').trim().toLowerCase();
  if (u === 'days' || u === 'day') return 'days';
  if (u === 'hours' || u === 'hour') return 'hours';
  if (u === 'fixed' || u === 'fixed_amount' || u === 'amount') return 'fixed';
  if (rawOrItem.impactType === 'deduction_days' || parseFloat(rawOrItem.deductionDays) > 0 || parseFloat(rawOrItem.daysCount) > 0) {
    return 'days';
  }
  if (rawOrItem.impactType === 'deduction_hours' || parseFloat(rawOrItem.deductionHours) > 0 || parseFloat(rawOrItem.hoursCount) > 0) {
    return 'hours';
  }
  return 'fixed';
}

export function resolveAdjustmentUnitValue(item, unitTypeOverride = null) {
  if (!item || typeof item !== 'object') return 0;
  const uType = unitTypeOverride || normalizeAdjustmentUnitType(item);
  const directUnitVal = parseFloat(item.unitValue);
  if (Number.isFinite(directUnitVal) && directUnitVal > 0) {
    return Math.round(directUnitVal * 1000) / 1000;
  }
  if (uType === 'days') {
    const d = parseFloat(item.daysCount ?? item.deductionDays ?? item.penaltyDays ?? item.impactVal);
    if (Number.isFinite(d) && d > 0) return Math.round(d * 1000) / 1000;
  }
  if (uType === 'hours') {
    const h = parseFloat(item.hoursCount ?? item.deductionHours ?? item.penaltyHours ?? item.impactVal);
    if (Number.isFinite(h) && h > 0) return Math.round(h * 1000) / 1000;
  }
  const amt = parseFloat(item.amount ?? item.penaltyAmount ?? item.impactVal);
  return Number.isFinite(amt) && amt > 0 ? Math.round(amt * 100) / 100 : 0;
}

export function isPlainAdjustmentRequest(req) {
  if (!req || typeof req !== 'object') return false;
  const t = String(req.type || '').trim().toLowerCase();
  const idStr = String(req.id || '');
  if (req.type === 'penalty_objection' || req.type === 'objection' || Boolean(req.penaltyId) || Boolean(req.objection)) {
    return false;
  }
  if (idStr.startsWith('req_late_') || req.subType === 'lateness' || t === 'late_penalty') {
    return false;
  }
  if (t === 'disciplinary_penalty' || t === 'violation' || req.subType === 'disciplinary_penalty' || idStr.startsWith('disc_')) {
    return false;
  }
  return t === 'bonus' || t === 'reward' || t === 'مكافأة' || t === 'penalty' || t === 'deduction' || t === 'adjustment' || idStr.startsWith('req_adj_') || idStr.startsWith('req_bonus_');
}

export function isFinanciallyPrivateAdjustment(item) {
  if (!item || typeof item !== 'object') return false;
  const uType = normalizeAdjustmentUnitType(item);
  return uType === 'days' || uType === 'hours' || item.hideFinancialEquivalentFromBranch === true;
}

export function formatUnitQuantityArabic(unitType, unitValue) {
  const qty = Number(unitValue) || 0;
  const cleanQty = Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 100) / 100);
  if (unitType === 'days') {
    if (qty === 1) return 'يوم واحد (1 يوم)';
    if (qty === 2) return 'يومان (2 يوم)';
    return `${cleanQty} ${qty >= 3 && qty <= 10 ? 'أيام' : 'يوم'}`;
  }
  if (unitType === 'hours') {
    if (qty === 1) return 'ساعة واحدة (1 س)';
    if (qty === 2) return 'ساعتان (2 س)';
    return `${cleanQty} ${qty >= 3 && qty <= 10 ? 'ساعات' : 'ساعة'}`;
  }
  return `${cleanQty} ج.م`;
}

/**
 * تنسيق عرض القيمة/المدة مع حماية السرية التامة في شاشة مدير الفرع
 */
export function formatAdjustmentDisplayForRole(item, viewerRole = 'branch') {
  const unitType = normalizeAdjustmentUnitType(item);
  const unitValue = resolveAdjustmentUnitValue(item, unitType);
  const amountVal = parseFloat(item?.amount ?? item?.penaltyAmount);
  const hasNumericAmount = Number.isFinite(amountVal) && amountVal > 0;
  const isPrivate = unitType === 'days' || unitType === 'hours' || item?.hideFinancialEquivalentFromBranch === true;

  if (viewerRole === 'branch' && isPrivate) {
    const unitBadge = unitType === 'fixed'
      ? 'محجوب مالياً للسرية'
      : `${unitType === 'days' ? '📅' : '⏱️'} ${formatUnitQuantityArabic(unitType, unitValue)}`;
    return {
      isMasked: true,
      unitType,
      unitValue,
      primaryText: unitBadge,
      secondaryNote: '🔒 يُحتسب المقابل المالي سراً لدى الإدارة العليا دون كشف الراتب',
      shortText: unitBadge
    };
  }

  if (unitType === 'days' || unitType === 'hours') {
    const unitLabel = `${unitType === 'days' ? '📅' : '⏱️'} ${formatUnitQuantityArabic(unitType, unitValue)}`;
    const moneyText = hasNumericAmount ? `${Math.round(amountVal * 100) / 100} ج.م` : 'قيد التقييم المالي';
    return {
      isMasked: false,
      unitType,
      unitValue,
      primaryText: moneyText,
      secondaryNote: unitLabel,
      shortText: hasNumericAmount ? `${unitLabel} (${moneyText})` : unitLabel
    };
  }

  const fixedMoney = hasNumericAmount ? Math.round(amountVal * 100) / 100 : (unitValue || 0);
  return {
    isMasked: false,
    unitType: 'fixed',
    unitValue: fixedMoney,
    primaryText: `${fixedMoney} ج.م`,
    secondaryNote: '💵 مبلغ ثابت',
    shortText: `${fixedMoney} ج.م`
  };
}

/**
 * احتساب الأثر المالي الحقيقي للمكافأة أو الخصم باستخدام محرك أسعار الموظف المعتمد (calculateRatesAndSalaries)
 * مخصص حصراً للإدارة العليا والمالك والباك إند (لا يُعرض لمدير الفرع عند السرية).
 */
export function computeAdjustmentMonetaryBreakdown({
  emp = null,
  employeeId = null,
  branchId = null,
  date = null,
  unitType = 'fixed',
  unitValue = 0,
  explicitAmount = null,
  state = null
}) {
  const cleanUnit = normalizeAdjustmentUnitType(unitType);
  const qty = Math.max(0, parseFloat(unitValue) || 0);
  const resolvedEmp = emp || (state?.employees || []).find(
    (e) => e && (String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)))
  ) || null;

  const targetBranchId = branchId || resolvedEmp?.branchId || null;
  const rates = resolvedEmp
    ? getAuthoritativeEmployeeRates(resolvedEmp, targetBranchId, state, date)
    : { dailyRate: 0, hourlyRate: 0, baseSalary: 0, branchId: targetBranchId, branchName: '', workHoursPerDay: 8, workDaysPerMonth: 26 };

  // في حال كان employee.salary محلياً بدون full state
  let dailyRate = parseFloat(rates.dailyRate) || 0;
  let hourlyRate = parseFloat(rates.hourlyRate) || 0;
  let effectiveWageMode = rates.wageMode || 'monthly_hourly';
  if (resolvedEmp && dailyRate <= 0) {
    const rawMonth = date ? String(date).trim().slice(0, 7) : null;
    const monthStr = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
    const branchDet = targetBranchId && Array.isArray(resolvedEmp.branchesDetails)
      ? resolvedEmp.branchesDetails.find((b) => b && (String(b.branchId) === String(targetBranchId) || String(b.id) === String(targetBranchId) || (b.branchName && b.branchName === targetBranchId)))
      : null;
    const policy = resolveEffectiveWagePolicy(resolvedEmp, branchDet, monthStr);
    effectiveWageMode = policy.wageMode;
    const fallbackSalary = policy.wageMode === 'fixed_salary'
      ? policy.monthlyBaseSalary
      : (parseFloat(resolvedEmp.salary) || policy.salaryInput || 0);
    if (fallbackSalary > 0) {
      const fallbackCalc = calculateRatesAndSalaries({
        salaryInput: fallbackSalary,
        workHoursPerDay: policy.workHoursPerDay || resolvedEmp.workHoursPerDay || resolvedEmp.workHours || 8,
        workDaysPerMonth: policy.workDaysPerMonth || resolvedEmp.workDaysPerMonth || resolvedEmp.workDays || 26,
        breakHours: policy.breakHours ?? resolvedEmp.breakHours ?? resolvedEmp.defaultBreakHours ?? 0,
        wageMode: policy.wageMode
      });
      dailyRate = fallbackCalc.dailyRate;
      hourlyRate = fallbackCalc.hourlyRate;
    }
  }

  let resolvedBranchName = rates.branchName || '';
  if (!resolvedBranchName && targetBranchId && Array.isArray(state?.branches)) {
    const bMatch = state.branches.find((b) => isBranchMatch(targetBranchId, b));
    if (bMatch?.name) resolvedBranchName = bMatch.name;
  }

  let amount = 0;
  let formulaText = '';

  if (cleanUnit === 'days') {
    amount = Math.round(qty * dailyRate * 100) / 100;
    formulaText = `${qty} يوم × ${dailyRate} ج.م/يوم = ${amount} ج.م`;
  } else if (cleanUnit === 'hours') {
    amount = Math.round(qty * hourlyRate * 100) / 100;
    formulaText = `${qty} ساعة × ${hourlyRate} ج.م/ساعة = ${amount} ج.م`;
  } else {
    const rawFixed = explicitAmount !== null && explicitAmount !== undefined && explicitAmount !== ''
      ? parseFloat(explicitAmount)
      : qty;
    amount = Math.max(0, Math.round((Number.isFinite(rawFixed) ? rawFixed : 0) * 100) / 100);
    formulaText = `${amount} ج.م (مبلغ ثابت)`;
  }

  return {
    unitType: cleanUnit,
    unitValue: cleanUnit === 'fixed' ? amount : qty,
    amount,
    dailyRate,
    hourlyRate,
    baseSalary: rates.baseSalary || 0,
    branchId: rates.branchId || targetBranchId || null,
    branchName: resolvedBranchName || 'الفرع الأساسي',
    wageMode: effectiveWageMode,
    formulaText
  };
}

/**
 * بناء كائن طلب مكافأة/خصم من جهة مدير الفرع مع ضمان عدم تسريب أو تضمين أي بيانات مالية سرية للراتب
 */
export function buildPrivacySafeBranchAdjustmentRequest({
  reqId = null,
  emp,
  branch,
  kind = 'bonus',
  unitType = 'fixed',
  unitValue = 0,
  date = null,
  reason = '',
  managerEmp = null
}) {
  const cleanKind = normalizeAdjustmentKind(kind);
  const cleanUnit = normalizeAdjustmentUnitType(unitType);
  const qty = Math.round((parseFloat(unitValue) || 0) * 1000) / 1000;
  const effectiveDate = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const nowIso = new Date().toISOString();
  const id = reqId || `req_adj_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const isPrivate = cleanUnit !== 'fixed';
  const cleanReason = String(reason || '').trim();
  const displayQtyText = formatUnitQuantityArabic(cleanUnit, qty);

  const requestObj = {
    id,
    employeeId: emp?.id,
    employeeName: emp?.name || '',
    employeeCode: emp?.code || '',
    branchId: branch?.id || emp?.branchId || null,
    branchName: branch?.name || '',
    targetBranchId: branch?.id || emp?.branchId || null,
    type: cleanKind === 'bonus' ? 'bonus' : 'penalty',
    subType: cleanKind === 'bonus' ? 'bonus' : 'manual_penalty',
    typeLabel: cleanKind === 'bonus' ? 'إضافة مكافأة / حافز' : 'خصم / جزاء مالي',
    unitType: cleanUnit,
    unitValue: qty,
    ...(cleanUnit === 'days' ? { daysCount: qty } : {}),
    ...(cleanUnit === 'hours' ? { hoursCount: qty } : {}),
    amount: isPrivate ? null : Math.round(qty * 100) / 100,
    hideFinancialEquivalentFromBranch: isPrivate,
    reason: cleanReason,
    details: cleanReason,
    date: effectiveDate,
    status: 'pending_admin',
    branchApproved: true,
    branchDecision: 'approved',
    branchSubmittedAt: nowIso,
    branchApprovedAt: nowIso,
    branchApproverName: managerEmp?.name || branch?.managerName || 'مدير الفرع',
    branchApproverRole: 'مدير فرع',
    branchApproverId: managerEmp?.id || branch?.managerId || null,
    adminApproved: false,
    targetApproval: 'admin_only',
    submittedByBranchManager: true,
    createdBy: 'branch',
    creatorRole: 'branch',
    createdAt: nowIso,
    updatedAt: nowIso
  };

  const notifTitle = cleanKind === 'bonus'
    ? `🎁 طلب مكافأة (${cleanUnit === 'fixed' ? `${qty} ج.م` : displayQtyText}): ${emp?.name || ''}`
    : `⚠️ طلب خصم إداري (${cleanUnit === 'fixed' ? `${qty} ج.م` : displayQtyText}): ${emp?.name || ''}`;

  const notifMessage = isPrivate
    ? `طلب مدير فرع ${branch?.name || ''} ${cleanKind === 'bonus' ? 'صرف مكافأة' : 'تطبيق خصم'} بمقدار (${displayQtyText}) للموظف ${emp?.name || ''} (تُحتسب مالياً لدى الإدارة العليا) — السبب: ${cleanReason}`
    : `طلب مدير فرع ${branch?.name || ''} ${cleanKind === 'bonus' ? 'صرف مكافأة' : 'تطبيق خصم'} بقيمة ${qty} ج.م للموظف ${emp?.name || ''} — السبب: ${cleanReason}`;

  return {
    request: requestObj,
    notification: {
      id: `notif_${id}`,
      requestId: id,
      type: cleanKind === 'bonus' ? 'bonus' : 'penalty',
      title: notifTitle,
      message: notifMessage,
      employeeId: emp?.id,
      employeeName: emp?.name || '',
      employeeCode: emp?.code || '',
      branchId: branch?.id || null,
      branchName: branch?.name || '',
      date: effectiveDate,
      timestamp: nowIso,
      read: false,
      targetRole: 'admin'
    }
  };
}

/**
 * بناء وصف عربي واضح للبند المالي عند الحفظ في adjustments وظهوره بكشف المرتب
 */
export function buildAdjustmentPayrollDescription({ kind, unitType, unitValue, amount, reason, ruleTitle }) {
  const cleanKind = normalizeAdjustmentKind(kind);
  const cleanUnit = normalizeAdjustmentUnitType(unitType);
  const reasonText = String(reason || ruleTitle || '').trim();
  const unitTag = cleanUnit === 'days'
    ? `${formatUnitQuantityArabic('days', unitValue)} · ${amount} ج.م`
    : cleanUnit === 'hours'
      ? `${formatUnitQuantityArabic('hours', unitValue)} · ${amount} ج.م`
      : `${amount} ج.م`;

  const prefix = cleanKind === 'bonus' ? `مكافأة معتمدة (${unitTag})` : `خصم إداري معتمد (${unitTag})`;
  return reasonText ? `${prefix} — ${reasonText}` : prefix;
}

/**
 * تعديل خصائص طلب مكافأة/خصم (أو اعتماده بالتعديلات الجديدة) وتحديث state.adjustments بدقة بدون تكرار
 */
export function mutateAdjustmentRequestAndSyncState({
  req,
  state,
  updates = {},
  actorName = 'الإدارة العليا',
  actorRole = 'admin',
  mode = 'update_attributes' // 'update_attributes' | 'approve_modified'
}) {
  if (!req || !state) return { nextState: state, updatedRequest: req, syncedAdjustment: null, touched: false };

  const nowIso = new Date().toISOString();
  const emp = (state.employees || []).find(
    (e) => e && (String(e.id) === String(req.employeeId) || (req.employeeCode && String(e.code) === String(req.employeeCode)))
  ) || null;

  const origKind = req.originalType ? normalizeAdjustmentKind(req.originalType) : normalizeAdjustmentKind(req);
  const origUnitType = req.originalUnitType ? normalizeAdjustmentUnitType(req.originalUnitType) : normalizeAdjustmentUnitType(req);
  const origUnitValue = req.originalUnitValue !== undefined ? Number(req.originalUnitValue) : resolveAdjustmentUnitValue(req, origUnitType);
  const origBreakdown = computeAdjustmentMonetaryBreakdown({
    emp,
    employeeId: req.employeeId,
    branchId: req.originalBranchId || req.targetBranchId || req.branchId,
    date: req.date || req.startDate,
    unitType: origUnitType,
    unitValue: origUnitValue,
    explicitAmount: req.originalAmount ?? req.amount,
    state
  });

  const nextKind = updates.type ? normalizeAdjustmentKind(updates.type) : normalizeAdjustmentKind(req);
  const nextUnitType = updates.unitType ? normalizeAdjustmentUnitType(updates.unitType) : normalizeAdjustmentUnitType(req);
  const nextUnitValue = updates.unitValue !== undefined && updates.unitValue !== ''
    ? Math.max(0, Math.round((parseFloat(updates.unitValue) || 0) * 1000) / 1000)
    : resolveAdjustmentUnitValue(req, nextUnitType);
  const nextBranchId = updates.targetBranchId !== undefined ? updates.targetBranchId : (req.targetBranchId ?? req.branchId ?? emp?.branchId ?? null);
  const nextDate = String(updates.date || req.date || req.startDate || nowIso.slice(0, 10)).slice(0, 10);
  const nextReason = updates.reason !== undefined ? String(updates.reason).trim() : String(req.reason || req.details || '').trim();
  const nextAdminNote = updates.adminNotes !== undefined ? String(updates.adminNotes).trim() : (req.adminNotes || '');

  const nextBreakdown = computeAdjustmentMonetaryBreakdown({
    emp,
    employeeId: req.employeeId,
    branchId: nextBranchId,
    date: nextDate,
    unitType: nextUnitType,
    unitValue: nextUnitValue,
    explicitAmount: nextUnitType === 'fixed' ? (updates.amount ?? nextUnitValue) : null,
    state
  });

  const isChangedFromOriginal =
    nextKind !== origKind ||
    nextUnitType !== origUnitType ||
    Math.abs(nextUnitValue - origUnitValue) > 0.001 ||
    String(nextBranchId || '') !== String(req.originalBranchId || req.targetBranchId || req.branchId || '') ||
    nextDate !== String(req.originalDate || req.date || '').slice(0, 10) ||
    nextReason !== String(req.originalReason ?? req.reason ?? req.details ?? '').trim();

  const shouldMarkApproved = mode === 'approve_modified' || req.status === 'approved' || req.status === 'modified' || req.adminApproved === true;

  const updatedRequest = {
    ...req,
    type: nextKind === 'bonus' ? 'bonus' : (req.type === 'disciplinary_penalty' ? 'disciplinary_penalty' : 'penalty'),
    subType: nextKind === 'bonus' ? 'bonus' : (req.subType === 'disciplinary_penalty' ? 'disciplinary_penalty' : 'manual_penalty'),
    typeLabel: nextKind === 'bonus' ? 'إضافة مكافأة / حافز' : 'خصم / جزاء مالي',
    unitType: nextUnitType,
    unitValue: nextUnitValue,
    daysCount: nextUnitType === 'days' ? nextUnitValue : undefined,
    hoursCount: nextUnitType === 'hours' ? nextUnitValue : undefined,
    amount: nextBreakdown.amount,
    targetBranchId: nextBranchId || null,
    branchId: nextBranchId || req.branchId || null,
    branchName: nextBreakdown.branchName || req.branchName || '',
    date: nextDate,
    reason: nextReason,
    details: nextReason,
    adminNotes: nextAdminNote || req.adminNotes || '',
    hideFinancialEquivalentFromBranch: nextUnitType !== 'fixed' || Boolean(req.hideFinancialEquivalentFromBranch),
    // سجل المقارنة التاريخي (يحفظ القيمة الأولى المقترحة للأبد)
    originalType: req.originalType || origKind,
    originalUnitType: req.originalUnitType || origUnitType,
    originalUnitValue: req.originalUnitValue !== undefined ? req.originalUnitValue : origUnitValue,
    originalAmount: req.originalAmount !== undefined ? req.originalAmount : origBreakdown.amount,
    originalDate: req.originalDate || String(req.date || nowIso.slice(0, 10)).slice(0, 10),
    originalBranchId: req.originalBranchId !== undefined ? req.originalBranchId : (req.targetBranchId || req.branchId || null),
    originalReason: req.originalReason !== undefined ? req.originalReason : String(req.reason || req.details || '').trim(),
    modifiedByAdmin: Boolean(req.modifiedByAdmin || isChangedFromOriginal),
    isModified: Boolean(req.modifiedByAdmin || isChangedFromOriginal),
    adminEditedAt: isChangedFromOriginal ? nowIso : (req.adminEditedAt || null),
    adminEditedBy: isChangedFromOriginal ? actorName : (req.adminEditedBy || null),
    adminEditedRole: isChangedFromOriginal ? actorRole : (req.adminEditedRole || null),
    decisionRevision: (Number(req.decisionRevision) || 0) + 1,
    decisionUpdatedAt: nowIso,
    updatedAt: nowIso
  };

  if (mode === 'approve_modified') {
    updatedRequest.status = isChangedFromOriginal ? 'modified' : 'approved';
    updatedRequest.adminApproved = true;
    updatedRequest.branchApproved = true;
    updatedRequest.branchDecision = updatedRequest.branchDecision || 'approved';
    updatedRequest.approvedAt = updatedRequest.approvedAt || nowIso;
    updatedRequest.approvedBy = actorName;
  }

  const updateArray = (arr) => Array.isArray(arr)
    ? arr.map((item) => (item && String(item.id) === String(req.id) ? updatedRequest : item))
    : arr;

  let nextAdjustments = Array.isArray(state.adjustments) ? [...state.adjustments] : [];
  let syncedAdjustment = null;
  const removedAdjustmentIds = [];
  let nextDeletedIds = Array.isArray(state._deletedIds) ? [...state._deletedIds] : [];
  const reqIdStr = String(req.id);
  const canonicalId = `${nextKind === 'bonus' ? 'adj_bonus' : 'adj_pen'}_${reqIdStr}`;

  const matchingAdjustments = nextAdjustments.filter(
    (a) => a && (
      String(a.requestId) === reqIdStr ||
      String(a.appliedRequestId) === reqIdStr ||
      String(a.id) === `adj_pen_${reqIdStr}` ||
      String(a.id) === `adj_bonus_${reqIdStr}` ||
      String(a.id) === `adj_disc_${reqIdStr}` ||
      String(a.id) === `adj_req_${reqIdStr}` ||
      String(a.id) === `adj_${reqIdStr}`
    )
  );
  const existingSamePrefix = matchingAdjustments.find((a) => String(a.id) === canonicalId) || null;
  const existingAdjBase = existingSamePrefix || matchingAdjustments[0] || null;
  const adjRevision = Math.max(
    (Number(existingAdjBase?.decisionRevision) || 0) + 1,
    Number(updatedRequest.decisionRevision) || 0,
    1
  );

  for (const prevAdj of matchingAdjustments) {
    if (String(prevAdj.id) !== canonicalId) {
      removedAdjustmentIds.push(String(prevAdj.id));
    }
  }

  if (shouldMarkApproved && nextBreakdown.amount > 0) {
    const desc = buildAdjustmentPayrollDescription({
      kind: nextKind,
      unitType: nextUnitType,
      unitValue: nextUnitValue,
      amount: nextBreakdown.amount,
      reason: nextReason,
      ruleTitle: req.ruleTitle
    });

    syncedAdjustment = {
      ...(existingAdjBase || {}),
      id: canonicalId,
      requestId: req.id,
      appliedRequestId: req.id,
      employeeId: req.employeeId,
      employeeName: emp?.name || req.employeeName || '',
      employeeCode: emp?.code || req.employeeCode || '',
      branchId: nextBranchId || emp?.branchId || null,
      branchName: nextBreakdown.branchName || '',
      type: nextKind === 'bonus' ? 'bonus' : 'deduction',
      subType: req.subType === 'disciplinary_penalty' ? 'disciplinary_penalty' : (nextKind === 'bonus' ? 'bonus' : 'manual_penalty'),
      unitType: nextUnitType,
      unitValue: nextUnitValue,
      daysCount: nextUnitType === 'days' ? nextUnitValue : undefined,
      hoursCount: nextUnitType === 'hours' ? nextUnitValue : undefined,
      hideFinancialEquivalentFromBranch: nextUnitType !== 'fixed' || Boolean(req.hideFinancialEquivalentFromBranch),
      amount: nextBreakdown.amount,
      date: nextDate,
      reason: nextReason || desc,
      description: desc,
      notes: nextAdminNote ? `${desc} (${nextAdminNote})` : desc,
      status: 'approved',
      adminApproved: true,
      modifiedByAdmin: updatedRequest.modifiedByAdmin,
      approvedAt: updatedRequest.approvedAt || existingAdjBase?.approvedAt || nowIso,
      approvedBy: actorName,
      decisionRevision: adjRevision,
      decisionUpdatedAt: nowIso,
      createdAt: existingAdjBase?.createdAt || nowIso,
      updatedAt: nowIso
    };

    const removeSet = new Set(removedAdjustmentIds);
    nextAdjustments = nextAdjustments.filter((a) => a && !removeSet.has(String(a.id)));
    const curIdx = nextAdjustments.findIndex((a) => a && String(a.id) === canonicalId);
    if (curIdx >= 0) {
      nextAdjustments[curIdx] = syncedAdjustment;
    } else {
      nextAdjustments.unshift(syncedAdjustment);
    }
    nextDeletedIds = nextDeletedIds.filter((d) => String(d) !== canonicalId);
  } else if (removedAdjustmentIds.length > 0) {
    const removeSet = new Set(removedAdjustmentIds);
    nextAdjustments = nextAdjustments.filter((a) => a && !removeSet.has(String(a.id)));
  }

  if (removedAdjustmentIds.length > 0) {
    nextDeletedIds = Array.from(new Set([...nextDeletedIds.map(String), ...removedAdjustmentIds])).slice(-25000);
  }

  const nextState = {
    ...state,
    requests: updateArray(state.requests),
    adjustments: nextAdjustments,
    _deletedIds: nextDeletedIds
  };

  return {
    nextState,
    updatedRequest,
    syncedAdjustment,
    removedAdjustmentIds,
    breakdown: nextBreakdown,
    originalBreakdown: origBreakdown,
    isChangedFromOriginal,
    touched: true
  };
}
