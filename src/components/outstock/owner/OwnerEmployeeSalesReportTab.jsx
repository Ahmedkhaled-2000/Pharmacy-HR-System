import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Users,
  ShoppingBag,
  CheckCircle2,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Wallet,
  Search,
  RefreshCw,
  FileSpreadsheet,
  Building2,
  Eye,
  X,
  UserCheck,
  Package,
  Truck,
  ChevronRight,
  ChevronLeft,
  GitCompare,
  Award
} from 'lucide-react';
import { outstockGetOwnerEmployeeSales, outstockGetBranches } from '../../../utils/outstockApiClient';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  formatYearMonthAr,
  buildRecentMonthsList,
  formatCairoShortDateTime
} from '../../../utils/outstockDateUtils';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { getOutstockOrderTypeMeta, ORDER_TYPE_FILTER_PILLS } from '../../../utils/outstockOrderTypeHelper';

function renderDeltaPill(delta, { suffix = '' } = {}) {
  if (delta === null || delta === undefined || Number.isNaN(delta) || delta === 0) {
    return (
      <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', background: '#f1f5f9', padding: '2px 7px', borderRadius: '99px' }}>
        مطابق
      </span>
    );
  }
  const isPos = delta > 0;
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: '3px',
      fontSize: '11px',
      fontWeight: 800,
      color: isPos ? '#15803d' : '#b91c1c',
      background: isPos ? '#dcfce7' : '#fee2e2',
      padding: '2px 8px',
      borderRadius: '99px'
    }}>
      {isPos ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
      <span>{isPos ? `+${delta}` : delta}{suffix}</span>
    </span>
  );
}

export default function OwnerEmployeeSalesReportTab({ showToast = alert }) {
  const currentCairoMonth = useMemo(() => getCairoCurrentMonthStr(), []);
  const monthOptions = useMemo(() => buildRecentMonthsList(15, currentCairoMonth), [currentCairoMonth]);

  const [branches, setBranches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);

  // البيانات المجمعة من الخادم
  const [overallStats, setOverallStats] = useState({
    totalBooked: 0,
    totalAvailableOrders: 0,
    totalDelivered: 0,
    totalBookedItems: 0,
    totalAvailableItems: 0,
    totalDeliveredItems: 0,
    totalSales: 0,
    deliveredSales: 0,
    totalDeposits: 0,
    overallFulfillmentRate: 0,
    orderFulfillmentRate: 0,
    itemFulfillmentRate: 0
  });
  const [splitSummary, setSplitSummary] = useState({
    customer: { orders: 0, items: 0 },
    branch: { orders: 0, items: 0 }
  });
  const [employees, setEmployees] = useState([]);
  const [top3BookedEmployees, setTop3BookedEmployees] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [orders, setOrders] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 50, totalCount: 0, totalPages: 1 });

  // الفلاتر الموحدة والاحترافية
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('customer'); // 'customer' | 'branch' | 'all'
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateRangeType, setDateRangeType] = useState('month'); // 'today' | 'week' | 'month' | 'month_pick' | 'custom' | 'all'
  const [selectedMonth, setSelectedMonth] = useState(currentCairoMonth);
  const [compareMonth, setCompareMonth] = useState('prev'); // 'prev' | 'current' | 'none' | 'YYYY-MM'
  const [customFromDate, setCustomFromDate] = useState('');
  const [customToDate, setCustomToDate] = useState('');
  const [smartSearch, setSmartSearch] = useState('');
  const [debouncedSmartSearch, setDebouncedSmartSearch] = useState('');
  const [page, setPage] = useState(1);

  // نوافذ التفاصيل
  const [selectedOrderDetails, setSelectedOrderDetails] = useState(null);
  const [selectedEmpOrdersModal, setSelectedEmpOrdersModal] = useState(null);

  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    outstockGetBranches().then((res) => {
      if (res?.success && Array.isArray(res.branches)) setBranches(res.branches);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSmartSearch(smartSearch.trim());
      setPage(1);
    }, 280);
    return () => clearTimeout(t);
  }, [smartSearch]);

  useEffect(() => {
    if (!selectedOrderDetails && !selectedEmpOrdersModal) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (selectedOrderDetails) setSelectedOrderDetails(null);
        else if (selectedEmpOrdersModal) setSelectedEmpOrdersModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedOrderDetails, selectedEmpOrdersModal]);

  const computeDateBounds = useCallback(() => {
    if (dateRangeType === 'all' || dateRangeType === 'month_pick') return { fromDate: '', toDate: '' };
    const toCairoYmd = (d = new Date()) => {
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
      } catch {
        return d.toISOString().slice(0, 10);
      }
    };
    const todayStr = toCairoYmd(new Date());
    if (dateRangeType === 'today') return { fromDate: todayStr, toDate: todayStr };
    if (dateRangeType === 'week') {
      return { fromDate: toCairoYmd(new Date(Date.now() - 6 * 86400000)), toDate: todayStr };
    }
    if (dateRangeType === 'month') {
      return { fromDate: `${todayStr.slice(0, 7)}-01`, toDate: todayStr };
    }
    return { fromDate: customFromDate || '', toDate: customToDate || '' };
  }, [dateRangeType, customFromDate, customToDate]);

  const fetchSalesReport = useCallback(async (forceRefresh = false) => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    if (employees.length === 0 && orders.length === 0) setIsLoading(true);
    else setIsFetching(true);

    try {
      const { fromDate, toDate } = computeDateBounds();
      const res = await outstockGetOwnerEmployeeSales({
        branchId: selectedBranch,
        orderType: orderTypeFilter,
        statusFilter,
        smartSearch: debouncedSmartSearch,
        month: dateRangeType === 'month_pick' ? selectedMonth : (dateRangeType === 'all' ? 'all' : undefined),
        compareMonth,
        fromDate,
        toDate,
        page,
        pageSize: 50,
        signal: controller.signal
      }, forceRefresh);

      if (res?.aborted || seq !== reqSeqRef.current) return;

      if (res?.success) {
        setOverallStats(res.overallStats || {
          totalBooked: 0, totalAvailableOrders: 0, totalDelivered: 0,
          totalBookedItems: 0, totalAvailableItems: 0, totalDeliveredItems: 0,
          totalSales: 0, deliveredSales: 0, totalDeposits: 0,
          overallFulfillmentRate: 0, orderFulfillmentRate: 0, itemFulfillmentRate: 0
        });
        if (res.splitSummary) setSplitSummary(res.splitSummary);
        setEmployees(res.employees || []);
        setTop3BookedEmployees(Array.isArray(res.top3BookedEmployees) ? res.top3BookedEmployees : []);
        setComparison(res.comparison || null);
        setOrders(res.orders || []);
        setPagination(res.pagination || { page: 1, pageSize: 50, totalCount: 0, totalPages: 1 });
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر جلب تقارير مبيعات الموظفين'}`);
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        showToast?.(`❌ خطأ: ${err.message}`);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setIsLoading(false);
        setIsFetching(false);
      }
    }
  }, [
    selectedBranch, orderTypeFilter, statusFilter, debouncedSmartSearch,
    dateRangeType, selectedMonth, compareMonth,
    page, computeDateBounds, showToast
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchSalesReport(false);
    return () => abortRef.current?.abort();
  }, [fetchSalesReport]);

  const handleOpenEmployeeOrders = (emp) => {
    const matched = orders.filter((o) =>
      (emp.code && emp.code !== 'بدون كود' && o.order_receiver_code === emp.code) ||
      (o.order_receiver_name || o.responsible_pharmacist) === emp.name
    );
    setSelectedEmpOrdersModal({ ...emp, orders: matched });
  };

  const handleExportCSV = () => {
    if (employees.length === 0) {
      showToast?.('⚠️ لا توجد بيانات للتصدير في هذا التقرير');
      return;
    }
    const headers = [
      'كود الموظف', 'اسم الصيدلي', 'الفرع', 'الطلبات المسجلة', 'الطلبات المسلمة',
      'نسبة التسليم', 'إجمالي المبيعات', 'المبيعات المسلمة', 'متوسط قيمة الطلب', 'العربونات المحصلة'
    ];
    const rows = employees.map((e) => [
      `"${e.code || ''}"`,
      `"${String(e.name || '').replace(/"/g, '""')}"`,
      `"${e.branchName || ''}"`,
      e.totalOrders || 0,
      e.deliveredOrders || 0,
      `${e.fulfillmentRate ?? e.conversionRate ?? 0}%`,
      (e.totalSalesAmount || 0).toFixed(2),
      (e.deliveredSalesAmount || 0).toFixed(2),
      (e.avgOrderValue || 0).toFixed(2),
      (e.totalDepositAmount || 0).toFixed(2)
    ].join(','));
    const csv = `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `outstock-employee-sales-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    showToast?.('✅ تم تصدير تقرير مبيعات الموظفين بنجاح');
  };

  const getOrderItemsSummary = (ord) => {
    const list = Array.isArray(ord?.items) ? ord.items : [];
    if (list.length === 0) return { primaryName: 'بدون أصناف مسجلة', extraCount: 0 };
    const first = list[0]?.medicationName || list[0]?.medication_name || 'صنف دوائي';
    return { primaryName: first, extraCount: Math.max(0, list.length - 1) };
  };

  const renderOrderStatusBadge = (status) => {
    const s = String(status || '').toLowerCase();
    if (s === 'delivered') {
      return <span className="outstock-badge available">✅ تم التسليم للعميل</span>;
    }
    if (s === 'partially_delivered') {
      return <span className="outstock-badge partial">📦 تسليم جزئي</span>;
    }
    if (s === 'ready_for_pickup') {
      return <span className="outstock-badge available">🏪 تم التوفير (جاهز للاستلام)</span>;
    }
    if (s === 'partially_available') {
      return <span className="outstock-badge partial">✂️ تم التوفير جزئياً</span>;
    }
    if (s === 'in_preparation') {
      return <span className="outstock-badge partial">🚚 قيد التجهيز بالمشتريات</span>;
    }
    if (['all_unavailable', 'unavailable_in_market', 'unavailable'].includes(s)) {
      return <span className="outstock-badge unavailable">❌ غير متوفر (عجز سوقي)</span>;
    }
    if (['pending', 'pending_procurement'].includes(s)) {
      return <span className="outstock-badge pending">⏳ بانتظار رد المشتريات</span>;
    }
    if (['cancelled', 'returned', 'all_returned'].includes(s)) {
      return <span className="outstock-badge unavailable">🚫 ملغي / مرتجع</span>;
    }
    return <span className="outstock-badge pending">⏳ قيد المتابعة</span>;
  };

  const renderItemStatusBadge = (itemStatus) => {
    const st = String(itemStatus || '').toLowerCase();
    if (st === 'delivered') {
      return <span className="outstock-badge available" style={{ fontSize: '11px' }}>✅ تم التسليم</span>;
    }
    if (['available_by_procurement', 'available', 'ready_for_pickup'].includes(st)) {
      return <span className="outstock-badge available" style={{ fontSize: '11px' }}>✅ تم التوفير</span>;
    }
    if (['unavailable_in_market', 'unavailable'].includes(st)) {
      return <span className="outstock-badge unavailable" style={{ fontSize: '11px' }}>❌ غير متوفر (عجز سوقي)</span>;
    }
    if (st === 'in_preparation') {
      return <span className="outstock-badge partial" style={{ fontSize: '11px' }}>🚚 قيد التجهيز</span>;
    }
    if (st === 'cancelled_by_customer' || st === 'cancelled') {
      return <span className="outstock-badge unavailable" style={{ fontSize: '11px' }}>🚫 ملغي بطلب العميل</span>;
    }
    if (st === 'returned') {
      return <span className="outstock-badge unavailable" style={{ fontSize: '11px' }}>↩️ مرتجع</span>;
    }
    return <span className="outstock-badge pending" style={{ fontSize: '11px' }}>⏳ بانتظار المشتريات</span>;
  };

  const activePeriodLabel = dateRangeType === 'month_pick'
    ? formatYearMonthAr(selectedMonth)
    : dateRangeType === 'month'
    ? formatYearMonthAr(currentCairoMonth)
    : dateRangeType === 'today'
    ? 'اليوم'
    : dateRangeType === 'week'
    ? 'آخر 7 أيام'
    : dateRangeType === 'all'
    ? 'كافة الفترات'
    : `${customFromDate || '—'} إلى ${customToDate || '—'}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', direction: 'rtl' }}>
      {/* الترويسة الاحترافية العلوية + لوحة البحث الذكي والفلاتر */}
      <div
        className="outstock-card"
        style={{
          padding: 0,
          overflow: 'hidden',
          border: '1px solid #e2e8f0',
          boxShadow: '0 6px 20px -6px rgba(15, 23, 42, 0.08)'
        }}
      >
        {/* شريط الترويسة الداكن الموحد */}
        <div style={{
          background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 55%, #0f172a 100%)',
          color: '#ffffff',
          padding: '16px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px'
        }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Users size={20} style={{ color: '#a5b4fc' }} />
              <span>تقارير مبيعات الموظفين والحجوزات</span>
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#cbd5e1' }}>
              الفترة: <strong style={{ color: '#fff' }}>{activePeriodLabel}</strong>
              {comparison?.compareMonth ? ` • مقارنة بـ ${formatYearMonthAr(comparison.compareMonth)}` : ''}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="outstock-btn outstock-btn-secondary outstock-btn-sm"
              onClick={() => fetchSalesReport(true)}
              disabled={isFetching}
              style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', borderColor: 'rgba(255,255,255,0.25)' }}
            >
              <RefreshCw size={14} className={isFetching ? 'outstock-spin' : ''} />
              <span>{isFetching ? 'تحديث...' : 'تحديث'}</span>
            </button>
            <button
              type="button"
              className="outstock-btn outstock-btn-primary outstock-btn-sm"
              onClick={handleExportCSV}
              title="تصدير التقرير لملف Excel / CSV"
              style={{ background: '#10b981', borderColor: '#059669' }}
            >
              <FileSpreadsheet size={14} />
              <span>تصدير Excel</span>
            </button>
          </div>
        </div>

        {/* شريط البحث الذكي الشامل + الفلاتر المرتبة */}
        <div style={{ padding: '14px 18px', background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* البحث الذكي الشامل الموحد */}
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', right: '14px', top: '50%', transform: 'translateY(-50%)', color: '#4f46e5', pointerEvents: 'none' }} />
            <input
              type="text"
              className="outstock-input"
              placeholder="🔍 بحث ذكي شامل: ابحث باسم الصيدلي أو الكود، رقم الطلب، اسم العميل أو الهاتف، أو اسم الدواء..."
              value={smartSearch}
              onChange={(e) => setSmartSearch(e.target.value)}
              style={{
                width: '100%',
                paddingRight: '40px',
                paddingLeft: smartSearch ? '36px' : '14px',
                height: '44px',
                fontSize: '13.5px',
                fontWeight: 600,
                background: '#ffffff',
                border: '1.5px solid #c7d2fe',
                borderRadius: '12px',
                boxShadow: '0 2px 6px rgba(79, 70, 229, 0.06)'
              }}
            />
            {smartSearch && (
              <button
                type="button"
                onClick={() => setSmartSearch('')}
                aria-label="مسح البحث"
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: '#e2e8f0',
                  border: 'none',
                  borderRadius: '99px',
                  width: '24px',
                  height: '24px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: '#475569'
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          {/* شبكة الفلاتر النظيفة */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', alignItems: 'end' }}>
            <div>
              <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>🎯 نوع الطلب</label>
              <select className="outstock-select" value={orderTypeFilter} onChange={(e) => { setOrderTypeFilter(e.target.value); setPage(1); }} style={{ background: '#fff', fontWeight: 800 }}>
                <option value="customer">👤 طلبات العملاء فقط ({splitSummary.customer.orders} طلب • {splitSummary.customer.items} صنف)</option>
                <option value="branch">📦 عجز الفروع فقط ({splitSummary.branch.orders} طلب • {splitSummary.branch.items} صنف)</option>
                <option value="all">🌐 الكل معاً ({splitSummary.customer.orders + splitSummary.branch.orders} طلب)</option>
              </select>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>🏥 الفرع</label>
              <select className="outstock-select" value={selectedBranch} onChange={(e) => { setSelectedBranch(e.target.value); setPage(1); }} style={{ background: '#fff' }}>
                <option value="all">جميع الفروع ({branches.length})</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>📌 حالة الطلب</label>
              <select className="outstock-select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }} style={{ background: '#fff' }}>
                <option value="all">كافة الحالات</option>
                <option value="delivered">✅ الطلبات المسلمة للعميل</option>
                <option value="ready_for_pickup">🏪 تم التوفير (جاهز للاستلام)</option>
                <option value="in_preparation">🚚 قيد التجهيز بالمشتريات</option>
                <option value="pending_procurement">⏳ بانتظار رد المشتريات فقط</option>
                <option value="unavailable">❌ غير متوفر (عجز سوقي)</option>
                <option value="pending">📋 كافة الطلبات غير المسلمة</option>
                <option value="cancelled">🚫 الملغاة / المرتجعة</option>
              </select>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>📅 الفترة الزمنية</label>
              <select className="outstock-select" value={dateRangeType} onChange={(e) => { setDateRangeType(e.target.value); setPage(1); }} style={{ background: '#fff' }}>
                <option value="month">هذا الشهر</option>
                <option value="month_pick">تحديد شهر معين 📅</option>
                <option value="today">اليوم</option>
                <option value="week">آخر 7 أيام</option>
                <option value="custom">نطاق تاريخ مخصص</option>
                <option value="all">كل الأوقات</option>
              </select>
            </div>

            {dateRangeType === 'month_pick' && (
              <div>
                <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>🗓️ الشهر المحدد</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <button
                    type="button"
                    className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                    onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, -1)); setPage(1); }}
                    style={{ padding: '7px 9px', background: '#fff' }}
                  >
                    <ChevronRight size={14} />
                  </button>
                  <select className="outstock-select" value={selectedMonth} onChange={(e) => { setSelectedMonth(e.target.value); setPage(1); }} style={{ flex: 1, background: '#fff' }}>
                    {monthOptions.map((m) => <option key={m.value} value={m.value}>{m.label} ({m.value})</option>)}
                  </select>
                  <button
                    type="button"
                    className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                    onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, 1)); setPage(1); }}
                    disabled={selectedMonth >= currentCairoMonth}
                    style={{ padding: '7px 9px', background: '#fff' }}
                  >
                    <ChevronLeft size={14} />
                  </button>
                </div>
              </div>
            )}

            {dateRangeType === 'custom' && (
              <>
                <div>
                  <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>من تاريخ</label>
                  <input type="date" className="outstock-input" value={customFromDate} onChange={(e) => { setCustomFromDate(e.target.value); setPage(1); }} style={{ background: '#fff' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>إلى تاريخ</label>
                  <input type="date" className="outstock-input" value={customToDate} onChange={(e) => { setCustomToDate(e.target.value); setPage(1); }} style={{ background: '#fff' }} />
                </div>
              </>
            )}

            <div>
              <label style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, display: 'block', marginBottom: '4px' }}>📡 رادار المقارنة بالشهر</label>
              <select className="outstock-select" value={compareMonth} onChange={(e) => setCompareMonth(e.target.value)} style={{ background: '#fff' }}>
                <option value="prev">الشهر السابق للفترة المختارة</option>
                <option value="current">الشهر الحالي ({formatYearMonthAr(currentCairoMonth)})</option>
                <option value="none">إخفاء المقارنة</option>
                {monthOptions.map((m) => <option key={`cmp_${m.value}`} value={m.value}>مقارنة بـ {m.label}</option>)}
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* بطاقات الفصل السريع: طلبات وأصناف العملاء مقابل طلبات وأصناف عجز الفرع */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
        {ORDER_TYPE_FILTER_PILLS.filter(p => p.id !== 'all').map((pill) => {
          const isCust = pill.id === 'customer';
          const info = isCust ? splitSummary.customer : splitSummary.branch;
          const active = orderTypeFilter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              onClick={() => { setOrderTypeFilter(active ? 'all' : pill.id); setPage(1); }}
              style={{
                textAlign: 'right',
                cursor: 'pointer',
                background: active ? (isCust ? '#f0f9ff' : '#fffbeb') : '#ffffff',
                border: active ? `2px solid ${isCust ? '#0284c7' : '#d97706'}` : '1px solid #e2e8f0',
                borderRight: `4px solid ${isCust ? '#0284c7' : '#d97706'}`,
                borderRadius: '12px',
                padding: '10px 14px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <div>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: isCust ? '#0369a1' : '#92400e' }}>{pill.label}</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a', marginTop: '2px' }}>
                  {info.orders} طلب <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#475569' }}>• {info.items} صنف</span>
                </div>
              </div>
              <span style={{ fontSize: '11px', fontWeight: 800, color: active ? '#15803d' : '#64748b' }}>
                {active ? '✓ نشط' : 'اضغط للفلترة'}
              </span>
            </button>
          );
        })}
      </div>

      {/* بانر أبطال الحجز: أعلى 3 موظفين في حجز طلبات العملاء ومتابعة تسليمها (مربوط بالمتوفر + الطلبات والأصناف معاً) */}
      {top3BookedEmployees.length > 0 && (
        <div
          className="outstock-card"
          style={{
            padding: '16px',
            background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 35%, #f8fafc 100%)',
            border: '1.5px solid #fcd34d',
            borderRadius: '16px',
            boxShadow: '0 6px 18px -6px rgba(217, 119, 6, 0.16)'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
            <div>
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 900, color: '#78350f', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Award size={19} style={{ color: '#d97706' }} />
                <span>أعلى 3 موظفين في حجز طلبات العملاء ومتابعة تسليمها</span>
              </h4>
              <div style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 700, marginTop: '2px' }}>
                يُقاس الإنجاز الفعلي بنسبة تسليم الطلبات والأصناف التي تم توافرها من المشتريات (وليس المرسلة فقط)
              </div>
            </div>
            <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#92400e', background: '#fef3c7', padding: '3px 10px', borderRadius: '99px', border: '1px solid #fde68a' }}>
              {activePeriodLabel}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
            {top3BookedEmployees.map((emp, idx) => {
              const medalCfg = idx === 0
                ? { icon: '🥇', title: 'المركز الأول', border: '#f59e0b', bg: 'linear-gradient(135deg, #ffffff 0%, #fef3c7 100%)', pillBg: '#fef3c7', pillColor: '#92400e', barColor: '#d97706' }
                : idx === 1
                ? { icon: '🥈', title: 'المركز الثاني', border: '#94a3b8', bg: 'linear-gradient(135deg, #ffffff 0%, #f1f5f9 100%)', pillBg: '#f1f5f9', pillColor: '#334155', barColor: '#475569' }
                : { icon: '🥉', title: 'المركز الثالث', border: '#fb923c', bg: 'linear-gradient(135deg, #ffffff 0%, #ffedd5 100%)', pillBg: '#ffedd5', pillColor: '#9a3412', barColor: '#ea580c' };

              const sentOrd = emp.sentToProcurementOrders || emp.totalOrders || 0;
              const availOrd = emp.availableOrders ?? 0;
              const delOrd = emp.deliveredOrders || 0;
              const ordRate = emp.orderDeliveryRate ?? (availOrd > 0 ? Math.min(100, Math.round((delOrd / availOrd) * 100)) : 0);

              const bookedItm = emp.bookedItems ?? 0;
              const availItm = emp.availableItems ?? 0;
              const delItm = emp.deliveredItems ?? 0;
              const itmRate = emp.itemDeliveryRate ?? (availItm > 0 ? Math.min(100, Math.round((delItm / availItm) * 100)) : 0);

              return (
                <div
                  key={`top3_${emp.code}_${emp.name}_${idx}`}
                  onClick={() => setSmartSearch(emp.code && emp.code !== 'بدون كود' ? emp.code : emp.name)}
                  title="اضغط لعرض حجوزات هذا الصيدلي"
                  style={{
                    background: medalCfg.bg,
                    border: `1.5px solid ${medalCfg.border}`,
                    borderRadius: '14px',
                    padding: '13px 15px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    boxShadow: '0 3px 10px rgba(15, 23, 42, 0.05)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '12px', fontWeight: 900, background: medalCfg.pillBg, color: medalCfg.pillColor, padding: '2px 9px', borderRadius: '99px' }}>
                      {medalCfg.icon} {medalCfg.title}
                    </span>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#15803d', background: '#dcfce7', padding: '2px 7px', borderRadius: '99px' }}>
                        أصناف {itmRate}%
                      </span>
                      <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#0369a1', background: '#e0f2fe', padding: '2px 7px', borderRadius: '99px' }}>
                        طلبات {ordRate}%
                      </span>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontWeight: 900, fontSize: '14px', color: '#0f172a', lineHeight: 1.35 }}>
                      {emp.name}
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                      {emp.branchName} • كود: {emp.code}
                    </div>
                  </div>

                  {/* تسليم الأصناف والطلبات المرتبطة بما تم توافره */}
                  <div style={{ background: 'rgba(255,255,255,0.9)', borderRadius: '10px', padding: '8px 10px', border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    <div>
                      <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#1e293b', display: 'flex', justifyContent: 'space-between', gap: '4px', flexWrap: 'wrap' }}>
                        <span>
                          💊 تسليم <strong style={{ color: '#15803d', fontSize: '13.5px' }}>{delItm}</strong> صنف من أصل{' '}
                          <strong style={{ color: '#0369a1', fontSize: '13.5px' }}>{availItm}</strong> صنف متوفر
                        </span>
                        <span style={{ fontSize: '10.5px', color: '#64748b' }}>({bookedItm} محجوز)</span>
                      </div>
                      <div style={{ height: '5px', background: '#e2e8f0', borderRadius: '99px', overflow: 'hidden', marginTop: '4px' }}>
                        <div style={{ width: `${Math.min(100, itmRate)}%`, height: '100%', background: '#16a34a' }} />
                      </div>
                    </div>

                    <div style={{ borderTop: '1px dashed #e2e8f0', paddingTop: '6px' }}>
                      <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#1e293b', display: 'flex', justifyContent: 'space-between', gap: '4px', flexWrap: 'wrap' }}>
                        <span>
                          🧾 تسليم <strong style={{ color: '#15803d', fontSize: '13.5px' }}>{delOrd}</strong> طلب من أصل{' '}
                          <strong style={{ color: '#1d4ed8', fontSize: '13.5px' }}>{availOrd}</strong> طلب متوفر
                        </span>
                        <span style={{ fontSize: '10.5px', color: '#64748b' }}>({sentOrd} مرسل)</span>
                      </div>
                      <div style={{ height: '5px', background: '#e2e8f0', borderRadius: '99px', overflow: 'hidden', marginTop: '4px' }}>
                        <div style={{ width: `${Math.min(100, ordRate)}%`, height: '100%', background: medalCfg.barColor }} />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* بطاقات الأداء الإجمالي (4 بطاقات متناسقة بدون عمولات مصطنعة) */}
      <div className="outstock-stats-grid" style={{ opacity: isFetching ? 0.7 : 1, transition: 'opacity 0.2s ease' }}>
        <div className="outstock-stat-card" style={{ borderRight: '4px solid #2563eb' }}>
          <div className="outstock-stat-icon" style={{ background: '#eff6ff', color: '#2563eb' }}><ShoppingBag size={20} /></div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">إجمالي المحجوز (طلبات / أصناف)</span>
            <strong className="outstock-stat-value">{overallStats.totalBooked} طلب • {overallStats.totalBookedItems || 0} صنف</strong>
            {comparison && <div style={{ marginTop: '4px' }}>{renderDeltaPill(comparison.deltas.bookedDelta)}</div>}
          </div>
        </div>

        <div className="outstock-stat-card" style={{ borderRight: '4px solid #16a34a' }}>
          <div className="outstock-stat-icon" style={{ background: '#dcfce7', color: '#16a34a' }}><CheckCircle2 size={20} /></div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">المسلّم من المتوفر (طلبات + أصناف)</span>
            <strong className="outstock-stat-value" style={{ color: '#15803d' }}>
              {overallStats.totalDelivered}/{overallStats.totalAvailableOrders || 0} طلب • {overallStats.totalDeliveredItems || 0}/{overallStats.totalAvailableItems || 0} صنف ({overallStats.overallFulfillmentRate}%)
            </strong>
            {comparison && <div style={{ marginTop: '4px' }}>{renderDeltaPill(comparison.deltas.deliveredDelta)}</div>}
          </div>
        </div>

        <div className="outstock-stat-card" style={{ borderRight: '4px solid #059669' }}>
          <div className="outstock-stat-icon" style={{ background: '#ecfdf5', color: '#059669' }}><DollarSign size={20} /></div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">إجمالي قيمة المبيعات</span>
            <strong className="outstock-stat-value" style={{ color: '#047857' }}>
              {(overallStats.totalSales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
            </strong>
            {comparison && (
              <div style={{ marginTop: '4px' }}>
                {renderDeltaPill(comparison.deltas.salesPct !== null ? comparison.deltas.salesPct : comparison.deltas.salesDelta, { suffix: comparison.deltas.salesPct !== null ? '%' : ' ج.م' })}
              </div>
            )}
          </div>
        </div>

        <div className="outstock-stat-card" style={{ borderRight: '4px solid #0284c7' }}>
          <div className="outstock-stat-icon" style={{ background: '#f0f9ff', color: '#0284c7' }}><Wallet size={20} /></div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">المبيعات المسلمة والعربونات</span>
            <strong className="outstock-stat-value" style={{ color: '#0369a1' }}>
              {(overallStats.deliveredSales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
            </strong>
            <span style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 700 }}>
              عربونات محصلة: {(overallStats.totalDeposits || 0).toLocaleString('ar-EG', { minimumFractionDigits: 0 })} ج.م
            </span>
          </div>
        </div>
      </div>

      {/* رادار مقارنة مبيعات الموظفين */}
      {comparison && comparison.compareOverallStats && (
        <div className="outstock-card" style={{ padding: '14px 16px', background: 'linear-gradient(135deg, #f8fafc 0%, #eef2ff 100%)', border: '1px solid #c7d2fe' }}>
          <h4 style={{ margin: '0 0 10px', fontSize: '14px', fontWeight: 800, color: '#1e1b4b', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <GitCompare size={16} style={{ color: '#4f46e5' }} />
            <span>رادار مقارنة مبيعات الموظفين: {activePeriodLabel} مقابل {formatYearMonthAr(comparison.compareMonth)}</span>
          </h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px' }}>
            <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الطلبات المسجلة</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                <strong>{overallStats.totalBooked} <span style={{ fontSize: '11px', color: '#94a3b8' }}>(كان {comparison.compareOverallStats.totalBooked})</span></strong>
                {renderDeltaPill(comparison.deltas.bookedDelta)}
              </div>
            </div>
            <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>الطلبات المسلمة</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                <strong>{overallStats.totalDelivered} <span style={{ fontSize: '11px', color: '#94a3b8' }}>(كان {comparison.compareOverallStats.totalDelivered})</span></strong>
                {renderDeltaPill(comparison.deltas.deliveredDelta)}
              </div>
            </div>
            <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>نسبة إتمام التسليم</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                <strong>{overallStats.overallFulfillmentRate}% <span style={{ fontSize: '11px', color: '#94a3b8' }}>(كان {comparison.compareOverallStats.overallFulfillmentRate}%)</span></strong>
                {renderDeltaPill(comparison.deltas.fulfillmentDelta, { suffix: '%' })}
              </div>
            </div>
            <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', color: '#64748b' }}>قيمة المبيعات</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                <strong>{(overallStats.totalSales || 0).toFixed(0)} ج.م</strong>
                {renderDeltaPill(comparison.deltas.salesPct ?? comparison.deltas.salesDelta, { suffix: comparison.deltas.salesPct !== null ? '%' : ' ج.م' })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* مؤشر أداء الصيادلة (متجاوب بجدول لسطح المكتب وبطاقات للجوال) */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <h4 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <UserCheck size={17} style={{ color: '#059669' }} />
          <span>مؤشر أداء الصيادلة ({employees.length} موظف)</span>
        </h4>
        {isLoading ? (
          <div style={{ textAlign: 'center', padding: '28px', color: '#64748b' }}>
            <RefreshCw size={24} className="outstock-spin" />
            <p>جاري تحميل بيانات الصيادلة...</p>
          </div>
        ) : employees.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '24px', color: '#64748b' }}>لا توجد حجوزات أو مبيعات مطابقة للفلاتر</div>
        ) : (
          <>
            <div className="outstock-desktop-only outstock-table-wrap">
              <table className="outstock-table" style={{ minWidth: '720px' }}>
                <thead>
                  <tr>
                    <th>الصيدلي / الكود</th>
                    <th>الفرع</th>
                    <th>الطلبات (مسلّم / متوفر)</th>
                    <th>الأصناف (مسلّم / متوفر)</th>
                    <th>نسبة تسليم المتوفر</th>
                    <th>مبيعات مسلّمة</th>
                    <th>العربونات</th>
                    <th style={{ textAlign: 'center' }}>الطلبات</th>
                  </tr>
                </thead>
                <tbody>
                  {employees.map((emp, idx) => {
                    const rate = emp.itemDeliveryRate ?? emp.fulfillmentRate ?? emp.conversionRate ?? 0;
                    return (
                      <tr key={`${emp.code}_${emp.name}_${idx}`}>
                        <td>
                          <strong style={{ color: '#0f172a' }}>{emp.name}</strong>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>كود: {emp.code}</div>
                        </td>
                        <td>{emp.branchName}</td>
                        <td>
                          <strong style={{ color: '#15803d' }}>{emp.deliveredOrders}</strong>
                          {' / '}
                          <span style={{ color: '#1d4ed8', fontWeight: 700 }}>{emp.availableOrders ?? emp.totalOrders}</span>
                          <div style={{ fontSize: '10.5px', color: '#64748b' }}>من {emp.totalOrders} محجوز</div>
                        </td>
                        <td>
                          <strong style={{ color: '#15803d' }}>{emp.deliveredItems ?? 0}</strong>
                          {' / '}
                          <span style={{ color: '#0369a1', fontWeight: 700 }}>{emp.availableItems ?? 0}</span>
                          <div style={{ fontSize: '10.5px', color: '#64748b' }}>من {emp.bookedItems ?? 0} محجوز</div>
                        </td>
                        <td>
                          <span className={`outstock-badge ${rate >= 75 ? 'available' : rate >= 45 ? 'pending' : 'unavailable'}`}>
                            {rate}%
                          </span>
                        </td>
                        <td style={{ fontWeight: 800, color: '#047857' }}>{(emp.deliveredSalesAmount || 0).toFixed(2)} ج.م</td>
                        <td style={{ fontWeight: 700, color: '#0284c7' }}>{(emp.totalDepositAmount || 0).toFixed(2)} ج.م</td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                            onClick={() => handleOpenEmployeeOrders(emp)}
                            title="عرض طلبات هذا الصيدلي"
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

            <div className="outstock-mobile-only outstock-mobile-card-list">
              {employees.map((emp, idx) => {
                const rate = emp.fulfillmentRate ?? emp.conversionRate ?? 0;
                return (
                  <div key={`mob_emp_${emp.code}_${emp.name}_${idx}`} className="outstock-mobile-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div>
                        <strong style={{ color: '#0f172a', fontSize: '13.5px' }}>{emp.name}</strong>
                        <div style={{ fontSize: '11.5px', color: '#64748b' }}>{emp.branchName} • كود: {emp.code}</div>
                      </div>
                      <button
                        type="button"
                        className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                        onClick={() => handleOpenEmployeeOrders(emp)}
                        style={{ padding: '5px 8px', flexShrink: 0 }}
                        aria-label="عرض طلبات الصيدلي"
                      >
                        <Eye size={14} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', fontSize: '12px' }}>
                      <span className={`outstock-badge ${rate >= 75 ? 'available' : rate >= 45 ? 'pending' : 'unavailable'}`}>
                        أصناف: {emp.deliveredItems ?? 0}/{emp.availableItems ?? 0} • طلبات: {emp.deliveredOrders}/{emp.availableOrders ?? emp.totalOrders} ({rate}%)
                      </span>
                      <strong style={{ color: '#047857' }}>مسلّم: {(emp.deliveredSalesAmount || 0).toFixed(0)} ج.م</strong>
                      <span style={{ color: '#0284c7', fontWeight: 700 }}>عربون: {(emp.totalDepositAmount || 0).toFixed(0)} ج.م</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* السجل التفصيلي المدمج (رقم الطلب | اسم الصنف | اسم الصيدلي الحاجز | زر أيقوني للتفاصيل الكاملة) */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <div className="outstock-card-header" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>
            📋 السجل التفصيلي للحجوزات والمبيعات ({pagination.totalCount} طلب)
          </h4>
          {pagination.totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button
                type="button"
                className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronRight size={14} /> السابق
              </button>
              <span style={{ fontSize: '12px', fontWeight: 700 }}>
                صفحة {page} من {pagination.totalPages}
              </span>
              <button
                type="button"
                className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                التالي <ChevronLeft size={14} />
              </button>
            </div>
          )}
        </div>

        {orders.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '24px', color: '#64748b' }}>لا توجد طلبات مسجلة ضمن هذا النطاق</div>
        ) : (
          <>
            {/* عرض سطح المكتب المدمج بدون تداخل الأعمدة */}
            <div className="outstock-desktop-only outstock-table-wrap">
              <table className="outstock-table" style={{ minWidth: '740px', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ minWidth: '175px' }}>رقم الطلب</th>
                    <th style={{ minWidth: '250px' }}>اسم الصنف</th>
                    <th style={{ minWidth: '200px' }}>اسم الصيدلي الحاجز</th>
                    <th style={{ width: '74px', textAlign: 'center' }}>التفاصيل</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((ord) => {
                    const { primaryName, extraCount } = getOrderItemsSummary(ord);
                    const otMeta = getOutstockOrderTypeMeta(ord.order_type);
                    return (
                      <tr key={ord.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <strong style={{ color: '#0369a1', fontSize: '12.5px' }}>#{ord.order_number}</strong>
                          <div style={{ marginTop: '3px' }}>
                            <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '6px', background: otMeta.bg, color: otMeta.color, border: `1px solid ${otMeta.border}` }}>
                              {otMeta.badgeLabel}
                            </span>
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                            {formatCairoShortDateTime(ord.created_at)}
                          </div>
                        </td>
                        <td style={{ maxWidth: '300px' }}>
                          <div style={{
                            fontWeight: 800,
                            color: '#0f172a',
                            fontSize: '13px',
                            lineHeight: 1.4,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            overflowWrap: 'anywhere'
                          }}>
                            {primaryName}
                          </div>
                          {extraCount > 0 && (
                            <span style={{ fontSize: '11px', color: '#4f46e5', fontWeight: 700 }}>
                              +{extraCount} أصناف أخرى بالطلب
                            </span>
                          )}
                        </td>
                        <td>
                          <strong style={{ color: '#1e293b', fontSize: '12.5px', display: 'block', marginBottom: '3px' }}>
                            {ord.order_receiver_name || ord.responsible_pharmacist || 'صيدلي الفرع'}
                          </strong>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                            <span className="outstock-badge ready" style={{ fontSize: '10.5px', padding: '1px 6px' }}>
                              <Building2 size={10} /> {ord.branch_name || 'الفرع'}
                            </span>
                            {renderOrderStatusBadge(ord.order_status)}
                          </div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setSelectedOrderDetails(ord)}
                            title="عرض كامل تفاصيل الطلب والعميل والأصناف والمبالغ"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: '34px',
                              height: '34px',
                              borderRadius: '9px',
                              background: '#eef2ff',
                              color: '#4338ca',
                              border: '1px solid #c7d2fe',
                              cursor: 'pointer'
                            }}
                          >
                            <Eye size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* عرض البطاقات للجوال */}
            <div className="outstock-mobile-only outstock-mobile-card-list">
              {orders.map((ord) => {
                const { primaryName, extraCount } = getOrderItemsSummary(ord);
                const otMeta = getOutstockOrderTypeMeta(ord.order_type);
                return (
                  <div key={`mob_ord_${ord.id}`} className="outstock-mobile-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                          <strong style={{ color: '#0369a1', fontSize: '13px', overflowWrap: 'anywhere' }}>#{ord.order_number}</strong>
                          <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '6px', background: otMeta.bg, color: otMeta.color, border: `1px solid ${otMeta.border}` }}>
                            {otMeta.badgeLabel}
                          </span>
                        </div>
                        <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#0f172a', marginTop: '3px', overflowWrap: 'anywhere' }}>
                          {primaryName}
                          {extraCount > 0 && <span style={{ color: '#4f46e5', fontSize: '11.5px' }}> (+{extraCount} آخر)</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedOrderDetails(ord)}
                        style={{ padding: '6px 9px', borderRadius: '9px', background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe', cursor: 'pointer', flexShrink: 0 }}
                        aria-label="تفاصيل الطلب"
                      >
                        <Eye size={15} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', fontSize: '12px' }}>
                      <span style={{ fontWeight: 700, color: '#334155' }}>
                        👤 الحاجز: {ord.order_receiver_name || ord.responsible_pharmacist || 'صيدلي الفرع'}
                      </span>
                      {renderOrderStatusBadge(ord.order_status)}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* نافذة كشف طلبات موظف محدد */}
      {selectedEmpOrdersModal && (
        <div className="outstock-modal-backdrop" onClick={() => setSelectedEmpOrdersModal(null)}>
          <div className="outstock-modal-panel modal-xl" onClick={(e) => e.stopPropagation()}>
            <div className="outstock-modal-drag-handle" />
            <div className="outstock-modal-header">
              <h3>
                📋 كشف طلبات الصيدلي: {selectedEmpOrdersModal.name} ({selectedEmpOrdersModal.orders?.length || 0} طلب بالصفحة الحالية)
              </h3>
              <button type="button" className="outstock-modal-close" onClick={() => setSelectedEmpOrdersModal(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="outstock-modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {(selectedEmpOrdersModal.orders || []).length === 0 ? (
                <p style={{ textAlign: 'center', color: '#64748b' }}>لا توجد طلبات لهذا الصيدلي في هذه الصفحة من السجل</p>
              ) : (
                selectedEmpOrdersModal.orders.map((ord) => (
                  <div
                    key={ord.id}
                    onClick={() => setSelectedOrderDetails(ord)}
                    style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px 12px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}
                  >
                    <div>
                      <strong style={{ color: '#0369a1' }}>#{ord.order_number}</strong>
                      <div style={{ fontSize: '12px', color: '#334155' }}>{getOrderItemsSummary(ord).primaryName}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {renderOrderStatusBadge(ord.order_status)}
                      <strong>{parseFloat(ord.net_amount ?? ord.total_amount ?? 0).toFixed(2)} ج.م</strong>
                      <Eye size={15} color="#4f46e5" />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* نافذة تفاصيل الطلب الكاملة عند الضغط على الزر الأيقوني */}
      {selectedOrderDetails && (
        <div className="outstock-modal-backdrop" onClick={() => setSelectedOrderDetails(null)}>
          <div className="outstock-modal-panel modal-xl" onClick={(e) => e.stopPropagation()}>
            <div className="outstock-modal-drag-handle" />
            <div className="outstock-modal-header" style={{ background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 100%)', color: '#fff' }}>
              <div>
                <h3 style={{ margin: 0, color: '#fff' }}>🔍 التفاصيل الكاملة للطلب #{selectedOrderDetails.order_number}</h3>
                <span style={{ fontSize: '11.5px', color: '#c7d2fe' }}>
                  {selectedOrderDetails.branch_name || 'الفرع'} • {formatCairoShortDateTime(selectedOrderDetails.created_at)}
                </span>
              </div>
              <button type="button" className="outstock-modal-close" onClick={() => setSelectedOrderDetails(null)} style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}>
                <X size={18} />
              </button>
            </div>
            <div className="outstock-modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '12.5px' }}>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>الصيدلي الحاجز</span>
                  <strong>{selectedOrderDetails.order_receiver_name || selectedOrderDetails.responsible_pharmacist || '—'}</strong>
                </div>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>الصيدلي المسلم</span>
                  <strong>{selectedOrderDetails.delivered_by_name || '—'}</strong>
                </div>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>العميل</span>
                  <strong>{selectedOrderDetails.customer_name || 'عميل نقدي'}</strong>
                  {selectedOrderDetails.customer_phone && <div style={{ fontSize: '11px', color: '#64748b' }}>{selectedOrderDetails.customer_phone}</div>}
                </div>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>صافي المبلغ / العربون / المتبقي</span>
                  <strong>
                    {parseFloat(selectedOrderDetails.net_amount ?? selectedOrderDetails.total_amount ?? 0).toFixed(2)} ج.م
                    {' '}
                    (<span style={{ color: '#0284c7' }}>{parseFloat(selectedOrderDetails.paid_amount || 0).toFixed(2)}</span> / <span style={{ color: '#d97706' }}>{parseFloat(selectedOrderDetails.remaining_amount || 0).toFixed(2)}</span>)
                  </strong>
                </div>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>وقت الحجز / وقت التسليم</span>
                  <strong>{formatCairoShortDateTime(selectedOrderDetails.created_at)}</strong>
                  <div style={{ fontSize: '11px', color: '#15803d' }}>تسليم: {formatCairoShortDateTime(selectedOrderDetails.delivered_at)}</div>
                </div>
                <div>
                  <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>حالة الطلب</span>
                  <div style={{ marginTop: '2px' }}>{renderOrderStatusBadge(selectedOrderDetails.order_status)}</div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Package size={16} color="#4f46e5" />
                  <span>الأصناف داخل الطلب وأوقات ردود المشتريات ({(selectedOrderDetails.items || []).length}):</span>
                </h4>
                {(selectedOrderDetails.items || []).map((it, idx) => {
                  const otMeta = getOutstockOrderTypeMeta(selectedOrderDetails.order_type);
                  const itMeta = getOutstockItemTypeMeta(it.itemType || 'medication');
                  return (
                  <div key={it.id || idx} style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px 12px', background: '#fff' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
                      <div>
                        <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{it.medicationName || it.medication_name}</strong>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '4px' }}>
                          <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '6px', background: otMeta.bg, color: otMeta.color, border: `1px solid ${otMeta.border}` }}>
                            {otMeta.itemBadgeLabel}
                          </span>
                          <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '6px', background: itMeta.bg, color: itMeta.darkText, border: `1px solid ${itMeta.border}` }}>
                            {itMeta.badgeLabel}
                          </span>
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '3px' }}>
                          الكمية: <strong>{it.quantity} {it.unitType === 'strip' ? 'شريط' : 'علبة'}</strong>
                          {' • '} الإجمالي: <strong>{parseFloat(it.totalPrice ?? ((it.unitPrice || 0) * (it.quantity || 1))).toFixed(2)} ج.م</strong>
                          {it.procurementRepliedBy ? ` • رد المشتريات: ${it.procurementRepliedBy}` : ''}
                        </div>
                      </div>
                      {renderItemStatusBadge(it.itemStatus)}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '6px', fontSize: '11px', color: '#475569', background: '#f8fafc', padding: '6px 9px', borderRadius: '8px' }}>
                      <span>📤 إرسال: <strong>{formatCairoShortDateTime(it.sentToProcurementAt)}</strong></span>
                      <span style={{ color: '#0369a1' }}><Truck size={11} style={{ verticalAlign: 'middle' }} /> تجهيز: <strong>{it.inPreparationAt ? formatCairoShortDateTime(it.inPreparationAt) : (it.finalDecisionAt ? '⚡ حسم مباشر' : '—')}</strong></span>
                      <span style={{ color: '#15803d' }}>⚖️ الحسم: <strong>{it.finalDecisionAt ? formatCairoShortDateTime(it.finalDecisionAt) : 'بانتظار الحسم'}</strong></span>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>
            <div className="outstock-modal-footer">
              <button type="button" className="outstock-btn outstock-btn-secondary" onClick={() => setSelectedOrderDetails(null)}>إغلاق</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
