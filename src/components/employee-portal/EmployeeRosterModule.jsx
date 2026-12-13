import React, { useState, useEffect, useRef, useMemo } from 'react';
import { notifyAdminOnNewRequest } from '../../utils/gmailService';
import { shouldRouteDirectToAdmin, isBranchWithoutManager } from '../../utils/jobsHelper';
import { getEmployeeDaySchedule, getResolvedEmployeeRoster, normalizeSchedule, normalizeDateStr } from '../../utils/rosterEngine';
import { resolveEffectiveBranchHireDate } from '../../utils/wagePolicyHelper';
import { getCycleDateRange } from '../../utils/periodEngine';
import PendingRosterModal from './PendingRosterModal';

// Arabic weekday names mapped to JS getDay() index (0=Sunday)
const WEEKDAY_AR_MAP = {
  'الأحد': 0,
  'الاثنين': 1,
  'الثلاثاء': 2,
  'الأربعاء': 3,
  'الخميس': 4,
  'الجمعة': 5,
  'السبت': 6
};

const daysOfWeek = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

export const DEFAULT_SCHEDULE = {
  'السبت': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الأحد': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الاثنين': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الثلاثاء': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الأربعاء': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الخميس': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الجمعة': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' }
};

export const BLANK_SCHEDULE = {
  'السبت': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الأحد': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الاثنين': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الثلاثاء': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الأربعاء': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الخميس': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' },
  'الجمعة': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' }
};

function getDayScheduleFromSchedule(schedule, dateStr, arDayName) {
  if (!schedule || typeof schedule !== 'object') return null;
  
  if (schedule[dateStr]) return schedule[dateStr];
  if (schedule[arDayName]) return schedule[arDayName];

  const normAr = arDayName.replace(/[\u0625\u0623\u0622]/g, 'ا');
  for (const [k, v] of Object.entries(schedule)) {
    if (k.replace(/[\u0625\u0623\u0622]/g, 'ا') === normAr) {
      return v;
    }
  }

  const enDays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const jsDay = new Date(dateStr).getDay();
  const enDay = enDays[jsDay];
  if (enDay && schedule[enDay]) return schedule[enDay];

  return null;
}

/**
 * Build a list of all days in the given month with their weekday name and whether it's off
 * based on the weekly schedule template or dynamic swap resolution.
 * Includes absolute governance lock for pre-hire dates.
 */
function buildMonthCalendar(selectedMonth, schedule, fromDate, toDate, empId = null, state = null, targetBranchId = null, hireDate = null) {
  const result = [];
  const hasApprovedSchedule = Boolean(schedule && typeof schedule === 'object' && Object.keys(schedule).length > 0);

  if (fromDate && toDate) {
    let current = new Date(fromDate);
    const end = new Date(toDate);
    if (!isNaN(current) && !isNaN(end) && current <= end) {
      while (current <= end) {
        const y = current.getFullYear();
        const m = current.getMonth() + 1;
        const d = current.getDate();
        const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const jsDay = current.getDay();
        const arDayName = Object.keys(WEEKDAY_AR_MAP).find(k => WEEKDAY_AR_MAP[k] === jsDay) || '';
        const isPreHire = Boolean(hireDate && dateStr < hireDate);
        
        let daySchedule = null;
        if (isPreHire) {
          daySchedule = {
            type: 'off',
            isOff: true,
            isPreHire: true,
            hours: 0,
            start: '',
            end: '',
            label: `خارج نطاق التعاقد (تاريخ التعيين: ${hireDate})`
          };
        } else {
          if (hasApprovedSchedule) {
            daySchedule = getDayScheduleFromSchedule(schedule, dateStr, arDayName);
          }
          if (empId && state) {
            const dynamicSchedule = getEmployeeDaySchedule(empId, dateStr, state, targetBranchId);
            if (dynamicSchedule) {
              if (targetBranchId) {
                daySchedule = dynamicSchedule;
              } else if (!daySchedule) {
                daySchedule = dynamicSchedule;
              }
            }
          }
        }

        result.push({ date: dateStr, day: d, arDayName, daySchedule, isPreHire });
        current.setDate(current.getDate() + 1);
      }
      return result;
    }
  }

  if (!selectedMonth) return [];
  const [y, m] = selectedMonth.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const jsDay = new Date(dateStr).getDay(); // 0=Sun..6=Sat
    const arDayName = Object.keys(WEEKDAY_AR_MAP).find(k => WEEKDAY_AR_MAP[k] === jsDay) || '';
    const isPreHire = Boolean(hireDate && dateStr < hireDate);
    
    let daySchedule = null;
    if (isPreHire) {
      daySchedule = {
        type: 'off',
        isOff: true,
        isPreHire: true,
        hours: 0,
        start: '',
        end: '',
        label: `خارج نطاق التعاقد (تاريخ التعيين: ${hireDate})`
      };
    } else {
      if (hasApprovedSchedule) {
        daySchedule = getDayScheduleFromSchedule(schedule, dateStr, arDayName);
      }
      if (empId && state) {
        const dynamicSchedule = getEmployeeDaySchedule(empId, dateStr, state, targetBranchId);
        if (dynamicSchedule) {
          if (targetBranchId) {
            daySchedule = dynamicSchedule;
          } else if (!daySchedule) {
            daySchedule = dynamicSchedule;
          }
        }
      }
    }

    result.push({ date: dateStr, day: d, arDayName, daySchedule, isPreHire });
  }
  return result;
}

export { normalizeSchedule };

export { getResolvedEmployeeRoster };

export default function EmployeeRosterModule({
  emp,
  state,
  setState,
  saveState,
  showToast,
  selectedMonth,
  selectedBranchId,
  autoOpenRosterModal,
  setAutoOpenRosterModal,
  autoOpenPendingRosterModal,
  setAutoOpenPendingRosterModal
}) {
  const isMultiBranch = emp.branchesDetails && emp.branchesDetails.length > 1;
  const primaryBranch = emp.branchesDetails?.[0]?.branchId || emp.branchId || '';

  // 🛡️ فحص وتدقيق تاريخ التعيين الرسمي للموظف
  const rawHireDate = emp?.hireDate || emp?.hiring_date || emp?.contractStartDate;
  const hireDate = rawHireDate ? normalizeDateStr(rawHireDate) : '';

  const [isMobileScreen, setIsMobileScreen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 768 : false));
  useEffect(() => {
    const handleResize = () => setIsMobileScreen(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const [showRosterModal, setShowRosterModal] = useState(false);
  const [showPendingPreviewModal, setShowPendingPreviewModal] = useState(false);
  const [activePendingReq, setActivePendingReq] = useState(null);

  useEffect(() => {
    if (autoOpenRosterModal) {
      setShowRosterModal(true);
      setAutoOpenRosterModal?.(false);
    }
  }, [autoOpenRosterModal, setAutoOpenRosterModal]);

  const [viewMode, setViewMode] = useState('calendar'); // 'calendar' | 'week'
  const [activeViewBranchId, setActiveViewBranchId] = useState(isMultiBranch ? 'all' : (selectedBranchId || primaryBranch || ''));
  const [activeFormBranchId, setActiveFormBranchId] = useState(selectedBranchId || primaryBranch || '');

  useEffect(() => {
    if (selectedBranchId) {
      setActiveViewBranchId(selectedBranchId);
      setActiveFormBranchId(selectedBranchId);
    }
  }, [selectedBranchId]);

  // Admin-defined payroll cycle range for current selected month
  const cycleRange = useMemo(() => {
    return getCycleDateRange(selectedMonth, state?.orgSettings);
  }, [selectedMonth, state?.orgSettings]);

  const defaultCycleFrom = cycleRange?.startDate || `${selectedMonth}-01`;
  const defaultCycleTo = cycleRange?.endDate || (() => {
    if (!selectedMonth) return '';
    const [y, m] = selectedMonth.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    return `${selectedMonth}-${String(daysInMonth).padStart(2, '0')}`;
  })();

  // Form states
  const [scheduleInputs, setScheduleInputs] = useState(() => {
    return { ...BLANK_SCHEDULE };
  });
  const [fromDate, setFromDate] = useState(defaultCycleFrom);
  const [toDate, setToDate] = useState(defaultCycleTo);

  // Determine current active branch ID for roster lookups (supports all / specific branch)
  const curBranch = (activeViewBranchId && activeViewBranchId !== 'all')
    ? activeViewBranchId
    : (isMultiBranch ? null : (selectedBranchId || primaryBranch || null));

  // Active Approved Roster for current selected branch & month
  const currentRoster = useMemo(() => {
    const resolved = getResolvedEmployeeRoster(emp, curBranch, selectedMonth, state);
    return resolved && !resolved.isFallback ? resolved : null;
  }, [emp, curBranch, selectedMonth, state]);

  // Ref لمنع إعادة تعيين التواريخ التي يقوم الموظف بكتابتها أثناء عمل Polling أو تحديث الحالة
  const lastSyncKeyRef = useRef('');

  // Sync state ONLY when selectedBranchId, activeFormBranchId, selectedMonth, or approved roster identity actually changes
  useEffect(() => {
    const targetBranch = selectedBranchId || activeFormBranchId || primaryBranch;
    const approved = getResolvedEmployeeRoster(emp, targetBranch, selectedMonth, state);
    const syncKey = `${selectedMonth}_${targetBranch}_${approved?.id || 'none'}_${approved?.approvedAt || ''}`;

    if (lastSyncKeyRef.current !== syncKey) {
      lastSyncKeyRef.current = syncKey;

      if (approved?.schedule) {
        setScheduleInputs({ ...approved.schedule });
      } else {
        setScheduleInputs({ ...BLANK_SCHEDULE });
      }

      setFromDate(approved?.fromDate || defaultCycleFrom);
      setToDate(approved?.toDate || defaultCycleTo);
    }
  }, [selectedBranchId, activeFormBranchId, selectedMonth, primaryBranch, defaultCycleFrom, defaultCycleTo, state?.rosters, state?.requests, emp?.id, emp?.code]);

  // Pending Roster Requests for Employee
  const pendingRosterReq = (state.requests || []).find(
    (r) =>
      (String(r.employeeId) === String(emp.id) || (emp.code && String(r.employeeCode) === String(emp.code))) &&
      (['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit', 'assign_roster'].includes(r.type) || r.requestType === 'roster_update') &&
      (r.month === selectedMonth || !r.month) &&
      (r.status === 'pending' || r.status === 'pending_admin' || r.status === 'pending_branch') &&
      !r.branchApproved && !r.adminApproved &&
      (String(r.branchId || '') === String(curBranch || '') || (!r.branchId && String(primaryBranch || '') === String(curBranch || '')))
  );

  // Auto-open pending roster request modal when navigating from notification banner
  useEffect(() => {
    if (autoOpenPendingRosterModal) {
      const targetReq = pendingRosterReq || (state?.requests || []).find(
        (r) =>
          (String(r.employeeId) === String(emp.id) || (emp.code && String(r.employeeCode) === String(emp.code))) &&
          (['roster_update', 'roster_edit', 'roster_edit_request', 'schedule_edit', 'assign_roster'].includes(r.type) || r.requestType === 'roster_update') &&
          (r.month === selectedMonth || !r.month) &&
          (r.status === 'pending' || r.status === 'pending_admin' || r.status === 'pending_branch') &&
          !r.branchApproved && !r.adminApproved
      );
      if (targetReq) {
        setActivePendingReq(targetReq);
        setShowPendingPreviewModal(true);
      }
      setAutoOpenPendingRosterModal?.(false);
    }
  }, [autoOpenPendingRosterModal, setAutoOpenPendingRosterModal, pendingRosterReq, state?.requests, emp, selectedMonth]);

  // The active schedule to display (STRICTLY ONLY if approved roster exists)
  const activeSchedule = currentRoster?.schedule || null;

  // Build full month calendar with swap integration and hireDate check
  const monthCalendar = buildMonthCalendar(
    selectedMonth,
    activeSchedule,
    currentRoster?.fromDate || fromDate,
    currentRoster?.toDate || toDate,
    emp?.id,
    state,
    curBranch,
    hireDate
  );

  // Stats (Only count when actual scheduled shift exists, excluding pre-hire & no_shift days)
  const isNoShiftSched = (ds) => Boolean(ds && (ds.type === 'no_shift' || ds.isNoShift === true));
  const isOffSched = (ds) => Boolean(ds && !isNoShiftSched(ds) && (ds.type === 'off' || ds.isOff === true));
  const workDays = monthCalendar.filter(d => !d.isPreHire && d.daySchedule && !isOffSched(d.daySchedule) && !isNoShiftSched(d.daySchedule)).length;
  const offDays = monthCalendar.filter(d => !d.isPreHire && isOffSched(d.daySchedule)).length;

  // Handle Roster Schedule Field Change
  const handleScheduleChange = (day, field, value) => {
    setScheduleInputs((prev) => {
      const safePrev = (prev && typeof prev === 'object') ? prev : { ...BLANK_SCHEDULE };
      const cur = safePrev[day] || { type: 'shift', start: '', end: '' };
      if (field === 'type' && (value === 'off' || value === 'no_shift')) {
        return {
          ...safePrev,
          [day]: { ...cur, type: value, isOff: value === 'off', isNoShift: value === 'no_shift', start: '', end: '' }
        };
      }
      return {
        ...safePrev,
        [day]: { ...cur, [field]: value, ...(field === 'type' ? { isOff: false, isNoShift: false } : {}) }
      };
    });
  };

  // Submit Roster for Approval
  const handleSubmitRoster = async (e) => {
    e.preventDefault();

    if (pendingRosterReq) {
      showToast?.('⚠️ لا يمكن إعادة إرسال الجدول: لديك بالفعل طلب جدول شهري قيد المراجعة والاعتماد حالياً من قِبل مدير الفرع والإدارة العليا.');
      return;
    }

    const safeInputs = (scheduleInputs && typeof scheduleInputs === 'object') ? scheduleInputs : {};
    // Validation: check for incomplete shifts
    const hasIncompleteShift = Object.entries(safeInputs).some(([day, conf]) => {
      return conf?.type === 'shift' && (!conf.start || !conf.end);
    });
    if (hasIncompleteShift) {
      showToast?.('يرجى تحديد وقت بداية ونهاية الشيفت لكافة أيام العمل أو تحويلها إلى راحة أسبوعية (OFF)');
      return;
    }

    const hasAnyShift = Object.values(safeInputs).some((conf) => conf?.type === 'shift' && conf.start && conf.end);
    if (!hasAnyShift) {
      showToast?.('يرجى تحديد وردية عمل واحدة على الأقل في الأسبوع قبل تقديم الجدول');
      return;
    }

    // التحقق الصارم من وقوع نطاق الجدول ضمن دورة الشهر السارية
    if (cycleRange?.startDate && (fromDate < cycleRange.startDate || fromDate > cycleRange.endDate)) {
      showToast?.(`⚠️ تاريخ بداية الجدول (${fromDate}) يقع خارج نطاق دورة الشهر (${cycleRange.startDate} إلى ${cycleRange.endDate}).`);
      return;
    }
    if (cycleRange?.endDate && (toDate < cycleRange.startDate || toDate > cycleRange.endDate)) {
      showToast?.(`⚠️ تاريخ نهاية الجدول (${toDate}) يقع خارج نطاق دورة الشهر (${cycleRange.startDate} إلى ${cycleRange.endDate}).`);
      return;
    }

    const targetBranch = activeFormBranchId || selectedBranchId || primaryBranch;

    const noBranchMgr = isBranchWithoutManager(targetBranch, state);
    const isDirectAdmin = noBranchMgr || shouldRouteDirectToAdmin(emp, targetBranch, state, { type: 'roster_update' });
    const targetApproval = isDirectAdmin ? 'admin_only' : 'branch_and_admin';

    const newRosterReq = {
      id: 'roster_req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: targetBranch,
      type: 'roster_update',
      month: selectedMonth,
      fromDate,
      toDate,
      schedule: scheduleInputs,
      targetApproval,
      isDirectToAdmin: isDirectAdmin,
      branchNotRequired: isDirectAdmin,
      managerStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : 'pending'),
      branchApprovalStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : undefined),
      managerComment: noBranchMgr ? 'الفرع بدون مدير' : undefined,
      branchApprovalNote: noBranchMgr ? 'الفرع بدون مدير' : undefined,
      status: 'pending',
      createdAt: new Date().toISOString()
    };

    const updatedRequests = [newRosterReq, ...(state.requests || [])];
    const updatedState = { ...state, requests: updatedRequests };

    // Instant Optimistic UI Update (No lagging or waiting)
    setState(updatedState);
    setShowRosterModal(false);
    showToast(noBranchMgr ? 'تم إرسال جدول الشيفتات الشهري للإدارة العليا مباشرة (الفرع بدون مدير) 📅' : isDirectAdmin ? 'تم إرسال جدول الشيفتات الشهري للاعتماد من الإدارة العليا مباشرة 📅' : 'تم إرسال جدول الشيفتات الشهري للاعتماد من مدير الفرع والإدارة العليا 📅');

    // Asynchronous background persistence and notifications
    try {
      if (saveState) await saveState(updatedState);
      notifyAdminOnNewRequest({ state: updatedState, newRequest: newRosterReq, empName: emp.name });
    } catch (err) {
      console.warn('Background sync on submit roster:', err);
    }
  };

  // Render Roster Builder Modal Component
  const renderRosterModal = () => {
    const targetBranchId = activeFormBranchId || selectedBranchId || emp.branchId;

    if (pendingRosterReq) {
      return (
        <div
          className="card settings-card fade-in"
          style={{ padding: '24px', background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)', border: '1.5px solid #f59e0b', margin: '16px 0 20px', borderRadius: '14px', boxShadow: '0 4px 14px rgba(245, 158, 11, 0.12)' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px' }}>
            <span style={{ fontSize: '32px' }}>🔒</span>
            <div>
              <h4 style={{ margin: 0, fontSize: '16px', color: '#92400e', fontWeight: 900 }}>
                الجدول الشهري قيد المراجعة والاعتماد حالياً
              </h4>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#b45309' }}>
                لقد تم إرسال جدولك بنجاح وهو الآن بانتظار استكمال الموافقة المزدوجة من <strong>مدير الفرع والإدارة العليا</strong>. يمنع النظام إرسال جدول جديد لنفس الشهر لحين البت في هذا الطلب.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', marginTop: '16px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-start"
              style={{ background: '#0284c7', borderColor: '#0284c7', color: '#fff', fontSize: '13px', padding: '8px 18px', fontWeight: 800 }}
              onClick={() => {
                setActivePendingReq(pendingRosterReq);
                setShowPendingPreviewModal(true);
                setShowRosterModal(false);
              }}
            >
              📋 عرض تفاصيل الجدول المرسل ومراحل الاعتماد 👁️
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: '13px', padding: '8px 16px', border: '1px solid #d97706', color: '#92400e' }}
              onClick={() => setShowRosterModal(false)}
            >
              إغلاق
            </button>
          </div>
        </div>
      );
    }
    return (
      <form
        onSubmit={handleSubmitRoster}
        className="card settings-card fade-in"
        style={{ padding: '18px', background: 'var(--surface-muted)', border: '1px solid var(--primary-tint)', margin: '16px 0 20px' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '15.5px', color: 'var(--primary)', fontWeight: 800 }}>
              ⚙️ إعداد وتصميم جدول الشيفتات الشهري ({selectedMonth})
            </h4>
            <p style={{ fontSize: '12.5px', color: 'var(--muted)', margin: '4px 0 0' }}>
              حدد أوقات الورديات والراحات الأسبوعية بحرية كاملة، وسيُرسل للاعتماد المزدوج من <strong>مدير الفرع والإدارة العليا</strong>.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: '12px', padding: '4px 10px', border: '1px solid var(--border)', background: 'var(--surface)' }}
              onClick={() => {
                const std = {};
                daysOfWeek.forEach((d) => {
                  if (d === 'الجمعة') {
                    std[d] = { type: 'off', start: '', end: '' };
                  } else {
                    std[d] = { type: 'shift', start: '08:00', end: '16:00' };
                  }
                });
                setScheduleInputs(std);
              }}
            >
              ⚡ تطبيق دوام قياسي (8 ص - 4 م)
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ fontSize: '12px', padding: '4px 10px', border: '1px solid var(--border)', background: 'var(--surface)' }}
              onClick={() => {
                const empty = {};
                daysOfWeek.forEach((d) => {
                  empty[d] = { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '' };
                });
                setScheduleInputs(empty);
              }}
            >
              🧹 تفريغ جميع الأيام
            </button>
            {isMultiBranch && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <label style={{ fontSize: '12px', fontWeight: 'bold' }}>الفرع:</label>
                <select
                  value={targetBranchId}
                  onChange={(e) => setActiveFormBranchId(e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }}
                >
                  {emp.branchesDetails.map((bd) => {
                    const bObj = (state.branches || []).find((b) => b.id === bd.branchId);
                    return (
                      <option key={bd.branchId} value={bd.branchId}>
                        {bObj ? bObj.name : `فرع ${bd.branchId}`}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', marginBottom: '16px' }}>
          <div className="field">
            <label>يبدأ من تاريخ</label>
            <input
              type="date"
              value={fromDate}
              min={cycleRange?.startDate}
              max={cycleRange?.endDate}
              onChange={(e) => setFromDate(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label>ينتهي في تاريخ</label>
            <input
              type="date"
              value={toDate}
              min={fromDate || cycleRange?.startDate}
              max={cycleRange?.endDate}
              onChange={(e) => setToDate(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="table-responsive">
          <table>
            <thead>
              <tr>
                <th>اليوم</th>
                <th>نوع اليوم</th>
                <th>بداية الشيفت</th>
                <th>نهاية الشيفت</th>
              </tr>
            </thead>
            <tbody>
              {daysOfWeek.map((day) => {
                const safeInputs = (scheduleInputs && typeof scheduleInputs === 'object') ? scheduleInputs : {};
                const dayConfig = safeInputs[day] || { type: 'no_shift', start: '', end: '' };
                return (
                  <tr key={day}>
                    <td style={{ fontWeight: 'bold' }}>{day}</td>
                    <td>
                      <select
                        value={dayConfig.type || 'shift'}
                        onChange={(e) => handleScheduleChange(day, 'type', e.target.value)}
                        style={{ padding: '4px 8px', borderRadius: '6px' }}
                      >
                        <option value="shift">وردية عمل (Shift)</option>
                        <option value="off">راحة أسبوعية (OFF)</option>
                        <option value="no_shift">⏸️ ليس له وردية</option>
                      </select>
                    </td>
                    <td>
                      {dayConfig.type === 'shift' ? (
                        <input
                          type="time"
                          value={dayConfig.start || ''}
                          onChange={(e) => handleScheduleChange(day, 'start', e.target.value)}
                          placeholder="08:00"
                          required
                        />
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>—</span>
                      )}
                    </td>
                    <td>
                      {dayConfig.type === 'shift' ? (
                        <input
                          type="time"
                          value={dayConfig.end || ''}
                          onChange={(e) => handleScheduleChange(day, 'end', e.target.value)}
                          placeholder="16:00"
                          required
                        />
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {(() => {
          const targetB = selectedBranchId || activeFormBranchId || primaryBranch;
          const bdMatch = Array.isArray(emp?.branchesDetails)
            ? emp.branchesDetails.find((bd) => bd && String(bd.branchId || bd.id) === String(targetB))
            : null;
          const profileDailyH = parseFloat(bdMatch?.workHoursPerDay || emp?.workHoursPerDay || emp?.workHours || 8) || 8;
          const mismatchedDays = daysOfWeek.filter((d) => {
            const dc = scheduleInputs?.[d];
            if (!dc || dc.type !== 'shift' || !dc.start || !dc.end) return false;
            const [sH, sM] = dc.start.split(':').map(Number);
            const [eH, eM] = dc.end.split(':').map(Number);
            if (isNaN(sH) || isNaN(eH)) return false;
            let mins = (eH * 60 + (eM || 0)) - (sH * 60 + (sM || 0));
            if (mins <= 0) mins += 24 * 60;
            const hrs = Math.round((mins / 60) * 100) / 100;
            return Math.abs(hrs - profileDailyH) >= 0.25;
          });
          if (mismatchedDays.length === 0) return null;
          return (
            <div style={{
              marginTop: '10px',
              padding: '8px 12px',
              borderRadius: '8px',
              background: '#fffbeb',
              border: '1px solid #f59e0b',
              color: '#92400e',
              fontSize: '12px',
              fontWeight: 700
            }}>
              ⚠️ تنبيه استرشادي: ساعات العمل اليومية المسجلة في ملفك لهذا الفرع ({profileDailyH} ساعات) تختلف عن بعض الورديات المدخلة ({mismatchedDays.join('، ')}) — لا يمنع الحفظ أو الإرسال.
            </div>
          );
        })()}

        <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
          <button type="button" className="btn btn-ghost" onClick={() => setShowRosterModal(false)}>إلغاء</button>
          <button type="submit" className="btn btn-start">💾 حفظ وإرسال الـ Roster للاعتماد</button>
        </div>
      </form>
    );
  };

  // الموظف الذي ليس له جدول شهري (مواعيد متغيرة)
  if (emp?.noMonthlySchedule) {
    return (
      <div className="card ep-tab-content fade-in" style={{ padding: '32px 24px', textAlign: 'center' }}>
        <div style={{ fontSize: '46px', marginBottom: '12px' }}>⏱️</div>
        <h3 style={{ margin: '0 0 10px 0', color: '#5b21b6', fontWeight: 800 }}>
          أنت مسجل بنظام العمل بمواعيد متغيرة (ليس له جدول شهري)
        </h3>
        <p style={{ color: 'var(--muted)', fontSize: '14px', maxWidth: '640px', margin: '0 auto 16px auto', lineHeight: '1.7' }}>
          حسابك معفى من إعداد أو إرسال الجداول الشهرية، ولا تطبق عليك لائحة التأخيرات أو المواعيد المقيدة أو الساعات الإضافية. يتم احتساب مستحقاتك وأجرك مباشرة بناءً على عدد الساعات الفعلية المقضية وفق بصمة الحضور والانصراف.
        </p>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', background: '#f5f3ff', border: '1px solid #c4b5fd', color: '#6d28d9', padding: '10px 20px', borderRadius: '14px', fontSize: '13.5px', fontWeight: 'bold' }}>
          <span>🛋️ أيام راحتك الأسبوعية المحددة:</span>
          <span>{Array.isArray(emp.weeklyRestDays) && emp.weeklyRestDays.length > 0 ? emp.weeklyRestDays.join('، ') : 'الجمعة'}</span>
        </div>
      </div>
    );
  }

  // Multi-branch render when all branches are selected (!selectedBranchId)
  if (isMultiBranch && !selectedBranchId) {
    return (
      <div className="card ep-tab-content fade-in">
        <div className="ep-section-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '26px' }}>📅</span>
            <div>
              <h3 style={{ margin: 0 }}>الجدول الشهري لكل فرع على حدة</h3>
              <p style={{ margin: '2px 0 0', color: 'var(--muted)', fontSize: '0.88rem' }}>
                عرض الجداول الشفتية المعتمدة لشهر {selectedMonth} لكافة الفروع المسجل بها الموظف
              </p>
            </div>
          </div>
          <button
            className="btn btn-start"
            onClick={() => setShowRosterModal(!showRosterModal)}
            style={{ fontSize: '13px', padding: '6px 14px' }}
          >
            {showRosterModal ? '✕ إغلاق النموذج' : '✏️ إنشاء / تعديل Roster لفرع...'}
          </button>
        </div>

        {/* Side-by-Side Dual Branch Roster Comparison Header Card */}
        <div style={{
          background: 'linear-gradient(135deg, #0f766e 0%, #115e59 100%)',
          borderRadius: '16px',
          padding: '20px 24px',
          color: '#ffffff',
          boxShadow: '0 4px 16px rgba(15, 118, 110, 0.2)',
          marginTop: '16px',
          marginBottom: '20px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', borderBottom: '1px solid rgba(255,255,255,0.2)', paddingBottom: '12px', marginBottom: '14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '26px' }}>⚖️</span>
              <div>
                <h4 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: '#ffffff' }}>
                  المقارنة المزدوجة لجداول الشيفتات والـ Roster بين الفروع — لشهر {selectedMonth}
                </h4>
                <span style={{ fontSize: '12px', opacity: 0.9 }}>
                  مقارنة ساعات الدوام المقررة، وأيام العمل والراحات، وحالة الاعتماد بكل فرع
                </span>
              </div>
            </div>
            <span style={{
              background: 'rgba(255,255,255,0.2)',
              padding: '6px 14px',
              borderRadius: '99px',
              fontSize: '12.5px',
              fontWeight: 800
            }}>
              {emp.branchesDetails.length} فروع مجدولة
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px' }}>
            {emp.branchesDetails.map((bd) => {
              const bId = bd.branchId;
              const branchObj = (state.branches || []).find((b) => String(b.id) === String(bId) || b.name === bId);
              const bName = branchObj ? branchObj.name : `فرع ${bId}`;
              const bRoster = getResolvedEmployeeRoster(emp, bId, selectedMonth, state);
              const bSchedule = bRoster?.schedule || null;
              const bHireDate = resolveEffectiveBranchHireDate(emp, bd || bId) || hireDate;
              const bCalendar = buildMonthCalendar(selectedMonth, bSchedule, bRoster?.fromDate || fromDate, bRoster?.toDate || toDate, emp?.id, state, bId, bHireDate);
              const bWorkDays = bCalendar.filter((d) => !d.isPreHire && d.daySchedule && !isOffSched(d.daySchedule) && !isNoShiftSched(d.daySchedule)).length;
              const bOffDays = bCalendar.filter((d) => !d.isPreHire && isOffSched(d.daySchedule)).length;
              const bDailyHours = bd.workHoursPerDay || 8;
              const bTotalTargetHours = bWorkDays * bDailyHours;

              return (
                <div key={bId} style={{ background: 'rgba(255,255,255,0.12)', borderRadius: '12px', padding: '14px 18px', border: '1px solid rgba(255,255,255,0.15)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <span style={{ fontWeight: 900, fontSize: '15px' }}>📍 {bName}</span>
                    <span style={{
                      background: bRoster?.status === 'approved' ? '#dcfce7' : 'rgba(255,255,255,0.2)',
                      color: bRoster?.status === 'approved' ? '#166534' : '#ffffff',
                      padding: '2px 10px',
                      borderRadius: '99px',
                      fontSize: '11.5px',
                      fontWeight: 800
                    }}>
                      {bRoster?.status === 'approved' ? '🟢 معتمد' : '⚠️ غير محدد'}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', textAlign: 'center', fontSize: '12px' }}>
                    <div style={{ background: 'rgba(255,255,255,0.15)', padding: '6px 4px', borderRadius: '8px' }}>
                      <div style={{ opacity: 0.85, fontSize: '10.5px' }}>أيام العمل</div>
                      <div style={{ fontSize: '15px', fontWeight: 900, marginTop: '2px' }}>{bWorkDays} يوم</div>
                    </div>
                    <div style={{ background: 'rgba(255,255,255,0.15)', padding: '6px 4px', borderRadius: '8px' }}>
                      <div style={{ opacity: 0.85, fontSize: '10.5px' }}>أيام الراحة</div>
                      <div style={{ fontSize: '15px', fontWeight: 900, marginTop: '2px' }}>{bOffDays} يوم</div>
                    </div>
                    <div style={{ background: 'rgba(255,255,255,0.15)', padding: '6px 4px', borderRadius: '8px' }}>
                      <div style={{ opacity: 0.85, fontSize: '10.5px' }}>الساعات المقررة</div>
                      <div style={{ fontSize: '15px', fontWeight: 900, marginTop: '2px' }}>{bTotalTargetHours} س</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {showRosterModal && renderRosterModal()}

        {emp.branchesDetails.map((bd) => {
          const bId = bd.branchId;
          const branchObj = (state.branches || []).find((b) => String(b.id) === String(bId) || b.name === bId);
          const bName = branchObj ? branchObj.name : `فرع ${bId}`;

          const bRoster = getResolvedEmployeeRoster(emp, bId, selectedMonth, state);
          const bPendingReq = (state?.requests || []).find(
            (r) =>
              (String(r.employeeId) === String(emp.id) || (emp.code && String(r.employeeCode) === String(emp.code))) &&
              (r.type === 'roster_update' || r.type === 'roster_edit' || r.type === 'roster_edit_request') &&
              (r.month === selectedMonth || !r.month) &&
              (r.status === 'pending' || r.status === 'pending_admin' || r.status === 'pending_branch') &&
              String(r.branchId || '') === String(bId)
          );

          const bSchedule = bRoster?.schedule || null;
          const bHireDate = resolveEffectiveBranchHireDate(emp, bd || bId) || hireDate;
          const bCalendar = buildMonthCalendar(selectedMonth, bSchedule, bRoster?.fromDate || fromDate, bRoster?.toDate || toDate, emp?.id, state, bId, bHireDate);
          const bWorkDays = bCalendar.filter(d => !d.isPreHire && d.daySchedule && !isOffSched(d.daySchedule) && !isNoShiftSched(d.daySchedule)).length;
          const bOffDays = bCalendar.filter(d => !d.isPreHire && isOffSched(d.daySchedule)).length;

          return (
            <div key={bId} style={{ marginTop: '20px', padding: '16px', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <h4 style={{ margin: 0, color: 'var(--primary-dark)', fontSize: '16px' }}>
                    🏢 جدول فرع: {bName}
                  </h4>
                  <span className={`badge ${bRoster?.status === 'approved' ? 'badge-success' : 'badge-warning'}`} style={{ fontSize: '11.5px' }}>
                    {bRoster?.status === 'approved' ? '🟢 معتمد' : '⚠️ غير معتمد (لم يحدد جدول)'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  {bRoster?.status === 'approved' ? (
                    <span className="badge info">أيام عمل: {bWorkDays} | أيام راحة: {bOffDays}</span>
                  ) : (
                    <span className="badge secondary">بانتظار إنشاء واعتماد الجدول</span>
                  )}
                  <button
                    className="btn btn-start"
                    style={{ fontSize: '12px', padding: '4px 10px' }}
                    onClick={() => {
                      setActiveFormBranchId(bId);
                      setShowRosterModal(true);
                    }}
                  >
                    ✏️ إنشاء / تعديل Roster فرع: {bName}
                  </button>
                </div>
              </div>

              {bPendingReq && (
                <div style={{
                  padding: '10px 14px',
                  background: 'linear-gradient(135deg, #fefce8, #fef9c3)',
                  border: '1px solid #facc15',
                  borderRadius: '8px',
                  marginBottom: '12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px'
                }}>
                  <span style={{ fontSize: '12.5px', color: '#854d0e', fontWeight: 'bold' }}>
                    ⏳ يوجد طلب جدول مرسل لهذا الفرع قيد الاعتماد والمراجعة
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setActivePendingReq(bPendingReq);
                      setShowPendingPreviewModal(true);
                    }}
                    style={{ fontSize: '12px', padding: '5px 12px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer' }}
                  >
                    📋 عرض تفاصيل الجدول والطلب المرسل 👁️
                  </button>
                </div>
              )}

              {!bSchedule && !bPendingReq && (
                <div style={{ padding: '10px 14px', background: '#fffbeb', border: '1px dashed #fde68a', borderRadius: '8px', marginBottom: '12px', fontSize: '12.5px', color: '#92400e' }}>
                  ⚠️ لم يتم اعتماد جدول تشغيلي لهذا الفرع في شهر ({selectedMonth}) حتى الآن.
                </div>
              )}

              {isMobileScreen ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {bCalendar.map(({ date, day, arDayName, daySchedule }) => {
                    if (daySchedule?.isPreHire) {
                      return (
                        <div
                          key={date}
                          style={{
                            background: '#f8fafc',
                            border: '1px dashed #cbd5e1',
                            borderRadius: '12px',
                            padding: '12px 14px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            opacity: 0.85
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <span style={{
                              padding: '4px 10px',
                              borderRadius: '8px',
                              fontSize: '12px',
                              background: '#e2e8f0',
                              color: '#64748b',
                              fontWeight: 700
                            }}>
                              {arDayName}
                            </span>
                            <div>
                              <div style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--text)' }}>{date}</div>
                              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>قبل تاريخ التعيين الرسمي</div>
                            </div>
                          </div>
                          <div>
                            <span style={{
                              padding: '4px 10px',
                              borderRadius: '20px',
                              fontSize: '11px',
                              background: '#e0f2fe',
                              color: '#0369a1',
                              fontWeight: 800,
                              border: '1px solid #bae6fd'
                            }}>
                              🔒 خارج نطاق التعاقد
                            </span>
                          </div>
                        </div>
                      );
                    }
                    const isNoShift = isNoShiftSched(daySchedule);
                    const isOff = !isNoShift && isOffSched(daySchedule);
                    const isNonWork = isOff || isNoShift;
                    const isSwapped = daySchedule?.isSwapped;
                    const isUnset = !daySchedule;
                    return (
                      <div
                        key={date}
                        style={{
                          background: isSwapped ? 'rgba(245, 158, 11, 0.08)' : (isNonWork ? 'var(--surface-muted)' : (isUnset ? 'rgba(241,245,249,0.6)' : 'var(--surface)')),
                          border: isSwapped ? '1px solid #f59e0b' : (isNonWork ? '1px dashed var(--border)' : (isUnset ? '1px dashed #cbd5e1' : '1px solid var(--border)')),
                          borderRadius: '12px',
                          padding: '12px 14px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          boxShadow: (isNonWork || isUnset) ? 'none' : '0 1px 3px rgba(0,0,0,0.04)',
                          opacity: (isNonWork && !isSwapped) ? 0.8 : (isUnset ? 0.75 : 1)
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <span style={{
                            padding: '4px 10px',
                            borderRadius: '8px',
                            fontSize: '12px',
                            background: isSwapped ? '#fef3c7' : (isNonWork ? 'var(--surface)' : (isUnset ? '#f1f5f9' : 'var(--primary-tint)')),
                            color: isSwapped ? '#b45309' : (isNonWork ? 'var(--muted)' : (isUnset ? '#64748b' : 'var(--primary-dark)')),
                            fontWeight: 700
                          }}>
                            {arDayName}
                          </span>
                          <div>
                            <div style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--text)' }}>{date}</div>
                            <div style={{ fontSize: '11.5px', color: isSwapped ? '#b45309' : 'var(--muted)', marginTop: '2px' }}>
                              {isSwapped ? (daySchedule.swapNote || '🔄 شيفت متبدل معتمد') : `اليوم ${day} من الشهر`}
                            </div>
                          </div>
                        </div>
                        <div style={{ textAlign: 'left' }}>
                          {isUnset ? (
                            <span className="badge secondary" style={{ fontSize: '11.5px', color: '#64748b' }}>💤 — لم يُحدد شيفت بعد</span>
                          ) : isNoShift ? (
                            <span className="badge secondary" style={{ fontSize: '11.5px', color: '#475569' }}>⏸️ ليس له وردية</span>
                          ) : isOff ? (
                            isSwapped ? (
                              <div style={{ textAlign: 'left' }}>
                                <span className="badge warning" style={{ fontSize: '11.5px', marginBottom: '2px', display: 'inline-block' }}>🔄 💤 راحة متبدلة</span>
                                <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                                  قبل: {daySchedule.prevType === 'no_shift' ? '⏸️ بدون وردية' : daySchedule.prevType === 'off' ? 'راحة' : `وردية (${daySchedule.prevStart}-${daySchedule.prevEnd})`}
                                </div>
                              </div>
                            ) : (
                              <span className="badge secondary" style={{ fontSize: '11.5px' }}>💤 راحة (OFF)</span>
                            )
                          ) : (
                            <div style={{ textAlign: 'left' }}>
                              <span className={`badge ${isSwapped ? 'warning' : 'success'}`} style={{ fontSize: '11px', display: 'inline-block', marginBottom: '3px' }}>
                                {isSwapped ? '🔄 وردية متبدلة' : '⏰ وردية عمل'}
                              </span>
                              <div style={{ fontSize: '12.5px', fontWeight: 800, color: isSwapped ? '#b45309' : 'var(--primary-dark)' }}>
                                {daySchedule?.start} – {daySchedule?.end}
                              </div>
                              {isSwapped && (
                                <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                  قبل: {daySchedule.prevType === 'off' ? '🔴 راحة' : `(${daySchedule.prevStart}-${daySchedule.prevEnd})`}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="table-responsive">
                  <table>
                    <thead>
                      <tr>
                        <th>التاريخ</th>
                        <th>اليوم</th>
                        <th>نوع اليوم</th>
                        <th>أوقات الشيفت</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bCalendar.map(({ date, day: _day, arDayName, daySchedule }) => {
                        if (daySchedule?.isPreHire) {
                          return (
                            <tr key={date} style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', opacity: 0.85 }}>
                              <td style={{ fontWeight: 600 }}>{date}</td>
                              <td>
                                <span style={{ padding: '2px 8px', borderRadius: '99px', fontSize: '12px', background: '#e2e8f0', color: '#64748b', fontWeight: 600 }}>
                                  {arDayName}
                                </span>
                              </td>
                              <td colSpan={2} style={{ textAlign: 'center' }}>
                                <span style={{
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
                                }}>
                                  🔒 خارج نطاق التعاقد (تاريخ التعيين الرسمي: {hireDate})
                                </span>
                              </td>
                            </tr>
                          );
                        }
                        const isNoShift = isNoShiftSched(daySchedule);
                        const isOff = !isNoShift && isOffSched(daySchedule);
                        const isNonWork = isOff || isNoShift;
                        const isSwapped = daySchedule?.isSwapped;
                        const isUnset = !daySchedule;
                        return (
                          <tr key={date} style={{ background: isSwapped ? 'rgba(245, 158, 11, 0.08)' : ((isNonWork || isUnset) ? 'rgba(100,116,139,0.06)' : undefined), opacity: (isNonWork || isUnset) && !isSwapped ? 0.75 : 1 }}>
                            <td style={{ fontWeight: 600 }}>{date}</td>
                            <td>
                              <span style={{ padding: '2px 8px', borderRadius: '99px', fontSize: '12px', background: isSwapped ? '#fef3c7' : ((isNonWork || isUnset) ? 'var(--surface)' : 'var(--primary-tint)'), color: isSwapped ? '#b45309' : ((isNonWork || isUnset) ? 'var(--muted)' : 'var(--primary-dark)'), fontWeight: 600 }}>
                                {arDayName}
                              </span>
                            </td>
                            <td>
                              {isUnset ? (
                                <span className="badge secondary" style={{ fontSize: '11px', color: '#64748b' }}>💤 غير محدد</span>
                              ) : isNoShift ? (
                                <span className="badge secondary" style={{ fontSize: '11px', color: '#475569' }}>⏸️ ليس له وردية</span>
                              ) : isOff ? (
                                isSwapped ? <span className="badge warning">🔄 💤 راحة متبدلة</span> : <span className="badge secondary">💤 راحة (OFF)</span>
                              ) : (
                                isSwapped ? <span className="badge warning">🔄 وردية متبدلة</span> : <span className="badge success">⏰ وردية عمل</span>
                              )}
                            </td>
                            <td style={{ color: isSwapped ? '#b45309' : ((isNonWork || isUnset) ? 'var(--muted)' : 'var(--primary)'), fontWeight: (isNonWork || isUnset) && !isSwapped ? 400 : 600 }}>
                              {isUnset || isNoShift ? (
                                isNoShift ? '0 س (لا غياب ولا ساعات)' : '—'
                              ) : isOff ? (
                                isSwapped ? (
                                  <div>
                                    <div style={{ fontWeight: 700, color: '#b45309' }}>{daySchedule.swapNote || 'راحة متبدلة'}</div>
                                    <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                      قبل التبديل: {daySchedule.prevType === 'off' ? '🔴 راحة' : `🟢 وردية (${daySchedule.prevStart} - ${daySchedule.prevEnd})`}
                                    </div>
                                  </div>
                                ) : '—'
                              ) : (
                                <div>
                                  <div style={{ fontWeight: 800, color: isSwapped ? '#b45309' : 'inherit' }}>
                                    {daySchedule?.start} – {daySchedule?.end}
                                    {isSwapped && daySchedule.swappedWithName ? ` (بديل عن ${daySchedule.swappedWithName})` : ''}
                                  </div>
                                  {isSwapped && (
                                    <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                      قبل التبديل: {daySchedule.prevType === 'off' ? '🔴 راحة أسبوعية' : `🟢 وردية (${daySchedule.prevStart} - ${daySchedule.prevEnd})`}
                                    </div>
                                  )}
                                </div>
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
          );
        })}

        <PendingRosterModal
          isOpen={showPendingPreviewModal}
          onClose={() => {
            setShowPendingPreviewModal(false);
            setActivePendingReq(null);
          }}
          pendingReq={activePendingReq || pendingRosterReq}
          emp={emp}
          state={state}
          selectedMonth={selectedMonth}
          cycleRange={cycleRange}
        />
      </div>
    );
  }

  // Branch Name helper for single branch view
  const currentBranchObj = (state.branches || []).find(b => b.id === curBranch);
  const currentBranchName = (!curBranch || curBranch === 'all')
    ? 'كافة الفروع (الجدول الموحد الشامل)'
    : (currentBranchObj ? currentBranchObj.name : `فرع ${curBranch}`);

  return (
    <div className="card ep-tab-content fade-in">
      {/* ── Header ── */}
      <div className="ep-section-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '26px' }}>📅</span>
          <div>
            <h3 style={{ margin: 0 }}>الجدول الشهري (Monthly Roster) {isMultiBranch && `— ${currentBranchName}`}</h3>
            <p style={{ margin: '2px 0 0', color: 'var(--muted)', fontSize: '0.88rem' }}>
              الجدول المعتمد لشهر {selectedMonth} — يتطلب اعتماد مدير الفرع والإدارة العليا
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* View Toggle */}
          <div style={{ display: 'flex', gap: '4px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '8px', padding: '2px' }}>
            <button
              className={`btn ${viewMode === 'calendar' ? 'btn-start' : 'btn-ghost'}`}
              style={{ padding: '4px 12px', fontSize: '12px' }}
              onClick={() => setViewMode('calendar')}
            >
              📅 تقويم الشهر
            </button>
            <button
              className={`btn ${viewMode === 'week' ? 'btn-start' : 'btn-ghost'}`}
              style={{ padding: '4px 12px', fontSize: '12px' }}
              onClick={() => setViewMode('week')}
            >
              📋 نمط الأسبوع
            </button>
          </div>

          <button
            className="btn btn-start"
            onClick={() => {
              if (pendingRosterReq) {
                setActivePendingReq(pendingRosterReq);
                setShowPendingPreviewModal(true);
              } else {
                setShowRosterModal(!showRosterModal);
              }
            }}
            style={{
              fontSize: '13px',
              padding: '6px 14px',
              ...(pendingRosterReq ? { background: '#f59e0b', borderColor: '#d97706', color: '#fff' } : {})
            }}
            title={pendingRosterReq ? 'الجدول مرسل وقيد المراجعة والاعتماد المزدوج' : ''}
          >
            {pendingRosterReq
              ? '🔒 ⏳ الجدول قيد الاعتماد (عرض التفاصيل)'
              : (showRosterModal ? '✕ إغلاق النموذج' : (currentRoster ? '✏️ طلب تعديل على الجدول المعتمد' : '➕ إنشاء وتحديد جدول الشهر'))
            }
          </button>
        </div>
      </div>

      {/* Multi-branch selection tabs (الموظف متعدد الفروع) */}
      {isMultiBranch && (
        <div style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
          alignItems: 'center',
          margin: '14px 0 16px',
          padding: '8px 12px',
          background: 'linear-gradient(135deg, #f0fdf4, #ecfdf5)',
          border: '1.5px solid #a7f3d0',
          borderRadius: '12px'
        }}>
          <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#065f46' }}>
            🏢 استعراض جدول الفرع:
          </span>
          <button
            type="button"
            className={`btn ${(!activeViewBranchId || activeViewBranchId === 'all') ? 'btn-start' : 'btn-ghost'}`}
            style={{ padding: '5px 14px', fontSize: '12px', fontWeight: 800, borderRadius: '8px' }}
            onClick={() => setActiveViewBranchId('all')}
          >
            🌐 الجدول الموحد (كافة الفروع)
          </button>
          {emp.branchesDetails.map((bd) => {
            const bObj = (state.branches || []).find((b) => String(b.id) === String(bd.branchId));
            const bName = bObj ? bObj.name : (bd.branchName || `فرع ${bd.branchId}`);
            const isSel = activeViewBranchId === String(bd.branchId);
            return (
              <button
                key={bd.branchId}
                type="button"
                className={`btn ${isSel ? 'btn-start' : 'btn-ghost'}`}
                style={{ padding: '5px 14px', fontSize: '12px', fontWeight: 800, borderRadius: '8px' }}
                onClick={() => setActiveViewBranchId(String(bd.branchId))}
              >
                🏢 {bName}
              </button>
            );
          })}
        </div>
      )}

      {/* Pending request notice with quick view action */}
      {pendingRosterReq && (
        <div style={{
          margin: '14px 0 16px',
          padding: '12px 18px',
          background: 'linear-gradient(135deg, #fefce8, #fef9c3)',
          border: '1.5px solid #facc15',
          borderRadius: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          boxShadow: '0 2px 8px rgba(234, 179, 8, 0.15)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '24px' }}>⏳</span>
            <div>
              <div style={{ fontWeight: 800, fontSize: '14px', color: '#854d0e' }}>
                يوجد طلب تعديل جدول شهري قيد الاعتماد من مدير الفرع والإدارة العليا
              </div>
              <div style={{ fontSize: '12.5px', color: '#a16207', marginTop: '2px' }}>
                تم إرسال جدولك بنجاح وهو الآن قيد المراجعة. يمكنك الاطلاع على تفاصيل ومواعيد الشيفتات المرسلة قبل قبولها.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-start"
            onClick={() => {
              setActivePendingReq(pendingRosterReq);
              setShowPendingPreviewModal(true);
            }}
            style={{
              fontSize: '13px',
              padding: '8px 16px',
              background: '#0284c7',
              color: '#ffffff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 6px rgba(2, 132, 199, 0.25)'
            }}
          >
            📋 عرض تفاصيل الجدول والطلب المرسل 👁️
          </button>
        </div>
      )}

      {/* Roster status badge */}
      <div style={{ marginTop: '12px', display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
        {currentRoster ? (
          <span className="badge success">✅ الجدول معتمد لشهر {selectedMonth} ({currentBranchName})</span>
        ) : (
          <span className="badge warning" style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', fontWeight: 'bold' }}>
            ⚠️ لا يوجد جدول معتمد لهذا الشهر ({currentBranchName})
          </span>
        )}
        {currentRoster ? (
          <span className="badge info">🗓️ أيام عمل: {workDays} | أيام راحة: {offDays} | إجمالي أيام الدورة: {monthCalendar.length}</span>
        ) : (
          <span className="badge secondary">إجمالي أيام الدورة: {monthCalendar.length} يوم</span>
        )}
      </div>

      {/* Unapproved Roster Banner with Quick Action */}
      {!currentRoster && (
        <div style={{
          marginTop: '16px',
          padding: '16px 20px',
          borderRadius: '12px',
          background: 'linear-gradient(135deg, #fff7ed, #ffedd5)',
          border: '1.5px solid #f97316',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
          boxShadow: '0 2px 8px rgba(249, 115, 22, 0.1)'
        }}>
          <div>
            <div style={{ fontWeight: 800, fontSize: '14.5px', color: '#c2410c' }}>
              ⚠️ لم يتم اعتماد جدول تشغيلي لشهر ({selectedMonth}) حتى الآن
            </div>
            <div style={{ fontSize: '13px', color: '#9a3412', marginTop: '3px' }}>
              لا توجد شيفتات مسجلة لهذا الشهر. يرجى إعداد وتصميم جدول الشيفتات الشهري وإرساله للاعتماد المزدوج من مدير الفرع والإدارة العليا.
            </div>
          </div>
          <button
            type="button"
            className="btn btn-start"
            style={{ background: pendingRosterReq ? '#0284c7' : '#ea580c', color: '#fff', padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
            onClick={() => {
              if (pendingRosterReq) {
                setActivePendingReq(pendingRosterReq);
                setShowPendingPreviewModal(true);
              } else {
                setShowRosterModal(true);
              }
            }}
          >
            {pendingRosterReq ? '🔒 👁️ عرض تفاصيل الجدول المرسل قيد الاعتماد' : '➕ إنشاء وتحديد جدول الشهر الآن'}
          </button>
        </div>
      )}

      {/* ── Roster Builder Form ── */}
      {showRosterModal && renderRosterModal()}

      {/* ── View: Weekly Pattern ── */}
      {viewMode === 'week' && (
        <div style={{ marginTop: '20px' }}>
          <h4 style={{ margin: '0 0 12px', fontSize: '15px' }}>📋 نمط الأسبوع المعتمد ({currentBranchName})</h4>
          {!currentRoster ? (
            <div style={{ padding: '24px', textAlign: 'center', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px dashed var(--border)' }}>
              <span style={{ fontSize: '32px' }}>📅</span>
              <div style={{ fontWeight: 'bold', margin: '8px 0 4px', color: 'var(--text)' }}>
                لم يتم إعداد أو اعتماد نمط أسبوعي لهذا الشهر بعد
              </div>
              <p style={{ color: 'var(--muted)', fontSize: '13px', margin: '0 0 14px' }}>
                اضغط على زر "إنشاء / تعديل Roster الشهر" بالأعلى لاختيار وردياتك وإرسالها للاعتماد.
              </p>
              <button
                type="button"
                className="btn btn-start"
                onClick={() => setShowRosterModal(true)}
              >
                ➕ إعداد الجدول الآن
              </button>
            </div>
          ) : (
            <div className="ep-summary-grid">
              {daysOfWeek.map((day) => {
                const item = activeSchedule?.[day] || { type: 'off' };
                const isNoShift = isNoShiftSched(item);
                const isOff = !isNoShift && item?.type === 'off';
                const isNonWork = isOff || isNoShift;
                return (
                  <div
                    key={day}
                    className="ep-summary-card"
                    style={{ border: isNonWork ? '1px dashed var(--muted)' : '1px solid var(--primary-tint)' }}
                  >
                    <div className="ep-summary-icon">{isNoShift ? '⏸️' : isOff ? '💤' : '⏰'}</div>
                    <div className="ep-summary-body">
                      <div className="ep-summary-label">{day}</div>
                      <div
                        className="ep-summary-value"
                        style={{ fontSize: '15px', color: isNonWork ? 'var(--muted)' : 'var(--primary)' }}
                      >
                        {isNoShift ? 'ليس له وردية' : isOff ? 'عطلة (OFF)' : `${item.start} – ${item.end}`}
                      </div>
                      <div className="ep-summary-sub">
                        {isNoShift ? 'بدون ساعات أو غياب' : isOff ? 'يوم راحة رسمي' : 'وردية العمل المعتمدة'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── View: Full Month Calendar ── */}
      {viewMode === 'calendar' && (
        <div style={{ marginTop: '20px' }}>
          <h4 style={{ margin: '0 0 12px', fontSize: '15px' }}>
            📅 تقويم شهر {selectedMonth} — مطابق للأيام الفعلية ({currentBranchName})
          </h4>
          {isMobileScreen ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {monthCalendar.map(({ date, day, arDayName, daySchedule }) => {
                if (daySchedule?.isPreHire) {
                  return (
                    <div
                      key={date}
                      style={{
                        background: '#f8fafc',
                        border: '1px dashed #cbd5e1',
                        borderRadius: '12px',
                        padding: '12px 14px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        opacity: 0.85
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{
                          padding: '4px 10px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          background: '#e2e8f0',
                          color: '#64748b',
                          fontWeight: 700
                        }}>
                          {arDayName}
                        </span>
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--text)' }}>{date}</div>
                          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>قبل تاريخ التعيين الرسمي</div>
                        </div>
                      </div>
                      <div>
                        <span style={{
                          padding: '4px 10px',
                          borderRadius: '20px',
                          fontSize: '11px',
                          background: '#e0f2fe',
                          color: '#0369a1',
                          fontWeight: 800,
                          border: '1px solid #bae6fd'
                        }}>
                          🔒 خارج نطاق التعاقد
                        </span>
                      </div>
                    </div>
                  );
                }
                const isNoShift = isNoShiftSched(daySchedule);
                const isOff = !isNoShift && isOffSched(daySchedule);
                const isNonWork = isOff || isNoShift;
                const isSwapped = daySchedule?.isSwapped;
                const isUnset = !daySchedule;
                return (
                  <div
                    key={date}
                    style={{
                      background: isSwapped ? 'rgba(245, 158, 11, 0.08)' : (isNonWork ? 'var(--surface-muted)' : (isUnset ? 'rgba(241,245,249,0.6)' : 'var(--surface)')),
                      border: isSwapped ? '1px solid #f59e0b' : (isNonWork ? '1px dashed var(--border)' : (isUnset ? '1px dashed #cbd5e1' : '1px solid var(--border)')),
                      borderRadius: '12px',
                      padding: '12px 14px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      boxShadow: (isNonWork || isUnset) ? 'none' : '0 1px 3px rgba(0,0,0,0.04)',
                      opacity: (isNonWork && !isSwapped) ? 0.8 : (isUnset ? 0.75 : 1)
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span style={{
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontSize: '12px',
                        background: isSwapped ? '#fef3c7' : (isNonWork ? 'var(--surface)' : (isUnset ? '#f1f5f9' : 'var(--primary-tint)')),
                        color: isSwapped ? '#b45309' : (isNonWork ? 'var(--muted)' : (isUnset ? '#64748b' : 'var(--primary-dark)')),
                        fontWeight: 700
                      }}>
                        {arDayName}
                      </span>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--text)' }}>{date}</div>
                        <div style={{ fontSize: '11.5px', color: isSwapped ? '#b45309' : 'var(--muted)', marginTop: '2px' }}>
                          {isSwapped ? (daySchedule.swapNote || '🔄 شيفت متبدل معتمد') : `اليوم ${day} من الشهر`}
                        </div>
                      </div>
                    </div>
                    <div style={{ textAlign: 'left' }}>
                      {isUnset ? (
                        <span className="badge secondary" style={{ fontSize: '11.5px', color: '#64748b' }}>💤 — لم يُحدد شيفت بعد</span>
                      ) : isNoShift ? (
                        <span className="badge secondary" style={{ fontSize: '11.5px', color: '#475569' }}>⏸️ ليس له وردية</span>
                      ) : isOff ? (
                        isSwapped ? (
                          <div style={{ textAlign: 'left' }}>
                            <span className="badge warning" style={{ fontSize: '11.5px', marginBottom: '2px', display: 'inline-block' }}>🔄 💤 راحة متبدلة</span>
                            <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                              قبل: {daySchedule.prevType === 'off' ? 'راحة' : `وردية (${daySchedule.prevStart}-${daySchedule.prevEnd})`}
                            </div>
                          </div>
                        ) : (
                          <span className="badge secondary" style={{ fontSize: '11.5px' }}>💤 راحة (OFF)</span>
                        )
                      ) : (
                        <div style={{ textAlign: 'left' }}>
                          <span className={`badge ${isSwapped ? 'warning' : 'success'}`} style={{ fontSize: '11px', display: 'inline-block', marginBottom: '3px' }}>
                            {isSwapped ? '🔄 وردية متبدلة' : '⏰ وردية عمل'}
                          </span>
                          <div style={{ fontSize: '12.5px', fontWeight: 800, color: isSwapped ? '#b45309' : 'var(--primary-dark)' }}>
                            {daySchedule?.start} – {daySchedule?.end}
                          </div>
                          {daySchedule?.branchName && (
                            <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: 800, marginTop: '2px' }}>
                              🏢 {daySchedule.branchName}
                            </div>
                          )}
                          {daySchedule?.isOtherBranchShift && (
                            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                              {daySchedule.label || 'مجدول بفرع آخر'}
                            </div>
                          )}
                          {/* الوردية الثانية للموظف متعدد الفروع */}
                          {(daySchedule?.secondShift || daySchedule?.otherBranchSecondShift) && (
                            <div style={{ marginTop: '5px', paddingTop: '5px', borderTop: '1px dashed #e2e8f0' }}>
                              <span className="badge" style={{ fontSize: '10px', display: 'inline-block', marginBottom: '2px', background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd' }}>
                                ⏰ وردية ثانية
                              </span>
                              <div style={{ fontSize: '12px', fontWeight: 800, color: '#0284c7' }}>
                                {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).start} – {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).end}
                              </div>
                              {((daySchedule.secondShift || daySchedule.otherBranchSecondShift).branchName || (daySchedule.secondShift || daySchedule.otherBranchSecondShift).otherBranchName) && (
                                <div style={{ fontSize: '10.5px', color: '#0369a1', fontWeight: 700, marginTop: '1px' }}>
                                  🏢 {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).branchName || (daySchedule.secondShift || daySchedule.otherBranchSecondShift).otherBranchName}
                                </div>
                              )}
                            </div>
                          )}
                          {isSwapped && (
                            <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                              قبل: {daySchedule.prevType === 'off' ? '🔴 راحة' : `(${daySchedule.prevStart}-${daySchedule.prevEnd})`}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="table-responsive">
              <table>
                <thead>
                  <tr>
                    <th>التاريخ</th>
                    <th>اليوم</th>
                    <th>نوع اليوم</th>
                    <th>أوقات الشيفت</th>
                  </tr>
                </thead>
                <tbody>
                  {monthCalendar.map(({ date, day: _day, arDayName, daySchedule }) => {
                    if (daySchedule?.isPreHire) {
                      return (
                        <tr key={date} style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', opacity: 0.85 }}>
                          <td style={{ fontWeight: 600 }}>{date}</td>
                          <td>
                            <span style={{
                              padding: '2px 8px',
                              borderRadius: '99px',
                              fontSize: '12px',
                              background: '#e2e8f0',
                              color: '#64748b',
                              fontWeight: 600
                            }}>
                              {arDayName}
                            </span>
                          </td>
                          <td colSpan={2} style={{ textAlign: 'center' }}>
                            <span style={{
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
                            }}>
                              🔒 خارج نطاق التعاقد (تاريخ التعيين الرسمي: {hireDate})
                            </span>
                          </td>
                        </tr>
                      );
                    }
                    const isNoShift = isNoShiftSched(daySchedule);
                    const isOff = !isNoShift && isOffSched(daySchedule);
                    const isNonWork = isOff || isNoShift;
                    const isSwapped = daySchedule?.isSwapped;
                    const isUnset = !daySchedule;
                    return (
                      <tr
                        key={date}
                        style={{
                          background: isSwapped ? 'rgba(245, 158, 11, 0.08)' : ((isNonWork || isUnset) ? 'rgba(100,116,139,0.06)' : undefined),
                          opacity: (isNonWork || isUnset) && !isSwapped ? 0.75 : 1
                        }}
                      >
                        <td style={{ fontWeight: 600 }}>{date}</td>
                        <td>
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: '99px',
                            fontSize: '12px',
                            background: isSwapped ? '#fef3c7' : ((isNonWork || isUnset) ? 'var(--surface)' : 'var(--primary-tint)'),
                            color: isSwapped ? '#b45309' : ((isNonWork || isUnset) ? 'var(--muted)' : 'var(--primary-dark)'),
                            fontWeight: 600
                          }}>
                            {arDayName}
                          </span>
                        </td>
                        <td>
                          {isUnset ? (
                            <span className="badge secondary" style={{ fontSize: '11px', color: '#64748b' }}>💤 غير محدد</span>
                          ) : isNoShift ? (
                            <span className="badge secondary" style={{ fontSize: '11px', color: '#475569' }}>⏸️ ليس له وردية</span>
                          ) : isOff ? (
                            isSwapped ? <span className="badge warning">🔄 💤 راحة متبدلة</span> : <span className="badge secondary">💤 راحة (OFF)</span>
                          ) : (
                            isSwapped ? <span className="badge warning">🔄 وردية متبدلة</span> : <span className="badge success">⏰ وردية عمل</span>
                          )}
                        </td>
                        <td style={{ color: isSwapped ? '#b45309' : ((isNonWork || isUnset) ? 'var(--muted)' : 'var(--primary)'), fontWeight: (isNonWork || isUnset) && !isSwapped ? 400 : 600 }}>
                          {isUnset || isNoShift ? (
                            isNoShift ? '0 س (لا غياب ولا ساعات)' : '—'
                          ) : isOff ? (
                            isSwapped ? (
                              <div>
                                <div style={{ fontWeight: 700, color: '#b45309' }}>{daySchedule.swapNote || 'راحة متبدلة'}</div>
                                <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                  قبل التبديل: {daySchedule.prevType === 'off' ? '🔴 راحة' : `🟢 وردية (${daySchedule.prevStart} - ${daySchedule.prevEnd})`}
                                </div>
                              </div>
                            ) : (
                              daySchedule?.isOtherBranchShift ? (
                                <div style={{ fontSize: '11.5px', color: '#1e40af', background: '#eff6ff', padding: '3px 8px', borderRadius: '6px', border: '1px solid #bfdbfe', display: 'inline-block' }}>
                                  🏢 {daySchedule.label || 'مجدول بفرع آخر'}
                                </div>
                              ) : '—'
                            )
                          ) : (
                            <div>
                              <div style={{ fontWeight: 800, color: isSwapped ? '#b45309' : 'inherit' }}>
                                {daySchedule?.start} – {daySchedule?.end}
                                {isSwapped && daySchedule.swappedWithName ? ` (بديل عن ${daySchedule.swappedWithName})` : ''}
                              </div>
                              {daySchedule?.branchName && (
                                <div style={{ fontSize: '11px', color: '#0284c7', fontWeight: 800, marginTop: '2px' }}>
                                  🏢 {daySchedule.branchName}
                                </div>
                              )}
                              {/* الوردية الثانية للموظف متعدد الفروع */}
                              {(daySchedule?.secondShift || daySchedule?.otherBranchSecondShift) && (
                                <div style={{ marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #cbd5e1' }}>
                                  <div style={{ fontWeight: 800, color: '#0284c7', fontSize: '12px' }}>
                                    ⏰ {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).start} – {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).end}
                                  </div>
                                  {((daySchedule.secondShift || daySchedule.otherBranchSecondShift).branchName || (daySchedule.secondShift || daySchedule.otherBranchSecondShift).otherBranchName) && (
                                    <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: 700 }}>
                                      🏢 {(daySchedule.secondShift || daySchedule.otherBranchSecondShift).branchName || (daySchedule.secondShift || daySchedule.otherBranchSecondShift).otherBranchName}
                                    </div>
                                  )}
                                </div>
                              )}
                              {isSwapped && (
                                <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                                  قبل التبديل: {daySchedule.prevType === 'off' ? '🔴 راحة أسبوعية' : `🟢 وردية (${daySchedule.prevStart} - ${daySchedule.prevEnd})`}
                                </div>
                              )}
                            </div>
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

      {/* Modal to display submitted monthly roster request details before approval */}
      <PendingRosterModal
        isOpen={showPendingPreviewModal}
        onClose={() => {
          setShowPendingPreviewModal(false);
          setActivePendingReq(null);
        }}
        pendingReq={activePendingReq || pendingRosterReq}
        emp={emp}
        state={state}
        selectedMonth={selectedMonth}
        cycleRange={cycleRange}
      />
    </div>
  );
}
