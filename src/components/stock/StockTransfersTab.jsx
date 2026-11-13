import React, { useState, useMemo } from 'react';
import {
  Truck,
  ArrowRightLeft,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Plus,
  Search,
  Eye,
  Send,
  Printer,
  FileCheck,
  Tag,
  KeyRound,
  FileText,
  Warehouse,
  Building2,
  Package,
  Calendar,
  X
} from 'lucide-react';
import { printTransferInvoicePdf } from '../../utils/transferInvoicePdfGenerator';
import { printThermalLabels } from '../../utils/labelPrintService';

export default function StockTransfersTab({
  transfers = [],
  locations = [],
  isLoading = false,
  onNewTransfer,
  onViewDetails,
  onDispatch,
  onOpenReceive,
  showToast = () => { }
}) {
  const [search, setSearch] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [selectedLocation, setSelectedLocation] = useState('');

  // إحصائيات سريعة للتحويلات
  const stats = useMemo(() => {
    let inTransit = 0;
    let pending = 0;
    let received = 0;
    transfers.forEach(tr => {
      if (tr.status === 'in_transit') inTransit++;
      else if (tr.status === 'pending_approval' || tr.status === 'draft') pending++;
      else if (tr.status === 'received_fully' || tr.status === 'received') received++;
    });
    return {
      total: transfers.length,
      inTransit,
      pending,
      received
    };
  }, [transfers]);

  const filteredTransfers = useMemo(() => {
    return transfers.filter((tr) => {
      if (selectedStatus && tr.status !== selectedStatus) return false;
      if (selectedLocation && tr.source_location_id !== selectedLocation && tr.destination_location_id !== selectedLocation) {
        return false;
      }
      if (!search.trim()) return true;
      const q = search.trim().toLowerCase();
      const num = String(tr.transfer_number || '').toLowerCase();
      const vCode = String(tr.verification_code || '').toLowerCase();
      const fromName = String(tr.source_name || tr.from_name || '').toLowerCase();
      const toName = String(tr.destination_name || tr.to_name || '').toLowerCase();

      return num.includes(q) || vCode.includes(q) || fromName.includes(q) || toName.includes(q);
    });
  }, [transfers, search, selectedStatus, selectedLocation]);

  const handlePrintPdf = (tr) => {
    printTransferInvoicePdf(tr, tr.items || []);
  };

  const handlePrintLabels = (tr) => {
    const items = tr.items || [];
    if (items.length === 0) {
      showToast('يرجى فتح تفاصيل التحويل أولاً لتحميل قائمة البنود والتشغيلات', 'warning');
      onViewDetails?.(tr);
      return;
    }
    const labels = items.map(it => ({
      medication_id: it.medication_id,
      trade_name_ar: it.trade_name_ar || it.medication_name,
      trade_name_en: it.trade_name_en,
      public_price: it.public_price,
      batch_number: it.batch_number || 'B-STOCK',
      expiry_date: it.expiry_date,
      supplier_code: it.supplier_code_snapshot || 'MAIN',
      label_barcode: it.label_barcode || `P${it.medication_id}-${it.batch_number || 'B1'}`,
      quantity: Math.round(parseFloat(it.quantity_dispatched || it.quantity_requested || 1))
    }));
    printThermalLabels(labels);
    showToast(`جاري طباعة ملصقات الباركود لـ ${labels.length} صنف... 🏷️`, 'success');
  };

  const renderStatusBadge = (status) => {
    switch (status) {
      case 'in_transit':
        return (
          <span className="stock-badge info" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Truck size={12} />
            <span>قيد النقل بالطريق</span>
          </span>
        );
      case 'received_fully':
      case 'received':
        return (
          <span className="stock-badge success" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <CheckCircle2 size={12} />
            <span>تم الاستلام بنجاح</span>
          </span>
        );
      case 'pending_approval':
      case 'draft':
        return (
          <span className="stock-badge warning" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Clock size={12} />
            <span>مسودة قيد التجهيز</span>
          </span>
        );
      default:
        return (
          <span className="stock-badge danger" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <AlertTriangle size={12} />
            <span>ملغي</span>
          </span>
        );
    }
  };

  return (
    <div className="stock-grid-wrapper">
      {/* ── شريط الإحصائيات السريعة لحركة النقل ── */}
      <div className="stock-transfer-kpi-row">
        <div className="stock-transfer-kpi-chip" onClick={() => setSelectedStatus('')} style={{ cursor: 'pointer' }}>
          <span className="stock-transfer-kpi-label">إجمالي الأوامر:</span>
          <span className="stock-transfer-kpi-val">{stats.total}</span>
        </div>
        <div className="stock-transfer-kpi-chip info" onClick={() => setSelectedStatus('in_transit')} style={{ cursor: 'pointer' }}>
          <Truck size={14} color="#0284c7" />
          <span className="stock-transfer-kpi-label">بضاعة الطريق:</span>
          <span className="stock-transfer-kpi-val" style={{ color: '#0284c7' }}>{stats.inTransit}</span>
        </div>
        <div className="stock-transfer-kpi-chip warning" onClick={() => setSelectedStatus('pending_approval')} style={{ cursor: 'pointer' }}>
          <Clock size={14} color="#d97706" />
          <span className="stock-transfer-kpi-label">مسودات تجهيز:</span>
          <span className="stock-transfer-kpi-val" style={{ color: '#d97706' }}>{stats.pending}</span>
        </div>
        <div className="stock-transfer-kpi-chip success" onClick={() => setSelectedStatus('received_fully')} style={{ cursor: 'pointer' }}>
          <CheckCircle2 size={14} color="#059669" />
          <span className="stock-transfer-kpi-label">مستلمة بنجاح:</span>
          <span className="stock-transfer-kpi-val" style={{ color: '#059669' }}>{stats.received}</span>
        </div>
      </div>

      {/* ── شريط أدوات التحويلات الذكي ── */}
      <div className="stock-grid-toolbar stock-transfers-toolbar">
        <div className="stock-transfers-filter-group">
          <div className="stock-search-input-box" style={{ minWidth: '220px', flex: 1 }}>
            <Search size={16} color="#94a3b8" />
            <input
              type="text"
              placeholder="ابحث برقم الإذن، كود PIN، أو اسم الفرع..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {Boolean(search) && (
              <button
                type="button"
                onClick={() => setSearch('')}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#94a3b8' }}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <select
            className="stock-select-filter"
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
          >
            <option value="">🚚 كافة حالات التحويل</option>
            <option value="in_transit">🚚 قيد النقل (In-Transit)</option>
            <option value="pending_approval">📝 مسودة قيد التجهيز</option>
            <option value="received_fully">✅ تم الاستلام بنجاح</option>
            <option value="cancelled">❌ ملغي</option>
          </select>

          <select
            className="stock-select-filter"
            value={selectedLocation}
            onChange={(e) => setSelectedLocation(e.target.value)}
          >
            <option value="">🏢 طرف التحويل (أي فرع أو مستودع)</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.is_sub_warehouse ? `↳ ${loc.name_ar || loc.name} (فرعي)` : (loc.name_ar || loc.name)} {loc.is_central ? '⭐ (مركزي)' : ''}
              </option>
            ))}
          </select>
        </div>

        {onNewTransfer && (
          <button
            type="button"
            className="stock-quick-action-btn primary stock-transfers-new-btn"
            onClick={onNewTransfer}
          >
            <Plus size={15} />
            <span>إنشاء أمر تحويل جديد</span>
          </button>
        )}
      </div>

      {/* ── حالة التحميل ── */}
      {isLoading && (
        <div className="stock-empty-card" style={{ padding: '40px', textAlign: 'center' }}>
          <div style={{ animation: 'spin 1.5s linear infinite', display: 'inline-block', marginBottom: '12px' }}>
            <Truck size={32} color="#0284c7" />
          </div>
          <div style={{ fontWeight: 700, color: '#0f172a' }}>جاري تحميل أوامر وحركات التحويل...</div>
        </div>
      )}

      {/* ── حالة القائمة الفارغة الاحترافية ── */}
      {!isLoading && filteredTransfers.length === 0 && (
        <div className="stock-empty-card">
          <div className="stock-empty-icon-wrap" style={{ background: 'rgba(2, 132, 199, 0.08)', color: '#0284c7' }}>
            <Truck size={36} />
          </div>
          <h3 className="stock-empty-title">لا توجد أوامر تحويل مطابقة</h3>
          <p className="stock-empty-desc">
            {search || selectedStatus || selectedLocation
              ? 'لم يتم العثور على أذون نقل تطابق معايير الفلترة المحددة. جرب إزالة الفلاتر للبحث الشامل.'
              : 'يمكنك إنشاء أمر نقل وصرف بضاعة جديد بين المستودع الرئيسي وفروع الصيدلية، مع كود تأكيد استلام مشفر (PIN) وتتبع بضاعة الطريق لحظياً.'}
          </p>
          {onNewTransfer && (
            <button
              type="button"
              className="stock-quick-action-btn primary"
              onClick={onNewTransfer}
              style={{ marginTop: '12px' }}
            >
              <Plus size={16} />
              <span>إنشاء أمر تحويل جديد الآن</span>
            </button>
          )}
        </div>
      )}

      {/* ── 1. بطاقات الجوال للشاشات الصغيرة (< 768px) ── */}
      {!isLoading && filteredTransfers.length > 0 && (
        <div className="stock-transfers-mobile-cards">
          {filteredTransfers.map((tr) => (
            <div key={tr.id} className="stock-transfer-card">
              {/* ترويسة البطاقة */}
              <div className="stock-transfer-card-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className="stock-transfer-card-num">{tr.transfer_number}</span>
                  <div className="stock-transfer-pin-badge">
                    <KeyRound size={11} />
                    <span>{tr.verification_code || tr.transfer_number?.slice(-8) || 'PIN'}</span>
                  </div>
                </div>
                <div>{renderStatusBadge(tr.status)}</div>
              </div>

              {/* مسار النقل (من ➔ إلى) */}
              <div className="stock-transfer-card-route">
                <div className="stock-route-point">
                  <Warehouse size={14} color="#64748b" />
                  <span className="stock-route-name">{tr.source_name || tr.from_name || tr.source_location_id}</span>
                </div>
                <div className="stock-route-arrow">
                  <ArrowRightLeft size={13} color="#0284c7" />
                </div>
                <div className="stock-route-point destination">
                  <Building2 size={14} color="#0284c7" />
                  <span className="stock-route-name">{tr.destination_name || tr.to_name || tr.destination_location_id}</span>
                </div>
              </div>

              {/* معلومات تفصيلية: البنود، التاريخ، السائق */}
              <div className="stock-transfer-card-meta">
                <div className="stock-card-meta-item">
                  <Package size={13} color="#64748b" />
                  <span>عدد البنود: <strong>{tr.total_requested_items || tr.total_items_count || '—'}</strong></span>
                </div>
                <div className="stock-card-meta-item">
                  <Calendar size={13} color="#64748b" />
                  <span>{tr.dispatched_at ? new Date(tr.dispatched_at).toLocaleDateString('ar-EG') : new Date(tr.created_at).toLocaleDateString('ar-EG')}</span>
                </div>
                {Boolean(tr.notes || tr.driver_name) && (
                  <div className="stock-card-meta-item" style={{ gridColumn: 'span 2', color: '#64748b' }}>
                    <span>سائق / ملاحظات: {tr.driver_name ? `${tr.driver_name} • ` : ''}{tr.notes || ''}</span>
                  </div>
                )}
              </div>

              {/* أزرار الإجراءات */}
              <div className="stock-transfer-card-actions">
                <button
                  type="button"
                  className="stock-card-action-btn"
                  onClick={() => onViewDetails?.(tr)}
                >
                  <Eye size={13} />
                  <span>تفاصيل</span>
                </button>

                <button
                  type="button"
                  className="stock-card-action-btn"
                  onClick={() => handlePrintPdf(tr)}
                >
                  <Printer size={13} />
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  className="stock-card-action-btn"
                  onClick={() => handlePrintLabels(tr)}
                >
                  <Tag size={13} />
                  <span>باركود</span>
                </button>

                {(tr.status === 'draft' || tr.status === 'pending_approval') && onDispatch && (
                  <button
                    type="button"
                    className="stock-card-action-btn primary"
                    onClick={() => onDispatch?.(tr)}
                  >
                    <Send size={13} />
                    <span>صرف</span>
                  </button>
                )}

                {tr.status === 'in_transit' && onOpenReceive && (
                  <button
                    type="button"
                    className="stock-card-action-btn warning"
                    onClick={() => onOpenReceive?.(tr)}
                  >
                    <FileCheck size={13} />
                    <span>استلام</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── 2. جدول الشاشات الكبيرة (Desktop Table) ── */}
      {!isLoading && filteredTransfers.length > 0 && (
        <div className="stock-table-container stock-transfers-desktop-table">
          <table className="stock-data-table">
            <thead>
              <tr>
                <th>رقم الأمر</th>
                <th>كود الاستلام (PIN)</th>
                <th>المستودع المصدر (من)</th>
                <th>المستودع الوجهة (إلى)</th>
                <th style={{ textAlign: 'center' }}>عدد البنود</th>
                <th>تاريخ الصرف</th>
                <th>الحالة</th>
                <th>ملاحظات</th>
                <th>إجراءات وطباعة</th>
              </tr>
            </thead>
            <tbody>
              {filteredTransfers.map((tr) => (
                <tr key={tr.id}>
                  <td style={{ fontWeight: 800, color: '#0284c7', fontFamily: 'monospace', fontSize: '12.5px' }}>
                    {tr.transfer_number}
                  </td>
                  <td>
                    <div className="stock-transfer-pin-badge">
                      <KeyRound size={11} />
                      <span>{tr.verification_code || tr.transfer_number?.slice(-8) || 'PIN'}</span>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <Warehouse size={14} color="#64748b" />
                      <span>{tr.source_name || tr.from_name || tr.source_location_id}</span>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 700, color: '#0284c7', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <Building2 size={14} color="#0284c7" />
                      <span>{tr.destination_name || tr.to_name || tr.destination_location_id}</span>
                    </div>
                  </td>
                  <td style={{ textAlign: 'center', fontWeight: 800 }}>
                    {tr.total_requested_items || tr.total_items_count || '—'}
                  </td>
                  <td>{tr.dispatched_at ? new Date(tr.dispatched_at).toLocaleDateString('ar-EG') : new Date(tr.created_at).toLocaleDateString('ar-EG')}</td>
                  <td>{renderStatusBadge(tr.status)}</td>
                  <td style={{ fontSize: '11px', color: '#94a3b8', maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {tr.notes || tr.driver_name ? `${tr.driver_name ? `سائق: ${tr.driver_name} • ` : ''}${tr.notes || ''}` : '—'}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="stock-menu-trigger-btn"
                        style={{ padding: '4px 7px', fontSize: '11px' }}
                        title="معاينة تفاصيل الأصناف"
                        onClick={() => onViewDetails?.(tr)}
                      >
                        <Eye size={12} />
                        <span>تفاصيل</span>
                      </button>

                      <button
                        type="button"
                        className="stock-menu-trigger-btn"
                        style={{ padding: '4px 7px', fontSize: '11px', color: '#0284c7' }}
                        title="طباعة إذن التحويل PDF"
                        onClick={() => handlePrintPdf(tr)}
                      >
                        <Printer size={12} />
                        <span>PDF</span>
                      </button>

                      <button
                        type="button"
                        className="stock-menu-trigger-btn"
                        style={{ padding: '4px 7px', fontSize: '11px', color: '#d97706' }}
                        title="طباعة ملصقات الباركود للشحنة"
                        onClick={() => handlePrintLabels(tr)}
                      >
                        <Tag size={12} />
                        <span>ملصقات</span>
                      </button>

                      {(tr.status === 'draft' || tr.status === 'pending_approval') && onDispatch && (
                        <button
                          type="button"
                          className="stock-quick-action-btn primary"
                          style={{ padding: '4px 8px', fontSize: '11px' }}
                          title="شحن البضاعة ونقلها لحالة In-Transit"
                          onClick={() => onDispatch?.(tr)}
                        >
                          <Send size={12} />
                          <span>صرف</span>
                        </button>
                      )}

                      {tr.status === 'in_transit' && onOpenReceive && (
                        <button
                          type="button"
                          className="stock-quick-action-btn warning"
                          style={{ padding: '4px 8px', fontSize: '11px' }}
                          title="فحص واستلام البضاعة بالفرع بالكود"
                          onClick={() => onOpenReceive?.(tr)}
                        >
                          <FileCheck size={12} />
                          <span>استلام</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
