import { loadExcelJS } from './excelExport.js';
import { fmt, arabicMonthLabel, isEmployeeActive, isEmployeeInPayrollCycle } from './formatters.js';
import { getEffectiveShiftHours, computeLatenessFinancialAmount, isApprovedPermissionForDate } from './latePenaltyEngine.js';
import { getEmployeeUnifiedLoans, computeEmployeeLoanDeductionsForPeriod } from './loansEngine.js';
import { buildCycleDataPartition } from './payrollPartitionEngine.js';
import { calculateRatesAndSalaries, resolveEffectiveBranchSalary, isBranchMatch, findBranchSummaryEntry } from './branchMatcher.js';
import { buildPayrollIndexes, computeEmployeeSummaryPure, isCancelledOrRejectedShift } from './payrollSummaryEngine.js';
import { getCycleDateRange, getPayrollMonthForDate } from './periodEngine.js';
import { resolveEffectiveWagePolicy } from './wagePolicyHelper.js';

const XLSX_STYLES = {
  headerBg: 'FF0F766E',        // Deep Teal Header
  subHeaderBg: 'FF115E59',     // Dark Teal Subheader
  kpiBg: 'FFF0FDFA',           // Light Mint Card
  kpiBorder: 'FF0D9488',       // Teal Border
  tableHeadBg: 'FF134E4A',     // Table Header Teal
  tableHeadAlt: 'FF0B3532',    // Table Header Dark Teal
  pinnedTotalBg: 'FF115E59',   // Pinned SUBTOTAL Row Teal
  altRowBg: 'FFF8FAFC',        // Alternating Row Very Light Slate
  highlightGreen: 'FFDCFCE7',  // Light Green
  textGreen: 'FF15803D',       // Green Text
  highlightRed: 'FFFEE2E2',    // Light Red
  textRed: 'FFB91C1C',         // Red Text
  highlightPurple: 'FFF5F3FF', // Light Purple
  textPurple: 'FF7C3AED',      // Purple Text
  totalBg: 'FF0F766E',         // Totals Row Deep Teal
  totalText: 'FFFFFFFF',       // White
  white: 'FFFFFFFF',
  textDark: 'FF1E293B',
  borderGray: 'FFCBD5E1',
  borderSubtle: 'FFE2E8F0'
};

const THIN_BORDER = { style: 'thin', color: { argb: XLSX_STYLES.borderGray } };
const CELL_BORDER = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
const HEADER_BORDER = {
  top: { style: 'medium', color: { argb: 'FF0F766E' } },
  left: THIN_BORDER,
  bottom: { style: 'medium', color: { argb: 'FF0F766E' } },
  right: THIN_BORDER
};

const MONEY_FORMAT = '#,##0.00';
const HOURS_FORMAT = '#,##0.00';
const INT_FORMAT = '#,##0';
const PCT_FORMAT = '0.00%';

const COLS_PAYROLL = 24;

const PAYROLL_HEADERS = [
  'م',
  'كود الموظف',
  'اسم الموظف',
  'المسمى الوظيفي',
  'الفرع',
  'عدد الورديات',
  'ساعات العمل الأساسية',
  'ساعات الوقت الإضافي (+)',
  'سعر الساعة (ج.م)',
  'المستحقات الأساسية (ج.م)',
  'أجر الوقت الإضافي (+)',
  'بدل إدارة (+)',
  'بدل انتقال (+)',
  'بدلات إضافية ويومية (+)',
  'المكافآت (+)',
  'إجمالي الاستحقاقات (+)',
  'خصم التأخير (-)',
  'خصم الغياب (-)',
  'خصومات أخرى (-)',
  'أقساط السلف (-)',
  'أدوية آجل (-)',
  'إجمالي الاستقطاعات (-)',
  'صافي المرتب المستحق (ج.م)',
  'توقيع الاستلام / ملاحظات'
];

const CORE_SHEET_NAMES = {
  master: '📊 ملخص الرواتب والأجور',
  shifts: '⏱️ تفاصيل الورديات والبصمات',
  late: '📜 وقائع تأخيرات اللائحة',
  adjustments: '📝 المكافآت والخصومات',
  loans: '💳 السلف والأدوية الآجل',
  finances: '📈 المصروفات والإيرادات',
  branchRollup: '🏢 ملخص تكاليف الفروع'
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function colNumToLetter(colNum) {
  let num = colNum;
  let str = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    num = Math.floor((num - 1) / 26);
  }
  return str;
}

function quoteSheetName(sheetName) {
  return `'${String(sheetName || '').replace(/'/g, "''")}'`;
}

/**
 * Sanitizes an Excel worksheet name to satisfy Excel's strict 31-char limit,
 * forbidden characters (\/?*[] :), quote rules, and case-insensitive uniqueness.
 */
export function sanitizeExcelSheetName(branchName, usedNames = new Set()) {
  let clean = String(branchName ?? '')
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Excel forbids leading or trailing apostrophes
  clean = clean.replace(/^'+|'+$/g, '').trim();
  if (!clean) clean = 'فرع';

  const usedLower = new Set();
  usedNames.forEach((n) => usedLower.add(String(n).toLowerCase()));

  let base = clean.slice(0, 31).replace(/'+$/g, '').trim() || 'فرع';
  let candidate = base;
  let counter = 2;

  while (usedLower.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    const maxBaseLen = Math.max(1, 31 - suffix.length);
    const trimmedBase = base.slice(0, maxBaseLen).replace(/'+$/g, '').trim() || 'ف';
    candidate = `${trimmedBase}${suffix}`;
    counter++;
  }

  usedNames.add(candidate);
  return candidate;
}

/**
 * Auto-fits columns based on cell text/result length
 */
function autoFitWorksheetColumns(ws, minWidths = {}) {
  ws.columns.forEach((col, idx) => {
    let maxLen = 0;
    col.eachCell({ includeEmpty: false }, (cell, rowNumber) => {
      if (rowNumber <= 3 || cell.isMerged) return;
      let valStr = '';
      if (cell.value !== null && cell.value !== undefined) {
        if (typeof cell.value === 'object' && cell.value.result !== undefined) {
          valStr = typeof cell.value.result === 'number' ? fmt(cell.value.result) : String(cell.value.result);
        } else if (typeof cell.value !== 'object') {
          valStr = String(cell.value);
        }
      }
      if (valStr.length > maxLen && valStr.length < 60) {
        maxLen = valStr.length;
      }
    });
    const colNumber = idx + 1;
    const minW = minWidths[colNumber] || 12;
    col.width = Math.max(minW, Math.min(maxLen + 5, 42));
  });
}

/**
 * Creates formatted Banner Title
 */
function createTitleBanner(ws, startRow, titleText, subtitleText, colSpan) {
  ws.mergeCells(startRow, 1, startRow, colSpan);
  const titleCell = ws.getCell(startRow, 1);
  titleCell.value = titleText;
  titleCell.font = { name: 'Arial', bold: true, size: 16, color: { argb: XLSX_STYLES.white } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.headerBg } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(startRow).height = 36;

  ws.mergeCells(startRow + 1, 1, startRow + 1, colSpan);
  const subCell = ws.getCell(startRow + 1, 1);
  subCell.value = subtitleText;
  subCell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFE6FFFA' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.subHeaderBg } };
  subCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(startRow + 1).height = 24;
}

/**
 * Creates table headers
 */
function applyTableHeaders(ws, rowIdx, headers, bgArgb = XLSX_STYLES.tableHeadBg) {
  headers.forEach((h, i) => {
    const cell = ws.getCell(rowIdx, i + 1);
    cell.value = h;
    cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = HEADER_BORDER;
  });
  ws.getRow(rowIdx).height = 28;
}

/**
 * Writes data row with styles
 */
function writeDataRow(ws, rowIdx, values, options = {}) {
  const { moneyCols = [], hourCols = [], intCols = [], pctCols = [], isAlt = false, highlightCol = null, highlightColor = null } = options;

  values.forEach((v, i) => {
    const colIdx = i + 1;
    const cell = ws.getCell(rowIdx, colIdx);
    cell.value = v;
    cell.font = { name: 'Arial', size: 10.5, color: { argb: XLSX_STYLES.textDark } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = CELL_BORDER;

    if (isAlt) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.altRowBg } };
    }

    if (colIdx === highlightCol && highlightColor) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: highlightColor.bg } };
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: highlightColor.text } };
    }

    if (moneyCols.includes(colIdx)) {
      cell.numFmt = MONEY_FORMAT;
    } else if (hourCols.includes(colIdx)) {
      cell.numFmt = HOURS_FORMAT;
    } else if (intCols.includes(colIdx)) {
      cell.numFmt = INT_FORMAT;
    } else if (pctCols.includes(colIdx)) {
      cell.numFmt = PCT_FORMAT;
    }
  });
  ws.getRow(rowIdx).height = 22;
}

function isEmpMatch(emp, targetId, targetCode) {
  const eId = String(emp?.id || '');
  const eCode = String(emp?.code || '');
  const tId = String(targetId || '');
  const tCode = String(targetCode || '');
  return (
    (eId && (tId === eId || tCode === eId)) ||
    (eCode && (tId === eCode || tCode === eCode))
  );
}

function matchesTerminationGraceCycle(detail, activeTargetMonth, orgSettings, filterFn) {
  if (!detail) return false;
  if (activeTargetMonth) {
    if (detail.payrollGraceCycle && String(detail.payrollGraceCycle).slice(0, 7) === activeTargetMonth) return true;
    if (detail.terminatedCycleMonth && String(detail.terminatedCycleMonth).slice(0, 7) === activeTargetMonth) return true;
    if (detail.terminationDate) {
      const cleanTerm = String(detail.terminationDate).slice(0, 10);
      try {
        if (getPayrollMonthForDate(cleanTerm, orgSettings) === activeTargetMonth) return true;
      } catch {
        if (cleanTerm.slice(0, 7) === activeTargetMonth) return true;
      }
    }
    return false;
  }
  if (detail.terminationDate && typeof filterFn === 'function') {
    return Boolean(filterFn(String(detail.terminationDate).slice(0, 10)));
  }
  return false;
}

function collectEmployeeCandidateBranches(emp, empShifts, allBranches, state, activeTargetMonth, periodStart, periodEnd, filterFn) {
  const candidates = [];

  const resolveBranch = (rawBId, fallbackName = '') => {
    const matched = allBranches.find((b) => isBranchMatch(rawBId, b));
    const canonicalId = matched ? matched.id : rawBId;
    const canonicalName = matched ? matched.name : (fallbackName || 'الفرع الرئيسي');
    const branchCode = matched ? (matched.branchCode || matched.code || matched.id) : (rawBId || '—');
    return {
      branchId: canonicalId,
      branchName: canonicalName,
      branchCode,
      branchObj: matched || { id: canonicalId, name: canonicalName }
    };
  };

  const addCandidate = (rawBId, meta = {}) => {
    if (!rawBId) return;
    const resolved = resolveBranch(rawBId, meta.branchName);
    const existing = candidates.find(
      (c) => isBranchMatch(c.branchId, resolved.branchObj) || String(c.branchId) === String(resolved.branchId)
    );
    if (existing) {
      existing.isPrimary = Boolean(existing.isPrimary || meta.isPrimary);
      existing.isConfigured = Boolean(existing.isConfigured || meta.isConfigured);
      existing.isSecondment = Boolean(existing.isSecondment || meta.isSecondment);
      existing.isArchivedGrace = Boolean(existing.isArchivedGrace || meta.isArchivedGrace);
      existing.hasShifts = Boolean(existing.hasShifts || meta.hasShifts);
      return;
    }
    candidates.push({
      ...resolved,
      isPrimary: Boolean(meta.isPrimary),
      isConfigured: Boolean(meta.isConfigured),
      isSecondment: Boolean(meta.isSecondment),
      isArchivedGrace: Boolean(meta.isArchivedGrace),
      hasShifts: Boolean(meta.hasShifts)
    });
  };

  // 1. Active branches in emp.branchesDetails (exclude terminated unless shifts or grace-cycle match)
  if (Array.isArray(emp.branchesDetails)) {
    emp.branchesDetails.forEach((bd) => {
      if (!bd || !bd.branchId) return;
      const isTerminated = Boolean(
        bd.isResigned ||
        bd.resigned ||
        bd.status === 'resigned' ||
        bd.status === 'cycle_terminated' ||
        bd.status === 'terminated' ||
        bd.isTerminatedInCycle
      );
      if (isTerminated) {
        const hasShiftInBranch = empShifts.some((s) => s.branchId && isBranchMatch(s.branchId, { id: bd.branchId, name: bd.branchName }));
        const hasGrace = matchesTerminationGraceCycle(bd, activeTargetMonth, state?.orgSettings, filterFn);
        if (!hasShiftInBranch && !hasGrace) return;
      }
      const isPrimaryBd = Boolean(emp.branchId && isBranchMatch(bd.branchId, { id: emp.branchId }));
      addCandidate(bd.branchId, { branchName: bd.branchName, isConfigured: true, isPrimary: isPrimaryBd });
    });
  }

  // 2. Primary emp.branchId
  if (emp.branchId) {
    addCandidate(emp.branchId, { branchName: emp.branchName, isPrimary: true, isConfigured: true });
  } else if (candidates.length === 0) {
    const fallbackB = allBranches[0];
    addCandidate(fallbackB?.id || 'main', {
      branchName: fallbackB?.name || 'الفرع الرئيسي',
      isPrimary: true,
      isConfigured: true
    });
  }

  if (candidates.length > 0 && !candidates.some((c) => c.isPrimary)) {
    candidates[0].isPrimary = true;
  }

  // 3. Active / Recalled / Expired secondments intersecting the period
  (state?.secondments || []).forEach((sec) => {
    if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return;
    if (sec.status === 'CANCELLED' || sec.status === 'TRANSFERRED' || sec.status === 'SCHEDULED') return;
    if (sec.status !== 'ACTIVE' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED') return;
    if (!isEmpMatch(emp, sec.employeeId, sec.employeeCode)) return;
    if (!sec.targetBranchId) return;

    const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
    const effEnd = sec.endDate
      ? String(sec.endDate).slice(0, 10)
      : (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');

    if (periodStart && periodEnd) {
      if (sDate > periodEnd || effEnd < periodStart) return;
    } else if (sec.status !== 'ACTIVE') {
      return;
    }

    addCandidate(sec.targetBranchId, { branchName: sec.targetBranchName, isSecondment: true });
  });

  // 4. Archived branches matching termination grace cycle
  if (Array.isArray(emp.archivedBranchesDetails)) {
    emp.archivedBranchesDetails.forEach((ad) => {
      if (!ad || !ad.branchId) return;
      if (matchesTerminationGraceCycle(ad, activeTargetMonth, state?.orgSettings, filterFn)) {
        addCandidate(ad.branchId, { branchName: ad.branchName, isArchivedGrace: true });
      }
    });
  }

  // 5. Any branch with non-cancelled shifts in filterFn
  empShifts.forEach((s) => {
    if (!s.branchId) return;
    addCandidate(s.branchId, { branchName: s.branchName, hasShifts: true });
  });

  // Order: primary first, then configured, then secondments, then others
  candidates.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.isConfigured !== b.isConfigured) return a.isConfigured ? -1 : 1;
    if (a.isSecondment !== b.isSecondment) return a.isSecondment ? 1 : -1;
    return 0;
  });

  return candidates;
}

function buildFixedSalaryNotes(summary) {
  const parts = [];
  const logicType = summary?.fixedLogicType;
  if (logicType === 'fixed_punch_day') {
    parts.push('راتب ثابت - منطق 2 (بالبصمة)');
  } else if (logicType === 'fixed_actual_strict') {
    parts.push('راتب ثابت - منطق 3 (انضباط فعلي)');
  } else {
    parts.push('راتب ثابت - منطق 1 (شامل)');
  }
  if ((summary?.hoursDeficitDaysCount || 0) > 0) {
    parts.push(`لم يتم قضاء عدد الساعات المعتمدة لك (${summary.hoursDeficitDaysCount} يوم)`);
  }
  if ((summary?.unpaidLeaveDaysCount || 0) > 0) {
    parts.push(`إجازة بدون أجر (${summary.unpaidLeaveDaysCount} يوم)`);
  }
  return parts;
}

function mergeUnifiedBranchSummary(bSummary, unifiedEntry) {
  if (!bSummary || !unifiedEntry || unifiedEntry.wageMode !== 'fixed_salary') {
    return bSummary;
  }
  const nextBaseEarnings = round2(unifiedEntry.baseEarnings || 0);
  const nextOtHours = round2(unifiedEntry.approvedOtHours ?? bSummary.approvedOvertimeHours ?? 0);
  const nextOtEarnings = round2(unifiedEntry.otEarnings ?? bSummary.overtimeEarnings ?? 0);
  const nextAbsenceDed = round2(unifiedEntry.absenceDeduction ?? 0);
  const nextUnpaidDed = round2(unifiedEntry.unpaidLeaveDeduction ?? 0);
  const nextDeficitDed = round2(unifiedEntry.fixedHoursDeficitDeduction ?? 0);
  const nextLateDed = round2(unifiedEntry.lateDeduction ?? bSummary.lateDeduction ?? 0);
  const nextTotalDed = round2(
    (bSummary.manualDeduction || 0) +
    (bSummary.loanDeduction || 0) +
    nextAbsenceDed +
    nextUnpaidDed +
    nextDeficitDed +
    nextLateDed
  );
  const nextMgmtAllow = unifiedEntry.managementAllowance ?? bSummary.managementAllowance ?? 0;
  const nextTransAllow = unifiedEntry.transportAllowance ?? bSummary.transportAllowance ?? 0;
  const nextExtraAllow = unifiedEntry.extraAllowance ?? bSummary.extraAllowance ?? 0;
  const nextDailyAllow = unifiedEntry.dailyAllowanceTotal ?? bSummary.dailyAllowanceTotal ?? 0;
  const nextTotalAllowances = unifiedEntry.totalAllowances ?? bSummary.totalAllowances ?? 0;
  const nextNet = round2(
    nextBaseEarnings +
    nextOtEarnings +
    (bSummary.totalBonus || 0) +
    nextTotalAllowances -
    nextTotalDed
  );

  return {
    ...bSummary,
    wageMode: 'fixed_salary',
    fixedLogicType: unifiedEntry.fixedLogicType ?? bSummary.fixedLogicType,
    hours: unifiedEntry.hours ?? bSummary.hours,
    baseEarnings: nextBaseEarnings,
    rate: unifiedEntry.rate ?? bSummary.rate,
    hourlyRate: unifiedEntry.hourlyRate ?? bSummary.hourlyRate,
    dailyRate: unifiedEntry.dailyRate ?? bSummary.dailyRate,
    approvedOvertimeHours: nextOtHours,
    overtimeEarnings: nextOtEarnings,
    managementAllowance: nextMgmtAllow,
    transportAllowance: nextTransAllow,
    extraAllowance: nextExtraAllow,
    dailyAllowanceTotal: nextDailyAllow,
    totalAllowances: nextTotalAllowances,
    absenceDaysCount: unifiedEntry.absenceDaysCount ?? bSummary.absenceDaysCount,
    absenceDeduction: nextAbsenceDed,
    unpaidLeaveDaysCount: unifiedEntry.unpaidLeaveDaysCount ?? bSummary.unpaidLeaveDaysCount,
    unpaidLeaveDeduction: nextUnpaidDed,
    hoursDeficitDaysCount: unifiedEntry.hoursDeficitDaysCount ?? bSummary.hoursDeficitDaysCount,
    fixedHoursDeficitDeduction: nextDeficitDed,
    fixedStrictLateMinutes: unifiedEntry.fixedStrictLateMinutes ?? bSummary.fixedStrictLateMinutes,
    fixedStrictEarlyMinutes: unifiedEntry.fixedStrictEarlyMinutes ?? bSummary.fixedStrictEarlyMinutes,
    fixedStrictTimeDeduction: unifiedEntry.fixedStrictTimeDeduction ?? bSummary.fixedStrictTimeDeduction,
    tieredLateDeduction: unifiedEntry.tieredLateDeduction ?? bSummary.tieredLateDeduction,
    lateDeduction: nextLateDed,
    totalDeduction: nextTotalDed,
    netSalary: nextNet
  };
}

function buildPayrollRowModel({ emp, branchMeta, branchDisplay, summary, shiftCount }) {
  const isFixedSalary = summary?.wageMode === 'fixed_salary';
  const hours = round2(summary.hours || 0);
  const overtimeHours = round2(summary.approvedOvertimeHours || 0);
  const rawRate = Number(
    isFixedSalary
      ? (summary.hourlyRate || summary.rate || 0)
      : (summary.rate || summary.hourlyRate || 0)
  );
  const targetBaseEarnings = round2(summary.baseEarnings || 0);

  let rate = rawRate;
  let baseEarnings = targetBaseEarnings;
  if (!isFixedSalary) {
    if (hours > 0 && targetBaseEarnings > 0) {
      if (Math.abs(round2(hours * rate) - targetBaseEarnings) > 0.02) {
        rate = summary.baseEarnings / hours;
      }
    } else if (hours > 0 && targetBaseEarnings === 0) {
      rate = 0;
    }
    baseEarnings = hours > 0 ? round2(hours * rate) : 0;
  }

  const overtimeEarnings = overtimeHours > 0 ? round2(overtimeHours * rate) : 0;

  const managementAllowance = round2(summary.managementAllowance || 0);
  const transportAllowance = round2(summary.transportAllowance || 0);
  let extraAndDailyAllowance = round2(
    (summary.extraAllowance || 0) +
    (summary.dailyAllowanceTotal || 0) +
    (summary.secondmentAllowance || 0)
  );
  const totalBonus = round2(summary.totalBonus || 0);

  const lateDeduction = round2(summary.lateDeduction || 0);
  const absenceDeduction = isFixedSalary
    ? round2((summary.absenceDeduction || 0) + (summary.unpaidLeaveDeduction || 0) + (summary.fixedHoursDeficitDeduction || 0))
    : round2(summary.absenceDeduction || 0);
  let manualDeduction = round2(summary.manualDeduction || 0);
  const loanDeduction = round2(summary.loanDeduction || 0);
  const isMedsLoanItem = (it) => ['meds', 'credit_medicine', 'medication'].includes(String(it?.type || it?.rawType || '').trim().toLowerCase());
  const breakdownItems = Array.isArray(summary.loansBreakdown) ? summary.loansBreakdown : [];
  let medsDeduction = 0;
  let cashLoanDeduction = 0;
  if (summary.cashLoanDeduction !== undefined && summary.medsDeduction !== undefined) {
    cashLoanDeduction = round2(summary.cashLoanDeduction || 0);
    medsDeduction = round2(summary.medsDeduction || 0);
  } else if (breakdownItems.length > 0) {
    medsDeduction = round2(breakdownItems.filter(isMedsLoanItem).reduce((s, it) => s + (parseFloat(it?.deductedThisMonth) || 0), 0));
    cashLoanDeduction = round2(Math.max(0, loanDeduction - medsDeduction));
  } else {
    medsDeduction = round2(summary.medsDeduction || 0);
    cashLoanDeduction = round2(Math.max(0, loanDeduction - medsDeduction));
  }

  const targetNet = round2(summary.netSalary || 0);
  const currentAdd = round2(baseEarnings + overtimeEarnings + managementAllowance + transportAllowance + extraAndDailyAllowance + totalBonus);
  const currentDed = round2(lateDeduction + absenceDeduction + manualDeduction + cashLoanDeduction + medsDeduction);
  const currentNet = round2(currentAdd - currentDed);
  const pennyDiff = round2(targetNet - currentNet);

  const notesParts = isFixedSalary ? buildFixedSalaryNotes(summary) : [];
  if (branchMeta.isSecondment) notesParts.push('انتداب');
  if (Math.abs(pennyDiff) > 0) {
    if (pennyDiff > 0) {
      extraAndDailyAllowance = round2(extraAndDailyAllowance + pennyDiff);
      notesParts.push(`تسوية إجازة/تقريب (+${pennyDiff.toFixed(2)})`);
    } else if (extraAndDailyAllowance >= Math.abs(pennyDiff)) {
      extraAndDailyAllowance = round2(extraAndDailyAllowance - Math.abs(pennyDiff));
      notesParts.push(`تسوية تقريب (${pennyDiff.toFixed(2)})`);
    } else {
      manualDeduction = round2(manualDeduction + Math.abs(pennyDiff));
      notesParts.push(`تسوية تقريب (${pennyDiff.toFixed(2)})`);
    }
  }

  const totalAdditions = round2(baseEarnings + overtimeEarnings + managementAllowance + transportAllowance + extraAndDailyAllowance + totalBonus);
  const totalDeductions = round2(lateDeduction + absenceDeduction + manualDeduction + cashLoanDeduction + medsDeduction);
  const netSalary = round2(totalAdditions - totalDeductions);

  if (netSalary <= 0) {
    notesParts.push('مستنفذ / رصيد سالب');
  }

  return {
    empId: emp.id,
    empCode: emp.code || '—',
    empName: emp.name || 'موظف',
    jobTitle: emp.jobTitle || 'كادر',
    branchId: branchMeta.branchId,
    branchName: branchMeta.branchName,
    branchCode: branchMeta.branchCode,
    branchObj: branchMeta.branchObj,
    branchDisplay,
    isPrimary: branchMeta.isPrimary,
    isSecondment: branchMeta.isSecondment,
    isFixedSalary,
    fixedLogicType: summary?.fixedLogicType || null,
    shiftCount,
    hours,
    overtimeHours,
    rate,
    baseEarnings,
    overtimeEarnings,
    managementAllowance,
    transportAllowance,
    extraAndDailyAllowance,
    totalBonus,
    totalAdditions,
    lateDeduction,
    absenceDeduction,
    manualDeduction,
    cashLoanDeduction,
    medsDeduction,
    loanDeduction,
    totalDeductions,
    netSalary,
    notes: notesParts.join(' | ')
  };
}

function summarizeRows(rows) {
  const rowCount = rows.length;
  const totalShifts = rows.reduce((s, r) => s + r.shiftCount, 0);
  const totalHours = round2(rows.reduce((s, r) => s + r.hours, 0));
  const totalOtHours = round2(rows.reduce((s, r) => s + r.overtimeHours, 0));
  const avgRate = rowCount > 0 ? round2(rows.reduce((s, r) => s + r.rate, 0) / rowCount) : 0;
  const totalBase = round2(rows.reduce((s, r) => s + r.baseEarnings, 0));
  const totalOtPay = round2(rows.reduce((s, r) => s + r.overtimeEarnings, 0));
  const totalMgmt = round2(rows.reduce((s, r) => s + r.managementAllowance, 0));
  const totalTransport = round2(rows.reduce((s, r) => s + r.transportAllowance, 0));
  const totalExtraDaily = round2(rows.reduce((s, r) => s + r.extraAndDailyAllowance, 0));
  const totalBonus = round2(rows.reduce((s, r) => s + r.totalBonus, 0));
  const totalAdditions = round2(rows.reduce((s, r) => s + r.totalAdditions, 0));
  const totalLate = round2(rows.reduce((s, r) => s + r.lateDeduction, 0));
  const totalAbsence = round2(rows.reduce((s, r) => s + r.absenceDeduction, 0));
  const totalManualDed = round2(rows.reduce((s, r) => s + r.manualDeduction, 0));
  const totalCashLoans = round2(rows.reduce((s, r) => s + (r.cashLoanDeduction || 0), 0));
  const totalMeds = round2(rows.reduce((s, r) => s + (r.medsDeduction || 0), 0));
  const totalLoans = round2(rows.reduce((s, r) => s + r.loanDeduction, 0));
  const totalDeductions = round2(rows.reduce((s, r) => s + r.totalDeductions, 0));
  const totalNetSalary = round2(rows.reduce((s, r) => s + r.netSalary, 0));

  return {
    rowCount,
    totalShifts,
    totalHours,
    totalOtHours,
    avgRate,
    totalBase,
    totalOtPay,
    totalMgmt,
    totalTransport,
    totalExtraDaily,
    totalBonus,
    totalAdditions,
    totalLate,
    totalAbsence,
    totalManualDed,
    totalCashLoans,
    totalMeds,
    totalLoans,
    totalDeductions,
    totalNetSalary
  };
}

/**
 * Pure model builder for the Comprehensive Payroll Workbook.
 * Splits multi-branch & secondment employees into per-branch rows without duplicating
 * fixed allowances or loans, and reconciles every employee's rows to their unified netSalary.
 */
export function buildPayrollWorkbookModel({
  state,
  filterFn,
  mode = 'month',
  monthPicker,
  customStart,
  customEnd,
  computeEmpSummary,
  computeGrandPayroll
}) {
  const safeState = state || {};
  const orgName = safeState?.orgSettings?.orgName || 'مجموعة صيدليات الشركة';
  const now = new Date();
  const formattedDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const formattedTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const formattedNow = `${formattedDate} ${formattedTime}`;

  const isCustom = mode === 'all_range' || mode === 'custom';
  const activeTargetMonth = !isCustom ? (monthPicker || formattedDate.slice(0, 7)) : null;

  let periodLabel;
  let fileName;
  let periodStart = null;
  let periodEnd = null;

  if (isCustom && customStart && customEnd) {
    periodLabel = `من ${customStart} إلى ${customEnd}`;
    fileName = `كشف-الرواتب-والتقارير-المالية-الشاملة-من-${customStart}-إلى-${customEnd}.xlsx`;
    periodStart = String(customStart).slice(0, 10);
    periodEnd = String(customEnd).slice(0, 10);
  } else {
    periodLabel = arabicMonthLabel(activeTargetMonth);
    fileName = `كشف-الرواتب-والتقارير-المالية-الشاملة-${activeTargetMonth}.xlsx`;
    const cycleRange = getCycleDateRange(activeTargetMonth, safeState.orgSettings);
    periodStart = cycleRange?.startDate || `${activeTargetMonth}-01`;
    periodEnd = cycleRange?.endDate || `${activeTargetMonth}-31`;
  }

  const effectiveFilterFn = typeof filterFn === 'function'
    ? filterFn
    : ((d) => {
      if (!d) return false;
      const clean = String(d).slice(0, 10);
      if (periodStart && periodEnd) return clean >= periodStart && clean <= periodEnd;
      return true;
    });

  const employees = (safeState.employees || []).filter((e) => {
    if (!e || !e.id) return false;
    if (isEmployeeActive(e)) return true;
    return !isCustom && activeTargetMonth
      ? isEmployeeInPayrollCycle(e, activeTargetMonth, null, safeState.orgSettings)
      : false;
  });

  const branches = safeState.branches || [];
  const shifts = (safeState.shifts || []).filter((s) => s && s.date && effectiveFilterFn(s.date));
  const lateIncidents = (safeState.lateIncidents || []).filter((inc) => inc && inc.date && effectiveFilterFn(inc.date));
  const adjustments = (safeState.adjustments || []).filter((a) => a && a.date && effectiveFilterFn(a.date));

  const existingPartition = safeState?._payrollPartition;
  const isPartitionValidForTarget = Boolean(
    existingPartition?._isPayrollPartition &&
    (!activeTargetMonth || existingPartition.monthStr === activeTargetMonth)
  );
  const sharedPartition = isPartitionValidForTarget
    ? existingPartition
    : buildCycleDataPartition(safeState, activeTargetMonth);
  const pState = sharedPartition && !isPartitionValidForTarget
    ? { ...safeState, _payrollPartition: sharedPartition }
    : safeState;
  const sharedIndexes = buildPayrollIndexes(pState, activeTargetMonth);

  const resolveEmpSummary = (empId, targetBranchId = null) => {
    if (typeof computeEmpSummary === 'function') {
      const res = computeEmpSummary(empId, effectiveFilterFn, activeTargetMonth, targetBranchId, sharedIndexes, pState);
      if (res) return res;
    }
    return computeEmployeeSummaryPure(empId, pState, {
      filterFn: effectiveFilterFn,
      monthStr: activeTargetMonth,
      targetBranchId,
      indexes: sharedIndexes
    });
  };

  const grandPayroll = typeof computeGrandPayroll === 'function'
    ? computeGrandPayroll(effectiveFilterFn, activeTargetMonth)
    : (() => {
      const perEmp = {};
      employees.forEach((e) => {
        perEmp[e.id] = resolveEmpSummary(e.id, null);
      });
      return {
        perEmp,
        totalHours: Object.values(perEmp).reduce((s, r) => s + (r.hours || 0), 0),
        totalBaseEarnings: Object.values(perEmp).reduce((s, r) => s + (r.baseEarnings || 0), 0),
        totalOvertimeHours: Object.values(perEmp).reduce((s, r) => s + (r.approvedOvertimeHours || 0), 0),
        totalOvertimeEarnings: Object.values(perEmp).reduce((s, r) => s + (r.overtimeEarnings || 0), 0),
        totalBonus: Object.values(perEmp).reduce((s, r) => s + (r.totalBonus || 0), 0),
        totalAllowances: Object.values(perEmp).reduce((s, r) => s + (r.totalAllowances || 0), 0),
        totalDeduction: Object.values(perEmp).reduce((s, r) => s + (r.totalDeduction || 0), 0),
        totalNetSalary: Object.values(perEmp).reduce((s, r) => s + (r.netSalary || 0), 0)
      };
    })();

  const allUnifiedLoans = [];
  employees.forEach((emp) => {
    const empUnified = getEmployeeUnifiedLoans(emp.id, pState);
    allUnifiedLoans.push(...empUnified);
  });
  const loans = allUnifiedLoans.length > 0 ? allUnifiedLoans : (safeState.loans || []);
  const finances = (safeState.finances || safeState.incomeExpenses || []).filter((f) => f && f.date && effectiveFilterFn(f.date));

  const masterRows = [];

  employees.forEach((emp) => {
    const empNonCancelledShifts = shifts.filter(
      (s) => !isCancelledOrRejectedShift(s) && isEmpMatch(emp, s.employeeId, s.employeeCode)
    );
    const candidates = collectEmployeeCandidateBranches(
      emp,
      empNonCancelledShifts,
      branches,
      pState,
      activeTargetMonth,
      periodStart,
      periodEnd,
      effectiveFilterFn
    );

    const unifiedSummary = grandPayroll?.perEmp?.[emp.id] || resolveEmpSummary(emp.id, null);
    let empRows = [];

    if (candidates.length <= 1) {
      const bMeta = candidates[0] || {
        branchId: emp.branchId || 'main',
        branchName: branches.find((b) => isBranchMatch(emp.branchId, b))?.name || 'الفرع الرئيسي',
        branchCode: emp.branchId || '—',
        branchObj: { id: emp.branchId || 'main' },
        isPrimary: true,
        isSecondment: false
      };
      const bDisplay = bMeta.isSecondment ? `${bMeta.branchName} (انتداب)` : bMeta.branchName;
      empRows.push(
        buildPayrollRowModel({
          emp,
          branchMeta: bMeta,
          branchDisplay: bDisplay,
          summary: unifiedSummary,
          shiftCount: empNonCancelledShifts.length
        })
      );
    } else {
      const candidateResults = candidates.map((bMeta) => {
        const rawBranchSummary = resolveEmpSummary(emp.id, bMeta.branchId);
        const unifiedEntry = findBranchSummaryEntry(unifiedSummary?.perBranch, bMeta.branchId);
        const bSummary = mergeUnifiedBranchSummary(rawBranchSummary, unifiedEntry);
        const bShifts = empNonCancelledShifts.filter((s) =>
          s.branchId ? isBranchMatch(s.branchId, bMeta.branchObj) : bMeta.isPrimary
        );
        const hasActivity = Boolean(
          bShifts.length > 0 ||
          (bSummary.hours || 0) > 0 ||
          (bSummary.approvedOvertimeHours || 0) > 0 ||
          (bSummary.baseEarnings || 0) > 0 ||
          (bSummary.overtimeEarnings || 0) > 0 ||
          (bSummary.totalAllowances || 0) > 0 ||
          (bSummary.totalBonus || 0) > 0 ||
          (bSummary.totalDeduction || 0) > 0 ||
          Math.abs(bSummary.netSalary || 0) > 0
        );
        return { bMeta, bSummary, bShifts, hasActivity };
      });

      let activeResults = candidateResults.filter((r) => r.hasActivity);
      if (activeResults.length === 0) {
        const primaryItem = candidateResults.find((r) => r.bMeta.isPrimary) || candidateResults[0];
        activeResults = primaryItem ? [primaryItem] : [];
      }

      const isMultiRow = activeResults.length > 1;
      empRows = activeResults.map(({ bMeta, bSummary, bShifts }) => {
        let bDisplay = bMeta.branchName;
        if (bMeta.isSecondment) {
          bDisplay = `${bMeta.branchName} (انتداب)`;
        } else if (isMultiRow) {
          bDisplay = bMeta.isPrimary
            ? `${bMeta.branchName} (فرع أساسي - متعدد الفروع)`
            : `${bMeta.branchName} (فرع إضافي - متعدد الفروع)`;
        }
        return buildPayrollRowModel({
          emp,
          branchMeta: bMeta,
          branchDisplay: bDisplay,
          summary: bSummary,
          shiftCount: bShifts.length
        });
      });
    }

    // Reconcile employee's split rows to exact unified netSalary (to the piaster)
    if (empRows.length > 0) {
      const sumBranchNet = round2(empRows.reduce((s, r) => s + r.netSalary, 0));
      const unifiedNet = round2(unifiedSummary?.netSalary || 0);
      const empDelta = round2(unifiedNet - sumBranchNet);
      if (Math.abs(empDelta) > 0) {
        const primaryRow = empRows.find((r) => r.isPrimary) || empRows[0];
        if (empDelta > 0) {
          primaryRow.extraAndDailyAllowance = round2(primaryRow.extraAndDailyAllowance + empDelta);
        } else if (primaryRow.extraAndDailyAllowance >= Math.abs(empDelta)) {
          primaryRow.extraAndDailyAllowance = round2(primaryRow.extraAndDailyAllowance - Math.abs(empDelta));
        } else {
          primaryRow.manualDeduction = round2(primaryRow.manualDeduction + Math.abs(empDelta));
        }
        primaryRow.totalAdditions = round2(
          primaryRow.baseEarnings +
          primaryRow.overtimeEarnings +
          primaryRow.managementAllowance +
          primaryRow.transportAllowance +
          primaryRow.extraAndDailyAllowance +
          primaryRow.totalBonus
        );
        primaryRow.totalDeductions = round2(
          primaryRow.lateDeduction +
          primaryRow.absenceDeduction +
          primaryRow.manualDeduction +
          (primaryRow.cashLoanDeduction || 0) +
          (primaryRow.medsDeduction || 0)
        );
        primaryRow.netSalary = round2(primaryRow.totalAdditions - primaryRow.totalDeductions);
        primaryRow.notes = [
          primaryRow.notes,
          `تسوية مطابقة إجمالي الموظف (${empDelta > 0 ? '+' : ''}${empDelta.toFixed(2)})`
        ].filter(Boolean).join(' | ');
      }
      masterRows.push(...empRows);
    }
  });

  // Build per-branch sheet descriptors & grouped rows
  const usedSheetNames = new Set(Object.values(CORE_SHEET_NAMES));
  const branchSheets = [];

  const registerBranch = (branchObj) => {
    const bId = branchObj.id || branchObj.branchId || 'main';
    const bName = branchObj.name || branchObj.branchName || 'الفرع الرئيسي';
    const bCode = branchObj.branchCode || branchObj.code || bId;
    const sheetName = sanitizeExcelSheetName(bName, usedSheetNames);
    const bRows = masterRows.filter(
      (r) => isBranchMatch(r.branchId, branchObj) || String(r.branchId) === String(bId)
    );
    branchSheets.push({
      branchId: bId,
      branchName: bName,
      branchCode: bCode,
      branchObj,
      sheetName,
      rows: bRows,
      totals: summarizeRows(bRows)
    });
  };

  branches.forEach((br) => {
    if (br) registerBranch(br);
  });

  masterRows.forEach((r) => {
    const alreadyCovered = branchSheets.some(
      (bs) => isBranchMatch(r.branchId, bs.branchObj) || String(bs.branchId) === String(r.branchId)
    );
    if (!alreadyCovered) {
      registerBranch({ id: r.branchId, name: r.branchName, branchCode: r.branchCode });
    }
  });

  return {
    orgName,
    now,
    formattedDate,
    formattedNow,
    periodLabel,
    fileName,
    activeTargetMonth,
    employees,
    branches,
    shifts,
    lateIncidents,
    adjustments,
    loans,
    finances,
    masterRows,
    masterTotals: summarizeRows(masterRows),
    branchSheets,
    grandPayroll,
    pState
  };
}

/**
 * Renders the 23-column live-formula payroll sheet (used identically for Master Sheet 1 and Per-Branch Sheets).
 */
function renderPayrollLedgerSheet(ws, {
  titleText,
  subtitleText,
  sectionBannerText,
  kpiNetTitle,
  rows,
  totals,
  totalLabelText,
  isBranchSheet = false
}) {
  createTitleBanner(ws, 1, titleText, subtitleText, COLS_PAYROLL);

  // Row 3 spacer
  ws.getRow(3).height = 10;

  // Rows 4-5: Live KPI Cards linked to Row 8
  const kpiRow1 = 4;
  const kpiRow2 = 5;

  const kpiDefs = [
    {
      c1: 1, c2: 4,
      title: '⏱️ إجمالي ساعات العمل الأساسية',
      formula: 'G8',
      result: totals.totalHours,
      numFmt: '#,##0.00 "ساعة"',
      titleColor: 'FF0F766E', bg: 'FFF0FDFA', fontSize: 14
    },
    {
      c1: 5, c2: 8,
      title: '💰 المستحقات والوقت الإضافي (+)',
      formula: 'J8+K8',
      result: round2(totals.totalBase + totals.totalOtPay),
      numFmt: '#,##0.00 "ج.م"',
      titleColor: 'FF0369A1', bg: 'FFE0F2FE', fontSize: 14
    },
    {
      c1: 9, c2: 12,
      title: '🎁 إجمالي البدلات والمكافآت (+)',
      formula: 'L8+M8+N8+O8',
      result: round2(totals.totalMgmt + totals.totalTransport + totals.totalExtraDaily + totals.totalBonus),
      numFmt: '#,##0.00 "ج.م"',
      titleColor: 'FF15803D', bg: 'FFDCFCE7', fontSize: 14
    },
    {
      c1: 13, c2: 17,
      title: '🔻 إجمالي الخصومات والاستقطاعات (-)',
      formula: 'V8',
      result: totals.totalDeductions,
      numFmt: '#,##0.00 "ج.م"',
      titleColor: 'FFB91C1C', bg: 'FFFEE2E2', fontSize: 14
    },
    {
      c1: 18, c2: COLS_PAYROLL,
      title: kpiNetTitle,
      formula: 'W8',
      result: totals.totalNetSalary,
      numFmt: '#,##0.00 "ج.م"',
      titleColor: 'FF134E4A', bg: 'FFE6FFFA', fontSize: 16
    }
  ];

  kpiDefs.forEach((k) => {
    ws.mergeCells(kpiRow1, k.c1, kpiRow1, k.c2);
    ws.mergeCells(kpiRow2, k.c1, kpiRow2, k.c2);
    const tCell = ws.getCell(kpiRow1, k.c1);
    tCell.value = k.title;
    tCell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: k.titleColor } };
    tCell.alignment = { horizontal: 'center', vertical: 'middle' };
    tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: k.bg } };
    tCell.border = CELL_BORDER;

    const vCell = ws.getCell(kpiRow2, k.c1);
    vCell.value = { formula: k.formula, result: k.result };
    vCell.numFmt = k.numFmt;
    vCell.font = { name: 'Arial', bold: true, size: k.fontSize, color: { argb: k.titleColor } };
    vCell.alignment = { horizontal: 'center', vertical: 'middle' };
    vCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: k.bg } };
    vCell.border = CELL_BORDER;
  });

  ws.getRow(kpiRow1).height = 22;
  ws.getRow(kpiRow2).height = 28;
  ws.getRow(6).height = 10;

  // Row 7: Section Banner
  ws.mergeCells(7, 1, 7, COLS_PAYROLL);
  const tblHeadBanner = ws.getCell(7, 1);
  tblHeadBanner.value = sectionBannerText;
  tblHeadBanner.font = { name: 'Arial', bold: true, size: 12, color: { argb: XLSX_STYLES.white } };
  tblHeadBanner.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.subHeaderBg } };
  tblHeadBanner.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(7).height = 26;

  // Helper to populate a SUBTOTAL totals bar at targetRow
  const startDataRow = 10;
  const hasRows = rows.length > 0;
  const endDataRow = hasRows ? startDataRow + rows.length - 1 : 10;

  const populateSubtotalRow = (targetRow, labelText, bgArgb) => {
    ws.mergeCells(targetRow, 1, targetRow, 2);
    const lblCell = ws.getCell(targetRow, 1);
    lblCell.value = labelText;
    lblCell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: XLSX_STYLES.white } };
    lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
    lblCell.alignment = { horizontal: 'center', vertical: 'middle' };
    lblCell.border = CELL_BORDER;

    const countCell = ws.getCell(targetRow, 3);
    countCell.value = hasRows
      ? { formula: `SUBTOTAL(103,C${startDataRow}:C${endDataRow})`, result: totals.rowCount }
      : 0;
    countCell.numFmt = INT_FORMAT;

    ws.mergeCells(targetRow, 4, targetRow, 5);
    const subTagCell = ws.getCell(targetRow, 4);
    subTagCell.value = hasRows ? 'سجل ظاهر بالفلتر' : 'لا توجد سجلات';

    const colSpecs = [
      { col: 6, fn: 109, fmtStr: INT_FORMAT, val: totals.totalShifts },
      { col: 7, fn: 109, fmtStr: HOURS_FORMAT, val: totals.totalHours },
      { col: 8, fn: 109, fmtStr: HOURS_FORMAT, val: totals.totalOtHours },
      { col: 9, fn: 101, fmtStr: MONEY_FORMAT, val: totals.avgRate },
      { col: 10, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalBase },
      { col: 11, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalOtPay },
      { col: 12, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalMgmt },
      { col: 13, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalTransport },
      { col: 14, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalExtraDaily },
      { col: 15, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalBonus },
      { col: 16, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalAdditions },
      { col: 17, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalLate },
      { col: 18, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalAbsence },
      { col: 19, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalManualDed },
      { col: 20, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalCashLoans },
      { col: 21, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalMeds },
      { col: 22, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalDeductions },
      { col: 23, fn: 109, fmtStr: MONEY_FORMAT, val: totals.totalNetSalary }
    ];

    const styledCells = [countCell, subTagCell];
    colSpecs.forEach(({ col, fn, fmtStr, val }) => {
      const cell = ws.getCell(targetRow, col);
      const letter = colNumToLetter(col);
      cell.value = hasRows
        ? { formula: `SUBTOTAL(${fn},${letter}${startDataRow}:${letter}${endDataRow})`, result: val }
        : 0;
      cell.numFmt = fmtStr;
      styledCells.push(cell);
    });

    const notesCell = ws.getCell(targetRow, 24);
    notesCell.value = '';
    styledCells.push(notesCell);

    styledCells.forEach((cell) => {
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = CELL_BORDER;
    });
    ws.getRow(targetRow).height = 25;
  };

  // Row 8: Pinned Filter-Proof Totals Bar
  populateSubtotalRow(8, '📌 الإجمالي الثابت (يتحدث بالفلتر)', XLSX_STYLES.pinnedTotalBg);

  // Row 9: Table Column Headers
  applyTableHeaders(ws, 9, PAYROLL_HEADERS);

  // Rows 10..endDataRow: Data rows with 100% live formulas
  let currentRow = startDataRow;
  if (hasRows) {
    rows.forEach((row, index) => {
      const r = currentRow;
      const rowVals = [
        index + 1,
        row.empCode,
        row.empName,
        row.jobTitle,
        row.branchDisplay,
        row.shiftCount,
        row.hours,
        row.overtimeHours,
        row.rate,
        row.isFixedSalary ? row.baseEarnings : { formula: `ROUND(G${r}*I${r},2)`, result: row.baseEarnings },
        { formula: `ROUND(H${r}*I${r},2)`, result: row.overtimeEarnings },
        row.managementAllowance,
        row.transportAllowance,
        row.extraAndDailyAllowance,
        row.totalBonus,
        { formula: `SUM(J${r}:O${r})`, result: row.totalAdditions },
        row.lateDeduction,
        row.absenceDeduction,
        row.manualDeduction,
        row.cashLoanDeduction || 0,
        row.medsDeduction || 0,
        { formula: `SUM(Q${r}:U${r})`, result: row.totalDeductions },
        { formula: `P${r}-V${r}`, result: row.netSalary },
        row.notes
      ];

      writeDataRow(ws, r, rowVals, {
        moneyCols: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23],
        hourCols: [7, 8],
        intCols: [1, 6],
        isAlt: index % 2 === 1,
        highlightCol: 23,
        highlightColor: row.netSalary >= 0
          ? { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
          : { bg: XLSX_STYLES.highlightRed, text: XLSX_STYLES.textRed }
      });
      currentRow++;
    });

    // Bottom SUBTOTAL Row (endDataRow + 1)
    populateSubtotalRow(currentRow, totalLabelText, XLSX_STYLES.totalBg);
  } else {
    // Empty placeholder row 10 so autoFilter & row references remain valid
    ws.mergeCells(startDataRow, 1, startDataRow, COLS_PAYROLL);
    const emptyCell = ws.getCell(startDataRow, 1);
    emptyCell.value = 'لا توجد سجلات رواتب مسجلة لهذا الفرع في الفترة المحددة';
    emptyCell.font = { name: 'Arial', italic: true, size: 11, color: { argb: XLSX_STYLES.textDark } };
    emptyCell.alignment = { horizontal: 'center', vertical: 'middle' };
    emptyCell.border = CELL_BORDER;
    ws.getRow(startDataRow).height = 24;
    currentRow = startDataRow;
  }

  // AutoFilter strictly on Header Row 9 .. endDataRow (never includes Row 8 or bottom totals row)
  ws.autoFilter = {
    from: { row: 9, column: 1 },
    to: { row: hasRows ? endDataRow : 9, column: COLS_PAYROLL }
  };

  // Freeze Panes: Title + KPIs + Pinned Row 8 + Header Row 9 remain frozen while scrolling
  ws.views = [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 9 }];

  // Branch Signature Block (for dedicated branch sheets)
  if (isBranchSheet) {
    const sigRow = currentRow + 2;
    const sigBlocks = [
      { c1: 1, c2: 6, label: 'توقيع مدير الفرع: _________________________' },
      { c1: 8, c2: 14, label: 'مراجعة المحاسب المالي: _________________________' },
      { c1: 16, c2: COLS_PAYROLL, label: 'اعتماد الإدارة العليا: _________________________' }
    ];
    sigBlocks.forEach((sb) => {
      ws.mergeCells(sigRow, sb.c1, sigRow, sb.c2);
      const cell = ws.getCell(sigRow, sb.c1);
      cell.value = sb.label;
      cell.font = { name: 'Arial', bold: true, size: 10.5, color: { argb: XLSX_STYLES.textDark } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.altRowBg } };
      cell.border = CELL_BORDER;
    });
    ws.getRow(sigRow).height = 28;
  }

  autoFitWorksheetColumns(ws, {
    1: 6, 2: 12, 3: 24, 4: 18, 5: 26, 6: 12, 7: 16, 8: 14, 9: 16,
    10: 16, 11: 14, 12: 13, 13: 13, 14: 15, 15: 13, 16: 16, 17: 14,
    18: 14, 19: 14, 20: 16, 21: 15, 22: 16, 23: 18, 24: 26
  });
}

/**
 * Generates the built ExcelJS.Workbook (for browser download and direct Node testing).
 */
export async function generateComprehensivePayrollWorkbook({
  state,
  filterFn,
  mode = 'month',
  monthPicker,
  customStart,
  customEnd,
  computeEmpSummary,
  computeGrandPayroll,
  showToast,
  ExcelJS: ExcelJSOverride
}) {
  let ExcelJSLib = ExcelJSOverride;
  if (!ExcelJSLib) {
    if (typeof window !== 'undefined') {
      ExcelJSLib = await loadExcelJS(showToast);
    } else {
      const mod = await import('exceljs');
      ExcelJSLib = mod.default || mod;
    }
  }
  if (!ExcelJSLib) throw new Error('فشل تحميل مكتبة ExcelJS');

  const model = buildPayrollWorkbookModel({
    state,
    filterFn,
    mode,
    monthPicker,
    customStart,
    customEnd,
    computeEmpSummary,
    computeGrandPayroll
  });

  const {
    orgName,
    now,
    formattedNow,
    periodLabel,
    activeTargetMonth,
    employees,
    branches,
    shifts,
    lateIncidents,
    adjustments,
    loans,
    finances,
    masterRows,
    masterTotals,
    branchSheets,
    grandPayroll,
    pState
  } = model;

  const wb = new ExcelJSLib.Workbook();
  wb.creator = orgName;
  wb.lastModifiedBy = 'نظام إدارة الموارد البشرية والرواتب';
  wb.created = now;
  wb.modified = now;

  // =========================================================================
  // SHEET 1: ملخص الرواتب والأجور الشامل (Executive Summary & Master Payroll)
  // =========================================================================
  const ws1 = wb.addWorksheet(CORE_SHEET_NAMES.master, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 9 }]
  });
  renderPayrollLedgerSheet(ws1, {
    titleText: `🏥 ${orgName} — كشف الرواتب والتقرير المالي الشامل لجميع الموظفين`,
    subtitleText: `📅 الفترة الزمنية: ${periodLabel}  |  🕒 تاريخ الإصدار: ${formattedNow}  |  👥 الموظفون: ${employees.length} موظف  |  📄 إجمالي الصفوف: ${masterRows.length}`,
    sectionBannerText: '📋 كشف رواتب الموظفين التفصيلي الشامل ومفردات المرتبات (مع تفصيل الفروع المتعددة)',
    kpiNetTitle: '💳 صافي رواتب الشركة المستحقة (Net Payroll)',
    rows: masterRows,
    totals: masterTotals,
    totalLabelText: 'الإجمالي العام لكافة موظفي الشركة (Grand Total)',
    isBranchSheet: false
  });

  // =========================================================================
  // SHEET 2: سجل الحضور والانصراف والبصمات التفصيلي (Attendance & Punches)
  // =========================================================================
  const ws2 = wb.addWorksheet(CORE_SHEET_NAMES.shifts, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  const COLS_S2 = 15;
  createTitleBanner(
    ws2,
    1,
    `⏱️ سجل الورديات وبصمات الحضور والانصراف التفصيلي — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  📊 إجمالي عدد الورديات المسجلة: ${shifts.length} وردية`,
    COLS_S2
  );

  const headers2 = [
    'م', 'التاريخ', 'اليوم', 'كود الموظف', 'اسم الموظف', 'المسمى الوظيفي', 'الفرع',
    'وقت الدخول', 'وقت الخروج', 'البريك (ساعة)', 'ساعات العمل المعتمدة (شاملة الأذونات)',
    'أجر الساعة (ج.م)', 'المبلغ المستحق للوردية (ج.م)', 'حالة الإذن والتعديل', 'ملاحظات وبيان الوردية'
  ];
  applyTableHeaders(ws2, 4, headers2);
  let r2 = 5;
  const startDataRow2 = r2;
  const sortedShifts = [...shifts].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const arabicDays = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  let totalShiftHours = 0;
  let totalShiftRateSum = 0;
  let totalShiftEarned = 0;

  sortedShifts.forEach((s, idx) => {
    const emp = employees.find((e) => isEmpMatch(e, s.employeeId, s.employeeCode)) || {};
    const branchObj = branches.find((b) => isBranchMatch(s.branchId || emp.branchId, b));
    const bName = branchObj?.name || s.branchName || 'الفرع الرئيسي';
    const d = s.date ? new Date(s.date) : null;
    const dayName = d && !isNaN(d.getTime()) ? arabicDays[d.getDay()] : '—';
    const effHours = round2(getEffectiveShiftHours(s, pState));

    const bDetails = (emp.branchesDetails || []).find((bd) => isBranchMatch(bd.branchId, { id: s.branchId }));
    const wagePolicy = resolveEffectiveWagePolicy(emp, bDetails, activeTargetMonth);
    const { salary: hourlyBase } = resolveEffectiveBranchSalary(bDetails, emp);
    const workHours = parseFloat(bDetails?.workHoursPerDay || bDetails?.workHours || emp.workHoursPerDay) || 8;
    const workDays = parseFloat(bDetails?.workDaysPerMonth || bDetails?.workDays || emp.workDaysPerMonth) || 26;
    const calcRates = calculateRatesAndSalaries(
      wagePolicy.wageMode === 'fixed_salary'
        ? {
            wageMode: 'fixed_salary',
            monthlyBaseSalary: wagePolicy.monthlyBaseSalary,
            workHoursPerDay: wagePolicy.workHoursPerDay,
            workDaysPerMonth: wagePolicy.workDaysPerMonth,
            breakHours: wagePolicy.breakHours
          }
        : {
            salaryInput: hourlyBase,
            workHoursPerDay: workHours,
            workDaysPerMonth: workDays,
            breakHours: parseFloat(bDetails?.breakHours || emp.breakHours) || 0
          }
    );
    const rate = calcRates.hourlyRate;
    const shiftEarned = round2(effHours * rate);

    totalShiftHours = round2(totalShiftHours + effHours);
    totalShiftRateSum += rate;
    totalShiftEarned = round2(totalShiftEarned + shiftEarned);

    const empSummary = grandPayroll?.perEmp?.[emp.id];
    const branchEntry = findBranchSummaryEntry(empSummary?.perBranch, branchObj?.id || s.branchId || emp.branchId);
    const dayRow = branchEntry?.dailyBreakdownByDate?.[s.date] || empSummary?.fixedDailyBreakdown?.[s.date] || null;

    let permStatus = 'بصمة قياسية';
    if (s.hasApprovedPermission || s.permissionNotes || (s.notes && s.notes.includes('⏰ تم تعديل البصمة'))) {
      permStatus = '⏰ معدلة بإذن رسمي معتمد (+ساعات الإذن)';
    }

    const extraShiftNotes = [];
    if (dayRow?.hoursDeficitStatus === 'rejected') {
      permStatus = '🔴 مرفوض: لم يتم قضاء عدد الساعات المعتمدة لك';
      extraShiftNotes.push(
        dayRow.hoursDeficitDeduction > 0
          ? `لم يتم قضاء عدد الساعات المعتمدة لك (خصم ${round2(dayRow.hoursDeficitDeduction)} ج.م)`
          : 'لم يتم قضاء عدد الساعات المعتمدة لك'
      );
    } else if (dayRow?.hoursDeficitStatus === 'pending') {
      permStatus = '⏳ بانتظار موافقة الإدارة العليا على ساعات اليوم';
      extraShiftNotes.push('بانتظار موافقة الإدارة العليا على ساعات اليوم');
    }
    if (dayRow?.strictTimeDeduction > 0) {
      extraShiftNotes.push(
        `انضباط فعلي: تأخير ${dayRow.strictLateMinutes || 0} د / خروج مبكر ${dayRow.strictEarlyMinutes || 0} د (خصم ${round2(dayRow.strictTimeDeduction)} ج.م)`
      );
    }
    const baseShiftNote = s.notes || s.permissionNotes || '';
    const combinedShiftNote = [baseShiftNote, ...extraShiftNotes].filter(Boolean).join(' | ');

    const rowVals = [
      idx + 1,
      s.date || '—',
      dayName,
      emp.code || '—',
      emp.name || s.employeeName || 'موظف',
      emp.jobTitle || 'كادر',
      bName,
      s.timeIn || '—',
      s.timeOut || '—',
      round2(s.breakHours || 0),
      effHours,
      rate,
      { formula: `ROUND(K${r2}*L${r2},2)`, result: shiftEarned },
      permStatus,
      combinedShiftNote
    ];

    writeDataRow(ws2, r2, rowVals, {
      moneyCols: [12, 13],
      hourCols: [10, 11],
      intCols: [1],
      isAlt: idx % 2 === 1,
      highlightCol: 11,
      highlightColor: { bg: 'FFF0FDFA', text: 'FF0F766E' }
    });
    r2++;
  });

  const endDataRow2 = sortedShifts.length > 0 ? r2 - 1 : 4;
  if (sortedShifts.length > 0) {
    ws2.mergeCells(r2, 1, r2, 10);
    const totLabel2 = ws2.getCell(r2, 1);
    totLabel2.value = 'إجمالي ساعات ومستحقات الورديات المسجلة';
    totLabel2.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totLabel2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totLabel2.alignment = { horizontal: 'center', vertical: 'middle' };
    totLabel2.border = CELL_BORDER;

    const totH = ws2.getCell(r2, 11);
    totH.value = { formula: `SUBTOTAL(109,K${startDataRow2}:K${endDataRow2})`, result: totalShiftHours };
    totH.numFmt = HOURS_FORMAT;

    const avgR = ws2.getCell(r2, 12);
    avgR.value = { formula: `SUBTOTAL(101,L${startDataRow2}:L${endDataRow2})`, result: round2(totalShiftRateSum / sortedShifts.length) };
    avgR.numFmt = MONEY_FORMAT;

    const totEarned = ws2.getCell(r2, 13);
    totEarned.value = { formula: `SUBTOTAL(109,M${startDataRow2}:M${endDataRow2})`, result: totalShiftEarned };
    totEarned.numFmt = MONEY_FORMAT;

    const c14 = ws2.getCell(r2, 14); c14.value = '';
    const c15 = ws2.getCell(r2, 15); c15.value = '';

    [totH, avgR, totEarned, c14, c15].forEach((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = CELL_BORDER;
    });
    ws2.getRow(r2).height = 24;
  }
  ws2.autoFilter = { from: { row: 4, column: 1 }, to: { row: endDataRow2, column: COLS_S2 } };
  autoFitWorksheetColumns(ws2, {
    1: 6, 2: 13, 3: 11, 4: 12, 5: 22, 6: 18, 7: 18, 8: 12, 9: 12,
    10: 12, 11: 16, 12: 14, 13: 16, 14: 26, 15: 26
  });

  // =========================================================================
  // SHEET 3: وقائع التأخير وجزاءات لائحة العمل (Bylaws Late Incidents Log)
  // =========================================================================
  const ws3 = wb.addWorksheet(CORE_SHEET_NAMES.late, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  const strictFixedIncidents = [];
  employees.forEach((emp) => {
    const empSum = grandPayroll?.perEmp?.[emp.id];
    if (!empSum || empSum.wageMode !== 'fixed_salary' || empSum.fixedLogicType !== 'fixed_actual_strict') return;
    const bdMap = empSum.fixedDailyBreakdown || {};
    Object.entries(bdMap).forEach(([dateStr, dayRow]) => {
      if (!dayRow || !(dayRow.strictTimeDeduction > 0)) return;
      const totalMins = (dayRow.strictLateMinutes || 0) + (dayRow.strictEarlyMinutes || 0);
      strictFixedIncidents.push({
        id: `fixed_strict_${emp.id}_${dateStr}`,
        _isFixedStrict: true,
        employeeId: emp.id,
        employeeCode: emp.code,
        employeeName: emp.name,
        branchId: emp.branchId,
        date: dateStr,
        scheduledStartTime: dayRow.scheduledStart || '—',
        actualPunchInTime: '—',
        lateMinutes: totalMins,
        tierName: 'انضباط فعلي صارم (منطق 3)',
        occurrenceNumber: null,
        actionLabel: `خصم ${totalMins} دقيقة (تأخير ${dayRow.strictLateMinutes || 0}د + مبكر ${dayRow.strictEarlyMinutes || 0}د)`,
        deductionMinutes: totalMins,
        penaltyAmount: round2(dayRow.strictTimeDeduction),
        status: 'approved',
        overrideReason: `انضباط فعلي صارم — تأخير ${dayRow.strictLateMinutes || 0} دقيقة + خروج مبكر ${dayRow.strictEarlyMinutes || 0} دقيقة`
      });
    });
  });

  const sheet3Incidents = [...lateIncidents, ...strictFixedIncidents].sort((a, b) =>
    (a.date || '').localeCompare(b.date || '')
  );

  const COLS_S3 = 15;
  createTitleBanner(
    ws3,
    1,
    `📜 سجل وقائع التأخير وجزاءات لائحة العمل والجزاءات — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  ⚠️ إجمالي وقائع التأخير المسجلة: ${sheet3Incidents.length} واقعة`,
    COLS_S3
  );

  const headers3 = [
    'م', 'تاريخ الوردية', 'كود الموظف', 'اسم الموظف', 'الفرع', 'بداية الشيفت المجدول',
    'الحضور الفعلي', 'دقائق التأخير', 'فئة التأخير اللائحية', 'رقم التكرار بالدورة',
    'الإجراء والجزاء المعتمد', 'دقائق الخصم', 'مبلغ الخصم المعتمد (ج.م)', 'حالة الجزاء', 'بيان وتفاصيل الجزاء'
  ];
  applyTableHeaders(ws3, 4, headers3, XLSX_STYLES.tableHeadAlt);
  let r3 = 5;
  const startDataRow3 = r3;
  let totalLateMinsVal = 0;
  let totalLateDedMinsVal = 0;
  let totalLateDedAmtVal = 0;

  sheet3Incidents.forEach((inc, idx) => {
    const emp = employees.find((e) => isEmpMatch(e, inc.employeeId, inc.employeeCode)) || {};
    const branchObj = branches.find((b) => isBranchMatch(inc.branchId || emp.branchId, b));
    const bName = branchObj?.name || inc.branchName || 'الفرع الرئيسي';

    const isFixedStrict = Boolean(inc._isFixedStrict);
    const isPermExempt = !isFixedStrict && (inc.status === 'approved_permission_exempt' || isApprovedPermissionForDate(inc.employeeId, inc.date, pState));
    const isGrace = !isFixedStrict && inc.actionType === 'grace';
    const isDeducted = (inc.deductionMinutes > 0 || inc.penaltyAmount > 0) && !isPermExempt && !isGrace;

    let statusDesc = isFixedStrict ? '🔒 خصم انضباط فعلي (راتب ثابت - منطق 3)' : '🟢 معتمد ومخصوم لائحياً';
    if (isPermExempt) statusDesc = '⏰ إذن رسمي معتمد (معفى من الخصم)';
    else if (isGrace) statusDesc = '🟢 سماح لائحى (بدون خصم)';
    else if (inc.status === 'overridden') statusDesc = '✏️ تسوية إدارية معدلة';

    const dynamicAmt = isFixedStrict
      ? round2(inc.penaltyAmount || 0)
      : computeLatenessFinancialAmount(inc.deductionMinutes || 0, emp, inc.branchId, pState, inc.date);
    const finalAmt = dynamicAmt > 0 ? dynamicAmt : (parseFloat(inc.penaltyAmount) || 0);
    const lateMins = round2(inc.lateMinutes || 0);
    const dedMins = isPermExempt ? 0 : round2(inc.deductionMinutes || 0);
    const dedAmt = isPermExempt ? 0 : round2(finalAmt);

    totalLateMinsVal += lateMins;
    totalLateDedMinsVal += dedMins;
    totalLateDedAmtVal = round2(totalLateDedAmtVal + dedAmt);

    const rowVals = [
      idx + 1,
      inc.date || '—',
      emp.code || inc.employeeCode || '—',
      emp.name || inc.employeeName || 'موظف',
      bName,
      inc.scheduledStartTime || '—',
      inc.actualPunchInTime || '—',
      lateMins,
      inc.tierName || '—',
      inc.occurrenceNumber
        ? `المرة ${inc.occurrenceNumber}${inc.status === 'cancelled' ? ' (مستثنى)' : (inc.status === 'approved_permission_exempt' ? ' (إذن معتمد)' : '')}`
        : '—',
      inc.actionLabel || '—',
      dedMins,
      dedAmt,
      statusDesc,
      inc.overrideReason || (isDeducted ? `تأخر ${inc.lateMinutes} دقيقة - خصم ${inc.deductionMinutes} دقيقة` : '')
    ];

    writeDataRow(ws3, r3, rowVals, {
      moneyCols: [13],
      hourCols: [8, 12],
      intCols: [1],
      isAlt: idx % 2 === 1,
      highlightCol: 13,
      highlightColor: isDeducted
        ? { bg: XLSX_STYLES.highlightRed, text: XLSX_STYLES.textRed }
        : { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
    });
    r3++;
  });

  const endDataRow3 = sheet3Incidents.length > 0 ? r3 - 1 : 4;
  if (sheet3Incidents.length > 0) {
    ws3.mergeCells(r3, 1, r3, 7);
    const totLabel3 = ws3.getCell(r3, 1);
    totLabel3.value = 'إجمالي وقائع ودقائق التأخير ومبالغ الخصم اللائحي';
    totLabel3.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totLabel3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totLabel3.alignment = { horizontal: 'center', vertical: 'middle' };
    totLabel3.border = CELL_BORDER;

    const totLateMins = ws3.getCell(r3, 8);
    totLateMins.value = { formula: `SUBTOTAL(109,H${startDataRow3}:H${endDataRow3})`, result: totalLateMinsVal };
    totLateMins.numFmt = INT_FORMAT;

    const c9 = ws3.getCell(r3, 9); c9.value = '';
    const c10 = ws3.getCell(r3, 10); c10.value = '';
    const c11 = ws3.getCell(r3, 11); c11.value = '';

    const totDedMins = ws3.getCell(r3, 12);
    totDedMins.value = { formula: `SUBTOTAL(109,L${startDataRow3}:L${endDataRow3})`, result: totalLateDedMinsVal };
    totDedMins.numFmt = INT_FORMAT;

    const totDedAmt = ws3.getCell(r3, 13);
    totDedAmt.value = { formula: `SUBTOTAL(109,M${startDataRow3}:M${endDataRow3})`, result: totalLateDedAmtVal };
    totDedAmt.numFmt = MONEY_FORMAT;

    const c14 = ws3.getCell(r3, 14); c14.value = '';
    const c15 = ws3.getCell(r3, 15); c15.value = '';

    [totLateMins, c9, c10, c11, totDedMins, totDedAmt, c14, c15].forEach((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = CELL_BORDER;
    });
    ws3.getRow(r3).height = 24;
  }
  ws3.autoFilter = { from: { row: 4, column: 1 }, to: { row: endDataRow3, column: COLS_S3 } };
  autoFitWorksheetColumns(ws3, {
    1: 6, 2: 13, 3: 12, 4: 22, 5: 18, 6: 14, 7: 14, 8: 14, 9: 18,
    10: 14, 11: 22, 12: 14, 13: 16, 14: 24, 15: 28
  });

  // =========================================================================
  // SHEET 4: المكافآت والخصومات والتسويات الإدارية (Adjustments & Penalties)
  // =========================================================================
  const ws4 = wb.addWorksheet(CORE_SHEET_NAMES.adjustments, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  const COLS_S4 = 9;
  createTitleBanner(
    ws4,
    1,
    `📝 سجل المكافآت والخصومات والتسويات الإدارية — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  📊 إجمالي القيود والتسويات المسجلة: ${adjustments.length} قيد`,
    COLS_S4
  );

  const headers4 = [
    'م', 'التاريخ', 'كود الموظف', 'اسم الموظف', 'الفرع',
    'نوع القيد', 'المبلغ المالي (ج.م)', 'السبب والبيان التوضيحي', 'مسؤول الإضافة / القيد'
  ];
  applyTableHeaders(ws4, 4, headers4);
  let r4 = 5;
  const startDataRow4 = r4;
  let totalAdjAmt = 0;

  adjustments.forEach((adj, idx) => {
    const emp = employees.find((e) => isEmpMatch(e, adj.employeeId, adj.employeeCode)) || {};
    const branchObj = branches.find((b) => isBranchMatch(adj.branchId || emp.branchId, b));
    const bName = branchObj?.name || 'الفرع الرئيسي';
    const isBonus = adj.type === 'bonus' || adj.subType === 'bonus';
    const typeLabel = isBonus ? '🎁 مكافأة (+)' : '🔻 خصم / جزاء إداري (-)';
    const amt = round2(adj.amount || 0);
    totalAdjAmt = round2(totalAdjAmt + amt);

    const rowVals = [
      idx + 1,
      adj.date || adj.createdAt?.slice(0, 10) || '—',
      emp.code || '—',
      emp.name || (adj.employeeId === 'all' ? 'جميع الموظفين' : 'موظف'),
      bName,
      typeLabel,
      amt,
      adj.description || adj.reason || adj.notes || '—',
      adj.addedBy || 'الإدارة العليا'
    ];

    writeDataRow(ws4, r4, rowVals, {
      moneyCols: [7],
      intCols: [1],
      isAlt: idx % 2 === 1,
      highlightCol: 7,
      highlightColor: isBonus
        ? { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
        : { bg: XLSX_STYLES.highlightRed, text: XLSX_STYLES.textRed }
    });
    r4++;
  });

  const endDataRow4 = adjustments.length > 0 ? r4 - 1 : 4;
  if (adjustments.length > 0) {
    ws4.mergeCells(r4, 1, r4, 6);
    const totLabel4 = ws4.getCell(r4, 1);
    totLabel4.value = 'إجمالي مبالغ المكافآت والخصومات المسجلة';
    totLabel4.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totLabel4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totLabel4.alignment = { horizontal: 'center', vertical: 'middle' };
    totLabel4.border = CELL_BORDER;

    const totAmt4 = ws4.getCell(r4, 7);
    totAmt4.value = { formula: `SUBTOTAL(109,G${startDataRow4}:G${endDataRow4})`, result: totalAdjAmt };
    totAmt4.numFmt = MONEY_FORMAT;

    const c8 = ws4.getCell(r4, 8); c8.value = '';
    const c9 = ws4.getCell(r4, 9); c9.value = '';

    [totAmt4, c8, c9].forEach((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = CELL_BORDER;
    });
    ws4.getRow(r4).height = 24;
  }
  ws4.autoFilter = { from: { row: 4, column: 1 }, to: { row: endDataRow4, column: COLS_S4 } };
  autoFitWorksheetColumns(ws4, {
    1: 6, 2: 13, 3: 12, 4: 22, 5: 18, 6: 18, 7: 18, 8: 30, 9: 20
  });

  // =========================================================================
  // SHEET 5: سجل السلف ومشتريات الأدوية الآجل (Loans & Credit Medicine)
  // =========================================================================
  const ws5 = wb.addWorksheet(CORE_SHEET_NAMES.loans, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  const COLS_S5 = 11;
  createTitleBanner(
    ws5,
    1,
    `💳 سجل السلف النقدية ومشتريات الأدوية الآجل — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  💳 إجمالي طلبات السلف المسجلة: ${loans.length} طلب`,
    COLS_S5
  );

  const headers5 = [
    'م', 'تاريخ الطلب', 'كود الموظف', 'اسم الموظف', 'الفرع', 'نوع المعاملة',
    'إجمالي المبلغ المستدان (ج.م)', 'الخصم المطبق بالفترة (ج.م)',
    'إجمالي المسدد حتى تاريخه (ج.م)', 'الرصيد المتبقي (ج.م)', 'حالة السداد'
  ];
  applyTableHeaders(ws5, 4, headers5);
  let r5 = 5;
  const startDataRow5 = r5;
  let sumLoanTotal = 0;
  let sumLoanPeriod = 0;
  let sumCashLoansPeriod = 0;
  let sumMedsPeriod = 0;
  let sumLoanPaid = 0;
  let sumLoanRem = 0;

  loans.forEach((loan, idx) => {
    const emp = employees.find((e) => isEmpMatch(e, loan.employeeId, loan.employeeCode)) || {};
    const branchObj = branches.find((b) => isBranchMatch(loan.branchId || emp.branchId, b));
    const bName = branchObj?.name || 'الفرع الرئيسي';

    const totalAmt = round2(loan.totalAmount || loan.amount || 0);
    let paidAmt = round2(loan.paidAmount || 0);
    let remAmt = round2(Math.max(0, totalAmt - paidAmt));
    let periodDed = 0;

    let typeName = loan.type === 'meds'
      ? '💊 مشتريات أدوية آجل'
      : (loan.loanType === 'installment' ? '💳 سلفة مقسطة' : '💳 سلفة نقدية شهرية');
    let statusDesc = remAmt === 0 ? '🟢 تم السداد بالكامل' : '🔴 مستحق السداد';

    if (activeTargetMonth && emp.id) {
      const loanCalc = computeEmployeeLoanDeductionsForPeriod(emp.id, activeTargetMonth, pState);
      const matchItem = loanCalc.items.find((it) => String(it.loanId) === String(loan.id));
      const defMatch = (loanCalc.deferredItems || []).find((it) => String(it.loanId) === String(loan.id));
      if (matchItem) {
        periodDed = round2(matchItem.deductedThisMonth);
        paidAmt = round2(matchItem.paidAmount);
        remAmt = round2(matchItem.remainingBalance);
        typeName = matchItem.typeLabel;
        statusDesc = remAmt === 0
          ? '🟢 تم السداد بالكامل'
          : (matchItem.isInstallment ? `⏳ قسط (${matchItem.currentInstallmentNumber}/${matchItem.installmentsCount})` : '⏳ جاري السداد');
      } else if (defMatch) {
        periodDed = 0;
        typeName = defMatch.typeLabel;
        statusDesc = `⏸️ مؤجلة من ${defMatch.deferredFrom} إلى ${defMatch.deferredTo}`;
      } else if (remAmt === 0) {
        statusDesc = '🟢 تم السداد بالكامل سابقاً';
      } else {
        const effDue = loan.dueMonth || loan.firstInstallmentMonth || loan.startMonth || '';
        statusDesc = effDue ? `⚪ مستحقة في دورة ${effDue}` : '⚪ لا خصم بهذه الدورة';
      }
    } else {
      periodDed = round2(Math.min(remAmt, parseFloat(loan.monthlyDeduction || loan.installmentAmount) || remAmt));
    }

    sumLoanTotal = round2(sumLoanTotal + totalAmt);
    sumLoanPeriod = round2(sumLoanPeriod + periodDed);
    if (loan.type === 'meds' || loan.type === 'credit_medicine' || loan.type === 'medication') {
      sumMedsPeriod = round2(sumMedsPeriod + periodDed);
    } else {
      sumCashLoansPeriod = round2(sumCashLoansPeriod + periodDed);
    }
    sumLoanPaid = round2(sumLoanPaid + paidAmt);
    sumLoanRem = round2(sumLoanRem + remAmt);

    const rowVals = [
      idx + 1,
      loan.date || loan.createdAt?.slice(0, 10) || '—',
      emp.code || '—',
      emp.name || loan.employeeName || 'موظف',
      bName,
      typeName,
      totalAmt,
      periodDed,
      paidAmt,
      remAmt,
      statusDesc
    ];

    writeDataRow(ws5, r5, rowVals, {
      moneyCols: [7, 8, 9, 10],
      intCols: [1],
      isAlt: idx % 2 === 1,
      highlightCol: 10,
      highlightColor: remAmt === 0
        ? { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
        : { bg: XLSX_STYLES.highlightPurple, text: XLSX_STYLES.textPurple }
    });
    r5++;
  });

  ws5.getCell(2, 1).value = `📅 الفترة: ${periodLabel}  |  💳 السلف النقدية والمقسطة: ${sumCashLoansPeriod.toFixed(2)} ج.م  |  💊 الأدوية الآجل: ${sumMedsPeriod.toFixed(2)} ج.م  |  📋 عدد السجلات: ${loans.length}`;

  const endDataRow5 = loans.length > 0 ? r5 - 1 : 4;
  if (loans.length > 0) {
    ws5.mergeCells(r5, 1, r5, 6);
    const totLabel5 = ws5.getCell(r5, 1);
    totLabel5.value = 'إجمالي مبالغ السلف والأدوية والمسدد والمتبقي';
    totLabel5.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totLabel5.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totLabel5.alignment = { horizontal: 'center', vertical: 'middle' };
    totLabel5.border = CELL_BORDER;

    const tTotal = ws5.getCell(r5, 7);
    tTotal.value = { formula: `SUBTOTAL(109,G${startDataRow5}:G${endDataRow5})`, result: sumLoanTotal };
    tTotal.numFmt = MONEY_FORMAT;

    const tPeriod = ws5.getCell(r5, 8);
    tPeriod.value = { formula: `SUBTOTAL(109,H${startDataRow5}:H${endDataRow5})`, result: sumLoanPeriod };
    tPeriod.numFmt = MONEY_FORMAT;

    const tPaid = ws5.getCell(r5, 9);
    tPaid.value = { formula: `SUBTOTAL(109,I${startDataRow5}:I${endDataRow5})`, result: sumLoanPaid };
    tPaid.numFmt = MONEY_FORMAT;

    const tRem = ws5.getCell(r5, 10);
    tRem.value = { formula: `SUBTOTAL(109,J${startDataRow5}:J${endDataRow5})`, result: sumLoanRem };
    tRem.numFmt = MONEY_FORMAT;

    const c11 = ws5.getCell(r5, 11); c11.value = '';

    [tTotal, tPeriod, tPaid, tRem, c11].forEach((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = CELL_BORDER;
    });
    ws5.getRow(r5).height = 24;
  }
  ws5.autoFilter = { from: { row: 4, column: 1 }, to: { row: endDataRow5, column: COLS_S5 } };
  autoFitWorksheetColumns(ws5, {
    1: 6, 2: 13, 3: 12, 4: 22, 5: 18, 6: 20, 7: 18, 8: 18, 9: 18, 10: 18, 11: 20
  });

  // =========================================================================
  // SHEET 6: المصروفات والإيرادات التشغيلية (Income & Expenses)
  // =========================================================================
  const ws6 = wb.addWorksheet(CORE_SHEET_NAMES.finances, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });

  const COLS_S6 = 8;
  createTitleBanner(
    ws6,
    1,
    `📈 التقرير المالي العام للمصروفات والإيرادات التشغيلية — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  💵 إجمالي الحركات المالية المسجلة: ${finances.length} حركة`,
    COLS_S6
  );

  const headers6 = [
    'م', 'التاريخ', 'النوع', 'الفرع', 'البند / التصنيف',
    'المبلغ المالي (ج.م)', 'البيان والتفاصيل', 'طريقة السداد / القيد'
  ];
  applyTableHeaders(ws6, 4, headers6);
  let r6 = 5;
  const startDataRow6 = r6;
  let sumFinAmt = 0;

  finances.forEach((f, idx) => {
    const branchObj = branches.find((b) => isBranchMatch(f.branchId, b));
    const bName = branchObj?.name || 'الفرع الرئيسي';
    const isIncome = f.type === 'income' || f.type === 'إيراد';
    const typeLabel = isIncome ? '🟢 إيراد وارد (+)' : '🔴 مصروف منصرف (-)';
    const amt = round2(f.amount || 0);
    sumFinAmt = round2(sumFinAmt + amt);

    const rowVals = [
      idx + 1,
      f.date || '—',
      typeLabel,
      bName,
      f.category || f.item || 'عام',
      amt,
      f.description || f.notes || '—',
      f.paymentMethod || 'نقدي (كاش)'
    ];

    writeDataRow(ws6, r6, rowVals, {
      moneyCols: [6],
      intCols: [1],
      isAlt: idx % 2 === 1,
      highlightCol: 6,
      highlightColor: isIncome
        ? { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
        : { bg: XLSX_STYLES.highlightRed, text: XLSX_STYLES.textRed }
    });
    r6++;
  });

  const endDataRow6 = finances.length > 0 ? r6 - 1 : 4;
  if (finances.length > 0) {
    ws6.mergeCells(r6, 1, r6, 5);
    const totLabel6 = ws6.getCell(r6, 1);
    totLabel6.value = 'إجمالي الحركات المالية بالفترة';
    totLabel6.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totLabel6.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totLabel6.alignment = { horizontal: 'center', vertical: 'middle' };
    totLabel6.border = CELL_BORDER;

    const totFin = ws6.getCell(r6, 6);
    totFin.value = { formula: `SUBTOTAL(109,F${startDataRow6}:F${endDataRow6})`, result: sumFinAmt };
    totFin.numFmt = MONEY_FORMAT;

    const c7 = ws6.getCell(r6, 7); c7.value = '';
    const c8 = ws6.getCell(r6, 8); c8.value = '';

    [totFin, c7, c8].forEach((c) => {
      c.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.border = CELL_BORDER;
    });
    ws6.getRow(r6).height = 24;
  }
  ws6.autoFilter = { from: { row: 4, column: 1 }, to: { row: endDataRow6, column: COLS_S6 } };
  autoFitWorksheetColumns(ws6, {
    1: 6, 2: 13, 3: 18, 4: 18, 5: 20, 6: 18, 7: 30, 8: 18
  });

  // =========================================================================
  // SHEET 7: ملخص تكاليف الفروع (Branch Cost Comparison Rollup)
  // =========================================================================
  const wsRollup = wb.addWorksheet(CORE_SHEET_NAMES.branchRollup, {
    views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 4 }]
  });
  const COLS_ROLLUP = 10;
  createTitleBanner(
    wsRollup,
    1,
    `🏢 ملخص مقارنة تكاليف الرواتب حسب الفروع — ${orgName}`,
    `📅 الفترة: ${periodLabel}  |  🏪 عدد الفروع: ${branchSheets.length} فرع  |  🔗 مربوط تلقائياً بشيتات الفروع`,
    COLS_ROLLUP
  );

  const headersRollup = [
    'م',
    'كود الفرع',
    'اسم الفرع',
    'عدد الموظفين / السجلات',
    'ساعات العمل الأساسية',
    'ساعات الوقت الإضافي (+)',
    'إجمالي الاستحقاقات (+)',
    'إجمالي الاستقطاعات (-)',
    'صافي رواتب الفرع (ج.م)',
    'نسبة الفرع من الإجمالي'
  ];
  applyTableHeaders(wsRollup, 4, headersRollup);

  const rollupStartRow = 5;
  const hasBranchSheets = branchSheets.length > 0;
  const rollupEndRow = hasBranchSheets ? rollupStartRow + branchSheets.length - 1 : 5;
  const rollupTotalRow = hasBranchSheets ? rollupEndRow + 1 : 6;
  const grandNetRef = masterTotals.totalNetSalary || 0;

  let rRollup = rollupStartRow;
  branchSheets.forEach((bs, idx) => {
    const q = quoteSheetName(bs.sheetName);
    const t = bs.totals;
    const sharePct = grandNetRef > 0 ? t.totalNetSalary / grandNetRef : 0;

    const rowVals = [
      idx + 1,
      bs.branchCode || '—',
      bs.branchName,
      { formula: `${q}!C8`, result: t.rowCount },
      { formula: `${q}!G8`, result: t.totalHours },
      { formula: `${q}!H8`, result: t.totalOtHours },
      { formula: `${q}!P8`, result: t.totalAdditions },
      { formula: `${q}!V8`, result: t.totalDeductions },
      { formula: `${q}!W8`, result: t.totalNetSalary },
      { formula: `IF($I$${rollupTotalRow}=0,0,I${rRollup}/$I$${rollupTotalRow})`, result: sharePct }
    ];

    writeDataRow(wsRollup, rRollup, rowVals, {
      intCols: [1, 4],
      hourCols: [5, 6],
      moneyCols: [7, 8, 9],
      pctCols: [10],
      isAlt: idx % 2 === 1,
      highlightCol: 9,
      highlightColor: t.totalNetSalary >= 0
        ? { bg: XLSX_STYLES.highlightGreen, text: XLSX_STYLES.textGreen }
        : { bg: XLSX_STYLES.highlightRed, text: XLSX_STYLES.textRed }
    });
    rRollup++;
  });

  if (hasBranchSheets) {
    wsRollup.mergeCells(rollupTotalRow, 1, rollupTotalRow, 3);
    const totRollupLbl = wsRollup.getCell(rollupTotalRow, 1);
    totRollupLbl.value = 'الإجمالي العام لجميع الفروع (Company Rollup Total)';
    totRollupLbl.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
    totRollupLbl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
    totRollupLbl.alignment = { horizontal: 'center', vertical: 'middle' };
    totRollupLbl.border = CELL_BORDER;

    const rollupTotSpecs = [
      { col: 4, fmtStr: INT_FORMAT, val: masterTotals.rowCount },
      { col: 5, fmtStr: HOURS_FORMAT, val: masterTotals.totalHours },
      { col: 6, fmtStr: HOURS_FORMAT, val: masterTotals.totalOtHours },
      { col: 7, fmtStr: MONEY_FORMAT, val: masterTotals.totalAdditions },
      { col: 8, fmtStr: MONEY_FORMAT, val: masterTotals.totalDeductions },
      { col: 9, fmtStr: MONEY_FORMAT, val: masterTotals.totalNetSalary },
      { col: 10, fmtStr: PCT_FORMAT, val: grandNetRef > 0 ? 1 : 0 }
    ];

    rollupTotSpecs.forEach(({ col, fmtStr, val }) => {
      const cell = wsRollup.getCell(rollupTotalRow, col);
      const letter = colNumToLetter(col);
      cell.value = { formula: `SUBTOTAL(109,${letter}${rollupStartRow}:${letter}${rollupEndRow})`, result: val };
      cell.numFmt = fmtStr;
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: XLSX_STYLES.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_STYLES.totalBg } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = CELL_BORDER;
    });
    wsRollup.getRow(rollupTotalRow).height = 25;
  }
  wsRollup.autoFilter = {
    from: { row: 4, column: 1 },
    to: { row: hasBranchSheets ? rollupEndRow : 4, column: COLS_ROLLUP }
  };
  autoFitWorksheetColumns(wsRollup, {
    1: 6, 2: 14, 3: 28, 4: 18, 5: 18, 6: 18, 7: 20, 8: 20, 9: 22, 10: 18
  });

  // =========================================================================
  // SHEETS 8..N: شيت مستقل لكل فرع (Separate Worksheet Per Branch)
  // =========================================================================
  branchSheets.forEach((bs) => {
    const bWs = wb.addWorksheet(bs.sheetName, {
      views: [{ rightToLeft: true, showGridLines: true, state: 'frozen', ySplit: 9 }]
    });
    renderPayrollLedgerSheet(bWs, {
      titleText: `🏥 ${orgName} — كشف رواتب فرع: ${bs.branchName}`,
      subtitleText: `📅 الفترة: ${periodLabel}  |  🏪 كود الفرع: ${bs.branchCode}  |  👥 عدد السجلات: ${bs.rows.length}  |  🕒 الإصدار: ${formattedNow}`,
      sectionBannerText: `📋 كشف رواتب ومستحقات موظفي فرع: ${bs.branchName}`,
      kpiNetTitle: `💳 صافي رواتب ${bs.branchName}`,
      rows: bs.rows,
      totals: bs.totals,
      totalLabelText: `إجمالي فرع: ${bs.branchName}`,
      isBranchSheet: true
    });
  });

  wb._model = model;
  wb._fileName = model.fileName;
  return wb;
}

/**
 * Generates the Comprehensive Multi-Tab Master Payroll & Financial Excel Workbook
 * and triggers browser download unless skipDownload: true (or non-DOM environment).
 */
export async function exportComprehensiveCompanyPayrollExcel({
  state,
  filterFn,
  mode = 'month',
  monthPicker,
  customStart,
  customEnd,
  computeEmpSummary,
  computeGrandPayroll,
  showToast,
  skipDownload = false,
  ExcelJS
}) {
  try {
    const wb = await generateComprehensivePayrollWorkbook({
      state,
      filterFn,
      mode,
      monthPicker,
      customStart,
      customEnd,
      computeEmpSummary,
      computeGrandPayroll,
      showToast,
      ExcelJS
    });

    const fileNameStr = wb._fileName || 'كشف-الرواتب-الشامل.xlsx';
    const buffer = await wb.xlsx.writeBuffer();

    if (skipDownload || typeof document === 'undefined') {
      return { workbook: wb, buffer, fileName: fileNameStr, model: wb._model };
    }

    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileNameStr;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast?.(`✓ تم تصدير شيت الرواتب والتقرير المالي الشامل (${fileNameStr}) بنجاح`);
    return true;
  } catch (error) {
    console.error('Error generating grand payroll excel:', error);
    showToast?.('⚠️ حدث خطأ أثناء تصدير شيت الإكسل الشامل');
    throw error;
  }
}
