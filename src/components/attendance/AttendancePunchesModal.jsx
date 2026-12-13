import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { getEffectiveShiftHours, getShiftHoursMetrics, reconcileEmployeeScheduleOrPunchChange } from '../../utils/latePenaltyEngine';
import { calcRawDurationMinutes, checkShiftConflicts } from '../../utils/workHoursEngine';
import { getCycleDateRange, getActivePayrollMonth, buildCycleAttendanceTimeline, isPayrollMonthFrozen } from '../../utils/periodEngine';
import { getEmployeeDaySchedule, findEmployeeRoster } from '../../utils/rosterEngine';
import { getRealTodayStr } from '../../utils/timeEngine';
import {
  getEmployeeManualPunchesCount,
  getPunchMethodDetails,
  getShiftStartEpoch,
  getEmployeeCurrentApprovedLeave,
  toCleanDateOnly,
  calculateInclusiveLeaveDays
} from '../../utils/formatters';
import { useUI } from '../../context/UIContext';
import { isBranchMatch } from '../../utils/branchMatcher';
import { apiFetchEmployeeShifts } from '../../utils/apiClient';
import {
  buildEmployeeAttendancePartition,
  resolveEmployeePeriodPunches,
  buildScopedPartitionedState,
  buildShiftRowViewModel,
  computeSameDayAndCrossBranchMeta,
  createCycleLruCache,
  getAuthoritativeRateFast,
  resolveBranchNameFast
} from '../../utils/attendanceIndexEngine';
import {
  dispatchAtomicShiftMutation,
  stampShiftDecision,
  createClientMutationId
} from '../../utils/shiftDecisionDispatcher';
import DayDetailsModal from './DayDetailsModal';
import AttendanceTimelineRow from './AttendanceTimelineRow';

export default function AttendancePunchesModal(props) {
  if (!props.employee) return null;
  const modalMarkup = <AttendancePunchesModalContent {...props} />;
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalMarkup, document.body);
  }
  return modalMarkup;
}

function AttendancePunchesModalContent({
  employee,
  state,
  setState,
  saveState: _saveState,
  showToast,
  executeWithOwnerGuard,
  filterFn: _filterFn = null,
  monthPicker = null,
  setMonthPicker = null,
  filterMode = 'month',
  setFilterMode = null,
  customFrom = '',
  setCustomFrom: _setCustomFrom = null,
  customTo = '',
  setCustomTo: _setCustomTo = null,
  stopShift,
  onClose
}) {
  const { showConfirm } = useUI();

  // ── إغلاق النافذة بزر Escape ──
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // ⚡ تسريع فوري: ترطيب متدرج للنافذة لمنع تجميد الواجهة عند النقر
  const [isHydrated, setIsHydrated] = useState(false);
  useEffect(() => {
    const animId = requestAnimationFrame(() => {
      setIsHydrated(true);
    });
    return () => cancelAnimationFrame(animId);
  }, []);
  const [isStoppingShift, setIsStoppingShift] = useState(false);
  const [selectedDayDetails, setSelectedDayDetails] = useState(null);
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('all');

  const [editingPunch, setEditingPunch] = useState(null);
  const [isAddingNewPunch, setIsAddingNewPunch] = useState(false);
  const [editDate, setEditDate] = useState('');
  const [editTimeIn, setEditTimeIn] = useState('');
  const [editTimeOut, setEditTimeOut] = useState('');
  const [editBreakHours, setEditBreakHours] = useState('0');
  const [editBranchId, setEditBranchId] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editApproveOvertime, setEditApproveOvertime] = useState(true);
  const [editDecouplePriorDayRequests, setEditDecouplePriorDayRequests] = useState(true);

  // ⚡ حالة المزامنة الحيّة + تخزين الشهور التاريخية المجلبة عند الطلب + تقليم العرض التدريجي
  const [extraHistoricalShifts, setExtraHistoricalShifts] = useState([]);
  const [isLoadingHistorical, setIsLoadingHistorical] = useState(false);
  const [syncStatusBadge, setSyncStatusBadge] = useState({ status: 'idle', message: '' });
  const [visibleRowsLimit, setVisibleRowsLimit] = useState(80);
  const fetchedMonthsRef = useRef(new Set());
  const cycleLruRef = useRef(null);
  if (!cycleLruRef.current) {
    cycleLruRef.current = createCycleLruCache(8);
  }

  // 🛡️ معالج زر Escape المخصص والآمن لنافذة سجل البصمات (يمنع أي تداخل أو ضغط بالخطأ على أزرار الحذف)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (selectedDayDetails) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedDayDetails(null);
          return;
        }
        if (editingPunch || isAddingNewPunch) {
          e.preventDefault();
          e.stopPropagation();
          setEditingPunch(null);
          setIsAddingNewPunch(false);
          return;
        }
        if (typeof onClose === 'function') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [selectedDayDetails, editingPunch, isAddingNewPunch, onClose]);

  // Default active cycle from orgSettings or fallback to current month
  const autoActiveCycle = useMemo(() => {
    return getActivePayrollMonth(state?.orgSettings);
  }, [state?.orgSettings]);

  // Local month state synced with parent props or local storage
  const [modalMonth, setModalMonth] = useState(() => {
    return monthPicker || autoActiveCycle || new Date().toISOString().slice(0, 7);
  });

  const [modalFilterMode, setModalFilterMode] = useState(() => {
    return filterMode || 'month';
  });

  useEffect(() => {
    if (monthPicker && monthPicker !== modalMonth) {
      setModalMonth(monthPicker);
    }
  }, [monthPicker]);

  useEffect(() => {
    if (filterMode && filterMode !== modalFilterMode) {
      setModalFilterMode(filterMode);
    }
  }, [filterMode]);

  const [isPendingModalPeriod, startModalPeriodTransition] = React.useTransition();
  const parentSyncTimerRef = useRef(null);

  const scheduleParentPeriodSync = useCallback((nextMonth, nextMode) => {
    if (parentSyncTimerRef.current) clearTimeout(parentSyncTimerRef.current);
    parentSyncTimerRef.current = setTimeout(() => {
      if (nextMonth && typeof setMonthPicker === 'function') {
        setMonthPicker(nextMonth);
      }
      if (nextMode && typeof setFilterMode === 'function') {
        setFilterMode(nextMode);
      }
    }, 180);
  }, [setMonthPicker, setFilterMode]);

  useEffect(() => {
    return () => {
      if (parentSyncTimerRef.current) clearTimeout(parentSyncTimerRef.current);
    };
  }, []);

  const handleModalMonthChange = useCallback((newMonth) => {
    if (!newMonth) return;
    setVisibleRowsLimit(80);
    startModalPeriodTransition(() => {
      setModalMonth(newMonth);
      setModalFilterMode('month');
    });
    // تأجيل تحديث الجدول الأب (100+ موظف) 180ms لمنع تجميد نافذة البصمات أثناء التنقل السريع
    scheduleParentPeriodSync(newMonth, 'month');
  }, [scheduleParentPeriodSync]);

  const handleModalPrevMonth = useCallback(() => {
    const [y, m] = (modalMonth || autoActiveCycle).split('-').map(Number);
    let prevY = y;
    let prevM = m - 1;
    if (prevM < 1) { prevM = 12; prevY = y - 1; }
    handleModalMonthChange(`${prevY}-${String(prevM).padStart(2, '0')}`);
  }, [modalMonth, autoActiveCycle, handleModalMonthChange]);

  const handleModalNextMonth = useCallback(() => {
    const [y, m] = (modalMonth || autoActiveCycle).split('-').map(Number);
    let nextY = y;
    let nextM = m + 1;
    if (nextM > 12) { nextM = 1; nextY = y + 1; }
    handleModalMonthChange(`${nextY}-${String(nextM).padStart(2, '0')}`);
  }, [modalMonth, autoActiveCycle, handleModalMonthChange]);

  const handleModalCurrentCycle = useCallback(() => {
    handleModalMonthChange(autoActiveCycle);
  }, [autoActiveCycle, handleModalMonthChange]);

  const handleModalToggleAll = useCallback(() => {
    const nextMode = modalFilterMode === 'all' ? 'month' : 'all';
    setVisibleRowsLimit(80);
    startModalPeriodTransition(() => {
      setModalFilterMode(nextMode);
    });
    scheduleParentPeriodSync(null, nextMode);
  }, [modalFilterMode, scheduleParentPeriodSync]);

  const modalCycleRange = useMemo(() => {
    return getCycleDateRange(modalMonth, state?.orgSettings);
  }, [modalMonth, state?.orgSettings]);

  // الضمان الصارم لوجود الموظف محمي عبر المكون الأب AttendancePunchesModal مع الحفاظ الكامل على ترتيب الـ Hooks

  const activePeriodFilter = useCallback((d) => {
    if (!d) return false;
    if (modalFilterMode === 'all') return true;
    if (modalFilterMode === 'custom' && customFrom && customTo) {
      const dateStr = String(d).slice(0, 10);
      return dateStr >= customFrom && dateStr <= customTo;
    }
    const dateStr = String(d).slice(0, 10);
    return Boolean(
      modalCycleRange?.startDate &&
      modalCycleRange?.endDate &&
      dateStr >= modalCycleRange.startDate &&
      dateStr <= modalCycleRange.endDate
    );
  }, [modalFilterMode, customFrom, customTo, modalCycleRange]);

  const isCustom = (modalFilterMode === 'custom' || modalFilterMode === 'range') && customFrom && customTo;
  const periodLabel = modalFilterMode === 'all'
    ? 'كافة السجلات المسجلة (بدون تقييد)'
    : (isCustom ? `الفترة المخصصة: من ${customFrom} إلى ${customTo}` : (modalCycleRange?.label || `دورة شهر (${modalMonth})`));

  // ⚡ فهرسة البيانات على مستوى الموظف مرة واحدة (O(1) Cycle & Request Lookup)
  const empPartition = useMemo(() => {
    return buildEmployeeAttendancePartition(employee, state, extraHistoricalShifts);
  }, [
    employee,
    state?.shifts,
    state?.requests,
    state?.leaveRequests,
    state?.leaveHistory,
    state?.permissions,
    state?.permissionRequests,
    state?.employeePermissions,
    state?.shiftSwaps,
    state?.secondments,
    state?.lateIncidents,
    state?.branches,
    state?.orgSettings,
    extraHistoricalShifts
  ]);

  const stateWithPartition = useMemo(() => {
    return buildScopedPartitionedState(empPartition, modalMonth) || state;
  }, [empPartition, modalMonth, state]);

  const isCurrentModalCycleFrozen = useMemo(() => {
    return modalFilterMode === 'month' && isPayrollMonthFrozen(modalMonth, state?.orgSettings);
  }, [modalMonth, modalFilterMode, state?.orgSettings]);

  // إبطال كاش الدورات عند تغير مخزن الموظف نفسه
  useEffect(() => {
    cycleLruRef.current?.clear();
  }, [empPartition]);

  // فحص بصمة الحضور النشطة الحالية للموظف (Live Active Shift)
  const todayStrNow = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
  const approvedLeaveToday = useMemo(
    () => getEmployeeCurrentApprovedLeave(employee, todayStrNow, stateWithPartition),
    [employee, todayStrNow, stateWithPartition]
  );
  const hasActualPunchToday = useMemo(() => {
    const todayBucket = empPartition?.shiftsByDate?.get(todayStrNow) || [];
    return todayBucket.some((s) => Boolean(s.timeIn && s.timeIn !== '—') && s.status !== 'cancelled' && !s.isCancelled);
  }, [empPartition, todayStrNow]);
  const isSuppressedByLeave = Boolean(approvedLeaveToday && !hasActualPunchToday);

  const rawActiveShift =
    state.activeShifts?.[employee.id] ||
    state.activeShifts?.[String(employee.id)] ||
    (employee.code && state.activeShifts?.[employee.code]) ||
    (employee.code && state.activeShifts?.[String(employee.code)]) ||
    Object.values(state.activeShifts || {}).find(s =>
      s && (
        String(s.employeeId) === String(employee.id) ||
        (employee.code && (String(s.employeeId) === String(employee.code) || String(s.employeeCode) === String(employee.code)))
      )
    );

  const activeShift = isSuppressedByLeave ? null : rawActiveShift;
  const actEpoch = activeShift ? getShiftStartEpoch(activeShift) : 0;
  const isOvernightActive = Boolean(
    activeShift &&
    activeShift.date &&
    activeShift.date < todayStrNow &&
    actEpoch > 0 &&
    (Date.now() - actEpoch) < 30 * 3600 * 1000
  );
  const hasActiveShift = Boolean(!isSuppressedByLeave && activeShift && (activePeriodFilter(activeShift.date) || isOvernightActive));
  const activeElapsedHours = hasActiveShift && actEpoch > 0
    ? Math.max(0, Math.round(((Date.now() - actEpoch) / 3600000) * 10) / 10)
    : 0;

  const livePunch = useMemo(() => (hasActiveShift ? {
    id: activeShift.id || activeShift.shiftId || `active_${employee.id}_${activeShift.date}`,
    employeeId: employee.id,
    employeeCode: employee.code || '',
    employeeName: employee.name || '',
    branchId: activeShift.branchId || employee.branchId || '',
    date: activeShift.date,
    timeIn: activeShift.timeIn,
    timeOut: 'قيد العمل الآن',
    isLiveActive: true,
    isOvernight: isOvernightActive,
    hours: activeElapsedHours,
    netHours: activeElapsedHours,
    workHours: activeElapsedHours,
    breakHours: activeShift.breakHours || 0,
    note: isOvernightActive
      ? '🟢 وردية ليلية نشطة مستمرة حالياً (عابرة لمنتصف الليل)'
      : '🟢 وردية نشطة مستمرة حالياً (حضور حي)',
    statusLabel: isOvernightActive ? 'حضور حي 🌙 (عابر لمنتصف الليل)' : 'حضور حي',
    source: activeShift.source || 'kiosk'
  } : null), [hasActiveShift, activeShift, employee.id, employee.code, employee.name, employee.branchId, isOvernightActive, activeElapsedHours]);

  // جلب البصمات الأقدم عند الطلب من إسقاط public.shift_entries في PostgreSQL
  useEffect(() => {
    if (!employee?.id) return;
    const fetchKey = modalFilterMode === 'all' ? 'ALL' : `M:${modalMonth}`;
    if (fetchedMonthsRef.current.has(fetchKey)) return;
    const localCount = modalFilterMode === 'all'
      ? (empPartition?.empShiftsAll?.length || 0)
      : (empPartition?.shiftsByCycle?.get(modalMonth)?.length || 0);
    // نجلب من الخادم عند وضع "الكل" أو عندما تكون الدورة المحلية فارغة أو في شهر سابق
    if (modalFilterMode === 'all' || localCount === 0) {
      fetchedMonthsRef.current.add(fetchKey);
      let cancelled = false;
      setIsLoadingHistorical(true);
      apiFetchEmployeeShifts(employee.id, {
        employeeCode: employee.code || '',
        month: modalFilterMode === 'month' ? modalMonth : undefined,
        limit: modalFilterMode === 'all' ? 1500 : 200
      }).then((res) => {
        if (cancelled || !res?.success || !Array.isArray(res.shifts) || res.shifts.length === 0) return;
        setExtraHistoricalShifts((prev) => {
          const map = new Map(prev.filter((s) => s && s.id).map((s) => [String(s.id), s]));
          let added = false;
          for (const s of res.shifts) {
            if (s && s.id && !map.has(String(s.id))) {
              map.set(String(s.id), s);
              added = true;
            }
          }
          return added ? Array.from(map.values()) : prev;
        });
      }).catch(() => {}).finally(() => {
        if (!cancelled) setIsLoadingHistorical(false);
      });
      return () => { cancelled = true; };
    }
  }, [employee?.id, employee?.code, modalMonth, modalFilterMode, empPartition]);

  // استخلاص بصمات الفترة O(K) مع إزالة التكرار الخطية O(K) بدلاً من O(K²)
  const { enrichedMonthPunches, monthPunches } = useMemo(() => {
    return resolveEmployeePeriodPunches(empPartition, {
      modalMonth,
      modalFilterMode,
      customFrom,
      customTo,
      activePeriodFilter,
      activeShift,
      livePunch,
      todayStrNow,
      isSuppressedByLeave,
      activeElapsedHours
    });
  }, [empPartition, modalMonth, modalFilterMode, customFrom, customTo, activePeriodFilter, activeShift, livePunch, todayStrNow, isSuppressedByLeave, activeElapsedHours]);

  // ── بناء الخط الزمني الموحد لسجل البصمات مع كاش LRU للتنقل الفوري بين الشهور ──
  const [timelineFilter, setTimelineFilter] = useState('all'); // 'all' | 'shifts' | 'leaves' | 'off_days' | 'past_absences' | 'future_scheduled'
  const [timelineSortOrder, setTimelineSortOrder] = useState('asc'); // 'asc' | 'desc'

  const attendanceTimeline = useMemo(() => {
    const cacheKey = `${modalMonth}|${modalFilterMode}|${customFrom}|${customTo}|${timelineSortOrder}|${timelineFilter}|${monthPunches.length}`;
    const cached = cycleLruRef.current?.get(cacheKey);
    if (cached) return cached;

    let range = null;
    if (modalFilterMode === 'all') {
      range = null;
    } else if ((modalFilterMode === 'custom' || modalFilterMode === 'range') && customFrom && customTo) {
      range = { startDate: customFrom, endDate: customTo };
    } else if (modalCycleRange) {
      range = modalCycleRange;
    }
    const built = buildCycleAttendanceTimeline(employee, monthPunches, stateWithPartition, {
      cycleRange: range,
      selectedMonth: modalMonth,
      monthPicker: modalMonth,
      filterMode: modalFilterMode,
      customFrom,
      customTo,
      activePeriodFilter,
      sortOrder: timelineSortOrder,
      includeFutureScheduled: timelineFilter === 'future_scheduled',
      includePastAbsences: timelineFilter === 'past_absences'
    });
    cycleLruRef.current?.set(cacheKey, built);
    return built;
  }, [
    employee,
    monthPunches,
    stateWithPartition,
    modalFilterMode,
    customFrom,
    customTo,
    modalCycleRange,
    activePeriodFilter,
    modalMonth,
    timelineSortOrder,
    timelineFilter
  ]);

  // التجهيز المسبق في الخلفية للشهرين المجاورين (±1) أثناء وقت الخمول لتسريع الضغط على السابق/التالي
  useEffect(() => {
    if (!isHydrated || modalFilterMode !== 'month' || !modalMonth || !empPartition || !stateWithPartition) return;
    const shiftMonth = (mStr, delta) => {
      const [y, m] = mStr.split('-').map(Number);
      if (!y || !m) return null;
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    };
    const neighbors = [shiftMonth(modalMonth, -1), shiftMonth(modalMonth, 1)].filter(Boolean);
    const runPrefetch = () => {
      for (const nMonth of neighbors) {
        const nRange = getCycleDateRange(nMonth, state?.orgSettings);
        const nPunches = (empPartition.shiftsByCycle.get(nMonth) || []).filter(
          (s) => nRange?.startDate && nRange?.endDate && s.date >= nRange.startDate && s.date <= nRange.endDate
        );
        const cacheKey = `${nMonth}|month|||${timelineSortOrder}|${timelineFilter}|${nPunches.length}`;
        if (!cycleLruRef.current?.get(cacheKey)) {
          const built = buildCycleAttendanceTimeline(employee, nPunches, stateWithPartition, {
            cycleRange: nRange,
            selectedMonth: nMonth,
            monthPicker: nMonth,
            filterMode: 'month',
            sortOrder: timelineSortOrder,
            includeFutureScheduled: timelineFilter === 'future_scheduled',
            includePastAbsences: timelineFilter === 'past_absences'
          });
          cycleLruRef.current?.set(cacheKey, built);
        }
      }
    };
    const idleId = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(runPrefetch, { timeout: 600 })
      : setTimeout(runPrefetch, 120);
    return () => {
      if (typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        try { window.cancelIdleCallback(idleId); } catch {}
      } else {
        clearTimeout(idleId);
      }
    };
  }, [isHydrated, modalMonth, modalFilterMode, empPartition, stateWithPartition, employee, state?.orgSettings, timelineSortOrder, timelineFilter]);

  const timelineCounts = useMemo(() => {
    if (attendanceTimeline?.counts) {
      return attendanceTimeline.counts;
    }
    let shifts = 0;
    let leaves = 0;
    let offDays = 0;
    let restDayWorkShifts = 0;
    let pastAbsences = 0;
    (attendanceTimeline || []).forEach((item) => {
      if (item.recordType === 'shift') {
        shifts++;
        if (item.isScheduledOffDay || item.isWorkOnOffDay) restDayWorkShifts++;
      }
      else if (item.recordType === 'leave') leaves++;
      else if (item.recordType === 'off_day') offDays++;
      else if (item.recordType === 'past_absence' || item.recordType === 'missing_shift') pastAbsences++;
    });
    return {
      all: attendanceTimeline.length,
      shifts,
      restDayWorkShifts,
      leaves,
      offDays: offDays + restDayWorkShifts,
      unworkedOffDays: offDays,
      pastAbsences,
      futureDays: attendanceTimeline?.futureScheduledDays?.length || 0,
      cycleTotalDays: 30,
      cycleElapsedDays: 0,
      cycleRemainingDays: 0,
      progressPercent: 0
    };
  }, [attendanceTimeline]);

  const displayedTimeline = useMemo(() => {
    if (timelineFilter === 'shifts') {
      return attendanceTimeline.filter((item) => item.recordType === 'shift');
    }
    if (timelineFilter === 'rest_work') {
      return attendanceTimeline.filter((item) => item.recordType === 'shift' && (item.isScheduledOffDay || item.isWorkOnOffDay));
    }
    if (timelineFilter === 'leaves') {
      return attendanceTimeline.filter((item) => item.recordType === 'leave');
    }
    if (timelineFilter === 'off_days') {
      return attendanceTimeline.filter((item) => item.recordType === 'off_day' || item.isScheduledOffDay || item.isWorkOnOffDay);
    }
    if (timelineFilter === 'past_absences') {
      return attendanceTimeline.filter((item) => item.recordType === 'past_absence' || item.recordType === 'missing_shift');
    }
    if (timelineFilter === 'future_scheduled') {
      return attendanceTimeline.filter((item) => item.recordType === 'future_scheduled' || item.isFuture);
    }
    return attendanceTimeline;
  }, [attendanceTimeline, timelineFilter]);

  // استخراج الورديات الحية وغير المكتملة
  const unclosedLiveShift = useMemo(() => enrichedMonthPunches.find((p) => p.isLiveActive), [enrichedMonthPunches]);
  const unclosedPastShift = useMemo(() => enrichedMonthPunches.find((p) => p.isStaleUnclosed), [enrichedMonthPunches]);
  const showLiveBanner = Boolean(livePunch || unclosedLiveShift);
  const showLeaveBanner = Boolean(approvedLeaveToday && !showLiveBanner);
  const showPastUnclosedBanner = Boolean(unclosedPastShift && !showLiveBanner);

  // Group or process punches into rows
  const shiftsCount = monthPunches.length;

  // إنهاء الوردية الحية من البنر الرئيسي أو صف محدد في الجدول عبر المسار الذري السريع (< 2KB)
  const handleStopShiftForRow = useCallback(async (targetPunch) => {
    if (isStoppingShift) return;
    setIsStoppingShift(true);
    try {
      const p = targetPunch || unclosedLiveShift || unclosedPastShift || livePunch;
      if (!p) {
        showToast?.('⚠️ لم يتم العثور على وردية مفتوحة لإنهائها');
        setIsStoppingShift(false);
        return;
      }
      const todayStr = getRealTodayStr ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
      const isPastDate = Boolean(p.date && p.date < todayStr && !p.isLiveActive);
      const empActualId = String(employee.id || '');
      const empCode = employee.code ? String(employee.code) : '';

      // 1. إذا كانت الوردية نشطة في activeShifts، نحاول أولاً عبر stopShift الأساسي
      if (!isPastDate && typeof stopShift === 'function' && state.activeShifts && (state.activeShifts[employee.id] || state.activeShifts[empActualId] || (empCode && state.activeShifts[empCode]))) {
        try {
          const res = await stopShift(employee.id);
          if (res && res.success) {
            showToast?.('⏹ تم إنهاء وردية الموظف بنجاح وتسجيل وقت الانصراف');
            setIsStoppingShift(false);
            return;
          }
        } catch (stopErr) {
          console.warn('[AttendancePunchesModal] stopShift engine call failed, continuing to direct closure:', stopErr);
        }
      }

      // 2. معالجة وإنهاء الوردية المفتوحة ذرياً عبر /api/shifts/mutate
      const nowStr = new Date().toTimeString().slice(0, 5);
      const schedH = parseFloat(p?.scheduledHours || employee.workHoursPerDay || employee.workHours || 8);
      let calculatedTimeOut = nowStr;

      if (p && p.timeIn && p.timeIn !== '—') {
        const [inH, inM] = String(p.timeIn || '09:00').split(':').map(Number);
        if (!isNaN(inH)) {
          const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
          const outH = Math.floor(outTotalMins / 60);
          const outM = outTotalMins % 60;
          calculatedTimeOut = `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`;
        } else {
          calculatedTimeOut = '17:00';
        }
      }

      const inTime = p?.timeIn || '09:00';
      const durMins = calcRawDurationMinutes(inTime, calculatedTimeOut, {
        startDate: p?.date,
        endDate: p?.timeOutDate || p?.date,
        isOvernight: p?.isOvernight
      });
      const bHours = parseFloat(p?.breakHours) || 0;
      const calcHours = Math.max(0, Math.round(((durMins / 60) - bHours) * 100) / 100);
      const profileHours = parseFloat(employee.workHoursPerDay || employee.workHours || 8);
      const regHours = Math.min(calcHours, profileHours);

      const targetShiftId = p?.id && !String(p.id).startsWith('active_') ? String(p.id) : `shift_${empActualId}_${Date.now()}`;
      const nowIso = new Date().toISOString();
      const closedShiftPatch = stampShiftDecision({
        ...p,
        id: targetShiftId,
        employeeId: employee.id,
        employeeCode: employee.code || '',
        employeeName: employee.name || '',
        branchId: p.branchId || employee.branchId || '',
        branchName: p.branchName || employee.branchName || '',
        date: p.date || todayStr,
        timeIn: inTime,
        timeOut: calculatedTimeOut,
        hours: regHours,
        netHours: calcHours,
        actualWorkedHours: calcHours,
        regularHours: regHours,
        scheduledHours: schedH,
        breakHours: bHours,
        isLiveActive: false,
        status: 'completed',
        statusLabel: 'حضور مكتمل (إنهاء الإدارة)',
        note: (p.date && p.date < todayStr) ? 'تم إغلاق الوردية السابقة واعتماد ساعاتها من الإدارة' : 'تم إنهاء الوردية واعتماد ساعات العمل من قِبل الإدارة',
        createdAt: p.createdAt || nowIso
      }, p, { nowIso });

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: (status) => {
          setSyncStatusBadge({
            status,
            message: status === 'saving' ? 'جاري إنهاء الوردية...' : status === 'synced' ? 'تم التثبيت سحابياً' : status === 'queued' ? 'محفوظ محلياً (بانتظار الشبكة)' : ''
          });
        },
        mutatePayload: {
          action: 'CLOSE_LIVE_SHIFT',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          shiftId: targetShiftId,
          shiftPatch: closedShiftPatch,
          clearActiveShift: true
        },
        applyOptimisticState: (prev) => {
          const prevShifts = Array.isArray(prev.shifts) ? prev.shifts : [];
          let found = false;
          const nextShifts = prevShifts.map((s) => {
            const isMatch = (targetShiftId && String(s.id) === targetShiftId) || (
              p && (String(s.employeeId) === empActualId || (empCode && (String(s.employeeCode) === empCode || String(s.employeeId) === empCode))) &&
              (s.date === p.date || (!s.timeOut && !s.date)) &&
              (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive)
            );
            if (isMatch) {
              found = true;
              return { ...s, ...closedShiftPatch, id: s.id };
            }
            return s;
          });
          if (!found) {
            nextShifts.unshift(closedShiftPatch);
          }

          const updatedActive = { ...(prev.activeShifts || {}) };
          delete updatedActive[employee.id];
          delete updatedActive[empActualId];
          if (empCode) delete updatedActive[empCode];
          Object.keys(updatedActive).forEach((k) => {
            const v = updatedActive[k];
            if (
              k === empActualId ||
              (empCode && k === empCode) ||
              (v && (
                String(v.employeeId) === empActualId ||
                (empCode && (String(v.employeeId) === empCode || String(v.employeeCode) === empCode)) ||
                (v.id && (v.id === p?.id || v.id === targetShiftId)) ||
                (v.shiftId && (v.shiftId === p?.id || v.shiftId === targetShiftId)) ||
                (v.date === p?.date && (String(v.employeeId) === empActualId || String(v.employeeCode) === empCode))
              ))
            ) {
              delete updatedActive[k];
            }
          });

          const endedEmpIds = Array.from(new Set([
            ...(prev._endedShiftEmpIds || []),
            employee.id,
            empActualId,
            empCode
          ].filter(Boolean)));

          return {
            ...prev,
            shifts: nextShifts,
            activeShifts: updatedActive,
            _endedShiftEmpIds: endedEmpIds
          };
        }
      });

      if (mutRes.ok) {
        showToast?.(mutRes.mode === 'offline_queued'
          ? '📴 تم إنهاء الوردية محلياً وسيتم التثبيت السحابي تلقائياً'
          : '⏹ تم إنهاء وردية الموظف بنجاح وتسجيل وقت الانصراف');
      }
    } catch (err) {
      console.error('Error ending shift from modal:', err);
      showToast?.('❌ حدث خطأ أثناء إنهاء الوردية');
    } finally {
      setIsStoppingShift(false);
    }
  }, [isStoppingShift, unclosedLiveShift, unclosedPastShift, livePunch, employee, stopShift, state.activeShifts, setState, showToast]);

  const handleStopLiveShift = useCallback(() => handleStopShiftForRow(unclosedLiveShift || livePunch || unclosedPastShift), [handleStopShiftForRow, unclosedLiveShift, livePunch, unclosedPastShift]);

  const branches = state?.branches || [];
  const getBranchName = useCallback((bId) => {
    return resolveBranchNameFast(bId, empPartition?.branchesByKey);
  }, [empPartition?.branchesByKey]);

  const getBranchRate = useCallback((branchId, dateStr = null) => {
    return getAuthoritativeRateFast(employee, branchId, stateWithPartition, dateStr);
  }, [employee, stateWithPartition]);

  // حصر كافة فروع الموظف داخل useMemo بدلاً من إعادة البناء في كل Render
  const employeeBranchesList = useMemo(() => {
    const map = new Map();
    const branchesByKey = empPartition?.branchesByKey;
    const findBrFast = (ref) => {
      if (!ref) return null;
      return branchesByKey?.get(String(ref)) || branches.find((b) => isBranchMatch(ref, b)) || null;
    };

    (employee?.branchesDetails || []).forEach((bd) => {
      const bObj = findBrFast(bd.branchId);
      const bId = bObj ? bObj.id : bd.branchId;
      const bName = bObj ? bObj.name : (bd.branchName || `فرع ${bId}`);
      if (bId) map.set(String(bId), { branchId: bId, branchName: bName, ...bd });
    });

    (employee?.branches || []).forEach((bId) => {
      const bObj = findBrFast(bId);
      const resolvedId = bObj ? bObj.id : bId;
      const bName = bObj ? bObj.name : `فرع ${resolvedId}`;
      if (resolvedId && !map.has(String(resolvedId))) {
        map.set(String(resolvedId), { branchId: resolvedId, branchName: bName });
      }
    });

    const baseBranchId = employee?.primaryBranchId || employee?.branchId;
    if (baseBranchId) {
      const bObj = findBrFast(baseBranchId);
      const resolvedId = bObj ? bObj.id : baseBranchId;
      if (resolvedId && !map.has(String(resolvedId))) {
        map.set(String(resolvedId), { branchId: resolvedId, branchName: bObj ? bObj.name : `فرع ${resolvedId}` });
      }
    }

    (monthPunches || []).forEach((p) => {
      if (p.branchId || p.branchName) {
        const bObj = findBrFast(p.branchId) || (p.branchName ? (branchesByKey?.get(`name:${String(p.branchName).trim().toLowerCase()}`) || branches.find((b) => isBranchMatch(p.branchName, b))) : null);
        const resolvedId = bObj ? bObj.id : (p.branchId || p.branchName);
        const bName = bObj ? bObj.name : (p.branchName || `فرع ${resolvedId}`);
        if (resolvedId && !map.has(String(resolvedId))) {
          map.set(String(resolvedId), { branchId: resolvedId, branchName: bName });
        }
      }
    });

    (empPartition?.empSecondments || []).forEach((sec) => {
      if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return;
      if (sec.status !== 'ACTIVE' && sec.status !== 'RECALLED' && sec.status !== 'EXPIRED') return;

      if (modalCycleRange) {
        const sDate = sec.startDate ? String(sec.startDate).slice(0, 10) : '';
        const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : '9999-12-31');
        const overlaps = (!modalCycleRange.startDate || effEnd >= modalCycleRange.startDate) && (!modalCycleRange.endDate || sDate <= modalCycleRange.endDate);
        if (!overlaps) return;
      }

      const targetBId = sec.targetBranchId;
      if (!targetBId) return;
      const bObj = findBrFast(targetBId);
      const resolvedId = bObj ? bObj.id : targetBId;
      const bName = bObj ? bObj.name : (sec.targetBranchName || `فرع ${resolvedId}`);
      const secAllow = parseFloat(sec.secondmentAllowance || sec.allowance) || 0;
      if (resolvedId && !map.has(String(resolvedId))) {
        map.set(String(resolvedId), {
          branchId: resolvedId,
          branchName: bName,
          isSecondment: true,
          secondmentId: sec.id,
          secondmentAllowance: secAllow,
          secStartDate: sec.startDate ? String(sec.startDate).slice(0, 10) : null,
          secEndDate: sec.endDate ? String(sec.endDate).slice(0, 10) : null,
          monthlyHourlyRate: sec.monthlyHourlyRate,
          hourlyRate: sec.hourlyRate
        });
      } else if (resolvedId && map.has(String(resolvedId))) {
        const existing = map.get(String(resolvedId));
        map.set(String(resolvedId), {
          ...existing,
          isSecondment: true,
          secondmentId: sec.id,
          secondmentAllowance: secAllow || existing.secondmentAllowance || 0,
          monthlyHourlyRate: sec.monthlyHourlyRate || existing.monthlyHourlyRate,
          hourlyRate: sec.hourlyRate || existing.hourlyRate
        });
      }
    });

    return Array.from(map.values());
  }, [employee, branches, empPartition, monthPunches, modalCycleRange]);

  const isMultiBranch = Boolean(
    employeeBranchesList.length > 1 ||
    (employee.branchesDetails && employee.branchesDetails.length > 1) ||
    employee.isFloatingStaff ||
    (employee.branches && employee.branches.length > 1)
  );

  const employeeBranchName = useMemo(() => {
    return isMultiBranch
      ? employeeBranchesList.map((bd) => bd.branchName || getBranchName(bd.branchId)).filter(Boolean).join(' + ')
      : (getBranchName(employee.branchId || employee.branchesDetails?.[0]?.branchId) || employee.branchName || employee.branch || 'الفرع الرئيسي');
  }, [isMultiBranch, employeeBranchesList, getBranchName, employee]);

  // احتساب الإجازات مدفوعة الأجر وملخصات الشهر في تمريرة واحدة (Single-Pass useMemo)
  const timelinePaidLeaves = useMemo(() => {
    return (displayedTimeline || []).filter(
      (p) => p && p.recordType === 'leave' && !p.isUnpaid && (parseFloat(p.hours || p.regularHours || p.payableHours) > 0)
    );
  }, [displayedTimeline]);

  const totalsVM = useMemo(() => {
    let breakSum = 0;
    let regularSum = 0;
    let approvedOtSum = 0;
    let pendingOtSum = 0;
    let shiftsEarnedSum = 0;

    for (let i = 0; i < monthPunches.length; i++) {
      const p = monthPunches[i];
      if (!p) continue;
      breakSum += parseFloat(p.breakHours) || 0;
      const m = getShiftHoursMetrics(p, stateWithPartition);
      const netH = getEffectiveShiftHours(p, stateWithPartition) || 0;
      regularSum += netH;
      const otH = m.isOvertimeApproved ? m.overtimeHours : 0;
      approvedOtSum += otH;
      if (m.overtimeStatus === 'pending') {
        pendingOtSum += m.overtimeHours || 0;
      }
      const isRej = p.isRejectedPhoto || p.status === 'rejected_photo' || (typeof p.statusLabel === 'string' && p.statusLabel.includes('رفض الصورة'));
      if (!isRej) {
        const rate = getBranchRate(p.branchId || employee.branchId, p.date);
        shiftsEarnedSum += (netH + otH) * rate;
      }
    }

    let paidLeaveHrsSum = 0;
    let paidLeaveEarnSum = 0;
    for (let i = 0; i < timelinePaidLeaves.length; i++) {
      const p = timelinePaidLeaves[i];
      const pHrs = parseFloat(p.hours || p.regularHours || p.payableHours) || 0;
      paidLeaveHrsSum += pHrs;
      paidLeaveEarnSum += pHrs * getBranchRate(p.branchId || employee.branchId, p.date);
    }

    const effRegular = regularSum + paidLeaveHrsSum;
    const effTotalWork = (effRegular + approvedOtSum).toFixed(2);
    const totalEarnedStr = (shiftsEarnedSum + paidLeaveEarnSum).toFixed(2);
    const mCount = getEmployeeManualPunchesCount(employee.id, stateWithPartition, activePeriodFilter);

    return {
      manualCount: mCount,
      totalBreakHours: breakSum.toFixed(2),
      totalRegularHours: regularSum,
      totalApprovedOtHours: approvedOtSum,
      totalPendingOtHours: pendingOtSum,
      totalPaidLeaveDaysCount: timelinePaidLeaves.length,
      totalPaidLeaveHours: paidLeaveHrsSum,
      totalPaidLeaveEarnings: paidLeaveEarnSum,
      effectiveTotalRegularHours: effRegular,
      effectiveTotalWorkHours: effTotalWork,
      totalEarned: totalEarnedStr
    };
  }, [monthPunches, timelinePaidLeaves, stateWithPartition, employee.id, employee.branchId, activePeriodFilter, getBranchRate]);

  const {
    manualCount,
    totalBreakHours,
    totalRegularHours,
    totalApprovedOtHours,
    totalPendingOtHours,
    totalPaidLeaveDaysCount,
    totalPaidLeaveHours,
    totalPaidLeaveEarnings,
    effectiveTotalRegularHours,
    effectiveTotalWorkHours,
    totalEarned
  } = totalsVM;

  const handleOpenAddPunch = useCallback((initialDate = null, initialBranchId = null, initialTimeIn = null, initialTimeOut = null) => {
    setIsAddingNewPunch(true);
    setEditingPunch({ id: `new_${Date.now()}` });
    const safeDate = (typeof initialDate === 'string' && initialDate.length >= 10)
      ? initialDate.slice(0, 10)
      : (typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10));
    setEditDate(safeDate);

    // استخراج مواعيد الوردية المجدولة بالروستر لهذا اليوم تلقائياً إن وُجدت
    const daySched = getEmployeeDaySchedule(employee.id, safeDate, stateWithPartition, initialBranchId || null);
    const hasSched = daySched && daySched.type !== 'off' && daySched.start && daySched.end;
    const defaultIn = initialTimeIn || (hasSched ? daySched.start : '09:00');
    const defaultOut = initialTimeOut || (hasSched ? daySched.end : '17:00');

    setEditTimeIn(defaultIn);
    setEditTimeOut(defaultOut);
    setEditBreakHours('0');
    const safeBranchId = (typeof initialBranchId === 'string' || typeof initialBranchId === 'number')
      ? String(initialBranchId)
      : (daySched?.branchId || employee.branchId || (employee.branchesDetails && employee.branchesDetails[0]?.branchId) || '');
    setEditBranchId(safeBranchId);
    setEditNotes('');
    setEditApproveOvertime(true);
    setEditDecouplePriorDayRequests(true);
  }, [employee.id, employee.branchId, employee.branchesDetails, stateWithPartition]);

  const handleOpenEdit = useCallback((punch) => {
    if (!punch) return;
    setIsAddingNewPunch(false);
    setEditingPunch(punch);
    const safeDate = punch.date ? String(punch.date).slice(0, 10) : (typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10));
    setEditDate(safeDate);
    const pIn = String(punch.timeIn || '');
    setEditTimeIn(pIn && pIn !== '—' ? pIn.slice(0, 5) : '09:00');
    const pOut = String(punch.timeOut || '');
    const safeTimeOut = (pOut && pOut !== '—' && pOut !== 'قيد العمل الآن' && pOut !== 'قيد العمل') ? pOut.slice(0, 5) : '';
    setEditTimeOut(safeTimeOut);
    setEditBreakHours(String(punch.breakHours || 0));

    // مطابقة فرع البصمة مع قائمة فروع الموظف بدقة
    const currentBId = punch.branchId || employee.branchId || '';
    const matchingDetail = (employee.branchesDetails || []).find(bd => isBranchMatch(currentBId, { id: bd.branchId, branchId: bd.branchId, name: bd.branchName }));
    setEditBranchId(matchingDetail ? matchingDetail.branchId : currentBId);

    // تنظيف الملاحظات من أي نصوص رفض إضافي قديمة حتى لا تتكرر داخل حقل الإدخال
    const rawNotes = String(punch.note || punch.notes || '');
    const cleanedNotes = rawNotes
      .replace(/❌\s*(تم رفض الساعات الإضافية|إضافي مرفوض)[^|]*/g, '')
      .replace(/\|\s*\|/g, '|')
      .trim()
      .replace(/^\|\s*|\s*\|$/g, '');
    setEditNotes(cleanedNotes);

    // عند تعديل البصمة بواسطة الإدارة العليا، يتم تفعيل اعتماد الساعات الإضافية وفك الارتباط تلقائياً
    setEditApproveOvertime(true);
    setEditDecouplePriorDayRequests(true);
  }, [employee.branchId, employee.branchesDetails]);

  const handleSyncStatusUpdate = useCallback((status) => {
    setSyncStatusBadge({
      status,
      message: status === 'saving'
        ? '⏳ جاري التثبيت...'
        : status === 'synced'
          ? '🟢 متزامن سحابياً'
          : status === 'queued'
            ? '📴 محفوظ محلياً — بانتظار الشبكة'
            : status === 'rejected'
              ? '⚠️ تم التراجع عن التعديل'
              : ''
    });
  }, []);

  // ⚡ إعادة احتساب ومطابقة البصمات مع الجدول الشهري عبر المسار الذري المعزول للموظف
  const handleSyncAndRecalculateWithRoster = useCallback(async () => {
    try {
      const empIdStr = String(employee.id || '');
      const empCodeStr = employee.code ? String(employee.code) : '';
      const isEmpMatch = (it) => it && (
        String(it.employeeId) === empIdStr ||
        (empCodeStr && (String(it.employeeCode) === empCodeStr || String(it.employeeId) === empCodeStr))
      );

      const { updatedState: reconState, summary: reconSummary } = reconcileEmployeeScheduleOrPunchChange({
        employeeId: employee.id,
        state: stateWithPartition,
        options: { reason: 'مطابقة وإعادة احتساب مع الجدول الشهري المعتمد' }
      });

      const empUpdatedShifts = (reconState.shifts || []).filter(isEmpMatch);
      const empUpdatedIncidents = (reconState.lateIncidents || []).filter(isEmpMatch);
      const empUpdatedRequests = (reconState.requests || []).filter(isEmpMatch);

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: handleSyncStatusUpdate,
        mutatePayload: {
          action: 'RECONCILE_EMPLOYEE_SHIFTS',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          updatedEmployeeShifts: empUpdatedShifts,
          updatedEmployeeIncidents: empUpdatedIncidents,
          updatedEmployeeRequests: empUpdatedRequests
        },
        applyOptimisticState: (prev) => {
          const otherShifts = (prev.shifts || []).filter((s) => !isEmpMatch(s));
          const otherIncs = (prev.lateIncidents || []).filter((i) => !isEmpMatch(i));
          const otherReqs = (prev.requests || []).filter((r) => !isEmpMatch(r));
          return {
            ...prev,
            shifts: [...empUpdatedShifts, ...otherShifts],
            lateIncidents: [...empUpdatedIncidents, ...otherIncs],
            requests: [...empUpdatedRequests, ...otherReqs]
          };
        }
      });

      if (mutRes.ok) {
        const waivedMsg = reconSummary?.waivedDeductionMinutes > 0
          ? ` وتم إلغاء جزاء تأخير (${reconSummary.waivedDeductionMinutes} دقيقة - ${reconSummary.waivedAmount} ج.م)`
          : '';
        showToast?.(`✅ تمت مطابقة البصمات مع الجدول الشهري وتحديث الساعات الإضافية بنجاح!${waivedMsg}`);
      }
    } catch (err) {
      console.error('Error recalculating shifts:', err);
      showToast?.('❌ حدث خطأ أثناء إعادة احتساب السجلات');
    }
  }, [employee.id, employee.code, stateWithPartition, setState, showToast, handleSyncStatusUpdate]);

  // ⚡ المحرك التفاعلي للمعاينة اللحظية لاحتساب ساعات العمل والإضافي في نافذة التعديل/التسجيل اليدوي
  const editPreviewMetrics = useMemo(() => {
    if (!editingPunch) return null;
    const inParts = (editTimeIn || '09:00').split(':').map(Number);
    const outParts = (editTimeOut || '17:00').split(':').map(Number);
    const inH = inParts[0] || 0;
    const inM = inParts[1] || 0;
    const outH = outParts[0] || 0;
    const outM = outParts[1] || 0;
    let diff = 0;
    if (inH === outH && inM === outM) {
      diff = 0;
    } else {
      diff = (outH + outM / 60) - (inH + inM / 60);
      if (diff < 0) diff += 24;
    }
    const bH = Math.max(0, parseFloat(editBreakHours) || 0);
    const actualWorked = Math.max(0, Math.round((diff - bH) * 100) / 100);

    const targetBranchId = editBranchId || editingPunch?.branchId || null;
    const daySched = getEmployeeDaySchedule(employee.id, editDate, stateWithPartition, targetBranchId);
    let branchProfHours = null;
    const empBranchPool = [
      ...(Array.isArray(employee.branchesDetails) ? employee.branchesDetails : []),
      ...(Array.isArray(employee.archivedBranchesDetails) ? employee.archivedBranchesDetails : [])
    ];
    if (targetBranchId && empBranchPool.length > 0) {
      const bMatch = empBranchPool.find(b => b && String(b.branchId || b.id) === String(targetBranchId));
      if (bMatch && bMatch.workHoursPerDay) branchProfHours = parseFloat(bMatch.workHoursPerDay);
    }
    const profileHours = branchProfHours || parseFloat(employee.workHoursPerDay || employee.workHours) || 8;
    let scheduledHours = profileHours;

    const isFlexEmp = employee.noMonthlySchedule || employee.isVariableHours || employee.variableHours || employee.hasNoRoster || employee.scheduleType === 'flexible' || employee.scheduleType === 'variable';
    const activeRoster = !isFlexEmp ? findEmployeeRoster(employee.id, editDate, stateWithPartition, targetBranchId) : null;
    const hasApprovedRoster = !isFlexEmp && Boolean(activeRoster && !activeRoster.isFallback && (activeRoster.status === 'approved' || activeRoster.adminApproved === true || activeRoster.isApproved === true));

    let regular = actualWorked;
    let overtime = 0;
    const isOvernight = (outH < inH) || (outH === inH && outM < inM);

    if (hasApprovedRoster && daySched && (daySched.type === 'no_shift' || daySched.isNoShift) && !daySched.isOtherBranchShift) {
      regular = actualWorked;
      overtime = 0;
      scheduledHours = 0;
    } else if (hasApprovedRoster && daySched && (daySched.type === 'off' || daySched.isOff) && !daySched.isOtherBranchShift) {
      regular = 0;
      overtime = actualWorked;
      scheduledHours = 0;
    } else if (hasApprovedRoster && daySched && !daySched.isOtherBranchShift && daySched.start && daySched.end && daySched.type !== 'off' && editTimeIn && editTimeOut) {
      const [sH, sM] = daySched.start.split(':').map(Number);
      const [eH, eM] = daySched.end.split(':').map(Number);
      const schedStartMins = sH * 60 + (sM || 0);
      let schedEndMins = eH * 60 + (eM || 0);
      if (schedEndMins <= schedStartMins) schedEndMins += 24 * 60;
      scheduledHours = Math.round(((schedEndMins - schedStartMins) / 60) * 100) / 100;
      const targetHours = scheduledHours > 0 ? scheduledHours : profileHours;

      if (actualWorked > targetHours) {
        regular = targetHours;
        overtime = Math.round((actualWorked - targetHours) * 100) / 100;
      } else {
        regular = actualWorked;
        overtime = 0;
      }
    } else {
      if (actualWorked > profileHours) {
        regular = profileHours;
        overtime = Math.round((actualWorked - profileHours) * 100) / 100;
      } else {
        regular = actualWorked;
        overtime = 0;
      }
    }

    return {
      totalElapsed: Math.round(diff * 100) / 100,
      breakHours: bH,
      actualWorkedHours: actualWorked,
      scheduledHours: scheduledHours,
      regularHours: regular,
      overtimeHours: overtime,
      isOvernight,
      hasApprovedRoster
    };
  }, [editingPunch, editTimeIn, editTimeOut, editBreakHours, editDate, editBranchId, employee, stateWithPartition]);

  // 🛡️ فحص التعارض والتنقل اللحظي بين الفروع (Live Conflict & Transit Buffer Guard)
  const liveConflictResult = useMemo(() => {
    if (!editingPunch || !editDate || !editTimeIn || !editTimeOut) return null;
    return checkShiftConflicts({
      employeeId: employee?.id,
      employeeCode: employee?.code,
      branchId: editBranchId || employee?.branchId,
      branchName: getBranchName(editBranchId),
      date: editDate,
      timeIn: editTimeIn,
      timeOut: editTimeOut,
      excludeShiftId: isAddingNewPunch ? null : editingPunch?.id,
      shifts: empPartition?.empShiftsAll || state.shifts || [],
      branches: state.branches || []
    });
  }, [editingPunch, editDate, editTimeIn, editTimeOut, editBranchId, employee, getBranchName, empPartition, state.shifts, state.branches, isAddingNewPunch]);

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingPunch) return;

    const conflictResult = checkShiftConflicts({
      employeeId: employee.id,
      employeeCode: employee.code,
      branchId: editBranchId || employee.branchId,
      branchName: getBranchName(editBranchId),
      date: editDate,
      timeIn: editTimeIn,
      timeOut: editTimeOut,
      excludeShiftId: isAddingNewPunch ? null : editingPunch?.id,
      shifts: empPartition?.empShiftsAll || state.shifts || [],
      branches: state.branches || []
    });

    if (conflictResult.hasConflict) {
      showToast?.(`⚠️ ${conflictResult.message}`);
      return;
    }

    const snapIsAdding = Boolean(isAddingNewPunch);
    const snapEditingPunch = { ...editingPunch };
    const snapDate = editDate;
    const snapTimeIn = editTimeIn;
    const snapTimeOut = editTimeOut;
    const snapBreakHours = editBreakHours;
    const snapBranchId = editBranchId;
    const snapNotes = editNotes;
    const snapApproveOt = Boolean(editApproveOvertime);
    const snapDecouplePrior = Boolean(editDecouplePriorDayRequests);

    setEditingPunch(null);
    setIsAddingNewPunch(false);
    if (snapIsAdding) {
      setSelectedBranchFilter('all');
    }

    const performSave = async () => {
      const inParts = (snapTimeIn || '09:00').split(':').map(Number);
      const outParts = (snapTimeOut || '17:00').split(':').map(Number);
      const inH = inParts[0] || 0;
      const inM = inParts[1] || 0;
      const outH = outParts[0] || 0;
      const outM = outParts[1] || 0;
      let diff = 0;
      if (inH === outH && inM === outM) {
        diff = 0;
      } else {
        diff = (outH + outM / 60) - (inH + inM / 60);
        if (diff < 0) diff += 24;
      }
      const bH = parseFloat(snapBreakHours) || 0;
      const calculatedHours = Math.max(0, Math.round((diff - bH) * 100) / 100);

      const daySched = getEmployeeDaySchedule(employee.id, snapDate, stateWithPartition, snapBranchId || null);
      let snapBranchProfHours = null;
      const snapBranchPool = [
        ...(Array.isArray(employee.branchesDetails) ? employee.branchesDetails : []),
        ...(Array.isArray(employee.archivedBranchesDetails) ? employee.archivedBranchesDetails : [])
      ];
      if (snapBranchId && snapBranchPool.length > 0) {
        const bMatch = snapBranchPool.find(b => b && String(b.branchId || b.id) === String(snapBranchId));
        if (bMatch && bMatch.workHoursPerDay) snapBranchProfHours = parseFloat(bMatch.workHoursPerDay);
      }
      const profileHours = snapBranchProfHours || parseFloat(employee.workHoursPerDay || employee.workHours) || 8;
      let scheduledShiftHours = profileHours;

      const isFlexEmp = employee.noMonthlySchedule || employee.isVariableHours || employee.variableHours || employee.hasNoRoster || employee.scheduleType === 'flexible' || employee.scheduleType === 'variable';
      const activeRoster = !isFlexEmp ? findEmployeeRoster(employee.id, snapDate, stateWithPartition, snapBranchId || null) : null;
      const hasApprovedRoster = !isFlexEmp && Boolean(activeRoster && !activeRoster.isFallback && (activeRoster.status === 'approved' || activeRoster.adminApproved === true || activeRoster.isApproved === true));

      let regularHours = calculatedHours;
      let overtimeHours = 0;

      if (hasApprovedRoster && daySched && (daySched.type === 'no_shift' || daySched.isNoShift) && !daySched.isOtherBranchShift) {
        regularHours = calculatedHours;
        overtimeHours = 0;
        scheduledShiftHours = 0;
      } else if (hasApprovedRoster && daySched && (daySched.type === 'off' || daySched.isOff) && !daySched.isOtherBranchShift) {
        regularHours = 0;
        overtimeHours = calculatedHours;
        scheduledShiftHours = 0;
      } else if (hasApprovedRoster && daySched && !daySched.isOtherBranchShift && daySched.start && daySched.end && daySched.type !== 'off' && snapTimeIn && snapTimeOut) {
        const [sH, sM] = daySched.start.split(':').map(Number);
        const [eH, eM] = daySched.end.split(':').map(Number);
        const schedStartMins = sH * 60 + (sM || 0);
        let schedEndMins = eH * 60 + (eM || 0);
        if (schedEndMins <= schedStartMins) schedEndMins += 24 * 60;
        scheduledShiftHours = Math.round(((schedEndMins - schedStartMins) / 60) * 100) / 100;
        const targetHours = scheduledShiftHours > 0 ? scheduledShiftHours : profileHours;

        if (calculatedHours > targetHours) {
          regularHours = targetHours;
          overtimeHours = Math.round((calculatedHours - targetHours) * 100) / 100;
        } else {
          regularHours = calculatedHours;
          overtimeHours = 0;
        }
      } else {
        if (calculatedHours > profileHours) {
          regularHours = profileHours;
          overtimeHours = Math.round((calculatedHours - profileHours) * 100) / 100;
        } else {
          regularHours = calculatedHours;
          overtimeHours = 0;
        }
      }

      const isOtApproved = Boolean(overtimeHours > 0 && snapApproveOt);
      const otStatus = (overtimeHours > 0) ? (isOtApproved ? 'approved' : 'pending') : 'none';

      const editedBObj = (state.branches || []).find(b => isBranchMatch(snapBranchId, b));
      const canonicalBranchId = editedBObj ? editedBObj.id : (snapBranchId || employee.branchId || '');
      const canonicalBranchName = editedBObj ? editedBObj.name : getBranchName(canonicalBranchId);

      const prevIn = snapEditingPunch.timeIn || '—';
      const prevOut = snapEditingPunch.timeOut || '—';
      const prevOt = parseFloat(snapEditingPunch.overtimeHours || 0);
      const wasOtRejected = Boolean(
        snapEditingPunch.overtimeStatus === 'rejected' ||
        snapEditingPunch.rejectedOvertime === true ||
        (typeof snapEditingPunch.statusLabel === 'string' && snapEditingPunch.statusLabel.includes('إضافي مرفوض'))
      );

      const now = new Date();
      const nowIso = now.toISOString();
      const timeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', hour12: true });
      const dateFormatted = now.toLocaleDateString('ar-EG', { year: 'numeric', month: '2-digit', day: '2-digit' });
      const timestampTag = `[${dateFormatted} ${timeStr}]`;

      const cleanInputNotes = (snapNotes || '')
        .replace(/❌\s*(تم رفض الساعات الإضافية|إضافي مرفوض)[^|]*/g, '')
        .replace(/\|\s*\|/g, '|')
        .trim()
        .replace(/^\|\s*|\s*\|$/g, '');

      const noteParts = [];
      if (cleanInputNotes) noteParts.push(cleanInputNotes);

      let auditText = `${timestampTag} ✏️ ${snapIsAdding ? 'تسجيل بصمة يدوية' : 'تعديل بصمة يدوي'} بواسطة الإدارة العليا: `;
      if (wasOtRejected) {
        if (overtimeHours > 0 && isOtApproved) {
          auditText += `تم فك رفض الإضافي السابق (${prevOt.toFixed(2)} س) واعتماد إضافي جديد معتمد (+${overtimeHours.toFixed(2)} س) | `;
        } else {
          auditText += `تم فك رفض الإضافي السابق (${prevOt.toFixed(2)} س) واستبعاد شارة الإضافي لعدم وجود ساعات زائدة | `;
        }
      }
      if (!snapIsAdding && (prevIn !== snapTimeIn || prevOut !== snapTimeOut)) {
        auditText += `التوقيت: من (${prevIn} -> ${snapTimeIn}) إلى (${prevOut} -> ${snapTimeOut}) | `;
      } else {
        auditText += `التوقيت: ${snapTimeIn} إلى ${snapTimeOut} | `;
      }
      auditText += `صافي ساعات العمل: ${calculatedHours.toFixed(2)} س (أساسي: ${regularHours.toFixed(2)} س${overtimeHours > 0 && isOtApproved ? ` + إضافي معتمد: ${overtimeHours.toFixed(2)} س` : ''})`;
      if (bH > 0) auditText += ` [استراحة: ${bH.toFixed(2)} س]`;
      if (snapDecouplePrior) auditText += ` — تم فك الارتباط التام بطلبات اليوم السابقة`;

      noteParts.push(auditText);
      const combinedNote = noteParts.join(' | ');

      const mutationId = createClientMutationId('edit');
      const finalSavedShiftId = snapIsAdding ? `punch_manual_${Date.now()}` : String(snapEditingPunch.id);
      const shiftPatch = stampShiftDecision(
        snapIsAdding
          ? {
              id: finalSavedShiftId,
              employeeId: employee.id,
              employeeCode: employee.code || '',
              employeeName: employee.name || '',
              branchId: canonicalBranchId,
              branchName: canonicalBranchName,
              date: snapDate,
              timeIn: snapTimeIn,
              timeOut: snapTimeOut,
              breakHours: bH,
              hours: isOtApproved ? calculatedHours : regularHours,
              workHours: isOtApproved ? calculatedHours : regularHours,
              regularHours: regularHours,
              scheduledHours: scheduledShiftHours,
              actualWorkedHours: calculatedHours,
              netHours: calculatedHours,
              grossHours: Math.round(diff * 100) / 100,
              overtimeHours: overtimeHours,
              overtimeStatus: otStatus,
              isOvertimeApproved: isOtApproved,
              rejectedOvertime: false,
              rejectedBy: null,
              rejectedAt: null,
              isManual: true,
              manualPunch: true,
              createdBy: 'admin',
              creatorRole: 'admin',
              isAdminCreated: true,
              adminApproved: true,
              unlinkPriorRequests: snapDecouplePrior,
              decoupledDay: snapDecouplePrior,
              ignorePermissions: snapDecouplePrior,
              hasApprovedPermission: snapDecouplePrior ? false : undefined,
              permissionHours: 0,
              isOvernight: (outH < inH) || (outH === inH && outM < inM),
              statusLabel: overtimeHours > 0 ? (isOtApproved ? 'تسجيل يدوي (مع إضافي معتمد)' : 'تسجيل يدوي (إضافي قيد المراجعة)') : 'تسجيل يدوي من الإدارة',
              note: combinedNote,
              notes: combinedNote,
              createdAt: nowIso
            }
          : {
              ...snapEditingPunch,
              id: finalSavedShiftId,
              date: snapDate,
              timeIn: snapTimeIn,
              timeOut: snapTimeOut,
              breakHours: bH,
              hours: isOtApproved ? calculatedHours : regularHours,
              workHours: isOtApproved ? calculatedHours : regularHours,
              regularHours: regularHours,
              scheduledHours: scheduledShiftHours,
              actualWorkedHours: calculatedHours,
              netHours: calculatedHours,
              grossHours: Math.round(diff * 100) / 100,
              overtimeHours: overtimeHours,
              overtimeStatus: otStatus,
              isOvertimeApproved: isOtApproved,
              rejectedOvertime: false,
              rejectedBy: null,
              rejectedAt: null,
              unlinkPriorRequests: snapDecouplePrior,
              decoupledDay: snapDecouplePrior,
              ignorePermissions: snapDecouplePrior,
              hasApprovedPermission: snapDecouplePrior ? false : snapEditingPunch.hasApprovedPermission,
              permissionHours: snapDecouplePrior ? 0 : snapEditingPunch.permissionHours,
              isOvernight: (outH < inH) || (outH === inH && outM < inM),
              adminApproved: true,
              branchId: canonicalBranchId,
              branchName: canonicalBranchName,
              note: combinedNote,
              notes: combinedNote,
              statusLabel: overtimeHours > 0 ? (isOtApproved ? 'معدلة من الإدارة (مع إضافي معتمد)' : 'معدلة من الإدارة (إضافي معلق)') : 'معدلة من الإدارة',
              isManual: true,
              manualPunch: true,
              editedByAdmin: true,
              editedAt: nowIso
            },
        snapIsAdding ? null : snapEditingPunch,
        { isManual: true, nowIso, mutationId }
      );

      // بناء دلتا الطلبات المفكوك ارتباطها + تسوية التأخيرات في نفس الإطار
      const buildUpdatedRequestsDelta = (reqList) => {
        if (!snapDecouplePrior || !Array.isArray(reqList)) return [];
        const deltas = [];
        for (const r of reqList) {
          if (!r) continue;
          const isEmp = (String(r.employeeId) === String(employee.id) || (employee.code && String(r.employeeCode) === String(employee.code)));
          const rDate = String(r.date || r.targetDate || r.details?.shiftDate || '').slice(0, 10);
          if (!isEmp || rDate !== snapDate) continue;
          const isOtType = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي' || String(r.id || '').includes('ot');
          const isPermType = r.type === 'permission' || r.type === 'late_permission' || r.type === 'early_leave' || r.type === 'إذن' || r.type === 'اذن' || r.permType === 'late' || r.permType === 'early';
          if (isOtType) {
            if (overtimeHours > 0 && snapApproveOt) {
              deltas.push({ ...r, status: 'approved', adminApproved: true, branchApproved: true, adminRejected: false, rejected: false, hours: overtimeHours, overtimeHours, regularHours, totalShiftHours: calculatedHours, resolvedAt: nowIso, adminNote: 'تم اعتماد وتحديث الإضافي تلقائياً وفق التعديل اليدوي للإدارة' });
            } else if (overtimeHours > 0 && !snapApproveOt) {
              deltas.push({ ...r, status: 'pending', adminApproved: false, adminRejected: false, rejected: false, hours: overtimeHours, overtimeHours });
            } else {
              deltas.push({ ...r, status: 'cancelled', isCancelled: true, waived: true, adminApproved: false, adminRejected: false, rejected: false, cancelledAt: nowIso, updatedAt: nowIso, adminNote: 'تم إلغاء الطلب بعد تعديل البصمة اليدوية لعدم وجود إضافي' });
            }
          } else if (isPermType) {
            deltas.push({ ...r, decoupledFromPunch: true, voidedOnManualPunch: true, note: (r.note ? r.note + ' | ' : '') + 'تم فك الارتباط بالبصمة اليدوية المعتمدة من الإدارة' });
          }
        }
        return deltas;
      };

      const reqDeltas = buildUpdatedRequestsDelta(state.requests);
      const { updatedState: reconPreview } = reconcileEmployeeScheduleOrPunchChange({
        employeeId: employee.id,
        changedDates: snapDate ? [snapDate] : null,
        state: {
          ...stateWithPartition,
          shifts: snapIsAdding
            ? [shiftPatch, ...(stateWithPartition.shifts || [])]
            : (stateWithPartition.shifts || []).map((s) => (String(s.id) === finalSavedShiftId ? shiftPatch : s))
        },
        options: { reason: 'تعديل بصمة يدوي بالإدارة', clearPenaltiesOnChangedDates: true }
      });

      const empIdStr = String(employee.id || '');
      const empCodeStr = employee.code ? String(employee.code) : '';
      const incDeltas = (reconPreview.lateIncidents || []).filter((i) =>
        i && (String(i.employeeId) === empIdStr || (empCodeStr && String(i.employeeCode) === empCodeStr))
      );

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: handleSyncStatusUpdate,
        mutatePayload: {
          action: 'UPSERT_SHIFT',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          shiftId: finalSavedShiftId,
          shiftPatch,
          expectedRevision: snapIsAdding ? null : (snapEditingPunch?.decisionRevision ?? null),
          updatedRequestsDelta: reqDeltas,
          updatedIncidentsDelta: incDeltas,
          clientMutationId: mutationId
        },
        applyOptimisticState: (prev) => {
          const prevShifts = Array.isArray(prev.shifts) ? prev.shifts : [];
          const nextShifts = snapIsAdding
            ? [shiftPatch, ...prevShifts]
            : prevShifts.map((s) => (String(s.id) === finalSavedShiftId ? { ...s, ...shiftPatch } : s));
          const cleanDeleted = (prev._deletedIds || []).filter((d) => {
            if (!d) return false;
            const dStr = String(d).toLowerCase();
            const fId = finalSavedShiftId.toLowerCase();
            return dStr !== fId && dStr !== `shift_${fId}` && dStr !== `punch_${fId}`;
          });

          const reqDeltaMap = new Map(reqDeltas.map((dr) => [String(dr.id), dr]));
          const nextReqs = (prev.requests || []).map((r) => (r && reqDeltaMap.has(String(r.id)) ? reqDeltaMap.get(String(r.id)) : r));

          const incDeltaMap = new Map(incDeltas.map((di) => [String(di.id), di]));
          const nextIncs = (prev.lateIncidents || []).map((i) => (i && incDeltaMap.has(String(i.id)) ? incDeltaMap.get(String(i.id)) : i));
          for (const di of incDeltas) {
            if (di?.id && !nextIncs.some((x) => x && String(x.id) === String(di.id))) {
              nextIncs.unshift(di);
            }
          }

          const nextActive = { ...(prev.activeShifts || {}) };
          const curAct = nextActive[employee.id] || nextActive[String(employee.id)] || (employee.code && nextActive[employee.code]);
          if (curAct && (snapEditingPunch.isLiveActive || String(curAct.shiftId) === finalSavedShiftId)) {
            const updAct = { ...curAct, branchId: canonicalBranchId, branchName: canonicalBranchName, timeIn: snapTimeIn || curAct.timeIn, date: snapDate || curAct.date };
            nextActive[employee.id] = updAct;
            nextActive[String(employee.id)] = updAct;
            if (employee.code) nextActive[String(employee.code)] = updAct;
          }

          return {
            ...prev,
            shifts: nextShifts,
            requests: nextReqs,
            lateIncidents: nextIncs,
            activeShifts: nextActive,
            _deletedIds: cleanDeleted
          };
        }
      });

      if (!mutRes.ok) return;

      if (snapIsAdding) {
        showToast?.(`✅ تم تسجيل البصمة اليدوية بنجاح: ${regularHours} س أساسي${overtimeHours > 0 ? (isOtApproved ? ` + ${overtimeHours} س إضافي معتمد تلقائياً` : ` + ${overtimeHours} س إضافي قيد المراجعة`) : ''}`);
        return;
      }

      const lateInc = incDeltas.find((inc) => (String(inc.shiftId) === String(finalSavedShiftId) || inc.date === snapDate) && inc.lateMinutes > 0);
      if (lateInc && lateInc.deductionMinutes > 0) {
        showToast?.(`✅ تم حفظ التعديل وتطبيق لائحة الجزاءات تلقائياً: تأخير (${lateInc.lateMinutes} دقيقة) - ${lateInc.tierName} (${lateInc.actionLabel} - خصم ${lateInc.penaltyAmount} ج.م)`);
      } else if (lateInc && lateInc.lateMinutes > 0) {
        showToast?.(`✅ تم حفظ التعديل: تأخير (${lateInc.lateMinutes} دقيقة) - ${lateInc.actionLabel || 'فترة سماح'}`);
      } else if (overtimeHours > 0) {
        showToast?.(`✅ تم حفظ تعديل البصمة واحتساب الإضافي تلقائياً: ${regularHours} س أساسي + ${overtimeHours} س إضافي ${isOtApproved ? 'معتمد ⭐' : 'معلق ⏳'}`);
      } else {
        showToast?.('✅ تم حفظ وتعديل بيانات البصمة واحتساب ساعات العمل بنجاح!');
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: snapIsAdding ? 'lockApproveManualPunches' : 'lockEditPastShifts',
        actionTitle: snapIsAdding ? `تسجيل بصمة يدوية للموظف (${employee.name})` : `تعديل بصمة الموظف (${employee.name})`,
        actionDetails: `تاريخ البصمة: ${snapDate} | التوقيت: من ${snapTimeIn} إلى ${snapTimeOut}`,
        onExecute: performSave
      });
    } else {
      await performSave();
    }
  };

  const handleDeletePunch = useCallback(async (punch) => {
    const performDelete = async () => {
      const punchIdStr = String(punch.id || '');
      const cleanRaw = punchIdStr.replace(/^(shift_|punch_)/, '');
      const punchDate = punch.date || '';
      const empIdStr = String(employee.id || punch.employeeId || '');
      const empCodeStr = employee.code ? String(employee.code) : '';

      const tombstonesToAdd = [];
      if (punchIdStr) {
        tombstonesToAdd.push(punchIdStr, `shift_${punchIdStr}`, `punch_${punchIdStr}`);
      }
      if (cleanRaw) {
        tombstonesToAdd.push(cleanRaw, `shift_${cleanRaw}`, `punch_${cleanRaw}`);
      }
      if (punchDate && punch.timeIn) {
        tombstonesToAdd.push(`shift_${empIdStr}_${punchDate}_${punch.timeIn}`, `${empIdStr}_${punchDate}_${punch.timeIn}`);
        if (empCodeStr) {
          tombstonesToAdd.push(`shift_${empCodeStr}_${punchDate}_${punch.timeIn}`, `${empCodeStr}_${punchDate}_${punch.timeIn}`);
        }
      }

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: handleSyncStatusUpdate,
        mutatePayload: {
          action: 'DELETE_SHIFT',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          shiftId: punchIdStr,
          date: punchDate,
          timeIn: punch.timeIn || '',
          tombstones: tombstonesToAdd
        },
        applyOptimisticState: (prev) => {
          const updatedShifts = (prev.shifts || []).filter((s) => {
            if (!s) return false;
            if (punchIdStr && String(s.id) === punchIdStr) return false;
            if (cleanRaw && String(s.id) === cleanRaw) return false;
            if (punchDate && (String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr)) && s.date === punchDate && s.timeIn === punch.timeIn) {
              return false;
            }
            return true;
          });

          const assocReqIds = [];
          const filteredReqs = (prev.requests || []).filter((r) => {
            if (!r) return false;
            const matchShiftId = (punchIdStr && String(r.shiftId) === punchIdStr) || (cleanRaw && String(r.shiftId) === cleanRaw) || (punchIdStr && String(r.id).includes(punchIdStr));
            const matchOtReq = r.type === 'overtime' && (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) && r.date === punchDate;
            if (matchShiftId || matchOtReq) {
              if (r.id) {
                const cleanReqId = String(r.id).replace(/^req_/, '');
                assocReqIds.push(String(r.id), `req_${cleanReqId}`, cleanReqId);
              }
              return false;
            }
            return true;
          });

          const voidedReqs = filteredReqs.map((r) => {
            if (!r) return r;
            const isEmpMatch = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr);
            const isDateMatch = r.date === punchDate || r.startDate === punchDate || (r.createdAt && r.createdAt.slice(0, 10) === punchDate);
            const t = String(r.type || r.requestType || r.subType || '').toLowerCase();
            const isPerm = t.includes('perm') || t.includes('إذن') || t.includes('اذن') || r.permType === 'late' || r.permType === 'early';
            if (isEmpMatch && isDateMatch && isPerm) {
              const origHours = r.originalHours || r.hours || (r.durationMinutes ? Math.round((r.durationMinutes / 60) * 100) / 100 : 0);
              return { ...r, voidedOnShiftDelete: true, hours: 0, effectiveHours: 0, durationMinutes: 0, originalHours: origHours, notes: (r.notes ? r.notes + ' | ' : '') + '[سقطت ساعات الإذن لحذف وردية اليوم ولن تُجمع مرة أخرى]' };
            }
            return r;
          });

          const voidedPermissions = (prev.permissions || []).map((pm) => {
            if (!pm) return pm;
            const isEmpMatch = String(pm.employeeId) === empIdStr || (empCodeStr && String(pm.employeeCode) === empCodeStr);
            const isDateMatch = pm.date === punchDate || pm.startDate === punchDate;
            if (isEmpMatch && isDateMatch) {
              const origHours = pm.originalHours || pm.hours || (pm.durationMinutes ? Math.round((pm.durationMinutes / 60) * 100) / 100 : 0);
              return { ...pm, voidedOnShiftDelete: true, hours: 0, effectiveHours: 0, durationMinutes: 0, originalHours: origHours, notes: (pm.notes ? pm.notes + ' | ' : '') + '[سقطت ساعات الإذن لحذف وردية اليوم ولن تُجمع مرة أخرى]' };
            }
            return pm;
          });

          const updatedActiveShifts = { ...(prev.activeShifts || {}) };
          [empIdStr, empCodeStr].filter(Boolean).forEach((k) => {
            const act = updatedActiveShifts[k];
            if (act && (String(act.id) === punchIdStr || String(act.id) === cleanRaw || act.date === punchDate)) {
              delete updatedActiveShifts[k];
            }
          });

          const updatedDeletedIds = Array.from(new Set([...(prev._deletedIds || []), ...tombstonesToAdd, ...assocReqIds])).slice(-25000);
          return {
            ...prev,
            shifts: updatedShifts,
            requests: voidedReqs,
            permissions: voidedPermissions,
            activeShifts: updatedActiveShifts,
            _deletedIds: updatedDeletedIds
          };
        }
      });

      if (mutRes.ok) {
        showToast?.('🗑️ تم حذف البصمة بنجاح واستبعاد هذا اليوم بالكامل من كشف المرتبات ونظام الأجور');
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDeleteShifts',
        actionTitle: `حذف بصمة الموظف (${employee.name})`,
        actionDetails: `تاريخ البصمة: ${punch.date} | ${punch.timeIn} - ${punch.timeOut}`,
        onExecute: performDelete
      });
    } else {
      const isConfirmed = await showConfirm({
        title: 'حذف بصمة الحضور',
        message: `هل أنت متأكد من حذف بصمة يوم ${punch.date} للموظف (${employee.name})؟ سيتم استبعاد هذا اليوم تماماً من كشف المرتبات والأجور.`,
        confirmText: 'تأكيد الحذف واستبعاد اليوم',
        cancelText: 'إلغاء وتراجع',
        type: 'danger',
        icon: '🗑️'
      });
      if (isConfirmed) {
        await performDelete();
      }
    }
  }, [employee.id, employee.code, employee.name, setState, showToast, handleSyncStatusUpdate, executeWithOwnerGuard, showConfirm]);

  const handleApproveAndCalculateShift = useCallback(async (punch) => {
    if (!punch) return;
    const performApproveAndCalculate = async () => {
      const punchIdStr = String(punch.id || '');
      const punchDate = punch.date || new Date().toISOString().slice(0, 10);
      const inTime = punch.timeIn || punch.checkIn || punch.inTime || '09:00';
      const outTime = punch.timeOut && punch.timeOut !== '—' && punch.timeOut !== '' ? (punch.timeOut || punch.checkOut || punch.outTime) : '17:00';

      const diffMinutes = calcRawDurationMinutes(inTime, outTime, {
        startDate: punchDate,
        endDate: punch.timeOutDate || punchDate,
        isOvernight: punch.isOvernight
      });
      const totalElapsed = diffMinutes / 60;
      const bH = Math.max(0, parseFloat(punch.breakHours) || 0);
      const netHours = Math.max(0, Math.round((totalElapsed - bH) * 100) / 100);

      const daySched = getEmployeeDaySchedule(employee.id, punchDate, stateWithPartition, punch.branchId || null);
      const profileHours = parseFloat(employee.workHoursPerDay || employee.workHours) || 8;
      let schedHours = profileHours;
      if (daySched && daySched.start && daySched.end && daySched.type !== 'off') {
        const [sH, sM] = daySched.start.split(':').map(Number);
        const [eH, eM] = daySched.end.split(':').map(Number);
        const sMins = sH * 60 + (sM || 0);
        let eMins = eH * 60 + (eM || 0);
        if (eMins <= sMins) eMins += 24 * 60;
        schedHours = Math.round(((eMins - sMins) / 60) * 100) / 100;
      } else if (daySched && daySched.hours && daySched.type !== 'off') {
        schedHours = parseFloat(daySched.hours) || profileHours;
      } else if (punch.scheduledHours) {
        schedHours = parseFloat(punch.scheduledHours);
      }

      const regularHours = Math.min(netHours, schedHours);
      const overtimeHours = Math.max(0, Math.round((netHours - schedHours) * 100) / 100);
      const otStatus = overtimeHours > 0 ? 'approved' : 'none';
      const nowIso = new Date().toISOString();
      const mutationId = createClientMutationId('apv_photo');

      const approvedShiftPatch = stampShiftDecision({
        ...punch,
        status: 'approved',
        isRejectedPhoto: false,
        isCancelled: false,
        isRejected: false,
        rejected: false,
        timeIn: inTime,
        timeOut: outTime,
        hours: regularHours,
        workHours: regularHours,
        regularHours: regularHours,
        scheduledHours: schedHours,
        actualWorkedHours: netHours,
        netHours: netHours,
        overtimeHours: overtimeHours,
        overtimeStatus: otStatus,
        isOvertimeApproved: overtimeHours > 0,
        statusLabel: overtimeHours > 0 ? 'حضور معتمد (مع إضافي معتمد)' : 'حضور معتمد (تم احتساب البصمة يدوياً بواسطة الإدارة)',
        adminApproved: true,
        approvedBy: 'الإدارة العليا',
        approvedAt: nowIso,
        note: (punch.note ? punch.note + ' | ' : '') + '✅ تم احتساب البصمة واعتماد الوردية بواسطة الإدارة العليا' + (overtimeHours > 0 ? ` (أساسي: ${regularHours} س + إضافي معتمد: ${overtimeHours} س)` : ''),
        notes: (punch.notes ? punch.notes + ' | ' : '') + '✅ تم احتساب البصمة واعتماد الوردية بواسطة الإدارة العليا' + (overtimeHours > 0 ? ` (أساسي: ${regularHours} س + إضافي معتمد: ${overtimeHours} س)` : '')
      }, punch, { isManual: true, nowIso, mutationId });

      const reqDeltas = (state.requests || [])
        .filter((r) => r && ((punch.requestId && r.id === punch.requestId) || (r.shiftId && (String(r.shiftId) === punchIdStr || r.shiftId === punch.id))))
        .map((r) => ({ ...r, status: 'approved', adminApproved: true, resolvedAt: nowIso, adminNote: 'تم احتساب البصمة واعتماد الوردية في نظام الأجور بواسطة الإدارة العليا' }));

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: handleSyncStatusUpdate,
        mutatePayload: {
          action: 'UPSERT_SHIFT',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          shiftId: punchIdStr,
          shiftPatch: approvedShiftPatch,
          updatedRequestsDelta: reqDeltas,
          clientMutationId: mutationId
        },
        applyOptimisticState: (prev) => {
          const nextShifts = (prev.shifts || []).map((s) => {
            const isMatch = (punchIdStr && String(s.id) === punchIdStr) ||
              (punch.requestId && s.requestId === punch.requestId) ||
              (String(s.employeeId) === String(employee.id) && s.date === punchDate && s.timeIn === inTime);
            return isMatch ? { ...s, ...approvedShiftPatch, id: s.id } : s;
          });
          const reqDeltaMap = new Map(reqDeltas.map((dr) => [String(dr.id), dr]));
          const nextRequests = (prev.requests || []).map((r) => (r && reqDeltaMap.has(String(r.id)) ? reqDeltaMap.get(String(r.id)) : r));
          return { ...prev, shifts: nextShifts, requests: nextRequests };
        }
      });

      if (mutRes.ok) {
        showToast?.(`✅ تم احتساب البصمة وتفعيل الوردية (${netHours} س) في نظام الأجور والرواتب بنجاح!`);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveManualPunches',
        actionTitle: `احتساب وتفعيل بصمة الوردية للموظف (${employee.name})`,
        actionDetails: `تفعيل وردية يوم ${punch.date || ''} (${punch.timeIn || ''} - ${punch.timeOut || ''}) في نظام الأجور والرواتب.`,
        onExecute: performApproveAndCalculate
      });
      return;
    }

    const isConfirmed = await showConfirm({
      title: 'احتساب وتفعيل البصمة في نظام الأجور',
      message: `هل تريد اعتماد واحتساب وردية يوم ${punch.date} للموظف (${employee.name}) وتفعيل ساعاتها وأجرها في نظام الرواتب تلقائياً؟`,
      confirmText: 'تأكيد واحتساب الوردية',
      cancelText: 'إلغاء',
      type: 'success',
      icon: '✅'
    });
    if (isConfirmed) {
      await performApproveAndCalculate();
    }
  }, [employee.id, employee.code, employee.name, employee.workHoursPerDay, employee.workHours, stateWithPartition, state.requests, setState, showToast, handleSyncStatusUpdate, executeWithOwnerGuard, showConfirm]);

  // دالة موحدة ذرية لاعتماد أو رفض الساعات الإضافية (فردي أو جماعي) دون تكرار منطق
  const executeOvertimeDecision = useCallback(async (targetPunches, decisionMode, successMessage) => {
    const isApprove = decisionMode === 'approved';
    const empIdStr = String(employee.id || '');
    const empCodeStr = employee.code ? String(employee.code) : '';
    const nowIso = new Date().toISOString();
    const mutationId = createClientMutationId(isApprove ? 'ot_ok' : 'ot_rej');

    const targetsPayload = targetPunches.map((p) => {
      const m = getShiftHoursMetrics(p, stateWithPartition);
      const otH = m.overtimeHours || parseFloat(p.overtimeHours) || 0;
      const regH = p.regularHours !== undefined ? p.regularHours : (m.regularHours || m.actualWorkedHours || parseFloat(p.hours) || 8);
      const linkedIds = [p.requestId, p.linkedRequestId, p.overtimeRequestId].filter(Boolean).map(String);
      return {
        shiftId: p.id ? String(p.id) : '',
        date: p.date || '',
        timeIn: p.timeIn || '',
        regularHours: regH,
        overtimeHours: otH,
        decisionRevision: Number(p.decisionRevision || 0),
        keepAdminApproved: true,
        requestIds: linkedIds
      };
    });

    const targetIdsSet = new Set(targetsPayload.map((t) => t.shiftId).filter(Boolean));
    const targetDatesSet = new Set(targetsPayload.map((t) => t.date).filter(Boolean));
    const targetReqIdsSet = new Set(targetsPayload.flatMap((t) => t.requestIds));

    const mutRes = await dispatchAtomicShiftMutation({
      setState,
      showToast,
      onSyncStatusChange: handleSyncStatusUpdate,
      mutatePayload: {
        action: 'SET_OVERTIME_STATUS',
        employeeId: employee.id,
        employeeCode: employee.code || '',
        overtimeDecision: isApprove ? 'approved' : 'rejected',
        targets: targetsPayload,
        clientMutationId: mutationId
      },
      applyOptimisticState: (prev) => {
        const nextShifts = (prev.shifts || []).map((s) => {
          if (!s) return s;
          const isMatch = targetIdsSet.has(String(s.id)) ||
            ((String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode) === empCodeStr)) && targetDatesSet.has(s.date));
          if (!isMatch) return s;
          const m = getShiftHoursMetrics(s, stateWithPartition);
          const otH = m.overtimeHours || parseFloat(s.overtimeHours) || 0;
          if (otH <= 0) return s;
          const regHours = s.regularHours !== undefined ? s.regularHours : (m.regularHours || m.actualWorkedHours || parseFloat(s.hours) || 8);
          const cleaned = (s.notes || s.note || '')
            .replace(/⏳?\s*إضافي قيد الاعتماد\s*(\(\+?[0-9.]+\s*س\))?/g, '')
            .replace(/قيد الاعتماد/g, '')
            .trim();
          const newNote = isApprove
            ? (cleaned ? `${cleaned} | ✅ إضافي معتمد (+${otH} س)` : `✅ ساعات عمل وإضافي معتمد (أساسي: ${regHours} س + إضافي: ${otH} س)`)
            : (cleaned ? `${cleaned} | ❌ تم رفض الساعات الإضافية (+${otH} س)` : `ساعات الوردية الأساسية (${regHours} س) — ❌ تم رفض الساعات الإضافية (+${otH} س) بواسطة الإدارة العليا`);

          return stampShiftDecision(
            isApprove
              ? {
                  ...s,
                  overtimeHours: otH,
                  overtimeStatus: 'approved',
                  isOvertimeApproved: true,
                  rejectedOvertime: false,
                  adminApproved: true,
                  status: s.status === 'completed' ? 'completed' : 'approved',
                  statusLabel: 'حضور معتمد (مع إضافي معتمد)',
                  note: newNote,
                  notes: newNote,
                  approvedBy: 'الإدارة العليا',
                  approvedAt: nowIso
                }
              : {
                  ...s,
                  hours: regHours,
                  netHours: regHours,
                  regularHours: regHours,
                  overtimeHours: otH,
                  overtimeStatus: 'rejected',
                  isOvertimeApproved: false,
                  rejectedOvertime: true,
                  adminApproved: true,
                  status: s.status === 'completed' ? 'completed' : 'approved',
                  statusLabel: 'حضور معتمد (إضافي مرفوض)',
                  note: newNote,
                  notes: newNote,
                  rejectedBy: 'الإدارة العليا',
                  rejectedAt: nowIso
                },
            s,
            { nowIso, mutationId }
          );
        });

        const nextRequests = (prev.requests || []).map((r) => {
          if (!r) return r;
          const rDate = String(r.date || r.targetDate || r.details?.shiftDate || '').slice(0, 10);
          const isOt = r.type === 'overtime' || r.type === 'extra_hours' || r.type === 'طلب اضافي' || r.type === 'إضافي';
          const isMatch = (r.id && targetReqIdsSet.has(String(r.id))) ||
            (r.shiftId && targetIdsSet.has(String(r.shiftId))) ||
            (isOt && (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) && targetDatesSet.has(rDate) && r.status !== 'cancelled');
          if (!isMatch) return r;
          return isApprove
            ? { ...r, status: 'approved', adminApproved: true, branchApproved: true, adminRejected: false, resolvedAt: nowIso, adminNote: 'تم اعتماد الساعات الإضافية من سجل البصمات' }
            : { ...r, status: 'rejected', adminApproved: false, branchApproved: false, adminRejected: true, resolvedAt: nowIso, adminNote: 'تم رفض الساعات الإضافية بواسطة الإدارة العليا من سجل البصمات' };
        });

        return { ...prev, shifts: nextShifts, requests: nextRequests };
      }
    });

    if (mutRes.ok && successMessage) {
      showToast?.(successMessage);
    }
  }, [employee.id, employee.code, stateWithPartition, setState, showToast, handleSyncStatusUpdate]);

  const handleQuickApproveOvertime = useCallback(async (punch) => {
    if (!punch) return;
    const shiftMetrics = getShiftHoursMetrics(punch, stateWithPartition);
    const otHours = shiftMetrics.overtimeHours || parseFloat(punch.overtimeHours) || 0;
    if (otHours <= 0) {
      showToast?.('⚠️ لا توجد ساعات إضافية لاحتسابها في هذه الوردية');
      return;
    }
    const performQuickApprove = () => executeOvertimeDecision([punch], 'approved', `✅ تم اعتماد الساعات الإضافية بنجاح: +${otHours} ساعة ليوم ${punch.date}`);
    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: `اعتماد إضافي للموظف (${employee.name})`,
        actionDetails: `تاريخ الوردية: ${punch.date} | ساعات الإضافي: ${otHours} س`,
        onExecute: performQuickApprove
      });
    } else {
      await performQuickApprove();
    }
  }, [stateWithPartition, showToast, executeOvertimeDecision, executeWithOwnerGuard, employee.name]);

  const handleApproveAllPendingOvertime = useCallback(async () => {
    const pendingPunches = monthPunches.filter((p) => {
      const m = getShiftHoursMetrics(p, stateWithPartition);
      return !m.isOvertimeApproved && (m.overtimeStatus === 'pending' || p.overtimeStatus === 'pending') && m.overtimeHours > 0;
    });
    if (pendingPunches.length === 0) {
      showToast?.('ℹ️ لا توجد ساعات إضافية معلقة لاعتمادها');
      return;
    }
    const performApproveAll = () => executeOvertimeDecision(
      pendingPunches,
      'approved',
      `⭐ تم اعتماد كافة الساعات الإضافية المعلقة بنجاح: ${totalPendingOtHours.toFixed(2)} ساعة لـ ${pendingPunches.length} وردية`
    );
    const proceedWithApproval = async () => {
      if (showConfirm) {
        const isConfirmed = await showConfirm({
          title: 'اعتماد كافة الساعات الإضافية المعلقة',
          message: `هل تريد اعتماد جميع الساعات الإضافية المعلقة (${totalPendingOtHours.toFixed(2)} ساعة) لـ ${pendingPunches.length} وردية للموظف (${employee.name}) وتثبيتها في كشف الرواتب؟`,
          confirmText: 'تأكيد واعتماد الكل',
          cancelText: 'إلغاء',
          type: 'success',
          icon: '⭐'
        });
        if (!isConfirmed) return;
      }
      await performApproveAll();
    };
    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: `اعتماد كافة الساعات الإضافية المعلقة للموظف (${employee.name})`,
        actionDetails: `إجمالي الساعات المعلقة: ${totalPendingOtHours.toFixed(2)} س لعدد ${pendingPunches.length} وردية`,
        onExecute: proceedWithApproval
      });
    } else {
      await proceedWithApproval();
    }
  }, [monthPunches, stateWithPartition, showToast, executeOvertimeDecision, totalPendingOtHours, showConfirm, employee.name, executeWithOwnerGuard]);

  const handleQuickRejectOvertime = useCallback(async (punch) => {
    if (!punch) return;
    const shiftMetrics = getShiftHoursMetrics(punch, stateWithPartition);
    const otHours = shiftMetrics.overtimeHours || parseFloat(punch.overtimeHours) || 0;
    const performQuickReject = () => executeOvertimeDecision([punch], 'rejected', `❌ تم رفض الساعات الإضافية (+${otHours} س) ليوم ${punch.date} واحتساب الساعات الأساسية فقط`);
    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: `رفض إضافي للموظف (${employee.name})`,
        actionDetails: `تاريخ الوردية: ${punch.date} | ساعات الإضافي المستبعدة: ${otHours} س`,
        onExecute: performQuickReject
      });
    } else {
      await performQuickReject();
    }
  }, [stateWithPartition, executeOvertimeDecision, executeWithOwnerGuard, employee.name]);

  const handleRejectAllPendingOvertime = useCallback(async () => {
    const pendingPunches = monthPunches.filter((p) => {
      const m = getShiftHoursMetrics(p, stateWithPartition);
      return !m.isOvertimeApproved && (m.overtimeStatus === 'pending' || p.overtimeStatus === 'pending') && m.overtimeHours > 0;
    });
    if (pendingPunches.length === 0) {
      showToast?.('ℹ️ لا توجد ساعات إضافية معلقة لرفضها');
      return;
    }
    const performRejectAll = () => executeOvertimeDecision(
      pendingPunches,
      'rejected',
      `❌ تم رفض كافة الساعات الإضافية المعلقة (-${totalPendingOtHours.toFixed(2)} س) بنجاح`
    );
    const proceedWithRejection = async () => {
      if (showConfirm) {
        const isConfirmed = await showConfirm({
          title: 'رفض كافة الساعات الإضافية المعلقة',
          message: `هل تريد رفض جميع الساعات الإضافية المعلقة (${totalPendingOtHours.toFixed(2)} ساعة) لـ ${pendingPunches.length} وردية للموظف (${employee.name}) واستبعادها من الحساب المالي؟`,
          confirmText: 'تأكيد ورفض الكل',
          cancelText: 'إلغاء',
          type: 'danger',
          icon: '🚫'
        });
        if (!isConfirmed) return;
      }
      await performRejectAll();
    };
    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: `رفض كافة الساعات الإضافية للموظف (${employee.name})`,
        actionDetails: `إجمالي الساعات المعلقة المراد رفضها: ${totalPendingOtHours.toFixed(2)} س`,
        onExecute: proceedWithRejection
      });
    } else {
      await proceedWithRejection();
    }
  }, [monthPunches, stateWithPartition, showToast, executeOvertimeDecision, totalPendingOtHours, showConfirm, employee.name, executeWithOwnerGuard]);

  const handleReassignOperationalDate = useCallback(async (punch, dayDelta = 1) => {
    if (!punch || !punch.id || !employee?.id) return;
    const origDate = String(punch.date || '').slice(0, 10);
    if (!origDate) return;

    let targetDate = origDate;
    if (dayDelta < 0 && punch.actualPunchDate) {
      targetDate = String(punch.actualPunchDate).slice(0, 10);
    } else {
      const dt = new Date(`${origDate}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + dayDelta);
      targetDate = dt.toISOString().slice(0, 10);
    }
    if (!targetDate || targetDate === origDate) return;

    const performReassign = async () => {
      const nowIso = new Date().toISOString();
      const targetBranchId = punch.branchId || employee.branchId || '';
      const actualOriginDate = String(punch.actualPunchDate || origDate).slice(0, 10);
      const daySched = getEmployeeDaySchedule(employee.id, targetDate, stateWithPartition, targetBranchId);
      const isOffDay = Boolean(daySched && !daySched.isPreHire && !daySched.isNoShift && (daySched.isOff || daySched.type === 'off' || daySched.isRestInTargetBranch));
      const metricsAfter = getShiftHoursMetrics({
        ...punch,
        date: targetDate,
        actualPunchDate: actualOriginDate,
        scheduledHours: (!isOffDay && daySched?.hours > 0) ? daySched.hours : punch.scheduledHours,
        scheduledStart: (!isOffDay && daySched?.start) ? daySched.start : undefined,
        scheduledEnd: (!isOffDay && daySched?.end) ? daySched.end : undefined
      }, stateWithPartition);

      const mutationId = createClientMutationId('reassign');
      const shiftPatch = stampShiftDecision({
        ...punch,
        id: String(punch.id),
        date: targetDate,
        actualPunchDate: actualOriginDate,
        isEarlyOvernightIn: targetDate > actualOriginDate,
        manualReassignedDate: true,
        autoReconciledToNextDay: false,
        scheduledStart: (!isOffDay && daySched?.start) ? daySched.start : undefined,
        scheduledEnd: (!isOffDay && daySched?.end) ? daySched.end : undefined,
        scheduledHours: isOffDay ? 0 : (daySched?.hours > 0 ? daySched.hours : (punch.scheduledHours || 8)),
        regularHours: isOffDay ? 0 : metricsAfter.regularHours,
        overtimeHours: metricsAfter.overtimeHours,
        isScheduledOffDay: isOffDay,
        isWorkOnOffDay: isOffDay,
        notes: `${punch.notes ? `${punch.notes} | ` : ''}[📅 ترحيل التاريخ التشغيلي: ${origDate} ➔ ${targetDate} (تاريخ البصمة الفعلي: ${actualOriginDate})]`,
        note: `${punch.note ? `${punch.note} | ` : ''}[📅 ترحيل التاريخ التشغيلي: ${origDate} ➔ ${targetDate}]`,
        editedAt: nowIso
      }, punch, { isManual: true, nowIso, mutationId });

      const { updatedState: reconPreview } = reconcileEmployeeScheduleOrPunchChange({
        employeeId: employee.id,
        changedDates: [origDate, targetDate],
        state: {
          ...stateWithPartition,
          shifts: (stateWithPartition.shifts || []).map((s) => (String(s.id) === String(punch.id) ? shiftPatch : s))
        },
        options: { reason: `ترحيل التاريخ التشغيلي (${origDate} ➔ ${targetDate})`, clearPenaltiesOnChangedDates: true }
      });

      const empIdStr = String(employee.id || '');
      const empCodeStr = employee.code ? String(employee.code) : '';
      const incDeltas = (reconPreview.lateIncidents || []).filter((i) =>
        i && (String(i.employeeId) === empIdStr || (empCodeStr && String(i.employeeCode) === empCodeStr))
      );

      const mutRes = await dispatchAtomicShiftMutation({
        setState,
        showToast,
        onSyncStatusChange: handleSyncStatusUpdate,
        mutatePayload: {
          action: 'UPSERT_SHIFT',
          employeeId: employee.id,
          employeeCode: employee.code || '',
          shiftId: String(punch.id),
          previousDate: origDate,
          date: targetDate,
          shiftPatch,
          expectedRevision: punch.decisionRevision ?? null,
          updatedIncidentsDelta: incDeltas,
          clientMutationId: mutationId
        },
        applyOptimisticState: (prev) => ({
          ...prev,
          shifts: (prev.shifts || []).map((s) => (String(s.id) === String(punch.id) ? { ...s, ...shiftPatch } : s)),
          lateIncidents: (prev.lateIncidents || []).map((i) => {
            const match = incDeltas.find((di) => di && String(di.id) === String(i?.id));
            return match || i;
          })
        })
      });

      if (mutRes.ok) {
        showToast?.(`📅 تم ترحيل التاريخ التشغيلي للوردية بنجاح: ${origDate} ➔ ${targetDate} (البصمة الفعلية: ${actualOriginDate})`);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditPastShifts',
        actionTitle: `ترحيل التاريخ التشغيلي لوردية (${employee.name})`,
        actionDetails: `نقل الوردية من ${origDate} إلى ${targetDate} (${punch.timeIn} → ${punch.timeOut})`,
        onExecute: performReassign
      });
    } else {
      await performReassign();
    }
  }, [employee, stateWithPartition, setState, showToast, handleSyncStatusUpdate, executeWithOwnerGuard]);

  // ⚡ التحضير المسبق لنماذج عرض الصفوف (Pre-computed Row ViewModels) مرة واحدة داخل useMemo بدلاً من الـ Render
  const sameDayMetaMap = useMemo(() => {
    return computeSameDayAndCrossBranchMeta(monthPunches, empPartition?.branchesByKey || null);
  }, [monthPunches, empPartition]);

  const rowVMByKey = useMemo(() => {
    const map = new Map();
    if (!empPartition || !stateWithPartition) return map;
    for (let i = 0; i < displayedTimeline.length; i++) {
      const item = displayedTimeline[i];
      if (!item || (item.recordType && item.recordType !== 'shift')) continue;
      const vmKey = String(item.id || `${item.date}_${item.timeIn || ''}_${i}`);
      map.set(vmKey, buildShiftRowViewModel(item, {
        partition: empPartition,
        stateWithPartition,
        employee,
        getBranchRate,
        sameDayMetaMap
      }));
    }
    return map;
  }, [displayedTimeline, empPartition, stateWithPartition, employee, getBranchRate, sameDayMetaMap]);

  // تقسيم الفروع المحسوب مسبقاً للعرض متعدد الفروع بدون أي Reduce أثناء الـ JSX Render
  const branchPanelsData = useMemo(() => {
    if (!isMultiBranch) return [];
    const branchesList = state.branches || [];
    return employeeBranchesList
      .filter((bd) => selectedBranchFilter === 'all' || String(bd.branchId) === String(selectedBranchFilter))
      .map((bd) => {
        const bId = bd.branchId;
        const bObj = empPartition?.branchesByKey?.get(String(bId)) || branchesList.find((b) => isBranchMatch(bId, b));
        const bName = bObj ? bObj.name : (bd.branchName || `فرع ${bId}`);
        const targetB = bObj || { id: bId, branchId: bId, name: bd.branchName };

        const bPunches = monthPunches.filter((p) => {
          const isMatch = isBranchMatch(p.branchId, targetB) || (p.branchName && bObj?.name && p.branchName.trim() === bObj.name.trim());
          if (isMatch) return true;
          if (!p.branchId && !p.branchName) return isBranchMatch(employeeBranchesList[0]?.branchId, targetB);
          return false;
        });

        const bTimeline = displayedTimeline.filter((p) => {
          if (p.recordType === 'off_day') {
            if (p.isOtherBranchShift) return true;
            if (p.branchId) return isBranchMatch(p.branchId, targetB) || (p.branchName && bObj?.name && p.branchName.trim() === bObj.name.trim());
            return true;
          }
          if (p.recordType === 'missing_shift') {
            if (p.branchId) return isBranchMatch(p.branchId, targetB) || (p.branchName && bObj?.name && p.branchName.trim() === bObj.name.trim());
            return true;
          }
          if (p.recordType === 'leave') {
            if (p.branchId === 'all') return true;
            if (p.branchId) return isBranchMatch(p.branchId, targetB) || (p.branchName && bObj?.name && p.branchName.trim() === bObj.name.trim());
            return isBranchMatch(employeeBranchesList[0]?.branchId, targetB);
          }
          const isMatch = isBranchMatch(p.branchId, targetB) || (p.branchName && bObj?.name && p.branchName.trim() === bObj.name.trim());
          if (isMatch) return true;
          if (!p.branchId && !p.branchName) return isBranchMatch(employeeBranchesList[0]?.branchId, targetB);
          return false;
        });

        let bTotalBreakNum = 0;
        let bTotalApprovedOt = 0;
        let bTotalPendingOt = 0;
        let bTotalRegHours = 0;
        let bShiftsEarned = 0;
        for (const p of bPunches) {
          bTotalBreakNum += parseFloat(p.breakHours) || 0;
          const m = getShiftHoursMetrics(p, stateWithPartition);
          if (m.isOvertimeApproved) bTotalApprovedOt += m.overtimeHours;
          if (m.overtimeStatus === 'pending') bTotalPendingOt += m.overtimeHours;
          bTotalRegHours += getEffectiveShiftHours(p, stateWithPartition) || 0;
          const isRej = p.isRejectedPhoto || p.status === 'rejected_photo' || (typeof p.statusLabel === 'string' && p.statusLabel.includes('رفض الصورة'));
          if (!isRej) {
            bShiftsEarned += m.payableHours * getBranchRate(bId, p.date);
          }
        }

        const bPaidLeaves = bTimeline.filter((p) => p.recordType === 'leave' && !p.isUnpaid && (parseFloat(p.hours || p.regularHours || p.payableHours) > 0));
        const bPaidLeaveHours = bPaidLeaves.reduce((acc, p) => acc + (parseFloat(p.hours || p.regularHours || p.payableHours) || 0), 0);
        const bPaidLeaveEarnings = bPaidLeaves.reduce((acc, p) => acc + ((parseFloat(p.hours || p.regularHours || p.payableHours) || 0) * getBranchRate(bId, p.date)), 0);
        const bEffectiveRegHours = bTotalRegHours + bPaidLeaveHours;

        const bRowVMs = new Map();
        bTimeline.forEach((item, idx) => {
          if (!item || (item.recordType && item.recordType !== 'shift')) return;
          const k = String(item.id || `${item.date}_${item.timeIn || ''}_${idx}`);
          bRowVMs.set(k, buildShiftRowViewModel(item, {
            partition: empPartition,
            stateWithPartition,
            employee,
            getBranchRate,
            branchObjOverride: bd,
            sameDayMetaMap
          }));
        });

        return {
          bd,
          bId,
          bName,
          bPunches,
          bTimeline,
          bRowVMs,
          bShiftsCount: bPunches.length,
          bTotalBreak: bTotalBreakNum.toFixed(2),
          bTotalApprovedOt,
          bTotalPendingOt,
          bTotalRegHours,
          bPaidLeaveDaysCount: bPaidLeaves.length,
          bPaidLeaveHours,
          bPaidLeaveEarnings,
          bEffectiveRegHours,
          bEffectiveTotalWork: (bEffectiveRegHours + bTotalApprovedOt).toFixed(2),
          bTotalEarned: (bShiftsEarned + bPaidLeaveEarnings).toFixed(2)
        };
      });
  }, [isMultiBranch, state.branches, employeeBranchesList, selectedBranchFilter, empPartition, monthPunches, displayedTimeline, stateWithPartition, employee, getBranchRate, sameDayMetaMap]);

  const branchPunchCountsMap = useMemo(() => {
    const counts = new Map();
    if (!isMultiBranch) return counts;
    for (const bd of employeeBranchesList) {
      const bObj = { id: bd.branchId, branchId: bd.branchId };
      const c = monthPunches.filter((p) => isBranchMatch(p.branchId, bObj) || (p.branchName && bd.branchName && p.branchName.trim() === bd.branchName.trim())).length;
      counts.set(String(bd.branchId), c);
    }
    return counts;
  }, [isMultiBranch, employeeBranchesList, monthPunches]);

  const visibleSingleTimeline = useMemo(() => {
    if (isMultiBranch) return [];
    return displayedTimeline.slice(0, visibleRowsLimit);
  }, [isMultiBranch, displayedTimeline, visibleRowsLimit]);


  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div className="modal-content card" style={{ maxWidth: '1200px', width: '96%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{
          position: 'sticky',
          top: '-28px',
          zIndex: 30,
          background: 'var(--surface, #ffffff)',
          paddingTop: '6px',
          paddingBottom: '12px',
          marginBottom: '16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          borderBottom: '1px solid var(--border, #e2e8f0)'
        }}>
          <div>
            <h3 style={{ margin: 0, color: '#0d9488', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              📋 سجل البصمات والورديات — {employee.name} (كود: {employee.code})
              <span style={{ background: manualCount > 0 ? '#fef3c7' : '#f1f5f9', color: manualCount > 0 ? '#b45309' : '#64748b', border: '1px solid ' + (manualCount > 0 ? '#fcd34d' : '#e2e8f0'), padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 800 }}>
                🖐️ بصمات يدوية هذا الشهر: {manualCount}
              </span>
              {syncStatusBadge?.status && syncStatusBadge.status !== 'idle' && (
                <span
                  style={{
                    background:
                      syncStatusBadge.status === 'syncing'
                        ? '#e0f2fe'
                        : syncStatusBadge.status === 'synced'
                          ? '#dcfce7'
                          : syncStatusBadge.status === 'queued'
                            ? '#fef3c7'
                            : '#fee2e2',
                    color:
                      syncStatusBadge.status === 'syncing'
                        ? '#0369a1'
                        : syncStatusBadge.status === 'synced'
                          ? '#15803d'
                          : syncStatusBadge.status === 'queued'
                            ? '#b45309'
                            : '#b91c1c',
                    border:
                      '1px solid ' +
                      (syncStatusBadge.status === 'syncing'
                        ? '#bae6fd'
                        : syncStatusBadge.status === 'synced'
                          ? '#bbf7d0'
                          : syncStatusBadge.status === 'queued'
                            ? '#fde68a'
                            : '#fecaca'),
                    padding: '3px 10px',
                    borderRadius: '12px',
                    fontSize: '11.5px',
                    fontWeight: 800
                  }}
                >
                  {syncStatusBadge.status === 'syncing' && '⏳ '}
                  {syncStatusBadge.status === 'synced' && '☁️ '}
                  {syncStatusBadge.status === 'queued' && '💾 '}
                  {syncStatusBadge.status === 'error' && '⚠️ '}
                  {syncStatusBadge.message || (
                    syncStatusBadge.status === 'syncing'
                      ? 'جاري الحفظ الفوري...'
                      : syncStatusBadge.status === 'synced'
                        ? 'محفوظ ومؤمّن'
                        : syncStatusBadge.status === 'queued'
                          ? 'محفوظ محلياً (بانتظار الاتصال)'
                          : 'تعذر الحفظ'
                  )}
                </span>
              )}
            </h3>
            <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
              {isMultiBranch ? `الفروع: ${employeeBranchName}` : `الفرع: ${employeeBranchName}`} | المسمى الوظيفي: {employee.jobTitle} {periodLabel ? ` • (${periodLabel})` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {totalPendingOtHours > 0 && (
              <>
                <button
                  className="btn btn-success"
                  onClick={handleApproveAllPendingOvertime}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    padding: '6px 14px',
                    background: 'linear-gradient(135deg, #15803d, #16a34a)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)'
                  }}
                  title="اعتماد كافة الساعات الإضافية المعلقة للموظف في هذا الشهر دفعة واحدة"
                >
                  ⭐ اعتماد الساعات الإضافية المعلقة ({totalPendingOtHours.toFixed(2)} س)
                </button>
                <button
                  className="btn btn-danger"
                  onClick={handleRejectAllPendingOvertime}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    padding: '6px 14px',
                    background: 'linear-gradient(135deg, #ef4444, #dc2626)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(239, 68, 68, 0.25)'
                  }}
                  title="رفض كافة الساعات الإضافية المعلقة للموظف في هذا الشهر دفعة واحدة"
                >
                  🚫 رفض الساعات الإضافية المعلقة ({totalPendingOtHours.toFixed(2)} س)
                </button>
              </>
            )}
            <button
              className="btn btn-outline"
              onClick={handleSyncAndRecalculateWithRoster}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12.5px',
                padding: '6px 14px',
                background: '#f8fafc',
                color: '#0284c7',
                border: '1.5px solid #0284c7',
                borderRadius: '8px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
              title="إعادة فحص واحتساب بصمات الموظف لهذا الشهر ومطابقتها مع الجدول الشهري وتحديث الساعات الإضافية وإسقاط أي جزاءات تأخير ملغاة"
            >
              ⚡ مطابقة وإعادة احتساب مع الجدول الشهري
            </button>
            <button
              className="btn btn-start"
              onClick={() => handleOpenAddPunch()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12.5px',
                padding: '6px 14px',
                background: '#0d9488',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              ➕ تسجيل بصمة يدوية للموظف
            </button>
            <button
              className="btn btn-ghost modal-close-btn attendance-punches-close-btn"
              data-action="close"
              aria-label="إغلاق النافذة"
              onClick={onClose}
            >
              ✕ إغلاق
            </button>
          </div>
        </div>

        {/* ── Modal Month & Cycle Navigation Bar ── */}
        <div style={{
          background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
          border: '1.5px solid #a7f3d0',
          borderRadius: '12px',
          padding: '10px 16px',
          marginBottom: '16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', background: '#fff', border: '1px solid #10b981', borderRadius: '8px', padding: '2px', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
              <button
                type="button"
                onClick={handleModalPrevMonth}
                title="الشهر السابق"
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: '5px 12px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                  fontSize: '12.5px',
                  color: '#065f46',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                ◀ الشهر السابق
              </button>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '0 6px', borderRight: '1px solid #e2e8f0', borderLeft: '1px solid #e2e8f0' }}>
                <span style={{ fontSize: '14px' }}>📅</span>
                <input
                  type="month"
                  value={modalMonth}
                  onChange={(e) => handleModalMonthChange(e.target.value)}
                  style={{
                    border: 'none',
                    outline: 'none',
                    fontSize: '13px',
                    fontWeight: 800,
                    color: '#065f46',
                    cursor: 'pointer',
                    background: 'transparent',
                    padding: '0 4px'
                  }}
                />
              </div>
              <button
                type="button"
                onClick={handleModalNextMonth}
                title="الشهر التالي"
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: '5px 12px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                  fontSize: '12.5px',
                  color: '#065f46',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                الشهر التالي ▶
              </button>
            </div>

            <button
              type="button"
              onClick={handleModalCurrentCycle}
              style={{
                background: (modalMonth === autoActiveCycle && modalFilterMode === 'month') ? '#059669' : '#fff',
                color: (modalMonth === autoActiveCycle && modalFilterMode === 'month') ? '#fff' : '#059669',
                border: '1.5px solid #059669',
                padding: '5px 12px',
                borderRadius: '8px',
                fontWeight: 800,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px'
              }}
              title="العودة إلى دورة الرواتب الحالية"
            >
              <span>🎯</span>
              <span>الدورة الحالية</span>
            </button>

            <button
              type="button"
              onClick={handleModalToggleAll}
              style={{
                background: modalFilterMode === 'all' ? '#7c3aed' : '#fff',
                color: modalFilterMode === 'all' ? '#fff' : '#7c3aed',
                border: '1.5px solid #7c3aed',
                padding: '5px 12px',
                borderRadius: '8px',
                fontWeight: 800,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px'
              }}
              title="عرض كافة بصمات الموظف المسجلة على الإطلاق بدون تقييد بالشهر"
            >
              <span>🌐</span>
              <span>{modalFilterMode === 'all' ? 'عرض الكل (نشط)' : 'كافة البصمات (الكل)'}</span>
            </button>
          </div>

          <div style={{
            background: modalFilterMode === 'all' ? '#ede9fe' : '#d1fae5',
            color: modalFilterMode === 'all' ? '#5b21b6' : '#065f46',
            border: `1px solid ${modalFilterMode === 'all' ? '#ddd6fe' : '#a7f3d0'}`,
            padding: '5px 14px',
            borderRadius: '8px',
            fontSize: '12.5px',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            <span>{modalFilterMode === 'all' ? '🌐' : '🗓️'}</span>
            <span>{periodLabel}</span>
            <span style={{ background: '#059669', color: '#fff', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', marginRight: '6px' }}>
              {monthPunches.length} وردية
            </span>
            {(isPendingModalPeriod || isLoadingHistorical) && (
              <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                ⏳ {isLoadingHistorical ? 'جلب أرشيف...' : 'تحديث...'}
              </span>
            )}
          </div>
        </div>

        {isCurrentModalCycleFrozen && (
          <div style={{
            background: '#fffbeb',
            border: '1.5px solid #f59e0b',
            borderRadius: '10px',
            padding: '10px 14px',
            marginBottom: '14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            color: '#92400e',
            fontSize: '12.5px',
            fontWeight: 700
          }}>
            <span>
              🔒 دورة شهر <strong>{modalMonth}</strong> مجمدة محاسبياً — التعديلات الإدارية واعتماد/رفض الإضافي مقيد على الخادم لصلاحية المالك فقط.
            </span>
            <span style={{ background: '#fef3c7', border: '1px solid #fcd34d', padding: '2px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 800 }}>
              حماية الدورة المجمدة مفعّلة
            </span>
          </div>
        )}

        {!isHydrated ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: '#0d9488', fontWeight: 600 }}>
            <div className="spinner" style={{ margin: '0 auto 12px auto' }}></div>
            <span>جاري تجهيز سجل البصمات والورديات...</span>
          </div>
        ) : (
          <>
            {showLiveBanner && (
              <div style={{ background: '#ecfdf5', border: '1.5px solid #10b981', borderRadius: '12px', padding: '14px 18px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', boxShadow: '0 4px 12px rgba(16, 185, 129, 0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <span style={{ fontSize: '26px' }}>🟢</span>
                  <div>
                    <strong style={{ color: '#065f46', fontSize: '15px' }}>
                      {livePunch?.isOvernight
                        ? 'الموظف على رأس العمل حالياً 🌙 (وردية ليلية عابرة لمنتصف الليل)'
                        : livePunch
                          ? 'الموظف على رأس العمل حالياً (حضور حي نشط)'
                          : 'توجد وردية مفتوحة للموظف بانتظار إنهاء الانصراف'}
                    </strong>
                    <div style={{ fontSize: '13px', color: '#047857', marginTop: '3px' }}>
                      {livePunch?.isOvernight && (
                        <span style={{ background: '#047857', color: '#fff', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 800, marginLeft: '6px', display: 'inline-block' }}>
                          🌙 وردية ليلية بدأت أمس
                        </span>
                      )}
                      تاريخ البدء: <strong>{(livePunch || unclosedLiveShift)?.date}</strong> | وقت الدخول: <strong>{(livePunch || unclosedLiveShift)?.timeIn}</strong>
                      {livePunch ? ` | المنقضي حتى الآن: ${activeElapsedHours} ساعة` : ' | الحالة: قيد العمل الآن'}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {(() => {
                    const liveObj = livePunch || unclosedLiveShift;
                    const meth = getPunchMethodDetails(liveObj);
                    return (
                      <span style={{
                        background: meth.bg,
                        color: meth.color,
                        border: `1px solid ${meth.border}`,
                        padding: '5px 14px',
                        borderRadius: '20px',
                        fontWeight: '800',
                        fontSize: '12px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                      }}>
                        <span>{meth.icon}</span>
                        <span>{meth.label}</span>
                        {meth.subText && (
                          <span style={{ fontSize: '10.5px', opacity: 0.85, borderRight: `1px solid ${meth.border}`, paddingRight: '6px', marginRight: '2px' }}>
                            {meth.subText}
                          </span>
                        )}
                      </span>
                    );
                  })()}
                  <button
                    className="btn btn-stop"
                    style={{
                      padding: '7px 16px',
                      fontSize: '12.5px',
                      fontWeight: 'bold',
                      background: '#dc2626',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '8px',
                      cursor: isStoppingShift ? 'not-allowed' : 'pointer',
                      opacity: isStoppingShift ? 0.6 : 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                    disabled={isStoppingShift}
                    onClick={handleStopLiveShift}
                  >
                    {isStoppingShift ? 'جاري الإنهاء...' : '⏹ إنهاء الوردية الآن'}
                  </button>
                </div>
              </div>
            )}

            {showLeaveBanner && (
              <div style={{ background: '#f0f9ff', border: '1.5px solid #0284c7', borderRadius: '12px', padding: '14px 18px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', boxShadow: '0 4px 12px rgba(2, 132, 199, 0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <span style={{ fontSize: '26px' }}>🏖️</span>
                  <div>
                    <strong style={{ color: '#0369a1', fontSize: '15px' }}>
                      الموظف في إجازة معتمدة رسمية ({approvedLeaveToday.leaveType === 'unpaid' ? 'إجازة بدون أجر' : approvedLeaveToday.leaveType === 'sick' ? 'إجازة مرضية' : 'إجازة سنوية'})
                    </strong>
                    <div style={{ fontSize: '13px', color: '#0284c7', marginTop: '3px' }}>
                      فترة الإجازة: من <strong dir="ltr">{toCleanDateOnly(approvedLeaveToday.startDate)}</strong> إلى <strong dir="ltr">{toCleanDateOnly(approvedLeaveToday.endDate || approvedLeaveToday.startDate)}</strong> ({calculateInclusiveLeaveDays(approvedLeaveToday.startDate, approvedLeaveToday.endDate || approvedLeaveToday.startDate)} يوم) | الحالة: معتمدة ومسجلة بالنظام
                    </div>
                  </div>
                </div>
                <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #7dd3fc', padding: '5px 14px', borderRadius: '20px', fontWeight: '800', fontSize: '12px' }}>
                  🏖️ في إجازة معتمدة
                </span>
              </div>
            )}

            {showPastUnclosedBanner && (
              <div style={{ background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: '12px', padding: '14px 18px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', boxShadow: '0 4px 12px rgba(245, 158, 11, 0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <span style={{ fontSize: '26px' }}>⚠️</span>
                  <div>
                    <strong style={{ color: '#b45309', fontSize: '15px' }}>
                      توجد وردية سابقة غير مغلقة لم يتم تسجيل انصراف لها
                    </strong>
                    <div style={{ fontSize: '13px', color: '#92400e', marginTop: '3px' }}>
                      تاريخ البدء: <strong>{unclosedPastShift.date}</strong> | وقت الدخول: <strong>{unclosedPastShift.timeIn}</strong> | الحالة: معلقة (سابقة)
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    className="btn btn-warning"
                    style={{ padding: '7px 16px', fontSize: '12.5px', background: '#d97706', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 800, cursor: isStoppingShift ? 'not-allowed' : 'pointer' }}
                    disabled={isStoppingShift}
                    onClick={() => handleStopShiftForRow(unclosedPastShift)}
                  >
                    {isStoppingShift ? 'جاري الإغلاق...' : '⏹ إغلاق الوردية السابقة'}
                  </button>
                  <button
                    className="del-btn"
                    style={{ padding: '7px 14px', fontSize: '12.5px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 800, cursor: 'pointer' }}
                    onClick={() => handleDeletePunch(unclosedPastShift)}
                  >
                    🗑️ حذف السجل غير المكتمل
                  </button>
                </div>
              </div>
            )}

            {/* ── شريط صحة تطابق الجدول الشهري والواقع (Roster-vs-Attendance Health Strip) ── */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              padding: '9px 14px',
              background: '#f8fafc',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              marginBottom: '12px',
              fontSize: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 800, color: '#0f172a' }}>🩺 مطابقة الجدول والبصمات:</span>
                <button
                  type="button"
                  onClick={() => setTimelineFilter(timelineFilter === 'rest_work' ? 'all' : 'rest_work')}
                  style={{
                    padding: '3px 10px',
                    borderRadius: '16px',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: (timelineCounts.restDayWorkShifts || 0) > 0 ? (timelineFilter === 'rest_work' ? '#dc2626' : '#fef2f2') : '#f1f5f9',
                    color: (timelineCounts.restDayWorkShifts || 0) > 0 ? (timelineFilter === 'rest_work' ? '#ffffff' : '#b91c1c') : '#64748b',
                    border: `1px solid ${(timelineCounts.restDayWorkShifts || 0) > 0 ? '#fca5a5' : '#cbd5e1'}`
                  }}
                  title="تصفية وعرض كافة الورديات التي تمت خلال أيام الراحة الأسبوعية المجدولة لكل فرع"
                >
                  ⚡ عمل في أيام الراحة: {timelineCounts.restDayWorkShifts || 0}
                </button>
                <span style={{
                  padding: '3px 10px',
                  borderRadius: '16px',
                  fontSize: '11.5px',
                  fontWeight: 800,
                  background: totalPendingOtHours > 0 ? '#fffbeb' : '#f1f5f9',
                  color: totalPendingOtHours > 0 ? '#b45309' : '#64748b',
                  border: `1px solid ${totalPendingOtHours > 0 ? '#fde68a' : '#cbd5e1'}`
                }}>
                  ⏳ إضافي معلق: {totalPendingOtHours.toFixed(2)} س
                </span>
              </div>
              {isMultiBranch && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  {employeeBranchesList.map((bd) => {
                    const bIdStr = String(bd.branchId);
                    const hasDedicated = (state?.rosters || []).some((r) =>
                      r &&
                      !r.isUnifiedMaster &&
                      !String(r.id || '').includes('unified') &&
                      (!r.month || String(r.month).slice(0, 7) === String(modalMonth || '').slice(0, 7)) &&
                      (String(r.employeeId) === String(employee.id) || (employee.code && String(r.employeeCode) === String(employee.code))) &&
                      (String(r.branchId || '') === bIdStr || String(r.id || '').includes(`_b_${bIdStr}`))
                    );
                    return (
                      <span
                        key={bIdStr}
                        style={{
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontSize: '11px',
                          fontWeight: 700,
                          background: hasDedicated ? '#f0fdf4' : '#fffbeb',
                          color: hasDedicated ? '#15803d' : '#b45309',
                          border: `1px solid ${hasDedicated ? '#bbf7d0' : '#fde68a'}`
                        }}
                      >
                        {hasDedicated ? '🟢' : '⚠️'} {bd.branchName}: {hasDedicated ? 'جدول مستقل' : 'مستخرج من الموحد'}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── شريط فلاتر الخط الزمني لسجل البصمات (كافة الأيام / ورديات / إجازات / أيام راحة) ── */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '10px',
              padding: '10px 16px',
              background: 'var(--surface-muted, #f8fafc)',
              borderRadius: '12px',
              border: '1.5px solid var(--border)',
              marginBottom: '16px',
              boxShadow: '0 2px 6px rgba(0,0,0,0.02)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text-secondary)' }}>
                  📋 عرض السجل:
                </span>
                <button
                  type="button"
                  onClick={() => setTimelineFilter('all')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '20px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: timelineFilter === 'all' ? 'linear-gradient(135deg, #0d9488, #0f766e)' : '#ffffff',
                    color: timelineFilter === 'all' ? '#ffffff' : '#475569',
                    border: timelineFilter === 'all' ? 'none' : '1px solid #cbd5e1'
                  }}
                  title="عرض أيام الحضور الفعلي والراحة المنقضية بالتسلسل"
                >
                  🌐 كافة أيام الحضور والراحة ({timelineCounts.all})
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineFilter('shifts')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '20px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: timelineFilter === 'shifts' ? 'linear-gradient(135deg, #0284c7, #0369a1)' : '#ffffff',
                    color: timelineFilter === 'shifts' ? '#ffffff' : '#475569',
                    border: timelineFilter === 'shifts' ? 'none' : '1px solid #cbd5e1'
                  }}
                >
                  ⏱️ الورديات الفعلية ({timelineCounts.shifts})
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineFilter('leaves')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '20px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: timelineFilter === 'leaves' ? 'linear-gradient(135deg, #7c3aed, #6d28d9)' : '#ffffff',
                    color: timelineFilter === 'leaves' ? '#ffffff' : '#475569',
                    border: timelineFilter === 'leaves' ? 'none' : '1px solid #cbd5e1'
                  }}
                >
                  🏖️ الإجازات المعتمدة ({timelineCounts.leaves})
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineFilter('off_days')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '20px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: timelineFilter === 'off_days' ? 'linear-gradient(135deg, #b45309, #92400e)' : '#ffffff',
                    color: timelineFilter === 'off_days' ? '#ffffff' : '#475569',
                    border: timelineFilter === 'off_days' ? 'none' : '1px solid #cbd5e1'
                  }}
                >
                  ☕ أيام الراحة ({timelineCounts.offDays})
                </button>
                {(timelineCounts.restDayWorkShifts || 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => setTimelineFilter('rest_work')}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '20px',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: timelineFilter === 'rest_work' ? 'linear-gradient(135deg, #dc2626, #b91c1c)' : '#fef2f2',
                      color: timelineFilter === 'rest_work' ? '#ffffff' : '#b91c1c',
                      border: timelineFilter === 'rest_work' ? 'none' : '1.5px solid #fca5a5'
                    }}
                  >
                    ⚡ عمل في أيام الراحة ({timelineCounts.restDayWorkShifts})
                  </button>
                )}
                {timelineCounts.pastAbsences > 0 && (
                  <button
                    type="button"
                    onClick={() => setTimelineFilter('past_absences')}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '20px',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: timelineFilter === 'past_absences' ? 'linear-gradient(135deg, #ef4444, #dc2626)' : '#fef2f2',
                      color: timelineFilter === 'past_absences' ? '#ffffff' : '#dc2626',
                      border: timelineFilter === 'past_absences' ? 'none' : '1.5px solid #fca5a5'
                    }}
                    title="أيام عمل سابقة انقضت دون تسجيل حضور ودون عذر"
                  >
                    ⚠️ غياب سابق غير مسجل ({timelineCounts.pastAbsences})
                  </button>
                )}
                {timelineCounts.futureDays > 0 && (
                  <button
                    type="button"
                    onClick={() => setTimelineFilter('future_scheduled')}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '20px',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: timelineFilter === 'future_scheduled' ? 'linear-gradient(135deg, #0369a1, #0284c7)' : '#f0f9ff',
                      color: timelineFilter === 'future_scheduled' ? '#ffffff' : '#0369a1',
                      border: timelineFilter === 'future_scheduled' ? 'none' : '1.5px solid #bae6fd'
                    }}
                    title="معاينة جدول الورديات المجدولة للأيام القادمة حتى نهاية الشهر"
                  >
                    🔮 الأيام المتبقية بالدورة ({timelineCounts.futureDays})
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setTimelineSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: '#ffffff',
                    color: '#0d9488',
                    border: '1.5px solid #0d9488',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                  }}
                  title={timelineSortOrder === 'asc' ? 'الترتيب الحالي: بالتسلسل الزمني المتصل من بداية الدورة حتى اليوم. اضغط للفرز التنازلي' : 'الترتيب الحالي: تنازلي من الأحدث إلى الأقدم. اضغط للفرز بالتسلسل'}
                >
                  <span>{timelineSortOrder === 'asc' ? '⬆️ بالتسلسل (من البداية)' : '⬇️ تنازلي (من الأحدث)'}</span>
                </button>

                {attendanceTimeline?.progress?.isCurrentMonth && (
                  <span style={{
                    fontSize: '12px',
                    background: '#ecfdf5',
                    color: '#065f46',
                    border: '1px solid #a7f3d0',
                    padding: '5px 12px',
                    borderRadius: '20px',
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}>
                    <span>📊</span>
                    <span>اليوم {attendanceTimeline.progress.elapsedDays} من {attendanceTimeline.progress.totalDays}</span>
                    <span style={{ opacity: 0.8 }}>(المتبقي: {attendanceTimeline.progress.remainingDays} يوم)</span>
                  </span>
                )}

                <span style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 700 }}>
                  📅 {periodLabel}
                </span>
              </div>
            </div>

            {isMultiBranch ? (
              <div>
                {/* شريط تصفية الفروع للموظف متعدد الفروع / حر */}
                {employeeBranchesList.length > 1 && (
                  <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '10px', marginBottom: '18px', borderBottom: '1.5px solid var(--border)', alignItems: 'center' }}>
                    <span style={{ fontSize: '13px', fontWeight: '800', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                      🏢 تصفية حسب الفرع:
                    </span>
                    <button
                      type="button"
                      style={{
                        padding: '6px 14px',
                        fontSize: '12.5px',
                        borderRadius: '20px',
                        fontWeight: 800,
                        cursor: 'pointer',
                        background: selectedBranchFilter === 'all' ? 'linear-gradient(135deg, #0d9488, #0f766e)' : '#f1f5f9',
                        color: selectedBranchFilter === 'all' ? '#fff' : '#475569',
                        border: selectedBranchFilter === 'all' ? 'none' : '1px solid #cbd5e1'
                      }}
                      onClick={() => setSelectedBranchFilter('all')}
                    >
                      🌐 كافة الفروع ({monthPunches.length})
                    </button>
                    {employeeBranchesList.map(b => {
                      const bPCount = branchPunchCountsMap.get(String(b.branchId)) || 0;
                      const isSelected = selectedBranchFilter === String(b.branchId);
                      let secBadge = '';
                      if (b.isSecondment) {
                        if (b.secStartDate || b.secEndDate) {
                          const sD = b.secStartDate ? b.secStartDate.slice(5) : '';
                          const eD = b.secEndDate ? b.secEndDate.slice(5) : '';
                          secBadge = `(🔄 فرع انتداب${sD || eD ? `: ${sD} ⬅ ${eD || 'مستمر'}` : ''})`;
                        } else {
                          secBadge = '(🔄 فرع انتداب)';
                        }
                      }
                      return (
                        <button
                          key={b.branchId}
                          type="button"
                          style={{
                            padding: '6px 14px',
                            fontSize: '12.5px',
                            borderRadius: '20px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            background: isSelected ? 'linear-gradient(135deg, #0284c7, #0369a1)' : '#f8fafc',
                            color: isSelected ? '#fff' : '#334155',
                            border: isSelected ? 'none' : '1px solid #e2e8f0'
                          }}
                          onClick={() => setSelectedBranchFilter(String(b.branchId))}
                        >
                          {b.isSecondment ? '🔄' : '🏢'} {b.branchName} {secBadge} ({bPCount})
                        </button>
                      );
                    })}
                  </div>
                )}

                {branchPanelsData.map(({
                  bd,
                  bId,
                  bName,
                  bPunches,
                  bTimeline,
                  bRowVMs,
                  bShiftsCount,
                  bTotalBreak,
                  bTotalApprovedOt,
                  bTotalPendingOt,
                  bTotalRegHours,
                  bPaidLeaveDaysCount,
                  bPaidLeaveHours,
                  bPaidLeaveEarnings,
                  bEffectiveRegHours,
                  bEffectiveTotalWork,
                  bTotalEarned
                }) => (
                      <div key={bId} style={{ marginBottom: '24px', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden' }}>
                        <div style={{ background: 'var(--surface-muted)', padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <h4 style={{ margin: 0, color: 'var(--primary-dark)', fontSize: '15px' }}>
                              {bd.isSecondment ? '🔄 سجل فرع انتداب: ' : '🏢 سجل فرع: '} {bName} ({bShiftsCount} وردية فعلية{bPaidLeaveDaysCount > 0 ? ` + ${bPaidLeaveDaysCount} يوم إجازة مدفوعة` : ''})
                            </h4>
                            {bd.isSecondment && (
                              <span className="badge" style={{ background: '#dbeafe', color: '#1e40af', border: '1px solid #93c5fd', fontWeight: 800 }}>
                                🔄 فرع انتداب معتمد
                              </span>
                            )}
                            {bd.secondmentAllowance > 0 && (
                              <span className="badge" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontWeight: 800 }}>
                                🎁 بدل انتداب: {bd.secondmentAllowance} ج.م
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            <span className="badge info">إجمالي ساعات العمل: {bEffectiveTotalWork} س</span>
                            <span className="badge success" style={{ background: '#dcfce7', color: '#15803d', fontWeight: '700', padding: '4px 10px', borderRadius: '8px' }}>
                              إجمالي المستحقات: {bTotalEarned} ج.م
                            </span>
                          </div>
                        </div>

                        <div className="table-responsive">
                          <table className="bylaws-table" style={{ fontSize: '13px', direction: 'rtl', margin: 0 }}>
                            <thead>
                              <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                                <th style={{ textAlign: 'center' }}>#</th>
                                <th>التاريخ</th>
                                <th>اليوم</th>
                                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>نوع السجل / طريقة البصمة</th>
                                <th style={{ textAlign: 'center' }}>وقت الدخول</th>
                                <th style={{ textAlign: 'center' }}>وقت الخروج</th>
                                <th style={{ textAlign: 'center' }}>ساعات البريك</th>
                                <th style={{ textAlign: 'center' }}>صافي ساعات العمل</th>
                                <th style={{ textAlign: 'center' }}>الملاحظات</th>
                                <th style={{ textAlign: 'center' }}>الإجراءات</th>
                              </tr>
                            </thead>
                            <tbody>
                              {bTimeline.length === 0 ? (
                                <tr>
                                  <td colSpan="10" style={{ textAlign: 'center', color: 'var(--muted)', padding: '20px' }}>
                                    لا توجد سجلات مطابقة في هذا الفرع لهذه الفترة.
                                  </td>
                                </tr>
                              ) : (
                                bTimeline.map((p, index) => {
                                  const rowKey = p.id || `${p.recordType || 'shift'}_${p.date}_${index}`;
                                  const vmKey = String(p.id || `${p.date}_${p.timeIn || ''}_${index}`);
                                  const rowVM = (!p.recordType || p.recordType === 'shift') ? (bRowVMs.get(vmKey) || null) : null;
                                  return (
                                    <AttendanceTimelineRow
                                      key={rowKey}
                                      item={p}
                                      index={index}
                                      rowVM={rowVM}
                                      employee={employee}
                                      branchId={bId}
                                      isMultiBranchView={true}
                                      isStoppingShift={isStoppingShift}
                                      isCycleFrozen={isCurrentModalCycleFrozen}
                                      onOpenDetails={setSelectedDayDetails}
                                      onOpenAddPunch={handleOpenAddPunch}
                                      onStopShiftForRow={handleStopShiftForRow}
                                      onOpenEdit={handleOpenEdit}
                                      onDeletePunch={handleDeletePunch}
                                      onApproveAndCalculateShift={handleApproveAndCalculateShift}
                                      onQuickApproveOvertime={handleQuickApproveOvertime}
                                      onQuickRejectOvertime={handleQuickRejectOvertime}
                                      onReassignOperationalDate={handleReassignOperationalDate}
                                    />
                                  );
                                })
                              )}
                            </tbody>
                            {(bPunches.length > 0 || bTimeline.length > 0) && (
                              <tfoot>
                                <tr style={{ background: '#f8fafc', fontWeight: '800', borderTop: '2px solid var(--border)' }}>
                                  <td colSpan="4" style={{ textAlign: 'right', padding: '12px 16px' }}>
                                    الإجمالي ({bShiftsCount} وردية{bPaidLeaveDaysCount > 0 ? ` + ${bPaidLeaveDaysCount} يوم إجازة مدفوعة` : ''})
                                  </td>
                                  <td></td>
                                  <td></td>
                                  <td style={{ textAlign: 'center' }}><span style={{ background: '#fef3c7', color: '#b45309', padding: '4px 8px', borderRadius: '8px' }}>{bTotalBreak} س</span></td>
                                  <td style={{ textAlign: 'center', color: '#0d9488' }}>
                                    <div style={{ fontWeight: '800' }}>{bEffectiveTotalWork} ساعة</div>
                                    <div style={{ fontSize: '11px', color: '#16a34a', fontWeight: 'bold' }}>
                                      ({bEffectiveRegHours.toFixed(2)} س أساسي{bTotalApprovedOt > 0 ? ` + ${bTotalApprovedOt.toFixed(2)} س إضافي معتمد` : ''})
                                    </div>
                                    {bPaidLeaveHours > 0 && (
                                      <div style={{ fontSize: '10px', color: '#047857', fontWeight: 'bold', marginTop: '2px' }}>
                                        (عمل فعلي: {bTotalRegHours.toFixed(2)} س | 🌴 إجازات مدفوعة: {bPaidLeaveDaysCount} يوم - {bPaidLeaveHours.toFixed(2)} س)
                                      </div>
                                    )}
                                    {bTotalPendingOt > 0 && (
                                      <div style={{ fontSize: '10.5px', color: '#b45309', fontWeight: 'bold' }}>
                                        (+{bTotalPendingOt.toFixed(2)} س إضافي قيد المراجعة)
                                      </div>
                                    )}
                                  </td>
                                  <td style={{ textAlign: 'center', color: '#16a34a', fontWeight: '800' }}>
                                    <div>{bTotalEarned} ج.م</div>
                                    {bPaidLeaveEarnings > 0 && (
                                      <div style={{ fontSize: '10px', color: '#047857', fontWeight: 'normal', marginTop: '2px' }}>
                                        (شاملة {bPaidLeaveEarnings.toFixed(2)} ج.م إجازات مدفوعة)
                                      </div>
                                    )}
                                  </td>
                                  <td></td>
                                  <td></td>
                                </tr>
                              </tfoot>
                            )}
                          </table>
                        </div>
                      </div>
                ))}
              </div>
            ) : (
              /* Single branch standard rendering */
              <div className="table-responsive" style={{ border: '1px solid var(--border)', borderRadius: '10px' }}>
                <table className="bylaws-table" style={{ fontSize: '13px', direction: 'rtl', margin: 0 }}>
                  <thead>
                    <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                      <th style={{ textAlign: 'center' }}>#</th>
                      <th>التاريخ</th>
                      <th>اليوم</th>
                      <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>نوع السجل / طريقة البصمة</th>
                      <th style={{ textAlign: 'center' }}>وقت الدخول</th>
                      <th style={{ textAlign: 'center' }}>وقت الخروج</th>
                      <th style={{ textAlign: 'center' }}>ساعات البريك</th>
                      <th style={{ textAlign: 'center' }}>صافي ساعات العمل</th>
                      <th style={{ textAlign: 'center' }}>الملاحظات</th>
                      <th style={{ textAlign: 'center' }}>الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedTimeline.length === 0 ? (
                      <tr>
                        <td colSpan="10" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>
                          لا توجد سجلات مطابقة لهذا الموظف في هذه الفترة.
                        </td>
                      </tr>
                    ) : (
                      visibleSingleTimeline.map((p, index) => {
                        const rowKey = p.id || `${p.recordType || 'shift'}_${p.date}_${index}`;
                        const vmKey = String(p.id || `${p.date}_${p.timeIn || ''}_${index}`);
                        const rowVM = (!p.recordType || p.recordType === 'shift') ? (rowVMByKey.get(vmKey) || null) : null;
                        return (
                          <AttendanceTimelineRow
                            key={rowKey}
                            item={p}
                            index={index}
                            rowVM={rowVM}
                            employee={employee}
                            isMultiBranchView={false}
                            isStoppingShift={isStoppingShift}
                            isCycleFrozen={isCurrentModalCycleFrozen}
                            onOpenDetails={setSelectedDayDetails}
                            onOpenAddPunch={handleOpenAddPunch}
                            onStopShiftForRow={handleStopShiftForRow}
                            onOpenEdit={handleOpenEdit}
                            onDeletePunch={handleDeletePunch}
                            onApproveAndCalculateShift={handleApproveAndCalculateShift}
                            onQuickApproveOvertime={handleQuickApproveOvertime}
                            onQuickRejectOvertime={handleQuickRejectOvertime}
                            onReassignOperationalDate={handleReassignOperationalDate}
                          />
                        );
                      })
                    )}
                  </tbody>

                  {/* Footer Summary Row */}
                  {(monthPunches.length > 0 || (displayedTimeline && displayedTimeline.length > 0)) && (
                    <tfoot>
                      <tr style={{ background: '#f8fafc', fontWeight: '800', borderTop: '2px solid var(--border)' }}>
                        <td colSpan="4" style={{ textAlign: 'right', padding: '12px 16px' }}>
                          الإجمالي ({shiftsCount} وردية{totalPaidLeaveDaysCount > 0 ? ` + ${totalPaidLeaveDaysCount} يوم إجازة مدفوعة` : ''})
                        </td>
                        <td></td>
                        <td></td>
                        <td style={{ textAlign: 'center' }}>
                          <span style={{ background: '#fef3c7', color: '#b45309', padding: '4px 8px', borderRadius: '8px' }}>
                            {totalBreakHours} س
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', color: '#0d9488' }}>
                          <div style={{ fontWeight: '800' }}>{effectiveTotalWorkHours} ساعة</div>
                          <div style={{ fontSize: '11px', color: '#16a34a', fontWeight: 'bold' }}>
                            ({effectiveTotalRegularHours.toFixed(2)} س أساسي{totalApprovedOtHours > 0 ? ` + ${totalApprovedOtHours.toFixed(2)} س إضافي معتمد` : ''})
                          </div>
                          {totalPaidLeaveHours > 0 && (
                            <div style={{ fontSize: '10px', color: '#047857', fontWeight: 'bold', marginTop: '2px' }}>
                              (عمل فعلي: {totalRegularHours.toFixed(2)} س | 🌴 إجازات مدفوعة: {totalPaidLeaveDaysCount} يوم - {totalPaidLeaveHours.toFixed(2)} س)
                            </div>
                          )}
                          {totalPendingOtHours > 0 && (
                            <div style={{ fontSize: '10.5px', color: '#b45309', fontWeight: 'bold' }}>
                              (+{totalPendingOtHours.toFixed(2)} س إضافي قيد المراجعة)
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: 'center', color: '#16a34a', fontWeight: '800' }}>
                          <div>{totalEarned} ج.م</div>
                          {totalPaidLeaveEarnings > 0 && (
                            <div style={{ fontSize: '10px', color: '#047857', fontWeight: 'normal', marginTop: '2px' }}>
                              (شاملة {totalPaidLeaveEarnings.toFixed(2)} ج.م إجازات مدفوعة)
                            </div>
                          )}
                        </td>
                        <td></td>
                        <td></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
                {displayedTimeline.length > visibleRowsLimit && (
                  <div style={{
                    padding: '12px 16px',
                    background: '#f8fafc',
                    borderTop: '1px solid var(--border, #e2e8f0)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px'
                  }}>
                    <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#475569' }}>
                      عرض {visibleSingleTimeline.length} من أصل {displayedTimeline.length} سجل
                    </span>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => setVisibleRowsLimit((prev) => prev + 50)}
                        style={{
                          padding: '5px 14px',
                          fontSize: '12px',
                          fontWeight: 800,
                          borderRadius: '8px',
                          background: '#fff',
                          color: '#0d9488',
                          border: '1.5px solid #0d9488',
                          cursor: 'pointer'
                        }}
                      >
                        عرض المزيد (+50)
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => setVisibleRowsLimit(displayedTimeline.length)}
                        style={{
                          padding: '5px 12px',
                          fontSize: '12px',
                          fontWeight: 800,
                          borderRadius: '8px',
                          color: '#0369a1',
                          border: '1px solid #bae6fd',
                          background: '#f0f9ff',
                          cursor: 'pointer'
                        }}
                      >
                        عرض الكل ({displayedTimeline.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Edit Punch Modal ── */}
            {editingPunch && (
              <div className="modal-backdrop" style={{ zIndex: 1100 }}>
                <div className="modal-content card" style={{ maxWidth: '520px', width: '90%', padding: '24px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <h4 style={{ margin: 0, color: '#0284c7', fontSize: '16px' }}>
                      {isAddingNewPunch ? '➕ تسجيل بصمة يدوية جديدة للموظف' : '✏️ تعديل بصمة ووردية'} — {employee.name}
                    </h4>
                    <button className="btn btn-ghost" onClick={() => { setEditingPunch(null); setIsAddingNewPunch(false); }}>✕</button>
                  </div>

                  <form onSubmit={handleSaveEdit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div className="field">
                      <label>تاريخ البصمة</label>
                      <input
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        required
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div className="field">
                        <label>وقت الحضور (الدخول)</label>
                        <input
                          type="time"
                          value={editTimeIn}
                          onChange={(e) => setEditTimeIn(e.target.value)}
                          required
                        />
                      </div>
                      <div className="field">
                        <label>وقت الانصراف (الخروج)</label>
                        <input
                          type="time"
                          value={editTimeOut}
                          onChange={(e) => setEditTimeOut(e.target.value)}
                          required
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: isMultiBranch ? '1fr 1fr' : '1fr', gap: '12px' }}>
                      <div className="field">
                        <label>ساعات البريك (استراحة)</label>
                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          max="12"
                          value={editBreakHours}
                          onChange={(e) => setEditBreakHours(e.target.value)}
                        />
                        <div style={{ display: 'flex', gap: '4px', marginTop: '6px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => setEditBreakHours('0')}
                            style={{ padding: '2px 6px', fontSize: '10.5px', background: editBreakHours === '0' ? '#0d9488' : '#f1f5f9', color: editBreakHours === '0' ? '#fff' : '#334155', border: '1px solid #cbd5e1', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                          >
                            0 دقيقة
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditBreakHours('0.5')}
                            style={{ padding: '2px 6px', fontSize: '10.5px', background: editBreakHours === '0.5' ? '#0d9488' : '#f1f5f9', color: editBreakHours === '0.5' ? '#fff' : '#334155', border: '1px solid #cbd5e1', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                          >
                            30 د (0.5 س)
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditBreakHours('0.75')}
                            style={{ padding: '2px 6px', fontSize: '10.5px', background: editBreakHours === '0.75' ? '#0d9488' : '#f1f5f9', color: editBreakHours === '0.75' ? '#fff' : '#334155', border: '1px solid #cbd5e1', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                          >
                            45 د (0.75 س)
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditBreakHours('1')}
                            style={{ padding: '2px 6px', fontSize: '10.5px', background: editBreakHours === '1' ? '#0d9488' : '#f1f5f9', color: editBreakHours === '1' ? '#fff' : '#334155', border: '1px solid #cbd5e1', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                          >
                            60 د (1.0 س)
                          </button>
                        </div>
                      </div>

                      {isMultiBranch && (
                        <div className="field">
                          <label>الفرع</label>
                          <select
                            value={editBranchId}
                            onChange={(e) => setEditBranchId(e.target.value)}
                          >
                            <option value="">-- اختر الفرع --</option>
                            {employeeBranchesList.length > 0 ? (
                              employeeBranchesList.map((bd) => (
                                <option key={bd.branchId} value={bd.branchId}>
                                  {bd.branchName || getBranchName(bd.branchId)}
                                </option>
                              ))
                            ) : (
                              (state.branches || []).map((br) => (
                                <option key={br.id} value={br.id}>
                                  {br.name}
                                </option>
                              ))
                            )}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* ── Live Reactive Calculation Card & Options ── */}
                    {editPreviewMetrics && (
                      <div style={{
                        background: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)',
                        border: '1.5px solid #cbd5e1',
                        borderRadius: '12px',
                        padding: '14px 16px',
                        boxShadow: '0 2px 6px rgba(0,0,0,0.04)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '13px', fontWeight: '800', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            ⚡ احتساب الساعات اللحظي
                          </span>
                          {editPreviewMetrics.isOvernight && (
                            <span style={{ fontSize: '11px', fontWeight: '700', background: '#ede9fe', color: '#6d28d9', padding: '2px 8px', borderRadius: '6px', border: '1px solid #ddd6fe' }}>
                              🌙 وردية ليلية (عابرة لمنتصف الليل)
                            </span>
                          )}
                        </div>

                        {/* Metrics Grid */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', textAlign: 'center' }}>
                          <div style={{ background: '#fff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                            <div style={{ fontSize: '11px', color: '#64748b', fontWeight: '600' }}>إجمالي الفعلي</div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: '#0f172a', marginTop: '2px' }}>
                              {editPreviewMetrics.actualWorkedHours.toFixed(2)} س
                            </div>
                          </div>
                          <div style={{ background: '#fff', padding: '8px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                            <div style={{ fontSize: '11px', color: '#64748b', fontWeight: '600' }}>الأساسي المقرر</div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: '#0284c7', marginTop: '2px' }}>
                              {editPreviewMetrics.regularHours.toFixed(2)} س
                            </div>
                          </div>
                          <div style={{ background: editPreviewMetrics.overtimeHours > 0 ? '#ecfdf5' : '#fff', padding: '8px', borderRadius: '8px', border: editPreviewMetrics.overtimeHours > 0 ? '1px solid #a7f3d0' : '1px solid #e2e8f0' }}>
                            <div style={{ fontSize: '11px', color: editPreviewMetrics.overtimeHours > 0 ? '#047857' : '#64748b', fontWeight: '600' }}>الوقت الإضافي</div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: editPreviewMetrics.overtimeHours > 0 ? '#059669' : '#94a3b8', marginTop: '2px' }}>
                              {editPreviewMetrics.overtimeHours > 0 ? `+${editPreviewMetrics.overtimeHours.toFixed(2)} س` : '0.00 س'}
                            </div>
                          </div>
                        </div>

                        {/* Visual Timeline Bar */}
                        {editPreviewMetrics.totalElapsed > 0 && (
                          <div style={{ marginTop: '2px' }}>
                            <div style={{ display: 'flex', height: '10px', borderRadius: '5px', overflow: 'hidden', background: '#e2e8f0' }}>
                              <div
                                style={{
                                  width: `${Math.min(100, (editPreviewMetrics.regularHours / (editPreviewMetrics.totalElapsed || 1)) * 100)}%`,
                                  background: '#0284c7'
                                }}
                                title={`أساسي: ${editPreviewMetrics.regularHours} س`}
                              />
                              {editPreviewMetrics.overtimeHours > 0 && (
                                <div
                                  style={{
                                    width: `${Math.min(100, (editPreviewMetrics.overtimeHours / (editPreviewMetrics.totalElapsed || 1)) * 100)}%`,
                                    background: '#10b981'
                                  }}
                                  title={`إضافي: ${editPreviewMetrics.overtimeHours} س`}
                                />
                              )}
                              {editPreviewMetrics.breakHours > 0 && (
                                <div
                                  style={{
                                    width: `${Math.min(100, (editPreviewMetrics.breakHours / (editPreviewMetrics.totalElapsed || 1)) * 100)}%`,
                                    background: '#f59e0b'
                                  }}
                                  title={`بريك: ${editPreviewMetrics.breakHours} س`}
                                />
                              )}
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#64748b', marginTop: '4px', fontWeight: '700' }}>
                              <span style={{ color: '#0284c7' }}>■ أساسي ({editPreviewMetrics.regularHours.toFixed(2)} س)</span>
                              {editPreviewMetrics.overtimeHours > 0 && (
                                <span style={{ color: '#10b981' }}>■ إضافي (+{editPreviewMetrics.overtimeHours.toFixed(2)} س)</span>
                              )}
                              {editPreviewMetrics.breakHours > 0 && (
                                <span style={{ color: '#f59e0b' }}>■ استراحة ({editPreviewMetrics.breakHours.toFixed(2)} س)</span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Smart Alert Banner when editing punch with prior rejected overtime */}
                        {Boolean(editingPunch && (editingPunch.overtimeStatus === 'rejected' || editingPunch.rejectedOvertime || (typeof editingPunch.statusLabel === 'string' && editingPunch.statusLabel.includes('إضافي مرفوض')))) && (
                          <div style={{
                            background: '#eff6ff',
                            border: '1.5px solid #93c5fd',
                            borderRadius: '10px',
                            padding: '10px 14px',
                            fontSize: '12px',
                            color: '#1e40af',
                            fontWeight: '700',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                          }}>
                            <span style={{ fontSize: '16px' }}>ℹ️</span>
                            <div>
                              <strong>تنبيه الإدارة الذكي:</strong> هذا اليوم كان يحتوي على إضافي مرفوض سابقاً. سيتم الآن فك الرفض تلقائياً، واعتماد الساعات الجديدة إن وُجدت، وتوثيق سجل التعديل بالكامل في ملاحظات اليوم.
                            </div>
                          </div>
                        )}

                        {/* Smart Decoupling & Approval Checkboxes */}
                        <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '700', color: '#0f172a' }}>
                            <input
                              type="checkbox"
                              checked={editApproveOvertime}
                              onChange={(e) => setEditApproveOvertime(e.target.checked)}
                              style={{ width: '16px', height: '16px', accentColor: '#10b981', cursor: 'pointer' }}
                            />
                            <span>اعتماد الساعات الإضافية فوراً في الرواتب {editPreviewMetrics.overtimeHours > 0 ? `(+${editPreviewMetrics.overtimeHours.toFixed(2)} س)` : ''}</span>
                          </label>

                          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '700', color: '#0f172a' }}>
                            <input
                              type="checkbox"
                              checked={editDecouplePriorDayRequests}
                              onChange={(e) => setEditDecouplePriorDayRequests(e.target.checked)}
                              style={{ width: '16px', height: '16px', accentColor: '#0284c7', cursor: 'pointer' }}
                            />
                            <span>فك ارتباط وتطهير أي طلبات أو أذونات سابقة لهذا اليوم (تصفير أي رفض سابق)</span>
                          </label>
                        </div>
                      </div>
                    )}

                    <div className="field">
                      <label>ملاحظات ومبرر التعديل</label>
                      <input
                        type="text"
                        placeholder="سبب تعديل أوقات البصمة..."
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                      />
                    </div>

                    {/* ⚠️ تنبيه التعارض الزمني أو خرق مهلة التنقل بين الفروع */}
                    {liveConflictResult?.hasConflict && (
                      <div style={{
                        background: '#fef2f2',
                        border: '1.5px solid #ef4444',
                        borderRadius: '10px',
                        padding: '12px 14px',
                        fontSize: '12.5px',
                        color: '#991b1b',
                        fontWeight: '700',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '10px',
                        boxShadow: '0 2px 6px rgba(239, 68, 68, 0.1)'
                      }}>
                        <div style={{ flex: 1, lineHeight: '1.5' }}>
                          <div>{liveConflictResult.message}</div>
                          {liveConflictResult.isSameBranch && liveConflictResult.conflictingShift && (
                            <div style={{ marginTop: '8px' }}>
                              <button
                                type="button"
                                style={{
                                  background: '#b45309',
                                  color: '#fff',
                                  border: 'none',
                                  padding: '5px 12px',
                                  borderRadius: '6px',
                                  fontSize: '11.5px',
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '5px'
                                }}
                                onClick={() => {
                                  handleOpenEdit(liveConflictResult.conflictingShift);
                                }}
                              >
                                <span>✏️</span>
                                <span>تعديل الوردية القائمة المذكورة وتحديث مواعيدها مباشرة</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '10px' }}>
                      <button type="button" className="btn btn-ghost" onClick={() => { setEditingPunch(null); setIsAddingNewPunch(false); }}>
                        إلغاء
                      </button>
                      <button
                        type="submit"
                        className="btn btn-start"
                        style={{
                          opacity: liveConflictResult?.hasConflict ? 0.7 : 1,
                          cursor: liveConflictResult?.hasConflict ? 'not-allowed' : 'pointer'
                        }}
                      >
                        {isAddingNewPunch ? '💾 تسجيل واحتساب البصمة' : '💾 حفظ التعديلات'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </>
        )}

        {/* ── Day Details Modal (نافذة تفاصيل اليوم) ── */}
        <DayDetailsModal details={selectedDayDetails} onClose={() => setSelectedDayDetails(null)} />
      </div>
    </div>
  );
}
