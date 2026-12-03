import React, { useMemo } from 'react';
import {
  ADJUSTMENT_UNIT_TYPES,
  ADJUSTMENT_QUICK_REASONS,
  computeAdjustmentMonetaryBreakdown,
  formatUnitQuantityArabic,
  normalizeAdjustmentKind,
  normalizeAdjustmentUnitType
} from '../../utils/adjustmentCalculationEngine';

/**
 * مكوّن إدخال موحّد وقابل لإعادة الاستخدام لإضافة أو تعديل المكافآت والخصومات
 * يدعم: مبلغ ثابت | عدد أيام | عدد ساعات
 * مع حجب كامل للبيانات المالية عند العرض بواجهة مدير الفرع (viewerRole === 'branch').
 */
export default function AdjustmentUnitInputCard({
  kind = 'bonus',
  onChangeKind = null,
  unitType = 'fixed',
  onChangeUnitType,
  unitValue = '',
  onChangeUnitValue,
  date = '',
  onChangeDate = null,
  reason = '',
  onChangeReason = null,
  viewerRole = 'branch', // 'branch' | 'admin' | 'owner'
  emp = null,
  branchId = null,
  state = null,
  compact = false,
  showQuickReasons = true,
  allowAdminQuickSave = false
}) {
  const cleanKind = normalizeAdjustmentKind(kind);
  const cleanUnit = normalizeAdjustmentUnitType(unitType);
  const activeUnitMeta = ADJUSTMENT_UNIT_TYPES.find((u) => u.key === cleanUnit) || ADJUSTMENT_UNIT_TYPES[0];
  const isPrivateBranchMode = viewerRole === 'branch';
  const numericQty = Math.max(0, parseFloat(unitValue) || 0);

  // يُحسب المقابل المالي فقط لغير مدير الفرع (الإدارة العليا والمالك) حفاظاً على سرية الرواتب
  const adminBreakdown = useMemo(() => {
    if (isPrivateBranchMode) return null;
    if (!emp && cleanUnit !== 'fixed') return null;
    return computeAdjustmentMonetaryBreakdown({
      emp,
      branchId,
      date,
      unitType: cleanUnit,
      unitValue: numericQty,
      explicitAmount: cleanUnit === 'fixed' ? numericQty : null,
      state
    });
  }, [isPrivateBranchMode, emp, branchId, date, cleanUnit, numericQty, state]);

  const isBonus = cleanKind === 'bonus';
  const accentColor = isBonus ? '#15803d' : '#b91c1c';
  const accentBorder = isBonus ? '#86efac' : '#fecaca';
  const accentBg = isBonus ? '#f0fdf4' : '#fef2f2';
  const quickReasons = ADJUSTMENT_QUICK_REASONS[isBonus ? 'bonus' : 'penalty'] || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '10px' : '12px' }}>
      {/* 1. اختيار نوع الإجراء (مكافأة ↔ خصم) إذا كان قابلاً للتغيير */}
      {typeof onChangeKind === 'function' && (
        <div>
          <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
            نوع الإجراء المالي:
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              onClick={() => onChangeKind('bonus')}
              style={{
                padding: compact ? '8px 10px' : '9px 12px',
                borderRadius: '10px',
                border: isBonus ? '2px solid #16a34a' : '1px solid var(--border)',
                background: isBonus ? '#dcfce7' : 'var(--surface)',
                color: isBonus ? '#14532d' : '#475569',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px'
              }}
            >
              <span>🎁</span>
              <span>إضافة مكافأة / حافز (+)</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeKind('penalty')}
              style={{
                padding: compact ? '8px 10px' : '9px 12px',
                borderRadius: '10px',
                border: !isBonus ? '2px solid #dc2626' : '1px solid var(--border)',
                background: !isBonus ? '#fee2e2' : 'var(--surface)',
                color: !isBonus ? '#7f1d1d' : '#475569',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px'
              }}
            >
              <span>🔻</span>
              <span>خصم / جزاء إداري (-)</span>
            </button>
          </div>
        </div>
      )}

      {/* 2. اختيار أساس الاحتساب (ثابت | أيام | ساعات) */}
      <div>
        <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#334155', marginBottom: '6px' }}>
          طريقة الاحتساب:
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
          {ADJUSTMENT_UNIT_TYPES.map((u) => {
            const active = cleanUnit === u.key;
            return (
              <button
                key={u.key}
                type="button"
                onClick={() => {
                  if (onChangeUnitType) onChangeUnitType(u.key);
                }}
                style={{
                  padding: compact ? '7px 8px' : '8px 10px',
                  borderRadius: '10px',
                  border: active ? `2px solid ${accentColor}` : '1px solid var(--border)',
                  background: active ? accentBg : 'var(--surface)',
                  color: active ? accentColor : '#475569',
                  fontWeight: active ? 800 : 600,
                  fontSize: '12px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  whiteSpace: 'nowrap'
                }}
              >
                <span>{u.icon}</span>
                <span>{u.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. حقل الكمية / القيمة + التاريخ */}
      <div style={{ display: 'grid', gridTemplateColumns: onChangeDate ? 'repeat(auto-fit, minmax(170px, 1fr))' : '1fr', gap: '10px' }}>
        <div className="field" style={{ margin: 0 }}>
          <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '4px' }}>
            {activeUnitMeta.icon} {activeUnitMeta.label}:
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input
              type="number"
              min={activeUnitMeta.min}
              step={activeUnitMeta.step}
              placeholder={activeUnitMeta.placeholder}
              value={unitValue}
              onChange={(e) => onChangeUnitValue && onChangeUnitValue(e.target.value)}
              required={!allowAdminQuickSave}
              style={{
                flex: 1,
                padding: '8px 11px',
                borderRadius: '8px',
                border: `1.5px solid ${accentBorder}`,
                fontWeight: 800,
                fontSize: '14px',
                background: '#fff'
              }}
            />
            <span style={{
              padding: '8px 10px',
              borderRadius: '8px',
              background: accentBg,
              color: accentColor,
              border: `1px solid ${accentBorder}`,
              fontWeight: 800,
              fontSize: '12px',
              whiteSpace: 'nowrap'
            }}>
              {activeUnitMeta.unitSuffix}
            </span>
          </div>
        </div>

        {typeof onChangeDate === 'function' && (
          <div className="field" style={{ margin: 0 }}>
            <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '4px' }}>
              📅 تاريخ الاستحقاق / الواقعة:
            </label>
            <input
              type="date"
              value={date}
              onChange={(e) => onChangeDate(e.target.value)}
              required
              style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
            />
          </div>
        )}
      </div>

      {/* أزرار القيم السريعة */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
        <span style={{ fontSize: '11px', color: 'var(--muted)', fontWeight: 700 }}>اختيار سريع:</span>
        {activeUnitMeta.quickValues.map((val) => {
          const isSelected = Number(unitValue) === val;
          return (
            <button
              key={val}
              type="button"
              onClick={() => onChangeUnitValue && onChangeUnitValue(String(val))}
              style={{
                padding: '3px 9px',
                borderRadius: '7px',
                border: isSelected ? `1.5px solid ${accentColor}` : '1px solid var(--border)',
                background: isSelected ? accentBg : '#f8fafc',
                color: isSelected ? accentColor : '#334155',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              {val} {activeUnitMeta.unitSuffix}
            </button>
          );
        })}
      </div>

      {/* 4. صندوق السرية المالية لمدير الفرع vs حاسبة الإدارة العليا */}
      {isPrivateBranchMode ? (
        cleanUnit !== 'fixed' && (
          <div style={{
            background: 'linear-gradient(135deg, #f8fafc, #f1f5f9)',
            border: '1px solid #cbd5e1',
            borderRadius: '10px',
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '12px',
            color: '#334155',
            lineHeight: 1.5
          }}>
            <span style={{ fontSize: '16px', flexShrink: 0 }}>🔒</span>
            <div>
              <strong>سرية البيانات المالية للموظف:</strong> سيتم رفع الطلب بمقدار{' '}
              <strong style={{ color: accentColor }}>
                {numericQty > 0 ? formatUnitQuantityArabic(cleanUnit, numericQty) : `(${activeUnitMeta.shortLabel})`}
              </strong>{' '}
              دون عرض الراتب أو أجر اليوم/الساعة؛ وتتولى الإدارة العليا احتساب المقابل المالي واعتماده سراً.
            </div>
          </div>
        )
      ) : (
        adminBreakdown && (
          <div style={{
            background: accentBg,
            border: `1.5px solid ${accentBorder}`,
            borderRadius: '10px',
            padding: '10px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px'
          }}>
            <div style={{ fontSize: '12px', color: '#334155' }}>
              <div style={{ fontWeight: 800, color: accentColor }}>
                🧮 المعاينة المالية المباشرة ({adminBreakdown.branchName || 'الفرع الأساسي'}):
              </div>
              <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '2px' }}>
                {adminBreakdown.formulaText}
                {cleanUnit !== 'fixed' && (
                  <span style={{ color: '#64748b' }}> · أجر اليوم: {adminBreakdown.dailyRate} ج.م · الساعة: {adminBreakdown.hourlyRate} ج.م</span>
                )}
              </div>
            </div>
            <div style={{
              fontSize: '16px',
              fontWeight: 900,
              color: accentColor,
              background: '#fff',
              padding: '5px 12px',
              borderRadius: '8px',
              border: `1px solid ${accentBorder}`
            }}>
              {isBonus ? '+' : '-'}{adminBreakdown.amount} ج.م
            </div>
          </div>
        )
      )}

      {/* 5. حقل السبب والقوالب السريعة إن وُجدت */}
      {typeof onChangeReason === 'function' && (
        <div className="field" style={{ margin: 0 }}>
          <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '4px' }}>
            📝 سبب وتفاصيل الإجراء:
          </label>
          <textarea
            rows={compact ? 2 : 2}
            placeholder={isBonus ? 'اكتب سبب استحقاق المكافأة (مثال: تميز، تغطية نوبتجية، تارجت)...' : 'اكتب سبب وتفاصيل الخصم بوضوح...'}
            value={reason}
            onChange={(e) => onChangeReason(e.target.value)}
            required={!allowAdminQuickSave}
            style={{ width: '100%', padding: '8px 11px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', resize: 'vertical', background: '#fff' }}
          />
          {showQuickReasons && quickReasons.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '6px' }}>
              {quickReasons.map((txt) => (
                <button
                  key={txt}
                  type="button"
                  onClick={() => onChangeReason(txt)}
                  style={{
                    fontSize: '11px',
                    padding: '3px 8px',
                    borderRadius: '999px',
                    border: '1px solid var(--border)',
                    background: reason === txt ? accentBg : '#f8fafc',
                    color: reason === txt ? accentColor : '#475569',
                    cursor: 'pointer',
                    fontWeight: reason === txt ? 700 : 500
                  }}
                >
                  + {txt}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
