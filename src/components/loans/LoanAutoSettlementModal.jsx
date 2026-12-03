import React, { useEffect, useMemo, useState } from 'react';
import { fmt } from '../../utils/formatters';

export default function LoanAutoSettlementModal({
  isOpen,
  previewData,
  onClose,
  onConfirmApply,
  isSubmitting = false
}) {
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [showActivePreview, setShowActivePreview] = useState(true);

  const endedCycles = useMemo(() => previewData?.endedCycles || [], [previewData]);
  const currentCycle = previewData?.currentCyclePreview || null;
  const isActiveCycleEnded = Boolean(previewData?.isActiveCycleEnded);

  useEffect(() => {
    if (!isOpen || !previewData) return;
    const initial = new Set();
    (previewData.endedCycles || []).forEach((cycle) => {
      if (cycle.isFrozen) return;
      (cycle.items || []).forEach((item) => {
        if (item.selectionKey) initial.add(item.selectionKey);
      });
    });
    setSelectedKeys(initial);
  }, [isOpen, previewData]);

  const flatSettleableItems = useMemo(() => {
    const list = [];
    endedCycles.forEach((cycle) => {
      (cycle.items || []).forEach((item) => {
        list.push({
          ...item,
          monthStr: cycle.monthStr,
          isRetroactive: cycle.isRetroactive,
          isFrozen: cycle.isFrozen
        });
      });
    });
    return list;
  }, [endedCycles]);

  const selectedEntries = useMemo(() => {
    return flatSettleableItems
      .filter((item) => selectedKeys.has(item.selectionKey))
      .map((item) => ({
        monthStr: item.monthStr,
        loanId: String(item.loanId)
      }));
  }, [flatSettleableItems, selectedKeys]);

  const selectedTotalAmount = useMemo(() => {
    return flatSettleableItems
      .filter((item) => selectedKeys.has(item.selectionKey))
      .reduce((acc, item) => acc + (parseFloat(item.deductedThisMonth) || 0), 0);
  }, [flatSettleableItems, selectedKeys]);

  if (!isOpen || !previewData) return null;

  const toggleItem = (key) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleCycleAll = (cycle) => {
    const keys = (cycle.items || []).map((i) => i.selectionKey).filter(Boolean);
    const allSelected = keys.length > 0 && keys.every((k) => selectedKeys.has(k));
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      keys.forEach((k) => {
        if (allSelected) next.delete(k);
        else next.add(k);
      });
      return next;
    });
  };

  const retroactiveCyclesCount = endedCycles.filter((c) => c.isRetroactive).length;

  return (
    <div className="modal-backdrop" style={{ zIndex: 1200 }}>
      <div
        className="modal-content card"
        style={{
          maxWidth: '1120px',
          width: '96%',
          padding: '24px',
          maxHeight: '90vh',
          overflowY: 'auto',
          background: 'var(--surface)',
          color: 'var(--text)'
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            marginBottom: '18px',
            paddingBottom: '12px',
            borderBottom: '1px solid var(--border)'
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontFamily: 'Cairo', color: '#0f766e', fontSize: '18px' }}>
              ⚡ معاينة وتطبيق الخصم وسداد الأقساط الشهري التلقائي
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
              مراجعة الأقساط المستحقة في الدورات المنتهية والسلف المضافة بأثر رجعي قبل تثبيت إيصالات السداد.
            </p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>
            ✕ إغلاق
          </button>
        </div>

        {/* Retroactive Highlight Banner */}
        {retroactiveCyclesCount > 0 && (
          <div
            style={{
              background: '#fffbeb',
              border: '1px solid #fcd34d',
              color: '#92400e',
              padding: '12px 14px',
              borderRadius: '10px',
              marginBottom: '16px',
              fontSize: '13px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px'
            }}
          >
            <span style={{ fontSize: '18px' }}>🕒</span>
            <div>
              <strong>تم رصد سلف مضافة بأثر رجعي على {retroactiveCyclesCount} دورة شهرية منتهية:</strong>
              <span style={{ display: 'block', marginTop: '2px' }}>
                يمكنك مراجعتها وتحديدها أدناه لتسويتها في تواريخ دوراتها السابقة بدقة دون التأثير على الدورة الحالية.
              </span>
            </div>
          </div>
        )}

        {/* Section 1: Ended Cycles & Retroactive Loans */}
        <div style={{ marginBottom: '22px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
            <h4 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '15px', color: 'var(--text)' }}>
              ✅ الدورات المنتهية والمستحقة للتسوية ({endedCycles.length})
            </h4>
            {flatSettleableItems.length > 0 && (
              <span style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                إجمالي البنود القابلة للتسوية: <strong>{flatSettleableItems.length}</strong> ({fmt(previewData.totalSettleableAmount)} ج.م)
              </span>
            )}
          </div>

          {endedCycles.length === 0 ? (
            <div
              style={{
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                color: '#166534',
                padding: '16px',
                borderRadius: '10px',
                fontSize: '13.5px',
                textAlign: 'center'
              }}
            >
              ✅ جميع الأقساط والسلف المستحقة في الدورات المنتهية مسددة وموثقة بالكامل، ولا توجد سلف معلقة بأثر رجعي.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {endedCycles.map((cycle) => {
                const cycleKeys = (cycle.items || []).map((i) => i.selectionKey).filter(Boolean);
                const selectedInCycle = cycleKeys.filter((k) => selectedKeys.has(k)).length;
                const allInCycleSelected = cycleKeys.length > 0 && selectedInCycle === cycleKeys.length;

                return (
                  <div
                    key={cycle.monthStr}
                    style={{
                      border: cycle.isRetroactive ? '1.5px solid #f59e0b' : '1px solid var(--border)',
                      borderRadius: '12px',
                      overflow: 'hidden',
                      background: 'var(--surface)'
                    }}
                  >
                    <div
                      style={{
                        background: cycle.isRetroactive ? '#fef3c7' : 'var(--surface-muted)',
                        padding: '10px 14px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                        borderBottom: '1px solid var(--border)'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13.5px' }}>
                          <input
                            type="checkbox"
                            checked={allInCycleSelected}
                            onChange={() => toggleCycleAll(cycle)}
                          />
                          <span>دورة شهر {cycle.monthStr}</span>
                        </label>
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                          ({cycle.cycleRange?.startDate} ➔ {cycle.cycleRange?.endDate})
                        </span>
                        {cycle.isRetroactive && (
                          <span className="badge badge-warning" style={{ fontSize: '11px' }}>
                            🕒 بأثر رجعي على دورة سابقة
                          </span>
                        )}
                        {cycle.isFrozen && (
                          <span className="badge badge-danger" style={{ fontSize: '11px' }}>
                            🔒 دورة رواتب مجمدة (اختياري)
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '12.5px', fontWeight: 'bold', color: '#0f766e' }}>
                        المحدد: {selectedInCycle}/{cycle.items.length} • إجمالي الدورة: {fmt(cycle.totalAmount)} ج.م
                      </div>
                    </div>

                    {cycle.isFrozen && (
                      <div
                        style={{
                          background: '#fef2f2',
                          color: '#991b1b',
                          padding: '8px 14px',
                          fontSize: '12px',
                          borderBottom: '1px solid #fecaca'
                        }}
                      >
                        ⚠️ تنبيه: دورة ({cycle.monthStr}) مجمدة رسمياً في الرواتب؛ لذا تم إلغاء تحديد بنودها افتراضياً. تحديدها سيوثق إيصال السداد في سجل السلفة دون تعديل لقطة الراتب المجمدة تلقائياً.
                      </div>
                    )}

                    <div className="table-responsive">
                      <table className="bylaws-table" style={{ fontSize: '12.5px', marginBottom: 0 }}>
                        <thead>
                          <tr>
                            <th style={{ width: '40px', textAlign: 'center' }}>تحديد</th>
                            <th>الموظف</th>
                            <th>النوع والقسط</th>
                            <th>تاريخ السلفة</th>
                            <th>إجمالي السلفة</th>
                            <th>المدفوع سابقاً</th>
                            <th>المبلغ المستحق خصمه</th>
                            <th>المتبقي بعد التسوية</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cycle.items.map((item) => {
                            const isChecked = selectedKeys.has(item.selectionKey);
                            return (
                              <tr
                                key={item.selectionKey}
                                onClick={() => toggleItem(item.selectionKey)}
                                style={{
                                  cursor: 'pointer',
                                  background: isChecked ? 'rgba(13, 148, 136, 0.06)' : 'transparent'
                                }}
                              >
                                <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleItem(item.selectionKey)}
                                  />
                                </td>
                                <td>
                                  <div style={{ fontWeight: '700' }}>{item.employeeName}</div>
                                  {item.employeeCode && (
                                    <small style={{ color: 'var(--muted)' }}>كود: {item.employeeCode}</small>
                                  )}
                                </td>
                                <td>
                                  <div>{item.typeLabel}</div>
                                  {item.notes && item.notes !== '—' && (
                                    <small style={{ color: 'var(--muted)' }}>{item.notes}</small>
                                  )}
                                </td>
                                <td>{item.date || '—'}</td>
                                <td>{fmt(item.totalAmount)} ج.م</td>
                                <td style={{ color: '#16a34a' }}>{fmt(item.paidAmount)} ج.م</td>
                                <td style={{ fontWeight: '800', color: '#dc2626' }}>
                                  {fmt(item.deductedThisMonth)} ج.م
                                </td>
                                <td style={{ fontWeight: '700', color: item.remainingBalance <= 0 ? '#16a34a' : 'var(--text)' }}>
                                  {fmt(item.remainingBalance)} ج.م
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Section 2: Active Cycle Guard (Preview Only) */}
        {currentCycle && (
          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: '12px',
              background: 'var(--surface-muted)',
              overflow: 'hidden',
              marginBottom: '20px'
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '8px',
                borderBottom: showActivePreview ? '1px solid var(--border)' : 'none'
              }}
            >
              <div>
                <div style={{ fontWeight: 'bold', fontSize: '13.5px', color: isActiveCycleEnded ? '#0f766e' : '#b45309' }}>
                  {isActiveCycleEnded
                    ? `📌 الدورة الحالية (${currentCycle.monthStr})`
                    : `🔒 الدورة الحالية النشطة (${currentCycle.monthStr}) — معاينة استرشادية فقط`}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
                  نطاق الدورة: {currentCycle.cycleRange?.startDate} ➔ {currentCycle.cycleRange?.endDate}
                  {!isActiveCycleEnded && ' • ممنوع الإغلاق أو الخصم التلقائي قبل انتهاء تاريخ الدورة'}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ fontSize: '12px', padding: '4px 10px' }}
                onClick={() => setShowActivePreview((v) => !v)}
              >
                {showActivePreview ? 'إخفاء المعاينة ▲' : `عرض المعاينة (${currentCycle.items.length}) ▼`}
              </button>
            </div>

            {showActivePreview && (
              <div style={{ background: 'var(--surface)', padding: '12px 14px' }}>
                {currentCycle.items.length === 0 ? (
                  <div style={{ fontSize: '12.5px', color: 'var(--muted)', textAlign: 'center', padding: '8px' }}>
                    لا توجد أقساط أو سلف مجدولة للخصم في الدورة النشطة ({currentCycle.monthStr}) حتى الآن.
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: '12px', color: '#92400e', marginBottom: '8px' }}>
                      ℹ️ هذه الأقساط ({currentCycle.items.length} بند بإجمالي {fmt(currentCycle.totalAmount)} ج.م) ستُخصم تلقائياً عند انتهاء الدورة في {currentCycle.cycleRange?.endDate} ولا يمكن تسويتها مبكراً من هذا الزر.
                    </div>
                    <div className="table-responsive">
                      <table className="bylaws-table" style={{ fontSize: '12px', marginBottom: 0 }}>
                        <thead>
                          <tr>
                            <th>الموظف</th>
                            <th>النوع والقسط</th>
                            <th>تاريخ السلفة</th>
                            <th>الخصم المتوقع عند الإغلاق</th>
                            <th>المتبقي بعدها</th>
                          </tr>
                        </thead>
                        <tbody>
                          {currentCycle.items.map((item) => (
                            <tr key={item.selectionKey}>
                              <td style={{ fontWeight: '700' }}>
                                {item.employeeName} {item.employeeCode ? `(${item.employeeCode})` : ''}
                              </td>
                              <td>{item.typeLabel}</td>
                              <td>{item.date || '—'}</td>
                              <td style={{ fontWeight: '700', color: '#b45309' }}>{fmt(item.deductedThisMonth)} ج.م</td>
                              <td>{fmt(item.remainingBalance)} ج.م</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
            paddingTop: '14px',
            borderTop: '1px solid var(--border)'
          }}
        >
          <div style={{ fontSize: '13.5px' }}>
            المختار للتسوية الآن: <strong>{selectedEntries.length}</strong> بند • الإجمالي:{' '}
            <strong style={{ color: '#0f766e', fontSize: '15px' }}>{fmt(selectedTotalAmount)} ج.م</strong>
          </div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={isSubmitting}>
              إلغاء وإغلاق
            </button>
            <button
              type="button"
              className="btn btn-start"
              style={{
                background: selectedEntries.length > 0 ? '#0f766e' : '#94a3b8',
                padding: '8px 18px',
                cursor: selectedEntries.length > 0 ? 'pointer' : 'not-allowed'
              }}
              disabled={selectedEntries.length === 0 || isSubmitting}
              onClick={() => onConfirmApply(selectedEntries)}
            >
              {isSubmitting
                ? '⏳ جاري التطبيق...'
                : `⚡ تأكيد وتطبيق التسوية (${selectedEntries.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
