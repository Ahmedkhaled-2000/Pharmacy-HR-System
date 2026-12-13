import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmt } from '../../utils/formatters';
import {
  FIXED_SALARY_LOGIC_OPTIONS,
  computeBranchPreviewRates,
  getFixedLogicBadgeLabel,
  normalizeFixedSalaryConfig,
  runWhatIfCycleSimulation
} from '../../utils/wageFormHelper';
import { normalizeBranchAllowancesHelper } from '../../utils/wagePolicyHelper';

const WAGE_MODE_LABELS = {
  fixed_salary: '💼 راتب ثابت أساسي',
  monthly_hourly: '⏱️ نظام الساعات / الشهري'
};

export function WhatIfSalarySimulatorModal({
  isOpen,
  onClose,
  state,
  editingEmp,
  simulatedEmployee,
  initialMonthStr
}) {
  const [selectedCycle, setSelectedCycle] = useState(initialMonthStr || '');

  useEffect(() => {
    if (isOpen) {
      setSelectedCycle(initialMonthStr || '');
    }
  }, [isOpen, initialMonthStr]);

  const effectiveCycle = selectedCycle || initialMonthStr || new Date().toISOString().slice(0, 7);

  const simResult = useMemo(() => {
    if (!isOpen || !simulatedEmployee) return null;
    try {
      return runWhatIfCycleSimulation({
        state: state || {},
        editingEmp,
        simulatedEmployee,
        monthStr: effectiveCycle
      });
    } catch (err) {
      console.error('What-If simulation error:', err);
      return { error: err?.message || 'تعذر تشغيل المحاكاة' };
    }
  }, [isOpen, state, editingEmp, simulatedEmployee, effectiveCycle]);

  if (!isOpen) return null;

  const current = simResult?.currentSummary || null;
  const simulated = simResult?.simulatedSummary || null;
  const delta = simResult?.deltaNetSalary || 0;

  const renderSummaryColumn = (title, badgeText, badgeBg, badgeColor, borderColor, summary) => {
    if (!summary) {
      return (
        <div
          style={{
            background: '#f8fafc',
            border: '1.5px dashed #cbd5e1',
            borderRadius: '12px',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            textAlign: 'center',
            color: '#64748b',
            minHeight: '220px'
          }}
        >
          <div style={{ fontSize: '24px', marginBottom: '6px' }}>🆕</div>
          <div style={{ fontWeight: 800, color: '#334155' }}>{title}</div>
          <div style={{ fontSize: '12px', marginTop: '4px' }}>
            موظف جديد غير محفوظ بعد في قاعدة البيانات للمقارنة.
          </div>
        </div>
      );
    }

    const modeBadge = summary.wageMode === 'fixed_salary'
      ? `💼 راتب ثابت (${getFixedLogicBadgeLabel(summary.fixedLogicType)})`
      : (summary.wageMode === 'mixed' ? '🔀 مختلط (فروع متعددة)' : '⏱️ نظام الساعات');

    const rows = [
      { label: 'أجر العمل الأساسي', val: `${fmt(summary.baseEarnings || 0)} ج.م`, color: '#0f172a' },
      { label: 'الإضافي المعتمد', val: `${fmt(summary.overtimeEarnings || 0)} ج.م`, color: '#059669' },
      { label: 'إجمالي البدلات', val: `${fmt(summary.totalAllowances || 0)} ج.م`, color: '#0369a1' },
      { label: 'المكافآت', val: `${fmt(summary.totalBonus || 0)} ج.م`, color: '#15803d' },
      { label: 'خصم الغياب', val: `-${fmt(summary.absenceDeduction || 0)} ج.م`, color: '#dc2626' },
      { label: 'خصم التأخير / الالتزام', val: `-${fmt(summary.lateDeduction || 0)} ج.م`, color: '#dc2626' },
      ...(summary.fixedHoursDeficitDeduction > 0
        ? [{ label: 'خصم عجز الساعات', val: `-${fmt(summary.fixedHoursDeficitDeduction)} ج.م`, color: '#b45309' }]
        : []),
      { label: 'إجمالي الاستقطاعات', val: `-${fmt(summary.totalDeduction || 0)} ج.م`, color: '#b91c1c' }
    ];

    return (
      <div
        style={{
          background: '#ffffff',
          border: `1.5px solid ${borderColor}`,
          borderRadius: '14px',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a' }}>{title}</span>
          <span style={{ background: badgeBg, color: badgeColor, padding: '3px 10px', borderRadius: '20px', fontSize: '11.5px', fontWeight: 800 }}>
            {badgeText}
          </span>
        </div>

        <div style={{ fontSize: '12px', color: '#475569', background: '#f8fafc', padding: '6px 10px', borderRadius: '8px', border: '1px solid #e2e8f0', fontWeight: 700 }}>
          {modeBadge}
          {summary.wageMode === 'fixed_salary' && (
            <span style={{ marginRight: '8px', color: '#0f766e' }}>
              • أيام محتسبة: {summary.accomplishedWorkDaysCount || 0} {summary.completedCycle ? '(دورة مكتملة)' : '(حتى تاريخه)'}
            </span>
          )}
        </div>

        <div style={{ background: badgeBg, borderRadius: '10px', padding: '12px', textAlign: 'center', border: `1px solid ${borderColor}` }}>
          <div style={{ fontSize: '11.5px', color: badgeColor, fontWeight: 700 }}>صافي الراتب المستحق</div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: badgeColor, marginTop: '2px' }}>
            {fmt(summary.netSalary || 0)} <span style={{ fontSize: '13px', fontWeight: 700 }}>ج.م</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12.5px' }}>
          {rows.map((r) => (
            <div
              key={r.label}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '5px 0',
                borderBottom: '1px dashed #e2e8f0'
              }}
            >
              <span style={{ color: '#475569', fontWeight: 600 }}>{r.label}</span>
              <span style={{ color: r.color, fontWeight: 800 }}>{r.val}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const modalContent = (
    <div
      className="modal-overlay supreme-modal-backdrop"
      style={{ position: 'fixed', inset: 0, zIndex: 10000005, backgroundColor: 'rgba(15, 23, 42, 0.55)' }}
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="modal-card fade-in"
        style={{
          maxWidth: '880px',
          width: '95%',
          maxHeight: '90vh',
          overflowY: 'auto',
          background: '#ffffff',
          borderRadius: '16px',
          border: '1.5px solid #0d9488',
          padding: '22px',
          boxShadow: '0 16px 40px rgba(15, 23, 42, 0.16)',
          fontFamily: 'Cairo, sans-serif'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1.5px solid #e2e8f0', paddingBottom: '12px', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: 'var(--primary-dark)' }}>
              🧪 محاكي الأثر المالي (What-If) قبل الحفظ
            </h3>
            <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
              مقارنة فورية لصافي راتب الموظف على بيانات الحضور والإجازات الفعلية دون تعديل بيانات النظام حتى تضغط حفظ.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span>دورة المحاكاة:</span>
              <input
                type="month"
                value={effectiveCycle}
                onChange={(e) => setSelectedCycle(e.target.value)}
                style={{ padding: '5px 8px', borderRadius: '8px', border: '1px solid var(--border)', fontWeight: 700, background: 'var(--surface)' }}
              />
            </label>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق المحاكي"
              style={{
                background: '#f1f5f9',
                border: 'none',
                borderRadius: '50%',
                width: '32px',
                height: '32px',
                cursor: 'pointer',
                fontSize: '15px'
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {simResult?.error ? (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '14px', borderRadius: '10px', fontSize: '13px', fontWeight: 700 }}>
            ⚠️ {simResult.error}
          </div>
        ) : (
          <>
            {current && simulated && (
              <div
                style={{
                  background: delta > 0 ? '#f0fdf4' : (delta < 0 ? '#fef2f2' : '#f8fafc'),
                  border: `1.5px solid ${delta > 0 ? '#86efac' : (delta < 0 ? '#fecaca' : '#cbd5e1')}`,
                  borderRadius: '12px',
                  padding: '12px 16px',
                  marginBottom: '16px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}
              >
                <span style={{ fontWeight: 800, fontSize: '13.5px', color: '#0f172a' }}>
                  📊 صافي الفرق المتوقع لدورة ({simResult?.monthStr}):
                </span>
                <span
                  style={{
                    fontSize: '18px',
                    fontWeight: 900,
                    color: delta > 0 ? '#15803d' : (delta < 0 ? '#dc2626' : '#475569')
                  }}
                >
                  {delta > 0 ? `+${fmt(delta)}` : fmt(delta)} ج.م
                </span>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
              {renderSummaryColumn(
                'الوضع الحالي المحفوظ',
                'الحالي',
                '#f1f5f9',
                '#334155',
                '#cbd5e1',
                current
              )}
              {renderSummaryColumn(
                'الوضع المحاكى (الإعدادات المعدلة)',
                'المحاكاة الجديدة',
                '#f0fdfa',
                '#0f766e',
                '#0d9488',
                simulated
              )}
            </div>
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '18px', paddingTop: '12px', borderTop: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '8px' }}>
          <span style={{ fontSize: '11.5px', color: '#64748b' }}>
            ℹ️ هذه محاكاة استرشادية على بيانات الدورة المختارة ولا تغيّر أي بيانات فعلية قبل الحفظ.
          </span>
          <button type="button" className="btn btn-primary" onClick={onClose} style={{ padding: '7px 20px', borderRadius: '8px' }}>
            إغلاق المحاكي
          </button>
        </div>
      </div>
    </div>
  );

  return (typeof document !== 'undefined' && document.body)
    ? createPortal(modalContent, document.body)
    : modalContent;
}

export default function BranchWageModePanel({
  bd,
  idx,
  branchName,
  isPrimary = false,
  isFloatingStaff = false,
  isManagement = false,
  earliestBranchPunchDate = '',
  activeCycle = '',
  globalHireDate = '',
  onChangeBranch,
  onOpenWhatIf
}) {
  const wageMode = bd?.wageMode === 'fixed_salary' ? 'fixed_salary' : 'monthly_hourly';
  const isFixed = wageMode === 'fixed_salary';
  const cfg = normalizeFixedSalaryConfig(
    bd?.fixedSalaryConfig || {},
    {
      salary: bd?.salary,
      workHours: bd?.workHours,
      workDays: bd?.workDays,
      breakHours: bd?.breakHours
    },
    bd?.effectiveFromCycle || activeCycle
  );

  const branchAllowances = useMemo(
    () => normalizeBranchAllowancesHelper(bd, null, { allowRootFallback: false }),
    [bd]
  );
  const [showAllowancesEditor, setShowAllowancesEditor] = useState(
    () =>
      branchAllowances.dailyAllowanceRate > 0 ||
      branchAllowances.fixedMonthlyAllowancesTotal > 0
  );

  const hasHireDateConflict = Boolean(
    bd?.hireDate &&
    earliestBranchPunchDate &&
    String(bd.hireDate).slice(0, 10) > String(earliestBranchPunchDate).slice(0, 10)
  );

  const preview = computeBranchPreviewRates({ ...bd, wageMode, fixedSalaryConfig: cfg });
  const effectiveCycleVal = bd?.effectiveFromCycle || cfg.effectiveFromCycle || activeCycle || '';
  const breakVal = parseFloat(bd?.breakHours) || 0;

  const updateField = (patch) => {
    onChangeBranch?.(idx, patch);
  };

  const updateBranchAllowances = (allowPatch) => {
    const merged = {
      ...branchAllowances,
      ...allowPatch,
      hasExplicitConfig: true
    };
    const norm = normalizeBranchAllowancesHelper({ allowances: merged }, null, { allowRootFallback: false });
    updateField({
      allowances: {
        ...norm,
        hasExplicitConfig: true
      }
    });
  };

  const updateFixedConfig = (cfgPatch) => {
    const nextCfg = normalizeFixedSalaryConfig(
      { ...cfg, ...cfgPatch },
      {
        salary: bd?.salary,
        workHours: bd?.workHours,
        workDays: bd?.workDays,
        breakHours: bd?.breakHours
      },
      effectiveCycleVal
    );
    updateField({
      fixedSalaryConfig: nextCfg,
      ...(cfgPatch.effectiveFromCycle !== undefined ? { effectiveFromCycle: cfgPatch.effectiveFromCycle } : {})
    });
  };

  const handleModeSwitch = (nextMode) => {
    if (nextMode === wageMode) return;
    if (nextMode === 'fixed_salary') {
      const nextCfg = normalizeFixedSalaryConfig(
        {
          ...cfg,
          monthlyBaseSalary: parseFloat(bd?.salary) || cfg.monthlyBaseSalary || 0,
          workHoursPerDay: parseFloat(bd?.workHours) || cfg.workHoursPerDay || 8,
          workDaysPerMonth: parseFloat(bd?.workDays) || cfg.workDaysPerMonth || 26,
          breakHoursPerDay: parseFloat(bd?.breakHours) || cfg.breakHoursPerDay || 0,
          effectiveFromCycle: effectiveCycleVal
        },
        bd,
        effectiveCycleVal
      );
      updateField({
        wageMode: 'fixed_salary',
        effectiveFromCycle: effectiveCycleVal,
        fixedSalaryConfig: nextCfg
      });
    } else {
      updateField({
        wageMode: 'monthly_hourly'
      });
    }
  };

  const netDailyHours = preview.netHours;
  const requiredMinHoursText = cfg.thresholdMode === 'fixed_hours'
    ? `${cfg.thresholdValue} ساعة صافية`
    : `${Math.round((netDailyHours * (cfg.thresholdValue / 100)) * 100) / 100} ساعة صافية (${cfg.thresholdValue}% من ${netDailyHours} س)`;

  return (
    <div
      style={{
        background: isFixed ? '#f8fafc' : 'var(--primary-tint)',
        padding: '16px',
        borderRadius: '12px',
        border: isFixed ? '1.5px solid #0d9488' : '1.5px solid var(--primary-light, #bfdbfe)'
      }}
      dir="rtl"
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <h4 style={{ margin: 0, color: 'var(--primary-dark)', fontFamily: 'Cairo', display: 'flex', alignItems: 'center', gap: '8px' }}>
            💰 بيانات وأجور: {branchName}
          </h4>
          <span className="badge badge-success" style={{ fontSize: '11.5px' }}>
            {isFloatingStaff ? '🌐 فرع تغطية' : (isPrimary ? '🏠 فرع رئيسي نشط' : '🔄 فرع منتدب نشط')}
          </span>
          <span
            style={{
              background: isFixed ? '#ccfbf1' : '#e0f2fe',
              color: isFixed ? '#0f766e' : '#0369a1',
              border: `1px solid ${isFixed ? '#99f6e4' : '#bae6fd'}`,
              padding: '2px 9px',
              borderRadius: '16px',
              fontSize: '11px',
              fontWeight: 800
            }}
          >
            {WAGE_MODE_LABELS[wageMode]}
            {isFixed ? ` • ${getFixedLogicBadgeLabel(cfg.logicType)}` : ''}
          </span>
          {bd?.hireDate && (
            <span
              style={{
                background: '#eff6ff',
                color: '#1d4ed8',
                border: '1px solid #bfdbfe',
                padding: '2px 9px',
                borderRadius: '16px',
                fontSize: '11px',
                fontWeight: 800
              }}
            >
              📅 بداية الاحتساب بالفرع: {bd.hireDate}
            </span>
          )}
        </div>

        {onOpenWhatIf && (
          <button
            type="button"
            onClick={onOpenWhatIf}
            style={{
              background: '#ffffff',
              color: '#0f766e',
              border: '1.5px solid #0d9488',
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '12px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            🧪 محاكي الأثر على الدورة الحالية
          </button>
        )}
      </div>

      {/* Wage Mode Switcher */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '10px',
          marginBottom: '14px'
        }}
      >
        <button
          type="button"
          onClick={() => handleModeSwitch('monthly_hourly')}
          style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: !isFixed ? '2px solid #0284c7' : '1px solid var(--border)',
            background: !isFixed ? '#ffffff' : '#f8fafc',
            color: !isFixed ? '#0369a1' : '#475569',
            textAlign: 'right',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px'
          }}
        >
          <span style={{ fontWeight: 800, fontSize: '13px' }}>
            {!isFixed ? '◉ ' : '○ '}⏱️ نظام الأجر بالساعات / الشهري
          </span>
          <span style={{ fontSize: '11px', color: '#64748b' }}>
            النظام التقليدي المعتمد (سعر الساعة الشهري ÷ صافي الساعات بعد البريك)
          </span>
        </button>

        <button
          type="button"
          onClick={() => handleModeSwitch('fixed_salary')}
          style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: isFixed ? '2px solid #0d9488' : '1px solid var(--border)',
            background: isFixed ? '#ffffff' : '#f8fafc',
            color: isFixed ? '#0f766e' : '#475569',
            textAlign: 'right',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px'
          }}
        >
          <span style={{ fontWeight: 800, fontSize: '13px' }}>
            {isFixed ? '◉ ' : '○ '}💼 نظام الراتب الثابت الأساسي
          </span>
          <span style={{ fontSize: '11px', color: '#64748b' }}>
            راتب شهري ثابت مقسوم على أيام العمل ثم إجمالي الساعات (بدون خصم البريك من الساعة)
          </span>
        </button>
      </div>

      {/* Core 4 Financial Inputs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '12px' }}>
        <div className="field">
          <label style={{ fontWeight: 700, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '6px' }}>
            <span>💰</span>
            <span>{isFixed ? 'الراتب الثابت الأساسي الشهري' : 'سعر الساعة الشهري (الراتب الأساسي)'}</span>
          </label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              type="number"
              value={bd?.salary !== undefined ? bd.salary : ''}
              onChange={(e) => {
                const nextSal = e.target.value;
                updateField({
                  salary: nextSal,
                  ...(isFixed
                    ? {
                        fixedSalaryConfig: {
                          ...cfg,
                          monthlyBaseSalary: parseFloat(nextSal) || 0
                        }
                      }
                    : {})
                });
              }}
              placeholder={isFixed ? '6000' : '650'}
              required
              style={{ paddingLeft: '42px', fontWeight: 'bold', fontSize: '14.5px', height: '42px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#ffffff' }}
            />
            <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#64748b', fontWeight: 600, pointerEvents: 'none' }}>ج.م</span>
          </div>
        </div>

        <div className="field">
          <label style={{ fontWeight: 700, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '6px' }}>
            <span>⏱️</span>
            <span>ساعات العمل اليومية</span>
          </label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              type="number"
              value={bd?.workHours !== undefined ? bd.workHours : ''}
              onChange={(e) => {
                const nextHours = e.target.value;
                updateField({
                  workHours: nextHours,
                  ...(isFixed
                    ? {
                        fixedSalaryConfig: {
                          ...cfg,
                          workHoursPerDay: parseFloat(nextHours) || 8
                        }
                      }
                    : {})
                });
              }}
              placeholder="8"
              required
              style={{ paddingLeft: '40px', fontWeight: 'bold', fontSize: '14.5px', height: '42px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#ffffff' }}
            />
            <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#64748b', fontWeight: 600, pointerEvents: 'none' }}>ساعة</span>
          </div>
        </div>

        <div className="field">
          <label style={{ fontWeight: 700, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '6px' }}>
            <span>📅</span>
            <span>أيام العمل الشهرية</span>
          </label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              type="number"
              value={bd?.workDays !== undefined ? bd.workDays : ''}
              onChange={(e) => {
                const nextDays = e.target.value;
                updateField({
                  workDays: nextDays,
                  ...(isFixed
                    ? {
                        fixedSalaryConfig: {
                          ...cfg,
                          workDaysPerMonth: parseFloat(nextDays) || 26
                        }
                      }
                    : {})
                });
              }}
              placeholder="26"
              required
              style={{ paddingLeft: '38px', fontWeight: 'bold', fontSize: '14.5px', height: '42px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#ffffff' }}
            />
            <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#64748b', fontWeight: 600, pointerEvents: 'none' }}>يوم</span>
          </div>
        </div>

        <div className="field">
          <label style={{ fontWeight: 700, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '6px' }}>
            <span>☕</span>
            <span>ساعات البريك اليومية</span>
          </label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <input
              type="number"
              step="0.25"
              min="0"
              max="12"
              value={bd?.breakHours !== undefined ? bd.breakHours : ''}
              onChange={(e) => {
                const nextBreak = e.target.value;
                updateField({
                  breakHours: nextBreak,
                  ...(isFixed
                    ? {
                        fixedSalaryConfig: {
                          ...cfg,
                          breakHoursPerDay: Math.max(0, parseFloat(nextBreak) || 0)
                        }
                      }
                    : {})
                });
              }}
              placeholder="0"
              style={{ paddingLeft: '38px', fontWeight: 'bold', fontSize: '14.5px', height: '42px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#ffffff' }}
            />
            <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#64748b', fontWeight: 600, pointerEvents: 'none' }}>ساعة</span>
          </div>
        </div>
      </div>

      {/* Per-Branch Hire / Start Date */}
      <div
        style={{
          marginTop: '10px',
          background: '#ffffff',
          border: '1px solid #cbd5e1',
          borderRadius: '10px',
          padding: '8px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>
            📅 تاريخ التعيين / بدء الاحتساب بهذا الفرع:
          </span>
          <input
            type="date"
            value={bd?.hireDate || ''}
            min={globalHireDate || undefined}
            onChange={(e) => updateField({ hireDate: e.target.value })}
            style={{ padding: '4px 8px', borderRadius: '7px', border: '1px solid #cbd5e1', fontWeight: 700, fontSize: '12.5px', color: bd?.hireDate ? '#0f766e' : '#64748b', background: '#f8fafc' }}
          />
          {bd?.hireDate && (
            <button
              type="button"
              onClick={() => updateField({ hireDate: '' })}
              style={{ border: '1px solid #cbd5e1', background: '#f1f5f9', color: '#334155', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
            >
              ✕ مسح (استخدام التعيين العام)
            </button>
          )}
        </div>
        <span style={{ fontSize: '11px', color: '#64748b' }}>
          {bd?.hireDate
            ? `يُحسب الراتب وتُقيّم الغيابات في هذا الفرع بدءاً من ${bd.hireDate}`
            : `الافتراضي: تاريخ التعيين العام (${globalHireDate || 'غير محدد'})`}
        </span>
      </div>

      {/* Hire Date Integrity Watchdog Warning */}
      {hasHireDateConflict && (
        <div
          style={{
            marginTop: '8px',
            background: '#fffbeb',
            border: '1.5px solid #f59e0b',
            borderRadius: '10px',
            padding: '8px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px'
          }}
        >
          <span style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 700, lineHeight: 1.5 }}>
            ⚠️ <strong>تنبيه سلامة السجل:</strong> توجد بصمات مسجلة لهذا الموظف بهذا الفرع منذ <strong>{earliestBranchPunchDate}</strong> (قبل تاريخ التعيين المحدد <strong>{bd.hireDate}</strong>). ضبط التاريخ على هذا النحو قد يستبعد أيام البصمة السابقة من الحساب الأساسي!
          </span>
          <button
            type="button"
            onClick={() => updateField({ hireDate: earliestBranchPunchDate })}
            style={{
              background: '#f59e0b',
              color: '#ffffff',
              border: 'none',
              borderRadius: '7px',
              padding: '4px 10px',
              fontSize: '11.5px',
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            🔧 تصحيح تلقائي إلى {earliestBranchPunchDate}
          </button>
        </div>
      )}

      {/* Fixed Salary 3-Logic & Rules Configuration */}
      {isFixed && (
        <div
          style={{
            marginTop: '14px',
            background: '#ffffff',
            border: '1px solid #cbd5e1',
            borderRadius: '12px',
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <span style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--primary-dark)' }}>
              ⚙️ منطق احتساب الراتب الثابت الأساسي لهذا الفرع
            </span>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, color: '#334155' }}>
              <span>📅 يسري من دورة:</span>
              <input
                type="month"
                value={effectiveCycleVal}
                onChange={(e) => updateFixedConfig({ effectiveFromCycle: e.target.value })}
                style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontWeight: 700, background: 'var(--surface)' }}
              />
            </label>
          </div>

          {/* 3-Logic Radio Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px' }}>
            {FIXED_SALARY_LOGIC_OPTIONS.map((opt) => {
              const selected = cfg.logicType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => updateFixedConfig({
                    logicType: opt.value,
                    ...(opt.value === 'fixed_full' ? { enableLatePenaltyPolicy: false } : {})
                  })}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: selected ? '2px solid #0d9488' : '1px solid #cbd5e1',
                    background: selected ? '#f0fdfa' : '#ffffff',
                    textAlign: 'right',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontWeight: 800, fontSize: '12.5px', color: selected ? '#0f766e' : '#1e293b' }}>
                      {selected ? '◉ ' : '○ '}{opt.title}
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', color: '#475569', lineHeight: 1.5 }}>
                    {opt.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Logic 1 Conditional Leave Option */}
          {cfg.logicType === 'fixed_full' && (
            <div style={{ background: '#f0fdfa', border: '1.5px solid #5eead4', borderRadius: '10px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontWeight: 800, fontSize: '12.5px', color: '#0f766e', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                <span>🌴 سياسة احتساب الإجازات في المنطق الأول (راتب كامل ثابت)</span>
                <span style={{ fontSize: '11px', background: '#ccfbf1', color: '#115e59', padding: '2px 8px', borderRadius: '12px', fontWeight: 700 }}>
                  {cfg.countLeavesInFixedFull !== false ? '🔗 مرتبط بالجدول الشهري للفرع' : '🛡️ بدون جدول شهري (صرف كامل)'}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => updateFixedConfig({ countLeavesInFixedFull: true })}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: cfg.countLeavesInFixedFull !== false ? '2px solid #0d9488' : '1px solid #cbd5e1',
                    background: cfg.countLeavesInFixedFull !== false ? '#ffffff' : '#f8fafc',
                    textAlign: 'right',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: '12px', color: cfg.countLeavesInFixedFull !== false ? '#0f766e' : '#334155' }}>
                    {cfg.countLeavesInFixedFull !== false ? '◉ ' : '○ '}احتساب الإجازات والراحات (ربط بالجدول الشهري)
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    ينظر ويرتبط بالجدول الشهري للفرع: أيام الراحة الأسبوعية مدفوعة الأجر، وتُخصم الإجازات بدون أجر فقط بأجر اليوم.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => updateFixedConfig({ countLeavesInFixedFull: false })}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: cfg.countLeavesInFixedFull === false ? '2px solid #0d9488' : '1px solid #cbd5e1',
                    background: cfg.countLeavesInFixedFull === false ? '#ffffff' : '#f8fafc',
                    textAlign: 'right',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: '12px', color: cfg.countLeavesInFixedFull === false ? '#0f766e' : '#334155' }}>
                    {cfg.countLeavesInFixedFull === false ? '◉ ' : '○ '}عدم احتساب خصم الراحات أو الإجازات (تجاهل الجدول الشهري)
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    لا ينظر النظام إلى الجدول الشهري للفرع ولا يحاسب الموظف عليه (صرف كامل مع متابعة الرصيد السنوي).
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Logic 2 Conditional Controls */}
          {cfg.logicType === 'fixed_punch_day' && (
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 800, fontSize: '13px', color: '#0f172a' }}>
                <input
                  type="checkbox"
                  checked={Boolean(cfg.requireMinHoursThreshold)}
                  onChange={(e) => updateFixedConfig({ requireMinHoursThreshold: e.target.checked })}
                  style={{ width: '17px', height: '17px', accentColor: '#0d9488' }}
                />
                <span>⏱️ اشتراط حد أدنى لساعات اليوم لاعتماد اليوم كاملاً</span>
              </label>

              {cfg.requireMinHoursThreshold && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', alignItems: 'end' }}>
                  <div className="field" style={{ margin: 0 }}>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>طريقة قياس الحد الأدنى</label>
                    <select
                      value={cfg.thresholdMode}
                      onChange={(e) => {
                        const nextMode = e.target.value === 'fixed_hours' ? 'fixed_hours' : 'percentage';
                        updateFixedConfig({
                          thresholdMode: nextMode,
                          thresholdValue: nextMode === 'fixed_hours' ? netDailyHours : 75
                        });
                      }}
                      style={{ height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 700 }}
                    >
                      <option value="percentage">نسبة مئوية (%) من صافي الساعات</option>
                      <option value="fixed_hours">عدد ساعات صافية ثابت (ساعة)</option>
                    </select>
                  </div>

                  <div className="field" style={{ margin: 0 }}>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>
                      {cfg.thresholdMode === 'fixed_hours' ? 'الحد الأدنى (ساعة)' : 'النسبة المطلوبة (%)'}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max={cfg.thresholdMode === 'percentage' ? 100 : 24}
                      step="0.25"
                      value={cfg.thresholdValue}
                      onChange={(e) => updateFixedConfig({ thresholdValue: parseFloat(e.target.value) || 0 })}
                      style={{ height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 800 }}
                    />
                  </div>
                </div>
              )}

              <div style={{ fontSize: '11.5px', color: '#0f766e', background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: '8px', padding: '7px 10px' }}>
                ℹ️ <strong>ملاحظة هامة:</strong> الحد الأدنى للساعات يُقاس <strong>بعد خصم ساعات البريك</strong> ({preview.workHoursPerDay} س - {preview.breakHours} س بريك = {netDailyHours} س صافية).
                {cfg.requireMinHoursThreshold ? ` الحد المطلوب حالياً: ${requiredMinHoursText}.` : ''}
              </div>
            </div>
          )}

          {/* Logic 3 Conditional Controls */}
          {cfg.logicType === 'fixed_actual_strict' && (
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', alignItems: 'center' }}>
              <div className="field" style={{ margin: 0 }}>
                <label style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>
                  ⏳ دقائق السماح (Grace Minutes)
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={cfg.graceMinutes}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    updateFixedConfig({ graceMinutes: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0 });
                  }}
                  style={{ height: '38px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 800 }}
                />
              </div>
              <div style={{ fontSize: '11.5px', color: '#475569', lineHeight: 1.6 }}>
                يُخصم التأخير والخروج المبكر بالدقيقة بعد تجاوز <strong>{cfg.graceMinutes} دقيقة</strong> سماح، مع احترام الأذونات المدفوعة وسقف خصم يومي لا يتعدى أجر اليوم.
              </div>
            </div>
          )}

          {/* Optional Late Penalty Policy Toggle (Logic 2 & Logic 3 ONLY) */}
          <div
            style={{
              background: cfg.logicType === 'fixed_full' ? '#f1f5f9' : '#fffbeb',
              border: `1px solid ${cfg.logicType === 'fixed_full' ? '#e2e8f0' : '#fde68a'}`,
              borderRadius: '10px',
              padding: '10px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '8px',
              opacity: cfg.logicType === 'fixed_full' ? 0.75 : 1
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: cfg.logicType === 'fixed_full' ? 'not-allowed' : 'pointer', fontWeight: 800, fontSize: '12.5px', color: cfg.logicType === 'fixed_full' ? '#64748b' : '#92400e', margin: 0 }}>
              <input
                type="checkbox"
                disabled={cfg.logicType === 'fixed_full'}
                checked={cfg.logicType === 'fixed_full' ? false : Boolean(cfg.enableLatePenaltyPolicy)}
                onChange={(e) => updateFixedConfig({ enableLatePenaltyPolicy: e.target.checked })}
                style={{ width: '17px', height: '17px', accentColor: '#d97706' }}
              />
              <span>⚖️ تفعيل لائحة التأخيرات التدريجية الاختيارية</span>
            </label>
            <span style={{ fontSize: '11px', color: cfg.logicType === 'fixed_full' ? '#64748b' : '#92400e' }}>
              {cfg.logicType === 'fixed_full'
                ? 'معطلة تلقائياً في المنطق الأول (راتب كامل ثابت)'
                : 'متاحة اختيارياً في المنطق الثاني والثالث حسب اللائحة'}
            </span>
          </div>
        </div>
      )}

      {/* Per-Branch Allowances Editor (Daily Attendance + Transport + Management + Custom Extra) */}
      <div
        style={{
          marginTop: '12px',
          background: '#ffffff',
          border: (branchAllowances.dailyAllowanceRate > 0 || branchAllowances.fixedMonthlyAllowancesTotal > 0)
            ? '1.5px solid #10b981'
            : '1px solid #cbd5e1',
          borderRadius: '12px',
          overflow: 'hidden'
        }}
      >
        <button
          type="button"
          onClick={() => setShowAllowancesEditor((v) => !v)}
          style={{
            width: '100%',
            padding: '10px 14px',
            background: '#f8fafc',
            border: 'none',
            borderBottom: showAllowancesEditor ? '1px solid #e2e8f0' : 'none',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            cursor: 'pointer',
            textAlign: 'right'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 800, fontSize: '13px', color: '#0f766e' }}>
              🎁 بدلات ومخصصات فرع ({branchName})
            </span>
            {branchAllowances.dailyAllowanceRate > 0 && (
              <span style={{ background: '#d1fae5', color: '#065f46', padding: '2px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 800 }}>
                📅 بدل يومي: {fmt(branchAllowances.dailyAllowanceRate)} ج.م/يوم
              </span>
            )}
            {branchAllowances.fixedMonthlyAllowancesTotal > 0 && (
              <span style={{ background: '#dbeafe', color: '#1e40af', padding: '2px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 800 }}>
                💼 بدلات شهرية: {fmt(branchAllowances.fixedMonthlyAllowancesTotal)} ج.م
              </span>
            )}
            {branchAllowances.dailyAllowanceRate === 0 && branchAllowances.fixedMonthlyAllowancesTotal === 0 && (
              <span style={{ color: '#64748b', fontSize: '11.5px', fontWeight: 600 }}>
                (لا توجد بدلات مخصصة لهذا الفرع بعد — تُحسب تكلفة البدلات على الفرع المحدد هنا بدقة)
              </span>
            )}
          </div>
          <span style={{ fontSize: '12px', fontWeight: 800, color: '#0284c7' }}>
            {showAllowancesEditor ? '▲ إخفاء البدلات' : '▼ تخصيص بدلات هذا الفرع'}
          </span>
        </button>

        {showAllowancesEditor && (
          <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {/* 1. Daily Attendance Allowances for this branch */}
            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: '12.5px', color: '#065f46' }}>
                    📅 البدل اليومي المرتبط ببصمة حضور فرع ({branchName})
                  </div>
                  <div style={{ fontSize: '11px', color: '#047857' }}>
                    يُصرف تلقائياً عن كل يوم بصمة دخول مسجلة في هذا الفرع فقط، وتُحمّل تكلفته على هذا الفرع.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const nextList = [
                      ...(branchAllowances.dailyAllowances || []),
                      { id: `daily_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title: 'بدل يومي', amount: 0 }
                    ];
                    updateBranchAllowances({ dailyAllowances: nextList });
                  }}
                  style={{ background: '#10b981', color: '#fff', border: 'none', borderRadius: '7px', padding: '4px 10px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}
                >
                  ➕ إضافة بدل يومي للفرع
                </button>
              </div>

              {(branchAllowances.dailyAllowances || []).length === 0 ? (
                <div style={{ fontSize: '11.5px', color: '#047857', background: '#fff', border: '1px dashed #6ee7b7', borderRadius: '8px', padding: '8px 10px', textAlign: 'center' }}>
                  لا يوجد بدل يومي مضاف لهذا الفرع. اضغط <strong>(➕ إضافة بدل يومي للفرع)</strong> لإضافته وتحديد قيمته.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {branchAllowances.dailyAllowances.map((da, daIdx) => (
                    <div key={da.id || daIdx} style={{ display: 'flex', gap: '8px', alignItems: 'center', background: '#fff', padding: '6px 8px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                      <input
                        type="text"
                        placeholder="مسمى البدل (مثال: بدل انتقال يومي / بدل وجبة)"
                        value={da.title || ''}
                        onChange={(e) => {
                          const nextList = branchAllowances.dailyAllowances.map((item, k) =>
                            k === daIdx ? { ...item, title: e.target.value } : item
                          );
                          updateBranchAllowances({ dailyAllowances: nextList });
                        }}
                        style={{ flex: 1, padding: '6px 8px', borderRadius: '6px', border: '1px solid #6ee7b7', fontSize: '12.5px', fontWeight: 700, background: '#f0fdf4' }}
                      />
                      <div style={{ width: '150px', position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={da.amount}
                          onChange={(e) => {
                            const nextList = branchAllowances.dailyAllowances.map((item, k) =>
                              k === daIdx ? { ...item, amount: parseFloat(e.target.value) || 0 } : item
                            );
                            updateBranchAllowances({ dailyAllowances: nextList });
                          }}
                          style={{ width: '100%', padding: '6px 8px', paddingLeft: '55px', borderRadius: '6px', border: '1px solid #6ee7b7', fontSize: '13px', fontWeight: 800, color: '#047857', background: '#fff' }}
                        />
                        <span style={{ position: 'absolute', left: '8px', fontSize: '10.5px', color: '#059669', fontWeight: 700, pointerEvents: 'none' }}>ج.م/يوم</span>
                      </div>
                      <button
                        type="button"
                        className="del-btn"
                        onClick={() => {
                          const nextList = branchAllowances.dailyAllowances.filter((_, k) => k !== daIdx);
                          updateBranchAllowances({ dailyAllowances: nextList });
                        }}
                        style={{ padding: '5px 9px', fontSize: '11.5px' }}
                        title="حذف البدل اليومي من هذا الفرع"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Fixed Monthly Allowances for this branch */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
              <div className="field" style={{ margin: 0, background: '#eff6ff', padding: '8px 10px', borderRadius: '8px', border: '1px solid #bfdbfe' }}>
                <label style={{ fontSize: '11.5px', fontWeight: 800, color: '#1e40af', marginBottom: '4px' }}>
                  🚗 بدل مواصلات (شهري ثابت بالفرع)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={branchAllowances.transportAllowance || 0}
                  onChange={(e) => updateBranchAllowances({ transportAllowance: parseFloat(e.target.value) || 0 })}
                  style={{ background: '#fff', borderColor: '#bfdbfe', fontWeight: 800, color: '#1d4ed8', height: '36px' }}
                />
              </div>

              <div className="field" style={{ margin: 0, background: isManagement ? '#f0fdf4' : '#f1f5f9', padding: '8px 10px', borderRadius: '8px', border: isManagement ? '1px solid #86efac' : '1px dashed #cbd5e1', opacity: isManagement ? 1 : 0.7 }}>
                <label style={{ fontSize: '11.5px', fontWeight: 800, color: isManagement ? '#166534' : '#64748b', marginBottom: '4px' }}>
                  👔 بدل إدارة (شهري ثابت بالفرع)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  disabled={!isManagement}
                  value={isManagement ? (branchAllowances.managementAllowance || 0) : 0}
                  onChange={(e) => updateBranchAllowances({ managementAllowance: parseFloat(e.target.value) || 0 })}
                  style={{ background: isManagement ? '#fff' : '#e2e8f0', borderColor: isManagement ? '#86efac' : '#cbd5e1', fontWeight: 800, color: isManagement ? '#15803d' : '#64748b', height: '36px', cursor: isManagement ? 'text' : 'not-allowed' }}
                />
              </div>
            </div>

            {/* 3. Custom Extra Allowances for this branch */}
            <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                <span style={{ fontWeight: 800, fontSize: '12px', color: '#6b21a8' }}>
                  🏷️ بدلات وحوافز شهرية مخصصة لهذا الفرع
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const nextList = [
                      ...(branchAllowances.extraAllowances || []),
                      { id: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title: '', amount: 0 }
                    ];
                    updateBranchAllowances({ extraAllowances: nextList });
                  }}
                  style={{ background: '#9333ea', color: '#fff', border: 'none', borderRadius: '7px', padding: '4px 10px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}
                >
                  ➕ إضافة بدل مخصص للفرع
                </button>
              </div>

              {(branchAllowances.extraAllowances || []).length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {branchAllowances.extraAllowances.map((ea, eaIdx) => (
                    <div key={ea.id || eaIdx} style={{ display: 'flex', gap: '8px', alignItems: 'center', background: '#fff', padding: '6px 8px', borderRadius: '8px', border: '1px solid #e9d5ff' }}>
                      <input
                        type="text"
                        placeholder="مسمى البدل / الحافز المخصص"
                        value={ea.title || ''}
                        onChange={(e) => {
                          const nextList = branchAllowances.extraAllowances.map((item, k) =>
                            k === eaIdx ? { ...item, title: e.target.value } : item
                          );
                          updateBranchAllowances({ extraAllowances: nextList });
                        }}
                        style={{ flex: 1, padding: '6px 8px', borderRadius: '6px', border: '1px solid #d8b4fe', fontSize: '12.5px', fontWeight: 700, background: '#faf5ff' }}
                      />
                      <div style={{ width: '140px', position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={ea.amount}
                          onChange={(e) => {
                            const nextList = branchAllowances.extraAllowances.map((item, k) =>
                              k === eaIdx ? { ...item, amount: parseFloat(e.target.value) || 0 } : item
                            );
                            updateBranchAllowances({ extraAllowances: nextList });
                          }}
                          style={{ width: '100%', padding: '6px 8px', paddingLeft: '45px', borderRadius: '6px', border: '1px solid #d8b4fe', fontSize: '13px', fontWeight: 800, color: '#7e22ce', background: '#fff' }}
                        />
                        <span style={{ position: 'absolute', left: '8px', fontSize: '10.5px', color: '#7e22ce', fontWeight: 700, pointerEvents: 'none' }}>ج.م</span>
                      </div>
                      <button
                        type="button"
                        className="del-btn"
                        onClick={() => {
                          const nextList = branchAllowances.extraAllowances.filter((_, k) => k !== eaIdx);
                          updateBranchAllowances({ extraAllowances: nextList });
                        }}
                        style={{ padding: '5px 9px', fontSize: '11.5px' }}
                        title="حذف البدل المخصص"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Live Rate Preview Strip */}
      {isFixed ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: '8px', marginTop: '12px' }}>
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: '11px', color: '#1e40af', fontWeight: 700 }}>الراتب الثابت الأساسي</div>
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#1d4ed8', marginTop: '2px' }}>
              {fmt(preview.monthlySalary)} ج.م
            </div>
          </div>

          <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: '11px', color: '#166534', fontWeight: 700 }}>أجر اليوم</div>
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#15803d', marginTop: '2px' }}>
              {fmt(preview.dailyRate)} ج.م / يوم
            </div>
          </div>

          <div style={{ background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: '10px', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: '11px', color: '#155e75', fontWeight: 700 }}>أجر الساعة (إجمالي)</div>
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#0e7490', marginTop: '2px' }}>
              {fmt(preview.hourlyRate)} ج.م / س
            </div>
          </div>

          <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '10px', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: '11px', color: '#6b21a8', fontWeight: 700 }}>أجر الدقيقة</div>
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#7c3aed', marginTop: '2px' }}>
              {preview.minuteRate > 0 ? preview.minuteRate.toFixed(3) : '0'} ج.م / د
            </div>
          </div>

          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontSize: '11px', color: '#92400e', fontWeight: 700 }}>صافي الساعات (للمنطق 2)</div>
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#b45309', marginTop: '2px' }}>
              {preview.netHours} س {breakVal > 0 ? `(${breakVal}س بريك)` : ''}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px', marginTop: '12px' }}>
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '8px 12px', textAlign: 'center' }}>
            <div style={{ fontSize: '11.5px', color: '#1e40af', fontWeight: 600 }}>الراتب الأساسي الشهري</div>
            <div style={{ fontSize: '15px', fontWeight: 800, color: '#1d4ed8', marginTop: '2px' }}>
              {preview.monthlySalary > 0 ? `${preview.monthlySalary.toLocaleString()} ج.م` : '0 ج.م'}
            </div>
          </div>

          <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '8px 12px', textAlign: 'center' }}>
            <div style={{ fontSize: '11.5px', color: '#166534', fontWeight: 600 }}>سعر اليوم المعتمد</div>
            <div style={{ fontSize: '15px', fontWeight: 800, color: '#15803d', marginTop: '2px' }}>
              {preview.dailyRate > 0 ? `${preview.dailyRate.toLocaleString()} ج.م / يوم` : '0 ج.م'}
            </div>
          </div>

          <div style={{ background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: '10px', padding: '8px 12px', textAlign: 'center' }}>
            <div style={{ fontSize: '11.5px', color: '#155e75', fontWeight: 600 }}>سعر الساعة الصافي</div>
            <div style={{ fontSize: '15px', fontWeight: 800, color: '#0e7490', marginTop: '2px' }}>
              {preview.hourlyRate > 0 ? `${preview.hourlyRate.toLocaleString()} ج.م / س` : '0 ج.م'}
            </div>
          </div>

          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '8px 12px', textAlign: 'center' }}>
            <div style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 600 }}>ساعات البريك</div>
            <div style={{ fontSize: '15px', fontWeight: 800, color: '#b45309', marginTop: '2px' }}>
              {breakVal > 0 ? `${breakVal} ساعة` : '0 س (بدون)'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
