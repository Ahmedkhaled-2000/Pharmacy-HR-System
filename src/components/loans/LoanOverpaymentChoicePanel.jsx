import React from 'react';
import { fmt } from '../../utils/formatters';

/**
 * بطاقة معلومات الشهر الجاري والشهر الذي يليه أثناء السداد النقدي
 */
export function LoanPaymentCyclePreviewCard({
  schedule = [],
  targetMonth,
  onChangeTargetMonth,
  preview
}) {
  if (!preview) return null;
  const unpaidOptions = schedule.filter((e) => (e.amount - (e.paidAmount || 0)) > 0.005);

  return (
    <div style={{
      background: 'var(--surface)',
      border: '1px solid #a7f3d0',
      borderRadius: '8px',
      padding: '10px 12px',
      marginBottom: '10px',
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
      gap: '10px',
      fontSize: '12px'
    }}>
      <div>
        <div style={{ fontWeight: 'bold', color: '#065f46', marginBottom: '4px' }}>
          📅 الشهر الجاري المُسدَّد عليه:
        </div>
        {unpaidOptions.length > 1 ? (
          <select
            value={preview.targetMonth}
            onChange={(e) => onChangeTargetMonth?.(e.target.value)}
            style={{ width: '100%', padding: '5px 8px', borderRadius: '6px', border: '1px solid #6ee7b7', fontWeight: 'bold', background: '#ecfdf5', color: '#065f46' }}
          >
            {unpaidOptions.map((entry) => (
              <option key={`${entry.installmentNumber}_${entry.dueMonth}`} value={entry.dueMonth}>
                دورة {entry.dueMonth} — قسط ({entry.installmentNumber}/{schedule.length}) — مستحق: {fmt(entry.amount - (entry.paidAmount || 0))} ج.م
              </option>
            ))}
          </select>
        ) : (
          <div style={{ fontWeight: 'bold', color: '#047857' }}>
            دورة {preview.targetMonth || targetMonth} — المستحق الحالي: {fmt(preview.currentMonthDue)} ج.م
          </div>
        )}
      </div>

      <div>
        <div style={{ fontWeight: 'bold', color: '#1e40af', marginBottom: '4px' }}>
          ⏭️ تفاصيل الشهر الذي يأتي بعده:
        </div>
        {preview.nextInstallmentBefore ? (
          <div style={{ color: '#1e3a8a' }}>
            دورة <strong>{preview.nextInstallmentBefore.dueMonth}</strong> (قسط #{preview.nextInstallmentBefore.installmentNumber})
            {' — '}الحالي: <strong>{fmt(preview.nextInstallmentBefore.remainingDue)} ج.م</strong>
            {preview.paymentAmount > 0 && (
              <span style={{ display: 'block', color: '#0f766e', fontWeight: 'bold', marginTop: '2px' }}>
                {preview.isFullPayoff
                  ? '✅ ستُسدد السلفة بالكامل (0.00 ج.م بالشهر التالي)'
                  : preview.isOverpayment
                    ? `⚠️ المبلغ أكبر من قسط الشهر الجاري: ستختار ترحيل الفائض (${fmt(preview.fifoPreview.nextInstallmentAfter)} ج.م) أو خصمه من النهاية (${fmt(preview.tailPreview.nextInstallmentAfter)} ج.م)`
                    : `المتبقي للشهر التالي كما هو: ${fmt(preview.nextInstallmentBefore.remainingDue)} ج.م`}
              </span>
            )}
          </div>
        ) : (
          <div style={{ color: 'var(--muted)' }}>
            لا يوجد شهر قسط لاحق بعد هذا الشهر (آخر دفعة مستحقة).
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * نافذة اختيار طريقة توزيع الفائض عند دفع مبلغ أكبر من قسط الشهر (FIFO vs Tail)
 */
export default function LoanOverpaymentChoiceModal({
  loan,
  preview,
  selectedMode = 'fifo',
  onSelectMode,
  onConfirm,
  onClose,
  isSubmitting = false
}) {
  if (!loan || !preview) return null;
  const surplus = Math.max(0, (preview.paymentAmount || 0) - (preview.currentMonthDue || 0));

  return (
    <div className="modal-backdrop" style={{ zIndex: 1250 }}>
      <div className="modal-content card" style={{ maxWidth: '640px', width: '94%', padding: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', borderBottom: '1px solid var(--border)', paddingBottom: '10px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#0f766e', fontSize: '16.5px' }}>
              💡 توزيع فائض السداد النقدي (+{fmt(surplus)} ج.م)
            </h3>
            <span style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
              الموظف: <strong>{loan.employeeName || 'الموظف'}</strong> — المبلغ المدفوع: <strong>{fmt(preview.paymentAmount)} ج.م</strong> (قسط شهر {preview.targetMonth}: {fmt(preview.currentMonthDue)} ج.م)
            </span>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>✕</button>
        </div>

        <p style={{ fontSize: '13px', color: 'var(--text)', marginTop: 0, marginBottom: '14px' }}>
          المبلغ المدفوع أكبر من قيمة قسط الشهر الجاري (<strong>{preview.targetMonth}</strong>). اختر السياسة المحاسبية المتفق عليها مع الموظف لتوجيه الفائض:
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '18px' }}>
          <label
            style={{
              display: 'block',
              padding: '12px 14px',
              borderRadius: '10px',
              border: selectedMode === 'fifo' ? '2px solid #0d9488' : '1px solid var(--border)',
              background: selectedMode === 'fifo' ? '#f0fdfa' : 'var(--surface)',
              cursor: 'pointer'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 'bold', color: '#0f766e', fontSize: '13.5px' }}>
              <input
                type="radio"
                name="overpay_mode"
                checked={selectedMode === 'fifo'}
                onChange={() => onSelectMode('fifo')}
              />
              <span>🔽 الخيار الأول: ترحيل الفائض لتخفيض القسط التالي مباشرة (FIFO)</span>
            </div>
            <div style={{ marginTop: '6px', paddingRight: '22px', fontSize: '12.5px', color: '#134e4a' }}>
              • يُغلق قسط شهر <strong>{preview.targetMonth}</strong> كمسدد بالكامل.<br />
              {preview.fifoPreview.nextInstallmentMonth && (
                <>• ينخفض قسط الشهر التالي (<strong>{preview.fifoPreview.nextInstallmentMonth}</strong>) إلى <strong>{fmt(preview.fifoPreview.nextInstallmentAfter)} ج.م</strong> بدلاً من {fmt(preview.nextInstallmentBefore?.remainingDue || 0)} ج.م.<br /></>
              )}
              {preview.fifoPreview.lastInstallmentMonth && (
                <>• القسط الأخير (<strong>{preview.fifoPreview.lastInstallmentMonth}</strong>) يصبح: <strong>{fmt(preview.fifoPreview.lastInstallmentAfter)} ج.م</strong>.</>
              )}
            </div>
          </label>

          <label
            style={{
              display: 'block',
              padding: '12px 14px',
              borderRadius: '10px',
              border: selectedMode === 'tail' ? '2px solid #2563eb' : '1px solid var(--border)',
              background: selectedMode === 'tail' ? '#eff6ff' : 'var(--surface)',
              cursor: 'pointer'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 'bold', color: '#1d4ed8', fontSize: '13.5px' }}>
              <input
                type="radio"
                name="overpay_mode"
                checked={selectedMode === 'tail'}
                onChange={() => onSelectMode('tail')}
              />
              <span>⏬ الخيار الثاني: خصم الفائض من نهاية السلفة / القسط الأخير (Tail)</span>
            </div>
            <div style={{ marginTop: '6px', paddingRight: '22px', fontSize: '12.5px', color: '#1e3a8a' }}>
              • يُغلق قسط شهر <strong>{preview.targetMonth}</strong> كمسدد بالكامل.<br />
              {preview.tailPreview.nextInstallmentMonth && (
                <>• يظل قسط الشهر التالي (<strong>{preview.tailPreview.nextInstallmentMonth}</strong>) بقيمته الكاملة: <strong>{fmt(preview.tailPreview.nextInstallmentAfter)} ج.م</strong>.<br /></>
              )}
              {preview.tailPreview.lastInstallmentMonth && (
                <>• ينخفض القسط الأخير (<strong>{preview.tailPreview.lastInstallmentMonth}</strong>) إلى <strong>{fmt(preview.tailPreview.lastInstallmentAfter)} ج.م</strong> (تقليص نهاية السلفة).</>
              )}
            </div>
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>تراجع</button>
          <button
            type="button"
            className="btn btn-start"
            style={{ background: '#10b981', border: 'none' }}
            disabled={isSubmitting}
            onClick={() => onConfirm(selectedMode)}
          >
            {isSubmitting ? 'جاري التسجيل...' : '💾 اعتماد الخيار وتأكيد السداد'}
          </button>
        </div>
      </div>
    </div>
  );
}
