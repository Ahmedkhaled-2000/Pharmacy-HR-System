import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import PayslipPrintModal from './PayslipPrintModal';
import { fmt, getEmpDisplayName, isEmployeeActive, isEmployeeInPayrollCycle, isEmployeeActiveInBranch } from '../../utils/formatters';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate, isVariableScheduleEmployee } from '../../utils/latePenaltyEngine';
import { getActiveSecondment } from '../../utils/secondmentEngine';
import { printEmployeePayslipDirect } from '../../utils/printHelper';
import { getCycleDateRange, extractPayrollSettings } from '../../utils/periodEngine';
import { buildFreezeLoanSettlementState } from '../../utils/loansEngine';
import { isBranchMatch } from '../../utils/branchMatcher';
import { useUI } from '../../context/UIContext';
import { buildEmployeeMonthTimeline } from '../../utils/payrollTimelineHelper';
import { PayrollTableSkeleton } from '../common/SkeletonLoaders';
import { buildPayrollIndexes, computeEmployeeSummaryPure } from '../../utils/payrollSummaryEngine';
import { pruneStateForPayrollCycle, computePayrollStabilitySignatures } from '../../utils/payrollPartitionEngine';
import { savePayrollSnapshotLocally, loadPayrollSnapshotLocally } from '../../utils/offlineStorage';
import { apiFetchPayrollSummary, apiSavePayrollSnapshot, apiUnfreezePayrollSnapshot } from '../../utils/apiClient';
import {
  FIXED_HOURS_DEFICIT_REJECTION_TEXT,
  getWageModeDisplayMeta,
  buildFixedPayslipDisplayData,
  buildSalaryPreviewCardsModel,
  resolveTieredLateDisplayTotals
} from '../../utils/fixedPayslipViewModel';

/**
 * ⚡ مكون صف الموظف في مسير الرواتب - محمي بـ React.memo لمنع إعادة رسم الجدول بالكامل
 */
const PayrollEmployeeRow = React.memo(function PayrollEmployeeRow({
  emp,
  branchMap,
  filterBranch,
  activeSecondmentsMap,
  empSum,
  onPrintPayslip,
  onSelectEmp
}) {
  const isMultiBranch = emp.branchesDetails && emp.branchesDetails.length > 1;
  let branchNameDisplay = branchMap.get(String(emp.branchId))?.name || 'المركز الرئيسي';

  const filterBranchObj = filterBranch ? { id: filterBranch } : null;
  const archivedMatch = filterBranch && Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.find(ad => isBranchMatch(ad.branchId, filterBranchObj));
  if (archivedMatch) {
    const termSuffix = archivedMatch.terminationDate ? ` 🛑 (إنهاء خدمة في ${archivedMatch.terminationDate})` : ' 🛑 (إنهاء خدمة)';
    branchNameDisplay = `${branchMap.get(String(filterBranch))?.name || 'الفرع المستقيل منه'}${termSuffix}`;
  } else if (!isEmployeeActive(emp)) {
    branchNameDisplay = `${branchNameDisplay} 🛑 (تصفية مستقيل)`;
  } else if (isMultiBranch) {
    if (filterBranch) {
      const targetB = branchMap.get(String(filterBranch));
      branchNameDisplay = targetB?.name || 'فرع مخصص';
    } else {
      branchNameDisplay = emp.branchesDetails.map((bd) => {
        const brObj = branchMap.get(String(bd.branchId));
        return brObj?.name || bd.branchId;
      }).join(' + ');
    }
  }

  const totalDed = empSum.totalDeduction || 0;
  const sec = activeSecondmentsMap.get(String(emp.id)) || (emp.code ? activeSecondmentsMap.get(String(emp.code)) : null);
  const wageMeta = getWageModeDisplayMeta(empSum, emp);

  return (
    <tr>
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
        <div style={{ marginTop: '3px' }}>
          <span style={{
            background: wageMeta.bg,
            color: wageMeta.text,
            border: `1px solid ${wageMeta.border}`,
            padding: '1px 7px',
            borderRadius: '6px',
            fontSize: '10.5px',
            fontWeight: '800',
            display: 'inline-block'
          }}>
            {wageMeta.badgeText}
          </span>
        </div>
        {isVariableScheduleEmployee(emp) && (
          <div style={{ marginTop: '3px' }}>
            <span style={{ background: '#ede9fe', color: '#6d28d9', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', border: '1px solid #c4b5fd' }}>
              ⏱️ مواعيد متغيرة
            </span>
          </div>
        )}
        {sec && (
          <div style={{ marginTop: '3px' }}>
            <span style={{ background: '#ecfdf5', color: '#047857', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', border: '1px solid #a7f3d0' }}>
              🔀 منتدب: {sec.targetBranchName || 'فرع آخر'} ({sec.scheduleType === 'variable' ? 'مواعيد متغيرة' : 'جدول محدد'})
            </span>
          </div>
        )}
      </td>
      <td>
        {wageMeta.isMixed ? (
          <>
            <strong style={{ color: wageMeta.text }}>
              {(empSum.paidWorkDaysCount ?? empSum.accomplishedWorkDaysCount ?? 0)} يوم{(empSum.accomplishedWorkDaysCount || 0) > 0 ? ` من ${empSum.accomplishedWorkDaysCount}` : ''} ثابت + {fmt(empSum.hourlyHours || 0)} س
            </strong>
            <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: '700', marginTop: '2px' }}>
              ثابت: {fmt(empSum.unpaidLeaveDeduction > 0 ? Math.max(0, (empSum.fixedBaseEarnings || 0) - (empSum.unpaidLeaveDeduction || 0)) : (empSum.fixedBaseEarnings || 0))} ج.م | ساعات: {fmt(empSum.hourlyBaseEarnings || 0)} ج.م
            </div>
            {empSum.fixedLogicType === 'fixed_full' && (() => {
              const firstFixedBranch = Object.values(empSum.perBranch || {}).find((pb) => pb?.wageMode === 'fixed_salary' && pb?.fixedLogicType === 'fixed_full');
              if (!firstFixedBranch) return null;
              const isLinked = firstFixedBranch.countLeavesInFixedFull !== false;
              const restCount = Number(firstFixedBranch.scheduledRestDaysCount || 0);
              return (
                <div style={{ marginTop: '3px' }}>
                  <span style={{
                    fontSize: '10px',
                    fontWeight: 800,
                    padding: '1px 6px',
                    borderRadius: '5px',
                    display: 'inline-block',
                    background: isLinked ? '#f0fdf4' : '#f8fafc',
                    color: isLinked ? '#15803d' : '#475569',
                    border: `1px solid ${isLinked ? '#bbf7d0' : '#cbd5e1'}`
                  }}>
                    {isLinked
                      ? `🔗 مرتبط بالجدول الشهري${restCount > 0 ? ` • راحات: ${restCount}` : ''}${firstFixedBranch.unpaidLeaveDaysCount > 0 ? ` • خصم إجازة: ${firstFixedBranch.unpaidLeaveDaysCount}` : ''}`
                      : '🛡️ صرف تقويمي مستقل (دون جدول شهري)'}
                  </span>
                </div>
              );
            })()}
          </>
        ) : wageMeta.isFixed ? (
          <>
            <strong style={{ color: wageMeta.text }}>
              {(empSum.paidWorkDaysCount ?? empSum.accomplishedWorkDaysCount ?? 0)} يوم{(empSum.accomplishedWorkDaysCount || 0) > 0 ? ` من ${empSum.accomplishedWorkDaysCount}` : ''} عمل مدفوع
            </strong>
            <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: '700', marginTop: '2px' }}>
              {empSum.completedCycle ? '✅ دورة مكتملة' : '📅 مستحق حتى تاريخه'} • ({empSum.hours || 0} س مسجلة)
            </div>
            {empSum.fixedLogicType === 'fixed_full' && (() => {
              const firstFixedBranch = Object.values(empSum.perBranch || {}).find((pb) => pb?.wageMode === 'fixed_salary' && pb?.fixedLogicType === 'fixed_full');
              if (!firstFixedBranch) return null;
              const isLinked = firstFixedBranch.countLeavesInFixedFull !== false;
              const restCount = Number(firstFixedBranch.scheduledRestDaysCount || 0);
              return (
                <div style={{ marginTop: '3px' }}>
                  <span style={{
                    fontSize: '10px',
                    fontWeight: 800,
                    padding: '1px 6px',
                    borderRadius: '5px',
                    display: 'inline-block',
                    background: isLinked ? '#f0fdf4' : '#f8fafc',
                    color: isLinked ? '#15803d' : '#475569',
                    border: `1px solid ${isLinked ? '#bbf7d0' : '#cbd5e1'}`
                  }}>
                    {isLinked
                      ? `🔗 مرتبط بالجدول الشهري${restCount > 0 ? ` • راحات: ${restCount}` : ''}${firstFixedBranch.unpaidLeaveDaysCount > 0 ? ` • خصم إجازة: ${firstFixedBranch.unpaidLeaveDaysCount}` : ''}`
                      : '🛡️ صرف تقويمي مستقل (دون جدول شهري)'}
                  </span>
                </div>
              );
            })()}
          </>
        ) : (
          <strong style={{ color: '#0f766e' }}>{empSum.hours || 0} س أساسي</strong>
        )}
        {empSum.paidLeaveDaysCount > 0 && (
          <div style={{
            fontSize: '11px',
            color: '#0369a1',
            fontWeight: '800',
            marginTop: '3px',
            background: '#e0f2fe',
            border: '1px solid #bae6fd',
            padding: '2px 7px',
            borderRadius: '6px',
            display: 'inline-block'
          }}>
            🌴 إجازة مدفوعة: {empSum.paidLeaveDaysCount} يوم ({fmt(empSum.paidLeaveHours)} س • +{fmt(empSum.paidLeaveEarnings)} ج.م)
          </div>
        )}
        {empSum.unpaidLeaveDaysCount > 0 && (
          <div style={{
            fontSize: '10.5px',
            color: '#475569',
            fontWeight: '700',
            marginTop: '2px',
            background: '#f1f5f9',
            border: '1px solid #cbd5e1',
            padding: '1px 6px',
            borderRadius: '5px',
            display: 'inline-block',
            marginInlineStart: empSum.paidLeaveDaysCount > 0 ? '4px' : '0'
          }}>
            ⏸️ بدون أجر: {empSum.unpaidLeaveDaysCount} يوم
          </div>
        )}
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
        <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
          ({fmt(empSum.baseEarnings)} ج.م أساسي{empSum.paidLeaveDaysCount > 0 ? ` — عمل فعلي: ${fmt(empSum.actualWorkedHours ?? Math.max(0, (empSum.hours || 0) - (empSum.paidLeaveHours || 0)))} س` : ''})
        </div>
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
        {(empSum.loansDeduction > 0 || empSum.loanDeduction > 0) && (
          <div style={{ fontSize: '11px', color: '#991b1b', fontWeight: 'bold', marginTop: '3px', background: '#fef2f2', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', border: '1px solid #fecaca', marginInlineEnd: '4px' }}>
            💳 منها {fmt(empSum.loansDeduction || empSum.loanDeduction)} ج.م سلف/أقساط
          </div>
        )}
        {Array.isArray(empSum.deferredLoansBreakdown) && empSum.deferredLoansBreakdown.length > 0 && (
          <div style={{ fontSize: '11px', color: '#b45309', fontWeight: 'bold', marginTop: '3px', background: '#fffbeb', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', border: '1px solid #fde68a', marginInlineEnd: '4px' }}>
            ⏸️ سلفة مؤجلة لشهر {empSum.deferredLoansBreakdown[0].deferredTo}
          </div>
        )}
        {empSum.manualDeduction > 0 && (
          <div style={{ fontSize: '11px', color: '#b91c1c', fontWeight: 'bold', marginTop: '3px', background: '#fee2e2', padding: '1px 6px', borderRadius: '4px', display: 'inline-block' }}>
            منها {fmt(empSum.manualDeduction)} ج.م جزاءات/عجز
          </div>
        )}
        {wageMeta.isFixed && empSum.unpaidLeaveDeduction > 0 && (
          <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: 'bold', marginTop: '3px', background: '#f1f5f9', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', border: '1px solid #cbd5e1', marginInlineEnd: '4px' }}>
            ⏸️ إجازة بدون أجر: -{fmt(empSum.unpaidLeaveDeduction)} ج.م
          </div>
        )}
        {wageMeta.isFixed && (empSum.fixedHoursDeficitDeduction > 0 || empSum.hoursDeficitDaysCount > 0 || empSum.pendingHoursApprovalDaysCount > 0) && (
          <div style={{ fontSize: '10.5px', color: empSum.hoursDeficitDaysCount > 0 ? '#b91c1c' : '#b45309', fontWeight: 'bold', marginTop: '3px', background: empSum.hoursDeficitDaysCount > 0 ? '#fef2f2' : '#fffbeb', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', border: `1px solid ${empSum.hoursDeficitDaysCount > 0 ? '#fecaca' : '#fde68a'}`, marginInlineEnd: '4px' }}>
            {empSum.hoursDeficitDaysCount > 0
              ? `⚠️ نقص ساعات (${empSum.hoursDeficitDaysCount} يوم): -${fmt(empSum.fixedHoursDeficitDeduction)} ج.م`
              : `⏳ معلق نقص ساعات (${empSum.pendingHoursApprovalDaysCount} يوم): -${fmt(empSum.fixedHoursDeficitDeduction)} ج.م`}
          </div>
        )}
        {wageMeta.isFixed && empSum.fixedStrictTimeDeduction > 0 && (
          <div style={{ fontSize: '10.5px', color: '#9a3412', fontWeight: 'bold', marginTop: '3px', background: '#fff7ed', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', border: '1px solid #fed7aa' }}>
            ⏱️ التزام صارم: -{fmt(empSum.fixedStrictTimeDeduction)} ج.م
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
            onClick={() => onPrintPayslip(emp)}
          >
            🖨️ طباعة الكشف
          </button>
          <button
            className="btn btn-ghost"
            style={{ padding: '4px 8px', fontSize: '12px', whiteSpace: 'nowrap' }}
            title="عرض تفاصيل الحساب"
            onClick={() => onSelectEmp(emp)}
          >
            🔍 تفاصيل
          </button>
        </div>
      </td>
    </tr>
  );
});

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
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [filterBranch, setFilterBranch] = useState('');
  const [resignedFilter, setResignedFilter] = useState('all'); // 'all' | 'active' | 'resigned_in_cycle'
  const [timelineFilter, setTimelineFilter] = useState('all');
  const [isPendingMonthTransition, startMonthTransition] = React.useTransition();

  // ⚡ كبح البحث الذكي (Debounced Search) لمنع إعادة تشغيل الحسابات مع كل ضغطة كيبورد
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 200);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  // Monthly Payout Cutoff Period Settings (إعطاء الأولوية لإعدادات الخادم الرسمية أولاً)
  const [periodType, setPeriodType] = useState(() => {
    if (state.orgSettings?.payrollPeriodType) return state.orgSettings.payrollPeriodType;
    try {
      return localStorage.getItem('payroll_period_type') || 'cycle';
    } catch { return 'cycle'; }
  });

  const [payoutStartDay, setPayoutStartDay] = useState(() => {
    if (state.orgSettings?.payrollPayoutStartDay !== undefined) return state.orgSettings.payrollPayoutStartDay;
    try {
      const v = localStorage.getItem('payroll_payout_start_day');
      if (v !== null) return parseInt(v, 10);
    } catch { }
    return 21;
  });

  const [payoutEndDay, setPayoutEndDay] = useState(() => {
    if (state.orgSettings?.payrollPayoutEndDay !== undefined) return state.orgSettings.payrollPayoutEndDay;
    try {
      const v = localStorage.getItem('payroll_payout_end_day');
      if (v !== null) return parseInt(v, 10);
    } catch { }
    return 20;
  });

  const [customFrom, setCustomFrom] = useState(() => {
    if (state.orgSettings?.payrollCustomFrom !== undefined) return state.orgSettings.payrollCustomFrom || '';
    try {
      return localStorage.getItem('payroll_custom_from') || '';
    } catch { return ''; }
  });

  const [customTo, setCustomTo] = useState(() => {
    if (state.orgSettings?.payrollCustomTo !== undefined) return state.orgSettings.payrollCustomTo || '';
    try {
      return localStorage.getItem('payroll_custom_to') || '';
    } catch { return ''; }
  });

  const [payoutStartTime, setPayoutStartTime] = useState(() => {
    if (state.orgSettings?.payrollPayoutStartTime) return state.orgSettings.payrollPayoutStartTime;
    try {
      return localStorage.getItem('payroll_payout_start_time') || '00:00';
    } catch { return '00:00'; }
  });

  const [payoutEndTime, setPayoutEndTime] = useState(() => {
    if (state.orgSettings?.payrollPayoutEndTime) return state.orgSettings.payrollPayoutEndTime;
    try {
      return localStorage.getItem('payroll_payout_end_time') || '03:00';
    } catch { return '03:00'; }
  });

  const isPeriodFrozen = Boolean(state.orgSettings?.payrollPeriodFrozen?.[monthPicker]?.isFrozen || state.orgSettings?.isPeriodFrozen);

  useEffect(() => {
    const sDay = state.orgSettings?.payrollPayoutStartDay !== undefined
      ? state.orgSettings.payrollPayoutStartDay
      : 21;
    const eDay = state.orgSettings?.payrollPayoutEndDay !== undefined
      ? state.orgSettings.payrollPayoutEndDay
      : 20;
    const sTime = state.orgSettings?.payrollPayoutStartTime || '00:00';
    const eTime = state.orgSettings?.payrollPayoutEndTime || '03:00';
    const pType = state.orgSettings?.payrollPeriodType || 'cycle';
    const cFrom = state.orgSettings?.payrollCustomFrom || '';
    const cTo = state.orgSettings?.payrollCustomTo || '';

    setPayoutStartDay(sDay);
    setPayoutEndDay(eDay);
    setPayoutStartTime(sTime);
    setPayoutEndTime(eTime);
    setPeriodType(pType);
    setCustomFrom(cFrom);
    setCustomTo(cTo);
  }, [
    state.orgSettings?.payrollPayoutStartDay,
    state.orgSettings?.payrollPayoutEndDay,
    state.orgSettings?.payrollPayoutStartTime,
    state.orgSettings?.payrollPayoutEndTime,
    state.orgSettings?.payrollPeriodType,
    state.orgSettings?.payrollCustomFrom,
    state.orgSettings?.payrollCustomTo
  ]);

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

  // ⚡ تسريع O(1): فهرسة قرارات الانتداب النشطة لمنع البحث المتكرر O(E * S)
  const activeSecondmentsMap = useMemo(() => {
    const map = new Map();
    for (const sec of (state.secondments || [])) {
      if (!sec || sec.status !== 'ACTIVE') continue;
      if (sec.employeeId) map.set(String(sec.employeeId), sec);
      if (sec.employeeCode) map.set(String(sec.employeeCode), sec);
    }
    return map;
  }, [state.secondments]);

  // ⚡ تثبيت معالجات الطباعة وعرض التفاصيل لمنع إعادة تصيير الصفوف
  const handlePrintPayslip = useCallback((emp) => {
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
  }, [monthPicker, state, branches, filterBranch]);

  const handleSelectEmp = useCallback((emp) => {
    setSelectedEmpModal(emp);
  }, []);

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

  // ⚡ قائمة موظفي الدورة الأساسية (نشطون + مستقيلون ضمن هذه الدورة فقط)
  const cycleEligibleEmployees = useMemo(() => {
    const targetObj = filterBranch ? { id: filterBranch } : null;

    return employees.filter((emp) => {
      if (!emp || !emp.id) return false;
      const isActive = isEmployeeActive(emp);
      const inCycle = !isActive && isEmployeeInPayrollCycle(emp, monthPicker, filterBranch || null, state.orgSettings);
      if (!isActive && !inCycle) return false;

      if (filterBranch) {
        const matchPrimary = isBranchMatch(emp.branchId, targetObj) && isEmployeeActiveInBranch(emp, filterBranch);
        const matchDetails = emp.branchesDetails && emp.branchesDetails.some((bd) => !bd?.isResigned && bd?.status !== 'cycle_terminated' && isBranchMatch(bd.branchId, targetObj));
        const matchArchived = emp.archivedBranchesDetails && emp.archivedBranchesDetails.some((ad) => isBranchMatch(ad.branchId, targetObj)) && isEmployeeInPayrollCycle(emp, monthPicker, filterBranch, state.orgSettings);
        const hasActivity = (isActive || inCycle) && branchEmployeeIds ? (
          (emp.id && branchEmployeeIds.has(String(emp.id))) ||
          (emp.code && branchEmployeeIds.has(String(emp.code)))
        ) : false;

        if (!matchPrimary && !matchDetails && !matchArchived && !hasActivity) return false;
      }

      return true;
    });
  }, [employees, filterBranch, branchEmployeeIds, monthPicker, state.orgSettings]);

  const resignedInCycleCount = useMemo(() => {
    return cycleEligibleEmployees.filter((e) => !isEmployeeActive(e)).length;
  }, [cycleEligibleEmployees]);

  // ⚡ فلترة قائمة الموظفين بحفظ مؤقت لمنع إعادة الحساب مع كل حركة أو رسم
  const filteredEmployees = useMemo(() => {
    const q = debouncedSearchQuery ? debouncedSearchQuery.trim().toLowerCase() : '';
    return cycleEligibleEmployees.filter((emp) => {
      if (resignedFilter === 'active' && !isEmployeeActive(emp)) return false;
      if (resignedFilter === 'resigned_in_cycle' && isEmployeeActive(emp)) return false;

      if (q) {
        const matchName = emp.name?.toLowerCase().includes(q);
        const matchNickname = emp.nickname?.toLowerCase().includes(q);
        const matchCode = emp.code?.toLowerCase().includes(q);
        if (!matchName && !matchNickname && !matchCode) return false;
      }
      return true;
    });
  }, [cycleEligibleEmployees, resignedFilter, debouncedSearchQuery]);

  // ⚡ بصمة ديناميكية متطورة لوقائع التأخيرات تشمل الحالات والمبالغ والتفعيل والرتب
  const lateIncidentsSignature = useMemo(() => {
    const list = state.lateIncidents || [];
    let cancelled = 0;
    let reactivated = 0;
    let revSum = 0;
    let sum = 0;
    let lastMod = '';
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it) {
        if (it.status === 'cancelled' || it.isCancelled || it.waived || it.actionType === 'grace' || it.status === 'approved_permission_exempt') {
          cancelled++;
        } else {
          sum += (parseFloat(it.deductionMinutes) || 0) + (parseFloat(it.penaltyAmount) || 0);
        }
        if (it.isReactivated) reactivated++;
        revSum += (Number(it.decisionRevision) || 0);
        if (it.updatedAt && it.updatedAt > lastMod) lastMod = it.updatedAt;
        if (it.waivedAt && it.waivedAt > lastMod) lastMod = it.waivedAt;
        if (it.reactivatedAt && it.reactivatedAt > lastMod) lastMod = it.reactivatedAt;
      }
    }
    return `${list.length}_${cancelled}_${reactivated}_${revSum}_${sum.toFixed(1)}_${lastMod}`;
  }, [state.lateIncidents]);

  // ⚡ بصمة ديناميكية للطلبات والتظلمات والأذونات المعتمدة
  const requestsSignature = useMemo(() => {
    const list = state.requests || [];
    const permReqs = state.permissionRequests || [];
    const perms = state.permissions || [];
    let approved = 0;
    let cancelled = 0;
    let revSum = 0;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r) {
        if (r.isCancelled || r.status === 'cancelled') cancelled++;
        else if (r.status === 'approved' || r.adminApproved) approved++;
        revSum += (Number(r.decisionRevision) || 0);
      }
    }
    for (let i = 0; i < permReqs.length; i++) {
      const r = permReqs[i];
      if (r) {
        if (r.isCancelled || r.status === 'cancelled') cancelled++;
        else if (r.status === 'approved' || r.adminApproved) approved++;
        revSum += (Number(r.decisionRevision) || 0);
      }
    }
    return `${list.length}_${permReqs.length}_${perms.length}_${approved}_${cancelled}_${revSum}`;
  }, [state.requests, state.permissionRequests, state.permissions]);

  // ⚡ بصمة ديناميكية لورديات العمل وإعفاءات التأخير وتعديلات البصمة
  const shiftsSignature = useMemo(() => {
    const list = state.shifts || [];
    let waived = 0;
    let reactivated = 0;
    let cancelled = 0;
    let penaltySum = 0;
    let timeHash = 0;
    let lastMod = '';
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s) {
        if (s.latePenaltyExempt || s.latePenaltyWaived) waived++;
        if (s.isReactivated) reactivated++;
        if (s.status === 'cancelled' || s.isCancelled || s.rejected || s.isRejectedPhoto) cancelled++;
        if (s.penaltyAmount > 0) penaltySum += parseFloat(s.penaltyAmount) || 0;
        if (s.timeIn) {
          for (let c = 0; c < s.timeIn.length; c++) timeHash = ((timeHash << 5) - timeHash + s.timeIn.charCodeAt(c)) | 0;
        }
        if (s.updatedAt && s.updatedAt > lastMod) lastMod = s.updatedAt;
        if (s.reactivatedAt && s.reactivatedAt > lastMod) lastMod = s.reactivatedAt;
      }
    }
    return `${list.length}_${waived}_${reactivated}_${cancelled}_${penaltySum.toFixed(1)}_${timeHash}_${lastMod}`;
  }, [state.shifts]);

  const loansSignature = useMemo(() => {
    const list = state.loans || [];
    let totalPaid = 0;
    let payCount = 0;
    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      if (l) {
        totalPaid += parseFloat(l.paidAmount) || 0;
        payCount += Array.isArray(l.paymentsHistory) ? l.paymentsHistory.length : 0;
      }
    }
    return `${list.length}_${payCount}_${totalPaid.toFixed(1)}`;
  }, [state.loans]);

  const adjustmentsSignature = useMemo(() => {
    const list = state.adjustments || [];
    let sum = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i]) sum += parseFloat(list[i].amount) || 0;
    }
    return `${list.length}_${sum.toFixed(1)}`;
  }, [state.adjustments]);

  // ⚡ محرك احتساب الرواتب في Web Worker Pool + البث التدريجي + IndexedDB SWR + كاش الخادم المجمد
  const workerSummaryCacheRef = useRef(new Map());
  const empMemoStoreRef = useRef(new Map()); // cycleKey -> { hashes: Map, summaries: Map }
  const serverPushedFpRef = useRef(new Set());
  const payrollWorkerPoolRef = useRef([]);
  const activeWorkerJobIdRef = useRef(0);
  const lastCycleSWRKeyRef = useRef('');
  const [employeesSummariesMap, setEmployeesSummariesMap] = useState(() => new Map());
  const [isPayrollCalculating, setIsPayrollCalculating] = useState(true);
  const [isBackgroundValidating, setIsBackgroundValidating] = useState(false);
  const [calcProgress, setCalcProgress] = useState({ done: 0, total: 0 });

  // ⚡ بصمات محتوى مستقرة (Content-Based Signatures) لمنع إلغاء الـ Worker على تغييرات المراجع الوهمية
  const payrollStabilitySigs = useMemo(
    () => computePayrollStabilitySignatures(state, monthPicker),
    [state.rosters, state.secondments, state.orgSettings, state.latePenaltyPolicy, state.bylaws, state.employees, monthPicker]
  );

  const payrollDataFingerprint = useMemo(() => {
    const effSettings = extractPayrollSettings(state.orgSettings);
    return [
      monthPicker,
      filterBranch || 'all',
      cycleEligibleEmployees.length,
      shiftsSignature,
      lateIncidentsSignature,
      requestsSignature,
      loansSignature,
      adjustmentsSignature,
      payrollStabilitySigs.rostersSig,
      payrollStabilitySigs.secondmentsSig,
      payrollStabilitySigs.orgPayrollSig,
      payrollStabilitySigs.employeesSig,
      effSettings.startDay,
      effSettings.endDay,
      effSettings.periodType,
      effSettings.customFrom,
      effSettings.customTo
    ].join('|');
  }, [
    monthPicker,
    filterBranch,
    cycleEligibleEmployees.length,
    shiftsSignature,
    lateIncidentsSignature,
    requestsSignature,
    loansSignature,
    adjustmentsSignature,
    payrollStabilitySigs,
    state.orgSettings?.payrollPayoutStartDay,
    state.orgSettings?.payrollPayoutEndDay,
    state.orgSettings?.payrollPeriodType,
    state.orgSettings?.payrollCustomFrom,
    state.orgSettings?.payrollCustomTo
  ]);

  useEffect(() => {
    const cached = workerSummaryCacheRef.current.get(payrollDataFingerprint);
    if (cached) {
      setEmployeesSummariesMap(cached);
      setIsPayrollCalculating(false);
      setIsBackgroundValidating(false);
      setCalcProgress({ done: cycleEligibleEmployees.length, total: cycleEligibleEmployees.length });
      return;
    }

    // ترتيب الموظفين بأولوية الصفوف الظاهرة أعلى الجدول أولاً (Top-First Progressive Streaming)
    const prioritySet = new Set(filteredEmployees.map((e) => e.id).filter(Boolean));
    const orderedIds = [
      ...filteredEmployees.map((e) => e.id).filter(Boolean),
      ...cycleEligibleEmployees.map((e) => e.id).filter((id) => id && !prioritySet.has(id))
    ];
    const empIds = orderedIds;

    if (empIds.length === 0) {
      const emptyMap = new Map();
      setEmployeesSummariesMap(emptyMap);
      setIsPayrollCalculating(false);
      setIsBackgroundValidating(false);
      setCalcProgress({ done: 0, total: 0 });
      return;
    }

    const jobId = ++activeWorkerJobIdRef.current;
    const cycleSWRKey = `${monthPicker}::${filterBranch || 'all'}`;
    const isCycleChanged = lastCycleSWRKeyRef.current !== cycleSWRKey;
    lastCycleSWRKeyRef.current = cycleSWRKey;
    let jobCancelled = false;
    let fallbackStarted = false;

    // 1️⃣ ترطيب فوري من ذاكرة التغييرات الذرية (Dirty-Employee Incremental Memo) أو تفريغ فوري عند تبديل الشهر لمنع تسرب أرقام الشهر السابق
    const existingMemo = empMemoStoreRef.current.get(cycleSWRKey);
    if (existingMemo?.summaries?.size > 0) {
      setEmployeesSummariesMap(new Map(existingMemo.summaries));
      setIsPayrollCalculating(false);
      setIsBackgroundValidating(true);
    } else {
      if (isCycleChanged) {
        setEmployeesSummariesMap(new Map());
      }
      setIsPayrollCalculating(true);
      setIsBackgroundValidating(false);
    }
    setCalcProgress({ done: 0, total: empIds.length });

    // 2️⃣ فتح فوري 0ms بـ IndexedDB SWR Cache ثم التحقق من الخادم (خصوصاً للدورات المجمدة)
    let swrHydrated = Boolean(existingMemo?.summaries?.size > 0);
    loadPayrollSnapshotLocally(cycleSWRKey).then((swrSnap) => {
      if (jobCancelled || activeWorkerJobIdRef.current !== jobId) return;
      if (swrSnap && swrSnap.summaries && Object.keys(swrSnap.summaries).length > 0 && !swrHydrated) {
        swrHydrated = true;
        const swrMap = new Map(Object.entries(swrSnap.summaries));
        setEmployeesSummariesMap(swrMap);
        setIsPayrollCalculating(false);
        const matchesFp = swrSnap.fingerprint === payrollDataFingerprint;
        setIsBackgroundValidating(!matchesFp);
        if (matchesFp) {
          setCalcProgress({ done: empIds.length, total: empIds.length });
        }
      }
    }).catch(() => {});

    // إذا كانت الدورة مجمدة أو متطابقة على الخادم، استرجع اللقطة المادية فوراً (< 15ms)
    let resolvedByFrozenServer = false;
    let frozenBaseSummariesMap = null;
    apiFetchPayrollSummary(monthPicker, filterBranch || 'all', { frozenOnly: isPeriodFrozen, timeout: 2500 }).then((srv) => {
      if (jobCancelled || activeWorkerJobIdRef.current !== jobId) return;
      if (srv && srv.cached && srv.summaries && Object.keys(srv.summaries).length > 0) {
        const srvMap = new Map(Object.entries(srv.summaries));
        if (srv.isFrozen && isPeriodFrozen) {
          const allEmpCovered = empIds.every((id) => srvMap.has(String(id)));
          frozenBaseSummariesMap = srvMap;
          setEmployeesSummariesMap(srvMap);
          setIsPayrollCalculating(false);
          savePayrollSnapshotLocally(cycleSWRKey, {
            fingerprint: payrollDataFingerprint,
            summaries: srv.summaries,
            empHashes: srv.empHashes || {},
            isFrozen: true
          }).catch(() => {});

          if (allEmpCovered) {
            resolvedByFrozenServer = true;
            workerSummaryCacheRef.current.set(payrollDataFingerprint, srvMap);
            setIsBackgroundValidating(false);
            setCalcProgress({ done: empIds.length, total: empIds.length });
            // إيقاف أي حسابات عمال غير ضرورية للدورة المجمدة
            payrollWorkerPoolRef.current.forEach((w) => {
              try { w.postMessage({ type: 'cancel', jobId }); } catch {}
            });
          } else {
            // تغطي اللقطة المجمدة معظم الموظفين، ونحتفظ بها مع استكمال أي موظفين مستجدين فقط في الخلفية
            setIsBackgroundValidating(true);
          }
        } else if (!swrHydrated && srv.fingerprint === payrollDataFingerprint) {
          swrHydrated = true;
          resolvedByFrozenServer = true;
          workerSummaryCacheRef.current.set(payrollDataFingerprint, srvMap);
          setEmployeesSummariesMap(srvMap);
          setIsPayrollCalculating(false);
          setIsBackgroundValidating(false);
          setCalcProgress({ done: empIds.length, total: empIds.length });
          payrollWorkerPoolRef.current.forEach((w) => {
            try { w.postMessage({ type: 'cancel', jobId }); } catch {}
          });
        }
      }
    }).catch(() => {});

    // 3️⃣ تجهيز نسخة خفيفة ومقصوصة على حدود الدورة قبل Structured Clone
    const effSettings = extractPayrollSettings(state.orgSettings);
    const prunedBase = pruneStateForPayrollCycle(state, monthPicker);
    const stateSnapshot = {
      ...prunedBase,
      orgSettings: {
        ...(prunedBase.orgSettings || {}),
        payrollPayoutStartDay: effSettings.startDay,
        payrollPayoutEndDay: effSettings.endDay,
        payrollPayoutStartTime: effSettings.startTime,
        payrollPayoutEndTime: effSettings.endTime,
        payrollPeriodType: effSettings.periodType,
        payrollCustomFrom: effSettings.customFrom,
        payrollCustomTo: effSettings.customTo
      }
    };

    const finishSuccess = (rawResultMap, empHashesObj) => {
      if (jobCancelled || resolvedByFrozenServer || activeWorkerJobIdRef.current !== jobId) return;
      // حماية أرقام الموظفين المشمولين باللقطة المجمدة الرسمية للدورة من أي استبدال ببيانات مقصوصة
      const resultMap = new Map(rawResultMap);
      if (frozenBaseSummariesMap && isPeriodFrozen) {
        for (const [fEmpId, fSum] of frozenBaseSummariesMap.entries()) {
          const curSum = resultMap.get(fEmpId);
          if (!curSum || ((fSum?.hours || 0) > 0 && (curSum?.hours || 0) === 0)) {
            resultMap.set(fEmpId, fSum);
          }
        }
      }
      if (workerSummaryCacheRef.current.size > 16) workerSummaryCacheRef.current.clear();
      workerSummaryCacheRef.current.set(payrollDataFingerprint, resultMap);

      // حفظ بالذاكرة الذرية لكل موظف
      const hMap = new Map(Object.entries(empHashesObj || {}));
      if (empMemoStoreRef.current.size > 10) empMemoStoreRef.current.clear();
      empMemoStoreRef.current.set(cycleSWRKey, { hashes: hMap, summaries: resultMap });

      setEmployeesSummariesMap(new Map(resultMap));
      setIsPayrollCalculating(false);
      setIsBackgroundValidating(false);
      setCalcProgress({ done: empIds.length, total: empIds.length });

      const plainSummaries = Object.fromEntries(resultMap);
      savePayrollSnapshotLocally(cycleSWRKey, {
        fingerprint: payrollDataFingerprint,
        summaries: plainSummaries,
        empHashes: empHashesObj || {},
        isFrozen: isPeriodFrozen
      }).catch(() => {});

      // رفع لقطة الخادم في الخلفية مرة واحدة لهذه البصمة
      if (!serverPushedFpRef.current.has(payrollDataFingerprint) && empIds.length > 0) {
        serverPushedFpRef.current.add(payrollDataFingerprint);
        if (serverPushedFpRef.current.size > 24) serverPushedFpRef.current.clear();
        apiSavePayrollSnapshot({
          month: monthPicker,
          branchId: filterBranch || 'all',
          isFrozen: isPeriodFrozen,
          fingerprint: payrollDataFingerprint,
          summaries: plainSummaries,
          empHashes: empHashesObj || {}
        }).catch(() => {});
      }
    };

    const runChunkedMainFallback = () => {
      if (fallbackStarted || jobCancelled || resolvedByFrozenServer || activeWorkerJobIdRef.current !== jobId) return;
      fallbackStarted = true;
      const indexes = buildPayrollIndexes(stateSnapshot, monthPicker, { targetBranchId: filterBranch || null });
      const pState = indexes.partitionedState || stateSnapshot;
      const localCache = new Map();
      const resultMap = new Map(existingMemo?.summaries || []);
      let idx = 0;
      const CHUNK = 5;

      const step = () => {
        if (jobCancelled || resolvedByFrozenServer || activeWorkerJobIdRef.current !== jobId) return;
        const limit = Math.min(idx + CHUNK, empIds.length);
        for (; idx < limit; idx++) {
          const eId = empIds[idx];
          try {
            resultMap.set(eId, computeEmployeeSummaryPure(eId, pState, {
              monthStr: monthPicker,
              targetBranchId: filterBranch || null,
              indexes,
              cacheMap: localCache
            }));
          } catch {
            resultMap.set(eId, { hours: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0 });
          }
        }
        // بث فوري للصفوف المحسوبة بدلاً من الانتظار للنهاية
        setEmployeesSummariesMap(new Map(resultMap));
        setIsPayrollCalculating(false);
        setCalcProgress({ done: idx, total: empIds.length });
        if (idx < empIds.length) {
          requestAnimationFrame(step);
        } else {
          finishSuccess(resultMap, {});
        }
      };
      requestAnimationFrame(step);
    };

    if (typeof Worker !== 'undefined') {
      try {
        // Multi-Worker Pool: استخدام عامل واحد للدفعات الصغيرة (<40) وتعدد الأنوية للكبيرة (>=40)
        const poolSize = empIds.length >= 40
          ? Math.min(4, Math.max(2, typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 2))
          : 1;

        while (payrollWorkerPoolRef.current.length < poolSize) {
          payrollWorkerPoolRef.current.push(
            new Worker(new URL('../../workers/payroll.worker.js', import.meta.url), { type: 'module' })
          );
        }

        const activeWorkers = payrollWorkerPoolRef.current.slice(0, poolSize);
        const resultMap = new Map(existingMemo?.summaries || []);
        const empHashesAcc = {};
        const perWorkerDone = new Array(poolSize).fill(0);
        let finishedWorkers = 0;

        // تقسيم قائمة الموظفين بين العمال
        const slices = Array.from({ length: poolSize }, () => []);
        if (poolSize === 1) {
          slices[0] = empIds;
        } else {
          // أول 4 موظفين في العامل 0 للعرض اللحظي ثم توزيع الباقي بالتساوي
          const firstBatch = Math.min(4, empIds.length);
          for (let i = 0; i < firstBatch; i++) slices[0].push(empIds[i]);
          for (let i = firstBatch; i < empIds.length; i++) {
            slices[i % poolSize].push(empIds[i]);
          }
        }

        let effectiveWorkers = 0;
        slices.forEach((sliceIds, wIdx) => {
          if (sliceIds.length === 0) return;
          effectiveWorkers++;
          const worker = activeWorkers[wIdx];

          worker.onmessage = (ev) => {
            const msg = ev?.data;
            if (!msg || msg.jobId !== activeWorkerJobIdRef.current || jobCancelled || resolvedByFrozenServer) return;
            if (msg.type === 'chunk') {
              for (const [k, v] of Object.entries(msg.summaries || {})) {
                const frozenEntry = frozenBaseSummariesMap?.get(k);
                if (frozenEntry && isPeriodFrozen && (frozenEntry.hours || 0) > 0 && (v?.hours || 0) === 0) {
                  resultMap.set(k, frozenEntry);
                } else {
                  resultMap.set(k, v);
                }
              }
              if (frozenBaseSummariesMap && isPeriodFrozen) {
                for (const [fKey, fVal] of frozenBaseSummariesMap.entries()) {
                  if (!resultMap.has(fKey)) resultMap.set(fKey, fVal);
                }
              }
              if (msg.empHashes) {
                Object.assign(empHashesAcc, msg.empHashes);
              }
              perWorkerDone[wIdx] = msg.completedCount || 0;
              const totalDone = perWorkerDone.reduce((a, b) => a + b, 0);
              // بث تفاعلي فوري للصفوف الجاهزة على الشاشة!
              setEmployeesSummariesMap(new Map(resultMap));
              setIsPayrollCalculating(false);
              setCalcProgress({ done: Math.min(totalDone, empIds.length), total: empIds.length });
            } else if (msg.type === 'done') {
              finishedWorkers++;
              if (finishedWorkers >= effectiveWorkers) {
                finishSuccess(resultMap, empHashesAcc);
              }
            } else if (msg.type === 'error') {
              runChunkedMainFallback();
            }
          };

          worker.onerror = () => {
            if (!jobCancelled && activeWorkerJobIdRef.current === jobId) {
              runChunkedMainFallback();
            }
          };

          worker.postMessage({
            type: 'compute',
            jobId,
            empIds: sliceIds,
            stateSnapshot,
            monthStr: monthPicker,
            targetBranchId: filterBranch || null,
            cycleKey: cycleSWRKey
          });
        });
      } catch {
        runChunkedMainFallback();
      }
    } else {
      runChunkedMainFallback();
    }

    return () => {
      jobCancelled = true;
      payrollWorkerPoolRef.current.forEach((w) => {
        try { w.postMessage({ type: 'cancel', jobId }); } catch { }
      });
    };
  }, [payrollDataFingerprint]);

  useEffect(() => {
    return () => {
      payrollWorkerPoolRef.current.forEach((w) => {
        try { w.terminate(); } catch { }
      });
      payrollWorkerPoolRef.current = [];
    };
  }, []);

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
      if (timelineFilter === 'no_shifts') return row.type === 'no_shift' || row.isNoShiftDayWork;
      if (timelineFilter === 'leaves') return row.type === 'leave';
      if (timelineFilter === 'absences') return row.type === 'absence';
      return true;
    });
  }, [selectedEmpTimeline, timelineFilter]);

  const selectedEmpLateIncidents = useMemo(() => {
    if (!selectedEmpModal || isVariableScheduleEmployee(selectedEmpModal)) return [];
    const empSum = employeesSummariesMap.get(selectedEmpModal.id) || (state.computeEmpSummary
      ? state.computeEmpSummary(selectedEmpModal.id, payrollFilterFn, monthPicker, filterBranch || null)
      : {});
    
    // دالة فحص مناعية فورية لأي إلغاء أو إعفاء أو تظلم معتمد للواقعة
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
          (r.penaltyId === inc.id || r.id === `obj_inc_${inc.id}` || (String(r.employeeId) === String(selectedEmpModal.id) && r.date === inc.date))
      );
      if (hasApprovedObjection) return true;
      return false;
    };

    const baseList = Array.isArray(empSum.lateIncidentsList)
      ? empSum.lateIncidentsList
      : (state.lateIncidents || []).filter(
        (inc) =>
          inc &&
          String(inc.employeeId) === String(selectedEmpModal.id)
      );

    const list = baseList.filter(
      (inc) =>
        inc &&
        !isIncidentEliminated(inc) &&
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
  }, [
    selectedEmpModal,
    employeesSummariesMap,
    filterBranch,
    payrollFilterFn,
    monthPicker,
    state.computeEmpSummary,
    state.lateIncidents,
    state.requests,
    lateIncidentsSignature,
    requestsSignature
  ]);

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

    const baseStateWithFrozen = {
      ...state,
      orgSettings: {
        ...(state.orgSettings || {}),
        payrollPeriodFrozen: frozenMap
      }
    };

    const freezeLoanRes = buildFreezeLoanSettlementState(
      baseStateWithFrozen,
      monthPicker,
      nextStatus
    );
    const updatedState = freezeLoanRes.nextState;
    const settledCount = freezeLoanRes.settledCount;
    const revertedCount = freezeLoanRes.revertedCount;

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);

    if (nextStatus) {
      const cycleSWRKey = `${monthPicker}::${filterBranch || 'all'}`;
      const memoHashes = empMemoStoreRef.current.get(cycleSWRKey)?.hashes;
      const plainHashes = memoHashes ? Object.fromEntries(memoHashes) : {};
      const plainSummaries = Object.fromEntries(employeesSummariesMap);
      if (Object.keys(plainSummaries).length > 0) {
        apiSavePayrollSnapshot({
          month: monthPicker,
          branchId: filterBranch || 'all',
          isFrozen: true,
          fingerprint: payrollDataFingerprint,
          summaries: plainSummaries,
          empHashes: plainHashes
        }).catch(() => {});
        savePayrollSnapshotLocally(cycleSWRKey, {
          fingerprint: payrollDataFingerprint,
          summaries: plainSummaries,
          empHashes: plainHashes,
          isFrozen: true
        }).catch(() => {});
      }
    } else {
      apiUnfreezePayrollSnapshot(monthPicker, filterBranch || 'all').catch(() => {});
    }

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
            onChange={(e) => {
              const b = e.target.value;
              startMonthTransition(() => setFilterBranch(b));
            }}
            style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid var(--border)' }}
          >
            <option value="">🏢 جميع الفروع</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>

          {resignedInCycleCount > 0 && (
            <div style={{ display: 'inline-flex', background: 'var(--surface-muted, #f1f5f9)', padding: '3px', borderRadius: '9px', border: '1px solid var(--border)', gap: '3px' }}>
              {[
                { id: 'all', label: `الجميع (${cycleEligibleEmployees.length})` },
                { id: 'active', label: 'على رأس العمل' },
                { id: 'resigned_in_cycle', label: `🛑 تصفية مستقيلين هذه الدورة (${resignedInCycleCount})` }
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setResignedFilter(opt.id)}
                  style={{
                    border: 'none',
                    padding: '5px 10px',
                    borderRadius: '7px',
                    fontSize: '12px',
                    fontWeight: resignedFilter === opt.id ? '800' : '600',
                    cursor: 'pointer',
                    background: resignedFilter === opt.id ? (opt.id === 'resigned_in_cycle' ? '#dc2626' : '#0d9488') : 'transparent',
                    color: resignedFilter === opt.id ? '#fff' : 'var(--text)'
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary active:scale-95 transition-transform"
            style={{ padding: '6px 12px', fontSize: '13px', borderRadius: '8px', cursor: 'pointer' }}
            title="الشهر السابق"
            onClick={() => {
              const [y, m] = monthPicker.split('-').map(Number);
              const prev = new Date(y, m - 2, 1);
              const prevMonthStr = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
              setMonthPicker(prevMonthStr);
            }}
          >
            ◀ السابق
          </button>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>شهر التقرير:</label>
          <input
            type="month"
            value={monthPicker}
            onChange={(e) => {
              const v = e.target.value;
              setMonthPicker(v);
            }}
            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
          />
          <button
            type="button"
            className="btn btn-secondary active:scale-95 transition-transform"
            style={{ padding: '6px 12px', fontSize: '13px', borderRadius: '8px', cursor: 'pointer' }}
            title="الشهر التالي"
            onClick={() => {
              const [y, m] = monthPicker.split('-').map(Number);
              const next = new Date(y, m, 1);
              const nextMonthStr = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
              setMonthPicker(nextMonthStr);
            }}
          >
            التالي ▶
          </button>
          {(isPendingMonthTransition || isPayrollCalculating || isBackgroundValidating || (calcProgress.total > 0 && calcProgress.done < calcProgress.total)) && (
            <span style={{
              fontSize: '12px',
              color: '#0f766e',
              background: '#f0fdfa',
              border: '1px solid #99f6e4',
              padding: '4px 10px',
              borderRadius: '99px',
              fontWeight: '800',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}>
              <span className="spinner-border spinner-border-sm" role="status" style={{ display: 'inline-block', width: '11px', height: '11px', border: '2px solid #0d9488', borderRightColor: 'transparent', borderRadius: '50%', animation: 'spin 0.75s linear infinite' }} />
              {calcProgress.total > 0 && calcProgress.done < calcProgress.total
                ? `⚡ جاري احتساب الرواتب (${calcProgress.done}/${calcProgress.total})...`
                : '🔄 جاري مطابقة التحديثات...'}
            </span>
          )}
        </div>
      </div>

      {/* Payroll & Leaves Health Audit Strip */}
      {employeesSummariesMap.size > 0 && (() => {
        let paidLeaveEmps = 0;
        let totalPaidLeaveDays = 0;
        let totalPaidLeaveHrs = 0;
        const inheritedEmps = [];
        const zeroRateEmps = [];
        for (const emp of cycleEligibleEmployees) {
          const sum = employeesSummariesMap.get(emp.id);
          if (!sum) continue;
          if ((sum.paidLeaveDaysCount || 0) > 0) {
            paidLeaveEmps++;
            totalPaidLeaveDays += sum.paidLeaveDaysCount || 0;
            totalPaidLeaveHrs += sum.paidLeaveHours || 0;
          }
          const pbValues = Object.values(sum.perBranch || {});
          if (pbValues.some((pb) => pb?.inheritedPrimarySalary && ((pb.hours || 0) > 0 || (pb.paidLeaveDaysCount || 0) > 0))) {
            inheritedEmps.push(getEmpDisplayName(emp));
          } else if ((sum.hours || 0) > 0 && (sum.rate || 0) <= 0 && (sum.baseEarnings || 0) <= 0) {
            zeroRateEmps.push(getEmpDisplayName(emp));
          }
        }
        if (paidLeaveEmps === 0 && inheritedEmps.length === 0 && zeroRateEmps.length === 0) return null;
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            {paidLeaveEmps > 0 && (
              <div style={{
                background: '#f0f9ff',
                border: '1px solid #bae6fd',
                color: '#0369a1',
                padding: '7px 12px',
                borderRadius: '9px',
                fontSize: '12px',
                fontWeight: '700'
              }}>
                🌴 إجازات مدفوعة مدمجة بهذه الدورة: <strong>{paidLeaveEmps}</strong> موظف ({totalPaidLeaveDays} يوم / {fmt(totalPaidLeaveHrs)} ساعة)
              </div>
            )}
            {inheritedEmps.length > 0 && (
              <div style={{
                background: '#fefce8',
                border: '1px solid #fde047',
                color: '#854d0e',
                padding: '7px 12px',
                borderRadius: '9px',
                fontSize: '12px',
                fontWeight: '700'
              }}>
                💡 تم احتساب أجر الفرع الثانوي تلقائياً بالراتب الأساسي لعدم تحديد راتب فرعي مخصص لـ: <strong>{inheritedEmps.join('، ')}</strong>
              </div>
            )}
            {zeroRateEmps.length > 0 && (
              <div style={{
                background: '#fef2f2',
                border: '1px solid #fca5a5',
                color: '#991b1b',
                padding: '7px 12px',
                borderRadius: '9px',
                fontSize: '12px',
                fontWeight: '700'
              }}>
                ⚠️ موظفون بساعات أو إجازات مدفوعة ولكن راتبهم التعاقدي مسجل (0 ج.م): <strong>{zeroRateEmps.join('، ')}</strong>
              </div>
            )}
          </div>
        );
      })()}

      {/* Employees Payroll Table (Progressive Streaming Hydration — 0ms UI Freeze) */}
      {isPayrollCalculating && employeesSummariesMap.size === 0 ? (
        <PayrollTableSkeleton rows={Math.min(10, Math.max(5, filteredEmployees.length || 8))} />
      ) : (
        <div className="table-responsive fade-in" style={{ opacity: isPendingMonthTransition ? 0.75 : 1, transition: 'opacity 150ms ease-in-out' }}>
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
                  const hasComputed = employeesSummariesMap.has(emp.id);
                  if (!hasComputed && calcProgress.total > 0 && calcProgress.done < calcProgress.total) {
                    return (
                      <tr key={emp.id}>
                        <td style={{ fontWeight: '700' }}>{emp.code}</td>
                        <td>
                          <div style={{ fontWeight: '800', fontSize: '13.5px', color: 'var(--text)' }}>{getEmpDisplayName(emp)}</div>
                          <div style={{ fontSize: '11px', color: '#0d9488', marginTop: '2px' }}>⏳ جاري الاحتساب...</div>
                        </td>
                        <td><span className="pharma-skeleton" style={{ display: 'inline-block', width: '74px', height: '16px', borderRadius: '6px' }} /></td>
                        <td><span className="pharma-skeleton" style={{ display: 'inline-block', width: '64px', height: '16px', borderRadius: '6px' }} /></td>
                        <td><span className="pharma-skeleton" style={{ display: 'inline-block', width: '68px', height: '16px', borderRadius: '6px' }} /></td>
                        <td><span className="pharma-skeleton" style={{ display: 'inline-block', width: '82px', height: '18px', borderRadius: '6px' }} /></td>
                        <td>
                          <button className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: '12px' }} onClick={() => handleSelectEmp(emp)}>
                            🔍 تفاصيل
                          </button>
                        </td>
                      </tr>
                    );
                  }
                  const empSum = employeesSummariesMap.get(emp.id) || { hours: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, approvedOvertimeHours: 0, overtimeEarnings: 0 };

                  return (
                    <PayrollEmployeeRow
                      key={emp.id}
                      emp={emp}
                      branchMap={branchMap}
                      filterBranch={filterBranch}
                      activeSecondmentsMap={activeSecondmentsMap}
                      empSum={empSum}
                      onPrintPayslip={handlePrintPayslip}
                      onSelectEmp={handleSelectEmp}
                    />
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Salary Detail & PDF Modal */}
      {selectedEmpModal && (() => {
        const empSalary = parseFloat(selectedEmpModal.salary) || 0;
        const empSum = employeesSummariesMap.get(selectedEmpModal.id) || (state.computeEmpSummary
          ? state.computeEmpSummary(selectedEmpModal.id, payrollFilterFn, monthPicker, filterBranch || null)
          : { hours: 0, baseEarnings: 0, totalBonus: 0, totalDeduction: 0, absenceDeduction: 0, netSalary: 0, absenceDaysCount: 0, approvedOvertimeHours: 0, pendingOvertimeHours: 0, overtimeEarnings: 0 });

        const totalDed = empSum.totalDeduction || 0;
        const fixedDisplay = buildFixedPayslipDisplayData(empSum, selectedEmpTimeline, selectedEmpModal);
        const salaryCardsModel = buildSalaryPreviewCardsModel(empSum, selectedEmpModal, state.branches || [], monthPicker);
        const modalWageMeta = fixedDisplay.wageMeta;
        const tieredLateDisplay = resolveTieredLateDisplayTotals(empSum, selectedEmpLateIncidents);
        const card1ContractualValue = modalWageMeta.isMixed
          ? salaryCardsModel.fixedContractualMonthlySalary
          : (fixedDisplay.isFixedSalary ? (salaryCardsModel.fixedContractualMonthlySalary || empSum.monthlySalary || empSalary) : empSalary);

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

              <div style={{
                background: modalWageMeta.bg,
                border: `1.5px solid ${modalWageMeta.border}`,
                color: modalWageMeta.text,
                padding: '10px 16px',
                borderRadius: '10px',
                marginBottom: '12px',
                fontSize: '13px',
                fontWeight: 'bold',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap'
              }}>
                <div>
                  <span>{modalWageMeta.badgeText}</span>
                  <div style={{ fontSize: '11.5px', fontWeight: '600', color: '#334155', marginTop: '2px' }}>
                    {modalWageMeta.description}
                  </div>
                </div>
                {fixedDisplay.isFixedSalary && (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px' }}>
                    <span style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f172a', padding: '3px 9px', borderRadius: '7px' }}>
                      الأيام المحتسبة (الثابت): {(empSum.paidWorkDaysCount ?? empSum.accomplishedWorkDaysCount ?? 0)}
                      {(empSum.paidWorkDaysCount !== undefined && empSum.paidWorkDaysCount < (empSum.accomplishedWorkDaysCount || 0))
                        ? ` صافي (من أصل ${empSum.accomplishedWorkDaysCount} مقضي)`
                        : ''}
                      {empSum.fixedLogicType === 'fixed_full' && !empSum.completedCycle && (empSum.cycleTotalDaysCount || salaryCardsModel.cycleTotalDaysCount)
                        ? ` / ${empSum.cycleTotalDaysCount || salaryCardsModel.cycleTotalDaysCount}`
                        : ''} ({empSum.completedCycle ? 'دورة مكتملة' : 'حتى تاريخه'})
                    </span>
                    {!modalWageMeta.isMixed && (
                      <span style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f766e', padding: '3px 9px', borderRadius: '7px' }}>
                        أجر اليوم: {fmt(empSum.dailyRate || 0)} ج.م | الساعة: {fmt(empSum.hourlyRate || empSum.rate || 0)} ج.م
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* 💼 بطاقة نظام الأجر والراتب الثابت والمنطق المحاسبي الموضوع للموظف */}
              <div style={{
                background: '#ffffff',
                border: '1.5px solid #cbd5e1',
                borderRadius: '12px',
                padding: '12px 14px',
                marginBottom: '14px',
                boxShadow: '0 1px 4px rgba(15, 23, 42, 0.04)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>💼</span>
                    <span>بطاقة الراتب الثابت ونظام احتساب الأجور الموضوع ({salaryCardsModel.branchesCards.length} {salaryCardsModel.branchesCards.length > 1 ? 'فروع' : 'فرع'})</span>
                  </div>
                  {salaryCardsModel.fixedContractualMonthlySalary > 0 && (
                    <span style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #93c5fd', padding: '2px 10px', borderRadius: '99px', fontSize: '11.5px', fontWeight: 800 }}>
                      إجمالي الراتب الثابت المقرر: {fmt(salaryCardsModel.fixedContractualMonthlySalary)} ج.م
                    </span>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '10px' }}>
                  {salaryCardsModel.branchesCards.map((bc) => (
                    <div
                      key={bc.branchId}
                      style={{
                        background: bc.isFixedBranch ? '#f8fafc' : '#f0fdfa',
                        border: `1.5px solid ${bc.wageMeta.border}`,
                        borderRadius: '10px',
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '12.5px', color: '#0f172a' }}>📍 {bc.branchName}</strong>
                        <span style={{
                          background: bc.wageMeta.bg,
                          color: bc.wageMeta.text,
                          border: `1px solid ${bc.wageMeta.border}`,
                          padding: '2px 8px',
                          borderRadius: '6px',
                          fontSize: '10.5px',
                          fontWeight: 800
                        }}>
                          {bc.wageMeta.label}
                        </span>
                      </div>

                      <div style={{ fontSize: '11px', color: '#475569', lineHeight: 1.5 }}>
                        {bc.logicRuleSummary}
                      </div>

                      <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center' }}>
                        {bc.hireDate && (
                          <div style={{ fontSize: '10.5px', color: '#0369a1', fontWeight: 700, background: '#e0f2fe', border: '1px solid #bae6fd', padding: '2px 7px', borderRadius: '6px' }}>
                            📅 تاريخ التعيين / بدء الاحتساب: {bc.hireDate}
                          </div>
                        )}
                        {bc.isFixedBranch && bc.fixedLogicType === 'fixed_full' && (
                          <div style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: '6px',
                            background: bc.countLeavesInFixedFull ? '#f0fdf4' : '#f8fafc',
                            color: bc.countLeavesInFixedFull ? '#15803d' : '#475569',
                            border: `1px solid ${bc.countLeavesInFixedFull ? '#bbf7d0' : '#cbd5e1'}`
                          }}>
                            {bc.countLeavesInFixedFull
                              ? `🔗 مرتبط بالجدول الشهري${bc.scheduledRestDaysCount > 0 ? ` • راحات مدفوعة: ${bc.scheduledRestDaysCount}` : ''}`
                              : '🛡️ تجاهل الجدول الشهري والإجازات (صرف كامل)'}
                          </div>
                        )}
                      </div>

                      {bc.isFixedBranch && bc.unpaidLeaveDaysCount > 0 && bc.unpaidLeaveDeduction > 0 && (
                        <div style={{ fontSize: '10.5px', color: '#b91c1c', fontWeight: 700, background: '#fef2f2', border: '1px solid #fecaca', padding: '3px 7px', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>⏸️ خصم إجازة بدون أجر ({bc.unpaidLeaveDaysCount} يوم):</span>
                          <strong>-{fmt(bc.unpaidLeaveDeduction)} ج.م</strong>
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed #cbd5e1', paddingTop: '6px', fontSize: '11.5px', flexWrap: 'wrap', gap: '6px' }}>
                        <div>
                          <span style={{ color: '#64748b' }}>{bc.isFixedBranch ? 'الراتب الثابت:' : 'سعر الساعة الشهري:'}</span>{' '}
                          <strong style={{ color: '#0f172a' }}>{fmt(bc.isFixedBranch ? bc.contractualMonthlySalary : bc.effectiveSalary)} ج.م</strong>
                          <span style={{ color: '#64748b', fontSize: '10.5px', marginRight: '6px' }}>
                            (اليوم: {fmt(bc.dailyRate)} | س: {fmt(bc.hourlyRate)})
                          </span>
                        </div>
                        <div style={{ fontWeight: 800, color: bc.isFixedBranch ? bc.wageMeta.text : '#0f766e', textAlign: 'left' }}>
                          {bc.isFixedBranch ? (
                            <>
                              {bc.accomplishedWorkDaysCount > 0
                                ? `${bc.paidWorkDaysCount} يوم من ${bc.accomplishedWorkDaysCount} (${fmt(bc.netBaseEarnings)} ج.م)`
                                : `${bc.paidWorkDaysCount} يوم (${fmt(bc.netBaseEarnings)} ج.م)`}
                              {bc.fixedLogicType === 'fixed_full' && !bc.completedCycle && bc.cycleTotalDaysCount > 0 && (
                                <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700 }}>
                                  الدورة التقويمية: {bc.cycleTotalDaysCount} يوم
                                  {bc.unpaidLeaveDeduction > 0 ? ` • أصل: ${fmt(bc.baseEarnings)} - خصم إجازة: ${fmt(bc.unpaidLeaveDeduction)} ج.م` : ''}
                                </div>
                              )}
                            </>
                          ) : `${fmt(bc.hours)} س (${fmt(bc.baseEarnings)} ج.م)`}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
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
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    {modalWageMeta.isMixed
                      ? '1. الراتب الشهري الثابت (للفروع الثابتة)'
                      : (fixedDisplay.isFixedSalary ? '1. الراتب الشهري التعاقدي (ثابت)' : '1. الراتب التعاقدي / المعيار المعتمد')}
                  </span>
                  <h4 style={{ margin: '4px 0 0 0', color: 'var(--primary-dark)' }}>
                    {fmt(card1ContractualValue)} ج.م
                  </h4>
                  {modalWageMeta.isMixed ? (
                    <div style={{ fontSize: '11px', color: '#475569', marginTop: '3px' }}>
                      فروع الساعات: {fmt(salaryCardsModel.hourlyContractualMonthlySalary)} ج.م تعاقدي
                    </div>
                  ) : fixedDisplay.isFixedSalary && (
                    <div style={{ fontSize: '11px', color: '#475569', marginTop: '3px' }}>
                      أجر اليوم: {fmt(empSum.dailyRate || 0)} ج.م · الساعة: {fmt(empSum.hourlyRate || empSum.rate || 0)} ج.م
                    </div>
                  )}
                </div>

                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    {modalWageMeta.isMixed
                      ? '2. الاستحقاق الأساسي (ثابت + ساعات)'
                      : (fixedDisplay.isFixedSalary ? '2. أيام العمل المحتسبة والاستحقاق الأساسي' : '2. ساعات العمل والإجازات المدفوعة')}
                  </span>
                  <h4 style={{ margin: '4px 0 0 0', color: 'var(--primary-dark)' }}>
                    {modalWageMeta.isMixed
                      ? `${fmt(empSum.baseEarnings)} ج.م`
                      : (fixedDisplay.isFixedSalary
                        ? `${empSum.accomplishedWorkDaysCount || 0} يوم (${fmt(empSum.baseEarnings)} ج.م)`
                        : `${fmt(empSum.hours || 0)} ساعة (${fmt(empSum.baseEarnings)} ج.م)`)}
                  </h4>
                  {modalWageMeta.isMixed ? (
                    <div style={{ fontSize: '11px', color: '#334155', marginTop: '3px', fontWeight: '600' }}>
                      ثابت: {empSum.accomplishedWorkDaysCount || 0} يوم ({fmt(salaryCardsModel.fixedBaseEarnings)} ج.م) + ساعات: {fmt(salaryCardsModel.hourlyHours)} س ({fmt(salaryCardsModel.hourlyBaseEarnings)} ج.م)
                    </div>
                  ) : fixedDisplay.isFixedSalary && (
                    <div style={{ fontSize: '11px', color: '#334155', marginTop: '3px', fontWeight: '600' }}>
                      ساعات مسجلة: {fmt(empSum.hours || 0)} س • {empSum.completedCycle ? 'راتب كامل للدورة' : 'تراكم يومي حتى تاريخه'}
                    </div>
                  )}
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

                {fixedDisplay.isFixedSalary && empSum.unpaidLeaveDeduction > 0 && (
                  <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1.5px solid #cbd5e1' }}>
                    <span style={{ fontSize: '12px', color: '#475569', fontWeight: 'bold' }}>⏸️ خصم إجازات بدون أجر</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#334155' }}>
                      -{fmt(empSum.unpaidLeaveDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                      {empSum.unpaidLeaveDaysCount || 0} يوم × أجر اليوم ({fmt(empSum.dailyRate || 0)} ج.م)
                    </div>
                  </div>
                )}

                {fixedDisplay.isFixedSalary && (empSum.fixedHoursDeficitDeduction > 0 || empSum.hoursDeficitDaysCount > 0 || empSum.pendingHoursApprovalDaysCount > 0) && (
                  <div style={{ background: empSum.hoursDeficitDaysCount > 0 ? '#fef2f2' : '#fffbeb', padding: '14px', borderRadius: '10px', border: `1.5px solid ${empSum.hoursDeficitDaysCount > 0 ? '#fca5a5' : '#fcd34d'}` }}>
                    <span style={{ fontSize: '12px', color: empSum.hoursDeficitDaysCount > 0 ? '#991b1b' : '#92400e', fontWeight: 'bold' }}>⏳ خصم نقص ساعات اليوم (المنطق 2)</span>
                    <h4 style={{ margin: '4px 0 0 0', color: empSum.hoursDeficitDaysCount > 0 ? '#dc2626' : '#d97706' }}>
                      -{fmt(empSum.fixedHoursDeficitDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: empSum.hoursDeficitDaysCount > 0 ? '#991b1b' : '#b45309', marginTop: '2px' }}>
                      {empSum.hoursDeficitDaysCount > 0 ? `${empSum.hoursDeficitDaysCount} يوم مرفوض (${FIXED_HOURS_DEFICIT_REJECTION_TEXT})` : ''}
                      {empSum.pendingHoursApprovalDaysCount > 0 ? `${empSum.hoursDeficitDaysCount > 0 ? ' • ' : ''}${empSum.pendingHoursApprovalDaysCount} يوم معلق` : ''}
                    </div>
                  </div>
                )}

                {fixedDisplay.isFixedSalary && empSum.fixedStrictTimeDeduction > 0 && (
                  <div style={{ background: '#fffbeb', padding: '14px', borderRadius: '10px', border: '1.5px solid #fde047' }}>
                    <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 'bold' }}>⏱️ خصم الالتزام الصارم (المنطق 3)</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#b45309' }}>
                      -{fmt(empSum.fixedStrictTimeDeduction)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#78350f', marginTop: '2px' }}>
                      تأخير: {empSum.fixedStrictLateMinutes || 0} د | خروج مبكر: {empSum.fixedStrictEarlyMinutes || 0} د
                      {empSum.tieredLateDeduction > 0 ? ` | + لائحة: -${fmt(empSum.tieredLateDeduction)} ج.م` : ''}
                    </div>
                  </div>
                )}

                {((fixedDisplay.isFixedSalary ? tieredLateDisplay.amount : empSum.lateDeduction) > 0) && (
                  <div style={{ background: '#fff7ed', padding: '14px', borderRadius: '10px', border: '1px solid #fed7aa' }}>
                    <span style={{ fontSize: '12px', color: '#c2410c' }}>⏱️ خصومات التأخير اللائحي</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#ea580c' }}>
                      -{fmt(tieredLateDisplay.amount)} ج.م
                    </h4>
                    <div style={{ fontSize: '11px', color: '#9a3412', marginTop: '2px' }}>
                      خصم {tieredLateDisplay.minutes} دقيقة ({empSum.lateIncidentsCount} واقعة تأخير)
                    </div>
                  </div>
                )}

                {(empSum.absenceDaysCount > 0 || empSum.absenceDeduction > 0) && (
                  <div style={{ background: '#fef2f2', padding: '14px', borderRadius: '10px', border: '1px solid #fecaca' }}>
                    <span style={{ fontSize: '12px', color: '#991b1b' }}>🚫 الغياب بدون إذن (غير مدفوع)</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#dc2626' }}>
                      {empSum.absenceDeduction > 0 ? `-${fmt(empSum.absenceDeduction)} ج.م (${empSum.absenceDaysCount} يوم)` : `عدد ${empSum.absenceDaysCount} يوم غياب`}
                    </h4>
                    <div style={{ fontSize: '11px', color: '#7f1d1d', marginTop: '2px' }}>
                      {empSum.absenceDeduction > 0
                        ? `خصم ${empSum.absenceDaysCount} يوم × أجر اليوم (${fmt(empSum.dailyRate || 0)} ج.م)`
                        : 'غير مدفوع (0 ساعة عمل / 0.00 ج.م خصم إضافي)'}
                    </div>
                  </div>
                )}

                {empSum.noShiftDaysCount > 0 && (
                  <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                    <span style={{ fontSize: '12px', color: '#475569' }}>⏸️ أيام بدون وردية مجدولة</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#334155' }}>
                      عدد {empSum.noShiftDaysCount} يوم
                    </h4>
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                      لا ساعات مدفوعة (0 س / 0.00 ج.م) ولا احتساب غياب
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

                {Array.isArray(empSum.deferredLoansBreakdown) && empSum.deferredLoansBreakdown.length > 0 && (
                  <div style={{ background: '#fffbeb', padding: '14px', borderRadius: '10px', border: '1.5px solid #fcd34d' }}>
                    <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 'bold' }}>⏸️ سلف / أقساط مؤجلة عن الدورة</span>
                    <h4 style={{ margin: '4px 0 0 0', color: '#b45309' }}>
                      0.00 ج.م (غير مخصوم)
                    </h4>
                    <div style={{ fontSize: '11px', color: '#92400e', marginTop: '2px' }}>
                      توجد ({empSum.deferredLoansBreakdown.length}) سلفة تم تأجيلها إلى: {empSum.deferredLoansBreakdown.map((d) => d.deferredTo).join('، ')}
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
                        {timeline.stats.noShiftDaysCount > 0 && (
                          <span style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                            ⏸️ ليس له وردية: {timeline.stats.noShiftDaysCount}
                          </span>
                        )}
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
                      {(timeline.stats.noShiftDaysCount > 0 || timeline.rows.some(r => r.isNoShiftDayWork)) && (
                        <button
                          type="button"
                          onClick={() => setTimelineFilter('no_shifts')}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '6px',
                            fontSize: '11.5px',
                            fontWeight: 'bold',
                            cursor: 'pointer',
                            border: timelineFilter === 'no_shifts' ? '1.5px solid #475569' : '1px solid var(--border)',
                            background: timelineFilter === 'no_shifts' ? '#475569' : 'var(--surface-muted)',
                            color: timelineFilter === 'no_shifts' ? '#fff' : 'var(--text)'
                          }}
                        >
                          ⏸️ ليس له وردية ({timeline.stats.noShiftDaysCount})
                        </button>
                      )}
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
                              const isNoShift = row.type === 'no_shift';
                              const isLeave = row.type === 'leave';
                              const isAbs = row.type === 'absence';
                              const isPre = row.type === 'pre_hire';
                              const isOtherBranch = row.type === 'other_branch';
                              const isFullSalaryDay = row.type === 'full_salary_day';
                              const isOutOfContract = row.type === 'out_of_contract';

                              let rowBg = '#fff';
                              if (isShift) {
                                if (row.isRejectedPhoto || row.hoursDeficitStatus === 'rejected') rowBg = '#fef2f2';
                                else if (row.hoursDeficitStatus === 'pending' || row.isNoShiftDayWork) rowBg = '#fffbeb';
                                else if (row.isRestDayWork) rowBg = '#f0fdf4';
                                else if (row.hasPerm) rowBg = '#fefce8';
                                else if (row.seq % 2 === 0) rowBg = '#f8fafc';
                              } else if (isFullSalaryDay) {
                                rowBg = '#f0fdf4';
                              } else if (isOutOfContract) {
                                rowBg = '#f8fafc';
                              } else if (isRest) {
                                rowBg = '#f0f9ff';
                              } else if (isNoShift) {
                                rowBg = '#f8fafc';
                              } else if (isLeave) {
                                rowBg = row.isUnpaid ? '#f8fafc' : '#f0fdf4';
                              } else if (isAbs) {
                                rowBg = '#fee2e2';
                              } else if (isPre) {
                                rowBg = '#f8fafc';
                              } else if (isOtherBranch) {
                                rowBg = '#fffbeb';
                              }

                              return (
                                <tr key={row.id} style={{ background: rowBg, borderBottom: '1px solid var(--border)' }}>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold', color: 'var(--muted)' }}>
                                    {row.seq}
                                  </td>
                                  <td style={{ padding: '5px 8px', fontWeight: 'bold' }}>
                                    <div style={{ color: isRest ? '#0369a1' : (isNoShift ? '#475569' : (isLeave ? (row.isUnpaid ? '#64748b' : '#15803d') : (isAbs ? '#dc2626' : 'var(--text)'))) }}>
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
                                          background: row.isSecondment ? '#eff6ff' : (row.isRestDayWork ? '#e0f2fe' : (row.isNoShiftDayWork ? '#fef3c7' : (row.isSwapped ? '#fef3c7' : '#dcfce7'))),
                                          color: row.isSecondment ? '#1d4ed8' : (row.isRestDayWork ? '#0369a1' : (row.isNoShiftDayWork ? '#b45309' : (row.isSwapped ? '#b45309' : '#15803d'))),
                                          border: `1px solid ${row.isSecondment ? '#bfdbfe' : (row.isRestDayWork ? '#bae6fd' : (row.isNoShiftDayWork ? '#fcd34d' : (row.isSwapped ? '#fde68a' : '#86efac')))}`,
                                          padding: '2px 6px',
                                          borderRadius: '4px',
                                          fontWeight: 'bold',
                                          fontSize: '10px',
                                          display: 'inline-block'
                                        }}>
                                          {row.isSecondment ? `🔄 وردية انتداب (${row.targetBranchName || row.branchName || 'فرع الانتداب'})` : (row.isRestDayWork ? '🛋️ عمل في يوم راحة' : (row.isNoShiftDayWork ? '⚠️ حضور في يوم بدون وردية' : (row.isSwapped ? '🔄 وردية متبدلة' : '🟢 وردية عمل')))}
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
                                        {row.isNoShiftDayWork && (
                                          <div style={{ fontSize: '9px', color: '#b45309', marginTop: '2px', fontWeight: 'bold' }}>
                                            (محتسبة كساعات عادية أساسية)
                                          </div>
                                        )}
                                        {row.isSwapped && row.swappedWithName && (
                                          <div style={{ fontSize: '9px', color: '#b45309', marginTop: '1px' }}>
                                            بديل عن {row.swappedWithName}
                                          </div>
                                        )}
                                        {row.hoursDeficitStatus === 'rejected' && (
                                          <div style={{ fontSize: '9.5px', background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: '4px', padding: '1px 5px', marginTop: '3px', fontWeight: 800 }}>
                                            ⚠️ {FIXED_HOURS_DEFICIT_REJECTION_TEXT}
                                          </div>
                                        )}
                                        {row.hoursDeficitStatus === 'pending' && (
                                          <div style={{ fontSize: '9.5px', background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', borderRadius: '4px', padding: '1px 5px', marginTop: '3px', fontWeight: 800 }}>
                                            ⏳ {row.hoursDeficitReason || 'بانتظار موافقة الإدارة العليا على ساعات اليوم'}
                                          </div>
                                        )}
                                        {row.hoursDeficitStatus === 'approved' && (
                                          <div style={{ fontSize: '9.5px', background: '#f0fdf4', color: '#15803d', border: '1px solid #86efac', borderRadius: '4px', padding: '1px 5px', marginTop: '3px', fontWeight: 800 }}>
                                            ✅ حضور معتمد (تجاوز نقص الساعات)
                                          </div>
                                        )}
                                        {(row.strictTimeDeduction > 0 || row.tieredLateDeduction > 0) && (
                                          <div style={{ fontSize: '9px', background: '#fff7ed', color: '#9a3412', border: '1px solid #fed7aa', borderRadius: '4px', padding: '1px 5px', marginTop: '3px', fontWeight: 700 }}>
                                            {row.strictLateMinutes > 0 ? `تأخير ${row.strictLateMinutes} د ` : ''}
                                            {row.strictEarlyMinutes > 0 ? `خروج مبكر ${row.strictEarlyMinutes} د ` : ''}
                                            {row.strictTimeDeduction > 0 ? `(-${fmt(row.strictTimeDeduction)} ج.م)` : ''}
                                            {row.tieredLateDeduction > 0 ? ` + لائحة (-${fmt(row.tieredLateDeduction)} ج.م)` : ''}
                                          </div>
                                        )}
                                      </div>
                                    ) : isFullSalaryDay ? (
                                      <span style={{
                                        background: '#dcfce7',
                                        color: '#15803d',
                                        border: '1px solid #86efac',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        ✅ يوم محسوب بالراتب الثابت الكامل
                                      </span>
                                    ) : isOutOfContract ? (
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
                                        🔒 خارج التعاقد
                                      </span>
                                    ) : isNoShift ? (
                                      <span style={{
                                        background: '#f1f5f9',
                                        color: '#334155',
                                        border: '1px solid #cbd5e1',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        ⏸️ ليس له وردية
                                      </span>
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
                                    ) : isOtherBranch ? (
                                      <span style={{
                                        background: '#fef3c7',
                                        color: '#92400e',
                                        border: '1px solid #fde68a',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        fontWeight: 'bold',
                                        fontSize: '10px',
                                        display: 'inline-block'
                                      }}>
                                        🏢 مجدول بفرع آخر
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

              {/* Fixed Salary Logic 2 Deficit Days Table */}
              {fixedDisplay.logic2DeficitRows.length > 0 && (
                <div style={{ marginBottom: '22px', background: '#ffffff', border: '1.5px solid #fca5a5', borderRadius: '12px', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>⏳</span> جدول أيام نقص الساعات المعتمدة (المنطق 2 — {fixedDisplay.logic2DeficitRows.length} يوم)
                    </h4>
                    <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#991b1b', background: '#fee2e2', padding: '3px 10px', borderRadius: '6px' }}>
                      إجمالي خصم عجز الساعات: -{fmt(empSum.fixedHoursDeficitDeduction || 0)} ج.م
                    </span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center', background: '#ffffff', borderRadius: '8px', overflow: 'hidden', border: '1px solid #fecaca' }}>
                      <thead>
                        <tr style={{ background: '#fef2f2', color: '#991b1b', borderBottom: '1px solid #fca5a5' }}>
                          <th style={{ padding: '8px 10px' }}>اليوم والتاريخ</th>
                          <th style={{ padding: '8px 10px' }}>الحد الأدنى المطلوب</th>
                          <th style={{ padding: '8px 10px' }}>الصافي الفعلي</th>
                          <th style={{ padding: '8px 10px' }}>الحالة والسبب</th>
                          <th style={{ padding: '8px 10px' }}>قيمة الخصم</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fixedDisplay.logic2DeficitRows.map((dRow) => (
                          <tr key={dRow.id} style={{ borderBottom: '1px solid #fee2e2', background: dRow.hoursDeficitStatus === 'rejected' ? '#fff5f5' : '#fffbeb' }}>
                            <td style={{ padding: '7px 10px', fontWeight: 700, color: '#0f172a' }}>{dRow.dayName} {dRow.date}</td>
                            <td style={{ padding: '7px 10px', fontWeight: 700 }}>{dRow.requiredHours} س</td>
                            <td style={{ padding: '7px 10px', fontWeight: 700, color: '#b45309' }}>{dRow.actualWorkedHours} س</td>
                            <td style={{ padding: '7px 10px', fontWeight: 700, color: dRow.hoursDeficitStatus === 'rejected' ? '#dc2626' : '#d97706' }}>
                              {dRow.hoursDeficitStatus === 'rejected' ? FIXED_HOURS_DEFICIT_REJECTION_TEXT : dRow.reason}
                            </td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#dc2626' }}>-{fmt(dRow.deductionAmount)} ج.م</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Fixed Salary Logic 3 Strict Attendance & Early Exit Breakdown Table */}
              {fixedDisplay.logic3StrictRows.length > 0 && (
                <div style={{ marginBottom: '22px', background: '#ffffff', border: '1.5px solid #fde047', borderRadius: '12px', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#92400e', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>⏱️</span> جدول الالتزام الصارم بدقائق الحضور والانصراف (المنطق 3 — {fixedDisplay.logic3StrictRows.length} يوم)
                    </h4>
                    <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#92400e', background: '#fef3c7', padding: '3px 10px', borderRadius: '6px' }}>
                      خصم الدقائق: -{fmt(empSum.fixedStrictTimeDeduction || 0)} ج.م
                      {empSum.tieredLateDeduction > 0 ? ` + لائحة التأخير: -${fmt(empSum.tieredLateDeduction)} ج.م` : ''}
                    </span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px', textAlign: 'center', background: '#ffffff', borderRadius: '8px', overflow: 'hidden', border: '1px solid #fde68a' }}>
                      <thead>
                        <tr style={{ background: '#fefce8', color: '#854d0e', borderBottom: '1px solid #fde047' }}>
                          <th style={{ padding: '7px 8px' }}>التاريخ</th>
                          <th style={{ padding: '7px 8px' }}>بداية الشيفت</th>
                          <th style={{ padding: '7px 8px' }}>بصمة الدخول</th>
                          <th style={{ padding: '7px 8px' }}>دقائق التأخير وخصمها</th>
                          <th style={{ padding: '7px 8px' }}>نهاية الشيفت</th>
                          <th style={{ padding: '7px 8px' }}>بصمة الخروج</th>
                          <th style={{ padding: '7px 8px' }}>دقائق الخروج المبكر وخصمها</th>
                          {fixedDisplay.enableLatePenaltyPolicy && <th style={{ padding: '7px 8px' }}>لائحة التأخير</th>}
                          <th style={{ padding: '7px 8px' }}>إجمالي خصم اليوم</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fixedDisplay.logic3StrictRows.map((sRow) => (
                          <tr key={sRow.id} style={{ borderBottom: '1px solid #fef3c7' }}>
                            <td style={{ padding: '6px 8px', fontWeight: 700, color: '#0f172a' }}>{sRow.date}</td>
                            <td style={{ padding: '6px 8px', color: '#2563eb', fontWeight: 600 }}>{sRow.scheduledStart}</td>
                            <td style={{ padding: '6px 8px', fontWeight: 700, color: sRow.strictLateMinutes > 0 ? '#dc2626' : '#0f766e' }}>{sRow.timeIn}</td>
                            <td style={{ padding: '6px 8px', color: sRow.strictLateMinutes > 0 ? '#dc2626' : '#64748b', fontWeight: 700 }}>
                              {sRow.strictLateMinutes > 0 ? `${sRow.strictLateMinutes} د (-${fmt(sRow.lateDeductionAmount)} ج.م)` : '—'}
                            </td>
                            <td style={{ padding: '6px 8px', color: '#2563eb', fontWeight: 600 }}>{sRow.scheduledEnd}</td>
                            <td style={{ padding: '6px 8px', fontWeight: 700, color: sRow.strictEarlyMinutes > 0 ? '#dc2626' : '#0f766e' }}>{sRow.timeOut}</td>
                            <td style={{ padding: '6px 8px', color: sRow.strictEarlyMinutes > 0 ? '#dc2626' : '#64748b', fontWeight: 700 }}>
                              {sRow.strictEarlyMinutes > 0 ? `${sRow.strictEarlyMinutes} د (-${fmt(sRow.earlyDeductionAmount)} ج.م)` : '—'}
                            </td>
                            {fixedDisplay.enableLatePenaltyPolicy && (
                              <td style={{ padding: '6px 8px', color: sRow.tieredLateDeduction > 0 ? '#c2410c' : '#64748b', fontWeight: 700 }}>
                                {sRow.tieredLateDeduction > 0 ? `-${fmt(sRow.tieredLateDeduction)} ج.م` : '—'}
                              </td>
                            )}
                            <td style={{ padding: '6px 8px', fontWeight: 800, color: '#b91c1c' }}>
                              -{fmt(sRow.totalDayDeduction)} ج.م
                              {sRow.isCappedAtDailyRate && (
                                <span style={{ display: 'block', fontSize: '9.5px', color: '#64748b', fontWeight: 600 }}>(سقف أجر اليوم)</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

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
                        إجمالي خصم التأخيرات اللائحية: {fmt(tieredLateDisplay.amount)} ج.م ({tieredLateDisplay.minutes} دقيقة)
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

              {/* Loans and Installments Detailed Breakdown Table (including deferred loans notice) */}
              {((Array.isArray(empSum.loansBreakdown) && empSum.loansBreakdown.length > 0) || (Array.isArray(empSum.deferredLoansBreakdown) && empSum.deferredLoansBreakdown.length > 0)) && (
                <div style={{ marginBottom: '22px', background: 'var(--surface)', border: '1.5px solid #fca5a5', borderRadius: '12px', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontFamily: 'Cairo', color: '#991b1b', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>💳</span> جدول السلف والأقساط الشهرية ({(empSum.loansBreakdown?.length || 0)} مخصوم{(empSum.deferredLoansBreakdown?.length || 0) > 0 ? ` + ${empSum.deferredLoansBreakdown.length} مؤجل` : ''})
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
                        {(empSum.loansBreakdown || []).map((l) => (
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
                        {(empSum.deferredLoansBreakdown || []).map((dl) => (
                          <tr key={dl.id} style={{ borderBottom: '1px solid #fde68a', background: '#fffbeb' }}>
                            <td style={{ padding: '7px 10px', fontWeight: 700, textAlign: 'right', color: '#92400e' }}>
                              {dl.typeLabel}
                              {dl.deferralReason ? <div style={{ fontSize: '11px', fontWeight: 'normal', color: '#b45309' }}>📝 {dl.deferralReason}</div> : null}
                            </td>
                            <td style={{ padding: '7px 10px' }}>{dl.date}</td>
                            <td style={{ padding: '7px 10px' }}>{fmt(dl.totalAmount)} ج.م</td>
                            <td style={{ padding: '7px 10px', color: '#16a34a' }}>{fmt(dl.paidAmount)} ج.م</td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#b45309' }}>0.00 ج.م</td>
                            <td style={{ padding: '7px 10px', fontWeight: 800, color: '#92400e' }}>{fmt(dl.remainingBalance)} ج.م</td>
                            <td style={{ padding: '7px 10px' }}>
                              <span style={{
                                background: '#fef3c7',
                                color: '#92400e',
                                border: '1px solid #fcd34d',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                fontSize: '11px',
                                fontWeight: 700
                              }}>
                                ⏸️ تم التأجيل إلى شهر {dl.deferredTo}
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
