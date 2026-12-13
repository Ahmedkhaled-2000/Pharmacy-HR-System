import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { applyShiftSwapToRosters, arabicWeekday, shouldShowRequestToBranch, getEmpDisplayName, isEmployeeActive, normalizeState, fmt } from '../../utils/formatters';
import { calculateInclusiveLeaveDays } from '../../utils/universalCalculationKernel';
import { normalizeLoanSchedule } from '../../utils/loansEngine';
import { normalizeSchedule, getEmployeeDaySchedule, projectRosterToMonth } from '../../utils/rosterEngine';
import { notifyEmployeeEarlyExitWarning, notifyOnPenaltyApplied } from '../../utils/gmailService';
import { recalculateEmployeeCycleLateness, applyApprovedPermissionsToShifts, isApprovedPermissionForDate, reconcileEmployeeScheduleOrPunchChange, changePermissionCompensationAndRecalculate, changePermissionDurationAndRecalculate } from '../../utils/latePenaltyEngine';
import { mutateLeaveRequestAttributes } from '../../utils/leaveMutationEngine';
import { normalizeLeaveTypeKey, resolveLeaveTypeInfo, formatPermissionDurationArabic, computeSyncedPermissionTimeRange } from '../../utils/requestHistoryHelper';
import { ApprovalTimelineStepper, PermissionCycleHistoryAndControls, LeaveCycleHistoryAndControls } from './RequestCycleContextPanels';
import { shouldRouteDirectToAdmin, isBranchWithoutManager, isDualApprovalRequest, isEmployeeBranchManager, isUpperManagementEmp } from '../../utils/jobsHelper';
import { syncNow, fetchRemoteState, hardDeleteEntityFast, purgeAllRequestsCloudAndLocal, saveStateLocally, broadcastStateChange } from '../../utils/offlineSync';
import { apiSubmitRequestDecision, apiSaveSettingsSlice } from '../../utils/apiClient';
import { emitLiveRequestUpdated, emitEntityChange } from '../../utils/socketClient';
import { putRequestsBatch } from '../../utils/localDatabase';
import { createRequestDecisionNotification } from '../../utils/notificationEngine';
import { getActivePayrollMonth, getCycleDateRange, getPayrollMonthForDate, isPayrollMonthFrozen, AR_MONTHS_NAMES } from '../../utils/periodEngine';
import { collectUnifiedRequests, isPendingRequestUnified, getUnifiedRequestDate, isDeviceMappingRequest } from '../../utils/requestsSelector';
import { useUI } from '../../context/UIContext';
import { saveFaceDescriptor, saveHandDescriptor, deleteFaceDescriptor, deleteHandDescriptor } from '../../utils/faceStorage';
import { enqueueRequestDecision, executeFullSync } from '../../utils/syncEngine';
import { getLifecycleBadge, REQUEST_STATES } from '../../utils/requestLifecycle';
import { sendEmployeeRequestDecisionWhatsApp } from '../../utils/whatsappTemplates';
import { nextDecisionRevision, buildWaivedIncidentFields, buildWaivedShiftFields } from '../../utils/penaltyDecisionHelpers';
import {
  formatArabicDateTime,
  resolveBranchManager,
  resolveBranchDecisionActor,
  resolveHigherManagementActor,
  isBranchCreatedRequest,
  resolveBranchStageDisplay,
  resolveHigherMgmtStageTimestamp
} from '../../utils/requestAttributionHelper';
import { AdjustmentPreviewAndEditPanel } from './RequestCycleContextPanels';
import {
  computeAdjustmentMonetaryBreakdown,
  isPlainAdjustmentRequest,
  mutateAdjustmentRequestAndSyncState,
  normalizeAdjustmentKind,
  normalizeAdjustmentUnitType,
  resolveAdjustmentUnitValue,
  buildAdjustmentPayrollDescription
} from '../../utils/adjustmentCalculationEngine';
import { dispatchAtomicRequestDecision, dispatchBatchRequestDecisions } from '../../utils/requestDecisionDispatcher';
import {
  FIXED_HOURS_DEFICIT_REJECTION_TEXT,
  buildFixedHoursRequestCardViewModel
} from '../../utils/fixedPayslipViewModel';

export function isPendingRequest(r) {
  return isPendingRequestUnified(r);
}

export function getFormattedRequestBadge(type, leaveType, targetAction, fullReq = null) {
  let reqObj = null;
  let resolvedType = type;
  let resolvedLeaveType = leaveType;
  let resolvedAction = targetAction;

  if (type && typeof type === 'object') {
    reqObj = type;
    resolvedType = type.type || type.requestType;
    resolvedLeaveType = type.leaveType;
    resolvedAction = type.targetAction || type.actionType || targetAction;
  } else if (fullReq && typeof fullReq === 'object') {
    reqObj = fullReq;
  }

  const cleanType = String(resolvedType || '').trim().toLowerCase();
  const cleanLeaveType = String(resolvedLeaveType || '').trim().toLowerCase();
  const cleanAction = String(resolvedAction || '').trim().toLowerCase();

  // فحص صريح وشامل للإجازات أولاً قبل أي فحص آخر لضمان عدم الخلط مع بصمات الفرع
  const isLeave = Boolean(
    cleanType === 'leave' ||
    cleanType === 'leave_request' ||
    cleanType === 'annual_leave' ||
    cleanType === 'sick_leave' ||
    cleanType === 'unpaid_leave' ||
    cleanType === 'casual_leave' ||
    cleanType === 'weekly_rest' ||
    String(reqObj?.id || '').startsWith('req_leave_') ||
    cleanLeaveType ||
    reqObj?.leaveType
  );

  if (isLeave) {
    const rawLeave = String(reqObj?.leaveType || cleanLeaveType || '').toLowerCase();
    if (cleanLeaveType === 'weekly_rest' || cleanType === 'weekly_rest') return <span className="badge badge-info" style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd' }}>🛋️ راحة أسبوعية</span>;
    if (cleanLeaveType === 'annual' || cleanType === 'annual_leave') return <span className="badge badge-success">🏖️ إجازة سنوية</span>;
    if (cleanLeaveType === 'unpaid' || cleanType === 'unpaid_leave') return <span className="badge badge-warning">⏱️ إجازة غير مدفوعة</span>;
    if (cleanLeaveType === 'sick' || cleanType === 'sick_leave') return <span className="badge badge-danger">🏥 إجازة مرضية</span>;
    if (cleanLeaveType === 'casual' || cleanType === 'casual_leave') return <span className="badge badge-info">🌴 إجازة عارضة</span>;
    if (cleanLeaveType === 'marriage') return <span className="badge badge-primary">💍 إجازة زواج</span>;
    if (cleanLeaveType === 'maternity') return <span className="badge badge-primary">👶 إجازة وضع</span>;
    if (cleanLeaveType === 'bereavement') return <span className="badge badge-secondary">🖤 إجازة وفاة</span>;
    if (rawLeave.includes('رسمي') || rawLeave.includes('official') || String(reqObj?.details || '').includes('إجازة رسمية')) {
      return <span className="badge badge-success" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🏖️ إجازة رسمية</span>;
    }
    return <span className="badge badge-success">🏖️ طلب إجازة</span>;
  }

  // فحص ما إذا كان الطلب تعديل بصمة موظف أو تسجيل بصمة يدوي من مدير الفرع أو الإدارة
  const isBranchPunch = Boolean(
    (reqObj?.submittedByBranchManager && (cleanType === 'manual_punch' || cleanType === 'branch_punch_edit' || cleanType === 'punch_correction' || String(reqObj?.id || '').startsWith('req_punch_') || reqObj?.subType?.includes('punch'))) ||
    reqObj?.subType === 'punch_correction' ||
    reqObj?.subType === 'manual_punch_request' ||
    String(reqObj?.id || '').startsWith('req_punch_') ||
    cleanType === 'branch_punch_edit' ||
    cleanType === 'manual_punch' ||
    (cleanType === 'punch_correction' && !reqObj?.photoUrl && !reqObj?.drivePhotoUrl && cleanType !== 'biometric_verification')
  );

  if (isBranchPunch) {
    if (reqObj?.isMultiDay || (Array.isArray(reqObj?.dates) && reqObj.dates.length > 1) || (Array.isArray(reqObj?.batchDays) && reqObj.batchDays.length > 1)) {
      const daysCount = reqObj.daysCount || reqObj.dates?.length || reqObj.batchDays?.length || 0;
      return <span className="badge" style={{ background: '#0d9488', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🗓️ تعديل بصمات لعدة أيام ({daysCount} أيام)</span>;
    }
    const punchAction = String(reqObj?.punchType || cleanAction || '').toLowerCase();
    const isCheckIn = punchAction === 'in' || punchAction === 'shift_start' || punchAction === 'دخول' || punchAction === 'حضور' || String(reqObj?.details || '').includes('حضور فقط') || String(reqObj?.typeLabel || '').includes('حضور');
    const isCheckOut = punchAction === 'out' || punchAction === 'shift_end' || punchAction === 'خروج' || punchAction === 'انصراف' || String(reqObj?.details || '').includes('انصراف فقط') || String(reqObj?.typeLabel || '').includes('انصراف');
    const isEdit = Boolean(reqObj?.shiftId || reqObj?.subType === 'punch_correction' || String(reqObj?.details || '').includes('طلب تعديل بصمة') || String(reqObj?.typeLabel || '').includes('تعديل بصمة'));

    if (isCheckIn) {
      return <span className="badge" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🟢 تعديل بصمة حضور (مدير الفرع)</span>;
    }
    if (isCheckOut) {
      return <span className="badge" style={{ background: '#dc2626', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🔴 تعديل بصمة انصراف (مدير الفرع)</span>;
    }
    if (isEdit) {
      return <span className="badge" style={{ background: '#0d9488', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🖐️ طلب تعديل بصمة مسجلة</span>;
    }
    return <span className="badge" style={{ background: '#0d9488', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🖐️ طلب تسجيل بصمة يدوي</span>;
  }

  if (cleanType === 'expense' || cleanType === 'financial_expense' || cleanType === 'invoice' || cleanType === 'financial' || cleanType === 'financial_alert') {
    return <span className="badge" style={{ background: '#e11d48', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>📑 اعتماد فاتورة / مصروف</span>;
  }
  if (cleanType === 'income' || cleanType === 'financial_income') {
    return <span className="badge" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>💵 اعتماد إيراد مالي</span>;
  }
  if (cleanType === 'advance' || cleanType === 'loan' || cleanType === 'سلفة') {
    return <span className="badge badge-warning">💰 طلب سلفة</span>;
  }
  if (cleanType === 'meds' || cleanType === 'credit_medicine' || cleanType === 'أدوية') {
    return <span className="badge badge-warning" style={{ background: '#7c3aed', color: '#fff' }}>💊 سحب أدوية آجل</span>;
  }
  if (cleanType === 'permission' || cleanType === 'إذن' || cleanType === 'late_permission' || cleanType === 'early_leave') {
    return <span className="badge badge-info">⏳ طلب إذن</span>;
  }
  if (cleanType === 'penalty' || cleanType === 'early_exit' || cleanType === 'disciplinary_penalty' || cleanType === 'violation' || String(type || '').startsWith('disc_')) {
    return <span className="badge badge-danger">⚠️ جزاء تأديبي</span>;
  }
  if (cleanType === 'penalty_objection' || cleanType === 'objection' || cleanType === 'تظلم') {
    return <span className="badge badge-warning" style={{ background: '#b45309', color: '#fff' }}>⚖️ تظلم على جزاء</span>;
  }
  if (cleanType === 'swap' || cleanType === 'shift_swap' || cleanType === 'تبديل') {
    return <span className="badge badge-primary">🔄 تبديل وردية</span>;
  }
  if (cleanType === 'shift_adjustment' || cleanType === 'تعديل شيفت') {
    return <span className="badge" style={{ background: '#7c3aed', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🔄 تعديل موعد شيفت</span>;
  }
  if (cleanType === 'comp_off_grant') {
    return <span className="badge" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🛋️ احتساب بدل راحة</span>;
  }
  if (cleanType === 'leave_comp_off' || cleanType === 'comp_off') {
    return <span className="badge" style={{ background: '#0891b2', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🛋️ إجازة بدل راحة</span>;
  }
  if (cleanType === 'roster_update' || cleanType === 'roster_edit' || cleanType === 'roster_edit_request' || cleanType === 'schedule_edit') {
    return <span className="badge badge-warning">📅 تعديل جدول شهري</span>;
  }
  if (cleanType === 'bonus' || cleanType === 'reward' || cleanType === 'مكافأة') {
    return <span className="badge badge-success">🏆 إضافة مكافأة</span>;
  }
  if (cleanType === 'forgotten_break' || cleanType === 'break_forgotten' || cleanType === 'break_confirmation' || cleanType === 'نسيان بصمة بريك' || (cleanType.includes('break') && !cleanType.includes('log'))) {
    return <span className="badge" style={{ background: '#d97706', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>☕ نسيان بصمة بريك</span>;
  }
  if (cleanType === 'overtime' || cleanType === 'overtime_request' || cleanType === 'إضافي') {
    return <span className="badge badge-success">⭐ ساعات إضافية</span>;
  }
  if (cleanType === 'fixed_day_hours_approval' || cleanType === 'fixed_day_hours' || cleanType === 'fixed_hours_approval' || cleanType === 'اعتماد نقص ساعات يوم') {
    return <span className="badge" style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fcd34d', fontWeight: 800, padding: '4px 8px', borderRadius: '6px' }}>⏳ اعتماد نقص ساعات يوم (راتب ثابت)</span>;
  }
  if (cleanType === 'mobile_permission_unlock' || cleanType === 'permission_unlock' || cleanType === 'mobile_unlock' || cleanType === 'طلب إتاحة صلاحية') {
    return <span className="badge" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #6ee7b7', fontWeight: 800, padding: '4px 8px', borderRadius: '6px' }}>🔑 طلب إتاحة صلاحية أندرويد</span>;
  }
  if (cleanType === 'schedule_deviation' || cleanType === 'deviation' || cleanType === 'عدم الالتزام بالجدول') {
    return <span className="badge" style={{ background: '#f59e0b', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>⚠️ عدم الالتزام بالجدول</span>;
  }
  if (cleanType === 'eval_edit_request' || cleanType === 'complaint' || cleanType === 'شكوى') {
    return <span className="badge badge-warning">📋 شكوى / ملاحظة</span>;
  }
  if (cleanType === 'resignation' || cleanType === 'resignation_request' || cleanType === 'استقالة') {
    return <span className="badge badge-danger">🚪 طلب استقالة</span>;
  }
  if (cleanType === 'withdraw' || cleanType === 'resignation_withdraw' || cleanType === 'تراجع') {
    return <span className="badge badge-primary">↩️ تراجع عن استقالة</span>;
  }
  if (cleanType === 'punch_correction') {
    if (reqObj?.isMultiDay || (Array.isArray(reqObj?.dates) && reqObj.dates.length > 1) || (Array.isArray(reqObj?.batchDays) && reqObj.batchDays.length > 1)) {
      const daysCount = reqObj.daysCount || reqObj.dates?.length || reqObj.batchDays?.length || 0;
      return <span className="badge" style={{ background: '#0d9488', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🗓️ تعديل بصمات لعدة أيام ({daysCount} أيام)</span>;
    }
    if (cleanAction === 'shift_start' || cleanAction === 'دخول' || cleanAction === 'حضور') {
      return <span className="badge" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🟢 تعديل بصمة دخول</span>;
    }
    if (cleanAction === 'shift_end' || cleanAction === 'خروج' || cleanAction === 'انصراف') {
      return <span className="badge" style={{ background: '#dc2626', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🔴 تعديل بصمة انصراف</span>;
    }
    return <span className="badge" style={{ background: '#0d9488', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🖐️ طلب تعديل بصمة</span>;
  }
  if (cleanType === 'attendance_punch' || cleanType === 'تأكيد بصمة الوجه' || cleanType === 'تأكيد بصمة اليد' || cleanType === 'biometric_verification') {
    if (cleanAction === 'shift_start' || cleanAction === 'دخول' || cleanAction === 'حضور') {
      return <span className="badge" style={{ background: '#059669', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🟢 بصمة دخول (بالصورة)</span>;
    }
    if (cleanAction === 'shift_end' || cleanAction === 'خروج' || cleanAction === 'انصراف') {
      return <span className="badge" style={{ background: '#dc2626', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🔴 بصمة خروج (بالصورة)</span>;
    }
    if (cleanAction === 'break_start' || cleanAction === 'بدء بريك' || cleanAction === 'بريك') {
      return <span className="badge" style={{ background: '#d97706', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>☕ بدء بريك (بالصورة)</span>;
    }
    if (cleanAction === 'break_end' || cleanAction === 'انتهاء بريك') {
      return <span className="badge" style={{ background: '#2563eb', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>⏱️ انتهاء بريك (بالصورة)</span>;
    }
    return <span className="badge badge-primary" style={{ background: '#0284c7', color: '#fff', fontWeight: 700 }}>📸 اعتماد حضور بالصورة</span>;
  }
  if (cleanType === 'biometric_registration') {
    return <span className="badge badge-success" style={{ background: '#0d9488', color: '#fff', border: '1px solid #0f766e' }}>📸 تسجيل بصمة جديدة</span>;
  }
  if (cleanType === 'biometric_reset') {
    return <span className="badge badge-warning" style={{ background: '#d97706', color: '#fff', border: '1px solid #b45309' }}>🔄 طلب إعادة تسجيل بصمة</span>;
  }
  if (cleanType === 'adjustment') {
    return <span className="badge badge-info">⚖️ تعديل إداري / مالي</span>;
  }
  if (cleanType === 'profile_update' || cleanType === 'profile_edit' || cleanType === 'profile_update_request' || cleanType.includes('profile')) {
    return <span className="badge badge-primary" style={{ background: '#0d9488', color: '#fff', border: '1px solid #0f766e', fontWeight: 700 }}>👤 طلب تحديث بيانات شخصية</span>;
  }
  if (cleanType === 'recruitment_need' || cleanType === 'staff_recruitment_request' || cleanType === 'طلب احتياج توظيف') {
    return <span className="badge" style={{ background: '#4f46e5', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>👥 طلب احتياج توظيف</span>;
  }
  if (cleanType === 'emergency_cover' || cleanType === 'طلب تغطية طوارئ') {
    return <span className="badge" style={{ background: '#e11d48', color: '#fff', fontWeight: 700, padding: '4px 8px', borderRadius: '6px' }}>🚨 طلب تغطية طوارئ</span>;
  }
  if (cleanType === 'device_punch_mapping' || cleanType === 'تعديل بصمه جهاز البصمه' || cleanType === 'تعديل بصمة جهاز البصمة' || cleanType === 'device_punch_edit') {
    return <span className="badge" style={{ background: '#6366f1', color: '#fff', fontWeight: 800, padding: '4px 10px', borderRadius: '6px', border: '1px solid #4f46e5' }}>📟 تعديل بصمة جهاز البصمة</span>;
  }


  // إذا كان النص يحتوي على حروف إنجليزية ولم يطابق ما سبق
  if (/[a-zA-Z]/.test(type)) {
    return <span className="badge badge-primary">📋 طلب إداري</span>;
  }

  return <span className="badge badge-primary">{type || 'طلب إداري'}</span>;
}

function RequestsModule({
  state,
  setState,
  saveState,
  showToast,
  startShift,
  pauseShift,
  resumeShift,
  stopShift,
  filterFn = null,
  monthPicker = null,
  filterMode = 'month',
  customFrom = '',
  customTo = '',
  currentBranch = null,
  authRole = 'admin',
  currentRole = 'admin',
  executeWithOwnerGuard,
  currentEmpUser = null,
  userProfile = null
}) {
  const effectiveRole = currentRole || authRole || 'admin';
  const resolvedCurrentUser = useMemo(() => {
    let activeUser = currentEmpUser || userProfile;
    if (!activeUser) {
      try {
        const uStr = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
        if (uStr) activeUser = JSON.parse(uStr);
      } catch { }
    }
    if (!activeUser && state?.currentUser) {
      activeUser = state.currentUser;
    }

    if (activeUser) {
      const empId = activeUser.id || activeUser.employeeId || activeUser.code;
      const matchedEmp = (state?.employees || []).find(
        (e) => (empId && (String(e.id) === String(empId) || String(e.code) === String(empId))) ||
          (activeUser.name && e.name?.trim() === activeUser.name?.trim())
      );
      if (matchedEmp) {
        const orgSettings = state?.orgSettings || {};
        const empUnified = orgSettings?.employeeUnifiedAccess || {};
        const uAccess = matchedEmp.unifiedAccess || empUnified[String(matchedEmp.id)] || empUnified[String(matchedEmp.code)];
        const hasTopMgmt = uAccess?.permissions?.topManagement?.enabled === true ||
          uAccess?.topManagement?.enabled === true ||
          matchedEmp.role === 'admin' || matchedEmp.role === 'owner';
        return {
          id: matchedEmp.id,
          code: matchedEmp.code,
          name: matchedEmp.name,
          role: hasTopMgmt
            ? `${matchedEmp.jobTitle || 'مدير إداري'} (صلاحية إدارة عليا)`
            : (matchedEmp.jobTitle || activeUser.role || 'موظف'),
          isTopManagement: hasTopMgmt,
          isBranchManager: matchedEmp.isBranchManager || String(matchedEmp.jobTitle || '').includes('مدير فرع')
        };
      }

      if (activeUser.name && !['admin', 'owner', 'مدير الفرع', 'الإدارة', 'الادارة'].includes(activeUser.name.trim())) {
        return {
          id: activeUser.id || 'emp_user',
          name: activeUser.name,
          role: activeUser.role || activeUser.jobTitle || 'مسؤول معتمد'
        };
      }
    }

    if (authRole === 'admin' || authRole === 'owner' || effectiveRole === 'admin' || effectiveRole === 'owner') {
      return { id: 'admin', name: 'د/ سيف مقرب (المدير العام والمالك)', role: 'المالك والمشرف العام' };
    }

    const bMgr = resolveBranchManager(currentBranch?.id || currentBranch, state);
    return {
      id: bMgr.id || 'branch_manager',
      name: bMgr.name || 'مدير الفرع',
      role: bMgr.role || 'مدير الفرع'
    };
  }, [currentEmpUser, userProfile, state?.currentUser, state?.employees, state?.orgSettings, authRole, effectiveRole, currentBranch]);

  const { showConfirm } = useUI();
  const [inboxTab, setInboxTab] = useState('pending'); // 'all' | 'pending' | 'approved' | 'rejected' | 'outbox'
  const [filterType, setFilterType] = useState(() => {
    try {
      const saved = window.__lastRequestsFilterType || 'all';
      return (saved === 'device_punch_mapping' || saved === 'تعديل بصمه جهاز البصمه') ? 'all' : saved;
    } catch {
      return 'all';
    }
  });
  const [filterStatus, setFilterStatus] = useState('pending'); // افتراضي قيد الاعتماد بناءً على طلب الإدارة
  const [filterEmp, setFilterEmp] = useState('all');
  const [filterBranch, setFilterBranch] = useState('all');
  const [filterDate, setFilterDate] = useState('');
  const activeCycleMonth = useMemo(() => getActivePayrollMonth(state?.orgSettings), [state?.orgSettings]);
  const [filterCycleMonth, setFilterCycleMonth] = useState('all'); // 'all' | 'YYYY-MM'
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 50;

  const selectedCycleRange = useMemo(() => {
    if (!filterCycleMonth || filterCycleMonth === 'all') return null;
    return getCycleDateRange(filterCycleMonth, state?.orgSettings);
  }, [filterCycleMonth, state?.orgSettings]);

  const cycleOptions = useMemo(() => {
    const opts = [];
    const baseMonth = activeCycleMonth || new Date().toISOString().slice(0, 7);
    const [baseY, baseM] = baseMonth.split('-').map(Number);
    if (!isNaN(baseY) && !isNaN(baseM)) {
      for (let offset = 1; offset >= -11; offset--) {
        const d = new Date(baseY, baseM - 1 + offset, 1);
        const mStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const range = getCycleDateRange(mStr, state?.orgSettings);
        const arName = AR_MONTHS_NAMES[d.getMonth()] || mStr;
        opts.push({
          value: mStr,
          label: `${mStr === activeCycleMonth ? '⭐ ' : ''}دورة ${arName} ${d.getFullYear()}`,
          rangeText: `${range.startDate.slice(5)} ➔ ${range.endDate.slice(5)}`,
          range
        });
      }
    }
    return opts;
  }, [activeCycleMonth, state?.orgSettings]);

  useEffect(() => {
    setCurrentPage(1);
  }, [inboxTab, filterType, filterStatus, filterEmp, filterBranch, filterDate, filterCycleMonth, searchQuery]);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [previewModalReq, setPreviewModalReq] = useState(null);

  // Modern In-App Lightbox & Photo Comparison State (Zero window.open)
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [photoZoom, setPhotoZoom] = useState(1);
  const [photoRotation, setPhotoRotation] = useState(0);
  const [showSideBySide, setShowSideBySide] = useState(false);

  // Loan Modification State for Higher Management before approval
  const [loanCustomAmount, setLoanCustomAmount] = useState('');
  const [loanCustomType, setLoanCustomType] = useState('monthly'); // 'monthly' | 'installment'
  const [loanCustomMonths, setLoanCustomMonths] = useState('1');
  const [loanCustomMonthlyDed, setLoanCustomMonthlyDed] = useState('');
  const [loanCustomDueMonth, setLoanCustomDueMonth] = useState('');
  const [loanCustomNotes, setLoanCustomNotes] = useState('');
  const [isEditingLoan, setIsEditingLoan] = useState(false);

  // Forgotten Break Modification State (تأكيد أو تعديل ساعات الاستراحة المنسية)
  const [customBreakHours, setCustomBreakHours] = useState('1.0');
  const [customBreakNotes, setCustomBreakNotes] = useState('');
  const [isEditingBreak, setIsEditingBreak] = useState(false);

  // Device Punch Mapping (تعديل بصمة جهاز البصمة - الكشف الذكي)
  const [mappingSelectedEmpId, setMappingSelectedEmpId] = useState('');
  const [mappingActionType, setMappingActionType] = useState('auto');

  const isBranch = authRole === 'branch' || effectiveRole === 'branch';

  // Permission Compensation/Duration & Leave Type/Duration interactive edits inside Preview Modal (Admin / Owner only)
  const [previewPermCompChoice, setPreviewPermCompChoice] = useState('paid');
  const [previewPermHoursChoice, setPreviewPermHoursChoice] = useState(2);
  const [previewPermSyncTimeRange, setPreviewPermSyncTimeRange] = useState(true);
  const [previewLeaveTypeChoice, setPreviewLeaveTypeChoice] = useState('annual');
  const [previewLeaveStartChoice, setPreviewLeaveStartChoice] = useState('');
  const [previewLeaveEndChoice, setPreviewLeaveEndChoice] = useState('');
  const [previewLeaveDaysChoice, setPreviewLeaveDaysChoice] = useState(1);
  const [previewAdjKindChoice, setPreviewAdjKindChoice] = useState('bonus');
  const [previewAdjUnitTypeChoice, setPreviewAdjUnitTypeChoice] = useState('fixed');
  const [previewAdjUnitValueChoice, setPreviewAdjUnitValueChoice] = useState('');
  const [previewAdjBranchChoice, setPreviewAdjBranchChoice] = useState('');
  const [previewAdjDateChoice, setPreviewAdjDateChoice] = useState('');
  const [previewAdjReasonChoice, setPreviewAdjReasonChoice] = useState('');
  const [previewAdjAdminNoteChoice, setPreviewAdjAdminNoteChoice] = useState('');
  const [isSavingPreviewAttr, setIsSavingPreviewAttr] = useState(false);

  // Mobile Permission Unlock Request interactive duration state (Admin / Owner only)
  const [previewUnlockMode, setPreviewUnlockMode] = useState('hours'); // 'minutes' | 'hours' | 'days' | 'date_range' | 'permanent'
  const [previewUnlockValue, setPreviewUnlockValue] = useState('24');
  const [previewUnlockStart, setPreviewUnlockStart] = useState('');
  const [previewUnlockEnd, setPreviewUnlockEnd] = useState('');
  const [previewUnlockNote, setPreviewUnlockNote] = useState('');

  const isHigherMgmtOrOwner = !isBranch && (
    effectiveRole === 'admin' ||
    effectiveRole === 'owner' ||
    effectiveRole === 'super_admin' ||
    resolvedCurrentUser?.isTopManagement === true
  );

  const [showHiddenAdminRequests, setShowHiddenAdminRequests] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pendingDecisionMap, setPendingDecisionMap] = useState({}); // { [reqId]: 'approving' | 'rejecting' }

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      // 1. مزامنة تزايدية خفيفة فورية عبر Delta Sync + Outbox
      const syncRes = await executeFullSync(currentBranch?.id);
      if (syncRes?.pull?.count > 0 || syncRes?.push?.count > 0) {
        showToast?.(`✅ تمت المزامنة التزايدية: ${syncRes.push.count || 0} مرسل، ${syncRes.pull.count || 0} تحديث وارد`);
      } else {
        const res = await syncNow();
        if (res.success && res.mergedState) {
          if (setState) setState(normalizeState(res.mergedState));
          showToast?.('✅ تم تحديث وجلب أحدث الطلبات بنجاح');
        } else {
          showToast?.('ℹ️ السجل محدث بالفعل مع أحدث بيانات السحابة');
        }
      }
    } catch (err) {
      showToast?.('تعذر جلب التحديثات: ' + (err.message || 'خطأ في الشبكة'));
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleOpenPreview = (req) => {
    setPreviewModalReq(req);
    if (req && (req.type === 'loan' || req.type === 'advance' || req.type === 'meds' || req.type === 'credit_medicine')) {
      const amt = req.amount || req.totalAmount || '';
      const isInst = req.loanType === 'installments' || req.loanType === 'installment' || req.isInstallment || (parseInt(req.installmentsCount || req.monthsCount, 10) > 1);
      const months = String(req.installmentsCount || req.monthsCount || (isInst ? '2' : '1'));
      const monthly = req.monthlyDeduction || req.installmentAmount || (isInst && amt && months ? Math.ceil(parseFloat(amt) / parseInt(months, 10)) : amt);
      const reqDateStr = String(req.date || req.createdAt || new Date().toISOString()).slice(0, 10);
      const defaultDueMonth = req.dueMonth || req.firstInstallmentMonth || req.startMonth || getPayrollMonthForDate(reqDateStr, state.orgSettings || {});
      setLoanCustomAmount(String(amt));
      setLoanCustomType(isInst ? 'installment' : 'monthly');
      setLoanCustomMonths(months);
      setLoanCustomMonthlyDed(String(monthly));
      setLoanCustomDueMonth(defaultDueMonth || '');
      setLoanCustomNotes(req.adminNotes || '');
      setIsEditingLoan(false);
    }
    if (req && (req.type === 'forgotten_break' || req.requestType === 'forgotten_break')) {
      const initialBreak = req.adjustedBreakHours !== undefined
        ? req.adjustedBreakHours
        : (req.currentBreakHours !== undefined ? req.currentBreakHours : (req.breakHours !== undefined ? req.breakHours : 1.0));
      setCustomBreakHours(String(initialBreak));
      setCustomBreakNotes(req.adminNotes || req.notes || '');
      setIsEditingBreak(false);
    }
    if (req && (req.type === 'device_punch_mapping' || req.type === 'تعديل بصمه جهاز البصمه' || req.type === 'تعديل بصمة جهاز البصمة')) {
      setMappingSelectedEmpId(req.suggestedEmployeeId || req.employeeId || '');
      setMappingActionType(req.targetAction || req.actionType || 'auto');
    }
    if (req) {
      const isUnp = req.compensationType === 'unpaid' || req.isUnpaid === true || req.isUnpaidPermission === true;
      setPreviewPermCompChoice(isUnp ? 'unpaid' : 'paid');
      let initPermHrs = parseFloat(req.hours);
      if (isNaN(initPermHrs) || initPermHrs <= 0) {
        if (req.durationMinutes) {
          initPermHrs = Math.round((parseFloat(req.durationMinutes) / 60) * 100) / 100;
        } else if (req.startTime && req.endTime) {
          const [h1, m1] = String(req.startTime).split(':').map(Number);
          const [h2, m2] = String(req.endTime).split(':').map(Number);
          let dMins = (!isNaN(h1) && !isNaN(h2)) ? ((h2 * 60 + (m2 || 0)) - (h1 * 60 + (m1 || 0))) : 120;
          if (dMins <= 0) dMins += 24 * 60;
          initPermHrs = Math.round((dMins / 60) * 100) / 100;
        } else {
          initPermHrs = 2;
        }
      }
      setPreviewPermHoursChoice(initPermHrs);
      setPreviewPermSyncTimeRange(true);

      setPreviewLeaveTypeChoice(normalizeLeaveTypeKey(req));
      const todayIsoDate = new Date().toISOString().slice(0, 10);
      setPreviewUnlockMode(req.requestedDurationMode || req.durationMode || 'hours');
      setPreviewUnlockValue(String(req.requestedDurationValue || req.durationValue || (req.requestedDurationMode === 'minutes' ? '30' : (req.requestedDurationMode === 'days' ? '1' : '24'))));
      setPreviewUnlockStart(String(req.startsAt || todayIsoDate).slice(0, 10));
      setPreviewUnlockEnd(String(req.expiresAt || todayIsoDate).slice(0, 10));
      setPreviewUnlockNote(req.adminNotes || '');
      const lStart = String(req.startDate || req.date || '').slice(0, 10);
      const lEnd = String(req.endDate || lStart).slice(0, 10);
      setPreviewLeaveStartChoice(lStart);
      setPreviewLeaveEndChoice(lEnd);
      setPreviewLeaveDaysChoice(calculateInclusiveLeaveDays(lStart, lEnd));

      if (isPlainAdjustmentRequest(req)) {
        const uType = normalizeAdjustmentUnitType(req);
        const uVal = resolveAdjustmentUnitValue(req, uType);
        setPreviewAdjKindChoice(normalizeAdjustmentKind(req));
        setPreviewAdjUnitTypeChoice(uType);
        setPreviewAdjUnitValueChoice(uVal > 0 ? String(uVal) : '');
        setPreviewAdjBranchChoice(req.targetBranchId || req.branchId || '');
        setPreviewAdjDateChoice(String(req.date || req.startDate || req.createdAt || '').slice(0, 10));
        setPreviewAdjReasonChoice(String(req.reason || req.details || '').trim());
        setPreviewAdjAdminNoteChoice(String(req.adminNotes || '').trim());
      }
    }
  };

  const handleSavePreviewPermissionComp = async (targetCompMode) => {
    if (!previewModalReq || !isHigherMgmtOrOwner || isSavingPreviewAttr) return;
    const reqDate = String(previewModalReq.date || previewModalReq.startDate || '').slice(0, 10);
    const reqCycleMonth = reqDate ? getPayrollMonthForDate(reqDate, state?.orgSettings) : activeCycleMonth;
    const isFrozen = isPayrollMonthFrozen(reqCycleMonth, state?.orgSettings);
    if (isFrozen && effectiveRole !== 'owner') {
      showToast?.('🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب التعديل صلاحية المالك.');
      return;
    }

    const executeUpdate = async () => {
      setIsSavingPreviewAttr(true);
      try {
        const actorName = resolvedCurrentUser?.name || 'الإدارة العليا';
        const nextState = changePermissionCompensationAndRecalculate({
          perm: previewModalReq,
          state,
          compensationType: targetCompMode,
          actorName,
          actorRole: effectiveRole
        });
        const updatedReq =
          (nextState.requests || []).find((r) => r && String(r.id) === String(previewModalReq.id)) ||
          (nextState.permissionRequests || []).find((r) => r && String(r.id) === String(previewModalReq.id)) ||
          {
            ...previewModalReq,
            compensationType: targetCompMode,
            isPaid: targetCompMode === 'paid',
            isUnpaid: targetCompMode === 'unpaid'
          };

        const changedShifts = (nextState.shifts || []).filter((s, idx) => s && s !== (state.shifts || [])[idx] && !(state.shifts || []).includes(s));
        const changedLateIncidents = (nextState.lateIncidents || []).filter((inc, idx) => inc && inc !== (state.lateIncidents || [])[idx] && !(state.lateIncidents || []).includes(inc));

        const dispatchRes = await dispatchAtomicRequestDecision({
          currentState: state,
          nextState,
          setState,
          payload: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            role: effectiveRole,
            actorRole: effectiveRole,
            actorName,
            compensationType: targetCompMode,
            isPaid: targetCompMode === 'paid',
            isUnpaid: targetCompMode === 'unpaid',
            overrides: {
              compensationType: targetCompMode,
              isPaid: targetCompMode === 'paid',
              isUnpaid: targetCompMode === 'unpaid'
            },
            request: updatedReq,
            ...(changedShifts.length ? { shifts: changedShifts } : {}),
            ...(changedLateIncidents.length ? { lateIncidents: changedLateIncidents } : {})
          },
          offlineOutboxMeta: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            newStatus: updatedReq.status,
            reviewer: { role: effectiveRole, name: actorName },
            branchId: updatedReq.branchId,
            additionalData: {
              compensationType: targetCompMode,
              isPaid: targetCompMode === 'paid',
              isUnpaid: targetCompMode === 'unpaid'
            }
          },
          showToast,
          onServerSuccess: (srvRes) => {
            setPreviewModalReq(srvRes?.request || updatedReq);
            setPreviewPermCompChoice(targetCompMode);
            showToast?.(`✅ تم تحويل الإذن إلى (${targetCompMode === 'unpaid' ? 'غير مدفوع الأجر - إعفاء فقط' : 'مدفوع الأجر'}) وتحديث البصمة والرواتب بنجاح`);
          },
          onQueuedOffline: () => {
            setPreviewModalReq(updatedReq);
            setPreviewPermCompChoice(targetCompMode);
            showToast?.('📴 تم حفظ تعديل الإذن محلياً وجدولته للمزامنة فور عودة الاتصال');
          }
        });
        void dispatchRes;
      } finally {
        setIsSavingPreviewAttr(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApprovePermissions || locks.lockApproveRequests) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
        actionTitle: 'تعديل احتساب ساعات الإذن',
        actionDetails: `${previewModalReq.employeeName || ''} · ${targetCompMode === 'unpaid' ? 'غير مدفوع' : 'مدفوع الأجر'}`,
        onExecute: executeUpdate
      });
      return;
    }

    await executeUpdate();
  };

  const handleSavePreviewPermissionDuration = async ({ hours, syncTimeRange = true, compensationType = null } = {}) => {
    if (!previewModalReq || !isHigherMgmtOrOwner || isSavingPreviewAttr) return;
    const isAppr = previewModalReq.status === 'approved' || previewModalReq.adminApproved === true || previewModalReq.isApproved === true;
    const reqDate = String(previewModalReq.date || previewModalReq.startDate || '').slice(0, 10);
    const reqCycleMonth = reqDate ? getPayrollMonthForDate(reqDate, state?.orgSettings) : activeCycleMonth;
    const isFrozen = isPayrollMonthFrozen(reqCycleMonth, state?.orgSettings);
    if (isAppr && isFrozen && effectiveRole !== 'owner') {
      showToast?.('🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب تعديل ساعات إذن معتمد صلاحية المالك.');
      return;
    }

    const executeUpdate = async () => {
      setIsSavingPreviewAttr(true);
      try {
        const actorName = resolvedCurrentUser?.name || 'الإدارة العليا';
        const nextState = changePermissionDurationAndRecalculate({
          perm: previewModalReq,
          state,
          newHours: hours,
          syncTimeRange,
          compensationType: compensationType || previewPermCompChoice,
          actorName,
          actorRole: effectiveRole
        });
        const updatedReq =
          (nextState.requests || []).find((r) => r && String(r.id) === String(previewModalReq.id)) ||
          (nextState.permissionRequests || []).find((r) => r && String(r.id) === String(previewModalReq.id)) ||
          { ...previewModalReq, hours };

        const changedShifts = (nextState.shifts || []).filter((s, idx) => s && s !== (state.shifts || [])[idx] && !(state.shifts || []).includes(s));
        const changedLateIncidents = (nextState.lateIncidents || []).filter((inc, idx) => inc && inc !== (state.lateIncidents || [])[idx] && !(state.lateIncidents || []).includes(inc));

        await dispatchAtomicRequestDecision({
          currentState: state,
          nextState,
          setState,
          payload: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            role: effectiveRole,
            actorRole: effectiveRole,
            actorName,
            hours: updatedReq.hours,
            durationMinutes: updatedReq.durationMinutes,
            durationText: updatedReq.durationText,
            startTime: updatedReq.startTime,
            endTime: updatedReq.endTime,
            compensationType: updatedReq.compensationType,
            isPaid: updatedReq.isPaid,
            isUnpaid: updatedReq.isUnpaid,
            overrides: {
              hours: updatedReq.hours,
              durationMinutes: updatedReq.durationMinutes,
              durationText: updatedReq.durationText,
              startTime: updatedReq.startTime,
              endTime: updatedReq.endTime,
              compensationType: updatedReq.compensationType,
              isPaid: updatedReq.isPaid,
              isUnpaid: updatedReq.isUnpaid
            },
            request: updatedReq,
            ...(changedShifts.length ? { shifts: changedShifts } : {}),
            ...(changedLateIncidents.length ? { lateIncidents: changedLateIncidents } : {})
          },
          offlineOutboxMeta: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            newStatus: updatedReq.status,
            reviewer: { role: effectiveRole, name: actorName },
            branchId: updatedReq.branchId,
            additionalData: {
              hours: updatedReq.hours,
              durationMinutes: updatedReq.durationMinutes,
              startTime: updatedReq.startTime,
              endTime: updatedReq.endTime,
              compensationType: updatedReq.compensationType,
              isPaid: updatedReq.isPaid,
              isUnpaid: updatedReq.isUnpaid
            }
          },
          showToast,
          onServerSuccess: (srvRes) => {
            const finalReq = srvRes?.request || updatedReq;
            setPreviewModalReq(finalReq);
            if (finalReq.hours) setPreviewPermHoursChoice(finalReq.hours);
            if (finalReq.compensationType) setPreviewPermCompChoice(finalReq.compensationType);
            showToast?.(`✅ تم تعديل ساعات الإذن إلى (${finalReq.hours} س) وتحديث البصمات والرواتب بنجاح`);
          },
          onQueuedOffline: () => {
            setPreviewModalReq(updatedReq);
            if (updatedReq.hours) setPreviewPermHoursChoice(updatedReq.hours);
            if (updatedReq.compensationType) setPreviewPermCompChoice(updatedReq.compensationType);
            showToast?.('📴 تم حفظ تعديل مدة الإذن محلياً وجدولته للمزامنة');
          }
        });
      } finally {
        setIsSavingPreviewAttr(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApprovePermissions || locks.lockApproveRequests) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
        actionTitle: 'تعديل مدة ساعات الإذن',
        actionDetails: `${previewModalReq.employeeName || ''} · ${hours} ساعة`,
        onExecute: executeUpdate
      });
      return;
    }

    await executeUpdate();
  };

  const handleSavePreviewLeaveAttributes = async ({ leaveType, startDate, endDate, daysCount } = {}) => {
    if (!previewModalReq || !isHigherMgmtOrOwner || isSavingPreviewAttr) return;
    const isAppr = previewModalReq.status === 'approved' || previewModalReq.adminApproved === true;
    const reqStart = String(startDate || previewModalReq.startDate || previewModalReq.date || '').slice(0, 10);
    const reqCycleMonth = reqStart ? getPayrollMonthForDate(reqStart, state?.orgSettings) : activeCycleMonth;
    const isFrozen = isPayrollMonthFrozen(reqCycleMonth, state?.orgSettings);
    if (isAppr && isFrozen && effectiveRole !== 'owner') {
      showToast?.('🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب تعديل إجازة معتمدة صلاحية المالك.');
      return;
    }

    const executeUpdate = async () => {
      setIsSavingPreviewAttr(true);
      try {
        const actorName = resolvedCurrentUser?.name || 'الإدارة العليا';
        const { updatedState, updatedRequest, touchedSlices, typeInfo } = mutateLeaveRequestAttributes({
          state,
          targetLeave: previewModalReq,
          newLeaveType: leaveType || previewLeaveTypeChoice,
          newStartDate: startDate || previewLeaveStartChoice || null,
          newEndDate: endDate || previewLeaveEndChoice || null,
          newDaysCount: daysCount || previewLeaveDaysChoice || null,
          actorName,
          actorRole: effectiveRole
        });
        const normalizedNext = normalizeState(updatedState);

        const changedEmps = Array.isArray(touchedSlices.employees)
          ? touchedSlices.employees.filter((e) => e && !(state.employees || []).includes(e))
          : [];
        const changedLeaveHistory = Array.isArray(touchedSlices.leaveHistory)
          ? touchedSlices.leaveHistory.filter((lh) => lh && !(state.leaveHistory || []).includes(lh))
          : [];

        await dispatchAtomicRequestDecision({
          currentState: state,
          nextState: normalizedNext,
          setState,
          payload: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            role: effectiveRole,
            actorRole: effectiveRole,
            actorName,
            leaveType: updatedRequest.leaveType,
            type: updatedRequest.type,
            typeLabel: updatedRequest.typeLabel,
            isUnpaid: updatedRequest.isUnpaid,
            startDate: updatedRequest.startDate,
            endDate: updatedRequest.endDate,
            daysCount: updatedRequest.daysCount,
            days: updatedRequest.days,
            overrides: {
              leaveType: updatedRequest.leaveType,
              startDate: updatedRequest.startDate,
              endDate: updatedRequest.endDate,
              daysCount: updatedRequest.daysCount,
              reason: updatedRequest.reason
            },
            request: updatedRequest,
            ...(changedEmps.length ? { employees: changedEmps } : {}),
            ...(changedLeaveHistory.length ? { leaveHistory: changedLeaveHistory } : {})
          },
          offlineOutboxMeta: {
            requestId: previewModalReq.id,
            decision: 'update_attributes',
            newStatus: updatedRequest.status,
            reviewer: { role: effectiveRole, name: actorName },
            branchId: updatedRequest.branchId,
            additionalData: {
              leaveType: updatedRequest.leaveType,
              startDate: updatedRequest.startDate,
              endDate: updatedRequest.endDate,
              daysCount: updatedRequest.daysCount,
              reason: updatedRequest.reason
            }
          },
          showToast,
          onServerSuccess: (srvRes) => {
            const finalReq = srvRes?.request || updatedRequest;
            setPreviewModalReq(finalReq);
            setPreviewLeaveTypeChoice(typeInfo.key);
            setPreviewLeaveStartChoice(String(finalReq.startDate || '').slice(0, 10));
            setPreviewLeaveEndChoice(String(finalReq.endDate || '').slice(0, 10));
            setPreviewLeaveDaysChoice(finalReq.daysCount || finalReq.days || 1);
            showToast?.(`✅ تم حفظ تعديلات الإجازة (${typeInfo.label} · ${finalReq.daysCount || updatedRequest.daysCount} يوم) وتحديث الأرصدة والرواتب بنجاح`);
          },
          onQueuedOffline: () => {
            setPreviewModalReq(updatedRequest);
            setPreviewLeaveTypeChoice(typeInfo.key);
            setPreviewLeaveStartChoice(String(updatedRequest.startDate || '').slice(0, 10));
            setPreviewLeaveEndChoice(String(updatedRequest.endDate || '').slice(0, 10));
            setPreviewLeaveDaysChoice(updatedRequest.daysCount || updatedRequest.days || 1);
            showToast?.('📴 تم حفظ تعديلات الإجازة محلياً وجدولتها للمزامنة');
          }
        });
      } finally {
        setIsSavingPreviewAttr(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApproveRequests) {
      executeWithOwnerGuard?.({
        lockKey: 'lockApproveRequests',
        actionTitle: 'تعديل بيانات الإجازة',
        actionDetails: `${previewModalReq.employeeName || ''} · ${resolveLeaveTypeInfo(leaveType || previewLeaveTypeChoice).label} (${daysCount || previewLeaveDaysChoice} يوم)`,
        onExecute: executeUpdate
      });
      return;
    }

    await executeUpdate();
  };

  const handleSavePreviewLeaveType = (targetLeaveType) =>
    handleSavePreviewLeaveAttributes({ leaveType: targetLeaveType });

  const handleSavePreviewAdjustmentAttributes = async (mode = 'update_attributes') => {
    if (!previewModalReq || !isHigherMgmtOrOwner || isSavingPreviewAttr) return;
    const qty = parseFloat(previewAdjUnitValueChoice);
    if (!Number.isFinite(qty) || qty <= 0) {
      showToast?.('⚠️ يرجى إدخال قيمة أو مدة صحيحة أكبر من صفر');
      return;
    }

    const reqDate = String(previewAdjDateChoice || previewModalReq.date || '').slice(0, 10);
    const reqCycleMonth = reqDate ? getPayrollMonthForDate(reqDate, state?.orgSettings) : activeCycleMonth;
    const isFrozen = isPayrollMonthFrozen(reqCycleMonth, state?.orgSettings);
    if (isFrozen && effectiveRole !== 'owner') {
      showToast?.('🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب التعديل صلاحية المالك.');
      return;
    }

    const executeAdjUpdate = async () => {
      setIsSavingPreviewAttr(true);
      try {
        const actorName = resolvedCurrentUser?.name || 'الإدارة العليا';
        const res = mutateAdjustmentRequestAndSyncState({
          req: previewModalReq,
          state,
          updates: {
            type: previewAdjKindChoice,
            unitType: previewAdjUnitTypeChoice,
            unitValue: qty,
            targetBranchId: previewAdjBranchChoice || null,
            date: reqDate,
            reason: previewAdjReasonChoice,
            adminNotes: previewAdjAdminNoteChoice
          },
          actorName,
          actorRole: effectiveRole,
          mode
        });

        const { nextState, updatedRequest, breakdown, removedAdjustmentIds } = res;
        const isApprovingNow = mode === 'approve_modified';
        const adjOverrides = {
          type: previewAdjKindChoice,
          unitType: previewAdjUnitTypeChoice,
          unitValue: qty,
          targetBranchId: previewAdjBranchChoice || null,
          date: reqDate,
          reason: previewAdjReasonChoice,
          adminNotes: previewAdjAdminNoteChoice,
          mode
        };

        const handleDone = (srvRes, finalState, isOffline = false) => {
          const finalReq = srvRes?.request || updatedRequest;
          if (isApprovingNow) {
            setPreviewModalReq(null);
            if (!isOffline) {
              const emp = ((finalState || nextState).employees || []).find((e) => e && String(e.id) === String(finalReq.employeeId));
              if (emp) {
                sendEmployeeRequestDecisionWhatsApp({
                  state: finalState || nextState,
                  request: finalReq,
                  status: 'approved',
                  decisionNotes: previewAdjAdminNoteChoice || '',
                  targetEmp: emp
                }).catch(() => { });
              }
              showToast?.(`✅ تم اعتماد ${previewAdjKindChoice === 'bonus' ? 'المكافأة' : 'الخصم'} (${finalReq.amount || breakdown.amount} ج.م) وتطبيقه على الراتب بنجاح`);
            }
          } else {
            setPreviewModalReq(finalReq);
            if (!isOffline) {
              showToast?.(`✅ تم حفظ تعديل ${previewAdjKindChoice === 'bonus' ? 'المكافأة' : 'الخصم'} (${finalReq.amount || breakdown.amount} ج.م) بنجاح`);
            }
          }
        };

        await dispatchAtomicRequestDecision({
          currentState: state,
          nextState,
          setState,
          payload: {
            requestId: previewModalReq.id,
            decision: isApprovingNow ? 'approve' : 'update_attributes',
            status: updatedRequest.status,
            adminApproved: updatedRequest.adminApproved,
            branchApproved: updatedRequest.branchApproved,
            role: effectiveRole,
            actorRole: effectiveRole,
            actorName,
            reason: previewAdjAdminNoteChoice || undefined,
            overrides: adjOverrides,
            request: updatedRequest,
            ...(removedAdjustmentIds?.length ? { removedAdjustmentIds } : {})
          },
          offlineOutboxMeta: {
            requestId: previewModalReq.id,
            decision: isApprovingNow ? 'approve' : 'update_attributes',
            newStatus: updatedRequest.status,
            reason: previewAdjAdminNoteChoice || '',
            reviewer: { role: effectiveRole, name: actorName },
            branchId: updatedRequest.branchId || previewModalReq.branchId,
            additionalData: {
              ...adjOverrides,
              overrides: adjOverrides,
              amount: breakdown.amount,
              status: updatedRequest.status
            }
          },
          showToast,
          onServerSuccess: handleDone,
          onQueuedOffline: (fallbackState) => handleDone(null, fallbackState, true)
        });
      } finally {
        setIsSavingPreviewAttr(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (executeWithOwnerGuard && locks.lockDirectBonusDeduction && effectiveRole !== 'owner') {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: mode === 'approve_modified' ? 'اعتماد وتعديل مكافأة/خصم' : 'تعديل خصائص طلب مكافأة/خصم',
        actionDetails: `${previewModalReq.employeeName || ''} · ${previewAdjUnitValueChoice} (${previewAdjUnitTypeChoice})`,
        onExecute: executeAdjUpdate
      });
      return;
    }

    await executeAdjUpdate();
  };

  const unifiedBundle = useMemo(() => {
    return collectUnifiedRequests(state, {
      authRole: isBranch ? 'branch' : 'admin',
      currentBranch,
      includeAdminHidden: showHiddenAdminRequests
    });
  }, [state, isBranch, currentBranch, showHiddenAdminRequests]);

  const deletedIdsSet = unifiedBundle.deletedIdsSet;
  const adminHiddenSet = unifiedBundle.adminHiddenSet;
  const allRequests = unifiedBundle.allRequests;
  const hiddenAdminCount = unifiedBundle.hiddenAdminCount;
  const visibleAdminRequests = unifiedBundle.visibleRequests;
  const requests = visibleAdminRequests;

  const isHiddenFromAdmin = (r) => {
    if (!r) return false;
    const rId = String(r.id || '');
    return Boolean(r.hiddenFromAdmin || adminHiddenSet.has(rId));
  };

  const REQUEST_TYPE_LABELS = {
    all: 'كافة الطلبات',
    from_branch_manager: 'طلبات مرسلة من مدير الفرع',
    leave: 'طلبات الإجازات (كافة الأنواع)',
    long_leave: 'طلبات الإجازات',
    schedule_deviation: 'عدم الالتزام بالجدول',
    fixed_day_hours_approval: 'اعتماد نقص ساعات يوم (راتب ثابت)',
    mobile_permission_unlock: 'طلبات إتاحة صلاحيات الأندرويد',
    manual_punch: 'تسجيل البصمة اليدوية',
    overtime: 'الساعات الإضافية',
    permission: 'الأذونات وساعات الاستئذان',
    loan: 'السلف المالية والنقدية',
    meds: 'مشتريات الأدوية الآجلة',
    swap: 'تبديل ومناوبة الورديات',
    penalty_objection: 'تظلم على جزاء داخل النظام',
    roster_edit: 'تعديلات الجداول الشهرية',
    shift_adjustment: 'تعديلات الشفتات والمواعيد',
    biometric: 'اعتمادات البصمة والكشك (AI)',
    device_punch_mapping: 'تعديل بصمه جهاز البصمه',
    expense: 'فواتير ومصروفات الفروع',
    comp_off: 'إجازات بدل الراحة',
    recruitment_need: 'طلبات احتياج التوظيف للفروع',
    evaluation_response: 'ردود وتحفظات التقييم',
    complaint: 'الشكاوى والتظلمات الإدارية',
    profile_update: 'تغيير بيانات شخصية',
    penalty: 'الجزاءات والمخالفات'
  };

  const REQUEST_PAGE_TITLES = {
    all: {
      title: '📋 مركز إدارة طلبات الموظفين الموحد',
      desc: 'معاينة كافة الطلبات، الإجازات، الأذون، السلف، الأدوية، وتبديل الورديات واتخاذ قرارات الموافقة المزدوجة'
    },
    device_punch_mapping: {
      title: '📟 إدارة طلبات تعديل بصمة جهاز البصمة (الكشف الذكي)',
      desc: 'معاينة البصمات غير المعرّفة الواردة من أجهزة البصمة وربط أرقام الـ PIN بالموظفين وتصحيح الورديات تلقائياً'
    },
    recruitment_need: {
      title: '👥 إدارة طلبات احتياج التوظيف للفروع',
      desc: 'معاينة وتدقيق طلبات مديري الفروع لاحتياجات التوظيف والكوادر وتحديد الشروط والمؤهلات'
    },
    leave: {
      title: '🏖️ إدارة طلبات الإجازات (كافة الأنواع)',
      desc: 'معاينة واعتماد كافة طلبات الإجازات السنوية، الاعتيادية، العارضة، والمرضية مع فحص الرصيد'
    },
    long_leave: {
      title: '🏖️ إدارة طلبات الإجازات (كافة الأنواع)',
      desc: 'معاينة واعتماد كافة طلبات الإجازات السنوية، الاعتيادية، العارضة، والمرضية مع فحص الرصيد'
    },
    schedule_deviation: {
      title: '⚠️ إدارة طلبات عدم الالتزام بالجدول',
      desc: 'معاينة واعتماد حالات الحضور والانصراف المتأخر غير المتطابقة مع مواعيد العمل المقررة'
    },
    fixed_day_hours_approval: {
      title: '⏳ إدارة طلبات اعتماد نقص ساعات يوم (الراتب الثابت)',
      desc: 'مراجعة أيام نقص الساعات لموظفي الراتب الثابت (المنطق 2) والبت في استحقاق أجر اليوم أو تطبيق الخصم'
    },
    mobile_permission_unlock: {
      title: '🔑 إدارة طلبات إتاحة صلاحيات تطبيق الأندرويد',
      desc: 'معاينة طلبات فتح الشاشات أو الميزات المقيدة للموظف وتحديد مدة الإتاحة (دقائق، ساعات، أيام، فترة، أو دائمة) لهذا الموظف فقط'
    },
    manual_punch: {
      title: '🖐️ إدارة طلبات تسجيل البصمة اليدوية',
      desc: 'معاينة واعتماد بصمات الحضور والانصراف وتصحيح تسجيلات الدخول والخروج لمديري الفروع'
    },
    overtime: {
      title: '⭐ إدارة طلبات الساعات الإضافية',
      desc: 'معاينة وتدقيق طلبات اعتماد ساعات العمل الإضافية المنجزة ومستحقاتها المالية'
    },
    permission: {
      title: '⏰ إدارة أذونات وساعات الاستئذان',
      desc: 'معاينة واعتماد أذونات التأخير والخروج المبكر وساعات الاستئذان الرسمية'
    },
    loan: {
      title: '💳 إدارة السلف المالية والنقدية',
      desc: 'معاينة واعتماد طلبات السلف الشهرية والتقسيط وجدولة الخصم من الرواتب'
    },
    meds: {
      title: '💊 إدارة مشتريات الأدوية الآجلة',
      desc: 'معاينة وتدقيق سحب أدوية الكادر الطبي وخصمها من الراتب الشهري'
    },
    penalty_objection: {
      title: '⚖️ إدارة التظلمات والاعتراضات على الجزاءات',
      desc: 'دراسة تظلمات الموظفين واعتراضاتهم على الخصومات والجزاءات التأديبية والبت فيها'
    },
    swap: {
      title: '🔄 إدارة تبديل ومناوبة الورديات',
      desc: 'معاينة وموافقة طلبات تبديل الشفتات بين الزملاء وتحديث الجداول التكليفية فوراً'
    },
    shift_adjustment: {
      title: '⏱️ إدارة تعديلات الشفتات والمواعيد',
      desc: 'تغيير ومواءمة مواعيد حضور وانصراف الورديات وتعديل الفترات التشغيلية'
    },
    roster_edit: {
      title: '📅 إدارة تعديلات الجداول الشهرية',
      desc: 'معاينة واعتماد تعديلات الجداول التكليفية للورديات والفروع الشهرية'
    },
    biometric: {
      title: '📸 اعتمادات البصمة والكشك البيومتري (AI)',
      desc: 'تدقيق واعتماد بصمات الوجه واليد والعمليات الحيوية الملتقطة ذاتياً'
    },
    expense: {
      title: '📑 إدارة فواتير ومصروفات الفروع',
      desc: 'معاينة وتدقيق فواتير المصروفات التشغيلية لمديري الفروع والصيدليات'
    },
    comp_off: {
      title: '🛋️ إدارة إجازات بدل الراحة والتشغيل',
      desc: 'اعتماد أيام التعويض وبدل الراحة مقابل العمل في الإجازات الرسمية'
    },
    complaint: {
      title: '📢 إدارة الشكاوى والتظلمات الإدارية',
      desc: 'متابعة شكاوى الكادر وملاحظات التقييم الإداري وسير العمل بالمنشأة'
    },
    profile_update: {
      title: '👤 إدارة طلبات تغيير البيانات الشخصية',
      desc: 'معاينة ومقارنة البيانات القديمة مع الجديدة وتحديث ملف الموظف فور اعتماد الإدارة العليا'
    },
    penalty: {
      title: '⚠️ إدارة الجزاءات والمخالفات اللائحية',
      desc: 'متابعة وتدقيق الجزاءات والخصومات اللائحية المطبقة على المخالفات'
    }
  };

  const isRequestMatchingFilterType = (r, type) => {
    if (!r || !type || type === 'all') return true;
    if (type === 'from_branch_manager' || type === 'branch_manager') {
      return Boolean(
        r.submittedByBranchManager ||
        r.createdRole === 'branch' ||
        r.createdRole === 'branch_manager' ||
        r.creatorRole === 'branch' ||
        r.creatorRole === 'branch_manager' ||
        r.createdBy === 'branch' ||
        r.senderRole === 'branch'
      );
    } else if (type === 'leave' || type === 'long_leave') {
      return (
        r.type === 'leave' ||
        r.type === 'leave_request' ||
        r.type === 'long_leave' ||
        r.type === 'annual_leave' ||
        r.type === 'sick_leave' ||
        r.type === 'unpaid_leave' ||
        r.type === 'casual_leave' ||
        Boolean(r.leaveType) ||
        Boolean(r.isLongLeave)
      );
    } else if (type === 'fixed_day_hours_approval') {
      return (
        r.type === 'fixed_day_hours_approval' ||
        r.requestType === 'fixed_day_hours_approval' ||
        r.type === 'fixed_day_hours' ||
        r.type === 'fixed_hours_approval'
      );
    } else if (type === 'mobile_permission_unlock') {
      return (
        r.type === 'mobile_permission_unlock' ||
        r.requestType === 'mobile_permission_unlock' ||
        r.type === 'permission_unlock' ||
        r.type === 'mobile_unlock'
      );
    } else if (type === 'schedule_deviation') {
      return (
        r.type === 'schedule_deviation' ||
        r.type === 'deviation' ||
        r.type === 'عدم الالتزام بالجدول' ||
        (typeof r.details === 'string' && r.details.includes('عدم الالتزام بالجدول'))
      );
    } else if (type === 'manual_punch') {
      return Boolean(
        r.submittedByBranchManager ||
        r.subType === 'punch_correction' ||
        r.subType === 'manual_punch_request' ||
        String(r.id || '').startsWith('req_punch_') ||
        r.type === 'branch_punch_edit' ||
        r.type === 'manual_punch' ||
        r.type === 'manual_punch_request' ||
        r.type === 'missed_punch' ||
        r.type === 'punch_edit' ||
        r.type === 'punch_correction'
      );
    } else if (type === 'overtime') {
      return (
        r.type === 'overtime' ||
        r.type === 'extra_hours' ||
        r.type === 'overtime_request' ||
        (parseFloat(r.overtimeHours) > 0)
      );
    } else if (type === 'loan') {
      return (r.type === 'loan' || r.type === 'advance') && String(r.loanType || '').toLowerCase() !== 'medicine';
    } else if (type === 'meds') {
      return r.type === 'meds' || r.type === 'credit_medicine' || (r.type === 'loan' && String(r.loanType || '').toLowerCase() === 'medicine');
    } else if (type === 'swap') {
      return r.type === 'swap' || r.type === 'shift_swap';
    } else if (type === 'roster_edit') {
      return r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request';
    } else if (type === 'evaluation_response') {
      return r.type === 'evaluation_response' || String(r.id || '').startsWith('eval_resp_');
    } else if (type === 'complaint') {
      return r.type === 'complaint' || r.type === 'eval_edit_request' || r.type === 'evaluation_response';
    } else if (type === 'penalty_objection') {
      return r.type === 'penalty_objection' || r.type === 'objection' || Boolean(r.penaltyId) || Boolean(r.objection);
    } else if (type === 'biometric') {
      return r.type === 'biometric_verification' || r.type === 'biometric_registration' || r.type === 'biometric_reset' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد' || r.type === 'device_punch_mapping' || r.type === 'تعديل بصمه جهاز البصمه';
    } else if (type === 'device_punch_mapping' || type === 'تعديل بصمه جهاز البصمه') {
      return r.type === 'device_punch_mapping' || r.type === 'تعديل بصمه جهاز البصمه' || r.type === 'تعديل بصمة جهاز البصمة' || r.type === 'device_punch_edit';
    } else if (type === 'shift_adjustment') {
      return r.type === 'shift_adjustment';
    } else if (type === 'comp_off') {
      return r.type === 'comp_off_grant' || r.type === 'leave_comp_off' || r.leaveType === 'comp_off';
    } else if (type === 'expense' || type === 'financial' || type === 'invoice') {
      return r.type === 'expense' || r.type === 'financial_expense' || r.type === 'invoice' || r.type === 'financial_alert' || r.subType === 'invoice';
    } else if (type === 'recruitment_need' || type === 'recruitment') {
      return r.type === 'recruitment_need' || r.type === 'staff_recruitment_request' || r.subType === 'recruitment_need';
    } else if (type === 'profile_update') {
      return ['profile_update', 'profile_edit', 'profile_update_request'].includes(r.type) || String(r.type || '').includes('profile');
    }
    return r.type === type;
  };

  const clearableAdminRequestsCount = useMemo(() => {
    return visibleAdminRequests.filter(r => !isPendingRequest(r)).length;
  }, [visibleAdminRequests]);

  const clearableAllRequestsCount = useMemo(() => {
    return allRequests.filter(r => !isPendingRequest(r)).length;
  }, [allRequests]);

  const clearableCurrentTypeRequests = useMemo(() => {
    if (filterType === 'all') return [];
    return visibleAdminRequests.filter(r => !isPendingRequest(r) && isRequestMatchingFilterType(r, filterType));
  }, [visibleAdminRequests, filterType]);

  const hiddenCurrentTypeCount = useMemo(() => {
    if (filterType === 'all') return hiddenAdminCount;
    return allRequests.filter(r => isHiddenFromAdmin(r) && isRequestMatchingFilterType(r, filterType)).length;
  }, [allRequests, filterType, hiddenAdminCount, adminHiddenSet]);

  useEffect(() => {
    const handleSetFilter = (e) => {
      if (e?.detail?.filterType) {
        setFilterType(e.detail.filterType);
      }
      if (e?.detail?.inboxTab) {
        setInboxTab(e.detail.inboxTab);
      }
      if (e?.detail?.requestId || e?.detail?.filterType === 'expense') {
        const rId = e?.detail?.requestId ? String(e.detail.requestId) : '';
        const bName = e?.detail?.branchName ? String(e.detail.branchName) : '';
        setTimeout(() => {
          let match = null;
          if (rId) {
            match = allRequests.find(r =>
              String(r.id) === rId ||
              String(r.transactionId) === rId ||
              String(r.requestId) === rId ||
              rId.includes(String(r.id)) ||
              String(r.id).includes(rId)
            );
          }
          if (!match && (e?.detail?.filterType === 'expense' || rId.includes('notif_fin_') || rId.includes('trx_'))) {
            match = allRequests.find(r =>
              (r.type === 'expense' || r.type === 'financial_expense' || r.type === 'invoice') &&
              (r.status === 'pending' || !r.adminApproved) &&
              (!bName || String(r.branchName || '').includes(bName) || bName.includes(String(r.branchName || '')))
            ) || allRequests.find(r =>
              (r.type === 'expense' || r.type === 'financial_expense' || r.type === 'invoice') &&
              (r.status === 'pending' || !r.adminApproved)
            );
          }
          if (match) {
            handleOpenPreview(match);
          }
        }, 120);
      }
    };
    window.addEventListener('requests:set-filter-type', handleSetFilter);
    return () => window.removeEventListener('requests:set-filter-type', handleSetFilter);
  }, [allRequests]);

  const employees = state.employees || [];

  const getRequestDate = (r) => {
    if (!r) return '';
    if (r.createdAt && typeof r.createdAt === 'string') return r.createdAt.slice(0, 10);
    if (r.date && typeof r.date === 'string') return r.date.slice(0, 10);
    if (r.punchDate && typeof r.punchDate === 'string') return r.punchDate.slice(0, 10);
    if (r.shiftDate && typeof r.shiftDate === 'string') return r.shiftDate.slice(0, 10);
    if (r.startDate && typeof r.startDate === 'string') return r.startDate.slice(0, 10);
    if (r.timestamp && typeof r.timestamp === 'string') return r.timestamp.slice(0, 10);
    if (r.requestDate && typeof r.requestDate === 'string') return r.requestDate.slice(0, 10);
    if (r.submissionDate && typeof r.submissionDate === 'string') return r.submissionDate.slice(0, 10);
    if (r.lastWorkingDay && typeof r.lastWorkingDay === 'string') return r.lastWorkingDay.slice(0, 10);
    if (r.effectiveDate && typeof r.effectiveDate === 'string') return r.effectiveDate.slice(0, 10);
    if (r.month && typeof r.month === 'string') return `${r.month}-01`;
    if (r.id) {
      const parts = String(r.id).split('_');
      for (const p of parts) {
        const num = parseInt(p, 10);
        if (!isNaN(num) && num > 1000000000000) {
          try {
            return new Date(num).toISOString().slice(0, 10);
          } catch { }
        }
      }
    }
    return '';
  };

  const getRequestTime = (r) => {
    if (!r) return '—';
    if (r.createdAt && typeof r.createdAt === 'string' && r.createdAt.includes('T')) {
      try {
        const d = new Date(r.createdAt);
        if (!isNaN(d.getTime())) return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
      } catch { }
    }
    if (r.timestamp && typeof r.timestamp === 'string' && r.timestamp.includes('T')) {
      try {
        const d = new Date(r.timestamp);
        if (!isNaN(d.getTime())) return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
      } catch { }
    }
    if (r.time) return String(r.time);
    if (r.id) {
      const parts = String(r.id).split('_');
      for (const p of parts) {
        const num = parseInt(p, 10);
        if (!isNaN(num) && num > 1000000000000) {
          try {
            return new Date(num).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
          } catch { }
        }
      }
    }
    return '—';
  };

  const formatDateStr = (dateVal) => {
    if (!dateVal) return '—';
    try {
      const d = new Date(dateVal);
      if (isNaN(d.getTime())) return String(dateVal);
      return d.toLocaleDateString('ar-EG');
    } catch {
      return String(dateVal);
    }
  };

  const formatTimeStr = (timeVal, fallbackTime = null) => {
    if (!timeVal) return fallbackTime || '—';
    if (typeof timeVal === 'object') return getRequestTime(timeVal);
    if (typeof timeVal === 'string') {
      if (timeVal.includes('T') || /\d{2}:\d{2}/.test(timeVal)) {
        try {
          const d = new Date(timeVal);
          if (!isNaN(d.getTime())) return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        } catch { }
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(timeVal.trim())) {
        return fallbackTime || '—';
      }
    }
    return String(timeVal);
  };

  // ⚡ تسريع فائق: فهرسة الموظفين للوصول O(1) بدلاً من البحث الخطي المتكرر find() لكل طلب
  const employeesMap = useMemo(() => {
    const map = new Map();
    for (const e of state.employees || []) {
      if (e.id) map.set(String(e.id), e);
      if (e.code) map.set(String(e.code), e);
    }
    return map;
  }, [state.employees]);

  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (!r) return false;
      if (isDeviceMappingRequest(r)) return false;

      const isPending = isPendingRequestUnified(r);

      // Filter by Modern Inbox Tab (All, Pending, Approved, Rejected, Outbox)
      if (inboxTab !== 'all') {
        const isApproved = !isPending && (r.status === 'approved' || r.status === 'paid' || r.status === 'partial' || r.adminApproved === true);
        const isRejected = !isPending && (r.status === 'rejected' || r.status === 'rejected_photo' || (typeof r.status === 'string' && r.status.includes('rejected')) || r.isRejected || r.rejected);
        const isOutbox = r.status === 'pending_local' || r.status === 'queued' || r.status === 'syncing';

        if (inboxTab === 'pending' && !isPending) return false;
        if ((inboxTab === 'approved' || inboxTab === 'completed') && !isApproved) return false;
        if (inboxTab === 'rejected' && !isRejected) return false;
        if (inboxTab === 'outbox' && !isOutbox) return false;
      }

      if (filterType !== 'all') {
        if (!isRequestMatchingFilterType(r, filterType)) return false;
      }
      if (filterStatus !== 'all') {
        if (filterStatus === 'pending') {
          if (!isPending) return false;
        } else if (filterStatus === 'approved') {
          if (isPending || (r.status !== 'approved' && r.status !== 'paid' && r.status !== 'partial' && r.adminApproved !== true)) return false;
        } else if (filterStatus === 'pending_admin') {
          if (r.status !== 'pending_admin' || r.adminApproved === true) return false;
        } else if (r.status !== filterStatus) {
          return false;
        }
      }
      if (filterEmp !== 'all') {
        if (String(r.employeeId) !== String(filterEmp)) return false;
      }

      // Filter by Branch
      if (filterBranch !== 'all') {
        const bId = String(filterBranch);
        const emp = (r.employeeId && employeesMap.get(String(r.employeeId))) || (r.employeeCode && employeesMap.get(String(r.employeeCode)));
        const matchesBranch =
          String(r.branchId || '') === bId ||
          String(emp?.branchId || '') === bId ||
          (emp?.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === bId));
        if (!matchesBranch) return false;
      }

      // Live Search across Employee Name, Code, Request ID, Branch, Details
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const emp = (r.employeeId && employeesMap.get(String(r.employeeId))) || (r.employeeCode && employeesMap.get(String(r.employeeCode)));
        const empName = (emp ? getEmpDisplayName(emp) : (r.employeeName || '')).toLowerCase();
        const empCode = String(r.employeeCode || emp?.code || '').toLowerCase();
        const reqIdStr = String(r.id || '').toLowerCase();
        const detailsStr = String(r.details || r.reason || r.typeLabel || r.type || '').toLowerCase();
        const branchStr = String(r.branchName || emp?.branchName || '').toLowerCase();
        const matchesSearch = empName.includes(q) || empCode.includes(q) || reqIdStr.includes(q) || detailsStr.includes(q) || branchStr.includes(q);
        if (!matchesSearch) return false;
      }

      const rDate = getUnifiedRequestDate(r);

      // Specific Date or Explicit Monthly Cycle Filter
      if (filterDate) {
        if (!rDate || !rDate.startsWith(filterDate)) return false;
      } else if (selectedCycleRange) {
        if (!rDate || rDate < selectedCycleRange.startDate || rDate > selectedCycleRange.endDate) return false;
      } else if (!isPending) {
        // عند اختيار "كل الدورات" في صفحة الطلبات، تخضع الطلبات المنتهية فقط لفترة الـ Layout العامة إذا وُجدت
        if ((filterMode === 'custom' || filterMode === 'range') && customFrom && customTo) {
          const from = customFrom <= customTo ? customFrom : customTo;
          const to = customFrom <= customTo ? customTo : customFrom;
          if (rDate && (rDate < from || rDate > to)) return false;
        } else if (typeof filterFn === 'function' && rDate && filterMode !== 'all') {
          if (!filterFn(rDate)) return false;
        }
      }
      return true;
    }).sort((a, b) => {
      const getT = (r) => {
        if (!r) return 0;
        if (r.createdAt) { const t = new Date(r.createdAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.timestamp) { const t = new Date(r.timestamp).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.updatedAt) { const t = new Date(r.updatedAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.id) {
          const parts = String(r.id).split('_');
          for (const p of parts) {
            const num = parseInt(p, 10);
            if (!isNaN(num) && num > 1000000000000) return num;
          }
        }
        if (r.date) { const t = new Date(r.date).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.startDate) { const t = new Date(r.startDate).getTime(); if (!isNaN(t) && t > 0) return t; }
        return 0;
      };
      return getT(b) - getT(a);
    });
  }, [requests, inboxTab, filterType, filterStatus, filterEmp, filterBranch, searchQuery, filterDate, selectedCycleRange, filterMode, customFrom, customTo, filterFn, employeesMap]);

  // Calculate Executive KPI Stats strictly scoped to active request type and filters
  const kpis = useMemo(() => {
    let pendingCount = 0;
    let biometricCount = 0;
    let approvedMonthCount = 0;
    let todayLeavePermCount = 0;
    let pendingLoansCount = 0;
    let urgentCount = 0;
    let completedCount = 0;
    let rejectedCount = 0;
    let outboxCount = 0;
    const totalPendingAll = unifiedBundle.pendingRequests.length;
    let pendingOutsideCycleCount = 0;

    const todayStr = new Date().toISOString().slice(0, 10);
    const thisMonthStr = todayStr.slice(0, 7);

    const passDateScope = (r) => {
      const isPending = isPendingRequestUnified(r);
      const rDate = getUnifiedRequestDate(r);
      if (filterDate) {
        return Boolean(rDate && rDate.startsWith(filterDate));
      }
      if (selectedCycleRange) {
        return Boolean(rDate && rDate >= selectedCycleRange.startDate && rDate <= selectedCycleRange.endDate);
      }
      if (isPending) return true;
      if ((filterMode === 'custom' || filterMode === 'range') && customFrom && customTo) {
        const from = customFrom <= customTo ? customFrom : customTo;
        const to = customFrom <= customTo ? customTo : customFrom;
        return Boolean(rDate && rDate >= from && rDate <= to);
      }
      if (typeof filterFn === 'function' && rDate && filterMode !== 'all') {
        return filterFn(rDate);
      }
      return true;
    };

    const typeScopedRequests = (requests || []).filter((r) => {
      if (!r || isDeviceMappingRequest(r)) return false;
      if (filterType !== 'all' && !isRequestMatchingFilterType(r, filterType)) return false;

      if (filterEmp !== 'all' && String(r.employeeId) !== String(filterEmp)) return false;

      if (filterBranch !== 'all') {
        const bId = String(filterBranch);
        const emp = (r.employeeId && employeesMap.get(String(r.employeeId))) || (r.employeeCode && employeesMap.get(String(r.employeeCode)));
        const matchesBranch =
          String(r.branchId || '') === bId ||
          String(emp?.branchId || '') === bId ||
          (emp?.branchesDetails && emp.branchesDetails.some(bd => String(bd.branchId) === bId));
        if (!matchesBranch) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const emp = (r.employeeId && employeesMap.get(String(r.employeeId))) || (r.employeeCode && employeesMap.get(String(r.employeeCode)));
        const empName = (emp ? getEmpDisplayName(emp) : (r.employeeName || '')).toLowerCase();
        const empCode = String(r.employeeCode || emp?.code || '').toLowerCase();
        const reqIdStr = String(r.id || '').toLowerCase();
        const detailsStr = String(r.details || r.reason || r.typeLabel || r.type || '').toLowerCase();
        const branchStr = String(r.branchName || emp?.branchName || '').toLowerCase();
        const matchesSearch = empName.includes(q) || empCode.includes(q) || reqIdStr.includes(q) || detailsStr.includes(q) || branchStr.includes(q);
        if (!matchesSearch) return false;
      }

      return true;
    });

    typeScopedRequests.forEach((r) => {
      const isPending = isPendingRequestUnified(r);
      const isApproved = !isPending && (r.status === 'approved' || r.status === 'paid' || r.status === 'partial' || r.adminApproved === true);
      const isRejected = !isPending && (r.status === 'rejected' || r.status === 'rejected_photo' || (typeof r.status === 'string' && r.status.includes('rejected')) || r.isRejected || r.rejected);
      const isUrgent = r.type === 'complaint' || r.type === 'penalty_objection' || r.type === 'biometric_verification' || r.urgent;
      const isOutbox = r.status === 'pending_local' || r.status === 'queued' || r.status === 'syncing';
      const rDate = getUnifiedRequestDate(r);
      const isBio = r.type === 'biometric_verification' || r.type === 'biometric_registration' || r.type === 'biometric_reset' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد';
      const inScope = passDateScope(r);

      if (isPending && inScope) pendingCount++;
      if (isPending && selectedCycleRange && !inScope) pendingOutsideCycleCount++;
      if (isBio && isPending && inScope) biometricCount++;
      if (isApproved && rDate && rDate.startsWith(thisMonthStr)) approvedMonthCount++;
      if (isApproved && inScope) completedCount++;
      if (isRejected && inScope) rejectedCount++;
      if (isUrgent && isPending && inScope) urgentCount++;
      if (isOutbox && inScope) outboxCount++;
      if ((r.type === 'leave' || r.type === 'permission' || r.type === 'late_permission') && (r.startDate === todayStr || r.date === todayStr)) todayLeavePermCount++;
      if ((r.type === 'loan' || r.type === 'advance' || r.type === 'meds') && isPending && inScope) pendingLoansCount++;
    });

    const scopedTotal = typeScopedRequests.filter(passDateScope).length;

    return {
      pendingCount,
      totalPendingAll,
      pendingOutsideCycleCount,
      biometricCount,
      approvedMonthCount,
      todayLeavePermCount,
      pendingLoansCount,
      urgentCount,
      completedCount,
      approvedCount: completedCount,
      rejectedCount,
      outboxCount,
      totalCount: scopedTotal
    };
  }, [requests, unifiedBundle.pendingRequests, filterType, filterEmp, filterBranch, searchQuery, employeesMap, filterDate, selectedCycleRange, filterMode, customFrom, customTo, filterFn]);

  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / PAGE_SIZE));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const paginatedRequests = useMemo(() => {
    const start = (safeCurrentPage - 1) * PAGE_SIZE;
    return filteredRequests.slice(start, start + PAGE_SIZE);
  }, [filteredRequests, safeCurrentPage, PAGE_SIZE]);

  // Bulk Selection Handlers
  const handleToggleSelectAll = () => {
    if (selectedIds.size === filteredRequests.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredRequests.map(r => r.id)));
    }
  };

  const handleToggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApprove = async (reqId, customLoanData = null) => {
    let targetReq = (state.requests || []).find((r) => r.id === reqId) ||
      (state.leaveRequests || []).find((r) => r.id === reqId) ||
      (state.shiftSwaps || []).find((r) => r.id === reqId) ||
      (state.loans || []).find((r) => r.id === reqId) ||
      allRequests.find((r) => r.id === reqId);

    if (!targetReq) {
      showToast?.('لم يتم العثور على الطلب');
      return;
    }

    const performApprove = async () => {
      const isBranchActing = isBranch || currentRole === 'branch';
      const nowIso = new Date().toISOString();
      const approverName = resolvedCurrentUser?.name || 'الإدارة العليا (د/ سيف)';
      const approverRole = resolvedCurrentUser?.role || 'الإدارة العليا';
      const approverId = resolvedCurrentUser?.id || 'admin';

      let approvedTargetReq = {
        ...targetReq,
        status: isBranchActing ? (targetReq.status || 'pending_admin') : 'approved',
        adminApproved: !isBranchActing,
        approvedAt: !isBranchActing ? (targetReq.approvedAt || nowIso) : (targetReq.approvedAt || null),
        approvedBy: !isBranchActing ? (targetReq.approvedBy || approverName) : (targetReq.approvedBy || null),
        approverRole: !isBranchActing ? (targetReq.approverRole || approverRole) : (targetReq.approverRole || null),
        approverId: !isBranchActing ? (targetReq.approverId || approverId) : (targetReq.approverId || null),
        ...(!isBranchActing && !targetReq.branchApprovedAt && !isBranchCreatedRequest(targetReq) ? { branchAutoApprovedByAdmin: true } : {}),
        updatedAt: nowIso
      };

      if (isBranchActing) {
        approvedTargetReq.branchApproved = true;
        approvedTargetReq.branchDecision = 'approved';
        approvedTargetReq.branchApprovalStatus = 'approved';
        approvedTargetReq.branchApprovedAt = targetReq.branchApprovedAt || nowIso;
        approvedTargetReq.branchApproverName = targetReq.branchApproverName || resolvedCurrentUser?.name || 'مدير الفرع';
        approvedTargetReq.branchApproverRole = targetReq.branchApproverRole || resolvedCurrentUser?.role || 'مدير الفرع';
        approvedTargetReq.branchApproverId = targetReq.branchApproverId || resolvedCurrentUser?.id || 'branch_manager';
        approvedTargetReq.branchAutoApprovedByAdmin = false;
      }

      if ((customLoanData?.compensationType || customLoanData?.hours) && (approvedTargetReq.type === 'permission' || approvedTargetReq.type === 'permission_request' || approvedTargetReq.type === 'إذن' || approvedTargetReq.type === 'late_permission' || approvedTargetReq.type === 'early_leave' || approvedTargetReq.permType)) {
        if (customLoanData.compensationType) {
          const compMode = customLoanData.compensationType === 'unpaid' ? 'unpaid' : 'paid';
          approvedTargetReq.compensationType = compMode;
          approvedTargetReq.isPaid = compMode === 'paid';
          approvedTargetReq.isUnpaid = compMode === 'unpaid';
          approvedTargetReq.isUnpaidPermission = compMode === 'unpaid';
        }
        if (customLoanData.hours !== undefined && customLoanData.hours !== null) {
          const origHrs = parseFloat(approvedTargetReq.hours) || (approvedTargetReq.durationMinutes ? Math.round((parseFloat(approvedTargetReq.durationMinutes) / 60) * 100) / 100 : null);
          const nextHrs = Math.max(0.25, Math.min(24, Math.round((parseFloat(customLoanData.hours) || 1) * 100) / 100));
          const syncedRange = computeSyncedPermissionTimeRange({
            perm: approvedTargetReq,
            targetHours: nextHrs,
            syncTimeRange: customLoanData.syncTimeRange !== false
          });
          if (origHrs !== null && Math.abs(nextHrs - origHrs) > 0.001) {
            approvedTargetReq.originalHours = approvedTargetReq.originalHours ?? origHrs;
            approvedTargetReq.originalDurationMinutes = approvedTargetReq.originalDurationMinutes ?? Math.round(origHrs * 60);
            approvedTargetReq.originalStartTime = approvedTargetReq.originalStartTime || approvedTargetReq.startTime || approvedTargetReq.fromTime;
            approvedTargetReq.originalEndTime = approvedTargetReq.originalEndTime || approvedTargetReq.endTime || approvedTargetReq.toTime;
            approvedTargetReq.modifiedByAdmin = true;
            approvedTargetReq.adminModified = true;
            approvedTargetReq.durationUpdatedAt = nowIso;
            approvedTargetReq.durationUpdatedBy = approverName;
          }
          approvedTargetReq.hours = nextHrs;
          approvedTargetReq.duration = nextHrs;
          approvedTargetReq.durationMinutes = syncedRange.durationMinutes;
          approvedTargetReq.durationText = formatPermissionDurationArabic(nextHrs);
          approvedTargetReq.startTime = syncedRange.startTime;
          approvedTargetReq.fromTime = syncedRange.startTime;
          approvedTargetReq.endTime = syncedRange.endTime;
          approvedTargetReq.toTime = syncedRange.endTime;
        }
      }

      if ((customLoanData?.leaveType || customLoanData?.startDate || customLoanData?.endDate || customLoanData?.daysCount) && (approvedTargetReq.leaveType !== undefined || approvedTargetReq.type === 'leave' || String(approvedTargetReq.type || '').includes('leave') || String(approvedTargetReq.id || '').startsWith('req_leave_'))) {
        if (customLoanData.leaveType) {
          const ltInfo = resolveLeaveTypeInfo(customLoanData.leaveType);
          approvedTargetReq.leaveType = ltInfo.key;
          approvedTargetReq.leaveTypeLabel = ltInfo.label;
          approvedTargetReq.isUnpaid = ltInfo.isUnpaid;
          approvedTargetReq.typeLabel = `طلب ${ltInfo.label}`;
          if (ltInfo.key === 'unpaid') approvedTargetReq.type = 'unpaid_leave';
          else if (ltInfo.key === 'sick') approvedTargetReq.type = 'sick_leave';
          else if (ltInfo.key === 'comp_off') approvedTargetReq.type = 'comp_off';
          else approvedTargetReq.type = 'leave';
        }
        if (customLoanData.startDate || customLoanData.endDate || customLoanData.daysCount) {
          const origS = String(approvedTargetReq.startDate || approvedTargetReq.date || '').slice(0, 10);
          const origE = String(approvedTargetReq.endDate || origS).slice(0, 10);
          const origD = calculateInclusiveLeaveDays(origS, origE);
          const nextS = String(customLoanData.startDate || origS).slice(0, 10);
          const nextE = String(customLoanData.endDate || origE).slice(0, 10);
          const nextD = customLoanData.daysCount ? Math.max(1, Math.round(parseFloat(customLoanData.daysCount) || 1)) : calculateInclusiveLeaveDays(nextS, nextE);
          if (nextS !== origS || nextE !== origE || nextD !== origD) {
            approvedTargetReq.originalDaysCount = approvedTargetReq.originalDaysCount ?? origD;
            approvedTargetReq.originalStartDate = approvedTargetReq.originalStartDate || origS;
            approvedTargetReq.originalEndDate = approvedTargetReq.originalEndDate || origE;
            approvedTargetReq.modifiedByAdmin = true;
            approvedTargetReq.adminModified = true;
            approvedTargetReq.durationUpdatedAt = nowIso;
            approvedTargetReq.durationUpdatedBy = approverName;
          }
          approvedTargetReq.startDate = nextS;
          approvedTargetReq.date = nextS;
          approvedTargetReq.endDate = nextE;
          approvedTargetReq.daysCount = nextD;
          approvedTargetReq.days = nextD;
          approvedTargetReq.leaveDays = nextD;
        }
      }

      if (customLoanData?.isAdjustmentOverride && isPlainAdjustmentRequest(approvedTargetReq)) {
        const syncedOverride = mutateAdjustmentRequestAndSyncState({
          req: approvedTargetReq,
          state,
          updates: customLoanData,
          actorName: approverName,
          actorRole: effectiveRole,
          mode: 'approve_modified'
        });
        approvedTargetReq = syncedOverride.updatedRequest;
      }

      if (approvedTargetReq.photoUrl) delete approvedTargetReq.photoUrl;

      // Apply any loan modifications decided by Higher Management
      if (customLoanData && (approvedTargetReq.type === 'loan' || approvedTargetReq.type === 'advance' || approvedTargetReq.type === 'meds' || approvedTargetReq.type === 'credit_medicine')) {
        const originalAmt = approvedTargetReq.originalAmount || approvedTargetReq.amount || approvedTargetReq.totalAmount;
        const newAmt = parseFloat(customLoanData.amount) || parseFloat(approvedTargetReq.amount) || 0;
        const isInst = customLoanData.loanType === 'installment';
        const months = isInst ? Math.max(2, parseInt(customLoanData.installmentsCount, 10) || 2) : 1;
        const monthly = parseFloat(customLoanData.monthlyDeduction) || (isInst ? Math.ceil(newAmt / months) : newAmt);

        approvedTargetReq.amount = newAmt;
        approvedTargetReq.totalAmount = newAmt;
        approvedTargetReq.originalAmount = originalAmt;
        approvedTargetReq.loanType = isInst ? 'installment' : 'monthly';
        approvedTargetReq.installmentsCount = months;
        approvedTargetReq.monthsCount = months;
        approvedTargetReq.monthlyDeduction = monthly;
        approvedTargetReq.installmentAmount = monthly;
        if (customLoanData.dueMonth || customLoanData.firstInstallmentMonth || customLoanData.startMonth) {
          const effDue = customLoanData.dueMonth || customLoanData.firstInstallmentMonth || customLoanData.startMonth;
          approvedTargetReq.dueMonth = effDue;
          approvedTargetReq.startMonth = effDue;
          approvedTargetReq.firstInstallmentMonth = isInst ? effDue : null;
        }
        approvedTargetReq.adminNotes = customLoanData.adminNotes || '';
        approvedTargetReq.adminModified = (parseFloat(originalAmt) !== newAmt) || Boolean(customLoanData.isModified);
      }

      // Apply any break modifications decided by Management
      if (approvedTargetReq.type === 'forgotten_break' || approvedTargetReq.requestType === 'forgotten_break') {
        const finalBreak = customLoanData?.breakHours !== undefined && customLoanData?.breakHours !== null
          ? Math.max(0, parseFloat(customLoanData.breakHours) || 0)
          : (approvedTargetReq.adjustedBreakHours !== undefined
            ? Math.max(0, parseFloat(approvedTargetReq.adjustedBreakHours) || 0)
            : Math.max(0, parseFloat(approvedTargetReq.currentBreakHours || 1.0) || 0));

        approvedTargetReq.adjustedBreakHours = finalBreak;
        approvedTargetReq.adminNotes = customLoanData?.adminNotes || approvedTargetReq.adminNotes || '';
      }

      // Apply device punch mapping data
      if (customLoanData && (approvedTargetReq.type === 'device_punch_mapping' || approvedTargetReq.type === 'تعديل بصمه جهاز البصمه' || approvedTargetReq.type === 'تعديل بصمة جهاز البصمة')) {
        if (customLoanData.mappingEmpId) approvedTargetReq.selectedEmployeeId = customLoanData.mappingEmpId;
        if (customLoanData.mappingAction) approvedTargetReq.actionType = customLoanData.mappingAction;
      }

      // Apply mobile permission unlock duration overrides
      if (customLoanData?.isMobileUnlockOverride || approvedTargetReq.type === 'mobile_permission_unlock' || approvedTargetReq.requestType === 'mobile_permission_unlock') {
        if (customLoanData?.durationMode) approvedTargetReq.durationMode = customLoanData.durationMode;
        if (customLoanData?.durationValue !== undefined) approvedTargetReq.durationValue = customLoanData.durationValue;
        if (customLoanData?.startsAt) approvedTargetReq.startsAt = customLoanData.startsAt;
        if (customLoanData?.expiresAt) approvedTargetReq.expiresAt = customLoanData.expiresAt;
        if (customLoanData?.permanent !== undefined) approvedTargetReq.permanent = Boolean(customLoanData.permanent);
        if (customLoanData?.adminNotes !== undefined) approvedTargetReq.adminNotes = customLoanData.adminNotes;
      }

      let updatedRequests = [...(state.requests || [])];
      const rIdx = updatedRequests.findIndex((r) => r.id === reqId);
      if (rIdx >= 0) {
        updatedRequests[rIdx] = approvedTargetReq;
      } else {
        updatedRequests.unshift(approvedTargetReq);
      }

      let updatedRosters = [...(state.rosters || [])];
      let updatedAdjustments = [...(state.adjustments || [])];
      let updatedShifts = [...(state.shifts || [])];
      let updatedEmployees = [...(state.employees || [])];
      let updatedActiveShifts = { ...(state.activeShifts || {}) };
      let updatedLateIncidents = [...(state.lateIncidents || [])];

      // 0. Overtime Request Approval
      if (approvedTargetReq.type === 'overtime' || approvedTargetReq.type === 'extra_hours' || approvedTargetReq.type === 'طلب اضافي' || approvedTargetReq.type === 'إضافي') {
        const targetEmp = (state.employees || []).find(e =>
          e && (String(e.id) === String(approvedTargetReq.employeeId) || (approvedTargetReq.employeeCode && String(e.code) === String(approvedTargetReq.employeeCode)))
        );
        const tEmpId = String(approvedTargetReq.employeeId || targetEmp?.id || '');
        const tEmpCode = String(approvedTargetReq.employeeCode || targetEmp?.code || '');

        updatedShifts = updatedShifts.map((s) => {
          const sEmpId = String(s.employeeId || '');
          const sEmpCode = String(s.employeeCode || '');
          const isEmpMatch = (
            (tEmpId && (sEmpId === tEmpId || sEmpCode === tEmpId)) ||
            (tEmpCode && (sEmpId === tEmpCode || sEmpCode === tEmpCode))
          );
          const reqDate = approvedTargetReq.date || approvedTargetReq.targetDate || approvedTargetReq.details?.shiftDate;
          const isShiftMatch = (s.id && (s.id === approvedTargetReq.shiftId || s.id === approvedTargetReq.id)) || (isEmpMatch && reqDate && s.date === reqDate);

          if (isShiftMatch) {
            const overtimeHrs = parseFloat(approvedTargetReq.hours || approvedTargetReq.overtimeHours || approvedTargetReq.extraHours || approvedTargetReq.amount) || parseFloat(s.overtimeHours) || 0;
            const regHours = s.regularHours !== undefined ? s.regularHours : (s.scheduledHours || s.hours);
            const cleanExistingNotes = (s.notes || s.note || '')
              .replace(/⏳?\s*إضافي قيد الاعتماد\s*(\(\+?[0-9.]+\s*س\))?/g, '')
              .replace(/قيد الاعتماد/g, '')
              .trim();
            const newNote = cleanExistingNotes
              ? `${cleanExistingNotes} | ✅ إضافي معتمد (+${overtimeHrs} س)`
              : `✅ ساعات عمل وإضافي معتمد (أساسي: ${regHours} س + إضافي: ${overtimeHrs} س)`;
            return {
              ...s,
              overtimeStatus: 'approved',
              isOvertimeApproved: true,
              rejectedOvertime: false,
              overtimeHours: overtimeHrs,
              adminApproved: true,
              branchApproved: true,
              note: newNote,
              notes: newNote
            };
          }
          return s;
        });
      }

      // 0.05 Forgotten Break Request Approval (تأكيد واعتماد نسيان بصمة بريك)
      if (approvedTargetReq.type === 'forgotten_break' || approvedTargetReq.requestType === 'forgotten_break') {
        const finalBreakHours = approvedTargetReq.adjustedBreakHours !== undefined
          ? Math.max(0, parseFloat(approvedTargetReq.adjustedBreakHours) || 0)
          : (customLoanData?.breakHours !== undefined
            ? Math.max(0, parseFloat(customLoanData.breakHours) || 0)
            : Math.max(0, parseFloat(approvedTargetReq.currentBreakHours || 1.0) || 0));

        updatedShifts = updatedShifts.map((s) => {
          if (s.id === approvedTargetReq.shiftId || (String(s.employeeId) === String(approvedTargetReq.employeeId) && s.date === approvedTargetReq.date)) {
            const timeIn = s.timeIn || approvedTargetReq.timeIn || '09:00';
            const timeOut = s.timeOut || approvedTargetReq.timeOut || '17:00';
            const [inH, inM] = timeIn.split(':').map(Number);
            const [outH, outM] = timeOut.split(':').map(Number);
            let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
            if (diff < 0) diff += 24 * 60;
            const grossHours = Math.round((diff / 60) * 100) / 100;
            const netHours = Math.max(0, Math.round((grossHours - finalBreakHours) * 100) / 100);

            const cleanExistingNotes = (s.notes || s.note || '')
              .replace(/\[⚠️ تم إنهاء الوردية عبر جهاز البصمة.*?\]/g, '')
              .trim();
            const newNote = cleanExistingNotes
              ? `${cleanExistingNotes} | ✅ تم تأكيد واعتماد الاستراحة (${finalBreakHours} س) وصافي العمل (${netHours} س)`
              : `✅ تم تأكيد واعتماد الاستراحة (${finalBreakHours} س) وصافي العمل (${netHours} س)`;

            return {
              ...s,
              breakHours: finalBreakHours,
              hours: netHours,
              netHours: netHours,
              actualWorkedHours: netHours,
              regularHours: Math.min(netHours, s.scheduledHours || 8),
              overtimeHours: Math.max(0, Math.round((netHours - (s.scheduledHours || 8)) * 100) / 100),
              breakConfirmed: true,
              adminApproved: true,
              note: newNote,
              notes: newNote
            };
          }
          return s;
        });
      }

      // 0.1 Manual Punch / Punch Correction Request Approval (Supports single-day and multi-day batch)
      if (approvedTargetReq.type === 'punch_correction' || approvedTargetReq.type === 'attendance_punch' || approvedTargetReq.type === 'manual_punch') {
        const emp = (state.employees || []).find(e => String(e.id) === String(approvedTargetReq.employeeId));
        const empBreak = emp?.breakHours || emp?.defaultBreakHours || (emp?.branchesDetails && emp.branchesDetails[0]?.breakHours) || 0;
        const fallbackBreak = Math.max(0, parseFloat(approvedTargetReq.breakHours !== undefined && approvedTargetReq.breakHours !== null ? approvedTargetReq.breakHours : empBreak) || 0);

        const daysToProcess = (Array.isArray(approvedTargetReq.batchDays) && approvedTargetReq.batchDays.length > 0)
          ? approvedTargetReq.batchDays
          : (Array.isArray(approvedTargetReq.dates) && approvedTargetReq.dates.length > 1)
            ? approvedTargetReq.dates.map(d => ({ date: d }))
            : [{
              date: approvedTargetReq.date || approvedTargetReq.punchDate || new Date().toISOString().slice(0, 10),
              timeIn: approvedTargetReq.timeIn,
              timeOut: approvedTargetReq.timeOut,
              breakHours: approvedTargetReq.breakHours,
              shiftId: approvedTargetReq.shiftId,
              punchType: approvedTargetReq.punchType
            }];

        const processedDates = [];

        daysToProcess.forEach((dayItem) => {
          const punchDate = dayItem.date || approvedTargetReq.date || approvedTargetReq.punchDate || new Date().toISOString().slice(0, 10);
          processedDates.push(punchDate);
          const itemPunchType = dayItem.punchType || approvedTargetReq.punchType;
          const isCheckInOnly = itemPunchType === 'in' ||
            approvedTargetReq.targetAction === 'shift_start' ||
            (!dayItem.timeOut && !approvedTargetReq.timeOut && Boolean(dayItem.timeIn || approvedTargetReq.timeIn)) ||
            (String(approvedTargetReq.details || '').includes('حضور فقط') && !(dayItem.timeOut || approvedTargetReq.timeOut));

          const isCheckOutOnly = itemPunchType === 'out' || approvedTargetReq.targetAction === 'shift_end';
          const timeIn = dayItem.timeIn || approvedTargetReq.timeIn || '09:00';
          const timeOut = isCheckInOnly ? '' : (dayItem.timeOut || approvedTargetReq.timeOut || (isCheckOutOnly ? '17:00' : '17:00'));
          const bH = Math.max(0, parseFloat(dayItem.breakHours !== undefined && dayItem.breakHours !== null ? dayItem.breakHours : fallbackBreak) || 0);

          let calcGrossHrs = 0;
          let calcNetTotalHrs = 0;
          if (!isCheckInOnly && timeIn && timeOut) {
            const [inH, inM] = timeIn.split(':').map(Number);
            const [outH, outM] = timeOut.split(':').map(Number);
            let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
            if (diff < 0) diff += 24 * 60;
            calcGrossHrs = Math.round((diff / 60) * 100) / 100;
            calcNetTotalHrs = Math.max(0, Math.round((calcGrossHrs - bH) * 100) / 100);
          }

          const daySched = getEmployeeDaySchedule(approvedTargetReq.employeeId, punchDate, state);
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
          } else if (dayItem.scheduledHours || approvedTargetReq.scheduledHours) {
            schedHours = parseFloat(dayItem.scheduledHours || approvedTargetReq.scheduledHours);
          }

          const regularHours = isCheckInOnly ? 0 : Math.min(calcNetTotalHrs, schedHours);
          const overtimeHours = isCheckInOnly ? 0 : Math.max(0, Math.round((calcNetTotalHrs - schedHours) * 100) / 100);
          const overtimeStatus = overtimeHours > 0 ? 'approved' : 'none';

          const targetShiftId = dayItem.shiftId || (daysToProcess.length === 1 ? approvedTargetReq.shiftId : null);
          const empMatch = (s) => (
            Boolean(s && (
              String(s.employeeId) === String(approvedTargetReq.employeeId) ||
              (emp?.id && String(s.employeeId) === String(emp.id)) ||
              (emp?.code && (String(s.employeeCode) === String(emp.code) || String(s.employeeId) === String(emp.code))) ||
              (approvedTargetReq.employeeCode && String(s.employeeCode) === String(approvedTargetReq.employeeCode))
            ))
          );

          let existingShiftIndex = -1;
          // 1. البحث بالمعرف المباشر للوردية إن وُجد
          if (targetShiftId) {
            existingShiftIndex = updatedShifts.findIndex(s => s && s.id === targetShiftId);
          }
          // 2. البحث عن أي وردية مفتوحة/نشطة للموظف في تاريخ الطلب
          if (existingShiftIndex < 0) {
            existingShiftIndex = updatedShifts.findIndex(s =>
              empMatch(s) &&
              s.date === punchDate &&
              (!s.timeOut || s.timeOut === '—' || s.isLiveActive || s.status === 'active') &&
              s.status !== 'cancelled' && !s.isCancelled
            );
          }
          // 3. البحث عن أي وردية قائمة للموظف في تاريخ الطلب (بيومترية أو سابقة) لتعديلها ومنع تكرار الورديات نهائياً
          if (existingShiftIndex < 0) {
            existingShiftIndex = updatedShifts.findIndex(s =>
              empMatch(s) &&
              s.date === punchDate &&
              s.status !== 'cancelled' && !s.isCancelled
            );
          }

          let savedShiftId = '';

          if (existingShiftIndex >= 0) {
            const existingShift = updatedShifts[existingShiftIndex];
            savedShiftId = existingShift.id;
            const hasExistingTimeOut = existingShift.timeOut && existingShift.timeOut !== '—';

            if (isCheckInOnly && !hasExistingTimeOut) {
              // الموظف حالياً في شيفت ولم ينتهِ: تعديل وقت الدخول فقط دون تسجيل خروج ودون إنهاء الوردية
              const manualNowIso = new Date().toISOString();
              updatedShifts[existingShiftIndex] = {
                ...existingShift,
                timeIn,
                timeOut: '',
                isManual: true,
                manualPunch: true,
                source: 'manual_admin',
                appliedRequestId: approvedTargetReq.id,
                adminApproved: true,
                approvedBy: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || 'الإدارة العليا',
                manualApprovedAt: manualNowIso,
                decisionUpdatedAt: manualNowIso,
                decisionRevision: Math.max((Number(existingShift.decisionRevision) || 0) + 1, (Number(approvedTargetReq.decisionRevision) || 0) + 1),
                statusLabel: 'وردية نشطة (بصمة حضور معدلة)',
                note: `بصمة حضور معدلة ومعتمدة من الإدارة العليا (${approvedTargetReq.reason || 'بناءً على طلب مدير الفرع'}) — الوردية مستمرة`,
                updatedAt: manualNowIso
              };
            } else {
              const effectiveTimeOut = isCheckInOnly ? existingShift.timeOut : timeOut;
              const effectiveTimeIn = isCheckOutOnly ? (existingShift.timeIn || timeIn) : timeIn;

              let finalGross = calcGrossHrs;
              let finalNet = calcNetTotalHrs;
              if (effectiveTimeIn && effectiveTimeOut) {
                const [inH, inM] = effectiveTimeIn.split(':').map(Number);
                const [outH, outM] = effectiveTimeOut.split(':').map(Number);
                let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
                if (diff < 0) diff += 24 * 60;
                finalGross = Math.round((diff / 60) * 100) / 100;
                finalNet = Math.max(0, Math.round((finalGross - bH) * 100) / 100);
              }
              const finalReg = Math.min(finalNet, schedHours);
              const finalOt = Math.max(0, Math.round((finalNet - schedHours) * 100) / 100);
              const manualNowIso = new Date().toISOString();

              updatedShifts[existingShiftIndex] = {
                ...existingShift,
                timeIn: effectiveTimeIn,
                timeOut: effectiveTimeOut,
                breakHours: bH,
                hours: finalNet,
                workHours: finalNet,
                netHours: finalNet,
                regularHours: finalReg,
                actualWorkedHours: finalNet,
                grossHours: finalGross,
                scheduledHours: schedHours,
                overtimeHours: finalOt,
                overtimeStatus: finalOt > 0 ? 'approved' : 'none',
                isOvertimeApproved: finalOt > 0,
                isManual: true,
                manualPunch: true,
                source: 'manual_admin',
                appliedRequestId: approvedTargetReq.id,
                adminApproved: true,
                approvedBy: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || 'الإدارة العليا',
                manualApprovedAt: manualNowIso,
                decisionUpdatedAt: manualNowIso,
                decisionRevision: Math.max((Number(existingShift.decisionRevision) || 0) + 1, (Number(approvedTargetReq.decisionRevision) || 0) + 1),
                lateMinutes: 0,
                deductionMinutes: 0,
                penaltyAmount: 0,
                latePenaltyWaived: true,
                note: finalOt > 0
                  ? `بصمة معدلة ومعتمدة من الإدارة العليا (${approvedTargetReq.reason || 'بناءً على طلب مدير الفرع'}) — (أساسي: ${finalReg} س + إضافي معتمد: ${finalOt} س)`
                  : `بصمة معدلة ومعتمدة من الإدارة العليا (${approvedTargetReq.reason || 'بناءً على طلب مدير الفرع'})`,
                updatedAt: manualNowIso
              };
            }
          } else {
            savedShiftId = `shift_manual_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
            const manualNowIso = new Date().toISOString();
            updatedShifts.unshift({
              id: savedShiftId,
              employeeId: approvedTargetReq.employeeId,
              employeeCode: emp?.code || approvedTargetReq.employeeCode || '',
              employeeName: emp?.name || approvedTargetReq.employeeName || 'موظف',
              branchId: approvedTargetReq.branchId || emp?.branchId || '',
              date: punchDate,
              timeIn,
              timeOut: isCheckInOnly ? '' : timeOut,
              breakHours: bH,
              hours: calcNetTotalHrs,
              workHours: calcNetTotalHrs,
              netHours: calcNetTotalHrs,
              regularHours: regularHours,
              actualWorkedHours: calcNetTotalHrs,
              grossHours: calcGrossHrs,
              scheduledHours: schedHours,
              overtimeHours: overtimeHours,
              overtimeStatus: overtimeStatus,
              isOvertimeApproved: overtimeHours > 0,
              isManual: true,
              manualPunch: true,
              source: 'manual_admin',
              appliedRequestId: approvedTargetReq.id,
              adminApproved: true,
              approvedBy: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || 'الإدارة العليا',
              manualApprovedAt: manualNowIso,
              decisionUpdatedAt: manualNowIso,
              decisionRevision: Math.max((Number(approvedTargetReq.decisionRevision) || 0) + 1, 1),
              lateMinutes: 0,
              deductionMinutes: 0,
              penaltyAmount: 0,
              latePenaltyWaived: true,
              statusLabel: isCheckInOnly ? 'وردية نشطة (بصمة حضور معدلة)' : 'بصمة يدوية معتمدة',
              note: overtimeHours > 0
                ? `بصمة يدوية معتمدة من الإدارة العليا (${approvedTargetReq.reason || 'بناءً على طلب مدير الفرع'}) — (أساسي: ${regularHours} س + إضافي معتمد: ${overtimeHours} س)`
                : `بصمة يدوية معتمدة من الإدارة العليا (${approvedTargetReq.reason || 'بناءً على طلب مدير الفرع'})`,
              createdAt: manualNowIso,
              updatedAt: manualNowIso
            });
          }

          // 🛡️ صمام إزالة التكرار القهري (Strict Deduplication Guard):
          // ضمان وجود وردية واحدة فقط للموظف في تاريخ البصمة وحذف أي ورديات مكررة أخرى
          if (savedShiftId) {
            updatedShifts = updatedShifts.filter(s => {
              if (!s) return false;
              if (s.id === savedShiftId) return true;
              const isDuplicateSameDay = empMatch(s) && s.date === punchDate;
              return !isDuplicateSameDay;
            });
          }

          // تحديث أو إنهاء الشفت في activeShifts
          if (isCheckInOnly) {
            if (updatedActiveShifts) {
              const empIdStr = String(approvedTargetReq.employeeId);
              const empCodeStr = emp?.code ? String(emp.code) : '';
              const activeKey = updatedActiveShifts[empIdStr]
                ? empIdStr
                : (empCodeStr && updatedActiveShifts[empCodeStr] ? empCodeStr : empIdStr);
              if (updatedActiveShifts[activeKey]) {
                updatedActiveShifts[activeKey] = {
                  ...updatedActiveShifts[activeKey],
                  timeIn: timeIn,
                  startTime: `${punchDate}T${timeIn}:00`,
                  date: punchDate,
                  isModified: true
                };
              }
            }
          } else if (timeOut && approvedTargetReq.employeeId && updatedActiveShifts) {
            delete updatedActiveShifts[approvedTargetReq.employeeId];
            delete updatedActiveShifts[String(approvedTargetReq.employeeId)];
            if (emp?.code) {
              delete updatedActiveShifts[emp.code];
              delete updatedActiveShifts[String(emp.code)];
            }
          }
        });

        // Cancel any late penalties on these approved dates for this employee
        if (processedDates.length > 0) {
          updatedRequests = updatedRequests.map((r) => {
            if (
              String(r.employeeId) === String(approvedTargetReq.employeeId) &&
              processedDates.includes(r.date) &&
              (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))
            ) {
              return { ...r, status: 'cancelled', note: 'ملغي لاعتماد تعديل البصمة' };
            }
            return r;
          });
        }
      }

      // 0.2 Biometric Photo Verification Approval
      if (approvedTargetReq.type === 'biometric_verification' || approvedTargetReq.requestType === 'biometric_verification') {
        const empId = approvedTargetReq.employeeId;
        const reqDate = approvedTargetReq.date || (approvedTargetReq.createdAt ? approvedTargetReq.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
        const actionType = approvedTargetReq.targetAction || approvedTargetReq.actionType;

        // Auto-reconcile and approve any duplicate pending biometric requests for the same employee, date, and action
        updatedRequests = updatedRequests.map((r) => {
          if (
            r.id !== approvedTargetReq.id &&
            (String(r.employeeId) === String(empId) || (approvedTargetReq.employeeCode && String(r.employeeCode) === String(approvedTargetReq.employeeCode))) &&
            (r.date === reqDate || (r.createdAt && r.createdAt.slice(0, 10) === reqDate)) &&
            (r.type === 'biometric_verification' || r.requestType === 'biometric_verification' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد') &&
            (!actionType || (r.targetAction || r.actionType) === actionType) &&
            isPendingRequest(r)
          ) {
            return {
              ...r,
              status: 'approved',
              adminApproved: true,
              approvedAt: new Date().toISOString(),
              supersededBy: approvedTargetReq.id,
              note: (r.note ? r.note + ' | ' : '') + 'تم الاعتماد تلقائياً لتوثيق واعتماد البصمة المعتمدة للوردية'
            };
          }
          return r;
        });

        const reqTime = approvedTargetReq.time || (approvedTargetReq.createdAt ? approvedTargetReq.createdAt.slice(11, 16) : '');

        const reqEpoch = approvedTargetReq.epoch || (approvedTargetReq.createdAt ? new Date(approvedTargetReq.createdAt).getTime() : Date.now());

        // 1. تحديث activeShifts بدقة بالغة وفقاً لنوع الإجراء (حضور، انصراف، بدء استراحة، إنهاء استراحة)
        if (actionType === 'shift_end' || actionType === 'check_out') {
          if (updatedActiveShifts) {
            delete updatedActiveShifts[empId];
            delete updatedActiveShifts[String(empId)];
            if (approvedTargetReq.employeeCode) {
              delete updatedActiveShifts[approvedTargetReq.employeeCode];
              delete updatedActiveShifts[String(approvedTargetReq.employeeCode)];
            }
          }
        } else if (actionType === 'break_start' || actionType === 'pause_shift') {
          if (updatedActiveShifts) {
            const active = updatedActiveShifts[empId] || updatedActiveShifts[String(empId)] ||
              (approvedTargetReq.employeeCode ? updatedActiveShifts[approvedTargetReq.employeeCode] : null);
            if (active) {
              const paused = {
                ...active,
                isPaused: true,
                isOnBreak: true,
                breakStartTime: reqTime,
                pauseStartEpoch: reqEpoch,
                updatedAt: Date.now()
              };
              updatedActiveShifts[empId] = paused;
              updatedActiveShifts[String(empId)] = paused;
              if (approvedTargetReq.employeeCode) {
                updatedActiveShifts[approvedTargetReq.employeeCode] = paused;
                updatedActiveShifts[String(approvedTargetReq.employeeCode)] = paused;
              }
            }
          }
        } else if (actionType === 'break_end' || actionType === 'resume_shift') {
          if (updatedActiveShifts) {
            const active = updatedActiveShifts[empId] || updatedActiveShifts[String(empId)] ||
              (approvedTargetReq.employeeCode ? updatedActiveShifts[approvedTargetReq.employeeCode] : null);
            if (active) {
              let addedPauseMs = 0;
              if (active.pauseStartEpoch) {
                addedPauseMs = Math.max(0, reqEpoch - active.pauseStartEpoch);
              } else if (active.breakStartTime) {
                const [bH, bM] = String(active.breakStartTime).split(':').map(Number);
                const [eH, eM] = String(reqTime).split(':').map(Number);
                if (!isNaN(bH) && !isNaN(eH)) {
                  let diffM = (eH * 60 + (eM || 0)) - (bH * 60 + (bM || 0));
                  if (diffM < 0) diffM += 24 * 60;
                  addedPauseMs = diffM * 60000;
                }
              }
              const resumed = {
                ...active,
                isPaused: false,
                isOnBreak: false,
                breakStartTime: null,
                pauseStartEpoch: null,
                accumulatedPauseMs: (active.accumulatedPauseMs || 0) + addedPauseMs,
                updatedAt: Date.now()
              };
              updatedActiveShifts[empId] = resumed;
              updatedActiveShifts[String(empId)] = resumed;
              if (approvedTargetReq.employeeCode) {
                updatedActiveShifts[approvedTargetReq.employeeCode] = resumed;
                updatedActiveShifts[String(approvedTargetReq.employeeCode)] = resumed;
              }
            }
          }
        }

        updatedShifts = updatedShifts.map(s => {
          const isMatch = (s.id === approvedTargetReq.shiftId) ||
            ((String(s.employeeId) === String(empId) || (approvedTargetReq.employeeCode && String(s.employeeCode) === String(approvedTargetReq.employeeCode))) && s.date === reqDate);
          if (isMatch) {
            if (actionType === 'shift_start' || actionType === 'check_in') {
              return {
                ...s,
                statusLabel: 'حضور بالصورة (معتمد)',
                adminApproved: true,
                approvedBy: 'الإدارة العليا',
                approvedAt: new Date().toISOString(),
                photoUrl: approvedTargetReq.photoUrl || s.photoUrl,
                drivePhotoUrl: approvedTargetReq.drivePhotoUrl || s.drivePhotoUrl,
                note: (s.note ? s.note.replace('بانتظار اعتماد الإدارة', 'معتمد من الإدارة العليا') : '')
              };
            } else if (actionType === 'break_start' || actionType === 'pause_shift') {
              // 🛡️ صمام الأمان: بدء الاستراحة لا ينهي الوردية إطلاقاً ولا يحدد timeOut
              return {
                ...s,
                isPaused: true,
                isOnBreak: true,
                breakStartTime: reqTime,
                pauseStartEpoch: reqEpoch,
                statusLabel: s.isLiveActive ? 'في استراحة ☕ (معتمدة)' : s.statusLabel,
                adminApproved: true,
                approvedBy: 'الإدارة العليا',
                approvedAt: new Date().toISOString(),
                photoUrl: approvedTargetReq.photoUrl || s.photoUrl,
                drivePhotoUrl: approvedTargetReq.drivePhotoUrl || s.drivePhotoUrl,
                note: (s.note ? s.note + ' | ' : '') + `☕ بدء استراحة بالصورة في تمام ${reqTime} (معتمد من الإدارة العليا)`
              };
            } else if (actionType === 'break_end' || actionType === 'resume_shift') {
              // 🛡️ صمام الأمان: انتهاء الاستراحة يحسب ساعات البريك ويبقي الوردية نشطة ومفتوحة
              const curAccum = s.accumulatedPauseMs || 0;
              let addedPauseMs = 0;
              if (s.pauseStartEpoch) {
                addedPauseMs = Math.max(0, reqEpoch - s.pauseStartEpoch);
              } else if (s.breakStartTime) {
                const [bH, bM] = String(s.breakStartTime).split(':').map(Number);
                const [eH, eM] = String(reqTime).split(':').map(Number);
                if (!isNaN(bH) && !isNaN(eH)) {
                  let diffM = (eH * 60 + (eM || 0)) - (bH * 60 + (bM || 0));
                  if (diffM < 0) diffM += 24 * 60;
                  addedPauseMs = diffM * 60000;
                }
              }
              const totalPauseMs = curAccum + addedPauseMs;
              const trackedBreakHours = Math.round((totalPauseMs / 3600000) * 100) / 100;
              return {
                ...s,
                isPaused: false,
                isOnBreak: false,
                breakStartTime: null,
                pauseStartEpoch: null,
                accumulatedPauseMs: totalPauseMs,
                breakHours: trackedBreakHours,
                statusLabel: s.isLiveActive ? 'حضور حي ⚡ (تم استئناف العمل)' : s.statusLabel,
                adminApproved: true,
                approvedBy: 'الإدارة العليا',
                approvedAt: new Date().toISOString(),
                photoUrl: approvedTargetReq.photoUrl || s.photoUrl,
                drivePhotoUrl: approvedTargetReq.drivePhotoUrl || s.drivePhotoUrl,
                note: (s.note ? s.note + ' | ' : '') + `⏱️ انتهاء استراحة بالصورة وعودة للعمل في تمام ${reqTime} (مدة البريك: ${Math.round(addedPauseMs / 60000)} د - معتمد من الإدارة العليا)`
              };
            } else if (actionType === 'shift_end' || actionType === 'check_out') {
              // shift_end: calculate hours and finalize timeOut and status
              const timeInVal = s.timeIn || s.startTime || '09:00';
              const timeOutVal = reqTime || (s.timeOut && s.timeOut !== '—' ? s.timeOut : '17:00');
              let calcHours = s.hours || 0;
              let actualWorked = s.actualWorkedHours || 0;
              let netHoursVal = s.netHours || 0;
              let regularHoursVal = s.regularHours || 0;

              if (timeInVal && timeOutVal && timeOutVal !== '—') {
                const [sH, sM] = String(timeInVal).split(':').map(Number);
                const [eH, eM] = String(timeOutVal).split(':').map(Number);
                if (!isNaN(sH) && !isNaN(eH)) {
                  let diffM = (eH * 60 + (eM || 0)) - (sH * 60 + (sM || 0));
                  if (diffM < 0) diffM += 24 * 60;
                  const bH = parseFloat(s.breakHours) || 0;
                  const netMins = Math.max(0, diffM - Math.round(bH * 60));
                  const hoursDecimal = Math.round((netMins / 60) * 100) / 100;
                  calcHours = hoursDecimal;
                  actualWorked = hoursDecimal;
                  netHoursVal = hoursDecimal;
                  regularHoursVal = hoursDecimal;
                }
              }

              return {
                ...s,
                timeOut: timeOutVal,
                endTime: timeOutVal,
                hours: calcHours,
                actualWorkedHours: actualWorked,
                netHours: netHoursVal,
                regularHours: regularHoursVal,
                status: 'completed',
                isLiveActive: false,
                statusLabel: 'انصراف بالصورة (معتمد)',
                adminApproved: true,
                approvedBy: 'الإدارة العليا',
                approvedAt: new Date().toISOString(),
                photoUrl: approvedTargetReq.photoUrl || s.photoUrl,
                drivePhotoUrl: approvedTargetReq.drivePhotoUrl || s.drivePhotoUrl,
                note: (s.note && s.note.includes('انصراف بالصورة'))
                  ? s.note.replace('بانتظار اعتماد الإدارة', 'معتمد من الإدارة العليا')
                  : `تسجيل انصراف بالصورة في تمام ${timeOutVal} - الساعات: ${calcHours} س (معتمد من الإدارة العليا)`
              };
            }
          }
          return s;
        });
      }

      // 0.25 Device Punch Mapping Approval ("تعديل بصمه جهاز البصمه" - الكشف الذكي)
      if (approvedTargetReq.type === 'device_punch_mapping' || approvedTargetReq.type === 'تعديل بصمه جهاز البصمه' || approvedTargetReq.type === 'تعديل بصمة جهاز البصمة') {
        const selectedEmpId = approvedTargetReq.selectedEmployeeId || approvedTargetReq.suggestedEmployeeId || approvedTargetReq.employeeId;
        const targetEmp = updatedEmployees.find(e => String(e.id) === String(selectedEmpId) || (approvedTargetReq.employeeCode && String(e.code) === String(approvedTargetReq.employeeCode)));
        const resolvedEmpId = targetEmp ? targetEmp.id : selectedEmpId;
        const resolvedEmpName = targetEmp ? targetEmp.name : (approvedTargetReq.suggestedEmployeeName || 'الموظف');
        const resolvedEmpCode = targetEmp ? targetEmp.code : (approvedTargetReq.suggestedEmployeeCode || '');
        const pin = String(approvedTargetReq.devicePin || approvedTargetReq.pin || '');
        const branchId = approvedTargetReq.branchId || targetEmp?.branchId || '';
        const branchName = approvedTargetReq.branchName || targetEmp?.branchName || 'الفرع';
        const punchDate = approvedTargetReq.date || new Date().toISOString().slice(0, 10);
        const punchTime = approvedTargetReq.time || '12:00';
        const actionType = approvedTargetReq.actionType || 'auto';
        const serial = approvedTargetReq.deviceSerial || approvedTargetReq.deviceId || '';

        // 1. ربط الـ PIN بالموظف في بيانات الموظفين
        if (targetEmp && pin) {
          updatedEmployees = updatedEmployees.map(e => {
            if (String(e.id) === String(resolvedEmpId)) {
              return {
                ...e,
                biometricPin: pin,
                devicePin: pin,
                branchPins: {
                  ...(e.branchPins || {}),
                  [branchId || 'default']: pin
                }
              };
            }
            return e;
          });
        }

        // 2. تطبيق البصمة على الوردية
        const active = updatedActiveShifts ? (updatedActiveShifts[resolvedEmpId] || updatedActiveShifts[String(resolvedEmpId)] || (resolvedEmpCode ? updatedActiveShifts[resolvedEmpCode] : null)) : null;

        if (active && (actionType === 'shift_end' || actionType === 'auto')) {
          // إغلاق الوردية المفتوحة (انصراف)
          const timeInVal = active.timeIn || '09:00';
          const [sH, sM] = String(timeInVal).split(':').map(Number);
          const [eH, eM] = String(punchTime).split(':').map(Number);
          let diffM = (eH * 60 + (eM || 0)) - (sH * 60 + (sM || 0));
          if (diffM < 0) diffM += 24 * 60;
          const breakHoursVal = parseFloat(active.breakHours || 0);
          const netM = Math.max(0, diffM - Math.round(breakHoursVal * 60));
          const netHoursVal = Math.round((netM / 60) * 100) / 100;

          if (updatedActiveShifts) {
            delete updatedActiveShifts[resolvedEmpId];
            delete updatedActiveShifts[String(resolvedEmpId)];
            if (resolvedEmpCode) {
              delete updatedActiveShifts[resolvedEmpCode];
              delete updatedActiveShifts[String(resolvedEmpCode)];
            }
          }

          let matchedShift = false;
          updatedShifts = updatedShifts.map(s => {
            if ((s.id === active.shiftId) || (String(s.employeeId) === String(resolvedEmpId) && s.date === punchDate && (s.isLiveActive || !s.timeOut || s.timeOut === '—'))) {
              matchedShift = true;
              return {
                ...s,
                timeOut: punchTime,
                endTime: punchTime,
                hours: netHoursVal,
                actualWorkedHours: netHoursVal,
                netHours: netHoursVal,
                regularHours: Math.min(netHoursVal, 8),
                overtimeHours: Math.max(0, Math.round((netHoursVal - 8) * 100) / 100),
                status: 'completed',
                isLiveActive: false,
                statusLabel: 'انصراف ماكينة (معتمد عبر تعديل البصمة)',
                note: (s.note ? s.note + ' | ' : '') + `📟 تم تسجيل الانصراف ${punchTime} وربط PIN (${pin}) بالموظف تلقائياً (معتمد من الإدارة العليا)`,
                adminApproved: true,
                approvedBy: 'الإدارة العليا',
                approvedAt: new Date().toISOString()
              };
            }
            return s;
          });
        } else if (!active && (actionType === 'shift_start' || actionType === 'auto')) {
          // تسجيل حضور جديد
          const newShift = {
            id: `shift_${resolvedEmpId}_${Date.now()}`,
            employeeId: resolvedEmpId,
            employeeCode: resolvedEmpCode || '',
            employeeName: resolvedEmpName || '',
            date: punchDate,
            timeIn: punchTime,
            startTime: punchTime,
            timeOut: '—',
            endTime: '—',
            branchId: branchId || '',
            branchName: branchName || '',
            source: 'biometric_device',
            verifyType: approvedTargetReq.verifyType || 'FINGERPRINT',
            status: 'active',
            isLiveActive: true,
            statusLabel: 'حضور ماكينة (معتمد عبر تعديل البصمة)',
            note: `📟 تم تسجيل الحضور ${punchTime} وربط PIN (${pin}) بالموظف تلقائياً (معتمد من الإدارة العليا)`,
            createdAt: new Date().toISOString(),
            startEpoch: Date.now(),
            adminApproved: true,
            approvedBy: 'الإدارة العليا',
            approvedAt: new Date().toISOString()
          };
          updatedShifts.unshift(newShift);
          if (updatedActiveShifts) {
            updatedActiveShifts[resolvedEmpId] = {
              date: punchDate,
              timeIn: punchTime,
              shiftId: newShift.id,
              branchId: branchId || '',
              branchName: branchName || '',
              startEpoch: Date.now(),
              updatedAt: Date.now()
            };
          }
        }

        // 3. تحديث بيانات الطلب نفسه
        approvedTargetReq.matchedEmployeeId = resolvedEmpId;
        approvedTargetReq.matchedEmployeeName = resolvedEmpName;
        approvedTargetReq.matchedEmployeeCode = resolvedEmpCode;
        approvedTargetReq.adminNotes = `تم ربط رقم مستخدم الماكينة (PIN: ${pin}) بالموظف ${resolvedEmpName} وتطبيق البصمة على سجل الحضور فورياً.`;

        // 4. استدعاء خلفي لخادم الباك إند لتسجيل البروفايل وتحديث البصمات الخام
        try {
          fetch('/api/biometric/map-device-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              devicePin: pin,
              employeeId: resolvedEmpId,
              employeeName: resolvedEmpName,
              branchId: branchId,
              serial: serial,
              rawPunchId: approvedTargetReq.rawPunchId
            })
          }).catch(e => console.warn('[Map PIN Fetch Warn]:', e.message));
        } catch (_) { }
      }

      // ── Penalty, Early Exit, Disciplinary Violation, & Branch Adjustment Approval ──
      const isPenaltyType =
        approvedTargetReq.type === 'penalty' ||
        approvedTargetReq.type === 'early_exit' ||
        approvedTargetReq.type === 'disciplinary_penalty' ||
        approvedTargetReq.subType === 'disciplinary_penalty' ||
        approvedTargetReq.type === 'violation' ||
        approvedTargetReq.type === 'deduction' ||
        String(approvedTargetReq.id || '').startsWith('disc_') ||
        String(approvedTargetReq.id || '').startsWith('req_adj_');

      if (isPenaltyType) {
        const emp = (state.employees || []).find((e) => e && String(e.id) === String(approvedTargetReq.employeeId));
        const unitType = normalizeAdjustmentUnitType(approvedTargetReq);
        const unitValue = resolveAdjustmentUnitValue(approvedTargetReq, unitType);
        const breakdown = computeAdjustmentMonetaryBreakdown({
          emp,
          employeeId: approvedTargetReq.employeeId,
          branchId: approvedTargetReq.targetBranchId || approvedTargetReq.branchId,
          date: approvedTargetReq.date || approvedTargetReq.startDate,
          unitType,
          unitValue,
          explicitAmount: unitType === 'fixed' ? (approvedTargetReq.amount ?? approvedTargetReq.penaltyAmount ?? unitValue) : null,
          state
        });
        const amount = breakdown.amount;

        if (amount > 0) {
          approvedTargetReq.amount = amount;
          approvedTargetReq.unitType = breakdown.unitType;
          approvedTargetReq.unitValue = breakdown.unitValue;
          const ruleTitle = approvedTargetReq.ruleTitle || approvedTargetReq.violationTitle || approvedTargetReq.reason || approvedTargetReq.details || 'مخالفة لائحية';
          const actionName = approvedTargetReq.actionTitle || approvedTargetReq.penaltyAction || 'خصم من الراتب';
          const isDisciplinaryPen = approvedTargetReq.type === 'disciplinary_penalty' || approvedTargetReq.subType === 'disciplinary_penalty' || String(approvedTargetReq.id || '').startsWith('disc_');
          const penaltyDesc = isDisciplinaryPen
            ? `خصم جزاء تأديبي لائحى: ${ruleTitle} (${actionName} - ${amount} ج.م)`
            : buildAdjustmentPayrollDescription({
              kind: 'penalty',
              unitType: breakdown.unitType,
              unitValue: breakdown.unitValue,
              amount,
              reason: approvedTargetReq.reason || approvedTargetReq.details || ruleTitle
            });
          const reqDate = approvedTargetReq.date || approvedTargetReq.startDate || (approvedTargetReq.createdAt ? approvedTargetReq.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10));

          const existingAdjIdx = updatedAdjustments.findIndex(a => a.requestId === approvedTargetReq.id || a.id === `adj_pen_${approvedTargetReq.id}` || a.id === `adj_disc_${approvedTargetReq.id}`);
          const newAdj = {
            id: existingAdjIdx >= 0 ? updatedAdjustments[existingAdjIdx].id : `adj_pen_${approvedTargetReq.id || Date.now()}`,
            requestId: approvedTargetReq.id,
            employeeId: approvedTargetReq.employeeId,
            employeeName: emp?.name || approvedTargetReq.employeeName,
            employeeCode: emp?.code || approvedTargetReq.employeeCode,
            branchId: approvedTargetReq.targetBranchId || approvedTargetReq.branchId || emp?.branchId || null,
            branchName: breakdown.branchName || approvedTargetReq.branchName || '',
            type: 'deduction',
            subType: isDisciplinaryPen ? 'disciplinary_penalty' : 'manual_penalty',
            unitType: breakdown.unitType,
            unitValue: breakdown.unitValue,
            daysCount: breakdown.unitType === 'days' ? breakdown.unitValue : undefined,
            hoursCount: breakdown.unitType === 'hours' ? breakdown.unitValue : undefined,
            hideFinancialEquivalentFromBranch: breakdown.unitType !== 'fixed' || Boolean(approvedTargetReq.hideFinancialEquivalentFromBranch),
            amount,
            description: penaltyDesc,
            notes: approvedTargetReq.adminNotes ? `${penaltyDesc} (${approvedTargetReq.adminNotes})` : penaltyDesc,
            reason: approvedTargetReq.reason || approvedTargetReq.details || penaltyDesc,
            date: reqDate,
            modifiedByAdmin: Boolean(approvedTargetReq.modifiedByAdmin),
            createdAt: (existingAdjIdx >= 0 ? updatedAdjustments[existingAdjIdx].createdAt : null) || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };

          if (existingAdjIdx >= 0) {
            updatedAdjustments[existingAdjIdx] = { ...updatedAdjustments[existingAdjIdx], ...newAdj };
          } else {
            updatedAdjustments.unshift(newAdj);
          }

          // مزامنة فورية لسجل البصمات والورديات وإزالة نص "قيد الاعتماد"
          updatedShifts = updatedShifts.map((s) => {
            if (String(s.employeeId) === String(approvedTargetReq.employeeId) && s.date === reqDate) {
              const cleanExistingNotes = (s.notes || s.note || '')
                .replace(/⚠️?\s*جزاء\s*قيد الاعتماد/g, '')
                .replace(/قيد الاعتماد/g, '')
                .trim();
              const newPenaltyNote = cleanExistingNotes
                ? `${cleanExistingNotes} | ⚖️ ${penaltyDesc}`
                : `⚖️ ${penaltyDesc}`;
              return {
                ...s,
                penaltyStatus: 'approved',
                note: newPenaltyNote,
                notes: newPenaltyNote
              };
            }
            return s;
          });
        }
      }

      if (approvedTargetReq.type === 'bonus') {
        const emp = (state.employees || []).find((e) => e && String(e.id) === String(approvedTargetReq.employeeId));
        const unitType = normalizeAdjustmentUnitType(approvedTargetReq);
        const unitValue = resolveAdjustmentUnitValue(approvedTargetReq, unitType);
        const breakdown = computeAdjustmentMonetaryBreakdown({
          emp,
          employeeId: approvedTargetReq.employeeId,
          branchId: approvedTargetReq.targetBranchId || approvedTargetReq.branchId,
          date: approvedTargetReq.date || approvedTargetReq.startDate,
          unitType,
          unitValue,
          explicitAmount: unitType === 'fixed' ? (approvedTargetReq.amount ?? unitValue) : null,
          state
        });
        const amount = breakdown.amount;
        approvedTargetReq.amount = amount;
        approvedTargetReq.unitType = breakdown.unitType;
        approvedTargetReq.unitValue = breakdown.unitValue;

        const reqDate = approvedTargetReq.date || approvedTargetReq.startDate || (approvedTargetReq.createdAt ? approvedTargetReq.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
        const bonusDesc = buildAdjustmentPayrollDescription({
          kind: 'bonus',
          unitType: breakdown.unitType,
          unitValue: breakdown.unitValue,
          amount,
          reason: approvedTargetReq.reason || approvedTargetReq.details || 'مكافأة معتمدة من الإدارة العليا'
        });
        const existingAdjIdx = updatedAdjustments.findIndex(a => a.requestId === approvedTargetReq.id || a.id === `adj_bonus_${approvedTargetReq.id}`);
        const newBonusAdj = {
          id: existingAdjIdx >= 0 ? updatedAdjustments[existingAdjIdx].id : `adj_bonus_${approvedTargetReq.id || Date.now()}`,
          requestId: approvedTargetReq.id,
          employeeId: approvedTargetReq.employeeId,
          employeeName: emp?.name || approvedTargetReq.employeeName,
          employeeCode: emp?.code || approvedTargetReq.employeeCode,
          branchId: approvedTargetReq.targetBranchId || approvedTargetReq.branchId || emp?.branchId || null,
          branchName: breakdown.branchName || approvedTargetReq.branchName || '',
          type: 'bonus',
          subType: 'bonus',
          unitType: breakdown.unitType,
          unitValue: breakdown.unitValue,
          daysCount: breakdown.unitType === 'days' ? breakdown.unitValue : undefined,
          hoursCount: breakdown.unitType === 'hours' ? breakdown.unitValue : undefined,
          hideFinancialEquivalentFromBranch: breakdown.unitType !== 'fixed' || Boolean(approvedTargetReq.hideFinancialEquivalentFromBranch),
          amount,
          description: bonusDesc,
          notes: approvedTargetReq.adminNotes ? `${bonusDesc} (${approvedTargetReq.adminNotes})` : bonusDesc,
          reason: approvedTargetReq.reason || approvedTargetReq.details || bonusDesc,
          date: reqDate,
          modifiedByAdmin: Boolean(approvedTargetReq.modifiedByAdmin),
          createdAt: (existingAdjIdx >= 0 ? updatedAdjustments[existingAdjIdx].createdAt : null) || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        if (existingAdjIdx >= 0) {
          updatedAdjustments[existingAdjIdx] = { ...updatedAdjustments[existingAdjIdx], ...newBonusAdj };
        } else {
          updatedAdjustments.unshift(newBonusAdj);
        }
      }

      let updatedLoans = [...(state.loans || [])];
      if (approvedTargetReq.type === 'loan' || approvedTargetReq.type === 'advance' || approvedTargetReq.type === 'meds' || approvedTargetReq.type === 'credit_medicine') {
        const totalAmount = parseFloat(approvedTargetReq.amount || approvedTargetReq.totalAmount) || 0;
        const monthsCount = parseInt(approvedTargetReq.monthsCount || approvedTargetReq.installmentsCount || approvedTargetReq.installments, 10) || 1;
        const monthlyInstallment = parseFloat(approvedTargetReq.monthlyDeduction || approvedTargetReq.installmentAmount) || (monthsCount > 1 ? Math.ceil(totalAmount / monthsCount) : totalAmount);

        const isMeds = approvedTargetReq.type === 'meds' || approvedTargetReq.type === 'credit_medicine';
        const isInstallment = approvedTargetReq.loanType === 'installment' || approvedTargetReq.loanType === 'installments' || monthsCount > 1;
        const loanBaseDate = approvedTargetReq.date || (approvedTargetReq.createdAt ? approvedTargetReq.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
        const resolvedDueMonth = approvedTargetReq.dueMonth || approvedTargetReq.firstInstallmentMonth || approvedTargetReq.startMonth || getPayrollMonthForDate(loanBaseDate, state.orgSettings || {});

        const baseApprovedLoanObj = {
          id: approvedTargetReq.id,
          employeeId: approvedTargetReq.employeeId,
          employeeCode: approvedTargetReq.employeeCode,
          employeeName: approvedTargetReq.employeeName,
          type: isMeds ? 'meds' : 'loan',
          loanType: isInstallment ? 'installment' : 'monthly',
          amount: totalAmount,
          totalAmount: totalAmount,
          paidAmount: parseFloat(approvedTargetReq.paidAmount) || 0,
          monthlyDeduction: monthlyInstallment,
          installmentAmount: monthlyInstallment,
          installmentsCount: monthsCount,
          monthsCount: monthsCount,
          dueMonth: resolvedDueMonth,
          startMonth: resolvedDueMonth,
          firstInstallmentMonth: isInstallment ? resolvedDueMonth : null,
          medicines: approvedTargetReq.medicines || approvedTargetReq.medsItems || approvedTargetReq.items || [],
          medsItems: approvedTargetReq.medicines || approvedTargetReq.medsItems || approvedTargetReq.items || [],
          notes: approvedTargetReq.reason || approvedTargetReq.details || approvedTargetReq.adminNotes || (isMeds ? 'مشتريات أدوية آجل معتمدة' : 'سلفة مالية معتمدة'),
          date: loanBaseDate,
          status: 'approved',
          adminApproved: true,
          approvedAt: new Date().toISOString()
        };
        const normSched = normalizeLoanSchedule(baseApprovedLoanObj, state.orgSettings || {});
        const approvedLoanObj = {
          ...baseApprovedLoanObj,
          scheduleSource: 'explicit',
          installmentSchedule: normSched.schedule
        };
        approvedTargetReq.dueMonth = resolvedDueMonth;
        approvedTargetReq.startMonth = resolvedDueMonth;
        approvedTargetReq.firstInstallmentMonth = isInstallment ? resolvedDueMonth : null;
        approvedTargetReq.installmentSchedule = normSched.schedule;

        const lIdx = updatedLoans.findIndex((l) => String(l.id) === String(approvedTargetReq.id));
        if (lIdx >= 0) {
          updatedLoans[lIdx] = { ...updatedLoans[lIdx], ...approvedLoanObj };
        } else {
          updatedLoans.unshift(approvedLoanObj);
        }
      }

      if (approvedTargetReq.type === 'swap' || approvedTargetReq.type === 'shift_swap' || approvedTargetReq.type === 'shift_edit') {
        updatedRosters = applyShiftSwapToRosters(approvedTargetReq, updatedRosters, state.employees || []);
      }

      let updatedPermRequests = [...(state.permissionRequests || [])];
      if (approvedTargetReq.type === 'permission' || approvedTargetReq.type === 'إذن' || approvedTargetReq.type === 'late_permission' || approvedTargetReq.type === 'early_leave' || approvedTargetReq.permType === 'late' || approvedTargetReq.permType === 'early' || approvedTargetReq.type === 'permission_request') {
        const permDate = approvedTargetReq.date || approvedTargetReq.startDate;
        const pIdx = updatedPermRequests.findIndex(p => p.id === approvedTargetReq.id || (String(p.employeeId) === String(approvedTargetReq.employeeId) && p.date === permDate));
        const approvedPermObj = {
          ...approvedTargetReq,
          status: 'approved',
          adminApproved: true,
          approvedAt: approvedTargetReq.approvedAt || nowIso
        };
        if (pIdx >= 0) {
          updatedPermRequests[pIdx] = { ...updatedPermRequests[pIdx], ...approvedPermObj };
        } else {
          updatedPermRequests.unshift(approvedPermObj);
        }

        updatedShifts = applyApprovedPermissionsToShifts({
          ...state,
          requests: updatedRequests,
          permissionRequests: updatedPermRequests,
          shifts: updatedShifts
        });

        // Cancel any late penalties on this date and employee
        updatedRequests = updatedRequests.map((r) => {
          if (
            String(r.employeeId) === String(approvedTargetReq.employeeId) &&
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

        // Remove adjustments linked to late penalties on this date
        updatedAdjustments = updatedAdjustments.filter((a) => {
          if (
            String(a.employeeId) === String(approvedTargetReq.employeeId) &&
            a.date === permDate &&
            (a.type === 'penalty' || a.type === 'deduction' || String(a.id).startsWith('adj_pen_') || String(a.id).startsWith('adj_disc_'))
          ) {
            return false;
          }
          return true;
        });
      }

      const isRosterReq = ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit', 'assign_roster'].includes(approvedTargetReq.type) || approvedTargetReq.requestType === 'roster_update';
      if (isRosterReq) {
        const targetEmp = (state.employees || []).find(e =>
          e && (String(e.id) === String(approvedTargetReq.employeeId) || (approvedTargetReq.employeeCode && String(e.code) === String(approvedTargetReq.employeeCode)))
        );
        const targetBStr = approvedTargetReq.branchId ? String(approvedTargetReq.branchId) : (targetEmp?.branchId ? String(targetEmp.branchId) : '');
        const targetBName = approvedTargetReq.branchName || (state.branches?.find(b => String(b.id) === targetBStr)?.name) || '';
        const candidateSchedules = [
          approvedTargetReq.newSchedule,
          approvedTargetReq.schedule,
          approvedTargetReq.requestedSchedule,
          approvedTargetReq.details?.schedule,
          approvedTargetReq.roster?.schedule
        ].filter(s => s && typeof s === 'object' && Object.keys(s).length > 0);

        let bestSchedule = candidateSchedules[0] || null;
        for (const cand of candidateSchedules) {
          const candIsoCount = Object.keys(cand).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).length;
          const bestIsoCount = bestSchedule ? Object.keys(bestSchedule).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).length : 0;
          if (candIsoCount > bestIsoCount || (candIsoCount === bestIsoCount && Object.keys(cand).length > Object.keys(bestSchedule).length)) {
            bestSchedule = cand;
          }
        }

        const targetMonthNorm = (approvedTargetReq.month || approvedTargetReq.cycleMonth || (approvedTargetReq.fromDate ? String(approvedTargetReq.fromDate).slice(0, 7) : new Date().toISOString().slice(0, 7))).slice(0, 7);
        const rawHireDate = targetEmp?.hireDate || targetEmp?.hiring_date || targetEmp?.contractStartDate;
        const normalizedSch = projectRosterToMonth(bestSchedule, targetMonthNorm || approvedTargetReq.fromDate, {
          branchId: targetBStr || null,
          branchName: targetBName,
          hireDate: rawHireDate,
          orgSettings: state.orgSettings
        }) || normalizeSchedule(bestSchedule);

        if (normalizedSch && Object.keys(normalizedSch).length > 0) {
          const rosterDocId = approvedTargetReq.id ? (String(approvedTargetReq.id).startsWith('roster_') ? String(approvedTargetReq.id) : `roster_${approvedTargetReq.id}`) : `roster_${Date.now()}`;
          const activeRosterObj = {
            id: rosterDocId,
            employeeId: approvedTargetReq.employeeId || targetEmp?.id,
            employeeCode: approvedTargetReq.employeeCode || targetEmp?.code || '',
            employeeName: approvedTargetReq.employeeName || targetEmp?.name || '',
            branchId: targetBStr || null,
            branchName: targetBName,
            month: targetMonthNorm,
            fromDate: approvedTargetReq.fromDate,
            toDate: approvedTargetReq.toDate,
            schedule: normalizedSch,
            status: 'approved',
            adminApproved: true,
            branchApproved: true,
            approvedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };

          // إزالة أي وثائق روستر سابقة لنفس الموظف لنفس الشهر ونفس الفرع لمنع التضارب، مع الحفاظ التام على فروع الموظف المتعدد الفروع
          const isMultiBranchEmp = Array.isArray(targetEmp?.branchesDetails) && targetEmp.branchesDetails.length > 1;
          updatedRosters = updatedRosters.filter((ros) => {
            if (!ros) return false;
            const isSameId = String(ros.id) === String(approvedTargetReq.id) || String(ros.id) === String(rosterDocId);
            const empMatch = (
              String(ros.employeeId) === String(approvedTargetReq.employeeId) ||
              String(ros.employeeId) === String(targetEmp?.id) ||
              (targetEmp?.code && String(ros.employeeCode) === String(targetEmp.code)) ||
              (approvedTargetReq.employeeCode && String(ros.employeeCode) === String(approvedTargetReq.employeeCode))
            );
            if (!empMatch && !isSameId) return true;
            const rMonthNorm = ros.month ? String(ros.month).slice(0, 7) : null;
            const isSameMonth = !rMonthNorm || !targetMonthNorm || rMonthNorm === targetMonthNorm;

            if (isMultiBranchEmp && targetBStr && ros.branchId && String(ros.branchId) !== String(targetBStr)) {
              // الحفاظ على جداول الفروع الأخرى للموظف متعدد الفروع
              return true;
            }

            return !(isSameMonth || isSameId);
          });

          updatedRosters = [activeRosterObj, ...updatedRosters];

          // 🌟 إعادة احتساب الورديات وتسوية الخصومات والجزاءات تلقائياً عند اعتماد الجدول
          try {
            const empIdToReconcile = approvedTargetReq.employeeId || targetEmp?.id;
            if (empIdToReconcile) {
              const reconRes = reconcileEmployeeScheduleOrPunchChange({
                employeeId: empIdToReconcile,
                state: {
                  ...state,
                  rosters: updatedRosters,
                  requests: updatedRequests,
                  shifts: updatedShifts,
                  lateIncidents: updatedLateIncidents
                },
                options: { reason: 'اعتماد وتعديل الجدول الشهري' }
              });
              if (reconRes?.updatedState) {
                if (reconRes.updatedState.shifts) updatedShifts = reconRes.updatedState.shifts;
                if (reconRes.updatedState.lateIncidents) updatedLateIncidents = reconRes.updatedState.lateIncidents;
                if (reconRes.updatedState.requests) updatedRequests = reconRes.updatedState.requests;
              }
            }
          } catch (reconErr) {
            console.warn('Reconcile after roster approval error in RequestsModule:', reconErr);
          }
        }
      }

      // Shift Adjustment Approval: Update Roster, Waive Penalties and Clear Late Deductions
      if (approvedTargetReq.type === 'shift_adjustment') {
        const targetEmp = (state.employees || []).find(e => String(e.id) === String(approvedTargetReq.employeeId));
        const datesToAdjust = Array.isArray(approvedTargetReq.dates) && approvedTargetReq.dates.length > 0
          ? approvedTargetReq.dates
          : (approvedTargetReq.date ? [approvedTargetReq.date] : []);

        const normalizedSch = normalizeSchedule(approvedTargetReq.schedule || approvedTargetReq.newSchedule);
        const targetMonth = approvedTargetReq.month || (datesToAdjust[0] ? datesToAdjust[0].slice(0, 7) : new Date().toISOString().slice(0, 7));

        if (normalizedSch && Object.keys(normalizedSch).length > 0) {
          const existingRosterIdx = updatedRosters.findIndex(
            (ros) => String(ros.employeeId) === String(approvedTargetReq.employeeId) &&
              (ros.month === targetMonth || !ros.month)
          );

          if (existingRosterIdx >= 0) {
            updatedRosters[existingRosterIdx] = {
              ...updatedRosters[existingRosterIdx],
              schedule: {
                ...(updatedRosters[existingRosterIdx].schedule || {}),
                ...normalizedSch
              },
              updatedAt: new Date().toISOString()
            };
          } else {
            updatedRosters.unshift({
              id: `roster_${Date.now()}`,
              employeeId: approvedTargetReq.employeeId,
              branchId: targetEmp?.branchId || approvedTargetReq.branchId || null,
              month: targetMonth,
              schedule: normalizedSch,
              status: 'approved',
              approvedAt: new Date().toISOString()
            });
          }
        }

        // Cancel any late penalties on these dates for this employee
        updatedRequests = updatedRequests.map((r) => {
          if (
            String(r.employeeId) === String(approvedTargetReq.employeeId) &&
            datesToAdjust.includes(r.date) &&
            (r.subType === 'lateness' || r.type === 'late_penalty' || String(r.id).startsWith('req_late_inc_'))
          ) {
            return {
              ...r,
              status: 'cancelled',
              isCancelled: true,
              amount: 0,
              deductionMinutes: 0,
              actionType: 'grace',
              cancellationReason: `تم إلغاء الجزاء تلقائياً لاعتماد تعديل الشيفت (${approvedTargetReq.id || ''})`
            };
          }
          return r;
        });

        // Remove adjustments linked to penalties on these dates
        updatedAdjustments = updatedAdjustments.filter((a) => {
          if (
            String(a.employeeId) === String(approvedTargetReq.employeeId) &&
            datesToAdjust.includes(a.date) &&
            (a.type === 'penalty' || a.type === 'deduction' || String(a.id).startsWith('adj_pen_') || String(a.id).startsWith('adj_disc_'))
          ) {
            return false;
          }
          return true;
        });
      }

      // Comp-Off Grant Approval: Credit employee's compOffBalance
      if (approvedTargetReq.type === 'comp_off_grant') {
        const creditDays = parseFloat(approvedTargetReq.daysCount || approvedTargetReq.compOffDays || 1) || 1;
        updatedEmployees = updatedEmployees.map((e) => {
          if (e && String(e.id) === String(approvedTargetReq.employeeId)) {
            const curBal = parseFloat(e.compOffBalance || 0);
            return {
              ...e,
              compOffBalance: curBal + creditDays
            };
          }
          return e;
        });
      }

      // Emergency Cover Approval: Assign candidate to roster on that date + credit surge allowance + dispatch biometrics
      if (approvedTargetReq.type === 'emergency_cover') {
        const coveredEmpId = approvedTargetReq.candidateEmpId || approvedTargetReq.employeeId;
        const targetDate = approvedTargetReq.date || approvedTargetReq.targetDate;
        const targetMonth = approvedTargetReq.month || (targetDate ? targetDate.slice(0, 7) : new Date().toISOString().slice(0, 7));
        const targetBranchId = approvedTargetReq.branchId;
        const targetBranchName = approvedTargetReq.branchName;
        const startTime = approvedTargetReq.startTime || '09:00';
        const endTime = approvedTargetReq.endTime || '17:00';

        if (coveredEmpId && targetDate) {
          const singleDaySch = {
            [targetDate]: {
              start: startTime,
              end: endTime,
              isOff: false,
              branchId: targetBranchId,
              branchName: targetBranchName,
              isEmergencyCover: true,
              surgeAllowance: parseFloat(approvedTargetReq.surgeAllowance) || 0
            }
          };

          const existingRosterIdx = updatedRosters.findIndex(
            (ros) => String(ros.employeeId) === String(coveredEmpId) &&
              (ros.month === targetMonth || !ros.month)
          );

          if (existingRosterIdx >= 0) {
            updatedRosters[existingRosterIdx] = {
              ...updatedRosters[existingRosterIdx],
              schedule: {
                ...(updatedRosters[existingRosterIdx].schedule || {}),
                ...singleDaySch
              },
              updatedAt: new Date().toISOString()
            };
          } else {
            updatedRosters.unshift({
              id: `roster_${Date.now()}_cov`,
              employeeId: coveredEmpId,
              branchId: targetBranchId || null,
              month: targetMonth,
              schedule: singleDaySch,
              status: 'approved',
              approvedAt: new Date().toISOString()
            });
          }

          // If surge allowance incentive exists, credit as bonus adjustment
          const surgeAmt = parseFloat(approvedTargetReq.surgeAllowance);
          if (surgeAmt > 0) {
            const surgeAdjId = `adj_surge_${approvedTargetReq.id || Date.now()}`;
            const existingAdj = updatedAdjustments.find(a => a.id === surgeAdjId);
            if (!existingAdj) {
              updatedAdjustments.unshift({
                id: surgeAdjId,
                employeeId: coveredEmpId,
                type: 'bonus',
                amount: surgeAmt,
                reason: `بدل طوارئ وتغطية فورية لفرع ${targetBranchName || targetBranchId} في ${targetDate}`,
                date: targetDate,
                month: targetMonth,
                status: 'approved',
                approvedAt: new Date().toISOString()
              });
            }
          }

          // Pre-emptive biometric template push to branch device
          try {
            const targetDevs = (state.biometricDevices || []).filter(d =>
              d.branchId && String(d.branchId) === String(targetBranchId) && d.serial_number
            );
            if (targetDevs.length > 0) {
              const matchedEmp = (state.employees || []).find(e => String(e.id) === String(coveredEmpId));
              const empPin = matchedEmp?.biometric_pin || matchedEmp?.nationalId || matchedEmp?.code || coveredEmpId;
              const pushPayload = {
                deviceSerials: targetDevs.map(d => d.serial_number),
                users: [{
                  pin: String(empPin),
                  name: matchedEmp?.name || approvedTargetReq.candidateName || 'موظف طوارئ',
                  privilege: 0
                }]
              };
              if (window?.apiClient?.post) {
                window.apiClient.post('/api/biometrics/dispatch-users', pushPayload).catch(() => { });
              } else {
                fetch('/api/biometrics/dispatch-users', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(pushPayload)
                }).catch(() => { });
              }
            }
          } catch (_) { }
        }
      }

      // Schedule Deviation Approval: Update shift, update monthly roster, and waive late penalties
      if (approvedTargetReq.type === 'schedule_deviation' || approvedTargetReq.type === 'عدم الالتزام بالجدول' || approvedTargetReq.type === 'deviation') {
        const actHours = parseFloat(approvedTargetReq.actualWorkedHours) || 0;
        const profHours = parseFloat(approvedTargetReq.profileHours) || 8;
        const otHours = Math.max(0, Math.round((actHours - profHours) * 100) / 100);
        const regHours = Math.min(actHours, profHours);

        updatedShifts = updatedShifts.map((s) => {
          if (s.id === approvedTargetReq.shiftId || (String(s.employeeId) === String(approvedTargetReq.employeeId) && s.date === approvedTargetReq.date)) {
            return {
              ...s,
              hours: regHours,
              regularHours: regHours,
              actualWorkedHours: actHours,
              overtimeHours: otHours,
              overtimeStatus: otHours > 0 ? 'approved' : 'none',
              deviationStatus: 'approved',
              adminApproved: true,
              note: `معتمد بعدم الالتزام بالجدول (ساعات فعلية: ${actHours} س | أساسي: ${regHours} س | إضافي: ${otHours} س)`
            };
          }
          return s;
        });

        const targetDate = approvedTargetReq.date || approvedTargetReq.startDate;
        if (targetDate) {
          const monthKey = targetDate.slice(0, 7);
          const empIdStr = String(approvedTargetReq.employeeId);
          const empCodeStr = approvedTargetReq.employeeCode ? String(approvedTargetReq.employeeCode) : '';

          let rosterIdx = updatedRosters.findIndex((r) =>
            (String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr)) &&
            (r.month === monthKey || (!r.month && (!r.fromDate || r.fromDate.slice(0, 7) === monthKey)))
          );

          const shiftStart = approvedTargetReq.actualIn || '08:00';
          const shiftEnd = approvedTargetReq.actualOut || '17:00';
          const shiftHours = regHours || parseFloat(approvedTargetReq.scheduledHours) || 8;

          const updatedDaySchedule = {
            type: 'shift',
            isOff: false,
            start: shiftStart,
            end: shiftEnd,
            hours: shiftHours,
            branchId: approvedTargetReq.branchId,
            label: 'وردية عمل معدلة (اعتماد عدم التزام بالجدول)',
            modifiedByScheduleDeviation: true,
            deviationRequestId: approvedTargetReq.id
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
              branchId: approvedTargetReq.branchId || null,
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

          updatedLateIncidents = updatedLateIncidents.map((inc) => {
            const matchEmp = String(inc.employeeId) === empIdStr || (empCodeStr && String(inc.employeeCode) === empCodeStr);
            const matchDate = inc.date === targetDate;
            if (matchEmp && matchDate) {
              return {
                ...inc,
                status: 'cancelled',
                isCancelled: true,
                deductionMinutes: 0,
                deductionHours: 0,
                penaltyAmount: 0,
                actionType: 'grace',
                actionLabel: 'سماح (إسقاط الجزاء لاعتماد عدم الالتزام بالجدول)',
                notes: 'تم إسقاط الجزاء وتعديل موعد الوردية بالجدول الشهري لاعتماد الإدارة لطلب عدم الالتزام بالجدول'
              };
            }
            return inc;
          }).filter((inc) => !(inc.status === 'cancelled' && (String(inc.employeeId) === empIdStr || (empCodeStr && String(inc.employeeCode) === empCodeStr)) && inc.date === targetDate));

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

      let updatedLeaveRequests = [...(state.leaveRequests || [])];
      let updatedLeaveHistory = [...(state.leaveHistory || [])];
      const approvedCleanType = String(approvedTargetReq.type || '').trim().toLowerCase();
      const approvedCleanLeaveType = String(approvedTargetReq.leaveType || '').trim().toLowerCase();
      const isApprovedLeave = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'leave_comp_off', 'comp_off', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'weekly_rest'].includes(approvedCleanType) || Boolean(approvedCleanLeaveType) || Boolean(approvedTargetReq.leaveType) || String(approvedTargetReq.id || '').startsWith('req_leave_');
      if (isApprovedLeave) {
        const leaveTypeResolved = approvedTargetReq.leaveType || (['annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(approvedCleanType) ? approvedCleanType : (approvedCleanType === 'leave_comp_off' || approvedCleanType === 'comp_off' ? 'comp_off' : 'annual'));
        const daysCountResolved = parseInt(approvedTargetReq.daysCount || approvedTargetReq.days || 1, 10);
        const approvedLeaveObj = {
          id: approvedTargetReq.id || `leave_${Date.now()}`,
          originalRequestId: approvedTargetReq.id,
          employeeId: approvedTargetReq.employeeId,
          employeeCode: approvedTargetReq.employeeCode,
          employeeName: approvedTargetReq.employeeName,
          branchId: approvedTargetReq.branchId || approvedTargetReq.targetBranchId || '',
          branchName: approvedTargetReq.branchName || approvedTargetReq.targetBranchName || '',
          leaveType: leaveTypeResolved,
          isUnpaid: leaveTypeResolved === 'unpaid',
          startDate: approvedTargetReq.startDate || approvedTargetReq.date,
          endDate: approvedTargetReq.endDate || approvedTargetReq.startDate || approvedTargetReq.date,
          daysCount: daysCountResolved,
          days: daysCountResolved,
          leaveDays: daysCountResolved,
          ...(approvedTargetReq.originalDaysCount !== undefined ? {
            originalDaysCount: approvedTargetReq.originalDaysCount,
            originalStartDate: approvedTargetReq.originalStartDate,
            originalEndDate: approvedTargetReq.originalEndDate,
            modifiedByAdmin: true,
            adminModified: true
          } : {}),
          status: 'approved',
          adminApproved: true,
          branchApproved: true,
          ...(approvedTargetReq.branchApprovedAt ? { branchApprovedAt: approvedTargetReq.branchApprovedAt } : {}),
          ...(approvedTargetReq.branchSubmittedAt ? { branchSubmittedAt: approvedTargetReq.branchSubmittedAt } : {}),
          ...(approvedTargetReq.branchApproverName ? { branchApproverName: approvedTargetReq.branchApproverName } : {}),
          ...(approvedTargetReq.branchAutoApprovedByAdmin ? { branchAutoApprovedByAdmin: true } : {}),
          ...(approvedTargetReq.submittedByBranchManager ? { submittedByBranchManager: true } : {}),
          ...(approvedTargetReq.createdAt ? { createdAt: approvedTargetReq.createdAt } : {}),
          reason: approvedTargetReq.reason || approvedTargetReq.details || '',
          approvedAt: approvedTargetReq.approvedAt || nowIso,
          approvedBy: approvedTargetReq.approvedBy || approverName
        };

        if (leaveTypeResolved === 'comp_off' || approvedTargetReq.type === 'leave_comp_off') {
          updatedEmployees = updatedEmployees.map((e) => {
            if (e && String(e.id) === String(approvedTargetReq.employeeId)) {
              const curBal = parseFloat(e.compOffBalance || 0);
              return {
                ...e,
                compOffBalance: Math.max(0, curBal - daysCountResolved)
              };
            }
            return e;
          });
        }

        updatedLeaveRequests = updatedLeaveRequests.map((lr) => {
          if (lr.id === approvedTargetReq.id || (String(lr.employeeId) === String(approvedTargetReq.employeeId) && lr.startDate === approvedTargetReq.startDate)) {
            return { ...lr, ...approvedLeaveObj };
          }
          return lr;
        });

        const existingHistIdx = updatedLeaveHistory.findIndex(lh => lh.id === approvedLeaveObj.id || (String(lh.employeeId) === String(approvedLeaveObj.employeeId) && lh.startDate === approvedLeaveObj.startDate));
        if (existingHistIdx >= 0) {
          updatedLeaveHistory[existingHistIdx] = approvedLeaveObj;
        } else {
          updatedLeaveHistory.unshift(approvedLeaveObj);
        }
      }

      // Penalty Objection Approval: Cancel violation penalty and remove financial deduction
      if (approvedTargetReq.type === 'penalty_objection' || approvedTargetReq.penaltyId || approvedTargetReq.sourceType === 'late_incident') {
        const targetPenId = approvedTargetReq.penaltyId || String(approvedTargetReq.id).replace(/^obj_(inc|adj|req)_/, '');
        const cleanPenId = String(targetPenId).replace(/^req_/, '');
        const objNowIso = new Date().toISOString();

        // 1. Cancel the penalty in lateIncidents
        updatedLateIncidents = updatedLateIncidents.map((inc) => {
          const incIdStr = String(inc.id);
          const isTarget =
            incIdStr === String(targetPenId) ||
            incIdStr === cleanPenId ||
            incIdStr === `late_inc_${cleanPenId}` ||
            (String(inc.employeeId) === String(approvedTargetReq.employeeId) && inc.date === approvedTargetReq.date);

          if (isTarget) {
            return {
              ...inc,
              ...buildWaivedIncidentFields({
                reason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
                nowIso: objNowIso,
                revision: nextDecisionRevision(inc, approvedTargetReq),
                waiverSource: 'admin_objection_approval',
                waiverLabel: '👔 إلغاء بقرار الإدارة (قبول تظلم)',
                actionLabel: 'سماح (تم قبول التظلم وإلغاء الخصم)',
                objection: {
                  ...(inc.objection || {}),
                  status: 'approved',
                  resolvedAt: objNowIso
                }
              })
            };
          }
          return inc;
        });

        // 2. Cancel the penalty in requests
        updatedRequests = updatedRequests.map((r) => {
          const rIdStr = String(r.id);
          const isTarget =
            rIdStr === String(targetPenId) ||
            rIdStr === `req_${cleanPenId}` ||
            rIdStr === cleanPenId ||
            r.penaltyId === targetPenId ||
            r.penaltyId === cleanPenId ||
            (String(r.employeeId) === String(approvedTargetReq.employeeId) && r.date === approvedTargetReq.date && (r.subType === 'lateness' || r.type === 'penalty' || r.type === 'late_penalty' || rIdStr.startsWith('req_late_')));

          if (isTarget && r.id !== approvedTargetReq.id) {
            return {
              ...r,
              status: 'cancelled',
              isCancelled: true,
              waived: true,
              adminApproved: false,
              isReactivated: false,
              reactivatedAt: null,
              decisionRevision: nextDecisionRevision(r, approvedTargetReq),
              decisionUpdatedAt: objNowIso,
              updatedAt: objNowIso,
              cancelledAt: objNowIso,
              waivedAt: objNowIso,
              cancelledBy: 'الإدارة العليا',
              cancellationReason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
              amount: 0,
              deductionMinutes: 0,
              objection: {
                ...(r.objection || {}),
                status: 'approved',
                resolvedAt: objNowIso
              }
            };
          }
          return r;
        });

        // 3. Remove any financial adjustment
        updatedAdjustments = updatedAdjustments.filter((a) => {
          const aIdStr = String(a.id);
          if (
            aIdStr === String(targetPenId) ||
            aIdStr === cleanPenId ||
            aIdStr === `adj_${targetPenId}` ||
            aIdStr === `adj_disc_${targetPenId}` ||
            aIdStr === `adj_disc_${cleanPenId}` ||
            a.requestId === targetPenId ||
            a.requestId === cleanPenId
          ) return false;
          if (
            String(a.employeeId) === String(approvedTargetReq.employeeId) &&
            a.date === approvedTargetReq.date &&
            (a.type === 'penalty' || a.type === 'deduction')
          ) return false;
          return true;
        });

        // 4. Update matching shift to exempt/waive late penalty and zero out penaltyAmount
        updatedShifts = updatedShifts.map((s) => {
          if (!s) return s;
          const isTargetDate = s.date === approvedTargetReq.date;
          const isTargetEmp = String(s.employeeId) === String(approvedTargetReq.employeeId) ||
            (approvedTargetReq.employeeCode && String(s.employeeCode) === String(approvedTargetReq.employeeCode));
          if (isTargetDate && isTargetEmp) {
            return {
              ...s,
              ...buildWaivedShiftFields({
                reason: 'تم قبول تظلم الموظف وإلغاء الجزاء',
                nowIso: objNowIso,
                revision: nextDecisionRevision(s, approvedTargetReq),
                prevStatusLabel: s.statusLabel
              })
            };
          }
          return s;
        });
      } else if (approvedTargetReq && (approvedTargetReq.type === 'fixed_day_hours_approval' || approvedTargetReq.requestType === 'fixed_day_hours_approval')) {
        const reqDate = String(approvedTargetReq.date || approvedTargetReq.targetDate || '').slice(0, 10);
        const fdhShiftIds = new Set(
          [approvedTargetReq.shiftId, ...(Array.isArray(approvedTargetReq.shiftIds) ? approvedTargetReq.shiftIds : [])]
            .filter(Boolean)
            .map(String)
        );
        const fdhNowIso = new Date().toISOString();
        updatedShifts = updatedShifts.map((s) => {
          if (!s || s.status === 'cancelled' || s.isCancelled) return s;
          const matchesShift = (s.id && fdhShiftIds.has(String(s.id))) ||
            (String(s.employeeId) === String(approvedTargetReq.employeeId) && reqDate && String(s.date || '').slice(0, 10) === reqDate);
          if (!matchesShift) return s;
          return {
            ...s,
            fixedHoursApprovalStatus: 'approved',
            fixedHoursDeficitReason: null,
            fixedHoursApprovedBy: approverName,
            fixedHoursApprovedAt: fdhNowIso,
            appliedRequestId: approvedTargetReq.id,
            decisionRevision: nextDecisionRevision(s, approvedTargetReq),
            decisionUpdatedAt: fdhNowIso,
            updatedAt: fdhNowIso
          };
        });
      } else if (approvedTargetReq && approvedTargetReq.employeeId && [
        'punch_correction',
        'manual_punch',
        'attendance_punch',
        'schedule_deviation',
        'permission',
        'permission_request',
        'late_permission',
        'early_leave',
        'roster_update',
        'roster_edit',
        'roster_edit_request',
        'swap',
        'shift_swap',
        'shift_adjustment',
        'forgotten_break',
        'biometric_verification',
        'تأكيد بصمة الوجه',
        'تأكيد بصمة اليد'
      ].includes(String(approvedTargetReq.type || '').trim())) {
        try {
          const { updatedState: reconState } = reconcileEmployeeScheduleOrPunchChange({
            employeeId: approvedTargetReq.employeeId,
            state: {
              ...state,
              rosters: updatedRosters,
              requests: updatedRequests,
              shifts: updatedShifts,
              lateIncidents: updatedLateIncidents
            },
            options: { reason: `اعتماد طلب ${approvedTargetReq.title || approvedTargetReq.type}` }
          });
          if (reconState?.shifts) {
            updatedShifts = reconState.shifts;
          }
          if (reconState?.lateIncidents) {
            updatedLateIncidents = reconState.lateIncidents;
          }
          if (reconState?.requests) {
            updatedRequests = reconState.requests;
          }
        } catch (e) {
          console.error('Error auto-syncing late incidents upon request approval:', e);
        }
      }

      const shiftSwaps = (state.shiftSwaps || []).map((s) =>
        s.id === reqId ? { ...s, status: 'approved', adminApproved: true, branchApproved: true, approvedAt: new Date().toISOString() } : s
      );

      let updatedResignations = (state.resignationRequests || []).map((r) => {
        if (String(r.id) === String(reqId)) {
          return {
            ...r,
            status: 'approved',
            adminStatus: 'approved',
            adminApproved: true,
            adminApprovedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
        }
        return r;
      });

      if (approvedTargetReq.type === 'withdraw') {
        updatedResignations = updatedResignations.map((r) => {
          if (String(r.employeeId) === String(approvedTargetReq.employeeId) && r.type === 'resignation') {
            return {
              ...r,
              isCancelled: true,
              adminStatus: 'cancelled',
              status: 'cancelled',
              cancelledReason: 'تم إلغاء الاستقالة بسبب قبول طلب التراجع عن الاستقالة',
              updatedAt: new Date().toISOString()
            };
          }
          return r;
        });
      }

      // ── Biometric Self-Registration Approval Integration ──
      if (approvedTargetReq.type === 'biometric_registration' || approvedTargetReq.requestType === 'biometric_registration') {
        const empId = approvedTargetReq.employeeId;
        const targetCode = approvedTargetReq.employeeCode;
        const descriptors = approvedTargetReq.descriptors || approvedTargetReq.descriptor || approvedTargetReq.face_descriptor;
        const bioType = approvedTargetReq.biometricType || 'face';

        updatedEmployees = updatedEmployees.map((e) => {
          const isMatch = String(e.id) === String(empId) ||
            (targetCode && String(e.code) === String(targetCode)) ||
            (e.code && String(e.code) === String(empId));

          if (isMatch) {
            return {
              ...e,
              has_face_descriptor: bioType !== 'hand',
              face_descriptor: bioType !== 'hand' ? descriptors : e.face_descriptor,
              has_hand_descriptor: bioType === 'hand',
              hand_descriptor: bioType === 'hand' ? descriptors : e.hand_descriptor,
              preferred_biometric: bioType,
              biometricApprovedAt: new Date().toISOString(),
              biometricApprovedBy: 'الإدارة العليا'
            };
          }
          return e;
        });

        // Persistent database / IndexedDB storage
        if (bioType === 'hand') {
          saveHandDescriptor(empId, descriptors).catch(err => console.warn('[Biometric] Failed saving hand descriptor to DB:', err));
        } else {
          saveFaceDescriptor(empId, descriptors).catch(err => console.warn('[Biometric] Failed saving face descriptor to DB:', err));
        }
      }

      // ── Biometric Reset Approval Integration ──
      if (approvedTargetReq.type === 'biometric_reset' || approvedTargetReq.requestType === 'biometric_reset') {
        const empId = approvedTargetReq.employeeId;
        const targetCode = approvedTargetReq.employeeCode;

        updatedEmployees = updatedEmployees.map((e) => {
          const isMatch = String(e.id) === String(empId) ||
            (targetCode && String(e.code) === String(targetCode)) ||
            (e.code && String(e.code) === String(empId));

          if (isMatch) {
            const now = new Date().toISOString();
            return {
              ...e,
              has_face_descriptor: false,
              face_descriptor: null,
              has_hand_descriptor: false,
              hand_descriptor: null,
              biometricFaceResetAt: now,
              biometricHandResetAt: now,
              biometricResetAt: now
            };
          }
          return e;
        });

        // Delete from persistent database / IndexedDB
        deleteFaceDescriptor(empId).catch(() => { });
        deleteHandDescriptor(empId).catch(() => { });
      }

      // ── Profile Update Approval Integration (Strict Maker-Checker) ──
      if (
        ['profile_update', 'profile_edit', 'profile_update_request'].includes(approvedTargetReq.type) ||
        String(approvedTargetReq.type || '').includes('profile')
      ) {
        const proposed = approvedTargetReq.proposedChanges || approvedTargetReq.proposed || {};
        const empId = approvedTargetReq.employeeId;
        const targetCode = approvedTargetReq.employeeCode;
        const normalizedPhones = Array.isArray(proposed.phones)
          ? proposed.phones
              .map((p, idx) => typeof p === 'object' && p
                ? { id: String(p.id || idx + 1), number: String(p.number || '').replace(/\D/g, ''), type: p.type || 'mobile' }
                : { id: String(idx + 1), number: String(p || '').replace(/\D/g, ''), type: 'mobile' })
              .filter((p) => p.number.length > 0)
          : null;
        const primaryPhone = (proposed.phone && String(proposed.phone).trim())
          ? String(proposed.phone).replace(/\D/g, '')
          : (normalizedPhones && normalizedPhones.length > 0 ? normalizedPhones[0].number : undefined);

        updatedEmployees = updatedEmployees.map((e) => {
          const isMatch = String(e.id) === String(empId) ||
            (targetCode && String(e.code) === String(targetCode)) ||
            (e.code && String(e.code) === String(empId));
          if (!isMatch) return e;
          return {
            ...e,
            ...(proposed.name !== undefined && String(proposed.name).trim() ? { name: String(proposed.name).trim(), displayName: String(proposed.name).trim() } : {}),
            ...(proposed.nickname !== undefined ? { nickname: String(proposed.nickname || '').trim() } : {}),
            ...(primaryPhone !== undefined && primaryPhone ? { phone: primaryPhone } : {}),
            ...(normalizedPhones && normalizedPhones.length > 0 ? { phones: normalizedPhones } : {}),
            ...(proposed.email !== undefined ? { email: String(proposed.email || '').trim() } : {}),
            ...(proposed.relativePhone !== undefined ? { relativePhone: String(proposed.relativePhone || '').replace(/\D/g, '') } : {}),
            ...(proposed.nationalId !== undefined && String(proposed.nationalId).trim() ? { nationalId: String(proposed.nationalId).replace(/\D/g, '') } : {}),
            ...(proposed.dob !== undefined ? { dob: String(proposed.dob || '').trim() } : {}),
            ...(proposed.address !== undefined ? { address: String(proposed.address || '').trim() } : {}),
            ...(proposed.maritalStatus ? { maritalStatus: String(proposed.maritalStatus).trim() } : {}),
            ...(proposed.photoUrl ? { photoUrl: proposed.photoUrl, photo: proposed.photoUrl } : {}),
            updatedAt: new Date().toISOString()
          };
        });
      }

      const decisionNotif = createRequestDecisionNotification({
        requestId: approvedTargetReq.id,
        employeeId: approvedTargetReq.employeeId,
        type: approvedTargetReq.type,
        action: 'approved',
        approverRole: 'admin',
        title: approvedTargetReq.type === 'penalty_objection' ? '✅ تم قبول تظلمك وإلغاء الجزاء' :
          (approvedTargetReq.type === 'fixed_day_hours_approval' ? '✅ تم اعتماد أجر اليوم رغم نقص الساعات' :
            (approvedTargetReq.type === 'mobile_permission_unlock' ? '🔑 تمت إتاحة الصلاحية المطلوبة لحسابك' :
              (['profile_update', 'profile_edit', 'profile_update_request'].includes(approvedTargetReq.type) ? '👤 تم اعتماد وتحديث بياناتك الشخصية' :
                (approvedTargetReq.type === 'biometric_registration' ? '🎉 تم اعتماد وتفعيل بصمتك الذكية' :
                  (approvedTargetReq.type === 'biometric_reset' ? '🔄 تمت الموافقة على إعادة تسجيل بصمتك' : undefined))))),
        message: approvedTargetReq.type === 'penalty_objection' ? 'تم قبول تظلمك من قِبل الإدارة العليا وإلغاء الجزاء والخصم المالي' :
          (approvedTargetReq.type === 'fixed_day_hours_approval' ? 'وافقت الإدارة العليا على اعتماد استحقاق أجر اليوم كاملاً بالراتب الثابت' :
            (approvedTargetReq.type === 'mobile_permission_unlock' ? `وافقت الإدارة العليا على إتاحة (${approvedTargetReq.permissionLabel || approvedTargetReq.permissionKey || 'الصلاحية المطلوبة'}) لحسابك في تطبيق الأندرويد.` :
              (['profile_update', 'profile_edit', 'profile_update_request'].includes(approvedTargetReq.type) ? 'وافقت الإدارة العليا على طلب تغيير بياناتك الشخصية وتم تحديث ملفك الوظيفي بالبيانات المعتمدة.' :
                (approvedTargetReq.type === 'biometric_registration' ? 'تمت مراجعة بصمتك واعتمادها بنجاح، يمكنك الآن تسجيل الحضور والانصراف بها عبر الكشك الذكي' :
                  (approvedTargetReq.type === 'biometric_reset' ? 'تمت الموافقة على طلبك ومسح البصمة القديمة، يرجى تسجيل بصمتك الجديدة الآن' : undefined))))),
        details: approvedTargetReq.details || approvedTargetReq.reason || (approvedTargetReq.amount ? `${approvedTargetReq.amount} ج.م` : '')
      });

      // Financial / Expense / Branch Invoice approval sync
      const isExpenseReq = Boolean(
        approvedTargetReq.type === 'expense' ||
        approvedTargetReq.type === 'financial_expense' ||
        approvedTargetReq.type === 'financial_alert' ||
        approvedTargetReq.type === 'invoice' ||
        approvedTargetReq.subType === 'invoice' ||
        approvedTargetReq.transactionId ||
        String(approvedTargetReq.id || '').startsWith('req_fin_') ||
        String(approvedTargetReq.id || '').startsWith('req_tx_')
      );

      let updatedFinances = [...(state.finances || [])];
      let updatedTransactions = [...(state.transactions || [])];

      if (isExpenseReq) {
        const targetTxId = approvedTargetReq.transactionId || approvedTargetReq.id;
        const cleanTxId = String(targetTxId).replace(/^req_(fin|tx)_/, '');

        updatedFinances = updatedFinances.map(f => {
          if (String(f.id) === String(targetTxId) || String(f.id) === String(cleanTxId) || String(f.requestId) === String(reqId)) {
            return {
              ...f,
              approvalStatus: 'approved',
              adminApproved: true,
              status: 'approved',
              approvedAt: new Date().toISOString()
            };
          }
          return f;
        });

        updatedTransactions = updatedTransactions.map(tx => {
          if (String(tx.id) === String(targetTxId) || String(tx.id) === String(cleanTxId) || String(tx.requestId) === String(reqId)) {
            return {
              ...tx,
              approvalStatus: 'approved',
              adminApproved: true,
              status: 'approved',
              approvedAt: new Date().toISOString()
            };
          }
          return tx;
        });

        const branchName = approvedTargetReq.branchName || approvedTargetReq.branch || 'الفرع';
        const expNotif = {
          id: `notif_exp_app_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          title: '✅ اعتماد فاتورة / مصروف',
          message: `تم اعتماد الفاتورة / المصروف بقيمة ${approvedTargetReq.amount || 0} ج.م لفرع (${branchName}) بنجاح`,
          type: 'financial_approved',
          branchName: branchName,
          branchId: approvedTargetReq.branchId || approvedTargetReq.branch_id,
          timestamp: new Date().toISOString(),
          read: false,
          targetTab: 'income-expenses'
        };
        updatedNotifications.unshift(expNotif);
      }

      const updatedNotifications = [
        decisionNotif,
        ...(state.notifications || []).map(n => String(n.requestId) === String(reqId) ? { ...n, read: true } : n)
      ];

      const updatedState = {
        ...state,
        requests: updatedRequests,
        employees: updatedEmployees,
        loans: updatedLoans,
        rosters: updatedRosters,
        adjustments: updatedAdjustments,
        shifts: updatedShifts,
        activeShifts: updatedActiveShifts,
        leaveRequests: updatedLeaveRequests,
        permissionRequests: updatedPermRequests,
        leaveHistory: updatedLeaveHistory,
        shiftSwaps,
        resignationRequests: updatedResignations,
        lateIncidents: updatedLateIncidents,
        finances: updatedFinances,
        transactions: updatedTransactions,
        notifications: updatedNotifications
      };
      const changedShiftsForDecision = updatedShifts !== state.shifts
        ? updatedShifts.filter((s) => s && !(state.shifts || []).includes(s))
        : undefined;
      const changedIncidentsForDecision = updatedLateIncidents !== state.lateIncidents
        ? updatedLateIncidents.filter((inc) => inc && !(state.lateIncidents || []).includes(inc))
        : undefined;
      const changedAdjustmentsForDecision = updatedAdjustments !== state.adjustments
        ? updatedAdjustments.filter((a) => a && !(state.adjustments || []).includes(a))
        : undefined;
      const changedLeaveHistoryForDecision = updatedLeaveHistory !== state.leaveHistory
        ? updatedLeaveHistory.filter((lh) => lh && !(state.leaveHistory || []).includes(lh))
        : undefined;

      setPendingDecisionMap((prev) => ({ ...prev, [String(reqId)]: 'approving' }));
      let dispatchApproveRes;
      try {
        dispatchApproveRes = await dispatchAtomicRequestDecision({
          currentState: state,
          nextState: updatedState,
          setState,
          payload: {
            requestId: reqId,
            decision: 'approve',
            newStatus: 'approved',
            role: effectiveRole,
            actorName: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || '',
            actorRole: approvedTargetReq.approverRole || effectiveRole,
            approvedAt: approvedTargetReq.approvedAt || new Date().toISOString(),
            adminNotes: approvedTargetReq.adminNotes || '',
            request: approvedTargetReq,
            ...(customLoanData && typeof customLoanData === 'object' ? { overrides: customLoanData } : {}),
            ...(changedShiftsForDecision?.length ? { shifts: changedShiftsForDecision } : {}),
            ...(changedIncidentsForDecision?.length ? { lateIncidents: changedIncidentsForDecision } : {}),
            ...(changedAdjustmentsForDecision?.length ? { adjustments: changedAdjustmentsForDecision } : {}),
            ...(changedLeaveHistoryForDecision?.length ? { leaveHistory: changedLeaveHistoryForDecision } : {})
          },
          offlineOutboxMeta: {
            requestId: reqId,
            decision: 'approve',
            newStatus: 'approved',
            actor_name: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || 'الإدارة العليا',
            reviewer: { role: effectiveRole, id: state.currentUser?.id || 'admin', name: approvedTargetReq.approvedBy || resolvedCurrentUser?.name || 'الإدارة العليا' },
            branchId: approvedTargetReq.branchId || approvedTargetReq.branch_id
          },
          showToast
        });
      } finally {
        setPendingDecisionMap((prev) => {
          if (!prev[String(reqId)]) return prev;
          const next = { ...prev };
          delete next[String(reqId)];
          return next;
        });
      }

      if (!dispatchApproveRes.ok) return;
      if (dispatchApproveRes.mode === 'offline_queued') return;
      showToast?.('✅ تم اعتماد موافقة الطلب وتطبيق التأثير فوراً على الأجور والجداول');

      // إشعار فوري وتلقائي للموظف عبر الواتساب باعتماد وقبول طلبه
      sendEmployeeRequestDecisionWhatsApp({
        state: updatedState,
        request: approvedTargetReq,
        status: 'approved',
        decisionNotes: approvedTargetReq.reviewNotes || approvedTargetReq.adminReply || '',
        approverRole: effectiveRole,
        approverName: state.currentUser?.name || state.currentUser?.username || ''
      }).catch(err => console.warn('WhatsApp request decision dispatch error:', err));

      // إشعار فوري عبر Gmail بتطبيق الجزاء / الخصم المعتمد
      const cleanReqType = String(approvedTargetReq.type || '').trim().toLowerCase();
      if (cleanReqType === 'penalty' || cleanReqType === 'early_exit' || cleanReqType === 'disciplinary_penalty' || cleanReqType === 'violation' || String(approvedTargetReq.id || '').startsWith('disc_')) {
        const targetEmp = (state.employees || []).find((e) => e && String(e.id) === String(approvedTargetReq.employeeId));
        notifyOnPenaltyApplied({
          state: updatedState,
          emp: targetEmp,
          penalty: {
            ...approvedTargetReq,
            actionTitle: approvedTargetReq.actionTitle || approvedTargetReq.penaltyAction || 'جزاء تأديبي معتمد',
            amount: parseFloat(approvedTargetReq.amount || approvedTargetReq.penaltyAmount) || 0,
            deductionDays: parseFloat(approvedTargetReq.deductionDays || approvedTargetReq.penaltyDays || (approvedTargetReq.impactType === 'deduction_days' ? approvedTargetReq.impactVal : 0)) || 0,
            date: approvedTargetReq.date || approvedTargetReq.startDate || new Date().toISOString().slice(0, 10),
            reason: approvedTargetReq.ruleTitle || approvedTargetReq.violationTitle || approvedTargetReq.reason || approvedTargetReq.details || 'تطبيق سياسة لائحة العمل والجزاءات'
          },
          branchName: approvedTargetReq.branchName || targetEmp?.branchName,
          source: cleanReqType === 'early_exit' ? 'late_penalty' : 'disciplinary'
        }).catch((e) => console.warn('Penalty email dispatch error:', e));
      }

      if (approvedTargetReq.type === 'تأكيد بصمة الوجه' || approvedTargetReq.type === 'تأكيد بصمة اليد') {
        const empId = approvedTargetReq.employeeId;
        const actionType = approvedTargetReq.targetAction;

        if (actionType === 'shift_start' && startShift) startShift(empId, 'admin');
        else if (actionType === 'break_start' && pauseShift) pauseShift(empId, 'admin');
        else if (actionType === 'break_end' && resumeShift) resumeShift(empId, 'admin');
        else if (actionType === 'shift_end' && stopShift) stopShift(empId, 'admin');
      }
    };

    if (effectiveRole === 'admin' || effectiveRole === 'owner') {
      const locks = state.orgSettings?.ownerModificationLocks || {};

      // 1. Master lock for all requests
      if (locks.lockApproveRequests) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveRequests',
          actionTitle: `اعتماد طلب (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `نوع الطلب: ${targetReq.typeLabel || targetReq.type || 'طلب عام'}`,
          onExecute: performApprove
        });
        return;
      }

      const reqType = String(targetReq.type || '').trim().toLowerCase();
      const reqLeaveType = String(targetReq.leaveType || '').trim().toLowerCase();
      const isLeave = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'leave_comp_off', 'weekly_rest'].includes(reqType) || Boolean(reqLeaveType) || Boolean(targetReq.leaveType) || String(targetReq.id || '').startsWith('req_leave_');
      const isLoan = ['loan', 'advance', 'meds', 'credit_medicine', 'سلفة'].includes(reqType);
      const isPermission = ['permission', 'permission_request', 'إذن', 'late_permission', 'early_leave'].includes(reqType);
      const isDisc = reqType === 'disciplinary_penalty' || reqType === 'violation' || reqType === 'penalty' || reqType === 'early_exit' || String(targetReq.id || '').startsWith('disc_');
      const isSwap = ['swap', 'shift_swap', 'shift_edit', 'تبديل'].includes(reqType);
      const isRoster = ['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit'].includes(reqType);
      const isPunch = ['punch_correction', 'manual_punch', 'attendance_punch', 'تأكيد بصمة الوجه', 'تأكيد بصمة اليد', 'biometric_verification', 'device_punch_mapping', 'تعديل بصمه جهاز البصمه'].includes(reqType);
      const isBiometricReg = reqType === 'biometric_registration';
      const isBiometricReset = reqType === 'biometric_reset';
      const isResignation = ['resignation', 'resignation_request', 'استقالة'].includes(reqType);
      const isBonus = ['bonus', 'reward', 'overtime', 'مكافأة'].includes(reqType);
      const isComplaint = ['complaint', 'eval_edit_request', 'penalty_objection', 'objection', 'شكوى'].includes(reqType);

      if (isLeave && locks.lockApproveLeaves) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveLeaves',
          actionTitle: `اعتماد طلب إجازة (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `نوع الإجازة: ${targetReq.leaveType || 'سنوية'} · المدة: ${targetReq.daysCount || targetReq.days || 1} يوم`,
          onExecute: performApprove
        });
        return;
      }

      if (isLoan && locks.lockApproveLoans) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveLoans',
          actionTitle: `اعتماد طلب سلفة / أدوية آجل (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `المبلغ: ${targetReq.amount || targetReq.totalAmount} ج.م`,
          onExecute: performApprove
        });
        return;
      }

      if (isPermission && locks.lockApprovePermissions) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApprovePermissions',
          actionTitle: `اعتماد إذن استئذان (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `التاريخ: ${targetReq.date || ''} · الساعات: ${targetReq.hours || targetReq.time || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isDisc && locks.lockApproveDisciplinaryPenalties) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveDisciplinaryPenalties',
          actionTitle: `اعتماد جزاء تأديبي لائحى (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `المخالفة: ${targetReq.ruleTitle || targetReq.violationTitle || targetReq.reason || 'مخالفة لائحية'}`,
          onExecute: performApprove
        });
        return;
      }

      if (isSwap && locks.lockApproveShiftSwaps) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveShiftSwaps',
          actionTitle: `اعتماد تبديل وردية (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `التاريخ: ${targetReq.date || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isRoster && locks.lockApproveRosters) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveRosters',
          actionTitle: `اعتماد تعديل جدول شهري (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `الشهر: ${targetReq.month || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isPunch && (locks.lockApproveManualPunches || (reqType === 'biometric_verification' && locks.lockApproveBiometricVerification))) {
        executeWithOwnerGuard?.({
          lockKey: (reqType === 'biometric_verification' && locks.lockApproveBiometricVerification) ? 'lockApproveBiometricVerification' : 'lockApproveManualPunches',
          actionTitle: `اعتماد تسجيل/تصحيح بصمة (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `التاريخ: ${targetReq.date || ''} · الوقت: ${targetReq.time || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isBiometricReg && locks.lockApproveBiometricRegistration) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveBiometricRegistration',
          actionTitle: `اعتماد تسجيل بصمة جديدة (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `النوع: ${targetReq.biometricType === 'hand' ? 'بصمة اليد' : 'بصمة الوجه'}`,
          onExecute: performApprove
        });
        return;
      }

      if (isBiometricReset && locks.lockApproveBiometricReset) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveBiometricReset',
          actionTitle: `اعتماد مسح وإعادة تسجيل البصمة (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `السبب: ${targetReq.reason || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isResignation && (locks.lockApproveResignations || locks.lockTerminateEmployee)) {
        executeWithOwnerGuard?.({
          lockKey: locks.lockApproveResignations ? 'lockApproveResignations' : 'lockTerminateEmployee',
          actionTitle: `اعتماد طلب استقالة (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `تاريخ السريان: ${targetReq.date || targetReq.lastWorkingDate || ''}`,
          onExecute: performApprove
        });
        return;
      }

      if (isBonus && (locks.lockApproveBonuses || locks.lockDirectBonusDeduction)) {
        executeWithOwnerGuard?.({
          lockKey: locks.lockApproveBonuses ? 'lockApproveBonuses' : 'lockDirectBonusDeduction',
          actionTitle: `اعتماد مكافأة مالية (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `المبلغ: ${targetReq.amount || 0} ج.م`,
          onExecute: performApprove
        });
        return;
      }

      if (isComplaint && locks.lockApproveComplaints) {
        executeWithOwnerGuard?.({
          lockKey: 'lockApproveComplaints',
          actionTitle: `اعتماد شكوى / تظلم (${targetReq.employeeName || targetReq.employeeId})`,
          actionDetails: `الموضوع: ${targetReq.subject || targetReq.title || 'تظلم'}`,
          onExecute: performApprove
        });
        return;
      }
    }

    performApprove();
  };

  const handleReject = async (reqId) => {
    let targetReq = (state.requests || []).find((r) => r.id === reqId) ||
      (state.leaveRequests || []).find((r) => r.id === reqId) ||
      (state.shiftSwaps || []).find((r) => r.id === reqId) ||
      (state.loans || []).find((r) => r.id === reqId) ||
      allRequests.find((r) => r.id === reqId);

    const performReject = async () => {
      const isBranchActing = isBranch || currentRole === 'branch';
      const nowIso = new Date().toISOString();
      const rejectorName = resolvedCurrentUser?.name || 'الإدارة العليا (د/ سيف)';
      const rejectorRole = resolvedCurrentUser?.role || 'الإدارة العليا';
      const rejectorId = resolvedCurrentUser?.id || 'admin';

      let rejectedTargetReq = targetReq ? {
        ...targetReq,
        status: isBranchActing ? (targetReq.status || 'pending_admin') : 'rejected',
        adminApproved: false,
        rejectedAt: !isBranchActing ? (targetReq.rejectedAt || nowIso) : (targetReq.rejectedAt || null),
        rejectedBy: !isBranchActing ? rejectorName : (targetReq.rejectedBy || null),
        rejectorRole: !isBranchActing ? rejectorRole : (targetReq.rejectorRole || null),
        rejectorId: !isBranchActing ? rejectorId : (targetReq.rejectorId || null),
        updatedAt: nowIso
      } : null;

      if (isBranchActing && rejectedTargetReq) {
        rejectedTargetReq.branchApproved = false;
        rejectedTargetReq.branchRejected = true;
        rejectedTargetReq.branchDecision = 'rejected';
        rejectedTargetReq.branchApprovalStatus = 'rejected';
        rejectedTargetReq.branchRejectedAt = targetReq.branchRejectedAt || nowIso;
        rejectedTargetReq.branchApproverName = resolvedCurrentUser?.name || 'مدير الفرع';
        rejectedTargetReq.branchApproverRole = resolvedCurrentUser?.role || 'مدير الفرع';
        rejectedTargetReq.branchApproverId = resolvedCurrentUser?.id || 'branch_manager';
      }

      let updatedRequests = [...(state.requests || [])];
      const rIdx = updatedRequests.findIndex((r) => r.id === reqId);
      if (rIdx >= 0) {
        updatedRequests[rIdx] = rejectedTargetReq;
      } else if (rejectedTargetReq) {
        updatedRequests.unshift(rejectedTargetReq);
      }

      let updatedLateIncidents = [...(state.lateIncidents || [])];
      let updatedAdjustments = [...(state.adjustments || [])];

      if (rejectedTargetReq && (rejectedTargetReq.type === 'penalty_objection' || rejectedTargetReq.penaltyId || rejectedTargetReq.sourceType === 'late_incident')) {
        const targetPenId = rejectedTargetReq.penaltyId || String(rejectedTargetReq.id).replace(/^obj_(inc|adj|req)_/, '');
        const cleanPenId = String(targetPenId).replace(/^req_/, '');

        updatedLateIncidents = updatedLateIncidents.map((inc) => {
          const incIdStr = String(inc.id);
          const isTarget =
            incIdStr === String(targetPenId) ||
            incIdStr === cleanPenId ||
            incIdStr === `late_inc_${cleanPenId}` ||
            (String(inc.employeeId) === String(rejectedTargetReq.employeeId) && inc.date === rejectedTargetReq.date);

          if (isTarget) {
            return {
              ...inc,
              status: 'approved',
              objection: {
                ...(inc.objection || {}),
                status: 'rejected',
                resolvedAt: new Date().toISOString()
              }
            };
          }
          return inc;
        });

        updatedRequests = updatedRequests.map((r) => {
          const rIdStr = String(r.id);
          const isTarget =
            rIdStr === String(targetPenId) ||
            rIdStr === `req_${cleanPenId}` ||
            rIdStr === cleanPenId ||
            r.penaltyId === targetPenId ||
            r.penaltyId === cleanPenId ||
            (String(r.employeeId) === String(rejectedTargetReq.employeeId) && r.date === rejectedTargetReq.date && (r.subType === 'lateness' || r.type === 'penalty'));

          if (isTarget && r.id !== rejectedTargetReq.id) {
            return {
              ...r,
              objection: {
                ...(r.objection || {}),
                status: 'rejected',
                resolvedAt: new Date().toISOString()
              }
            };
          }
          return r;
        });

        updatedAdjustments = updatedAdjustments.map((a) => {
          if (String(a.id) === String(targetPenId) || String(a.id) === String(rejectedTargetReq.penaltyId)) {
            return {
              ...a,
              objection: {
                ...(a.objection || {}),
                status: 'rejected',
                resolvedAt: new Date().toISOString()
              }
            };
          }
          return a;
        });
      }

      let updatedShifts = [...(state.shifts || [])];
      let updatedActiveShifts = { ...(state.activeShifts || {}) };

      if (
        rejectedTargetReq &&
        (rejectedTargetReq.type === 'biometric_verification' ||
          rejectedTargetReq.type === 'تأكيد بصمة الوجه' ||
          rejectedTargetReq.type === 'تأكيد بصمة اليد' ||
          rejectedTargetReq.requestType === 'biometric_verification')
      ) {
        const empId = rejectedTargetReq.employeeId;
        const reqDate = rejectedTargetReq.date || (rejectedTargetReq.createdAt ? rejectedTargetReq.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
        const targetAction = rejectedTargetReq.targetAction || rejectedTargetReq.actionType || 'shift_start';
        const isBreakAction = targetAction === 'break_start' || targetAction === 'break_end' || targetAction === 'pause_shift' || targetAction === 'resume_shift';
        const actionTitle = targetAction === 'shift_end' ? 'انصراف' : (isBreakAction ? 'استراحة' : 'حضور');

        if (!isBreakAction) {
          // 1. حذف الوردية النشطة نهائياً بكلا المعرفين فقط في حال رفض حضور أو انصراف الوردية
          delete updatedActiveShifts[empId];
          delete updatedActiveShifts[String(empId)];

          // 2. إلغاء وتصفير الوردية بالكامل من سجل الورديات وشطبها نهائياً
          updatedShifts = updatedShifts.map((s) => {
            const isTarget =
              (rejectedTargetReq.shiftId && s.id === rejectedTargetReq.shiftId) ||
              (s.requestId && (s.requestId === rejectedTargetReq.id || s.requestId === reqId)) ||
              (String(s.employeeId) === String(empId) && s.date === reqDate && (s.punchType === 'photo_attendance' || s.requestId === rejectedTargetReq.id));

            if (isTarget) {
              return {
                ...s,
                status: 'rejected_photo',
                isRejectedPhoto: true,
                isCancelled: false,
                isRejected: true,
                rejected: true,
                hours: 0,
                actualWorkedHours: 0,
                netHours: 0,
                workHours: 0,
                regularHours: 0,
                overtimeHours: 0,
                overtimeStatus: 'rejected',
                statusLabel: 'مرفوضة (رفض الصورة)',
                photoRejectionReason: 'تم رفض البصمة بسبب رفض الصورة من قِبل الإدارة العليا',
                rejectedBy: 'الإدارة العليا',
                rejectedAt: new Date().toISOString(),
                note: (s.note ? s.note + ' | ' : '') + `⚠️ تم رفض البصمة بسبب رفض الصورة (${actionTitle}) من قِبل الإدارة العليا - غير محتسبة في الأجور لحين اعتمادها يدوياً.`
              };
            }
            return s;
          });
        } else {
          // 🛡️ صمام الأمان: عند رفض صورة الاستراحة، لا تُشطب الوردية ولا تصفر ساعاتها، بل يستمر الموظف على رأس العمل
          if (updatedActiveShifts[empId]) {
            updatedActiveShifts[empId] = {
              ...updatedActiveShifts[empId],
              isPaused: false,
              isOnBreak: false,
              breakStartTime: null
            };
          }
          updatedShifts = updatedShifts.map((s) => {
            const isTarget =
              (rejectedTargetReq.shiftId && s.id === rejectedTargetReq.shiftId) ||
              (s.requestId && (s.requestId === rejectedTargetReq.id || s.requestId === reqId)) ||
              (String(s.employeeId) === String(empId) && s.date === reqDate);
            if (isTarget) {
              return {
                ...s,
                isPaused: false,
                isOnBreak: false,
                breakStartTime: null,
                note: (s.note ? s.note + ' | ' : '') + `⚠️ تم رفض توثيق الاستراحة بالصورة بقرار الإدارة - استمرار الوردية في العمل الفعلي.`
              };
            }
            return s;
          });
        }
      }

      if (rejectedTargetReq && rejectedTargetReq.type === 'overtime') {
        updatedShifts = updatedShifts.map((s) => {
          if (s.id === rejectedTargetReq.shiftId || (String(s.employeeId) === String(rejectedTargetReq.employeeId) && s.date === rejectedTargetReq.date)) {
            const regHours = s.regularHours !== undefined ? s.regularHours : (s.scheduledHours || 8);
            const cleanExistingNotes = (s.notes || s.note || '')
              .replace(/⏳?\s*إضافي قيد الاعتماد\s*(\(\+?[0-9.]+\s*س\))?/g, '')
              .replace(/قيد الاعتماد/g, '')
              .trim();
            const rejectedNote = cleanExistingNotes
              ? `${cleanExistingNotes} | ❌ إضافي مرفوض من الإدارة`
              : `ساعات الوردية الأساسية (${regHours} س) — ❌ تم استبعاد الإضافي (${rejectedTargetReq.hours} س) بواسطة الإدارة`;
            return {
              ...s,
              overtimeStatus: 'rejected',
              isOvertimeApproved: false,
              rejectedOvertime: true,
              adminApproved: false,
              note: rejectedNote,
              notes: rejectedNote
            };
          }
          return s;
        });
      }

      // مزامنة الورديات عند رفض أو إسقاط جزاء أو مخالفة تأديبية
      const isRejectedPenalty =
        rejectedTargetReq && (
          rejectedTargetReq.type === 'penalty' ||
          rejectedTargetReq.type === 'disciplinary_penalty' ||
          rejectedTargetReq.subType === 'disciplinary_penalty' ||
          rejectedTargetReq.type === 'penalty_objection' ||
          rejectedTargetReq.type === 'deduction'
        );

      if (isRejectedPenalty) {
        const pDate = rejectedTargetReq.date || rejectedTargetReq.startDate || (rejectedTargetReq.createdAt ? rejectedTargetReq.createdAt.slice(0, 10) : null);
        if (pDate) {
          updatedShifts = updatedShifts.map((s) => {
            if (String(s.employeeId) === String(rejectedTargetReq.employeeId) && s.date === pDate) {
              const cleanExistingNotes = (s.notes || s.note || '')
                .replace(/⚠️?\s*جزاء\s*قيد الاعتماد/g, '')
                .replace(/قيد الاعتماد/g, '')
                .trim();
              const rejectedPenaltyNote = cleanExistingNotes
                ? `${cleanExistingNotes} | 🛡️ تم رفض / إسقاط الجزاء من الإدارة العليا`
                : '🛡️ تم رفض / إسقاط الجزاء بقرار الإدارة العليا';
              return {
                ...s,
                penaltyStatus: 'rejected',
                note: rejectedPenaltyNote,
                notes: rejectedPenaltyNote
              };
            }
            return s;
          });
        }
      }

      if (rejectedTargetReq && (rejectedTargetReq.type === 'fixed_day_hours_approval' || rejectedTargetReq.requestType === 'fixed_day_hours_approval')) {
        const reqDate = String(rejectedTargetReq.date || rejectedTargetReq.targetDate || '').slice(0, 10);
        const fdhShiftIds = new Set(
          [rejectedTargetReq.shiftId, ...(Array.isArray(rejectedTargetReq.shiftIds) ? rejectedTargetReq.shiftIds : [])]
            .filter(Boolean)
            .map(String)
        );
        const fdhNowIso = new Date().toISOString();
        updatedShifts = updatedShifts.map((s) => {
          if (!s || s.status === 'cancelled' || s.isCancelled) return s;
          const matchesShift = (s.id && fdhShiftIds.has(String(s.id))) ||
            (String(s.employeeId) === String(rejectedTargetReq.employeeId) && reqDate && String(s.date || '').slice(0, 10) === reqDate);
          if (!matchesShift) return s;
          return {
            ...s,
            fixedHoursApprovalStatus: 'rejected',
            fixedHoursDeficitReason: FIXED_HOURS_DEFICIT_REJECTION_TEXT,
            fixedHoursRejectedBy: rejectorName,
            fixedHoursRejectedAt: fdhNowIso,
            appliedRequestId: rejectedTargetReq.id,
            decisionRevision: nextDecisionRevision(s, rejectedTargetReq),
            decisionUpdatedAt: fdhNowIso,
            updatedAt: fdhNowIso
          };
        });
      }

      const updatedLeaveRequests = (state.leaveRequests || []).map((lr) =>
        lr.id === reqId || (rejectedTargetReq && String(lr.employeeId) === String(rejectedTargetReq.employeeId) && lr.startDate === rejectedTargetReq.startDate)
          ? { ...lr, status: 'rejected', adminApproved: false }
          : lr
      );

      const updatedLoans = (state.loans || []).map((l) =>
        l.id === reqId || l.requestId === reqId || (rejectedTargetReq && String(l.employeeId) === String(rejectedTargetReq.employeeId) && (l.amount === rejectedTargetReq.amount || l.totalAmount === rejectedTargetReq.totalAmount))
          ? { ...l, status: 'rejected', adminApproved: false, rejectedAt: new Date().toISOString() }
          : l
      );

      const updatedPermRequests = (state.permissionRequests || []).map((p) =>
        p.id === reqId || (rejectedTargetReq && String(p.employeeId) === String(rejectedTargetReq.employeeId) && p.date === rejectedTargetReq.date)
          ? { ...p, status: 'rejected', adminApproved: false, rejectedAt: new Date().toISOString() }
          : p
      );

      const updatedShiftSwaps = (state.shiftSwaps || []).map((s) =>
        s.id === reqId ? { ...s, status: 'rejected', adminApproved: false } : s
      );

      const updatedResignations = (state.resignationRequests || []).map((r) =>
        String(r.id) === String(reqId)
          ? {
            ...r,
            status: 'rejected',
            adminStatus: 'rejected',
            adminApproved: false,
            rejectedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          }
          : r
      );

      const decisionNotif = createRequestDecisionNotification({
        requestId: rejectedTargetReq?.id || reqId,
        employeeId: rejectedTargetReq?.employeeId,
        type: rejectedTargetReq?.type,
        action: 'rejected',
        approverRole: 'admin',
        title: rejectedTargetReq?.type === 'penalty_objection' ? '❌ تم رفض التظلم وتثبيت الجزاء' :
          (rejectedTargetReq?.type === 'fixed_day_hours_approval' ? `❌ ${FIXED_HOURS_DEFICIT_REJECTION_TEXT}` :
            (rejectedTargetReq?.type === 'mobile_permission_unlock' ? '❌ تم رفض طلب إتاحة الصلاحية' :
              ((rejectedTargetReq?.type === 'biometric_verification' || rejectedTargetReq?.type === 'تأكيد بصمة الوجه' || rejectedTargetReq?.type === 'تأكيد بصمة اليد' || rejectedTargetReq?.requestType === 'biometric_verification') ? '❌ تم رفض توثيق البصمة بالصورة وإلغاء الوردية' :
                (rejectedTargetReq?.type === 'biometric_registration' ? '❌ تم رفض طلب اعتماد البصمة' :
                  (rejectedTargetReq?.type === 'biometric_reset' ? '❌ تم رفض طلب إعادة تسجيل البصمة' : undefined))))),
        message: rejectedTargetReq?.type === 'penalty_objection' ? 'تمت دراسة التظلم ورؤي عدم كفاية المبررات وتثبيت القرار التأديبي' :
          (rejectedTargetReq?.type === 'fixed_day_hours_approval' ? `${FIXED_HOURS_DEFICIT_REJECTION_TEXT} — تم خصم أجر اليوم عن تاريخ ${rejectedTargetReq?.date || ''}` :
            (rejectedTargetReq?.type === 'mobile_permission_unlock' ? `تم رفض طلب إتاحة (${rejectedTargetReq?.permissionLabel || rejectedTargetReq?.permissionKey || 'الصلاحية'}) من قِبل الإدارة العليا.` :
              ((rejectedTargetReq?.type === 'biometric_verification' || rejectedTargetReq?.type === 'تأكيد بصمة الوجه' || rejectedTargetReq?.type === 'تأكيد بصمة اليد' || rejectedTargetReq?.requestType === 'biometric_verification') ? 'تم رفض طلب اعتماد البصمة بالصورة من قِبل الإدارة، وبناءً عليه تم إلغاء الوردية وشطبها نهائياً من سجل البصمات ونظام الأجور.' :
                (rejectedTargetReq?.type === 'biometric_registration' ? 'تم رفض اعتماد البصمة الملتقطة، يرجى إعادة تسجيل بصمة أوضح وفق الإرشادات' :
                  (rejectedTargetReq?.type === 'biometric_reset' ? 'تم رفض طلب مسح البصمة من قِبل الإدارة العليا' : undefined))))),
        details: rejectedTargetReq?.reason || rejectedTargetReq?.details || ''
      });

      // Financial / Expense / Branch Invoice rejection sync
      const isExpenseReq = Boolean(
        rejectedTargetReq && (
          rejectedTargetReq.type === 'expense' ||
          rejectedTargetReq.type === 'financial_expense' ||
          rejectedTargetReq.type === 'financial_alert' ||
          rejectedTargetReq.type === 'invoice' ||
          rejectedTargetReq.subType === 'invoice' ||
          rejectedTargetReq.transactionId ||
          String(rejectedTargetReq.id || '').startsWith('req_fin_') ||
          String(rejectedTargetReq.id || '').startsWith('req_tx_')
        )
      );

      let updatedFinances = [...(state.finances || [])];
      let updatedTransactions = [...(state.transactions || [])];

      if (isExpenseReq) {
        const targetTxId = rejectedTargetReq.transactionId || rejectedTargetReq.id;
        const cleanTxId = String(targetTxId).replace(/^req_(fin|tx)_/, '');

        updatedFinances = updatedFinances.map(f => {
          if (String(f.id) === String(targetTxId) || String(f.id) === String(cleanTxId) || String(f.requestId) === String(reqId)) {
            return {
              ...f,
              approvalStatus: 'rejected',
              adminApproved: false,
              status: 'rejected',
              rejectedAt: new Date().toISOString()
            };
          }
          return f;
        });

        updatedTransactions = updatedTransactions.map(tx => {
          if (String(tx.id) === String(targetTxId) || String(tx.id) === String(cleanTxId) || String(tx.requestId) === String(reqId)) {
            return {
              ...tx,
              approvalStatus: 'rejected',
              adminApproved: false,
              status: 'rejected',
              rejectedAt: new Date().toISOString()
            };
          }
          return tx;
        });

        const branchName = rejectedTargetReq.branchName || rejectedTargetReq.branch || 'الفرع';
        const expNotif = {
          id: `notif_exp_rej_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          title: '❌ رفض اعتماد فاتورة / مصروف',
          message: `تم رفض اعتماد الفاتورة / المصروف بقيمة ${rejectedTargetReq.amount || 0} ج.م لفرع (${branchName})`,
          type: 'financial_rejected',
          branchName: branchName,
          branchId: rejectedTargetReq.branchId || rejectedTargetReq.branch_id,
          timestamp: new Date().toISOString(),
          read: false,
          targetTab: 'income-expenses'
        };
        updatedNotifications.unshift(expNotif);
      }

      const updatedNotifications = [
        decisionNotif,
        ...(state.notifications || []).map((n) =>
          String(n.requestId) === String(reqId) ? { ...n, read: true } : n
        )
      ];

      const updatedState = {
        ...state,
        requests: updatedRequests,
        lateIncidents: updatedLateIncidents,
        adjustments: updatedAdjustments,
        shifts: updatedShifts,
        activeShifts: updatedActiveShifts,
        leaveRequests: updatedLeaveRequests,
        permissionRequests: updatedPermRequests,
        loans: updatedLoans,
        shiftSwaps: updatedShiftSwaps,
        resignationRequests: updatedResignations,
        finances: updatedFinances,
        transactions: updatedTransactions,
        notifications: updatedNotifications
      };

      const changedShiftsForReject = updatedShifts !== state.shifts
        ? updatedShifts.filter((s) => s && !(state.shifts || []).includes(s))
        : undefined;

      setPendingDecisionMap((prev) => ({ ...prev, [String(reqId)]: 'rejecting' }));
      let dispatchRejectRes;
      try {
        dispatchRejectRes = await dispatchAtomicRequestDecision({
          currentState: state,
          nextState: updatedState,
          setState,
          payload: {
            requestId: rejectedTargetReq?.id || reqId,
            decision: 'reject',
            newStatus: isBranchActing ? (rejectedTargetReq?.status || 'pending_admin') : 'rejected',
            role: isBranchActing ? 'branch' : effectiveRole,
            actorName: isBranchActing ? (rejectedTargetReq?.branchApproverName || '') : rejectorName,
            actorRole: isBranchActing ? (rejectedTargetReq?.branchApproverRole || 'branch') : rejectorRole,
            rejectedAt: rejectedTargetReq?.rejectedAt || nowIso,
            request: rejectedTargetReq || targetReq,
            ...(changedShiftsForReject?.length ? { shifts: changedShiftsForReject } : {})
          },
          offlineOutboxMeta: {
            requestId: reqId,
            decision: 'reject',
            newStatus: 'rejected',
            reviewer: { role: effectiveRole, id: state.currentUser?.id || 'admin' },
            branchId: rejectedTargetReq?.branchId || rejectedTargetReq?.branch_id
          },
          showToast
        });
      } finally {
        setPendingDecisionMap((prev) => {
          if (!prev[String(reqId)]) return prev;
          const next = { ...prev };
          delete next[String(reqId)];
          return next;
        });
      }

      if (!dispatchRejectRes.ok) return;
      if (dispatchRejectRes.mode === 'offline_queued') return;

      // إشعار فوري وتلقائي للموظف عبر الواتساب برفض طلبه
      sendEmployeeRequestDecisionWhatsApp({
        state: updatedState,
        request: rejectedTargetReq || targetReq,
        status: 'rejected',
        decisionNotes: rejectedTargetReq?.rejectReason || rejectedTargetReq?.reviewNotes || rejectedTargetReq?.adminReply || '',
        approverRole: effectiveRole,
        approverName: state.currentUser?.name || state.currentUser?.username || ''
      }).catch(err => console.warn('WhatsApp request decision dispatch error:', err));
      showToast?.('❌ تم رفض الطلب واستبعاد الإجراء');
    };

    if ((effectiveRole === 'admin' || effectiveRole === 'owner') && executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockRejectRequests',
        actionTitle: `رفض واستبعاد طلب (${targetReq?.employeeName || targetReq?.employeeId || reqId})`,
        actionDetails: `نوع الطلب: ${targetReq?.typeLabel || targetReq?.type || 'طلب عام'}`,
        onExecute: performReject
      });
    } else {
      await performReject();
    }
  };

  const handleWaive = async (reqId) => {
    const nowIso = new Date().toISOString();
    const targetReq = requests.find((r) => r && String(r.id) === String(reqId));
    if (!targetReq) return;
    const waivedReq = {
      ...targetReq,
      status: 'waived',
      waived: true,
      adminApproved: true,
      waivedAt: nowIso,
      decisionRevision: nextDecisionRevision(targetReq),
      decisionUpdatedAt: nowIso,
      updatedAt: nowIso,
      details: `${targetReq.details || ''} (🛡️ تم إعفاء الموظف من الخصم)`
    };
    const updatedRequests = (state.requests || []).map((r) => (String(r.id) === String(reqId) ? waivedReq : r));
    const updatedState = { ...state, requests: updatedRequests };
    setPendingDecisionMap((prev) => ({ ...prev, [String(reqId)]: 'approving' }));
    try {
      const res = await dispatchAtomicRequestDecision({
        currentState: state,
        nextState: updatedState,
        setState,
        payload: {
          requestId: reqId,
          decision: 'cancel',
          newStatus: 'waived',
          role: effectiveRole,
          actorName: resolvedCurrentUser?.name || 'الإدارة العليا',
          request: waivedReq
        },
        offlineOutboxMeta: {
          requestId: reqId,
          decision: 'cancel',
          newStatus: 'waived',
          reviewer: { role: effectiveRole, id: state.currentUser?.id || 'admin' },
          branchId: targetReq.branchId || targetReq.branch_id
        },
        showToast
      });
      if (res?.ok) {
        showToast?.('🛡️ تم إعفاء الموظف من الخصم المالي بنجاح');
      }
    } finally {
      setPendingDecisionMap((prev) => {
        const next = { ...prev };
        delete next[String(reqId)];
        return next;
      });
    }
  };

  const handleSendWarningEmail = async (reqId) => {
    const target = requests.find((r) => r.id === reqId);
    if (!target) return;
    const emp = (state.employees || []).find((e) => String(e.id) === String(target.employeeId));
    if (!emp) return;

    const res = await notifyEmployeeEarlyExitWarning({
      state,
      emp,
      branchName: target.branchName,
      earlyMinutes: target.earlyMinutes || 0,
      scheduledEnd: target.scheduledEnd || '—',
      timeOut: target.actualOut || '—',
      dateStr: target.date || new Date().toISOString().slice(0, 10),
      notes: 'تنبيه ولفت نظر بضرورة الالتزام بمواعيد انتظام الوردية.',
      actionType: target.suggestedAction || 'لفت نظر إداري'
    });

    if (res?.success) {
      showToast?.(`📧 تم إرسال إشعار ولفت النظر إلى بريد الموظف (${emp.name}) بنجاح`);
    } else {
      showToast?.(`⚠️ ${res?.reason || 'تعذر إرسال البريد — يرجى التحقق من إعدادات Gmail'}`);
    }
  };

  const handleDeleteSingleRequest = async (reqId) => {
    const isConfirmed = await showConfirm({
      title: 'حذف الطلب نهائياً',
      message: 'هل أنت متأكد من حذف هذا الطلب نهائياً من سجلات النظام بالكامل؟\nلا يمكن التراجع عن هذا الإجراء.',
      confirmText: 'حذف نهائي',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;
    const performDelete = async () => {
      const idStr = String(reqId);
      const rawId = idStr.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
      const updatedDeleted = Array.from(new Set([
        ...(state._deletedIds || []),
        idStr,
        rawId,
        `req_${idStr}`,
        `req_${rawId}`,
        `leave_${idStr}`,
        `leave_${rawId}`,
        `swap_${idStr}`,
        `swap_${rawId}`,
        `res_${idStr}`,
        `res_${rawId}`,
        `loan_${idStr}`,
        `loan_${rawId}`,
        `medreq_${idStr}`,
        `medreq_${rawId}`,
        `perm_${idStr}`,
        `perm_${rawId}`,
        `obj_inc_${idStr}`,
        `obj_inc_${rawId}`,
        `notif_${idStr}`,
        `notif_${rawId}`
      ])).filter(Boolean).slice(-25000);

      const matchesId = (item) => {
        if (!item) return false;
        const itemIdStr = String(item.id || '');
        const itemRaw = itemIdStr.replace(/^(req_|leave_|swap_|resig_|res_|loan_|medreq_|perm_|photo_punch_|punch_|bio_reg_|bio_reset_|eval_resp_|complaint_|roster_req_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        return itemIdStr === idStr || itemIdStr === rawId || itemRaw === idStr || (rawId && itemRaw === rawId) || (item.originalRequestId && (String(item.originalRequestId) === idStr || String(item.originalRequestId) === rawId));
      };

      const updatedState = {
        ...state,
        requests: (state.requests || []).filter((r) => !matchesId(r)),
        leaveRequests: (state.leaveRequests || []).filter((r) => !matchesId(r)),
        shiftSwaps: (state.shiftSwaps || []).filter((r) => !matchesId(r)),
        loans: (state.loans || []).filter((r) => !matchesId(r)),
        permissionRequests: (state.permissionRequests || []).filter((r) => !matchesId(r)),
        resignationRequests: (state.resignationRequests || []).filter((r) => !matchesId(r)),
        leaveHistory: (state.leaveHistory || []).filter((r) => !matchesId(r)),
        notifications: (state.notifications || []).filter((n) => !matchesId(n) && String(n.requestId || '') !== idStr && String(n.requestId || '') !== rawId),
        _deletedIds: updatedDeleted
      };

      try {
        await hardDeleteEntityFast('request', reqId);
      } catch { }

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      if (previewModalReq?.id === reqId || matchesId(previewModalReq)) setPreviewModalReq(null);
      showToast?.('🗑️ تم حذف الطلب نهائياً بنجاح');
    };

    if ((effectiveRole === 'admin' || effectiveRole === 'owner') && executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDeleteRequests',
        actionTitle: 'حذف طلب وسجل نهائياً من الأرشيف',
        actionDetails: `معرف الطلب: ${reqId}`,
        onExecute: performDelete
      });
    } else {
      await performDelete();
    }
  };

  const handleApprovePenaltyObjection = async (reqId) => {
    const performApproveObjection = async () => {
      let empId = null;
      let targetDate = null;
      let ruleTitle = '';
      const nowIso = new Date().toISOString();
      const cleanId = String(reqId).replace(/^(req_|obj_req_|obj_inc_|obj_adj_)/, '');
      const updatedRequests = requests.map((r) => {
        if (r.id === reqId || r.id === cleanId || r.id === `req_${cleanId}`) {
          empId = empId || r.employeeId;
          targetDate = targetDate || r.date;
          ruleTitle = ruleTitle || r.ruleTitle;
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            adminApproved: false,
            isReactivated: false,
            reactivatedAt: null,
            cancelledAt: nowIso,
            waivedAt: nowIso,
            cancelledBy: 'الإدارة العليا',
            decisionRevision: nextDecisionRevision(r),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            amount: 0,
            deductionMinutes: 0,
            objection: {
              ...(r.objection || {}),
              status: 'approved',
              resolvedAt: nowIso
            }
          };
        }
        return r;
      });

      const changedIncidents = [];
      const updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
        if (!inc) return inc;
        const isMatch = String(inc.id) === String(reqId) || String(inc.id) === cleanId || String(inc.id) === `late_inc_${cleanId}` ||
          (empId && targetDate && String(inc.employeeId) === String(empId) && inc.date === targetDate);
        if (isMatch) {
          const nextInc = {
            ...inc,
            ...buildWaivedIncidentFields({
              reason: 'تم قبول تظلم الموظف وإلغاء الجزاء والخصم المالي',
              nowIso,
              revision: nextDecisionRevision(inc),
              waiverSource: 'admin_objection_approval',
              waiverLabel: '👔 إلغاء بقرار الإدارة (قبول تظلم)',
              actionLabel: 'سماح (تم قبول التظلم وإلغاء الخصم)',
              objection: { ...(inc.objection || {}), status: 'approved', resolvedAt: nowIso }
            })
          };
          changedIncidents.push(nextInc);
          return nextInc;
        }
        return inc;
      });

      const changedShifts = [];
      const updatedShifts = (state.shifts || []).map((s) => {
        if (!s) return s;
        if (empId && targetDate && String(s.employeeId) === String(empId) && s.date === targetDate) {
          const nextS = {
            ...s,
            ...buildWaivedShiftFields({
              reason: 'تم قبول تظلم الموظف وإلغاء الجزاء',
              nowIso,
              revision: nextDecisionRevision(s),
              prevStatusLabel: s.statusLabel
            })
          };
          changedShifts.push(nextS);
          return nextS;
        }
        return s;
      });

      const deletedIds = new Set((state._deletedIds || []).map(String));
      const updatedAdjustments = (state.adjustments || []).filter((a) => {
        const match =
          a.id === reqId || a.id === cleanId || a.id === `adj_${reqId}` || a.id === `adj_penalty_${reqId}` ||
          a.id === `adj_pen_${reqId}` || a.id === `adj_disc_${reqId}` || a.requestId === reqId || a.requestId === cleanId ||
          (empId && String(a.employeeId) === String(empId) && (a.type === 'penalty' || a.type === 'deduction') && (a.reason === ruleTitle || a.details === ruleTitle));
        if (match) {
          if (a.id) deletedIds.add(String(a.id));
          return false;
        }
        return true;
      });

      const updatedState = {
        ...state,
        requests: updatedRequests,
        lateIncidents: updatedLateIncidents,
        shifts: updatedShifts,
        adjustments: updatedAdjustments,
        _deletedIds: Array.from(deletedIds)
      };

      const finalReqObj = updatedRequests.find(r => r && String(r.id) === String(reqId));
      setPendingDecisionMap((prev) => ({ ...prev, [String(reqId)]: 'approving' }));
      try {
        const dispatchObjRes = await dispatchAtomicRequestDecision({
          currentState: state,
          nextState: updatedState,
          setState,
          payload: {
            requestId: reqId,
            decision: 'cancel',
            newStatus: 'cancelled',
            role: effectiveRole,
            actorRole: effectiveRole,
            actorName: resolvedCurrentUser?.name || 'الإدارة العليا',
            approvedAt: nowIso,
            request: finalReqObj,
            shifts: changedShifts.length > 0 ? changedShifts : undefined,
            lateIncidents: changedIncidents.length > 0 ? changedIncidents : undefined,
            deletedIds: updatedState._deletedIds
          },
          offlineOutboxMeta: {
            requestId: reqId,
            decision: 'cancel',
            newStatus: 'cancelled',
            reviewer: { role: effectiveRole, id: state.currentUser?.id || 'admin' },
            branchId: finalReqObj?.branchId || finalReqObj?.branch_id
          },
          showToast
        });
        if (!dispatchObjRes.ok) return;
      } finally {
        setPendingDecisionMap((prev) => {
          const next = { ...prev };
          delete next[String(reqId)];
          return next;
        });
      }

      const approvedObjectionReq = (requests || []).find(r => r.id === reqId);
      if (approvedObjectionReq) {
        sendEmployeeRequestDecisionWhatsApp({
          state: updatedState,
          request: { ...approvedObjectionReq, type: 'penalty_objection', typeLabel: 'تظلم على جزاء وإلغاء الخصم' },
          status: 'approved',
          decisionNotes: 'تم قبول تظلمك وإلغاء الجزاء والخصم المالي بالكامل.',
          approverRole: 'admin'
        }).catch(err => console.warn('WhatsApp objection approve dispatch error:', err));
      }
      if (previewModalReq?.id === reqId) {
        setPreviewModalReq(prev => ({ ...prev, status: 'cancelled', isCancelled: true, objection: { ...prev.objection, status: 'approved' } }));
      }
      showToast?.('✅ تم قبول اعتراض الموظف وإلغاء الجزاء والخصم المالي تلقائياً');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: state.orgSettings?.ownerModificationLocks?.lockDeletePenalties ? 'lockDeletePenalties' : 'lockDirectBonusDeduction',
        actionTitle: 'قبول اعتراض وإلغاء جزاء مالي',
        actionDetails: 'إلغاء الخصم المالي للجزاء من راتب الموظف',
        onExecute: performApproveObjection
      });
    } else {
      await performApproveObjection();
    }
  };

  const handleRejectPenaltyObjection = async (reqId, reply = '') => {
    const performRejectObjection = async () => {
      const updatedRequests = requests.map((r) => {
        if (r.id === reqId) {
          return {
            ...r,
            objection: {
              ...(r.objection || {}),
              status: 'rejected',
              adminReply: reply || 'تمت دراسة مبررات الاعتراض وتثبيت الجزاء المالي',
              resolvedAt: new Date().toISOString()
            }
          };
        }
        return r;
      });

      const updatedState = { ...state, requests: updatedRequests };
      if (setState) setState(updatedState);

      try {
        await apiSaveSettingsSlice({ requests: updatedRequests }, null, { keepalive: true });
      } catch (err) { }

      try {
        await saveStateLocally(updatedState);
      } catch (err) { }

      if (saveState) await saveState(updatedState, { entityType: 'request', entityId: reqId }).catch(() => { });

      const rejectedObjectionReq = (requests || []).find(r => r.id === reqId);
      if (rejectedObjectionReq) {
        sendEmployeeRequestDecisionWhatsApp({
          state: updatedState,
          request: { ...rejectedObjectionReq, type: 'penalty_objection', typeLabel: 'تظلم على جزاء مالي' },
          status: 'rejected',
          decisionNotes: reply || 'تمت دراسة مبررات التظلم وتثبيت الجزاء المالي.',
          approverRole: 'admin'
        }).catch(err => console.warn('WhatsApp objection reject dispatch error:', err));
      }
      if (previewModalReq?.id === reqId) {
        setPreviewModalReq(prev => ({ ...prev, objection: { ...prev.objection, status: 'rejected', adminReply: reply } }));
      }
      showToast?.('❌ تم رفض الاعتراض وتثبيت الجزاء المالي');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockRejectRequests',
        actionTitle: 'رفض اعتراض وتثبيت الجزاء المالي',
        actionDetails: 'رفض التظلم وتثبيت الخصم المالي',
        onExecute: performRejectObjection
      });
    } else {
      await performRejectObjection();
    }
  };

  const handleReplyObjection = async (reqId, reply, isAccepted) => {
    const updatedRequests = requests.map((r) => {
      if (r.id === reqId) {
        return {
          ...r,
          objection: {
            ...r.objection,
            status: isAccepted ? 'accepted' : 'rejected',
            adminReply: reply,
            repliedAt: new Date().toISOString()
          }
        };
      }
      return r;
    });

    const updatedState = { ...state, requests: updatedRequests };
    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    if (previewModalReq?.id === reqId) {
      setPreviewModalReq(prev => ({
        ...prev,
        objection: { ...prev.objection, status: isAccepted ? 'accepted' : 'rejected', adminReply: reply }
      }));
    }
    showToast?.(isAccepted ? '✅ تم قبول الاعتراض وإلغاء الجزاء' : '❌ تم رفض الاعتراض وتثبيت الجزاء');
  };

  // 1. Clear / Hide completed requests from Higher Management screen ONLY (Excludes pending requests)
  const handleClearAdminViewOnly = async () => {
    const clearableRequests = visibleAdminRequests.filter(r => !isPendingRequest(r));
    const pendingCount = visibleAdminRequests.length - clearableRequests.length;

    if (clearableRequests.length === 0) {
      showToast?.('ℹ️ جميع الطلبات المعروضة حالياً هي طلبات قيد الاعتماد ولا يمكن إخفاؤها لحين البت فيها.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: 'تفريغ شاشة الإدارة العليا',
      message: `تأكيد تفريغ شاشة الإدارة العليا (${clearableRequests.length} طلب منجز ومرفوض):\n\n` +
        `• سيتم مسح وإخفاء الطلبات المنتهية فقط من شاشة الإدارة لترتيب الشاشة.\n` +
        (pendingCount > 0 ? `• ✅ تم استثناء وحماية (${pendingCount}) طلب قيد الاعتماد وستظل ظاهرة في شاشتك لمراجعتها.\n` : '') +
        `• لن يتم حذف أي طلبات نهائياً من النظام، ويمكنك في أي وقت الضغط على زر "عرض المؤرشف" لاستعادتها.`,
      confirmText: `تفريغ الشاشة (${clearableRequests.length})`,
      cancelText: 'إلغاء وتراجع',
      type: 'info',
      icon: '🧹'
    });
    if (!isConfirmed) return;

    const visibleIds = new Set();
    clearableRequests.forEach(r => {
      if (r && r.id) {
        const s = String(r.id);
        const raw = s.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        visibleIds.add(s);
        if (raw) {
          visibleIds.add(raw);
          visibleIds.add(`loan_${raw}`);
          visibleIds.add(`medreq_${raw}`);
          visibleIds.add(`req_${raw}`);
        }
      }
    });
    const nowIso = new Date().toISOString();

    const hideItem = (item) => {
      // استثناء الطلبات قيد الاعتماد من الإخفاء دائماً
      if (item && isPendingRequest(item)) return item;
      if (item && item.id) {
        const s = String(item.id);
        const raw = s.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        if (visibleIds.has(s) || (raw && visibleIds.has(raw))) {
          return { ...item, hiddenFromAdmin: true, updatedAt: nowIso };
        }
      }
      return item;
    };

    const updatedRequests = (state.requests || []).map(hideItem);
    const updatedLeaveRequests = (state.leaveRequests || []).map(hideItem);
    const updatedShiftSwaps = (state.shiftSwaps || []).map(hideItem);
    const updatedLoans = (state.loans || []).map(hideItem);
    const updatedResignations = (state.resignationRequests || []).map(hideItem);

    // تحديث الكاش المحلي في IndexedDB لضمان عدم ارتداد الطلبات بدون إخفاء
    putRequestsBatch(updatedRequests).catch(() => { });

    const updatedHiddenList = Array.from(new Set([
      ...(state.adminHiddenRequestIds || []),
      ...Array.from(visibleIds)
    ]));

    const updatedState = {
      ...state,
      adminHiddenRequestIds: updatedHiddenList,
      _adminHiddenUpdatedAt: nowIso,
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      shiftSwaps: updatedShiftSwaps,
      loans: updatedLoans,
      resignationRequests: updatedResignations
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.(`🧹 تم مسح وإخفاء (${clearableRequests.length}) طلب منجز مع الإبقاء على (${pendingCount}) طلب قيد الاعتماد.`);
  };

  // تفريغ ومسح شاشة نوع الطلب الحالي فقط على حدة (مع الحماية المطلقة للطلبات قيد الاعتماد)
  const handleClearCurrentTypeScreen = async () => {
    if (filterType === 'all') {
      return handleClearAdminViewOnly();
    }
    const typeLabel = REQUEST_TYPE_LABELS[filterType] || filterType;
    const clearableRequests = clearableCurrentTypeRequests;

    if (clearableRequests.length === 0) {
      showToast?.(`ℹ️ لا توجد طلبات منتهية أو مرفوضة في شاشة (${typeLabel}) لمسحها (كافة الطلبات قيد الاعتماد محمية).`);
      return;
    }

    const isConfirmed = await showConfirm({
      title: `تفريغ شاشة ${typeLabel}`,
      message: `تأكيد تفريغ ومسح شاشة (${typeLabel}) فقط:\n\n` +
        `• سيتم مسح وإخفاء (${clearableRequests.length}) طلب منجز ومرفوض خاص بـ (${typeLabel}) فقط لترتيب الشاشة.\n` +
        `• 🛡️ أمان وحماية: كافة الطلبات قيد الاعتماد محمية بنسبة 100% ولن تتأثر أو تختفي إطلاقاً.\n` +
        `• باقي أنواع الطلبات الأخرى في النظام لن تتأثر نهائياً.\n` +
        `• لن يتم حذف أي بيانات، ويمكنك في أي وقت الضغط على "عرض المؤرشف" لاستعادتها.`,
      confirmText: `تفريغ شاشة ${typeLabel} (${clearableRequests.length})`,
      cancelText: 'إلغاء وتراجع',
      type: 'info',
      icon: '🧹'
    });
    if (!isConfirmed) return;

    const targetIds = new Set();
    clearableRequests.forEach(r => {
      if (r && r.id) {
        const s = String(r.id);
        const raw = s.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        targetIds.add(s);
        if (raw) {
          targetIds.add(raw);
          targetIds.add(`loan_${raw}`);
          targetIds.add(`medreq_${raw}`);
          targetIds.add(`req_${raw}`);
        }
      }
    });

    const nowIso = new Date().toISOString();
    const hideItem = (item) => {
      if (item && isPendingRequest(item)) return item;
      if (item && item.id) {
        const s = String(item.id);
        const raw = s.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        if (targetIds.has(s) || (raw && targetIds.has(raw))) {
          return { ...item, hiddenFromAdmin: true, updatedAt: nowIso };
        }
      }
      return item;
    };

    const updatedRequests = (state.requests || []).map(hideItem);
    const updatedLeaveRequests = (state.leaveRequests || []).map(hideItem);
    const updatedShiftSwaps = (state.shiftSwaps || []).map(hideItem);
    const updatedLoans = (state.loans || []).map(hideItem);
    const updatedResignations = (state.resignationRequests || []).map(hideItem);

    putRequestsBatch(updatedRequests).catch(() => { });

    const updatedHiddenList = Array.from(new Set([
      ...(state.adminHiddenRequestIds || []),
      ...Array.from(targetIds)
    ]));

    const updatedState = {
      ...state,
      adminHiddenRequestIds: updatedHiddenList,
      _adminHiddenUpdatedAt: nowIso,
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      shiftSwaps: updatedShiftSwaps,
      loans: updatedLoans,
      resignationRequests: updatedResignations
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.(`🧹 تم تفريغ شاشة (${typeLabel}) بنجاح (${clearableRequests.length} طلب) مع حماية الطلبات المعلقة.`);
  };

  // Restore Hidden Requests in Higher Management screen
  const handleRestoreAdminView = async () => {
    const nowIso = new Date().toISOString();
    const unhideItem = (item) => (item ? { ...item, hiddenFromAdmin: false, updatedAt: nowIso } : item);

    const updatedRequests = (state.requests || []).map(unhideItem);
    const updatedLeaveRequests = (state.leaveRequests || []).map(unhideItem);
    const updatedShiftSwaps = (state.shiftSwaps || []).map(unhideItem);
    const updatedLoans = (state.loans || []).map(unhideItem);
    const updatedResignations = (state.resignationRequests || []).map(unhideItem);

    putRequestsBatch(updatedRequests).catch(() => { });

    const updatedState = {
      ...state,
      adminHiddenRequestIds: [],
      _adminHiddenUpdatedAt: nowIso,
      requests: updatedRequests,
      leaveRequests: updatedLeaveRequests,
      shiftSwaps: updatedShiftSwaps,
      loans: updatedLoans,
      resignationRequests: updatedResignations
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    setShowHiddenAdminRequests(false);
    showToast?.('↩️ تم استعادة كافة الطلبات للظهور في شاشة الإدارة العليا');
  };

  // 2. Clear / Delete Requests List from the ENTIRE system permanently (EXCLUDES PENDING REQUESTS)
  const handleClearAllRequests = async () => {
    const currentReqs = allRequests || [];
    const clearableReqs = currentReqs.filter(r => !isPendingRequest(r));
    const pendingReqs = currentReqs.filter(isPendingRequest);

    if (clearableReqs.length === 0) {
      showToast?.('ℹ️ لا توجد أي طلبات سابقة منتهية لمسحها، وجميع الطلبات الحالية قيد الاعتماد ومحمية من الحذف.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: 'مسح السجل العام للطلبات المنتهية',
      message: `⚠️ تأكيد مسح السجل العام للطلبات:\n\n` +
        `• سيتم حذف (${clearableReqs.length}) طلب منجز ومرفوض نهائياً من قاعدة البيانات والسيرفر.\n` +
        `• 🛡️ استثناء فوري: تم استثناء وحماية (${pendingReqs.length}) طلب قيد الاعتماد ولن يتم مسحها إطلاقاً لحين البت فيها.\n` +
        `• ✅ تم أرشفة رصيد وسجلات الإجازات والاستئذانات المعتمدة لضمان عدم تصفيرها.\n\n` +
        `هل تريد تأكيد مسح الطلبات المنتهية الآن؟`,
      confirmText: `مسح الطلبات المنتهية (${clearableReqs.length})`,
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🧹'
    });
    if (!isConfirmed) return;

    const performClearAllRequests = async () => {
      // 0. حصر واستخراج كافة الطلبات قيد الاعتماد بدقة لحمايتها من أي حذف
      const preservedPendingRequests = (state.requests || []).filter(isPendingRequest);
      const preservedPendingLeaves = (state.leaveRequests || []).filter(isPendingRequest);
      const preservedPendingSwaps = (state.shiftSwaps || []).filter(isPendingRequest);
      const preservedPendingLoans = (state.loans || []).filter(isPendingRequest);
      const preservedPendingResignations = (state.resignationRequests || []).filter(isPendingRequest);
      const preservedPendingPerms = (state.permissionRequests || []).filter(isPendingRequest);

      // مجموعة كافة معرفات الطلبات قيد الاعتماد لحمايتها التامة
      const pendingIdsSet = new Set();
      [
        ...preservedPendingRequests,
        ...preservedPendingLeaves,
        ...preservedPendingSwaps,
        ...preservedPendingLoans,
        ...preservedPendingResignations,
        ...preservedPendingPerms,
        ...pendingReqs
      ].forEach(r => {
        if (r && r.id) {
          const s = String(r.id);
          const raw = s.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
          pendingIdsSet.add(s);
          if (raw) {
            pendingIdsSet.add(raw);
            pendingIdsSet.add(`req_${raw}`);
            pendingIdsSet.add(`leave_${raw}`);
            pendingIdsSet.add(`swap_${raw}`);
            pendingIdsSet.add(`res_${raw}`);
            pendingIdsSet.add(`loan_${raw}`);
          }
        }
      });

      // 1. استخراج وأرشفة كافة الإجازات المعتمدة في leaveHistory لضمان عدم تصفير رصيد الإجازات المأخوذة
      const existingLeaveHistory = state.leaveHistory || [];
      const leaveMap = new Map();
      existingLeaveHistory.forEach(lh => { if (lh && lh.id) leaveMap.set(String(lh.id), lh); });

      const allCandidateLeaves = [...(state.leaveRequests || []), ...(state.requests || []), ...currentReqs];
      allCandidateLeaves.forEach((r) => {
        if (!r) return;
        const cType = String(r.type || '').trim().toLowerCase();
        const cLeaveType = String(r.leaveType || '').trim().toLowerCase();
        const isLeave = ['leave', 'leave_request', 'annual_leave', 'sick_leave', 'emergency_leave', 'unpaid_leave', 'leave_comp_off', 'comp_off', 'annual', 'sick', 'casual', 'casual_leave', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'weekly_rest'].includes(cType) || Boolean(cLeaveType) || Boolean(r.leaveType) || String(r.id || '').startsWith('req_leave_');
        const isApproved = r.status === 'approved' || r.adminApproved;
        if (isLeave && isApproved) {
          const leaveId = r.id || `lhist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
          const archivedLeave = {
            ...r,
            id: leaveId,
            status: 'approved',
            adminApproved: true,
            archivedAt: r.archivedAt || new Date().toISOString()
          };
          leaveMap.set(String(leaveId), archivedLeave);
        }
      });
      const updatedLeaveHistory = Array.from(leaveMap.values());
      const preservedLeaveIds = new Set(updatedLeaveHistory.map(lh => String(lh.id)));

      // 2. استخراج وأرشفة الاستئذانات المعتمدة لضمان عدم إلغاء الإعفاءات
      const existingPermissions = state.permissions || [];
      const permMap = new Map();
      existingPermissions.forEach(p => { if (p && p.id) permMap.set(String(p.id), p); });

      allCandidateLeaves.forEach((r) => {
        if (!r) return;
        const isPerm = r.type === 'permission' || r.type === 'late_permission' || r.type === 'early_leave' || r.type === 'إذن';
        const isApproved = r.status === 'approved' || r.adminApproved;
        if (isPerm && isApproved) {
          const permId = r.id || `perm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
          const archivedPerm = {
            ...r,
            id: permId,
            status: 'approved',
            adminApproved: true,
            archivedAt: r.archivedAt || new Date().toISOString()
          };
          permMap.set(String(permId), archivedPerm);
        }
      });
      const updatedPermissions = Array.from(permMap.values());
      const preservedPermIds = new Set(updatedPermissions.map(p => String(p.id)));

      // 3. تنظيف السلف المالية: تطهير السلف المسددة والمرفوضة واليتيمة مع الحفاظ على السلف قيد الاعتماد
      const empIdSet = new Set((state.employees || []).map(e => String(e.id)));
      const preservedLoans = (state.loans || []).filter(ln => {
        if (!ln) return false;
        // حماية السلف قيد الاعتماد دائماً
        if (isPendingRequest(ln)) return true;
        // حذف سلف الموظفين المحذوفين من النظام نهائياً
        if (ln.employeeId && !empIdSet.has(String(ln.employeeId))) return false;
        // حذف السلف المسددة بالكامل أو المرفوضة أو الملغاة
        if (ln.status === 'paid' || ln.status === 'rejected' || ln.status === 'cancelled') return false;
        // السلف المعتمدة التي ما زالت تحت السداد: يتم الإبقاء عليها في ملف الموظف والراتب مع وسم إخلائها من صندوق الوارد
        return true;
      }).map(ln => {
        if (isPendingRequest(ln)) return ln;
        return { ...ln, clearedFromRequestsInbox: true };
      });

      // 4. بناء قائمة المعرفات المحذوفة مع حماية الطلبات قيد الاعتماد فقط
      const allDeletedKeys = [];
      const allReqIdsSet = new Set();

      clearableReqs.forEach((r) => {
        if (r && r.id) {
          const idStr = String(r.id);
          if (pendingIdsSet.has(idStr) || isPendingRequest(r)) {
            return;
          }
          const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
          allReqIdsSet.add(idStr);
          if (rawId) allReqIdsSet.add(rawId);
          allDeletedKeys.push(
            idStr,
            rawId,
            `req_${idStr}`,
            `req_${rawId}`,
            `leave_${idStr}`,
            `leave_${rawId}`,
            `swap_${idStr}`,
            `swap_${rawId}`,
            `loan_${idStr}`,
            `loan_${rawId}`,
            `medreq_${idStr}`,
            `medreq_${rawId}`,
            `res_${idStr}`,
            `res_${rawId}`,
            `obj_inc_${idStr}`,
            `obj_inc_${rawId}`,
            `notif_${idStr}`,
            `notif_${rawId}`
          );
        }
      });

      const updatedDeleted = Array.from(new Set([...(state._deletedIds || []), ...allDeletedKeys])).filter(Boolean).slice(-25000);

      // 5. ربط الإجازات المعتمدة بملفات الموظفين
      const updatedEmployees = (state.employees || []).map(emp => {
        const empApprovedLeaves = updatedLeaveHistory.filter(lh =>
          String(lh.employeeId) === String(emp.id) || (emp.code && String(lh.employeeCode) === String(emp.code))
        );
        return {
          ...emp,
          leaveHistory: empApprovedLeaves
        };
      });

      const nowIso = new Date().toISOString();
      const updatedState = {
        ...state,
        employees: updatedEmployees,
        requests: preservedPendingRequests,
        leaveRequests: preservedPendingLeaves,
        shiftSwaps: preservedPendingSwaps,
        loans: preservedLoans,
        leaveHistory: updatedLeaveHistory,
        permissions: updatedPermissions,
        permissionRequests: preservedPendingPerms,
        resignationRequests: preservedPendingResignations,
        adminHiddenRequestIds: (state.adminHiddenRequestIds || []).filter(id => !pendingIdsSet.has(String(id))),
        notifications: (state.notifications || []).filter(n => {
          if (!n) return false;
          if (n.requestId && pendingIdsSet.has(String(n.requestId))) return true;
          return !n.requestId || (!allReqIdsSet.has(String(n.requestId)) && !allReqIdsSet.has(String(n.id)));
        }),
        _deletedIds: updatedDeleted,
        _requestsClearedAt: nowIso,
        _requestsUpdatedAt: nowIso
      };

      // تنفيذ التطهير الجذري السحابي والمحلي من قاعدة البيانات والسيرفر مع الحفاظ التام على الطلبات قيد الاعتماد
      try {
        const allPendingToPreserve = [
          ...preservedPendingRequests,
          ...preservedPendingLeaves,
          ...preservedPendingSwaps,
          ...preservedPendingLoans,
          ...preservedPendingResignations,
          ...preservedPendingPerms
        ];
        await purgeAllRequestsCloudAndLocal(allPendingToPreserve);
      } catch (purgeErr) {
        console.warn('[ClearAllRequests] Purge error:', purgeErr);
      }

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.(`🗑️ تم مسح الطلبات المنتهية بنجاح، وتم استثناء وحفظ (${pendingReqs.length}) طلب قيد الاعتماد!`);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockFactoryReset',
        actionTitle: 'مسح وحذف سجل الطلبات المنتهية',
        actionDetails: `الطلبات المنتهية المراد حذفها: ${clearableReqs.length} طلب (مع استثناء ${pendingReqs.length} طلب قيد الاعتماد)`,
        onExecute: performClearAllRequests
      });
    } else {
      await performClearAllRequests();
    }
  };

  // Batch Operations Handlers (Atomic Single-Roundtrip + Zero Stale Closure)
  const runBatchDecision = async (mode) => {
    if (selectedIds.size === 0) return;
    const isApproveMode = mode === 'approve';
    const isConfirmed = await showConfirm({
      title: isApproveMode ? 'اعتماد جماعي للطلبات' : 'رفض جماعي للطلبات',
      message: isApproveMode
        ? `هل أنت متأكد من اعتماد وموافقة جميع الطلبات المحددة (${selectedIds.size} طلب) دفعة واحدة؟`
        : `هل أنت متأكد من رفض جميع الطلبات المحددة (${selectedIds.size} طلب)؟`,
      confirmText: isApproveMode ? 'تأكيد الاعتماد الجماعي' : 'تأكيد الرفض',
      cancelText: 'إلغاء',
      type: isApproveMode ? 'primary' : 'danger',
      icon: isApproveMode ? '✓' : '✕'
    });
    if (!isConfirmed) return;

    const targetIds = Array.from(selectedIds);
    const idSet = new Set(targetIds.map(String));
    const pendingMark = {};
    targetIds.forEach((id) => { pendingMark[String(id)] = isApproveMode ? 'approving' : 'rejecting'; });
    setPendingDecisionMap((prev) => ({ ...prev, ...pendingMark }));

    try {
      const nowIso = new Date().toISOString();
      const actorName = resolvedCurrentUser?.name || 'الإدارة العليا (د/ سيف)';
      const batchItems = targetIds.map((id) => {
        const targetReq = allRequests.find((r) => r && String(r.id) === String(id));
        return {
          requestId: id,
          decision: mode,
          newStatus: isApproveMode ? 'approved' : 'rejected',
          request: targetReq ? {
            ...targetReq,
            status: isApproveMode ? 'approved' : 'rejected',
            adminApproved: isApproveMode,
            ...(isApproveMode ? { approvedAt: targetReq.approvedAt || nowIso, approvedBy: targetReq.approvedBy || actorName } : { rejectedAt: nowIso, rejectedBy: actorName }),
            updatedAt: nowIso
          } : undefined
        };
      });

      const updatedReqs = (state.requests || []).map((r) => {
        if (!r || !idSet.has(String(r.id))) return r;
        return {
          ...r,
          status: isApproveMode ? 'approved' : 'rejected',
          adminApproved: isApproveMode,
          ...(isApproveMode ? { approvedAt: r.approvedAt || nowIso, approvedBy: r.approvedBy || actorName } : { rejectedAt: nowIso, rejectedBy: actorName }),
          updatedAt: nowIso
        };
      });

      const batchRes = await dispatchBatchRequestDecisions({
        currentState: state,
        nextState: { ...state, requests: updatedReqs },
        setState,
        items: batchItems,
        decision: mode,
        actorName,
        showToast
      });

      if (batchRes?.ok) {
        setSelectedIds(new Set());
        showToast?.(isApproveMode ? `✅ تم اعتماد (${batchRes.response?.processedCount || targetIds.length}) طلب في معاملة واحدة` : `❌ تم رفض (${batchRes.response?.processedCount || targetIds.length}) طلب في معاملة واحدة`);
      } else if (batchRes?.mode === 'error') {
        for (const id of targetIds) {
          if (isApproveMode) await handleApprove(id);
          else await handleReject(id);
        }
        setSelectedIds(new Set());
      }
    } finally {
      setPendingDecisionMap((prev) => {
        const next = { ...prev };
        targetIds.forEach((id) => delete next[String(id)]);
        return next;
      });
    }
  };

  const handleBatchApprove = () => runBatchDecision('approve');
  const handleBatchReject = () => runBatchDecision('reject');

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    const isConfirmed = await showConfirm({
      title: 'حذف جماعي للطلبات',
      message: `هل أنت متأكد من حذف جميع الطلبات المحددة (${selectedIds.size} طلب) نهائياً من قاعدة البيانات والسجلات؟ لا يمكن التراجع.`,
      confirmText: 'تأكيد الحذف النهائي',
      cancelText: 'إلغاء',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;
    const targetIds = Array.from(selectedIds);
    for (const id of targetIds) {
      await handleDeleteSingleRequest(id);
    }
    setSelectedIds(new Set());
    showToast?.(`🗑️ تم حذف (${targetIds.length}) طلب نهائياً`);
  };

  return (
    <div className="bylaws-card fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            {REQUEST_PAGE_TITLES[filterType]?.title || `📋 إدارة طلبات ${REQUEST_TYPE_LABELS[filterType] || filterType}`}
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            {REQUEST_PAGE_TITLES[filterType]?.desc || 'معاينة كافة الطلبات، الإجازات، الأذون، السلف، الأدوية، وتبديل الورديات واتخاذ قرارات الموافقة المزدوجة'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {/* Button: Instant Cloud Sync & Refresh (Green) */}
          <button
            type="button"
            className="btn"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            style={{
              background: isRefreshing ? 'var(--surface-muted)' : '#059669',
              color: '#ffffff',
              border: '1px solid #047857',
              padding: '8px 14px',
              fontSize: '12px',
              fontWeight: '800',
              borderRadius: '8px',
              cursor: isRefreshing ? 'wait' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)',
              transition: 'all 0.2s ease'
            }}
            title="تحديث ومزامنة أحدث الطلبات من قاعدة البيانات السحابية فوراً"
          >
            <span style={{ display: 'inline-block', transform: isRefreshing ? 'rotate(360deg)' : 'none', transition: 'transform 0.6s ease' }}>🔄</span>
            <span>{isRefreshing ? 'جاري المزامنة...' : 'تحديث الطلبات'}</span>
          </button>

          {/* Button 1: Clear Current Screen (Per-Type or All) */}
          {filterType !== 'all' ? (
            <button
              type="button"
              className="btn"
              onClick={handleClearCurrentTypeScreen}
              disabled={clearableCurrentTypeRequests.length === 0}
              style={{
                background: '#2563eb',
                color: '#ffffff',
                border: '1px solid #1d4ed8',
                opacity: clearableCurrentTypeRequests.length === 0 ? 0.75 : 1,
                padding: '8px 14px',
                fontSize: '12px',
                fontWeight: '800',
                borderRadius: '8px',
                cursor: clearableCurrentTypeRequests.length > 0 ? 'pointer' : 'default',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px rgba(37, 99, 235, 0.25)',
                transition: 'all 0.2s ease'
              }}
              title={clearableCurrentTypeRequests.length > 0 ? `مسح وتفريغ طلبات (${REQUEST_TYPE_LABELS[filterType] || filterType}) المنتهية فقط (مع حماية الطلبات المعلقة)` : "لا توجد طلبات منتهية لمسحها في هذه الشاشة"}
            >
              <span>🧹 مسح شاشة {REQUEST_TYPE_LABELS[filterType] || 'هذا الطلب'} فقط</span>
              <span style={{
                background: 'rgba(0,0,0,0.25)',
                padding: '2px 7px',
                borderRadius: '99px',
                fontSize: '11px'
              }}>
                {clearableCurrentTypeRequests.length}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={handleClearAdminViewOnly}
              disabled={clearableAdminRequestsCount === 0}
              style={{
                background: '#2563eb',
                color: '#ffffff',
                border: '1px solid #1d4ed8',
                opacity: clearableAdminRequestsCount === 0 ? 0.75 : 1,
                padding: '8px 14px',
                fontSize: '12px',
                fontWeight: '800',
                borderRadius: '8px',
                cursor: clearableAdminRequestsCount > 0 ? 'pointer' : 'default',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px rgba(37, 99, 235, 0.25)',
                transition: 'all 0.2s ease'
              }}
              title={clearableAdminRequestsCount > 0 ? "مسح وتفريغ الطلبات المنتهية فقط من شاشة الإدارة العليا (مع استثناء وحفظ الطلبات قيد الاعتماد)" : "لا توجد طلبات منتهية لمسحها (الطلبات قيد الاعتماد محمية)"}
            >
              <span>🧹 مسح شاشة الإدارة فقط</span>
              <span style={{
                background: 'rgba(0,0,0,0.25)',
                padding: '2px 7px',
                borderRadius: '99px',
                fontSize: '11px'
              }}>
                {clearableAdminRequestsCount}
              </span>
            </button>
          )}

          {/* Button 2: Clear Entire System Requests List (Red) - Only appears in All Requests page */}
          {filterType === 'all' && (
            <button
              type="button"
              className="btn"
              onClick={handleClearAllRequests}
              disabled={clearableAllRequestsCount === 0}
              style={{
                background: '#ef4444',
                color: '#ffffff',
                border: '1px solid #dc2626',
                opacity: clearableAllRequestsCount === 0 ? 0.75 : 1,
                padding: '8px 14px',
                fontSize: '12px',
                fontWeight: '800',
                borderRadius: '8px',
                cursor: clearableAllRequestsCount > 0 ? 'pointer' : 'default',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px rgba(239, 68, 68, 0.25)',
                transition: 'all 0.2s ease'
              }}
              title={clearableAllRequestsCount > 0 ? "مسح وتفريغ سجل الطلبات المنتهية نهائياً من كافة شاشات النظام (مع استثناء وحفظ الطلبات قيد الاعتماد)" : "لا توجد طلبات منتهية لمسحها (الطلبات قيد الاعتماد محمية)"}
            >
              <span>🗑️ مسح السجل العام للطلبات</span>
              <span style={{
                background: 'rgba(0,0,0,0.25)',
                padding: '2px 7px',
                borderRadius: '99px',
                fontSize: '11px'
              }}>
                {clearableAllRequestsCount}
              </span>
            </button>
          )}

          {/* Button: Toggle Hidden/Archived Requests */}
          {hiddenAdminCount > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowHiddenAdminRequests(!showHiddenAdminRequests)}
              style={{
                fontSize: '12px',
                fontWeight: '700',
                padding: '6px 12px',
                color: showHiddenAdminRequests ? '#8b5cf6' : '#6d28d9',
                border: '1px dashed #c4b5fd',
                borderRadius: '8px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px'
              }}
              title="عرض أو إخفاء الطلبات التي تم مسحها من الشاشة سابقاً"
            >
              <span>{showHiddenAdminRequests ? '👁️ إخفاء المؤرشف' : `👁️ عرض المؤرشف (${filterType !== 'all' ? hiddenCurrentTypeCount : hiddenAdminCount})`}</span>
            </button>
          )}

          {hiddenAdminCount > 0 && showHiddenAdminRequests && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleRestoreAdminView}
              style={{
                fontSize: '11px',
                fontWeight: '700',
                padding: '5px 10px',
                color: '#10b981',
                border: '1px solid #10b981',
                borderRadius: '8px',
                cursor: 'pointer'
              }}
              title="إعادة كافة الطلبات الممسوحة للظهور في شاشة الإدارة"
            >
              ↩️ استعادة للظهور دائماً
            </button>
          )}
        </div>
      </div>

      {/* ── Modern Inbox Tabs Navigation Bar (4 Main Tabs) ── */}
      <div
        style={{
          display: 'flex',
          gap: '8px',
          marginBottom: '18px',
          overflowX: 'auto',
          paddingBottom: '4px',
          scrollbarWidth: 'thin'
        }}
      >
        {[
          { id: 'all', label: 'كافة الطلبات', icon: '📋', count: kpis.totalCount, color: '#3b82f6' },
          { id: 'pending', label: 'قيد الاعتماد', icon: '⏳', count: kpis.pendingCount, color: '#f59e0b' },
          { id: 'approved', label: 'المعتمدة', icon: '🟢', count: kpis.approvedCount ?? kpis.completedCount, color: '#10b981' },
          { id: 'rejected', label: 'المرفوضة', icon: '❌', count: kpis.rejectedCount, color: '#ef4444' },
          ...(kpis.outboxCount > 0 ? [{ id: 'outbox', label: 'طابور الأوفلاين والمزامنة', icon: '💾', count: kpis.outboxCount, color: '#8b5cf6' }] : [])
        ].map((tab) => {
          const isActive = inboxTab === tab.id || (tab.id === 'approved' && inboxTab === 'completed');
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setInboxTab(tab.id);
                if (tab.id === 'pending') setFilterStatus('pending');
                else if (tab.id === 'approved') setFilterStatus('approved');
                else if (tab.id === 'rejected') setFilterStatus('rejected');
                else setFilterStatus('all');
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '9px 16px',
                borderRadius: '10px',
                border: isActive ? `2px solid ${tab.color}` : '1.5px solid var(--border)',
                background: isActive ? `${tab.color}15` : 'var(--surface)',
                color: isActive ? tab.color : 'var(--text)',
                fontWeight: isActive ? '800' : '600',
                fontSize: '13px',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
                whiteSpace: 'nowrap',
                boxShadow: isActive ? `0 2px 8px ${tab.color}25` : 'none'
              }}
            >
              <span>{tab.icon}</span>
              <span>{tab.label}</span>
              <span
                style={{
                  background: isActive ? tab.color : 'var(--surface-muted)',
                  color: isActive ? '#fff' : 'var(--muted)',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  fontSize: '11px',
                  fontWeight: '800'
                }}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>



      {/* ── Search & Filter Controls Bar ── */}
      <div style={{ display: 'flex', gap: '12px', marginBottom: '18px', flexWrap: 'wrap', alignItems: 'center', background: 'var(--surface)', padding: '14px', borderRadius: '14px', border: '1px solid var(--border)' }}>
        {/* Instant Live Search */}
        <div style={{ flex: '1 1 240px', minWidth: '220px', position: 'relative' }}>
          <input
            type="text"
            placeholder="🔍 بحث فوري بالاسم، الكود، الفرع، أو التفاصيل..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '100%', padding: '8px 12px 8px 32px', borderRadius: '8px', border: '1.5px solid var(--border)', fontSize: '13px', background: 'var(--surface-muted)' }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '12px' }}
            >
              ✕
            </button>
          )}
        </div>

        {/* Filter Branch */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>🏢 الفرع:</label>
          <select
            value={filterBranch}
            onChange={(e) => setFilterBranch(e.target.value)}
            style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
          >
            <option value="all">-- جميع الفروع --</option>
            {(state.branches || []).map((b) => (
              <option key={b.id} value={b.id}>{b.name || b.branchName || `فرع ${b.id}`}</option>
            ))}
          </select>
        </div>

        {/* Filter Employee */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>👤 الموظف:</label>
          <select value={filterEmp} onChange={(e) => setFilterEmp(e.target.value)} style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}>
            <option value="all">-- جميع الموظفين --</option>
            {employees.filter(isEmployeeActive).map((e) => (
              <option key={e.id} value={e.id}>{getEmpDisplayName(e)} ({e.code})</option>
            ))}
          </select>
        </div>

        {/* Filter Date */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>📅 التاريخ:</label>
          <input
            type="date"
            value={filterDate}
            onChange={(e) => setFilterDate(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
          />
          {filterDate && (
            <button className="btn btn-ghost" style={{ padding: '2px 8px', fontSize: '11px', color: 'var(--danger)' }} onClick={() => setFilterDate('')}>✕</button>
          )}
        </div>

        {/* Filter Type */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>نوع الطلب:</label>
          <select value={filterType} onChange={(e) => setFilterType(e.target.value)} style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}>
            <option value="all">-- جميع أنواع الطلبات --</option>
            <option value="from_branch_manager">🏢 طلبات مرسلة من مدير الفرع</option>
            <option value="leave">🏖️ طلبات الإجازات (كافة الأنواع)</option>
            <option value="schedule_deviation">⚠️ عدم الالتزام بالجدول</option>
            <option value="fixed_day_hours_approval">⏳ اعتماد نقص ساعات يوم (راتب ثابت)</option>
            <option value="mobile_permission_unlock">🔑 طلبات إتاحة صلاحيات الأندرويد</option>
            <option value="manual_punch">🖐️ طلب تسجيل بصمة يدوي</option>
            <option value="overtime">⭐ ساعات إضافية</option>
            <option value="permission">⏰ أذونات وساعات الاستئذان</option>
            <option value="loan">💳 السلف المالية والنقدية</option>
            <option value="meds">💊 مشتريات الأدوية الآجلة</option>
            <option value="penalty_objection">⚖️ تظلم على جزاء داخل النظام</option>
            <option value="swap">🔄 تبديل ومناوبة الورديات</option>
            <option value="shift_adjustment">⏱️ تعديلات الشفتات والمواعيد</option>
            <option value="roster_edit">📅 تعديلات الجداول الشهرية</option>
            <option value="biometric">📸 اعتمادات البصمة والكشك (AI)</option>

            <option value="expense">📑 فواتير ومصروفات الفروع</option>
            <option value="recruitment_need">👥 طلبات احتياج توظيف للفروع</option>
            <option value="comp_off">🛋️ إجازات بدل الراحة والتشغيل</option>
            <option value="evaluation_response">📊 ردود وتحفظات التقييم</option>
            <option value="complaint">📢 الشكاوى والتظلمات الإدارية</option>
            <option value="profile_update">👤 طلبات تغيير البيانات الشخصية</option>
            <option value="penalty">⚠️ جزاءات ومخالفات لائحية</option>
          </select>
        </div>

        {/* Filter Cycle Month (الدورة الشهرية) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: filterCycleMonth !== 'all' ? 'var(--primary-light, #f0fdfa)' : 'transparent', padding: filterCycleMonth !== 'all' ? '4px 8px' : '0', borderRadius: '10px', border: filterCycleMonth !== 'all' ? '1px solid var(--primary-tint, #99f6e4)' : 'none' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold', color: filterCycleMonth !== 'all' ? '#0f766e' : 'inherit' }}>🗓️ الدورة الشهرية:</label>
          <select
            value={filterCycleMonth}
            onChange={(e) => {
              setFilterCycleMonth(e.target.value);
              if (e.target.value !== 'all' && filterDate) setFilterDate('');
            }}
            style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: filterCycleMonth !== 'all' ? '800' : '600', color: filterCycleMonth !== 'all' ? '#0f766e' : 'inherit' }}
          >
            <option value="all">♾️ جميع الدورات</option>
            {cycleOptions.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label} [{c.rangeText}]
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setFilterCycleMonth(filterCycleMonth === activeCycleMonth ? 'all' : activeCycleMonth);
              if (filterDate) setFilterDate('');
            }}
            style={{
              padding: '6px 10px',
              borderRadius: '8px',
              border: '1px solid #0d9488',
              background: filterCycleMonth === activeCycleMonth ? '#0d9488' : '#fff',
              color: filterCycleMonth === activeCycleMonth ? '#fff' : '#0d9488',
              fontSize: '12px',
              fontWeight: '800',
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
            title="تصفية الطلبات بالدورة الشهرية النشطة الحالية"
          >
            الدورة الحالية
          </button>
        </div>

        {/* Filter Status (Default: pending) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <label style={{ fontSize: '13px', fontWeight: 'bold' }}>حالة الاعتماد:</label>
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 'bold', color: filterStatus === 'pending' ? '#b45309' : 'inherit' }}>
            <option value="pending">⏳ قيد الاعتماد (الافتراضي)</option>
            <option value="all">-- جميع الحالات --</option>
            <option value="pending_admin">🟡 بانتظار الإدارة العليا</option>
            <option value="approved">🟢 معتمد نهائياً</option>
            <option value="rejected">🔴 مرفوض</option>
          </select>
        </div>

        {(filterType !== 'all' || filterBranch !== 'all' || filterEmp !== 'all' || filterDate !== '' || filterCycleMonth !== 'all' || searchQuery.trim() !== '') && (
          <button
            type="button"
            onClick={() => {
              setFilterType('all');
              setFilterBranch('all');
              setFilterEmp('all');
              setFilterDate('');
              setFilterCycleMonth('all');
              setSearchQuery('');
            }}
            style={{
              padding: '7px 12px',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              background: '#f8fafc',
              color: '#475569',
              fontSize: '12px',
              fontWeight: '800',
              cursor: 'pointer'
            }}
          >
            ↺ تصفير الفلاتر
          </button>
        )}
      </div>

      {/* ── Safeguard Banner: تنبيه وجود طلبات معلقة خارج الفلتر أو الدورة الحالية ── */}
      {(inboxTab === 'pending' || filterStatus === 'pending') && kpis.totalPendingAll > filteredRequests.length && (
        <div style={{
          background: '#fffbeb',
          border: '1.5px solid #fcd34d',
          color: '#92400e',
          padding: '10px 16px',
          borderRadius: '12px',
          marginBottom: '14px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          fontSize: '13px',
          fontWeight: '700'
        }}>
          <span>
            💡 يوجد <strong>{kpis.totalPendingAll - filteredRequests.length}</strong> طلب معلق إضافي خارج الفلتر الحالي
            {kpis.pendingOutsideCycleCount > 0 ? ` (منها ${kpis.pendingOutsideCycleCount} خارج الدورة الشهرية المحددة)` : ''}
            — إجمالي المعلق بالمنظومة: <strong>{kpis.totalPendingAll}</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              setInboxTab('pending');
              setFilterStatus('pending');
              setFilterType('all');
              setFilterBranch('all');
              setFilterEmp('all');
              setFilterDate('');
              setFilterCycleMonth('all');
              setSearchQuery('');
            }}
            style={{
              background: '#d97706',
              color: '#fff',
              border: 'none',
              padding: '5px 12px',
              borderRadius: '8px',
              fontSize: '12px',
              fontWeight: '800',
              cursor: 'pointer'
            }}
          >
            👁️ عرض كل الطلبات المعلقة ({kpis.totalPendingAll})
          </button>
        </div>
      )}

      {/* ── Batch Action Bar (العمليات الجماعية) ── */}
      {selectedIds.size > 0 && (
        <div style={{
          background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
          color: '#fff',
          padding: '12px 20px',
          borderRadius: '12px',
          marginBottom: '16px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
          border: '1px solid rgba(255,255,255,0.1)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '18px' }}>⚡</span>
            <span style={{ fontWeight: 'bold', fontSize: '14px' }}>
              تم تحديد ({selectedIds.size}) طلب
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn"
              onClick={handleBatchApprove}
              style={{ background: '#10b981', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12.5px', cursor: 'pointer' }}
            >
              ✓ اعتماد المحدد ({selectedIds.size})
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleBatchReject}
              style={{ background: '#f59e0b', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12.5px', cursor: 'pointer' }}
            >
              ✕ رفض المحدد ({selectedIds.size})
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleBatchDelete}
              style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12.5px', cursor: 'pointer' }}
            >
              🗑️ حذف المحدد نهائياً
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setSelectedIds(new Set())}
              style={{ color: '#cbd5e1', border: '1px solid #475569', padding: '6px 12px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer' }}
            >
              إلغاء التحديد
            </button>
          </div>
        </div>
      )}

      <div className="table-responsive">
        <table className="bylaws-table">
          <thead>
            <tr>
              <th style={{ width: '40px', textAlign: 'center' }}>
                <input
                  type="checkbox"
                  checked={filteredRequests.length > 0 && selectedIds.size === filteredRequests.length}
                  onChange={handleToggleSelectAll}
                  style={{ cursor: 'pointer', transform: 'scale(1.2)' }}
                  title="تحديد الكل"
                />
              </th>
              <th>تاريخ ووقت الإرسال</th>
              <th>الموظف المقدم</th>
              <th>نوع الطلب</th>
              <th>موافقة مدير الفرع</th>
              <th>حالة الإدارة العليا</th>
              <th>الإجراءات والعمليات</th>
            </tr>
          </thead>
          <tbody>
            {filteredRequests.length === 0 ? (
              <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا توجد طلبات تطابق خيارات التصفية.</td></tr>
            ) : (
              paginatedRequests.map((req) => {
                const isOldProcessed = req.status === 'approved' || req.status === 'rejected';

                return (
                  <tr key={req.id} data-id={req.id} data-req-id={req.id} style={{ background: selectedIds.has(req.id) ? 'rgba(59, 130, 246, 0.06)' : undefined }}>
                    <td style={{ textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(req.id)}
                        onChange={() => handleToggleSelect(req.id)}
                        style={{ cursor: 'pointer', transform: 'scale(1.15)' }}
                      />
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <div style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        gap: '3px',
                        background: req.isMultiDay ? 'rgba(13,148,136,0.08)' : 'var(--surface-muted)',
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: req.isMultiDay ? '1.5px solid #2dd4bf' : '1px solid var(--border)'
                      }}>
                        <span style={{ fontWeight: '900', color: req.isMultiDay ? '#0f766e' : 'var(--primary-dark)', fontSize: '13px' }}>
                          📅 {req.isMultiDay
                            ? `${req.startDate || req.dates?.[0] || ''} ➔ ${req.endDate || req.dates?.[req.dates.length - 1] || ''}`
                            : formatDateStr(getRequestDate(req))}
                        </span>
                        <span style={{ fontWeight: '800', color: req.isMultiDay ? '#0d9488' : 'var(--primary)', fontSize: '12px' }}>
                          {req.isMultiDay ? `🗓️ دفعة (${req.daysCount || req.dates?.length || req.batchDays?.length || 0} أيام)` : `⏰ ${getRequestTime(req)}`}
                        </span>
                        {(() => {
                          if (!isPendingRequestUnified(req)) return null;
                          const rDate = getUnifiedRequestDate(req);
                          if (!rDate) return null;
                          const reqCycle = getPayrollMonthForDate(rDate, state?.orgSettings);
                          if (reqCycle && activeCycleMonth && reqCycle < activeCycleMonth) {
                            const frozen = isPayrollMonthFrozen(reqCycle, state?.orgSettings);
                            return (
                              <span style={{
                                fontSize: '10.5px',
                                fontWeight: '800',
                                color: frozen ? '#991b1b' : '#b45309',
                                background: frozen ? '#fef2f2' : '#fffbeb',
                                border: `1px solid ${frozen ? '#fecaca' : '#fde68a'}`,
                                borderRadius: '6px',
                                padding: '2px 6px'
                              }}>
                                ⏳ من دورة {reqCycle}{frozen ? ' (مجمدة)' : ' — بت عاجل'}
                              </span>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </td>
                    <td style={{ fontWeight: '800' }}>
                      {(() => {
                        const isDeviceMapping = req.type === 'device_punch_mapping' || req.type === 'تعديل بصمه جهاز البصمه' || req.type === 'تعديل بصمة جهاز البصمة';
                        const emp = employees.find(e => e.id === req.employeeId || e.code === req.employeeCode || e.id === req.suggestedEmployeeId);
                        const empName = emp ? getEmpDisplayName(emp) : (req.suggestedEmployeeName || req.employeeName || (isDeviceMapping ? `بصمة غير معرّفة (PIN: ${req.devicePin || '—'})` : 'موظف'));
                        const isFromBranchMgr = Boolean(
                          req.submittedByBranchManager ||
                          req.createdRole === 'branch' ||
                          req.createdRole === 'branch_manager' ||
                          req.creatorRole === 'branch' ||
                          req.creatorRole === 'branch_manager' ||
                          req.createdBy === 'branch' ||
                          req.senderRole === 'branch'
                        );
                        return (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <span>{empName}</span>
                            {isDeviceMapping && (
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontSize: '11px',
                                fontWeight: '800',
                                color: '#4338ca',
                                background: '#ede9fe',
                                border: '1px solid #c4b5fd',
                                borderRadius: '6px',
                                padding: '2px 6px',
                                width: 'fit-content'
                              }}>
                                🎯 كشف ذكي: PIN {req.devicePin || '—'}
                              </span>
                            )}
                            {isFromBranchMgr && (
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontSize: '11px',
                                fontWeight: '800',
                                color: '#047857',
                                background: '#ecfdf5',
                                border: '1px solid #a7f3d0',
                                borderRadius: '6px',
                                padding: '2px 6px',
                                width: 'fit-content'
                              }}>
                                🏢 مرسل من مدير الفرع
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {getFormattedRequestBadge(req)}
                        {(req.type === 'fixed_day_hours_approval' || req.requestType === 'fixed_day_hours_approval') && (() => {
                          const emp = employees.find(e => e.id === req.employeeId || e.code === req.employeeCode);
                          const vm = buildFixedHoursRequestCardViewModel(req, emp);
                          return (
                            <div style={{
                              width: '100%',
                              marginTop: '4px',
                              background: '#f8fafc',
                              border: '1px solid #cbd5e1',
                              borderRadius: '6px',
                              padding: '4px 8px',
                              fontSize: '11px',
                              color: '#0f172a',
                              fontWeight: 700,
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: '6px'
                            }}>
                              <span>مجدول: <strong>{vm.scheduledHoursLabel}</strong></span>
                              <span>• المطلوب: <strong style={{ color: '#0f766e' }}>{vm.requiredHoursLabel}</strong></span>
                              <span>• الفعلي: <strong style={{ color: '#b45309' }}>{vm.actualWorkedHoursLabel}</strong></span>
                              <span>• العجز: <strong style={{ color: '#dc2626' }}>{vm.deficitHoursLabel}</strong></span>
                              <span>• الأثر: <strong style={{ color: '#991b1b' }}>{vm.dailyRateImpactLabel}</strong></span>
                            </div>
                          );
                        })()}
                        {(req.photoUrl || req.drivePhotoUrl || req.type === 'biometric_verification' || req.type === 'biometric_registration' || req.type === 'تأكيد بصمة الوجه' || req.type === 'تأكيد بصمة اليد') && (
                          <button
                            type="button"
                            onClick={() => {
                              const emp = employees.find(e => e.id === req.employeeId || e.code === req.employeeCode);
                              setLightboxPhoto({
                                url: req.photoUrl || req.drivePhotoUrl || emp?.photoUrl,
                                title: `معاينة بصمة وصورة: ${emp ? getEmpDisplayName(emp) : (req.employeeName || '')}`,
                                subtitle: `تاريخ التوثيق: ${getRequestDate(req)} • ${getRequestTime(req)}`,
                                compareUrl: emp?.photoUrl || null,
                                compareTitle: 'الصورة الرسمية المسجلة للموظف'
                              });
                            }}
                            title="معاينة الصورة الحية بالحجم الكامل ومطابقتها"
                            style={{ background: '#ccfbf1', border: '1px solid #0d9488', color: '#0f766e', borderRadius: '6px', padding: '2px 8px', fontSize: '11px', cursor: 'pointer', fontWeight: 'bold' }}
                          >
                            📸 صورة
                          </button>
                        )}
                      </div>
                    </td>
                    <td>
                      {(() => {
                        const emp = employees.find(e => e.id === req.employeeId || e.code === req.employeeCode);
                        const effectiveBranchId = req.branchId || emp?.branchesDetails?.[0]?.branchId || emp?.branchId;
                        const noManager = isBranchWithoutManager(effectiveBranchId, state) || req.managerComment === 'الفرع بدون مدير' || req.branchApprovalStatus === 'skipped' || req.managerStatus === 'skipped';
                        const isDual = isDualApprovalRequest(req, state);
                        const isDirectAdmin = isDual
                          ? (noManager || (emp && (isEmployeeBranchManager(emp, effectiveBranchId, state) || isUpperManagementEmp(emp))))
                          : (
                            noManager ||
                            req.targetApproval === 'admin_only' ||
                            req.targetApproval === 'admin' ||
                            ['loan', 'advance', 'credit_medicine', 'eval_edit_request', 'complaint', 'penalty_objection', 'objection', 'biometric_registration', 'biometric_reset', 'fixed_day_hours_approval'].includes(req.type) ||
                            req.branchNotRequired ||
                            req.isDirectToAdmin ||
                            shouldRouteDirectToAdmin(emp, effectiveBranchId, state, req)
                          );

                        // 1. الأولوية الأولى: هل الطلب صادر ومرسل من مدير الفرع؟
                        const isFromBranchMgr = Boolean(
                          req.submittedByBranchManager ||
                          req.createdRole === 'branch' ||
                          req.createdRole === 'branch_manager' ||
                          req.creatorRole === 'branch' ||
                          req.creatorRole === 'branch_manager' ||
                          req.createdBy === 'branch' ||
                          req.senderRole === 'branch' ||
                          req.submittedBy === 'branch_manager' ||
                          req.submittedBy === 'branch' ||
                          req.branchManagerStatus === 'branch_sent' ||
                          req.branchStatus === 'branch_sent' ||
                          req.type === 'disciplinary_penalty' ||
                          req.type === 'roster_update' ||
                          req.type === 'roster_edit' ||
                          req.type === 'roster_edit_request' ||
                          (typeof req.details === 'string' && (req.details.includes('قام مدير فرع') || req.details.includes('مدير الفرع')))
                        );
                        if (isFromBranchMgr) {
                          return (
                            <span style={{
                              color: '#047857',
                              fontWeight: '800',
                              background: '#ecfdf5',
                              padding: '4px 10px',
                              borderRadius: '8px',
                              border: '1px solid #a7f3d0',
                              fontSize: '12px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}>
                              <span>🏢</span>
                              <span>مرسل من مدير الفرع</span>
                            </span>
                          );
                        }

                        if (noManager) {
                          return (
                            <span style={{ color: '#0284c7', fontWeight: '800', background: '#e0f2fe', padding: '4px 8px', borderRadius: '6px', border: '1px solid #bae6fd', fontSize: '12px' }}>
                              🏢 الفرع بدون مدير
                            </span>
                          );
                        }
                        if (isDirectAdmin) {
                          return (
                            <span style={{ color: 'var(--muted)', fontSize: '12px', background: 'rgba(148, 163, 184, 0.14)', padding: '4px 8px', borderRadius: '6px', fontWeight: '700', border: '1px solid var(--border)' }}>
                              🔒 غير موجهة لمدير الفرع
                            </span>
                          );
                        }
                        if (req.branchApproved || req.branchApprovalStatus === 'approved' || req.managerStatus === 'approved' || req.branchDecision === 'approved') {
                          const branchActor = resolveBranchDecisionActor(req, state);
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }}>
                              <span style={{ color: '#16a34a', fontWeight: '700', background: '#f0fdf4', padding: '3px 8px', borderRadius: '6px', border: '1px solid #bbf7d0', fontSize: '12px' }}>🟢 معتمد من الفرع</span>
                              <span style={{ fontSize: '10.5px', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                👤 {branchActor.name}
                              </span>
                            </div>
                          );
                        }
                        if (req.branchRejected || req.branchApprovalStatus === 'rejected' || req.managerStatus === 'rejected' || req.branchDecision === 'rejected' || (req.branchApproved === false && (req.branchRejectedAt || req.branchDecision))) {
                          const branchActor = resolveBranchDecisionActor(req, state);
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }}>
                              <span style={{ color: '#dc2626', fontWeight: '700', background: '#fef2f2', padding: '3px 8px', borderRadius: '6px', border: '1px solid #fecaca', fontSize: '12px' }}>❌ لم يوافق (محال للإدارة)</span>
                              <span style={{ fontSize: '10.5px', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                👤 {branchActor.name}
                              </span>
                            </div>
                          );
                        }
                        return <span style={{ color: '#d97706', fontWeight: '700', background: '#fffbeb', padding: '3px 8px', borderRadius: '6px', border: '1px solid #fde68a', fontSize: '12px' }}>⏳ بانتظار الفرع</span>;
                      })()}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                        {(req.status === 'approved' || req.adminApproved === true || req.status === 'paid' || req.status === 'partial') ? (
                          (() => {
                            const mgmtActor = resolveHigherManagementActor(req, state);
                            return (
                              <>
                                <span className="approval-status-badge approved" style={{ background: '#dcfce7', color: '#15803d', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>
                                  {parseFloat(req.paidAmount) >= (parseFloat(req.amount || req.totalAmount) || 0) && (parseFloat(req.amount || req.totalAmount) || 0) > 0
                                    ? '🟢 مسدد بالكامل'
                                    : (parseFloat(req.paidAmount) > 0 ? '🟢 سلفة معتمدة (سداد جزئي)' : '🟢 معتمد نهائياً')}
                                </span>
                                <span style={{ fontSize: '10.5px', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: '700' }}>
                                  👤 {mgmtActor.name}
                                </span>
                                {String(req.decidedVia || '').startsWith('wa_') && (
                                  <span style={{ fontSize: '10px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', padding: '1px 6px', borderRadius: '6px', fontWeight: 800 }}>
                                    📱 معتمد عبر واتساب
                                  </span>
                                )}
                              </>
                            );
                          })()
                        ) : req.status === 'rejected' ? (
                          (() => {
                            const mgmtActor = resolveHigherManagementActor(req, state);
                            return (
                              <>
                                <span className="approval-status-badge rejected" style={{ background: '#fee2e2', color: '#b91c1c', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>
                                  🔴 مرفوض نهائياً
                                </span>
                                <span style={{ fontSize: '10.5px', color: '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: '700' }}>
                                  👤 {mgmtActor.name}
                                </span>
                                {String(req.decidedVia || '').startsWith('wa_') && (
                                  <span style={{ fontSize: '10px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', padding: '1px 6px', borderRadius: '6px', fontWeight: 800 }}>
                                    📱 مرفوض عبر واتساب
                                  </span>
                                )}
                              </>
                            );
                          })()
                        ) : req.status === 'cancelled' ? (
                          <span className="approval-status-badge cancelled">⚪ ملغي</span>
                        ) : (req.branchRejected || req.branchApprovalStatus === 'rejected' || req.managerStatus === 'rejected' || req.branchDecision === 'rejected') ? (
                          <span className="approval-status-badge pending" style={{ background: '#ffedd5', color: '#c2410c', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>
                            ⏳ قيد نظر الإدارة (لم يوافق الفرع)
                          </span>
                        ) : (req.branchApproved || req.branchApprovalStatus === 'approved') ? (
                          <span className="approval-status-badge pending" style={{ background: '#fef3c7', color: '#b45309', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>
                            🟡 بانتظار الإدارة العليا (وافق الفرع)
                          </span>
                        ) : (
                          <span className="approval-status-badge pending" style={{ background: '#fef9c3', color: '#a16207', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px' }}>⏳ قيد المراجعة</span>
                        )}

                        {/* Delivery / Outbox Receipt Indicator */}
                        {req.status === 'pending_local' ? (
                          <span style={{ fontSize: '10.5px', background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: '700' }}>
                            💾 أوفلاين (محفوظ محلياً)
                          </span>
                        ) : (req.status === 'queued' || req.status === 'syncing') ? (
                          <span style={{ fontSize: '10.5px', background: '#dbeafe', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: '700' }}>
                            🔄 جارٍ المزامنة
                          </span>
                        ) : req.sent_at ? (
                          <span style={{ fontSize: '10px', background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: '600' }}>
                            📤 متزامن سحابياً
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <button
                          className="btn btn-ghost"
                          style={{ padding: '4px 10px', fontSize: '12px', border: '1px solid var(--border)' }}
                          onClick={() => handleOpenPreview(req)}
                        >
                          👁️ معاينة الطلب
                        </button>

                        {/* Hide approve and reject buttons if request is already approved or rejected or cancelled */}
                        {!(req.status === 'approved' || req.status === 'paid' || req.status === 'partial' || req.adminApproved || req.status === 'rejected' || req.status === 'cancelled') && (() => {
                          const rowPendingAction = pendingDecisionMap[String(req.id)];
                          return (
                            <>
                              <button
                                className="btn btn-start"
                                disabled={Boolean(rowPendingAction)}
                                style={{ padding: '4px 10px', fontSize: '12px', opacity: rowPendingAction ? 0.7 : 1 }}
                                onClick={() => handleApprove(req.id)}
                              >
                                {rowPendingAction === 'approving' ? '⏳ جاري...' : '✓ موافقة'}
                              </button>
                              <button
                                className="btn btn-ghost"
                                disabled={Boolean(rowPendingAction)}
                                style={{ padding: '4px 10px', fontSize: '12px', color: 'var(--danger)', opacity: rowPendingAction ? 0.7 : 1 }}
                                onClick={() => handleReject(req.id)}
                              >
                                {rowPendingAction === 'rejecting' ? '⏳ جاري...' : '✕ رفض'}
                              </button>
                            </>
                          );
                        })()}

                        <button
                          className="del-btn"
                          style={{ padding: '4px 8px', fontSize: '11.5px' }}
                          title="حذف الطلب نهائياً من السجل"
                          onClick={() => handleDeleteSingleRequest(req.id)}
                        >
                          🗑️ حذف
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

      {/* ── شريط التنقل بين الصفحات لمنع تجمد الواجهة (Pagination Bar) ── */}
      {filteredRequests.length > PAGE_SIZE && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '12px 18px',
          background: 'var(--surface, #ffffff)',
          borderTop: '1px solid var(--border, #e2e8f0)',
          borderRadius: '0 0 12px 12px',
          flexWrap: 'wrap',
          gap: '12px',
          marginTop: '4px'
        }}>
          <div style={{ fontSize: '13px', color: 'var(--text-secondary, #64748b)', fontWeight: 600 }}>
            عرض {((safeCurrentPage - 1) * PAGE_SIZE) + 1} إلى {Math.min(safeCurrentPage * PAGE_SIZE, filteredRequests.length)} من إجمالي {filteredRequests.length} طلب
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={safeCurrentPage <= 1}
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              style={{ padding: '6px 14px', fontSize: '13px', fontWeight: 700, cursor: safeCurrentPage <= 1 ? 'not-allowed' : 'pointer' }}
            >
              ◀ السابق
            </button>
            <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text, #0f172a)', padding: '0 8px' }}>
              صفحة {safeCurrentPage} من {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={safeCurrentPage >= totalPages}
              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
              style={{ padding: '6px 14px', fontSize: '13px', fontWeight: 700, cursor: safeCurrentPage >= totalPages ? 'not-allowed' : 'pointer' }}
            >
              التالي ▶
            </button>
          </div>
        </div>
      )}

      {previewModalReq && (() => {
        const empObj = employees.find(e => String(e.id) === String(previewModalReq.employeeId) || (previewModalReq.employeeCode && String(e.code) === String(previewModalReq.employeeCode)));
        const branches = state.branches || [];
        const effectiveReqBranchId = previewModalReq.branchId || empObj?.branchesDetails?.[0]?.branchId || empObj?.branchId;
        const branchObj = branches.find(b => String(b.id) === String(effectiveReqBranchId) || String(b.branchCode) === String(effectiveReqBranchId) || b.name === effectiveReqBranchId);
        const targetEmpObj = employees.find(e => String(e.id) === String(previewModalReq.targetEmpId || previewModalReq.targetEmployeeId || previewModalReq.peerEmployeeId));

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

        // Calculate leave days count accurately (Universal SSOT Kernel)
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
        const isShiftAdjustment = previewModalReq.type === 'shift_adjustment';
        const isCompOffGrant = previewModalReq.type === 'comp_off_grant';
        const isPermission = ['permission', 'permission_request', 'إذن', 'late_permission', 'early_leave'].includes(previewModalReq.type) || Boolean(previewModalReq.permType);
        const isLoan = ['loan', 'advance', 'meds', 'credit_medicine'].includes(previewModalReq.type);
        const isSwap = ['swap', 'shift_swap', 'shift_edit'].includes(previewModalReq.type);
        const isPunch = ['punch_correction', 'manual_punch', 'attendance_punch', 'تأكيد بصمة الوجه', 'تأكيد بصمة اليد', 'biometric_verification', 'device_punch_mapping', 'تعديل بصمه جهاز البصمه'].includes(previewModalReq.type);
        const isBiometricVerification = previewModalReq.type === 'biometric_verification' || previewModalReq.type === 'تأكيد بصمة الوجه' || previewModalReq.type === 'تأكيد بصمة اليد';
        const isDevicePunchMapping = previewModalReq.type === 'device_punch_mapping' || previewModalReq.type === 'تعديل بصمه جهاز البصمه' || previewModalReq.type === 'تعديل بصمة جهاز البصمة';
        const isDisciplinaryViolation = previewModalReq.type === 'disciplinary_penalty' ||
          previewModalReq.type === 'violation' ||
          previewModalReq.subType === 'disciplinary_penalty' ||
          String(previewModalReq.id || '').startsWith('disc_');
        const isPenalty = previewModalReq.type === 'penalty' || isDisciplinaryViolation;
        const isPlainAdj = isPlainAdjustmentRequest(previewModalReq);
        const isPenaltyObjection = previewModalReq.type === 'penalty_objection' || previewModalReq.type === 'objection' || Boolean(previewModalReq.penaltyId) || Boolean(previewModalReq.objection);
        const isRoster = ['roster_update', 'roster_edit', 'roster_edit_request', 'shift_adjustment'].includes(previewModalReq.type);
        const isComplaint = ['complaint', 'eval_edit_request'].includes(previewModalReq.type);
        const isProfileUpdate = ['profile_update', 'profile_edit', 'profile_update_request'].includes(previewModalReq.type) || String(previewModalReq.type || '').includes('profile');
        const isOvertime = previewModalReq.type === 'overtime' || previewModalReq.type === 'overtime_request' || previewModalReq.type === 'إضافي';
        const isScheduleDeviation = previewModalReq.type === 'schedule_deviation' || previewModalReq.type === 'عدم الالتزام بالجدول';
        const isFixedDayHoursApproval = previewModalReq.type === 'fixed_day_hours_approval' || previewModalReq.requestType === 'fixed_day_hours_approval';
        const isMobilePermissionUnlock = previewModalReq.type === 'mobile_permission_unlock' || previewModalReq.requestType === 'mobile_permission_unlock';
        const isExpense = ['expense', 'financial_expense', 'financial_alert', 'invoice'].includes(previewModalReq.type) ||
          previewModalReq.subType === 'invoice' ||
          Boolean(previewModalReq.transactionId) ||
          String(previewModalReq.id || '').startsWith('req_fin_') ||
          String(previewModalReq.id || '').startsWith('req_tx_');
        const isRecruitmentNeed = ['recruitment_need', 'staff_recruitment_request'].includes(previewModalReq.type) || previewModalReq.subType === 'recruitment_need';

        const totalAmount = parseFloat(previewModalReq.amount) || 0;
        const monthlyDed = parseFloat(previewModalReq.monthlyDeduction || previewModalReq.installmentAmount) || 0;
        const isInstallment = previewModalReq.loanType === 'installments' || previewModalReq.isInstallment || (monthlyDed > 0 && monthlyDed < totalAmount) || (parseInt(previewModalReq.installmentsCount, 10) > 1);
        const installmentsCount = previewModalReq.installmentsCount || previewModalReq.monthsCount || (monthlyDed > 0 ? Math.ceil(totalAmount / monthlyDed) : 1);

        const isDual = isDualApprovalRequest(previewModalReq, state);
        const isBranchNotReq = isDual
          ? (empObj && (isEmployeeBranchManager(empObj, effectiveReqBranchId, state) || isUpperManagementEmp(empObj)))
          : (
            previewModalReq.targetApproval === 'admin_only' ||
            previewModalReq.targetApproval === 'admin' ||
            isLoan ||
            isExpense ||
            isRecruitmentNeed ||
            isComplaint ||
            isPenaltyObjection ||
            isProfileUpdate ||
            isFixedDayHoursApproval ||
            isMobilePermissionUnlock ||
            previewModalReq.branchNotRequired ||
            previewModalReq.isDirectToAdmin ||
            shouldRouteDirectToAdmin(empObj, effectiveReqBranchId, state, previewModalReq)
          );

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
                maxWidth: 'min(1000px, 96vw)',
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
                    <h3 style={{ margin: 0, fontSize: '18px', color: 'var(--primary-dark)', fontWeight: 'bold' }}>
                      تفاصيل ومعاينة الطلب الكاملة
                    </h3>
                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                      معرف الطلب: <span dir="ltr" style={{ unicodeBidi: 'isolate' }}>#{previewModalReq.id}</span>
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {getFormattedRequestBadge(previewModalReq)}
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

                {/* 1. Employee & Branch Information Card */}
                <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                  <h4 style={{ margin: '0 0 12px', color: 'var(--text)', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {isExpense ? '🏢 بيانات الفرع ومقدم الفاتورة / المصروف:' : isRecruitmentNeed ? '🏢 بيانات الفرع ومقدم طلب الاحتياج:' : '👤 بيانات الموظف ومقدم الطلب:'}
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>{isExpense ? 'مقدم الفاتورة / المسؤول:' : isRecruitmentNeed ? 'مقدم الطلب (مدير الفرع):' : 'اسم الموظف:'}</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)', fontSize: '14px' }}>
                        {empObj ? getEmpDisplayName(empObj) : ((previewModalReq.employeeName && previewModalReq.employeeName !== 'branch_manager' && previewModalReq.employeeName !== 'branch') ? previewModalReq.employeeName : (previewModalReq.submittedBy && previewModalReq.submittedBy !== 'branch_manager' && previewModalReq.submittedBy !== 'branch' ? previewModalReq.submittedBy : (isExpense || isRecruitmentNeed ? 'مدير الفرع' : 'غير معروف')))}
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
                        🏢 {branchObj?.name ? (branchObj.name.startsWith('فرع') ? branchObj.name : `فرع ${branchObj.name}`) : (previewModalReq.branchName || empObj?.branchName || 'الفرع الرئيسي')}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>المسمى الوظيفي:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                        💼 {isExpense ? (empObj?.jobTitle || 'مدير فرع') : (empObj?.jobTitle || 'كادر وظيفي')}
                      </div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>تاريخ ووقت الإرسال:</span>
                      <div style={{ fontWeight: 'bold', color: 'var(--primary-dark)' }}>
                        📅 {formatDateStr(previewModalReq.createdAt || previewModalReq.date)} • ⏰ {formatTimeStr(previewModalReq.createdAt || previewModalReq.time, previewModalReq.time)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Approvals Status, Timeline Stepper & Attribution Audit Trail Cards */}
                {(() => {
                  const branchStage = resolveBranchStageDisplay(previewModalReq, state, {
                    isBranchNotReq,
                    isWithoutManager: isBranchWithoutManager(effectiveReqBranchId, state)
                  });
                  const higherMgmtTs = resolveHigherMgmtStageTimestamp(previewModalReq);
                  const branchBadgePalette = branchStage.kind === 'rejected'
                    ? { color: '#b91c1c', background: '#fee2e2', border: '1px solid #fecaca' }
                    : branchStage.kind === 'approved' || branchStage.kind === 'submitted'
                      ? { color: '#047857', background: '#ecfdf5', border: '1px solid #a7f3d0' }
                      : branchStage.kind === 'auto_admin'
                        ? { color: '#1d4ed8', background: '#eff6ff', border: '1px solid #bfdbfe' }
                        : branchStage.kind === 'without_manager'
                          ? { color: '#0284c7', background: '#e0f2fe', border: '1px solid #bae6fd' }
                          : branchStage.kind === 'admin_only'
                            ? { color: '#64748b', background: '#f1f5f9', border: '1px solid #e2e8f0' }
                            : { color: '#b45309', background: '#fef3c7', border: '1px solid #fde68a' };

                  return (
                    <>
                      <ApprovalTimelineStepper
                        req={previewModalReq}
                        branchStage={branchStage}
                        higherMgmtTimestamp={higherMgmtTs}
                      />

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px', marginBottom: '4px' }}>

                        {/* Branch Manager Decision Card */}
                        <div style={{
                          background: '#f8fafc',
                          padding: '14px 16px',
                          borderRadius: '12px',
                          border: '1px solid #e2e8f0',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px'
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '800', color: '#475569', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>🏢</span>
                              <span>موقف اعتماد مدير الفرع:</span>
                            </span>
                            <span style={{ ...branchBadgePalette, padding: '3px 9px', borderRadius: '8px', fontSize: '12px', fontWeight: '800' }}>
                              {branchStage.badgeText}
                            </span>
                          </div>

                          {branchStage.showDetailsBox && (
                            <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ color: '#64748b' }}>{branchStage.actorLabel || '👤 المسؤول المعتمد:'}</span>
                                <strong style={{ color: '#0f172a' }}>{branchStage.actor?.name || 'مدير الفرع'}</strong>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ color: '#64748b' }}>🏷️ الصفة والصلاحية:</span>
                                <span style={{ color: '#0369a1', fontWeight: '700' }}>{branchStage.actor?.role || 'مدير فرع'}</span>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ color: '#64748b' }}>{branchStage.timestampLabel || '⏱️ التوقيت بالثانية:'}</span>
                                <span style={{ color: '#334155', direction: 'rtl', fontWeight: '700' }}>
                                  {branchStage.timestamp ? formatArabicDateTime(branchStage.timestamp) : (branchStage.fallbackTimeText || '—')}
                                </span>
                              </div>
                              {previewModalReq.branchManagerNotes && (
                                <div style={{ marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #e2e8f0', color: '#475569' }}>
                                  <span>💬 ملاحظات الفرع: </span>
                                  <strong>{previewModalReq.branchManagerNotes}</strong>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Higher Management Decision Card */}
                        <div style={{
                          background: '#f8fafc',
                          padding: '14px 16px',
                          borderRadius: '12px',
                          border: '1px solid #e2e8f0',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px'
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '800', color: '#475569', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>👑</span>
                              <span>موقف اعتماد الإدارة العليا:</span>
                            </span>
                            {(() => {
                              if (previewModalReq.status === 'approved' || previewModalReq.adminApproved) {
                                return <span style={{ color: '#15803d', background: '#dcfce7', padding: '3px 9px', borderRadius: '8px', border: '1px solid #bbf7d0', fontSize: '12px', fontWeight: '800' }}>🟢 معتمد نهائياً ومطبق</span>;
                              }
                              if (previewModalReq.status === 'rejected') {
                                return <span style={{ color: '#b91c1c', background: '#fee2e2', padding: '3px 9px', borderRadius: '8px', border: '1px solid #fecaca', fontSize: '12px', fontWeight: '800' }}>🔴 مرفوض من الإدارة العليا</span>;
                              }
                              if (previewModalReq.branchRejected || previewModalReq.branchApprovalStatus === 'rejected' || previewModalReq.managerStatus === 'rejected' || previewModalReq.branchDecision === 'rejected') {
                                return <span style={{ color: '#c2410c', background: '#ffedd5', padding: '3px 9px', borderRadius: '8px', border: '1px solid #fed7aa', fontSize: '12px', fontWeight: '700' }}>⏳ قيد نظر الإدارة (لم يوافق الفرع)</span>;
                              }
                              return <span style={{ color: '#b45309', background: '#fef3c7', padding: '3px 9px', borderRadius: '8px', border: '1px solid #fde68a', fontSize: '12px', fontWeight: '700' }}>🟡 بانتظار قرار الإدارة العليا</span>;
                            })()}
                          </div>

                          {/* Higher Management Approver Details if decided */}
                          {(previewModalReq.status === 'approved' || previewModalReq.status === 'rejected' || previewModalReq.adminApproved || previewModalReq.approvedAt || previewModalReq.rejectedAt) && (() => {
                            const mgmtActor = resolveHigherManagementActor(previewModalReq, state);
                            return (
                              <div style={{ background: '#ffffff', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span style={{ color: '#64748b' }}>👤 المسؤول المعتمد:</span>
                                  <strong style={{ color: '#0f172a' }}>
                                    {mgmtActor.name}
                                  </strong>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span style={{ color: '#64748b' }}>🏷️ الصفة والصلاحية:</span>
                                  <span style={{ color: previewModalReq.status === 'rejected' ? '#b91c1c' : '#15803d', fontWeight: '700' }}>
                                    {mgmtActor.role}
                                  </span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span style={{ color: '#64748b' }}>⏱️ التوقيت بالثانية:</span>
                                  <span style={{ color: '#334155', direction: 'rtl', fontWeight: '700' }}>
                                    {higherMgmtTs ? formatArabicDateTime(higherMgmtTs) : '—'}
                                  </span>
                                </div>
                                {(previewModalReq.adminNotes || previewModalReq.rejectionReason) && (
                                  <div style={{ marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #e2e8f0', color: '#475569' }}>
                                    <span>💬 ملاحظات الإدارة: </span>
                                    <strong>{previewModalReq.adminNotes || previewModalReq.rejectionReason}</strong>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </>
                  );
                })()}

                {/* 3. Specific Details Based on Request Type */}

                {/* ── LEAVE DETAILS ── */}
                {isLeave && (
                  <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    <h4 style={{ margin: '0 0 10px', color: 'var(--success)', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🏖️ تفاصيل الإجازة المطلوبة:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>نوع الإجازة:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)', fontSize: '14px' }}>
                          {getResolvedLeaveTypeLabel(previewModalReq)}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>تاريخ البدء:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                          📅 {formatCleanDate(previewModalReq.startDate || previewModalReq.date)} {previewModalReq.startDate && `(${arabicWeekday(previewModalReq.startDate)})`}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>تاريخ الانتهاء:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                          📅 {formatCleanDate(previewModalReq.endDate || previewModalReq.date || previewModalReq.startDate)} {previewModalReq.endDate && `(${arabicWeekday(previewModalReq.endDate)})`}
                        </div>
                      </div>
                      <div style={{ background: 'var(--success-tint)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--success)' }}>
                        <span style={{ fontSize: '12px', color: 'var(--success)', fontWeight: 'bold' }}>إجمالي عدد أيام الإجازة:</span>
                        <div style={{ fontWeight: '900', color: 'var(--success)', fontSize: '16px' }}>
                          ⏱️ {calculateLeaveDays()} أيام
                        </div>
                      </div>
                    </div>

                    <LeaveCycleHistoryAndControls
                      req={previewModalReq}
                      employee={empObj}
                      state={state}
                      canEditLeaveType={isHigherMgmtOrOwner}
                      selectedLeaveType={previewLeaveTypeChoice}
                      onSelectLeaveType={setPreviewLeaveTypeChoice}
                      onSaveLeaveType={handleSavePreviewLeaveType}
                      canEditDuration={isHigherMgmtOrOwner}
                      selectedStartDate={previewLeaveStartChoice}
                      selectedEndDate={previewLeaveEndChoice}
                      selectedDaysCount={previewLeaveDaysChoice}
                      onChangeDatesAndDays={({ startDate, endDate, daysCount }) => {
                        setPreviewLeaveStartChoice(startDate);
                        setPreviewLeaveEndChoice(endDate);
                        setPreviewLeaveDaysChoice(daysCount);
                      }}
                      onSaveLeaveAttributes={handleSavePreviewLeaveAttributes}
                      isSaving={isSavingPreviewAttr}
                      isCycleFrozen={isPayrollMonthFrozen(
                        getPayrollMonthForDate(String(previewModalReq.startDate || previewModalReq.date || '').slice(0, 10), state?.orgSettings),
                        state?.orgSettings
                      ) && effectiveRole !== 'owner'}
                    />
                  </div>
                )}

                {/* ── LOAN / ADVANCE / MEDS DETAILS (مع إمكانية تعديل الإدارة العليا قبل الاعتماد) ── */}
                {isLoan && (
                  <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: 'var(--primary)', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        💳 تفاصيل السلفة / الدواء الآجل المطلوب:
                      </h4>
                      {previewModalReq.status !== 'approved' && previewModalReq.status !== 'rejected' && (
                        <button
                          type="button"
                          className="btn"
                          style={{
                            padding: '5px 12px',
                            fontSize: '12px',
                            background: isEditingLoan ? 'var(--primary)' : 'var(--surface)',
                            color: isEditingLoan ? '#fff' : 'var(--primary)',
                            border: '1px solid var(--primary)',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontWeight: 'bold',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}
                          onClick={() => setIsEditingLoan(!isEditingLoan)}
                        >
                          {isEditingLoan ? '✕ إلغاء التعديل واستعادة الطلب الأصلي' : '✏️ تعديل مبلغ أو أقساط السلفة قبل الاعتماد'}
                        </button>
                      )}
                    </div>

                    {/* Summary Card */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: isEditingLoan ? '14px' : '0' }}>
                      <div style={{ background: 'var(--primary-tint)', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--primary)' }}>
                        <span style={{ fontSize: '12px', color: 'var(--primary)', fontWeight: 'bold' }}>المبلغ المطلوب من الموظف:</span>
                        <div style={{ fontWeight: '900', color: 'var(--primary)', fontSize: '17px' }}>
                          💰 {previewModalReq.originalAmount || previewModalReq.amount || previewModalReq.totalAmount} ج.م
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>نظام السداد المطلوب:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)', fontSize: '13.5px' }}>
                          {isInstallment ? '📆 سلفة مقسطة على عدة شهور' : '💵 سلفة شهرية (خصم دفعة واحدة)'}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>عدد الأقساط:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                          {installmentsCount} شهر / قسط
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>قيمة الخصم الشهري (القسط):</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--primary)', fontSize: '14px' }}>
                          {monthlyDed > 0 ? `${monthlyDed} ج.م / شهر` : `${totalAmount} ج.م`}
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                          {isInstallment ? '📅 شهر بدء أول قسط:' : '📅 شهر الاستحقاق (دورة الخصم):'}
                        </span>
                        {isHigherMgmtOrOwner && previewModalReq.status !== 'approved' && previewModalReq.status !== 'rejected' ? (
                          <div style={{ marginTop: '3px' }}>
                            <input
                              type="month"
                              value={loanCustomDueMonth}
                              onChange={(e) => setLoanCustomDueMonth(e.target.value)}
                              style={{ padding: '4px 8px', borderRadius: '6px', border: '1.5px solid var(--primary)', fontWeight: 'bold', fontSize: '13px', color: '#0f766e', background: 'var(--surface)' }}
                            />
                            {loanCustomDueMonth && isPayrollMonthFrozen(loanCustomDueMonth, state.orgSettings || {}) && (
                              <small style={{ color: '#dc2626', fontWeight: 'bold', display: 'block', marginTop: '2px' }}>
                                🔒 دورة مجمدة
                              </small>
                            )}
                          </div>
                        ) : (
                          <div style={{ fontWeight: 'bold', color: '#0f766e', fontSize: '13.5px' }}>
                            {previewModalReq.dueMonth || previewModalReq.firstInstallmentMonth || previewModalReq.startMonth || getPayrollMonthForDate(String(previewModalReq.date || previewModalReq.createdAt || '').slice(0, 10), state.orgSettings || {})}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Medicines Detail Table if Credit Medicine */}
                    {(() => {
                      const medItemsList = previewModalReq.medicines || previewModalReq.medsItems || previewModalReq.items || previewModalReq.medsDetails || [];
                      if (medItemsList.length === 0) return null;

                      return (
                        <div style={{ marginTop: '14px', background: 'var(--surface)', padding: '12px 14px', borderRadius: '10px', border: '1.5px solid var(--primary)', boxShadow: 'var(--shadow-sm)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                            <h5 style={{ margin: 0, color: 'var(--primary)', fontSize: '13.5px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>💊</span>
                              <span>بيان وقائمة الأصناف والأدوية المطلوبة بالآجل ({medItemsList.length} صنف):</span>
                            </h5>
                            <span style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--primary)', background: 'var(--primary-tint)', padding: '3px 10px', borderRadius: '6px' }}>
                              إجمالي تكلفة الأصناف: {fmt(previewModalReq.totalAmount || previewModalReq.amount || totalAmount)} ج.م
                            </span>
                          </div>
                          <div className="table-responsive">
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center' }}>
                              <thead>
                                <tr style={{ background: 'var(--surface-muted)', color: 'var(--primary)', fontWeight: 'bold' }}>
                                  <th style={{ padding: '6px', border: '1px solid var(--border)', width: '6%' }}>#</th>
                                  <th style={{ padding: '6px 12px', border: '1px solid var(--border)', width: '42%', textAlign: 'right' }}>اسم الدواء / الصنف</th>
                                  <th style={{ padding: '6px', border: '1px solid var(--border)', width: '18%' }}>سعر الوحدة</th>
                                  <th style={{ padding: '6px', border: '1px solid var(--border)', width: '14%' }}>الكمية</th>
                                  <th style={{ padding: '6px', border: '1px solid var(--border)', width: '20%' }}>الإجمالي الصافي</th>
                                </tr>
                              </thead>
                              <tbody>
                                {medItemsList.map((item, idx) => {
                                  const itemPrice = parseFloat(item.price) || 0;
                                  const itemQty = parseFloat(item.qty || item.quantity) || 1;
                                  const itemTotal = itemPrice * itemQty;
                                  return (
                                    <tr key={item.id || idx} style={{ background: idx % 2 === 0 ? 'var(--surface)' : 'var(--surface-muted)' }}>
                                      <td style={{ padding: '6px', border: '1px solid var(--border)' }}>{idx + 1}</td>
                                      <td style={{ padding: '6px 12px', border: '1px solid var(--border)', textAlign: 'right', fontWeight: 'bold', color: 'var(--primary)' }}>
                                        {item.name || item.title || 'دواء / صنف'}
                                      </td>
                                      <td style={{ padding: '6px', border: '1px solid var(--border)' }}>{fmt(itemPrice)} ج.م</td>
                                      <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: 'bold' }}>{itemQty}</td>
                                      <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: 'bold', color: 'var(--primary)' }}>
                                        {fmt(itemTotal)} ج.م
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                              <tfoot>
                                <tr style={{ background: 'var(--surface-muted)', fontWeight: 'bold', color: 'var(--primary)', fontSize: '12.5px' }}>
                                  <td colSpan="4" style={{ padding: '6px 12px', border: '1px solid var(--border)', textAlign: 'right' }}>
                                    المجموع الكلي المطلوب للأدوية:
                                  </td>
                                  <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: '900', color: 'var(--primary)' }}>
                                    {fmt(previewModalReq.totalAmount || previewModalReq.amount || totalAmount)} ج.م
                                  </td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Badge if Modified by Admin */}
                    {previewModalReq.adminModified && (
                      <div style={{ marginTop: '12px', background: 'var(--accent-tint)', border: '1px solid var(--accent)', padding: '10px 14px', borderRadius: '8px', fontSize: '13px', color: 'var(--accent)' }}>
                        <strong>⚠️ قرار وتعديل الإدارة العليا: </strong>
                        تم تعديل المبلغ المعتمد إلى <strong>{previewModalReq.amount} ج.م</strong>
                        {previewModalReq.adminNotes && ` — (${previewModalReq.adminNotes})`}
                      </div>
                    )}

                    {/* Interactive Admin Edit Form */}
                    {isEditingLoan && (
                      <div style={{ marginTop: '14px', background: 'var(--surface)', border: '2px solid var(--primary)', padding: '14px', borderRadius: '10px', boxShadow: 'var(--shadow-sm)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px', color: 'var(--primary)', fontWeight: 'bold', fontSize: '13.5px' }}>
                          <span>✏️</span>
                          <span>لوحة تعديل وتخصيص السلفة المعتمدة من الإدارة العليا:</span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', alignItems: 'flex-end' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                              المبلغ المعتمد النهائي (ج.م) *
                            </label>
                            <input
                              type="number"
                              min="1"
                              value={loanCustomAmount}
                              onChange={(e) => {
                                const val = e.target.value;
                                setLoanCustomAmount(val);
                                if (loanCustomType === 'installment' && parseInt(loanCustomMonths, 10) > 1 && val) {
                                  setLoanCustomMonthlyDed(String(Math.ceil(parseFloat(val) / parseInt(loanCustomMonths, 10))));
                                } else {
                                  setLoanCustomMonthlyDed(val);
                                }
                              }}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1.5px solid var(--primary)', fontWeight: 'bold', fontSize: '14px', color: 'var(--primary)', background: 'var(--surface-muted)' }}
                            />
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                              نظام السداد والخصم
                            </label>
                            <select
                              value={loanCustomType}
                              onChange={(e) => {
                                const t = e.target.value;
                                setLoanCustomType(t);
                                if (t === 'monthly') {
                                  setLoanCustomMonths('1');
                                  setLoanCustomMonthlyDed(loanCustomAmount);
                                } else {
                                  const m = loanCustomMonths === '1' ? '2' : loanCustomMonths;
                                  setLoanCustomMonths(m);
                                  if (loanCustomAmount) {
                                    setLoanCustomMonthlyDed(String(Math.ceil(parseFloat(loanCustomAmount) / parseInt(m, 10))));
                                  }
                                }
                              }}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px' }}
                            >
                              <option value="monthly">💵 سلفة شهرية (خصم دفعة واحدة بالراتب)</option>
                              <option value="installment">📆 سلفة مقسطة على عدة شهور</option>
                            </select>
                          </div>

                          {loanCustomType === 'installment' && (
                            <div>
                              <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                                عدد الأقساط (شهور)
                              </label>
                              <input
                                type="number"
                                min="2"
                                max="36"
                                value={loanCustomMonths}
                                onChange={(e) => {
                                  const m = e.target.value;
                                  setLoanCustomMonths(m);
                                  if (loanCustomAmount && parseInt(m, 10) > 0) {
                                    setLoanCustomMonthlyDed(String(Math.ceil(parseFloat(loanCustomAmount) / parseInt(m, 10))));
                                  }
                                }}
                                style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px' }}
                              />
                            </div>
                          )}

                          {loanCustomType === 'installment' && (
                            <div>
                              <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                                القسط الشهري المستقطع (ج.م)
                              </label>
                              <input
                                type="number"
                                min="1"
                                value={loanCustomMonthlyDed}
                                onChange={(e) => setLoanCustomMonthlyDed(e.target.value)}
                                style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 'bold', color: '#166534' }}
                              />
                            </div>
                          )}

                          <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                              {loanCustomType === 'installment' ? '📅 شهر بدء أول قسط' : '📅 شهر استحقاق السلفة الشهرية'}
                            </label>
                            <input
                              type="month"
                              value={loanCustomDueMonth}
                              onChange={(e) => setLoanCustomDueMonth(e.target.value)}
                              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1.5px solid var(--primary)', fontSize: '13px', fontWeight: 'bold', color: '#0f766e' }}
                            />
                            {loanCustomDueMonth && isPayrollMonthFrozen(loanCustomDueMonth, state.orgSettings || {}) && (
                              <small style={{ color: '#dc2626', fontWeight: 'bold', display: 'block', marginTop: '2px' }}>
                                🔒 دورة شهر ({loanCustomDueMonth}) مجمدة
                              </small>
                            )}
                          </div>
                        </div>

                        <div style={{ marginTop: '10px' }}>
                          <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '4px' }}>
                            📝 ملاحظة / توجيه الإدارة العليا بخصوص التعديل (تظهر للموظف وفي مسير الرواتب):
                          </label>
                          <input
                            type="text"
                            placeholder="مثال: تمت الموافقة على 700 ج.م بدلاً من 1000 ج.م بناءً على تعليمات الإدارة"
                            value={loanCustomNotes}
                            onChange={(e) => setLoanCustomNotes(e.target.value)}
                            style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '13px' }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── PERMISSION DETAILS ── */}
                {isPermission && (() => {
                  const permDurationTxt = (() => {
                    if (previewModalReq.hours) return formatPermissionDurationArabic(previewModalReq.hours);
                    if (previewModalReq.durationMinutes) return formatPermissionDurationArabic(previewModalReq.durationMinutes / 60);
                    if (previewModalReq.durationText) return previewModalReq.durationText;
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
                            📅 {previewModalReq.date || previewModalReq.startDate || '—'} {(previewModalReq.date || previewModalReq.startDate) && `(${arabicWeekday(previewModalReq.date || previewModalReq.startDate)})`}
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
                        canEditCompensation={isHigherMgmtOrOwner}
                        selectedCompensation={previewPermCompChoice}
                        onSelectCompensation={setPreviewPermCompChoice}
                        onSaveCompensation={handleSavePreviewPermissionComp}
                        canEditDuration={isHigherMgmtOrOwner}
                        selectedHours={previewPermHoursChoice}
                        syncTimeRange={previewPermSyncTimeRange}
                        onChangeHours={setPreviewPermHoursChoice}
                        onToggleSyncTimeRange={setPreviewPermSyncTimeRange}
                        onSaveDuration={handleSavePreviewPermissionDuration}
                        isSaving={isSavingPreviewAttr}
                        isCycleFrozen={isPayrollMonthFrozen(
                          getPayrollMonthForDate(String(previewModalReq.date || previewModalReq.startDate || '').slice(0, 10), state?.orgSettings),
                          state?.orgSettings
                        ) && effectiveRole !== 'owner'}
                      />
                    </div>
                  );
                })()}

                {/* ── SHIFT SWAP DETAILS ── */}
                {isSwap && (
                  <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#a855f7', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🔄 تفاصيل تبديل الشيفت والراحات بين الموظفين:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
                      <div style={{ background: 'var(--surface)', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                        <span style={{ fontSize: '12px', color: '#a855f7', fontWeight: 'bold' }}>1. الموظف الطالب (الطرف الأول):</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)', marginTop: '2px' }}>
                          {previewModalReq.employeeName || empObj?.name || 'مقدم الطلب'} {empObj?.code ? `(كود: ${empObj.code})` : ''}
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--muted)', marginTop: '4px' }}>
                          📅 تاريخ شيفت الموظف: <strong>{previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date || '—'}</strong> {(previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date) && `(${arabicWeekday(previewModalReq.requesterDate || previewModalReq.startDate || previewModalReq.date)})`}
                        </div>
                      </div>

                      <div style={{ background: 'var(--surface)', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                        <span style={{ fontSize: '12px', color: '#a855f7', fontWeight: 'bold' }}>2. الزميل البديل (الطرف الثاني):</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)', marginTop: '2px' }}>
                          {previewModalReq.targetEmpName || targetEmpObj?.name || 'الزميل البديل'} {targetEmpObj?.code ? `(كود: ${targetEmpObj.code})` : ''}
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--muted)', marginTop: '4px' }}>
                          📅 تاريخ شيفت الزميل: <strong>{previewModalReq.targetDate || previewModalReq.peerDate || '—'}</strong> {(previewModalReq.targetDate || previewModalReq.peerDate) && `(${arabicWeekday(previewModalReq.targetDate || previewModalReq.peerDate)})`}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── PUNCH CORRECTION / MANUAL PUNCH DETAILS ── */}
                {isPunch && (
                  previewModalReq.isMultiDay || (Array.isArray(previewModalReq.batchDays) && previewModalReq.batchDays.length > 0) || (Array.isArray(previewModalReq.dates) && previewModalReq.dates.length > 1) ? (
                    <div style={{ background: '#f0fdfa', padding: '18px', borderRadius: '14px', border: '1.5px solid #2dd4bf', boxShadow: '0 4px 14px rgba(13, 148, 136, 0.08)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <h4 style={{ margin: 0, color: '#0f766e', fontSize: '15px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                          🗓️ تفاصيل طلب تعديل البصمات لعدة أيام ({previewModalReq.daysCount || previewModalReq.batchDays?.length || previewModalReq.dates?.length} أيام):
                        </h4>
                        <span style={{ background: '#ccfbf1', color: '#0f766e', border: '1px solid #99f6e4', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: 800 }}>
                          دفعة متعددة الأيام
                        </span>
                      </div>

                      {/* KPI Summary Cards */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', marginBottom: '14px' }}>
                        <div style={{ background: '#ffffff', padding: '10px', borderRadius: '10px', border: '1px solid #ccfbf1', textAlign: 'center' }}>
                          <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block' }}>إجمالي الأيام</span>
                          <strong style={{ fontSize: '17px', color: '#0f766e' }}>{previewModalReq.daysCount || previewModalReq.batchDays?.length || previewModalReq.dates?.length} أيام</strong>
                        </div>
                        <div style={{ background: '#ffffff', padding: '10px', borderRadius: '10px', border: '1px solid #ccfbf1', textAlign: 'center' }}>
                          <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block' }}>الفترة الزمنية</span>
                          <strong style={{ fontSize: '12.5px', color: '#0f172a', direction: 'ltr', display: 'inline-block' }}>
                            {previewModalReq.startDate || previewModalReq.dates?.[0]} ➔ {previewModalReq.endDate || previewModalReq.dates?.[previewModalReq.dates?.length - 1]}
                          </strong>
                        </div>
                        <div style={{ background: '#ffffff', padding: '10px', borderRadius: '10px', border: '1px solid #ccfbf1', textAlign: 'center' }}>
                          <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block' }}>إجمالي الساعات</span>
                          <strong style={{ fontSize: '17px', color: '#16a34a' }}>⏱️ {previewModalReq.netHours || previewModalReq.actualWorkedHours || previewModalReq.hours || previewModalReq.regularHours || '—'} س</strong>
                        </div>
                        {parseFloat(previewModalReq.overtimeHours) > 0 && (
                          <div style={{ background: '#fef3c7', padding: '10px', borderRadius: '10px', border: '1px solid #fde68a', textAlign: 'center' }}>
                            <span style={{ fontSize: '11.5px', color: '#92400e', display: 'block' }}>إضافي معتمد</span>
                            <strong style={{ fontSize: '17px', color: '#b45309' }}>⭐ +{previewModalReq.overtimeHours} س</strong>
                          </div>
                        )}
                      </div>

                      {/* Multi-Day Table */}
                      <div className="table-responsive" style={{ maxHeight: '280px', overflowY: 'auto', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#ffffff' }}>
                        <table className="bylaws-table" style={{ width: '100%', fontSize: '12.5px', margin: 0 }}>
                          <thead>
                            <tr style={{ background: '#f0fdf4', color: '#166534', position: 'sticky', top: 0, zIndex: 1 }}>
                              <th style={{ width: '35px', textAlign: 'center' }}>#</th>
                              <th>التاريخ</th>
                              <th>اليوم</th>
                              <th style={{ textAlign: 'center' }}>وقت الحضور</th>
                              <th style={{ textAlign: 'center' }}>وقت الانصراف</th>
                              <th style={{ textAlign: 'center' }}>البريك</th>
                              <th style={{ textAlign: 'center' }}>صافي الساعات</th>
                              <th style={{ textAlign: 'center' }}>الإضافي</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(previewModalReq.batchDays || (previewModalReq.dates || []).map(d => ({ date: d, timeIn: previewModalReq.timeIn, timeOut: previewModalReq.timeOut, breakHours: previewModalReq.breakHours }))).map((dItem, idx) => {
                              const dDate = dItem.date || dItem;
                              const dTimeIn = dItem.timeIn || previewModalReq.timeIn || '—';
                              const dTimeOut = dItem.timeOut || previewModalReq.timeOut || '—';
                              const dBreak = dItem.breakHours !== undefined ? dItem.breakHours : (previewModalReq.breakHours || 0);
                              const dHours = dItem.netHours !== undefined ? dItem.netHours : (dItem.hours || '—');
                              const dOt = dItem.overtimeHours || 0;
                              return (
                                <tr key={dDate || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                  <td style={{ textAlign: 'center', color: '#64748b', fontWeight: 'bold' }}>{idx + 1}</td>
                                  <td style={{ fontWeight: 700 }}>{dDate}</td>
                                  <td>{arabicWeekday(dDate)}</td>
                                  <td style={{ textAlign: 'center' }}>
                                    <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
                                      {dTimeIn}
                                    </span>
                                  </td>
                                  <td style={{ textAlign: 'center' }}>
                                    <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
                                      {dTimeOut}
                                    </span>
                                  </td>
                                  <td style={{ textAlign: 'center', color: '#b45309' }}>
                                    {parseFloat(dBreak) > 0 ? `${dBreak} س` : '—'}
                                  </td>
                                  <td style={{ textAlign: 'center', fontWeight: 800, color: '#0d9488' }}>
                                    {dHours !== '—' ? `${dHours} س` : '—'}
                                  </td>
                                  <td style={{ textAlign: 'center' }}>
                                    {parseFloat(dOt) > 0 ? (
                                      <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 6px', borderRadius: '4px', fontWeight: 700, fontSize: '11px' }}>
                                        +{dOt} س
                                      </span>
                                    ) : (
                                      <span style={{ color: '#94a3b8' }}>—</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                      <h4 style={{ margin: '0 0 10px', color: 'var(--success)', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        🖐️ تفاصيل تسجيل / تعديل البصمة اليدوية:
                      </h4>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                        <div>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>نوع البصمة:</span>
                          <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                            {previewModalReq.punchType === 'full' ? 'حضور وانصراف (وردية كاملة)' : previewModalReq.punchType === 'in' ? 'تسجيل حضور فقط' : previewModalReq.punchType === 'out' ? 'تسجيل انصراف فقط' : 'تعديل توقيت بصمة'}
                          </div>
                        </div>
                        <div>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>تاريخ البصمة:</span>
                          <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                            📅 {previewModalReq.date || '—'} {previewModalReq.date && `(${arabicWeekday(previewModalReq.date)})`}
                          </div>
                        </div>
                        <div>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>وقت الحضور والانصراف:</span>
                          <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                            من <strong>{previewModalReq.timeIn || '—'}</strong> إلى <strong>{previewModalReq.timeOut || '—'}</strong>
                          </div>
                        </div>
                        <div>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>ساعات البريك المخصومة:</span>
                          <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                            ☕ {previewModalReq.breakHours !== undefined ? previewModalReq.breakHours : 0} ساعة
                          </div>
                        </div>
                        {(() => {
                          const tIn = previewModalReq.timeIn;
                          const tOut = previewModalReq.timeOut;
                          const bH = Math.max(0, parseFloat(previewModalReq.breakHours) || 0);
                          let realGrossHours = 0;
                          let realNetHours = 0;

                          if (tIn && tOut && String(tOut).trim() !== '' && String(tOut).trim() !== '—') {
                            const [inH, inM] = String(tIn).split(':').map(Number);
                            const [outH, outM] = String(tOut).split(':').map(Number);
                            if (!isNaN(inH) && !isNaN(outH)) {
                              let diff = (outH * 60 + (outM || 0)) - (inH * 60 + (inM || 0));
                              if (diff <= 0 || previewModalReq.isOvernight) diff += 24 * 60;
                              realGrossHours = Math.round((diff / 60) * 100) / 100;
                              realNetHours = Math.max(0, Math.round((realGrossHours - bH) * 100) / 100);
                            }
                          }

                          if (!realNetHours) {
                            realNetHours = parseFloat(
                              previewModalReq.actualWorkedHours !== undefined
                                ? previewModalReq.actualWorkedHours
                                : previewModalReq.netHours !== undefined
                                  ? previewModalReq.netHours
                                  : previewModalReq.grossHours !== undefined
                                    ? (parseFloat(previewModalReq.grossHours) - bH)
                                    : previewModalReq.hours || 0
                            ) || 0;
                          }

                          if (!realNetHours && !previewModalReq.hours && !previewModalReq.regularHours) return null;

                          const schedH = parseFloat(previewModalReq.scheduledHours) || (empObj?.workHoursPerDay ? parseFloat(empObj.workHoursPerDay) : 8);
                          const regH = previewModalReq.regularHours !== undefined
                            ? parseFloat(previewModalReq.regularHours)
                            : Math.min(realNetHours, schedH);
                          const otH = previewModalReq.overtimeHours !== undefined
                            ? parseFloat(previewModalReq.overtimeHours)
                            : Math.max(0, Math.round((realNetHours - regH) * 100) / 100);

                          return (
                            <div style={{ background: 'var(--success-tint)', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid var(--success)', gridColumn: 'span 2' }}>
                              <span style={{ fontSize: '12px', color: 'var(--success)', fontWeight: 'bold' }}>صافي ساعات العمل المحسوبة:</span>
                              <div style={{ fontWeight: '900', color: 'var(--success)', fontSize: '18px', marginTop: '2px' }}>
                                ⏱️ {realNetHours.toFixed(2)} ساعة
                              </div>
                              {otH > 0 && (
                                <div style={{ fontSize: '11.5px', marginTop: '4px', color: '#15803d', fontWeight: 700 }}>
                                  (أساسي: {regH.toFixed(2)} س + إضافي: {otH.toFixed(2)} س)
                                </div>
                              )}
                              {bH > 0 && (
                                <div style={{ fontSize: '11px', marginTop: '2px', color: 'var(--muted)' }}>
                                  (إجمالي التواجد: {realGrossHours > 0 ? realGrossHours.toFixed(2) : (realNetHours + bH).toFixed(2)} س - بريك: {bH.toFixed(2)} س)
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  )
                )}

                {/* ── BIOMETRIC VERIFICATION / PHOTO PUNCH DETAILS ── */}
                {isBiometricVerification && (
                  <div style={{ background: '#f0fdfa', padding: '18px', borderRadius: '14px', border: '1.5px solid #2dd4bf', boxShadow: '0 4px 14px rgba(13, 148, 136, 0.1)', marginTop: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#0f766e', fontSize: '15px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        📸 تفاصيل طلب اعتماد الحضور بالصورة الحية:
                      </h4>
                      <span style={{ background: '#ccfbf1', color: '#0f766e', border: '1px solid #99f6e4', padding: '3px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 700 }}>
                        {previewModalReq.actionBadge || previewModalReq.typeLabel || 'اعتماد بالصورة'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '16px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e', fontWeight: 600 }}>نوع الإجراء المطلوب:</span>
                        <div style={{ fontWeight: 800, color: '#115e59', fontSize: '14px' }}>
                          {previewModalReq.targetAction === 'shift_start' ? '🟢 تسجيل دخول (بداية الوردية)' :
                            previewModalReq.targetAction === 'shift_end' ? '🔴 تسجيل خروج (نهاية الوردية)' :
                              previewModalReq.targetAction === 'break_start' ? '☕ بدء استراحة (بريك)' :
                                previewModalReq.targetAction === 'break_end' ? '⏱️ انتهاء استراحة (بريك)' :
                                  (previewModalReq.actionLabel || previewModalReq.targetAction || 'بصمة حية')}
                        </div>
                      </div>

                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e', fontWeight: 600 }}>وقت وتاريخ التوثيق بالكشك:</span>
                        <div style={{ fontWeight: 800, color: '#115e59' }}>
                          🕒 {previewModalReq.time || '—'} بتاريخ {previewModalReq.date || '—'}
                        </div>
                      </div>

                      <div>
                        <span style={{ fontSize: '12px', color: '#0f766e', fontWeight: 600 }}>فرع التوثيق:</span>
                        <div style={{ fontWeight: 800, color: '#115e59' }}>
                          🏢 {previewModalReq.branchName || branchObj?.name || 'الفرع'}
                        </div>
                      </div>
                    </div>

                    {/* Side-by-Side Face Comparison */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px', background: '#ffffff', padding: '14px', borderRadius: '12px', border: '1px solid #ccfbf1' }}>
                      {/* Enrolled Profile Photo */}
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                          👤 الصورة الرسمية المسجلة للموظف:
                        </div>
                        {empObj?.photoUrl ? (
                          <img
                            src={empObj.photoUrl}
                            alt="الصورة الرسمية"
                            style={{ width: '130px', height: '130px', objectFit: 'cover', borderRadius: '12px', border: '2px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.06)', cursor: 'pointer' }}
                            title="انقر لتكبير الصورة ومقارنتها"
                            onClick={() => setLightboxPhoto({
                              url: empObj.photoUrl,
                              title: `الصورة الرسمية المسجلة - ${empObj.name || previewModalReq.employeeName || ''}`,
                              compareUrl: (previewModalReq.photoUrl || previewModalReq.drivePhotoUrl) || null,
                              compareTitle: 'صورة الكشك الملتقطة'
                            })}
                          />
                        ) : (
                          <div style={{ width: '130px', height: '130px', borderRadius: '12px', background: '#f1f5f9', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '36px', margin: '0 auto', border: '2px dashed #cbd5e1' }}>
                            👤
                          </div>
                        )}
                      </div>

                      {/* Captured Kiosk Live Photo */}
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', padding: '0 8px' }}>
                          <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#0f766e' }}>
                            📸 الصورة الملتقطة بالكشك:
                          </span>
                          {previewModalReq.drivePhotoUrl && (
                            <a href={previewModalReq.drivePhotoUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: '12px', color: '#0284c7', textDecoration: 'none', fontWeight: 700 }}>
                              ☁️ فتح الدرايف ↗
                            </a>
                          )}
                        </div>
                        {(previewModalReq.photoUrl || previewModalReq.drivePhotoUrl) ? (
                          <img
                            src={previewModalReq.photoUrl || previewModalReq.drivePhotoUrl}
                            alt="صورة الكشك"
                            style={{ width: '100%', maxHeight: '180px', objectFit: 'contain', borderRadius: '12px', border: '2px solid #0d9488', background: '#000', cursor: 'pointer' }}
                            title="انقر لتكبير صورة الكشك ومقارنتها"
                            onClick={() => setLightboxPhoto({
                              url: previewModalReq.photoUrl || previewModalReq.drivePhotoUrl,
                              title: `صورة الكشك الحية - ${previewModalReq.employeeName || ''} (${previewModalReq.date || ''} ${previewModalReq.time || ''})`,
                              compareUrl: empObj?.photoUrl || null,
                              compareTitle: 'الصورة الرسمية للموظف'
                            })}
                          />
                        ) : (
                          <div style={{ height: '130px', borderRadius: '12px', background: '#f8fafc', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px dashed #cbd5e1' }}>
                            لا توجد صورة متوفرة
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* ── DEVICE PUNCH MAPPING / AUTO-HEURISTIC DETAILS (تعديل بصمة جهاز البصمة) ── */}
                {isDevicePunchMapping && (
                  <div style={{ background: '#f5f3ff', padding: '18px', borderRadius: '14px', border: '1.5px solid #8b5cf6', boxShadow: '0 4px 14px rgba(139, 92, 246, 0.1)', marginTop: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#6d28d9', fontSize: '15.5px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span>📟</span>
                        <span>تعديل بصمة جهاز البصمة (نظام الكشف الذكي Auto-Heuristic):</span>
                      </h4>
                      <span style={{ background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: 800 }}>
                        {previewModalReq.status === 'approved' ? '🟢 تم الربط والاعتماد' : '🔍 رصد حركة غير معرّفة'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '16px' }}>
                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '11.5px', color: '#6d28d9', fontWeight: 600 }}>جهاز البصمة:</span>
                        <div style={{ fontWeight: 800, color: '#4c1d95', fontSize: '14px', marginTop: '2px' }}>
                          🏢 {previewModalReq.deviceName || previewModalReq.deviceSerial || 'جهاز بيومتري'}
                        </div>
                        <div style={{ fontSize: '11px', color: '#7c3aed', marginTop: '2px' }}>
                          الرقم التسلسلي: {previewModalReq.deviceSerial || previewModalReq.deviceId || '—'}
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '11.5px', color: '#6d28d9', fontWeight: 600 }}>فرع الماكينة:</span>
                        <div style={{ fontWeight: 800, color: '#4c1d95', fontSize: '14px', marginTop: '2px' }}>
                          📍 {previewModalReq.branchName || branchObj?.name || 'الفرع'}
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '11.5px', color: '#6d28d9', fontWeight: 600 }}>رقم المستخدم بالماكينة (PIN):</span>
                        <div style={{ fontWeight: 900, color: '#4338ca', fontSize: '20px', marginTop: '2px' }}>
                          🔢 {previewModalReq.devicePin || previewModalReq.pin || '—'}
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '11.5px', color: '#6d28d9', fontWeight: 600 }}>وقت وتاريخ البصمة:</span>
                        <div style={{ fontWeight: 800, color: '#4c1d95', fontSize: '14px', marginTop: '2px' }}>
                          🕒 {previewModalReq.time || '—'} بتاريخ {previewModalReq.date || '—'}
                        </div>
                        <div style={{ fontSize: '11px', color: '#7c3aed', marginTop: '2px' }}>
                          النوع: {previewModalReq.verifyType === 'FACE' ? 'بصمة وجه 👤' : 'بصمة إصبع 👆'}
                        </div>
                      </div>
                    </div>

                    {/* Auto-Heuristic Suggestion Box */}
                    <div style={{ background: '#ffffff', padding: '14px 16px', borderRadius: '12px', border: '1.5px solid #a78bfa', marginBottom: '16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                        <span style={{ fontSize: '18px' }}>🎯</span>
                        <span style={{ fontSize: '14px', fontWeight: 800, color: '#5b21b6' }}>
                          تحليل الذكاء الاصطناعي (Auto-Heuristic Matcher):
                        </span>
                        {previewModalReq.matchConfidence === 'high' && (
                          <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                            تطابق مؤكد بنسبة عالية جداً ⚡
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '13px', color: '#334155', lineHeight: 1.6, background: '#f8fafc', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        {previewModalReq.matchReason || previewModalReq.details || 'رصد حركة بصمة غير مربوطة بموظف في قاعدة بيانات البصمات'}
                      </div>
                    </div>

                    {/* Modification Controls before approval */}
                    {previewModalReq.status === 'pending' && (
                      <div style={{ background: '#ffffff', padding: '16px', borderRadius: '12px', border: '1.5px solid #c4b5fd' }}>
                        <div style={{ fontWeight: 800, color: '#4c1d95', fontSize: '13.5px', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>⚙️</span>
                          <span>إعدادات اعتماد وربط البصمة بالموظف:</span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '5px' }}>
                              👤 الموظف المراد ربط الـ PIN به وتطبيق البصمة له:
                            </label>
                            <select
                              value={mappingSelectedEmpId}
                              onChange={(e) => setMappingSelectedEmpId(e.target.value)}
                              style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #8b5cf6', fontSize: '13px', fontWeight: 700 }}
                            >
                              <option value="">-- اختر موظفاً من القائمة --</option>
                              {employees.map(e => (
                                <option key={e.id} value={e.id}>
                                  {e.name} (كود: {e.code || '—'}) {e.branchName ? `· ${e.branchName}` : ''}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: 'var(--text)', marginBottom: '5px' }}>
                              🔄 نوع الإجراء المطلوب تطبيقه على الوردية:
                            </label>
                            <select
                              value={mappingActionType}
                              onChange={(e) => setMappingActionType(e.target.value)}
                              style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #8b5cf6', fontSize: '13px', fontWeight: 700 }}
                            >
                              <option value="auto">🎯 تلقائي ذكي (إغلاق الوردية المفتوحة أو فتح وردية جديدة)</option>
                              <option value="shift_end">🔴 تسجيل انصراف وإغلاق الوردية النشطة فورياً</option>
                              <option value="shift_start">🟢 تسجيل حضور وفتح وردية عمل جديدة</option>
                            </select>
                          </div>
                        </div>

                        <div style={{ marginTop: '12px', fontSize: '12px', color: '#6d28d9', background: '#ede9fe', padding: '8px 12px', borderRadius: '6px' }}>
                          💡 <strong>ملاحظة هامة:</strong> عند الاعتماد سيتم ربط رقم PIN ({previewModalReq.devicePin}) بهذا الموظف دائماً في ذاكرة النظام، وسيتم تحديث وتصحيح كافة حركات البصمة السابقة لهذا الرقم تلقائياً.
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── BONUS / PENALTY / ADJUSTMENT UNIFIED PREVIEW & ADMIN EDIT PANEL ── */}
                {isPlainAdj && (
                  <AdjustmentPreviewAndEditPanel
                    req={previewModalReq}
                    employee={empObj}
                    state={state}
                    isHigherMgmtOrOwner={isHigherMgmtOrOwner}
                    isSaving={isSavingPreviewAttr}
                    selectedKind={previewAdjKindChoice}
                    selectedUnitType={previewAdjUnitTypeChoice}
                    selectedUnitValue={previewAdjUnitValueChoice}
                    selectedBranchId={previewAdjBranchChoice}
                    selectedDate={previewAdjDateChoice}
                    selectedReason={previewAdjReasonChoice}
                    selectedAdminNote={previewAdjAdminNoteChoice}
                    onChangeKind={setPreviewAdjKindChoice}
                    onChangeUnitType={(nextUnit) => {
                      setPreviewAdjUnitTypeChoice(nextUnit);
                      if (nextUnit === 'fixed' && previewModalReq.amount > 0 && !previewAdjUnitValueChoice) {
                        setPreviewAdjUnitValueChoice(String(previewModalReq.amount));
                      }
                    }}
                    onChangeUnitValue={setPreviewAdjUnitValueChoice}
                    onChangeBranchId={setPreviewAdjBranchChoice}
                    onChangeDate={setPreviewAdjDateChoice}
                    onChangeReason={setPreviewAdjReasonChoice}
                    onChangeAdminNote={setPreviewAdjAdminNoteChoice}
                    onSaveEditsOnly={() => handleSavePreviewAdjustmentAttributes('update_attributes')}
                    onApproveModified={() => handleSavePreviewAdjustmentAttributes('approve_modified')}
                  />
                )}

                {/* ── DISCIPLINARY VIOLATION & BRANCH MANAGER DECISION DETAILS (جزاء تأديبي ومخالفة موثقة من الفرع) ── */}
                {isDisciplinaryViolation && (
                  <div style={{ background: 'var(--surface-muted)', padding: '18px', borderRadius: '14px', border: '1.5px solid var(--danger)', boxShadow: 'var(--shadow-sm)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: 'var(--danger)', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>⚠️</span>
                        <span>تفاصيل المخالفة التأديبية وقرار مدير الفرع:</span>
                      </h4>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {previewModalReq.occurrenceNumber && (
                          <span style={{ background: 'var(--danger-tint)', color: 'var(--danger)', border: '1px solid var(--danger)', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                            🔁 التكرار: المرة {previewModalReq.occurrenceNumber === 1 ? 'الأولى' : previewModalReq.occurrenceNumber === 2 ? 'الثانية' : previewModalReq.occurrenceNumber === 3 ? 'الثالثة' : previewModalReq.occurrenceNumber === 4 ? 'الرابعة' : `${previewModalReq.occurrenceNumber}`}
                          </span>
                        )}
                        {previewModalReq.categoryCode && (
                          <span style={{ background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', padding: '3px 8px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700 }}>
                            كود اللائحة: {previewModalReq.categoryCode}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Violation Details Grid */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: 'var(--surface)', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                        <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 600 }}>بند / مسمى المخالفة:</span>
                        <div style={{ fontWeight: 800, color: 'var(--text)', fontSize: '14px', marginTop: '2px' }}>
                          ⚖️ {previewModalReq.ruleTitle || previewModalReq.violationTitle || previewModalReq.categoryName || previewModalReq.reason || 'مخالفة لائحية'}
                        </div>
                      </div>

                      <div style={{ background: 'var(--surface)', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                        <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 600 }}>تصنيف لائحة العمل:</span>
                        <div style={{ fontWeight: 700, color: 'var(--text)', fontSize: '13.5px', marginTop: '2px' }}>
                          📜 {previewModalReq.categoryName || 'لائحة الجزاءات والانضباط'}
                        </div>
                      </div>

                      <div style={{ background: 'var(--danger-tint)', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid var(--danger)' }}>
                        <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 700 }}>قرار وعقوبة مدير الفرع:</span>
                        <div style={{ fontWeight: 900, color: 'var(--danger)', fontSize: '15px', marginTop: '2px' }}>
                          🚨 {previewModalReq.actionTitle || previewModalReq.penaltyAction || 'لفت نظر / خصم تأديبي'}
                        </div>
                      </div>

                      {(parseFloat(previewModalReq.amount || previewModalReq.penaltyAmount) > 0 || parseFloat(previewModalReq.deductionDays || previewModalReq.penaltyDays) > 0) && (
                        <div style={{ background: 'var(--danger-tint)', padding: '10px 14px', borderRadius: '10px', border: '1.5px solid var(--danger)' }}>
                          <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 700 }}>الأثر المالي للخصم:</span>
                          <div style={{ fontWeight: 900, color: 'var(--danger)', fontSize: '16px', marginTop: '2px' }}>
                            💸 {previewModalReq.deductionDays ? `خصم ${previewModalReq.deductionDays} يوم ` : ''}
                            {previewModalReq.amount ? `(${previewModalReq.amount} ج.م)` : ''}
                          </div>
                        </div>
                      )}

                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>تاريخ حدوث الواقعة:</span>
                        <div style={{ fontWeight: 700, color: 'var(--text)', fontSize: '13.5px', marginTop: '2px' }}>
                          📅 {previewModalReq.date || previewModalReq.createdAt?.slice(0, 10) || '—'}
                        </div>
                      </div>

                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>موثق المخالفة:</span>
                        <div style={{ fontWeight: 700, color: 'var(--text)', fontSize: '13.5px', marginTop: '2px' }}>
                          👔 {previewModalReq.createdByName || 'مدير الفرع'}
                        </div>
                      </div>
                    </div>

                    {/* Detailed Incident Notes */}
                    {previewModalReq.details && (
                      <div style={{ background: 'var(--surface)', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--border)', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          📝 تفاصيل ووقائع المخالفة المسجلة:
                        </span>
                        <div style={{ color: 'var(--text)', lineHeight: 1.6, fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.details}
                        </div>
                      </div>
                    )}

                    {/* Investigation Notes if present */}
                    {previewModalReq.investigationNotes && (
                      <div style={{ background: 'var(--surface)', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--border)', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          🔍 ملخص التحقيق وأقوال الموظف:
                        </span>
                        <div style={{ color: 'var(--text)', lineHeight: 1.6, fontSize: '13px', whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.investigationNotes}
                        </div>
                      </div>
                    )}

                    {/* Override reason if present */}
                    {previewModalReq.overrideReason && (
                      <div style={{ background: 'var(--accent-tint)', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--accent)', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: 'var(--accent)', fontWeight: 700, display: 'block' }}>
                          ⚠️ مبررات الاستثناء وتجاوز التدرج اللائحي:
                        </span>
                        <div style={{ color: 'var(--accent)', fontSize: '12.5px', marginTop: '3px' }}>
                          {previewModalReq.overrideReason}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── PENALTY OBJECTION DETAILS ── */}
                {isPenaltyObjection && (
                  <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#a855f7', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      ✋ تفاصيل تظلم الموظف من الجزاء:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>مسمى المخالفة / الجزاء:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)', fontSize: '14px' }}>
                          ⚖️ {previewModalReq.violationTitle || previewModalReq.title || (previewModalReq.subType === 'lateness' ? 'تأخير عن العمل' : 'جزاء تأديبي لائحي')}
                        </div>
                      </div>
                      {(previewModalReq.latenessMinutes || previewModalReq.deductionMinutes) && (
                        <div>
                          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>مدة / دقائق التأخير:</span>
                          <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                            ⏱️ {previewModalReq.latenessMinutes || previewModalReq.deductionMinutes} دقيقة
                          </div>
                        </div>
                      )}
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>قيمة الخصم المالي:</span>
                        <div style={{ fontWeight: '900', color: 'var(--danger)', fontSize: '16px' }}>
                          💸 {previewModalReq.penaltyAmount || previewModalReq.amount || '0'} ج.م
                        </div>
                      </div>
                      <div>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>تاريخ الواقعة:</span>
                        <div style={{ fontWeight: 'bold', color: 'var(--text)' }}>
                          📅 {previewModalReq.date || previewModalReq.createdAt?.slice(0, 10) || '—'}
                        </div>
                      </div>
                    </div>

                    {/* Objection reasons box */}
                    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px', marginTop: '10px' }}>
                      <div style={{ fontWeight: 'bold', color: '#a855f7', marginBottom: '6px', fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>✋</span>
                        <span>أسباب ومبررات التظلم المقدمة من الموظف:</span>
                      </div>
                      <div style={{ fontSize: '13.5px', color: 'var(--text)', background: 'var(--surface-muted)', padding: '10px 14px', borderRadius: '8px', marginBottom: '12px', lineHeight: '1.6' }}>
                        "{previewModalReq.reason || (typeof previewModalReq.objection === 'object' ? previewModalReq.objection.reason : previewModalReq.objection) || previewModalReq.details || '—'}"
                      </div>
                      {previewModalReq.status === 'pending' || previewModalReq.objection?.status === 'pending' ? (
                        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-start"
                            style={{ background: 'var(--success)', color: '#fff', fontSize: '13px', padding: '8px 16px', fontWeight: 'bold', borderRadius: '8px' }}
                            onClick={() => {
                              handleApprove(previewModalReq.id);
                              setPreviewModalReq(null);
                            }}
                          >
                            ✅ قبول التظلم وإلغاء الجزاء وسحب الخصم
                          </button>
                          <button
                            type="button"
                            className="btn btn-start"
                            style={{ background: 'var(--danger)', color: '#fff', fontSize: '13px', padding: '8px 16px', fontWeight: 'bold', borderRadius: '8px' }}
                            onClick={() => {
                              handleReject(previewModalReq.id);
                              setPreviewModalReq(null);
                            }}
                          >
                            ❌ رفض التظلم وتثبيت الجزاء
                          </button>
                        </div>
                      ) : previewModalReq.status === 'approved' || previewModalReq.objection?.status === 'approved' ? (
                        <span className="badge badge-success" style={{ padding: '6px 12px', fontSize: '13px' }}>✅ تم قبول التظلم وإلغاء الخصم بنجاح</span>
                      ) : (
                        <span className="badge badge-danger" style={{ padding: '6px 12px', fontSize: '13px' }}>❌ تم رفض التظلم وتثبيت الجزاء</span>
                      )}
                    </div>
                  </div>
                )}

                {/* ── FORGOTTEN BREAK REQUEST DETAILS (نسيان بصمة بريك) ── */}
                {(previewModalReq.type === 'forgotten_break' || previewModalReq.requestType === 'forgotten_break') && (
                  <div style={{ background: '#fffbeb', padding: '18px', borderRadius: '14px', border: '1.5px solid #f59e0b', boxShadow: '0 2px 10px rgba(217, 119, 6, 0.08)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#92400e', fontSize: '15.5px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>☕</span>
                        <span>طلب تأكيد وتعديل ساعات استراحة الوردية (نسيان بصمة عودة من البريك):</span>
                      </h4>
                      <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '3px 12px', borderRadius: '8px', fontSize: '12.5px', fontWeight: 800 }}>
                        {previewModalReq.status === 'approved' ? '🟢 معتمد ومؤكد' : '⏳ بانتظار اعتماد الإدارة'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 600 }}>📅 تاريخ الوردية والفرع:</span>
                        <div style={{ fontWeight: 800, color: '#78350f', fontSize: '13.5px', marginTop: '3px' }}>
                          {previewModalReq.date} ({previewModalReq.branchName || 'الفرع'})
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 600 }}>⏱️ الحضور والانصراف:</span>
                        <div style={{ fontWeight: 800, color: '#78350f', fontSize: '13.5px', marginTop: '3px' }}>
                          دخول: <strong>{previewModalReq.timeIn || '—'}</strong> ⬅️ خروج: <strong>{previewModalReq.timeOut || '—'}</strong>
                        </div>
                      </div>

                      <div style={{ background: '#fff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 600 }}>☕ وقت بدء الاستراحة بالكشك:</span>
                        <div style={{ fontWeight: 800, color: '#b45309', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.breakStartTime || '—'}
                        </div>
                      </div>

                      <div style={{ background: '#fef2f2', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fecaca' }}>
                        <span style={{ fontSize: '11.5px', color: '#991b1b', fontWeight: 700 }}>⏳ مدة الاستراحة المفتوحة:</span>
                        <div style={{ fontWeight: 900, color: '#dc2626', fontSize: '15px', marginTop: '3px' }}>
                          {previewModalReq.unclosedBreakMinutes || Math.round((parseFloat(previewModalReq.currentBreakHours || 1) * 60))} دقيقة
                        </div>
                      </div>
                    </div>

                    {/* قسم التعديل التفاعلي لمدة البريك */}
                    <div style={{ background: '#fff', padding: '14px 16px', borderRadius: '12px', border: '1.5px solid #d97706', marginBottom: '10px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                        <label style={{ margin: 0, fontWeight: 800, color: '#78350f', fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span>✏️</span>
                          <span>ساعات الاستراحة المعتمدة للخصم من الوردية:</span>
                        </label>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          {[0, 0.5, 1.0, 1.5, 2.0].map((presetVal) => (
                            <button
                              key={presetVal}
                              type="button"
                              className="btn btn-ghost"
                              style={{
                                padding: '2px 8px',
                                fontSize: '11.5px',
                                fontWeight: 'bold',
                                background: parseFloat(customBreakHours) === presetVal ? '#d97706' : '#fef3c7',
                                color: parseFloat(customBreakHours) === presetVal ? '#fff' : '#92400e',
                                border: '1px solid #f59e0b',
                                borderRadius: '6px'
                              }}
                              onClick={() => setCustomBreakHours(String(presetVal))}
                            >
                              {presetVal === 0 ? 'إلغاء الخصم (0 س)' : `${presetVal} س`}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', alignItems: 'center' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <input
                              type="number"
                              step="0.25"
                              min="0"
                              max="12"
                              value={customBreakHours}
                              onChange={(e) => setCustomBreakHours(e.target.value)}
                              className="form-control"
                              style={{ maxWidth: '120px', fontWeight: 900, fontSize: '16px', textAlign: 'center', color: '#92400e', borderColor: '#f59e0b' }}
                            />
                            <span style={{ fontSize: '13px', fontWeight: 700, color: '#78350f' }}>ساعة بريك</span>
                          </div>
                        </div>

                        {/* حساب صافي العمل المتوقع لحظياً */}
                        {(() => {
                          const parsedCustom = Math.max(0, parseFloat(customBreakHours) || 0);
                          let totalDiffHrs = parseFloat(previewModalReq.shiftTotalElapsedHours);
                          if (!totalDiffHrs && previewModalReq.timeIn && previewModalReq.timeOut) {
                            const [inH, inM] = previewModalReq.timeIn.split(':').map(Number);
                            const [outH, outM] = previewModalReq.timeOut.split(':').map(Number);
                            let diff = ((outH || 0) * 60 + (outM || 0)) - ((inH || 0) * 60 + (inM || 0));
                            if (diff < 0) diff += 24 * 60;
                            totalDiffHrs = Math.round((diff / 60) * 100) / 100;
                          }
                          const netWorked = Math.max(0, Math.round(((totalDiffHrs || 8) - parsedCustom) * 100) / 100);
                          return (
                            <div style={{ background: '#f0fdf4', padding: '8px 12px', borderRadius: '8px', border: '1px solid #86efac', textAlign: 'center' }}>
                              <span style={{ fontSize: '11px', color: '#166534', fontWeight: 600 }}>صافي ساعات العمل بعد اعتماد البريك:</span>
                              <div style={{ fontSize: '15px', fontWeight: 900, color: '#15803d' }}>
                                {netWorked} ساعة عمل صافية
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      <div style={{ marginTop: '10px' }}>
                        <input
                          type="text"
                          placeholder="ملاحظات الاعتماد (اختياري)..."
                          value={customBreakNotes}
                          onChange={(e) => setCustomBreakNotes(e.target.value)}
                          className="form-control"
                          style={{ fontSize: '12.5px', width: '100%' }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* ── OVERTIME REQUEST DETAILS ── */}
                {previewModalReq.type === 'overtime' && (
                  <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                    <h4 style={{ margin: '0 0 10px', color: 'var(--success)', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      ⏱️ تفاصيل الساعات الإضافية ومقارنة الوردية:
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', fontSize: '13px' }}>
                      <div style={{ background: 'var(--surface)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                        <span style={{ color: 'var(--muted)', fontSize: '11.5px', display: 'block' }}>الوردية المقررة بالجدول:</span>
                        <strong style={{ color: 'var(--text)' }}>{previewModalReq.regularHours || previewModalReq.scheduledHours || 8} ساعات ({previewModalReq.scheduledStart || '—'} ➔ {previewModalReq.scheduledEnd || '—'})</strong>
                      </div>
                      <div style={{ background: 'var(--surface)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                        <span style={{ color: 'var(--muted)', fontSize: '11.5px', display: 'block' }}>البصمة وساعات العمل الفعلية:</span>
                        <strong style={{ color: 'var(--text)' }}>{previewModalReq.totalShiftHours || previewModalReq.actualWorkedHours || '—'} ساعات ({previewModalReq.actualIn || '—'} ➔ {previewModalReq.actualOut || '—'})</strong>
                      </div>
                      <div style={{ background: 'var(--success-tint)', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--success)' }}>
                        <span style={{ color: 'var(--success)', fontSize: '11.5px', display: 'block' }}>الساعات الإضافية المطلوب اعتمادها:</span>
                        <strong style={{ color: 'var(--success)', fontSize: '14px' }}>+{previewModalReq.hours} ساعة إضافية</strong>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── COMP-OFF GRANT DETAILS ── */}
                {isCompOffGrant && (
                  <div style={{ background: '#ecfdf5', padding: '16px', borderRadius: '12px', border: '1.5px solid #10b981' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#065f46', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🛋️ تفاصيل احتساب يوم بدل راحة (حضور في يوم راحة):
                    </h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', fontSize: '13px' }}>
                      <div style={{ background: '#fff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                        <span style={{ color: '#047857', fontSize: '11.5px', display: 'block' }}>تاريخ العمل في الراحة:</span>
                        <strong style={{ color: '#065f46' }}>{previewModalReq.date || '—'} {previewModalReq.date && `(${arabicWeekday(previewModalReq.date)})`}</strong>
                      </div>
                      <div style={{ background: '#fff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                        <span style={{ color: '#047857', fontSize: '11.5px', display: 'block' }}>ساعات العمل الفعلية المسجلة:</span>
                        <strong style={{ color: '#065f46' }}>{previewModalReq.actualWorkedHours || previewModalReq.hours || '—'} ساعات</strong>
                      </div>
                      <div style={{ background: '#d1fae5', padding: '8px 12px', borderRadius: '8px', border: '1px solid #10b981' }}>
                        <span style={{ color: '#047857', fontSize: '11.5px', display: 'block' }}>الرصيد المكتسب عند الاعتماد:</span>
                        <strong style={{ color: '#065f46', fontSize: '14px' }}>+{previewModalReq.daysCount || 1} يوم رصيد بدل راحة</strong>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── ROSTER EDIT DETAILS & COMPARISON (الجدول السابق مقابل الجديد) ── */}
                {isRoster && (() => {
                  const existingRoster = (state.rosters || []).find(r =>
                    (String(r.employeeId) === String(previewModalReq.employeeId) || (previewModalReq.employeeCode && String(r.employeeCode) === String(previewModalReq.employeeCode))) &&
                    (!previewModalReq.month || r.month === previewModalReq.month)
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
                    <div style={{ background: 'var(--surface-muted)', padding: '18px', borderRadius: '14px', border: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <h4 style={{ margin: 0, color: 'var(--text)', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          {isShiftAdjustment ? '🔄 مقارنة ومعاينة تعديل مواعيد الشيفت (الجدول المعتمد مقابل المعدل):' : '📅 مقارنة ومعاينة تعديل الجدول الشهري (الجدول السابق مقابل الجديد):'}
                        </h4>
                        <span style={{ fontSize: '12px', background: 'var(--primary-tint)', color: 'var(--primary)', padding: '4px 10px', borderRadius: '6px', fontWeight: 'bold' }}>
                          الشهر: {previewModalReq.month || 'الشهر الحالي'}
                        </span>
                      </div>

                      {isShiftAdjustment && (
                        <div style={{ background: '#f5f3ff', border: '1px solid #c4b5fd', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px', color: '#6d28d9' }}>
                          <strong>⚡ إعفاء تلقائي من جزاءات التأخير: </strong>
                          عند موافقة الإدارة، يتم إلغاء وتصفير أي جزاء تأخير أو خصم مالي على التواريخ المعدلة وتحديث الروستر ومسير الرواتب تلقائياً.
                        </div>
                      )}

                      {previewModalReq.details && (
                        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px', color: 'var(--text)' }}>
                          <strong>📝 تفاصيل التعديل المطلوبة: </strong> {previewModalReq.details}
                        </div>
                      )}

                      <div className="table-responsive" style={{ maxHeight: '350px', overflowY: 'auto' }}>
                        <table className="table" style={{ fontSize: '13px', width: '100%', borderCollapse: 'collapse' }}>
                          <thead>
                            <tr style={{ background: 'var(--surface-muted)', color: 'var(--text)' }}>
                              <th style={{ padding: '8px 10px' }}>اليوم</th>
                              <th style={{ padding: '8px 10px', background: 'var(--danger-tint)', color: 'var(--danger)' }}>⏮️ الجدول السابق (قبل التعديل)</th>
                              <th style={{ padding: '8px 10px', background: 'var(--success-tint)', color: 'var(--success)' }}>⏭️ الجدول الجديد (بعد التعديل)</th>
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
                                oldDay = { type: dayItem.key === 'الجمعة' ? 'off' : 'shift', start: '08:00', end: '16:00' };
                              }

                              const newDay = newSchedule?.[dayItem.key] || oldDay;

                              const isOldOff = oldDay.type === 'off' || oldDay.isOff === true;
                              const isNewOff = newDay.type === 'off' || newDay.isOff === true;

                              const oldStart = oldDay.start || oldDay.checkIn || (isOldOff ? '—' : '08:00');
                              const oldEnd = oldDay.end || oldDay.checkOut || (isOldOff ? '—' : '16:00');

                              const newStart = newDay.start || newDay.checkIn || (isNewOff ? '—' : '08:00');
                              const newEnd = newDay.end || newDay.checkOut || (isNewOff ? '—' : '16:00');

                              const isChanged = (isOldOff !== isNewOff) || (oldStart !== newStart) || (oldEnd !== newEnd);

                              return (
                                <tr key={dayItem.key} style={{ background: isChanged ? 'var(--accent-tint)' : 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
                                  <td style={{ fontWeight: 'bold', color: 'var(--text)' }}>{dayItem.label}</td>

                                  {/* Previous Schedule */}
                                  <td style={{ background: isOldOff ? 'var(--danger-tint)' : 'transparent' }}>
                                    {isOldOff ? (
                                      <span className="badge badge-danger" style={{ fontSize: '11px' }}>🔴 راحة أسبوعية</span>
                                    ) : (
                                      <div>
                                        <span className="badge badge-success" style={{ fontSize: '11px' }}>🟢 وردية عمل</span>
                                        <div style={{ fontSize: '12px', marginTop: '3px', color: 'var(--muted)' }}>
                                          من <strong>{oldStart}</strong> إلى <strong>{oldEnd}</strong>
                                        </div>
                                      </div>
                                    )}
                                  </td>

                                  {/* New Schedule */}
                                  <td style={{ background: isNewOff ? 'var(--danger-tint)' : 'transparent' }}>
                                    {isNewOff ? (
                                      <span className="badge badge-danger" style={{ fontSize: '11px' }}>🔴 راحة أسبوعية</span>
                                    ) : (
                                      <div>
                                        <span className="badge badge-success" style={{ fontSize: '11px' }}>🟢 وردية عمل</span>
                                        <div style={{ fontSize: '12px', marginTop: '3px', color: 'var(--success)', fontWeight: 'bold' }}>
                                          من <strong>{newStart}</strong> إلى <strong>{newEnd}</strong>
                                        </div>
                                      </div>
                                    )}
                                  </td>

                                  {/* Change Status */}
                                  <td>
                                    {isChanged ? (
                                      <span style={{ background: 'var(--accent-tint)', color: 'var(--accent)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', display: 'inline-block' }}>
                                        ⚡ تم التعديل
                                      </span>
                                    ) : (
                                      <span style={{ color: 'var(--muted)', fontSize: '12px' }}>مطابق</span>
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

                {/* ── PROFILE UPDATE DETAILS & COMPARISON (البيانات السابقة مقابل الجديدة) ── */}
                {isProfileUpdate && (() => {
                  const proposed = previewModalReq.proposedChanges || previewModalReq.proposed || {};
                  const current = previewModalReq.currentData || {
                    name: empObj?.name || '',
                    nickname: empObj?.nickname || '',
                    phones: empObj?.phones || (empObj?.phone ? [empObj.phone] : []),
                    email: empObj?.email || '',
                    relativePhone: empObj?.relativePhone || empObj?.emergencyPhone || '',
                    nationalId: empObj?.nationalId || '',
                    dob: empObj?.dob || '',
                    address: empObj?.address || '',
                    maritalStatus: empObj?.maritalStatus || 'أعزب',
                    photoUrl: empObj?.photoUrl || empObj?.photo || ''
                  };

                  const prevPhoto = current.photoUrl || empObj?.photoUrl || empObj?.photo || '';
                  const newPhoto = proposed.photoUrl || previewModalReq.photoUrl || '';
                  const hasPhotoChange = Boolean(newPhoto && newPhoto !== prevPhoto);

                  const normalizePhonesList = (list) => {
                    if (!list) return [];
                    if (Array.isArray(list)) {
                      return list.map(p => (typeof p === 'object' && p ? (p.number || '') : String(p))).filter(Boolean);
                    }
                    if (typeof list === 'string') return [list];
                    return [];
                  };

                  const prevPhones = normalizePhonesList(current.phones?.length ? current.phones : (current.phone ? [current.phone] : []));
                  const newPhones = normalizePhonesList(proposed.phones || proposed.phone);
                  const hasPhonesChange = JSON.stringify(prevPhones) !== JSON.stringify(newPhones) && newPhones.length > 0;

                  const diffFields = [
                    { key: 'name', icon: '🪪', label: 'الاسم الكامل', oldVal: current.name || empObj?.name || '—', newVal: proposed.name },
                    { key: 'nickname', icon: '🏷️', label: 'اللقب / اسم الشهرة', oldVal: current.nickname || empObj?.nickname || '—', newVal: proposed.nickname },
                    { key: 'email', icon: '📧', label: 'البريد الإلكتروني', oldVal: current.email || empObj?.email || '—', newVal: proposed.email },
                    { key: 'relativePhone', icon: '🆘', label: 'هاتف الطوارئ / قريب', oldVal: current.relativePhone || empObj?.relativePhone || empObj?.emergencyPhone || '—', newVal: proposed.relativePhone },
                    { key: 'nationalId', icon: '🆔', label: 'الرقم القومي', oldVal: current.nationalId || empObj?.nationalId || '—', newVal: proposed.nationalId },
                    { key: 'dob', icon: '🎂', label: 'تاريخ الميلاد', oldVal: current.dob || empObj?.dob || '—', newVal: proposed.dob },
                    { key: 'address', icon: '📍', label: 'محل الإقامة / العنوان', oldVal: current.address || empObj?.address || '—', newVal: proposed.address },
                    { key: 'maritalStatus', icon: '💍', label: 'الحالة الاجتماعية', oldVal: current.maritalStatus || empObj?.maritalStatus || 'أعزب', newVal: proposed.maritalStatus },
                  ];

                  return (
                    <div style={{ background: 'var(--surface-muted)', padding: '18px', borderRadius: '14px', border: '1.5px solid #0d9488' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <h4 style={{ margin: 0, color: '#0f766e', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                          <span>👤</span>
                          <span>مقارنة البيانات الشخصية المطلوبة (البيانات القديمة ⬅️ البيانات الجديدة):</span>
                        </h4>
                        <span style={{ fontSize: '12px', background: '#ccfbf1', color: '#0f766e', padding: '3px 10px', borderRadius: '6px', fontWeight: 700 }}>
                          تغيير بيانات شخصية (يُطبق عند الموافقة)
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>

                        {/* 1. Profile Photo Comparison */}
                        <div style={{ background: hasPhotoChange ? '#f0fdf4' : 'var(--surface)', border: hasPhotoChange ? '1.5px solid #86efac' : '1px solid var(--border)', borderRadius: '10px', padding: '12px 16px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                            <span style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>📷</span> الصورة الشخصية:
                            </span>
                            {hasPhotoChange ? (
                              <span style={{ fontSize: '11px', background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                                ⚡ تم رفع صورة شخصية جديدة
                              </span>
                            ) : (
                              <span style={{ fontSize: '11px', color: 'var(--muted)' }}>لم يتم تعديل الصورة</span>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '24px', flexWrap: 'wrap' }}>
                            <div style={{ textAlign: 'center' }}>
                              <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)', marginBottom: '4px' }}>الصورة القديمة (الحالية)</span>
                              <div style={{ width: '65px', height: '65px', borderRadius: '50%', overflow: 'hidden', border: '2px solid #cbd5e1', background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}>
                                {prevPhoto ? (
                                  <img src={prevPhoto} alt="السابقة" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                ) : (
                                  <span style={{ fontSize: '24px', color: '#94a3b8' }}>👤</span>
                                )}
                              </div>
                            </div>

                            <div style={{ fontSize: '20px', color: '#0d9488', fontWeight: 'bold' }}>➔</div>

                            <div style={{ textAlign: 'center' }}>
                              <span style={{ display: 'block', fontSize: '11px', color: hasPhotoChange ? '#15803d' : 'var(--muted)', fontWeight: 700, marginBottom: '4px' }}>
                                الصورة الجديدة المقترحة
                              </span>
                              <div
                                style={{ width: '65px', height: '65px', borderRadius: '50%', overflow: 'hidden', border: hasPhotoChange ? '3px solid #10b981' : '2px dashed #cbd5e1', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto', boxShadow: hasPhotoChange ? '0 4px 10px rgba(16,185,129,0.3)' : 'none', cursor: newPhoto ? 'pointer' : 'default' }}
                                onClick={() => {
                                  if (newPhoto) {
                                    setLightboxPhoto({
                                      url: newPhoto,
                                      title: `الصورة الشخصية الجديدة المقترحة - ${previewModalReq.employeeName || ''}`,
                                      compareUrl: prevPhoto || null,
                                      compareTitle: 'الصورة الحالية المسجلة'
                                    });
                                  }
                                }}
                                title={newPhoto ? 'انقر لتكبير الصورة ومقارنتها' : ''}
                              >
                                {newPhoto ? (
                                  <img src={newPhoto} alt="الجديدة" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                ) : (
                                  <span style={{ fontSize: '11px', color: '#94a3b8' }}>بدون تعديل</span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* 2. Phone Numbers Comparison */}
                        <div style={{ background: hasPhonesChange ? '#f0fdf4' : 'var(--surface)', border: hasPhonesChange ? '1.5px solid #86efac' : '1px solid var(--border)', borderRadius: '10px', padding: '12px 16px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                            <span style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span>📞</span> أرقام التواصل والهاتف:
                            </span>
                            {hasPhonesChange ? (
                              <span style={{ fontSize: '11px', background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                                ⚡ تم تعديل أرقام الهاتف
                              </span>
                            ) : (
                              <span style={{ fontSize: '11px', color: 'var(--muted)' }}>مطابق</span>
                            )}
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', fontSize: '12.5px' }}>
                            <div style={{ background: 'var(--surface-muted)', padding: '8px 12px', borderRadius: '6px' }}>
                              <span style={{ color: 'var(--muted)', display: 'block', fontSize: '11px' }}>البيانات القديمة:</span>
                              <strong style={{ color: '#64748b' }}>
                                {prevPhones.length > 0 ? prevPhones.join(' ، ') : 'لا يوجد أرقام مسجلة'}
                              </strong>
                            </div>
                            <div style={{ background: hasPhonesChange ? '#dcfce7' : 'var(--surface-muted)', padding: '8px 12px', borderRadius: '6px' }}>
                              <span style={{ color: hasPhonesChange ? '#166534' : 'var(--muted)', display: 'block', fontSize: '11px', fontWeight: 700 }}>البيانات الجديدة:</span>
                              <strong style={{ color: hasPhonesChange ? '#15803d' : 'var(--text)' }}>
                                {newPhones.length > 0 ? newPhones.join(' ، ') : (prevPhones.join(' ، ') || '—')}
                              </strong>
                            </div>
                          </div>
                        </div>

                        {/* 3. All Personal Data Fields Comparison */}
                        {diffFields.map((f) => {
                          const newStr = f.newVal !== undefined && f.newVal !== null && String(f.newVal).trim() !== ''
                            ? String(f.newVal).trim()
                            : null;
                          const oldStr = f.oldVal && String(f.oldVal).trim() !== '' ? String(f.oldVal).trim() : '—';
                          const changed = Boolean(newStr !== null && newStr !== oldStr);
                          return (
                            <div key={f.key} style={{ background: changed ? '#f0fdf4' : 'var(--surface)', border: changed ? '1.5px solid #86efac' : '1px solid var(--border)', borderRadius: '10px', padding: '10px 14px' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                                <span style={{ fontWeight: 700, fontSize: '13px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <span>{f.icon}</span> {f.label}:
                                </span>
                                {changed ? (
                                  <span style={{ fontSize: '11px', background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                                    ⚡ تم التعديل
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '11px', color: 'var(--muted)' }}>مطابق</span>
                                )}
                              </div>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', fontSize: '12.5px' }}>
                                <div style={{ background: 'var(--surface-muted)', padding: '8px 12px', borderRadius: '6px' }}>
                                  <span style={{ color: 'var(--muted)', display: 'block', fontSize: '11px' }}>البيانات القديمة:</span>
                                  <strong style={{ color: '#64748b' }}>{oldStr}</strong>
                                </div>
                                <div style={{ background: changed ? '#dcfce7' : 'var(--surface-muted)', padding: '8px 12px', borderRadius: '6px' }}>
                                  <span style={{ color: changed ? '#166534' : 'var(--muted)', display: 'block', fontSize: '11px', fontWeight: 700 }}>البيانات الجديدة:</span>
                                  <strong style={{ color: changed ? '#15803d' : 'var(--text)' }}>{newStr !== null ? newStr : oldStr}</strong>
                                </div>
                              </div>
                            </div>
                          );
                        })}

                      </div>
                    </div>
                  );
                })()}

                {/* ── SCHEDULE DEVIATION DETAILS (عدم الالتزام بالجدول) ── */}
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

                {/* ── MOBILE PERMISSION UNLOCK DETAILS (طلب إتاحة صلاحية تطبيق الأندرويد لهذا الموظف فقط) ── */}
                {isMobilePermissionUnlock && (
                  <div style={{ background: '#ffffff', padding: '18px', borderRadius: '14px', border: '1.5px solid #10b981', boxShadow: '0 2px 10px rgba(16, 185, 129, 0.08)', fontFamily: "'Cairo', sans-serif" }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#065f46', fontSize: '15.5px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>🔑</span>
                        <span>طلب إتاحة صلاحية تطبيق الأندرويد (حصرياً لهذا الموظف):</span>
                      </h4>
                      <span style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #6ee7b7', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                        🎯 تطبيق فردي على {previewModalReq.employeeName || previewModalReq.employeeCode}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                      <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                        <span style={{ fontSize: '12px', color: '#475569', fontWeight: 700 }}>🛡️ الشاشة / الصلاحية المطلوبة:</span>
                        <div style={{ fontWeight: 900, color: '#0f172a', fontSize: '15px', marginTop: '4px' }}>
                          {previewModalReq.permissionLabel || previewModalReq.permissionKey || 'صلاحية غير محددة'}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px', direction: 'ltr', textAlign: 'right' }}>
                          {previewModalReq.permissionKey}
                        </div>
                      </div>
                      <div style={{ background: '#fffbeb', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                        <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 700 }}>📝 مبرر الموظف / التفاصيل:</span>
                        <div style={{ fontWeight: 700, color: '#78350f', fontSize: '13px', marginTop: '4px', lineHeight: 1.5 }}>
                          {previewModalReq.reason || previewModalReq.details || 'لا يوجد سبب إضافي مرفق'}
                        </div>
                      </div>
                    </div>

                    {isHigherMgmtOrOwner && (previewModalReq.status === 'pending' || previewModalReq.status === 'pending_admin') && (
                      <div style={{ background: '#f0fdf4', padding: '14px', borderRadius: '12px', border: '1px solid #bbf7d0' }}>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: '#065f46', marginBottom: '10px' }}>
                          ⏱️ تحديد مدة إتاحة الصلاحية لهذا الموظف فقط:
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
                          {[
                            { id: 'minutes', label: '⏱️ دقائق' },
                            { id: 'hours', label: '🕒 ساعات' },
                            { id: 'days', label: '📅 عدد أيام' },
                            { id: 'date_range', label: '🗓️ فترة من - إلى' },
                            { id: 'permanent', label: '♾️ إتاحة دائمة' }
                          ].map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setPreviewUnlockMode(opt.id);
                                if (opt.id === 'minutes' && (!previewUnlockValue || Number(previewUnlockValue) > 180)) setPreviewUnlockValue('30');
                                if (opt.id === 'hours' && (!previewUnlockValue || Number(previewUnlockValue) < 1)) setPreviewUnlockValue('24');
                                if (opt.id === 'days' && (!previewUnlockValue || Number(previewUnlockValue) < 1)) setPreviewUnlockValue('3');
                              }}
                              style={{
                                border: previewUnlockMode === opt.id ? '1.5px solid #059669' : '1px solid #cbd5e1',
                                background: previewUnlockMode === opt.id ? '#059669' : '#ffffff',
                                color: previewUnlockMode === opt.id ? '#ffffff' : '#334155',
                                padding: '6px 12px',
                                borderRadius: '8px',
                                fontSize: '12px',
                                fontWeight: 800,
                                cursor: 'pointer'
                              }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        {(previewUnlockMode === 'minutes' || previewUnlockMode === 'hours' || previewUnlockMode === 'days') && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '10px' }}>
                            <label style={{ fontSize: '12.5px', fontWeight: 700, color: '#334155' }}>
                              {previewUnlockMode === 'minutes' ? 'المدة بالدقائق:' : previewUnlockMode === 'hours' ? 'المدة بالساعات:' : 'عدد الأيام:'}
                            </label>
                            <input
                              type="number"
                              min="1"
                              value={previewUnlockValue}
                              onChange={(e) => setPreviewUnlockValue(e.target.value)}
                              style={{ width: '90px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #94a3b8', fontSize: '13px', fontWeight: 800 }}
                            />
                            <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                              {(previewUnlockMode === 'minutes'
                                ? [15, 30, 60, 120]
                                : previewUnlockMode === 'hours'
                                  ? [1, 2, 6, 12, 24, 48]
                                  : [1, 3, 7, 14, 30]
                              ).map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => setPreviewUnlockValue(String(preset))}
                                  style={{
                                    border: '1px solid #a7f3d0',
                                    background: Number(previewUnlockValue) === preset ? '#10b981' : '#ffffff',
                                    color: Number(previewUnlockValue) === preset ? '#ffffff' : '#047857',
                                    padding: '4px 9px',
                                    borderRadius: '6px',
                                    fontSize: '11.5px',
                                    fontWeight: 700,
                                    cursor: 'pointer'
                                  }}
                                >
                                  {preset} {previewUnlockMode === 'minutes' ? 'د' : previewUnlockMode === 'hours' ? 'س' : 'ي'}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {previewUnlockMode === 'date_range' && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '10px' }}>
                            <div>
                              <label style={{ fontSize: '12px', fontWeight: 700, color: '#334155', marginInlineEnd: '6px' }}>من تاريخ:</label>
                              <input
                                type="date"
                                value={previewUnlockStart}
                                onChange={(e) => setPreviewUnlockStart(e.target.value)}
                                style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #94a3b8', fontSize: '12.5px', fontWeight: 700 }}
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '12px', fontWeight: 700, color: '#334155', marginInlineEnd: '6px' }}>إلى نهاية يوم:</label>
                              <input
                                type="date"
                                value={previewUnlockEnd}
                                onChange={(e) => setPreviewUnlockEnd(e.target.value)}
                                style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #94a3b8', fontSize: '12.5px', fontWeight: 700 }}
                              />
                            </div>
                          </div>
                        )}

                        {previewUnlockMode === 'permanent' && (
                          <div style={{ fontSize: '12px', color: '#047857', fontWeight: 700, marginBottom: '10px', background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                            ♾️ سيتم منح هذه الصلاحية لهذا الموظف بشكل دائم حتى تقوم الإدارة العليا بسحبها يدوياً من لوحة صلاحيات الأندرويد.
                          </div>
                        )}

                        <input
                          type="text"
                          value={previewUnlockNote}
                          onChange={(e) => setPreviewUnlockNote(e.target.value)}
                          placeholder="ملاحظة إدارية للموظف (اختياري)..."
                          style={{ width: '100%', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                        />
                      </div>
                    )}

                    {previewModalReq.grantedPermission && (
                      <div style={{ marginTop: '10px', background: '#ecfdf5', padding: '10px 12px', borderRadius: '8px', border: '1px solid #a7f3d0', fontSize: '12px', color: '#065f46', fontWeight: 700 }}>
                        ✅ الصلاحية الممنوحة: {previewModalReq.unlockDurationDesc || previewModalReq.grantedPermission.durationUnit}
                        {previewModalReq.grantedPermission.expiresAt
                          ? ` • تنتهي في ${new Date(previewModalReq.grantedPermission.expiresAt).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' })}`
                          : ''}
                      </div>
                    )}
                  </div>
                )}

                {/* ── FIXED DAY HOURS APPROVAL DETAILS (اعتماد نقص ساعات يوم - راتب ثابت) ── */}
                {isFixedDayHoursApproval && (() => {
                  const fdhVm = buildFixedHoursRequestCardViewModel(previewModalReq, empObj);
                  return (
                    <div style={{ background: '#ffffff', padding: '18px', borderRadius: '14px', border: '1.5px solid #f59e0b', boxShadow: '0 2px 10px rgba(245, 158, 11, 0.08)', fontFamily: "'Cairo', sans-serif" }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <h4 style={{ margin: 0, color: '#92400e', fontSize: '15.5px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                          <span>⏳</span>
                          <span>اعتماد نقص ساعات يوم عمل (نظام الراتب الثابت — المنطق 2):</span>
                        </h4>
                        <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fcd34d', padding: '3px 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}>
                          {fdhVm.thresholdRuleLabel}
                        </span>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '12px', marginBottom: '14px' }}>
                        <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                          <span style={{ fontSize: '12px', color: '#475569', fontWeight: 700 }}>📅 الساعات المجدولة:</span>
                          <div style={{ fontWeight: 900, color: '#0f172a', fontSize: '16px', marginTop: '4px' }}>
                            {fdhVm.scheduledHoursLabel}
                          </div>
                        </div>

                        <div style={{ background: '#f0fdfa', padding: '12px 14px', borderRadius: '10px', border: '1px solid #99f6e4' }}>
                          <span style={{ fontSize: '12px', color: '#0f766e', fontWeight: 700 }}>🎯 الحد الأدنى المطلوب:</span>
                          <div style={{ fontWeight: 900, color: '#0f766e', fontSize: '16px', marginTop: '4px' }}>
                            {fdhVm.requiredHoursLabel}
                          </div>
                        </div>

                        <div style={{ background: '#fffbeb', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                          <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 700 }}>⏱️ الساعات الفعلية الصافية:</span>
                          <div style={{ fontWeight: 900, color: '#b45309', fontSize: '16px', marginTop: '4px' }}>
                            {fdhVm.actualWorkedHoursLabel}
                          </div>
                          <div style={{ fontSize: '11px', color: '#dc2626', fontWeight: 700, marginTop: '2px' }}>
                            العجز: {fdhVm.deficitHoursLabel}
                          </div>
                        </div>

                        <div style={{ background: '#fef2f2', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fca5a5' }}>
                          <span style={{ fontSize: '12px', color: '#991b1b', fontWeight: 700 }}>💰 أثر أجر اليوم (عند الرفض):</span>
                          <div style={{ fontWeight: 900, color: '#dc2626', fontSize: '16px', marginTop: '4px' }}>
                            {fdhVm.dailyRateImpactLabel}
                          </div>
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '12.5px', color: '#0f172a', fontWeight: 700 }}>
                        {fdhVm.decisionImpactText}
                      </div>
                    </div>
                  );
                })()}

                {/* ── OVERTIME DETAILS (ساعات إضافية) ── */}
                {isOvertime && (
                  <div style={{ background: '#f0fdf4', padding: '18px', borderRadius: '14px', border: '1.5px solid #86efac', boxShadow: '0 2px 10px rgba(22, 101, 52, 0.06)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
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

                {/* ── EXPENSE / INVOICE DETAILS (فواتير ومصروفات الفروع) ── */}
                {isExpense && (
                  <div style={{ background: '#fefce8', padding: '18px', borderRadius: '14px', border: '1.5px solid #fde047', boxShadow: '0 2px 10px rgba(161, 98, 7, 0.06)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#854d0e', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>📑</span>
                        <span>بيانات الفاتورة والمصروف المالي المطلوب اعتماده:</span>
                      </h4>
                      <span style={{
                        background: previewModalReq.status === 'approved' ? '#dcfce7' : previewModalReq.status === 'rejected' ? '#fee2e2' : '#fef3c7',
                        color: previewModalReq.status === 'approved' ? '#15803d' : previewModalReq.status === 'rejected' ? '#b91c1c' : '#b45309',
                        border: '1px solid currentColor',
                        padding: '3px 12px',
                        borderRadius: '8px',
                        fontSize: '12.5px',
                        fontWeight: 800
                      }}>
                        {previewModalReq.status === 'approved' ? '🟢 معتمد ومسجل بالدفاتر' : previewModalReq.status === 'rejected' ? '🔴 تم رفض المصروف' : '⏳ بانتظار موافقة الإدارة العليا'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fef08a' }}>
                        <span style={{ fontSize: '12px', color: '#854d0e', fontWeight: 600 }}>💰 قيمة المبلغ:</span>
                        <div style={{ fontWeight: 900, color: '#dc2626', fontSize: '19px', marginTop: '3px' }}>
                          {parseFloat(previewModalReq.amount || 0).toLocaleString()} ج.م
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fef08a' }}>
                        <span style={{ fontSize: '12px', color: '#854d0e', fontWeight: 600 }}>🏷️ بند الصرف / التصنيف:</span>
                        <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '14.5px', marginTop: '3px' }}>
                          {previewModalReq.category || previewModalReq.typeLabel || 'cash order'}
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fef08a' }}>
                        <span style={{ fontSize: '12px', color: '#854d0e', fontWeight: 600 }}>🏢 الفرع التابع له:</span>
                        <div style={{ fontWeight: 800, color: '#0f766e', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.branchName || previewModalReq.branch || branchObj?.name || '—'}
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #fef08a' }}>
                        <span style={{ fontSize: '12px', color: '#854d0e', fontWeight: 600 }}>📅 تاريخ الفاتورة / القيد:</span>
                        <div style={{ fontWeight: 800, color: '#334155', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.date || (previewModalReq.createdAt ? previewModalReq.createdAt.slice(0, 10) : '—')}
                        </div>
                      </div>
                    </div>

                    {(previewModalReq.driveWebViewLink || previewModalReq.driveFileUrl || previewModalReq.driveLink || previewModalReq.googleDriveUrl) && (
                      <div style={{ marginTop: '10px', background: '#eff6ff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #bfdbfe', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                        <span style={{ fontSize: '13px', color: '#1e40af', fontWeight: 700 }}>
                          ☁️ ملف الفاتورة مرفوع على Google Drive:
                        </span>
                        <a
                          href={previewModalReq.driveWebViewLink || previewModalReq.driveFileUrl || previewModalReq.driveLink || previewModalReq.googleDriveUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            background: '#2563eb',
                            color: '#ffffff',
                            padding: '5px 12px',
                            borderRadius: '6px',
                            fontSize: '12px',
                            fontWeight: 800,
                            textDecoration: 'none',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}
                        >
                          📂 فتح الملف على Google Drive ↗
                        </a>
                      </div>
                    )}
                  </div>
                )}

                {/* ── RECRUITMENT NEED DETAILS (طلب احتياج توظيف للفرع) ── */}
                {isRecruitmentNeed && (
                  <div style={{ background: '#f5f3ff', padding: '18px', borderRadius: '14px', border: '1.5px solid #c4b5fd', boxShadow: '0 2px 10px rgba(109, 40, 217, 0.06)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <h4 style={{ margin: 0, color: '#5b21b6', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span>👥</span>
                        <span>تفاصيل ومواصفات الكادر والوظيفة المطلوبة للفرع:</span>
                      </h4>
                      <span style={{
                        background: previewModalReq.status === 'approved' ? '#dcfce7' : previewModalReq.status === 'rejected' ? '#fee2e2' : '#ede9fe',
                        color: previewModalReq.status === 'approved' ? '#15803d' : previewModalReq.status === 'rejected' ? '#b91c1c' : '#6d28d9',
                        border: '1px solid currentColor',
                        padding: '3px 12px',
                        borderRadius: '8px',
                        fontSize: '12.5px',
                        fontWeight: 800
                      }}>
                        {previewModalReq.status === 'approved' ? '🟢 تم اعتماد طلب التوظيف' : previewModalReq.status === 'rejected' ? '🔴 تم رفض الطلب' : '⏳ بانتظار موافقة الإدارة العليا'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>💼 المسمى الوظيفي المطلوب:</span>
                        <div style={{ fontWeight: 900, color: '#4c1d95', fontSize: '16px', marginTop: '3px' }}>
                          {previewModalReq.jobTitle || previewModalReq.details || '—'}
                        </div>
                        {previewModalReq.department && (
                          <div style={{ fontSize: '12px', color: '#7c3aed', marginTop: '2px' }}>
                            القسم: {previewModalReq.department}
                          </div>
                        )}
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>🔢 العدد المطلوب:</span>
                        <div style={{ fontWeight: 900, color: '#059669', fontSize: '18px', marginTop: '3px' }}>
                          {previewModalReq.headcount || 1} موظف
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>⚡ درجة الأهمية والاستعجال:</span>
                        <div style={{ fontWeight: 800, marginTop: '3px' }}>
                          <span style={{
                            display: 'inline-block',
                            padding: '3px 10px',
                            borderRadius: '6px',
                            fontSize: '13px',
                            fontWeight: 800,
                            background: previewModalReq.urgency === 'urgent' ? '#fee2e2' : previewModalReq.urgency === 'high' ? '#ffedd5' : '#f1f5f9',
                            color: previewModalReq.urgency === 'urgent' ? '#b91c1c' : previewModalReq.urgency === 'high' ? '#c2410c' : '#334155'
                          }}>
                            {previewModalReq.urgency === 'urgent' ? '🔴 عاجل جداً وفوري' :
                              previewModalReq.urgency === 'high' ? '🟠 أولوية قصوى' :
                                previewModalReq.urgency === 'medium' ? '🟡 متوسط الأهمية' : '🟢 عادي / روتيني'}
                          </span>
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>⏰ نظام / فترة الوردية:</span>
                        <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.shiftPreference === 'morning' ? '🌅 وردية صباحية' :
                            previewModalReq.shiftPreference === 'evening' ? '🌆 وردية مسائية' :
                              previewModalReq.shiftPreference === 'night' ? '🌙 وردية ليلية (سهر)' :
                                previewModalReq.shiftPreference === 'rotational' ? '🔄 ورديات متغيرة (روتيشن)' :
                                  (previewModalReq.shiftPreference || 'مرن / غير محدد')}
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>🎓 المؤهل الدراسي:</span>
                        <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.qualification || 'مؤهل عالي مناسب'}
                        </div>
                      </div>

                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 600 }}>⏳ سنوات الخبرة المطلوبة:</span>
                        <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '14px', marginTop: '3px' }}>
                          {previewModalReq.experienceYears ? `${previewModalReq.experienceYears} سنوات خبرة` : 'حديث تخرج أو خبرة سنة فأكثر'}
                        </div>
                      </div>
                    </div>

                    {previewModalReq.requirements && (
                      <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '10px', border: '1px solid #ddd6fe', marginBottom: '10px' }}>
                        <span style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          📋 الشروط والمهارات الخاصة المطلوبة من مدير الفرع:
                        </span>
                        <div style={{ fontSize: '13.5px', color: '#1e293b', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.requirements}
                        </div>
                      </div>
                    )}

                    {previewModalReq.reason && (
                      <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                        <span style={{ fontSize: '12px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                          💡 مبررات وأسباب الاحتياج في الفرع:
                        </span>
                        <div style={{ fontSize: '13.5px', color: '#334155', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                          {previewModalReq.reason}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 4. Reason, Notes and Description Card */}
                <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border)' }}>
                  <h4 style={{ margin: '0 0 8px', color: 'var(--primary-dark)', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    📝 شرح الطلب والسبب المذكور:
                  </h4>
                  <div style={{ lineHeight: 1.7, color: 'var(--text)', background: 'var(--surface-muted)', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--border)', whiteSpace: 'pre-wrap' }}>
                    {previewModalReq.reason || previewModalReq.details || previewModalReq.notes || previewModalReq.subject || 'لا يوجد شرح أو سبب إضافي مذكور'}
                  </div>

                  {(() => {
                    const attData = previewModalReq.attachmentData || previewModalReq.photoUrl || previewModalReq.drivePhotoUrl || previewModalReq.videoUrl || previewModalReq.attachment || previewModalReq.fileData || previewModalReq.fileUrl || previewModalReq.mediaUrl;
                    const attName = previewModalReq.attachmentName || previewModalReq.fileName || (typeof attData === 'string' && attData.startsWith('data:video/') ? 'فيديو توثيق المخالفة.mp4' : typeof attData === 'string' && attData.startsWith('data:application/pdf') ? 'مستند_التحقيق.pdf' : 'مستند / مرفق رسمي');
                    const attType = previewModalReq.attachmentType || (
                      (typeof attData === 'string' && (attData.startsWith('data:image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(attData) || previewModalReq.photoUrl || previewModalReq.drivePhotoUrl)) ? 'image' :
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
                                title: attName || `مرفق الطلب - ${previewModalReq.employeeName || ''}`,
                                compareUrl: null
                              })}
                              title="انقر لفتح الصورة بالحجم الكامل داخل التطبيق"
                            />
                            <div style={{ color: '#94a3b8', fontSize: '11px', marginTop: '6px' }}>🔍 انقر على الصورة لفتحها بالحجم الكامل</div>
                            {previewModalReq.drivePhotoUrl && (
                              <div style={{ marginTop: '8px' }}>
                                <a
                                  href={previewModalReq.drivePhotoUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="btn btn-ghost"
                                  style={{ color: '#38bdf8', fontSize: '12px', textDecoration: 'none', fontWeight: 800, background: 'rgba(255,255,255,0.08)', padding: '4px 12px', borderRadius: '6px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                >
                                  ☁️ فتح الصورة في Google Drive ↗
                                </a>
                              </div>
                            )}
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

                {/* ── EARLY EXIT / OVERTIME MODAL ACTIONS ── */}
                {previewModalReq.type === 'early_exit' && previewModalReq.status === 'pending' ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 18px', fontSize: '13px', background: '#dc2626' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ⚖️ تطبيق الجزاء اللائحي {previewModalReq.amount ? `(${previewModalReq.amount} ج.م)` : ''}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '8px 16px', fontSize: '13px', border: '1px solid #cbd5e1' }}
                      onClick={() => {
                        handleWaive(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      🛡️ إعفاء من الخصم
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ padding: '8px 16px', fontSize: '13px', color: '#d97706', borderColor: '#fde68a' }}
                      onClick={() => {
                        handleSendWarningEmail(previewModalReq.id);
                      }}
                    >
                      📧 إرسال إشعار للموظف بالإيميل
                    </button>
                  </div>
                ) : (previewModalReq.type === 'forgotten_break' || previewModalReq.requestType === 'forgotten_break') && (previewModalReq.status === 'pending' || previewModalReq.status === 'pending_admin') ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 20px', fontSize: '13px', background: '#d97706' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id, {
                          breakHours: parseFloat(customBreakHours) || 0,
                          adminNotes: customBreakNotes || ''
                        });
                        setPreviewModalReq(null);
                      }}
                    >
                      ☕ تأكيد واعتماد الاستراحة ({parseFloat(customBreakHours) || 0} س)
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '8px 16px', fontSize: '13px', border: '1px solid #cbd5e1' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id, {
                          breakHours: 0,
                          adminNotes: 'تم إلغاء خصم الاستراحة واعتماد ساعات الوردية كاملة'
                        });
                        setPreviewModalReq(null);
                      }}
                    >
                      🛡️ إلغاء الخصم (0 س استراحة)
                    </button>
                    <button
                      type="button"
                      className="del-btn"
                      style={{ padding: '8px 18px', fontSize: '13px' }}
                      onClick={() => {
                        handleReject(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ❌ رفض الطلب
                    </button>
                  </div>
                ) : isMobilePermissionUnlock && (previewModalReq.status === 'pending' || previewModalReq.status === 'pending_admin') ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 20px', fontSize: '13px', background: '#059669' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id, {
                          isMobileUnlockOverride: true,
                          permissionKey: previewModalReq.permissionKey,
                          durationMode: previewUnlockMode,
                          durationValue: previewUnlockMode === 'permanent' || previewUnlockMode === 'date_range'
                            ? null
                            : Math.max(1, Number(previewUnlockValue) || 1),
                          startsAt: previewUnlockMode === 'date_range' ? previewUnlockStart : undefined,
                          expiresAt: previewUnlockMode === 'date_range' ? previewUnlockEnd : undefined,
                          permanent: previewUnlockMode === 'permanent',
                          adminNotes: previewUnlockNote || ''
                        });
                        setPreviewModalReq(null);
                      }}
                    >
                      🔑 إتاحة الصلاحية للموظف ({previewUnlockMode === 'permanent'
                        ? 'دائمة'
                        : previewUnlockMode === 'date_range'
                          ? `${previewUnlockStart || ''} ← ${previewUnlockEnd || ''}`
                          : `${Math.max(1, Number(previewUnlockValue) || 1)} ${previewUnlockMode === 'minutes' ? 'دقيقة' : previewUnlockMode === 'hours' ? 'ساعة' : 'يوم'}`})
                    </button>
                    <button
                      type="button"
                      className="del-btn"
                      style={{ padding: '8px 18px', fontSize: '13px' }}
                      onClick={() => {
                        handleReject(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ❌ رفض طلب الإتاحة
                    </button>
                  </div>
                ) : isFixedDayHoursApproval && (previewModalReq.status === 'pending' || previewModalReq.status === 'pending_admin') ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 20px', fontSize: '13px', background: '#16a34a' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ✅ اعتماد استحقاق أجر اليوم كاملاً
                    </button>
                    <button
                      type="button"
                      className="del-btn"
                      style={{ padding: '8px 18px', fontSize: '13px' }}
                      onClick={() => {
                        handleReject(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ❌ رفض (خصم أجر اليوم)
                    </button>
                  </div>
                ) : previewModalReq.type === 'overtime' && previewModalReq.status === 'pending' ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 20px', fontSize: '13px', background: '#16a34a' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ✅ اعتماد الساعات الإضافية (+{previewModalReq.hours} س بالراتب)
                    </button>
                    <button
                      type="button"
                      className="del-btn"
                      style={{ padding: '8px 18px', fontSize: '13px' }}
                      onClick={() => {
                        handleReject(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                    >
                      ❌ استبعاد الإضافي من الأجر
                    </button>
                  </div>
                ) : (previewModalReq.type === 'penalty' || previewModalReq.subType === 'lateness') && previewModalReq.status === 'pending' ? (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '8px 18px', fontSize: '13px', background: '#dc2626' }}
                      onClick={() => {
                        handleApprove(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                      title="تطبيق الخصم الجزاء المحدد باللائحة فوراً في الرواتب"
                    >
                      ⚖️ تطبيق الخصم الجزاء {previewModalReq.amount ? `(${previewModalReq.amount} ج.م)` : ''}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '8px 16px', fontSize: '13px', border: '1px solid #cbd5e1' }}
                      onClick={() => {
                        handleReject(previewModalReq.id);
                        setPreviewModalReq(null);
                      }}
                      title="عدم تطبيق الخصم وقبول العذر بدون أي استقطاع مالي"
                    >
                      🛡️ عدم تطبيق الخصم (قبول العذر)
                    </button>
                  </div>
                ) : (() => {
                  const isDecided = previewModalReq.status === 'approved' ||
                    previewModalReq.status === 'modified' ||
                    previewModalReq.adminApproved ||
                    previewModalReq.status === 'paid' ||
                    previewModalReq.status === 'partial' ||
                    previewModalReq.status === 'rejected' ||
                    previewModalReq.status === 'cancelled';

                  if (isDecided) {
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {(previewModalReq.status === 'approved' || previewModalReq.status === 'modified' || previewModalReq.adminApproved) ? (
                          <span className="approval-status-badge approved" style={{ padding: '8px 18px', fontSize: '13px', fontWeight: 'bold' }}>
                            {previewModalReq.status === 'modified' ? '✏️ هذا الطلب معتمد ومعدّل من الإدارة العليا' : '🟢 هذا الطلب معتمد وموافق عليه'}
                          </span>
                        ) : previewModalReq.status === 'rejected' ? (
                          <span className="approval-status-badge rejected" style={{ padding: '8px 18px', fontSize: '13px', fontWeight: 'bold' }}>
                            🔴 هذا الطلب تم رفضه
                          </span>
                        ) : null}
                      </div>
                    );
                  }

                  return (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="del-btn"
                        style={{ padding: '8px 18px', fontSize: '13px' }}
                        onClick={() => {
                          handleReject(previewModalReq.id);
                          setPreviewModalReq(null);
                        }}
                      >
                        ✕ رفض الطلب
                      </button>

                      <button
                        type="button"
                        className="btn btn-start"
                        style={{
                          padding: '8px 22px',
                          fontSize: '13.5px',
                          fontWeight: 'bold',
                          background: isDevicePunchMapping ? '#4f46e5' : (isLoan && (isEditingLoan || (loanCustomAmount && parseFloat(loanCustomAmount) !== parseFloat(previewModalReq.amount)))) ? '#2563eb' : undefined
                        }}
                        onClick={() => {
                          if (isDevicePunchMapping) {
                            handleApprove(previewModalReq.id, {
                              mappingEmpId: mappingSelectedEmpId || previewModalReq.suggestedEmployeeId || previewModalReq.employeeId,
                              mappingAction: mappingActionType || 'auto'
                            });
                          } else if (isLoan) {
                            if (loanCustomDueMonth && isPayrollMonthFrozen(loanCustomDueMonth, state.orgSettings || {})) {
                              showToast?.(`🔒 دورة شهر (${loanCustomDueMonth}) مجمدة ولا يمكن جدولة السلفة عليها.`);
                              return;
                            }
                            const origReqDate = String(previewModalReq.date || previewModalReq.createdAt || '').slice(0, 10);
                            const origDue = previewModalReq.dueMonth || previewModalReq.firstInstallmentMonth || previewModalReq.startMonth || (origReqDate ? getPayrollMonthForDate(origReqDate, state.orgSettings || {}) : '');
                            const amountChanged = Boolean(loanCustomAmount && parseFloat(loanCustomAmount) !== parseFloat(previewModalReq.amount));
                            const dueChanged = Boolean(loanCustomDueMonth && origDue && loanCustomDueMonth !== origDue);
                            if (isEditingLoan || amountChanged || dueChanged) {
                              handleApprove(previewModalReq.id, {
                                amount: loanCustomAmount || previewModalReq.amount,
                                loanType: loanCustomType,
                                installmentsCount: loanCustomMonths,
                                monthlyDeduction: loanCustomMonthlyDed,
                                dueMonth: loanCustomDueMonth || origDue,
                                firstInstallmentMonth: loanCustomType === 'installment' ? (loanCustomDueMonth || origDue) : null,
                                startMonth: loanCustomDueMonth || origDue,
                                adminNotes: loanCustomNotes,
                                isModified: isEditingLoan || amountChanged || dueChanged
                              });
                            } else {
                              handleApprove(previewModalReq.id);
                            }
                          } else if (isPermission && isHigherMgmtOrOwner) {
                            handleApprove(previewModalReq.id, {
                              compensationType: previewPermCompChoice,
                              hours: previewPermHoursChoice,
                              syncTimeRange: previewPermSyncTimeRange
                            });
                          } else if (isLeave && isHigherMgmtOrOwner) {
                            handleApprove(previewModalReq.id, {
                              leaveType: previewLeaveTypeChoice,
                              startDate: previewLeaveStartChoice,
                              endDate: previewLeaveEndChoice,
                              daysCount: previewLeaveDaysChoice
                            });
                          } else if (isPlainAdj && isHigherMgmtOrOwner) {
                            handleApprove(previewModalReq.id, {
                              isAdjustmentOverride: true,
                              type: previewAdjKindChoice,
                              unitType: previewAdjUnitTypeChoice,
                              unitValue: previewAdjUnitValueChoice,
                              targetBranchId: previewAdjBranchChoice || null,
                              date: previewAdjDateChoice,
                              reason: previewAdjReasonChoice,
                              adminNotes: previewAdjAdminNoteChoice
                            });
                          } else {
                            handleApprove(previewModalReq.id);
                          }
                          setPreviewModalReq(null);
                        }}
                      >
                        {isDevicePunchMapping
                          ? '✓ اعتماد وتطبيق البصمة وربط الماكينة بالموظف'
                          : isLoan && (isEditingLoan || (loanCustomAmount && parseFloat(loanCustomAmount) !== parseFloat(previewModalReq.amount)))
                            ? `✓ اعتماد السلفة بالمبلغ المعتمد (${loanCustomAmount || previewModalReq.amount} ج.م)`
                            : isPermission && isHigherMgmtOrOwner
                              ? `✓ اعتماد الإذن (${previewPermHoursChoice} س · ${previewPermCompChoice === 'unpaid' ? 'غير مدفوع' : 'مدفوع الأجر'})`
                              : isLeave && isHigherMgmtOrOwner
                                ? `✓ اعتماد الإجازة (${resolveLeaveTypeInfo(previewLeaveTypeChoice).shortLabel} · ${previewLeaveDaysChoice} يوم)`
                                : isPlainAdj && isHigherMgmtOrOwner
                                  ? (() => {
                                      const calcPrev = computeAdjustmentMonetaryBreakdown({
                                        emp: empObj,
                                        employeeId: previewModalReq.employeeId,
                                        branchId: previewAdjBranchChoice || previewModalReq.branchId,
                                        date: previewAdjDateChoice || previewModalReq.date,
                                        unitType: previewAdjUnitTypeChoice,
                                        unitValue: previewAdjUnitValueChoice,
                                        explicitAmount: previewAdjUnitTypeChoice === 'fixed' ? previewAdjUnitValueChoice : null,
                                        state
                                      });
                                      return `✓ اعتماد ${previewAdjKindChoice === 'bonus' ? 'المكافأة' : 'الخصم'} (${calcPrev.amount} ج.م)`;
                                    })()
                                  : isExpense
                                  ? '✓ موافقة واعتماد الفاتورة / المصروف'
                                  : isRecruitmentNeed
                                    ? '✓ موافقة واعتماد طلب احتياج التوظيف'
                                    : '✓ اعتماد وموافقة الطلب فوراً'}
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

      {/* ── HIGH-FIDELITY IN-APP LIGHTBOX & COMPARISON MODAL (Zero White Windows) ── */}
      {lightboxPhoto && (
        <div
          className="lightbox-overlay"
          onClick={() => { setLightboxPhoto(null); setPhotoZoom(1); setPhotoRotation(0); setShowSideBySide(false); }}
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
            padding: '20px',
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          {/* Header Bar */}
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '920px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '14px',
              color: '#fff',
              flexWrap: 'wrap',
              gap: '10px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '20px' }}>📸</span>
              <div>
                <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#f8fafc' }}>
                  {lightboxPhoto.title || 'معاينة الصورة بالحجم الكامل'}
                </h4>
                {lightboxPhoto.compareUrl && (
                  <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                    {showSideBySide ? 'وضع المقارنة جنباً إلى جنب نشط' : 'يتوفر مقارنة مع الصورة الرسمية'}
                  </span>
                )}
              </div>
            </div>

            {/* Toolbar Buttons */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {lightboxPhoto.compareUrl && (
                <button
                  type="button"
                  onClick={() => setShowSideBySide(!showSideBySide)}
                  className="btn"
                  style={{
                    background: showSideBySide ? '#0d9488' : 'rgba(255,255,255,0.12)',
                    color: '#fff',
                    border: '1px solid rgba(255,255,255,0.2)',
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  ⚖️ {showSideBySide ? 'إلغاء المقارنة' : 'مقارنة الصورتين'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPhotoZoom(z => Math.min(3, z + 0.25))}
                className="btn"
                style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', padding: '6px 12px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}
                title="تكبير"
              >
                🔍+
              </button>
              <button
                type="button"
                onClick={() => setPhotoZoom(z => Math.max(0.5, z - 0.25))}
                className="btn"
                style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', padding: '6px 12px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}
                title="تصغير"
              >
                🔍-
              </button>
              <button
                type="button"
                onClick={() => setPhotoRotation(r => (r + 90) % 360)}
                className="btn"
                style={{ background: 'rgba(255,255,255,0.12)', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', padding: '6px 12px', borderRadius: '8px', fontSize: '14px', cursor: 'pointer' }}
                title="تدوير الصورة"
              >
                🔄
              </button>
              <button
                type="button"
                onClick={() => { setLightboxPhoto(null); setPhotoZoom(1); setPhotoRotation(0); setShowSideBySide(false); }}
                className="btn"
                style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: '8px', fontSize: '13px', fontWeight: 800, cursor: 'pointer' }}
              >
                ✕ إغلاق
              </button>
            </div>
          </div>

          {/* Photo Container */}
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: showSideBySide ? '1100px' : '850px',
              maxHeight: '80vh',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '20px',
              overflow: 'auto',
              padding: '10px'
            }}
          >
            {showSideBySide && lightboxPhoto.compareUrl ? (
              <>
                <div style={{ flex: 1, textAlign: 'center', background: 'rgba(0,0,0,0.5)', padding: '12px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.15)' }}>
                  <div style={{ color: '#38bdf8', fontWeight: 800, fontSize: '13px', marginBottom: '8px' }}>
                    {lightboxPhoto.compareTitle || 'الصورة المسجلة الرسمية'}
                  </div>
                  <img
                    src={lightboxPhoto.compareUrl}
                    alt="الصورة المقارنة"
                    style={{
                      maxWidth: '100%',
                      maxHeight: '65vh',
                      objectFit: 'contain',
                      borderRadius: '8px',
                      transform: `scale(${photoZoom}) rotate(${photoRotation}deg)`,
                      transition: 'transform 0.2s ease'
                    }}
                  />
                </div>
                <div style={{ flex: 1, textAlign: 'center', background: 'rgba(0,0,0,0.5)', padding: '12px', borderRadius: '12px', border: '2px solid #0d9488' }}>
                  <div style={{ color: '#2dd4bf', fontWeight: 800, fontSize: '13px', marginBottom: '8px' }}>
                    📸 الصورة الحية / المطلوب اعتمادها
                  </div>
                  <img
                    src={lightboxPhoto.url}
                    alt="الصورة الحالية"
                    style={{
                      maxWidth: '100%',
                      maxHeight: '65vh',
                      objectFit: 'contain',
                      borderRadius: '8px',
                      transform: `scale(${photoZoom}) rotate(${photoRotation}deg)`,
                      transition: 'transform 0.2s ease'
                    }}
                  />
                </div>
              </>
            ) : (
              <div style={{ textAlign: 'center' }}>
                <img
                  src={lightboxPhoto.url}
                  alt={lightboxPhoto.title || 'صورة'}
                  style={{
                    maxWidth: '100%',
                    maxHeight: '75vh',
                    objectFit: 'contain',
                    borderRadius: '12px',
                    boxShadow: '0 10px 35px rgba(0,0,0,0.6)',
                    border: '2px solid rgba(255,255,255,0.15)',
                    transform: `scale(${photoZoom}) rotate(${photoRotation}deg)`,
                    transition: 'transform 0.2s ease'
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default React.memo(RequestsModule);
