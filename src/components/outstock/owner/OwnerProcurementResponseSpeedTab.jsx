import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Clock,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  Search,
  RefreshCw,
  Zap,
  X,
  Eye,
  ChevronRight,
  ChevronLeft,
  Activity
} from 'lucide-react';
import {
  outstockGetOwnerSlaItems,
  outstockGetBranches,
  outstockGetSettings,
  outstockSaveSettings
} from '../../../utils/outstockApiClient';
import {
  formatSlaDuration,
  WEEK_DAYS_NAMES_AR,
  DEFAULT_SLA_WORKING_HOURS_CONFIG
} from '../../../utils/outstockSlaEngine';
import {
  getCairoCurrentMonthStr,
  shiftYearMonth,
  buildRecentMonthsList
} from '../../../utils/outstockDateUtils';
import UnifiedItem360Modal from '../common/UnifiedItem360Modal';
import { getOutstockItemTypeMeta } from '../../../utils/outstockItemTypeHelper';
import { ORDER_TYPE_FILTER_PILLS, getOutstockOrderTypeMeta } from '../../../utils/outstockOrderTypeHelper';

function getCairoDateStr(dt = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(dt);
  } catch {
    return dt.toISOString().slice(0, 10);
  }
}

/**
 * OwnerProcurementResponseSpeedTab.jsx
 * رادار ومؤشر سرعة استجابة المشتريات على مستوى كل صنف داخل الطلب ولكل قرار منفصل (Procurement Item-Level SLA)
 * - تتبع سرعة الرد على كل قرار منفصل: قيد التجهيز، تم التوفير، غير متوفر
 * - رادار عنق الزجاجة بين الاستلام الأولي والتدبير النهائي
 * - اسم الصنف على سطرين + زر أيقوني لعرض التفاصيل والخط الزمني دون تمرير أفقي
 */
export default function OwnerProcurementResponseSpeedTab({ showToast = alert }) {
  const currentCairoMonth = useMemo(() => getCairoCurrentMonthStr(), []);
  const monthOptions = useMemo(() => buildRecentMonthsList(15, currentCairoMonth), [currentCairoMonth]);

  const [items, setItems] = useState([]);
  const [branches, setBranches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 60, totalCount: 0, totalPages: 1 });
  const [metrics, setMetrics] = useState({
    totalItems: 0,
    totalReplied: 0,
    avgMinutes: 0,
    fastCount: 0,
    standardCount: 0,
    lateCount: 0,
    criticalCount: 0,
    pendingCount: 0,
    fastRate: 0,
    lateRate: 0,
    stageAverages: {
      inPreparationAvgMin: 0,
      inPreparationCount: 0,
      availableAvgMin: 0,
      availableCount: 0,
      unavailableAvgMin: 0,
      unavailableCount: 0,
      prepToFinalAvgMin: 0
    },
    bottleneckStage: 'initial_triage',
    topResponders: []
  });

  // ── إعدادات مصفوفة السرعة ──
  const [slaBuckets, setSlaBuckets] = useState(() => {
    try {
      const saved = localStorage.getItem('outstock_speed_sla_buckets');
      if (saved) return JSON.parse(saved);
    } catch {}
    return { fastMinutes: 360, standardMinutes: 720, lateMinutes: 1440 };
  });

  const [workingHoursConfig, setWorkingHoursConfig] = useState(() => {
    try {
      const saved = localStorage.getItem('outstock_procurement_working_hours');
      if (saved) return JSON.parse(saved);
    } catch {}
    return DEFAULT_SLA_WORKING_HOURS_CONFIG;
  });

  // نافذة ضبط وتعديل أوقات مصفوفة السرعة وساعات العمل
  const [isSlaConfigModalOpen, setIsSlaConfigModalOpen] = useState(false);
  const [editFastHours, setEditFastHours] = useState(6);
  const [editStandardHours, setEditStandardHours] = useState(12);
  const [editLateHours, setEditLateHours] = useState(24);
  const [editExcludedDays, setEditExcludedDays] = useState([5]);
  const [editWorkStartHour, setEditWorkStartHour] = useState(9);
  const [editWorkEndHour, setEditWorkEndHour] = useState(18);
  const [editUseWorkingHoursOnly, setEditUseWorkingHoursOnly] = useState(true);
  const [isSavingSla, setIsSavingSla] = useState(false);

  // نافذة تفاصيل سرعة الرد على الصنف
  const [selectedDetailItem, setSelectedDetailItem] = useState(null);

  const formatSlaUnit = (mins) => {
    if (!mins && mins !== 0) return '—';
    const hours = mins / 60;
    if (hours >= 1) {
      return Number.isInteger(hours) ? `${hours} ساعة` : `${hours.toFixed(1)} ساعة`;
    }
    return `${mins} دقيقة`;
  };

  // ── الفلاتر ──
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('all');
  const [selectedSpeedFilter, setSelectedSpeedFilter] = useState('all');
  const [selectedDecisionStage, setSelectedDecisionStage] = useState('all');
  const [dateRangeType, setDateRangeType] = useState('month'); // 'today' | 'week' | 'month' | 'month_pick' | 'all'
  const [selectedMonth, setSelectedMonth] = useState(currentCairoMonth);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // جلب الإعدادات والفروع
  useEffect(() => {
    outstockGetBranches().then((bRes) => {
      if (bRes?.success && Array.isArray(bRes.branches)) setBranches(bRes.branches);
    }).catch(() => {});

    outstockGetSettings().then((res) => {
      if (res?.success && res.settings) {
        if (res.settings.speedSlaBuckets) {
          setSlaBuckets(res.settings.speedSlaBuckets);
          try { localStorage.setItem('outstock_speed_sla_buckets', JSON.stringify(res.settings.speedSlaBuckets)); } catch {}
        }
        if (res.settings.procurementSlaWorkingHours || res.settings.procurement_sla_working_hours) {
          const wh = res.settings.procurementSlaWorkingHours || res.settings.procurement_sla_working_hours;
          setWorkingHoursConfig(wh);
          try { localStorage.setItem('outstock_procurement_working_hours', JSON.stringify(wh)); } catch {}
        }
      }
    }).catch(() => {});
  }, []);

  const computeDateBounds = useCallback(() => {
    if (dateRangeType === 'month_pick' || dateRangeType === 'all') return { fromDate: '', toDate: '' };
    const now = new Date();
    const todayStr = getCairoDateStr(now);
    if (dateRangeType === 'today') return { fromDate: todayStr, toDate: todayStr };
    if (dateRangeType === 'week') {
      const past = new Date(now.getTime() - 7 * 86400000);
      return { fromDate: getCairoDateStr(past), toDate: todayStr };
    }
    if (dateRangeType === 'month') {
      return { fromDate: `${todayStr.slice(0, 7)}-01`, toDate: todayStr };
    }
    return { fromDate: '', toDate: '' };
  }, [dateRangeType]);

  const fetchData = useCallback(async (forceRefresh = false) => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    if (items.length === 0) setIsLoading(true);
    else setIsFetching(true);

    try {
      const { fromDate, toDate } = computeDateBounds();
      const res = await outstockGetOwnerSlaItems({
        branchId: selectedBranch,
        orderType: orderTypeFilter,
        speedFilter: selectedSpeedFilter,
        decisionStage: selectedDecisionStage,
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
        setItems(Array.isArray(res.items) ? res.items : []);
        if (res.metrics) setMetrics(res.metrics);
        if (res.pagination) setPagination(res.pagination);
        if (res.slaBuckets) setSlaBuckets(res.slaBuckets);
        if (res.workingHoursConfig) setWorkingHoursConfig(res.workingHoursConfig);
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر جلب بيانات سرعة الرد'}`);
      }
    } catch (e) {
      if (seq === reqSeqRef.current) {
        console.warn('Fetch SLA items error:', e);
        showToast?.(`⚠️ خطأ في جلب بيانات سرعة الرد: ${e.message}`);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setIsLoading(false);
        setIsFetching(false);
      }
    }
  }, [computeDateBounds, dateRangeType, selectedMonth, selectedBranch, orderTypeFilter, selectedSpeedFilter, selectedDecisionStage, debouncedSearch, page, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetchData(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchData]);

  useEffect(() => {
    if (!isSlaConfigModalOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isSavingSla) setIsSlaConfigModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSlaConfigModalOpen, isSavingSla]);

  const handleOpenSlaConfig = () => {
    const fM = slaBuckets.fastMinutes || 360;
    const sM = slaBuckets.standardMinutes || 720;
    const lM = slaBuckets.lateMinutes || 1440;

    setEditFastHours(Number((fM / 60).toFixed(1)));
    setEditStandardHours(Number((sM / 60).toFixed(1)));
    setEditLateHours(Number((lM / 60).toFixed(1)));

    setEditExcludedDays(workingHoursConfig.excludedDays || [5]);
    setEditWorkStartHour(workingHoursConfig.workStartHour ?? 9);
    setEditWorkEndHour(workingHoursConfig.workEndHour ?? 18);
    setEditUseWorkingHoursOnly(workingHoursConfig.useWorkingHoursOnly !== false);

    setIsSlaConfigModalOpen(true);
  };

  const handleSaveSlaConfig = async (e) => {
    e.preventDefault();
    const fastH = parseFloat(editFastHours);
    const standardH = parseFloat(editStandardHours);
    const lateH = parseFloat(editLateHours);

    if (Number.isNaN(fastH) || fastH <= 0) {
      showToast?.('⚠️ يرجى إدخال حد زمني صحيح للرد الفوري (بالساعات)');
      return;
    }
    if (Number.isNaN(standardH) || standardH <= fastH) {
      showToast?.('⚠️ الحد القياسي يجب أن يكون أكبر من الحد الفوري');
      return;
    }
    if (Number.isNaN(lateH) || lateH <= standardH) {
      showToast?.('⚠️ حد الرد المتأخر يجب أن يكون أكبر من الحد القياسي');
      return;
    }

    const newBuckets = {
      fastMinutes: Math.round(fastH * 60),
      standardMinutes: Math.round(standardH * 60),
      lateMinutes: Math.round(lateH * 60),
      fastHours: fastH,
      standardHours: standardH,
      lateHours: lateH
    };

    const newWorkingHours = {
      excludedDays: editExcludedDays,
      workStartHour: parseInt(editWorkStartHour, 10) || 9,
      workStartMinute: 0,
      workEndHour: parseInt(editWorkEndHour, 10) || 18,
      workEndMinute: 0,
      useWorkingHoursOnly: Boolean(editUseWorkingHoursOnly)
    };

    setIsSavingSla(true);
    try {
      const res = await outstockSaveSettings({
        speedSlaBuckets: newBuckets,
        procurementSlaWorkingHours: newWorkingHours
      });
      if (res?.success) {
        setSlaBuckets(newBuckets);
        setWorkingHoursConfig(newWorkingHours);
        try {
          localStorage.setItem('outstock_speed_sla_buckets', JSON.stringify(newBuckets));
          localStorage.setItem('outstock_procurement_working_hours', JSON.stringify(newWorkingHours));
        } catch {}
        showToast?.('✅ تم حفظ وتحديث معايير مصفوفة سرعة الرد بنجاح!');
        setIsSlaConfigModalOpen(false);
        fetchData(true);
      } else {
        showToast?.(`⚠️ فشل الحفظ: ${res?.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      showToast?.(`❌ خطأ: ${err.message}`);
    } finally {
      setIsSavingSla(false);
    }
  };

  const stageAvg = metrics.stageAverages || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* ── شريط الترويسة بألوان نص عالية التباين (تجاوز قاعدة h3 العامة) ── */}
      <div
        style={{
          background: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 55%, #3730a3 100%)',
          borderRadius: '16px',
          padding: '20px 24px',
          color: '#ffffff',
          boxShadow: '0 10px 25px -5px rgba(49, 46, 129, 0.35)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '14px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ background: 'rgba(255,255,255,0.16)', border: '1px solid rgba(255,255,255,0.25)', padding: '10px', borderRadius: '12px', flexShrink: 0 }}>
            <Zap size={26} color="#fde047" />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: '#ffffff', lineHeight: '1.35' }}>
              ⚡ رادار ومؤشر سرعة استجابة المشتريات على مستوى الأصناف (SLA)
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#e0e7ff', fontWeight: 600 }}>
              تتبع مستقل لكل صنف ولكل قرار: قيد التجهيز، تم التوفير، وغير متوفر • مع عزل ساعات الإغلاق والعطلات
            </p>
          </div>
        </div>

        <button
          type="button"
          className="outstock-btn"
          style={{
            background: '#fbbf24',
            color: '#1e1b4b',
            border: 'none',
            fontWeight: 900,
            fontSize: '13px',
            padding: '9px 16px',
            borderRadius: '10px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(251, 191, 36, 0.35)'
          }}
          onClick={handleOpenSlaConfig}
          title="تغيير أوقات وحدود مصفوفة السرعة (فوري / قياسي / متأخر)"
        >
          <Sliders size={16} />
          <span>ضبط أوقات مصفوفة السرعة (SLA)</span>
        </button>
      </div>

      {/* ── بطاقات مصفوفة السرعة الرئيسية (Item-Level) ── */}
      <div className="outstock-stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(205px, 1fr))', opacity: isFetching ? 0.65 : 1, transition: 'opacity 0.2s ease' }}>
        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>متوسط سرعة الرد على الصنف</p>
            <h3 style={{ color: metrics.avgMinutes <= slaBuckets.fastMinutes ? '#16a34a' : '#0284c7' }}>
              {formatSlaDuration(metrics.avgMinutes)}
            </h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#e0f2fe', color: '#0284c7' }}>
            <Clock size={22} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>رد فوري ممتاز (≤ {formatSlaUnit(slaBuckets.fastMinutes)})</p>
            <h3 style={{ color: '#16a34a' }}>
              {metrics.fastCount} صنف ({metrics.fastRate}%)
            </h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#dcfce7', color: '#16a34a' }}>
            <Zap size={22} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>رد قياسي ({formatSlaUnit(slaBuckets.fastMinutes)} - {formatSlaUnit(slaBuckets.standardMinutes)})</p>
            <h3 style={{ color: '#d97706' }}>{metrics.standardCount} صنف</h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#fef3c7', color: '#d97706' }}>
            <CheckCircle2 size={22} />
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-info">
            <p>ردود متأخرة أو حرجة (&gt; {formatSlaUnit(slaBuckets.standardMinutes)})</p>
            <h3 style={{ color: '#dc2626' }}>
              {metrics.lateCount + metrics.criticalCount} صنف ({metrics.lateRate}%)
            </h3>
          </div>
          <div className="outstock-stat-icon" style={{ background: '#fee2e2', color: '#dc2626' }}>
            <AlertTriangle size={22} />
          </div>
        </div>
      </div>

      {/* ── شريط قياس سرعة كل قرار منفصل + رادار عنق الزجاجة (Bottleneck Radar) ── */}
      <div className="outstock-card" style={{ padding: '14px 18px', background: '#f8fafc', border: '1px solid #cbd5e1' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <strong style={{ fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Activity size={16} color="#4f46e5" />
            <span>سرعة الاستجابة المفصلة حسب نوع القرار ورادار عنق الزجاجة:</span>
          </strong>
          <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 10px', borderRadius: '99px', background: '#eef2ff', color: '#4338ca' }}>
            {metrics.bottleneckStage === 'procurement_sourcing'
              ? '🔍 عنق الزجاجة: مرحلة التدبير بعد التجهيز'
              : '⚡ عنق الزجاجة: مرحلة الفرز والاستلام الأولي'}
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '10px' }}>
          <div style={{ background: '#ffffff', border: '1px solid #bae6fd', borderRadius: '10px', padding: '10px 12px' }}>
            <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: 700 }}>🚚 قرار قيد التجهيز</div>
            <div style={{ fontSize: '16px', fontWeight: 900, color: '#0c4a6e', marginTop: '2px' }}>
              {stageAvg.inPreparationCount > 0 ? formatSlaDuration(stageAvg.inPreparationAvgMin) : '—'}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>({stageAvg.inPreparationCount || 0} صنف)</div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '10px 12px' }}>
            <div style={{ fontSize: '11px', color: '#15803d', fontWeight: 700 }}>✅ قرار تم التوفير</div>
            <div style={{ fontSize: '16px', fontWeight: 900, color: '#14532d', marginTop: '2px' }}>
              {stageAvg.availableCount > 0 ? formatSlaDuration(stageAvg.availableAvgMin) : '—'}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>({stageAvg.availableCount || 0} صنف)</div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #fecaca', borderRadius: '10px', padding: '10px 12px' }}>
            <div style={{ fontSize: '11px', color: '#b91c1c', fontWeight: 700 }}>❌ قرار غير متوفر</div>
            <div style={{ fontSize: '16px', fontWeight: 900, color: '#991b1b', marginTop: '2px' }}>
              {stageAvg.unavailableCount > 0 ? formatSlaDuration(stageAvg.unavailableAvgMin) : '—'}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>({stageAvg.unavailableCount || 0} صنف)</div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #ddd6fe', borderRadius: '10px', padding: '10px 12px' }}>
            <div style={{ fontSize: '11px', color: '#6d28d9', fontWeight: 700 }}>⏱️ من التجهيز للحسم</div>
            <div style={{ fontSize: '16px', fontWeight: 900, color: '#5b21b6', marginTop: '2px' }}>
              {stageAvg.prepToFinalAvgMin > 0 ? formatSlaDuration(stageAvg.prepToFinalAvgMin) : '—'}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>المدة الوسيطة للتنفيذ</div>
          </div>
        </div>

        {/* الفصل حسب نوع الطلب: عملاء vs عجز فرع */}
        {metrics.byOrderType && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '10px', marginTop: '10px' }}>
            <button
              type="button"
              onClick={() => { setOrderTypeFilter((p) => (p === 'customer' ? 'all' : 'customer')); setPage(1); }}
              style={{
                textAlign: 'right',
                padding: '9px 12px',
                borderRadius: '10px',
                border: `1.5px solid ${orderTypeFilter === 'customer' ? '#0284c7' : '#bae6fd'}`,
                background: orderTypeFilter === 'customer' ? '#e0f2fe' : '#f0f9ff',
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <div>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#0369a1' }}>👤 سرعة الرد لطلبات العملاء</div>
                <div style={{ fontSize: '11px', color: '#475569' }}>
                  {metrics.byOrderType.customer?.orders || 0} طلب • {metrics.byOrderType.customer?.items || 0} صنف ({metrics.byOrderType.customer?.decided || 0} محسوم)
                </div>
              </div>
              <span style={{ fontSize: '13px', fontWeight: 900, color: '#0c4a6e' }}>
                {metrics.byOrderType.customer?.avgMinutes > 0 ? formatSlaDuration(metrics.byOrderType.customer.avgMinutes) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => { setOrderTypeFilter((p) => (p === 'branch' ? 'all' : 'branch')); setPage(1); }}
              style={{
                textAlign: 'right',
                padding: '9px 12px',
                borderRadius: '10px',
                border: `1.5px solid ${orderTypeFilter === 'branch' ? '#d97706' : '#fde68a'}`,
                background: orderTypeFilter === 'branch' ? '#fef3c7' : '#fffbeb',
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <div>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#b45309' }}>📦 سرعة الرد لعجز الفروع</div>
                <div style={{ fontSize: '11px', color: '#475569' }}>
                  {metrics.byOrderType.branch?.orders || 0} طلب • {metrics.byOrderType.branch?.items || 0} صنف ({metrics.byOrderType.branch?.decided || 0} محسوم)
                </div>
              </div>
              <span style={{ fontSize: '13px', fontWeight: 900, color: '#92400e' }}>
                {metrics.byOrderType.branch?.avgMinutes > 0 ? formatSlaDuration(metrics.byOrderType.branch.avgMinutes) : '—'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* ── شريط الفلاتر والبحث ── */}
      <div className="outstock-card" style={{ padding: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: '280px', flexWrap: 'wrap' }}>
            <div className="outstock-search-bar" style={{ flex: '1 1 230px' }}>
              <Search size={16} className="outstock-search-icon" />
              <input
                type="text"
                placeholder="ابحث باسم الصنف، رقم الطلب، الفرع، أو مسؤول المشتريات..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="outstock-search-input"
              />
            </div>

            <select
              value={selectedBranch}
              onChange={(e) => { setSelectedBranch(e.target.value); setPage(1); }}
              className="outstock-form-select"
              style={{ minWidth: '150px', height: '40px' }}
            >
              <option value="all">🏢 جميع الفروع ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            <select
              value={orderTypeFilter}
              onChange={(e) => { setOrderTypeFilter(e.target.value); setPage(1); }}
              className="outstock-form-select"
              style={{ minWidth: '165px', height: '40px' }}
            >
              {ORDER_TYPE_FILTER_PILLS.map((ot) => (
                <option key={ot.id} value={ot.id}>{ot.label}</option>
              ))}
            </select>

            <select
              value={selectedDecisionStage}
              onChange={(e) => { setSelectedDecisionStage(e.target.value); setPage(1); }}
              className="outstock-form-select"
              style={{ minWidth: '155px', height: '40px' }}
            >
              <option value="all">كافة القرارات</option>
              <option value="available">✅ تم التوفير</option>
              <option value="in_preparation">🚚 قيد التجهيز</option>
              <option value="unavailable">❌ غير متوفر</option>
              <option value="pending">⏳ بانتظار الرد</option>
            </select>

            <select
              value={selectedSpeedFilter}
              onChange={(e) => { setSelectedSpeedFilter(e.target.value); setPage(1); }}
              className="outstock-form-select"
              style={{ minWidth: '170px', height: '40px' }}
            >
              <option value="all">كافة مستويات السرعة</option>
              <option value="fast">🟢 رد فوري (≤ {formatSlaUnit(slaBuckets.fastMinutes)})</option>
              <option value="standard">🟡 رد قياسي ({formatSlaUnit(slaBuckets.fastMinutes)} - {formatSlaUnit(slaBuckets.standardMinutes)})</option>
              <option value="late">🔴 رد متأخر ({formatSlaUnit(slaBuckets.standardMinutes)} - {formatSlaUnit(slaBuckets.lateMinutes)})</option>
              <option value="critical">🚨 رد حرج جداً (&gt; {formatSlaUnit(slaBuckets.lateMinutes)})</option>
              <option value="in_preparation">🚚 قيد التجهيز (بانتظار الحسم)</option>
              <option value="pending">⏳ أصناف معلقة بانتظار الرد</option>
            </select>

            <select
              value={dateRangeType}
              onChange={(e) => { setDateRangeType(e.target.value); setPage(1); }}
              className="outstock-form-select"
              style={{ minWidth: '140px', height: '40px' }}
            >
              <option value="month">هذا الشهر</option>
              <option value="month_pick">تحديد شهر معين 📅</option>
              <option value="week">آخر 7 أيام</option>
              <option value="today">اليوم</option>
              <option value="all">كل الأوقات</option>
            </select>

            {dateRangeType === 'month_pick' && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#f8fafc', padding: '2px 6px', borderRadius: '10px', border: '1px solid #cbd5e1', height: '40px' }}>
                <button
                  type="button"
                  onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, -1)); setPage(1); }}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ padding: '4px 6px' }}
                  title="الشهر السابق"
                >
                  <ChevronRight size={14} />
                </button>
                <select
                  value={selectedMonth}
                  onChange={(e) => { setSelectedMonth(e.target.value); setPage(1); }}
                  style={{ border: 'none', background: 'transparent', fontWeight: 700, fontSize: '12.5px', color: '#0f172a' }}
                >
                  {monthOptions.map((m) => (
                    <option key={m.value} value={m.value}>{m.label} ({m.value})</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => { setSelectedMonth(shiftYearMonth(selectedMonth, 1)); setPage(1); }}
                  disabled={selectedMonth >= currentCairoMonth}
                  className="outstock-btn outstock-btn-secondary"
                  style={{ padding: '4px 6px' }}
                  title="الشهر التالي"
                >
                  <ChevronLeft size={14} />
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="outstock-btn outstock-btn-secondary"
            onClick={() => fetchData(true)}
            disabled={isFetching}
            title="تحديث البيانات اللحظية"
          >
            <RefreshCw size={14} className={isLoading || isFetching ? 'outstock-spin' : ''} />
            <span>{isFetching ? 'جاري التحديث...' : 'تحديث'}</span>
          </button>
        </div>
      </div>

      {/* ── جدول كشف سرعة الرد على مستوى كل صنف (بدون تمرير أفقي) ── */}
      <div className="outstock-card">
        <div className="outstock-card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <h3 className="outstock-card-title">
            <span>⏱️ كشف أزمنة الرد التفصيلية لكل صنف داخل الطلب</span>
            <span style={{ fontSize: '13px', color: '#64748b' }}>
              ({pagination.totalCount} صنف معروض)
            </span>
          </h3>

          {pagination.totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
                className="outstock-btn outstock-btn-secondary"
                style={{ padding: '4px 8px' }}
              >
                <ChevronRight size={14} />
              </button>
              <span style={{ fontWeight: 700, color: '#334155' }}>
                صفحة {pagination.page} من {pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
                className="outstock-btn outstock-btn-secondary"
                style={{ padding: '4px 8px' }}
              >
                <ChevronLeft size={14} />
              </button>
            </div>
          )}
        </div>

        {isLoading ? (
          <div style={{ textAlign: 'center', padding: '50px', color: '#64748b' }}>
            <RefreshCw size={24} className="outstock-spin" style={{ margin: '0 auto 12px auto' }} />
            <p>جاري قياس واحتساب أزمنة سرعة رد المشتريات لكل صنف...</p>
          </div>
        ) : items.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '50px', color: '#64748b' }}>
            <Clock size={36} style={{ opacity: 0.3, margin: '0 auto 10px auto' }} />
            <p style={{ fontWeight: 'bold' }}>لا توجد أصناف تطابق خيارات البحث ومستوى السرعة المحدد</p>
          </div>
        ) : (
          <>
            <div className="outstock-desktop-only outstock-table-wrap">
              <table className="outstock-table" style={{ minWidth: '720px' }}>
                <thead>
                  <tr>
                    <th>الصنف والطلب والفرع</th>
                    <th>سرعة كل قرار (SLA)</th>
                    <th>تصنيف السرعة</th>
                    <th style={{ textAlign: 'center', width: '68px' }}>تفاصيل</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    let badgeBg = '#f1f5f9';
                    let badgeColor = '#475569';
                    let label = 'معلق ⏳';

                    if (it.bucket === 'in_preparation') {
                      badgeBg = '#e0f2fe';
                      badgeColor = '#0369a1';
                      label = '🚚 قيد التجهيز (بانتظار الحسم)';
                    } else if (it.bucket === 'fast') {
                      badgeBg = '#dcfce7';
                      badgeColor = '#15803d';
                      label = 'فوري ممتاز ⚡';
                    } else if (it.bucket === 'standard') {
                      badgeBg = '#fef3c7';
                      badgeColor = '#b45309';
                      label = 'قياسي 👍';
                    } else if (it.bucket === 'late') {
                      badgeBg = '#fee2e2';
                      badgeColor = '#b91c1c';
                      label = 'متأخر ⚠️';
                    } else if (it.bucket === 'critical') {
                      badgeBg = '#450a0a';
                      badgeColor = '#fecaca';
                      label = 'حرج جداً 🚨';
                    }

                    const stageLabel = it.stageType === 'available'
                      ? '✅ تم التوفير'
                      : it.stageType === 'unavailable'
                      ? '❌ غير متوفر'
                      : it.stageType === 'in_preparation'
                      ? '🚚 قيد التجهيز'
                      : '⏳ بانتظار الرد';

                    const otMeta = getOutstockOrderTypeMeta(it.orderType);
                    const typeMeta = getOutstockItemTypeMeta(it.itemType || 'medication');

                    return (
                      <tr key={it.itemId}>
                        <td style={{ maxWidth: '295px', minWidth: '185px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            <strong
                              style={{
                                color: '#0f172a',
                                fontSize: '13px',
                                lineHeight: '1.4',
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                                wordBreak: 'break-word'
                              }}
                              title={it.medicationName}
                            >
                              {it.medicationName}
                            </strong>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px' }}>
                              <span style={{ background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}`, padding: '1px 6px', borderRadius: '6px', fontWeight: 800, fontSize: '10px' }}>
                                {otMeta.itemBadgeLabel}
                              </span>
                              <span style={{ background: typeMeta.bg, color: typeMeta.color, padding: '1px 6px', borderRadius: '6px', fontWeight: 700, fontSize: '10px' }}>
                                {typeMeta.shortLabel}
                              </span>
                              <span style={{ color: '#0f766e', fontWeight: 800 }}>{it.branchName}</span>
                              <span style={{ color: '#475569', fontWeight: 700 }}>{it.orderNumber}</span>
                              <span style={{ color: '#64748b' }}>({it.quantity} وحدة)</span>
                            </div>
                          </div>
                        </td>

                        <td style={{ minWidth: '175px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11.5px' }}>
                            <div>
                              <strong style={{ color: '#334155' }}>{stageLabel}</strong>
                              {it.repliedBy && it.repliedBy !== '—' && (
                                <span style={{ color: '#64748b', marginRight: '5px', fontSize: '11px' }}>({it.repliedBy})</span>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '11px' }}>
                              <span style={{ color: '#0369a1' }}>
                                🚚 تجهيز: <strong>{it.prepMinutes !== null ? formatSlaDuration(it.prepMinutes) : '—'}</strong>
                              </span>
                              <span style={{ color: it.stageType === 'unavailable' ? '#b91c1c' : '#15803d' }}>
                                ⚖️ الحسم: <strong>{it.finalMinutes !== null ? formatSlaDuration(it.finalMinutes) : '—'}</strong>
                              </span>
                            </div>
                          </div>
                        </td>

                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                            <span style={{
                              background: badgeBg,
                              color: badgeColor,
                              padding: '3px 8px',
                              borderRadius: '6px',
                              fontWeight: 800,
                              fontSize: '11.5px',
                              display: 'inline-block',
                              whiteSpace: 'nowrap'
                            }}>
                              {label}
                            </span>
                            <strong style={{ fontSize: '12px', color: it.bucket === 'fast' ? '#16a34a' : it.bucket === 'late' || it.bucket === 'critical' ? '#dc2626' : it.bucket === 'in_preparation' ? '#0369a1' : '#d97706' }}>
                              {formatSlaDuration(it.responseMinutes)}
                            </strong>
                          </div>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setSelectedDetailItem(it)}
                            title="عرض تفاصيل سرعة الرد والخط الزمني للصنف"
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
              {items.map((it) => {
                let badgeBg = '#f1f5f9';
                let badgeColor = '#475569';
                let label = 'معلق ⏳';
                if (it.bucket === 'in_preparation') {
                  badgeBg = '#e0f2fe'; badgeColor = '#0369a1'; label = '🚚 قيد التجهيز (بانتظار الحسم)';
                } else if (it.bucket === 'fast') {
                  badgeBg = '#dcfce7'; badgeColor = '#15803d'; label = 'فوري ممتاز ⚡';
                } else if (it.bucket === 'standard') {
                  badgeBg = '#fef3c7'; badgeColor = '#b45309'; label = 'قياسي 👍';
                } else if (it.bucket === 'late') {
                  badgeBg = '#fee2e2'; badgeColor = '#b91c1c'; label = 'متأخر ⚠️';
                } else if (it.bucket === 'critical') {
                  badgeBg = '#450a0a'; badgeColor = '#fecaca'; label = 'حرج جداً 🚨';
                }
                    const otMeta = getOutstockOrderTypeMeta(it.orderType);
                    const typeMeta = getOutstockItemTypeMeta(it.itemType || 'medication');
                return (
                  <div key={`mob_${it.itemId}`} className="outstock-mobile-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <strong style={{ fontSize: '13.5px', color: '#0f172a', lineHeight: 1.4, overflowWrap: 'anywhere', flex: 1 }}>
                        {it.medicationName}
                      </strong>
                      <button
                        type="button"
                        onClick={() => setSelectedDetailItem(it)}
                        style={{ padding: '5px 8px', borderRadius: '8px', background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe', cursor: 'pointer', flexShrink: 0 }}
                        aria-label="تفاصيل سرعة الرد"
                      >
                        <Eye size={15} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', fontSize: '11.5px' }}>
                      <span style={{ background: otMeta.bg, color: otMeta.darkText, border: `1px solid ${otMeta.border}`, padding: '2px 7px', borderRadius: '6px', fontWeight: 800, fontSize: '10.5px' }}>
                        {otMeta.itemBadgeLabel}
                      </span>
                      <span style={{ background: typeMeta.bg, color: typeMeta.color, padding: '2px 7px', borderRadius: '6px', fontWeight: 700, fontSize: '10.5px' }}>
                        {typeMeta.shortLabel}
                      </span>
                      <span style={{ background: badgeBg, color: badgeColor, padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                        {label} ({formatSlaDuration(it.responseMinutes)})
                      </span>
                      <span style={{ color: '#0f766e', fontWeight: 800 }}>{it.branchName}</span>
                      <span style={{ color: '#475569', fontWeight: 700 }}>{it.orderNumber}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#334155', background: '#f8fafc', padding: '7px 10px', borderRadius: '8px' }}>
                      <span>🚚 تجهيز: <strong>{it.prepMinutes !== null ? formatSlaDuration(it.prepMinutes) : '—'}</strong></span>
                      <span>⚖️ الحسم: <strong>{it.finalMinutes !== null ? formatSlaDuration(it.finalMinutes) : '—'}</strong></span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ── نافذة تفاصيل سرعة الرد على الصنف ── */}
      {selectedDetailItem && (
        <UnifiedItem360Modal
          item={selectedDetailItem}
          showOrderNumber={true}
          onClose={() => setSelectedDetailItem(null)}
        />
      )}

      {/* ── نافذة تعديل أوقات مصفوفة السرعة (Speed SLA Buckets Configuration Modal) ── */}
      {isSlaConfigModalOpen && (
        <div className="outstock-modal-backdrop" onClick={() => !isSavingSla && setIsSlaConfigModalOpen(false)}>
          <div
            className="outstock-modal-panel modal-lg"
            style={{
              maxWidth: '760px',
              width: '95%',
              maxHeight: '88vh',
              display: 'flex',
              flexDirection: 'column',
              borderRadius: '16px',
              overflow: 'hidden',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.25)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="outstock-modal-header" style={{ padding: '14px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Sliders size={20} color="#0f766e" />
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
                  تخصيص أوقات مصفوفة سرعة الرد (Speed SLA Thresholds)
                </h3>
              </div>
              <button
                className="outstock-modal-close"
                onClick={() => !isSavingSla && setIsSlaConfigModalOpen(false)}
                disabled={isSavingSla}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveSlaConfig} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
              <div
                className="outstock-modal-body"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '16px',
                  flex: 1,
                  overflowY: 'auto',
                  padding: '16px 20px',
                  maxHeight: 'calc(88vh - 120px)'
                }}
              >
                <p style={{ margin: 0, fontSize: '13px', color: '#64748b', lineHeight: '1.6' }}>
                  بصفتك المالك، يمكنك تحديد المعايير الزمنية (بالساعات) التي تُقاس عليها كفاءة إدارة المشتريات وتُصنف بها سرعة الرد على كل صنف:
                </p>

                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px' }}>
                  <label className="outstock-form-label" style={{ color: '#166534', fontWeight: 800 }}>
                    🟢 الحد الأقصى للرد الفوري (ممتاز):
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      className="outstock-form-input"
                      value={editFastHours}
                      onChange={(e) => setEditFastHours(e.target.value)}
                      required
                      disabled={isSavingSla}
                      style={{ width: '120px', fontWeight: 'bold' }}
                    />
                    <span style={{ fontSize: '13px', color: '#166534' }}>
                      ساعة أو أقل (الافتراضي: 6 ساعات)
                    </span>
                  </div>
                </div>

                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px' }}>
                  <label className="outstock-form-label" style={{ color: '#92400e', fontWeight: 800 }}>
                    🟡 الحد الأقصى للرد القياسي (جيد):
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <input
                      type="number"
                      step="0.5"
                      min={parseFloat(editFastHours) + 0.5 || 1}
                      className="outstock-form-input"
                      value={editStandardHours}
                      onChange={(e) => setEditStandardHours(e.target.value)}
                      required
                      disabled={isSavingSla}
                      style={{ width: '120px', fontWeight: 'bold' }}
                    />
                    <span style={{ fontSize: '13px', color: '#92400e' }}>
                      ساعة (الافتراضي: 12 ساعة)
                    </span>
                  </div>
                </div>

                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px' }}>
                  <label className="outstock-form-label" style={{ color: '#991b1b', fontWeight: 800 }}>
                    🔴 حد الرد المتأخر / الحرج جداً (تنبيه وإنذار):
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <input
                      type="number"
                      step="0.5"
                      min={parseFloat(editStandardHours) + 0.5 || 2}
                      className="outstock-form-input"
                      value={editLateHours}
                      onChange={(e) => setEditLateHours(e.target.value)}
                      required
                      disabled={isSavingSla}
                      style={{ width: '120px', fontWeight: 'bold' }}
                    />
                    <span style={{ fontSize: '13px', color: '#991b1b' }}>
                      ساعة (أي صنف يتجاوز هذا الوقت يُصنف كـ حرج جداً 🚨)
                    </span>
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1.5px solid #cbd5e1', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <label style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={16} color="#0f766e" />
                      <span>قواعد استثناء العطلات وساعات العمل (Business Hours SLA):</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', cursor: 'pointer', fontWeight: 700, color: '#0f766e' }}>
                      <input
                        type="checkbox"
                        checked={editUseWorkingHoursOnly}
                        onChange={(e) => setEditUseWorkingHoursOnly(e.target.checked)}
                        style={{ accentColor: '#0f766e', width: '16px', height: '16px', cursor: 'pointer' }}
                      />
                      <span>تفعيل استثناء العطلات وساعات الإغلاق</span>
                    </label>
                  </div>

                  {editUseWorkingHoursOnly && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '10px' }}>
                      <div>
                        <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '6px' }}>
                          أيام العطلات الأسبوعية المستثناة من احتساب زمن الرد:
                        </span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                          {WEEK_DAYS_NAMES_AR.map((day) => {
                            const isExcluded = editExcludedDays.includes(day.id);
                            return (
                              <button
                                key={day.id}
                                type="button"
                                onClick={() => {
                                  setEditExcludedDays((prev) =>
                                    prev.includes(day.id) ? prev.filter((d) => d !== day.id) : [...prev, day.id]
                                  );
                                }}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '6px',
                                  fontSize: '12px',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  border: isExcluded ? '1.5px solid #ef4444' : '1px solid #cbd5e1',
                                  background: isExcluded ? '#fee2e2' : '#ffffff',
                                  color: isExcluded ? '#991b1b' : '#475569',
                                  transition: 'all 0.15s ease'
                                }}
                              >
                                {day.name} {isExcluded ? '🛑 (عطلة)' : ''}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '6px' }}>
                          ساعات الدوام اليومي الرسمي للمشتريات:
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontSize: '12px', color: '#64748b' }}>من الساعة:</span>
                            <select
                              value={editWorkStartHour}
                              onChange={(e) => setEditWorkStartHour(parseInt(e.target.value, 10))}
                              className="outstock-form-input"
                              style={{ width: '120px', fontWeight: 'bold' }}
                            >
                              {Array.from({ length: 24 }).map((_, h) => (
                                <option key={h} value={h}>
                                  {String(h).padStart(2, '0')}:00 {h < 12 ? 'صباحاً' : 'مساءً'}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontSize: '12px', color: '#64748b' }}>إلى الساعة:</span>
                            <select
                              value={editWorkEndHour}
                              onChange={(e) => setEditWorkEndHour(parseInt(e.target.value, 10))}
                              className="outstock-form-input"
                              style={{ width: '120px', fontWeight: 'bold' }}
                            >
                              {Array.from({ length: 24 }).map((_, h) => (
                                <option key={h} value={h}>
                                  {String(h).padStart(2, '0')}:00 {h < 12 ? 'صباحاً' : 'مساءً'}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="outstock-modal-footer">
                <button
                  type="button"
                  className="outstock-btn outstock-btn-secondary"
                  onClick={() => setIsSlaConfigModalOpen(false)}
                  disabled={isSavingSla}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="outstock-btn outstock-btn-primary"
                  disabled={isSavingSla}
                >
                  {isSavingSla ? 'جاري الحفظ...' : 'حفظ وتطبيق المعايير فوراً'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
