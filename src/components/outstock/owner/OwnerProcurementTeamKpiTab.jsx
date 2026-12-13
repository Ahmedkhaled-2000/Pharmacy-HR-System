import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Users,
  Search,
  RefreshCw,
  Award,
  TrendingUp,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  Filter
} from 'lucide-react';
import { outstockGetOwnerProcurementTeamKpi, outstockGetBranches } from '../../../utils/outstockApiClient';
import { formatSlaDuration } from '../../../utils/outstockSlaEngine';
import { ORDER_TYPE_FILTER_PILLS } from '../../../utils/outstockOrderTypeHelper';

function getCurrentCairoMonth() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

function getArabicMonthLabel(yyyyMm) {
  try {
    const [y, m] = String(yyyyMm || '').split('-').map(Number);
    if (!y || !m) return yyyyMm;
    return new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, 1)));
  } catch {
    return yyyyMm;
  }
}

export default function OwnerProcurementTeamKpiTab() {
  const currentCairoMonth = useMemo(() => getCurrentCairoMonth(), []);
  const [team, setTeam] = useState([]);
  const [byOrderType, setByOrderType] = useState({
    customer: { orders: 0, items: 0, uniqueItems: 0 },
    branch: { orders: 0, items: 0, uniqueItems: 0 }
  });
  const [branches, setBranches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [orderTypeFilter, setOrderTypeFilter] = useState('all');
  const [dateRangeType, setDateRangeType] = useState('month');
  const [selectedMonth, setSelectedMonth] = useState(currentCairoMonth);
  const seqRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 260);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    outstockGetBranches()
      .then((res) => {
        if (res?.success) setBranches(res.branches || []);
      })
      .catch(() => {});
  }, []);

  const fetchData = useCallback(async (forceRefresh = false) => {
    const seq = ++seqRef.current;
    setIsLoading(true);
    try {
      const res = await outstockGetOwnerProcurementTeamKpi(
        {
          branchId: selectedBranch,
          orderType: orderTypeFilter,
          dateRangeType,
          month: dateRangeType === 'month_pick' ? selectedMonth : undefined,
          search: debouncedSearch
        },
        forceRefresh
      );
      if (seq !== seqRef.current) return;
      if (res?.success) {
        setTeam(res.team || []);
        setByOrderType(
          res.byOrderType || {
            customer: { orders: 0, items: 0, uniqueItems: 0 },
            branch: { orders: 0, items: 0, uniqueItems: 0 }
          }
        );
      }
    } catch (e) {
      if (seq === seqRef.current) console.error(e);
    } finally {
      if (seq === seqRef.current) setIsLoading(false);
    }
  }, [selectedBranch, orderTypeFilter, dateRangeType, selectedMonth, debouncedSearch]);

  useEffect(() => {
    fetchData(false);
  }, [fetchData]);

  const summary = useMemo(() => {
    const totalStaff = team.length;
    const totalFulfilled = team.reduce((s, m) => s + Number(m.fulfilledCount || 0), 0);
    const totalHandled = team.reduce((s, m) => s + Number(m.totalHandled || 0), 0);
    const totalOrders = team.reduce((s, m) => s + Number(m.handledOrdersCount || 0), 0);
    const totalUnavail = team.reduce((s, m) => s + Number(m.unavailableCount || 0), 0);
    const avgRate = totalStaff > 0
      ? Math.round(team.reduce((s, m) => s + Number(m.fulfillmentRate || 0), 0) / totalStaff)
      : 0;
    const avgSla = totalStaff > 0
      ? Math.round(team.reduce((s, m) => s + Number(m.avgResponseMin || 0), 0) / totalStaff)
      : 0;
    const topPerformer = team[0] || null;
    return { totalStaff, totalFulfilled, totalHandled, totalOrders, totalUnavail, avgRate, avgSla, topPerformer };
  }, [team]);

  const activePeriodLabel =
    dateRangeType === 'today'
      ? 'اليوم'
      : dateRangeType === 'week'
        ? 'آخر 7 أيام'
        : dateRangeType === 'month'
          ? 'هذا الشهر'
          : dateRangeType === 'month_pick'
            ? getArabicMonthLabel(selectedMonth)
            : 'كل الفترات';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', direction: 'rtl' }}>
      {/* الهيدر والفلاتر */}
      <div className="outstock-card" style={{ padding: '16px 20px' }}>
        <div className="outstock-card-header" style={{ marginBottom: '12px', paddingBottom: '12px', borderBottom: '1px solid #f1f5f9' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '40px', height: '40px', borderRadius: '12px', background: 'linear-gradient(135deg, #4338ca, #6366f1)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', flexShrink: 0 }}>
              <Users size={20} />
            </div>
            <div>
              <h3 className="outstock-card-title" style={{ margin: 0 }}>تقييم أداء فريق المشتريات (KPIs)</h3>
              <p className="outstock-card-subtitle" style={{ margin: '2px 0 0 0' }}>
                تحليل إحصائي فوري من قاعدة البيانات لعدد الطلبات والأصناف ومعدل التوفير وسرعة الاستجابة • {activePeriodLabel}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchData(true)}
            disabled={isLoading}
            className="outstock-btn outstock-btn-secondary"
            style={{ fontSize: '12px' }}
          >
            <RefreshCw size={14} className={isLoading ? 'spin' : ''} /> تحديث فوري
          </button>
        </div>

        {/* شريط الفصل بين طلبات العملاء وعجز الفروع */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Filter size={13} /> نوع الطلب:
            </span>
            {ORDER_TYPE_FILTER_PILLS.map((pill) => {
              const active = orderTypeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setOrderTypeFilter(pill.id)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '999px',
                    border: `1px solid ${active ? '#4f46e5' : '#cbd5e1'}`,
                    background: active ? '#4f46e5' : '#ffffff',
                    color: active ? '#ffffff' : '#334155',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ position: 'relative', width: '210px' }}>
              <Search size={14} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث باسم موظف المشتريات..."
                className="outstock-input"
                style={{ paddingRight: '32px', fontSize: '12px', height: '36px' }}
              />
            </div>

            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              className="outstock-select"
              style={{ width: '165px', fontSize: '12px', height: '36px' }}
            >
              <option value="all">جميع الصيدليات</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            <select
              value={dateRangeType}
              onChange={(e) => setDateRangeType(e.target.value)}
              className="outstock-select"
              style={{ width: '135px', fontSize: '12px', height: '36px' }}
            >
              <option value="today">اليوم</option>
              <option value="week">آخر 7 أيام</option>
              <option value="month">هذا الشهر</option>
              <option value="month_pick">شهر محدد</option>
              <option value="all">كل الفترات</option>
            </select>

            {dateRangeType === 'month_pick' && (
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value || currentCairoMonth)}
                className="outstock-input"
                style={{ width: '145px', fontSize: '12px', height: '36px' }}
              />
            )}
          </div>
        </div>

        {/* بطاقتا التفصيل حسب نوع الطلب (طلبات + أصناف) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
          <button
            type="button"
            onClick={() => setOrderTypeFilter((prev) => (prev === 'customer' ? 'all' : 'customer'))}
            style={{
              textAlign: 'right',
              padding: '10px 14px',
              borderRadius: '10px',
              border: `1.5px solid ${orderTypeFilter === 'customer' ? '#0284c7' : '#bae6fd'}`,
              background: orderTypeFilter === 'customer' ? '#e0f2fe' : '#f0f9ff',
              cursor: 'pointer',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px'
            }}
          >
            <div>
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#0369a1' }}>👤 طلبات العملاء المعالجة</div>
              <div style={{ fontSize: '11px', color: '#0c4a6e', marginTop: '2px' }}>
                {byOrderType.customer.uniqueItems.toLocaleString('ar-EG')} صنف مميز
              </div>
            </div>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0369a1' }}>{byOrderType.customer.orders.toLocaleString('ar-EG')}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>طلب عميل</div>
              </div>
              <div style={{ width: '1px', height: '28px', background: '#bae6fd' }} />
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>{byOrderType.customer.items.toLocaleString('ar-EG')}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>صنف عميل</div>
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
              background: orderTypeFilter === 'branch' ? '#fef3c7' : '#fffbeb',
              cursor: 'pointer',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px'
            }}
          >
            <div>
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#b45309' }}>📦 طلبات عجز الفروع (عجز رف)</div>
              <div style={{ fontSize: '11px', color: '#92400e', marginTop: '2px' }}>
                {byOrderType.branch.uniqueItems.toLocaleString('ar-EG')} صنف مميز
              </div>
            </div>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#b45309' }}>{byOrderType.branch.orders.toLocaleString('ar-EG')}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>طلب فرع</div>
              </div>
              <div style={{ width: '1px', height: '28px', background: '#fde68a' }} />
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a' }}>{byOrderType.branch.items.toLocaleString('ar-EG')}</div>
                <div style={{ fontSize: '10px', color: '#475569', fontWeight: 700 }}>صنف فرع</div>
              </div>
            </div>
          </button>
        </div>
      </div>

      {/* بطاقات ملخص الفريق */}
      <div className="outstock-stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        <div className="outstock-stat-card">
          <div className="outstock-stat-icon" style={{ background: '#eff6ff', color: '#2563eb' }}>
            <Users size={22} />
          </div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">إجمالي فريق العمل النشط</span>
            <span className="outstock-stat-value">{summary.totalStaff} موظفين</span>
            <span style={{ fontSize: '11px', color: '#64748b' }}>
              {summary.totalHandled.toLocaleString('ar-EG')} صنف في {summary.totalOrders.toLocaleString('ar-EG')} طلب
            </span>
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-icon" style={{ background: '#ecfdf5', color: '#059669' }}>
            <CheckCircle2 size={22} />
          </div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">متوسط معدل توفير الأصناف</span>
            <span className="outstock-stat-value" style={{ color: '#059669' }}>{summary.avgRate}%</span>
            <span style={{ fontSize: '11px', color: '#047857' }}>
              تم توفير {summary.totalFulfilled.toLocaleString('ar-EG')} صنف بنجاح
            </span>
          </div>
        </div>

        <div className="outstock-stat-card">
          <div className="outstock-stat-icon" style={{ background: '#fffbeb', color: '#d97706' }}>
            <Clock size={22} />
          </div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">متوسط سرعة الاستجابة</span>
            <span className="outstock-stat-value" style={{ color: '#d97706' }}>
              {summary.avgSla > 0 ? formatSlaDuration(summary.avgSla) : '—'}
            </span>
            <span style={{ fontSize: '11px', color: '#b45309' }}>صافي وقت العمل (10ص - 10م)</span>
          </div>
        </div>

        <div className="outstock-stat-card" style={{ borderColor: '#fde68a', background: 'linear-gradient(135deg, #fffbeb 0%, #ffffff 100%)' }}>
          <div className="outstock-stat-icon" style={{ background: '#fef3c7', color: '#d97706' }}>
            <Award size={22} />
          </div>
          <div className="outstock-stat-info">
            <span className="outstock-stat-label">أفضل أداء بالإدارة</span>
            <span className="outstock-stat-value" style={{ fontSize: '15px', color: '#92400e', lineHeight: 1.3 }}>
              {summary.topPerformer ? summary.topPerformer.name : '—'}
            </span>
            <span style={{ fontSize: '11px', color: '#b45309' }}>
              {summary.topPerformer ? `${summary.topPerformer.fulfilledCount} صنف متوفر (${summary.topPerformer.fulfillmentRate}%)` : 'لا توجد بيانات'}
            </span>
          </div>
        </div>
      </div>

      {/* جدول مقارنة الأداء التفصيلي */}
      <div className="outstock-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <TrendingUp size={18} color="#4f46e5" />
            <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>مقارنة الأداء التفصيلية لموظفي المشتريات</h4>
          </div>
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            {orderTypeFilter === 'all' ? 'الكل (عملاء + عجز فرع)' : orderTypeFilter === 'customer' ? '👤 طلبات العملاء فقط' : '📦 عجز الفروع فقط'}
          </span>
        </div>

        {isLoading && team.length === 0 ? (
          <div style={{ padding: '48px', textAlign: 'center', color: '#64748b' }}>جاري تحليل كفاءة المشتريات...</div>
        ) : team.length === 0 ? (
          <div style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>
            <ShieldCheck size={32} style={{ opacity: 0.4, marginBottom: '8px' }} />
            <p style={{ margin: 0 }}>لا توجد ردود مسجلة لموظفي المشتريات مطابقة للفلاتر الحالية</p>
          </div>
        ) : (
          <>
            <div className="outstock-table-wrap outstock-desktop-only">
              <table className="outstock-table">
                <thead>
                  <tr>
                    <th>الترتيب</th>
                    <th>اسم موظف المشتريات</th>
                    <th>إجمالي المعالج</th>
                    <th>طلبات العملاء</th>
                    <th>عجز الفروع</th>
                    <th>تم توفيرها</th>
                    <th>غير متوفر</th>
                    <th>نسبة التوفير</th>
                    <th>متوسط وقت الرد</th>
                    <th>القيمة المحققة</th>
                  </tr>
                </thead>
                <tbody>
                  {team.map((m, idx) => (
                    <tr key={m.name}>
                      <td>
                        <div style={{
                          width: '26px', height: '26px', borderRadius: '50%',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          fontWeight: 900, fontSize: '12px',
                          background: idx === 0 ? '#fef3c7' : idx === 1 ? '#f1f5f9' : idx === 2 ? '#ffedd5' : '#f8fafc',
                          color: idx === 0 ? '#b45309' : idx === 1 ? '#475569' : idx === 2 ? '#c2410c' : '#94a3b8',
                          border: idx < 3 ? '1px solid currentColor' : 'none'
                        }}>
                          {idx + 1}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13px' }}>{m.name}</div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          {m.uniqueHandledCount} صنف فريد • قيد التجهيز/انتظار: {m.pendingCount}
                        </div>
                      </td>
                      <td style={{ fontWeight: 700, color: '#334155' }}>
                        <div>{m.totalHandled} صنف</div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>{m.handledOrdersCount} طلب</div>
                      </td>
                      <td>
                        <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '6px', background: '#f0f9ff', color: '#0369a1', fontWeight: 800, fontSize: '11px' }}>
                          👤 {m.customerOrders} طلب / {m.customerItems} صنف
                        </span>
                      </td>
                      <td>
                        <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '6px', background: '#fffbeb', color: '#b45309', fontWeight: 800, fontSize: '11px' }}>
                          📦 {m.branchOrders} طلب / {m.branchItems} صنف
                        </span>
                      </td>
                      <td>
                        <span style={{ color: '#059669', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <CheckCircle2 size={14} /> {m.fulfilledCount}
                        </span>
                      </td>
                      <td>
                        <span style={{ color: '#e11d48', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <XCircle size={14} /> {m.unavailableCount}
                        </span>
                        <div style={{ fontSize: '10px', color: '#94a3b8' }}>({m.uniqueUnavailableCount} فريد)</div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div style={{ flex: 1, minWidth: '60px', height: '7px', background: '#f1f5f9', borderRadius: '4px', overflow: 'hidden' }}>
                            <div style={{
                              width: `${Math.min(100, m.fulfillmentRate)}%`,
                              height: '100%',
                              background: m.fulfillmentRate >= 75 ? '#10b981' : m.fulfillmentRate >= 50 ? '#f59e0b' : '#ef4444'
                            }} />
                          </div>
                          <span style={{ fontWeight: 800, fontSize: '12px', color: '#0f172a' }}>{m.fulfillmentRate}%</span>
                        </div>
                      </td>
                      <td>
                        <span style={{
                          padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800,
                          background: m.avgResponseMin <= 60 ? '#ecfdf5' : m.avgResponseMin <= 180 ? '#fffbeb' : '#fef2f2',
                          color: m.avgResponseMin <= 60 ? '#059669' : m.avgResponseMin <= 180 ? '#d97706' : '#dc2626'
                        }}>
                          {m.avgResponseMin > 0 ? formatSlaDuration(m.avgResponseMin) : '—'}
                        </span>
                      </td>
                      <td style={{ fontWeight: 800, color: '#0f172a' }}>
                        {Math.round(m.totalValueFulfilled || 0).toLocaleString('ar-EG')} ج.م
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="outstock-mobile-only" style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {team.map((m, idx) => (
                <div key={m.name} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px', background: '#ffffff' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '13px' }}>#{idx + 1} {m.name}</span>
                    <span style={{ fontWeight: 900, color: '#059669', fontSize: '13px' }}>{m.fulfillmentRate}% توفير</span>
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px', fontSize: '11px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: '6px', background: '#f0f9ff', color: '#0369a1', fontWeight: 700 }}>
                      👤 عملاء: {m.customerOrders} طلب / {m.customerItems} صنف
                    </span>
                    <span style={{ padding: '2px 8px', borderRadius: '6px', background: '#fffbeb', color: '#b45309', fontWeight: 700 }}>
                      📦 عجز فرع: {m.branchOrders} طلب / {m.branchItems} صنف
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#475569' }}>
                    <span>متوفر: <strong style={{ color: '#059669' }}>{m.fulfilledCount}</strong> | غير متوفر: <strong style={{ color: '#e11d48' }}>{m.unavailableCount}</strong></span>
                    <span>القيمة: <strong>{Math.round(m.totalValueFulfilled || 0).toLocaleString('ar-EG')} ج.م</strong></span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
