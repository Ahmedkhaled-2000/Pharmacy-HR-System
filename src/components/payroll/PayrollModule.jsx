import React, { useState, useEffect, useCallback, useMemo } from 'react';
import PayslipPrintModal from './PayslipPrintModal';
import { fmt, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate, isVariableScheduleEmployee } from '../../utils/latePenaltyEngine';
import { getActiveSecondment } from '../../utils/secondmentEngine';
import { printEmployeePayslipDirect } from '../../utils/printHelper';
import { getCycleDateRange } from '../../utils/periodEngine';
import { autoSettlePeriodLoans, revertPeriodLoanSettlements } from '../../utils/loansEngine';
import { isBranchMatch } from '../../utils/branchMatcher';
import { useUI } from '../../context/UIContext';
import { buildEmployeeMonthTimeline } from '../../utils/payrollTimelineHelper';

function PayrollModule({
  state,
  setState,
  saveState,
  monthPicker,
  setMonthPicker,
  exportAllPayrollExcel,
  exportEmpExcel,
  showToast
}) {
  const { showConfirm } = useUI();
  const [selectedEmpModal, setSelectedEmpModal] = useState(null);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBranch, setFilterBranch] = useState('');
  const [timelineFilter, setTimelineFilter] = useState('all');

  // Monthly Payout Cutoff Period Settings
  const [periodType, setPeriodType] = useState(() => {
    try {
      return localStorage.getItem('payroll_period_type') || state.orgSettings?.payrollPeriodType || 'cycle';
    } catch { return 'cycle'; }
  });

  const [payoutStartDay, setPayoutStartDay] = useState(() => {
    try {
      const v = localStorage.getItem('payroll_payout_start_day');
      if (v !== null) return parseInt(v, 10);
    } catch { }
    return state.orgSettings?.payrollPayoutStartDay !== undefined ? state.orgSettings.payrollPayoutStartDay : 21;
  });

  const [payoutEndDay, setPayoutEndDay] = useState(() => {
    try {
      const v = localStorage.getItem('payroll_payout_end_day');
      if (v !== null) return parseInt(v, 10);
    } catch { }
    return state.orgSettings?.payrollPayoutEndDay !== undefined ? state.orgSettings.payrollPayoutEndDay : 20;
  });

  const [customFrom, setCustomFrom] = useState(() => {
    try {
      return localStorage.getItem('payroll_custom_from') || state.orgSettings?.payrollCustomFrom || '';
    } catch { return ''; }
  });

  const [customTo, setCustomTo] = useState(() => {
    try {
      return localStorage.getItem('payroll_custom_to') || state.orgSettings?.payrollCustomTo || '';
    } catch { return ''; }
  });

  const [payoutStartTime, setPayoutStartTime] = useState(() => {
    try {
      return localStorage.getItem('payroll_payout_start_time') || state.orgSettings?.payrollPayoutStartTime || '00:00';
    } catch { return '00:00'; }
  });

  const [payoutEndTime, setPayoutEndTime] = useState(() => {
    try {
      return localStorage.getItem('payroll_payout_end_time') || state.orgSettings?.payrollPayoutEndTime || '03:00';
    } catch { return '03:00'; }
  });

  const isPeriodFrozen = Boolean(state.orgSettings?.payrollPeriodFrozen?.[monthPicker]?.isFrozen || state.orgSettings?.isPeriodFrozen);

  useEffect(() => {
    const sDay = state.orgSettings?.payrollPayoutStartDay !== undefined
      ? state.orgSettings.payrollPayoutStartDay
      : (() => { try { const v = localStorage.getItem('payroll_payout_start_day'); return v !== null && v !== '' ? parseInt(v, 10) : 21; } catch { return 21; } })();
    const eDay = state.orgSettings?.payrollPayoutEndDay !== undefined
      ? state.orgSettings.payrollPayoutEndDay
      : (() => { try { const v = localStorage.getItem('payroll_payout_end_day'); return v !== null && v !== '' ? parseInt(v, 10) : 20; } catch { return 20; } })();
    const sTime = state.orgSettings?.payrollPayoutStartTime || (() => { try { return localStorage.getItem('payroll_payout_start_time') || '00:00'; } catch { return '00:00'; } })();
    const eTime = state.orgSettings?.payrollPayoutEndTime || (() => { try { return localStorage.getItem('payroll_payout_end_time') || '03:00'; } catch { return '03:00'; } })();
    const pType = state.orgSettings?.payrollPeriodType || (() => { try { return localStorage.getItem('payroll_period_type') || 'cycle'; } catch { return 'cycle'; } })();
    const cFrom = state.orgSettings?.payrollCustomFrom || (() => { try { return localStorage.getItem('payroll_custom_from') || ''; } catch { return ''; } })();
    const cTo = state.orgSettings?.payrollCustomTo || (() => { try { return localStorage.getItem('payroll_custom_to') || ''; } catch { return ''; } })();

    setPayoutStartDay(sDay);
    setPayoutEndDay(eDay);
    setPayoutStartTime(sTime);
    setPayoutEndTime(eTime);
    setPeriodType(pType);
    setCustomFrom(cFrom);
    setCustomTo(cTo);
  }, [state.orgSettings?.payrollPayoutStartDay, state.orgSettings?.payrollPayoutEndDay, state.orgSettings?.payrollPayoutStartTime, state.orgSettings?.payrollPayoutEndTime, state.orgSettings?.payrollPeriodType, state.orgSettings?.payrollCustomFrom, state.orgSettings?.payrollCustomTo]);

  // Helper to compute date range description for active settings via Period Engine
  const getPeriodDesc = useCallback(() => {
    const range = getCycleDateRange(monthPicker, state.orgSettings);
    return `${range.label} (${payoutStartTime} إلى ${payoutEndTime})`;
  }, [monthPicker, state.orgSettings, payoutStartTime, payoutEndTime]);

  const getPayrollRangeObj = useCallback(() => {
    return getCycleDateRange(monthPicker, state.orgSettings);
  }, [monthPicker, state.orgSettings]);

  const payrollFilterFn = useCallback((d) => {
    if (!d) return false;
    const cleanDate = String(d).slice(0, 10);
    const range = getPayrollRangeObj();
    if (range) {
      return cleanDate >= range.startDate && cleanDate <= range.endDate;
    }
    return cleanDate.startsWith(monthPicker);
  }, [getPayrollRangeObj, monthPicker]);

  const employees = state.employees || [];
  const branches = state.branches || [];

  // ⚡ تسريع O(1) للوصول المباشر للفروع في جدول الرواتب
  const branchMap = useMemo(() => {
    const map = new Map();
    for (const b of branches) {
      if (b && b.id) map.set(String(b.id), b);
    }
    return map;
  }, [branches]);

  // ⚡ تسريع فائق: فهرسة نشاط الفرع (ورديات وانتدابات) مسبقاً لمنع التكرار O(E * S)
  const branchEmployeeIds = useMemo(() => {
    if (!filterBranch) return null;
    const targetObj = { id: filterBranch };
    const empIdSet = new Set();

    // 1. الموظفون المنتدبون لهذا الفرع
    for (const sec of state.secondments || []) {
      if (!sec || sec.status !== 'ACTIVE') continue;
      if (isBranchMatch(sec.targetBranchId, targetObj)) {
        if (sec.employeeId) empIdSet.add(String(sec.employeeId));
        if (sec.employeeCode) empIdSet.add(String(sec.employeeCode));
      }
    }

    // 2. الموظفون الذين لديهم ورديات مسجلة بهذا الفرع خلال الدورة
    for (const s of state.shifts || []) {
      if (!s || !s.date || !payrollFilterFn(s.date)) continue;
      if (s.status === 'cancelled' || s.isCancelled) continue;
      if (isBranchMatch(s.branchId, targetObj)) {
        if (s.employeeId) empIdSet.add(String(s.employeeId));
        if (s.employeeCode) empIdSet.add(String(s.employeeCode));
      }
    }

    return empIdSet;
  }, [filterBranch, state.secondments, state.shifts, payrollFilterFn]);

  // ⚡ فلترة قائمة الموظفين بحفظ مؤقت لمنع إعادة الحساب مع كل حركة أو رسم
  const filteredEmployees = useMemo(() => {
    const q = searchQuery ? searchQuery.trim().toLowerCase() : '';
    const targetObj = filterBranch ? { id: filterBranch } : null;

    return employees.filter((emp) => {
      if (!isEmployeeActive(emp)) return false;

      if (filterBranch) {
        const matchPrimary = isBranchMatch(emp.branchId, targetObj);
        const matchDetails = emp.branchesDetails && emp.branchesDetails.some((bd) => isBranchMatch(bd.branchId, targetObj));
        const matchArchived = emp.archivedBranchesDetails && emp.archivedBranchesDetails.some((ad) => isBranchMatch(ad.branchId, targetObj));
        const hasActivity = branchEmployeeIds ? (
          (emp.id && branchEmployeeIds.has(String(emp.id))) ||
          (emp.code && branchEmployeeIds.has(String(emp.code)))
        ) : false;

        if (!matchPrimary && !matchDetails && !matchArchived && !hasActivity) return false;
      }

      if (q) {
        const matchName = emp.name?.toLowerCase().includes(q);
        const matchNickname = emp.nickname?.toLowerCase().includes(q);
        const matchCode = emp.code?.toLowerCase().includes(q);
        if (!matchName && !matchNickname && !matchCode) return false;
      }

      return true;
    });
  }, [employees, filterBranch, branchEmployeeIds, searchQuery]);

  // ⚡ احتساب كشوف الموظفين المعروضين مسبقاً وتخزينها ذرياً لمنع تشغيل computeEmpSummary 100 مرة على كل إعادة رسم
  const employeesSummariesMap = useMemo(() => {
    const map = new Map();
    if (!state.computeEmpSummary) return map;
    for (const emp of filteredEmployees) {
      try {
        const sum = state.computeEmpSummary(emp.id, payrollFilterFn, monthPicker, filterBranch || null);
        map.set(emp.id, sum);
      } catch (err) {
        console.warn('Error computing emp summary for payroll table:', emp.id, err);
      }
    }
    return map;
  }, [filteredEmployees, state.computeEmpSummary, payrollFilterFn, monthPicker, filterBranch]);

  // ⚡ تسريع نافذة التفاصيل: حفظ مؤقت لخط زمني الشهر للموظف المختار لمنع إعادة الحساب الثقيل على كل رسم
  const selectedEmpTimeline = useMemo(() => {
    if (!selectedEmpModal) return null;
    const payrollRange = getPayrollRangeObj();
    const empSum = employeesSummariesMap.get(selectedEmpModal.id);
    return buildEmployeeMonthTimeline({
      emp: selectedEmpModal,
      month: monthPicker,
      state,
      startCutoff: payrollRange?.startDate,
      endCutoff: payrollRange?.endDate,
      selectedBranchId: filterBranch || null,
      hourlyRate: empSum?.rate || null,
      dailyRate: empSum?.dailyRate || null
    });
  }, [selectedEmpModal, monthPicker, filterBranch, state.shifts, state.requests, state.leaveRequests, state.adjustments, state.rosters, employeesSummariesMap, getPayrollRangeObj]);

  const filteredTimelineRows = useMemo(() => {
    if (!selectedEmpTimeline?.rows) return [];
    return selectedEmpTimeline.rows.filter((row) => {
      if (timelineFilter === 'shifts') return row.type === 'shift';
      if (timelineFilter === 'rests') return row.type === 'rest' || row.isRestDayWork;
      if (timelineFilter === 'leaves') return row.type === 'leave';
      if (timelineFilter === 'absences') return row.type === 'absence';
      return true;
    });
  }, [selectedEmpTimeline, timelineFilter]);

  const selectedEmpLateIncidents = useMemo(() => {
    if (!selectedEmpModal || isVariableScheduleEmployee(selectedEmpModal)) return [];
    const empSum = employeesSummariesMap.get(selectedEmpModal.id) || {};
    const list = (Array.isArray(empSum.lateIncidentsList) && empSum.lateIncidentsList.length > 0)
      ? empSum.lateIncidentsList.filter(
        (inc) =>
          (!filterBranch || String(inc.branchId) === String(filterBranch)) &&
          payrollFilterFn(inc.date)
      )
      : (state.lateIncidents || []).filter(
        (inc) =>
          String(inc.employeeId) === String(selectedEmpModal.id) &&
          inc.status !== 'cancelled' &&
          !inc.isCancelled &&
          inc.objection?.status !== 'approved' &&
          (inc.deductionMinutes > 0 || inc.penaltyAmount > 0) &&
          (!filterBranch || String(inc.branchId) === String(filterBranch)) &&
          payrollFilterFn(inc.date)
      );

    return list.map((inc) => {
      const dayAmt = computeLatenessFinancialAmount(inc.deductionMinutes || 0, selectedEmpModal, inc.branchId || filterBranch);
      const penaltyVal = dayAmt > 0 ? dayAmt : (parseFloat(inc.penaltyAmount) || 0);
      return {
        ...inc,
        calculatedPenalty: penaltyVal
      };
    });
  }, [selectedEmpModal, employeesSummariesMap, filterBranch, payrollFilterFn, state.lateIncidents]);

  const handleSavePeriodSettings = async (newType, sVal, eVal, fromVal, toVal, sTimeVal = '00:00', eTimeVal = '03:00') => {
    const updatedSettings = {
      ...(state.orgSettings || {}),
      payrollPeriodType: newType,
      payrollPayoutStartDay: parseInt(sVal, 10) || 21,
      payrollPayoutEndDay: parseInt(eVal, 10) || 20,
      payrollPayoutStartTime: sTimeVal || '00:00',
      payrollPayoutEndTime: eTimeVal || '03:00',
      payrollPayoutDay: parseInt(eVal, 10) || 20,
      payrollCustomFrom: fromVal || '',
      payrollCustomTo: toVal || ''
    };

    setPeriodType(newType);
    setPayoutStartDay(parseInt(sVal, 10) || 21);
    setPayoutEndDay(parseInt(eVal, 10) || 20);
    setPayoutStartTime(sTimeVal || '00:00');
    setPayoutEndTime(eTimeVal || '03:00');
    setCustomFrom(fromVal || '');
    setCustomTo(toVal || '');

    try {
      localStorage.setItem('payroll_period_type', newType);
      localStorage.setItem('payroll_payout_start_day', String(sVal));
      localStorage.setItem('payroll_payout_end_day', String(eVal));
      localStorage.setItem('payroll_payout_start_time', sTimeVal || '00:00');
      localStorage.setItem('payroll_payout_end_time', eTimeVal || '03:00');
      if (fromVal) localStorage.setItem('payroll_custom_from', fromVal);
      if (toVal) localStorage.setItem('payroll_custom_to', toVal);
    } catch (e) {
      console.warn('Could not save payroll cutoff to localStorage:', e);
    }

    const updatedState = { ...state, orgSettings: updatedSettings };
    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState, {
      entityType: 'orgSettings',
      entityId: 'all',
      data: updatedSettings,
      action: 'update'
    });

    if (newType === 'custom') {
      showToast?.(`✅ تم حفظ وتطبيق الفترة اليدوية المخصصة (من ${fromVal} إلى ${toVal}) على رواتب المنظومة وصفحة الموظف بنجاح`);
    } else {
      showToast?.(`✅ تم حفظ وتثبيت الدورة الشهرية (من يوم ${sVal} الساعة ${sTimeVal} حتى يوم ${eVal} الساعة ${eTimeVal}) بنجاح`);
    }
  };

  const handleToggleFreezePeriod = async () => {
    const nextStatus = !isPeriodFrozen;
    const confirmMsg = nextStatus
      ? `هل أنت متأكد من إغلاق وتجميد دورة رواتب شهر (${monthPicker})؟\nسيتم قفل تعديل البصمات والخصومات لضمان عدم تغيير المستحقات المصروفة.`
      : `هل ترغب في فك تجميد دورة رواتب شهر (${monthPicker}) للسماح بالتعديلات من الإدارة؟`;

    const isConfirmed = await showConfirm({
      title: nextStatus ? 'إغلاق وتجميد الرواتب' : 'فك تجميد الرواتب',
      message: confirmMsg,
      confirmText: nextStatus ? 'تأكيد التجميد' : 'تأكيد فك التجميد',
      cancelText: 'إلغاء وتراجع',
      type: nextStatus ? 'danger' : 'info',
      icon: nextStatus ? '🔒' : '🔓'
    });
    if (!isConfirmed) return;

    const frozenMap = { ...(state.orgSettings?.payrollPeriodFrozen || {}) };
    frozenMap[monthPicker] = {
      isFrozen: nextStatus,
      frozenAt: new Date().toISOString(),
      frozenBy: 'الإدارة العليا'
    };

    const updatedSettings = {
      ...(state.orgSettings || {}),
      payrollPeriodFrozen: frozenMap
    };

    let updatedLoans = state.loans;
    let updatedRequests = state.requests;
    let settledCount = 0;
    let revertedCount = 0;

    if (nextStatus) {
      const settlementRes = autoSettlePeriodLoans(monthPicker, state);
      updatedLoans = settlementRes.updatedLoans;
      updatedRequests = settlementRes.updatedRequests;
      settledCount = settlementRes.settledCount;
    } else {
      const revertRes = revertPeriodLoanSettlements(monthPicker, state);
      updatedLoans = revertRes.updatedLoans;
      updatedRequests = revertRes.updatedRequests;
      revertedCount = revertRes.revertedCount;
    }

    const updatedState = {
      ...state,
      orgSettings: updatedSettings,
      loans: updatedLoans,
      requests: updatedRequests
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);

    showToast?.(
      nextStatus
        ? `🔒 تم تجميد دورة رواتب شهر (${monthPicker}) بنجاح${settledCount > 0 ? ` وتوثيق خصم (${settledCount}) سلفة وقسط آلياً` : ''}`
        : `🔓 تم فك تجميد دورة رواتب شهر (${monthPicker})${revertedCount > 0 ? ` وإلغاء قيود (${revertedCount}) تسوية آلية` : ''}`
    );
  };

  return (
    <div className="bylaws-card" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            💰 إدارة كشوف رواتب الموظفين وإصدار الـ PDF
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            احتساب الاستحقاقات والخصومات والمكافآت وتحديد بداية ونهاية فترة تقفيل الرواتب الشهري
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="btn btn-start" onClick={exportAllPayrollExcel}>
            📊 تصدير شيت إكسيل الرواتب الشامل
          </button>
        </div>
      </div>

      {/* Payout Period Cutoff Setting Card */}
      <div style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', color: '#fff', padding: '18px 22px', borderRadius: '14px', marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h4 style={{ margin: '0 0 4px 0', fontSize: '16px' }}>🗓️ تحديد فترة إصدار وتقفيل الرواتب الشهري الثابت واليدوي</h4>
            <span style={{ fontSize: '13px', opacity: 0.95 }}>
              الفترة النشطة المعتمدة للرواتب وصفحة الموظف: <strong style={{ textDecoration: 'underline', color: '#fef08a' }}>{getPeriodDesc()}</strong>
            </span>
          </div>

          <div style={{ display: 'flex', background: 'rgba(0,0,0,0.2)', padding: '4px', borderRadius: '10px', gap: '4px' }}>
            <button
              type="button"
              onClick={() => handleSavePeriodSettings('cycle', payoutStartDay, payoutEndDay, customFrom, customTo)}
              style={{
                border: 'none',
                background: periodType === 'cycle' ? '#fff' : 'transparent',
                color: periodType === 'cycle' ? '#0f766e' : '#fff',
                fontWeight: 'bold',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '12.5px',
                cursor: 'pointer'
              }}
            >
              📅 دورة شهرية بالأيام
            </button>
            <button
              type="button"
              onClick={() => handleSavePeriodSettings('custom', payoutStartDay, payoutEndDay, customFrom || `${monthPicker}-01`, customTo || `${monthPicker}-30`)}
              style={{
                border: 'none',
                background: periodType === 'custom' ? '#fff' : 'transparent',
                color: periodType === 'custom' ? '#0f766e' : '#fff',
                fontWeight: 'bold',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '12.5px',
                cursor: 'pointer'
              }}
            >
              📆 فترة مخصصة يدوياً (من - إلى)
            </button>
          </div>
        </div>

        {/* Freeze Period Alert / Action Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: isPeriodFrozen ? 'rgba(239, 68, 68, 0.25)' : 'rgba(0,0,0,0.15)', padding: '10px 16px', borderRadius: '10px', flexWrap: 'wrap', gap: '10px', border: isPeriodFrozen ? '1px solid #fca5a5' : '1px solid rgba(255,255,255,0.2)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '20px' }}>{isPeriodFrozen ? '🔒' : '🔓'}</span>
            <div>
              <span style={{ fontWeight: '800', fontSize: '13.5px', color: isPeriodFrozen ? '#fee2e2' : '#fff' }}>
                حالة دورة رواتب شهر ({monthPicker}): {isPeriodFrozen ? 'مغلقة ومجمدة رسمياً' : 'مفتوحة وقابلة للتعديل'}
              </span>
              <div style={{ fontSize: '11.5px', opacity: 0.9 }}>
                {isPeriodFrozen ? 'تم قفل تعديل البصمات والخصومات لهذا الشهر لضمان عدم تغيير المستحقات المصروفة' : 'يمكن للإدارة ومدراء الفروع تسجيل وتعديل البصمات والجزاءات'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleToggleFreezePeriod}
            style={{
              background: isPeriodFrozen ? '#22c55e' : '#ef4444',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '7px 16px',
              fontWeight: '800',
              fontSize: '12.5px',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0,0,0,0.2)'
            }}
          >
            {isPeriodFrozen ? '🔓 فك تجميد دورة الرواتب' : '🔒 إغلاق وتجميد دورة الرواتب'}
          </button>
        </div>

        {periodType === 'cycle' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'rgba(255,255,255,0.1)', padding: '14px 18px', borderRadius: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
              {/* Start Cutoff */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(0,0,0,0.15)', padding: '8px 14px', borderRadius: '10px' }}>
                <span style={{ fontSize: '15px' }}>🚩</span>
                <label style={{ fontSize: '13px', fontWeight: 'bold' }}>من يوم (الشهر السابق):</label>
                <select
                  value={payoutStartDay}
                  onChange={(e) => handleSavePeriodSettings('cycle', e.target.value, payoutEndDay, customFrom, customTo, payoutStartTime, payoutEndTime)}
                  style={{ padding: '5px 10px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>يوم {d}</option>
                  ))}
                </select>

                <label style={{ fontSize: '13px', fontWeight: 'bold', marginRight: '6px' }}>الساعة:</label>
                <input
                  type="time"
                  value={payoutStartTime}
                  onChange={(e) => handleSavePeriodSettings('cycle', payoutStartDay, payoutEndDay, customFrom, customTo, e.target.value, payoutEndTime)}
                  style={{ padding: '4px 8px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
                />
              </div>

              {/* End Cutoff */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(0,0,0,0.15)', padding: '8px 14px', borderRadius: '10px' }}>
                <span style={{ fontSize: '15px' }}>🏁</span>
                <label style={{ fontSize: '13px', fontWeight: 'bold' }}>إلى يوم (الشهر الحالي):</label>
                <select
                  value={payoutEndDay}
                  onChange={(e) => handleSavePeriodSettings('cycle', payoutStartDay, e.target.value, customFrom, customTo, payoutStartTime, payoutEndTime)}
                  style={{ padding: '5px 10px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>يوم {d}</option>
                  ))}
                </select>

                <label style={{ fontSize: '13px', fontWeight: 'bold', marginRight: '6px' }}>الساعة:</label>
                <input
                  type="time"
                  value={payoutEndTime}
                  onChange={(e) => handleSavePeriodSettings('cycle', payoutStartDay, payoutEndDay, customFrom, customTo, payoutStartTime, e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
                />
              </div>
            </div>

            <div style={{ fontSize: '12px', opacity: 0.95, color: '#fef08a' }}>
              ⚡ <strong>نظام الترحيل التلقائي:</strong> عند حلول موعد نهاية الدورة (يوم {payoutEndDay} الساعة {payoutEndTime}) يتم تلقائياً ترحيل وتجديد التصفية لبدء دورة الشهر الجديد في صفحة الموظف وشاشات الإدارة.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', background: 'rgba(255,255,255,0.1)', padding: '12px 16px', borderRadius: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <label style={{ fontSize: '13px', fontWeight: 'bold' }}>من تاريخ:</label>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <label style={{ fontSize: '13px', fontWeight: 'bold' }}>إلى تاريخ:</label>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#fff', color: '#0f766e', fontWeight: 'bold', fontSize: '13px' }}
              />
            </div>

            <button
              type="button"
              onClick={() => handleSavePeriodSettings('custom', payoutStartDay, payoutEndDay, customFrom, customTo, payoutStartTime)}
              style={{
                border: 'none',
                background: '#fef08a',
                color: '#854d0e',
                fontWeight: '900',
                padding: '7px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                cursor: 'pointer'
              }}
            >
              💾 تطبيق وحفظ الفترة يدوياً
            </button>
          </div>
        )}
      </div>

      {/* Filter and Search Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="text"
            placeholder="🔍 بحث بالاسم أو الكود..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid var(--border)', width: '220px' }}
          />

          <select
            value={filterBranch}
            onChange={(e) => setFilterBranch(e.target.value)}
            style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid var(--border)' }}
          >
            <option value="">🏢 جميع الفروع</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>شهر التقرير:</label>
          <input
            type="month"
            value={monthPicker}
            onChange={(e) => { const v = e.target.value; React.startTransition(() => { setMonthPicker(v); }); }}
            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
          />
        </div>
      </div>

      {/* Employees Payroll Table */}
      <div className="table-responsive">
        <table className="bylaws-table">
          <thead>
            <tr>
              <th>كود الموظف</th>
              <th>اسم الموظف</th>
              <th>ساعات العمل بالفترة</th>
              <th>المكافآت</th>
              <th>الخصومات والغيابات</th>
              <th>صافي المرتب المستحق للفترة</th>
              <th>العمليات والطباعة</th>
            </tr>
          </thead>
          <tbody>
            {filteredEmployees.length === 0 ? (
              <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا يوجد موظفين يطابقون خيارات البحث.</td></tr>
            ) : (
              filteredEmployees.map((emp) => {
                const isMultiBranch = emp.branchesDetails && emp.branchesDetails.length > 1;
                let branchNameDisplay = branchMap.get(String(emp.branchId))?.name || 'المركز الرئيسي';

                const filterBranchObj = filterBranch ? { id: filterBranch } : null;
                const archivedMatch = filterBranch && Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.find(ad => isBranchMatch(ad.branchId, filterBranchObj));
                if (archivedMatch && String(emp.branchId) !== String(filterBranch)) {
                  const newBName = branchMap.get(String(emp.branchId))?.name || 'فرع آخر';
                  branchNameDisplay = `${branchMap.get(String(filterBranch))?.name || 'الفرع السابق'} 🚀 (نُقل إلى ${newBName})`;
                } else if (isMultiBranch) {
                  if (filterBranch) {
                    const targetB = branchMap.get(String(filterBranch));
                    const isTerm = emp.branchesDetails?.some((bd) => String(bd.branchId) === String(filterBranch) && (bd.status === 'cycle_terminated' || bd.isTerminatedInCycle));
                    branchNameDisplay = (targetB?.name || 'فرع مخصص') + (isTerm ? ' (منتهي خلال الدورة)' : '');
                  } else {
                    branchNameDisplay = emp.branchesDetails.map((bd) => {
                      const brObj = branchMap.get(String(bd.branchId));
                      const isTerm = bd.status === 'cycle_terminated' || bd.isTerminatedInCycle;
                      return (brObj?.name || bd.branchId) + (isTerm ? ' 🔒(منتهي)' : '');
                    }).join(' + ');
                  }
                }

                const empSum = employeesSummariesMap.get(emp.id) || (state.computeEmpSummary
                  ? state.computeEmpSummary(emp.id, payrollFilterFn, monthPicker, filterBranch || null)
                  : { hours: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, approvedOvertimeHours: 0, overtimeEarnings: 0 });

                const totalDed = empSum.totalDeduction || 0;

                return (
                  <tr key={emp.id}>
                    <td style={{ fontWeight: '700' }}>{emp.code}</td>
                    <td>
                      <div style={{ fontWeight: '800', fontSize: '13.5px', color: 'var(--text)' }}>
                        {getEmpDisplayName(emp)}
                      </div>
                      {emp.nickname && emp.nickname.trim() !== emp.name?.trim() && (
                        <div style={{ fontSize: '11px', color: 'var(--muted)', fontWeight: 'normal', marginTop: '1px' }}>
                          الاسم الرسمي: {emp.name}
                        </div>
                      )}
                      <div style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        marginTop: '3px',
                        background: 'rgba(13, 148, 136, 0.08)',
                        color: '#0d9488',
                        padding: '1px 7px',
                        borderRadius: '6px',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        border: '1px solid rgba(13, 148, 136, 0.2)'
                      }}>
                        <span>🏬 {branchNameDisplay}</span>
                      </div>
                      {isVariableScheduleEmployee(emp) && (
                        <div style={{ marginTop: '3px' }}>
                          <span style={{ background: '#ede9fe', color: '#6d28d9', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', border: '1px solid #c4b5fd' }}>
                            ⏱️ مواعيد متغيرة
                          </span>
                        </div>
                      )}
                      {(() => {
                        const sec = getActiveSecondment(emp.id, null, state);
                        if (!sec) return null;
                        return (
                          <div style={{ marginTop: '3px' }}>
                            <span style={{ background: '#ecfdf5', color: '#047857', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', border: '1px solid #a7f3d0' }}>
                              🔀 منتدب: {sec.targetBranchName || 'فرع آخر'} ({sec.scheduleType === 'variable' ? 'مواعيد متغيرة' : 'جدول محدد'})
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    <td>
                      <strong style={{ color: '#0f766e' }}>{empSum.hours || 0} س أساسي</strong>
                      {empSum.approvedOvertimeHours > 0 && (
                        <div style={{ fontSize: '11.5px', color: '#15803d', fontWeight: 'bold' }}>
                          ⭐ +{empSum.approvedOvertimeHours} س إضافي (+{fmt(empSum.overtimeEarnings)} ج.م)
                        </div>
                      )}
                      {empSum.pendingOvertimeHours > 0 && (
                        <div style={{ fontSize: '11px', color: '#b45309', fontWeight: 'bold' }}>
                          ⏳ +{empSum.pendingOvertimeHours} س إضافي معلق
                        </div>
                      )}
                      <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>({fmt(empSum.baseEarnings)} ج.م أساسي)</div>
                      {empSum.dailyAllowanceTotal > 0 && (
                        <div style={{ fontSize: '11px', color: '#0284c7', fontWeight: 'bold', marginTop: '2px' }}>
                          ☕ بدل حضور: +{fmt(empSum.dailyAllowanceTotal)} ج.م ({empSum.attendedDaysCount} يوم)
                        </div>
                      )}
                      {empSum.totalAllowances > 0 && (
                        <div style={{ fontSize: '11px', color: '#1d4ed8', fontWeight: 'bold', marginTop: '1px' }}>
                          🎁 إجمالي بدلات: +{fmt(empSum.totalAllowances)} ج.م
                        </div>
                      )}
                    </td>
                    <td style={{ color: '#16a34a', fontWeight: '700' }}>
                      {empSum.totalBonus > 0 ? `+${fmt(empSum.totalBonus)} ج.م` : '0 ج.م'}
                    </td>
                    <td style={{ color: '#dc2626', fontWeight: '700' }}>
                      {totalDed > 0 ? `-${fmt(totalDed)} ج.م` : '0 ج.م'}
                      {empSum.manualDeduction > 0 && (
                        <div style={{ fontSize: '11px', color: '#b91c1c', fontWeight: 'bold', marginTop: '3px', background: '#fee2e2', padding: '1px 6px', borderRadius: '4px', display: 'inline-block' }}>
                          منها {fmt(empSum.manualDeduction)} ج.م جزاءات/عجز
                        </div>
                      )}
                    </td>
                    <td style={{ color: '#0d9488', fontWeight: '900', fontSize: '15px' }}>
                      {fmt(empSum.netSalary)} ج.م
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        <button
                          className="btn btn-start"
                          style={{ padding: '4px 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
                          title="طباعة رسمية مباشرة (مطابقة لنظام عقد العمل)"
                          onClick={() => {
                            printEmployeePayslipDirect({
                              emp,
                              month: monthPicker,
                              shifts: state.shifts || [],
                              adjustments: state.adjustments || [],
                              branches,
                              orgSettings: state.orgSettings || {},
                              computeEmpSummary: state.computeEmpSummary,
                              selectedBranchId: filterBranch || null,
                              state
                            });
                          }}
                        >
                          🖨️ طباعة الكشف
                        </button>
                        <button
                          className="btn btn-ghost"
                          style={{ padding: '4px 8px', fontSize: '12px', whiteSpace: 'nowrap' }}
                          title="عرض تفاصيل الحساب"
                          onClick={() => setSelectedEmpModal(emp)}
                        >
                          🔍 تفاصيل
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Salary Detail & PDF Modal */}
      {selectedEmpModal && (() => {
        const empSalary = parseFloat(selectedEmpModal.salary) || 0;
        const empSum = employeesSummariesMap.get(selectedEmpModal.id) || (state.computeEmpSummary
          ? state.computeEmpSummary(selectedEmpModal.id, payrollFilterFn, monthPicker, filterBranch || null)
          : { hours: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, absenceDaysCount: 0, approvedOvertimeHours: 0, pendingOvertimeHours: 0, overtimeEarnings: 0 });

        const totalDed = empSum.totalDeduction || 0;

        return (
          <div className="modal-backdrop">
            <div className="modal-content card" style={{ maxWidth: '1100px', width: '96%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div>
                  <h3 style={{ margin: 0, color: '#0d9488' }}>
                    💵 كشف مفردات راتب الموظف: {selectedEmpModal.name}
                  </h3>
                  <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                    كود الموظف: {selectedEmpModal.code} | المسمى الوظيفي: {selectedEmpModal.jobTitle} | الفترة: <strong style={{ color: '#0f766e' }}>{getPeriodDesc()}</strong>
                  </span>
                </div>
                <button className="btn btn-ghost" onClick={() => setSelectedEmpModal(null)}>✕ إغلاق</button>
              </div>

              {selectedEmpModal.noMonthlySchedule && (
                <div style={{ background: '#f5f3ff', border: '1.5px solid #c4b5fd', color: '#5b21b6', padding: '12px 16px', borderRadius: '10px', marginBottom: '16px', fontSize: '13px', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <span>⏱️ نظام الدوام: مواعيد متغيرة (ليس له جدول شهري) — احتساب الراتب كلياً على الساعات الفعلية للبصمة</span>
                  <span style={{ background: '#ede9fe', padding: '4px 12px', borderRadius: '8px', fontSize: '12px', color: '#6d28d9' }}>
                    🛋️ أيام الراحة الأسبوعية: {(selectedEmpModal.weeklyRestDays || ['الجمعة']).join('، ')}
                  </span>
                </div>
              )}

              {/* Salary Breakdown */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px', marginBottom: '20px' }}>
                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>1. الراتب التعاقدي / المعيار المعتمد</span>
                  <h4 style={{ margin: '4px 0 0 0', color: 'var(--primary-dark)' }}>{empSalary.toLocaleString()} ج.م</h4>
                </div>

                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>2. ساعات العمل والإجازات المدفوعة</span>
                  <h4 style={{ margin: '4px 0 0 0', color: 'var(--primary-dark)' }}>{fmt(empSum.hours || 0)} ساعة ({fmt(empSum.baseEarnings)} ج.م)</h4>
                  {empSum.paidLeaveDaysCount > 0 && (
                    <div style={{ fontSize: '11px', color: '#0f766e', marginTop: '3px', fontWeight: 'bold' }}>
                      عمل فعلي: {fmt(empSum.actualWorkedHours ?? (empSum.hours - empSum.paidLeaveHours))} س | 🌴 إجازات مدفوعة: {empSum.paidLeaveDaysCount} يوم ({fmt(empSum.paidLeaveHours)} س - +{fmt(empSum.paidLeaveEarnings)} ج.م)
                    </div>
                  )}
                </div>

                {(empSum.approvedOvertimeHours > 0 || empSum.pendingOvertimeHours > 0) && (
                  <div style={{ background: '#f0fdf4', padding: '14px', borderRadius: '10px', border: '1px solid #86efac' }}>
                    <span style={{ fontSize: '12px', color: '#166534', fontWeight: 'bold' }}>⭐ الوقت الإضافي</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#15803d' }}>
                      +{fmt(empSum.overtimeEarnings)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#166534', marginTop: '2px' }}>
                      {empSum.approvedOvertimeHours > 0 && `معتمد: ${empSum.approvedOvertimeHours} ساعة (${fmt(empSum.overtimeEarnings)} ج.م)`}
                      {empSum.pendingOvertimeHours > 0 && ` | ⏳ معلق: ${empSum.pendingOvertimeHours} ساعة`}
                    </div>
                  </div>
                )}

                {empSum.totalAllowances > 0 && (
                  <div style={{ background: '#eff6ff', padding: '14px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                    <span style={{ fontSize: '12px', color: '#1e40af', fontWeight: 'bold' }}>3. البدلات والمستحقات الإضافية</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#1d4ed8' }}>
                      +{fmt(empSum.totalAllowances)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#1e40af', marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      {empSum.dailyAllowanceTotal > 0 && (
                        <div style={{ fontWeight: 'bold', color: '#0369a1' }}>
                          ☕ بدل حضور يومي: +{fmt(empSum.dailyAllowanceTotal)} ج.م ({empSum.attendedDaysCount || 0} يوم × {fmt(empSum.dailyAllowanceAmount || empSum.totalDailyAllowanceRate || 0)} ج.م)
                        </div>
                      )}
                      {empSum.totalSecondmentAllowance > 0 && (
                        <div style={{ fontWeight: 'bold', color: '#047857' }}>
                          🔄 بدل انتداب: +{fmt(empSum.totalSecondmentAllowance)} ج.م
                        </div>
                      )}
                      <div>
                        {empSum.managementAllowance > 0 && `إدارة: ${fmt(empSum.managementAllowance)} ج.م | `}
                        {empSum.transportAllowance > 0 && `مواصلات: ${fmt(empSum.transportAllowance)} ج.م | `}
                        {Array.isArray(empSum.extraAllowances) && empSum.extraAllowances.length > 0
                          ? empSum.extraAllowances.map(a => `${a.title || 'إضافي'}: ${fmt(a.amount)} ج.م`).join(' | ')
                          : (empSum.extraAllowance > 0 && `${empSum.extraAllowanceTitle || 'إضافي'}: ${fmt(empSum.extraAllowance)} ج.م`)}
                      </div>
                    </div>
                  </div>
                )}

                <div style={{ background: '#f0fdf4', padding: '14px', borderRadius: '10px', border: '1px solid #bbf7d0' }}>
                  <span style={{ fontSize: '12px', color: '#166534' }}>{empSum.totalAllowances > 0 ? '4.' : '3.'} المكافآت والحوافز</span>
                  <h4 style={{ margin: '4px 0 0 0', color: '#15803d' }}>
                    +{fmt(empSum.totalBonus)} ج.م
                  </h4>
                </div>

                {empSum.lateDeduction > 0 && (
                  <div style={{ background: '#fff7ed', padding: '14px', borderRadius: '10px', border: '1px solid #fed7aa' }}>
                    <span style={{ fontSize: '12px', color: '#c2410c' }}>⏱️ خصومات التأخير اللائحي</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#ea580c' }}>
                      -{fmt(empSum.lateDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#9a3412', marginTop: '2px' }}>
                      خصم {empSum.lateDeductionMinutes} دقيقة ({empSum.lateIncidentsCount} واقعة تأخير)
                    </div>
                  </div>
                )}

                {(empSum.absenceDaysCount > 0 || empSum.absenceDeduction > 0) && (
                  <div style={{ background: '#fef2f2', padding: '14px', borderRadius: '10px', border: '1px solid #fecaca' }}>
                    <span style={{ fontSize: '12px', color: '#991b1b' }}>🚫 الغياب بدون إذن (غير مدفوع)</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#dc2626' }}>
                      عدد {empSum.absenceDaysCount} يوم غياب
                    </h4>
                    <div style={{ fontSize: '11px', color: '#7f1d1d', marginTop: '2px' }}>
                      غير مدفوع (0 ساعة عمل / 0.00 ج.م خصم إضافي)
                    </div>
                  </div>
                )}

                {(empSum.loansDeduction > 0 || empSum.loanDeduction > 0) && (
                  <div style={{ background: '#fef2f2', padding: '14px', borderRadius: '10px', border: '1.5px solid #fca5a5' }}>
                    <span style={{ fontSize: '12px', color: '#991b1b', fontWeight: 'bold' }}>💳 السلف والأقساط الشهرية</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#b91c1c' }}>
                      -{fmt(empSum.loansDeduction || empSum.loanDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#7f1d1d', marginTop: '2px' }}>
                      خصم دوري آلي من راتب الدورة ({empSum.loansBreakdown?.length || 1} بند)
                    </div>
                  </div>
                )}

                {empSum.manualDeduction > 0 && (
                  <div style={{ background: '#fef2f2', padding: '14px', borderRadius: '10px', border: '1.5px solid #f87171' }}>
                    <span style={{ fontSize: '12px', color: '#991b1b', fontWeight: 'bold' }}>⚖️ جزاءات واستقطاعات إدارية / عجز جرد</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#b91c1c' }}>
                      -{fmt(empSum.manualDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#7f1d1d', marginTop: '2px' }}>
                      خصومات وجزاءات إدارية وعجز جرد معتمد ({empSum.manualDeductionsList?.length || 1} بند)
                    </div>
                  </div>
                )}

                <div style={{ background: '#fef2f2', padding: '14px', borderRadius: '10px', border: '1px solid #fecaca' }}>
                  <span style={{ fontSize: '12px', color: '#991b1b' }}>إجمالي الخصومات الشاملة</span>
                  <h4 style={{ margin: '4px 0 0 0', color: '#dc2626' }}>
                    -{fmt(totalDed)} ج.م
                  </h4>
                </div>
              </div>

              {/* Full Month Chronological Timeline Table (سجل الشهر بالكامل بالتسلسل الزمني الدقيق: ورديات، راحات أسبوعية، إجازات) */}
              {(() => {
                const timeline = selectedEmpTimeline;
                if (!timeline) return null;
                const payrollRange = getPayrollRangeObj();

                return (
                  <div style={{ marginBottom: '22px', background: 'var(--surface)', border: '1.5px solid #0d9488', borderRadius: '12px', padding: '16px', boxShadow: '0 2px 8px rgba(13,148,136,0.06)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                      <div>
                        <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#0d9488', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>📅</span> سجل أيام وورديات وراحات وإجازات الشهر بالكامل بالتسلسل الزمني ({timeline.rows.length} يوم)
                        </h4>
                        <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                          الفترة المالية المعتمدة: من <strong>{payrollRange?.startDate}</strong> إلى <strong>{payrollRange?.endDate}</strong> (التسلسل الكامل لدورة الشهر بدون استثناء)
                        </span>
                      </div>

                      {/* Summary stats pills */}
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                          🟢 ورديات: {timeline.stats.workedShiftsCount} ({fmt(timeline.stats.totalRegularHours)} س أساسي{timeline.stats.totalOvertimeHours > 0 ? ` + ${fmt(timeline.stats.totalOvertimeHours)} س إضافي` : ''})
                        </span>
                        <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                          🛋️ راحات أسبوعية: {timeline.stats.restDaysCount}{timeline.stats.restDaysWorkCount > 0 ? ` (+${timeline.stats.restDaysWorkCount} عمل راحة)` : ''}
                        </span>
                        <span style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                          🌴 إجازات: {timeline.stats.leavesCount} ({timeline.stats.paidLeavesCount || 0} مدفوعة{timeline.stats.unpaidLeavesCount > 0 ? ` | ${timeline.stats.unpaidLeavesCount} بدون أجر` : ''})
                        </span>
                        {timeline.stats.absenceDaysCount > 0 && (
                          <span style={{ background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                            🚫 غياب: {timeline.stats.absenceDaysCount}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 🔄 بطاقة ملخص ساعات وبدلات الانتداب المعتمدة */}
                    {Boolean(
                      timeline.stats.secondmentShiftsCount > 0 ||
                      empSum.secondmentAllowance > 0 ||
                      timeline.rows.some(r => r.isSecondment)
                    ) && (
                        <div style={{
                          background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)',
                          border: '1.5px solid #93c5fd',
                          borderRadius: '10px',
                          padding: '10px 14px',
                          marginBottom: '12px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '10px'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '18px' }}>🔄</span>
                            <div>
                              <div style={{ fontWeight: 800, color: '#1e40af', fontSize: '13px' }}>
                                ملخص ساعات وتكليف الانتداب خلال الدورة
                              </div>
                              <div style={{ fontSize: '11px', color: '#3b82f6' }}>
                                تطبيق معيار أجور الصيدليات المعتمد (/26) لساعات الفرع المستضيف
                              </div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                            <span style={{ background: '#fff', color: '#0f766e', border: '1px solid #99f6e4', padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800 }}>
                              🏢 ساعات الفرع الأساسي: {fmt(timeline.stats.homeBranchRegularHours || 0)} س{timeline.stats.homeBranchOvertimeHours > 0 ? ` (+${fmt(timeline.stats.homeBranchOvertimeHours)} س إضافي)` : ''}
                            </span>
                            <span style={{ background: '#fff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800 }}>
                              🔄 ساعات فرع الانتداب: {fmt(timeline.stats.secondmentRegularHours || 0)} س{timeline.stats.secondmentOvertimeHours > 0 ? ` (+${fmt(timeline.stats.secondmentOvertimeHours)} س إضافي)` : ''}
                            </span>
                            {(empSum.totalSecondmentAllowance > 0 || empSum.secondmentAllowance > 0 || timeline.stats.totalSecondmentAllowance > 0) && (
                              <span style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800 }}>
                                🎁 بدل انتداب مستحق: {fmt(empSum.totalSecondmentAllowance || empSum.secondmentAllowance || timeline.stats.totalSecondmentAllowance || 0)} ج.م
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                    {/* Filter buttons */}
                    <div style={{ display: 'flex', gap: '6px', marginBottom: '12px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setTimelineFilter('all')}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '6px',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          border: timelineFilter === 'all' ? '1.5px solid #0d9488' : '1px solid var(--border)',
                          background: timelineFilter === 'all' ? '#0d9488' : 'var(--surface-muted)',
                          color: timelineFilter === 'all' ? '#fff' : 'var(--text)'
                        }}
                      >
                        الكل ({timeline.rows.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setTimelineFilter('shifts')}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '6px',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          border: timelineFilter === 'shifts' ? '1.5px solid #16a34a' : '1px solid var(--border)',
                          background: timelineFilter === 'shifts' ? '#16a34a' : 'var(--surface-muted)',
                          color: timelineFilter === 'shifts' ? '#fff' : 'var(--text)'
                        }}
                      >
                        🟢 الورديات الفعلية ({timeline.stats.workedShiftsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setTimelineFilter('rests')}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '6px',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          border: timelineFilter === 'rests' ? '1.5px solid #0284c7' : '1px solid var(--border)',
                          background: timelineFilter === 'rests' ? '#0284c7' : 'var(--surface-muted)',
                          color: timelineFilter === 'rests' ? '#fff' : 'var(--text)'
                        }}
                      >
                        🛋️ الراحات الأسبوعية ({timeline.stats.restDaysCount + timeline.stats.restDaysWorkCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setTimelineFilter('leaves')}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '6px',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          border: timelineFilter === 'leaves' ? '1.5px solid #d97706' : '1px solid var(--border)',
                          background: timelineFilter === 'leaves' ? '#d97706' : 'var(--surface-muted)',
                          color: timelineFilter === 'leaves' ? '#fff' : 'var(--text)'
                        }}
                      >
                        🌴 الإجازات ({timeline.stats.leavesCount})
                      </button>
                      {timeline.stats.absenceDaysCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setTimelineFilter('absences')}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '6px',
                            fontSize: '11.5px',
                            fontWeight: 'bold',
                            cursor: 'pointer',
                            border: timelineFilter === 'absences' ? '1.5px solid #dc2626' : '1px solid var(--border)',
                            background: timelineFilter === 'absences' ? '#dc2626' : 'var(--surface-muted)',
                            color: timelineFilter === 'absences' ? '#fff' : 'var(--text)'
                          }}
                        >
                          🚫 الغيابات ({timeline.stats.absenceDaysCount})
                        </button>
                      )}
                    </div>

                    <div style={{ overflowX: 'auto', maxHeight: '420px', overflowY: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px', textAlign: 'center', background: 'var(--surface)', border: '1px solid var(--border)' }}>
                        <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                          <tr style={{ background: '#f1f5f9', color: '#1e293b', borderBottom: '2px solid #cbd5e1' }}>
                            <th style={{ padding: '6px 8px', width: '4%' }}>#</th>
                            <th style={{ padding: '6px 8px', width: '18%' }}>اليوم والتاريخ</th>
                            <th style={{ padding: '6px 8px', width: '18%' }}>نوع اليوم / التصنيف</th>
                            <th style={{ padding: '6px 8px', width: '9%' }}>وقت الدخول</th>
                            <th style={{ padding: '6px 8px', width: '9%' }}>وقت الخروج</th>
                            <th style={{ padding: '6px 8px', width: '7%' }}>البريك</th>
                            <th style={{ padding: '6px 8px', width: '15%' }}>ساعات العمل</th>
                            <th style={{ padding: '6px 8px', width: '12%' }}>الأجر / الأثر المالي</th>
                            <th style={{ padding: '6px 8px', width: '18%', textAlign: 'right' }}>البيان والملاحظات والسبب</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredTimelineRows.length === 0 ? (
                            <tr>
                              <td colSpan={9} style={{ padding: '16px', color: 'var(--muted)' }}>
                                لا توجد سجلات تطابق الفلتر المختار
                              </td>
                            </tr>
                          ) : (
                            filteredTimelineRows.map((row) => {
                              const isShift = row.type === 'shift';
                              const isRest = row.type === 'rest';
                              const isLeave = row.type === 'leave';
                              const isAbs = row.type === 'absence';
                              const isPre = row.type === 'pre_hire';

                              let rowBg = '#fff';
                              if (isShift) {
                                if (row.isRejectedPhoto) rowBg = '#fef2f2';
                                else if (row.isRestDayWork) rowBg = '#f0fdf4';
                                else if (row.hasPerm) rowBg = '#fefce8';
                                else if (row.seq % 2 === 0) rowBg = '#f8fafc';
                              } else if (isRest) {
                                rowBg = '#f0f9ff';
                              } else if (isLeave) {
                                rowBg = row.isUnpaid ? '#f8fafc' : '#f0fdf4';
                              } else if (isAbs) {
                                rowBg = '#fee2e2';
                              } else if (isPre) {
                                rowBg = '#f8fafc';
                              }

                              return (
                                <tr key={row.id} style={{ background: rowBg, borderBottom: '1px solid var(--border)' }}>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold', color: 'var(--muted)' }}>
                                    {row.seq}
                                  </td>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold' }}>
                                    <div style={{ color: isRest ? '#0369a1' : (isLeave ? (row.isUnpaid ? '#64748b' : '#15803d') : (isAbs ? '#dc2626' : 'var(--text)')) }}>
                                      {row.dayName} {row.date}
                                    </div>
                                    {row.hasPerm && (
                                      <span style={{ fontSize: '9px', color: '#b45309', display: 'block', marginTop: '1px' }}>
                                        ⏰ إذن رسمي معتمد
                                      </span>
                                    )}
                                  </td>
                                  <td style={{ padding: '5px 8px' }}>
                                    {isShift ? (
                                      <div>
                                        <span style={{
                                          background: row.isSecondment ? '#eff6ff' : (row.isRestDayWork ? '#e0f2fe' : (row.isSwapped ? '#fef3c7' : '#dcfce7')),
                                          color: row.isSecondment ? '#1d4ed8' : (row.isRestDayWork ? '#0369a1' : (row.isSwapped ? '#b45309' : '#15803d')),
                                          border: `1px solid ${row.isSecondment ? '#bfdbfe' : (row.isRestDayWork ? '#bae6fd' : (row.isSwapped ? '#fde68a' : '#86efac'))}`,
                                          padding: '2px 6px',
                                          borderRadius: '4px',
                                          fontWeight: 'bold',
                                          fontSize: '10px',
                                          display: 'inline-block'
                                        }}>
                                          {row.isSecondment ? `🔄 وردية انتداب (${row.targetBranchName || row.branchName || 'فرع الانتداب'})` : (row.isRestDayWork ? '🛋️ عمل في يوم راحة' : (row.isSwapped ? '🔄 وردية متبدلة' : '🟢 وردية عمل'))}
                                        </span>
                                        {row.isSecondment && (
                                          <div style={{ fontSize: '9px', color: '#1e40af', marginTop: '2px', fontWeight: 'bold' }}>
                                            سعر ساعة الانتداب: {fmt(row.shiftRate || row.hourlyRate)} ج.م/س
                                          </div>
                                        )}
                                        {row.isRestDayWork && (
                                          <div style={{ fontSize: '9px', color: '#0369a1', marginTop: '2px', fontWeight: 'bold' }}>
                                            (راحة أسبوعية مجدولة)
                                          </div>
                                        )}
                                        {row.isSwapped && row.swappedWithName && (
                                          <div style={{ fontSize: '9px', color: '#b45309', marginTop: '1px' }}>
                                            بديل عن {row.swappedWithName}
                                          </div>
                                        )}
                                      </div>
                                    ) : isRest ? (
                                      <span style={{
                                        background: row.isSwapped ? '#fef3c7' : '#e0f2fe',
                                        color: row.isSwapped ? '#b45309' : '#0369a1',
                                        border: `1px solid ${row.isSwapped ? '#fde68a' : '#bae6fd'}`,
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        {row.isSwapped ? `🔄 راحة متبدلة مع ${row.swappedWithName || 'الزميل'}` : '🛋️ راحة أسبوعية مجدولة'}
                                      </span>
                                    ) : isLeave ? (
                                      <span style={{
                                        background: row.isUnpaid ? '#f1f5f9' : (row.leaveType === 'sick' ? '#fef3c7' : '#dcfce7'),
                                        color: row.isUnpaid ? '#475569' : (row.leaveType === 'sick' ? '#92400e' : '#15803d'),
                                        border: `1px solid ${row.isUnpaid ? '#cbd5e1' : (row.leaveType === 'sick' ? '#fde68a' : '#86efac')}`,
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        {row.isUnpaid ? '⚪ إجازة بدون أجر' : (row.leaveType === 'sick' ? '🤒 إجازة مرضية' : '🌴 إجازة سنوية')}
                                      </span>
                                    ) : isAbs ? (
                                      <span style={{
                                        background: '#fee2e2',
                                        color: '#991b1b',
                                        border: '1px solid #fca5a5',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        🚫 غياب بدون إذن
                                      </span>
                                    ) : isPre ? (
                                      <span style={{
                                        background: '#f1f5f9',
                                        color: '#64748b',
                                        border: '1px solid #cbd5e1',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        🔒 خارج العمل
                                      </span>
                                    ) : (
                                      <span style={{
                                        background: '#f1f5f9',
                                        color: '#64748b',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontSize: '10px'
                                      }}>
                                        ⏳ متبقي بالدورة
                                      </span>
                                    )}
                                  </td>
                                  <td style={{ padding: '5px 8px', color: isShift ? (row.isRejectedPhoto ? '#94a3b8' : '#16a34a') : '#94a3b8', textDecoration: row.isRejectedPhoto ? 'line-through' : 'none' }}>
                                    {row.timeIn}
                                  </td>
                                  <td style={{ padding: '5px 8px', color: isShift ? (row.isRejectedPhoto ? '#94a3b8' : '#dc2626') : '#94a3b8', textDecoration: row.isRejectedPhoto ? 'line-through' : 'none' }}>
                                    {row.timeOut}
                                  </td>
                                  <td style={{ padding: '5px 8px', color: 'var(--muted)' }}>
                                    {row.breakHours > 0 ? `${fmt(row.breakHours)} س` : '—'}
                                  </td>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold' }}>
                                    {isShift ? (
                                      row.isRejectedPhoto ? (
                                        <span style={{ color: '#dc2626' }}>0 س (مرفوض)</span>
                                      ) : (
                                        <div>
                                          <span>{fmt(row.totalHours)} س</span>
                                          {row.isOtApproved && row.overtimeHours > 0 && (
                                            <div style={{ fontSize: '9px', color: '#16a34a', marginTop: '1px' }}>
                                              (أساسي: {fmt(row.regularHours)} + ⭐ إضافي: {fmt(row.overtimeHours)})
                                            </div>
                                          )}
                                          {row.otStatus === 'rejected' && row.rejectedOtHours > 0 && (
                                            <div style={{ fontSize: '9px', color: '#dc2626', marginTop: '1px' }}>
                                              (❌ إضافي مرفوض: {fmt(row.rejectedOtHours)} س)
                                            </div>
                                          )}
                                        </div>
                                      )
                                    ) : (
                                      <span style={{ color: 'var(--muted)' }}>—</span>
                                    )}
                                  </td>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold', color: row.effectColor || 'inherit' }}>
                                    <div>{row.financialStatus}</div>
                                    {row.isSecondment && (
                                      <div style={{ fontSize: '9px', color: '#1d4ed8', marginTop: '2px', fontWeight: 'normal' }}>
                                        سعر ساعة الانتداب: {fmt(row.secondmentHourlyRate || row.shiftRate || row.hourlyRate)} ج.م/س | إجمالي الوردية: {fmt(row.earnings)} ج.م
                                      </div>
                                    )}
                                  </td>
                                  <td style={{ padding: '5px 8px', textAlign: 'right', fontSize: '10.5px', color: row.reason ? 'var(--text)' : 'var(--muted)' }}>
                                    {row.reason || '—'}
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* Late Penalties Detailed Incidents Table */}
              {(() => {
                if (isVariableScheduleEmployee(selectedEmpModal)) return null;
                const empLateIncidents = selectedEmpLateIncidents;
                if (!empLateIncidents || empLateIncidents.length === 0) return null;

                return (
                  <div style={{ marginBottom: '22px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '12px', padding: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                      <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--accent)', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>⏱️</span> جدول وقائع وأيام التأخير والخصم اليومي المعتمد ({empLateIncidents.length} واقعة تأخير)
                      </h4>
                      <span style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--accent)' }}>
                        إجمالي خصم التأخيرات: {fmt(empSum.lateDeduction)} ج.م ({empSum.lateDeductionMinutes} دقيقة)
                      </span>
                    </div>

                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center', background: 'var(--surface)', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border)' }}>
                        <thead>
                          <tr style={{ background: 'var(--surface-muted)', color: 'var(--accent)', borderBottom: '1px solid var(--border)' }}>
                            <th style={{ padding: '8px 10px' }}>التاريخ</th>
                            <th style={{ padding: '8px 10px' }}>موعد الشيفت</th>
                            <th style={{ padding: '8px 10px' }}>الحضور الفعلي</th>
                            <th style={{ padding: '8px 10px' }}>دقائق التأخير</th>
                            <th style={{ padding: '8px 10px' }}>فئة التأخير</th>
                            <th style={{ padding: '8px 10px' }}>التكرار</th>
                            <th style={{ padding: '8px 10px' }}>الجزاء اللائحي</th>
                            <th style={{ padding: '8px 10px' }}>دقائق الخصم</th>
                            <th style={{ padding: '8px 10px' }}>مبلغ الخصم لليوم</th>
                          </tr>
                        </thead>
                        <tbody>
                          {empLateIncidents.map((inc) => {
                            const penaltyVal = inc.calculatedPenalty !== undefined ? inc.calculatedPenalty : (parseFloat(inc.penaltyAmount) || 0);
                            return (
                              <tr key={inc.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                <td style={{ padding: '7px 10px', fontWeight: 600 }}>{inc.date}</td>
                                <td style={{ padding: '7px 10px', color: 'var(--primary)', fontWeight: 600 }}>{inc.scheduledStartTime}</td>
                                <td style={{ padding: '7px 10px', fontWeight: 600, color: 'var(--danger)' }}>{inc.actualPunchInTime}</td>
                                <td style={{ padding: '7px 10px' }}>
                                  <span style={{ background: 'var(--accent-tint)', color: 'var(--accent)', padding: '2px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 700 }}>
                                    {inc.lateMinutes} دقيقة
                                  </span>
                                </td>
                                <td style={{ padding: '7px 10px' }}>{inc.tierName}</td>
                                <td style={{ padding: '7px 10px', fontWeight: 700 }}>المرة #{inc.occurrenceNumber}</td>
                                <td style={{ padding: '7px 10px', color: inc.deductionMinutes > 0 ? '#dc2626' : '#16a34a', fontWeight: 600 }}>
                                  {inc.actionLabel}
                                </td>
                                <td style={{ padding: '7px 10px', fontWeight: 700 }}>
                                  {inc.deductionMinutes > 0 ? `${inc.deductionMinutes} دقيقة` : '—'}
                                </td>
                                <td style={{ padding: '7px 10px', fontWeight: 800, color: penaltyVal > 0 ? '#dc2626' : 'var(--muted)' }}>
                                  {penaltyVal > 0 ? `-${fmt(penaltyVal)} ج.م` : '0 ج.م'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* Loans and Installments Detailed Breakdown Table */}
              {Array.isArray(empSum.loansBreakdown) && empSum.loansBreakdown.length > 0 && (
                <div style={{ marginBottom: '22px', background: 'var(--surface)', border: '1.5px solid #fca5a5', borderRadius: '12px', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>💳</span> جدول السلف والأقساط الشهرية المخصومة تلقائياً ({empSum.loansBreakdown.length} بند)
                    </h4>
                    <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#991b1b', background: '#fee2e2', padding: '3px 10px', borderRadius: '6px' }}>
                      إجمالي المخصوم بالدورة: -{fmt(empSum.loansDeduction || empSum.loanDeduction)} ج.م
                    </span>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center', background: 'var(--surface)', borderRadius: '8px', overflow: 'hidden', border: '1px solid #fecaca' }}>
                      <thead>
                        <tr style={{ background: '#fee2e2', color: '#991b1b', borderBottom: '1px solid #fca5a5' }}>
                          <th style={{ padding: '8px 10px' }}>البيان ونوع السلفة</th>
                          <th style={{ padding: '8px 10px' }}>تاريخ البدء</th>
                          <th style={{ padding: '8px 10px' }}>أصل المبلغ</th>
                          <th style={{ padding: '8px 10px' }}>المسدد سابقاً</th>
                          <th style={{ padding: '8px 10px' }}>المخصوم بهذا الشهر</th>
                          <th style={{ padding: '8px 10px' }}>المتبقي بعد الخصم</th>
                          <th style={{ padding: '8px 10px' }}>حالة القسط</th>
                        </tr>
                      </thead>
                      <tbody>
                        {empSum.loansBreakdown.map((l) => (
                          <tr key={l.id} style={{ borderBottom: '1px solid #fee2e2' }}>
                            <td style={{ padding: '7px 10px', fontWeight: 700, textAlign: 'right' }}>{l.typeLabel}</td>
                            <td style={{ padding: '7px 10px' }}>{l.date}</td>
                            <td style={{ padding: '7px 10px' }}>{fmt(l.totalAmount)} ج.م</td>
                            <td style={{ padding: '7px 10px', color: '#16a34a' }}>{fmt(l.paidAmount)} ج.م</td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#dc2626' }}>-{fmt(l.deductedThisMonth)} ج.م</td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#b91c1c' }}>{fmt(l.remainingBalance)} ج.م</td>
                            <td style={{ padding: '7px 10px' }}>
                              <span style={{
                                background: l.remainingBalance === 0 ? '#dcfce7' : '#fee2e2',
                                color: l.remainingBalance === 0 ? '#166534' : '#991b1b',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                fontSize: '11px',
                                fontWeight: 700
                              }}>
                                {l.remainingBalance === 0 ? '✅ مسددة بالكامل' : (l.isInstallment ? `⏳ سداد جاري (${l.currentInstallmentNumber}/${l.installmentsCount})` : '⏳ جاري السداد')}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Manual Deductions & Inventory Shortages Table */}
              {empSum.manualDeduction > 0 && Array.isArray(empSum.manualDeductionsList) && empSum.manualDeductionsList.length > 0 && (
                <div style={{ marginBottom: '22px', background: 'var(--surface)', border: '1.5px solid #fca5a5', borderRadius: '12px', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>⚖️</span> جدول الجزاءات والاستقطاعات الإدارية وعجز الجرد ({empSum.manualDeductionsList.length} بند)
                    </h4>
                    <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#991b1b', background: '#fee2e2', padding: '3px 10px', borderRadius: '6px' }}>
                      إجمالي الاستقطاعات الإدارية: -{fmt(empSum.manualDeduction)} ج.م
                    </span>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center', background: 'var(--surface)', borderRadius: '8px', overflow: 'hidden', border: '1px solid #fecaca' }}>
                      <thead>
                        <tr style={{ background: '#fee2e2', color: '#991b1b', borderBottom: '1px solid #fca5a5' }}>
                          <th style={{ padding: '8px 10px' }}>النوع والبيان</th>
                          <th style={{ padding: '8px 10px' }}>التاريخ</th>
                          <th style={{ padding: '8px 10px' }}>قيمة الخصم</th>
                          <th style={{ padding: '8px 10px', textAlign: 'right' }}>السبب / الملاحظات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {empSum.manualDeductionsList.map((item, idx) => (
                          <tr key={item.id || idx} style={{ borderBottom: '1px solid #fee2e2' }}>
                            <td style={{ padding: '7px 10px', fontWeight: 700, color: '#991b1b' }}>{item.typeLabel || 'خصم إداري'}</td>
                            <td style={{ padding: '7px 10px' }}>{item.date || '—'}</td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#dc2626' }}>-{fmt(item.amount)} ج.م</td>
                            <td style={{ padding: '7px 10px', textAlign: 'right', color: '#7f1d1d' }}>{item.reason || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', color: '#fff', padding: '18px', borderRadius: '12px', textAlign: 'center', marginBottom: '20px' }}>
                <span style={{ fontSize: '13px', opacity: 0.9 }}>صافي الراتب النهائي المستحق للفترة ({getPeriodDesc()})</span>
                <h2 style={{ margin: '6px 0 0 0', fontSize: '28px', fontWeight: '900' }}>
                  {fmt(empSum.netSalary)} ج.م
                </h2>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <button className="btn btn-ghost" onClick={() => exportEmpExcel(selectedEmpModal.id, 'month')}>
                  📊 تصدير شيت إكسيل فردي
                </button>
                <button
                  className="btn btn-start"
                  onClick={() => {
                    printEmployeePayslipDirect({
                      emp: selectedEmpModal,
                      month: monthPicker,
                      shifts: state.shifts || [],
                      adjustments: state.adjustments || [],
                      branches,
                      orgSettings: state.orgSettings || {},
                      computeEmpSummary: state.computeEmpSummary,
                      selectedBranchId: filterBranch || null,
                      state
                    });
                  }}
                >
                  🖨️ طباعة كشف المرتب (A4 PDF)
                </button>
                <button className="btn btn-ghost" onClick={() => setShowPrintModal(true)}>
                  👁️ معاينة الكشف
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Official PDF Print Modal */}
      <PayslipPrintModal
        isOpen={showPrintModal}
        onClose={() => setShowPrintModal(false)}
        emp={selectedEmpModal}
        month={monthPicker}
        shifts={state.shifts || []}
        adjustments={state.adjustments || []}
        branches={branches}
        orgSettings={state.orgSettings || {}}
        computeEmpSummary={state.computeEmpSummary}
        selectedBranchId={filterBranch || null}
        state={state}
      />

    </div>
  );
}

export default React.memo(PayrollModule);
