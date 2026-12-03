import React from 'react';
import { fmt, getEmpDisplayName } from '../../utils/formatters';

/**
 * شبكة بطاقات الموظفين ذوي المديونيات (تخفي الموظفين بدون سلف وتفصل كل نوع بوضوح)
 */
export default function LoanEmployeeCardGrid({
  visibleEmployees = [],
  viewMode = 'cards',
  onOpenEmployeeModal,
  onArchiveSettledEmployee,
  archivingEmployeeId = null
}) {
  const isArchivingEmployee = (empId) => {
    if (!archivingEmployeeId) return false;
    if (typeof archivingEmployeeId === 'object') {
      return Boolean(empId && archivingEmployeeId.employeeId && String(archivingEmployeeId.employeeId) === String(empId));
    }
    return String(archivingEmployeeId) === String(empId);
  };

  if (!Array.isArray(visibleEmployees) || visibleEmployees.length === 0) {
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
        🎉 لا توجد مديونيات أو سلف نشطة تطابق خيارات البحث الحالية (يتم إخفاء الموظفين ذوي الرصيد الصفري تلقائياً).
      </div>
    );
  }

  if (viewMode === 'table') {
    return (
      <div className="table-responsive">
        <table className="bylaws-table">
          <thead>
            <tr>
              <th>كود الموظف</th>
              <th>اسم الموظف</th>
              <th>الفرع</th>
              <th>💵 سلفة شهرية</th>
              <th>📅 سلفة مقسطة</th>
              <th>💊 أدوية آجل</th>
              <th>الإجمالي / المدفوع / المتبقي</th>
              <th>الحالة والإجراء</th>
            </tr>
          </thead>
          <tbody>
            {visibleEmployees.map((empEntry) => {
              const emp = empEntry.employee || empEntry;
              const { breakdown, branchName } = empEntry;
              const { monthly, installment, meds, totalDebt, totalPaid, totalRemaining, isFullySettledAndArchivable } = breakdown;
              const isArchiving = isArchivingEmployee(emp.id);

              return (
                <tr key={emp.id}>
                  <td style={{ fontWeight: '700' }}>{emp.code}</td>
                  <td style={{ fontWeight: '800' }}>{getEmpDisplayName(emp)}</td>
                  <td>{branchName || 'المركز الرئيسي'}</td>
                  <td>
                    {monthly.count > 0 ? (
                      <span style={{ fontSize: '12px', fontWeight: '700', color: '#0f766e' }}>
                        {fmt(monthly.remaining)} / {fmt(monthly.total)} ج.م ({monthly.count})
                      </span>
                    ) : '—'}
                  </td>
                  <td>
                    {installment.count > 0 ? (
                      <span style={{ fontSize: '12px', fontWeight: '700', color: '#1d4ed8' }}>
                        {fmt(installment.remaining)} / {fmt(installment.total)} ج.م ({installment.count})
                      </span>
                    ) : '—'}
                  </td>
                  <td>
                    {meds.count > 0 ? (
                      <span style={{ fontSize: '12px', fontWeight: '700', color: '#b45309' }}>
                        {fmt(meds.remaining)} / {fmt(meds.total)} ج.م ({meds.count})
                      </span>
                    ) : '—'}
                  </td>
                  <td style={{ fontSize: '12.5px' }}>
                    <strong style={{ color: '#0f766e' }}>{fmt(totalDebt)}</strong>
                    {' / '}
                    <span style={{ color: '#16a34a', fontWeight: '700' }}>{fmt(totalPaid)}</span>
                    {' / '}
                    <strong style={{ color: totalRemaining > 0.01 ? '#dc2626' : '#16a34a' }}>{fmt(totalRemaining)} ج.م</strong>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-start loans-exec-focusable"
                        style={{ padding: '4px 10px', fontSize: '12px' }}
                        onClick={() => onOpenEmployeeModal?.(emp, 'all')}
                      >
                        👁️ كشف السلف
                      </button>
                      {isFullySettledAndArchivable && (
                        <button
                          type="button"
                          className="btn btn-ghost loans-exec-focusable"
                          disabled={isArchiving}
                          style={{
                            padding: '4px 10px',
                            fontSize: '12px',
                            background: '#fef3c7',
                            color: '#92400e',
                            border: '1px solid #fcd34d',
                            fontWeight: '700'
                          }}
                          onClick={() => onArchiveSettledEmployee?.(emp, breakdown.activeListLoans)}
                        >
                          {isArchiving ? 'جاري الإزالة...' : '🧹 إزالة من القائمة'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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
      {visibleEmployees.map((empEntry) => {
        const emp = empEntry.employee || empEntry;
        const { breakdown, branchName } = empEntry;
        const {
          monthly,
          installment,
          meds,
          totalDebt,
          totalPaid,
          totalRemaining,
          hasMultipleTypes,
          isFullySettledAndArchivable
        } = breakdown;

        const isSettled = totalRemaining <= 0.01;
        const isPartial = !isSettled && totalPaid > 0.005;
        const isArchiving = isArchivingEmployee(emp.id);

        return (
          <article
            key={emp.id}
            className="loans-exec-card"
            style={{
              background: 'var(--surface, #ffffff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderTop: `4px solid ${isSettled ? '#10b981' : (isPartial ? '#f59e0b' : '#0d9488')}`,
              borderRadius: '14px',
              padding: '16px 18px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '12px',
              boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)'
            }}
          >
            {/* Card Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <h5 style={{ margin: 0, fontFamily: 'Cairo, sans-serif', fontSize: '15.5px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>
                    {getEmpDisplayName(emp)}
                  </h5>
                  {emp.code && (
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: '700',
                        padding: '2px 7px',
                        borderRadius: '6px',
                        background: 'var(--surface-muted, #f1f5f9)',
                        color: 'var(--muted, #475569)',
                        border: '1px solid var(--border, #e2e8f0)'
                      }}
                    >
                      #{emp.code}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span>🏢 {branchName || 'المركز الرئيسي'}</span>
                  {hasMultipleTypes && (
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: '700',
                        padding: '1px 7px',
                        borderRadius: '999px',
                        background: '#eff6ff',
                        color: '#1d4ed8',
                        border: '1px solid #bfdbfe'
                      }}
                    >
                      متعدد الأنواع
                    </span>
                  )}
                </div>
              </div>

              <div>
                {isSettled ? (
                  <span className="badge badge-success" style={{ fontSize: '11.5px', fontWeight: '800' }}>
                    🟢 مسدد بالكامل
                  </span>
                ) : isPartial ? (
                  <span className="badge badge-warning" style={{ fontSize: '11.5px', fontWeight: '800' }}>
                    🟡 سداد جزئي
                  </span>
                ) : (
                  <span className="badge badge-danger" style={{ fontSize: '11.5px', fontWeight: '800' }}>
                    🔴 متبقي مستحق
                  </span>
                )}
              </div>
            </div>

            {/* Overall Totals Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '8px',
                background: 'var(--surface-muted, #f8fafc)',
                border: '1px solid var(--border, #e2e8f0)',
                borderRadius: '10px',
                padding: '9px 10px',
                textAlign: 'center'
              }}
            >
              <div>
                <div style={{ fontSize: '11px', color: 'var(--muted, #64748b)' }}>إجمالي المديونية</div>
                <div style={{ fontSize: '13.5px', fontWeight: '800', color: 'var(--text, #0f172a)' }}>{fmt(totalDebt)} ج.م</div>
              </div>
              <div style={{ borderInlineStart: '1px solid var(--border, #e2e8f0)', borderInlineEnd: '1px solid var(--border, #e2e8f0)' }}>
                <div style={{ fontSize: '11px', color: 'var(--muted, #64748b)' }}>المدفوع</div>
                <div style={{ fontSize: '13.5px', fontWeight: '800', color: '#16a34a' }}>{fmt(totalPaid)} ج.م</div>
              </div>
              <div>
                <div style={{ fontSize: '11px', color: 'var(--muted, #64748b)' }}>المتبقي</div>
                <div style={{ fontSize: '13.5px', fontWeight: '900', color: isSettled ? '#16a34a' : '#dc2626' }}>
                  {fmt(totalRemaining)} ج.م
                </div>
              </div>
            </div>

            {/* 3-Bucket Breakdown Area (only renders active buckets) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {monthly.count > 0 && (
                <div
                  style={{
                    background: '#f0fdfa',
                    border: '1px solid #99f6e4',
                    borderRadius: '10px',
                    padding: '9px 12px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                    <span style={{ fontWeight: '800', fontSize: '12.5px', color: '#0f766e' }}>
                      💵 سلفة شهرية ({monthly.count})
                    </span>
                    <span style={{ fontWeight: '900', fontSize: '12.5px', color: monthly.remaining > 0.01 ? '#dc2626' : '#16a34a' }}>
                      متبقي: {fmt(monthly.remaining)} ج.م
                    </span>
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#115e59', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span>الإجمالي: <strong>{fmt(monthly.total)}</strong> ج.م</span>
                    <span>المدفوع: <strong>{fmt(monthly.paid)}</strong> ج.م</span>
                  </div>
                </div>
              )}

              {installment.count > 0 && (
                <div
                  style={{
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    borderRadius: '10px',
                    padding: '9px 12px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                    <span style={{ fontWeight: '800', fontSize: '12.5px', color: '#1d4ed8' }}>
                      📅 سلفة مقسطة ({installment.count})
                    </span>
                    <span style={{ fontWeight: '900', fontSize: '12.5px', color: installment.remaining > 0.01 ? '#dc2626' : '#16a34a' }}>
                      متبقي: {fmt(installment.remaining)} ج.م
                    </span>
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#1e40af', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span>الإجمالي: <strong>{fmt(installment.total)}</strong> ج.م</span>
                    <span>المدفوع: <strong>{fmt(installment.paid)}</strong> ج.م</span>
                  </div>
                  {(installment.monthlyInstallmentSum > 0 || installment.nextDueMonth) && (
                    <div style={{ fontSize: '11px', color: '#1e3a8a', marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #bfdbfe', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <span>القسط الشهري: <strong>{fmt(installment.monthlyInstallmentSum)} ج.م</strong></span>
                      <span>الاستحقاق القادم: <strong>{installment.nextDueMonth || '—'}</strong></span>
                    </div>
                  )}
                </div>
              )}

              {meds.count > 0 && (
                <div
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: '10px',
                    padding: '9px 12px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                    <span style={{ fontWeight: '800', fontSize: '12.5px', color: '#b45309' }}>
                      💊 أدوية آجل ({meds.count})
                    </span>
                    <span style={{ fontWeight: '900', fontSize: '12.5px', color: meds.remaining > 0.01 ? '#dc2626' : '#16a34a' }}>
                      متبقي: {fmt(meds.remaining)} ج.م
                    </span>
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#92400e', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span>الإجمالي: <strong>{fmt(meds.total)}</strong> ج.م</span>
                    <span>المدفوع: <strong>{fmt(meds.paid)}</strong> ج.م</span>
                  </div>
                  {(meds.installmentCount > 0 || meds.monthlyCount > 0) && (
                    <div style={{ fontSize: '11px', color: '#92400e', marginTop: '4px' }}>
                      {meds.monthlyCount > 0 ? `شهري: ${meds.monthlyCount}` : ''}
                      {meds.monthlyCount > 0 && meds.installmentCount > 0 ? ' • ' : ''}
                      {meds.installmentCount > 0 ? `مقسط: ${meds.installmentCount}` : ''}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '6px', borderTop: '1px solid var(--border, #e2e8f0)' }}>
              <button
                type="button"
                className="btn btn-start loans-exec-focusable"
                style={{ flex: 1, padding: '7px 12px', fontSize: '12.5px', fontWeight: '700' }}
                onClick={() => onOpenEmployeeModal?.(emp, 'all')}
              >
                👁️ عرض كشف السلف والأجل
              </button>
              {isFullySettledAndArchivable && (
                <button
                  type="button"
                  className="btn btn-ghost loans-exec-focusable"
                  disabled={isArchiving}
                  style={{
                    padding: '7px 12px',
                    fontSize: '12.5px',
                    fontWeight: '800',
                    background: '#fef3c7',
                    color: '#92400e',
                    border: '1px solid #fcd34d',
                    borderRadius: '8px'
                  }}
                  onClick={() => onArchiveSettledEmployee?.(emp, breakdown.activeListLoans)}
                  title="إزالة السلف المسددة من الدليل التنفيذي ونقلها إلى الأرشيف مع الاحتفاظ بالسجل المحاسبي"
                >
                  {isArchiving ? 'جاري الإزالة...' : '🧹 إزالة من القائمة'}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
