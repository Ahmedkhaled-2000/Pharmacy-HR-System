import React, { useState, useEffect, useRef } from 'react';
import {
  PackageCheck,
  AlertTriangle,
  Clock,
  Building2,
  FileSpreadsheet,
  Printer,
  Calendar,
  RefreshCw,
  ArrowUpRight,
  ArrowDownRight,
  CreditCard,
  ShieldCheck,
  Eye,
  X,
  Search,
  ChevronRight,
  ChevronLeft,
  Package,
  Truck,
  CheckCircle,
  CheckCircle2,
  BarChart3
} from 'lucide-react';
import {
  outstockGetFinancialReports,
  outstockGetBranches,
  outstockGetBranchFinancialOrders
} from '../../../utils/outstockApiClient';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  monthToRangeDates,
  formatCairoShortDateTime
} from '../../../utils/outstockDateUtils';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { getOutstockOrderTypeMeta } from '../../../utils/outstockOrderTypeHelper';

/**
 * OwnerFinancialReportsTab.jsx
 * شاشة المالك: متابعة التقارير المالية المركزية لمنظومة النواقص والمبيعات
 * - متابعة مبيعات الطلبات المسلمة والتحصيل اليومي
 * - متابعة العربونات المحصلة مسبقاً للطلبات النشطة
 * - متابعة الطلبات قيد التوفير والمتبقي للتحصيل
 * - رادار خسارة مبالغ الأصناف غير المتوفرة ونواقص السوق
 * - مصفوفة أداء الفروع وسجل التحصيلات اللحظية
 */
export default function OwnerFinancialReportsTab({ showToast = alert }) {
  const [branches, setBranches] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('customer'); // 'customer' | 'branch' | 'all'
  const [dateRangeType, setDateRangeType] = useState('month'); // 'today' | 'week' | 'month' | 'month_pick' | 'custom'
  const [selectedMonth, setSelectedMonth] = useState(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).slice(0, 7);
    } catch {
      return new Date().toISOString().slice(0, 7);
    }
  });
  const [customFromDate, setCustomFromDate] = useState('');
  const [customToDate, setCustomToDate] = useState('');

  const [reportData, setReportData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);

  // نافذة تفاصيل طلبات الفرع + أزمنة ردود المشتريات لكل صنف بالطلب
  const [branchOrdersModal, setBranchOrdersModal] = useState(null); // { branch_id, branch_name }
  const [branchOrders, setBranchOrders] = useState([]);
  const [branchOrdersLoading, setBranchOrdersLoading] = useState(false);
  const [branchOrdersStatus, setBranchOrdersStatus] = useState('all');
  const [branchOrdersOrderType, setBranchOrdersOrderType] = useState('customer');
  const [branchOrdersSearch, setBranchOrdersSearch] = useState('');
  const [branchOrdersPage, setBranchOrdersPage] = useState(1);
  const [branchOrdersPagination, setBranchOrdersPagination] = useState({ page: 1, pageSize: 30, totalCount: 0, totalPages: 1 });
  const [selectedBranchOrder, setSelectedBranchOrder] = useState(null);

  const reportAbortRef = useRef(null);
  const reportSeqRef = useRef(0);
  const branchOrdersAbortRef = useRef(null);
  const branchOrdersSeqRef = useRef(0);

  // جلب قائمة الفروع
  useEffect(() => {
    outstockGetBranches().then((res) => {
      if (res?.success && Array.isArray(res.branches)) {
        setBranches(res.branches);
      }
    }).catch(() => {});
  }, []);

  const getCairoDateStr = (dt = new Date()) => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(dt);
    } catch {
      return dt.toISOString().slice(0, 10);
    }
  };

  // احتساب التواريخ بتوقيت القاهرة الدقيق (لتجنب زحزحة منتصف الليل UTC)
  const calculateDates = () => {
    const now = new Date();
    const todayStr = getCairoDateStr(now);

    if (dateRangeType === 'today') {
      return { fromDate: todayStr, toDate: todayStr };
    }
    if (dateRangeType === 'week') {
      const past = new Date(now.getTime() - 7 * 86400000);
      return { fromDate: getCairoDateStr(past), toDate: todayStr };
    }
    if (dateRangeType === 'month') {
      return { fromDate: `${todayStr.slice(0, 7)}-01`, toDate: todayStr };
    }
    if (dateRangeType === 'month_pick' && selectedMonth && /^\d{4}-\d{2}$/.test(selectedMonth)) {
      const [yr, mo] = selectedMonth.split('-').map(Number);
      const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
      return {
        fromDate: `${selectedMonth}-01`,
        toDate: `${selectedMonth}-${String(lastDay).padStart(2, '0')}`
      };
    }
    return { fromDate: customFromDate || null, toDate: customToDate || null };
  };

  const shiftSelectedMonth = (delta) => {
    const [yr, mo] = (selectedMonth || getCairoDateStr().slice(0, 7)).split('-').map(Number);
    const dt = new Date(Date.UTC(yr, (mo - 1) + delta, 1));
    const nextYm = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    setSelectedMonth(nextYm);
    setDateRangeType('month_pick');
  };

  // جلب البيانات المالية + تسريع التنقل عبر إلغاء الطلبات السابقة والجلب المسبق للشهر المجاور
  const fetchReports = async (forceRefresh = false) => {
    if (reportAbortRef.current) reportAbortRef.current.abort();
    const controller = new AbortController();
    reportAbortRef.current = controller;
    const seq = ++reportSeqRef.current;

    if (!reportData) setIsLoading(true);
    else setIsFetching(true);

    try {
      const { fromDate, toDate } = calculateDates();
      const activeMonthParam = dateRangeType === 'month_pick' ? selectedMonth : undefined;
      const res = await outstockGetFinancialReports({
        branchId: selectedBranch !== 'all' ? selectedBranch : null,
        orderType: orderTypeFilter,
        month: activeMonthParam,
        fromDate,
        toDate,
        signal: controller.signal,
        forceRefresh
      });

      if (res?.aborted || seq !== reportSeqRef.current) return;

      if (res?.success) {
        setReportData(res);
        // جلب مسبق مؤجل وهادئ للشهرين المجاورين عند التصفح بالشهر دون مزاحمة التحميل الرئيسي
        if (dateRangeType === 'month_pick' && selectedMonth) {
          const curYm = getCairoCurrentMonthStr();
          const prevYm = shiftYearMonth(selectedMonth, -1);
          const nextYm = shiftYearMonth(selectedMonth, 1);
          const bId = selectedBranch !== 'all' ? selectedBranch : null;
          setTimeout(() => {
            if (seq !== reportSeqRef.current) return;
            const prevBounds = monthToRangeDates(prevYm);
            outstockGetFinancialReports({ branchId: bId, orderType: orderTypeFilter, month: prevYm, ...prevBounds }).catch(() => {});
            if (nextYm <= curYm) {
              const nextBounds = monthToRangeDates(nextYm);
              outstockGetFinancialReports({ branchId: bId, orderType: orderTypeFilter, month: nextYm, ...nextBounds }).catch(() => {});
            }
          }, 900);
        }
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر جلب التقارير المالية'}`);
      }
    } catch (err) {
      if (seq === reportSeqRef.current) {
        console.warn('Financial reports fetch error:', err);
        showToast?.(`❌ خطأ: ${err.message}`);
      }
    } finally {
      if (seq === reportSeqRef.current) {
        setIsLoading(false);
        setIsFetching(false);
      }
    }
  };

  const loadBranchOrders = async (branchObj, { status = 'all', orderType = branchOrdersOrderType, search = '', page = 1 } = {}) => {
    if (!branchObj?.branch_id) return;
    if (branchOrdersAbortRef.current) branchOrdersAbortRef.current.abort();
    const controller = new AbortController();
    branchOrdersAbortRef.current = controller;
    const seq = ++branchOrdersSeqRef.current;

    setBranchOrdersLoading(true);
    try {
      const { fromDate, toDate } = calculateDates();
      const res = await outstockGetBranchFinancialOrders({
        branchId: branchObj.branch_id,
        orderType,
        month: dateRangeType === 'month_pick' ? selectedMonth : undefined,
        fromDate,
        toDate,
        status,
        search,
        page,
        pageSize: 30,
        signal: controller.signal
      });
      if (res?.aborted || seq !== branchOrdersSeqRef.current) return;
      if (res?.success) {
        setBranchOrders(res.orders || []);
        setBranchOrdersPagination(res.pagination || { page: 1, pageSize: 30, totalCount: 0, totalPages: 1 });
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر جلب طلبات الفرع'}`);
      }
    } catch (err) {
      if (seq === branchOrdersSeqRef.current) {
        showToast?.(`❌ خطأ: ${err.message}`);
      }
    } finally {
      if (seq === branchOrdersSeqRef.current) {
        setBranchOrdersLoading(false);
      }
    }
  };

  const handleOpenBranchOrdersModal = (branchObj) => {
    setBranchOrdersModal(branchObj);
    setSelectedBranchOrder(null);
    setBranchOrdersStatus('all');
    setBranchOrdersOrderType(orderTypeFilter);
    setBranchOrdersSearch('');
    setBranchOrdersPage(1);
    loadBranchOrders(branchObj, { status: 'all', orderType: orderTypeFilter, search: '', page: 1 });
  };

  useEffect(() => {
    if (!branchOrdersModal) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (selectedBranchOrder) setSelectedBranchOrder(null);
        else setBranchOrdersModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [branchOrdersModal, selectedBranchOrder]);

  useEffect(() => {
    if (!branchOrdersModal) return undefined;
    const t = setTimeout(() => {
      loadBranchOrders(branchOrdersModal, { status: branchOrdersStatus, orderType: branchOrdersOrderType, search: branchOrdersSearch, page: branchOrdersPage });
    }, 220);
    return () => clearTimeout(t);
  }, [branchOrdersStatus, branchOrdersOrderType, branchOrdersSearch, branchOrdersPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchReportsRef = useRef(fetchReports);
  fetchReportsRef.current = fetchReports;

  useEffect(() => {
    fetchReports(false);
    return () => reportAbortRef.current?.abort();
  }, [selectedBranch, orderTypeFilter, dateRangeType, selectedMonth, customFromDate, customToDate]); // eslint-disable-line react-hooks/exhaustive-deps

  // الاستماع لأحداث التسليم وتحديث التقارير اللحظية بدون Closure قديم
  useEffect(() => {
    const handleRefresh = () => fetchReportsRef.current?.(true);
    window.addEventListener('outstock:order_delivered', handleRefresh);
    window.addEventListener('outstock:sale_recorded', handleRefresh);
    window.addEventListener('outstock:return_updated', handleRefresh);
    return () => {
      window.removeEventListener('outstock:order_delivered', handleRefresh);
      window.removeEventListener('outstock:sale_recorded', handleRefresh);
      window.removeEventListener('outstock:return_updated', handleRefresh);
    };
  }, []);

  // تصدير كشف إكسل CSV آمن مع Blob + UTF-8 BOM
  const handleExportCsv = () => {
    if (!reportData?.branchMatrix) return;

    let csvContent = '\uFEFFالفرع,إجمالي الطلبات,الطلبات المسلمة,المبيعات المسلمة (ج.م),العربونات المحصلة (ج.م),المتبقي للتحصيل (ج.م),مبيعات مفقودة لنواقص السوق (ج.م),نسبة التحصيل %\n';

    reportData.branchMatrix.forEach((b) => {
      const safeName = `"${String(b.branch_name || '').replace(/"/g, '""')}"`;
      csvContent += `${safeName},${b.total_orders},${b.delivered_orders},${Number(b.delivered_sales || 0).toFixed(2)},${Number(b.active_deposits || 0).toFixed(2)},${Number(b.pending_amount || 0).toFixed(2)},${Number(b.lost_revenue || 0).toFixed(2)},${b.collection_rate}%\n`;
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `financial_report_outstock_${getCairoDateStr()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast?.('✅ تم تصدير التقرير المالي بنجاح.');
  };

  // طباعة التقرير بعرض A4 الكامل (مع استبعاد قاعدة 72mm الخاصة بالطابعة الحرارية)
  const handlePrint = () => {
    document.body.classList.add('outstock-printing-a4');
    const cleanup = () => {
      document.body.classList.remove('outstock-printing-a4');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  const kpis = reportData?.kpis || {
    deliveredSales: 0,
    netSalesAfterReturns: 0,
    approvedReturnsTotal: 0,
    approvedReturnsCount: 0,
    knownCostTotal: 0,
    costCoveredSales: 0,
    estimatedGrossProfit: 0,
    grossMarginPct: 0,
    deliveredOrdersCount: 0,
    deliveredDiscounts: 0,
    activeDeposits: 0,
    pendingPipeline: 0,
    pendingRemaining: 0,
    activeOrdersCount: 0,
    lostRevenue: 0,
    lostItemsCount: 0
  };

  return (
    <div className="outstock-tab-container outstock-print-report" style={{ direction: 'rtl', padding: '16px' }}>
      {/* ── الرأس وفلاتر التقرير ── */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: '16px',
          padding: '20px 24px',
          border: '1px solid #e2e8f0',
          boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
          marginBottom: '20px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 4px 12px rgba(5, 150, 105, 0.3)'
              }}
            >
              <BarChart3 size={24} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '20px', fontWeight: '800', color: '#0f172a' }}>
                التقارير المالية والأرباح المركزية
              </h2>
              <p style={{ margin: 0, fontSize: '13px', color: '#64748b', marginTop: '2px' }}>
                متابعة مبيعات الفروع، الإيرادات المحصلة، العربونات، وتحليلات نزيف المبيعات للأصناف غير المتوفرة
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              onClick={handleExportCsv}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '9px 14px',
                borderRadius: '8px',
                background: '#f8fafc',
                color: '#334155',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              <FileSpreadsheet size={16} color="#059669" />
              <span>تصدير إكسل</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '9px 14px',
                borderRadius: '8px',
                background: '#f8fafc',
                color: '#334155',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              <Printer size={16} />
              <span>طباعة كشف</span>
            </button>

            <button
              type="button"
              onClick={() => fetchReports(true)}
              disabled={isLoading}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '9px 14px',
                borderRadius: '8px',
                background: '#0284c7',
                color: '#ffffff',
                border: 'none',
                fontSize: '13px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              <RefreshCw size={15} className={isLoading || isFetching ? 'outstock-spin' : ''} />
              <span>{isFetching ? 'جاري التحديث...' : 'تحديث'}</span>
            </button>
          </div>
        </div>

        {/* أشرطة الفلترة حسب الفرع والفترة الزمنية */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '14px',
            marginTop: '18px',
            paddingTop: '16px',
            borderTop: '1px solid #f1f5f9',
            flexWrap: 'wrap'
          }}
        >
          {/* فلتر الفروع */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Building2 size={16} color="#64748b" />
            <span style={{ fontSize: '13px', fontWeight: '600', color: '#475569' }}>الفرع:</span>
            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                background: '#ffffff',
                fontWeight: '600'
              }}
            >
              <option value="all">كافة الفروع والصيدليات</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {/* فلتر الفترة الزمنية */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <Calendar size={16} color="#64748b" />
            <span style={{ fontSize: '13px', fontWeight: '600', color: '#475569' }}>الفترة:</span>
            {[
              { id: 'today', label: 'اليوم' },
              { id: 'week', label: 'آخر 7 أيام' },
              { id: 'month', label: 'هذا الشهر' },
              { id: 'month_pick', label: 'شهر محدد' },
              { id: 'custom', label: 'مخصص' }
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDateRangeType(p.id)}
                style={{
                  padding: '5px 12px',
                  borderRadius: '6px',
                  border: '1px solid',
                  borderColor: dateRangeType === p.id ? '#059669' : '#cbd5e1',
                  background: dateRangeType === p.id ? '#ecfdf5' : '#ffffff',
                  color: dateRangeType === p.id ? '#059669' : '#475569',
                  fontWeight: dateRangeType === p.id ? '700' : '500',
                  fontSize: '12.5px',
                  cursor: 'pointer'
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {dateRangeType === 'month_pick' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => shiftSelectedMonth(-1)}
                title="الشهر السابق"
                style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', fontWeight: 800 }}
              >
                ‹
              </button>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                style={{ padding: '5px 10px', borderRadius: '6px', border: '1.5px solid #059669', fontSize: '12.5px', fontWeight: 700, background: '#ecfdf5', color: '#047857' }}
              />
              <button
                type="button"
                onClick={() => shiftSelectedMonth(1)}
                title="الشهر التالي"
                style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', fontWeight: 800 }}
              >
                ›
              </button>
            </div>
          )}

          {dateRangeType === 'custom' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <input
                type="date"
                value={customFromDate}
                onChange={(e) => setCustomFromDate(e.target.value)}
                style={{ padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
              />
              <span style={{ fontSize: '12px', color: '#64748b' }}>إلى</span>
              <input
                type="date"
                value={customToDate}
                onChange={(e) => setCustomToDate(e.target.value)}
                style={{ padding: '5px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
              />
              <button
                type="button"
                onClick={() => fetchReports(true)}
                style={{
                  padding: '5px 10px',
                  borderRadius: '6px',
                  background: '#059669',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '12px',
                  cursor: 'pointer'
                }}
              >
                تطبيق
              </button>
            </div>
          )}

          {/* محول الفصل المالي الدقيق: طلبات عملاء مقابل عجز فرع */}
          <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', paddingTop: '10px', borderTop: '1px dashed #e2e8f0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569' }}>🧾 نطاق التحليل المالي:</span>
              {[
                { id: 'customer', label: '👤 مبيعات طلبات العملاء (افتراضي)' },
                { id: 'branch', label: '📦 توريدات عجز الفروع (عجز رف)' },
                { id: 'all', label: '🌐 عرض الكل معاً' }
              ].map((opt) => {
                const active = orderTypeFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setOrderTypeFilter(opt.id)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '999px',
                      border: `1.5px solid ${active ? '#0284c7' : '#cbd5e1'}`,
                      background: active ? '#e0f2fe' : '#ffffff',
                      color: active ? '#0369a1' : '#334155',
                      fontSize: '12px',
                      fontWeight: active ? 800 : 700,
                      cursor: 'pointer'
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {reportData?.dataSource && (
              <span style={{ fontSize: '11px', color: '#64748b', background: '#f8fafc', padding: '3px 9px', borderRadius: '999px', border: '1px solid #e2e8f0' }}>
                ⚡ {reportData.dataSource === 'daily_rollup_hybrid' ? 'ملخص يومي فائق السرعة' : 'قراءة حيّة محسنة'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ── بطاقات فصل طلبات العملاء مقابل عجز الفروع (طلبات + أصناف + مبالغ) ── */}
      {reportData?.splitSummary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '12px', marginBottom: '18px' }}>
          <button
            type="button"
            onClick={() => setOrderTypeFilter('customer')}
            style={{
              textAlign: 'right',
              padding: '12px 16px',
              borderRadius: '14px',
              border: `1.5px solid ${orderTypeFilter === 'customer' ? '#0284c7' : '#bae6fd'}`,
              background: orderTypeFilter === 'customer' ? '#e0f2fe' : '#f0f9ff',
              cursor: 'pointer',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px'
            }}
          >
            <div>
              <div style={{ fontSize: '13px', fontWeight: 900, color: '#0369a1' }}>👤 طلبات العملاء وأصنافها</div>
              <div style={{ fontSize: '11.5px', color: '#0c4a6e', marginTop: '3px' }}>
                مسلم: <strong>{reportData.splitSummary.customer?.deliveredOrders || 0}</strong> طلب ({reportData.splitSummary.customer?.deliveredItems || 0} صنف)
              </div>
              <div style={{ fontSize: '11.5px', color: '#047857', fontWeight: 800, marginTop: '2px' }}>
                إيراد مسلم: {Number(reportData.splitSummary.customer?.deliveredSales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
              </div>
            </div>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0369a1' }}>{reportData.splitSummary.customer?.totalOrders || 0}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>طلب عميل</div>
              </div>
              <div style={{ width: '1px', height: '28px', background: '#bae6fd' }} />
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>{reportData.splitSummary.customer?.totalItems || 0}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>صنف عميل</div>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setOrderTypeFilter('branch')}
            style={{
              textAlign: 'right',
              padding: '12px 16px',
              borderRadius: '14px',
              border: `1.5px solid ${orderTypeFilter === 'branch' ? '#d97706' : '#fde68a'}`,
              background: orderTypeFilter === 'branch' ? '#fef3c7' : '#fffbeb',
              cursor: 'pointer',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px'
            }}
          >
            <div>
              <div style={{ fontSize: '13px', fontWeight: 900, color: '#b45309' }}>📦 طلبات عجز الفروع (عجز رف)</div>
              <div style={{ fontSize: '11.5px', color: '#92400e', marginTop: '3px' }}>
                مستلم/مسلم: <strong>{reportData.splitSummary.branch?.deliveredOrders || 0}</strong> طلب ({reportData.splitSummary.branch?.deliveredItems || 0} صنف)
              </div>
              <div style={{ fontSize: '11.5px', color: '#92400e', fontWeight: 800, marginTop: '2px' }}>
                قيمة التوريد: {Number(reportData.splitSummary.branch?.deliveredSales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
              </div>
            </div>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#b45309' }}>{reportData.splitSummary.branch?.totalOrders || 0}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>طلب فرع</div>
              </div>
              <div style={{ width: '1px', height: '28px', background: '#fde68a' }} />
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>{reportData.splitSummary.branch?.totalItems || 0}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>صنف فرع</div>
              </div>
            </div>
          </button>
        </div>
      )}

      {/* ── حالة التحميل الهيكلي (Skeleton) لمنع وميض 0.00 أثناء تحميل التقرير الأول ── */}
      {isLoading && !reportData ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
            {[1, 2, 3, 4].map((i) => (
              <div key={i} style={{ background: '#ffffff', borderRadius: '14px', padding: '20px', border: '1px solid #e2e8f0', minHeight: '112px' }}>
                <div style={{ width: '55%', height: '14px', borderRadius: '6px', background: '#e2e8f0', marginBottom: '16px' }} />
                <div style={{ width: '40%', height: '26px', borderRadius: '8px', background: '#cbd5e1', marginBottom: '10px' }} />
                <div style={{ width: '75%', height: '12px', borderRadius: '6px', background: '#f1f5f9' }} />
              </div>
            ))}
          </div>
          <div style={{ background: '#ffffff', borderRadius: '16px', padding: '36px', border: '1px solid #e2e8f0', textAlign: 'center', color: '#475569' }}>
            <RefreshCw size={26} className="outstock-spin" style={{ color: '#0284c7', marginBottom: '10px' }} />
            <div style={{ fontWeight: 800, fontSize: '14px' }}>جاري تجميع البيانات المالية الفائقة السرعة للفترة المختارة...</div>
          </div>
        </div>
      ) : (
        <>

      {/* ── بطاقات المؤشرات المالية الرئيسية (Financial KPI Cards) ── */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '16px',
          marginBottom: '20px'
        }}
      >
        {/* 1. مبيعات الطلبات المسلمة */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '14px',
            padding: '18px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 2px 4px rgba(0,0,0,0.03)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: '700', color: '#475569' }}>
              إجمالي مبيعات الطلبات المسلمة
            </span>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                background: '#ecfdf5',
                color: '#059669',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <PackageCheck size={20} />
            </div>
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ fontSize: '24px', fontWeight: '900', color: '#047857' }}>
                {Number(kpis.deliveredSales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} <span style={{ fontSize: '13px' }}>ج.م</span>
              </div>
              {reportData?.previousPeriodComparison && reportData.previousPeriodComparison.salesGrowthPct !== null && (
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 800,
                    padding: '2px 7px',
                    borderRadius: '99px',
                    background: reportData.previousPeriodComparison.salesGrowthPct >= 0 ? '#dcfce7' : '#fee2e2',
                    color: reportData.previousPeriodComparison.salesGrowthPct >= 0 ? '#15803d' : '#b91c1c',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '2px'
                  }}
                  title={`مقارنة بشهر ${reportData.previousPeriodComparison.prevMonthPeriod} (${reportData.previousPeriodComparison.prevDeliveredSales.toFixed(2)} ج.م)`}
                >
                  {reportData.previousPeriodComparison.salesGrowthPct >= 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                  {reportData.previousPeriodComparison.salesGrowthPct >= 0 ? '+' : ''}{reportData.previousPeriodComparison.salesGrowthPct}%
                </span>
              )}
            </div>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
              من إجمالي <strong>{kpis.deliveredOrdersCount}</strong> طلب مسلّم • صافي بعد المرتجع: <strong style={{ color: '#0f766e' }}>{Number(kpis.netSalesAfterReturns ?? kpis.deliveredSales ?? 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })}</strong>
              {Number(kpis.costCoveredSales || 0) > 0 && (
                <div style={{ marginTop: '2px', color: '#15803d', fontWeight: 800 }}>
                  📈 هامش ربح تقديري: {Number(kpis.estimatedGrossProfit || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م ({kpis.grossMarginPct}%)
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 2. العربونات المحصلة مسبقاً */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '14px',
            padding: '18px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 2px 4px rgba(0,0,0,0.03)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: '700', color: '#475569' }}>
              العربونات المحصلة (أدراج الفروع)
            </span>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                background: '#f0f9ff',
                color: '#0284c7',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <CreditCard size={20} />
            </div>
          </div>
          <div>
            <div style={{ fontSize: '24px', fontWeight: '900', color: '#0284c7' }}>
              {Number(kpis.activeDeposits || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} <span style={{ fontSize: '13px' }}>ج.م</span>
            </div>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
              تم استلامها مسبقاً لـ <strong>{kpis.activeOrdersCount}</strong> طلب نشط قيد التوفير
            </div>
          </div>
        </div>

        {/* 3. إجمالي قيمة الطلبات قيد التوفير والمتبقي */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '14px',
            padding: '18px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 2px 4px rgba(0,0,0,0.03)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: '700', color: '#475569' }}>
              المتبقي للتحصيل عند التسليم
            </span>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                background: '#fffbeb',
                color: '#d97706',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <Clock size={20} />
            </div>
          </div>
          <div>
            <div style={{ fontSize: '24px', fontWeight: '900', color: '#d97706' }}>
              {Number(kpis.pendingRemaining || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} <span style={{ fontSize: '13px' }}>ج.م</span>
            </div>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
              إجمالي قيمة الطلبات المعلقة: <strong>{Number(kpis.pendingPipeline || 0).toFixed(2)} ج.م</strong>
            </div>
          </div>
        </div>

        {/* 4. نزيف المبيعات للأصناف غير المتوفرة */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '14px',
            padding: '18px',
            border: '1.5px solid #fecaca',
            boxShadow: '0 2px 4px rgba(0,0,0,0.03)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: '700', color: '#991b1b' }}>
              خسارة مبيعات نواقص السوق
            </span>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                background: '#fef2f2',
                color: '#dc2626',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <AlertTriangle size={20} />
            </div>
          </div>
          <div>
            <div style={{ fontSize: '24px', fontWeight: '900', color: '#dc2626' }}>
              {Number(kpis.lostRevenue || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} <span style={{ fontSize: '13px' }}>ج.م</span>
            </div>
            <div style={{ fontSize: '12px', color: '#991b1b', marginTop: '4px' }}>
              بسبب <strong>{kpis.lostItemsCount}</strong> صنف غير متوفر أو ملغي بالطلبات
            </div>
          </div>
        </div>
      </div>

      {/* ── رادار التدقيق المالي التلقائي (Financial Anomaly Guard) ── */}
      {((reportData?.anomalies?.zeroAmountDeliveredCount || 0) > 0 || (reportData?.anomalies?.staleBranchStockCount || 0) > 0) && (
        <div
          style={{
            background: '#fffbeb',
            border: '1.5px solid #fcd34d',
            borderRadius: '12px',
            padding: '12px 16px',
            marginBottom: '18px',
            display: 'flex',
            alignItems: 'center',
            gap: '14px',
            flexWrap: 'wrap',
            fontSize: '12.5px',
            color: '#92400e',
            fontWeight: 700
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <ShieldCheck size={16} color="#b45309" />
            <strong>حارس الدقة المالية:</strong>
          </span>
          {(reportData?.anomalies?.zeroAmountDeliveredCount || 0) > 0 && (
            <span>
              • يوجد <strong>{reportData.anomalies.zeroAmountDeliveredCount}</strong> طلب مسلّم بقيمة 0.00 ج.م (أصناف مدخلة بدون تسعير)
            </span>
          )}
          {(reportData?.anomalies?.staleBranchStockCount || 0) > 0 && (
            <span>
              • يوجد <strong>{reportData.anomalies.staleBranchStockCount}</strong> صنف راكد في رصيد الفروع لأكثر من 7 أيام دون تسليم
            </span>
          )}
        </div>
      )}

      {/* ── مصفوفة مقارنة الفروع المالية (Branch Matrix Table) ── */}
      <div
        style={{
          background: '#ffffff',
          borderRadius: '16px',
          border: '1px solid #e2e8f0',
          padding: '20px',
          boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
          marginBottom: '20px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
          <h3 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Building2 size={18} color="#0284c7" />
            <span>مصفوفة المقارنة المالية للفروع والصيدليات:</span>
          </h3>
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            مرتبة حسب أعلى الفروع تحقيقاً للإيرادات المسلمة
          </span>
        </div>

        <div className="outstock-desktop-only" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'right' }}>
            <thead>
              <tr style={{ background: '#f8fafc', color: '#475569', borderBottom: '2px solid #e2e8f0' }}>
                <th style={{ padding: '10px 14px' }}>اسم الفرع</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>الطلبات المسلمة</th>
                <th style={{ padding: '10px 14px', textAlign: 'left' }}>المبيعات المسلمة</th>
                <th style={{ padding: '10px 14px', textAlign: 'left' }}>العربونات المحصلة</th>
                <th style={{ padding: '10px 14px', textAlign: 'left' }}>المتبقي للتحصيل</th>
                <th style={{ padding: '10px 14px', textAlign: 'left' }}>نزيف نواقص السوق</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>نسبة التحصيل</th>
                <th style={{ padding: '10px 14px', textAlign: 'center' }}>طلبات الفرع</th>
              </tr>
            </thead>
            <tbody>
              {Array.isArray(reportData?.branchMatrix) && reportData.branchMatrix.length > 0 ? (
                reportData.branchMatrix.map((b) => (
                  <tr key={b.branch_id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '12px 14px', fontWeight: '700', color: '#1e293b' }}>
                      {b.branch_name}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center', fontWeight: '600' }}>
                      <span style={{ background: '#ecfdf5', color: '#047857', padding: '2px 8px', borderRadius: '6px' }}>
                        {b.delivered_orders} / {b.total_orders}
                      </span>
                      {Number(b.total_items || 0) > 0 && (
                        <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '3px' }}>
                          {b.delivered_items || 0} / {b.total_items} صنف
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'left', fontWeight: '800', color: '#047857' }}>
                      {Number(b.delivered_sales || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'left', fontWeight: '700', color: '#0284c7' }}>
                      {Number(b.active_deposits || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'left', fontWeight: '600', color: '#d97706' }}>
                      {Number(b.pending_amount || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2 })} ج.م
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'left', fontWeight: '700', color: '#dc2626' }}>
                      {Number(b.lost_revenue || 0) > 0 ? `${Number(b.lost_revenue || 0).toFixed(2)} ج.م` : '0.00'}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center', fontWeight: '800' }}>
                      <span
                        style={{
                          color: b.collection_rate >= 80 ? '#059669' : b.collection_rate >= 50 ? '#d97706' : '#dc2626',
                          background: b.collection_rate >= 80 ? '#f0fdf4' : b.collection_rate >= 50 ? '#fffbeb' : '#fef2f2',
                          padding: '3px 10px',
                          borderRadius: '8px'
                        }}
                      >
                        {b.collection_rate}%
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => handleOpenBranchOrdersModal(b)}
                        title={`عرض تفاصيل طلبات ${b.branch_name} وأوقات ردود المشتريات`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '34px',
                          height: '34px',
                          borderRadius: '9px',
                          background: '#eff6ff',
                          color: '#1d4ed8',
                          border: '1px solid #bfdbfe',
                          cursor: 'pointer'
                        }}
                      >
                        <Eye size={16} />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '20px', color: '#64748b' }}>
                    لا توجد بيانات مسجلة للفترة المختارة
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* بطاقات الجوال لمصفوفة الفروع بدون تداخل */}
        <div className="outstock-mobile-only outstock-mobile-card-list">
          {Array.isArray(reportData?.branchMatrix) && reportData.branchMatrix.length > 0 ? (
            reportData.branchMatrix.map((b) => (
              <div key={`mob_${b.branch_id}`} className="outstock-mobile-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <strong style={{ fontSize: '14px', color: '#0f172a' }}>{b.branch_name}</strong>
                  <button
                    type="button"
                    onClick={() => handleOpenBranchOrdersModal(b)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '5px 10px',
                      borderRadius: '9px',
                      background: '#eff6ff',
                      color: '#1d4ed8',
                      border: '1px solid #bfdbfe',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    <Eye size={14} />
                    <span>الطلبات</span>
                  </button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', fontSize: '12px' }}>
                  <div>المسلمة: <strong>{b.delivered_orders} / {b.total_orders}</strong></div>
                  <div>التحصيل: <strong style={{ color: b.collection_rate >= 80 ? '#059669' : '#d97706' }}>{b.collection_rate}%</strong></div>
                  <div style={{ color: '#047857', fontWeight: 700 }}>المبيعات: {Number(b.delivered_sales || 0).toFixed(0)} ج.م</div>
                  <div style={{ color: '#0284c7', fontWeight: 700 }}>العربون: {Number(b.active_deposits || 0).toFixed(0)} ج.م</div>
                </div>
              </div>
            ))
          ) : (
            <div style={{ textAlign: 'center', padding: '18px', color: '#64748b' }}>لا توجد بيانات مسجلة للفترة المختارة</div>
          )}
        </div>
      </div>

      {/* ── شبكة سفلية: رادار الأصناف الأكثر نزيفاً للإيراد + سجل التحصيلات اللحظية ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '20px' }}>
        {/* أ) رادار الأصناف الأكثر خسارة للمبيعات */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '16px',
            border: '1px solid #e2e8f0',
            padding: '20px',
            boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
            <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '800', color: '#991b1b', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <AlertTriangle size={18} color="#dc2626" />
              <span>أعلى 10 أصناف تسببت في نزيف الإيرادات (نواقص السوق):</span>
            </h3>
          </div>

          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', minWidth: '420px' }}>
              <thead>
                <tr style={{ background: '#fef2f2', color: '#991b1b', textAlign: 'right' }}>
                  <th style={{ padding: '8px 10px' }}>اسم الصنف</th>
                  <th style={{ padding: '8px 10px', textAlign: 'center', whiteSpace: 'nowrap' }}>الكمية</th>
                  <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>المتوسط</th>
                  <th style={{ padding: '8px 10px', textAlign: 'left', whiteSpace: 'nowrap' }}>الخسارة</th>
                </tr>
              </thead>
              <tbody>
                {Array.isArray(reportData?.topLostItems) && reportData.topLostItems.length > 0 ? (
                  reportData.topLostItems.map((item, idx) => {
                    const otMeta = getOutstockOrderTypeMeta(item);
                    return (
                    <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '9px 10px', fontWeight: '700', color: '#1e293b', maxWidth: '215px' }}>
                        <span
                          style={{
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            lineHeight: '1.4',
                            wordBreak: 'break-word'
                          }}
                          title={item.medication_name}
                        >
                          {item.medication_name}
                        </span>
                        <span style={{ display: 'inline-block', marginTop: '3px', fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}` }}>
                          {otMeta.itemBadgeLabel}
                        </span>
                      </td>
                      <td style={{ padding: '9px 10px', textAlign: 'center', fontWeight: 'bold', color: '#dc2626' }}>
                        {item.total_lost_qty}
                      </td>
                      <td style={{ padding: '9px 10px', textAlign: 'left', color: '#64748b' }}>
                        {item.avg_price.toFixed(2)} ج.م
                      </td>
                      <td style={{ padding: '9px 10px', textAlign: 'left', fontWeight: '800', color: '#b91c1c' }}>
                        {item.total_lost_amount.toFixed(2)} ج.م
                      </td>
                    </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', padding: '16px', color: '#64748b' }}>
                      لا توجد أصناف غير متوفرة مسجلة بالفترة المختارة
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* ب) سجل آخر عمليات التسليم والتحصيل المسجلة بالفروع */}
        <div
          style={{
            background: '#ffffff',
            borderRadius: '16px',
            border: '1px solid #e2e8f0',
            padding: '20px',
            boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
            <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '800', color: '#047857', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckCircle size={18} color="#059669" />
              <span>آخر عمليات التسليم والتحصيل المسجلة بالفروع:</span>
            </h3>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
              <thead>
                <tr style={{ background: '#f0fdf4', color: '#166534', textAlign: 'right' }}>
                  <th style={{ padding: '8px 10px' }}>الفرع</th>
                  <th style={{ padding: '8px 10px' }}>العميل</th>
                  <th style={{ padding: '8px 10px', textAlign: 'left' }}>المحصل الآن</th>
                  <th style={{ padding: '8px 10px', textAlign: 'center' }}>طريقة الدفع</th>
                  <th style={{ padding: '8px 10px' }}>الكاشير</th>
                </tr>
              </thead>
              <tbody>
                {Array.isArray(reportData?.recentSales) && reportData.recentSales.length > 0 ? (
                  reportData.recentSales.map((s) => {
                    const otMeta = getOutstockOrderTypeMeta(s.order_type);
                    return (
                    <tr key={s.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '8px 10px', fontWeight: '600', color: '#334155' }}>
                        {s.branch_name || s.branch_id}
                      </td>
                      <td style={{ padding: '8px 10px', color: '#1e293b' }}>
                        <div>{s.customer_name || 'عميل نقدي'}</div>
                        <span style={{ display: 'inline-block', marginTop: '2px', fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '99px', background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}` }}>
                          {otMeta.badgeLabel}
                        </span>
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'left', fontWeight: 'bold', color: '#047857' }}>
                        {parseFloat(s.net_collected_now || s.remaining_collected || 0).toFixed(2)} ج.م
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                        <span
                          style={{
                            fontSize: '11px',
                            fontWeight: '700',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background:
                              s.payment_method === 'cash'
                                ? '#ecfdf5'
                                : s.payment_method === 'card'
                                ? '#eff6ff'
                                : '#faf5ff',
                            color:
                              s.payment_method === 'cash'
                                ? '#059669'
                                : s.payment_method === 'card'
                                ? '#2563eb'
                                : '#9333ea'
                          }}
                        >
                          {s.payment_method === 'cash'
                            ? 'نقدي'
                            : s.payment_method === 'card'
                            ? 'فيزا'
                            : s.payment_method === 'wallet'
                            ? 'محفظة'
                            : 'آجل'}
                        </span>
                      </td>
                      <td style={{ padding: '8px 10px', color: '#64748b' }}>
                        {s.collected_by || 'الصيدلي'}
                      </td>
                    </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '16px', color: '#64748b' }}>
                      لا توجد عمليات تحصيل مسجلة بالفترة
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

        </>
      )}

      {/* ── نافذة تفاصيل طلبات الفرع وأوقات ردود قرارات المشتريات على كل صنف ── */}
      {branchOrdersModal && (
        <div className="outstock-modal-backdrop" onClick={() => setBranchOrdersModal(null)}>
          <div className="outstock-modal-panel modal-2xl" style={{ maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div className="outstock-modal-drag-handle" />
            <div className="outstock-modal-header" style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)', color: '#fff', borderBottom: 'none' }}>
              <div>
                <h3 style={{ margin: 0, color: '#fff', fontSize: '16px', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Building2 size={18} style={{ color: '#38bdf8' }} />
                  <span>
                    {selectedBranchOrder
                      ? `تفاصيل الطلب #${selectedBranchOrder.order_number} (${branchOrdersModal.branch_name})`
                      : `كشف طلبات فرع: ${branchOrdersModal.branch_name}`}
                  </span>
                </h3>
                <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: '#cbd5e1' }}>
                  {selectedBranchOrder
                    ? 'متابعة حالة الطلب المالية وأزمنة ردود قرارات المشتريات على كل صنف (تجهيز + حسم)'
                    : `إجمالي الطلبات بالفترة: ${branchOrdersPagination.totalCount} طلب • اضغط على أي طلب لعرض أصنافه وأوقات الرد`}
                </p>
              </div>
              <button
                type="button"
                className="outstock-modal-close"
                onClick={() => setBranchOrdersModal(null)}
                style={{ background: 'rgba(255,255,255,0.14)', color: '#fff' }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="outstock-modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px' }}>
              {selectedBranchOrder ? (
                /* عرض تفاصيل طلب محدد داخل الفرع */
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <button
                      type="button"
                      className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                      onClick={() => setSelectedBranchOrder(null)}
                    >
                      <ChevronRight size={15} />
                      <span>الرجوع لقائمة طلبات {branchOrdersModal.branch_name}</span>
                    </button>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {(() => {
                        const ordOt = getOutstockOrderTypeMeta(selectedBranchOrder.order_type);
                        return (
                          <span style={{ fontSize: '11px', fontWeight: 800, padding: '3px 9px', borderRadius: '99px', background: ordOt.bg, color: ordOt.darkText, border: `1px solid ${ordOt.border}` }}>
                            {ordOt.badgeLabel}
                          </span>
                        );
                      })()}
                      <span className="outstock-badge ready" style={{ fontSize: '12px' }}>
                        حالة الطلب: {{
                          delivered: '✅ تم التسليم للعميل',
                          partially_delivered: '📦 تسليم جزئي',
                          ready_for_pickup: '🏪 تم التوفير (جاهز للاستلام)',
                          partially_available: '✂️ تم التوفير جزئياً',
                          in_preparation: '🚚 قيد التجهيز بالمشتريات',
                          all_unavailable: '❌ غير متوفر (عجز سوقي)',
                          unavailable_in_market: '❌ غير متوفر (عجز سوقي)',
                          pending_procurement: '⏳ بانتظار المشتريات',
                          cancelled: '🚫 ملغي',
                          returned: '↩️ مرتجع'
                        }[selectedBranchOrder.order_status] || selectedBranchOrder.order_status}
                      </span>
                    </div>
                  </div>

                  {/* بطاقة ملخص مالي وإداري للطلب */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '12.5px' }}>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>العميل</span>
                      <strong>{selectedBranchOrder.customer_name || 'عميل نقدي'}</strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>الصيدلي الحاجز</span>
                      <strong>{selectedBranchOrder.order_receiver_name || selectedBranchOrder.responsible_pharmacist || '—'}</strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>صافي الفاتورة</span>
                      <strong style={{ color: '#0f172a' }}>{parseFloat(selectedBranchOrder.net_amount ?? selectedBranchOrder.total_amount ?? 0).toFixed(2)} ج.م</strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>العربون / المتبقي</span>
                      <strong>
                        <span style={{ color: '#0284c7' }}>{parseFloat(selectedBranchOrder.paid_amount || 0).toFixed(2)}</span>
                        {' / '}
                        <span style={{ color: '#d97706' }}>{parseFloat(selectedBranchOrder.remaining_amount || 0).toFixed(2)}</span>
                      </strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>وقت إنشاء الطلب</span>
                      <strong>{formatCairoShortDateTime(selectedBranchOrder.created_at)}</strong>
                    </div>
                    <div>
                      <span style={{ color: '#64748b', display: 'block', fontSize: '11px' }}>وقت التسليم</span>
                      <strong>{formatCairoShortDateTime(selectedBranchOrder.delivered_at)}</strong>
                    </div>
                  </div>

                  {/* تفاصيل كل صنف بالطلب + أوقات رد قرارات المشتريات */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Package size={16} color="#059669" />
                      <span>أصناف الطلب والجدول الزمني لقرارات المشتريات ({(selectedBranchOrder.items || []).length} صنف):</span>
                    </h4>
                    {(selectedBranchOrder.items || []).map((it, idx) => {
                      const isAvail = ['available_by_procurement', 'available', 'delivered', 'ready_for_pickup'].includes(it.itemStatus);
                      const isUnavail = ['unavailable_in_market', 'unavailable'].includes(it.itemStatus);
                      const isPrep = it.itemStatus === 'in_preparation';
                      const itTypeMeta = getOutstockItemTypeMeta(it.itemType || 'medication');
                      const itOrdMeta = getOutstockOrderTypeMeta(selectedBranchOrder.order_type);
                      return (
                        <div key={it.id || idx} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px', background: '#fff', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
                            <div>
                              <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{it.medicationName}</strong>
                              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '3px', alignItems: 'center' }}>
                                <span style={{ fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '99px', background: itOrdMeta.bg, color: itOrdMeta.darkText, border: `1px solid ${itOrdMeta.border}` }}>
                                  {itOrdMeta.itemBadgeLabel}
                                </span>
                                <span style={{ fontSize: '10px', fontWeight: 700, padding: '1px 6px', borderRadius: '99px', background: itTypeMeta.bg, color: itTypeMeta.color, border: `1px solid ${itTypeMeta.border}` }}>
                                  {itTypeMeta.badgeLabel}
                                </span>
                              </div>
                              <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                                الكمية: <strong>{it.quantity} {it.unitType === 'strip' ? 'شريط' : 'علبة'}</strong>
                                {' • '} السعر: <strong>{parseFloat(it.totalPrice ?? ((it.unitPrice || 0) * (it.quantity || 1))).toFixed(2)} ج.م</strong>
                                {it.procurementRepliedBy ? ` • المسؤول: ${it.procurementRepliedBy}` : ''}
                              </div>
                            </div>
                            <span className={`outstock-badge ${isAvail ? 'available' : isUnavail ? 'unavailable' : isPrep ? 'partial' : 'pending'}`}>
                              {isAvail ? '✅ تم التوفير' : isUnavail ? '❌ غير متوفر' : isPrep ? '🚚 قيد التجهيز' : '⏳ بانتظار المشتريات'}
                            </span>
                          </div>

                          {/* الخط الزمني لقرارات المشتريات لهذا الصنف */}
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: '8px', background: '#f8fafc', padding: '8px 10px', borderRadius: '10px', fontSize: '11.5px' }}>
                            <div>
                              <span style={{ color: '#64748b', display: 'block' }}>📤 إرسال للمشتريات</span>
                              <strong>{formatCairoShortDateTime(it.sentToProcurementAt)}</strong>
                            </div>
                            <div>
                              <span style={{ color: '#0369a1', display: 'flex', alignItems: 'center', gap: '4px' }}><Truck size={12} /> قرار قيد التجهيز</span>
                              <strong>{it.inPreparationAt ? formatCairoShortDateTime(it.inPreparationAt) : (it.finalDecisionAt ? '⚡ حسم مباشر' : '—')}</strong>
                            </div>
                            <div>
                              <span style={{ color: '#15803d', display: 'flex', alignItems: 'center', gap: '4px' }}><CheckCircle2 size={12} /> حسم المشتريات</span>
                              <strong>{it.finalDecisionAt ? formatCairoShortDateTime(it.finalDecisionAt) : 'بانتظار الحسم'}</strong>
                            </div>
                            <div>
                              <span style={{ color: '#475569', display: 'block' }}>📦 تسليم الصنف</span>
                              <strong>{formatCairoShortDateTime(it.deliveredAt)}</strong>
                            </div>
                          </div>

                          {it.procurementNotes && (
                            <div style={{ fontSize: '11.5px', color: '#475569', background: '#fffbeb', padding: '6px 10px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                              💬 ملاحظات المشتريات: {it.procurementNotes}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* قائمة طلبات الفرع للاختيار */
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                      {[
                        { id: 'customer', label: '👤 عملاء فقط' },
                        { id: 'branch', label: '📦 عجز فرع' },
                        { id: 'all', label: '🌐 الكل' }
                      ].map((otTab) => (
                        <button
                          key={otTab.id}
                          type="button"
                          onClick={() => { setBranchOrdersOrderType(otTab.id); setBranchOrdersPage(1); }}
                          style={{
                            padding: '5px 10px',
                            borderRadius: '999px',
                            border: '1.5px solid',
                            borderColor: branchOrdersOrderType === otTab.id ? '#0284c7' : '#cbd5e1',
                            background: branchOrdersOrderType === otTab.id ? '#e0f2fe' : '#fff',
                            color: branchOrdersOrderType === otTab.id ? '#0369a1' : '#475569',
                            fontSize: '11.5px',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          {otTab.label}
                        </button>
                      ))}
                      <span style={{ width: '1px', height: '18px', background: '#cbd5e1', margin: '0 2px' }} />
                      {[
                        { id: 'all', label: 'الكل' },
                        { id: 'delivered', label: '✅ مسلّمة' },
                        { id: 'active', label: '⏳ نشطة/جارية' },
                        { id: 'cancelled', label: '❌ ملغاة/مرتجعة' }
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => { setBranchOrdersStatus(tab.id); setBranchOrdersPage(1); }}
                          style={{
                            padding: '5px 11px',
                            borderRadius: '8px',
                            border: '1px solid',
                            borderColor: branchOrdersStatus === tab.id ? '#1d4ed8' : '#cbd5e1',
                            background: branchOrdersStatus === tab.id ? '#eff6ff' : '#fff',
                            color: branchOrdersStatus === tab.id ? '#1d4ed8' : '#475569',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="outstock-search-bar" style={{ flex: '1 1 200px', maxWidth: '280px' }}>
                      <Search size={14} />
                      <input
                        type="text"
                        placeholder="رقم الطلب أو اسم العميل..."
                        value={branchOrdersSearch}
                        onChange={(e) => { setBranchOrdersSearch(e.target.value); setBranchOrdersPage(1); }}
                      />
                    </div>
                  </div>

                  {branchOrdersLoading ? (
                    <div style={{ textAlign: 'center', padding: '36px', color: '#64748b' }}>
                      <RefreshCw size={24} className="outstock-spin" />
                      <p style={{ marginTop: '8px' }}>جاري تحميل طلبات الفرع...</p>
                    </div>
                  ) : branchOrders.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '32px', color: '#64748b' }}>
                      لا توجد طلبات مسجلة للفرع ضمن هذا التصنيف
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {branchOrders.map((ord) => {
                        const ordAmt = parseFloat(ord.net_amount ?? ord.total_amount ?? 0).toFixed(2);
                        const isDel = ['delivered', 'partially_delivered'].includes(ord.order_status);
                        const isCanc = ['cancelled', 'returned', 'all_returned'].includes(ord.order_status);
                        const ordOt = getOutstockOrderTypeMeta(ord.order_type);
                        return (
                          <div
                            key={ord.id}
                            onClick={() => setSelectedBranchOrder(ord)}
                            style={{
                              border: '1px solid #e2e8f0',
                              borderRadius: '12px',
                              padding: '11px 14px',
                              background: '#fff',
                              cursor: 'pointer',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: '10px'
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <strong style={{ color: '#0369a1', fontSize: '13.5px' }}>#{ord.order_number}</strong>
                                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '2px 7px', borderRadius: '99px', background: ordOt.bg, color: ordOt.darkText, border: `1px solid ${ordOt.border}` }}>
                                  {ordOt.badgeLabel}
                                </span>
                                <span className={`outstock-badge ${isDel ? 'available' : isCanc ? 'unavailable' : 'pending'}`} style={{ fontSize: '11px' }}>
                                  {ord.order_status}
                                </span>
                                <span style={{ fontSize: '12px', color: '#334155', fontWeight: 700 }}>
                                  👤 {ord.customer_name || 'عميل نقدي'}
                                </span>
                              </div>
                              <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                                الحاجز: <strong>{ord.order_receiver_name || ord.responsible_pharmacist || '—'}</strong>
                                {' • '} {(ord.items || []).length} صنف
                                {' • '} {formatCairoShortDateTime(ord.created_at)}
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <div style={{ textAlign: 'left' }}>
                                <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13px' }}>{ordAmt} ج.م</div>
                                <div style={{ fontSize: '11px', color: '#0284c7' }}>عربون: {parseFloat(ord.paid_amount || 0).toFixed(2)}</div>
                              </div>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '5px 10px', borderRadius: '8px', background: '#eff6ff', color: '#1d4ed8', fontSize: '11.5px', fontWeight: 800 }}>
                                <Eye size={14} /> التفاصيل
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {branchOrdersPagination.totalPages > 1 && (
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                      <button
                        type="button"
                        className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                        disabled={branchOrdersPage <= 1}
                        onClick={() => setBranchOrdersPage((p) => Math.max(1, p - 1))}
                      >
                        <ChevronRight size={14} /> السابق
                      </button>
                      <span style={{ fontSize: '12px', fontWeight: 700 }}>
                        صفحة {branchOrdersPage} من {branchOrdersPagination.totalPages}
                      </span>
                      <button
                        type="button"
                        className="outstock-btn outstock-btn-secondary outstock-btn-sm"
                        disabled={branchOrdersPage >= branchOrdersPagination.totalPages}
                        onClick={() => setBranchOrdersPage((p) => Math.min(branchOrdersPagination.totalPages, p + 1))}
                      >
                        التالي <ChevronLeft size={14} />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
