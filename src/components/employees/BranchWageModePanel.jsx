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
  activeCycle = '',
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

  const preview = computeBranchPreviewRates({ ...bd, wageMode, fixedSalaryConfig: cfg });
  const effectiveCycleVal = bd?.effectiveFromCycle || cfg.effectiveFromCycle || activeCycle || '';
  const breakVal = parseFloat(bd?.breakHours) || 0;

  const updateField = (patch) => {
    onChangeBranch?.(idx, patch);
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
