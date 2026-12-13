import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  BarChart2,
  TrendingUp,
  TrendingDown,
  Building2,
  Eye,
  Search,
  ChevronRight,
  ChevronLeft,
  AlertTriangle,
  Info,
  Layers,
  GitCompare,
  RotateCcw,
  X
} from 'lucide-react';
import { outstockGetProcurementMonitoring, outstockGetBranches } from '../../../utils/outstockApiClient';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  formatYearMonthAr,
  buildRecentMonthsList,
  formatCairoShortDateTime
} from '../../../utils/outstockDateUtils';
import UnifiedItem360Modal from '../common/UnifiedItem360Modal';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { ORDER_TYPE_FILTER_PILLS, getOutstockOrderTypeMeta } from '../../../utils/outstockOrderTypeHelper';

function renderDeltaPill(delta, { suffix = '', invertGood = false } = {}) {
  if (delta === null || delta === undefined || Number.isNaN(delta) || delta === 0) {
    return (
      <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', background: '#f1f5f9', padding: '2px 7px', borderRadius: '99px' }}>
        مطابق للمقارنة
      </span>
    );
  }
  const isPositive = delta > 0;
  const isGood = invertGood ? !isPositive : isPositive;
  const color = isGood ? '#15803d' : '#b91c1c';
  const bg = isGood ? '#dcfce7' : '#fee2e2';
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: '3px',
      fontSize: '11px',
      fontWeight: 800,
      color,
      background: bg,
      padding: '2px 8px',
      borderRadius: '99px'
    }}>
      {isPositive ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
      <span>{isPositive ? `+${delta}` : delta}{suffix}</span>
    </span>
  );
}

const MON_STORAGE_KEY = 'outstock_owner_mon_filters_v1';

const MONITORING_ITEM_TYPES = [
  { id: 'all', label: '📦 كل الأصناف (الكل)' },
  { id: 'non_cosmetics', label: '💊 كل الأصناف بدون تجميل' },
  { id: 'medication', label: '💊 الأدوية فقط' },
  { id: 'cosmetics', label: '💄 مستحضرات التجميل' },
  { id: 'medical_supplies', label: '🩺 المستلزمات الطبية' },
  { id: 'paperwork', label: '📄 الأوراق والمستلزمات' }
];

export default function OwnerProcurementMonitoringTab({ showToast = null }) {
  const currentCairoMonth = useMemo(() => getCairoCurrentMonthStr(), []);
  const monthOptions = useMemo(() => buildRecentMonthsList(15, currentCairoMonth), [currentCairoMonth]);

  const savedPrefs = useMemo(() => {
    try {
      const raw = sessionStorage.getItem(MON_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, []);

  const [branches, setBranches] = useState([]);
  const [selectedMonth, setSelectedMonth] = useState(() => savedPrefs?.selectedMonth || currentCairoMonth); // الافتراضي: الشهر الحالي بتوقيت القاهرة
  const [compareMonth, setCompareMonth] = useState(() => savedPrefs?.compareMonth || 'prev'); // 'prev' | 'current' | 'none' | 'YYYY-MM'
  const [selectedBranch, setSelectedBranch] = useState(() => savedPrefs?.selectedBranch || 'all');
  const [itemTypeFilter, setItemTypeFilter] = useState(() => savedPrefs?.itemTypeFilter || 'all'); // 'all' | 'non_cosmetics' | ...
  const [orderTypeFilter, setOrderTypeFilter] = useState(() => savedPrefs?.orderTypeFilter || 'all'); // 'all' | 'customer' | 'branch'
  const [shortageScope, setShortageScope] = useState(() => savedPrefs?.shortageScope || 'active'); // 'active' | 'all'
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    try {
      sessionStorage.setItem(MON_STORAGE_KEY, JSON.stringify({
        selectedMonth,
        compareMonth,
        selectedBranch,
        itemTypeFilter,
        orderTypeFilter,
        shortageScope
      }));
    } catch { /* ignore storage quota */ }
  }, [selectedMonth, compareMonth, selectedBranch, itemTypeFilter, orderTypeFilter, shortageScope]);

  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedDetailItem, setSelectedDetailItem] = useState(null);

  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    outstockGetBranches().then((res) => {
      if (res?.success) setBranches(res.branches || []);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 280);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadMonitoringData = useCallback(async (forceRefresh = false) => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    if (!data) setIsLoading(true);
    else setIsRefreshing(true);
    setErrorMsg('');

    try {
      const res = await outstockGetProcurementMonitoring({
        month: selectedMonth,
        compareMonth,
        branchId: selectedBranch,
        shortageScope,
        itemType: itemTypeFilter,
        orderType: orderTypeFilter,
        search: debouncedSearch,
        signal: controller.signal
      }, forceRefresh);

      if (res?.aborted || seq !== reqSeqRef.current) return;

      if (res?.success) {
        setData(res);
      } else {
        setErrorMsg(res?.error || 'تعذر جلب مؤشرات متابعة المشتريات');
        showToast?.({ type: 'error', message: res?.error || 'تعذر جلب مؤشرات المشتريات' });
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        setErrorMsg(err?.message || 'حدث خطأ غير متوقع أثناء تحميل مؤشرات المشتريات');
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [selectedMonth, compareMonth, selectedBranch, shortageScope, itemTypeFilter, orderTypeFilter, debouncedSearch, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadMonitoringData(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadMonitoringData]);

  const handleOpenItem360 = (row) => {
    setSelectedDetailItem({
      medicationName: row.medication_name || row.medicationName,
      branchName: row.branch_name || row.branchName,
      unitType: row.unit_type || 'pack',
      quantity: row.total_wanted_qty || 1,
      decision: 'unavailable',
      itemStatus: 'unavailable_in_market',
      createdAt: row.created_at,
      notes: row.notes || `عدد العملاء بالانتظار: ${row.customers_waiting_count || 0} | إجمالي الكمية: ${row.total_wanted_qty || 0}`
    });
  };

  const kpis = data?.kpis || {
    totalItemsHandled: 0,
    fulfilledItems: 0,
    historicalUnavailableItems: 0,
    historicalUnavailableUnique: 0,
    activeShortageRows: 0,
    activeShortageUnique: 0,
    restockedRows: 0,
    contactedRows: 0,
    pendingProcurementItems: 0,
    inPreparationItems: 0,
    fulfillmentRate: 0
  };
  const comparison = data?.comparison || null;
  const branchBreakdown = data?.branchBreakdown || [];
  const chronicShortages = data?.chronicShortages || [];
  const unavailableItems = data?.unavailableItems || [];

  const activePeriodLabel = selectedMonth === 'all' ? 'كامل الفترات (الأرشيف الشامل)' : formatYearMonthAr(selectedMonth);
  const comparePeriodLabel = comparison?.compareMonth ? formatYearMonthAr(comparison.compareMonth) : '';
  const activeTypeLabel = MONITORING_ITEM_TYPES.find((t) => t.id === itemTypeFilter)?.label || '📦 كل الأصناف (الكل)';
  const hasActiveFilters = Boolean(
    selectedMonth !== currentCairoMonth ||
    compareMonth !== 'prev' ||
    selectedBranch !== 'all' ||
    itemTypeFilter !== 'all' ||
    orderTypeFilter !== 'all' ||
    searchQuery.trim() ||
    shortageScope !== 'active'
  );

  const handleResetFilters = () => {
    setSelectedMonth(currentCairoMonth);
    setCompareMonth('prev');
    setSelectedBranch('all');
    setItemTypeFilter('all');
    setOrderTypeFilter('all');
    setSearchQuery('');
    setShortageScope('active');
  };

  if (isLoading && !data) {
    return (
      <div className="outstock-empty-state" style={{ padding: '48px 16px' }}>
        <RefreshCw size={28} className="outstock-spin" style={{ color: '#0ea5e9' }} />
        <p style={{ marginTop: '12px', fontWeight: 700, color: '#334155' }}>جاري تحليل مؤشرات أداء المشتريات ورادار النواقص...</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', direction: 'rtl' }}>
      {/* الترويسة الاحترافية ولوحة الفلاتر العصرية */}
      <div className="outstock-mon-header-card">
        <div className="outstock-mon-hero-bar">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minWidth: 0, flex: '1 1 280px' }}>
            <div style={{
              width: '40px',
              height: '40px',
              borderRadius: '12px',
              background: 'rgba(56, 189, 248, 0.16)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              color: '#38bdf8',
              marginTop: '2px'
            }}>
              <BarChart2 size={20} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: '#ffffff', lineHeight: 1.35 }}>
                مركز متابعة أداء إدارة المشتريات ورادار النواقص
              </h3>
              <div style={{ marginTop: '7px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: '#e2e8f0' }}>
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '4px',
                  background: 'rgba(255, 255, 255, 0.12)',
                  padding: '4px 10px',
                  borderRadius: '9px',
                  fontWeight: 700,
                  lineHeight: 1.35
                }}>
                  <span>📅 الفترة:</span>
                  <strong style={{ color: '#ffffff' }}>{activePeriodLabel}</strong>
                </span>
                {comparePeriodLabel && (
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '4px',
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.28)',
                    padding: '4px 10px',
                    borderRadius: '9px',
                    fontWeight: 700,
                    color: '#bae6fd',
                    lineHeight: 1.35
                  }}>
                    <span>📡 مقارنة بـ:</span>
                    <strong style={{ color: '#ffffff' }}>{comparePeriodLabel}</strong>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 13px',
                  borderRadius: '11px',
                  border: '1px solid rgba(248, 250, 252, 0.28)',
                  background: 'rgba(255, 255, 255, 0.1)',
                  color: '#f8fafc',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  transition: 'background 0.15s ease'
                }}
              >
                <RotateCcw size={14} />
                <span>إعادة ضبط</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => loadMonitoringData(true)}
              disabled={isRefreshing}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                padding: '8px 16px',
                borderRadius: '11px',
                border: '1px solid rgba(255, 255, 255, 0.25)',
                background: '#ffffff',
                color: '#0f172a',
                fontSize: '12.5px',
                fontWeight: 900,
                cursor: isRefreshing ? 'wait' : 'pointer',
                boxShadow: '0 4px 12px rgba(15, 23, 42, 0.22)'
              }}
            >
              <RefreshCw size={14} className={isRefreshing ? 'outstock-spin' : ''} style={{ color: '#0284c7' }} />
              <span>{isRefreshing ? 'جاري التحديث...' : 'تحديث فوري'}</span>
            </button>
          </div>
        </div>

        {/* لوحة الفلاتر المضيئة المتناسقة */}
        <div className="outstock-mon-filter-deck">
          <div className="outstock-mon-filter-grid">
            {/* فلتر الشهر */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">📅 الفترة / الشهر (توقيت القاهرة)</label>
              <div className="outstock-mon-control-box">
                {selectedMonth !== 'all' && (
                  <button
                    type="button"
                    className="outstock-mon-step-btn"
                    onClick={() => setSelectedMonth(shiftYearMonth(selectedMonth, -1))}
                    title="الشهر السابق"
                    style={{ borderLeft: '1px solid #e2e8f0' }}
                  >
                    <ChevronRight size={15} />
                  </button>
                )}
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  style={{
                    flex: 1,
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    padding: '0 10px',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    background: 'transparent',
                    color: '#0f172a',
                    cursor: 'pointer',
                    minWidth: 0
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
                    className="outstock-mon-step-btn"
                    onClick={() => setSelectedMonth(shiftYearMonth(selectedMonth, 1))}
                    disabled={selectedMonth >= currentCairoMonth}
                    title="الشهر التالي"
                    style={{
                      borderRight: '1px solid #e2e8f0',
                      opacity: selectedMonth >= currentCairoMonth ? 0.4 : 1,
                      cursor: selectedMonth >= currentCairoMonth ? 'not-allowed' : 'pointer'
                    }}
                  >
                    <ChevronLeft size={15} />
                  </button>
                )}
              </div>
            </div>

            {/* رادار المقارنة بالشهر */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">📡 رادار المقارنة مع شهر</label>
              <div className="outstock-mon-control-box">
                <select
                  value={compareMonth}
                  onChange={(e) => setCompareMonth(e.target.value)}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    padding: '0 12px',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    background: 'transparent',
                    color: '#0f172a',
                    cursor: 'pointer'
                  }}
                >
                  <option value="prev">الشهر السابق للفترة المختارة</option>
                  <option value="current">الشهر الحالي ({formatYearMonthAr(currentCairoMonth)})</option>
                  <option value="none">إخفاء المقارنة</option>
                  {monthOptions.map((m) => (
                    <option key={`cmp_${m.value}`} value={m.value}>مقارنة بـ {m.label}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* فلتر نوع الصنف (بدون تجميل / الكل / تجميل...) */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">🏷️ نوع الصنف والتصنيف</label>
              <div className="outstock-mon-control-box">
                <select
                  value={itemTypeFilter}
                  onChange={(e) => setItemTypeFilter(e.target.value)}
                  style={{
                    width: '100%',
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
                  {MONITORING_ITEM_TYPES.map((tp) => (
                    <option key={tp.id} value={tp.id}>{tp.label}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* فلتر الفرع */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">🏥 تصفية حسب الفرع</label>
              <div className="outstock-mon-control-box">
                <select
                  value={selectedBranch}
                  onChange={(e) => setSelectedBranch(e.target.value)}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    padding: '0 12px',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    background: 'transparent',
                    color: '#0f172a',
                    cursor: 'pointer'
                  }}
                >
                  <option value="all">جميع الفروع ({branches.length})</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* فلتر نوع الطلب (عميل / عجز فرع) */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">🧾 نوع الطلب</label>
              <div className="outstock-mon-control-box">
                <select
                  value={orderTypeFilter}
                  onChange={(e) => setOrderTypeFilter(e.target.value)}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    padding: '0 12px',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    background: 'transparent',
                    color: '#0f172a',
                    cursor: 'pointer'
                  }}
                >
                  {ORDER_TYPE_FILTER_PILLS.map((ot) => (
                    <option key={ot.id} value={ot.id}>{ot.label}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* البحث */}
            <div className="outstock-mon-field">
              <label className="outstock-mon-field-label">🔍 بحث في النواقص</label>
              <div className="outstock-mon-control-box" style={{ position: 'relative', paddingRight: '34px', paddingLeft: searchQuery ? '30px' : '10px' }}>
                <Search size={15} style={{ position: 'absolute', right: '11px', top: '50%', transform: 'translateY(-50%)', color: '#64748b', pointerEvents: 'none' }} />
                <input
                  type="text"
                  placeholder="ابحث باسم الصنف أو الفرع..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    background: 'transparent',
                    color: '#0f172a'
                  }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    title="مسح البحث"
                    style={{
                      position: 'absolute',
                      left: '8px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      border: 'none',
                      background: '#f1f5f9',
                      color: '#64748b',
                      width: '20px',
                      height: '20px',
                      borderRadius: '99px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer'
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '12px', color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>
          ⚠️ {errorMsg}
        </div>
      )}

      {/* بطاقات KPI العلوية الخمسة بتصميم متوازن وفصل عدد الأصناف الفريدة عن عدد الطلبات */}
      <div className="outstock-mon-kpi-grid" style={{ opacity: isRefreshing ? 0.72 : 1, transition: 'opacity 0.2s ease' }}>
        {/* 1. نسبة نجاح التوفير */}
        <div className="outstock-mon-kpi-card" style={{ borderRight: '4px solid #16a34a' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569', lineHeight: 1.4 }}>
              نسبة نجاح توفير النواقص (Fulfillment)
            </span>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <TrendingUp size={18} />
            </div>
          </div>
          <div style={{ fontSize: '24px', fontWeight: 900, color: '#15803d', lineHeight: 1.15 }}>
            {kpis.fulfillmentRate}%
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px', paddingTop: '8px', borderTop: '1px dashed #e2e8f0' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>
              {kpis.uniqueItemsHandled ?? kpis.totalItemsHandled} صنف • {kpis.totalOrdersHandled ?? 0} طلب
            </span>
            {comparison && renderDeltaPill(comparison.deltas.fulfillmentRateDelta, { suffix: '%' })}
          </div>
        </div>

        {/* 2. أصناف تم توفيرها */}
        <div className="outstock-mon-kpi-card" style={{ borderRight: '4px solid #059669' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569', lineHeight: 1.4 }}>
              أصناف تم توفيرها (بدون تكرار)
            </span>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#ecfdf5', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <CheckCircle2 size={18} />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '6px' }}>
            <strong style={{ fontSize: '24px', fontWeight: 900, color: '#0f172a', lineHeight: 1.15 }}>{kpis.uniqueFulfilledItems ?? kpis.fulfilledItems}</strong>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b' }}>
              صنف فريد ({kpis.fulfilledOrdersCount ?? kpis.fulfilledItems} طلب)
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px', paddingTop: '8px', borderTop: '1px dashed #e2e8f0' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: '#059669' }}>بإجمالي {kpis.fulfilledItems} بند موفر</span>
            {comparison && renderDeltaPill(comparison.deltas.fulfilledDelta)}
          </div>
        </div>

        {/* 3. عجز سوقي نشط (أصناف فريدة بدون تكرار الفروع أو الطلبات) */}
        <button
          type="button"
          onClick={() => setShortageScope('active')}
          className="outstock-mon-kpi-card is-interactive"
          style={{
            borderRight: '4px solid #dc2626',
            borderColor: shortageScope === 'active' ? '#fca5a5' : '#e2e8f0',
            background: shortageScope === 'active' ? 'linear-gradient(180deg, #fff5f5 0%, #ffffff 100%)' : '#ffffff',
            boxShadow: shortageScope === 'active' ? '0 8px 20px -8px rgba(220, 38, 38, 0.25)' : undefined
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', width: '100%' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#991b1b', lineHeight: 1.4 }}>
              عجز سوقي نشط (بدون تكرار)
            </span>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <XCircle size={18} />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '6px' }}>
            <strong style={{ fontSize: '24px', fontWeight: 900, color: '#dc2626', lineHeight: 1.15 }}>{kpis.activeShortageUnique}</strong>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b' }}>
              صنف فريد (في {kpis.activeShortageOrdersCount ?? kpis.activeShortageRows} طلب)
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px', paddingTop: '8px', borderTop: '1px dashed #fecaca', width: '100%' }}>
            <span style={{ fontSize: '11px', color: '#15803d', fontWeight: 800 }}>أعيد توافر {kpis.restockedUnique ?? kpis.restockedRows} صنف</span>
            {comparison && renderDeltaPill(comparison.deltas.activeShortageDelta, { invertGood: true })}
          </div>
        </button>

        {/* 4. إجمالي قرارات غير متوفر بالطلبات (فصل الأصناف الفريدة عن عدد الطلبات) */}
        <button
          type="button"
          onClick={() => setShortageScope('all')}
          className="outstock-mon-kpi-card is-interactive"
          style={{
            borderRight: '4px solid #be123c',
            borderColor: shortageScope === 'all' ? '#fda4af' : '#e2e8f0',
            background: shortageScope === 'all' ? 'linear-gradient(180deg, #fff1f2 0%, #ffffff 100%)' : '#ffffff',
            boxShadow: shortageScope === 'all' ? '0 8px 20px -8px rgba(190, 18, 60, 0.22)' : undefined
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', width: '100%' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569', lineHeight: 1.4 }}>
              غير متوفر بتاريخ الطلبات
            </span>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#ffe4e6', color: '#be123c', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Layers size={18} />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '6px' }}>
            <strong style={{ fontSize: '24px', fontWeight: 900, color: '#9f1239', lineHeight: 1.15 }}>{kpis.historicalUnavailableUnique}</strong>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b' }}>
              صنف فريد (في {kpis.historicalUnavailableOrders ?? kpis.historicalUnavailableItems} طلب)
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px', paddingTop: '8px', borderTop: '1px dashed #e2e8f0', width: '100%' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>
              منها بالأرشيف: {kpis.unrestockedUnavailableUnique ?? kpis.historicalUnavailableUnique} غير معوّض
            </span>
            {comparison && renderDeltaPill(comparison.deltas.historicalUnavailableDelta, { invertGood: true })}
          </div>
        </button>

        {/* 5. أصناف بانتظار المشتريات / قيد التجهيز */}
        <div className="outstock-mon-kpi-card is-full-mobile" style={{ borderRight: '4px solid #d97706' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569', lineHeight: 1.4 }}>
              أصناف بانتظار المشتريات / التجهيز
            </span>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#fef3c7', color: '#d97706', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Clock size={18} />
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '5px' }}>
            <strong style={{ fontSize: '24px', fontWeight: 900, color: '#b45309', lineHeight: 1.15 }}>{kpis.uniquePendingItems ?? kpis.pendingProcurementItems}</strong>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b' }}>
              صنف (في {kpis.pendingOrdersCount ?? kpis.pendingProcurementItems} طلب)
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '6px', paddingTop: '8px', borderTop: '1px dashed #e2e8f0' }}>
            <span style={{ fontSize: '11px', color: '#b45309', fontWeight: 800 }}>قيد التجهيز الآن: {kpis.inPreparationItems}</span>
            {comparison && renderDeltaPill(comparison.deltas.pendingDelta, { invertGood: true })}
          </div>
        </div>
      </div>

      {/* بطاقة تفسير التطابق الحسابي وفصل الأصناف عن الطلبات + جسر المطابقة اللحظية */}
      <div className="outstock-mon-reconcile-card">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', color: '#0c4a6e', fontWeight: 900, fontSize: '13px' }}>
            <span style={{
              width: '28px',
              height: '28px',
              borderRadius: '8px',
              background: '#e0f2fe',
              color: '#0284c7',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              <Info size={16} />
            </span>
            <span>جسر المطابقة الحسابية وفصل الأصناف عن الطلبات</span>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#0369a1', background: '#e0f2fe', padding: '2px 8px', borderRadius: '99px' }}>
              {activeTypeLabel}
            </span>
          </div>

          <div className="outstock-mon-segmented">
            <button
              type="button"
              className="outstock-mon-seg-btn"
              onClick={() => setShortageScope('active')}
              style={{
                background: shortageScope === 'active' ? '#0284c7' : 'transparent',
                color: shortageScope === 'active' ? '#ffffff' : '#0c4a6e',
                boxShadow: shortageScope === 'active' ? '0 2px 8px rgba(2, 132, 199, 0.3)' : 'none'
              }}
            >
              <AlertTriangle size={13} />
              <span>العجز النشط فقط ({kpis.activeShortageUnique} صنف)</span>
            </button>
            <button
              type="button"
              className="outstock-mon-seg-btn"
              onClick={() => setShortageScope('all')}
              style={{
                background: shortageScope === 'all' ? '#0284c7' : 'transparent',
                color: shortageScope === 'all' ? '#ffffff' : '#0c4a6e',
                boxShadow: shortageScope === 'all' ? '0 2px 8px rgba(2, 132, 199, 0.3)' : 'none'
              }}
            >
              <Layers size={13} />
              <span>كامل السجل التاريخي ({kpis.historicalUnavailableUnique} صنف • {kpis.historicalUnavailableOrders ?? kpis.historicalUnavailableItems} طلب)</span>
            </button>
          </div>
        </div>

        <p style={{ margin: 0, fontSize: '12.5px', color: '#1e3a8a', lineHeight: 1.65 }}>
          يتم احتساب النواقص <strong>بعدد الأصناف الفريدة بدون تكرار الفروع أو الطلبات</strong>: النواقص السوقية النشطة حالياً هي <strong style={{ color: '#b91c1c' }}>{kpis.activeShortageUnique}</strong> صنفاً فريداً (وردت في <strong>{kpis.activeShortageOrdersCount ?? kpis.activeShortageRows}</strong> طلب / <strong>{kpis.activeShortageRows}</strong> سجل عملاء)، بينما السجل التاريخي للطلبات يشمل <strong>{kpis.historicalUnavailableUnique}</strong> صنفاً فريداً في <strong>{kpis.historicalUnavailableOrders ?? kpis.historicalUnavailableItems}</strong> طلب (<strong>{kpis.historicalUnavailableItems}</strong> سطر)، منها <strong style={{ color: '#0369a1' }}>{kpis.unrestockedUnavailableUnique ?? kpis.historicalUnavailableUnique}</strong> صنفاً غير معوّض بالأرشيف و<strong style={{ color: '#15803d' }}>{kpis.restockedUnique ?? kpis.restockedRows}</strong> صنفاً أُعيد توافرها لاحقاً.
        </p>

        {/* شريط الفصل التفصيلي بين طلبات العملاء وطلبات عجز الفروع */}
        {kpis.byOrderType && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '10px', marginTop: '12px' }}>
            <button
              type="button"
              onClick={() => setOrderTypeFilter((prev) => (prev === 'customer' ? 'all' : 'customer'))}
              style={{
                textAlign: 'right',
                padding: '10px 14px',
                borderRadius: '10px',
                border: `1.5px solid ${orderTypeFilter === 'customer' ? '#0284c7' : '#bae6fd'}`,
                background: orderTypeFilter === 'customer' ? '#e0f2fe' : '#ffffff',
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <div>
                <div style={{ fontSize: '12px', fontWeight: 800, color: '#0369a1' }}>👤 طلبات العملاء وأصنافها</div>
                <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
                  تم توفير {kpis.byOrderType.customer?.fulfilledItems || 0} • نواقص نشطة: <strong style={{ color: '#b91c1c' }}>{kpis.byOrderType.customer?.activeShortageUnique || 0}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#0369a1' }}>{kpis.byOrderType.customer?.orders || 0}</div>
                  <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700 }}>طلب</div>
                </div>
                <div style={{ width: '1px', height: '24px', background: '#bae6fd' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>{kpis.byOrderType.customer?.items || 0}</div>
                  <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700 }}>صنف</div>
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setOrderTypeFilter((prev) => (prev === 'branch' ? 'all' : 'branch'))}
              style={{
                textAlign: 'right',
                padding: '10px 14px',
                borderRadius: '10px',
                border: `1.5px solid ${orderTypeFilter === 'branch' ? '#d97706' : '#fde68a'}`,
                background: orderTypeFilter === 'branch' ? '#fef3c7' : '#ffffff',
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <div>
                <div style={{ fontSize: '12px', fontWeight: 800, color: '#b45309' }}>📦 طلبات عجز الفروع وأصنافها</div>
                <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
                  تم توفير {kpis.byOrderType.branch?.fulfilledItems || 0} • نواقص نشطة: <strong style={{ color: '#b91c1c' }}>{kpis.byOrderType.branch?.activeShortageUnique || 0}</strong>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#b45309' }}>{kpis.byOrderType.branch?.orders || 0}</div>
                  <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700 }}>طلب</div>
                </div>
                <div style={{ width: '1px', height: '24px', background: '#fde68a' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>{kpis.byOrderType.branch?.items || 0}</div>
                  <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700 }}>صنف</div>
                </div>
              </div>
            </button>
          </div>
        )}
      </div>

      {/* رادار مقارنة الشهر المختار بالشهر المقابل */}
      {comparison && comparison.compareKpis && (
        <div className="outstock-card" style={{ padding: '16px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRight: '4px solid #4f46e5', borderRadius: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{
                width: '28px',
                height: '28px',
                borderRadius: '8px',
                background: '#eef2ff',
                color: '#4f46e5',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}>
                <GitCompare size={15} />
              </span>
              <span>رادار مقارنة أداء المشتريات: {activePeriodLabel} مقابل {comparePeriodLabel}</span>
            </h4>
          </div>
          <div className="outstock-mon-radar-grid">
            <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '12px', border: '1px solid #e2e8f0', borderRight: '3px solid #16a34a', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569' }}>نسبة التوفير</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <strong style={{ fontSize: '19px', fontWeight: 900, color: '#0f172a' }}>{kpis.fulfillmentRate}%</strong>
                {renderDeltaPill(comparison.deltas.fulfillmentRateDelta, { suffix: '%' })}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, paddingTop: '6px', borderTop: '1px dashed #f1f5f9' }}>
                الفترة المقابلة: {comparison.compareKpis.fulfillmentRate}%
              </div>
            </div>

            <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '12px', border: '1px solid #e2e8f0', borderRight: '3px solid #059669', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569' }}>أصناف تم توفيرها</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <strong style={{ fontSize: '19px', fontWeight: 900, color: '#0f172a' }}>{kpis.fulfilledItems}</strong>
                {renderDeltaPill(comparison.deltas.fulfilledDelta)}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, paddingTop: '6px', borderTop: '1px dashed #f1f5f9' }}>
                الفترة المقابلة: {comparison.compareKpis.fulfilledItems} صنف
              </div>
            </div>

            <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '12px', border: '1px solid #e2e8f0', borderRight: '3px solid #dc2626', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569' }}>أصناف العجز النشط</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <strong style={{ fontSize: '19px', fontWeight: 900, color: '#dc2626' }}>{kpis.activeShortageUnique}</strong>
                {renderDeltaPill(comparison.deltas.activeShortageDelta, { invertGood: true })}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, paddingTop: '6px', borderTop: '1px dashed #f1f5f9' }}>
                الفترة المقابلة: {comparison.compareKpis.activeShortageUnique} صنف
              </div>
            </div>

            <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '12px', border: '1px solid #e2e8f0', borderRight: '3px solid #d97706', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569' }}>أصناف قيد الانتظار</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <strong style={{ fontSize: '19px', fontWeight: 900, color: '#b45309' }}>{kpis.pendingProcurementItems}</strong>
                {renderDeltaPill(comparison.deltas.pendingDelta, { invertGood: true })}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, paddingTop: '6px', borderTop: '1px dashed #f1f5f9' }}>
                الفترة المقابلة: {comparison.compareKpis.pendingProcurementItems} صنف
              </div>
            </div>
          </div>
        </div>
      )}

      {/* رادار الأصناف المزمنة والمتكررة عبر الفروع */}
      {chronicShortages.length > 0 && (
        <div className="outstock-card" style={{ padding: '14px 16px' }}>
          <h4 style={{ margin: '0 0 10px', fontSize: '14px', fontWeight: 800, color: '#9a3412', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <AlertTriangle size={16} style={{ color: '#ea580c' }} />
            <span>رادار النواقص الحرجة المتكررة عبر عدة فروع (أولوية تفاوض للمشتريات)</span>
          </h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '10px' }}>
            {chronicShortages.map((cs, i) => {
              const otMeta = getOutstockOrderTypeMeta(cs);
              return (
              <div
                key={`chr_${i}`}
                onClick={() => handleOpenItem360(cs)}
                style={{
                  background: '#fff7ed',
                  border: '1px solid #fed7aa',
                  borderRadius: '12px',
                  padding: '10px 12px',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '6px' }}>
                  <div style={{ fontWeight: 800, fontSize: '13px', color: '#7c2d12', lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                    {cs.medication_name}
                  </div>
                  <span style={{ fontSize: '10px', fontWeight: 800, padding: '2px 6px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}`, flexShrink: 0 }}>
                    {otMeta.badgeLabel}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#9a3412', fontWeight: 700 }}>
                  <span>{cs.branches_count} فروع تطلب</span>
                  <span>الكمية المطلوبة: {cs.total_wanted_qty}</span>
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', overflowWrap: 'anywhere' }}>
                  {cs.branch_names}
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* مؤشر توفير المشتريات موزعة حسب كل فرع */}
      {branchBreakdown.length > 0 && (
        <div className="outstock-card" style={{ padding: '16px' }}>
          <h4 style={{ margin: '0 0 12px', fontSize: '14px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Building2 size={16} style={{ color: '#0284c7' }} />
            <span>تحليل كفاءة توفير النواقص لكل فرع ({branchBreakdown.length} فروع)</span>
          </h4>
          <div className="outstock-table-wrap">
            <table className="outstock-table" style={{ minWidth: '640px' }}>
              <thead>
                <tr>
                  <th>الفرع</th>
                  <th>تم توفيره</th>
                  <th>غير متوفر (تاريخي)</th>
                  <th>عجز نشط حالياً</th>
                  <th>بانتظار الرد</th>
                  <th>نسبة نجاح التوفير</th>
                </tr>
              </thead>
              <tbody>
                {branchBreakdown.map((b) => (
                  <tr key={b.branch_id}>
                    <td><strong>{b.branch_name}</strong></td>
                    <td style={{ color: '#15803d', fontWeight: 700 }}>{b.fulfilled_items}</td>
                    <td style={{ color: '#be123c', fontWeight: 700 }}>{b.unavailable_items}</td>
                    <td style={{ color: '#dc2626', fontWeight: 800 }}>{b.active_shortages}</td>
                    <td style={{ color: '#b45309', fontWeight: 700 }}>{b.pending_items}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ flex: 1, height: '8px', background: '#e2e8f0', borderRadius: '99px', overflow: 'hidden', minWidth: '65px' }}>
                          <div style={{
                            width: `${Math.min(100, b.fulfillment_rate || 0)}%`,
                            height: '100%',
                            background: b.fulfillment_rate >= 80 ? '#16a34a' : b.fulfillment_rate >= 60 ? '#d97706' : '#dc2626'
                          }} />
                        </div>
                        <span style={{ fontSize: '12px', fontWeight: 800, minWidth: '36px' }}>{b.fulfillment_rate}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* كشف الأصناف غير المتوفرة بدون تكرار الفروع أو الطلبات */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <div className="outstock-card-header" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <h4 style={{ margin: 0, color: '#dc2626', fontSize: '15px', fontWeight: 800 }}>
            ❌ {shortageScope === 'active'
              ? `كشف الأصناف غير المتوفرة النشطة بدون تكرار (${unavailableItems.length} صنف فريد)`
              : `كامل السجل التاريخي للأصناف غير المتوفرة بدون تكرار (${unavailableItems.length} صنف فريد)`}
          </h4>
          <span style={{ fontSize: '12px', color: '#64748b' }}>اضغط أيقونة المعاينة بجانب أي صنف لعرض سجل كافة الفروع</span>
        </div>

        {unavailableItems.length === 0 ? (
          <div className="outstock-empty-state" style={{ padding: '24px' }}>
            <p>🎉 لا توجد أصناف غير متوفرة مسجلة وفق الفلاتر المختارة</p>
          </div>
        ) : (
          <>
            {/* عرض سطح المكتب */}
            <div className="outstock-desktop-only outstock-table-wrap">
              <table className="outstock-table" style={{ minWidth: '720px' }}>
                <thead>
                  <tr>
                    <th>الفروع الطالبة</th>
                    <th>صنف الدواء الناقص</th>
                    <th>الكمية المطلوبة</th>
                    <th>الطلبات والمنتظرين</th>
                    <th>آخر تحديث</th>
                    <th>معاينة (360°)</th>
                  </tr>
                </thead>
                <tbody>
                  {unavailableItems.map((u, idx) => {
                    const otMeta = getOutstockOrderTypeMeta(u);
                    const itMeta = getOutstockItemTypeMeta(u.item_type);
                    return (
                    <tr key={`desk_${idx}`}>
                      <td>
                        <span className="outstock-badge ready">
                          <Building2 size={12} /> {u.branches_count > 1 ? `${u.branches_count} فروع: ` : ''}{u.branch_name || 'الفرع'}
                        </span>
                      </td>
                      <td style={{ maxWidth: '300px' }}>
                        <div style={{
                          fontWeight: 800,
                          color: '#991b1b',
                          lineHeight: 1.4,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          overflowWrap: 'anywhere'
                        }}>
                          {u.medication_name}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px', alignItems: 'center' }}>
                          <span style={{ fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}` }}>
                            {otMeta.itemBadgeLabel}
                          </span>
                          <span style={{ fontSize: '10px', fontWeight: 700, padding: '1px 6px', borderRadius: '99px', background: itMeta.bg, color: itMeta.color, border: `1px solid ${itMeta.border}` }}>
                            {itMeta.badgeLabel}
                          </span>
                          <span style={{ fontSize: '11px', color: '#64748b' }}>
                            الوحدة: {u.unit_type === 'strip' ? 'شريط' : 'علبة'} • السجلات: {u.occurrences_count || 1}
                          </span>
                        </div>
                      </td>
                      <td><strong>{u.total_wanted_qty || 0}</strong></td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                          <span className="outstock-badge unavailable">
                            {u.orders_count || u.occurrences_count || 1} طلب • {u.customers_waiting_count || 0} عميل
                          </span>
                          {(u.customer_orders_count > 0 || u.branch_orders_count > 0) && (
                            <span style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>
                              👤 {u.customer_orders_count || 0} عميل | 📦 {u.branch_orders_count || 0} عجز فرع
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ fontSize: '12px', color: '#475569' }}>{formatCairoShortDateTime(u.created_at)}</td>
                      <td>
                        <button
                          type="button"
                          className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                          onClick={() => handleOpenItem360(u)}
                          title="معاينة تفاصيل الصنف وطلبات الفروع"
                          style={{ padding: '5px 9px' }}
                        >
                          <Eye size={14} />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* عرض البطاقات للجوال بدون تداخل نهائياً */}
            <div className="outstock-mobile-only outstock-mobile-card-list">
              {unavailableItems.map((u, idx) => {
                const otMeta = getOutstockOrderTypeMeta(u);
                const itMeta = getOutstockItemTypeMeta(u.item_type);
                return (
                <div key={`mob_${idx}`} className="outstock-mobile-card" style={{ borderColor: '#fecaca', background: '#fffbfb' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                    <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#991b1b', lineHeight: 1.4, overflowWrap: 'anywhere', flex: 1 }}>
                      {u.medication_name}
                    </div>
                    <button
                      type="button"
                      className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                      onClick={() => handleOpenItem360(u)}
                      style={{ flexShrink: 0, padding: '5px 8px' }}
                      aria-label="تفاصيل الصنف"
                    >
                      <Eye size={14} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                    <span style={{ fontSize: '10px', fontWeight: 800, padding: '2px 7px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}` }}>
                      {otMeta.itemBadgeLabel}
                    </span>
                    <span style={{ fontSize: '10px', fontWeight: 700, padding: '2px 7px', borderRadius: '99px', background: itMeta.bg, color: itMeta.color, border: `1px solid ${itMeta.border}` }}>
                      {itMeta.badgeLabel}
                    </span>
                    <span className="outstock-badge ready"><Building2 size={11} /> {u.branch_name || 'الفرع'}</span>
                    <span className="outstock-badge unavailable">{u.customers_waiting_count || 0} عميل بالانتظار</span>
                    <span style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700 }}>الكمية: {u.total_wanted_qty || 0}</span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', display: 'flex', justifyContent: 'space-between' }}>
                    <span>الوحدة: {u.unit_type === 'strip' ? 'شريط' : 'علبة'}</span>
                    <span>{formatCairoShortDateTime(u.created_at)}</span>
                  </div>
                </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {selectedDetailItem && (
        <UnifiedItem360Modal
          item={selectedDetailItem}
          showOrderNumber={true}
          onClose={() => setSelectedDetailItem(null)}
        />
      )}
    </div>
  );
}
