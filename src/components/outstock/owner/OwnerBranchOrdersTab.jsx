import React, { useState, useEffect, useMemo } from 'react';
import { Building2, Package, CheckCircle, Clock, DollarSign, RefreshCw, Eye, Search, FileText, User, X, Calendar, ChevronRight, ChevronLeft } from 'lucide-react';
import {
  outstockGetOwnerOverview,
  outstockGetBranchStock,
  outstockGetBranchStockItemOrders,
  outstockGetRebalanceSuggestions
} from '../../../utils/outstockApiClient';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  formatYearMonthAr,
  buildRecentMonthsList
} from '../../../utils/outstockDateUtils';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import {
  getOutstockOrderTypeMeta,
  ORDER_TYPE_FILTER_PILLS,
  STOCK_ORDER_TYPE_FILTER_PILLS
} from '../../../utils/outstockOrderTypeHelper';

const BRANCH_STOCK_ITEM_TYPES = [
  { id: 'all', label: '📦 الكل' },
  { id: 'non_cosmetics', label: '💊 بدون تجميل' },
  { id: 'medication', label: '💊 أدوية' },
  { id: 'cosmetics', label: '💄 تجميل' },
  { id: 'medical_supplies', label: '🩺 مستلزمات' },
  { id: 'paperwork', label: '📄 ورقيات' }
];

/**
 * OwnerBranchOrdersTab.jsx
 * شاشة طلبات الفروع والأرصدة للمالك والمشرف العام
 * - متابعة طلبات كل فرع ونسب التسليم وتوصيات إعادة توزيع المخزون
 * - متابعة رصيد أصناف النواقص المحتجزة داخل كل فرع
 */
export default function OwnerBranchOrdersTab({ showToast }) {
  const currentCairoMonth = useMemo(() => getCairoCurrentMonthStr(), []);
  const monthOptions = useMemo(() => buildRecentMonthsList(15, currentCairoMonth), [currentCairoMonth]);

  const [selectedMonth, setSelectedMonth] = useState('all'); // 'all' | 'YYYY-MM'
  const [orderTypeFilter, setOrderTypeFilter] = useState('all'); // 'all' | 'customer' | 'branch'
  const [overview, setOverview] = useState(null);
  const [rebalanceSuggestions, setRebalanceSuggestions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedBranchStock, setSelectedBranchStock] = useState(null);
  const [branchStockList, setBranchStockList] = useState([]);
  const [isLoadingStock, setIsLoadingStock] = useState(false);
  const [stockSearchQuery, setStockSearchQuery] = useState('');
  const [stockStatusFilter, setStockStatusFilter] = useState('all'); // 'all' | 'available' | 'delivered'
  const [stockOrderTypeFilter, setStockOrderTypeFilter] = useState('all'); // 'all' | 'customer' | 'branch' | 'mixed'
  const [stockItemTypeFilter, setStockItemTypeFilter] = useState('all'); // 'all' | 'non_cosmetics' | 'medication' | 'cosmetics' | 'medical_supplies' | 'paperwork'

  // نافذة تفاصيل الصنف وطلباته داخل الفرع
  const [selectedStockItem, setSelectedStockItem] = useState(null);
  const [stockItemOrders, setStockItemOrders] = useState([]);
  const [stockItemOrderTypeFilter, setStockItemOrderTypeFilter] = useState('all');
  const [isLoadingItemOrders, setIsLoadingItemOrders] = useState(false);
  const [expandedOrderKey, setExpandedOrderKey] = useState(null);

  const fetchOverview = async (forceRefresh = false, monthOverride = selectedMonth, orderTypeOverride = orderTypeFilter) => {
    setIsLoading(true);
    try {
      const [res, rebRes] = await Promise.all([
        outstockGetOwnerOverview(monthOverride, forceRefresh, orderTypeOverride),
        outstockGetRebalanceSuggestions(forceRefresh).catch(() => null)
      ]);
      if (res?.success) {
        setOverview(res);
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر جلب ملخص الفروع'}`);
      }
      if (rebRes?.success && Array.isArray(rebRes.suggestions)) {
        setRebalanceSuggestions(rebRes.suggestions);
      }
    } catch (e) {
      console.warn('Fetch owner overview error:', e);
      showToast?.(`❌ خطأ في تحميل بيانات الفروع: ${e.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview(false, selectedMonth, orderTypeFilter);
  }, [selectedMonth, orderTypeFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedBranchStock && !selectedStockItem) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (selectedStockItem) setSelectedStockItem(null);
        else if (selectedBranchStock) setSelectedBranchStock(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBranchStock, selectedStockItem]);

  const handleViewBranchStock = async (branch) => {
    setSelectedBranchStock(branch);
    setStockSearchQuery('');
    setStockStatusFilter('all');
    setStockOrderTypeFilter(orderTypeFilter === 'customer' || orderTypeFilter === 'branch' ? orderTypeFilter : 'all');
    setStockItemTypeFilter('all');
    setIsLoadingStock(true);
    try {
      const res = selectedMonth === 'all'
        ? await outstockGetBranchStock(branch.id, true, true)
        : await outstockGetBranchStock(branch.id, true, true, selectedMonth);
      if (res?.success && Array.isArray(res.stock)) {
        setBranchStockList(res.stock);
      } else {
        setBranchStockList([]);
      }
    } catch {
      setBranchStockList([]);
    } finally {
      setIsLoadingStock(false);
    }
  };

  const handleInspectStockItem = async (stk) => {
    if (!selectedBranchStock || !stk) return;
    setSelectedStockItem(stk);
    setStockItemOrders([]);
    setStockItemOrderTypeFilter('all');
    setExpandedOrderKey(null);
    setIsLoadingItemOrders(true);
    try {
      const res = await outstockGetBranchStockItemOrders({
        branchId: selectedBranchStock.id,
        medicationName: stk.medication_name,
        unitType: stk.unit_type,
        month: selectedMonth
      }, true);
      if (res?.success && Array.isArray(res.orders)) {
        setStockItemOrders(res.orders);
        if (res.orders.length > 0) {
          setExpandedOrderKey(res.orders[0].item_id || res.orders[0].order_id);
        }
      }
    } catch {
      setStockItemOrders([]);
    } finally {
      setIsLoadingItemOrders(false);
    }
  };

  const filteredBranchStock = useMemo(() => {
    const q = stockSearchQuery.trim().toLowerCase();
    return branchStockList.filter((stk) => {
      const avail = parseInt(stk.available_quantity || 0, 10);
      const deliv = parseInt(stk.delivered_quantity || 0, 10);
      if (stockStatusFilter === 'available' && avail <= 0) return false;
      if (stockStatusFilter === 'delivered' && deliv <= 0) return false;

      if (stockOrderTypeFilter !== 'all') {
        const custCnt = Number(stk.customer_orders_count || 0);
        const brCnt = Number(stk.branch_orders_count || 0);
        if (stockOrderTypeFilter === 'customer' && custCnt <= 0) return false;
        if (stockOrderTypeFilter === 'branch' && brCnt <= 0) return false;
        if (stockOrderTypeFilter === 'mixed' && !(custCnt > 0 && brCnt > 0)) return false;
      }

      if (stockItemTypeFilter !== 'all') {
        const itType = getOutstockItemTypeMeta(stk.item_type || 'medication').type;
        if (stockItemTypeFilter === 'non_cosmetics') {
          if (itType === 'cosmetics') return false;
        } else if (itType !== stockItemTypeFilter) {
          return false;
        }
      }

      if (q) {
        return String(stk.medication_name || '').toLowerCase().includes(q);
      }
      return true;
    });
  }, [branchStockList, stockSearchQuery, stockStatusFilter, stockOrderTypeFilter, stockItemTypeFilter]);

  const branchStockTotals = useMemo(() => {
    return filteredBranchStock.reduce((acc, s) => {
      acc.requested += parseInt(s.requested_quantity || 0, 10);
      acc.delivered += parseInt(s.delivered_quantity || 0, 10);
      acc.available += parseInt(s.available_quantity || 0, 10);
      if (Number(s.customer_orders_count || 0) > 0) acc.customerItems += 1;
      if (Number(s.branch_orders_count || 0) > 0) acc.branchItems += 1;
      return acc;
    }, { requested: 0, delivered: 0, available: 0, customerItems: 0, branchItems: 0 });
  }, [filteredBranchStock]);

  const filteredStockItemOrders = useMemo(() => {
    if (stockItemOrderTypeFilter === 'all') return stockItemOrders;
    return stockItemOrders.filter((ord) => (ord.order_type || 'customer') === stockItemOrderTypeFilter);
  }, [stockItemOrders, stockItemOrderTypeFilter]);

  const summary = overview?.summary || {};
  const splitSummary = overview?.splitSummary || {
    customer: { orders: 0, deliveredOrders: 0, openOrders: 0, items: 0, uniqueItems: 0, deliveredItems: 0 },
    branch: { orders: 0, deliveredOrders: 0, openOrders: 0, items: 0, uniqueItems: 0, deliveredItems: 0 }
  };
  const branches = overview?.branches || [];

  const activePeriodLabel = selectedMonth === 'all' ? 'كل الشهور (التراكمي الكامل)' : formatYearMonthAr(selectedMonth);

  return (
    <div>
      {/* ── شريط فلترة الشهر والفترة الزمنية ── */}
      <div
        className="outstock-card"
        style={{
          padding: '12px 16px',
          marginBottom: '16px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          background: 'linear-gradient(135deg, #f8fafc 0%, #f0fdfa 100%)',
          border: '1px solid #cbd5e1',
          borderRight: '4px solid #0f766e',
          borderRadius: '14px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{
            width: '36px',
            height: '36px',
            borderRadius: '10px',
            background: '#ccfbf1',
            color: '#0f766e',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}>
            <Calendar size={18} />
          </span>
          <div>
            <div style={{ fontSize: '14px', fontWeight: 900, color: '#0f172a' }}>طلبات الفروع وأرصدتها حسب الشهر</div>
            <div style={{ fontSize: '12px', color: '#475569', fontWeight: 600 }}>
              الفترة المعروضة: <strong style={{ color: '#0f766e' }}>{activePeriodLabel}</strong>
              {selectedMonth !== 'all' && ' • الرصيد المتاح بالمخزن يعكس المخزون الحي الحالي'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div style={{
            display: 'inline-flex',
            alignItems: 'center',
            background: '#ffffff',
            border: '1.5px solid #cbd5e1',
            borderRadius: '10px',
            overflow: 'hidden',
            height: '38px'
          }}>
            {selectedMonth !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedMonth(shiftYearMonth(selectedMonth, -1))}
                title="الشهر السابق"
                style={{ height: '100%', padding: '0 9px', border: 'none', borderLeft: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', color: '#334155' }}
              >
                <ChevronRight size={15} />
              </button>
            )}
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              style={{
                height: '100%',
                border: 'none',
                outline: 'none',
                padding: '0 10px',
                fontSize: '12.5px',
                fontWeight: 800,
                background: 'transparent',
                color: '#0f172a',
                cursor: 'pointer'
              }}
            >
              <option value="all">كل الشهور (التراكمي الكامل)</option>
              {monthOptions.map((m) => (
                <option key={m.value} value={m.value}>{m.label} ({m.value})</option>
              ))}
            </select>
            {selectedMonth !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedMonth(shiftYearMonth(selectedMonth, 1))}
                disabled={selectedMonth >= currentCairoMonth}
                title="الشهر التالي"
                style={{
                  height: '100%',
                  padding: '0 9px',
                  border: 'none',
                  borderRight: '1px solid #e2e8f0',
                  background: '#f8fafc',
                  cursor: selectedMonth >= currentCairoMonth ? 'not-allowed' : 'pointer',
                  opacity: selectedMonth >= currentCairoMonth ? 0.45 : 1,
                  color: '#334155'
                }}
              >
                <ChevronLeft size={15} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`outstock-btn outstock-btn-sm ${selectedMonth === currentCairoMonth ? 'outstock-btn-primary' : 'outstock-btn-secondary'}`}
            onClick={() => setSelectedMonth(selectedMonth === currentCairoMonth ? 'all' : currentCairoMonth)}
            style={{ borderRadius: '10px', fontWeight: 800 }}
          >
            {selectedMonth === currentCairoMonth ? 'عرض كل الشهور' : `هذا الشهر (${formatYearMonthAr(currentCairoMonth)})`}
          </button>
        </div>

        {/* شريط فلترة نوع الطلب: طلبات العملاء مقابل عجز الفروع */}
        <div style={{ width: '100%', paddingTop: '10px', borderTop: '1px dashed #cbd5e1', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '12px', fontWeight: 800, color: '#0f172a' }}>🎯 نوع الطلب:</span>
          {ORDER_TYPE_FILTER_PILLS.map((pill) => {
            const active = orderTypeFilter === pill.id;
            const countTxt = pill.id === 'customer'
              ? `${splitSummary.customer.orders} طلب • ${splitSummary.customer.items} صنف`
              : pill.id === 'branch'
                ? `${splitSummary.branch.orders} طلب • ${splitSummary.branch.items} صنف`
                : `${splitSummary.customer.orders + splitSummary.branch.orders} طلب`;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setOrderTypeFilter(pill.id)}
                style={{
                  padding: '5px 12px',
                  borderRadius: '99px',
                  border: active ? '1.5px solid #0f766e' : '1px solid #cbd5e1',
                  background: active ? '#ccfbf1' : '#ffffff',
                  color: active ? '#0f766e' : '#475569',
                  fontSize: '12px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>{pill.label}</span>
                <span style={{ fontSize: '11px', opacity: 0.85 }}>({countTxt})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── بطاقات الفصل التفصيلية: طلبات وأصناف العملاء مقابل طلبات وأصناف عجز الفرع ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', marginBottom: '14px' }}>
        <div
          onClick={() => setOrderTypeFilter(orderTypeFilter === 'customer' ? 'all' : 'customer')}
          style={{
            cursor: 'pointer',
            background: orderTypeFilter === 'customer' ? 'linear-gradient(135deg, #e0f2fe 0%, #f0f9ff 100%)' : '#ffffff',
            border: orderTypeFilter === 'customer' ? '2px solid #0284c7' : '1px solid #bae6fd',
            borderRight: '4px solid #0284c7',
            borderRadius: '14px',
            padding: '13px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#0369a1' }}>👤 طلبات وأصناف العملاء</div>
            <div style={{ fontSize: '20px', fontWeight: 900, color: '#0c4a6e', marginTop: '3px' }}>
              {splitSummary.customer.orders} طلب <span style={{ fontSize: '13px', fontWeight: 700, color: '#0369a1' }}>• {splitSummary.customer.items} صنف</span>
            </div>
            <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px', fontWeight: 700 }}>
              مكتمل: {splitSummary.customer.deliveredOrders} طلب ({splitSummary.customer.deliveredItems} صنف) • مفتوح: {splitSummary.customer.openOrders}
            </div>
          </div>
          <span style={{ fontSize: '22px' }}>👤</span>
        </div>

        <div
          onClick={() => setOrderTypeFilter(orderTypeFilter === 'branch' ? 'all' : 'branch')}
          style={{
            cursor: 'pointer',
            background: orderTypeFilter === 'branch' ? 'linear-gradient(135deg, #fef3c7 0%, #fffbeb 100%)' : '#ffffff',
            border: orderTypeFilter === 'branch' ? '2px solid #d97706' : '1px solid #fde68a',
            borderRight: '4px solid #d97706',
            borderRadius: '14px',
            padding: '13px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px'
          }}
        >
          <div>
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#92400e' }}>📦 طلبات وأصناف عجز الفرع (عجز رف)</div>
            <div style={{ fontSize: '20px', fontWeight: 900, color: '#78350f', marginTop: '3px' }}>
              {splitSummary.branch.orders} طلب <span style={{ fontSize: '13px', fontWeight: 700, color: '#b45309' }}>• {splitSummary.branch.items} صنف</span>
            </div>
            <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px', fontWeight: 700 }}>
              مستلم بالفرع: {splitSummary.branch.deliveredOrders} طلب ({splitSummary.branch.deliveredItems} صنف) • مفتوح: {splitSummary.branch.openOrders}
            </div>
          </div>
          <span style={{ fontSize: '22px' }}>📦</span>
        </div>
      </div>

      {/* ── ملخص أداء الفروع ── */}
      <div className="outstock-stats-grid">
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>إجمالي طلبات الفروع المسجلة</p>
            <h3 style={{ color: '#0f766e' }}>{summary.total_orders || 0} طلب</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#ccfbf1', color: '#0f766e' }}>
            <Building2 size={24} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>الطلبات المسلمة للعملاء</p>
            <h3 style={{ color: '#16a34a' }}>{summary.delivered_orders || 0} مكتمل</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#dcfce7', color: '#16a34a' }}>
            <CheckCircle size={24} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>الطلبات قيد المتابعة والتجهيز</p>
            <h3 style={{ color: '#d97706' }}>
              {(parseInt(summary.pending_procurement_orders || 0, 10) + parseInt(summary.ready_orders || 0, 10))} معلق
            </h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#fef3c7', color: '#d97706' }}>
            <Clock size={24} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>عربونات نقدية محصلة</p>
            <h3 style={{ color: '#0284c7' }}>
              {parseFloat(summary.total_deposits_collected || 0).toFixed(2)} ج.م
            </h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#e0f2fe', color: '#0284c7' }}>
            <DollarSign size={24} />
          </div>
        </div>
      </div>

      {/* ── بطاقات التنبيه التنفيذي وتوصيات إعادة توزيع المخزون ── */}
      {(Number(summary.pending_complaints_count || 0) > 0 || Number(summary.pending_returns_count || 0) > 0 || rebalanceSuggestions.length > 0) && (
        <div className="outstock-card" style={{ marginBottom: '16px', padding: '14px 18px', background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)', border: '1.5px solid #fcd34d' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'center' }}>
              <strong style={{ fontSize: '13.5px', color: '#92400e' }}>👑 رادار المالك التنفيذي:</strong>
              <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#991b1b' }}>
                🚨 شكاوى معلقة: {summary.pending_complaints_count || 0}
              </span>
              <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#0369a1' }}>
                ↩️ مرتجعات قيد المراجعة: {summary.pending_returns_count || 0}
              </span>
              <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#15803d' }}>
                📦 طلبات أرصدة فروع مفتوحة: {summary.open_branch_stock_orders || 0}
              </span>
            </div>
            {rebalanceSuggestions.length > 0 && (
              <span style={{ background: '#0f766e', color: '#fff', fontSize: '11.5px', fontWeight: 900, padding: '4px 10px', borderRadius: '99px' }}>
                💡 {rebalanceSuggestions.length} فرصة تحويل رصيد متاح بين الفروع بدلاً من الشراء الجديد
              </span>
            )}
          </div>
          {rebalanceSuggestions.length > 0 && (
            <div style={{ marginTop: '10px', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {rebalanceSuggestions.slice(0, 4).map((s, idx) => (
                <div key={idx} style={{ background: '#ffffff', border: '1px solid #fde68a', borderRadius: '8px', padding: '6px 10px', fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>
                  💊 <strong>{s.medication_name}</strong>: متاح ({s.surplus_qty}) في <strong style={{ color: '#0369a1' }}>{s.from_branch_name}</strong> ➔ مطلوب ({s.needed_qty}) في <strong style={{ color: '#b45309' }}>{s.to_branch_name}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── جدول أداء كل فرع ── */}
      <div className="outstock-card">
        <div className="outstock-card-header">
          <h3 className="outstock-card-title">
            <span>🏢 كشف طلبات وأرصدة الفروع والصيدليات</span>
            <span style={{ fontSize: '13px', color: '#0d9488', fontWeight: '800' }}>
              ({branches.length} فرع • {activePeriodLabel})
            </span>
          </h3>

          <button
            type="button"
            className="outstock-btn outstock-btn-secondary"
            onClick={() => fetchOverview(true, selectedMonth, orderTypeFilter)}
            title="تحديث البيانات"
          >
            <RefreshCw size={14} />
            <span>تحديث</span>
          </button>
        </div>

        {isLoading ? (
          <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
            جاري فحص مؤشرات الفروع...
          </div>
        ) : branches.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
            لا توجد فروع مسجلة بالنظام حتى الآن
          </div>
        ) : (
          <div className="outstock-table-wrap">
            <table className="outstock-table">
              <thead>
                <tr>
                  <th>اسم الفرع</th>
                  <th>الهاتف</th>
                  <th>طلبات عملاء (أصناف)</th>
                  <th>عجز فرع (أصناف)</th>
                  <th>الطلبات المسلمة</th>
                  <th>الطلبات المعلقة</th>
                  <th>نسبة الإنجاز</th>
                  <th>العربون المحصل</th>
                  <th>المتبقي للتحصيل</th>
                  <th>رصيد الأصناف بالفرع</th>
                </tr>
              </thead>
              <tbody>
                {branches.map(b => {
                  const total = parseInt(b.total_orders || 0, 10);
                  const delivered = parseInt(b.delivered_orders || 0, 10);
                  const rate = total > 0 ? Math.round((delivered / total) * 100) : 0;

                  return (
                    <tr key={b.id}>
                      <td>
                        <strong style={{ fontSize: '14px', color: '#0f172a' }}>{b.name}</strong>
                      </td>
                      <td>{b.phone || '—'}</td>
                      <td>
                        <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '8px', fontWeight: 800, fontSize: '12px', display: 'inline-block' }}>
                          👤 {b.customer_orders || 0} طلب ({b.customer_items || 0} صنف)
                        </span>
                      </td>
                      <td>
                        <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '8px', fontWeight: 800, fontSize: '12px', display: 'inline-block' }}>
                          📦 {b.branch_orders || 0} طلب ({b.branch_items || 0} صنف)
                        </span>
                      </td>
                      <td>
                        <span style={{ color: '#16a34a', fontWeight: 'bold' }}>{delivered} / {total}</span>
                      </td>
                      <td>
                        <span style={{ color: '#d97706', fontWeight: 'bold' }}>{b.active_orders || 0}</span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div style={{
                            flex: 1,
                            minWidth: '60px',
                            height: '6px',
                            background: '#e2e8f0',
                            borderRadius: '99px',
                            overflow: 'hidden'
                          }}>
                            <div style={{ width: `${rate}%`, height: '100%', background: rate >= 70 ? '#10b981' : '#f59e0b' }} />
                          </div>
                          <span style={{ fontSize: '12px', fontWeight: 'bold' }}>{rate}%</span>
                        </div>
                      </td>
                      <td>{parseFloat(b.paid_amount || 0).toFixed(2)} ج.م</td>
                      <td>
                        <strong style={{ color: '#dc2626' }}>{parseFloat(b.remaining_amount || 0).toFixed(2)} ج.م</strong>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="outstock-btn outstock-btn-secondary"
                          style={{ padding: '5px 12px', fontSize: '12px' }}
                          onClick={() => handleViewBranchStock(b)}
                        >
                          <Package size={13} />
                          <span>عرض الرصيد</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── نافذة استعراض رصيد أصناف الفرع ── */}
      {selectedBranchStock && (
        <div className="outstock-modal-backdrop" onClick={() => setSelectedBranchStock(null)}>
          <div className="outstock-modal-panel modal-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="outstock-modal-drag-handle" />
            <div className="outstock-modal-header">
              <h3>
                📦 رصيد أصناف النواقص في: <strong>{selectedBranchStock.name}</strong>
              </h3>
              <button className="outstock-modal-close" onClick={() => setSelectedBranchStock(null)}>
                ×
              </button>
            </div>

            <div className="outstock-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {!isLoadingStock && branchStockList.length > 0 && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '10px' }}>
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px 12px' }}>
                      <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>عدد الأصناف المعروضة</div>
                      <div style={{ fontSize: '17px', fontWeight: 900, color: '#0f172a' }}>{filteredBranchStock.length} صنف</div>
                      <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: 700, marginTop: '2px' }}>
                        👤 {branchStockTotals.customerItems} عميل • 📦 {branchStockTotals.branchItems} عجز فرع
                      </div>
                    </div>
                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '10px 12px' }}>
                      <div style={{ fontSize: '11px', color: '#1d4ed8', fontWeight: 700 }}>إجمالي المطلوب</div>
                      <div style={{ fontSize: '17px', fontWeight: 900, color: '#1e40af' }}>{branchStockTotals.requested}</div>
                    </div>
                    <div style={{ background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: '10px', padding: '10px 12px' }}>
                      <div style={{ fontSize: '11px', color: '#6d28d9', fontWeight: 700 }}>المسلم للعملاء (مخصوم)</div>
                      <div style={{ fontSize: '17px', fontWeight: 900, color: '#5b21b6' }}>{branchStockTotals.delivered}</div>
                    </div>
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '10px 12px' }}>
                      <div style={{ fontSize: '11px', color: '#15803d', fontWeight: 700 }}>المتاح حالياً بالفرع</div>
                      <div style={{ fontSize: '17px', fontWeight: 900, color: '#166534' }}>{branchStockTotals.available}</div>
                    </div>
                  </div>

                  {/* السطر الأول: فلتر الحالة + فلتر نوع الطلب + البحث */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {[
                        { id: 'all', label: `الكل (${branchStockList.length})` },
                        { id: 'available', label: `متاح حالياً (${branchStockList.filter(x => (x.available_quantity || 0) > 0).length})` },
                        { id: 'delivered', label: `به تسليمات (${branchStockList.filter(x => (x.delivered_quantity || 0) > 0).length})` }
                      ].map(tab => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setStockStatusFilter(tab.id)}
                          style={{
                            padding: '5px 11px',
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            border: stockStatusFilter === tab.id ? '1.5px solid #0f766e' : '1px solid #cbd5e1',
                            background: stockStatusFilter === tab.id ? '#f0fdfa' : '#ffffff',
                            color: stockStatusFilter === tab.id ? '#0f766e' : '#475569'
                          }}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div style={{ position: 'relative', minWidth: '210px', flex: '1 1 220px', maxWidth: '300px' }}>
                      <Search size={14} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                      <input
                        type="text"
                        placeholder="بحث باسم الصنف..."
                        value={stockSearchQuery}
                        onChange={(e) => setStockSearchQuery(e.target.value)}
                        className="outstock-form-input"
                        style={{ paddingRight: '30px', fontSize: '12px', height: '34px' }}
                      />
                    </div>
                  </div>

                  {/* السطر الثاني: فلاتر نوع الطلب (طلب عميل / عجز فرع / مشترك) + نوع الصنف (دوائي / تجميل / مستلزمات / ورقيات) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: '#f8fafc', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#334155', marginLeft: '4px' }}>🎯 نوع الطلب:</span>
                      {STOCK_ORDER_TYPE_FILTER_PILLS.map((pill) => {
                        const active = stockOrderTypeFilter === pill.id;
                        const cnt = pill.id === 'all'
                          ? branchStockList.length
                          : pill.id === 'customer'
                            ? branchStockList.filter(x => Number(x.customer_orders_count || 0) > 0).length
                            : pill.id === 'branch'
                              ? branchStockList.filter(x => Number(x.branch_orders_count || 0) > 0).length
                              : branchStockList.filter(x => Number(x.customer_orders_count || 0) > 0 && Number(x.branch_orders_count || 0) > 0).length;
                        return (
                          <button
                            key={pill.id}
                            type="button"
                            onClick={() => setStockOrderTypeFilter(pill.id)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: '99px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: active ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                              background: active ? '#e0f2fe' : '#ffffff',
                              color: active ? '#0369a1' : '#475569'
                            }}
                          >
                            {pill.label} ({cnt})
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#334155', marginLeft: '4px' }}>🏷️ نوع الصنف:</span>
                      {BRANCH_STOCK_ITEM_TYPES.map((tp) => {
                        const active = stockItemTypeFilter === tp.id;
                        return (
                          <button
                            key={tp.id}
                            type="button"
                            onClick={() => setStockItemTypeFilter(tp.id)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: '99px',
                              fontSize: '11.5px',
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: active ? '1.5px solid #059669' : '1px solid #cbd5e1',
                              background: active ? '#ecfdf5' : '#ffffff',
                              color: active ? '#047857' : '#475569'
                            }}
                          >
                            {tp.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {isLoadingStock ? (
                <div style={{ textAlign: 'center', padding: '30px', color: '#64748b' }}>
                  جاري جلب بيانات الرصيد...
                </div>
              ) : filteredBranchStock.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '30px', color: '#64748b' }}>
                  لا توجد أصناف مطابقة في هذا الفرع.
                </div>
              ) : (
                <div className="outstock-table-wrap">
                  <table className="outstock-table" style={{ minWidth: '100%' }}>
                    <thead>
                      <tr>
                        <th>صنف الدواء</th>
                        <th>الوحدة</th>
                        <th style={{ textAlign: 'center' }}>المطلوب</th>
                        <th style={{ textAlign: 'center' }}>المسلم</th>
                        <th style={{ textAlign: 'center' }}>المتاح حالياً</th>
                        <th style={{ textAlign: 'center' }}>الطلبات</th>
                        <th style={{ textAlign: 'center' }}>التفاصيل</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBranchStock.map((stk, idx) => {
                        const orderTypeMeta = getOutstockOrderTypeMeta(stk);
                        const itemTypeMeta = getOutstockItemTypeMeta(stk.item_type || 'medication');
                        const custOrdCnt = Number(stk.customer_orders_count || 0);
                        const brOrdCnt = Number(stk.branch_orders_count || 0);
                        return (
                        <tr key={stk.id || idx}>
                          <td style={{ maxWidth: '290px' }}>
                            <strong
                              style={{
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                                lineHeight: '1.45',
                                color: '#0f172a',
                                wordBreak: 'break-word'
                              }}
                              title={stk.medication_name}
                            >
                              {stk.medication_name}
                            </strong>
                            {/* شارات نوع الطلب (طلب عميل / عجز فرع) + شارة نوع الصنف */}
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px', marginTop: '4px' }}>
                              <span
                                style={{
                                  fontSize: '10.5px',
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: '6px',
                                  background: orderTypeMeta.bg,
                                  color: orderTypeMeta.color,
                                  border: `1px solid ${orderTypeMeta.border}`,
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {orderTypeMeta.type === 'mixed'
                                  ? `🔀 ${custOrdCnt} عميل + ${brOrdCnt} عجز فرع`
                                  : orderTypeMeta.itemBadgeLabel}
                              </span>
                              <span
                                style={{
                                  fontSize: '10.5px',
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: '6px',
                                  background: itemTypeMeta.bg,
                                  color: itemTypeMeta.darkText,
                                  border: `1px solid ${itemTypeMeta.border}`,
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {itemTypeMeta.badgeLabel}
                              </span>
                            </div>
                            {stk.last_procured_at && (
                              <span style={{ fontSize: '10.5px', color: '#64748b', display: 'block', marginTop: '2px' }}>
                                آخر توريد: {new Date(stk.last_procured_at).toLocaleDateString('ar-EG')}
                              </span>
                            )}
                          </td>
                          <td>{stk.unit_type === 'strip' ? 'شريط' : 'علبة'}</td>
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#1d4ed8' }}>
                            {stk.requested_quantity ?? (Number(stk.available_quantity || 0) + Number(stk.delivered_quantity || 0))}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '2px 8px',
                                borderRadius: '99px',
                                fontWeight: 800,
                                fontSize: '12px',
                                background: Number(stk.delivered_quantity || 0) > 0 ? '#ede9fe' : '#f1f5f9',
                                color: Number(stk.delivered_quantity || 0) > 0 ? '#6d28d9' : '#64748b'
                              }}
                            >
                              {stk.delivered_quantity || 0}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <strong style={{ color: Number(stk.available_quantity || 0) > 0 ? '#16a34a' : '#64748b', fontSize: '14px' }}>
                              {stk.available_quantity || 0}
                            </strong>
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#334155' }}>
                            {stk.orders_count || 0}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleInspectStockItem(stk)}
                              title="عرض تفاصيل الصنف والطلبات المرسلة له"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '32px',
                                height: '32px',
                                borderRadius: '8px',
                                background: '#eff6ff',
                                color: '#1d4ed8',
                                border: '1px solid #bfdbfe',
                                cursor: 'pointer'
                              }}
                            >
                              <Eye size={15} />
                            </button>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="outstock-modal-footer">
              <button type="button" className="outstock-btn outstock-btn-secondary" onClick={() => setSelectedBranchStock(null)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── نافذة تفاصيل الصنف والطلبات المرتبطة به في الفرع ── */}
      {selectedStockItem && (
        <div className="outstock-modal-backdrop" style={{ zIndex: 100020 }} onClick={() => setSelectedStockItem(null)}>
          <div className="outstock-modal-panel modal-xl" onClick={(e) => e.stopPropagation()}>
            <div className="outstock-modal-drag-handle" />
            <div className="outstock-modal-header">
              <h3>
                <FileText size={18} color="#0284c7" />
                <span>تفاصيل الصنف وطلباته: {selectedStockItem.medication_name}</span>
              </h3>
              <button className="outstock-modal-close" onClick={() => setSelectedStockItem(null)}>
                <X size={16} />
              </button>
            </div>

            <div className="outstock-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
                <div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>الفرع</div>
                  <strong style={{ fontSize: '13px', color: '#0f766e' }}>{selectedBranchStock?.name}</strong>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>الوحدة</div>
                  <strong style={{ fontSize: '13px' }}>{selectedStockItem.unit_type === 'strip' ? 'شريط' : 'علبة'}</strong>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>إجمالي المطلوب</div>
                  <strong style={{ fontSize: '13px', color: '#1d4ed8' }}>{selectedStockItem.requested_quantity || 0}</strong>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>المسلم للعملاء</div>
                  <strong style={{ fontSize: '13px', color: '#6d28d9' }}>{selectedStockItem.delivered_quantity || 0}</strong>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>المتاح حالياً</div>
                  <strong style={{ fontSize: '13px', color: '#16a34a' }}>{selectedStockItem.available_quantity || 0}</strong>
                </div>
              </div>

              {isLoadingItemOrders ? (
                <div style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                  جاري تحميل جميع الطلبات المرسلة لهذا الصنف...
                </div>
              ) : stockItemOrders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                  لا توجد طلبات مسجلة لهذا الصنف في هذا الفرع.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                    {[
                      { id: 'all', label: `الكل (${stockItemOrders.length})` },
                      { id: 'customer', label: `👤 طلبات عملاء (${stockItemOrders.filter(o => (o.order_type || 'customer') === 'customer').length})` },
                      { id: 'branch', label: `📦 عجز فرع (${stockItemOrders.filter(o => o.order_type === 'branch').length})` }
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setStockItemOrderTypeFilter(f.id)}
                        style={{
                          padding: '4px 11px',
                          borderRadius: '99px',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          border: stockItemOrderTypeFilter === f.id ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                          background: stockItemOrderTypeFilter === f.id ? '#e0f2fe' : '#ffffff',
                          color: stockItemOrderTypeFilter === f.id ? '#0369a1' : '#475569'
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  {filteredStockItemOrders.map((ord) => {
                    const rowKey = ord.item_id || ord.order_id;
                    const isExpanded = expandedOrderKey === rowKey;
                    const st = String(ord.item_status || ord.order_status || '').toLowerCase();
                    const statusLabel = st === 'delivered'
                      ? 'تم التسليم ✅'
                      : (st === 'available_by_procurement' || st === 'available')
                      ? 'تم التوفير بالفرع 📦'
                      : st === 'in_preparation'
                      ? 'قيد التجهيز 🚚'
                      : (st === 'unavailable' || st === 'unavailable_in_market')
                      ? 'غير متوفر ❌'
                      : st === 'returned'
                      ? 'مرتجع ↩️'
                      : st === 'cancelled_by_customer'
                      ? 'ملغي 🚫'
                      : 'قيد الانتظار ⏳';

                    return (
                      <div
                        key={rowKey}
                        style={{
                          border: '1px solid #cbd5e1',
                          borderRadius: '12px',
                          background: '#ffffff',
                          overflow: 'hidden'
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedOrderKey(isExpanded ? null : rowKey)}
                          style={{
                            width: '100%',
                            padding: '11px 14px',
                            background: isExpanded ? '#f0f9ff' : '#f8fafc',
                            border: 'none',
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
                            <strong style={{ color: '#0f172a', fontSize: '13px' }}>{ord.order_number}</strong>
                            <span style={{ fontSize: '11px', padding: '2px 7px', borderRadius: '6px', background: ord.order_type === 'branch' ? '#fef3c7' : '#e0f2fe', color: ord.order_type === 'branch' ? '#92400e' : '#0369a1', fontWeight: 800 }}>
                              {ord.order_type === 'branch' ? 'طلب رصيد فرع' : 'طلب عميل'}
                            </span>
                            <span style={{ fontSize: '12px', fontWeight: 700, color: '#334155' }}>
                              الكمية: {ord.quantity} {ord.unit_type === 'strip' ? 'شريط' : 'علبة'}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: st === 'delivered' ? '#6d28d9' : st.includes('available') ? '#15803d' : '#b45309' }}>
                              {statusLabel}
                            </span>
                            <span style={{ fontSize: '11px', color: '#64748b' }}>
                              {ord.order_created_at ? new Date(ord.order_created_at).toLocaleDateString('ar-EG') : ''}
                            </span>
                          </div>
                        </button>

                        {isExpanded && (
                          <div style={{ padding: '12px 14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12.5px' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
                              <div>
                                <span style={{ color: '#64748b' }}>العميل / السبب: </span>
                                <strong>{ord.order_type === 'branch' ? (ord.branch_request_reason || 'دعم رصيد الفرع') : (ord.customer_name || 'عميل نقدي')}</strong>
                                {ord.customer_phone && <span style={{ color: '#0284c7', marginRight: '6px', direction: 'ltr', unicodeBidi: 'isolate' }}>({ord.customer_phone})</span>}
                              </div>
                              <div>
                                <span style={{ color: '#64748b' }}>مسجل الطلب: </span>
                                <strong>{ord.order_receiver_name || ord.responsible_pharmacist || '—'}</strong>
                                {ord.order_receiver_code && <span style={{ color: '#64748b' }}> ({ord.order_receiver_code})</span>}
                              </div>
                              <div>
                                <span style={{ color: '#64748b' }}>السعر والإجمالي: </span>
                                <strong>{parseFloat(ord.unit_price || 0).toFixed(2)} × {ord.quantity} = {parseFloat(ord.total_price || 0).toFixed(2)} ج.م</strong>
                              </div>
                              <div>
                                <span style={{ color: '#64748b' }}>مسؤول المشتريات: </span>
                                <strong>{ord.final_decision_by || ord.procurement_replied_by || ord.in_preparation_by || '—'}</strong>
                              </div>
                            </div>

                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', background: '#f8fafc', padding: '8px 10px', borderRadius: '8px', fontSize: '11.5px' }}>
                              <span>📤 إرسال: <strong>{ord.sent_to_procurement_at ? new Date(ord.sent_to_procurement_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</strong></span>
                              <span>🚚 قيد التجهيز: <strong>{ord.in_preparation_at ? new Date(ord.in_preparation_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : (ord.final_decision_at ? 'حسم مباشر' : '—')}</strong></span>
                              <span>⚖️ القرار النهائي: <strong>{!['in_preparation', 'pending', 'pending_procurement'].includes(String(ord.item_status || '').toLowerCase()) && (ord.final_decision_at || ord.procurement_replied_at) ? new Date(ord.final_decision_at || ord.procurement_replied_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : 'بانتظار الحسم'}</strong></span>
                              <span>📦 التسليم: <strong>{ord.item_delivered_at ? new Date(ord.item_delivered_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : (ord.order_delivered_at ? new Date(ord.order_delivered_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : 'لم يُسلّم بعد')}</strong></span>
                            </div>

                            {ord.procurement_notes && (
                              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '7px 10px', borderRadius: '8px', color: '#92400e', fontSize: '12px' }}>
                                📝 ملاحظات المشتريات: {ord.procurement_notes}
                              </div>
                            )}

                            {Array.isArray(ord.events) && ord.events.length > 0 && (
                              <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '8px' }}>
                                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>🕒 سجل التحركات الزمني:</div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                  {ord.events.map((ev, eIdx) => (
                                    <div key={eIdx} style={{ fontSize: '11.5px', color: '#334155', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                                      <span>• {ev.to_status} {ev.actor_name ? `(${ev.actor_name})` : ''} {ev.notes ? `— ${ev.notes}` : ''}</span>
                                      <span style={{ color: '#64748b' }}>{ev.created_at ? new Date(ev.created_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : ''}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="outstock-modal-footer">
              <button type="button" className="outstock-btn outstock-btn-secondary" onClick={() => setSelectedStockItem(null)}>
                إغلاق التفاصيل
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
