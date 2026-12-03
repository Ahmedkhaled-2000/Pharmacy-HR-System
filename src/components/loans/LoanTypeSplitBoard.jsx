import React from 'react';
import { fmt } from '../../utils/formatters';

const BUCKET_META = {
  monthly: {
    title: '💵 السلف الشهرية',
    emptyText: 'لا توجد سلف شهرية مطابقة للفلاتر الحالية.',
    accent: '#0d9488',
    badgeBg: '#f0fdfa',
    badgeBorder: '#99f6e4',
    badgeText: '#0f766e'
  },
  installment: {
    title: '📅 السلف المقسطة',
    emptyText: 'لا توجد سلف مقسطة مطابقة للفلاتر الحالية.',
    accent: '#2563eb',
    badgeBg: '#eff6ff',
    badgeBorder: '#bfdbfe',
    badgeText: '#1d4ed8'
  },
  meds: {
    title: '💊 الأدوية والمشتريات الآجل',
    emptyText: 'لا توجد مديونيات أدوية آجل مطابقة للفلاتر الحالية.',
    accent: '#d97706',
    badgeBg: '#fffbeb',
    badgeBorder: '#fde68a',
    badgeText: '#b45309'
  }
};

/**
 * لوحة عرض البطاقات المنفصلة حسب النوع:
 * 'monthly' | 'installment' | 'meds'
 */
export default function LoanTypeSplitBoard({
  bucketType = 'monthly',
  cards = [],
  onPayLoan,
  onDeferLoan,
  onConvertLoan,
  onEditLoan,
  onDeleteLoan,
  onArchiveLoan,
  onOpenEmployeeModal,
  archivingLoanId = null
}) {
  const meta = BUCKET_META[bucketType] || BUCKET_META.monthly;
  const isArchivingTargetLoan = (loanId) => {
    if (!archivingLoanId) return false;
    if (typeof archivingLoanId === 'object') {
      return Boolean(loanId && Array.isArray(archivingLoanId.loanIds) && archivingLoanId.loanIds.includes(String(loanId)));
    }
    return String(archivingLoanId) === String(loanId);
  };

  if (!Array.isArray(cards) || cards.length === 0) {
    return (
      <div
        style={{
          textAlign: 'center',
          padding: '36px 20px',
          background: 'var(--surface-muted, #f8fafc)',
          border: '1px dashed var(--border, #cbd5e1)',
          borderRadius: '14px',
          color: 'var(--muted, #64748b)',
          fontSize: '14px'
        }}
      >
        {meta.emptyText}
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
        gap: '16px'
      }}
    >
      {cards.map((loan) => {
        const m = loan._metrics || {};
        const total = m.total ?? (parseFloat(loan.amount) || 0);
        const paid = m.paid ?? (parseFloat(loan.paidAmount) || 0);
        const remaining = m.remaining ?? Math.max(0, total - paid);
        const isSettled = m.isSettled ?? remaining <= 0.01;
        const isPartial = !isSettled && paid > 0.005;
        const schedule = Array.isArray(m.schedule) ? m.schedule : [];
        const monthsCount = m.monthsCount || 1;
        const paidInstCount = m.paidInstallmentsCount || 0;
        const progressPct = isSettled
          ? 100
          : (total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0);
        const medsList = Array.isArray(loan.medsItems || loan.medicines) ? (loan.medsItems || loan.medicines) : [];
        const isArchiving = isArchivingTargetLoan(loan.id);

        return (
          <article
            key={loan.id}
            className="loans-exec-card"
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderTop: `4px solid ${isSettled ? '#10b981' : meta.accent}`,
              borderRadius: '14px',
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '11px',
              boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)'
            }}
          >
            {/* Card Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <h5 style={{ margin: 0, fontFamily: 'Cairo, sans-serif', fontSize: '15px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
                    {loan.employeeName || 'موظف'}
                  </h5>
                  {loan.employeeCode && (
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: '700',
                        padding: '1px 6px',
                        borderRadius: '6px',
                        background: 'var(--surface-muted, #f1f5f9)',
                        color: 'var(--muted, #475569)',
                        border: '1px solid var(--border, #e2e8f0)'
                      }}
                    >
                      #{loan.employeeCode}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '11.5px', color: 'var(--muted, #64748b)', marginTop: '3px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <span>🏢 {loan.branchName || 'المركز الرئيسي'}</span>
                  <span>📅 {loan.date || '—'}</span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                {isSettled ? (
                  <span className="badge badge-success" style={{ fontSize: '11px' }}>🟢 مسدد بالكامل</span>
                ) : isPartial ? (
                  <span className="badge badge-warning" style={{ fontSize: '11px' }}>🟡 سداد جزئي</span>
                ) : (
                  <span className="badge badge-danger" style={{ fontSize: '11px' }}>🔴 متبقي مستحق</span>
                )}

                {bucketType === 'meds' && (
                  <span
                    style={{
                      fontSize: '10.5px',
                      fontWeight: '800',
                      padding: '1px 7px',
                      borderRadius: '999px',
                      background: m.isInstallment ? '#eff6ff' : '#fffbeb',
                      color: m.isInstallment ? '#1d4ed8' : '#b45309',
                      border: `1px solid ${m.isInstallment ? '#bfdbfe' : '#fde68a'}`
                    }}
                  >
                    {m.isInstallment ? `📅 مقسط (${monthsCount} شهور)` : '💵 دفعة دورة واحدة'}
                  </span>
                )}
              </div>
            </div>

            {/* Due Month + Deferral Badge */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              {m.nextDueMonth && (
                <span
                  style={{
                    fontSize: '11.5px',
                    fontWeight: '700',
                    padding: '3px 8px',
                    borderRadius: '7px',
                    background: meta.badgeBg,
                    color: meta.badgeText,
                    border: `1px solid ${meta.badgeBorder}`
                  }}
                >
                  {m.isInstallment
                    ? `📅 الاستحقاق القادم (${m.nextInstallmentNumber || 1}/${monthsCount}): ${m.nextDueMonth}`
                    : `📅 استحقاق دورة: ${m.nextDueMonth}`}
                </span>
              )}
              {m.lastDeferral && (
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: '700',
                    padding: '3px 8px',
                    borderRadius: '7px',
                    background: '#fffbeb',
                    color: '#b45309',
                    border: '1px solid #fde68a'
                  }}
                >
                  ⏳ مؤجل من {m.lastDeferral.fromMonth} ← {m.lastDeferral.toMonth}
                </span>
              )}
            </div>

            {/* Installment Progress & Mini-Timeline */}
            {(bucketType === 'installment' || (bucketType === 'meds' && m.isInstallment)) && (
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid var(--border, #e2e8f0)',
                  borderRadius: '10px',
                  padding: '9px 11px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', marginBottom: '5px' }}>
                  <span style={{ fontWeight: '700', color: '#1e3a8a' }}>
                    تقدم الأقساط: {paidInstCount} / {monthsCount} ({progressPct}%)
                  </span>
                  <span style={{ fontWeight: '800', color: '#1d4ed8' }}>
                    القسط: {fmt(m.monthlyDeduction)} ج.م/شهر
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: '7px',
                    borderRadius: '999px',
                    background: '#e2e8f0',
                    overflow: 'hidden',
                    marginBottom: schedule.length > 1 ? '7px' : 0
                  }}
                >
                  <div
                    style={{
                      width: `${progressPct}%`,
                      height: '100%',
                      background: isSettled ? '#10b981' : '#2563eb',
                      borderRadius: '999px'
                    }}
                  />
                </div>
                {schedule.length > 1 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                    {schedule.map((sc) => (
                      <span
                        key={sc.installmentNumber}
                        title={`قسط ${sc.installmentNumber}: شهر ${sc.dueMonth} (${fmt(sc.amount)} ج.م)`}
                        style={{
                          fontSize: '10px',
                          padding: '1px 5px',
                          borderRadius: '4px',
                          fontWeight: 'bold',
                          background: sc.status === 'paid' ? '#dcfce7' : (sc.deferredFrom ? '#fef3c7' : '#ffffff'),
                          color: sc.status === 'paid' ? '#166534' : (sc.deferredFrom ? '#92400e' : '#334155'),
                          border: '1px solid rgba(0,0,0,0.08)'
                        }}
                      >
                        {String(sc.dueMonth || '').slice(5)}{sc.status === 'paid' ? '✅' : (sc.deferredFrom ? '⏸️' : '⏳')}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Meds Items Preview */}
            {bucketType === 'meds' && medsList.length > 0 && (
              <div
                style={{
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '9px',
                  padding: '8px 10px',
                  fontSize: '11.5px'
                }}
              >
                <div style={{ fontWeight: '800', color: '#92400e', marginBottom: '4px' }}>
                  💊 الأصناف المسجلة ({medsList.length}):
                </div>
                {medsList.slice(0, 3).map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#78350f' }}>
                    <span>• {item.name || item.title} (×{item.qty || 1})</span>
                    <strong>{fmt((parseFloat(item.price) || 0) * (parseFloat(item.qty) || 1))} ج.م</strong>
                  </div>
                ))}
                {medsList.length > 3 && (
                  <div style={{ fontSize: '11px', color: '#b45309', marginTop: '2px', fontWeight: '700' }}>
                    + {medsList.length - 3} أصناف أخرى...
                  </div>
                )}
              </div>
            )}

            {/* Amounts Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '6px',
                background: 'var(--surface-muted, #f8fafc)',
                border: '1px solid var(--border, #e2e8f0)',
                borderRadius: '9px',
                padding: '8px',
                textAlign: 'center'
              }}
            >
              <div>
                <div style={{ fontSize: '10.5px', color: 'var(--muted, #64748b)' }}>المبلغ الكلي</div>
                <div style={{ fontSize: '13px', fontWeight: '800' }}>{fmt(total)} ج.م</div>
              </div>
              <div style={{ borderInlineStart: '1px solid var(--border, #e2e8f0)', borderInlineEnd: '1px solid var(--border, #e2e8f0)' }}>
                <div style={{ fontSize: '10.5px', color: 'var(--muted, #64748b)' }}>المدفوع</div>
                <div style={{ fontSize: '13px', fontWeight: '800', color: '#16a34a' }}>{fmt(paid)} ج.م</div>
              </div>
              <div>
                <div style={{ fontSize: '10.5px', color: 'var(--muted, #64748b)' }}>المتبقي</div>
                <div style={{ fontSize: '13px', fontWeight: '900', color: isSettled ? '#16a34a' : '#dc2626' }}>
                  {fmt(remaining)} ج.م
                </div>
              </div>
            </div>

            {loan.notes && (
              <div style={{ fontSize: '11.5px', color: 'var(--muted, #475569)', lineHeight: 1.45 }}>
                📝 {loan.notes}
              </div>
            )}

            {/* Quick Actions */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid var(--border, #e2e8f0)' }}>
              {!isSettled && (
                <button
                  type="button"
                  className="btn btn-start loans-exec-focusable"
                  style={{ padding: '4px 10px', fontSize: '11.5px', background: '#10b981', border: 'none', fontWeight: '700' }}
                  onClick={() => onPayLoan?.(loan)}
                >
                  💵 سداد
                </button>
              )}
              {!isSettled && !m.isInstallment && (
                <button
                  type="button"
                  className="btn btn-ghost loans-exec-focusable"
                  style={{ padding: '4px 9px', fontSize: '11.5px', color: '#0284c7', background: '#f0f9ff', border: '1px solid #bae6fd', fontWeight: '700' }}
                  onClick={() => onConvertLoan?.(loan)}
                >
                  🔄 تحويل لمقسطة
                </button>
              )}
              {m.hasDeferrableEntry && (
                <button
                  type="button"
                  className="btn btn-ghost loans-exec-focusable"
                  style={{ padding: '4px 9px', fontSize: '11.5px', color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', fontWeight: '700' }}
                  onClick={() => onDeferLoan?.(loan)}
                >
                  ⏳ تأجيل
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost loans-exec-focusable"
                style={{ padding: '4px 9px', fontSize: '11.5px', color: '#475569', background: 'var(--surface, #ffffff)', border: '1px solid var(--border, #e2e8f0)' }}
                onClick={() => onEditLoan?.(loan)}
              >
                ✏️ تعديل
              </button>
              {isSettled && (
                <button
                  type="button"
                  className="btn btn-ghost loans-exec-focusable"
                  disabled={isArchiving}
                  style={{ padding: '4px 9px', fontSize: '11.5px', color: '#92400e', background: '#fef3c7', border: '1px solid #fcd34d', fontWeight: '700' }}
                  onClick={() => onArchiveLoan?.(loan)}
                >
                  {isArchiving ? 'جاري الإزالة...' : '🧹 إزالة من القائمة'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost loans-exec-focusable"
                style={{ padding: '4px 9px', fontSize: '11.5px', color: '#dc2626', background: '#fef2f2', border: '1px solid #fecaca' }}
                onClick={() => onDeleteLoan?.(loan.id)}
              >
                🗑️ حذف
              </button>
              {onOpenEmployeeModal && (
                <button
                  type="button"
                  className="btn btn-ghost loans-exec-focusable"
                  style={{ padding: '4px 9px', fontSize: '11.5px', color: '#0f766e', border: '1px solid var(--border, #e2e8f0)' }}
                  onClick={() => onOpenEmployeeModal(loan.employee || { id: loan.employeeId, name: loan.employeeName, code: loan.employeeCode }, bucketType)}
                >
                  👁️ الكشف
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
