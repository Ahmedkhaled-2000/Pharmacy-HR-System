import React, { useState, useMemo, useEffect } from 'react';
import { arabicWeekday, fmt, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import {
  DEFAULT_PERMISSION_POLICY,
  applyApprovedPermissionsToShifts,
  recalculateEmployeeCycleLateness,
  revokePermissionEffectsAndRecalculate,
  reactivatePermissionEffectsAndRecalculate,
  simulatePermissionActionImpact,
  changePermissionCompensationAndRecalculate
} from '../../utils/latePenaltyEngine';
import { PermissionCycleHistoryAndControls } from '../requests/RequestCycleContextPanels';
import { notifyAdminOnNewRequest } from '../../utils/gmailService';
import { getActivePayrollMonth, getCycleDateRange, getPayrollMonthForDate, isDateInCycleRange, isPayrollMonthFrozen } from '../../utils/periodEngine';
import { apiSubmitRequestAtomic, apiSubmitRequestDecision } from '../../utils/apiClient';
import { isDualApprovalRequest } from '../../utils/jobsHelper';

export default function EmployeePermissionsManagementModule({
  state,
  setState,
  saveState,
  currentBranch,
  authRole = 'admin',
  currentEmployee = null,
  showToast,
  filterFn = null,
  monthPicker = null,
  filterMode = 'month',
  customFrom = '',
  customTo = '',
  hidePolicySettings = false,
  executeWithOwnerGuard
}) {
  const isBranchManager = authRole === 'branch';
  const canIssueExceptional = authRole === 'admin' || authRole === 'owner' || authRole === 'branch';
  const canCancelPermission = authRole === 'admin' || authRole === 'owner';
  const effectiveBranchId = isBranchManager ? currentBranch?.id : null;

  // ── السياسة الخاصة بالأذونات ──
  const permPolicy = state.permissionPolicy || state.orgSettings?.permissionPolicy || DEFAULT_PERMISSION_POLICY;
  const [maxHours, setMaxHours] = useState(permPolicy.maxHoursPerPermission || 2);
  const [maxMonthlyCount, setMaxMonthlyCount] = useState(permPolicy.maxPermissionsPerMonth || 2);
  const [cycleStartDay, setCycleStartDay] = useState(permPolicy.cycleStartDay || state.orgSettings?.payrollPayoutStartDay || 21);
  const [cycleEndDay, setCycleEndDay] = useState(permPolicy.cycleEndDay || state.orgSettings?.payrollPayoutEndDay || 20);
  const [isSavingPolicy, setIsSavingPolicy] = useState(false);

  // مزامنة إعدادات سياسة الأذونات وأيام دورة الشهر تلقائياً عند تحديثها
  useEffect(() => {
    setMaxHours(permPolicy.maxHoursPerPermission || 2);
    setMaxMonthlyCount(permPolicy.maxPermissionsPerMonth || 2);
    const sDay = permPolicy.cycleStartDay || state.orgSettings?.payrollPayoutStartDay || 21;
    const eDay = permPolicy.cycleEndDay || state.orgSettings?.payrollPayoutEndDay || 20;
    setCycleStartDay(sDay);
    setCycleEndDay(eDay);
  }, [permPolicy.maxHoursPerPermission, permPolicy.maxPermissionsPerMonth, permPolicy.cycleStartDay, permPolicy.cycleEndDay, state.orgSettings?.payrollPayoutStartDay, state.orgSettings?.payrollPayoutEndDay]);

  const effectiveCycleOrgSettings = useMemo(() => ({
    ...(state.orgSettings || {}),
    payrollPayoutStartDay: parseInt(cycleStartDay, 10) || permPolicy.cycleStartDay || state.orgSettings?.payrollPayoutStartDay || 21,
    payrollPayoutEndDay: parseInt(cycleEndDay, 10) || permPolicy.cycleEndDay || state.orgSettings?.payrollPayoutEndDay || 20
  }), [state.orgSettings, cycleStartDay, cycleEndDay, permPolicy.cycleStartDay, permPolicy.cycleEndDay]);

  // ── الفلاتر ──
  const [selectedMonth, setSelectedMonth] = useState(() => monthPicker || getActivePayrollMonth(effectiveCycleOrgSettings));
  const activeCycleRange = useMemo(() => {
    return getCycleDateRange(selectedMonth, effectiveCycleOrgSettings);
  }, [selectedMonth, effectiveCycleOrgSettings]);
  const [filterBranch, setFilterBranch] = useState(effectiveBranchId || '');
  const [filterEmployeeId, setFilterEmployeeId] = useState('');
  const [filterStatus, setFilterStatus] = useState('all'); // all | pending | approved | rejected | exceptional
  const [filterType, setFilterType] = useState('all'); // all | late | early
  const [searchQuery, setSearchQuery] = useState('');

  // ── النوافذ المنبثقة (Modals) ──
  const [previewReq, setPreviewReq] = useState(null);
  const [previewPermComp, setPreviewPermComp] = useState('paid');
  const [isSavingPermComp, setIsSavingPermComp] = useState(false);

  const openPermPreview = (permObj) => {
    setPreviewReq(permObj);
    const isUnp = permObj?.compensationType === 'unpaid' || permObj?.isUnpaid === true || permObj?.isUnpaidPermission === true;
    setPreviewPermComp(isUnp ? 'unpaid' : 'paid');
  };

  const handleSavePermCompInPreview = async (targetMode) => {
    if (!previewReq || isBranchManager || isSavingPermComp) return;
    const pDate = String(previewReq.reqDate || previewReq.date || '').slice(0, 10);
    const pCycle = pDate ? getPayrollMonthForDate(pDate, state?.orgSettings) : selectedMonth;
    if (isPayrollMonthFrozen(pCycle, state?.orgSettings) && authRole !== 'owner') {
      showToast?.('🔒 دورة الراتب مقفلة/مجمدة؛ يتطلب التعديل صلاحية المالك.');
      return;
    }
    const performUpdate = async () => {
      setIsSavingPermComp(true);
      try {
        const actorName = currentEmployee?.name || (authRole === 'owner' ? 'المالك والمدير العام' : 'الإدارة العليا');
        const nextState = changePermissionCompensationAndRecalculate({
          perm: previewReq,
          state,
          compensationType: targetMode,
          actorName,
          actorRole: authRole
        });
        const updatedRecord =
          (nextState.requests || []).find((r) => r && String(r.id) === String(previewReq.id)) ||
          (nextState.permissionRequests || []).find((r) => r && String(r.id) === String(previewReq.id)) ||
          { ...previewReq, compensationType: targetMode, isPaid: targetMode === 'paid', isUnpaid: targetMode === 'unpaid' };

        if (setState) setState(nextState);
        setPreviewReq({ ...previewReq, ...updatedRecord });
        setPreviewPermComp(targetMode);

        await apiSubmitRequestDecision({
          requestId: previewReq.id,
          decision: 'update_attributes',
          role: authRole,
          actorRole: authRole,
          actorName,
          compensationType: targetMode,
          isPaid: targetMode === 'paid',
          isUnpaid: targetMode === 'unpaid',
          request: updatedRecord,
          shifts: nextState.shifts,
          lateIncidents: nextState.lateIncidents
        }, { keepalive: true }).catch(() => { });

        if (saveState) {
          await saveState(
            nextState,
            { entityType: 'request', entityId: previewReq.id, employeeId: previewReq.employeeId, immediate: true, keepalive: true },
            {
              requests: nextState.requests,
              permissionRequests: nextState.permissionRequests,
              permissions: nextState.permissions,
              shifts: nextState.shifts,
              lateIncidents: nextState.lateIncidents
            },
            { immediate: true, keepalive: true }
          );
        }
        showToast?.(`✅ تم تحويل الإذن إلى (${targetMode === 'unpaid' ? 'غير مدفوع الأجر - إعفاء فقط' : 'مدفوع الأجر'}) بنجاح`);
      } finally {
        setIsSavingPermComp(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApprovePermissions || locks.lockApproveRequests) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
        actionTitle: 'تعديل احتساب ساعات الإذن',
        actionDetails: `${previewReq.employeeName || ''} · ${targetMode === 'unpaid' ? 'غير مدفوع' : 'مدفوع الأجر'}`,
        onExecute: performUpdate
      });
      return;
    }
    await performUpdate();
  };
  const [showExceptionalModal, setShowExceptionalModal] = useState(false);
  const [cancelModalPerm, setCancelModalPerm] = useState(null);
  const [cancelMode, setCancelMode] = useState('full_recalc'); // 'hours_only' | 'full_recalc'
  const [cancelReason, setCancelReason] = useState('');
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [reactivateModalPerm, setReactivateModalPerm] = useState(null);
  const [reactivateMode, setReactivateMode] = useState('paid'); // 'unpaid' | 'paid'
  const [reactivateReason, setReactivateReason] = useState('');
  const [reactivateSubmitting, setReactivateSubmitting] = useState(false);
  const [isHealingStale, setIsHealingStale] = useState(false);

  // ── نموذج الإذن الاستثنائي ──
  const [excEmpId, setExcEmpId] = useState('');
  const [excDate, setExcDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [excPermType, setExcPermType] = useState('late'); // late | early
  const [excStartTime, setExcStartTime] = useState('08:00');
  const [excEndTime, setExcEndTime] = useState('10:00');
  const [excReason, setExcReason] = useState('');
  const [excCompensationType, setExcCompensationType] = useState('paid'); // 'paid' | 'unpaid'
  const [excSubmitting, setExcSubmitting] = useState(false);

  const branches = state.branches || [];
  const employees = (state.employees || []).filter((e) => {
    if (isBranchManager && effectiveBranchId) {
      // Exclude branch manager
      const liveBranch = (state.branches || []).find(b => String(b.id) === String(effectiveBranchId)) || currentBranch;
      const empIdStr = String(e.id || '').trim();
      const empCodeStr = String(e.code || '').trim();
      const empUserStr = String(e.username || '').trim().toLowerCase();

      const mgrIds = [liveBranch?.managerId, liveBranch?.manager_id, liveBranch?.managerEmpId, currentBranch?.managerId].filter(Boolean).map(v => String(v).trim());
      if (mgrIds.some(id => empIdStr === id || empCodeStr === id)) return false;

      const mgrCodes = [liveBranch?.managerCode, liveBranch?.manager_code, currentBranch?.managerCode].filter(Boolean).map(v => String(v).trim());
      if (mgrCodes.some(code => empCodeStr === code || empIdStr === code)) return false;

      if (liveBranch?.username && (empUserStr === String(liveBranch.username).trim().toLowerCase() || empCodeStr.toLowerCase() === String(liveBranch.username).trim().toLowerCase())) return false;

      if (e.isBranchManager || e.isManager || e.is_manager || e.role === 'branch_manager' || e.role === 'manager' || e.role === 'branch') return false;
      if (e.jobTitle) {
        const t = String(e.jobTitle).trim().toLowerCase();
        if (t.includes('مدير') || t.includes('manager')) return false;
      }

      return (
        String(e.branchId) === String(effectiveBranchId) ||
        (e.branchesDetails && e.branchesDetails.some((bd) => String(bd.branchId) === String(effectiveBranchId)))
      );
    }
    return true;
  });

  // حساب مدة الإذن بالساعات والدقائق
  const computeDurationObj = (start, end) => {
    if (!start || !end) return { hours: 0, minutes: 0, text: '—' };
    const [h1, m1] = start.split(':').map(Number);
    const [h2, m2] = end.split(':').map(Number);
    if (h1 === h2 && (m1 || 0) === (m2 || 0)) {
      return { hours: 0, minutes: 0, text: '0 دقيقة' };
    }
    let diff = (h2 * 60 + (m2 || 0)) - (h1 * 60 + (m1 || 0));
    if (diff < 0) diff += 24 * 60;
    const hrs = Math.floor(diff / 60);
    const mins = diff % 60;
    let txt = '';
    if (hrs > 0) txt += `${hrs} ساعة `;
    if (mins > 0) txt += `${mins} دقيقة`;
    return {
      minutes: diff,
      hours: Math.round((diff / 60) * 100) / 100,
      text: txt || `${diff} دقيقة`
    };
  };

  // ── حفظ سياسة الأذونات ──
  const handleSavePolicy = async () => {
    const performSavePolicy = async () => {
      setIsSavingPolicy(true);
      try {
        const nowIso = new Date().toISOString();
        const updatedPolicy = {
          ...permPolicy,
          maxHoursPerPermission: parseFloat(maxHours) || 2,
          maxPermissionsPerMonth: parseInt(maxMonthlyCount, 10) || 2,
          cycleStartDay: parseInt(cycleStartDay, 10) || 21,
          cycleEndDay: parseInt(cycleEndDay, 10) || 20,
          updatedAt: nowIso
        };
        const updatedOrgSettings = {
          ...(state.orgSettings || {}),
          permissionPolicy: updatedPolicy,
          updatedAt: nowIso
        };
        const updatedState = {
          ...state,
          permissionPolicy: updatedPolicy,
          orgSettings: updatedOrgSettings
        };
        if (setState) setState(updatedState);
        if (saveState) {
          await saveState(
            updatedState,
            { entityType: 'orgSettings', immediate: true, keepalive: true },
            { permissionPolicy: updatedPolicy, orgSettings: updatedOrgSettings },
            { immediate: true, keepalive: true }
          );
        }
        showToast?.('✅ تم حفظ ضوابط وسياسة أذونات الموظفين ومزامنتها بنجاح');
      } catch (err) {
        console.error(err);
        showToast?.('❌ حدث خطأ أثناء حفظ السياسة');
      } finally {
        setIsSavingPolicy(false);
      }
    };

    if (state.orgSettings?.ownerModificationLocks?.lockEditSystemPermissions) {
      executeWithOwnerGuard?.({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حفظ وتعديل سياسة وضوابط الأذونات',
        actionDetails: `الحد الأقصى للإذن: ${maxHours} ساعات · الحد الشهري: ${maxMonthlyCount} أذونات`,
        onExecute: performSavePolicy
      });
      return;
    }

    await performSavePolicy();
  };

  // ── جميع طلبات الأذونات (مدمجة من كافة المصادر بدون تكرار) ──
  const allPermissions = useMemo(() => {
    const dedup = new Map();
    const isPermRecord = (r) => {
      if (!r || typeof r !== 'object') return false;
      const t = String(r.type || '').toLowerCase();
      return (
        t === 'permission' ||
        t === 'permission_request' ||
        t === 'إذن' ||
        t === 'اذن' ||
        t === 'late_permission' ||
        t === 'early_permission' ||
        t === 'early_leave' ||
        Boolean(r.permType)
      );
    };

    const combined = [
      ...(state.requests || []),
      ...(state.permissionRequests || []),
      ...(state.permissions || [])
    ];

    combined.forEach((r) => {
      if (!isPermRecord(r)) return;
      const rId = String(r.id || `${r.employeeId || ''}_${r.date || ''}_${r.startTime || ''}_${r.endTime || ''}`);
      const prev = dedup.get(rId);
      if (!prev) {
        dedup.set(rId, r);
      } else {
        const isCancelled = Boolean(r.isCancelled || r.status === 'cancelled' || prev.isCancelled || prev.status === 'cancelled');
        const isRejected = !isCancelled && Boolean(r.status === 'rejected' || r.isRejected || prev.status === 'rejected' || prev.isRejected);
        const isApproved = !isCancelled && !isRejected && Boolean(r.status === 'approved' || r.adminApproved || prev.status === 'approved' || prev.adminApproved);
        dedup.set(rId, {
          ...prev,
          ...r,
          status: isCancelled ? 'cancelled' : (isApproved ? 'approved' : (isRejected ? 'rejected' : (r.status || prev.status || 'pending'))),
          isCancelled,
          isRejected,
          adminApproved: isApproved
        });
      }
    });

    return Array.from(dedup.values())
      .map((r) => {
        const dur = computeDurationObj(r.startTime || r.fromTime || r.exitTime, r.endTime || r.toTime || r.returnTime);
        const emp = (state.employees || []).find((e) => String(e.id) === String(r.employeeId) || (r.employeeCode && String(e.code) === String(r.employeeCode)));
        const branch = (state.branches || []).find((b) => String(b.id) === String(r.branchId || emp?.branchId));
        const reqDate = String(r.date || r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '')).slice(0, 10);
        return {
          ...r,
          durationObj: dur,
          computedDurationText: r.durationText || dur.text,
          computedHours: r.hours || dur.hours,
          empObj: emp,
          branchName: branch ? branch.name : (r.branchName || 'الفرع الرئيسي'),
          reqDate
        };
      })
      .sort((a, b) => {
        const dA = String(a.reqDate || '');
        const dB = String(b.reqDate || '');
        if (dB !== dA) return dB.localeCompare(dA);
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      });
  }, [state.requests, state.permissionRequests, state.permissions, state.employees, state.branches]);

  // حساب استخدام الموظفين للأذونات العادية النشطة في الدورة الشهرية المختارة (من يوم cycleStartDay إلى cycleEndDay)
  const employeeUsageMap = useMemo(() => {
    const map = new Map();
    allPermissions.forEach((p) => {
      const s = String(p.status || 'pending').toLowerCase().trim();
      const isInactive = s === 'rejected' || s === 'cancelled' || s === 'waived' || p.isRejected || p.isCancelled;
      if (!isInactive && !p.isExceptional && isDateInCycleRange(p.reqDate, activeCycleRange)) {
        const key = String(p.empObj?.id || p.employeeId || p.employeeCode || '');
        if (!key) return;
        map.set(key, (map.get(key) || 0) + 1);
      }
    });
    return map;
  }, [allPermissions, activeCycleRange]);

  // مواعيد آخر إذنين قام بهما الموظف المختار داخل نافذة الإذن الاستثنائي + استهلاكه في الدورة الحالية
  const { selectedEmpLastTwoPerms, selectedEmpCycleUsedCount } = useMemo(() => {
    if (!excEmpId) return { selectedEmpLastTwoPerms: [], selectedEmpCycleUsedCount: 0 };
    const emp = (state.employees || []).find((e) => String(e.id) === String(excEmpId));
    const empKeys = new Set([String(excEmpId), emp?.id ? String(emp.id) : '', emp?.code ? String(emp.code) : ''].filter(Boolean));

    const empPerms = allPermissions.filter((p) => {
      const pId = p.employeeId ? String(p.employeeId) : '';
      const pCode = p.employeeCode ? String(p.employeeCode) : '';
      const pObjId = p.empObj?.id ? String(p.empObj.id) : '';
      return (pId && empKeys.has(pId)) || (pCode && empKeys.has(pCode)) || (pObjId && empKeys.has(pObjId));
    });

    const usedCount = employeeUsageMap.get(String(emp?.id || excEmpId)) || 0;
    return {
      selectedEmpLastTwoPerms: empPerms.slice(0, 2),
      selectedEmpCycleUsedCount: usedCount
    };
  }, [excEmpId, allPermissions, state.employees, employeeUsageMap]);

  // تصفية الأذونات طبقاً للدورة الشهرية الفعلية
  const filteredPermissions = useMemo(() => {
    return allPermissions.filter((p) => {
      if (isBranchManager && effectiveBranchId) {
        if (p.branchId && String(p.branchId) !== String(effectiveBranchId)) return false;
      } else if (filterBranch && String(p.branchId) !== String(filterBranch)) {
        return false;
      }

      if (filterEmployeeId && String(p.employeeId) !== String(filterEmployeeId) && String(p.empObj?.id || '') !== String(filterEmployeeId)) return false;

      if (selectedMonth && (!p.reqDate || !isDateInCycleRange(p.reqDate, activeCycleRange))) return false;

      if (filterType !== 'all') {
        if (filterType === 'late' && p.permType !== 'late') return false;
        if (filterType === 'early' && p.permType !== 'early') return false;
      }

      if (filterStatus !== 'all') {
        if (filterStatus === 'exceptional') {
          if (!p.isExceptional) return false;
        } else if (filterStatus === 'cancelled') {
          if (p.status !== 'cancelled' && !p.isCancelled) return false;
        } else if (filterStatus === 'pending') {
          if (p.adminApproved || p.isCancelled || p.isRejected || p.status === 'approved' || p.status === 'rejected') return false;
          if (isBranchManager && (p.branchApproved || p.submittedByBranchManager || p.status === 'pending_admin')) return false;
          if (!isBranchManager && p.status !== 'pending' && p.status !== 'pending_admin') return false;
        } else if (p.status !== filterStatus || p.isCancelled) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const name = (p.employeeName || p.empObj?.name || '').toLowerCase();
        const nickname = (p.empObj?.nickname || '').toLowerCase();
        const code = (p.employeeCode || p.empObj?.code || '').toLowerCase();
        const reason = (p.reason || '').toLowerCase();
        if (!name.includes(q) && !nickname.includes(q) && !code.includes(q) && !reason.includes(q)) return false;
      }

      return true;
    });
  }, [allPermissions, isBranchManager, effectiveBranchId, filterBranch, filterEmployeeId, selectedMonth, activeCycleRange, filterType, filterStatus, searchQuery]);

  // الإحصائيات للدورة المختارة
  const stats = useMemo(() => {
    const monthPerms = allPermissions.filter((p) => p.reqDate && isDateInCycleRange(p.reqDate, activeCycleRange) && p.status !== 'cancelled' && !p.isCancelled);
    const approved = monthPerms.filter((p) => p.status === 'approved' || p.adminApproved);
    const pending = monthPerms.filter((p) => p.status === 'pending' && !p.adminApproved);
    const exceptional = monthPerms.filter((p) => p.isExceptional);
    const totalHours = approved.reduce((acc, p) => acc + (parseFloat(p.computedHours) || 0), 0);

    return {
      total: monthPerms.length,
      approvedCount: approved.length,
      pendingCount: pending.length,
      exceptionalCount: exceptional.length,
      totalHours: Math.round(totalHours * 100) / 100
    };
  }, [allPermissions, activeCycleRange]);

  // ── اعتماد إذن (مع تطبيق الموافقة المزدوجة الصارمة ومنع تجاوز مدير الفرع) ──
  const handleApprovePermission = async (permId, compensationType = 'paid') => {
    const targetPerm = allPermissions.find((p) => p.id === permId);
    if (!targetPerm) return;

    if (isBranchManager) {
      if (targetPerm.submittedByBranchManager || targetPerm.targetApproval === 'admin_only' || targetPerm.isExceptional) {
        showToast?.('⏳ هذا الطلب مرفوع بالفعل إلى الإدارة العليا؛ الاعتماد النهائي من صلاحية الإدارة العليا فقط');
        return;
      }
      if (targetPerm.branchApproved && !targetPerm.adminApproved) {
        showToast?.('🟡 تم تسجيل موافقة الفرع مسبقاً والطلب بانتظار اعتماد الإدارة العليا');
        return;
      }
    }

    const performApprove = async () => {
      const approveNowIso = new Date().toISOString();
      const actorName = currentEmployee?.name || (authRole === 'owner' ? 'المالك والمدير العام' : (isBranchManager ? (currentBranch?.managerName || 'مدير الفرع') : 'الإدارة العليا'));
      const permNeedsAdmin = isDualApprovalRequest({ ...targetPerm, type: 'permission' }, state) || Boolean(targetPerm.isExceptional);
      const isBranchStageOnly = isBranchManager && permNeedsAdmin && !targetPerm.adminApproved;

      const approvePatch = isBranchStageOnly
        ? {
            status: 'pending_admin',
            adminApproved: false,
            branchApproved: true,
            branchDecision: 'approved',
            branchRejected: false,
            branchApprovedAt: targetPerm.branchApprovedAt || approveNowIso,
            branchApproverName: targetPerm.branchApproverName || actorName,
            branchApproverRole: 'مدير فرع',
            branchApproverId: currentEmployee?.id || currentBranch?.managerId || null,
            compensationType: compensationType || targetPerm.compensationType || 'paid',
            isUnpaid: (compensationType || targetPerm.compensationType) === 'unpaid',
            isPaid: (compensationType || targetPerm.compensationType || 'paid') === 'paid',
            updatedAt: approveNowIso
          }
        : {
            status: 'approved',
            adminApproved: true,
            branchApproved: true,
            ...(!targetPerm.branchApprovedAt && !targetPerm.submittedByBranchManager && !isBranchManager ? { branchAutoApprovedByAdmin: true } : {}),
            compensationType: compensationType || targetPerm.compensationType || 'paid',
            isUnpaid: compensationType === 'unpaid',
            isPaid: compensationType === 'paid',
            approvedAt: targetPerm.approvedAt || approveNowIso,
            approvedBy: targetPerm.approvedBy || actorName,
            updatedAt: approveNowIso
          };

      const updatedRequests = (state.requests || []).map((r) => (r.id === permId ? { ...r, ...approvePatch } : r));
      const updatedPermRequests = (state.permissionRequests || []).map((r) => (r.id === permId ? { ...r, ...approvePatch } : r));

      let updatedShifts = state.shifts || [];
      let updatedLateIncidents = [...(state.lateIncidents || [])];

      if (!isBranchStageOnly) {
        updatedShifts = applyApprovedPermissionsToShifts({
          ...state,
          requests: updatedRequests,
          permissionRequests: updatedPermRequests
        });

        if (targetPerm.employeeId) {
          try {
            const { incidents } = recalculateEmployeeCycleLateness({
              employeeId: targetPerm.employeeId,
              cycleFilterFn: null,
              state: { ...state, requests: updatedRequests, shifts: updatedShifts },
              payrollCycleId: (targetPerm.reqDate || new Date().toISOString()).slice(0, 7)
            });
            const incidentIds = new Set(incidents.map((i) => i.id));
            updatedLateIncidents = [
              ...updatedLateIncidents.filter((i) => !incidentIds.has(i.id) && String(i.employeeId) !== String(targetPerm.employeeId)),
              ...incidents
            ];
          } catch (e) {
            console.error('Error recalculating upon permission approval:', e);
          }
        }
      }

      const updatedState = {
        ...state,
        requests: updatedRequests,
        permissionRequests: updatedPermRequests,
        shifts: updatedShifts,
        lateIncidents: updatedLateIncidents
      };

      if (setState) setState(updatedState);
      await apiSubmitRequestDecision({
        requestId: permId,
        decision: 'approve',
        newStatus: approvePatch.status,
        role: isBranchManager ? 'branch' : authRole,
        actorRole: isBranchManager ? 'branch' : authRole,
        actorName,
        ...(isBranchStageOnly ? { branchApproved: true, branchDecision: 'approved', branchApproverName: actorName } : {}),
        request: { ...targetPerm, ...approvePatch }
      }, { keepalive: true }).catch(() => {});
      if (saveState) {
        await saveState(
          updatedState,
          { entityType: 'request', entityId: permId, employeeId: targetPerm.employeeId, immediate: true, keepalive: true },
          {
            requests: updatedRequests,
            permissionRequests: updatedPermRequests,
            shifts: updatedShifts,
            lateIncidents: updatedLateIncidents
          },
          { immediate: true, keepalive: true }
        );
      }
      showToast?.(
        isBranchStageOnly
          ? '📤 تم تسجيل موافقة الفرع ورفع الإذن إلى الإدارة العليا للاعتماد النهائي'
          : `✅ تم اعتماد الإذن (${compensationType === 'unpaid' ? 'غير مدفوع الأجر / إعفاء فقط' : 'مدفوع الأجر / احتساب ساعات'}) وتعديل البصمة بنجاح`
      );
      if (previewReq?.id === permId) {
        setPreviewReq({ ...previewReq, ...approvePatch });
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (!isBranchManager && (locks.lockApprovePermissions || locks.lockApproveRequests)) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
        actionTitle: `اعتماد إذن (${targetPerm.employeeName || targetPerm.employeeId})`,
        actionDetails: `تاريخ الإذن: ${targetPerm.reqDate || targetPerm.date || '—'} · المدة: ${targetPerm.durationText || ''}`,
        onExecute: performApprove
      });
      return;
    }

    await performApprove();
  };

  // ── رفض إذن ──
  const handleRejectPermission = async (permId) => {
    const targetPerm = allPermissions.find((p) => p.id === permId);
    if (isBranchManager && (targetPerm?.submittedByBranchManager || targetPerm?.targetApproval === 'admin_only' || targetPerm?.isExceptional)) {
      showToast?.('⏳ هذا الطلب بيد الإدارة العليا حالياً ولا يمكن رفضه من الفرع');
      return;
    }

    const performReject = async () => {
      const nowIso = new Date().toISOString();
      const actorName = currentEmployee?.name || (isBranchManager ? (currentBranch?.managerName || 'مدير الفرع') : 'الإدارة العليا');
      const permNeedsAdmin = isDualApprovalRequest({ ...(targetPerm || {}), type: 'permission' }, state) || Boolean(targetPerm?.isExceptional);
      const isBranchStageOnly = isBranchManager && permNeedsAdmin && !targetPerm?.adminApproved;

      const rejectPatch = isBranchStageOnly
        ? {
            status: 'pending_admin',
            branchApproved: false,
            branchDecision: 'rejected',
            branchRejected: true,
            branchRejectedAt: nowIso,
            branchRejecterName: actorName,
            adminApproved: false,
            updatedAt: nowIso
          }
        : {
            status: 'rejected',
            isRejected: true,
            adminApproved: false,
            branchApproved: false,
            rejectedAt: nowIso,
            rejectedBy: actorName,
            updatedAt: nowIso
          };
      const updatedRequests = (state.requests || []).map((r) => (r.id === permId ? { ...r, ...rejectPatch } : r));
      const updatedPermRequests = (state.permissionRequests || []).map((r) => (r.id === permId ? { ...r, ...rejectPatch } : r));

      const updatedState = {
        ...state,
        requests: updatedRequests,
        permissionRequests: updatedPermRequests
      };

      if (setState) setState(updatedState);
      await apiSubmitRequestDecision({
        requestId: permId,
        decision: 'reject',
        newStatus: rejectPatch.status,
        role: isBranchManager ? 'branch' : authRole,
        actorRole: isBranchManager ? 'branch' : authRole,
        actorName,
        ...(isBranchStageOnly ? { branchApproved: false } : {}),
        request: { ...(targetPerm || {}), ...rejectPatch }
      }, { keepalive: true }).catch(() => {});
      if (saveState) {
        await saveState(
          updatedState,
          { entityType: 'request', entityId: permId, immediate: true, keepalive: true },
          { requests: updatedRequests, permissionRequests: updatedPermRequests },
          { immediate: true, keepalive: true }
        );
      }
      showToast?.(isBranchStageOnly ? '📤 تم تسجيل عدم موافقة الفرع ورفع القرار للإدارة العليا' : '⚠️ تم رفض طلب الإذن');
      if (previewReq?.id === permId) {
        setPreviewReq({ ...previewReq, ...rejectPatch });
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (!isBranchManager && locks.lockRejectRequests) {
      executeWithOwnerGuard?.({
        lockKey: 'lockRejectRequests',
        actionTitle: `رفض إذن (${targetPerm?.employeeName || permId})`,
        actionDetails: 'رفض طلب الإذن',
        onExecute: performReject
      });
      return;
    }

    await performReject();
  };

  // ── محاكاة فورية غير تدميرية للأثر المالي واللائحي قبل الإلغاء أو إعادة التفعيل ──
  const cancelSimulation = useMemo(() => {
    if (!cancelModalPerm) return null;
    return simulatePermissionActionImpact({
      perm: cancelModalPerm,
      state,
      actionType: 'cancel',
      mode: cancelMode
    });
  }, [cancelModalPerm, cancelMode, state]);

  const reactivateSimulation = useMemo(() => {
    if (!reactivateModalPerm) return null;
    return simulatePermissionActionImpact({
      perm: reactivateModalPerm,
      state,
      actionType: 'reactivate',
      mode: reactivateMode
    });
  }, [reactivateModalPerm, reactivateMode, state]);

  // ── رصد الأذونات الملغاة المعلقة التي لم تنعكس آثارها بالكامل على البصمات أو التأخيرات (تنظيف ذاتي آمن) ──
  const staleCancelledPermissions = useMemo(() => {
    return allPermissions.filter((p) => {
      if (!p || (p.status !== 'cancelled' && !p.isCancelled)) return false;
      const empIdStr = String(p.employeeId || '');
      const empCodeStr = String(p.employeeCode || p.empObj?.code || '');
      const pDate = String(p.reqDate || p.date || '').slice(0, 10);
      if (!pDate) return false;
      const isSameEmp = (itemEmpId, itemEmpCode) =>
        (itemEmpId && (String(itemEmpId) === empIdStr || (empCodeStr && String(itemEmpId) === empCodeStr))) ||
        (itemEmpCode && (String(itemEmpCode) === empIdStr || (empCodeStr && String(itemEmpCode) === empCodeStr)));

      const hasStaleShift = (state.shifts || []).some(
        (s) => s && isSameEmp(s.employeeId, s.employeeCode) && String(s.date || '').slice(0, 10) === pDate &&
          (s.hasApprovedPermission === true || (parseFloat(s.permissionHours) || 0) > 0 || String(s.notes || '').includes('⏰ تم اعتماد'))
      );
      const hasStaleInc = (state.lateIncidents || []).some(
        (inc) => inc && isSameEmp(inc.employeeId, inc.employeeCode) && String(inc.date || '').slice(0, 10) === pDate &&
          (inc.status === 'approved_permission_exempt' || inc.waiverSource === 'system_permission')
      );
      return hasStaleShift || hasStaleInc;
    });
  }, [allPermissions, state.shifts, state.lateIncidents]);

  const handleHealStaleCancelledPermissions = async () => {
    if (!canCancelPermission || staleCancelledPermissions.length === 0 || isHealingStale) return;
    setIsHealingStale(true);
    try {
      const actorName = currentEmployee?.name || (authRole === 'owner' ? 'المالك والمدير العام' : 'الإدارة العليا');
      let workingState = { ...state };
      for (const stalePerm of staleCancelledPermissions) {
        const mode = stalePerm.cancellationMode === 'hours_only' ? 'hours_only' : 'full_recalc';
        workingState = revokePermissionEffectsAndRecalculate({
          perm: stalePerm,
          state: workingState,
          actorName,
          reason: stalePerm.cancellationReason || 'تنظيف ومزامنة إذن ملغى وإعادة احتساب البصمة ولائحة التأخير',
          cancellationMode: mode
        });
      }
      if (setState) setState(workingState);
      if (saveState) {
        await saveState(
          workingState,
          { entityType: 'shift', immediate: true, keepalive: true },
          {
            requests: workingState.requests,
            permissionRequests: workingState.permissionRequests,
            permissions: workingState.permissions,
            shifts: workingState.shifts,
            lateIncidents: workingState.lateIncidents
          },
          { immediate: true, keepalive: true }
        );
      }
      showToast?.(`🔧 تم تصحيح ومزامنة ${staleCancelledPermissions.length} إذن ملغى وإعادة احتساب البصمات ولائحة التأخير بنجاح`);
    } catch (err) {
      console.error('Heal stale cancelled permissions error:', err);
      showToast?.('❌ تعذر إتمام المزامنة التلقائية');
    } finally {
      setIsHealingStale(false);
    }
  };

  // ── فتح نافذة إلغاء الإذن بخيارات الإلغاء الذكية ──
  const handleCancelPermission = (permId) => {
    if (!canCancelPermission) return;
    const targetPerm = allPermissions.find((p) => String(p.id) === String(permId));
    if (!targetPerm || targetPerm.status === 'cancelled' || targetPerm.isCancelled) return;
    setCancelMode('full_recalc');
    setCancelReason('');
    setCancelModalPerm(targetPerm);
  };

  const executeCancelPermission = async () => {
    if (!canCancelPermission || !cancelModalPerm || cancelSubmitting) return;
    const targetPerm = cancelModalPerm;
    const selectedMode = cancelMode;
    const effectiveWaiveLateness = selectedMode === 'hours_only' && targetPerm.permType !== 'early';
    const actorName = currentEmployee?.name || (authRole === 'owner' ? 'المالك والمدير العام' : 'الإدارة العليا');
    const resolvedReason = cancelReason.trim() || (
      effectiveWaiveLateness
        ? 'تم إلغاء ساعات الإذن فقط دون التأثير على لائحة التأخيرات'
        : 'تم إلغاء الإذن من الإدارة وإعادة مقارنة بصمة الدخول بالجدول الشهري واحتساب لائحة التأخير والرواتب'
    );

    const performCancel = async () => {
      setCancelSubmitting(true);
      try {
        const updatedState = revokePermissionEffectsAndRecalculate({
          perm: targetPerm,
          state,
          actorName,
          reason: resolvedReason,
          cancellationMode: selectedMode
        });

        if (setState) setState(updatedState);

        const updatedPermRecord =
          (updatedState.requests || []).find((r) => r && String(r.id) === String(targetPerm.id)) ||
          (updatedState.permissionRequests || []).find((r) => r && String(r.id) === String(targetPerm.id)) ||
          {
            ...targetPerm,
            status: 'cancelled',
            isCancelled: true,
            adminApproved: false,
            branchApproved: false,
            cancellationMode: selectedMode,
            waiveLatePenaltyOnCancel: effectiveWaiveLateness,
            cancellationReason: resolvedReason
          };

        await apiSubmitRequestDecision({
          requestId: targetPerm.id,
          decision: 'cancel',
          newStatus: 'cancelled',
          role: authRole,
          actorRole: authRole,
          actorName,
          reason: resolvedReason,
          comment: resolvedReason,
          cancellationMode: selectedMode,
          request: updatedPermRecord
        }, { keepalive: true }).catch((err) => console.warn('apiSubmitRequestDecision cancel error:', err));

        if (saveState) {
          await saveState(
            updatedState,
            { entityType: 'request', entityId: targetPerm.id, employeeId: targetPerm.employeeId, immediate: true, keepalive: true },
            {
              requests: updatedState.requests,
              permissionRequests: updatedState.permissionRequests,
              permissions: updatedState.permissions,
              shifts: updatedState.shifts,
              lateIncidents: updatedState.lateIncidents
            },
            { immediate: true, keepalive: true }
          );
        }

        showToast?.(
          effectiveWaiveLateness
            ? '🚫 تم إلغاء ساعات الإذن فقط مع الإبقاء على الإعفاء من لائحة التأخيرات'
            : '🚫 تم إلغاء الإذن وإعادة مقارنة البصمة بالجدول واحتساب لائحة التأخير والرواتب بنجاح'
        );

        if (previewReq?.id === targetPerm.id) {
          setPreviewReq({ ...previewReq, ...updatedPermRecord });
        }
        setCancelModalPerm(null);
      } finally {
        setCancelSubmitting(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApprovePermissions || locks.lockRejectRequests) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockRejectRequests',
        actionTitle: `إلغاء إذن موظف (${targetPerm.employeeName || targetPerm.employeeId})`,
        actionDetails: `تاريخ الإذن: ${targetPerm.reqDate || '—'} · الخيار: ${effectiveWaiveLateness ? 'ساعات فقط' : 'تأثير كامل على اللائحة والرواتب'}`,
        onExecute: performCancel
      });
      return;
    }

    await performCancel();
  };

  // ── فتح نافذة إعادة تفعيل الإذن الملغى ──
  const handleReactivatePermission = (permId) => {
    if (!canCancelPermission) return;
    const targetPerm = allPermissions.find((p) => String(p.id) === String(permId));
    if (!targetPerm || (targetPerm.status !== 'cancelled' && !targetPerm.isCancelled)) return;
    setReactivateMode(targetPerm.compensationType === 'unpaid' || targetPerm.isUnpaid ? 'unpaid' : 'paid');
    setReactivateReason('');
    setReactivateModalPerm(targetPerm);
  };

  const executeReactivatePermission = async () => {
    if (!canCancelPermission || !reactivateModalPerm || reactivateSubmitting) return;
    const targetPerm = reactivateModalPerm;
    const selectedMode = reactivateMode;
    const actorName = currentEmployee?.name || (authRole === 'owner' ? 'المالك والمدير العام' : 'الإدارة العليا');
    const resolvedReason = reactivateReason.trim() || (
      selectedMode === 'paid'
        ? 'إعادة تفعيل الإذن كإذن مدفوع الأجر وإسقاط أي جزاء لائحة تأخير'
        : 'إعادة تفعيل الإذن كإذن غير مدفوع الأجر وإسقاط أي جزاء لائحة تأخير'
    );

    const performReactivate = async () => {
      setReactivateSubmitting(true);
      try {
        const updatedState = reactivatePermissionEffectsAndRecalculate({
          perm: targetPerm,
          state,
          actorName,
          reactivationMode: selectedMode,
          reason: resolvedReason,
          forceExceptionalOnQuota: true
        });

        if (setState) setState(updatedState);

        const updatedPermRecord =
          (updatedState.requests || []).find((r) => r && String(r.id) === String(targetPerm.id)) ||
          (updatedState.permissionRequests || []).find((r) => r && String(r.id) === String(targetPerm.id)) ||
          {
            ...targetPerm,
            status: 'approved',
            isCancelled: false,
            adminApproved: true,
            branchApproved: true,
            compensationType: selectedMode,
            reactivationMode: selectedMode,
            isPaid: selectedMode === 'paid',
            isUnpaid: selectedMode === 'unpaid',
            isReactivated: true
          };

        await apiSubmitRequestDecision({
          requestId: targetPerm.id,
          decision: 'reactivate',
          newStatus: 'approved',
          role: authRole,
          actorRole: authRole,
          actorName,
          reason: resolvedReason,
          comment: resolvedReason,
          reactivationMode: selectedMode,
          compensationType: selectedMode,
          request: updatedPermRecord
        }, { keepalive: true }).catch((err) => console.warn('apiSubmitRequestDecision reactivate error:', err));

        if (saveState) {
          await saveState(
            updatedState,
            { entityType: 'request', entityId: targetPerm.id, employeeId: targetPerm.employeeId, immediate: true, keepalive: true },
            {
              requests: updatedState.requests,
              permissionRequests: updatedState.permissionRequests,
              permissions: updatedState.permissions,
              adjustments: updatedState.adjustments,
              shifts: updatedState.shifts,
              lateIncidents: updatedState.lateIncidents
            },
            { immediate: true, keepalive: true }
          );
        }

        showToast?.(
          selectedMode === 'paid'
            ? '🔄 تم إعادة تفعيل الإذن (مدفوع الأجر) واحتساب ساعاته وإسقاط جزاء التأخير بنجاح'
            : '🔄 تم إعادة تفعيل الإذن (غير مدفوع الأجر) وإسقاط جزاء التأخير دون احتساب ساعاته بنجاح'
        );

        if (previewReq?.id === targetPerm.id) {
          setPreviewReq({ ...previewReq, ...updatedPermRecord });
        }
        setReactivateModalPerm(null);
      } finally {
        setReactivateSubmitting(false);
      }
    };

    const locks = state.orgSettings?.ownerModificationLocks || {};
    if (locks.lockApprovePermissions || locks.lockApproveRequests) {
      executeWithOwnerGuard?.({
        lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
        actionTitle: `إعادة تفعيل إذن (${targetPerm.employeeName || targetPerm.employeeId})`,
        actionDetails: `تاريخ الإذن: ${targetPerm.reqDate || '—'} · النوع: ${selectedMode === 'paid' ? 'مدفوع الأجر' : 'غير مدفوع الأجر'}`,
        onExecute: performReactivate
      });
      return;
    }

    await performReactivate();
  };

  // ── إصدار إذن استثنائي (حصراً لمدير الفرع أو الإدارة العليا) ──
  const handleCreateExceptionalPermission = async (e) => {
    e.preventDefault();
    if (!canIssueExceptional) {
      showToast?.('⛔ غير مصرح: إصدار الإذن الاستثنائي متاح لمدير الفرع والإدارة العليا فقط');
      return;
    }
    if (!excEmpId) {
      showToast?.('⚠️ يرجى اختيار الموظف أولاً');
      return;
    }
    if (!excDate) {
      showToast?.('⚠️ يرجى تحديد تاريخ الإذن');
      return;
    }

    setExcSubmitting(true);
    try {
      const emp = (state.employees || []).find((empObj) => String(empObj.id) === String(excEmpId));
      const durObj = computeDurationObj(excStartTime, excEndTime);
      const isAdmin = authRole === 'admin' || authRole === 'owner';

      const nowExcIso = new Date().toISOString();
      const creatorName = currentEmployee ? currentEmployee.name : (isAdmin ? 'الإدارة العليا' : (currentBranch?.managerName || (currentBranch?.name ? `مدير فرع ${currentBranch.name}` : 'مدير الفرع')));
      const newExcPerm = {
        id: 'perm_exc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
        employeeId: emp.id,
        employeeName: emp.name,
        employeeCode: emp.code,
        branchId: emp.branchId || currentBranch?.id,
        type: 'permission',
        permType: excPermType,
        compensationType: excCompensationType,
        isUnpaid: excCompensationType === 'unpaid',
        isPaid: excCompensationType === 'paid',
        date: excDate,
        startTime: excStartTime,
        endTime: excEndTime,
        hours: durObj.hours,
        durationMinutes: durObj.minutes,
        durationText: durObj.text,
        reason: `[إذن استثنائي]: ${excReason.trim() || (isAdmin ? 'تم المنح كإذن استثنائي من الإدارة العليا' : 'طلب إذن استثنائي مرفوع من مدير الفرع')}`,
        isExceptional: true,
        actorRole: authRole,
        issuedByRole: authRole,
        targetApproval: 'admin_only',
        status: isAdmin ? 'approved' : 'pending_admin',
        adminApproved: isAdmin ? true : false,
        branchApproved: true,
        submittedByBranchManager: !isAdmin,
        ...(isAdmin
          ? {
            approvedAt: nowExcIso,
            approvedBy: creatorName,
            branchAutoApprovedByAdmin: true
          }
          : {
            branchSubmittedAt: nowExcIso,
            branchApprovedAt: nowExcIso,
            branchApproverName: creatorName,
            branchApproverRole: 'مدير فرع',
            branchApproverId: currentEmployee?.id || currentBranch?.managerId || null
          }),
        createdBy: creatorName,
        createdAt: nowExcIso
      };

      const updatedRequests = [newExcPerm, ...(state.requests || [])];
      const updatedPermRequests = [newExcPerm, ...(state.permissionRequests || [])];

      const performCreateExceptional = async () => {
        if (isAdmin) {
          // مزامنة فورية مع البصمات (shifts) فقط عند إصدار الإذن مباشرة من الإدارة العليا
          const updatedShifts = applyApprovedPermissionsToShifts({
            ...state,
            requests: updatedRequests
          });

          // إلغاء الجزاءات اللائحية لليوم المعني
          let updatedLateIncidents = [...(state.lateIncidents || [])];
          try {
            const { incidents } = recalculateEmployeeCycleLateness({
              employeeId: emp.id,
              cycleFilterFn: null,
              state: { ...state, requests: updatedRequests, shifts: updatedShifts },
              payrollCycleId: excDate.slice(0, 7)
            });
            const incidentIds = new Set(incidents.map((i) => i.id));
            updatedLateIncidents = [
              ...updatedLateIncidents.filter((i) => !incidentIds.has(i.id) && String(i.employeeId) !== String(emp.id)),
              ...incidents
            ];
          } catch (err) {
            console.error('Error in recalculation:', err);
          }

          const updatedState = {
            ...state,
            requests: updatedRequests,
            permissionRequests: updatedPermRequests,
            shifts: updatedShifts,
            lateIncidents: updatedLateIncidents
          };

          if (setState) setState(updatedState);
          if (saveState) {
            await saveState(
              updatedState,
              { entityType: 'request', entityId: newExcPerm.id, employeeId: emp.id, immediate: true, keepalive: true },
              {
                requests: updatedRequests,
                permissionRequests: updatedPermRequests,
                shifts: updatedShifts,
                lateIncidents: updatedLateIncidents
              },
              { immediate: true, keepalive: true }
            );
          }

          showToast?.(`✅ تم إصدار واعتماد الإذن الاستثنائي للموظف (${emp.name}) وتعديل بصمته فورياً`);
        } else {
          // عند طلبه من مدير الفرع، يتم حفظه كطلب معلق بانتظار موافقة واعتماد الإدارة العليا
          const submitRes = await apiSubmitRequestAtomic(newExcPerm).catch((err) => ({ success: false, error: err?.message }));
          if (submitRes && submitRes.success === false) {
            showToast?.(`⛔ تعذر رفع الإذن الاستثنائي للخادم: ${submitRes.error || 'تحقق من صلاحية الحساب'}`);
            return;
          }
          const updatedState = {
            ...state,
            requests: updatedRequests,
            permissionRequests: updatedPermRequests
          };

          if (setState) setState(updatedState);
          if (saveState) {
            await saveState(
              updatedState,
              { entityType: 'request', entityId: newExcPerm.id, employeeId: emp.id, immediate: true, keepalive: true },
              { requests: updatedRequests, permissionRequests: updatedPermRequests },
              { immediate: true, keepalive: true }
            );
          }

          showToast?.(`⏳ تم إرسال طلب الإذن الاستثنائي للموظف (${emp.name}) إلى الإدارة العليا للاعتماد`);

          try {
            notifyAdminOnNewRequest?.({
              state: updatedState,
              newRequest: newExcPerm,
              empName: emp?.name,
              branchName: currentBranch?.name
            })?.catch?.(() => {});
          } catch {}
        }

        setShowExceptionalModal(false);
        setExcEmpId('');
        setExcReason('');
      };

      const locks = state.orgSettings?.ownerModificationLocks || {};
      if (isAdmin && (locks.lockApprovePermissions || locks.lockApproveRequests)) {
        executeWithOwnerGuard?.({
          lockKey: locks.lockApprovePermissions ? 'lockApprovePermissions' : 'lockApproveRequests',
          actionTitle: `إصدار واعتماد إذن استثنائي (${emp.name})`,
          actionDetails: `تاريخ: ${excDate} · المدة: ${durObj.text}`,
          onExecute: performCreateExceptional
        });
        return;
      }

      await performCreateExceptional();
    } catch (err) {
      console.error(err);
      showToast?.('❌ حدث خطأ أثناء إنشاء الإذن الاستثنائي');
    } finally {
      setExcSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', paddingBottom: '30px' }}>
      
      {/* ── Top Header ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', background: 'var(--surface)', padding: '18px 22px', borderRadius: '16px', border: '1px solid var(--border)', boxShadow: '0 2px 10px rgba(0,0,0,0.02)' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '28px' }}>⏰</span>
            <h2 style={{ margin: 0, fontFamily: 'Cairo', fontWeight: 800, color: 'var(--primary-dark)', fontSize: '22px' }}>
              نظام إدارة وضوابط أذونات الموظفين
            </h2>
          </div>
          <p style={{ margin: '6px 0 0 0', color: 'var(--muted)', fontSize: '13.5px' }}>
            تحديد الحد الأقصى لساعات ومرات الأذونات، إصدار الأذونات الاستثنائية، والمزامنة التلقائية مع البصمات ولائحة الجزاءات
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          {canCancelPermission && staleCancelledPermissions.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={isHealingStale}
              onClick={handleHealStaleCancelledPermissions}
              title="تصحيح الأذونات الملغاة سابقاً وإعادة احتساب بصماتها ولائحة التأخير"
              style={{
                background: '#fef3c7',
                color: '#92400e',
                border: '1px solid #f59e0b',
                padding: '10px 14px',
                borderRadius: '10px',
                fontWeight: 800,
                fontSize: '12.5px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer'
              }}
            >
              <span>🔧</span>
              {isHealingStale ? 'جاري المزامنة...' : `مزامنة ${staleCancelledPermissions.length} إذن ملغى معلّق`}
            </button>
          )}
          {canIssueExceptional && (
            <button
              type="button"
              className="btn btn-start"
              onClick={() => setShowExceptionalModal(true)}
              style={{
                background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                color: '#fff',
                border: 'none',
                padding: '10px 18px',
                borderRadius: '10px',
                fontWeight: 800,
                fontSize: '13.5px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                boxShadow: '0 4px 12px rgba(13, 148, 136, 0.25)',
                cursor: 'pointer'
              }}
            >
              <span>✨</span> إصدار إذن استثنائي لموظف
            </button>
          )}
        </div>
      </div>

      {/* ── KPI Summary Cards ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
        {/* Card 1 */}
        <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid var(--border)', borderRight: '4px solid var(--primary)' }}>
          <div style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 700, marginBottom: '6px' }}>📋 إجمالي أذونات الشهر</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: 'var(--primary-dark)', fontFamily: 'Cairo' }}>{stats.total} <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--muted)' }}>إذن</span></div>
        </div>

        {/* Card 2 */}
        <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid rgba(16, 185, 129, 0.3)', borderRight: '4px solid #10b981' }}>
          <div style={{ fontSize: '12px', color: '#059669', fontWeight: 700, marginBottom: '6px' }}>✅ الأذونات المعتمدة</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#10b981', fontFamily: 'Cairo' }}>{stats.approvedCount} <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--muted)' }}>إذن</span></div>
        </div>

        {/* Card 3 */}
        <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid rgba(245, 158, 11, 0.3)', borderRight: '4px solid #f59e0b' }}>
          <div style={{ fontSize: '12px', color: '#d97706', fontWeight: 700, marginBottom: '6px' }}>⏳ بانتظار الاعتماد</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#f59e0b', fontFamily: 'Cairo' }}>{stats.pendingCount} <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--muted)' }}>طلب</span></div>
        </div>

        {/* Card 4 */}
        <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid rgba(13, 148, 136, 0.3)', borderRight: '4px solid #0d9488' }}>
          <div style={{ fontSize: '12px', color: '#0f766e', fontWeight: 700, marginBottom: '6px' }}>⏱️ إجمالي الساعات المصرح بها</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#0d9488', fontFamily: 'Cairo' }}>{stats.totalHours} <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--muted)' }}>ساعة</span></div>
        </div>

        {/* Card 5 */}
        <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid rgba(147, 51, 234, 0.3)', borderRight: '4px solid #9333ea' }}>
          <div style={{ fontSize: '12px', color: '#7e22ce', fontWeight: 700, marginBottom: '6px' }}>🌟 أذونات استثنائية</div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#9333ea', fontFamily: 'Cairo' }}>{stats.exceptionalCount} <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--muted)' }}>إذن</span></div>
        </div>
      </div>

      {/* ── Policy Settings Box (Visible only for Admin / Super Admin, hidden from Branch Manager) ── */}
      {!isBranchManager && !hidePolicySettings && (
        <div style={{ background: 'linear-gradient(135deg, rgba(37, 99, 235, 0.04) 0%, rgba(13, 148, 136, 0.04) 100%)', borderRadius: '16px', border: '1px solid rgba(37, 99, 235, 0.15)', padding: '20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
            <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '16px', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>⚙️</span> ضوابط وسياسة الأذونات الشهرية العامة
            </h3>
            <span style={{ fontSize: '12px', color: 'var(--muted)', background: '#fff', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
              تطبق تلقائياً على كافة نماذج تقديم الأذونات
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px', alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: 'var(--text)', marginBottom: '6px' }}>
                ⏱️ أقصى مدة مسموحة للإذن الواحد:
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="number"
                  min="0.5"
                  max="8"
                  step="0.5"
                  value={maxHours}
                  onChange={(e) => setMaxHours(e.target.value)}
                  style={{ width: '100px', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 800, textAlign: 'center', fontSize: '15px' }}
                />
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>ساعة (كحد أقصى للطلب الواحد)</span>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: 'var(--text)', marginBottom: '6px' }}>
                🔢 أقصى عدد مرات مسموح بها شهرياً لكل موظف:
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="number"
                  min="1"
                  max="10"
                  step="1"
                  value={maxMonthlyCount}
                  onChange={(e) => setMaxMonthlyCount(e.target.value)}
                  style={{ width: '100px', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 800, textAlign: 'center', fontSize: '15px' }}
                />
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>مرات شهرياً (الرصيد المتاح)</span>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: 'var(--text)', marginBottom: '6px' }}>
                🗓️ فترة احتساب الأذونات الشهرية:
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)' }}>من يوم</span>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={cycleStartDay}
                  onChange={(e) => setCycleStartDay(e.target.value)}
                  style={{ width: '65px', padding: '9px 8px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 800, textAlign: 'center', fontSize: '14px' }}
                />
                <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)' }}>إلى يوم</span>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={cycleEndDay}
                  onChange={(e) => setCycleEndDay(e.target.value)}
                  style={{ width: '65px', padding: '9px 8px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 800, textAlign: 'center', fontSize: '14px' }}
                />
              </div>
            </div>

            <div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSavePolicy}
                disabled={isSavingPolicy}
                style={{ padding: '10px 22px', borderRadius: '8px', fontWeight: 800, fontSize: '13.5px', height: '42px' }}
              >
                {isSavingPolicy ? 'جاري الحفظ...' : '💾 حفظ وتعميم السياسة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Filters & Search Toolbar ── */}
      <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '14px', border: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 700, fontSize: '13px' }}
            />
            <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#0f766e', background: 'rgba(13, 148, 136, 0.08)', border: '1px solid rgba(13, 148, 136, 0.25)', padding: '6px 10px', borderRadius: '8px' }}>
              🗓️ الدورة: {activeCycleRange.startDate} ➔ {activeCycleRange.endDate}
            </span>
          </div>

          {!isBranchManager && (
            <select
              value={filterBranch}
              onChange={(e) => setFilterBranch(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 600 }}
            >
              <option value="">🏢 جميع الفروع</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          )}

          <select
            value={filterEmployeeId}
            onChange={(e) => setFilterEmployeeId(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 600 }}
          >
            <option value="">👤 جميع الموظفين</option>
            {employees.filter(isEmployeeActive).map((e) => (
              <option key={e.id} value={e.id}>{getEmpDisplayName(e)} ({e.code})</option>
            ))}
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 600 }}
          >
            <option value="all">🔍 جميع الحالات</option>
            <option value="pending">⏳ قيد الانتظار</option>
            <option value="approved">✅ معتمد</option>
            <option value="rejected">❌ مرفوض</option>
            <option value="cancelled">🚫 ملغى</option>
            <option value="exceptional">🌟 أذونات استثنائية</option>
          </select>

          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 600 }}
          >
            <option value="all">⏰ كل الأنواع</option>
            <option value="late">🚪 إذن تأخير</option>
            <option value="early">🏃 إذن انصراف مبكر</option>
          </select>
        </div>

        <div>
          <input
            type="text"
            placeholder="🔍 بحث بالاسم أو السبب..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ padding: '8px 14px', borderRadius: '8px', border: '1px solid var(--border)', width: '220px', fontSize: '13px' }}
          />
        </div>
      </div>

      {/* ── Table of Permissions ── */}
      <div style={{ background: 'var(--surface)', borderRadius: '16px', border: '1px solid var(--border)', overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,0.02)' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'right' }}>
            <thead>
              <tr style={{ background: 'var(--background)', borderBottom: '2px solid var(--border)', color: 'var(--text)' }}>
                <th style={{ padding: '12px 14px' }}>#</th>
                <th style={{ padding: '12px 14px' }}>الموظف</th>
                <th style={{ padding: '12px 14px' }}>الفرع</th>
                <th style={{ padding: '12px 14px' }}>التاريخ واليوم</th>
                <th style={{ padding: '12px 14px' }}>نوع الإذن</th>
                <th style={{ padding: '12px 14px' }}>فترة الإذن</th>
                <th style={{ padding: '12px 14px' }}>المدة المحسوبة</th>
                <th style={{ padding: '12px 14px' }}>رصيد الشهر</th>
                <th style={{ padding: '12px 14px' }}>الحالة والاعتماد</th>
                <th style={{ padding: '12px 14px', textAlign: 'center' }}>الإجراءات</th>
              </tr>
            </thead>
            <tbody>
              {filteredPermissions.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ padding: '40px', textAlign: 'center', color: 'var(--muted)' }}>
                    <div style={{ fontSize: '32px', marginBottom: '8px' }}>⏰</div>
                    لا توجد أذونات مسجلة مطابقة لمعايير البحث الحالية في دورة {selectedMonth} ({activeCycleRange.startDate} ➔ {activeCycleRange.endDate}).
                  </td>
                </tr>
              ) : (
                filteredPermissions.map((perm, idx) => {
                  const usedCount = employeeUsageMap.get(String(perm.empObj?.id || perm.employeeId || perm.employeeCode || '')) || 0;
                  const isCancelled = perm.status === 'cancelled' || perm.isCancelled === true;
                  const isRejected = !isCancelled && (perm.status === 'rejected' || perm.isRejected);
                  const isApproved = !isCancelled && !isRejected && (perm.status === 'approved' || perm.adminApproved);
                  const isPending = !isCancelled && !isRejected && !isApproved && (!perm.status || perm.status === 'pending' || perm.status === 'pending_admin');
                  const isBranchStagePending = isBranchManager && isPending && !perm.branchApproved && !perm.submittedByBranchManager && perm.targetApproval !== 'admin_only' && !perm.isExceptional;
                  const isAwaitingHigherMgmt = isPending && (perm.status === 'pending_admin' || perm.branchApproved || perm.submittedByBranchManager || perm.targetApproval === 'admin_only' || perm.isExceptional);

                  return (
                    <tr
                      key={perm.id || idx}
                      style={{
                        borderBottom: '1px solid var(--border)',
                        background: isCancelled ? 'rgba(239, 68, 68, 0.04)' : (perm.isExceptional ? 'rgba(147, 51, 234, 0.03)' : 'transparent'),
                        opacity: isCancelled ? 0.78 : 1,
                        transition: 'background 0.15s'
                      }}
                    >
                      <td style={{ padding: '12px 14px', fontWeight: 700, color: 'var(--muted)' }}>{idx + 1}</td>
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ fontWeight: 800, color: 'var(--text)' }}>
                          {perm.empObj ? getEmpDisplayName(perm.empObj) : (perm.employeeName || '—')}
                        </div>
                        {perm.empObj?.nickname && perm.empObj.nickname.trim() !== perm.empObj.name?.trim() && (
                          <div style={{ fontSize: '11px', color: 'var(--muted)' }}>
                            الاسم الرسمي: {perm.empObj.name}
                          </div>
                        )}
                        <div style={{ fontSize: '11px', color: 'var(--muted)' }}>كود: {perm.employeeCode || perm.empObj?.code || '—'}</div>
                      </td>
                      <td style={{ padding: '12px 14px', fontWeight: 600, color: 'var(--primary-dark)' }}>
                        {perm.branchName}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ fontWeight: 700 }}>📅 {perm.reqDate}</div>
                        <div style={{ fontSize: '11px', color: 'var(--muted)' }}>{perm.reqDate && arabicWeekday(perm.reqDate)}</div>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        {perm.isExceptional ? (
                          <span style={{ background: 'rgba(147, 51, 234, 0.15)', color: '#7e22ce', border: '1px solid rgba(147, 51, 234, 0.3)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 800 }}>
                            🌟 إذن استثنائي
                          </span>
                        ) : perm.permType === 'early' ? (
                          <span style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700 }}>
                            🏃 انصراف مبكر
                          </span>
                        ) : (
                          <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700 }}>
                            🚪 تأخير عن الوردية
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', fontWeight: 700, color: '#1e293b' }}>
                        من {perm.startTime || perm.fromTime || '—'} إلى {perm.endTime || perm.toTime || '—'}
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ background: 'var(--background)', border: '1px solid var(--border)', padding: '3px 8px', borderRadius: '6px', fontWeight: 800, color: 'var(--primary-dark)' }}>
                          ⏱️ {perm.computedDurationText}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ fontSize: '11.5px', fontWeight: 700, color: usedCount >= maxMonthlyCount ? '#dc2626' : '#059669' }}>
                          {usedCount} من {maxMonthlyCount} إذن
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        {isApproved && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                            <span style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#047857', border: '1px solid rgba(16, 185, 129, 0.3)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700 }}>
                              {perm.isReactivated ? '🔄 مُعاد تفعيله ومعدل بالبصمة' : '✅ معتمد ومعدل بالبصمة'}
                            </span>
                            {(perm.compensationType === 'unpaid' || perm.isUnpaid) ? (
                              <span style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
                                🚫 غير مدفوع الأجر (إعفاء تأخير فقط)
                              </span>
                            ) : (
                              <span style={{ background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
                                💵 مدفوع الأجر (ساعات + إعفاء تأخير)
                              </span>
                            )}
                            {perm.reactivatedAsExceptionalOverride && (
                              <span style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 800 }}>
                                🌟 استثناء إداري (تجاوز الرصيد)
                              </span>
                            )}
                          </div>
                        )}
                        {isPending && (
                          <span style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#b45309', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700 }}>
                            ⏳ بانتظار الاعتماد
                          </span>
                        )}
                        {isRejected && (
                          <span style={{ background: 'rgba(220, 38, 38, 0.15)', color: '#b91c1c', border: '1px solid rgba(220, 38, 38, 0.3)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700 }}>
                            ❌ مرفوض
                          </span>
                        )}
                        {isCancelled && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                            <span style={{ background: 'rgba(100, 116, 139, 0.16)', color: '#475569', border: '1px solid rgba(100, 116, 139, 0.35)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 800 }}>
                              {perm.cancellationMode === 'hours_only' && perm.permType !== 'early'
                                ? '🚫 ملغى (خصم ساعات فقط)'
                                : '🚫 ملغى (أُعيد احتسابه بالكامل)'}
                            </span>
                            <span style={{
                              background: (perm.cancellationMode === 'hours_only' && perm.permType !== 'early') ? '#eef2ff' : '#fef2f2',
                              color: (perm.cancellationMode === 'hours_only' && perm.permType !== 'early') ? '#4338ca' : '#b91c1c',
                              border: `1px solid ${(perm.cancellationMode === 'hours_only' && perm.permType !== 'early') ? '#c7d2fe' : '#fecaca'}`,
                              padding: '1px 6px',
                              borderRadius: '4px',
                              fontSize: '10px',
                              fontWeight: 700
                            }}>
                              {(perm.cancellationMode === 'hours_only' && perm.permType !== 'early')
                                ? '🛡️ معفى من لائحة التأخير'
                                : '⚖️ خاضع للائحة التأخير والرواتب'}
                            </span>
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => openPermPreview(perm)}
                            title="معاينة تفاصيل الإذن في نافذة منبثقة"
                            style={{ padding: '4px 8px', fontSize: '12px', background: 'var(--background)', border: '1px solid var(--border)' }}
                          >
                            👁️ معاينة
                          </button>
                          {isPending && !isBranchManager && (
                            <>
                              <button
                                type="button"
                                className="btn btn-start"
                                onClick={() => handleApprovePermission(perm.id, 'paid')}
                                title="اعتماد كإذن مدفوع (يُحتسب ضمن ساعات العمل)"
                                style={{ padding: '4px 8px', fontSize: '11px', background: '#10b981', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold' }}
                              >
                                ✅ مدفوع
                              </button>
                              <button
                                type="button"
                                className="btn btn-start"
                                onClick={() => handleApprovePermission(perm.id, 'unpaid')}
                                title="اعتماد كإذن غير مدفوع (إعفاء من الجزاء فقط دون زيادة ساعات العمل)"
                                style={{ padding: '4px 8px', fontSize: '11px', background: '#f59e0b', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold' }}
                              >
                                ⚠️ إعفاء فقط
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => handleRejectPermission(perm.id)}
                                title="رفض الإذن"
                                style={{ padding: '4px 8px', fontSize: '12px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '6px' }}
                              >
                                ❌
                              </button>
                            </>
                          )}
                          {isBranchStagePending && (
                            <>
                              <button
                                type="button"
                                className="btn btn-start"
                                onClick={() => handleApprovePermission(perm.id, perm.compensationType || 'paid')}
                                title="موافقة الفرع ورفع الإذن إلى الإدارة العليا للاعتماد النهائي"
                                style={{ padding: '4px 8px', fontSize: '11px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold' }}
                              >
                                📤 موافقة الفرع ورفع للإدارة
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => handleRejectPermission(perm.id)}
                                title="عدم موافقة الفرع ورفع القرار للإدارة"
                                style={{ padding: '4px 8px', fontSize: '11px', background: '#f97316', color: '#fff', border: 'none', borderRadius: '6px' }}
                              >
                                👎 رفض بالفرع
                              </button>
                            </>
                          )}
                          {isBranchManager && isAwaitingHigherMgmt && (
                            <span style={{ padding: '4px 8px', fontSize: '11px', background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', borderRadius: '6px', fontWeight: 700 }}>
                              🟡 بانتظار الإدارة العليا
                            </span>
                          )}
                          {canCancelPermission && !isCancelled && !isRejected && (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              onClick={() => handleCancelPermission(perm.id)}
                              title="فتح خيارات إلغاء الإذن (ساعات فقط أو تطبيق لائحة التأخير والرواتب)"
                              style={{ padding: '4px 8px', fontSize: '11px', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: '6px', fontWeight: 800 }}
                            >
                              🚫 إلغاء الإذن
                            </button>
                          )}
                          {canCancelPermission && isCancelled && (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              onClick={() => handleReactivatePermission(perm.id)}
                              title="إعادة تفعيل الإذن الملغى (مدفوع أو غير مدفوع الأجر مع إسقاط جزاء التأخير)"
                              style={{ padding: '4px 8px', fontSize: '11px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', borderRadius: '6px', fontWeight: 800 }}
                            >
                              🔄 إعادة تفعيل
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
      </div>

      {/* ── Modal: معاينة تفاصيل الإذن في نافذة منبثقة ── */}
      {previewReq && (
        <div className="modal-overlay" onClick={() => setPreviewReq(null)} style={{ zIndex: 1100 }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '880px', width: '95%', maxHeight: '92vh', overflowY: 'auto', padding: '24px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '2px solid var(--border)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>⏰</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', color: 'var(--primary-dark)', fontWeight: 800 }}>
                    تفاصيل ومعاينة إذن الموظف
                  </h3>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    معرف الإذن: #{previewReq.id}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPreviewReq(null)}
                style={{ padding: '6px 12px', fontWeight: 800 }}
              >
                ✕ إغلاق
              </button>
            </div>

            {/* Employee Info */}
            <div style={{ background: 'var(--background)', padding: '14px 16px', borderRadius: '12px', border: '1px solid var(--border)', marginBottom: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
                <div>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>اسم الموظف:</span>
                  <div style={{ fontWeight: 800, color: 'var(--text)', fontSize: '14px' }}>
                    👤 {previewReq.employeeName || previewReq.empObj?.name || '—'}
                  </div>
                </div>
                <div>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>الكود الوظيفي:</span>
                  <div style={{ fontWeight: 800, color: 'var(--text)' }}>
                    {previewReq.employeeCode || previewReq.empObj?.code || '—'}
                  </div>
                </div>
                <div>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>الفرع:</span>
                  <div style={{ fontWeight: 800, color: 'var(--primary-dark)' }}>
                    🏢 {previewReq.branchName}
                  </div>
                </div>
              </div>
            </div>

            {/* Time & Duration Box */}
            <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '12px', border: '1px solid #fde68a', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h4 style={{ margin: 0, color: '#92400e', fontSize: '14.5px', fontWeight: 800 }}>
                  ⏱️ توقيت وفترة الإذن المصرح بها:
                </h4>
                {previewReq.isExceptional && (
                  <span style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                    🌟 إذن استثنائي
                  </span>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
                <div>
                  <span style={{ fontSize: '12px', color: '#92400e' }}>تاريخ اليوم:</span>
                  <div style={{ fontWeight: 800, color: '#78350f' }}>
                    📅 {previewReq.reqDate} ({previewReq.reqDate && arabicWeekday(previewReq.reqDate)})
                  </div>
                </div>
                <div>
                  <span style={{ fontSize: '12px', color: '#92400e' }}>ساعات الإذن:</span>
                  <div style={{ fontWeight: 800, color: '#78350f' }}>
                    من <strong>{previewReq.startTime || '08:00'}</strong> إلى <strong>{previewReq.endTime || '10:00'}</strong>
                  </div>
                </div>
                <div style={{ background: '#fef3c7', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
                  <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 800 }}>إجمالي مدة الإذن:</span>
                  <div style={{ fontWeight: 900, color: '#b45309', fontSize: '16px' }}>
                    ⏱️ {previewReq.computedDurationText}
                  </div>
                </div>
              </div>
            </div>

            {/* Reason */}
            <div style={{ marginBottom: '18px' }}>
              <span style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--muted)', display: 'block', marginBottom: '6px' }}>
                📝 شرح وسبب الإذن:
              </span>
              <div style={{ background: 'var(--background)', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--border)', fontSize: '13.5px', color: 'var(--text)' }}>
                {previewReq.reason || 'لا يوجد شرح إضافي مذكور.'}
              </div>
            </div>

            {/* Punch & Lateness Sync Info */}
            <div style={{ background: 'rgba(16, 185, 129, 0.06)', border: '1px solid rgba(16, 185, 129, 0.2)', padding: '12px 14px', borderRadius: '10px', marginBottom: '16px' }}>
              <div style={{ fontSize: '12.5px', color: '#065f46', fontWeight: 700 }}>
                💡 الأثر التلقائي على النظام:
              </div>
              <div style={{ fontSize: '12px', color: '#047857', marginTop: '4px' }}>
                عند اعتماد هذا الإذن، يتم تلقائياً تعديل بصمة يوم {previewReq.reqDate} باحتساب ساعات الإذن (في النمط المدفوع) وإسقاط أي خصم لائحي ناتج عن التأخير بنسبة 100%.
              </div>
            </div>

            {/* جدول الأذونات السابقة خلال الدورة + التحكم بنوع احتساب الساعات (للمالك والإدارة العليا فقط) */}
            <PermissionCycleHistoryAndControls
              req={previewReq}
              employee={previewReq.empObj || (state.employees || []).find((e) => String(e.id) === String(previewReq.employeeId))}
              state={state}
              canEditCompensation={!isBranchManager}
              selectedCompensation={previewPermComp}
              onSelectCompensation={setPreviewPermComp}
              onSaveCompensation={handleSavePermCompInPreview}
              isSaving={isSavingPermComp}
              isCycleFrozen={isPayrollMonthFrozen(getPayrollMonthForDate(String(previewReq.reqDate || previewReq.date || '').slice(0, 10), state?.orgSettings), state?.orgSettings) && authRole !== 'owner'}
            />

            {/* Genius #4: Permission Lifecycle Timeline */}
            {(() => {
              const timelineEvents = Array.isArray(previewReq.actionHistory) && previewReq.actionHistory.length > 0
                ? previewReq.actionHistory
                : [
                  ...(previewReq.createdAt ? [{ action: 'created', actor: previewReq.createdBy || previewReq.employeeName || 'الموظف', at: previewReq.createdAt, reason: previewReq.reason || 'إنشاء طلب الإذن' }] : []),
                  ...(previewReq.approvedAt ? [{ action: 'approved', mode: previewReq.compensationType || 'paid', actor: previewReq.approvedBy || 'الإدارة العليا', at: previewReq.approvedAt, reason: 'اعتماد الإذن وتطبيقه على البصمة' }] : []),
                  ...(previewReq.cancelledAt ? [{ action: 'cancelled', mode: previewReq.cancellationMode || 'full_recalc', actor: previewReq.cancelledBy || 'الإدارة العليا', at: previewReq.cancelledAt, reason: previewReq.cancellationReason }] : []),
                  ...(previewReq.reactivatedAt ? [{ action: 'reactivated', mode: previewReq.reactivationMode || previewReq.compensationType || 'paid', actor: previewReq.reactivatedBy || 'الإدارة العليا', at: previewReq.reactivatedAt, reason: previewReq.reactivationReason }] : [])
                ];

              if (timelineEvents.length === 0) return null;
              return (
                <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px 16px', marginBottom: '18px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--primary-dark)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>🕒</span> السجل الزمني لتحولات الإذن (Audit Lifecycle)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {timelineEvents.map((ev, eIdx) => {
                      const icon = ev.action === 'cancelled'
                        ? '🚫'
                        : (ev.action === 'reactivated'
                          ? '🔄'
                          : (ev.action === 'compensation_changed'
                            ? '💰'
                            : (ev.action === 'approved' ? '✅' : '📝')));
                      const title = ev.action === 'cancelled'
                        ? (ev.mode === 'hours_only' && ev.effectiveWaiveLateness !== false ? 'إلغاء ساعات فقط (إعفاء التأخير محفوظ)' : 'إلغاء كامل وإعادة احتساب اللائحة والرواتب')
                        : ev.action === 'reactivated'
                          ? `إعادة تفعيل (${ev.mode === 'unpaid' ? 'غير مدفوع الأجر - إعفاء فقط' : 'مدفوع الأجر - ساعات + إعفاء'})`
                          : ev.action === 'compensation_changed'
                            ? `تحويل الاحتساب المالي (${ev.toMode === 'unpaid' ? 'غير مدفوع الأجر' : 'مدفوع الأجر'})`
                            : ev.action === 'approved'
                              ? `اعتماد الإذن (${ev.mode === 'unpaid' ? 'غير مدفوع' : 'مدفوع'})`
                              : 'تقديم الإذن';
                      return (
                        <div key={eIdx} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', background: '#fff', border: '1px solid var(--border)', padding: '8px 10px', borderRadius: '8px' }}>
                          <span style={{ fontSize: '16px' }}>{icon}</span>
                          <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                              <strong style={{ fontSize: '12.5px', color: 'var(--text)' }}>{title}</strong>
                              <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
                                {ev.at ? new Date(ev.at).toLocaleString('ar-EG') : '—'}
                              </span>
                            </div>
                            <div style={{ fontSize: '11.5px', color: 'var(--muted)', marginTop: '2px' }}>
                              بواسطة: <strong>{ev.actor || 'الإدارة'}</strong>{ev.reason ? ` · ${ev.reason}` : ''}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPreviewReq(null)}
                style={{ padding: '8px 16px', fontWeight: 700 }}
              >
                إغلاق
              </button>
              {canCancelPermission && (previewReq.status === 'cancelled' || previewReq.isCancelled) && (
                <button
                  type="button"
                  className="btn btn-start"
                  onClick={() => handleReactivatePermission(previewReq.id)}
                  style={{ background: '#10b981', color: '#fff', border: 'none', fontWeight: 800, padding: '8px 18px', borderRadius: '8px' }}
                >
                  🔄 إعادة تفعيل الإذن
                </button>
              )}
              {canCancelPermission && previewReq.status !== 'cancelled' && !previewReq.isCancelled && previewReq.status !== 'rejected' && !previewReq.isRejected && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => handleCancelPermission(previewReq.id)}
                  style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontWeight: 800, padding: '8px 16px' }}
                >
                  🚫 إلغاء الإذن وإعادة الاحتساب
                </button>
              )}
              {(!previewReq.status || previewReq.status === 'pending' || previewReq.status === 'pending_admin') && !previewReq.isCancelled && !previewReq.isRejected && !previewReq.adminApproved && (
                isBranchManager ? (
                  !previewReq.branchApproved && !previewReq.submittedByBranchManager && previewReq.targetApproval !== 'admin_only' && !previewReq.isExceptional && (!previewReq.status || previewReq.status === 'pending') ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => handleRejectPermission(previewReq.id)}
                        style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontWeight: 800, padding: '8px 16px' }}
                      >
                        👎 رفض بالفرع
                      </button>
                      <button
                        type="button"
                        className="btn btn-start"
                        onClick={() => handleApprovePermission(previewReq.id, 'pending_admin')}
                        style={{ background: '#0284c7', color: '#fff', border: 'none', fontWeight: 800, padding: '8px 20px' }}
                        title="موافقة مبدئية من الفرع ورفع الطلب للإدارة العليا للاعتماد النهائي"
                      >
                        📤 موافقة الفرع ورفع للإدارة
                      </button>
                    </>
                  ) : (
                    <span className="badge" style={{ background: '#fef3c7', color: '#92400e', fontWeight: 800, padding: '8px 14px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                      🟡 بانتظار قرار الإدارة العليا (لا يملك الفرع صلاحية الاعتماد النهائي)
                    </span>
                  )
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => handleRejectPermission(previewReq.id)}
                      style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontWeight: 800, padding: '8px 16px' }}
                    >
                      ❌ رفض الإذن
                    </button>
                    <button
                      type="button"
                      className="btn btn-start"
                      onClick={() => handleApprovePermission(previewReq.id, 'unpaid')}
                      style={{ background: '#f59e0b', color: '#fff', border: 'none', fontWeight: 800, padding: '8px 16px' }}
                      title="إعفاء من وقوعات وجزاء التأخير فقط دون احتساب ساعات عمل إضافية"
                    >
                      ⚠️ اعتماد بدون أجر (إعفاء فقط)
                    </button>
                    <button
                      type="button"
                      className="btn btn-start"
                      onClick={() => handleApprovePermission(previewReq.id, 'paid')}
                      style={{ background: '#10b981', color: '#fff', border: 'none', fontWeight: 800, padding: '8px 20px' }}
                      title="احتساب ساعات الإذن ضمن ساعات العمل وصرف أجرها بالمرتب"
                    >
                      ✅ اعتماد مدفوع الأجر
                    </button>
                  </>
                )
              )}
            </div>

          </div>
        </div>
      )}

      {/* ── Modal: نموذج إنشاء إذن استثنائي لموظف (حصراً لمدير الفرع والإدارة العليا) ── */}
      {canIssueExceptional && showExceptionalModal && (
        <div className="modal-overlay" onClick={() => setShowExceptionalModal(false)} style={{ zIndex: 1100 }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '600px', width: '92%', maxHeight: '90vh', overflowY: 'auto', padding: '24px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '2px solid var(--border)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '24px' }}>✨</span>
                <h3 style={{ margin: 0, fontSize: '18px', color: 'var(--primary-dark)', fontWeight: 800 }}>
                  {(authRole === 'admin' || authRole === 'owner') ? 'إصدار إذن استثنائي معتمد لموظف' : 'طلب إذن استثنائي لموظف (يُرسل للإدارة العليا)'}
                </h3>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowExceptionalModal(false)}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateExceptionalPermission} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              
              {authRole !== 'admin' && authRole !== 'owner' && (
                <div style={{ padding: '10px 14px', borderRadius: '8px', background: 'rgba(234, 179, 8, 0.15)', border: '1px solid #eab308', fontSize: '13px', color: '#854d0e', fontWeight: 700 }}>
                  ⚠️ تنبيه: سيتم إرسال هذا الطلب مباشرة إلى <strong>الإدارة العليا</strong>، ولن يتم تفعيل الإذن وتعديل البصمات وإلغاء الخصم إلا بعد موافقة واعتماد الإدارة العليا.
                </div>
              )}

              {/* Employee Selection */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                  👤 اختر الموظف: <span style={{ color: 'red' }}>*</span>
                </label>
                <select
                  value={excEmpId}
                  onChange={(e) => setExcEmpId(e.target.value)}
                  required
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '14px', fontWeight: 600 }}
                >
                  <option value="">-- اضغط لاختيار الموظف --</option>
                  {employees.filter(isEmployeeActive).map((e) => (
                    <option key={e.id} value={e.id}>
                      {getEmpDisplayName(e)} (كود: {e.code}) - {branches.find(b => b.id === e.branchId)?.name || 'الفرع الرئيسي'}
                    </option>
                  ))}
                </select>
              </div>

              {/* سجل مواعيد آخر إذنين قام بهما الموظف (يظهر لمدير الفرع والإدارة العليا) */}
              {excEmpId && (
                <div style={{
                  background: 'linear-gradient(135deg, rgba(15, 118, 110, 0.05) 0%, rgba(37, 99, 235, 0.05) 100%)',
                  border: '1px solid rgba(15, 118, 110, 0.25)',
                  borderRadius: '12px',
                  padding: '12px 14px'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f766e' }}>
                      🕒 مواعيد آخر إذنين قام بهما الموظف
                    </span>
                    <span style={{
                      fontSize: '11.5px',
                      fontWeight: 800,
                      padding: '3px 8px',
                      borderRadius: '6px',
                      background: selectedEmpCycleUsedCount >= maxMonthlyCount ? 'rgba(220, 38, 38, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                      color: selectedEmpCycleUsedCount >= maxMonthlyCount ? '#b91c1c' : '#047857'
                    }}>
                      رصيد الدورة ({activeCycleRange.startDate} ➔ {activeCycleRange.endDate}): {selectedEmpCycleUsedCount} من {maxMonthlyCount}
                    </span>
                  </div>

                  {selectedEmpLastTwoPerms.length === 0 ? (
                    <div style={{ fontSize: '12.5px', color: 'var(--muted)', padding: '6px 0' }}>
                      لا توجد أذونات سابقة مسجلة لهذا الموظف.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {selectedEmpLastTwoPerms.map((hp, hIdx) => {
                        const hpCancelled = hp.status === 'cancelled' || hp.isCancelled;
                        const hpRejected = !hpCancelled && (hp.status === 'rejected' || hp.isRejected);
                        const hpApproved = !hpCancelled && !hpRejected && (hp.status === 'approved' || hp.adminApproved);
                        const hpStatusLabel = hpCancelled ? '🚫 ملغى' : (hpApproved ? '✅ معتمد' : (hpRejected ? '❌ مرفوض' : '⏳ قيد الانتظار'));
                        const hpStatusColor = hpCancelled ? '#475569' : (hpApproved ? '#047857' : (hpRejected ? '#b91c1c' : '#b45309'));

                        return (
                          <div
                            key={hp.id || hIdx}
                            style={{
                              background: '#fff',
                              border: '1px solid var(--border)',
                              borderRadius: '8px',
                              padding: '8px 10px',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: '6px'
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>
                                #{hIdx + 1} · 📅 {hp.reqDate || '—'} ({hp.reqDate ? arabicWeekday(hp.reqDate) : '—'})
                                {hp.isExceptional ? ' · 🌟 استثنائي' : (hp.permType === 'early' ? ' · 🏃 انصراف مبكر' : ' · 🚪 تأخير')}
                              </div>
                              <div style={{ fontSize: '12px', color: '#475569', fontWeight: 600 }}>
                                ⏰ من {hp.startTime || hp.fromTime || hp.exitTime || '—'} إلى {hp.endTime || hp.toTime || hp.returnTime || '—'} ({hp.computedDurationText})
                              </div>
                            </div>
                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: hpStatusColor }}>
                              {hpStatusLabel}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Date */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                  📅 تاريخ الإذن: <span style={{ color: 'red' }}>*</span>
                </label>
                <input
                  type="date"
                  value={excDate}
                  onChange={(e) => setExcDate(e.target.value)}
                  required
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '14px', fontWeight: 700 }}
                />
              </div>

              {/* Type */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                  ⏰ نوع الإذن:
                </label>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13.5px', fontWeight: 700, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="excType"
                      checked={excPermType === 'late'}
                      onChange={() => setExcPermType('late')}
                    />
                    🚪 إذن تأخير عن موعد بداية الوردية
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13.5px', fontWeight: 700, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="excType"
                      checked={excPermType === 'early'}
                      onChange={() => setExcPermType('early')}
                    />
                    🏃 إذن انصراف مبكر قبل نهاية الوردية
                  </label>
                </div>
              </div>

              {/* Compensation Type: Paid vs Unpaid */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                  💰 طريقة احتساب الإذن والأثر المالي:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: excCompensationType === 'paid' ? '2px solid #10b981' : '1px solid var(--border)',
                    background: excCompensationType === 'paid' ? 'rgba(16, 185, 129, 0.08)' : 'var(--background)',
                    cursor: 'pointer'
                  }}>
                    <input
                      type="radio"
                      name="excCompensation"
                      checked={excCompensationType === 'paid'}
                      onChange={() => setExcCompensationType('paid')}
                    />
                    <div>
                      <div style={{ fontWeight: 800, color: '#047857', fontSize: '13px' }}>💵 مدفوع الأجر</div>
                      <small style={{ color: 'var(--muted)', fontSize: '11px', display: 'block' }}>تُضاف ساعات الإذن لساعات العمل ويُصرف أجرها بالمرتب</small>
                    </div>
                  </label>
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: excCompensationType === 'unpaid' ? '2px solid #f59e0b' : '1px solid var(--border)',
                    background: excCompensationType === 'unpaid' ? 'rgba(245, 158, 11, 0.08)' : 'var(--background)',
                    cursor: 'pointer'
                  }}>
                    <input
                      type="radio"
                      name="excCompensation"
                      checked={excCompensationType === 'unpaid'}
                      onChange={() => setExcCompensationType('unpaid')}
                    />
                    <div>
                      <div style={{ fontWeight: 800, color: '#b45309', fontSize: '13px' }}>🚫 إعفاء بدون أجر</div>
                      <small style={{ color: 'var(--muted)', fontSize: '11px', display: 'block' }}>إسقاط الجزاء فقط دون احتساب ساعات عمل إضافية للراتب</small>
                    </div>
                  </label>
                </div>
              </div>

              {/* Time Range */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                    من الساعة:
                  </label>
                  <input
                    type="time"
                    value={excStartTime}
                    onChange={(e) => setExcStartTime(e.target.value)}
                    required
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '14px', fontWeight: 700 }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                    إلى الساعة:
                  </label>
                  <input
                    type="time"
                    value={excEndTime}
                    onChange={(e) => setExcEndTime(e.target.value)}
                    required
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '14px', fontWeight: 700 }}
                  />
                </div>
              </div>

              {/* Duration Preview */}
              <div style={{ background: '#fef3c7', padding: '10px 14px', borderRadius: '8px', border: '1px solid #fcd34d', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 700, color: '#92400e' }}>إجمالي مدة الإذن المحسوبة:</span>
                <span style={{ fontSize: '15px', fontWeight: 900, color: '#b45309' }}>
                  ⏱️ {computeDurationObj(excStartTime, excEndTime).text}
                </span>
              </div>

              {/* Reason */}
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                  📝 سبب منح الإذن الاستثنائي:
                </label>
                <textarea
                  rows="3"
                  value={excReason}
                  onChange={(e) => setExcReason(e.target.value)}
                  placeholder="اكتب سبب الاستثناء أو ملاحظات الإدارة..."
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontFamily: 'inherit' }}
                />
              </div>

              {/* Submit Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowExceptionalModal(false)}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={excSubmitting}
                  className="btn btn-start"
                  style={{ background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)', color: '#fff', border: 'none', padding: '10px 22px', borderRadius: '8px', fontWeight: 800 }}
                >
                  {excSubmitting ? 'جاري الإرسال...' : ((authRole === 'admin' || authRole === 'owner') ? '✨ إصدار واعتماد فوري' : '📤 إرسال الطلب للإدارة العليا للاعتماد')}
                </button>
              </div>

            </form>

          </div>
        </div>
      )}

      {/* ── Modal: إلغاء الإذن بخيارات الإلغاء الذكية ومحاكاة الأثر الفوري ── */}
      {canCancelPermission && cancelModalPerm && (
        <div className="modal-overlay" onClick={() => !cancelSubmitting && setCancelModalPerm(null)} style={{ zIndex: 1150 }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '640px', width: '94%', maxHeight: '92vh', overflowY: 'auto', padding: '24px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '2px solid var(--border)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🚫</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', color: '#b91c1c', fontWeight: 800 }}>
                    إلغاء إذن الموظف وإعادة الاحتساب
                  </h3>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    {cancelModalPerm.employeeName || cancelModalPerm.empObj?.name || cancelModalPerm.employeeId} · {cancelModalPerm.reqDate} ({cancelModalPerm.computedDurationText})
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={cancelSubmitting}
                onClick={() => setCancelModalPerm(null)}
              >
                ✕
              </button>
            </div>

            {/* Genius #3: Frozen Payroll Cycle Warning */}
            {cancelSimulation?.isCycleFrozen && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 14px', borderRadius: '10px', marginBottom: '14px', fontSize: '12.5px', fontWeight: 700 }}>
                🔒 تنبيه دورة مغلقة: دورة رواتب شهر ({cancelSimulation.cycleMonth}) مجمدة/مغلقة حالياً. تعديل هذا الإذن سيؤثر على حسابات الدورة، ويُفضّل مراجعة التسوية أو فك التجميد.
              </div>
            )}

            {/* Early Exit Permission Rule Clarification (#2) */}
            {cancelModalPerm.permType === 'early' && (
              <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', padding: '10px 14px', borderRadius: '10px', marginBottom: '14px', fontSize: '12.5px', fontWeight: 700 }}>
                🏃 تنبيه إذن انصراف مبكر: عند إلغاء إذن الانصراف المبكر، لا تُحتسب ساعات الإذن في الأجر وتُطبَّق لائحة التأخير تلقائياً على بصمة الدخول ({cancelSimulation?.actualTimeIn || '—'}) مقارنةً بموعد الشيفت الشهري ({cancelSimulation?.scheduledStart || '—'}).
              </div>
            )}

            {/* Cancellation Mode Radio Cards */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>اختر آلية إلغاء الإذن:</div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${cancelMode === 'hours_only' ? '#4f46e5' : 'var(--border)'}`,
                  background: cancelMode === 'hours_only' ? '#eef2ff' : 'var(--surface)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="radio"
                  name="cancelPermissionMode"
                  checked={cancelMode === 'hours_only'}
                  onChange={() => setCancelMode('hours_only')}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 800, color: '#3730a3', fontSize: '13.5px' }}>
                    ⏱️ إلغاء عدد ساعات فقط دون التأثير على لائحة التأخيرات
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}>
                    {cancelModalPerm.permType === 'early'
                      ? 'لا تُحتسب ساعات الإذن في ساعات العمل والأجر، مع استمرار تطبيق لائحة التأخير على بصمة الدخول مقارنةً بالجدول الشهري.'
                      : 'تُخصم ساعات الإذن المدفوعة من ساعات عمل اليوم والراتب، مع الإبقاء على إعفاء الموظف من جزاء لائحة التأخير لهذا اليوم.'}
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${cancelMode === 'full_recalc' ? '#dc2626' : 'var(--border)'}`,
                  background: cancelMode === 'full_recalc' ? '#fef2f2' : 'var(--surface)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="radio"
                  name="cancelPermissionMode"
                  checked={cancelMode === 'full_recalc'}
                  onChange={() => setCancelMode('full_recalc')}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 800, color: '#991b1b', fontSize: '13.5px' }}>
                    ⚖️ إلغاء عدد ساعات والتأثير بلائحة التأخيرات والتأثير في الرواتب
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}>
                    تُخصم ساعات الإذن من ساعات العمل والأجر، وتُعاد مقارنة بصمة الدخول بالجدول الشهري لاحتساب مخالفة التأخير وتكرارها وتطبيق الخصم المالي في الرواتب.
                  </div>
                </div>
              </label>
            </div>

            {/* Genius #1: Dry-Run Live Impact Simulator */}
            {cancelSimulation && (
              <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', marginBottom: '14px' }}>
                <div style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--primary-dark)', marginBottom: '8px' }}>
                  📊 محاكاة الأثر الفوري على البصمة والرواتب ولائحة التأخير (قبل التنفيذ):
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', fontSize: '12px' }}>
                  <div style={{ background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--muted)' }}>مقارنة البصمة بالجدول:</div>
                    <div style={{ fontWeight: 800, marginTop: '2px' }}>
                      المجدول: {cancelSimulation.scheduledStart} · الفعلي: {cancelSimulation.actualTimeIn}
                    </div>
                  </div>
                  <div style={{ background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--muted)' }}>الساعات المستحقة لليوم:</div>
                    <div style={{ fontWeight: 800, marginTop: '2px', color: cancelSimulation.hoursDelta < 0 ? '#dc2626' : '#0f766e' }}>
                      {cancelSimulation.beforePayableHours} س ➔ {cancelSimulation.afterPayableHours} س
                      {cancelSimulation.wageDeltaAmount !== 0 && ` (${cancelSimulation.wageDeltaAmount > 0 ? '+' : ''}${fmt(cancelSimulation.wageDeltaAmount)} ج.م)`}
                    </div>
                  </div>
                  <div style={{ background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--muted)' }}>أثر لائحة التأخير:</div>
                    <div style={{ fontWeight: 800, marginTop: '2px', color: cancelSimulation.afterPenaltyAmount > 0 || cancelSimulation.afterDeductionMinutes > 0 ? '#dc2626' : '#059669' }}>
                      {cancelSimulation.afterDeductionMinutes > 0 || cancelSimulation.afterPenaltyAmount > 0
                        ? `خصم ${cancelSimulation.afterDeductionMinutes} د (${fmt(cancelSimulation.afterPenaltyAmount)} ج.م)`
                        : (cancelSimulation.afterIncident?.actionLabel || 'بدون خصم مالي')}
                    </div>
                  </div>
                </div>
                {cancelSimulation.shiftedLaterIncidentsCount > 0 && (
                  <div style={{ marginTop: '8px', fontSize: '11.5px', fontWeight: 700, color: '#b45309' }}>
                    ⚠️ ملاحظة ذكية: سيؤدي هذا التغيير إلى إعادة ترتيب وتحديث جزاء ({cancelSimulation.shiftedLaterIncidentsCount}) واقعة تأخير لاحقة في نفس الدورة الشهرية.
                  </div>
                )}
              </div>
            )}

            {/* Reason */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '6px' }}>
                📝 سبب الإلغاء (اختياري):
              </label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="اكتب سبب إلغاء الإذن لتوثيقه في سجل التدقيق..."
                style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={cancelSubmitting}
                onClick={() => setCancelModalPerm(null)}
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={cancelSubmitting}
                onClick={executeCancelPermission}
                className="btn btn-start"
                style={{ background: '#dc2626', color: '#fff', border: 'none', padding: '10px 20px', borderRadius: '8px', fontWeight: 800 }}
              >
                {cancelSubmitting ? 'جاري التنفيذ...' : '🚫 تأكيد إلغاء الإذن'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: إعادة تفعيل الإذن الملغى مع خيار مدفوع / غير مدفوع ومحاكاة الأثر ── */}
      {canCancelPermission && reactivateModalPerm && (
        <div className="modal-overlay" onClick={() => !reactivateSubmitting && setReactivateModalPerm(null)} style={{ zIndex: 1150 }}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '640px', width: '94%', maxHeight: '92vh', overflowY: 'auto', padding: '24px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '2px solid var(--border)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🔄</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', color: '#047857', fontWeight: 800 }}>
                    إعادة تفعيل الإذن بعد إلغائه
                  </h3>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    {reactivateModalPerm.employeeName || reactivateModalPerm.empObj?.name || reactivateModalPerm.employeeId} · {reactivateModalPerm.reqDate} ({reactivateModalPerm.computedDurationText})
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={reactivateSubmitting}
                onClick={() => setReactivateModalPerm(null)}
              >
                ✕
              </button>
            </div>

            {/* User #1: Quota Exhaustion Auto-Exceptional Alert */}
            {reactivateSimulation?.promotedToExceptional && (
              <div style={{ background: '#f5f3ff', border: '1px solid #d8b4fe', color: '#6b21a8', padding: '10px 14px', borderRadius: '10px', marginBottom: '12px', fontSize: '12.5px', fontWeight: 700 }}>
                🌟 تنبيه الرصيد الشهري: الموظف استهلك الحد الشهري المسموح به في هذه الدورة، ولأن الإجراء صادر من الإدارة العليا سيتم السماح بإعادة التفعيل تلقائياً كـ «استثناء إداري».
              </div>
            )}

            {/* Genius #2: Conflict Guard Warning */}
            {reactivateSimulation?.hasManualOverrideConflict && (
              <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', padding: '10px 14px', borderRadius: '10px', marginBottom: '12px', fontSize: '12.5px', fontWeight: 700 }}>
                ⚠️ تعارض قرار سابق: يوجد تعديل يدوي أو تظلم مسجل على جزاء تأخير هذا اليوم ({reactivateSimulation.conflictReason || 'قرار إداري سابق'}). إعادة التفعيل ستسقط أي جزاء تأخير وتعيد ترتيب الدورة.
              </div>
            )}

            {/* Genius #3: Frozen Payroll Cycle Warning */}
            {reactivateSimulation?.isCycleFrozen && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 14px', borderRadius: '10px', marginBottom: '12px', fontSize: '12.5px', fontWeight: 700 }}>
                🔒 تنبيه دورة مغلقة: دورة رواتب شهر ({reactivateSimulation.cycleMonth}) مجمدة/مغلقة حالياً.
              </div>
            )}

            {/* Reactivation Mode Radio Cards */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>اختر وضع إعادة تفعيل الإذن:</div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${reactivateMode === 'unpaid' ? '#d97706' : 'var(--border)'}`,
                  background: reactivateMode === 'unpaid' ? '#fffbeb' : 'var(--surface)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="radio"
                  name="reactivatePermissionMode"
                  checked={reactivateMode === 'unpaid'}
                  onChange={() => setReactivateMode('unpaid')}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 800, color: '#92400e', fontSize: '13.5px' }}>
                    ⚠️ إعادة تفعيل الإذن ولكن غير مدفوع
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}>
                    لا يتم احتساب عدد ساعات الإذن ضمن ساعات عمل اليوم وأجره، ولكن يتم إسقاط أي جزاء لائحة تأخير مسجل على اليوم وإعادة ترتيب تكرارات الدورة.
                  </div>
                </div>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${reactivateMode === 'paid' ? '#059669' : 'var(--border)'}`,
                  background: reactivateMode === 'paid' ? '#ecfdf5' : 'var(--surface)',
                  cursor: 'pointer'
                }}
              >
                <input
                  type="radio"
                  name="reactivatePermissionMode"
                  checked={reactivateMode === 'paid'}
                  onChange={() => setReactivateMode('paid')}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 800, color: '#065f46', fontSize: '13.5px' }}>
                    💵 إعادة تفعيل الإذن ويكون مدفوعاً
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '3px' }}>
                    يتم احتساب عدد ساعات الإذن ضمن ساعات عمل اليوم وأجر الراتب، ويتم إسقاط أي جزاء لائحة تأخير مسجل على اليوم وإعادة ترتيب تكرارات الدورة.
                  </div>
                </div>
              </label>
            </div>

            {/* Genius #1: Dry-Run Live Impact Simulator */}
            {reactivateSimulation && (
              <div style={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px', marginBottom: '14px' }}>
                <div style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--primary-dark)', marginBottom: '8px' }}>
                  📊 محاكاة الأثر الفوري بعد إعادة التفعيل:
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', fontSize: '12px' }}>
                  <div style={{ background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--muted)' }}>الساعات المستحقة لليوم:</div>
                    <div style={{ fontWeight: 800, marginTop: '2px', color: reactivateSimulation.hoursDelta > 0 ? '#059669' : 'var(--text)' }}>
                      {reactivateSimulation.beforePayableHours} س ➔ {reactivateSimulation.afterPayableHours} س
                      {reactivateSimulation.wageDeltaAmount !== 0 && ` (+${fmt(reactivateSimulation.wageDeltaAmount)} ج.م)`}
                    </div>
                  </div>
                  <div style={{ background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                    <div style={{ color: 'var(--muted)' }}>جزاء التأخير لليوم:</div>
                    <div style={{ fontWeight: 800, marginTop: '2px', color: '#059669' }}>
                      {reactivateSimulation.beforePenaltyAmount > 0
                        ? `إسقاط خصم ${fmt(reactivateSimulation.beforePenaltyAmount)} ج.م ➔ 0.00 ج.م`
                        : 'معفى بالكامل (0.00 ج.م)'}
                    </div>
                  </div>
                </div>
                {reactivateSimulation.shiftedLaterIncidentsCount > 0 && (
                  <div style={{ marginTop: '8px', fontSize: '11.5px', fontWeight: 700, color: '#0369a1' }}>
                    ℹ️ سيتم تلقائياً تحديث وإعادة ترتيب ({reactivateSimulation.shiftedLaterIncidentsCount}) واقعة تأخير لاحقة في نفس الدورة بعد إسقاط جزاء هذا اليوم.
                  </div>
                )}
              </div>
            )}

            {/* Reason */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '6px' }}>
                📝 سبب إعادة التفعيل (اختياري):
              </label>
              <input
                type="text"
                value={reactivateReason}
                onChange={(e) => setReactivateReason(e.target.value)}
                placeholder="اكتب سبب إعادة تفعيل الإذن لتوثيقه في سجل التدقيق..."
                style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={reactivateSubmitting}
                onClick={() => setReactivateModalPerm(null)}
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={reactivateSubmitting}
                onClick={executeReactivatePermission}
                className="btn btn-start"
                style={{ background: '#059669', color: '#fff', border: 'none', padding: '10px 20px', borderRadius: '8px', fontWeight: 800 }}
              >
                {reactivateSubmitting ? 'جاري التنفيذ...' : '🔄 تأكيد إعادة التفعيل'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
