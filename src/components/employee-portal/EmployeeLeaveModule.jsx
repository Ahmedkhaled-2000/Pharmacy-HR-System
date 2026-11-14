import React, { useState } from 'react';
import { fmt, parseAnnualLeaveBalance } from '../../utils/formatters';
import { getRealTodayStr } from '../../utils/timeEngine';
import { notifyAdminOnNewRequest } from '../../utils/gmailService';
import { shouldRouteDirectToAdmin, isBranchWithoutManager } from '../../utils/jobsHelper';
import { dispatchEmployeeRequest } from '../../utils/requestSubmissionHelper';
import { getActivePayrollMonth, getCycleDateRange } from '../../utils/periodEngine';

function getLeaveBadge(lt) {
  const clean = String(lt || '').toLowerCase();
  if (clean === 'annual') return <span className="badge success" style={{ fontSize: '11.5px' }}>🌴 إجازة سنوية</span>;
  if (clean === 'sick') return <span className="badge danger" style={{ fontSize: '11.5px', background: '#fee2e2', color: '#b91c1c' }}>🏥 إجازة مرضية</span>;
  if (clean === 'casual') return <span className="badge info" style={{ fontSize: '11.5px', background: '#e0f2fe', color: '#0369a1' }}>🌴 إجازة عارضة</span>;
  if (clean === 'unpaid') return <span className="badge warning" style={{ fontSize: '11.5px', background: '#fef3c7', color: '#b45309' }}>💸 غير مدفوعة الأجر</span>;
  if (clean === 'marriage') return <span className="badge" style={{ fontSize: '11.5px', background: '#fdf2f8', color: '#db2777', border: '1px solid #fbcfe8' }}>💍 إجازة زواج</span>;
  if (clean === 'maternity') return <span className="badge" style={{ fontSize: '11.5px', background: '#f5f3ff', color: '#7c3aed', border: '1px solid #ddd6fe' }}>👶 إجازة وضع</span>;
  if (clean === 'bereavement') return <span className="badge" style={{ fontSize: '11.5px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' }}>🖤 إجازة وفاة</span>;
  if (clean === 'comp_off') return <span className="badge" style={{ fontSize: '11.5px', background: '#f3e8ff', color: '#7c3aed', border: '1px solid #d8b4fe' }}>🛋️ بدل راحة</span>;
  if (clean === 'weekly_rest') return <span className="badge info" style={{ fontSize: '11.5px' }}>🛋️ راحة أسبوعية</span>;
  return <span className="badge success" style={{ fontSize: '11.5px' }}>🏖️ إجازة اعتيادية</span>;
}

export default function EmployeeLeaveModule({
  emp,
  state,
  setState,
  saveState,
  showToast,
  selectedMonth,
  selectedBranchId
}) {
  const [isMobileScreen, setIsMobileScreen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 768 : false));
  React.useEffect(() => {
    const handleResize = () => setIsMobileScreen(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isVariableSchedule = Boolean(emp?.noMonthlySchedule);
  const annualQuota = parseAnnualLeaveBalance(emp?.annualLeaveBalance, 21);
  const compOffBalance = parseFloat(emp?.compOffBalance || 0) || 0;
  const [leaveType, setLeaveType] = useState(isVariableSchedule ? 'weekly_rest' : (compOffBalance > 0 ? 'comp_off' : (annualQuota > 0 ? 'annual' : 'unpaid'))); // 'weekly_rest' | 'annual' | 'unpaid' | 'comp_off'
  const [startDate, setStartDate] = useState(() => getRealTodayStr());
  const [endDate, setEndDate] = useState(() => getRealTodayStr());
  const [reason, setReason] = useState('');
  const [showForm, setShowForm] = useState(false);

  const availableBranches = React.useMemo(() => {
    if (emp?.branchesDetails && Array.isArray(emp.branchesDetails) && emp.branchesDetails.length > 0) {
      return emp.branchesDetails.map(b => ({
        id: b.branchId || b.id,
        name: b.branchName || b.name || (state.branches || []).find(sb => sb.id === (b.branchId || b.id))?.name || 'فرع غير مسمى'
      }));
    }
    if (emp?.assignedBranches && Array.isArray(emp.assignedBranches) && emp.assignedBranches.length > 0) {
      return emp.assignedBranches.map(bid => {
        const bObj = (state.branches || []).find(sb => sb.id === bid);
        return { id: bid, name: bObj?.name || bid };
      });
    }
    if (emp?.branchId) {
      const bObj = (state.branches || []).find(sb => sb.id === emp.branchId);
      return [{ id: emp.branchId, name: bObj?.name || emp.branchName || 'الفرع الرئيسي' }];
    }
    return [];
  }, [emp, state.branches]);

  const [targetBranchId, setTargetBranchId] = useState(() => selectedBranchId || emp?.branchId || (availableBranches[0]?.id || 'all'));

  React.useEffect(() => {
    if (selectedBranchId && selectedBranchId !== 'all') {
      setTargetBranchId(selectedBranchId);
    }
  }, [selectedBranchId]);

  const activeCycleMonth = getActivePayrollMonth(state?.orgSettings || {});
  const cycleRange = React.useMemo(() => {
    return getCycleDateRange(activeCycleMonth, state?.orgSettings || {});
  }, [activeCycleMonth, state?.orgSettings]);

  // Calculate taken annual leaves for the current year
  const currentYear = (selectedMonth || getRealTodayStr()).slice(0, 4);
  const empIdStr = String(emp?.id || '').trim();
  const empCodeStr = String(emp?.code || '').trim();
  const empUserStr = String(emp?.username || '').trim();

  const employeeLeaveRequests = React.useMemo(() => {
    const isEmpMatch = (r) => {
      if (!r) return false;
      const rEmpId = String(r.employeeId || '').trim();
      const rEmpCode = String(r.employeeCode || '').trim();
      return (
        (empIdStr && (rEmpId === empIdStr || rEmpCode === empIdStr)) ||
        (empCodeStr && (rEmpId === empCodeStr || rEmpCode === empCodeStr)) ||
        (empUserStr && (rEmpId === empUserStr || rEmpCode === empUserStr))
      );
    };

    const isLeaveType = (r) => {
      if (!r) return false;
      const t = String(r.type || '').toLowerCase();
      return (
        t === 'leave' ||
        t === 'leave_request' ||
        t === 'annual_leave' ||
        t === 'sick_leave' ||
        t === 'unpaid_leave' ||
        t === 'casual_leave' ||
        t === 'إجازة' ||
        r.leaveType !== undefined
      );
    };

    const fromRequests = (state.requests || []).filter(
      (r) => isEmpMatch(r) && isLeaveType(r)
    );
    const fromLeaves = (state.leaveRequests || []).filter(
      (r) => isEmpMatch(r)
    );
    const fromHistory = (state.leaveHistory || []).filter(
      (r) => isEmpMatch(r)
    );

    const map = new Map();
    [...fromLeaves, ...fromHistory, ...fromRequests].forEach((r) => {
      if (!r) return;
      const rId = String(r.id || `${r.startDate || ''}_${r.createdAt || ''}_${r.leaveType || ''}`);
      if (!map.has(rId)) {
        map.set(rId, { ...r });
      } else {
        const existing = map.get(rId);
        const isApproved = r.status === 'approved' || r.adminApproved || existing.status === 'approved' || existing.adminApproved;
        const isRejected = !isApproved && (r.status === 'rejected' || existing.status === 'rejected');
        const isBranchApproved = Boolean(r.branchApproved || existing.branchApproved || r.branchDecision === 'approved' || existing.branchDecision === 'approved');
        const isBranchRejected = Boolean(r.branchRejected || existing.branchRejected || r.branchDecision === 'rejected' || existing.branchDecision === 'rejected');

        let finalStatus = existing.status || r.status || 'pending';
        if (isApproved) finalStatus = 'approved';
        else if (isRejected) finalStatus = 'rejected';
        else if (isBranchApproved || r.status === 'pending_admin' || existing.status === 'pending_admin') finalStatus = 'pending_admin';
        else if (r.status === 'cancelled' || existing.status === 'cancelled') finalStatus = 'cancelled';

        map.set(rId, {
          ...existing,
          ...r,
          status: finalStatus,
          adminApproved: isApproved,
          branchApproved: isBranchApproved,
          branchRejected: isBranchRejected
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => {
      const getT = (r) => {
        if (!r) return 0;
        if (r.createdAt) { const t = new Date(r.createdAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.timestamp) { const t = new Date(r.timestamp).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.updatedAt) { const t = new Date(r.updatedAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.startDate) { const t = new Date(r.startDate).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.date) { const t = new Date(r.date).getTime(); if (!isNaN(t) && t > 0) return t; }
        return 0;
      };
      return getT(b) - getT(a);
    });
  }, [state.requests, state.leaveRequests, state.leaveHistory, empIdStr, empCodeStr, empUserStr]);

  const takenAnnualDays = employeeLeaveRequests
    .filter((r) => r.leaveType === 'annual' && r.status === 'approved' && r.startDate.startsWith(currentYear))
    .reduce((acc, r) => acc + (r.daysCount || 1), 0);

  const remainingAnnualDays = Math.max(0, annualQuota - takenAnnualDays);

  // Calculate days in selected date range (Inclusive: Day 5 to Day 6 = 2 days)
  const calcDaysCount = (start, end) => {
    if (!start) return 1;
    const sStr = String(start).slice(0, 10);
    const eStr = end ? String(end).slice(0, 10) : sStr;
    if (!sStr || !eStr || eStr < sStr) return 1;

    const [y1, m1, d1] = sStr.split('-').map(Number);
    const [y2, m2, d2] = eStr.split('-').map(Number);
    if (isNaN(y1) || isNaN(m1) || isNaN(d1) || isNaN(y2) || isNaN(m2) || isNaN(d2)) return 1;

    const utc1 = Date.UTC(y1, m1 - 1, d1);
    const utc2 = Date.UTC(y2, m2 - 1, d2);
    return Math.max(1, Math.round((utc2 - utc1) / (1000 * 60 * 60 * 24)) + 1);
  };

  const currentDaysCount = calcDaysCount(startDate, endDate);

  // Calculate existing leave days requested/approved in the target month (strictly within that month/cycle)
  const targetMonth = (startDate || selectedMonth || getRealTodayStr()).slice(0, 7);
  const monthLeaveDaysSoFar = employeeLeaveRequests
    .filter((r) => {
      if (r.status === 'rejected' || r.status === 'cancelled' || r.isCancelled) return false;
      const rStart = r.startDate || (r.createdAt ? r.createdAt.slice(0, 10) : '');
      return rStart && rStart.startsWith(targetMonth);
    })
    .reduce((acc, r) => acc + (parseFloat(r.daysCount || r.days) || 1), 0);

  const remainingBranchDaysThisMonth = Math.max(0, 3 - monthLeaveDaysSoFar);
  const willExceedThreeDays = (monthLeaveDaysSoFar + currentDaysCount) > 3;

  const handleSubmitLeave = async (e) => {
    e.preventDefault();
    if (!startDate || !endDate) {
      showToast('يرجى تحديد تاريخ البداية والنهاية للإجازة');
      return;
    }
    if (endDate < startDate) {
      showToast('تاريخ النهاية يجب أن يكون مساوياً أو بعد تاريخ البداية');
      return;
    }

    // التحقق الصارم من وقوع التواريخ داخل دورة الشهر السارية
    if (startDate < cycleRange.startDate || startDate > cycleRange.endDate) {
      showToast(`⚠️ تاريخ بداية الإجازة (${startDate}) يقع خارج نطاق دورة الشهر السارية (${cycleRange.startDate} إلى ${cycleRange.endDate}). يُسمح فقط بتقديم الإجازات ضمن دورة الشهر الحالية.`);
      return;
    }
    if (endDate < cycleRange.startDate || endDate > cycleRange.endDate) {
      showToast(`⚠️ تاريخ نهاية الإجازة (${endDate}) يقع خارج نطاق دورة الشهر السارية (${cycleRange.startDate} إلى ${cycleRange.endDate}). يُسمح فقط بتقديم الإجازات ضمن دورة الشهر الحالية.`);
      return;
    }

    if (leaveType === 'annual' && annualQuota === 0) {
      showToast('⚠️ لا يوجد لديك رصيد إجازات سنوي لطلب هذه الإجازة');
      return;
    }

    if (leaveType === 'annual' && currentDaysCount > remainingAnnualDays) {
      showToast(`⚠️ رصيد الإجازات السنوية المتبقي (${remainingAnnualDays} يوم) غير كافٍ لطلب ${currentDaysCount} يوم`);
      return;
    }

    if (leaveType === 'comp_off' && compOffBalance <= 0) {
      showToast('⚠️ لا يوجد لديك رصيد إجازات بدل راحة متاح لطلب هذه الإجازة');
      return;
    }

    if (leaveType === 'comp_off' && currentDaysCount > compOffBalance) {
      showToast(`⚠️ رصيد إجازات بدل الراحة المتاح (${compOffBalance} يوم) غير كافٍ لطلب ${currentDaysCount} يوم`);
      return;
    }

    const daysCount = currentDaysCount;
    const effectiveBranchId = targetBranchId || selectedBranchId || emp.branchesDetails?.[0]?.branchId || emp.branchId || 'all';
    const effectiveBranchName = effectiveBranchId === 'all'
      ? 'كافة الفروع'
      : (state.branches || []).find(b => String(b.id) === String(effectiveBranchId))?.name ||
        availableBranches.find(b => String(b.id) === String(effectiveBranchId))?.name ||
        emp.branchName || '';

    const reqBranchId = effectiveBranchId !== 'all' ? effectiveBranchId : (selectedBranchId || emp.branchesDetails?.[0]?.branchId || emp.branchId);
    const noBranchMgr = isBranchWithoutManager(reqBranchId, state);
    const isDirectAdmin = noBranchMgr || shouldRouteDirectToAdmin(emp, reqBranchId, state);
    const targetApproval = (isDirectAdmin || willExceedThreeDays) ? 'admin_only' : 'branch_and_admin';

    const newRequest = {
      id: 'leave_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: effectiveBranchId,
      branchName: effectiveBranchName,
      targetBranchId: effectiveBranchId,
      applyOnlyToBranch: effectiveBranchId !== 'all',
      type: 'leave',
      leaveType, // 'annual' or 'unpaid'
      startDate,
      endDate,
      daysCount,
      reason: reason.trim(),
      targetApproval, // 'branch_and_admin' or 'admin_only'
      isDirectToAdmin: isDirectAdmin,
      branchNotRequired: isDirectAdmin,
      managerStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : 'pending'),
      branchApprovalStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : undefined),
      managerComment: noBranchMgr ? 'الفرع بدون مدير' : undefined,
      branchApprovalNote: noBranchMgr ? 'الفرع بدون مدير' : undefined,
      status: 'pending',
      branchApproved: false,
      adminApproved: false,
      createdAt: new Date().toISOString()
    };

    const updatedLeaveRequests = [newRequest, ...(state.leaveRequests || [])];
    const updatedRequests = [newRequest, ...(state.requests || [])];

    const newNotif = {
      id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      requestId: newRequest.id,
      type: 'leave',
      targetRole: (isDirectAdmin || willExceedThreeDays || noBranchMgr) ? 'admin' : 'branch_and_admin',
      title: `🏖️ طلب إجازة جديد: ${emp.name}`,
      message: `طلب إجازة (${
        newRequest.leaveType === 'annual' ? 'سنوية' :
        newRequest.leaveType === 'sick' ? 'مرضية بتقرير طبي' :
        newRequest.leaveType === 'casual' ? 'عارضة' :
        newRequest.leaveType === 'unpaid' ? 'بدون أجر' :
        newRequest.leaveType === 'marriage' ? 'زواج' :
        newRequest.leaveType === 'maternity' ? 'وضع ورعاية طفل' :
        newRequest.leaveType === 'bereavement' ? 'وفاة / حداد' :
        newRequest.leaveType === 'comp_off' ? 'بدل راحة' :
        newRequest.leaveType === 'weekly_rest' ? 'راحة أسبوعية' : 'اعتيادية'
      }) لمدة ${daysCount} يوم من ${startDate} إلى ${endDate}${effectiveBranchName ? ` للفرع: ${effectiveBranchName}` : ''}. السبب: ${reason.trim() || '—'}`,
      employeeId: emp.id,
      employeeName: emp.name,
      employeeCode: emp.code,
      branchId: effectiveBranchId !== 'all' ? effectiveBranchId : emp.branchId,
      branchName: effectiveBranchName,
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      read: false
    };

    const successMsg = noBranchMgr
      ? 'تم إرسال طلب الإجازة مباشرة إلى الإدارة العليا (الفرع بدون مدير) 🏖️'
      : isDirectAdmin
      ? 'تم إرسال طلب الإجازة مباشرة إلى الإدارة العليا للاعتماد 🏖️'
      : willExceedThreeDays
      ? 'تم إرسال طلب الإجازة للإدارة العليا فقط (لتجاوزه 3 أيام في الشهر) 🏖️'
      : 'تم إرسال طلب الإجازة لمدير الفرع والإدارة العليا للاعتماد 🏖️';

    setShowForm(false);
    setReason('');

    await dispatchEmployeeRequest({
      request: newRequest,
      notification: newNotif,
      specificArrayKey: 'leaveRequests',
      state,
      setState,
      saveState,
      showToast,
      successMessage: successMsg
    });

    try {
      notifyAdminOnNewRequest?.({ state: { ...state, requests: [newRequest, ...(state.requests || [])] }, newRequest, empName: emp?.name })?.catch?.(() => {});
    } catch {}
  };

  return (
    <div className="card ep-tab-content fade-in">
      <div className="ep-section-header" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '24px' }}>🏖️</span>
          <div>
            <h3 style={{ margin: 0 }}>إدارة طلبات ورصيد الإجازات</h3>
            <p style={{ margin: '2px 0 0', color: 'var(--muted)', fontSize: '0.88rem' }}>
              متابعة رصيد الإجازات السنوية وغير مدفوعة الأجر وتقديم الطلبات
            </p>
          </div>
        </div>

        <button
          className="btn btn-start"
          onClick={() => setShowForm(!showForm)}
          style={{ fontSize: '13px', padding: '7px 16px' }}
        >
          {showForm ? '✕ إغلاق النموذج' : '+ تقديم طلب إجازة جديد'}
        </button>
      </div>

      {/* ── Summary Cards ── */}
      <div className="ep-summary-grid" style={{ marginTop: '16px', marginBottom: '20px' }}>
        <div className="ep-summary-card">
          <div className="ep-summary-icon">📅</div>
          <div className="ep-summary-body">
            <div className="ep-summary-label">رصيد الإجازات السنوية</div>
            <div className="ep-summary-value">{annualQuota} يوم / سنة</div>
            <div className="ep-summary-sub">الرصيد السنوي المخصص لعام {currentYear}</div>
          </div>
        </div>

        <div className="ep-summary-card">
          <div className="ep-summary-icon">✅</div>
          <div className="ep-summary-body">
            <div className="ep-summary-label">الإجازات السنوية المأخوذة</div>
            <div className="ep-summary-value" style={{ color: 'var(--primary)' }}>{takenAnnualDays} يوم</div>
            <div className="ep-summary-sub">المعتمدة رسمياً خلال العام</div>
          </div>
        </div>

        <div className="ep-summary-card">
          <div className="ep-summary-icon">🌟</div>
          <div className="ep-summary-body">
            <div className="ep-summary-label">رصيد الإجازات المتبقي</div>
            <div className="ep-summary-value" style={{ color: 'var(--success)' }}>{remainingAnnualDays} يوم</div>
            <div className="ep-summary-sub">إجازات سنوية مدفوعة الأجر متبقية</div>
          </div>
        </div>

        <div className="ep-summary-card" style={{ border: '1.5px solid #c084fc', background: 'rgba(192, 132, 252, 0.06)' }}>
          <div className="ep-summary-icon">🛋️</div>
          <div className="ep-summary-body">
            <div className="ep-summary-label" style={{ color: '#7e22ce', fontWeight: 800 }}>رصيد إجازات بدل الراحة</div>
            <div className="ep-summary-value" style={{ color: compOffBalance > 0 ? '#7e22ce' : 'var(--muted)' }}>
              {compOffBalance} يوم متاح
            </div>
            <div className="ep-summary-sub">مستحقة عن العمل في أيام الراحة بعد موافقة الإدارة</div>
          </div>
        </div>
      </div>

      {/* ── Form Modal / Inline ── */}
      {showForm && (
        <form onSubmit={handleSubmitLeave} className="card settings-card fade-in" style={{ padding: '18px', background: 'var(--surface-muted)', border: '1px solid var(--primary-tint)', marginBottom: '20px' }}>
          <h4 style={{ margin: '0 0 14px', fontSize: '15px', color: 'var(--primary)' }}>📝 طلب إجازة جديد</h4>

          {/* Active Month Cycle Banner */}
          <div style={{
            margin: '0 0 14px',
            padding: '10px 14px',
            background: 'rgba(13, 148, 136, 0.08)',
            border: '1px solid rgba(13, 148, 136, 0.25)',
            borderRadius: '8px',
            fontSize: '12.5px',
            color: '#0f766e',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}>
            <span>🗓️</span>
            <span><strong>دورة الشهر السارية للإجازات:</strong> من <strong>{cycleRange.startDate}</strong> إلى <strong>{cycleRange.endDate}</strong> (يُسمح بطلب الإجازات فقط ضمن نطاق هذه الدورة)</span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px' }}>
            {availableBranches.length > 1 && (
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label style={{ fontWeight: '700' }}>الفرع المطلوب للإجازة</label>
                <select value={targetBranchId} onChange={(e) => setTargetBranchId(e.target.value)}>
                  <option value="all">🌐 كافة فروع الموظف</option>
                  {availableBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      📍 {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="field" style={{ flex: '1 1 180px' }}>
              <label style={{ fontWeight: '700' }}>نوع الإجازة</label>
              <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)}>
                <option value="annual">🌴 إجازة سنوية اعتيادية (تُخصم من الرصيد السنوي)</option>
                <option value="sick">🏥 إجازة مرضية (بتقرير طبي)</option>
                <option value="casual">🌴 إجازة عارضة</option>
                <option value="unpaid">💸 إجازة بدون أجر</option>
                <option value="marriage">💍 إجازة زواج</option>
                <option value="maternity">👶 إجازة وضع / رعاية طفل</option>
                <option value="bereavement">🖤 إجازة وفاة / حداد</option>
                {compOffBalance > 0 && (
                  <option value="comp_off">🛋️ إجازة بدل راحة (مدفوعة الأجر - الرصيد: {compOffBalance} يوم)</option>
                )}
                {isVariableSchedule && (
                  <option value="weekly_rest">🛋️ راحة أسبوعية (مدفوعة الأجر - ضمن الراتب)</option>
                )}
              </select>
            </div>

            <div className="field" style={{ flex: '1 1 140px' }}>
              <label style={{ fontWeight: '700' }}>تاريخ البداية</label>
              <input
                type="date"
                value={startDate}
                min={cycleRange.startDate}
                max={cycleRange.endDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
              />
            </div>

            <div className="field" style={{ flex: '1 1 140px' }}>
              <label style={{ fontWeight: '700' }}>تاريخ النهاية</label>
              <input
                type="date"
                value={endDate}
                min={startDate || cycleRange.startDate}
                max={cycleRange.endDate}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
            </div>

            <div className="field" style={{ flex: '1 1 100px' }}>
              <label style={{ fontWeight: '700' }}>عدد الأيام</label>
              <input type="text" readOnly value={`${currentDaysCount} يوم`} style={{ fontWeight: 'bold', background: '#e2e8f0', textAlign: 'center' }} />
            </div>
          </div>

          <div className="field" style={{ marginTop: '12px' }}>
            <label style={{ fontWeight: '700' }}>سبب الإجازة (اختياري)</label>
            <textarea
              rows="2"
              placeholder="اكتب سبب طلب الإجازة..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              style={{ width: '100%', padding: '8px', borderRadius: '8px', border: '1px solid var(--border)' }}
            />
          </div>

          {/* Workflow notification hint */}
          <div style={{ marginTop: '12px', padding: '10px 14px', borderRadius: '8px', background: willExceedThreeDays ? 'rgba(234,179,8,0.15)' : 'rgba(59,130,246,0.1)', border: `1px solid ${willExceedThreeDays ? '#eab308' : '#3b82f6'}`, fontSize: '13px' }}>
            <div style={{ marginBottom: '4px', fontWeight: '700' }}>
              📅 رصيد الشهر ({targetMonth}): تم استهلاك {monthLeaveDaysSoFar} يوم • المتبقي للاعتماد المباشر من مدير الفرع: {remainingBranchDaysThisMonth} من 3 أيام.
            </div>
            {willExceedThreeDays ? (
              <span style={{ color: '#854d0e', fontWeight: '700' }}>
                ⚠️ تنبيه: مجموع إجازاتك لشهر ({targetMonth}) سيتجاوز 3 أيام ({monthLeaveDaysSoFar + currentDaysCount} أيام). سيتم إرسال الطلب إلى <strong>الإدارة العليا فقط</strong> للاعتماد.
              </span>
            ) : (
              <span style={{ color: '#1e40af', fontWeight: '600' }}>
                ℹ️ سيتم إرسال طلب الإجازة للاعتماد من <strong>مدير الفرع والإدارة العليا</strong>.
              </span>
            )}
            {leaveType === 'unpaid' && (
              <div style={{ marginTop: '4px', color: 'var(--danger)', fontWeight: '700' }}>
                💸 الإجازة غير مدفوعة الأجر: عند الموافقة عليها سيتطلب خصم أجر اليوم تلقائياً من الراتب تحت بند إجازة غير مدفوعة الأجر.
              </div>
            )}
          </div>

          <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button type="button" className="btn btn-ghost" onClick={() => setShowForm(false)}>إلغاء</button>
            <button type="submit" className="btn btn-start">💾 إرسال طلب الإجازة</button>
          </div>
        </form>
      )}

      {/* ── Leave Requests Table ── */}
      <h4 style={{ margin: '20px 0 12px', fontSize: '15px' }}>📋 سجل طلبات الإجازات المقدمة</h4>
      {isMobileScreen ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {employeeLeaveRequests.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px solid var(--border)' }}>
              لا توجد طلبات إجازات مسجلة سابقاً
            </div>
          ) : (
            employeeLeaveRequests.map((r, idx) => (
              <div
                key={r.id}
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
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontWeight: 800, fontSize: '13px', color: 'var(--muted)' }}>#{idx + 1}</span>
                    {getLeaveBadge(r.leaveType)}
                  </div>
                  <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>
                    {r.createdAt ? r.createdAt.slice(0, 10) : '—'}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-muted)', padding: '10px 14px', borderRadius: '10px' }}>
                  <div>
                    <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>فترة الإجازة</span>
                    <strong style={{ fontSize: '13px', color: 'var(--text)' }}>{r.startDate} ➔ {r.endDate}</strong>
                  </div>
                  <div style={{ textAlign: 'left' }}>
                    <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>المدة الإجمالية</span>
                    <strong style={{ fontSize: '13.5px', color: 'var(--primary-dark)' }}>{r.daysCount || 1} يوم</strong>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                  <div>
                    {r.targetApproval === 'admin_only' ? (
                      <span className="badge warning" style={{ fontSize: '11px' }}>🏢 الإدارة العليا فقط (&gt;3 أيام)</span>
                    ) : (
                      <span className="badge info" style={{ fontSize: '11px' }}>👥 مدير الفرع + الإدارة</span>
                    )}
                  </div>
                  <div>
                    {(r.status === 'approved' || r.adminApproved) && <span className="badge success" style={{ fontSize: '11px' }}>✅ معتمد</span>}
                    {r.status === 'rejected' && <span className="badge danger" style={{ fontSize: '11px' }}>❌ مرفوض</span>}
                    {r.status !== 'approved' && !r.adminApproved && r.status !== 'rejected' && (
                      (r.branchApproved || r.branchApprovalStatus === 'approved' || r.branchDecision === 'approved') ? (
                        <span className="badge info" style={{ fontSize: '11px', background: '#dbeafe', color: '#1e40af' }}>🟡 موافقة الفرع (بانتظار الإدارة)</span>
                      ) : (r.branchRejected || r.branchApprovalStatus === 'rejected' || r.managerStatus === 'rejected' || r.branchDecision === 'rejected' || (r.branchApproved === false && r.branchDecision)) ? (
                        <span className="badge warning" style={{ fontSize: '11px', background: '#ffedd5', color: '#c2410c' }}>⏳ قيد نظر الإدارة (لم يوافق الفرع)</span>
                      ) : (
                        <span className="badge warning" style={{ fontSize: '11px' }}>⏳ قيد الانتظار</span>
                      )
                    )}
                  </div>
                </div>

                {r.reason && (
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', background: 'var(--surface)', padding: '6px 10px', borderRadius: '6px', border: '1px dashed var(--border)' }}>
                    💬 <strong>السبب:</strong> {r.reason}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="table-responsive">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>نوع الإجازة</th>
                <th>من تاريخ</th>
                <th>إلى تاريخ</th>
                <th>عدد الأيام</th>
                <th>مسار الاعتماد</th>
                <th>حالة الطلب</th>
                <th>السبب</th>
                <th>تاريخ التقديم</th>
              </tr>
            </thead>
            <tbody>
              {employeeLeaveRequests.length === 0 ? (
                <tr className="empty-row">
                  <td colSpan="9">لا توجد طلبات إجازات مسجلة سابقاً</td>
                </tr>
              ) : (
                employeeLeaveRequests.map((r, idx) => (
                  <tr key={r.id}>
                    <td>{idx + 1}</td>
                    <td>
                      {getLeaveBadge(r.leaveType)}
                    </td>
                    <td>{r.startDate}</td>
                    <td>{r.endDate}</td>
                    <td style={{ fontWeight: 'bold' }}>{r.daysCount || 1} يوم</td>
                    <td>
                      {r.targetApproval === 'admin_only' ? (
                        <span className="badge warning" style={{ fontSize: '11px' }}>🏢 الإدارة العليا فقط (&gt;3 أيام)</span>
                      ) : (
                        <span className="badge info" style={{ fontSize: '11px' }}>👥 مدير الفرع + الإدارة</span>
                      )}
                    </td>
                    <td>
                      {(r.status === 'approved' || r.adminApproved) && <span className="badge success">✅ معتمد</span>}
                      {r.status === 'rejected' && <span className="badge danger">❌ مرفوض</span>}
                      {r.status !== 'approved' && !r.adminApproved && r.status !== 'rejected' && (
                        (r.branchApproved || r.branchApprovalStatus === 'approved' || r.branchDecision === 'approved') ? (
                          <span className="badge info" style={{ background: '#dbeafe', color: '#1e40af' }}>🟡 موافقة الفرع (بانتظار الإدارة)</span>
                        ) : (r.branchRejected || r.branchApprovalStatus === 'rejected' || r.managerStatus === 'rejected' || r.branchDecision === 'rejected' || (r.branchApproved === false && r.branchDecision)) ? (
                          <span className="badge warning" style={{ background: '#ffedd5', color: '#c2410c' }}>⏳ قيد نظر الإدارة (لم يوافق الفرع)</span>
                        ) : (
                          <span className="badge warning">⏳ قيد الانتظار</span>
                        )
                      )}
                    </td>
                    <td style={{ color: 'var(--muted)', fontSize: '0.88rem' }}>{r.reason || '—'}</td>
                    <td style={{ color: 'var(--muted)', fontSize: '0.82rem' }}>
                      {r.createdAt ? r.createdAt.slice(0, 10) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
