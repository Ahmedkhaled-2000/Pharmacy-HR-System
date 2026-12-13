import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Search,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Truck,
  Clock,
  FileSpreadsheet,
  Filter,
  Building2,
  RotateCcw,
  Calendar,
  Eye,
  ChevronRight,
  ChevronLeft,
  Layers
} from 'lucide-react';
import {
  outstockGetOwnerRespondedItems,
  outstockGetBranches
} from '../../../utils/outstockApiClient';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { ORDER_TYPE_FILTER_PILLS, getOutstockOrderTypeMeta } from '../../../utils/outstockOrderTypeHelper';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  formatYearMonthAr,
  buildRecentMonthsList
} from '../../../utils/outstockDateUtils';
import UnifiedItem360Modal from '../common/UnifiedItem360Modal';

function formatShortDt(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    timeZone: 'Africa/Cairo',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function getDecisionBadgeMeta(decision) {
  if (decision === 'available') {
    return { cls: 'available', label: '✅ تم التوفير', icon: CheckCircle2 };
  }
  if (decision === 'unavailable') {
    return { cls: 'unavailable', label: '❌ عجز سوقي', icon: XCircle };
  }
  if (decision === 'restocked') {
    return { cls: 'ready', label: '🔄 أُعيد توافره', icon: RotateCcw };
  }
  if (decision === 'in_preparation') {
    return { cls: 'partial', label: '🚚 جاري التجهيز', icon: Truck };
  }
  return { cls: 'pending', label: '⏳ قيد الانتظار', icon: Clock };
}

function resolveStageTimestamps(it) {
  const dec = String(it.decisionCategory || it.decision || it.itemStatus || '').toLowerCase();
  const isPrepOrPending = Boolean(
    it.isInPreparation ||
    it.isPending ||
    ['in_preparation', 'pending', 'pending_procurement'].includes(dec)
  );
  const sentAt = it.sentToProcurementAt || it.createdAt;
  const prepAt = it.inPreparationAt || null;
  const finalAt = isPrepOrPending ? null : (it.finalDecisionAt || it.procurementRepliedAt || null);
  return { sentAt, prepAt, finalAt, isPrepOrPending };
}

const ITEM_TYPE_FILTER_PILLS = [
  { id: 'all', label: '📦 كافة الأنواع' },
  { id: 'non_cosmetics', label: '💊 كل الأصناف بدون تجميل' },
  { id: 'medication', label: '💊 أدوية' },
  { id: 'cosmetics', label: '💄 مستحضرات التجميل' },
  { id: 'medical_supplies', label: '🩺 مستلزمات طبية' },
  { id: 'paperwork', label: '📄 أوراق ومستلزمات' }
];

export default function OwnerProcurementRespondedOrdersTab({
  showToast = alert,
  categoryScope = null, // 'cosmetics' | 'medication' | null (الكل)
  showOrderNumber = true,
  showStageTimelines = true,
  initialDecision = 'all',
  pageTitle = 'سجل وأرشيف الأصناف التي تم حسمها والرد عليها'
}) {
  const currentCairoMonth = useMemo(() => getCairoCurrentMonthStr(), []);
  const monthOptions = useMemo(() => buildRecentMonthsList(15, currentCairoMonth), [currentCairoMonth]);

  const [items, setItems] = useState([]);
  const [branches, setBranches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 60, totalCount: 0, totalPages: 1 });
  const [summary, setSummary] = useState({
    totalCount: 0,
    uniqueTotalCount: 0,
    ordersTotalCount: 0,
    availableCount: 0,
    uniqueAvailableCount: 0,
    ordersAvailableCount: 0,
    unavailableCount: 0,
    uniqueUnavailableCount: 0,
    ordersUnavailableCount: 0,
    restockedCount: 0,
    uniqueRestockedCount: 0,
    ordersRestockedCount: 0,
    pendingCount: 0,
    pendingOnlyCount: 0,
    inPreparationCount: 0,
    uniquePendingCount: 0,
    ordersPendingCount: 0
  });

  // الفلاتر
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [decisionFilter, setDecisionFilter] = useState(initialDecision || 'all');
  const [itemTypeFilter, setItemTypeFilter] = useState(categoryScope || 'all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('all');
  const [dateRangeType, setDateRangeType] = useState('all'); // 'all' | 'today' | '7d' | 'month' | 'month_pick'
  const [selectedMonth, setSelectedMonth] = useState(currentCairoMonth);
  const [page, setPage] = useState(1);

  const [selectedDetailItem, setSelectedDetailItem] = useState(null);
  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchTerm);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  useEffect(() => {
    setDecisionFilter(initialDecision || 'all');
    setPage(1);
  }, [initialDecision]);

  useEffect(() => {
    outstockGetBranches().then((res) => {
      if (res?.success) setBranches(res.branches || []);
    });
  }, []);

  const computeDateBounds = useCallback(() => {
    if (dateRangeType === 'all' || dateRangeType === 'month_pick') return { fromDate: '', toDate: '' };
    const now = new Date();
    const toCairoYmd = (d) => new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);

    const toDate = toCairoYmd(now);
    if (dateRangeType === 'today') return { fromDate: toDate, toDate };
    if (dateRangeType === '7d') {
      const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      return { fromDate: toCairoYmd(start), toDate };
    }
    const [y, m] = toDate.split('-');
    return { fromDate: `${y}-${m}-01`, toDate };
  }, [dateRangeType]);

  const effectiveItemType = categoryScope || (itemTypeFilter !== 'all' ? itemTypeFilter : undefined);

  const fetchItems = useCallback(async (forceRefresh = false) => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    if (items.length === 0) setIsLoading(true);
    else setIsFetching(true);

    try {
      const { fromDate, toDate } = computeDateBounds();
      const res = await outstockGetOwnerRespondedItems({
        branchId: selectedBranch,
        decision: decisionFilter,
        categoryScope: categoryScope || undefined,
        itemType: effectiveItemType,
        orderType: orderTypeFilter,
        month: dateRangeType === 'month_pick' ? selectedMonth : undefined,
        fromDate,
        toDate,
        search: debouncedSearch,
        page,
        pageSize: 60,
        signal: controller.signal
      }, forceRefresh);

      if (res?.aborted || seq !== reqSeqRef.current) return;

      if (res?.success) {
        setItems(res.items || []);
        const st = res.stats || res.summary || {};
        const pendingTot = st.pending ?? st.pendingCount ?? 0;
        const inPrep = st.inPreparation ?? st.in_preparation ?? 0;
        const pendingOnly = st.pendingOnly ?? st.pending_only ?? Math.max(0, pendingTot - inPrep);
        setSummary({
          totalCount: st.total ?? st.totalCount ?? 0,
          uniqueTotalCount: st.uniqueTotal ?? st.unique_total ?? st.total ?? 0,
          ordersTotalCount: st.ordersTotal ?? st.orders_total ?? 0,
          availableCount: st.fulfilled ?? st.availableCount ?? 0,
          uniqueAvailableCount: st.uniqueFulfilled ?? st.unique_fulfilled ?? st.fulfilled ?? 0,
          ordersAvailableCount: st.ordersFulfilled ?? st.orders_fulfilled ?? 0,
          unavailableCount: st.unavailable ?? st.unavailableCount ?? 0,
          uniqueUnavailableCount: st.uniqueUnavailable ?? st.unique_unavailable ?? st.unavailable ?? 0,
          ordersUnavailableCount: st.ordersUnavailable ?? st.orders_unavailable ?? 0,
          restockedCount: st.restocked ?? st.restockedCount ?? 0,
          uniqueRestockedCount: st.uniqueRestocked ?? st.unique_restocked ?? st.restocked ?? 0,
          ordersRestockedCount: st.ordersRestocked ?? st.orders_restocked ?? 0,
          pendingCount: pendingTot,
          pendingOnlyCount: pendingOnly,
          inPreparationCount: inPrep,
          uniquePendingCount: st.uniquePending ?? st.unique_pending ?? pendingTot,
          ordersPendingCount: st.ordersPending ?? st.orders_pending ?? 0,
          byOrderType: st.byOrderType || {
            customer: { orders: 0, items: 0, uniqueItems: 0 },
            branch: { orders: 0, items: 0, uniqueItems: 0 }
          }
        });
        setPagination(res.pagination || { page: 1, pageSize: 60, totalCount: 0, totalPages: 1 });
      } else {
        showToast?.(res?.error || '⚠️ تعذر تحميل سجل الطلبات');
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        console.error('[RespondedOrdersTab Error]:', err);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setIsLoading(false);
        setIsFetching(false);
      }
    }
  }, [selectedBranch, decisionFilter, categoryScope, effectiveItemType, orderTypeFilter, dateRangeType, selectedMonth, debouncedSearch, page, computeDateBounds, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchItems(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchItems]);

  const handleResetFilters = () => {
    setSearchTerm('');
    setSelectedBranch('all');
    setDecisionFilter(initialDecision || 'all');
    if (!categoryScope) setItemTypeFilter('all');
    setOrderTypeFilter('all');
    setDateRangeType('all');
    setPage(1);
  };

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
    selectedBranch !== 'all' ||
    decisionFilter !== (initialDecision || 'all') ||
    (!categoryScope && itemTypeFilter !== 'all') ||
    orderTypeFilter !== 'all' ||
    dateRangeType !== 'all'
  );

  const handleExportCSV = () => {
    if (items.length === 0) {
      showToast?.('⚠️ لا توجد بيانات للتصدير');
      return;
    }
    const headers = [
      'اسم الصنف', 'نوع الصنف', 'نوع الطلب',
      ...(showOrderNumber ? ['رقم الطلب'] : []),
      'الفرع', 'العميل', 'الكمية', 'الوحدة', 'القرار / الحالة', 'المسؤول', 'المورد المعتمد',
      ...(showStageTimelines ? ['وقت إرسال الطلب', 'وقت قرار قيد التجهيز', 'وقت الحسم النهائي'] : []),
      'ملاحظات المشتريات'
    ];
    const rows = items.map((it) => {
      const decMeta = getDecisionBadgeMeta(it.decisionCategory || it.decision);
      const otMeta = getOutstockOrderTypeMeta(it.orderType);
      const { sentAt, prepAt, finalAt } = resolveStageTimestamps(it);
      return [
        `"${String(it.medicationName || '').replace(/"/g, '""')}"`,
        `"${getOutstockItemTypeMeta(it.itemType || 'medication').shortLabel}"`,
        `"${otMeta.shortLabel}"`,
        ...(showOrderNumber ? [`"${it.orderNumber || ''}"`] : []),
        `"${it.branchName || ''}"`,
        `"${String(it.customerName || '').replace(/"/g, '""')}"`,
        it.quantity || 1,
        `"${it.unitType === 'strip' ? 'شريط' : 'علبة'}"`,
        `"${decMeta.label}"`,
        `"${String(it.procurementRepliedBy || '').replace(/"/g, '""')}"`,
        `"${String(it.supplierName || '').replace(/"/g, '""')}"`,
        ...(showStageTimelines ? [
          `"${formatShortDt(sentAt)}"`,
          `"${prepAt ? formatShortDt(prepAt) : (finalAt ? 'حسم مباشر' : '—')}"`,
          `"${finalAt ? formatShortDt(finalAt) : 'بانتظار الحسم'}"`
        ] : []),
        `"${String(it.procurementNotes || it.procurementReplyNotes || it.notes || '').replace(/"/g, '""')}"`
      ].join(',');
    });
    const csvContent = `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `outstock-responded-items-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    showToast?.('✅ تم تصدير السجل التفصيلي لملف Excel (CSV)');
  };

  const renderStagesTimelineCell = (it) => {
    const { sentAt, prepAt, finalAt } = resolveStageTimestamps(it);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11.5px', lineHeight: 1.35 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#475569' }}>
          <span style={{ color: '#64748b' }}>📤 إرسال:</span>
          <strong>{formatShortDt(sentAt)}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: prepAt ? '#1d4ed8' : '#64748b' }}>
          <span>🚚 تجهيز:</span>
          <strong>{prepAt ? formatShortDt(prepAt) : (finalAt ? 'حسم مباشر' : '—')}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: finalAt ? '#0f172a' : '#b45309' }}>
          <span>⚖️ الحسم:</span>
          <strong>{finalAt ? formatShortDt(finalAt) : 'بانتظار الحسم'}</strong>
        </div>
      </div>
    );
  };

  const totalDenominator = Math.max(1, summary.totalCount || 0);
  const kpiCards = [
    {
      id: 'all',
      label: 'إجمالي الأصناف المسجلة',
      value: summary.uniqueTotalCount || summary.totalCount || 0,
      pctText: `في ${summary.ordersTotalCount || summary.totalCount || 0} طلب (${summary.totalCount || 0} سجل)`,
      accent: '#2563eb',
      bg: '#eff6ff',
      borderActive: '#2563eb',
      icon: Layers
    },
    {
      id: 'available',
      label: 'أصناف تم توفيرها',
      value: summary.uniqueAvailableCount || summary.availableCount || 0,
      pctText: `${Math.round(((summary.availableCount || 0) / totalDenominator) * 100)}% • ${summary.ordersAvailableCount || summary.availableCount || 0} طلب`,
      accent: '#15803d',
      bg: '#dcfce7',
      borderActive: '#16a34a',
      icon: CheckCircle2
    },
    {
      id: 'unavailable',
      label: 'أصناف غير متوفرة (بدون تكرار)',
      value: summary.uniqueUnavailableCount || summary.unavailableCount || 0,
      pctText: `في ${summary.ordersUnavailableCount || summary.unavailableCount || 0} طلب (${summary.unavailableCount || 0} سجل)`,
      accent: '#dc2626',
      bg: '#fee2e2',
      borderActive: '#dc2626',
      icon: XCircle
    },
    {
      id: 'restocked',
      label: 'أصناف أعيد توافرها (Restocked)',
      value: summary.uniqueRestockedCount || summary.restockedCount || 0,
      pctText: `في ${summary.ordersRestockedCount || summary.restockedCount || 0} طلب (${summary.restockedCount || 0} سجل)`,
      accent: '#059669',
      bg: '#ecfdf5',
      borderActive: '#059669',
      icon: RotateCcw
    },
    {
      id: 'pending',
      label: 'قيد التجهيز والانتظار',
      value: summary.pendingCount || 0,
      pctText: `${summary.pendingOnlyCount || 0} انتظار • ${summary.inPreparationCount || 0} قيد التجهيز`,
      hasPrepShortcut: (summary.inPreparationCount || 0) > 0,
      prepCount: summary.inPreparationCount || 0,
      accent: '#d97706',
      bg: '#fef3c7',
      borderActive: '#d97706',
      icon: Clock
    }
  ];

  return (
    <div className="outstock-tab-container" style={{ direction: 'rtl', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* البطاقات الإحصائية العلوية المحسّنة (بطاقات تفاعلية احترافية) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '12px',
          opacity: isFetching ? 0.72 : 1,
          transition: 'opacity 0.2s ease'
        }}
      >
        {kpiCards.map((card) => {
          const IconComp = card.icon;
          const isActive = decisionFilter === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => { setDecisionFilter(card.id); setPage(1); }}
              style={{
                textAlign: 'right',
                background: isActive ? card.bg : '#ffffff',
                border: isActive ? `2px solid ${card.borderActive}` : '1px solid #e2e8f0',
                borderRight: `4px solid ${card.borderActive}`,
                borderRadius: '14px',
                padding: '13px 14px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                boxShadow: isActive ? `0 8px 18px -6px ${card.accent}33` : '0 2px 8px rgba(15, 23, 42, 0.04)',
                transition: 'all 0.16s ease'
              }}
            >
              <div style={{
                width: '42px',
                height: '42px',
                borderRadius: '11px',
                background: card.bg,
                color: card.accent,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                border: `1px solid ${card.accent}22`
              }}>
                <IconComp size={20} />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#475569', lineHeight: 1.35 }}>
                  {card.label}
                </div>
                <div style={{ fontSize: '19px', fontWeight: 900, color: card.id === 'all' ? '#0f172a' : card.accent, marginTop: '2px' }}>
                  {card.value} صنف
                </div>
                <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#64748b', marginTop: '1px' }}>
                  {card.pctText}
                </div>
                {card.hasPrepShortcut && (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => { e.stopPropagation(); setDecisionFilter('in_preparation'); setPage(1); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setDecisionFilter('in_preparation'); setPage(1); } }}
                    style={{
                      display: 'inline-block',
                      marginTop: '4px',
                      fontSize: '10.5px',
                      fontWeight: 800,
                      color: '#0369a1',
                      background: '#e0f2fe',
                      padding: '2px 7px',
                      borderRadius: '99px',
                      border: '1px solid #bae6fd'
                    }}
                  >
                    🚚 {card.prepCount} قيد التجهيز الآن ↗
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* لوحة الفلاتر الاحترافية متعددة المستويات */}
      <div
        className="outstock-card"
        style={{
          padding: '15px 16px',
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          borderRadius: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px'
        }}
      >
        {/* الصف الأول: البحث الذكي + أزرار الإجراءات */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: '1 1 260px' }}>
            <Search size={15} style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: '#059669', pointerEvents: 'none' }} />
            <input
              type="text"
              className="outstock-input"
              placeholder={showOrderNumber ? 'ابحث باسم الصنف، رقم الطلب، الفرع، العميل، أو مسؤول المشتريات...' : 'ابحث باسم الصنف، الفرع، أو مسؤول المشتريات...'}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{
                width: '100%',
                paddingRight: '36px',
                height: '40px',
                background: '#ffffff',
                border: '1.5px solid #cbd5e1',
                borderRadius: '11px',
                fontSize: '13px',
                fontWeight: 600
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            {hasActiveFilters && (
              <button
                type="button"
                className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                onClick={handleResetFilters}
                style={{ background: '#fff1f2', color: '#be123c', borderColor: '#fecdd3', borderRadius: '10px', fontWeight: 700 }}
              >
                <RotateCcw size={13} />
                <span>إعادة ضبط</span>
              </button>
            )}

            <button
              type="button"
              className="outstock-btn outstock-btn-secondary outstock-btn-sm"
              onClick={() => fetchItems(true)}
              disabled={isFetching}
              style={{ background: '#ffffff', borderColor: '#cbd5e1', borderRadius: '10px', fontWeight: 700 }}
            >
              <RefreshCw size={14} className={isFetching ? 'outstock-spin' : ''} />
              <span>{isFetching ? 'تحديث...' : 'تحديث'}</span>
            </button>

            <button
              type="button"
              className="outstock-btn outstock-btn-primary outstock-btn-sm"
              onClick={handleExportCSV}
              style={{ display: 'flex', alignItems: 'center', gap: '5px', borderRadius: '10px', fontWeight: 700, background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', border: 'none' }}
              title="تصدير لملف Excel"
            >
              <FileSpreadsheet size={14} />
              <span>تصدير Excel</span>
            </button>
          </div>
        </div>

        {/* الصف الثاني أ: شرائح فلتر نوع الطلب (عميل / عجز فرع) وبطاقتا الفصل */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginLeft: '4px' }}>🧾 نوع الطلب:</span>
            {ORDER_TYPE_FILTER_PILLS.map((pill) => {
              const active = orderTypeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => { setOrderTypeFilter(pill.id); setPage(1); }}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '99px',
                    border: active ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                    background: active ? '#e0f2fe' : '#ffffff',
                    color: active ? '#0369a1' : '#475569',
                    fontSize: '12px',
                    fontWeight: active ? 800 : 600,
                    cursor: 'pointer',
                    transition: 'all 0.14s ease'
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          {summary.byOrderType && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px' }}>
              <button
                type="button"
                onClick={() => { setOrderTypeFilter((p) => (p === 'customer' ? 'all' : 'customer')); setPage(1); }}
                style={{
                  textAlign: 'right',
                  padding: '8px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${orderTypeFilter === 'customer' ? '#0284c7' : '#bae6fd'}`,
                  background: orderTypeFilter === 'customer' ? '#e0f2fe' : '#f0f9ff',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#0369a1' }}>
                  👤 طلبات العملاء ({summary.byOrderType.customer?.uniqueItems || 0} صنف فريد)
                </span>
                <span style={{ fontSize: '12px', fontWeight: 900, color: '#0c4a6e' }}>
                  {summary.byOrderType.customer?.orders || 0} طلب • {summary.byOrderType.customer?.items || 0} صنف
                </span>
              </button>

              <button
                type="button"
                onClick={() => { setOrderTypeFilter((p) => (p === 'branch' ? 'all' : 'branch')); setPage(1); }}
                style={{
                  textAlign: 'right',
                  padding: '8px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${orderTypeFilter === 'branch' ? '#d97706' : '#fde68a'}`,
                  background: orderTypeFilter === 'branch' ? '#fef3c7' : '#fffbeb',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#b45309' }}>
                  📦 طلبات عجز الفروع ({summary.byOrderType.branch?.uniqueItems || 0} صنف فريد)
                </span>
                <span style={{ fontSize: '12px', fontWeight: 900, color: '#92400e' }}>
                  {summary.byOrderType.branch?.orders || 0} طلب • {summary.byOrderType.branch?.items || 0} صنف
                </span>
              </button>
            </div>
          )}
        </div>

        {/* الصف الثاني: شرائح فلتر نوع الصنف الأنيقة */}
        {!categoryScope && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginLeft: '4px' }}>🏷️ نوع الصنف:</span>
            {ITEM_TYPE_FILTER_PILLS.map((pill) => {
              const active = itemTypeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => { setItemTypeFilter(pill.id); setPage(1); }}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '99px',
                    border: active ? '1.5px solid #059669' : '1px solid #cbd5e1',
                    background: active ? '#ecfdf5' : '#ffffff',
                    color: active ? '#047857' : '#475569',
                    fontSize: '12px',
                    fontWeight: active ? 800 : 600,
                    cursor: 'pointer',
                    boxShadow: active ? '0 2px 6px rgba(5, 150, 105, 0.14)' : 'none',
                    transition: 'all 0.14s ease'
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        )}

        {/* الصف الثالث: فلاتر الفرع، القرار، والفترة الزمنية / الشهر */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', alignItems: 'end' }}>
          <div>
            <label style={{ fontSize: '11px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '4px' }}>🏥 الفرع</label>
            <select
              className="outstock-select"
              value={selectedBranch}
              onChange={(e) => { setSelectedBranch(e.target.value); setPage(1); }}
              style={{ background: '#ffffff', borderRadius: '10px' }}
            >
              <option value="all">جميع الفروع ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ fontSize: '11px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '4px' }}>⚖️ القرار والحالة</label>
            <select
              className="outstock-select"
              value={decisionFilter}
              onChange={(e) => { setDecisionFilter(e.target.value); setPage(1); }}
              style={{ background: '#ffffff', borderRadius: '10px' }}
            >
              <option value="all">كافة القرارات ({summary.totalCount})</option>
              <option value="available">✅ تم التوفير ({summary.availableCount})</option>
              <option value="unavailable">❌ عجز سوقي / غير متوفر ({summary.uniqueUnavailableCount} صنف • {summary.unavailableCount} سجل)</option>
              <option value="restocked">🔄 أُعيد توافره من المشتريات ({summary.restockedCount})</option>
              <option value="in_preparation">🚚 قيد التجهيز فقط ({summary.inPreparationCount})</option>
              <option value="pending_only">⏳ بانتظار المشتريات فقط ({summary.pendingOnlyCount})</option>
              <option value="pending">⏳+🚚 قيد التجهيز والانتظار معاً ({summary.pendingCount})</option>
            </select>
          </div>

          <div>
            <label style={{ fontSize: '11px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '4px' }}>📅 الفترة الزمنية</label>
            <select
              className="outstock-select"
              value={dateRangeType}
              onChange={(e) => { setDateRangeType(e.target.value); setPage(1); }}
              style={{ background: '#ffffff', borderRadius: '10px' }}
            >
              <option value="all">كل الأوقات</option>
              <option value="today">اليوم</option>
              <option value="7d">آخر 7 أيام</option>
              <option value="month">هذا الشهر</option>
              <option value="month_pick">تحديد شهر معين 📅</option>
            </select>
          </div>

          {dateRangeType === 'month_pick' && (
            <div>
              <label style={{ fontSize: '11px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '4px' }}>🗓️ الشهر المحدد</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <button
                  type="button"
                  className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                  onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, -1)); setPage(1); }}
                  title="الشهر السابق"
                  style={{ padding: '7px 9px', background: '#fff', borderRadius: '10px' }}
                >
                  <ChevronRight size={14} />
                </button>
                <select
                  className="outstock-select"
                  value={selectedMonth}
                  onChange={(e) => { setSelectedMonth(e.target.value); setPage(1); }}
                  style={{ flex: 1, fontSize: '12.5px', fontWeight: 700, background: '#fff', borderRadius: '10px' }}
                >
                  {monthOptions.map((m) => (
                    <option key={m.value} value={m.value}>{m.label} ({m.value})</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                  onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, 1)); setPage(1); }}
                  disabled={selectedMonth >= currentCairoMonth}
                  title="الشهر التالي"
                  style={{ padding: '7px 9px', background: '#fff', borderRadius: '10px' }}
                >
                  <ChevronLeft size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* قائمة الأرشيف المدمجة بدون التمرير الأفقي وبدون تداخل جوال */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <div className="outstock-card-header" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15.5px', fontWeight: 800 }}>
            <Filter size={16} style={{ color: '#059669' }} />
            <span>{pageTitle}</span>
            <span style={{ fontSize: '12px', color: '#64748b', fontWeight: 600 }}>
              ({pagination.totalCount || items.length} صنف{dateRangeType === 'month_pick' ? ` • ${formatYearMonthAr(selectedMonth)}` : ''})
            </span>
          </h3>

          {pagination.totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button
                type="button"
                className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                السابق
              </button>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>
                صفحة {page} من {pagination.totalPages}
              </span>
              <button
                type="button"
                className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                التالي
              </button>
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="outstock-empty-state" style={{ padding: '36px 0' }}>
            <RefreshCw size={26} className="outstock-spin" />
            <p>جاري تحميل سجل وأرشيف الأصناف...</p>
          </div>
        ) : items.length === 0 ? (
          <div className="outstock-empty-state" style={{ padding: '36px 0' }}>
            <Calendar size={32} style={{ color: '#cbd5e1', marginBottom: '8px' }} />
            <p>لا توجد أصناف مطابقة للفلاتر المحددة</p>
          </div>
        ) : (
          <>
            {/* عرض سطح المكتب */}
            <div className="outstock-desktop-only outstock-table-wrap">
              <table className="outstock-table" style={{ minWidth: showStageTimelines ? '820px' : '620px', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ minWidth: '210px' }}>الصنف والطلب</th>
                    <th style={{ minWidth: '140px' }}>الفرع</th>
                    <th style={{ minWidth: '165px' }}>القرار والمسؤول</th>
                    {showStageTimelines && <th style={{ minWidth: '185px' }}>أوقات الإرسال والقرارات (3 مراحل)</th>}
                    <th style={{ width: '70px', textAlign: 'center' }}>تفاصيل</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, idx) => {
                    const typeMeta = getOutstockItemTypeMeta(it.itemType || 'medication');
                    const otMeta = getOutstockOrderTypeMeta(it.orderType);
                    const decMeta = getDecisionBadgeMeta(it.decisionCategory || it.decision);
                    const rowKey = `${it.itemId || it.id || 'it'}_${it.orderId || idx}`;
                    return (
                      <tr key={rowKey}>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <div
                              title={it.medicationName}
                              style={{
                                fontWeight: 800,
                                color: '#0f172a',
                                fontSize: '13px',
                                lineHeight: 1.4,
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                                overflowWrap: 'anywhere'
                              }}
                            >
                              {it.medicationName}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center', fontSize: '11px' }}>
                              <span style={{ background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}`, padding: '1px 6px', borderRadius: '6px', fontWeight: 800 }}>
                                {otMeta.itemBadgeLabel}
                              </span>
                              <span style={{ background: typeMeta.bg, color: typeMeta.color, padding: '1px 6px', borderRadius: '6px', fontWeight: 700 }}>
                                {typeMeta.shortLabel}
                              </span>
                              {showOrderNumber && it.orderNumber && (
                                <span style={{ color: '#0369a1', fontWeight: 700 }}>#{it.orderNumber}</span>
                              )}
                              <span style={{ color: '#64748b' }}>
                                ({it.quantity || 1} {it.unitType === 'strip' ? 'شريط' : 'علبة'})
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontWeight: 700, fontSize: '12.5px', color: '#1e293b', overflowWrap: 'anywhere' }}>
                            <Building2 size={13} style={{ color: '#64748b', flexShrink: 0 }} />
                            <span>{it.branchName || '—'}</span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                            <span className={`outstock-badge ${decMeta.cls}`} style={{ fontSize: '11px' }}>
                              {decMeta.label}
                            </span>
                            <span style={{ fontSize: '11.5px', color: '#475569', fontWeight: 600 }}>
                              {it.procurementRepliedBy || 'بانتظار المشتريات'}
                            </span>
                            {it.supplierName && it.supplierName !== '—' && (
                              <span style={{ fontSize: '11px', color: '#0369a1' }}>🏢 {it.supplierName}</span>
                            )}
                          </div>
                        </td>
                        {showStageTimelines && <td>{renderStagesTimelineCell(it)}</td>}
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                            onClick={() => setSelectedDetailItem(it)}
                            title="عرض التفاصيل الزمنية الكاملة وسجل الصنف في كافة الفروع"
                            style={{ padding: '6px 9px', borderRadius: '9px' }}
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

            {/* عرض البطاقات للجوال (خالي تماماً من أي تداخل أفقي) */}
            <div className="outstock-mobile-only outstock-mobile-card-list">
              {items.map((it, idx) => {
                const typeMeta = getOutstockItemTypeMeta(it.itemType || 'medication');
                const otMeta = getOutstockOrderTypeMeta(it.orderType);
                const decMeta = getDecisionBadgeMeta(it.decisionCategory || it.decision);
                const rowKey = `mob_${it.itemId || it.id || 'it'}_${it.orderId || idx}`;
                return (
                  <div key={rowKey} className="outstock-mobile-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13.5px', lineHeight: 1.4, overflowWrap: 'anywhere', flex: 1 }}>
                        {it.medicationName}
                      </div>
                      <button
                        type="button"
                        className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                        onClick={() => setSelectedDetailItem(it)}
                        style={{ padding: '5px 8px', flexShrink: 0 }}
                        aria-label="معاينة التفاصيل"
                      >
                        <Eye size={15} />
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                      <span className={`outstock-badge ${decMeta.cls}`} style={{ fontSize: '11px' }}>{decMeta.label}</span>
                      <span style={{ background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}`, padding: '2px 7px', borderRadius: '8px', fontSize: '11px', fontWeight: 800 }}>
                        {otMeta.itemBadgeLabel}
                      </span>
                      <span style={{ background: typeMeta.bg, color: typeMeta.color, padding: '2px 7px', borderRadius: '8px', fontSize: '11px', fontWeight: 700 }}>
                        {typeMeta.shortLabel}
                      </span>
                      {showOrderNumber && it.orderNumber && (
                        <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#0369a1' }}>#{it.orderNumber}</span>
                      )}
                      <span style={{ fontSize: '11.5px', color: '#475569' }}>
                        ({it.quantity || 1} {it.unitType === 'strip' ? 'شريط' : 'علبة'})
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: '#334155', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 700 }}>
                        <Building2 size={12} style={{ color: '#64748b' }} /> {it.branchName || '—'}
                      </span>
                      <span style={{ color: '#475569', fontWeight: 600 }}>👤 {it.procurementRepliedBy || 'بانتظار المشتريات'}</span>
                    </div>

                    {showStageTimelines && (
                      <div style={{ background: '#f8fafc', padding: '8px 10px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                        {renderStagesTimelineCell(it)}
                      </div>
                    )}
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
          showOrderNumber={showOrderNumber}
          showStageTimelines={showStageTimelines}
          onClose={() => setSelectedDetailItem(null)}
        />
      )}
    </div>
  );
}
