import React, { useEffect, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { getEmpDisplayName, arabicWeekday, getRealTodayStr } from '../../utils/formatters';
import { getCycleDateRange, getActivePayrollMonth } from '../../utils/periodEngine';
import { getEmployeeDaySchedule, getDayScheduleFromMap, getResolvedEmployeeRoster, normalizeDateStr, isVariableScheduleProfile, isNoShiftDayItem, isOffDayItem, resolveDayItemType, buildNonWorkingDayItem, mergeBranchDayShiftIntoUnifiedEntry, sanitizeBranchRosterSchedule, splitUnifiedRosterForBranches, inspectMultiBranchRosterIsolation, buildIsolatedBranchRostersForEmployee } from '../../utils/rosterEngine';
import { resolveEffectiveBranchHireDate } from '../../utils/wagePolicyHelper';
import { markRosterMutationStarted, markRosterMutationSettled } from '../../utils/rosterMutationFence';
import { reconcileEmployeeScheduleOrPunchChange } from '../../utils/latePenaltyEngine';
import { apiSaveRosterAtomic } from '../../utils/apiClient';
import { saveStateLocally, broadcastStateChange } from '../../utils/offlineSync';

function getDayShiftInfo(schedule, day, fallbackHours = 8) {
  // If no schedule was provided or empty, do NOT invent fake shifts
  if (!schedule || typeof schedule !== 'object' || Object.keys(schedule).length === 0) {
    return {
      isOff: false,
      isNoShift: false,
      notScheduled: true,
      checkIn: '—',
      checkOut: '—',
      hours: 0
    };
  }

  const possibleKeys = [
    day.label,
    day.key,
    day.label.replace('الإثنين', 'الاثنين'),
    day.label.replace('الاثنين', 'الإثنين'),
    day.label.replace('الأحد', 'الاحد'),
    day.label.replace('الأربعاء', 'الاربعاء')
  ];

  let raw = null;
  for (const k of possibleKeys) {
    if (schedule[k] !== undefined) {
      raw = schedule[k];
      break;
    }
  }

  if (!raw) {
    const normTarget = day.label.replace(/[\u0625\u0623\u0622]/g, 'ا');
    for (const [k, v] of Object.entries(schedule)) {
      if (k.replace(/[\u0625\u0623\u0622]/g, 'ا') === normTarget || String(k).toLowerCase() === day.key.toLowerCase()) {
        raw = v;
        break;
      }
    }
  }

  if (raw && typeof raw === 'object') {
    const isOtherBranch = Boolean(raw.isOtherBranchShift);
    const otherBranchName = raw.otherBranchName || '';
    const otherLabel = raw.label || '';
    const dayType = resolveDayItemType(raw);
    const isNoShift = dayType === 'no_shift';
    const isOff = dayType === 'off';
    const isNonWork = isOff || isNoShift;
    const checkIn = raw.start || raw.checkIn || (isNonWork ? '—' : '08:00');
    const checkOut = raw.end || raw.checkOut || (isNonWork ? '—' : '16:00');
    let hours = raw.hours !== undefined ? raw.hours : (isNonWork ? 0 : fallbackHours);
    return { isOff, isNoShift, isOtherBranch, otherBranchName, otherLabel, notScheduled: false, checkIn, checkOut, hours };
  }

  return {
    isOff: false,
    isNoShift: false,
    notScheduled: true,
    checkIn: '—',
    checkOut: '—',
    hours: 0
  };
}

export default function RosterPreviewModal({
  employee,
  state,
  setState,
  saveState,
  showToast,
  selectedMonth,
  onClose
}) {
  const [viewMode, setViewMode] = useState('calendar'); // 'calendar' | 'weekly'
  const [activeBranchTab, setActiveBranchTab] = useState('all'); // 'all' | branchId string
  const [editingDay, setEditingDay] = useState(null); // { dateStr, dayName, currentShift, branchId, branchName }
  const [editBranchId, setEditBranchId] = useState('');
  const [editType, setEditType] = useState('shift'); // 'shift' | 'off'
  const [editStart, setEditStart] = useState('08:00');
  const [editEnd, setEditEnd] = useState('16:00');
  const [editHours, setEditHours] = useState(8);
  const [editNote, setEditNote] = useState('');
  const [savingDayEdit, setSavingDayEdit] = useState(false);
  const [isolatingBranches, setIsolatingBranches] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (editingDay) {
          setEditingDay(null);
        } else {
          onClose?.();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, editingDay]);

  // Sync employee with latest state
  const currentEmployee = useMemo(() => {
    if (!employee) return null;
    const found = (state?.employees || []).find(
      (e) => String(e.id) === String(employee.id) || (employee.code && String(e.code) === String(employee.code))
    );
    return found || employee;
  }, [state?.employees, employee]);

  const orgSettings = state?.orgSettings || {};
  const activeCycleDefault = useMemo(() => {
    return getActivePayrollMonth(orgSettings);
  }, [orgSettings.payrollPayoutStartDay, orgSettings.payrollPayoutEndDay, orgSettings.payrollPeriodType]);

  const [currentMonth, setCurrentMonth] = useState(() => (
    selectedMonth || activeCycleDefault || (getRealTodayStr ? getRealTodayStr().slice(0, 7) : new Date().toISOString().slice(0, 7))
  ));

  useEffect(() => {
    if (selectedMonth && selectedMonth !== currentMonth) {
      setCurrentMonth(selectedMonth);
    }
  }, [selectedMonth]);

  const activeMonth = currentMonth;

  // Available cycle options for modal dropdown switcher
  const availableCycleOptions = useMemo(() => {
    const baseMonth = activeCycleDefault || getActivePayrollMonth(orgSettings);
    const [y, m] = baseMonth.split('-').map(Number);
    const options = [];
    for (let offset = -3; offset <= 2; offset++) {
      let targetM = m + offset;
      let targetY = y;
      while (targetM < 1) {
        targetM += 12;
        targetY -= 1;
      }
      while (targetM > 12) {
        targetM -= 12;
        targetY += 1;
      }
      const mStr = `${targetY}-${String(targetM).padStart(2, '0')}`;
      const rng = getCycleDateRange(mStr, orgSettings);
      options.push({
        month: mStr,
        label: rng.label || mStr,
        shortLabel: `${rng.startDate} إلى ${rng.endDate}`,
        isCurrent: mStr === baseMonth
      });
    }
    return options;
  }, [activeCycleDefault, orgSettings]);

  // ── الدورة النشطة للرواتب والتشغيل ──
  const cycleRange = useMemo(() => {
    return getCycleDateRange(activeMonth, orgSettings);
  }, [activeMonth, orgSettings]);

  // ── قائمة كافة تواريخ الدورة الشهرية ──
  const cycleDates = useMemo(() => {
    if (!cycleRange?.startDate || !cycleRange?.endDate) return [];
    const list = [];
    let curr = new Date(cycleRange.startDate + 'T00:00:00');
    const end = new Date(cycleRange.endDate + 'T00:00:00');
    while (curr <= end) {
      const y = curr.getFullYear();
      const m = String(curr.getMonth() + 1).padStart(2, '0');
      const d = String(curr.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;
      list.push({
        dateStr,
        dayName: arabicWeekday(dateStr),
        dateFormatted: dateStr
      });
      curr.setDate(curr.getDate() + 1);
    }
    return list;
  }, [cycleRange]);

  // 🏢 فحص تعدد الفروع للموظف
  const isMultiBranch = Boolean(currentEmployee?.branchesDetails && currentEmployee.branchesDetails.length > 1);

  // 🛡️ فحص وتدقيق تاريخ التعيين الرسمي للموظف مع عزل كامل لتاريخ تعيين كل فرع
  const rawHireDate = currentEmployee?.hireDate || currentEmployee?.hiring_date || currentEmployee?.contractStartDate;
  const globalHireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';
  const hireDate = isMultiBranch
    ? (resolveEffectiveBranchHireDate(currentEmployee, activeBranchTab !== 'all' ? activeBranchTab : null) || globalHireDate)
    : globalHireDate;

  // مصفوفة فروع الموظف المعرفة بدقة
  const employeeBranches = useMemo(() => {
    if (!currentEmployee) return [];
    if (isMultiBranch) {
      return currentEmployee.branchesDetails.map((bd) => {
        const bId = String(bd.branchId);
        const bObj = (state?.branches || []).find((b) => String(b.id) === bId || b.name === bId);
        return {
          branchId: bId,
          branchName: bObj?.name || bd.branchName || `فرع ${bId}`,
          workHoursPerDay: bd.workHoursPerDay || currentEmployee.workHoursPerDay || 8,
          schedule: bd.schedule || null
        };
      });
    }
    const singleBId = String(currentEmployee.branchId || currentEmployee.primaryBranchId || '');
    const bObj = (state?.branches || []).find((b) => String(b.id) === singleBId || b.name === singleBId);
    return [{
      branchId: singleBId,
      branchName: currentEmployee.branchName || bObj?.name || 'الفرع الرئيسي',
      workHoursPerDay: currentEmployee.workHoursPerDay || 8,
      schedule: currentEmployee.roster?.schedule || null
    }];
  }, [currentEmployee, state?.branches, isMultiBranch]);

  // ── فحص تداخل الشفتات عبر الفروع للموظف متعدد الفروع عند التعديل ──
  const otherBranchShift = useMemo(() => {
    if (!currentEmployee || !isMultiBranch || !editingDay) return null;
    const currentSelectedBId = String(editBranchId || editingDay.branchId || '');
    const otherB = employeeBranches.find((b) => b.branchId !== currentSelectedBId);
    if (!otherB) return null;
    const oSched = getEmployeeDaySchedule(currentEmployee.id, editingDay.dateStr, state, otherB.branchId);
    if (oSched && oSched.type !== 'off' && !oSched.isOff && oSched.start) {
      return { ...oSched, branchName: otherB.branchName };
    }
    return null;
  }, [isMultiBranch, editingDay, editBranchId, employeeBranches, state, currentEmployee]);

  // ── مراقب العزل والتداخل بين الفروع للموظف متعدد الفروع ──
  const branchIsolationHealth = useMemo(() => {
    if (!currentEmployee || !isMultiBranch) {
      return { isMultiBranch: false, totalBranches: 0, dedicatedCount: 0, items: [], missingBranchIds: [], overlapDates: [], hasIssues: false };
    }
    return inspectMultiBranchRosterIsolation(currentEmployee, state, activeMonth, cycleDates);
  }, [currentEmployee, isMultiBranch, state, activeMonth, cycleDates]);

  // ── ملخص حالة اليوم المختار عبر كافة فروع الموظف متعدد الفروع ──
  const editingDayBranchStatuses = useMemo(() => {
    if (!currentEmployee || !isMultiBranch || !editingDay?.dateStr) return [];
    return employeeBranches.map((b) => {
      const bHire = resolveEffectiveBranchHireDate(currentEmployee, b.branchId);
      if (bHire && editingDay.dateStr < bHire) {
        return { branchId: b.branchId, branchName: b.branchName, kind: 'pre_hire', label: `🔒 خارج التعاقد (من ${bHire})` };
      }
      const s = getEmployeeDaySchedule(currentEmployee.id, editingDay.dateStr, state, b.branchId);
      const t = s ? resolveDayItemType(s) : 'unscheduled';
      if (!s) {
        return { branchId: b.branchId, branchName: b.branchName, kind: 'unscheduled', label: 'غير محدد' };
      }
      if (t === 'no_shift') {
        return { branchId: b.branchId, branchName: b.branchName, kind: 'no_shift', label: '⏸️ ليس له وردية' };
      }
      if (t === 'off') {
        return { branchId: b.branchId, branchName: b.branchName, kind: 'off', label: '🔴 راحة أسبوعية' };
      }
      return { branchId: b.branchId, branchName: b.branchName, kind: 'shift', label: `🟢 ${s.start || '—'}-${s.end || '—'}` };
    });
  }, [currentEmployee, isMultiBranch, editingDay, employeeBranches, state]);

  if (!currentEmployee) return null;

  const empRoster = getResolvedEmployeeRoster(currentEmployee, null, state, activeMonth);
  const hasApprovedRoster = Boolean(
    empRoster &&
    !empRoster.isFallback &&
    empRoster?.status === 'approved' &&
    empRoster?.schedule &&
    Object.keys(empRoster.schedule).length > 0
  );

  const pendingReq = (state?.requests || []).find(
    (req) =>
      (String(req.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(req.employeeCode) === String(currentEmployee.code))) &&
      ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit'].includes(req.type) &&
      ['pending', 'pending_admin', 'pending_branch'].includes(req.status) &&
      (!req.month || req.month === activeMonth || (req.fromDate && req.fromDate <= cycleRange.endDate && req.toDate >= cycleRange.startDate))
  );

  const hasPendingReq = Boolean(pendingReq);
  const singleSchedule = hasApprovedRoster
    ? empRoster.schedule
    : (hasPendingReq ? (pendingReq.schedule || pendingReq.newSchedule || null) : null);

  const daysOfWeek = [
    { key: 'sunday', label: 'الأحد' },
    { key: 'monday', label: 'الإثنين' },
    { key: 'tuesday', label: 'الثلاثاء' },
    { key: 'wednesday', label: 'الأربعاء' },
    { key: 'thursday', label: 'الخميس' },
    { key: 'friday', label: 'الجمعة' },
    { key: 'saturday', label: 'السبت' },
  ];

  // ── حساب دقيق وصارم لفرق الساعات بين موعدي الحضور والانصراف ──
  const calculateHoursBetween = (start, end) => {
    if (!start || !end) return 0;
    const [sH, sM] = String(start).slice(0, 5).split(':').map(Number);
    const [eH, eM] = String(end).slice(0, 5).split(':').map(Number);
    if (isNaN(sH) || isNaN(eH)) return 0;
    const sMins = sH * 60 + (sM || 0);
    const eMins = eH * 60 + (eM || 0);
    if (sMins === eMins) return 0;
    let diff = eMins - sMins;
    if (diff < 0) diff += 24 * 60;
    return Math.round((diff / 60) * 10) / 10;
  };


  // ── فتح نافذة تعديل شفت يوم معين مع دعم الفروع المحددة وتأمين ما قبل التعيين ──
  const handleOpenEditDay = (dateStr, dayName, currentShift, targetBranchId = null) => {
    const resolvedBranchId = String(
      targetBranchId || (activeBranchTab !== 'all' ? activeBranchTab : (employeeBranches[0]?.branchId || currentEmployee.branchId || ''))
    );
    const branchHireDate = isMultiBranch
      ? (resolveEffectiveBranchHireDate(currentEmployee, resolvedBranchId) || hireDate)
      : hireDate;

    // 🛡️ الحصانة المطلقة: منع تعديل أي يوم يقع قبل تاريخ التعيين الرسمي للفرع المحدد
    if (branchHireDate && dateStr < branchHireDate) {
      showToast?.(`⚠️ لا يمكن تعديل هذا اليوم: يقع قبل تاريخ التعيين الرسمي لهذا الفرع (${branchHireDate}) وهو خارج نطاق التعاقد`, 'warning');
      return;
    }

    const dayType = resolveDayItemType(currentShift);
    const isNonWork = dayType !== 'shift';
    const s = currentShift?.start || '08:00';
    const e = currentShift?.end || '16:00';

    const branchObj = employeeBranches.find((b) => b.branchId === resolvedBranchId);
    const bHours = branchObj?.workHoursPerDay || currentEmployee.workHoursPerDay || 8;
    const computedH = (!isNonWork && s && e) ? calculateHoursBetween(s, e) : (isNonWork ? 0 : bHours);

    setSavingDayEdit(false);
    setEditBranchId(resolvedBranchId);
    setEditType(dayType);
    setEditStart(s);
    setEditEnd(e);
    setEditHours(computedH);
    setEditNote(currentShift?.note || '');
    setEditingDay({
      dateStr,
      dayName,
      currentShift,
      branchId: resolvedBranchId,
      branchName: branchObj?.branchName || ''
    });
  };

  // ── حفظ وتثبيت تعديل شفت يوم معين في الروستر المعتمد مع استجابة لحظية فائقة (< 10ms) ودعم تعدد الفروع ──
  const handleSaveDayEdit = async () => {
    if (!editingDay || savingDayEdit) return;
    setSavingDayEdit(true);
    const targetDay = editingDay;
    try {
      const isOff = editType === 'off';
      const isNoShift = editType === 'no_shift';
      const isNonWork = isOff || isNoShift;
      const computedDuration = (!isNonWork && editStart && editEnd) ? calculateHoursBetween(editStart, editEnd) : 0;
      const targetBId = String(editBranchId || targetDay.branchId || employeeBranches[0]?.branchId || currentEmployee.branchId || '');
      const targetBObj = employeeBranches.find((b) => b.branchId === targetBId);
      const targetBName = targetBObj?.branchName || currentEmployee.branchName || '';
      const fallbackHours = targetBObj?.workHoursPerDay || currentEmployee.workHoursPerDay || 8;
      const hoursVal = isNonWork ? 0 : (parseFloat(editHours) || computedDuration || fallbackHours);

      const shiftPayload = isNoShift
        ? {
          ...buildNonWorkingDayItem('no_shift', {
            editedByAdmin: true,
            branchId: targetBId,
            branchName: targetBName,
            note: editNote || 'تعديل إلى ليس له وردية من الإدارة'
          }),
          otherBranchShifts: [],
        }
        : {
          type: isOff ? 'off' : 'shift',
          isOff,
          isNoShift: false,
          start: isOff ? '' : editStart,
          end: isOff ? '' : editEnd,
          hours: hoursVal,
          editedByAdmin: true,
          branchId: targetBId,
          branchName: targetBName,
          note: editNote || 'تعديل شفت مباشر من الإدارة',
          shifts: isOff ? [] : [{
            id: `shift_${targetDay.dateStr}_${targetBId}`,
            shiftIndex: 1,
            start: editStart,
            end: editEnd,
            hours: hoursVal,
            branchId: targetBId,
            branchName: targetBName
          }],
          hasSecondShift: false,
          secondShift: null,
          otherBranchShifts: [],
        otherBranchSecondShift: null,
        isMultiShiftDay: false,
        updatedAt: new Date().toISOString()
      };

      const existingRosters = state?.rosters || [];
      const targetMonthKey = activeMonth || cycleRange.month || targetDay.dateStr.slice(0, 7);

      // البحث عن جدول الفرع المحدد بدون التقاط _unified كبديل خاطئ
      const canonicalBranchRosterId = isMultiBranch
        ? `roster_${currentEmployee.id}_${targetMonthKey}_b_${targetBId}`
        : `roster_${currentEmployee.id}_${targetMonthKey}`;
      const matchingBranchRoster = existingRosters.find((r) =>
        (String(r.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(r.employeeCode) === String(currentEmployee.code))) &&
        (!r.month || r.month === targetMonthKey) &&
        !r.isUnifiedMaster &&
        !(r.id && String(r.id).includes('unified')) &&
        (String(r.id || '') === canonicalBranchRosterId || String(r.branchId || '') === targetBId || (!r.branchId && !isMultiBranch))
      );

      // البحث عن الجدول الرئيسي إن وجد
      const matchingMasterRoster = existingRosters.find((r) =>
        (String(r.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(r.employeeCode) === String(currentEmployee.code))) &&
        (!r.month || r.month === targetMonthKey) &&
        (r.isUnifiedMaster || (r.id && String(r.id).includes('unified')) || !r.branchId)
      );

      let baseBranchSchedule = matchingBranchRoster?.schedule || null;
      if ((!baseBranchSchedule || Object.keys(baseBranchSchedule).length === 0) && isMultiBranch) {
        const resolvedForBranch = getResolvedEmployeeRoster(currentEmployee, targetBId, state, targetMonthKey);
        if (resolvedForBranch?.schedule && Object.keys(resolvedForBranch.schedule).length > 0) {
          baseBranchSchedule = resolvedForBranch.schedule;
        } else if (matchingMasterRoster?.schedule) {
          const splitMatch = splitUnifiedRosterForBranches(matchingMasterRoster.schedule, currentEmployee, state?.branches || [])
            .find((bs) => String(bs.branchId) === targetBId);
          if (splitMatch?.schedule) baseBranchSchedule = splitMatch.schedule;
        }
      }
      const rawUpdatedBranchSchedule = {
        ...(baseBranchSchedule || {}),
        [targetDay.dateStr]: shiftPayload
      };
      const updatedBranchSchedule = isMultiBranch
        ? sanitizeBranchRosterSchedule(rawUpdatedBranchSchedule, targetBId, currentEmployee, state?.branches || [])
        : rawUpdatedBranchSchedule;

      const nowIso = new Date().toISOString();
      const rosterId = canonicalBranchRosterId;
      const updatedBranchRosterObj = {
        ...(matchingBranchRoster || {}),
        id: rosterId,
        employeeId: currentEmployee.id,
        employeeCode: currentEmployee.code || '',
        employeeName: currentEmployee.name || '',
        month: targetMonthKey,
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        isMultiBranch: Boolean(isMultiBranch),
        isUnifiedMaster: false,
        branchId: targetBId,
        branchName: targetBName,
        schedule: updatedBranchSchedule,
        approvedAt: matchingBranchRoster?.approvedAt || nowIso,
        updatedAt: nowIso
      };

      let updatedMasterRosterObj = null;
      if (matchingMasterRoster && matchingMasterRoster.id !== rosterId) {
        const baseMasterSched = matchingMasterRoster.schedule || {};
        const mergedMasterDayEntry = isMultiBranch
          ? mergeBranchDayShiftIntoUnifiedEntry(baseMasterSched[targetDay.dateStr], targetBId, shiftPayload, targetBName)
          : shiftPayload;
        updatedMasterRosterObj = {
          ...matchingMasterRoster,
          schedule: {
            ...baseMasterSched,
            [targetDay.dateStr]: mergedMasterDayEntry
          },
          updatedAt: nowIso
        };
      }

      const legacySameBranchIds = new Set(
        existingRosters
          .filter((r) =>
            r &&
            r.id &&
            !r.isUnifiedMaster &&
            !(String(r.id).includes('unified')) &&
            (String(r.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(r.employeeCode) === String(currentEmployee.code))) &&
            (!r.month || r.month === targetMonthKey) &&
            String(r.branchId || '') === targetBId &&
            String(r.id) !== rosterId
          )
          .map((r) => String(r.id))
      );

      const otherRosters = existingRosters.filter((r) =>
        r &&
        r.id !== updatedBranchRosterObj.id &&
        (!updatedMasterRosterObj || r.id !== updatedMasterRosterObj.id) &&
        !legacySameBranchIds.has(String(r.id))
      );
      const updatedRosters = [updatedBranchRosterObj];
      if (updatedMasterRosterObj) {
        updatedRosters.push(updatedMasterRosterObj);
      }
      updatedRosters.push(...otherRosters);

      const updatedEmployees = (state?.employees || []).map((emp) => {
        if (String(emp.id) === String(currentEmployee.id) || (currentEmployee.code && String(emp.code) === String(currentEmployee.code))) {
          const updatedBranchesDetails = (emp.branchesDetails || []).map((bd) => {
            if (String(bd.branchId) === String(targetBId)) {
              const sanitizedBdSched = isMultiBranch
                ? sanitizeBranchRosterSchedule({ ...(bd.schedule || {}), [targetDay.dateStr]: shiftPayload }, targetBId, emp, state?.branches || [])
                : { ...(bd.schedule || {}), [targetDay.dateStr]: shiftPayload };
              return {
                ...bd,
                schedule: sanitizedBdSched
              };
            }
            return bd;
          });
          const mergedRootRosterDay = isMultiBranch
            ? mergeBranchDayShiftIntoUnifiedEntry(emp.roster?.schedule?.[targetDay.dateStr], targetBId, shiftPayload, targetBName)
            : shiftPayload;
          return {
            ...emp,
            branchesDetails: updatedBranchesDetails.length > 0 ? updatedBranchesDetails : emp.branchesDetails,
            roster: {
              ...(emp.roster || {}),
              schedule: {
                ...(emp.roster?.schedule || {}),
                [targetDay.dateStr]: mergedRootRosterDay
              }
            },
            updatedAt: nowIso
          };
        }
        return emp;
      });

      // تسوية فقط طلبات الروستر/تعديل الشفت القديمة لنفس التاريخ والفرع (مع حماية تامة للإجازات والأذونات والسلف والجزاءات)
      const ROSTER_SUPERSEDABLE_TYPES = new Set([
        'roster_update',
        'roster_edit',
        'roster_edit_request',
        'schedule_edit',
        'shift_adjustment',
        'shift_edit'
      ]);
      const modifiedRequests = [];
      const updatedRequests = (state?.requests || []).map((r) => {
        if (!r) return r;
        const reqType = String(r.type || r.requestType || '').toLowerCase();
        if (!ROSTER_SUPERSEDABLE_TYPES.has(reqType)) return r;
        const sameEmp = String(r.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(r.employeeCode) === String(currentEmployee.code));
        if (!sameEmp) return r;
        if (isMultiBranch && r.branchId && String(r.branchId) !== targetBId) return r;
        if (r.date === targetDay.dateStr || (r.schedule && r.schedule[targetDay.dateStr]) || (r.newSchedule && r.newSchedule[targetDay.dateStr])) {
          const newSched = r.schedule ? { ...r.schedule } : null;
          if (newSched) delete newSched[targetDay.dateStr];
          const newNewSched = r.newSchedule ? { ...r.newSchedule } : null;
          if (newNewSched) delete newNewSched[targetDay.dateStr];

          const patchedReq = {
            ...r,
            schedule: newSched,
            newSchedule: newNewSched,
            supersededByAdmin: true,
            status: 'superseded',
            updatedAt: nowIso
          };
          modifiedRequests.push(patchedReq);
          return patchedReq;
        }
        return r;
      });

      const interimState = {
        ...state,
        rosters: updatedRosters,
        employees: updatedEmployees,
        requests: updatedRequests
      };

      let reconciledState = interimState;
      let reconSummary = null;
      try {
        const reconRes = reconcileEmployeeScheduleOrPunchChange({
          employeeId: currentEmployee.id,
          changedDates: [targetDay.dateStr],
          state: interimState,
          options: {
            reason: `تعديل شفت يوم ${targetDay.dayName} (${targetDay.dateStr}) بـ ${targetBName}`,
            clearPenaltiesOnChangedDates: false
          }
        });
        if (reconRes && reconRes.updatedState) {
          reconciledState = reconRes.updatedState;
          reconSummary = reconRes.summary;
        }
      } catch (reconErr) {
        console.warn('[RosterPreviewModal] Recon non-critical warn:', reconErr);
      }

      const fenceRosterIds = [updatedBranchRosterObj?.id, updatedMasterRosterObj?.id].filter(Boolean);
      markRosterMutationStarted(currentEmployee.id, fenceRosterIds);

      // ⚡ 1. تحديث الحالة وبثها وحفظها في IndexedDB قبل التثبيت السحابي لمنع أي ارتداد عند إعادة التحميل
      setState?.(reconciledState);
      broadcastStateChange(reconciledState);
      await saveStateLocally(reconciledState).catch(() => {});

      let serverSaved = false;
      try {
        const rosterFromDate = updatedBranchRosterObj?.fromDate;
        const rosterToDate = updatedBranchRosterObj?.toDate;
        const scheduleDates = Object.keys(updatedBranchRosterObj?.schedule || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k));
        const minDate = rosterFromDate || (scheduleDates.length > 0 ? scheduleDates.slice().sort()[0] : null);
        const maxDate = rosterToDate || (scheduleDates.length > 0 ? scheduleDates.slice().sort().reverse()[0] : null);

        const isDateInCycle = (d) => {
          if (!d) return false;
          if (minDate && maxDate) return d >= minDate && d <= maxDate;
          return !targetMonthKey || String(d).slice(0, 7) === targetMonthKey;
        };

        const empShifts = (reconciledState.shifts || []).filter((s) =>
          s && (String(s.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(s.employeeCode) === String(currentEmployee.code))) &&
          isDateInCycle(s.date)
        );
        const empIncidents = (reconciledState.lateIncidents || []).filter((inc) =>
          inc && (String(inc.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(inc.employeeCode) === String(currentEmployee.code))) &&
          isDateInCycle(inc.date)
        );

        const atomicRes = await apiSaveRosterAtomic({
          employeeId: currentEmployee.id,
          employeeCode: currentEmployee.code || '',
          employeeName: currentEmployee.name || '',
          month: targetMonthKey,
          fromDate: minDate,
          toDate: maxDate,
          branchId: targetBId,
          preserveOtherBranchRosters: true,
          deletedRosterIds: Array.from(legacySameBranchIds || []),
          roster: updatedBranchRosterObj,
          rosters: [updatedBranchRosterObj, ...(updatedMasterRosterObj ? [updatedMasterRosterObj] : [])],
          employeeBranchesSchedules: { [targetBId]: updatedBranchRosterObj.schedule },
          shifts: empShifts,
          lateIncidents: empIncidents,
          requests: modifiedRequests,
          notifications: []
        }, { keepalive: true });
        serverSaved = Boolean(atomicRes?.success);
      } catch (atomicErr) {
        console.warn('[RosterAtomicSave] Fallback in RosterPreviewModal:', atomicErr);
        if (saveState) {
          try {
            await saveState(reconciledState, { entityType: 'rosters', immediate: true, keepalive: true });
            serverSaved = true;
          } catch (err) {
            console.error('[RosterSave] Fallback failed:', err);
          }
        }
      } finally {
        markRosterMutationSettled(currentEmployee.id, fenceRosterIds);
      }

      setEditingDay(null);
      setSavingDayEdit(false);

      if (!serverSaved) {
        showToast?.('⚠️ تعذر تأكيد الحفظ بالسحابة — تم الحفظ محلياً وسيُزامن تلقائياً', 'warning');
      } else if (reconSummary?.waivedDeductionMinutes > 0) {
        showToast?.(`✅ تم حفظ وتثبيت شفت يوم ${targetDay.dayName} (${targetBName}) وإسقاط ${reconSummary.waivedDeductionMinutes} دقيقة تأخير (${reconSummary.waivedAmount} ج.م)!`, 'success');
      } else {
        showToast?.(`✅ تم حفظ وتثبيت شفت يوم ${targetDay.dayName} (${targetDay.dateStr}) بـ ${targetBName} نهائياً بالسحابة`, 'success');
      }
    } catch (saveErr) {
      console.error('Error saving day edit:', saveErr);
      showToast?.('❌ حدث خطأ أثناء حفظ شفت اليوم');
      setEditingDay(null);
      setSavingDayEdit(false);
    }
  };

  // 🔧 عزل وتوليد الجداول المستقلة لكل فرع للموظف متعدد الفروع بضغطة واحدة وفي طلب ذري موحد
  const handleIsolateBranchRosters = async () => {
    if (!currentEmployee || !isMultiBranch || isolatingBranches) return;
    setIsolatingBranches(true);
    try {
      const targetMonthKey = activeMonth || cycleRange?.month || '';
      const empIdStr = String(currentEmployee.id || '');
      const empCodeStr = String(currentEmployee.code || '');
      const nowIso = new Date().toISOString();

      const { createdBranchRosters, employeeBranchesSchedules } = buildIsolatedBranchRostersForEmployee({
        employee: currentEmployee,
        state,
        monthKey: targetMonthKey,
        cycleDates,
        cycleRange,
        nowIso
      });

      if (createdBranchRosters.length === 0) {
        showToast?.('✅ كافة جداول فروع الموظف معزولة ومستقلة بالفعل');
        setIsolatingBranches(false);
        return;
      }

      const existingRosters = state?.rosters || [];
      const createdIds = new Set(createdBranchRosters.map((r) => String(r.id)));
      const createdLowerIds = new Set(createdBranchRosters.map((r) => String(r.id).toLowerCase()));
      const nextRosters = [...createdBranchRosters, ...existingRosters.filter((r) => r && !createdIds.has(String(r.id)))];
      const nextEmployees = (state?.employees || []).map((emp) => {
        if (String(emp.id) !== empIdStr && (!empCodeStr || String(emp.code) !== empCodeStr)) return emp;
        const nextBDs = (emp.branchesDetails || []).map((bd) => {
          const matchedNew = createdBranchRosters.find((nr) => String(nr.branchId) === String(bd.branchId));
          return matchedNew ? { ...bd, schedule: matchedNew.schedule } : bd;
        });
        return { ...emp, branchesDetails: nextBDs, updatedAt: nowIso };
      });
      const nextDeletedIds = (state?._deletedIds || []).filter((id) => !createdIds.has(String(id)) && !createdLowerIds.has(String(id).toLowerCase()));
      try {
        const rawSnap = localStorage.getItem('app_deleted_ids_snapshot');
        if (rawSnap) {
          const snapArr = JSON.parse(rawSnap);
          if (Array.isArray(snapArr)) {
            const cleanSnap = snapArr.filter((id) => !createdIds.has(String(id)) && !createdLowerIds.has(String(id).toLowerCase()));
            localStorage.setItem('app_deleted_ids_snapshot', JSON.stringify(cleanSnap));
          }
        }
      } catch { }

      const nextState = { ...state, rosters: nextRosters, employees: nextEmployees, _deletedIds: nextDeletedIds };
      const fenceIds = createdBranchRosters.map((r) => r.id);
      markRosterMutationStarted(currentEmployee.id, fenceIds);
      setState?.(nextState);
      broadcastStateChange(nextState);
      await saveStateLocally(nextState).catch(() => {});

      let serverSaved = false;
      try {
        const res = await apiSaveRosterAtomic({
          employeeId: currentEmployee.id,
          employeeCode: currentEmployee.code || '',
          employeeName: currentEmployee.name || '',
          month: targetMonthKey,
          fromDate: cycleRange?.startDate || null,
          toDate: cycleRange?.endDate || null,
          branchId: createdBranchRosters[0].branchId,
          preserveOtherBranchRosters: true,
          roster: createdBranchRosters[0],
          rosters: createdBranchRosters,
          employeeBranchesSchedules,
          shifts: [],
          requests: [],
          notifications: []
        }, { keepalive: true });
        serverSaved = Boolean(res?.success);
      } catch (atomicErr) {
        console.warn('[IsolateBranchRosters] Atomic fallback to saveState:', atomicErr);
        if (saveState) {
          try {
            await saveState(nextState, { entityType: 'rosters', immediate: true, keepalive: true });
            serverSaved = true;
          } catch { }
        }
      } finally {
        markRosterMutationSettled(currentEmployee.id, fenceIds);
      }
      if (serverSaved) {
        showToast?.(`✅ تم عزل وتوليد (${createdBranchRosters.length}) جدول فرعي مستقل وحفظه بالسحابة نهائياً!`, 'success');
      } else {
        showToast?.('⚠️ تم العزل محلياً وتعذر تأكيد السحابة الآن — سيُزامن تلقائياً', 'warning');
      }
    } catch (err) {
      console.error('[IsolateBranchRosters] Error:', err);
      showToast?.('❌ تعذر عزل الجداول المستقلة للفروع');
    } finally {
      setIsolatingBranches(false);
    }
  };

  const modalJSX = (
    <div
      className="modal-overlay"
      onClick={onClose}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 999999,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        overflow: 'hidden',
        padding: '12px 10px',
        background: 'rgba(15, 23, 42, 0.85)',
        backdropFilter: 'blur(8px)',
        boxSizing: 'border-box'
      }}
    >
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 'min(1180px, 96vw)',
          width: '95%',
          height: 'calc(100dvh - 28px)',
          maxHeight: 'calc(100dvh - 28px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: '16px',
          boxShadow: '0 25px 60px -15px rgba(15, 23, 42, 0.3)',
          background: 'var(--surface, #ffffff)',
          margin: 'auto'
        }}
      >
        {/* Header Pro */}
        <div className="modal-header-pro">
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                flexShrink: 0,
                boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)'
              }}
            >
              📅
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '17px', fontWeight: 800, color: 'var(--text)' }}>
                  الجدول الشهري والأسبوعي للموظف: {getEmpDisplayName(currentEmployee)}
                </h3>
                <span style={{ fontSize: '11px', fontWeight: 700, background: 'rgba(13, 148, 136, 0.1)', color: 'var(--primary, #0d9488)', padding: '2px 8px', borderRadius: '6px' }}>
                  كود: {currentEmployee.code}
                </span>
                {currentEmployee.jobTitle && (
                  <span style={{ fontSize: '11px', fontWeight: 600, background: 'var(--surface-muted, #f1f5f9)', color: 'var(--text-secondary, #64748b)', padding: '2px 8px', borderRadius: '6px' }}>
                    {currentEmployee.jobTitle}
                  </span>
                )}
                {hireDate && (
                  <span style={{ fontSize: '11px', fontWeight: 700, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 8px', borderRadius: '6px' }}>
                    تاريخ التعيين: {hireDate}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
                {isMultiBranch ? `مسجل في ${employeeBranches.length} فروع (${employeeBranches.map((b) => b.branchName).join(' ، ')})` : `الفرع: ${currentEmployee.branchName || 'الرئيسي'}`}
                {currentEmployee.nickname && currentEmployee.nickname.trim() !== currentEmployee.name?.trim() && ` | الاسم الرسمي: ${currentEmployee.name}`}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="modal-close-circle-btn"
            title="إغلاق النافذة (Esc)"
            aria-label="إغلاق"
          >
            ✕
          </button>
        </div>

        {/* Modal Body */}
        <div
          className="modal-card-body"
          style={{ padding: '18px 22px', overflowY: 'auto', overflowX: 'hidden', flex: '1 1 auto', minHeight: 0 }}
        >
          {/* ── Status Banner & Multi-Branch Segmented Controls ── */}
          {isMultiBranch ? (
            <div style={{ marginBottom: '16px' }}>
              {/* Segmented Branch Selector Bar */}
              <div
                style={{
                  display: 'flex',
                  gap: '8px',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  background: '#f8fafc',
                  border: '1.5px solid #e2e8f0',
                  borderRadius: '12px',
                  padding: '10px 14px',
                  marginBottom: '12px'
                }}
              >
                <span style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--text)' }}>
                  🏢 استعراض نمط الفرع:
                </span>
                <button
                  type="button"
                  onClick={() => setActiveBranchTab('all')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: '8px',
                    border: activeBranchTab === 'all' ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                    background: activeBranchTab === 'all' ? '#0d9488' : '#ffffff',
                    color: activeBranchTab === 'all' ? '#ffffff' : '#334155',
                    fontWeight: 800,
                    fontSize: '12px',
                    cursor: 'pointer',
                    boxShadow: activeBranchTab === 'all' ? '0 2px 6px rgba(13, 148, 136, 0.25)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  🌐 كافة الفروع (الجدول الموحد الشامل)
                </button>
                {employeeBranches.map((b) => {
                  const isSelected = activeBranchTab === b.branchId;
                  return (
                    <button
                      key={b.branchId}
                      type="button"
                      onClick={() => setActiveBranchTab(b.branchId)}
                      style={{
                        padding: '6px 14px',
                        borderRadius: '8px',
                        border: isSelected ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                        background: isSelected ? '#0d9488' : '#ffffff',
                        color: isSelected ? '#ffffff' : '#334155',
                        fontWeight: 800,
                        fontSize: '12px',
                        cursor: 'pointer',
                        boxShadow: isSelected ? '0 2px 6px rgba(13, 148, 136, 0.25)' : 'none',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      🏢 جدول فرع: {b.branchName}
                    </button>
                  );
                })}
              </div>

              {/* Multi-Branch Isolation & Overlap Watchdog Bar */}
              {branchIsolationHealth.hasIssues && (
                <div style={{
                  background: '#fffbeb',
                  border: '1.5px solid #f59e0b',
                  borderRadius: '10px',
                  padding: '10px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  fontSize: '12px'
                }}>
                  {branchIsolationHealth.missingBranchIds.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <span style={{ color: '#92400e', fontWeight: 700 }}>
                        ⚠️ توجد فروع ما زالت تعتمد على الجدول الموحد دون وثيقة مستقلة: (
                        {branchIsolationHealth.items.filter((i) => !i.hasDedicated).map((i) => i.branchName).join('، ')}
                        )
                      </span>
                      <button
                        type="button"
                        onClick={handleIsolateBranchRosters}
                        disabled={isolatingBranches}
                        style={{
                          background: '#0f766e',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '5px 12px',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          cursor: isolatingBranches ? 'wait' : 'pointer',
                          opacity: isolatingBranches ? 0.7 : 1
                        }}
                      >
                        {isolatingBranches ? '⏳ جاري العزل...' : '🔧 عزل وتوليد الجداول المستقلة للفروع فوراً'}
                      </button>
                    </div>
                  )}
                  {branchIsolationHealth.overlapDates.length > 0 && (
                    <div style={{ color: '#991b1b', fontWeight: 700, fontSize: '11.5px' }}>
                      ⏱️ تنبيه تداخل زمني بين ورديات الفروع في ({branchIsolationHealth.overlapDates.length} يوم):{' '}
                      {branchIsolationHealth.overlapDates.slice(0, 3).map((o) => `${o.dateStr} [${o.summary}]`).join(' • ')}
                      {branchIsolationHealth.overlapDates.length > 3 ? ` (+${branchIsolationHealth.overlapDates.length - 3} أيام أخرى)` : ''}
                    </div>
                  )}
                </div>
              )}

              {/* Status Header for Selected Branch Tab */}
              {activeBranchTab !== 'all' ? (() => {
                const isVarEmp = isVariableScheduleProfile(currentEmployee);
                const bObj = employeeBranches.find((b) => b.branchId === activeBranchTab);
                const bRoster = getResolvedEmployeeRoster(currentEmployee, activeBranchTab, state, activeMonth);
                const bHasApproved = Boolean(bRoster && !bRoster.isFallback && bRoster.status === 'approved' && bRoster.schedule && Object.keys(bRoster.schedule).length > 0);
                const bPendingReq = (state?.requests || []).find(
                  (req) =>
                    (String(req.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(req.employeeCode) === String(currentEmployee.code))) &&
                    String(req.branchId || '') === activeBranchTab &&
                    ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit'].includes(req.type) &&
                    ['pending', 'pending_admin', 'pending_branch'].includes(req.status)
                );

                return (
                  <div style={{
                    background: isVarEmp ? '#f5f3ff' : bHasApproved ? '#f0fdf4' : bPendingReq ? '#fffbeb' : '#fef2f2',
                    border: `1px solid ${isVarEmp ? '#c4b5fd' : bHasApproved ? '#86efac' : bPendingReq ? '#fde68a' : '#fca5a5'}`,
                    padding: '10px 16px',
                    borderRadius: '10px',
                    fontSize: '13px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <strong style={{ color: isVarEmp ? '#6d28d9' : bHasApproved ? '#15803d' : bPendingReq ? '#b45309' : '#dc2626' }}>
                        🏢 جدول فرع: {bObj?.branchName}:
                      </strong>
                      <span>
                        {isVarEmp
                          ? '⏱️ ليس لديه جدول شهري مواعيد متغيرة'
                          : bHasApproved
                            ? '🟢 معتمد من الإدارة والفرع'
                            : bPendingReq
                              ? '⏳ قيد المراجعة والاعتماد'
                              : '⚠️ عدم وجود جدول معتمد لهذا الفرع'}
                      </span>
                    </div>
                    <span style={{ fontSize: '12px', color: '#64748b' }}>
                      الساعات اليومية المقررة: <strong>{bObj?.workHoursPerDay || 8} ساعات</strong>
                    </span>
                  </div>
                );
              })() : (
                <div style={{
                  background: '#f0fdfa',
                  border: '1px solid #99f6e4',
                  padding: '10px 16px',
                  borderRadius: '10px',
                  fontSize: '13px',
                  color: '#0f766e',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px'
                }}>
                  <span>
                    🌐 <strong>العرض الموحد:</strong> يعرض كامل شيفتات الموظف عبر كافة الفروع المسجل بها ({employeeBranches.map((b) => b.branchName).join(' + ')}).
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700 }}>
                    📅 دورة الرواتب: {cycleRange?.startDate} إلى {cycleRange?.endDate}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div>
              {isVariableScheduleProfile(currentEmployee) ? (
                <div style={{ background: '#f5f3ff', border: '1.5px solid #c4b5fd', padding: '16px 20px', borderRadius: '12px', color: '#5b21b6', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '24px' }}>⏱️</span>
                      <strong style={{ fontSize: '15px', color: '#6d28d9' }}>
                        حالة اعتماد الجدول الشهري: ليس لديه جدول شهري مواعيد متغيرة
                      </strong>
                    </div>
                    <span style={{ background: '#7c3aed', color: '#fff', fontSize: '12px', fontWeight: 800, padding: '4px 12px', borderRadius: '99px' }}>
                      ساعات حرة عبر البصمة
                    </span>
                  </div>
                  <div style={{ fontSize: '13px', color: '#4c1d95', lineHeight: '1.7' }}>
                    ✓ هذا الموظف يعمل بنظام الساعات المرنة دون مواعيد شفتات ثابتة، ولا تطبق عليه لائحة التأخيرات أو الساعات الإضافية أو الغياب الجدولي.
                    <br />
                    🛋️ <strong>أيام الراحة الأسبوعية المعتمدة للموظف:</strong>{' '}
                    <span style={{ fontWeight: 800, color: '#7c3aed' }}>
                      {(currentEmployee.weeklyRestDays || ['الجمعة']).join('، ')}
                    </span>
                  </div>
                </div>
              ) : hasApprovedRoster ? (
                <div style={{ background: '#f0fdf4', border: '1px solid #86efac', padding: '12px 16px', borderRadius: '10px', fontSize: '13px', color: '#166534', marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <span>
                    حالة اعتماد الجدول الشهري:{' '}
                    <strong style={{ color: '#15803d' }}>🟢 معتمد نهائياً (مدير الفرع + الإدارة العليا)</strong>
                  </span>
                  <span style={{ fontSize: '12.5px', color: '#166534', fontWeight: 700 }}>
                    📅 نطاق دورة الرواتب: من {cycleRange?.startDate} إلى {cycleRange?.endDate} (بداية الدورة: {cycleRange?.startDay || 21} من كل شهر)
                  </span>
                </div>
              ) : hasPendingReq ? (
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '12px 16px', borderRadius: '10px', fontSize: '13px', color: '#92400e', marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <span>
                    حالة اعتماد الجدول الشهري:{' '}
                    <strong style={{ color: '#b45309' }}>⏳ بانتظار استكمال الموافقات المزدوجة (تم إرسال الجدول وهو قيد المراجعة)</strong>
                  </span>
                  <span style={{ fontSize: '12px', color: '#92400e' }}>
                    تاريخ التقديم: {pendingReq.date || pendingReq.createdAt?.slice(0, 10) || '—'}
                  </span>
                </div>
              ) : (
                <div style={{ background: '#fef2f2', border: '1.5px solid #fca5a5', padding: '14px 18px', borderRadius: '12px', color: '#991b1b', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                    <span style={{ fontSize: '18px' }}>❌</span>
                    <strong style={{ fontSize: '14px', color: '#b91c1c' }}>
                      حالة اعتماد الجدول الشهري: عدم وجود جدول معتمد
                    </strong>
                  </div>
                  <div style={{ fontSize: '12.5px', color: '#7f1d1d', lineHeight: '1.6' }}>
                    ⚠️ لم يقم الموظف بإرسال أي جدول شهري من بوابته حتى الآن، ولا يوجد جدول عمل معتمد له (تُعامل أيامه كـ «ليس له وردية»). يمكنك تعيين أو تعديل شفتات أي يوم مباشرة من خلال جدول التقويم أدناه.
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── تنبيه استرشادي غير مانع لمقارنة ساعات الجدول بساعات ملف الموظف ── */}
          {!isVariableScheduleProfile(currentEmployee) && (() => {
            const warnings = [];
            const branchList = isMultiBranch
              ? employeeBranches.filter((b) => activeBranchTab === 'all' || b.branchId === activeBranchTab)
              : [{
                branchId: currentEmployee.branchId || '',
                branchName: currentEmployee.branchName || 'الفرع الأساسي',
                workHoursPerDay: currentEmployee.workHoursPerDay || currentEmployee.workHours || currentEmployee.branchesDetails?.[0]?.workHoursPerDay || 8
              }];
            branchList.forEach((bInfo) => {
              const profH = parseFloat(bInfo.workHoursPerDay) || 8;
              const bRos = isMultiBranch ? getResolvedEmployeeRoster(currentEmployee, bInfo.branchId, state, activeMonth) : empRoster;
              const sch = (bRos && !bRos.isFallback) ? bRos.schedule : null;
              if (!sch || typeof sch !== 'object') return;
              let mismatchDays = 0;
              let sampleH = null;
              daysOfWeek.forEach((day) => {
                const info = getDayShiftInfo(sch, day, profH);
                if (!info || info.isOff || info.isNoShift || info.isOtherBranch || info.notScheduled) return;
                const h = parseFloat(info.hours) || 0;
                if (h > 0 && Math.abs(h - profH) >= 0.25) {
                  mismatchDays += 1;
                  sampleH = h;
                }
              });
              if (mismatchDays > 0) {
                warnings.push({ branchId: bInfo.branchId || 'main', branchName: bInfo.branchName, profH, sampleH, mismatchDays });
              }
            });
            if (warnings.length === 0) return null;
            return (
              <div style={{
                background: '#fffbeb',
                border: '1.5px solid #f59e0b',
                borderRadius: '10px',
                padding: '10px 14px',
                marginBottom: '14px',
                fontSize: '12.5px',
                color: '#92400e',
                lineHeight: 1.65
              }}>
                <div style={{ fontWeight: 900, marginBottom: '4px' }}>
                  ⚠️ تنبيه استرشادي حول ساعات ملف الموظف (يظل الاعتماد والحساب على ساعات الجدول الشهري):
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {warnings.map((w) => (
                    <span key={w.branchId} style={{ background: '#fef3c7', border: '1px solid #fcd34d', borderRadius: '8px', padding: '3px 10px', fontWeight: 800, fontSize: '12px' }}>
                      🏢 {w.branchName}: ساعات الملف ({w.profH} س) مقابل المجدول ({w.sampleH} س)
                    </span>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* ── View Switcher & Cycle Range Bar ── */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', gap: '6px', background: 'var(--surface-muted, #f1f5f9)', padding: '4px', borderRadius: '10px', border: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => setViewMode('calendar')}
                style={{
                  padding: '7px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  fontWeight: 700,
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  background: viewMode === 'calendar' ? 'var(--primary, #0d9488)' : 'transparent',
                  color: viewMode === 'calendar' ? '#ffffff' : 'var(--text-secondary, #64748b)',
                  boxShadow: viewMode === 'calendar' ? '0 2px 6px rgba(13, 148, 136, 0.25)' : 'none',
                  transition: 'all 0.2s ease'
                }}
              >
                📅 تقويم الدورة الشهرية الكامل ({cycleDates.length} يوم)
              </button>
              <button
                type="button"
                onClick={() => setViewMode('weekly')}
                style={{
                  padding: '7px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  fontWeight: 700,
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  background: viewMode === 'weekly' ? 'var(--primary, #0d9488)' : 'transparent',
                  color: viewMode === 'weekly' ? '#ffffff' : 'var(--text-secondary, #64748b)',
                  boxShadow: viewMode === 'weekly' ? '0 2px 6px rgba(13, 148, 136, 0.25)' : 'none',
                  transition: 'all 0.2s ease'
                }}
              >
                📋 القالب الأسبوعي القياسي (7 أيام)
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--text)' }}>📅 الدورة:</span>
                <select
                  value={activeMonth}
                  onChange={(e) => setCurrentMonth(e.target.value)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '8px',
                    border: '1.5px solid #0d9488',
                    background: 'var(--surface, #ffffff)',
                    fontWeight: 800,
                    fontSize: '12px',
                    color: '#0f766e',
                    cursor: 'pointer'
                  }}
                  title="التبديل بين دورات الشهور لمعاينة جدول الموظف"
                >
                  {availableCycleOptions.map((opt) => (
                    <option key={opt.month} value={opt.month}>
                      {opt.label} {opt.isCurrent ? '⚡' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ fontSize: '12.5px', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>نطاق الدورة:</span>
                <strong style={{ color: 'var(--text)', background: 'var(--surface-muted, #f1f5f9)', padding: '3px 8px', borderRadius: '6px' }}>
                  {cycleRange?.startDate} ⬅️ {cycleRange?.endDate}
                </strong>
              </div>
            </div>
          </div>

          {/* ── View 1: Calendar View (31 Days Full Cycle with Pre-Hire & Branch Support) ── */}
          {viewMode === 'calendar' ? (
            <div className="table-responsive" style={{ border: '1px solid var(--border)', borderRadius: '10px' }}>
              <table className="bylaws-table" style={{ fontSize: '13px', width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: 'var(--surface-muted, #f8fafc)' }}>
                    <th style={{ width: '170px', padding: '10px 12px' }}>اليوم والتاريخ</th>
                    <th style={{ padding: '10px 12px' }}>نوع اليوم / الشفت</th>
                    <th style={{ padding: '10px 12px' }}>موعد الدخول (Check-in)</th>
                    <th style={{ padding: '10px 12px' }}>موعد الخروج (Check-out)</th>
                    <th style={{ padding: '10px 12px' }}>ساعات الشفت</th>
                    <th style={{ padding: '10px 12px' }}>الحالة والمصدر</th>
                    <th style={{ textAlign: 'center', width: '150px', padding: '10px 12px' }}>الإجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {cycleDates.map((item) => {
                    const isToday = item.dateStr === (getRealTodayStr ? getRealTodayStr() : new Date().toISOString().slice(0, 10));
                    // 🛡️ الحصانة المطلقة: فحص تاريخ التعيين الرسمي للموظف
                    const isPreHire = Boolean(hireDate && item.dateStr < hireDate);

                    if (isPreHire) {
                      return (
                        <tr
                          key={item.dateStr}
                          style={{
                            background: '#f8fafc',
                            borderBottom: '1px solid #e2e8f0',
                            opacity: 0.85
                          }}
                        >
                          <td style={{ padding: '10px 12px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <span style={{ fontWeight: 800, color: '#64748b' }}>
                                {item.dayName}
                              </span>
                              <span style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                                {item.dateStr}
                              </span>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '4px 12px',
                                borderRadius: '20px',
                                background: '#e0f2fe',
                                color: '#0369a1',
                                fontSize: '11.5px',
                                fontWeight: 800,
                                border: '1px solid #bae6fd'
                              }}
                            >
                              🔒 خارج نطاق التعاقد (تاريخ التعيين الرسمي: {hireDate})
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#94a3b8' }}>—</td>
                          <td style={{ padding: '10px 12px', color: '#94a3b8' }}>—</td>
                          <td style={{ padding: '10px 12px', color: '#94a3b8' }}>0 ساعة</td>
                          <td style={{ padding: '10px 12px' }}>
                            <span style={{ color: '#0369a1', fontSize: '11.5px', fontWeight: 700 }}>
                              خارج التعاقد
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <span
                              style={{
                                padding: '5px 12px',
                                fontSize: '11.5px',
                                fontWeight: 700,
                                borderRadius: '6px',
                                background: '#f1f5f9',
                                color: '#94a3b8',
                                border: '1px solid #cbd5e1',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                cursor: 'not-allowed'
                              }}
                              title={`هذا اليوم خارج نطاق التعاقد نظراً لتعيين الموظف بتاريخ ${hireDate}`}
                            >
                              🔒 خارج التعاقد
                            </span>
                          </td>
                        </tr>
                      );
                    }

                    // 🔍 استخراج شفت اليوم مع مراعاة تبويب الفرع المختار
                    let daySched = null;
                    if (isMultiBranch && activeBranchTab !== 'all') {
                      daySched = getEmployeeDaySchedule(currentEmployee.id, item.dateStr, state, activeBranchTab);
                      if (!daySched) {
                        const bDetail = employeeBranches.find((b) => b.branchId === activeBranchTab);
                        if (bDetail?.schedule) {
                          const jsDay = new Date(item.dateStr + 'T00:00:00').getDay();
                          daySched = getDayScheduleFromMap(bDetail.schedule, jsDay, item.dateStr);
                        }
                      }
                    } else {
                      daySched = getEmployeeDaySchedule(currentEmployee.id, item.dateStr, state, isMultiBranch ? null : (currentEmployee.branchId || currentEmployee.primaryBranchId));
                      if (!daySched && singleSchedule) {
                        const jsDay = new Date(item.dateStr + 'T00:00:00').getDay();
                        daySched = getDayScheduleFromMap(singleSchedule, jsDay, item.dateStr);
                      }
                    }

                    const dayType = daySched ? resolveDayItemType(daySched) : 'shift';
                    const isNoShift = Boolean(daySched && dayType === 'no_shift');
                    const isOff = Boolean(daySched && dayType === 'off');
                    const isNonWork = isOff || isNoShift;
                    const notScheduled = !daySched || (!isNonWork && !daySched.start && !daySched.end);
                    const checkIn = (!isNonWork && daySched?.start) ? daySched.start : '—';
                    const checkOut = (!isNonWork && daySched?.end) ? daySched.end : '—';
                    let hours = 0;
                    if (!notScheduled && !isNonWork) {
                      if (checkIn !== '—' && checkOut !== '—') {
                        hours = calculateHoursBetween(checkIn, checkOut);
                      }
                      if (!hours && daySched?.hours !== undefined) {
                        hours = Number(daySched.hours) || 0;
                      }
                      if (!hours) {
                        const targetB = activeBranchTab !== 'all' ? employeeBranches.find((b) => b.branchId === activeBranchTab) : null;
                        hours = Number(targetB?.workHoursPerDay || currentEmployee.workHoursPerDay || 8);
                      }
                    }

                    return (
                      <tr
                        key={item.dateStr}
                        style={{
                          background: isToday ? 'rgba(13, 148, 136, 0.08)' : (isNoShift ? '#f8fafc' : (isOff ? '#fef2f2' : (notScheduled ? 'rgba(239, 68, 68, 0.03)' : 'transparent'))),
                          borderRight: isToday ? '4px solid var(--primary, #0d9488)' : 'none',
                          borderBottom: '1px solid var(--border)'
                        }}
                      >
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column' }}>
                            <span style={{ fontWeight: 800, color: isToday ? 'var(--primary, #0d9488)' : 'var(--text)' }}>
                              {item.dayName} {isToday && <span style={{ fontSize: '10px', background: '#0d9488', color: '#fff', padding: '1px 6px', borderRadius: '4px', marginRight: '4px' }}>اليوم</span>}
                            </span>
                            <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                              {item.dateStr}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          {daySched?.isSwapped ? (
                            <div>
                              <span className={`badge ${isNoShift ? 'badge-secondary' : (isOff ? 'badge-danger' : 'badge-success')}`}>
                                {isNoShift ? '⏸️ ليس له وردية (بعد التبديل)' : (isOff ? '🔴 راحة (بعد التبديل)' : '🟢 وردية (بعد التبديل)')}
                              </span>
                              <div style={{ fontSize: '10px', color: '#64748b', marginTop: '3px', fontWeight: 600 }}>
                                قبل التبديل: {daySched.prevType === 'no_shift' ? '⏸️ ليس له وردية' : (daySched.prevType === 'off' ? '🔴 راحة' : `🟢 وردية (${daySched.prevStart || ''} - ${daySched.prevEnd || ''})`)}
                              </div>
                            </div>
                          ) : notScheduled ? (
                            <span className="badge" style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5' }}>
                              ⚠️ غير محدد
                            </span>
                          ) : isNoShift ? (
                            <span className="badge" style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', fontWeight: 800 }}>
                              ⏸️ ليس له وردية
                            </span>
                          ) : isOff ? (
                            <span className="badge badge-danger">🔴 راحة أسبوعية (Off)</span>
                          ) : (
                            <div>
                              <span className="badge badge-success">🟢 وردية عمل</span>
                              {isMultiBranch && (daySched?.branchName || (activeBranchTab !== 'all' ? employeeBranches.find((b) => b.branchId === activeBranchTab)?.branchName : '')) && (
                                <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px', marginRight: '6px' }}>
                                  🏢 {daySched?.branchName || employeeBranches.find((b) => b.branchId === activeBranchTab)?.branchName}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', fontWeight: '700', color: notScheduled ? 'var(--muted)' : (isNonWork ? 'var(--muted)' : '#15803d') }}>
                          {isNonWork || notScheduled ? '—' : checkIn}
                          {daySched?.isSwapped && (
                            <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 500, marginTop: '2px' }}>
                              قبل: {daySched.prevType === 'no_shift' ? 'بدون وردية' : (daySched.prevType === 'off' ? 'راحة' : (daySched.prevStart || '—'))}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', fontWeight: '700', color: notScheduled ? 'var(--muted)' : (isNonWork ? 'var(--muted)' : '#b91c1c') }}>
                          {isNonWork || notScheduled ? '—' : checkOut}
                          {daySched?.isSwapped && (
                            <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 500, marginTop: '2px' }}>
                              قبل: {daySched.prevType === 'no_shift' ? 'بدون وردية' : (daySched.prevType === 'off' ? 'راحة' : (daySched.prevEnd || '—'))}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', fontWeight: '700' }}>
                          {notScheduled || isNonWork ? '0 ساعة' : `${hours} ساعات`}
                          {daySched?.isSwapped && (
                            <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 500, marginTop: '2px' }}>
                              قبل: {daySched.prevHours || 0} س
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          {daySched?.isAdjusted ? (
                            <span style={{ background: '#ede9fe', color: '#6d28d9', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700, border: '1px solid #c4b5fd' }}>
                              {daySched.adjustmentLabel || '🔄 معدل بطلب رسمي'}
                            </span>
                          ) : daySched?.isSwapped ? (
                            <div>
                              <span style={{ background: '#e0e7ff', color: '#3730a3', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700, border: '1px solid #c7d2fe', display: 'inline-block' }}>
                                🔄 تبديل وردية ({daySched.swappedWithName || 'زميل'})
                              </span>
                              <div style={{ fontSize: '10px', color: '#4338ca', marginTop: '2px', fontWeight: 600 }}>
                                {daySched.prevType === 'off' ? 'كانت راحة ⬅️ أصبحت وردية' : (isOff ? 'كانت وردية ⬅️ أصبحت راحة' : (isNoShift ? 'أصبحت بدون وردية' : `من (${daySched.prevStart}-${daySched.prevEnd}) إلى (${checkIn}-${checkOut})`))}
                              </div>
                            </div>
                          ) : daySched?.editedByAdmin ? (
                            <span style={{ background: '#fef3c7', color: '#92400e', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700, border: '1px solid #fcd34d' }}>
                              ✏️ معدل من الإدارة
                            </span>
                          ) : notScheduled ? (
                            <span style={{ color: '#dc2626', fontSize: '11.5px', fontWeight: 700 }}>غير مجدول</span>
                          ) : isNoShift ? (
                            <span style={{ color: '#475569', fontSize: '11.5px', fontWeight: 700 }}>لا ساعات مدفوعة ولا غياب</span>
                          ) : isOff ? (
                            <span style={{ color: '#dc2626', fontSize: '11.5px' }}>راحة رسمية</span>
                          ) : (
                            <span style={{ color: '#16a34a', fontSize: '11.5px' }}>
                              مجدول {daySched?.branchName ? `(${daySched.branchName})` : ''}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => handleOpenEditDay(item.dateStr, item.dayName, daySched, activeBranchTab !== 'all' ? activeBranchTab : (daySched?.branchId || employeeBranches[0]?.branchId))}
                            style={{
                              padding: '5px 12px',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              borderRadius: '6px',
                              border: '1px solid #0d9488',
                              background: '#f0fdfa',
                              color: '#0d9488',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                            }}
                            title={`تعديل موعد أو حالة شفت يوم ${item.dayName} (${item.dateStr})`}
                          >
                            ✏️ تعديل الشفت
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* ── View 2: Weekly Standard Pattern (7 Days) ── */
            <div>
              {isMultiBranch ? (
                <div>
                  {employeeBranches
                    .filter((b) => activeBranchTab === 'all' || b.branchId === activeBranchTab)
                    .map((bd) => {
                      const bId = bd.branchId;
                      const bName = bd.branchName;
                      const bRoster = getResolvedEmployeeRoster(currentEmployee, bId, state, activeMonth);
                      const bHasApproved = Boolean(
                        bRoster &&
                        !bRoster.isFallback &&
                        bRoster?.status === 'approved' &&
                        bRoster?.schedule &&
                        Object.keys(bRoster.schedule).length > 0
                      );

                      const bPendingReq = (state?.requests || []).find(
                        (req) =>
                          (String(req.employeeId) === String(currentEmployee.id) || (currentEmployee.code && String(req.employeeCode) === String(currentEmployee.code))) &&
                          String(req.branchId || '') === String(bId) &&
                          ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit'].includes(req.type) &&
                          ['pending', 'pending_admin', 'pending_branch'].includes(req.status)
                      );

                      const bSchedule = bHasApproved
                        ? bRoster.schedule
                        : (bPendingReq ? (bPendingReq.schedule || bPendingReq.newSchedule || null) : (bd.schedule || null));

                      return (
                        <div key={bId} style={{ marginBottom: '22px', border: '1px solid var(--border)', borderRadius: '12px', padding: '16px', background: 'var(--surface-muted, #f8fafc)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                            <h4 style={{ margin: 0, color: 'var(--primary, #0d9488)', fontSize: '15px', fontWeight: 800 }}>
                              🏢 جدول فرع: {bName}
                            </h4>
                            <div>
                              {isVariableScheduleProfile(currentEmployee) ? (
                                <span className="badge" style={{ background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd', fontWeight: 'bold' }}>
                                  ⏱️ ليس لديه جدول شهري مواعيد متغيرة
                                </span>
                              ) : bHasApproved ? (
                                <span className="badge badge-success">🟢 معتمد من الإدارة والفرع</span>
                              ) : bPendingReq ? (
                                <span className="badge badge-warning" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #f59e0b' }}>
                                  ⏳ قيد المراجعة والاعتماد
                                </span>
                              ) : (
                                <span className="badge badge-danger" style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5' }}>
                                  ❌ عدم وجود جدول معتمد
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="table-responsive">
                            <table className="bylaws-table" style={{ fontSize: '13px' }}>
                              <thead>
                                <tr style={{ background: 'var(--surface, #fff)' }}>
                                  <th>اليوم</th>
                                  <th>نوع اليوم / الشفت</th>
                                  <th>موعد الدخول (Check-in)</th>
                                  <th>موعد الخروج (Check-out)</th>
                                  <th>ساعات الشفت</th>
                                  <th>الحالة</th>
                                </tr>
                              </thead>
                              <tbody>
                                {daysOfWeek.map((day) => {
                                  const shiftInfo = getDayShiftInfo(bSchedule, day, bd.workHoursPerDay || 8);
                                  const { isOff, isNoShift, isOtherBranch, otherBranchName, notScheduled, checkIn, checkOut, hours } = shiftInfo;
                                  const isNonWork = isOff || isNoShift;

                                  return (
                                    <tr key={day.key} style={{ background: isOtherBranch ? '#f0f9ff' : isNoShift ? '#f8fafc' : isOff ? '#fef2f2' : (notScheduled ? 'rgba(239, 68, 68, 0.03)' : 'transparent') }}>
                                      <td style={{ fontWeight: '800' }}>{day.label}</td>
                                      <td>
                                        {isOtherBranch ? (
                                          <span className="badge" style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', fontWeight: 800 }}>
                                            🏢 مجدول بفرع {otherBranchName || 'آخر'}
                                          </span>
                                        ) : notScheduled ? (
                                          <span className="badge" style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5' }}>
                                            ⚠️ غير محدد
                                          </span>
                                        ) : isNoShift ? (
                                          <span className="badge" style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', fontWeight: 800 }}>
                                            ⏸️ ليس له وردية
                                          </span>
                                        ) : isOff ? (
                                          <span className="badge badge-danger">🔴 راحة أسبوعية (Off)</span>
                                        ) : (
                                          <span className="badge badge-success">🟢 وردية عمل عادية</span>
                                        )}
                                      </td>
                                      <td style={{ fontWeight: '700', color: isOtherBranch ? '#0369a1' : (isNonWork || notScheduled ? 'var(--muted)' : '#15803d') }}>
                                        {isOtherBranch ? (checkIn !== '—' ? checkIn : 'مجدول') : (isNonWork || notScheduled ? '—' : checkIn)}
                                      </td>
                                      <td style={{ fontWeight: '700', color: isOtherBranch ? '#0369a1' : (isNonWork || notScheduled ? 'var(--muted)' : '#b91c1c') }}>
                                        {isOtherBranch ? (checkOut !== '—' ? checkOut : 'مجدول') : (isNonWork || notScheduled ? '—' : checkOut)}
                                      </td>
                                      <td style={{ fontWeight: '700', color: isOtherBranch ? '#0369a1' : 'inherit' }}>
                                        {isOtherBranch ? `0 س (بفرع آخر)` : (notScheduled || isNonWork ? '0 ساعة' : `${hours} ساعات`)}
                                      </td>
                                      <td>
                                        {isOtherBranch ? (
                                          <span style={{ color: '#0284c7', fontSize: '11.5px', fontWeight: 700 }}>
                                            بفرع {otherBranchName}
                                          </span>
                                        ) : notScheduled ? (
                                          <span style={{ color: '#dc2626', fontSize: '12px', fontWeight: 700 }}>غير مجدول</span>
                                        ) : isNoShift ? (
                                          <span style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>لا ساعات ولا غياب</span>
                                        ) : isOff ? (
                                          <span style={{ color: '#dc2626', fontSize: '12px' }}>راحة رسمية</span>
                                        ) : (
                                          <span style={{ color: '#16a34a', fontSize: '12px' }}>مجدول</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                </div>
              ) : (
                /* Single branch standard weekly rendering */
                <div className="table-responsive" style={{ border: '1px solid var(--border)', borderRadius: '10px' }}>
                  <table className="bylaws-table" style={{ fontSize: '13.5px', width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ background: 'var(--surface-muted, #f8fafc)' }}>
                        <th style={{ padding: '10px 12px' }}>اليوم</th>
                        <th style={{ padding: '10px 12px' }}>نوع اليوم / الشفت</th>
                        <th style={{ padding: '10px 12px' }}>موعد الدخول (Check-in)</th>
                        <th style={{ padding: '10px 12px' }}>موعد الخروج (Check-out)</th>
                        <th style={{ padding: '10px 12px' }}>ساعات الشفت</th>
                        <th style={{ padding: '10px 12px' }}>الحالة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {daysOfWeek.map((day) => {
                        if (isVariableScheduleProfile(currentEmployee)) {
                          const isRest = (currentEmployee.weeklyRestDays || ['الجمعة']).includes(day.label);
                          return (
                            <tr key={day.key} style={{ background: isRest ? '#fef2f2' : '#f5f3ff', borderBottom: '1px solid var(--border)' }}>
                              <td style={{ padding: '10px 12px', fontWeight: '800' }}>{day.label}</td>
                              <td style={{ padding: '10px 12px' }}>
                                {isRest ? (
                                  <span className="badge badge-danger">🔴 راحة أسبوعية (Off)</span>
                                ) : (
                                  <span className="badge" style={{ background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd' }}>
                                    ⏱️ دوام حر بالساعات
                                  </span>
                                )}
                              </td>
                              <td style={{ padding: '10px 12px', fontWeight: '700', color: isRest ? 'var(--muted)' : '#6d28d9' }}>
                                {isRest ? '—' : 'بصمة الحضور'}
                              </td>
                              <td style={{ padding: '10px 12px', fontWeight: '700', color: isRest ? 'var(--muted)' : '#6d28d9' }}>
                                {isRest ? '—' : 'بصمة الانصراف'}
                              </td>
                              <td style={{ padding: '10px 12px', fontWeight: '700' }}>
                                {isRest ? '0 ساعة' : 'حسب البصمة'}
                              </td>
                              <td style={{ padding: '10px 12px' }}>
                                {isRest ? (
                                  <span style={{ color: '#dc2626', fontSize: '12px', fontWeight: 700 }}>راحة معتمدة</span>
                                ) : (
                                  <span style={{ color: '#6d28d9', fontSize: '12px', fontWeight: 700 }}>ساعات فعلية</span>
                                )}
                              </td>
                            </tr>
                          );
                        }

                        const shiftInfo = getDayShiftInfo(singleSchedule, day, currentEmployee.workHoursPerDay || 8);
                        const { isOff, isNoShift, notScheduled, checkIn, checkOut, hours } = shiftInfo;
                        const isNonWork = isOff || isNoShift;

                        return (
                          <tr key={day.key} style={{ background: isNoShift ? '#f8fafc' : isOff ? '#fef2f2' : (notScheduled ? 'rgba(239, 68, 68, 0.03)' : 'transparent'), borderBottom: '1px solid var(--border)' }}>
                            <td style={{ padding: '10px 12px', fontWeight: '800' }}>{day.label}</td>
                            <td style={{ padding: '10px 12px' }}>
                              {notScheduled ? (
                                <span className="badge" style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5' }}>
                                  ⚠️ غير محدد
                                </span>
                              ) : isNoShift ? (
                                <span className="badge" style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', fontWeight: 800 }}>
                                  ⏸️ ليس له وردية
                                </span>
                              ) : isOff ? (
                                <span className="badge badge-danger">🔴 راحة أسبوعية (Off)</span>
                              ) : (
                                <span className="badge badge-success">🟢 وردية عمل عادية</span>
                              )}
                            </td>
                            <td style={{ padding: '10px 12px', fontWeight: '700', color: notScheduled ? 'var(--muted)' : (isNonWork ? 'var(--muted)' : '#15803d') }}>
                              {isNonWork || notScheduled ? '—' : checkIn}
                            </td>
                            <td style={{ padding: '10px 12px', fontWeight: '700', color: notScheduled ? 'var(--muted)' : (isNonWork ? 'var(--muted)' : '#b91c1c') }}>
                              {isNonWork || notScheduled ? '—' : checkOut}
                            </td>
                            <td style={{ padding: '10px 12px', fontWeight: '700' }}>
                              {notScheduled || isNonWork ? '0 ساعة' : `${hours} ساعات`}
                            </td>
                            <td style={{ padding: '10px 12px' }}>
                              {notScheduled ? (
                                <span style={{ color: '#dc2626', fontSize: '12px', fontWeight: 700 }}>غير مجدول (لا يوجد جدول)</span>
                              ) : isNoShift ? (
                                <span style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>لا ساعات ولا غياب</span>
                              ) : isOff ? (
                                <span style={{ color: '#dc2626', fontSize: '12px' }}>راحة رسمية</span>
                              ) : (
                                <span style={{ color: '#16a34a', fontSize: '12px' }}>مجدول</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div
          className="modal-card-footer"
          style={{ justifyContent: 'flex-end', padding: '12px 20px', flexShrink: 0, borderTop: '1px solid var(--border)', position: 'relative', marginTop: 'auto', width: '100%', boxSizing: 'border-box' }}
        >
          <button type="button" className="btn btn-ghost" onClick={onClose} style={{ padding: '8px 22px', fontSize: '13px' }}>
            ✕ إغلاق النافذة
          </button>
        </div>
      </div>

      {/* ── Inline/Modal Edit Shift Dialog for a specific date (With Multi-Branch Selector) ── */}
      {editingDay && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15, 23, 42, 0.75)',
            zIndex: 1000000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            backdropFilter: 'blur(4px)'
          }}
          onClick={() => setEditingDay(null)}
        >
          <div
            style={{
              background: 'var(--surface, #ffffff)',
              borderRadius: '16px',
              padding: '24px',
              maxWidth: '520px',
              width: '100%',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
              border: '1px solid var(--border)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: 'var(--primary, #0d9488)' }}>
                  ✏️ تعديل شفت يوم: {editingDay.dayName} ({editingDay.dateStr})
                </h4>
                <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                  الموظف: {getEmpDisplayName(currentEmployee)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingDay(null)}
                style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: 'var(--muted)' }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', fontSize: '13px' }}>
              {/* Per-Branch Current Status Strip for Selected Date */}
              {isMultiBranch && editingDayBranchStatuses.length > 0 && (
                <div style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  padding: '8px 10px',
                  fontSize: '11.5px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px'
                }}>
                  <div style={{ fontWeight: 800, color: '#334155' }}>
                    🏢 حالة يوم ({editingDay?.dateStr}) الحالية في فروع الموظف (معزولة لكل فرع):
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {editingDayBranchStatuses.map((bs) => (
                      <span
                        key={bs.branchId}
                        style={{
                          padding: '3px 8px',
                          borderRadius: '6px',
                          fontWeight: 700,
                          border: bs.branchId === String(editBranchId) ? '1.5px solid #0d9488' : '1px solid #cbd5e1',
                          background: bs.kind === 'shift' ? '#f0fdf4' : bs.kind === 'off' ? '#fef2f2' : bs.kind === 'no_shift' ? '#f1f5f9' : '#fffbeb',
                          color: bs.kind === 'shift' ? '#15803d' : bs.kind === 'off' ? '#b91c1c' : '#334155'
                        }}
                      >
                        {bs.branchName}: {bs.label}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Branch Selector for Multi-Branch Employees */}
              {isMultiBranch && (
                <div>
                  <label style={{ display: 'block', fontWeight: 700, marginBottom: '6px', color: 'var(--text)' }}>
                    🏢 الفرع المراد تعيين وتعديل الشفت له:
                  </label>
                  <select
                    value={editBranchId}
                    onChange={(e) => setEditBranchId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: '1.5px solid #0d9488',
                      background: 'var(--surface, #fff)',
                      fontSize: '13px',
                      fontWeight: 700,
                      color: '#0f766e'
                    }}
                  >
                    {employeeBranches.map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        🏢 {b.branchName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Cross-Branch Schedule Notice */}
              {otherBranchShift && (
                <div style={{
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: '8px',
                  padding: '10px 14px',
                  fontSize: '12px',
                  color: '#1e40af',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}>
                  <span>ℹ️</span>
                  <div>
                    <strong>تنبيه تداخل:</strong> الموظف لديه شفت مسجل بـ <strong>{otherBranchShift.branchName}</strong> في نفس اليوم من <strong>{otherBranchShift.start}</strong> إلى <strong>{otherBranchShift.end}</strong>.
                  </div>
                </div>
              )}

              {/* Shift Type Radio */}
              <div>
                <label style={{ display: 'block', fontWeight: 700, marginBottom: '6px', color: 'var(--text)' }}>
                  نوع اليوم:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '10px 10px',
                      borderRadius: '8px',
                      border: editType === 'shift' ? '2px solid #10b981' : '1px solid var(--border)',
                      background: editType === 'shift' ? '#f0fdf4' : 'var(--surface-muted, #f8fafc)',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: '12.5px',
                      color: editType === 'shift' ? '#15803d' : 'var(--text)'
                    }}
                  >
                    <input
                      type="radio"
                      name="editType"
                      value="shift"
                      checked={editType === 'shift'}
                      onChange={() => setEditType('shift')}
                    />
                    🟢 وردية عمل
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '10px 10px',
                      borderRadius: '8px',
                      border: editType === 'off' ? '2px solid #ef4444' : '1px solid var(--border)',
                      background: editType === 'off' ? '#fef2f2' : 'var(--surface-muted, #f8fafc)',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: '12.5px',
                      color: editType === 'off' ? '#b91c1c' : 'var(--text)'
                    }}
                  >
                    <input
                      type="radio"
                      name="editType"
                      value="off"
                      checked={editType === 'off'}
                      onChange={() => setEditType('off')}
                    />
                    🔴 راحة أسبوعية
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '10px 10px',
                      borderRadius: '8px',
                      border: editType === 'no_shift' ? '2px solid #64748b' : '1px solid var(--border)',
                      background: editType === 'no_shift' ? '#f1f5f9' : 'var(--surface-muted, #f8fafc)',
                      cursor: 'pointer',
                      fontWeight: 700,
                      fontSize: '12.5px',
                      color: editType === 'no_shift' ? '#334155' : 'var(--text)'
                    }}
                  >
                    <input
                      type="radio"
                      name="editType"
                      value="no_shift"
                      checked={editType === 'no_shift'}
                      onChange={() => setEditType('no_shift')}
                    />
                    ⏸️ ليس له وردية
                  </label>
                </div>
              </div>

              {editType === 'shift' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div>
                      <label style={{ display: 'block', fontWeight: 700, marginBottom: '4px', color: 'var(--text)' }}>
                        موعد الحضور (Check-in):
                      </label>
                      <input
                        type="time"
                        value={editStart}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditStart(val);
                          const h = calculateHoursBetween(val, editEnd);
                          if (h > 0) setEditHours(h);
                        }}
                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: 'var(--surface, #fff)', color: 'var(--text)' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontWeight: 700, marginBottom: '4px', color: 'var(--text)' }}>
                        موعد الانصراف (Check-out):
                      </label>
                      <input
                        type="time"
                        value={editEnd}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditEnd(val);
                          const h = calculateHoursBetween(editStart, val);
                          if (h > 0) setEditHours(h);
                        }}
                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: 'var(--surface, #fff)', color: 'var(--text)' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, marginBottom: '4px', color: 'var(--text)' }}>
                      ساعات الوردية المقررة:
                    </label>
                    <input
                      type="number"
                      min="0.5"
                      max="24"
                      step="0.5"
                      value={editHours}
                      onChange={(e) => setEditHours(e.target.value)}
                      style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: 'var(--surface, #fff)', color: 'var(--text)' }}
                    />
                  </div>
                </>
              )}

              <div>
                <label style={{ display: 'block', fontWeight: 700, marginBottom: '4px', color: 'var(--text)' }}>
                  ملاحظة التعديل (اختياري):
                </label>
                <input
                  type="text"
                  placeholder="مثال: تعديل استثنائي لتغطية احتياج الفرع"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: 'var(--surface, #fff)', color: 'var(--text)' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '20px', borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setEditingDay(null)}
                style={{ padding: '8px 16px', fontSize: '13px' }}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveDayEdit}
                disabled={savingDayEdit}
                style={{
                  padding: '8px 20px',
                  fontSize: '13px',
                  fontWeight: 800,
                  background: savingDayEdit ? 'var(--muted, #94a3b8)' : 'var(--primary, #0d9488)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '8px',
                  cursor: savingDayEdit ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                {savingDayEdit ? (
                  <>
                    <span style={{ width: '14px', height: '14px', border: '2px solid #fff', borderTopColor: 'transparent', borderRadius: '50%', display: 'inline-block', animation: 'spin 0.6s linear infinite' }} />
                    <span>جاري الحفظ...</span>
                  </>
                ) : (
                  <>💾 حفظ وتثبيت الشفت</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalJSX, document.body);
  }
  return modalJSX;
}
