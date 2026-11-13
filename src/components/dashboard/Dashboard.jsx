import React, { useState, useMemo } from 'react';
import { arabicWeekday, getRealTodayStr, fmt, isEmployeeActive } from '../../utils/formatters';
import { createDatePredicate, getCycleDateRange } from '../../utils/periodEngine';
import {
  DEFAULT_LATE_PENALTY_POLICY,
  getEffectiveLatePolicy,
  classifyLateTier,
  getPenaltyForOccurrence,
  computeLatenessFinancialAmount,
  isApprovedPermissionForDate,
  getScheduledShiftForDate,
  calculateLatenessMinutes,
  isVariableScheduleEmployee
} from '../../utils/latePenaltyEngine';
import { getEmployeeDaySchedule } from '../../utils/rosterEngine';

function Dashboard({
  state,
  setState,
  saveState,
  monthPicker,
  setMonthPicker,
  filterMode = 'month',
  setFilterMode,
  customFrom = '',
  setCustomFrom,
  customTo = '',
  setCustomTo,
  filterFn,
  exportAllPayrollExcel,
  showToast,
  onApproveRequest,
  onRejectRequest,
  onSendEarlyExitEmail,
  onWaiveEarlyExit
}) {
  const activeFilterPeriod = filterMode === 'custom' ? 'custom' : 'current';
  const customStartDate = customFrom;
  const customEndDate = customTo;

  // Lateness Card filter and search states
  const [lateFilterMode, setLateFilterMode] = useState('all'); // 'all' | 'deduction' | 'grace' | 'exempt'
  const [lateSearchQuery, setLateSearchQuery] = useState('');
  const [lateEditModalItem, setLateEditModalItem] = useState(null);
  const [lateEditDeductionMins, setLateEditDeductionMins] = useState(0);
  const [lateEditReason, setLateEditReason] = useState('');

  // Search query for absent employees
  const [absentSearchQuery, setAbsentSearchQuery] = useState('');

  // Expand / Collapse state for cards (Accordion/Collapsible)
  const [expandedCards, setExpandedCards] = useState({
    absent: true,
    late: true,
    branchLive: true,
    extraHours: true,
    branchSales: false
  });

  const [selectedLiveDate, setSelectedLiveDate] = useState(() => getRealTodayStr());
  const [selectedAbsentDate, setSelectedAbsentDate] = useState(() => getRealTodayStr());
  const [selectedLateDate, setSelectedLateDate] = useState(() => getRealTodayStr());

  const isCardExpanded = (cardKey) => Boolean(expandedCards[cardKey]);

  const toggleCard = (cardKey) => {
    setExpandedCards((prev) => ({
      ...prev,
      [cardKey]: !prev[cardKey]
    }));
  };

  const expandAllCards = () => {
    setExpandedCards({
      absent: true,
      late: true,
      branchLive: true,
      extraHours: true,
      branchSales: true
    });
  };

  const collapseAllCards = () => {
    setExpandedCards({});
  };

  const orgSettings = state?.orgSettings || {};
  const employees = (state?.employees || []).filter((e) => e && e.id && isEmployeeActive(e));
  const branches = (state?.branches || []).filter((b) => b && b.id);
  const punches = (state?.shifts || []).filter((p) => p && (p.id || p.date || p.timestamp));
  const transactions = (state?.finances || state?.transactions || []).filter(Boolean);

  // General Manager Name fallback
  const gmName = orgSettings.generalManagerName || 'د. أحمد خالد - المدير العام للصيدليات';
  const orgName = orgSettings.orgName || 'مجموعة الصيدليات الطبية';
  const orgLogo = orgSettings.logoUrl || '';

  // Live Today Date String (Declared early to prevent TDZ in memoized branch helper)
  const todayDate = getRealTodayStr();

  // Branch employee helper (with Secondment Roaming & Live Branch Integration)
  const empBelongsToBranch = (emp, branchId, date = null) => {
    if (!emp || !branchId) return false;
    const dStr = date || todayDate || getRealTodayStr();
    // فحص الانتداب النشط في هذا التاريخ
    if (state?.secondments) {
      const sec = (state.secondments || []).find((s) => {
        if (!s || s.status === 'RECALLED' || s.status === 'CANCELLED' || s.isDeleted) return false;
        const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
        if (!isEmp) return false;
        const sDate = s.startDate ? String(s.startDate).slice(0, 10) : '';
        const eDate = s.endDate ? String(s.endDate).slice(0, 10) : '9999-12-31';
        return dStr >= sDate && dStr <= eDate;
      });
      if (sec) {
        if (String(sec.targetBranchId) === String(branchId)) return true;
        if (String(sec.homeBranchId || emp.branchId) === String(branchId)) return true;
      }
    }
    if (String(emp.branchId) === String(branchId)) return true;
    if (emp.branchesDetails && Array.isArray(emp.branchesDetails)) {
      return emp.branchesDetails.some((bd) => bd && String(bd.branchId) === String(branchId));
    }
    return false;
  };

  // Branch employee counts
  const branchCounts = useMemo(() => {
    return branches.map((b) => {
      const count = employees.filter((e) => empBelongsToBranch(e, b?.id)).length;
      return { ...b, count };
    });
  }, [branches, employees]);

  const unassignedCount = useMemo(() => {
    return employees.filter((e) => e && !e.branchId && (!e.branchesDetails || e.branchesDetails.length === 0)).length;
  }, [employees]);

  // Live Punches per Branch (Today)
  const todayPunches = useMemo(() => {
    return punches.filter((p) => (p.date || p.timestamp || '').startsWith(todayDate));
  }, [punches, todayDate]);

  const predicate = useMemo(() => {
    return createDatePredicate({
      filterMode,
      selectedMonth: monthPicker,
      customFrom: customStartDate,
      customTo: customEndDate,
      orgSettings
    });
  }, [filterMode, monthPicker, customStartDate, customEndDate, orgSettings]);

  // Filtered Shifts
  const periodShifts = useMemo(() => {
    return punches.filter((p) => {
      if (!p) return false;
      const d = String(p.date || p.timestamp || '').slice(0, 10);
      return d ? predicate(d) : false;
    });
  }, [punches, predicate]);

  const totalWorkHours = useMemo(() => {
    return periodShifts.reduce((acc, p) => acc + (parseFloat(p.hours) || parseFloat(p.workHours) || 0), 0);
  }, [periodShifts]);

  // Dynamic Base Earnings Calculation based on Employee Hourly Rates (< 1ms with pre-indexed Map)
  const totalBaseEarnings = useMemo(() => {
    const empMap = new Map(employees.map((e) => [String(e.id), e]));
    return periodShifts.reduce((acc, p) => {
      if (!p) return acc;
      const emp = empMap.get(String(p.employeeId));
      let dailyHourlyRate = 0;
      if (emp) {
        if (emp.branchesDetails && emp.branchesDetails.length > 0) {
          const bDetail = emp.branchesDetails.find((bd) => bd && String(bd.branchId) === String(p.branchId)) || emp.branchesDetails[0];
          const salary = parseFloat(bDetail?.salary) || 0;
          const workHours = parseFloat(bDetail?.workHoursPerDay) || 8;
          const workDays = parseFloat(bDetail?.workDaysPerMonth) || 26;
          const dailyRate = workDays > 0 ? (salary * workHours) / workDays : 0;
          dailyHourlyRate = workHours > 0 ? dailyRate / workHours : (workDays > 0 ? salary / workDays : salary);
        } else {
          const salary = parseFloat(emp.salary) || 0;
          const workHours = parseFloat(emp.workHoursPerDay) || 8;
          const workDays = parseFloat(emp.workDaysPerMonth) || 26;
          const dailyRate = workDays > 0 ? (salary * workHours) / workDays : 0;
          dailyHourlyRate = workHours > 0 ? dailyRate / workHours : (workDays > 0 ? salary / workDays : salary);
        }
      }
      const h = parseFloat(p.hours) || 0;
      return acc + (h * dailyHourlyRate);
    }, 0);
  }, [periodShifts, employees]);

  // Filtered Adjustments (exclusively for currently active/existing employees)
  const periodAdjustments = useMemo(() => {
    const activeEmpIds = new Set(employees.map((e) => String(e.id)));
    return (state.adjustments || []).filter((a) => {
      if (!a) return false;
      const d = String(a.date || '').slice(0, 10);
      return d && predicate(d) && activeEmpIds.has(String(a.employeeId));
    });
  }, [state.adjustments, predicate, employees]);

  const totalBonuses = useMemo(() => {
    return periodAdjustments
      .filter((a) => a.type === 'bonus')
      .reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);
  }, [periodAdjustments]);

  const totalDeductions = useMemo(() => {
    return periodAdjustments
      .filter((a) => a.type === 'deduction' || a.type === 'penalty')
      .reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);
  }, [periodAdjustments]);

  const totalNetSalaries = useMemo(() => {
    return totalBaseEarnings + totalBonuses - totalDeductions;
  }, [totalBaseEarnings, totalBonuses, totalDeductions]);

  // Income & Expenses for the filtered period
  const { totalIncome, totalExpenses } = useMemo(() => {
    let inc = 0;
    let exp = 0;
    for (const t of transactions) {
      if (!t) continue;
      const d = String(t.date || t.timestamp || '').slice(0, 10);
      if (d && predicate(d)) {
        const amt = parseFloat(t.amount) || 0;
        if (t.type === 'income') inc += amt;
        else if (t.type === 'expense') exp += amt;
      }
    }
    return { totalIncome: inc, totalExpenses: exp };
  }, [transactions, predicate]);

  return (
    <div style={{ fontFamily: "'Tajawal', 'Cairo', sans-serif" }} className="fade-in-page">

      {/* ── 1. Top Dashboard Quick Collapse / Expand Action Bar ── */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          background: 'var(--surface, #ffffff)',
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: '16px',
          padding: '12px 18px',
          marginBottom: '20px',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '20px' }}>🗂️</span>
          <div>
            <div style={{ fontSize: '14.5px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
              لوحة التحكم والعمليات الميدانية المباشرة
            </div>
            <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)' }}>
              جميع البطاقات مطوية افتراضياً لتوفير المساحة — انقر على أي بطاقة لعرض تفاصيلها
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={expandAllCards}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 14px',
              borderRadius: '9px',
              border: '1px solid var(--primary, #0d9488)',
              background: 'var(--primary-light, #f0fdfa)',
              color: 'var(--primary-dark, #0f766e)',
              fontSize: '12.5px',
              fontWeight: '700',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
            title="فتح وتوسيع جميع البطاقات في لوحة التحكم"
          >
            <span>🔽</span>
            <span>فتح الكل</span>
          </button>

          <button
            type="button"
            onClick={collapseAllCards}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 14px',
              borderRadius: '9px',
              border: '1px solid var(--border, #cbd5e1)',
              background: 'var(--surface-muted, #f8fafc)',
              color: 'var(--text, #334155)',
              fontSize: '12.5px',
              fontWeight: '700',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
            title="طي جميع البطاقات وإخفاء تفاصيلها"
          >
            <span>🔼</span>
            <span>طي الكل</span>
          </button>
        </div>
      </div>

      {/* ── 2. Employee Summary Cards Breakdown (Collapsible by Default) ── */}
      <div 
        onClick={() => toggleCard('empStats')}
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          marginBottom: isCardExpanded('empStats') ? '14px' : '20px',
          background: 'var(--surface, #ffffff)',
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: '14px',
          padding: '14px 20px',
          cursor: 'pointer',
          userSelect: 'none',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.03)',
          transition: 'all 0.2s ease'
        }}
        title={isCardExpanded('empStats') ? 'اضغط للطي' : 'اضغط لعرض إحصائيات الموظفين'}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '18px' }}>📊</span>
          <h4 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
            إحصائيات الموظفين وتوزيع الفروع والإدارات
          </h4>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{
            background: 'var(--primary-light, #f0fdfa)',
            color: 'var(--primary-dark, #0f766e)',
            border: '1px solid var(--primary-tint, #ccfbf1)',
            padding: '4px 10px',
            borderRadius: '99px',
            fontSize: '12px',
            fontWeight: '800'
          }}>
            👥 {employees.length} موظف ({branches.length} فرع)
          </span>
          <span style={{
            fontSize: '13px',
            color: 'var(--muted)',
            display: 'inline-block',
            transition: 'transform 0.2s ease',
            transform: isCardExpanded('empStats') ? 'rotate(180deg)' : 'rotate(0deg)'
          }}>
            ▼
          </span>
        </div>
      </div>
      
      {isCardExpanded('empStats') && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '28px' }}>
        {/* Total Employees Hero Card */}
        <div style={{
          background: 'linear-gradient(135deg, #064e3b 0%, #0d9488 60%, #14b8a6 100%)',
          color: '#ffffff',
          padding: '20px 22px',
          borderRadius: '16px',
          boxShadow: '0 10px 25px -5px rgba(13, 148, 136, 0.35), 0 4px 10px rgba(0, 0, 0, 0.05)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          border: '1px solid rgba(255, 255, 255, 0.15)',
          position: 'relative',
          overflow: 'hidden'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <span style={{ fontSize: '13.5px', fontWeight: '700', color: 'rgba(255, 255, 255, 0.95)' }}>
              👥 إجمالي موظفي الشركة
            </span>
            <span style={{
              background: 'rgba(255, 255, 255, 0.2)',
              padding: '3px 8px',
              borderRadius: '8px',
              fontSize: '11px',
              fontWeight: '800',
              backdropFilter: 'blur(4px)'
            }}>
              كافة الفروع
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span style={{ fontSize: '32px', fontWeight: '900', color: '#ffffff', letterSpacing: '-0.5px' }}>
              {employees.length}
            </span>
            <span style={{ fontSize: '15px', fontWeight: '700', color: 'rgba(255, 255, 255, 0.85)' }}>
              موظف
            </span>
          </div>
        </div>

        {/* Individual Branch Cards */}
        {branchCounts.map((b) => (
          <div
            key={b.id}
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderTop: '3.5px solid #0d9488',
              padding: '18px 20px',
              borderRadius: '16px',
              boxShadow: '0 4px 16px -2px rgba(15, 23, 42, 0.05), 0 2px 6px rgba(0, 0, 0, 0.02)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              transition: 'transform 0.2s ease, box-shadow 0.2s ease'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <span style={{ fontSize: '14px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
                🏢 {b.name}
              </span>
              <span style={{
                background: 'var(--primary-light, #f0fdfa)',
                color: 'var(--primary, #0d9488)',
                border: '1px solid var(--primary-tint, #ccfbf1)',
                padding: '2px 8px',
                borderRadius: '8px',
                fontSize: '11px',
                fontWeight: '800'
              }}>
                فرع
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
              <span style={{ fontSize: '28px', fontWeight: '900', color: 'var(--primary-dark, #0f766e)' }}>
                {b.count}
              </span>
              <span style={{ fontSize: '14px', fontWeight: '700', color: 'var(--muted, #64748b)' }}>
                موظف
              </span>
            </div>
          </div>
        ))}

        {unassignedCount > 0 && (
          <div
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderTop: '3.5px solid #64748b',
              padding: '18px 20px',
              borderRadius: '16px',
              boxShadow: '0 4px 16px -2px rgba(15, 23, 42, 0.05)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <span style={{ fontSize: '13.5px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
                🏢 الإدارة العامة / المركز
              </span>
              <span style={{
                background: '#f1f5f9',
                color: '#475569',
                border: '1px solid #e2e8f0',
                padding: '2px 8px',
                borderRadius: '8px',
                fontSize: '11px',
                fontWeight: '800'
              }}>
                رئيسي
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
              <span style={{ fontSize: '28px', fontWeight: '900', color: 'var(--text, #0f172a)' }}>
                {unassignedCount}
              </span>
              <span style={{ fontSize: '14px', fontWeight: '700', color: 'var(--muted, #64748b)' }}>
                موظف
              </span>
            </div>
          </div>
        )}
      </div>
      )}

      {/* ── 3. Separate Live Punch Cards for Every Branch (Collapsible by Default) ── */}
      {(() => {
        const targetLiveDate = selectedLiveDate || todayDate;
        return (
          <>
            <div 
              onClick={() => toggleCard('branchLive')}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                marginBottom: isCardExpanded('branchLive') ? '14px' : '20px',
                background: 'var(--surface, #ffffff)',
                border: '1px solid var(--border, #e2e8f0)',
                borderRadius: '14px',
                padding: '14px 20px',
                cursor: 'pointer',
                userSelect: 'none',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.03)',
                transition: 'all 0.2s ease'
              }}
              title={isCardExpanded('branchLive') ? 'اضغط لطي بطاقات الفروع' : 'اضغط لعرض بطاقات الفروع'}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px' }}>⏱️</span>
                <h4 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
                  بطاقات الحضور والبصمات الحية لكل فرع منفصل ({targetLiveDate})
                </h4>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div 
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--surface, #ffffff)', border: '1px solid var(--border, #cbd5e1)', padding: '4px 10px', borderRadius: '8px', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }} 
                  onClick={(e) => e.stopPropagation()}
                >
                  <label htmlFor="live-target-date" style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--muted, #64748b)' }}>📅 اليوم المحدد:</label>
                  <input
                    id="live-target-date"
                    type="date"
                    value={selectedLiveDate}
                    onChange={(e) => setSelectedLiveDate(e.target.value)}
                    style={{ border: 'none', background: 'transparent', fontSize: '13px', fontWeight: 'bold', color: 'var(--primary-dark, #0f766e)', cursor: 'pointer', outline: 'none' }}
                  />
                  {selectedLiveDate !== todayDate && (
                    <button
                      type="button"
                      onClick={() => setSelectedLiveDate(todayDate)}
                      style={{ border: 'none', background: 'var(--primary, #0d9488)', color: '#ffffff', padding: '3px 8px', borderRadius: '5px', fontSize: '11px', cursor: 'pointer', fontWeight: 'bold' }}
                      title="العودة إلى تاريخ اليوم"
                    >
                      اليوم
                    </button>
                  )}
                </div>

                <span style={{
                  background: 'var(--primary-light, #f0fdfa)',
                  color: 'var(--primary-dark, #0f766e)',
                  border: '1px solid var(--primary-tint, #ccfbf1)',
                  padding: '4px 10px',
                  borderRadius: '99px',
                  fontSize: '12px',
                  fontWeight: '800'
                }}>
                  🏢 {branches.length} فروع
                </span>
                <span style={{
                  fontSize: '13px',
                  color: 'var(--muted)',
                  display: 'inline-block',
                  transition: 'transform 0.2s ease',
                  transform: isCardExpanded('branchLive') ? 'rotate(180deg)' : 'rotate(0deg)'
                }}>
                  ▼
                </span>
              </div>
            </div>
            
            {isCardExpanded('branchLive') && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '18px', marginBottom: '28px' }}>
                {branches.map((b) => {
                  if (!b || !b.id) return null;
                  const branchEmps = employees.filter((e) => e && isEmployeeActive(e) && empBelongsToBranch(e, b.id, targetLiveDate));
                  const branchTargetPunches = punches.filter((p) => {
                    if (!p) return false;
                    const pDate = String(p.date || p.timestamp || '').slice(0, 10);
                    if (pDate !== targetLiveDate) return false;
                    if (p.branchId) return String(p.branchId) === String(b.id);
                    return String(branchEmps.find((e) => e && String(e.id) === String(p.employeeId))?.branchId || '') === String(b.id);
                  });
                  const branchActiveCount = (targetLiveDate === todayDate)
                    ? branchEmps.filter((e) => {
                        if (!e || !e.id || !isEmployeeActive(e)) return false;
                        const act = state?.activeShifts?.[e.id] ||
                          state?.activeShifts?.[String(e.id)] ||
                          (e.code && state?.activeShifts?.[e.code]) ||
                          (e.code && state?.activeShifts?.[String(e.code)]) ||
                          Object.values(state?.activeShifts || {}).find(s =>
                            s && (String(s.employeeId) === String(e.id) || (e.code && String(s.employeeCode) === String(e.code)))
                          );
                        if (!act) return false;
                        const actDate = act.date ? String(act.date).slice(0, 10) : targetLiveDate;
                        const actEpoch = act.startEpoch || (act.createdAt ? new Date(act.createdAt).getTime() : (act.date && act.timeIn ? new Date(`${act.date}T${act.timeIn.slice(0, 5)}:00`).getTime() : 0));
                        const isCrossMidnight = actDate < targetLiveDate && actEpoch > 0 && (Date.now() - actEpoch) < 30 * 3600 * 1000;
                        const isCurrentShift = (actDate === targetLiveDate) || isCrossMidnight;
                        return isCurrentShift && String(act.branchId || e.branchId) === String(b.id);
                      }).length
                    : branchTargetPunches.length;
                  const allLeaves = [...(state?.leaveRequests || []), ...(state?.requests || [])];
                  const totalLiveCount = branchActiveCount;
                  const isBranchExpanded = isCardExpanded(`branch_${b.id}`);

                  return (
                    <div
                      key={b.id}
                      style={{
                        background: 'var(--surface, #ffffff)',
                        border: '1px solid var(--border, #e2e8f0)',
                        padding: isBranchExpanded ? '20px' : '14px 18px',
                        borderRadius: '16px',
                        boxShadow: '0 4px 20px -2px rgba(15, 23, 42, 0.05), 0 2px 6px rgba(0, 0, 0, 0.02)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: isBranchExpanded ? '14px' : '0',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      <div 
                        onClick={() => toggleCard(`branch_${b.id}`)}
                        style={{ 
                          display: 'flex', 
                          justifyContent: 'space-between', 
                          alignItems: 'center', 
                          paddingBottom: isBranchExpanded ? '12px' : '0', 
                          borderBottom: isBranchExpanded ? '1px solid var(--border, #f1f5f9)' : 'none',
                          cursor: 'pointer',
                          userSelect: 'none'
                        }}
                        title={isBranchExpanded ? 'اضغط لطي موظفي هذا الفرع' : 'اضغط لعرض تفاصيل موظفي هذا الفرع'}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{
                            fontSize: '12px',
                            color: 'var(--muted)',
                            display: 'inline-block',
                            transition: 'transform 0.2s ease',
                            transform: isBranchExpanded ? 'rotate(180deg)' : 'rotate(0deg)'
                          }}>
                            ▼
                          </span>
                          <h4 style={{ margin: 0, color: 'var(--primary-dark, #0f766e)', fontSize: '16px', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            🏢 فرع {b.name}
                          </h4>
                        </div>
                        <span style={{
                          background: totalLiveCount > 0 ? '#dcfce7' : '#f1f5f9',
                          color: totalLiveCount > 0 ? '#15803d' : '#64748b',
                          border: `1px solid ${totalLiveCount > 0 ? '#bbf7d0' : '#e2e8f0'}`,
                          padding: '4px 10px',
                          borderRadius: '99px',
                          fontSize: '12px',
                          fontWeight: '800',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px'
                        }}>
                          <span style={{
                            width: '6px',
                            height: '6px',
                            borderRadius: '50%',
                            background: totalLiveCount > 0 ? '#22c55e' : '#94a3b8'
                          }} />
                          {targetLiveDate === todayDate ? `${totalLiveCount} بصمة حية بالفرع` : `${branchTargetPunches.length} بصمة مسجلة بالفرع`}
                        </span>
                      </div>

                      {isBranchExpanded && (
                        <div style={{ fontSize: '13px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {branchEmps.length === 0 ? (
                            <span style={{ color: 'var(--muted, #94a3b8)', textAlign: 'center', padding: '12px 0' }}>
                              لا يوجد موظفين مسجلين بهذا الفرع.
                            </span>
                          ) : (
                            branchEmps.map((emp) => {
                              if (!emp || !emp.id) return null;
                              const rawActive = (targetLiveDate === todayDate)
                                ? (state?.activeShifts?.[emp.id] ||
                                   state?.activeShifts?.[String(emp.id)] ||
                                   (emp.code && state?.activeShifts?.[emp.code]) ||
                                   (emp.code && state?.activeShifts?.[String(emp.code)]) ||
                                   Object.values(state?.activeShifts || {}).find(s =>
                                     s && (
                                       String(s.employeeId) === String(emp.id) ||
                                       (emp.code && (String(s.employeeId) === String(emp.code) || String(s.employeeCode) === String(emp.code)))
                                     )
                                   ))
                                : null;
                              const rawActiveDate = rawActive?.date ? String(rawActive.date).slice(0, 10) : targetLiveDate;
                              const rawActiveEpoch = rawActive?.startEpoch || (rawActive?.createdAt ? new Date(rawActive.createdAt).getTime() : (rawActive?.date && rawActive?.timeIn ? new Date(`${rawActive.date}T${rawActive.timeIn.slice(0, 5)}:00`).getTime() : 0));
                              const isCrossMidnightActive = Boolean(
                                rawActive &&
                                rawActiveDate < targetLiveDate &&
                                rawActiveEpoch > 0 &&
                                (Date.now() - rawActiveEpoch) < 30 * 3600 * 1000
                              );
                              const isShiftTarget = rawActive && (rawActiveDate === targetLiveDate || isCrossMidnightActive);
                              const isActiveInThisBranch = rawActive && isShiftTarget && isEmployeeActive(emp) && (String(rawActive.branchId || emp.branchId) === String(b.id));
                              const isActiveInOtherBranch = rawActive && isShiftTarget && isEmployeeActive(emp) && !isActiveInThisBranch;

                              const empTargetPunchesInThisBranch = punches.filter((p) => {
                                if (!p) return false;
                                const pDate = String(p.date || p.timestamp || '').slice(0, 10);
                                if (pDate !== targetLiveDate) return false;
                                if (String(p.employeeId) !== String(emp.id)) return false;
                                if (p.branchId) return String(p.branchId) === String(b.id);
                                return String(emp.branchId) === String(b.id);
                              });

                              const onLeaveToday = allLeaves.some(
                                (r) => r && String(r.employeeId) === String(emp.id) && (r.status === 'approved' || r.adminApproved) && (r.type === 'leave' || r.type === 'leave_request') && r.startDate <= targetLiveDate && r.endDate >= targetLiveDate
                              );

                              const daySched = getEmployeeDaySchedule(emp.id, targetLiveDate, state);
                              const isOffToday = daySched?.type === 'off' || daySched?.isOff === true;
                              const isSwapped = Boolean(daySched?.isSwapped);

                              let statusText = targetLiveDate === todayDate ? 'لم يبصم بهذا الفرع' : 'لم يسجل حضور بالفرع';
                              let badgeBg = '#fff1f2';
                              let badgeColor = '#e11d48';
                              let badgeBorder = '#fecdd3';

                              if (isActiveInThisBranch) {
                                const isNightShift = isCrossMidnightActive || (rawActive.date && rawActive.date < targetLiveDate);
                                if (rawActive.isOnBreak || rawActive.isPaused) {
                                  statusText = isNightShift ? '⏸️ في استراحة (وردية ليلية 🌙)' : '⏸️ في استراحة';
                                  badgeBg = '#fffbeb';
                                  badgeColor = '#b45309';
                                  badgeBorder = '#fde68a';
                                } else {
                                  statusText = isNightShift
                                    ? `🟢 حاضر حالياً (وردية ليلية 🌙 بدأت ${rawActive.timeIn})`
                                    : '🟢 حاضر حالياً';
                                  badgeBg = '#ecfdf5';
                                  badgeColor = '#047857';
                                  badgeBorder = '#a7f3d0';
                                }
                              } else if (isActiveInOtherBranch) {
                                const otherBranchObj = branches.find((br) => br && String(br.id) === String(rawActive?.branchId));
                                const isNightShift = isCrossMidnightActive || (rawActive.date && rawActive.date < targetLiveDate);
                                statusText = `🏢 بوردية ${isNightShift ? 'ليلية 🌙 ' : ''}بفرع ${otherBranchObj ? otherBranchObj.name : 'آخر'}`;
                                badgeBg = '#f1f5f9';
                                badgeColor = '#475569';
                                badgeBorder = '#e2e8f0';
                              } else if (empTargetPunchesInThisBranch.length > 0) {
                                statusText = targetLiveDate === todayDate ? '🟢 تم الحضور اليوم' : `✔️ سجل حضور (${empTargetPunchesInThisBranch[0].timeIn || 'مسجل'})`;
                                badgeBg = '#f0f9ff';
                                badgeColor = '#0284c7';
                                badgeBorder = '#bae6fd';
                              } else if (onLeaveToday) {
                                statusText = '🏖️ إجازة معتمدة';
                                badgeBg = '#f0fdf4';
                                badgeColor = '#16a34a';
                                badgeBorder = '#bbf7d0';
                              } else if (isOffToday) {
                                if (isSwapped) {
                                  statusText = (
                                    <div style={{ textAlign: 'center' }}>
                                      <div>🔄 💤 راحة متبدلة</div>
                                      <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 600, marginTop: '1px' }}>
                                        {daySched.swappedWithName ? `بديل عن ${daySched.swappedWithName}` : ''}
                                        {daySched.prevType === 'shift' && daySched.prevStart ? ` (كانت وردية ${daySched.prevStart})` : ''}
                                      </div>
                                    </div>
                                  );
                                  badgeBg = '#fffbeb';
                                  badgeColor = '#b45309';
                                  badgeBorder = '#fde68a';
                                } else {
                                  statusText = '💤 راحة أسبوعية (OFF)';
                                  badgeBg = '#f8fafc';
                                  badgeColor = '#64748b';
                                  badgeBorder = '#e2e8f0';
                                }
                              } else if (isSwapped && daySched?.start) {
                                statusText = (
                                  <div style={{ textAlign: 'center' }}>
                                    <div>🔄 وردية متبدلة ({daySched.start} – {daySched.end || ''})</div>
                                    <div style={{ fontSize: '9.5px', color: '#92400e', fontWeight: 600, marginTop: '1px' }}>
                                      {daySched.swappedWithName ? `بديل عن ${daySched.swappedWithName}` : ''}
                                      {daySched.prevType === 'off' ? ' (كانت راحة)' : (daySched.prevStart ? ` (سابقاً: ${daySched.prevStart})` : '')}
                                    </div>
                                  </div>
                                );
                                badgeBg = '#fef3c7';
                                badgeColor = '#b45309';
                                badgeBorder = '#fcd34d';
                              }

                              const secOnDate = (state?.secondments || []).find((s) => {
                                if (!s || s.status === 'RECALLED' || s.status === 'CANCELLED' || s.isDeleted) return false;
                                const isEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
                                if (!isEmp) return false;
                                const sDate = s.startDate ? String(s.startDate).slice(0, 10) : '';
                                const eDate = s.endDate ? String(s.endDate).slice(0, 10) : '9999-12-31';
                                return targetLiveDate >= sDate && targetLiveDate <= eDate;
                              });

                              return (
                                <div
                                  key={emp.id}
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    padding: '8px 12px',
                                    borderRadius: '10px',
                                    background: 'var(--surface-muted, #f8fafc)',
                                    border: '1px solid var(--border, #f1f5f9)'
                                  }}
                                >
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                    <span style={{ fontWeight: '700', color: 'var(--text, #0f172a)', fontSize: '13.5px' }}>
                                      👤 {emp.name}
                                    </span>
                                    {secOnDate && (
                                      <span style={{
                                        fontSize: '10px',
                                        color: '#0284c7',
                                        background: '#e0f2fe',
                                        border: '1px solid #bae6fd',
                                        padding: '1px 6px',
                                        borderRadius: '4px',
                                        fontWeight: '800',
                                        width: 'fit-content'
                                      }}>
                                        🔄 {String(secOnDate.targetBranchId) === String(b.id)
                                          ? `منتدب من ${secOnDate.homeBranchName || 'الفرع الأصلي'}`
                                          : `منتدب إلى ${secOnDate.targetBranchName || 'فرع آخر'}`}
                                      </span>
                                    )}
                                  </div>
                                  <span style={{
                                    background: badgeBg,
                                    color: badgeColor,
                                    border: `1px solid ${badgeBorder}`,
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    fontSize: '11.5px',
                                    fontWeight: '800'
                                  }}>
                                    {statusText}
                                  </span>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        );
      })()}

      {/* ── 3.5 Absent Employees Card Today ── */}
      {(() => {
        const targetAbsentDate = selectedAbsentDate || todayDate;
        const allLeaves = [...(state?.leaveRequests || []), ...(state?.requests || [])];
        const absentEmpsToday = employees.filter((emp) => {
          if (!emp || !emp.id) return false;
          const rawActive = (targetAbsentDate === todayDate)
            ? (state?.activeShifts?.[emp.id] ||
               state?.activeShifts?.[String(emp.id)] ||
               (emp.code && state?.activeShifts?.[emp.code]) ||
               (emp.code && state?.activeShifts?.[String(emp.code)]) ||
               Object.values(state?.activeShifts || {}).find(s =>
                 s && (String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code)))
               ))
            : null;
          const rawActiveDate = rawActive?.date ? String(rawActive.date).slice(0, 10) : targetAbsentDate;
          const rawActiveEpoch = rawActive?.startEpoch || (rawActive?.createdAt ? new Date(rawActive.createdAt).getTime() : (rawActive?.date && rawActive?.timeIn ? new Date(`${rawActive.date}T${rawActive.timeIn.slice(0, 5)}:00`).getTime() : 0));
          const isCrossMidnightActive = Boolean(
            rawActive &&
            rawActiveDate < targetAbsentDate &&
            rawActiveEpoch > 0 &&
            (Date.now() - rawActiveEpoch) < 30 * 3600 * 1000
          );
          const isShiftToday = rawActive && (rawActiveDate === targetAbsentDate || isCrossMidnightActive);
          if (rawActive && isShiftToday) return false;
          const hasPunchedToday = punches.some((p) => p && (String(p.employeeId) === String(emp.id) || (emp.code && String(p.employeeCode) === String(emp.code))) && (
            String(p.date || '').slice(0, 10) === targetAbsentDate ||
            (p.timestamp && String(p.timestamp).slice(0, 10) === targetAbsentDate)
          ));
          if (hasPunchedToday) return false;
          const onLeaveToday = allLeaves.some(
            (r) => r && String(r.employeeId) === String(emp.id) && (r.status === 'approved' || r.adminApproved) && (r.type === 'leave' || r.type === 'leave_request') && r.startDate <= targetAbsentDate && r.endDate >= targetAbsentDate
          );
          if (onLeaveToday) return false;
          const daySched = getEmployeeDaySchedule(emp.id, targetAbsentDate, state);
          if (daySched?.type === 'off' || daySched?.isOff === true) return false; // Employee is on rest day / OFF today!
          return true;
        });

        return (
          <div
            style={{
              padding: isCardExpanded('absentToday') ? '22px 24px' : '14px 20px',
              marginBottom: '22px',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              borderTop: '3.5px solid var(--danger)',
              background: 'var(--surface)',
              borderRadius: '18px',
              boxShadow: 'var(--shadow)',
              transition: 'all 0.2s ease'
            }}
          >
            <div 
              onClick={() => toggleCard('absentToday')}
              style={{ 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center', 
                marginBottom: isCardExpanded('absentToday') ? '16px' : '0', 
                flexWrap: 'wrap', 
                gap: '10px',
                cursor: 'pointer',
                userSelect: 'none'
              }}
              title={isCardExpanded('absentToday') ? 'اضغط لطي قائمة الغائبين' : 'اضغط لعرض قائمة الغائبين'}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{
                  fontSize: '13px',
                  color: 'var(--danger)',
                  display: 'inline-block',
                  transition: 'transform 0.2s ease',
                  transform: isCardExpanded('absentToday') ? 'rotate(180deg)' : 'rotate(0deg)'
                }}>
                  ▼
                </span>
                <h4 style={{ margin: 0, fontSize: '17px', color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800' }}>
                  🚨 الموظفون الغائبون / لم يبصموا {targetAbsentDate === todayDate ? 'اليوم' : ''} ({targetAbsentDate})
                </h4>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--surface, #ffffff)', border: '1px solid var(--border, #cbd5e1)', padding: '4px 10px', borderRadius: '8px', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
                  <label htmlFor="absent-target-date" style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--muted, #64748b)' }}>📅 اليوم المحدد:</label>
                  <input
                    id="absent-target-date"
                    type="date"
                    value={selectedAbsentDate}
                    onChange={(e) => setSelectedAbsentDate(e.target.value)}
                    style={{ border: 'none', background: 'transparent', fontSize: '13px', fontWeight: 'bold', color: 'var(--danger, #dc2626)', cursor: 'pointer', outline: 'none' }}
                  />
                  {selectedAbsentDate !== todayDate && (
                    <button
                      type="button"
                      onClick={() => setSelectedAbsentDate(todayDate)}
                      style={{ border: 'none', background: 'var(--danger, #dc2626)', color: '#ffffff', padding: '3px 8px', borderRadius: '5px', fontSize: '11px', cursor: 'pointer', fontWeight: 'bold' }}
                      title="العودة إلى تاريخ اليوم"
                    >
                      اليوم
                    </button>
                  )}
                </div>

                <span style={{
                  background: 'var(--danger)',
                  color: '#ffffff',
                  padding: '5px 14px',
                  borderRadius: '99px',
                  fontSize: '13px',
                  fontWeight: '800',
                  boxShadow: '0 4px 12px rgba(239, 68, 68, 0.3)'
                }}>
                  {absentEmpsToday.length} {targetAbsentDate === todayDate ? 'موظف غائب اليوم' : 'موظف لم يبصم'}
                </span>
              </div>
            </div>

            {isCardExpanded('absentToday') && (
              absentEmpsToday.length === 0 ? (
              <div style={{
                background: 'var(--primary-tint)',
                color: 'var(--primary-dark)',
                border: '1px solid rgba(13, 148, 136, 0.2)',
                padding: '14px 18px',
                borderRadius: '12px',
                fontSize: '14px',
                fontWeight: 'bold',
                textAlign: 'center'
              }}>
                🟢 لا يوجد موظفين غائبين اليوم - جميع الكوادر مسجلة في وردياتها أو في إجازات معتمدة.
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '14px' }}>
                {absentEmpsToday.map((emp) => {
                  const branchObj = branches.find((b) => b && empBelongsToBranch(emp, b.id));
                  return (
                    <div
                      key={emp.id}
                      style={{
                        background: 'var(--surface-muted)',
                        border: '1px solid var(--border)',
                        borderRight: '4px solid var(--danger)',
                        padding: '12px 16px',
                        borderRadius: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        boxShadow: 'var(--shadow-sm)'
                      }}
                    >
                      <div style={{
                        width: '38px',
                        height: '38px',
                        borderRadius: '10px',
                        background: 'var(--danger-tint)',
                        color: 'var(--danger)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: '900',
                        fontSize: '15px'
                      }}>
                        {emp.name.charAt(0)}
                      </div>
                      <div style={{ overflow: 'hidden' }}>
                        <div style={{ fontWeight: '800', fontSize: '14px', color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {emp.name} <span style={{ fontSize: '11.5px', color: 'var(--muted)' }}>({emp.code})</span>
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
                          {emp.jobTitle} • {branchObj ? `فرع ${branchObj.name}` : 'الإدارة العامة'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })()}

      {/* ── 3.5 Today's Late Employees Card (مطابقة لائحة التأخيرات الرسمية 5 فئات وإظهار تفاصيل التأخير) ── */}
      {(() => {
        const targetDate = selectedLateDate || todayDate;
        const latePolicy = getEffectiveLatePolicy(state);
        const permanentGraceTier = latePolicy?.tiers?.[0] || DEFAULT_LATE_PENALTY_POLICY.tiers[0];
        const permanentGraceMax = permanentGraceTier?.maxMinutes !== undefined ? permanentGraceTier.maxMinutes : 10;
        const monthKey = targetDate.slice(0, 7);
        const arDay = arabicWeekday(targetDate);

        const lateEmployeesToday = [];

        employees.forEach((emp) => {
          if (!emp || !emp.id) return;
          // Check if employee punched in on targetDate or has an active shift strictly on targetDate
          const punchToday = punches.find((p) => p && String(p.employeeId) === String(emp.id) && (
            String(p.date || '').slice(0, 10) === targetDate || 
            (p.timestamp && String(p.timestamp).slice(0, 10) === targetDate)
          ));
          
          const rawActiveShift = (targetDate === todayDate) ? (state?.activeShifts?.[emp.id] || state?.activeShifts?.[String(emp.id)]) : null;
          const isShiftDateToday = rawActiveShift && (
            rawActiveShift.date
              ? String(rawActiveShift.date).slice(0, 10) === targetDate
              : (rawActiveShift.timestamp ? String(rawActiveShift.timestamp).slice(0, 10) === targetDate : false)
          );
          const activeShiftToday = isShiftDateToday ? rawActiveShift : null;
          const timeIn = punchToday?.timeIn || activeShiftToday?.timeIn;

          if (!timeIn) return;
          if (isVariableScheduleEmployee(emp)) return;

          // Find scheduled shift on targetDate
          const sched = getScheduledShiftForDate(emp.id, targetDate, state);
          if (!sched || !sched.start) return;

          const diffMinutes = calculateLatenessMinutes(sched.start, timeIn);
          if (diffMinutes <= 0) return; // حضر في الموعد أو مبكراً

          // Classify into Late Penalty Policy Tier
          const tier = classifyLateTier(diffMinutes, latePolicy) || DEFAULT_LATE_PENALTY_POLICY.tiers[0];
          if (!tier) return;
          const approvedPerm = isApprovedPermissionForDate(emp.id, targetDate, state);

          // Calculate occurrences in this tier for the current month
          const pastCycleIncidents = (state?.lateIncidents || []).filter((inc) => {
            if (!inc) return false;
            if (String(inc.employeeId) !== String(emp.id)) return false;
            if (inc.status === 'cancelled') return false;
            if (inc.date === targetDate) return false; // exclude target record
            if (filterFn && !filterFn(inc.date)) return false;
            const incTier = inc.tierKey || inc.tierId;
            return incTier === tier.id || incTier === tier.key;
          });
          const occurrenceNumber = pastCycleIncidents.length + 1;

          // Fetch rule for this occurrence
          const rule = getPenaltyForOccurrence(tier, occurrenceNumber);

          const effectiveBranchId = sched.branchId || emp.branchId;
          const branchObj = branches.find((b) => b && String(b.id) === String(effectiveBranchId)) || branches.find((b) => b && empBelongsToBranch(emp, b.id));
          const branchName = branchObj ? branchObj.name : 'الفرع الرئيسي';

          const incId = `late_inc_${emp.id}_${targetDate}_${timeIn.replace(':', '')}`;
          const existingInc = (state?.lateIncidents || []).find((i) => i && (i.id === incId || (String(i.employeeId) === String(emp.id) && i.date === targetDate)));

          const reqId = `req_late_${emp.id}_${targetDate}`;
          const penaltyReq = (state?.requests || []).find(
            (r) => r && (r.id === reqId || r.id === `req_${incId}` || (String(r.employeeId) === String(emp.id) && r.date === targetDate && (r.subType === 'lateness' || r.type === 'penalty')))
          );

          let actionType = 'grace';
          let actionTitle = 'سماح';
          let deductionMinutes = 0;
          let penaltyAmount = 0;
          let status = 'pending'; // 'grace_allowed' | 'approved_permission_exempt' | 'approved' | 'waived' | 'pending'

          if (approvedPerm) {
            actionType = 'grace';
            actionTitle = `سماح (${approvedPerm.permType === 'early' ? 'إذن خروج مبكر معتمد' : 'إذن تأخير معتمد'})`;
            deductionMinutes = 0;
            penaltyAmount = 0;
            status = 'approved_permission_exempt';
          } else if (existingInc && (existingInc.status === 'waived' || existingInc.status === 'overridden' || existingInc.overrideReason)) {
            actionType = existingInc.actionType || 'grace';
            actionTitle = existingInc.actionLabel || 'سماح (استثناء إداري)';
            deductionMinutes = parseFloat(existingInc.deductionMinutes) || 0;
            penaltyAmount = computeLatenessFinancialAmount(deductionMinutes, emp, effectiveBranchId);
            status = 'waived';
          } else if (existingInc && existingInc.status === 'approved') {
            actionType = existingInc.actionType;
            actionTitle = existingInc.actionLabel;
            deductionMinutes = parseFloat(existingInc.deductionMinutes) || 0;
            penaltyAmount = computeLatenessFinancialAmount(deductionMinutes, emp, effectiveBranchId);
            status = 'approved';
          } else if (penaltyReq && (penaltyReq.status === 'approved' || penaltyReq.adminApproved)) {
            actionType = rule?.action || 'grace';
            actionTitle = penaltyReq.suggestedAction || rule?.label || 'جزاء تأخير';
            deductionMinutes = parseFloat(penaltyReq.deductionMinutes !== undefined ? penaltyReq.deductionMinutes : (rule?.deductionMinutes || 0)) || 0;
            penaltyAmount = computeLatenessFinancialAmount(deductionMinutes, emp, effectiveBranchId);
            status = 'approved';
          } else if (penaltyReq && (penaltyReq.status === 'rejected' || penaltyReq.status === 'waived')) {
            actionType = 'grace';
            actionTitle = 'سماح (قبول عذر)';
            deductionMinutes = 0;
            penaltyAmount = 0;
            status = 'waived';
          } else if (tier?.id === 'tier_0_10' || rule?.action === 'grace') {
            actionType = 'grace';
            actionTitle = tier?.id === 'tier_0_10' ? 'سماح دائم باللائحة (بدون خصم)' : `سماح لائحي (المرة #${occurrenceNumber} في الفئة)`;
            deductionMinutes = 0;
            penaltyAmount = 0;
            status = 'grace_allowed';
          } else {
            actionType = rule?.action || 'grace';
            actionTitle = rule?.label || 'سماح';
            deductionMinutes = rule?.deductionMinutes || 0;
            penaltyAmount = computeLatenessFinancialAmount(deductionMinutes, emp, effectiveBranchId);
            status = 'pending';
          }

          // Allowed grace count in this tier
          const graceCountInTier = (tier?.penalties || []).filter((p) => p && p.action === 'grace').length;

          lateEmployeesToday.push({
            emp,
            incId,
            reqId,
            shiftId: punchToday?.id || activeShiftToday?.id || '',
            date: targetDate,
            branchId: effectiveBranchId,
            branchName,
            scheduledStart: sched.start,
            timeIn,
            diffMinutes,
            tier,
            occurrenceNumber,
            graceCountInTier,
            rule,
            actionType,
            actionTitle,
            deductionMinutes,
            penaltyAmount,
            status,
            approvedPerm,
            penaltyReq,
            existingInc
          });
        });

        // Summary Counts
        const totalLate = lateEmployeesToday.length;
        const permanentGraceCount = lateEmployeesToday.filter((i) => i?.tier?.id === 'tier_0_10').length;
        const conditionalGraceCount = lateEmployeesToday.filter((i) => i?.tier?.id !== 'tier_0_10' && (i.actionType === 'grace' || i.status === 'grace_allowed') && !i.approvedPerm).length;
        const deductionCount = lateEmployeesToday.filter((i) => (i.deductionMinutes || 0) > 0 && !i.approvedPerm && i.status !== 'waived').length;
        const permissionCount = lateEmployeesToday.filter((i) => i.approvedPerm).length;
        const totalDeductionMinutes = lateEmployeesToday.reduce((acc, i) => acc + (i.status !== 'waived' && !i.approvedPerm ? (i.deductionMinutes || 0) : 0), 0);
        const totalPenaltyAmount = lateEmployeesToday.reduce((acc, i) => acc + (i.status !== 'waived' && !i.approvedPerm ? (i.penaltyAmount || 0) : 0), 0);

        // Filtered list by Tab and Search
        const filteredLateEmployees = lateEmployeesToday.filter((item) => {
          if (lateFilterMode === 'deduction') {
            if (item.deductionMinutes <= 0 || item.approvedPerm || item.status === 'waived') return false;
          } else if (lateFilterMode === 'grace') {
            if (item.deductionMinutes > 0 || item.approvedPerm) return false;
          } else if (lateFilterMode === 'exempt') {
            if (!item.approvedPerm) return false;
          }

          if (lateSearchQuery.trim()) {
            const q = lateSearchQuery.toLowerCase().trim();
            const matchesName = (item.emp?.name || '').toLowerCase().includes(q);
            const matchesCode = (item.emp?.code || '').includes(q);
            if (!matchesName && !matchesCode) return false;
          }

          return true;
        });

        // Handlers
        const handleApplyLatePenalty = async (item) => {
          const targetIncId = item.incId;
          const targetReqId = item.reqId;
          const emp = item.emp || {};
          if (!emp.id) return;

          const updatedInc = {
            id: targetIncId,
            employeeId: emp.id,
            employeeCode: emp.code || '',
            employeeName: emp.name || '',
            jobTitle: emp.jobTitle || '',
            branchId: item.branchId,
            branchName: item.branchName,
            shiftId: item.shiftId,
            date: item.date,
            scheduledStartTime: item.scheduledStart,
            actualPunchInTime: item.timeIn,
            lateMinutes: item.diffMinutes,
            tierId: item.tier?.id || 'tier_0_10',
            tierKey: item.tier?.key || item.tier?.id || 'tier_0_10',
            tierName: item.tier?.name || 'فئة التأخير',
            tierColor: item.tier?.color || '#0d9488',
            occurrenceNumber: item.occurrenceNumber,
            actionType: item.rule.action,
            actionLabel: item.rule.label,
            deductionMinutes: item.rule.deductionMinutes || 0,
            deductionHours: Math.round(((item.rule.deductionMinutes || 0) / 60) * 100) / 100,
            penaltyAmount: item.penaltyAmount,
            payrollCycleId: item.date.slice(0, 7),
            status: 'approved',
            overrideReason: '',
            permissionRequestId: null,
            updatedAt: new Date().toISOString()
          };

          const existingIncidents = state.lateIncidents || [];
          let foundInc = false;
          const updatedIncidents = existingIncidents.map((inc) => {
            if (inc.id === targetIncId || (String(inc.employeeId) === String(emp.id) && inc.date === item.date)) {
              foundInc = true;
              return { ...inc, ...updatedInc };
            }
            return inc;
          });
          if (!foundInc) updatedIncidents.unshift(updatedInc);

          const updatedReq = {
            id: targetReqId,
            employeeId: emp.id,
            employeeName: emp.name,
            employeeCode: emp.code,
            jobTitle: emp.jobTitle,
            branchId: item.branchId,
            branchName: item.branchName,
            type: 'penalty',
            subType: 'lateness',
            ruleTitle: `جزاء تأخير: ${item.tier.name} (${item.diffMinutes} دقيقة - المرة ${item.occurrenceNumber})`,
            impactType: 'time_deduction',
            deductionMinutes: item.rule.deductionMinutes || 0,
            impactVal: item.rule.deductionMinutes || 0,
            amount: item.penaltyAmount,
            scheduledStart: item.scheduledStart,
            actualIn: item.timeIn,
            latenessMinutes: item.diffMinutes,
            occurrenceNumber: item.occurrenceNumber,
            suggestedAction: item.rule.label,
            reason: `تأخر الموظف بمقدار ${item.diffMinutes} دقيقة عن موعد الوردية (${item.scheduledStart}). المرة #${item.occurrenceNumber} في ${item.tier.name}.`,
            details: `${item.rule.label} | خصم: ${item.rule.deductionMinutes || 0} دقيقة (${item.penaltyAmount} ج.م)`,
            date: item.date,
            payrollCycleId: item.date.slice(0, 7),
            createdAt: new Date().toISOString(),
            targetApproval: 'admin_only',
            branchApproved: true,
            adminApproved: true,
            status: 'approved',
            source: 'dashboard_late_card'
          };

          const existingRequests = state.requests || [];
          let foundReq = false;
          const updatedRequestsList = existingRequests.map((r) => {
            if (r.id === targetReqId || (String(r.employeeId) === String(emp.id) && r.date === item.date && (r.subType === 'lateness' || r.type === 'penalty'))) {
              foundReq = true;
              return { ...r, ...updatedReq };
            }
            return r;
          });
          if (!foundReq) updatedRequestsList.unshift(updatedReq);

          const updatedState = {
            ...state,
            lateIncidents: updatedIncidents,
            requests: updatedRequestsList
          };

          if (setState) setState(updatedState);
          if (saveState) await saveState(updatedState);
          showToast?.(`✅ تم تطبيق الخصم اللائحي (${item.rule.deductionMinutes || 0} دقيقة ~ ${fmt(item.penaltyAmount)} ج.م) على راتب ${emp.name}`);
        };

        const handleWaiveLatePenalty = async (item) => {
          const targetIncId = item.incId;
          const targetReqId = item.reqId;
          const emp = item.emp || {};
          if (!emp.id) return;

          const updatedInc = {
            id: targetIncId,
            employeeId: emp.id,
            employeeCode: emp.code || '',
            employeeName: emp.name || '',
            jobTitle: emp.jobTitle || '',
            branchId: item.branchId,
            branchName: item.branchName,
            shiftId: item.shiftId,
            date: item.date,
            scheduledStartTime: item.scheduledStart,
            actualPunchInTime: item.timeIn,
            lateMinutes: item.diffMinutes,
            tierId: item.tier?.id || 'tier_0_10',
            tierKey: item.tier?.key || item.tier?.id || 'tier_0_10',
            tierName: item.tier?.name || 'فئة التأخير',
            tierColor: item.tier?.color || '#0d9488',
            occurrenceNumber: item.occurrenceNumber,
            actionType: 'grace',
            actionLabel: 'سماح (استثناء إداري)',
            deductionMinutes: 0,
            deductionHours: 0,
            penaltyAmount: 0,
            payrollCycleId: item.date.slice(0, 7),
            status: 'waived',
            overrideReason: 'تم قبول العذر واستثناء الموظف من الإدارة العليا بدون خصم',
            permissionRequestId: null,
            updatedAt: new Date().toISOString()
          };

          const existingIncidents = state.lateIncidents || [];
          let foundInc = false;
          const updatedIncidents = existingIncidents.map((inc) => {
            if (inc.id === targetIncId || (String(inc.employeeId) === String(emp.id) && inc.date === item.date)) {
              foundInc = true;
              return { ...inc, ...updatedInc };
            }
            return inc;
          });
          if (!foundInc) updatedIncidents.unshift(updatedInc);

          const updatedReq = {
            id: targetReqId,
            employeeId: emp.id,
            employeeName: emp.name,
            employeeCode: emp.code,
            jobTitle: emp.jobTitle,
            branchId: item.branchId,
            branchName: item.branchName,
            type: 'penalty',
            subType: 'lateness',
            ruleTitle: `استثناء جزاء تأخير: ${item.tier.name}`,
            impactType: 'time_deduction',
            deductionMinutes: 0,
            impactVal: 0,
            amount: 0,
            scheduledStart: item.scheduledStart,
            actualIn: item.timeIn,
            latenessMinutes: item.diffMinutes,
            occurrenceNumber: item.occurrenceNumber,
            suggestedAction: 'سماح (قبول عذر)',
            reason: `تم قبول عذر التأخير واستثناء الموظف بدون تطبيق خصم مالي.`,
            details: `تم الإعفاء من الخصم وقبول العذر`,
            date: item.date,
            payrollCycleId: item.date.slice(0, 7),
            createdAt: new Date().toISOString(),
            targetApproval: 'admin_only',
            branchApproved: true,
            adminApproved: true,
            status: 'waived',
            source: 'dashboard_late_card'
          };

          const existingRequests = state.requests || [];
          let foundReq = false;
          const updatedRequestsList = existingRequests.map((r) => {
            if (r.id === targetReqId || (String(r.employeeId) === String(emp.id) && r.date === item.date && (r.subType === 'lateness' || r.type === 'penalty'))) {
              foundReq = true;
              return { ...r, ...updatedReq };
            }
            return r;
          });
          if (!foundReq) updatedRequestsList.unshift(updatedReq);

          const updatedState = {
            ...state,
            lateIncidents: updatedIncidents,
            requests: updatedRequestsList
          };

          if (setState) setState(updatedState);
          if (saveState) await saveState(updatedState);
          showToast?.(`🛡️ تم قبول العذر واستثناء الموظف ${emp.name} بدون أي خصم مالي`);
        };

        const openLateEditModal = (item) => {
          setLateEditModalItem(item);
          setLateEditDeductionMins(item.deductionMinutes || 0);
          setLateEditReason(item.existingInc?.overrideReason || '');
        };

        const handleSaveCustomPenalty = async () => {
          if (!lateEditModalItem) return;
          const item = lateEditModalItem;
          const emp = item.emp || {};
          if (!emp.id) return;
          const mins = parseFloat(lateEditDeductionMins) || 0;
          const penaltyAmt = computeLatenessFinancialAmount(mins, emp, item.branchId);

          const targetIncId = item.incId;
          const targetReqId = item.reqId;

          const updatedInc = {
            id: targetIncId,
            employeeId: emp.id,
            employeeCode: emp.code || '',
            employeeName: emp.name || '',
            jobTitle: emp.jobTitle || '',
            branchId: item.branchId,
            branchName: item.branchName,
            shiftId: item.shiftId,
            date: item.date,
            scheduledStartTime: item.scheduledStart,
            actualPunchInTime: item.timeIn,
            lateMinutes: item.diffMinutes,
            tierId: item.tier?.id || 'tier_0_10',
            tierKey: item.tier?.key || item.tier?.id || 'tier_0_10',
            tierName: item.tier?.name || 'فئة التأخير',
            tierColor: item.tier?.color || '#0d9488',
            occurrenceNumber: item.occurrenceNumber,
            actionType: mins > 0 ? 'deduction' : 'grace',
            actionLabel: mins > 0 ? `خصم ${mins} دقيقة (تعديل إداري)` : 'سماح (استثناء إداري)',
            deductionMinutes: mins,
            deductionHours: Math.round((mins / 60) * 100) / 100,
            penaltyAmount: penaltyAmt,
            payrollCycleId: item.date.slice(0, 7),
            status: 'modified',
            overrideReason: lateEditReason.trim() || 'تعديل إداري مخصص من لوحة التحكم',
            updatedAt: new Date().toISOString()
          };

          const existingIncidents = state.lateIncidents || [];
          let foundInc = false;
          const updatedIncidents = existingIncidents.map((inc) => {
            if (inc.id === targetIncId || (String(inc.employeeId) === String(emp.id) && inc.date === item.date)) {
              foundInc = true;
              return { ...inc, ...updatedInc };
            }
            return inc;
          });
          if (!foundInc) updatedIncidents.unshift(updatedInc);

          const updatedReq = {
            id: targetReqId,
            employeeId: emp.id,
            employeeName: emp.name,
            employeeCode: emp.code,
            jobTitle: emp.jobTitle,
            branchId: item.branchId,
            branchName: item.branchName,
            type: 'penalty',
            subType: 'lateness',
            ruleTitle: `جزاء تأخير مخصص: ${item.tier.name}`,
            impactType: 'time_deduction',
            deductionMinutes: mins,
            impactVal: mins,
            amount: penaltyAmt,
            scheduledStart: item.scheduledStart,
            actualIn: item.timeIn,
            latenessMinutes: item.diffMinutes,
            occurrenceNumber: item.occurrenceNumber,
            suggestedAction: `خصم ${mins} دقيقة`,
            reason: lateEditReason.trim() || `تعديل إداري: خصم ${mins} دقيقة`,
            details: `خصم ${mins} دقيقة (${penaltyAmt} ج.م)`,
            date: item.date,
            payrollCycleId: item.date.slice(0, 7),
            createdAt: new Date().toISOString(),
            targetApproval: 'admin_only',
            branchApproved: true,
            adminApproved: true,
            status: 'approved',
            source: 'dashboard_late_card'
          };

          const existingRequests = state.requests || [];
          let foundReq = false;
          const updatedRequestsList = existingRequests.map((r) => {
            if (r.id === targetReqId || (String(r.employeeId) === String(emp.id) && r.date === item.date && (r.subType === 'lateness' || r.type === 'penalty'))) {
              foundReq = true;
              return { ...r, ...updatedReq };
            }
            return r;
          });
          if (!foundReq) updatedRequestsList.unshift(updatedReq);

          const updatedState = {
            ...state,
            lateIncidents: updatedIncidents,
            requests: updatedRequestsList
          };

          if (setState) setState(updatedState);
          if (saveState) await saveState(updatedState);
          setLateEditModalItem(null);
          showToast?.(`✅ تم حفظ التعديل اللائحي وتحديث الخصم إلى ${mins} دقيقة (~ ${fmt(penaltyAmt)} ج.م)`);
        };

        return (
          <div
            style={{
              padding: isCardExpanded('lateToday') ? '24px' : '14px 20px',
              marginBottom: '22px',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              borderRadius: '18px',
              boxShadow: 'var(--shadow)',
              transition: 'all 0.2s ease'
            }}
          >
            
            {/* Header */}
            <div 
              onClick={() => toggleCard('lateToday')}
              style={{ 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'center', 
                marginBottom: isCardExpanded('lateToday') ? '18px' : '0', 
                flexWrap: 'wrap', 
                gap: '12px',
                cursor: 'pointer',
                userSelect: 'none'
              }}
              title={isCardExpanded('lateToday') ? 'اضغط لطي جدول المتأخرين' : 'اضغط لعرض جدول المتأخرين وتفاصيل الخصم'}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{
                  fontSize: '13px',
                  color: 'var(--accent, #ea580c)',
                  display: 'inline-block',
                  transition: 'transform 0.2s ease',
                  transform: isCardExpanded('lateToday') ? 'rotate(180deg)' : 'rotate(0deg)'
                }}>
                  ▼
                </span>
                <div>
                  <h4 style={{ margin: 0, fontSize: '17px', color: 'var(--accent, #ea580c)', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800' }}>
                    🏃‍♂️ موظفو اليوم المتأخرون عن مواعيد العمل المجدولة ({targetDate})
                  </h4>
                  {isCardExpanded('lateToday') && (
                    <div style={{ fontSize: '13px', color: 'var(--accent, #d97706)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span>⏱️ فترة السماح الدائم باللائحة: <strong>حتى {permanentGraceMax} دقائق</strong> (سماح دائم بدون أي خصم).</span>
                      <span style={{ background: 'var(--accent-tint, rgba(245, 158, 11, 0.15))', color: 'var(--accent, #d97706)', padding: '2px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: '700', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                        تكرارات الفئات الأعلى تخضع للسماح المشروط والخصم اللائحي (5 فئات)
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--surface, #ffffff)', border: '1px solid var(--border, #cbd5e1)', padding: '4px 10px', borderRadius: '8px', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
                  <label htmlFor="late-target-date" style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--muted, #64748b)' }}>📅 اليوم المحدد:</label>
                  <input
                    id="late-target-date"
                    type="date"
                    value={selectedLateDate}
                    onChange={(e) => setSelectedLateDate(e.target.value)}
                    style={{ border: 'none', background: 'transparent', fontSize: '13px', fontWeight: 'bold', color: 'var(--accent, #ea580c)', cursor: 'pointer', outline: 'none' }}
                  />
                  {selectedLateDate !== todayDate && (
                    <button
                      type="button"
                      onClick={() => setSelectedLateDate(todayDate)}
                      style={{ border: 'none', background: 'var(--accent, #ea580c)', color: '#ffffff', padding: '3px 8px', borderRadius: '5px', fontSize: '11px', cursor: 'pointer', fontWeight: 'bold' }}
                      title="العودة إلى تاريخ اليوم"
                    >
                      اليوم
                    </button>
                  )}
                </div>

                <span style={{ background: lateEmployeesToday.length > 0 ? '#ea580c' : 'var(--success, #16a34a)', color: '#ffffff', padding: '5px 16px', borderRadius: '99px', fontSize: '13.5px', fontWeight: 'bold', boxShadow: '0 2px 8px rgba(0,0,0,0.1)' }}>
                  {lateEmployeesToday.length} {targetDate === todayDate ? 'موظف تأخر اليوم' : 'موظف متأخر'}
                </span>
                {deductionCount > 0 && (
                  <span style={{ background: 'var(--danger, #dc2626)', color: '#ffffff', padding: '5px 14px', borderRadius: '99px', fontSize: '13px', fontWeight: 'bold' }}>
                    ⚠️ {deductionCount} مستحق خصم
                  </span>
                )}
              </div>
            </div>

            {isCardExpanded('lateToday') && (
              <>
                {/* 5-Tier Policy Metrics Mini-Cards Banner */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', marginBottom: '18px' }}>
              <div style={{ background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #10b981' }}>
                <div style={{ fontSize: '11.5px', color: '#10b981', fontWeight: '700' }}>🟢 0 – 10 دقائق</div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>{permanentGraceCount} <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--muted)' }}>حالة</span></div>
                <div style={{ fontSize: '11px', color: '#10b981' }}>سماح دائم (بدون خصم)</div>
              </div>

              <div style={{ background: 'rgba(59, 130, 246, 0.12)', border: '1px solid rgba(59, 130, 246, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #3b82f6' }}>
                <div style={{ fontSize: '11.5px', color: '#3b82f6', fontWeight: '700' }}>🔵 11 – 15 دقيقة</div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>
                  {lateEmployeesToday.filter((i) => i?.tier?.id === 'tier_11_15').length} <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--muted)' }}>حالة</span>
                </div>
                <div style={{ fontSize: '11px', color: '#3b82f6' }}>سماح حتى 3 مرات</div>
              </div>

              <div style={{ background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #f59e0b' }}>
                <div style={{ fontSize: '11.5px', color: '#f59e0b', fontWeight: '700' }}>🟠 16 – 30 دقيقة</div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>
                  {lateEmployeesToday.filter((i) => i?.tier?.id === 'tier_16_30').length} <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--muted)' }}>حالة</span>
                </div>
                <div style={{ fontSize: '11px', color: '#f59e0b' }}>سماح حتى مرتين</div>
              </div>

              <div style={{ background: 'rgba(234, 88, 12, 0.12)', border: '1px solid rgba(234, 88, 12, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #ea580c' }}>
                <div style={{ fontSize: '11.5px', color: '#ea580c', fontWeight: '700' }}>🔴 31 – 60 دقيقة</div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>
                  {lateEmployeesToday.filter((i) => i?.tier?.id === 'tier_31_60').length} <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--muted)' }}>حالة</span>
                </div>
                <div style={{ fontSize: '11px', color: '#ea580c' }}>سماح مرة واحدة</div>
              </div>

              <div style={{ background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #dc2626' }}>
                <div style={{ fontSize: '11.5px', color: '#ef4444', fontWeight: '700' }}>🟣 أكثر من 60 دقيقة</div>
                <div style={{ fontSize: '18px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>
                  {lateEmployeesToday.filter((i) => i?.tier?.id === 'tier_over_60').length} <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--muted)' }}>حالة</span>
                </div>
                <div style={{ fontSize: '11px', color: '#ef4444' }}>خصم فوري مباشر</div>
              </div>

              <div style={{ background: 'rgba(147, 51, 234, 0.12)', border: '1px solid rgba(147, 51, 234, 0.3)', borderRadius: '10px', padding: '10px 12px', borderRight: '4px solid #9333ea' }}>
                <div style={{ fontSize: '11.5px', color: '#a855f7', fontWeight: '700' }}>💸 إجمالي الخصم المالي لليوم</div>
                <div style={{ fontSize: '17px', fontWeight: '800', color: 'var(--text)', margin: '2px 0' }}>
                  {totalDeductionMinutes} دقيقة
                </div>
                <div style={{ fontSize: '11.5px', color: '#a855f7', fontWeight: '700' }}>
                  ~ {fmt(totalPenaltyAmount)} ج.م
                </div>
              </div>
            </div>

            {/* Filter Tabs & Search Bar */}
            {lateEmployeesToday.length > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    className={`btn ${lateFilterMode === 'all' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setLateFilterMode('all')}
                    style={{ padding: '6px 14px', fontSize: '12.5px', borderRadius: '8px' }}
                  >
                    الكل ({totalLate})
                  </button>
                  <button
                    className={`btn ${lateFilterMode === 'deduction' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setLateFilterMode('deduction')}
                    style={{ padding: '6px 14px', fontSize: '12.5px', borderRadius: '8px', background: lateFilterMode === 'deduction' ? '#dc2626' : undefined, color: lateFilterMode === 'deduction' ? '#fff' : undefined }}
                  >
                    ⚠️ مستحق عليهم خصم ({deductionCount})
                  </button>
                  <button
                    className={`btn ${lateFilterMode === 'grace' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setLateFilterMode('grace')}
                    style={{ padding: '6px 14px', fontSize: '12.5px', borderRadius: '8px', background: lateFilterMode === 'grace' ? '#16a34a' : undefined, color: lateFilterMode === 'grace' ? '#fff' : undefined }}
                  >
                    🟢 حالات السماح ({permanentGraceCount + conditionalGraceCount})
                  </button>
                  {permissionCount > 0 && (
                    <button
                      className={`btn ${lateFilterMode === 'exempt' ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => setLateFilterMode('exempt')}
                      style={{ padding: '6px 14px', fontSize: '12.5px', borderRadius: '8px' }}
                    >
                      🛡️ أذونات معتمدة ({permissionCount})
                    </button>
                  )}
                </div>

                <div style={{ position: 'relative', minWidth: '220px' }}>
                  <input
                    type="text"
                    placeholder="🔍 بحث باسم الموظف أو الكود..."
                    value={lateSearchQuery}
                    onChange={(e) => setLateSearchQuery(e.target.value)}
                    style={{ width: '100%', padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface-muted)', color: 'var(--text)', fontSize: '12.5px' }}
                  />
                  {lateSearchQuery && (
                    <button
                      onClick={() => setLateSearchQuery('')}
                      style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--muted)', fontSize: '13px' }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Empty State */}
            {lateEmployeesToday.length === 0 ? (
              <div style={{ background: 'var(--primary-light, rgba(13, 148, 136, 0.1))', color: 'var(--primary-dark, #0d9488)', padding: '16px 20px', borderRadius: '12px', fontSize: '14px', fontWeight: 'bold', textAlign: 'center', border: '1px solid var(--border)' }}>
                🟢 ممتاز! لا توجد أي حالات تأخير مسجلة اليوم — جميع الموظفين الذين حضروا التزموا بالمواعيد وفترة السماح المعتمدة باللائحة (حتى {permanentGraceMax} دقائق).
              </div>
            ) : filteredLateEmployees.length === 0 ? (
              <div style={{ background: 'var(--surface-muted)', color: 'var(--muted)', padding: '16px', borderRadius: '10px', textAlign: 'center', fontSize: '13px', border: '1px dashed var(--border)' }}>
                لا توجد حالات تأخير مطابقة لخيارات التصفية الحالية.
              </div>
            ) : (
              /* Late Employees Details Table */
              <div style={{ overflowX: 'auto', borderRadius: '12px', border: '1px solid var(--border)', boxShadow: 'var(--shadow-sm)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'center', background: 'var(--surface)' }}>
                  <thead>
                    <tr style={{ background: 'var(--surface-muted)', color: 'var(--text)', fontWeight: 'bold' }}>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>#</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)', textAlign: 'right' }}>الموظف</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>الفرع المجدول</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>الموعد المجدول</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>وقت البصمة</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>مقدار التأخير والتصنيف</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>سجل التكرار بالفئة</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>الجزاء والخصم اللائحي</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>حالة الإجراء</th>
                      <th style={{ padding: '12px 8px', borderBottom: '2px solid var(--border)' }}>إجراء الإدارة العليا</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLateEmployees.map((item, idx) => {
                      const isPerm = Boolean(item.approvedPerm);
                      const isApproved = item.status === 'approved';
                      const isWaived = item.status === 'waived';
                      const isGraceAllowed = item.status === 'grace_allowed';
                      const isPending = item.status === 'pending';

                      return (
                        <tr key={item.emp?.id || idx} style={{ borderBottom: '1px solid var(--border)', background: isPending && item.deductionMinutes > 0 ? 'var(--primary-tint)' : undefined }}>
                          <td style={{ padding: '12px 8px', color: 'var(--muted)', fontWeight: 'bold' }}>{idx + 1}</td>
                          
                          {/* Employee info with avatar */}
                          <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <div style={{
                                width: '32px',
                                height: '32px',
                                borderRadius: '50%',
                                background: item.tier?.color ? `${item.tier.color}22` : 'var(--danger-tint)',
                                color: item.tier?.color || 'var(--danger)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: '800',
                                fontSize: '13px',
                                flexShrink: 0
                              }}>
                                {item.emp?.name?.charAt(0)}
                              </div>
                              <div>
                                <div style={{ fontWeight: '800', color: 'var(--text)', fontSize: '13.5px' }}>
                                  {item.emp?.name}
                                </div>
                                <div style={{ fontSize: '11.5px', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                  <span style={{ background: 'var(--surface-muted)', padding: '1px 5px', borderRadius: '4px', fontWeight: 'bold', border: '1px solid var(--border)' }}>#{item.emp?.code}</span>
                                  <span>{item.emp?.jobTitle}</span>
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Branch */}
                          <td style={{ padding: '12px 8px' }}>
                            <span style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', color: 'var(--text)', padding: '3px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: '600' }}>
                              📍 {item.branchName}
                            </span>
                          </td>

                          {/* Scheduled Start */}
                          <td style={{ padding: '12px 8px' }}>
                            <span style={{ background: 'var(--surface-muted)', color: 'var(--text)', border: '1px solid var(--border)', padding: '3px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '12.5px' }}>
                              {item.scheduledStart}
                            </span>
                          </td>

                          {/* Punch Time */}
                          <td style={{ padding: '12px 8px' }}>
                            <span style={{ background: 'var(--danger-tint)', color: 'var(--danger)', border: '1px solid var(--danger-border, rgba(239, 68, 68, 0.3))', padding: '3px 8px', borderRadius: '6px', fontWeight: '700', fontSize: '12.5px' }}>
                              {item.timeIn}
                            </span>
                          </td>

                          {/* Lateness & Tier Badge */}
                          <td style={{ padding: '12px 8px' }}>
                            <div style={{ fontWeight: '800', color: item.tier?.color || 'var(--accent)', fontSize: '13.5px' }}>
                              +{item.diffMinutes} دقيقة
                            </div>
                            <span style={{
                              display: 'inline-block',
                              marginTop: '3px',
                              fontSize: '11px',
                              fontWeight: '700',
                              padding: '2px 8px',
                              borderRadius: '12px',
                              background: 'var(--surface-muted)',
                              border: '1px solid var(--border)',
                              color: item.tier?.color || 'var(--text)'
                            }}>
                              {item.tier?.name || 'فئة التأخير'}
                            </span>
                          </td>

                          {/* Tier Occurrence History */}
                          <td style={{ padding: '12px 8px' }}>
                            {item.tier?.id === 'tier_0_10' ? (
                              <span style={{ background: 'var(--success-tint)', color: 'var(--success)', border: '1px solid var(--success)', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: '700' }}>
                                🟢 سماح دائم
                              </span>
                            ) : (
                              <div>
                                <span style={{ fontWeight: '700', fontSize: '12.5px', color: 'var(--text)' }}>
                                  المرة #{item.occurrenceNumber} بالدورة
                                </span>
                                <span style={{ display: 'block', fontSize: '11px', color: item.actionType === 'grace' ? 'var(--success)' : 'var(--danger)', fontWeight: '600', marginTop: '2px' }}>
                                  {item.actionType === 'grace'
                                    ? `(سماح متبقي: ${Math.max(0, item.graceCountInTier - item.occurrenceNumber)})`
                                    : `(تجاوز حد السماح ${item.graceCountInTier})`}
                                </span>
                              </div>
                            )}
                          </td>

                          {/* Action & Financial Deduction */}
                          <td style={{ padding: '12px 8px' }}>
                            {isPerm ? (
                              <span style={{ background: 'var(--primary-light)', color: 'var(--primary-dark)', border: '1px solid var(--border)', padding: '4px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: '700' }}>
                                🛡️ إذن معتمد (معفى)
                              </span>
                            ) : item.deductionMinutes > 0 && !isWaived ? (
                              <div>
                                <span style={{ color: 'var(--danger)', fontWeight: '800', fontSize: '13px', display: 'block' }}>
                                  ⚠️ {item.actionTitle}
                                </span>
                                <span style={{ color: 'var(--danger)', fontSize: '11.5px', fontWeight: '700' }}>
                                  خصم {item.deductionMinutes} دقيقة (~ {fmt(item.penaltyAmount)} ج.م)
                                </span>
                              </div>
                            ) : (
                              <span style={{ background: 'var(--success-tint)', color: 'var(--success)', border: '1px solid var(--success)', padding: '4px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: '700' }}>
                                🟢 سماح (0 دقيقة - 0 ج.م)
                              </span>
                            )}
                          </td>

                          {/* Decision Status Badge */}
                          <td style={{ padding: '12px 8px' }}>
                            {isPerm ? (
                              <span style={{ background: 'var(--primary-tint)', color: 'var(--primary)', border: '1px solid var(--border)', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '11.5px', display: 'inline-block' }}>
                                🛡️ إذن تأخير معتمد
                              </span>
                            ) : isApproved ? (
                              <span style={{ background: 'var(--success-tint)', color: 'var(--success)', border: '1px solid var(--success)', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '11.5px', display: 'inline-block' }}>
                                ✅ تم تطبيق الخصم اللائحي
                              </span>
                            ) : isWaived ? (
                              <span style={{ background: 'var(--surface-muted)', color: 'var(--muted)', border: '1px solid var(--border)', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '11.5px', display: 'inline-block' }}>
                                🕊️ تم قبول العذر (استثناء)
                              </span>
                            ) : isGraceAllowed ? (
                              <span style={{ background: 'var(--success-tint)', color: 'var(--success)', border: '1px solid var(--success)', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '11.5px', display: 'inline-block' }}>
                                🟢 سماح لائحي نظامي
                              </span>
                            ) : (
                              <span style={{ background: 'var(--accent-tint)', color: 'var(--accent)', border: '1px solid var(--border)', padding: '4px 10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '11.5px', display: 'inline-block' }}>
                                ⏳ بانتظار اعتماد الإدارة
                              </span>
                            )}
                          </td>

                          {/* Admin Action Buttons */}
                          <td style={{ padding: '12px 8px' }}>
                            {isPerm ? (
                              <span style={{ fontSize: '11.5px', color: 'var(--primary)', fontWeight: '600' }}>
                                معفى رسمياً
                              </span>
                            ) : isGraceAllowed ? (
                              <span style={{ fontSize: '11.5px', color: 'var(--success)', fontWeight: '600' }}>
                                نظامي طبقاً للائحة
                              </span>
                            ) : isPending && item.deductionMinutes > 0 ? (
                              <div style={{ display: 'flex', gap: '4px', justifyContent: 'center', flexWrap: 'wrap' }}>
                                <button
                                  className="btn btn-start"
                                  style={{ padding: '4px 8px', fontSize: '11.5px', background: 'var(--danger)' }}
                                  onClick={() => handleApplyLatePenalty(item)}
                                  title="تطبيق الخصم اللائحي الفوري على الراتب"
                                >
                                  ⚖️ تطبيق الخصم ({fmt(item.penaltyAmount)} ج.م)
                                </button>
                                <button
                                  className="btn btn-ghost"
                                  style={{ padding: '4px 8px', fontSize: '11.5px', border: '1px solid var(--border)' }}
                                  onClick={() => handleWaiveLatePenalty(item)}
                                  title="قبول العذر واستثناء الموظف بدون خصم مالي"
                                >
                                  🛡️ قبول العذر
                                </button>
                                <button
                                  className="btn btn-ghost"
                                  style={{ padding: '4px 6px', fontSize: '11px', border: '1px solid var(--border)', color: 'var(--accent)' }}
                                  onClick={() => openLateEditModal(item)}
                                  title="تخصيص دقائق أو سبب الخصم"
                                >
                                  ✏️ تعديل
                                </button>
                              </div>
                            ) : isApproved ? (
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                                <span style={{ fontSize: '11.5px', color: 'var(--success)', fontWeight: 'bold' }}>
                                  💸 خصم {item.deductionMinutes} د (~{fmt(item.penaltyAmount)} ج.م)
                                </span>
                                <button
                                  onClick={() => handleWaiveLatePenalty(item)}
                                  style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '11px', textDecoration: 'underline' }}
                                  title="إلغاء الخصم وقبول العذر"
                                >
                                  إعفاء
                                </button>
                              </div>
                            ) : isWaived ? (
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                                <span style={{ fontSize: '11.5px', color: 'var(--muted)', fontWeight: 'bold' }}>
                                  🕊️ معفى بدون خصم
                                </span>
                                {item.deductionMinutes > 0 && (
                                  <button
                                    onClick={() => handleApplyLatePenalty(item)}
                                    style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer', fontSize: '11px', textDecoration: 'underline' }}
                                    title="إعادة تطبيق الخصم"
                                  >
                                    تطبيق
                                  </button>
                                )}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Custom Penalty Override Modal */}
            {lateEditModalItem && (
              <div className="modal-backdrop" onClick={() => setLateEditModalItem(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
                <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', padding: '24px', borderRadius: '16px', maxWidth: '480px', width: '92%', boxShadow: 'var(--shadow-lg)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
                    <h3 style={{ margin: 0, fontSize: '16px', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      ✏️ تخصيص وتعديل جزاء التأخير للموظف
                    </h3>
                    <button onClick={() => setLateEditModalItem(null)} style={{ background: 'none', border: 'none', fontSize: '16px', cursor: 'pointer', color: 'var(--muted)' }}>✕</button>
                  </div>

                  <div style={{ fontSize: '13px', color: 'var(--text)', marginBottom: '14px' }}>
                    <div>الموظف: <strong>{lateEditModalItem.emp.name} ({lateEditModalItem.emp.code})</strong></div>
                    <div>التأخير المسجل: <strong>+{lateEditModalItem.diffMinutes} دقيقة</strong> ({lateEditModalItem.tier.name})</div>
                  </div>

                  <div style={{ marginBottom: '14px' }}>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '6px', color: 'var(--text)' }}>
                      دقائق الخصم المعتمدة:
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={lateEditDeductionMins}
                      onChange={(e) => setLateEditDeductionMins(e.target.value)}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface-muted)', color: 'var(--text)', fontSize: '13px' }}
                    />
                    <span style={{ fontSize: '11.5px', color: '#64748b', marginTop: '4px', display: 'block' }}>
                      القيمة المالية المقدرة: ~ {fmt(computeLatenessFinancialAmount(lateEditDeductionMins, lateEditModalItem.emp, lateEditModalItem.branchId))} ج.م
                    </span>
                  </div>

                  <div style={{ marginBottom: '18px' }}>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '6px', color: '#1e293b' }}>
                      سبب التعديل أو الاستثناء:
                    </label>
                    <textarea
                      rows="3"
                      value={lateEditReason}
                      onChange={(e) => setLateEditReason(e.target.value)}
                      placeholder="اكتب سبب تعديل الجزاء أو الاستثناء لتوثيقه في السجل..."
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px', resize: 'vertical' }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => setLateEditModalItem(null)}
                      style={{ padding: '8px 16px', fontSize: '13px' }}
                    >
                      إلغاء
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={handleSaveCustomPenalty}
                      style={{ padding: '8px 18px', fontSize: '13px', background: '#c2410c', borderColor: '#c2410c' }}
                    >
                      💾 حفظ التعديل اللائحي
                    </button>
                  </div>
                </div>
              </div>
            )}
              </>
            )}

          </div>
        );
      })()}

      {/* ── 3.7 Early Exit & Overtime Approval Cards Today ── */}
      {(() => {
        const earlyExitRequests = (state.requests || []).filter(
          (r) => (r.type === 'early_exit' || r.subType === 'early_exit') && (r.date === todayDate || r.status === 'pending')
        );

        const overtimeRequests = (state.requests || []).filter(
          (r) => r.type === 'overtime' && (r.date === todayDate || r.status === 'pending')
        );

        if (earlyExitRequests.length === 0 && overtimeRequests.length === 0) return null;

        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', marginBottom: '24px' }}>
            {/* Early Exit Card */}
            {earlyExitRequests.length > 0 && (
              <div 
                className="card settings-card" 
                style={{ 
                  padding: isCardExpanded('earlyExit') ? '20px' : '14px 18px', 
                  border: '1px solid rgba(220, 38, 38, 0.25)', 
                  borderTop: '3.5px solid var(--danger)', 
                  background: 'var(--surface)',
                  transition: 'all 0.2s ease'
                }}
              >
                <div 
                  onClick={() => toggleCard('earlyExit')}
                  style={{ 
                    display: 'flex', 
                    justifyContent: 'space-between', 
                    alignItems: 'center', 
                    marginBottom: isCardExpanded('earlyExit') ? '14px' : '0',
                    cursor: 'pointer',
                    userSelect: 'none'
                  }}
                  title={isCardExpanded('earlyExit') ? 'اضغط لطي طلبات الانصراف المبكر' : 'اضغط لعرض طلبات الانصراف المبكر'}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{
                      fontSize: '12px',
                      color: 'var(--danger)',
                      display: 'inline-block',
                      transition: 'transform 0.2s ease',
                      transform: isCardExpanded('earlyExit') ? 'rotate(180deg)' : 'rotate(0deg)'
                    }}>
                      ▼
                    </span>
                    <h4 style={{ margin: 0, fontSize: '15px', color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800' }}>
                      🏃‍♂️ رصد الانصراف المبكر عن موعد الوردية ({earlyExitRequests.length})
                    </h4>
                  </div>
                </div>

                {isCardExpanded('earlyExit') && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {earlyExitRequests.map((req) => {
                      const isApproved = req.status === 'approved' || req.adminApproved;
                      const isWaived = req.status === 'waived';
                      const isPending = req.status === 'pending';

                      return (
                        <div key={req.id} style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px 16px', boxShadow: 'var(--shadow-sm)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
                            <div>
                              <strong style={{ color: 'var(--danger)', fontSize: '14px', fontWeight: '800' }}>👤 {req.employeeName}</strong>
                              <span style={{ fontSize: '12px', color: 'var(--muted)', marginRight: '6px' }}>• فرع {req.branchName}</span>
                              <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                                {req.details || req.reason}
                              </div>
                            </div>
                            <span style={{ fontSize: '12px', color: 'var(--danger)', fontWeight: '800', background: 'var(--danger-tint)', padding: '2px 8px', borderRadius: '6px' }}>
                              {req.earlyMinutes} دقيقة مبكراً
                            </span>
                          </div>

                          <div style={{ marginTop: '12px', display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                            {isPending ? (
                              <>
                                <button
                                  className="btn btn-start"
                                  style={{ padding: '5px 12px', fontSize: '12px', background: 'var(--danger)' }}
                                  onClick={() => onApproveRequest?.(req.id)}
                                  title="تطبيق الجزاء والخصم المالي في حساب الراتب"
                                >
                                  ⚖️ تطبيق الخصم اللائحي {req.amount ? `(${req.amount} ج.م)` : ''}
                                </button>
                                <button
                                  className="btn btn-ghost"
                                  style={{ padding: '5px 12px', fontSize: '12px', border: '1px solid var(--border)' }}
                                  onClick={() => onWaiveEarlyExit ? onWaiveEarlyExit(req.id) : onRejectRequest?.(req.id)}
                                  title="إعفاء الموظف بدون خصم مالي"
                                >
                                  🛡️ إعفاء من الخصم
                                </button>
                                {onSendEarlyExitEmail && (
                                  <button
                                    className="btn btn-outline"
                                    style={{ padding: '5px 12px', fontSize: '12px', color: 'var(--accent)', borderColor: 'var(--accent)' }}
                                    onClick={() => onSendEarlyExitEmail(req.id)}
                                    title="إرسال تنبيه رسمي لبريد الموظف"
                                  >
                                    📧 إرسال إشعار للموظف
                                  </button>
                                )}
                              </>
                            ) : isApproved ? (
                              <span style={{ color: 'var(--success)', fontSize: '12px', fontWeight: '800' }}>✅ تم تطبيق الخصم اللائحي</span>
                            ) : isWaived ? (
                              <span style={{ color: '#0284c7', fontSize: '12px', fontWeight: '800' }}>🛡️ معفى من الخصم المالي</span>
                            ) : (
                              <span style={{ color: 'var(--muted)', fontSize: '12px', fontWeight: '800' }}>❌ مرفوض</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Overtime Card */}
            {overtimeRequests.length > 0 && (
              <div 
                className="card settings-card" 
                style={{ 
                  padding: isCardExpanded('overtime') ? '20px' : '14px 18px', 
                  border: '1px solid rgba(5, 150, 105, 0.25)', 
                  borderTop: '3.5px solid var(--success)', 
                  background: 'var(--surface)',
                  transition: 'all 0.2s ease'
                }}
              >
                <div 
                  onClick={() => toggleCard('overtime')}
                  style={{ 
                    display: 'flex', 
                    justifyContent: 'space-between', 
                    alignItems: 'center', 
                    marginBottom: isCardExpanded('overtime') ? '14px' : '0',
                    cursor: 'pointer',
                    userSelect: 'none'
                  }}
                  title={isCardExpanded('overtime') ? 'اضغط لطي طلبات الساعات الإضافية' : 'اضغط لعرض طلبات الساعات الإضافية'}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{
                      fontSize: '12px',
                      color: 'var(--success-dark)',
                      display: 'inline-block',
                      transition: 'transform 0.2s ease',
                      transform: isCardExpanded('overtime') ? 'rotate(180deg)' : 'rotate(0deg)'
                    }}>
                      ▼
                    </span>
                    <h4 style={{ margin: 0, fontSize: '15px', color: 'var(--success-dark)', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800' }}>
                      ⏱️ طلبات اعتماد الساعات الإضافية ({overtimeRequests.length})
                    </h4>
                  </div>
                </div>

                {isCardExpanded('overtime') && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {overtimeRequests.map((req) => {
                      const isApproved = req.status === 'approved' || req.adminApproved;
                      const isRejected = req.status === 'rejected';
                      const isPending = req.status === 'pending';

                      return (
                        <div key={req.id} style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '12px', padding: '14px 16px', boxShadow: 'var(--shadow-sm)' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
                            <div>
                              <strong style={{ color: 'var(--success-dark)', fontSize: '14px', fontWeight: '800' }}>👤 {req.employeeName}</strong>
                              <span style={{ fontSize: '12px', color: 'var(--muted)', marginRight: '6px' }}>• فرع {req.branchName}</span>
                              <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                                {req.details || req.reason}
                              </div>
                            </div>
                            <span style={{ background: 'var(--success-tint)', color: 'var(--success-dark)', padding: '2px 8px', borderRadius: '6px', fontSize: '12px', fontWeight: '800' }}>
                              +{req.hours} س إضافي
                            </span>
                          </div>

                          <div style={{ marginTop: '12px', display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                            {isPending ? (
                              <>
                                <button
                                  className="btn btn-start"
                                  style={{ padding: '5px 14px', fontSize: '12px', background: 'var(--success)' }}
                                  onClick={() => onApproveRequest?.(req.id)}
                                  title="اعتماد الساعات الإضافية واحتسابها ضمن أجر الراتب"
                                >
                                  ✅ اعتماد الساعات الإضافية (+{req.hours} س بالراتب)
                                </button>
                                <button
                                  className="btn btn-outline"
                                  style={{ padding: '5px 12px', fontSize: '12px', color: 'var(--danger)', borderColor: 'var(--danger)' }}
                                  onClick={() => onRejectRequest?.(req.id)}
                                  title="استبعاد الإضافي وعدم احتسابه بالأجر"
                                >
                                  ❌ استبعاد الإضافي
                                </button>
                              </>
                            ) : isApproved ? (
                              <span style={{ color: 'var(--success)', fontSize: '12px', fontWeight: '800' }}>✅ تم اعتماد الساعات واحتسابها بالراتب</span>
                            ) : (
                              <span style={{ color: 'var(--muted)', fontSize: '12px', fontWeight: '800' }}>❌ تم استبعاد الساعات الإضافية من الأجر</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── 4. Financial Summary & Reports (Collapsible by Default) ── */}
      <div
        style={{
          background: 'var(--surface, #ffffff)',
          border: '1px solid var(--border, #e2e8f0)',
          borderTop: '3.5px solid var(--primary, #0d9488)',
          borderRadius: '18px',
          padding: isCardExpanded('finances') ? '22px 24px' : '14px 20px',
          marginBottom: '24px',
          boxShadow: 'var(--shadow)',
          transition: 'all 0.2s ease'
        }}
      >
        <div 
          onClick={() => toggleCard('finances')}
          style={{ 
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center', 
            marginBottom: isCardExpanded('finances') ? '16px' : '0', 
            flexWrap: 'wrap', 
            gap: '12px',
            cursor: 'pointer',
            userSelect: 'none'
          }}
          title={isCardExpanded('finances') ? 'اضغط لطي التقارير المالية' : 'اضغط لعرض التقارير المالية'}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              fontSize: '13px',
              color: 'var(--primary)',
              display: 'inline-block',
              transition: 'transform 0.2s ease',
              transform: isCardExpanded('finances') ? 'rotate(180deg)' : 'rotate(0deg)'
            }}>
              ▼
            </span>
            <div>
              <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '18px', color: '#1e293b' }}>
                💰 إجمالي الرواتب والتقارير المالية لجميع الموظفين بالشركة
              </h3>
              <span style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px', display: 'block' }}>
                {filterMode === 'custom' 
                  ? `📊 الفترة المخصصة المحددة: من ${customFrom || '...'} إلى ${customTo || '...'}`
                  : `📊 دورة تقفيل شهر (${monthPicker})`}
              </span>
            </div>
          </div>

          <div 
            style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}
            onClick={(e) => e.stopPropagation()}
          >
            <select value={filterMode === 'custom' ? 'custom' : 'month'} onChange={(e) => setFilterMode?.(e.target.value)} style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 'bold' }}>
              <option value="month">📅 الشهر الحالي ({monthPicker})</option>
              <option value="custom">📅 تصفية الفترة المخصصة</option>
            </select>

            {filterMode === 'custom' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--surface-muted)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}>
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom?.(e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }}
                />
                <span style={{ fontSize: '12px', fontWeight: 'bold' }}>إلى</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo?.(e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12px' }}
                />
              </div>
            )}

            <button className="btn btn-start" onClick={exportAllPayrollExcel} style={{ padding: '6px 14px', fontSize: '13px' }}>
              📊 تصدير شيت إكسيل مخصص بالفترة
            </button>
          </div>
        </div>

        {isCardExpanded('finances') && (
          <>
            {/* Financial Cards Grid (Modern High-End Bespoke Styling) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', marginBottom: '16px' }}>
              {/* Card 1: Total Work Hours */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderTop: '3.5px solid var(--primary)', padding: '18px 20px', borderRadius: '16px', boxShadow: 'var(--shadow)', transition: 'all 0.2s ease' }}>
                <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: '700', display: 'block', textAlign: 'right' }}>⏱️ إجمالي ساعات العمل</span>
                <h3 style={{ margin: '8px 0 0 0', fontSize: '26px', fontWeight: '900', color: 'var(--primary)', textAlign: 'right', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>
                  {totalWorkHours} <span style={{ fontSize: '15px', fontWeight: '700', color: 'var(--muted)' }}>ساعة</span>
                </h3>
              </div>

              {/* Card 2: Total Base Earnings */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderTop: '3.5px solid #0284c7', padding: '18px 20px', borderRadius: '16px', boxShadow: 'var(--shadow)', transition: 'all 0.2s ease' }}>
                <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: '700', display: 'block', textAlign: 'right' }}>💼 إجمالي المستحقات الأساسية</span>
                <h3 style={{ margin: '8px 0 0 0', fontSize: '26px', fontWeight: '900', color: '#0284c7', textAlign: 'right', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>
                  {totalBaseEarnings.toFixed(2)} <span style={{ fontSize: '15px', fontWeight: '700', color: 'var(--muted)' }}>ج.م</span>
                </h3>
              </div>

              {/* Card 3: Total Bonuses */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderTop: '3.5px solid var(--success)', padding: '18px 20px', borderRadius: '16px', boxShadow: 'var(--shadow)', transition: 'all 0.2s ease' }}>
                <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: '700', display: 'block', textAlign: 'right' }}>🎁 إجمالي المكافآت</span>
                <h3 style={{ margin: '8px 0 0 0', fontSize: '26px', fontWeight: '900', color: 'var(--success)', textAlign: 'right', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>
                  +{totalBonuses.toFixed(2)} <span style={{ fontSize: '15px', fontWeight: '700', color: 'var(--muted)' }}>ج.م</span>
                </h3>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1.8fr 1fr', gap: '16px', marginBottom: '24px' }}>
              {/* Card 4: Solid Teal Hero Banner - Total Paid Net Salaries */}
              <div style={{
                background: 'linear-gradient(135deg, var(--primary-dark) 0%, var(--primary) 100%)',
                color: '#ffffff',
                padding: '22px 26px',
                borderRadius: '16px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                boxShadow: '0 8px 24px -4px rgba(13, 148, 136, 0.35)',
                border: '1px solid rgba(255, 255, 255, 0.15)'
              }}>
                <span style={{ fontSize: '13.5px', color: 'rgba(255, 255, 255, 0.95)', fontWeight: '700', textAlign: 'right' }}>
                  💳 إجمالي رواتب الشركة المدفوعة (صافي المرتبات)
                </span>
                <h2 style={{ margin: '8px 0 0 0', fontSize: '32px', fontWeight: '900', textAlign: 'right', color: '#ffffff', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>
                  {totalNetSalaries.toFixed(2)} <span style={{ fontSize: '18px', fontWeight: '700', color: 'rgba(255, 255, 255, 0.85)' }}>ج.م</span>
                </h2>
              </div>

              {/* Card 5: Total Deductions */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderTop: '3.5px solid var(--danger)', padding: '18px 20px', borderRadius: '16px', boxShadow: 'var(--shadow)', transition: 'all 0.2s ease' }}>
                <span style={{ fontSize: '13px', color: 'var(--muted)', fontWeight: '700', display: 'block', textAlign: 'right' }}>📉 إجمالي الخصومات والجزاءات</span>
                <h3 style={{ margin: '8px 0 0 0', fontSize: '26px', fontWeight: '900', color: 'var(--danger)', textAlign: 'right', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>
                  -{totalDeductions.toFixed(2)} <span style={{ fontSize: '15px', fontWeight: '700', color: 'var(--muted)' }}>ج.م</span>
                </h3>
              </div>
            </div>

            {/* Income & Expenses Summary Bar */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRight: '4px solid var(--success)', padding: '16px 18px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
                <span style={{ fontSize: '12.5px', color: 'var(--muted)', fontWeight: '700' }}>🟢 إجمالي الإيرادات المسجلة</span>
                <h4 style={{ margin: '6px 0 0 0', color: 'var(--success)', fontWeight: '900', fontSize: '18px', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>{totalIncome.toLocaleString()} ج.م</h4>
              </div>
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRight: '4px solid var(--danger)', padding: '16px 18px', borderRadius: '14px', boxShadow: 'var(--shadow-sm)' }}>
                <span style={{ fontSize: '12.5px', color: 'var(--muted)', fontWeight: '700' }}>🔴 إجمالي المصروفات المسجلة</span>
                <h4 style={{ margin: '6px 0 0 0', color: 'var(--danger)', fontWeight: '900', fontSize: '18px', fontFamily: "'Plus Jakarta Sans', 'Cairo', sans-serif" }}>{totalExpenses.toLocaleString()} ج.م</h4>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default React.memo(Dashboard);
