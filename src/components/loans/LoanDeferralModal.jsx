import React, { useState, useMemo } from 'react';
import { fmt } from '../../utils/formatters';
import {
  addMonthsToMonthStr,
  normalizeLoanSchedule,
  applyLoanDeferral,
  isCycleFrozen,
  isCycleEnded,
  isAutoPayrollPayment
} from '../../utils/loansEngine';

export default function LoanDeferralModal({
  loan,
  orgSettings = {},
  activePayrollMonth = '',
  isSubmitting = false,
  onConfirmDefer,
  onClose
}) {
  const { schedule, dueMonth } = useMemo(
    () => normalizeLoanSchedule(loan, orgSettings),
    [loan, orgSettings]
  );

  const isInstallment = Boolean(loan?.isInstallment || loan?.loanType === 'installment' || schedule.length > 1);

  const defaultFromMonth = useMemo(() => {
    const firstActive = schedule.find(
      (e) => e && e.dueMonth && e.status !== 'paid' && !isCycleFrozen(e.dueMonth, orgSettings)
    );
    if (firstActive) return firstActive.dueMonth;
    const firstUnfrozen = schedule.find((e) => e && e.dueMonth && !isCycleFrozen(e.dueMonth, orgSettings));
    return firstUnfrozen?.dueMonth || dueMonth || activePayrollMonth || new Date().toISOString().slice(0, 7);
  }, [schedule, orgSettings, dueMonth, activePayrollMonth]);

  const [fromMonth, setFromMonth] = useState(defaultFromMonth);
  const [toMonth, setToMonth] = useState(() => addMonthsToMonthStr(defaultFromMonth, 1) || defaultFromMonth);
  const [shiftRemaining, setShiftRemaining] = useState(true);
  const [reason, setReason] = useState('');

  const hasAutoSettlementToRevert = useMemo(() => {
    return (loan?.paymentsHistory || []).some((p) => isAutoPayrollPayment(p, fromMonth, orgSettings));
  }, [loan, fromMonth, orgSettings]);

  const previewResult = useMemo(() => {
    if (!fromMonth || !toMonth) {
      return { ok: false, error: 'يرجى تحديد الشهر الحالي والشهر المستهدف.' };
    }
    try {
      const res = applyLoanDeferral(loan, {
        fromMonth,
        toMonth,
        shiftRemaining: isInstallment ? shiftRemaining : false,
        reason,
        orgSettings
      });
      return {
        ok: true,
        afterSchedule: res.updatedLoan.installmentSchedule || [],
        revertedAutoPaymentId: res.revertedAutoPaymentId,
        settledNewMonthPayment: res.settledNewMonthPayment
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'تعذر معاينة التأجيل.' };
    }
  }, [loan, fromMonth, toMonth, shiftRemaining, reason, isInstallment, orgSettings]);

  const isToEndedUnfrozen = Boolean(
    toMonth &&
    /^\d{4}-\d{2}$/.test(toMonth) &&
    isCycleEnded(toMonth, orgSettings) &&
    !isCycleFrozen(toMonth, orgSettings)
  );

  if (!loan) return null;

  return (
    <div className="modal-backdrop" style={{ zIndex: 1200 }}>
      <div className="modal-content card" style={{ maxWidth: '720px', width: '95%', padding: '24px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#b45309', fontSize: '17px' }}>
              ⏳ تأجيل أو تغيير ميعاد استحقاق السلفة
            </h3>
            <span style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
              الموظف: <strong>{loan.employeeName || 'الموظف'}</strong> — الإجمالي: <strong>{fmt(loan.totalAmount || loan.amount)} ج.م</strong>
              {isInstallment ? ` (${schedule.length} أقساط)` : ' (دفعة واحدة شهرية)'}
            </span>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>✕</button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '5px' }}>
              {isInstallment ? '📅 القسط / الشهر المراد تأجيله:' : '📅 شهر الاستحقاق الحالي:'}
            </label>
            {isInstallment ? (
              <select
                value={fromMonth}
                onChange={(e) => {
                  const val = e.target.value;
                  setFromMonth(val);
                  if (val && val === toMonth) {
                    setToMonth(addMonthsToMonthStr(val, 1));
                  }
                }}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', background: 'var(--surface)' }}
              >
                {schedule.map((entry) => {
                  const frozen = isCycleFrozen(entry.dueMonth, orgSettings);
                  const isPaid = entry.status === 'paid';
                  const disabled = frozen || isPaid;
                  return (
                    <option key={`${entry.installmentNumber}_${entry.dueMonth}`} value={entry.dueMonth} disabled={disabled}>
                      قسط ({entry.installmentNumber}/{schedule.length}) — شهر {entry.dueMonth} — {fmt(entry.amount)} ج.م
                      {isPaid ? ' ✅ مسدد' : (frozen ? ' 🔒 دورة مجمدة' : '')}
                    </option>
                  );
                })}
              </select>
            ) : (
              <input
                type="month"
                value={fromMonth}
                disabled
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface-muted)', fontWeight: 'bold' }}
              />
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '5px' }}>
              🎯 الشهر الجديد للاستحقاق:
            </label>
            <input
              type="month"
              value={toMonth}
              onChange={(e) => setToMonth(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1.5px solid #d97706', fontSize: '13px', fontWeight: 'bold' }}
            />
            {isCycleFrozen(toMonth, orgSettings) && (
              <small style={{ color: '#dc2626', fontWeight: 'bold', display: 'block', marginTop: '4px' }}>
                🔒 دورة شهر ({toMonth}) مجمدة ولا يمكن نقل السلفة إليها.
              </small>
            )}
            {isToEndedUnfrozen && (
              <small style={{ color: '#0284c7', fontWeight: 'bold', display: 'block', marginTop: '4px' }}>
                ℹ️ دورة ({toMonth}) منتهية ولكنها غير مجمدة؛ سيُحسب الخصم في راتبها.
              </small>
            )}
          </div>
        </div>

        {isInstallment && (
          <label style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 12px',
            background: '#fffbeb',
            border: '1px solid #fcd34d',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: 'bold',
            color: '#92400e',
            marginBottom: '12px',
            cursor: 'pointer'
          }}>
            <input
              type="checkbox"
              checked={shiftRemaining}
              onChange={(e) => setShiftRemaining(e.target.checked)}
            />
            <span>ترحيل باقي الأقساط التالية تلقائياً بنفس الفارق الزمني (يُوصى به لمنع تداخل قسطين في شهر واحد)</span>
          </label>
        )}

        {hasAutoSettlementToRevert && !isCycleFrozen(fromMonth, orgSettings) && (
          <div style={{
            background: '#eff6ff',
            border: '1px solid #93c5fd',
            color: '#1e40af',
            padding: '10px 12px',
            borderRadius: '8px',
            fontSize: '12.5px',
            marginBottom: '12px'
          }}>
            <strong>↩️ استرداد خصم دورة منتهية غير مجمدة:</strong> تم رصد خصم آلي مسجل لدورة <strong>{fromMonth}</strong>؛ عند تأكيد التأجيل سيتم إلغاء خصم تلك الدورة وإرجاع المبلغ لحساب الموظف فوراً.
          </div>
        )}

        <div style={{ marginBottom: '14px' }}>
          <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>📝 سبب التأجيل / ملاحظات الإدارة (اختياري):</label>
          <input
            type="text"
            placeholder="مثال: تأجيل قسط هذا الشهر بموافقة الإدارة بسبب ظروف الموظف..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
          />
        </div>

        {/* Live Schedule Before -> After Preview */}
        {previewResult.ok ? (
          <div style={{ background: 'var(--surface-muted)', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)', marginBottom: '16px' }}>
            <div style={{ fontWeight: 'bold', fontSize: '13px', color: 'var(--primary)', marginBottom: '8px' }}>
              📊 المعاينة الحية لجدول الاستحقاق (قبل ← بعد):
            </div>
            <div className="table-responsive">
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'center', background: 'var(--surface)' }}>
                <thead>
                  <tr style={{ background: 'var(--surface-muted)', color: 'var(--text)' }}>
                    <th style={{ padding: '6px', border: '1px solid var(--border)' }}>القسط</th>
                    <th style={{ padding: '6px', border: '1px solid var(--border)' }}>الشهر قبل</th>
                    <th style={{ padding: '6px', border: '1px solid var(--border)' }}>الشهر بعد</th>
                    <th style={{ padding: '6px', border: '1px solid var(--border)' }}>المبلغ</th>
                    <th style={{ padding: '6px', border: '1px solid var(--border)' }}>الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {schedule.map((beforeItem, idx) => {
                    const afterItem = previewResult.afterSchedule[idx] || beforeItem;
                    const changed = beforeItem.dueMonth !== afterItem.dueMonth;
                    return (
                      <tr key={beforeItem.installmentNumber} style={{ background: changed ? '#fffbeb' : 'transparent' }}>
                        <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: 'bold' }}>
                          {isInstallment ? `${beforeItem.installmentNumber}/${schedule.length}` : 'دفعة واحدة'}
                        </td>
                        <td style={{ padding: '6px', border: '1px solid var(--border)', textDecoration: changed ? 'line-through' : 'none', color: changed ? '#9ca3af' : 'inherit' }}>
                          {beforeItem.dueMonth}
                        </td>
                        <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: 'bold', color: changed ? '#b45309' : 'inherit' }}>
                          {afterItem.dueMonth}
                        </td>
                        <td style={{ padding: '6px', border: '1px solid var(--border)', fontWeight: 'bold' }}>
                          {fmt(afterItem.amount)} ج.م
                        </td>
                        <td style={{ padding: '6px', border: '1px solid var(--border)' }}>
                          {afterItem.status === 'paid'
                            ? <span style={{ color: '#16a34a', fontWeight: 'bold' }}>✅ مسدد</span>
                            : (changed
                              ? <span style={{ color: '#b45309', fontWeight: 'bold' }}>⏳ مرحّل</span>
                              : <span style={{ color: 'var(--muted)' }}>مجدول</span>)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '10px 12px', borderRadius: '8px', fontSize: '12.5px', marginBottom: '16px', fontWeight: 'bold' }}>
            ⚠️ {previewResult.error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>إلغاء</button>
          <button
            type="button"
            className="btn btn-start"
            style={{ background: '#d97706', border: 'none' }}
            disabled={!previewResult.ok || isSubmitting}
            onClick={() => onConfirmDefer({
              loan,
              fromMonth,
              toMonth,
              shiftRemaining: isInstallment ? shiftRemaining : false,
              reason
            })}
          >
            {isSubmitting ? 'جاري التنفيذ...' : '⏳ تأكيد التأجيل وإعادة الجدولة'}
          </button>
        </div>
      </div>
    </div>
  );
}
