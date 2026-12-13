import React, { useState, useEffect } from 'react';
import {
  X,
  Clock,
  Package,
  Building2,
  User,
  Truck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileText,
  RefreshCw,
  Phone,
  History
} from 'lucide-react';
import { outstockGetCrossBranchItemHistory } from '../../../utils/outstockApiClient';
import { formatSlaDuration } from '../../../utils/outstockSlaEngine';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { getOutstockOrderTypeMeta } from '../../../utils/outstockOrderTypeHelper';

function formatDt(val) {
  if (!val) return '—';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
}

function getStatusMeta(rawStatus) {
  const st = String(rawStatus || '').toLowerCase();
  if (st === 'delivered') return { label: 'تم التسليم للعميل ✅', bg: '#ede9fe', color: '#6d28d9' };
  if (st === 'available_by_procurement' || st === 'available' || st === 'ready_for_pickup') {
    return { label: 'تم التوفير بالفرع ✅', bg: '#dcfce7', color: '#15803d' };
  }
  if (st === 'in_preparation') return { label: 'قيد التجهيز 🚚', bg: '#e0f2fe', color: '#0369a1' };
  if (st === 'unavailable' || st === 'unavailable_in_market') return { label: 'غير متوفر (عجز سوقي) ❌', bg: '#fee2e2', color: '#b91c1c' };
  if (st.includes('restock')) return { label: 'أُعيد توافره 🔄', bg: '#ecfdf5', color: '#047857' };
  if (st.includes('return')) return { label: 'مرتجع ↩️', bg: '#f1f5f9', color: '#475569' };
  if (st.includes('cancel')) return { label: 'ملغي 🚫', bg: '#f8fafc', color: '#94a3b8' };
  return { label: 'قيد الانتظار ⏳', bg: '#fef3c7', color: '#b45309' };
}

/**
 * UnifiedItem360Modal
 * نافذة 360 درجة موحدة لعرض:
 * 1. كافة أزمنة الردود والمراحل الثلاث (إرسال الطلب -> قيد التجهيز -> القرار النهائي -> التسليم)
 * 2. كافة تفاصيل طلب الصنف الحالي والعميل والمورد والأسعار والملاحظات
 * 3. سجل طلبات هذا الصنف في جميع الفروع
 */
export default function UnifiedItem360Modal({
  item,
  onClose,
  showOrderNumber = true,
  showStageTimelines = true
}) {
  const [historyData, setHistoryData] = useState(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  const medName = item?.medicationName || item?.medication_name || '';

  useEffect(() => {
    if (!item) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  useEffect(() => {
    if (!medName) return;
    let cancelled = false;
    setIsLoadingHistory(true);
    outstockGetCrossBranchItemHistory(medName, 80, true)
      .then((res) => {
        if (!cancelled && res?.success) {
          setHistoryData(res);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoadingHistory(false);
      });
    return () => { cancelled = true; };
  }, [medName]);

  if (!item) return null;

  const normSt = String(item.itemStatus || item.decisionCategory || '').toLowerCase();
  const isPrepOrPending = Boolean(
    item.isInPreparation ||
    item.isPending ||
    ['in_preparation', 'pending', 'pending_procurement'].includes(normSt)
  );
  const sentAt = item.sentToProcurementAt || item.sentAt || item.createdAt;
  const inPrepAt = item.inPreparationAt;
  const finalAt = isPrepOrPending ? null : (item.finalDecisionAt || item.procurementRepliedAt);
  const deliveredAt = item.deliveredAt;
  const statusMeta = getStatusMeta(item.itemStatus);

  const summary = historyData?.summary || {};
  const byBranch = Array.isArray(historyData?.byBranch) ? historyData.byBranch : [];
  const crossHistory = Array.isArray(historyData?.history) ? historyData.history : [];

  return (
    <div className="outstock-modal-backdrop" style={{ zIndex: 100030 }} onClick={onClose}>
      <div className="outstock-modal-panel modal-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="outstock-modal-drag-handle" />
        <div className="outstock-modal-header">
          <h3 style={{ fontSize: '16px', gap: '8px' }}>
            <FileText size={18} color="#0284c7" />
            <span style={{ wordBreak: 'break-word' }}>تفاصيل الصنف وسجله الشامل: {medName}</span>
          </h3>
          <button type="button" className="outstock-modal-close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="outstock-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* ── 1. الخط الزمني لأوقات الردود والمراحل الثلاث (للمالك فقط) ── */}
          {showStageTimelines && (
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <strong style={{ fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Clock size={16} color="#0284c7" />
                <span>الخط الزمني وأزمنة الردود للقرارات</span>
              </strong>
              <span style={{ background: statusMeta.bg, color: statusMeta.color, padding: '3px 10px', borderRadius: '99px', fontSize: '12px', fontWeight: 800 }}>
                {statusMeta.label}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px' }}>
              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '10px 12px' }}>
                <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>1️⃣ وقت إرسال الطلب</div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', marginTop: '3px' }}>{formatDt(sentAt)}</div>
                <div style={{ fontSize: '11px', color: '#0f766e', marginTop: '2px' }}>
                  بواسطة: {item.pharmacistName || 'صيدلي الفرع'}
                </div>
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #bae6fd', borderRadius: '10px', padding: '10px 12px' }}>
                <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: 700 }}>2️⃣ وقت قرار قيد التجهيز</div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: inPrepAt ? '#0c4a6e' : (finalAt ? '#475569' : '#94a3b8'), marginTop: '3px' }}>
                  {inPrepAt ? formatDt(inPrepAt) : (finalAt ? '⚡ حسم مباشر (دون تجهيز)' : '—')}
                </div>
                <div style={{ fontSize: '11px', color: '#0284c7', marginTop: '2px' }}>
                  {item.prepMinutes !== null && item.prepMinutes !== undefined
                    ? `استغرق: ${formatSlaDuration(item.prepMinutes)}`
                    : (item.inPreparationBy ? `بواسطة: ${item.inPreparationBy}` : (finalAt ? 'تم الحسم مباشرة من الانتظار' : 'لم يُسجل قرار تجهيز بعد'))}
                </div>
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '10px 12px' }}>
                <div style={{ fontSize: '11px', color: '#15803d', fontWeight: 700 }}>3️⃣ وقت القرار النهائي (توفير/عجز)</div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: finalAt ? '#14532d' : '#94a3b8', marginTop: '3px' }}>
                  {formatDt(finalAt)}
                </div>
                <div style={{ fontSize: '11px', color: '#15803d', marginTop: '2px' }}>
                  {item.finalMinutes !== null && item.finalMinutes !== undefined
                    ? `الإجمالي: ${formatSlaDuration(item.finalMinutes)}`
                    : (item.finalDecisionBy || item.procurementRepliedBy ? `بواسطة: ${item.finalDecisionBy || item.procurementRepliedBy}` : 'بانتظار الحسم')}
                </div>
                {item.prepToFinalMinutes !== null && item.prepToFinalMinutes !== undefined && (
                  <div style={{ fontSize: '10.5px', color: '#475569', marginTop: '2px' }}>
                    (من التجهيز للحسم: {formatSlaDuration(item.prepToFinalMinutes)})
                  </div>
                )}
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #ddd6fe', borderRadius: '10px', padding: '10px 12px' }}>
                <div style={{ fontSize: '11px', color: '#6d28d9', fontWeight: 700 }}>4️⃣ التسليم الفعلي</div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: deliveredAt ? '#4c1d95' : '#94a3b8', marginTop: '3px' }}>
                  {formatDt(deliveredAt)}
                </div>
                <div style={{ fontSize: '11px', color: '#6d28d9', marginTop: '2px' }}>
                  {item.responseMinutes ? `صافي SLA: ${formatSlaDuration(item.responseMinutes)}` : '—'}
                </div>
              </div>
            </div>
          </div>
          )}

          {/* ── 2. تفاصيل طلب الصنف الحالي ── */}
          <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px' }}>
            <strong style={{ fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
              <Package size={16} color="#059669" />
              <span>تفاصيل طلب الصنف الحالي</span>
              {(() => {
                const otMeta = getOutstockOrderTypeMeta(item);
                const itMeta = getOutstockItemTypeMeta(item.itemType || item.item_type || 'medication');
                return (
                  <>
                    <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}` }}>
                      {otMeta.itemBadgeLabel}
                    </span>
                    <span style={{ fontSize: '10.5px', fontWeight: 700, padding: '2px 8px', borderRadius: '99px', background: itMeta.bg, color: itMeta.color, border: `1px solid ${itMeta.border}` }}>
                      {itMeta.badgeLabel}
                    </span>
                  </>
                );
              })()}
            </strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', fontSize: '12.5px' }}>
              {showOrderNumber && (
                <div>
                  <span style={{ color: '#64748b' }}>رقم الطلب: </span>
                  <strong style={{ color: '#0f172a' }}>{item.orderNumber || '—'}</strong>
                </div>
              )}
              <div>
                <span style={{ color: '#64748b' }}>الفرع الطالب: </span>
                <strong style={{ color: '#0f766e' }}>{item.branchName || '—'}</strong>
              </div>
              <div>
                <span style={{ color: '#64748b' }}>الكمية: </span>
                <strong>
                  {item.quantity} {item.unitType === 'strip' ? 'شريط' : item.unitType === 'pack' ? 'علبة' : (item.unitType || 'علبة')}
                </strong>
                {item.originalQuantity && item.originalQuantity !== item.quantity && (
                  <span style={{ fontSize: '11px', color: '#d97706', marginRight: '4px' }}>(أصل: {item.originalQuantity})</span>
                )}
              </div>
              <div>
                <span style={{ color: '#64748b' }}>السعر: </span>
                <strong style={{ color: '#0284c7' }}>{parseFloat(item.unitPrice || 0).toFixed(2)} ج.م</strong>
              </div>
              <div>
                <span style={{ color: '#64748b' }}>العميل: </span>
                <strong>{item.customerName || 'عميل نقدي / فرع'}</strong>
                {item.customerPhone && (
                  <span style={{ color: '#059669', marginRight: '6px', direction: 'ltr', unicodeBidi: 'isolate' }}>
                    <Phone size={11} style={{ display: 'inline', marginLeft: '2px' }} />
                    {item.customerPhone}
                  </span>
                )}
              </div>
              <div>
                <span style={{ color: '#64748b' }}>مسؤول المشتريات: </span>
                <strong>{item.finalDecisionBy || item.repliedBy || item.procurementRepliedBy || item.inPreparationBy || '—'}</strong>
              </div>
              {item.supplierName && (
                <div>
                  <span style={{ color: '#64748b' }}>المورد المعتمد: </span>
                  <strong><Truck size={12} style={{ display: 'inline' }} /> {item.supplierName}</strong>
                </div>
              )}
            </div>

            {item.procurementNotes && (
              <div style={{ marginTop: '10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: '#92400e' }}>
                <strong>📝 ملاحظات المشتريات:</strong> {item.procurementNotes}
              </div>
            )}
          </div>

          {/* ── 3. سجل طلبات هذا الصنف في جميع الفروع ── */}
          <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
              <strong style={{ fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <History size={16} color="#7c3aed" />
                <span>سجل طلبات هذا الصنف في جميع الفروع</span>
              </strong>
              {!isLoadingHistory && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px', fontWeight: 800 }}>
                  <span style={{ background: '#f1f5f9', color: '#334155', padding: '2px 8px', borderRadius: '6px' }}>
                    {summary.total_orders || 0} طلب في {summary.branches_count || 0} فروع
                  </span>
                  <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '6px' }}>
                    إجمالي الكمية: {summary.total_qty || 0}
                  </span>
                  <span style={{ background: '#ede9fe', color: '#6d28d9', padding: '2px 8px', borderRadius: '6px' }}>
                    مسلم: {summary.delivered_qty || 0}
                  </span>
                  {Number(summary.unavailable_count || 0) > 0 && (
                    <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '6px' }}>
                      مرات العجز: {summary.unavailable_count}
                    </span>
                  )}
                  {(Number(summary.customer_orders || 0) > 0 || Number(summary.branch_orders || 0) > 0) && (
                    <>
                      <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '6px' }}>
                        👤 عملاء: {summary.customer_orders || 0} طلب ({summary.customer_qty || 0} وحدة)
                      </span>
                      <span style={{ background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: '6px' }}>
                        📦 عجز فرع: {summary.branch_orders || 0} طلب ({summary.branch_qty || 0} وحدة)
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>

            {isLoadingHistory ? (
              <div style={{ textAlign: 'center', padding: '24px', color: '#64748b' }}>
                <RefreshCw size={18} className="outstock-spin" style={{ display: 'inline-block', marginLeft: '6px' }} />
                جاري جلب سجل الصنف عبر جميع الفروع...
              </div>
            ) : crossHistory.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '20px', color: '#64748b', fontSize: '12.5px' }}>
                لا توجد سجلات أخرى لهذا الصنف عبر الفروع.
              </div>
            ) : (
              <>
                {byBranch.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                    {byBranch.map((br) => (
                      <div
                        key={br.branch_id}
                        style={{
                          background: '#f8fafc',
                          border: '1px solid #cbd5e1',
                          borderRadius: '8px',
                          padding: '6px 10px',
                          fontSize: '11.5px'
                        }}
                      >
                        <strong style={{ color: '#0f766e' }}><Building2 size={11} style={{ display: 'inline' }} /> {br.branch_name}</strong>
                        <span style={{ color: '#475569', marginRight: '6px' }}>
                          ({br.orders_count} طلب • كمية {br.total_qty} • مسلم {br.delivered_qty})
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
                  {crossHistory.map((h, i) => {
                    const sm = getStatusMeta(h.item_status);
                    const rowOt = getOutstockOrderTypeMeta(h.order_type);
                    return (
                      <div
                        key={h.item_id || i}
                        style={{
                          border: '1px solid #e2e8f0',
                          borderRadius: '10px',
                          padding: '9px 12px',
                          background: '#f8fafc',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '8px',
                          fontSize: '12px'
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ background: rowOt.bg, color: rowOt.darkText, border: `1px solid ${rowOt.border}`, padding: '1px 6px', borderRadius: '99px', fontSize: '10px', fontWeight: 800 }}>
                              {rowOt.badgeLabel}
                            </span>
                            {showOrderNumber && <strong style={{ color: '#0f172a' }}>{h.order_number}</strong>}
                            <span style={{ color: '#0f766e', fontWeight: 700 }}>{h.branch_name}</span>
                            <span style={{ color: '#334155' }}>الكمية: <strong>{h.quantity}</strong></span>
                          </div>
                          {(showStageTimelines || h.procurement_replied_by) && (
                            <div style={{ fontSize: '11px', color: '#64748b', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                              {showStageTimelines && <span>📤 {formatDt(h.sent_to_procurement_at || h.order_created_at)}</span>}
                              {showStageTimelines && h.in_preparation_at && <span>🚚 {formatDt(h.in_preparation_at)}</span>}
                              {showStageTimelines && h.final_decision_at && <span>⚖️ {formatDt(h.final_decision_at)}</span>}
                              {h.procurement_replied_by && <span>👤 {h.procurement_replied_by}</span>}
                            </div>
                          )}
                        </div>
                        <span style={{ background: sm.bg, color: sm.color, padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                          {sm.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="outstock-modal-footer">
          <button type="button" className="outstock-btn outstock-btn-secondary" onClick={onClose}>
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}
