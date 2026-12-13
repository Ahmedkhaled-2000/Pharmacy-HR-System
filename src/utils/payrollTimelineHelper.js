/**
 * payrollTimelineHelper.js
 * المحرك المركزي الموحد لبناء تسلسل أيام وورديات وراحات وإجازات الشهر بالكامل
 * 
 * المرجع الوحيد لضمان ظهور الشهر بالكامل بالتسلسل الزمني الدقيق (من اليوم الأول للدورة حتى اليوم الأخير)
 * دون إسقاط أي يوم، مع إظهار:
 * 1. ورديات العمل الفعلية وساعات الحضور والانصراف والإضافي.
 * 2. الراحات الأسبوعية المجدولة والتبديلات (مدفوعة ضمن الراتب).
 * 3. الإجازات المعتمدة (سنوية، مرضية، بدون أجر مع بيان السبب والخصم).
 * 4. الأيام السابقة لتاريخ التعيين الرسمي (خارج العمل).
 * 5. أيام الغياب غير المبرر والأيام المتبقية في الدورة.
 */

import { arabicWeekday, fmt, getEmployeeApprovedLeaves, getRealTodayStr } from './formatters.js';
import { getResolvedEmployeeRoster, getEmployeeDaySchedule, isNoShiftDayItem, isOffDayItem } from './rosterEngine.js';
import { isCancelledOrRejectedShift, deduplicateShiftClusters } from './payrollSummaryEngine.js';
import { getCycleDateRange } from './periodEngine.js';
import { getShiftHoursMetrics, isApprovedPermissionForDate } from './latePenaltyEngine.js';
import {
  calculateRatesAndSalaries,
  isBranchMatch,
  resolveEffectiveBranchSalary
} from './branchMatcher.js';
import { getAuthoritativeEmployeeRates } from './unifiedPayrollEngine.js';
import { buildCycleDataPartition, getPartitionedEmpItems } from './payrollPartitionEngine.js';
import { resolveEffectiveWagePolicy, resolveEffectiveBranchHireDate } from './wagePolicyHelper.js';
import {
  computeFixedSalaryBranchCycle,
  FIXED_HOURS_DEFICIT_REJECTION_REASON
} from './fixedSalaryEngine.js';

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function buildEmployeeMonthTimeline({
  emp,
  month,
  state = {},
  startCutoff = '',
  endCutoff = '',
  selectedBranchId = null,
  hourlyRate: passedHourlyRate = null,
  dailyRate: passedDailyRate = null,
  todayStr: passedTodayStr = null
}) {
  if (!emp) {
    return {
      rows: [],
      stats: {
        totalDays: 0,
        workedShiftsCount: 0,
        restDaysCount: 0,
        restDaysWorkCount: 0,
        noShiftDaysCount: 0,
        leavesCount: 0,
        unpaidLeavesCount: 0,
        paidLeavesCount: 0,
        paidLeavesHours: 0,
        paidLeavesEarnings: 0,
        absenceDaysCount: 0,
        pendingDaysCount: 0,
        totalRegularHours: 0,
        totalOvertimeHours: 0,
        totalPayableHours: 0
      }
    };
  }

  // 1. تحديد نطاق الدورة بدقة
  const effectiveCycle = (!startCutoff || !endCutoff) && month
    ? getCycleDateRange(month, state.orgSettings)
    : null;
  const cycleStart = startCutoff || effectiveCycle?.startDate || '';
  const cycleEnd = endCutoff || effectiveCycle?.endDate || '';

  const cycleDates = [];
  if (cycleStart && cycleEnd) {
    let cur = new Date(cycleStart + 'T00:00:00');
    const endD = new Date(cycleEnd + 'T00:00:00');
    if (!isNaN(cur.getTime()) && !isNaN(endD.getTime()) && cur <= endD) {
      while (cur <= endD) {
        const cy = cur.getFullYear();
        const cm = String(cur.getMonth() + 1).padStart(2, '0');
        const cd = String(cur.getDate()).padStart(2, '0');
        cycleDates.push(`${cy}-${cm}-${cd}`);
        cur.setDate(cur.getDate() + 1);
      }
    }
  }

  const today = passedTodayStr ? String(passedTodayStr).slice(0, 10) : getRealTodayStr();
  const rawHireDate = emp.hireDate || emp.hiring_date || emp.contractStartDate;
  const hireDate = selectedBranchId
    ? resolveEffectiveBranchHireDate(emp, selectedBranchId)
    : (rawHireDate ? String(rawHireDate).slice(0, 10) : '');
  const rawEmpTermDate = emp.terminationDate || emp.resignationDate;
  const empTermDate = rawEmpTermDate ? String(rawEmpTermDate).slice(0, 10) : '';

  // ⚡ تهيئة مخزن الدورة المفهرس O(1) مرة واحدة ومشاركته مع كل دوال الخط الزمني
  const partition = state?._payrollPartition?._isPayrollPartition
    ? state._payrollPartition
    : buildCycleDataPartition(state, month, { targetBranchId: selectedBranchId });
  const pState = partition && !state?._payrollPartition ? { ...state, _payrollPartition: partition } : state;

  // 2. تجميع الورديات الخاصة بالموظف في هذا النطاق (O(1) عبر partition)
  const empIdStr = String(emp.id || '');
  const empCodeStr = emp.code ? String(emp.code) : '';
  const allShifts = partition
    ? (partition.shiftsByEmp.get(empIdStr) || (empCodeStr ? partition.shiftsByEmp.get(empCodeStr) : null) || [])
    : (pState.shifts || []);

  const rawEmpShifts = allShifts.filter((s) => {
    if (!s || !s.date) return false;
    if (isCancelledOrRejectedShift(s, { keepRejectedPhoto: true })) return false;
    const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && (String(s.employeeId) === empCodeStr || String(s.employeeCode) === empCodeStr));
    if (!matchEmp) return false;
    if (selectedBranchId && !isBranchMatch(s.branchId, { id: selectedBranchId, branchId: selectedBranchId })) return false;
    if (cycleStart && cycleEnd) {
      return s.date >= cycleStart && s.date <= cycleEnd;
    }
    return month ? s.date.startsWith(month) : true;
  });

  const empShifts = deduplicateShiftClusters(rawEmpShifts, { windowMinutes: 60, groupByBranch: true });

  // فهرسة الورديات حسب التاريخ (مع دعم الورديات المتعددة في نفس اليوم)
  const shiftsByDate = new Map();
  empShifts.forEach((s) => {
    if (!shiftsByDate.has(s.date)) {
      shiftsByDate.set(s.date, []);
    }
    shiftsByDate.get(s.date).push(s);
  });

  // 3. تجميع الإجازات المعتمدة للموظف
  const cycleFilterFn = (d) => {
    if (cycleStart && cycleEnd) return d >= cycleStart && d <= cycleEnd;
    return month ? d.startsWith(month) : true;
  };
  const empApprovedLeaves = getEmployeeApprovedLeaves(emp, pState, cycleFilterFn);

  // فهرسة الإجازات حسب كل تاريخ يقع ضمن فترة الإجازة مع إعطاء الأولوية المطلقة لإجازات الإدارة العليا والأحدث تاريخاً
  const sortedLeaves = [...empApprovedLeaves].sort((a, b) => {
    const aAdmin = Boolean(a.grantedByAdmin || a.adminApproved);
    const bAdmin = Boolean(b.grantedByAdmin || b.adminApproved);
    if (aAdmin !== bAdmin) return aAdmin ? -1 : 1;
    const aT = new Date(a.createdAt || a.startDate || 0).getTime();
    const bT = new Date(b.createdAt || b.startDate || 0).getTime();
    return bT - aT;
  });

  const leavesByDate = new Map();
  sortedLeaves.forEach((l) => {
    // 🛡️ عزل الإجازات حسب الفرع المحدد في الموظف متعدد الفروع (فقط الإجازات الشاملة الصريحة تطبق على الكل)
    if (selectedBranchId && selectedBranchId !== 'all') {
      if (Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: selectedBranchId, branchId: selectedBranchId }))) return;
      const isExplicitAll = !l.isSingleBranchOnly && l.leaveScope !== 'branch_only' && (!l.branchId || l.branchId === 'all' || l.leaveScope === 'all_branches');
      if (!isExplicitAll && !isBranchMatch(l.branchId, { id: selectedBranchId, branchId: selectedBranchId, name: l.branchName })) {
        return;
      }
    }

    const lStartRaw = l.startDate || l.date;
    const lEndRaw = l.endDate || l.date || lStartRaw;
    const lStart = lStartRaw ? String(lStartRaw).trim().slice(0, 10) : '';
    const lEnd = lEndRaw ? String(lEndRaw).trim().slice(0, 10) : lStart;
    if (!lStart || !lEnd) return;
    let cur = new Date(lStart + 'T00:00:00');
    const endD = new Date(lEnd + 'T00:00:00');
    if (isNaN(cur.getTime()) || isNaN(endD.getTime())) {
      if (cycleFilterFn(lStart) && !leavesByDate.has(lStart)) leavesByDate.set(lStart, l);
      return;
    }
    while (cur <= endD) {
      const cy = cur.getFullYear();
      const cm = String(cur.getMonth() + 1).padStart(2, '0');
      const cd = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${cy}-${cm}-${cd}`;
      if (cycleFilterFn(dateStr)) {
        // الأولوية للأحدث أو الممنوح إدارياً: لا نكتب فوق الإجازة الأحدث/المعتمدة إدارياً
        if (!leavesByDate.has(dateStr)) {
          leavesByDate.set(dateStr, l);
        }
      }
      cur.setDate(cur.getDate() + 1);
    }
  });

  // حساب معدلات الأجر المعتمدة بدقة عبر المحرك المركزي calculateRatesAndSalaries
  const targetBranchDetails = selectedBranchId
    ? (emp.branchesDetails?.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId, branchId: selectedBranchId })) || null)
    : (emp.branchesDetails?.[0] || null);
  const { salary: baseSalary } = resolveEffectiveBranchSalary(targetBranchDetails, emp);
  const workHoursPerDay = targetBranchDetails ? (parseFloat(targetBranchDetails.workHoursPerDay) || 8) : (parseFloat(emp.workHoursPerDay) || 8);
  const workDaysPerMonth = targetBranchDetails ? (parseFloat(targetBranchDetails.workDaysPerMonth) || 26) : (parseFloat(emp.workDaysPerMonth) || 26);
  const breakHours = targetBranchDetails ? (parseFloat(targetBranchDetails.breakHours) || 0) : (parseFloat(emp.breakHours) || 0);

  const rates = calculateRatesAndSalaries({
    salaryInput: baseSalary,
    workHoursPerDay,
    workDaysPerMonth,
    breakHours
  });

  const hourlyRate = (passedHourlyRate !== null && passedHourlyRate !== undefined && passedHourlyRate > 0)
    ? parseFloat(passedHourlyRate)
    : (targetBranchDetails?.hourlyRateOverride || emp.hourlyRateOverride || rates.hourlyRate || 0);

  const dailyRate = (passedDailyRate !== null && passedDailyRate !== undefined && passedDailyRate > 0)
    ? parseFloat(passedDailyRate)
    : (rates.dailyRate || (hourlyRate * workHoursPerDay));

  // تحضير بيانات الراتب الثابت الأساسي لكل فرع (إن وجد) مع مطابقة انتدابات الأجر الصريح في كلا الوضعين
  const findCycleExplicitRateSecondment = (targetBranchRef) => {
    if (!targetBranchRef) return { matchingSec: null, explicitRate: 0 };
    const matches = (pState?.secondments || []).filter((sec) => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
      const matchEmp = String(sec.employeeId) === empIdStr || (empCodeStr && String(sec.employeeCode) === empCodeStr);
      if (!matchEmp) return false;
      if (!isBranchMatch(sec.targetBranchId, { id: targetBranchRef, branchId: targetBranchRef })) return false;
      const st = String(sec.status || '').toUpperCase();
      if (st !== 'ACTIVE' && st !== 'RECALLED' && st !== 'EXPIRED') return false;
      const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
      const effEnd = sec.endDate ? String(sec.endDate).slice(0, 10) : (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
      if (cycleDates.length > 0) {
        return cycleDates.some((d) => (!sDate || d >= sDate) && d <= effEnd);
      }
      if (cycleStart && cycleEnd) {
        return (!sDate || sDate <= cycleEnd) && effEnd >= cycleStart;
      }
      return true;
    });
    const explicitSec = matches.find((sec) => (parseFloat(sec.monthlyHourlyRate) || parseFloat(sec.hourlyRate) || 0) > 0) || null;
    const matchingSec = explicitSec || matches[0] || null;
    const explicitRate = explicitSec ? (parseFloat(explicitSec.monthlyHourlyRate) || parseFloat(explicitSec.hourlyRate) || 0) : 0;
    return { matchingSec, explicitRate };
  };

  const timelineBranches = [];
  if (selectedBranchId) {
    const bd = emp.branchesDetails?.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId, branchId: selectedBranchId }))
      || emp.archivedBranchesDetails?.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId, branchId: selectedBranchId }))
      || null;
    const { matchingSec, explicitRate } = findCycleExplicitRateSecondment(selectedBranchId);
    const homeBd = (Array.isArray(emp.branchesDetails) && emp.branchesDetails[0]) || null;
    if (explicitRate > 0) {
      timelineBranches.push({ branchId: selectedBranchId, wageMode: 'monthly_hourly', fixedSalaryConfig: null, hourlyRateOverride: explicitRate });
    } else if (bd) {
      timelineBranches.push(bd);
    } else if (matchingSec && homeBd) {
      timelineBranches.push({ ...homeBd, branchId: selectedBranchId });
    } else {
      timelineBranches.push({ branchId: selectedBranchId });
    }
  } else {
    if (Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 0) {
      emp.branchesDetails.forEach((b) => {
        const { explicitRate } = findCycleExplicitRateSecondment(b?.branchId);
        if (explicitRate > 0) {
          timelineBranches.push({
            ...b,
            wageMode: 'monthly_hourly',
            fixedSalaryConfig: null,
            hourlyRateOverride: explicitRate
          });
        } else {
          timelineBranches.push(b);
        }
      });
    } else {
      const primaryBId = emp.branchId || 'main';
      const { explicitRate } = findCycleExplicitRateSecondment(primaryBId);
      timelineBranches.push(
        explicitRate > 0
          ? { branchId: primaryBId, wageMode: 'monthly_hourly', fixedSalaryConfig: null, hourlyRateOverride: explicitRate }
          : { branchId: primaryBId }
      );
    }
    rawEmpShifts.forEach((s) => {
      if (s?.branchId && !timelineBranches.some((b) => isBranchMatch(b.branchId, { id: s.branchId, branchName: s.branchName }))) {
        const { explicitRate } = findCycleExplicitRateSecondment(s.branchId);
        timelineBranches.push(
          explicitRate > 0
            ? { branchId: s.branchId, wageMode: 'monthly_hourly', fixedSalaryConfig: null, hourlyRateOverride: explicitRate, _isRoamingTimeline: true }
            : { branchId: s.branchId, _isRoamingTimeline: true }
        );
      }
    });
    (pState?.secondments || []).forEach((sec) => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer' || !sec.targetBranchId) return;
      if (timelineBranches.some((b) => isBranchMatch(b.branchId, { id: sec.targetBranchId, branchId: sec.targetBranchId }))) return;
      const { matchingSec, explicitRate } = findCycleExplicitRateSecondment(sec.targetBranchId);
      if (matchingSec && explicitRate > 0) {
        timelineBranches.push({
          branchId: sec.targetBranchId,
          wageMode: 'monthly_hourly',
          fixedSalaryConfig: null,
          hourlyRateOverride: explicitRate,
          _isRoamingTimeline: true
        });
      }
    });
  }

  const branchTermDate = selectedBranchId
    ? (timelineBranches.find((b) => isBranchMatch(b.branchId, { id: selectedBranchId, branchId: selectedBranchId }))?.terminationDate || '')
    : '';
  const termDate = branchTermDate ? String(branchTermDate).slice(0, 10) : empTermDate;

  const empRostersForTimeline = partition
    ? getPartitionedEmpItems(partition.rostersByEmp, emp, empIdStr)
    : (pState.rosters || []).filter((r) => r && (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)));

  const fixedCycleByBranchId = new Map();
  let hasFixedBranch = false;
  let hasMonthlyBranch = false;
  let primaryFixedCycle = null;

  const orderedTimelineBranches = [
    ...timelineBranches.filter((b) => !b._isRoamingTimeline),
    ...timelineBranches.filter((b) => b._isRoamingTimeline)
  ];
  let timelinePrimaryRemainingCap = 0;

  orderedTimelineBranches.forEach((b) => {
    const bId = b.branchId || emp.branchId || 'main';
    const bObj = { id: bId, branchId: bId, branchName: b.branchName };
    const bPolicy = b.hourlyRateOverride
      ? { wageMode: 'monthly_hourly' }
      : resolveEffectiveWagePolicy(emp, b, month);

    if (bPolicy.wageMode === 'fixed_salary') {
      const isSecOverlay = Boolean(!selectedBranchId && hasFixedBranch && b._isRoamingTimeline);
      hasFixedBranch = true;
      const isPrim = isBranchMatch(emp.branchId || timelineBranches[0]?.branchId, bObj);
      const otherDates = new Set();
      allShifts.forEach((s) => {
        if (!s || !s.date || isCancelledOrRejectedShift(s, { keepRejectedPhoto: true })) return;
        const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && (String(s.employeeId) === empCodeStr || String(s.employeeCode) === empCodeStr));
        if (!matchEmp || !cycleFilterFn(s.date)) return;
        const belongsHere = s.branchId ? isBranchMatch(s.branchId, bObj) : isPrim;
        if (!belongsHere) otherDates.add(String(s.date).slice(0, 10));
      });
      empRostersForTimeline.forEach((r) => {
        if (!r || (r.status && r.status !== 'approved' && !r.adminApproved)) return;
        if (month && r.month && String(r.month).slice(0, 7) !== String(month).slice(0, 7)) return;
        const schedMap = r.schedule || r.dailySchedule || r.days;
        if (!schedMap || typeof schedMap !== 'object') return;
        cycleDates.forEach((d) => {
          const item = schedMap[d] || schedMap[arabicWeekday(d)];
          if (!item || isOffDayItem(item) || isNoShiftDayItem(item) || item.isOtherBranchShift) return;
          const itemBranch = item.branchId || r.branchId;
          if (itemBranch && !isBranchMatch(itemBranch, bObj)) otherDates.add(d);
        });
      });

      const fixedRes = computeFixedSalaryBranchCycle({
        emp,
        branchDetail: b,
        monthStr: month,
        cycleDates,
        todayStr: today,
        shifts: allShifts,
        requests: pState.requests,
        lateIncidents: pState.lateIncidents,
        state: pState,
        otherBranchActiveDates: otherDates,
        isSecondaryOverlay: isSecOverlay,
        remainingFixedCap: isSecOverlay ? timelinePrimaryRemainingCap : null
      });
      if (!isSecOverlay) {
        timelinePrimaryRemainingCap = round2(
          timelinePrimaryRemainingCap + Math.max(0, round2(fixedRes.monthlySalary - fixedRes.baseEarnings))
        );
      } else {
        timelinePrimaryRemainingCap = Math.max(0, round2(timelinePrimaryRemainingCap - fixedRes.baseEarnings));
      }
      fixedCycleByBranchId.set(String(bId), fixedRes);
      if ((!primaryFixedCycle && !isSecOverlay) || (isPrim && !isSecOverlay)) primaryFixedCycle = fixedRes;
    } else {
      hasMonthlyBranch = true;
    }
  });

  const resolveFixedCycleForBranch = (bIdCandidate) => {
    if (!hasFixedBranch) return null;
    if (bIdCandidate) {
      for (const [key, val] of fixedCycleByBranchId.entries()) {
        if (isBranchMatch(bIdCandidate, { id: key, branchId: key })) return val;
      }
      return null;
    }
    if (selectedBranchId) {
      for (const [key, val] of fixedCycleByBranchId.entries()) {
        if (isBranchMatch(selectedBranchId, { id: key, branchId: key })) return val;
      }
      return null;
    }
    return !hasMonthlyBranch ? primaryFixedCycle : null;
  };

  const resolveFixedCycleForUnworkedDay = (dateStr, daySched, dayLeave) => {
    if (!hasFixedBranch) return null;
    if (selectedBranchId) return resolveFixedCycleForBranch(selectedBranchId);

    if (daySched?.branchId && !daySched.isOtherBranchShift && !daySched.isFallback) {
      const bySchedBranch = resolveFixedCycleForBranch(daySched.branchId);
      if (bySchedBranch) return bySchedBranch;
      // Scheduled on a monthly_hourly branch -> let monthly_hourly handle it
      return null;
    }

    let scheduledMonthlyBranch = false;
    for (let i = 0; i < empRostersForTimeline.length; i++) {
      const r = empRostersForTimeline[i];
      if (!r || (r.status && r.status !== 'approved' && !r.adminApproved)) continue;
      if (month && r.month && String(r.month).slice(0, 7) !== String(month).slice(0, 7)) continue;
      const schedMap = r.schedule || r.dailySchedule || r.days;
      if (!schedMap || typeof schedMap !== 'object') continue;
      const item = schedMap[dateStr] || schedMap[arabicWeekday(dateStr)];
      if (!item || isOffDayItem(item) || isNoShiftDayItem(item) || item.isOtherBranchShift) continue;
      const itemBranch = item.branchId || r.branchId;
      if (itemBranch) {
        const matchedFixed = resolveFixedCycleForBranch(itemBranch);
        if (matchedFixed) return matchedFixed;
        scheduledMonthlyBranch = true;
      }
    }
    if (scheduledMonthlyBranch) return null;

    const isLeaveBranchSpecific = Boolean(
      dayLeave &&
      (dayLeave.isSingleBranchOnly || dayLeave.leaveScope === 'branch_only' || (dayLeave.branchId && dayLeave.branchId !== 'all' && dayLeave.leaveScope !== 'all_branches'))
    );
    if (isLeaveBranchSpecific) {
      return resolveFixedCycleForBranch(dayLeave.branchId);
    }
    if (dayLeave?.branchId && dayLeave.branchId !== 'all') {
      const byLeaveBranch = resolveFixedCycleForBranch(dayLeave.branchId);
      if (byLeaveBranch) return byLeaveBranch;
    }

    const candidates = [];
    if (primaryFixedCycle) candidates.push(primaryFixedCycle);
    for (const val of fixedCycleByBranchId.values()) {
      if (val && val !== primaryFixedCycle) candidates.push(val);
    }

    for (const fCycle of candidates) {
      const row = fCycle?.dailyBreakdownByDate?.[dateStr];
      if (row && !row.isOtherBranch && !row.isNoShift) {
        return fCycle;
      }
    }

    return !hasMonthlyBranch ? (primaryFixedCycle || candidates[0] || null) : null;
  };

  let fixedBaseEarningsTotal = 0;
  let fixedAccomplishedWorkDaysCount = 0;
  let fixedAbsenceDeductionTotal = 0;
  let fixedUnpaidLeaveDeductionTotal = 0;
  let fixedHoursDeficitDaysCount = 0;
  let fixedHoursDeficitDeductionTotal = 0;
  let fixedPendingHoursApprovalDaysCount = 0;
  let fixedStrictLateMinutesTotal = 0;
  let fixedStrictEarlyMinutesTotal = 0;
  let fixedStrictTimeDeductionTotal = 0;
  let fixedTieredLateDeductionTotal = 0;
  let fixedLateDeductionTotal = 0;

  fixedCycleByBranchId.forEach((fRes) => {
    fixedBaseEarningsTotal = round2(fixedBaseEarningsTotal + fRes.baseEarnings);
    fixedAccomplishedWorkDaysCount += fRes.accomplishedWorkDaysCount;
    fixedAbsenceDeductionTotal = round2(fixedAbsenceDeductionTotal + fRes.absenceDeduction);
    fixedUnpaidLeaveDeductionTotal = round2(fixedUnpaidLeaveDeductionTotal + fRes.unpaidLeaveDeduction);
    fixedHoursDeficitDaysCount += fRes.hoursDeficitDaysCount;
    fixedHoursDeficitDeductionTotal = round2(fixedHoursDeficitDeductionTotal + fRes.fixedHoursDeficitDeduction);
    fixedPendingHoursApprovalDaysCount += fRes.pendingHoursApprovalDaysCount;
    fixedStrictLateMinutesTotal += fRes.fixedStrictLateMinutes;
    fixedStrictEarlyMinutesTotal += fRes.fixedStrictEarlyMinutes;
    fixedStrictTimeDeductionTotal = round2(fixedStrictTimeDeductionTotal + fRes.fixedStrictTimeDeduction);
    fixedTieredLateDeductionTotal = round2(fixedTieredLateDeductionTotal + fRes.tieredLateDeduction);
    fixedLateDeductionTotal = round2(fixedLateDeductionTotal + fRes.lateDeduction);
  });

  // إحصائيات الدورة
  const stats = {
    wageMode: hasFixedBranch && hasMonthlyBranch ? 'mixed' : (hasFixedBranch ? 'fixed_salary' : 'monthly_hourly'),
    fixedLogicType: hasFixedBranch && primaryFixedCycle ? primaryFixedCycle.logicType : null,
    totalDays: cycleDates.length,
    workedShiftsCount: 0,
    restDaysCount: 0,
    restDaysWorkCount: 0,
    noShiftDaysCount: 0,
    leavesCount: 0,
    unpaidLeavesCount: 0,
    paidLeavesCount: 0,
    absenceDaysCount: 0,
    pendingDaysCount: 0,
    totalRegularHours: 0,
    totalOvertimeHours: 0,
    totalPayableHours: 0,
    homeBranchRegularHours: 0,
    homeBranchOvertimeHours: 0,
    secondmentRegularHours: 0,
    secondmentOvertimeHours: 0,
    secondmentShiftsCount: 0,
    totalSecondmentAllowance: 0,
    accomplishedWorkDaysCount: fixedAccomplishedWorkDaysCount,
    baseEarnings: fixedBaseEarningsTotal,
    absenceDeduction: fixedAbsenceDeductionTotal,
    unpaidLeaveDeduction: fixedUnpaidLeaveDeductionTotal,
    hoursDeficitDaysCount: fixedHoursDeficitDaysCount,
    fixedHoursDeficitDeduction: fixedHoursDeficitDeductionTotal,
    pendingHoursApprovalDaysCount: fixedPendingHoursApprovalDaysCount,
    fixedStrictLateMinutes: fixedStrictLateMinutesTotal,
    fixedStrictEarlyMinutes: fixedStrictEarlyMinutesTotal,
    fixedStrictTimeDeduction: fixedStrictTimeDeductionTotal,
    tieredLateDeduction: fixedTieredLateDeductionTotal,
    lateDeduction: fixedLateDeductionTotal
  };

  const timelineRows = [];

  // تسريع فائق: جلب الجدول الشهري المعتمد للموظف مسبقاً لمنع البحث المتكرر O(30 * N)
  const preResolvedRoster = getResolvedEmployeeRoster(emp, selectedBranchId, month, pState);

  // 4. البناء المتسلسل الدقيق لكل يوم من اليوم #1 حتى نهاية الدورة
  cycleDates.forEach((dateStr, index) => {
    const seq = index + 1;
    const dayName = arabicWeekday(dateStr);
    const daySched = getEmployeeDaySchedule(emp.id, dateStr, pState, selectedBranchId) || preResolvedRoster?.schedule?.[dateStr] || null;

    // فحص الراحة المجدولة و"ليس له وردية" (بدون اعتماد جدول شهري يصبح اليوم افتراضياً ليس له وردية لغير المرن)
    // 🛡️ استبعاد أيام العمل في فرع آخر (isOtherBranchShift) من اعتبارها راحة أسبوعية مجدولة
    const isFlexEmpTimeline = Boolean(
      emp.noMonthlySchedule || emp.isVariableHours || emp.variableHours ||
      emp.hasNoRoster || emp.scheduleType === 'flexible' || emp.scheduleType === 'variable'
    );
    const hasApprovedMonthlyRoster = Boolean(preResolvedRoster && !preResolvedRoster.isFallback);
    let isOtherBranchSched = Boolean(daySched?.isOtherBranchShift);
    const isUnscheduledDefaultNoShift = Boolean(!daySched && !isFlexEmpTimeline && !hasApprovedMonthlyRoster);
    let isScheduledNoShift = Boolean(
      (daySched && isNoShiftDayItem(daySched) && !daySched.isPreHire) ||
      isUnscheduledDefaultNoShift
    );
    let isScheduledOff = false;
    if (daySched) {
      isScheduledOff = Boolean(!isScheduledNoShift && isOffDayItem(daySched) && !isOtherBranchSched && !daySched.isPreHire);
    } else if (isFlexEmpTimeline) {
      isScheduledOff = Boolean(
        (Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا'))) ||
        (Array.isArray(emp.weekly_off_days) && emp.weekly_off_days.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا'))) ||
        (Array.isArray(emp.offDays) && emp.offDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا')))
      );
    }

    const dayShifts = shiftsByDate.get(dateStr);
    const dayLeave = leavesByDate.get(dateStr);

    const dayFixedCycle = resolveFixedCycleForUnworkedDay(dateStr, daySched, dayLeave);
    const dayFixedRow = dayFixedCycle?.dailyBreakdownByDate?.[dateStr] || null;

    if (dayFixedRow) {
      isScheduledOff = Boolean(dayFixedRow.isScheduledOff);
      isScheduledNoShift = Boolean(dayFixedRow.isNoShift);
    }

    // حالة 1: وجود وردية عمل فعلية مسجلة
    if (dayShifts && dayShifts.length > 0) {
      // نأخذ الوردية الأساسية أو ندمج
      dayShifts.forEach((s, shiftIdx) => {
        const isRejectedPhoto = Boolean(s.isRejectedPhoto || s.status === 'rejected_photo' || (typeof s.statusLabel === 'string' && s.statusLabel.includes('رفض الصورة')));
        const hasPerm = isApprovedPermissionForDate(emp.id, s.date, pState);
        const shiftMetrics = getShiftHoursMetrics(s, pState);
        const effHours = isRejectedPhoto ? 0 : Math.round(((shiftMetrics.regularHours || 0) + (shiftMetrics.permissionHours || 0)) * 100) / 100;

        // 🛡️ احتساب سعر الساعة الفعلي الدقيق للوردية وفق فرعها الفعلي وتاريخها
        const bId = s.branchId || selectedBranchId || emp.branchId;
        const shiftFixedCycle = resolveFixedCycleForBranch(bId);
        const shiftFixedRow = shiftFixedCycle?.dailyBreakdownByDate?.[dateStr] || null;
        const isFixedLogic1 = shiftFixedCycle?.logicType === 'fixed_full';
        const shiftBranchSched = (s.branchId && (!selectedBranchId || !isBranchMatch(s.branchId, { id: selectedBranchId })))
          ? (getEmployeeDaySchedule(emp.id, dateStr, pState, s.branchId) || daySched)
          : daySched;
        const shiftIsScheduledOff = Boolean(
          shiftFixedRow
            ? shiftFixedRow.isScheduledOff
            : (shiftBranchSched
              ? (!isNoShiftDayItem(shiftBranchSched) && !shiftBranchSched.isPreHire && (isOffDayItem(shiftBranchSched) || shiftBranchSched.isRestInTargetBranch === true))
              : isScheduledOff)
        );
        const shiftIsScheduledNoShift = Boolean(
          shiftFixedRow
            ? shiftFixedRow.isNoShift
            : (shiftBranchSched ? (isNoShiftDayItem(shiftBranchSched) && !shiftBranchSched.isPreHire) : isScheduledNoShift)
        );

        let otHours = isFixedLogic1 ? 0 : shiftMetrics.overtimeHours;
        let isOtApproved = isFixedLogic1 ? false : shiftMetrics.isOvertimeApproved;
        let otStatus = isFixedLogic1 ? 'none' : shiftMetrics.overtimeStatus;
        if (
          !isFixedLogic1 &&
          shiftFixedCycle &&
          shiftFixedRow &&
          dayShifts.length === 1 &&
          otHours === 0 &&
          (shiftFixedRow.approvedOtHours > 0 || shiftFixedRow.pendingOtHours > 0)
        ) {
          if (shiftFixedRow.approvedOtHours > 0) {
            otHours = shiftFixedRow.approvedOtHours;
            isOtApproved = true;
            otStatus = 'approved';
          } else {
            otHours = shiftFixedRow.pendingOtHours;
            isOtApproved = false;
            otStatus = 'pending';
          }
        }
        const totalShiftHours = isRejectedPhoto
          ? 0
          : (isFixedLogic1 ? effHours : (isOtApproved ? Math.round((effHours + otHours) * 100) / 100 : effHours));

        const bRates = getAuthoritativeEmployeeRates(emp, bId, pState, s.date);

        // فحص ما إذا كانت الوردية تمت خلال فترة انتداب
        const matchingSec = (state?.secondments || []).find(sec => {
          if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
          const matchEmp = (String(sec.employeeId) === String(emp.id) || (emp.code && String(sec.employeeCode) === String(emp.code)));
          if (!matchEmp) return false;
          if (!isBranchMatch(sec.targetBranchId, { id: bId, branchId: bId })) return false;
          const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
          const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : null);
          if (sDate && dateStr < sDate) return false;
          if (effEnd && dateStr > effEnd) return false;
          return sec.status === 'ACTIVE' || sec.status === 'RECALLED' || sec.status === 'EXPIRED';
        });

        const isSecondment = Boolean(bRates.isSecondment || matchingSec);
        const secondmentBranchName = matchingSec?.targetBranchName || (isSecondment ? bRates.branchName : '');
        const shiftRate = shiftFixedCycle
          ? (shiftFixedCycle.hourlyRate || bRates.hourlyRate || hourlyRate)
          : (bRates.hourlyRate > 0 ? bRates.hourlyRate : hourlyRate);
        const dailyEarnedBase = shiftFixedCycle && shiftIdx === 0 && !isRejectedPhoto
          ? (shiftFixedRow?.earnedBase ?? shiftFixedCycle.dailyRate ?? 0)
          : 0;
        const shiftOtEarnings = (!isRejectedPhoto && isOtApproved && !isFixedLogic1)
          ? round2(otHours * shiftRate)
          : 0;
        const shiftEarnings = shiftFixedCycle
          ? round2(dailyEarnedBase + shiftOtEarnings)
          : Math.round(totalShiftHours * shiftRate * 100) / 100;
        const isSwapped = Boolean((shiftBranchSched || daySched)?.isSwapped);
        const isNoShiftDayWork = Boolean(!shiftIsScheduledOff && (shiftMetrics.isNoShiftDayWork || shiftIsScheduledNoShift) && !isRejectedPhoto);

        stats.workedShiftsCount += 1;
        if (shiftIsScheduledOff) {
          stats.restDaysWorkCount += 1;
        }
        stats.totalRegularHours += effHours;
        if (isOtApproved && !isFixedLogic1) {
          stats.totalOvertimeHours += otHours;
        }
        stats.totalPayableHours += totalShiftHours;

        if (isSecondment) {
          stats.secondmentShiftsCount += 1;
          stats.secondmentRegularHours += effHours;
          if (isOtApproved && !isFixedLogic1) stats.secondmentOvertimeHours += otHours;
        } else {
          stats.homeBranchRegularHours += effHours;
          if (isOtApproved && !isFixedLogic1) stats.homeBranchOvertimeHours += otHours;
        }

        let typeLabel = 'وردية عمل عادية';
        if (isSecondment) {
          const bName = secondmentBranchName || s.branchName || bRates.branchName || 'فرع الانتداب';
          typeLabel = shiftIsScheduledOff
            ? `🔄 وردية انتداب في يوم راحة (فرع ${bName})`
            : isNoShiftDayWork
              ? `🔄 وردية انتداب — حضور في يوم بدون وردية (فرع ${bName})`
              : `🔄 وردية انتداب (فرع ${bName})`;
        } else if (shiftIsScheduledOff) {
          typeLabel = isFixedLogic1
            ? 'وردية في يوم راحة أسبوعية (راتب ثابت كامل)'
            : 'وردية في يوم راحة أسبوعية (إضافي معتمد)';
        } else if (isNoShiftDayWork) {
          typeLabel = '⚠️ حضور في يوم بدون وردية';
        } else if (isSwapped) {
          typeLabel = `وردية متبدلة ${(shiftBranchSched || daySched)?.swappedWithName ? `(مع ${(shiftBranchSched || daySched).swappedWithName})` : ''}`;
        }

        let statusLabel = typeLabel;
        let financialStatus = isRejectedPhoto ? '0.00 ج.م (رفض الصورة)' : `+${fmt(shiftEarnings)} ج.م`;
        let effectLabel = financialStatus;
        let effectColor = isRejectedPhoto ? '#dc2626' : (isSecondment ? '#1d4ed8' : (isNoShiftDayWork ? '#b45309' : '#0f766e'));
        let reasonText = shiftIsScheduledOff
          ? (isFixedLogic1 ? 'نظام الراتب الثابت الكامل — لا يُحتسب إضافي' : 'عمل خلال يوم راحة أسبوعية مجدولة - احتساب الساعات كإضافي معتمد')
          : isNoShiftDayWork
            ? '⚠️ حضور في يوم بدون وردية — احتساب ساعات العمل الفعلي كساعات عمل عادية أساسية بسعر الساعة المعتاد'
            : (s.notes || s.details || '');

        let fixedRowMeta = {};
        if (shiftFixedCycle) {
          const rEarnedBase = shiftIdx === 0 ? dailyEarnedBase : 0;
          const rDeficitDed = shiftIdx === 0 ? (shiftFixedRow?.hoursDeficitDeduction || 0) : 0;
          const rStrictLate = shiftIdx === 0 ? (shiftFixedRow?.strictLateMinutes || 0) : 0;
          const rStrictEarly = shiftIdx === 0 ? (shiftFixedRow?.strictEarlyMinutes || 0) : 0;
          const rStrictDed = shiftIdx === 0 ? (shiftFixedRow?.strictTimeDeduction || 0) : 0;
          const rTieredDed = shiftIdx === 0 ? (shiftFixedRow?.tieredLateDeduction || 0) : 0;
          const rTieredMins = shiftIdx === 0 ? (shiftFixedRow?.tieredLateMinutes || 0) : 0;
          const rDailyDed = shiftIdx === 0 ? (shiftFixedRow?.totalDayDeduction || 0) : 0;

          fixedRowMeta = {
            wageMode: 'fixed_salary',
            fixedLogicType: shiftFixedCycle.logicType,
            earnedBase: rEarnedBase,
            requiredHours: shiftFixedRow?.requiredHours || 0,
            actualWorkedHours: shiftFixedRow?.actualWorkedHours ?? effHours,
            hoursDeficitStatus: shiftFixedRow?.hoursDeficitStatus || 'none',
            hoursDeficitReason: shiftFixedRow?.hoursDeficitReason || null,
            hoursDeficitDeduction: rDeficitDed,
            strictLateMinutes: rStrictLate,
            strictEarlyMinutes: rStrictEarly,
            strictTimeDeduction: rStrictDed,
            tieredLateDeduction: rTieredDed,
            tieredLateMinutes: rTieredMins,
            permissionStatus: shiftFixedRow?.permissionStatus || 'none',
            dailyDeduction: rDailyDed
          };

          if (shiftFixedCycle.logicType === 'fixed_punch_day' && shiftIdx === 0 && shiftFixedRow) {
            if (shiftFixedRow.hoursDeficitStatus === 'rejected') {
              statusLabel = `⚠️ ${FIXED_HOURS_DEFICIT_REJECTION_REASON}`;
              typeLabel = statusLabel;
              financialStatus = `-${fmt(rDeficitDed)} ج.م — ${FIXED_HOURS_DEFICIT_REJECTION_REASON}`;
              effectLabel = `-${fmt(rDeficitDed)} ج.م (${FIXED_HOURS_DEFICIT_REJECTION_REASON})`;
              effectColor = '#dc2626';
              reasonText = FIXED_HOURS_DEFICIT_REJECTION_REASON;
            } else if (shiftFixedRow.hoursDeficitStatus === 'pending') {
              statusLabel = `⏳ ${shiftFixedRow.hoursDeficitReason}`;
              typeLabel = statusLabel;
              financialStatus = `موقوف مؤقتاً (-${fmt(rDeficitDed)} ج.م) — ${shiftFixedRow.hoursDeficitReason}`;
              effectLabel = `⏳ -${fmt(rDeficitDed)} ج.م`;
              effectColor = '#d97706';
              reasonText = shiftFixedRow.hoursDeficitReason;
            } else if (shiftFixedRow.hoursDeficitStatus === 'approved') {
              statusLabel = '✅ حضور معتمد (تجاوز نقص الساعات)';
              reasonText = 'تمت الموافقة الإدارية على استحقاق أجر اليوم رغم نقص الساعات';
            }
          } else if (shiftFixedCycle.logicType === 'fixed_actual_strict' && shiftIdx === 0 && shiftFixedRow && (rStrictDed > 0 || rTieredDed > 0)) {
            const parts = [];
            if (rStrictLate > 0) parts.push(`تأخير ${rStrictLate} د`);
            if (rStrictEarly > 0) parts.push(`خروج مبكر ${rStrictEarly} د`);
            if (rStrictDed > 0) parts.push(`خصم التزام -${fmt(rStrictDed)} ج.م`);
            if (rTieredDed > 0) parts.push(`لائحة تأخير -${fmt(rTieredDed)} ج.م`);
            const detailStr = parts.join(' • ');
            financialStatus = `+${fmt(shiftEarnings)} ج.م | خصم: -${fmt(rDailyDed)} ج.م (${detailStr})`;
            effectLabel = `+${fmt(shiftEarnings)} ج.م (-${fmt(rDailyDed)} ج.م)`;
            effectColor = '#b45309';
            reasonText = detailStr || reasonText;
          }
        }

        timelineRows.push({
          id: `shift_${s.id || s.date}_${shiftIdx}`,
          seq,
          date: dateStr,
          dayName,
          type: 'shift',
          isRestDayWork: shiftIsScheduledOff,
          isNoShiftDayWork,
          isSwapped,
          swappedWithName: daySched?.swappedWithName || null,
          hasPerm,
          isRejectedPhoto,
          isSecondment,
          targetBranchName: secondmentBranchName || s.branchName || bRates.branchName || null,
          branchName: s.branchName || bRates.branchName || null,
          branchId: bId,
          shiftRate,
          hourlyRate: shiftRate,
          secondmentHourlyRate: isSecondment ? shiftRate : null,
          secondmentAllowance: matchingSec ? (parseFloat(matchingSec.secondmentAllowance || matchingSec.allowance) || 0) : 0,
          timeIn: s.timeIn || '—',
          timeOut: s.timeOut || '—',
          breakHours: parseFloat(s.breakHours) || 0,
          regularHours: effHours,
          effHours: effHours,
          overtimeHours: otHours,
          otHours: otHours,
          isOtApproved,
          otStatus,
          rejectedOtHours: isFixedLogic1 ? 0 : (parseFloat(s.rejectedOvertimeHours || 0) || 0),
          totalHours: totalShiftHours,
          totalShiftHours: totalShiftHours,
          earnings: isRejectedPhoto ? 0 : shiftEarnings,
          typeLabel,
          statusLabel,
          financialStatus,
          effectLabel,
          effectColor,
          reason: reasonText,
          ...fixedRowMeta,
          shiftObj: s,
          daySched
        });
      });
      return;
    }

    // حالة 1.5: أيام خارج التعاقد بعد تاريخ انتهاء الخدمة/الاستقالة (للراتب الثابت)
    const effDayHireDate = daySched?.branchId ? resolveEffectiveBranchHireDate(emp, daySched.branchId) : hireDate;
    if (
      dayFixedCycle &&
      !(effDayHireDate && dateStr < effDayHireDate) &&
      !daySched?.isPreHire &&
      (dayFixedRow?.status === 'out_of_contract' || (termDate && dateStr > termDate))
    ) {
      timelineRows.push({
        id: `out_of_contract_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'out_of_contract',
        wageMode: 'fixed_salary',
        fixedLogicType: dayFixedCycle.logicType,
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        earnedBase: 0,
        dailyDeduction: 0,
        typeLabel: 'خارج الخدمة (بعد تاريخ انتهاء التعاقد)',
        statusLabel: 'خارج الخدمة (بعد تاريخ انتهاء التعاقد)',
        financialStatus: 'غير مدفوعة (خارج نطاق التعاقد)',
        effectLabel: 'غير مدفوعة (خارج نطاق التعاقد)',
        effectColor: '#64748b',
        reason: termDate
          ? `يوم يقع بعد تاريخ انتهاء التعاقد/الاستقالة (${termDate})`
          : 'يوم خارج نطاق التعاقد الفعلي في الدورة',
        daySched
      });
      return;
    }

    // حالة 2: وجود إجازة رسمية معتمدة (سنوية / مرضية / بدون أجر)
    if (dayLeave) {
      const isWeeklyRest = dayLeave.leaveType === 'weekly_rest' || dayLeave.type === 'weekly_rest';
      const isUnpaidRaw = !isWeeklyRest && (dayLeave.leaveType === 'unpaid' || dayLeave.type === 'unpaid_leave' || dayLeave.isUnpaid === true);
      const isFixedFullIgnoreLeaves = Boolean(dayFixedCycle?.logicType === 'fixed_full' && dayFixedCycle?.countLeavesInFixedFull === false);
      const isUnpaid = isFixedFullIgnoreLeaves ? false : isUnpaidRaw;
      const isSick = !isWeeklyRest && (dayLeave.leaveType === 'sick' || dayLeave.type === 'sick_leave');
      const isAnnual = !isWeeklyRest && !isUnpaid && !isSick;

      stats.leavesCount += 1;
      if (isUnpaid) {
        stats.unpaidLeavesCount += 1;
      } else {
        stats.paidLeavesCount += 1;
      }

      const dayHours = isUnpaid ? 0 : (parseFloat(workHoursPerDay || daySched?.hours || daySched?.netHours) || 8);
      const dayEarnings = isUnpaid
        ? 0
        : (dayFixedRow ? dayFixedRow.earnedBase : (dailyRate > 0 ? dailyRate : Math.round(dayHours * hourlyRate * 100) / 100));

      if (!isUnpaid) {
        stats.totalRegularHours += dayHours;
        stats.totalPayableHours += dayHours;
        stats.paidLeavesHours = (stats.paidLeavesHours || 0) + dayHours;
        stats.paidLeavesEarnings = Math.round(((stats.paidLeavesEarnings || 0) + dayEarnings) * 100) / 100;
      }

      const unpaidFixedDed = (isUnpaid && dayFixedRow) ? dayFixedRow.unpaidLeaveDeduction : 0;
      let typeLabel = isUnpaidRaw && isFixedFullIgnoreLeaves
        ? 'إجازة (المنطق 1: صرف كامل بدون خصم)'
        : (isUnpaid ? 'إجازة بدون أجر' : (isSick ? 'إجازة مرضية معتمدة' : (isWeeklyRest ? 'راحة أسبوعية معتمدة' : 'إجازة سنوية اعتيادية')));
      let financialStatus = isUnpaidRaw && isFixedFullIgnoreLeaves
        ? `يُصرف كامل الأجر (+${fmt(dayEarnings)} ج.م) — عدم احتساب الإجازات مالياً بالمنطق 1 (مُحتسبة من الرصيد)`
        : (isUnpaid
          ? (unpaidFixedDed > 0 ? `غير مدفوعة (خصم يوم: -${fmt(unpaidFixedDed)} ج.م)` : 'غير مدفوعة (لا يُحتسب أجر أو ساعات اليوم)')
          : `مدفوعة الأجر بالكامل (+${fmt(dayEarnings)} ج.م)`);
      let effectColor = isUnpaid ? '#64748b' : (isSick ? '#b45309' : (isWeeklyRest ? '#0284c7' : '#15803d'));
      let effectLabel = isUnpaidRaw && isFixedFullIgnoreLeaves
        ? `+${fmt(dayEarnings)} ج.م (بدون خصم - منطق 1)`
        : (isUnpaid
          ? (unpaidFixedDed > 0 ? `-${fmt(unpaidFixedDed)} ج.م (إجازة بدون أجر)` : 'غير مدفوعة (لا يُحتسب أجر أو ساعات اليوم)')
          : `+${fmt(dayEarnings)} ج.م (مدفوعة)`);
      let reasonText = dayLeave.reason || dayLeave.details || dayLeave.notes || (isAnnual ? 'إجازة سنوية اعتيادية معتمدة' : (isUnpaid ? 'إجازة بدون أجر معتمدة' : 'إجازة مرضية'));

      timelineRows.push({
        id: `leave_${dayLeave.id}_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'leave',
        leaveType: isUnpaid ? 'unpaid' : (isSick ? 'sick' : (isWeeklyRest ? 'weekly_rest' : 'annual')),
        isUnpaid,
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: dayHours,
        effHours: dayHours,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: dayHours,
        totalShiftHours: dayHours,
        earnings: dayEarnings,
        typeLabel,
        statusLabel: typeLabel,
        financialStatus,
        effectLabel,
        effectColor,
        reason: reasonText,
        ...(dayFixedCycle ? {
          wageMode: 'fixed_salary',
          fixedLogicType: dayFixedCycle.logicType,
          earnedBase: dayFixedRow?.earnedBase || 0,
          unpaidLeaveDeduction: unpaidFixedDed,
          dailyDeduction: dayFixedRow?.totalDayDeduction || 0
        } : {}),
        leaveObj: dayLeave,
        daySched
      });
      return;
    }

    // حالة 3: الأيام السابقة لتاريخ التعيين الرسمي الحقيقي (خارج العمل) — بدون الاعتماد على أختام isPreHire القديمة الملوثة
    const scopedHireDate = selectedBranchId
      ? resolveEffectiveBranchHireDate(emp, selectedBranchId)
      : effDayHireDate;
    const isGenuinePreHire = Boolean(
      (scopedHireDate && dateStr < scopedHireDate) ||
      (!scopedHireDate && daySched?.isPreHire)
    );
    if (isGenuinePreHire && dayFixedRow?.status !== 'full_salary_day') {
      timelineRows.push({
        id: `prehire_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'pre_hire',
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        typeLabel: 'خارج العمل (قبل تاريخ التعيين)',
        statusLabel: 'خارج العمل (قبل تاريخ التعيين)',
        financialStatus: 'غير مدفوعة (قبل مباشرة العمل)',
        effectLabel: 'غير مدفوعة (قبل مباشرة العمل)',
        effectColor: '#64748b',
        reason: `يوم يسبق تاريخ التعيين الرسمي ومباشرة العمل (${scopedHireDate || daySched?.hireDate || '—'})`,
        ...(dayFixedCycle ? { wageMode: 'fixed_salary', fixedLogicType: dayFixedCycle.logicType, earnedBase: 0, dailyDeduction: 0 } : {}),
        daySched
      });
      return;
    }

    // حالة 3.5 (أولوية المنطق 1 - التناسب التقويمي الكامل): يوم محسوب بالراتب الثابت الكامل يسبق تصنيف الراحة أو الجدولة بفرع آخر
    if (dayFixedCycle?.logicType === 'fixed_full' && dayFixedRow?.status === 'full_salary_day') {
      const hasOtherBranchNote = Boolean((selectedBranchId && isOtherBranchSched) || dayFixedRow?.isOtherBranch);
      const isRestWithinLogic1 = Boolean(isScheduledOff || dayFixedRow?.isScheduledOff);
      timelineRows.push({
        id: `fixed_full_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'full_salary_day',
        wageMode: 'fixed_salary',
        fixedLogicType: 'fixed_full',
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: dayFixedRow.earnedBase,
        earnedBase: dayFixedRow.earnedBase,
        dailyDeduction: 0,
        typeLabel: isRestWithinLogic1
          ? '✅ راحة مدفوعة (المنطق 1: راتب كامل ثابت)'
          : '✅ يوم محسوب بالراتب الثابت الكامل',
        statusLabel: isRestWithinLogic1
          ? '✅ راحة مدفوعة (المنطق 1: راتب كامل ثابت)'
          : '✅ يوم محسوب بالراتب الثابت الكامل',
        financialStatus: `+${fmt(dayFixedRow.earnedBase)} ج.م (تناسب تقويمي ثابت)`,
        effectLabel: `+${fmt(dayFixedRow.earnedBase)} ج.م`,
        effectColor: '#15803d',
        reason: isRestWithinLogic1
          ? 'نظام الراتب الثابت الكامل — يشمل أيام الراحة الأسبوعية ضمن التناسب التقويمي الكامل'
          : (hasOtherBranchNote
            ? 'نظام الراتب الثابت الكامل — يُصرف بالتناسب التقويمي (مع وجود وردية بفرع آخر)'
            : 'نظام الراتب الثابت الكامل — يُصرف أجر اليوم دون اشتراط بصمة'),
        daySched
      });
      return;
    }

    // حالة 4: راحة أسبوعية مجدولة أو راحة متبدلة معتمدة
    if (isScheduledOff) {
      stats.restDaysCount += 1;
      const isSwapRest = Boolean(daySched && daySched.isSwapped);
      const swapPartner = daySched?.swappedWithName || null;

      timelineRows.push({
        id: `rest_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'rest',
        isSwapped: isSwapRest,
        swappedWithName: swapPartner,
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        typeLabel: isSwapRest ? `راحة متبدلة مع ${swapPartner || 'الزميل'}` : 'راحة أسبوعية مجدولة',
        statusLabel: isSwapRest ? `راحة متبدلة مع ${swapPartner || 'الزميل'}` : 'راحة أسبوعية مجدولة',
        financialStatus: 'مدفوعة (ضمن الراتب الأساسي)',
        effectLabel: 'مدفوعة (ضمن الراتب الأساسي)',
        effectColor: isSwapRest ? '#d97706' : '#0284c7',
        reason: daySched?.swapNote || (emp.noMonthlySchedule ? 'يوم راحة أسبوعية محدد للموظف' : 'يوم راحة أسبوعية مجدولة بالجدول الشهري'),
        ...(dayFixedCycle ? { wageMode: 'fixed_salary', fixedLogicType: dayFixedCycle.logicType, earnedBase: 0, dailyDeduction: 0 } : {}),
        daySched
      });
      return;
    }

    // حالة 4.2: يوم مصنف كـ "ليس له وردية" (لا ساعات مدفوعة ولا غياب)
    if (isScheduledNoShift) {
      stats.noShiftDaysCount += 1;
      const isSwapNoShift = Boolean(daySched && daySched.isSwapped);
      const swapPartner = daySched?.swappedWithName || null;

      timelineRows.push({
        id: `no_shift_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'no_shift',
        isNoShift: true,
        isSwapped: isSwapNoShift,
        swappedWithName: swapPartner,
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        typeLabel: '⏸️ ليس له وردية',
        statusLabel: '⏸️ ليس له وردية',
        financialStatus: 'لا ساعات مدفوعة ولا غياب (0 س / 0.00 ج.م)',
        effectLabel: '0 س / 0.00 ج.م (لا غياب)',
        effectColor: '#475569',
        reason: daySched?.swapNote || (isUnscheduledDefaultNoShift
          ? 'لم يُعتمد جدول شهري لهذا الموظف بعد — يُعامل اليوم افتراضياً كـ (ليس له وردية) بدون ساعات مدفوعة أو غياب'
          : 'يوم مسجل بالجدول الشهري كـ (ليس له وردية) — لا تُحتسب ساعات مدفوعة ولا يُحتسب غياب'),
        ...(dayFixedCycle ? { wageMode: 'fixed_salary', fixedLogicType: dayFixedCycle.logicType, earnedBase: 0, dailyDeduction: 0 } : {}),
        daySched
      });
      return;
    }

    // حالة 4.5: يوم مجدول بفرع آخر عند تصفية فرع محدد (لا يُحسب راحة أسبوعية ولا غياباً عن هذا الفرع)
    if ((selectedBranchId && isOtherBranchSched) || dayFixedRow?.isOtherBranch) {
      const otherLabel = daySched?.label || 'مجدول بفرع آخر';
      timelineRows.push({
        id: `other_branch_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'other_branch',
        isOtherBranchShift: true,
        otherBranchShifts: daySched?.otherBranchShifts || [],
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        typeLabel: otherLabel,
        statusLabel: otherLabel,
        financialStatus: 'مجدول بفرع آخر (لا يُحتسب راحة أو غياباً هنا)',
        effectLabel: 'مجدول بفرع آخر',
        effectColor: '#b45309',
        reason: otherLabel,
        ...(dayFixedCycle ? { wageMode: 'fixed_salary', fixedLogicType: dayFixedCycle.logicType, earnedBase: 0, dailyDeduction: 0 } : {}),
        daySched
      });
      return;
    }

    // حالة 5: يوم عمل مجدول ولكن بدون حضور أو إجازة
    if (dateStr < today || (dayFixedCycle?.logicType === 'fixed_full' && dateStr <= today)) {
      if (dayFixedCycle?.logicType === 'fixed_full' && dayFixedRow?.status === 'full_salary_day') {
        timelineRows.push({
          id: `fixed_full_${dateStr}`,
          seq,
          date: dateStr,
          dayName,
          type: 'full_salary_day',
          wageMode: 'fixed_salary',
          fixedLogicType: 'fixed_full',
          timeIn: '—',
          timeOut: '—',
          breakHours: 0,
          regularHours: 0,
          effHours: 0,
          overtimeHours: 0,
          otHours: 0,
          isOtApproved: false,
          otStatus: 'none',
          totalHours: 0,
          totalShiftHours: 0,
          earnings: dayFixedRow.earnedBase,
          earnedBase: dayFixedRow.earnedBase,
          dailyDeduction: 0,
          typeLabel: '✅ يوم محسوب بالراتب الثابت الكامل',
          statusLabel: '✅ يوم محسوب بالراتب الثابت الكامل',
          financialStatus: `+${fmt(dayFixedRow.earnedBase)} ج.م (راتب ثابت كامل)`,
          effectLabel: `+${fmt(dayFixedRow.earnedBase)} ج.م`,
          effectColor: '#15803d',
          reason: 'نظام الراتب الثابت الكامل — يُصرف أجر اليوم دون اشتراط بصمة',
          daySched
        });
        return;
      }

      // منقضي = غياب بدون إذن
      stats.absenceDaysCount += 1;
      const shiftBranch = daySched?.branchId ? (daySched.branchName || `فرع ${daySched.branchId}`) : '';
      const shiftTime = (daySched?.start && daySched?.end) ? `${daySched.start} - ${daySched.end}` : 'وردية كاملة';
      const fixedAbsDed = dayFixedRow ? dayFixedRow.absenceDeduction : 0;

      timelineRows.push({
        id: `abs_${dateStr}`,
        seq,
        date: dateStr,
        dayName,
        type: 'absence',
        timeIn: '—',
        timeOut: '—',
        breakHours: 0,
        regularHours: 0,
        effHours: 0,
        overtimeHours: 0,
        otHours: 0,
        isOtApproved: false,
        otStatus: 'none',
        totalHours: 0,
        totalShiftHours: 0,
        earnings: 0,
        typeLabel: '🚫 غياب بدون إذن رسمي',
        statusLabel: '🚫 غياب بدون إذن رسمي',
        financialStatus: fixedAbsDed > 0 ? `غياب (خصم يوم: -${fmt(fixedAbsDed)} ج.م)` : 'غير مدفوع (0 س / 0.00 ج.م)',
        effectLabel: fixedAbsDed > 0 ? `-${fmt(fixedAbsDed)} ج.م (غياب)` : 'غير مدفوع (0 س / 0.00 ج.م)',
        effectColor: '#dc2626',
        reason: daySched?.isSwapped
          ? `غياب عن وردية متبدلة معتمدة (${shiftTime}) لتغطية ${daySched.swappedWithName || 'الزميل'}`
          : `غياب عن وردية عمل مجدولة (${shiftTime}${shiftBranch ? ` - ${shiftBranch}` : ''}) لعدم تسجيل بصمة أو تقديم إجازة`,
        ...(dayFixedCycle ? {
          wageMode: 'fixed_salary',
          fixedLogicType: dayFixedCycle.logicType,
          earnedBase: dayFixedRow?.earnedBase || 0,
          absenceDeduction: fixedAbsDed,
          dailyDeduction: fixedAbsDed
        } : {}),
        daySched
      });
      return;
    }

    // حالة 6: اليوم الحالي أو يوم قادم في الدورة
    stats.pendingDaysCount += 1;
    timelineRows.push({
      id: `pending_${dateStr}`,
      seq,
      date: dateStr,
      dayName,
      type: 'pending',
      timeIn: '—',
      timeOut: '—',
      breakHours: 0,
      regularHours: 0,
      effHours: 0,
      overtimeHours: 0,
      otHours: 0,
      isOtApproved: false,
      otStatus: 'none',
      totalHours: 0,
      totalShiftHours: 0,
      earnings: 0,
      typeLabel: dateStr === today ? '⏳ اليوم الحالي بالدورة' : '⏳ يوم قادم في دورة الرواتب',
      statusLabel: dateStr === today ? '⏳ اليوم الحالي بالدورة' : '⏳ يوم قادم في دورة الرواتب',
      financialStatus: '— (في انتظار التسجيل)',
      effectLabel: '— (في انتظار التسجيل)',
      effectColor: '#64748b',
      reason: (daySched?.start && daySched?.end) ? `وردية مجدولة: ${daySched.start} – ${daySched.end}` : 'يوم عمل متبقي في الدورة',
      ...(dayFixedCycle ? {
        wageMode: 'fixed_salary',
        fixedLogicType: dayFixedCycle.logicType,
        earnedBase: dayFixedRow?.earnedBase || 0,
        dailyDeduction: dayFixedRow?.totalDayDeduction || 0
      } : {}),
      daySched
    });
  });

  // حصر بدل الانتداب الإجمالي المستحق للدورة
  if (state?.secondments && Array.isArray(state.secondments)) {
    const activeSecs = state.secondments.filter(sec => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
      const matchEmp = (String(sec.employeeId) === String(emp.id) || (emp.code && String(sec.employeeCode) === String(emp.code)));
      if (!matchEmp) return false;
      if (selectedBranchId && !isBranchMatch(sec.targetBranchId, { id: selectedBranchId, branchId: selectedBranchId })) return false;
      const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
      const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
      const overlaps = (!startCutoff || effEnd >= startCutoff) && (!endCutoff || sDate <= endCutoff);
      return overlaps && (sec.status === 'ACTIVE' || sec.status === 'RECALLED' || sec.status === 'EXPIRED');
    });
    stats.totalSecondmentAllowance = activeSecs.reduce((sum, sec) => sum + (parseFloat(sec.secondmentAllowance || sec.allowance) || 0), 0);
  }

  return {
    rows: timelineRows,
    stats,
    cycleDates,
    cycleRange: {
      startDate: cycleStart,
      endDate: cycleEnd,
      daysCount: cycleDates.length
    }
  };
}
