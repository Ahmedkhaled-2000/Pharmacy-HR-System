import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { shouldRouteDirectToAdmin, isDualApprovalRequest, doesRequestRequireAdminApproval } from '../../utils/jobsHelper';
import EmployeePermissionsModule from '../employee-portal/EmployeePermissionsModule';
import EmployeeLoansModule from '../employee-portal/EmployeeLoansModule';
import EmployeeEvaluationsModule from '../employee-portal/EmployeeEvaluationsModule';
import PayslipPrintModal from '../payroll/PayslipPrintModal';
import { printEmployeePayslipDirect, triggerDirectPrint } from '../../utils/printHelper';
import BylawsModule from '../bylaws/BylawsModule';
import IncomeExpensesModule from '../finance/IncomeExpensesModule';
import { getFormattedRequestBadge } from '../requests/RequestsModule';
import { ApprovalTimelineStepper, PermissionCycleHistoryAndControls, LeaveCycleHistoryAndControls } from '../requests/RequestCycleContextPanels';
import { formatArabicDateTime, resolveBranchStageDisplay, resolveHigherMgmtStageTimestamp } from '../../utils/requestAttributionHelper';
import EvaluationsModule, { getJobEvaluationCriteria } from '../evaluations/EvaluationsModule';
import { notifyAdminOnNewRequest } from '../../utils/gmailService';
import BranchResignationModule from '../resignation/BranchResignationModule';
import { normalizeSchedule } from '../roster/RosterModule';
import BranchMonthlyRosterModule from '../branches/BranchMonthlyRosterModule';
import EmployeeRosterEditModal from '../branches/EmployeeRosterEditModal';
import BranchSalesEntryModal from '../branches/BranchSalesEntryModal';
import BranchDirectivesModule from '../branches/BranchDirectivesModule';
import BranchRecruitmentNeedModal from './BranchRecruitmentNeedModal';
import BranchEmergencyCoverModal from './BranchEmergencyCoverModal';
import BranchWhatsAppModule from './BranchWhatsAppModule';
import DayDetailsModal from '../attendance/DayDetailsModal';
import { shouldShowRequestToBranch, getEmpDisplayName, isEmployeeActive, getEmployeeManualPunchesCount, isShiftManualPunch, calculateEmployeeLeaveStats, getEmployeeApprovedLeaves, getEmployeeCurrentApprovedLeave, getLeaveTypeBadgeInfo, fmt, getRealTodayStr, getRealDate, getRealNowTimeStr } from '../../utils/formatters';
import { calculateInclusiveLeaveDays } from '../../utils/universalCalculationKernel';
import { recalculateEmployeeCycleLateness, reconcileEmployeeScheduleOrPunchChange, applyApprovedPermissionsToShifts, isApprovedPermissionForDate, getEffectiveShiftHours, getShiftHoursMetrics } from '../../utils/latePenaltyEngine';
import EmployeePermissionsManagementModule from '../permissions/EmployeePermissionsManagementModule';
import { getCycleDateRange, createDatePredicate, getActivePayrollMonth, isPayrollPeriodFrozenForDate, isPayrollMonthFrozen } from '../../utils/periodEngine';
import { getEmployeeDaySchedule, findEmployeeRoster } from '../../utils/rosterEngine';
import { getBranchIdentifiers, isEmployeeInBranch } from '../../utils/disciplinaryPenaltyEngine';
import { triggerAndroidApkDownload } from '../../utils/nativeAppUpdater';
import { enqueueRequestDecision } from '../../utils/syncEngine';
import { apiSubmitRequestDecision } from '../../utils/apiClient';
import { dispatchAtomicRequestDecision } from '../../utils/requestDecisionDispatcher';
import { emitLiveRequestUpdated } from '../../utils/socketClient';
import { broadcastStateChange } from '../../utils/offlineSync';
import { safeStorage } from '../../utils/safeStorage';
import AdjustmentUnitInputCard from '../common/AdjustmentUnitInputCard';
import {
  buildPrivacySafeBranchAdjustmentRequest,
  formatAdjustmentDisplayForRole,
  normalizeAdjustmentKind,
  isPlainAdjustmentRequest
} from '../../utils/adjustmentCalculationEngine';

const WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export const BRANCH_REQUEST_TITLES = {
  all: {
    title: '📋 كافة طلبات وموافقات موظفي الفرع',
    desc: 'معاينة واعتماد جميع طلبات موظفي الفرع (إجازات، أذونات، تعديل بصمات، ساعات إضافية، تبديل ورديات)'
  },
  leave: {
    title: '🏖️ طلبات إجازات موظفي الفرع',
    desc: 'معاينة واعتماد طلبات الإجازات الاعتيادية والعارضة والمرضية لموظفي الفرع وفحص رصيد الإجازات'
  },
  schedule_deviation: {
    title: '⚠️ طلبات عدم الالتزام بالجدول',
    desc: 'معاينة حالات الحضور والانصراف المتأخر غير المتطابقة مع مواعيد العمل والورديات المقررة'
  },
  manual_punch: {
    title: '🖐️ طلبات تسجيل وتعديل البصمات اليدوية',
    desc: 'مراجعة وتوثيق بصمات الدخول والخروج اليدوية المصححة لموظفي الفرع'
  },
  overtime: {
    title: '⭐ طلبات الساعات الإضافية لموظفي الفرع',
    desc: 'اعتماد ومراجعة ساعات العمل الإضافية المنجزة واحتساب مستحقات التشغيل الإضافي'
  },
  permission: {
    title: '⏰ أذونات واستئذانات موظفي الفرع',
    desc: 'مراجعة وتوقيع أذونات التأخير والخروج المبكر وساعات الاستئذان المعتمدة'
  },
  swap: {
    title: '🔄 طلبات تبديل ومناوبة الورديات',
    desc: 'معاينة وموافقة طلبات تبديل الورديات والشفتات التبادلية بين زملاء الفرع'
  },
  shift_adjustment: {
    title: '⏱️ طلبات تعديلات الشفتات والمواعيد',
    desc: 'تعديل ومواءمة فترات الورديات ومواعيد الحضور والانصراف التشغيلية'
  },
  roster_edit: {
    title: '📅 طلبات تعديلات الجداول الشهرية',
    desc: 'معاينة واعتماد تعديلات الجداول التكليفية والورديات لموظفي الفرع'
  },
  comp_offs: {
    title: '🛋️ طلبات إجازات بدل الراحة والتشغيل',
    desc: 'اعتماد أيام التعويض وبدل الراحة مقابل العمل في العطلات والراحات الأسبوعية'
  },
  comp_off: {
    title: '🛋️ طلبات إجازات بدل الراحة والتشغيل',
    desc: 'اعتماد أيام التعويض وبدل الراحة مقابل العمل في العطلات والراحات الأسبوعية'
  }
};

function getArabicWeekday(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return WEEKDAYS_AR[d.getDay()] || '';
}

function formatMoney(num) {
  return (parseFloat(num) || 0).toFixed(2);
}

function getActiveElapsedStr(activeShift) {
  if (!activeShift || !activeShift.timeIn) return '';
  try {
    const now = new Date();
    const [h, m] = activeShift.timeIn.split(':').map(Number);
    let start;
    if (activeShift.date && /^\d{4}-\d{2}-\d{2}$/.test(activeShift.date)) {
      const [y, mon, d] = activeShift.date.split('-').map(Number);
      start = new Date(y, mon - 1, d, h, m, 0, 0);
    } else {
      start = new Date();
      start.setHours(h, m, 0, 0);
    }
    let diffMs = now - start;
    if (diffMs < 0) diffMs += 24 * 3600 * 1000;
    const hrs = Math.floor(diffMs / 3600000);
    const mins = Math.floor((diffMs % 3600000) / 60000);
    return `${hrs}س و ${mins}د`;
  } catch {
    return '';
  }
}

function getActiveBreakStr(activeShift) {
  if (!activeShift || !activeShift.breakStartTime) return '';
  try {
    const now = new Date();
    const [h, m] = activeShift.breakStartTime.split(':').map(Number);
    const start = new Date();
    start.setHours(h, m, 0, 0);
    let diffMs = now - start;
    if (diffMs < 0) diffMs += 24 * 3600 * 1000;
    const mins = Math.floor(diffMs / 60000);
    return `${mins}د`;
  } catch {
    return '';
  }
}

/**
 * Safely determines if an employee is currently genuinely live and clocked-in on duty.
 * Validates against:
 * 1. Existence of active shift with timeIn and NO timeOut.
 * 2. status !== 'completed' and isLiveActive !== false.
 * 3. Legitimate current date: today's date, or yesterday evening (>= 17:00) for overnight shift.
 * 4. Checks state.shifts: if state.shifts has a completed shift for this employee on that date
 *    with a timeOut, the shift is already finished and NOT currently live.
 */
export function getEmployeeLiveActiveShift(emp, state) {
  if (!emp || !emp.id || !state || !state.activeShifts) return null;
  const activeShiftsMap = state.activeShifts || {};

  const candidate = activeShiftsMap[emp.id] ||
    activeShiftsMap[String(emp.id)] ||
    (emp.code && activeShiftsMap[emp.code]) ||
    (emp.code && activeShiftsMap[String(emp.code)]) ||
    Object.values(activeShiftsMap).find(s =>
      s && (String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code)))
    );

  if (!candidate || !candidate.timeIn) return null;

  // If timeOut is present, or marked completed/inactive, it is not live
  if (candidate.timeOut || candidate.status === 'completed' || candidate.isLiveActive === false) {
    return null;
  }

  const todayStr = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
  const shiftDate = candidate.date || todayStr;

  // Validate shift freshness:
  // Must be today, or yesterday evening (>= 17:00) for a legitimate overnight night shift
  if (shiftDate !== todayStr) {
    const dNow = new Date(todayStr);
    const dShift = new Date(shiftDate);
    const diffDays = Math.round((dNow - dShift) / (1000 * 3600 * 24));
    if (diffDays !== 1) {
      // Stale shift from earlier days
      return null;
    }
    // If from yesterday, must have started in evening (>= 17:00)
    const [inH] = String(candidate.timeIn).split(':').map(Number);
    if (isNaN(inH) || inH < 17) {
      return null;
    }
  }

  // Cross-reference with state.shifts:
  // If state.shifts already recorded a completed checkout for this employee on this date, candidate is stale
  const completedMatch = (state.shifts || []).find(s => {
    if (!s || s.date !== shiftDate) return false;
    const isEmpMatch = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
    if (!isEmpMatch) return false;
    if (!s.timeOut || s.timeOut === '—') return false;
    if (s.timeIn && candidate.timeIn) {
      const sInPrefix = String(s.timeIn || '').slice(0, 5);
      const cInPrefix = String(candidate.timeIn || '').slice(0, 5);
      if (sInPrefix && cInPrefix && sInPrefix === cInPrefix) return true;
    }
    return Boolean(s.timeOut && s.hours > 0);
  });

  if (completedMatch) {
    return null;
  }

  return candidate;
}

export function getArabicStatusBadge(status, adminApproved, branchApproved, req = null) {
  if (status === 'rejected') {
    return <span className="approval-status-badge rejected" style={{ background: '#fee2e2', color: '#b91c1c', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>🔴 مرفوض نهائياً</span>;
  }
  if (status === 'approved' && (adminApproved || branchApproved)) {
    return <span className="approval-status-badge approved" style={{ background: '#dcfce7', color: '#15803d', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>🟢 معتمد نهائياً</span>;
  }
  if (req?.branchDecision === 'rejected' || req?.branchRejected) {
    return <span className="approval-status-badge pending" style={{ background: '#ffedd5', color: '#c2410c', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>⏳ قيد نظر الإدارة (لم يوافق الفرع)</span>;
  }
  if (status === 'pending_admin' || branchApproved || (status === 'approved' && !adminApproved)) {
    return <span className="approval-status-badge pending" style={{ background: '#fef3c7', color: '#b45309', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>🟡 بانتظار الإدارة العليا</span>;
  }
  if (status === 'partial') {
    return <span className="approval-status-badge pending" style={{ background: '#e0f2fe', color: '#0369a1', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>🔵 سداد جزئي</span>;
  }
  return <span className="approval-status-badge pending" style={{ background: '#fef9c3', color: '#a16207', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>⏳ قيد المراجعة</span>;
}

export function getArabicBranchApprovalBadge(branchApproved, status, req = null) {
  const isBranchSent = Boolean(
    req?.submittedByBranchManager ||
    req?.createdRole === 'branch' ||
    req?.createdRole === 'branch_manager' ||
    req?.creatorRole === 'branch' ||
    req?.creatorRole === 'branch_manager' ||
    req?.createdBy === 'branch' ||
    req?.senderRole === 'branch' ||
    req?.submittedBy === 'branch_manager' ||
    req?.submittedBy === 'branch' ||
    req?.branchManagerStatus === 'branch_sent' ||
    req?.branchStatus === 'branch_sent' ||
    req?.type === 'disciplinary_penalty' ||
    req?.type === 'roster_update' ||
    req?.type === 'roster_edit' ||
    req?.type === 'roster_edit_request' ||
    (typeof req?.details === 'string' && (req.details.includes('قام مدير فرع') || req.details.includes('مدير الفرع')))
  );
  if (isBranchSent) {
    return (
      <span style={{ color: '#047857', fontWeight: 'bold', fontSize: '12px', background: '#ecfdf5', padding: '3px 8px', borderRadius: '6px', border: '1px solid #a7f3d0', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        <span>🏢</span>
        <span>مرسل من طرفك للإدارة</span>
      </span>
    );
  }
  if (branchApproved) {
    return <span style={{ color: '#16a34a', fontWeight: 'bold', fontSize: '12.5px' }}>🟢 تم اعتمادك</span>;
  }
  if (req?.branchDecision === 'rejected' || req?.branchRejected) {
    return <span style={{ color: '#dc2626', fontWeight: 'bold', fontSize: '12.5px' }}>❌ لم توافق (محال للإدارة)</span>;
  }
  if (status === 'rejected') {
    return <span style={{ color: '#dc2626', fontWeight: 'bold', fontSize: '12.5px' }}>🔴 مرفوض</span>;
  }
  return <span style={{ color: '#d97706', fontWeight: 'bold', fontSize: '12.5px' }}>⏳ بانتظار موافقتك</span>;
}

export function getRequestSortTime(r) {
  if (!r) return 0;
  if (r.createdAt) {
    const t = new Date(r.createdAt).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (r.timestamp) {
    const t = new Date(r.timestamp).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (r.updatedAt) {
    const t = new Date(r.updatedAt).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (r.id) {
    const parts = String(r.id).split('_');
    for (const p of parts) {
      const num = parseInt(p, 10);
      if (!isNaN(num) && num > 1000000000000) return num;
    }
  }
  if (r.date) {
    const t = new Date(r.date).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (r.startDate) {
    const t = new Date(r.startDate).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  return 0;
}

// ─────────────────────────────────────────────────────────────
// ── MULTI-DAY BATCH PUNCH HELPERS FOR BRANCH MANAGERS ──
// ─────────────────────────────────────────────────────────────
function buildDayPunchObject(dateStr, empId, defaultTimeIn = '09:00', defaultTimeOut = '17:00', defaultBreak = '0', defaultPunchType = 'full', state = {}, explicitShift = null) {
  const emp = (state.employees || []).find((e) => String(e.id) === String(empId));
  const existingShift = explicitShift || (state.shifts || []).find(s =>
    (String(s.employeeId) === String(empId) || (emp?.code && String(s.employeeCode) === String(emp.code))) &&
    s.date === dateStr &&
    s.status !== 'cancelled' && !s.isCancelled
  );

  const daySched = empId ? getEmployeeDaySchedule(empId, dateStr, state) : null;
  const isOff = daySched?.type === 'off';
  const profileHours = parseFloat(emp?.workHoursPerDay || emp?.workHours) || 8;
  let schedHours = profileHours;
  if (daySched && daySched.start && daySched.end && daySched.type !== 'off') {
    const [sH, sM] = daySched.start.split(':').map(Number);
    const [eH, eM] = daySched.end.split(':').map(Number);
    let sMins = sH * 60 + (sM || 0);
    let eMins = eH * 60 + (eM || 0);
    if (eMins <= sMins) eMins += 24 * 60;
    schedHours = Math.round(((eMins - sMins) / 60) * 100) / 100;
  } else if (daySched && daySched.hours && daySched.type !== 'off') {
    schedHours = parseFloat(daySched.hours) || profileHours;
  }

  const pType = defaultPunchType;
  const isCheckInOnly = pType === 'in';

  const timeIn = existingShift?.timeIn && existingShift.timeIn !== '—'
    ? existingShift.timeIn
    : defaultTimeIn;
  const timeOut = isCheckInOnly
    ? ''
    : (existingShift?.timeOut && existingShift.timeOut !== '—' ? existingShift.timeOut : defaultTimeOut);

  const bH = parseFloat(existingShift?.breakHours !== undefined ? existingShift.breakHours : defaultBreak) || 0;

  let calcGrossHours = 0;
  let calcNetHours = 0;
  if (!isCheckInOnly && timeIn && timeOut) {
    const [inH, inM] = timeIn.split(':').map(Number);
    const [outH, outM] = timeOut.split(':').map(Number);
    let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
    if (diff < 0) diff += 24 * 60;
    calcGrossHours = Math.round((diff / 60) * 100) / 100;
    calcNetHours = Math.max(0, Math.round((calcGrossHours - bH) * 100) / 100);
  }

  const regularHours = isCheckInOnly ? 0 : Math.min(calcNetHours, schedHours);
  const overtimeHours = isCheckInOnly ? 0 : Math.max(0, Math.round((calcNetHours - schedHours) * 100) / 100);

  return {
    date: dateStr,
    dayName: getArabicWeekday(dateStr),
    timeIn,
    timeOut,
    breakHours: String(bH),
    punchType: pType,
    shiftId: existingShift?.id || null,
    hasExistingShift: Boolean(existingShift),
    existingSummary: existingShift ? `${existingShift.timeIn || '—'} ➔ ${existingShift.timeOut || '—'}` : 'لا توجد بصمة مسجلة',
    isOffDay: isOff,
    schedHours,
    regularHours,
    overtimeHours,
    grossHours: calcGrossHours,
    netHours: calcNetHours
  };
}

function generateBatchDaysList(
  startStr,
  endStr,
  empId,
  arg4 = true,
  arg5 = '09:00',
  arg6 = '17:00',
  arg7 = '0',
  arg8 = 'full',
  arg9 = {}
) {
  if (!startStr || !endStr) return [];
  const results = [];
  try {
    let excludeOffDays = true;
    let defaultTimeIn = '09:00';
    let defaultTimeOut = '17:00';
    let defaultBreak = '0';
    let defaultPunchType = 'full';
    let stateObj = {};

    if (typeof arg4 === 'boolean') {
      excludeOffDays = arg4;
      defaultTimeIn = typeof arg5 === 'string' ? arg5 : '09:00';
      defaultTimeOut = typeof arg6 === 'string' ? arg6 : '17:00';
      defaultBreak = String(arg7 ?? '0');
      defaultPunchType = typeof arg8 === 'string' ? arg8 : 'full';
      stateObj = (arg9 && typeof arg9 === 'object') ? arg9 : {};
    } else if (typeof arg4 === 'string') {
      defaultTimeIn = arg4 || '09:00';
      defaultTimeOut = typeof arg5 === 'string' ? arg5 : '17:00';
      defaultBreak = String(arg6 ?? '0');
      defaultPunchType = typeof arg7 === 'string' ? arg7 : 'full';
      excludeOffDays = typeof arg8 === 'boolean' ? arg8 : true;
      stateObj = (arg9 && typeof arg9 === 'object') ? arg9 : {};
    }

    let curr = new Date(startStr);
    let end = new Date(endStr);
    if (isNaN(curr.getTime()) || isNaN(end.getTime())) return results;
    if (curr > end) {
      const temp = curr;
      curr = end;
      end = temp;
    }
    let count = 0;
    while (curr <= end && count < 60) {
      const dStr = curr.toISOString().slice(0, 10);
      const dayObj = buildDayPunchObject(dStr, empId, defaultTimeIn, defaultTimeOut, defaultBreak, defaultPunchType, stateObj);
      if (!(excludeOffDays && dayObj.isOffDay)) {
        results.push(dayObj);
      }
      curr.setDate(curr.getDate() + 1);
      count++;
    }
  } catch (err) {
    console.error('generateBatchDaysList err:', err);
  }
  return results;
}

export default function BranchManagerView({
  state,
  setState,
  saveState,
  computeEmpSummary,
  currentBranch,
  activeTab = 'dashboard',
  setActiveTab,
  showToast,
  onExportExcel,
  startShift,
  pauseShift,
  resumeShift,
  stopShift,
  monthPicker: propMonthPicker,
  setMonthPicker: propSetMonthPicker,
  filterMode: propFilterMode,
  setFilterMode: propSetFilterMode,
  customFrom: propCustomFrom,
  setCustomFrom: propSetCustomFrom,
  customTo: propCustomTo,
  setCustomTo: propSetCustomTo,
  filterFn: propFilterFn,
  getEmpPermission
}) {
  const effectiveComputeEmpSummary = computeEmpSummary || state?.computeEmpSummary;

  const [selectedPunchEmpId, setSelectedPunchEmpId] = useState('');
  const [showPrintModal, setShowPrintModal] = useState(false);

  const [isMobileScreen, setIsMobileScreen] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.innerWidth <= 768;
    }
    return false;
  });

  useEffect(() => {
    const handleResize = () => {
      setIsMobileScreen(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Roster & Request Modal Preview states
  const [previewRosterEmp, setPreviewRosterEmp] = useState(null);
  const [previewModalReq, setPreviewModalReq] = useState(null);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [branchReqEmpFilter, setBranchReqEmpFilter] = useState('all');
  const [branchReqDateFilter, setBranchReqDateFilter] = useState('');
  const [branchReqStatusFilter, setBranchReqStatusFilter] = useState('all'); // 'all' | 'pending' | 'approved' | 'rejected'
  const [branchReqTypeFilter, setBranchReqTypeFilter] = useState(() => {
    try {
      return window.__lastRequestsFilterType || 'all';
    } catch {
      return 'all';
    }
  });

  useEffect(() => {
    const handleSetFilter = (e) => {
      if (e?.detail?.filterType) {
        setBranchReqTypeFilter(e.detail.filterType);
      }
    };
    window.addEventListener('requests:set-filter-type', handleSetFilter);
    return () => window.removeEventListener('requests:set-filter-type', handleSetFilter);
  }, []);

  // 1. Manual Punch / Punch Correction Request State (Supports Single-Day and Multi-Day Batch)
  const [showManualPunchModal, setShowManualPunchModal] = useState(false);
  const [manualPunchData, setManualPunchData] = useState({
    mode: 'single', // 'single' | 'multiple'
    selectionType: 'range', // 'range' | 'custom'
    employeeId: '',
    date: getRealTodayStr(),
    startDate: getRealTodayStr(),
    endDate: getRealTodayStr(),
    customDateInput: getRealTodayStr(),
    excludeOffDays: true,
    selectedDays: [], // array of day objects
    punchType: 'full', // 'full' | 'in' | 'out' | 'correction'
    timeIn: '09:00',
    timeOut: '17:00',
    breakHours: '0',
    reason: '',
    shiftId: null
  });

  // Punches Tab View Mode & Employee Preview Modal
  const [punchesViewMode, setPunchesViewMode] = useState('employees'); // 'employees' | 'all_punches'
  const [previewPunchesEmp, setPreviewPunchesEmp] = useState(null);
  const [selectedShiftDates, setSelectedShiftDates] = useState([]);
  const [punchesSearchQuery, setPunchesSearchQuery] = useState('');
  const [selectedDayDetails, setSelectedDayDetails] = useState(null);

  // 2. Unified Bonus / Penalty Popup Modal State
  const [showBonusModal, setShowBonusModal] = useState(false);
  const [bonusData, setBonusData] = useState({
    employeeId: '',
    kind: 'bonus', // 'bonus' | 'penalty'
    unitType: 'fixed', // 'fixed' | 'days' | 'hours'
    unitValue: '',
    date: getRealTodayStr(),
    reason: ''
  });
  const openBranchAdjustmentModal = (defaultKind = 'bonus', defaultEmpId = '') => {
    setBonusData({
      employeeId: defaultEmpId || '',
      kind: normalizeAdjustmentKind(defaultKind),
      unitType: 'fixed',
      unitValue: '',
      date: getRealTodayStr(),
      reason: ''
    });
    setShowBonusModal(true);
  };

  // 3. Leave Request by Manager State
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [leaveData, setLeaveData] = useState({
    employeeId: '',
    leaveType: 'annual', // 'annual' | 'sick' | 'unpaid' | 'casual' | 'marriage' | 'maternity' | 'bereavement'
    startDate: getRealTodayStr(),
    endDate: getRealTodayStr(),
    reason: ''
  });
  const [leaveEmpFilter, setLeaveEmpFilter] = useState('all');
  const [leaveStatusFilter, setLeaveStatusFilter] = useState('all');

  // Propose Employee Adjustment Form state
  const [adjEmpId, setAdjEmpId] = useState('');
  const [adjType, setAdjType] = useState('bonus'); // 'bonus' | 'penalty'
  const [adjUnitType, setAdjUnitType] = useState('fixed'); // 'fixed' | 'days' | 'hours'
  const [adjAmount, setAdjAmount] = useState('');
  const [adjDate, setAdjDate] = useState(getRealTodayStr());
  const [adjReason, setAdjReason] = useState('');
  const [adjViewFilter, setAdjViewFilter] = useState('all'); // 'all' | 'requests' | 'applied'
  const [adjEmpFilter, setAdjEmpFilter] = useState('all');

  // Roster Edit Request to Admin state
  const [showRosterEditModal, setShowRosterEditModal] = useState(false);
  const [rosterEditEmpId, setRosterEditEmpId] = useState('');
  const [rosterEditDetails, setRosterEditDetails] = useState('');
  const [rosterEditTargetEmp, setRosterEditTargetEmp] = useState(null);

  // 4. Branch Manager Evaluation Modal State (Requirement 28)
  const [showEvalModal, setShowEvalModal] = useState(false);
  const [bmEvalEmpId, setBmEvalEmpId] = useState('');
  const [bmEvalMonth, setBmEvalMonth] = useState('');
  const [bmEvalNotes, setBmEvalNotes] = useState('');
  const [bmEvalItems, setBmEvalItems] = useState([]);

  // 5. Branch Sales Entry by Manager State
  const [showBranchSalesModal, setShowBranchSalesModal] = useState(false);

  // 6. Branch Recruitment Need Request State
  const [showRecruitmentModal, setShowRecruitmentModal] = useState(false);

  // 7. Branch Emergency Coverage Request State (تغطية طوارئ وبدلاء الفروع)
  const [showEmergencyCoverModal, setShowEmergencyCoverModal] = useState(false);

  // ── State for "طلبات الفرع المرسلة للإدارة" Tab ──
  const [sentCategoryFilter, setSentCategoryFilter] = useState('all');
  const [sentStatusFilter, setSentStatusFilter] = useState('all');
  const [sentEmpFilter, setSentEmpFilter] = useState('all');
  const [sentDateFilter, setSentDateFilter] = useState('');
  const [sentSearchQuery, setSentSearchQuery] = useState('');

  // Branch Manager Date Range & Month Filter State (Persistent & Synchronized with App header)
  const activeCycleMonth = useMemo(() => {
    return getActivePayrollMonth(state?.orgSettings, getRealDate());
  }, [state?.orgSettings]);

  const [internalFilterMode, setInternalFilterMode] = useState(() => {
    try { return localStorage.getItem('bm_filter_mode') || 'month'; } catch { return 'month'; }
  });
  const [internalSelectedMonth, setInternalSelectedMonth] = useState(() => {
    try { return localStorage.getItem('bm_selected_month') || activeCycleMonth || getRealTodayStr().slice(0, 7); } catch { return activeCycleMonth || getRealTodayStr().slice(0, 7); }
  });
  const [internalCustomFromDate, setInternalCustomFromDate] = useState(() => {
    try { return localStorage.getItem('bm_custom_from') || ''; } catch { return ''; }
  });
  const [internalCustomToDate, setInternalCustomToDate] = useState(() => {
    try { return localStorage.getItem('bm_custom_to') || ''; } catch { return ''; }
  });

  const filterMode = propFilterMode || internalFilterMode;
  const setFilterMode = propSetFilterMode || setInternalFilterMode;
  const selectedMonth = propMonthPicker || internalSelectedMonth;
  const setSelectedMonth = propSetMonthPicker || setInternalSelectedMonth;
  const customFromDate = propCustomFrom !== undefined ? propCustomFrom : internalCustomFromDate;
  const setCustomFromDate = propSetCustomFrom || setInternalCustomFromDate;
  const customToDate = propCustomTo !== undefined ? propCustomTo : internalCustomToDate;
  const setCustomToDate = propSetCustomTo || setInternalCustomToDate;

  useEffect(() => {
    try {
      safeStorage.setItem('bm_filter_mode', filterMode);
      safeStorage.setItem('bm_selected_month', selectedMonth);
      safeStorage.setItem('bm_custom_from', customFromDate);
      safeStorage.setItem('bm_custom_to', customToDate);
    } catch { }
  }, [filterMode, selectedMonth, customFromDate, customToDate]);

  const cycleRange = useMemo(() => {
    return getCycleDateRange(selectedMonth, state?.orgSettings);
  }, [selectedMonth, state?.orgSettings]);

  const matchesDateRange = (dateStr) => {
    return createDatePredicate({
      filterMode,
      selectedMonth,
      customFrom: customFromDate,
      customTo: customToDate,
      orgSettings: state?.orgSettings
    })(dateStr);
  };

  const renderDateFilterBar = () => (
    <div style={{
      display: 'flex',
      gap: isMobileScreen ? '8px' : '12px',
      alignItems: 'center',
      flexWrap: 'wrap',
      background: 'var(--surface)',
      padding: isMobileScreen ? '10px 12px' : '12px 16px',
      borderRadius: '12px',
      border: '1px solid var(--border)',
      marginBottom: '16px'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', width: isMobileScreen ? '100%' : 'auto' }}>
        <label style={{ fontSize: '12.5px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>الفترة:</label>
        <select value={filterMode} onChange={(e) => setFilterMode(e.target.value)} style={{ flex: isMobileScreen ? 1 : 'none', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px', fontWeight: 'bold' }}>
          <option value="month">📅 دورة الشهر المالية</option>
          <option value="custom">📆 فترة مخصصة (من - إلى)</option>
        </select>
      </div>

      {filterMode === 'month' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', width: isMobileScreen ? '100%' : 'auto' }}>
          <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>الشهر:</label>
          <input type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} style={{ padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px', fontWeight: 'bold' }} />
          <span style={{
            fontSize: '11.5px',
            background: 'var(--surface-muted)',
            padding: '3px 8px',
            borderRadius: '6px',
            border: '1px solid var(--border)',
            color: 'var(--primary)',
            fontWeight: 'bold'
          }}>
            من {cycleRange.startDate} إلى {cycleRange.endDate} ({cycleRange.daysCount} يوم)
          </span>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', width: isMobileScreen ? '100%' : 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <label style={{ fontSize: '12px', fontWeight: 'bold' }}>من:</label>
            <input type="date" value={customFromDate} onChange={(e) => setCustomFromDate(e.target.value)} style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <label style={{ fontSize: '12px', fontWeight: 'bold' }}>إلى:</label>
            <input type="date" value={customToDate} onChange={(e) => setCustomToDate(e.target.value)} style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }} />
          </div>
        </div>
      )}
    </div>
  );

  // Branch Manager New Evaluation Form State
  const [evalEmpId, setEvalEmpId] = useState('');
  const [evalMonth, setEvalMonth] = useState(new Date().toISOString().slice(0, 7));
  const [evalNotes, setEvalNotes] = useState('');
  const [evalItems, setEvalItems] = useState([
    { id: '1', title: 'الالتزام بمواعيد الحضور والانصراف', score: 10, maxScore: 10 },
    { id: '2', title: 'جودة وتنسيق تنفيذ المهام', score: 9, maxScore: 10 },
    { id: '3', title: 'التعاون مع فريق العمل والعملاء', score: 9, maxScore: 10 },
    { id: '4', title: 'المظهر العام والالتزام بالتعليمات', score: 10, maxScore: 10 }
  ]);

  // Branch Manager Evaluation Edit State
  const [mgrEditingEval, setMgrEditingEval] = useState(null);
  const [mgrEditNotes, setMgrEditNotes] = useState('');
  const [mgrEditItems, setMgrEditItems] = useState([]);

  // 0. Live Branch: Synchronize with state.branches to guarantee freshest data (managerId, managerCode, etc.)
  const liveBranch = useMemo(() => {
    if (!currentBranch) return null;
    const cIdStr = String(currentBranch?.id || '');
    const cCodeStr = String(currentBranch?.branchCode || currentBranch?.code || '');
    const cNameStr = String(currentBranch?.name || '').trim().toLowerCase();

    const found = (state.branches || []).find((b) =>
      b && (
        (b.id && String(b.id) === cIdStr) ||
        (b.branchCode && String(b.branchCode) === cCodeStr) ||
        (b.code && String(b.code) === cCodeStr) ||
        (b.name && String(b.name).trim().toLowerCase() === cNameStr)
      )
    );
    return { ...currentBranch, ...(found || {}) };
  }, [currentBranch, state.branches]);

  // Identify Branch Manager Employee Profile
  const managerEmp = useMemo(() => {
    const branchToUse = liveBranch || currentBranch;
    const cIdStr = String(branchToUse?.id || '');

    // 1. Explicit managerId on branch
    const mgrId = branchToUse?.managerId || branchToUse?.manager_id || branchToUse?.managerEmpId;
    if (mgrId) {
      const mgrIdStr = String(mgrId).trim();
      const found = (state.employees || []).find((e) => e && (String(e.id) === mgrIdStr || String(e.code) === mgrIdStr));
      if (found) return found;
    }

    // 2. Explicit managerCode on branch
    const mgrCode = branchToUse?.managerCode || branchToUse?.manager_code;
    if (mgrCode) {
      const mgrCodeStr = String(mgrCode).trim();
      const found = (state.employees || []).find((e) => e && (String(e.code) === mgrCodeStr || String(e.id) === mgrCodeStr));
      if (found) return found;
    }

    // 3. Manager object or name on branch
    if (branchToUse?.manager && typeof branchToUse.manager === 'object') {
      const mObj = branchToUse.manager;
      const found = (state.employees || []).find((e) =>
        e && (
          (mObj?.id && String(e.id) === String(mObj.id)) ||
          (mObj?.code && String(e.code) === String(mObj.code))
        )
      );
      if (found) return found;
    }
    if (branchToUse?.managerName) {
      const mName = String(branchToUse.managerName).trim().toLowerCase();
      const found = (state.employees || []).find((e) => e && String(e.name || '').trim().toLowerCase() === mName);
      if (found) return found;
    }

    // 4. Current logged in user
    if (state.currentUserId) {
      const curUserStr = String(state.currentUserId).trim();
      const found = (state.employees || []).find((e) => e && (String(e.id) === curUserStr || String(e.code) === curUserStr));
      if (found) return found;
    }

    // 5. Branch username matching employee
    const bUser = String(branchToUse?.username || '').trim().toLowerCase();
    if (bUser) {
      const found = (state.employees || []).find((e) =>
        e && (
          (e.username && String(e.username).trim().toLowerCase() === bUser) ||
          (e.code && String(e.code).trim().toLowerCase() === bUser) ||
          (e.phone && String(e.phone).trim() === bUser)
        )
      );
      if (found) return found;
    }

    // 6. Employee with explicit manager title or role in this branch
    const mgrTitleEmp = (state.employees || []).find((e) => {
      if (!e) return false;
      const inBranch = String(e.branchId || '') === cIdStr ||
        (Array.isArray(e.branchesDetails) && e.branchesDetails.some((bd) => bd && String(bd.branchId) === cIdStr));
      if (!inBranch) return false;
      if (e.isBranchManager || e.isManager || e.role === 'branch_manager' || e.role === 'manager' || e.role === 'branch') return true;
      if (e.jobTitle) {
        const t = String(e.jobTitle).trim().toLowerCase();
        return t.includes('مدير') || t.includes('manager');
      }
      return false;
    });
    if (mgrTitleEmp) return mgrTitleEmp;

    return {
      id: `mgr_${branchToUse?.id || 'default'}`,
      name: branchToUse?.name ? `مدير فرع ${branchToUse.name}` : 'مدير الفرع',
      code: 'MGR',
      jobTitle: 'مدير فرع',
      branchId: branchToUse?.id,
      salary: 650,
      annualLeaveBalance: 21,
      workHoursPerDay: 8,
      workDaysPerMonth: 26
    };
  }, [state.employees, liveBranch, currentBranch, state.currentUserId]);

  // Comprehensive helper to identify if an employee is the Branch Manager (to strictly exclude from staff lists)
  const isBranchManagerEmp = (emp) => {
    if (!emp) return false;
    const branchToUse = liveBranch || currentBranch;
    const empIdStr = String(emp.id || '').trim();
    const empCodeStr = String(emp.code || '').trim();
    const empUserStr = String(emp.username || '').trim().toLowerCase();
    const empNameStr = String(emp.name || '').trim().toLowerCase();

    // 1. Explicit managerId / managerCode on branch
    const mgrIds = [
      branchToUse?.managerId,
      branchToUse?.manager_id,
      branchToUse?.managerEmpId,
      currentBranch?.managerId,
      currentBranch?.manager_id,
      currentBranch?.managerEmpId
    ].filter(Boolean).map(v => String(v).trim());

    if (mgrIds.some(id => empIdStr === id || empCodeStr === id)) {
      return true;
    }

    const mgrCodes = [
      branchToUse?.managerCode,
      branchToUse?.manager_code,
      currentBranch?.managerCode,
      currentBranch?.manager_code
    ].filter(Boolean).map(v => String(v).trim());

    if (mgrCodes.some(code => empCodeStr === code || empIdStr === code)) {
      return true;
    }

    // 2. Manager object or name on branch
    if (branchToUse?.manager && typeof branchToUse.manager === 'object') {
      const m = branchToUse.manager;
      if (m.id && String(m.id).trim() === empIdStr) return true;
      if (m.code && String(m.code).trim() === empCodeStr) return true;
    }
    const mgrName = String(branchToUse?.managerName || currentBranch?.managerName || '').trim().toLowerCase();
    if (mgrName && empNameStr === mgrName) {
      return true;
    }

    // 3. Branch login username matches employee
    const bUser = String(branchToUse?.username || currentBranch?.username || '').trim().toLowerCase();
    if (bUser && (empUserStr === bUser || empCodeStr.toLowerCase() === bUser)) {
      return true;
    }

    // 4. Current logged in user ID / Code
    if (state.currentUserId) {
      const curUserStr = String(state.currentUserId).trim();
      if (empIdStr === curUserStr || empCodeStr === curUserStr) return true;
    }

    // 5. Matches resolved managerEmp profile
    if (managerEmp && managerEmp.id && !String(managerEmp.id).startsWith('mgr_')) {
      if (empIdStr === String(managerEmp.id).trim() || (managerEmp.code && empCodeStr === String(managerEmp.code).trim())) {
        return true;
      }
    }

    // 6. Explicit manager flags and roles
    if (emp.isBranchManager === true || emp.isManager === true || emp.is_manager === true) return true;
    if (emp.role === 'branch_manager' || emp.role === 'manager' || emp.role === 'branch') return true;

    // 7. Manager Job Titles (مدير فرع، مدير صيدلية، مدير، صيدلي مدير، Branch Manager, etc.)
    if (emp.jobTitle) {
      const t = String(emp.jobTitle).trim().toLowerCase();
      if (t.includes('مدير') || t.includes('manager')) {
        return true;
      }
    }

    return false;
  };

  // Branch Employees (matching primary branch OR listed in branchesDetails, AND active, STRICTLY EXCLUDING Branch Manager)
  const branchEmployees = useMemo(() => {
    const branchToUse = liveBranch || currentBranch;
    const list = (state.employees || []).filter(isEmployeeActive);
    if (!branchToUse) return [];

    const branchIds = getBranchIdentifiers(branchToUse, state.branches || []);
    // If no valid branch identifiers found, return empty array to prevent data leak
    if (branchIds.ids.size === 0 && branchIds.codes.size === 0 && branchIds.names.size === 0) {
      return [];
    }

    return list.filter((e) => {
      // Exclude Branch Manager
      if (isBranchManagerEmp(e)) return false;

      // Strictly check that employee belongs to this branch (ID, Code, Name, or branchesDetails)
      const belongs = isEmployeeInBranch(e, branchIds);
      if (belongs) return true;

      // Include employee if currently actively seconded to this branch
      const curToday = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
      const sec = (state.secondments || []).find(
        (s) => s && s.status === 'ACTIVE' &&
          (String(s.employeeId) === String(e.id) || (e.code && String(s.employeeCode) === String(e.code))) &&
          branchIds.ids.has(String(s.targetBranchId)) &&
          (!s.startDate || String(s.startDate).slice(0, 10) <= curToday) &&
          (!s.endDate || String(s.endDate).slice(0, 10) >= curToday)
      );
      return Boolean(sec);
    }).map((e) => {
      const curToday = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
      const sec = (state.secondments || []).find(
        (s) => s && s.status === 'ACTIVE' &&
          (String(s.employeeId) === String(e.id) || (e.code && String(s.employeeCode) === String(e.code))) &&
          branchIds.ids.has(String(s.targetBranchId)) &&
          (!s.startDate || String(s.startDate).slice(0, 10) <= curToday) &&
          (!s.endDate || String(s.endDate).slice(0, 10) >= curToday)
      );
      if (sec) {
        return { ...e, isSeconded: true, secondmentInfo: sec };
      }
      return e;
    });
  }, [state.employees, state.branches, state.secondments, liveBranch, currentBranch, state.currentUserId, managerEmp]);

  const deletedIdsSet = useMemo(() => {
    return new Set((state._deletedIds || []).map(String));
  }, [state._deletedIds]);

  // Branch Requests (Filtered by Higher Management Double Approval Rules & Sorted newest first)
  const branchRequests = useMemo(() => {
    const cIdStr = currentBranch?.id ? String(currentBranch.id) : null;
    const branchEmpIdSet = new Set(
      branchEmployees.flatMap((e) => [String(e.id), String(e.code || '')]).filter(Boolean)
    );

    const rawList = [...(state.requests || [])];
    const existingIds = new Set(rawList.map((r) => String(r.id)));

    (state.leaveRequests || []).forEach((lr) => {
      if (lr && !existingIds.has(String(lr.id))) {
        rawList.push({ ...lr, type: lr.type || 'leave' });
        existingIds.add(String(lr.id));
      }
    });

    (state.shiftSwaps || []).forEach((sw) => {
      if (sw && !existingIds.has(String(sw.id))) {
        rawList.push({ ...sw, type: 'swap' });
        existingIds.add(String(sw.id));
      }
    });

    (state.resignationRequests || []).forEach((res) => {
      if (res && !existingIds.has(String(res.id))) {
        rawList.push({ ...res, type: 'resignation' });
        existingIds.add(String(res.id));
      }
    });

    const list = rawList.filter((r) => {
      if (!r || !r.id) return false;
      const idStr = String(r.id);
      const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
      if (deletedIdsSet.has(idStr) || (rawId && (deletedIdsSet.has(rawId) || deletedIdsSet.has(`req_${rawId}`)))) {
        return false;
      }

      // 1. Must adhere strictly to Higher Management Double Approval Rules (Loans, advances, admin-only are excluded)
      if (!shouldShowRequestToBranch(r, state)) return false;

      // Strictly exclude requests created by or belonging to the branch manager or management employees (those go to Higher Management)
      const empObj = (state.employees || []).find((e) => String(e.id) === String(r.employeeId) || (r.employeeCode && String(e.code) === String(r.employeeCode)));
      if (isBranchManagerEmp(empObj)) return false;
      if (managerEmp?.id && String(r.employeeId) === String(managerEmp.id)) return false;
      if (empObj && shouldRouteDirectToAdmin(empObj, r.branchId || currentBranch?.id, state, r)) return false;
      if (r.submittedByBranchManager || r.creatorRole === 'branch' || r.createdRole === 'branch' || r.createdRole === 'branch_manager') return false;

      if (!cIdStr) return true;

      // Exclude requests explicitly cancelled for this branch
      if (r.cancelledBranchIds && Array.isArray(r.cancelledBranchIds) && r.cancelledBranchIds.map(String).includes(cIdStr)) {
        return false;
      }

      // If request has a designated branch and it is not 'all', it must strictly match this branch
      if (r.branchId && r.branchId !== 'all') {
        return String(r.branchId) === cIdStr;
      }
      if (r.targetBranchId && r.targetBranchId !== 'all') {
        return String(r.targetBranchId) === cIdStr;
      }

      // 2. Direct branch match on request
      if (r.branchId && String(r.branchId) === cIdStr) return true;
      // 3. Request employee belongs to this branch
      if (r.employeeId && branchEmpIdSet.has(String(r.employeeId))) return true;
      if (r.employeeCode && branchEmpIdSet.has(String(r.employeeCode))) return true;

      if (empObj) {
        if (empObj.branchId && String(empObj.branchId) === cIdStr) return true;
        if (empObj.branchesDetails && empObj.branchesDetails.some((bd) => String(bd.branchId) === cIdStr)) return true;
      }
      return false;
    });

    return list.sort((a, b) => getRequestSortTime(b) - getRequestSortTime(a));
  }, [state.requests, state.leaveRequests, state.shiftSwaps, state.resignationRequests, state.employees, state.approvalRules, branchEmployees, currentBranch, deletedIdsSet]);

  // Request Statistics for Branch Manager quick filter tabs
  const branchReqStats = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    (branchRequests || []).forEach((r) => {
      const isApproved = Boolean(
        r.branchApproved ||
        r.branchDecision === 'approved' ||
        r.status === 'approved' ||
        r.status === 'paid' ||
        r.status === 'completed' ||
        r.adminApproved
      );
      const isRejected = Boolean(
        r.branchDecision === 'rejected' ||
        r.branchRejected ||
        r.status === 'rejected' ||
        r.status === 'cancelled' ||
        r.isCancelled ||
        r.adminDecision === 'rejected'
      );
      if (isApproved) {
        approved++;
      } else if (isRejected) {
        rejected++;
      } else {
        pending++;
      }
    });
    return {
      total: (branchRequests || []).length,
      pending,
      approved,
      rejected
    };
  }, [branchRequests]);

  // Request Type Statistics for Branch Manager request filter pills
  const branchReqTypeStats = useMemo(() => {
    const counts = { all: (branchRequests || []).length, leave: 0, schedule_deviation: 0, manual_punch: 0, overtime: 0, permission: 0, swap: 0, shift_adjustment: 0, roster_edit: 0, comp_off: 0, forgotten_break: 0 };
    (branchRequests || []).forEach((r) => {
      if (r.type === 'leave' || r.type === 'leave_request' || r.type === 'long_leave' || r.type === 'annual_leave' || r.type === 'sick_leave' || Boolean(r.leaveType)) counts.leave++;
      else if (r.type === 'schedule_deviation' || r.type === 'deviation' || (typeof r.details === 'string' && r.details.includes('عدم الالتزام بالجدول'))) counts.schedule_deviation++;
      else if (r.submittedByBranchManager || r.subType === 'punch_correction' || r.subType === 'manual_punch_request' || String(r.id || '').startsWith('req_punch_') || r.type === 'manual_punch' || r.type === 'branch_punch_edit') counts.manual_punch++;
      else if (r.type === 'overtime' || r.type === 'extra_hours' || (parseFloat(r.overtimeHours) > 0)) counts.overtime++;
      else if (r.type === 'permission' || r.type === 'late_permission' || r.type === 'early_leave') counts.permission++;
      else if (r.type === 'swap' || r.type === 'shift_swap') counts.swap++;
      else if (r.type === 'shift_adjustment') counts.shift_adjustment++;
      else if (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') counts.roster_edit++;
      else if (r.type === 'comp_off_grant' || r.type === 'leave_comp_off' || r.leaveType === 'comp_off') counts.comp_off++;
      else if (r.type === 'forgotten_break' || r.requestType === 'forgotten_break') counts.forgotten_break++;
    });
    return counts;
  }, [branchRequests]);

  const filteredBranchRequests = useMemo(() => {
    const list = branchRequests.filter((r) => {
      if (branchReqEmpFilter !== 'all' && String(r.employeeId) !== String(branchReqEmpFilter)) return false;
      if (branchReqDateFilter) {
        const rDate = (r.createdAt ? r.createdAt.slice(0, 10) : (r.startDate || r.date || ''));
        if (!rDate.startsWith(branchReqDateFilter)) return false;
      }
      if (branchReqTypeFilter && branchReqTypeFilter !== 'all') {
        if (branchReqTypeFilter === 'leave') {
          const cType = String(r.type || '').trim().toLowerCase();
          const cLeaveType = String(r.leaveType || '').trim().toLowerCase();
          const isLeave = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(cType) || Boolean(cLeaveType) || Boolean(r.leaveType) || String(r.id || '').startsWith('req_leave_');
          if (!isLeave) return false;
        } else if (branchReqTypeFilter === 'schedule_deviation') {
          const isDev = r.type === 'schedule_deviation' || r.type === 'deviation' || (typeof r.details === 'string' && r.details.includes('عدم الالتزام بالجدول'));
          if (!isDev) return false;
        } else if (branchReqTypeFilter === 'manual_punch') {
          const isPunch = r.submittedByBranchManager || r.subType === 'punch_correction' || r.subType === 'manual_punch_request' || String(r.id || '').startsWith('req_punch_') || r.type === 'manual_punch' || r.type === 'branch_punch_edit';
          if (!isPunch) return false;
        } else if (branchReqTypeFilter === 'overtime') {
          const isOt = r.type === 'overtime' || r.type === 'extra_hours' || (parseFloat(r.overtimeHours) > 0);
          if (!isOt) return false;
        } else if (branchReqTypeFilter === 'permission') {
          const isPerm = r.type === 'permission' || r.type === 'late_permission' || r.type === 'early_leave';
          if (!isPerm) return false;
        } else if (branchReqTypeFilter === 'swap') {
          const isSwap = r.type === 'swap' || r.type === 'shift_swap';
          if (!isSwap) return false;
        } else if (branchReqTypeFilter === 'shift_adjustment') {
          const isShiftAdj = r.type === 'shift_adjustment';
          if (!isShiftAdj) return false;
        } else if (branchReqTypeFilter === 'roster_edit') {
          const isRoster = r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request';
          if (!isRoster) return false;
        } else if (branchReqTypeFilter === 'comp_off' || branchReqTypeFilter === 'comp_offs') {
          const isCompOff = r.type === 'comp_off_grant' || r.type === 'leave_comp_off' || r.leaveType === 'comp_off';
          if (!isCompOff) return false;
        }
      }
      const isApproved = Boolean(
        r.branchApproved ||
        r.branchDecision === 'approved' ||
        r.status === 'approved' ||
        r.status === 'paid' ||
        r.status === 'completed' ||
        r.adminApproved
      );
      const isRejected = Boolean(
        r.branchDecision === 'rejected' ||
        r.branchRejected ||
        r.status === 'rejected' ||
        r.status === 'cancelled' ||
        r.isCancelled ||
        r.adminDecision === 'rejected'
      );
      if (branchReqStatusFilter === 'approved' && !isApproved) return false;
      if (branchReqStatusFilter === 'rejected' && !isRejected) return false;
      if (branchReqStatusFilter === 'pending' && (isApproved || isRejected)) return false;
      return true;
    });

    return list.sort((a, b) => getRequestSortTime(b) - getRequestSortTime(a));
  }, [branchRequests, branchReqEmpFilter, branchReqDateFilter, branchReqStatusFilter, branchReqTypeFilter]);

  // ── All Requests Sent from this Branch Manager to Higher Management (Punches, Leaves, Permissions, Penalties, Bonuses, Evaluations, Roster Edits, Resignations) ──
  const branchSentRequests = useMemo(() => {
    const cIdStr = currentBranch?.id ? String(currentBranch.id) : null;
    const branchEmpIdSet = new Set(
      branchEmployees.flatMap((e) => [String(e.id), String(e.code || '')]).filter(Boolean)
    );

    const rawList = [];
    const seenIds = new Set();

    // 1. From state.requests (Only requests sent by the branch manager to Higher Management)
    (state.requests || []).forEach((r) => {
      if (!r || !r.id || seenIds.has(String(r.id))) return;
      const idStr = String(r.id);
      const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
      if (deletedIdsSet.has(idStr) || (rawId && (deletedIdsSet.has(rawId) || deletedIdsSet.has(`req_${rawId}`)))) return;

      // Strictly exclude system automated lateness incidents & employee penalty objections
      if (
        r.subType === 'lateness' ||
        r.type === 'late_penalty' ||
        r.type === 'penalty_objection' ||
        r.type === 'objection' ||
        idStr.startsWith('req_late_inc_') ||
        idStr.startsWith('late_inc_') ||
        idStr.startsWith('obj_')
      ) {
        return;
      }

      const isMatchBranch = (r.branchId && String(r.branchId) === cIdStr) ||
        (r.employeeId && branchEmpIdSet.has(String(r.employeeId))) ||
        (r.employeeCode && branchEmpIdSet.has(String(r.employeeCode))) ||
        branchEmployees.some(e => String(e.id) === String(r.employeeId));

      if (!isMatchBranch) return;

      // Check if sent by branch manager:
      const isSentByBranch = Boolean(
        r.submittedByBranchManager ||
        r.createdBy === 'branch' ||
        r.creatorRole === 'branch' ||
        r.requestedBy === 'branch' ||
        r.senderRole === 'branch' ||
        r.subType === 'manual_punch_request' ||
        r.type === 'punch_correction' ||
        r.type === 'roster_edit_request' ||
        r.type === 'roster_edit' ||
        r.type === 'eval_edit_request' ||
        r.type === 'bonus' ||
        r.type === 'recruitment_need' ||
        r.type === 'staff_recruitment_request' ||
        (r.type === 'penalty' && r.subType !== 'lateness' && !idStr.startsWith('req_late_inc_')) ||
        (r.branchApproved && r.targetApproval !== 'branch_only')
      );

      if (isSentByBranch) {
        rawList.push(r);
        seenIds.add(String(r.id));
      }
    });

    // 2. From state.leaveRequests (Leaves submitted/forwarded by branch manager)
    (state.leaveRequests || []).forEach((lr) => {
      if (!lr || !lr.id || seenIds.has(String(lr.id))) return;
      const isMatchBranch = (lr.branchId && String(lr.branchId) === cIdStr) ||
        (lr.employeeId && branchEmpIdSet.has(String(lr.employeeId))) ||
        branchEmployees.some(e => String(e.id) === String(lr.employeeId));
      if (!isMatchBranch) return;

      const isSentByBranch = Boolean(
        lr.submittedByBranchManager ||
        lr.createdBy === 'branch' ||
        lr.creatorRole === 'branch' ||
        lr.requestedBy === 'branch' ||
        (lr.branchApproved && lr.targetApproval !== 'branch_only')
      );

      if (isSentByBranch) {
        rawList.push({ ...lr, type: lr.type || 'leave' });
        seenIds.add(String(lr.id));
      }
    });

    // 3. From state.evaluations (Evaluations submitted by branch manager)
    (state.evaluations || []).forEach((ev) => {
      if (!ev || !ev.id || seenIds.has(String(ev.id))) return;
      const isMatchBranch = (ev.branchId && String(ev.branchId) === cIdStr) ||
        (ev.employeeId && branchEmpIdSet.has(String(ev.employeeId))) ||
        branchEmployees.some(e => String(e.id) === String(ev.employeeId));
      if (!isMatchBranch) return;

      const isSentByBranch = Boolean(
        ev.evaluatorRole === 'مدير الفرع' ||
        ev.managerId === managerEmp?.id ||
        ev.createdBy === 'branch' ||
        ev.branchId
      );

      if (isSentByBranch) {
        rawList.push({
          ...ev,
          type: ev.type || 'evaluation',
          typeLabel: 'تقييم أداء موظف',
          status: ev.status || (ev.adminApproved ? 'approved' : 'pending_admin'),
          details: ev.notes || (ev.items ? `تقييم بمجموع ${ev.totalScore || 0}/${ev.maxTotalScore || 100}` : 'تقييم أداء شهري')
        });
        seenIds.add(String(ev.id));
      }
    });

    return rawList.sort((a, b) => getRequestSortTime(b) - getRequestSortTime(a));
  }, [state.requests, state.leaveRequests, state.evaluations, branchEmployees, currentBranch, managerEmp, deletedIdsSet]);

  const getSentReqMeta = (r) => {
    if (!r) return { cat: 'other', label: 'طلب إداري', icon: '📋', bg: '#f8fafc', border: '#e2e8f0', text: '#334155' };
    const type = String(r.type || '').toLowerCase();
    const title = String(r.title || r.typeLabel || '').toLowerCase();

    if (r.isMultiDay || (Array.isArray(r.dates) && r.dates.length > 1) || (Array.isArray(r.batchDays) && r.batchDays.length > 1)) {
      const daysCount = r.daysCount || r.dates?.length || r.batchDays?.length || 0;
      return { cat: 'punch', label: `🗓️ تعديل بصمات لعدة أيام (${daysCount} أيام)`, icon: '🗓️', bg: '#f0fdfa', border: '#99f6e4', text: '#0f766e' };
    }
    if (type.includes('punch') || title.includes('بصم') || r.punchType) {
      return { cat: 'punch', label: '🖐️ طلب بصمة يدوي', icon: '🖐️', bg: '#fdf2f8', border: '#fbcfe8', text: '#9d174d' };
    }
    if (type.includes('perm') || title.includes('إذن') || title.includes('اذن') || title.includes('استئذان')) {
      return { cat: 'permission', label: '⏰ طلب إذن موظف', icon: '⏰', bg: '#fffbeb', border: '#fde68a', text: '#b45309' };
    }
    const cleanTypeForLabel = String(r.type || '').trim().toLowerCase();
    const cleanLeaveTypeForLabel = String(r.leaveType || '').trim().toLowerCase();
    const isLeaveCategory = cleanTypeForLabel.includes('leave') || ['annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'weekly_rest'].includes(cleanTypeForLabel) || title.includes('إجاز') || title.includes('اجاز') || Boolean(cleanLeaveTypeForLabel) || Boolean(r.leaveType) || String(r.id || '').startsWith('req_leave_');
    if (isLeaveCategory) {
      return { cat: 'leave', label: '🏖️ طلب إجازة موظف', icon: '🏖️', bg: '#f0fdf4', border: '#bbf7d0', text: '#15803d' };
    }
    if (type === 'bonus' || title.includes('مكافأ') || title.includes('مكافأة') || title.includes('حافز')) {
      return { cat: 'adjustment', label: '🎁 طلب مكافأة / حافز', icon: '🎁', bg: '#ecfdf5', border: '#a7f3d0', text: '#047857' };
    }
    if (type === 'penalty' || type.includes('pen') || title.includes('خصم') || title.includes('جزاء')) {
      return { cat: 'adjustment', label: '⚠️ طلب تطبيق جزاء', icon: '⚠️', bg: '#fef2f2', border: '#fecaca', text: '#b91c1c' };
    }
    if (type.includes('eval') || title.includes('تقييم') || title.includes('شكو') || r.evalItems || r.items) {
      return { cat: 'evaluation', label: '⭐️ تقييم أداء موظف', icon: '⭐️', bg: '#faf5ff', border: '#e9d5ff', text: '#7e22ce' };
    }
    if (type.includes('roster') || title.includes('جدول')) {
      return { cat: 'roster', label: '📅 طلب تعديل جدول', icon: '📅', bg: '#f0f9ff', border: '#bae6fd', text: '#0369a1' };
    }
    if (type.includes('resign') || title.includes('استقال')) {
      return { cat: 'resignation', label: '🚪 طلب استقالة', icon: '🚪', bg: '#fff1f2', border: '#fecdd3', text: '#be123c' };
    }
    if (type === 'recruitment_need' || type === 'staff_recruitment_request' || type.includes('recruit') || title.includes('توظيف') || title.includes('احتياج')) {
      return { cat: 'recruitment', label: `👥 طلب احتياج توظيف (${r.jobTitle || 'موظف'})`, icon: '👥', bg: '#f0f9ff', border: '#bae6fd', text: '#0369a1' };
    }
    if (type === 'emergency_cover' || title.includes('تغطية طوارئ') || title.includes('تغطية بديل') || title.includes('بديل طارئ')) {
      return { cat: 'emergency_cover', label: `🚨 طلب تغطية طوارئ (${r.shiftLabel || r.role || 'شفت'})`, icon: '🚨', bg: '#fff1f2', border: '#fecdd3', text: '#e11d48' };
    }
    return { cat: 'other', label: r.typeLabel || '📋 طلب إداري', icon: '📋', bg: '#f8fafc', border: '#e2e8f0', text: '#334155' };
  };

  const filteredSentRequests = useMemo(() => {
    return branchSentRequests.filter((r) => {
      const meta = getSentReqMeta(r);
      // Category filter
      if (sentCategoryFilter !== 'all' && meta.cat !== sentCategoryFilter) return false;

      // Status filter
      const isApproved = r.status === 'approved' || r.adminApproved;
      const isRejected = r.status === 'rejected' || r.adminDecision === 'rejected';
      const isPending = !isApproved && !isRejected;

      if (sentStatusFilter === 'pending' && !isPending) return false;
      if (sentStatusFilter === 'approved' && !isApproved) return false;
      if (sentStatusFilter === 'rejected' && !isRejected) return false;

      // Employee filter
      if (sentEmpFilter !== 'all' && String(r.employeeId) !== String(sentEmpFilter)) return false;

      // Date filter
      if (sentDateFilter) {
        const rDate = (r.createdAt ? r.createdAt.slice(0, 10) : (r.startDate || r.date || ''));
        if (!rDate.startsWith(sentDateFilter)) return false;
      }

      // Search query
      if (sentSearchQuery.trim()) {
        const q = sentSearchQuery.trim().toLowerCase();
        const empName = (r.employeeName || '').toLowerCase();
        const empCode = (r.employeeCode || '').toLowerCase();
        const reason = (r.reason || r.details || r.notes || '').toLowerCase();
        const typeLabel = (meta.label || '').toLowerCase();
        if (!empName.includes(q) && !empCode.includes(q) && !reason.includes(q) && !typeLabel.includes(q)) return false;
      }

      return true;
    });
  }, [branchSentRequests, sentCategoryFilter, sentStatusFilter, sentEmpFilter, sentDateFilter, sentSearchQuery]);

  const sentStats = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    branchSentRequests.forEach(r => {
      if (r.status === 'approved' || r.adminApproved) approved++;
      else if (r.status === 'rejected' || r.adminDecision === 'rejected') rejected++;
      else pending++;
    });
    return {
      total: branchSentRequests.length,
      pending,
      approved,
      rejected
    };
  }, [branchSentRequests]);

  // ── Calculate Manager Salary Metrics ──
  const managerSalaryMetrics = useMemo(() => {
    if (!managerEmp || !managerEmp.id) {
      return {
        salary: 0,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        dailyRate: 0,
        hourlyRate: 0,
        totalHours: 0,
        baseEarnings: 0,
        totalBonus: 0,
        totalDeduction: 0,
        netSalary: 0,
        shiftsCount: 0,
        totalBreakHours: 0,
        shiftsList: []
      };
    }
    const hourlyBase = parseFloat(managerEmp?.salary) || 0;
    const workHoursPerDay = parseFloat(managerEmp?.workHoursPerDay) || 8;
    const workDaysPerMonth = parseFloat(managerEmp?.workDaysPerMonth) || 26;

    // 1. احتساب سعر اليوم = (سعر الساعة الشهري * ساعات العمل المدخلة) / أيام العمل المدخلة
    const dailyRate = workDaysPerMonth > 0 ? (hourlyBase * workHoursPerDay) / workDaysPerMonth : 0;
    // 2. احتساب سعر الساعة اليومي = سعر اليوم / ساعات العمل المدخلة
    const rate = workHoursPerDay > 0 ? dailyRate / workHoursPerDay : (workDaysPerMonth > 0 ? hourlyBase / workDaysPerMonth : hourlyBase);
    const monthlySalary = dailyRate * workDaysPerMonth;

    const managerShifts = (state.shifts || []).filter(
      (s) => s && s.employeeId === managerEmp?.id && matchesDateRange(s.date)
    ).sort((a, b) => {
      const dateA = String(a?.date || '');
      const dateB = String(b?.date || '');
      if (dateA !== dateB) return dateB.localeCompare(dateA);
      if (a?.isLiveActive && !b?.isLiveActive) return -1;
      if (!a?.isLiveActive && b?.isLiveActive) return 1;
      return String(b?.timeIn || '').localeCompare(String(a?.timeIn || ''));
    });
    const totalHours = Math.round(managerShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0) * 100) / 100;
    // 3. أجر الساعات والمستحقات
    const baseEarnings = Math.round(totalHours * rate * 100) / 100;

    const managerAdjs = (state.adjustments || []).filter(
      (a) => a && (a.employeeId === managerEmp?.id || a.employeeId === 'all') && matchesDateRange(a.date)
    );

    const totalBonus = managerAdjs
      .filter((a) => a && a.type === 'bonus')
      .reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);

    const totalDeduction = managerAdjs
      .filter((a) => a && (a.type === 'deduction' || a.type === 'penalty'))
      .reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);

    const netSalary = Math.round((baseEarnings + totalBonus - totalDeduction) * 100) / 100;

    return {
      salary: hourlyBase,
      workHoursPerDay,
      workDaysPerMonth,
      dailyRate,
      hourlyRate: rate,
      totalHours,
      baseEarnings,
      totalBonus,
      totalDeduction,
      netSalary,
      shiftsCount: managerShifts.length,
      totalBreakHours: Math.round(managerShifts.reduce((acc, s) => acc + (s.breakHours || 0), 0) * 100) / 100,
      shiftsList: managerShifts
    };
  }, [managerEmp, state.shifts, state.adjustments, selectedMonth, filterMode, customFromDate, customToDate]);

  // ── Handlers ──
  const handleManagerApproveRequest = async (reqId) => {
    let foundReq = (state.requests || []).find(r => r && r.id === reqId) ||
      (state.leaveRequests || []).find(r => r && r.id === reqId) ||
      (state.shiftSwaps || []).find(r => r && r.id === reqId) ||
      (state.loans || []).find(r => r && r.id === reqId);

    if (!foundReq) {
      showToast?.('لم يتم العثور على الطلب');
      return;
    }

    const nowIso = new Date().toISOString();
    const isAdminApproved = Boolean(foundReq.adminApproved);
    const reqNeedsAdmin = doesRequestRequireAdminApproval(foundReq, state);
    const isFullyApproved = isAdminApproved || !reqNeedsAdmin; // Fully approved only if admin approved OR org approvalRules explicitly do not require admin
    const branchActorName = managerEmp?.name || currentBranch?.managerName || 'مدير الفرع';

    const updatedTargetReq = {
      ...foundReq,
      branchApproved: true,
      branchDecision: 'approved',
      branchRejected: false,
      branchApprovedAt: foundReq.branchApprovedAt || nowIso,
      branchApproverName: foundReq.branchApproverName || branchActorName,
      branchApproverRole: foundReq.branchApproverRole || 'مدير فرع',
      branchApproverId: foundReq.branchApproverId || managerEmp?.id || currentBranch?.managerId || null,
      adminApproved: isAdminApproved || !reqNeedsAdmin,
      updatedAt: nowIso,
      decided_at: nowIso,
      decided_by: branchActorName,
      status: isFullyApproved ? 'approved' : 'pending_admin',
      approvedAt: isFullyApproved ? (foundReq.approvedAt || nowIso) : foundReq.approvedAt
    };

    let updatedRequests = [...(state.requests || [])];
    const reqIdx = updatedRequests.findIndex(r => r.id === reqId);
    if (reqIdx >= 0) {
      updatedRequests[reqIdx] = updatedTargetReq;
    } else {
      updatedRequests.unshift(updatedTargetReq);
    }

    let updatedRosters = [...(state.rosters || [])];
    let updatedShifts = [...(state.shifts || [])];
    let updatedLeaveRequests = [...(state.leaveRequests || [])];
    let updatedPermRequests = [...(state.permissionRequests || [])];
    let updatedSwaps = [...(state.shiftSwaps || [])];

    // 1. Roster edit / assignment approval (اعتماد الجدول الشهري يطبق فقط إذا لم يتطلب اعتماد الإدارة العليا أو كان معتمداً بالفعل)
    const isRosterReq = ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit', 'assign_roster'].includes(updatedTargetReq.type) || updatedTargetReq.requestType === 'roster_update';
    const rosterNeedsAdmin = isRosterReq ? doesRequestRequireAdminApproval(updatedTargetReq, state) : reqNeedsAdmin;
    const allowRosterAutoExecute = isAdminApproved || !rosterNeedsAdmin;
    if (isRosterReq && allowRosterAutoExecute) {
      updatedTargetReq.status = 'approved';
      updatedTargetReq.branchApproved = true;
      updatedTargetReq.branchDecision = 'approved';
      updatedTargetReq.adminApproved = true;
      updatedTargetReq.approvedAt = updatedTargetReq.approvedAt || nowIso;

      const targetEmp = (state.employees || []).find(e =>
        e && (String(e.id) === String(updatedTargetReq.employeeId) || (updatedTargetReq.employeeCode && String(e.code) === String(updatedTargetReq.employeeCode)))
      );
      const targetBStr = updatedTargetReq.branchId ? String(updatedTargetReq.branchId) : (targetEmp?.branchId ? String(targetEmp.branchId) : (currentBranch?.id ? String(currentBranch.id) : ''));
      const targetBName = updatedTargetReq.branchName || (state.branches?.find(b => String(b.id) === targetBStr)?.name) || currentBranch?.name || '';
      const candidateSchedules = [
        updatedTargetReq.newSchedule,
        updatedTargetReq.schedule,
        updatedTargetReq.requestedSchedule,
        updatedTargetReq.details?.schedule,
        updatedTargetReq.roster?.schedule
      ].filter(s => s && typeof s === 'object' && Object.keys(s).length > 0);

      let bestSchedule = candidateSchedules[0] || null;
      for (const cand of candidateSchedules) {
        const candIsoCount = Object.keys(cand).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).length;
        const bestIsoCount = bestSchedule ? Object.keys(bestSchedule).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).length : 0;
        if (candIsoCount > bestIsoCount || (candIsoCount === bestIsoCount && Object.keys(cand).length > Object.keys(bestSchedule).length)) {
          bestSchedule = cand;
        }
      }

      const normalizedSch = normalizeSchedule(bestSchedule);

      if (normalizedSch && Object.keys(normalizedSch).length > 0) {
        const targetMonthNorm = (updatedTargetReq.month || updatedTargetReq.cycleMonth || new Date().toISOString().slice(0, 7)).slice(0, 7);
        const rosterDocId = updatedTargetReq.id ? (String(updatedTargetReq.id).startsWith('roster_') ? String(updatedTargetReq.id) : `roster_${updatedTargetReq.id}`) : `roster_${Date.now()}`;
        const activeRosterObj = {
          id: rosterDocId,
          employeeId: updatedTargetReq.employeeId || targetEmp?.id,
          employeeCode: updatedTargetReq.employeeCode || targetEmp?.code || '',
          employeeName: updatedTargetReq.employeeName || targetEmp?.name || '',
          branchId: targetBStr || currentBranch?.id || null,
          branchName: targetBName,
          month: targetMonthNorm,
          fromDate: updatedTargetReq.fromDate,
          toDate: updatedTargetReq.toDate,
          schedule: normalizedSch,
          status: 'approved',
          adminApproved: true,
          branchApproved: true,
          approvedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        // إزالة أي وثائق روستر سابقة لهذا الموظف لنفس الشهر ونفس الفرع لمنع التضارب، مع الحفاظ التام على فروع الموظف المتعدد الفروع
        const isMultiBranchEmp = Array.isArray(targetEmp?.branchesDetails) && targetEmp.branchesDetails.length > 1;
        const targetBIdToMatch = targetBStr || currentBranch?.id || null;
        updatedRosters = updatedRosters.filter((ros) => {
          if (!ros) return false;
          const isSameId = String(ros.id) === String(updatedTargetReq.id) || String(ros.id) === String(rosterDocId);
          const empMatch = (
            String(ros.employeeId) === String(updatedTargetReq.employeeId) ||
            String(ros.employeeId) === String(targetEmp?.id) ||
            (targetEmp?.code && String(ros.employeeCode) === String(targetEmp.code)) ||
            (updatedTargetReq.employeeCode && String(ros.employeeCode) === String(updatedTargetReq.employeeCode))
          );
          if (!empMatch && !isSameId) return true;
          const rMonthNorm = ros.month ? String(ros.month).slice(0, 7) : null;
          const isSameMonth = !rMonthNorm || !targetMonthNorm || rMonthNorm === targetMonthNorm;

          if (isMultiBranchEmp && targetBIdToMatch && ros.branchId && String(ros.branchId) !== String(targetBIdToMatch)) {
            // الحفاظ على جداول الفروع الأخرى للموظف متعدد الفروع
            return true;
          }

          return !(isSameMonth || isSameId);
        });

        updatedRosters = [activeRosterObj, ...updatedRosters];
      }
    }

    // 2. If leave request
    const cleanApproveReqType = String(updatedTargetReq.type || '').trim().toLowerCase();
    const cleanApproveLeaveType = String(updatedTargetReq.leaveType || '').trim().toLowerCase();
    const isApproveLeaveReq = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(cleanApproveReqType) || Boolean(cleanApproveLeaveType) || Boolean(updatedTargetReq.leaveType) || String(updatedTargetReq.id || '').startsWith('req_leave_');
    if (isApproveLeaveReq) {
      const lIdx = updatedLeaveRequests.findIndex(lr => lr.id === reqId || (String(lr.employeeId) === String(updatedTargetReq.employeeId) && lr.startDate === updatedTargetReq.startDate));
      const leaveBranchPatch = {
        branchApproved: true,
        branchDecision: 'approved',
        branchRejected: false,
        branchApprovedAt: updatedTargetReq.branchApprovedAt,
        branchApproverName: updatedTargetReq.branchApproverName,
        branchApproverRole: updatedTargetReq.branchApproverRole,
        branchApproverId: updatedTargetReq.branchApproverId,
        status: isFullyApproved ? 'approved' : 'pending_admin',
        updatedAt: nowIso
      };
      if (lIdx >= 0) {
        updatedLeaveRequests[lIdx] = { ...updatedLeaveRequests[lIdx], ...leaveBranchPatch };
      } else {
        updatedLeaveRequests.unshift({ ...updatedTargetReq, ...leaveBranchPatch });
      }
    }

    // 3. If overtime request (only if admin approved)
    if (isFullyApproved && (updatedTargetReq.type === 'overtime' || updatedTargetReq.type === 'extra_hours' || updatedTargetReq.type === 'طلب اضافي' || updatedTargetReq.type === 'إضافي')) {
      const targetEmp = (state.employees || []).find(e =>
        e && (String(e.id) === String(updatedTargetReq.employeeId) || (updatedTargetReq.employeeCode && String(e.code) === String(updatedTargetReq.employeeCode)))
      );
      const tEmpId = String(updatedTargetReq.employeeId || targetEmp?.id || '');
      const tEmpCode = String(updatedTargetReq.employeeCode || targetEmp?.code || '');
      const targetDate = updatedTargetReq.date || updatedTargetReq.startDate;
      const extraHours = parseFloat(updatedTargetReq.hours || updatedTargetReq.overtimeHours || updatedTargetReq.extraHours || updatedTargetReq.amount) || 0;

      const existingShiftIdx = updatedShifts.findIndex(s => {
        const sEmpId = String(s.employeeId || '');
        const sEmpCode = String(s.employeeCode || '');
        const isEmpMatch = (
          (tEmpId && (sEmpId === tEmpId || sEmpCode === tEmpId)) ||
          (tEmpCode && (sEmpId === tEmpCode || sEmpCode === tEmpCode))
        );
        return (updatedTargetReq.shiftId && s.id === updatedTargetReq.shiftId) || (isEmpMatch && s.date === targetDate);
      });

      if (existingShiftIdx >= 0) {
        const s = updatedShifts[existingShiftIdx];
        const regHours = s.regularHours !== undefined ? s.regularHours : (s.scheduledHours || s.hours || 0);
        const finalOt = extraHours > 0 ? extraHours : (parseFloat(s.overtimeHours) || 0);
        const cleanExistingNotes = (s.notes || s.note || '')
          .replace(/⏳?\s*إضافي قيد الاعتماد\s*(\(\+?[0-9.]+\s*س\))?/g, '')
          .replace(/قيد الاعتماد/g, '')
          .trim();
        const newNote = cleanExistingNotes
          ? `${cleanExistingNotes} | ✅ إضافي معتمد (+${finalOt} س)`
          : `✅ ساعات عمل وإضافي معتمد (أساسي: ${regHours} س + إضافي: ${finalOt} س)`;

        updatedShifts[existingShiftIdx] = {
          ...s,
          overtimeHours: finalOt,
          overtimeStatus: finalOt > 0 ? 'approved' : 'none',
          adminApproved: true,
          branchApproved: true,
          note: newNote,
          notes: newNote,
          updatedAt: new Date().toISOString()
        };
      }
    }

    // 3.b If schedule deviation request (only if admin approved as well)
    if (isFullyApproved && (updatedTargetReq.type === 'schedule_deviation' || updatedTargetReq.type === 'عدم الالتزام بالجدول')) {
      const targetDate = updatedTargetReq.date || updatedTargetReq.startDate;
      const existingShiftIdx = updatedShifts.findIndex(
        s => (updatedTargetReq.shiftId && s.id === updatedTargetReq.shiftId) ||
          (String(s.employeeId) === String(updatedTargetReq.employeeId) && s.date === targetDate)
      );
      const actualHours = parseFloat(updatedTargetReq.actualWorkedHours || (existingShiftIdx >= 0 ? updatedShifts[existingShiftIdx].actualWorkedHours : 0)) || 0;
      const profileHours = parseFloat(updatedTargetReq.profileHours) || (existingShiftIdx >= 0 ? parseFloat(updatedShifts[existingShiftIdx].scheduledHours) : 8) || 8;
      const extraHours = Math.max(0, Math.round((actualHours - profileHours) * 100) / 100);
      const regularHours = Math.min(actualHours, profileHours);

      if (existingShiftIdx >= 0) {
        const s = updatedShifts[existingShiftIdx];
        updatedShifts[existingShiftIdx] = {
          ...s,
          deviationStatus: 'approved',
          hours: actualHours,
          regularHours,
          overtimeHours: extraHours,
          overtimeStatus: extraHours > 0 ? 'approved' : 'none',
          lateArrivalMinutes: 0,
          updatedAt: new Date().toISOString()
        };
      }

      if (targetDate) {
        const monthKey = targetDate.slice(0, 7);
        const empIdStr = String(updatedTargetReq.employeeId);
        const empCodeStr = updatedTargetReq.employeeCode ? String(updatedTargetReq.employeeCode) : '';

        let rosterIdx = updatedRosters.findIndex((r) =>
          (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) &&
          (r.month === monthKey || (!r.month && (!r.fromDate || r.fromDate.slice(0, 7) === monthKey)))
        );

        const shiftStart = updatedTargetReq.actualIn || '08:00';
        const shiftEnd = updatedTargetReq.actualOut || '17:00';
        const shiftHours = regularHours || parseFloat(updatedTargetReq.scheduledHours) || 8;

        const updatedDaySchedule = {
          type: 'shift',
          isOff: false,
          start: shiftStart,
          end: shiftEnd,
          hours: shiftHours,
          branchId: updatedTargetReq.branchId,
          label: 'وردية عمل معدلة (اعتماد عدم التزام بالجدول)',
          modifiedByScheduleDeviation: true,
          deviationRequestId: updatedTargetReq.id
        };

        if (rosterIdx >= 0) {
          const existingRoster = updatedRosters[rosterIdx];
          const newSchedule = { ...(existingRoster.schedule || {}) };
          newSchedule[targetDate] = updatedDaySchedule;
          updatedRosters[rosterIdx] = {
            ...existingRoster,
            schedule: newSchedule,
            status: 'approved',
            updatedAt: new Date().toISOString()
          };
        } else {
          const newRoster = {
            id: `roster_${empIdStr}_${monthKey}_${Date.now()}`,
            employeeId: empIdStr,
            employeeCode: empCodeStr,
            branchId: updatedTargetReq.branchId || null,
            month: monthKey,
            schedule: {
              [targetDate]: updatedDaySchedule
            },
            status: 'approved',
            adminApproved: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          updatedRosters.push(newRoster);
        }

        updatedRequests = updatedRequests.map((r) => {
          const matchEmp = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr);
          const matchDate = r.date === targetDate || String(r.id || '').includes(`_${targetDate}_`);
          const isLatePenalty = r.type === 'penalty' || r.type === 'late_penalty' || r.subType === 'lateness' || String(r.id || '').startsWith('req_late_inc_') || String(r.id || '').startsWith('late_inc_');
          if (matchEmp && matchDate && isLatePenalty) {
            return {
              ...r,
              status: 'cancelled',
              isCancelled: true,
              amount: 0,
              penaltyAmount: 0,
              deductionMinutes: 0,
              adminApproved: false,
              branchApproved: false,
              cancellationReason: 'تم إسقاط الجزاء تلقائياً لاعتماد طلب عدم الالتزام بالجدول وتعديل الوردية في الجدول الشهري',
              notes: (r.notes ? r.notes + ' | ' : '') + 'تم إسقاط الجزاء وتعديل موعد الوردية بالجدول الشهري'
            };
          }
          return r;
        });
      }
    }

    // 4. If shift swap request
    if (updatedTargetReq.type === 'swap' || updatedTargetReq.type === 'shift_swap') {
      const sIdx = updatedSwaps.findIndex(s => s.id === reqId);
      const swapBranchPatch = {
        branchApproved: true,
        branchDecision: 'approved',
        branchRejected: false,
        branchApprovedAt: updatedTargetReq.branchApprovedAt,
        branchApproverName: updatedTargetReq.branchApproverName,
        branchApproverRole: updatedTargetReq.branchApproverRole,
        status: isFullyApproved ? 'approved' : 'pending_admin',
        updatedAt: nowIso
      };
      if (sIdx >= 0) {
        updatedSwaps[sIdx] = { ...updatedSwaps[sIdx], ...swapBranchPatch };
      } else {
        updatedSwaps.unshift({ ...updatedTargetReq, ...swapBranchPatch });
      }
    }

    // 5. If permission request approved
    if (updatedTargetReq.type === 'permission' || updatedTargetReq.type === 'إذن' || updatedTargetReq.type === 'late_permission' || updatedTargetReq.type === 'early_leave' || updatedTargetReq.permType === 'late' || updatedTargetReq.permType === 'early' || updatedTargetReq.type === 'permission_request') {
      const permDate = updatedTargetReq.date || updatedTargetReq.startDate;
      const pIdx = updatedPermRequests.findIndex(p => p.id === reqId || (String(p.employeeId) === String(updatedTargetReq.employeeId) && p.date === permDate));
      const permBranchPatch = {
        branchApproved: true,
        branchDecision: 'approved',
        branchRejected: false,
        branchApprovedAt: updatedTargetReq.branchApprovedAt,
        branchApproverName: updatedTargetReq.branchApproverName,
        branchApproverRole: updatedTargetReq.branchApproverRole,
        status: isFullyApproved ? 'approved' : 'pending_admin',
        updatedAt: nowIso
      };
      if (pIdx >= 0) {
        updatedPermRequests[pIdx] = { ...updatedPermRequests[pIdx], ...permBranchPatch };
      } else {
        updatedPermRequests.unshift({ ...updatedTargetReq, ...permBranchPatch });
      }

      updatedRequests = updatedRequests.map((r) => {
        if (
          String(r.employeeId) === String(updatedTargetReq.employeeId) &&
          r.date === permDate &&
          (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))
        ) {
          return {
            ...r,
            status: 'approved_permission_exempt',
            isCancelled: true,
            amount: 0,
            deductionMinutes: 0,
            actionType: 'grace',
            cancellationReason: `تم إلغاء الجزاء تلقائياً لوجود إذن معتمد بتاريخ ${permDate}`
          };
        }
        return r;
      });
    }

    // Dismiss or update notification
    const updatedNotifications = (state.notifications || []).map((n) => {
      if (n.requestId === reqId) return { ...n, isRead: true, status: isFullyApproved ? 'approved' : 'pending_admin' };
      return n;
    });

    let updatedLateIncidents = [...(state.lateIncidents || [])];
    if (updatedTargetReq && updatedTargetReq.employeeId) {
      try {
        const punchDatesList = [updatedTargetReq.date, updatedTargetReq.startDate, updatedTargetReq.punchDate].filter(Boolean);
        const { updatedState: reconciledState } = reconcileEmployeeScheduleOrPunchChange({
          employeeId: updatedTargetReq.employeeId,
          changedDates: punchDatesList.length > 0 ? punchDatesList : null,
          clearPenaltiesOnChangedDates: true,
          state: {
            ...state,
            requests: updatedRequests,
            shifts: updatedShifts,
            rosters: updatedRosters,
            lateIncidents: updatedLateIncidents
          }
        });
        if (reconciledState) {
          updatedRequests = reconciledState.requests || updatedRequests;
          updatedLateIncidents = reconciledState.lateIncidents || updatedLateIncidents;
        }
      } catch (e) {
        console.error('Error auto-syncing late incidents upon manager request approval:', e);
      }
    }

    const updatedState = {
      ...state,
      requests: updatedRequests,
      rosters: updatedRosters,
      shifts: updatedShifts,
      leaveRequests: updatedLeaveRequests,
      permissionRequests: updatedPermRequests,
      shiftSwaps: updatedSwaps,
      notifications: updatedNotifications,
      lateIncidents: updatedLateIncidents
    };

    const dispatchRes = await dispatchAtomicRequestDecision({
      currentState: state,
      nextState: updatedState,
      setState,
      payload: {
        requestId: reqId,
        decision: 'approve',
        newStatus: isFullyApproved ? 'approved' : 'pending_admin',
        role: 'branch',
        actorRole: 'branch',
        actorName: branchActorName,
        branchApproved: true,
        branchDecision: 'approved',
        branchApprovedAt: updatedTargetReq.branchApprovedAt,
        request: updatedTargetReq
      },
      offlineOutboxMeta: {
        requestId: reqId,
        decision: 'approve',
        newStatus: isFullyApproved ? 'approved' : 'pending_admin',
        reviewer: { role: 'branch', name: branchActorName },
        branchId: updatedTargetReq.branchId || currentBranch?.id,
        additionalData: {
          branchApproved: true,
          branchDecision: 'approved',
          branchRejected: false,
          branchApprovedAt: nowIso
        }
      },
      showToast,
      onServerSuccess: (srvRes) => {
        const finalReq = srvRes?.request || updatedTargetReq;
        emitLiveRequestUpdated({
          ...finalReq,
          request: finalReq,
          requestId: reqId,
          id: reqId,
          status: finalReq.status,
          branchApproved: true,
          branchDecision: 'approved',
          branchRejected: false
        });
      }
    });

    if (!dispatchRes.ok) return;
    if (dispatchRes.mode === 'offline_queued') return;
    showToast?.(isFullyApproved ? '✅ تم اعتماد وقبول الطلب بنجاح وتطبيقه بالنظام' : '✅ تم توقيع وموافقة مدير الفرع، والطلب الآن بانتظار الاعتماد النهائي من الإدارة العليا');
  };

  const handleManagerRejectRequest = async (reqId, rejectReason = '') => {
    let foundReq = (state.requests || []).find(r => r && r.id === reqId) ||
      (state.leaveRequests || []).find(r => r && r.id === reqId) ||
      (state.shiftSwaps || []).find(r => r && r.id === reqId) ||
      (state.loans || []).find(r => r && r.id === reqId);

    if (!foundReq) {
      showToast?.('لم يتم العثور على الطلب');
      return;
    }

    const nowIso = new Date().toISOString();
    const finalReason = rejectReason || foundReq.rejectionReason || 'عدم موافقة مدير الفرع (محال للإدارة العليا)';
    const branchActorName = managerEmp?.name || currentBranch?.managerName || 'مدير الفرع';

    // Branch manager rejection: marks branchApproved: false, branchDecision: 'rejected', and stays 'pending_admin' for Higher Management final review
    const updatedTargetReq = {
      ...foundReq,
      branchApproved: false,
      branchDecision: 'rejected',
      branchRejected: true,
      branchRejectedAt: nowIso,
      branchRejecterName: branchActorName,
      branchApproverName: branchActorName,
      branchApproverRole: 'مدير فرع',
      updatedAt: nowIso,
      decided_at: nowIso,
      decided_by: branchActorName,
      rejectionReason: finalReason,
      branchComment: finalReason,
      status: 'pending_admin' // Referred to Higher Management with rejection note
    };

    let updatedRequests = [...(state.requests || [])];
    const reqIdx = updatedRequests.findIndex(r => r.id === reqId);
    if (reqIdx >= 0) {
      updatedRequests[reqIdx] = updatedTargetReq;
    } else {
      updatedRequests.unshift(updatedTargetReq);
    }

    let updatedLeaveRequests = [...(state.leaveRequests || [])];
    const cleanRejectReqType = String(updatedTargetReq.type || '').trim().toLowerCase();
    const cleanRejectLeaveType = String(updatedTargetReq.leaveType || '').trim().toLowerCase();
    const isRejectLeaveReq = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(cleanRejectReqType) || Boolean(cleanRejectLeaveType) || Boolean(updatedTargetReq.leaveType) || String(updatedTargetReq.id || '').startsWith('req_leave_');
    if (isRejectLeaveReq) {
      const lIdx = updatedLeaveRequests.findIndex(lr => lr.id === reqId || (String(lr.employeeId) === String(updatedTargetReq.employeeId) && lr.startDate === updatedTargetReq.startDate));
      if (lIdx >= 0) {
        updatedLeaveRequests[lIdx] = { ...updatedLeaveRequests[lIdx], branchApproved: false, branchDecision: 'rejected', branchRejected: true, branchRejectedAt: nowIso, updatedAt: nowIso, rejectionReason: finalReason, status: 'pending_admin' };
      } else {
        updatedLeaveRequests.unshift(updatedTargetReq);
      }
    }

    let updatedSwaps = [...(state.shiftSwaps || [])];
    if (updatedTargetReq.type === 'swap' || updatedTargetReq.type === 'shift_swap') {
      const sIdx = updatedSwaps.findIndex(s => s.id === reqId);
      if (sIdx >= 0) {
        updatedSwaps[sIdx] = { ...updatedSwaps[sIdx], branchApproved: false, branchDecision: 'rejected', branchRejected: true, branchRejectedAt: nowIso, updatedAt: nowIso, rejectionReason: finalReason, status: 'pending_admin' };
      } else {
        updatedSwaps.unshift(updatedTargetReq);
      }
    }

    let updatedPermRequests = [...(state.permissionRequests || [])];
    if (updatedTargetReq.type === 'permission' || updatedTargetReq.type === 'إذن' || updatedTargetReq.type === 'late_permission' || updatedTargetReq.type === 'early_leave' || updatedTargetReq.permType || updatedTargetReq.type === 'permission_request') {
      const pIdx = updatedPermRequests.findIndex(p => p.id === reqId || (String(p.employeeId) === String(updatedTargetReq.employeeId) && p.date === updatedTargetReq.date));
      if (pIdx >= 0) {
        updatedPermRequests[pIdx] = { ...updatedPermRequests[pIdx], branchApproved: false, branchDecision: 'rejected', branchRejected: true, branchRejectedAt: nowIso, updatedAt: nowIso, rejectionReason: finalReason, status: 'pending_admin' };
      } else {
        updatedPermRequests.unshift({ ...updatedTargetReq, branchApproved: false, branchDecision: 'rejected', branchRejected: true, branchRejectedAt: nowIso, updatedAt: nowIso, rejectionReason: finalReason, status: 'pending_admin' });
      }
    }

    const updatedNotifications = (state.notifications || []).map((n) => {
      if (n.requestId === reqId) return { ...n, isRead: true, status: 'pending_admin' };
      return n;
    });

    const updatedState = {
      ...state,
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      permissionRequests: updatedPermRequests,
      shiftSwaps: updatedSwaps,
      notifications: updatedNotifications
    };

    const dispatchRejectRes = await dispatchAtomicRequestDecision({
      currentState: state,
      nextState: updatedState,
      setState,
      payload: {
        requestId: reqId,
        decision: 'reject',
        newStatus: 'pending_admin',
        role: 'branch',
        actorRole: 'branch',
        actorName: branchActorName,
        branchApproved: false,
        branchDecision: 'rejected',
        branchRejected: true,
        branchRejectedAt: nowIso,
        reason: finalReason,
        comment: finalReason,
        request: updatedTargetReq
      },
      offlineOutboxMeta: {
        requestId: reqId,
        decision: 'status_change',
        newStatus: 'pending_admin',
        reviewer: { role: 'branch', name: branchActorName },
        reason: finalReason,
        branchId: updatedTargetReq.branchId || currentBranch?.id,
        additionalData: {
          branchApproved: false,
          branchDecision: 'rejected',
          branchRejected: true,
          branchRejectedAt: nowIso
        }
      },
      showToast,
      onServerSuccess: (srvRes) => {
        const finalReq = srvRes?.request || updatedTargetReq;
        emitLiveRequestUpdated({
          ...finalReq,
          request: finalReq,
          requestId: reqId,
          id: reqId,
          status: finalReq.status,
          branchApproved: false,
          branchDecision: 'rejected',
          branchRejected: true
        });
      }
    });

    if (!dispatchRejectRes.ok) return;
    if (dispatchRejectRes.mode === 'offline_queued') return;

    showToast?.('⚠️ تم تسجيل عدم موافقة مدير الفرع، وتم تحويل الطلب للإدارة العليا للبت النهائي');
  };

  const handleApproveRoster = async (targetId) => {
    const updatedRosters = (state.rosters || []).map((r) => {
      if (r.id === targetId || String(r.employeeId) === String(targetId)) {
        const adminApproved = Boolean(r.adminApproved);
        return {
          ...r,
          branchApproved: true,
          status: adminApproved ? 'approved' : 'pending_admin'
        };
      }
      return r;
    });

    const updatedRequests = (state.requests || []).map((r) => {
      if (r.id === targetId || (r.employeeId === targetId && (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request'))) {
        const isAdminApproved = Boolean(r.adminApproved);
        return {
          ...r,
          branchApproved: true,
          status: isAdminApproved ? 'approved' : 'pending_admin'
        };
      }
      return r;
    });

    const updatedState = { ...state, rosters: updatedRosters, requests: updatedRequests };
    setState(updatedState);
    if (saveState) await saveState(updatedState);

    try {
      const targetReq = updatedRequests.find(r => r.id === targetId || (r.employeeId === targetId && (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request')));
      if (targetReq) {
        enqueueRequestDecision({
          requestId: targetReq.id,
          decision: 'approve',
          newStatus: targetReq.status,
          reviewer: { role: 'branch' },
          branchId: targetReq.branchId || currentBranch?.id
        }).catch(err => console.warn('Outbox roster error:', err));
        emitLiveRequestUpdated(targetReq);
      }
      broadcastStateChange(updatedState);
    } catch (e) {
      console.warn('Sync roster error:', e);
    }

    showToast?.('✅ تم التوقيع والموافقة على الجدول من مدير الفرع، وبانتظار الاعتماد النهائي من الإدارة العليا');
  };

  const handleSubmitRosterEditRequest = async (e) => {
    e.preventDefault();
    const activeTargetMonth = state.monthPicker || getActivePayrollMonth(state.orgSettings || {});
    if (isPayrollMonthFrozen(activeTargetMonth, state.orgSettings || {})) {
      showToast?.(`⚠️ لا يمكن إرسال طلب تعديل الجدول: دورة رواتب شهر (${activeTargetMonth}) مغلقة ومجمدة رسمياً.`);
      return;
    }

    if (!rosterEditEmpId || !rosterEditDetails.trim()) {
      showToast?.('يرجى تحديد الموظف وإدخال التفاصيل');
      return;
    }
    const emp = branchEmployees.find((e) => e.id === rosterEditEmpId);
    const newReq = {
      id: `req_roster_edit_${Date.now()}`,
      employeeId: rosterEditEmpId,
      employeeName: emp?.name || '',
      employeeCode: emp?.code || '',
      branchId: currentBranch?.id,
      type: 'roster_edit_request',
      typeLabel: 'طلب تعديل جدول شهري',
      details: rosterEditDetails.trim(),
      status: 'pending_admin',
      branchApproved: true,
      adminApproved: false,
      targetApproval: 'admin_only',
      submittedByBranchManager: true,
      createdBy: 'branch',
      creatorRole: 'branch',
      createdAt: new Date().toISOString()
    };

    const newRosterNotif = {
      id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      requestId: newReq.id,
      type: 'roster_edit_request',
      title: `📅 طلب تعديل جدول شهري: ${currentBranch?.name || ''}`,
      message: `طلب مدير فرع ${currentBranch?.name || ''} تعديل الجدول للموظف ${emp?.name || ''}. التفاصيل: ${rosterEditDetails.trim()}`,
      employeeId: rosterEditEmpId,
      employeeName: emp?.name,
      employeeCode: emp?.code,
      branchId: currentBranch?.id,
      branchName: currentBranch?.name,
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      read: false
    };

    const updatedRequests = [newReq, ...(state.requests || [])];
    const updatedState = {
      ...state,
      requests: updatedRequests,
      notifications: [newRosterNotif, ...(state.notifications || [])]
    };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    notifyAdminOnNewRequest({ state: updatedState, newRequest: newReq, empName: emp?.name, branchName: currentBranch?.name });

    setShowRosterEditModal(false);
    setRosterEditDetails('');
    showToast?.('📤 تم إرسال طلب تعديل الجدول إلى الإدارة العليا بنجاح');
  };

  const submitBranchAdjustmentRequest = async ({ employeeId, kind, unitType, unitValue, date, reason, reqIdPrefix = 'req_adj_' }) => {
    const targetDate = String(date || getRealTodayStr()).slice(0, 10);
    const freezeCheck = isPayrollPeriodFrozenForDate(targetDate, state.orgSettings || {});
    if (freezeCheck.isFrozen) {
      showToast?.(freezeCheck.reason);
      return false;
    }

    const qty = parseFloat(unitValue);
    if (!employeeId || !Number.isFinite(qty) || qty <= 0 || !String(reason || '').trim()) {
      showToast?.('يرجى تحديد الموظف، وطريقة الاحتساب، والقيمة، والسبب بشكل صحيح');
      return false;
    }

    const emp = branchEmployees.find((e) => String(e.id) === String(employeeId))
      || (state.employees || []).find((e) => String(e.id) === String(employeeId));
    if (!emp) {
      showToast?.('تعذر العثور على بيانات الموظف المختار');
      return false;
    }

    const { request: newReq, notification: newNotif } = buildPrivacySafeBranchAdjustmentRequest({
      reqId: `${reqIdPrefix}${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      emp,
      branch: currentBranch,
      kind,
      unitType,
      unitValue: qty,
      date: targetDate,
      reason,
      managerEmp
    });

    const updatedState = {
      ...state,
      requests: [newReq, ...(state.requests || [])],
      notifications: [newNotif, ...(state.notifications || [])]
    };
    setState(updatedState);
    if (saveState) await saveState(updatedState);
    notifyAdminOnNewRequest({ state: updatedState, newRequest: newReq, empName: emp.name, branchName: currentBranch?.name });
    showToast?.('📤 تم رفع الطلب للإدارة العليا للاعتماد بنجاح (لن يُطبق على الأجر إلا بعد موافقة الإدارة العليا)');
    return true;
  };

  const handleSubmitEmployeeAdjustment = async (e) => {
    e.preventDefault();
    const ok = await submitBranchAdjustmentRequest({
      employeeId: adjEmpId,
      kind: adjType,
      unitType: adjUnitType,
      unitValue: adjAmount,
      date: adjDate,
      reason: adjReason,
      reqIdPrefix: 'req_adj_'
    });
    if (ok) {
      setAdjAmount('');
      setAdjReason('');
    }
  };

  // Open Punch Request / Correction Modal with prefilled data (Supports Single-Day and Multi-Day Batch)
  const handleOpenPunchEditModal = (empId = '', date = '', existingPunch = null, preselectedDates = []) => {
    const targetDate = date || getRealTodayStr();
    const emp = (state.employees || []).find((e) => String(e.id) === String(empId));
    const defaultBreak = emp?.breakHours || emp?.defaultBreakHours || emp?.branchesDetails?.[0]?.breakHours || '0';

    const empActive = emp ? getEmployeeLiveActiveShift(emp, state) : null;
    const isShiftOpen = existingPunch
      ? (!existingPunch.timeOut || existingPunch.timeOut === '—')
      : Boolean(empActive && empActive.date === targetDate);

    const initialPunchType = isShiftOpen ? 'in' : (existingPunch ? 'correction' : 'full');
    const initialTimeIn = existingPunch?.timeIn && existingPunch.timeIn !== '—'
      ? existingPunch.timeIn
      : (empActive?.timeIn || '09:00');
    const initialTimeOut = isShiftOpen
      ? ''
      : (existingPunch?.timeOut && existingPunch.timeOut !== '—' ? existingPunch.timeOut : '17:00');

    const isMulti = Array.isArray(preselectedDates) && preselectedDates.length > 0;
    const sortedDates = isMulti ? preselectedDates.slice().sort() : [targetDate];
    const initialStartDate = sortedDates[0];
    const initialEndDate = sortedDates[sortedDates.length - 1];

    let initialBatchDays = [];
    if (isMulti) {
      initialBatchDays = sortedDates.map(dStr => {
        const exS = (state.shifts || []).find(s =>
          (String(s.employeeId) === String(empId) || (emp?.code && String(s.employeeCode) === String(emp.code))) &&
          s.date === dStr && s.status !== 'cancelled' && !s.isCancelled
        );
        return buildDayPunchObject(
          dStr,
          empId,
          exS?.timeIn || initialTimeIn,
          exS?.timeOut || initialTimeOut,
          exS?.breakHours !== undefined ? String(exS.breakHours) : String(defaultBreak),
          initialPunchType,
          state,
          exS
        );
      });
    }

    setManualPunchData({
      mode: isMulti && preselectedDates.length > 1 ? 'multiple' : 'single',
      selectionType: 'range',
      employeeId: empId || '',
      date: targetDate,
      startDate: initialStartDate,
      endDate: initialEndDate,
      customDateInput: getRealTodayStr(),
      excludeOffDays: true,
      selectedDays: initialBatchDays,
      punchType: initialPunchType,
      timeIn: initialTimeIn,
      timeOut: initialTimeOut,
      breakHours: existingPunch?.breakHours !== undefined ? String(existingPunch.breakHours) : String(defaultBreak),
      reason: isMulti && preselectedDates.length > 1
        ? `طلب تعديل بصمة لعدة أيام (${preselectedDates.length} أيام)`
        : (isShiftOpen
          ? `طلب تعديل بصمة حضور (الوردية الحالية مستمرة)`
          : (existingPunch ? `طلب تعديل بصمة يوم ${targetDate}` : '')),
      shiftId: existingPunch?.id || empActive?.shiftId || null
    });
    setShowManualPunchModal(true);
  };

  // Helper to update individual row in multi-day batch table
  const handleUpdateBatchDayRow = (dateStr, field, value) => {
    setManualPunchData((prev) => {
      const emp = (state.employees || []).find((e) => String(e.id) === String(prev.employeeId));
      const updatedDays = (prev.selectedDays || []).map((d) => {
        if (d.date !== dateStr) return d;
        const newDay = { ...d, [field]: value };
        const isCheckInOnly = newDay.punchType === 'in';
        const finalTimeIn = newDay.timeIn;
        const finalTimeOut = isCheckInOnly ? '' : newDay.timeOut;
        const bH = parseFloat(newDay.breakHours) || 0;

        let gross = 0;
        let net = 0;
        if (!isCheckInOnly && finalTimeIn && finalTimeOut) {
          const [inH, inM] = finalTimeIn.split(':').map(Number);
          const [outH, outM] = finalTimeOut.split(':').map(Number);
          let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
          if (diff < 0) diff += 24 * 60;
          gross = Math.round((diff / 60) * 100) / 100;
          net = Math.max(0, Math.round((gross - bH) * 100) / 100);
        }

        const sched = d.schedHours || (parseFloat(emp?.workHoursPerDay || emp?.workHours) || 8);
        const reg = isCheckInOnly ? 0 : Math.min(net, sched);
        const ot = isCheckInOnly ? 0 : Math.max(0, Math.round((net - sched) * 100) / 100);

        return {
          ...newDay,
          grossHours: gross,
          netHours: net,
          regularHours: reg,
          overtimeHours: ot
        };
      });
      return { ...prev, selectedDays: updatedDays };
    });
  };

  // Helper to apply master timing to all rows in multi-day batch
  const handleApplyMasterTimesToBatch = () => {
    setManualPunchData((prev) => {
      const emp = (state.employees || []).find((e) => String(e.id) === String(prev.employeeId));
      const masterTimeIn = prev.timeIn || '09:00';
      const masterTimeOut = prev.punchType === 'in' ? '' : (prev.timeOut || '17:00');
      const masterBreak = prev.breakHours || '0';
      const masterPunchType = prev.punchType || 'full';
      const bH = parseFloat(masterBreak) || 0;

      const updatedDays = (prev.selectedDays || []).map((d) => {
        let gross = 0;
        let net = 0;
        const isCheckInOnly = masterPunchType === 'in';
        if (!isCheckInOnly && masterTimeIn && masterTimeOut) {
          const [inH, inM] = masterTimeIn.split(':').map(Number);
          const [outH, outM] = masterTimeOut.split(':').map(Number);
          let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
          if (diff < 0) diff += 24 * 60;
          gross = Math.round((diff / 60) * 100) / 100;
          net = Math.max(0, Math.round((gross - bH) * 100) / 100);
        }

        const sched = d.schedHours || (parseFloat(emp?.workHoursPerDay || emp?.workHours) || 8);
        const reg = isCheckInOnly ? 0 : Math.min(net, sched);
        const ot = isCheckInOnly ? 0 : Math.max(0, Math.round((net - sched) * 100) / 100);

        return {
          ...d,
          timeIn: masterTimeIn,
          timeOut: masterTimeOut,
          breakHours: masterBreak,
          punchType: masterPunchType,
          grossHours: gross,
          netHours: net,
          regularHours: reg,
          overtimeHours: ot
        };
      });

      showToast?.(`تم تطبيق المواعيد (${masterTimeIn} ➔ ${masterTimeOut || 'مستمرة'}) على جميع الأيام (${updatedDays.length} يوم) بنجاح`);
      return { ...prev, selectedDays: updatedDays };
    });
  };

  // Helper to remove single day from batch
  const handleRemoveBatchDay = (dateStr) => {
    setManualPunchData((prev) => ({
      ...prev,
      selectedDays: (prev.selectedDays || []).filter((d) => d.date !== dateStr)
    }));
  };

  // Helper to add custom date to batch
  const handleAddCustomDateToBatch = (dateStr) => {
    if (!dateStr) return;
    setManualPunchData((prev) => {
      if ((prev.selectedDays || []).some((d) => d.date === dateStr)) {
        showToast?.('هذا اليوم مضاف بالفعل في القائمة');
        return prev;
      }
      const newDay = buildDayPunchObject(
        dateStr,
        prev.employeeId,
        prev.timeIn || '09:00',
        prev.timeOut || '17:00',
        prev.breakHours || '0',
        prev.punchType || 'full',
        state
      );
      const newDays = [...(prev.selectedDays || []), newDay].sort((a, b) => a.date.localeCompare(b.date));
      return { ...prev, selectedDays: newDays };
    });
  };

  // Helper to regenerate batch days from range
  const handleRegenerateBatchFromRange = () => {
    setManualPunchData((prev) => {
      const generated = generateBatchDaysList(
        prev.startDate,
        prev.endDate,
        prev.employeeId,
        prev.excludeOffDays,
        prev.timeIn,
        prev.timeOut,
        prev.breakHours,
        prev.punchType,
        state
      );
      if (generated.length === 0) {
        showToast?.('لم يتم العثور على أيام ضمن هذا النطاق بناءً على خيارات التصفية');
      } else {
        showToast?.(`تم توليد ${generated.length} يوم بنجاح`);
      }
      return { ...prev, selectedDays: generated };
    });
  };

  // Handle Manual Punch / Punch Correction Request Submission (Supports Single-Day and Multi-Day Batch)
  const handleSubmitManualPunchRequest = async (e) => {
    e.preventDefault();

    if (!manualPunchData.employeeId) {
      showToast?.('يرجى اختيار الموظف أولاً');
      return;
    }

    const emp = (state.employees || []).find((e) => String(e.id) === String(manualPunchData.employeeId));
    if (!emp) return;

    if (!manualPunchData.reason || !manualPunchData.reason.trim()) {
      showToast?.('يرجى كتابة سبب التسجيل / التعديل اليدوي وملاحظات مدير الفرع');
      return;
    }

    // ─────────────────────────────────────────────────────────────
    // ── CASE A: MULTI-DAY BATCH PUNCH CORRECTION ──
    // ─────────────────────────────────────────────────────────────
    if (manualPunchData.mode === 'multiple') {
      const days = manualPunchData.selectedDays || [];
      if (days.length === 0) {
        showToast?.('يرجى تحديد يوم واحد على الأقل في جدول الأيام المحددة');
        return;
      }

      // Check payroll period freeze for all days
      for (const d of days) {
        const freezeCheck = isPayrollPeriodFrozenForDate(d.date, state.orgSettings || {});
        if (freezeCheck.isFrozen) {
          showToast?.(`تاريخ ${d.date}: ${freezeCheck.reason}`);
          return;
        }
      }

      const sortedDays = days.slice().sort((a, b) => a.date.localeCompare(b.date));
      const datesList = sortedDays.map(d => d.date);
      const minDate = datesList[0];
      const maxDate = datesList[datesList.length - 1];

      const totalRegularHours = sortedDays.reduce((acc, d) => acc + (d.regularHours || 0), 0);
      const totalOvertimeHours = sortedDays.reduce((acc, d) => acc + (d.overtimeHours || 0), 0);
      const totalNetHours = sortedDays.reduce((acc, d) => acc + (d.netHours || 0), 0);
      const totalGrossHours = sortedDays.reduce((acc, d) => acc + (d.grossHours || 0), 0);

      const reqId = `req_punch_batch_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const newReq = {
        id: reqId,
        shiftId: null,
        employeeId: emp.id,
        employeeName: emp.name,
        employeeCode: emp.code,
        branchId: currentBranch?.id || emp.branchId,
        branchName: currentBranch?.name || 'الفرع',
        type: 'punch_correction',
        subType: 'punch_correction',
        punchType: manualPunchData.punchType,
        targetAction: 'shift_full',
        isMultiDay: true,
        daysCount: sortedDays.length,
        startDate: minDate,
        endDate: maxDate,
        date: minDate,
        dates: datesList,
        batchDays: sortedDays.map(d => ({
          date: d.date,
          dayName: d.dayName,
          timeIn: d.timeIn,
          timeOut: d.timeOut,
          breakHours: d.breakHours,
          punchType: d.punchType || manualPunchData.punchType,
          grossHours: d.grossHours,
          netHours: d.netHours,
          regularHours: d.regularHours,
          overtimeHours: d.overtimeHours,
          scheduledHours: d.schedHours,
          shiftId: d.shiftId || null,
          hasExistingShift: d.hasExistingShift
        })),
        timeIn: manualPunchData.timeIn || '09:00',
        timeOut: manualPunchData.timeOut || '17:00',
        hours: Math.round(totalNetHours * 100) / 100,
        netHours: Math.round(totalNetHours * 100) / 100,
        actualWorkedHours: Math.round(totalNetHours * 100) / 100,
        regularHours: Math.round(totalRegularHours * 100) / 100,
        overtimeHours: Math.round(totalOvertimeHours * 100) / 100,
        grossHours: Math.round(totalGrossHours * 100) / 100,
        scheduledHours: Math.round(totalRegularHours * 100) / 100,
        typeLabel: `طلب تعديل بصمات لعدة أيام (${sortedDays.length} أيام)`,
        reason: manualPunchData.reason.trim(),
        details: `طلب مدير فرع ${currentBranch?.name || ''} تعديل بصمات لعدة أيام (${sortedDays.length} أيام من ${minDate} إلى ${maxDate}) للموظف ${emp.name} (صافي الساعات: ${Math.round(totalNetHours * 100) / 100} س${totalOvertimeHours > 0 ? ` [إضافي: ${Math.round(totalOvertimeHours * 100) / 100} س]` : ''}) | السبب: ${manualPunchData.reason.trim()}`,
        status: 'pending_admin',
        branchApproved: true,
        branchSubmittedAt: new Date().toISOString(),
        branchApprovedAt: new Date().toISOString(),
        branchApproverName: managerEmp?.name || currentBranch?.managerName || 'مدير الفرع',
        branchApproverRole: 'مدير فرع',
        branchApproverId: managerEmp?.id || currentBranch?.managerId || null,
        adminApproved: false,
        targetApproval: 'admin_only',
        submittedByBranchManager: true,
        createdAt: new Date().toISOString()
      };

      const newNotif = {
        id: `notif_${reqId}`,
        requestId: reqId,
        type: 'punch_correction',
        title: `🗓️ طلب تعديل بصمات لعدة أيام (${sortedDays.length} أيام): ${emp.name}`,
        message: `طلب مدير فرع ${currentBranch?.name || ''} اعتماد تعديل بصمات ${sortedDays.length} أيام للموظف ${emp.name} من ${minDate} إلى ${maxDate} - السبب: ${manualPunchData.reason.trim()}`,
        employeeId: emp.id,
        employeeName: emp.name,
        employeeCode: emp.code,
        branchId: currentBranch?.id,
        branchName: currentBranch?.name,
        date: new Date().toISOString().slice(0, 10),
        timestamp: new Date().toISOString(),
        read: false,
        targetRole: 'admin'
      };

      const updatedRequests = [newReq, ...(state.requests || [])];
      const updatedState = {
        ...state,
        requests: updatedRequests,
        notifications: [newNotif, ...(state.notifications || [])]
      };

      setState(updatedState);
      if (saveState) await saveState(updatedState);
      notifyAdminOnNewRequest({ state: updatedState, newRequest: newReq, empName: emp.name, branchName: currentBranch?.name });

      setShowManualPunchModal(false);
      setSelectedShiftDates([]);
      setManualPunchData({
        mode: 'single',
        selectionType: 'range',
        employeeId: '',
        date: getRealTodayStr(),
        startDate: getRealTodayStr(),
        endDate: getRealTodayStr(),
        customDateInput: getRealTodayStr(),
        excludeOffDays: true,
        selectedDays: [],
        punchType: 'full',
        timeIn: '09:00',
        timeOut: '17:00',
        breakHours: '0',
        reason: '',
        shiftId: null
      });
      showToast?.(`📤 تم إرسال طلب تعديل البصمات (${sortedDays.length} أيام) بنجاح للإدارة العليا للاعتماد`);
      return;
    }

    // ─────────────────────────────────────────────────────────────
    // ── CASE B: SINGLE-DAY PUNCH REQUEST (PRESERVED 100%) ──
    // ─────────────────────────────────────────────────────────────
    if (!manualPunchData.date) {
      showToast?.('يرجى تحديد تاريخ البصمة');
      return;
    }

    const freezeCheck = isPayrollPeriodFrozenForDate(manualPunchData.date, state.orgSettings || {});
    if (freezeCheck.isFrozen) {
      showToast?.(freezeCheck.reason);
      return;
    }

    const isCheckInOnly = manualPunchData.punchType === 'in' || (!manualPunchData.timeOut && Boolean(manualPunchData.timeIn));
    const isCheckOutOnly = manualPunchData.punchType === 'out';
    const finalTimeIn = manualPunchData.timeIn || '09:00';
    const finalTimeOut = isCheckInOnly ? '' : (manualPunchData.timeOut || '');

    let calcGrossHours = 0;
    let calcNetHours = 0;
    const bH = Math.max(0, parseFloat(manualPunchData.breakHours) || 0);
    if (!isCheckInOnly && finalTimeIn && finalTimeOut) {
      const [inH, inM] = finalTimeIn.split(':').map(Number);
      const [outH, outM] = finalTimeOut.split(':').map(Number);
      let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
      if (diff < 0) diff += 24 * 60;
      calcGrossHours = Math.round((diff / 60) * 100) / 100;
      calcNetHours = Math.max(0, Math.round((calcGrossHours - bH) * 100) / 100);
    }

    const daySched = getEmployeeDaySchedule(emp.id, manualPunchData.date, state);
    const profileHours = parseFloat(emp.workHoursPerDay || emp.workHours) || 8;
    let schedHours = profileHours;
    if (daySched && daySched.start && daySched.end && daySched.type !== 'off') {
      const [sH, sM] = daySched.start.split(':').map(Number);
      const [eH, eM] = daySched.end.split(':').map(Number);
      let sMins = sH * 60 + (sM || 0);
      let eMins = eH * 60 + (eM || 0);
      if (eMins <= sMins) eMins += 24 * 60;
      schedHours = Math.round(((eMins - sMins) / 60) * 100) / 100;
    } else if (daySched && daySched.hours && daySched.type !== 'off') {
      schedHours = parseFloat(daySched.hours) || profileHours;
    }

    const regularHours = isCheckInOnly ? 0 : Math.min(calcNetHours, schedHours);
    const overtimeHours = isCheckInOnly ? 0 : Math.max(0, Math.round((calcNetHours - schedHours) * 100) / 100);

    const isEdit = Boolean(manualPunchData.shiftId || manualPunchData.punchType === 'correction' || isCheckInOnly);
    const reqId = `req_punch_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const newReq = {
      id: reqId,
      shiftId: manualPunchData.shiftId || null,
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: currentBranch?.id || emp.branchId,
      branchName: currentBranch?.name || 'الفرع',
      type: 'punch_correction',
      subType: isEdit ? 'punch_correction' : 'manual_punch_request',
      punchType: manualPunchData.punchType,
      targetAction: isCheckInOnly ? 'shift_start' : (isCheckOutOnly ? 'shift_end' : 'shift_full'),
      typeLabel: isCheckInOnly
        ? 'طلب تعديل بصمة حضور'
        : (isCheckOutOnly ? 'طلب تعديل بصمة انصراف' : (isEdit ? 'طلب تعديل بصمة مسجلة' : 'طلب تسجيل بصمة يدوي')),
      date: manualPunchData.date,
      timeIn: finalTimeIn,
      timeOut: finalTimeOut,
      hours: calcNetHours,
      netHours: calcNetHours,
      actualWorkedHours: calcNetHours,
      regularHours: regularHours,
      scheduledHours: schedHours,
      overtimeHours: overtimeHours,
      overtimeStatus: overtimeHours > 0 ? 'pending' : 'none',
      grossHours: calcGrossHours,
      breakHours: bH,
      reason: manualPunchData.reason.trim(),
      details: isCheckInOnly
        ? `طلب تعديل بصمة حضور فقط من مدير الفرع (الوردية مستمرة دون تسجيل خروج) | التاريخ: ${manualPunchData.date} | وقت الحضور الجديد: ${finalTimeIn} | السبب: ${manualPunchData.reason.trim()}`
        : `${isEdit ? 'طلب تعديل بصمة مسجلة لموظف' : 'طلب تسجيل بصمة يدوي'} من مدير الفرع (${manualPunchData.punchType === 'full' ? 'وردية كاملة' : manualPunchData.punchType === 'out' ? 'انصراف فقط' : 'تعديل بصمة'}) | التاريخ: ${manualPunchData.date} | من ${finalTimeIn || '—'} إلى ${finalTimeOut || '—'} (صافي: ${calcNetHours} س: أساسي ${regularHours} س + إضافي ${overtimeHours} س - بريك: ${bH} س) | السبب: ${manualPunchData.reason.trim()}`,
      status: 'pending_admin',
      branchApproved: true,
      branchSubmittedAt: new Date().toISOString(),
      branchApprovedAt: new Date().toISOString(),
      branchApproverName: managerEmp?.name || currentBranch?.managerName || 'مدير الفرع',
      branchApproverRole: 'مدير فرع',
      branchApproverId: managerEmp?.id || currentBranch?.managerId || null,
      adminApproved: false,
      targetApproval: 'admin_only',
      submittedByBranchManager: true,
      createdAt: new Date().toISOString()
    };

    const newNotif = {
      id: `notif_${reqId}`,
      requestId: reqId,
      type: 'punch_correction',
      title: `🖐️ ${isCheckInOnly ? 'طلب تعديل بصمة حضور' : (isEdit ? 'طلب تعديل بصمة' : 'طلب تسجيل بصمة يدوي')}: ${emp.name}`,
      message: isCheckInOnly
        ? `طلب مدير فرع ${currentBranch?.name || ''} تعديل بصمة حضور الموظف ${emp.name} بتاريخ ${manualPunchData.date} إلى (${finalTimeIn}) دون إنهاء الوردية - السبب: ${manualPunchData.reason.trim()}`
        : `طلب مدير فرع ${currentBranch?.name || ''} اعتماد ${isEdit ? 'تعديل بصمة' : 'بصمة يدوي'} للموظف ${emp.name} بتاريخ ${manualPunchData.date} (${finalTimeIn} ➔ ${finalTimeOut} | صافي: ${calcNetHours} س${overtimeHours > 0 ? ` [إضافي: ${overtimeHours} س]` : ''}) - السبب: ${manualPunchData.reason.trim()}`,
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: currentBranch?.id,
      branchName: currentBranch?.name,
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      read: false,
      targetRole: 'admin'
    };

    const updatedRequests = [newReq, ...(state.requests || [])];
    const updatedState = {
      ...state,
      requests: updatedRequests,
      notifications: [newNotif, ...(state.notifications || [])]
    };

    setState(updatedState);
    if (saveState) await saveState(updatedState);
    notifyAdminOnNewRequest({ state: updatedState, newRequest: newReq, empName: emp.name, branchName: currentBranch?.name });

    setShowManualPunchModal(false);
    setSelectedShiftDates([]);
    setManualPunchData({
      mode: 'single',
      selectionType: 'range',
      employeeId: '',
      date: getRealTodayStr(),
      startDate: getRealTodayStr(),
      endDate: getRealTodayStr(),
      customDateInput: getRealTodayStr(),
      excludeOffDays: true,
      selectedDays: [],
      punchType: 'full',
      timeIn: '09:00',
      timeOut: '17:00',
      breakHours: '0',
      reason: '',
      shiftId: null
    });
    showToast?.('📤 تم إرسال طلب تعديل/إضافة البصمة إلى الإدارة العليا للاعتماد بنجاح');
  };

  // Helper to print employee punches report directly
  const handlePrintEmployeePunches = (emp, shifts = []) => {
    if (!emp) return;
    const branchName = currentBranch?.name || 'الفرع';
    const totalHours = shifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0);
    const totalBreaks = shifts.reduce((acc, s) => acc + (s.breakHours || 0), 0);
    const manualCount = shifts.filter(isShiftManualPunch).length;

    const rowsHtml = shifts.map((s, idx) => {
      const perm = isApprovedPermissionForDate(emp.id, s.date, state);
      const effHours = getEffectiveShiftHours(s, state);
      const isManual = isShiftManualPunch(s);
      return `
        <tr style="border-bottom: 1px solid #e2e8f0; ${idx % 2 === 1 ? 'background-color: #f8fafc;' : ''}">
          <td style="padding: 6px 8px; text-align: center; font-weight: bold;">${idx + 1}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold;">${s.date}</td>
          <td style="padding: 6px 8px; text-align: center;">${getArabicWeekday(s.date)}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold; color: #166534;">${s.timeIn || '—'}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold; color: #991b1b;">${s.timeOut || '—'}</td>
          <td style="padding: 6px 8px; text-align: center;">${(s.breakHours || 0) > 0 ? (s.breakHours + ' س') : '—'}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold; color: #0f766e;">${formatMoney(effHours)} س</td>
          <td style="padding: 6px 8px; font-size: 11px;">
            ${isManual ? '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 6px; border-radius: 4px; font-weight: bold; margin-left: 4px;">بصمة يدوية</span>' : ''}
            ${perm ? '<span style="background: #fef3c7; color: #b45309; padding: 2px 6px; border-radius: 4px; font-weight: bold; margin-left: 4px;">إذن معتمد</span>' : ''}
            ${s.note ? `<span>${s.note}</span>` : ''}
          </td>
        </tr>
      `;
    }).join('');

    const html = `
      <div style="direction: rtl; font-family: 'Cairo', Tajawal, sans-serif; padding: 15px; color: #0f172a;">
        <div style="border-bottom: 2px solid #0d9488; padding-bottom: 10px; margin-bottom: 15px; display: flex; justify-content: space-between; align-items: center;">
          <div>
            <h2 style="margin: 0; font-size: 18px; color: #0d9488;">📋 كشف سجل البصمات والورديات للموظف</h2>
            <p style="margin: 4px 0 0; font-size: 13px; color: #64748b;">
              الموظف: <strong>${emp.name}</strong> (كود: ${emp.code}) — ${emp.jobTitle || 'موظف'}
            </p>
          </div>
          <div style="text-align: left;">
            <div style="font-size: 13px; font-weight: bold;">${branchName}</div>
            <div style="font-size: 12px; color: #64748b;">دورة شهر: ${selectedMonth}</div>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 15px; text-align: center; background: #f0fdf4; border: 1px solid #a7f3d0; padding: 10px; border-radius: 8px;">
          <div><span style="font-size: 11px; color: #065f46; display: block;">الورديات المنفذة</span><strong style="font-size: 15px; color: #065f46;">${shifts.length} وردية</strong></div>
          <div><span style="font-size: 11px; color: #065f46; display: block;">صافي الساعات</span><strong style="font-size: 15px; color: #0f766e;">${formatMoney(totalHours)} س</strong></div>
          <div><span style="font-size: 11px; color: #065f46; display: block;">إجمالي البريك</span><strong style="font-size: 15px; color: #b45309;">${formatMoney(totalBreaks)} س</strong></div>
          <div><span style="font-size: 11px; color: #065f46; display: block;">بصمات يدوية</span><strong style="font-size: 15px; color: #b45309;">${manualCount} بصمة</strong></div>
        </div>

        <table style="width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1;">
          <thead>
            <tr style="background: #0d9488; color: #ffffff;">
              <th style="padding: 8px; border: 1px solid #0d9488;">#</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">التاريخ</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">اليوم</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">وقت الحضور</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">وقت الانصراف</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">البريك</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">صافي الساعات</th>
              <th style="padding: 8px; border: 1px solid #0d9488;">الملاحظات والاعتماد</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="8" style="text-align: center; padding: 20px; color: #64748b;">لا توجد بصمات مسجلة</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    triggerDirectPrint(html, `سجل_بصمات_${emp.name}_${selectedMonth}`);
  };

  // Handle Bonus / Penalty Popup Modal Submission
  const handleSubmitBonusRequest = async (e) => {
    e.preventDefault();
    const ok = await submitBranchAdjustmentRequest({
      employeeId: bonusData.employeeId,
      kind: bonusData.kind || 'bonus',
      unitType: bonusData.unitType || 'fixed',
      unitValue: bonusData.unitValue,
      date: bonusData.date,
      reason: bonusData.reason,
      reqIdPrefix: bonusData.kind === 'penalty' ? 'req_adj_' : 'req_bonus_'
    });
    if (ok) {
      setShowBonusModal(false);
      setBonusData({
        employeeId: '',
        kind: 'bonus',
        unitType: 'fixed',
        unitValue: '',
        date: getRealTodayStr(),
        reason: ''
      });
    }
  };

  // Handle Leave Request Submission by Branch Manager
  const handleSubmitLeaveRequest = async (e) => {
    e.preventDefault();
    if (!leaveData.employeeId || !leaveData.startDate || !leaveData.endDate || !leaveData.reason.trim()) {
      showToast?.('يرجى ملء كافة بيانات طلب الإجازة');
      return;
    }

    const freezeCheck = isPayrollPeriodFrozenForDate(leaveData.startDate, state.orgSettings || {});
    if (freezeCheck.isFrozen) {
      showToast?.(freezeCheck.reason);
      return;
    }

    const emp = (state.employees || []).find((e) => String(e.id) === String(leaveData.employeeId));
    if (!emp) return;

    const sStr = String(leaveData.startDate).slice(0, 10);
    const eStr = String(leaveData.endDate || leaveData.startDate).slice(0, 10);
    if (eStr < sStr) {
      showToast?.('تاريخ نهاية الإجازة يجب أن يكون بعد تاريخ البداية');
      return;
    }

    const diffDays = calculateInclusiveLeaveDays(sStr, eStr);
    const reqId = `req_leave_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

    const newReq = {
      id: reqId,
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: currentBranch?.id || emp.branchId,
      branchName: currentBranch?.name || 'الفرع',
      targetBranchId: currentBranch?.id || emp.branchId,
      applyOnlyToBranch: true,
      type: 'leave',
      leaveType: leaveData.leaveType,
      typeLabel: `طلب إجازة (${leaveData.leaveType === 'annual' ? 'سنوية' : leaveData.leaveType === 'sick' ? 'مرضية' : leaveData.leaveType === 'unpaid' ? 'بدون أجر' : 'اعتيادية'})`,
      startDate: leaveData.startDate,
      endDate: leaveData.endDate,
      daysCount: diffDays,
      days: diffDays,
      reason: leaveData.reason.trim(),
      details: leaveData.reason.trim(),
      status: 'pending_admin',
      branchApproved: true,
      branchSubmittedAt: new Date().toISOString(),
      branchApprovedAt: new Date().toISOString(),
      branchApproverName: managerEmp?.name || currentBranch?.managerName || 'مدير الفرع',
      branchApproverRole: 'مدير فرع',
      branchApproverId: managerEmp?.id || currentBranch?.managerId || null,
      adminApproved: false,
      targetApproval: 'admin_only',
      submittedByBranchManager: true,
      createdAt: new Date().toISOString()
    };

    const newNotif = {
      id: `notif_${reqId}`,
      requestId: reqId,
      type: 'leave',
      title: `🏖️ طلب إجازة لموظف: ${emp.name}`,
      message: `رفع مدير فرع ${currentBranch?.name || ''} طلب إجازة (${diffDays} يوم) للموظف ${emp.name} من ${leaveData.startDate} إلى ${leaveData.endDate} - السبب: ${leaveData.reason.trim()}`,
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: currentBranch?.id,
      branchName: currentBranch?.name,
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      read: false,
      targetRole: 'admin'
    };

    const updatedRequests = [newReq, ...(state.requests || [])];
    const updatedLeaveRequests = [newReq, ...(state.leaveRequests || [])];
    const updatedState = {
      ...state,
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      notifications: [newNotif, ...(state.notifications || [])]
    };

    setState(updatedState);
    if (saveState) await saveState(updatedState);
    notifyAdminOnNewRequest({ state: updatedState, newRequest: newReq, empName: emp.name, branchName: currentBranch?.name });

    setShowLeaveModal(false);
    setLeaveData({ employeeId: '', leaveType: 'annual', startDate: getRealTodayStr(), endDate: getRealTodayStr(), reason: '' });
    showToast?.('📤 تم إرسال طلب الإجازة إلى الإدارة العليا للاعتماد بنجاح');
  };

  // Dynamic evaluation criteria handlers
  const handleAddEvalItem = () => {
    const newId = String(Date.now());
    setEvalItems([...evalItems, { id: newId, title: '', score: 10, maxScore: 10 }]);
  };

  // Load Job Criteria automatically when employee is selected in Branch Evaluation Modal
  useEffect(() => {
    if (!bmEvalEmpId) {
      setBmEvalItems([]);
      return;
    }
    const emp = branchEmployees.find((e) => String(e.id) === String(bmEvalEmpId)) || (state.employees || []).find((e) => String(e.id) === String(bmEvalEmpId));
    const job = emp?.jobTitle || 'general';
    const criteria = getJobEvaluationCriteria(job, state?.orgSettings || {});
    setBmEvalItems(criteria.map((c) => ({
      id: c.id || String(Date.now() + Math.random()),
      title: c.title,
      description: c.description || '',
      maxScore: c.maxScore || 20,
      score: c.maxScore || 20
    })));
  }, [bmEvalEmpId, state?.orgSettings, branchEmployees, state?.employees]);

  // Submit Monthly Evaluation by Branch Manager (Requirement 28)
  const handleSubmitBranchEvaluation = async (e) => {
    e.preventDefault();
    if (!bmEvalEmpId) {
      showToast?.('يرجى اختيار الموظف المراد تقييمه');
      return;
    }

    const empObj = branchEmployees.find((e) => String(e.id) === String(bmEvalEmpId)) || (state.employees || []).find((e) => String(e.id) === String(bmEvalEmpId));
    if (!empObj) {
      showToast?.('بيانات الموظف غير متوفرة');
      return;
    }

    const totalScore = bmEvalItems.reduce((acc, item) => acc + (parseFloat(item.score) || 0), 0);
    const maxTotalScore = bmEvalItems.reduce((acc, item) => acc + (parseFloat(item.maxScore) || 20), 0);
    const percentage = maxTotalScore > 0 ? Math.round((totalScore / maxTotalScore) * 100) : 0;

    let rating = 'ممتاز';
    if (percentage < 60) rating = 'ضعيف';
    else if (percentage < 75) rating = 'مقبول';
    else if (percentage < 85) rating = 'جيد';
    else if (percentage < 95) rating = 'جيد جداً';

    const evaluatorName = currentBranch?.managerName || state.currentUserName || 'مدير الفرع';
    const targetMonth = bmEvalMonth || selectedMonth || activeCycleMonth || getRealTodayStr().slice(0, 7);

    const evalData = {
      id: `eval_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      employeeId: String(empObj.id),
      employeeName: empObj.name,
      employeeCode: empObj.code,
      jobTitle: empObj.jobTitle || 'موظف',
      branchId: currentBranch?.id || empObj.branchId,
      branchName: currentBranch?.name || 'الفرع',
      evaluatorId: currentBranch?.managerId || state.currentUserId || '',
      evaluatorName: evaluatorName,
      evaluatorCode: currentBranch?.managerCode || '',
      evaluatorRole: 'مدير الفرع',
      month: targetMonth,
      date: getRealTodayStr(),
      createdAt: new Date().toISOString(),
      items: bmEvalItems,
      score: percentage,
      percentage,
      totalScore,
      maxTotalScore,
      rating,
      managerNotes: bmEvalNotes.trim(),
      notes: bmEvalNotes.trim(),
      stage: 'pending_employee',
      status: 'pending_employee',
      employeeStatus: 'pending',
      employeeComment: '',
      respondedAt: null,
      adminStatus: 'pending',
      adminComment: '',
      adminApproved: false,
      approvedAt: null
    };

    const empNotif = {
      id: `notif_eval_emp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      employeeId: String(empObj.id),
      targetEmployeeId: String(empObj.id),
      targetRole: 'employee',
      type: 'eval_pending_employee',
      icon: '⭐',
      title: `⭐ تقييم شهري جديد لشهر (${targetMonth})`,
      message: `قام مدير الفرع (${evaluatorName}) برصد تقييم أدائك لشهر (${targetMonth}) بنسبة ${percentage}% (${rating}). يرجى مراجعة تفاصيل التقييم والرد بالموافقة أو إبداء الملاحظات.`,
      timestamp: new Date().toISOString(),
      date: new Date().toISOString().slice(0, 10),
      read: false,
      linkTab: 'evaluations',
      evalId: evalData.id
    };

    const updatedEvals = [evalData, ...(state.evaluations || [])];
    const updatedNotifications = [empNotif, ...(state.notifications || [])];
    const updatedState = { ...state, evaluations: updatedEvals, notifications: updatedNotifications };

    setState(updatedState);
    if (saveState) await saveState(updatedState);

    showToast?.(`✅ تم حفظ تقييم الموظف (${empObj.name}) وإرساله لبوابته للمراجعة والرد الأول`);
    setShowEvalModal(false);
    setBmEvalEmpId('');
    setBmEvalNotes('');
  };

  if (!currentBranch) {
    return (
      <div className="card" style={{ padding: '36px 24px', textAlign: 'center', margin: '24px auto', maxWidth: '560px', borderRadius: '16px' }}>
        <div style={{ fontSize: '48px', marginBottom: '12px' }}>🏢</div>
        <h3 style={{ margin: '0 0 8px', color: 'var(--text)', fontSize: '18px' }}>لم يتم تحديد الفرع أو جاري تحميل البيانات</h3>
        <p style={{ margin: '0 0 20px', color: 'var(--muted)', fontSize: '14px', lineHeight: '1.6' }}>
          يرجى تسجيل الدخول بحساب الفرع أو إعادة تحميل الصفحة للوصول إلى لوحة مدير الفرع.
        </p>
        <button className="btn btn-primary" onClick={() => window.location.reload()} style={{ padding: '8px 20px', fontSize: '14px' }}>
          🔄 تحديث الصفحة
        </button>
      </div>
    );
  }

  const renderInPortal = (element) => {
    if (!element) return null;
    if (typeof document !== 'undefined' && document.body) {
      return createPortal(element, document.body);
    }
    return element;
  };

  return (
    <div style={{ fontFamily: "'Tajawal', sans-serif" }} className="fade-in-page">

      {/* ── Top Header Profile Card for Branch (Branch Manager View) ── */}
      <div style={{
        background: 'linear-gradient(135deg, #0d9488, #0f766e)',
        borderRadius: isMobileScreen ? '12px' : '16px',
        padding: isMobileScreen ? '14px 16px' : '20px 24px',
        color: '#ffffff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        marginBottom: isMobileScreen ? '14px' : '24px',
        boxShadow: '0 4px 16px rgba(13,148,136,0.2)',
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobileScreen ? '10px' : '16px' }}>
          <div style={{
            width: isMobileScreen ? '44px' : '64px',
            height: isMobileScreen ? '44px' : '64px',
            borderRadius: '50%',
            background: '#ffffff',
            color: '#0d9488',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: isMobileScreen ? '22px' : '32px',
            fontWeight: '800',
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            flexShrink: 0
          }}>
            🏢
          </div>
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: isMobileScreen ? '17px' : '22px', fontWeight: '800', color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              {currentBranch?.name ? (currentBranch.name.startsWith('فرع') ? currentBranch.name : `فرع ${currentBranch.name}`) : 'الفرع الرئيسي'}
            </h2>
            <p style={{ margin: 0, opacity: 0.95, fontSize: isMobileScreen ? '12px' : '13.5px', fontWeight: '500', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span>🏷️ كود الفرع: <strong>{currentBranch?.branchCode || currentBranch?.code || currentBranch?.id || '—'}</strong></span>
              <span>•</span>
              <span>👤 مدير الفرع: <strong>{managerEmp && managerEmp.id !== 'none' ? (managerEmp.name || getEmpDisplayName(managerEmp)) : 'لا يوجد مدير معين (مباشر للإدارة)'}</strong></span>
              {currentBranch?.address && (
                <>
                  <span>•</span>
                  <span>📍 {currentBranch.address}</span>
                </>
              )}
              {(currentBranch?.phone || currentBranch?.phones?.[0]?.number) && (
                <>
                  <span>•</span>
                  <span>📞 {currentBranch.phone || currentBranch.phones?.[0]?.number}</span>
                </>
              )}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: isMobileScreen ? '8px' : '12px', flexWrap: 'wrap', alignItems: 'center', width: isMobileScreen ? '100%' : 'auto' }}>
          {/* زر تبديل مسارات العمل والمنظومات المعتمدة لمدير الفرع */}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('app:open-workspace-switcher', { detail: { user: managerEmp } }))}
            style={{
              background: 'rgba(255, 255, 255, 0.2)',
              color: '#ffffff',
              border: '1.5px solid rgba(255, 255, 255, 0.5)',
              borderRadius: '10px',
              padding: isMobileScreen ? '7px 12px' : '8px 16px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              fontWeight: 800,
              fontSize: isMobileScreen ? '12px' : '13px',
              boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
              transition: 'all 0.15s ease'
            }}
            title="التبديل بين صفحاتك المعتمدة (بوابة الموظف، الإدارة العليا، النواقص، الحسابات)"
          >
            <span style={{ fontSize: '15px' }}>🔄</span>
            <span>تبديل صفحتي</span>
          </button>

          {/* زر التوجه لمركز واتساب وتوجيهات الفرع (بديل زر الأندرويد الذي تم حذفه بناءً على الطلب) */}
          <button
            type="button"
            onClick={() => setActiveTab('branch-whatsapp')}
            style={{
              background: 'linear-gradient(135deg, #10b981, #059669)',
              color: '#ffffff',
              border: '1px solid rgba(255,255,255,0.3)',
              borderRadius: '10px',
              padding: isMobileScreen ? '7px 12px' : '8px 16px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              fontWeight: 800,
              fontSize: isMobileScreen ? '12px' : '13px',
              boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
              transition: 'all 0.15s ease'
            }}
            title="فتح مركز مراسلات وتوجيهات الواتساب لموظفي الفرع"
          >
            <span style={{ fontSize: '15px' }}>💬</span>
            <span>واتساب وتوجيهات الفرع</span>
          </button>
          <div style={{ flex: isMobileScreen ? 1 : 'none', background: 'rgba(255,255,255,0.15)', padding: isMobileScreen ? '6px 10px' : '8px 16px', borderRadius: '10px', textAlign: 'center' }}>
            <span style={{ fontSize: '11px', display: 'block', opacity: 0.85 }}>عدد موظفي الفرع</span>
            <span style={{ fontSize: isMobileScreen ? '15px' : '18px', fontWeight: '800' }}>{branchEmployees.length} موظف</span>
          </div>
          <div style={{ flex: isMobileScreen ? 1 : 'none', background: 'rgba(255,255,255,0.15)', padding: isMobileScreen ? '6px 10px' : '8px 16px', borderRadius: '10px', textAlign: 'center' }}>
            <span style={{ fontSize: '11px', display: 'block', opacity: 0.85 }}>طلبات تنتظر الاعتماد</span>
            <span style={{ fontSize: isMobileScreen ? '15px' : '18px', fontWeight: '800' }}>
              {branchRequests.filter((r) => {
                if (r.submittedByBranchManager || r.createdRole === 'branch' || r.createdRole === 'branch_manager') return false;
                if (r.branchApproved || r.branchApprovalStatus === 'approved' || r.branchApprovalStatus === 'rejected') return false;
                if (r.status === 'pending_admin' || r.status === 'approved' || r.status === 'rejected' || r.status === 'cancelled') return false;
                return r.status === 'pending';
              }).length}
            </span>
          </div>
        </div>
      </div>

      {/* Date Range & Month Filter Bar */}
      {renderDateFilterBar()}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 1. DASHBOARD TAB ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'dashboard' && (
        <div className="fade-in" style={{ display: 'flex', flexDirection: 'column', gap: isMobileScreen ? '16px' : '24px' }}>

          {/* Quick Actions Bar */}
          <div className="card settings-card" style={{ padding: isMobileScreen ? '12px 14px' : '16px 20px', background: 'linear-gradient(135deg, #f0fdf4, #e6f7f5)', border: '1px solid #99f6e4', borderRadius: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h4 style={{ margin: '0 0 2px', fontSize: isMobileScreen ? '14px' : '15px', color: '#0f766e', fontWeight: '800' }}>
                ⚡ الإجراءات والطلبات السريعة لمدير الفرع
              </h4>
              <p style={{ margin: 0, fontSize: isMobileScreen ? '11.5px' : '12.5px', color: '#115e59' }}>
                رفع طلبات البصمات اليدوية، المكافآت، والإجازات مباشرة للاعتماد من الإدارة العليا
              </p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: isMobileScreen ? 'repeat(auto-fit, minmax(130px, 1fr))' : 'repeat(auto-fit, minmax(140px, auto))', gap: '8px', width: isMobileScreen ? '100%' : 'auto' }}>
              <button
                className="btn btn-start"
                style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: 'linear-gradient(135deg, #059669, #10b981)', fontWeight: 800 }}
                onClick={() => setActiveTab('branch-whatsapp')}
                title="فتح مركز مراسلات وتوجيهات الواتساب لموظفي الفرع"
              >
                💬 توجيهات الواتساب
              </button>
              <button
                className="btn btn-start"
                style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: '#0d9488' }}
                onClick={() => setShowManualPunchModal(true)}
              >
                🖐️ طلب بصمة يدوي
              </button>
              <button
                className="btn btn-start"
                style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: 'linear-gradient(135deg, #16a34a, #7c3aed)', fontWeight: 800 }}
                onClick={() => openBranchAdjustmentModal('bonus')}
                title="فتح نافذة منبثقة لتقديم طلب مكافأة أو خصم بالفرع (أيام / ساعات / مبلغ ثابت)"
              >
                🎁⚖️ طلب مكافأة / خصم
              </button>
              <button
                className="btn btn-start"
                style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: '#0284c7' }}
                onClick={() => setShowLeaveModal(true)}
              >
                🏖️ طلب إجازة لموظف
              </button>
              <button
                className="btn btn-start"
                style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: '#0369a1', fontWeight: 800 }}
                onClick={() => setShowRecruitmentModal(true)}
              >
                👥 طلب احتياج توظيف
              </button>
              <button
                className="btn btn-start"
                style={{
                  padding: isMobileScreen ? '8px 10px' : '8px 16px',
                  fontSize: isMobileScreen ? '12px' : '13px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  background: 'linear-gradient(135deg, #e11d48, #be123c)',
                  fontWeight: 800,
                  boxShadow: '0 2px 8px rgba(225, 29, 72, 0.35)',
                  border: '1px solid rgba(255,255,255,0.2)'
                }}
                onClick={() => setShowEmergencyCoverModal(true)}
                title="طلب تغطية فورية أو استدعاء موظف بديل / متنقل لتغطية عجز أو طوارئ بالفرع"
              >
                🚨 طلب تغطية طوارئ
              </button>
              {Boolean(state?.branchSalesSettings?.allowBranchManagersEntry) && (
                <button
                  className="btn btn-start"
                  style={{ padding: isMobileScreen ? '8px 10px' : '8px 16px', fontSize: isMobileScreen ? '12px' : '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', background: '#0f766e' }}
                  onClick={() => setShowBranchSalesModal(true)}
                >
                  📈 تسجيل مبيعات الفرع اليومية
                </button>
              )}
            </div>
          </div>

          {/* Branch Operations KPI Metrics Bar */}
          {(() => {
            const todayStrVal = getRealTodayStr();
            const cIdStr = String(currentBranch?.id || '');
            const totalBranchStaff = branchEmployees.length;
            const activeStaffCount = branchEmployees.filter(emp => {
              const s = getEmployeeLiveActiveShift(emp, state);
              return s && !s.isOnBreak && !s.isPaused && (String(s.branchId || emp.branchId) === cIdStr);
            }).length;
            const breakStaffCount = branchEmployees.filter(emp => {
              const s = getEmployeeLiveActiveShift(emp, state);
              return s && (s.isOnBreak || s.isPaused) && (String(s.branchId || emp.branchId) === cIdStr);
            }).length;
            const pendingBranchReqsCount = branchReqStats.pending;

            return (
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobileScreen ? 'repeat(2, 1fr)' : 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px'
              }}>
                <div className="fluent-card" style={{ padding: '14px 16px', borderTop: '3px solid #16a34a' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--muted)' }}>حاضرون على رأس العمل</span>
                    <span className="status-pulse-dot online" />
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: '#16a34a', marginTop: '6px' }}>
                    {activeStaffCount} <span style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 500 }}>/ {totalBranchStaff}</span>
                  </div>
                </div>

                <div className="fluent-card" style={{ padding: '14px 16px', borderTop: '3px solid #f59e0b' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--muted)' }}>في فترة استراحة (بريك)</span>
                    <span className="status-pulse-dot syncing" />
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: '#d97706', marginTop: '6px' }}>
                    {breakStaffCount}
                  </div>
                </div>

                <div className="fluent-card" style={{ padding: '14px 16px', borderTop: '3px solid #0284c7' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--muted)' }}>طلبات معلقة للفرع</span>
                    <span style={{ fontSize: '14px' }}>📋</span>
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: '#0284c7', marginTop: '6px' }}>
                    {pendingBranchReqsCount}
                  </div>
                </div>

                <div className="fluent-card" style={{ padding: '14px 16px', borderTop: '3px solid #0d9488' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--muted)' }}>إجمالي موظفي الفرع</span>
                    <span style={{ fontSize: '14px' }}>👥</span>
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text)', marginTop: '6px' }}>
                    {totalBranchStaff}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Branch Employees Live Punch Status Grid */}
          <div className="fluent-card" style={{ padding: isMobileScreen ? '14px' : '20px' }}>
            <h3 style={{ margin: '0 0 14px', fontSize: isMobileScreen ? '15px' : '16px', color: 'var(--text)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              👥 رادار الحضور وتتبع البصمة الحية لموظفي الفرع اليوم
            </h3>

            {branchEmployees.length === 0 ? (
              <p style={{ color: 'var(--muted)', textAlign: 'center', padding: '20px' }}>لا يوجد موظفين مسجلين بهذا الفرع حتى الآن.</p>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: isMobileScreen ? '1fr' : 'repeat(auto-fill, minmax(260px, 1fr))', gap: isMobileScreen ? '10px' : '14px' }}>
                {branchEmployees.filter(Boolean).map((emp) => {
                  if (!emp || !emp.id) return null;
                  const activeShift = getEmployeeLiveActiveShift(emp, state);
                  const cIdStr = String(currentBranch?.id || '');
                  const activeInThisBranch = activeShift && (String(activeShift.branchId || emp.branchId) === cIdStr);
                  const activeInOtherBranch = activeShift && !activeInThisBranch;

                  const todayStrVal = getRealTodayStr();
                  const isNightShift = Boolean(activeShift && activeShift.date && activeShift.date < todayStrVal);
                  const todayShiftsInThisBranch = (state.shifts || []).filter(
                    (s) => s && String(s.employeeId) === String(emp.id) && s.date === todayStrVal && (String(s.branchId || emp.branchId) === cIdStr)
                  );
                  const approvedLeaveObj = getEmployeeCurrentApprovedLeave(emp, todayStrVal, state, cIdStr);
                  const onLeaveToday = Boolean(approvedLeaveObj);

                  const daySched = getEmployeeDaySchedule(emp.id, todayStrVal, state);
                  const isOffToday = daySched && (daySched.type === 'off' || daySched.isOff);
                  const isSwappedToday = daySched?.isSwapped;

                  let statusLabel = '🔴 لم يبصم بهذا الفرع / خارج الوردية';
                  let statusBg = 'rgba(239, 68, 68, 0.08)';
                  let statusColor = '#dc2626';
                  let statusDotClass = 'offline';

                  if (activeInThisBranch) {
                    if (activeShift.isOnBreak || activeShift.isPaused) {
                      const pauseStartEpoch = Number(activeShift.pauseStartEpoch) || 0;
                      const breakMins = pauseStartEpoch ? Math.floor((Date.now() - pauseStartEpoch) / 60000) : 0;
                      const isOverdueBreak = breakMins >= 60;
                      const breakTime = getActiveBreakStr ? getActiveBreakStr(activeShift) : (breakMins > 0 ? `${breakMins} دقيقة` : '');

                      if (isOverdueBreak) {
                        statusLabel = `⚠️ استراحة مفتوحة تجاوزت 60 دقيقة (${breakMins} د) - نسيان عودة محتمل!`;
                        statusBg = 'rgba(239, 68, 68, 0.15)';
                        statusColor = '#dc2626';
                        statusDotClass = 'offline';
                      } else {
                        statusLabel = isNightShift ? `☕ في استراحة (وردية ليلية 🌙) ${breakTime ? `(${breakTime})` : ''}` : `☕ في استراحة ${breakTime ? `(${breakTime})` : ''}`;
                        statusBg = 'rgba(245, 158, 11, 0.12)';
                        statusColor = '#d97706';
                        statusDotClass = 'syncing';
                      }
                    } else {
                      const workTime = getActiveElapsedStr ? getActiveElapsedStr(activeShift) : '';
                      statusLabel = isNightShift ? `🟢 على رأس العمل (وردية ليلية 🌙 بدأت ${activeShift.timeIn}) ${workTime ? `(${workTime})` : ''}` : `🟢 على رأس العمل ${workTime ? `(${workTime})` : ''}`;
                      statusBg = 'rgba(34, 197, 94, 0.1)';
                      statusColor = '#16a34a';
                      statusDotClass = 'online';
                    }
                  } else if (activeInOtherBranch) {
                    const otherBranch = (state.branches || []).find((b) => b && String(b.id) === String(activeShift.branchId));
                    statusLabel = `🏢 في وردية ${isNightShift ? 'ليلية 🌙 ' : ''}بفرع آخر (${otherBranch ? otherBranch.name : 'فرع آخر'})`;
                    statusBg = 'var(--surface-muted)';
                    statusColor = 'var(--muted)';
                  } else if (todayShiftsInThisBranch.length > 0) {
                    const lastShift = todayShiftsInThisBranch[todayShiftsInThisBranch.length - 1];
                    const totalHrs = todayShiftsInThisBranch.reduce((acc, s) => acc + (s.hours || 0), 0);
                    const checkoutText = lastShift?.timeOut && lastShift.timeOut !== '—' ? ` (انصراف: ${lastShift.timeOut})` : '';
                    statusLabel = `✔️ أنهى ورديته بهذا الفرع${checkoutText} [${totalHrs.toFixed(2)} س]`;
                    statusBg = 'rgba(14, 165, 233, 0.08)';
                    statusColor = '#0369a1';
                    statusDotClass = 'offline';
                  } else if (onLeaveToday) {
                    const leaveBadgeInfo = getLeaveTypeBadgeInfo(approvedLeaveObj);
                    statusLabel = `${leaveBadgeInfo.icon} في إجازة معتمدة (${leaveBadgeInfo.shortLabel})`;
                    statusBg = leaveBadgeInfo.bg || 'rgba(34, 197, 94, 0.08)';
                    statusColor = leaveBadgeInfo.color || '#16a34a';
                  } else if (isSwappedToday && isOffToday) {
                    statusLabel = `🔄 🛋️ راحة متبدلة مع ${daySched.swappedWithName || 'الزميل'}`;
                    statusBg = 'rgba(245, 158, 11, 0.1)';
                    statusColor = '#b45309';
                  } else if (isOffToday) {
                    statusLabel = '🛋️ راحة أسبوعية (OFF)';
                    statusBg = 'var(--surface-muted)';
                    statusColor = 'var(--muted)';
                  } else if (isSwappedToday) {
                    statusLabel = `🔄 وردية متبدلة لتغطية ${daySched.swappedWithName || 'الزميل'} (${daySched.start} - ${daySched.end})`;
                    statusBg = 'rgba(245, 158, 11, 0.1)';
                    statusColor = '#b45309';
                  }

                  return (
                    <div
                      key={emp.id}
                      className="fluent-card"
                      style={{
                        padding: isMobileScreen ? '12px' : '16px',
                        cursor: 'pointer'
                      }}
                      onClick={() => {
                        setSelectedPunchEmpId(emp.id);
                        setActiveTab('emp-punches');
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', overflow: 'hidden' }}>
                          <div style={{ width: '38px', height: '38px', borderRadius: '50%', background: 'var(--primary-light)', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '15px', flexShrink: 0 }}>
                            {emp.name.charAt(0)}
                          </div>
                          <div style={{ overflow: 'hidden' }}>
                            <h4 style={{ margin: 0, fontSize: '13.5px', fontWeight: '700', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--text)' }}>{emp.name}</h4>
                            <span style={{ fontSize: '11px', color: 'var(--muted)' }}>{emp.jobTitle} (كود: {emp.code})</span>
                          </div>
                        </div>
                        {statusDotClass && <span className={`status-pulse-dot ${statusDotClass}`} />}
                      </div>
                      <div style={{ background: statusBg, color: statusColor, padding: '6px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: '700', textAlign: 'center' }}>
                        {statusLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Branch Requests Summary Card */}
          <div className="card settings-card" style={{ padding: isMobileScreen ? '14px' : '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: isMobileScreen ? '15px' : '16px', color: '#1e293b' }}>📋 طلبات موظفي الفرع وحالتها لدى الإدارة العليا</h3>
              <button className="btn btn-start" onClick={() => setActiveTab('requests')} style={{ fontSize: '12px', padding: '5px 12px' }}>
                انتقال للطلبات ➔
              </button>
            </div>

            {isMobileScreen ? (
              /* Mobile Requests Card View */
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {branchRequests.length === 0 ? (
                  <p style={{ color: 'var(--muted)', textAlign: 'center', padding: '16px', fontSize: '13px' }}>لا توجد طلبات مسجلة لموظفي هذا الفرع.</p>
                ) : (
                  branchRequests.slice(0, 5).map((r) => (
                    <div key={r.id} style={{ border: '1px solid var(--border)', borderRadius: '10px', padding: '12px', background: 'var(--surface-muted)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <span style={{ fontWeight: '800', fontSize: '13px' }}>{r.employeeName || 'موظف'}</span>
                        <span>{getFormattedRequestBadge(r.type, r.leaveType, r.targetAction)}</span>
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text)', marginBottom: '8px', lineHeight: 1.4 }}>
                        {r.reason || r.details || '—'}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px' }}>
                        <span>مدير الفرع: {getArabicBranchApprovalBadge(r.branchApproved, r.status)}</span>
                        <span>الإدارة: {getArabicStatusBadge(r.status, r.adminApproved, r.branchApproved)}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              /* Desktop Table View */
              <div className="table-responsive">
                <table className="bylaws-table">
                  <thead>
                    <tr>
                      <th>الموظف</th>
                      <th>نوع الطلب</th>
                      <th>التفاصيل / البيان</th>
                      <th>موافقة مدير الفرع</th>
                      <th>حالة الإدارة العليا</th>
                    </tr>
                  </thead>
                  <tbody>
                    {branchRequests.length === 0 ? (
                      <tr>
                        <td colSpan="5" style={{ textAlign: 'center', color: 'var(--muted)', padding: '20px' }}>لا توجد طلبات مسجلة لموظفي هذا الفرع.</td>
                      </tr>
                    ) : (
                      branchRequests.slice(0, 5).map((r) => (
                        <tr key={r.id}>
                          <td style={{ fontWeight: '700' }}>{r.employeeName || 'موظف'}</td>
                          <td>{getFormattedRequestBadge(r.type, r.leaveType, r.targetAction)}</td>
                          <td style={{ fontSize: '13px' }}>{r.reason || r.details || '—'}</td>
                          <td>{getArabicBranchApprovalBadge(r.branchApproved, r.status)}</td>
                          <td>{getArabicStatusBadge(r.status, r.adminApproved, r.branchApproved)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Branch Directives Quick Widget */}
          {(() => {
            const bDirectives = (state.branchDirectives || []).filter(d => String(d.branchId) === String(currentBranch?.id));
            const activeCount = bDirectives.filter(d => d.status !== 'archived').length;
            const urgentCount = bDirectives.filter(d => d.status !== 'archived' && d.priority === 'urgent').length;
            return (
              <div className="card settings-card" style={{
                padding: isMobileScreen ? '14px' : '20px',
                background: 'linear-gradient(135deg, rgba(37, 99, 235, 0.04), rgba(59, 130, 246, 0.02))',
                border: '1px solid rgba(37, 99, 235, 0.2)',
                borderRadius: '16px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '26px' }}>📢</span>
                    <div>
                      <h3 style={{ margin: 0, fontSize: isMobileScreen ? '15px' : '16px', color: '#1e293b' }}>
                        تعليمات وتوجيهات مدير الفرع (لكشك البصمة)
                      </h3>
                      <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                        {activeCount > 0
                          ? `يوجد حالياً ${activeCount} توجيه نشط لموظفي الفرع (${urgentCount} عاجل) تظهر عند وضع الكود بالكشك.`
                          : 'لا توجد تعليمات نشطة حالياً. يمكنك إصدار توجيهات لموظفي فرعك في أي وقت.'}
                      </p>
                    </div>
                  </div>
                  <button
                    className="btn btn-start"
                    onClick={() => setActiveTab('branch-directives')}
                    style={{ fontSize: '12.5px', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <span>إدارة وبث التعليمات ➔</span>
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 2. REQUESTS TAB ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'requests' && (
        <div className="card settings-card fade-in" style={{ padding: isMobileScreen ? '14px' : '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: isMobileScreen ? '15.5px' : '18px', color: '#1e293b', fontWeight: 900 }}>
                {BRANCH_REQUEST_TITLES[branchReqTypeFilter]?.title || `📋 إدارة طلبات ${branchReqTypeFilter}`}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: isMobileScreen ? '11.5px' : '13px', color: 'var(--muted)' }}>
                {BRANCH_REQUEST_TITLES[branchReqTypeFilter]?.desc || 'معاينة واعتماد طلبات موظفي الفرع المحددة'}
              </p>
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', width: isMobileScreen ? '100%' : 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: isMobileScreen ? 1 : 'none' }}>
                <label style={{ fontSize: '12px', fontWeight: 'bold' }}>⚡ الحالة:</label>
                <select
                  value={branchReqStatusFilter}
                  onChange={(e) => setBranchReqStatusFilter(e.target.value)}
                  style={{ flex: isMobileScreen ? 1 : 'none', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px', fontWeight: 'bold' }}
                >
                  <option value="all">-- جميع الحالات ({branchReqStats.total}) --</option>
                  <option value="pending">⏳ طلبات قيد الاعتماد ({branchReqStats.pending})</option>
                  <option value="approved">✅ طلبات تم اعتمادها ({branchReqStats.approved})</option>
                  <option value="rejected">❌ طلبات مرفوضة ({branchReqStats.rejected})</option>
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: isMobileScreen ? 1 : 'none' }}>
                <label style={{ fontSize: '12px', fontWeight: 'bold' }}>👤 الموظف:</label>
                <select
                  value={branchReqEmpFilter}
                  onChange={(e) => setBranchReqEmpFilter(e.target.value)}
                  style={{ flex: isMobileScreen ? 1 : 'none', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                >
                  <option value="all">-- جميع موظفي الفرع --</option>
                  {branchEmployees.map((e) => (
                    <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <label style={{ fontSize: '12px', fontWeight: 'bold' }}>📅 التاريخ:</label>
                <input
                  type="date"
                  value={branchReqDateFilter}
                  onChange={(e) => setBranchReqDateFilter(e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }}
                />
                {branchReqDateFilter && (
                  <button className="btn btn-ghost" style={{ padding: '2px 6px', fontSize: '11px', color: 'var(--danger)' }} onClick={() => setBranchReqDateFilter('')}>✕</button>
                )}
              </div>
            </div>
          </div>

          {/* Horizontal Scrollable Request Type Pills Bar */}
          <div style={{
            display: 'flex',
            gap: '6px',
            overflowX: 'auto',
            paddingBottom: '8px',
            marginBottom: '14px',
            scrollbarWidth: 'thin'
          }}>
            {[
              { id: 'all', label: 'كافة الطلبات', icon: '📋', count: branchReqTypeStats.all },
              { id: 'leave', label: 'الإجازات', icon: '🏖️', count: branchReqTypeStats.leave },
              { id: 'schedule_deviation', label: 'عدم الالتزام', icon: '⚠️', count: branchReqTypeStats.schedule_deviation },
              { id: 'manual_punch', label: 'بصمة يدوي', icon: '🖐️', count: branchReqTypeStats.manual_punch },
              { id: 'overtime', label: 'إضافي', icon: '⭐', count: branchReqTypeStats.overtime },
              { id: 'permission', label: 'أذونات', icon: '⏰', count: branchReqTypeStats.permission },
              { id: 'swap', label: 'تبديل ورديات', icon: '🔄', count: branchReqTypeStats.swap },
              { id: 'shift_adjustment', label: 'تعديل مواعيد', icon: '⏱️', count: branchReqTypeStats.shift_adjustment },
              { id: 'roster_edit', label: 'تعديل جداول', icon: '📅', count: branchReqTypeStats.roster_edit },
              { id: 'comp_off', label: 'بدل راحة', icon: '🛋️', count: branchReqTypeStats.comp_off }
            ].map((t) => {
              const isActive = branchReqTypeFilter === t.id || (t.id === 'comp_off' && branchReqTypeFilter === 'comp_offs');
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setBranchReqTypeFilter(t.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: isActive ? '1.5px solid #0d9488' : '1px solid var(--border)',
                    background: isActive ? '#ccfbf1' : 'var(--surface-muted)',
                    color: isActive ? '#0f766e' : 'var(--text)',
                    fontSize: '12px',
                    fontWeight: isActive ? 800 : 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <span>{t.icon}</span>
                  <span>{t.label}</span>
                  {t.count > 0 && (
                    <span style={{
                      background: isActive ? '#0d9488' : 'rgba(0,0,0,0.06)',
                      color: isActive ? '#ffffff' : 'var(--muted)',
                      padding: '1px 6px',
                      borderRadius: '10px',
                      fontSize: '10.5px',
                      fontWeight: 700
                    }}>
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Quick Filter Status Tabs / Pills with count badges */}
          <div style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            marginBottom: '16px',
            padding: '5px',
            background: 'var(--surface-muted, #f8fafc)',
            borderRadius: '12px',
            border: '1px solid var(--border)'
          }}>
            <button
              type="button"
              className="btn"
              onClick={() => setBranchReqStatusFilter('all')}
              style={{
                flex: isMobileScreen ? '1 1 45%' : 'none',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: branchReqStatusFilter === 'all' ? 800 : 600,
                background: branchReqStatusFilter === 'all' ? '#0d9488' : 'transparent',
                color: branchReqStatusFilter === 'all' ? '#ffffff' : 'var(--text)',
                border: 'none',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                boxShadow: branchReqStatusFilter === 'all' ? '0 2px 6px rgba(13,148,136,0.3)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <span>🔘 الكل</span>
              <span style={{
                background: branchReqStatusFilter === 'all' ? 'rgba(255,255,255,0.25)' : 'var(--surface, #ffffff)',
                color: branchReqStatusFilter === 'all' ? '#ffffff' : 'var(--muted)',
                padding: '1px 7px',
                borderRadius: '10px',
                fontSize: '11px',
                fontWeight: 700
              }}>
                {branchReqStats.total}
              </span>
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => setBranchReqStatusFilter('pending')}
              style={{
                flex: isMobileScreen ? '1 1 45%' : 'none',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: branchReqStatusFilter === 'pending' ? 800 : 600,
                background: branchReqStatusFilter === 'pending' ? '#d97706' : 'transparent',
                color: branchReqStatusFilter === 'pending' ? '#ffffff' : 'var(--text)',
                border: 'none',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                boxShadow: branchReqStatusFilter === 'pending' ? '0 2px 6px rgba(217,119,6,0.3)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <span>⏳ طلبات قيد الاعتماد</span>
              <span style={{
                background: branchReqStatusFilter === 'pending' ? 'rgba(255,255,255,0.25)' : 'rgba(217, 119, 6, 0.15)',
                color: branchReqStatusFilter === 'pending' ? '#ffffff' : '#b45309',
                padding: '1px 7px',
                borderRadius: '10px',
                fontSize: '11px',
                fontWeight: 700
              }}>
                {branchReqStats.pending}
              </span>
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => setBranchReqStatusFilter('approved')}
              style={{
                flex: isMobileScreen ? '1 1 45%' : 'none',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: branchReqStatusFilter === 'approved' ? 800 : 600,
                background: branchReqStatusFilter === 'approved' ? '#16a34a' : 'transparent',
                color: branchReqStatusFilter === 'approved' ? '#ffffff' : 'var(--text)',
                border: 'none',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                boxShadow: branchReqStatusFilter === 'approved' ? '0 2px 6px rgba(22,163,74,0.3)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <span>✅ طلبات تم اعتمادها</span>
              <span style={{
                background: branchReqStatusFilter === 'approved' ? 'rgba(255,255,255,0.25)' : 'rgba(22, 163, 74, 0.15)',
                color: branchReqStatusFilter === 'approved' ? '#ffffff' : '#15803d',
                padding: '1px 7px',
                borderRadius: '10px',
                fontSize: '11px',
                fontWeight: 700
              }}>
                {branchReqStats.approved}
              </span>
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => setBranchReqStatusFilter('rejected')}
              style={{
                flex: isMobileScreen ? '1 1 45%' : 'none',
                padding: '6px 14px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: branchReqStatusFilter === 'rejected' ? 800 : 600,
                background: branchReqStatusFilter === 'rejected' ? '#dc2626' : 'transparent',
                color: branchReqStatusFilter === 'rejected' ? '#ffffff' : 'var(--text)',
                border: 'none',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                boxShadow: branchReqStatusFilter === 'rejected' ? '0 2px 6px rgba(220,38,38,0.3)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <span>❌ طلبات مرفوضة</span>
              <span style={{
                background: branchReqStatusFilter === 'rejected' ? 'rgba(255,255,255,0.25)' : 'rgba(220, 38, 38, 0.15)',
                color: branchReqStatusFilter === 'rejected' ? '#ffffff' : '#b91c1c',
                padding: '1px 7px',
                borderRadius: '10px',
                fontSize: '11px',
                fontWeight: 700
              }}>
                {branchReqStats.rejected}
              </span>
            </button>
          </div>

          {isMobileScreen ? (
            /* Mobile Request Approval Cards View */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {filteredBranchRequests.length === 0 ? (
                <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px', fontSize: '13px' }}>
                  لا توجد طلبات لموظفي الفرع تطابق خيارات البحث.
                </p>
              ) : (
                filteredBranchRequests.map((r) => (
                  <div key={r.id} style={{
                    border: '1px solid var(--border)',
                    borderRadius: '12px',
                    padding: '14px',
                    background: 'var(--surface)',
                    boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                  }}>
                    {/* Header */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                      <div>
                        <h4 style={{ margin: 0, fontSize: '14px', fontWeight: '800' }}>{r.employeeName || 'موظف'}</h4>
                        <span style={{ fontSize: '11px', color: 'var(--muted)' }}>📅 {r.createdAt ? r.createdAt.slice(0, 10) : r.startDate || '—'}</span>
                      </div>
                      <div>
                        {getFormattedRequestBadge(r.type, r.leaveType, r.targetAction)}
                      </div>
                    </div>

                    {/* Reason / Details */}
                    {(r.reason || r.details) && (
                      <div style={{ background: 'var(--surface-muted)', padding: '8px 10px', borderRadius: '8px', fontSize: '12px', color: 'var(--text)', marginBottom: '10px', lineHeight: 1.35 }}>
                        {r.reason || r.details}
                      </div>
                    )}

                    {/* Status Badges */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '10px', fontSize: '11.5px' }}>
                      <div>
                        <span style={{ color: 'var(--muted)', display: 'block', fontSize: '10px' }}>موافقتك (مدير الفرع):</span>
                        {getArabicBranchApprovalBadge(r.branchApproved, r.status, r)}
                      </div>
                      <div>
                        <span style={{ color: 'var(--muted)', display: 'block', fontSize: '10px' }}>حالة الإدارة العليا:</span>
                        {getArabicStatusBadge(r.status, r.adminApproved, r.branchApproved, r)}
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div style={{ display: 'flex', gap: '6px', borderTop: '1px solid var(--border-light, #f1f5f9)', paddingTop: '10px' }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ flex: 1, padding: '7px 0', fontSize: '12px', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                        onClick={() => setPreviewModalReq(r)}
                      >
                        <span>👁️</span>
                        <span>معاينة</span>
                      </button>
                      {!(r.branchApproved || r.branchRejected || r.status === 'approved' || r.status === 'paid' || r.status === 'partial' || r.adminApproved || r.status === 'rejected' || r.status === 'cancelled') && (
                        <>
                          <button
                            type="button"
                            className="btn btn-start"
                            style={{ flex: 1.2, padding: '7px 0', fontSize: '12px', background: '#16a34a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                            onClick={() => handleManagerApproveRequest(r.id)}
                          >
                            <span>✓</span>
                            <span>موافقة</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ flex: 1, padding: '7px 0', fontSize: '12px', color: 'var(--danger)', border: '1px solid var(--danger)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                            onClick={() => handleManagerRejectRequest(r.id)}
                          >
                            <span>✕</span>
                            <span>رفض</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            /* Desktop Requests Table View */
            <div className="table-responsive">
              <table className="bylaws-table">
                <thead>
                  <tr>
                    <th>التاريخ</th>
                    <th>الموظف</th>
                    <th>نوع الطلب</th>
                    <th>موافقتك (مدير الفرع)</th>
                    <th>حالة الإدارة العليا</th>
                    <th>الإجراءات والمعاينة</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBranchRequests.length === 0 ? (
                    <tr>
                      <td colSpan="6" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>
                        لا توجد طلبات لموظفي الفرع تطابق خيارات البحث.
                      </td>
                    </tr>
                  ) : (
                    filteredBranchRequests.map((r) => (
                      <tr key={r.id}>
                        <td style={{ fontSize: '12.5px' }}>{r.createdAt ? r.createdAt.slice(0, 10) : r.startDate || '—'}</td>
                        <td style={{ fontWeight: '700' }}>{r.employeeName || 'موظف'}</td>
                        <td>{getFormattedRequestBadge(r.type, r.leaveType, r.targetAction)}</td>
                        <td>{getArabicBranchApprovalBadge(r.branchApproved, r.status, r)}</td>
                        <td>{getArabicStatusBadge(r.status, r.adminApproved, r.branchApproved, r)}</td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '4px 10px', fontSize: '12px', border: '1px solid var(--border)' }}
                              onClick={() => setPreviewModalReq(r)}
                            >
                              👁️ معاينة الطلب
                            </button>
                            {!(r.branchApproved || r.branchRejected || r.status === 'approved' || r.status === 'paid' || r.status === 'partial' || r.adminApproved || r.status === 'rejected' || r.status === 'cancelled') && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-start"
                                  style={{ padding: '4px 10px', fontSize: '12px' }}
                                  onClick={() => handleManagerApproveRequest(r.id)}
                                >
                                  ✓ موافقة
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ padding: '4px 10px', fontSize: '12px', color: 'var(--danger)' }}
                                  onClick={() => handleManagerRejectRequest(r.id)}
                                >
                                  ✕ رفض
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Request Details & Preview Modal for Branch Manager ── */}
      {previewModalReq && (() => {
        const empObj = (state.employees || []).find(e => e && String(e.id) === String(previewModalReq.employeeId));
        const branchObj = (state.branches || []).find(b => b && b.id === (previewModalReq.branchId || empObj?.branchId));
        const targetEmpObj = (state.employees || []).find(e => e && String(e.id) === String(previewModalReq.targetEmpId || previewModalReq.targetEmployeeId || previewModalReq.peerEmployeeId));

        const formatCleanDate = (dateVal) => {
          if (!dateVal) return '—';
          return String(dateVal).split('T')[0];
        };

        const getResolvedLeaveTypeLabel = (req) => {
          const raw = String(req?.leaveType || req?.type || '').trim().toLowerCase();
          if (raw === 'annual' || raw === 'annual_leave') return 'إجازة سنوية اعتيادية';
          if (raw === 'casual' || raw === 'casual_leave') return 'إجازة عارضة';
          if (raw === 'sick' || raw === 'sick_leave') return 'إجازة مرضية';
          if (raw === 'unpaid' || raw === 'unpaid_leave') return 'إجازة بدون أجر';
          if (raw === 'marriage') return 'إجازة زواج';
          if (raw === 'maternity') return 'إجازة وضع';
          if (raw === 'paternity') return 'إجازة رعاية طفل / أبوة';
          if (raw === 'bereavement') return 'إجازة وفاة';
          if (raw === 'comp_off' || raw === 'leave_comp_off') return 'إجازة بدل راحة (Comp-Off)';
          if (raw === 'weekly_rest') return 'راحة أسبوعية';
          if (raw.includes('رسمي') || raw.includes('official') || String(req?.details || '').includes('إجازة رسمية')) return 'إجازة رسمية';
          return req?.leaveTypeLabel || req?.typeLabel || 'إجازة اعتيادية';
        };

        const calculateLeaveDays = () => {
          if (previewModalReq.startDate && previewModalReq.endDate) {
            return calculateInclusiveLeaveDays(previewModalReq.startDate, previewModalReq.endDate);
          }
          if (previewModalReq.daysCount) return parseFloat(previewModalReq.daysCount);
          if (previewModalReq.days) return parseFloat(previewModalReq.days);
          return 1;
        };

        const cleanReqType = String(previewModalReq.type || previewModalReq.requestType || '').trim().toLowerCase();
        const cleanLeaveType = String(previewModalReq.leaveType || '').trim().toLowerCase();
        const isLeave = Boolean(
          cleanReqType === 'leave' ||
          cleanReqType === 'leave_request' ||
          cleanReqType.includes('leave') ||
          ['annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'weekly_rest'].includes(cleanReqType) ||
          cleanLeaveType ||
          previewModalReq.leaveType !== undefined ||
          String(previewModalReq.id || '').startsWith('req_leave_') ||
          (previewModalReq.startDate && previewModalReq.endDate && (previewModalReq.daysCount || previewModalReq.days) && !previewModalReq.permType && !previewModalReq.loanType)
        );
        const isLoan = ['loan', 'advance', 'meds', 'credit_medicine'].includes(previewModalReq.type);
        const isPermission = previewModalReq.type === 'permission' || previewModalReq.type === 'permission_request';
        const isSwap = ['swap', 'shift_swap', 'shift_edit'].includes(previewModalReq.type);
        const isPunch = ['punch_correction', 'تأكيد بصمة الوجه', 'تأكيد بصمة اليد', 'manual_punch', 'attendance_punch'].includes(previewModalReq.type) || Boolean(previewModalReq.punchType);
        const isDisciplinaryViolation = previewModalReq.type === 'disciplinary_penalty' ||
          previewModalReq.type === 'violation' ||
          previewModalReq.subType === 'disciplinary_penalty' ||
          String(previewModalReq.id || '').startsWith('disc_');
        const isPenalty = previewModalReq.type === 'penalty' || isDisciplinaryViolation;
        const isBonus = previewModalReq.type === 'bonus';
        const isEvaluation = ['evaluation', 'emp_evaluation', 'manager_eval'].includes(previewModalReq.type) || Boolean(previewModalReq.evalItems || previewModalReq.items);
        const isRoster = ['roster_update', 'roster_edit', 'roster_edit_request'].includes(previewModalReq.type);
        const isOvertime = previewModalReq.type === 'overtime' || previewModalReq.type === 'overtime_request' || previewModalReq.type === 'إضافي';
        const isScheduleDeviation = previewModalReq.type === 'schedule_deviation' || previewModalReq.type === 'عدم الالتزام بالجدول';
        const isRecruitment = previewModalReq.type === 'recruitment_need' || previewModalReq.type === 'staff_recruitment_request';

        const totalAmount = parseFloat(previewModalReq.amount) || 0;
        const monthlyDed = parseFloat(previewModalReq.monthlyDeduction || previewModalReq.installmentAmount) || 0;
        const isInstallment = previewModalReq.loanType === 'installments' || previewModalReq.isInstallment || (monthlyDed > 0 && monthlyDed < totalAmount) || (parseInt(previewModalReq.installmentsCount, 10) > 1);
        const installmentsCount = previewModalReq.installmentsCount || previewModalReq.monthsCount || (monthlyDed > 0 ? Math.ceil(totalAmount / monthlyDed) : 1);
        const isDual = isDualApprovalRequest(previewModalReq);
        const isBranchNotReq = !isDual && (previewModalReq.targetApproval === 'admin_only' || previewModalReq.targetApproval === 'admin' || isLoan || previewModalReq.branchNotRequired || previewModalReq.isDirectToAdmin);

        const modalJSX = (
          <div
            className="modal-overlay"
            onClick={() => setPreviewModalReq(null)}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              width: '100vw',
              height: '100vh',
              height: '100dvh',
              zIndex: 999999,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              overflow: 'hidden',
              padding: '14px 10px',
              background: 'rgba(15, 23, 42, 0.85)',
              backdropFilter: 'blur(8px)',
              boxSizing: 'border-box'
            }}
          >
            <div
              className="modal-card"
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: 'min(980px, 96vw)',
                width: '96%',
                height: 'calc(100dvh - 28px)',
                maxHeight: 'calc(100dvh - 28px)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                padding: 0,
                borderRadius: '16px',
                border: '1px solid var(--border)',
                margin: 'auto',
                background: 'var(--surface, #ffffff)',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
              }}
            >

              {/* Modal Top Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid var(--border)', padding: '14px 20px', flexShrink: 0, background: 'var(--surface)', flexWrap: 'wrap', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '24px' }}>👁️</span>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '17px', color: 'var(--primary-dark)', fontWeight: 'bold' }}>
                      تفاصيل ومعاينة الطلب الكاملة
                    </h3>
                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                      معرف الطلب: #{previewModalReq.id}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {getFormattedRequestBadge(previewModalReq.type, previewModalReq.leaveType, previewModalReq.targetAction)}
                  {Boolean(
                    previewModalReq.submittedByBranchManager ||
                    previewModalReq.createdRole === 'branch' ||
                    previewModalReq.createdRole === 'branch_manager' ||
                    previewModalReq.creatorRole === 'branch' ||
                    previewModalReq.creatorRole === 'branch_manager' ||
                    previewModalReq.createdBy === 'branch' ||
                    previewModalReq.senderRole === 'branch' ||
                    previewModalReq.submittedBy === 'branch_manager' ||
                    previewModalReq.submittedBy === 'branch' ||
                    previewModalReq.type === 'roster_update' ||
                    previewModalReq.type === 'roster_edit' ||
                    previewModalReq.type === 'roster_edit_request' ||
                    (typeof previewModalReq.details === 'string' && (previewModalReq.details.includes('قام مدير فرع') || previewModalReq.details.includes('مدير الفرع')))
                  ) && (
                      <span className="badge" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontWeight: '800' }}>
                        🏢 مرسل من مدير الفرع
                      </span>
                    )}
                  <button className="btn btn-ghost" style={{ padding: '6px 12px', fontSize: '14px' }} onClick={() => setPreviewModalReq(null)}>✕ إغلاق</button>
                </div>
              </div>

              {/* Scrollable Modal Body */}
              <div
                className="modal-card-body"
                style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '16px', fontSize: '13.5px', WebkitOverflowScrolling: 'touch' }}
              >

                {/* 1. Employee Info Card */}
                <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                  <h4 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    👤 بيانات الموظف ومقدم الطلب:
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>اسم الموظف:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)', fontSize: '14px' }}>
                        {empObj ? getEmpDisplayName(empObj) : ((previewModalReq.employeeName && previewModalReq.employeeName !== 'branch_manager' && previewModalReq.employeeName !== 'branch') ? previewModalReq.employeeName : (previewModalReq.submittedBy && previewModalReq.submittedBy !== 'branch_manager' && previewModalReq.submittedBy !== 'branch' ? previewModalReq.submittedBy : 'غير معروف'))}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>الكود الوظيفي:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                        {previewModalReq.employeeCode || empObj?.code || '—'}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>الفرع:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                        🏢 {branchObj?.name ? `فرع ${branchObj.name}` : (currentBranch?.name ? `فرع ${currentBranch.name}` : 'الفرع')}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>المسمى الوظيفي:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                        💼 {empObj?.jobTitle || 'كادر وظيفي'}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>تاريخ ووقت الإرسال:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--primary-dark)' }}>
                        📅 {previewModalReq.createdAt ? previewModalReq.createdAt.slice(0, 10) : previewModalReq.date || '—'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Approvals Status Bar & Timeline */}
                {(() => {
                  const branchStage = resolveBranchStageDisplay(previewModalReq, state, { isBranchNotReq });
                  const higherMgmtTs = resolveHigherMgmtStageTimestamp(previewModalReq);
                  return (
                    <>
                      <ApprovalTimelineStepper
                        req={previewModalReq}
                        branchStage={branchStage}
                        higherMgmtTimestamp={higherMgmtTs}
                      />
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
                        <div style={{ background: '#fff', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>موقف موافقتك (مدير الفرع):</span>
                          <div style={{ marginTop: '4px', fontWeight: 'bold', fontSize: '13.5px' }}>
                            {branchStage.kind === 'submitted' ? (
                              <span style={{ color: '#16a34a', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                <span>🏢</span>
                                <span>مرسل من طرفك للإدارة العليا</span>
                              </span>
                            ) : isBranchNotReq ? (
                              <span style={{ color: '#475569' }}>🔒 موجهة للإدارة العليا مباشرة</span>
                            ) : branchStage.kind === 'auto_admin' ? (
                              <span style={{ color: '#1d4ed8' }}>⚡ اعتماد مباشر من الإدارة العليا</span>
                            ) : previewModalReq.branchApproved ? (
                              <span style={{ color: '#16a34a' }}>🟢 معتمد وموافق عليه من طرفك</span>
                            ) : (previewModalReq.branchRejected || previewModalReq.status === 'rejected') ? (
                              <span style={{ color: '#dc2626' }}>❌ تم رفضه من طرفك</span>
                            ) : (
                              <span style={{ color: '#d97706' }}>⏳ بانتظار قرارك واعتمادك</span>
                            )}
                          </div>
                          {branchStage.timestamp && (
                            <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '5px', fontWeight: 700 }}>
                              ⏱️ {formatArabicDateTime(branchStage.timestamp)}
                            </div>
                          )}
                        </div>

                        <div style={{ background: '#fff', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>موقف اعتماد الإدارة العليا:</span>
                          <div style={{ marginTop: '4px', fontWeight: 'bold', fontSize: '13.5px' }}>
                            {previewModalReq.status === 'approved' ? (
                              <span style={{ color: '#16a34a' }}>🟢 معتمد نهائياً ومطبق بالنظام</span>
                            ) : previewModalReq.status === 'rejected' ? (
                              <span style={{ color: '#dc2626' }}>🔴 مرفوض من الإدارة</span>
                            ) : (
                              <span style={{ color: '#d97706' }}>🟡 بانتظار قرار واعتماد الإدارة العليا</span>
                            )}
                          </div>
                          {higherMgmtTs && (
                            <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '5px', fontWeight: 700 }}>
                              ⏱️ {formatArabicDateTime(higherMgmtTs)}
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  );
                })()}

                {/* 3. Type-Specific Details */}
                {/* ── LEAVE DETAILS ── */}
                {isLeave && (
                  <div style={{ background: '#f0fdf4', padding: '16px', borderRadius: '12px', border: '1px solid #bbf7d0' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#166534', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🏖️ تفاصيل الإجازة المطلوبة:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#166534' }}>نوع الإجازة:</span>
                        <div style={{ fontWeight: 'bold', color: '#14532d', fontSize: '14px' }}>
                          {getResolvedLeaveTypeLabel(previewModalReq)}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#166534' }}>تاريخ البدء:</span>
                        <div style={{ fontWeight: 'bold', color: '#14532d' }}>
                          📅 {formatCleanDate(previewModalReq.startDate || previewModalReq.date)} {previewModalReq.startDate && `(${getArabicWeekday(previewModalReq.startDate)})`}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#166534' }}>تاريخ الانتهاء:</span>
                        <div style={{ fontWeight: 'bold', color: '#14532d' }}>
                          📅 {formatCleanDate(previewModalReq.endDate || previewModalReq.date || previewModalReq.startDate)} {previewModalReq.endDate && `(${getArabicWeekday(previewModalReq.endDate)})`}
                        </div>
                      </div>
                      <div style={{ background: '#dcfce7', padding: '8px 12px', borderRadius: '8px', border: '1px solid #86efac' }}>
                        <span style={{ fontSize: '12px', color: '#166534', fontWeight: 'bold' }}>إجمالي عدد أيام الإجازة:</span>
                        <div style={{ fontWeight: '900', color: '#15803d', fontSize: '16px' }}>
                          ⏱️ {calculateLeaveDays()} أيام
                        </div>
                      </div>
                    </div>

                    <LeaveCycleHistoryAndControls
                      req={previewModalReq}
                      employee={empObj}
                      state={state}
                      canEditLeaveType={false}
                    />
                  </div>
                )}

                {/* ── RECRUITMENT NEED DETAILS ── */}
                {isRecruitment && (
                  <div style={{ background: '#f0f9ff', padding: '16px', borderRadius: '12px', border: '1px solid #bae6fd' }}>
                    <h4 style={{ margin: '0 0 12px', color: '#0369a1', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      👥 تفاصيل طلب احتياج التوظيف:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>الوظيفة المطلوبة:</span>
                        <div style={{ fontWeight: 'bold', color: '#0c4a6e', fontSize: '15px' }}>
                          💼 {previewModalReq.jobTitle || 'وظيفة بالفرع'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>القسم التابع له:</span>
                        <div style={{ fontWeight: 'bold', color: '#0c4a6e' }}>
                          🏢 {previewModalReq.department || 'عام'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>العدد المطلوب:</span>
                        <div style={{ fontWeight: '900', color: '#0284c7', fontSize: '15px' }}>
                          👤 {previewModalReq.headcount || 1} موظف
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>درجة الأولوية:</span>
                        <div style={{ fontWeight: 'bold', color: previewModalReq.urgency === 'urgent' ? '#dc2626' : '#ea580c' }}>
                          ⚠️ {previewModalReq.urgencyLabel || previewModalReq.urgency || 'أولوية قصوى'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>الوردية المقترحة:</span>
                        <div style={{ fontWeight: 'bold', color: '#0c4a6e' }}>
                          ⏱️ {previewModalReq.shiftTypeLabel || previewModalReq.shiftType || 'دوام كامل'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>المؤهل المطلوب:</span>
                        <div style={{ fontWeight: 'bold', color: '#0c4a6e' }}>
                          🎓 {previewModalReq.qualification || '—'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0369a1' }}>سنوات الخبرة:</span>
                        <div style={{ fontWeight: 'bold', color: '#0c4a6e' }}>
                          ⭐ {previewModalReq.experienceYears || 0} سنوات
                        </div>
                      </div>
                    </div>

                    {previewModalReq.requirements && (
                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e0f2fe', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: '#0369a1', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>
                          📋 الشروط والمواصفات المحددة من مدير الفرع:
                        </span>
                        <div style={{ fontSize: '13px', color: '#1e293b', whiteSpace: 'pre-line', lineHeight: 1.5 }}>
                          {previewModalReq.requirements}
                        </div>
                      </div>
                    )}

                    {previewModalReq.reason && (
                      <div style={{ background: '#fef2f2', padding: '10px 14px', borderRadius: '8px', border: '1px solid #fecaca' }}>
                        <span style={{ fontSize: '12px', color: '#b91c1c', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>
                          ⚠️ مبرر وسبب الاحتياج:
                        </span>
                        <div style={{ fontSize: '13px', color: '#7f1d1d', lineHeight: 1.4 }}>
                          {previewModalReq.reason}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── LOAN / ADVANCE / MEDS DETAILS ── */}
                {isLoan && (
                  <div style={{ background: '#eff6ff', padding: '16px', borderRadius: '12px', border: '1px solid #bfdbfe' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#1e40af', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      💳 تفاصيل السلفة / الدواء الآجل:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div style={{ background: '#dbeafe', padding: '10px 14px', borderRadius: '8px', border: '1px solid #93c5fd' }}>
                        <span style={{ fontSize: '12px', color: '#1e40af', fontWeight: 'bold' }}>إجمالي المبلغ المطلوب:</span>
                        <div style={{ fontWeight: '900', color: '#1d4ed8', fontSize: '17px' }}>
                          💰 {totalAmount} ج.م
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#1e40af' }}>نظام السداد والخصم:</span>
                        <div style={{ fontWeight: 'bold', color: '#1e3a8a', fontSize: '13.5px' }}>
                          {isInstallment ? '📆 سلفة مقسطة على عدة شهور' : '💵 سلفة شهرية (خصم دفعة واحدة)'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#1e40af' }}>عدد الأقساط الشهرية:</span>
                        <div style={{ fontWeight: 'bold', color: '#1e3a8a' }}>
                          {installmentsCount} شهر / قسط
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#1e40af' }}>قيمة الخصم الشهري (القسط):</span>
                        <div style={{ fontWeight: 'bold', color: '#1d4ed8', fontSize: '14px' }}>
                          {monthlyDed > 0 ? `${monthlyDed} ج.م / شهر` : `${totalAmount} ج.م`}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#1e40af' }}>شهر الاستحقاق / بدء الخصم:</span>
                        <div style={{ fontWeight: 'bold', color: '#0f766e', fontSize: '13.5px' }}>
                          📅 {previewModalReq.dueMonth || previewModalReq.firstInstallmentMonth || previewModalReq.startMonth || String(previewModalReq.date || previewModalReq.createdAt || '').slice(0, 7) || '—'}
                        </div>
                      </div>
                    </div>

                    {/* Medicines Detail Table if Credit Medicine */}
                    {(() => {
                      const medItemsList = previewModalReq.medicines || previewModalReq.medsItems || previewModalReq.items || previewModalReq.medsDetails || [];
                      if (medItemsList.length === 0) return null;

                      return (
                        <div style={{ marginTop: '14px', background: '#fff', padding: '12px 14px', borderRadius: '10px', border: '1.5px solid #0d9488', boxShadow: '0 2px 5px rgba(13,148,136,0.06)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                            <h5 style={{ margin: 0, color: '#0f766e', fontSize: '13.5px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>💊</span>
                              <span>بيان وقائمة الأصناف والأدوية المطلوبة بالآجل ({medItemsList.length} صنف):</span>
                            </h5>
                            <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#0f766e', background: '#ccfbf1', padding: '3px 10px', borderRadius: '6px' }}>
                              إجمالي تكلفة الأصناف: {fmt(previewModalReq.totalAmount || previewModalReq.amount || totalAmount)} ج.م
                            </span>
                          </div>
                          <div className="table-responsive">
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center' }}>
                              <thead>
                                <tr style={{ background: '#f0fdfa', color: '#134e4a', fontWeight: 'bold' }}>
                                  <th style={{ padding: '6px', border: '1px solid #99f6e4', width: '6%' }}>#</th>
                                  <th style={{ padding: '6px 12px', border: '1px solid #99f6e4', width: '42%', textAlign: 'right' }}>اسم الدواء / الصنف</th>
                                  <th style={{ padding: '6px', border: '1px solid #99f6e4', width: '18%' }}>سعر الوحدة</th>
                                  <th style={{ padding: '6px', border: '1px solid #99f6e4', width: '14%' }}>الكمية</th>
                                  <th style={{ padding: '6px', border: '1px solid #99f6e4', width: '20%' }}>الإجمالي الصافي</th>
                                </tr>
                              </thead>
                              <tbody>
                                {medItemsList.map((item, idx) => {
                                  const itemPrice = parseFloat(item.price) || 0;
                                  const itemQty = parseFloat(item.qty || item.quantity) || 1;
                                  const itemTotal = itemPrice * itemQty;
                                  return (
                                    <tr key={item.id || idx} style={{ background: idx % 2 === 0 ? '#fff' : '#f0fdfa' }}>
                                      <td style={{ padding: '6px', border: '1px solid #99f6e4' }}>{idx + 1}</td>
                                      <td style={{ padding: '6px 12px', border: '1px solid #99f6e4', textAlign: 'right', fontWeight: 'bold', color: '#0f766e' }}>
                                        {item.name || item.title || 'دواء / صنف'}
                                      </td>
                                      <td style={{ padding: '6px', border: '1px solid #99f6e4' }}>{fmt(itemPrice)} ج.م</td>
                                      <td style={{ padding: '6px', border: '1px solid #99f6e4', fontWeight: 'bold' }}>{itemQty}</td>
                                      <td style={{ padding: '6px', border: '1px solid #99f6e4', fontWeight: 'bold', color: '#0d9488' }}>
                                        {fmt(itemTotal)} ج.م
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                              <tfoot>
                                <tr style={{ background: '#ccfbf1', fontWeight: 'bold', color: '#0f766e', fontSize: '12.5px' }}>
                                  <td colSpan="4" style={{ padding: '6px 12px', border: '1px solid #99f6e4', textAlign: 'right' }}>
                                    المجموع الكلي المطلوب للأدوية:
                                  </td>
                                  <td style={{ padding: '6px', border: '1px solid #99f6e4', fontWeight: '900', color: '#0f766e' }}>
                                    {fmt(previewModalReq.totalAmount || previewModalReq.amount || totalAmount)} ج.م
                                  </td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* ── PERMISSION DETAILS ── */}
                {isPermission && (() => {
                  const permDurationTxt = (() => {
                    if (previewModalReq.durationText) return previewModalReq.durationText;
                    if (previewModalReq.durationMinutes) {
                      const hrs = Math.floor(previewModalReq.durationMinutes / 60);
                      const mins = previewModalReq.durationMinutes % 60;
                      let txt = '';
                      if (hrs > 0) txt += `${hrs} ساعة `;
                      if (mins > 0) txt += `${mins} دقيقة`;
                      return txt || `${previewModalReq.durationMinutes} دقيقة`;
                    }
                    if (previewModalReq.hours) return `${previewModalReq.hours} ساعة`;
                    const st = previewModalReq.startTime || previewModalReq.fromTime;
                    const et = previewModalReq.endTime || previewModalReq.toTime;
                    if (st && et) {
                      const [h1, m1] = st.split(':').map(Number);
                      const [h2, m2] = et.split(':').map(Number);
                      let start = (h1 || 0) * 60 + (m1 || 0);
                      let end = (h2 || 0) * 60 + (m2 || 0);
                      if (end <= start) end += 24 * 60;
                      const diff = end - start;
                      const hrs = Math.floor(diff / 60);
                      const mins = diff % 60;
                      let txt = '';
                      if (hrs > 0) txt += `${hrs} ساعة `;
                      if (mins > 0) txt += `${mins} دقيقة`;
                      return txt || `${diff} دقيقة`;
                    }
                    return '—';
                  })();

                  const permTypeLabel = previewModalReq.permType === 'early' ? 'إذن انصراف مبكر' : (previewModalReq.permType === 'late' ? 'إذن تأخير عن الوردية' : 'إذن خروج / تأخير');

                  return (
                    <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '12px', border: '1px solid #fde68a' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                        <h4 style={{ margin: 0, color: '#92400e', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          ⏰ تفاصيل إذن الخروج / التأخير:
                        </h4>
                        <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fcd34d', padding: '2px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold' }}>
                          {permTypeLabel}
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                        <div>
                          <span style={{ fontSize: '12px', color: '#92400e' }}>يوم وتاريخ الإذن:</span>
                          <div style={{ fontWeight: 'bold', color: '#78350f' }}>
                            📅 {previewModalReq.date || previewModalReq.startDate || '—'} {(previewModalReq.date || previewModalReq.startDate) && `(${getArabicWeekday(previewModalReq.date || previewModalReq.startDate)})`}
                          </div>
                        </div>
                        <div>
                          <span style={{ fontSize: '12px', color: '#92400e' }}>فترة الإذن بالساعات:</span>
                          <div style={{ fontWeight: 'bold', color: '#78350f', fontSize: '14px' }}>
                            من <strong>{previewModalReq.startTime || previewModalReq.fromTime || '09:00'}</strong> إلى <strong>{previewModalReq.endTime || previewModalReq.toTime || '17:00'}</strong>
                          </div>
                        </div>
                        <div style={{ background: '#fef3c7', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
                          <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 'bold' }}>إجمالي مدة الإذن:</span>
                          <div style={{ fontWeight: '900', color: '#b45309', fontSize: '16px' }}>
                            ⏱️ {permDurationTxt}
                          </div>
                        </div>
                      </div>

                      <PermissionCycleHistoryAndControls
                        req={previewModalReq}
                        employee={empObj}
                        state={state}
                        canEditCompensation={false}
                      />
                    </div>
                  );
                })()}

                {/* ── SHIFT SWAP DETAILS ── */}
                {isSwap && (
                  <div style={{ background: '#f5f3ff', padding: '16px', borderRadius: '12px', border: '1px solid #ddd6fe' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#5b21b6', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🔄 تفاصيل تبديل الشيفت والراحات بين الموظفين:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
                      <div style={{ background: '#fff', padding: '12px', borderRadius: '10px', border: '1px solid #c4b5fd' }}>
                        <span style={{ fontSize: '12px', color: '#5b21b6', fontWeight: 'bold' }}>1. الموظف الطالب (الطرف الأول):</span>
                        <div style={{ fontWeight: 'bold', color: '#4c1d95', marginTop: '2px' }}>
                          {previewModalReq.employeeName || empObj?.name || 'مقدم الطلب'} {empObj?.code ? `(كود: ${empObj.code})` : ''}
                        </div>
                        <div style={{ fontSize: '13px', color: '#6d28d9', marginTop: '4px' }}>
                          📅 تاريخ شيفت الموظف: <strong>{previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date || '—'}</strong> {(previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date) && `(${getArabicWeekday(previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date)})`}
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '12px', borderRadius: '10px', border: '1px solid #c4b5fd' }}>
                        <span style={{ fontSize: '12px', color: '#5b21b6', fontWeight: 'bold' }}>2. الزميل البديل (الطرف الثاني):</span>
                        <div style={{ fontWeight: 'bold', color: '#4c1d95', marginTop: '2px' }}>
                          {previewModalReq.targetEmpName || targetEmpObj?.name || 'الزميل البديل'} {targetEmpObj?.code ? `(كود: ${targetEmpObj.code})` : ''}
                        </div>
                        <div style={{ fontSize: '13px', color: '#6d28d9', marginTop: '4px' }}>
                          📅 تاريخ شيفت الزميل: <strong>{previewModalReq.targetDate || previewModalReq.peerDate || '—'}</strong> {(previewModalReq.targetDate || previewModalReq.peerDate) && `(${getArabicWeekday(previewModalReq.targetDate || previewModalReq.peerDate)})`}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── PUNCH CORRECTION DETAILS ── */}
                {isPunch && (
                  <div style={{ background: '#fdf2f8', padding: '16px', borderRadius: '12px', border: '1px solid #fbcfe8' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#9d174d', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      📸 تفاصيل بصمة الوجه / الحضور:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>نوع العملية:</span>
                        <div style={{ fontWeight: 'bold', color: '#831843' }}>
                          {previewModalReq.targetAction === 'shift_start' ? 'تسجيل بداية وردية (حضور)' : previewModalReq.targetAction === 'shift_end' ? 'تسجيل نهاية وردية (انصراف)' : previewModalReq.targetAction === 'break_start' ? 'بدء استراحة' : previewModalReq.targetAction === 'break_end' ? 'عودة من استراحة' : 'بصمة حضور وانصراف'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>توقيت التقاط البصمة:</span>
                        <div style={{ fontWeight: 'bold', color: '#831843' }}>
                          ⏰ {previewModalReq.time || (previewModalReq.createdAt ? previewModalReq.createdAt.slice(11, 16) : '—')}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── PENALTY DETAILS ── */}
                {isPenalty && (
                  <div style={{ background: '#fef2f2', padding: '16px', borderRadius: '12px', border: '1px solid #fecaca' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#991b1b', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      ⚠️ تفاصيل الخصم / الجزاء الإداري:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#991b1b' }}>نوع البند:</span>
                        <div style={{ fontWeight: 'bold', color: '#7f1d1d' }}>
                          {previewModalReq.subType === 'lateness' ? '🏃‍♂️ تأخير عن موعد العمل المجدول' : 'مخالفة لائحة'}
                        </div>
                      </div>
                      {previewModalReq.latenessMinutes && (
                        <div>
                          <span style={{ fontSize: '12px', color: '#991b1b' }}>مدة التأخير:</span>
                          <div style={{ fontWeight: 'bold', color: '#7f1d1d' }}>
                            ⏱️ {previewModalReq.latenessMinutes} دقيقة
                          </div>
                        </div>
                      )}
                      <div>
                        <span style={{ fontSize: '12px', color: '#991b1b' }}>مبلغ الخصم المقترح:</span>
                        <div style={{ fontWeight: '900', color: '#b91c1c', fontSize: '16px' }}>
                          💸 {previewModalReq.amount || '0'} ج.م
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── BONUS DETAILS ── */}
                {isBonus && (
                  <div style={{ background: '#ecfdf5', padding: '16px', borderRadius: '12px', border: '1px solid #a7f3d0' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#047857', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🎁 تفاصيل طلب المكافأة / الحافز:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#047857' }}>نوع الإجراء:</span>
                        <div style={{ fontWeight: 'bold', color: '#065f46' }}>
                          ➕ إضافة مكافأة / حافز للموظف
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#047857' }}>قيمة المكافأة المقترحة:</span>
                        <div style={{ fontWeight: '900', color: '#047857', fontSize: '18px' }}>
                          💰 +{previewModalReq.amount || '0'} ج.م
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── MANUAL PUNCH DETAILS ── */}
                {Boolean(previewModalReq.punchType || previewModalReq.type === 'manual_punch') && (
                  <div style={{ background: '#fdf2f8', padding: '16px', borderRadius: '12px', border: '1px solid #fbcfe8' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#9d174d', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🖐️ تفاصيل طلب البصمة اليدوية:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>تاريخ البصمة:</span>
                        <div style={{ fontWeight: 'bold', color: '#831843' }}>
                          📅 {previewModalReq.date || '—'} {previewModalReq.date && `(${getArabicWeekday(previewModalReq.date)})`}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>نوع التسجيل:</span>
                        <div style={{ fontWeight: 'bold', color: '#831843' }}>
                          {previewModalReq.punchType === 'full' ? 'وردية كاملة (حضور وانصراف)' : previewModalReq.punchType === 'in' ? 'حضور فقط' : previewModalReq.punchType === 'out' ? 'انصراف فقط' : 'تصحيح بصمة'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>وقت الحضور:</span>
                        <div style={{ fontWeight: 'bold', color: '#15803d' }}>
                          🟢 {previewModalReq.timeIn || previewModalReq.time || '—'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>وقت الانصراف:</span>
                        <div style={{ fontWeight: 'bold', color: '#dc2626' }}>
                          🔴 {previewModalReq.timeOut || '—'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#9d174d' }}>ساعات البريك:</span>
                        <div style={{ fontWeight: 'bold', color: '#831843' }}>
                          ☕ {previewModalReq.breakHours || '0'} ساعة
                        </div>
                      </div>
                      {(() => {
                        const tIn = previewModalReq.timeIn || previewModalReq.time;
                        const tOut = previewModalReq.timeOut;
                        const bH = Math.max(0, parseFloat(previewModalReq.breakHours) || 0);
                        let realGross = 0;
                        let realNet = 0;
                        if (tIn && tOut && String(tOut).trim() !== '' && String(tOut).trim() !== '—') {
                          const [inH, inM] = String(tIn).split(':').map(Number);
                          const [outH, outM] = String(tOut).split(':').map(Number);
                          if (!isNaN(inH) && !isNaN(outH)) {
                            let diff = (outH * 60 + (outM || 0)) - (inH * 60 + (inM || 0));
                            if (diff <= 0 || previewModalReq.isOvernight) diff += 24 * 60;
                            realGross = Math.round((diff / 60) * 100) / 100;
                            realNet = Math.max(0, Math.round((realGross - bH) * 100) / 100);
                          }
                        }
                        if (!realNet) {
                          realNet = parseFloat(previewModalReq.actualWorkedHours || previewModalReq.netHours || previewModalReq.hours || 0) || 0;
                        }
                        if (!realNet) return null;
                        const schedH = parseFloat(previewModalReq.scheduledHours) || 8;
                        const regH = previewModalReq.regularHours !== undefined ? parseFloat(previewModalReq.regularHours) : Math.min(realNet, schedH);
                        const otH = previewModalReq.overtimeHours !== undefined ? parseFloat(previewModalReq.overtimeHours) : Math.max(0, Math.round((realNet - regH) * 100) / 100);

                        return (
                          <div style={{ gridColumn: 'span 2', background: '#fdf2f8', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid #f472b6' }}>
                            <span style={{ fontSize: '12px', color: '#9d174d', fontWeight: 'bold' }}>صافي ساعات العمل المحسوبة:</span>
                            <div style={{ fontWeight: '900', color: '#be185d', fontSize: '17px', marginTop: '2px' }}>
                              ⏱️ {realNet.toFixed(2)} ساعة
                            </div>
                            {otH > 0 && (
                              <div style={{ fontSize: '11px', marginTop: '3px', color: '#9d174d', fontWeight: 700 }}>
                                (أساسي: {regH.toFixed(2)} س + إضافي: {otH.toFixed(2)} س)
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}
                {Boolean(previewModalReq.type === 'biometric_verification' || previewModalReq.type === 'تأكيد بصمة الوجه' || previewModalReq.type === 'تأكيد بصمة اليد') && (
                  <div style={{ background: '#f0fdfa', padding: '16px', borderRadius: '12px', border: '1px solid #99f6e4' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#0f766e', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      📸 تفاصيل طلب اعتماد الحضور بالصورة الحية:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e' }}>نوع الإجراء المطلوب:</span>
                        <div style={{ fontWeight: 'bold', color: '#115e59', fontSize: '14px' }}>
                          {previewModalReq.targetAction === 'shift_start' ? '🟢 تسجيل دخول (بداية الوردية)' :
                            previewModalReq.targetAction === 'shift_end' ? '🔴 تسجيل خروج (نهاية الوردية)' :
                              previewModalReq.targetAction === 'break_start' ? '☕ بدء استراحة (بريك)' :
                                previewModalReq.targetAction === 'break_end' ? '⏱️ انتهاء استراحة (بريك)' :
                                  (previewModalReq.actionLabel || previewModalReq.targetAction || 'بصمة حية')}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e' }}>وقت وتاريخ التوثيق بالكشك:</span>
                        <div style={{ fontWeight: 'bold', color: '#115e59' }}>
                          🕒 {previewModalReq.time || '—'} بتاريخ {previewModalReq.date || '—'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e' }}>حالة الاعتماد:</span>
                        <div style={{ fontWeight: 'bold', color: '#d97706' }}>
                          ⚠️ تعتمد رسمياً بموافقة الإدارة العليا
                        </div>
                      </div>
                    </div>

                    {(previewModalReq.photoUrl || previewModalReq.drivePhotoUrl) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: '#fff', padding: '12px', borderRadius: '10px', border: '1px solid #ccfbf1' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 'bold', fontSize: '13px', color: '#0f766e' }}>🖼️ الصورة الملتقطة من الكشك:</span>
                          {previewModalReq.drivePhotoUrl && (
                            <a href={previewModalReq.drivePhotoUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '12.5px', color: '#0284c7', textDecoration: 'none', fontWeight: 700 }}>
                              ☁️ فتح بالدرايف ↗
                            </a>
                          )}
                        </div>
                        <img
                          src={previewModalReq.photoUrl || previewModalReq.drivePhotoUrl}
                          alt="صورة الحضور"
                          style={{ maxHeight: '220px', maxWidth: '100%', objectFit: 'contain', borderRadius: '8px', border: '1px solid #e2e8f0', background: '#000', cursor: 'pointer' }}
                          title="انقر لتكبير صورة الحضور بالحجم الكامل"
                          onClick={() => setLightboxPhoto({
                            url: previewModalReq.photoUrl || previewModalReq.drivePhotoUrl,
                            title: `صورة الحضور - ${previewModalReq.employeeName || ''} (${previewModalReq.date || ''})`
                          })}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* ── EVALUATION DETAILS ── */}
                {isEvaluation && (
                  <div style={{ background: '#faf5ff', padding: '16px', borderRadius: '12px', border: '1px solid #e9d5ff' }}>
                    <h4 style={{ margin: '0 0 12px', color: '#6b21a8', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      ⭐️ تفاصيل تقييم الأداء والدرجات:
                    </h4>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f3e8ff', padding: '10px 14px', borderRadius: '10px', marginBottom: '12px' }}>
                      <span style={{ fontWeight: 'bold', color: '#581c87', fontSize: '13px' }}>
                        📅 شهر التقييم: {previewModalReq.month || previewModalReq.evalMonth || 'الشهر الحالي'}
                      </span>
                      <span style={{ background: '#7e22ce', color: '#fff', padding: '4px 12px', borderRadius: '12px', fontWeight: '900', fontSize: '14px' }}>
                        الدرجة الإجمالية: {previewModalReq.totalScore || previewModalReq.score || '—'} / {previewModalReq.maxTotalScore || previewModalReq.maxScore || '100'}
                      </span>
                    </div>

                    {Array.isArray(previewModalReq.items || previewModalReq.evalItems) && (previewModalReq.items || previewModalReq.evalItems).length > 0 && (
                      <div className="table-responsive" style={{ maxHeight: '250px', overflowY: 'auto', background: '#fff', borderRadius: '8px', border: '1px solid #e9d5ff' }}>
                        <table className="table" style={{ fontSize: '12.5px', width: '100%', borderCollapse: 'collapse' }}>
                          <thead>
                            <tr style={{ background: '#f5f3ff', color: '#6b21a8' }}>
                              <th style={{ padding: '6px 10px', textAlign: 'right' }}>#</th>
                              <th style={{ padding: '6px 10px', textAlign: 'right' }}>بند التقييم</th>
                              <th style={{ padding: '6px 10px', textAlign: 'center' }}>الدرجة المستحقة</th>
                              <th style={{ padding: '6px 10px', textAlign: 'center' }}>الدرجة العظمى</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(previewModalReq.items || previewModalReq.evalItems).map((it, i) => (
                              <tr key={it.id || i} style={{ borderBottom: '1px solid #f3e8ff' }}>
                                <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{i + 1}</td>
                                <td style={{ padding: '6px 10px', fontWeight: 'bold', color: '#334155' }}>{it.title || it.name}</td>
                                <td style={{ padding: '6px 10px', textAlign: 'center', fontWeight: 'bold', color: '#7e22ce' }}>{it.score}</td>
                                <td style={{ padding: '6px 10px', textAlign: 'center', color: 'var(--muted)' }}>{it.maxScore || 10}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* ── DISCIPLINARY VIOLATION & BRANCH MANAGER DECISION DETAILS ── */}
                {isDisciplinaryViolation && (
                  <div style={{ background: '#fff1f2', padding: '18px', borderRadius: '14px', border: '1.5px solid #fecdd3', boxShadow: '0 2px 10px rgba(225,29,72,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#9f1239', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>⚠️</span>
                        <span>تفاصيل المخالفة التأديبية وقرار مدير الفرع الموثق:</span>
                      </h4>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {previewModalReq.occurrenceNumber && (
                          <span style={{ background: '#ffe4e6', color: '#be123c', border: '1px solid #fda4af', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                            🔁 التكرار: المرة {previewModalReq.occurrenceNumber === 1 ? 'الأولى' : previewModalReq.occurrenceNumber === 2 ? 'الثانية' : previewModalReq.occurrenceNumber === 3 ? 'الثالثة' : previewModalReq.occurrenceNumber === 4 ? 'الرابعة' : `${previewModalReq.occurrenceNumber}`}
                          </span>
                        )}
                        {previewModalReq.categoryCode && (
                          <span style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', padding: '3px 8px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700 }}>
                            كود اللائحة: {previewModalReq.categoryCode}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Violation Details Grid */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fecdd3' }}>
                        <span style={{ fontSize: '12px', color: '#9f1239', fontWeight: 600 }}>بند / مسمى المخالفة:</span>
                        <div style={{ fontWeight: 800, color: '#881337', fontSize: '14px', marginTop: '2px' }}>
                          ⚖️ {previewModalReq.ruleTitle || previewModalReq.violationTitle || previewModalReq.categoryName || previewModalReq.reason || 'مخالفة لائحية'}
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fecdd3' }}>
                        <span style={{ fontSize: '12px', color: '#9f1239', fontWeight: 600 }}>تصنيف لائحة العمل:</span>
                        <div style={{ fontWeight: 700, color: '#881337', fontSize: '13.5px', marginTop: '2px' }}>
                          📜 {previewModalReq.categoryName || 'لائحة الجزاءات والانضباط'}
                        </div>
                      </div>

                      <div style={{ background: '#ffe4e6', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fda4af' }}>
                        <span style={{ fontSize: '12px', color: '#be123c', fontWeight: 700 }}>قرار وعقوبة مدير الفرع:</span>
                        <div style={{ fontWeight: 900, color: '#9f1239', fontSize: '15px', marginTop: '2px' }}>
                          🚨 {previewModalReq.actionTitle || previewModalReq.penaltyAction || 'لفت نظر / خصم تأديبي'}
                        </div>
                      </div>

                      {(parseFloat(previewModalReq.amount || previewModalReq.penaltyAmount) > 0 || parseFloat(previewModalReq.deductionDays || previewModalReq.penaltyDays) > 0) && (
                        <div style={{ background: '#fef2f2', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid #fca5a5' }}>
                          <span style={{ fontSize: '12px', color: '#b91c1c', fontWeight: 700 }}>الأثر المالي للخصم:</span>
                          <div style={{ fontWeight: 900, color: '#dc2626', fontSize: '16px', marginTop: '2px' }}>
                            💸 {previewModalReq.deductionDays ? `خصم ${previewModalReq.deductionDays} يوم ` : ''}
                            {previewModalReq.amount ? `(${previewModalReq.amount} ج.م)` : ''}
                          </div>
                        </div>
                      )}

                      <div>
                        <span style={{ fontSize: '12px', color: '#9f1239' }}>تاريخ حدوث الواقعة:</span>
                        <div style={{ fontWeight: 700, color: '#881337', fontSize: '13.5px', marginTop: '2px' }}>
                          📅 {previewModalReq.date || previewModalReq.createdAt?.slice(0, 10) || '—'}
                        </div>
                      </div>

                      <div>
                        <span style={{ fontSize: '12px', color: '#9f1239' }}>موثق المخالفة:</span>
                        <div style={{ fontWeight: 700, color: '#881337', fontSize: '13.5px', marginTop: '2px' }}>
                          👔 {previewModalReq.createdByName || 'مدير الفرع'}
                        </div>
                      </div>
                    </div>

                    {/* Detailed Incident Notes */}
                    {previewModalReq.details && (
                      <div style={{ background: '#fff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fecdd3', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: '#9f1239', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          📝 تفاصيل ووقائع المخالفة المسجلة:
                        </span>
                        <div style={{ color: '#1e293b', lineHeight: 1.6, fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.details}
                        </div>
                      </div>
                    )}

                    {/* Investigation Notes if present */}
                    {previewModalReq.investigationNotes && (
                      <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #cbd5e1', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          🔍 ملخص التحقيق وأقوال الموظف:
                        </span>
                        <div style={{ color: '#334155', lineHeight: 1.6, fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.investigationNotes}
                        </div>
                      </div>
                    )}

                    {/* Override reason if present */}
                    {previewModalReq.overrideReason && (
                      <div style={{ background: '#fffbeb', padding: '10px 14px', borderRadius: '8px', border: '1px solid #fde68a', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 700, display: 'block' }}>
                          ⚠️ مبررات الاستثناء وتجاوز التدرج اللائحي:
                        </span>
                        <div style={{ color: '#78350f', fontSize: '12.5px', marginTop: '3px' }}>
                          {previewModalReq.overrideReason}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── ROSTER EDIT DETAILS & COMPARISON (الجدول السابق مقابل الجديد) ── */}
                {isRoster && (() => {
                  const existingRoster = (state.rosters || []).find(r =>
                    (String(r.employeeId) === String(previewModalReq.employeeId) || (previewModalReq.employeeCode && String(r.employeeCode) === String(previewModalReq.employeeCode))) &&
                    (!previewModalReq.month || r.month === previewModalReq.month) &&
                    (String(r.branchId || '') === String(previewModalReq.branchId || '') || !previewModalReq.branchId)
                  );

                  const rawPrev = previewModalReq.oldSchedule || previewModalReq.previousSchedule || existingRoster?.schedule || {};
                  const rawNew = previewModalReq.schedule || previewModalReq.newSchedule || {};

                  const normPrev = normalizeSchedule(rawPrev);
                  const normNew = normalizeSchedule(rawNew);

                  const prevSchedule = normPrev || (typeof rawPrev === 'object' && rawPrev !== null ? rawPrev : {});
                  const newSchedule = normNew || (typeof rawNew === 'object' && rawNew !== null ? rawNew : {});

                  const standardDays = [
                    { key: 'السبت', label: 'السبت', isStandard: true },
                    { key: 'الأحد', label: 'الأحد', isStandard: true },
                    { key: 'الاثنين', label: 'الاثنين', isStandard: true },
                    { key: 'الثلاثاء', label: 'الثلاثاء', isStandard: true },
                    { key: 'الأربعاء', label: 'الأربعاء', isStandard: true },
                    { key: 'الخميس', label: 'الخميس', isStandard: true },
                    { key: 'الجمعة', label: 'الجمعة', isStandard: true },
                  ];

                  const isIsoDate = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k).trim());
                  const customDateKeys = Array.from(new Set([
                    ...Object.keys(rawNew || {}).filter(isIsoDate),
                    ...Object.keys(rawPrev || {}).filter(isIsoDate),
                    ...((Array.isArray(previewModalReq.dates) ? previewModalReq.dates : []).filter(isIsoDate)),
                    ...(previewModalReq.date && isIsoDate(previewModalReq.date) ? [previewModalReq.date] : [])
                  ]));
                  const hasCustomDates = customDateKeys.length > 0;

                  const displayList = hasCustomDates
                    ? customDateKeys.sort().map(dateKey => {
                      const d = new Date(dateKey + 'T00:00:00');
                      const arDay = !isNaN(d.getTime()) ? d.toLocaleDateString('ar-EG', { weekday: 'long' }) : '';
                      return { key: dateKey, label: arDay ? `${dateKey} (${arDay})` : dateKey, isDate: true };
                    })
                    : standardDays;

                  return (
                    <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '14px', border: '1px solid #cbd5e1' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <h4 style={{ margin: 0, color: '#0f172a', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          📅 مقارنة ومعاينة تعديل الجدول الشهري (الجدول السابق مقابل الجديد):
                        </h4>
                        <span style={{ fontSize: '12px', background: '#e0f2fe', color: '#0369a1', padding: '4px 10px', borderRadius: '6px', fontWeight: 'bold' }}>
                          الشهر: {previewModalReq.month || 'الشهر الحالي'}
                        </span>
                      </div>

                      {previewModalReq.details && (
                        <div style={{ background: '#fff', border: '1px solid #e2e8f0', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px', color: '#334155' }}>
                          <strong>📝 تفاصيل التعديل المطلوبة: </strong> {previewModalReq.details}
                        </div>
                      )}

                      <div className="table-responsive" style={{ maxHeight: '350px', overflowY: 'auto' }}>
                        <table className="table" style={{ fontSize: '13px', width: '100%', borderCollapse: 'collapse' }}>
                          <thead>
                            <tr style={{ background: '#e2e8f0', color: '#1e293b' }}>
                              <th style={{ padding: '8px 10px' }}>اليوم</th>
                              <th style={{ padding: '8px 10px', background: '#fee2e2', color: '#991b1b' }}>⏮️ الجدول السابق (قبل التعديل)</th>
                              <th style={{ padding: '8px 10px', background: '#dcfce7', color: '#166534' }}>⏭️ الجدول الجديد (بعد التعديل)</th>
                              <th style={{ padding: '8px 10px' }}>موقف التغيير</th>
                            </tr>
                          </thead>
                          <tbody>
                            {displayList.map((dayItem) => {
                              let oldDay = prevSchedule?.[dayItem.key];
                              if (!oldDay && dayItem.isDate) {
                                oldDay = getEmployeeDaySchedule(previewModalReq.employeeId, dayItem.key, state);
                              }
                              if (!oldDay) {
                                oldDay = { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0 };
                              }

                              const newDay = newSchedule?.[dayItem.key] || oldDay;

                              const isOldNoShift = oldDay.type === 'no_shift' || oldDay.isNoShift === true;
                              const isNewNoShift = newDay.type === 'no_shift' || newDay.isNoShift === true;
                              const isOldOff = !isOldNoShift && (oldDay.type === 'off' || oldDay.isOff === true);
                              const isNewOff = !isNewNoShift && (newDay.type === 'off' || newDay.isOff === true);

                              const oldStart = oldDay.start || oldDay.checkIn || ((isOldOff || isOldNoShift) ? '—' : '—');
                              const oldEnd = oldDay.end || oldDay.checkOut || ((isOldOff || isOldNoShift) ? '—' : '—');

                              const newStart = newDay.start || newDay.checkIn || ((isNewOff || isNewNoShift) ? '—' : '08:00');
                              const newEnd = newDay.end || newDay.checkOut || ((isNewOff || isNewNoShift) ? '—' : '16:00');

                              const isChanged = (isOldOff !== isNewOff) || (isOldNoShift !== isNewNoShift) || (oldStart !== newStart) || (oldEnd !== newEnd);

                              return (
                                <tr key={dayItem.key} style={{ background: isChanged ? '#fffbeb' : '#fff', borderBottom: '1px solid #e2e8f0' }}>
                                  <td style={{ fontWeight: 'bold', color: '#334155' }}>{dayItem.label}</td>

                                  {/* Previous Schedule */}
                                  <td style={{ background: isOldNoShift ? '#f8fafc' : (isOldOff ? '#fef2f2' : 'transparent') }}>
                                    {isOldNoShift ? (
                                      <span className="badge secondary" style={{ fontSize: '11px', color: '#475569' }}>⏸️ ليس له وردية</span>
                                    ) : isOldOff ? (
                                      <span className="badge badge-danger" style={{ fontSize: '11px' }}>🔴 راحة أسبوعية</span>
                                    ) : (
                                      <div>
                                        <span className="badge badge-success" style={{ fontSize: '11px' }}>🟢 وردية عمل</span>
                                        <div style={{ fontSize: '12px', marginTop: '3px', color: '#475569' }}>
                                          من <strong>{oldStart}</strong> إلى <strong>{oldEnd}</strong>
                                        </div>
                                      </div>
                                    )}
                                  </td>

                                  {/* New Schedule */}
                                  <td style={{ background: isNewOff ? '#fef2f2' : 'transparent' }}>
                                    {isNewOff ? (
                                      <span className="badge badge-danger" style={{ fontSize: '11px' }}>🔴 راحة أسبوعية</span>
                                    ) : (
                                      <div>
                                        <span className="badge badge-success" style={{ fontSize: '11px' }}>🟢 وردية عمل</span>
                                        <div style={{ fontSize: '12px', marginTop: '3px', color: '#15803d', fontWeight: 'bold' }}>
                                          من <strong>{newStart}</strong> إلى <strong>{newEnd}</strong>
                                        </div>
                                      </div>
                                    )}
                                  </td>

                                  {/* Change Status */}
                                  <td>
                                    {isChanged ? (
                                      <span style={{ background: '#fef3c7', color: '#b45309', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', display: 'inline-block' }}>
                                        ⚡ تم التعديل
                                      </span>
                                    ) : (
                                      <span style={{ color: '#94a3b8', fontSize: '12px' }}>مطابق</span>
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
                })()}

                {/* ── SCHEDULE DEVIATION DETAILS (عدم الالتزام بالجدول - بدون أي بيانات مالية) ── */}
                {isScheduleDeviation && (
                  <div style={{ background: '#fffbeb', padding: '18px', borderRadius: '14px', border: '1.5px solid #fde68a', boxShadow: '0 2px 10px rgba(245, 158, 11, 0.08)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#92400e', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>⚠️</span>
                        <span>تفاصيل طلب عدم الالتزام بالجدول (حضور متأخر وانصراف متأخر):</span>
                      </h4>
                      <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #f59e0b', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                        تأخير حضور + استكمال بعد الوردية
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 600 }}>📅 الوردية المجدولة للموظف:</span>
                        <div style={{ fontWeight: 800, color: '#78350f', fontSize: '14px', marginTop: '4px' }}>
                          من <strong>{previewModalReq.scheduledStart || '—'}</strong> إلى <strong>{previewModalReq.scheduledEnd || '—'}</strong>
                        </div>
                        <div style={{ fontSize: '12px', color: '#b45309', marginTop: '2px' }}>
                          ساعات الوردية: {previewModalReq.scheduledHours || 8} ساعات
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 600 }}>⏱️ البصمة الفعلية المسجلة:</span>
                        <div style={{ fontWeight: 800, color: '#78350f', fontSize: '14px', marginTop: '4px' }}>
                          دخول: <strong>{previewModalReq.actualIn || previewModalReq.timeIn || '—'}</strong> ⬅️ خروج: <strong>{previewModalReq.actualOut || previewModalReq.timeOut || '—'}</strong>
                        </div>
                        <div style={{ fontSize: '12px', color: '#15803d', marginTop: '2px', fontWeight: 700 }}>
                          صافي الساعات الفعلية: {previewModalReq.actualWorkedHours || previewModalReq.hours || '—'} ساعة
                        </div>
                      </div>

                      <div style={{ background: '#fef2f2', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fca5a5' }}>
                        <span style={{ fontSize: '12px', color: '#991b1b', fontWeight: 700 }}>🏃‍♂️ مدة تأخير الحضور:</span>
                        <div style={{ fontWeight: 900, color: '#dc2626', fontSize: '16px', marginTop: '4px' }}>
                          +{previewModalReq.lateArrivalMinutes || previewModalReq.latenessMinutes || 0} دقيقة
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#7f1d1d', marginTop: '2px' }}>
                          بعد بداية الوردية المجدولة
                        </div>
                      </div>

                      <div style={{ background: '#f0fdf4', padding: '12px 14px', borderRadius: '10px', border: '1px solid #86efac' }}>
                        <span style={{ fontSize: '12px', color: '#166534', fontWeight: 700 }}>⏳ الاستمرار بعد نهاية الوردية:</span>
                        <div style={{ fontWeight: 900, color: '#15803d', fontSize: '16px', marginTop: '4px' }}>
                          +{previewModalReq.lateDepartureMinutes || 0} دقيقة
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#166534', marginTop: '2px' }}>
                          بعد نهاية الوردية المجدولة
                        </div>
                      </div>
                    </div>

                    <div style={{ background: '#ffffff', padding: '14px', borderRadius: '10px', border: '1px solid #fed7aa' }}>
                      <div style={{ fontWeight: 800, fontSize: '13px', color: '#9a3412', marginBottom: '8px' }}>
                        📌 الأثر التشغيلي عند اتخاذ القرار:
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px', fontSize: '12.5px' }}>
                        <div style={{ background: '#f0fdf4', padding: '10px 12px', borderRadius: '8px', border: '1px solid #bbf7d0', color: '#166534', lineHeight: 1.6 }}>
                          <strong style={{ display: 'block', marginBottom: '3px' }}>✓ في حالة الموافقة:</strong>
                          اعتماد صافي ساعات العمل الفعلية للموظف ({previewModalReq.actualWorkedHours || previewModalReq.hours || '—'} ساعة)، واحتساب أي ساعات زائدة عن ساعات العمل الأساسية كساعات إضافية، وإعفاء الموظف من جزاء التأخير لهذا اليوم.
                        </div>
                        <div style={{ background: '#fef2f2', padding: '10px 12px', borderRadius: '8px', border: '1px solid #fecaca', color: '#991b1b', lineHeight: 1.6 }}>
                          <strong style={{ display: 'block', marginBottom: '3px' }}>✕ في حالة الرفض:</strong>
                          استبعاد الساعات التي عملها الموظف بعد نهاية ورديته الرسمية، واحتساب الساعات الواقعة داخل نطاق الوردية فقط، مع إبقاء تطبيق لائحة جزاء التأخير.
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── OVERTIME DETAILS (ساعات إضافية - بدون أي بيانات مالية) ── */}
                {isOvertime && (
                  <div style={{ background: '#f0fdf4', padding: '18px', borderRadius: '14px', border: '1.5px solid #86efac', boxShadow: '0 2px 10px rgba(22, 101, 52, 0.06)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'gap 8px' }}>
                      <h4 style={{ margin: 0, color: '#166534', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>⭐</span>
                        <span>تفاصيل ساعات العمل الإضافية:</span>
                      </h4>
                      <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                        {previewModalReq.earlyOtHours > 0 && previewModalReq.lateOtHours > 0 ? 'إضافي قبل وبعد الوردية' : 'إضافي وردية'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #bbf7d0' }}>
                        <span style={{ fontSize: '12px', color: '#166534', fontWeight: 600 }}>📅 الوردية المجدولة:</span>
                        <div style={{ fontWeight: 800, color: '#14532d', fontSize: '14px', marginTop: '4px' }}>
                          من <strong>{previewModalReq.scheduledStart || '—'}</strong> إلى <strong>{previewModalReq.scheduledEnd || '—'}</strong>
                        </div>
                        <div style={{ fontSize: '12px', color: '#15803d', marginTop: '2px' }}>
                          ساعات الوردية: {previewModalReq.scheduledHours || 8} ساعات
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #bbf7d0' }}>
                        <span style={{ fontSize: '12px', color: '#166534', fontWeight: 600 }}>⏱️ البصمة الفعلية المسجلة:</span>
                        <div style={{ fontWeight: 800, color: '#14532d', fontSize: '14px', marginTop: '4px' }}>
                          دخول: <strong>{previewModalReq.timeIn || previewModalReq.actualIn || '—'}</strong> ⬅️ خروج: <strong>{previewModalReq.timeOut || previewModalReq.actualOut || '—'}</strong>
                        </div>
                        <div style={{ fontSize: '12px', color: '#15803d', marginTop: '2px' }}>
                          إجمالي الحضور الفعلي: {previewModalReq.actualWorkedHours || previewModalReq.netHours || '—'} ساعة
                        </div>
                      </div>

                      {(previewModalReq.earlyOtHours > 0 || previewModalReq.earlyArrivalMinutes > 0) && (
                        <div style={{ background: '#eff6ff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                          <span style={{ fontSize: '12px', color: '#1e40af', fontWeight: 700 }}>🌅 إضافي الحضور المبكر:</span>
                          <div style={{ fontWeight: 900, color: '#1d4ed8', fontSize: '16px', marginTop: '4px' }}>
                            +{previewModalReq.earlyOtHours || ((previewModalReq.earlyArrivalMinutes || 0) / 60).toFixed(2)} ساعة
                          </div>
                          <div style={{ fontSize: '11.5px', color: '#1e40af', marginTop: '2px' }}>
                            تبكير {previewModalReq.earlyArrivalMinutes || 0} دقيقة قبل الوردية
                          </div>
                        </div>
                      )}

                      {(previewModalReq.lateOtHours > 0 || previewModalReq.lateDepartureMinutes > 0) && (
                        <div style={{ background: '#eff6ff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                          <span style={{ fontSize: '12px', color: '#1e40af', fontWeight: 700 }}>🌆 إضافي الانصراف المتأخر:</span>
                          <div style={{ fontWeight: 900, color: '#1d4ed8', fontSize: '16px', marginTop: '4px' }}>
                            +{previewModalReq.lateOtHours || ((previewModalReq.lateDepartureMinutes || 0) / 60).toFixed(2)} ساعة
                          </div>
                          <div style={{ fontSize: '11.5px', color: '#1e40af', marginTop: '2px' }}>
                            تأخير {previewModalReq.lateDepartureMinutes || 0} دقيقة بعد الوردية
                          </div>
                        </div>
                      )}

                      <div style={{ background: '#dcfce7', padding: '12px 14px', borderRadius: '10px', border: '1.5px solid #16a34a' }}>
                        <span style={{ fontSize: '12px', color: '#166534', fontWeight: 800 }}>⭐ إجمالي الساعات الإضافية:</span>
                        <div style={{ fontWeight: 900, color: '#15803d', fontSize: '18px', marginTop: '4px' }}>
                          +{previewModalReq.overtimeHours || previewModalReq.hours || 0} ساعة
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#166534', marginTop: '2px' }}>
                          معتمدة على الوردية وملف الموظف
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* 4. Reason & Notes Card */}
                <div style={{ background: '#fff', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                  <h4 style={{ margin: '0 0 8px', color: 'var(--primary-dark)', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    📝 شرح الطلب والسبب المذكور:
                  </h4>
                  <div style={{ lineHeight: 1.7, color: '#334155', background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0', whiteSpace: 'pre-wrap' }}>
                    {previewModalReq.reason || previewModalReq.details || previewModalReq.notes || previewModalReq.subject || 'لا يوجد شرح أو سبب إضافي مذكور'}
                  </div>

                  {(() => {
                    const attData = previewModalReq.attachmentData || previewModalReq.photoUrl || previewModalReq.videoUrl || previewModalReq.attachment || previewModalReq.fileData || previewModalReq.fileUrl || previewModalReq.mediaUrl;
                    const attName = previewModalReq.attachmentName || previewModalReq.fileName || (typeof attData === 'string' && attData.startsWith('data:video/') ? 'فيديو توثيق المخالفة.mp4' : typeof attData === 'string' && attData.startsWith('data:application/pdf') ? 'مستند_التحقيق.pdf' : 'مستند / مرفق رسمي');
                    const attType = previewModalReq.attachmentType || (
                      (typeof attData === 'string' && (attData.startsWith('data:image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(attData) || previewModalReq.photoUrl)) ? 'image' :
                        (typeof attData === 'string' && (attData.startsWith('data:application/pdf') || /\.pdf$/i.test(attData) || /\.pdf$/i.test(attName))) ? 'pdf' :
                          (typeof attData === 'string' && (attData.startsWith('data:video/') || /\.(mp4|webm|mov|ogg)$/i.test(attData) || previewModalReq.videoUrl)) ? 'video' :
                            'image'
                    );

                    if (!attData) return null;

                    return (
                      <div style={{ marginTop: '14px', background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1.5px solid #e2e8f0' }}>
                        <h5 style={{ margin: '0 0 10px', fontSize: '13.5px', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800 }}>
                          <span>📎</span>
                          <span>المرفق التوثيقي المرفوع (صورة / فيديو / مستند):</span>
                          {attName && <span style={{ color: '#2563eb', fontSize: '12px', fontWeight: 600 }}>({attName})</span>}
                        </h5>

                        {attType === 'image' && (
                          <div style={{ textAlign: 'center', background: '#0f172a', padding: '10px', borderRadius: '8px', boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.2)' }}>
                            <img
                              src={attData}
                              alt={attName}
                              style={{ maxWidth: '100%', maxHeight: '350px', objectFit: 'contain', borderRadius: '6px', cursor: 'pointer' }}
                              onClick={() => setLightboxPhoto({
                                url: attData,
                                title: attName || `مرفق الطلب - ${previewModalReq.employeeName || ''}`
                              })}
                              title="انقر لفتح الصورة بالحجم الكامل"
                            />
                            <div style={{ color: '#94a3b8', fontSize: '11px', marginTop: '6px' }}>🔍 انقر على الصورة لفتحها بالحجم الكامل</div>
                          </div>
                        )}

                        {attType === 'pdf' && (
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#fef2f2', padding: '12px 16px', borderRadius: '10px', border: '1.5px solid #fecaca', flexWrap: 'wrap', gap: '10px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <span style={{ fontSize: '28px' }}>📄</span>
                              <div>
                                <strong style={{ color: '#991b1b', fontSize: '13.5px', display: 'block' }}>{attName || 'مستند PDF رسمي'}</strong>
                                <span style={{ fontSize: '11.5px', color: '#7f1d1d' }}>مستند PDF رسمي مرفق من مدير الفرع</span>
                              </div>
                            </div>
                            <a
                              href={attData}
                              download={attName || 'investigation_doc.pdf'}
                              target="_blank"
                              rel="noreferrer"
                              className="btn"
                              style={{ fontSize: '12.5px', padding: '6px 14px', background: '#dc2626', color: '#ffffff', fontWeight: 'bold', borderRadius: '8px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            >
                              👁️ فتح / تحميل ملف PDF
                            </a>
                          </div>
                        )}

                        {attType === 'video' && (
                          <div style={{ textAlign: 'center', background: '#0f172a', padding: '10px', borderRadius: '8px', boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.2)' }}>
                            <video
                              controls
                              src={attData}
                              style={{ maxHeight: '280px', maxWidth: '100%', borderRadius: '6px' }}
                            />
                            <div style={{ color: '#94a3b8', fontSize: '11px', marginTop: '6px' }}>🎥 مشغل فيديو توثيق المخالفة</div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Modal Actions Fixed Sticky Footer */}
              <div
                className="modal-card-footer"
                style={{
                  padding: '12px 20px',
                  borderTop: '1.5px solid var(--border)',
                  background: 'var(--surface, #ffffff)',
                  flexShrink: 0,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                  boxShadow: '0 -4px 12px rgba(0, 0, 0, 0.03)',
                  position: 'relative',
                  marginTop: 'auto',
                  width: '100%',
                  boxSizing: 'border-box'
                }}
              >
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ padding: '8px 18px', fontSize: '13px' }}
                  onClick={() => setPreviewModalReq(null)}
                >
                  ✕ إغلاق النافذة
                </button>

                {(() => {
                  const isModalDecided = previewModalReq.branchApproved ||
                    previewModalReq.branchRejected ||
                    previewModalReq.status === 'approved' ||
                    previewModalReq.status === 'paid' ||
                    previewModalReq.status === 'partial' ||
                    previewModalReq.adminApproved ||
                    previewModalReq.status === 'rejected' ||
                    previewModalReq.status === 'cancelled';

                  if (isModalDecided) {
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {(previewModalReq.status === 'rejected' || previewModalReq.branchRejected) ? (
                          <span className="badge badge-danger" style={{ fontSize: '13px', padding: '6px 14px' }}>
                            ✕ هذا الطلب تم رفضه
                          </span>
                        ) : (
                          <span className="badge badge-success" style={{ fontSize: '13px', padding: '6px 14px' }}>
                            ✓ هذا الطلب معتمد وموافق عليه
                          </span>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-start"
                        style={{ padding: '8px 20px', fontSize: '13.5px' }}
                        onClick={async () => {
                          const id = previewModalReq.id;
                          setPreviewModalReq(null);
                          await handleManagerApproveRequest(id);
                        }}
                      >
                        ✓ موافقة واعتماد مدير الفرع
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '8px 18px', fontSize: '13.5px', color: 'var(--danger)', border: '1px solid var(--danger)' }}
                        onClick={async () => {
                          const id = previewModalReq.id;
                          setPreviewModalReq(null);
                          await handleManagerRejectRequest(id);
                        }}
                      >
                        ✕ رفض الطلب
                      </button>
                    </div>
                  );
                })()}
              </div>

            </div>
          </div>
        );

        if (typeof document !== 'undefined' && document.body) {
          return createPortal(modalJSX, document.body);
        }
        return modalJSX;
      })()}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 2.5. BRANCH MONTHLY OPERATIONAL ROSTER TAB (A4 Landscape Print) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'branch-monthly-operational-roster' && (
        <div className="fade-in" style={{ width: '100%', marginBottom: '24px' }}>
          <BranchMonthlyRosterModule
            state={state}
            setState={setState}
            saveState={saveState}
            showToast={showToast}
            initialBranchId={currentBranch?.id}
            lockBranchId={currentBranch?.id}
            isBranchManager={true}
            onNavigateTab={(tab) => setActiveTab(tab === 'roster' ? 'branch-roster' : tab)}
            onSwitchSubTab={(tab) => setActiveTab(tab === 'roster' ? 'branch-roster' : tab)}
          />
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 3. BRANCH ROSTER TAB (With Preview Modal) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'branch-roster' && (
        <div className="card settings-card fade-in" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '17px', color: '#1e293b' }}>📅 الجدول الشهري لموظفي الفرع والموافقات</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: 'bold' }}>تحديد الشهر:</label>
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
                  style={{ padding: '5px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 'bold' }}
                />
              </div>
              <button
                className="btn btn-start"
                onClick={() => {
                  setRosterEditTargetEmp(null);
                  setShowRosterEditModal(true);
                }}
              >
                ✏️ طلب من الإدارة العليا تعديل جدول موظف
              </button>
            </div>
          </div>

          <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '16px' }}>
            ⚠️ تنبيه: أي تعديل أو إدخال لجدول موظف يتطلب موافقة كلاً من مدير الفرع والإدارة العليا معاً ليعتمد رسمياً.
          </p>

          {isMobileScreen ? (
            /* Mobile Roster Cards View */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {branchEmployees.length === 0 ? (
                <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '20px', fontSize: '13px' }}>لا يوجد موظفين بالفرع.</p>
              ) : (
                branchEmployees.map((emp) => {
                  const empIdStr = String(emp.id);
                  const empCodeStr = emp.code ? String(emp.code) : '';
                  const roster = (state.rosters || []).find(
                    (r) => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr)) && (r.month === selectedMonth || !r.month)
                  ) || findEmployeeRoster(emp.id, selectedMonth, state, currentBranch?.id);
                  const req = (state.requests || []).find(
                    (r) =>
                      (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr)) &&
                      (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') &&
                      (r.month === selectedMonth || !r.month)
                  );

                  const hasData = !!(roster || req);
                  const isApprovedReq = req?.status === 'approved' || req?.adminApproved;
                  const isApprovedRoster = roster?.status === 'approved' || roster?.adminApproved;

                  const isBranchApproved = roster?.branchApproved || req?.branchApproved || isApprovedReq || isApprovedRoster;
                  const isAdminApproved = roster?.adminApproved || req?.adminApproved || req?.status === 'approved' || roster?.status === 'approved';
                  const isFullyApproved = isApprovedReq || isApprovedRoster || (isBranchApproved && isAdminApproved);

                  return (
                    <div key={emp.id} style={{
                      border: '1px solid var(--border)',
                      borderRadius: '12px',
                      padding: '14px',
                      background: 'var(--surface)',
                      boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <div>
                          <h4 style={{ margin: 0, fontSize: '14px', fontWeight: '800' }}>{emp.name}</h4>
                          <span style={{ fontSize: '11px', color: 'var(--muted)' }}>كود: {emp.code} | شهر: {selectedMonth}</span>
                        </div>
                        <div>
                          {isFullyApproved ? (
                            <span className="approval-status-badge approved" style={{ fontSize: '11px' }}>🟢 معتمد ونشط</span>
                          ) : hasData ? (
                            <span className="approval-status-badge pending" style={{ fontSize: '11px' }}>🟡 قيد الاعتماد</span>
                          ) : (
                            <span style={{ color: 'var(--muted)', fontSize: '11.5px' }}>غير مدخل</span>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', background: 'var(--surface-muted)', padding: '8px 10px', borderRadius: '8px', marginBottom: '10px', fontSize: '11.5px' }}>
                        <div>
                          <span style={{ color: 'var(--muted)' }}>موافقة مدير الفرع: </span>
                          {isBranchApproved ? (
                            <strong style={{ color: '#16a34a' }}>🟢 معتمد</strong>
                          ) : hasData ? (
                            <strong style={{ color: '#d97706' }}>⏳ بانتظار توقيعك</strong>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>—</span>
                          )}
                        </div>
                        <div>
                          <span style={{ color: 'var(--muted)' }}>موافقة الإدارة العليا: </span>
                          {isAdminApproved || isFullyApproved ? (
                            <strong style={{ color: '#16a34a' }}>🟢 معتمد</strong>
                          ) : hasData ? (
                            <strong style={{ color: '#d97706' }}>⏳ بانتظار الإدارة العليا</strong>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>—</span>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ flex: 1, padding: '6px 0', fontSize: '12px', border: '1px solid var(--border)' }}
                          onClick={() => setPreviewRosterEmp(emp)}
                        >
                          👁️ معاينة
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ flex: 1, padding: '6px 0', fontSize: '12px', border: '1px solid #93c5fd', background: '#eff6ff', color: '#1e40af', fontWeight: 700 }}
                          onClick={() => {
                            setRosterEditTargetEmp(emp);
                            setShowRosterEditModal(true);
                          }}
                        >
                          ✏️ إعداد/تعديل
                        </button>
                        {hasData && !isBranchApproved && (
                          <button
                            type="button"
                            className="btn btn-start"
                            style={{ flex: 1, padding: '6px 0', fontSize: '12px' }}
                            onClick={() => handleApproveRoster(roster?.id || req?.id || emp.id)}
                          >
                            ✓ موافقة
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            /* Desktop Roster Table View */
            <div className="table-responsive">
              <table className="bylaws-table">
                <thead>
                  <tr>
                    <th>الموظف</th>
                    <th>الشهر</th>
                    <th>موافقة مدير الفرع</th>
                    <th>موافقة الإدارة العليا</th>
                    <th>الحالة النهائية</th>
                    <th>الإجراءات والمعاينة</th>
                  </tr>
                </thead>
                <tbody>
                  {branchEmployees.length === 0 ? (
                    <tr><td colSpan="6" style={{ textAlign: 'center', padding: '20px' }}>لا يوجد موظفين بالفرع.</td></tr>
                  ) : (
                    branchEmployees.map((emp) => {
                      const empIdStr = String(emp.id);
                      const empCodeStr = emp.code ? String(emp.code) : '';

                      // 1. Check in state.rosters or via findEmployeeRoster
                      const roster = (state.rosters || []).find(
                        (r) => (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr)) && (r.month === selectedMonth || !r.month)
                      ) || findEmployeeRoster(emp.id, selectedMonth, state, currentBranch?.id);

                      // 2. Check in state.requests
                      const req = (state.requests || []).find(
                        (r) =>
                          (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr)) &&
                          (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') &&
                          (r.month === selectedMonth || !r.month)
                      );

                      const hasData = !!(roster || req);
                      const isApprovedReq = req?.status === 'approved' || req?.adminApproved;
                      const isApprovedRoster = roster?.status === 'approved' || roster?.adminApproved;

                      const isBranchApproved = roster?.branchApproved || req?.branchApproved || isApprovedReq || isApprovedRoster;
                      const isAdminApproved = roster?.adminApproved || req?.adminApproved || req?.status === 'approved' || roster?.status === 'approved';
                      const isFullyApproved = isApprovedReq || isApprovedRoster || (isBranchApproved && isAdminApproved);

                      return (
                        <tr key={emp.id}>
                          <td style={{ fontWeight: '700' }}>{emp.name} ({emp.code})</td>
                          <td>{selectedMonth}</td>
                          <td>
                            {isBranchApproved ? (
                              <span style={{ color: '#16a34a', fontWeight: '700' }}>🟢 معتمد من مدير الفرع</span>
                            ) : hasData ? (
                              <span style={{ color: '#d97706', fontWeight: '700' }}>⏳ يحتاج توقيعك</span>
                            ) : (
                              <span style={{ color: 'var(--muted)' }}>لم يتم إنشاء جدول</span>
                            )}
                          </td>
                          <td>
                            {isAdminApproved || isFullyApproved ? (
                              <span style={{ color: '#16a34a', fontWeight: '700' }}>🟢 معتمد من الإدارة العليا</span>
                            ) : hasData ? (
                              <span style={{ color: '#d97706', fontWeight: '700' }}>⏳ بانتظار الإدارة العليا</span>
                            ) : (
                              <span style={{ color: 'var(--muted)' }}>—</span>
                            )}
                          </td>
                          <td>
                            {isFullyApproved ? (
                              <span className="approval-status-badge approved">🟢 معتمد ونشط</span>
                            ) : hasData ? (
                              <span className="approval-status-badge pending">🟡 قيد الاعتماد الثنائي</span>
                            ) : (
                              <span style={{ color: 'var(--muted)' }}>غير مدخل</span>
                            )}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                              <button
                                className="btn btn-ghost"
                                style={{ padding: '4px 10px', fontSize: '12px' }}
                                onClick={() => setPreviewRosterEmp(emp)}
                              >
                                👁️ معاينة الجدول
                              </button>
                              <button
                                className="btn btn-ghost"
                                style={{ padding: '4px 10px', fontSize: '12px', border: '1px solid #93c5fd', background: '#eff6ff', color: '#1e40af', fontWeight: 700 }}
                                onClick={() => {
                                  setRosterEditTargetEmp(emp);
                                  setShowRosterEditModal(true);
                                }}
                              >
                                ✏️ إعداد/تعديل
                              </button>
                              {hasData && !isBranchApproved && (
                                <button className="btn btn-start" style={{ padding: '4px 10px', fontSize: '12px' }} onClick={() => handleApproveRoster(roster?.id || req?.id || emp.id)}>
                                  ✓ توقيع بالموافقة
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Roster Preview Modal */}
          {previewRosterEmp && renderInPortal(
            <div
              className="modal-backdrop"
              onClick={() => setPreviewRosterEmp(null)}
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
                overflowY: 'auto',
                overflowX: 'hidden',
                padding: '12px 10px',
                background: 'rgba(15, 23, 42, 0.85)',
                backdropFilter: 'blur(8px)',
                boxSizing: 'border-box'
              }}
            >
              <div
                className="modal-content card"
                onClick={(e) => e.stopPropagation()}
                style={{
                  maxWidth: 'min(1050px, 96vw)',
                  width: '96%',
                  height: 'calc(100dvh - 28px)',
                  maxHeight: 'calc(100dvh - 28px)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  padding: 0,
                  borderRadius: '16px',
                  margin: 'auto',
                  background: 'var(--surface, #ffffff)',
                  boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0, background: 'var(--surface)' }}>
                  <h3 style={{ margin: 0, fontSize: '16px', color: 'var(--primary-dark)', fontWeight: 'bold' }}>📅 معاينة جدول الموظف: {previewRosterEmp.name} ({selectedMonth})</h3>
                  <button className="btn btn-ghost" style={{ padding: '6px 12px', fontSize: '14px' }} onClick={() => setPreviewRosterEmp(null)}>✕ إغلاق</button>
                </div>

                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '20px', WebkitOverflowScrolling: 'touch' }}>
                  {(() => {
                    const resolvedRoster = (state.rosters || []).find((r) =>
                      r && (String(r.employeeId) === String(previewRosterEmp?.id) || (previewRosterEmp?.code && String(r.employeeCode || r.employeeId) === String(previewRosterEmp.code))) &&
                      (r.month === selectedMonth || !r.month)
                    ) || findEmployeeRoster(previewRosterEmp?.id, selectedMonth, state, currentBranch?.id);

                    const scheduleMap = resolvedRoster?.schedule || resolvedRoster?.newSchedule || previewRosterEmp?.roster?.schedule || previewRosterEmp?.weeklySchedule;
                    if (!scheduleMap || typeof scheduleMap !== 'object' || Object.keys(scheduleMap).length === 0) {
                      return <p style={{ color: 'var(--muted)', textAlign: 'center', padding: '20px' }}>لم يتم إدخال جدول شهري لهذا الموظف عن شهر {selectedMonth}.</p>;
                    }
                    return (
                      <div className="table-responsive">
                        <table className="bylaws-table">
                          <thead>
                            <tr>
                              <th>اليوم</th>
                              <th>نوع اليوم / الحضور</th>
                              <th>وقت الحضور</th>
                              <th>وقت الانصراف</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(scheduleMap).map(([dayName, sch]) => {
                              if (!sch) return null;
                              const isOff = sch.type === 'off' || sch.isOff === true;
                              const isSwapped = Boolean(sch.isSwapped);

                              return (
                                <tr key={dayName} style={{ background: isSwapped ? 'rgba(245, 158, 11, 0.08)' : (isOff ? '#fef2f2' : 'transparent') }}>
                                  <td style={{ fontWeight: '700' }}>
                                    {dayName}
                                    {isSwapped && (
                                      <span style={{ display: 'block', marginTop: '2px', background: '#fef3c7', color: '#b45309', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold' }}>
                                        🔄 تبديل مع {sch.swappedWithName || 'الزميل'}
                                      </span>
                                    )}
                                  </td>
                                  <td>
                                    {isSwapped ? (
                                      <div>
                                        <span style={{ color: isOff ? '#dc2626' : '#16a34a', fontWeight: '700' }}>
                                          {isOff ? '🔴 راحة (بعد التبديل)' : '🟢 يوم عمل (بعد التبديل)'}
                                        </span>
                                        <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                          قبل التبديل: {sch.prevType === 'off' ? '🔴 راحة' : `🟢 وردية (${sch.prevStart || ''} - ${sch.prevEnd || ''})`}
                                        </div>
                                      </div>
                                    ) : isOff ? (
                                      <span style={{ color: '#dc2626', fontWeight: '700' }}>🔴 راحة أسبوعية</span>
                                    ) : (
                                      <span style={{ color: '#16a34a', fontWeight: '700' }}>🟢 يوم عمل</span>
                                    )}
                                  </td>
                                  <td>
                                    {isOff ? '—' : sch.start}
                                    {isSwapped && (
                                      <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                        قبل: {sch.prevType === 'off' ? 'راحة' : (sch.prevStart || '—')}
                                      </div>
                                    )}
                                  </td>
                                  <td>
                                    {isOff ? '—' : sch.end}
                                    {isSwapped && (
                                      <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                        قبل: {sch.prevType === 'off' ? 'راحة' : (sch.prevEnd || '—')}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </div>

                {/* Fixed Sticky Footer */}
                <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end', boxShadow: '0 -4px 12px rgba(0,0,0,0.03)' }}>
                  <button type="button" className="btn btn-ghost" onClick={() => setPreviewRosterEmp(null)} style={{ padding: '8px 20px', fontSize: '13px' }}>
                    ✕ إغلاق النافذة
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 5. MANAGER PERMISSIONS TAB (Personal) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'permissions' && (
        <EmployeePermissionsModule
          emp={managerEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          selectedMonth={selectedMonth}
          targetApproval="admin_only"
        />
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 6. MANAGER VIOLATIONS / ADJUSTMENTS TAB (Personal) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'violations' && (
        <div className="card settings-card fade-in" style={{ padding: '20px' }}>
          <h3 style={{ margin: '0 0 16px', fontSize: '17px', color: '#1e293b' }}>⚖️ سجل المكافآت والخصومات الخاصة بك (مدير الفرع)</h3>
          <div className="table-responsive">
            <table className="bylaws-table">
              <thead>
                <tr>
                  <th>التاريخ</th>
                  <th>نوع الإجراء</th>
                  <th>المبلغ / الساعات</th>
                  <th>السبب / البيان</th>
                </tr>
              </thead>
              <tbody>
                {(state.adjustments || []).filter((a) => a && a.employeeId === managerEmp?.id && matchesDateRange(a.date)).length === 0 ? (
                  <tr><td colSpan="4" style={{ textAlign: 'center', color: 'var(--muted)', padding: '20px' }}>لا توجد مكافآت أو خصومات مسجلة باسمك في هذه الفترة.</td></tr>
                ) : (
                  (state.adjustments || []).filter((a) => a && a.employeeId === managerEmp?.id && matchesDateRange(a.date)).map((a) => (
                    <tr key={a?.id || Math.random()}>
                      <td>{a?.date}</td>
                      <td><span className={`badge ${a?.type === 'bonus' ? 'badge-success' : 'badge-danger'}`}>{a?.type === 'bonus' ? 'مكافأة' : 'خصم'}</span></td>
                      <td style={{ fontWeight: '700' }}>{a?.amount} ج.م</td>
                      <td>{a?.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 7. EMPLOYEES ADJUSTMENTS TAB (Finance Dropdown: المكافآت والخصومات) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'emp-violations' && (() => {
        const branchEmpIdsSet = new Set(branchEmployees.flatMap((e) => [String(e.id), e.code ? String(e.code) : ''].filter(Boolean)));
        const currentBranchIdStr = String(currentBranch?.id || '');

        const matchesEmpFilter = (item) => {
          if (adjEmpFilter === 'all') return true;
          return String(item?.employeeId) === String(adjEmpFilter);
        };

        const adjReqMap = new Map();
        [...(branchSentRequests || []), ...(branchRequests || [])].forEach((r) => {
          if (!r || !r.id) return;
          if (!(isPlainAdjustmentRequest(r) || r.type === 'disciplinary_penalty' || r.subType === 'disciplinary_penalty')) return;
          if (!matchesDateRange(r.date || r.createdAt)) return;
          if (!matchesEmpFilter(r)) return;
          const rIdStr = String(r.id);
          if (!adjReqMap.has(rIdStr)) adjReqMap.set(rIdStr, r);
        });
        const sentAdjRequests = Array.from(adjReqMap.values())
          .sort((a, b) => getRequestSortTime(b) - getRequestSortTime(a));

        const sentReqIdsSet = new Set(sentAdjRequests.map((r) => String(r.id)));
        const appliedAdjustments = (state.adjustments || [])
          .filter((a) => {
            if (!a || !matchesDateRange(a.date || a.createdAt) || !matchesEmpFilter(a)) return false;
            const belongsToBranchEmp = branchEmpIdsSet.has(String(a.employeeId || '')) || (a.employeeCode && branchEmpIdsSet.has(String(a.employeeCode)));
            const belongsToBranch = !a.branchId || String(a.branchId) === currentBranchIdStr;
            if (!belongsToBranchEmp && !belongsToBranch) return false;
            if (a.requestId && sentReqIdsSet.has(String(a.requestId))) return true;
            return belongsToBranchEmp;
          })
          .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')));

        const pendingCount = sentAdjRequests.filter((r) => r.status === 'pending_admin' || r.status === 'pending_branch' || r.status === 'pending').length;
        const appliedBonusCount = appliedAdjustments.filter((a) => normalizeAdjustmentKind(a) === 'bonus').length;
        const appliedPenaltyCount = appliedAdjustments.filter((a) => normalizeAdjustmentKind(a) !== 'bonus').length;

        const renderStatusPill = (r) => {
          if (r.status === 'modified') {
            return <span className="approval-status-badge approved">✏️ معتمد بتعديل من الإدارة</span>;
          }
          if (r.status === 'approved' || r.adminApproved) {
            return <span className="approval-status-badge approved">🟢 معتمد وتم تطبيقه على الأجر</span>;
          }
          if (r.status === 'pending_admin') {
            return <span className="approval-status-badge pending">🟡 بانتظار موافقة الإدارة العليا</span>;
          }
          if (r.status === 'pending_branch') {
            return <span className="approval-status-badge pending">🟡 بانتظار موافقة مدير الفرع</span>;
          }
          if (r.status === 'pending') {
            return <span className="approval-status-badge pending">🟡 قيد الاعتماد والمراجعة</span>;
          }
          if (r.status === 'rejected') {
            return <span className="approval-status-badge rejected">🔴 مرفوض من الإدارة العليا</span>;
          }
          if (r.status === 'cancelled' || r.isCancelled) {
            return <span className="approval-status-badge rejected">🚫 ملغى</span>;
          }
          return <span className="approval-status-badge pending">⏳ قيد المراجعة</span>;
        };

        return (
          <div className="card settings-card fade-in" style={{ padding: isMobileScreen ? '14px' : '20px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
            {/* Header & Quick Popup Trigger */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: '17px', color: '#1e293b', fontWeight: 800 }}>
                  ⚖️ المكافآت والخصومات لموظفي الفرع
                </h3>
                <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--muted)' }}>
                  متابعة جميع المكافآت والخصومات على موظفي الفرع وسجل الطلبات المرسلة وحالتها مع حماية السرية المالية
                </p>
              </div>
              <button
                type="button"
                className="btn btn-start"
                style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', fontWeight: 800, padding: '8px 16px' }}
                onClick={() => openBranchAdjustmentModal('bonus')}
              >
                ➕ تسجيل طلب مكافأة / خصم (نافذة منبثقة)
              </button>
            </div>

            {/* KPI Summary Cards (Zero Salary Leak) */}
            <div style={{ display: 'grid', gridTemplateColumns: isMobileScreen ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: '10px' }}>
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '11.5px', color: '#15803d', fontWeight: 700 }}>🎁 مكافآت معتمدة بالفرع</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#166534', marginTop: '4px' }}>{appliedBonusCount} بند</div>
              </div>
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '11.5px', color: '#b91c1c', fontWeight: 700 }}>🔻 خصومات معتمدة بالفرع</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#991b1b', marginTop: '4px' }}>{appliedPenaltyCount} بند</div>
              </div>
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '11.5px', color: '#b45309', fontWeight: 700 }}>🟡 طلبات بانتظار الإدارة</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#92400e', marginTop: '4px' }}>{pendingCount} طلب</div>
              </div>
              <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px' }}>
                <div style={{ fontSize: '11.5px', color: '#334155', fontWeight: 700 }}>📤 إجمالي الطلبات المرسلة</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{sentAdjRequests.length} طلب</div>
              </div>
            </div>

            {/* Inline Request Form with 3 Units & Strict Salary Privacy */}
            <form onSubmit={handleSubmitEmployeeAdjustment} style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
              <h4 style={{ margin: '0 0 12px', fontSize: '14px', fontWeight: '800', color: '#0f172a' }}>➕ تقديم طلب مكافأة أو خصم لموظف</h4>
              <div className="field" style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '12px', fontWeight: 800, display: 'block', marginBottom: '4px' }}>👤 الموظف</label>
                <select value={adjEmpId} onChange={(e) => setAdjEmpId(e.target.value)} required style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}>
                  <option value="">-- اختر الموظف --</option>
                  {branchEmployees.map((e) => (
                    <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                  ))}
                </select>
              </div>

              <AdjustmentUnitInputCard
                kind={adjType}
                onChangeKind={setAdjType}
                unitType={adjUnitType}
                onChangeUnitType={(u) => {
                  setAdjUnitType(u);
                  setAdjAmount('');
                }}
                unitValue={adjAmount}
                onChangeUnitValue={setAdjAmount}
                date={adjDate}
                onChangeDate={setAdjDate}
                reason={adjReason}
                onChangeReason={setAdjReason}
                viewerRole="branch"
                showQuickReasons
              />

              <div style={{ marginTop: '14px', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn btn-start"
                  style={{ background: adjType === 'penalty' ? '#dc2626' : '#16a34a', fontWeight: 800 }}
                >
                  📤 إرسال الطلب للإدارة العليا للاعتماد
                </button>
              </div>
            </form>

            {/* View Sub-Filters & Employee Filter */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {[
                  { id: 'all', label: `📊 عرض الكل (${sentAdjRequests.length + appliedAdjustments.length})` },
                  { id: 'requests', label: `📤 الطلبات المرسلة وحالتها (${sentAdjRequests.length})` },
                  { id: 'applied', label: `✅ المكافآت والخصومات المعتمدة (${appliedAdjustments.length})` }
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setAdjViewFilter(f.id)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '8px',
                      border: adjViewFilter === f.id ? '1.5px solid #0d9488' : '1px solid var(--border)',
                      background: adjViewFilter === f.id ? '#ccfbf1' : '#fff',
                      color: adjViewFilter === f.id ? '#0f766e' : '#475569',
                      fontWeight: adjViewFilter === f.id ? 800 : 600,
                      fontSize: '12px',
                      cursor: 'pointer'
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <select
                value={adjEmpFilter}
                onChange={(e) => setAdjEmpFilter(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12px', background: '#fff' }}
              >
                <option value="all">👥 جميع موظفي الفرع</option>
                {branchEmployees.map((e) => (
                  <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                ))}
              </select>
            </div>

            {/* Section 1: Sent Requests & Higher Mgmt Status */}
            {(adjViewFilter === 'all' || adjViewFilter === 'requests') && (
              <div>
                <h4 style={{ margin: '4px 0 10px', fontSize: '14.5px', fontWeight: 800, color: '#0f172a' }}>
                  📤 سجل الطلبات المرسلة وحالتها لدى الإدارة العليا ({sentAdjRequests.length})
                </h4>
                {isMobileScreen ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {sentAdjRequests.length === 0 ? (
                      <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '16px', fontSize: '13px' }}>لا توجد طلبات مكافآت أو خصومات مسجلة في هذه الفترة.</p>
                    ) : (
                      sentAdjRequests.map((r) => {
                        const kind = normalizeAdjustmentKind(r);
                        const disp = formatAdjustmentDisplayForRole(r, 'branch');
                        return (
                          <div key={r.id} style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', background: 'var(--surface)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                              <div>
                                <h4 style={{ margin: 0, fontSize: '14px', fontWeight: '800' }}>{r.employeeName || 'موظف'}</h4>
                                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>📅 {String(r.date || r.createdAt || '').slice(0, 10) || '—'}</span>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                                <span className={`badge ${kind === 'bonus' ? 'badge-success' : 'badge-danger'}`} style={{ fontSize: '11.5px', fontWeight: 800 }}>
                                  {kind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'}
                                </span>
                                <strong style={{ fontSize: '13px', color: kind === 'bonus' ? '#16a34a' : '#dc2626' }}>{disp.primaryText}</strong>
                              </div>
                            </div>
                            {disp.isMasked && (
                              <div style={{ fontSize: '11px', color: '#475569', background: '#f1f5f9', padding: '4px 8px', borderRadius: '6px', marginBottom: '6px' }}>
                                {disp.secondaryNote}
                              </div>
                            )}
                            {(r.reason || r.details) && (
                              <div style={{ background: 'var(--surface-muted)', padding: '8px 10px', borderRadius: '8px', fontSize: '12px', marginBottom: '8px' }}>
                                {r.reason || r.details}
                              </div>
                            )}
                            {r.adminNotes && (
                              <div style={{ fontSize: '11.5px', color: '#1d4ed8', background: '#eff6ff', padding: '5px 8px', borderRadius: '6px', marginBottom: '8px' }}>
                                💬 ملاحظة الإدارة: {r.adminNotes}
                              </div>
                            )}
                            <div style={{ fontSize: '11px', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                              {renderStatusPill(r)}
                              {r.modifiedByAdmin && (
                                <span style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 7px', borderRadius: '6px', fontWeight: 700 }}>
                                  ✏️ مُعدّل من الإدارة العليا
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="bylaws-table">
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>الموظف</th>
                          <th>نوع الإجراء</th>
                          <th>القيمة / المدة</th>
                          <th>السبب وملاحظة الإدارة</th>
                          <th>حالة الإدارة العليا</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sentAdjRequests.length === 0 ? (
                          <tr><td colSpan="6" style={{ textAlign: 'center', padding: '20px' }}>لا توجد طلبات مكافآت أو خصومات مسجلة في هذه الفترة.</td></tr>
                        ) : (
                          sentAdjRequests.map((r) => {
                            const kind = normalizeAdjustmentKind(r);
                            const disp = formatAdjustmentDisplayForRole(r, 'branch');
                            return (
                              <tr key={r.id}>
                                <td>{String(r.date || r.createdAt || '').slice(0, 10) || '—'}</td>
                                <td style={{ fontWeight: '700' }}>{r.employeeName || 'موظف'}</td>
                                <td>
                                  <span className={`badge ${kind === 'bonus' ? 'badge-success' : 'badge-danger'}`}>
                                    {kind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'}
                                  </span>
                                  {r.modifiedByAdmin && (
                                    <span style={{ display: 'inline-block', marginRight: '5px', fontSize: '10.5px', background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 6px', borderRadius: '5px', fontWeight: 700 }}>
                                      ✏️ مُعدّل
                                    </span>
                                  )}
                                </td>
                                <td style={{ fontWeight: '700' }}>
                                  <div>{disp.primaryText}</div>
                                  {disp.isMasked && <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 600 }}>🔒 قيمة مالية محجوبة للسرية</div>}
                                </td>
                                <td>
                                  <div>{r.reason || r.details || '—'}</div>
                                  {r.adminNotes && <div style={{ fontSize: '11px', color: '#1d4ed8', marginTop: '2px' }}>💬 الإدارة: {r.adminNotes}</div>}
                                </td>
                                <td>{renderStatusPill(r)}</td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Section 2: Applied Employee Bonuses & Deductions in Branch */}
            {(adjViewFilter === 'all' || adjViewFilter === 'applied') && (
              <div>
                <h4 style={{ margin: '6px 0 10px', fontSize: '14.5px', fontWeight: 800, color: '#0f172a' }}>
                  ✅ جميع المكافآت والخصومات المعتمدة على موظفي الفرع ({appliedAdjustments.length})
                </h4>
                {isMobileScreen ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {appliedAdjustments.length === 0 ? (
                      <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '16px', fontSize: '13px' }}>لا توجد مكافآت أو خصومات معتمدة في هذه الفترة.</p>
                    ) : (
                      appliedAdjustments.map((adj, idx) => {
                        const kind = normalizeAdjustmentKind(adj);
                        const disp = formatAdjustmentDisplayForRole(adj, 'branch');
                        return (
                          <div key={adj.id || idx} style={{ border: '1px solid var(--border)', borderRadius: '12px', padding: '13px', background: 'var(--surface)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                              <div>
                                <div style={{ fontWeight: 800, fontSize: '13.5px' }}>{adj.employeeName || 'موظف'}</div>
                                <div style={{ fontSize: '11px', color: 'var(--muted)' }}>📅 {String(adj.date || adj.createdAt || '').slice(0, 10) || '—'}</div>
                              </div>
                              <div style={{ textAlign: 'left' }}>
                                <span className={`badge ${kind === 'bonus' ? 'badge-success' : 'badge-danger'}`} style={{ fontSize: '11px' }}>
                                  {kind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'}
                                </span>
                                <div style={{ fontWeight: 800, fontSize: '13px', marginTop: '3px', color: kind === 'bonus' ? '#15803d' : '#b91c1c' }}>
                                  {disp.primaryText}
                                </div>
                              </div>
                            </div>
                            <div style={{ fontSize: '12px', color: 'var(--text)', background: 'var(--surface-muted)', padding: '6px 9px', borderRadius: '7px' }}>
                              {adj.reason || adj.description || adj.details || '—'}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="bylaws-table">
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>الموظف</th>
                          <th>النوع</th>
                          <th>القيمة / المدة</th>
                          <th>السبب / الوصف</th>
                          <th>المصدر / الاعتماد</th>
                        </tr>
                      </thead>
                      <tbody>
                        {appliedAdjustments.length === 0 ? (
                          <tr><td colSpan="6" style={{ textAlign: 'center', padding: '20px' }}>لا توجد مكافآت أو خصومات معتمدة في هذه الفترة.</td></tr>
                        ) : (
                          appliedAdjustments.map((adj, idx) => {
                            const kind = normalizeAdjustmentKind(adj);
                            const disp = formatAdjustmentDisplayForRole(adj, 'branch');
                            return (
                              <tr key={adj.id || idx}>
                                <td>{String(adj.date || adj.createdAt || '').slice(0, 10) || '—'}</td>
                                <td style={{ fontWeight: 700 }}>{adj.employeeName || 'موظف'}</td>
                                <td>
                                  <span className={`badge ${kind === 'bonus' ? 'badge-success' : 'badge-danger'}`}>
                                    {kind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'}
                                  </span>
                                </td>
                                <td style={{ fontWeight: 700 }}>
                                  <div>{disp.primaryText}</div>
                                  {disp.isMasked && <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 600 }}>🔒 قيمة مالية محجوبة للسرية</div>}
                                </td>
                                <td>{adj.reason || adj.description || adj.details || '—'}</td>
                                <td>
                                  <span className="approval-status-badge approved">
                                    {adj.requestId ? '🟢 طلب معتمد من الإدارة العليا' : '🏛️ مسجل من الإدارة العليا'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 8. MANAGER LOANS TAB (Personal) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'loans' && (
        <EmployeeLoansModule
          emp={managerEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          targetApproval="admin_only"
        />
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 9. EMPLOYEES PUNCHES LOG TAB (Matching Image 1 Exact Layout) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'emp-punches' && (
        <div className="card settings-card fade-in" style={{ padding: isMobileScreen ? '14px' : '20px' }}>
          {/* Header & Controls */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: isMobileScreen ? '15.5px' : '17px', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                📋 سجل البصمات والورديات — موظفي الفرع ({selectedMonth})
              </h3>
              <p style={{ margin: '3px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
                {punchesViewMode === 'employees'
                  ? 'كشف موظفي الفرع: معاينة سجل بصمات كل موظف وتقديم طلبات تعديل البصمات للإدارة العليا'
                  : 'الكشف المجمع لكافة بصمات وورديات الفرع المسجلة بالتاريخ'}
              </p>
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', width: isMobileScreen ? '100%' : 'auto' }}>
              {/* Primary Action Button: Request Punch Edit / Add */}
              <button
                className="btn btn-start"
                style={{
                  padding: isMobileScreen ? '7px 12px' : '8px 16px',
                  fontSize: isMobileScreen ? '12px' : '13px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  flex: isMobileScreen ? 1 : 'none',
                  justifyContent: 'center',
                  background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                  color: '#ffffff',
                  boxShadow: '0 2px 8px rgba(13, 148, 136, 0.25)',
                  fontWeight: 800
                }}
                onClick={() => handleOpenPunchEditModal()}
              >
                <span>📝</span>
                <span>طلب تعديل / إضافة بصمة</span>
              </button>

              {/* View Switcher Button */}
              <button
                type="button"
                className="btn btn-ghost"
                style={{
                  padding: isMobileScreen ? '6px 10px' : '7px 14px',
                  fontSize: isMobileScreen ? '12px' : '12.5px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
                onClick={() => setPunchesViewMode(punchesViewMode === 'employees' ? 'all_punches' : 'employees')}
              >
                {punchesViewMode === 'employees' ? (
                  <><span>📋</span><span>عرض الكشف المجمع للبصمات</span></>
                ) : (
                  <><span>👥</span><span>عرض موظفي الفرع</span></>
                )}
              </button>

              {/* Quick Search */}
              <div style={{ width: isMobileScreen ? '100%' : '200px' }}>
                <input
                  type="text"
                  placeholder="🔍 بحث بالاسم أو الكود..."
                  value={punchesSearchQuery}
                  onChange={(e) => setPunchesSearchQuery(e.target.value)}
                  style={{ width: '100%', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                />
              </div>

              {/* Employee Filter (Shown in All Punches Mode) */}
              {punchesViewMode === 'all_punches' && (
                <div style={{ maxWidth: isMobileScreen ? '100%' : '200px', flex: isMobileScreen ? 1 : 'none' }}>
                  <select
                    value={selectedPunchEmpId}
                    onChange={(e) => setSelectedPunchEmpId(e.target.value)}
                    style={{ width: '100%', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                  >
                    <option value="">-- جميع موظفي الفرع --</option>
                    {branchEmployees.map((e) => (
                      <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          {(() => {
            const allEmps = state.employees || [];
            const cIdStr = String(liveBranch?.id || currentBranch?.id || '');
            const todayStrNow = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);

            // Filter shifts strictly belonging to branch employees for the selected month
            const filteredShifts = (state.shifts || []).filter((s) => {
              if (!s || !s.date) return false;
              if (s.status === 'cancelled' || s.isCancelled) return false;
              const empObj = allEmps.find((e) => String(e.id) === String(s.employeeId) || (s.employeeCode && String(e.code) === String(s.employeeCode))) || branchEmployees.find((e) => String(e.id) === String(s.employeeId));
              if (!empObj) return false;
              if (isBranchManagerEmp(empObj)) return false;
              if (selectedPunchEmpId && String(s.employeeId) !== String(selectedPunchEmpId)) return false;
              const isStaffInBranch = branchEmployees.some((e) => String(e.id) === String(s.employeeId));
              if (!isStaffInBranch) return false;
              const isThisBranchShift = String(s.branchId) === cIdStr || (!s.branchId && String(empObj.branchId) === cIdStr);
              if (!isThisBranchShift) return false;
              return matchesDateRange(s.date);
            }).sort((a, b) => (a.date || '').localeCompare(b.date || ''));

            const totalBreak = filteredShifts.reduce((acc, s) => acc + (s.breakHours || 0), 0);
            const totalHours = filteredShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0);

            // Filter branch employees by search query
            const displayedEmployees = branchEmployees.filter(emp => {
              if (!punchesSearchQuery) return true;
              const q = punchesSearchQuery.toLowerCase();
              return (emp.name && emp.name.toLowerCase().includes(q)) || (emp.code && String(emp.code).toLowerCase().includes(q)) || (emp.jobTitle && emp.jobTitle.toLowerCase().includes(q));
            });

            // ─────────────────────────────────────────────────────────────
            // MODE A: EMPLOYEES ROSTER VIEW WITH DEDICATED PREVIEW BUTTONS
            // ─────────────────────────────────────────────────────────────
            if (punchesViewMode === 'employees') {
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {/* Summary Stats Bar */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: isMobileScreen ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                    gap: '10px',
                    background: 'linear-gradient(135deg, #f0fdf4 0%, #e6f7f5 100%)',
                    padding: '12px 16px',
                    borderRadius: '12px',
                    border: '1px solid #99f6e4',
                    textAlign: 'center'
                  }}>
                    <div>
                      <span style={{ fontSize: '11px', color: '#0f766e', display: 'block', fontWeight: 600 }}>موظفو الفرع</span>
                      <strong style={{ fontSize: '15px', color: '#115e59' }}>{displayedEmployees.length} موظف</strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: '#0f766e', display: 'block', fontWeight: 600 }}>إجمالي الورديات بالفرع</span>
                      <strong style={{ fontSize: '15px', color: '#115e59' }}>{filteredShifts.length} وردية</strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: '#0f766e', display: 'block', fontWeight: 600 }}>إجمالي الساعات الفعلية</span>
                      <strong style={{ fontSize: '15px', color: '#0d9488' }}>{formatMoney(totalHours)} س</strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: '#0f766e', display: 'block', fontWeight: 600 }}>إجمالي البريك المخصوم</span>
                      <strong style={{ fontSize: '15px', color: '#b45309' }}>{formatMoney(totalBreak)} س</strong>
                    </div>
                  </div>

                  {displayedEmployees.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '36px 20px', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px dashed var(--border)' }}>
                      <p style={{ margin: 0, color: 'var(--muted)', fontSize: '14px', fontWeight: 600 }}>
                        لا يوجد موظفون يطابقون خيارات البحث في هذا الفرع.
                      </p>
                    </div>
                  ) : isMobileScreen ? (
                    /* Mobile Employee Cards */
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {displayedEmployees.map((emp) => {
                        const empShifts = filteredShifts.filter(s => String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code)));
                        const empHours = empShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0);
                        const empBreak = empShifts.reduce((acc, s) => acc + (s.breakHours || 0), 0);
                        const manualCount = getEmployeeManualPunchesCount(emp.id, state, matchesDateRange);

                        const activeShift = getEmployeeLiveActiveShift(emp, state);
                        const isLiveActive = Boolean(activeShift && (String(activeShift.branchId || emp.branchId) === cIdStr || !activeShift.branchId));
                        const todayCompleted = empShifts.find(s => s.date === todayStrNow && s.timeOut && s.timeOut !== '—') ||
                          (state.shifts || []).find(s => (String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code))) && s.date === todayStrNow && s.timeOut && s.timeOut !== '—');

                        return (
                          <div key={emp.id} className="card" style={{
                            padding: '14px',
                            borderRadius: '14px',
                            border: isLiveActive ? '1.5px solid #86efac' : '1px solid var(--border)',
                            background: isLiveActive ? 'rgba(240, 253, 244, 0.6)' : 'var(--surface)',
                            boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
                          }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <div style={{
                                  width: '38px',
                                  height: '38px',
                                  borderRadius: '50%',
                                  background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                                  color: '#fff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontWeight: 'bold',
                                  fontSize: '15px'
                                }}>
                                  {emp.name ? emp.name.charAt(0) : 'م'}
                                </div>
                                <div>
                                  <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800 }}>{emp.name}</h4>
                                  <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                                    كود: {emp.code} | {emp.jobTitle || 'موظف'}
                                  </span>
                                </div>
                              </div>

                              {isLiveActive ? (
                                <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '2px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 800 }}>
                                  🟢 متواجد الآن ({activeShift.timeIn})
                                </span>
                              ) : todayCompleted ? (
                                <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '2px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 700 }}>
                                  ✔️ أنهى ورديته
                                </span>
                              ) : (
                                <span style={{ background: '#f1f5f9', color: '#64748b', padding: '2px 8px', borderRadius: '12px', fontSize: '11px' }}>
                                  ⚪ لم يسجل اليوم
                                </span>
                              )}
                            </div>

                            {/* Stats 4-Grid */}
                            <div style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(4, 1fr)',
                              gap: '6px',
                              background: 'var(--surface-muted)',
                              padding: '8px',
                              borderRadius: '10px',
                              textAlign: 'center',
                              marginBottom: '12px'
                            }}>
                              <div>
                                <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>الورديات</span>
                                <strong style={{ fontSize: '12px', color: '#0f172a' }}>{empShifts.length}</strong>
                              </div>
                              <div>
                                <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>الساعات</span>
                                <strong style={{ fontSize: '12px', color: '#0d9488' }}>{formatMoney(empHours)} س</strong>
                              </div>
                              <div>
                                <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>البريك</span>
                                <strong style={{ fontSize: '12px', color: '#b45309' }}>{formatMoney(empBreak)} س</strong>
                              </div>
                              <div>
                                <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>يدوي</span>
                                <strong style={{ fontSize: '12px', color: manualCount > 0 ? '#b45309' : 'var(--muted)' }}>
                                  {manualCount}
                                </strong>
                              </div>
                            </div>

                            {/* Action Buttons */}
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                              <button
                                type="button"
                                className="btn btn-outline"
                                style={{
                                  padding: '7px 10px',
                                  fontSize: '12px',
                                  fontWeight: 800,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '5px',
                                  borderColor: '#0d9488',
                                  color: '#0d9488',
                                  background: 'rgba(13, 148, 136, 0.05)'
                                }}
                                onClick={() => setPreviewPunchesEmp(emp)}
                              >
                                <span>👁️</span>
                                <span>معاينة سجل البصمات</span>
                              </button>

                              <button
                                type="button"
                                className="btn btn-ghost"
                                style={{
                                  padding: '7px 10px',
                                  fontSize: '12px',
                                  fontWeight: 700,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '5px',
                                  border: '1px solid #cbd5e1',
                                  background: 'var(--surface)'
                                }}
                                onClick={() => handleOpenPunchEditModal(emp.id)}
                              >
                                <span>✏️</span>
                                <span>طلب تعديل بصمة</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    /* Desktop Employee Roster Table */
                    <div className="table-responsive">
                      <table className="bylaws-table" style={{ fontSize: '13px' }}>
                        <thead>
                          <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                            <th style={{ width: '45px' }}>#</th>
                            <th>الموظف</th>
                            <th>حالة الحضور اليوم</th>
                            <th style={{ textAlign: 'center' }}>الورديات المنفذة</th>
                            <th style={{ textAlign: 'center' }}>ساعات العمل المعتمدة</th>
                            <th style={{ textAlign: 'center' }}>ساعات البريك</th>
                            <th style={{ textAlign: 'center' }}>بصمات يدوية هذا الشهر</th>
                            <th style={{ textAlign: 'center', width: '250px' }}>الإجراءات والمعاينة</th>
                          </tr>
                        </thead>
                        <tbody>
                          {displayedEmployees.map((emp, idx) => {
                            const empShifts = filteredShifts.filter(s => String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code)));
                            const empHours = empShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0);
                            const empBreak = empShifts.reduce((acc, s) => acc + (s.breakHours || 0), 0);
                            const manualCount = getEmployeeManualPunchesCount(emp.id, state, matchesDateRange);

                            const activeShift = getEmployeeLiveActiveShift(emp, state);
                            const isLiveActive = Boolean(activeShift && (String(activeShift.branchId || emp.branchId) === cIdStr || !activeShift.branchId));
                            const todayCompleted = empShifts.find(s => s.date === todayStrNow && s.timeOut && s.timeOut !== '—') ||
                              (state.shifts || []).find(s => (String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code))) && s.date === todayStrNow && s.timeOut && s.timeOut !== '—');

                            return (
                              <tr key={emp.id} style={{ background: isLiveActive ? 'rgba(236, 253, 245, 0.4)' : 'transparent' }}>
                                <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                                <td>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <div style={{
                                      width: '34px',
                                      height: '34px',
                                      borderRadius: '50%',
                                      background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                                      color: '#fff',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      fontWeight: 'bold',
                                      fontSize: '13px',
                                      flexShrink: 0
                                    }}>
                                      {emp.name ? emp.name.charAt(0) : 'م'}
                                    </div>
                                    <div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{emp.name}</strong>
                                        {emp.isSeconded && (
                                          <span style={{ background: '#e0f2fe', color: '#0284c7', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: '700' }}>
                                            🔄 منتدب من {emp.secondmentInfo?.homeBranchName || 'فرع آخر'}
                                          </span>
                                        )}
                                      </div>
                                      <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
                                        كود: <strong>{emp.code}</strong> {emp.jobTitle ? `— ${emp.jobTitle}` : ''}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td>
                                  {isLiveActive ? (
                                    <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '3px 10px', borderRadius: '12px', fontSize: '11.5px', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                      🟢 متواجد بالفرع الآن ({activeShift.timeIn})
                                    </span>
                                  ) : todayCompleted ? (
                                    <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '3px 10px', borderRadius: '12px', fontSize: '11.5px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                      ✔️ أنهى ورديته ({todayCompleted.timeIn} ➔ {todayCompleted.timeOut})
                                    </span>
                                  ) : (
                                    <span style={{ color: 'var(--muted)', fontSize: '12px' }}>⚪ لم يسجل حضور اليوم</span>
                                  )}
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <span style={{ background: '#f1f5f9', color: '#0f172a', padding: '3px 10px', borderRadius: '8px', fontWeight: 800, fontSize: '12.5px' }}>
                                    {empShifts.length} وردية
                                  </span>
                                </td>
                                <td style={{ textAlign: 'center', fontWeight: '800', color: '#0d9488', fontSize: '13.5px' }}>
                                  {formatMoney(empHours)} ساعة
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  {empBreak > 0 ? (
                                    <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: '6px', fontWeight: 700, fontSize: '12px' }}>
                                      {formatMoney(empBreak)} س
                                    </span>
                                  ) : (
                                    <span style={{ color: 'var(--muted)', fontSize: '12px' }}>0</span>
                                  )}
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  {manualCount > 0 ? (
                                    <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fcd34d', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                                      🖐️ {manualCount} بصمة
                                    </span>
                                  ) : (
                                    <span style={{ color: 'var(--muted)', fontSize: '12px' }}>0</span>
                                  )}
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                                    <button
                                      type="button"
                                      className="btn btn-outline"
                                      style={{
                                        padding: '5px 12px',
                                        fontSize: '12px',
                                        fontWeight: 800,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        borderColor: '#0d9488',
                                        color: '#0d9488',
                                        background: 'rgba(13, 148, 136, 0.06)',
                                        borderRadius: '8px'
                                      }}
                                      onClick={() => setPreviewPunchesEmp(emp)}
                                    >
                                      <span>👁️</span>
                                      <span>معاينة جدول البصمات</span>
                                    </button>

                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{
                                        padding: '5px 10px',
                                        fontSize: '11.5px',
                                        fontWeight: 700,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        border: '1px solid #cbd5e1',
                                        background: 'var(--surface)',
                                        borderRadius: '8px'
                                      }}
                                      onClick={() => handleOpenPunchEditModal(emp.id)}
                                    >
                                      <span>✏️</span>
                                      <span>طلب تعديل</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr style={{ fontWeight: '800', background: '#f8fafc' }}>
                            <td colSpan="3" style={{ textAlign: 'right', paddingRight: '14px' }}>
                              الإجمالي العام لفرع {currentBranch?.name || ''} ({displayedEmployees.length} موظف — {filteredShifts.length} وردية)
                            </td>
                            <td style={{ textAlign: 'center' }}>{filteredShifts.length} وردية</td>
                            <td style={{ textAlign: 'center', color: '#0d9488' }}>{formatMoney(totalHours)} ساعة</td>
                            <td style={{ textAlign: 'center', color: '#b45309' }}>{formatMoney(totalBreak)} س</td>
                            <td colSpan="2"></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </div>
              );
            }

            // ─────────────────────────────────────────────────────────────
            // MODE B: ALL PUNCHES COMBINED TABLE (HISTORICAL LOG)
            // ─────────────────────────────────────────────────────────────
            if (isMobileScreen) {
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {filteredShifts.length === 0 ? (
                    <p style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)', fontSize: '13px' }}>
                      لا توجد بصمات مسجلة لهؤلاء الموظفين بهذا الفرع لهذه الفترة.
                    </p>
                  ) : (
                    filteredShifts.map((s) => {
                      const empObj = allEmps.find((e) => String(e.id) === String(s.employeeId) || (s.employeeCode && String(e.code) === String(s.employeeCode))) || branchEmployees.find((e) => String(e.id) === String(s.employeeId));
                      const perm = isApprovedPermissionForDate(s.employeeId, s.date, state);
                      const hasPerm = s.hasApprovedPermission || !!perm;
                      const permHours = s.permissionHours || perm?.hours || (perm?.durationMinutes ? Math.round((perm.durationMinutes / 60) * 100) / 100 : 0);
                      const effHours = getEffectiveShiftHours(s, state);
                      const isManualShift = isShiftManualPunch(s);

                      return (
                        <div key={s.id} style={{
                          border: hasPerm ? '1px solid #fde68a' : '1px solid var(--border)',
                          borderRadius: '12px',
                          padding: '14px',
                          background: hasPerm ? 'rgba(254, 243, 199, 0.15)' : 'var(--surface)',
                          boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                            <div>
                              <h4 style={{ margin: 0, fontSize: '13.5px', fontWeight: '800' }}>
                                {empObj ? empObj.name : (s.employeeName || 'موظف')}
                              </h4>
                              <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
                                كود: {empObj?.code || s.employeeCode || '—'}
                              </span>
                            </div>
                            <div style={{ textAlign: 'left' }}>
                              <strong style={{ fontSize: '12px', color: 'var(--text)', display: 'block' }}>{s.date}</strong>
                              <span style={{ fontSize: '11px', color: 'var(--muted)' }}>{getArabicWeekday(s.date)}</span>
                            </div>
                          </div>

                          <div style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(4, 1fr)',
                            gap: '6px',
                            background: 'var(--surface-muted)',
                            padding: '8px',
                            borderRadius: '10px',
                            textAlign: 'center',
                            marginBottom: '8px'
                          }}>
                            <div>
                              <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>الدخول</span>
                              <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 4px', borderRadius: '4px', fontSize: '11px', fontWeight: '700', display: 'inline-block' }}>
                                {s.timeIn || '—'}
                              </span>
                            </div>
                            <div>
                              <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>الخروج</span>
                              <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '2px 4px', borderRadius: '4px', fontSize: '11px', fontWeight: '700', display: 'inline-block' }}>
                                {s.timeOut || '—'}
                              </span>
                            </div>
                            <div>
                              <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>البريك</span>
                              <span style={{ fontSize: '11.5px', fontWeight: '700', color: (s.breakHours || 0) > 0 ? '#b45309' : 'var(--muted)' }}>
                                {(s.breakHours || 0) > 0 ? `${formatMoney(s.breakHours)} س` : '0'}
                              </span>
                            </div>
                            <div>
                              <span style={{ fontSize: '10px', color: 'var(--muted)', display: 'block' }}>الصافي</span>
                              <span style={{ fontSize: '12px', fontWeight: '800', color: '#0d9488' }}>
                                {formatMoney(effHours)} س
                              </span>
                            </div>
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px' }}>
                            <div style={{ fontSize: '11px', color: 'var(--muted)' }}>
                              {isManualShift && <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 700, marginLeft: '4px' }}>بصمة يدوية</span>}
                              {s.note}
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '4px 8px', fontSize: '11.5px', color: '#0d9488', fontWeight: 800, border: '1px solid #cbd5e1' }}
                              onClick={() => handleOpenPunchEditModal(empObj?.id || s.employeeId, s.date, s)}
                            >
                              ✏️ تعديل
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              );
            }

            return (
              <div className="table-responsive">
                <table className="bylaws-table" style={{ fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                      <th>#</th>
                      <th>اسم الموظف</th>
                      <th>التاريخ</th>
                      <th>اليوم</th>
                      <th>وقت الدخول</th>
                      <th>وقت الخروج</th>
                      <th>ساعات البريك</th>
                      <th>صافي ساعات العمل</th>
                      <th>الملاحظات والحالة</th>
                      <th style={{ textAlign: 'center' }}>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredShifts.length === 0 ? (
                      <tr><td colSpan="10" style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)' }}>لا توجد بصمات مسجلة لهؤلاء الموظفين بهذا الفرع لهذه الفترة.</td></tr>
                    ) : (
                      filteredShifts.map((s, idx) => {
                        const empObj = allEmps.find((e) => String(e.id) === String(s.employeeId) || (s.employeeCode && String(e.code) === String(s.employeeCode))) || branchEmployees.find((e) => String(e.id) === String(s.employeeId));
                        const perm = isApprovedPermissionForDate(s.employeeId, s.date, state);
                        const hasPerm = s.hasApprovedPermission || !!perm;
                        const permHours = s.permissionHours || perm?.hours || (perm?.durationMinutes ? Math.round((perm.durationMinutes / 60) * 100) / 100 : 0);
                        const shiftMetrics = getShiftHoursMetrics(s, state);
                        const regH = shiftMetrics.regularHours;
                        const totalH = shiftMetrics.displayNetHours;
                        const isManualShift = isShiftManualPunch(s);

                        return (
                          <tr key={s.id} style={{ background: hasPerm ? 'rgba(254, 243, 199, 0.25)' : 'transparent' }}>
                            <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                            <td style={{ fontWeight: '800', color: 'var(--primary-dark)' }}>
                              {empObj ? `${empObj.name} (${empObj.code})` : (s.employeeName || 'موظف')}
                            </td>
                            <td style={{ fontWeight: '700' }}>{s.date}</td>
                            <td>{getArabicWeekday(s.date)}</td>
                            <td>
                              <span style={{ background: '#dcfce7', color: '#15803d', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                                {s.timeIn || '—'}
                              </span>
                            </td>
                            <td>
                              <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                                {s.timeOut || '—'}
                              </span>
                            </td>
                            <td>
                              {(s.breakHours || 0) > 0 ? (
                                <span style={{ background: '#fef3c7', color: '#b45309', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                                  {formatMoney(s.breakHours)} س
                                </span>
                              ) : (
                                <span style={{ color: 'var(--muted)' }}>—</span>
                              )}
                            </td>
                            <td style={{ fontWeight: '700', color: '#0d9488' }}>
                              <div>{formatMoney(totalH)} ساعة</div>
                              {shiftMetrics.overtimeHours > 0 && (
                                <div style={{ fontSize: '10.5px', marginTop: '2px', fontWeight: 700, color: shiftMetrics.isOvertimeApproved ? '#16a34a' : shiftMetrics.overtimeStatus === 'rejected' ? '#dc2626' : '#b45309' }}>
                                  {shiftMetrics.isOvertimeApproved && `(أساسي: ${formatMoney(regH)} س + إضافي: ${formatMoney(shiftMetrics.overtimeHours)} س)`}
                                  {shiftMetrics.overtimeStatus === 'pending' && `(أساسي: ${formatMoney(regH)} س + إضافي: ${formatMoney(shiftMetrics.overtimeHours)} س قيد الاعتماد)`}
                                  {shiftMetrics.overtimeStatus === 'rejected' && `(معتمد: ${formatMoney(regH)} س | إضافي مرفوض: ${formatMoney(shiftMetrics.overtimeHours)} س)`}
                                </div>
                              )}
                              {hasPerm && permHours > 0 && (
                                <div style={{ fontSize: '10.5px', color: '#b45309', fontWeight: 700, marginTop: '2px' }}>
                                  (فعلي: {formatMoney(Math.max(0, regH - permHours))} س + إذن: {formatMoney(permHours)} س)
                                </div>
                              )}
                              {shiftMetrics.isOvertimeApproved && shiftMetrics.overtimeHours > 0 && (
                                <div style={{ marginTop: '2px' }}>
                                  <span style={{ background: '#f0fdf4', color: '#16a34a', border: '1px solid #86efac', padding: '1px 5px', borderRadius: '4px', fontSize: '9.5px', fontWeight: 800 }}>
                                    ✅ إضافي معتمد
                                  </span>
                                </div>
                              )}
                              {shiftMetrics.overtimeStatus === 'pending' && shiftMetrics.overtimeHours > 0 && (
                                <div style={{ marginTop: '2px' }}>
                                  <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', padding: '1px 5px', borderRadius: '4px', fontSize: '9.5px', fontWeight: 800 }}>
                                    ⏳ إضافي قيد الاعتماد (+{formatMoney(shiftMetrics.overtimeHours)} س)
                                  </span>
                                </div>
                              )}
                            </td>
                            <td style={{ fontSize: '12px', color: hasPerm ? '#047857' : 'var(--muted)' }}>
                              {hasPerm ? (
                                <div>
                                  <span style={{ fontWeight: 700 }}>⏰ معدلة باحتساب ساعات الإذن المعتمد ({perm?.startTime || '—'} إلى {perm?.endTime || '—'})</span>
                                  {s.note && !s.note.includes('⏰ تم تعديل البصمة') && <div style={{ fontSize: '11px', color: 'var(--muted)' }}>{s.note}</div>}
                                </div>
                              ) : (
                                <div>
                                  {isManualShift && <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px', fontWeight: 700, marginLeft: '4px' }}>🖐️ يدوي</span>}
                                  {s.note || (isManualShift ? 'بصمة يدوية مسجلة' : 'تسجيل بصمة عادية')}
                                </div>
                              )}
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                style={{
                                  padding: '4px 10px',
                                  fontSize: '12px',
                                  color: '#0d9488',
                                  fontWeight: 800,
                                  border: '1px solid #cbd5e1',
                                  borderRadius: '6px',
                                  background: 'var(--surface)'
                                }}
                                onClick={() => handleOpenPunchEditModal(empObj?.id || s.employeeId, s.date, s)}
                              >
                                ✏️ تعديل
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {filteredShifts.length > 0 && (
                    <tfoot>
                      <tr style={{ fontWeight: '800', background: '#f8fafc' }}>
                        <td colSpan="6" style={{ textAlign: 'right', paddingRight: '12px' }}>
                          الإجمالي العام ({filteredShifts.length} وردية)
                        </td>
                        <td>
                          <span style={{ background: '#fef3c7', color: '#b45309', padding: '4px 10px', borderRadius: '6px' }}>
                            {formatMoney(totalBreak)} س
                          </span>
                        </td>
                        <td style={{ color: '#0d9488', fontWeight: '800' }}>{formatMoney(totalHours)} ساعة</td>
                        <td colSpan="2"></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            );
          })()}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 10. MANAGER PUNCHES LOG TAB (Personal - Image 1 Exact Layout) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'manager-punches' && (
        <div className="card settings-card fade-in" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '17px', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
              📋 سجل البصمات والورديات — مدير الفرع ({managerSalaryMetrics.shiftsCount} وردية)
            </h3>
          </div>

          <div className="table-responsive">
            <table className="bylaws-table" style={{ fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                  <th>#</th>
                  <th>التاريخ</th>
                  <th>اليوم</th>
                  <th>وقت الدخول</th>
                  <th>وقت الخروج</th>
                  <th>ساعات البريك</th>
                  <th style={{ textAlign: 'center' }}>صافي ساعات العمل</th>
                  <th style={{ textAlign: 'center' }}>الملاحظات</th>
                </tr>
              </thead>
              <tbody>
                {managerSalaryMetrics.shiftsList.length === 0 ? (
                  <tr><td colSpan="8" style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)' }}>لا توجد بصمات مسجلة باسمك عن هذا الشهر.</td></tr>
                ) : (
                  managerSalaryMetrics.shiftsList.map((s, idx) => {
                    const shiftMetrics = getShiftHoursMetrics(s, state);
                    const regH = shiftMetrics.regularHours;
                    const totalH = shiftMetrics.displayNetHours;
                    const shiftEarned = (shiftMetrics.payableHours * managerSalaryMetrics.hourlyRate);

                    return (
                      <tr key={s.id}>
                        <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                        <td style={{ fontWeight: '700' }}>{s.date}</td>
                        <td>{getArabicWeekday(s.date)}</td>
                        <td>
                          <span style={{ background: '#dcfce7', color: '#15803d', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                            {s.timeIn || '—'}
                          </span>
                        </td>
                        <td>
                          <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                            {s.timeOut || '—'}
                          </span>
                        </td>
                        <td>
                          {(s.breakHours || 0) > 0 ? (
                            <span style={{ background: '#fef3c7', color: '#b45309', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                              {formatMoney(s.breakHours)} س
                            </span>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>—</span>
                          )}
                        </td>
                        <td style={{ fontWeight: '700', color: '#0d9488', textAlign: 'center', fontSize: '13.5px' }}>
                          {formatMoney(totalH)} س
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setSelectedDayDetails({
                              punch: s,
                              date: s.date,
                              dayName: getArabicWeekday(s.date),
                              employee: managerEmp,
                              hourlyRate: managerSalaryMetrics.hourlyRate,
                              regH,
                              otH: shiftMetrics.overtimeHours,
                              totalH,
                              breakH: s.breakHours,
                              shiftEarned,
                              effectiveOtStatus: shiftMetrics.isOvertimeApproved ? 'approved' : shiftMetrics.overtimeStatus,
                              effectiveOtHours: shiftMetrics.overtimeHours,
                              cleanNotes: s.note || 'تسجيل بصمة حية',
                              source: s.source || 'kiosk'
                            })}
                            title="عرض تفاصيل اليوم"
                            style={{
                              padding: '5px 10px',
                              borderRadius: '8px',
                              border: '1px solid #cbd5e1',
                              background: '#f8fafc',
                              cursor: 'pointer',
                              fontSize: '15px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#0f766e',
                              boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                            }}
                          >
                            📋
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {managerSalaryMetrics.shiftsList.length > 0 && (
                <tfoot>
                  <tr style={{ fontWeight: '800', background: '#f8fafc' }}>
                    <td colSpan="5" style={{ textAlign: 'right', paddingRight: '12px' }}>
                      الإجمالي ({managerSalaryMetrics.shiftsCount} وردية)
                    </td>
                    <td>
                      <span style={{ background: '#fef3c7', color: '#b45309', padding: '4px 10px', borderRadius: '6px' }}>
                        {formatMoney(managerSalaryMetrics.totalBreakHours)} س
                      </span>
                    </td>
                    <td style={{ color: '#0d9488', textAlign: 'center' }}>{formatMoney(managerSalaryMetrics.totalHours)} س</td>
                    <td></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 11. MANAGER SALARY TAB (Personal - Image 2 Exact Layout) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'salary' && (
        <div className="card settings-card fade-in" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '17px', color: '#1e293b' }}>
              💼 تفاصيل المرتب — مدير الفرع ({selectedMonth})
            </h3>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                className="btn btn-start"
                onClick={() => {
                  printEmployeePayslipDirect({
                    emp: managerEmp,
                    month: selectedMonth,
                    shifts: state.shifts || [],
                    adjustments: state.adjustments || [],
                    branches: state.branches || [],
                    orgSettings: state.orgSettings || {},
                    computeEmpSummary: state.computeEmpSummary,
                    selectedBranchId: null,
                    state
                  });
                }}
                style={{ fontSize: '13px', padding: '6px 14px' }}
              >
                🖨️ طباعة كشف المرتب (PDF)
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => setShowPrintModal(true)}
                style={{ fontSize: '12.5px', padding: '6px 12px' }}
              >
                👁️ معاينة
              </button>
              {onExportExcel && (
                <button className="btn btn-ghost" onClick={onExportExcel} style={{ fontSize: '13px', padding: '6px 14px' }}>
                  📊 تصدير شيت Excel
                </button>
              )}
            </div>
          </div>

          <PayslipPrintModal
            isOpen={showPrintModal}
            onClose={() => setShowPrintModal(false)}
            emp={managerEmp}
            month={selectedMonth}
            shifts={state.shifts}
            adjustments={state.adjustments}
            orgSettings={state.orgSettings}
            state={state}
          />

          {/* 1. احتساب سعر الساعة اليومي */}
          <div style={{ border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden' }}>
            <div style={{ background: '#f0fdf4', padding: '12px 16px', color: '#166534', fontWeight: '800', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              ⚙️ احتساب سعر الساعة اليومي
            </div>
            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px', borderBottom: '1px dashed #e2e8f0', fontSize: '13.5px' }}>
                <span style={{ color: 'var(--muted)' }}>1. سعر الساعة الشهري (الراتب الأساسي المدخل)</span>
                <span style={{ fontWeight: '700' }}>{formatMoney(managerEmp?.salary || 0)} ج.م</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px', borderBottom: '1px dashed #e2e8f0', fontSize: '13.5px' }}>
                <span style={{ color: 'var(--muted)' }}>2. ساعات العمل اليومية المدخلة</span>
                <span style={{ fontWeight: '700' }}>{managerSalaryMetrics.workHoursPerDay} ساعة / يوم</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px', borderBottom: '1px dashed #e2e8f0', fontSize: '13.5px' }}>
                <span style={{ color: 'var(--muted)' }}>3. أيام العمل الشهرية المدخلة</span>
                <span style={{ fontWeight: '700' }}>{managerSalaryMetrics.workDaysPerMonth} يوم / شهر</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px', borderBottom: '1px dashed #e2e8f0', fontSize: '13.5px' }}>
                <span style={{ color: 'var(--muted)' }}>4. سعر اليوم = ({formatMoney(managerEmp?.salary || 0)} × {managerSalaryMetrics.workHoursPerDay}) ÷ {managerSalaryMetrics.workDaysPerMonth}</span>
                <span style={{ fontWeight: '700', color: 'var(--primary-dark)' }}>{formatMoney(managerSalaryMetrics.dailyRate)} ج.م / يوم</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '4px', fontSize: '14px', color: '#16a34a', fontWeight: '800' }}>
                <span>✅ 5. سعر الساعة اليومي = {formatMoney(managerSalaryMetrics.dailyRate)} ÷ {managerSalaryMetrics.workHoursPerDay}</span>
                <span>{formatMoney(managerSalaryMetrics.hourlyRate)} ج.م / ساعة</span>
              </div>
            </div>
          </div>

          {/* 2. ساعات العمل والمستحقات */}
          <div style={{ border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden' }}>
            <div style={{ background: '#f0fdf4', padding: '12px 16px', color: '#166534', fontWeight: '800', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              ⏱️ ساعات العمل والمستحقات
            </div>
            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px', borderBottom: '1px dashed #e2e8f0', fontSize: '13.5px' }}>
                <span style={{ color: 'var(--muted)' }}>عدد ساعات العمل الفعلية المسجلة</span>
                <span style={{ fontWeight: '700' }}>{formatMoney(managerSalaryMetrics.totalHours)} ساعة</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '4px', fontSize: '14px', color: '#16a34a', fontWeight: '800' }}>
                <span>✅ المستحقات الأساسية الفعلية</span>
                <span>{formatMoney(managerSalaryMetrics.baseEarnings)} ج.م</span>
              </div>
            </div>
          </div>

          {/* 3. الملخص المالي النهائي (Big Solid Teal Card) */}
          <div style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', borderRadius: '14px', padding: '20px 24px', color: '#ffffff', boxShadow: '0 6px 20px rgba(13,148,136,0.25)' }}>
            <h4 style={{ margin: '0 0 14px 0', fontSize: '16px', fontWeight: '800', color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              🏆 الملخص المالي النهائي
            </h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.9, fontSize: '14px' }}>
                <span>المستحقات الأساسية</span>
                <span style={{ fontWeight: '700' }}>{formatMoney(managerSalaryMetrics.baseEarnings)} ج.م</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.9, fontSize: '14px' }}>
                <span>+ المكافآت والحوافز</span>
                <span style={{ fontWeight: '700' }}>+{formatMoney(managerSalaryMetrics.totalBonus)} ج.م</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.9, fontSize: '14px' }}>
                <span>- الخصومات والجزاءات</span>
                <span style={{ fontWeight: '700' }}>-{formatMoney(managerSalaryMetrics.totalDeduction)} ج.م</span>
              </div>
            </div>

            <div style={{ background: 'rgba(255,255,255,0.18)', borderRadius: '12px', padding: '16px', textAlign: 'center', border: '1px solid rgba(255,255,255,0.3)' }}>
              <span style={{ fontSize: '13px', display: 'block', opacity: 0.9, marginBottom: '4px' }}>صافي المرتب المستحق لشهر {selectedMonth}</span>
              <span style={{ fontSize: '28px', fontWeight: '900', color: '#ffffff' }}>
                {formatMoney(managerSalaryMetrics.netSalary)} ج.م
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 12. EVALUATIONS AND COMPLAINTS TAB (Unified Evaluations) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'evaluations' && (
        <div className="fade-in">
          <EvaluationsModule
            state={state}
            setState={setState}
            saveState={saveState}
            showToast={showToast}
            currentRole="branch"
            currentBranchId={currentBranch?.id}
          />
        </div>
      )}

      {/* ── 8.5. PERMISSIONS MANAGEMENT TAB ── */}
      {activeTab === 'permissions-management' && (
        <EmployeePermissionsManagementModule
          state={state}
          setState={setState}
          saveState={saveState}
          currentBranch={currentBranch}
          authRole="branch"
          hidePolicySettings={true}
          currentEmployee={null}
          showToast={showToast}
        />
      )}

      {/* ── 9. BYLAWS TAB ── */}
      {activeTab === 'bylaws' && (
        <BylawsModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          userRole="branch"
          currentBranch={liveBranch || currentBranch}
          currentBranchId={(liveBranch || currentBranch)?.id}
          branchEmployees={branchEmployees}
          filterFn={matchesDateRange}
          monthPicker={selectedMonth}
          filterMode={filterMode}
          customFrom={customFromDate}
          customTo={customToDate}
        />
      )}

      {/* ── 10. INCOME & EXPENSES TAB ── */}
      {activeTab === 'income-expenses' && (
        <IncomeExpensesModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          currentBranch={currentBranch}
          userRole="branch"
          filterFn={matchesDateRange}
          monthPicker={selectedMonth}
          filterMode={filterMode}
          customFrom={customFromDate}
          customTo={customToDate}
        />
      )}

      {/* ── 11. RESIGNATION TAB ── */}
      {activeTab === 'resignation' && (
        <BranchResignationModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          currentBranch={currentBranch}
        />
      )}

      {/* ── 11.5. BRANCH DIRECTIVES TAB ── */}
      {activeTab === 'branch-directives' && (
        <BranchDirectivesModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          currentBranch={currentBranch}
        />
      )}

      {/* ── 11.6. BRANCH WHATSAPP DIRECTIVES TAB ── */}
      {activeTab === 'branch-whatsapp' && (
        <BranchWhatsAppModule
          state={state}
          setState={setState}
          saveState={saveState}
          currentBranch={liveBranch || currentBranch}
          managerEmp={managerEmp}
          showToast={showToast}
          isMobileScreen={isMobileScreen}
        />
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 12. BRANCH LEAVES MANAGEMENT TAB ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'leaves' && (
        <div className="card settings-card fade-in" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                🏖️ كشوف وإجازات موظفي الفرع ورصيد الإجازات السنوية
              </h3>
              <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: '13px' }}>
                متابعة سجل الإجازات المأخوذة بكل موظف بالفرع، الاستعلام عن الرصيد، ورفع طلب إجازة جديد للإدارة العليا
              </p>
            </div>
            <button
              className="btn btn-start"
              style={{ padding: '8px 18px', fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '8px', background: '#0284c7' }}
              onClick={() => setShowLeaveModal(true)}
            >
              ➕ طلب إجازة لموظف
            </button>
          </div>

          {/* Employee Balances Cards Grid */}
          <div style={{ marginBottom: '24px' }}>
            <h4 style={{ margin: '0 0 12px', fontSize: '14.5px', color: '#0369a1', fontWeight: '800' }}>
              📊 أرصدة الإجازات السنوية لموظفي الفرع ({branchEmployees.length} موظف):
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '12px' }}>
              {branchEmployees.map((emp) => {
                const { annualTotal, takenAnnualDays, remainingAnnualDays } = calculateEmployeeLeaveStats(emp, state);
                return (
                  <div key={emp.id} style={{ background: '#f8fafc', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: '800', color: 'var(--text)', fontSize: '14px' }}>{emp.name}</span>
                      <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>{emp.code}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', borderTop: '1px dashed #e2e8f0', paddingTop: '6px' }}>
                      <span style={{ color: 'var(--muted)' }}>الرصيد الكلي:</span>
                      <span style={{ fontWeight: '700' }}>{annualTotal} يوم</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
                      <span style={{ color: '#d97706' }}>المأخوذ:</span>
                      <span style={{ fontWeight: '700', color: '#d97706' }}>{takenAnnualDays} يوم</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', background: remainingAnnualDays > 0 ? '#dcfce7' : '#fee2e2', padding: '4px 8px', borderRadius: '6px' }}>
                      <span style={{ color: remainingAnnualDays > 0 ? '#15803d' : '#b91c1c', fontWeight: 'bold' }}>المتبقي:</span>
                      <span style={{ fontWeight: '900', color: remainingAnnualDays > 0 ? '#15803d' : '#b91c1c' }}>{remainingAnnualDays} يوم</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Filters Bar for Requests */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '15px', color: '#1e293b' }}>📋 سجل طلبات إجازات موظفي الفرع:</h4>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <select
                value={leaveEmpFilter}
                onChange={(e) => setLeaveEmpFilter(e.target.value)}
                style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              >
                <option value="all">-- جميع موظفي الفرع --</option>
                {branchEmployees.map((e) => (
                  <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                ))}
              </select>
              <select
                value={leaveStatusFilter}
                onChange={(e) => setLeaveStatusFilter(e.target.value)}
                style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              >
                <option value="all">-- جميع الحالات --</option>
                <option value="pending">قيد المراجعة والانتظار</option>
                <option value="approved">معتمدة ومقبولة</option>
                <option value="rejected">مرفوضة</option>
              </select>
            </div>
          </div>

          {/* Leave Requests Table */}
          {(() => {
            const allLeavesList = [...(state.leaveRequests || []), ...(state.requests || []).filter(r => r.type === 'leave' || r.type === 'leave_request')];
            const map = new Map();
            allLeavesList.forEach(lr => {
              if (!lr) return;
              const lrEmp = (state.employees || []).find(e => e && (String(e.id) === String(lr.employeeId) || (lr.employeeCode && String(e.code) === String(lr.employeeCode))));
              if (isBranchManagerEmp(lrEmp) || (managerEmp?.id && String(lr.employeeId) === String(managerEmp.id))) return;
              const isMatchBranch = branchEmployees.some(e => e && String(e.id) === String(lr.employeeId));
              if (!isMatchBranch) return;
              if (leaveEmpFilter !== 'all' && String(lr.employeeId) !== String(leaveEmpFilter)) return;
              if (leaveStatusFilter === 'approved' && !(lr.status === 'approved' || lr.adminApproved)) return;
              if (leaveStatusFilter === 'rejected' && lr.status !== 'rejected') return;
              if (leaveStatusFilter === 'pending' && (lr.status === 'approved' || lr.adminApproved || lr.status === 'rejected')) return;

              const key = lr.id || `${lr.employeeId}_${lr.startDate}_${lr.endDate}`;
              if (!map.has(key)) map.set(key, lr);
            });

            const displayedLeaves = Array.from(map.values()).sort((a, b) => (b.createdAt || b.startDate || '').localeCompare(a.createdAt || a.startDate || ''));

            return isMobileScreen ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {displayedLeaves.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    لا توجد طلبات إجازات مسجلة تطابق خيارات البحث.
                  </div>
                ) : (
                  displayedLeaves.map((lr, idx) => {
                    const empObj = branchEmployees.find(e => e && String(e.id) === String(lr.employeeId)) || (state.employees || []).find(e => e && String(e.id) === String(lr.employeeId));
                    const days = lr.daysCount || lr.days || 1;
                    const leaveTypeLabel = lr.leaveType === 'annual' ? 'إجازة سنوية' : lr.leaveType === 'sick' ? 'إجازة مرضية' : lr.leaveType === 'unpaid' ? 'بدون أجر' : lr.leaveType === 'casual' ? 'إجازة عارضة' : 'إجازة اعتيادية';

                    return (
                      <div
                        key={lr.id || idx}
                        style={{
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          borderRadius: '14px',
                          padding: '14px 16px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                          boxShadow: '0 2px 5px rgba(0,0,0,0.03)'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '8px' }}>
                          <div>
                            <strong style={{ fontSize: '13.5px', color: 'var(--primary-dark)' }}>
                              {empObj ? `${empObj.name} (${empObj.code})` : (lr.employeeName || 'موظف')}
                            </strong>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>
                              #{idx + 1} | {lr.createdAt ? lr.createdAt.slice(0, 10) : '—'}
                            </span>
                          </div>
                          <span className="badge" style={{ background: '#e0f2fe', color: '#0369a1', fontSize: '11.5px' }}>
                            {leaveTypeLabel}
                          </span>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-muted)', padding: '10px 12px', borderRadius: '10px' }}>
                          <div>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>فترة الإجازة</span>
                            <strong style={{ fontSize: '12.5px', color: 'var(--text)' }}>
                              {lr.startDate} ➔ {lr.endDate}
                            </strong>
                          </div>
                          <div style={{ textAlign: 'left' }}>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>المدة</span>
                            <strong style={{ fontSize: '13.5px', color: '#15803d' }}>⏱️ {days} يوم</strong>
                          </div>
                        </div>

                        {lr.reason && (
                          <div style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'var(--surface)', padding: '6px 10px', borderRadius: '6px', border: '1px dashed var(--border)' }}>
                            💬 {lr.reason}
                          </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', paddingTop: '2px' }}>
                          <span style={{ fontSize: '11.5px', fontWeight: 'bold' }}>
                            موقف الفرع: {lr.branchApproved ? <span style={{ color: '#16a34a' }}>🟢 معتمد</span> : <span style={{ color: '#d97706' }}>⏳ بانتظار قرارك</span>}
                          </span>
                          <div>
                            {(lr.status === 'approved' || lr.adminApproved) ? (
                              <span className="approval-status-badge approved" style={{ fontSize: '11px' }}>🟢 معتمد ومخصوم</span>
                            ) : lr.status === 'rejected' ? (
                              <span className="approval-status-badge rejected" style={{ fontSize: '11px' }}>🔴 مرفوض</span>
                            ) : (
                              <span className="approval-status-badge pending" style={{ fontSize: '11px' }}>🟡 بانتظار الإدارة العليا</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="table-responsive">
                <table className="bylaws-table" style={{ fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                      <th>#</th>
                      <th>اسم الموظف</th>
                      <th>نوع الإجازة</th>
                      <th>من تاريخ</th>
                      <th>إلى تاريخ</th>
                      <th>عدد الأيام</th>
                      <th>السبب والملاحظات</th>
                      <th>موقف الفرع</th>
                      <th>موقف الإدارة العليا</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedLeaves.length === 0 ? (
                      <tr><td colSpan="9" style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)' }}>لا توجد طلبات إجازات مسجلة تطابق خيارات البحث.</td></tr>
                    ) : (
                      displayedLeaves.map((lr, idx) => {
                        const empObj = branchEmployees.find(e => e && String(e.id) === String(lr.employeeId)) || (state.employees || []).find(e => e && String(e.id) === String(lr.employeeId));
                        const days = lr.daysCount || lr.days || 1;
                        const leaveTypeLabel = lr.leaveType === 'annual' ? 'إجازة سنوية' : lr.leaveType === 'sick' ? 'إجازة مرضية' : lr.leaveType === 'unpaid' ? 'بدون أجر' : lr.leaveType === 'casual' ? 'إجازة عارضة' : 'إجازة اعتيادية';

                        return (
                          <tr key={lr.id || idx}>
                            <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                            <td style={{ fontWeight: '800', color: 'var(--primary-dark)' }}>{empObj ? `${empObj.name} (${empObj.code})` : (lr.employeeName || 'موظف')}</td>
                            <td><span className="badge" style={{ background: '#e0f2fe', color: '#0369a1' }}>{leaveTypeLabel}</span></td>
                            <td style={{ fontWeight: '700' }}>📅 {lr.startDate || '—'} {lr.startDate && `(${getArabicWeekday(lr.startDate)})`}</td>
                            <td style={{ fontWeight: '700' }}>📅 {lr.endDate || '—'} {lr.endDate && `(${getArabicWeekday(lr.endDate)})`}</td>
                            <td style={{ fontWeight: '900', color: '#15803d' }}>⏱️ {days} يوم</td>
                            <td style={{ fontSize: '12px' }}>{lr.reason || lr.details || '—'}</td>
                            <td>
                              {lr.branchApproved ? (
                                <span style={{ color: '#16a34a', fontWeight: 'bold' }}>🟢 معتمد ومقدم من الفرع</span>
                              ) : (
                                <span style={{ color: '#d97706', fontWeight: 'bold' }}>⏳ بانتظار قرارك</span>
                              )}
                            </td>
                            <td>
                              {(lr.status === 'approved' || lr.adminApproved) ? (
                                <span className="approval-status-badge approved">🟢 معتمد ومخصوم من الرصيد</span>
                              ) : lr.status === 'rejected' ? (
                                <span className="approval-status-badge rejected">🔴 مرفوض من الإدارة</span>
                              ) : (
                                <span className="approval-status-badge pending">🟡 بانتظار اعتماد الإدارة العليا</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── 13. BRANCH SENT REQUESTS TO ADMIN TAB (سجل الطلبات المرسلة للإدارة) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {activeTab === 'branch-sent-requests' && (
        <div className="card settings-card fade-in" style={{ padding: isMobileScreen ? '14px' : '22px' }}>

          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: isMobileScreen ? '16px' : '18.5px', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                📤 سجل ومتابعة كافة الطلبات المرسلة إلى الإدارة العليا
              </h3>
              <p style={{ margin: '5px 0 0', color: 'var(--muted)', fontSize: '13px' }}>
                متابعة فورية وحالة كافة الطلبات والالتماسات المرفوعة للإدارة العليا (بصمات يدوية، أذونات، إجازات، مكافآت وجزاءات، تقييمات، وتعديل الجداول)
              </p>
            </div>

            {/* Quick Action Buttons */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 12px', fontSize: '12.5px', background: '#0d9488', display: 'flex', alignItems: 'center', gap: '5px' }}
                onClick={() => setShowManualPunchModal(true)}
              >
                🖐️ طلب بصمة يدوي
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 12px', fontSize: '12.5px', background: '#0284c7', display: 'flex', alignItems: 'center', gap: '5px' }}
                onClick={() => setShowLeaveModal(true)}
              >
                🏖️ طلب إجازة لموظف
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 12px', fontSize: '12.5px', background: '#7c3aed', display: 'flex', alignItems: 'center', gap: '5px' }}
                onClick={() => openBranchAdjustmentModal('bonus')}
                title="فتح نافذة تسجيل طلب مكافأة أو خصم مباشرة دون مغادرة الصفحة"
              >
                ⚖️ طلب مكافأة / خصم
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 12px', fontSize: '12.5px', background: '#d97706', display: 'flex', alignItems: 'center', gap: '5px' }}
                onClick={() => {
                  setRosterEditTargetEmp(null);
                  setShowRosterEditModal(true);
                }}
              >
                📅 طلب تعديل جدول
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 14px', fontSize: '12.5px', background: 'linear-gradient(135deg, #f59e0b, #d97706)', color: '#fff', display: 'flex', alignItems: 'center', gap: '5px', boxShadow: '0 2px 8px rgba(245,158,11,0.25)', fontWeight: 'bold' }}
                onClick={() => {
                  setBmEvalMonth(selectedMonth || activeCycleMonth || getRealTodayStr().slice(0, 7));
                  setShowEvalModal(true);
                }}
              >
                ⭐ رصد تقييم أداء موظف
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 14px', fontSize: '12.5px', background: 'linear-gradient(135deg, #0284c7, #0369a1)', color: '#fff', display: 'flex', alignItems: 'center', gap: '5px', boxShadow: '0 2px 8px rgba(2,132,199,0.25)', fontWeight: 'bold' }}
                onClick={() => setShowRecruitmentModal(true)}
              >
                👥 طلب احتياج توظيف
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ padding: '7px 14px', fontSize: '12.5px', background: 'linear-gradient(135deg, #e11d48, #be123c)', color: '#fff', display: 'flex', alignItems: 'center', gap: '5px', boxShadow: '0 2px 8px rgba(225,29,72,0.3)', fontWeight: 'bold' }}
                onClick={() => setShowEmergencyCoverModal(true)}
              >
                🚨 طلب تغطية طوارئ
              </button>
            </div>
          </div>

          {/* Stats Bar */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '12px',
            marginBottom: '20px'
          }}>
            <div style={{ background: '#f8fafc', border: '1px solid var(--border)', padding: '14px', borderRadius: '12px', textAlign: 'center' }}>
              <span style={{ fontSize: '12px', color: 'var(--muted)', display: 'block', marginBottom: '4px' }}>إجمالي الطلبات المرسلة</span>
              <strong style={{ fontSize: '20px', color: 'var(--primary-dark)' }}>{sentStats.total}</strong>
            </div>
            <div style={{ background: '#fefce8', border: '1px solid #fef08a', padding: '14px', borderRadius: '12px', textAlign: 'center' }}>
              <span style={{ fontSize: '12px', color: '#854d0e', display: 'block', marginBottom: '4px' }}>⏳ قيد انتظار الإدارة العليا</span>
              <strong style={{ fontSize: '20px', color: '#ca8a04' }}>{sentStats.pending}</strong>
            </div>
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '14px', borderRadius: '12px', textAlign: 'center' }}>
              <span style={{ fontSize: '12px', color: '#166534', display: 'block', marginBottom: '4px' }}>🟢 معتمدة ومطبقة</span>
              <strong style={{ fontSize: '20px', color: '#16a34a' }}>{sentStats.approved}</strong>
            </div>
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', padding: '14px', borderRadius: '12px', textAlign: 'center' }}>
              <span style={{ fontSize: '12px', color: '#991b1b', display: 'block', marginBottom: '4px' }}>🔴 مرفوضة من الإدارة</span>
              <strong style={{ fontSize: '20px', color: '#dc2626' }}>{sentStats.rejected}</strong>
            </div>
          </div>

          {/* Category Tabs Pills */}
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '10px', marginBottom: '16px', borderBottom: '1px solid var(--border)' }}>
            {[
              { id: 'all', label: '🌐 جميع الطلبات', count: branchSentRequests.length },
              { id: 'emergency_cover', label: '🚨 تغطية طوارئ', count: branchSentRequests.filter(r => r.type === 'emergency_cover' || getSentReqMeta(r).cat === 'emergency_cover').length },
              { id: 'punch', label: '🖐️ بصمات يدوية', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'punch').length },
              { id: 'permission', label: '⏰ أذونات الموظفين', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'permission').length },
              { id: 'leave', label: '🏖️ طلبات الإجازات', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'leave').length },
              { id: 'adjustment', label: '⚖️ مكافآت وجزاءات', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'adjustment').length },
              { id: 'evaluation', label: '⭐️ تقييمات الأداء', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'evaluation').length },
              { id: 'roster', label: '📅 تعديل الجداول', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'roster').length },
              { id: 'resignation', label: '🚪 طلبات الاستقالة', count: branchSentRequests.filter(r => getSentReqMeta(r).cat === 'resignation').length }
            ].map(cat => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSentCategoryFilter(cat.id)}
                style={{
                  padding: '7px 14px',
                  borderRadius: '20px',
                  border: sentCategoryFilter === cat.id ? '2px solid var(--primary)' : '1px solid var(--border)',
                  background: sentCategoryFilter === cat.id ? 'var(--primary)' : 'var(--surface)',
                  color: sentCategoryFilter === cat.id ? '#fff' : 'var(--text)',
                  fontWeight: sentCategoryFilter === cat.id ? '800' : '600',
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  transition: 'all 0.15s ease'
                }}
              >
                <span>{cat.label}</span>
                <span style={{
                  background: sentCategoryFilter === cat.id ? 'rgba(255,255,255,0.25)' : 'var(--surface-muted)',
                  padding: '1px 7px',
                  borderRadius: '10px',
                  fontSize: '11px'
                }}>
                  {cat.count}
                </span>
              </button>
            ))}
          </div>

          {/* Filters Row */}
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '16px', background: 'var(--surface-muted)', padding: '12px', borderRadius: '12px', border: '1px solid var(--border)' }}>
            <div style={{ flex: '1 1 200px' }}>
              <input
                type="text"
                placeholder="🔍 بحث باسم الموظف أو الكود أو تفاصيل الطلب..."
                value={sentSearchQuery}
                onChange={(e) => setSentSearchQuery(e.target.value)}
                style={{ width: '100%', padding: '7px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                value={sentStatusFilter}
                onChange={(e) => setSentStatusFilter(e.target.value)}
                style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
              >
                <option value="all">-- جميع الحالات --</option>
                <option value="pending">⏳ قيد انتظار الإدارة العليا</option>
                <option value="approved">🟢 معتمد من الإدارة العليا</option>
                <option value="rejected">🔴 مرفوض من الإدارة</option>
              </select>

              <select
                value={sentEmpFilter}
                onChange={(e) => setSentEmpFilter(e.target.value)}
                style={{ padding: '7px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
              >
                <option value="all">-- جميع الموظفين --</option>
                {branchEmployees.map(e => (
                  <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                ))}
              </select>

              <input
                type="date"
                value={sentDateFilter}
                onChange={(e) => setSentDateFilter(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12px' }}
              />
              {sentDateFilter && (
                <button type="button" className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: '11px', color: 'var(--danger)' }} onClick={() => setSentDateFilter('')}>✕ مسح التاريخ</button>
              )}
            </div>
          </div>

          {/* Data List View */}
          {filteredSentRequests.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '36px 20px', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px solid var(--border)' }}>
              <span style={{ fontSize: '32px', display: 'block', marginBottom: '8px' }}>📭</span>
              <h4 style={{ margin: '0 0 6px', fontSize: '15px' }}>لا توجد طلبات تطابق خيارات البحث</h4>
              <p style={{ margin: 0, fontSize: '12.5px' }}>جرب تغيير تصنيف الطلبات أو الفلاتر أعلاه.</p>
            </div>
          ) : isMobileScreen ? (
            /* Mobile Cards View */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {filteredSentRequests.map((r, idx) => {
                const meta = getSentReqMeta(r);
                const empObj = branchEmployees.find(e => String(e.id) === String(r.employeeId)) || (state.employees || []).find(e => String(e.id) === String(r.employeeId));
                const dateStr = r.createdAt ? r.createdAt.slice(0, 10) : (r.date || r.startDate || '—');

                return (
                  <div
                    key={r.id || idx}
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: '14px',
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      boxShadow: '0 2px 6px rgba(0,0,0,0.03)'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          background: meta.bg,
                          border: `1px solid ${meta.border}`,
                          color: meta.text,
                          padding: '3px 8px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: '800'
                        }}>
                          {meta.label}
                        </span>
                      </div>
                      <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
                        📅 {dateStr}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong style={{ fontSize: '14px', color: 'var(--primary-dark)' }}>
                          {empObj ? `${empObj.name}` : (r.employeeName || 'موظف')}
                        </strong>
                        <span style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'block' }}>
                          كود: {empObj?.code || r.employeeCode || '—'}
                        </span>
                      </div>

                      <div>
                        {(r.status === 'approved' || r.adminApproved) ? (
                          <span className="approval-status-badge approved" style={{ fontSize: '11.5px' }}>🟢 معتمد نهائياً</span>
                        ) : (r.status === 'rejected' || r.adminDecision === 'rejected') ? (
                          <span className="approval-status-badge rejected" style={{ fontSize: '11.5px' }}>🔴 مرفوض</span>
                        ) : (
                          <span className="approval-status-badge pending" style={{ fontSize: '11.5px' }}>🟡 بانتظار الإدارة</span>
                        )}
                      </div>
                    </div>

                    {(r.reason || r.details || r.notes) && (
                      <div style={{ background: 'var(--surface-muted)', padding: '8px 10px', borderRadius: '8px', fontSize: '12px', color: 'var(--text-muted)' }}>
                        💬 {r.reason || r.details || r.notes}
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '4px' }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '6px 14px', fontSize: '12.5px', border: '1px solid var(--border)', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                        onClick={() => setPreviewModalReq(r)}
                      >
                        👁️ معاينة تفاصيل الطلب
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Desktop Table View */
            <div className="table-responsive">
              <table className="bylaws-table" style={{ fontSize: '13px' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', color: '#1e293b' }}>
                    <th>#</th>
                    <th>نوع الطلب</th>
                    <th>اسم الموظف</th>
                    <th>تاريخ الإرسال / الموعد</th>
                    <th>بيان وتفاصيل الطلب</th>
                    <th>موقف الإدارة العليا</th>
                    <th style={{ textAlign: 'center' }}>معاينة الطلب</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSentRequests.map((r, idx) => {
                    const meta = getSentReqMeta(r);
                    const empObj = branchEmployees.find(e => String(e.id) === String(r.employeeId)) || (state.employees || []).find(e => String(e.id) === String(r.employeeId));
                    const dateStr = r.createdAt ? r.createdAt.slice(0, 10) : (r.date || r.startDate || '—');

                    return (
                      <tr key={r.id || idx}>
                        <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                        <td>
                          <span style={{
                            background: meta.bg,
                            border: `1px solid ${meta.border}`,
                            color: meta.text,
                            padding: '3px 9px',
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontWeight: '800',
                            whiteSpace: 'nowrap'
                          }}>
                            {meta.label}
                          </span>
                        </td>
                        <td style={{ fontWeight: '800', color: 'var(--primary-dark)' }}>
                          {empObj ? `${empObj.name} (${empObj.code})` : (r.employeeName || 'موظف')}
                        </td>
                        <td style={{ fontWeight: '700', fontSize: '12px' }}>
                          📅 {dateStr} {dateStr !== '—' && `(${getArabicWeekday(dateStr)})`}
                        </td>
                        <td style={{ fontSize: '12.5px', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.reason || r.details || r.notes || '—'}
                        </td>
                        <td>
                          {(r.status === 'approved' || r.adminApproved) ? (
                            <span className="approval-status-badge approved">🟢 معتمد من الإدارة العليا</span>
                          ) : (r.status === 'rejected' || r.adminDecision === 'rejected') ? (
                            <span className="approval-status-badge rejected">🔴 مرفوض من الإدارة</span>
                          ) : (
                            <span className="approval-status-badge pending">🟡 بانتظار اعتماد الإدارة العليا</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ padding: '5px 12px', fontSize: '12px', border: '1px solid var(--border)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                            onClick={() => setPreviewModalReq(r)}
                          >
                            👁️ معاينة
                          </button>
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

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 1: MANUAL PUNCH REQUEST MODAL ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showManualPunchModal && renderInPortal(
        <div
          className="modal-backdrop"
          onClick={() => setShowManualPunchModal(false)}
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
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '12px 10px',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            boxSizing: 'border-box'
          }}
        >
          <div
            className="modal-content card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: manualPunchData.mode === 'multiple' ? '920px' : '620px',
              width: '95%',
              height: 'calc(100dvh - 28px)',
              maxHeight: 'calc(100dvh - 28px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              padding: 0,
              borderRadius: '16px',
              margin: 'auto',
              background: 'var(--surface, #ffffff)',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
              transition: 'max-width 0.2s ease'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '17px', color: '#0d9488', display: 'flex', alignItems: 'center', gap: '8px' }}>
                {manualPunchData.mode === 'multiple'
                  ? `🗓️ طلب تعديل / تسجيل بصمات لعدة أيام دفعة واحدة (${manualPunchData.selectedDays?.length || 0} أيام)`
                  : (manualPunchData.shiftId ? '🖐️ طلب تعديل بصمة مسجلة لموظف' : '🖐️ طلب إضافة / تسجيل بصمة يدوي لموظف')}
              </h3>
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 8px' }} onClick={() => setShowManualPunchModal(false)}>✕</button>
            </div>

            <form onSubmit={handleSubmitManualPunchRequest} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', margin: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px', WebkitOverflowScrolling: 'touch' }}>
                {manualPunchData.shiftId && manualPunchData.mode === 'single' && (
                  <div style={{ background: '#fef3c7', border: '1px solid #fcd34d', padding: '10px 14px', borderRadius: '10px', fontSize: '12.5px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>⚠️</span>
                    <span><strong>طلب تعديل بصمة رسمية:</strong> سيتم رفع هذا الطلب للإدارة العليا للاعتماد، وبمجرد الموافقة يتم تعديل بصمة الموظف فوراً في صفحة متابعة الحضور والانصراف.</span>
                  </div>
                )}

                {/* Employee Selector */}
                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>اختر الموظف:</label>
                  <select
                    value={manualPunchData.employeeId}
                    onChange={(e) => {
                      const empId = e.target.value;
                      const emp = branchEmployees.find(em => String(em.id) === String(empId));
                      const bH = emp?.breakHours || emp?.defaultBreakHours || emp?.branchesDetails?.[0]?.breakHours || '0';
                      setManualPunchData({
                        ...manualPunchData,
                        employeeId: empId,
                        breakHours: String(bH),
                        selectedDays: manualPunchData.mode === 'multiple' && manualPunchData.startDate && manualPunchData.endDate
                          ? generateBatchDaysList(
                            manualPunchData.startDate,
                            manualPunchData.endDate,
                            empId,
                            manualPunchData.timeIn || '09:00',
                            manualPunchData.timeOut || '17:00',
                            String(bH),
                            manualPunchData.punchType || 'full',
                            manualPunchData.excludeOffDays !== false,
                            state
                          )
                          : manualPunchData.selectedDays
                      });
                    }}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    <option value="">-- اختر موظف من الفرع --</option>
                    {branchEmployees.map((e) => {
                      const count = getEmployeeManualPunchesCount(e.id, state, matchesDateRange);
                      return (
                        <option key={e.id} value={e.id}>
                          {e.name} ({e.code}) — [مسجل له {count} بصمة يدوية هذا الشهر]
                        </option>
                      );
                    })}
                  </select>
                </div>

                {manualPunchData.employeeId && (() => {
                  const count = getEmployeeManualPunchesCount(manualPunchData.employeeId, state, matchesDateRange);
                  return (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '10px 14px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                      <span style={{ color: '#166534', fontWeight: 'bold' }}>🖐️ إجمالي البصمات اليدوية المسجلة للموظف خلال دورة الشهر الحالية:</span>
                      <span style={{ background: '#16a34a', color: '#fff', padding: '2px 10px', borderRadius: '12px', fontWeight: '900' }}>
                        {count} مرات
                      </span>
                    </div>
                  );
                })()}

                {/* Mode Selector Pill Toggle */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', background: '#f1f5f9', padding: '4px', borderRadius: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setManualPunchData(prev => ({ ...prev, mode: 'single' }))}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: 'none',
                      fontWeight: manualPunchData.mode === 'single' ? '800' : '600',
                      fontSize: '13px',
                      background: manualPunchData.mode === 'single' ? '#ffffff' : 'transparent',
                      color: manualPunchData.mode === 'single' ? '#0d9488' : '#64748b',
                      boxShadow: manualPunchData.mode === 'single' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px'
                    }}
                  >
                    <span>📅</span>
                    <span>يوم واحد (تعديل فردي)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManualPunchData(prev => {
                        let days = prev.selectedDays || [];
                        if (days.length === 0 && prev.employeeId && prev.startDate && prev.endDate) {
                          days = generateBatchDaysList(
                            prev.startDate,
                            prev.endDate,
                            prev.employeeId,
                            prev.timeIn || '09:00',
                            prev.timeOut || '17:00',
                            prev.breakHours || '0',
                            prev.punchType || 'full',
                            prev.excludeOffDays !== false,
                            state
                          );
                        }
                        return { ...prev, mode: 'multiple', selectedDays: days };
                      });
                    }}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: 'none',
                      fontWeight: manualPunchData.mode === 'multiple' ? '800' : '600',
                      fontSize: '13px',
                      background: manualPunchData.mode === 'multiple' ? '#0d9488' : 'transparent',
                      color: manualPunchData.mode === 'multiple' ? '#ffffff' : '#64748b',
                      boxShadow: manualPunchData.mode === 'multiple' ? '0 2px 4px rgba(13,148,136,0.3)' : 'none',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px'
                    }}
                  >
                    <span>🗓️</span>
                    <span>عدة أيام دفعة واحدة (فترة / متعدد)</span>
                  </button>
                </div>

                {/* ── MODE 1: SINGLE-DAY VIEW ── */}
                {manualPunchData.mode === 'single' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div className="field">
                        <label style={{ fontWeight: 'bold', fontSize: '13px' }}>تاريخ البصمة:</label>
                        <input
                          type="date"
                          value={manualPunchData.date}
                          onChange={(e) => setManualPunchData({ ...manualPunchData, date: e.target.value })}
                          required
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                        />
                      </div>
                      <div className="field">
                        <label style={{ fontWeight: 'bold', fontSize: '13px' }}>نوع التسجيل:</label>
                        <select
                          value={manualPunchData.punchType}
                          onChange={(e) => {
                            const newType = e.target.value;
                            setManualPunchData((prev) => ({
                              ...prev,
                              punchType: newType,
                              ...(newType === 'in' ? { timeOut: '' } : {})
                            }));
                          }}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                        >
                          <option value="full">حضور وانصراف (وردية كاملة)</option>
                          <option value="in">تسجيل حضور فقط (الوردية جارية)</option>
                          <option value="out">تسجيل انصراف فقط</option>
                          <option value="correction">تعديل توقيت بصمة سابقة</option>
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                      <div className="field">
                        <label style={{ fontWeight: 'bold', fontSize: '13px' }}>وقت الحضور (الدخول):</label>
                        <input
                          type="time"
                          value={manualPunchData.timeIn}
                          onChange={(e) => setManualPunchData({ ...manualPunchData, timeIn: e.target.value })}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                        />
                      </div>
                      <div className="field">
                        <label style={{ fontWeight: 'bold', fontSize: '13px', color: manualPunchData.punchType === 'in' ? '#6b7280' : 'inherit' }}>
                          وقت الانصراف (الخروج): {manualPunchData.punchType === 'in' && <span style={{ color: '#0d9488', fontSize: '11px' }}>(الوردية جارية)</span>}
                        </label>
                        <input
                          type="time"
                          value={manualPunchData.punchType === 'in' ? '' : manualPunchData.timeOut}
                          onChange={(e) => setManualPunchData({ ...manualPunchData, timeOut: e.target.value })}
                          disabled={manualPunchData.punchType === 'in'}
                          placeholder={manualPunchData.punchType === 'in' ? '--:--' : ''}
                          style={{
                            width: '100%',
                            padding: '8px 12px',
                            borderRadius: '8px',
                            border: '1px solid var(--border)',
                            backgroundColor: manualPunchData.punchType === 'in' ? '#f3f4f6' : 'inherit',
                            cursor: manualPunchData.punchType === 'in' ? 'not-allowed' : 'auto'
                          }}
                        />
                      </div>
                      <div className="field">
                        <label style={{ fontWeight: 'bold', fontSize: '13px' }}>ساعات البريك (تخصم):</label>
                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          max="12"
                          value={manualPunchData.breakHours}
                          onChange={(e) => setManualPunchData({ ...manualPunchData, breakHours: e.target.value })}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                        />
                      </div>
                    </div>

                    {manualPunchData.punchType === 'in' && manualPunchData.timeIn && (
                      <div style={{ background: '#f0fdf4', border: '1px solid #86efac', padding: '10px 14px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#166534' }}>
                        <span>🟢</span>
                        <span><strong>تسجيل / تعديل بصمة حضور فقط:</strong> سيتم تعديل وقت دخول الموظف إلى ({manualPunchData.timeIn}) مع إبقاء الوردية مستمرة دون تسجيل خروج أو إنهاء الوردية.</span>
                      </div>
                    )}

                    {manualPunchData.punchType !== 'in' && manualPunchData.timeIn && manualPunchData.timeOut && (() => {
                      const [inH, inM] = manualPunchData.timeIn.split(':').map(Number);
                      const [outH, outM] = manualPunchData.timeOut.split(':').map(Number);
                      let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
                      if (diff < 0) diff += 24 * 60;
                      const gross = Math.round((diff / 60) * 100) / 100;
                      const bH = Math.max(0, parseFloat(manualPunchData.breakHours) || 0);
                      const net = Math.max(0, Math.round((gross - bH) * 100) / 100);
                      return (
                        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '10px 14px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                          <span>⏱️ إجمالي التواجد: <strong>{gross} س</strong> (بريك: {bH} س)</span>
                          <span style={{ color: '#16a34a', fontWeight: '900' }}>✅ صافي ساعات العمل: {net} ساعة</span>
                        </div>
                      );
                    })()}
                  </>
                )}

                {/* ── MODE 2: MULTI-DAY BATCH VIEW ── */}
                {manualPunchData.mode === 'multiple' && (
                  <>
                    <div style={{ background: '#f0fdfa', border: '1px solid #99f6e4', padding: '12px 14px', borderRadius: '10px', fontSize: '12.5px', color: '#115e59', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span>💡</span>
                      <span><strong>تعديل البصمات لعدة أيام دفعة واحدة:</strong> حدد الفترة الزمنية أو أضف أياماً مخصصة، ثم يمكنك تطبيق توقيت موحد أو تعديل وقت كل يوم على حدة بدقة.</span>
                    </div>

                    {/* Multi-Day Selection Controls */}
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <span style={{ fontSize: '13px', fontWeight: 'bold', color: 'var(--text)' }}>طريقة تحديد الأيام:</span>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="button"
                            onClick={() => setManualPunchData(prev => ({ ...prev, selectionType: 'range' }))}
                            style={{
                              padding: '5px 12px',
                              borderRadius: '6px',
                              border: manualPunchData.selectionType === 'range' ? '1px solid #0d9488' : '1px solid #cbd5e1',
                              background: manualPunchData.selectionType === 'range' ? '#0d9488' : '#ffffff',
                              color: manualPunchData.selectionType === 'range' ? '#ffffff' : '#475569',
                              fontSize: '12px',
                              fontWeight: 'bold',
                              cursor: 'pointer'
                            }}
                          >
                            📅 فترة متصلة (من - إلى)
                          </button>
                          <button
                            type="button"
                            onClick={() => setManualPunchData(prev => ({ ...prev, selectionType: 'custom' }))}
                            style={{
                              padding: '5px 12px',
                              borderRadius: '6px',
                              border: manualPunchData.selectionType === 'custom' ? '1px solid #0d9488' : '1px solid #cbd5e1',
                              background: manualPunchData.selectionType === 'custom' ? '#0d9488' : '#ffffff',
                              color: manualPunchData.selectionType === 'custom' ? '#ffffff' : '#475569',
                              fontSize: '12px',
                              fontWeight: 'bold',
                              cursor: 'pointer'
                            }}
                          >
                            ➕ أيام مخصصة يدوياً
                          </button>
                        </div>
                      </div>

                      {manualPunchData.selectionType === 'range' ? (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', alignItems: 'flex-end' }}>
                          <div className="field">
                            <label style={{ fontWeight: 'bold', fontSize: '12.5px' }}>من تاريخ:</label>
                            <input
                              type="date"
                              value={manualPunchData.startDate}
                              onChange={(e) => setManualPunchData({ ...manualPunchData, startDate: e.target.value })}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                            />
                          </div>
                          <div className="field">
                            <label style={{ fontWeight: 'bold', fontSize: '12.5px' }}>إلى تاريخ:</label>
                            <input
                              type="date"
                              value={manualPunchData.endDate}
                              onChange={(e) => setManualPunchData({ ...manualPunchData, endDate: e.target.value })}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                            />
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', userSelect: 'none' }}>
                              <input
                                type="checkbox"
                                checked={manualPunchData.excludeOffDays !== false}
                                onChange={(e) => setManualPunchData({ ...manualPunchData, excludeOffDays: e.target.checked })}
                              />
                              <span>تخطي أيام الراحة الأسبوعية (Off)</span>
                            </label>
                            <button
                              type="button"
                              onClick={handleRegenerateBatchFromRange}
                              style={{
                                padding: '7px 14px',
                                background: '#0d9488',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '8px',
                                fontSize: '12.5px',
                                fontWeight: 'bold',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '6px'
                              }}
                            >
                              <span>🔄</span>
                              <span>توليد جدول الأيام</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end' }}>
                          <div className="field" style={{ flex: 1, maxWidth: '240px' }}>
                            <label style={{ fontWeight: 'bold', fontSize: '12.5px' }}>تاريخ اليوم المراد إضافته:</label>
                            <input
                              type="date"
                              value={manualPunchData.customDateInput}
                              onChange={(e) => setManualPunchData({ ...manualPunchData, customDateInput: e.target.value })}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => handleAddCustomDateToBatch(manualPunchData.customDateInput)}
                            style={{
                              padding: '8px 16px',
                              background: '#0d9488',
                              color: '#fff',
                              border: 'none',
                              borderRadius: '8px',
                              fontSize: '12.5px',
                              fontWeight: 'bold',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              height: '38px'
                            }}
                          >
                            <span>➕</span>
                            <span>إضافة اليوم للجدول</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Master Timings Bulk Applier */}
                    <div style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '12px 14px' }}>
                      <div style={{ fontSize: '12.5px', fontWeight: 'bold', color: '#334155', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>⚡</span>
                        <span>التوقيت الموحد (لتطبيقه على كافة الأيام أدناه بنقرة واحدة):</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px', alignItems: 'flex-end' }}>
                        <div>
                          <label style={{ fontSize: '11.5px', fontWeight: '600', color: '#64748b', display: 'block', marginBottom: '3px' }}>نوع التسجيل:</label>
                          <select
                            value={manualPunchData.punchType}
                            onChange={(e) => setManualPunchData({ ...manualPunchData, punchType: e.target.value })}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          >
                            <option value="full">وردية كاملة</option>
                            <option value="in">حضور فقط</option>
                            <option value="out">انصراف فقط</option>
                            <option value="correction">تعديل توقيت</option>
                          </select>
                        </div>
                        <div>
                          <label style={{ fontSize: '11.5px', fontWeight: '600', color: '#64748b', display: 'block', marginBottom: '3px' }}>وقت الحضور:</label>
                          <input
                            type="time"
                            value={manualPunchData.timeIn}
                            onChange={(e) => setManualPunchData({ ...manualPunchData, timeIn: e.target.value })}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '11.5px', fontWeight: '600', color: '#64748b', display: 'block', marginBottom: '3px' }}>وقت الانصراف:</label>
                          <input
                            type="time"
                            value={manualPunchData.punchType === 'in' ? '' : manualPunchData.timeOut}
                            disabled={manualPunchData.punchType === 'in'}
                            placeholder={manualPunchData.punchType === 'in' ? '--:--' : ''}
                            onChange={(e) => setManualPunchData({ ...manualPunchData, timeOut: e.target.value })}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '11.5px', fontWeight: '600', color: '#64748b', display: 'block', marginBottom: '3px' }}>بريك (س):</label>
                          <input
                            type="number"
                            step="0.25"
                            min="0"
                            max="12"
                            value={manualPunchData.breakHours}
                            onChange={(e) => setManualPunchData({ ...manualPunchData, breakHours: e.target.value })}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleApplyMasterTimesToBatch}
                          style={{
                            padding: '7px 12px',
                            background: '#047857',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            fontSize: '12px',
                            fontWeight: 'bold',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '4px',
                            height: '34px'
                          }}
                        >
                          <span>⚡</span>
                          <span>تطبيق على الكل</span>
                        </button>
                      </div>
                    </div>

                    {/* Batch Days Interactive Table */}
                    <div style={{ border: '1px solid #cbd5e1', borderRadius: '12px', overflow: 'hidden', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                      <div style={{ background: '#f8fafc', padding: '12px 16px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <span style={{ fontWeight: '800', fontSize: '13.5px', color: '#0f766e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span>📋</span>
                            <span>جدول الأيام المحددة للتعديل والمعاينة التفصيلية ({manualPunchData.selectedDays?.length || 0} يوم):</span>
                          </span>
                          <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block', marginTop: '2px' }}>
                            يمكنك تعديل توقيت الحضور والانصراف أو نوع التسجيل لكل يوم على حدة مباشرة في الجدول أدناه:
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                          {manualPunchData.selectedDays?.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualPunchData(prev => ({ ...prev, selectedDays: [] }))}
                              style={{ background: '#fee2e2', border: '1px solid #fca5a5', color: '#dc2626', padding: '4px 10px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '4px' }}
                            >
                              <span>🗑️</span>
                              <span>تفريغ الجدول</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {(!manualPunchData.selectedDays || manualPunchData.selectedDays.length === 0) ? (
                        <div style={{ padding: '28px 20px', textAlign: 'center', color: '#64748b', fontSize: '13px', background: '#fafafa' }}>
                          <span style={{ fontSize: '32px', display: 'block', marginBottom: '8px' }}>📭</span>
                          <div style={{ fontWeight: 'bold', color: '#334155', marginBottom: '4px' }}>لم يتم تحديد أي أيام بعد في الجدول</div>
                          <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '12px' }}>اختر فترة متصلة ثم اضغط "توليد جدول الأيام" أو أضف يوماً مخصصاً أعلاه</div>
                          <button
                            type="button"
                            onClick={() => handleAddCustomDateToBatch(getRealTodayStr())}
                            style={{ background: '#0d9488', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                          >
                            ➕ إضافة تاريخ اليوم ({getRealTodayStr()})
                          </button>
                        </div>
                      ) : (
                        <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                          <table className="bylaws-table" style={{ width: '100%', fontSize: '12px', margin: 0 }}>
                            <thead>
                              <tr style={{ background: '#f0fdf4', color: '#166534', position: 'sticky', top: 0, zIndex: 2 }}>
                                <th style={{ width: '35px', textAlign: 'center' }}>#</th>
                                <th style={{ minWidth: '140px' }}>التاريخ واليوم</th>
                                <th style={{ minWidth: '105px', textAlign: 'center' }}>نوع التسجيل</th>
                                <th style={{ textAlign: 'center', width: '105px' }}>وقت الحضور</th>
                                <th style={{ textAlign: 'center', width: '105px' }}>وقت الانصراف</th>
                                <th style={{ textAlign: 'center', width: '75px' }}>البريك</th>
                                <th style={{ textAlign: 'center', width: '95px' }}>الصافي</th>
                                <th style={{ width: '40px', textAlign: 'center' }}>حذف</th>
                              </tr>
                            </thead>
                            <tbody>
                              {manualPunchData.selectedDays.map((d, idx) => {
                                const isCheckInOnly = d.punchType === 'in';
                                return (
                                  <tr key={d.date} style={{ background: d.hasExistingShift ? '#fefce8' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc') }}>
                                    <td style={{ textAlign: 'center', fontWeight: 'bold', color: 'var(--muted)' }}>{idx + 1}</td>
                                    <td>
                                      <div style={{ fontWeight: 'bold', color: '#0f172a' }}>{d.date}</div>
                                      <div style={{ fontSize: '11px', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px', flexWrap: 'wrap' }}>
                                        <span style={{ fontWeight: '600' }}>{d.dayName}</span>
                                        {d.hasExistingShift && (
                                          <span style={{ color: '#b45309', background: '#fef3c7', padding: '1px 5px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 'bold' }}>
                                            وردية مسجلة
                                          </span>
                                        )}
                                        {d.isOff && (
                                          <span style={{ color: '#7e22ce', background: '#f3e8ff', padding: '1px 5px', borderRadius: '4px', fontSize: '10.5px', fontWeight: 'bold' }}>
                                            راحة
                                          </span>
                                        )}
                                        {!d.hasExistingShift && !d.isOff && (
                                          <span style={{ color: '#15803d', background: '#dcfce7', padding: '1px 5px', borderRadius: '4px', fontSize: '10.5px' }}>
                                            يوم جديد
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <select
                                        value={d.punchType || 'full'}
                                        onChange={(e) => handleUpdateBatchDayRow(d.date, 'punchType', e.target.value)}
                                        style={{ padding: '4px 6px', fontSize: '11.5px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '100%', maxWidth: '100px' }}
                                      >
                                        <option value="full">وردية كاملة</option>
                                        <option value="in">حضور فقط</option>
                                        <option value="out">انصراف فقط</option>
                                        <option value="correction">تعديل توقيت</option>
                                      </select>
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <input
                                        type="time"
                                        value={d.timeIn || '09:00'}
                                        onChange={(e) => handleUpdateBatchDayRow(d.date, 'timeIn', e.target.value)}
                                        style={{ padding: '4px 6px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '92px' }}
                                      />
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <input
                                        type="time"
                                        value={isCheckInOnly ? '' : (d.timeOut || '17:00')}
                                        disabled={isCheckInOnly}
                                        placeholder={isCheckInOnly ? '--:--' : ''}
                                        onChange={(e) => handleUpdateBatchDayRow(d.date, 'timeOut', e.target.value)}
                                        style={{
                                          padding: '4px 6px',
                                          fontSize: '12px',
                                          borderRadius: '6px',
                                          border: '1px solid #cbd5e1',
                                          width: '92px',
                                          backgroundColor: isCheckInOnly ? '#f1f5f9' : '#ffffff',
                                          cursor: isCheckInOnly ? 'not-allowed' : 'auto'
                                        }}
                                      />
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <input
                                        type="number"
                                        step="0.25"
                                        min="0"
                                        max="12"
                                        value={d.breakHours !== undefined ? d.breakHours : '0'}
                                        onChange={(e) => handleUpdateBatchDayRow(d.date, 'breakHours', e.target.value)}
                                        style={{ padding: '4px 6px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '60px', textAlign: 'center' }}
                                      />
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <strong style={{ color: '#0d9488', fontSize: '12.5px' }}>{formatMoney(d.netHours || 0)} س</strong>
                                      {(d.overtimeHours || 0) > 0 && (
                                        <div style={{ fontSize: '10.5px', color: '#16a34a', fontWeight: 'bold' }}>
                                          (+{formatMoney(d.overtimeHours)} إضافي)
                                        </div>
                                      )}
                                    </td>
                                    <td style={{ textAlign: 'center' }}>
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveBatchDay(d.date)}
                                        style={{ background: '#fee2e2', color: '#dc2626', border: 'none', borderRadius: '6px', padding: '4px 8px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }}
                                        title="حذف هذا اليوم من القائمة"
                                      >
                                        ✕
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Batch Summary KPI Bar */}
                    {manualPunchData.selectedDays?.length > 0 && (() => {
                      const totalDays = manualPunchData.selectedDays.length;
                      const totalReg = manualPunchData.selectedDays.reduce((acc, d) => acc + (d.regularHours || 0), 0);
                      const totalOt = manualPunchData.selectedDays.reduce((acc, d) => acc + (d.overtimeHours || 0), 0);
                      const totalNet = manualPunchData.selectedDays.reduce((acc, d) => acc + (d.netHours || 0), 0);
                      return (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
                          <div>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>إجمالي الأيام</span>
                            <strong style={{ fontSize: '14px', color: 'var(--primary-dark)' }}>{totalDays} يوم</strong>
                          </div>
                          <div>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>ساعات عادية</span>
                            <strong style={{ fontSize: '14px', color: '#0d9488' }}>{formatMoney(totalReg)} س</strong>
                          </div>
                          <div>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>ساعات إضافية</span>
                            <strong style={{ fontSize: '14px', color: '#16a34a' }}>{formatMoney(totalOt)} س</strong>
                          </div>
                          <div>
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>صافي الساعات الكلي</span>
                            <strong style={{ fontSize: '14px', color: '#0369a1' }}>{formatMoney(totalNet)} س</strong>
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}

                {/* ── PRE-SUBMISSION VERIFICATION PREVIEW (معاينة الأيام ومواعيدها قبل الإرسال) ── */}
                {manualPunchData.mode === 'multiple' ? (
                  manualPunchData.selectedDays?.length > 0 && (() => {
                    const totalDays = manualPunchData.selectedDays.length;
                    const totalNet = manualPunchData.selectedDays.reduce((acc, d) => acc + (d.netHours || 0), 0);
                    return (
                      <div style={{
                        background: 'linear-gradient(135deg, #f0fdfa, #ecfdf5)',
                        border: '1.5px solid #0d9488',
                        borderRadius: '12px',
                        padding: '14px 16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                        boxShadow: '0 2px 8px rgba(13, 148, 136, 0.08)'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '18px' }}>👁️</span>
                            <div>
                              <strong style={{ fontSize: '13.5px', color: '#0f766e' }}>
                                معاينة تفصيلية لمواعيد الأيام قبل إرسال الطلب للاعتماد ({totalDays} يوم):
                              </strong>
                              <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '2px' }}>
                                راجع المواعيد التالية بعناية، سيتم رفعها كطلب رسمي للإدارة العليا:
                              </div>
                            </div>
                          </div>
                          <span style={{ background: '#0d9488', color: '#ffffff', padding: '4px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold' }}>
                            إجمالي الصافي: {formatMoney(totalNet)} س
                          </span>
                        </div>

                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                          gap: '8px',
                          maxHeight: '160px',
                          overflowY: 'auto',
                          padding: '4px 2px'
                        }}>
                          {manualPunchData.selectedDays.map((d) => (
                            <div
                              key={d.date}
                              style={{
                                background: '#ffffff',
                                border: '1px solid #ccfbf1',
                                borderRadius: '8px',
                                padding: '8px 12px',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 'bold', fontSize: '12px', color: '#0f172a' }}>
                                  📅 {d.dayName} {d.date}
                                </div>
                                <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                                  {d.punchType === 'in'
                                    ? `🟢 دخول فقط: ${d.timeIn || '—'}`
                                    : `⏱️ ${d.timeIn || '—'} ➔ ${d.timeOut || '—'}`}
                                  {parseFloat(d.breakHours) > 0 ? ` (بريك ${d.breakHours}س)` : ''}
                                </div>
                              </div>
                              <div style={{ textAlign: 'left' }}>
                                <span style={{
                                  background: '#ccfbf1',
                                  color: '#0f766e',
                                  padding: '2px 8px',
                                  borderRadius: '6px',
                                  fontSize: '11.5px',
                                  fontWeight: '800'
                                }}>
                                  {formatMoney(d.netHours || 0)} س
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  /* Single Day Preview Box */
                  manualPunchData.date && (
                    <div style={{
                      background: 'linear-gradient(135deg, #f0fdfa, #ecfdf5)',
                      border: '1.5px solid #0d9488',
                      borderRadius: '12px',
                      padding: '12px 16px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '10px'
                    }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>👁️</span>
                          <strong style={{ fontSize: '13px', color: '#0f766e' }}>معاينة توقيت البصمة قبل الإرسال:</strong>
                        </div>
                        <div style={{ fontSize: '12px', color: '#334155', marginTop: '4px' }}>
                          📅 يوم {getArabicWeekday(manualPunchData.date)} ({manualPunchData.date})
                          {manualPunchData.punchType === 'in'
                            ? ` · تسجيل حضور فقط في تمام الساعة: ${manualPunchData.timeIn}`
                            : ` · من ${manualPunchData.timeIn || '—'} إلى ${manualPunchData.timeOut || '—'} · بريك: ${manualPunchData.breakHours || 0} س`}
                        </div>
                      </div>
                      {manualPunchData.punchType !== 'in' && manualPunchData.timeIn && manualPunchData.timeOut && (() => {
                        const [inH, inM] = manualPunchData.timeIn.split(':').map(Number);
                        const [outH, outM] = manualPunchData.timeOut.split(':').map(Number);
                        let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
                        if (diff < 0) diff += 24 * 60;
                        const gross = Math.round((diff / 60) * 100) / 100;
                        const bH = Math.max(0, parseFloat(manualPunchData.breakHours) || 0);
                        const net = Math.max(0, Math.round((gross - bH) * 100) / 100);
                        return (
                          <span style={{
                            background: '#0d9488',
                            color: '#ffffff',
                            padding: '4px 14px',
                            borderRadius: '8px',
                            fontSize: '13px',
                            fontWeight: '900'
                          }}>
                            {net} س صافي
                          </span>
                        );
                      })()}
                    </div>
                  )
                )}

                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>سبب التسجيل / التعديل اليدوي وملاحظات مدير الفرع:</label>
                  <textarea
                    rows="3"
                    placeholder="مثال: نسيان تسجيل البصمة بجهاز الفرع، عطل فني مؤقت بالجهاز، تكليف رسمي من الإدارة..."
                    value={manualPunchData.reason}
                    onChange={(e) => setManualPunchData({ ...manualPunchData, reason: e.target.value })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                </div>
              </div>

              <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end', gap: '10px', boxShadow: '0 -4px 12px rgba(0,0,0,0.03)' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowManualPunchModal(false)}>إلغاء</button>
                <button type="submit" className="btn btn-start" style={{ background: '#0d9488' }}>
                  {manualPunchData.mode === 'multiple'
                    ? `📤 إرسال طلب اعتماد البصمات لـ (${manualPunchData.selectedDays?.length || 0}) أيام للإدارة العليا (${formatMoney(manualPunchData.selectedDays?.reduce((acc, d) => acc + (d.netHours || 0), 0) || 0)} س صافي)`
                    : (manualPunchData.shiftId ? '📤 إرسال طلب تعديل البصمة للإدارة العليا للاعتماد' : '📤 إرسال طلب البصمة للإدارة العليا للاعتماد')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 1.5: EMPLOYEE PUNCHES PREVIEW MODAL (معاينة جدول بصمات الموظف) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {previewPunchesEmp && renderInPortal(
        <div
          className="modal-backdrop"
          onClick={() => setPreviewPunchesEmp(null)}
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
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '12px 10px',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            boxSizing: 'border-box'
          }}
        >
          {(() => {
            const emp = previewPunchesEmp;
            const cIdStr = String(liveBranch?.id || currentBranch?.id || '');
            const empShifts = (state.shifts || []).filter((s) => {
              if (!s || !s.date) return false;
              if (s.status === 'cancelled' || s.isCancelled) return false;
              const isMatch = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
              if (!isMatch) return false;
              const isThisBranchShift = String(s.branchId) === cIdStr || (!s.branchId && (String(emp.branchId) === cIdStr || (emp.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === cIdStr)))) || !cIdStr;
              if (!isThisBranchShift) return false;
              return matchesDateRange ? matchesDateRange(s.date) : true;
            }).sort((a, b) => {
              const dateA = String(a?.date || '');
              const dateB = String(b?.date || '');
              if (dateA !== dateB) return dateB.localeCompare(dateA);
              if (a?.isLiveActive && !b?.isLiveActive) return -1;
              if (!a?.isLiveActive && b?.isLiveActive) return 1;
              return String(b?.timeIn || '').localeCompare(String(a?.timeIn || ''));
            });

            // Include current active live shift if on duty and not yet finalized
            const currentLiveShift = getEmployeeLiveActiveShift(emp, state);
            if (currentLiveShift && !empShifts.some(s => s.date === currentLiveShift.date && s.timeIn === currentLiveShift.timeIn)) {
              empShifts.unshift({
                ...currentLiveShift,
                isLiveActive: true,
                timeOut: '—',
                hours: 0,
                breakHours: currentLiveShift.breakHours || 0
              });
            }

            const empHours = empShifts.reduce((acc, s) => acc + getEffectiveShiftHours(s, state), 0);
            const empBreak = empShifts.reduce((acc, s) => acc + (s.breakHours || 0), 0);
            const manualCount = getEmployeeManualPunchesCount(emp.id, state, matchesDateRange);

            return (
              <div
                className="modal-content card"
                onClick={(e) => e.stopPropagation()}
                style={{
                  maxWidth: '960px',
                  width: '96%',
                  height: 'calc(100dvh - 28px)',
                  maxHeight: 'calc(100dvh - 28px)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  padding: 0,
                  borderRadius: '16px',
                  margin: 'auto',
                  background: 'var(--surface, #ffffff)',
                  boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                }}
              >
                {/* Header */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '16px 20px',
                  borderBottom: '1px solid var(--border)',
                  background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                  color: '#ffffff',
                  flexShrink: 0
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '50%',
                      background: 'rgba(255,255,255,0.2)',
                      border: '2px solid rgba(255,255,255,0.4)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '18px',
                      fontWeight: 'bold',
                      color: '#ffffff'
                    }}>
                      {emp.name ? emp.name.charAt(0) : 'م'}
                    </div>
                    <div>
                      <h3 style={{ margin: 0, fontSize: '17px', color: '#ffffff', fontWeight: 800 }}>
                        📋 سجل بصمات وورديات: {emp.name}
                      </h3>
                      <div style={{ fontSize: '12.5px', color: 'rgba(255,255,255,0.85)', marginTop: '2px' }}>
                        كود الموظف: <strong>{emp.code}</strong> | {emp.jobTitle || 'موظف'} | فرع: {currentBranch?.name || ''} ({selectedMonth})
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn"
                      style={{
                        background: 'rgba(255,255,255,0.18)',
                        color: '#ffffff',
                        border: '1px solid rgba(255,255,255,0.3)',
                        padding: '6px 14px',
                        borderRadius: '8px',
                        fontSize: '12.5px',
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        cursor: 'pointer'
                      }}
                      onClick={() => handlePrintEmployeePunches(emp, empShifts)}
                    >
                      <span>🖨️</span>
                      <span>طباعة الكشف</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ color: '#ffffff', padding: '6px 10px', fontSize: '16px' }}
                      onClick={() => setPreviewPunchesEmp(null)}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {/* Subheader KPI Summary */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobileScreen ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                  gap: '10px',
                  background: '#f8fafc',
                  borderBottom: '1px solid var(--border)',
                  padding: '12px 20px',
                  flexShrink: 0,
                  textAlign: 'center'
                }}>
                  <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'block' }}>إجمالي الورديات</span>
                    <strong style={{ fontSize: '16px', color: '#0f172a' }}>{empShifts.length} وردية</strong>
                  </div>
                  <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'block' }}>صافي ساعات العمل</span>
                    <strong style={{ fontSize: '16px', color: '#0d9488' }}>{formatMoney(empHours)} ساعة</strong>
                  </div>
                  <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'block' }}>إجمالي البريك المخصوم</span>
                    <strong style={{ fontSize: '16px', color: '#b45309' }}>{formatMoney(empBreak)} ساعة</strong>
                  </div>
                  <div style={{ background: '#ffffff', padding: '8px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'block' }}>البصمات اليدوية</span>
                    <strong style={{ fontSize: '16px', color: manualCount > 0 ? '#b45309' : '#059669' }}>
                      {manualCount > 0 ? `🖐️ ${manualCount} بصمة` : '0'}
                    </strong>
                  </div>
                </div>

                {/* Table Container */}
                <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', WebkitOverflowScrolling: 'touch' }}>
                  {/* Floating Bulk Action Banner */}
                  {selectedShiftDates.length > 0 && (
                    <div style={{
                      background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                      color: '#ffffff',
                      padding: '10px 16px',
                      borderRadius: '10px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '12px',
                      boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 'bold' }}>
                        <span>✅</span>
                        <span>تم تحديد <strong>{selectedShiftDates.length}</strong> يوم / وردية</span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          type="button"
                          className="btn"
                          style={{
                            background: '#ffffff',
                            color: '#0f766e',
                            fontWeight: '800',
                            fontSize: '12.5px',
                            padding: '6px 14px',
                            borderRadius: '8px',
                            border: 'none',
                            cursor: 'pointer'
                          }}
                          onClick={() => {
                            handleOpenPunchEditModal(emp.id, null, null, selectedShiftDates);
                          }}
                        >
                          ✏️ طلب تعديل الأيام المحددة دفعة واحدة ({selectedShiftDates.length})
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ color: '#ffffff', border: '1px solid rgba(255,255,255,0.4)', fontSize: '12px', padding: '6px 10px' }}
                          onClick={() => setSelectedShiftDates([])}
                        >
                          إلغاء التحديد
                        </button>
                      </div>
                    </div>
                  )}

                  {empShifts.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--muted)' }}>
                      <span style={{ fontSize: '36px', display: 'block', marginBottom: '8px' }}>📭</span>
                      <h4 style={{ margin: '0 0 6px' }}>لا توجد بصمات مسجلة للموظف خلال هذه الفترة</h4>
                      <p style={{ margin: 0, fontSize: '13px' }}>يمكنك تسجيل أو طلب بصمة يدوية له بالضغط على الزر أدناه.</p>
                    </div>
                  ) : (
                    <div className="table-responsive">
                      <table className="bylaws-table" style={{ fontSize: '13px', width: '100%' }}>
                        <thead>
                          <tr style={{ background: '#f0fdf4', color: '#166534' }}>
                            <th style={{ width: '38px', textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={empShifts.length > 0 && selectedShiftDates.length === empShifts.length}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedShiftDates(empShifts.map((s) => s.date));
                                  } else {
                                    setSelectedShiftDates([]);
                                  }
                                }}
                                title="تحديد كل الأيام"
                              />
                            </th>
                            <th style={{ width: '35px' }}>#</th>
                            <th>التاريخ</th>
                            <th>اليوم</th>
                            <th style={{ textAlign: 'center' }}>وقت الحضور</th>
                            <th style={{ textAlign: 'center' }}>وقت الانصراف</th>
                            <th style={{ textAlign: 'center' }}>البريك</th>
                            <th style={{ textAlign: 'center' }}>صافي الساعات</th>
                            <th>الملاحظات والحالة</th>
                            <th style={{ textAlign: 'center', width: '130px' }}>إجراء</th>
                          </tr>
                        </thead>
                        <tbody>
                          {empShifts.map((s, idx) => {
                            const perm = isApprovedPermissionForDate(emp.id, s.date, state);
                            const hasPerm = s.hasApprovedPermission || !!perm;
                            const permHours = s.permissionHours || perm?.hours || (perm?.durationMinutes ? Math.round((perm.durationMinutes / 60) * 100) / 100 : 0);
                            const effHours = getEffectiveShiftHours(s, state);
                            const isManualShift = isShiftManualPunch(s);
                            const isChecked = selectedShiftDates.includes(s.date);

                            return (
                              <tr key={s.id || idx} style={{ background: isChecked ? 'rgba(13, 148, 136, 0.1)' : (hasPerm ? 'rgba(254, 243, 199, 0.25)' : 'transparent') }}>
                                <td style={{ textAlign: 'center' }}>
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setSelectedShiftDates((prev) => [...prev, s.date]);
                                      } else {
                                        setSelectedShiftDates((prev) => prev.filter((d) => d !== s.date));
                                      }
                                    }}
                                  />
                                </td>
                                <td style={{ color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                                <td style={{ fontWeight: '700' }}>{s.date}</td>
                                <td>{getArabicWeekday(s.date)}</td>
                                <td style={{ textAlign: 'center' }}>
                                  <span style={{ background: '#dcfce7', color: '#15803d', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                                    {s.timeIn || '—'}
                                  </span>
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '3px 8px', borderRadius: '6px', fontWeight: '700' }}>
                                    {s.timeOut || '—'}
                                  </span>
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  {(s.breakHours || 0) > 0 ? (
                                    <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '12px' }}>
                                      {formatMoney(s.breakHours)} س
                                    </span>
                                  ) : (
                                    <span style={{ color: 'var(--muted)' }}>—</span>
                                  )}
                                </td>
                                <td style={{ textAlign: 'center', fontWeight: '800', color: '#0d9488', fontSize: '13.5px' }}>
                                  {formatMoney(effHours)} س
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedDayDetails({
                                      punch: s,
                                      date: s.date,
                                      dayName: getArabicWeekday(s.date),
                                      employee: emp,
                                      hourlyRate: emp.hourlyRate || (emp.salary ? (parseFloat(emp.salary) / (parseFloat(emp.workDaysPerMonth || 26) * parseFloat(emp.workHoursPerDay || 8))) : 0),
                                      regH: s.regularHours || effHours,
                                      otH: s.overtimeHours || 0,
                                      totalH: effHours,
                                      breakH: s.breakHours,
                                      hasPerm,
                                      perm,
                                      permHours,
                                      effectiveOtStatus: s.overtimeStatus,
                                      effectiveOtHours: s.overtimeHours,
                                      isManualShift,
                                      cleanNotes: s.note || '',
                                      source: s.source || 'kiosk'
                                    })}
                                    title="عرض تفاصيل اليوم"
                                    style={{
                                      padding: '5px 10px',
                                      borderRadius: '8px',
                                      border: '1px solid #cbd5e1',
                                      background: '#f8fafc',
                                      cursor: 'pointer',
                                      fontSize: '15px',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      color: '#0f766e',
                                      boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                                    }}
                                  >
                                    📋
                                  </button>
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <button
                                    type="button"
                                    className="btn btn-outline"
                                    style={{
                                      padding: '4px 10px',
                                      fontSize: '11.5px',
                                      borderColor: '#0d9488',
                                      color: '#0d9488',
                                      fontWeight: 800,
                                      borderRadius: '6px',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px'
                                    }}
                                    onClick={() => handleOpenPunchEditModal(emp.id, s.date, s)}
                                  >
                                    <span>✏️</span>
                                    <span>طلب تعديل</span>
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr style={{ fontWeight: '800', background: '#f8fafc' }}>
                            <td colSpan="4" style={{ textAlign: 'right', paddingRight: '12px' }}>
                              المجموع ({empShifts.length} وردية)
                            </td>
                            <td colSpan="2"></td>
                            <td style={{ textAlign: 'center', color: '#b45309' }}>
                              {formatMoney(empBreak)} س
                            </td>
                            <td style={{ textAlign: 'center', color: '#0d9488' }}>
                              {formatMoney(empHours)} س
                            </td>
                            <td colSpan="2"></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}
                </div>

                {/* Footer Buttons */}
                <div style={{
                  padding: '14px 20px',
                  borderTop: '1px solid var(--border)',
                  background: 'var(--surface)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexShrink: 0
                }}>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{
                        padding: '8px 16px',
                        fontSize: '13px',
                        background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                      onClick={() => handleOpenPunchEditModal(emp.id)}
                    >
                      <span>➕</span>
                      <span>طلب إضافة بصمة</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{
                        padding: '8px 16px',
                        fontSize: '13px',
                        borderColor: '#0d9488',
                        color: '#0d9488',
                        fontWeight: 'bold',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}
                      onClick={() => {
                        handleOpenPunchEditModal(emp.id, null, null, selectedShiftDates);
                      }}
                    >
                      <span>🗓️</span>
                      <span>طلب تعديل لعدة أيام {selectedShiftDates.length > 0 ? `(${selectedShiftDates.length})` : ''}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: '8px 18px', fontSize: '13px' }}
                    onClick={() => setPreviewPunchesEmp(null)}
                  >
                    إغلاق المعاينة
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 2: UNIFIED BONUS / DEDUCTION POPUP MODAL ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showBonusModal && renderInPortal(
        <div
          className="modal-backdrop"
          onClick={() => setShowBonusModal(false)}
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
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '12px 10px',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            boxSizing: 'border-box'
          }}
        >
          <div
            className="modal-content card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '600px',
              width: '95%',
              maxHeight: 'calc(100dvh - 28px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              padding: 0,
              borderRadius: '16px',
              margin: 'auto',
              background: 'var(--surface, #ffffff)',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
            }}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '15px 20px',
              borderBottom: '1px solid var(--border)',
              background: bonusData.kind === 'penalty' ? '#fef2f2' : '#f0fdf4',
              flexShrink: 0
            }}>
              <h3 style={{
                margin: 0,
                fontSize: '16.5px',
                fontWeight: 800,
                color: bonusData.kind === 'penalty' ? '#b91c1c' : '#15803d',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                {bonusData.kind === 'penalty' ? '🔻 تقديم طلب خصم / جزاء لموظف بالفرع' : '🎁 تقديم طلب مكافأة / حافز لموظف بالفرع'}
              </h3>
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 8px' }} onClick={() => setShowBonusModal(false)}>✕</button>
            </div>

            <form onSubmit={handleSubmitBonusRequest} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', margin: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px', WebkitOverflowScrolling: 'touch' }}>
                <div className="field" style={{ margin: 0 }}>
                  <label style={{ fontWeight: 800, fontSize: '12.5px', display: 'block', marginBottom: '4px' }}>👤 اختر الموظف:</label>
                  <select
                    value={bonusData.employeeId}
                    onChange={(e) => setBonusData({ ...bonusData, employeeId: e.target.value })}
                    required
                    style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
                  >
                    <option value="">-- اختر موظف من الفرع --</option>
                    {branchEmployees.map((e) => (
                      <option key={e.id} value={e.id}>{e.name} ({e.code})</option>
                    ))}
                  </select>
                </div>

                <AdjustmentUnitInputCard
                  kind={bonusData.kind || 'bonus'}
                  onChangeKind={(nextKind) => setBonusData((prev) => ({ ...prev, kind: nextKind }))}
                  unitType={bonusData.unitType || 'fixed'}
                  onChangeUnitType={(nextUnit) => setBonusData((prev) => ({ ...prev, unitType: nextUnit, unitValue: '' }))}
                  unitValue={bonusData.unitValue}
                  onChangeUnitValue={(nextVal) => setBonusData((prev) => ({ ...prev, unitValue: nextVal }))}
                  date={bonusData.date}
                  onChangeDate={(nextDate) => setBonusData((prev) => ({ ...prev, date: nextDate }))}
                  reason={bonusData.reason}
                  onChangeReason={(nextReason) => setBonusData((prev) => ({ ...prev, reason: nextReason }))}
                  viewerRole="branch"
                  showQuickReasons
                />
              </div>

              <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end', gap: '10px', boxShadow: '0 -4px 12px rgba(0,0,0,0.03)' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowBonusModal(false)}>إلغاء</button>
                <button
                  type="submit"
                  className="btn btn-start"
                  style={{ background: bonusData.kind === 'penalty' ? '#dc2626' : '#16a34a', fontWeight: 800 }}
                >
                  📤 إرسال الطلب للإدارة العليا للاعتماد
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 3: LEAVE REQUEST ON BEHALF OF EMPLOYEE MODAL ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showLeaveModal && renderInPortal(
        <div
          className="modal-backdrop"
          onClick={() => setShowLeaveModal(false)}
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
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '12px 10px',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            boxSizing: 'border-box'
          }}
        >
          <div
            className="modal-content card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '600px',
              width: '94%',
              height: 'calc(100dvh - 28px)',
              maxHeight: 'calc(100dvh - 28px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              padding: 0,
              borderRadius: '16px',
              margin: 'auto',
              background: 'var(--surface, #ffffff)',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '17px', color: '#0284c7', display: 'flex', alignItems: 'center', gap: '8px' }}>
                🏖️ طلب إجازة لموظف بالفرع
              </h3>
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 8px' }} onClick={() => setShowLeaveModal(false)}>✕</button>
            </div>

            <form onSubmit={handleSubmitLeaveRequest} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', margin: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px', WebkitOverflowScrolling: 'touch' }}>
                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>اختر الموظف:</label>
                  <select
                    value={leaveData.employeeId}
                    onChange={(e) => setLeaveData({ ...leaveData, employeeId: e.target.value })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    <option value="">-- اختر موظف من الفرع --</option>
                    {branchEmployees.map((e) => {
                      const stats = calculateEmployeeLeaveStats(e, state);
                      return (
                        <option key={e.id} value={e.id}>
                          {e.name} ({e.code}) — [الرصيد المتبقي: {stats.remainingAnnualDays} يوم]
                        </option>
                      );
                    })}
                  </select>
                </div>

                {leaveData.employeeId && (() => {
                  const selectedEmp = branchEmployees.find(e => String(e.id) === String(leaveData.employeeId));
                  const stats = calculateEmployeeLeaveStats(selectedEmp, state);
                  return (
                    <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', padding: '10px 14px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                      <span style={{ color: '#0369a1', fontWeight: 'bold' }}>رصيد الإجازات السنوية المتبقي للموظف:</span>
                      <span style={{ background: stats.remainingAnnualDays > 0 ? '#0284c7' : '#dc2626', color: '#fff', padding: '2px 10px', borderRadius: '12px', fontWeight: '900' }}>
                        {stats.remainingAnnualDays} يوم متبقي (من إجمالي {stats.annualTotal})
                      </span>
                    </div>
                  );
                })()}

                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>نوع الإجازة:</label>
                  <select
                    value={leaveData.leaveType}
                    onChange={(e) => setLeaveData({ ...leaveData, leaveType: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    <option value="annual">إجازة سنوية اعتيادية (تُخصم من الرصيد السنوي)</option>
                    <option value="sick">إجازة مرضية (بتقرير طبي)</option>
                    <option value="casual">إجازة عارضة</option>
                    <option value="unpaid">إجازة بدون أجر</option>
                    <option value="marriage">إجازة زواج</option>
                    <option value="maternity">إجازة وضع / رعاية طفل</option>
                    <option value="bereavement">إجازة وفاة</option>
                  </select>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div className="field">
                    <label style={{ fontWeight: 'bold', fontSize: '13px' }}>من تاريخ (بداية الإجازة):</label>
                    <input
                      type="date"
                      value={leaveData.startDate}
                      onChange={(e) => setLeaveData({ ...leaveData, startDate: e.target.value })}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    />
                  </div>
                  <div className="field">
                    <label style={{ fontWeight: 'bold', fontSize: '13px' }}>إلى تاريخ (نهاية الإجازة):</label>
                    <input
                      type="date"
                      value={leaveData.endDate}
                      onChange={(e) => setLeaveData({ ...leaveData, endDate: e.target.value })}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    />
                  </div>
                </div>

                {leaveData.startDate && leaveData.endDate && (() => {
                  const s = new Date(leaveData.startDate);
                  const e = new Date(leaveData.endDate);
                  const days = Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1;
                  if (days > 0) {
                    return (
                      <div style={{ background: '#f8fafc', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '13px', fontWeight: 'bold', color: '#0284c7' }}>
                        ⏱️ إجمالي مدة الإجازة المحسوبة: {days} يوم
                      </div>
                    );
                  }
                  return null;
                })()}

                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>سبب وسبب طلب الإجازة:</label>
                  <textarea
                    rows="3"
                    placeholder="اكتب أسباب الإجازة أو تفاصيل التنسيق مع الفرع..."
                    value={leaveData.reason}
                    onChange={(e) => setLeaveData({ ...leaveData, reason: e.target.value })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                </div>
              </div>

              <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end', gap: '10px', boxShadow: '0 -4px 12px rgba(0,0,0,0.03)' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowLeaveModal(false)}>إلغاء</button>
                <button type="submit" className="btn btn-start" style={{ background: '#0284c7' }}>
                  📤 إرسال طلب الإجازة للإدارة العليا للاعتماد
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 5: BRANCH MANAGER EMPLOYEE EVALUATION MODAL ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showEvalModal && renderInPortal(
        <div
          className="modal-backdrop"
          onClick={() => setShowEvalModal(false)}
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
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: '12px 10px',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            boxSizing: 'border-box'
          }}
        >
          <div
            className="modal-content card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '680px',
              width: '94%',
              height: 'calc(100dvh - 28px)',
              maxHeight: 'calc(100dvh - 28px)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              padding: 0,
              borderRadius: '18px',
              margin: 'auto',
              background: 'var(--surface, #ffffff)',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
            }}
          >

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1.5px solid #ccfbf1', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '17.5px', color: '#0f766e', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>⭐</span>
                <span>رصد تقييم أداء موظف بالفرع</span>
              </h3>
              <button type="button" className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: '14px' }} onClick={() => setShowEvalModal(false)}>✕</button>
            </div>

            <form onSubmit={handleSubmitBranchEvaluation} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', margin: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '16px', WebkitOverflowScrolling: 'touch' }}>

                {/* Month Switcher System (Requirement 28) */}
                <div style={{
                  background: 'linear-gradient(135deg, #f0fdfa, #f8fafc)',
                  border: '1.5px solid #99f6e4',
                  borderRadius: '12px',
                  padding: '12px 16px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}>
                  <span style={{ fontSize: '13px', fontWeight: '800', color: '#0f766e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>🗓️</span>
                    <span>شهر التقييم المستهدف:</span>
                  </span>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        const cur = bmEvalMonth || selectedMonth || getRealTodayStr().slice(0, 7);
                        const [y, m] = cur.split('-').map(Number);
                        const d = new Date(y, m - 2, 1);
                        setBmEvalMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
                      }}
                      style={{ padding: '3px 8px', fontSize: '12px', background: '#fff', border: '1px solid #99f6e4', borderRadius: '6px' }}
                      title="الشهر السابق"
                    >
                      ◀
                    </button>

                    <input
                      type="month"
                      value={bmEvalMonth || selectedMonth || getRealTodayStr().slice(0, 7)}
                      onChange={(e) => setBmEvalMonth(e.target.value)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '8px',
                        border: '1.5px solid #0d9488',
                        fontWeight: 'bold',
                        fontSize: '13px',
                        color: '#0f766e',
                        background: '#fff',
                        cursor: 'pointer'
                      }}
                      required
                    />

                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        const cur = bmEvalMonth || selectedMonth || getRealTodayStr().slice(0, 7);
                        const [y, m] = cur.split('-').map(Number);
                        const d = new Date(y, m, 1);
                        setBmEvalMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
                      }}
                      style={{ padding: '3px 8px', fontSize: '12px', background: '#fff', border: '1px solid #99f6e4', borderRadius: '6px' }}
                      title="الشهر التالي"
                    >
                      ▶
                    </button>
                  </div>
                </div>

                {/* Employee Selector (Requirement 28) */}
                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px', color: '#1e293b' }}>اختر الموظف المراد تقييمه *</label>
                  <select
                    value={bmEvalEmpId}
                    onChange={(e) => setBmEvalEmpId(e.target.value)}
                    required
                    style={{ width: '100%', padding: '9px 14px', borderRadius: '10px', border: '1.5px solid #0d9488', fontWeight: 'bold', fontSize: '13.5px', background: '#fff' }}
                  >
                    <option value="">-- اختر موظف من طاقم الفرع --</option>
                    {branchEmployees
                      .filter(e => {
                        if (!e) return false;
                        if (currentBranch?.managerId && String(e.id) === String(currentBranch.managerId)) return false;
                        if (currentBranch?.managerCode && String(e.code) === String(currentBranch.managerCode)) return false;
                        if (state.currentUserId && String(e.id) === String(state.currentUserId)) return false;
                        if (e.jobTitle && (e.jobTitle.includes('مدير فرع') || e.jobTitle.includes('مدير الفرع'))) return false;
                        return true;
                      })
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name} (كود: {e.code} — الوظيفة: {e.jobTitle || 'موظف'})
                        </option>
                      ))}
                  </select>
                </div>

                {/* Immediate Job Title & Employee Info Card (Requirement 28) */}
                {bmEvalEmpId && (() => {
                  const selEmp = branchEmployees.find((e) => e && String(e.id) === String(bmEvalEmpId)) || (state.employees || []).find((e) => e && String(e.id) === String(bmEvalEmpId));
                  const totalSc = bmEvalItems.reduce((acc, i) => acc + (parseFloat(i.score) || 0), 0);
                  const maxSc = bmEvalItems.reduce((acc, i) => acc + (parseFloat(i.maxScore) || 20), 0);
                  const pct = maxSc > 0 ? Math.round((totalSc / maxSc) * 100) : 0;

                  return (
                    <div style={{
                      background: 'linear-gradient(135deg, #f0fdfa, #e6fffa)',
                      border: '2px solid #0d9488',
                      padding: '14px 18px',
                      borderRadius: '14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      boxShadow: '0 3px 10px rgba(13,148,136,0.08)'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '18px' }}>👤</span>
                          <strong style={{ fontSize: '15.5px', color: '#0f172a' }}>{selEmp?.name}</strong>
                          <span style={{ fontSize: '12px', background: '#ccfbf1', color: '#0f766e', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>
                            كود: {selEmp?.code}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontSize: '12px', color: '#475569' }}>📍 الفرع:</span>
                          <strong style={{ color: '#0f766e', fontSize: '13px' }}>{currentBranch?.name || 'الفرع'}</strong>
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', borderTop: '1px solid #99f6e4', paddingTop: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '13px', color: '#0f766e', fontWeight: 'bold' }}>الوظيفة المعتمدة:</span>
                          <span style={{
                            background: '#0d9488',
                            color: '#ffffff',
                            padding: '4px 14px',
                            borderRadius: '8px',
                            fontWeight: '900',
                            fontSize: '14px',
                            boxShadow: '0 2px 6px rgba(13,148,136,0.2)'
                          }}>
                            👔 {selEmp?.jobTitle || 'موظف'}
                          </span>
                          <span style={{ fontSize: '12px', color: '#64748b' }}>
                            ({bmEvalItems.length} معايير محملة)
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '12.5px', color: '#0f766e', fontWeight: 'bold' }}>الدرجة والنسبة:</span>
                          <span style={{
                            background: pct >= 85 ? '#dcfce7' : pct >= 70 ? '#fef3c7' : '#fee2e2',
                            color: pct >= 85 ? '#15803d' : pct >= 70 ? '#b45309' : '#b91c1c',
                            border: `1px solid ${pct >= 85 ? '#86efac' : pct >= 70 ? '#fde68a' : '#fca5a5'}`,
                            padding: '3px 12px',
                            borderRadius: '8px',
                            fontWeight: '900',
                            fontSize: '15px'
                          }}>
                            {totalSc} / {maxSc} ({pct}%)
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Dynamic Job Criteria Rows */}
                {bmEvalItems.length > 0 && (
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                      <label style={{ fontWeight: '800', fontSize: '13.5px', color: '#1e293b' }}>
                        📋 بنود التقييم المعتمدة لوظيفة الموظف ({bmEvalItems.length} معايير):
                      </label>
                      <span style={{ fontSize: '12px', color: '#64748b' }}>
                        الدرجة من 0 إلى الدرجة القصوى
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {bmEvalItems.map((item, idx) => (
                        <div
                          key={item.id || idx}
                          style={{
                            display: 'flex',
                            gap: '12px',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            background: '#ffffff',
                            padding: '10px 14px',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1'
                          }}
                        >
                          <div style={{ flex: '3 1 250px' }}>
                            <div style={{ fontWeight: 'bold', fontSize: '13px', color: '#0f172a' }}>
                              #{idx + 1} — {item.title}
                            </div>
                            {item.description && (
                              <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                                {item.description}
                              </div>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <label style={{ fontSize: '12px', color: '#475569', fontWeight: 'bold' }}>الدرجة:</label>
                            <input
                              type="number"
                              min="0"
                              max={item.maxScore}
                              value={item.score}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                setBmEvalItems(bmEvalItems.map((i) => i.id === item.id ? { ...i, score: Math.min(val, item.maxScore) } : i));
                              }}
                              style={{ width: '75px', padding: '6px 8px', borderRadius: '6px', border: '1.5px solid #0d9488', textAlign: 'center', fontWeight: 'bold', fontSize: '14px', color: '#0f766e' }}
                              required
                            />
                            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#64748b' }}>
                              / {item.maxScore}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Manager Notes */}
                <div className="field">
                  <label style={{ fontWeight: 'bold', fontSize: '13px' }}>📝 ملاحظات وتوصيات مدير الفرع على أداء الموظف</label>
                  <textarea
                    rows="2"
                    placeholder="اكتب ملاحظاتك التوجيهية وتوصياتك الإدارية..."
                    value={bmEvalNotes}
                    onChange={(e) => setBmEvalNotes(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                </div>
              </div>

              {/* Action Buttons Sticky Footer */}
              <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface)', flexShrink: 0, display: 'flex', justifyContent: 'flex-end', gap: '10px', boxShadow: '0 -4px 12px rgba(0,0,0,0.03)' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowEvalModal(false)}>
                  إلغاء
                </button>
                <button type="submit" className="btn btn-start" style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', padding: '10px 22px', fontSize: '13.5px' }}>
                  🚀 إرسال التقييم للموظف للمراجعة والرد الأول
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* ── MODAL 6: EMPLOYEE ROSTER EDIT MODAL (Global for all tabs) ── */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showRosterEditModal && (
        <EmployeeRosterEditModal
          isOpen={showRosterEditModal}
          onClose={() => {
            setShowRosterEditModal(false);
            setRosterEditTargetEmp(null);
          }}
          employee={rosterEditTargetEmp || (rosterEditEmpId ? branchEmployees.find(e => String(e.id) === String(rosterEditEmpId)) : null) || branchEmployees[0] || null}
          employees={branchEmployees}
          branchId={currentBranch?.id}
          branchName={currentBranch?.name}
          selectedMonth={selectedMonth || (getRealTodayStr ? getRealTodayStr().slice(0, 7) : new Date().toISOString().slice(0, 7))}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          isBranchManager={true}
        />
      )}

      {/* Branch Sales Entry Modal for Branch Manager */}
      {showBranchSalesModal && (
        <BranchSalesEntryModal
          isOpen={showBranchSalesModal}
          onClose={() => setShowBranchSalesModal(false)}
          onSave={async (newSale) => {
            const existingIndex = (state.branchSales || []).findIndex((s) => s.id === newSale.id);
            let updatedList;
            if (existingIndex >= 0) {
              updatedList = [...(state.branchSales || [])];
              updatedList[existingIndex] = newSale;
            } else {
              updatedList = [newSale, ...(state.branchSales || [])];
            }

            const newSalesNotif = {
              id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
              type: 'branch_sales_entry',
              title: `💰 مبيعات يومية مسجلة: ${currentBranch?.name || ''}`,
              message: `قام مدير فرع ${currentBranch?.name || ''} بتسجيل مبيعات يوم (${newSale.date}) بإجمالي ${newSale.totalSales.toLocaleString('ar-EG')} ج.م.`,
              branchId: currentBranch?.id,
              branchName: currentBranch?.name,
              date: newSale.date,
              timestamp: new Date().toISOString(),
              read: false
            };

            const updatedState = {
              ...state,
              branchSales: updatedList,
              notifications: [newSalesNotif, ...(state.notifications || [])]
            };
            setState(updatedState);
            if (saveState) await saveState(updatedState);
            showToast?.(`✅ تم حفظ مبيعات الفرع ليوم (${newSale.date}) بنجاح`);
            setShowBranchSalesModal(false);
          }}
          branches={state.branches || []}
          preselectedBranchId={currentBranch?.id}
          isBranchManager={true}
        />
      )}

      {lightboxPhoto && (
        <div
          className="lightbox-overlay"
          onClick={() => setLightboxPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(10, 15, 29, 0.92)',
            backdropFilter: 'blur(10px)',
            zIndex: 99999,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px'
          }}
        >
          <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: '850px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
            <h4 style={{ margin: 0, color: '#f8fafc', fontSize: '15px', fontWeight: 800 }}>
              📸 {lightboxPhoto.title || 'معاينة الصورة'}
            </h4>
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              className="btn"
              style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', fontWeight: 800, cursor: 'pointer' }}
            >
              ✕ إغلاق
            </button>
          </div>
          <div onClick={e => e.stopPropagation()} style={{ maxWidth: '850px', maxHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <img
              src={lightboxPhoto.url}
              alt="صورة"
              style={{ maxWidth: '100%', maxHeight: '78vh', objectFit: 'contain', borderRadius: '12px', boxShadow: '0 10px 30px rgba(0,0,0,0.6)', border: '2px solid rgba(255,255,255,0.15)' }}
            />
          </div>
        </div>
      )}

      {/* ── Branch Recruitment Need Modal ── */}
      {showRecruitmentModal && (
        <BranchRecruitmentNeedModal
          isOpen={showRecruitmentModal}
          onClose={() => setShowRecruitmentModal(false)}
          currentBranch={currentBranch}
          managerEmp={managerEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
        />
      )}

      {/* ── Branch Emergency Cover Modal (طلب تغطية طوارئ وبدلاء الفروع) ── */}
      {showEmergencyCoverModal && (
        <BranchEmergencyCoverModal
          isOpen={showEmergencyCoverModal}
          onClose={() => setShowEmergencyCoverModal(false)}
          currentBranch={currentBranch}
          managerEmp={managerEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
        />
      )}

      {/* ── Day Details Modal (نافذة تفاصيل اليوم) ── */}
      <DayDetailsModal
        details={selectedDayDetails}
        onClose={() => setSelectedDayDetails(null)}
      />

    </div>
  );
}
