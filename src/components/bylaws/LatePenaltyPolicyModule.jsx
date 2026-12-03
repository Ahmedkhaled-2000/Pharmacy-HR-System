import { getCycleDateRange } from '../../utils/periodEngine';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  DEFAULT_LATE_PENALTY_POLICY,
  getEffectiveLatePolicy,
  classifyLateTier,
  getPenaltyForOccurrence,
  computeLatenessFinancialAmount,
  recalculateEmployeeCycleLateness,
  countEmployeeTierOccurrences,
  isVariableScheduleEmployee
} from '../../utils/latePenaltyEngine';
import { fmt, isEmployeeActive } from '../../utils/formatters';
import { getBranchIdentifiers, isEmployeeInBranch } from '../../utils/disciplinaryPenaltyEngine';
import { useUI } from '../../context/UIContext';
import { notifyOnPenaltyApplied } from '../../utils/gmailService';
import { canUserModifyOrExemptPenalties } from '../../utils/permissionUtils';
import {
  nextDecisionRevision,
  buildWaivedIncidentFields,
  buildActiveIncidentFields,
  buildWaivedShiftFields,
  buildActiveShiftFields
} from '../../utils/penaltyDecisionHelpers';

/**
 * تصنيف موحد لحالة واقعة التأخير ومصدر قرارها للعرض والفلترة والتدقيق
 * يمنع الخلط بين الإلغاء الإداري وبين إعادة التفعيل أو التعديل الإداري النشط
 */
function classifyLateIncidentDisplay(inc) {
  if (!inc) {
    return {
      isPerm: false,
      isSysGrace: false,
      isAdminWaived: false,
      isAdminModifiedOrReactivated: false,
      isActiveDeduction: false,
      modifierName: 'الإدارة'
    };
  }

  const isPerm = Boolean(
    inc.waiverSource === 'system_permission' ||
    inc.status === 'approved_permission_exempt'
  );

  const isActuallyCancelled = Boolean(
    inc.status === 'cancelled' ||
    inc.isCancelled === true ||
    inc.waived === true
  );

  const isSysGrace = Boolean(
    !isPerm &&
    !isActuallyCancelled &&
    (
      inc.waiverSource === 'system_policy' ||
      inc.waiverType === 'system' ||
      (
        inc.actionType === 'grace' &&
        (parseFloat(inc.deductionMinutes) || 0) === 0 &&
        inc.waiverType !== 'admin' &&
        inc.waiverSource !== 'admin_manual_override' &&
        inc.waiverSource !== 'admin_objection_approval'
      )
    )
  );

  const hasUnresolvedAdminWaiverTag = Boolean(
    !inc.isReactivated &&
    inc.status !== 'approved' &&
    inc.status !== 'modified' &&
    (
      inc.waiverType === 'admin' ||
      inc.waiverSource === 'admin_manual_override' ||
      inc.waiverSource === 'admin_objection_approval'
    )
  );

  const isAdminWaived = Boolean(
    !isPerm &&
    !isSysGrace &&
    (isActuallyCancelled || hasUnresolvedAdminWaiverTag)
  );

  const isAdminModifiedOrReactivated = Boolean(
    !isPerm &&
    !isSysGrace &&
    !isAdminWaived &&
    (
      inc.isReactivated === true ||
      inc.status === 'modified' ||
      inc.isManualOverride === true ||
      inc.decisionSource === 'admin_manual' ||
      inc.decisionSource === 'admin_reactivated' ||
      Boolean(inc.modifiedBy)
    )
  );

  const isActiveDeduction = Boolean(
    !isPerm &&
    !isSysGrace &&
    !isAdminWaived &&
    (parseFloat(inc.deductionMinutes) > 0 || parseFloat(inc.penaltyAmount) > 0)
  );

  const modifierObj = inc.modifiedBy || inc.cancelledBy;
  const modifierName = modifierObj
    ? (typeof modifierObj === 'object' ? modifierObj.userName || modifierObj.name || 'الإدارة العليا' : modifierObj)
    : 'الإدارة العليا';

  return {
    isPerm,
    isSysGrace,
    isAdminWaived,
    isAdminModifiedOrReactivated,
    isActiveDeduction,
    modifierName
  };
}

function buildIncidentLookupMap(incidents = []) {
  const map = new Map();
  (incidents || []).forEach((item) => {
    if (!item) return;
    if (item.id) map.set(String(item.id), item);
    if (item.shiftId) map.set(`shift_${item.shiftId}`, item);
    if (item.employeeId && item.date) map.set(`${item.employeeId}_${item.date}`, item);
    if (item.employeeCode && item.date) map.set(`${item.employeeCode}_${item.date}`, item);
  });
  return map;
}

function findIncidentInLookupMap(map, item) {
  if (!map || !item) return undefined;
  return (
    (item.id && map.get(String(item.id))) ||
    (item.shiftId && map.get(`shift_${item.shiftId}`)) ||
    (item.employeeId && item.date && map.get(`${item.employeeId}_${item.date}`)) ||
    (item.employeeCode && item.date && map.get(`${item.employeeCode}_${item.date}`))
  );
}

export default function LatePenaltyPolicyModule({
  state,
  setState,
  saveState,
  showToast,
  userRole = 'admin',
  currentEmpId = null,
  currentEmpUser = null,
  currentBranchId = null,
  filterFn = null,
  monthPicker = null,
  customFrom = '',
  customTo = '',
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const isAdmin = userRole === 'admin' || userRole === 'owner';
  const isBranchManager = userRole === 'branch';
  const isEmployee = userRole === 'employee';

  const employees = (state.employees || []).filter((e) => e && e.id);
  const branches = (state.branches || []).filter((b) => b && b.id);

  // استخراج المستخدم الفعلي للتحقق الصارم من الصلاحيات
  const resolvedCurrentUser = useMemo(() => {
    if (currentEmpUser) return currentEmpUser;
    if (currentEmpId) {
      const found = employees.find((e) => e && (String(e.id) === String(currentEmpId) || (e.code && String(e.code) === String(currentEmpId))));
      if (found) return found;
    }
    try {
      const uStr = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
      if (uStr) return JSON.parse(uStr);
    } catch { }
    return null;
  }, [currentEmpUser, currentEmpId, employees]);

  // صلاحية تعديل أو استثناء الجزاءات: محظورة قطعياً عن مدير الفرع وتتطلب إذناً صريحاً للإدارة العليا
  const canModifyOrExempt = useMemo(() => {
    return canUserModifyOrExemptPenalties(resolvedCurrentUser, state?.orgSettings, userRole);
  }, [resolvedCurrentUser, state?.orgSettings, userRole]);

  // Scoped Employee for Employee Portal
  const loggedInEmp = useMemo(() => {
    if (!currentEmpId) return null;
    return employees.find((e) => e && String(e.id) === String(currentEmpId));
  }, [employees, currentEmpId]);

  // Multi-branch check for employee
  const isMultiBranchEmp = loggedInEmp?.branchesDetails && loggedInEmp.branchesDetails.length > 1;

  // Sub-tab: 'review' (سجل ومراجعة التأخيرات) | 'policy' (إعدادات وتخصيص اللائحة)
  const [subTab, setSubTab] = useState('review');

  // Filters State with strict role-based initial values
  const [filterBranch, setFilterBranch] = useState(isBranchManager ? (currentBranchId || '') : '');
  const [filterEmpId, setFilterEmpId] = useState(isEmployee ? (currentEmpId || '') : '');
  const [filterTier, setFilterTier] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterDecisionSource, setFilterDecisionSource] = useState('all');
  const [selectedIncidentAudit, setSelectedIncidentAudit] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isPendingCycleTransition, startCycleTransition] = React.useTransition();
  const cycleCalculationCacheRef = useRef(new Map());
  const [selectedCycleMonth, setSelectedCycleMonth] = useState(() => {
    if (monthPicker) return monthPicker;
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  // Sync selectedCycleMonth with monthPicker prop whenever monthPicker changes in parent header
  useEffect(() => {
    if (monthPicker && monthPicker !== selectedCycleMonth) {
      startCycleTransition(() => setSelectedCycleMonth(monthPicker));
    }
  }, [monthPicker]);

  const effectiveCycleRange = useMemo(() => {
    return getCycleDateRange(selectedCycleMonth, state.orgSettings);
  }, [selectedCycleMonth, state.orgSettings]);

  const effectiveCycleFilter = useMemo(() => {
    if (effectiveCycleRange && effectiveCycleRange.startDate && effectiveCycleRange.endDate) {
      return (d) => {
        if (!d) return false;
        const clean = String(d).slice(0, 10);
        return clean >= effectiveCycleRange.startDate && clean <= effectiveCycleRange.endDate;
      };
    }
    return (d) => d && String(d).startsWith(selectedCycleMonth);
  }, [effectiveCycleRange, selectedCycleMonth]);

  // Keep filterBranch and filterEmpId in sync with props
  useEffect(() => {
    if (isEmployee) {
      setFilterEmpId(currentEmpId || '');
      setFilterBranch(currentBranchId || '');
    } else if (isBranchManager) {
      setFilterBranch(currentBranchId || '');
    }
  }, [currentEmpId, currentBranchId, isEmployee, isBranchManager]);

  // Exception / Override Modal State
  const [selectedIncidentForEdit, setSelectedIncidentForEdit] = useState(null);
  const [overrideAction, setOverrideAction] = useState('grace');
  const [overrideDeductionMinutes, setOverrideDeductionMinutes] = useState(0);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideStatus, setOverrideStatus] = useState('modified');

  // Pagination State
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);

  // Close modal on Escape key
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (selectedIncidentForEdit) setSelectedIncidentForEdit(null);
        if (selectedIncidentAudit) setSelectedIncidentAudit(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedIncidentForEdit, selectedIncidentAudit]);

  // Policy Editor State
  const effectivePolicy = useMemo(() => getEffectiveLatePolicy(state), [state.latePenaltyPolicy, state.bylaws, state.orgSettings]);
  const [policyDraft, setPolicyDraft] = useState(() => JSON.parse(JSON.stringify(effectivePolicy)));

  // Sync draft when state changes
  useEffect(() => {
    setPolicyDraft(JSON.parse(JSON.stringify(effectivePolicy)));
  }, [effectivePolicy]);

  // Active Branch Identifiers for robust multi-field branch matching (id, code, branchCode, name)
  const activeBranchIdentifiers = useMemo(() => {
    const targetB = isBranchManager ? (currentBranchId || filterBranch) : filterBranch;
    if (!targetB) return null;
    const bObj = (state.branches || []).find((b) =>
      b && (
        String(b.id) === String(targetB) ||
        String(b.code) === String(targetB) ||
        String(b.branchCode) === String(targetB) ||
        String(b.name || '').trim().toLowerCase() === String(targetB).trim().toLowerCase()
      )
    );
    return getBranchIdentifiers(bObj || { id: targetB }, state.branches || []);
  }, [isBranchManager, currentBranchId, filterBranch, state.branches]);

  const isIncidentBranchMatch = (incBranchId, incBranchName, bIdentifiers) => {
    if (!bIdentifiers) return true;
    if (incBranchId && (bIdentifiers.ids.has(String(incBranchId)) || bIdentifiers.codes.has(String(incBranchId)))) return true;
    if (incBranchName && bIdentifiers.names.has(String(incBranchName).trim().toLowerCase())) return true;
    return false;
  };

  // Selectable Employees for dropdown (strictly scoped by role and branch, NEVER collapsed by filterEmpId)
  const selectableEmployees = useMemo(() => {
    let list = employees.filter(isEmployeeActive);
    if (isEmployee) {
      return loggedInEmp ? [loggedInEmp] : [];
    }
    if (activeBranchIdentifiers) {
      list = list.filter((e) => isEmployeeInBranch(e, activeBranchIdentifiers));
    }
    if (filterEmpId && !list.some((e) => String(e.id) === String(filterEmpId) || (e.code && String(e.code) === String(filterEmpId)))) {
      const selectedInactive = employees.find((e) => String(e.id) === String(filterEmpId) || (e.code && String(e.code) === String(filterEmpId)));
      if (selectedInactive && (!activeBranchIdentifiers || isEmployeeInBranch(selectedInactive, activeBranchIdentifiers))) {
        list = [selectedInactive, ...list];
      }
    }
    return list;
  }, [employees, loggedInEmp, isEmployee, activeBranchIdentifiers, filterEmpId]);

  // Target Employees for cycle calculation (optionally scoped to selected employee)
  const targetEmployees = useMemo(() => {
    if (isEmployee) {
      return loggedInEmp ? [loggedInEmp] : [];
    }
    if (filterEmpId) {
      const filtered = selectableEmployees.filter((e) => String(e.id) === String(filterEmpId) || (e.code && String(e.code) === String(filterEmpId)));
      if (filtered.length > 0) return filtered;
    }
    return selectableEmployees;
  }, [selectableEmployees, loggedInEmp, isEmployee, filterEmpId]);

  // Signatures for atomic cache invalidation on penalty waiver / activation
  const shiftsSignature = useMemo(() => {
    const list = state.shifts || [];
    let waived = 0, reactivated = 0, penaltySum = 0, lastMod = '';
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s) {
        if (s.latePenaltyExempt || s.latePenaltyWaived) waived++;
        if (s.isReactivated) reactivated++;
        if (s.penaltyAmount > 0) penaltySum += parseFloat(s.penaltyAmount) || 0;
        if (s.updatedAt && s.updatedAt > lastMod) lastMod = s.updatedAt;
        if (s.reactivatedAt && s.reactivatedAt > lastMod) lastMod = s.reactivatedAt;
      }
    }
    return `${list.length}_${waived}_${reactivated}_${penaltySum.toFixed(1)}_${lastMod}`;
  }, [state.shifts]);

  const lateIncidentsSignature = useMemo(() => {
    const list = state.lateIncidents || [];
    let cancelled = 0, reactivated = 0, sum = 0, lastMod = '';
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it) {
        if (it.status === 'cancelled' || it.isCancelled || it.waived || it.actionType === 'grace') cancelled++;
        else sum += (parseFloat(it.deductionMinutes) || 0) + (parseFloat(it.penaltyAmount) || 0);
        if (it.isReactivated) reactivated++;
        if (it.updatedAt && it.updatedAt > lastMod) lastMod = it.updatedAt;
        if (it.waivedAt && it.waivedAt > lastMod) lastMod = it.waivedAt;
        if (it.reactivatedAt && it.reactivatedAt > lastMod) lastMod = it.reactivatedAt;
      }
    }
    return `${list.length}_${cancelled}_${reactivated}_${sum.toFixed(1)}_${lastMod}`;
  }, [state.lateIncidents]);

  // Calculate & Synchronize all incidents for the active cycle with strict branch/employee scoping
  const allIncidents = useMemo(() => {
    // ⚡ Fast Multi-Cycle LRU Cache Check
    const shiftsCount = state.shifts?.length || 0;
    const incidentsCount = state.lateIncidents?.length || 0;
    const reqsCount = state.requests?.length || 0;
    const empsCount = (state.employees || []).length;
    const targetEmpsCount = (targetEmployees || []).length;
    const cycleCacheKey = `${selectedCycleMonth}_${filterEmpId || 'all'}_${filterBranch || 'all'}_${shiftsSignature}_${lateIncidentsSignature}_${reqsCount}_${empsCount}_${targetEmpsCount}`;
    if (cycleCalculationCacheRef.current.has(cycleCacheKey)) {
      const cached = cycleCalculationCacheRef.current.get(cycleCacheKey);
      if (Array.isArray(cached) && (cached.length > 0 || (shiftsCount === 0 && incidentsCount === 0))) {
        return cached;
      }
    }

    const map = new Map();

    // خريطة لتسريع التحقق من الموظفين المعفيين (مواعيد متغيرة واحتساب الراتب بالساعات الفعلية)
    const variableScheduleEmpIds = new Set(
      (state.employees || []).filter(e => isVariableScheduleEmployee(e)).map(e => String(e.id))
    );

    // 1. تضمين الوقائع المسجلة مسبقاً في state.lateIncidents والمتطابقة مع تصفية الفترة الحالية
    (state.lateIncidents || []).forEach((inc) => {
      if (!inc || !inc.date || !inc.employeeId) return;
      if (variableScheduleEmpIds.has(String(inc.employeeId))) return; // معفى تماماً من لائحة التأخيرات
      if (effectiveCycleFilter && !effectiveCycleFilter(inc.date)) return;
      if (isEmployee) {
        if (String(inc.employeeId) !== String(currentEmpId)) return;
        if (activeBranchIdentifiers && !isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
      } else if (isBranchManager) {
        if (activeBranchIdentifiers && !isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
        if (filterEmpId && String(inc.employeeId) !== String(filterEmpId)) return;
      } else {
        if (activeBranchIdentifiers && !isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
        if (filterEmpId && String(inc.employeeId) !== String(filterEmpId)) return;
      }

      // المفتاح الموحد باليوم والوردية لمنع أي دبلرة لنفس اليوم
      const canonicalKey = `${inc.employeeId}_${inc.date}${inc.shiftId ? '_' + inc.shiftId : ''}`;
      map.set(canonicalKey, inc);
    });

    // 2. فحص وإعادة حساب أي ورديات جديدة بالدورة
    let empsToProcess = targetEmployees.filter(e => !isVariableScheduleEmployee(e));
    if (isEmployee) {
      empsToProcess = loggedInEmp && !isVariableScheduleEmployee(loggedInEmp) ? [loggedInEmp] : [];
    } else if (filterEmpId) {
      empsToProcess = targetEmployees.filter((e) => String(e.id) === String(filterEmpId) && !isVariableScheduleEmployee(e));
    }

    empsToProcess.forEach((emp) => {
      try {
        const { incidents } = recalculateEmployeeCycleLateness({
          employeeId: emp.id,
          cycleFilterFn: effectiveCycleFilter,
          state,
          payrollCycleId: selectedCycleMonth
        });

        // تجميع تواريخ الوقائع المحسوبة حالياً لهذا الموظف
        const currentCalculatedDates = new Set(incidents.map((i) => i.date));
        const currentCalculatedShiftIds = new Set(incidents.map((i) => i.shiftId).filter(Boolean).map(String));

        // حذف أي واقعة قديمة في الـ Map لنفس الموظف لم تعد موجودة في الحسابات الجديدة
        // (مثلاً: تم تعديل البصمة لتصبح في الموعد diffMinutes <= 0 أو تغيّر الجدول الشهري أو الوردية)
        for (const [mKey, mInc] of Array.from(map.entries())) {
          if (!mInc) continue;
          const isSameEmp = String(mInc.employeeId) === String(emp.id) || (emp.code && String(mInc.employeeCode) === String(emp.code));
          if (!isSameEmp) continue;
          if (effectiveCycleFilter && !effectiveCycleFilter(mInc.date)) continue;
          if (!currentCalculatedDates.has(mInc.date) || (mInc.shiftId && !currentCalculatedShiftIds.has(String(mInc.shiftId)))) {
            map.delete(mKey);
          }
        }

        incidents.forEach((inc) => {
          if (effectiveCycleFilter && !effectiveCycleFilter(inc.date)) return;
          if (isEmployee) {
            if (activeBranchIdentifiers && !isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
          } else if (isBranchManager) {
            if (activeBranchIdentifiers && !isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
          } else if (activeBranchIdentifiers) {
            if (!isIncidentBranchMatch(inc.branchId, inc.branchName, activeBranchIdentifiers)) return;
          }
          const canonicalKey = `${inc.employeeId}_${inc.date}${inc.shiftId ? '_' + inc.shiftId : ''}`;
          // 🛡️ صمام حماية ضد ارتداد إعادة الاحتساب: منع محو الإلغاءات الإدارية المسجلة (ما لم تكن معادة التفعيل صراحة أو إعفاءً تلقائياً لإذن ملغى)
          let existingInMap = map.get(canonicalKey) || map.get(`${inc.employeeId}_${inc.date}`);
          if (!existingInMap) {
            for (const mInc of map.values()) {
              if (
                mInc &&
                (String(mInc.employeeId) === String(emp.id) || (emp.code && String(mInc.employeeCode) === String(emp.code))) &&
                mInc.date === inc.date &&
                (!mInc.branchId || !inc.branchId || String(mInc.branchId) === String(inc.branchId))
              ) {
                existingInMap = mInc;
                break;
              }
            }
          }
          const isStalePermExempt = Boolean(
            existingInMap && (
              existingInMap.status === 'approved_permission_exempt' ||
              existingInMap.waiverSource === 'system_permission' ||
              (
                String(existingInMap.cancellationReason || '').includes('إذن معتمد') &&
                existingInMap.waiverSource !== 'admin_manual_override' &&
                existingInMap.waiverSource !== 'admin_perm_cancel_hours_only'
              )
            )
          );
          const hasSavedAdminWaiver = Boolean(
            existingInMap &&
            !isStalePermExempt &&
            (existingInMap.status === 'cancelled' || existingInMap.isCancelled === true || existingInMap.waived === true || existingInMap.waiverSource === 'admin_manual_override' || existingInMap.waiverSource === 'admin_perm_cancel_hours_only') &&
            !existingInMap.isReactivated &&
            !inc.isReactivated
          );
          const finalInc = hasSavedAdminWaiver ? existingInMap : inc;
          // مسح أي مفاتيح قديمة لنفس الموظف ونفس اليوم والفرع لمنع بقاء سجل مكرر بـ shiftId قديم
          for (const [mKey, mInc] of Array.from(map.entries())) {
            if (
              mInc &&
              (String(mInc.employeeId) === String(emp.id) || (emp.code && String(mInc.employeeCode) === String(emp.code))) &&
              mInc.date === inc.date &&
              (!mInc.branchId || !inc.branchId || String(mInc.branchId) === String(inc.branchId))
            ) {
              map.delete(mKey);
            }
          }
          map.set(canonicalKey, finalInc);
        });
      } catch (e) {
        console.error('Error recalculating in policy module:', e);
      }
    });

    const sortedIncidents = Array.from(map.values()).sort(
      (a, b) => b.date.localeCompare(a.date) || (b.actualPunchInTime || '').localeCompare(a.actualPunchInTime || '')
    );

    // Save to LRU cache (capped at 100 entries) - فقط إذا وُجدت نتائج أو كان النظام خالياً فعلياً
    if (sortedIncidents.length > 0 || shiftsCount === 0) {
      if (cycleCalculationCacheRef.current.size >= 100) {
        const oldestKey = cycleCalculationCacheRef.current.keys().next().value;
        cycleCalculationCacheRef.current.delete(oldestKey);
      }
      cycleCalculationCacheRef.current.set(cycleCacheKey, sortedIncidents);
    }

    return sortedIncidents;
  }, [
    state.lateIncidents,
    shiftsSignature,
    lateIncidentsSignature,
    targetEmployees,
    loggedInEmp,
    isEmployee,
    isBranchManager,
    currentBranchId,
    filterBranch,
    filterEmpId,
    filterFn,
    monthPicker,
    state,
    selectedCycleMonth,
    effectiveCycleFilter,
    activeBranchIdentifiers
  ]);

  // Filtered incidents
  const filteredIncidents = useMemo(() => {
    return allIncidents.filter((inc) => {
      if (filterTier !== 'all' && inc.tierId !== filterTier && inc.tierKey !== filterTier) return false;
      if (filterStatus !== 'all' && inc.status !== filterStatus) return false;
      if (filterDecisionSource !== 'all') {
        const cls = classifyLateIncidentDisplay(inc);
        if (filterDecisionSource === 'admin_manual' && !cls.isAdminWaived && !cls.isAdminModifiedOrReactivated) return false;
        if (filterDecisionSource === 'system_policy' && !cls.isSysGrace) return false;
        if (filterDecisionSource === 'system_permission' && !cls.isPerm) return false;
        if (filterDecisionSource === 'active_deductions' && !cls.isActiveDeduction) return false;
      }
      if (searchQuery) {
        const q = searchQuery.toLowerCase().trim();
        const matchesName = (inc.employeeName || '').toLowerCase().includes(q);
        const matchesCode = (inc.employeeCode || '').includes(q);
        if (!matchesName && !matchesCode) return false;
      }
      return true;
    });
  }, [allIncidents, filterTier, filterStatus, filterDecisionSource, searchQuery]);

  // Reset pagination when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [filterTier, filterStatus, filterDecisionSource, searchQuery, filterBranch, filterEmpId, selectedCycleMonth]);

  const totalPages = pageSize === 'all' ? 1 : Math.max(1, Math.ceil(filteredIncidents.length / (parseInt(pageSize, 10) || 25)));
  const paginatedIncidents = useMemo(() => {
    if (pageSize === 'all') return filteredIncidents;
    const size = parseInt(pageSize, 10) || 25;
    const start = (currentPage - 1) * size;
    return filteredIncidents.slice(start, start + size);
  }, [filteredIncidents, currentPage, pageSize]);

  // Summary Metrics
  const metrics = useMemo(() => {
    const summary = {
      tier_0_10: 0,
      tier_11_15: 0,
      tier_16_30: 0,
      tier_31_60: 0,
      tier_over_60: 0,
      totalIncidents: 0,
      totalDeductionMinutes: 0,
      totalFinancialAmount: 0,
      pendingCount: 0,
      approvedCount: 0,
      cancelledCount: 0
    };

    allIncidents.forEach((inc) => {
      summary.totalIncidents += 1;
      const key = inc.tierId || inc.tierKey;
      if (summary[key] !== undefined) {
        summary[key] += 1;
      }

      if (inc.status !== 'cancelled') {
        summary.totalDeductionMinutes += (parseFloat(inc.deductionMinutes) || 0);
        summary.totalFinancialAmount += (parseFloat(inc.penaltyAmount) || 0);
      }

      if (inc.status === 'pending') summary.pendingCount += 1;
      else if (inc.status === 'approved' || inc.status === 'modified') summary.approvedCount += 1;
      else if (inc.status === 'cancelled') summary.cancelledCount += 1;
    });

    return summary;
  }, [allIncidents]);

  // Handler: Run Full Recalculation and Persist
  const handleTriggerFullRecalculation = async () => {
    if (!canModifyOrExempt) {
      showToast?.('🚫 ليس لديك صلاحية إعادة احتساب أو تعديل الجزاءات. هذه العملية مقتصرة حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    try {
      // 🛡️ الحفاظ على وقائع الدورات الأخرى والموظفين خارج نطاق الفلتر الحالي لضمان عدم مسح أي سجلات
      const targetEmpIdSet = new Set(targetEmployees.map((e) => String(e.id)));
      const targetEmpCodeSet = new Set(targetEmployees.map((e) => e.code && String(e.code)).filter(Boolean));
      const preservedIncidents = (state.lateIncidents || []).filter((inc) => {
        if (!inc || !inc.date) return false;
        if (effectiveCycleFilter && !effectiveCycleFilter(inc.date)) return true;
        const isTargetEmp = targetEmpIdSet.has(String(inc.employeeId)) || (inc.employeeCode && targetEmpCodeSet.has(String(inc.employeeCode)));
        return !isTargetEmp;
      });

      let currentState = { ...state };
      const allNewIncidents = [];

      targetEmployees.forEach((emp) => {
        const res = recalculateEmployeeCycleLateness({
          employeeId: emp.id,
          cycleFilterFn: effectiveCycleFilter,
          state: currentState,
          payrollCycleId: selectedCycleMonth
        });
        allNewIncidents.push(...res.incidents);
        currentState = {
          ...currentState,
          requests: res.updatedRequests,
          shifts: res.updatedShifts || currentState.shifts
        };
      });

      const finalIncidents = [...preservedIncidents, ...allNewIncidents];

      const updatedState = {
        ...state,
        lateIncidents: finalIncidents,
        requests: currentState.requests,
        shifts: currentState.shifts
      };

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState, undefined, { lateIncidents: finalIncidents, requests: currentState.requests, shifts: currentState.shifts });

      showToast?.('✅ تم إعادة احتساب وترتيب تكرارات التأخير بنجاح ومطابقة كافة الجداول الشهرية!');
    } catch (err) {
      console.error('Error during recalculation:', err);
      showToast?.('❌ حدث خطأ أثناء إعادة الاحتساب');
    }
  };

  // Handler: Save Override / Exception / Re-activation
  const handleSaveIncidentOverride = async () => {
    if (!selectedIncidentForEdit) return;
    if (!canModifyOrExempt) {
      showToast?.('🚫 ليس لديك صلاحية تعديل أو استثناء الجزاءات. هذه العملية مقتصرة حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    if (!overrideReason.trim()) {
      showToast?.('⚠️ يرجى كتابة سبب التعديل أو الاستثناء لتوثيقه في سجل التدقيق');
      return;
    }

    const targetId = selectedIncidentForEdit.id;
    const emp = employees.find((e) => e && String(e.id) === String(selectedIncidentForEdit.employeeId));
    const penaltyAmt = computeLatenessFinancialAmount(overrideDeductionMinutes, emp, selectedIncidentForEdit.branchId);

    const performSaveOverride = async () => {
      const targetDate = selectedIncidentForEdit.date;
      const nowIso = new Date().toISOString();

      // الصمام المنطقي الدقيق: يعتبر الجزاء ملغياً فقط إذا اختار المستخدم صراحة حالة إلغاء الجزاء،
      // أو إذا كان الإجراء سماحاً بدون أن تكون الحالة معتمدة أو معدلة.
      const isWaivedAction = overrideStatus === 'cancelled' || (overrideAction === 'grace' && overrideStatus !== 'approved' && overrideStatus !== 'modified');
      const isManualDeduction = overrideAction === 'deduction';

      const prevShiftRef = (state.shifts || []).find((s) => s && s.date === targetDate && (
        String(s.employeeId) === String(selectedIncidentForEdit.employeeId) ||
        (emp?.code && String(s.employeeCode) === String(emp.code)) ||
        (selectedIncidentForEdit.shiftId && s.id === selectedIncidentForEdit.shiftId)
      ));
      const prevIncRef = (state.lateIncidents || []).find((inc) => inc && (
        inc.id === targetId ||
        (selectedIncidentForEdit.shiftId && inc.shiftId && String(inc.shiftId) === String(selectedIncidentForEdit.shiftId)) ||
        (inc.date === targetDate && (String(inc.employeeId) === String(selectedIncidentForEdit.employeeId) || (emp?.code && String(inc.employeeCode) === String(emp.code))))
      ));
      const prevReqRef = (state.requests || []).find((r) => r && (r.id === `req_${targetId}` || r.id === targetId));
      const nextRev = nextDecisionRevision(selectedIncidentForEdit, prevIncRef, prevShiftRef, prevReqRef);
      const actorObj = {
        userId: resolvedCurrentUser?.id || currentEmpId || 'admin',
        userName: resolvedCurrentUser?.name || 'الإدارة العليا',
        role: 'admin'
      };

      // 1. تحصين وتحديث الوردية في state.shifts
      const updatedShifts = (state.shifts || []).map((s) => {
        if (!s) return s;
        const isTargetShift = s.date === targetDate && (
          String(s.employeeId) === String(selectedIncidentForEdit.employeeId) ||
          (emp?.code && String(s.employeeCode) === String(emp.code)) ||
          (selectedIncidentForEdit.shiftId && s.id === selectedIncidentForEdit.shiftId)
        );
        if (isTargetShift) {
          if (isWaivedAction) {
            return {
              ...s,
              ...buildWaivedShiftFields({
                reason: overrideReason.trim() || 'استثناء لائحي بقرار الإدارة',
                nowIso,
                revision: nextRev,
                prevStatusLabel: s.statusLabel
              })
            };
          }
          return {
            ...s,
            ...buildActiveShiftFields({
              nowIso,
              revision: nextRev,
              prevStatusLabel: s.statusLabel
            }),
            penaltyAmount: isManualDeduction ? penaltyAmt : (s.penaltyAmount || 0)
          };
        }
        return s;
      });

      // 2. تحديث واقعة التأخير في state.lateIncidents
      const buildIncOverrideFields = () => {
        if (isWaivedAction) {
          return {
            ...buildWaivedIncidentFields({
              reason: overrideReason.trim() || 'استثناء يدوي بقرار الإدارة',
              nowIso,
              actor: actorObj,
              revision: nextRev
            }),
            occurrenceNumber: selectedIncidentForEdit.occurrenceNumber || prevIncRef?.occurrenceNumber || 1,
            cycleOccurrenceNumber: selectedIncidentForEdit.cycleOccurrenceNumber || prevIncRef?.cycleOccurrenceNumber
          };
        }
        return {
          ...buildActiveIncidentFields({
            nowIso,
            actor: actorObj,
            revision: nextRev,
            status: isManualDeduction ? 'modified' : 'approved',
            decisionSource: isManualDeduction ? 'admin_manual' : 'admin_reactivated',
            overrideReason: overrideReason.trim()
          }),
          actionType: isManualDeduction ? 'deduction' : (overrideAction === 'termination' ? 'termination' : 'policy'),
          actionLabel: isManualDeduction ? `خصم ${overrideDeductionMinutes} دقيقة` : (overrideAction === 'termination' ? 'فصل / تحقيق إداري' : 'معتمد وفق اللائحة'),
          deductionMinutes: isManualDeduction ? (parseFloat(overrideDeductionMinutes) || 0) : 0,
          deductionHours: isManualDeduction ? Math.round(((parseFloat(overrideDeductionMinutes) || 0) / 60) * 100) / 100 : 0,
          penaltyAmount: isManualDeduction ? penaltyAmt : 0,
          isManualOverride: isManualDeduction
        };
      };

      const overrideFields = buildIncOverrideFields();
      let foundInIncidents = false;
      const updatedIncidents = (state.lateIncidents || []).map((inc) => {
        const isMatch = inc.id === targetId ||
          (selectedIncidentForEdit.shiftId && inc.shiftId && String(inc.shiftId) === String(selectedIncidentForEdit.shiftId)) ||
          (inc.date === targetDate && (
            String(inc.employeeId) === String(selectedIncidentForEdit.employeeId) ||
            (emp?.code && String(inc.employeeCode) === String(emp.code)) ||
            (emp?.id && String(inc.employeeId) === String(emp.id))
          ));
        if (isMatch) {
          foundInIncidents = true;
          return { ...inc, ...overrideFields };
        }
        return inc;
      });

      if (!foundInIncidents) {
        updatedIncidents.push({
          ...selectedIncidentForEdit,
          id: targetId || `late_inc_${selectedIncidentForEdit.employeeId}_${targetDate}`,
          employeeId: selectedIncidentForEdit.employeeId,
          employeeCode: emp?.code || selectedIncidentForEdit.employeeCode || '',
          employeeName: emp?.name || selectedIncidentForEdit.employeeName || '',
          date: targetDate,
          ...overrideFields
        });
      }

      // 3. تحديث أو إلغاء أي طلب مقترن في state.requests (بما في ذلك إبطال أي تظلم سابق عند إعادة التفعيل)
      const updatedRequests = (state.requests || []).map((r) => {
        if (!r) return r;
        const isTargetObjReq = !isWaivedAction &&
          (r.type === 'penalty_objection' || r.type === 'objection') &&
          (r.penaltyId === targetId || r.id === `obj_inc_${targetId}` || (r.date === targetDate && (String(r.employeeId) === String(selectedIncidentForEdit.employeeId) || (emp?.code && String(r.employeeCode) === String(emp.code)))));
        if (isTargetObjReq) {
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            adminApproved: false,
            isReactivated: false,
            reactivatedAt: null,
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            objection: { ...(r.objection || {}), status: 'overridden_by_admin' },
            updatedAt: nowIso
          };
        }
        const isTarget = r.id === `req_${targetId}` || r.id === targetId ||
          (r.date === targetDate && (String(r.employeeId) === String(selectedIncidentForEdit.employeeId) || (emp?.code && String(r.employeeCode) === String(emp.code))) && (r.subType === 'lateness' || r.type === 'penalty' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_')));
        if (isTarget) {
          return {
            ...r,
            impactVal: isWaivedAction ? 0 : (isManualDeduction ? (parseFloat(overrideDeductionMinutes) || 0) : r.impactVal),
            deductionMinutes: isWaivedAction ? 0 : (isManualDeduction ? (parseFloat(overrideDeductionMinutes) || 0) : r.deductionMinutes),
            amount: isWaivedAction ? 0 : (isManualDeduction ? penaltyAmt : r.amount),
            status: isWaivedAction ? 'cancelled' : (isManualDeduction ? 'modified' : 'approved'),
            isCancelled: isWaivedAction,
            waived: isWaivedAction,
            adminApproved: !isWaivedAction,
            isReactivated: !isWaivedAction,
            reactivatedAt: isWaivedAction ? null : nowIso,
            cancelledAt: isWaivedAction ? nowIso : null,
            cancelledBy: isWaivedAction ? actorObj.userName : null,
            waivedAt: isWaivedAction ? nowIso : null,
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            objection: isWaivedAction ? r.objection : null,
            cancellationReason: isWaivedAction ? (overrideReason.trim() || 'استثناء لائحي بقرار الإدارة') : '',
            reason: `${r.reason || ''} [تعديل إداري: ${overrideReason.trim()}]`
          };
        }
        return r;
      });

      // 4. في حالة التفعيل أو التعديل، نقوم بإعادة الاحتساب المباشر لضمان اتساق التكرارات مع الحفاظ على التعديل اليدوي عند اختيار خصم يدوي
      let finalIncidents = updatedIncidents;
      let finalRequests = updatedRequests;
      if (!isWaivedAction && emp) {
        try {
          const recalcRes = recalculateEmployeeCycleLateness({
            employeeId: emp.id,
            cycleFilterFn: effectiveCycleFilter,
            state: {
              ...state,
              shifts: updatedShifts,
              lateIncidents: updatedIncidents,
              requests: updatedRequests
            },
            payrollCycleId: selectedCycleMonth
          });
          if (recalcRes && Array.isArray(recalcRes.incidents)) {
            const newlyComputedMap = buildIncidentLookupMap(recalcRes.incidents);
            finalIncidents = updatedIncidents.map(item => {
              const fresh = findIncidentInLookupMap(newlyComputedMap, item);
              if (fresh && item.date === targetDate) {
                if (isManualDeduction) {
                  return {
                    ...fresh,
                    ...overrideFields,
                    occurrenceNumber: item.occurrenceNumber || fresh.occurrenceNumber,
                    cycleOccurrenceNumber: item.cycleOccurrenceNumber || fresh.cycleOccurrenceNumber
                  };
                }
                return {
                  ...fresh,
                  isReactivated: true,
                  reactivatedAt: nowIso,
                  decisionRevision: nextRev,
                  decisionUpdatedAt: nowIso,
                  isCancelled: false,
                  waived: false,
                  waiverSource: fresh.waiverSource === 'system_policy' ? 'system_policy' : null,
                  waiverType: fresh.waiverType === 'system' ? 'system' : null,
                  waiverLabel: fresh.waiverType === 'system' ? fresh.waiverLabel : null,
                  cancelledBy: null,
                  cancelledAt: null,
                  waivedAt: null,
                  cancellationReason: '',
                  objection: null,
                  modifiedBy: item.modifiedBy,
                  modifiedAt: item.modifiedAt,
                  updatedAt: nowIso,
                  overrideReason: overrideReason.trim(),
                  decisionSource: fresh.waiverType === 'system' ? 'system_policy' : 'admin_reactivated'
                };
              }
              if (fresh && (String(item.employeeId) === String(emp.id) || (emp.code && String(item.employeeCode) === String(emp.code))) && (!effectiveCycleFilter || effectiveCycleFilter(item.date))) {
                return fresh;
              }
              return item;
            });
            if (recalcRes.updatedRequests) {
              finalRequests = recalcRes.updatedRequests;
            }
          }
        } catch (e) {
          console.warn('[LatePenaltyPolicyModule] Inline recalc warning:', e);
        }
      }

      const updatedState = {
        ...state,
        shifts: updatedShifts,
        lateIncidents: finalIncidents,
        requests: finalRequests
      };

      // ⚡ تفريغ الكاش وتحديث الحالة وإغلاق المودال فوراً ثم الحفظ الفوري المنتظر للسيرفر لمنع الارتداد
      cycleCalculationCacheRef.current.clear();
      if (setState) setState(updatedState);
      setSelectedIncidentForEdit(null);
      showToast?.(isWaivedAction ? '✅ تم حفظ استثناء وإلغاء الجزاء بنجاح' : '✅ تم تفعيل الجزاء وإعادة احتسابه بنجاح');

      const deltaHint = {
        entityType: 'shift',
        entityId: String(emp?.id || selectedIncidentForEdit.employeeId),
        employeeId: String(emp?.id || selectedIncidentForEdit.employeeId),
        action: 'update',
        immediate: true,
        keepalive: true
      };

      if (saveState) {
        try {
          const saveRes = await saveState(updatedState, deltaHint, { shifts: updatedShifts, lateIncidents: finalIncidents, requests: finalRequests }, { immediate: true, keepalive: true });
          if (saveRes && saveRes.success === false && !saveRes.queued) {
            showToast?.('⚠️ تعذر تأكيد حفظ القرار على السيرفر، يرجى التحقق من الاتصال');
          }
        } catch (saveErr) {
          console.error('[LatePenaltyPolicyModule] saveState error:', saveErr);
        }
      }

      if (!isWaivedAction && (penaltyAmt > 0 || parseFloat(overrideDeductionMinutes) > 0)) {
        notifyOnPenaltyApplied?.({
          state: updatedState,
          emp,
          penalty: {
            actionTitle: overrideAction || 'تعديل جزاء تأخير',
            amount: penaltyAmt,
            deductionMinutes: parseFloat(overrideDeductionMinutes) || 0,
            date: selectedIncidentForEdit?.date || new Date().toISOString().slice(0, 10),
            reason: `تعديل واستثناء إداري لجزاء التأخير: ${overrideReason.trim() || 'قرار إداري'}`
          },
          branchName: emp?.branchName,
          source: 'late_penalty'
        })?.catch?.(() => { });
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: 'حفظ استثناء وتعديل جزاء تأخير',
        actionDetails: `الموظف: ${emp?.name || ''} - الإجراء: ${overrideAction}`,
        onExecute: performSaveOverride
      });
    } else {
      await performSaveOverride();
    }
  };

  // Handler: Direct One-Click Penalty Activation
  const handleDirectActivatePenalty = async (inc) => {
    if (!inc) return;
    if (!canModifyOrExempt) {
      showToast?.('🚫 ليس لديك صلاحية تعديل أو تفعيل الجزاءات.');
      return;
    }
    const targetDate = inc.date;
    const targetId = inc.id;
    const emp = employees.find((e) => e && String(e.id) === String(inc.employeeId));
    const nowIso = new Date().toISOString();

    const performActivate = async () => {
      const prevShiftRef = (state.shifts || []).find((s) => s && s.date === targetDate && (
        String(s.employeeId) === String(inc.employeeId) ||
        (emp?.code && String(s.employeeCode) === String(emp.code)) ||
        (inc.shiftId && s.id === inc.shiftId)
      ));
      const prevIncRef = (state.lateIncidents || []).find((i) => i && (
        i.id === targetId ||
        (inc.shiftId && i.shiftId && String(i.shiftId) === String(inc.shiftId)) ||
        (i.date === targetDate && (String(i.employeeId) === String(inc.employeeId) || (emp?.code && String(i.employeeCode) === String(emp.code))))
      ));
      const prevReqRef = (state.requests || []).find((r) => r && (r.id === `req_${targetId}` || r.id === targetId));
      const nextRev = nextDecisionRevision(inc, prevIncRef, prevShiftRef, prevReqRef);
      const actorObj = {
        userId: resolvedCurrentUser?.id || currentEmpId || 'admin',
        userName: resolvedCurrentUser?.name || 'الإدارة العليا',
        role: 'admin'
      };

      // 1. تنقية وتحديث الوردية
      const updatedShifts = (state.shifts || []).map((s) => {
        if (!s) return s;
        const isTarget = s.date === targetDate && (
          String(s.employeeId) === String(inc.employeeId) ||
          (emp?.code && String(s.employeeCode) === String(emp.code)) ||
          (inc.shiftId && s.id === inc.shiftId)
        );
        if (isTarget) {
          return {
            ...s,
            ...buildActiveShiftFields({
              nowIso,
              revision: nextRev,
              prevStatusLabel: s.statusLabel
            })
          };
        }
        return s;
      });

      const activeFields = buildActiveIncidentFields({
        nowIso,
        actor: actorObj,
        revision: nextRev,
        status: 'approved',
        decisionSource: 'admin_reactivated',
        overrideReason: 'تفعيل الجزاء وإلغاء الاستثناء الإداري بقرار الإدارة'
      });

      // 2. تنقية واقعة التأخير
      let foundInIncidents = false;
      const updatedIncidents = (state.lateIncidents || []).map((i) => {
        const isMatch = i.id === targetId ||
          (inc.shiftId && i.shiftId && String(i.shiftId) === String(inc.shiftId)) ||
          (i.date === targetDate && (
            String(i.employeeId) === String(inc.employeeId) ||
            (emp?.code && String(i.employeeCode) === String(emp.code)) ||
            (emp?.id && String(i.employeeId) === String(emp.id))
          ));
        if (isMatch) {
          foundInIncidents = true;
          return {
            ...i,
            actionType: 'policy',
            actionLabel: 'معتمد وفق اللائحة',
            ...activeFields
          };
        }
        return i;
      });

      if (!foundInIncidents) {
        updatedIncidents.push({
          ...inc,
          id: targetId || `late_inc_${inc.employeeId}_${targetDate}`,
          employeeId: inc.employeeId,
          employeeCode: emp?.code || inc.employeeCode || '',
          employeeName: emp?.name || inc.employeeName || '',
          date: targetDate,
          actionType: 'policy',
          actionLabel: 'معتمد وفق اللائحة',
          ...activeFields
        });
      }

      // 3. تنقية الطلبات وإبطال أي تظلم سابق مرتبط بهذه الواقعة
      const updatedRequests = (state.requests || []).map((r) => {
        if (!r) return r;
        const isTargetObjReq = (r.type === 'penalty_objection' || r.type === 'objection') &&
          (r.penaltyId === targetId || r.id === `obj_inc_${targetId}` || (r.date === targetDate && (String(r.employeeId) === String(inc.employeeId) || (emp?.code && String(r.employeeCode) === String(emp.code)))));
        if (isTargetObjReq) {
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            adminApproved: false,
            isReactivated: false,
            reactivatedAt: null,
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            objection: { ...(r.objection || {}), status: 'overridden_by_admin' },
            updatedAt: nowIso
          };
        }
        const isTarget = r.id === `req_${targetId}` || r.id === targetId ||
          (r.date === targetDate && (String(r.employeeId) === String(inc.employeeId) || (emp?.code && String(r.employeeCode) === String(emp.code))) && (r.subType === 'lateness' || r.type === 'penalty' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_')));
        if (isTarget) {
          return {
            ...r,
            status: 'approved',
            isCancelled: false,
            waived: false,
            adminApproved: true,
            isReactivated: true,
            reactivatedAt: nowIso,
            cancelledAt: null,
            cancelledBy: null,
            waivedAt: null,
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            objection: null,
            cancellationReason: ''
          };
        }
        return r;
      });

      // 4. إعادة الاحتساب المباشر
      let finalIncidents = updatedIncidents;
      let finalRequests = updatedRequests;
      if (emp) {
        try {
          const recalcRes = recalculateEmployeeCycleLateness({
            employeeId: emp.id,
            cycleFilterFn: effectiveCycleFilter,
            state: {
              ...state,
              shifts: updatedShifts,
              lateIncidents: updatedIncidents,
              requests: updatedRequests
            },
            payrollCycleId: selectedCycleMonth
          });
          if (recalcRes && Array.isArray(recalcRes.incidents)) {
            const newlyComputedMap = buildIncidentLookupMap(recalcRes.incidents);
            finalIncidents = updatedIncidents.map(item => {
              const fresh = findIncidentInLookupMap(newlyComputedMap, item);
              if (fresh && item.date === targetDate) {
                return {
                  ...fresh,
                  isReactivated: true,
                  reactivatedAt: nowIso,
                  decisionRevision: nextRev,
                  decisionUpdatedAt: nowIso,
                  isCancelled: false,
                  waived: false,
                  waiverSource: fresh.waiverSource === 'system_policy' ? 'system_policy' : null,
                  waiverType: fresh.waiverType === 'system' ? 'system' : null,
                  waiverLabel: fresh.waiverType === 'system' ? fresh.waiverLabel : null,
                  cancelledBy: null,
                  cancelledAt: null,
                  waivedAt: null,
                  cancellationReason: '',
                  objection: null,
                  modifiedBy: item.modifiedBy,
                  modifiedAt: item.modifiedAt,
                  updatedAt: nowIso,
                  overrideReason: item.overrideReason || 'تفعيل الجزاء وإلغاء الاستثناء الإداري بقرار الإدارة',
                  decisionSource: fresh.waiverType === 'system' ? 'system_policy' : 'admin_reactivated'
                };
              }
              if (fresh && (String(item.employeeId) === String(emp.id) || (emp.code && String(item.employeeCode) === String(emp.code))) && (!effectiveCycleFilter || effectiveCycleFilter(item.date))) {
                return fresh;
              }
              return item;
            });
            if (recalcRes.updatedRequests) {
              finalRequests = recalcRes.updatedRequests;
            }
          }
        } catch (e) {
          console.warn('Direct activate recalc warning:', e);
        }
      }

      const updatedState = {
        ...state,
        shifts: updatedShifts,
        lateIncidents: finalIncidents,
        requests: finalRequests
      };

      // ⚡ تفعيل لحظي فوري ثم حفظ فوري منتظر للسيرفر لمنع الارتداد
      cycleCalculationCacheRef.current.clear();
      if (setState) setState(updatedState);
      showToast?.('⚡ تم تفعيل الجزاء واحتسابه وفق اللائحة بنجاح!');

      const deltaHint = {
        entityType: 'shift',
        entityId: String(emp?.id || inc.employeeId),
        employeeId: String(emp?.id || inc.employeeId),
        action: 'update',
        immediate: true,
        keepalive: true
      };

      if (saveState) {
        try {
          const saveRes = await saveState(updatedState, deltaHint, { shifts: updatedShifts, lateIncidents: finalIncidents, requests: finalRequests }, { immediate: true, keepalive: true });
          if (saveRes && saveRes.success === false && !saveRes.queued) {
            showToast?.('⚠️ تعذر تأكيد حفظ التفعيل على السيرفر، يرجى التحقق من الاتصال');
          }
        } catch (saveErr) {
          console.error('[LatePenaltyPolicyModule] Direct activate saveState error:', saveErr);
        }
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: 'تفعيل جزاء تأخير ملغي',
        actionDetails: `الموظف: ${emp?.name || ''} - تاريخ: ${targetDate}`,
        onExecute: performActivate
      });
    } else {
      await performActivate();
    }
  };

  // Handler: Save Policy Configuration
  const handleSavePolicy = async () => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 ليس لديك صلاحية تعديل سياسة ولائحة الجزاءات. هذه العملية مقتصرة حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    const performSavePolicy = async () => {
      try {
        let updatedRequests = [...(state.requests || [])];
        const allNewIncidents = [];

        employees.forEach((emp) => {
          const res = recalculateEmployeeCycleLateness({
            employeeId: emp.id,
            cycleFilterFn: effectiveCycleFilter,
            state: { ...state, latePenaltyPolicy: policyDraft },
            payrollCycleId: selectedCycleMonth
          });
          allNewIncidents.push(...res.incidents);
          updatedRequests = res.updatedRequests;
        });

        const updatedState = {
          ...state,
          latePenaltyPolicy: policyDraft,
          bylaws: {
            ...(state.bylaws || {}),
            latePenaltyPolicy: policyDraft
          },
          lateIncidents: allNewIncidents,
          requests: updatedRequests
        };

        if (setState) setState(updatedState);
        if (saveState) await saveState(updatedState);

        setSubTab('review');
        showToast?.('✅ تم حفظ التعديلات اللائحية وإعادة احتساب وتطبيق التأخيرات فورياً!');
      } catch (err) {
        console.error('Error saving policy:', err);
        showToast?.('❌ حدث خطأ أثناء حفظ السياسة');
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'تعديل وحفظ لائحة وسياسة جزاءات التأخير',
        actionDetails: 'تحديث قواعد احتساب التأخير وتطبيقها على الموظفين',
        onExecute: performSavePolicy
      });
    } else {
      await performSavePolicy();
    }
  };

  // Handler: Restore Policy to Standard Defaults
  const handleRestoreDefaultPolicy = async () => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 ليس لديك صلاحية استعادة أو تعديل سياسة الجزاءات. هذه العملية مقتصرة حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: 'استعادة لائحة جزاءات التأخير القياسية',
      message: 'هل ترغب بالتأكيد في استعادة اللائحة القياسية الافتراضية لجزاءات التأخير؟\nسيتم إعادة تعيين الشرائح وسلالم الخصم للوضع الافتراضي.',
      confirmText: 'استعادة اللائحة الافتراضية',
      cancelText: 'إلغاء وتراجع',
      type: 'warning',
      icon: '⏱️'
    });
    if (!isConfirmed) return;

    const performRestorePolicy = async () => {
      try {
        setPolicyDraft(JSON.parse(JSON.stringify(DEFAULT_LATE_PENALTY_POLICY)));
        let updatedRequests = [...(state.requests || [])];
        const allNewIncidents = [];

        employees.forEach((emp) => {
          const res = recalculateEmployeeCycleLateness({
            employeeId: emp.id,
            cycleFilterFn: effectiveCycleFilter,
            state: { ...state, latePenaltyPolicy: DEFAULT_LATE_PENALTY_POLICY },
            payrollCycleId: selectedCycleMonth
          });
          allNewIncidents.push(...res.incidents);
          updatedRequests = res.updatedRequests;
        });

        const updatedState = {
          ...state,
          latePenaltyPolicy: DEFAULT_LATE_PENALTY_POLICY,
          bylaws: {
            ...(state.bylaws || {}),
            latePenaltyPolicy: DEFAULT_LATE_PENALTY_POLICY
          },
          lateIncidents: allNewIncidents,
          requests: updatedRequests
        };

        if (setState) setState(updatedState);
        if (saveState) await saveState(updatedState);

        setSubTab('review');
        showToast?.('🔄 تم استعادة سياسة جزاءات التأخير القياسية وإعادة احتساب السجلات بنجاح');
      } catch (err) {
        console.error('Error restoring default policy:', err);
        showToast?.('❌ حدث خطأ أثناء استعادة اللائحة');
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'استعادة سياسة جزاءات التأخير الافتراضية',
        actionDetails: 'إعادة تعيين سياسة التأخير القياسية',
        onExecute: performRestorePolicy
      });
    } else {
      await performRestorePolicy();
    }
  };

  // Branch name for display
  const currentBranchObj = branches.find((b) => b && String(b.id) === String(currentBranchId || filterBranch));
  const currentBranchName = currentBranchObj ? currentBranchObj.name : '';

  return (
    <div className="late-penalty-module" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      {/* Header Bar */}
      <div style={{
        background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
        color: '#fff',
        padding: '20px 24px',
        borderRadius: '16px',
        marginBottom: '22px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '24px' }}>⏱️</span>
            <h2 style={{ fontFamily: 'Cairo', margin: 0, fontSize: '20px', fontWeight: 800, color: '#f8fafc' }}>
              {isEmployee
                ? `سجل جزاءات وتأخيرات: ${loggedInEmp?.name || ''}`
                : isBranchManager
                  ? `لائحة وجزاءات التأخير - فرع ${currentBranchName || ''}`
                  : 'لائحة وجزاءات التأخير المستقلة (5 فئات)'}
            </h2>
            <span style={{
              background: 'rgba(16, 185, 129, 0.2)',
              color: '#34d399',
              fontSize: '11px',
              padding: '3px 10px',
              borderRadius: '20px',
              border: '1px solid rgba(52, 211, 153, 0.3)',
              fontWeight: 600
            }}>
              {isEmployee ? '👤 حساب الموظف' : isBranchManager ? `🏢 مدير فرع ${currentBranchName}` : '👑 الإدارة العامة'}
            </span>
          </div>
          <p style={{ margin: 0, color: '#94a3b8', fontSize: '13px', lineHeight: '1.5' }}>
            {isEmployee
              ? 'استعراض سجل تأخيراتك الشهرية المحسوبة طبقاً لجدول وردياتك وفئات التأخير المعتمدة'
              : 'نظام آلي متكامل لحساب التأخير مقارنة بالجدول الشهري، مع إعادة الاحتساب التلقائي وفصل الجزاء الزمني عن الخصم المالي'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {canModifyOrExempt && (
            <button
              className="btn"
              onClick={handleTriggerFullRecalculation}
              style={{
                background: 'rgba(255,255,255,0.1)',
                color: '#fff',
                border: '1px solid rgba(255,255,255,0.2)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 16px',
                borderRadius: '10px',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '13px'
              }}
              title="إعادة احتساب وترتيب التكرارات للدورة الحالية"
            >
              🔄 إعادة احتساب التأخيرات للدورة
            </button>
          )}
        </div>
      </div>

      {/* Sub-Navigation Tabs (Policy settings tab only for Super Admin with penalty modification permission) */}
      {isAdmin && canModifyOrExempt && (
        <div style={{
          display: 'flex',
          gap: '10px',
          borderBottom: '2px solid var(--border)',
          paddingBottom: '12px',
          marginBottom: '22px'
        }}>
          <button
            className={`btn ${subTab === 'review' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setSubTab('review')}
            style={{
              fontFamily: 'Cairo',
              fontSize: '14px',
              padding: '8px 18px',
              borderRadius: '10px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            📋 سجل ومراجعة التأخيرات ({filteredIncidents.length})
          </button>

          <button
            className={`btn ${subTab === 'policy' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setSubTab('policy')}
            style={{
              fontFamily: 'Cairo',
              fontSize: '14px',
              padding: '8px 18px',
              borderRadius: '10px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            ⚙️ تخصيص سياسة اللائحة والجزاءات
          </button>
        </div>
      )}

      {/* ── Sub-Tab 1: Audit & Review ── */}
      {subTab === 'review' && (
        <div>
          {/* Top KPI Metrics Cards (5 Tiers + Totals) */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '12px',
            marginBottom: '24px'
          }}>
            {/* Card 1: 0-10 min */}
            <div style={{
              background: 'var(--surface)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #10b981'
            }}>
              <div style={{ color: '#059669', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                🟢 0 – 10 دقائق
              </div>
              <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', fontFamily: 'Cairo' }}>
                {metrics.tier_0_10} <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--muted)' }}>مرة</span>
              </div>
              <div style={{ fontSize: '11px', color: '#10b981', marginTop: '2px' }}>
                سماح دائم (بدون خصم)
              </div>
            </div>

            {/* Card 2: 11-15 min */}
            <div style={{
              background: 'var(--surface)',
              border: '1px solid rgba(59, 130, 246, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #3b82f6'
            }}>
              <div style={{ color: '#2563eb', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                🔵 11 – 15 دقيقة
              </div>
              <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', fontFamily: 'Cairo' }}>
                {metrics.tier_11_15} <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--muted)' }}>مرة</span>
              </div>
              <div style={{ fontSize: '11px', color: '#3b82f6', marginTop: '2px' }}>
                خصم بعد المرة 3
              </div>
            </div>

            {/* Card 3: 16-30 min */}
            <div style={{
              background: 'var(--surface)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #f59e0b'
            }}>
              <div style={{ color: '#d97706', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                🟠 16 – 30 دقيقة
              </div>
              <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', fontFamily: 'Cairo' }}>
                {metrics.tier_16_30} <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--muted)' }}>مرة</span>
              </div>
              <div style={{ fontSize: '11px', color: '#f59e0b', marginTop: '2px' }}>
                خصم بعد المرة 2
              </div>
            </div>

            {/* Card 4: 31-60 min */}
            <div style={{
              background: 'var(--surface)',
              border: '1px solid rgba(234, 88, 12, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #ea580c'
            }}>
              <div style={{ color: '#c2410c', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                🔴 31 – 60 دقيقة
              </div>
              <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', fontFamily: 'Cairo' }}>
                {metrics.tier_31_60} <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--muted)' }}>مرة</span>
              </div>
              <div style={{ fontSize: '11px', color: '#ea580c', marginTop: '2px' }}>
                خصم بعد المرة 1
              </div>
            </div>

            {/* Card 5: > 60 min */}
            <div style={{
              background: 'var(--surface)',
              border: '1px solid rgba(220, 38, 38, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #dc2626'
            }}>
              <div style={{ color: '#b91c1c', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                🟣 أكثر من 60 دقيقة
              </div>
              <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', fontFamily: 'Cairo' }}>
                {metrics.tier_over_60} <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--muted)' }}>مرة</span>
              </div>
              <div style={{ fontSize: '11px', color: '#dc2626', marginTop: '2px' }}>
                خصم فوري / فصل عند 6
              </div>
            </div>

            {/* Card 6: Total Time Deduction & Financial Impact */}
            <div style={{
              background: 'linear-gradient(135deg, rgba(37, 99, 235, 0.08) 0%, rgba(30, 64, 175, 0.12) 100%)',
              border: '1px solid rgba(37, 99, 235, 0.3)',
              borderRadius: '12px',
              padding: '14px 16px',
              borderRight: '4px solid #2563eb'
            }}>
              <div style={{ color: '#1d4ed8', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                ⏱️ إجمالي الخصم المالي
              </div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#1e40af', fontFamily: 'Cairo' }}>
                {metrics.totalDeductionMinutes} دقيقة
              </div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#dc2626', marginTop: '2px' }}>
                ≈ {fmt(metrics.totalFinancialAmount)} ج.م
              </div>
            </div>
          </div>

          {/* Advanced Filter Bar (Scoped per role) */}
          <div style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            padding: '16px',
            borderRadius: '12px',
            marginBottom: '20px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '12px',
            alignItems: 'center'
          }}>
            {/* Month Cycle Filter */}
            <div className="field" style={{ margin: 0 }}>
              <label style={{ fontSize: '12px', color: '#0f766e', fontWeight: 'bold' }}>📅 دورة الشهر</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <button
                  type="button"
                  className="btn btn-secondary active:scale-95 transition-transform"
                  style={{ padding: '4px 8px', fontSize: '11px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)' }}
                  title="الشهر السابق"
                  onClick={() => {
                    const [y, m] = selectedCycleMonth.split('-').map(Number);
                    const prev = new Date(y, m - 2, 1);
                    const prevMonthStr = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
                    startCycleTransition(() => setSelectedCycleMonth(prevMonthStr));
                  }}
                >
                  ◀
                </button>
                <input
                  type="month"
                  value={selectedCycleMonth}
                  onChange={(e) => {
                    const val = e.target.value;
                    startCycleTransition(() => setSelectedCycleMonth(val));
                  }}
                  style={{ padding: '7px 8px', fontSize: '13px', borderRadius: '8px', border: '1.5px solid #0f766e', background: 'var(--surface)', fontWeight: 'bold', flex: 1 }}
                />
                <button
                  type="button"
                  className="btn btn-secondary active:scale-95 transition-transform"
                  style={{ padding: '4px 8px', fontSize: '11px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--border)' }}
                  title="الشهر التالي"
                  onClick={() => {
                    const [y, m] = selectedCycleMonth.split('-').map(Number);
                    const next = new Date(y, m, 1);
                    const nextMonthStr = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
                    startCycleTransition(() => setSelectedCycleMonth(nextMonthStr));
                  }}
                >
                  ▶
                </button>
              </div>
              {isPendingCycleTransition && (
                <div style={{ fontSize: '11px', color: '#0d9488', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '3px' }}>
                  <span className="spinner-border spinner-border-sm" role="status" style={{ display: 'inline-block', width: '10px', height: '10px', border: '2px solid #0d9488', borderRightColor: 'transparent', borderRadius: '50%', animation: 'spin 0.75s linear infinite' }} />
                  جاري التحديث...
                </div>
              )}
            </div>
            {/* Search (For managers & admins) */}
            {!isEmployee && (
              <div className="field" style={{ margin: 0 }}>
                <label style={{ fontSize: '12px', color: 'var(--muted)' }}>بحث بالاسم أو الكود</label>
                <input
                  type="text"
                  placeholder="ابحث..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
                />
              </div>
            )}

            {/* Branch Filter */}
            {isAdmin ? (
              <div className="field" style={{ margin: 0 }}>
                <label style={{ fontSize: '12px', color: 'var(--muted)' }}>الفرع</label>
                <select
                  value={filterBranch}
                  onChange={(e) => {
                    const val = e.target.value;
                    startCycleTransition(() => {
                      setFilterBranch(val);
                      if (val && filterEmpId) {
                        const bObj = branches.find((b) => b && (String(b.id) === String(val) || String(b.code) === String(val) || String(b.branchCode) === String(val)));
                        const bIds = getBranchIdentifiers(bObj || { id: val }, branches);
                        const empObj = employees.find((empItem) => String(empItem.id) === String(filterEmpId) || (empItem.code && String(empItem.code) === String(filterEmpId)));
                        if (empObj && !isEmployeeInBranch(empObj, bIds)) {
                          setFilterEmpId('');
                        }
                      }
                    });
                  }}
                  style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
                >
                  <option value="">جميع الفروع</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            ) : isEmployee && isMultiBranchEmp ? (
              <div className="field" style={{ margin: 0 }}>
                <label style={{ fontSize: '12px', color: 'var(--muted)' }}>فرع العمل</label>
                <select
                  value={filterBranch}
                  onChange={(e) => {
                    const val = e.target.value;
                    startCycleTransition(() => setFilterBranch(val));
                  }}
                  style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
                >
                  <option value="">جميع فروعي ({loggedInEmp.branchesDetails.length} فروع)</option>
                  {loggedInEmp.branchesDetails.map((bd) => {
                    const bObj = branches.find((b) => b && String(b.id) === String(bd.branchId));
                    return (
                      <option key={bd.branchId} value={bd.branchId}>
                        {bObj ? bObj.name : bd.branchName || bd.branchId}
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : null}

            {/* Employee Filter (Admin & Branch Manager only) */}
            {!isEmployee && (
              <div className="field" style={{ margin: 0 }}>
                <label style={{ fontSize: '12px', color: 'var(--muted)' }}>الموظف</label>
                <select
                  value={filterEmpId}
                  onChange={(e) => {
                    const val = e.target.value;
                    startCycleTransition(() => setFilterEmpId(val));
                  }}
                  style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
                >
                  <option value="">جميع موظفي {isBranchManager ? `فرع ${currentBranchName}` : 'المؤسسة'}</option>
                  {selectableEmployees.map((e) => (
                    <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                  ))}
                </select>
              </div>
            )}

            {/* Filter Tier */}
            <div className="field" style={{ margin: 0 }}>
              <label style={{ fontSize: '12px', color: 'var(--muted)' }}>فئة التأخير</label>
              <select
                value={filterTier}
                onChange={(e) => {
                  const val = e.target.value;
                  startCycleTransition(() => setFilterTier(val));
                }}
                style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
              >
                <option value="all">جميع الفئات الـ 5</option>
                <option value="tier_0_10">فئة 0 - 10 دقائق</option>
                <option value="tier_11_15">فئة 11 - 15 دقيقة</option>
                <option value="tier_16_30">فئة 16 - 30 دقيقة</option>
                <option value="tier_31_60">فئة 31 - 60 دقيقة</option>
                <option value="tier_over_60">فئة أكثر من 60 دقيقة</option>
              </select>
            </div>

            {/* Filter Status */}
            <div className="field" style={{ margin: 0 }}>
              <label style={{ fontSize: '12px', color: 'var(--muted)' }}>حالة الجزاء</label>
              <select
                value={filterStatus}
                onChange={(e) => {
                  const val = e.target.value;
                  startCycleTransition(() => setFilterStatus(val));
                }}
                style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px' }}
              >
                <option value="all">جميع الحالات</option>
                <option value="approved">معتمد</option>
                <option value="pending">معلق</option>
                <option value="modified">معدل / مستثنى</option>
                <option value="cancelled">ملغى</option>
              </select>
            </div>

            {/* Filter Decision Source */}
            <div className="field" style={{ margin: 0 }}>
              <label style={{ fontSize: '12px', color: 'var(--muted)' }}>مصدر القرار / الاعتماد</label>
              <select
                value={filterDecisionSource}
                onChange={(e) => {
                  const val = e.target.value;
                  startCycleTransition(() => setFilterDecisionSource(val));
                }}
                style={{ padding: '7px 10px', fontSize: '13px', borderRadius: '8px', fontWeight: 600 }}
              >
                <option value="all">جميع مصادر القرارات</option>
                <option value="admin_manual">👔 قرارات إدارية يدوية فقط</option>
                <option value="system_policy">🤖 سماح تلقائي من النظام (وفق اللائحة)</option>
                <option value="system_permission">🎫 أذونات رسمية معتمدة</option>
                <option value="active_deductions">⚖️ جزاءات وخصومات فعلية</option>
              </select>
            </div>
          </div>

          {/* Incidents Data Table */}
          <div style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '14px',
            overflow: 'hidden',
            boxShadow: '0 2px 10px rgba(0,0,0,0.03)',
            opacity: isPendingCycleTransition ? 0.7 : 1,
            transition: 'opacity 150ms ease-in-out'
          }}>
            <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch', maxHeight: '720px' }}>
              <table style={{ width: '100%', minWidth: '1250px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'right' }}>
                <thead>
                  <tr style={{ background: 'var(--background)', borderBottom: '2px solid var(--border)', color: 'var(--muted)', fontFamily: 'Cairo', position: 'sticky', top: 0, zIndex: 3, boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                    <th style={{ padding: '12px 14px', width: '95px' }}>التاريخ</th>
                    {!isEmployee && <th style={{ padding: '12px 14px', width: '180px' }}>الموظف والفرع</th>}
                    {isEmployee && isMultiBranchEmp && <th style={{ padding: '12px 14px', width: '130px' }}>الفرع</th>}
                    <th style={{ padding: '12px 14px', width: '120px' }}>موعد الشيفت (المجدول)</th>
                    <th style={{ padding: '12px 14px', width: '110px' }}>الحضور الفعلي</th>
                    <th style={{ padding: '12px 14px', width: '110px' }}>دقائق التأخير</th>
                    <th style={{ padding: '12px 14px', width: '110px' }}>الفئة اللائحية</th>
                    <th style={{ padding: '12px 14px', width: '95px', textAlign: 'center' }}>التكرار بالدورة</th>
                    <th style={{ padding: '12px 14px', width: '160px' }}>الجزاء اللائحي</th>
                    <th style={{ padding: '12px 14px', width: '100px' }}>الخصم المالي</th>
                    <th style={{ padding: '12px 14px', width: '115px' }}>الحالة</th>
                    {canModifyOrExempt && <th style={{ padding: '12px 14px', width: '125px', textAlign: 'center' }}>الإجراءات</th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredIncidents.length === 0 ? (
                    <tr>
                      <td colSpan={12} style={{ padding: '40px', textAlign: 'center', color: 'var(--muted)' }}>
                        <div style={{ fontSize: '32px', marginBottom: '8px' }}>🎉</div>
                        {isEmployee
                          ? 'سجل الحضور ممتاز! لا توجد وقائع تأخير مسجلة لك في هذه الفترة.'
                          : 'لا توجد وقائع تأخير مسجلة مطابقة لمعايير البحث الحالية.'}
                      </td>
                    </tr>
                  ) : (
                    paginatedIncidents.map((inc) => (
                      <tr
                        key={inc.id}
                        style={{
                          borderBottom: '1px solid var(--border)',
                          background: inc.status === 'cancelled' ? 'rgba(0,0,0,0.02)' : 'transparent',
                          opacity: inc.status === 'cancelled' ? 0.6 : 1,
                          contentVisibility: 'auto',
                          containIntrinsicSize: '0 48px'
                        }}
                      >
                        <td style={{ padding: '12px 14px', fontWeight: 600 }}>
                          {inc.date}
                        </td>
                        {!isEmployee && (
                          <td style={{ padding: '12px 14px' }}>
                            <div style={{ fontWeight: 700, color: 'var(--text)' }}>{inc.employeeName}</div>
                            <div style={{ fontSize: '11px', color: 'var(--muted)' }}>
                              كود: {inc.employeeCode} · {inc.branchName}
                            </div>
                          </td>
                        )}
                        {isEmployee && isMultiBranchEmp && (
                          <td style={{ padding: '12px 14px', fontWeight: 600, color: 'var(--primary-dark)' }}>
                            {inc.branchName}
                          </td>
                        )}
                        <td style={{ padding: '12px 14px', color: '#2563eb', fontWeight: 600 }}>
                          ⏰ {inc.scheduledStartTime}
                        </td>
                        <td style={{ padding: '12px 14px', fontWeight: 600 }}>
                          🚪 {inc.actualPunchInTime}
                        </td>
                        <td style={{ padding: '12px 14px' }}>
                          <span style={{
                            background: inc.lateMinutes > 30 ? 'rgba(220, 38, 38, 0.12)' : 'rgba(245, 158, 11, 0.12)',
                            color: inc.lateMinutes > 30 ? '#dc2626' : '#d97706',
                            padding: '3px 8px',
                            borderRadius: '6px',
                            fontWeight: 700,
                            fontSize: '12px'
                          }}>
                            {inc.lateMinutes} دقيقة
                          </span>
                        </td>
                        <td style={{ padding: '12px 14px' }}>
                          <span style={{
                            background: inc.tierColor ? `${inc.tierColor}18` : 'rgba(0,0,0,0.06)',
                            color: inc.tierColor || 'var(--text)',
                            border: `1px solid ${inc.tierColor || '#ccc'}40`,
                            padding: '3px 8px',
                            borderRadius: '6px',
                            fontWeight: 600,
                            fontSize: '11px'
                          }}>
                            {inc.tierName}
                          </span>
                        </td>
                        <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px' }}>
                            <span
                              title={`المرة #${inc.occurrenceNumber || 1} في ${inc.tierName || 'الفئة'}${inc.cycleOccurrenceNumber ? ` (الواقعة رقم ${inc.cycleOccurrenceNumber} إجمالياً بالدورة)` : ''}`}
                              style={{
                                background: inc.status === 'cancelled'
                                  ? 'rgba(239, 68, 68, 0.08)'
                                  : (inc.status === 'approved_permission_exempt' || inc.permissionRequestId
                                    ? 'rgba(16, 185, 129, 0.08)'
                                    : 'var(--background)'),
                                color: inc.status === 'cancelled'
                                  ? '#dc2626'
                                  : (inc.status === 'approved_permission_exempt' || inc.permissionRequestId
                                    ? '#059669'
                                    : 'var(--text)'),
                                border: `1px solid ${inc.status === 'cancelled'
                                  ? 'rgba(239, 68, 68, 0.25)'
                                  : (inc.status === 'approved_permission_exempt' || inc.permissionRequestId
                                    ? 'rgba(16, 185, 129, 0.3)'
                                    : 'var(--border)')
                                  }`,
                                padding: '3px 9px',
                                borderRadius: '12px',
                                fontWeight: 700,
                                fontSize: '12px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px'
                              }}
                            >
                              <span>المرة #{inc.occurrenceNumber || 1}</span>
                              {inc.status === 'cancelled' && (
                                <span style={{ fontSize: '10px', opacity: 0.85, fontWeight: 600 }}>(مستثنى)</span>
                              )}
                              {(inc.status === 'approved_permission_exempt' || inc.permissionRequestId) && (
                                <span style={{ fontSize: '10px', opacity: 0.85, fontWeight: 600 }}>(إذن)</span>
                              )}
                              {inc.status === 'modified' && (
                                <span style={{ fontSize: '10px', opacity: 0.85, fontWeight: 600 }}>(معدل)</span>
                              )}
                            </span>
                            {inc.cycleOccurrenceNumber && inc.cycleOccurrenceNumber !== inc.occurrenceNumber && (
                              <span style={{ fontSize: '10px', color: 'var(--muted)' }} title="الترتيب الإجمالي لكافة تأخيرات الموظف داخل هذه الدورة">
                                دورة #{inc.cycleOccurrenceNumber}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '12px 14px' }}>
                          {(() => {
                            const { isSysGrace, isPerm, isAdminWaived, isAdminModifiedOrReactivated, modifierName } = classifyLateIncidentDisplay(inc);

                            if (isAdminWaived) {
                              return (
                                <div>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <div style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      background: 'rgba(99, 102, 241, 0.1)',
                                      color: '#4338ca',
                                      border: '1px solid rgba(99, 102, 241, 0.25)',
                                      padding: '3px 8px',
                                      borderRadius: '6px',
                                      fontSize: '11.5px',
                                      fontWeight: 700
                                    }} title={inc.cancellationReason || inc.overrideReason || inc.details}>
                                      <span>👔</span>
                                      <span>{inc.actionLabel && !inc.actionLabel.includes('سماح تلقائي') ? inc.actionLabel : 'إلغاء بقرار الإدارة'}</span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedIncidentAudit(inc);
                                      }}
                                      style={{
                                        border: '1px solid #c7d2fe',
                                        background: '#eef2ff',
                                        color: '#4338ca',
                                        padding: '2px 6px',
                                        borderRadius: '6px',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '3px'
                                      }}
                                      title="من ألغاه ومتى؟ عرض بيانات المسؤول وتوقيت الإلغاء"
                                    >
                                      <span>ℹ️</span>
                                      <span>من ألغاه؟</span>
                                    </button>
                                  </div>
                                  <div style={{ fontSize: '10px', color: '#6366f1', marginTop: '3px', fontWeight: 600 }}>
                                    قرار إداري ({modifierName})
                                  </div>
                                </div>
                              );
                            }

                            if (isPerm) {
                              return (
                                <div>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <div style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      background: 'rgba(16, 185, 129, 0.1)',
                                      color: '#047857',
                                      border: '1px solid rgba(16, 185, 129, 0.25)',
                                      padding: '3px 8px',
                                      borderRadius: '6px',
                                      fontSize: '11.5px',
                                      fontWeight: 700
                                    }} title={inc.overrideReason || inc.details}>
                                      <span>🎫</span>
                                      <span>{inc.actionLabel || 'سماح (إذن رسمي معتمد)'}</span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedIncidentAudit(inc);
                                      }}
                                      style={{
                                        border: '1px solid #a7f3d0',
                                        background: '#ecfdf5',
                                        color: '#047857',
                                        padding: '2px 6px',
                                        borderRadius: '6px',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                      }}
                                      title="تفاصيل الإذن الرسمي وسند السماح"
                                    >
                                      ℹ️
                                    </button>
                                  </div>
                                  <div style={{ fontSize: '10px', color: '#059669', marginTop: '3px', fontWeight: 600 }}>
                                    إذن رسمي معتمد
                                  </div>
                                </div>
                              );
                            }

                            if (isSysGrace || inc.actionType === 'grace') {
                              return (
                                <div>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <div style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      background: 'rgba(14, 165, 233, 0.1)',
                                      color: '#0284c7',
                                      border: '1px solid rgba(14, 165, 233, 0.25)',
                                      padding: '3px 8px',
                                      borderRadius: '6px',
                                      fontSize: '11.5px',
                                      fontWeight: 700
                                    }} title={inc.overrideReason || inc.details}>
                                      <span>🤖</span>
                                      <span>{inc.actionLabel || `سماح تلقائي (وفق اللائحة - المرة #${inc.occurrenceNumber || 1})`}</span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedIncidentAudit(inc);
                                      }}
                                      style={{
                                        border: '1px solid #bae6fd',
                                        background: '#f0f9ff',
                                        color: '#0284c7',
                                        padding: '2px 6px',
                                        borderRadius: '6px',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                      }}
                                      title="تفاصيل السند اللائحي والحساب الآلي"
                                    >
                                      ℹ️
                                    </button>
                                  </div>
                                  <div style={{ fontSize: '10px', color: '#0284c7', marginTop: '3px', fontWeight: 600 }}>
                                    سماح آلي (لائحة العمل - بدون خصم)
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div>
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                  <div style={{
                                    fontWeight: 700,
                                    color: inc.actionType === 'termination' ? '#dc2626' : '#ea580c'
                                  }}>
                                    {inc.actionLabel}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedIncidentAudit(inc);
                                    }}
                                    style={{
                                      border: '1px solid #fed7aa',
                                      background: '#fff7ed',
                                      color: '#c2410c',
                                      padding: '2px 6px',
                                      borderRadius: '6px',
                                      fontSize: '11px',
                                      fontWeight: 700,
                                      cursor: 'pointer'
                                    }}
                                    title="تفاصيل الحساب اللائحي والخصم"
                                  >
                                    ℹ️
                                  </button>
                                </div>
                                {inc.deductionMinutes > 0 && (
                                  <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>
                                    خصم: {inc.deductionMinutes} دقيقة ({inc.deductionHours} ساعة)
                                  </div>
                                )}
                                {isAdminModifiedOrReactivated && (
                                  <div style={{ fontSize: '10px', color: inc.status === 'modified' ? '#2563eb' : '#059669', marginTop: '2px', fontWeight: 600 }}>
                                    {inc.status === 'modified' ? `✏️ تعديل إداري (${modifierName})` : `⚡ تفعيل إداري (${modifierName})`}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td style={{ padding: '12px 14px', fontWeight: 700, color: inc.penaltyAmount > 0 ? '#dc2626' : 'var(--muted)' }}>
                          {inc.penaltyAmount > 0 ? `${fmt(inc.penaltyAmount)} ج.م` : 'بدون خصم'}
                        </td>
                        <td style={{ padding: '12px 14px' }}>
                          {(() => {
                            const { isSysGrace, isPerm, isAdminWaived } = classifyLateIncidentDisplay(inc);

                            if (isPerm) {
                              return (
                                <span style={{ background: 'rgba(16,185,129,0.15)', color: '#047857', border: '1px solid rgba(16,185,129,0.3)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700 }} title={inc.overrideReason}>
                                  ⏰ إذن معتمد (معفى)
                                </span>
                              );
                            }
                            if (isAdminWaived) {
                              return (
                                <span style={{ background: 'rgba(99,102,241,0.1)', color: '#4338ca', border: '1px solid rgba(99,102,241,0.25)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700 }} title={inc.cancellationReason || inc.overrideReason}>
                                  👔 ملغي بقرار الإدارة
                                </span>
                              );
                            }
                            if (isSysGrace || (inc.status === 'approved' && inc.actionType === 'grace')) {
                              return (
                                <span style={{ background: 'rgba(14,165,233,0.1)', color: '#0284c7', border: '1px solid rgba(14,165,233,0.25)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 }} title={inc.overrideReason}>
                                  🤖 سماح نظام (وفق اللائحة)
                                </span>
                              );
                            }
                            if (inc.status === 'modified') {
                              return (
                                <span style={{ background: 'rgba(59,130,246,0.1)', color: '#3b82f6', border: '1px solid rgba(59,130,246,0.25)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 }} title={inc.overrideReason}>
                                  ✏️ مستثنى / معدل
                                </span>
                              );
                            }
                            if (inc.status === 'objection_pending') {
                              return (
                                <span style={{ background: 'rgba(245,158,11,0.1)', color: '#d97706', border: '1px solid rgba(245,158,11,0.25)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 }}>
                                  ✋ تظلم قيد المراجعة
                                </span>
                              );
                            }
                            if (inc.status === 'pending') {
                              return (
                                <span style={{ background: 'rgba(245,158,11,0.1)', color: '#f59e0b', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 }}>
                                  ⏳ معلق
                                </span>
                              );
                            }
                            if (inc.isReactivated) {
                              return (
                                <span style={{ background: 'rgba(16,185,129,0.12)', color: '#059669', border: '1px solid rgba(16,185,129,0.3)', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700 }} title={inc.overrideReason}>
                                  ⚡ مفعل بقرار الإدارة
                                </span>
                              );
                            }
                            return (
                              <span style={{ background: 'rgba(16,185,129,0.1)', color: '#10b981', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600 }}>
                                ✅ معتمد
                              </span>
                            );
                          })()}
                        </td>
                        {canModifyOrExempt && (
                          <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                            <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', justifyContent: 'center' }}>
                              {(inc.status === 'cancelled' || inc.isCancelled || inc.waived) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDirectActivatePenalty(inc);
                                  }}
                                  style={{
                                    padding: '5px 10px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    borderRadius: '6px',
                                    border: '1px solid #10b981',
                                    color: '#059669',
                                    background: '#ecfdf5',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}
                                  title="تفعيل الجزاء فوراً واحتسابه وفق اللائحة"
                                >
                                  ⚡ تفعيل الجزاء
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedIncidentForEdit(inc);
                                  const isCancelled = inc.status === 'cancelled' || inc.isCancelled || inc.waived;
                                  if (isCancelled) {
                                    setOverrideAction('policy');
                                    setOverrideStatus('approved');
                                    setOverrideDeductionMinutes(0);
                                    setOverrideReason(inc.overrideReason || 'تفعيل الجزاء وتطبيق لائحة التأخيرات');
                                  } else {
                                    setOverrideAction(inc.actionType === 'deduction' ? 'deduction' : (inc.actionType === 'termination' ? 'termination' : 'grace'));
                                    setOverrideDeductionMinutes(inc.deductionMinutes || 0);
                                    setOverrideReason(inc.overrideReason || '');
                                    setOverrideStatus(inc.status || 'approved');
                                  }
                                }}
                                style={{
                                  padding: '5px 12px',
                                  fontSize: '12px',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border)',
                                  cursor: 'pointer'
                                }}
                                title="تعديل أو استثناء الجزاء مع كتابة مبرر"
                              >
                                ⚙️ تعديل / استثناء
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination & Footer Controls */}
            {filteredIncidents.length > 0 && (
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '12px 18px',
                background: 'var(--background)',
                borderTop: '1px solid var(--border)',
                flexWrap: 'wrap',
                gap: '12px',
                fontSize: '13px'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ color: 'var(--muted)' }}>
                    عرض {paginatedIncidents.length} من إجمالي {filteredIncidents.length} واقعة تأخير
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>لكل صفحة:</span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10));
                        setCurrentPage(1);
                      }}
                      style={{ padding: '3px 8px', borderRadius: '6px', fontSize: '12px', border: '1px solid var(--border)' }}
                    >
                      <option value={15}>15</option>
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value="all">عرض الكل</option>
                    </select>
                  </div>
                </div>

                {pageSize !== 'all' && totalPages > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      style={{ padding: '4px 10px', fontSize: '12px', borderRadius: '6px' }}
                    >
                      ◀ السابق
                    </button>

                    <span style={{ padding: '0 8px', fontWeight: 700, color: 'var(--primary-dark)' }}>
                      صفحة {currentPage} من {totalPages}
                    </span>

                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={currentPage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      style={{ padding: '4px 10px', fontSize: '12px', borderRadius: '6px' }}
                    >
                      التالي ▶
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Sub-Tab 2: Policy Matrix Settings (Admin Only) ── */}
      {subTab === 'policy' && isAdmin && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '24px', borderRadius: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--primary-dark)', fontSize: '18px' }}>
                ⚙️ تخصيص فئات وجداول جزاءات التأخير
              </h3>
              <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '13px' }}>
                تتيح هذه الشاشة تعديل مدد الفئات، جدول الجزاءات لكل تكرار، وقيم الخصم بالدقائق بدون الحاجة لتعديل الكود البرمجي
              </p>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                className="btn btn-ghost"
                onClick={handleRestoreDefaultPolicy}
                style={{ border: '1px solid var(--border)', fontSize: '13px' }}
              >
                🔄 استعادة اللائحة القياسية
              </button>
              <button
                className="btn btn-primary"
                onClick={handleSavePolicy}
                style={{ fontSize: '13px', fontWeight: 700 }}
              >
                💾 حفظ التعديلات اللائحية
              </button>
            </div>
          </div>

          {/* Tiers List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {policyDraft.tiers.map((tier, tierIdx) => (
              <div
                key={tier.id}
                style={{
                  background: 'var(--background)',
                  border: `1px solid ${tier.color || 'var(--border)'}50`,
                  borderRadius: '14px',
                  padding: '18px',
                  borderRight: `6px solid ${tier.color || '#3b82f6'}`
                }}
              >
                {/* Tier Title & Minutes Range */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '18px' }}>🏷️</span>
                    <input
                      type="text"
                      value={tier.name}
                      onChange={(e) => {
                        const updated = [...policyDraft.tiers];
                        updated[tierIdx].name = e.target.value;
                        setPolicyDraft({ ...policyDraft, tiers: updated });
                      }}
                      style={{
                        fontFamily: 'Cairo',
                        fontWeight: 700,
                        fontSize: '15px',
                        padding: '4px 8px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        width: '220px'
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                    <span>نطاق الدقائق: من</span>
                    <input
                      type="number"
                      value={tier.minMinutes}
                      onChange={(e) => {
                        const updated = [...policyDraft.tiers];
                        updated[tierIdx].minMinutes = parseInt(e.target.value, 10) || 0;
                        setPolicyDraft({ ...policyDraft, tiers: updated });
                      }}
                      style={{ width: '60px', padding: '4px', textAlign: 'center', borderRadius: '6px', border: '1px solid var(--border)' }}
                    />
                    <span>إلى</span>
                    <input
                      type="number"
                      value={tier.maxMinutes}
                      onChange={(e) => {
                        const updated = [...policyDraft.tiers];
                        updated[tierIdx].maxMinutes = parseInt(e.target.value, 10) || 9999;
                        setPolicyDraft({ ...policyDraft, tiers: updated });
                      }}
                      style={{ width: '60px', padding: '4px', textAlign: 'center', borderRadius: '6px', border: '1px solid var(--border)' }}
                    />
                    <span>دقيقة</span>
                  </div>
                </div>

                {/* Occurrence Table for this Tier */}
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'right' }}>
                    <thead>
                      <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', color: 'var(--muted)' }}>
                        <th style={{ padding: '8px 10px', width: '90px' }}>رقم التكرار</th>
                        <th style={{ padding: '8px 10px', width: '140px' }}>نوع الإجراء</th>
                        <th style={{ padding: '8px 10px', width: '100px' }}>دقائق الخصم</th>
                        <th style={{ padding: '8px 10px' }}>نص الجزاء والوصف</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tier.penalties.map((pen, pIdx) => (
                        <tr key={pen.occurrence} style={{ borderBottom: '1px solid rgba(0,0,0,0.04)' }}>
                          <td style={{ padding: '8px 10px', fontWeight: 700 }}>
                            {pen.isDefaultBeyond ? 'المرة 6 فأكثر' : `المرة رقم ${pen.occurrence}`}
                          </td>
                          <td style={{ padding: '8px 10px' }}>
                            <select
                              value={pen.action}
                              onChange={(e) => {
                                const updated = [...policyDraft.tiers];
                                updated[tierIdx].penalties[pIdx].action = e.target.value;
                                if (e.target.value === 'grace') {
                                  updated[tierIdx].penalties[pIdx].deductionMinutes = 0;
                                  updated[tierIdx].penalties[pIdx].label = 'سماح';
                                }
                                setPolicyDraft({ ...policyDraft, tiers: updated });
                              }}
                              style={{ padding: '4px 6px', fontSize: '12px', borderRadius: '6px', width: '100%' }}
                            >
                              <option value="grace">سماح (بدون خصم)</option>
                              <option value="deduction">خصم زمني (دقائق/ساعات)</option>
                              <option value="termination">فصل / تحقيق إداري</option>
                              <option value="warning">إنذار رسمي</option>
                            </select>
                          </td>
                          <td style={{ padding: '8px 10px' }}>
                            <input
                              type="number"
                              disabled={pen.action === 'grace' || pen.action === 'termination'}
                              value={pen.deductionMinutes}
                              onChange={(e) => {
                                const updated = [...policyDraft.tiers];
                                const val = parseInt(e.target.value, 10) || 0;
                                updated[tierIdx].penalties[pIdx].deductionMinutes = val;
                                updated[tierIdx].penalties[pIdx].label = val >= 60 ? `خصم ${val / 60} ساعة (${val} دقيقة)` : `خصم ${val} دقيقة`;
                                setPolicyDraft({ ...policyDraft, tiers: updated });
                              }}
                              style={{ width: '80px', padding: '4px', textAlign: 'center', borderRadius: '6px', border: '1px solid var(--border)' }}
                            />
                          </td>
                          <td style={{ padding: '8px 10px' }}>
                            <input
                              type="text"
                              value={pen.label}
                              onChange={(e) => {
                                const updated = [...policyDraft.tiers];
                                updated[tierIdx].penalties[pIdx].label = e.target.value;
                                setPolicyDraft({ ...policyDraft, tiers: updated });
                              }}
                              style={{ width: '100%', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)' }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Exception / Override Modal ── */}
      {selectedIncidentForEdit && (
        <div
          className="modal-overlay"
          onClick={() => setSelectedIncidentForEdit(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            backdropFilter: 'blur(3px)'
          }}
        >
          <div
            className="modal-card"
            role="document"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: '16px',
              width: '90%',
              maxWidth: '520px',
              padding: '24px',
              boxShadow: '0 20px 40px rgba(0,0,0,0.2)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--primary-dark)' }}>
                ⚙️ تعديل أو استثناء واقعة تأخير
              </h3>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedIncidentForEdit(null);
                }}
                style={{ cursor: 'pointer', fontSize: '16px', padding: '4px 10px', borderRadius: '8px' }}
                title="إغلاق النافذة"
              >
                ✕
              </button>
            </div>

            <div style={{ background: 'var(--background)', padding: '12px', borderRadius: '10px', marginBottom: '16px', fontSize: '13px' }}>
              <div><strong>الموظف:</strong> {selectedIncidentForEdit.employeeName} ({selectedIncidentForEdit.employeeCode})</div>
              <div><strong>التاريخ:</strong> {selectedIncidentForEdit.date} | <strong>الشيفت المجدول:</strong> {selectedIncidentForEdit.scheduledStartTime} | <strong>الحضور:</strong> {selectedIncidentForEdit.actualPunchInTime}</div>
              <div><strong>الفئة والتكرار:</strong> {selectedIncidentForEdit.tierName} (المرة #{selectedIncidentForEdit.occurrenceNumber || 1}{selectedIncidentForEdit.cycleOccurrenceNumber ? ` — الواقعة رقم ${selectedIncidentForEdit.cycleOccurrenceNumber} بالدورة` : ''})</div>
            </div>

            {(selectedIncidentForEdit.status === 'cancelled' || selectedIncidentForEdit.isCancelled || selectedIncidentForEdit.waived) && (
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ fontSize: '12px' }}>
                  <strong>💡 حالة الجزاء الحالية:</strong> هذا الجزاء <strong>ملغي</strong> بقرار إداري سابق. لتفعيله اختر <strong>تفعيل واحتساب وفق اللائحة</strong> أو <strong>خصم مخصص</strong> أدناه.
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOverrideAction('policy');
                    setOverrideStatus('approved');
                    setOverrideReason('تفعيل الجزاء وتطبيق لائحة التأخيرات بقرار الإدارة');
                  }}
                  style={{
                    background: '#059669',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '5px 12px',
                    fontSize: '11px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  ⚡ ضبط التفعيل اللائحي
                </button>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div className="field">
                <label>نوع الإجراء المحدث</label>
                <select
                  value={overrideAction}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOverrideAction(val);
                    if (val === 'policy') {
                      setOverrideStatus('approved');
                      setOverrideDeductionMinutes(0);
                      if (!overrideReason.trim()) setOverrideReason('تفعيل الجزاء وتطبيق لائحة التأخيرات');
                    } else if (val === 'grace') {
                      setOverrideStatus('cancelled');
                      setOverrideDeductionMinutes(0);
                    } else if (val === 'deduction') {
                      setOverrideStatus('modified');
                      if (!overrideDeductionMinutes) setOverrideDeductionMinutes(30);
                    } else if (val === 'termination') {
                      setOverrideStatus('approved');
                    }
                  }}
                >
                  <option value="policy">⚡ تفعيل واحتساب وفق اللائحة (تطبيق الجزاء اللائحي)</option>
                  <option value="deduction">خصم زمني مخصص (تحديد دقائق الخصم)</option>
                  <option value="grace">سماح (استثناء إداري بدون خصم - إلغاء الجزاء)</option>
                  <option value="termination">فصل / تحقيق إداري</option>
                </select>
              </div>

              {overrideAction === 'deduction' && (
                <div className="field">
                  <label>عدد دقائق الخصم</label>
                  <input
                    type="number"
                    value={overrideDeductionMinutes}
                    onChange={(e) => setOverrideDeductionMinutes(parseInt(e.target.value, 10) || 0)}
                    placeholder="مثال: 30"
                  />
                </div>
              )}

              <div className="field">
                <label>حالة الجزاء</label>
                <select
                  value={overrideStatus}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOverrideStatus(val);
                    if (val === 'approved') {
                      if (overrideAction === 'grace') setOverrideAction('policy');
                    } else if (val === 'cancelled') {
                      setOverrideAction('grace');
                      setOverrideDeductionMinutes(0);
                    } else if (val === 'modified') {
                      if (overrideAction === 'grace' || overrideAction === 'policy') {
                        setOverrideAction('deduction');
                        if (!overrideDeductionMinutes) setOverrideDeductionMinutes(30);
                      }
                    }
                  }}
                >
                  <option value="approved">معتمد عادي (مفعل وفق اللائحة)</option>
                  <option value="modified">معدل / استثناء معتمد</option>
                  <option value="cancelled">إلغاء الجزاء نهائياً (مستثنى)</option>
                </select>
              </div>

              <div className="field">
                <label>سبب التعديل أو الاستثناء (إلزامي للتدقيق) *</label>
                <textarea
                  rows={3}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="اكتب سبب الاستثناء أو التعديل (مثال: عطل بالمواصلات بإذن الإدارة / خطأ في تسجيل وقت البصمة)..."
                  required
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedIncidentForEdit(null);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSaveIncidentOverride}
                  style={{ cursor: 'pointer' }}
                >
                  💾 حفظ وتوثيق التعديل
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Modal: Incident Audit Trail & Attribution Detail */}
      {selectedIncidentAudit && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedIncidentAudit(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1050,
            padding: '16px',
            backdropFilter: 'blur(3px)'
          }}
        >
          <div
            className="modal-content"
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              maxWidth: '620px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
              fontFamily: 'Cairo, sans-serif',
              direction: 'rtl',
              textAlign: 'right',
              border: '1px solid #e2e8f0',
              maxHeight: '90vh',
              overflowY: 'auto'
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: '14px', marginBottom: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>📜</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                    سجل وتفاصيل القرار التأديبي (Audit Trail)
                  </h3>
                  <span style={{ fontSize: '12px', color: '#64748b' }}>
                    توثيق كامل لمصدر القرار وهوية منفذه والتوقيت الدقيق
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedIncidentAudit(null)}
                style={{
                  background: '#f1f5f9',
                  border: 'none',
                  borderRadius: '50%',
                  width: '32px',
                  height: '32px',
                  cursor: 'pointer',
                  fontSize: '14px',
                  color: '#475569',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                ✕
              </button>
            </div>

            {/* Employee & Date Banner */}
            <div style={{ background: '#f8fafc', padding: '14px 16px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <div style={{ fontSize: '15px', fontWeight: 800, color: '#1e293b' }}>
                  {selectedIncidentAudit.employeeName}
                </div>
                <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                  كود: <span style={{ fontWeight: 700, color: '#0f172a' }}>{selectedIncidentAudit.employeeCode}</span> · الفرع: <span style={{ fontWeight: 700, color: '#0f172a' }}>{selectedIncidentAudit.branchName}</span>
                </div>
              </div>
              <div style={{ background: '#ffffff', padding: '6px 14px', borderRadius: '8px', border: '1px solid #cbd5e1', textAlign: 'center' }}>
                <div style={{ fontSize: '11px', color: '#64748b' }}>تاريخ الواقعة</div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>{selectedIncidentAudit.date}</div>
              </div>
            </div>

            {/* Decision Attribution Card */}
            {(() => {
              const { isSysGrace, isPerm, isAdminWaived, isAdminModifiedOrReactivated, modifierName } = classifyLateIncidentDisplay(selectedIncidentAudit);

              if (isAdminWaived) {
                const modifier = selectedIncidentAudit.modifiedBy || selectedIncidentAudit.cancelledBy;
                const adminName = modifierName;
                const adminRole = typeof modifier === 'object' ? modifier?.role || 'مسؤول إداري' : 'الإدارة العليا';
                const actionTime = selectedIncidentAudit.modifiedAt || selectedIncidentAudit.cancelledAt || selectedIncidentAudit.waivedAt;

                return (
                  <div style={{ background: 'rgba(99, 102, 241, 0.05)', border: '1.5px solid #818cf8', borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span style={{ fontSize: '18px' }}>👔</span>
                      <span style={{ fontSize: '14px', fontWeight: 800, color: '#3730a3' }}>
                        قرار إداري يدوي (بشري) — إلغاء / استثناء الجزاء
                      </span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', fontSize: '12.5px', marginBottom: '10px' }}>
                      <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e0e7ff' }}>
                        <span style={{ color: '#6366f1', fontWeight: 600 }}>المسؤول الذي قام بالإجراء:</span>
                        <div style={{ fontWeight: 800, color: '#1e1b4b', marginTop: '2px' }}>{adminName}</div>
                      </div>
                      <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e0e7ff' }}>
                        <span style={{ color: '#6366f1', fontWeight: 600 }}>الصفة / الصلاحية:</span>
                        <div style={{ fontWeight: 700, color: '#1e1b4b', marginTop: '2px' }}>{adminRole}</div>
                      </div>
                      <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e0e7ff', gridColumn: '1 / -1' }}>
                        <span style={{ color: '#6366f1', fontWeight: 600 }}>توقيت العملية الدقيق:</span>
                        <div style={{ fontWeight: 700, color: '#1e1b4b', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                          {actionTime ? new Date(actionTime).toLocaleString('ar-EG', { dateStyle: 'full', timeStyle: 'medium' }) : 'مسجل مسبقاً في المنظومة'}
                        </div>
                      </div>
                    </div>
                    <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e0e7ff' }}>
                      <span style={{ color: '#4338ca', fontWeight: 700, fontSize: '12px' }}>سبب الإلغاء / الاستثناء المدخل:</span>
                      <div style={{ color: '#0f172a', fontWeight: 600, fontSize: '13px', marginTop: '4px', lineHeight: 1.6 }}>
                        {selectedIncidentAudit.cancellationReason || selectedIncidentAudit.overrideReason || 'استثناء يدوي معتمد بقرار الإدارة العليا'}
                      </div>
                    </div>
                  </div>
                );
              }

              if (isPerm) {
                return (
                  <div style={{ background: 'rgba(16, 185, 129, 0.05)', border: '1.5px solid #34d399', borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span style={{ fontSize: '18px' }}>🎫</span>
                      <span style={{ fontSize: '14px', fontWeight: 800, color: '#065f46' }}>
                        سماح تلقائي من النظام (لوجود إذن رسمي معتمد)
                      </span>
                    </div>
                    <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #d1fae5', fontSize: '13px', color: '#047857', lineHeight: 1.6 }}>
                      تم إلغاء الجزاء والخصم المالي تلقائياً بواسطة المنظومة لاقتران هذا اليوم بإذن تأخير / خروج رسمي معتمد من الإدارة.
                      {selectedIncidentAudit.permissionRequestId && (
                        <div style={{ marginTop: '4px', fontWeight: 700 }}>
                          رقم طلب الإذن: {selectedIncidentAudit.permissionRequestId}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              if (isSysGrace || selectedIncidentAudit.actionType === 'grace') {
                return (
                  <div style={{ background: 'rgba(14, 165, 233, 0.05)', border: '1.5px solid #38bdf8', borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span style={{ fontSize: '18px' }}>🤖</span>
                      <span style={{ fontSize: '14px', fontWeight: 800, color: '#0369a1' }}>
                        سماح تلقائي من النظام (وفق نصوص اللائحة)
                      </span>
                    </div>
                    <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e0f2fe', fontSize: '13px', color: '#0284c7', lineHeight: 1.6 }}>
                      <div style={{ fontWeight: 700, color: '#0369a1', marginBottom: '4px' }}>
                        المنفذ: محرك لائحة الجزاءات الذكي (نظام الموارد البشرية)
                      </div>
                      تنص نصوص لائحة العمل على إعفاء الموظف في <strong>المرة #{selectedIncidentAudit.occurrenceNumber || 1}</strong> من فئة <strong>{selectedIncidentAudit.tierName || selectedIncidentAudit.tierKey}</strong> دون تطبيق أي خصم مالي. لم يقم أي إداري بإلغائها يدوياً.
                    </div>
                  </div>
                );
              }

              const modifier = selectedIncidentAudit.modifiedBy;
              const adminRole = typeof modifier === 'object' ? modifier?.role || 'مسؤول إداري' : 'الإدارة العليا';
              const actionTime = selectedIncidentAudit.reactivatedAt || selectedIncidentAudit.modifiedAt;

              return (
                <div style={{ background: isAdminModifiedOrReactivated ? 'rgba(16, 185, 129, 0.05)' : 'rgba(234, 88, 12, 0.05)', border: `1.5px solid ${isAdminModifiedOrReactivated ? '#34d399' : '#fb923c'}`, borderRadius: '12px', padding: '16px', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '18px' }}>{isAdminModifiedOrReactivated ? '⚡' : '⚖️'}</span>
                    <span style={{ fontSize: '14px', fontWeight: 800, color: isAdminModifiedOrReactivated ? '#065f46' : '#9a3412' }}>
                      {isAdminModifiedOrReactivated
                        ? (selectedIncidentAudit.status === 'modified' ? 'جزاء معدل ومطبق بقرار الإدارة العليا' : 'جزاء مفعل ومطبق بقرار الإدارة العليا')
                        : 'جزاء لائحي مطبق — خصم مالي معتمد'}
                    </span>
                  </div>
                  <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${isAdminModifiedOrReactivated ? '#d1fae5' : '#ffedd5'}`, fontSize: '13px', color: isAdminModifiedOrReactivated ? '#047857' : '#c2410c' }}>
                    الإجراء: <strong>{selectedIncidentAudit.actionLabel}</strong> · قيمة الخصم: <strong>{fmt(selectedIncidentAudit.penaltyAmount)} ج.م</strong> ({selectedIncidentAudit.deductionMinutes} دقيقة)
                  </div>
                  {isAdminModifiedOrReactivated && (
                    <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', fontSize: '12px' }}>
                      <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #d1fae5' }}>
                        <span style={{ color: '#059669', fontWeight: 600 }}>المسؤول المنفذ:</span>
                        <div style={{ fontWeight: 800, color: '#064e3b', marginTop: '2px' }}>{modifierName} ({adminRole})</div>
                      </div>
                      <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #d1fae5' }}>
                        <span style={{ color: '#059669', fontWeight: 600 }}>توقيت التفعيل / التعديل:</span>
                        <div style={{ fontWeight: 700, color: '#064e3b', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                          {actionTime ? new Date(actionTime).toLocaleString('ar-EG', { dateStyle: 'full', timeStyle: 'medium' }) : 'مسجل في المنظومة'}
                        </div>
                      </div>
                      {selectedIncidentAudit.overrideReason && (
                        <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #d1fae5', gridColumn: '1 / -1' }}>
                          <span style={{ color: '#059669', fontWeight: 700 }}>سبب التفعيل / التعديل:</span>
                          <div style={{ color: '#0f172a', fontWeight: 600, marginTop: '2px' }}>{selectedIncidentAudit.overrideReason}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Shift Details Metrics */}
            <div style={{ background: '#f8fafc', padding: '14px 16px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#475569', marginBottom: '10px' }}>
                ⏱️ تفاصيل البصمة والوردية المسجلة:
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', textAlign: 'center' }}>
                <div style={{ background: '#ffffff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>موعد الشيفت</div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>{selectedIncidentAudit.scheduledStartTime || '—'}</div>
                </div>
                <div style={{ background: '#ffffff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>الحضور الفعلي</div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>{selectedIncidentAudit.actualPunchInTime || '—'}</div>
                </div>
                <div style={{ background: '#ffffff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>دقائق التأخير</div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#dc2626' }}>{selectedIncidentAudit.lateMinutes || 0} دقيقة</div>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              {(selectedIncidentAudit.status === 'cancelled' || selectedIncidentAudit.isCancelled || selectedIncidentAudit.waived) && canModifyOrExempt && (
                <button
                  type="button"
                  onClick={() => {
                    const inc = selectedIncidentAudit;
                    setSelectedIncidentAudit(null);
                    handleDirectActivatePenalty(inc);
                  }}
                  style={{
                    background: '#ecfdf5',
                    color: '#059669',
                    border: '1px solid #a7f3d0',
                    padding: '8px 16px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  ⚡ تفعيل الخصم الآن
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setSelectedIncidentAudit(null)}
                style={{ padding: '8px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: 700 }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
