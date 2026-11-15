import { getRealTodayStr } from '../../utils/timeEngine';
import React, { useState, useEffect, useRef } from 'react';
import { fmt, arabicWeekday, AR_MONTHS, getEmployeeApprovedLeaves } from '../../utils/formatters';
import { getEmployeeDaySchedule } from '../../utils/rosterEngine';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate, getEffectiveShiftHours, getShiftHoursMetrics, isVariableScheduleEmployee } from '../../utils/latePenaltyEngine';
import { triggerDirectPrint, generateOfficialPayslipHTML } from '../../utils/printHelper';
import { getCycleDateRange, isBranchTerminatedInCycle } from '../../utils/periodEngine';
import { computeEmployeeLoanDeductionsForPeriod } from '../../utils/loansEngine';
import { buildEmployeeMonthTimeline } from '../../utils/payrollTimelineHelper';

export default function PayslipPrintModal({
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

  if (!isOpen || !emp) return null;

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
    ? (emp.branchesDetails?.find((b) => String(b.branchId) === String(currentBranchId)) || rawAssignedBranches.find((b) => String(b.branchId) === String(currentBranchId)))
    : (emp.branchesDetails?.[0] || rawAssignedBranches[0] || null);

  const baseSalary = targetBranchDetails ? (parseFloat(targetBranchDetails.salary) || 0) : (parseFloat(emp.salary) || 0);
  const workHoursPerDay = targetBranchDetails ? (parseFloat(targetBranchDetails.workHoursPerDay) || 8) : (parseFloat(emp.workHoursPerDay) || 8);
  const workDaysPerMonth = targetBranchDetails ? (parseFloat(targetBranchDetails.workDaysPerMonth) || 26) : (parseFloat(emp.workDaysPerMonth) || 26);

  // Calculate cutoff range for this month via Period Engine
  const cycleRange = getCycleDateRange(month || new Date().toISOString().slice(0, 7), orgSettings || state?.orgSettings);
  const startCutoff = cycleRange.startDate;
  const endCutoff = cycleRange.endDate;

  // Filter shifts and adjustments for this cutoff period
  const rawEmpShifts = shifts.filter((s) => {
    if (!s) return false;
    if (s.status === 'cancelled' || s.isCancelled) return false;
    const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
    return isEmp && s.date >= startCutoff && s.date <= endCutoff && (!currentBranchId || String(s.branchId) === String(currentBranchId));
  });

  // 🛡️ صمام فرز الورديات المعتمدة لكشف المرتب مع دعم كامل لتعدد الفروع والورديات المنفصلة:
  const getBranchKey = (s) => {
    const bId = s?.branchId;
    return bId ? String(bId).trim().toLowerCase() : 'default';
  };
  const getShiftMins = (t) => {
    if (!t) return null;
    const [h, m] = String(t).slice(0, 5).split(':').map(Number);
    return isNaN(h) ? null : h * 60 + (m || 0);
  };

  const shiftClusters = [];
  rawEmpShifts.forEach(s => {
    if (!s || !s.date) return;
    const bKey = getBranchKey(s);
    const sIn = getShiftMins(s.timeIn);
    let found = false;
    for (const cluster of shiftClusters) {
      const rep = cluster[0];
      if (rep.date === s.date && getBranchKey(rep) === bKey) {
        const repIn = getShiftMins(rep.timeIn);
        const isSameTime = (sIn !== null && repIn !== null)
          ? Math.abs(sIn - repIn) <= 20
          : (!s.timeIn || !rep.timeIn || s.timeIn === rep.timeIn);
        if (isSameTime || (s.id && rep.id && s.id === rep.id)) {
          cluster.push(s);
          found = true;
          break;
        }
      }
    }
    if (!found) shiftClusters.push([s]);
  });

  const empShifts = shiftClusters.map(cluster => {
    if (cluster.length === 1) return cluster[0];
    return cluster.sort((a, b) => {
      const aIsManual = Boolean(a.isManual || a.manualPunch || a.adminApproved || a.editedByAdmin);
      const bIsManual = Boolean(b.isManual || b.manualPunch || b.adminApproved || b.editedByAdmin);
      if (aIsManual && !bIsManual) return -1;
      if (!aIsManual && bIsManual) return 1;
      const aHasOut = Boolean(a.timeOut && a.timeOut !== '—' && a.timeOut !== '' && a.timeOut !== 'غير مسجل');
      const bHasOut = Boolean(b.timeOut && b.timeOut !== '—' && b.timeOut !== '' && b.timeOut !== 'غير مسجل');
      if (aHasOut && !bHasOut) return -1;
      if (!aHasOut && bHasOut) return 1;
      const aHrs = parseFloat(a.actualWorkedHours || a.hours || 0);
      const bHrs = parseFloat(b.actualWorkedHours || b.hours || 0);
      return bHrs - aHrs;
    })[0];
  }).sort((a, b) => {
    const dComp = (a.date || '').localeCompare(b.date || '');
    if (dComp !== 0) return dComp;
    return String(a.timeIn || '').localeCompare(String(b.timeIn || ''));
  });

  const empAdjs = adjustments.filter((a) =>
    (String(a.employeeId) === String(emp.id) || a.employeeId === 'all') &&
    a.date >= startCutoff &&
    a.date <= endCutoff
  );

  const cycleFilterFn = (d) => {
    if (!d) return false;
    const dStr = String(d).slice(0, 10);
    return dStr >= startCutoff && dStr <= endCutoff;
  };

  // Use computeEmpSummary for accurate calculations including branch selection
  const summary = computeEmpSummary
    ? computeEmpSummary(emp.id, cycleFilterFn, month, currentBranchId)
    : { hours: 0, dailyRate: 0, rate: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, perBranch: {} };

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

  const branchIdsWithData = Object.keys(summary.perBranch || {}).filter(Boolean);
  const assignedBranches = (() => {
    const list = [...rawAssignedBranches];
    const seen = new Set(list.map(b => String(b.branchId)));
    branchIdsWithData.forEach(bId => {
      if (!seen.has(String(bId))) {
        seen.add(String(bId));
        list.push({
          branchId: bId,
          salary: emp?.salary,
          workHoursPerDay: emp?.workHoursPerDay || 8,
          workDaysPerMonth: emp?.workDaysPerMonth || 26
        });
      }
    });
    if (list.length === 0) {
      list.push({ branchId: emp?.branchId || 'default', salary: emp?.salary, workHoursPerDay: emp?.workHoursPerDay || 8, workDaysPerMonth: emp?.workDaysPerMonth || 26 });
    }
    return list;
  })();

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
  const mappedShiftsForPrint = empShifts.map((s) => {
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
  });

  // 1. Allowances breakdown
  const allowanceItems = [];
  if (mgmtAllowance > 0) {
    allowanceItems.push({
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
    allowanceItems.push({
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
        allowanceItems.push({
          id: `allowance_extra_${ea.id || idx}`,
          date: `${month} (شهري)`,
          typeLabel: `🏷️ ${ea.title || 'أجر إضافي'}`,
          amount: parseFloat(ea.amount) || 0,
          isPositive: true,
          details: 'أجر وبدل إضافي مخصص من قبل الإدارة',
          color: '#15803d'
        });
      }
    });
  } else if (extAllowance > 0) {
    allowanceItems.push({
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
        allowanceItems.push({
          id: `allowance_daily_${da.id || idx}`,
          date: `${attendedDaysCount} يوم حضور`,
          typeLabel: `📅 ${da.title || 'بدل يومي'}`,
          amount: da.totalAmount,
          isPositive: true,
          details: `احتساب بالحضور الفعلي: (${da.attendedDaysCount} يوم حضور بالبصمة × ${da.dailyRate} ج.م)`,
          color: '#059669'
        });
      }
    });
  } else if (dailyAllowanceTotal > 0 || (dailyAllowanceAmount > 0 && attendedDaysCount > 0)) {
    allowanceItems.push({
      id: 'allowance_daily_default',
      date: `${attendedDaysCount} يوم حضور`,
      typeLabel: `📅 ${dailyAllowanceTitle}`,
      amount: dailyAllowanceTotal,
      isPositive: true,
      details: `احتساب بالحضور الفعلي: (${attendedDaysCount} يوم حضور بالبصمة × ${dailyAllowanceAmount} ج.م)`,
      color: '#059669'
    });
  }

  // 2. Adjustments (Bonuses and Penalties)
  const existingAdjReqIds = new Set(
    (empAdjs || []).map(a => a.requestId || a.id).filter(Boolean)
  );

  const unmappedReqItems = (state?.requests || []).filter(r => {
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
  });

  const manualItems = [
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
  ];

  // 3. Late Incidents (التأخيرات) - لا تنطبق على موظفي المواعيد المتغيرة
  const isFlexibleEmp = isVariableScheduleEmployee(emp);
  const empLateIncidents = isFlexibleEmp ? [] : (state?.lateIncidents || []).filter(
    (inc) =>
      String(inc.employeeId) === String(emp.id) &&
      inc.status !== 'cancelled' &&
      !inc.isCancelled &&
      inc.objection?.status !== 'approved' &&
      inc.status !== 'approved_permission_exempt' &&
      inc.actionType !== 'grace' &&
      !(state?.requests || []).some(
        (r) =>
          (r.type === 'penalty_objection' || r.type === 'objection') &&
          (r.status === 'approved' || r.adminApproved) &&
          (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || (String(r.employeeId) === String(emp.id) && r.date === inc.date))
      ) &&
      (inc.deductionMinutes > 0 || inc.penaltyAmount > 0) &&
      (!currentBranchId || String(inc.branchId) === String(currentBranchId)) &&
      (inc.date >= startCutoff && inc.date <= endCutoff)
  );

  const latePenaltyItems = empLateIncidents.map((inc) => {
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
  });

  // 4. Loans & Credit Medicine (السلف ومشتريات الأدوية والأقساط عبر المحرك المركزي الموحد)
  const loansCalc = computeEmployeeLoanDeductionsForPeriod(
    emp.id,
    month,
    state,
    currentBranchId || null
  );
  const empLoans = summary.loansBreakdown || loansCalc.items || [];

  // 5. Absence deductions (الغياب) - لا تنطبق على موظفي المواعيد المتغيرة
  const absenceDaysCount = isFlexibleEmp ? 0 : (summary.absenceDaysCount || 0);
  const absenceDeductionTotal = isFlexibleEmp ? 0 : (summary.absenceDeduction || 0);
  const absenceItem = absenceDaysCount > 0 ? [{
    id: 'absence_summary',
    date: `${month} (غيابات الشهر)`,
    typeLabel: '🚫 غياب بدون إذن رسمي (غير مدفوع)',
    amount: absenceDeductionTotal,
    isPositive: false,
    details: `عدد (${absenceDaysCount}) يوم غياب بدون إذن عن الورديات (غير مدفوع الأجر - 0 س)`,
    color: '#b91c1c'
  }] : [];

  // 6. Leaves and Rest Days (سجل أيام الإجازات والراحات المأخوذة بالشهر) - تجريد دقيق يمنع التكرار
  const empApprovedLeaves = getEmployeeApprovedLeaves(emp, state, (d) => {
    if (startCutoff && endCutoff) {
      return d >= startCutoff && d <= endCutoff;
    }
    return d.startsWith(month);
  });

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

  const empIdStr = String(emp?.id || '');
  const empCodeStr = String(emp?.code || '');
  const empRoster = (state?.rosters || []).find(
    r => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeId) === empCodeStr)) &&
      (r.month === month || !r.month) && r.status === 'approved'
  ) || (state?.rosters || []).find(
    r => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeId) === empCodeStr)) &&
      (r.month === month || !r.month)
  ) || (state?.requests || []).find(
    r => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeId) === empCodeStr)) &&
      (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') &&
      (r.month === month || !r.month) && (r.status === 'approved' || r.adminApproved)
  );

  const normalizeDateStr = (d) => {
    if (!d) return '';
    const s = String(d).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
        }
        const year = parts[2];
        if (parseInt(parts[0], 10) > 12) {
          return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        } else if (parseInt(parts[1], 10) > 12) {
          return `${year}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
        } else {
          return `${year}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
      }
    }
    return s.slice(0, 10);
  };

  const rawHireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
  const hireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';

  // 1. Rest days (الراحات الأسبوعية والمجدولة المأخوذة بما فيها التبديلات المعتمدة)
  // 🛡️ الأيام السابقة لتاريخ التعيين الرسمي للموظف: تظهر كـ "خارج العمل" وغير مدفوعة الأجر وليست راحة أسبوعية
  const restDayItems = [];
  const preHireDayItems = [];
  const shiftDatesSet = new Set((empShifts || []).map(s => s.date));
  const leaveDatesSet = new Set();

  empApprovedLeaves.forEach(l => {
    const lStart = l.startDate || l.date;
    const lEnd = l.endDate || l.date || lStart;
    if (lStart && lEnd) {
      let cur = new Date(lStart);
      const endD = new Date(lEnd);
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = cur.getMonth() + 1;
        const cd = cur.getDate();
        leaveDatesSet.add(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
        cur.setDate(cur.getDate() + 1);
      }
    }
  });

  cycleDates.forEach(dateStr => {
    if (shiftDatesSet.has(dateStr) || leaveDatesSet.has(dateStr)) return;

    // 🛡️ فحص حاسم: هل هذا اليوم قبل تاريخ التعيين الرسمي؟
    if (hireDate && dateStr < hireDate) {
      preHireDayItems.push({
        id: `prehire_${dateStr}`,
        date: dateStr,
        dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
        dayName: arabicWeekday(dateStr),
        category: 'pre_hire',
        categoryBadge: (
          <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
            🔒 خارج العمل
          </span>
        ),
        typeLabel: 'خارج العمل (قبل تاريخ التعيين)',
        daysCount: 0,
        effectLabel: 'غير مدفوعة (قبل التعيين)',
        effectColor: '#64748b',
        financialStatus: 'غير مدفوعة (قبل تاريخ التعيين)',
        reason: `يوم يسبق تاريخ التعيين ومباشرة العمل الرسمي (${hireDate})`
      });
      return;
    }

    const daySched = getEmployeeDaySchedule(emp.id, dateStr, state);
    if (daySched && (daySched.type === 'off' || daySched.isOff)) {
      if (daySched.isPreHire) {
        preHireDayItems.push({
          id: `prehire_${dateStr}`,
          date: dateStr,
          dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
          dayName: arabicWeekday(dateStr),
          category: 'pre_hire',
          categoryBadge: (
            <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
              🔒 خارج العمل
            </span>
          ),
          typeLabel: 'خارج العمل (قبل تاريخ التعيين)',
          daysCount: 0,
          effectLabel: 'غير مدفوعة (قبل التعيين)',
          effectColor: '#64748b',
          financialStatus: 'غير مدفوعة (قبل تاريخ التعيين)',
          reason: `يوم يسبق تاريخ التعيين ومباشرة العمل الرسمي (${hireDate || daySched.hireDate || '—'})`
        });
        return;
      }
      const isSwapRest = !!daySched.isSwapped;
      restDayItems.push({
        id: `rest_${dateStr}`,
        date: dateStr,
        dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
        dayName: arabicWeekday(dateStr),
        category: 'rest',
        categoryBadge: isSwapRest ? (
          <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>🔄 راحة متبدلة مع {daySched.swappedWithName || 'الزميل'}</span>
        ) : (
          <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>🛋️ راحة أسبوعية</span>
        ),
        typeLabel: isSwapRest ? `راحة متبدلة مع ${daySched.swappedWithName || 'الزميل'}` : 'راحة أسبوعية / مجدولة',
        daysCount: 1,
        effectLabel: isSwapRest ? '🟢 راحة متبدلة معتمدة' : '🟢 راحة مجدولة معتمدة',
        effectColor: isSwapRest ? '#d97706' : '#0284c7',
        financialStatus: 'مدفوعة (ضمن الراتب)',
        reason: daySched.swapNote || (emp.noMonthlySchedule ? 'يوم راحة أسبوعية محدد للموظف' : 'يوم راحة أسبوعية مجدولة بالجدول الشهري')
      });
    }
  });

  // 2. Approved leave days (سنوي / اعتيادي / بدون أجر / مرضي)
  const leaveDayItems = [];
  empApprovedLeaves.forEach(l => {
    const isUnpaid = l.leaveType === 'unpaid' || l.type === 'unpaid_leave' || l.isUnpaid === true;
    const isSick = l.leaveType === 'sick' || l.type === 'sick_leave';
    const isWeeklyRest = l.leaveType === 'weekly_rest' || l.type === 'weekly_rest';
    const isAnnual = !isUnpaid && !isSick && !isWeeklyRest;
    const days = parseFloat(l.daysCount || l.days || 1) || 1;
    const deductionAmt = 0; // إجازة بدون أجر: لا يُخصم لها مبلغ نقدي بل لا يُحتسب أجر وساعات اليوم فقط

    let category = 'annual';
    let categoryBadge = <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>🌴 إجازة سنوية</span>;
    let typeLabel = 'إجازة سنوية / اعتيادية';
    let effectLabel = '🟢 مدفوعة الأجر (لا خصم)';
    let effectColor = '#15803d';
    let financialStatus = 'مدفوعة الأجر بالكامل';

    if (isWeeklyRest) {
      category = 'weekly_rest';
      categoryBadge = <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>🛋️ راحة أسبوعية</span>;
      typeLabel = 'راحة أسبوعية معتمدة';
      effectLabel = '🟢 مدفوعة (ضمن الراتب)';
      effectColor = '#0284c7';
      financialStatus = 'مدفوعة (ضمن الراتب)';
    } else if (isUnpaid) {
      category = 'unpaid';
      categoryBadge = <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>💸 إجازة بدون أجر</span>;
      typeLabel = 'إجازة بدون أجر';
      effectLabel = '⚪ غير مدفوعة (لا يُحتسب أجر اليوم)';
      effectColor = '#64748b';
      financialStatus = 'غير مدفوعة (لا يُحتسب أجر اليوم)';
    } else if (isSick) {
      category = 'sick';
      categoryBadge = <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>🤒 إجازة مرضية</span>;
      typeLabel = 'إجازة مرضية معتمدة';
      effectLabel = '🟢 مدفوعة الأجر معتمدة';
      effectColor = '#b45309';
      financialStatus = 'مدفوعة الأجر';
    }

    const startDateStr = l.startDate || l.date || '—';
    const endDateStr = l.endDate || l.date || startDateStr;
    const dateRangeLabel = startDateStr === endDateStr ? `${arabicWeekday(startDateStr)} ${startDateStr}` : `من ${startDateStr} إلى ${endDateStr}`;

    leaveDayItems.push({
      id: l.id,
      date: startDateStr,
      dateRangeLabel,
      dayName: arabicWeekday(startDateStr),
      category,
      categoryBadge,
      typeLabel,
      daysCount: days,
      deductionAmt,
      isUnpaid,
      effectLabel,
      effectColor,
      financialStatus,
      reason: l.reason || l.details || l.notes || (isAnnual ? 'إجازة سنوية اعتيادية معتمدة' : (isUnpaid ? 'إجازة بدون أجر معتمدة' : 'إجازة مرضية معتمدة'))
    });
  });

  // 1. Build unified chronological rows for Table 1 (shifts, rest days, leaves, swaps)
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

  const unifiedTableRows = timelineResult.rows.map((row) => {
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
          {restWorkBadge}
          {otBadge}
        </>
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
      ) : (
        <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
          🌴 إجازة سنوية
        </span>
      ));
    } else if (row.type === 'pre_hire') {
      badge = (
        <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '2px 6px', borderRadius: '4px', fontWeight: 'bold', fontSize: '9px' }}>
          🔒 خارج العمل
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

  // 3. Absence days (أيام الغياب غير المبرر عن الورديات المجدولة - للأيام المنقضية فقط)
  // لا تنطبق إطلاقاً على موظفي المواعيد المتغيرة (ليس له جدول شهري)
  const absenceDayItems = [];
  if (!isFlexibleEmp) {
    const today = getRealTodayStr();
    const hireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
    cycleDates.forEach(dateStr => {
      if (dateStr >= today) return; // لا تحتسب الأيام الحالية أو المستقبلية كغياب
      if (hireDate && dateStr < hireDate) return; // 🛡️ حصانة مطلقة: لا غياب إطلاقاً قبل تاريخ التعيين الرسمي
      if (shiftDatesSet.has(dateStr) || leaveDatesSet.has(dateStr)) return;
      const daySched = getEmployeeDaySchedule(emp.id, dateStr, state);
      if (daySched && daySched.type !== 'off' && !daySched.isOff) {
        const shiftBranch = daySched.branchId ? getBranchName(daySched.branchId) : '';
        const shiftTime = (daySched.start && daySched.end) ? `${daySched.start} - ${daySched.end}` : 'وردية كاملة';
        absenceDayItems.push({
          id: `abs_${dateStr}`,
          date: dateStr,
          dateRangeLabel: `${arabicWeekday(dateStr)} ${dateStr}`,
          dayName: arabicWeekday(dateStr),
          scheduledShift: `${shiftTime}${daySched.isSwapped ? ` (بديل عن ${daySched.swappedWithName || 'الزميل'})` : ''}${shiftBranch ? ` (${shiftBranch})` : ''}`,
          deductionAmt: 0,
          effectLabel: 'غير مدفوع (0 س / 0.00 ج.م)',
          effectColor: '#dc2626',
          reason: daySched.isSwapped ? `غياب عن وردية متبدلة معتمدة لتغطية ${daySched.swappedWithName || 'الزميل'}` : 'غياب بدون إذن رسمي / عدم تسجيل بصمة حضور أو تقديم طلب إجازة'
        });
      }
    });
  }

  const totalAbsenceDaysCount = isFlexibleEmp ? 0 : (summary.absenceDaysCount !== undefined ? summary.absenceDaysCount : absenceDayItems.length);
  const totalAbsenceDeductionAmt = 0;

  if (!isFlexibleEmp && absenceDayItems.length === 0 && totalAbsenceDaysCount > 0) {
    for (let i = 0; i < totalAbsenceDaysCount; i++) {
      absenceDayItems.push({
        id: `abs_sum_${i + 1}`,
        date: `${month}`,
        dateRangeLabel: `يوم غياب مسجل بالشهر (#${i + 1})`,
        dayName: 'غياب',
        scheduledShift: 'وردية عمل مجدولة',
        deductionAmt: 0,
        effectLabel: 'غير مدفوع (0 س / 0.00 ج.م)',
        effectColor: '#dc2626',
        reason: 'غياب بدون إذن رسمي مسجل في نظام المرتبات'
      });
    }
  }

  // Request 24: Remove loans and unpaid leaves from generalFinancialItems
  const generalFinancialItems = [...allowanceItems, ...manualItems, ...absenceItem];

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
                      const bSum = summary.perBranch?.[bId] || {};
                      const bSalary = parseFloat(bd.salary) || (parseFloat(emp.salary) || 0);
                      const bWorkHours = parseFloat(bd.workHours || bd.workHoursPerDay) || (parseFloat(emp.workHoursPerDay) || 8);
                      const bWorkDays = parseFloat(bd.workDays || bd.workDaysPerMonth) || (parseFloat(emp.workDaysPerMonth) || 26);
                      const bDailyRate = bSum.dailyRate || (bWorkDays > 0 ? (bSalary * bWorkHours) / bWorkDays : 0);
                      const bHourlyRate = bSum.rate || bSum.hourlyRate || (bWorkHours > 0 ? bDailyRate / bWorkHours : bSalary);
                      const bHours = bSum.hours || 0;
                      const bBaseEarn = bSum.baseEarnings || (bHours * bHourlyRate);
                      const bOtHours = bSum.approvedOvertimeHours || 0;
                      const bOtEarn = bSum.overtimeEarnings || 0;

                      return (
                        <div key={bId || idx} style={{ border: '1.5px solid #bbf7d0', borderRadius: '8px', overflow: 'hidden', background: '#ffffff', boxShadow: '0 1px 2px rgba(0,0,0,0.02)' }}>
                          <div style={{ background: '#f0fdf4', padding: '5px 10px', color: '#047857', fontWeight: 800, fontSize: '11px', borderBottom: '1.5px solid #bbf7d0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>📍 {bName}</span>
                            <span style={{ fontSize: '9.5px', background: '#dcfce7', padding: '1px 6px', borderRadius: '4px', color: '#166534' }}>فرع #{idx + 1}</span>
                          </div>
                          <div style={{ padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '10px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>1. سعر الساعة الشهري (الإدارة):</span>
                              <strong>{fmt(bSalary)} ج.م</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>2. ساعات اليوم / أيام الشهر:</span>
                              <strong>{bWorkHours} س · {bWorkDays} يوم</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' }}>
                              <span>3. سعر اليوم = ({fmt(bSalary)} × {bWorkHours}) ÷ {bWorkDays}:</span>
                              <strong style={{ color: '#047857' }}>{fmt(bDailyRate)} ج.م / يوم</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px', color: '#047857', fontWeight: 'bold' }}>
                              <span>✅ 4. سعر الساعة المعتمد:</span>
                              <span>{fmt(bHourlyRate)} ج.م / ساعة</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px', color: '#1e293b' }}>
                              <span>5. الساعات المسجلة بالفرع:</span>
                              <strong style={{ fontSize: '11px' }}>{fmt(bHours)} ساعة</strong>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontWeight: 800, fontSize: '11px', ...(bOtHours > 0 ? { borderBottom: '1px dotted #cbd5e1', paddingBottom: '3px' } : {}) }}>
                              <span>6. المستحقات بالفرع:</span>
                              <span>{fmt(bBaseEarn)} ج.م</span>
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
                  <div style={{ background: '#f0fdf4', border: '1.5px solid #0f766e', borderTop: 'none', padding: '6px 12px', borderRadius: '0 0 8px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11px', fontWeight: 800, color: '#047857' }}>
                    <span>إجمالي ساعات العمل بكافة الفروع: <strong style={{ color: '#0f172a' }}>{fmt(totalHours)} ساعة</strong></span>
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
                      <span>احتساب سعر الساعة وأجر اليوم وفق المعادلة المعتمدة</span>
                    </div>
                    <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '11px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '5px' }}>
                        <span style={{ color: '#334155' }}>1. سعر الساعة الشهري (المدخل من الإدارة)</span>
                        <strong style={{ color: '#0f172a' }}>{fmt(baseSalary)} ج.م</strong>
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
                        <span style={{ color: '#334155' }}>4. سعر اليوم = ({fmt(baseSalary)} × {workHoursPerDay}) ÷ {workDaysPerMonth}</span>
                        <strong style={{ color: '#047857' }}>{fmt(dailyRate)} ج.م / يوم</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#047857', fontWeight: 800, fontSize: '11.5px', paddingTop: '2px' }}>
                        <span>✅ 5. سعر الساعة اليومي = {fmt(dailyRate)} ÷ {workHoursPerDay}</span>
                        <span>{fmt(hourlyRate)} ج.م / ساعة</span>
                      </div>
                    </div>
                  </div>

                  {/* Left Box */}
                  <div style={{ border: '1.5px solid #bbf7d0', borderRadius: '10px', overflow: 'hidden', background: '#ffffff', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ background: '#f0fdf4', padding: '7px 14px', color: '#047857', fontWeight: 800, fontSize: '12px', borderBottom: '1.5px solid #bbf7d0', display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'Cairo' }}>
                      <span>⏱️</span>
                      <span>ساعات العمل وأجر اليوم / المستحقات</span>
                    </div>
                    <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '11px', flex: 1, justifyContent: 'center' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' }}>
                        <span style={{ color: '#334155', fontWeight: 600 }}>عدد ساعات العمل الأساسية المسجلة</span>
                        <strong style={{ color: '#0f172a', fontSize: '11.5px' }}>{fmt(totalHours)} ساعة</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#047857', fontWeight: 800, fontSize: '11.5px', ...(summary.approvedOvertimeHours > 0 ? { borderBottom: '1px dotted #cbd5e1', paddingBottom: '8px' } : {}) }}>
                        <span>المستحقات الأساسية ({fmt(totalHours)} س × {fmt(hourlyRate)} ج.م)</span>
                        <span style={{ fontSize: '12px' }}>{fmt(baseEarnings)} ج.م</span>
                      </div>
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

              {/* Attendance Punches Section (Separate Table for each branch if Multi-Branch) */}
              {showPerBranchBreakdown ? (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', borderRight: '3px solid #0f766e', paddingRight: '6px', fontSize: '13px', fontWeight: 800 }}>
                      📋 أولاً: سجلات وبصمات الحضور مفصلة لكل فرع على حدة ({empShifts.length} وردية)
                    </h4>
                    <span style={{ fontSize: '11px', color: '#0f766e', fontWeight: 'bold' }}>
                      إجمالي كافة الفروع: {fmt(totalHours)} س | {fmt(baseEarnings)} ج.م
                    </span>
                  </div>

                  {(() => {
                    const branchMap = {};
                    assignedBranches.forEach(bd => {
                      branchMap[String(bd.branchId)] = [];
                    });
                    empShifts.forEach(s => {
                      const bKey = String(s.branchId || emp.branchId || assignedBranches[0]?.branchId || 'default');
                      if (!branchMap[bKey]) branchMap[bKey] = [];
                      branchMap[bKey].push(s);
                    });

                    return Object.entries(branchMap).map(([bId, bShifts]) => {
                      if (!bShifts || bShifts.length === 0) return null;
                      const bName = getBranchName(bId);
                      const bSum = summary.perBranch?.[bId] || {};
                      const bRate = bSum.rate || bSum.hourlyRate || hourlyRate;
                      const bTotalHours = bShifts.reduce((acc, s) => {
                        const isRej = Boolean(s.isRejectedPhoto || s.status === "rejected_photo" || (typeof s.statusLabel === "string" && s.statusLabel.includes("رفض الصورة")));
                        if (isRej) return acc;
                        const metrics = getShiftHoursMetrics(s, state);
                        return acc + metrics.payableHours;
                      }, 0);
                      const bTotalBreak = bShifts.reduce((acc, s) => acc + (parseFloat(s.breakHours) || 0), 0);
                      const bTotalEarn = bTotalHours * bRate;

                      const bDetail = (emp.branchesDetails || []).find(b => String(b.branchId) === String(bId)) || (emp.archivedBranchesDetails || []).find(b => String(b.branchId) === String(bId));
                      const isTerminatedBranch = isBranchTerminatedInCycle(bDetail);

                      return (
                        <div key={bId} style={{ marginBottom: "12px" }}>
                          <div style={{ background: "#f1f5f9", padding: "4px 8px", borderRadius: "4px", fontWeight: "bold", fontSize: "11px", marginBottom: "4px", color: "#334155", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span>
                              📍 {bName}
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
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>اليوم والتاريخ</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الدخول</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الخروج</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>البريك</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>الصافي</th>
                                <th style={{ padding: "3px", border: "1px solid #cbd5e1" }}>المستحق</th>
                              </tr>
                            </thead>
                            <tbody>
                              {bShifts.map((s, sIdx) => {
                                const isRej = Boolean(s.isRejectedPhoto || s.status === "rejected_photo" || (typeof s.statusLabel === "string" && s.statusLabel.includes("رفض الصورة")));
                                const hasPerm = isApprovedPermissionForDate(emp.id, s.date, state);
                                const shiftMetrics = getShiftHoursMetrics(s, state);
                                const isOtApproved = shiftMetrics.isOvertimeApproved;
                                const otHours = shiftMetrics.overtimeHours;
                                const otStatus = shiftMetrics.overtimeStatus;
                                const effHours = isRej ? 0 : shiftMetrics.regularHours;
                                const totalShiftHours = isRej ? 0 : shiftMetrics.payableHours;
                                const rejOtHours = parseFloat(s.rejectedOvertimeHours || 0) || 0;

                                return (
                                  <tr key={s.id || sIdx} style={{ background: isRej ? "#fef2f2" : (hasPerm ? "#fefce8" : (sIdx % 2 === 0 ? "#fff" : "#f8fafc")) }}>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1" }}>{sIdx + 1}</td>
                                    <td style={{ padding: "3px", border: "1px solid #cbd5e1", fontWeight: "bold" }}>
                                      {arabicWeekday(s.date)} {s.date}
                                      {hasPerm && <span style={{ display: "block", color: "#b45309", fontSize: "9px" }}>⏰ إذن معتمد</span>}
                                      {isRej && (
                                        <span style={{ display: "block", color: "#dc2626", fontSize: "9px", fontWeight: "bold" }}>
                                          ❌ تم رفض بصمة هذا اليوم بسبب رفض الصورة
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
                                      {isRej ? "0.00 ج.م" : `${fmt(totalShiftHours * bRate)} ج.م`}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                            <tfoot>
                              <tr style={{ background: "#e2e8f0", fontWeight: "bold", fontSize: "10.5px" }}>
                                <td colSpan={4} style={{ padding: "4px 8px", border: "1px solid #cbd5e1", textAlign: "right", color: "#0f766e" }}>
                                  إجمالي فرع ({bName}):
                                </td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1" }}>{fmt(bTotalBreak)} س</td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1", color: "#0f766e" }}>{fmt(bTotalHours)} س</td>
                                <td style={{ padding: "4px", border: "1px solid #cbd5e1", color: "#0f766e" }}>{fmt(bTotalEarn)} ج.م</td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      );
                    });
                  })()}


                  {/* Multi-Branch Grand Summary Strip */}
                  <div style={{ background: '#0f766e', color: '#ffffff', padding: '6px 14px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 'bold', fontSize: '11px' }}>
                    <span>📊 إجمالي البصمات وساعات العمل بكافة الفروع ({empShifts.length} وردية):</span>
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
                                <td style={{ padding: '3px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: isRej ? '#dc2626' : '#0f766e' }}>{isRej ? '0.00 ج.م' : `${fmt(item.earnings)} ج.م`}</td>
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

              {/* Late Penalties Table (If exists) */}
              {latePenaltyItems.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#c2410c', borderRight: '3px solid #ea580c', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      ⏱️ ثانياً: وقائع وجزاءات التأخير اللائحي ({latePenaltyItems.length} واقعة)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#c2410c', fontWeight: 'bold' }}>
                      إجمالي الخصم: -{fmt(summary.lateDeduction || 0)} ج.م ({summary.lateDeductionMinutes || 0} دقيقة)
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

              {/* Loans and Credit Meds Table (If exists) */}
              {empLoans.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', borderRight: '3px solid #dc2626', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      💳 ثالثاً: السلف ومشتريات الأدوية والأقساط ({empLoans.length} بند)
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
                    </tbody>
                  </table>
                </div>
              )}

              {/* Absences Record Table (If exists) - لا يظهر إطلاقاً لموظفي المواعيد المتغيرة */}
              {absenceDayItems.length > 0 && !isFlexibleEmp && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#b91c1c', borderRight: '3px solid #b91c1c', paddingRight: '6px', fontSize: '12.5px', fontWeight: 800 }}>
                      🚫 رابعاً: سجل أيام الغياب غير المبرر عن العمل ({absenceDayItems.length} يوم)
                    </h4>
                    <span style={{ fontSize: '10.5px', color: '#b91c1c', fontWeight: 'bold', background: '#fee2e2', padding: '2px 8px', borderRadius: '4px' }}>
                      إجمالي الغياب: {totalAbsenceDaysCount} يوم (غير مدفوع - 0 س / 0.00 ج.م)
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
                  {summary.lateDeduction > 0 && (
                    <div style={{ color: '#fed7aa' }}>- تأخيرات: <strong>-{fmt(summary.lateDeduction)} ج.م</strong></div>
                  )}
                  {summary.absenceDeduction > 0 && (
                    <div style={{ color: '#fecaca' }}>- غيابات: <strong>-{fmt(summary.absenceDeduction)} ج.م</strong></div>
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
