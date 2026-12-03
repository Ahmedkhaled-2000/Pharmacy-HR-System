import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { fmt, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { useUI } from '../../context/UIContext';
import { notifyOnPenaltyApplied } from '../../utils/gmailService';
import { createDatePredicate, getCycleDateRange } from '../../utils/periodEngine';
import AdjustmentUnitInputCard from '../common/AdjustmentUnitInputCard';
import {
  computeAdjustmentMonetaryBreakdown,
  formatAdjustmentDisplayForRole,
  buildAdjustmentPayrollDescription,
  normalizeAdjustmentUnitType
} from '../../utils/adjustmentCalculationEngine';

export default function AdjustmentsModule({
  state,
  setState,
  saveState,
  showToast,
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [filterMode, setFilterMode] = useState('month'); // 'month' | 'all'

  // حساب نطاق دورة الرواتب المعتمدة للشهر المختار (مثل من 26 إلى 25)
  const cycleRange = useMemo(() => {
    return getCycleDateRange(selectedMonth, state?.orgSettings);
  }, [selectedMonth, state?.orgSettings]);

  // دالة التصفية المستقلة بنسبة 100% الخاصة بصفحة المكافآت والخصومات
  const effectiveFilterFn = useMemo(() => {
    if (filterMode === 'all') {
      return () => true;
    }
    return createDatePredicate({
      filterMode: 'month',
      selectedMonth: selectedMonth,
      orgSettings: state?.orgSettings
    });
  }, [filterMode, selectedMonth, state?.orgSettings]);

  // أزرار التحكم السريع بالأشهر
  const handlePrevMonth = () => {
    const [y, m] = selectedMonth.split('-').map(Number);
    const prev = new Date(Date.UTC(y, m - 2, 1));
    setSelectedMonth(prev.toISOString().slice(0, 7));
    setFilterMode('month');
  };

  const handleNextMonth = () => {
    const [y, m] = selectedMonth.split('-').map(Number);
    const next = new Date(Date.UTC(y, m, 1));
    setSelectedMonth(next.toISOString().slice(0, 7));
    setFilterMode('month');
  };

  const handleCurrentMonth = () => {
    setSelectedMonth(new Date().toISOString().slice(0, 7));
    setFilterMode('month');
  };

  // Modal for Viewing Employee Adjustments
  const [inspectEmp, setInspectEmp] = useState(null);

  // Form Modal for Adding Bonus/Deduction
  const [showAddModal, setShowAddModal] = useState(false);
  const [targetEmpId, setTargetEmpId] = useState('');
  const [adjBranchId, setAdjBranchId] = useState('');
  const [adjType, setAdjType] = useState('bonus'); // 'bonus' | 'deduction' | 'penalty'
  const [adjUnitType, setAdjUnitType] = useState('fixed'); // 'fixed' | 'days' | 'hours'
  const [adjAmount, setAdjAmount] = useState('');
  const [adjDate, setAdjDate] = useState(new Date().toISOString().slice(0, 10));
  const [adjReason, setAdjReason] = useState('');

  const employees = state.employees || [];
  const branches = state.branches || [];

  const adjustments = React.useMemo(() => {
    const list = [...(state.adjustments || [])];
    const penaltyReqs = (state.requests || [])
      .filter((r) => (r.type === 'penalty' || r.type === 'adjustment' || r.type === 'disciplinary_penalty' || r.subType === 'disciplinary_penalty') && !String(r.id).startsWith('req_late_inc_') && !String(r.id).startsWith('req_late_') && r.subType !== 'lateness' && (r.status === 'approved' || r.adminApproved) && r.status !== 'cancelled' && r.status !== 'rejected' && r.objection?.status !== 'approved' && !r.isCancelled)
      .map((r) => {
        const emp = employees.find((e) => String(e.id) === String(r.employeeId));
        let amount = parseFloat(r.amount) || 0;
        if (!amount && (r.impactType || r.impactVal)) {
          if (r.impactType === 'fixed_amount') {
            amount = parseFloat(r.impactVal) || 0;
          } else if (r.impactType === 'deduction_days') {
            const salary = emp ? parseFloat(emp.salary) || 0 : 0;
            const workHours = emp ? parseFloat(emp.workHoursPerDay) || 8 : 8;
            const workDays = emp ? parseFloat(emp.workDaysPerMonth) || 26 : 26;
            const dailyRate = workDays > 0 ? (salary * workHours) / workDays : (salary * workHours);
            amount = Math.round(dailyRate * (parseFloat(r.impactVal) || 1) * 100) / 100;
          }
        }
        return {
          id: r.id,
          employeeId: r.employeeId,
          employeeName: r.employeeName || emp?.name || '',
          employeeCode: r.employeeCode || emp?.code || '',
          branchId: r.branchId || emp?.branchId || null,
          type: r.subType === 'bonus' ? 'bonus' : 'penalty',
          amount: amount,
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
          reason: r.reason || r.ruleTitle || r.details || r.notes || 'جزاء إداري',
          details: r.reason || r.ruleTitle || r.details || r.notes || 'جزاء إداري',
          status: r.status,
          createdAt: r.createdAt || new Date().toISOString()
        };
      });

    const map = new Map();
    list.forEach((a) => map.set(String(a.id), a));
    penaltyReqs.forEach((p) => {
      if (!map.has(String(p.id))) {
        map.set(String(p.id), p);
      }
    });
    return Array.from(map.values());
  }, [state.adjustments, state.requests, employees]);

  // Filtered employees list
  const filteredEmployees = employees.filter((emp) => {
    if (selectedBranchId && emp.branchId !== selectedBranchId && (!emp.branchesDetails || !emp.branchesDetails.some(bd => bd.branchId === selectedBranchId))) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      const matchName = (emp.name || '').toLowerCase().includes(q);
      const matchNickname = (emp.nickname || '').toLowerCase().includes(q);
      const matchCode = (emp.code || '').toLowerCase().includes(q);
      if (!matchName && !matchNickname && !matchCode) return false;
    }
    return true;
  });

  // Calculate totals for the filtered period
  const periodAdjs = adjustments.filter((a) => a.date && effectiveFilterFn(a.date));
  const totalBonuses = periodAdjs.filter((a) => a.type === 'bonus').reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);
  const totalDeductions = periodAdjs.filter((a) => a.type === 'deduction' || a.type === 'penalty').reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);

  const handleAddAdjustment = async (e) => {
    e.preventDefault();
    const rawQty = parseFloat(adjAmount) || 0;
    const empObj = employees.find((item) => item.id === targetEmpId);
    const breakdown = computeAdjustmentMonetaryBreakdown({
      emp: empObj,
      branchId: adjBranchId || empObj?.branchId || null,
      date: adjDate,
      unitType: adjUnitType,
      unitValue: rawQty,
      explicitAmount: adjUnitType === 'fixed' ? rawQty : null,
      state
    });

    if (!targetEmpId || breakdown.amount <= 0 || !adjReason.trim()) {
      showToast?.('يرجى اختيار الموظف وإدخال قيمة/مدة وسبب المكافأة/الخصم بشكل صحيح');
      return;
    }

    const performAdd = async () => {
      const desc = buildAdjustmentPayrollDescription({
        kind: adjType,
        unitType: breakdown.unitType,
        unitValue: breakdown.unitValue,
        amount: breakdown.amount,
        reason: adjReason.trim()
      });
      const newAdj = {
        id: `adj_${Date.now()}`,
        employeeId: targetEmpId,
        employeeName: empObj?.name || '',
        employeeCode: empObj?.code || '',
        branchId: adjBranchId || empObj?.branchId || null,
        branchName: breakdown.branchName || '',
        type: adjType,
        unitType: breakdown.unitType,
        unitValue: breakdown.unitValue,
        daysCount: breakdown.unitType === 'days' ? breakdown.unitValue : undefined,
        hoursCount: breakdown.unitType === 'hours' ? breakdown.unitValue : undefined,
        hideFinancialEquivalentFromBranch: breakdown.unitType !== 'fixed',
        amount: breakdown.amount,
        date: adjDate,
        reason: adjReason.trim(),
        details: adjReason.trim(),
        description: desc,
        createdBy: 'admin',
        createdAt: new Date().toISOString()
      };

      const updatedAdjs = [newAdj, ...(state.adjustments || [])];
      const updatedState = { ...state, adjustments: updatedAdjs };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      setShowAddModal(false);
      setAdjAmount('');
      setAdjReason('');
      setAdjUnitType('fixed');
      showToast?.(`✅ تم تسجيل ${adjType === 'bonus' ? 'المكافأة' : 'الخصم'} (${breakdown.amount} ج.م) بنجاح للموظف ${empObj?.name}`);

      if (adjType === 'deduction' || adjType === 'penalty') {
        const branchObj = branches.find(b => b.id === (adjBranchId || empObj?.branchId));
        notifyOnPenaltyApplied?.({
          state: updatedState,
          emp: empObj,
          penalty: {
            actionTitle: adjType === 'penalty' ? 'جزاء مالي مباشر' : 'خصم إداري مباشر',
            amount: breakdown.amount,
            date: adjDate,
            reason: adjReason.trim()
          },
          branchName: branchObj?.name || empObj?.branchName,
          source: 'adjustment'
        })?.catch?.(() => { });
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: adjType === 'bonus' ? 'إضافة مكافأة مالية مباشرة' : 'إضافة خصم / جزاء مالي مباشر',
        actionDetails: `الموظف: ${empObj?.name || targetEmpId} - (${breakdown.formulaText})`,
        onExecute: performAdd
      });
    } else {
      await performAdd();
    }
  };

  const handleDeleteAdjustment = async (adjId) => {
    const targetAdj = (state.adjustments || []).find((a) => String(a.id) === String(adjId)) ||
      (state.requests || []).find((r) => String(r.id) === String(adjId));
    const isPenalty = targetAdj?.type === 'penalty' || targetAdj?.type === 'disciplinary_penalty' || targetAdj?.type === 'lateness' || targetAdj?.type === 'deduction';

    const isConfirmed = await showConfirm({
      title: 'حذف البند الإداري / الجزاء',
      message: 'هل أنت متأكد من رغبتك في حذف وإلغاء هذا الجزاء / البند الإداري نهائياً من سجلات النظام؟',
      confirmText: 'حذف نهائي',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    const performDelete = async () => {
      const updatedAdjs = (state.adjustments || []).filter((a) => String(a.id) !== String(adjId));
      const updatedReqs = (state.requests || []).filter((r) => String(r.id) !== String(adjId));
      const updatedNotifs = (state.notifications || []).filter((n) => String(n.requestId) !== String(adjId) && String(n.id) !== String(adjId));
      const updatedDeleted = [...(state._deletedIds || []), String(adjId)];
      const updatedState = {
        ...state,
        adjustments: updatedAdjs,
        requests: updatedReqs,
        notifications: updatedNotifs,
        _deletedIds: updatedDeleted
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('🗑️ تم حذف وإلغاء الجزاء / البند المالي بنجاح نهائياً');
    };

    if (executeWithOwnerGuard) {
      const locks = state.orgSettings?.ownerModificationLocks || {};
      const chosenLockKey = isPenalty && locks.lockDeletePenalties ? 'lockDeletePenalties' : 'lockDirectBonusDeduction';
      executeWithOwnerGuard({
        lockKey: chosenLockKey,
        actionTitle: isPenalty ? 'حذف وإلغاء جزاء مالي / عقوبة' : 'حذف وإلغاء بند مالي / مكافأة',
        actionDetails: `معرف البند: ${adjId} · الموظف: ${targetAdj?.employeeName || targetAdj?.employeeId || ''}`,
        onExecute: performDelete
      });
    } else {
      await performDelete();
    }
  };

  return (
    <div style={{ fontFamily: "'Tajawal', sans-serif" }}>
      {/* Top Banner & Action Controls */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            📝 إدارة المكافآت والخصومات الشاملة
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            تسجيل واستعراض كافة الحوافز والمكافآت والخصومات لكافة موظفي الصيدليات
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button className="btn btn-start" onClick={() => setShowAddModal(true)}>
            ➕ إضافة مكافأة أو خصم لموظف
          </button>
        </div>
      </div>

      {/* Metric Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '16px' }}>
        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '16px 20px', borderRadius: '14px' }}>
          <div style={{ fontSize: '13px', color: '#166534', fontWeight: 'bold' }}>
            🎁 إجمالي المكافآت ({filterMode === 'all' ? 'كافة السجلات' : selectedMonth})
          </div>
          <div style={{ fontSize: '24px', fontWeight: '900', color: '#15803d', marginTop: '4px' }}>
            +{fmt(totalBonuses)} ج.م
          </div>
        </div>

        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', padding: '16px 20px', borderRadius: '14px' }}>
          <div style={{ fontSize: '13px', color: '#991b1b', fontWeight: 'bold' }}>
            ✂️ إجمالي الخصومات ({filterMode === 'all' ? 'كافة السجلات' : selectedMonth})
          </div>
          <div style={{ fontSize: '24px', fontWeight: '900', color: '#dc2626', marginTop: '4px' }}>
            -{fmt(totalDeductions)} ج.م
          </div>
        </div>

        <div style={{ background: '#e6f7f5', border: '1px solid #0d9488', padding: '16px 20px', borderRadius: '14px' }}>
          <div style={{ fontSize: '13px', color: '#0f766e', fontWeight: 'bold' }}>
            ⚖️ صافي تسويات {filterMode === 'all' ? 'كافة الفترات' : 'الشهر'}
          </div>
          <div style={{ fontSize: '24px', fontWeight: '900', color: '#0d9488', marginTop: '4px' }}>
            {fmt(totalBonuses - totalDeductions)} ج.م
          </div>
        </div>
      </div>

      {/* Filter Controls Bar */}
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '14px 18px', borderRadius: '14px', marginBottom: '12px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: '1 1 200px' }}>
          <input
            type="text"
            placeholder="🔍 بحث باسم الموظف أو الكود..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13.5px' }}
          />
        </div>

        <div>
          <select value={selectedBranchId} onChange={(e) => setSelectedBranchId(e.target.value)} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13.5px' }}>
            <option value="">-- جميع الفروع --</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name} ({b.branchCode})</option>
            ))}
          </select>
        </div>

        {/* أدوات التبديل السريع للشهر المستقل */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handlePrevMonth}
            title="الشهر السابق"
            style={{ padding: '6px 10px', fontSize: '13px', fontWeight: 700 }}
          >
            ◀ السابق
          </button>

          <input
            type="month"
            value={selectedMonth}
            onChange={(e) => {
              setSelectedMonth(e.target.value);
              setFilterMode('month');
            }}
            style={{ padding: '7px 10px', borderRadius: '8px', border: '1.5px solid #0d9488', fontSize: '13px', fontWeight: 800, background: '#f0fdfa', color: '#0f766e' }}
          />

          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleNextMonth}
            title="الشهر التالي"
            style={{ padding: '6px 10px', fontSize: '13px', fontWeight: 700 }}
          >
            التالي ▶
          </button>

          <button
            type="button"
            onClick={handleCurrentMonth}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid #0d9488',
              background: selectedMonth === new Date().toISOString().slice(0, 7) && filterMode === 'month' ? '#0d9488' : '#ffffff',
              color: selectedMonth === new Date().toISOString().slice(0, 7) && filterMode === 'month' ? '#ffffff' : '#0d9488',
              fontWeight: 700,
              fontSize: '12.5px',
              cursor: 'pointer'
            }}
          >
            ⭐ الشهر الحالي
          </button>

          <button
            type="button"
            onClick={() => setFilterMode(prev => prev === 'all' ? 'month' : 'all')}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid var(--border)',
              background: filterMode === 'all' ? '#334155' : '#f8fafc',
              color: filterMode === 'all' ? '#ffffff' : '#475569',
              fontWeight: 700,
              fontSize: '12.5px',
              cursor: 'pointer'
            }}
          >
            {filterMode === 'all' ? '📅 العودة لفلتر الشهر' : '📁 عرض كافة السجلات'}
          </button>
        </div>
      </div>

      {/* Cycle Range Info Badge */}
      {filterMode === 'month' && cycleRange && (
        <div style={{
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          padding: '8px 14px',
          borderRadius: '10px',
          marginBottom: '20px',
          fontSize: '12.5px',
          color: '#475569',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap'
        }}>
          <span style={{ fontWeight: 800, color: '#0d9488' }}>📅 دورة الرواتب والتسويات المعتمدة:</span>
          <span>من <strong>{cycleRange.startDate}</strong> إلى <strong>{cycleRange.endDate}</strong> ({cycleRange.daysCount} يوماً)</span>
          {cycleRange.isCustom && <span className="badge badge-warning">دورة مخصصة</span>}
        </div>
      )}

      {/* Employees Grid List */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '14px' }}>
        {filteredEmployees.map((emp) => {
          const empAdjs = adjustments.filter((a) => (String(a.employeeId) === String(emp.id) || a.employeeId === 'all') && a.date && effectiveFilterFn(a.date));
          const empBonuses = empAdjs.filter((a) => a.type === 'bonus').reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);
          const empDeductions = empAdjs.filter((a) => a.type === 'deduction' || a.type === 'penalty').reduce((acc, a) => acc + (parseFloat(a.amount) || 0), 0);

          return (
            <div
              key={emp.id}
              onClick={() => setInspectEmp(emp)}
              style={{
                background: '#fff',
                border: '1px solid var(--border)',
                borderRadius: '14px',
                padding: '16px',
                cursor: 'pointer',
                transition: 'transform 0.15s, box-shadow 0.15s',
                boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
              }}
              onMouseEnter={(e) => (e.currentTarget.style.transform = 'translateY(-2px)')}
              onMouseLeave={(e) => (e.currentTarget.style.transform = 'translateY(0)')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
                <div className="emp-avatar-circle" style={{ width: '46px', height: '46px' }}>
                  {emp.photoUrl ? <img src={emp.photoUrl} alt={getEmpDisplayName(emp)} className="emp-img" /> : <span>{getEmpDisplayName(emp).charAt(0)}</span>}
                </div>
                <div>
                  <h4 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '15px' }}>{getEmpDisplayName(emp)}</h4>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                    {emp.jobTitle} · كود: {emp.code}
                    {emp.nickname && emp.nickname.trim() !== emp.name?.trim() && ` · (${emp.name})`}
                  </span>
                </div>
              </div>

              <div style={{ background: 'var(--surface-muted)', padding: '10px 14px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                <div>مكافآت: <strong style={{ color: '#16a34a' }}>+{fmt(empBonuses)}</strong></div>
                <div>خصومات: <strong style={{ color: '#dc2626' }}>-{fmt(empDeductions)}</strong></div>
              </div>

              <div style={{ marginTop: '10px', textAlign: 'center', fontSize: '12.5px', color: '#0d9488', fontWeight: 'bold' }}>
                👁️ انقر لمعاينة التفاصيل والتعديل ({empAdjs.length} بند)
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal 1: Employee Details Modal */}
      {inspectEmp && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '1050px', width: '96%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontFamily: 'Cairo' }}>
                📝 سجل مكافآت وخصومات: {getEmpDisplayName(inspectEmp)} ({inspectEmp.code})
              </h3>
              <button className="btn btn-ghost" onClick={() => setInspectEmp(null)}>✕ إغلاق</button>
            </div>

            {(() => {
              const empAdjs = adjustments.filter((a) => (String(a.employeeId) === String(inspectEmp.id) || a.employeeId === 'all') && a.date && effectiveFilterFn(a.date));
              return (
                <div>
                  <div className="table-responsive">
                    <table className="bylaws-table" style={{ fontSize: '13px' }}>
                      <thead>
                        <tr>
                          <th>التاريخ</th>
                          <th>نوع الإجراء</th>
                          <th>المبلغ (ج.م)</th>
                          <th>السبب والتفاصيل</th>
                          <th>إجراءات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {empAdjs.length === 0 ? (
                          <tr><td colSpan="5" style={{ textAlign: 'center', padding: '20px', color: 'var(--muted)' }}>لا توجد مكافآت أو خصومات مسجلة لهذا الموظف.</td></tr>
                        ) : (
                          empAdjs.map((a) => (
                            <tr key={a.id}>
                              <td>{a.date}</td>
                              <td>
                                <span className={`badge ${a.type === 'bonus' ? 'badge-success' : 'badge-danger'}`}>
                                  {a.type === 'bonus' ? '➕ مكافأة' : '➖ خصم'}
                                </span>
                              </td>
                              <td style={{ fontWeight: 'bold' }}>
                                <div>{fmt(a.amount)} ج.م</div>
                                {normalizeAdjustmentUnitType(a) !== 'fixed' && (
                                  <div style={{ fontSize: '11px', color: '#64748b' }}>
                                    {formatAdjustmentDisplayForRole(a, 'admin').secondaryNote}
                                  </div>
                                )}
                              </td>
                              <td>{a.reason || a.details || '—'}</td>
                              <td>
                                <button className="icon-btn danger" title="حذف البند" onClick={() => handleDeleteAdjustment(a.id)}>
                                  🗑️
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Modal 2: Add New Adjustment Form */}
      {showAddModal && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '750px', width: '96%', padding: '28px' }}>
            <h3 style={{ margin: '0 0 16px', fontFamily: 'Cairo' }}>➕ إضافة مكافأة أو خصم لموظف</h3>

            <form onSubmit={handleAddAdjustment}>
              <div className="field" style={{ marginBottom: '14px' }}>
                <label>اختر الموظف</label>
                <select
                  value={targetEmpId}
                  onChange={(e) => {
                    setTargetEmpId(e.target.value);
                    setAdjBranchId('');
                  }}
                  required
                >
                  <option value="">-- اختر الموظف --</option>
                  {employees.filter(isEmployeeActive).map((e) => (
                    <option key={e.id} value={e.id}>{getEmpDisplayName(e)} ({e.code})</option>
                  ))}
                </select>
              </div>

              {/* Branch selection dropdown for multi-branch employees */}
              {(() => {
                const empObj = employees.find((item) => item.id === targetEmpId);
                if (empObj && empObj.branchesDetails && empObj.branchesDetails.length > 1) {
                  return (
                    <div className="field" style={{ marginBottom: '14px' }}>
                      <label>تخصيص للفرع (أو الإدارة العليا)</label>
                      <select value={adjBranchId} onChange={(e) => setAdjBranchId(e.target.value)}>
                        <option value="">🏢 الإدارة العليا / جميع الفروع (كلي)</option>
                        {empObj.branchesDetails.map((bd) => {
                          const bObj = branches.find((b) => b.id === bd.branchId);
                          return (
                            <option key={bd.branchId} value={bd.branchId}>
                              فرع: {bObj ? bObj.name : bd.branchId}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  );
                }
                return null;
              })()}

              <AdjustmentUnitInputCard
                kind={adjType}
                onChangeKind={(nextK) => setAdjType(nextK === 'bonus' ? 'bonus' : 'deduction')}
                unitType={adjUnitType}
                onChangeUnitType={(nextU) => {
                  setAdjUnitType(nextU);
                  setAdjAmount('');
                }}
                unitValue={adjAmount}
                onChangeUnitValue={setAdjAmount}
                date={adjDate}
                onChangeDate={setAdjDate}
                reason={adjReason}
                onChangeReason={setAdjReason}
                viewerRole="admin"
                emp={employees.find((item) => item.id === targetEmpId) || null}
                branchId={adjBranchId || null}
                state={state}
                showQuickReasons
              />

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '16px' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowAddModal(false)}>إلغاء</button>
                <button type="submit" className="btn btn-start">💾 تسجيل الإجراء</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
