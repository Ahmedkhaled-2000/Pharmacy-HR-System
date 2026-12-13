/**
 * payrollSummaryEngine.js
 * 🏛️ المحرك النقي الموحد لحساب ملخص راتب الموظف (Pure Employee Payroll Summary Engine)
 * يعمل بسلاسة في كلٍ من الخيط الرئيسي (DataContext) و Web Worker (payroll.worker.js)
 * لضمان تطابق حسابي 100% بدون أي تجمّد للواجهة.
 */

import { arabicWeekday, getEmployeeApprovedLeaves } from './formatters.js';
import { getRealTodayStr } from './timeEngine.js';
import { getEmployeeDaySchedule, isNoShiftDayItem, isOffDayItem } from './rosterEngine.js';
import { getCycleDateRange } from './periodEngine.js';
import { getJobsList, isManagementJob } from './jobsHelper.js';
import {
  getEffectiveShiftHours,
  isVariableScheduleEmployee,
  getScheduledShiftForDate,
  calculateLatenessMinutes,
  recalculateEmployeeCycleLateness
} from './latePenaltyEngine.js';
import { calculateShiftMetrics } from './workHoursEngine.js';
import {
  isBranchMatch,
  calculateRatesAndSalaries,
  resolveEffectiveBranchSalary,
  findBranchSummaryEntry
} from './branchMatcher.js';
import { calculateApportionedSecondmentAllowance } from './secondmentEngine.js';
import { computeEmployeeLoanDeductionsForPeriod } from './loansEngine.js';
import {
  buildCycleDataPartition,
  buildEmployeeCycleDayGrid,
  computeEmployeeDataHash,
  getPartitionedEmpItems,
  resolveBranchFast
} from './payrollPartitionEngine.js';
import {
  resolveEffectiveWagePolicy,
  resolveEffectiveBranchHireDate,
  resolveEmployeeAllowancesByBranch,
  normalizeBranchAllowancesHelper
} from './wagePolicyHelper.js';
import { computeFixedSalaryBranchCycle } from './fixedSalaryEngine.js';

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export const WORK_DAYS_PER_MONTH = 26;
export const WORK_HOURS_PER_DAY = 8;

/**
 * 🛡️ التحقق المركزي الموحد من استبعاد الورديات الملغاة أو المرفوضة (دون المساس برفض الإضافي فقط)
 */
export function isCancelledOrRejectedShift(s, { keepRejectedPhoto = false } = {}) {
  if (!s) return true;
  if (s.status === 'cancelled' || s.isCancelled) return true;
  if (!keepRejectedPhoto && (s.status === 'rejected_photo' || s.isRejectedPhoto)) return true;
  if (s.status === 'rejected' || s.rejected) {
    const isOvertimeOnly = s.rejectedOvertime === true || (typeof s.statusLabel === 'string' && (s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد')));
    if (!isOvertimeOnly) return true;
  }
  if (typeof s.statusLabel === 'string') {
    const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
    if (
      !isOvertimeOnlyRejection &&
      (s.statusLabel.includes('ملغي') ||
        s.statusLabel.includes('بصمة ملغاة') ||
        s.statusLabel === 'مرفوض' ||
        (!keepRejectedPhoto && s.statusLabel.includes('رفض الصورة')))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 🛡️ التجميع المركزي الموحد لإزالة تكرار الورديات المتقاربة في نفس اليوم/الفرع (بنافذة زمنية موحدة 60 دقيقة)
 */
export function deduplicateShiftClusters(shifts = [], { windowMinutes = 60, groupByBranch = true } = {}) {
  if (!Array.isArray(shifts) || shifts.length === 0) return [];
  const getBranchKey = (s) => (s?.branchId ? String(s.branchId).trim().toLowerCase() : 'default');
  const getShiftMinutes = (t) => {
    if (!t) return null;
    const [h, m] = String(t).slice(0, 5).split(':').map(Number);
    return Number.isNaN(h) ? null : h * 60 + (m || 0);
  };

  const buckets = new Map();
  for (const s of shifts) {
    if (!s || !s.date) continue;
    const key = groupByBranch ? `${s.date}|${getBranchKey(s)}` : s.date;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(s);
  }

  const clusters = [];
  for (const dayShifts of buckets.values()) {
    const dayClusters = [];
    for (const s of dayShifts) {
      const sInMins = getShiftMinutes(s.timeIn);
      let foundCluster = false;
      for (const cluster of dayClusters) {
        const rep = cluster[0];
        const repInMins = getShiftMinutes(rep.timeIn);
        const isSameTime = (sInMins !== null && repInMins !== null)
          ? Math.abs(sInMins - repInMins) <= windowMinutes
          : (windowMinutes <= 20 && (!s.timeIn || !rep.timeIn || s.timeIn === rep.timeIn));
        if (isSameTime || (s.id && rep.id && String(s.id) === String(rep.id))) {
          cluster.push(s);
          foundCluster = true;
          break;
        }
      }
      if (!foundCluster) dayClusters.push([s]);
    }
    clusters.push(...dayClusters);
  }

  return clusters.map((cluster) => {
    if (cluster.length === 1) return cluster[0];
    return [...cluster].sort((a, b2) => {
      const aIsManual = Boolean(a.isManual || a.manualPunch || a.adminApproved || a.editedByAdmin);
      const bIsManual = Boolean(b2.isManual || b2.manualPunch || b2.adminApproved || b2.editedByAdmin);
      if (aIsManual && !bIsManual) return -1;
      if (!aIsManual && bIsManual) return 1;

      const aHasOut = Boolean(a.timeOut && a.timeOut !== '—' && a.timeOut !== '' && a.timeOut !== 'غير مسجل');
      const bHasOut = Boolean(b2.timeOut && b2.timeOut !== '—' && b2.timeOut !== '' && b2.timeOut !== 'غير مسجل');
      if (aHasOut && !bHasOut) return -1;
      if (!aHasOut && bHasOut) return 1;

      const aHrs = parseFloat(a.actualWorkedHours || a.hours || 0);
      const bHrs = parseFloat(b2.actualWorkedHours || b2.hours || 0);
      return bHrs - aHrs;
    })[0];
  });
}

const EMPTY_SUMMARY = {
  wageMode: 'monthly_hourly',
  fixedLogicType: null,
  enableLatePenaltyPolicy: false,
  accomplishedWorkDaysCount: 0,
  completedCycle: false,
  hours: 0,
  dailyRate: 0,
  rate: 0,
  hourlyRate: 0,
  monthlySalary: 0,
  contractualMonthlySalary: 0,
  salary: 0,
  baseEarnings: 0,
  totalBonus: 0,
  totalDeduction: 0,
  absenceDeduction: 0,
  unpaidLeaveDaysCount: 0,
  unpaidLeaveDeduction: 0,
  hoursDeficitDaysCount: 0,
  fixedHoursDeficitDeduction: 0,
  pendingHoursApprovalDaysCount: 0,
  fixedStrictLateMinutes: 0,
  fixedStrictEarlyMinutes: 0,
  fixedStrictTimeDeduction: 0,
  tieredLateDeduction: 0,
  fixedDailyBreakdown: {},
  netSalary: 0,
  absenceDaysCount: 0,
  noShiftDaysCount: 0,
  perBranch: {}
};

function indexByEmp(list) {
  const map = new Map();
  for (const item of list || []) {
    if (!item) continue;
    const k1 = item.employeeId ? String(item.employeeId) : null;
    const k2 = item.employeeCode ? String(item.employeeCode) : null;
    if (k1) {
      if (!map.has(k1)) map.set(k1, []);
      map.get(k1).push(item);
    }
    if (k2 && k2 !== k1) {
      if (!map.has(k2)) map.set(k2, []);
      map.get(k2).push(item);
    }
  }
  return map;
}

/**
 * بناء الفهارس السريعة O(1) لكافة كيانات الرواتب من كائن الحالة مع CycleDataPartition
 */
export function buildPayrollIndexes(state, monthStr = null, options = {}) {
  const existingPartition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const partition = existingPartition || buildCycleDataPartition(state, monthStr, options);

  return {
    empByIdMap: partition ? partition.empByKey : new Map(),
    shiftsByEmpIdMap: partition ? partition.shiftsByEmp : indexByEmp(state?.shifts),
    adjustmentsByEmpIdMap: partition ? partition.adjustmentsByEmp : indexByEmp(state?.adjustments),
    secondmentsByEmpIdMap: partition ? partition.secondmentsByEmp : indexByEmp(state?.secondments),
    requestsByEmpIdMap: partition ? (() => {
      const m = new Map();
      partition.reqBucketsByEmp.forEach((b, k) => m.set(k, b.all));
      return m;
    })() : indexByEmp(state?.requests),
    lateIncidentsByEmpIdMap: partition ? partition.lateIncidentsByEmp : indexByEmp(state?.lateIncidents),
    loansByEmpIdMap: partition ? partition.loansByEmp : indexByEmp(state?.loans),
    partition,
    partitionedState: partition && !state?._payrollPartition ? { ...state, _payrollPartition: partition } : state
  };
}

export function getEmpIndexedItems(map, emp, empId) {
  if (!map) return [];
  const k1 = emp?.id ? String(emp.id) : (empId ? String(empId) : null);
  const k2 = emp?.code ? String(emp.code) : null;
  const l1 = k1 ? (map.get(k1) || []) : [];
  const l2 = (k2 && k2 !== k1) ? (map.get(k2) || []) : [];
  if (l1.length > 0 && l2.length === 0) return l1;
  if (l2.length > 0 && l1.length === 0) return l2;
  if (l1.length === 0 && l2.length === 0) return [];
  const seen = new Set();
  const res = [];
  for (let i = 0; i < l1.length; i++) {
    const it = l1[i];
    if (it?.id) { seen.add(String(it.id)); res.push(it); }
    else res.push(it);
  }
  for (let i = 0; i < l2.length; i++) {
    const it = l2[i];
    if (it?.id && !seen.has(String(it.id))) { seen.add(String(it.id)); res.push(it); }
  }
  return res;
}

/**
 * تجميع عدادات أيام الغياب وأيام "ليس له وردية" للدورة الشهرية في تمريرة واحدة
 */
function collectEmployeeCycleAbsenceAndNoShift(
  empId,
  monthStr,
  state,
  empOverride = null,
  empShiftsPoolOverride = null,
  targetBranchId = null
) {
  if (!monthStr || monthStr.length !== 7 || !state) {
    return { absenceDaysCount: 0, noShiftDaysCount: 0 };
  }
  const partition = state?._payrollPartition?._isPayrollPartition ? state._payrollPartition : null;
  const emp = empOverride || (partition ? partition.empByKey.get(String(empId)) : (state.employees || []).find((e) => e && (String(e.id) === String(empId) || String(e.code) === String(empId))));
  if (!emp || isVariableScheduleEmployee(emp)) {
    return { absenceDaysCount: 0, noShiftDaysCount: 0 };
  }

  const empIdStr = String(empId);
  const empCodeStr = emp?.code ? String(emp.code) : '';
  const dates = (partition && partition.monthStr === monthStr.slice(0, 7) && partition.dayDates.length > 0)
    ? [...partition.dayDates]
    : [];

  if (dates.length === 0) {
    const range = getCycleDateRange(monthStr, state.orgSettings);
    if (range && range.startDate && range.endDate) {
      const cur = new Date(range.startDate);
      const end = new Date(range.endDate);
      if (!isNaN(cur) && !isNaN(end) && cur <= end) {
        while (cur <= end) {
          const cy = cur.getFullYear();
          const cm = cur.getMonth() + 1;
          const cd = cur.getDate();
          dates.push(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
          cur.setDate(cur.getDate() + 1);
        }
      }
    } else if (monthStr && monthStr.length === 7) {
      const [y, m] = monthStr.split('-').map(Number);
      const daysInMonth = new Date(y, m, 0).getDate();
      for (let d = 1; d <= daysInMonth; d++) {
        dates.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
      }
    }
  }

  const today = getRealTodayStr();
  const hireDate = targetBranchId
    ? resolveEffectiveBranchHireDate(emp, targetBranchId)
    : (emp?.hireDate || emp?.hiring_date || emp?.contractStartDate || '');
  const shiftsSource = empShiftsPoolOverride || (partition ? (partition.shiftsByEmp.get(empIdStr) || (empCodeStr ? partition.shiftsByEmp.get(empCodeStr) : null) || []) : (state.shifts || []));

  const empShiftsByDate = new Map();
  for (let i = 0; i < shiftsSource.length; i++) {
    const s = shiftsSource[i];
    if (!s || !s.date) continue;
    const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr);
    if (!matchEmp) continue;
    if (targetBranchId && s.branchId && String(s.branchId) !== String(targetBranchId)) continue;
    if (!empShiftsByDate.has(s.date)) empShiftsByDate.set(s.date, []);
    empShiftsByDate.get(s.date).push(s);
  }

  let allLeaveRequests;
  if (partition) {
    const b1 = partition.reqBucketsByEmp.get(empIdStr)?.leaves || [];
    const b2 = (empCodeStr && empCodeStr !== empIdStr) ? (partition.reqBucketsByEmp.get(empCodeStr)?.leaves || []) : [];
    const bAll1 = partition.reqBucketsByEmp.get(empIdStr)?.all || [];
    allLeaveRequests = [...b1, ...b2, ...bAll1].filter((r) => {
      if (!r) return false;
      return r.status === 'approved' || r.adminApproved;
    });
  } else {
    allLeaveRequests = [...(state.leaveRequests || []), ...(state.requests || []), ...(state.leaveHistory || [])].filter((r) => {
      if (!r) return false;
      const matchesEmp = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr);
      if (!matchesEmp) return false;
      return r.status === 'approved' || r.adminApproved;
    });
  }

  let absenceDaysCount = 0;
  let noShiftDaysCount = 0;

  for (const dateStr of dates) {
    if (hireDate && dateStr < hireDate) continue;

    const termDate = emp?.terminationDate || emp?.resignationDate;
    if (termDate && dateStr > String(termDate).slice(0, 10)) continue;

    if (Array.isArray(emp?.archivedBranchesDetails) && emp.archivedBranchesDetails.length > 0) {
      const hasAnyActiveBranchOnDate = (emp.branchesDetails || []).some((bd) => bd && !bd.isResigned && bd.status !== 'cycle_terminated');
      if (!hasAnyActiveBranchOnDate) {
        const maxArchivedTermDate = emp.archivedBranchesDetails.reduce((max, ad) => {
          const d = ad.terminationDate ? String(ad.terminationDate).slice(0, 10) : '';
          return d > max ? d : max;
        }, '');
        if (maxArchivedTermDate && dateStr > maxArchivedTermDate) continue;
      }
    }

    const dayShiftsList = empShiftsByDate.get(dateStr) || [];
    const hasShift = dayShiftsList.some((s) => {
      if (!s) return false;
      if (s.isCancelled || s.status === 'cancelled' || s.isRejectedPhoto || s.status === 'rejected_photo') return false;
      if (typeof s.statusLabel === 'string') {
        const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
        if (!isOvertimeOnlyRejection && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('رفض الصورة') || s.statusLabel.includes('بصمة ملغاة') || s.statusLabel === 'مرفوض' || s.status === 'rejected')) {
          return false;
        }
      }
      const effHours = getEffectiveShiftHours(s, state);
      return effHours > 0 || (s.timeIn && s.timeOut);
    });

    const daySchedule = getEmployeeDaySchedule(empIdStr, dateStr, state, targetBranchId);
    const effectiveCheckBranchId = targetBranchId || daySchedule?.branchId || null;

    const hasLeave = allLeaveRequests.some((r) => {
      const sDate = r.startDate || r.date;
      const eDate = r.endDate || r.startDate || r.date;
      if (!sDate || !eDate || !(sDate <= dateStr && eDate >= dateStr)) return false;
      if (effectiveCheckBranchId) {
        if (Array.isArray(r.cancelledBranchIds) && r.cancelledBranchIds.some((cb) => isBranchMatch(cb, { id: effectiveCheckBranchId, branchId: effectiveCheckBranchId }))) {
          return false;
        }
        const isExplicitAll = !r.isSingleBranchOnly && r.leaveScope !== 'branch_only' && (!r.branchId || r.branchId === 'all' || r.leaveScope === 'all_branches');
        if (!isExplicitAll && !isBranchMatch(r.branchId, { id: effectiveCheckBranchId, branchId: effectiveCheckBranchId, name: r.branchName })) {
          return false;
        }
      }
      return true;
    });

    if (daySchedule?.isPreHire) continue;
    if (!targetBranchId && daySchedule?.branchId) {
      const schedBranchHire = resolveEffectiveBranchHireDate(emp, daySchedule.branchId);
      if (schedBranchHire && dateStr < schedBranchHire) continue;
    }
    if (isNoShiftDayItem(daySchedule)) {
      if (!hasShift && !hasLeave) {
        noShiftDaysCount++;
      }
      continue;
    }

    if (dateStr >= today) continue;
    if (!daySchedule || isOffDayItem(daySchedule) || daySchedule.variable || daySchedule.isVariable) continue;

    if (daySchedule.isFallback) {
      const dayName = arabicWeekday(dateStr);
      const cleanDay = dayName.replace(/[إأآ]/g, 'ا');
      const isProfileRest = (
        (Array.isArray(emp?.weeklyRestDays) && emp.weeklyRestDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === cleanDay)) ||
        (Array.isArray(emp?.weekly_off_days) && emp.weekly_off_days.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === cleanDay)) ||
        (Array.isArray(emp?.offDays) && emp.offDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === cleanDay))
      );
      if (isProfileRest) continue;
    }

    if (hasShift || hasLeave) continue;
    absenceDaysCount++;
  }

  return { absenceDaysCount, noShiftDaysCount };
}

/**
 * حساب عدد أيام الغياب في الدورة الشهرية بشكل نقي
 */
export function computeEmployeeAbsenceDaysPure(empId, monthStr, state, empOverride = null, empShiftsPoolOverride = null) {
  return collectEmployeeCycleAbsenceAndNoShift(empId, monthStr, state, empOverride, empShiftsPoolOverride, null).absenceDaysCount;
}

/**
 * المحرك الرئيسي النقي لحساب ملخص راتب موظف واحد في دورة محددة
 */
export function computeEmployeeSummaryPure(empId, state, options = {}) {
  const {
    filterFn = null,
    monthStr = null,
    targetBranchId = null,
    indexes = null,
    cacheMap = null
  } = options;

  if (!state) return { ...EMPTY_SUMMARY };

  const idx = indexes || buildPayrollIndexes(state, monthStr, { targetBranchId });
  const pState = idx.partitionedState || state;
  const partition = idx.partition || pState?._payrollPartition || null;
  const emp = idx.empByIdMap.get(String(empId)) || (pState.employees || []).find((e) => e && (String(e.id) === String(empId) || String(e.code) === String(empId)));
  if (!emp) return { ...EMPTY_SUMMARY };

  const empShiftsPool = getEmpIndexedItems(idx.shiftsByEmpIdMap, emp, empId);
  const empSecondmentsPool = getEmpIndexedItems(idx.secondmentsByEmpIdMap, emp, empId);
  const empAdjsPool = getEmpIndexedItems(idx.adjustmentsByEmpIdMap, emp, empId);
  const empRequestsPool = getEmpIndexedItems(idx.requestsByEmpIdMap, emp, empId);
  const empLateIncidentsPool = getEmpIndexedItems(idx.lateIncidentsByEmpIdMap, emp, empId);
  const empLoansPool = getEmpIndexedItems(idx.loansByEmpIdMap, emp, empId);

  let lateIncidentsWaivedCount = 0;
  let lateIncidentsDeductionSum = 0;
  for (let i = 0; i < empLateIncidentsPool.length; i++) {
    const inc = empLateIncidentsPool[i];
    if (inc) {
      if (inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.actionType === 'grace' || inc.status === 'approved_permission_exempt') {
        lateIncidentsWaivedCount++;
      } else {
        lateIncidentsDeductionSum += (parseFloat(inc.deductionMinutes) || 0) + (parseFloat(inc.penaltyAmount) || 0);
      }
    }
  }
  const lateVersionKey = `${empLateIncidentsPool.length}_${lateIncidentsWaivedCount}_${lateIncidentsDeductionSum.toFixed(2)}`;

  let shiftsWaivedCount = 0;
  let shiftsPenaltySum = 0;
  let shiftsFixedSig = '';
  for (let i = 0; i < empShiftsPool.length; i++) {
    const s = empShiftsPool[i];
    if (s) {
      if (s.latePenaltyExempt || s.latePenaltyWaived) shiftsWaivedCount++;
      if (s.penaltyAmount > 0) shiftsPenaltySum += parseFloat(s.penaltyAmount) || 0;
      if (s.fixedHoursApprovalStatus || s.fixedStrictLateMinutes || s.fixedStrictEarlyMinutes) {
        shiftsFixedSig += `${s.id || i}:${s.fixedHoursApprovalStatus || ''}:${s.fixedStrictLateMinutes || 0}:${s.fixedStrictEarlyMinutes || 0};`;
      }
    }
  }
  const shiftsVersionKey = `${empShiftsPool.length}_${shiftsWaivedCount}_${shiftsPenaltySum.toFixed(2)}_${empShiftsPool[0]?.updatedAt || empShiftsPool[0]?.id || 0}_${shiftsFixedSig}`;

  let reqsApprovedCount = 0;
  let reqsFixedDeficitSig = '';
  let reqLoansSig = 0;
  for (let i = 0; i < empRequestsPool.length; i++) {
    const r = empRequestsPool[i];
    if (r && r.type === 'fixed_day_hours_approval') {
      reqsFixedDeficitSig += `${r.id || i}:${r.status || ''}:${r.adminApproved ? 1 : 0}:${r.adminRejected ? 1 : 0};`;
    }
    if (r && (r.status === 'approved' || r.adminApproved || r.status === 'partial' || r.status === 'paid')) {
      reqsApprovedCount++;
      if (r.type === 'loan' || r.type === 'advance' || r.type === 'meds' || r.type === 'credit_medicine') {
        reqLoansSig += (parseFloat(r.amount) || 0) + (parseFloat(r.paidAmount) || 0) + ((r.paymentsHistory?.length || 0) * 100000);
      }
    }
  }
  const reqsVersionKey = `${empRequestsPool.length}_${reqsApprovedCount}_${reqLoansSig.toFixed(1)}_${reqsFixedDeficitSig}`;

  let loansAmtSum = 0;
  let loansPaidSum = 0;
  let loansPayCount = 0;
  for (let i = 0; i < empLoansPool.length; i++) {
    const l = empLoansPool[i];
    if (l) {
      loansAmtSum += parseFloat(l.amount || l.totalAmount) || 0;
      loansPaidSum += parseFloat(l.paidAmount) || 0;
      loansPayCount += Array.isArray(l.paymentsHistory) ? l.paymentsHistory.length : 0;
    }
  }
  const loansVersionKey = `${empLoansPool.length}_${loansPayCount}_${loansAmtSum.toFixed(1)}_${loansPaidSum.toFixed(1)}`;

  let adjsSum = 0;
  for (let i = 0; i < empAdjsPool.length; i++) {
    const a = empAdjsPool[i];
    if (a) adjsSum += (parseFloat(a.amount) || 0) + (a.type === 'bonus' ? 10000 : 0);
  }
  const adjsVersion = `${empAdjsPool.length}_${adjsSum.toFixed(2)}`;

  const serializeFixedConfigKey = (cfg) => {
    if (!cfg || typeof cfg !== 'object') return '';
    return [
      cfg.logicType || '',
      cfg.monthlyBaseSalary ?? '',
      cfg.workDaysPerMonth ?? '',
      cfg.workHoursPerDay ?? '',
      cfg.breakHoursPerDay ?? cfg.breakHours ?? '',
      cfg.enableLatePenaltyPolicy ? 1 : 0,
      cfg.countLeavesInFixedFull === false ? 0 : 1,
      cfg.requireMinHoursThreshold ? 1 : 0,
      cfg.thresholdMode || '',
      cfg.thresholdValue ?? '',
      cfg.graceMinutes ?? '',
      cfg.effectiveFromCycle || ''
    ].join(':');
  };
  const serializeWageHistoryKey = (list) => (
    Array.isArray(list)
      ? list
        .map((wh) => `${wh?.effectiveFromCycle || ''}:${wh?.wageMode || ''}:${wh?.salary ?? wh?.baseSalary ?? ''}:${wh?.workDaysPerMonth ?? ''}:${wh?.workHoursPerDay ?? ''}:${wh?.breakHours ?? ''}:${serializeFixedConfigKey(wh?.fixedSalaryConfig)}:${wh?.updatedAt || ''}`)
        .join(';')
      : ''
  );

  const fixedCfgKey = serializeFixedConfigKey(emp.fixedSalaryConfig);
  const empHistoryKey = serializeWageHistoryKey(emp.wageHistory);
  const branchesWageKey = Array.isArray(emp.branchesDetails)
    ? emp.branchesDetails
      .map((b) => {
        const al = b?.allowances;
        const alSig = al ? `${al.hasExplicitConfig ? 1 : 0}:${al.transportAllowance ?? 0}:${al.managementAllowance ?? 0}:${al.dailyAllowanceAmount ?? 0}:${al.extraAllowance ?? 0}` : '';
        return `${b?.branchId || ''}:${b?.wageMode || ''}:${b?.salary ?? ''}:${b?.workDaysPerMonth ?? ''}:${b?.workHoursPerDay ?? ''}:${b?.breakHours ?? ''}:${b?.hireDate || ''}:${b?.terminationDate || ''}:${b?.explicitZeroSalary ? 1 : 0}:${alSig}:${serializeFixedConfigKey(b?.fixedSalaryConfig)}:${serializeWageHistoryKey(b?.wageHistory)}`;
      })
      .join(',')
    : '';
  const archivedBranchesWageKey = Array.isArray(emp.archivedBranchesDetails)
    ? emp.archivedBranchesDetails
      .map((ad) => `${ad?.branchId || ''}:${ad?.wageMode || ''}:${ad?.salary ?? ''}:${ad?.terminationDate || ''}:${serializeFixedConfigKey(ad?.fixedSalaryConfig)}:${serializeWageHistoryKey(ad?.wageHistory)}`)
      .join(',')
    : '';
  const empWageKey = `${emp.wageMode || ''}|${fixedCfgKey}|${empHistoryKey}|${emp.hireDate || emp.hiring_date || emp.contractStartDate || ''}|${emp.terminationDate || emp.resignationDate || ''}|${branchesWageKey}|${archivedBranchesWageKey}|${options.todayStr || ''}`;

  const fastCacheKey = `${empId}|${monthStr || 'auto'}|${targetBranchId || 'all'}|${shiftsVersionKey}|${lateVersionKey}|${reqsVersionKey}|${loansVersionKey}|${adjsVersion}|${(state.rosters || []).length}|${(state.secondments || []).length}|${emp.salary}|${emp.rate}|${emp.workDaysPerMonth || 26}|${emp.workHoursPerDay || 8}|${empWageKey}|${state.orgSettings?.payrollPeriodType || 'custom'}|${state.orgSettings?.payrollCustomFrom || ''}|${state.orgSettings?.payrollCustomTo || ''}|${state.orgSettings?.payrollPayoutStartDay || 21}|${state.orgSettings?.payrollPayoutEndDay || 20}`;

  if (cacheMap && cacheMap.has(fastCacheKey)) {
    return cacheMap.get(fastCacheKey);
  }

  let effectiveFilterFn = filterFn;
  const cycleDates = [];
  let cycleCutoffRange = null;

  if (monthStr && typeof monthStr === 'string' && monthStr.length >= 7) {
    const targetMonth = monthStr.slice(0, 7);
    const range = getCycleDateRange(targetMonth, state.orgSettings);
    cycleCutoffRange = range;
    if (range && range.startDate && range.endDate) {
      if (!effectiveFilterFn || (typeof effectiveFilterFn === 'function' && !effectiveFilterFn(range.startDate))) {
        effectiveFilterFn = (d) => {
          if (!d) return false;
          const dStr = String(d).slice(0, 10);
          return dStr >= range.startDate && dStr <= range.endDate;
        };
      }
      const cur = new Date(range.startDate + 'T12:00:00');
      const end = new Date(range.endDate + 'T12:00:00');
      if (!isNaN(cur) && !isNaN(end) && cur <= end) {
        while (cur <= end) {
          const cy = cur.getFullYear();
          const cm = cur.getMonth() + 1;
          const cd = cur.getDate();
          cycleDates.push(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
          cur.setDate(cur.getDate() + 1);
        }
      }
    } else if (!effectiveFilterFn) {
      effectiveFilterFn = (d) => d && String(d).startsWith(targetMonth);
      const [y, m] = targetMonth.split('-').map(Number);
      const daysInMonth = new Date(y, m, 0).getDate();
      for (let d = 1; d <= daysInMonth; d++) {
        cycleDates.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
      }
    }
  } else if (!effectiveFilterFn) {
    effectiveFilterFn = () => true;
  }

  const allBranchesList = pState.branches || [];
  const targetBranchObj = targetBranchId
    ? ((partition?.branchLookup && resolveBranchFast(targetBranchId, partition.branchLookup)) ||
      allBranchesList.find((b) => isBranchMatch(targetBranchId, b)) ||
      { id: targetBranchId })
    : null;

  let branches = [];
  if (emp.branchesDetails && emp.branchesDetails.length > 0) {
    branches = emp.branchesDetails.map((b) => (b ? { ...b, _isContractedBranch: true } : b));
  } else {
    branches = [{
      branchId: emp.branchId || 'main',
      salary: emp.salary || 0,
      workHoursPerDay: emp.workHoursPerDay || emp.workHours || WORK_HOURS_PER_DAY,
      workDaysPerMonth: emp.workDaysPerMonth || emp.workDays || WORK_DAYS_PER_MONTH,
      breakHours: emp.breakHours || emp.defaultBreakHours || 0,
      _isContractedBranch: true
    }];
  }

  const isEmpMatchGlobal = (targetId, targetCode) => {
    const tId = String(targetId || '');
    const tCode = String(targetCode || '');
    const eId = String(emp.id || empId || '');
    const eCode = String(emp.code || '');
    return (
      (eId && (tId === eId || tCode === eId)) ||
      (eCode && (tId === eCode || tCode === eCode))
    );
  };

  const isTargetFilterActive = Boolean(targetBranchId);
  if (isTargetFilterActive) {
    const matchingBranches = branches.filter((b) => isBranchMatch(b.branchId, targetBranchObj));
    if (matchingBranches.length > 0) {
      branches = matchingBranches;
    } else {
      const archivedMatch = Array.isArray(emp.archivedBranchesDetails)
        ? emp.archivedBranchesDetails.find((ad) => isBranchMatch(ad.branchId, targetBranchObj))
        : null;
      if (archivedMatch) {
        branches = [{
          branchId: targetBranchId,
          salary: archivedMatch.salary || emp.salary || 0,
          workHoursPerDay: archivedMatch.workHoursPerDay || archivedMatch.workHours || WORK_HOURS_PER_DAY,
          workDaysPerMonth: archivedMatch.workDaysPerMonth || archivedMatch.workDays || WORK_DAYS_PER_MONTH,
          breakHours: archivedMatch.breakHours || 0,
          ...(archivedMatch.wageMode ? { wageMode: archivedMatch.wageMode } : {}),
          ...(archivedMatch.fixedSalaryConfig ? { fixedSalaryConfig: archivedMatch.fixedSalaryConfig } : {}),
          ...(archivedMatch.wageHistory ? { wageHistory: archivedMatch.wageHistory } : {}),
          isArchivedTerminationGrace: true
        }];
      } else {
        const isPrimary = isBranchMatch(emp.branchId || emp.branchCode || emp.branchName, targetBranchObj);
        if (isPrimary) {
          branches = [{
            branchId: targetBranchId,
            salary: emp.salary || 0,
            workHoursPerDay: emp.workHoursPerDay || emp.workHours || WORK_HOURS_PER_DAY,
            workDaysPerMonth: emp.workDaysPerMonth || emp.workDays || WORK_DAYS_PER_MONTH,
            breakHours: emp.breakHours || emp.defaultBreakHours || 0
          }];
        } else {
          const defaultDetail = branches[0] || {};
          branches = [{
            branchId: targetBranchId,
            salary: defaultDetail.salary || emp.salary || 0,
            workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
            workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
            breakHours: defaultDetail.breakHours || 0,
            isRoaming: true
          }];
        }
      }
    }

    const matchingSec = empSecondmentsPool.find((sec) => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
      if (!isEmpMatchGlobal(sec.employeeId, sec.employeeCode)) return false;
      if (!isBranchMatch(sec.targetBranchId, targetBranchObj)) return false;
      if (sec.status !== 'ACTIVE' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED') return false;
      const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
      const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
      if (Array.isArray(cycleDates) && cycleDates.length > 0) {
        return cycleDates.some((d) => d >= sDate && d <= effEnd);
      }
      if (cycleCutoffRange?.startDate && cycleCutoffRange?.endDate) {
        return sDate <= cycleCutoffRange.endDate && effEnd >= cycleCutoffRange.startDate;
      }
      return sec.status === 'ACTIVE';
    });

    if (matchingSec) {
      const homeBranchDetail = (Array.isArray(emp.branchesDetails) && emp.branchesDetails[0]) || branches[0] || {};
      const defaultDetail = branches[0] || {};
      const rawRateInput = parseFloat(matchingSec.monthlyHourlyRate) || parseFloat(matchingSec.hourlyRate) || 0;
      let secSalary = defaultDetail.salary || emp.salary || 0;
      let hourlyRateOverride = null;
      if (rawRateInput > 0) {
        const calcSec = calculateRatesAndSalaries({
          salaryInput: rawRateInput,
          workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
          workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
          breakHours: defaultDetail.breakHours || 0
        });
        secSalary = calcSec.monthlySalary;
        hourlyRateOverride = calcSec.hourlyRate;
      }

      const apportioned = calculateApportionedSecondmentAllowance(
        matchingSec,
        cycleCutoffRange?.startDate,
        cycleCutoffRange?.endDate
      );
      const secAllowance = apportioned.apportionedAllowance;

      branches = [{
        branchId: targetBranchId,
        salary: secSalary,
        hourlyRateOverride,
        secondmentAllowance: secAllowance,
        workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
        workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
        breakHours: defaultDetail.breakHours || 0,
        ...(hourlyRateOverride
          ? { wageMode: 'monthly_hourly', fixedSalaryConfig: null }
          : {
              ...(homeBranchDetail.wageMode ? { wageMode: homeBranchDetail.wageMode } : {}),
              ...(homeBranchDetail.fixedSalaryConfig ? { fixedSalaryConfig: homeBranchDetail.fixedSalaryConfig } : {}),
              ...(homeBranchDetail.wageHistory ? { wageHistory: homeBranchDetail.wageHistory } : {}),
              ...(homeBranchDetail.weeklyRestDays ? { weeklyRestDays: homeBranchDetail.weeklyRestDays } : {})
            }),
        isSecondment: true,
        secondmentId: matchingSec.id,
        secondmentScheduleType: matchingSec.scheduleType || 'variable'
      }];
    }
  } else {
    const defaultDetail = branches[0] || {};
    if (Array.isArray(emp.archivedBranchesDetails)) {
      emp.archivedBranchesDetails.forEach((ad) => {
        if (!ad || !ad.branchId) return;
        const targetMonth = monthStr ? String(monthStr).slice(0, 7) : null;
        const graceMatch = !targetMonth || (ad.payrollGraceCycle && ad.payrollGraceCycle.slice(0, 7) === targetMonth) || (ad.terminationDate && ad.terminationDate.slice(0, 7) === targetMonth);
        if (graceMatch && !branches.some((b) => isBranchMatch(b.branchId, { id: ad.branchId }))) {
          branches.push({
            branchId: ad.branchId,
            salary: ad.salary || emp.salary || 0,
            workHoursPerDay: ad.workHoursPerDay || ad.workHours || WORK_HOURS_PER_DAY,
            workDaysPerMonth: ad.workDaysPerMonth || ad.workDays || WORK_DAYS_PER_MONTH,
            breakHours: ad.breakHours || 0,
            ...(ad.wageMode ? { wageMode: ad.wageMode } : {}),
            ...(ad.fixedSalaryConfig ? { fixedSalaryConfig: ad.fixedSalaryConfig } : {}),
            ...(ad.wageHistory ? { wageHistory: ad.wageHistory } : {}),
            isArchivedTerminationGrace: true
          });
        }
      });
    }

    const empShiftsInPeriod = empShiftsPool.filter((s) => {
      if (!s || !s.date || !effectiveFilterFn(s.date)) return false;
      if (s.status === 'cancelled' || s.status === 'rejected' || s.isCancelled) return false;
      return isEmpMatchGlobal(s.employeeId, s.employeeCode);
    });

    empShiftsInPeriod.forEach((s) => {
      if (!s.branchId) return;
      const alreadyInBranches = branches.some((b) => isBranchMatch(b.branchId, { id: s.branchId, name: s.branchName }));
      if (!alreadyInBranches) {
        const matchingBranchObj = allBranchesList.find((br) => isBranchMatch(s.branchId, br));
        const canonicalBId = matchingBranchObj ? matchingBranchObj.id : s.branchId;
        if (!branches.some((b) => String(b.branchId) === String(canonicalBId))) {
          const archivedFallback = Array.isArray(emp.archivedBranchesDetails)
            ? emp.archivedBranchesDetails.find((ad) => ad && isBranchMatch(ad.branchId, { id: canonicalBId, name: s.branchName }))
            : null;
          branches.push({
            branchId: canonicalBId,
            salary: archivedFallback?.salary || defaultDetail.salary || emp.salary || 0,
            workHoursPerDay: archivedFallback?.workHoursPerDay || archivedFallback?.workHours || defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
            workDaysPerMonth: archivedFallback?.workDaysPerMonth || archivedFallback?.workDays || defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
            breakHours: archivedFallback?.breakHours ?? defaultDetail.breakHours ?? 0,
            ...(archivedFallback?.wageMode ? { wageMode: archivedFallback.wageMode } : {}),
            ...(archivedFallback?.fixedSalaryConfig ? { fixedSalaryConfig: archivedFallback.fixedSalaryConfig } : {}),
            isRoaming: !archivedFallback,
            isArchivedTerminationGrace: Boolean(archivedFallback)
          });
        }
      }
    });

    empSecondmentsPool.forEach((sec) => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return;
      if (!isEmpMatchGlobal(sec.employeeId, sec.employeeCode)) return;
      const secBId = sec.targetBranchId;
      if (!secBId) return;
      if (sec.status !== 'ACTIVE' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED') return;

      const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
      const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
      if (Array.isArray(cycleDates) && cycleDates.length > 0) {
        const overlaps = cycleDates.some((d) => d >= sDate && d <= effEnd);
        if (!overlaps) return;
      } else if (cycleCutoffRange?.startDate && cycleCutoffRange?.endDate) {
        const overlaps = sDate <= cycleCutoffRange.endDate && effEnd >= cycleCutoffRange.startDate;
        if (!overlaps) return;
      }

      const matchingBranchObj = allBranchesList.find((br) => isBranchMatch(secBId, br));
      const canonicalBId = matchingBranchObj ? matchingBranchObj.id : secBId;

      const rawRateInput = parseFloat(sec.monthlyHourlyRate) || parseFloat(sec.hourlyRate) || 0;
      let secSalary = defaultDetail.salary || emp.salary || 0;
      let hourlyRateOverride = null;
      if (rawRateInput > 0) {
        const calcSec = calculateRatesAndSalaries({
          salaryInput: rawRateInput,
          workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
          workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
          breakHours: defaultDetail.breakHours || 0
        });
        secSalary = calcSec.monthlySalary;
        hourlyRateOverride = calcSec.hourlyRate;
      }

      const apportioned = calculateApportionedSecondmentAllowance(
        sec,
        cycleCutoffRange?.startDate,
        cycleCutoffRange?.endDate
      );
      const secAllowance = apportioned.apportionedAllowance;

      const existingIndex = branches.findIndex((b) => isBranchMatch(b.branchId, { id: canonicalBId }));
      if (existingIndex >= 0) {
        branches[existingIndex] = {
          ...branches[existingIndex],
          isRoaming: false,
          isSecondment: true,
          secondmentId: sec.id,
          secondmentScheduleType: sec.scheduleType || 'variable',
          salary: secSalary || branches[existingIndex].salary,
          hourlyRateOverride: hourlyRateOverride || branches[existingIndex].hourlyRateOverride,
          ...(hourlyRateOverride
            ? { wageMode: 'monthly_hourly', fixedSalaryConfig: null }
            : (branches[existingIndex]._isContractedBranch
              ? {}
              : {
                  ...(defaultDetail.wageMode ? { wageMode: defaultDetail.wageMode } : {}),
                  ...(defaultDetail.fixedSalaryConfig ? { fixedSalaryConfig: defaultDetail.fixedSalaryConfig } : {}),
                  ...(defaultDetail.wageHistory ? { wageHistory: defaultDetail.wageHistory } : {}),
                  ...(defaultDetail.weeklyRestDays ? { weeklyRestDays: defaultDetail.weeklyRestDays } : {})
                })),
          secondmentAllowance: secAllowance + (branches[existingIndex].secondmentAllowance || 0)
        };
      } else {
        branches.push({
          branchId: canonicalBId,
          salary: secSalary,
          hourlyRateOverride,
          secondmentAllowance: secAllowance,
          workHoursPerDay: defaultDetail.workHoursPerDay || defaultDetail.workHours || WORK_HOURS_PER_DAY,
          workDaysPerMonth: defaultDetail.workDaysPerMonth || defaultDetail.workDays || WORK_DAYS_PER_MONTH,
          breakHours: defaultDetail.breakHours || 0,
          ...(hourlyRateOverride
            ? { wageMode: 'monthly_hourly', fixedSalaryConfig: null }
            : {
                ...(defaultDetail.wageMode ? { wageMode: defaultDetail.wageMode } : {}),
                ...(defaultDetail.fixedSalaryConfig ? { fixedSalaryConfig: defaultDetail.fixedSalaryConfig } : {}),
                ...(defaultDetail.wageHistory ? { wageHistory: defaultDetail.wageHistory } : {}),
                ...(defaultDetail.weeklyRestDays ? { weeklyRestDays: defaultDetail.weeklyRestDays } : {})
              }),
          isSecondment: true,
          secondmentId: sec.id,
          secondmentScheduleType: sec.scheduleType || 'variable'
        });
      }
    });
  }

  let totalHours = 0;
  let totalBaseEarnings = 0;
  let totalApprovedOvertimeHours = 0;
  let totalPendingOvertimeHours = 0;
  let totalOvertimeEarnings = 0;
  let totalAbsenceDaysCount = 0;
  let totalAbsenceDeduction = 0;
  let totalUnpaidLeaveDaysCount = 0;
  let totalUnpaidLeaveDeduction = 0;
  let totalFixedPaidLeaveDaysCount = 0;
  let totalFixedPaidLeaveHours = 0;
  let totalFixedPaidLeaveEarnings = 0;
  let totalFixedHoursDeficitDaysCount = 0;
  let totalFixedHoursDeficitDeduction = 0;
  let totalFixedPendingHoursApprovalDaysCount = 0;
  let totalFixedStrictLateMinutes = 0;
  let totalFixedStrictEarlyMinutes = 0;
  let totalFixedStrictTimeDeduction = 0;
  let totalTieredLateDeduction = 0;
  let totalFixedLateDeduction = 0;
  let totalFixedLateDeductionMinutes = 0;
  const fixedLateIncidentsList = [];
  let totalAccomplishedWorkDaysCount = 0;
  let totalFixedNoShiftDaysCount = 0;
  let hasFixedSalaryBranch = false;
  let hasMonthlyHourlyBranch = false;
  let firstFixedLogicType = null;
  let anyFixedLatePolicyEnabled = false;
  let allFixedCompleted = true;
  const fixedDailyBreakdown = {};
  const fixedBranchObjs = [];
  const perBranch = {};

  const isEmpMatch = isEmpMatchGlobal;
  const empRostersPool = partition
    ? getPartitionedEmpItems(partition.rostersByEmp, emp, empId)
    : (pState.rosters || []).filter((r) => r && isEmpMatchGlobal(r.employeeId, r.employeeCode));

  const buildOtherBranchActiveDates = (bObj, isPrimaryForBranch) => {
    const otherDates = new Set();
    for (let i = 0; i < empShiftsPool.length; i++) {
      const s = empShiftsPool[i];
      if (!s || !s.date) continue;
      if (isCancelledOrRejectedShift(s)) continue;
      if (!isEmpMatchGlobal(s.employeeId, s.employeeCode)) continue;
      if (!effectiveFilterFn(s.date)) continue;
      const belongsHere = s.branchId ? isBranchMatch(s.branchId, bObj) : isPrimaryForBranch;
      if (!belongsHere) {
        otherDates.add(String(s.date).slice(0, 10));
      }
    }
    for (let i = 0; i < empRostersPool.length; i++) {
      const r = empRostersPool[i];
      if (!r) continue;
      if (r.status && r.status !== 'approved' && !r.adminApproved) continue;
      if (monthStr && r.month && String(r.month).slice(0, 7) !== String(monthStr).slice(0, 7)) continue;
      const schedMap = r.schedule || r.dailySchedule || r.days;
      if (!schedMap || typeof schedMap !== 'object') continue;
      for (let dIdx = 0; dIdx < cycleDates.length; dIdx++) {
        const dateStr = cycleDates[dIdx];
        const item = schedMap[dateStr] || schedMap[arabicWeekday(dateStr)];
        if (!item || isOffDayItem(item) || isNoShiftDayItem(item) || item.isOtherBranchShift) continue;
        const itemBranch = item.branchId || r.branchId;
        if (itemBranch && !isBranchMatch(itemBranch, bObj)) {
          otherDates.add(dateStr);
        }
      }
    }
    return otherDates;
  };

  const hasPrimaryFixedBranchInList = !isTargetFilterActive && branches.some((br) => {
    if (!br || br.isRoaming || br.hourlyRateOverride) return false;
    if (br.isSecondment && !br._isContractedBranch) return false;
    return resolveEffectiveWagePolicy(emp, br, monthStr).wageMode === 'fixed_salary';
  });

  const isSecondaryFixedOverlayBranch = (br) => Boolean(
    !isTargetFilterActive &&
    hasPrimaryFixedBranchInList &&
    br &&
    !br.hourlyRateOverride &&
    (br.isRoaming || (br.isSecondment && !br._isContractedBranch))
  );

  const orderedBranches = hasPrimaryFixedBranchInList
    ? [...branches.filter((br) => !isSecondaryFixedOverlayBranch(br)), ...branches.filter((br) => isSecondaryFixedOverlayBranch(br))]
    : branches;

  let primaryFixedRemainingCap = 0;

  orderedBranches.forEach((b) => {
    const bId = b.branchId;
    const bObj = (partition?.branchLookup && resolveBranchFast(bId, partition.branchLookup)) ||
      allBranchesList.find((br) => isBranchMatch(bId, br)) ||
      { id: bId };
    const isPrimaryBranch = isBranchMatch(emp.branchId || (emp.branchesDetails && emp.branchesDetails[0]?.branchId), bObj);

    const bPolicy = b.hourlyRateOverride
      ? { wageMode: 'monthly_hourly' }
      : resolveEffectiveWagePolicy(emp, b, monthStr);

    if (bPolicy.wageMode === 'fixed_salary') {
      hasFixedSalaryBranch = true;
      fixedBranchObjs.push(bObj);

      const isSecOverlay = isSecondaryFixedOverlayBranch(b);
      const otherBranchActiveDates = buildOtherBranchActiveDates(bObj, isPrimaryBranch);
      const fixedRes = computeFixedSalaryBranchCycle({
        emp,
        branchDetail: b,
        monthStr,
        cycleDates,
        todayStr: options.todayStr || null,
        shifts: empShiftsPool,
        requests: empRequestsPool,
        lateIncidents: empLateIncidentsPool,
        state: pState,
        otherBranchActiveDates,
        isSecondaryOverlay: isSecOverlay,
        remainingFixedCap: isSecOverlay ? primaryFixedRemainingCap : null
      });

      if (!isSecOverlay) {
        primaryFixedRemainingCap = round2(
          primaryFixedRemainingCap + Math.max(0, round2(fixedRes.monthlySalary - fixedRes.baseEarnings))
        );
      } else {
        primaryFixedRemainingCap = Math.max(0, round2(primaryFixedRemainingCap - fixedRes.baseEarnings));
      }

      if (!firstFixedLogicType) firstFixedLogicType = fixedRes.logicType;
      if (fixedRes.enableLatePenaltyPolicy) anyFixedLatePolicyEnabled = true;
      if (!isSecOverlay && !fixedRes.completedCycle) allFixedCompleted = false;

      let bActualWorkedHours = 0;
      let bNoShiftDaysCount = 0;
      const breakdownEntries = Object.entries(fixedRes.dailyBreakdownByDate || {});
      for (let i = 0; i < breakdownEntries.length; i++) {
        const [dKey, row] = breakdownEntries[i];
        if (!row) continue;
        bActualWorkedHours += row.actualWorkedHours || 0;
        if (row.isNoShift) bNoShiftDaysCount += 1;

        const prevMerged = fixedDailyBreakdown[dKey];
        if (!prevMerged || (prevMerged.isOtherBranch && !row.isOtherBranch) || (prevMerged.shiftsCount === 0 && row.shiftsCount > 0)) {
          fixedDailyBreakdown[dKey] = row;
        }
      }
      bActualWorkedHours = round2(bActualWorkedHours);
      const bPaidLeaveHours = round2(fixedRes.paidLeaveDaysCount * bPolicy.workHoursPerDay);
      const bPaidLeaveEarnings = round2(fixedRes.paidLeaveDaysCount * fixedRes.dailyRate);
      const bTotalHours = round2(bActualWorkedHours + bPaidLeaveHours);

      perBranch[bId] = {
        branchId: bId,
        branchName: bObj.name || b.branchName || '',
        hireDate: resolveEffectiveBranchHireDate(emp, b) || null,
        isArchivedTerminationGrace: Boolean(b.isArchivedTerminationGrace),
        wageMode: 'fixed_salary',
        fixedLogicType: fixedRes.logicType,
        enableLatePenaltyPolicy: fixedRes.enableLatePenaltyPolicy,
        countLeavesInFixedFull: fixedRes.countLeavesInFixedFull !== false,
        isRosterLinked: fixedRes.isRosterLinked !== false,
        scheduledRestDaysCount: fixedRes.scheduledRestDaysCount || 0,
        accomplishedWorkDaysCount: fixedRes.accomplishedWorkDaysCount,
        paidWorkDaysCount: fixedRes.paidWorkDaysCount,
        elapsedCalendarDaysCount: fixedRes.elapsedCalendarDaysCount,
        cycleTotalDaysCount: fixedRes.cycleTotalDaysCount,
        proRataDailyRate: fixedRes.proRataDailyRate,
        completedCycle: fixedRes.completedCycle,
        hours: bTotalHours,
        actualWorkedHours: bActualWorkedHours,
        actualWorkedEarnings: round2(Math.max(0, fixedRes.baseEarnings - bPaidLeaveEarnings)),
        baseEarnings: fixedRes.baseEarnings,
        netBaseEarnings: fixedRes.netBaseEarnings,
        rate: fixedRes.hourlyRate,
        dailyRate: fixedRes.dailyRate,
        hourlyRate: fixedRes.hourlyRate,
        minuteRate: fixedRes.minuteRate,
        effectiveSalary: fixedRes.monthlySalary,
        monthlySalary: (b.isRoaming || isSecOverlay || b.isArchivedTerminationGrace) ? 0 : fixedRes.monthlySalary,
        contractualMonthlySalary: (b.isRoaming || isSecOverlay || b.isArchivedTerminationGrace) ? 0 : fixedRes.monthlySalary,
        absenceDaysCount: fixedRes.absenceDaysCount,
        noShiftDaysCount: bNoShiftDaysCount,
        absenceDeduction: fixedRes.absenceDeduction,
        unpaidLeaveDaysCount: fixedRes.unpaidLeaveDaysCount,
        unpaidLeaveDeduction: fixedRes.unpaidLeaveDeduction,
        hoursDeficitDaysCount: fixedRes.hoursDeficitDaysCount,
        fixedHoursDeficitDeduction: fixedRes.fixedHoursDeficitDeduction,
        pendingHoursApprovalDaysCount: fixedRes.pendingHoursApprovalDaysCount,
        fixedStrictLateMinutes: fixedRes.fixedStrictLateMinutes,
        fixedStrictEarlyMinutes: fixedRes.fixedStrictEarlyMinutes,
        fixedStrictTimeDeduction: fixedRes.fixedStrictTimeDeduction,
        tieredLateDeduction: fixedRes.tieredLateDeduction,
        lateDeduction: fixedRes.lateDeduction,
        approvedOtHours: fixedRes.approvedOtHours,
        pendingOtHours: fixedRes.pendingOtHours,
        otEarnings: fixedRes.otEarnings,
        paidLeaveDaysCount: fixedRes.paidLeaveDaysCount,
        paidLeaveHours: bPaidLeaveHours,
        paidLeaveEarnings: bPaidLeaveEarnings,
        dailyBreakdownByDate: fixedRes.dailyBreakdownByDate,
        inheritedPrimarySalary: false
      };

      totalHours += bActualWorkedHours;
      totalBaseEarnings = round2(totalBaseEarnings + fixedRes.baseEarnings);
      totalApprovedOvertimeHours = round2(totalApprovedOvertimeHours + fixedRes.approvedOtHours);
      totalPendingOvertimeHours = round2(totalPendingOvertimeHours + fixedRes.pendingOtHours);
      totalOvertimeEarnings = round2(totalOvertimeEarnings + fixedRes.otEarnings);
      totalAbsenceDaysCount += fixedRes.absenceDaysCount;
      totalAbsenceDeduction = round2(totalAbsenceDeduction + fixedRes.absenceDeduction);
      totalUnpaidLeaveDaysCount += fixedRes.unpaidLeaveDaysCount;
      totalUnpaidLeaveDeduction = round2(totalUnpaidLeaveDeduction + fixedRes.unpaidLeaveDeduction);
      totalFixedPaidLeaveDaysCount += fixedRes.paidLeaveDaysCount;
      totalFixedPaidLeaveHours = round2(totalFixedPaidLeaveHours + bPaidLeaveHours);
      totalFixedPaidLeaveEarnings = round2(totalFixedPaidLeaveEarnings + bPaidLeaveEarnings);
      totalFixedHoursDeficitDaysCount += fixedRes.hoursDeficitDaysCount;
      totalFixedHoursDeficitDeduction = round2(totalFixedHoursDeficitDeduction + fixedRes.fixedHoursDeficitDeduction);
      totalFixedPendingHoursApprovalDaysCount += fixedRes.pendingHoursApprovalDaysCount;
      totalFixedStrictLateMinutes += fixedRes.fixedStrictLateMinutes;
      totalFixedStrictEarlyMinutes += fixedRes.fixedStrictEarlyMinutes;
      totalFixedStrictTimeDeduction = round2(totalFixedStrictTimeDeduction + fixedRes.fixedStrictTimeDeduction);
      totalTieredLateDeduction = round2(totalTieredLateDeduction + fixedRes.tieredLateDeduction);
      totalFixedLateDeduction = round2(totalFixedLateDeduction + fixedRes.lateDeduction);
      totalFixedLateDeductionMinutes += fixedRes.lateDeductionMinutes;
      if (Array.isArray(fixedRes.lateIncidentsList) && fixedRes.lateIncidentsList.length > 0) {
        fixedLateIncidentsList.push(...fixedRes.lateIncidentsList);
      }
      totalAccomplishedWorkDaysCount += fixedRes.accomplishedWorkDaysCount;
      totalFixedNoShiftDaysCount += bNoShiftDaysCount;
      return;
    }

    hasMonthlyHourlyBranch = true;

    const { salary: effectiveBranchSalary, inheritedPrimarySalary } = resolveEffectiveBranchSalary(b, emp);

    const rates = calculateRatesAndSalaries({
      salaryInput: effectiveBranchSalary,
      workHoursPerDay: b.workHoursPerDay || b.workHours || 8,
      workDaysPerMonth: b.workDaysPerMonth || b.workDays || 26,
      breakHours: b.breakHours || 0
    });

    let { dailyRate, hourlyRate: rate, monthlySalary } = rates;
    if (b.hourlyRateOverride) {
      rate = b.hourlyRateOverride;
      dailyRate = rate * (parseFloat(b.workHoursPerDay || b.workHours) || 8);
      monthlySalary = dailyRate * (parseFloat(b.workDaysPerMonth || b.workDays) || 26);
    }

    const bShiftsRaw = empShiftsPool.filter((s) => {
      if (isCancelledOrRejectedShift(s)) return false;
      if (!isEmpMatch(s.employeeId, s.employeeCode)) return false;
      if (!effectiveFilterFn(s.date)) return false;
      if (s.branchId) {
        return isBranchMatch(s.branchId, bObj);
      }
      const primaryBId = emp.branchId || branches[0]?.branchId;
      return isBranchMatch(primaryBId, bObj);
    });

    const bShifts = deduplicateShiftClusters(bShiftsRaw, { windowMinutes: 60, groupByBranch: false });

    const hours = bShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, pState), 0);
    const baseEarnings = hours * rate;

    let approvedOtHours = 0;
    let pendingOtHours = 0;
    const matchedShiftDates = new Set();
    bShifts.forEach((s) => {
      const metrics = calculateShiftMetrics(s, pState);
      if (metrics.isOvertimeApproved && metrics.overtimeHours > 0) {
        approvedOtHours += metrics.overtimeHours;
        if (s.date) matchedShiftDates.add(s.date);
      } else if (metrics.overtimeStatus === 'pending' && metrics.overtimeHours > 0) {
        pendingOtHours += metrics.overtimeHours;
      }
    });

    const nonCancelledEmpShiftIds = new Set(
      empShiftsPool
        .filter((s) => s && s.id && !s.isCancelled && s.status !== 'cancelled' && s.status !== 'rejected' && !s.isRejectedPhoto)
        .map((s) => String(s.id))
    );

    const standaloneOtRequests = empRequestsPool.filter((r) => {
      if (!r) return false;
      if (!isEmpMatch(r.employeeId, r.employeeCode)) return false;
      const isOtType = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
      if (!isOtType) return false;
      const isApproved = (r.status === 'approved' || r.adminApproved === true) && r.status !== 'rejected' && !r.isCancelled;
      if (!isApproved) return false;
      const rDate = r.date || r.targetDate;
      if (!rDate || !effectiveFilterFn(rDate)) return false;
      // 🛡️ عزل الفروع التام: منع تسرب طلبات الإضافي الخاصة بفرع آخر عند احتساب فرع محدد أو الدوران على فروع الموظف
      if (r.branchId) {
        if (!isBranchMatch(r.branchId, bObj)) return false;
      } else if (!isPrimaryBranch) {
        return false;
      }
      if (r.shiftId && (bShifts.some((s) => s.id === r.shiftId) || nonCancelledEmpShiftIds.has(String(r.shiftId)))) return false;
      if (matchedShiftDates.has(rDate)) return false;
      return true;
    });

    standaloneOtRequests.forEach((r) => {
      const otH = parseFloat(r.hours || r.overtimeHours || r.amount) || 0;
      if (otH > 0) approvedOtHours += otH;
    });

    approvedOtHours = Math.round(approvedOtHours * 100) / 100;
    pendingOtHours = Math.round(pendingOtHours * 100) / 100;
    const otEarnings = Math.round(approvedOtHours * rate * 100) / 100;

    let absenceDaysCount = 0;
    let noShiftDaysCount = 0;
    const absenceDeduction = 0;
    const isFlexibleSchedule = isVariableScheduleEmployee(emp);
    if (!isFlexibleSchedule) {
      const cycleStats = collectEmployeeCycleAbsenceAndNoShift(
        empId,
        monthStr,
        pState,
        emp,
        empShiftsPool,
        isTargetFilterActive ? targetBranchId : (branches.length > 1 ? bId : null)
      );
      noShiftDaysCount = cycleStats.noShiftDaysCount;
      if (isPrimaryBranch || (!isTargetFilterActive && bId === branches[0]?.branchId)) {
        absenceDaysCount = cycleStats.absenceDaysCount;
        totalAbsenceDaysCount += absenceDaysCount;
      }
    }

    perBranch[bId] = {
      branchId: bId,
      branchName: bObj.name || b.branchName || '',
      hireDate: resolveEffectiveBranchHireDate(emp, b) || null,
      isArchivedTerminationGrace: Boolean(b.isArchivedTerminationGrace),
      wageMode: 'monthly_hourly',
      fixedLogicType: null,
      hours,
      actualWorkedHours: hours,
      actualWorkedEarnings: baseEarnings,
      baseEarnings,
      rate,
      dailyRate,
      hourlyRate: rate,
      effectiveSalary: effectiveBranchSalary,
      monthlySalary: (b.isRoaming || (b.isArchivedTerminationGrace && hours === 0 && baseEarnings === 0)) ? 0 : monthlySalary,
      contractualMonthlySalary: (b.isRoaming || (b.isArchivedTerminationGrace && hours === 0 && baseEarnings === 0)) ? 0 : monthlySalary,
      absenceDaysCount,
      noShiftDaysCount,
      absenceDeduction,
      approvedOtHours,
      pendingOtHours,
      otEarnings,
      paidLeaveDaysCount: 0,
      paidLeaveHours: 0,
      paidLeaveEarnings: 0,
      unpaidLeaveDaysCount: 0,
      inheritedPrimarySalary
    };

    totalHours += hours;
    totalBaseEarnings += baseEarnings;
    totalApprovedOvertimeHours += approvedOtHours;
    totalPendingOvertimeHours += pendingOtHours;
    totalOvertimeEarnings += otEarnings;
  });

  const isPrimaryForAdjustments = !isTargetFilterActive || isBranchMatch(emp.branchId || (emp.branchesDetails && emp.branchesDetails[0]?.branchId), targetBranchObj);

  const empAdjs = empAdjsPool.filter((a) => {
    if (!isEmpMatchGlobal(a.employeeId, a.employeeCode)) return false;
    if (!effectiveFilterFn(a.date)) return false;
    if (isTargetFilterActive) {
      if (a.branchId) return isBranchMatch(a.branchId, targetBranchObj);
      return isPrimaryForAdjustments;
    }
    return true;
  });

  const existingAdjReqIds = new Set(empAdjs.map((a) => a.requestId || a.id).filter(Boolean));

  const unmappedPenaltyRequests = empRequestsPool.filter((r) => {
    if (!r) return false;
    if (!isEmpMatchGlobal(r.employeeId, r.employeeCode)) return false;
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
      r.source === 'system_lateness' ||
      (typeof r.ruleTitle === 'string' && r.ruleTitle.includes('تأخير')) ||
      (typeof r.reason === 'string' && (r.reason.includes('تأخر الموظف') || r.reason.includes('جزاء تأخير')))
    );
    if (isAttendanceOrLate) return false;

    const isPen = r.type === 'penalty' || r.type === 'disciplinary_penalty' || r.subType === 'disciplinary_penalty' || r.type === 'violation' || r.type === 'deduction' || idStr.startsWith('disc_');
    if (!isPen) return false;
    if (isVariableScheduleEmployee(emp)) {
      const isEarlyOrLate = r.type === 'early_exit' || r.subType === 'early_exit' || r.type === 'lateness' || r.subType === 'lateness' || idStr.startsWith('req_early_') || idStr.startsWith('req_late_');
      if (isEarlyOrLate) return false;
    }
    if (existingAdjReqIds.has(r.id) || existingAdjReqIds.has(`adj_pen_${r.id}`) || existingAdjReqIds.has(`adj_disc_${r.id}`)) return false;
    const rDate = r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    if (!rDate || !effectiveFilterFn(rDate)) return false;
    if (isTargetFilterActive) {
      if (r.branchId) return isBranchMatch(r.branchId, targetBranchObj);
      return isPrimaryForAdjustments;
    }
    return true;
  });

  const unmappedPenaltyTotal = unmappedPenaltyRequests.reduce((acc, r) => {
    let amt = parseFloat(r.amount || r.penaltyAmount || r.deductionFixedAmount) || 0;
    if (!amt && (r.deductionDays || r.penaltyDays || r.impactType === 'deduction_days')) {
      const days = parseFloat(r.deductionDays || r.penaltyDays || r.impactVal || 1);
      const workDays = parseFloat(emp.workDaysPerMonth || emp.workDays) || 26;
      const salary = parseFloat(emp.salary) || 0;
      const dRate = r.dailyRate ? parseFloat(r.dailyRate) : (workDays > 0 ? salary / workDays : salary / 30);
      amt = Math.round(dRate * days * 100) / 100;
    }
    return acc + amt;
  }, 0);

  const manualDeductionsList = [
    ...empAdjs
      .filter((a) => {
        if (!a) return false;
        const aId = String(a.id || '');
        if (aId.startsWith('adj_late_') || aId.startsWith('late_inc_') || a.source === 'late_penalty_engine') return false;
        if (a.reason && (a.reason.includes('تأخير') || a.reason.includes('تأخر'))) return false;
        return a.type === 'deduction' || a.type === 'penalty' || a.type === 'خصم' || a.type === 'shortage';
      })
      .map((a) => ({
        id: a.id,
        date: a.date,
        type: a.type,
        typeLabel: (a.type === 'shortage' || (a.reason && (a.reason.includes('عجز') || a.reason.includes('جرد')))) ? '📦 عجز جرد / بضاعة' : '⚖️ جزاء إداري معتمد',
        amount: parseFloat(a.amount) || 0,
        reason: a.reason || a.notes || a.description || 'خصم إداري'
      })),
    ...unmappedPenaltyRequests.map((r) => {
      let amt = parseFloat(r.amount || r.penaltyAmount || r.deductionFixedAmount) || 0;
      if (!amt && (r.deductionDays || r.penaltyDays || r.impactType === 'deduction_days')) {
        const days = parseFloat(r.deductionDays || r.penaltyDays || r.impactVal || 1);
        const workDays = parseFloat(emp.workDaysPerMonth || emp.workDays) || 26;
        const salary = parseFloat(emp.salary) || 0;
        const dRate = r.dailyRate ? parseFloat(r.dailyRate) : (workDays > 0 ? salary / workDays : salary / 30);
        amt = Math.round(dRate * days * 100) / 100;
      }
      return {
        id: r.id,
        date: r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : ''),
        type: r.type,
        typeLabel: (r.type === 'shortage' || (r.reason && (r.reason.includes('عجز') || r.reason.includes('جرد')))) ? '📦 عجز جرد / بضاعة' : '⚖️ جزاء تأديبي إداري',
        amount: amt,
        reason: r.reason || r.ruleTitle || r.details || 'جزاء إداري'
      };
    })
  ];

  const unmappedBonusRequests = empRequestsPool.filter((r) => {
    if (!r) return false;
    if (!isEmpMatchGlobal(r.employeeId, r.employeeCode)) return false;
    const isApproved = (r.status === 'approved' || r.adminApproved === true) && !r.isCancelled && r.status !== 'cancelled';
    if (!isApproved) return false;
    if (r.type !== 'bonus') return false;
    if (existingAdjReqIds.has(r.id) || existingAdjReqIds.has(`adj_bonus_${r.id}`)) return false;
    const rDate = r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    if (!rDate || !effectiveFilterFn(rDate)) return false;
    if (isTargetFilterActive) {
      if (r.branchId) return isBranchMatch(r.branchId, targetBranchObj);
      return isPrimaryForAdjustments;
    }
    return true;
  });
  const unmappedBonusTotal = unmappedBonusRequests.reduce((acc, r) => acc + (parseFloat(r.amount) || 0), 0);

  const totalBonus = empAdjs.filter((a) => a.type === 'bonus' || a.type === 'مكافأة').reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0) + unmappedBonusTotal;
  const manualDeduction = empAdjs.filter((a) => {
    if (!a) return false;
    const aId = String(a.id || '');
    if (aId.startsWith('adj_late_') || aId.startsWith('late_inc_') || a.source === 'late_penalty_engine') return false;
    if (a.reason && (a.reason.includes('تأخير') || a.reason.includes('تأخر'))) return false;
    return a.type === 'deduction' || a.type === 'penalty' || a.type === 'خصم';
  }).reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0) + unmappedPenaltyTotal;

  const isFlexibleSchedule = isVariableScheduleEmployee(emp);
  const isFlexibleScheduleEmp = isFlexibleSchedule;
  const shouldRunLegacyLatePenalty = !isFlexibleScheduleEmp && (hasMonthlyHourlyBranch || !hasFixedSalaryBranch);
  const isItemFromFixedBranch = (itemBranchId) => {
    if (!hasFixedSalaryBranch || fixedBranchObjs.length === 0) return false;
    if (itemBranchId) return fixedBranchObjs.some((fb) => isBranchMatch(itemBranchId, fb));
    const primaryBId = emp.branchId || branches[0]?.branchId;
    return primaryBId ? fixedBranchObjs.some((fb) => isBranchMatch(primaryBId, fb)) : false;
  };

  const empApprovedLateRequests = !shouldRunLegacyLatePenalty ? [] : empRequestsPool.filter((r) => {
    if (!r) return false;
    if (!isEmpMatchGlobal(r.employeeId, r.employeeCode)) return false;
    const isLateType = (
      String(r.id || '').startsWith('req_late_inc_') ||
      String(r.id || '').startsWith('req_late_') ||
      r.type === 'lateness' ||
      r.type === 'late_penalty' ||
      r.subType === 'lateness' ||
      r.source === 'late_penalty_engine'
    );
    if (!isLateType) return false;
    const isApp = (r.status === 'approved' || r.adminApproved === true) && !r.isCancelled && !r.waived && r.status !== 'cancelled' && r.status !== 'rejected';
    if (!isApp) return false;
    if (r.objection?.status === 'approved') return false;
    const rDate = r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '');
    if (!rDate || !effectiveFilterFn(rDate)) return false;

    const isShiftWaivedOnDate = empShiftsPool.some(
      (s) => s && s.date === rDate && isEmpMatchGlobal(s.employeeId, s.employeeCode) && (s.latePenaltyExempt === true || s.latePenaltyWaived === true)
    );
    if (isShiftWaivedOnDate) return false;

    const isIncidentWaivedOnDate = empLateIncidentsPool.some(
      (i) => i && i.date === rDate && isEmpMatchGlobal(i.employeeId, i.employeeCode) && (i.status === 'cancelled' || i.isCancelled || i.waived || i.actionType === 'grace' || i.status === 'approved_permission_exempt')
    );
    if (isIncidentWaivedOnDate) return false;

    const isObjectionApprovedOnReq = empRequestsPool.some(
      (obj) =>
        obj &&
        obj.id !== r.id &&
        (obj.type === 'penalty_objection' || obj.type === 'objection') &&
        (obj.status === 'approved' || obj.adminApproved === true || obj.objection?.status === 'approved') &&
        (obj.penaltyId === r.id || obj.id === `obj_${r.id}` || (isEmpMatchGlobal(obj.employeeId, obj.employeeCode) && obj.date === rDate))
    );
    if (isObjectionApprovedOnReq) return false;

    const rSched = getScheduledShiftForDate(emp.id, rDate, pState, r.branchId);
    if (!rSched || isOffDayItem(rSched) || isNoShiftDayItem(rSched) || !rSched.start) return false;
    const rMatchShift = empShiftsPool.find((s) => s && s.date === rDate && isEmpMatchGlobal(s.employeeId, s.employeeCode));
    const rPunchIn = r.actualTime || r.actualPunchInTime || rMatchShift?.timeIn;
    if (rPunchIn && rSched.start) {
      const rDiff = calculateLatenessMinutes(rSched.start, rPunchIn);
      if (rDiff <= 0) return false;
    }

    if (isTargetFilterActive) {
      if (r.branchId) return isBranchMatch(r.branchId, targetBranchObj);
      return isPrimaryForAdjustments;
    }
    if (hasFixedSalaryBranch && isItemFromFixedBranch(r.branchId)) return false;
    return true;
  });

  let empLateIncidents = [];
  let allDynamicIncidents = [];
  let dynamicSucceeded = false;
  if (shouldRunLegacyLatePenalty) {
    try {
      const recalcRes = recalculateEmployeeCycleLateness({
        employeeId: emp.id,
        cycleFilterFn: effectiveFilterFn,
        state: pState,
        payrollCycleId: (monthStr && typeof monthStr === 'string' && monthStr.length >= 7) ? monthStr.slice(0, 7) : null
      });
      if (recalcRes && Array.isArray(recalcRes.incidents)) {
        dynamicSucceeded = true;
        allDynamicIncidents = recalcRes.incidents;
        empLateIncidents = recalcRes.incidents.filter((i) => {
          if (!i) return false;
          if (i.status === 'cancelled' || i.isCancelled || i.waived || i.actionType === 'grace') return false;
          if (i.status === 'approved_permission_exempt') return false;
          if (i.objection?.status === 'approved') return false;
          if (parseFloat(i.deductionMinutes) <= 0 && parseFloat(i.penaltyAmount) <= 0) return false;
          if (isTargetFilterActive) {
            if (i.branchId) return isBranchMatch(i.branchId, targetBranchObj);
            return isPrimaryForAdjustments;
          }
          if (hasFixedSalaryBranch && isItemFromFixedBranch(i.branchId)) return false;
          return true;
        });
      }
    } catch (err) {
      console.warn('[payrollSummaryEngine] Dynamic lateness calculation fallback:', err);
    }

    if (!dynamicSucceeded && empLateIncidentsPool.length > 0) {
      empLateIncidents = empLateIncidentsPool.filter((i) => {
        if (!i) return false;
        if (!isEmpMatchGlobal(i.employeeId, i.employeeCode)) return false;
        if (!effectiveFilterFn(i.date)) return false;
        if (i.status === 'cancelled' || i.isCancelled || i.waived || i.actionType === 'grace') return false;
        if (i.status === 'approved_permission_exempt') return false;
        if (i.objection?.status === 'approved') return false;
        if (parseFloat(i.deductionMinutes) <= 0 && parseFloat(i.penaltyAmount) <= 0) return false;

        const isShiftWaivedOnDate = empShiftsPool.some(
          (s) => s && s.date === i.date && isEmpMatchGlobal(s.employeeId, s.employeeCode) && (s.latePenaltyExempt === true || s.latePenaltyWaived === true)
        );
        if (isShiftWaivedOnDate) return false;

        const isObjectionApprovedOnInc = empRequestsPool.some(
          (r) =>
            r &&
            (r.type === 'penalty_objection' || r.type === 'objection') &&
            (r.status === 'approved' || r.adminApproved === true || r.objection?.status === 'approved') &&
            (r.penaltyId === i.id || r.id === `obj_inc_${i.id}` || (isEmpMatchGlobal(r.employeeId, r.employeeCode) && r.date === i.date))
        );
        if (isObjectionApprovedOnInc) return false;

        const isAssociatedReqCancelled = empRequestsPool.some(
          (r) =>
            r &&
            (String(r.id) === `req_${i.id}` || r.penaltyId === i.id) &&
            (r.status === 'cancelled' || r.isCancelled === true || r.waived === true)
        );
        if (isAssociatedReqCancelled) return false;

        const iSched = getScheduledShiftForDate(emp.id, i.date, pState, i.branchId);
        if (!iSched || isOffDayItem(iSched) || isNoShiftDayItem(iSched) || !iSched.start) return false;
        const iMatchShift = empShiftsPool.find((s) => s && s.date === i.date && isEmpMatchGlobal(s.employeeId, s.employeeCode));
        const iPunchIn = i.actualPunchInTime || iMatchShift?.timeIn;
        if (iPunchIn && iSched.start) {
          const iDiff = calculateLatenessMinutes(iSched.start, iPunchIn);
          if (iDiff <= 0) return false;
        }

        if (isTargetFilterActive) {
          if (i.branchId) return isBranchMatch(i.branchId, targetBranchObj);
          return isPrimaryForAdjustments;
        }
        if (hasFixedSalaryBranch && isItemFromFixedBranch(i.branchId)) return false;
        return true;
      });
    }
  }

  const matchedDatesOrReqIds = new Set();

  empShiftsPool.forEach((s) => {
    if (s && isEmpMatchGlobal(s.employeeId, s.employeeCode)) {
      if (s.latePenaltyExempt || s.latePenaltyWaived) {
        matchedDatesOrReqIds.add(`${s.date}_${s.branchId || ''}`);
        matchedDatesOrReqIds.add(s.date);
      } else {
        const sSched = getScheduledShiftForDate(emp.id, s.date, pState, s.branchId);
        if (!sSched || isOffDayItem(sSched) || isNoShiftDayItem(sSched) || (s.timeIn && sSched.start && calculateLatenessMinutes(sSched.start, s.timeIn) <= 0)) {
          matchedDatesOrReqIds.add(`${s.date}_${s.branchId || ''}`);
          matchedDatesOrReqIds.add(s.date);
        }
      }
    }
  });
  empLateIncidentsPool.forEach((inc) => {
    if (inc && isEmpMatchGlobal(inc.employeeId, inc.employeeCode) && (inc.status === 'cancelled' || inc.isCancelled || inc.waived || inc.actionType === 'grace' || inc.status === 'approved_permission_exempt')) {
      matchedDatesOrReqIds.add(inc.id);
      matchedDatesOrReqIds.add(`req_${inc.id}`);
      matchedDatesOrReqIds.add(`late_inc_${inc.id}`);
      matchedDatesOrReqIds.add(`${inc.date}_${inc.branchId || ''}`);
      matchedDatesOrReqIds.add(inc.date);
    }
  });
  empRequestsPool.forEach((r) => {
    if (!r) return;
    if (isEmpMatchGlobal(r.employeeId, r.employeeCode) && (r.type === 'penalty_objection' || r.type === 'objection') && (r.status === 'approved' || r.adminApproved)) {
      if (r.penaltyId) {
        matchedDatesOrReqIds.add(r.penaltyId);
        matchedDatesOrReqIds.add(`req_${r.penaltyId}`);
        matchedDatesOrReqIds.add(`late_inc_${r.penaltyId}`);
      }
      if (r.date) {
        matchedDatesOrReqIds.add(`${r.date}_${r.branchId || ''}`);
        matchedDatesOrReqIds.add(r.date);
      }
    }
  });

  let totalLateDedAmt = 0;
  let totalLateDedMins = 0;
  const lateIncidentsList = [];

  // 🛡️ تسجيل جميع الوقائع المحسوبة ديناميكياً (بما فيها السماح والملغاة) لمنع تسرب طلبات قديمة متروكة لنفس اليوم
  if (dynamicSucceeded && Array.isArray(allDynamicIncidents)) {
    allDynamicIncidents.forEach((inc) => {
      if (!inc) return;
      const incIdStr = String(inc.id || '');
      const cleanId = incIdStr.replace(/^late_inc_/, '');
      if (incIdStr) {
        matchedDatesOrReqIds.add(incIdStr);
        matchedDatesOrReqIds.add(`req_${incIdStr}`);
      }
      if (cleanId) {
        matchedDatesOrReqIds.add(`req_late_inc_${cleanId}`);
      }
      if (inc.date) {
        matchedDatesOrReqIds.add(`${inc.date}_${inc.branchId || ''}`);
        matchedDatesOrReqIds.add(inc.date);
      }
    });
  }

  empLateIncidents.forEach((inc) => {
    const incIdStr = String(inc.id || '');
    const cleanId = incIdStr.replace(/^late_inc_/, '');
    const matchingReq = empApprovedLateRequests.find((r) =>
      String(r.id) === `req_${incIdStr}` ||
      String(r.id) === `req_late_inc_${cleanId}` ||
      String(r.penaltyId) === incIdStr ||
      (r.date && r.date === inc.date && (!r.branchId || String(r.branchId) === String(inc.branchId)))
    );

    if (matchingReq) {
      matchedDatesOrReqIds.add(matchingReq.id);
      matchedDatesOrReqIds.add(`${matchingReq.date}_${matchingReq.branchId || ''}`);
      if (matchingReq.date) matchedDatesOrReqIds.add(matchingReq.date);
    }

    const incAmt = parseFloat(inc.penaltyAmount) || 0;
    const reqAmt = matchingReq ? (parseFloat(matchingReq.amount) || 0) : 0;
    const useReqOverride = Boolean(
      matchingReq && (
        !dynamicSucceeded ||
        (matchingReq.isManualOverride && !inc.isManualOverride)
      )
    );
    const effAmt = useReqOverride ? Math.max(incAmt, reqAmt) : incAmt;

    const incMins = parseFloat(inc.deductionMinutes) || 0;
    const reqMins = matchingReq ? (parseFloat(matchingReq.deductionMinutes || matchingReq.impactVal) || 0) : 0;
    const effMins = useReqOverride ? Math.max(incMins, reqMins) : incMins;

    totalLateDedAmt += effAmt;
    totalLateDedMins += effMins;

    if (effMins > 0 || effAmt > 0) {
      lateIncidentsList.push({
        ...inc,
        deductionMinutes: effMins,
        penaltyAmount: effAmt
      });
    }
  });

  empApprovedLateRequests.forEach((req) => {
    const reqKey = `${req.date}_${req.branchId || ''}`;
    if (!matchedDatesOrReqIds.has(req.id) && !matchedDatesOrReqIds.has(reqKey) && !(req.date && matchedDatesOrReqIds.has(req.date))) {
      const reqAmt = parseFloat(req.amount) || 0;
      const reqMins = parseFloat(req.deductionMinutes || req.impactVal) || 0;
      totalLateDedAmt += reqAmt;
      totalLateDedMins += reqMins;

      if (reqMins > 0 || reqAmt > 0) {
        const extractedTierName = req.tierName ||
          (typeof req.ruleTitle === 'string' && req.ruleTitle.includes('جزاء تأخير:')
            ? req.ruleTitle.replace(/^جزاء تأخير:\s*/, '').split('(')[0].trim()
            : 'جزاء تأخير معتمد');
        lateIncidentsList.push({
          id: req.id,
          date: req.date,
          branchId: req.branchId || emp.branchId,
          branchName: req.branchName || 'الفرع الرئيسي',
          scheduledStartTime: req.scheduledStart || req.scheduledTime || req.scheduledStartTime || '—',
          actualPunchInTime: req.actualIn || req.actualTime || req.actualPunchInTime || '—',
          lateMinutes: req.latenessMinutes || req.lateMinutes || reqMins,
          tierName: extractedTierName || 'جزاء تأخير معتمد',
          occurrenceNumber: req.occurrenceNumber || req.occurrence || 1,
          actionLabel: req.suggestedAction || req.actionLabel || `خصم ${reqMins} دقيقة`,
          deductionMinutes: reqMins,
          penaltyAmount: reqAmt,
          status: 'approved'
        });
      }
    }
  });

  if (hasFixedSalaryBranch && fixedLateIncidentsList.length > 0) {
    lateIncidentsList.push(...fixedLateIncidentsList);
  }
  lateIncidentsList.sort((a, b2) => (a.date || '').localeCompare(b2.date || ''));

  const legacyLateDeduction = shouldRunLegacyLatePenalty ? Math.round(totalLateDedAmt * 100) / 100 : 0;
  const legacyLateDeductionMinutes = shouldRunLegacyLatePenalty ? totalLateDedMins : 0;
  const lateDeduction = hasFixedSalaryBranch
    ? round2(legacyLateDeduction + totalFixedLateDeduction)
    : legacyLateDeduction;
  const lateDeductionMinutes = hasFixedSalaryBranch
    ? (legacyLateDeductionMinutes + totalFixedLateDeductionMinutes)
    : legacyLateDeductionMinutes;

  const activeTargetMonth = (monthStr && typeof monthStr === 'string' && monthStr.length >= 7)
    ? monthStr.slice(0, 7)
    : null;

  const loanCalculation = computeEmployeeLoanDeductionsForPeriod(
    empId,
    activeTargetMonth,
    pState,
    targetBranchId || null
  );
  const loanDeduction = loanCalculation.totalDeduction;
  const loansBreakdown = loanCalculation.items;
  const deferredLoansBreakdown = loanCalculation.deferredItems || [];
  const cashLoanDeduction = loanCalculation.cashLoanDeduction !== undefined
    ? loanCalculation.cashLoanDeduction
    : round2(
      (loansBreakdown || [])
        .filter((it) => !['meds', 'credit_medicine', 'medication'].includes(String(it?.type || '').trim().toLowerCase()))
        .reduce((s, it) => s + (parseFloat(it?.deductedThisMonth) || 0), 0)
    );
  const medsDeduction = loanCalculation.medsDeduction !== undefined
    ? loanCalculation.medsDeduction
    : round2(
      (loansBreakdown || [])
        .filter((it) => ['meds', 'credit_medicine', 'medication'].includes(String(it?.type || '').trim().toLowerCase()))
        .reduce((s, it) => s + (parseFloat(it?.deductedThisMonth) || 0), 0)
    );

  const primaryBranchId = branches[0]?.branchId;
  const branchRateInfo = perBranch[primaryBranchId] || Object.values(perBranch)[0] || { rate: 0, dailyRate: 0 };
  const rate = branches.length === 1 ? branchRateInfo.rate : (totalHours > 0 ? totalBaseEarnings / totalHours : branchRateInfo.rate);
  const dailyRate = branchRateInfo.dailyRate || (branches.length === 1 ? (branchRateInfo.rate * (parseFloat(branches[0]?.workHoursPerDay) || 8)) : (rate * 8));

  const empApprovedLeaves = getEmployeeApprovedLeaves(emp, pState, effectiveFilterFn);
  const sortedEmpLeaves = [...empApprovedLeaves].sort((a, b2) => {
    const aAdmin = Boolean(a.grantedByAdmin || a.adminApproved);
    const bAdmin = Boolean(b2.grantedByAdmin || b2.adminApproved);
    if (aAdmin !== bAdmin) return aAdmin ? -1 : 1;
    const aT = new Date(a.createdAt || a.startDate || 0).getTime();
    const bT = new Date(b2.createdAt || b2.startDate || 0).getTime();
    return bT - aT;
  });

  const leaveDatesMap = new Map();
  const leaveFinancialPolicies = pState?.orgSettings?.leaveFinancialPolicies || state?.orgSettings?.leaveFinancialPolicies || {};
  sortedEmpLeaves.forEach((l) => {
    const lStartRaw = l.startDate || l.date;
    const lEndRaw = l.endDate || l.date || lStartRaw;
    const lStart = lStartRaw ? String(lStartRaw).trim().slice(0, 10) : '';
    const lEnd = lEndRaw ? String(lEndRaw).trim().slice(0, 10) : lStart;
    if (!lStart) return;

    const lTypeClean = String(l.leaveType || l.type || 'annual').trim().toLowerCase();
    const isUnpaid = lTypeClean === 'unpaid' ||
      l.type === 'unpaid_leave' ||
      l.isUnpaid === true ||
      leaveFinancialPolicies[lTypeClean] === 'unpaid';

    const resolvedBranchObj = l.branchId && l.branchId !== 'all'
      ? (branches.find((b2) => isBranchMatch(b2.branchId, { id: l.branchId, name: l.branchName })) || null)
      : null;
    const lBranchKey = (l.branchId === 'all')
      ? String(primaryBranchId || 'all')
      : String(resolvedBranchObj?.branchId || l.branchId || primaryBranchId || 'default');

    if (Array.isArray(l.cancelledBranchIds) && l.cancelledBranchIds.some((cb) => String(cb) === lBranchKey)) {
      return;
    }

    const cur = new Date(lStart + 'T12:00:00');
    const endD = new Date((lEnd || lStart) + 'T12:00:00');
    if (isNaN(cur.getTime()) || isNaN(endD.getTime())) {
      const mapKey = `${lStart}__${lBranchKey}`;
      if (effectiveFilterFn(lStart) && !leaveDatesMap.has(mapKey)) {
        leaveDatesMap.set(mapKey, { ...l, dateStr: lStart, resolvedBranchId: lBranchKey, isUnpaid });
      }
      return;
    }
    while (cur <= endD) {
      const cy = cur.getFullYear();
      const cm = String(cur.getMonth() + 1).padStart(2, '0');
      const cd = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${cy}-${cm}-${cd}`;
      const mapKey = `${dateStr}__${lBranchKey}`;
      if (effectiveFilterFn(dateStr) && !leaveDatesMap.has(mapKey)) {
        leaveDatesMap.set(mapKey, { ...l, dateStr, resolvedBranchId: lBranchKey, isUnpaid });
      }
      cur.setDate(cur.getDate() + 1);
    }
  });

  const workedDatesSet = new Set();
  const workedBranchDatesSet = new Set();
  empShiftsPool.forEach((s) => {
    if (!s || !s.date) return;
    if (s.status === 'cancelled' || s.status === 'rejected' || s.status === 'rejected_photo' || s.isCancelled || s.rejected || s.isRejectedPhoto) return;
    if (typeof s.statusLabel === 'string') {
      const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
      if (!isOvertimeOnlyRejection && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('رفض الصورة') || s.statusLabel.includes('بصمة ملغاة') || s.statusLabel === 'مرفوض')) {
        return;
      }
    }
    if (!isEmpMatch(s.employeeId, s.employeeCode)) return;
    if (!effectiveFilterFn(s.date)) return;
    if (!(getEffectiveShiftHours(s, pState) > 0 || (s.timeIn && s.timeOut))) return;
    const cleanD = String(s.date).slice(0, 10);
    workedDatesSet.add(cleanD);
    const matchedB = s.branchId
      ? (branches.find((b2) => isBranchMatch(b2.branchId, { id: s.branchId, name: s.branchName })) || { branchId: s.branchId })
      : { branchId: primaryBranchId || 'default' };
    workedBranchDatesSet.add(`${cleanD}__${String(matchedB.branchId || primaryBranchId || 'default')}`);
  });

  let unpaidLeaveDaysCount = 0;
  let paidLeaveDaysCount = 0;
  let paidLeaveHours = 0;
  let paidLeaveEarnings = 0;

  const fixedHandledAllBranchLeaveDates = new Set(
    Object.entries(fixedDailyBreakdown || {})
      .filter(([, row]) => row && row.isAllBranchesLeave && (row.status === 'unpaid_leave' || row.status === 'paid_leave' || row.ignoredLeaveForPayroll === true))
      .map(([ds]) => ds)
  );

  if (!hasFixedSalaryBranch || hasMonthlyHourlyBranch) {
    leaveDatesMap.forEach((lObj) => {
      const dateStr = lObj.dateStr;
      const isGlobalLeave = Boolean(
        !lObj.isSingleBranchOnly &&
        lObj.leaveScope !== 'branch_only' &&
        (!lObj.branchId || lObj.branchId === 'all' || lObj.leaveScope === 'all_branches')
      );
      if (isGlobalLeave && fixedHandledAllBranchLeaveDates.has(dateStr)) return;
      const lBranchId = lObj.resolvedBranchId || lObj.branchId || primaryBranchId;
      if (isTargetFilterActive) {
        if (!isGlobalLeave && !isBranchMatch(lBranchId, targetBranchObj)) return;
        if (isGlobalLeave && !isPrimaryForAdjustments) return;
      }
      const workedInSameBranch = workedBranchDatesSet.has(`${dateStr}__${String(lBranchId)}`);
      if (workedInSameBranch || (isGlobalLeave && workedDatesSet.has(dateStr))) return;

      const branchSummaryEntry = findBranchSummaryEntry(perBranch, lBranchId);
      if (branchSummaryEntry?.wageMode === 'fixed_salary') return;

      if (lObj.isUnpaid) {
        unpaidLeaveDaysCount += 1;
        if (branchSummaryEntry) {
          branchSummaryEntry.unpaidLeaveDaysCount = (branchSummaryEntry.unpaidLeaveDaysCount || 0) + 1;
        }
      } else {
        paidLeaveDaysCount += 1;
        const bRates = branchSummaryEntry || branchRateInfo;
        const bTarget = branches.find((b2) => isBranchMatch(b2.branchId, { id: lBranchId })) || branches[0];
        const dayHours = parseFloat(bTarget?.workHoursPerDay || bTarget?.workHours || emp.workHoursPerDay || (emp.branchesDetails && emp.branchesDetails[0]?.workHoursPerDay)) || 8;
        const dayRate = bRates.rate > 0 ? bRates.rate : rate;
        const dayDailyRate = bRates.dailyRate > 0 ? bRates.dailyRate : (dayRate * dayHours);
        const dayEarnings = dayDailyRate > 0 ? dayDailyRate : Math.round(dayHours * dayRate * 100) / 100;

        paidLeaveHours += dayHours;
        paidLeaveEarnings += dayEarnings;

        if (branchSummaryEntry) {
          branchSummaryEntry.paidLeaveDaysCount = (branchSummaryEntry.paidLeaveDaysCount || 0) + 1;
          branchSummaryEntry.paidLeaveHours = Math.round(((branchSummaryEntry.paidLeaveHours || 0) + dayHours) * 100) / 100;
          branchSummaryEntry.paidLeaveEarnings = Math.round(((branchSummaryEntry.paidLeaveEarnings || 0) + dayEarnings) * 100) / 100;
          branchSummaryEntry.hours = Math.round((branchSummaryEntry.hours + dayHours) * 100) / 100;
          branchSummaryEntry.baseEarnings = Math.round((branchSummaryEntry.baseEarnings + dayEarnings) * 100) / 100;
        }
      }
    });
  }

  const monthlyHourlyPaidLeaveHours = Math.round(paidLeaveHours * 100) / 100;
  const monthlyHourlyPaidLeaveEarnings = Math.round(paidLeaveEarnings * 100) / 100;

  unpaidLeaveDaysCount += totalUnpaidLeaveDaysCount;
  paidLeaveDaysCount += totalFixedPaidLeaveDaysCount;
  paidLeaveHours = Math.round((monthlyHourlyPaidLeaveHours + totalFixedPaidLeaveHours) * 100) / 100;
  paidLeaveEarnings = Math.round((monthlyHourlyPaidLeaveEarnings + totalFixedPaidLeaveEarnings) * 100) / 100;

  const actualWorkedHours = Math.round(totalHours * 100) / 100;
  const actualWorkedEarnings = hasFixedSalaryBranch
    ? Math.round(Math.max(0, totalBaseEarnings - totalFixedPaidLeaveEarnings) * 100) / 100
    : Math.round(totalBaseEarnings * 100) / 100;

  totalHours = Math.round((totalHours + paidLeaveHours) * 100) / 100;
  totalBaseEarnings = Math.round((totalBaseEarnings + monthlyHourlyPaidLeaveEarnings) * 100) / 100;

  const unpaidLeaveDeduction = round2(totalUnpaidLeaveDeduction);
  const totalDeduction = hasFixedSalaryBranch
    ? round2(
        manualDeduction +
        loanDeduction +
        totalAbsenceDeduction +
        unpaidLeaveDeduction +
        totalFixedHoursDeficitDeduction +
        lateDeduction
      )
    : (manualDeduction + loanDeduction + totalAbsenceDeduction + lateDeduction);

  const isMgmt = isManagementJob(emp.jobTitle, getJobsList(state)) || Boolean(emp.isManagement) || (parseFloat(emp.managementAllowance) || 0) > 0;

  const allEmployeeShifts = empShiftsPool.filter((s) => {
    if (!s || s.status === 'cancelled' || s.status === 'rejected' || s.status === 'rejected_photo' || s.isRejectedPhoto || s.isCancelled || s.rejected) return false;
    if (typeof s.statusLabel === 'string') {
      const isOvertimeOnlyRejection = s.rejectedOvertime === true || s.statusLabel.includes('إضافي مرفوض') || s.statusLabel.includes('حضور معتمد');
      if (!isOvertimeOnlyRejection && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('رفض الصورة') || s.statusLabel.includes('بصمة ملغاة') || s.statusLabel === 'مرفوض')) {
        return false;
      }
    }
    return (String(s.employeeId) === String(empId) || (emp.code && String(s.employeeCode || s.employeeId) === String(emp.code))) &&
      effectiveFilterFn(s.date) &&
      (s.timeIn || s.checkIn || getEffectiveShiftHours(s, pState) > 0);
  });

  const firstBranchByDate = {};
  allEmployeeShifts.forEach((s) => {
    if (!s.date) return;
    const bId = s.branchId || (branches[0] ? branches[0].branchId : null);
    if (!firstBranchByDate[s.date]) {
      firstBranchByDate[s.date] = { branchId: bId, timeIn: s.timeIn || '99:99', createdAt: s.createdAt || '' };
    } else {
      const currentFirst = firstBranchByDate[s.date];
      const sTime = s.timeIn || '99:99';
      if (sTime < currentFirst.timeIn || (sTime === currentFirst.timeIn && s.createdAt && s.createdAt < currentFirst.createdAt)) {
        firstBranchByDate[s.date] = { branchId: bId, timeIn: sTime, createdAt: s.createdAt || '' };
      }
    }
  });

  const anyExplicitBranchAllowances = Array.isArray(emp.branchesDetails)
    && emp.branchesDetails.some((bd) => Boolean(bd?.allowances?.hasExplicitConfig || bd?.allowances));

  let managementAllowance = 0;
  let transportAllowance = 0;
  let extraAllowance = 0;
  let dailyAllowanceTotal = 0;
  let totalDailyAllowanceRate = 0;
  let dailyAllowanceTitle = emp.dailyAllowanceTitle?.trim() || 'بدل يومي';
  const combinedExtraAllowancesList = [];
  const dailyAllowancesBreakdown = [];
  const overallAttendedDatesSet = new Set();

  orderedBranches.forEach((b, bIdx) => {
    const bId = b.branchId;
    const bObj = (partition?.branchLookup && resolveBranchFast(bId, partition.branchLookup)) ||
      allBranchesList.find((br) => isBranchMatch(bId, br)) ||
      { id: bId };
    const pb = perBranch[bId];
    const isArchivedZero = Boolean(
      b.isArchivedTerminationGrace &&
      (!pb || ((pb.hours || 0) === 0 && (pb.baseEarnings || 0) === 0 && (pb.accomplishedWorkDaysCount || 0) === 0))
    );
    const isEligibleContractBranch = !b.isRoaming && !(b.isSecondment && !b._isContractedBranch) && !isArchivedZero;

    const bAllow = isEligibleContractBranch
      ? resolveEmployeeAllowancesByBranch(emp, bId, bIdx)
      : normalizeBranchAllowancesHelper({}, null);

    const bMgmt = isMgmt ? (bAllow.managementAllowance || 0) : 0;
    const bTrans = bAllow.transportAllowance || 0;
    const bExtra = bAllow.extraAllowancesTotal || 0;
    const bExtraList = Array.isArray(bAllow.extraAllowances) ? bAllow.extraAllowances : [];
    const bSecondment = round2(parseFloat(b.secondmentAllowance) || 0);

    const bDailyList = (bAllow.dailyAllowances || []).filter((a) => (parseFloat(a.amount) || 0) > 0);
    const bDailyRate = round2(bAllow.dailyAllowanceRate || 0);
    const bAttendedSet = new Set();

    allEmployeeShifts.forEach((s) => {
      if (!s.date || s.excludeDailyAllowance) return;
      const sBranchId = s.branchId || (branches[0] ? branches[0].branchId : null);
      if (anyExplicitBranchAllowances) {
        if (isBranchMatch(sBranchId, bObj)) {
          bAttendedSet.add(s.date);
          overallAttendedDatesSet.add(s.date);
        }
      } else if (bDailyRate > 0) {
        if (isTargetFilterActive) {
          const firstBranch = firstBranchByDate[s.date];
          if (isBranchMatch(sBranchId, targetBranchObj) && firstBranch && isBranchMatch(firstBranch.branchId, targetBranchObj)) {
            bAttendedSet.add(s.date);
            overallAttendedDatesSet.add(s.date);
          }
        } else {
          bAttendedSet.add(s.date);
          overallAttendedDatesSet.add(s.date);
        }
      } else if (isBranchMatch(sBranchId, bObj)) {
        overallAttendedDatesSet.add(s.date);
      }
    });

    const bAttendedDaysCount = bAttendedSet.size;
    const bDailyTotal = round2(bAttendedDaysCount * bDailyRate);
    const bDailyBreakdown = bDailyList.map((item) => ({
      id: item.id,
      branchId: bId,
      branchName: bObj.name || b.branchName || '',
      title: item.title || 'بدل يومي',
      dailyRate: parseFloat(item.amount) || 0,
      attendedDaysCount: bAttendedDaysCount,
      totalAmount: round2(bAttendedDaysCount * (parseFloat(item.amount) || 0))
    }));

    if (pb) {
      pb.managementAllowance = round2(bMgmt);
      pb.transportAllowance = round2(bTrans);
      pb.extraAllowance = round2(bExtra);
      pb.extraAllowances = bExtraList;
      pb.dailyAllowanceRate = bDailyRate;
      pb.dailyAllowances = bDailyList;
      pb.dailyAllowancesBreakdown = bDailyBreakdown;
      pb.attendedDaysCount = bAttendedDaysCount;
      pb.dailyAllowanceTotal = bDailyTotal;
      pb.secondmentAllowance = bSecondment;
      pb.totalAllowances = round2(bMgmt + bTrans + bExtra + bDailyTotal + bSecondment);
      pb.branchTotalCost = round2((pb.baseEarnings || 0) + (pb.otEarnings || 0) + pb.totalAllowances);
    }

    managementAllowance = round2(managementAllowance + bMgmt);
    transportAllowance = round2(transportAllowance + bTrans);
    extraAllowance = round2(extraAllowance + bExtra);
    dailyAllowanceTotal = round2(dailyAllowanceTotal + bDailyTotal);
    totalDailyAllowanceRate = round2(totalDailyAllowanceRate + bDailyRate);
    bExtraList.forEach((ea) => {
      if ((parseFloat(ea.amount) || 0) > 0) {
        combinedExtraAllowancesList.push({
          ...ea,
          branchId: bId,
          branchName: bObj.name || b.branchName || ''
        });
      }
    });
    dailyAllowancesBreakdown.push(...bDailyBreakdown);
  });

  if (dailyAllowancesBreakdown.length > 0) {
    dailyAllowanceTitle = dailyAllowancesBreakdown.map((d) => d.title).join(' + ');
  }

  const attendedDaysCount = overallAttendedDatesSet.size;
  const totalSecondmentAllowance = branches.reduce((acc, b2) => acc + (parseFloat(b2.secondmentAllowance) || 0), 0);
  const totalAllowances = round2(managementAllowance + transportAllowance + extraAllowance + dailyAllowanceTotal + totalSecondmentAllowance);
  const totalEarnings = totalBaseEarnings + totalOvertimeEarnings;
  const netSalary = hasFixedSalaryBranch
    ? round2(totalBaseEarnings + totalOvertimeEarnings + totalBonus + totalAllowances - totalDeduction)
    : (totalBaseEarnings + totalOvertimeEarnings + totalBonus + totalAllowances - totalDeduction);
  const perBranchValues = Object.values(perBranch);
  const fixedContractualMonthlySalary = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.contractualMonthlySalary || 0) : 0), 0)
  );
  const hourlyContractualMonthlySalary = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.contractualMonthlySalary || 0) : 0), 0)
  );
  const fixedBaseEarnings = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.baseEarnings || 0) : 0), 0)
  );
  const hourlyBaseEarnings = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.baseEarnings || 0) : 0), 0)
  );
  const fixedHours = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode === 'fixed_salary' ? (b2.hours || 0) : 0), 0)
  );
  const hourlyHours = round2(
    perBranchValues.reduce((acc, b2) => acc + (b2?.wageMode !== 'fixed_salary' ? (b2.hours || 0) : 0), 0)
  );
  const contractualMonthlySalary = round2(perBranchValues.reduce((acc, b2) => acc + (b2.contractualMonthlySalary || 0), 0));

  const summaryWageMode = hasFixedSalaryBranch && hasMonthlyHourlyBranch
    ? 'mixed'
    : (hasFixedSalaryBranch ? 'fixed_salary' : 'monthly_hourly');

  const computedNoShiftDaysCount = (hasFixedSalaryBranch && !hasMonthlyHourlyBranch)
    ? totalFixedNoShiftDaysCount
    : (hasFixedSalaryBranch && hasMonthlyHourlyBranch
      ? Object.values(perBranch).reduce((acc, b2) => acc + (b2?.noShiftDaysCount || 0), 0)
      : collectEmployeeCycleAbsenceAndNoShift(
          empId,
          monthStr,
          pState,
          emp,
          empShiftsPool,
          isTargetFilterActive ? targetBranchId : null
        ).noShiftDaysCount);

  const totalPaidWorkDaysCount = perBranchValues.reduce(
    (acc, pb) => acc + (pb?.wageMode === 'fixed_salary' ? (pb.paidWorkDaysCount ?? pb.accomplishedWorkDaysCount ?? 0) : 0),
    0
  );

  const summaryResult = {
    wageMode: summaryWageMode,
    fixedLogicType: hasFixedSalaryBranch ? firstFixedLogicType : null,
    enableLatePenaltyPolicy: hasFixedSalaryBranch ? anyFixedLatePolicyEnabled : false,
    accomplishedWorkDaysCount: hasFixedSalaryBranch ? totalAccomplishedWorkDaysCount : 0,
    paidWorkDaysCount: hasFixedSalaryBranch ? totalPaidWorkDaysCount : 0,
    cycleTotalDaysCount: cycleDates.length || 30,
    completedCycle: hasFixedSalaryBranch ? allFixedCompleted : false,
    hours: totalHours,
    totalHours: totalHours + totalApprovedOvertimeHours,
    regularHours: totalHours,
    actualWorkedHours,
    actualWorkedEarnings,
    paidLeaveDaysCount,
    paidLeaveHours,
    paidLeaveEarnings,
    approvedOvertimeHours: totalApprovedOvertimeHours,
    pendingOvertimeHours: totalPendingOvertimeHours,
    overtimeHours: totalApprovedOvertimeHours,
    overtimeEarnings: totalOvertimeEarnings,
    dailyRate,
    rate,
    hourlyRate: rate,
    monthlySalary: contractualMonthlySalary,
    contractualMonthlySalary,
    fixedContractualMonthlySalary,
    hourlyContractualMonthlySalary,
    fixedBaseEarnings,
    hourlyBaseEarnings,
    fixedHours,
    hourlyHours,
    salary: contractualMonthlySalary,
    baseEarnings: totalBaseEarnings,
    totalEarnings,
    totalBonus,
    totalAllowances,
    secondmentAllowance: totalSecondmentAllowance,
    isSecondment: branches.some((b2) => b2.isSecondment),
    managementAllowance,
    transportAllowance,
    extraAllowance,
    extraAllowances: combinedExtraAllowancesList.length > 0
      ? combinedExtraAllowancesList
      : (Array.isArray(emp.extraAllowances) && emp.extraAllowances.length > 0
          ? emp.extraAllowances
          : (extraAllowance > 0 ? [{ id: '1', title: emp.extraAllowanceTitle || 'أجر إضافي', amount: extraAllowance }] : [])),
    extraAllowanceTitle: emp.extraAllowanceTitle || '',
    dailyAllowanceAmount: totalDailyAllowanceRate,
    dailyAllowanceTitle,
    attendedDaysCount,
    dailyAllowanceTotal,
    dailyAllowancesBreakdown,
    isManagement: isMgmt,
    noMonthlySchedule: isFlexibleSchedule,
    weeklyRestDays: emp.weeklyRestDays || ['الجمعة'],
    totalDeduction,
    lateDeduction,
    lateDeductionMinutes,
    lateIncidentsCount: lateIncidentsList.length,
    lateIncidentsList,
    manualDeduction,
    manualDeductionsList,
    loanDeduction,
    loansDeduction: loanDeduction,
    cashLoanDeduction,
    medsDeduction,
    loansBreakdown,
    deferredLoansBreakdown,
    absenceDeduction: totalAbsenceDeduction,
    absenceDaysCount: totalAbsenceDaysCount,
    noShiftDaysCount: computedNoShiftDaysCount,
    unpaidLeaveDaysCount,
    unpaidLeaveDeduction,
    hoursDeficitDaysCount: totalFixedHoursDeficitDaysCount,
    fixedHoursDeficitDeduction: round2(totalFixedHoursDeficitDeduction),
    pendingHoursApprovalDaysCount: totalFixedPendingHoursApprovalDaysCount,
    fixedStrictLateMinutes: totalFixedStrictLateMinutes,
    fixedStrictEarlyMinutes: totalFixedStrictEarlyMinutes,
    fixedStrictTimeDeduction: round2(totalFixedStrictTimeDeduction),
    tieredLateDeduction: round2(totalTieredLateDeduction),
    fixedDailyBreakdown,
    annualLeaveDaysCount: paidLeaveDaysCount,
    netSalary,
    perBranch
  };

  if (cacheMap) {
    if (cacheMap.size > 1200) cacheMap.clear();
    cacheMap.set(fastCacheKey, summaryResult);
  }

  return summaryResult;
}

/**
 * ⚡ معالج الدفعات التفاضلي (Batch Payroll Engine with Dirty-Employee Incremental Memo & DayGrid)
 * يُستخدم في كلٍ من Web Worker Pool واختبارات الأداء والـ Timeline/Excel.
 */
export function computeBatchPayrollSummaries(empIds = [], state, options = {}) {
  const {
    monthStr = null,
    targetBranchId = null,
    previousHashes = null,
    previousSummaries = null,
    includeDayGrids = false
  } = options;

  const indexes = buildPayrollIndexes(state, monthStr, { targetBranchId });
  const pState = indexes.partitionedState || state;
  const partition = indexes.partition;
  const localCache = new Map();
  const summaries = {};
  const hashes = {};
  const dayGrids = includeDayGrids ? {} : null;

  for (let i = 0; i < empIds.length; i++) {
    const empId = empIds[i];
    if (!empId) continue;
    const emp = indexes.empByIdMap.get(String(empId));
    const empHash = computeEmployeeDataHash(empId, pState, partition, monthStr, targetBranchId);
    hashes[empId] = empHash;

    if (previousHashes && previousSummaries && previousHashes[empId] === empHash && previousSummaries[empId]) {
      summaries[empId] = previousSummaries[empId];
      continue;
    }

    summaries[empId] = computeEmployeeSummaryPure(empId, pState, {
      monthStr,
      targetBranchId,
      indexes,
      cacheMap: localCache
    });

    if (includeDayGrids && emp && partition) {
      dayGrids[empId] = buildEmployeeCycleDayGrid(emp, partition, pState, targetBranchId);
    }
  }

  return { summaries, hashes, dayGrids, partition };
}

