import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import RosterPreviewModal from './RosterPreviewModal';
import EmployeeRosterEditModal from '../branches/EmployeeRosterEditModal';
import { getEmpDisplayName, isEmployeeActive, getRealTodayStr } from '../../utils/formatters';
import { getCycleDateRange, getActivePayrollMonth } from '../../utils/periodEngine';
import {
  getResolvedEmployeeRoster,
  normalizeSchedule as engineNormalizeSchedule,
  isVariableScheduleProfile,
  classifyEmployeeRosterStatus,
  doesEmployeeMatchRosterBranch,
  computeRosterStatusStats,
  inspectMultiBranchRosterIsolation,
  buildIsolatedBranchRostersForEmployee
} from '../../utils/rosterEngine';
import { apiSaveRosterAtomic } from '../../utils/apiClient';
import { saveStateLocally, broadcastStateChange } from '../../utils/offlineSync';
import { markRosterMutationStarted, markRosterMutationSettled } from '../../utils/rosterMutationFence';

export const DEFAULT_ROSTER_SCHEDULE = {
  'السبت': { type: 'shift', start: '08:00', end: '16:00' },
  'الأحد': { type: 'shift', start: '08:00', end: '16:00' },
  'الاثنين': { type: 'shift', start: '08:00', end: '16:00' },
  'الثلاثاء': { type: 'shift', start: '16:00', end: '00:00' },
  'الأربعاء': { type: 'shift', start: '08:00', end: '16:00' },
  'الخميس': { type: 'shift', start: '08:00', end: '16:00' },
  'الجمعة': { type: 'off', start: '', end: '' }
};

export function normalizeSchedule(rawSchedule) {
  const norm = engineNormalizeSchedule(rawSchedule);
  return norm || DEFAULT_ROSTER_SCHEDULE;
}

export { getResolvedEmployeeRoster };

export default function RosterModule({
  state,
  setState,
  saveState,
  showToast,
  monthPicker,
  setMonthPicker
}) {
  const orgSettings = state.orgSettings || {};
  const activeCycleDefault = useMemo(() => {
    return getActivePayrollMonth(orgSettings);
  }, [orgSettings.payrollPayoutStartDay, orgSettings.payrollPayoutEndDay, orgSettings.payrollPeriodType]);

  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(() => (monthPicker || activeCycleDefault || (getRealTodayStr ? getRealTodayStr().slice(0, 7) : new Date().toISOString().slice(0, 7))));
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'approved' | 'pending' | 'none' | 'no_schedule_variable' | 'seconded_away'
  const [selectedRosterEmp, setSelectedRosterEmp] = useState(null);
  const [rosterModalConfig, setRosterModalConfig] = useState({ isOpen: false, employee: null });
  const [batchIsolating, setBatchIsolating] = useState(false);

  // Sync with monthPicker if updated externally
  useEffect(() => {
    if (monthPicker && monthPicker !== selectedMonth) {
      setSelectedMonth(monthPicker);
    }
  }, [monthPicker]);

  // Sync with activeCycleDefault when orgSettings are resolved
  useEffect(() => {
    if (activeCycleDefault && !monthPicker && selectedMonth !== activeCycleDefault) {
      setSelectedMonth(activeCycleDefault);
    }
  }, [activeCycleDefault]);

  // Generate Available Cycle Options for Dropdown (e.g. 2026-08, 2026-09, 2026-10, 2026-11)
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

  const employees = state.employees || [];
  const branches = state.branches || [];

  // Notification Scheduling State
  const [schedDay, setSchedDay] = useState(() => (
    orgSettings.rosterNotificationDay !== undefined ? parseInt(orgSettings.rosterNotificationDay, 10) : 25
  ));
  const [schedAutoSend, setSchedAutoSend] = useState(() => (
    orgSettings.rosterNotificationAutoSend !== undefined ? Boolean(orgSettings.rosterNotificationAutoSend) : true
  ));
  const [schedMessage, setSchedMessage] = useState(() => {
    const existing = orgSettings.rosterNotificationMessage;
    if (existing && !existing.includes('تم اعتماد وإصدار الجدول الشهري')) {
      return existing;
    }
    return 'يرجى التكرم بالدخول على بوابة الموظف لإعداد وتحديد جدول شفتاتك ومناوبات العمل للشهر الجديد، وإرسال الجدول لمدير الفرع والإدارة للاعتماد.';
  });
  const [schedTarget, setSchedTarget] = useState(() => {
    const existing = orgSettings.rosterNotificationTarget;
    if (existing === 'all') return 'all';
    return 'unsubmitted';
  });
  const [schedBranchFilter, setSchedBranchFilter] = useState('');
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSendingNotifs, setIsSendingNotifs] = useState(false);
  const [isSettingsExpanded, setIsSettingsExpanded] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  // Sync state if orgSettings change externally
  useEffect(() => {
    if (orgSettings.rosterNotificationDay !== undefined) {
      setSchedDay(parseInt(orgSettings.rosterNotificationDay, 10));
    }
    if (orgSettings.rosterNotificationAutoSend !== undefined) {
      setSchedAutoSend(Boolean(orgSettings.rosterNotificationAutoSend));
    }
    if (orgSettings.rosterNotificationMessage && !orgSettings.rosterNotificationMessage.includes('تم اعتماد وإصدار الجدول الشهري')) {
      setSchedMessage(orgSettings.rosterNotificationMessage);
    }
    if (orgSettings.rosterNotificationTarget) {
      setSchedTarget(orgSettings.rosterNotificationTarget === 'all' ? 'all' : 'unsubmitted');
    }
  }, [
    orgSettings.rosterNotificationDay,
    orgSettings.rosterNotificationAutoSend,
    orgSettings.rosterNotificationMessage,
    orgSettings.rosterNotificationTarget
  ]);

  // Compute eligible recipients based on target group and branch filters
  const eligibleEmployees = useMemo(() => {
    const today = new Date();
    const todayStr = getRealTodayStr ? getRealTodayStr() : today.toISOString().slice(0, 10);
    const currentMonthKey = todayStr.slice(0, 7);
    const [y, m] = currentMonthKey.split('-').map(Number);
    const nextMonthKey = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    // If today is day 15 or later, the upcoming schedule being planned is next month's, else current month
    const targetMonthKey = today.getDate() >= 15 ? nextMonthKey : currentMonthKey;

    return (state.employees || []).filter((emp) => {
      if (!isEmployeeActive(emp)) return false;
      if (isVariableScheduleProfile(emp)) return false;
      if (schedBranchFilter && emp.branchId !== schedBranchFilter && (!emp.branchesDetails || !emp.branchesDetails.some(bd => String(bd.branchId) === String(schedBranchFilter)))) {
        return false;
      }
      if (schedTarget === 'all') return true;

      const bId = schedBranchFilter || emp.branchId || emp.branchesDetails?.[0]?.branchId;
      const r = getResolvedEmployeeRoster(emp, bId, targetMonthKey, state);
      const hasApproved = Boolean(r && !r.isFallback && r.status === 'approved' && r.schedule && Object.keys(r.schedule).length > 0);

      const hasPending = (state.requests || []).some(
        req =>
          (String(req.employeeId) === String(emp.id) || (emp.code && String(req.employeeCode) === String(emp.code))) &&
          (req.type === 'roster_update' || req.type === 'roster_edit' || req.type === 'roster_edit_request') &&
          (req.month === targetMonthKey || req.month === currentMonthKey || !req.month) &&
          (req.status === 'pending' || req.status === 'pending_admin' || req.status === 'pending_branch')
      );

      // يرسل فقط لمن لم يعتمد له جدول ولم يرسل طلباً قيد المراجعة
      return !hasApproved && !hasPending;
    });
  }, [state.employees, state.rosters, state.requests, schedTarget, schedBranchFilter]);

  // Save Settings to orgSettings
  const handleSaveSettings = async () => {
    setIsSavingSettings(true);
    try {
      const parsedDay = parseInt(schedDay, 10);
      const validDay = isNaN(parsedDay) ? 25 : Math.max(1, Math.min(31, parsedDay));

      const updatedOrgSettings = {
        ...(state.orgSettings || {}),
        rosterNotificationDay: validDay,
        rosterNotificationAutoSend: schedAutoSend,
        rosterNotificationMessage: schedMessage.trim() || 'يرجى التكرم بالدخول على بوابة الموظف لإعداد وتحديد جدول شفتاتك ومناوبات العمل للشهر الجديد، وإرسال الجدول لمدير الفرع والإدارة للاعتماد.',
        rosterNotificationTarget: schedTarget
      };

      const updatedState = {
        ...state,
        orgSettings: updatedOrgSettings
      };

      setState(updatedState);
      if (typeof saveState === 'function') {
        await saveState(updatedState);
      }
      showToast?.('✅ تم حفظ إعدادات تذكير الجدول الشهري بنجاح');
    } catch (err) {
      console.error('Error saving roster notification settings:', err);
      showToast?.('❌ حدث خطأ أثناء حفظ الإعدادات');
    } finally {
      setIsSavingSettings(false);
    }
  };

  // Broadcast Notification to Employees
  const executeSendNotifications = async (isAuto = false) => {
    if (eligibleEmployees.length === 0) {
      if (!isAuto) showToast?.('⚠️ لا يوجد موظفين مستحقين للتذكير وفق الخيارات المحددة!');
      return;
    }

    setIsSendingNotifs(true);
    try {
      const todayStr = getRealTodayStr ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
      const currentMonthKey = todayStr.slice(0, 7);
      const [y, m] = currentMonthKey.split('-').map(Number);
      const nextMonthKey = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
      const targetMonthKey = new Date().getDate() >= 15 ? nextMonthKey : currentMonthKey;
      const nowIso = new Date().toISOString();

      const newNotifications = eligibleEmployees.map((emp) => ({
        id: `notif_roster_reminder_${targetMonthKey}_${emp.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'roster_reminder',
        typeLabel: 'تذكير الجدول الشهري',
        icon: '📅',
        title: `📅 تذكير: مطلوب إعداد وإرسال الجدول الشهري لشهر (${targetMonthKey})`,
        message: schedMessage.trim() || 'يرجى التكرم بالدخول على بوابة الموظف لإعداد وتحديد جدول شفتاتك ومناوبات العمل للشهر الجديد، وإرسال الجدول لمدير الفرع والإدارة للاعتماد.',
        targetEmployeeId: String(emp.id || emp.code),
        employeeId: String(emp.id || emp.code),
        employeeCode: emp.code,
        employeeName: emp.name,
        targetRole: 'employee',
        targetMonth: targetMonthKey,
        linkTab: 'roster',
        autoOpenModal: true,
        actionRequired: true,
        read: false,
        date: todayStr,
        timestamp: nowIso,
        createdBy: 'admin',
        isAutoSent: isAuto
      }));

      const updatedOrgSettings = {
        ...(state.orgSettings || {}),
        rosterNotificationDay: schedDay,
        rosterNotificationAutoSend: schedAutoSend,
        rosterNotificationMessage: schedMessage,
        rosterNotificationTarget: schedTarget,
        rosterNotificationLastSentMonth: currentMonthKey,
        rosterNotificationLastSentDate: nowIso,
        rosterNotificationLastSentCount: eligibleEmployees.length
      };

      const updatedState = {
        ...state,
        notifications: [...newNotifications, ...(state.notifications || [])],
        orgSettings: updatedOrgSettings
      };

      setState(updatedState);
      if (typeof saveState === 'function') {
        await saveState(updatedState);
      }

      setShowConfirmModal(false);
      if (isAuto) {
        showToast?.(`🔔 تم إرسال تذكير الجدول الشهري تلقائياً لموظفي الصيدليات (${eligibleEmployees.length} موظف)`);
      } else {
        showToast?.(`📢 تم إرسال تذكير إعداد الجدول الشهري بنجاح إلى (${eligibleEmployees.length}) موظف!`);
      }
    } catch (err) {
      console.error('Error sending roster reminder notifications:', err);
      showToast?.('❌ حدث خطأ أثناء إرسال التذكيرات');
    } finally {
      setIsSendingNotifs(false);
    }
  };

  // Auto-send check when today is at or past the scheduled day in the current month
  useEffect(() => {
    if (!state || !state.orgSettings || !setState) return;
    const settings = state.orgSettings;
    const autoSend = settings.rosterNotificationAutoSend !== undefined ? Boolean(settings.rosterNotificationAutoSend) : true;
    if (!autoSend) return;

    const targetDay = settings.rosterNotificationDay !== undefined ? parseInt(settings.rosterNotificationDay, 10) : 25;
    const today = new Date();
    const currentDay = today.getDate();
    const todayStr = getRealTodayStr ? getRealTodayStr() : today.toISOString().slice(0, 10);
    const currentMonthKey = todayStr.slice(0, 7);

    if (currentDay >= targetDay && settings.rosterNotificationLastSentMonth !== currentMonthKey) {
      const lockKey = `auto_roster_notif_sent_${currentMonthKey}`;
      if (!sessionStorage.getItem(lockKey)) {
        sessionStorage.setItem(lockKey, 'true');
        executeSendNotifications(true);
      }
    }
  }, [state?.orgSettings?.rosterNotificationAutoSend, state?.orgSettings?.rosterNotificationDay, state?.orgSettings?.rosterNotificationLastSentMonth]);

  // Helper to determine exact roster status for an employee
  const getEmployeeRosterStatusInfo = (emp, targetBranch) => {
    const status = classifyEmployeeRosterStatus(emp, targetBranch, selectedMonth, state);

    if (status.key === 'seconded_away') {
      return {
        ...status,
        badge: (
          <span className="badge" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #f59e0b', fontWeight: 'bold' }}>
            🔀 منتدب حالياً إلى: {status.secondment?.targetBranchName || 'فرع آخر'}
          </span>
        )
      };
    }

    if (status.key === 'no_schedule_variable' && status.source === 'secondment_variable') {
      return {
        ...status,
        badge: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <span className="badge" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #10b981', fontWeight: 'bold' }}>
              🔀 منتدب: مواعيد متغيرة (حساب بالساعات)
            </span>
          </div>
        )
      };
    }

    if (status.key === 'no_schedule_variable') {
      return {
        ...status,
        badge: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <span className="badge" style={{ background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd', fontWeight: 'bold' }}>
              ⏱️ ليس لديه جدول شهري مواعيد متغيرة
            </span>
            <span style={{ fontSize: '11px', color: '#7c3aed', fontWeight: 600 }}>
              🛋️ أيام الراحة: {status.restDaysList}
            </span>
          </div>
        )
      };
    }

    if (status.key === 'approved' && status.source === 'secondment_fixed') {
      return {
        ...status,
        badge: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <span className="badge" style={{ background: '#dbeafe', color: '#1e40af', border: '1px solid #93c5fd', fontWeight: 'bold' }}>
              🔄 منتدب: جدول معتمد ({status.secondment?.targetBranchName || 'الفرع المستضيف'})
            </span>
          </div>
        )
      };
    }

    if (status.key === 'approved') {
      return {
        ...status,
        badge: <span className="badge badge-success">🟢 معتمد من الإدارة والفرع</span>
      };
    }

    if (status.key === 'approved_empty') {
      return {
        ...status,
        badge: (
          <span className="badge badge-danger" style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #ef4444', fontWeight: 'bold' }}>
            ⚠️ معتمد (بدون جدول تفصيلي!)
          </span>
        )
      };
    }

    if (status.key === 'pending') {
      return {
        ...status,
        badge: (
          <span className="badge badge-warning" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #f59e0b', fontWeight: 'bold' }}>
            ⏳ قيد المراجعة والاعتماد
          </span>
        )
      };
    }

    return {
      ...status,
      badge: (
        <span className="badge badge-danger" style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', fontWeight: 'bold' }}>
          ❌ عدم وجود جدول معتمد
        </span>
      )
    };
  };

  // Compute live roster statistics across employees (with variable schedule strictly separated)
  const rosterStats = useMemo(() => {
    return computeRosterStatusStats(employees, {
      selectedBranch,
      selectedMonth,
      state
    });
  }, [employees, selectedBranch, state.rosters, state.requests, state.secondments, selectedMonth]);

  // تدقيق حالة عزل الجداول لجميع الموظفين متعددي الفروع النشطين في الدورة المختارة
  const multiBranchIsolationMap = useMemo(() => {
    const map = new Map();
    (employees || []).forEach((emp) => {
      if (!emp || !isEmployeeActive(emp)) return;
      if (Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 1) {
        map.set(String(emp.id), inspectMultiBranchRosterIsolation(emp, state, selectedMonth));
      }
    });
    return map;
  }, [employees, state, selectedMonth]);

  const unisolatedMultiBranchEmployees = useMemo(() => {
    return (employees || []).filter((emp) => {
      const h = emp ? multiBranchIsolationMap.get(String(emp.id)) : null;
      return Boolean(h && h.missingBranchIds.length > 0);
    });
  }, [employees, multiBranchIsolationMap]);

  const handleBatchIsolateAllMultiBranch = async () => {
    if (batchIsolating || unisolatedMultiBranchEmployees.length === 0) return;
    setBatchIsolating(true);
    try {
      const nowIso = new Date().toISOString();
      const allCreatedRosters = [];
      const perEmpPayloads = [];
      const createdIds = new Set();
      const createdLowerIds = new Set();

      unisolatedMultiBranchEmployees.forEach((emp) => {
        const res = buildIsolatedBranchRostersForEmployee({
          employee: emp,
          state,
          monthKey: selectedMonth,
          nowIso
        });
        if (res.createdBranchRosters.length > 0) {
          res.createdBranchRosters.forEach((r) => {
            allCreatedRosters.push(r);
            createdIds.add(String(r.id));
            createdLowerIds.add(String(r.id).toLowerCase());
          });
          perEmpPayloads.push({
            emp,
            rosters: res.createdBranchRosters,
            employeeBranchesSchedules: res.employeeBranchesSchedules
          });
        }
      });

      if (allCreatedRosters.length === 0) {
        showToast?.('✅ جميع جداول الموظفين متعددي الفروع معزولة بالفعل');
        setBatchIsolating(false);
        return;
      }

      const nextRosters = [...allCreatedRosters, ...(state?.rosters || []).filter((r) => r && !createdIds.has(String(r.id)))];
      const nextEmployees = (state?.employees || []).map((emp) => {
        const empIdStr = String(emp.id || '');
        const match = perEmpPayloads.find((p) => String(p.emp.id) === empIdStr);
        if (!match) return emp;
        return {
          ...emp,
          branchesDetails: (emp.branchesDetails || []).map((bd) => {
            const sch = match.employeeBranchesSchedules[String(bd.branchId)];
            return sch ? { ...bd, schedule: sch } : bd;
          }),
          updatedAt: nowIso
        };
      });
      const nextDeletedIds = (state?._deletedIds || []).filter((id) => !createdIds.has(String(id)) && !createdLowerIds.has(String(id).toLowerCase()));
      const nextState = { ...state, rosters: nextRosters, employees: nextEmployees, _deletedIds: nextDeletedIds };

      perEmpPayloads.forEach((p) => markRosterMutationStarted(p.emp.id, p.rosters.map((r) => r.id)));
      setState?.(nextState);
      broadcastStateChange(nextState);
      await saveStateLocally(nextState).catch(() => {});

      let savedCount = 0;
      try {
        for (const p of perEmpPayloads) {
          const res = await apiSaveRosterAtomic({
            employeeId: p.emp.id,
            employeeCode: p.emp.code || '',
            employeeName: p.emp.name || '',
            month: selectedMonth,
            branchId: p.rosters[0].branchId,
            preserveOtherBranchRosters: true,
            roster: p.rosters[0],
            rosters: p.rosters,
            employeeBranchesSchedules: p.employeeBranchesSchedules,
            shifts: [],
            requests: [],
            notifications: []
          }, { keepalive: true });
          if (res?.success) savedCount += 1;
        }
        if (savedCount === perEmpPayloads.length) {
          showToast?.(`✅ تم عزل وتوليد (${allCreatedRosters.length}) جدول فرعي لعدد (${savedCount}) موظف وحفظها بالسحابة!`, 'success');
        } else {
          showToast?.(`⚠️ تم العزل محلياً وتأكيد حفظ (${savedCount}/${perEmpPayloads.length}) موظف بالسحابة`, 'warning');
        }
      } finally {
        perEmpPayloads.forEach((p) => markRosterMutationSettled(p.emp.id, p.rosters.map((r) => r.id)));
      }
    } catch (err) {
      console.error('[BatchIsolateMultiBranch] Error:', err);
      showToast?.('❌ تعذر إتمام العزل الشامل للجداول');
    } finally {
      setBatchIsolating(false);
    }
  };

  const filteredEmployees = employees.filter((emp) => {
    if (!isEmployeeActive(emp)) return false;
    if (selectedBranch && !doesEmployeeMatchRosterBranch(emp, selectedBranch, selectedMonth, state)) {
      return false;
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchName = emp.name?.toLowerCase().includes(q);
      const matchNickname = emp.nickname?.toLowerCase().includes(q);
      const matchCode = emp.code?.includes(q);
      if (!matchName && !matchNickname && !matchCode) return false;
    }
    if (statusFilter !== 'all') {
      const info = classifyEmployeeRosterStatus(emp, selectedBranch, selectedMonth, state);
      if (statusFilter === 'approved' && info.key !== 'approved' && info.key !== 'approved_empty') return false;
      if (statusFilter === 'pending' && info.key !== 'pending') return false;
      if (statusFilter === 'none' && info.key !== 'none') return false;
      if (statusFilter === 'no_schedule_variable' && info.key !== 'no_schedule_variable') return false;
      if (statusFilter === 'seconded_away' && info.key !== 'seconded_away') return false;
    }
    return true;
  });

  return (
    <div className="bylaws-card" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            📅 إدارة معاينة الجداول الشهرية لموظفي الصيدليات
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            مراجعة شفتات وأيام الراحة الأسبوعية لكل موظف عبر النافذة المنبثقة وجدولة إشعارات الصدور
          </p>
        </div>
      </div>

      {/* ── Notification Scheduling & Instant Broadcast Card ── */}
      <div style={{
        background: 'var(--surface, #ffffff)',
        border: '1px solid var(--border, #e2e8f0)',
        borderRadius: '14px',
        boxShadow: '0 4px 20px -2px rgba(0, 0, 0, 0.05)',
        marginBottom: '24px',
        overflow: 'hidden'
      }}>
        {/* Header */}
        <div style={{
          padding: '16px 20px',
          background: 'linear-gradient(135deg, rgba(15, 118, 110, 0.08) 0%, rgba(20, 184, 166, 0.03) 100%)',
          borderBottom: isSettingsExpanded ? '1px solid var(--border, #e2e8f0)' : 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{
              width: '42px',
              height: '42px',
              borderRadius: '10px',
              background: 'var(--primary, #0f766e)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '20px',
              boxShadow: '0 2px 8px rgba(15, 118, 110, 0.25)'
            }}>
              ⏰
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: 'var(--text, #1e293b)' }}>
                  تذكير الموظفين بعمل وإرسال الجدول الشهري للاعتماد
                </h3>
                <span style={{
                  fontSize: '12px',
                  padding: '2px 10px',
                  borderRadius: '20px',
                  fontWeight: 700,
                  background: schedAutoSend ? '#ecfdf5' : '#f1f5f9',
                  color: schedAutoSend ? '#059669' : '#64748b',
                  border: `1px solid ${schedAutoSend ? '#a7f3d0' : '#cbd5e1'}`
                }}>
                  {schedAutoSend ? `🟢 تذكير آلي مجدول: يوم ${schedDay} من كل شهر` : '⚪ التذكير التلقائي: متوقف'}
                </span>
              </div>
              <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--muted, #64748b)' }}>
                تحديد يوم محدد شهرياً لتذكير الموظفين تلقائياً بعمل وإعداد جدول شفتاتهم ومناوباتهم وإرساله للاعتماد، مع إمكانية إرسال تذكير فوري الآن
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setIsSettingsExpanded(!isSettingsExpanded)}
              style={{
                padding: '6px 14px',
                fontSize: '13px',
                fontWeight: 600,
                borderRadius: '8px',
                border: '1px solid var(--border, #cbd5e1)',
                background: 'var(--surface, #ffffff)',
                color: 'var(--text, #334155)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>{isSettingsExpanded ? '▲ إخفاء الإعدادات' : '▼ ضبط وجدولة التذكير'}</span>
            </button>
          </div>
        </div>

        {/* Expanded Body */}
        {isSettingsExpanded && (
          <div style={{ padding: '20px' }}>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '16px',
              marginBottom: '16px'
            }}>
              {/* 1. Day of Month Selector */}
              <div style={{ background: 'var(--background, #f8fafc)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border, #e2e8f0)' }}>
                <label style={{ display: 'block', fontWeight: 800, fontSize: '13.5px', marginBottom: '6px', color: 'var(--text, #1e293b)' }}>
                  📅 اليوم المحدد شهرياً للتذكير:
                </label>
                <select
                  value={schedDay}
                  onChange={(e) => setSchedDay(parseInt(e.target.value, 10))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border, #cbd5e1)',
                    background: 'var(--surface, #ffffff)',
                    fontWeight: 700,
                    color: 'var(--text, #0f172a)'
                  }}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>
                      يوم {d} من كل شهر
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '6px', lineHeight: 1.4 }}>
                  سيتم إرسال تذكير للموظفين تلقائياً فور حلول هذا اليوم لإعداد جدول الشهر الجديد.
                </div>
              </div>

              {/* 2. Auto-Send Toggle */}
              <div style={{ background: 'var(--background, #f8fafc)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border, #e2e8f0)' }}>
                <label style={{ display: 'block', fontWeight: 800, fontSize: '13.5px', marginBottom: '6px', color: 'var(--text, #1e293b)' }}>
                  ⚡ نظام الإرسال التلقائي:
                </label>
                <select
                  value={schedAutoSend ? 'true' : 'false'}
                  onChange={(e) => setSchedAutoSend(e.target.value === 'true')}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border, #cbd5e1)',
                    background: 'var(--surface, #ffffff)',
                    fontWeight: 700,
                    color: schedAutoSend ? '#059669' : '#475569'
                  }}
                >
                  <option value="true">🟢 تفعيل الإرسال التلقائي شهرياً</option>
                  <option value="false">⚪ تعطيل الإرسال التلقائي (إرسال يدوي فقط)</option>
                </select>
                <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '6px', lineHeight: 1.4 }}>
                  إرسال دوري ومباشر في اليوم المحدد دون الحاجة لدخول الإدارة يدوياً.
                </div>
              </div>

              {/* 3. Target Group */}
              <div style={{ background: 'var(--background, #f8fafc)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border, #e2e8f0)' }}>
                <label style={{ display: 'block', fontWeight: 800, fontSize: '13.5px', marginBottom: '6px', color: 'var(--text, #1e293b)' }}>
                  👥 الفئة المستهدفة بالتذكير:
                </label>
                <select
                  value={schedTarget}
                  onChange={(e) => setSchedTarget(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border, #cbd5e1)',
                    background: 'var(--surface, #ffffff)',
                    fontWeight: 700,
                    color: 'var(--text, #0f172a)'
                  }}
                >
                  <option value="unsubmitted">الموظفون الذين لم يرسلوا جداولهم بعد (المتأخرون فقط)</option>
                  <option value="all">جميع الموظفين النشطين (تعميم لكافة الموظفين)</option>
                </select>
                <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '6px', lineHeight: 1.4 }}>
                  المستهدفون بالتذكير حالياً: <strong style={{ color: 'var(--primary, #0f766e)' }}>{eligibleEmployees.length} موظف</strong>
                </div>
              </div>

              {/* 4. Branch Filter (Optional Scope) */}
              <div style={{ background: 'var(--background, #f8fafc)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border, #e2e8f0)' }}>
                <label style={{ display: 'block', fontWeight: 800, fontSize: '13.5px', marginBottom: '6px', color: 'var(--text, #1e293b)' }}>
                  🏢 نطاق الفروع:
                </label>
                <select
                  value={schedBranchFilter}
                  onChange={(e) => setSchedBranchFilter(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border, #cbd5e1)',
                    background: 'var(--surface, #ffffff)',
                    fontWeight: 700,
                    color: 'var(--text, #0f172a)'
                  }}
                >
                  <option value="">-- جميع فروع الصيدليات --</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
                <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '6px', lineHeight: 1.4 }}>
                  تخصيص التذكير لفرع محدد أو لجميع الصيدليات.
                </div>
              </div>
            </div>

            {/* Custom Message */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '13.5px', marginBottom: '6px', color: 'var(--text, #1e293b)' }}>
                <span>📝 نص رسالة التذكير المرسلة للموظفين:</span>
                <span style={{ fontSize: '12px', fontWeight: 'normal', color: 'var(--muted, #64748b)' }}>
                  ينتقل الموظف عند الضغط على الإشعار مباشرة لصفحة إعداد وتعديل الجدول الشهري
                </span>
              </label>
              <textarea
                value={schedMessage}
                onChange={(e) => setSchedMessage(e.target.value)}
                rows={2}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--border, #cbd5e1)',
                  background: 'var(--surface, #ffffff)',
                  color: 'var(--text, #0f172a)',
                  fontSize: '13.5px',
                  fontFamily: 'inherit',
                  resize: 'vertical',
                  boxSizing: 'border-box'
                }}
                placeholder="اكتب نص رسالة التذكير هنا..."
              />
            </div>

            {/* Action Bar & Telemetry */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '14px',
              padding: '14px',
              background: 'var(--background, #f8fafc)',
              borderRadius: '10px',
              border: '1px solid var(--border, #e2e8f0)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', fontSize: '13px', color: 'var(--muted, #64748b)' }}>
                <div>
                  <span>🕒 آخر تذكير: </span>
                  <strong style={{ color: 'var(--text, #1e293b)' }}>
                    {orgSettings.rosterNotificationLastSentDate
                      ? `${new Date(orgSettings.rosterNotificationLastSentDate).toLocaleDateString('ar-EG')} - ${new Date(orgSettings.rosterNotificationLastSentDate).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })} (${orgSettings.rosterNotificationLastSentCount || 0} موظف)`
                      : 'لم يتم الإرسال هذا الشهر بعد'}
                  </strong>
                </div>
                <div>
                  <span>🎯 عدد المستلمين المستحقين للتذكير: </span>
                  <strong style={{ color: '#0d9488', fontSize: '14px' }}>
                    {eligibleEmployees.length} موظف
                  </strong>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleSaveSettings}
                  disabled={isSavingSettings}
                  style={{
                    padding: '8px 18px',
                    fontSize: '13.5px',
                    fontWeight: 700,
                    borderRadius: '8px',
                    border: 'none',
                    background: '#0284c7',
                    color: '#ffffff',
                    cursor: isSavingSettings ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 6px rgba(2, 132, 199, 0.25)'
                  }}
                >
                  <span>{isSavingSettings ? '⏳ جارِ الحفظ...' : '💾 حفظ إعدادات التذكير'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowConfirmModal(true)}
                  disabled={isSendingNotifs || eligibleEmployees.length === 0}
                  style={{
                    padding: '8px 18px',
                    fontSize: '13.5px',
                    fontWeight: 700,
                    borderRadius: '8px',
                    border: 'none',
                    background: '#059669',
                    color: '#ffffff',
                    cursor: (isSendingNotifs || eligibleEmployees.length === 0) ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 6px rgba(5, 150, 105, 0.25)'
                  }}
                >
                  <span>{isSendingNotifs ? '⏳ جارِ الإرسال...' : `📢 إرسال تذكير فوري الآن (${eligibleEmployees.length})`}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (() => {
        const confirmModalJSX = (
          <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            width: '100vw',
            height: '100dvh',
            background: 'rgba(15, 23, 42, 0.85)',
            backdropFilter: 'blur(8px)',
            zIndex: 999999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            boxSizing: 'border-box'
          }}>
            <div style={{
              background: 'var(--surface, #ffffff)',
              borderRadius: '16px',
              maxWidth: '520px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
              border: '1px solid var(--border, #e2e8f0)',
              fontFamily: "'Tajawal', sans-serif"
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                <div style={{
                  width: '44px',
                  height: '44px',
                  borderRadius: '50%',
                  background: '#ecfdf5',
                  color: '#059669',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '22px'
                }}>
                  ⏰
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: 'var(--text, #1e293b)' }}>
                    تأكيد إرسال تذكير فوري بعمل الجدول الشهري
                  </h3>
                  <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--muted, #64748b)' }}>
                    سيتم إرسال إشعار تذكير فوراً لبوابة الموظف لحثهم على إعداد وإرسال جدول الشفتات للاعتماد
                  </p>
                </div>
              </div>

              <div style={{
                background: 'var(--background, #f8fafc)',
                padding: '14px',
                borderRadius: '10px',
                border: '1px solid var(--border, #e2e8f0)',
                marginBottom: '16px'
              }}>
                <div style={{ fontSize: '13px', marginBottom: '8px', color: 'var(--muted, #64748b)' }}>
                  👥 عدد الموظفين المستلمين للتذكير: <strong style={{ color: '#059669', fontSize: '15px' }}>{eligibleEmployees.length} موظف</strong>
                </div>
                <div style={{ fontSize: '13px', marginBottom: '8px', color: 'var(--muted, #64748b)' }}>
                  🏢 نطاق الفروع: <strong style={{ color: 'var(--text, #1e293b)' }}>{schedBranchFilter ? branches.find(b => b.id === schedBranchFilter)?.name || schedBranchFilter : 'كافة فروع الصيدليات'}</strong>
                </div>
                <div style={{ fontSize: '13px', color: 'var(--muted, #64748b)' }}>
                  📝 نص رسالة التذكير:
                </div>
                <div style={{
                  marginTop: '6px',
                  padding: '10px',
                  background: '#ffffff',
                  borderRadius: '8px',
                  border: '1px solid var(--border, #cbd5e1)',
                  fontSize: '13px',
                  lineHeight: 1.5,
                  color: 'var(--text, #1e293b)',
                  fontWeight: 500
                }}>
                  {schedMessage}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowConfirmModal(false)}
                  disabled={isSendingNotifs}
                  style={{
                    padding: '8px 18px',
                    fontSize: '13.5px',
                    borderRadius: '8px',
                    border: '1px solid var(--border, #cbd5e1)',
                    background: 'transparent',
                    color: 'var(--text, #475569)',
                    cursor: 'pointer',
                    fontWeight: 600
                  }}
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  onClick={() => executeSendNotifications(false)}
                  disabled={isSendingNotifs}
                  style={{
                    padding: '8px 20px',
                    fontSize: '13.5px',
                    borderRadius: '8px',
                    border: 'none',
                    background: '#059669',
                    color: '#ffffff',
                    cursor: isSendingNotifs ? 'not-allowed' : 'pointer',
                    fontWeight: 700,
                    boxShadow: '0 2px 8px rgba(5, 150, 105, 0.3)'
                  }}
                >
                  {isSendingNotifs ? '⏳ جارِ الإرسال...' : '🚀 نعم، إرسال التذكير الآن'}
                </button>
              </div>
            </div>
          </div>
        );

        if (typeof document !== 'undefined' && document.body) {
          return createPortal(confirmModalJSX, document.body);
        }
        return confirmModalJSX;
      })()}

      {/* Status Summary KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '12px', marginBottom: '18px' }}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter('all')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter('all'); }}
          style={{
            background: 'var(--surface, #ffffff)',
            border: statusFilter === 'all' ? '2px solid #0f766e' : '1px solid var(--border)',
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 700 }}>إجمالي الموظفين</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>{rosterStats.activeTotal}</div>
            <div style={{ fontSize: '10.5px', color: 'var(--muted)', marginTop: '2px' }}>
              ملزمون بجدول: {rosterStats.requiredRosterTotal}
            </div>
          </div>
          <span style={{ fontSize: '24px' }}>👥</span>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(prev => prev === 'approved' ? 'all' : 'approved')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter(prev => prev === 'approved' ? 'all' : 'approved'); }}
          style={{
            background: 'var(--success-tint, rgba(16, 185, 129, 0.14))',
            border: statusFilter === 'approved' ? '2px solid var(--success, #10b981)' : '1px solid var(--success-border, rgba(16, 185, 129, 0.3))',
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', color: 'var(--success)', fontWeight: 700 }}>جداول معتمدة</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--success)' }}>{rosterStats.approved}</div>
          </div>
          <span style={{ fontSize: '24px' }}>🟢</span>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(prev => prev === 'pending' ? 'all' : 'pending')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter(prev => prev === 'pending' ? 'all' : 'pending'); }}
          style={{
            background: 'var(--accent-tint, rgba(245, 158, 11, 0.14))',
            border: statusFilter === 'pending' ? '2px solid var(--accent, #d97706)' : '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', color: 'var(--accent)', fontWeight: 700 }}>قيد المراجعة والاعتماد</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--accent)' }}>{rosterStats.pending}</div>
          </div>
          <span style={{ fontSize: '24px' }}>⏳</span>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(prev => prev === 'no_schedule_variable' ? 'all' : 'no_schedule_variable')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter(prev => prev === 'no_schedule_variable' ? 'all' : 'no_schedule_variable'); }}
          style={{
            background: 'rgba(124, 58, 237, 0.1)',
            border: statusFilter === 'no_schedule_variable' ? '2px solid #7c3aed' : '1px solid rgba(124, 58, 237, 0.3)',
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer'
          }}
          title="موظفون بنظام الساعات المتغيرة / بدون جدول شهري (لا يُحتسبون ضمن غير المعتمدين)"
        >
          <div>
            <div style={{ fontSize: '12px', color: '#6d28d9', fontWeight: 700 }}>مواعيد متغيرة (بدون جدول)</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: '#6d28d9' }}>{rosterStats.variableSchedule}</div>
            <div style={{ fontSize: '10.5px', color: '#7c3aed', marginTop: '2px' }}>ساعات حرة عبر البصمة</div>
          </div>
          <span style={{ fontSize: '24px' }}>⏱️</span>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(prev => prev === 'none' ? 'all' : 'none')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter(prev => prev === 'none' ? 'all' : 'none'); }}
          style={{
            background: 'var(--danger-tint, rgba(239, 68, 68, 0.14))',
            border: statusFilter === 'none' ? '2px solid var(--danger, #dc2626)' : '1px solid var(--danger-border, rgba(239, 68, 68, 0.3))',
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer'
          }}
          title="موظفون ملزمون بجدول شهري ولم يعتمد لهم جدول بعد"
        >
          <div>
            <div style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: 700 }}>عدم وجود جدول معتمد</div>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--danger)' }}>{rosterStats.none}</div>
          </div>
          <span style={{ fontSize: '24px' }}>❌</span>
        </div>

        {rosterStats.secondedAway > 0 && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => setStatusFilter(prev => prev === 'seconded_away' ? 'all' : 'seconded_away')}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStatusFilter(prev => prev === 'seconded_away' ? 'all' : 'seconded_away'); }}
            style={{
              background: '#fffbeb',
              border: statusFilter === 'seconded_away' ? '2px solid #d97706' : '1px solid #fcd34d',
              borderRadius: '12px',
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer'
            }}
          >
            <div>
              <div style={{ fontSize: '12px', color: '#b45309', fontWeight: 700 }}>منتدب لفرع آخر</div>
              <div style={{ fontSize: '20px', fontWeight: 800, color: '#b45309' }}>{rosterStats.secondedAway}</div>
            </div>
            <span style={{ fontSize: '24px' }}>🔀</span>
          </div>
        )}
      </div>

      {/* Filter and Search */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <h4 style={{ margin: 0, fontSize: '16px' }}>👥 جميع موظفي الصيدليات</h4>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setRosterModalConfig({ isOpen: true, employee: null })}
            style={{
              background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
              color: '#fff',
              border: 'none',
              padding: '7px 16px',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 8px rgba(13, 148, 136, 0.25)',
              cursor: 'pointer'
            }}
            title="تعيين وإصدار جدول شهري لموظف فورياً من الإدارة العليا"
          >
            <span>⚡</span>
            <span>تعيين جدول شهري لموظف</span>
          </button>
          {multiBranchIsolationMap.size > 0 && (
            <button
              type="button"
              onClick={handleBatchIsolateAllMultiBranch}
              disabled={batchIsolating || unisolatedMultiBranchEmployees.length === 0}
              style={{
                background: unisolatedMultiBranchEmployees.length > 0
                  ? 'linear-gradient(135deg, #d97706 0%, #b45309 100%)'
                  : '#ecfdf5',
                color: unisolatedMultiBranchEmployees.length > 0 ? '#ffffff' : '#047857',
                border: unisolatedMultiBranchEmployees.length > 0 ? 'none' : '1px solid #86efac',
                padding: '7px 14px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: (batchIsolating || unisolatedMultiBranchEmployees.length === 0) ? 'default' : 'pointer',
                boxShadow: unisolatedMultiBranchEmployees.length > 0 ? '0 2px 8px rgba(217, 119, 6, 0.25)' : 'none'
              }}
              title="عزل وتوليد وثائق مستقلة لكل فرع لجميع الموظفين متعددي الفروع"
            >
              <span>{batchIsolating ? '⏳' : (unisolatedMultiBranchEmployees.length > 0 ? '🔧' : '✅')}</span>
              <span>
                {batchIsolating
                  ? 'جاري عزل كافة الفروع...'
                  : (unisolatedMultiBranchEmployees.length > 0
                    ? `عزل ومزامنة كافة الفروع المتعددة (${unisolatedMultiBranchEmployees.length})`
                    : 'كافة الفروع المتعددة معزولة')}
              </span>
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* محدد دورة الشهر والرواتب */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text)' }}>📅 دورة الشهر:</span>
            <select
              value={selectedMonth}
              onChange={(e) => {
                setSelectedMonth(e.target.value);
                setMonthPicker?.(e.target.value);
              }}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '2px solid #0d9488',
                background: 'var(--surface, #ffffff)',
                fontWeight: 800,
                color: '#0f766e',
                cursor: 'pointer',
                boxShadow: '0 1px 4px rgba(13, 148, 136, 0.15)'
              }}
              title="اختيار دورة الشهر لمراجعة جداول شفتات الموظفين"
            >
              {availableCycleOptions.map((opt) => (
                <option key={opt.month} value={opt.month}>
                  {opt.isCurrent ? '⚡ ' : ''}{opt.label} {opt.isCurrent ? '(الدورة النشطة حالياً)' : ''}
                </option>
              ))}
            </select>
          </div>

          <input
            type="text"
            placeholder="🔍 بحث باسم الموظف أو الكود..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
          />
          <select value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)} style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}>
            <option value="">-- جميع الفروع --</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 600 }}>
            <option value="all">-- جميع حالات الجداول --</option>
            <option value="approved">🟢 معتمد من الإدارة والفرع</option>
            <option value="pending">⏳ قيد المراجعة والاعتماد</option>
            <option value="none">❌ عدم وجود جدول معتمد</option>
            <option value="no_schedule_variable">⏱️ ليس لديه جدول شهري مواعيد متغيرة</option>
            {rosterStats.secondedAway > 0 && <option value="seconded_away">🔀 منتدب لفرع آخر</option>}
          </select>
        </div>
      </div>

      <div className="table-responsive">
        <table className="bylaws-table">
          <thead>
            <tr>
              <th>كود الموظف</th>
              <th>اسم الموظف</th>
              <th>الفرع</th>
              <th>المسمى الوظيفي</th>
              <th>حالة اعتماد الجدول الشهري</th>
              <th>إدارة ومعاينة الجدول</th>
            </tr>
          </thead>
          <tbody>
            {filteredEmployees.length === 0 ? (
              <tr><td colSpan="6" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا يوجد موظفين يطابقون خيارات البحث.</td></tr>
            ) : (
              filteredEmployees.map((emp) => {
                const b = branches.find((br) => String(br.id) === String(emp.branchId));
                const statusInfo = getEmployeeRosterStatusInfo(emp, selectedBranch);
                const mbHealth = multiBranchIsolationMap.get(String(emp.id));

                return (
                  <tr key={emp.id}>
                    <td style={{ fontWeight: '700' }}>{emp.code}</td>
                    <td style={{ fontWeight: '800' }}>{getEmpDisplayName(emp)}</td>
                    <td>{b?.name || 'المركز الرئيسي'}</td>
                    <td>{emp.jobTitle}</td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                        {statusInfo.badge}
                        {mbHealth && mbHealth.isMultiBranch && (
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 800,
                              padding: '2px 7px',
                              borderRadius: '6px',
                              background: mbHealth.missingBranchIds.length === 0 ? '#ecfdf5' : '#fffbeb',
                              color: mbHealth.missingBranchIds.length === 0 ? '#047857' : '#b45309',
                              border: `1px solid ${mbHealth.missingBranchIds.length === 0 ? '#86efac' : '#fcd34d'}`
                            }}
                          >
                            {mbHealth.missingBranchIds.length === 0
                              ? `✅ معزول (${mbHealth.dedicatedCount}/${mbHealth.totalBranches} فروع)`
                              : `⚠️ يحتاج عزل (${mbHealth.dedicatedCount}/${mbHealth.totalBranches} فروع)`}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        <button
                          className="btn btn-start"
                          style={{ padding: '4px 10px', fontSize: '12px' }}
                          onClick={() => setSelectedRosterEmp(emp)}
                          title="معاينة الجدول الشهري"
                        >
                          👁️ معاينة
                        </button>
                        <button
                          type="button"
                          style={{
                            padding: '4px 10px',
                            fontSize: '12px',
                            background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            cursor: 'pointer'
                          }}
                          onClick={() => setRosterModalConfig({ isOpen: true, employee: emp })}
                          title="تعيين أو تعديل الجدول الشهري لهذا الموظف"
                        >
                          ✏️ تعيين / تعديل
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

      {/* Roster Preview Modal */}
      {selectedRosterEmp && (
        <RosterPreviewModal
          employee={selectedRosterEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          selectedMonth={selectedMonth}
          onClose={() => setSelectedRosterEmp(null)}
        />
      )}

      {/* Employee Roster Edit / Assignment Modal */}
      {rosterModalConfig.isOpen && (
        <EmployeeRosterEditModal
          isOpen={rosterModalConfig.isOpen}
          onClose={() => setRosterModalConfig({ isOpen: false, employee: null })}
          employee={rosterModalConfig.employee}
          employees={state.employees || []}
          branchId={selectedBranch || rosterModalConfig.employee?.branchId}
          branchName={branches.find(b => String(b.id) === String(selectedBranch || rosterModalConfig.employee?.branchId))?.name}
          selectedMonth={selectedMonth}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          isBranchManager={false}
        />
      )}
    </div>
  );
}
