import { getRealTodayStr } from '../../utils/timeEngine';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { fmt, arabicWeekday, AR_MONTHS, getEmployeeApprovedLeaves } from '../../utils/formatters';
import { getEmployeeDaySchedule } from '../../utils/rosterEngine';
import { isCancelledOrRejectedShift, deduplicateShiftClusters } from '../../utils/payrollSummaryEngine';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate, getEffectiveShiftHours, getShiftHoursMetrics, isVariableScheduleEmployee } from '../../utils/latePenaltyEngine';
import { triggerDirectPrint, generateOfficialPayslipHTML } from '../../utils/printHelper';
import { getCycleDateRange, isBranchTerminatedInCycle } from '../../utils/periodEngine';
import { computeEmployeeLoanDeductionsForPeriod } from '../../utils/loansEngine';
import { buildEmployeeMonthTimeline } from '../../utils/payrollTimelineHelper';
import {
  calculateRatesAndSalaries,
  isBranchMatch,
  resolveEffectiveBranchSalary,
  findBranchSummaryEntry
} from '../../utils/branchMatcher';
import {
  FIXED_HOURS_DEFICIT_REJECTION_TEXT,
  getWageModeDisplayMeta,
  buildFixedPayslipDisplayData,
  buildSalaryPreviewCardsModel,
  resolveTieredLateDisplayTotals,
  resolveMultiBranchFixedShiftDisplay
} from '../../utils/fixedPayslipViewModel';
import { resolveEffectiveBranchHireDate } from '../../utils/wagePolicyHelper';

export default function PayslipPrintModal(props) {
  if (!props.isOpen || !props.emp) return null;
  return <PayslipPrintModalContent {...props} />;
}

function PayslipPrintModalContent({
  isOpen,
  onClose,
  emp,
  month,
  shifts = [],
  adjustments = [],
  branches = [],
  orgSettings = {},
  computeEmpSummary,
  selectedBranchId = null,
  state
}) {
  const [activeBranchFilter, setActiveBranchFilter] = useState(selectedBranchId || 'all');
  const [printFitMode, setPrintFitMode] = useState('single_page');
  const scrollRef = useRef(null);

  // ⚡ تسريع فوري: ترطيب متدرج للنافذة لمنع تجميد الواجهة عند النقر
  const [isHydrated, setIsHydrated] = useState(false);
  useEffect(() => {
    let animId = requestAnimationFrame(() => {
      setIsHydrated(true);
    });
    return () => cancelAnimationFrame(animId);
  }, [isOpen, emp?.id]);

  useEffect(() => {
    setActiveBranchFilter(selectedBranchId || 'all');
  }, [selectedBranchId, isOpen, emp?.id]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [isOpen, activeBranchFilter, printFitMode]);

  const orgName = orgSettings.orgName || 'مجموعة الصيدليات الطبية';
  const gmName = orgSettings.generalManagerName || 'د. أحمد خالد - المدير العام للصيدليات';
  const logoUrl = orgSettings.logoUrl || '';

  // Month label
  const [y, m] = (month || new Date().toISOString().slice(0, 7)).split('-');
  const monthName = AR_MONTHS[parseInt(m, 10) - 1] || m;
  const fullMonthLabel = `${monthName} ${y}`;

  // Branches list for multi-branch employee
  const currentBranchId = activeBranchFilter === 'all' ? null : activeBranchFilter;

  const rawAssignedBranches = (emp.branchesDetails && emp.branchesDetails.length > 0)
    ? emp.branchesDetails
    : (emp.branchId ? [{ branchId: emp.branchId, salary: emp.salary, workHoursPerDay: emp.workHoursPerDay || 8, workDaysPerMonth: emp.workDaysPerMonth || 26 }] : []);

  const targetBranchDetails = currentBranchId
    ? (emp.branchesDetails?.find((b) => isBranchMatch(b.branchId, { id: currentBranchId })) || rawAssignedBranches.find((b) => isBranchMatch(b.branchId, { id: currentBranchId })))
    : (emp.branchesDetails?.[0] || rawAssignedBranches[0] || null);

  const { salary: baseSalary, inheritedPrimarySalary: isTargetInheritedSalary } = resolveEffectiveBranchSalary(targetBranchDetails, emp);
  const workHoursPerDay = targetBranchDetails ? (parseFloat(targetBranchDetails.workHoursPerDay || targetBranchDetails.workHours) || 8) : (parseFloat(emp.workHoursPerDay) || 8);
  const workDaysPerMonth = targetBranchDetails ? (parseFloat(targetBranchDetails.workDaysPerMonth || targetBranchDetails.workDays) || 26) : (parseFloat(emp.workDaysPerMonth) || 26);

  // Calculate cutoff range for this month via Period Engine
  const cycleRange = getCycleDateRange(month || new Date().toISOString().slice(0, 7), orgSettings || state?.orgSettings);
  const startCutoff = cycleRange.startDate;
  const endCutoff = cycleRange.endDate;

  // ⚡ تسريع جذري وتطابق 100% مع محرك الرواتب الموحد: تصفية الورديات المرفوضة/الملغاة وتجميع المتقاربة بنافذة 60 دقيقة
  const empShifts = useMemo(() => {
    const rawEmpShifts = shifts.filter((s) => {
      if (isCancelledOrRejectedShift(s)) return false;
      const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
      return isEmp && s.date >= startCutoff && s.date <= endCutoff && (!currentBranchId || isBranchMatch(s.branchId, { id: currentBranchId }));
    });

    return deduplicateShiftClusters(rawEmpShifts, { windowMinutes: 60, groupByBranch: true })
      .sort((a, b) => {
        const dComp = (a.date || '').localeCompare(b.date || '');
        if (dComp !== 0) return dComp;
        return String(a.timeIn || '').localeCompare(String(b.timeIn || ''));
      });
  }, [shifts, emp?.id, emp?.code, startCutoff, endCutoff, currentBranchId]);

  const empAdjs = useMemo(() => adjustments.filter((a) =>
    (String(a.employeeId) === String(emp.id) || a.employeeId === 'all') &&
    a.date >= startCutoff &&
    a.date <= endCutoff
  ), [adjustments, emp?.id, startCutoff, endCutoff]);

  const cycleFilterFn = useCallback((d) => {
    if (!d) return false;
    const dStr = String(d).slice(0, 10);
    return dStr >= startCutoff && dStr <= endCutoff;
  }, [startCutoff, endCutoff]);

  // Use computeEmpSummary for accurate calculations including branch selection
  const summary = useMemo(() => {
    return computeEmpSummary
      ? computeEmpSummary(emp.id, cycleFilterFn, month, currentBranchId)
      : { hours: 0, dailyRate: 0, rate: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, perBranch: {} };
  }, [computeEmpSummary, emp.id, cycleFilterFn, month, currentBranchId]);

  const totalHours = summary.hours || 0;
  const totalBreakHours = Math.round(empShifts.reduce((acc, s) => acc + (parseFloat(s.breakHours) || 0), 0) * 100) / 100;

  const hourlyRate = summary.rate || (parseFloat(baseSalary) || 0);
  const dailyRate = summary.dailyRate || (hourlyRate * workHoursPerDay);
  const baseEarnings = summary.baseEarnings || 0;

  const totalBonus = summary.totalBonus || 0;
  const totalDeduction = summary.totalDeduction || 0;
  const netSalary = summary.netSalary || 0;

  const mgmtAllowance = summary.managementAllowance !== undefined ? summary.managementAllowance : (parseFloat(emp.managementAllowance) || 0);
  const transAllowance = summary.transportAllowance !== undefined ? summary.transportAllowance : (parseFloat(emp.transportAllowance) || 0);
  const extAllowance = summary.extraAllowance !== undefined ? summary.extraAllowance : (parseFloat(emp.extraAllowance) || 0);
  const extTitle = summary.extraAllowanceTitle || emp.extraAllowanceTitle || 'أجر إضافي';

  const dailyAllowanceAmount = summary.dailyAllowanceAmount !== undefined ? summary.dailyAllowanceAmount : (parseFloat(emp.dailyAllowanceAmount) || 0);
  const dailyAllowanceTitle = summary.dailyAllowanceTitle || emp.dailyAllowanceTitle || 'بدل يومي';
  const attendedDaysCount = summary.attendedDaysCount !== undefined ? summary.attendedDaysCount : 0;
  const dailyAllowanceTotal = summary.dailyAllowanceTotal !== undefined ? summary.dailyAllowanceTotal : (attendedDaysCount * dailyAllowanceAmount);
  const dailyAllowancesBreakdown = summary.dailyAllowancesBreakdown || [];

  const totalAllowances = summary.totalAllowances !== undefined ? summary.totalAllowances : (mgmtAllowance + transAllowance + extAllowance + dailyAllowanceTotal);

  const branchIdsWithData = Object.keys(summary.perBranch || {}).filter(bId => {
    const bData = summary.perBranch[bId];
    if (!bData) return false;
    // إذا كان الموظف لديه ساعات عمل أو إضافي أو ورديات مسجلة في هذا الفرع
    if ((bData.hours && bData.hours > 0) || (bData.approvedOtHours && bData.approvedOtHours > 0) || (bData.approvedOvertimeHours && bData.approvedOvertimeHours > 0) || (bData.otEarnings && bData.otEarnings > 0) || (bData.shiftsCount && bData.shiftsCount > 0) || (bData.baseEarnings && bData.baseEarnings > 0)) {
      return true;
    }
    // أو إذا كان هذا الفرع معيناً رسمياً للموظف في عقده الأساسي (branchesDetails)
    if (emp?.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === String(bId))) {
      return true;
    }
    if (emp?.branchId && String(emp.branchId) === String(bId)) {
      return true;
    }
    return false;
  });
  const assignedBranches = useMemo(() => {
    const list = [...rawAssignedBranches];
    const seen = new Set(list.map(b => String(b.branchId)));
    branchIdsWithData.forEach(bId => {
      if (!seen.has(String(bId))) {
        seen.add(String(bId));
        const archivedMatch = Array.isArray(emp?.archivedBranchesDetails)
          ? emp.archivedBranchesDetails.find((ad) => ad && isBranchMatch(ad.branchId, { id: bId }))
          : null;
        list.push({
          branchId: bId,
          salary: archivedMatch?.salary ?? emp?.salary,
          workHoursPerDay: archivedMatch?.workHoursPerDay || archivedMatch?.workHours || emp?.workHoursPerDay || 8,
          workDaysPerMonth: archivedMatch?.workDaysPerMonth || archivedMatch?.workDays || emp?.workDaysPerMonth || 26,
          breakHours: archivedMatch?.breakHours ?? emp?.breakHours ?? 0
        });
      }
    });
    if (list.length === 0) {
      list.push({ branchId: emp?.branchId || 'default', salary: emp?.salary, workHoursPerDay: emp?.workHoursPerDay || 8, workDaysPerMonth: emp?.workDaysPerMonth || 26 });
    }
    return list;
  }, [rawAssignedBranches, branchIdsWithData, emp?.archivedBranchesDetails, emp?.salary, emp?.workHoursPerDay, emp?.workDaysPerMonth, emp?.breakHours, emp?.branchId]);

  const isMultiBranch = Boolean(
    assignedBranches.length > 1 ||
    (emp.branchesDetails && emp.branchesDetails.length > 1) ||
    emp.isFloatingStaff ||
    (emp.branches && emp.branches.length > 1) ||
    branchIdsWithData.length > 1
  );

  const getBranchName = (bId) => {
    if (!bId || bId === 'undefined' || bId === 'null') return emp?.branchName || 'الفرع الرئيسي';
    const b = (branches || orgSettings.branches || state?.branches || []).find((br) => String(br.id) === String(bId));
    return b ? b.name : (String(bId) === String(emp.branchId) ? (emp.branchName || 'الفرع الرئيسي') : `فرع ${bId}`);
  };

  const branchNames = currentBranchId
    ? getBranchName(currentBranchId)
    : (isMultiBranch
      ? assignedBranches.map(bd => getBranchName(bd.branchId)).join(' + ')
      : (emp.branchName || 'المركز الرئيسي'));

  const showPerBranchBreakdown = isMultiBranch && !currentBranchId;

  // Prepared mapped shifts for print helper
  const mappedShiftsForPrint = useMemo(() => empShifts.map((s) => {
    const isRejectedPhoto = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
    const effHours = isRejectedPhoto ? 0 : getEffectiveShiftHours(s, state);
    const hasPerm = isApprovedPermissionForDate(emp.id, s.date, state);
    return {
      ...s,
      dayName: arabicWeekday(s.date),
      hours: effHours,
      regularHours: effHours,
      hasPermission: hasPerm,
      isRejectedPhoto
    };
  }), [empShifts, emp.id, state]);

  // 1. Allowances breakdown
  const allowanceItems = useMemo(() => {
    const items = [];
    if (mgmtAllowance > 0) {
      items.push({
        id: 'allowance_mgmt',
        date: `${month} (شهري)`,
        typeLabel: '👔 بدل إدارة شهري',
        amount: mgmtAllowance,
        isPositive: true,
        details: `بدل إدارة معتمد لشغل وظيفة (${emp.jobTitle || 'موظف'})`,
        color: '#15803d'
      });
    }
    if (transAllowance > 0) {
      items.push({
        id: 'allowance_trans',
        date: `${month} (شهري)`,
        typeLabel: '🚗 بدل مواصلات شهري',
        amount: transAllowance,
        isPositive: true,
        details: 'بدل انتقال ومواصلات شهري ثابت',
        color: '#15803d'
      });
    }
    const extraAllowancesList = summary.extraAllowances || emp.extraAllowances || [];
    if (Array.isArray(extraAllowancesList) && extraAllowancesList.length > 0) {
      extraAllowancesList.forEach((ea, idx) => {
        if ((parseFloat(ea.amount) || 0) > 0) {
          const branchTag = ea.branchName ? ` (فرع: ${ea.branchName})` : '';
          items.push({
            id: `allowance_extra_${ea.id || idx}`,
            date: `${month} (شهري)`,
            typeLabel: `🏷️ ${ea.title || 'أجر إضافي'}${branchTag}`,
            amount: parseFloat(ea.amount) || 0,
            isPositive: true,
            details: `أجر وبدل إضافي مخصص من قبل الإدارة${branchTag}`,
            color: '#15803d'
          });
        }
      });
    } else if (extAllowance > 0) {
      items.push({
        id: 'allowance_extra',
        date: `${month} (شهري)`,
        typeLabel: `🏷️ ${extTitle}`,
        amount: extAllowance,
        isPositive: true,
        details: 'أجر وبدل إضافي مخصص من قبل الإدارة',
        color: '#15803d'
      });
    }

    // Daily attendance allowance items (بدل الحضور اليومي المرتبط ببصمة الدخول)
    if (Array.isArray(dailyAllowancesBreakdown) && dailyAllowancesBreakdown.length > 0) {
      dailyAllowancesBreakdown.forEach((da, idx) => {
        if (da.totalAmount > 0 || (da.dailyRate > 0 && attendedDaysCount > 0)) {
          const branchTag = da.branchName ? ` (${da.branchName})` : '';
          items.push({
            id: `allowance_daily_${da.id || idx}`,
            date: `${da.attendedDaysCount ?? attendedDaysCount} يوم حضور`,
            typeLabel: `📅 ${da.title || 'بدل يومي'}${branchTag}`,
            amount: da.totalAmount,
            isPositive: true,
            details: `احتساب بالحضور الفعلي${branchTag}: (${da.attendedDaysCount} يوم حضور بالبصمة × ${da.dailyRate} ج.م)`,
            color: '#059669'
          });
        }
      });
    } else if (dailyAllowanceTotal > 0 || (dailyAllowanceAmount > 0 && attendedDaysCount > 0)) {
      items.push({
        id: 'allowance_daily_default',
        date: `${attendedDaysCount} يوم حضور`,
        typeLabel: `📅 ${dailyAllowanceTitle}`,
        amount: dailyAllowanceTotal,
        isPositive: true,
        details: `احتساب بالحضور الفعلي: (${attendedDaysCount} يوم حضور بالبصمة × ${dailyAllowanceAmount} ج.م)`,
        color: '#059669'
      });
    }
    return items;
  }, [mgmtAllowance, transAllowance, extAllowance, extTitle, month, emp.jobTitle, emp.extraAllowances, summary.extraAllowances, dailyAllowancesBreakdown, attendedDaysCount, dailyAllowanceTotal, dailyAllowanceAmount, dailyAllowanceTitle]);

  // 2. Adjustments (Bonuses and Penalties)
  const existingAdjReqIds = useMemo(() => new Set(
    (empAdjs || []).map(a => a.requestId || a.id).filter(Boolean)
  ), [empAdjs]);

  const unmappedReqItems = useMemo(() => (state?.requests || []).filter(r => {
    if (!r) return false;
    if (String(r.employeeId) !== String(emp.id)) return false;
    const isApproved = (r.status === 'approved' || r.adminApproved === true) && !r.isCancelled && r.status !== 'cancelled' && r.status !== 'rejected';
    if (!isApproved) return false;
    if (r.objection?.status === 'approved') return false;

    const idStr = String(r.id || '');
    const isAttendanceOrLate = (
      idStr.startsWith('req_late_inc_') ||
      idStr.startsWith('req_late_') ||
      idStr.startsWith('late_inc_') ||
      idStr.startsWith('req_early_') ||
      r.type === 'lateness' ||
      r.type === 'late_penalty' ||
      r.type === 'early_exit' ||
      r.subType === 'lateness' ||
      r.subType === 'early_exit' ||
      r.source === 'late_penalty_engine' ||
      r.source === 'system_lateness'
    );
    if (isAttendanceOrLate) return false;

    const isPen = r.type === 'penalty' || r.type === 'disciplinary_penalty' || r.subType === 'disciplinary_penalty' || r.type === 'violation' || r.type === 'deduction' || idStr.startsWith('disc_');
    const isBon = r.type === 'bonus';
    if (!isPen && !isBon) return false;
    if (existingAdjReqIds.has(r.id) || existingAdjReqIds.has(`adj_pen_${r.id}`) || existingAdjReqIds.has(`adj_disc_${r.id}`) || existingAdjReqIds.has(`adj_bonus_${r.id}`)) return false;
    const rDate = r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    if (!rDate || rDate < startCutoff || rDate > endCutoff) return false;
    return true;
  }).map(r => {
    const isBon = r.type === 'bonus';
    let amt = parseFloat(r.amount || r.penaltyAmount || r.deductionFixedAmount) || 0;
    if (!amt && (r.deductionDays || r.penaltyDays || r.impactType === 'deduction_days')) {
      const days = parseFloat(r.deductionDays || r.penaltyDays || r.impactVal || 1);
      amt = Math.round(dailyRate * days * 100) / 100;
    }
    return {
      id: r.id,
      date: r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : month),
      typeLabel: isBon ? '➕ مكافأة / حافز تميز' : '➖ جزاء تأديبي لائحى معتمد',
      amount: amt,
      isPositive: isBon,
      details: r.reason || r.ruleTitle || r.details || '—',
      color: isBon ? '#16a34a' : '#dc2626'
    };
  }), [state?.requests, emp.id, existingAdjReqIds, startCutoff, endCutoff, month, dailyRate]);

  const manualItems = useMemo(() => [
    ...(empAdjs || [])
      .filter((a) => !String(a.id).startsWith('adj_loan_') && !String(a.description || a.notes || a.reason || '').includes('خصم سلفة'))
      .map((a) => ({
        id: a.id,
        date: a.date || month,
        typeLabel: a.type === 'bonus' ? '➕ مكافأة / حافز تميز' : '➖ خصم / جزاء إداري',
        amount: parseFloat(a.amount) || 0,
        isPositive: a.type === 'bonus',
        details: a.reason || a.details || a.description || '—',
        color: a.type === 'bonus' ? '#16a34a' : '#dc2626'
      })),
    ...unmappedReqItems
  ], [empAdjs, month, unmappedReqItems]);

  // 3. Late Incidents (التأخيرات) - لا تنطبق على موظفي المواعيد المتغيرة
  const isFlexibleEmp = isVariableScheduleEmployee(emp);
  const empLateIncidents = useMemo(() => {
    if (isFlexibleEmp) return [];

    const isIncidentEliminated = (inc) => {
      if (!inc) return true;
      if (inc.waived === true || inc.isCancelled === true || inc.status === 'cancelled') return true;
      if (inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') return true;
      if (inc.objection?.status === 'approved') return true;
      if (parseFloat(inc.deductionMinutes) <= 0 && parseFloat(inc.penaltyAmount) <= 0) return true;
      const hasApprovedObjection = (state?.requests || []).some(
        (r) =>
          (r.type === 'penalty_objection' || r.type === 'objection') &&
          (r.status === 'approved' || r.adminApproved) &&
          (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || (String(r.employeeId) === String(emp.id) && r.date === inc.date))
      );
      if (hasApprovedObjection) return true;
      return false;
    };

    if (Array.isArray(summary?.lateIncidentsList)) {
      return summary.lateIncidentsList.filter(
        (inc) =>
          inc &&
          !isIncidentEliminated(inc) &&
          (!currentBranchId || String(inc.branchId) === String(currentBranchId))
      );
    }
    return (state?.lateIncidents || []).filter(
      (inc) =>
        inc &&
        String(inc.employeeId) === String(emp.id) &&
        !isIncidentEliminated(inc) &&
        (!currentBranchId || String(inc.branchId) === String(currentBranchId)) &&
        (inc.date >= startCutoff && inc.date <= endCutoff)
    );
  }, [isFlexibleEmp, summary?.lateIncidentsList, state?.lateIncidents, state?.requests, emp.id, currentBranchId, startCutoff, endCutoff]);

  const latePenaltyItems = useMemo(() => (empLateIncidents || []).map((inc) => {
    const dayAmt = computeLatenessFinancialAmount(inc.deductionMinutes || 0, emp, inc.branchId || currentBranchId);
    const penaltyVal = dayAmt > 0 ? dayAmt : (parseFloat(inc.penaltyAmount) || 0);
    return {
      id: inc.id,
      date: inc.date,
      scheduledStartTime: inc.scheduledStartTime || '—',
      actualPunchInTime: inc.actualPunchInTime || '—',
      lateMinutes: inc.lateMinutes || 0,
      tierName: inc.tierName || 'فئة عامة',
      occurrenceNumber: inc.occurrenceNumber || 1,
      actionLabel: inc.actionLabel || 'خصم لائحي',
      deductionMinutes: inc.deductionMinutes || 0,
      amount: penaltyVal
    };
  }), [empLateIncidents, emp, currentBranchId]);

  // 4. Loans & Credit Medicine (السلف ومشتريات الأدوية والأقساط عبر المحرك المركزي الموحد)
  const loansCalc = computeEmployeeLoanDeductionsForPeriod(
    emp.id,
    month,
    state,
    currentBranchId || null
  );
  const empLoans = summary.loansBreakdown || loansCalc.items || [];
  const deferredLoans = summary.deferredLoansBreakdown || loansCalc.deferredItems || [];

  // 5. Absence deductions (الغياب) - لا تنطبق على موظفي المواعيد المتغيرة (ما لم يكن نظام راتب ثابت بجدول مرن)
  const isFixedSalaryMode = summary?.wageMode === 'fixed_salary' || summary?.wageMode === 'mixed';
  const absenceDaysCount = (isFlexibleEmp && !isFixedSalaryMode) ? 0 : (summary.absenceDaysCount || 0);
  const absenceDeductionTotal = (isFlexibleEmp && !isFixedSalaryMode) ? 0 : (summary.absenceDeduction || 0);
  const absenceItem = absenceDaysCount > 0 ? [{
    id: 'absence_summary',
    date: `${month} (غيابات الشهر)`,
    typeLabel: '🚫 غياب بدون إذن رسمي (غير مدفوع)',
    amount: absenceDeductionTotal,
    isPositive: false,
    details: absenceDeductionTotal > 0
      ? `خصم عدد (${absenceDaysCount}) يوم غياب بدون إذن عن الورديات × أجر اليوم (${fmt(dailyRate)} ج.م)`
      : `عدد (${absenceDaysCount}) يوم غياب بدون إذن عن الورديات (غير مدفوع الأجر - 0 س)`,
    color: '#b91c1c'
  }] : [];

  // 6. Leaves and Rest Days (سجل أيام الإجازات والراحات المأخوذة بالشهر) - معزولة بدقة لكل فرع على حدة
  const doesLeaveApplyToBranch = (l, targetBId) => {
    if (!l) return false;
    if (targetBId && Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: targetBId, branchId: targetBId }))) {
      return false;
    }
    if (!targetBId) return true;
    const isExplicitAll = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
    if (isExplicitAll) return true;
    return isBranchMatch(l.branchId, { id: targetBId, branchId: targetBId, name: l.branchName });
  };
  const rawEmpApprovedLeaves = getEmployeeApprovedLeaves(emp, state, (d) => {
    if (startCutoff && endCutoff) {
      return d >= startCutoff && d <= endCutoff;
    }
    return d.startsWith(month);
  });
  const empApprovedLeaves = currentBranchId
    ? rawEmpApprovedLeaves.filter((l) => doesLeaveApplyToBranch(l, currentBranchId))
    : rawEmpApprovedLeaves;

  // Generate date list for cycle
  const cycleDates = [];
  if (startCutoff && endCutoff) {
    let cur = new Date(startCutoff);
    const endD = new Date(endCutoff);
    if (!isNaN(cur) && !isNaN(endD) && cur <= endD) {
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = cur.getMonth() + 1;
        const cd = cur.getDate();
        cycleDates.push(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
        cur.setDate(cur.getDate() + 1);
      }
    }
  }

  const shiftDatesSet = new Set((empShifts || []).map(s => s.date));
  const leaveDatesSet = new Set();
  const allBranchLeaveDatesSet = new Set();
  const leaveRecordsByDate = new Map();

  empApprovedLeaves.forEach(l => {
    const lStart = l.startDate || l.date;
    const lEnd = l.endDate || l.date || lStart;
    if (lStart && lEnd) {
      const isExplicitAll = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
      let cur = new Date(lStart);
      const endD = new Date(lEnd);
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = cur.getMonth() + 1;
        const cd = cur.getDate();
        const ds = `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`;
        leaveDatesSet.add(ds);
        if (isExplicitAll) allBranchLeaveDatesSet.add(ds);
        if (!leaveRecordsByDate.has(ds)) leaveRecordsByDate.set(ds, []);
        leaveRecordsByDate.get(ds).push(l);
        cur.setDate(cur.getDate() + 1);
      }
    }
  });

  // 1. Build unified chronological rows & rest-day / no-shift tracking from the central timeline engine
  const { unifiedTableRows, restTimelineRows, noShiftTimelineRows, restWorkDatesSet, noShiftWorkDatesSet } = useMemo(() => {
    const timelineResult = buildEmployeeMonthTimeline({
      emp,
      month,
      state,
      startCutoff,
      endCutoff,
      selectedBranchId: currentBranchId === 'all' ? null : currentBranchId,
      hourlyRate,
      dailyRate
    });

    const restRows = [];
    const noShiftRows = [];
    const restWorkSet = new Set();
    const noShiftWorkSet = new Set();

    const mappedRows = timelineResult.rows.map((row) => {
      if (row.type === 'rest') {
        restRows.push(row);
      } else if (row.type === 'no_shift') {
        noShiftRows.push(row);
      } else if (row.type === 'shift' && row.date) {
        if (row.isRestDayWork) restWorkSet.add(row.date);
        if (row.isNoShiftDayWork) noShiftWorkSet.add(row.date);
      }

      let otBadge = null;
      if (row.isOtApproved && row.otHours > 0) {
        otBadge = (
          <span style={{ background: '#f0fdf4', color: '#16a34a', border: '1px solid #86efac', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
            ✅ إضافي معتمد (+{row.otHours.toFixed(2)} س)
          </span>
        );
      } else if (row.otStatus === 'rejected') {
        otBadge = (
          <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
            ❌ إضافي مرفوض {row.rejectedOtHours > 0 ? `(${row.rejectedOtHours.toFixed(2)} س)` : ''}
          </span>
        );
      } else if (row.otStatus === 'pending' && row.otHours > 0) {
        otBadge = (
          <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
            ⏳ إضافي قيد الاعتماد (+{row.otHours.toFixed(2)} س)
          </span>
        );
      }

      let restWorkBadge = null;
      if (row.isRestDayWork) {
        restWorkBadge = (
          <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
            🛋️ عمل في يوم راحة أسبوعية
          </span>
        );
      }

      let noShiftWorkBadge = null;
      if (row.isNoShiftDayWork) {
        noShiftWorkBadge = (
          <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fcd34d', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
            ⚠️ حضور في يوم بدون وردية
          </span>
        );
      }

      let badge = null;
      if (row.type === 'shift') {
        badge = (
          <>
            {row.isRejectedPhoto ? (
              <span style={{ background: '#fee2e2', color: '#dc2626', border: '1px solid #fca5a5', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px', display: 'inline-block' }}>
                ❌ تم رفض بصمة هذا اليوم بسبب رفض الصورة
              </span>
            ) : row.isSwapped ? (
              <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px', display: 'inline-block' }}>
                🔄 وردية متبدلة {row.swappedWithName ? `(بديل عن ${row.swappedWithName})` : ''}
              </span>
            ) : null}
            {row.isSecondment && (
              <span style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px', display: 'inline-block' }}>
                🔄 وردية انتداب ({row.targetBranchName || row.branchName || 'فرع الانتداب'})
              </span>
            )}
            {row.hoursDeficitStatus === 'rejected' && (
              <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
                ⚠️ {FIXED_HOURS_DEFICIT_REJECTION_TEXT}
              </span>
            )}
            {row.hoursDeficitStatus === 'pending' && (
              <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
                ⏳ {row.hoursDeficitReason || 'بانتظار موافقة الإدارة العليا على ساعات اليوم'}
              </span>
            )}
            {row.hoursDeficitStatus === 'approved' && (
              <span style={{ background: '#f0fdf4', color: '#15803d', border: '1px solid #86efac', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block', marginTop: '2px' }}>
                ✅ حضور معتمد (تجاوز نقص الساعات)
              </span>
            )}
            {restWorkBadge}
            {noShiftWorkBadge}
            {otBadge}
          </>
        );
      } else if (row.type === 'full_salary_day') {
        badge = (
          <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            ✅ يوم محسوب بالراتب الثابت الكامل
          </span>
        );
      } else if (row.type === 'out_of_contract') {
        badge = (
          <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🔒 خارج التعاقد
          </span>
        );
      } else if (row.type === 'no_shift') {
        badge = (
          <span style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            ⏸️ ليس له وردية
          </span>
        );
      } else if (row.type === 'rest') {
        badge = row.isSwapped ? (
          <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🔄 راحة متبدلة مع {row.swappedWithName || 'الزميل'}
          </span>
        ) : (
          <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🛋️ راحة أسبوعية
          </span>
        );
      } else if (row.type === 'leave') {
        badge = row.isUnpaid ? (
          <span style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            ⚪ إجازة بدون أجر
          </span>
        ) : (row.leaveType === 'sick' ? (
          <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🤒 إجازة مرضية
          </span>
        ) : (row.leaveType === 'weekly_rest' ? (
          <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🛋️ راحة أسبوعية معتمدة
          </span>
        ) : (
          <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🌴 إجازة سنوية
          </span>
        )));
      } else if (row.type === 'pre_hire') {
        badge = (
          <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🔒 خارج العمل
          </span>
        );
      } else if (row.type === 'other_branch') {
        badge = (
          <span style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🏢 مجدول بفرع آخر
          </span>
        );
      } else if (row.type === 'absence') {
        badge = (
          <span style={{ background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🚫 غياب بدون إذن
          </span>
        );
      } else {
        badge = (
          <span style={{ background: '#f8fafc', color: '#64748b', border: '1px solid #e2e8f0', padding: '2px 6px', borderRadius: '4px', fontSize: '9px' }}>
            ⏳ يوم متبقي بالدورة
          </span>
        );
      }

      return {
        ...row,
        badge
      };
    });

    return {
      unifiedTableRows: mappedRows,
      restTimelineRows: restRows,
      noShiftTimelineRows: noShiftRows,
      restWorkDatesSet: restWorkSet,
      noShiftWorkDatesSet: noShiftWorkSet
    };
  }, [emp, month, state, startCutoff, endCutoff, currentBranchId, hourlyRate, dailyRate]);

  // 3. Absence days (أيام الغياب غير المبرر عن الورديات المجدولة - للأيام المنقضية فقط)
  // لا تنطبق إطلاقاً على موظفي المواعيد المتغيرة أو المنطق الأول للراتب الثابت أو أيام الفروع الثابتة
  const absenceDayItems = [];
  if (!isFlexibleEmp || isFixedSalaryMode) {
    const today = getRealTodayStr();
    const hireDate = currentBranchId
      ? resolveEffectiveBranchHireDate(emp, currentBranchId)
      : (emp?.hireDate || emp?.hiring_date || emp?.contractStartDate);
    const isPureFixedMode = summary?.wageMode === 'fixed_salary';
    const fixedBranchIdsSet = new Set(
      Object.values(summary?.perBranch || {})
        .filter((pb) => pb && pb.wageMode === 'fixed_salary')
        .map((pb) => String(pb.branchId))
    );
    const hourlyBranchIdsSet = new Set(
      Object.values(summary?.perBranch || {})
        .filter((pb) => pb && pb.wageMode !== 'fixed_salary')
        .map((pb) => String(pb.branchId))
    );
    cycleDates.forEach(dateStr => {
      if (dateStr >= today) return; // لا تحتسب الأيام الحالية أو المستقبلية كغياب
      if (hireDate && dateStr < hireDate) return; // 🛡️ حصانة مطلقة: لا غياب إطلاقاً قبل تاريخ التعيين الرسمي
      if (shiftDatesSet.has(dateStr)) return;
      if (currentBranchId && leaveDatesSet.has(dateStr)) return;
      if (!currentBranchId && allBranchLeaveDatesSet.has(dateStr)) return;
      const fixedAbsRow = isFixedSalaryMode ? summary?.fixedDailyBreakdown?.[dateStr] : null;
      const daySched = getEmployeeDaySchedule(emp.id, dateStr, state, currentBranchId);
      if (daySched?.isPreHire) return;
      const effDayBranchHire = !currentBranchId && daySched?.branchId
        ? resolveEffectiveBranchHireDate(emp, daySched.branchId)
        : '';
      if (effDayBranchHire && dateStr < effDayBranchHire) return;
      const daySchedBranchId = String(daySched?.branchId || '').trim();
      const schedBranchIds = Array.isArray(daySched?.shifts) && daySched.shifts.length > 0
        ? daySched.shifts.map((s) => String(s?.branchId || '').trim()).filter(Boolean)
        : (daySchedBranchId ? [daySchedBranchId] : []);
      const dateLeaves = leaveRecordsByDate.get(dateStr) || [];
      const isDateLeaveExcusedForBranch = (bId) => dateLeaves.some((l) => doesLeaveApplyToBranch(l, bId));
      const hasHourlyScheduledShift = schedBranchIds.some((bId) => hourlyBranchIdsSet.has(bId) && !isDateLeaveExcusedForBranch(bId));
      const hasOnlyFixedScheduledShifts = schedBranchIds.length > 0 && schedBranchIds.every((bId) => fixedBranchIdsSet.has(bId));
      const isFixedBranchDay = Boolean(isPureFixedMode || (hasOnlyFixedScheduledShifts && !hasHourlyScheduledShift));
      if (!currentBranchId && schedBranchIds.length > 0 && schedBranchIds.every((bId) => isDateLeaveExcusedForBranch(bId)) && !fixedAbsRow) return;
      const isFixedAbsent = Boolean(fixedAbsRow && (fixedAbsRow.status === 'absent' || fixedAbsRow.absenceDeduction > 0));
      const isRegularAbsent = Boolean(
        !isFlexibleEmp &&
        !isFixedBranchDay &&
        daySched &&
        daySched.type !== 'off' &&
        !daySched.isOff &&
        daySched.type !== 'no_shift' &&
        !daySched.isNoShift &&
        !daySched.isOtherBranchShift
      );
      if (isFixedAbsent || isRegularAbsent) {
        const shiftBranch = daySched?.branchId ? getBranchName(daySched.branchId) : '';
        const shiftTime = (daySched?.start && daySched?.end) ? `${daySched.start} - ${daySched.end}` : 'وردية كاملة';
        const isDayFixedAbs = Boolean(isFixedAbsent || summary?.wageMode === 'fixed_salary');
        const rowDed = isDayFixedAbs ? (fixedAbsRow?.absenceDeduction || dailyRate) : 0;
        absenceDayItems.push({
          id: `abs_${dateStr}`,
          date: dateStr,
          dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
          dayName: arabicWeekday(dateStr),
          scheduledShift: `${shiftTime}${daySched?.isSwapped ? ` (بديل عن ${daySched.swappedWithName || 'الزميل'})` : ''}${shiftBranch ? ` (${shiftBranch})` : ''}`,
          deductionAmt: rowDed,
          effectLabel: rowDed > 0 ? `-${fmt(rowDed)} ج.م (غياب)` : 'غير مدفوع (0 س / 0.00 ج.م)',
          effectColor: '#dc2626',
          reason: daySched?.isSwapped ? `غياب عن وردية متبدلة معتمدة لتغطية ${daySched.swappedWithName || 'الزميل'}` : 'غياب بدون إذن رسمي / عدم تسجيل بصمة حضور أو تقديم طلب إجازة'
        });
      }
    });
  }

  const totalAbsenceDaysCount = (isFlexibleEmp && !isFixedSalaryMode) ? 0 : (summary.absenceDaysCount !== undefined ? summary.absenceDaysCount : absenceDayItems.length);
  const totalAbsenceDeductionAmt = (isFlexibleEmp && !isFixedSalaryMode) ? 0 : (summary.absenceDeduction || 0);

  if ((!isFlexibleEmp || isFixedSalaryMode) && absenceDayItems.length === 0 && totalAbsenceDaysCount > 0) {
    for (let i = 0; i < totalAbsenceDaysCount; i++) {
      const perDayDed = totalAbsenceDeductionAmt > 0 && totalAbsenceDaysCount > 0
        ? Math.round((totalAbsenceDeductionAmt / totalAbsenceDaysCount) * 100) / 100
        : 0;
      absenceDayItems.push({
        id: `abs_sum_${i + 1}`,
        date: `${month}`,
        dateRangeLabel: `يوم غياب مسجل بالشهر (#${i + 1})`,
        dayName: 'غياب',
        scheduledShift: 'وردية عمل مجدولة',
        deductionAmt: perDayDed,
        effectLabel: perDayDed > 0 ? `-${fmt(perDayDed)} ج.م (غياب)` : 'غير مدفوع (0 س / 0.00 ج.م)',
        effectColor: '#dc2626',
        reason: 'غياب بدون إذن رسمي مسجل في نظام المرتبات'
      });
    }
  }

  const fixedDisplay = useMemo(
    () => buildFixedPayslipDisplayData(summary, { rows: unifiedTableRows }, emp),
    [summary, unifiedTableRows, emp]
  );
  const salaryCardsModel = useMemo(
    () => buildSalaryPreviewCardsModel(summary, emp, branches, month),
    [summary, emp, branches, month]
  );
  const modalWageMeta = fixedDisplay.wageMeta;
  const tieredLateDisplay = useMemo(
    () => resolveTieredLateDisplayTotals(summary, latePenaltyItems),
    [summary, latePenaltyItems]
  );

  // Request 24: Remove loans and unpaid leaves from generalFinancialItems (except explicit fixed_salary deductions)
  const generalFinancialItems = [...allowanceItems, ...manualItems, ...absenceItem, ...fixedDisplay.fixedDeductionItems];

  const handlePrint = () => {
    try {
      const html = generateOfficialPayslipHTML({
        emp,
        month,
        shifts: mappedShiftsForPrint,
        adjustments: empAdjs,
        branches,
        orgSettings,
        summary,
        startCutoff,
        endCutoff,
        fullMonthLabel,
        selectedBranchId: currentBranchId,
        state,
        printFitMode
      });
      triggerDirectPrint(html, `كشف مرتب - ${emp.name} - ${fullMonthLabel}`);
    } catch (err) {
      console.error('Error generating official payslip print:', err);
      window.print();
    }
  };

  return (
    <div className="modal-backdrop payslip-print-backdrop" style={{ zIndex: 2100, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div
        className="modal-content payslip-modal-container"
        style={{
          maxWidth: '880px',
          width: '95%',
          background: '#ffffff',
          padding: '0',
          maxHeight: '94vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: '16px',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
          border: '1px solid var(--border)'
        }}
      >
        {/* ── Modal Action Bar (Fixed, Crisp & Clean) ── */}
        <div
          className="no-print"
          style={{
            background: 'var(--surface-muted, #f8fafc)',
            padding: '12px 20px',
            borderBottom: '1px solid var(--border, #e2e8f0)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderRadius: '16px 16px 0 0',
            flexShrink: 0,
            flexWrap: 'wrap',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '20px' }}>📄</span>
            <div>
              <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--text, #0f172a)', fontSize: '15px', fontWeight: 800 }}>
                كشف المرتب والبصمات الرسمي (A4)
              </h4>
              <span style={{ fontSize: '11.5px', color: 'var(--muted, #64748b)' }}>
                شهر {fullMonthLabel} · {emp.name} {isMultiBranch && <strong style={{ color: '#0f766e' }}>· (موظف متعدد الفروع)</strong>}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {/* Multi-Branch Selector if employee works in multiple branches */}
            {isMultiBranch && (
              <select
                value={activeBranchFilter}
                onChange={(e) => setActiveBranchFilter(e.target.value)}
                style={{
                  padding: '6px 10px',
                  borderRadius: '8px',
                  border: '1.5px solid #0f766e',
                  fontSize: '12px',
                  fontWeight: 'bold',
                  background: '#fff',
                  color: '#0f766e',
                  fontFamily: 'Cairo, sans-serif'
                }}
              >
                <option value="all">🏛️ كافة الفروع مجمعة ومفصلة</option>
                {assignedBranches.map(bd => (
                  <option key={bd.branchId} value={bd.branchId}>
                    📍 {getBranchName(bd.branchId)}
                  </option>
                ))}
              </select>
            )}

            {/* Print Scale Selector */}
            <div style={{ display: 'flex', background: 'var(--surface, #ffffff)', borderRadius: '8px', padding: '2px', border: '1px solid var(--border, #cbd5e1)' }}>
              <button
                type="button"
                onClick={() => setPrintFitMode('single_page')}
                style={{
                  padding: '5px 12px',
                  fontSize: '12px',
                  borderRadius: '6px',
                  border: 'none',
                  cursor: 'pointer',
                  background: printFitMode === 'single_page' ? 'var(--primary, #0f766e)' : 'transparent',
                  color: printFitMode === 'single_page' ? '#ffffff' : 'var(--text, #334155)',
                  fontWeight: printFitMode === 'single_page' ? 'bold' : 'normal',
                  transition: 'all 0.15s ease'
                }}
                title="ملاءمة كامل المحتوى في حدود صفحة A4 واحدة مدمجة"
              >
                📄 صفحة A4 واحدة مدمجة
              </button>
              <button
                type="button"
                onClick={() => setPrintFitMode('full')}
                style={{
                  padding: '5px 12px',
                  fontSize: '12px',
                  borderRadius: '6px',
                  border: 'none',
                  cursor: 'pointer',
                  background: printFitMode === 'full' ? 'var(--primary, #0f766e)' : 'transparent',
                  color: printFitMode === 'full' ? '#ffffff' : 'var(--text, #334155)',
                  fontWeight: printFitMode === 'full' ? 'bold' : 'normal',
                  transition: 'all 0.15s ease'
                }}
                title="عرض وطباعة بالمقاس الطبيعي الممتد"
              >
                📜 المقاس الطبيعي الممتد
              </button>
            </div>

            <button
              type="button"
              className="btn btn-start"
              onClick={handlePrint}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 18px',
                fontWeight: 'bold',
                fontSize: '13px',
                background: '#0f766e',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(15, 118, 110, 0.25)'
              }}
            >
              🖨️ طباعة كشف المرتب (PDF)
            </button>

            <button
              type="button"
              className="btn btn-ghost"
              onClick={onClose}
              style={{
                padding: '8px 14px',
                fontSize: '13px',
                borderRadius: '8px',
                cursor: 'pointer',
                border: '1px solid var(--border, #cbd5e1)',
                background: 'transparent',
                color: 'var(--text, #334155)'
              }}
            >
              ✕ إغلاق
            </button>
          </div>
        </div>

        {/* ── Printable Payslip Layout Body (Preview Area) ── */}
        <div
          ref={scrollRef}
          className="payslip-scroll-area"
          style={{
            overflowY: 'auto',
            overflowX: 'hidden',
            flex: 1,
            padding: '16px 20px',
            background: '#f1f5f9',
            scrollBehavior: 'smooth'
          }}
        >
          {!isHydrated ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: '#0f766e', fontWeight: 600 }}>
              <div className="spinner" style={{ margin: '0 auto 12px auto' }}></div>
              <span>جاري تجهيز كشف مفردات المرتب والبيانات الحسابية...</span>
            </div>
          ) : (
            <div
              id="printable-payslip"
              style={{
                maxWidth: '820px',
                width: '100%',
                margin: '0 auto',
                background: '#ffffff',
                padding: printFitMode === 'single_page' ? '18px 22px' : '24px 28px',
                borderRadius: '12px',
                boxShadow: '0 4px 12px rgba(0,0,0,0.05)',
                fontFamily: "'Cairo', 'Tajawal', sans-serif",
                color: '#1e293b',
                direction: 'rtl',
                boxSizing: 'border-box'
              }}
            >
              {/* Header Banner */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  borderBottom: '3px double #0f766e',
                  paddingBottom: '10px',
                  marginBottom: '12px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  {logoUrl ? (
                    <img src={logoUrl} alt="Logo" style={{ height: '50px', borderRadius: '8px' }} />
                  ) : (
                    <div style={{ width: '46px', height: '46px', background: '#0f766e', color: '#fff', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '22px' }}>
                      🏥
                    </div>
                  )}
                  <div>
                    <h2 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', fontSize: '18px', fontWeight: 800 }}>{orgName}</h2>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>{gmName}</span>
                  </div>
                </div>

                <div style={{ textAlign: 'left' }}>
                  <div style={{ background: '#0f766e', color: '#fff', padding: '4px 16px', borderRadius: '8px', fontWeight: 'bold', fontSize: '13.5px', fontFamily: 'Cairo' }}>
                    كشف مرتب شهر {fullMonthLabel}
                  </div>
                  <div style={{ fontSize: '11px', color: '#0f766e', marginTop: '3px', fontWeight: 'bold' }}>
                    الفترة: من {startCutoff} إلى {endCutoff}
                  </div>
                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                    تاريخ الطباعة: {new Date().toISOString().slice(0, 10)}
                  </div>
                </div>
              </div>

              {/* Employee Info Card */}
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  padding: '8px 14px',
                  marginBottom: '12px',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: '6px',
                  fontSize: '11.5px'
                }}
              >
                <div>الموظف: <strong style={{ color: '#0f766e', fontSize: '13px' }}>{emp.name}</strong></div>
                <div>كود الموظف: <strong>{emp.code}</strong></div>
                <div>المسمى الوظيفي: <strong>{emp.jobTitle}</strong></div>
                <div>الفرع / الفروع: <strong>{branchNames}</strong></div>
                {emp.noMonthlySchedule ? (
                  <div>نظام العمل: <strong style={{ color: '#6d28d9' }}>مواعيد متغيرة (أيام الراحة: {(emp.weeklyRestDays || ['الجمعة']).join('، ')})</strong></div>
                ) : (
                  <div>رقم الهاتف: <strong>{emp.phone || '—'}</strong></div>
                )}
                <div>هاتف الطوارئ: <strong>{emp.relativePhone || emp.emergencyPhone || '—'}</strong></div>
                <div style={{ gridColumn: '1 / -1', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span>نظام الأجر المعتمد:</span>
                  <span style={{ background: modalWageMeta.bg, color: modalWageMeta.text, border: `1px solid ${modalWageMeta.border}`, padding: '1px 8px', borderRadius: '6px', fontWeight: 800, fontSize: '11px' }}>
                    {modalWageMeta.label}
                  </span>
                  {salaryCardsModel.fixedBranches.map((fb) => (
                    <span key={fb.branchId} style={{ background: fb.wageMeta.bg, color: fb.wageMeta.text, border: `1px solid ${fb.wageMeta.border}`, padding: '1px 8px', borderRadius: '6px', fontWeight: 700, fontSize: '10.5px' }}>
                      💼 {fb.branchName}: {fmt(fb.contractualMonthlySalary)} ج.م ({fb.wageMeta.shortLabel})
                    </span>
                  ))}
                </div>
              </div>

              {/* Calculation & Earnings Section (Multi-Branch Breakdown or Single Branch Card) */}
              {showPerBranchBreakdown ? (
                /* Multi-Branch Detailed Breakdown Grid */
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ background: '#0f766e', color: '#fff', padding: '6px 12px', borderRadius: '8px 8px 0 0', fontWeight: 800, fontSize: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>🏢 تفاصيل احتساب الأجر وسعر الساعة وساعات العمل لكل فرع على حدة ({assignedBranches.length} فروع):</span>
                    <span style={{ fontSize: '10px', background: 'rgba(255,255,255,0.2)', padding: '2px 8px', borderRadius: '4px' }}>موظف متعدد الفروع</span>
                  </div>
                  <div style={{ border: '1.5px solid #0f766e', borderTop: 'none', padding: '8px', background: '#f8fafc', display: 'grid', gridTemplateColumns: `repeat(${assignedBranches.length > 2 ? '3' : '2'}, 1fr)`, gap: '8px' }}>
                    {assignedBranches.map((bd, idx) => {
                      const bId = bd.branchId;
                      const bName = getBranchName(bId);
                      const bSum = findBranchSummaryEntry(summary.perBranch, bId) || {};
                      const { salary: bSalary, inheritedPrimarySalary: bInherited } = resolveEffectiveBranchSalary(bd, emp);
                      const bWorkHours = parseFloat(bd.workHours || bd.workHoursPerDay) || (parseFloat(emp.workHoursPerDay) || 8);
                      const bWorkDays = parseFloat(bd.workDays || bd.workDaysPerMonth) || (parseFloat(emp.workDaysPerMonth) || 26);
                      const fallbackRates = calculateRatesAndSalaries({
                        salaryInput: bSalary,
                        workHoursPerDay: bWorkHours,
                        workDaysPerMonth: bWorkDays,
                        breakHours: bd.breakHours || 0
                      });
                      const bDailyRate = bSum.dailyRate || fallbackRates.dailyRate || (bWorkDays > 0 ? (bSalary * bWorkHours) / bWorkDays : 0);
                      const bHourlyRate = bSum.rate || bSum.hourlyRate || fallbackRates.hourlyRate || (bWorkHours > 0 ? bDailyRate / bWorkHours : bSalary);
                      const bHours = bSum.hours || 0;
                      const bWorkedHours = bSum.actualWorkedHours !== undefined ? bSum.actualWorkedHours : Math.max(0, bHours - (bSum.paidLeaveHours || 0));
                      const bPaidLeaveDays = bSum.paidLeaveDaysCount || 0;
                      const bPaidLeaveHours = bSum.paidLeaveHours || 0;
                      const bPaidLeaveEarn = bSum.paidLeaveEarnings || 0;
                      const bUnpaidLeaveDays = bSum.unpaidLeaveDaysCount || 0;
                      const bUnpaidLeaveDed = bSum.unpaidLeaveDeduction || 0;
                      const bBaseEarn = bSum.baseEarnings !== undefined ? bSum.baseEarnings : (bHours * bHourlyRate);
                      const bNetBaseEarn = bSum.netBaseEarnings !== undefined ? bSum.netBaseEarnings : Math.max(0, bBaseEarn - bUnpaidLeaveDed);
                      const bPaidWorkDays = bSum.paidWorkDaysCount ?? bSum.accomplishedWorkDaysCount ?? 0;
                      const bOtHours = bSum.approvedOtHours ?? bSum.approvedOvertimeHours ?? 0;
                      const bOtEarn = bSum.otEarnings ?? bSum.overtimeEarnings ?? 0;
                      const bWageMeta = getWageModeDisplayMeta(bSum?.wageMode ? bSum : null, bd);
                      const bHireDate = bSum.hireDate || bd.hireDate || '';

                      return (
                        <div key={bId || idx} style={{ border: '1.5px solid #bbf7d0', borderRadius: '8px', overflow: 'hidden', background: '#ffffff', boxShadow: '0 1px 2px rgba(0,0,0,0.02)' }}>
                          <div style={{ background: '#f0fdf4', padding: '5px 10px', color: '#047857', fontWeight: 800, fontSize: '11px', borderBottom: '1.5px solid #bbf7d0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                            <span>📍 {bName}</span>
                            <span style={{ fontSize: '8.5px', background: bWageMeta.bg, color: bWageMeta.text, border: `1px solid ${bWageMeta.border}`, padding: '1px 5px', borderRadius: '4px' }}>
                              {bWageMeta.shortLabel}
                            </span>
                          </div>
                          <div style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '10px' }}>
                            {bHireDate && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', background: '#eff6ff', color: '#1d4ed8', padding: '2px 5px', borderRadius: '4px', fontSize: '9px', fontWeight: 700 }}>
                                <span>📅 تاريخ التعيين بالفرع:</span>
                                <strong>{bHireDate}</strong>
                              </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>{bWageMeta.isFixed ? '1. الراتب الشهري الثابت:' : '1. سعر الساعة الشهري (الإدارة):'}</span>
                              <strong>
                                {fmt(bWageMeta.isFixed ? (bSum.effectiveSalary || bSum.monthlySalary || bSalary) : bSalary)} ج.م
                                {(bInherited || bSum.inheritedPrimarySalary) && (
                                  <span style={{ fontSize: '8.5px', color: '#0284c7', marginRight: '4px' }}>(موروث)</span>
                                )}
                              </strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>2. ساعات اليوم / أيام الشهر:</span>
                              <strong>{bWorkHours} س · {bWorkDays} يوم</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>{bWageMeta.isFixed ? '3. أجر اليوم المعتمد:' : `3. سعر اليوم = (${fmt(bSalary)} × ${bWorkHours}) ÷ ${bWorkDays}:`}</span>
                              <strong style={{ color: '#047857' }}>{fmt(bDailyRate)} ج.م / يوم</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px', color: '#047857', fontWeight: 'bold' }}>
                              <span>{bWageMeta.isFixed ? '✅ 4. أجر الساعة الإضافي:' : '✅ 4. سعر الساعة المعتمد:'}</span>
                              <span>{fmt(bHourlyRate)} ج.م / ساعة</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px', color: '#1e293b' }}>
                              <span>{bWageMeta.isFixed ? '5. الأيام / الساعات المسجلة:' : '5. الساعات المسجلة بالفرع:'}</span>
                              <div style={{ textAlign: 'left' }}>
                                <strong style={{ fontSize: '11px' }}>
                                  {bWageMeta.isFixed
                                    ? `${bPaidWorkDays}${bSum.accomplishedWorkDaysCount > 0 ? ` يوم من ${bSum.accomplishedWorkDaysCount}` : ' يوم'}${bWageMeta.fixedLogicType === 'fixed_full' && !bSum.completedCycle && bSum.cycleTotalDaysCount ? ` (الدورة: ${bSum.cycleTotalDaysCount})` : ''} (${fmt(bHours)} س)`
                                    : `${fmt(bHours)} ساعة`}
                                </strong>
                                {bPaidLeaveDays > 0 && (
                                  <div style={{ fontSize: '8.5px', color: '#15803d', fontWeight: 700 }}>
                                    (عمل: {fmt(bWorkedHours)} س + إجازة: {fmt(bPaidLeaveHours)} س)
                                  </div>
                                )}
                              </div>
                            </div>
                            {(bPaidLeaveDays > 0 || bUnpaidLeaveDays > 0) && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px', color: bUnpaidLeaveDed > 0 ? '#b91c1c' : '#15803d', background: bUnpaidLeaveDed > 0 ? '#fef2f2' : '#f0fdf4', padding: '2px 4px', borderRadius: '4px' }}>
                                <span>🌴 أيام الإجازات بالفرع:</span>
                                <strong>
                                  {bPaidLeaveDays > 0 ? `${bPaidLeaveDays} يوم مدفوع (+${fmt(bPaidLeaveEarn)} ج.م)` : ''}
                                  {bUnpaidLeaveDays > 0 ? `${bPaidLeaveDays > 0 ? ' · ' : ''}${bUnpaidLeaveDays} بدون أجر${bUnpaidLeaveDed > 0 ? ` (-${fmt(bUnpaidLeaveDed)} ج.م)` : ''}` : ''}
                                </strong>
                              </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontWeight: 800, fontSize: '11px', ...(bOtHours > 0 ? { borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' } : {}) }}>
                              <span>{bUnpaidLeaveDed > 0 ? '6. صافي مستحق الفرع:' : '6. المستحقات بالفرع:'}</span>
                              <span>{fmt(bUnpaidLeaveDed > 0 ? bNetBaseEarn : bBaseEarn)} ج.م</span>
                            </div>
                            {bOtHours > 0 && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#166534', fontWeight: 800, fontSize: '10px' }}>
                                <span>⭐ إضافي الفرع ({fmt(bOtHours)} س):</span>
                                <span>+{fmt(bOtEarn)} ج.م</span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {/* Overall Strip */}
                  <div style={{ background: '#f0fdf4', border: '1.5px solid #0f766e', borderTop: 'none', padding: '6px 12px', borderRadius: '0 0 8px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', fontWeight: 800, color: '#047857', flexWrap: 'wrap', gap: '8px' }}>
                    <span>
                      إجمالي ساعات العمل بكافة الفروع: <strong style={{ color: '#0f172a' }}>{fmt(totalHours)} ساعة</strong>
                      {(summary.paidLeaveDaysCount || 0) > 0 && (
                        <span style={{ fontSize: '10px', color: '#15803d', marginRight: '6px' }}>
                          (منها {summary.paidLeaveDaysCount} يوم إجازة مدفوعة = {fmt(summary.paidLeaveHours)} س | +{fmt(summary.paidLeaveEarnings)} ج.م)
                        </span>
                      )}
                    </span>
                    <span>إجمالي المستحقات الأساسية: <strong style={{ color: '#0f172a' }}>{fmt(baseEarnings)} ج.م</strong></span>
                    {summary.approvedOvertimeHours > 0 && <span>إجمالي الإضافي: <strong>+{fmt(summary.overtimeEarnings)} ج.م</strong></span>}
                  </div>
                </div>
              ) : (
                /* Single Branch Side-by-Side Calculation Boxes */
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px', direction: 'rtl' }}>
                  {/* Right Box */}
                  <div style={{ border: '1.5px solid #bbf7d0', borderRadius: '10px', overflow: 'hidden', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ background: '#f0fdf4', padding: '7px 14px', color: '#047857', fontWeight: 800, fontSize: '12px', borderBottom: '1.5px solid #bbf7d0', display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'Cairo' }}>
                      <span>⚙️</span>
                      <span>{fixedDisplay.isFixedSalary ? 'معدلات الراتب الثابت الأساسي' : 'احتساب سعر الساعة وأجر اليوم وفق المعادلة المعتمدة'}</span>
                    </div>
                    <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '5px' }}>
                        <span style={{ color: '#334155' }}>
                          {fixedDisplay.isFixedSalary ? '1. الراتب الشهري التعاقدي (ثابت)' : '1. سعر الساعة الشهري (المدخل من الإدارة)'}
                        </span>
                        <strong style={{ color: '#0f172a' }}>
                          {fmt(fixedDisplay.isFixedSalary ? (summary.monthlySalary || baseSalary) : baseSalary)} ج.م
                          {isTargetInheritedSalary && (
                            <span style={{ fontSize: '9px', color: '#0284c7', marginRight: '4px' }}>(موروث من الأساسي)</span>
                          )}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '5px' }}>
                        <span style={{ color: '#334155' }}>2. ساعات العمل اليومية المدخلة</span>
                        <strong style={{ color: '#0f172a' }}>{workHoursPerDay} س / يوم</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '5px' }}>
                        <span style={{ color: '#334155' }}>3. أيام العمل الشهرية المدخلة</span>
                        <strong style={{ color: '#0f172a' }}>{workDaysPerMonth} يوم / شهر</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '5px' }}>
                        <span style={{ color: '#334155' }}>
                          {fixedDisplay.isFixedSalary
                            ? `4. أجر اليوم = ${fmt(summary.monthlySalary || baseSalary)} ÷ ${workDaysPerMonth}`
                            : `4. سعر اليوم = (${fmt(baseSalary)} × ${workHoursPerDay}) ÷ ${workDaysPerMonth}`}
                        </span>
                        <strong style={{ color: '#047857' }}>{fmt(dailyRate)} ج.م / يوم</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#047857', fontWeight: 800, fontSize: '11.5px', paddingTop: '2px' }}>
                        <span>{fixedDisplay.isFixedSalary ? `✅ 5. أجر الساعة الإضافي = ${fmt(dailyRate)} ÷ ${workHoursPerDay}` : `✅ 5. سعر الساعة اليومي = ${fmt(dailyRate)} ÷ ${workHoursPerDay}`}</span>
                        <span>{fmt(hourlyRate)} ج.م / ساعة</span>
                      </div>
                    </div>
                  </div>

                  {/* Left Box */}
                  <div style={{ border: '1.5px solid #bbf7d0', borderRadius: '10px', overflow: 'hidden', background: '#ffffff', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ background: '#f0fdf4', padding: '7px 14px', color: '#047857', fontWeight: 800, fontSize: '12px', borderBottom: '1.5px solid #bbf7d0', display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'Cairo' }}>
                      <span>⏱️</span>
                      <span>{fixedDisplay.isFixedSalary ? 'أيام الاستحقاق الأساسي والمستحقات' : 'ساعات العمل وأجر اليوم / المستحقات'}</span>
                    </div>
                    <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '11px', flex: 1, justifyContent: 'center' }}>
                      {fixedDisplay.isFixedSalary ? (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' }}>
                            <span style={{ color: '#334155', fontWeight: 600 }}>الأيام المحتسبة بالدورة ({summary.completedCycle ? 'مكتملة' : 'حتى تاريخه'})</span>
                            <strong style={{ color: '#0f172a', fontSize: '11.5px' }}>
                              {(summary.paidWorkDaysCount ?? summary.accomplishedWorkDaysCount ?? 0)}
                              {(summary.accomplishedWorkDaysCount || 0) > 0
                                ? ` يوم من ${summary.accomplishedWorkDaysCount}`
                                : ' يوم'}
                              {summary.fixedLogicType === 'fixed_full' && !summary.completedCycle && (summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount)
                                ? ` (الدورة: ${summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount})`
                                : ''} ({fmt(totalHours)} س)
                            </strong>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#047857', fontWeight: 800, fontSize: '11.5px', ...(summary.approvedOvertimeHours > 0 ? { borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' } : {}) }}>
                            <span>
                              المستحقات الأساسية ({summary.completedCycle
                                ? 'راتب كامل'
                                : (summary.fixedLogicType === 'fixed_full'
                                  ? `تناسب تقويمي: ${summary.accomplishedWorkDaysCount || 0} ÷ ${summary.cycleTotalDaysCount || salaryCardsModel?.cycleTotalDaysCount || 30}`
                                  : `${summary.accomplishedWorkDaysCount || 0} يوم × ${fmt(dailyRate)}`)})
                            </span>
                            <span style={{ fontSize: '12px' }}>{fmt(baseEarnings)} ج.م</span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' }}>
                            <span style={{ color: '#334155', fontWeight: 600 }}>عدد ساعات العمل الأساسية المسجلة</span>
                            <strong style={{ color: '#0f172a', fontSize: '11.5px' }}>{fmt(totalHours)} ساعة</strong>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#047857', fontWeight: 800, fontSize: '11.5px', ...(summary.approvedOvertimeHours > 0 ? { borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' } : {}) }}>
                            <span>المستحقات الأساسية ({fmt(totalHours)} س × {fmt(hourlyRate)} ج.م)</span>
                            <span style={{ fontSize: '12px' }}>{fmt(baseEarnings)} ج.م</span>
                          </div>
                        </>
                      )}
                      {summary.approvedOvertimeHours > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#166534', fontWeight: 800, fontSize: '11.5px' }}>
                          <span>⭐ أجر الوقت الإضافي المعتمد ({fmt(summary.approvedOvertimeHours)} س × {fmt(hourlyRate)} ج.م)</span>
                          <span>+{fmt(summary.overtimeEarnings)} ج.م</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Attendance Punches & Leaves Section (Separate Table for each branch if Multi-Branch) */}
              {showPerBranchBreakdown ? (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', borderRight: '3px solid #0f766e', paddingRight: '6px', fontSize: '13px', fontWeight: 800 }}>
                      📋 أولاً: سجلات وبصمات الحضور والإجازات والراحات مفصلة لكل فرع على حدة ({empShifts.length} وردية{(summary.paidLeaveDaysCount || 0) > 0 ? ` + ${summary.paidLeaveDaysCount} إجازة مدفوعة` : ''}{(summary.unpaidLeaveDaysCount || 0) > 0 ? ` + ${summary.unpaidLeaveDaysCount} بدون أجر` : ''}{restTimelineRows.length > 0 ? ` + ${restTimelineRows.length} راحة أسبوعية` : ''}{noShiftTimelineRows.length > 0 ? ` + ${noShiftTimelineRows.length} بدون وردية` : ''})
                    </h4>
                    <span style={{ fontSize: '11px', color: '#0f766e', fontWeight: 'bold' }}>
                      إجمالي كافة الفروع: {fmt(totalHours)} س | {fmt(baseEarnings)} ج.م
                    </span>
                  </div>

                  {(() => {
                    const branchMap = {};
                    const primaryBranchKey = String(emp.branchId || assignedBranches[0]?.branchId || 'default');
                    assignedBranches.forEach(bd => {
                      branchMap[String(bd.branchId)] = [];
                    });

                    const resolveBranchBucketKey = (rawBId) => {
                      if (!rawBId || rawBId === 'all') return primaryBranchKey;
                      const matched = assignedBranches.find(bd => isBranchMatch(bd.branchId, { id: rawBId }));
                      return matched ? String(matched.branchId) : String(rawBId);
                    };

                    const allWorkedDatesSet = new Set();
                    const branchWorkedDatesSet = new Set();

                    empShifts.forEach(s => {
                      const bKey = resolveBranchBucketKey(s.branchId || primaryBranchKey);
                      if (!branchMap[bKey]) branchMap[bKey] = [];
                      branchMap[bKey].push({ ...s, _rowKind: 'shift' });
                      const cleanD = String(s.date || '').slice(0, 10);
                      const isRej = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
                      if (cleanD && !isRej) {
                        allWorkedDatesSet.add(cleanD);
                        branchWorkedDatesSet.add(`${cleanD}__${bKey}`);
                      }
                    });

                    // إرفاق الإجازات المعتمدة بوضوح داخل جدول الفرع المختص (دون ازدواج احتساب على أيام عمل فعلية)
                    const leaveFinancialPolicies = state?.orgSettings?.leaveFinancialPolicies || {};
                    const sortedLeaves = [...empApprovedLeaves].sort((a, b2) => {
                      const aAdmin = Boolean(a.grantedByAdmin || a.adminApproved);
                      const bAdmin = Boolean(b2.grantedByAdmin || b2.adminApproved);
                      if (aAdmin !== bAdmin) return aAdmin ? -1 : 1;
                      return new Date(b2.createdAt || b2.startDate || 0).getTime() - new Date(a.createdAt || a.startDate || 0).getTime();
                    });

                    const seenBranchLeaveDate = new Set();
                    sortedLeaves.forEach((l) => {
                      const lTypeClean = String(l.leaveType || l.type || 'annual').trim().toLowerCase();
                      const isWeeklyRest = lTypeClean === 'weekly_rest';
                      const isUnpaid = !isWeeklyRest && (lTypeClean === 'unpaid' || l.type === 'unpaid_leave' || l.isUnpaid === true || leaveFinancialPolicies[lTypeClean] === 'unpaid');
                      const isSick = !isWeeklyRest && (lTypeClean === 'sick' || l.type === 'sick_leave');
                      const isCasual = !isWeeklyRest && (lTypeClean === 'casual' || l.type === 'casual_leave');
                      const isCompOff = !isWeeklyRest && (lTypeClean === 'comp_off' || l.type === 'leave_comp_off');
                      const isGlobalLeave = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
                      const lBranchKey = isGlobalLeave ? primaryBranchKey : resolveBranchBucketKey(l.branchId);

                      if (Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some(cb => String(cb) === lBranchKey)) {
                        return;
                      }

                      const lStartRaw = l.startDate || l.date;
                      const lEndRaw = l.endDate || l.date || lStartRaw;
                      const lStart = lStartRaw ? String(lStartRaw).trim().slice(0, 10) : '';
                      const lEnd = lEndRaw ? String(lEndRaw).trim().slice(0, 10) : lStart;
                      if (!lStart) return;

                      let cur = new Date(lStart + 'T12:00:00');
                      const endD = new Date((lEnd || lStart) + 'T12:00:00');
                      if (isNaN(cur.getTime()) || isNaN(endD.getTime())) cur = new Date(lStart);

                      while (cur <= endD) {
                        const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
                        if (cycleFilterFn(dateStr)) {
                          const dedupKey = `${dateStr}__${lBranchKey}`;
                          const workedSameBranch = branchWorkedDatesSet.has(dedupKey);
                          const skippedByWork = workedSameBranch || (isGlobalLeave && allWorkedDatesSet.has(dateStr));
                          if (!skippedByWork && !seenBranchLeaveDate.has(dedupKey)) {
                            seenBranchLeaveDate.add(dedupKey);
                            if (!branchMap[lBranchKey]) branchMap[lBranchKey] = [];
                            const bdObj = assignedBranches.find(b2 => String(b2.branchId) === lBranchKey);
                            const bWorkHours = parseFloat(bdObj?.workHoursPerDay || bdObj?.workHours || emp.workHoursPerDay || 8) || 8;
                            const dayHours = isUnpaid ? 0 : bWorkHours;

                            let badge = <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>🌴 إجازة سنوية</span>;
                            let typeLabel = 'إجازة سنوية اعتيادية';
                            if (isWeeklyRest) {
                              badge = <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>🛋️ راحة أسبوعية</span>;
                              typeLabel = 'راحة أسبوعية معتمدة';
                            } else if (isUnpaid) {
                              badge = <span style={{ background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>💸 إجازة بدون أجر</span>;
                              typeLabel = 'إجازة بدون أجر';
                            } else if (isSick) {
                              badge = <span style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fcd34d', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>🤒 إجازة مرضية</span>;
                              typeLabel = 'إجازة مرضية معتمدة';
                            } else if (isCasual) {
                              badge = <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>📋 إجازة عارضة</span>;
                              typeLabel = 'إجازة عارضة معتمدة';
                            } else if (isCompOff) {
                              badge = <span style={{ background: '#f3e8ff', color: '#7c3aed', border: '1px solid #d8b4fe', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '8.5px', display: 'inline-block' }}>🔄 إجازة بدل راحة</span>;
                              typeLabel = 'إجازة بدل راحة معتمدة';
                            }

                            branchMap[lBranchKey].push({
                              id: `leave_${l.id || 'lv'}_${dateStr}_${lBranchKey}`,
                              _rowKind: 'leave',
                              date: dateStr,
                              timeIn: '—',
                              timeOut: '—',
                              breakHours: 0,
                              hours: dayHours,
                              isUnpaid,
                              isGlobalLeave,
                              badge,
                              typeLabel,
                              reason: l.reason || l.details || l.notes || typeLabel
                            });
                          }
                        }
                        cur.setDate(cur.getDate() + 1);
                      }
                    });

                    return Object.entries(branchMap).map(([bId, rawRows]) => {
                      if (!rawRows || rawRows.length === 0) return null;
                      const bRows = [...rawRows].sort((a, b2) => {
                        const dComp = String(a.date || '').localeCompare(String(b2.date || ''));
                        if (dComp !== 0) return dComp;
                        return String(a.timeIn || '').localeCompare(String(b2.timeIn || ''));
                      });
                      const bName = getBranchName(bId);
                      const bSum = findBranchSummaryEntry(summary.perBranch, bId) || {};
                      const bdObj = assignedBranches.find(b2 => isBranchMatch(b2.branchId, { id: bId }));
                      const { salary: bdEffectiveSalary } = resolveEffectiveBranchSalary(bdObj, emp);
                      const bdFallbackRates = calculateRatesAndSalaries({
                        salaryInput: bdEffectiveSalary,
                        workHoursPerDay: parseFloat(bdObj?.workHoursPerDay || bdObj?.workHours) || workHoursPerDay,
                        workDaysPerMonth: parseFloat(bdObj?.workDaysPerMonth || bdObj?.workDays) || workDaysPerMonth,
                        breakHours: parseFloat(bdObj?.breakHours) || 0
                      });
                      const bRate = bSum.rate || bSum.hourlyRate || bdFallbackRates.hourlyRate || hourlyRate;
                      const bDailyRate = bSum.dailyRate || bdFallbackRates.dailyRate || (bRate * (parseFloat(bdObj?.workHoursPerDay) || workHoursPerDay));
                      const bShiftRows = bRows.filter(r => r._rowKind !== 'leave');
                      const bLeaveRows = bRows.filter(r => r._rowKind === 'leave');
                      const bPaidLeaveRows = bLeaveRows.filter(r => !r.isUnpaid);

                      const computedRowsHours = bRows.reduce((acc, row) => {
                        if (row._rowKind === 'leave') return acc + (row.isUnpaid ? 0 : (parseFloat(row.hours) || 0));
                        const isRej = Boolean(row.isRejectedPhoto || row.status === "rejected_photo" || (typeof row.statusLabel === "string" && row.statusLabel.includes("رفض الصورة")));
                        if (isRej) return acc;
                        return acc + getShiftHoursMetrics(row, state).payableHours;
                      }, 0);
                      const bBaseHours = bSum.hours !== undefined ? bSum.hours : Math.round(bRows.reduce((acc, row) => {
                        if (row._rowKind === 'leave') return acc + (row.isUnpaid ? 0 : (parseFloat(row.hours) || 0));
                        const isRej = Boolean(row.isRejectedPhoto || row.status === "rejected_photo" || (typeof row.statusLabel === "string" && row.statusLabel.includes("رفض الصورة")));
                        if (isRej) return acc;
                        return acc + getShiftHoursMetrics(row, state).regularHours;
                      }, 0) * 100) / 100;
                      const bOtHours = bSum.approvedOtHours ?? bSum.approvedOvertimeHours ?? Math.round(bRows.reduce((acc, row) => {
                        if (row._rowKind === 'leave') return acc;
                        const isRej = Boolean(row.isRejectedPhoto || row.status === "rejected_photo" || (typeof row.statusLabel === "string" && row.statusLabel.includes("رفض الصورة")));
                        if (isRej) return acc;
                        const m = getShiftHoursMetrics(row, state);
                        return acc + (m.isOvertimeApproved ? m.overtimeHours : 0);
                      }, 0) * 100) / 100;
                      const bTotalHours = bSum.hours !== undefined ? Math.round((bSum.hours + bOtHours) * 100) / 100 : Math.round(computedRowsHours * 100) / 100;
                      const bTotalBreak = bShiftRows.reduce((acc, s) => acc + (parseFloat(s.breakHours) || 0), 0);
                      const bTotalEarn = (bSum.baseEarnings !== undefined)
                        ? (bSum.baseEarnings + (bSum.otEarnings ?? bSum.overtimeEarnings ?? 0))
                        : Math.round(bRows.reduce((acc, row) => {
                          if (row._rowKind === 'leave') {
                            if (row.isUnpaid) return acc;
                            return acc + (bDailyRate > 0 ? bDailyRate : (row.hours * bRate));
                          }
                          const isRej = Boolean(row.isRejectedPhoto || row.status === "rejected_photo" || (typeof row.statusLabel === "string" && row.statusLabel.includes("رفض الصورة")));
                          if (isRej) return acc;
                          return acc + (getShiftHoursMetrics(row, state).payableHours * bRate);
                        }, 0) * 100) / 100;

                      const bDetail = (emp.branchesDetails || []).find(b => isBranchMatch(b.branchId, { id: bId })) || (emp.archivedBranchesDetails || []).find(b => isBranchMatch(b.branchId, { id: bId }));
                      const isTerminatedBranch = isBranchTerminatedInCycle(bDetail);

                      return (
                        <div key={bId} style={{ marginBottom: "12px" }}>
                          <div style={{ background: "#f1f5f9", padding: "4px 8px", borderRadius: "4px", fontWeight: "bold", fontSize: "11px", marginBottom: "4px", color: "#334155", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
                            <span>
                              📍 {bName} ({bShiftRows.length} وردية{bLeaveRows.length > 0 ? ` + ${bLeaveRows.length} إجازة` : ''})
                              {isTerminatedBranch && (
                                <span style={{ marginRight: "8px", fontSize: "9px", background: "#fef3c7", color: "#92400e", border: "1px solid #f59e0b", padding: "1px 6px", borderRadius: "4px" }}>
                                  ⚠️ منتهي بتاريخ {bDetail?.terminationDate || ''} (مستحقات معتمدة لدورة هذا الشهر)
                                </span>
                              )}
                            </span>
                            <span>سعر الساعة: {fmt(bRate)} ج.م</span>
                          </div>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "9.5px", textAlign: "center", marginBottom: "4px" }}>
                            <thead>
                              <tr style={{ background: "#f8fafc", color: "#475569" }}>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1", width: "25px" }}>#</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>اليوم والتاريخ / البيان</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الدخول</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الخروج</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>البريك</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الصافي / نوع الإجازة</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>المستحق</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(() => {
                                const seenFixedDatesInBranch = new Set();
                                return bRows.map((s, sIdx) => {
                                if (s._rowKind === 'leave') {
                                  const lvEarnings = s.isUnpaid ? 0 : (bDailyRate > 0 ? bDailyRate : Math.round(s.hours * bRate * 100) / 100);
                                  return (
                                    <tr key={s.id || sIdx} style={{ background: s.isUnpaid ? "#f8fafc" : "#f0fdf4" }}>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1" }}>{sIdx + 1}</td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold" }}>
                                        <div>{arabicWeekday(s.date)} {s.date}</div>
                                        {s.reason && (
                                          <div style={{ fontSize: "8.5px", color: s.isUnpaid ? "#64748b" : "#166534", fontWeight: "normal", marginTop: "1px" }}>
                                            السبب: {s.reason}
                                          </div>
                                        )}
                                      </td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", color: "#64748b" }}>—</td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", color: "#64748b" }}>—</td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", color: "#64748b" }}>—</td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold" }}>
                                        {s.badge}
                                        {!s.isUnpaid && (
                                          <div style={{ fontSize: "8.5px", color: "#15803d", marginTop: "2px" }}>
                                            {fmt(s.hours)} س معتمدة
                                          </div>
                                        )}
                                      </td>
                                      <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold", color: s.isUnpaid ? "#64748b" : "#15803d" }}>
                                        {s.isUnpaid ? "0.00 ج.م (بدون أجر)" : `+${fmt(lvEarnings)} ج.م (مدفوعة)`}
                                      </td>
                                    </tr>
                                  );
                                }

                                const isRej = Boolean(s.isRejectedPhoto || s.status === "rejected_photo" || (typeof s.statusLabel === "string" && s.statusLabel.includes("رفض الصورة")));
                                const hasPerm = isApprovedPermissionForDate(emp.id, s.date, state);
                                const shiftMetrics = getShiftHoursMetrics(s, state);
                                const cleanShiftDate = String(s.date || '').slice(0, 10);
                                const isFirstFixedShiftOnDate = !isRej && cleanShiftDate ? !seenFixedDatesInBranch.has(cleanShiftDate) : false;
                                if (isFirstFixedShiftOnDate) seenFixedDatesInBranch.add(cleanShiftDate);

                                const fixedRowMeta = resolveMultiBranchFixedShiftDisplay({
                                  shift: s,
                                  branchSummary: bSum,
                                  fallbackDailyBreakdown: fixedDisplay.dailyRowByDate,
                                  isFirstShiftOnDate: isFirstFixedShiftOnDate,
                                  isRejectedPhoto: isRej,
                                  isOtApproved: shiftMetrics.isOvertimeApproved,
                                  otHours: shiftMetrics.overtimeHours,
                                  otStatus: shiftMetrics.overtimeStatus,
                                  branchHourlyRate: bRate,
                                  branchDailyRate: bDailyRate
                                });

                                const isOtApproved = fixedRowMeta.isFixedBranch ? fixedRowMeta.isOtApproved : shiftMetrics.isOvertimeApproved;
                                const otHours = fixedRowMeta.isFixedBranch ? fixedRowMeta.otHours : shiftMetrics.overtimeHours;
                                const otStatus = fixedRowMeta.isFixedBranch ? fixedRowMeta.otStatus : shiftMetrics.overtimeStatus;
                                const effHours = isRej ? 0 : shiftMetrics.regularHours;
                                const totalShiftHours = isRej ? 0 : (fixedRowMeta.isFixedBranch ? (isOtApproved ? Math.round((effHours + otHours) * 100) / 100 : effHours) : shiftMetrics.payableHours);
                                const rejOtHours = parseFloat(s.rejectedOvertimeHours || 0) || 0;
                                const rowEarningsAmt = fixedRowMeta.isFixedBranch ? fixedRowMeta.shiftEarnings : (totalShiftHours * bRate);

                                const isRestDayWork = Boolean(s.isRestDayWork || (s.date && restWorkDatesSet.has(String(s.date).slice(0, 10))));
                                const isNoShiftDayWork = Boolean(shiftMetrics.isNoShiftDayWork || s.isNoShiftDayWork || (s.date && noShiftWorkDatesSet.has(String(s.date).slice(0, 10))));
                                const rowBgColor = (isRej || fixedRowMeta.hoursDeficitStatus === "rejected")
                                  ? "#fef2f2"
                                  : (fixedRowMeta.hoursDeficitStatus === "pending" || isNoShiftDayWork)
                                    ? "#fffbeb"
                                    : hasPerm
                                      ? "#fefce8"
                                      : isRestDayWork
                                        ? "#f0f9ff"
                                        : (sIdx % 2 === 0 ? "#fff" : "#f8fafc");

                                return (
                                  <tr key={s.id || sIdx} style={{ background: rowBgColor }}>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1" }}>{sIdx + 1}</td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold" }}>
                                      {arabicWeekday(s.date)} {s.date}
                                      {hasPerm && <span style={{ display: "block", color: "#b45309", fontSize: "9px" }}>⏰ إذن معتمد</span>}
                                      {isRestDayWork && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#e0f2fe", color: "#0369a1", border: "1px solid #bae6fd", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          🛋️ عمل في يوم راحة أسبوعية
                                        </span>
                                      )}
                                      {isNoShiftDayWork && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fef3c7", color: "#b45309", border: "1px solid #fcd34d", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ⚠️ حضور في يوم بدون وردية
                                        </span>
                                      )}
                                      {isRej && (
                                        <span style={{ display: "block", color: "#dc2626", fontSize: "9px", fontWeight: "bold" }}>
                                          ❌ تم رفض بصمة هذا اليوم بسبب رفض الصورة
                                        </span>
                                      )}
                                      {fixedRowMeta.hoursDeficitStatus === "rejected" && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fef2f2", color: "#dc2626", border: "1px solid #fca5a5", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ⚠️ {FIXED_HOURS_DEFICIT_REJECTION_TEXT}
                                        </span>
                                      )}
                                      {fixedRowMeta.hoursDeficitStatus === "pending" && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fffbeb", color: "#b45309", border: "1px solid #fde68a", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ⏳ {fixedRowMeta.hoursDeficitReason || "بانتظار موافقة الإدارة العليا على ساعات اليوم"}
                                        </span>
                                      )}
                                      {fixedRowMeta.hoursDeficitStatus === "approved" && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#f0fdf4", color: "#15803d", border: "1px solid #86efac", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ✅ حضور معتمد (تجاوز نقص الساعات)
                                        </span>
                                      )}
                                      {(fixedRowMeta.strictTimeDeduction > 0 || fixedRowMeta.tieredLateDeduction > 0) && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fff7ed", color: "#9a3412", border: "1px solid #fed7aa", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8px" }}>
                                          {fixedRowMeta.strictLateMinutes > 0 ? `تأخير ${fixedRowMeta.strictLateMinutes} د ` : ''}
                                          {fixedRowMeta.strictEarlyMinutes > 0 ? `خروج مبكر ${fixedRowMeta.strictEarlyMinutes} د ` : ''}
                                          {fixedRowMeta.strictTimeDeduction > 0 ? `(-${fmt(fixedRowMeta.strictTimeDeduction)} ج.م)` : ''}
                                          {fixedRowMeta.tieredLateDeduction > 0 ? ` + لائحة (-${fmt(fixedRowMeta.tieredLateDeduction)} ج.م)` : ''}
                                        </span>
                                      )}
                                      {isOtApproved && otHours > 0 && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#f0fdf4", color: "#16a34a", border: "1px solid #86efac", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ✅ إضافي معتمد (+{otHours.toFixed(2)} س)
                                        </span>
                                      )}
                                      {otStatus === "rejected" && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fef2f2", color: "#dc2626", border: "1px solid #fca5a5", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ❌ إضافي مرفوض {rejOtHours > 0 ? `(${rejOtHours.toFixed(2)} س)` : ""}
                                        </span>
                                      )}
                                      {otStatus === "pending" && otHours > 0 && (
                                        <span style={{ display: "block", marginTop: "2px", background: "#fffbeb", color: "#b45309", border: "1px solid #fde68a", padding: "1px 5px", borderRadius: "4px", fontWeight: "bold", fontSize: "8.5px" }}>
                                          ⏳ إضافي قيد الاعتماد (+{otHours.toFixed(2)} س)
                                        </span>
                                      )}
                                    </td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", color: isRej ? "#94a3b8" : "#16a34a", textDecoration: isRej ? "line-through" : "none" }}>{s.timeIn || "—"}</td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", color: isRej ? "#94a3b8" : "#dc2626", textDecoration: isRej ? "line-through" : "none" }}>{s.timeOut || "—"}</td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1" }}>{fmt(s.breakHours)} س</td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold", color: isRej ? "#dc2626" : "inherit" }}>
                                      {isRej ? "0 س (غير محتسبة)" : (
                                        <>
                                          {isOtApproved && otHours > 0 ? `${fmt(effHours + otHours)} س` : `${fmt(effHours)} س`}
                                          {isOtApproved && otHours > 0 && (
                                            <div style={{ fontSize: "9px", color: "#16a34a" }}>
                                              (أساسي: {fmt(effHours)} + إضافي: {fmt(otHours)})
                                            </div>
                                          )}
                                        </>
                                      )}
                                    </td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold", color: isRej ? "#dc2626" : "#0f766e" }}>
                                      {isRej ? "0.00 ج.م" : (
                                        <>
                                          <div>{fmt(rowEarningsAmt)} ج.م</div>
                                          {fixedRowMeta.hoursDeficitDeduction > 0 && (
                                            <div style={{ fontSize: "8.5px", color: "#dc2626" }}>-{fmt(fixedRowMeta.hoursDeficitDeduction)} ج.م (نقص ساعات)</div>
                                          )}
                                          {fixedRowMeta.strictTimeDeduction > 0 && (
                                            <div style={{ fontSize: "8.5px", color: "#b45309" }}>-{fmt(fixedRowMeta.strictTimeDeduction)} ج.م (التزام صارم)</div>
                                          )}
                                        </>
                                      )}
                                    </td>
                                  </tr>
                                );
                              });
                              })()}
                            </tbody>
                            <tfoot>
                              <tr style={{ background: "#e2e8f0", fontWeight: "bold", fontSize: "10.5px" }}>
                                <td colSpan={4} style={{ padding: "4px 8px", border: "1px solid #cbd5e1", textAlign: "right", color: "#0f766e" }}>
                                  إجمالي فرع ({bName}):
                                  {bPaidLeaveRows.length > 0 && (
                                    <span style={{ fontSize: "9px", color: "#15803d", fontWeight: "normal", marginRight: "6px" }}>
                                      (يشمل {bPaidLeaveRows.length} يوم إجازة مدفوعة)
                                    </span>
                                  )}
                                </td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1" }}>{fmt(bTotalBreak)} س</td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1", color: "#0f766e" }}>
                                  <div>{fmt(bTotalHours)} س</div>
                                  {bOtHours > 0 && (
                                    <div style={{ fontSize: "8.5px", color: "#15803d", fontWeight: "normal" }}>
                                      ({fmt(bBaseHours)} أساسي + {fmt(bOtHours)} إضافي)
                                    </div>
                                  )}
                                  {(bSum.paidLeaveHours || 0) > 0 && (
                                    <div style={{ fontSize: "8.5px", color: "#15803d", fontWeight: "normal" }}>
                                      ({fmt(bSum.actualWorkedHours ?? Math.max(0, bBaseHours - bSum.paidLeaveHours))} عمل + {fmt(bSum.paidLeaveHours)} إجازة)
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1", color: "#0f766e" }}>{fmt(bTotalEarn)} ج.م</td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      );
                    });
                  })()}


                  {/* Dedicated Multi-Branch Weekly Rest Days Section (Prevents Per-Branch Duplication) */}
                  {restTimelineRows.length > 0 && (
                    <div style={{ marginBottom: '10px', border: '1.5px solid #0284c7', borderRadius: '8px', overflow: 'hidden', background: '#ffffff' }}>
                      <div style={{ background: '#e0f2fe', padding: '5px 10px', borderBottom: '1.5px solid #0284c7', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                        <span style={{ fontWeight: 800, color: '#0369a1', fontSize: '11.5px' }}>
                          🛋️ سجل أيام الراحة الأسبوعية والراحات المتبدلة المعتمدة بالدورة — كافة الفروع ({restTimelineRows.length} يوم)
                        </span>
                        <span style={{ fontSize: '9.5px', color: '#0369a1', fontWeight: 'bold', background: '#ffffff', border: '1px solid #bae6fd', padding: '1px 8px', borderRadius: '4px' }}>
                          مدفوعة ضمن الراتب الأساسي
                        </span>
                      </div>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9.5px', textAlign: 'center' }}>
                        <thead>
                          <tr style={{ background: '#f0f9ff', color: '#0369a1', fontWeight: 800 }}>
                            <th style={{ padding: '3px', border: '1px solid #bae6fd', width: '5%' }}>#</th>
                            <th style={{ padding: '3px', border: '1px solid #bae6fd', width: '25%' }}>اليوم والتاريخ</th>
                            <th style={{ padding: '3px', border: '1px solid #bae6fd', width: '24%' }}>التصنيف / النوع</th>
                            <th style={{ padding: '3px', border: '1px solid #bae6fd', width: '21%' }}>الأثر المالي</th>
                            <th style={{ padding: '3px', border: '1px solid #bae6fd', width: '25%' }}>البيان والملاحظات</th>
                          </tr>
                        </thead>
                        <tbody>
                          {restTimelineRows.map((r, rIdx) => (
                            <tr key={r.id || rIdx} style={{ background: rIdx % 2 === 0 ? '#f8fcff' : '#ffffff' }}>
                              <td style={{ padding: '3px', border: '1px solid #bae6fd' }}>{rIdx + 1}</td>
                              <td style={{ padding: '3px', border: '1px solid #bae6fd', fontWeight: 'bold', color: '#0369a1' }}>
                                {r.dayName} {r.date}
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #bae6fd' }}>
                                {r.isSwapped ? (
                                  <span style={{ background: '#fef3c7', color: '#b45309', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
                                    🔄 راحة متبدلة مع {r.swappedWithName || 'الزميل'}
                                  </span>
                                ) : (
                                  <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
                                    🛋️ راحة أسبوعية
                                  </span>
                                )}
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #bae6fd', fontWeight: 'bold', color: r.effectColor || '#0284c7' }}>
                                {r.effectLabel || 'مدفوعة (ضمن الراتب الأساسي)'}
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #bae6fd', color: '#475569', textAlign: 'right', paddingRight: '6px' }}>
                                {r.reason || 'يوم راحة أسبوعية مجدولة بالجدول الشهري'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Dedicated Multi-Branch "No Shift" Days Section */}
                  {noShiftTimelineRows.length > 0 && (
                    <div style={{ marginBottom: '10px', border: '1.5px solid #64748b', borderRadius: '8px', overflow: 'hidden', background: '#ffffff' }}>
                      <div style={{ background: '#f1f5f9', padding: '5px 10px', borderBottom: '1.5px solid #64748b', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                        <span style={{ fontWeight: 800, color: '#334155', fontSize: '11.5px' }}>
                          ⏸️ سجل أيام «ليس له وردية» المعتمدة بالدورة — كافة الفروع ({noShiftTimelineRows.length} يوم)
                        </span>
                        <span style={{ fontSize: '9.5px', color: '#475569', fontWeight: 'bold', background: '#ffffff', border: '1px solid #cbd5e1', padding: '1px 8px', borderRadius: '4px' }}>
                          لا ساعات مدفوعة ولا غياب (0 س / 0.00 ج.م)
                        </span>
                      </div>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9.5px', textAlign: 'center' }}>
                        <thead>
                          <tr style={{ background: '#f8fafc', color: '#334155', fontWeight: 800 }}>
                            <th style={{ padding: '3px', border: '1px solid #cbd5e1', width: '5%' }}>#</th>
                            <th style={{ padding: '3px', border: '1px solid #cbd5e1', width: '25%' }}>اليوم والتاريخ</th>
                            <th style={{ padding: '3px', border: '1px solid #cbd5e1', width: '24%' }}>التصنيف / النوع</th>
                            <th style={{ padding: '3px', border: '1px solid #cbd5e1', width: '21%' }}>الأثر المالي</th>
                            <th style={{ padding: '3px', border: '1px solid #cbd5e1', width: '25%' }}>البيان والملاحظات</th>
                          </tr>
                        </thead>
                        <tbody>
                          {noShiftTimelineRows.map((nr, nrIdx) => (
                            <tr key={nr.id || nrIdx} style={{ background: nrIdx % 2 === 0 ? '#f8fafc' : '#ffffff' }}>
                              <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>{nrIdx + 1}</td>
                              <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#334155' }}>
                                {nr.dayName} {nr.date}
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>
                                <span style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', padding: '1px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
                                  ⏸️ ليس له وردية
                                </span>
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#475569' }}>
                                {nr.effectLabel || '0 س / 0.00 ج.م (لا غياب)'}
                              </td>
                              <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#475569', textAlign: 'right', paddingRight: '6px' }}>
                                {nr.reason || 'يوم مسجل بالجدول الشهري كـ (ليس له وردية)'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Multi-Branch Grand Summary Strip */}
                  <div style={{ background: '#0f766e', color: '#ffffff', padding: '6px 14px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 'bold', fontSize: '11px', flexWrap: 'wrap', gap: '6px' }}>
                    <span>
                      📊 إجمالي البصمات والإجازات والراحات بكافة الفروع ({empShifts.length} وردية{(summary.paidLeaveDaysCount || 0) > 0 ? ` + ${summary.paidLeaveDaysCount} إجازة مدفوعة` : ''}{restTimelineRows.length > 0 ? ` + ${restTimelineRows.length} راحة أسبوعية` : ''}{noShiftTimelineRows.length > 0 ? ` + ${noShiftTimelineRows.length} بدون وردية` : ''}):
                    </span>
                    <span>
                      إجمالي الساعات: {fmt(summary.totalHours || (totalHours + (summary.approvedOvertimeHours || 0)))} س
                      {summary.approvedOvertimeHours > 0 && ` (${fmt(totalHours)} أساسي + ${fmt(summary.approvedOvertimeHours)} إضافي)`}
                      {' '}| إجمالي المستحق: {fmt(baseEarnings + (summary.overtimeEarnings || 0))} ج.م
                      {summary.approvedOvertimeHours > 0 && ` (${fmt(baseEarnings)} أساسي + ${fmt(summary.overtimeEarnings)} إضافي)`}
                    </span>
                  </div>
                </div>
              ) : (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', borderRight: '3px solid #0f766e', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      📋 أولاً: تفاصيل سجل الحضور والورديات والإجازات والراحات ({unifiedTableRows.length} يوم/وردية)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#64748b' }}>
                      إجمالي الساعات الفعلية: <strong>{fmt(totalHours)} س</strong> · البريك: <strong>{fmt(totalBreakHours)} س</strong>
                    </span>
                  </div>

                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#f1f5f9', color: '#334155' }}>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '5%' }}>#</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '22%' }}>اليوم والتاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '12%' }}>وقت الدخول</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '12%' }}>وقت الخروج</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '10%' }}>البريك</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '18%' }}>ساعات العمل / نوع اليوم</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '21%' }}>الأجر المستحق / الأثر المالي</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unifiedTableRows.length === 0 ? (
                        <tr>
                          <td colSpan={7} style={{ padding: '10px', border: '1px solid #cbd5e1', color: '#94a3b8' }}>
                            لا توجد سجلات حضور أو ورديات مسجلة للموظف عن هذا الشهر
                          </td>
                        </tr>
                      ) : (
                        unifiedTableRows.map((item, idx) => {
                          if (item.type === 'shift') {
                            const isRej = item.isRejectedPhoto;
                            return (
                              <tr key={item.id || idx} style={{ background: isRej ? '#fef2f2' : (item.hasPerm ? '#fefce8' : (idx % 2 === 0 ? '#fff' : '#f8fafc')) }}>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold' }}>
                                  {item.dayName} {item.date}
                                  {item.hasPerm && <span style={{ display: 'block', color: '#b45309', fontSize: '9px' }}>⏰ إذن معتمد</span>}
                                  {item.badge && <span style={{ display: 'block', marginTop: '2px' }}>{item.badge}</span>}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: isRej ? '#94a3b8' : '#16a34a', textDecoration: isRej ? 'line-through' : 'none' }}>{item.timeIn}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: isRej ? '#94a3b8' : '#dc2626', textDecoration: isRej ? 'line-through' : 'none' }}>{item.timeOut}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>{fmt(item.breakHours)} س</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: isRej ? '#dc2626' : 'inherit' }}>
                                  {isRej ? '0 س (غير محتسبة)' : (
                                    <>
                                      {item.isOtApproved ? `${fmt(item.totalShiftHours)} س` : `${fmt(item.effHours)} س`}
                                      {item.isOtApproved && (
                                        <div style={{ fontSize: '9px', color: '#16a34a' }}>
                                          (أساسي: {fmt(item.effHours)} + إضافي: {fmt(item.otHours)})
                                        </div>
                                      )}
                                    </>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: isRej ? '#dc2626' : '#0f766e' }}>
                                  {isRej ? '0.00 ج.م' : (
                                    <>
                                      <div>{fmt(item.earnings)} ج.م</div>
                                      {item.hoursDeficitDeduction > 0 && (
                                        <div style={{ fontSize: '8.5px', color: '#dc2626' }}>-{fmt(item.hoursDeficitDeduction)} ج.م (نقص ساعات)</div>
                                      )}
                                      {item.strictTimeDeduction > 0 && (
                                        <div style={{ fontSize: '8.5px', color: '#b45309' }}>-{fmt(item.strictTimeDeduction)} ج.م (التزام صارم)</div>
                                      )}
                                    </>
                                  )}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'full_salary_day' || item.type === 'out_of_contract') {
                            return (
                              <tr key={item.id || idx} style={{ background: item.type === 'full_salary_day' ? '#f0fdf4' : '#f8fafc' }}>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#475569' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.type === 'full_salary_day' ? '#15803d' : '#64748b' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#475569', marginTop: '1px' }}>{item.reason}</div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.effectColor || '#15803d' }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'no_shift') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#f8fafc' }}>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#475569' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#334155' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#475569', marginTop: '1px' }}>
                                      {item.reason}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.effectColor || '#475569' }}>
                                  {item.effectLabel || '0 س / 0.00 ج.م (لا غياب)'}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'rest') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#f0f9ff' }}>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd', fontWeight: 'bold', color: '#0369a1' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#0369a1', marginTop: '1px' }}>
                                      {item.reason}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #bae6fd', fontWeight: 'bold', color: item.effectColor }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'pre_hire') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#f8fafc' }}>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: '#64748b' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0' }}>{item.badge || item.statusLabel}</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: item.effectColor || '#64748b' }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'absence') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#fee2e2' }}>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#dc2626' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#991b1b', marginTop: '1px' }}>
                                      {item.reason}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#dc2626' }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'other_branch') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#fffbeb' }}>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#92400e' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', fontWeight: 'bold', color: '#92400e' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#92400e', marginTop: '1px' }}>
                                      {item.reason}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #fde68a', fontWeight: 'bold', color: item.effectColor || '#b45309' }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else if (item.type === 'pending') {
                            return (
                              <tr key={item.id || idx} style={{ background: '#f8fafc' }}>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: '#64748b' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0' }}>{item.badge || item.statusLabel}</td>
                                <td style={{ padding: '3px', border: '1px solid #e2e8f0', color: '#94a3b8' }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          } else {
                            // leave
                            return (
                              <tr key={item.id || idx} style={{ background: item.isUnpaid ? '#f8fafc' : (item.earnings < 0 ? '#fef2f2' : '#f0fdf4') }}>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>{idx + 1}</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold' }}>
                                  {item.dayName} {item.date}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', color: '#64748b' }}>—</td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>
                                  {item.badge || item.statusLabel}
                                  {item.reason && (
                                    <div style={{ fontSize: '8.5px', color: '#64748b', marginTop: '1px' }}>
                                      السبب: {item.reason}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.effectColor }}>
                                  {item.effectLabel}
                                </td>
                              </tr>
                            );
                          }
                        })
                      )}
                    </tbody>
                    {unifiedTableRows.length > 0 && (
                      <tfoot>
                        <tr style={{ background: '#e2e8f0', fontWeight: 'bold', fontSize: '11px' }}>
                          <td colSpan={4} style={{ padding: '4px 8px', border: '1px solid #cbd5e1', textAlign: 'right' }}>الإجمالي:</td>
                          <td style={{ padding: '4px', border: '1px solid #cbd5e1' }}>{fmt(totalBreakHours)} س</td>
                          <td style={{ padding: '4px', border: '1px solid #cbd5e1', color: '#0f766e' }}>
                            {summary.approvedOvertimeHours > 0 ? (
                              <>
                                <div>{fmt(summary.totalHours || (totalHours + summary.approvedOvertimeHours))} س</div>
                                <div style={{ fontSize: '9px', color: '#16a34a', fontWeight: 'normal' }}>
                                  ({fmt(totalHours)} س أساسي + {fmt(summary.approvedOvertimeHours)} س إضافي)
                                </div>
                              </>
                            ) : (
                              `${fmt(totalHours)} س`
                            )}
                          </td>
                          <td style={{ padding: '4px', border: '1px solid #cbd5e1', color: '#0f766e' }}>
                            {summary.approvedOvertimeHours > 0 ? (
                              <>
                                <div>{fmt(baseEarnings + (summary.overtimeEarnings || 0))} ج.م</div>
                                <div style={{ fontSize: '9px', color: '#16a34a', fontWeight: 'normal' }}>
                                  ({fmt(baseEarnings)} أساسي + {fmt(summary.overtimeEarnings)} إضافي)
                                </div>
                              </>
                            ) : (
                              `${fmt(baseEarnings)} ج.م`
                            )}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              )}

              {/* 🔄 بيان مستحقات وبدلات فترة الانتداب الرسمية */}
              {(() => {
                const secRows = (unifiedTableRows || []).filter(r => r.type === 'shift' && r.isSecondment && !r.isRejectedPhoto);
                const totalSecH = Math.round(secRows.reduce((sum, r) => sum + (parseFloat(r.totalHours || r.totalShiftHours) || 0), 0) * 100) / 100;
                const totalSecEarn = Math.round(secRows.reduce((sum, r) => sum + (parseFloat(r.earnings) || 0), 0) * 100) / 100;
                const targetBName = secRows[0]?.targetBranchName || secRows[0]?.branchName || 'فرع الانتداب';
                const secRate = secRows[0]?.secondmentHourlyRate || secRows[0]?.shiftRate || secRows[0]?.hourlyRate || 0;
                const secAllowanceAmt = summary.totalSecondmentAllowance || 0;

                if (totalSecH <= 0 && secAllowanceAmt <= 0) return null;

                return (
                  <div style={{ marginBottom: '12px', border: '1.5px solid #2563eb', borderRadius: '8px', overflow: 'hidden', background: '#fff' }}>
                    <div style={{ background: '#eff6ff', padding: '6px 12px', borderBottom: '1.5px solid #2563eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 800, color: '#1d4ed8', fontSize: '12px' }}>
                        🔄 بيان مستحقات وبدلات فترة الانتداب الرسمية: <strong>{targetBName}</strong>
                      </span>
                      <span style={{ fontSize: '10.5px', color: '#1e40af', fontWeight: 'bold', background: '#dbeafe', padding: '2px 8px', borderRadius: '4px' }}>
                        معيار أجور الصيدليات المعتمد (/26)
                      </span>
                    </div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', textAlign: 'center' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#334155', fontWeight: 800 }}>
                          <th style={{ padding: '4px', width: '40%' }}>البند المحاسبي المعتمد</th>
                          <th style={{ padding: '4px', width: '22%' }}>ساعات العمل / التفاصيل</th>
                          <th style={{ padding: '4px', width: '18%' }}>سعر الساعة المعتمد</th>
                          <th style={{ padding: '4px', width: '20%' }}>إجمالي الاستحقاق</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td style={{ padding: '4px 8px', border: '1px solid #e2e8f0', fontWeight: 'bold', textAlign: 'right' }}>
                            مستحقات فترة الانتداب بفرع ({targetBName})
                          </td>
                          <td style={{ padding: '4px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: '#1d4ed8' }}>
                            {fmt(totalSecH)} ساعة ({secRows.length} وردية)
                          </td>
                          <td style={{ padding: '4px', border: '1px solid #e2e8f0', fontWeight: 'bold' }}>
                            {fmt(secRate)} ج.م/س
                          </td>
                          <td style={{ padding: '4px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: '#15803d' }}>
                            {fmt(totalSecEarn)} ج.م
                          </td>
                        </tr>
                        {secAllowanceAmt > 0 && (
                          <tr style={{ background: '#f0fdf4' }}>
                            <td style={{ padding: '4px 8px', border: '1px solid #e2e8f0', fontWeight: 'bold', textAlign: 'right' }}>
                              بدل انتداب إضافي مقرر (تكليف تشغيلي)
                            </td>
                            <td style={{ padding: '4px', border: '1px solid #e2e8f0', color: '#64748b' }}>
                              مقرر الدورة
                            </td>
                            <td style={{ padding: '4px', border: '1px solid #e2e8f0', color: '#64748b' }}>
                              مبلغ مقطوع
                            </td>
                            <td style={{ padding: '4px', border: '1px solid #e2e8f0', fontWeight: 'bold', color: '#047857' }}>
                              +{fmt(secAllowanceAmt)} ج.م
                            </td>
                          </tr>
                        )}
                      </tbody>
                      <tfoot>
                        <tr style={{ background: '#f1f5f9', fontWeight: 800 }}>
                          <td colspan={3} style={{ padding: '4px 8px', textAlign: 'right', color: '#1e40af' }}>
                            إجمالي مستحقات وبدلات فترة الانتداب:
                          </td>
                          <td style={{ padding: '4px', color: '#1d4ed8', fontSize: '11.5px' }}>
                            {fmt(totalSecEarn + secAllowanceAmt)} ج.م
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                );
              })()}

              {/* Fixed Salary Logic 2 Deficit Days & Logic 3 Strict Attendance Tables */}
              {fixedDisplay.logic2DeficitRows.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', borderRight: '3px solid #dc2626', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      ⏳ أيام نقص الساعات المعتمدة (المنطق 2 — {fixedDisplay.logic2DeficitRows.length} يوم)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#991b1b', fontWeight: 'bold' }}>
                      إجمالي الخصم: -{fmt(summary.fixedHoursDeficitDeduction || 0)} ج.م
                    </span>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#fee2e2', color: '#991b1b', fontWeight: 800 }}>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>اليوم والتاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>الحد الأدنى</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>الصافي الفعلي</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>الحالة والسبب</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>الخصم</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fixedDisplay.logic2DeficitRows.map((dRow) => (
                        <tr key={dRow.id} style={{ background: dRow.hoursDeficitStatus === 'rejected' ? '#fff5f5' : '#fffbeb' }}>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold' }}>{dRow.dayName} {dRow.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{dRow.requiredHours} س</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold' }}>{dRow.actualWorkedHours} س</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: dRow.hoursDeficitStatus === 'rejected' ? '#dc2626' : '#d97706' }}>
                            {dRow.hoursDeficitStatus === 'rejected' ? FIXED_HOURS_DEFICIT_REJECTION_TEXT : dRow.reason}
                          </td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#dc2626' }}>-{fmt(dRow.deductionAmount)} ج.م</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {fixedDisplay.logic3StrictRows.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#92400e', borderRight: '3px solid #d97706', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      ⏱️ تفاصيل الالتزام الصارم بدقائق التأخير والخروج المبكر (المنطق 3)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#92400e', fontWeight: 'bold' }}>
                      خصم الدقائق: -{fmt(summary.fixedStrictTimeDeduction || 0)} ج.م{summary.tieredLateDeduction > 0 ? ` + لائحة: -${fmt(summary.tieredLateDeduction)} ج.م` : ''}
                    </span>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#fefce8', color: '#854d0e', fontWeight: 800 }}>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>التاريخ</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>بداية الشيفت</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>بصمة الدخول</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>دقائق التأخير وخصمها</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>نهاية الشيفت</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>بصمة الخروج</th>
                        <th style={{ padding: '3px', border: '1px solid #fde047' }}>دقائق الخروج المبكر وخصمها</th>
                        {fixedDisplay.enableLatePenaltyPolicy && <th style={{ padding: '3px', border: '1px solid #fde047' }}>لائحة التأخير</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {fixedDisplay.logic3StrictRows.map((sRow) => (
                        <tr key={sRow.id}>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', fontWeight: 'bold' }}>{sRow.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#2563eb' }}>{sRow.scheduledStart}</td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', fontWeight: 'bold' }}>{sRow.timeIn}</td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', color: sRow.strictLateMinutes > 0 ? '#dc2626' : '#64748b', fontWeight: 'bold' }}>
                            {sRow.strictLateMinutes > 0 ? `${sRow.strictLateMinutes} د (-${fmt(sRow.lateDeductionAmount)} ج.م)` : '—'}
                          </td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', color: '#2563eb' }}>{sRow.scheduledEnd}</td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', fontWeight: 'bold' }}>{sRow.timeOut}</td>
                          <td style={{ padding: '3px', border: '1px solid #fde68a', color: sRow.strictEarlyMinutes > 0 ? '#dc2626' : '#64748b', fontWeight: 'bold' }}>
                            {sRow.strictEarlyMinutes > 0 ? `${sRow.strictEarlyMinutes} د (-${fmt(sRow.earlyDeductionAmount)} ج.م)` : '—'}
                          </td>
                          {fixedDisplay.enableLatePenaltyPolicy && (
                            <td style={{ padding: '3px', border: '1px solid #fde68a', color: sRow.tieredLateDeduction > 0 ? '#c2410c' : '#64748b', fontWeight: 'bold' }}>
                              {sRow.tieredLateDeduction > 0 ? `-${fmt(sRow.tieredLateDeduction)} ج.م` : '—'}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Late Penalties Table (If exists) */}
              {latePenaltyItems.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#c2410c', borderRight: '3px solid #ea580c', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      ⏱️ ثانياً: وقائع وجزاءات التأخير اللائحي ({latePenaltyItems.length} واقعة)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#c2410c', fontWeight: 'bold' }}>
                      إجمالي الخصم اللائحي: -{fmt(tieredLateDisplay.amount)} ج.م ({tieredLateDisplay.minutes} دقيقة)
                    </span>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#ffedd5', color: '#9a3412', fontWeight: 800 }}>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>التاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>الشيفت</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>الحضور</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>التأخير</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>الفئة</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>الجزاء اللائحي</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>دقائق الخصم</th>
                        <th style={{ padding: '4px', border: '1px solid #fed7aa' }}>مبلغ الخصم</th>
                      </tr>
                    </thead>
                    <tbody>
                      {latePenaltyItems.map((inc) => (
                        <tr key={inc.id}>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', fontWeight: 'bold' }}>{inc.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', color: '#2563eb' }}>{inc.scheduledStartTime}</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', fontWeight: 'bold' }}>{inc.actualPunchInTime}</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', color: '#ea580c', fontWeight: 'bold' }}>{inc.lateMinutes} د</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa' }}>{inc.tierName} (#{inc.occurrenceNumber})</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', color: inc.deductionMinutes > 0 ? '#dc2626' : '#16a34a', fontWeight: 'bold' }}>{inc.actionLabel}</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa' }}>{inc.deductionMinutes > 0 ? `${inc.deductionMinutes} د` : '—'}</td>
                          <td style={{ padding: '3px', border: '1px solid #fed7aa', fontWeight: 'bold', color: '#dc2626' }}>-{fmt(inc.amount)} ج.م</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Loans and Credit Meds Table (If exists or deferred) */}
              {(empLoans.length > 0 || deferredLoans.length > 0) && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', borderRight: '3px solid #dc2626', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      💳 ثالثاً: السلف ومشتريات الأدوية والأقساط ({empLoans.length} مخصوم{deferredLoans.length > 0 ? ` + ${deferredLoans.length} مؤجل` : ''})
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#991b1b', fontWeight: 'bold' }}>
                      إجمالي المخصوم بالشهر: -{fmt(summary.loansDeduction || 0)} ج.م
                    </span>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#fee2e2', color: '#991b1b', fontWeight: 800 }}>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>البيان</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>التاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>أصل المبلغ</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>المسدد سابقاً</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>المخصوم بهذا الشهر</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5' }}>المتبقي بعد الخصم</th>
                      </tr>
                    </thead>
                    <tbody>
                      {empLoans.map((l) => (
                        <tr key={l.id}>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold' }}>{l.typeLabel}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{l.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{fmt(l.totalAmount)} ج.م</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', color: '#16a34a' }}>{fmt(l.paidAmount)} ج.م</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#dc2626' }}>-{fmt(l.deductedThisMonth)} ج.م</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#b91c1c' }}>{fmt(l.remainingBalance)} ج.م</td>
                        </tr>
                      ))}
                      {deferredLoans.map((dl) => (
                        <tr key={dl.id} style={{ background: '#fffbeb' }}>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d', fontWeight: 'bold', color: '#92400e' }}>
                            {dl.typeLabel} — ⏸️ تم التأجيل إلى شهر {dl.deferredTo}
                          </td>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d' }}>{dl.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d' }}>{fmt(dl.totalAmount)} ج.م</td>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d', color: '#16a34a' }}>{fmt(dl.paidAmount)} ج.م</td>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d', fontWeight: 'bold', color: '#b45309' }}>0.00 ج.م (مؤجلة)</td>
                          <td style={{ padding: '3px', border: '1px solid #fcd34d', fontWeight: 'bold', color: '#92400e' }}>{fmt(dl.remainingBalance)} ج.م</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Absences Record Table (If exists) - لا يظهر إطلاقاً لموظفي المواعيد المتغيرة (ما لم يكن نظام راتب ثابت) */}
              {absenceDayItems.length > 0 && (!isFlexibleEmp || isFixedSalaryMode) && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#b91c1c', borderRight: '3px solid #b91c1c', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      🚫 رابعاً: سجل أيام الغياب غير المبرر عن العمل ({absenceDayItems.length} يوم)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#b91c1c', fontWeight: 'bold', background: '#fee2e2', padding: '2px 8px', borderRadius: '4px' }}>
                      {totalAbsenceDeductionAmt > 0
                        ? `إجمالي خصم الغياب: -${fmt(totalAbsenceDeductionAmt)} ج.م (${totalAbsenceDaysCount} يوم)`
                        : `إجمالي الغياب: ${totalAbsenceDaysCount} يوم (غير مدفوع - 0 س / 0.00 ج.م)`}
                    </span>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#fee2e2', color: '#991b1b', fontWeight: 800 }}>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5', width: '5%' }}>#</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5', width: '25%' }}>اليوم والتاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5', width: '22%' }}>الوردية المجدولة</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5', width: '18%' }}>قيمة الخصم</th>
                        <th style={{ padding: '4px', border: '1px solid #fca5a5', width: '30%' }}>البيان / السبب</th>
                      </tr>
                    </thead>
                    <tbody>
                      {absenceDayItems.map((item, idx) => (
                        <tr key={item.id || idx} style={{ background: '#fff5f5' }}>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{idx + 1}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: '#b91c1c' }}>{item.dateRangeLabel || `${item.dayName} ${item.date}`}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5' }}>{item.scheduledShift}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontWeight: 'bold', color: item.effectColor }}>{item.effectLabel}</td>
                          <td style={{ padding: '3px', border: '1px solid #fca5a5', fontSize: '10px', textAlign: 'right', paddingRight: '8px', color: '#7f1d1d' }}>{item.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Allowances, Bonuses, & Deductions Table (If exists) */}
              {generalFinancialItems.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', borderRight: '3px solid #0f766e', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      📝 خامساً: بيان البدلات الثابتة والمكافآت والجزاءات الإدارية والغياب ({generalFinancialItems.length} بند)
                    </h4>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px', textAlign: 'center' }}>
                    <thead>
                      <tr style={{ background: '#f1f5f9', color: '#334155', fontWeight: 800 }}>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '22%' }}>نوع البند</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '18%' }}>الفترة / التاريخ</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '18%' }}>المبلغ</th>
                        <th style={{ padding: '4px', border: '1px solid #cbd5e1', width: '42%' }}>البيان والتفاصيل</th>
                      </tr>
                    </thead>
                    <tbody>
                      {generalFinancialItems.map((item) => (
                        <tr key={item.id}>
                          <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.color }}>{item.typeLabel}</td>
                          <td style={{ padding: '3px', border: '1px solid #cbd5e1' }}>{item.date}</td>
                          <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: item.isPositive ? '#16a34a' : '#dc2626' }}>
                            {item.isPositive ? '+' : '-'}{fmt(item.amount)} ج.م
                          </td>
                          <td style={{ padding: '3px', border: '1px solid #cbd5e1', textAlign: 'right', paddingRight: '8px' }}>{item.details}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Salary Financial Summary Box */}
              <div style={{ background: '#0f766e', color: '#fff', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.25)', paddingBottom: '5px', marginBottom: '6px' }}>
                  <h4 style={{ margin: 0, fontSize: '12.5px', fontFamily: 'Cairo', color: '#fff', fontWeight: 800 }}>
                    🏆 الملخص المالي النهائي لشهر {fullMonthLabel}
                  </h4>
                  <div style={{ background: 'rgba(255,255,255,0.2)', padding: '3px 12px', borderRadius: '6px', fontSize: '14px', fontWeight: 900 }}>
                    صافي المرتب المستحق: {fmt(netSalary)} ج.م
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px', fontSize: '11px' }}>
                  <div>الأساسي: <strong>{fmt(baseEarnings)} ج.م</strong></div>
                  {summary.approvedOvertimeHours > 0 && (
                    <div style={{ color: '#86efac' }}>+ الإضافي: <strong>+{fmt(summary.overtimeEarnings)} ج.م</strong></div>
                  )}
                  {totalAllowances > 0 && (
                    <div>+ البدلات: <strong>+{fmt(totalAllowances)} ج.م</strong></div>
                  )}
                  <div>+ المكافآت: <strong>+{fmt(totalBonus)} ج.م</strong></div>
                  {fixedDisplay.isFixedSalary && summary.fixedStrictTimeDeduction > 0 ? (
                    <>
                      <div style={{ color: '#fde68a' }}>- التزام صارم: <strong>-{fmt(summary.fixedStrictTimeDeduction)} ج.م</strong></div>
                      {tieredLateDisplay.amount > 0 && (
                        <div style={{ color: '#fed7aa' }}>- تأخيرات لائحية: <strong>-{fmt(tieredLateDisplay.amount)} ج.م</strong></div>
                      )}
                    </>
                  ) : (
                    summary.lateDeduction > 0 && (
                      <div style={{ color: '#fed7aa' }}>- تأخيرات: <strong>-{fmt(summary.lateDeduction)} ج.م</strong></div>
                    )
                  )}
                  {summary.absenceDeduction > 0 && (
                    <div style={{ color: '#fecaca' }}>- غيابات: <strong>-{fmt(summary.absenceDeduction)} ج.م</strong></div>
                  )}
                  {summary.unpaidLeaveDeduction > 0 && (
                    <div style={{ color: '#e2e8f0' }}>- بدون أجر: <strong>-{fmt(summary.unpaidLeaveDeduction)} ج.م</strong></div>
                  )}
                  {summary.fixedHoursDeficitDeduction > 0 && (
                    <div style={{ color: '#fecaca' }}>- عجز ساعات: <strong>-{fmt(summary.fixedHoursDeficitDeduction)} ج.م</strong></div>
                  )}
                  <div>- سلف وأدوية: <strong>-{fmt(summary.loansDeduction || 0)} ج.م</strong></div>
                  <div>- إجمالي الخصومات: <strong>-{fmt(totalDeduction)} ج.م</strong></div>
                </div>
              </div>

              {/* Footer Signatures */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', textAlign: 'center', fontSize: '11px', borderTop: '1px solid #cbd5e1', paddingTop: '8px' }}>
                <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: '22px' }}>توقيع الموظف المستلم</div>
                  <div style={{ borderTop: '1px dotted #94a3b8', paddingTop: '2px', fontSize: '10.5px' }}>{emp.name}</div>
                </div>
                <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: '22px' }}>توقيع الإدارة المالية</div>
                  <div style={{ borderTop: '1px dotted #94a3b8', paddingTop: '2px', fontSize: '10.5px' }}>المحاسب المالي والختم</div>
                </div>
                <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: '22px' }}>اعتماد المدير العام</div>
                  <div style={{ borderTop: '1px dotted #94a3b8', paddingTop: '2px', fontSize: '10.5px' }}>{gmName}</div>
                </div>
              </div>

            </div>
          )}
        </div>
      </div>
    </div>
  );
}
